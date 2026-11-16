package gateway

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"
)

// Real installed Codex saves and resumes the SAME thread, with only localhost
// fixtures as upstreams. It never reads or rewrites the user's CODEX_HOME.
func TestInstalledCodexResumesSameSessionAcrossProviders(t *testing.T) {
	binary := os.Getenv("MY_GATEWAY_CODEX_TEST_BINARY")
	if binary == "" {
		t.Skip("set MY_GATEWAY_CODEX_TEST_BINARY for native continuation acceptance")
	}
	var mu sync.Mutex
	attempts := map[string]int{}
	recovered := map[string]bool{}
	b := responseFixture(t, func(w http.ResponseWriter, r *http.Request) {
		provider := strings.Split(r.URL.Path, "/")[1]
		var body M
		_ = json.NewDecoder(r.Body).Decode(&body)
		mu.Lock()
		attempts[provider]++
		mu.Unlock()
		if provider != "p_123456789abc" && hasReasoning(body["input"]) {
			w.WriteHeader(400)
			io.WriteString(w, foreignReasoningError)
			return
		}
		if provider != "p_123456789abc" {
			raw, _ := json.Marshal(body["input"])
			if !strings.Contains(string(raw), "remember checkpoint ALPHA") || !strings.Contains(string(raw), "ALPHA remembered") {
				t.Error("native resume lost original user/assistant history")
			}
			mu.Lock()
			recovered[provider] = true
			mu.Unlock()
		}
		reasoning := M{"type": "reasoning", "id": "rs_native_fixture", "summary": []any{}, "encrypted_content": "native-history-from-" + provider}
		message := M{"type": "message", "id": "msg_native_fixture", "role": "assistant", "phase": "final_answer", "status": "completed", "content": []any{M{"type": "output_text", "text": "ALPHA remembered", "annotations": []any{}}}}
		w.Header().Set("Content-Type", "text/event-stream")
		events := []M{
			{"type": "response.created", "response": M{"id": "resp_native", "status": "in_progress", "output": []any{}}},
			{"type": "response.output_item.done", "output_index": 0, "item": reasoning},
			{"type": "response.output_item.done", "output_index": 1, "item": message},
			{"type": "response.completed", "response": M{"id": "resp_native", "status": "completed", "output": []any{reasoning, message}, "usage": M{"input_tokens": 5, "output_tokens": 3, "total_tokens": 8}}},
		}
		for _, event := range events {
			raw, _ := json.Marshal(event)
			fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event["type"], raw)
		}
	})
	payload := mapOf(b.Store.Snapshot().Clients["codex"])
	payload["client"] = "codex"
	if _, err := b.Invoke(t.Context(), "setClient", payload); err != nil {
		t.Fatal(err)
	}
	run := func(args ...string) string {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 50*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, binary, args...)
		hideCommand(cmd)
		cmd.Dir = b.home
		for _, v := range os.Environ() {
			if !strings.HasPrefix(strings.ToUpper(v), "CODEX_HOME=") {
				cmd.Env = append(cmd.Env, v)
			}
		}
		cmd.Env = append(cmd.Env, "CODEX_HOME="+b.home+"/.codex")
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("native Codex continuation failed: %v %.3000s", err, out)
		}
		thread := ""
		for _, line := range strings.Split(string(out), "\n") {
			var event M
			if json.Unmarshal([]byte(line), &event) == nil && event["type"] == "thread.started" {
				thread = str(event["thread_id"])
			}
		}
		if thread == "" {
			t.Fatalf("no thread id in native output: %.2000s", out)
		}
		return thread
	}
	thread := run("exec", "--skip-git-repo-check", "--json", "-m", "p_123456789abc/fixture-model", "remember checkpoint ALPHA")
	for _, provider := range []string{"p_223456789abc", "p_323456789abc"} {
		resumed := run("exec", "resume", "--skip-git-repo-check", "--json", "-m", provider+"/fixture-model", thread, "continue the SAME conversation")
		if resumed != thread {
			t.Fatalf("new thread opened: %s != %s", resumed, thread)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	for _, provider := range []string{"p_223456789abc", "p_323456789abc"} {
		if !recovered[provider] || attempts[provider] != 2 {
			t.Fatalf("native encrypted continuation was not exercised: attempts=%v recovered=%v", attempts, recovered)
		}
	}
	t.Log("verified one persisted Codex session across three providers, real encrypted history replay and unchanged visible history")
}
