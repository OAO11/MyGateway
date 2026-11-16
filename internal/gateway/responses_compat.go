package gateway

import (
	"bufio"
	"bytes"
	"compress/flate"
	"compress/gzip"
	"compress/zlib"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"

	"github.com/andybalholm/brotli"
)

// Recovery is an extra attempt on the SAME selected route, never credential
// failover. No successful output is discarded, and the original history remains
// untouched in the client. Normal requests keep their native opaque state.
type responsesRejection struct{ itemIDs bool }

func responsesState(input any) bool {
	for _, raw := range arrayOf(input) {
		item := object(raw)
		if str(item["type"]) == "reasoning" || compactionItem(item) || item["id"] != nil || str(item["encrypted_content"]) != "" || str(item["encrypted_function_args"]) != "" {
			return true
		}
		for _, field := range []string{"content", "output"} {
			for _, part := range arrayOf(item[field]) {
				if str(object(part)["type"]) == "encrypted_content" {
					return true
				}
			}
		}
	}
	return false
}

func responsesRejected(status int, payload M) *responsesRejection {
	// Authentication, rate limits and ordinary upstream failures are not replay
	// errors. Do not match arbitrary output/user text containing these phrases.
	if !slices.Contains([]int{400, 404, 422, 502}, status) {
		return nil
	}
	raw := payload["error"]
	if raw == nil {
		raw = object(payload["response"])["error"]
	}
	if raw == nil && (payload["type"] == "error" || payload["code"] == "invalid_encrypted_content") {
		raw = payload
	}
	if raw == nil {
		return nil
	}
	msg := strings.ToLower(str(raw))
	code := ""
	if e := object(raw); len(e) > 0 {
		msg, code = strings.ToLower(str(e["message"])), strings.ToLower(str(e["code"]))
	}
	functionOutput := strings.Contains(msg, "encrypted function output content could not be decrypted or decoded")
	if status == 502 && !functionOutput {
		return nil
	}
	foreignResource := strings.Contains(msg, "created under a different") && strings.Contains(msg, "resource")
	encrypted := code == "invalid_encrypted_content" || functionOutput ||
		(strings.Contains(msg, "encrypted content") && strings.Contains(msg, "could not be verified")) ||
		(strings.Contains(msg, "encrypted_content") && (strings.Contains(msg, "could not decrypt") || strings.Contains(msg, "was not issued to this caller")))
	missing := strings.Contains(msg, "not found") && strings.Contains(msg, "items are not persisted when")
	foreignID := strings.Contains(msg, "invalid 'input[") && strings.Contains(msg, "expected an id that begins with")
	plaintextReasoning := strings.Contains(msg, "invalid 'input[") && strings.Contains(msg, ".content': array too long") && strings.Contains(msg, "maximum length 0")
	if encrypted || missing || foreignResource || foreignID || plaintextReasoning {
		return &responsesRejection{itemIDs: foreignResource}
	}
	return nil
}

const responsesPreviewLimit = 256 << 10
const responsesWireLimit = 1 << 20

var errResponsePreviewLimit = errors.New("response inspection limit")

type responsePrefixReader struct {
	source io.Reader
	prefix bytes.Buffer
}

func (r *responsePrefixReader) Read(p []byte) (int, error) {
	remaining := responsesWireLimit - r.prefix.Len()
	if remaining <= 0 {
		return 0, errResponsePreviewLimit
	}
	if len(p) > remaining {
		p = p[:remaining]
	}
	n, err := r.source.Read(p)
	r.prefix.Write(p[:n])
	return n, err
}

type replayResponseBody struct {
	io.Reader
	closer io.Closer
}

func (r *replayResponseBody) Close() error { return r.closer.Close() }

