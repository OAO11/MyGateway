// Package statuslineassets ships the verified, pinned ccstatusline-zh runtime.
package statuslineassets

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

const Version = "2.2.33"

//go:embed runtime.tgz bridge.mjs LICENSE.txt provenance.json
var assets embed.FS

// Files returns a bounded, validated archive; no package install scripts run.
func Files() (map[string][]byte, error) {
	raw, err := assets.ReadFile("runtime.tgz")
	if err != nil {
		return nil, err
	}
	zipped, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	defer zipped.Close()
	reader := tar.NewReader(zipped)
	files := map[string][]byte{}
	total := int64(0)
	for {
		h, e := reader.Next()
		if e == io.EOF {
			break
		}
		if e != nil {
			return nil, e
		}
		if h.Typeflag == tar.TypeDir {
			continue
		}
		name := strings.TrimPrefix(h.Name, "package/")
		if name == h.Name || !filepath.IsLocal(name) || strings.Contains(name, "\\") || h.Typeflag != tar.TypeReg || h.Size > 8<<20 {
			return nil, fmt.Errorf("invalid statusline archive entry")
		}
		total += h.Size
		if total > 16<<20 {
			return nil, fmt.Errorf("statusline archive too large")
		}
		data, e := io.ReadAll(reader)
		if e != nil {
			return nil, e
		}
		files[filepath.FromSlash(name)] = data
	}
	bridge, err := assets.ReadFile("bridge.mjs")
	if err != nil {
		return nil, err
	}
	files["bridge.mjs"] = bridge
	return files, nil
}

func ID() string {
	a, _ := assets.ReadFile("runtime.tgz")
	b, _ := assets.ReadFile("bridge.mjs")
	h := sha256.New()
	h.Write(a)
	h.Write(b)
	return Version + "-" + hex.EncodeToString(h.Sum(nil))[:12]
}

// WriteFile is supplied by the host so it can apply its atomic-write policy.
func Install(dir string, writeFile func(string, []byte) error, safePath func(string) error) error {
	files, err := Files()
	if err != nil {
		return err
	}
	for name, data := range files {
		target := filepath.Join(dir, name)
		if err = safePath(target); err != nil {
			return err
		}
		current, e := os.ReadFile(target)
		if e == nil && bytes.Equal(current, data) {
			continue
		}
		if err = writeFile(target, data); err != nil {
			return err
		}
	}
	return nil
}
