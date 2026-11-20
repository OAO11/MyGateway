package gateway

import (
	"database/sql"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestReportedEffortEvidence(t *testing.T) {
	for _, tc := range []struct{ name, protocol, content, payload, want string }{
		{"regular JSON", "responses", "application/json", `{"object":"response","reasoning":{"effort":" XHIGH "}}`, "xhigh"},
		{"completed frame", "responses", "text/event-stream", "data: {\"type\":\"response.completed\",\"response\":{\"reasoning\":{\"effort\":\"high\"}}}\n\n", "high"},
		{"final beats provisional", "responses", "text/event-stream", "data: {\"type\":\"response.created\",\"response\":{\"reasoning\":{\"effort\":\"max\"}}}\n\ndata: {\"type\":\"response.completed\",\"response\":{\"reasoning\":{\"effort\":\"high\"}}}\n\n", "high"},
		{"explicit chat metadata", "chat", "application/json", `{"choices":[],"reasoning_effort":"high"}`, "high"},
		{"messages extension", "messages", "text/event-stream", "data: {\"type\":\"message_start\",\"message\":{\"output_config\":{\"effort\":\"high\"}}}\n\ndata: {\"type\":\"message_stop\"}\n\n", "high"},
		{"tokens only", "responses", "application/json", `{"usage":{"output_tokens_details":{"reasoning_tokens":5}}}`, ""},
		{"not assistant content", "chat", "application/json", `{"choices":[{"message":{"content":"high","reasoning_effort":"high"}}]}`, ""},
		{"unknown value", "responses", "application/json", `{"reasoning":{"effort":"untrusted-string"}}`, ""},
		{"numeric budget", "messages", "application/json", `{"thinking":{"type":"enabled","budget_tokens":1024}}`, ""},
		{"error echo", "responses", "application/json", `{"error":{"message":"bad"},"reasoning":{"effort":"high"}}`, ""},
		{"interrupted provisional", "responses", "text/event-stream", "data: {\"type\":\"response.created\",\"response\":{\"reasoning\":{\"effort\":\"high\"}}}\n\n", ""},
		{"conflicting reports", "chat", "text/event-stream", "data: {\"reasoning_effort\":\"high\"}\n\ndata: {\"reasoning_effort\":\"low\"}\n\ndata: [DONE]\n\n", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := NewParser(tc.protocol, tc.content)
			for _, b := range []byte(tc.payload) {
				p.Push([]byte{b}, 1)
			}
			if got := str(p.Finish(2)["reportedReasoningEffort"]); got != tc.want {
				t.Fatalf("reported %q, want %q", got, tc.want)
			}
		})
	}
}

func TestFixedRouteEffortEvidence(t *testing.T) {
	b := syncStatusBackend(t)
	code := 200
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(code)
		_, _ = w.Write([]byte(`{"type":"message","output_config":{"effort":"high"}}`))
	}))
	defer server.Close()
	cipher, _ := b.Store.Encrypt("fixture-only")
	if err := b.Store.Update(func(s *State) error {
		p := &s.Providers[0]
		p.BaseURL = server.URL
		p.Secret = cipher
		p.Protocols = []string{"messages"}
		p.Models[0].ReasoningLevels = []string{"high", "xhigh", "max"}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := b.setClient(syncStatusPayload("claude")); err != nil {
		t.Fatal(err)
	}
	for _, status := range []int{200, 400} {
		code = status
		req := httptest.NewRequest("POST", "/claude/v1/messages", strings.NewReader(`{"model":"p_123456789abc/fixture-model?effort=xhigh","output_config":{"effort":"max"}}`))
		req.Header.Set("Authorization", "Bearer "+b.Store.Snapshot().GatewayToken)
		w := httptest.NewRecorder()
		b.Gateway.ServeHTTP(w, req)
		result, err := b.Usage.Query(M{"tab": "requests", "pageSize": 10})
		if err != nil {
			t.Fatal(err)
		}
		row := result["rows"].([]M)[0]
		if w.Code != status || row["requestedReasoningEffort"] != "max" || row["reasoningEffort"] != "xhigh" || (status == 200 && row["reportedReasoningEffort"] != "high") || (status == 400 && row["reportedReasoningEffort"] != nil) {
			t.Fatalf("status %d: %#v", w.Code, row)
		}
	}
}

func TestEvidenceColumnsUpgradeExistingChunk(t *testing.T) {
	root := t.TempDir()
	u, err := OpenUsage(root)
	if err != nil {
		t.Fatal(err)
	}
	if err = u.Record(M{"id": "before", "client": "codex", "startedAt": time.Now().UnixMilli(), "reasoningEffort": "max"}); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(u.dir, "chunks", u.chunks[0].Name)
	u.Close()
	old, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = old.Exec("ALTER TABLE usage_requests DROP COLUMN requestedReasoningEffort;ALTER TABLE usage_requests DROP COLUMN reportedReasoningEffort;ALTER TABLE usage_requests DROP COLUMN reportedModel"); err != nil {
		t.Fatal(err)
	}
	old.Close()
	u, err = OpenUsage(root)
	if err != nil {
		t.Fatal(err)
	}
	defer u.Close()
	result, err := u.Query(M{"range": "all"})
	if err != nil {
		t.Fatal(err)
	}
	r := result["rows"].([]M)[0]
	if r["reasoningEffort"] != "max" || r["requestedReasoningEffort"] != nil || r["reportedReasoningEffort"] != nil || r["reportedModel"] != nil {
		t.Fatalf("inferred historical evidence: %#v", r)
	}
	if err = u.Record(M{"id": "after", "client": "codex", "startedAt": time.Now().UnixMilli(), "reasoningEffort": "max", "reportedReasoningEffort": "high", "reportedModel": "routed-model"}); err != nil {
		t.Fatal(err)
	}
	result, err = u.Query(M{"range": "all", "search": "routed-model"})
	if err != nil || len(result["rows"].([]M)) != 1 || result["rows"].([]M)[0]["reportedModel"] != "routed-model" {
		t.Fatalf("reported model not searchable after migration: %v %v", result, err)
	}
	var version int
	if err = u.cache[u.chunks[0].Name].QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != 1 {
		t.Fatalf("rollback reader compatibility: %d %v", version, err)
	}
}
