package gateway

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestReportedModelEvidence(t *testing.T) {
	const sse = "text/event-stream"
	frames := func(events ...string) string { return "data: " + strings.Join(events, "\n\ndata: ") + "\n\n" }
	for _, tc := range []struct{ name, protocol, content, payload, want string }{
		{"Responses JSON", "responses", "application/json", `{"object":"response","model":"gpt-6-luna"}`, "gpt-6-luna"},
		{"Chat JSON", "chat", "application/json", `{"choices":[],"model":"vendor/model:extended"}`, "vendor/model:extended"},
		{"Messages JSON", "messages", "application/json", `{"type":"message","model":"claude-model"}`, "claude-model"},
		{"final Responses beats provisional", "responses", sse, frames(`{"type":"response.created","response":{"model":"alias"}}`, `{"type":"response.completed","response":{"model":"final"}}`), "final"},
		{"Codex routing metadata beats alias", "responses", sse, frames(`{"type":"response.created","response":{"model":"alias"}}`, `{"type":"response.metadata","headers":{"OpenAI-Model":"routed"}}`, `{"type":"response.completed","response":{"model":"alias"}}`), "routed"},
		{"nested Codex routing header", "responses", sse, frames(`{"type":"response.completed","response":{"headers":{"X-OpenAI-Model":["luna"]},"model":"alias"}}`), "luna"},
		{"Messages start", "messages", sse, frames(`{"type":"message_start","message":{"model":"claude-model"}}`, `{"type":"message_stop"}`), "claude-model"},
		{"Chat chunks", "chat", sse, frames(`{"object":"chat.completion.chunk","model":"m"}`, `{"choices":[],"model":"m"}`, `[DONE]`), "m"},
		{"peer conflict stays unknown", "chat", sse, frames(`{"choices":[],"model":"a"}`, `{"choices":[],"model":"b"}`, `{"choices":[],"model":"a"}`, `[DONE]`), ""},
		{"no nested content", "chat", "application/json", `{"choices":[{"message":{"model":"guess"}}]}`, ""},
		{"no echoed error", "messages", "application/json", `{"type":"error","error":{},"model":"guess"}`, ""},
		{"no echoed request", "responses", "application/json", `{"input":"hello","model":"guess"}`, ""},
		{"no assistant metadata", "responses", sse, frames(`{"type":"response.output_text.delta","headers":{"openai-model":"guess"},"model":"guess"}`, `{"type":"response.completed"}`), ""},
		{"no incomplete stream", "responses", sse, frames(`{"type":"response.created","response":{"model":"guess"}}`), ""},
		{"no error stream", "chat", sse, frames(`{"choices":[],"model":"guess"}`, `{"error":{}}`, `[DONE]`), ""},
		{"no control characters", "chat", "application/json", `{"choices":[],"model":"model\nother"}`, ""},
		{"no unbounded metadata", "chat", "application/json", `{"choices":[],"model":"` + strings.Repeat("m", 1024) + `"}`, ""},
		{"no credential in metadata", "chat", "application/json", `{"choices":[],"model":"prefix-fixture-secret"}`, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := NewParser(tc.protocol, tc.content, "fixture-secret")
			for _, b := range []byte(tc.payload) {
				p.Push([]byte{b}, 1)
			}
			if got := str(p.Finish(2)["reportedModel"]); got != tc.want {
				t.Fatalf("reported %q, want %q", got, tc.want)
			}
		})
	}
}

func TestReportedModelThroughGatewayAndLog(t *testing.T) {
	b := syncStatusBackend(t)
	const id = "p_123456789abc/fixture-model"
	var header, payload string
	var status int
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var upstream M
		if err := json.NewDecoder(r.Body).Decode(&upstream); err != nil || upstream["model"] != "gpt-6-astra" {
			t.Errorf("wrong forwarded model: %v", upstream["model"])
		}
		w.Header().Set("Content-Type", "application/json")
		if header != "" {
			w.Header().Set("OpenAI-Model", header)
		}
		w.WriteHeader(status)
		_, _ = w.Write([]byte(payload))
	}))
	defer ts.Close()
	cipher, _ := b.Store.Encrypt("fixture-only")
	if err := b.Store.Update(func(s *State) error {
		p := &s.Providers[0]
		p.BaseURL, p.Secret = ts.URL, cipher
		p.Models[0].RequestModel = "gpt-6-astra"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := b.setClient(syncStatusPayload("codex")); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		status                int
		header, payload, want string
	}{
		{200, "gpt-6-luna", `{"object":"response","model":"gpt-6-astra"}`, "gpt-6-luna"},
		{200, "", `{"object":"response","model":"gpt-6-astra"}`, "gpt-6-astra"},
		{200, "", `{"object":"response"}`, ""},
		{200, "gpt-6-luna", `{"object":"response","status":"failed","model":"gpt-6-luna"}`, ""},
		{400, "gpt-6-luna", `{"object":"response","model":"gpt-6-luna"}`, ""},
	} {
		status, header, payload = tc.status, tc.header, tc.payload
		req := httptest.NewRequest("POST", "/codex/v1/responses", strings.NewReader(`{"model":"`+id+`","input":"hello"}`))
		req.Header.Set("Authorization", "Bearer "+b.Store.Snapshot().GatewayToken)
		w := httptest.NewRecorder()
		b.Gateway.ServeHTTP(w, req)
		result, err := b.Usage.Query(M{"tab": "requests", "pageSize": 10})
		if err != nil {
			t.Fatal(err)
		}
		row := result["rows"].([]M)[0]
		if w.Code != status || w.Body.String() != payload || row["reportedModel"] != tc.want || row["clientModel"] != id || row["upstreamModel"] != "gpt-6-astra" || row["model"] != "fixture-model" {
			t.Fatalf("unexpected response or logged route: %d %#v", w.Code, row)
		}
	}
}
