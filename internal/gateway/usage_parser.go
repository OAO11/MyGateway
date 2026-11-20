package gateway

import (
	"bytes"
	"encoding/json"
	"math"
	"regexp"
	"slices"
	"strings"
)

type UsageParser struct {
	protocol                   string
	SSE, Terminal, StreamError bool
	checkGeneration, Generated bool // Only explicit diagnostics need to inspect generation output.
	buffer                     []byte
	data                       []string
	event                      string
	size                       int
	discard, lineOverflow      bool
	values                     M
	invalid                    map[string]bool
	FirstToken                 any
	TerminalMs                 any
	detected                   bool
	Note, ErrorMessage         string
	reportedEffort             string
	effortPriority             int
	modelReport                modelReport
	secrets                    []string
	onPayload                  func(M)
}

func NewParser(protocol, contentType string, secrets ...string) *UsageParser {
	return &UsageParser{protocol: protocol, SSE: strings.Contains(strings.ToLower(contentType), "text/event-stream"), values: M{}, invalid: map[string]bool{}, secrets: secrets}
}

const captureLimit = 4 * 1024 * 1024

func (p *UsageParser) numeric(key string, v any) {
	if v == nil {
		return
	}
	n, ok := v.(float64)
	if !ok || n < 0 || n > 1e12 || math.Trunc(n) != n {
		p.Note = "invalid_usage"
		p.invalid[key] = true
		delete(p.values, key)
		return
	}
	delete(p.invalid, key)
	p.values[key] = n
}
func (p *UsageParser) usage(raw any) {
	u := object(raw)
	p.numeric("total", u["total_tokens"])
	if p.protocol == "messages" {
		for k, f := range map[string]string{"baseInput": "input_tokens", "output": "output_tokens", "read": "cache_read_input_tokens", "write": "cache_creation_input_tokens"} {
			p.numeric(k, u[f])
		}
		if u["cache_creation_input_tokens"] == nil {
			creation := object(u["cache_creation"])
			if creation["ephemeral_5m_input_tokens"] != nil || creation["ephemeral_1h_input_tokens"] != nil {
				p.numeric("write5m", creation["ephemeral_5m_input_tokens"])
				p.numeric("write1h", creation["ephemeral_1h_input_tokens"])
				if p.invalid["write5m"] || p.invalid["write1h"] {
					p.invalid["write"] = true
					delete(p.values, "write")
				} else {
					p.numeric("write", num(p.values["write5m"])+num(p.values["write1h"]))
				}
			}
		}
		return
	}
	input, output, detail, outDetail := "input_tokens", "output_tokens", "input_tokens_details", "output_tokens_details"
	if p.protocol == "chat" {
		input, output, detail, outDetail = "prompt_tokens", "completion_tokens", "prompt_tokens_details", "completion_tokens_details"
	}
	p.numeric("input", u[input])
	p.numeric("output", u[output])
	d := object(u[detail])
	if d["cached_tokens"] != nil {
		p.numeric("read", d["cached_tokens"])
	} else if u["cache_read_input_tokens"] != nil {
		p.numeric("read", u["cache_read_input_tokens"])
	} else {
		p.numeric("read", u["prompt_cache_hit_tokens"])
	}
	if d["cache_write_tokens"] != nil {
		p.numeric("write", d["cache_write_tokens"])
	} else {
		p.numeric("write", u["cache_creation_input_tokens"])
	}
	p.numeric("reasoning", object(u[outDetail])["reasoning_tokens"])
}
func (p *UsageParser) content(ms float64) {
	if p.FirstToken == nil {
		p.FirstToken = ms
	}
}

