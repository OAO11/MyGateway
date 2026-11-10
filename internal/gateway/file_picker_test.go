package gateway

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// Exercise the native chooser through Invoke while scriptImport holds the
// mutation lock and waits for confirmation. The chooser must remain responsive.
func importPromptFixture(t *testing.T) (*Backend, M, <-chan PromptResult) {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	updates := make(chan M, 16)
	b := &Backend{ctx: ctx, home: t.TempDir(), Prompts: &Prompts{OnChange: func(view M) { updates <- view }}}
	result := make(chan PromptResult, 1)
	go func() {
		value, err := b.Invoke(ctx, "scriptImport", nil)
		result <- PromptResult{Value: value, Err: err}
	}()
	t.Cleanup(func() { cancel(); b.Prompts.Cancel(); b.calls.Wait() })
	var view M
	select {
	case view = <-updates:
	case <-time.After(3 * time.Second):
		t.Fatal("script import did not open")
	}
	b.Prompts.Answer(M{"id": view["id"], "presented": true})
	return b, view, result
}
func chooseImportFile(t *testing.T, b *Backend, view M) (M, error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	done := make(chan PromptResult, 1)
	go func() {
		v, e := b.Invoke(ctx, "chooseFile", M{"id": view["id"], "directory": b.home, "extensions": []string{"exe"}})
		done <- PromptResult{Value: v, Err: e}
	}()
	select {
	case r := <-done:
		return object(r.Value), r.Err
	case <-ctx.Done():
		t.Fatal("native file chooser blocked behind the pending import")
		return nil, ctx.Err()
	}
}
func TestScriptImportNativeFileSelection(t *testing.T) {
	for _, name := range []string{"strip-proxy.js", "helper.CJS"} {
		t.Run(name, func(t *testing.T) {
			b, view, result := importPromptFixture(t)
			path := filepath.Join(b.home, name)
			code := "\ufeffmodule.exports = { transformRequest() {} };"
			if err := os.WriteFile(path, []byte(code), 0600); err != nil {
				t.Fatal(err)
			}
			b.hooks.ChooseDirectory = func(string) (string, error) { t.Error("script import used the folder-only picker"); return "", nil }
			b.hooks.ChooseFile = func(directory string, extensions []string) (string, error) {
				if directory != b.home || !slices.Equal(extensions, []string{"js", "cjs"}) {
					t.Errorf("wrong chooser options: %s %v", directory, extensions)
				}
				return path, nil
			}
			selected, err := chooseImportFile(t, b, view)
			if err != nil || selected["cancelled"] != false || selected["path"] != path || selected["directory"] != b.home {
				t.Fatalf("file selection failed: %+v %v", selected, err)
			}
			select {
			case <-result:
				t.Fatal("selection imported without confirmation")
			default:
			}
			b.Prompts.Answer(M{"id": view["id"], "confirmed": true, "value": M{"path": selected["path"]}})
			select {
			case r := <-result:
				imported := object(r.Value)
				if r.Err != nil || imported["code"] != strings.TrimPrefix(code, "\ufeff") || imported["name"] != strings.TrimSuffix(name, filepath.Ext(name)) {
					t.Fatalf("wrong imported file: %v %v", imported, r.Err)
				}
			case <-time.After(3 * time.Second):
				t.Fatal("script import did not finish")
			}
			original, err := os.ReadFile(path)
			if err != nil || string(original) != code {
				t.Fatal("import modified the original file")
			}
		})
	}
}
func TestNativeFileChooserRejectsInvalidSelection(t *testing.T) {
	for _, mode := range []string{"directory", "wrong-extension", "missing", "wrong-prompt", "save-mode", "not-ready"} {
		t.Run(mode, func(t *testing.T) {
			b, view, _ := importPromptFixture(t)
			path := filepath.Join(b.home, "file.js")
			if mode == "wrong-extension" {
				path = filepath.Join(b.home, "file.txt")
			}
			if mode == "directory" {
				if err := os.Mkdir(path, 0700); err != nil {
					t.Fatal(err)
				}
			} else if mode != "missing" {
				if err := os.WriteFile(path, []byte("code"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			called := false
			b.hooks.ChooseFile = func(string, []string) (string, error) { called = true; return path, nil }
			switch mode {
			case "wrong-prompt":
				view["id"] = "unrelated"
			case "save-mode":
				b.Prompts.mu.Lock()
				object(b.Prompts.active.view["file"])["mode"] = "save"
				b.Prompts.mu.Unlock()
			case "not-ready":
				b.Prompts.mu.Lock()
				b.Prompts.active.view["phase"] = "validating"
				b.Prompts.mu.Unlock()
			}
			_, err := chooseImportFile(t, b, view)
			if err == nil {
				t.Fatal("invalid selection accepted")
			}
			if slices.Contains([]string{"wrong-prompt", "save-mode", "not-ready"}, mode) && called {
				t.Fatal("opened native dialog outside active file import")
			}
		})
	}
}
func TestNativeFileChooserCancelAndStaleResult(t *testing.T) {
	for _, mode := range []string{"cancel", "stale"} {
		t.Run(mode, func(t *testing.T) {
			b, view, _ := importPromptFixture(t)
			b.hooks.ChooseFile = func(string, []string) (string, error) {
				if mode == "stale" {
					b.Prompts.Cancel()
					return filepath.Join(b.home, "strip-proxy.js"), nil
				}
				return "", nil
			}
			value, err := chooseImportFile(t, b, view)
			if err != nil || value["cancelled"] != true {
				t.Fatalf("cancelled result lost: %v %v", value, err)
			}
			if _, exists := value["path"]; exists {
				t.Fatal("cancelled picker returned a file")
			}
		})
	}
}

func TestNativeFileSelectionStillValidatesSizeOnConfirmation(t *testing.T) {
	b, view, result := importPromptFixture(t)
	path := filepath.Join(b.home, "oversized.js")
	if err := os.WriteFile(path, make([]byte, (512<<10)+1), 0600); err != nil {
		t.Fatal(err)
	}
	b.hooks.ChooseFile = func(string, []string) (string, error) { return path, nil }
	selected, err := chooseImportFile(t, b, view)
	if err != nil {
		t.Fatal(err)
	}
	validation := make(chan M, 2)
	b.Prompts.OnChange = func(view M) {
		if view != nil && view["phase"] == "ready" {
			validation <- view
		}
	}
	b.Prompts.Answer(M{"id": view["id"], "confirmed": true, "value": M{"path": selected["path"]}})
	select {
	case failed := <-validation:
		if !strings.Contains(str(failed["error"]), "大小") {
			t.Fatalf("missing size validation: %v", failed)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("oversized script was not rejected")
	}
	select {
	case <-result:
		t.Fatal("oversized script imported")
	default:
	}
	// The same prompt remains usable after validation fails.
	if err := os.WriteFile(path, []byte("module.exports = {};"), 0600); err != nil {
		t.Fatal(err)
	}
	b.Prompts.Answer(M{"id": view["id"], "confirmed": true, "value": M{"path": path}})
	select {
	case imported := <-result:
		if imported.Err != nil || object(imported.Value)["code"] != "module.exports = {};" {
			t.Fatalf("retry failed: %v", imported)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("valid script could not be imported after retry")
	}
}
