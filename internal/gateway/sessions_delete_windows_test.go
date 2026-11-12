//go:build windows

package gateway

import (
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/windows"
)

func deletionFixture(t *testing.T, client string) (SessionPaths, Session, string) {
	t.Helper()
	manager, session, file := transcriptFixture(t, client, []M{{"type": "user", "message": M{"role": "user", "content": "hello"}}})
	session.Key = client + ":" + session.ID + ":" + session.DirectoryKey
	return manager.Paths, session, file
}
func deletionWrite(t *testing.T, path, text string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
}
func deletionRun(t *testing.T, paths SessionPaths, plan *SessionDeletePlan) M {
	t.Helper()
	result, err := ExecuteSessionDeletion(t.Context(), paths, plan, nil)
	if err != nil {
		t.Fatal(err)
	}
	if result["partial"] != false || result["deleted"] != 1 {
		t.Fatalf("deletion failed: %v", result)
	}
	return result
}
func deletionPlan(t *testing.T, paths SessionPaths, session Session) *SessionDeletePlan {
	t.Helper()
	plan, err := PlanSessionDeletion(t.Context(), paths, []Session{session})
	if err != nil {
		t.Fatal(err)
	}
	return plan
}
func TestSessionDeletionAcceptsExtendedWindowsRolloutPaths(t *testing.T) {
	paths, session, file := deletionFixture(t, "codex")
	db, err := sql.Open("sqlite", filepath.Join(paths["codex"], "state_5.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec("CREATE TABLE threads(id TEXT PRIMARY KEY,cwd TEXT,title TEXT,updated_at INTEGER,rollout_path TEXT)"); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("INSERT INTO threads VALUES(?,?,?,1,?)", session.ID, session.Directory, "fixture", `\\?\`+file); err != nil {
		t.Fatal(err)
	}
	deletionRun(t, paths, deletionPlan(t, paths, session))
	var count int
	if err = db.QueryRow("SELECT COUNT(*) FROM threads").Scan(&count); err != nil || count != 0 {
		t.Fatalf("database session remains: %d %v", count, err)
	}
	if _, err = os.Stat(file); !os.IsNotExist(err) {
		t.Fatal("transcript remains")
	}
}
func TestSessionDeletionIgnoresLiveWriterLock(t *testing.T) {
	paths, session, _ := deletionFixture(t, "codex")
	path := filepath.Join(paths["codex"], "thread-writer-locks", session.ID+".lock")
	deletionWrite(t, path, "writer")
	p, _ := windows.UTF16PtrFromString(path)
	handle, err := windows.CreateFile(p, windows.GENERIC_READ|windows.GENERIC_WRITE, 0, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(handle)
	deletionRun(t, paths, deletionPlan(t, paths, session))
	if _, err := os.Stat(path); err != nil {
		t.Fatal("live lock file must be retained", err)
	}
}
func TestSessionDeletionRefreshesSharedIndexAfterConfirmation(t *testing.T) {
	for _, client := range []string{"codex", "claude"} {
		t.Run(client, func(t *testing.T) {
			paths, session, file := deletionFixture(t, client)
			history := filepath.Join(paths[client], "history.jsonl")
			target := `{"session_id":"` + session.ID + `","text":"remove"}` + "\n"
			deletionWrite(t, history, target)
			plan := deletionPlan(t, paths, session)
			other := `{"session_id":"87654321-1234-1234-1234-123456789012","text":"new entry"}` + "\n"
			deletionWrite(t, history, target+other)
			f, err := os.OpenFile(file, os.O_APPEND|os.O_WRONLY, 0)
			if err != nil {
				t.Fatal(err)
			}
			f.WriteString("{\"type\":\"event_msg\",\"payload\":{\"type\":\"user_message\",\"message\":\"later\"}}\n")
			f.Close()
			deletionRun(t, paths, plan)
			remaining, err := os.ReadFile(history)
			if err != nil || string(remaining) != other {
				t.Fatalf("unrelated entry lost: %q %v", remaining, err)
			}
		})
	}
}
func TestSessionDeletionReportsLockedIndexWithoutBlockingTranscript(t *testing.T) {
	paths, session, file := deletionFixture(t, "codex")
	history := filepath.Join(paths["codex"], "history.jsonl")
	deletionWrite(t, history, `{"session_id":"`+session.ID+`"}`+"\n")
	handle, err := os.Open(history)
	if err != nil {
		t.Fatal(err)
	}
	defer handle.Close()
	result := deletionRun(t, paths, deletionPlan(t, paths, session))
	if len(stringsOf(result["warnings"])) == 0 {
		t.Fatal("locked index cleanup was not reported")
	}
	if _, err = os.Stat(file); !os.IsNotExist(err) {
		t.Fatal("transcript remains")
	}
}
func TestSessionDeletionAllowsDeleteSharedTranscript(t *testing.T) {
	paths, session, file := deletionFixture(t, "codex")
	p, _ := windows.UTF16PtrFromString(file)
	handle, err := windows.CreateFile(p, windows.GENERIC_READ|windows.GENERIC_WRITE, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(handle)
	deletionRun(t, paths, deletionPlan(t, paths, session))
}
func TestSessionDeletionRejectsExpandedScope(t *testing.T) {
	paths, session, file := deletionFixture(t, "codex")
	plan := deletionPlan(t, paths, session)
	child := "87654321-1234-1234-1234-123456789012"
	meta, _ := json.Marshal(M{"type": "session_meta", "payload": M{"id": child, "cwd": session.Directory, "source": M{"subagent": M{"thread_spawn": M{"parent_thread_id": session.ID}}}}})
	deletionWrite(t, filepath.Join(filepath.Dir(file), "rollout-"+child+".jsonl"), string(meta)+"\n")
	if _, err := ExecuteSessionDeletion(t.Context(), paths, plan, nil); err == nil {
		t.Fatal("new child deleted without confirmation")
	}
	if _, err := os.Stat(file); err != nil {
		t.Fatal("original session changed")
	}
}
func TestSessionDeletionRejectsOutsideAndLinkedTargets(t *testing.T) {
	paths, _, _ := deletionFixture(t, "codex")
	outside := filepath.Join(t.TempDir(), "outside.jsonl")
	deletionWrite(t, outside, "keep")
	if _, err := checkedSessionPath(paths["codex"], `\\?\`+outside); err == nil {
		t.Fatal("outside path accepted")
	}
	linked := filepath.Join(paths["codex"], "linked.jsonl")
	if err := os.Link(outside, linked); err != nil {
		t.Fatal(err)
	}
	if file, err := lockMutableFile(linked); err == nil {
		file.Close()
		t.Fatal("hard link accepted")
	}
}

func TestSessionDeletionReportsBusyLogDatabase(t *testing.T) {
	paths, session, file := deletionFixture(t, "codex")
	db, err := sql.Open("sqlite", filepath.Join(paths["codex"], "logs_1.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec("CREATE TABLE logs(thread_id TEXT, message TEXT); INSERT INTO logs VALUES('" + session.ID + "','keep while busy')"); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("BEGIN IMMEDIATE"); err != nil {
		t.Fatal(err)
	}
	defer db.Exec("ROLLBACK")
	result := deletionRun(t, paths, deletionPlan(t, paths, session))
	if len(stringsOf(result["warnings"])) == 0 {
		t.Fatal("busy log database not reported")
	}
	if _, err = os.Stat(file); !os.IsNotExist(err) {
		t.Fatal("transcript remains")
	}
}
func TestSessionDeletionRejectsUnshareableTranscriptBeforeDatabaseChanges(t *testing.T) {
	paths, session, file := deletionFixture(t, "codex")
	db, err := sql.Open("sqlite", filepath.Join(paths["codex"], "state_5.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec("CREATE TABLE threads(id TEXT PRIMARY KEY,cwd TEXT,title TEXT,updated_at INTEGER,rollout_path TEXT)"); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("INSERT INTO threads VALUES(?,?,?,1,?)", session.ID, session.Directory, "fixture", file); err != nil {
		t.Fatal(err)
	}
	handle, err := os.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer handle.Close()
	if _, err = ExecuteSessionDeletion(t.Context(), paths, deletionPlan(t, paths, session), nil); err == nil {
		t.Fatal("unshareable transcript accepted")
	}
	if _, err = os.Stat(file); err != nil {
		t.Fatal("transcript changed")
	}
	var count int
	if err = db.QueryRow("SELECT COUNT(*) FROM threads").Scan(&count); err != nil || count != 1 {
		t.Fatalf("database changed before transcript validation: %d %v", count, err)
	}
}

func TestSessionDeletionOpenCodeKeepsUnrelatedSessions(t *testing.T) {
	root := t.TempDir()
	paths := SessionPaths{"opencode": root}
	db, err := sql.Open("sqlite", filepath.Join(root, "opencode.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, query := range []string{
		"CREATE TABLE session(id TEXT PRIMARY KEY,directory TEXT,title TEXT,time_updated INTEGER,parent_id TEXT)",
		"CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT REFERENCES session(id))",
		"CREATE TABLE part(id TEXT PRIMARY KEY,session_id TEXT REFERENCES session(id),message_id TEXT REFERENCES message(id))",
	} {
		if _, err = db.Exec(query); err != nil {
			t.Fatal(err)
		}
	}
	directory := filepath.Join(root, "project")
	for _, id := range []string{"ses_selected", "ses_child", "ses_unrelated"} {
		var parent any
		if id == "ses_child" {
			parent = "ses_selected"
		}
		if _, err = db.Exec("INSERT INTO session VALUES(?,?,?,1,?)", id, directory, id, parent); err != nil {
			t.Fatal(err)
		}
		if _, err = db.Exec("INSERT INTO message VALUES(?,?)", "msg_"+id, id); err != nil {
			t.Fatal(err)
		}
		if _, err = db.Exec("INSERT INTO part VALUES(?,?,?)", "part_"+id, id, "msg_"+id); err != nil {
			t.Fatal(err)
		}
	}
	session := Session{Client: "opencode", ID: "ses_selected", Directory: directory, DirectoryKey: directoryKey(directory), Key: "opencode:ses_selected:" + directoryKey(directory)}
	plan := deletionPlan(t, paths, session)
	if integer(plan.Groups[0]["related"]) != 1 {
		t.Fatal("missing child in confirmation")
	}
	result := deletionRun(t, paths, plan)
	if removed := result["removed"].([]SessionRemoval); len(removed) != 2 {
		t.Fatalf("missing related removal: %v", result)
	}
	for _, table := range []string{"session", "message", "part"} {
		var count int
		if err = db.QueryRow("SELECT COUNT(*) FROM " + sqlQuote(table)).Scan(&count); err != nil || count != 1 {
			t.Fatalf("%s: count=%d error=%v", table, count, err)
		}
	}
	var id string
	if err = db.QueryRow("SELECT id FROM session").Scan(&id); err != nil || id != "ses_unrelated" {
		t.Fatal("unrelated session was changed", id, err)
	}
}

func TestSessionManagerDeletionPrunesCacheBeforeRescan(t *testing.T) {
	paths, session, _ := deletionFixture(t, "claude")
	manager := NewSessionManager(t.Context(), paths)
	manager.data = SessionScan{Sessions: []Session{session}, Groups: []M{{"key": session.DirectoryKey, "count": 1}}}
	var beforeScan *SessionScan
	manager.OnChange = func() {
		snapshot := manager.Snapshot()
		if snapshot.Loading {
			beforeScan = &snapshot
		}
	}
	result, err := manager.Delete(t.Context(), deletionPlan(t, paths, session), nil)
	manager.Wait()
	if err != nil {
		t.Fatal(err)
	}
	if result["deleted"] != 1 {
		t.Fatal(result)
	}
	if beforeScan == nil || len(beforeScan.Sessions) != 0 || len(beforeScan.Groups) != 0 || beforeScan.Deleting {
		t.Fatalf("deleted rows remained while the rescan started: %+v", beforeScan)
	}
}
