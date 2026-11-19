package gateway

import (
	"bytes"
	"database/sql"
	"encoding/csv"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestReconcileMigratesV1AndExportsFilteredSnapshot(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "usage", "chunks")
	if e := os.MkdirAll(dir, 0700); e != nil {
		t.Fatal(e)
	}
	old, e := sql.Open("sqlite", filepath.Join(dir, "requests-202401-0001.sqlite"))
	if e != nil {
		t.Fatal(e)
	}
	_, e = old.Exec(chunkSchema + `PRAGMA user_version=1; INSERT INTO usage_requests(seq,id,startedAt,client,providerId,provider,model,endpoint,status,outcome,streaming,totalTokens,usageState) VALUES(1,'legacy',1704888000000,'codex','p','Acme-key-a','m','responses',200,'success',0,80,'complete')`)
	if e != nil {
		t.Fatal(e)
	}
	if e = old.Close(); e != nil {
		t.Fatal(e)
	}
	db, e := OpenUsage(root)
	if e != nil {
		t.Fatal(e)
	}
	defer db.Close()
	row := M{"startedAt": time.Date(2024, 2, 11, 12, 0, 0, 0, time.UTC).UnixMilli(), "client": "codex", "providerId": "p", "providerName": "Acme", "model": "m", "clientModel": "p/m", "upstreamModel": "up", "keyLabel": "\t=1+1", "outcome": "success", "upstreamRequestId": "up-01", "errorMessage": "do-not-export-private-detail"}
	for _, v := range []struct {
		id, key string
		total   any
	}{{"a", "ka", 10}, {"b", "kb", 15}, {"c", "ka", nil}} {
		row["id"], row["keyId"], row["totalTokens"] = v.id, v.key, v.total
		row["usageState"] = "complete"
		if v.total == nil {
			row["usageState"] = "partial"
			row["outcome"] = "interrupted"
			row["usageNote"] = "incomplete_stream"
		}
		if e = db.Record(row); e != nil {
			t.Fatal(e)
		}
	}
	view, e := db.Query(M{"range": "all", "tab": "keys", "provider": "p"})
	if e != nil {
		t.Fatal(e)
	}
	groups := map[string]int{}
	for _, r := range view["rows"].([]M) {
		groups[str(r["keyId"])] = integer(r["totalTokens"])
	}
	if len(groups) != 3 || groups[""] != 80 || groups["ka"] != 10 || groups["kb"] != 15 || integer(object(view["summary"])["totalTokens"]) != 105 {
		t.Fatalf("wrong attribution: %v", groups)
	}
	filter, e := parseUsage(M{"range": "all", "provider": "p", "keyId": "ka", "coverage": "incomplete", "snapshot": view["snapshot"]})
	if e != nil {
		t.Fatal(e)
	}
	row["id"] = "after-snapshot"
	if e = db.Record(row); e != nil {
		t.Fatal(e)
	}
	data, n, e := db.reconciliationCSV(t.Context(), filter, nil)
	if e != nil || n != 1 {
		t.Fatalf("CSV rows=%d err=%v", n, e)
	}
	if bytes.Contains(data, []byte("do-not-export")) {
		t.Fatal("raw error leaked")
	}
	records, e := csv.NewReader(strings.NewReader(strings.TrimPrefix(string(data), "\ufeff"))).ReadAll()
	if e != nil || len(records) != 2 {
		t.Fatal(e)
	}
	fields := map[string]string{}
	for i, k := range records[0] {
		fields[k] = records[1][i]
	}
	if fields["id"] != "c" || fields["totalTokens"] != "" || fields["upstreamRequestId"] != "up-01" || fields["keyLabel"] != "'\t=1+1" || fields["clientModel"] != "p/m" || fields["reason"] != "流未完成" {
		t.Fatalf("wrong export: %v", fields)
	}
	if _, e = time.Parse(time.RFC3339Nano, fields["startedAt"]); e != nil {
		t.Fatal(e)
	}
	// The 0.4.62 reader checks user_version before accepting a file. Its writer
	// does not know about the nullable route columns and must still be able to append.
	if e = db.Close(); e != nil {
		t.Fatal(e)
	}
	legacy, e := sql.Open("sqlite", filepath.Join(dir, "requests-202401-0001.sqlite"))
	if e != nil {
		t.Fatal(e)
	}
	defer legacy.Close()
	var version int
	if e = legacy.QueryRow("PRAGMA user_version").Scan(&version); e != nil || version != 1 {
		t.Fatal("old executable would refuse this shard", version, e)
	}
	if _, e = legacy.Exec(`INSERT INTO usage_requests(seq,id,startedAt,client,providerId,provider,model,endpoint,status,outcome,streaming,usageState) VALUES(99,'after-rollback',1704888000000,'codex','p','Acme-key-a','m','responses',200,'success',0,'missing')`); e != nil {
		t.Fatal(e)
	}
}
