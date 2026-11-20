package gateway

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestProvidersCanShareURLAndKeepSeparateKeys(t *testing.T) {
	b := syncStatusBackend(t)
	accounts := []struct {
		name string
		key  string
	}{
		{name: "Fixture Account A", key: "account-a-key"},
		{name: "Fixture Account B", key: "account-b-key"},
	}

	for _, account := range accounts {
		_, err := b.Invoke(t.Context(), "saveProvider", M{
			"name":      account.name,
			"baseUrl":   "https://shared.example/v1",
			"kind":      "custom",
			"protocols": []string{"responses"},
			"authMode":  "bearer",
			"enabled":   true,
			"models":    []Model{},
			"key":       account.key,
		})
		if err != nil {
			t.Fatalf("save %s: %v", account.name, err)
		}
	}

	providers := b.Store.Snapshot().Providers
	keys := map[string]string{}
	for _, provider := range providers {
		if provider.BaseURL != "https://shared.example/v1" {
			continue
		}
		key, err := b.Store.Secret(provider)
		if err != nil {
			t.Fatalf("decrypt %s: %v", provider.Name, err)
		}
		keys[provider.Name] = key
	}
	if len(keys) != len(accounts) {
		t.Fatalf("saved %d shared-URL accounts, want %d", len(keys), len(accounts))
	}
	for _, account := range accounts {
		if got := keys[account.name]; got != account.key {
			t.Errorf("key for %s = %q, want its own key", account.name, got)
		}
	}
}

func TestProviderCanStoreTwentyEncryptedKeysAndRejectTwentyOne(t *testing.T) {
	b := syncStatusBackend(t)
	keys := make([]string, 20)
	for i := range keys {
		keys[i] = fmt.Sprintf("multi-key-%02d", i)
	}
	result, err := b.Invoke(t.Context(), "saveProvider", M{
		"name": "Multi-key account", "baseUrl": "https://shared.example/v1",
		"protocols": []string{"responses"}, "authMode": "bearer", "enabled": true,
		"models": []Model{}, "keys": keys,
	})
	if err != nil {
		t.Fatal(err)
	}
	provider, err := ProviderByID(b.Store.Snapshot(), str(object(result)["id"]))
	if err != nil {
		t.Fatal(err)
	}
	stored, err := b.Store.Secrets(provider)
	if err != nil || len(stored) != 20 {
		t.Fatalf("decrypted key count = %d, error = %v", len(stored), err)
	}
	for i, key := range keys {
		if stored[i] != key {
			t.Fatalf("key %d = %q, want its original value", i, stored[i])
		}
	}

	public, err := json.Marshal(b.Store.Public())
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range append(keys, provider.Secret) {
		if secret != "" && strings.Contains(string(public), secret) {
			t.Fatal("public snapshot contains a secret value")
		}
	}
	if !strings.Contains(string(public), `"keyCount":20`) {
		t.Fatalf("public snapshot omitted the key count: %s", public)
	}

	if strings.Contains(string(public), "keyCiphers") || strings.Contains(string(public), `"secret"`) {
		t.Fatal("public snapshot exposes encrypted key fields")
	}
	tooMany := append(append([]string(nil), keys...), "multi-key-21")
	if _, err = b.Invoke(t.Context(), "saveProvider", M{
		"name": "Too many keys", "baseUrl": "https://shared.example/v1",
		"protocols": []string{"responses"}, "keys": tooMany,
	}); err == nil || !strings.Contains(err.Error(), "最多添加20个") {
		t.Fatalf("expected the 21st key to be rejected, got %v", err)
	}
	dir, codec := b.Store.Dir, b.Store.codec
	if err := b.Store.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenStore(dir, codec)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	reopenedProvider, err := ProviderByID(reopened.Snapshot(), provider.ID)
	if err != nil {
		t.Fatal(err)
	}
	reopenedKeys, err := reopened.Secrets(reopenedProvider)
	if err != nil || strings.Join(reopenedKeys, "|") != strings.Join(keys, "|") {
		t.Fatalf("reopened keys = %v, error = %v", reopenedKeys, err)
	}

}

