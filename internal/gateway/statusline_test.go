package gateway

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func statuslineTestBackend(t *testing.T) *Backend {
	t.Helper()
	root := filepath.Join(t.TempDir(), "space 中文's folder")
	backend, err := OpenBackend(t.Context(), BackendOptions{DataDir: filepath.Join(root, "data"), Home: filepath.Join(root, "home"), Env: func(string) string { return "" }, SkipDetection: true, SkipGateway: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = backend.Close() })
	return backend
}
func statuslineCall(t *testing.T, b *Backend, method string, input M) statuslineView {
	t.Helper()
	value, err := b.Invoke(t.Context(), method, input)
	if err != nil {
		t.Fatal(err)
	}
	return value.(statuslineView)
}
func statuslinePut(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := AtomicWrite(path, data); err != nil {
		t.Fatal(err)
	}
}
func TestStatuslineCodexPreservationConflictAndRestore(t *testing.T) {
	b := statuslineTestBackend(t)
	path := b.Syncer.Paths["codex"]
	statuslinePut(t, path, []byte("# user configuration\nmodel='original-model'\n[model_providers.custom]\nbase_url='http://localhost:1234'\n[mcp_servers.demo]\ncommand='demo'\n[tui]\nstatus_line=['future-item','model-name']\nstatus_line_use_colors=false\nnotifications=true\n"))
	original, err := statuslineRead(path)
	if err != nil {
		t.Fatal(err)
	}
	view := statuslineCall(t, b, "getStatusline", M{"client": "codex"})
	if !same(view.Items, []string{"future-item", "model-name"}) || view.UseColors {
		t.Fatalf("existing native layout lost: %+v", view)
	}
	updated := statuslineCall(t, b, "saveStatusline", M{"client": "codex", "revision": view.Revision, "enabled": true, "items": []string{"future-item", "model-with-reasoning", "context-used"}, "useColors": true})
	raw, _ := statuslineRead(path)
	config, _ := parseConfig(raw, "toml")
	before, _ := parseConfig(original, "toml")
	for _, key := range []string{"model", "model_providers", "mcp_servers"} {
		if !same(config[key], before[key]) {
			t.Fatalf("unrelated field %s changed", key)
		}
	}
	if getField(config, []string{"tui", "notifications"}).Value != true || !updated.HasBackup {
		t.Fatal("native tui fields or backup lost")
	}
	if _, err = b.Invoke(t.Context(), "saveStatusline", M{"client": "codex", "revision": view.Revision, "enabled": false}); err == nil {
		t.Fatal("stale revision accepted")
	}
	config["model"] = "external-model"
	external, _ := renderConfig(raw, "toml", []configEdit{{[]string{"model"}, configField{true, "external-model"}}})
	statuslinePut(t, path, external)
	view = statuslineCall(t, b, "getStatusline", M{"client": "codex"})
	restored := statuslineCall(t, b, "restoreStatusline", M{"client": "codex", "revision": view.Revision})
	raw, _ = statuslineRead(path)
	config, _ = parseConfig(raw, "toml")
	if config["model"] != "external-model" || !same(restored.Items, []string{"future-item", "model-name"}) || restored.UseColors || restored.HasBackup {
		t.Fatal("restore overwrote unrelated edits or lost original statusline")
	}
}
func TestStatuslineClaudePreviewApplyDisableRestore(t *testing.T) {
	b := statuslineTestBackend(t)
	path := b.Syncer.Paths["claude"]
	raw := []byte("{\n // preserve comment\n \"env\":{\"NO_PROXY\":\"127.0.0.1\",\"no_proxy\":\"localhost\"},\"model\":\"fixture\",\"statusLine\":{\"type\":\"command\",\"command\":\"npx -y ccstatusline-zh@latest\",\"refreshInterval\":10},\"mcpServers\":{\"demo\":{\"command\":\"demo\"}}\n}")
	statuslinePut(t, path, raw)
	widgets := M{"version": 4, "lines": [][]M{{{"id": "model", "type": "model", "color": "cyan", "futureField": "retain"}, {"id": "custom", "type": "custom-command", "commandPath": "THIS_COMMAND_MUST_NEVER_RUN", "timeout": 1}}}, "futureSetting": "preserve"}
	data, _ := json.Marshal(widgets)
	source := filepath.Join(b.home, ".config", "ccstatusline", "settings.json")
	statuslinePut(t, source, data)
	view := statuslineCall(t, b, "getStatusline", M{"client": "claude"})
	if len(view.Catalog) < 80 || len(view.Lines) != 1 || !strings.Contains(strings.Join(view.Lines, ""), "Claude") {
		t.Fatalf("pinned preview failed: %+v", view)
	}
	if !strings.Contains(string(statuslineJSON(t, view.Settings)), "futureField") {
		t.Fatal("unknown widget data lost")
	}
	updated := statuslineCall(t, b, "saveStatusline", M{"client": "claude", "revision": view.Revision, "enabled": true, "settings": view.Settings})
	if !updated.Managed || !updated.HasBackup || !updated.Enabled {
		t.Fatal("saved layout not detected")
	}
	saved, _ := statuslineRead(path)
	config, _ := parseConfig(saved, "json")
	original, _ := parseConfig(raw, "json")
	for _, key := range []string{"env", "model", "mcpServers"} {
		if !same(config[key], original[key]) {
			t.Fatalf("unrelated %s changed", key)
		}
	}
	if !strings.Contains(string(saved), "preserve comment") || object(config["statusLine"])["refreshInterval"] != float64(10) {
		t.Fatal("comments/statusLine options lost")
	}
	untouched, _ := statuslineRead(source)
	if !same(string(untouched), string(data)) {
		t.Fatal("original ccstatusline settings changed")
	}
	backup, _ := statuslineRead(b.statuslineBackupPath("claude"))
	if strings.Contains(string(backup), "npx") {
		t.Fatal("backup not encrypted")
	}
	// The resulting shell command works in paths with spaces, non-ASCII and apostrophes.
	shell := findExecutable("bash", pathDirs(currentEnvironment()))
	if runtime.GOOS == "windows" {
		git := findExecutable("git", pathDirs(currentEnvironment()))
		shell = filepath.Join(filepath.Dir(filepath.Dir(git)), "bin", "bash.exe")
		if !regular(shell) {
			shell = ""
		}
	}
	if shell != "" {
		ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
		defer cancel()
		cmd := executableCommand(ctx, shell, "-c", b.statuslineCommand())
		hideCommand(cmd)
		cmd.Stdin = strings.NewReader(`{"model":{"display_name":"Fixture Model"},"context_window":{"context_window_size":200000},"cost":{"total_cost_usd":0.1}}`)
		if output, err := cmd.CombinedOutput(); err != nil || !strings.Contains(strings.ReplaceAll(string(output), "\u00a0", " "), "Fixture Model") {
			t.Fatalf("native Claude renderer failed: %v %s", err, output)
		}
	}
	disabled := statuslineCall(t, b, "saveStatusline", M{"client": "claude", "revision": updated.Revision, "enabled": false, "settings": updated.Settings})
	if disabled.Enabled || !disabled.Managed || !same(disabled.Settings["lines"], updated.Settings["lines"]) {
		t.Fatal("disabled layout not retained")
	}
	restored := statuslineCall(t, b, "restoreStatusline", M{"client": "claude", "revision": disabled.Revision})
	saved, _ = statuslineRead(path)
	config, _ = parseConfig(saved, "json")
	if restored.Managed || restored.HasBackup || !same(config["statusLine"], original["statusLine"]) {
		t.Fatal("original statusline not restored")
	}
}
func statuslineJSON(t *testing.T, value any) []byte {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return data
}
func TestStatuslineInvalidAndAbsentConfigs(t *testing.T) {
	b := statuslineTestBackend(t)
	for _, client := range []string{"claude", "codex"} {
		view := statuslineCall(t, b, "getStatusline", M{"client": client})
		if view.Revision == "" {
			t.Fatal("missing initial revision")
		}
		if _, err := os.Stat(b.Syncer.Paths[client]); !os.IsNotExist(err) {
			t.Fatal("read created native config")
		}
		statuslinePut(t, b.Syncer.Paths[client], []byte("invalid config {"))
		if _, err := b.Invoke(t.Context(), "getStatusline", M{"client": client}); err == nil {
			t.Fatal("invalid config accepted")
		}
	}
	if _, err := b.Invoke(t.Context(), "previewStatusline", M{"client": "claude", "settings": M{"lines": []any{}}}); err == nil {
		t.Fatal("empty lines accepted")
	}
	if _, err := b.Invoke(t.Context(), "getStatusline", M{"client": "../../outside"}); err == nil {
		t.Fatal("invalid client accepted")
	}
}
func TestStatuslinePreviewDoesNotExecuteCommands(t *testing.T) {
	b := statuslineTestBackend(t)
	marker := filepath.Join(t.TempDir(), "EXECUTED")
	// Running this command would create a marker; preview must use the upstream sample path.
	settings := M{"version": 4, "lines": [][]M{{{"id": "command", "type": "custom-command", "commandPath": "node -e \"require('fs').writeFileSync(" + string(statuslineJSON(t, filepath.ToSlash(marker))) + ",'bad')\""}}}}
	view := statuslineCall(t, b, "previewStatusline", M{"client": "claude", "settings": settings, "width": 80})
	if len(view.Lines) != 1 {
		t.Fatal("preview missing")
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("preview executed command")
	}
}

