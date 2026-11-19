package gateway

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
)

func TestManualRouteProbeIsSingleAndSeparateFromRealTraffic(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		body   string
		ok     bool
	}{{"auth", 401, `{"error":"refused"}`, false}, {"limited", 429, `{}`, false}, {"catalog", 200, `{"data":[]}`, false}, {"empty", 200, `{"object":"response","output":[]}`, false}, {"generation", 200, `{"object":"response","output":[{"type":"message","content":[{"type":"output_text","text":"OK"}]}]}`, true}} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			b := responseFixture(t, func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				if r.Header.Get("Authorization") != "Bearer provider-key-p_123456789abc" {
					t.Error("wrong fixed credential")
				}
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tc.status)
				io.WriteString(w, tc.body)
			})
			in := M{"client": "codex", "route": "p_123456789abc/fixture-model"}
			if _, e := b.Invoke(t.Context(), "testRoute", in); e == nil || calls.Load() != 0 {
				t.Fatal("probe without confirmation")
			}
			in["confirmed"] = true
			reply, e := b.Invoke(t.Context(), "testRoute", in)
			if e != nil {
				t.Fatal(e)
			}
			r := object(reply)
			if r["ok"] != tc.ok || integer(r["status"]) != tc.status || calls.Load() != 1 || str(r["requestId"]) == "" {
				t.Fatalf("probe=%v calls=%d", r, calls.Load())
			}
			v, e := b.Usage.Query(M{"range": "all"})
			if e != nil || len(v["rows"].([]M)) != 1 || v["rows"].([]M)[0]["requestSource"] != "route-test" {
				t.Fatal(v, e)
			}
			info, e := b.Invoke(t.Context(), "routeInfo", in)
			if e != nil || len(object(object(info)["last"])) != 0 || calls.Load() != 1 {
				t.Fatal("inspection did not stay local", e)
			}
			if tc.ok {
				postResponse(t, b, str(in["route"]), "responses", "", M{"input": "Real client"})
				info, e = b.Invoke(t.Context(), "routeInfo", in)
				if e != nil || str(object(object(info)["last"])["id"]) == "" || object(object(info)["last"])["id"] == r["requestId"] {
					t.Fatal("missing real request", info, e)
				}
			}
		})
	}
}

func TestPreviewConflictCancelDoesNotChangeEitherConfiguration(t *testing.T) {
	b := syncStatusBackend(t)
	in := syncStatusPayload("claude")
	if _, e := b.Invoke(t.Context(), "setClient", in); e != nil {
		t.Fatal(e)
	}
	path := b.Syncer.Paths["claude"]
	raw, e := os.ReadFile(path)
	if e != nil {
		t.Fatal(e)
	}
	var fields M
	if e = json.Unmarshal(raw, &fields); e != nil {
		t.Fatal(e)
	}
	fields["model"] = M{"token": "private-nested-preview"}
	raw, _ = json.Marshal(fields)
	if e = os.WriteFile(path, raw, 0600); e != nil {
		t.Fatal(e)
	}
	in["mode"] = "aggregate"
	before := b.Store.Snapshot()
	p, e := b.Invoke(t.Context(), "previewClient", in)
	public, _ := json.Marshal(p)
	if e != nil || len(object(p)["changes"].([]configChange)) == 0 || strings.Contains(string(public), "private-nested-preview") {
		t.Fatal("unsafe or missing preview", e)
	}
	b.Prompts.OnChange = func(m M) {
		if m != nil && m["phase"] == "ready" {
			_ = b.Prompts.Answer(M{"id": m["id"], "confirmed": false})
		}
	}
	r, e := b.Invoke(t.Context(), "setClient", in)
	if e != nil || object(r)["cancelled"] != true {
		t.Fatal(r, e)
	}
	after, e := os.ReadFile(path)
	if e != nil || !bytes.Equal(raw, after) || !reflect.DeepEqual(before, b.Store.Snapshot()) {
		t.Fatal("cancel mutated configuration")
	}
}
func TestRoutingPresetChecksUnchangedInvalidReferenceAtomically(t *testing.T) {
	b := syncStatusBackend(t)
	for _, c := range []string{"codex", "claude"} {
		if e := b.setClient(syncStatusPayload(c)); e != nil {
			t.Fatal(e)
		}
	}
	if _, e := b.Invoke(t.Context(), "routingPreset", M{"op": "save", "name": "office"}); e != nil {
		t.Fatal(e)
	}
	if len(arrayOf(b.Store.Public()["routingPresetNames"])) != 1 {
		t.Fatal("preset not visible")
	}
	if e := b.Store.Update(func(s *State) error {
		p := s.Providers[0]
		p.Protocols = []string{"responses"}
		s.Providers[0] = p
		c := s.Clients["codex"]
		c.DefaultModel = ""
		s.Clients["codex"] = c
		return nil
	}); e != nil {
		t.Fatal(e)
	}
	before := b.Store.Snapshot()
	if _, e := b.Invoke(t.Context(), "routingPreset", M{"op": "apply", "name": "office"}); e == nil {
		t.Fatal("invalid unchanged route accepted")
	}
	if !reflect.DeepEqual(before, b.Store.Snapshot()) {
		t.Fatal("preset partially updated")
	}
}
