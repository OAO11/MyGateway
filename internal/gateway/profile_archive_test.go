package gateway

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"filippo.io/age"
)

func TestProfileArchiveRoundTripAndFailuresKeepOriginal(t *testing.T) {
	b := syncStatusBackend(t)
	ctx := t.Context()
	if e := b.Gateway.Stop(); e != nil {
		t.Fatal(e)
	}
	pw := "fixture archive password"
	dir := t.TempDir()
	good := filepath.Join(dir, "good.mgb")
	const sample = "fixture-archive-secret"
	cipher, e := b.Store.Encrypt(sample)
	if e != nil {
		t.Fatal(e)
	}
	if e = b.Store.Update(func(s *State) error { s.Providers[0].Secret = cipher; s.LaunchAtLogin = true; return nil }); e != nil {
		t.Fatal(e)
	}
	if e = b.Usage.Record(M{"id": "record", "client": "codex", "startedAt": time.Now().UnixMilli(), "totalTokens": 42, "usageState": "complete"}); e != nil {
		t.Fatal(e)
	}
	item := Script{ID: "s_0123456789abcdef", Name: "fixture", Code: "module.exports={}", Enabled: true, ProviderIDs: []string{"p_123456789abc"}}
	item.ManagedFile = managedScriptName(item)
	if _, e = b.Registry.Save(item, scriptFingerprint(item)); e != nil {
		t.Fatal(e)
	}
	baseline := filepath.Join(b.Store.Dir, "backups", "codex.json")
	if e = os.MkdirAll(filepath.Dir(baseline), 0700); e != nil {
		t.Fatal(e)
	}
	if e = os.WriteFile(baseline, []byte("fixture-baseline"), 0600); e != nil {
		t.Fatal(e)
	}
	if e = b.writeArchive(ctx, good, pw); e != nil {
		t.Fatal(e)
	}
	raw, e := os.ReadFile(good)
	if e != nil || !bytes.HasPrefix(raw, []byte("age-encryption.org/v1")) || bytes.Contains(raw, []byte(sample)) {
		t.Fatal("not an age archive", e)
	}
	if e = b.restoreArchive(ctx, good, pw); e != nil {
		t.Fatal(e)
	}
	target, e := ResolveActiveDataDir(b.Store.Dir)
	if e != nil || samePath(target, b.Store.Dir) {
		t.Fatal("no independent profile", e)
	}
	if _, e = os.Stat(filepath.Join(target, "backups", "codex.json")); !os.IsNotExist(e) {
		t.Fatal("old client baseline active")
	}
	if !regular(filepath.Join(target, "source-backups", "codex.json")) {
		t.Fatal("source baseline not retained")
	}
	if !b.Store.Snapshot().LaunchAtLogin {
		t.Fatal("live profile changed")
	}
	restored, e := OpenBackend(ctx, BackendOptions{Home: b.home, DataDir: target, SkipDetection: true, SkipGateway: true})
	if e != nil {
		t.Fatal(e)
	}
	defer restored.Close()
	state := restored.Store.Snapshot()
	secret, e := restored.Store.Decrypt(state.Providers[0].Secret)
	if e != nil || secret != sample || state.LaunchAtLogin {
		t.Fatal("provider or machine-specific preference not restored correctly")
	}
	if len(restored.Registry.items) != 1 || restored.Registry.items[0].Enabled || restored.Registry.items[0].Approval != "" || restored.Scripts.Bound(state.Providers[0].ID) {
		t.Fatal("restored script has live trust")
	}
	stats, e := restored.Usage.Query(M{"range": "all"})
	if e != nil || integer(object(stats["summary"])["totalTokens"]) != 42 {
		t.Fatal("usage not restored", e)
	}
	pointer := filepath.Join(b.Store.Dir, "next-profile.json")
	original, e := os.ReadFile(pointer)
	if e != nil || !json.Valid(original) {
		t.Fatal(e)
	}
	truncated := filepath.Join(dir, "short.mgb")
	if e = os.WriteFile(truncated, raw[:len(raw)-9], 0600); e != nil {
		t.Fatal(e)
	}
	bad := filepath.Join(dir, "invalid.mgb")
	var buf bytes.Buffer
	rec, _ := age.NewScryptRecipient(pw)
	rec.SetWorkFactor(10)
	enc, e := age.Encrypt(&buf, rec)
	if e != nil {
		t.Fatal(e)
	}
	gz := gzip.NewWriter(enc)
	tarw := tar.NewWriter(gz)
	if e = tarw.WriteHeader(&tar.Header{Name: "../outside.txt", Typeflag: tar.TypeReg, Size: 0}); e != nil {
		t.Fatal(e)
	}
	if e = tarw.Close(); e != nil {
		t.Fatal(e)
	}
	if e = gz.Close(); e != nil {
		t.Fatal(e)
	}
	if e = enc.Close(); e != nil {
		t.Fatal(e)
	}
	if e = os.WriteFile(bad, buf.Bytes(), 0600); e != nil {
		t.Fatal(e)
	}
	for _, tc := range []struct{ file, password string }{{good, "wrong archive password"}, {truncated, pw}, {bad, pw}} {
		if e = b.restoreArchive(ctx, tc.file, tc.password); e == nil {
			t.Fatal("invalid archive activated")
		}
		after, e := os.ReadFile(pointer)
		if e != nil || !bytes.Equal(original, after) {
			t.Fatal("activation pointer changed on failure")
		}
		entries, e := os.ReadDir(filepath.Join(b.Store.Dir, "imports"))
		if e != nil || len(entries) != 1 {
			t.Fatal("failed import left files", e)
		}
	}
}
