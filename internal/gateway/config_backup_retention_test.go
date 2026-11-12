package gateway

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func retentionFixture(t *testing.T) (string, Codec) {
	t.Helper()
	root := clientFixtureRoot(t, t.TempDir())
	codec, err := OpenDataCodec(root)
	if err != nil {
		t.Fatal(err)
	}
	return root, codec
}
func retentionSnapshot(t *testing.T, root, client string, n int) string {
	t.Helper()
	// Copying old backups can change mtime; retention must use the recorded creation time.
	timestamp := time.Date(2026, 11, 12, 1, 0, n, 0, time.UTC)
	if n%2 == 0 {
		timestamp = timestamp.In(time.FixedZone("fixture", 8*60*60))
	}
	data, err := json.Marshal(configJournal{Version: 3, Client: client, Time: timestamp.Format(time.RFC3339Nano), Files: []backupFile{}})
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, "backups", "safety", fmt.Sprintf("%s-%032x.json", client, 100-n))
	if err := AtomicWrite(path, data); err != nil {
		t.Fatal(err)
	}
	modified := time.Now().Add(time.Duration(100-n) * time.Hour)
	if err := os.Chtimes(path, modified, modified); err != nil {
		t.Fatal(err)
	}
	return path
}
func safetyFiles(t *testing.T, root string) []string {
	t.Helper()
	files, err := filepath.Glob(filepath.Join(root, "backups", "safety", "*.json"))
	if err != nil {
		t.Fatal(err)
	}
	return files
}
func TestConfigBackupRetentionKeepsNewestFiveAcrossClientsAtStartup(t *testing.T) {
	root, codec := retentionFixture(t)
	paths := []string{}
	for i := 0; i < 9; i++ {
		paths = append(paths, retentionSnapshot(t, root, RoutingClients[i%len(RoutingClients)], i))
	}
	baseline := filepath.Join(root, "backups", "claude.json")
	keyBefore, err := os.ReadFile(filepath.Join(root, "encryption.key"))
	if err != nil {
		t.Fatal(err)
	}
	if err := AtomicWrite(baseline, []byte("original baseline sentinel")); err != nil {
		t.Fatal(err)
	}
	NewConfigSync(root, ClientPaths{}, codec)
	got := safetyFiles(t, root)
	want := slices.Clone(paths[4:])
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Fatalf("retained %v, want %v", got, want)
	}
	for path, want := range map[string][]byte{baseline: []byte("original baseline sentinel"), filepath.Join(root, "encryption.key"): keyBefore} {
		got, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(got, want) {
			t.Fatalf("protected file changed: %s: %v", path, err)
		}
	}
}
func TestConfigBackupRetentionDefersPendingTransactionsAndPreservesUnknownFiles(t *testing.T) {
	root, codec := retentionFixture(t)
	for i := 0; i < 8; i++ {
		retentionSnapshot(t, root, "claude", i)
	}
	safety := filepath.Join(root, "backups", "safety")
	protected := map[string][]byte{
		filepath.Join(root, "backups", "claude.json.pending"):                           []byte("pending recovery sentinel"),
		filepath.Join(safety, "manual-export.json"):                                     []byte("manual export"),
		filepath.Join(safety, "codex-00000000000000000000000000000001.json"):            []byte("broken JSON"),
		filepath.Join(safety, "nested", "claude-00000000000000000000000000000001.json"): []byte("nested sentinel"),
	}
	for path, data := range protected {
		if err := AtomicWrite(path, data); err != nil {
			t.Fatal(err)
		}
	}
	NewConfigSync(root, ClientPaths{}, codec)
	if got := len(safetyFiles(t, root)); got != 10 {
		t.Fatalf("pending recovery backups removed: %d", got)
	}
	pending := filepath.Join(root, "backups", "claude.json.pending")
	if err := os.Remove(pending); err != nil {
		t.Fatal(err)
	}
	delete(protected, pending)
	NewConfigSync(root, ClientPaths{}, codec)
	if got := len(safetyFiles(t, root)); got != 7 {
		t.Fatalf("retention did not resume: %d", got)
	}
	for path, want := range protected {
		got, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(got, want) {
			t.Fatalf("unknown file changed: %s: %v", path, err)
		}
	}
}
func TestConfigBackupRetentionAfterSyncAndRestorePreservesOriginal(t *testing.T) {
	syncer, state := codexConfigFixture(t, "aggregate")
	// Use the canonical runner path for checks that reject directory links.
	root := clientFixtureRoot(t, filepath.Dir(syncer.Dir))
	syncer.Dir = filepath.Join(root, "backups")
	original := []byte("model = \"original-model\"\ncustom_limit = 42\n")
	if err := os.WriteFile(syncer.Paths["codex"], original, 0600); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 8; i++ {
		state.Port = 18000 + i
		plan, err := syncer.Plan("codex", state, false)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = syncer.Execute(plan, plan.Token, false); err != nil {
			t.Fatal(err)
		}
		if got := len(safetyFiles(t, root)); got != min(i+1, 5) {
			t.Fatalf("after sync %d retained %d", i, got)
		}
	}
	journal, _, err := syncer.readJournal("codex")
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range journal.Files {
		if file.Key == "codex" {
			got, err := syncer.decode(file.Original)
			if err != nil || !bytes.Equal(got, original) {
				t.Fatalf("lost original backup: %v", err)
			}
		}
	}
	retained := safetyFiles(t, root)
	for _, path := range retained {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if bytes.Contains(raw, []byte("original-model")) || !bytes.Contains(raw, []byte(dataCipherPrefix)) {
			t.Fatal("snapshot was not encrypted")
		}
	}
	plan, err := syncer.Plan("codex", state, true)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = syncer.Execute(plan, plan.Token, false); err != nil {
		t.Fatal(err)
	}
	if got := len(safetyFiles(t, root)); got != 5 {
		t.Fatalf("after restore retained %d", got)
	}
	raw, err := os.ReadFile(syncer.Paths["codex"])
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), "original-model") || !strings.Contains(string(raw), "custom_limit = 42") {
		t.Fatalf("restoration failed: %s", raw)
	}
}
func TestConfigBackupRetentionDoesNotFollowDirectoryLinks(t *testing.T) {
	root, codec := retentionFixture(t)
	outside, _ := retentionFixture(t)
	for i := 0; i < 8; i++ {
		retentionSnapshot(t, outside, "claude", i)
	}
	if err := os.MkdirAll(filepath.Join(root, "backups"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(outside, "backups", "safety"), filepath.Join(root, "backups", "safety")); err != nil {
		t.Skipf("directory links unavailable: %v", err)
	}
	NewConfigSync(root, ClientPaths{}, codec)
	if got := len(safetyFiles(t, outside)); got != 8 {
		t.Fatalf("deleted outside backups: %d", got)
	}
}
