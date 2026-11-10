//go:build windows

package desktop

import (
	_ "embed"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"mygateway/internal/updatepack"
)

//go:embed update_runner.ps1
var updateRunner string

func updateScript(installer, installDir, readyPath, resultPath string, parentPID int, payloadDir ...string) (string, error) {
	paths := []string{installer, installDir, readyPath, resultPath}
	if len(payloadDir) > 0 {
		paths = append(paths, payloadDir[0])
	}
	for _, path := range paths {
		if !filepath.IsAbs(path) || strings.ContainsAny(path, "\"\r\n\x00") {
			return "", errors.New("更新安装路径无效")
		}
	}
	quote := func(value string) string { return "'" + strings.ReplaceAll(value, "'", "''") + "'" }
	arguments := fmt.Sprintf("\nInvoke-GatewayUpdate -Installer %s -InstallDir %s -ParentProcessId %d -ReadyPath %s -ResultPath %s", quote(installer), quote(installDir), parentPID, quote(readyPath), quote(resultPath))
	if len(payloadDir) > 0 {
		arguments += " -PayloadDir " + quote(payloadDir[0])
	}
	return "$ErrorActionPreference = 'Stop'\n[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n" + strings.TrimPrefix(updateRunner, "\ufeff") + arguments + "\n", nil
}

func launchUpdateProcess(installer, installDir string) error {
	return launchUpdateProcessForPID(installer, installDir, os.Getpid())
}
func launchUpdateProcessForPID(installer, installDir string, parentPID int) error {
	for _, path := range []string{installer, installDir} {
		if err := updatepack.SafePath(path); err != nil {
			return err
		}
	}
	var payload []string
	if strings.EqualFold(filepath.Ext(installer), ".zip") {
		dir, _, err := updatepack.Extract(installer)
		if err != nil {
			return err
		}
		payload = []string{dir}
	}
	readyPath := filepath.Join(filepath.Dir(installer), "helper.ready")
	resultPath := filepath.Join(filepath.Dir(filepath.Dir(installer)), "update-result.json")
	script, err := updateScript(installer, installDir, readyPath, resultPath, parentPID, payload...)
	if err == nil {
		err = launchUpdateHelper(script, readyPath)
	}
	if err != nil && len(payload) > 0 {
		_ = os.RemoveAll(payload[0])
	}
	return err
}

func launchUpdateHelper(script, readyPath string) error {
	if err := updatepack.SafePath(readyPath); err != nil {
		return err
	}
	if err := os.Remove(readyPath); err != nil && !os.IsNotExist(err) {
		return err
	}
	dir := filepath.Dir(readyPath)
	scriptPath := filepath.Join(dir, "update-helper.ps1")
	logPath := filepath.Join(dir, "helper-start.log")
	for _, path := range []string{scriptPath, logPath} {
		if err := updatepack.SafePath(path); err != nil {
			return err
		}
	}
	// A UTF-8 BOM keeps non-ASCII installation paths intact in Windows PowerShell 5.1.
	// -File also avoids the Windows command-line length limit as the helper grows.
	if err := os.WriteFile(scriptPath, []byte("\ufeff"+script), 0600); err != nil {
		return err
	}
	log, err := os.OpenFile(logPath, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	fmt.Fprintln(log, time.Now().Format(time.RFC3339), "Starting Windows update helper")
	powershell := filepath.Join(os.Getenv("SystemRoot"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
	cmd := exec.Command(powershell, "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", scriptPath)
	// DETACHED_PROCESS makes Windows PowerShell exit 0 without running the script.
	// CREATE_NO_WINDOW retains working standard handles without opening a console.
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000 | 0x00000200}
	cmd.Stdout = log
	cmd.Stderr = log
	if err = cmd.Start(); err != nil {
		log.Close()
		return fmt.Errorf("无法启动更新助手（日志 %s）：%w", logPath, err)
	}
	done := make(chan error, 1)
	go func() { err := cmd.Wait(); log.Close(); done <- err }()
	timer := time.NewTimer(20 * time.Second)
	defer timer.Stop()
	ticker := time.NewTicker(50 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case err := <-done:
			reason := "助手在就绪前退出（退出码 0）"
			if err != nil {
				reason = err.Error()
			}
			return fmt.Errorf("更新助手启动失败，应用未退出；%s。请查看 %s 和同目录 install.log", reason, logPath)
		case <-ticker.C:
			if raw, err := os.ReadFile(readyPath); err == nil && string(raw) == "ready" {
				return nil
			}
		case <-timer.C:
			_ = cmd.Process.Kill()
			<-done
			return fmt.Errorf("更新助手未就绪，应用未退出；请查看 %s", logPath)
		}
	}
}