func TestSavingProviderAppendsKeysAndKeepsLegacyKey(t *testing.T) {
	b := syncStatusBackend(t)
	created, err := b.Invoke(t.Context(), "saveProvider", M{
		"name": "Append account", "baseUrl": "https://shared.example/v1", "protocols": []string{"responses"}, "key": "legacy-key",
	})
	if err != nil {
		t.Fatal(err)
	}
	id := str(object(created)["id"])
	if _, err = b.Invoke(t.Context(), "saveProvider", M{
		"id": id, "name": "Append account", "baseUrl": "https://shared.example/v1", "protocols": []string{"responses"}, "keys": []string{"appended-key"},
	}); err != nil {
		t.Fatal(err)
	}
	provider, err := ProviderByID(b.Store.Snapshot(), id)
	if err != nil {
		t.Fatal(err)
	}
	keys, err := b.Store.Secrets(provider)
	if err != nil || strings.Join(keys, ",") != "legacy-key,appended-key" {
		t.Fatalf("appended keys = %v, error = %v", keys, err)
	}
	tooMany := make([]string, 19)
	for i := range tooMany {
		tooMany[i] = fmt.Sprintf("extra-%d", i)
	}
	if _, err = b.Invoke(t.Context(), "saveProvider", M{
		"id": id, "name": "Append account", "baseUrl": "https://shared.example/v1", "protocols": []string{"responses"}, "keys": tooMany,
	}); err == nil {
		t.Fatal("expected append beyond the 20-key total to be rejected")
	}
}

