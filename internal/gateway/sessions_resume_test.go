package gateway

import (
	"testing"
)

func TestResumeCommandUsesPortableClientCommand(t *testing.T) {
	for client, arg := range map[string]string{"codex": "resume", "claude": "--resume", "opencode": "--session"} {
		t.Run(client, func(t *testing.T) {
			s := Session{Client: client, ID: "01a1c43e-54ea-7810-b127-87ee296788bc", Directory: `D:\Desktop\test1\新建文件夹\demo`, Resumable: true}
			got, err := ResumeCommand(s)
			if err != nil {
				t.Fatal(err)
			}
			if want := client + " " + arg + " " + s.ID; got != want {
				t.Fatalf("got %q, want %q", got, want)
			}
		})
	}
}

func TestResumeCommandRejectsInvalidSession(t *testing.T) {
	for _, s := range []Session{
		{Client: "codex", ID: "id; bad-command", Directory: `D:\Projects`, Resumable: true},
		{Client: "codex", ID: transcriptTestID, Directory: `D:\Projects`, Resumable: false},
		{Client: "codex", ID: transcriptTestID, Resumable: true},
		{Client: "unknown", ID: transcriptTestID, Directory: `D:\Projects`, Resumable: true},
	} {
		if command, err := ResumeCommand(s); err == nil || command != "" {
			t.Fatalf("accepted invalid session: %+v", s)
		}
	}
}

func TestCopySessionCommandDoesNotRequireDetectedExecutable(t *testing.T) {
	ctx := t.Context()
	manager := NewSessionManager(ctx, SessionPaths{})
	session := Session{Client: "codex", ID: transcriptTestID, Key: "codex:" + transcriptTestID, Directory: `D:\Projects\中文 项目`, DirectoryKey: directoryKey(`D:\Projects\中文 项目`), Resumable: true}
	manager.data.Sessions = []Session{session}
	copied := ""
	backend := &Backend{ctx: ctx, Sessions: manager, hooks: DesktopHooks{Clipboard: func(text string) error { copied = text; return nil }}}
	payload := M{"key": session.Key, "directoryKey": session.DirectoryKey, "type": "command"}
	if _, err := backend.Invoke(ctx, "copySession", payload); err != nil {
		t.Fatal(err)
	}
	if copied != "codex resume "+session.ID {
		t.Fatalf("wrong clipboard content: %q", copied)
	}
	payload["type"] = "id"
	if _, err := backend.Invoke(ctx, "copySession", payload); err != nil {
		t.Fatal(err)
	}
	if copied != session.ID {
		t.Fatalf("copy ID changed: %q", copied)
	}
	copied = ""
	payload["directoryKey"] = "different-directory"
	if _, err := backend.Invoke(ctx, "copySession", payload); err == nil || copied != "" {
		t.Fatal("copied a session outside the selected directory")
	}
}