func decodedPreview(reader io.Reader, encoding string) (io.Reader, io.Closer, error) {
	switch strings.ToLower(strings.TrimSpace(encoding)) {
	case "", "identity":
		return reader, nil, nil
	case "gzip", "x-gzip":
		r, e := gzip.NewReader(reader)
		return r, r, e
	case "br":
		return brotli.NewReader(reader), nil, nil
	case "deflate":
		buffered := bufio.NewReader(reader)
		prefix, e := buffered.Peek(2)
		if e != nil {
			return nil, nil, e
		}
		if prefix[0]&15 == 8 && (int(prefix[0])*256+int(prefix[1]))%31 == 0 {
			r, e := zlib.NewReader(buffered)
			return r, r, e
		}
		r := flate.NewReader(buffered)
		return r, r, nil
	default:
		return nil, nil, errors.New("unsupported response encoding")
	}
}

// Inspect a bounded prefix without changing any wire bytes. For SSE, only hold
// lifecycle/keepalive events: the first output event commits the response, even
// if a later event reports an encrypted-state error. Context cancellation bounds
// blocked reads; the caller owns the idle timeout and upstream body lifetime.
func inspectResponses(res *http.Response) *responsesRejection {
	original := res.Body
	recorded := &responsePrefixReader{source: original}
	defer func() {
		res.Body = &replayResponseBody{Reader: io.MultiReader(bytes.NewReader(recorded.prefix.Bytes()), original), closer: original}
	}()
	decoded, closer, err := decodedPreview(recorded, res.Header.Get("Content-Encoding"))
	if err != nil {
		return nil
	}
	if closer != nil {
		defer closer.Close()
	}
	limited := io.LimitReader(decoded, responsesPreviewLimit+1)
	if res.StatusCode >= 400 || !strings.Contains(strings.ToLower(res.Header.Get("Content-Type")), "text/event-stream") {
		data, e := io.ReadAll(limited)
		if e != nil || len(data) > responsesPreviewLimit {
			return nil
		}
		var payload M
		if json.Unmarshal(data, &payload) != nil {
			return nil
		}
		if res.StatusCode < 400 {
			if len(arrayOf(payload["output"])) > 0 || len(arrayOf(object(payload["response"])["output"])) > 0 {
				return nil
			}
			return responsesRejected(400, payload)
		}
		return responsesRejected(res.StatusCode, payload)
	}
	if !strings.Contains(strings.ToLower(res.Header.Get("Content-Type")), "text/event-stream") {
		return nil
	}
	reader := bufio.NewReader(limited)
	var data []string
	event := ""
	consumed := 0
	for {
		line, e := reader.ReadString('\n')
		consumed += len(line)
		if consumed > responsesPreviewLimit {
			return nil
		}
		line = strings.TrimSuffix(strings.TrimSuffix(line, "\n"), "\r")
		line = strings.TrimPrefix(line, "\ufeff")
		if strings.HasPrefix(line, "data:") {
			data = append(data, strings.TrimPrefix(line[5:], " "))
		} else if strings.HasPrefix(line, "event:") {
			event = strings.TrimSpace(line[6:])
		}
		if line == "" || e != nil {
			rejection, committed := responsesStreamEvent(event, data)
			if rejection != nil {
				return rejection
			}
			if committed || e != nil {
				return nil
			}
			data = nil
			event = ""
		}

	}
}

// Essential opaque content is not disposable: erasing the current encrypted
// task or the only copy of a compacted conversation would fake continuation.
var errUnrecoverableResponseContext = errors.New("会话包含当前供应商无法读取的加密压缩上下文或任务，且没有可恢复的明文快照；原会话未修改。请先用原供应商恢复该上下文，或让主、子 agent 使用同一家供应商")

func compactionItem(item M) bool {
	return slices.Contains([]string{"compaction", "compaction_summary", "context_compaction"}, str(item["type"]))
}
func foreignItemID(item M) bool {
	id, kind := str(item["id"]), str(item["type"])
	prefix := map[string]string{"message": "msg_", "function_call": "fc_", "custom_tool_call": "ctc_", "web_search_call": "ws_"}[kind]
	return id != "" && prefix != "" && !strings.HasPrefix(id, prefix)
}

