package updatepack

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func cacheFixture(t *testing.T, root, name, version string) string {
	t.Helper()
	dir := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Join(dir, "payload-1"), 0700); err != nil {
		t.Fatal(err)
	}
	for file, body := range map[string]string{PackageName(version): "package", "payload-1/MyGateway.exe": "executable", "payload-1/manifest.json": "{}", "install.log": "log", "update-helper.ps1": "helper"} {
		if err := os.WriteFile(filepath.Join(dir, filepath.FromSlash(file)), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}
func TestCleanupInstalledUpdatesAndKeepOnlyNewestRetry(t *testing.T) {
	root := filepath.Join(t.TempDir(), "temp", "updates")
	old := cacheFixture(t, root, "update-1", "0.4.20")
	current := cacheFixture(t, root, "update-2", "0.4.22")
	olderRetry := cacheFixture(t, root, "update-3", "0.4.23")
	retry := cacheFixture(t, root, "update-4", "0.4.24")
	unknown := filepath.Join(root, "personal")
	os.MkdirAll(unknown, 0700)
	os.WriteFile(filepath.Join(unknown, "note.txt"), []byte("keep"), 0600)
	if err := CleanupCache(root, "0.4.22"); err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{old, current, olderRetry} {
		if _, err := os.Stat(dir); !os.IsNotExist(err) {
			t.Fatalf("obsolete stage retained: %s %v", dir, err)
		}
	}
	if _, err := os.Stat(filepath.Join(retry, PackageName("0.4.24"))); err != nil {
		t.Fatal("newest retry lost", err)
	}
	if _, err := os.Stat(filepath.Join(retry, "payload-1")); !os.IsNotExist(err) {
		t.Fatal("unnecessary extracted executable retained")
	}
	if _, err := os.Stat(filepath.Join(unknown, "note.txt")); err != nil {
		t.Fatal("unrelated file removed", err)
	}
	if err := CleanupCache(root, "0.4.24"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(retry); !os.IsNotExist(err) {
		t.Fatal("completed retry retained")
	}
}
func TestCleanupSkipsActiveStageAndExpiresRetry(t *testing.T) {
	root := filepath.Join(t.TempDir(), "updates")
	stage := cacheFixture(t, root, "update-1", "0.4.22")
	lease, err := LeaseStage(stage)
	if err != nil {
		t.Fatal(err)
	}
	if err = CleanupCache(root, "0.4.22"); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(filepath.Join(stage, PackageName("0.4.22"))); err != nil {
		t.Fatal("active package removed", err)
	}
	lease.Close()
	if err = CleanupCache(root, "0.4.22"); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(stage); !os.IsNotExist(err) {
		t.Fatal("released stage not reclaimed")
	}
	stale := cacheFixture(t, root, "update-2", "0.4.25")
	old := time.Now().Add(-8 * 24 * time.Hour)
	os.Chtimes(filepath.Join(stale, PackageName("0.4.25")), old, old)
	if err = CleanupCache(root, "0.4.22"); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(stale); !os.IsNotExist(err) {
		t.Fatal("expired failed update retained")
	}
}
func TestCleanupRejectsLinksAndUnknownStageFiles(t *testing.T) {
	root := filepath.Join(t.TempDir(), "updates")
	stage := cacheFixture(t, root, "update-1", "0.4.22")
	os.WriteFile(filepath.Join(stage, "user.txt"), []byte("keep"), 0600)
	if err := CleanupCache(root, "0.4.22"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(stage, "user.txt")); err != nil {
		t.Fatal("unexpected user file removed", err)
	}
	outside := t.TempDir()
	sentinel := filepath.Join(outside, "keep.txt")
	os.WriteFile(sentinel, []byte("keep"), 0600)
	if err := os.Symlink(outside, filepath.Join(root, "update-2")); err != nil {
		t.Log("symlinks unavailable; junction coverage runs on Windows")
		return
	}
	if err := CleanupCache(root, "0.4.22"); err != nil {
		t.Fatal(err)
	}
	if raw, err := os.ReadFile(sentinel); err != nil || string(raw) != "keep" {
		t.Fatal("cleanup followed link")
	}
	if err := CleanupCache(filepath.Join(root, "update-2"), "0.4.22"); err == nil {
		t.Fatal("linked root accepted")
	}
}

func TestCleanupRemovesCompletedReceiptsButRetainsRetryFailure(t *testing.T) {
	root := filepath.Join(t.TempDir(), "updates")
	stage := cacheFixture(t, root, "update-1", "0.4.23")
	receipt := filepath.Join(root, "update-result.json")
	raw, _ := json.Marshal(map[string]string{"status": "error", "logPath": filepath.Join(stage, "install.log"), "error": "restart failed"})
	os.WriteFile(receipt, raw, 0600)
	if err := CleanupCache(root, "0.4.22"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(receipt); err != nil {
		t.Fatal("retry failure explanation lost")
	}
	if err := CleanupCache(root, "0.4.23"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(receipt); !os.IsNotExist(err) {
		t.Fatal("resolved installation error retained")
	}
	stage = cacheFixture(t, root, "update-2", "0.4.23")
	raw, _ = json.Marshal(map[string]string{"status": "success", "logPath": filepath.Join(stage, "install.log")})
	os.WriteFile(receipt, raw, 0600)
	if err := CleanupCache(root, "0.4.23"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(receipt); !os.IsNotExist(err) {
		t.Fatal("successful update history retained")
	}
}
