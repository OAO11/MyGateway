//go:build windows

package desktop

import (
	"crypto/rand"
	"encoding/hex"
	"golang.org/x/sys/windows"
	"testing"
)

func TestUpdateReadySignalsOnlyMatchingLaunch(t *testing.T) {
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		t.Fatal(err)
	}
	id := hex.EncodeToString(nonce[:])
	name, _ := windows.UTF16PtrFromString(`Local\MyGateway.UpdateReady.` + id)
	event, err := windows.CreateEvent(nil, 1, 0, name)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(event)
	signalUpdateReady([]string{"--version", "--update-ready=invalid"})
	if state, _ := windows.WaitForSingleObject(event, 0); state != uint32(windows.WAIT_TIMEOUT) {
		t.Fatal("signaled without a matching token")
	}
	signalUpdateReady([]string{"--update-ready=" + id})
	if state, err := windows.WaitForSingleObject(event, 1000); err != nil || state != windows.WAIT_OBJECT_0 {
		t.Fatal("startup was not acknowledged", err)
	}
}
