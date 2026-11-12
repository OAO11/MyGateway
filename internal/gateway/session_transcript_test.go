package gateway

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

const transcriptTestID = "12345678-1234-1234-1234-123456789012"

func transcriptFixture(t *testing.T, client string, rows []M) (*SessionManager, Session, string) {
	t.Helper()
	root := clientFixtureRoot(t, t.TempDir())
	directory := filepath.Join(root, "project")
	session := Session{ID: transcriptTestID, Client: client, Directory: directory, DirectoryKey: directoryKey(directory), Key: client + ":" + transcriptTestID, Title: "test transcript", Resumable: true}
	var file string
	if client == "codex" {
		file = filepath.Join(root, "sessions", "2026", "rollout-"+session.ID+".jsonl")
		rows = append([]M{{"type": "session_meta", "payload": M{"id": session.ID, "cwd": directory}}}, rows...)
	} else {
		file = filepath.Join(root, "projects", "project", session.ID+".jsonl")
		for _, row := range rows {
			row["sessionId"] = session.ID
			row["cwd"] = directory
		}
	}
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		t.Fatal(err)
	}
	var text strings.Builder
	for _, row := range rows {
		raw, _ := json.Marshal(row)
		text.Write(raw)
		text.WriteByte('\n')
	}
	if err := os.WriteFile(file, []byte(text.String()), 0600); err != nil {
		t.Fatal(err)
	}
	manager := NewSessionManager(t.Context(), SessionPaths{client: root})
	manager.data.Sessions = []Session{session}
	return manager, session, file
}
func transcriptInput(session Session, cursor string) M {
	return M{"key": session.Key, "directoryKey": session.DirectoryKey, "cursor": cursor}
}
func codexResponse(payload M) M {
	return M{"type": "response_item", "timestamp": "2026-11-10T03:00:00Z", "payload": payload}
}
func TestSessionTranscriptCodexPaginationIdentityAndReadOnly(t *testing.T) {
	rows := []M{codexResponse(M{"type": "message", "role": "developer", "content": []any{M{"type": "input_text", "text": "do not show instructions"}}}), {"type": "event_msg", "payload": M{"type": "user_message", "message": "duplicate"}}}
	for i := 0; i < 125; i++ {
		rows = append(rows, codexResponse(M{"type": "message", "role": "user", "content": []any{M{"type": "input_text", "text": fmt.Sprintf("question %d", i)}}}))
	}
	rows = append(rows, codexResponse(M{"type": "function_call", "name": "exec", "call_id": "call1", "arguments": "{\"cmd\":\"go test ./...\"}"}), codexResponse(M{"type": "function_call_output", "call_id": "call1", "output": "Process exited with code 1\nfailed"}))
	manager, session, file := transcriptFixture(t, "codex", rows)
	before, _ := os.ReadFile(file)
	first, err := manager.Transcript(t.Context(), transcriptInput(session, ""))
	if err != nil {
		t.Fatal(err)
	}
	if len(first.Entries) != 120 || !first.HasMore || first.Entries[0].Text != "question 0" {
		t.Fatalf("first page: %d %+v", len(first.Entries), first)
	}
	next, err := manager.Transcript(t.Context(), transcriptInput(session, first.NextCursor))
	if err != nil {
		t.Fatal(err)
	}
	if len(next.Entries) != 7 || next.HasMore || next.Entries[6].Status != "error" || next.Entries[5].CallID != "call1" {
		t.Fatalf("next page: %+v", next)
	}
	for _, cursor := range []string{"-1", "abc", "1", "999999999999999"} {
		if _, err := manager.Transcript(t.Context(), transcriptInput(session, cursor)); err == nil {
			t.Fatalf("accepted cursor %q", cursor)
		}
	}
	input := transcriptInput(session, "")
	input["directoryKey"] = "wrong"
	if _, err := manager.Transcript(t.Context(), input); err == nil {
		t.Fatal("accepted wrong group")
	}
	input = transcriptInput(session, "")
	input["key"] = "other"
	if _, err := manager.Transcript(t.Context(), input); err == nil {
		t.Fatal("accepted unknown key")
	}
	after, _ := os.ReadFile(file)
	if string(after) != string(before) {
		t.Fatal("viewing changed transcript")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := manager.Transcript(ctx, transcriptInput(session, "")); err == nil {
		t.Fatal("ignored cancellation")
	}
}
func TestSessionTranscriptClaudeMixedBlocks(t *testing.T) {
	manager, session, _ := transcriptFixture(t, "claude", []M{
		{"type": "user", "message": M{"role": "user", "content": "hello"}},
		{"type": "assistant", "message": M{"role": "assistant", "content": []any{M{"type": "thinking", "thinking": "not displayed"}, M{"type": "text", "text": "checking"}, M{"type": "tool_use", "id": "call2", "name": "Bash", "input": M{"command": "test"}}}}},
		{"type": "user", "message": M{"role": "user", "content": []any{M{"type": "tool_result", "tool_use_id": "call2", "is_error": true, "content": []any{M{"type": "text", "text": "command failed"}}}}}},
	})
	got, err := manager.Transcript(t.Context(), transcriptInput(session, ""))
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Entries) != 4 || got.Entries[2].Name != "Bash" || got.Entries[3].Output != "command failed" || got.Entries[3].Status != "error" {
		t.Fatalf("entries: %+v", got.Entries)
	}
}
func TestSessionTranscriptMalformedLargeAndUnfinished(t *testing.T) {
	manager, session, file := transcriptFixture(t, "codex", nil)
	f, err := os.OpenFile(file, os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	fmt.Fprintln(f, "not-json")
	fmt.Fprintln(f, strings.Repeat("x", transcriptLineLimit+1))
	fmt.Fprint(f, `{"unfinished":`)
	f.Close()
	got, err := manager.Transcript(t.Context(), transcriptInput(session, ""))
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Warnings) != 3 || got.HasMore {
		t.Fatalf("missing read limits: %+v", got)
	}
}
func TestSessionTranscriptRejectsExternalDBPathAndMismatchedMetadata(t *testing.T) {
	for _, mode := range []string{"external", "wrong-id"} {
		t.Run(mode, func(t *testing.T) {
			manager, session, file := transcriptFixture(t, "codex", nil)
			if mode == "external" {
				root := manager.Paths["codex"]
				db, err := sql.Open("sqlite", filepath.Join(root, "state_5.sqlite"))
				if err != nil {
					t.Fatal(err)
				}
				outside := filepath.Join(t.TempDir(), "unrelated.jsonl")
				os.WriteFile(outside, []byte("private"), 0600)
				if _, err = db.Exec("CREATE TABLE threads(id TEXT,cwd TEXT,rollout_path TEXT)"); err != nil {
					t.Fatal(err)
				}
				if _, err = db.Exec("INSERT INTO threads VALUES(?,?,?)", session.ID, session.Directory, outside); err != nil {
					t.Fatal(err)
				}
				db.Close()
			} else {
				os.WriteFile(file, []byte(`{"type":"session_meta","payload":{"id":"other","cwd":"wrong"}}`+"\n"), 0600)
			}
			if _, err := manager.Transcript(t.Context(), transcriptInput(session, "")); err == nil {
				t.Fatal("unsafe path or identity accepted")
			}
		})
	}
}
func TestOpenCodeTranscriptSQLiteAndLegacy(t *testing.T) {
	for _, mode := range []string{"sqlite", "legacy"} {
		t.Run(mode, func(t *testing.T) {
			root := t.TempDir()
			session := Session{Client: "opencode", ID: "ses_12345", Key: "opencode:ses_12345", Directory: root, DirectoryKey: directoryKey(root)}
			manager := NewSessionManager(t.Context(), SessionPaths{"opencode": root})
			manager.data.Sessions = []Session{session}
			message := M{"id": "msg_12345", "sessionID": session.ID, "role": "assistant", "time": M{"created": 1794280000000}}
			part := M{"id": "prt_12345", "sessionID": session.ID, "messageID": "msg_12345", "type": "tool", "tool": "bash", "callID": "call3", "state": M{"status": "completed", "input": M{"command": "go test"}, "output": "ok"}}
			m, _ := json.Marshal(message)
			p, _ := json.Marshal(part)
			if mode == "sqlite" {
				db, err := sql.Open("sqlite", filepath.Join(root, "opencode.db"))
				if err != nil {
					t.Fatal(err)
				}
				for _, query := range []string{"CREATE TABLE session(id TEXT,directory TEXT)", "CREATE TABLE message(id TEXT,session_id TEXT,time_created INTEGER,data TEXT)", "CREATE TABLE part(id TEXT,message_id TEXT,session_id TEXT,time_created INTEGER,data TEXT)"} {
					if _, err = db.Exec(query); err != nil {
						t.Fatal(err)
					}
				}
				db.Exec("INSERT INTO session VALUES(?,?)", session.ID, root)
				db.Exec("INSERT INTO message VALUES(?,?,?,?)", "msg_12345", session.ID, 1, string(m))
				db.Exec("INSERT INTO part VALUES(?,?,?,?,?)", "prt_12345", "msg_12345", session.ID, 1, string(p))
				db.Exec("INSERT INTO part VALUES(?,?,?,?,?)", "other", "msg_12345", "other-session", 2, `{"type":"text","text":"do not expose"}`)
				db.Close()
			} else {
				for path, raw := range map[string][]byte{filepath.Join(root, "storage", "message", session.ID, "msg_12345.json"): m, filepath.Join(root, "storage", "part", "msg_12345", "prt_12345.json"): p} {
					os.MkdirAll(filepath.Dir(path), 0700)
					if err := os.WriteFile(path, raw, 0600); err != nil {
						t.Fatal(err)
					}
				}
			}
			got, err := manager.Transcript(t.Context(), transcriptInput(session, ""))
			if err != nil {
				t.Fatal(err)
			}
			if len(got.Entries) != 1 || got.Entries[0].Output != "ok" || got.Entries[0].Name != "bash" {
				t.Fatalf("unexpected entries: %+v", got)
			}
		})
	}
}

