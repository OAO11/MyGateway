package gateway

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

// Opt-in acceptance against the installed, unmodified official Codex binary.
// Uses a temporary CODEX_HOME and localhost catalog; never runs inference.
func TestInstalledCodexRefreshesLiveCatalog(t *testing.T) {
	binary := os.Getenv("MY_GATEWAY_CODEX_TEST_BINARY")
	if binary == "" {
		t.Skip("set MY_GATEWAY_CODEX_TEST_BINARY for installed Codex acceptance")
	}
	b := syncStatusBackend(t)
	payload := syncStatusPayload("codex")
	payload["mode"] = "aggregate"
	if _, err := b.Invoke(t.Context(), "setClient", payload); err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(t.Context(), binary, "app-server")
	hideCommand(cmd)
	for _, v := range os.Environ() {
		if !strings.HasPrefix(strings.ToUpper(v), "CODEX_HOME=") {
			cmd.Env = append(cmd.Env, v)
		}
	}
	cmd.Env = append(cmd.Env, "CODEX_HOME="+b.home+"/.codex")
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	output, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	stderr, err := os.CreateTemp(t.TempDir(), "codex-stderr-")
	if err != nil {
		t.Fatal(err)
	}
	defer stderr.Close()
	cmd.Stderr = stderr
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if cmd.Cancel != nil {
			_ = cmd.Cancel()
		} else {
			_ = cmd.Process.Kill()
		}
		_ = input.Close()
		_ = cmd.Wait()
	}()
	lines := make(chan M, 20)
	go func() {
		defer close(lines)
		scanner := bufio.NewScanner(output)
		scanner.Buffer(make([]byte, 4096), 4<<20)
		for scanner.Scan() {
			var v M
			if json.Unmarshal(scanner.Bytes(), &v) == nil {
				lines <- v
			}
		}
	}()
	rpc := func(id int, method string, params M) M {
		t.Helper()
		raw, _ := json.Marshal(M{"id": id, "method": method, "params": params})
		if _, e := fmt.Fprintln(input, string(raw)); e != nil {
			t.Fatal(e)
		}
		timer := time.NewTimer(25 * time.Second)
		defer timer.Stop()
		for {
			select {
			case v, ok := <-lines:
				if !ok {
					t.Fatal("Codex exited")
				}
				if integer(v["id"]) == id {
					if v["error"] != nil {
						t.Fatalf("%s: %v", method, v["error"])
					}
					return object(v["result"])
				}
			case <-timer.C:
				t.Fatal("Codex response timeout")
				return nil
			}
		}
	}
	rpc(1, "initialize", M{"clientInfo": M{"name": "my_gateway_acceptance", "version": "1.0.0"}, "capabilities": M{"experimentalApi": true}})
	fmt.Fprintln(input, `{"method":"initialized","params":{}}`)
	first := rpc(2, "model/list", M{"includeHidden": true})
	raw, _ := json.Marshal(first)
	if !strings.Contains(string(raw), "fixture-model") {
		t.Fatalf("custom catalog not loaded: %.1200s", raw)
	}
	if err := b.Store.Update(func(s *State) error {
		s.Providers[0].Models[0].DisplayName = "Live refreshed name"
		added := s.Providers[0]
		added.ID = "p_abcdef123456"
		added.Name = "Second provider"
		added.Models = append([]Model(nil), added.Models...)
		added.Models[0].ID = "added-model"
		added.Models[0].RequestModel = "added-model"
		s.Providers = append(s.Providers, added)
		client := s.Clients["codex"]
		client.ProviderIDs = append(client.ProviderIDs, added.ID)
		client.ModelIDs = append(client.ModelIDs, added.ID+"/added-model")
		s.Clients["codex"] = client
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := b.syncClient(t.Context(), "codex", false); err != nil {
		t.Fatal(err)
	}
	second := rpc(3, "model/list", M{"includeHidden": true})
	raw, _ = json.Marshal(second)
	if !strings.Contains(string(raw), "Live refreshed name") || !strings.Contains(string(raw), "p_abcdef123456/added-model") {
		t.Fatalf("running Codex retained stale catalog: %.1200s", raw)
	}
	if err := b.Store.Update(func(s *State) error { s.Providers = s.Providers[:1]; return nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := b.syncClient(t.Context(), "codex", false); err != nil {
		t.Fatal(err)
	}
	third := rpc(4, "model/list", M{"includeHidden": true})
	raw, _ = json.Marshal(third)
	if strings.Contains(string(raw), "p_abcdef123456/added-model") {
		t.Fatal("removed provider remained in running Codex catalog")
	}
	t.Log("running official Codex refreshed renamed models and added/removed provider models without restarting")
}