func TestStoreMigrationKeepsLegacySingleProviderKey(t *testing.T) {
	dir := t.TempDir()
	codec, err := OpenDataCodec(dir)
	if err != nil {
		t.Fatal(err)
	}
	store, err := OpenStore(dir, codec)
	if err != nil {
		t.Fatal(err)
	}
	cipher, err := store.Encrypt("legacy-provider-key")
	if err != nil {
		t.Fatal(err)
	}
	if err = store.Update(func(state *State) error {
		state.Providers = append(state.Providers, Provider{ID: "p_legacy", Name: "Legacy", BaseURL: "https://legacy.example/v1", Protocols: []string{"responses"}, Enabled: true, Secret: cipher})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err = store.Close(); err != nil {
		t.Fatal(err)
	}
	db, err := openSettingsDB(dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("DROP TABLE provider_keys;PRAGMA user_version=1"); err != nil {
		t.Fatal(err)
	}
	if err = closeSettingsDB(db); err != nil {
		t.Fatal(err)
	}

	migrated, err := OpenStore(dir, codec)
	if err != nil {
		t.Fatal(err)
	}
	defer migrated.Close()
	provider, err := ProviderByID(migrated.Snapshot(), "p_legacy")
	if err != nil {
		t.Fatal(err)
	}
	keys, err := migrated.Secrets(provider)
	if err != nil || len(keys) != 1 || keys[0] != "legacy-provider-key" {
		t.Fatalf("legacy keys = %v, error = %v", keys, err)
	}
}

func TestProviderDiscoveryKeepsSeparateKeyCatalogsThroughSaveAndRouting(t *testing.T) {
	calls := map[string]int{}
	var mu sync.Mutex
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := r.Header.Get("Authorization")
		mu.Lock()
		calls[key]++
		mu.Unlock()
		if r.URL.Path != "/v1/models" {
			t.Errorf("unexpected path: %s", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"data":[{"id":"model-%s"},{"id":"shared-model"}]}`, strings.TrimPrefix(key, "Bearer "))
	}))
	defer server.Close()

	b := syncStatusBackend(t)
	input := M{
		"name": "Multi-key discovery", "baseUrl": server.URL + "/v1",
		"protocols": []string{"responses"}, "keys": []string{"alpha", "beta"}, "newKeyLabels": []string{"A", "B"},
	}
	result, err := b.Invoke(t.Context(), "discover", input)
	if err != nil {
		t.Fatal(err)
	}
	models, ok := object(result)["models"].([]Model)
	if !ok {
		t.Fatalf("discovery returned unexpected models type %T", object(result)["models"])
	}
	if calls["Bearer alpha"] != 1 || calls["Bearer beta"] != 1 {
		t.Fatalf("discovery calls = %#v, want one request per key", calls)
	}
	refs, ok := object(result)["catalogKeys"].([]KeyRef)
	if !ok || len(refs) != 2 || refs[0].Label != "A" || refs[1].Label != "B" || refs[0].ID == refs[1].ID || len(models) != 4 {
		t.Fatal("expected two independently selectable catalogues", refs, len(models))
	}
	for i, id := range []string{"model-alpha", "shared-model", "model-beta", "shared-model"} {
		if models[i].ID != id || models[i].KeyID != refs[i/2].ID {
			t.Fatalf("row %d has wrong ownership", i)
		}
		models[i].Listed = i != 1 // the shared model is listed only on B
	}
	input["models"] = models
	// Unsaved keys can be reordered between discovery and save.
	input["keys"], input["newKeyLabels"] = []string{"beta", "alpha"}, []string{"B", "A"}
	saved, err := b.saveProvider(input)
	if err != nil {
		t.Fatal(err)
	}
	p, _ := ProviderByID(b.Store.Snapshot(), str(saved["id"]))
	refs = providerKeyRefs(p)
	beta, alpha := p.ID+"/", p.ID+"/"+refs[1].ID+"/"
	selection := M{"client": "codex", "mode": "direct", "activeProviderId": p.ID, "modelIds": []string{alpha + "model-alpha", beta + "model-beta", beta + "shared-model"}}
	if err := b.setClient(selection); err != nil {
		t.Fatal(err)
	}
	if r, err := ResolveRoute(b.Store.Snapshot(), "codex", alpha+"model-alpha", "responses", ""); err != nil || r.KeyIndex != 1 {
		t.Fatal("wrong key on saved route", err)
	}
	for _, invalid := range []string{beta + "model-alpha", alpha + "model-beta", alpha + "shared-model"} {
		selection["modelIds"] = []string{invalid}
		if b.setClient(selection) == nil {
			t.Fatalf("invalid route accepted: %s", invalid)
		}
	}
	reopened, err := OpenStore(b.Store.Dir, b.Store.codec)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	routes := Routes(reopened.Snapshot(), "codex", p.ID)
	if len(routes) != 3 {
		t.Fatalf("distinct key routes did not survive reopening: %d", len(routes))
	}
	for _, r := range routes {
		if r.Model.KeyID != r.KeyID {
			t.Fatalf("mismatched route after reopening: %s", r.ID)
		}
	}
	var schema int
	if err := reopened.db.QueryRow("PRAGMA user_version").Scan(&schema); err != nil || schema != 4 {
		t.Fatal("scoped DB is not protected from old writers", schema, err)
	}
	// Remove B and rename A without sending a model payload. Neither the old
	// default nor any rows may transfer from B to the now-first A.
	selection["modelIds"], selection["defaultModel"] = []string{alpha + "model-alpha", beta + "shared-model"}, beta+"shared-model"
	if err := b.setClient(selection); err != nil {
		t.Fatal(err)
	}
	edit := M{"id": p.ID, "name": p.Name, "protocols": p.Protocols, "baseUrl": p.BaseURL, "keepKeys": []int{1}, "savedKeyLabels": M{"1": "renamed A"}}
	if _, err := b.saveProvider(edit); err != nil {
		t.Fatal(err)
	}
	s := b.Store.Snapshot()
	survivor, _ := ProviderByID(s, p.ID)
	if len(survivor.Models) != 2 || survivor.Models[0].KeyID != refs[1].ID || len(s.Clients["codex"].ModelIDs) != 1 || s.Clients["codex"].DefaultModel != "" {
		t.Fatal("removed channel retained or rebound selections")
	}
	if r, err := ResolveRoute(s, "codex", alpha+"model-alpha", "responses", ""); err != nil || r.KeyIndex != 0 {
		t.Fatal("surviving channel lost its route", err)
	}
}

func multiKeyProvider(t *testing.T, b *Backend, baseURL string, keys ...string) Provider {
	t.Helper()
	result, err := b.Invoke(t.Context(), "saveProvider", M{"name": "Managed " + ID("")[:6], "baseUrl": baseURL, "protocols": []string{"responses"}, "keys": keys})
	if err != nil {
		t.Fatal(err)
	}
	provider, err := ProviderByID(b.Store.Snapshot(), str(object(result)["id"]))
	if err != nil {
		t.Fatal(err)
	}
	return provider
}

func TestProviderInputCannotInjectKeyCiphers(t *testing.T) {
	b := syncStatusBackend(t)
	result, err := b.Invoke(t.Context(), "saveProvider", M{
		"name": "Injected", "baseUrl": "https://shared.example/v1", "protocols": []string{"responses"},
		"key": "real-key", "secret": "garbage", "keyCiphers": []string{"garbage"},
	})
	if err != nil {
		t.Fatal(err)
	}
	provider, err := ProviderByID(b.Store.Snapshot(), str(object(result)["id"]))
	if err != nil {
		t.Fatal(err)
	}
	keys, err := b.Store.Secrets(provider)
	if err != nil || len(keys) != 1 || keys[0] != "real-key" {
		t.Fatalf("stored keys = %v, error = %v; input ciphertext must be ignored", keys, err)
	}
}

func TestSavedProviderKeysCanBeRemovedReplacedAndDeduplicated(t *testing.T) {
	b := syncStatusBackend(t)
	provider := multiKeyProvider(t, b, "https://shared.example/v1", "key-a", "key-b", "key-b", "key-c")
	keys, err := b.Store.Secrets(provider)
	if err != nil || strings.Join(keys, ",") != "key-a,key-b,key-c" {
		t.Fatalf("duplicate keys were stored: %v, error = %v", keys, err)
	}
	// The editor reveals one saved key by position.
	revealed, err := b.Invoke(t.Context(), "getProviderKey", map[string]any{"id": provider.ID, "index": 2})
	if err != nil || str(revealed.(M)["key"]) != "key-c" {
		t.Fatalf("revealed key = %v, error = %v", revealed, err)
	}
	// Rotate: drop the dead primary key, keep the third, re-enter an existing key and add a new one.
	edit := M{"id": provider.ID, "name": provider.Name, "baseUrl": provider.BaseURL, "protocols": []string{"responses"}, "keepKeys": []any{float64(2)}, "keys": []any{"key-c", "key-d"}}
	if _, err = b.Invoke(t.Context(), "saveProvider", edit); err != nil {
		t.Fatal(err)
	}
	provider, _ = ProviderByID(b.Store.Snapshot(), provider.ID)
	keys, err = b.Store.Secrets(provider)
	if err != nil || strings.Join(keys, ",") != "key-c,key-d" {
		t.Fatalf("keys after rotation = %v, error = %v", keys, err)
	}
	if primary, _ := b.Store.Secret(provider); primary != "key-c" {
		t.Fatalf("primary key = %q, want the first kept key", primary)
	}
	edit["keepKeys"], edit["keys"] = []any{float64(5)}, []any{}
	if _, err = b.Invoke(t.Context(), "saveProvider", edit); err == nil {
		t.Fatal("expected a stale saved-key index to be rejected")
	}
	edit["keepKeys"] = []any{}
	if _, err = b.Invoke(t.Context(), "saveProvider", edit); err == nil {
		t.Fatal("expected removing every key to be rejected")
	}
	// Toggling a provider sends neither keys nor keepKeys and must not touch its keys.
	if _, err = b.Invoke(t.Context(), "saveProvider", M{"id": provider.ID, "name": provider.Name, "baseUrl": provider.BaseURL, "protocols": []string{"responses"}, "enabled": false}); err != nil {
		t.Fatal(err)
	}
	provider, _ = ProviderByID(b.Store.Snapshot(), provider.ID)
	if keys, _ = b.Store.Secrets(provider); strings.Join(keys, ",") != "key-c,key-d" {
		t.Fatalf("keys changed by an unrelated save: %v", keys)
	}
}

func TestPartialDiscoveryFailureKeepsLocalModels(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "Bearer dead" {
			w.WriteHeader(401)
			return
		}
		io.WriteString(w, `{"data":[{"id":"from-live"}]}`)
	}))
	defer server.Close()
	b := syncStatusBackend(t)
	input := M{"name": "Partial", "baseUrl": server.URL + "/v1", "protocols": []string{"responses"}, "keys": []string{"dead", "live"}, "models": []M{{"id": "only-on-dead", "listed": true}}}
	result, err := b.Invoke(t.Context(), "discover", input)
	if err != nil {
		t.Fatal(err)
	}
	ids := []string{}
	for _, model := range object(result)["models"].([]Model) {
		ids = append(ids, model.ID)
	}
	if strings.Join(ids, ",") != "from-live,only-on-dead" {
		t.Fatalf("models = %v, want the local model kept after a partial failure", ids)
	}
	if warning := str(object(result)["warning"]); !strings.Contains(warning, "key-1") || !strings.Contains(warning, "401") {
		t.Fatalf("warning = %q", warning)
	}
	input["keys"] = []string{"dead"}
	if _, err = b.Invoke(t.Context(), "discover", input); err == nil || !strings.Contains(err.Error(), "401") {
		t.Fatalf("total failure error = %v", err)
	}
}

func TestEmptyCatalogIsNotReportedAsFailure(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, `{"data":[]}`) }))
	defer server.Close()
	result, err := syncStatusBackend(t).Invoke(t.Context(), "discover", M{"name": "Empty", "baseUrl": server.URL + "/v1", "protocols": []string{"responses"}, "keys": []string{"a", "b"}})
	if err != nil {
		t.Fatal(err)
	}
	if models := object(result)["models"].([]Model); len(models) != 0 || object(result)["warning"] != nil {
		t.Fatalf("empty catalogue result = %v", result)
	}
}

func TestGatewayUsesSelectedKeyWithoutFallback(t *testing.T) {
	b := syncStatusBackend(t)
	var mu sync.Mutex
	seen := []string{}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		mu.Lock()
		seen = append(seen, key)
		mu.Unlock()
		if key != "good-key" {
			w.WriteHeader(401)
			io.WriteString(w, `{"error":"bad key"}`)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"id":"ok"}`)
	}))
	defer upstream.Close()
	ciphers := []string{}
	for _, key := range []string{"dead-key", "good-key"} {
		cipher, err := b.Store.Encrypt(key)
		if err != nil {
			t.Fatal(err)
		}
		ciphers = append(ciphers, cipher)
	}
	if err := b.Store.Update(func(s *State) error {
		s.Providers[0].BaseURL, s.Providers[0].Secret, s.Providers[0].KeyCiphers = upstream.URL, ciphers[0], ciphers[1:]
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := b.setClient(syncStatusPayload("codex")); err != nil {
		t.Fatal(err)
	}
	h := http.Header{"Authorization": []string{"Bearer " + b.Store.Snapshot().GatewayToken}}
	if w := gatewayRequest(t, b, "p_123456789abc/fixture-model", h.Clone()); w.Code != 401 {
		t.Fatalf("first key: %d", w.Code)
	}
	payload := syncStatusPayload("codex")
	second := "p_123456789abc/k_legacy_2/fixture-model"
	payload["modelIds"] = []string{"p_123456789abc/fixture-model", second}
	if err := b.setClient(payload); err != nil {
		t.Fatal(err)
	}
	if w := gatewayRequest(t, b, second, h.Clone()); w.Code != 200 {
		t.Fatalf("second key: %d", w.Code)
	}
	if w := gatewayRequest(t, b, "p_123456789abc/fixture-model", h.Clone()); w.Code != 401 {
		t.Fatalf("first key changed after second succeeded: %d", w.Code)
	}
	if strings.Join(seen, ",") != "dead-key,good-key,dead-key" {
		t.Fatalf("upstream keys used = %v", seen)
	}

}

func TestUnreadableExtraKeyDoesNotBlockStartupOrRequests(t *testing.T) {
	b := syncStatusBackend(t)
	provider := multiKeyProvider(t, b, "https://shared.example/v1", "primary-key")
	if err := b.Store.Update(func(s *State) error {
		for i := range s.Providers {
			if s.Providers[i].ID == provider.ID {
				s.Providers[i].KeyCiphers = []string{"garbage"}
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	provider, _ = ProviderByID(b.Store.Snapshot(), provider.ID)
	if key, err := b.Store.Secret(provider); err != nil || key != "primary-key" {
		t.Fatalf("primary key = %q, error = %v", key, err)
	}
	dir, codec := b.Store.Dir, b.Store.codec
	if err := b.Store.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenStore(dir, codec)
	if err != nil {
		t.Fatalf("an unreadable extra key blocked startup: %v", err)
	}
	defer reopened.Close()
	provider, _ = ProviderByID(reopened.Snapshot(), provider.ID)
	if keys, err := reopened.Secrets(provider); err != nil || len(keys) != 1 || keys[0] != "primary-key" {
		t.Fatalf("keys after reopen = %v, error = %v", keys, err)
	}
	if _, err = reopened.Secret(Provider{}); err == nil {
		t.Fatal("a provider without keys must fail locally instead of sending an empty credential")
	}
}

func TestSchemaVersionProtectsKeyIdentitiesAfterRemovingExtraKeys(t *testing.T) {
	b := syncStatusBackend(t)
	version := func() (v int) {
		t.Helper()
		db, err := sql.Open("sqlite", filepath.Join(b.Store.Dir, "gateway.sqlite"))
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		if err = db.QueryRow("PRAGMA user_version").Scan(&v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	provider := multiKeyProvider(t, b, "https://shared.example/v1", "only-key")
	if got := version(); got != 3 {
		t.Fatalf("labeled single-key schema version = %d, want 3 to protect identity", got)
	}
	edit := M{"id": provider.ID, "name": provider.Name, "baseUrl": provider.BaseURL, "protocols": []string{"responses"}, "keys": []string{"second-key"}}
	if _, err := b.Invoke(t.Context(), "saveProvider", edit); err != nil {
		t.Fatal(err)
	}
	if got := version(); got != 3 {
		t.Fatalf("multi-key schema version = %d, want 3", got)
	}
	edit["keepKeys"], edit["keys"] = []any{float64(0)}, []any{}
	if _, err := b.Invoke(t.Context(), "saveProvider", edit); err != nil {
		t.Fatal(err)
	}
	if got := version(); got != 3 {
		t.Fatalf("schema version after removing extra keys = %d, want 3", got)
	}
}
