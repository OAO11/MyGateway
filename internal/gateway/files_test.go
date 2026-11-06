package gateway

import (
	"os"
	"path/filepath"
	"testing"
)

func TestBrowseFilesAcceptsJavaScriptExtensions(t *testing.T) {
	dir := t.TempDir()
	for name, contents := range map[string]string{
		"strip-proxy.js": "module.exports = {};",
		"helper.CJS":     "module.exports = {};",
		"readme.txt":     "not a script",
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(contents), 0600); err != nil {
			t.Fatal(err)
		}
	}

	result, err := BrowseFiles(M{"directory": dir}, []string{".JS", "CJS"})
	if err != nil {
		t.Fatal(err)
	}
	entries := map[string]bool{}
	for _, entry := range result["entries"].([]M) {
		entries[str(entry["name"])] = true
	}
	if !entries["strip-proxy.js"] || !entries["helper.CJS"] {
		t.Fatalf("JavaScript files were not listed: %#v", entries)
	}
	if entries["readme.txt"] {
		t.Fatal("non-JavaScript file was listed")
	}
}

func TestSelectFileCleansInvisiblePathFormattingMarks(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "strip-proxy.js")
	want := []byte("module.exports = {};\n")
	if err := os.WriteFile(path, want, 0600); err != nil {
		t.Fatal(err)
	}

	selection, err := SelectFile("open", []string{"js", "cjs"}, 512<<10, M{"path": "\u202a" + path})
	if err != nil {
		t.Fatal(err)
	}
	if selection.Path != path {
		t.Fatalf("path was not normalized: got %q, want %q", selection.Path, path)
	}
	if string(selection.Data) != string(want) {
		t.Fatalf("selected contents changed: got %q", selection.Data)
	}
}
