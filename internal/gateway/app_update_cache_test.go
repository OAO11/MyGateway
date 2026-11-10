package gateway

import (
	"mygateway/internal/updatepack"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestStartupReclaimsOldUpdatePackagesWithoutCredentials(t *testing.T) {
	updater, _ := credentialTestUpdater(t, func(w http.ResponseWriter, r *http.Request) {
		t.Error("cleanup must not need GitHub")
		w.WriteHeader(500)
	})
	updater.status.Status = "error"
	updater.status.Error = "previous installation failure"
	var stages []string
	for _, temporary := range []string{"temp", "tmp"} {
		stage := filepath.Join(updater.store.Dir, temporary, "updates", "update-1")
		os.MkdirAll(stage, 0700)
		os.WriteFile(filepath.Join(stage, updatepack.PackageName("0.4.1")), []byte("obsolete"), 0600)
		stages = append(stages, stage)
	}
	updater.Start()
	deadline := time.Now().Add(9 * time.Second)
	for {
		removed := true
		for _, stage := range stages {
			if _, err := os.Stat(stage); !os.IsNotExist(err) {
				removed = false
			}
		}
		if removed {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("startup did not reclaim legacy cache")
		}
		time.Sleep(50 * time.Millisecond)
	}
}
