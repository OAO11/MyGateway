package gateway

import (
	"net/http"
	"sync/atomic"
	"testing"
	"time"
)

func TestRunningAppFindsNewReleaseWithoutManualCheck(t *testing.T) {
	var published atomic.Bool
	var requests atomic.Int32
	updater, changed := credentialTestUpdater(t, func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if published.Load() {
			writeCredentialTestRelease(w)
		} else {
			_, _ = w.Write([]byte(`{"tag_name":"v0.4.9","assets":[{"id":1,"name":"My-Gateway-Setup-0.4.9-win-x64.exe","size":10},{"id":2,"name":"SHA256SUMS.txt","size":100}]}`))
		}
	})
	if updater.autoCheckInterval > 5*time.Minute || updater.autoCheckDelay > 5*time.Second {
		t.Fatal("automatic checks are too infrequent")
	}
	updater.autoCheckDelay = time.Millisecond
	updater.autoCheckInterval = 25 * time.Millisecond
	updater.Start()
	waitCredentialUpdate(t, updater, changed, "current")
	published.Store(true)
	status := waitCredentialUpdate(t, updater, changed, "available")
	if !status.ShowNotice || status.LatestVersion != "0.4.10" || requests.Load() < 2 {
		t.Fatalf("new release not announced: %+v", status)
	}
	if err := updater.Dismiss(); err != nil {
		t.Fatal(err)
	}
	if updater.Snapshot().ShowNotice {
		t.Fatal("dismissed release was announced again")
	}
}

func TestAutomaticCheckKeepsAvailableReleaseOnNetworkFailure(t *testing.T) {
	var fail atomic.Bool
	updater, changed := credentialTestUpdater(t, func(w http.ResponseWriter, r *http.Request) {
		if fail.Load() {
			http.Error(w, "offline", 503)
			return
		}
		writeCredentialTestRelease(w)
	})
	updater.Check()
	before := waitCredentialUpdate(t, updater, changed, "available")
	fail.Store(true)
	if !updater.startCheck(true) {
		t.Fatal("automatic check did not start")
	}
	deadline := time.After(5 * time.Second)
	for {
		updater.mu.Lock()
		busy := updater.busy
		updater.mu.Unlock()
		if !busy {
			break
		}
		select {
		case <-changed:
		case <-deadline:
			t.Fatal("check did not finish")
		}
	}
	after := updater.Snapshot()
	if !after.ShowNotice || after.LatestVersion != before.LatestVersion || after.Status != "available" || updater.release == nil {
		t.Fatalf("network failure erased available update: %+v", after)
	}
}

func TestAutomaticCheckDoesNotInterruptUpdateOrRetry(t *testing.T) {
	for _, status := range []string{"downloading", "verifying", "installing", "error"} {
		t.Run(status, func(t *testing.T) {
			updater, _ := credentialTestUpdater(t, func(w http.ResponseWriter, r *http.Request) { t.Error("unexpected automatic request") })
			updater.status.Status = status
			updater.status.Available = true
			updater.release = &updateRelease{Version: "0.4.10"}
			updater.busy = status != "error"
			if updater.startCheck(true) {
				t.Fatal("automatic check interrupted active update or retry")
			}
			if updater.Snapshot().Status != status {
				t.Fatal("update status changed")
			}
		})
	}
}

func TestCredentialsSavedDuringBackgroundCheckUseNewCredential(t *testing.T) {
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
		} else if r.Header.Get("Authorization") != "Bearer replacement-token" {
			t.Error("background check did not use new credential")
		}
		writeCredentialTestRelease(w)
	})
	updater.startCheck(true)
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("check did not start")
	}
	if err := updater.SaveSettings(M{"token": "replacement-token"}); err != nil {
		t.Fatal(err)
	}
	close(finish)
	waitCredentialUpdate(t, updater, changed, "available")
	if requests.Load() != 2 {
		t.Fatal("credential replacement did not coalesce a retry")
	}
}
