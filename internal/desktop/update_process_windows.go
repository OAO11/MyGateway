//go:build windows

package desktop

import (
	"encoding/base64"
	"encoding/binary"
	"errors"
	"os/exec"
	"strings"
	"syscall"
	"unicode/utf16"
)

func launchUpdateProcess(installer, installDir string) error {
	if strings.ContainsAny(installer+installDir, "'\r\n\x00") {
		return errors.New("更新安装路径无效")
	}
	quote := func(value string) string { return "'" + strings.ReplaceAll(value, "'", "''") + "'" }
	argumentDir := strings.ReplaceAll(installDir, "'", "''")
	script := "$ErrorActionPreference='Stop'; Start-Sleep -Milliseconds 1100; $result=Start-Process -FilePath " + quote(installer) + " -ArgumentList @('/S','/D=" + argumentDir + "') -Wait -PassThru; if ($result.ExitCode -eq 0) { Start-Process -FilePath " + quote(installDir+`\MyGateway.exe`) + " }"
	encoded := utf16.Encode([]rune(script))
	bytes := make([]byte, len(encoded)*2)
	for i, value := range encoded {
		binary.LittleEndian.PutUint16(bytes[i*2:], value)
	}
	cmd := exec.Command("powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", base64.StdEncoding.EncodeToString(bytes))
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x00000008 | 0x00000200}
	return cmd.Start()
}
