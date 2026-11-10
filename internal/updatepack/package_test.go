package updatepack

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestExtractExecutableOnly(t *testing.T) {
	for _, mode := range []string{"valid", "traversal", "absolute", "data", "duplicate", "symlink", "bad-hash", "bad-version", "runtime", "oversize", "missing", "wrong-platform"} {
		t.Run(mode, func(t *testing.T) {
			payload := []byte("test executable bytes")
			manifest := Manifest{Format: Format, Version: "0.4.18", Platform: Platform, Runtime: CurrentRuntime(), Executable: File{Name: "MyGateway.exe", Size: int64(len(payload)), SHA256: fmt.Sprintf("%x", sha256.Sum256(payload))}}
			switch mode {
			case "bad-hash":
				manifest.Executable.SHA256 = fmt.Sprintf("%064d", 0)
			case "bad-version":
				manifest.Version = "0.4.19"
			case "runtime":
				manifest.Runtime.WebView2Version = "999.0.0.0"
			case "oversize":
				manifest.Executable.Size = MaxExecutableSize + 1
			case "wrong-platform":
				manifest.Platform = "linux-x86_64"
			}
			raw, _ := json.Marshal(manifest)
			var buffer bytes.Buffer
			writer := zip.NewWriter(&buffer)
			add := func(name string, data []byte) {
				f, err := writer.Create(name)
				if err != nil {
					t.Fatal(err)
				}
				if _, err = f.Write(data); err != nil {
					t.Fatal(err)
				}
			}
			add("manifest.json", raw)
			if mode != "missing" {
				add("MyGateway.exe", payload)
			}
			switch mode {
			case "traversal":
				add("../data/gateway.sqlite", nil)
			case "absolute":
				add("C:/MyGateway.exe", nil)
			case "data":
				add("data/gateway.sqlite", nil)
			case "duplicate":
				add("MyGateway.exe", payload)
			case "symlink":
				header := &zip.FileHeader{Name: "linked"}
				header.SetMode(os.ModeSymlink | 0777)
				f, _ := writer.CreateHeader(header)
				f.Write([]byte("../MyGateway.exe"))
			}
			if err := writer.Close(); err != nil {
				t.Fatal(err)
			}
			root := t.TempDir()
			archive := filepath.Join(root, PackageName("0.4.18"))
			if err := os.WriteFile(archive, buffer.Bytes(), 0600); err != nil {
				t.Fatal(err)
			}
			dir, _, err := Extract(archive)
			if mode != "valid" {
				if err == nil {
					t.Fatal("unsafe package accepted")
				}
				entries, _ := os.ReadDir(root)
				if len(entries) != 1 {
					t.Fatal("failed extraction left payload")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			actual, err := os.ReadFile(filepath.Join(dir, "MyGateway.exe"))
			if err != nil || !bytes.Equal(actual, payload) {
				t.Fatalf("payload differs: %v", err)
			}
		})
	}
}
