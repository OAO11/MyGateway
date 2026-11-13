package gateway

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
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

	tooMany := append(append([]string(nil), keys...), "multi-key-21")
	if _, err = b.Invoke(t.Context(), "saveProvider", M{
		"name": "Too many keys", "baseUrl": "https://shared.example/v1",
		"protocols": []string{"responses"}, "keys": tooMany,
	}); err == nil {
		t.Fatal("expected the 21st key to be rejected")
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

func TestProviderDiscoveryRequestsEveryKeyAndMergesModels(t *testing.T) {
	calls := map[string]int{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := r.Header.Get("Authorization")
		calls[key]++
		if r.URL.Path != "/v1/models" {
			t.Errorf("unexpected path: %s", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"data":[{"id":"model-%s"},{"id":"shared-model"}]}`, strings.TrimPrefix(key, "Bearer "))
	}))
	defer server.Close()

	result, err := syncStatusBackend(t).Invoke(t.Context(), "discover", M{
		"name": "Multi-key discovery", "baseUrl": server.URL + "/v1",
		"protocols": []string{"responses"}, "keys": []string{"alpha", "beta"},
	})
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
	ids := map[string]bool{}
	for _, model := range models {
		ids[model.ID] = true
	}
	if len(models) != 3 || !ids["model-alpha"] || !ids["model-beta"] || !ids["shared-model"] {
		t.Fatalf("discovery did not merge/deduplicate both catalogs: %+v", models)
	}
}
