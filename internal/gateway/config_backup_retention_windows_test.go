//go:build windows

package gateway

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestConfigBackupRetentionDoesNotTraverseWindowsJunction(t *testing.T) {
	for _, linkedDirectory := range []string{"backups", filepath.Join("backups", "safety")} {
		t.Run(linkedDirectory, func(t *testing.T) {
			root, codec := retentionFixture(t)
			outside, _ := retentionFixture(t)
			for i := 0; i < 8; i++ {
				retentionSnapshot(t, outside, "claude", i)
			}
			link := filepath.Join(root, linkedDirectory)
			if err := os.MkdirAll(filepath.Dir(link), 0700); err != nil {
				t.Fatal(err)
			}
			target := filepath.Join(outside, linkedDirectory)
			quote := func(value string) string { return "'" + strings.ReplaceAll(value, "'", "''") + "'" }
			command := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "New-Item -ItemType Junction -Path "+quote(link)+" -Target "+quote(target)+" | Out-Null")
			if output, err := command.CombinedOutput(); err != nil {
				t.Fatalf("create junction: %v %s", err, output)
			}
			NewConfigSync(root, ClientPaths{}, codec)
			if got := len(safetyFiles(t, outside)); got != 8 {
				t.Fatalf("deleted outside backups through junction: %d", got)
			}
		})
	}
}
