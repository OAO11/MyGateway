package gateway

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

func TestResponsesCompactContextSurvivesProviderSwitchAndRestart(t *testing.T) {
	calls := 0
	suffix := M{"type": "message", "role": "user", "content": []any{M{"type": "input_text", "text": "Continue the same task after switching providers."}}}
	b := responseFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var body M
		_ = json.NewDecoder(r.Body).Decode(&body)
		if strings.HasSuffix(r.URL.Path, "/responses/compact") {
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{"id":"compact-result","output":[{"type":"compaction","id":"cmp_a","encrypted_content":"private-checkpoint-a"}]}`)
			return
		}
		calls++
		for _, raw := range arrayOf(body["input"]) {
			if str(object(raw)["type"]) == "compaction" {
				w.WriteHeader(400)
				io.WriteString(w, foreignReasoningError)
				return
			}
		}
		expected := append(visibleResponseHistory(), suffix)
		if !reflect.DeepEqual(body["input"], expected) {
			t.Errorf("compacted history not restored: %v", body["input"])
		}
		io.WriteString(w, `{"id":"continued-after-compaction"}`)
	})
	compact := postResponse(t, b, "p_123456789abc/fixture-model", "responses/compact", "stable-thread", M{"input": withForeignReasoning()})
	if compact.Code != 200 {
		t.Fatal(compact.Code, compact.Body.String())
	}
	// A fresh Store/Gateway uses only the persisted snapshot, not process RAM.
	reopened, err := OpenStore(b.Store.Dir, b.Store.codec)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	replacement := NewGateway(reopened, b.Usage)
	old := b.Gateway
	b.Gateway = replacement
	defer func() { b.Gateway = old }()
	body := M{"input": []any{M{"type": "compaction", "id": "cmp_a", "encrypted_content": "private-checkpoint-a"}, suffix}}
	w := postResponse(t, b, "p_223456789abc/fixture-model", "responses", "stable-thread", body)
	if w.Code != 200 || calls != 2 || !strings.Contains(w.Body.String(), "continued-after-compaction") {
		t.Fatalf("checkpoint cannot continue after restart: calls=%d %d %s", calls, w.Code, w.Body.String())
	}
	var cipher string
	if err = reopened.db.QueryRow("SELECT cipher FROM response_replay").Scan(&cipher); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(cipher, "original configuration") || strings.Contains(cipher, "earlier decision") || !strings.HasPrefix(cipher, dataCipherPrefix) {
		t.Fatal("context snapshot was not encrypted")
	}
	if strings.Contains(string(mustJSON(t, reopened.Public())), "original configuration") {
		t.Fatal("context leaked in public state")
	}
}
func mustJSON(t *testing.T, value any) []byte {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestResponsesCannotSilentlyEraseUnknownCheckpointOrCurrentAgentTask(t *testing.T) {
	cases := []struct {
		name, session string
		input         []any
	}{
		{"unknown-checkpoint", "same-thread", []any{M{"type": "compaction", "encrypted_content": "unknown-old-checkpoint"}, M{"role": "user", "content": "continue"}}},
		{"new-encrypted-task", "same-thread", []any{M{"type": "reasoning", "encrypted_content": "old-reasoning"}, M{"type": "agent_message", "content": []any{M{"type": "input_text", "text": "Task payload:"}, M{"type": "encrypted_content", "encrypted_content": "only-copy-of-task"}}}}},
		{"encrypted-only-tool-result", "same-thread", []any{M{"type": "function_call_output", "call_id": "call_1", "output": []any{M{"type": "encrypted_content", "encrypted_content": "only-copy-of-result"}}}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			b := responseFixture(t, func(w http.ResponseWriter, r *http.Request) {
				calls++
				w.WriteHeader(400)
				io.WriteString(w, foreignReasoningError)
			})
			w := postResponse(t, b, "p_223456789abc/fixture-model", "responses", tc.session, M{"input": tc.input})
			if calls != 1 || w.Code != 400 || !strings.Contains(w.Body.String(), "原会话未修改") {
				t.Fatalf("fabricated continuation with essential context erased: calls=%d %d %s", calls, w.Code, w.Body.String())
			}
		})
	}
}
func TestResponsesReplayCacheNeverMixesSessionsOrStoresHeaders(t *testing.T) {
	b := syncStatusBackend(t)
	scope := responseReplayScope("codex", http.Header{"Session_id": []string{"thread-a"}})
	if scope == "" {
		t.Fatal("session scope missing")
	}
	if err := b.Store.saveResponseReplay(scope, "blob", visibleResponseHistory()); err != nil {
		t.Fatal(err)
	}
	for _, other := range []string{"", responseReplayScope("codex", http.Header{"Session_id": []string{"thread-b"}}), responseReplayScope("pi", http.Header{"Session_id": []string{"thread-a"}})} {
		if _, err := b.Store.responseReplay(other, M{"encrypted_content": "blob"}); err == nil {
			t.Fatal("snapshot leaked across session/client")
		}
	}
	restored, err := b.Store.responseReplay(scope, M{"encrypted_content": "blob"})
	if err != nil || !reflect.DeepEqual(restored, visibleResponseHistory()) {
		t.Fatal("same-session context did not persist", err)
	}
	if err = b.Store.Update(func(s *State) error { return nil }); err != nil {
		t.Fatal(err)
	}
	restored, err = b.Store.responseReplay(scope, M{"encrypted_content": "blob"})
	if err != nil || len(restored) == 0 {
		t.Fatal("settings update erased conversation cache")
	}
	if err = b.Store.saveResponseReplay(scope, "too-large", []any{M{"content": strings.Repeat("x", responseReplayEntryLimit+1)}}); err == nil {
		t.Fatal("unbounded context snapshot accepted")
	}
	for i := 0; i < responseReplayEntries+5; i++ {
		if err = b.Store.saveResponseReplay(scope, string(bytes.Repeat([]byte{byte(i/256 + 1), byte(i % 256)}, 3)), visibleResponseHistory()); err != nil {
			t.Fatal(err)
		}
	}
	var count int
	if err = b.Store.db.QueryRow("SELECT count(*) FROM response_replay").Scan(&count); err != nil || count != responseReplayEntries {
		t.Fatal("cache retention bound failed", count, err)
	}
}
