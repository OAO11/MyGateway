//go:build windows

package desktop

import (
	_ "embed"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unicode/utf16"
)

//go:embed update_runner.ps1
var updateRunner string

func updateScript(installer, installDir, readyPath, resultPath string, parentPID int) (string, error) {
	for _, path := range []string{installer, installDir, readyPath, resultPath} {
		if !filepath.IsAbs(path) || strings.ContainsAny(path, "\"\r\n\x00") {
			return "", errors.New("更新安装路径无效")
		}
	}
	quote := func(value string) string { return "'" + strings.ReplaceAll(value, "'", "''") + "'" }
	return strings.TrimPrefix(updateRunner, "\ufeff") + fmt.Sprintf("\nInvoke-GatewayUpdate -Installer %s -InstallDir %s -ParentProcessId %d -ReadyPath %s -ResultPath %s\n", quote(installer), quote(installDir), parentPID, quote(readyPath), quote(resultPath)), nil
}

func launchUpdateProcess(installer, installDir string) error {
	readyPath := filepath.Join(filepath.Dir(installer), "helper.ready")
	resultPath := filepath.Join(filepath.Dir(filepath.Dir(installer)), "update-result.json")
	script, err := updateScript(installer, installDir, readyPath, resultPath, os.Getpid())
	if err != nil {
		return err
	}
	encoded := utf16.Encode([]rune(script))
	bytes := make([]byte, len(encoded)*2)
	for i, value := range encoded {
		binary.LittleEndian.PutUint16(bytes[i*2:], value)
	}
	// Use the system executable instead of an executable found through PATH.
	powershell := filepath.Join(os.Getenv("SystemRoot"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
	cmd := exec.Command(powershell, "-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", base64.StdEncoding.EncodeToString(bytes))
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x00000008 | 0x00000200}
	if err = cmd.Start(); err != nil {
		return fmt.Errorf("无法启动更新安装助手：%w", err)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	timer := time.NewTimer(20 * time.Second)
	defer timer.Stop()
	ticker := time.NewTicker(50 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case err := <-done:
			return fmt.Errorf("更新安装助手启动失败，应用未退出；请查看 %s：%v", filepath.Join(filepath.Dir(installer), "install.log"), err)
		case <-ticker.C:
			if raw, err := os.ReadFile(readyPath); err == nil && string(raw) == "ready" {
				return nil
			}
		case <-timer.C:
			_ = cmd.Process.Kill()
			return errors.New("更新安装助手未就绪，应用未退出，请重试")
		}
	}
}
