package gateway

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/pelletier/go-toml/v2"
)

func codexConfigFixture(t *testing.T, mode string) (*ConfigSync, State) {
	t.Helper()
	root := t.TempDir()
	codec, err := OpenDataCodec(root)
	if err != nil {
		t.Fatal(err)
	}
	paths := ClientPaths{"codex": filepath.Join(root, "config.toml"), "codexCatalog": filepath.Join(root, "models.json")}
	model, err := NormalizeModel(Model{ID: "test-model", Listed: true})
	if err != nil {
		t.Fatal(err)
	}
	state := DefaultState()
	state.Providers = []Provider{{ID: "p_123456789abc", Name: "Test", Enabled: true, Protocols: []string{"responses", "messages"}, Models: []Model{model}}}
	state.Clients["codex"] = Client{Mode: mode, ActiveProviderID: state.Providers[0].ID, ProviderIDs: []string{state.Providers[0].ID}, ModelIDs: []string{state.Providers[0].ID + "/test-model"}}
	return NewConfigSync(root, paths, codec), state
}

func assertCodexIntegerRetries(t *testing.T, raw []byte) {
	t.Helper()
	var config struct {
		Providers map[string]struct {
			Request uint64 `toml:"request_max_retries"`
			Stream  uint64 `toml:"stream_max_retries"`
		} `toml:"model_providers"`
	}
	if err := toml.Unmarshal(raw, &config); err != nil {
		t.Fatalf("Codex unsigned retry fields cannot parse: %v", err)
	}
	p, ok := config.Providers["my_gateway"]
	if !ok || p.Request != 15 || p.Stream != 15 {
		t.Fatalf("wrong retry values: %+v", config)
	}
}

