package gateway

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestPreviewShowsEffortAndExplainsRemovalWithoutRevealingSecrets(t *testing.T) {
	for _, level := range append(append([]string{}, reasoningLevels...), "ULTRA", "auto") {
		d := previewChange("config.toml", []string{"model_reasoning_effort"}, configField{true, level}, configField{})
		if d.Before != level || d.After != "未设置" || d.Kind != "remove" || d.Field != "model_reasoning_effort" {
			t.Fatalf("effort: %+v", d)
		}
	}
	for _, tc := range []struct {
		keys  []string
		value any
	}{
		{[]string{"model_reasoning_effort"}, "private-canary"}, {[]string{"env", "ANTHROPIC_AUTH_TOKEN"}, "private-canary"},
		{[]string{"model_providers", "my_gateway"}, M{"experimental_bearer_token": "private-canary"}}, {nil, M{"key": "private-canary"}},
	} {
		d := previewChange("config.toml", tc.keys, configField{}, configField{true, tc.value})
		raw, _ := json.Marshal(d)
		if d.Kind != "add" || strings.Contains(string(raw), "private-canary") {
			t.Fatal("unsafe change")
		}
	}
}
