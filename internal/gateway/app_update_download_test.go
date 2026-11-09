package gateway

import (
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Real HTTP responses reproduce premature EOF, stalled reads and Range handling.
// Only a byte-for-byte complete, SHA256-verified installer may reach launch.
func TestUpdateDownloadRecovery(t *testing.T) {
	for _, mode := range []string{"eof", "chunked-eof", "ignore-range", "stall-body", "stall-headers", "service-unavailable", "checksum-eof", "checksum-stall", "exhausted", "invalid-range", "wrong-total", "wrong-end", "oversized", "corrupt-resume", "unauthorized"} {
		t.Run(mode, func(t *testing.T) {
			payload := bytes.Repeat([]byte("installer"), 32768)
			total := int64(len(payload))
			cut := total * 3 / 4
			name := "My-Gateway-Setup-0.4.16-win-x64.exe"
			sums := fmt.Sprintf("%x  %s\n", sha256.Sum256(payload), name)
			var requests, checksumRequests, launches atomic.Int32
			updater, changed := credentialTestUpdater(t, func(w http.ResponseWriter, r *http.Request) {
				if strings.HasSuffix(r.URL.Path, "/2") {
					number := checksumRequests.Add(1)
					w.Header().Set("Content-Length", strconv.Itoa(len(sums)))
					if number == 1 && strings.HasPrefix(mode, "checksum-") {
						fmt.Fprint(w, sums[:10])
						w.(http.Flusher).Flush()
						if mode == "checksum-stall" {
							<-r.Context().Done()
						}
						return
					}
					fmt.Fprint(w, sums)
					return
				}
				number := requests.Add(1)
				if mode == "unauthorized" {
					w.WriteHeader(http.StatusUnauthorized)
					return
				}
				if number == 1 && mode == "service-unavailable" {
					w.WriteHeader(http.StatusServiceUnavailable)
					return
				}
				if number == 1 && mode == "stall-headers" {
					<-r.Context().Done()
					return
				}
				if mode == "oversized" {
					w.Write(payload)
					w.(http.Flusher).Flush()
					w.Write([]byte("extra"))
					return
				}
				offset := int64(0)
				if value := r.Header.Get("Range"); value != "" {
					var err error
					offset, err = strconv.ParseInt(strings.TrimSuffix(strings.TrimPrefix(value, "bytes="), "-"), 10, 64)
					if err != nil || offset <= 0 || offset >= total {
						t.Errorf("invalid resume request %q", value)
						w.WriteHeader(416)
						return
					}
					if number == 2 && offset != cut {
						t.Errorf("resume at %d, expected %d (75%%)", offset, cut)
					}
				}
				if mode == "ignore-range" {
					offset = 0
				}
				if offset > 0 {
					start, end, size := offset, total-1, total
					if mode == "invalid-range" {
						start++
					}
					if mode == "wrong-total" {
						size++
					}
					if mode == "wrong-end" {
						end--
					}
					w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, size))
				}
				if mode != "chunked-eof" {
					w.Header().Set("Content-Length", strconv.FormatInt(total-offset, 10))
				}
				if offset > 0 {
					w.WriteHeader(http.StatusPartialContent)
				}
				failFirst := number == 1 && !strings.HasPrefix(mode, "checksum-")
				if failFirst || mode == "exhausted" {
					end := cut
					if offset > 0 {
						end = offset + (total-offset)/2
					}
					w.Write(payload[offset:end])
					w.(http.Flusher).Flush()
					if mode == "stall-body" {
						<-r.Context().Done()
					}
					return
				}
				data := bytes.Clone(payload[offset:])
				if mode == "corrupt-resume" {
					data[0] ^= 0xff
				}
				w.Write(data)
			})
			if strings.Contains(mode, "stall") {
				updater.downloadIdleTimeout = 100 * time.Millisecond
			}
			updater.release = &updateRelease{Version: "0.4.16", Setup: releaseAsset{ID: 1, Name: name, Size: total}, Checksums: releaseAsset{ID: 2}}
			updater.status.Available = true
			sentinel := filepath.Join(updater.store.Dir, "custom-script.js")
			if err := os.WriteFile(sentinel, []byte("existing user data"), 0600); err != nil {
				t.Fatal(err)
			}
			updater.launch = func(path string) error {
				launches.Add(1)
				data, err := os.ReadFile(path)
				if err != nil || !bytes.Equal(data, payload) {
					t.Error("incomplete or corrupt installer launched")
				}
				return nil
			}
			var statesMu sync.Mutex
			var states []AppUpdateStatus
			originalChanged := updater.changed
			updater.changed = func() {
				state := updater.Snapshot()
				statesMu.Lock()
				states = append(states, state)
				statesMu.Unlock()
				originalChanged()
			}
			if err := updater.Install(); err != nil {
				t.Fatal(err)
			}
			success := mode == "eof" || mode == "chunked-eof" || mode == "ignore-range" || strings.Contains(mode, "stall") || mode == "service-unavailable" || mode == "checksum-eof"
			want := "error"
			if success {
				want = "installing"
			}
			status := waitCredentialUpdate(t, updater, changed, want)
			updater.tasks.Wait()
			if data, err := os.ReadFile(sentinel); err != nil || string(data) != "existing user data" {
				t.Fatal("download touched existing data")
			}
			if success {
				if launches.Load() != 1 || status.Downloaded != total || status.Progress != 100 || status.Retrying {
					t.Fatalf("bad recovery: %+v launches=%d", status, launches.Load())
				}
				wantRequests := int32(2)
				if strings.HasPrefix(mode, "checksum-") {
					wantRequests = 1
				}
				if requests.Load() != wantRequests {
					t.Fatalf("requests=%d want=%d", requests.Load(), wantRequests)
				}
			} else {
				if launches.Load() != 0 || updater.busy || !status.Available || status.Retrying {
					t.Fatalf("bad failure state: %+v", status)
				}
				files, err := filepath.Glob(filepath.Join(updater.store.Dir, "temp", "updates", "update-*"))
				if err != nil || len(files) != 0 {
					t.Fatalf("failed download left staging files: %v %v", files, err)
				}
				if mode == "exhausted" && (requests.Load() != 3 || !strings.Contains(status.Error, "已尝试 3 次")) {
					t.Fatalf("unbounded or unclear failure: %d %+v", requests.Load(), status)
				}
				if (mode == "unauthorized" || mode == "oversized") && requests.Load() != 1 {
					t.Fatal("permanent error was retried")
				}
			}
			statesMu.Lock()
			defer statesMu.Unlock()
			retrySeen := false
			for _, state := range states {
				if state.Retrying {
					retrySeen = true
					if state.Status != "downloading" || state.Attempt < 2 {
						t.Fatalf("invalid retry progress: %+v", state)
					}
				}
			}
			if mode != "unauthorized" && mode != "oversized" && !retrySeen {
				t.Fatal("no visible retry feedback")
			}
		})
	}
}

