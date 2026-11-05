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
	buffer                     []byte
	data                       []string
	event                      string
	size                       int
	discard, lineOverflow      bool
	values                     M
	FirstToken                 any
	Note, ErrorMessage         string
	secrets                    []string
}

func NewParser(protocol, contentType string, secrets ...string) *UsageParser {
	return &UsageParser{protocol: protocol, SSE: strings.Contains(strings.ToLower(contentType), "text/event-stream"), values: M{}, secrets: secrets}
}

const captureLimit = 4 * 1024 * 1024

func (p *UsageParser) numeric(key string, v any) {
	if v == nil {
		return
	}
	n, ok := v.(float64)
	if !ok || n < 0 || n > 1e12 || math.Trunc(n) != n {
		p.Note = "invalid_usage"
		return
	}
	p.values[key] = n
}
func (p *UsageParser) usage(raw any) {
	u := object(raw)
	if p.protocol == "messages" {
		for k, f := range map[string]string{"baseInput": "input_tokens", "output": "output_tokens", "read": "cache_read_input_tokens", "write": "cache_creation_input_tokens"} {
			p.numeric(k, u[f])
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
	p.numeric("read", d["cached_tokens"])
	p.numeric("write", d["cache_write_tokens"])
	p.numeric("reasoning", object(u[outDetail])["reasoning_tokens"])
}
func (p *UsageParser) content(ms float64) {
	if p.FirstToken == nil {
		p.FirstToken = ms
	}
}
func (p *UsageParser) payload(m M, ms float64) {
	kind := str(m["type"])
	if kind == "" {
		kind = p.event
	}
	response := object(m["response"])
	if m["error"] != nil || response["error"] != nil || slices.Contains([]string{"error", "response.failed", "response.incomplete"}, kind) {
		p.StreamError = true
		p.ErrorMessage = errorText(m)
	}
	if slices.Contains([]string{"message_stop", "response.completed", "response.failed", "response.incomplete"}, kind) {
		p.Terminal = true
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
		input = sumKnown(v["baseInput"], read, write)
		added = sumKnown(v["baseInput"], write)
	} else if input != nil && read != nil {
		if num(read) <= num(input) {
			added = num(input) - num(read)
		} else {
			p.Note = "invalid_usage"
		}
	}
	total := sumKnown(input, output)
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
	return M{"inputTokens": input, "newInputTokens": added, "outputTokens": output, "cacheReadTokens": read, "cacheWriteTokens": write, "reasoningTokens": v["reasoning"], "totalTokens": total, "firstTokenMs": p.FirstToken, "usageState": state, "usageNote": nilIfEmpty(p.Note)}
}
func nilIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}
