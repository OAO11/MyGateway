//go:build !windows

package gateway

import (
	"path/filepath"
	"testing"
)

func clientFixtureRoot(t *testing.T, path string) string {
	t.Helper()
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		t.Fatal(err)
	}
	return resolved
}