func TestCodexTranscriptWindowsExtendedPath(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows path syntax")
	}
	manager, session, file := transcriptFixture(t, "codex", []M{codexResponse(M{"type": "message", "role": "user", "content": []any{M{"type": "input_text", "text": "extended path works"}}})})
	db, err := sql.Open("sqlite", filepath.Join(manager.Paths["codex"], "state_5.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("CREATE TABLE threads(id TEXT,cwd TEXT,rollout_path TEXT)"); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("INSERT INTO threads VALUES(?,?,?)", session.ID, `\\?\`+session.Directory, `\\?\`+file); err != nil {
		t.Fatal(err)
	}
	db.Close()
	result, err := manager.Transcript(t.Context(), transcriptInput(session, ""))
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Entries) != 1 || result.Entries[0].Text != "extended path works" {
		t.Fatalf("bad result: %+v", result)
	}
}

func TestSessionTranscriptCompleteFinalRecordWithoutNewline(t *testing.T) {
	manager, session, file := transcriptFixture(t, "codex", nil)
	raw, _ := json.Marshal(codexResponse(M{"type": "message", "role": "assistant", "content": []any{M{"type": "output_text", "text": "final answer"}}}))
	f, err := os.OpenFile(file, os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	f.Write(raw)
	f.Close()
	result, err := manager.Transcript(t.Context(), transcriptInput(session, ""))
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Entries) != 1 || result.Entries[0].Text != "final answer" || len(result.Warnings) != 0 {
		t.Fatalf("lost complete final record: %+v", result)
	}
}
