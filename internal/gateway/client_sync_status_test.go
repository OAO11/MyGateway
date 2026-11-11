package gateway

import (
	"bytes"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func syncStatusBackend(t *testing.T) *Backend {
	t.Helper()
	root := t.TempDir()
	backend, err := OpenBackend(t.Context(), BackendOptions{DataDir: filepath.Join(root, "data"), Home: filepath.Join(root, "home"), Env: func(string) string { return "" }, SkipDetection: true, SkipGateway: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = backend.Close() })
	if err = backend.Gateway.Start(0); err != nil {
		t.Fatal(err)
	}
	model, err := NormalizeModel(Model{ID: "fixture-model", Listed: true})
	if err != nil {
		t.Fatal(err)
	}
	err = backend.Store.Update(func(s *State) error {
		s.Port = backend.Gateway.port
		s.Providers = []Provider{{ID: "p_123456789abc", Name: "Fixture", Enabled: true, Protocols: []string{"responses", "messages"}, Models: []Model{model}}}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"claude", "codex"} {
		backend.Clients.Detected[id] = M{"installed": true, "version": "1.0.0"}
	}
	return backend
}

func syncStatusPayload(id string) M {
	return M{"client": id, "mode": "direct", "activeProviderId": "p_123456789abc", "providerIds": []string{"p_123456789abc"}, "modelIds": []string{"p_123456789abc/fixture-model"}, "defaultModel": "p_123456789abc/fixture-model"}
}

func TestSequentialClientSyncKeepsOtherClientSynced(t *testing.T) {
	for _, order := range [][]string{{"claude", "codex"}, {"codex", "claude"}} {
		t.Run(order[0]+"-then-"+order[1], func(t *testing.T) {
			b := syncStatusBackend(t)
			first, second := order[0], order[1]
			if _, err := b.Invoke(t.Context(), "setClient", syncStatusPayload(first)); err != nil {
				t.Fatal(err)
			}
			firstStatus := b.Store.Snapshot().SyncStatus[first]
			if firstStatus == nil || firstStatus["dirty"] != false || firstStatus["lastError"] != nil {
				t.Fatalf("initial sync failed: %v", firstStatus)
			}
			original, err := os.ReadFile(b.Syncer.Paths[first])
			if err != nil {
				t.Fatal(err)
			}
			if _, err = b.Invoke(t.Context(), "setClient", syncStatusPayload(second)); err != nil {
				t.Fatal(err)
			}
			state := b.Store.Snapshot()
			if !reflect.DeepEqual(firstStatus, state.SyncStatus[first]) {
				t.Fatalf("saving %s invalidated %s: %v", second, first, state.SyncStatus)
			}
			if state.SyncStatus[second]["dirty"] != false || state.SyncStatus[second]["lastError"] != nil {
				t.Fatal("second sync did not finish")
			}
			after, err := os.ReadFile(b.Syncer.Paths[first])
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(original, after) {
				t.Fatal("syncing another client rewrote the first client config")
			}
			public, err := b.Snapshot()
			if err != nil {
				t.Fatal(err)
			}
			for _, id := range order {
				if object(object(public["syncStatus"])[id])["dirty"] != false {
					t.Fatal("dashboard snapshot reports a synced client as dirty")
				}
			}
			// A later failure is confined to that client's status and persists across restart.
			if err = b.Gateway.Stop(); err != nil {
				t.Fatal(err)
			}
			if _, err = b.Invoke(t.Context(), "setClient", syncStatusPayload(second)); err != nil {
				t.Fatal(err)
			}
			state = b.Store.Snapshot()
			if !reflect.DeepEqual(firstStatus, state.SyncStatus[first]) || state.SyncStatus[second]["dirty"] != true || state.SyncStatus[second]["lastError"] == nil {
				t.Fatalf("failed sync changed wrong statuses: %v", state.SyncStatus)
			}
			dir := b.Store.Dir
			codec := b.Store.codec
			if err = b.Close(); err != nil {
				t.Fatal(err)
			}
			reopened, err := OpenStore(dir, codec)
			if err != nil {
				t.Fatal(err)
			}
			defer reopened.Close()
			if !reflect.DeepEqual(state.SyncStatus, reopened.Snapshot().SyncStatus) {
				t.Fatal("sync status did not survive reopening the database")
			}
		})
	}
}

func TestSetClientOnlyInvalidatesSelectedClient(t *testing.T) {
	b := syncStatusBackend(t)
	if err := b.Store.Update(func(s *State) error {
		for _, id := range RoutingClients {
			s.SyncStatus[id] = M{"dirty": false, "time": "unchanged"}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := b.setClient(syncStatusPayload("codex")); err != nil {
		t.Fatal(err)
	}
	for id, status := range b.Store.Snapshot().SyncStatus {
		if status["dirty"] != (id == "codex") {
			t.Fatalf("wrong dirty state for %s: %v", id, status)
		}
	}
	before := b.Store.Snapshot()
	invalid := syncStatusPayload("claude")
	invalid["modelIds"] = []string{"missing/model"}
	if err := b.setClient(invalid); err == nil {
		t.Fatal("invalid model accepted")
	}
	if !reflect.DeepEqual(before, b.Store.Snapshot()) {
		t.Fatal("rejected client change modified statuses")
	}
}

func TestSharedConfigurationChangeStillInvalidatesAllClients(t *testing.T) {
	state := DefaultState()
	for _, id := range RoutingClients {
		state.SyncStatus[id] = M{"dirty": false}
	}
	MarkDirty(&state)
	for id, status := range state.SyncStatus {
		if status["dirty"] != true {
			t.Fatalf("shared configuration did not invalidate %s", id)
		}
	}
}
