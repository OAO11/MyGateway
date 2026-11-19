package gateway

import (
	"context"
	"encoding/json"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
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

func TestSaveAndSyncConfirmsExternalChangesAndPreservesUnmanagedFields(t *testing.T) {
	b := syncStatusBackend(t)
	if _, err := b.Invoke(t.Context(), "setClient", syncStatusPayload("claude")); err != nil {
		t.Fatal(err)
	}
	file, err := os.ReadFile(b.Syncer.Paths["claude"])
	if err != nil {
		t.Fatal(err)
	}
	var config M
	if err = json.Unmarshal(file, &config); err != nil {
		t.Fatal(err)
	}
	config["model"] = "externally-selected-model"
	config["mcpServers"] = M{"local": M{"command": "test-mcp"}}
	config["hooks"] = M{"Stop": []M{{"matcher": "", "hooks": []M{{"type": "command", "command": "test-hook"}}}}}
	file, _ = json.Marshal(config)
	if err = os.WriteFile(b.Syncer.Paths["claude"], file, 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	b.Prompts.OnChange = func(v M) {
		if v != nil && v["phase"] == "ready" {
			go func() {
				_ = b.Prompts.Answer(M{"id": v["id"], "presented": true})
				_ = b.Prompts.Answer(M{"id": v["id"], "confirmed": true})
			}()
		}
	}
	result, err := b.Invoke(ctx, "setClient", syncStatusPayload("claude"))
	if err != nil {
		t.Fatal(err)
	}
	outcomes := object(result)["autoSync"].([]M)
	if len(outcomes) != 1 || outcomes[0]["status"] != "synced" {
		t.Fatalf("save required a prompt or failed: %v", outcomes)
	}
	synced, err := os.ReadFile(b.Syncer.Paths["claude"])
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(synced), "test-mcp") || !strings.Contains(string(synced), "test-hook") || strings.Contains(string(synced), "externally-selected-model") {
		t.Fatal("managed fields or unrelated settings were not merged correctly")
	}
	backups, err := b.Syncer.List()
	if err != nil {
		t.Fatal(err)
	}
	if len(backups) == 0 {
		t.Fatal("automatic sync did not leave encrypted backups")
	}
}
