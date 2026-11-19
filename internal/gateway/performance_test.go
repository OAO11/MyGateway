package gateway

import (
	"context"
	"fmt"
	"testing"
	"time"
)

func BenchmarkSessionStatus(b *testing.B) {
	manager := NewSessionManager(context.Background(), SessionPaths{})
	for i := 0; i < 10000; i++ {
		manager.data.Sessions = append(manager.data.Sessions, Session{Key: fmt.Sprint(i), ID: fmt.Sprint(i), Title: "Performance fixture", Directory: "D:/Projects/fixture", Client: "codex"})
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_ = manager.Status()
	}
}
func BenchmarkPublicSnapshot(b *testing.B) {
	store := &Store{state: State{Providers: []Provider{}, Clients: map[string]Client{}}}
	for i := 0; i < 3; i++ {
		p := Provider{ID: fmt.Sprint(i), Models: []Model{}}
		for j := 0; j < 13; j++ {
			m, _ := NormalizeModel(Model{ID: fmt.Sprint(j), Listed: true})
			p.Models = append(p.Models, m)
		}
		store.state.Providers = append(store.state.Providers, p)
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_ = store.Public()
	}
}

func TestPublicSnapshotIsDetachedAndRedactsCredentials(t *testing.T) {
	m, err := NormalizeModel(Model{ID: "test-model", Listed: true})
	if err != nil {
		t.Fatal(err)
	}
	store := &Store{state: State{Port: 17890, GatewayToken: "private-token", AppUpdates: UpdateSettings{TokenCipher: "private-update-token"}, Providers: []Provider{{ID: "one", Secret: "private-provider-key", Models: []Model{m}}}}}
	snapshot := store.Public()
	if _, ok := snapshot["gatewayToken"]; ok {
		t.Fatal("gateway credential exposed")
	}
	if _, ok := object(snapshot["appUpdates"])["tokenCipher"]; ok {
		t.Fatal("update credential exposed")
	}
	provider := object(snapshot["providers"].([]any)[0])
	if _, ok := provider["secret"]; ok {
		t.Fatal("provider credential exposed")
	}
	if provider["hasKey"] != true || object(snapshot["appUpdates"])["hasToken"] != true {
		t.Fatal("credential availability lost")
	}
	object(provider["models"].([]any)[0])["id"] = "changed"
	next := object(store.Public()["providers"].([]any)[0])
	if object(next["models"].([]any)[0])["id"] != "test-model" {
		t.Fatal("returned snapshot aliases the shared public cache")
	}
	if store.state.Providers[0].Models[0].ID != "test-model" || store.state.Providers[0].Secret != "private-provider-key" {
		t.Fatal("public snapshot mutated live configuration")
	}
}

func TestPublicCacheInvalidatedOnlyAfterSuccessfulSave(t *testing.T) {
	s, err := OpenStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	old := integer(s.Public()["port"])
	err = s.Update(func(state *State) error { state.Port++; return fmt.Errorf("cancel fixture") })
	if err == nil || integer(s.Public()["port"]) != old {
		t.Fatal("failed update changed public snapshot")
	}
	if err = s.Update(func(state *State) error { state.Port++; return nil }); err != nil {
		t.Fatal(err)
	}
	if integer(s.Public()["port"]) != old+1 {
		t.Fatal("public snapshot stayed stale after commit")
	}
}
func TestSessionStatusDoesNotExposeOrCopyCatalogue(t *testing.T) {
	manager := NewSessionManager(context.Background(), SessionPaths{})
	manager.data.Loading = true
	manager.data.ScannedAt = "fixture"
	manager.data.Error = "test-error"
	manager.data.Sessions = []Session{{ID: "private-session", Title: "private-title"}}
	status := manager.Status()
	if len(status) != 4 || status["loading"] != true || status["scannedAt"] != "fixture" || status["error"] != "test-error" {
		t.Fatalf("wrong status: %v", status)
	}
	status["loading"] = false
	if !manager.data.Loading {
		t.Fatal("status aliases session manager state")
	}
}
func TestTranscriptReadsDoNotWaitForMutationLock(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	backend := &Backend{ctx: ctx, Sessions: NewSessionManager(ctx, SessionPaths{})}
	backend.mutations.Lock()
	done := make(chan error, 1)
	go func() { _, err := backend.Invoke(ctx, "sessionTranscript", M{}); done <- err }()
	select {
	case err := <-done:
		backend.mutations.Unlock()
		if err == nil {
			t.Fatal("invalid session must still be rejected")
		}
	case <-time.After(time.Second):
		backend.mutations.Unlock()
		<-done
		t.Fatal("read blocked on unrelated mutation")
	}
}
