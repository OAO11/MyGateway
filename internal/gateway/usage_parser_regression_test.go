package gateway

import "testing"

func TestUsagePreservesReportedTotalAndCacheAliases(t *testing.T) {
	cases := []struct {
		protocol, payload string
		want              M
	}{
		{"responses", `{"usage":{"input_tokens":100,"output_tokens":20,"total_tokens":125,"input_tokens_details":{"cached_tokens":80}}}`, M{"inputTokens": 100, "outputTokens": 20, "cacheReadTokens": 80, "newInputTokens": 20, "totalTokens": 125}},
		{"messages", `{"usage":{"input_tokens":100,"output_tokens":20}}`, M{"inputTokens": 100, "outputTokens": 20, "newInputTokens": 100, "totalTokens": 120}},
		{"messages", `{"usage":{"input_tokens":10,"output_tokens":20,"cache_read_input_tokens":80,"cache_creation":{"ephemeral_5m_input_tokens":3,"ephemeral_1h_input_tokens":7}}}`, M{"inputTokens": 100, "cacheReadTokens": 80, "cacheWriteTokens": 10, "newInputTokens": 20, "totalTokens": 120}},
		{"chat", `{"usage":{"prompt_tokens":100,"completion_tokens":20,"prompt_cache_hit_tokens":80,"total_tokens":120}}`, M{"inputTokens": 100, "cacheReadTokens": 80, "newInputTokens": 20, "totalTokens": 120}},
	}
	for _, c := range cases {
		t.Run(c.protocol+c.payload, func(t *testing.T) {
			p := NewParser(c.protocol, "application/json")
			p.Push([]byte(c.payload), 10)
			got := p.Finish(20)
			for k, v := range c.want {
				if got[k] == nil || num(got[k]) != num(v) {
					t.Errorf("%s=%v want %v", k, got[k], v)
				}
			}
		})
	}
}
func TestUsageSniffsMislabeledSSEAndStopsTimingAtTerminal(t *testing.T) {
	p := NewParser("responses", "application/json")
	p.Push([]byte("event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"hello\"}\n\n"), 12)
	p.Push([]byte("event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"input_tokens\":10,\"output_tokens\":2}}}\n\n"), 40)
	got := p.Finish(900)
	if num(got["totalTokens"]) != 12 || num(got["firstTokenMs"]) != 12 || num(got["durationMs"]) != 40 {
		t.Fatalf("wrong usage/timing: %v", got)
	}
}

func TestUsageDoesNotTurnInvalidCacheIntoZero(t *testing.T) {
	for _, usage := range []string{`{"input_tokens":10,"output_tokens":2,"cache_read_input_tokens":-1}`, `{"input_tokens":10,"output_tokens":2,"cache_creation":{"ephemeral_5m_input_tokens":"invalid"}}`} {
		p := NewParser("messages", "application/json")
		p.Push([]byte(`{"usage":`+usage+`}`), 10)
		got := p.Finish(20)
		if got["inputTokens"] != nil || got["totalTokens"] != nil || got["usageNote"] != "invalid_usage" {
			t.Fatalf("invalid cache produced invented totals: %v", got)
		}
	}
}
func TestUsageSSEChunkBoundariesDoNotDropUsageOrCountHeartbeats(t *testing.T) {
	wire := []byte(": heartbeat\n\nevent: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"hi\"}\n\nevent: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"input_tokens\":10,\"output_tokens\":2,\"input_tokens_details\":{\"cached_tokens\":8}}}}\n\n")
	for _, step := range []int{1, 2, 3, 7, 10000} {
		p := NewParser("responses", "application/json")
		for i := 0; i < len(wire); i += step {
			p.Push(wire[i:min(i+step, len(wire))], float64(i+1))
		}
		got := p.Finish(900)
		if num(got["totalTokens"]) != 12 || num(got["cacheReadTokens"]) != 8 || num(got["newInputTokens"]) != 2 || got["firstTokenMs"] == nil || got["durationMs"] == nil {
			t.Fatalf("chunk size %d: %v", step, got)
		}
	}
	p := NewParser("responses", "text/event-stream")
	p.Push([]byte(": heartbeat\n\n"), 10)
	if p.Finish(20)["firstTokenMs"] != nil {
		t.Fatal("heartbeat counted as first token")
	}
}