func generationContent(protocol, kind string, m M) bool {
	switch protocol {
	case "responses":
		if kind == "response.completed" {
			m = object(m["response"])
		}
		if m["object"] != "response" || m["status"] == "failed" || m["status"] == "incomplete" {
			return false
		}
		for _, v := range arrayOf(m["output"]) {
			item := object(v)
			if item["type"] == "function_call" && str(item["name"]) != "" {
				return true
			}
			for _, block := range arrayOf(item["content"]) {
				b := object(block)
				if str(b["text"]) != "" || str(b["refusal"]) != "" {
					return true
				}
			}
		}
	case "messages":
		if kind != "message" {
			return false
		}
		for _, v := range arrayOf(m["content"]) {
			b := object(v)
			if str(b["text"]) != "" || str(b["thinking"]) != "" || b["type"] == "tool_use" && str(b["name"]) != "" {
				return true
			}
		}
	case "chat":
		for _, v := range arrayOf(m["choices"]) {
			msg := object(object(v)["message"])
			if str(msg["content"]) != "" || str(msg["reasoning_content"]) != "" || str(msg["refusal"]) != "" || len(arrayOf(msg["tool_calls"])) > 0 {
				return true
			}
		}
	}
	return false
}
func (p *UsageParser) payload(m M, ms float64) {
	if p.onPayload != nil {
		p.onPayload(m)
	}
	kind := str(m["type"])
	if kind == "" {
		kind = p.event
	}
	response := object(m["response"])
	if p.checkGeneration && !p.Generated && generationContent(p.protocol, kind, m) {
		p.Generated = true
	}
	if m["error"] != nil || response["error"] != nil || slices.Contains([]string{"error", "response.failed", "response.incomplete"}, kind) {
		p.StreamError = true
		p.ErrorMessage = errorText(m)
	}
	if m["code"] != nil && str(m["message"]) != "" {
		p.ErrorMessage = str(m["message"])
	}
	if slices.Contains([]string{"message_stop", "response.completed", "response.failed", "response.incomplete"}, kind) {
		p.Terminal = true
		if p.TerminalMs == nil {
			p.TerminalMs = ms
		}
	}
	if !p.StreamError {
		p.observeEffort(m, kind)
		p.observeModel(m, kind)
	}
	switch p.protocol {
	case "responses":
		u := response["usage"]
		if u == nil {
			u = m["usage"]
		}
		p.usage(u)
		if p.SSE && slices.Contains([]string{"response.output_text.delta", "response.reasoning_text.delta", "response.reasoning_summary_text.delta", "response.function_call_arguments.delta", "response.refusal.delta", "response.audio.delta", "response.output_audio.delta"}, kind) && str(m["delta"]) != "" {
			p.content(ms)
		}
	case "messages":
		p.usage(object(m["message"])["usage"])
		p.usage(m["usage"])
		d := object(m["delta"])
		if p.SSE && (kind == "content_block_delta" && (str(d["text"]) != "" || str(d["thinking"]) != "" || str(d["partial_json"]) != "") || kind == "content_block_start" && str(object(m["content_block"])["text"]) != "") {
			p.content(ms)
		}
	case "chat":
		p.usage(m["usage"])
		choices, _ := m["choices"].([]any)
		for _, c := range choices {
			d := object(object(c)["delta"])
			hit := str(d["content"]) != "" || str(d["reasoning_content"]) != "" || str(object(d["function_call"])["arguments"]) != ""
			tools, _ := d["tool_calls"].([]any)
			for _, t := range tools {
				hit = hit || str(object(object(t)["function"])["arguments"]) != ""
			}
			if p.SSE && hit {
				p.content(ms)
			}
		}
	}
}
func errorText(m M) string {
	if e := m["error"]; e != nil {
		if s, ok := e.(string); ok {
			return s
		}
		if s := str(object(e)["message"]); s != "" {
			return s
		}
	}
	if e := object(m["response"])["error"]; e != nil {
		return str(object(e)["message"])
	}
	return str(m["message"])
}

var credentialPattern = regexp.MustCompile(`(?i)(bearer\s+|(?:api[_-]?key|authorization|token)\s*[:=]\s*)[^\s,;"<>]+`)

