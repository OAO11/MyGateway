//go:build windows

package gateway

import (
	"golang.org/x/sys/windows"
	"os"
	"strings"
	"testing"
)

// Hosted runners can expose TEMP through a short name or directory junction.
// Resolve the actual directory before constructing a verified npm installation.
func clientFixtureRoot(t *testing.T, path string) string {
	t.Helper()
	directory, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer directory.Close()
	buffer := make([]uint16, 32768)
	length, err := windows.GetFinalPathNameByHandle(windows.Handle(directory.Fd()), &buffer[0], uint32(len(buffer)), 0)
	if err != nil || length >= uint32(len(buffer)) {
		t.Fatalf("resolve test directory: %v", err)
	}
	resolved := windows.UTF16ToString(buffer[:length])
	if strings.HasPrefix(resolved, `\\?\UNC\`) {
		return `\\` + strings.TrimPrefix(resolved, `\\?\UNC\`)
	}
	return strings.TrimPrefix(resolved, `\\?\`)
}
