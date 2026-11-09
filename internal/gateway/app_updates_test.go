package gateway

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func credentialTestUpdater(t *testing.T, handler http.HandlerFunc) (*AppUpdater, <-chan struct{}) {
	t.Helper()
	store, err := OpenStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(handler)
	ctx, cancel := context.WithCancel(t.Context())
	changed := make(chan struct{}, 16)
	updater := NewAppUpdater(ctx, store, NewNetwork(store), "0.4.9", true, nil, func() {
		select {
		case changed <- struct{}{}:
		default:
		}
	})
	updater.apiBase = server.URL
	updater.downloadRetryDelay = time.Millisecond
	t.Cleanup(func() { cancel(); updater.Wait(); server.Close(); _ = store.Close() })
	return updater, changed
}

func waitCredentialUpdate(t *testing.T, updater *AppUpdater, changed <-chan struct{}, want string) AppUpdateStatus {
	t.Helper()
	timeout := time.NewTimer(5 * time.Second)
	defer timeout.Stop()
	for {
		status := updater.Snapshot()
		if status.Status == want {
			return status
		}
		select {
		case <-changed:
		case <-timeout.C:
			t.Fatalf("waiting for %s: %+v", want, status)
		}
	}
}

func writeCredentialTestRelease(w http.ResponseWriter) {
	_ = json.NewEncoder(w).Encode(appRelease{Tag: "v0.4.10", Assets: []releaseAsset{
		{ID: 1, Name: "My-Gateway-Setup-0.4.10-win-x64.exe", Size: 10},
		{ID: 2, Name: "SHA256SUMS.txt", Size: 100},
	}})
}

func TestUpdateCredentialsSavedDuringCheckRetryWithLatestToken(t *testing.T) {
	started, finish := make(chan struct{}), make(chan struct{})
	var requests atomic.Int32
	updater, changed := credentialTestUpdater(t, func(w http.ResponseWriter, r *http.Request) {
		if requests.Add(1) == 1 {
			close(started)
			select {
			case <-finish:
			case <-r.Context().Done():
				return
			}
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") != "Bearer replacement-token" {
			t.Error("retry did not use the most recently saved credential")
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		writeCredentialTestRelease(w)
	})
	if !updater.Check() {
		t.Fatal("initial check did not start")
	}
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("check did not reach server")
	}
	for _, token := range []string{"first-token", "replacement-token"} {
		if err := updater.SaveSettings(M{"token": token}); err != nil {
			t.Fatalf("saving during check: %v", err)
		}
	}
	public := object(updater.store.Public()["appUpdates"])
	if public["hasToken"] != true {
		t.Fatal("credential was not saved")
	}
	if _, exists := public["tokenCipher"]; exists {
		t.Fatal("public state exposed encrypted credential")
	}
	var persisted string
	if err := updater.store.db.QueryRow("SELECT value FROM settings WHERE key='state'").Scan(&persisted); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(persisted, "replacement-token") {
		t.Fatal("stored credential is not encrypted")
	}
	reopened, err := OpenStore(updater.store.Dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	token, err := reopened.codec.Decrypt(reopened.Snapshot().AppUpdates.TokenCipher)
	_ = reopened.Close()
	if err != nil || token != "replacement-token" {
		t.Fatal("credential did not survive reopening the database")
	}
	close(finish)
	status := waitCredentialUpdate(t, updater, changed, "available")
	if status.LatestVersion != "0.4.10" || status.Error != "" || !status.Available {
		t.Fatalf("unexpected retry result: %+v", status)
	}
	if requests.Load() != 2 {
		t.Fatalf("expected one coalesced retry, got %d requests", requests.Load())
	}
}

func TestUpdateCredentialsSavedWhileIdleStartCheck(t *testing.T) {
	updater, changed := credentialTestUpdater(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer saved-token" {
			t.Error("missing saved credential")
		}
		writeCredentialTestRelease(w)
	})
	if err := updater.SaveSettings(M{"token": " saved-token "}); err != nil {
		t.Fatal(err)
	}
	waitCredentialUpdate(t, updater, changed, "available")
}

