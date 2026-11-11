package gateway

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

type probeRequest struct{ path, auth, key string }

func TestReachabilityProbeAcceptsAnyHTTPStatusWithoutCredentials(t *testing.T) {
	var mu sync.Mutex
	probes := []probeRequest{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		probes = append(probes, probeRequest{r.URL.Path, r.Header.Get("Authorization"), r.Header.Get("x-api-key")})
		mu.Unlock()
		w.WriteHeader(http.StatusNotFound)
	}))
	defer server.Close()
	status, latencyMs, err := probeReachability(context.Background(), server.URL+"/v1", server.Client(), 2*time.Second, probeRetries)
	if err != nil {
		t.Fatalf("404 without a model catalogue must count as reachable: %v", err)
	}
	if status != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", status)
	}
	if latencyMs < 0 {
		t.Fatalf("latency = %d", latencyMs)
	}
	mu.Lock()
	got := slices.Clone(probes)
	mu.Unlock()
	if len(got) != 1 || got[0].path != "/v1" {
		t.Fatalf("probe must GET the configured address itself: %+v", got)
	}
	if got[0].auth != "" || got[0].key != "" {
		t.Fatalf("probe must not send upstream credentials: %+v", got[0])
	}
}

func TestReachabilityProbeTreatsRedirectAsReachable(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/loop", http.StatusMovedPermanently)
	}))
	defer server.Close()
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	status, _, err := probeReachability(context.Background(), server.URL+"/v1", client, 2*time.Second, 0)
	if err != nil || status != http.StatusMovedPermanently {
		t.Fatalf("3xx must count as reachable: status=%d err=%v", status, err)
	}
}

func TestReachabilityProbeRetriesTimeoutsOnce(t *testing.T) {
	var mu sync.Mutex
	attempts := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		attempts++
		mu.Unlock()
		time.Sleep(300 * time.Millisecond)
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()
	timeout := 50 * time.Millisecond
	_, _, err := probeReachability(context.Background(), server.URL, server.Client(), timeout, probeRetries)
	if err == nil {
		t.Fatal("an upstream that never answers in time must fail the probe")
	}
	if message := probeFailureMessage(err, timeout); !strings.Contains(message, "连接超时") {
		t.Fatalf("timeout message = %q", message)
	}
	mu.Lock()
	got := attempts
	mu.Unlock()
	if got != probeRetries+1 {
		t.Fatalf("attempts = %d, want %d", got, probeRetries+1)
	}
}

func TestReachabilityProbeFailsFastOnRefusedConnection(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	_ = listener.Close()
	status, _, err := probeReachability(context.Background(), "http://"+address+"/v1", &http.Client{}, time.Second, probeRetries)
	if err == nil || status != 0 {
		t.Fatalf("a refused connection must fail: status=%d err=%v", status, err)
	}
	if message := probeFailureMessage(err, time.Second); !strings.Contains(message, "无法连接上游") {
		t.Fatalf("refused-connection message = %q", message)
	}
	if _, _, err := probeReachability(context.Background(), "   ", &http.Client{}, time.Second, 0); err == nil {
		t.Fatal("blank target must fail")
	}
}

func connectivityBackend(t *testing.T, baseURL string) *Backend {
	t.Helper()
	dir := t.TempDir()
	codec, err := OpenDataCodec(dir)
	if err != nil {
		t.Fatal(err)
	}
	store, err := OpenStore(dir, codec)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	err = store.Update(func(s *State) error {
		s.Providers = append(s.Providers, Provider{ID: "p_modeless", Name: "Modeless", BaseURL: baseURL, Enabled: true, Protocols: []string{"messages"}, Models: []Model{}})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	backend := &Backend{Store: store, Network: NewNetwork(store), checks: map[string]M{}, ctx: context.Background(), hooks: DesktopHooks{}}
	t.Cleanup(backend.Network.CloseIdleConnections)
	return backend
}

func TestProviderCheckPassesWithoutModelCatalogue(t *testing.T) {
	var mu sync.Mutex
	paths := []string{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		paths = append(paths, r.URL.Path)
		mu.Unlock()
		http.NotFound(w, r)
	}))
	defer server.Close()
	backend := connectivityBackend(t, server.URL+"/v1")
	raw, err := backend.Invoke(context.Background(), "checkProviders", []string{"p_modeless"})
	if err != nil {
		t.Fatal(err)
	}
	results, ok := raw.([]M)
	if !ok || len(results) != 1 {
		t.Fatalf("results = %#v", raw)
	}
	result := results[0]
	if result["status"] != "success" || result["httpStatus"] != http.StatusNotFound || result["error"] != nil {
		t.Fatalf("a provider without a model catalogue must still pass: %+v", result)
	}
	mu.Lock()
	got := slices.Clone(paths)
	mu.Unlock()
	if len(got) != 1 || got[0] != "/v1" {
		t.Fatalf("check must probe the configured address only, never the model list: %v", got)
	}
}

func TestProviderCheckReportsNetworkFailure(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	_ = listener.Close()
	backend := connectivityBackend(t, "http://"+address+"/v1")
	raw, err := backend.Invoke(context.Background(), "checkProviders", []string{"p_modeless"})
	if err != nil {
		t.Fatal(err)
	}
	results, ok := raw.([]M)
	if !ok || len(results) != 1 {
		t.Fatalf("results = %#v", raw)
	}
	result := results[0]
	if result["status"] != "error" || result["httpStatus"] != nil {
		t.Fatalf("refused connection must fail the check: %+v", result)
	}
	message, _ := result["error"].(string)
	if !strings.Contains(message, "无法连接上游") {
		t.Fatalf("error = %q", message)
	}
}

func TestProviderCheckRejectsLoopbackAndInvalidSelections(t *testing.T) {
	backend := connectivityBackend(t, "https://upstream.example/v1")
	err := backend.Store.Update(func(s *State) error {
		s.Providers[0].BaseURL = "http://127.0.0.1:" + strconv.Itoa(s.Port) + "/v1"
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := backend.Invoke(context.Background(), "checkProviders", []string{"p_modeless"}); err == nil || !strings.Contains(err.Error(), "自身") {
		t.Fatalf("loopback upstream must be rejected: %v", err)
	}
	if _, err := backend.Invoke(context.Background(), "checkProviders", []string{}); err == nil {
		t.Fatal("empty selection must be rejected")
	}
	if _, err := backend.Invoke(context.Background(), "checkProviders", []string{"missing"}); err == nil {
		t.Fatal("unknown provider must be rejected")
	}
}