func TestUpdateDownloadCancellation(t *testing.T) {
	for _, phase := range []string{"body", "backoff"} {
		t.Run(phase, func(t *testing.T) {
			payload := bytes.Repeat([]byte("installer"), 4096)
			name := "My-Gateway-Setup-0.4.16-win-x64.exe"
			started := make(chan struct{})
			var requests atomic.Int32
			updater, changed := credentialTestUpdater(t, func(w http.ResponseWriter, r *http.Request) {
				if strings.HasSuffix(r.URL.Path, "/2") {
					fmt.Fprintf(w, "%x  %s\n", sha256.Sum256(payload), name)
					return
				}
				requests.Add(1)
				w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
				w.Write(payload[:1024])
				w.(http.Flusher).Flush()
				close(started)
				if phase == "body" {
					<-r.Context().Done()
				}
			})
			ctx, cancel := context.WithCancel(updater.ctx)
			defer cancel()
			updater.ctx = ctx
			if phase == "backoff" {
				updater.downloadRetryDelay = time.Minute
			}
			updater.release = &updateRelease{Setup: releaseAsset{ID: 1, Name: name, Size: int64(len(payload))}, Checksums: releaseAsset{ID: 2}}
			updater.status.Available = true
			updater.launch = func(string) error { t.Error("canceled download launched"); return nil }
			if err := updater.Install(); err != nil {
				t.Fatal(err)
			}
			select {
			case <-started:
			case <-time.After(5 * time.Second):
				t.Fatal("download did not start")
			}
			if phase == "backoff" {
				deadline := time.NewTimer(5 * time.Second)
				defer deadline.Stop()
				for !updater.Snapshot().Retrying {
					select {
					case <-changed:
					case <-deadline.C:
						t.Fatal("no retry")
					}
				}
			}
			cancel()
			status := waitCredentialUpdate(t, updater, changed, "error")
			updater.tasks.Wait()
			if requests.Load() != 1 || updater.busy || status.Retrying {
				t.Fatalf("cancellation did not stop retries: %+v", status)
			}
			files, _ := filepath.Glob(filepath.Join(updater.store.Dir, "temp", "updates", "update-*"))
			if len(files) != 0 {
				t.Fatalf("cancellation left files: %v", files)
			}
		})
	}
}