func TestUpdateCredentialsClearDuringCheckDiscardsStaleRelease(t *testing.T) {
	started, finish := make(chan struct{}), make(chan struct{})
	var requests atomic.Int32
	updater, changed := credentialTestUpdater(t, func(w http.ResponseWriter, r *http.Request) {
		if requests.Add(1) == 1 {
			close(started)
			select {
			case <-finish:
			case <-r.Context().Done():
				return
			}
			writeCredentialTestRelease(w)
			return
		}
		if r.Header.Get("Authorization") != "" {
			t.Error("cleared token still sent")
		}
		http.NotFound(w, r)
	})
	cipher, err := updater.store.codec.Encrypt("old-token")
	if err != nil {
		t.Fatal(err)
	}
	if err := updater.store.Update(func(s *State) error { s.AppUpdates.TokenCipher = cipher; return nil }); err != nil {
		t.Fatal(err)
	}
	updater.Check()
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("check did not reach server")
	}
	if err := updater.SaveSettings(M{"clearToken": true}); err != nil {
		t.Fatal(err)
	}
	close(finish)
	status := waitCredentialUpdate(t, updater, changed, "error")
	if status.Available || status.LatestVersion != "" || !strings.Contains(status.Error, "尚未保存") {
		t.Fatalf("stale release or unclear credential error: %+v", status)
	}
	if object(updater.store.Public()["appUpdates"])["hasToken"] != false {
		t.Fatal("cleared credential still present")
	}
}

func TestUpdateCredentialsRejectedDuringInstallationAndShutdown(t *testing.T) {
	for _, state := range []string{"downloading", "verifying", "installing", "closed"} {
		t.Run(state, func(t *testing.T) {
			updater, _ := credentialTestUpdater(t, func(w http.ResponseWriter, r *http.Request) { t.Error("unexpected request") })
			updater.status.Status = state
			updater.busy = state != "closed"
			updater.closed = state == "closed"
			if err := updater.SaveSettings(M{"token": "new-token"}); err == nil {
				t.Fatal("credential modification should be rejected")
			}
			if updater.preferences().TokenCipher != "" {
				t.Fatal("rejected save changed credentials")
			}
		})
	}
}

func TestUpdateCredentialsEmptySaveDoesNotReportSuccess(t *testing.T) {
	updater, _ := credentialTestUpdater(t, func(w http.ResponseWriter, r *http.Request) { t.Error("unexpected request") })
	if err := updater.SaveSettings(M{"token": "  "}); err == nil {
		t.Fatal("empty credentials reported saved")
	}
}

func TestUpdateCredentialsFailedPersistenceKeepsSavedCredential(t *testing.T) {
	updater, _ := credentialTestUpdater(t, func(w http.ResponseWriter, r *http.Request) { t.Error("unexpected request") })
	cipher, err := updater.store.codec.Encrypt("original-token")
	if err != nil {
		t.Fatal(err)
	}
	if err := updater.store.Update(func(s *State) error { s.AppUpdates.TokenCipher = cipher; return nil }); err != nil {
		t.Fatal(err)
	}
	if err := updater.store.Close(); err != nil {
		t.Fatal(err)
	}
	if err := updater.SaveSettings(M{"token": "replacement-token"}); err == nil {
		t.Fatal("failed persistence reported success")
	}
	if updater.preferences().TokenCipher != cipher {
		t.Fatal("failed persistence replaced saved credential")
	}
	if updater.Snapshot().Status != "idle" {
		t.Fatal("failed save started a check")
	}
}

func TestUpdateCredentialsSavedButInaccessibleReleaseMessage(t *testing.T) {
	updater, changed := credentialTestUpdater(t, http.NotFound)
	if err := updater.SaveSettings(M{"token": "saved-token"}); err != nil {
		t.Fatal(err)
	}
	status := waitCredentialUpdate(t, updater, changed, "error")
	if !strings.Contains(status.Error, "已保存的 Token") || strings.Contains(status.Error, "尚未保存") {
		t.Fatalf("wrong error for saved credential: %s", status.Error)
	}
	cipher := updater.preferences().TokenCipher
	if err := updater.SaveSettings(M{"token": ""}); err != nil {
		t.Fatal(err)
	}
	if updater.preferences().TokenCipher != cipher {
		t.Fatal("blank save changed the existing credential")
	}
}

