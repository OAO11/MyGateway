package gateway

import (
	"reflect"
	"slices"
	"testing"
	"time"
)

func TestUsageResultFiltersSeparateErrorsFailuresAndCancellation(t *testing.T) {
	db, err := OpenUsage(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	for i, row := range []M{
		{"id": "ok", "outcome": "success", "status": 200},
		{"id": "created", "outcome": "success", "status": 201},
		{"id": "http", "outcome": "http_error", "status": 404},
		{"id": "stream", "outcome": "stream_error", "status": 200},
		{"id": "rejected", "outcome": "rejected", "status": 400},
		{"id": "network", "outcome": "network_error", "status": 0},
		{"id": "interrupted", "outcome": "interrupted", "status": 200},
		{"id": "cancelled", "outcome": "cancelled", "status": 200},
		{"id": "legacy", "outcome": "unknown", "status": 0},
	} {
		row["startedAt"] = time.Date(2026, time.Month(1+i%2), 10, 12, i, 0, 0, time.UTC).UnixMilli()
		row["client"], row["providerId"], row["provider"], row["model"] = "codex", "test", "Test", "model"
		if err := db.Record(row); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct {
		status string
		ids    []string
	}{
		{"all", []string{"cancelled", "created", "http", "interrupted", "legacy", "network", "ok", "rejected", "stream"}},
		{"success", []string{"created", "ok"}},
		{"errors", []string{"http", "rejected", "stream"}},
		{"failed", []string{"interrupted", "legacy", "network"}},
		{"cancelled", []string{"cancelled"}},
	} {
		t.Run(tc.status, func(t *testing.T) {
			result, err := db.Query(M{"range": "all", "status": tc.status})
			if err != nil {
				t.Fatal(err)
			}
			ids := []string{}
			for _, row := range result["rows"].([]M) {
				ids = append(ids, str(row["id"]))
			}
			slices.Sort(ids)
			if !reflect.DeepEqual(ids, tc.ids) {
				t.Fatalf("result filter %s: got %v, want %v", tc.status, ids, tc.ids)
			}
			if integer(result["summary"].(M)["requests"]) != len(tc.ids) || integer(result["totalRows"]) != len(tc.ids) {
				t.Fatal("summary and rows disagree with the result filter")
			}
			for _, tab := range []string{"providers", "models"} {
				grouped, err := db.Query(M{"range": "all", "status": tc.status, "tab": tab})
				if err != nil {
					t.Fatal(err)
				}
				rows := grouped["rows"].([]M)
				if len(rows) != 1 || integer(rows[0]["requests"]) != len(tc.ids) {
					t.Fatalf("%s aggregation does not respect %s filter: %v", tab, tc.status, rows)
				}
			}
		})
	}
}
