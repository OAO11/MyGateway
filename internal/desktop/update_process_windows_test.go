//go:build windows

package desktop

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

func runUpdatePowerShell(t *testing.T, script string) []byte {
	t.Helper()
	path := filepath.Join(t.TempDir(), "test-helper.ps1")
	if err := os.WriteFile(path, []byte("\ufeff"+script+"\nexit 0\n"), 0600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(t.Context(), "powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", path)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("PowerShell: %v\n%s", err, out)
	}
	return out
}

func TestUpdateRunnerWaitsAndUsesExactInstallDirectory(t *testing.T) {
	for _, exitCode := range []int{0, 2} {
		t.Run(fmt.Sprint(exitCode), func(t *testing.T) {
			dir := filepath.Join(t.TempDir(), "带空格 O'Brien $special & directory")
			if err := os.MkdirAll(dir, 0700); err != nil {
				t.Fatal(err)
			}
			installer := filepath.Join(dir, "Setup.exe")
			for _, file := range []string{installer, filepath.Join(dir, "MyGateway.exe")} {
				if err := os.WriteFile(file, []byte("test fixture, never executed"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			ready, result := filepath.Join(dir, "ready"), filepath.Join(dir, "result.json")
			script, err := updateScript(installer, dir, ready, result, os.Getpid())
			if err != nil {
				t.Fatal(err)
			}
			// Exercise the real PowerShell parser and runner, replacing only OS process calls.
			// WaitForExit must happen before Setup, and Setup completion before restart.
			harness := fmt.Sprintf(`
$ErrorActionPreference='Stop'
$script:parentWaited=$false
$script:setupWaited=$false
$script:calls=0
function Get-Process {
 $parent=[pscustomobject]@{Handle=1}
 $parent | Add-Member ScriptMethod WaitForExit { param($timeout); $script:parentWaited=$true; return $true }
 return $parent
}
function Start-Process {
 param($FilePath,$ArgumentList,$WorkingDirectory,$WindowStyle,[switch]$PassThru)
 $script:calls++
 if ($script:calls -eq 1) {
  if ($WindowStyle -ne 'Hidden') { throw 'Visible installer window' }
  if (-not $script:parentWaited) { throw 'Installer started before parent exit' }
  if ($ArgumentList -cne ('/S /D=' + $WorkingDirectory)) { throw 'Install directory was split or quoted' }
  if (-not [IO.File]::Exists((Join-Path $WorkingDirectory 'ready'))) { throw 'Readiness not acknowledged' }
  $setup=[pscustomobject]@{ExitCode=%d}
  $setup | Add-Member ScriptMethod WaitForExit { $script:setupWaited=$true }
  return $setup
 }
 if ($WindowStyle -ne 'Normal') { throw 'Application was not reopened visibly' }
 if (-not $script:setupWaited) { throw 'Restarted before installer finished' }
 if ($FilePath -cne (Join-Path $WorkingDirectory 'MyGateway.exe')) { throw 'Restart path changed' }
 if ($PassThru) {
  if ($ArgumentList -notmatch '^--update-ready=([0-9a-f]{32})$') { throw 'Missing per-launch readiness event' }
  $event=[Threading.EventWaitHandle]::OpenExisting(('Local\MyGateway.UpdateReady.'+$Matches[1]))
  try { $null=$event.Set() } finally { $event.Dispose() }
  return [Diagnostics.Process]::GetCurrentProcess()
 }
}
try {
%s
} catch { if (%d -eq 0) { throw } }
if ($script:calls -ne 2) { throw "Wrong process count: $script:calls" }
`, exitCode, script, exitCode)
			runUpdatePowerShell(t, harness)
			raw, err := os.ReadFile(result)
			if err != nil {
				t.Fatal(err)
			}
			want := `"status":"success"`
			if exitCode != 0 {
				want = `"status":"error"`
			}
			if !strings.Contains(string(raw), want) {
				t.Fatalf("unexpected result: %s", raw)
			}
		})
	}
}

func TestUpdateRunnerDoesNotInstallWhenParentCannotExit(t *testing.T) {
	dir := t.TempDir()
	installer := filepath.Join(dir, "Setup.exe")
	for _, file := range []string{installer, filepath.Join(dir, "MyGateway.exe")} {
		if err := os.WriteFile(file, []byte("fixture"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	result := filepath.Join(dir, "result.json")
	script, err := updateScript(installer, dir, filepath.Join(dir, "ready"), result, os.Getpid())
	if err != nil {
		t.Fatal(err)
	}
	runUpdatePowerShell(t, `
$ErrorActionPreference='Stop'
function Get-Process {
 $parent=[pscustomobject]@{Handle=1}
 $parent | Add-Member ScriptMethod WaitForExit { return $false }
 return $parent
}
$script:started=$false
function Start-Process { $script:started=$true }
try { `+script+` } catch { }
if ($script:started) { throw 'Started a process despite parent exit timeout' }
`)
	raw, _ := os.ReadFile(result)
	if !strings.Contains(string(raw), `"status":"error"`) {
		t.Fatalf("missing failure result: %s", raw)
	}
}

func TestUpdateHelperFailureLeavesCallerRunning(t *testing.T) {
	dir := t.TempDir()
	if err := launchUpdateProcess(filepath.Join(dir, "missing.exe"), dir); err == nil {
		t.Fatal("missing installer accepted")
	}
}

func TestUpdateScriptRejectsInvalidPaths(t *testing.T) {
	for _, path := range []string{"relative", "C:\\invalid\"directory", "C:\\invalid\ndirectory"} {
		if _, err := updateScript(path, `C:\Apps`, `C:\ready`, `C:\result`, 1); err == nil {
			t.Fatalf("accepted %q", path)
		}
	}
}

// This uses the actual Go process flags and handshake. The former detached
// PowerShell launch exits 0 without writing this marker and fails the test.
func TestUpdateHelperActuallyExecutesAndIgnoresStaleReadiness(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "空格 O'Brien")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	ready := filepath.Join(dir, "helper.ready")
	exited := filepath.Join(dir, "exited")
	quote := func(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }
	script := "[IO.File]::WriteAllText(" + quote(ready) + ",'ready'); Start-Sleep -Milliseconds 500; [IO.File]::WriteAllText(" + quote(exited) + ",'done')"
	if err := launchUpdateHelper(script, ready); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := os.Stat(exited); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("helper did not finish")
		}
		time.Sleep(20 * time.Millisecond)
	}
	// A leftover ready file from a previous attempt cannot authorize app shutdown.
	if err := os.WriteFile(ready, []byte("ready"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := launchUpdateHelper("exit 0", ready); err == nil || strings.Contains(err.Error(), "<nil>") {
		t.Fatalf("premature exit: %v", err)
	}
}
