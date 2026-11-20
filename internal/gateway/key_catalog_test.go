package gateway

import (
	"errors"
	"reflect"
	"strings"
	"testing"
)

func TestRefreshKeyCatalogIsolation(t *testing.T) {
	keys := []providerKey{{id: "a", label: "A", legacy: true}, {id: "b", label: "B"}}
	p := Provider{ID: "p", Models: []Model{
		{ID: "shared", KeyID: "a", Listed: true, DisplayName: "A custom"}, {ID: "old", KeyID: "a", CatalogSeen: true},
		{ID: "shared", KeyID: "b", DisplayName: "B custom"}, {ID: "only-b", KeyID: "b", Listed: true, CatalogSeen: true},
	}}
	fetch := func(catalogs [][]any, errs []error) M {
		t.Helper()
		r, err := mergeKeyCatalogs(p, keys, catalogs, errs, nil)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	out := fetch([][]any{{"shared", "shared", "new-a"}, nil}, []error{nil, errors.New("HTTP 401")})
	got := out["models"].([]Model)
	if len(got) != 4 || got[0].DisplayName != "A custom" || !got[0].Listed || got[1].KeyID != "a" || !reflect.DeepEqual(got[2:], p.Models[2:]) || !strings.Contains(str(out["warning"]), "B：HTTP 401") {
		t.Fatal("partial result overwrote or crossed channels")
	}
	p.Models = got
	out = fetch([][]any{nil, {"shared"}}, []error{nil, nil})
	got = out["models"].([]Model)
	if len(got) != 1 || got[0].KeyID != "b" || got[0].Listed || got[0].DisplayName != "B custom" {
		t.Fatal("successful empty catalogue or independent choices not respected", got)
	}
}

func TestSplitLegacyModelCatalogDoesNotGuessOrBroaden(t *testing.T) {
	p := Provider{ID: "p", Models: []Model{{ID: "alpha", Listed: true, CatalogSeen: true, DisplayName: "old alias"}, {ID: "beta", Listed: true, CatalogSeen: true}}}
	keys := []providerKey{{id: "a", label: "A", legacy: true}, {id: "b", label: "B"}}
	if _, err := mergeKeyCatalogs(p, keys, [][]any{{"alpha"}, nil}, []error{nil, errors.New("HTTP 401")}, nil); err == nil {
		t.Fatal("partial refresh must not guess the original catalogue's ownership")
	}
	r, err := mergeKeyCatalogs(p, keys, [][]any{{"alpha"}, {"beta"}}, make([]error, 2), nil)
	if err != nil {
		t.Fatal(err)
	}
	m := r["models"].([]Model)
	if len(m) != 2 || m[0].KeyID != "a" || m[0].DisplayName != "old alias" || !m[0].Listed || m[1].KeyID != "b" || !m[1].Listed {
		t.Fatal("failed to split the original catalogue")
	}
}

func TestScopedTemplateRoundTrip(t *testing.T) {
	p := Provider{KeyRefs: []KeyRef{{ID: "k_a", Label: "A"}, {ID: "k_b", Label: "B"}}, Models: []Model{{ID: "shared", KeyID: "k_a"}, {ID: "shared", KeyID: "k_b", Listed: true}}}
	m := mapOf(p)
	if err := templateCatalogScopes(m); err != nil {
		t.Fatal(err)
	}
	var exported Provider
	if err := decode(m, &exported); err != nil {
		t.Fatal(err)
	}
	if exported.Models[0].KeyID != "key-1" || exported.Models[1].KeyID != "key-2" {
		t.Fatal("export retained machine-local identities")
	}
	keys := []providerKey{{id: "k_new_a"}, {id: "k_new_b"}}
	if err := importCatalogScopes(&exported, keys[:1], m); err == nil {
		t.Fatal("accepted incomplete scoped template")
	}
	if err := importCatalogScopes(&exported, keys, m); err != nil {
		t.Fatal(err)
	}
	if exported.Models[0].KeyID != "k_new_a" || exported.Models[1].KeyID != "k_new_b" || !exported.Models[1].Listed {
		t.Fatal("import lost ownership")
	}
}
