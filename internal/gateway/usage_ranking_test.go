package gateway

import (
	"testing"
	"time"
)

func TestUsageQueryRanksKnownTokensAcrossChunksAndFilters(t *testing.T) {
	db, err := OpenUsage(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })

	jan := time.Date(2024, time.January, 10, 12, 0, 0, 0, time.UTC).UnixMilli()
	feb := time.Date(2024, time.February, 10, 12, 0, 0, 0, time.UTC).UnixMilli()
	rows := []M{
		{"id": "a1", "client": "codex", "startedAt": jan, "providerId": "alpha", "provider": "Alpha", "model": "model-x", "totalTokens": 60, "usageState": "complete", "outcome": "success"},
		{"id": "a2", "client": "codex", "startedAt": feb, "providerId": "alpha", "provider": "Alpha", "model": "model-y", "totalTokens": 50, "usageState": "complete", "outcome": "success"},
		{"id": "b1", "client": "claude", "startedAt": feb, "providerId": "beta", "provider": "Beta", "model": "model-x", "totalTokens": 90, "usageState": "complete", "outcome": "success"},
		{"id": "c1", "client": "codex", "startedAt": feb, "providerId": "gamma", "provider": "Gamma", "model": "model-z", "totalTokens": 30, "usageState": "complete", "outcome": "success"},
		{"id": "d1", "client": "codex", "startedAt": feb, "providerId": "delta", "provider": "Delta", "model": "model-w", "totalTokens": 20, "usageState": "complete", "outcome": "success"},
		{"id": "e1", "client": "codex", "startedAt": feb, "providerId": "epsilon", "provider": "Epsilon", "model": "model-v", "totalTokens": 10, "usageState": "complete", "outcome": "success"},
		{"id": "f1", "client": "codex", "startedAt": feb, "providerId": "zeta", "provider": "Zeta", "model": "model-u", "totalTokens": 5, "usageState": "complete", "outcome": "success"},
		{"id": "unknown", "client": "codex", "startedAt": feb, "providerId": "unknown", "provider": "Unknown", "model": "model-unknown", "usageState": "missing", "outcome": "success"},
	}
	for _, row := range rows {
		row["providerName"] = row["provider"]
		if err := db.Record(row); err != nil {
			t.Fatal(err)
		}
	}

	result, err := db.Query(M{"range": "all"})
	if err != nil {
		t.Fatal(err)
	}
	providers := result["topProviders"].([]M)
	models := result["topModels"].([]M)
	if len(providers) != 5 || str(providers[0]["provider"]) != "Alpha" || num(providers[0]["totalTokens"]) != 110 {
		t.Fatalf("unexpected provider ranking: %#v", providers)
	}
	if len(models) != 5 || str(models[0]["model"]) != "model-x" || num(models[0]["totalTokens"]) != 150 {
		t.Fatalf("unexpected model ranking: %#v", models)
	}

	filtered, err := db.Query(M{"range": "all", "provider": "beta"})
	if err != nil {
		t.Fatal(err)
	}
	providers = filtered["topProviders"].([]M)
	models = filtered["topModels"].([]M)
	if len(providers) != 1 || str(providers[0]["provider"]) != "Beta" || len(models) != 1 || str(models[0]["model"]) != "model-x" || num(models[0]["totalTokens"]) != 90 {
		t.Fatalf("provider filter was not applied to rankings: providers=%#v models=%#v", providers, models)
	}

	filtered, err = db.Query(M{"range": "all", "model": "model-y"})
	if err != nil {
		t.Fatal(err)
	}
	providers = filtered["topProviders"].([]M)
	models = filtered["topModels"].([]M)
	if len(providers) != 1 || str(providers[0]["provider"]) != "Alpha" || len(models) != 1 || str(models[0]["model"]) != "model-y" {
		t.Fatalf("model filter was not applied to rankings: providers=%#v models=%#v", providers, models)
	}
}
