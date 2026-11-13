package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

type clientUpdateTransport func(*http.Request) (*http.Response, error)

func (f clientUpdateTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func clientUpdateFixture(t *testing.T, transport clientUpdateTransport) *ClientManager {
	t.Helper()
	root := clientFixtureRoot(t, t.TempDir())
	write := func(path, text string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatalf("create fixture directory %q: %v", filepath.Dir(path), err)
		}
		if err := os.WriteFile(path, []byte(text), 0600); err != nil {
			t.Fatalf("write fixture %q: %v", path, err)
		}
	}
	node := "node.exe"
	if runtime.GOOS != "windows" {
		node = "node"
	}
	write(filepath.Join(root, node), "fixture, never executed")
	write(filepath.Join(root, "node_modules/npm/bin/npm-cli.js"), "fixture, never executed")
	write(filepath.Join(root, "node_modules/npm/package.json"), `{"version":"11.0.0"}`)
	manager := NewClientManager(root)
	manager.Env = func() []string { return []string{"PATH=" + root} }
	manager.HTTP = &http.Client{Transport: transport}
	for _, id := range []string{"codex", "claude"} {
		app, _ := applicationInfo(id)
		dir := filepath.Join(root, "node_modules", filepath.FromSlash(app.Package))
		metadata, _ := json.Marshal(M{"name": app.Package, "version": "1.0.0", "bin": M{app.Command: "cli.js"}})
		write(filepath.Join(dir, "package.json"), string(metadata))
		write(filepath.Join(dir, "cli.js"), "fixture, never executed")
		shim := filepath.Join(root, app.Command+".cmd")
		write(shim, "node_modules/"+app.Package+"/cli.js")
		manager.Detected[id] = M{"installed": true, "path": shim, "version": "1.0.0"}
		manager.Updates[id] = M{"status": "available", "canUpdate": true, "currentVersion": "1.0.0", "latestVersion": "1.1.0"}
	}
	return manager
}

func TestClientUpdateStartsWithoutPromptAndTracksPreparationFailure(t *testing.T) {
	started, finish := make(chan struct{}), make(chan struct{})
	manager := clientUpdateFixture(t, func(r *http.Request) (*http.Response, error) {
		close(started)
		select {
		case <-finish:
		case <-r.Context().Done():
			return nil, r.Context().Err()
		}
		return &http.Response{StatusCode: 503, Body: io.NopCloser(strings.NewReader("unavailable")), Header: make(http.Header)}, nil
	})
	backend := &Backend{Clients: manager}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	result := make(chan error, 1)
	go func() { _, err := backend.manageClient(ctx, "codex", "update"); result <- err }()
	select {
	case <-started:
	case err := <-result:
		t.Fatalf("update stopped before version lookup: %v", err)
	case <-ctx.Done():
		t.Fatal("update did not reach version lookup")
	}
	_, _, operations, _, _ := manager.Snapshot()
	if operations["codex"]["status"] != "updating" {
		t.Error("preparation did not expose updating status")
	}
	if _, err := manager.Update(ctx, "claude"); err == nil {
		t.Error("concurrent client update was not rejected")
	}
	close(finish)
	select {
	case err := <-result:
		if err == nil {
			t.Fatal("expected registry failure")
		}
	case <-ctx.Done():
		t.Fatal("update did not complete")
	}
	_, updates, operations, _, _ := manager.Snapshot()
	if operations["codex"]["status"] != "error" || updates["codex"]["status"] != "error" {
		t.Fatal("failure did not release update state")
	}
	if updates["codex"]["canUpdate"] != true {
		t.Fatal("failure removed retry capability")
	}
}