func TestStatuslineAllWidgetsAndExternalLayoutConflict(t *testing.T) {
	b := statuslineTestBackend(t)
	view := statuslineCall(t, b, "getStatusline", M{"client": "claude"})
	rows := [][]M{{}}
	for i, item := range view.Catalog {
		if len(rows[len(rows)-1]) == 12 {
			rows = append(rows, []M{})
		}
		rows[len(rows)-1] = append(rows[len(rows)-1], M{"id": fmt.Sprint(i), "type": item["type"], "color": item["color"]})
	}
	preview := statuslineCall(t, b, "previewStatusline", M{"client": "claude", "settings": M{"version": 4, "lines": rows, "powerline": M{"enabled": true, "theme": "nord", "continueThemeAcrossLines": true}}})
	if len(preview.Lines) != len(rows) {
		t.Fatal("catalog preview incomplete")
	}
	statuslinePut(t, view.Source, []byte(`{"version":4,"lines":[[{"id":"a","type":"model"}]]}`))
	if _, err := b.Invoke(t.Context(), "saveStatusline", M{"client": "claude", "revision": view.Revision, "enabled": true, "settings": view.Settings}); err == nil {
		t.Fatal("external layout modification was overwritten")
	}
	if _, err := os.Stat(b.Syncer.Paths["claude"]); !os.IsNotExist(err) {
		t.Fatal("conflict wrote native config")
	}
}
func TestStatuslineCodexRestoreAbsentFieldsAndPathOverrides(t *testing.T) {
	root := t.TempDir()
	paths := ResolveClientPaths(filepath.Join(root, "home"), func(key string) string {
		if key == "CODEX_HOME" {
			return filepath.Join(root, "codex-override")
		}
		if key == "CLAUDE_CONFIG_DIR" {
			return filepath.Join(root, "claude-override")
		}
		return ""
	})
	b := statuslineTestBackend(t)
	b.Syncer.Paths = paths
	view := statuslineCall(t, b, "getStatusline", M{"client": "codex"})
	updated := statuslineCall(t, b, "saveStatusline", M{"client": "codex", "revision": view.Revision, "enabled": false, "items": []string{}})
	if updated.Enabled || len(updated.Items) != 0 || updated.Path != paths["codex"] {
		t.Fatal("empty native statusline not disabled")
	}
	statuslineCall(t, b, "restoreStatusline", M{"client": "codex", "revision": updated.Revision})
	raw, _ := statuslineRead(paths["codex"])
	config, _ := parseConfig(raw, "toml")
	for _, keys := range statuslineKeys("codex") {
		if getField(config, keys).Exists {
			t.Fatal("restore did not remove previously absent field")
		}
	}
}
