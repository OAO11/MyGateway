//go:build windows

package desktop

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"mygateway/internal/updatepack"
)

// This acceptance runs only on the release runner, against its real built EXE
// and ZIP. It executes the production extraction, Go launcher and PowerShell
// transaction. Only the last UI launch is changed to --version for unattended CI.
func TestProgramUpdateAcceptance(t *testing.T) {
	archive, bin := os.Getenv("MYGATEWAY_UPDATE_ACCEPTANCE_PACKAGE"), os.Getenv("MYGATEWAY_UPDATE_ACCEPTANCE_BIN")
	if archive == "" || bin == "" {
		t.Skip("requires cloud-built application and update package")
	}
	for _, mode := range []string{"success", "restart-failure", "early-exit", "replace-failure"} {
		t.Run(mode, func(t *testing.T) {
			root := filepath.Join(t.TempDir(), "安装 O'Brien & gateway")
			install := filepath.Join(root, "app")
			stage := filepath.Join(root, "updates", "update-123456")
			if err := os.MkdirAll(stage, 0700); err != nil {
				t.Fatal(err)
			}
			copyFile := func(source, dest string) {
				t.Helper()
				if err := os.MkdirAll(filepath.Dir(dest), 0700); err != nil {
					t.Fatal(err)
				}
				in, err := os.Open(source)
				if err != nil {
					t.Fatal(err)
				}
				defer in.Close()
				out, err := os.Create(dest)
				if err != nil {
					t.Fatal(err)
				}
				_, err = io.Copy(out, in)
				out.Close()
				if err != nil {
					t.Fatal(err)
				}
			}
			exe := filepath.Join(install, "MyGateway.exe")
			for _, relative := range []string{"MyGateway.exe", "runtime/node.exe", "runtime/webview2/msedgewebview2.exe"} {
				copyFile(filepath.Join(bin, relative), filepath.Join(install, relative))
			}
			pack := filepath.Join(stage, filepath.Base(archive))
			copyFile(archive, pack)
			expectedHash, err := updatepack.HashFile(exe)
			if err != nil {
				t.Fatal(err)
			}
			expectedVersion, err := exec.Command(exe, "--version").Output()
			if err != nil {
				t.Fatal(err)
			}
			if previous := os.Getenv("MYGATEWAY_UPDATE_ACCEPTANCE_PREVIOUS_EXE"); previous != "" {
				copyFile(previous, exe)
			} else {
				// A trailer still distinguishes replacement when no previous release is supplied.
				file, err := os.OpenFile(exe, os.O_APPEND|os.O_WRONLY, 0600)
				if err != nil {
					t.Fatal(err)
				}
				file.WriteString("previous executable sentinel")
				file.Close()
			}
			previousVersion, err := exec.Command(exe, "--version").Output()
			if err != nil {
				t.Fatal(err)
			}
			t.Logf("Updating %s to %s", strings.TrimSpace(string(previousVersion)), strings.TrimSpace(string(expectedVersion)))
			oldHash, _ := updatepack.HashFile(exe)
			preserved := map[string]string{}
			for _, relative := range []string{"data/gateway.sqlite", "data/gateway.sqlite-wal", "data/encryption.key", "data/script/custom.js", "data/scripts/logs.sqlite", "data/usage/chunks/request-log.sqlite", "data/logs/desktop.log", "data/active-data.json", "runtime/node.exe", "runtime/webview2/msedgewebview2.exe"} {
				path := filepath.Join(install, relative)
				if strings.HasPrefix(relative, "data/") {
					if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(path, []byte("preserve "+relative), 0600); err != nil {
						t.Fatal(err)
					}
				}
				preserved[path], err = updatepack.HashFile(path)
				if err != nil {
					t.Fatal(err)
				}
			}
			quote := func(value string) string { return "'" + strings.ReplaceAll(value, "'", "''") + "'" }
			parentReady, exitSignal := filepath.Join(root, "parent.ready"), filepath.Join(root, "parent.exit")
			parentScript := fmt.Sprintf(`$ErrorActionPreference='Stop'
$lock=[IO.File]::Open(%s,'Open','Read','Read')
[IO.File]::WriteAllText(%s,'ready')
$deadline=[DateTime]::UtcNow.AddSeconds(90)
while (-not [IO.File]::Exists(%s)) { if ([DateTime]::UtcNow -gt $deadline) { exit 2 }; Start-Sleep -Milliseconds 100 }
$lock.Dispose()
`, quote(exe), quote(parentReady), quote(exitSignal))
			scriptPath := filepath.Join(root, "parent.ps1")
			if err := os.WriteFile(scriptPath, []byte("\ufeff"+parentScript), 0600); err != nil {
				t.Fatal(err)
			}
			parent := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath)
			parent.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
			if err := parent.Start(); err != nil {
				t.Fatal(err)
			}
			parentDone := make(chan error, 1)
			go func() { parentDone <- parent.Wait() }()
			defer func() {
				_ = os.WriteFile(exitSignal, []byte("exit"), 0600)
				select {
				case <-parentDone:
				case <-time.After(5 * time.Second):
					_ = parent.Process.Kill()
				}
			}()
			waitFile := func(path string) {
				t.Helper()
				deadline := time.Now().Add(40 * time.Second)
				for {
					if _, err := os.Stat(path); err == nil {
						return
					}
					if time.Now().After(deadline) {
						logs, _ := os.ReadFile(filepath.Join(stage, "helper-start.log"))
						t.Fatalf("waiting for %s: %s", path, logs)
					}
					time.Sleep(100 * time.Millisecond)
				}
			}
			waitFile(parentReady)
			output := filepath.Join(root, "restarted-version.txt")
			fail := "$false"
			if mode == "restart-failure" {
				fail = "$true"
			}
			wrapper := fmt.Sprintf(`
$script:failRestart=%s
$script:earlyExit='%s' -eq 'early-exit'
function Start-Process {
 param($FilePath,$ArgumentList,$WorkingDirectory,$WindowStyle,[switch]$PassThru)
 if ($FilePath -eq %s) {
  if ($script:failRestart) { $script:failRestart=$false; throw 'Injected restart failure' }
  $app=Microsoft.PowerShell.Management\Start-Process -FilePath $FilePath -ArgumentList '--version' -WorkingDirectory $WorkingDirectory -WindowStyle Hidden -Wait -PassThru -RedirectStandardOutput %s
  if ($app.ExitCode -ne 0) { throw 'Updated application failed --version' }
  if ($PassThru) {
   if ($script:earlyExit) { return $app }
   if ($ArgumentList -notmatch '^--update-ready=([0-9a-f]{32})$') { throw 'Missing readiness event' }
   $event=[Threading.EventWaitHandle]::OpenExisting(('Local\MyGateway.UpdateReady.'+$Matches[1]))
   try { $null=$event.Set() } finally { $event.Dispose() }
   return [Diagnostics.Process]::GetCurrentProcess()
  }
 } else { Microsoft.PowerShell.Management\Start-Process @PSBoundParameters }
}
`, fail, mode, quote(exe), quote(output))
			originalRunner := updateRunner
			updateRunner = wrapper + strings.TrimPrefix(updateRunner, "\ufeff")
			defer func() { updateRunner = originalRunner }()
			var locked syscall.Handle
			if mode == "replace-failure" {
				wide, _ := syscall.UTF16PtrFromString(exe)
				locked, err = syscall.CreateFile(wide, syscall.GENERIC_READ, syscall.FILE_SHARE_READ, nil, syscall.OPEN_EXISTING, 0, 0)
				if err != nil {
					t.Fatal(err)
				}
				defer syscall.CloseHandle(locked)
			}
			if err := launchUpdateProcessForPID(pack, install, parent.Process.Pid); err != nil {
				a, _ := os.ReadFile(filepath.Join(stage, "helper-start.log"))
				b, _ := os.ReadFile(filepath.Join(stage, "install.log"))
				t.Fatalf("%v\n%s\n%s", err, a, b)
			}
			resultPath := filepath.Join(root, "updates", "update-result.json")
			var result struct{ Status, Error string }
			raw, _ := os.ReadFile(resultPath)
			if json.Unmarshal(raw, &result) != nil || result.Status != "pending" {
				t.Fatalf("did not wait for old process: %s", raw)
			}
			if hash, _ := updatepack.HashFile(exe); hash != oldHash {
				t.Fatal("modified running application before exit")
			}
			if err := os.WriteFile(exitSignal, []byte("exit"), 0600); err != nil {
				t.Fatal(err)
			}
			wantStatus, wantHash, wantVersion := "success", expectedHash, expectedVersion
			if mode != "success" {
				wantStatus, wantHash, wantVersion = "error", oldHash, previousVersion
			}
			deadline := time.Now().Add(45 * time.Second)
			for {
				raw, _ := os.ReadFile(resultPath)
				_ = json.Unmarshal(raw, &result)
				version, _ := os.ReadFile(output)
				if result.Status == wantStatus && strings.TrimSpace(string(version)) == strings.TrimSpace(string(wantVersion)) {
					break
				}
				if time.Now().After(deadline) {
					log, _ := os.ReadFile(filepath.Join(stage, "install.log"))
					t.Fatalf("update result=%s, error=%s, restart=%s, log=%s", result.Status, result.Error, version, log)
				}
				time.Sleep(100 * time.Millisecond)
			}
			if hash, _ := updatepack.HashFile(exe); hash != wantHash {
				log, _ := os.ReadFile(filepath.Join(stage, "install.log"))
				t.Fatalf("replacement/rollback checksum differs: %s", log)
			}
			for path, want := range preserved {
				if hash, err := updatepack.HashFile(path); err != nil || hash != want {
					t.Fatalf("update changed %s: %v", path, err)
				}
			}
			// The helper exits shortly after writing the restart output; wait for its log
			// handle to close before t.TempDir cleanup on Windows.
			for time.Now().Before(deadline) {
				err := updatepack.CleanupCache(filepath.Dir(stage), "0.0.0")
				payloads, _ := filepath.Glob(filepath.Join(stage, "payload-*"))
				if err == nil && len(payloads) == 0 {
					break
				}
				time.Sleep(100 * time.Millisecond)
			}
			installedVersion := strings.TrimPrefix(strings.TrimSpace(string(wantVersion)), "My Gateway ")
			if err := updatepack.CleanupCache(filepath.Dir(stage), installedVersion); err != nil {
				t.Fatal(err)
			}
			if mode == "success" {
				if _, err := os.Stat(stage); !os.IsNotExist(err) {
					t.Fatal("successful update retained staging files", err)
				}
				if _, err := os.Stat(resultPath); !os.IsNotExist(err) {
					t.Fatal("successful update retained its receipt", err)
				}
			} else {
				if _, err := os.Stat(pack); err != nil {
					t.Fatal("failed update lost its retry package", err)
				}
				payloads, _ := filepath.Glob(filepath.Join(stage, "payload-*"))
				if len(payloads) != 0 {
					t.Fatal("failed update retained extracted program", payloads)
				}
			}
			for path, want := range preserved {
				if hash, err := updatepack.HashFile(path); err != nil || hash != want {
					t.Fatalf("cleanup changed %s: %v", path, err)
				}
			}
			t.Log("verified production launch, wait, replacement/rollback, restart, cache cleanup, and unchanged data/runtime hashes")
		})
	}
}