func SanitizeError(s string, secrets ...string) string {
	for _, secret := range secrets {
		if secret != "" {
			s = strings.ReplaceAll(s, secret, "[已隐藏]")
		}
	}
	s = credentialPattern.ReplaceAllString(s, "$1[已隐藏]")
	s = strings.Map(func(r rune) rune {
		if r < 32 && r != '\n' && r != '\t' {
			return -1
		}
		return r
	}, s)
	r := []rune(s)
	if len(r) > 2000 {
		s = string(r[:2000]) + "…"
	}
	return s
}
func (p *UsageParser) parse(data string, ms float64) {
	if strings.TrimSpace(data) == "[DONE]" {
		p.Terminal = true
		if p.TerminalMs == nil {
			p.TerminalMs = ms
		}
		return
	}
	m := M{}
	if json.Unmarshal([]byte(data), &m) != nil {
		p.Note = "invalid_payload"
		return
	}
	p.payload(m, ms)
}
func (p *UsageParser) line(line string, ms float64) {
	line = strings.TrimSuffix(line, "\r")
	if line == "" {
		if !p.discard && len(p.data) > 0 {
			p.parse(strings.Join(p.data, "\n"), ms)
		}
		p.data = nil
		p.size = 0
		p.event = ""
		p.discard = false
		return
	}
	if p.discard || strings.HasPrefix(line, ":") {
		return
	}
	if strings.HasPrefix(line, "event:") {
		p.event = strings.TrimSpace(line[6:])
	}
	if strings.HasPrefix(line, "data:") {
		v := strings.TrimPrefix(line[5:], " ")
		p.size += len(v)
		if p.size > captureLimit {
			p.Note = "capture_limit"
			p.discard = true
			p.data = nil
		} else {
			p.data = append(p.data, v)
		}
	}
}
func (p *UsageParser) Push(chunk []byte, ms float64) {
	if !p.SSE && !p.detected {
		p.buffer = append(p.buffer, chunk...)
		prefix := bytes.TrimLeft(bytes.TrimPrefix(p.buffer, []byte{0xef, 0xbb, 0xbf}), " \t\r\n")
		if len(prefix) == 0 {
			p.buffer = nil
			return
		}
		if prefix[0] == ':' || bytes.HasPrefix(prefix, []byte("data:")) || bytes.HasPrefix(prefix, []byte("event:")) {
			p.SSE = true
		} else if len(prefix) < 6 && prefix[0] != '{' && prefix[0] != '[' {
			return
		}
		p.detected = true
		chunk = prefix
		p.buffer = nil
	}
	if !p.SSE {
		if p.discard {
			return
		}
		p.size += len(chunk)
		if p.size > captureLimit {
			p.Note = "capture_limit"
			p.discard = true
			p.buffer = nil
			return
		}
		p.buffer = append(p.buffer, chunk...)
		return
	}
	p.buffer = append(p.buffer, chunk...)
	for {
		n := bytes.IndexByte(p.buffer, '\n')
		if n < 0 {
			break
		}
		line := p.buffer[:n]
		p.buffer = p.buffer[n+1:]
		if p.lineOverflow {
			p.lineOverflow = false
			continue
		}
		p.line(string(line), ms)
	}
	if len(p.buffer) > captureLimit {
		p.buffer = nil
		p.data = nil
		p.discard = true
		p.lineOverflow = true
		p.Note = "capture_limit"
	}
}
func sumKnown(v ...any) any {
	sum := float64(0)
	for _, x := range v {
		if x == nil {
			return nil
		}
		sum += num(x)
	}
	return sum
}
func (p *UsageParser) Finish(ms float64) M {
	if p.SSE {
		if len(p.buffer) > 0 {
			p.line(string(p.buffer), ms)
		}
		if !p.discard && len(p.data) > 0 {
			p.parse(strings.Join(p.data, "\n"), ms)
		}
	} else if !p.discard && len(bytes.TrimSpace(p.buffer)) > 0 {
		p.parse(string(p.buffer), ms)
	}
	v := p.values
	input, output, read, write := v["input"], v["output"], v["read"], v["write"]
	var added any
	if p.protocol == "messages" {
		if v["baseInput"] != nil && !p.invalid["read"] && !p.invalid["write"] {
			input = num(v["baseInput"]) + num(read) + num(write)
			added = num(v["baseInput"]) + num(write)
		}
	} else if input != nil && read != nil {
		if num(read) <= num(input) {
			added = num(input) - num(read)
		} else {
			p.Note = "invalid_usage"
		}
	}
	total := v["total"]
	if total == nil {
		total = sumKnown(input, output)
	}
	state := "missing"
	if total != nil {
		state = "complete"
	} else if len(v) > 0 {
		state = "partial"
	}
	if p.SSE && !p.Terminal {
		if total != nil {
			total = nil
			state = "partial"
		}
		if p.Note == "" {
			p.Note = "incomplete_stream"
		}
	}
	result := M{"durationMs": p.TerminalMs, "inputTokens": input, "newInputTokens": added, "outputTokens": output, "cacheReadTokens": read, "cacheWriteTokens": write, "reasoningTokens": v["reasoning"], "totalTokens": total, "firstTokenMs": p.FirstToken, "usageState": state, "usageNote": nilIfEmpty(p.Note)}
	if !p.StreamError && (!p.SSE || p.Terminal) && p.reportedEffort != "" {
		result["reportedReasoningEffort"] = p.reportedEffort
	}
	if !p.StreamError && !p.modelReport.failed && (!p.SSE || p.Terminal) {
		result["reportedModel"] = p.modelReport.name
	}
	return result
}
func nilIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}