func TestClientUpdateExecutesWithoutConfirmation(t *testing.T) {
	var manager *ClientManager
	manager = clientUpdateFixture(t, func(r *http.Request) (*http.Response, error) {
		// Change the installation after planning so execution must revalidate it.
		path := str(manager.Detected["codex"]["path"])
		if err := os.WriteFile(path, []byte("changed npm entry"), 0600); err != nil {
			return nil, err
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"name":"@openai/codex","version":"1.1.0"}`)), Header: make(http.Header)}, nil
	})
	// No PromptManager is installed: updates must not request a dialog.
	backend := &Backend{Clients: manager}
	_, err := backend.manageClient(t.Context(), "codex", "update")
	if err == nil {
		t.Fatal("changed installation was not rejected")
	}
	_, _, operations, _, _ := manager.Snapshot()
	if operations["codex"]["status"] != "error" {
		t.Fatal("execution failure left updating state active")
	}
}

func TestBatchClientUpdatesRunWithoutPromptAndFinishAfterFailures(t *testing.T) {
	attempts := 0
	var manager *ClientManager
	manager = clientUpdateFixture(t, func(r *http.Request) (*http.Response, error) {
		attempts++
		_, _, _, _, batch := manager.Snapshot()
		if batch["running"] != true || len(stringsOf(batch["targets"])) != 2 {
			t.Error("batch targets were not locked before preparation")
		}
		return nil, errors.New("fixture version lookup failure")
	})
	backend := &Backend{Clients: manager}
	result, err := backend.updateAll(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if attempts != 2 || object(result)["failed"] != 2 {
		t.Fatalf("batch stopped before attempting both updates: attempts=%d result=%v", attempts, result)
	}
	_, _, _, _, batch := manager.Snapshot()
	if batch["running"] != false || len(arrayOf(batch["results"])) != 2 {
		t.Fatal("batch did not finish and unlock clients")
	}
}

// Exercise the public Invoke path: testing ClientManager alone misses the
// backend's lock, which used to serialize npm updates with configuration writes.
func TestClientUpdatesDoNotBlockOtherClientConfiguration(t *testing.T) {
	for _, method := range []string{"updateClient", "updateAllClients"} {
		t.Run(method, func(t *testing.T) {
			b := syncStatusBackend(t)
			started, release := make(chan struct{}), make(chan struct{})
			var startOnce, releaseOnce sync.Once
			t.Cleanup(func() { releaseOnce.Do(func() { close(release) }) })
			b.Clients = clientUpdateFixture(t, func(r *http.Request) (*http.Response, error) {
				startOnce.Do(func() { close(started) })
				select {
				case <-release:
				case <-r.Context().Done():
					return nil, r.Context().Err()
				}
				return nil, errors.New("fixture registry failure")
			})
			done := make(chan struct{})
			go func() { defer close(done); b.Invoke(t.Context(), method, "codex") }()
			select {
			case <-started:
			case <-time.After(3 * time.Second):
				t.Fatal("update did not start")
			}
			ctx, cancel := context.WithTimeout(t.Context(), time.Second)
			defer cancel()
			saved := make(chan error, 1)
			go func() { _, err := b.Invoke(ctx, "setClient", syncStatusPayload("claude")); saved <- err }()
			select {
			case err := <-saved:
				if err != nil {
					t.Fatalf("save during update: %v", err)
				}
			case <-ctx.Done():
				t.Fatal("Claude configuration waited for the Codex update")
			}
			if state := b.Store.Snapshot(); state.SyncStatus["claude"]["dirty"] != false {
				t.Fatalf("Claude configuration was not synchronized: %v", state.SyncStatus)
			}
			if _, err := os.ReadFile(b.Syncer.Paths["claude"]); err != nil {
				t.Fatal(err)
			}
			select {
			case <-done:
				t.Fatal("update finished before save was verified")
			default:
			}
			duplicate := make(chan error, 1)
			go func() { _, err := b.Invoke(ctx, "updateClient", "claude"); duplicate <- err }()
			select {
			case err := <-duplicate:
				if err == nil {
					t.Fatal("concurrent npm operation accepted")
				}
			case <-ctx.Done():
				t.Fatal("duplicate update queued instead of reporting busy")
			}
			releaseOnce.Do(func() { close(release) })
			select {
			case <-done:
			case <-time.After(3 * time.Second):
				t.Fatal("update did not finish")
			}
		})
	}
}

func TestClientInstallUsesConfiguredRegistryAndRepairsInterruptedInstall(t *testing.T) {
	manager := clientUpdateFixture(t, func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "mirror.example" {
			return nil, errors.New("the configured registry must be asked first")
		}
		body := `{"name":"@openai/codex","version":"1.1.0"}`
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{}}, nil
	})
	app, _ := applicationInfo("codex")
	version, registry, err := manager.latest(t.Context(), app, app.Package, "https://mirror.example")
	if err != nil || version != "1.1.0" || registry != "https://mirror.example" {
		t.Fatalf("latest = %q from %q, error = %v", version, registry, err)
	}
	plan, err := installation(app, manager.Detected["codex"], manager.Env())
	if err != nil {
		t.Fatal(err)
	}
	args, err := npmArguments(app, ClientPreview{Client: "codex", Operation: "update", Version: version, Registry: registry, Plan: plan})
	if err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(args, " ")
	if !strings.Contains(joined, "--registry https://mirror.example") || !strings.Contains(joined, "--@openai:registry=https://mirror.example") || strings.Contains(joined, "registry.npmjs.org") {
		t.Fatalf("npm arguments ignore the configured registry: %s", joined)
	}
	// npm removes the launcher before downloading; a killed run leaves only the package.
	if err = os.Remove(plan.Path); err != nil {
		t.Fatal(err)
	}
	if err = vacant(app, plan.Prefix); err != nil {
		t.Fatalf("an interrupted install could not be repaired: %v", err)
	}
}
