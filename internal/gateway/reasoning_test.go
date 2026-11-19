package gateway

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func TestReasoningWireValueMatchesUsageForEveryLevel(t *testing.T) {
	for _, protocol := range []string{"responses", "chat", "messages"} {
		t.Run(protocol, func(t *testing.T) {
			b := syncStatusBackend(t)
			var received string
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var body M
				_ = json.NewDecoder(r.Body).Decode(&body)
				received = str(ReasoningFromRequest(body, protocol))
				io.WriteString(w, `{"id":"ok","reasoning":{"effort":"high"}}`)
			}))
			defer server.Close()
			cipher, _ := b.Store.Encrypt("fixture-key")
			client, path := "codex", "/codex/v1/responses"
			if protocol == "chat" {
				client, path = "opencode", "/opencode/p_123456789abc/v1/chat/completions"
			}
			if protocol == "messages" {
				client, path = "claude", "/claude/v1/messages"
			}
			if err := b.Store.Update(func(s *State) error {
				p := &s.Providers[0]
				p.BaseURL = server.URL
				p.Secret = cipher
				p.Protocols = []string{protocol}
				p.Models[0].OpenCodeProtocol = protocol
				p.Models[0].ReasoningLevels = reasoningLevels
				p.Models[0].ReasoningDefault = "ultra"
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			if err := b.setClient(syncStatusPayload(client)); err != nil {
				t.Fatal(err)
			}
			for _, level := range []string{"ULTRA", "max", "xhigh", "high", "medium", "low", ""} {
				body := M{"model": "p_123456789abc/fixture-model"}
				if level != "" {
					applyFixedEffort(body, protocol, level)
				}
				payload, _ := json.Marshal(body)
				req := httptest.NewRequest("POST", path, strings.NewReader(string(payload)))
				req.Header.Set("Authorization", "Bearer "+b.Store.Snapshot().GatewayToken)
				w := httptest.NewRecorder()
				b.Gateway.ServeHTTP(w, req)
				want := strings.ToLower(level)
				if want == "" {
					want = "ultra"
				}
				if w.Code != 200 || received != want {
					t.Fatalf("%s wire=%s status=%d: %s", level, received, w.Code, w.Body.String())
				}
				result, err := b.Usage.Query(M{"tab": "requests", "pageSize": 10})
				if err != nil {
					t.Fatal(err)
				}
				rows := result["rows"].([]M)
				if len(rows) < 1 || rows[0]["reasoningEffort"] != want {
					t.Fatalf("log differs from upstream: %v", rows)
				}
				if rows[0]["requestedReasoningEffort"] != nilIfEmpty(strings.ToLower(level)) || rows[0]["reportedReasoningEffort"] != "high" {
					t.Fatalf("mixed up explicit request, default and response: %v", rows[0])
				}
			}
		})
	}
}
func TestReasoningRejectsUnsupportedWithoutDowngrade(t *testing.T) {
	body := M{"reasoning": M{"effort": "ultra"}}
	if err := prepareReasoning(body, "responses", Model{ReasoningLevels: []string{"high"}}); err == nil {
		t.Fatal("unsupported effort accepted")
	}
	body = M{"reasoning": M{"effort": "high"}}
	if err := prepareReasoning(body, "responses", Model{ReasoningLevels: []string{"high", "ultra"}, ReasoningDefault: "ultra"}); err != nil || ReasoningFromRequest(body, "responses") != "high" {
		t.Fatal("explicit high overwritten")
	}
}
func TestClientsExposeRealUltraWithoutRemapping(t *testing.T) {
	b := syncStatusBackend(t)
	if err := b.Store.Update(func(s *State) error {
		s.Providers[0].Models[0].OpenCodeProtocol = "responses"
		s.Providers[0].Models[0].ReasoningLevels = []string{"high", "max", "ultra"}
		s.Providers[0].Models[0].ReasoningDefault = "ultra"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"codex", "claude", "pi", "opencode"} {
		if err := b.setClient(syncStatusPayload(id)); err != nil {
			t.Fatal(err)
		}
		config, err := BuildClientConfig(id, b.Store.Snapshot(), b.Syncer.Paths, map[string]M{})
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := json.Marshal(config)
		if id == "codex" && !strings.Contains(string(raw), `"effort":"ULTRA"`) {
			t.Fatalf("missing custom ULTRA: %s", raw)
		}
		if id == "claude" || id == "pi" {
			route, err := ResolveRoute(b.Store.Snapshot(), id, "p_123456789abc/fixture-model?effort=ultra", ClientProtocol(id, b.Store.Snapshot().Providers[0], b.Store.Snapshot().Providers[0].Models[0]), "")
			if err != nil || route.FixedEffort != "ultra" || !strings.Contains(string(raw), "?effort=ultra") {
				t.Fatalf("fixed ultra unavailable: %+v %v", route, err)
			}
		}
	}
}

// Real installed Codex, isolated CODEX_HOME, with a localhost mock as the only upstream.
func TestInstalledCodexSendsActualUltra(t *testing.T) {
	binary := os.Getenv("MY_GATEWAY_CODEX_TEST_BINARY")
	if binary == "" {
		t.Skip("set MY_GATEWAY_CODEX_TEST_BINARY for installed Codex acceptance")
	}
	b := syncStatusBackend(t)
	received := make(chan string, 8)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body M
		_ = json.NewDecoder(r.Body).Decode(&body)
		select {
		case received <- str(ReasoningFromRequest(body, "responses")):
		default:
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_fixture\",\"status\":\"completed\",\"output\":[],\"usage\":{\"input_tokens\":1,\"output_tokens\":0,\"total_tokens\":1}}}\n\n")
	}))
	defer upstream.Close()
	cipher, _ := b.Store.Encrypt("local-fixture")
	if err := b.Store.Update(func(s *State) error {
		p := &s.Providers[0]
		p.BaseURL = upstream.URL
		p.Secret = cipher
		p.Models[0].ReasoningLevels = []string{"low", "medium", "high", "xhigh", "max", "ultra"}
		p.Models[0].ReasoningDefault = "ultra"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := b.Invoke(t.Context(), "setClient", syncStatusPayload("codex")); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 40*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, binary, "exec", "--skip-git-repo-check", "--ephemeral", "Reply OK.")
	hideCommand(cmd)
	cmd.Dir = b.home
	for _, v := range os.Environ() {
		if !strings.HasPrefix(strings.ToUpper(v), "CODEX_HOME=") {
			cmd.Env = append(cmd.Env, v)
		}
	}
	cmd.Env = append(cmd.Env, "CODEX_HOME="+b.home+"/.codex")
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("Codex failed: %v %.3000s", err, output)
	}
	select {
	case effort := <-received:
		if effort != "ultra" {
			t.Fatalf("real Codex sent %q instead of ultra", effort)
		}
	case <-time.After(time.Second):
		t.Fatal("Codex never contacted local mock")
	}
}
