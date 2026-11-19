package gateway

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestEmptyDiscoveryRetainsPinnedDefaultAndLegacySelection(t *testing.T) {
	b := responseFixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" {
			t.Error("unexpected generation")
		}
		fmt.Fprint(w, `{"data":[]}`)
	})
	s := b.Store.Snapshot()
	p := s.Providers[0]
	p.Models[0].CatalogSeen = true
	p.Models = append(p.Models, Model{ID: "manual", Listed: true, Pinned: true}, Model{ID: "legacy", Listed: true}, Model{ID: "stale", CatalogSeen: true})
	for i, m := range p.Models {
		var err error
		p.Models[i], err = NormalizeModel(m)
		if err != nil {
			t.Fatal(err)
		}
	}
	in := mapOf(p)
	out, e := b.Invoke(t.Context(), "discover", in)
	if e != nil {
		t.Fatal(e)
	}
	models := object(out)["models"].([]Model)
	got := map[string]bool{}
	for _, m := range models {
		got[m.ID] = m.Missing
	}
	if len(got) != 3 || !got["manual"] || !got["legacy"] || !got["fixture-model"] {
		t.Fatal("wrong empty catalog", got)
	}
}

func TestModelDiscoveryRefreshesUpstreamAndPreservesConfiguration(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.URL.Path != "/v1/models" {
			t.Errorf("unexpected path: %s", r.URL.Path)
		}
		if r.Header.Get("Authorization") != "Bearer test-key" {
			t.Error("missing upstream authentication")
		}
		if r.Header.Get("Cache-Control") != "no-cache" {
			t.Error("explicit refresh must revalidate cached catalogues")
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"data":[{"id":"existing","context_window":%d},{"id":"new-%d"}]}`, calls*100000, calls)
	}))
	defer server.Close()
	old, err := NormalizeModel(Model{ID: "existing", Listed: true, DisplayName: "My model", RequestModel: "upstream-alias", Clients: []string{"codex"}, ContextWindow: 32000, MaxOutput: 4000, MaxInput: 28000, LimitSources: map[string]string{"contextWindow": "manual", "maxOutput": "manual", "maxInput": "manual"}, ReasoningLevels: []string{"high"}, ReasoningDefault: "high", InputModalities: []string{"text", "image"}, SettingsManual: true})
	if err != nil {
		t.Fatal(err)
	}
	manual, err := NormalizeModel(Model{ID: "manual-model", Listed: true})
	if err != nil {
		t.Fatal(err)
	}
	models := []Model{old, manual}
	for round := 1; round <= 2; round++ {
		items, err := Discover(context.Background(), Provider{BaseURL: server.URL + "/v1", AuthMode: "bearer"}, "test-key", server.Client())
		if err != nil {
			t.Fatal(err)
		}
		models, err = MergeDiscovered(models, items)
		if err != nil {
			t.Fatal(err)
		}
		found := map[string]Model{}
		for _, m := range models {
			found[m.ID] = m
		}
		current := found["existing"]
		if !current.Listed || current.Missing || current.DisplayName != "My model" || current.RequestModel != "upstream-alias" || current.ContextWindow != 32000 || current.MaxOutput != 4000 || current.MaxInput != 28000 || current.LimitSources["contextWindow"] != "manual" || current.ReasoningDefault != "high" || !current.SettingsManual || len(current.InputModalities) != 2 || len(current.Clients) != 1 {
			t.Fatalf("lost model customization: %+v", current)
		}
		added, ok := found[fmt.Sprintf("new-%d", round)]
		if !ok || added.Listed || added.Missing {
			t.Fatalf("new upstream model missing or automatically selected: %+v", added)
		}
		if _, ok := found["manual-model"]; ok {
			t.Fatal("discovery retained a model absent from upstream")
		}
		if len(models) != 2 {
			t.Fatalf("discovery must contain only the two current upstream models: %v", found)
		}
	}
	if calls != 2 {
		t.Fatalf("discovery reused an old list: %d requests", calls)
	}
}

func TestModelDiscoveryEmptyUpstreamRemovesLocalCandidates(t *testing.T) {
	models, err := MergeDiscovered([]Model{{ID: "local-only", Listed: true}}, []any{})
	if err != nil {
		t.Fatal(err)
	}
	if len(models) != 0 {
		t.Fatalf("empty upstream retained local models: %+v", models)
	}
}

func TestModelDiscoveryDeduplicatesOnlyCurrentUpstreamModels(t *testing.T) {
	models, err := MergeDiscovered([]Model{{ID: "stale", Listed: true}}, []any{"present", M{"id": "present"}, M{"slug": "other"}, M{}})
	if err != nil {
		t.Fatal(err)
	}
	if len(models) != 2 || models[0].ID != "present" || models[1].ID != "other" {
		t.Fatalf("unexpected models: %+v", models)
	}
}