func TestClaudeRetryConfigurationIsManaged(t *testing.T) {
	syncer, state := codexConfigFixture(t, "direct")
	state.Clients["claude"] = state.Clients["codex"]
	path := filepath.Join(filepath.Dir(syncer.Dir), "claude-settings.json")
	syncer.Paths["claude"] = path
	original := []byte("{\"env\":{\"CLAUDE_CODE_MAX_RETRIES\":\"3\",\"USER_FLAG\":\"keep\"}}")
	if err := os.WriteFile(path, original, 0600); err != nil {
		t.Fatal(err)
	}
	plan, err := syncer.Plan("claude", state, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(plan.Conflicts) != 0 {
		t.Fatalf("first Claude retry sync reported a conflict: %+v", plan.Conflicts)
	}
	if _, err = syncer.Execute(plan, plan.Token, false); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	config, err := parseConfig(raw, "jsonc")
	if err != nil {
		t.Fatal(err)
	}
	env := object(config["env"])
	if env["CLAUDE_CODE_MAX_RETRIES"] != "15" {
		t.Fatalf("wrong Claude retry limit: %v", env["CLAUDE_CODE_MAX_RETRIES"])
	}
	if env["USER_FLAG"] != "keep" {
		t.Fatal("unmanaged Claude environment was lost")
	}
	restore, err := syncer.Plan("claude", state, true)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = syncer.Execute(restore, restore.Token, false); err != nil {
		t.Fatal(err)
	}
	restored, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(restored, original) {
		t.Fatalf("Claude retry setting was not restored: %s, %v", restored, err)
	}
}

func TestPiRetryConfigurationIsManaged(t *testing.T) {
	syncer, state := codexConfigFixture(t, "direct")
	state.Clients["pi"] = state.Clients["codex"]
	root := filepath.Dir(syncer.Dir)
	path := filepath.Join(root, "pi-settings.json")
	syncer.Paths["pi"] = path
	syncer.Paths["piModels"] = filepath.Join(root, "pi-models.json")
	original := []byte("{\"retry\":{\"enabled\":false,\"maxRetries\":3,\"baseDelayMs\":777},\"custom\":true}")
	if err := os.WriteFile(path, original, 0600); err != nil {
		t.Fatal(err)
	}
	plan, err := syncer.Plan("pi", state, false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = syncer.Execute(plan, plan.Token, false); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	config, err := parseConfig(raw, "jsonc")
	if err != nil {
		t.Fatal(err)
	}
	retry := object(config["retry"])
	if retry["enabled"] != true || num(retry["maxRetries"]) != 15 {
		t.Fatalf("wrong Pi retry configuration: %+v", retry)
	}
	if num(retry["baseDelayMs"]) != 777 {
		t.Fatal("unmanaged Pi retry setting was lost")
	}
	if config["custom"] != true {
		t.Fatal("unmanaged Pi setting was lost")
	}
	restore, err := syncer.Plan("pi", state, true)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = syncer.Execute(restore, restore.Token, false); err != nil {
		t.Fatal(err)
	}
	restored, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(restored, original) {
		t.Fatalf("Pi retry setting was not restored: %s, %v", restored, err)
	}
	if _, err = os.Stat(syncer.Paths["piModels"]); !os.IsNotExist(err) {
		t.Fatal("restoring Pi configuration did not remove its generated models file")
	}
}

func TestCodexConfigWritesIntegerRetries(t *testing.T) {
	for _, mode := range []string{"aggregate", "direct"} {
		t.Run(mode, func(t *testing.T) {
			syncer, state := codexConfigFixture(t, mode)
			original := []byte("user_limit = 9007199254740993\nuser_ratio = 1.0\nuser_date = 2026-11-11\n[model_providers.other]\nrequest_max_retries = 7\n[mcp_servers.sample]\nstartup_timeout_sec = 30\n")
			if err := os.WriteFile(syncer.Paths["codex"], original, 0600); err != nil {
				t.Fatal(err)
			}
			plan, err := syncer.Plan("codex", state, false)
			if err != nil {
				t.Fatal(err)
			}
			for _, file := range plan.Files {
				if file.Key == "codex" {
					assertCodexIntegerRetries(t, file.Content)
					assertCodexIntegerRetries(t, file.Desired)
				}
			}
			if _, err = syncer.Execute(plan, plan.Token, false); err != nil {
				t.Fatal(err)
			}
			raw, err := os.ReadFile(syncer.Paths["codex"])
			if err != nil {
				t.Fatal(err)
			}
			parsed, err := parseConfig(raw, "toml")
			if err != nil {
				t.Fatal(err)
			}
			if parsed["user_limit"] != int64(9007199254740993) || parsed["user_ratio"] != float64(1) {
				t.Fatalf("unmanaged numeric types changed: %v", parsed)
			}
			if object(object(parsed["mcp_servers"])["sample"])["startup_timeout_sec"] != int64(30) {
				t.Fatal("MCP integer changed")
			}
			again, err := syncer.Plan("codex", state, false)
			if err != nil {
				t.Fatal(err)
			}
			for _, file := range again.Files {
				if !bytes.Equal(file.Before, file.Content) {
					t.Fatalf("second sync changed %s", file.Key)
				}
			}
			restore, err := syncer.Plan("codex", state, true)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = syncer.Execute(restore, restore.Token, false); err != nil {
				t.Fatal(err)
			}
			restored, err := os.ReadFile(syncer.Paths["codex"])
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(original, restored) {
				t.Fatal("restore lost original configuration")
			}
		})
	}
}

func TestCodexConfigRepairsLegacyFloatRetries(t *testing.T) {
	syncer, state := codexConfigFixture(t, "aggregate")
	plan, err := syncer.Plan("codex", state, false)
	if err != nil {
		t.Fatal(err)
	}
	// Reproduce the old serialized output in both the current file and encrypted journal.
	for i := range plan.Files {
		f := &plan.Files[i]
		if f.Key != "codex" {
			continue
		}
		m, err := parseConfig(f.Desired, "toml")
		if err != nil {
			t.Fatal(err)
		}
		p := object(object(m["model_providers"])["my_gateway"])
		p["request_max_retries"] = float64(0)
		p["stream_max_retries"] = float64(0)
		f.Content, err = toml.Marshal(m)
		if err != nil {
			t.Fatal(err)
		}
		f.Desired = f.Content
	}
	if _, err = syncer.Execute(plan, plan.Token, false); err != nil {
		t.Fatal(err)
	}
	repair, err := syncer.Plan("codex", state, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(repair.Conflicts) != 0 {
		t.Fatal("unchanged legacy configuration reported as external conflict")
	}
	for _, f := range repair.Files {
		if f.Key == "codex" {
			if bytes.Equal(f.Before, f.Content) {
				t.Fatal("legacy float retries were treated as equal to integers")
			}
			assertCodexIntegerRetries(t, f.Content)
		}
	}
	if _, err = syncer.Execute(repair, repair.Token, false); err != nil {
		t.Fatal(err)
	}
	// External numeric type changes must still require confirmation.
	raw, err := os.ReadFile(syncer.Paths["codex"])
	if err != nil {
		t.Fatal(err)
	}
	raw = []byte(strings.Replace(string(raw), "request_max_retries = 15", "request_max_retries = 15.0", 1))
	if err = os.WriteFile(syncer.Paths["codex"], raw, 0600); err != nil {
		t.Fatal(err)
	}
	conflict, err := syncer.Plan("codex", state, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(conflict.Conflicts) != 1 {
		t.Fatalf("lost external modification conflict: %+v", conflict.Conflicts)
	}
	if _, err = syncer.Execute(conflict, conflict.Token, false); err == nil {
		t.Fatal("overwrote external change without confirmation")
	}
}

func TestConfigRestorePreservesTypesWithUnmanagedChanges(t *testing.T) {
	syncer, state := codexConfigFixture(t, "aggregate")
	original := []byte("[model_providers.my_gateway]\nrequest_max_retries = 9\nstream_max_retries = 8\ncustom_ratio = 1.0\ncustom_date = 2026-11-11\ncustom_rows = [{limit = 9007199254740993}]\n")
	if err := os.WriteFile(syncer.Paths["codex"], original, 0600); err != nil {
		t.Fatal(err)
	}
	plan, err := syncer.Plan("codex", state, false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = syncer.Execute(plan, plan.Token, false); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(syncer.Paths["codex"])
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(syncer.Paths["codex"], append([]byte("external_limit = 42\n"), raw...), 0600); err != nil {
		t.Fatal(err)
	}
	restore, err := syncer.Plan("codex", state, true)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = syncer.Execute(restore, restore.Token, false); err != nil {
		t.Fatal(err)
	}
	raw, err = os.ReadFile(syncer.Paths["codex"])
	if err != nil {
		t.Fatal(err)
	}
	current, err := parseConfig(raw, "toml")
	if err != nil {
		t.Fatal(err)
	}
	expected, err := parseConfig(original, "toml")
	if err != nil {
		t.Fatal(err)
	}
	if current["external_limit"] != int64(42) {
		t.Fatal("external change lost")
	}
	got, _ := toml.Marshal(current["model_providers"])
	want, _ := toml.Marshal(expected["model_providers"])
	if !bytes.Equal(got, want) {
		t.Fatalf("restored provider types differ:\n%s\nwant:\n%s", got, want)
	}
}

func TestJSONConfigSynchronizationStillPreservesCommentsAndNumbers(t *testing.T) {
	raw := []byte("{\n// keep this comment\n\"unmanaged\": 17,\n\"env\": {}\n}")
	out, err := renderConfig(raw, "jsonc", []configEdit{{Keys: []string{"env", "timeout"}, Field: configField{true, 30}}})
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(out, []byte("keep this comment")) {
		t.Fatal("JSON comment lost")
	}
	m, err := parseConfig(out, "jsonc")
	if err != nil {
		t.Fatal(err)
	}
	got, _ := json.Marshal(m)
	if string(got) != `{"env":{"timeout":30},"unmanaged":17}` {
		t.Fatalf("unexpected JSON: %s", got)
	}
}

func TestCodexModeSwitchKeepsSelectedProviderModels(t *testing.T) {
	syncer, state := codexConfigFixture(t, "aggregate")
	second := state.Providers[0]
	second.ID = "p_abcdef123456"
	second.Name = "Second"
	state.Providers = append(state.Providers, second)
	client := state.Clients["codex"]
	client.ProviderIDs = append(client.ProviderIDs, second.ID)
	client.ModelIDs = append(client.ModelIDs, second.ID+"/test-model")
	client.DefaultModel = second.ID + "/test-model"
	for _, mode := range []string{"aggregate", "direct", "aggregate"} {
		client.Mode = mode
		state.Clients["codex"] = client
		plan, err := syncer.Plan("codex", state, false)
		if err != nil {
			t.Fatal(err)
		}
		if len(plan.Conflicts) != 0 {
			t.Fatalf("mode switch caused conflicts: %+v", plan.Conflicts)
		}
		if _, err = syncer.Execute(plan, plan.Token, false); err != nil {
			t.Fatal(err)
		}
		raw, err := os.ReadFile(syncer.Paths["codex"])
		if err != nil {
			t.Fatal(err)
		}
		assertCodexIntegerRetries(t, raw)
		config, err := parseConfig(raw, "toml")
		if err != nil {
			t.Fatal(err)
		}
		expected := second.ID + "/test-model"
		count := 2
		if mode == "direct" {
			expected = state.Providers[0].ID + "/test-model"
			count = 1
		}
		if config["model"] != expected {
			t.Fatalf("%s selected model %v, want %s", mode, config["model"], expected)
		}
		catalogBytes, err := os.ReadFile(syncer.Paths["codexCatalog"])
		if err != nil {
			t.Fatal(err)
		}
		var catalog struct {
			Models []M `json:"models"`
		}
		if err = json.Unmarshal(catalogBytes, &catalog); err != nil {
			t.Fatal(err)
		}
		if len(catalog.Models) != count {
			t.Fatalf("%s catalog has %d models, want %d", mode, len(catalog.Models), count)
		}
	}
}

func TestBuildClientConfigDoesNotAliasInput(t *testing.T) {
	syncer, state := codexConfigFixture(t, "aggregate")
	current := map[string]M{"codex": {"model_providers": M{"other": M{"request_max_retries": int64(7)}}, "custom": []any{M{"limit": int64(9)}}}}
	built, err := BuildClientConfig("codex", state, syncer.Paths, current)
	if err != nil {
		t.Fatal(err)
	}
	object(object(built["codex"]["model_providers"])["other"])["request_max_retries"] = int64(4)
	object(built["codex"]["custom"].([]any)[0])["limit"] = int64(3)
	providers := object(current["codex"]["model_providers"])
	if providers["my_gateway"] != nil || object(providers["other"])["request_max_retries"] != int64(7) || object(current["codex"]["custom"].([]any)[0])["limit"] != int64(9) {
		t.Fatal("building configuration mutated its input")
	}
}
