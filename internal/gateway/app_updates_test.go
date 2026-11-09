package gateway

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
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
