package gateway

import (
	"bytes"
	"compress/flate"
	"compress/gzip"
	"compress/zlib"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/andybalholm/brotli"
)

const foreignReasoningError = `{"error":{"message":"OpenAI Responses bad request: The encrypted content for item rs_foreign could not be verified. Reason: Encrypted content could not be decrypted or parsed. [trace_id=fixture]","type":"invalid_request_error","code":null}}`

func responseFixture(t *testing.T, handler http.HandlerFunc) *Backend {
	t.Helper()
	b := syncStatusBackend(t)
	upstream := httptest.NewServer(handler)
	t.Cleanup(upstream.Close)
	err := b.Store.Update(func(s *State) error {
		template := s.Providers[0]
		template.Models[0].ReasoningLevels = []string{"high", "xhigh", "ultra"}
		s.Providers = nil
		for i, id := range []string{"p_123456789abc", "p_223456789abc", "p_323456789abc"} {
			p := copyOf(template)
			p.ID, p.Name, p.BaseURL = id, fmt.Sprintf("Provider %d", i), upstream.URL+"/"+id+"/v1"
			var e error
			p.Secret, e = b.Store.Encrypt("provider-key-" + id)
			if e != nil {
				return e
			}
			extra, e := b.Store.Encrypt("unused-provider-key-" + id)
			if e != nil {
				return e
			}
			p.KeyCiphers = []string{extra} // Even errors must never trigger key failover.
			s.Providers = append(s.Providers, p)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	payload := syncStatusPayload("codex")
	payload["mode"] = "aggregate"
	payload["providerIds"] = []string{"p_123456789abc", "p_223456789abc", "p_323456789abc"}
	payload["modelIds"] = []string{"p_123456789abc/fixture-model", "p_223456789abc/fixture-model", "p_323456789abc/fixture-model"}
	if err := b.setClient(payload); err != nil {
		t.Fatal(err)
	}
	return b
}

func postResponse(t *testing.T, b *Backend, model, endpoint, session string, body M) *httptest.ResponseRecorder {
	t.Helper()
	request := copyOf(body)
	request["model"] = model
	data, err := json.Marshal(request)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("POST", "/codex/v1/"+endpoint, bytes.NewReader(data))
	req.Header.Set("Authorization", "Bearer "+b.Store.Snapshot().GatewayToken)
	req.Header.Set("User-Agent", "codex_cli_rs/0.169.0")
	req.Header.Set("Session_id", session)
	w := httptest.NewRecorder()
	b.Gateway.ServeHTTP(w, req)
	return w
}

func visibleResponseHistory() []any {
	return []any{
		M{"type": "message", "role": "user", "content": []any{M{"type": "input_text", "text": "Keep editing the existing project and remember the earlier decision."}}},
		M{"type": "message", "id": "msg_old", "role": "assistant", "content": []any{M{"type": "output_text", "text": "I will preserve the existing files."}}},
		M{"type": "function_call", "id": "fc_old", "call_id": "call_1", "name": "shell", "arguments": `{"command":"read config"}`},
		M{"type": "function_call_output", "call_id": "call_1", "output": "the original configuration"},
	}
}
func withForeignReasoning() []any {
	return append(visibleResponseHistory(), M{"type": "reasoning", "id": "rs_foreign", "summary": []any{}, "encrypted_content": "opaque-from-provider-a"})
}
func hasReasoning(input any) bool {
	for _, raw := range arrayOf(input) {
		if str(object(raw)["type"]) == "reasoning" {
			return true
		}
	}
	return false
}

func writeEncodedResponse(t *testing.T, w http.ResponseWriter, status int, contentType, encoding, text string) {
	t.Helper()
	var buf bytes.Buffer
	var writer io.WriteCloser
	switch encoding {
	case "gzip":
		writer = gzip.NewWriter(&buf)
	case "br":
		writer = brotli.NewWriter(&buf)
	case "deflate":
		writer = zlib.NewWriter(&buf)
	case "raw-deflate":
		writer, _ = flate.NewWriter(&buf, flate.DefaultCompression)
		encoding = "deflate"
	default:
		buf.WriteString(text)
	}
	if writer != nil {
		_, _ = io.WriteString(writer, text)
		_ = writer.Close()
	}
	w.Header().Set("Content-Type", contentType)
	if encoding != "" {
		w.Header().Set("Content-Encoding", encoding)
	}
	w.WriteHeader(status)
	_, _ = w.Write(buf.Bytes())
}

func TestResponsesContinueAcrossProvidersWithForeignReasoning(t *testing.T) {
	var mu sync.Mutex
	calls := map[string]int{}
	b := responseFixture(t, func(w http.ResponseWriter, r *http.Request) {
		id := strings.Split(r.URL.Path, "/")[1]
		if r.Header.Get("Authorization") != "Bearer provider-key-"+id || r.Header.Get("Session_id") != "same-thread" || r.Header.Get("User-Agent") != "codex_cli_rs/0.169.0" {
			t.Error("selected credentials or client metadata changed")
		}
		var body M
		_ = json.NewDecoder(r.Body).Decode(&body)
		if ReasoningFromRequest(body, "responses") != "ultra" {
			t.Error("compatibility changed effort")
		}
		mu.Lock()
		calls[id]++
		mu.Unlock()
		if hasReasoning(body["input"]) {
			w.WriteHeader(400)
			io.WriteString(w, foreignReasoningError)
			return
		}
		if !reflect.DeepEqual(body["input"], visibleResponseHistory()) {
			t.Errorf("visible history/tool pairing changed: %v", body["input"])
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"id":"continued","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"continue"}]}],"usage":{"input_tokens":4,"output_tokens":2,"total_tokens":6}}`)
	})
	for _, id := range []string{"p_123456789abc", "p_223456789abc", "p_323456789abc", "p_123456789abc"} {
		w := postResponse(t, b, id+"/fixture-model", "responses", "same-thread", M{"input": withForeignReasoning(), "reasoning": M{"effort": "ULTRA"}})
		if w.Code != 200 || !strings.Contains(w.Body.String(), "continued") {
			t.Fatalf("cannot continue on %s: %d %s", id, w.Code, w.Body.String())
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if calls["p_123456789abc"] != 4 || calls["p_223456789abc"] != 2 || calls["p_323456789abc"] != 2 {
		t.Fatalf("unexpected attempts: %v", calls)
	}
	result, err := b.Usage.Query(M{"tab": "requests", "pageSize": 20})
	if err != nil {
		t.Fatal(err)
	}
	rows := result["rows"].([]M)
	if len(rows) != 4 {
		t.Fatalf("retry inflated request logs: %v", rows)
	}
	for _, row := range rows {
		if row["outcome"] != "success" || row["reasoningEffort"] != "ultra" || integer(row["totalTokens"]) != 6 {
			t.Fatalf("wrong final request log: %v", row)
		}
	}
}

func TestResponsesCompatibilityHandlesCompressedHTTPAndEarlySSE(t *testing.T) {
	for _, stream := range []bool{false, true} {
		for _, encoding := range []string{"", "gzip", "br", "deflate", "raw-deflate"} {
			t.Run(fmt.Sprintf("stream=%v/%s", stream, encoding), func(t *testing.T) {
				calls := 0
				b := responseFixture(t, func(w http.ResponseWriter, r *http.Request) {
					calls++
					if calls == 1 {
						if stream {
							failure := "event: response.created\r\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"failed-attempt\",\"output\":[]}}\r\n\r\n: keepalive\r\n\r\nevent: response.in_progress\r\ndata: {\"type\":\"response.in_progress\"}\r\n\r\nevent: response.failed\r\ndata: {\"type\":\"response.failed\",\"response\":" + foreignReasoningError + "}\r\n\r\n"
							writeEncodedResponse(t, w, 200, "text/event-stream", encoding, failure)
						} else {
							writeEncodedResponse(t, w, 400, "application/json", encoding, foreignReasoningError)
						}
						return
					}
					var body M
					_ = json.NewDecoder(r.Body).Decode(&body)
					if hasReasoning(body["input"]) {
						t.Error("foreign reasoning survived retry")
					}
					w.Header().Set("Content-Type", "text/event-stream")
					io.WriteString(w, "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"continued\",\"output\":[],\"usage\":{\"input_tokens\":1,\"output_tokens\":1,\"total_tokens\":2}}}\n\n")
				})
				w := postResponse(t, b, "p_223456789abc/fixture-model", "responses", "same-thread", M{"input": withForeignReasoning(), "stream": true})
				if w.Code != 200 || calls != 2 || !strings.Contains(w.Body.String(), "continued") || strings.Contains(w.Body.String(), "failed-attempt") || strings.Contains(w.Body.String(), "could not be verified") {
					t.Fatalf("early error leaked or not recovered: attempts=%d status=%d %s", calls, w.Code, w.Body.String())
				}
			})
		}
	}
}

func TestResponsesCompatibilityNeverRetriesAfterOutputOrUnrelatedErrors(t *testing.T) {
	cases := []struct {
		name              string
		status            int
		contentType, body string
	}{
		{"auth", 401, "application/json", foreignReasoningError},
		{"permission", 403, "application/json", foreignReasoningError},
		{"rate-limit", 429, "application/json", foreignReasoningError},
		{"server-failure", 503, "application/json", foreignReasoningError},
		{"ordinary-bad-request", 400, "application/json", `{"error":{"message":"Unsupported model"}}`},
		{"message-is-not-an-error", 400, "application/json", `{"output":[{"text":"The encrypted content could not be verified"}]}`},
		{"already-output", 200, "text/event-stream", "data: {\"type\":\"response.output_text.delta\",\"delta\":\"visible\"}\n\ndata: {\"type\":\"response.failed\",\"response\":" + foreignReasoningError + "}\n\n"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			b := responseFixture(t, func(w http.ResponseWriter, r *http.Request) {
				calls++
				writeEncodedResponse(t, w, tc.status, tc.contentType, "", tc.body)
			})
			w := postResponse(t, b, "p_223456789abc/fixture-model", "responses", "same-thread", M{"input": withForeignReasoning(), "stream": true})
			if calls != 1 || w.Code != tc.status || w.Body.String() != tc.body {
				t.Fatalf("unrelated/already visible response changed: %d %d %s", calls, w.Code, w.Body.String())
			}
		})
	}
}

func TestResponsesCompatibilityOnlyRetriesOnceAndPreservesNormalCiphertext(t *testing.T) {
	for _, reject := range []bool{false, true} {
		t.Run(fmt.Sprint(reject), func(t *testing.T) {
			calls := 0
			b := responseFixture(t, func(w http.ResponseWriter, r *http.Request) {
				calls++
				var body M
				_ = json.NewDecoder(r.Body).Decode(&body)
				if calls == 1 && !reflect.DeepEqual(body["input"], withForeignReasoning()) {
					t.Error("normal history was proactively stripped")
				}
				if reject {
					w.WriteHeader(400)
					io.WriteString(w, foreignReasoningError)
				} else {
					io.WriteString(w, `{"id":"normal-success"}`)
				}
			})
			w := postResponse(t, b, "p_223456789abc/fixture-model", "responses", "same-thread", M{"input": withForeignReasoning()})
			want := 1
			if reject {
				want = 2
			}
			if calls != want {
				t.Fatalf("attempts=%d want %d", calls, want)
			}
			if reject && w.Body.String() != foreignReasoningError {
				t.Fatal("final upstream error was masked")
			}
		})
	}
}
