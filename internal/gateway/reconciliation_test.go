package gateway

import (
	"strings"
	"testing"
	"time"
)

func TestReconcileTwoKeysAndLegacy(t *testing.T) {
	db, e := OpenUsage(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	defer db.Close()
	for i, k := range []string{"key-a", "key-b", ""} {
		r := M{"id": "r" + k, "client": "codex", "startedAt": time.Now().UnixMilli(), "provider": "Shop-" + k, "providerId": "p", "model": "m", "outcome": "interrupted", "usageState": "missing"}
		if k != "" {
			r["providerName"] = "Shop"
			r["keyId"] = k
			r["keyLabel"] = k
			r["totalTokens"] = (i + 1) * 100
			r["usageState"] = "complete"
		}
		if e = db.Record(r); e != nil {
			t.Fatal(e)
		}
	}
	in := M{"range": "all", "provider": "p", "tab": "keys"}
	v, e := db.Query(in)
	if e != nil {
		t.Fatal(e)
	}
	if len(v["rows"].([]M)) != 3 || num(v["summary"].(M)["totalTokens"]) != 300 {
		t.Fatal(v)
	}
	in["tab"] = "requests"
	in["coverage"] = "incomplete"
	v, e = db.Query(in)
	if e != nil || num(v["totalRows"]) != 1 || v["rows"].([]M)[0]["totalTokens"] != nil {
		t.Fatal(v, e)
	}
	if got := csvSafe(" =3+3"); !strings.HasPrefix(got, "'") {
		t.Fatal("spreadsheet formula not neutralized")
	}
}
