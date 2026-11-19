package gateway

import (
	"testing"
	"time"
)

func TestScriptLogsFlushRetainAndRedact(t *testing.T) {
	b := syncStatusBackend(t)
	l := b.Logs
	// Seed old rows and advance AUTOINCREMENT so both bounded retention rules fire.
	insert := `INSERT INTO script_logs(seq,time,runId,scriptId,scriptName,providerId,provider,level,cipher) VALUES(?,?,'r','s','s','p','p','info','fixture')`
	if _, err := l.db.Exec(insert, 1, time.Now().UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if _, err := l.db.Exec(insert, scriptLogRowLimit+1, time.Now().Add(-31*24*time.Hour).UnixMilli()); err != nil {
		t.Fatal(err)
	}
	l.Record(Script{}, Provider{}, "first", "info", "masked fixture-secret", "fixture-secret")
	l.Record(Script{}, Provider{}, "second", "error", "failed")
	var n int
	if err := l.db.QueryRow("SELECT COUNT(*) FROM script_logs").Scan(&n); err != nil || n != 2 {
		t.Fatalf("critical flush or retention failed: %d %v", n, err)
	}
	r, err := l.Query(M{})
	if err != nil {
		t.Fatal(err)
	}
	rows := r["rows"].([]M)
	if rows[1]["message"] != "masked [已隐藏]" || rows[0]["runId"] != "second" {
		t.Fatal("buffering broke ordering or redaction")
	}
	l.Record(Script{}, Provider{}, "last", "info", "normal shutdown")
	if err = l.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenScriptLogs(b.Store.Dir, b.Store.codec)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	r, err = reopened.Query(M{})
	if err != nil || integer(r["total"]) != 3 {
		t.Fatal("lost buffered log on shutdown", err)
	}
}