func TestUpdateDownloadIdleDeadlineResetsOnData(t *testing.T) {
	for _, phase := range []string{"setup", "checksums"} {
		t.Run(phase, func(t *testing.T) {
			payload := bytes.Repeat([]byte("installer"), 4096)
			name := "My-Gateway-Setup-0.4.16-win-x64.exe"
			var requests atomic.Int32
			updater, changed := credentialTestUpdater(t, func(w http.ResponseWriter, r *http.Request) {
				data := payload
				isChecksum := strings.HasSuffix(r.URL.Path, "/2")
				if isChecksum {
					data = []byte(fmt.Sprintf("%x  %s\n", sha256.Sum256(payload), name))
				} else {
					requests.Add(1)
				}
				if (phase == "checksums") == isChecksum {
					w.Header().Set("Content-Length", strconv.Itoa(len(data)))
					for start := 0; start < len(data); {
						end := min(start+len(data)/8, len(data))
						w.Write(data[start:end])
						w.(http.Flusher).Flush()
						start = end
						if start < len(data) {
							timer := time.NewTimer(40 * time.Millisecond)
							select {
							case <-timer.C:
							case <-r.Context().Done():
								timer.Stop()
								return
							}
						}
					}
				} else {
					w.Write(data)
				}
			})
			updater.downloadIdleTimeout = 200 * time.Millisecond
			updater.release = &updateRelease{Setup: releaseAsset{ID: 1, Name: name, Size: int64(len(payload))}, Checksums: releaseAsset{ID: 2}}
			updater.status.Available = true
			updater.launch = func(string) error { return nil }
			if err := updater.Install(); err != nil {
				t.Fatal(err)
			}
			waitCredentialUpdate(t, updater, changed, "installing")
			updater.tasks.Wait()
			if requests.Load() != 1 {
				t.Fatal("active transfer was unnecessarily retried")
			}
		})
	}
}

func TestUpdateDownloadCanRetryAfterFailure(t *testing.T) {
	payload := []byte("complete installer")
	name := "My-Gateway-Setup-0.4.16-win-x64.exe"
	var recovered atomic.Bool
	updater, changed := credentialTestUpdater(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/2") {
			fmt.Fprintf(w, "%x  %s\n", sha256.Sum256(payload), name)
			return
		}
		if !recovered.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.Write(payload)
	})
	updater.release = &updateRelease{Setup: releaseAsset{ID: 1, Name: name, Size: int64(len(payload))}, Checksums: releaseAsset{ID: 2}}
	updater.status.Available = true
	updater.launch = func(string) error { return nil }
	if err := updater.Install(); err != nil {
		t.Fatal(err)
	}
	waitCredentialUpdate(t, updater, changed, "error")
	updater.tasks.Wait()
	recovered.Store(true)
	if err := updater.Install(); err != nil {
		t.Fatalf("retry rejected: %v", err)
	}
	state := waitCredentialUpdate(t, updater, changed, "installing")
	updater.tasks.Wait()
	if state.Error != "" || state.Retrying || state.Progress != 100 {
		t.Fatalf("stale failure after recovery: %+v", state)
	}
}
