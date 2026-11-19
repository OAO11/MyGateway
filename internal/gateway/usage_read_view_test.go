package gateway

import (
	"testing"
	"time"
)

func TestUsageReadViewPrunesUTCMonthsAndDoesNotBlockWriters(t *testing.T) {
	db, err := OpenUsage(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	write := func(id string, at time.Time) error {
		return db.Record(M{"id": id, "client": "codex", "startedAt": at.UnixMilli()})
	}
	start := time.Date(2025, 2, 1, 0, 0, 0, 0, time.UTC)
	end := start.AddDate(0, 1, 0)
	jan := start.Add(-time.Hour)
	if err = write("jan", jan); err != nil {
		t.Fatal(err)
	}
	if err = write("feb", start); err != nil {
		t.Fatal(err)
	}
	q, err := parseUsage(M{"range": "all"})
	if err != nil {
		t.Fatal(err)
	}
	q.Start = &start
	q.End = &end
	func() {
		db.readers.RLock()
		defer db.readers.RUnlock()
		v, err := db.readView(q)
		if err != nil {
			t.Fatal(err)
		}
		defer v.close()
		if len(v.chunks) != 1 || v.chunks[0].Month != "202502" {
			t.Fatal("opened unrelated months")
		}
		done := make(chan error, 1)
		go func() { done <- write("late", start.Add(time.Hour)) }()
		select {
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("active read view blocked a log write")
		}
		r, err := v.query(q)
		if err != nil {
			t.Fatal(err)
		}
		if integer(r["totalRows"]) != 1 || integer(object(r["history"])["total"]) != 2 || int64(num(object(r["history"])["first"])) != jan.UnixMilli() {
			t.Fatal("query mixed snapshots or lost unfiltered history")
		}
	}()
	if _, err = db.Delete([]string{"jan"}, true); err != nil {
		t.Fatal(err)
	}
	r, err := db.Query(M{"range": "all"})
	if err != nil {
		t.Fatal(err)
	}
	if int64(num(object(r["history"])["first"])) != start.UnixMilli() {
		t.Fatal("earliest timestamp stale after deletion")
	}
}
