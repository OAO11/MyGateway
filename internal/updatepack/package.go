// Package updatepack defines the deliberately small, executable-only update format.
package updatepack

import (
	"archive/zip"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

const Format = "mygateway-exe-v1"
const Platform = "windows-x86_64"
const MaxExecutableSize = 512 << 20

//go:embed runtime.json
var runtimeJSON []byte

type Runtime struct {
	NodeSHA256      string `json:"node_sha256"`
	WebView2Version string `json:"webview2_version"`
}

func CurrentRuntime() Runtime {
	var r Runtime
	if err := json.Unmarshal(runtimeJSON, &r); err != nil {
		panic(err)
	}
	return r
}

type File struct {
	Name   string `json:"name"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}
type Manifest struct {
	Format     string  `json:"format"`
	Version    string  `json:"version"`
	Platform   string  `json:"platform"`
	Runtime    Runtime `json:"runtime"`
	Executable File    `json:"executable"`
}

var versionPattern = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`)

func ValidHash(value string) bool {
	raw, err := hex.DecodeString(value)
	return err == nil && len(raw) == sha256.Size && strings.ToLower(value) == value
}

// Reject links at every existing component, including directory junctions on Windows.
func SafePath(path string) error {
	if !filepath.IsAbs(path) {
		return errors.New("update path must be absolute")
	}
	for current := filepath.Clean(path); ; current = filepath.Dir(current) {
		info, err := os.Lstat(current)
		if err != nil && !os.IsNotExist(err) {
			return err
		}
		if err == nil && info.Mode()&os.ModeSymlink != 0 {
			return errors.New("update path contains a symbolic link or junction")
		}
		if filepath.Dir(current) == current {
			return nil
		}
	}
}
func HashFile(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	hash := sha256.New()
	if _, err = io.Copy(hash, file); err != nil {
		return "", err
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

// Extract never uses archive names as destination paths. Exactly two regular
// entries are allowed, so archives cannot overwrite user data or inject helpers.
func Extract(archive string) (dir string, manifest Manifest, err error) {
	if err = SafePath(archive); err != nil {
		return
	}
	reader, e := zip.OpenReader(archive)
	if e != nil {
		err = e
		return
	}
	defer reader.Close()
	entries := map[string]*zip.File{}
	for _, entry := range reader.File {
		if (entry.Name != "manifest.json" && entry.Name != "MyGateway.exe") || !entry.Mode().IsRegular() || entries[entry.Name] != nil {
			err = errors.New("更新包包含不允许的路径、链接或重复文件")
			return
		}
		entries[entry.Name] = entry
	}
	if len(entries) != 2 || entries["manifest.json"].UncompressedSize64 > 16<<10 || entries["MyGateway.exe"].UncompressedSize64 > MaxExecutableSize {
		err = errors.New("更新包结构或大小无效")
		return
	}
	input, e := entries["manifest.json"].Open()
	if e != nil {
		err = e
		return
	}
	raw, e := io.ReadAll(io.LimitReader(input, (16<<10)+1))
	input.Close()
	if e != nil {
		err = e
		return
	}
	if json.Unmarshal(raw, &manifest) != nil || manifest.Format != Format || manifest.Platform != Platform || !versionPattern.MatchString(manifest.Version) || manifest.Executable.Name != "MyGateway.exe" || !ValidHash(manifest.Executable.SHA256) || manifest.Executable.Size <= 0 || manifest.Executable.Size > MaxExecutableSize || uint64(manifest.Executable.Size) != entries["MyGateway.exe"].UncompressedSize64 {
		err = errors.New("更新包清单无效")
		return
	}
	if filepath.Base(archive) != "My-Gateway-Update-"+manifest.Version+"-win-x64.zip" {
		err = errors.New("更新包版本与文件名不匹配")
		return
	}
	if manifest.Runtime != CurrentRuntime() {
		err = errors.New("此版本需要升级运行库，请使用完整 Setup 覆盖安装到原目录，无需卸载")
		return
	}
	dir, err = os.MkdirTemp(filepath.Dir(archive), "payload-")
	if err != nil {
		return
	}
	defer func() {
		if err != nil {
			_ = os.RemoveAll(dir)
		}
	}() // Newly created private staging directory only.
	source, e := entries["MyGateway.exe"].Open()
	if e != nil {
		err = e
		return
	}
	defer source.Close()
	dest, e := os.OpenFile(filepath.Join(dir, "MyGateway.exe"), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if e != nil {
		err = e
		return
	}
	hash := sha256.New()
	written, e := io.Copy(io.MultiWriter(dest, hash), io.LimitReader(source, manifest.Executable.Size+1))
	syncErr := dest.Sync()
	closeErr := dest.Close()
	if e != nil {
		err = e
		return
	}
	if syncErr != nil {
		err = syncErr
		return
	}
	if closeErr != nil {
		err = closeErr
		return
	}
	if written != manifest.Executable.Size || hex.EncodeToString(hash.Sum(nil)) != manifest.Executable.SHA256 {
		err = errors.New("更新程序 SHA256 校验失败")
		return
	}
	if err = os.WriteFile(filepath.Join(dir, "manifest.json"), raw, 0600); err != nil {
		return
	}
	return
}

func PackageName(version string) string {
	return fmt.Sprintf("My-Gateway-Update-%s-win-x64.zip", version)
}
