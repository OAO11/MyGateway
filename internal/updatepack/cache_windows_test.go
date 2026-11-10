//go:build windows

package updatepack

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestCleanupSkipsLegacyOpenFiles(t *testing.T) {
	root := filepath.Join(t.TempDir(), "updates")
	stage := cacheFixture(t, root, "update-1", "0.4.22")
	legacy, err := os.OpenFile(filepath.Join(stage, "helper-start.log"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		t.Fatal(err)
	}
	if err = CleanupCache(root, "0.4.22"); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(filepath.Join(stage, PackageName("0.4.22"))); err != nil {
		t.Fatal("active legacy helper lost its package", err)
	}
	legacy.Close()
	if err = CleanupCache(root, "0.4.22"); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(stage); !os.IsNotExist(err) {
		t.Fatal("legacy stage remained after helper exit", err)
	}
}
func TestCleanupDoesNotTraverseWindowsJunction(t *testing.T) {
	root := filepath.Join(t.TempDir(), "updates")
	stage := cacheFixture(t, root, "update-1", "0.4.22")
	outside := t.TempDir()
	sentinel := filepath.Join(outside, "MyGateway.exe")
	os.WriteFile(sentinel, []byte("outside executable"), 0600)
	quote := func(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }
	for _, link := range []string{filepath.Join(root, "update-2"), filepath.Join(stage, "payload-2")} {
		cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "New-Item -ItemType Junction -Path "+quote(link)+" -Target "+quote(outside)+" | Out-Null")
		if output, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("create junction: %v %s", err, output)
		}
	}
	if err := CleanupCache(root, "0.4.22"); err != nil {
		t.Fatal(err)
	}
	if raw, err := os.ReadFile(sentinel); err != nil || string(raw) != "outside executable" {
		t.Fatal("external target changed")
	}
	if _, err := os.Stat(filepath.Join(stage, PackageName("0.4.22"))); err != nil {
		t.Fatal("stage containing a junction must be rejected")
	}
	if err := CleanupCache(filepath.Join(root, "update-2"), "0.4.22"); err == nil {
		t.Fatal("junction cache root accepted")
	}
}