func TestUpdateDownloadProgressVerificationAndHandoff(t *testing.T) {
	for _, mode := range []string{"success", "corrupt", "truncated", "launch-failure"} {
		t.Run(mode, func(t *testing.T) {
			payload := bytes.Repeat([]byte("installer payload"), 32768)
			digest := fmt.Sprintf("%x", sha256.Sum256(payload))
			name := "My-Gateway-Setup-0.4.13-win-x64.exe"
			started, finish := make(chan struct{}), make(chan struct{})
			var startedOnce sync.Once
			updater, changed := credentialTestUpdater(t, func(w http.ResponseWriter, r *http.Request) {
				switch {
				case strings.HasSuffix(r.URL.Path, "/2"):
					checksum := digest
					if mode == "corrupt" {
						checksum = strings.Repeat("0", 64)
					}
					fmt.Fprintf(w, "%s  %s\n", checksum, name)
				case strings.HasSuffix(r.URL.Path, "/1"):
					// Flush a partial response, then wait for the observed intermediate progress.
					w.Write(payload[:128<<10])
					w.(http.Flusher).Flush()
					startedOnce.Do(func() { close(started) })
					select {
					case <-finish:
					case <-r.Context().Done():
						return
					}
					if mode != "truncated" {
						w.Write(payload[128<<10:])
					}
				default:
					t.Errorf("unexpected request: %s", r.URL.Path)
				}
			})
			var once sync.Once
			releaseDownload := func() { once.Do(func() { close(finish) }) }
			t.Cleanup(releaseDownload)
			var launched atomic.Int32
			updater.launch = func(path string) error {
				launched.Add(1)
				raw, err := os.ReadFile(path)
				if err != nil || !bytes.Equal(raw, payload) {
					t.Error("unverified or incomplete installer launched")
				}
				if updater.Snapshot().Status != "installing" {
					t.Error("handoff did not enter installing")
				}
				if mode == "launch-failure" {
					return errors.New("helper failed to start")
				}
				return nil
			}
			var statesMu sync.Mutex
			var states []AppUpdateStatus
			originalChanged := updater.changed
			updater.changed = func() {
				statesMu.Lock()
				states = append(states, updater.Snapshot())
				statesMu.Unlock()
				originalChanged()
			}
			updater.release = &updateRelease{Version: "0.4.13", Setup: releaseAsset{ID: 1, Name: name, Size: int64(len(payload))}, Checksums: releaseAsset{ID: 2}}
			updater.status.Available = true
			if err := updater.Install(); err != nil {
				t.Fatal(err)
			}
			select {
			case <-started:
			case <-time.After(5 * time.Second):
				t.Fatal("download never started")
			}
			deadline := time.NewTimer(5 * time.Second)
			defer deadline.Stop()
			for updater.Snapshot().Downloaded == 0 {
				select {
				case <-changed:
				case <-deadline.C:
					t.Fatal("no intermediate download progress")
				}
			}
			status := updater.Snapshot()
			if status.Status != "downloading" || status.Downloaded <= 0 || status.Downloaded >= status.Total || status.Progress <= 0 || status.Progress >= 100 {
				t.Fatalf("invalid intermediate progress: %+v", status)
			}
			if err := updater.Install(); err == nil {
				t.Error("parallel installation accepted")
			}
			releaseDownload()
			updater.tasks.Wait()
			status = updater.Snapshot()
			if mode == "success" {
				if status.Status != "installing" || status.Progress != 100 || status.Downloaded != int64(len(payload)) {
					t.Fatalf("bad final state: %+v", status)
				}
				if updater.Check() {
					t.Error("check accepted after successful installation handoff")
				}
			} else {
				if status.Status != "error" || status.Error == "" {
					t.Fatalf("missing update failure: %+v", status)
				}
				if updater.busy {
					t.Error("failed update did not unlock retry")
				}
			}
			wantLaunches := int32(1)
			if mode == "corrupt" || mode == "truncated" {
				wantLaunches = 0
			}
			if launched.Load() != wantLaunches {
				t.Fatalf("unexpected installer launches: %d", launched.Load())
			}
			statesMu.Lock()
			defer statesMu.Unlock()
			verified := false
			for _, s := range states {
				if s.Status == "verifying" {
					verified = true
				}
			}
			if mode != "truncated" && !verified {
				t.Error("verification stage not emitted")
			}
			if wantLaunches == 0 {
				files, _ := filepath.Glob(filepath.Join(updater.store.Dir, "temp", "updates", "update-*"))
				if len(files) != 0 {
					t.Errorf("failed download left staging files: %v", files)
				}
			}
		})
	}
}

func TestUpdateRestoresPostExitFailure(t *testing.T) {
	updater, _ := credentialTestUpdater(t, http.NotFound)
	root := filepath.Join(updater.store.Dir, "temp", "updates")
	if err := os.MkdirAll(root, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "update-result.json"), []byte(`{"status":"error","error":"installing: Setup failed with exit code 2"}`), 0600); err != nil {
		t.Fatal(err)
	}
	restored := NewAppUpdater(t.Context(), updater.store, NewNetwork(updater.store), "0.4.13", true, nil, nil)
	if status := restored.Snapshot(); status.Status != "error" || !strings.Contains(status.Error, "exit code 2") {
		t.Fatalf("post-exit failure lost: %+v", status)
	}
}
