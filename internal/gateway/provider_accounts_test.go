package gateway

import "testing"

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
