//go:build windows

package gateway

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"os/exec"
	"strings"
	"syscall"
	"unicode/utf16"

	"golang.org/x/sys/windows/registry"
)

func hideCommand(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		killer := exec.Command("taskkill.exe", "/PID", str(cmd.Process.Pid), "/T", "/F")
		killer.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
		_ = killer.Run()
		return cmd.Process.Kill()
	}
}
func powershellCommand(ctx context.Context, script string) *exec.Cmd {
	u := utf16.Encode([]rune(script))
	b := make([]byte, len(u)*2)
	for i, v := range u {
		binary.LittleEndian.PutUint16(b[i*2:], v)
	}
	return exec.CommandContext(ctx, "powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", base64.StdEncoding.EncodeToString(b))
}
func quotePS(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }
func executableCommand(ctx context.Context, path string, args ...string) *exec.Cmd {
	lower := strings.ToLower(path)
	if strings.HasSuffix(lower, ".ps1") || strings.HasSuffix(lower, ".cmd") || strings.HasSuffix(lower, ".bat") {
		quoted := []string{}
		for _, arg := range args {
			quoted = append(quoted, quotePS(arg))
		}
		return powershellCommand(ctx, "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); & "+quotePS(path)+" "+strings.Join(quoted, " ")+"; if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }")
	}
	return exec.CommandContext(ctx, path, args...)
}
func registryPaths() string {
	out := []string{}
	for _, entry := range []struct {
		root registry.Key
		path string
	}{{registry.LOCAL_MACHINE, `SYSTEM\CurrentControlSet\Control\Session Manager\Environment`}, {registry.CURRENT_USER, `Environment`}} {
		key, e := registry.OpenKey(entry.root, entry.path, registry.QUERY_VALUE)
		if e != nil {
			continue
		}
		value, _, e := key.GetStringValue("Path")
		key.Close()
		if e == nil {
			if expanded, err := registry.ExpandString(value); err == nil {
				value = expanded
			}
			out = append(out, value)
		}
	}
	return strings.Join(out, ";")
}
