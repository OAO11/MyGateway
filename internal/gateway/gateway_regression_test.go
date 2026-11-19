package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func gatewayRequest(t *testing.T, b *Backend, model string, headers http.Header) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest("POST", "/codex/v1/responses", strings.NewReader(`{"model":"`+model+`","stream":true}`))
	req.Header = headers
	w := httptest.NewRecorder()
	b.Gateway.ServeHTTP(w, req)
	return w
}
func TestGatewayPreservesClientIdentityAndSeparatesCredentials(t *testing.T) {
	b := syncStatusBackend(t)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		for k, v := range map[string]string{"User-Agent": "codex_cli_rs/0.167.1", "Originator": "codex_cli_rs", "Version": "0.167.1", "Session_id": "fixture-session", "X-Codex-Turn-State": "fixture-state", "Authorization": "Bearer provider-secret"} {
			if r.Header.Get(k) != v {
				t.Errorf("header %s: got %q", k, r.Header.Get(k))
			}
		}
		for _, k := range []string{"X-Api-Key", "Cookie", "X-Mygateway-Instance", "Proxy-Authorization"} {
			if r.Header.Get(k) != "" {
				t.Errorf("unexpected forwarded %s", k)
			}
		}
		var body M
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body["model"] != "fixture-model" {
			t.Errorf("wrong model: %v", body["model"])
		}
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"input_tokens\":100,\"output_tokens\":20,\"total_tokens\":120,\"input_tokens_details\":{\"cached_tokens\":80}}}}\n\n")
	}))
	defer upstream.Close()
	key, err := b.Store.Encrypt("provider-secret")
	if err != nil {
		t.Fatal(err)
	}
	if err = b.Store.Update(func(s *State) error { s.Providers[0].BaseURL = upstream.URL; s.Providers[0].Secret = key; return nil }); err != nil {
		t.Fatal(err)
	}
	if err = b.setClient(syncStatusPayload("codex")); err != nil {
		t.Fatal(err)
	}
	h := http.Header{}
	for k, v := range map[string]string{"User-Agent": "codex_cli_rs/0.167.1", "Originator": "codex_cli_rs", "Version": "0.167.1", "Session_id": "fixture-session", "X-Codex-Turn-State": "fixture-state", "Authorization": "Bearer " + b.Store.Snapshot().GatewayToken, "X-Api-Key": "local-secret", "Cookie": "session=local", "Proxy-Authorization": "local-proxy", "X-Mygateway-Instance": "untrusted"} {
		h.Set(k, v)
	}
	if w := gatewayRequest(t, b, "p_123456789abc/fixture-model", h); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
}
func TestDashboardCountUsesRetainedLogsAcrossRestartAndDeletion(t *testing.T) {
	b := syncStatusBackend(t)
	for _, id := range []string{"history-a", "history-b"} {
		if err := b.Usage.Record(M{"id": id, "client": "codex", "startedAt": time.Now().Add(-24 * time.Hour).UnixMilli()}); err != nil {
			t.Fatal(err)
		}
	}
	check := func(want int) {
		t.Helper()
		s, err := b.Snapshot()
		if err != nil {
			t.Fatal(err)
		}
		if integer(object(s["runtime"])["requestCount"]) != want {
			t.Fatalf("dashboard request count: %v, want %d", object(s["runtime"])["requestCount"], want)
		}
	}
	check(2)
	if err := b.Usage.Close(); err != nil {
		t.Fatal(err)
	}
	var err error
	b.Usage, err = OpenUsage(b.Store.Dir)
	if err != nil {
		t.Fatal(err)
	}
	b.Gateway.usage = b.Usage
	check(2)
	if _, err = b.Usage.Delete([]string{"history-a"}, true); err != nil {
		t.Fatal(err)
	}
	check(1)
}
func TestGatewayRecordsLocalAuthenticationFailure(t *testing.T) {
	b := syncStatusBackend(t)
	h := http.Header{"Authorization": []string{"Bearer wrong-local-key"}}
	if w := gatewayRequest(t, b, "p_123456789abc/fixture-model", h); w.Code != 401 {
		t.Fatal(w.Code)
	}
	result, err := b.Usage.Query(M{"range": "all"})
	if err != nil {
		t.Fatal(err)
	}
	if integer(object(result["summary"])["requests"]) != 1 {
		t.Fatal("authentication failure is missing from logs")
	}
}
func TestCodexCatalogUsesLiveDiscovery(t *testing.T) {
	syncer, state := codexConfigFixture(t, "aggregate")
	configs, err := BuildClientConfig("codex", state, syncer.Paths, map[string]M{"codex": {"model_catalog_json": "old-static.json"}})
	if err != nil {
		t.Fatal(err)
	}
	if configs["codex"]["model_catalog_json"] != nil {
		t.Fatal("static catalog disables live model discovery")
	}
	if object(object(configs["codex"]["model_providers"])["my_gateway"])["model_catalog_url"] == nil {
		t.Fatal("missing online catalog")
	}
}
func TestStopGatewayRestoresConfigAndStartReappliesIt(t *testing.T) {
	b := syncStatusBackend(t)
	original := []byte("model = 'original-model'\n[features]\nuser_feature = true\n")
	if err := os.MkdirAll(b.home+"/.codex", 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(b.Syncer.Paths["codex"], original, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := b.Invoke(t.Context(), "setClient", syncStatusPayload("codex")); err != nil {
		t.Fatal(err)
	}
	if _, err := b.Invoke(t.Context(), "toggleGateway", nil); err != nil {
		t.Fatal(err)
	}
	current, err := os.ReadFile(b.Syncer.Paths["codex"])
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(current, original) {
		t.Fatalf("stopped gateway left its config: %s", current)
	}
	if b.Gateway.Running() {
		t.Fatal("gateway still running")
	}
	if _, err = b.Invoke(t.Context(), "toggleGateway", nil); err != nil {
		t.Fatal(err)
	}
	current, err = os.ReadFile(b.Syncer.Paths["codex"])
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(current, []byte("my_gateway")) {
		t.Fatal("restart did not reapply gateway config")
	}
}

func TestUpstreamAuthenticationFailuresRemainDistinctFromLocalAuth(t *testing.T) {
	for _, status := range []int{401, 403} {
		t.Run(fmtStatus(status), func(t *testing.T) {
			b := syncStatusBackend(t)
			body := `{"code":"INVALID_API_KEY","message":"Invalid API key"}`
			if status == 403 {
				body = `{"error":{"message":"This account only allows Codex official clients","type":"forbidden_error"}}`
			}
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("X-Request-Id", "upstream-fixture-id")
				w.WriteHeader(status)
				io.WriteString(w, body)
			}))
			defer upstream.Close()
			key, err := b.Store.Encrypt("invalid-upstream-key")
			if err != nil {
				t.Fatal(err)
			}
			if err := b.Store.Update(func(s *State) error { s.Providers[0].BaseURL = upstream.URL; s.Providers[0].Secret = key; return nil }); err != nil {
				t.Fatal(err)
			}
			if err := b.setClient(syncStatusPayload("codex")); err != nil {
				t.Fatal(err)
			}
			h := http.Header{"Authorization": []string{"Bearer " + b.Store.Snapshot().GatewayToken}}
			w := gatewayRequest(t, b, "p_123456789abc/fixture-model", h)
			if w.Code != status || w.Body.String() != body || w.Header().Get("X-Request-Id") != "upstream-fixture-id" {
				t.Fatalf("upstream response was changed: %d %q %v", w.Code, w.Body.String(), w.Header())
			}
			result, err := b.Usage.Query(M{"range": "all"})
			if err != nil {
				t.Fatal(err)
			}
			row := result["rows"].([]M)[0]
			if integer(row["upstreamStatus"]) != status || row["outcome"] != "http_error" || !strings.Contains(str(row["errorMessage"]), "供应商") {
				t.Fatal("lost upstream error classification", row)
			}
		})
	}
}
func TestUpstream520MapsToBadGatewayAndRetainsUpstreamDetails(t *testing.T) {
	b := syncStatusBackend(t)
	body := `{"error":{"message":"upstream returned 520"}}`
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-Request-Id", "upstream-520-fixture")
		w.WriteHeader(520)
		_, _ = io.WriteString(w, body)
	}))
	defer upstream.Close()
	key, err := b.Store.Encrypt("provider-key")
	if err != nil {
		t.Fatal(err)
	}
	if err := b.Store.Update(func(s *State) error {
		s.Providers[0].BaseURL = upstream.URL
		s.Providers[0].Secret = key
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := b.setClient(syncStatusPayload("codex")); err != nil {
		t.Fatal(err)
	}
	h := http.Header{"Authorization": []string{"Bearer " + b.Store.Snapshot().GatewayToken}}
	w := gatewayRequest(t, b, "p_123456789abc/fixture-model", h)
	if w.Code != http.StatusBadGateway || w.Body.String() != body || w.Header().Get("X-Request-Id") != "upstream-520-fixture" {
		t.Fatalf("unexpected client response: %d %q %v", w.Code, w.Body.String(), w.Header())
	}
	result, err := b.Usage.Query(M{"range": "all"})
	if err != nil {
		t.Fatal(err)
	}
	row := result["rows"].([]M)[0]
	if integer(row["status"]) != http.StatusBadGateway || integer(row["upstreamStatus"]) != 520 || row["outcome"] != "http_error" {
		t.Fatalf("incorrect upstream/client status accounting: %v", row)
	}
}

func fmtStatus(status int) string {
	if status == 401 {
		return "401"
	}
	return "403"
}

type regressionTransport func(*http.Request) (*http.Response, error)

func (f regressionTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestGatewayNetworkFailureRetainsCauseWithoutSecrets(t *testing.T) {
	b := syncStatusBackend(t)
	secret, err := b.Store.Encrypt("provider-private-key")
	if err != nil {
		t.Fatal(err)
	}
	if err = b.Store.Update(func(s *State) error {
		s.Providers[0].BaseURL = "https://upstream.invalid"
		s.Providers[0].Secret = secret
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err = b.setClient(syncStatusPayload("codex")); err != nil {
		t.Fatal(err)
	}
	b.Gateway.client = &http.Client{Transport: regressionTransport(func(*http.Request) (*http.Response, error) {
		return nil, errors.New("proxy connection refused provider-private-key")
	})}
	w := gatewayRequest(t, b, "p_123456789abc/fixture-model", http.Header{"Authorization": []string{"Bearer " + b.Store.Snapshot().GatewayToken}})
	if w.Code != 502 || !strings.Contains(w.Body.String(), "proxy connection refused") || strings.Contains(w.Body.String(), "provider-private-key") {
		t.Fatal("network error lacks safe actionable cause")
	}
}
func TestScriptBridgeRetainsOriginalClientIdentity(t *testing.T) {
	b := syncStatusBackend(t)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("User-Agent") != "codex_cli_rs/fixture" || r.Header.Get("Originator") != "codex_cli_rs" || r.Header.Get("Authorization") != "Bearer provider-key" || r.Header.Get("X-Api-Key") != "" {
			t.Error("script bridge lost original identity or leaked ingress credentials")
		}
		io.WriteString(w, `{}`)
	}))
	defer upstream.Close()
	key, err := b.Store.Encrypt("provider-key")
	if err != nil {
		t.Fatal(err)
	}
	grant := &scriptGrant{budget: &scriptAttemptBudget{limit: 1}, endpoint: "responses", maxAttempts: 1, ctx: context.Background(), clientHeaders: http.Header{"User-Agent": []string{"codex_cli_rs/fixture"}, "Originator": []string{"codex_cli_rs"}}}
	instance := &scriptInstance{provider: Provider{BaseURL: upstream.URL, Secret: key}, grants: map[string]*scriptGrant{"ticket": grant}}
	req := httptest.NewRequest("POST", "/v1/responses", strings.NewReader(`{}`))
	req.Header.Set("Authorization", "Bearer ticket")
	req.Header.Set("User-Agent", "node-script")
	req.Header.Set("X-Api-Key", "must-not-forward")
	w := httptest.NewRecorder()
	b.Scripts.bridge(instance, w, req)
	if w.Code != 200 {
		t.Fatal(w.Code)
	}
}
func TestCodexCacheInvalidationOnlyRemovesGatewayCatalogs(t *testing.T) {
	syncer, _ := codexConfigFixture(t, "aggregate")
	dir := filepath.Dir(syncer.Paths["codex"])
	for name, content := range map[string]string{"models_cache.json": `{"etag":"\"my-gateway-fixture\""}`, "models_cache.codex_cli_rs.json": `{"etag":"\"my-gateway-other\""}`, "models_cache.codex_vscode.json": `{"etag":"official-provider"}`, "auth.json": `{"fixture":"preserve"}`} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := syncer.invalidateCodexCatalogCache(); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"models_cache.json", "models_cache.codex_cli_rs.json"} {
		if _, err := os.Stat(filepath.Join(dir, name)); !os.IsNotExist(err) {
			t.Fatal("stale gateway cache remains", name)
		}
	}
	for _, name := range []string{"models_cache.codex_vscode.json", "auth.json"} {
		if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
			t.Fatal("unrelated client data changed", name)
		}
	}
}
func TestStopPreflightsConflictsWithoutStoppingOrOverwriting(t *testing.T) {
	b := syncStatusBackend(t)
	if _, err := b.Invoke(t.Context(), "setClient", syncStatusPayload("codex")); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(b.Syncer.Paths["codex"])
	if err != nil {
		t.Fatal(err)
	}
	edited := bytes.ReplaceAll(before, []byte("model_provider = 'my_gateway'"), []byte("model_provider = 'outside-edit'"))
	if bytes.Equal(edited, before) {
		t.Fatal("fixture did not edit config")
	}
	if err = os.WriteFile(b.Syncer.Paths["codex"], edited, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = b.Invoke(t.Context(), "toggleGateway", nil); err == nil {
		t.Fatal("external conflict ignored")
	}
	current, err := os.ReadFile(b.Syncer.Paths["codex"])
	if err != nil {
		t.Fatal(err)
	}
	if !b.Gateway.Running() || !bytes.Equal(current, edited) {
		t.Fatal("conflict stopped service or overwrote external changes")
	}
}
func TestCodexSyncDistinguishesMigrationFromLiveCatalogUpdate(t *testing.T) {
	b := syncStatusBackend(t)
	if err := b.setClient(syncStatusPayload("codex")); err != nil {
		t.Fatal(err)
	}
	first, err := b.syncClient(t.Context(), "codex", false)
	if err != nil {
		t.Fatal(err)
	}
	if first["requiresRestart"] != true {
		t.Fatal("first takeover must request config reload")
	}
	next, err := b.syncClient(t.Context(), "codex", false)
	if err != nil {
		t.Fatal(err)
	}
	if next["requiresRestart"] != false {
		t.Fatal("catalog-only sync incorrectly requests restart")
	}
}

func TestCodexSyncRequiresRestartWhenDefaultRouteChanges(t *testing.T) {
	for _, mode := range []string{"direct", "aggregate"} {
		t.Run(mode, func(t *testing.T) {
			b := syncStatusBackend(t)
			first := b.Store.Snapshot().Providers[0]
			second := first
			second.ID = "p_abcdef123456"
			second.Name = "Second provider"
			if err := b.Store.Update(func(s *State) error {
				s.Providers = append(s.Providers, second)
				client := s.Clients["codex"]
				client.Mode = mode
				client.ProviderIDs = []string{first.ID}
				client.ModelIDs = []string{first.ID + "/fixture-model"}
				client.ActiveProviderID = first.ID
				client.DefaultModel = first.ID + "/fixture-model"
				if mode == "aggregate" {
					client.ProviderIDs = append(client.ProviderIDs, second.ID)
					client.ModelIDs = append(client.ModelIDs, second.ID+"/fixture-model")
				}
				s.Clients["codex"] = client
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			if _, err := b.syncClient(t.Context(), "codex", false); err != nil {
				t.Fatal(err)
			}
			if err := b.Store.Update(func(s *State) error {
				client := s.Clients["codex"]
				client.ActiveProviderID = second.ID
				client.DefaultModel = second.ID + "/fixture-model"
				if mode == "direct" {
					client.ProviderIDs = []string{second.ID}
					client.ModelIDs = []string{second.ID + "/fixture-model"}
				}
				s.Clients["codex"] = client
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			result, err := b.syncClient(t.Context(), "codex", false)
			if err != nil {
				t.Fatal(err)
			}
			if result["requiresRestart"] != true {
				t.Fatalf("%s default route change did not request a CLI restart: %v", mode, result)
			}
		})
	}
}

func TestChatStreamRequestsUpstreamUsage(t *testing.T) {
	b := syncStatusBackend(t)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body M
		_ = json.NewDecoder(r.Body).Decode(&body)
		if object(body["stream_options"])["include_usage"] != true || object(body["stream_options"])["custom"] != "preserve" {
			t.Error("chat stream usage was not requested or other stream options were lost")
		}
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"usage\":{\"prompt_tokens\":100,\"completion_tokens\":10,\"total_tokens\":110}}\n\ndata: [DONE]\n\n")
	}))
	defer upstream.Close()
	secret, err := b.Store.Encrypt("chat-key")
	if err != nil {
		t.Fatal(err)
	}
	if err = b.Store.Update(func(s *State) error {
		s.Providers[0].BaseURL = upstream.URL
		s.Providers[0].Secret = secret
		s.Providers[0].Protocols = []string{"chat"}
		s.Providers[0].Models[0].OpenCodeProtocol = "chat"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err = b.setClient(syncStatusPayload("opencode")); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("POST", "/opencode/p_123456789abc/v1/chat/completions", strings.NewReader(`{"model":"p_123456789abc/fixture-model","stream":true,"stream_options":{"include_usage":false,"custom":"preserve"}}`))
	req.Header.Set("Authorization", "Bearer "+b.Store.Snapshot().GatewayToken)
	w := httptest.NewRecorder()
	b.Gateway.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	result, err := b.Usage.Query(M{"range": "all"})
	if err != nil {
		t.Fatal(err)
	}
	if num(object(result["summary"])["totalTokens"]) != 110 {
		t.Fatal("stream usage was not recorded")
	}
}
