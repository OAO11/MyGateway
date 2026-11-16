package gateway

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
)

func TestKeyLabelsIdentityAndRemoval(t *testing.T) {
	b := syncStatusBackend(t)
	result, err := b.Invoke(t.Context(), "saveProvider", M{"name": "any", "baseUrl": "https://example.test/v1", "protocols": []string{"responses"}, "keys": []string{"first-secret", "second-secret"}, "newKeyLabels": []string{"github", "linuxdo"}, "models": []M{{"id": "claude-sonnet-4", "listed": true}}})
	if err != nil {
		t.Fatal(err)
	}
	p, err := ProviderByID(b.Store.Snapshot(), str(object(result)["id"]))
	if err != nil {
		t.Fatal(err)
	}
	refs := providerKeyRefs(p)
	secondID := refs[1].ID
	payload := M{"client": "codex", "mode": "aggregate", "providerIds": []string{p.ID}, "modelIds": []string{keyRouteID(p, p.Models[0], refs[0]), keyRouteID(p, p.Models[0], refs[1])}}
	if err = b.setClient(payload); err != nil {
		t.Fatal(err)
	}
	routes := Routes(b.Store.Snapshot(), "codex", "")
	if len(routes) != 2 || routes[0].Label != "claude-sonnet-4 [any-github]" || routes[1].Label != "claude-sonnet-4 [any-linuxdo]" {
		t.Fatalf("routes: %+v", routes)
	}
	input := mapOf(p)
	input["keepKeys"] = []int{1}
	input["savedKeyLabels"] = M{"1": "renamed"}
	input["savedKeyIds"] = M{"1": secondID}
	if _, err = b.saveProvider(input); err != nil {
		t.Fatal(err)
	}
	p, _ = ProviderByID(b.Store.Snapshot(), p.ID)
	if len(p.KeyRefs) != 1 || p.KeyRefs[0].ID != secondID || p.KeyRefs[0].Legacy {
		t.Fatalf("identity moved: %+v", p.KeyRefs)
	}
	if _, err = ResolveRoute(b.Store.Snapshot(), "codex", routes[0].ID, "responses", ""); err == nil {
		t.Fatal("deleted legacy route took over another key")
	}
	route, err := ResolveRoute(b.Store.Snapshot(), "codex", routes[1].ID, "responses", "")
	if err != nil || route.KeyIndex != 0 || route.Label != "claude-sonnet-4 [any-renamed]" {
		t.Fatalf("surviving route: %+v %v", route, err)
	}
	public, _ := json.Marshal(b.Store.Public())
	if strings.Contains(string(public), "second-secret") {
		t.Fatal("public state leaked key")
	}
}

func TestCorruptExtraKeyKeepsRemainingIdentity(t *testing.T) {
	b := syncStatusBackend(t)
	p := multiKeyProvider(t, b, "https://example.test/v1", "a", "b", "c")
	if err := b.Store.Update(func(s *State) error {
		for i := range s.Providers {
			if s.Providers[i].ID == p.ID {
				s.Providers[i].KeyCiphers[0] = "corrupt"
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	original := providerKeyRefs(p)
	dir, codec := b.Store.Dir, b.Store.codec
	if err := b.Store.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenStore(dir, codec)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	got, _ := ProviderByID(reopened.Snapshot(), p.ID)
	if len(got.KeyRefs) != 2 || got.KeyRefs[1] != original[2] {
		t.Fatalf("key identities shifted: %+v", got.KeyRefs)
	}
	keys, err := reopened.Secrets(got)
	if err != nil || strings.Join(keys, ",") != "a,c" {
		t.Fatalf("keys no longer align: %v %v", keys, err)
	}
}

func TestProviderSaveSyncsOnlyConsumersAndSkipsNewProviders(t *testing.T) {
	b := syncStatusBackend(t)
	cipher, _ := b.Store.Encrypt("fixture-key")
	if err := b.Store.Update(func(s *State) error {
		s.Providers[0].BaseURL = "https://example.test/v1"
		s.Providers[0].AuthMode = "bearer"
		s.Providers[0].Secret = cipher
		p := s.Providers[0]
		p.ID = "p_abcdef123456"
		p.Name = "Claude only"
		s.Providers = append(s.Providers, p)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"codex", "claude"} {
		p := syncStatusPayload(id)
		if id == "claude" {
			p["activeProviderId"] = "p_abcdef123456"
			p["providerIds"] = []string{"p_abcdef123456"}
			p["modelIds"] = []string{"p_abcdef123456/fixture-model"}
			p["defaultModel"] = "p_abcdef123456/fixture-model"
		}
		if _, err := b.Invoke(t.Context(), "setClient", p); err != nil {
			t.Fatal(err)
		}
	}
	before := b.Store.Snapshot()
	claudeFile, _ := os.ReadFile(b.Syncer.Paths["claude"])
	input := mapOf(before.Providers[0])
	input["name"] = "Codex renamed"
	result, err := b.Invoke(t.Context(), "saveProvider", input)
	if err != nil {
		t.Fatal(err)
	}
	results := object(result)["autoSync"].([]M)
	if len(results) != 1 || results[0]["client"] != "codex" || results[0]["status"] != "synced" {
		t.Fatalf("sync outcomes: %v", results)
	}
	after := b.Store.Snapshot()
	file, _ := os.ReadFile(b.Syncer.Paths["claude"])
	if after.SyncStatus["codex"]["dirty"] != false || !reflect.DeepEqual(before.SyncStatus["claude"], after.SyncStatus["claude"]) || !bytes.Equal(claudeFile, file) {
		t.Fatal("unrelated Claude configuration changed")
	}
	input = M{"name": "Unused", "baseUrl": "https://unused.test", "protocols": []string{"responses"}, "key": "unused"}
	result, err = b.Invoke(t.Context(), "saveProvider", input)
	if err != nil {
		t.Fatal(err)
	}
	if len(object(result)["autoSync"].([]M)) != 0 || !reflect.DeepEqual(after.SyncStatus, b.Store.Snapshot().SyncStatus) {
		t.Fatal("unused provider invalidated clients")
	}
}

func TestSharedProviderModelEditOnlyChangesItsSelectedClient(t *testing.T) {
	b := syncStatusBackend(t)
	before := b.Store.Snapshot()
	original := before.Providers[0].Models[0]
	other := original
	other.ID = "claude-only"
	other.RequestModel = "claude-only"
	other.DisplayName = "Claude only"
	before.Providers[0].Models = append(before.Providers[0].Models, other)
	before.Clients["codex"] = Client{Mode: "direct", ActiveProviderID: before.Providers[0].ID, ModelIDs: []string{before.Providers[0].ID + "/" + original.ID}}
	before.Clients["claude"] = Client{Mode: "direct", ActiveProviderID: before.Providers[0].ID, ModelIDs: []string{before.Providers[0].ID + "/claude-only"}}
	after := copyOf(before)
	after.Providers[0].Models[0].ReasoningDefault = "ultra"
	if got := clientsChangedByProvider(before, after, before.Providers[0].ID); !reflect.DeepEqual(got, []string{"codex"}) {
		t.Fatalf("unrelated models affected: %v", got)
	}
}
