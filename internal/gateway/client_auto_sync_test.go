package gateway

import (
	"slices"
	"sync"
	"testing"
)

func TestAutoSyncSnapshotIdentifiesTheCurrentClient(t *testing.T) {
	b := syncStatusBackend(t)
	var mu sync.Mutex
	var currentClients []string
	b.hooks.Changed = func() {
		snapshot, err := b.Snapshot()
		if err != nil {
			return
		}
		autoSync := object(object(snapshot["runtime"])["autoSync"])
		if autoSync["running"] == true && str(autoSync["currentClient"]) != "" {
			mu.Lock()
			currentClients = append(currentClients, str(autoSync["currentClient"]))
			mu.Unlock()
		}
	}

	b.autoSync(t.Context(), []string{"codex"})

	mu.Lock()
	observed := slices.Clone(currentClients)
	mu.Unlock()
	if !slices.Contains(observed, "codex") {
		t.Fatalf("auto-sync snapshots did not identify codex: %v", observed)
	}
	final, err := b.Snapshot()
	if err != nil {
		t.Fatal(err)
	}
	autoSync := object(object(final["runtime"])["autoSync"])
	if autoSync["running"] != false || autoSync["currentClient"] != "" {
		t.Fatalf("auto-sync state did not clear after completion: %v", autoSync)
	}
}
