package gateway

import (
	"context"
	"reflect"
	"testing"
)

func providerOrderStore(t *testing.T) (*Store, *DataCodec) {
	t.Helper()
	dir := t.TempDir()
	codec, err := OpenDataCodec(dir)
	if err != nil {
		t.Fatal(err)
	}
	store, err := OpenStore(dir, codec)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	err = store.Update(func(s *State) error {
		for _, id := range []string{"one", "two", "three"} {
			secret, err := codec.Encrypt("test-key-" + id)
			if err != nil {
				return err
			}
			s.Providers = append(s.Providers, Provider{ID: id, Name: id, BaseURL: "https://example.invalid/v1", Secret: secret, Enabled: true, Protocols: []string{"chat"}, Models: []Model{{ID: "model-" + id, Listed: true, MaxOutput: 1024}}})
		}
		s.Clients["codex"] = Client{Mode: "direct", ActiveProviderID: "two", ProviderIDs: []string{"two", "one"}, ModelIDs: []string{"two/model-two"}, DefaultModel: "two/model-two"}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return store, codec
}

func TestProviderOrderPersistsWithoutChangingConfiguration(t *testing.T) {
	store, codec := providerOrderStore(t)
	before := store.Snapshot()
	changes := 0
	backend := &Backend{Store: store, ctx: context.Background(), hooks: DesktopHooks{Changed: func() { changes++ }}}
	if _, err := backend.Invoke(context.Background(), "saveProviderOrder", []string{"three", "one", "two"}); err != nil {
		t.Fatal(err)
	}
	expected := before
	expected.Providers = []Provider{before.Providers[2], before.Providers[0], before.Providers[1]}
	if got := store.Snapshot(); !reflect.DeepEqual(expected, got) {
		t.Fatal("sorting changed provider contents or client configuration")
	}
	if changes != 1 {
		t.Fatalf("change events = %d, want 1", changes)
	}
	dir := store.Dir
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenStore(dir, codec)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if got := reopened.Snapshot(); !reflect.DeepEqual(expected, got) {
		t.Fatal("SQLite did not retain the complete reordered state")
	}
	for _, provider := range reopened.Snapshot().Providers {
		key, err := reopened.Secret(provider)
		if err != nil || key != "test-key-"+provider.ID {
			t.Fatal("provider key changed during sorting")
		}
	}
}

func TestProviderOrderRejectsInvalidOrStaleLists(t *testing.T) {
	store, _ := providerOrderStore(t)
	before := store.Snapshot()
	changes := 0
	backend := &Backend{Store: store, ctx: context.Background(), hooks: DesktopHooks{Changed: func() { changes++ }}}
	for name, payload := range map[string]any{
		"duplicate":       []string{"one", "one", "three"},
		"unknown":         []string{"one", "two", "unknown"},
		"missing":         []string{"one", "two"},
		"stale":           []string{"one", "two", "three", "removed"},
		"empty":           []string{},
		"null":            nil,
		"wrong type":      map[string]any{"order": []string{"one", "two", "three"}},
		"invalid id type": []any{"one", 2, "three"},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := backend.Invoke(context.Background(), "saveProviderOrder", payload); err == nil {
				t.Fatal("invalid order accepted")
			}
			if !reflect.DeepEqual(before, store.Snapshot()) {
				t.Fatal("invalid order modified stored state")
			}
		})
	}
	if changes != 0 {
		t.Fatalf("invalid ordering emitted %d changes", changes)
	}
}
