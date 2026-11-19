package gateway

import (
	"bytes"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync/atomic"
	"testing"
)

func TestReliabilityPortSaveDoesNotResumePausedGateway(t *testing.T) {
	b := syncStatusBackend(t)
	original := []byte("model = 'original-model'\n")
	if err := os.MkdirAll(filepath.Dir(b.Syncer.Paths["codex"]), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(b.Syncer.Paths["codex"], original, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := b.Invoke(t.Context(), "setClient", syncStatusPayload("codex")); err != nil {
		t.Fatal(err)
	}
	if _, err := b.Invoke(t.Context(), "toggleGateway", nil); err != nil {
		t.Fatal(err)
	}
	if b.Gateway.Running() {
		t.Fatal("test fixture did not pause")
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	listener.Close()
	if _, err := b.Invoke(t.Context(), "saveGatewayPort", strconv.Itoa(port)); err != nil {
		t.Fatal(err)
	}
	current, err := os.ReadFile(b.Syncer.Paths["codex"])
	if err != nil {
		t.Fatal(err)
	}
	if b.Gateway.Running() || b.Store.Snapshot().Port != port || b.Store.Snapshot().SyncStatus["codex"]["suspended"] != true || !bytes.Equal(current, original) {
		t.Errorf("saving a port silently started the gateway; suspended=%v, original client config retained=%v", b.Store.Snapshot().SyncStatus["codex"]["suspended"], bytes.Equal(current, original))
	}
	if _, err := b.Invoke(t.Context(), "toggleGateway", nil); err != nil {
		t.Fatal(err)
	}
	current, err = os.ReadFile(b.Syncer.Paths["codex"])
	if err != nil || !b.Gateway.Running() || !bytes.Contains(current, []byte(strconv.Itoa(port))) {
		t.Fatal("explicit resume did not apply the saved port", err)
	}
}

func TestReliabilityRestoreCanRecoverCompletedPendingTransaction(t *testing.T) {
	b := syncStatusBackend(t)
	if _, err := b.Invoke(t.Context(), "setClient", syncStatusPayload("codex")); err != nil {
		t.Fatal(err)
	}
	journal := b.Syncer.journalPath("codex")
	raw, err := os.ReadFile(journal)
	if err != nil {
		t.Fatal(err)
	}
	// The durable journal has been committed; only removing .pending was interrupted.
	if err := os.WriteFile(journal+".pending", raw, 0600); err != nil {
		t.Fatal(err)
	}
	b.Syncer = NewConfigSync(b.Store.Dir, b.Syncer.Paths, b.Store.codec)
	if _, err := b.Invoke(t.Context(), "restore", "codex"); err != nil {
		t.Errorf("a completed interrupted transaction cannot be restored after reopening: %v", err)
	}
}

func TestReliabilityScriptRetryBudgetIsRespected(t *testing.T) {
	var calls atomic.Int32
	b := responseFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Retry-After", "0")
		w.WriteHeader(http.StatusServiceUnavailable)
		io.WriteString(w, "temporarily unavailable")
	})
	bindPassthrough(t, b, 0)
	w := postResponse(t, b, "p_223456789abc/fixture-model", "responses", "review-script-budget", M{"input": []any{}, "stream": true})
	if calls.Load() != 1 || w.Code != 503 {
		t.Errorf("script configured maxRetries=0, but upstream received %d POSTs (status=%d)", calls.Load(), w.Code)
	}
}

func bindPassthrough(t *testing.T, b *Backend, retries int) {
	t.Helper()
	const code = `const http=require('node:http');
module.exports.createProxyServer=({upstream})=>http.createServer((req,res)=>{
 const out=http.request(upstream+req.url,{method:req.method,headers:req.headers},reply=>{res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);});
 out.on('error',()=>{res.writeHead(502);res.end('proxy failed');});req.pipe(out);
});`
	if b.Registry.Node == "" {
		t.Skip("Node.js unavailable")
	}
	item, err := b.Registry.Prepare(t.Context(), M{"name": "review fixture", "code": code, "enabled": true, "providerIds": []string{"p_223456789abc"}, "maxRetries": retries, "baseDelayMs": 1, "maxDelayMs": 1}, []string{"p_223456789abc"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := b.Registry.Save(item, scriptFingerprint(item)); err != nil {
		t.Fatal(err)
	}
	if err := b.Scripts.Reconcile(true); err != nil {
		t.Fatal(err)
	}
}

func TestScriptContinuationSharesUpstreamAttempts(t *testing.T) {
	for _, retries := range []int{0, 1} {
		t.Run(strconv.Itoa(retries), func(t *testing.T) {
			var calls atomic.Int32
			b := responseFixture(t, func(w http.ResponseWriter, r *http.Request) {
				if calls.Add(1) == 1 {
					w.WriteHeader(400)
					io.WriteString(w, foreignReasoningError)
					return
				}
				io.WriteString(w, `{"id":"continued"}`)
			})
			bindPassthrough(t, b, retries)
			w := postResponse(t, b, "p_223456789abc/fixture-model", "responses", "script-thread", M{"input": withForeignReasoning()})
			want := 400
			if retries > 0 {
				want = 200
			}
			if w.Code != want || calls.Load() != int32(1+retries) {
				t.Fatalf("status %d; received %d upstream attempts", w.Code, calls.Load())
			}
		})
	}
}

func TestReliabilityAcceptedPostIsNotReplayedOnEOF(t *testing.T) {
	var calls atomic.Int32
	b := responseFixture(t, func(w http.ResponseWriter, r *http.Request) {
		if _, err := io.Copy(io.Discard, r.Body); err != nil {
			t.Error(err)
		}
		if calls.Add(1) == 1 {
			connection, _, err := w.(http.Hijacker).Hijack()
			if err != nil {
				t.Error(err)
				return
			}
			connection.Close()
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "event: response.completed\ndata: {\"type\":\"response.completed\"}\n\n")
	})
	w := postResponse(t, b, "p_223456789abc/fixture-model", "responses", "review-accepted-post", M{"input": []any{}, "stream": true})
	if calls.Load() != 1 || w.Code != 502 {
		t.Errorf("upstream had already consumed the full request; gateway sent %d POSTs after EOF (status=%d)", calls.Load(), w.Code)
	}
}

func TestReliabilityDistinctKeyRoutesCannotCollide(t *testing.T) {
	s := DefaultState()
	secondary, err := NormalizeModel(Model{ID: "fixture-model", Listed: true})
	if err != nil {
		t.Fatal(err)
	}
	overlapping, err := NormalizeModel(Model{ID: "k_secondary/fixture-model", Listed: true})
	if err != nil {
		t.Fatal(err)
	}
	p := Provider{ID: "p_review", Name: "review provider", Enabled: true, Protocols: []string{"responses"}, Models: []Model{overlapping, secondary}, Secret: "cipher-fixture-primary", KeyCiphers: []string{"cipher-fixture-secondary"}, KeyRefs: []KeyRef{{ID: "k_primary", Label: "primary", Legacy: true}, {ID: "k_secondary", Label: "secondary"}}}
	s.Providers = []Provider{p}
	selected := keyRouteID(p, secondary, p.KeyRefs[1])
	s.Clients["codex"] = Client{Mode: "direct", ActiveProviderID: p.ID, ModelIDs: []string{selected}, DefaultModel: selected}
	if _, err := ResolveRoute(s, "codex", selected, "responses", ""); err == nil {
		t.Error("pre-existing ambiguous route was accepted")
	}
}

func TestReliabilityProviderSaveCannotRerouteASelectedKey(t *testing.T) {
	b := syncStatusBackend(t)
	var primaryUsed atomic.Bool
	upstream := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		primaryUsed.Store(r.Header.Get("Authorization") == "Bearer review-fixture-primary")
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "event: response.completed\ndata: {\"type\":\"response.completed\"}\n\n")
	})
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server := &http.Server{Handler: upstream}
	go server.Serve(listener)
	t.Cleanup(func() { server.Close() })
	input := M{"name": "review routing fixture", "baseUrl": "http://" + listener.Addr().String(), "protocols": []string{"responses"}, "keys": []string{"review-fixture-primary", "review-fixture-secondary"}, "models": []M{{"id": "fixture-model", "listed": true}}}
	created, err := b.saveProvider(input)
	if err != nil {
		t.Fatal(err)
	}
	p, err := ProviderByID(b.Store.Snapshot(), str(created["id"]))
	if err != nil {
		t.Fatal(err)
	}
	selected := keyRouteID(p, p.Models[0], p.KeyRefs[1])
	if _, err = b.Invoke(t.Context(), "setClient", M{"client": "codex", "mode": "direct", "activeProviderId": p.ID, "providerIds": []string{p.ID}, "modelIds": []string{selected}, "defaultModel": selected}); err != nil {
		t.Fatal(err)
	}
	input["id"] = p.ID
	input["keys"] = []string{}
	input["models"] = []M{{"id": p.KeyRefs[1].ID + "/fixture-model", "listed": true}, {"id": "fixture-model", "listed": true}}
	if _, err := b.Invoke(t.Context(), "saveProvider", input); err == nil {
		t.Error("ambiguous provider update was saved")
	}
	w := gatewayRequest(t, b, selected, http.Header{"Authorization": []string{"Bearer " + b.Store.Snapshot().GatewayToken}})
	if primaryUsed.Load() || w.Code != 200 {
		t.Errorf("rejected update changed the existing secondary-key route; HTTP=%d", w.Code)
	}
}
