package gateway

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"testing"

	"mygateway/internal/updatepack"
)

func TestLatestManifestChoosesCompatibleProgramUpdate(t *testing.T) {
	for _, mode := range []string{"program", "new-runtime", "wrong-url", "wrong-version", "wrong-size", "wrong-hash", "missing-manifest", "duplicate", "corrupt-index", "missing-platform"} {
		t.Run(mode, func(t *testing.T) {
			pack := releaseAsset{ID: 3, Name: updatepack.PackageName("0.4.18"), Size: 50, Digest: "sha256:" + strings.Repeat("a", 64)}
			platform := updatePlatform{URL: "https://github.com/" + updateRepository + "/releases/download/v0.4.18/" + pack.Name, SHA256: strings.Repeat("a", 64), Size: 50, Format: updatepack.Format, Runtime: updatepack.CurrentRuntime()}
			switch mode {
			case "new-runtime":
				platform.Runtime.WebView2Version = "999.0.0.0"
			case "wrong-url":
				platform.URL = "https://example.com/payload.zip"
			case "wrong-size":
				platform.Size++
			case "wrong-hash":
				platform.SHA256 = strings.Repeat("b", 64)
			}
			index := updateIndex{Version: "0.4.18", Platforms: map[string]updatePlatform{updatepack.Platform: platform}}
			if mode == "wrong-version" {
				index.Version = "0.4.19"
			}
			if mode == "missing-platform" {
				index.Platforms = nil
			}
			raw, _ := json.Marshal(index)
			release := appRelease{Tag: "v0.4.18", Assets: []releaseAsset{{ID: 1, Name: "My-Gateway-Setup-0.4.18-win-x64.exe", Size: 500}, {ID: 2, Name: "SHA256SUMS.txt", Size: 100}, pack}}
			asset := releaseAsset{ID: 4, Name: "latest.json", Size: int64(len(raw)), Digest: fmt.Sprintf("sha256:%x", sha256.Sum256(raw))}
			if mode == "corrupt-index" {
				asset.Digest = "sha256:" + strings.Repeat("f", 64)
			}
			if mode != "missing-manifest" {
				release.Assets = append(release.Assets, asset)
			}
			if mode == "duplicate" {
				release.Assets = append(release.Assets, asset)
			}
			updater, _ := credentialTestUpdater(t, func(w http.ResponseWriter, r *http.Request) {
				if strings.HasSuffix(r.URL.Path, "/4") {
					w.Write(raw)
					return
				}
				json.NewEncoder(w).Encode(release)
			})
			got, err := updater.latest(t.Context())
			if mode != "program" && mode != "new-runtime" {
				if err == nil {
					t.Fatal("invalid manifest accepted")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if mode == "program" {
				if got.Kind != "program" || got.Setup.ID != 3 || got.SHA256 != platform.SHA256 {
					t.Fatalf("not a small program update: %+v", got)
				}
			} else if got.Kind != "setup" || got.Setup.ID != 1 {
				t.Fatal("runtime change did not select full Setup")
			}
		})
	}
}

func TestInstallationRetryReusesOnlyVerifiedDownload(t *testing.T) {
	payload := []byte("cached program update contents")
	name := updatepack.PackageName("0.4.18")
	checksum := fmt.Sprintf("%x  %s\n", sha256.Sum256(payload), name)
	var downloads atomic.Int32
	updater, changed := credentialTestUpdater(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/2") {
			fmt.Fprint(w, checksum)
			return
		}
		downloads.Add(1)
		w.Write(payload)
	})
	updater.release = &updateRelease{Version: "0.4.18", Kind: "program", Setup: releaseAsset{ID: 1, Name: name, Size: int64(len(payload))}, Checksums: releaseAsset{ID: 2, Name: "SHA256SUMS.txt", Size: int64(len(checksum))}}
	updater.status.Available = true
	var path string
	updater.launch = func(value string) error { path = value; return errors.New("simulated helper start failure") }
	for attempt := 1; attempt <= 2; attempt++ {
		if err := updater.Install(); err != nil {
			t.Fatal(err)
		}
		waitCredentialUpdate(t, updater, changed, "error")
		if downloads.Load() != 1 {
			t.Fatalf("retry downloaded complete payload %d times", downloads.Load())
		}
	}
	// Same size alone is insufficient: a corrupt cache must never reach the helper.
	if err := os.WriteFile(path, []byte(strings.Repeat("x", len(payload))), 0600); err != nil {
		t.Fatal(err)
	}
	if err := updater.Install(); err != nil {
		t.Fatal(err)
	}
	waitCredentialUpdate(t, updater, changed, "error")
	if downloads.Load() != 2 {
		t.Fatal("corrupt cache was not downloaded again")
	}
	raw, err := os.ReadFile(path)
	if err != nil || string(raw) != string(payload) {
		t.Fatal("unverified cache reached helper")
	}
}
