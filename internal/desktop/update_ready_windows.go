//go:build windows

package desktop

import (
	"encoding/hex"
	"golang.org/x/sys/windows"
	"strings"
)

// Only open an existing per-launch event; an argument can never select a file
// or an arbitrary kernel object. The helper owns the event until commit.
func signalUpdateReady(args []string) {
	for _, arg := range args {
		id, ok := strings.CutPrefix(arg, "--update-ready=")
		if !ok || len(id) != 32 {
			continue
		}
		if _, err := hex.DecodeString(id); err != nil {
			continue
		}
		name, _ := windows.UTF16PtrFromString(`Local\MyGateway.UpdateReady.` + id)
		h, err := windows.OpenEvent(windows.EVENT_MODIFY_STATE, false, name)
		if err != nil {
			return
		}
		defer windows.CloseHandle(h)
		_ = windows.SetEvent(h)
		return
	}
}
