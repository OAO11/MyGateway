package gateway

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestConfigRecoveryPreflightsAllFilesAndRecoversIdempotently(t *testing.T) {
	for _, mode := range []string{"partial", "external-edit", "fully-written", "restore-committed", "legacy-partial"} {
		t.Run(mode, func(t *testing.T) {
			b := syncStatusBackend(t)
			s := b.Syncer
			serialize := func(v any) []byte {
				raw, err := json.Marshal(v)
				if err != nil {
					t.Fatal(err)
				}
				return raw
			}
			write := func(path string, raw []byte) {
				if err := AtomicWrite(path, raw); err != nil {
					t.Fatal(err)
				}
			}
			j := configJournal{Version: 3, Client: "codex", Time: Now()}
			before := j
			keys := configFileKeys("codex")
			for i, k := range keys {
				orig, err := s.encode([]byte("before"))
				if err != nil {
					t.Fatal(err)
				}
				applied, err := s.encode([]byte("after"))
				if err != nil {
					t.Fatal(err)
				}
				f := backupFile{Key: k, Path: s.Paths[k], Original: orig, Applied: applied}
				j.Files = append(j.Files, f)
				before.Files = append(before.Files, backupFile{Key: k, Path: f.Path, Original: orig})
				content := "before"
				if i == 0 || mode == "fully-written" || mode == "restore-committed" {
					content = "after"
				}
				if i == 1 && mode == "external-edit" {
					content = "user edit"
				}
				write(f.Path, []byte(content))
			}
			raw := serialize(j)
			receipt := pendingConfig{Version: 4, Prior: "absent", Before: serialize(before), Journal: raw}
			if mode == "restore-committed" {
				receipt.Restoring = true
				receipt.Prior = digest([]byte("prior durable journal"))
			}
			path := s.journalPath("codex") + ".pending"
			if mode == "legacy-partial" {
				write(filepath.Join(s.Dir, "safety", "codex-"+ID("")+".json"), serialize(before))
				write(path, raw)
			} else {
				write(path, serialize(receipt))
			}
			backups, err := s.List()
			if err != nil || len(backups) != 1 || backups[0]["pending"] != true {
				t.Fatal("interrupted transaction not visible in passive status", err)
			}
			if _, err = os.Stat(path); err != nil {
				t.Fatal("listing backups changed the pending transaction", err)
			}
			got, _, err := s.readJournal("codex")
			if mode == "external-edit" {
				if err == nil {
					t.Fatal("accepted external edit")
				}
				first, _ := os.ReadFile(s.Paths[keys[0]])
				second, _ := os.ReadFile(s.Paths[keys[1]])
				if string(first) != "after" || string(second) != "user edit" {
					t.Fatal("overwrote a file before checking all paths")
				}
				if _, err = os.Stat(path); err != nil {
					t.Fatal("lost pending receipt", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if (got != nil) != (mode == "fully-written") {
				t.Fatal("durable journal and operation disagree")
			}
			want := "before"
			if mode == "fully-written" || mode == "restore-committed" {
				want = "after"
			}
			for _, k := range keys {
				raw, err := os.ReadFile(s.Paths[k])
				if err != nil || string(raw) != want {
					t.Fatal("unexpected recovered contents", err)
				}
			}
			if _, err = os.Stat(path); !os.IsNotExist(err) {
				t.Fatal("pending not finalized", err)
			}
			if _, _, err = s.readJournal("codex"); err != nil {
				t.Fatal(err)
			}
		})
	}
}