func (g *Gateway) recoverResponseInput(scope string, input any, rejection responsesRejection) ([]any, bool, error) {
	budget := (64 << 20) - 2
	return g.recoverResponseItems(scope, arrayOf(input), rejection, map[string]bool{}, 0, &budget)
}
func (g *Gateway) recoverResponseItems(scope string, items []any, rejection responsesRejection, visiting map[string]bool, depth int, budget *int) ([]any, bool, error) {
	if depth > 8 {
		return nil, false, errUnrecoverableResponseContext
	}
	result := make([]any, 0, len(items))
	changed := false
	current := -1
	for i := len(items) - 1; i >= 0; i-- {
		if !slices.Contains([]string{"compaction_trigger", "additional_tools"}, str(object(items[i])["type"])) {
			current = i
			break
		}
	}
	for index, raw := range items {
		item := copyOf(object(raw))
		if len(item) == 0 {
			encoded, _ := json.Marshal(raw)
			*budget -= len(encoded) + 1
			if *budget < 0 {
				return nil, false, errUnrecoverableResponseContext
			}
			result = append(result, copyOf(raw))
			continue
		}
		kind := str(item["type"])
		if kind == "reasoning" {
			changed = true
			continue
		}
		if compactionItem(item) {
			digest := digest([]byte(str(item["encrypted_content"])))
			if visiting[digest] {
				return nil, false, errUnrecoverableResponseContext
			}
			prior, err := g.store.responseReplay(scope, item)
			if err != nil {
				return nil, false, err
			}
			if prior == nil {
				return nil, false, errUnrecoverableResponseContext
			}
			visiting[digest] = true
			restored, _, err := g.recoverResponseItems(scope, prior, rejection, visiting, depth+1, budget)
			delete(visiting, digest)
			if err != nil {
				return nil, false, err
			}
			result = append(result, restored...)
			changed = true
			continue
		}
		// A response message has readable content; its opaque token replay is
		// optional. For calls with encrypted-only arguments it is NOT optional.
		if str(item["encrypted_function_args"]) != "" && strings.TrimSpace(str(item["arguments"])) == "" {
			return nil, false, errUnrecoverableResponseContext
		}
		for _, field := range []string{"encrypted_content", "encrypted_function_args", "internal_chat_message_metadata_passthrough"} {
			if item[field] != nil {
				delete(item, field)
				changed = true
			}
		}
		for _, field := range []string{"content", "output"} {
			parts, ok := item[field].([]any)
			if !ok {
				continue
			}
			clean := make([]any, 0, len(parts))
			removed := false
			for _, part := range parts {
				if str(object(part)["type"]) == "encrypted_content" {
					if kind == "agent_message" && index == current {
						return nil, false, errUnrecoverableResponseContext
					}
					removed = true
					continue
				}
				clean = append(clean, part)
			}
			if removed {
				if len(clean) == 0 {
					return nil, false, errUnrecoverableResponseContext
				}
				item[field] = clean
				changed = true
			}
		}
		if kind == "item_reference" && rejection.itemIDs {
			return nil, false, errUnrecoverableResponseContext
		}
		if item["id"] != nil && kind != "item_reference" && (rejection.itemIDs || foreignItemID(item)) {
			delete(item, "id")
			changed = true
		}
		encoded, _ := json.Marshal(item)
		*budget -= len(encoded) + 1
		if *budget < 0 {
			return nil, false, errUnrecoverableResponseContext
		}
		result = append(result, item)
	}
	return result, changed, nil
}

// A terminal error may be the final SSE block without a trailing blank line.
func responsesStreamEvent(event string, data []string) (*responsesRejection, bool) {
	if len(data) == 0 {
		return nil, false
	}
	var payload M
	if json.Unmarshal([]byte(strings.Join(data, "\n")), &payload) != nil {
		return nil, true
	}
	kind := str(payload["type"])
	if kind == "" {
		kind = event
	}
	if len(arrayOf(object(payload["response"])["output"])) > 0 {
		return nil, true
	}
	if kind == "response.failed" || kind == "response.incomplete" || kind == "error" || payload["error"] != nil {
		if kind == "error" && payload["type"] == nil {
			payload["type"] = "error"
		}
		return responsesRejected(400, payload), true
	}
	return nil, !slices.Contains([]string{"response.created", "response.in_progress", "response.queued"}, kind)
}
