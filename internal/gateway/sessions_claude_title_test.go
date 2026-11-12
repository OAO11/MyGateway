package gateway

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestScanSessionsClaudeTitleSkipsLocalCommandOutput(t *testing.T) {
	const sessionID = "12345678-1234-1234-1234-123456789012"
	root := t.TempDir()
	projectDir := filepath.Join(t.TempDir(), "project")
	file := filepath.Join(root, "projects", "project", sessionID+".jsonl")
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		t.Fatal(err)
	}

	rows := []M{
		{"type": "user", "sessionId": sessionID, "cwd": projectDir, "message": M{"content": "<local-command-caveat>Local command output is shown below</local-command-caveat>"}},
		{"type": "user", "sessionId": sessionID, "message": M{"content": "<command-name>/model</command-name>"}},
		{"type": "user", "sessionId": sessionID, "message": M{"content": "<local-command-stdout>Switched model</local-command-stdout>"}},
		{"type": "user", "sessionId": sessionID, "message": M{"content": "<local-command-stderr>warning</local-command-stderr>"}},
		{"type": "user", "sessionId": sessionID, "message": M{"content": "<task-notification>Background task finished</task-notification>"}},
		{"type": "user", "sessionId": sessionID, "message": M{"content": "Help me refactor the session scanner"}},
	}
	writeSessionRows(t, file, rows)

	result, err := ScanSessions(context.Background(), SessionPaths{"claude": root})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Sessions) != 1 || result.Sessions[0].Title != "Help me refactor the session scanner" {
		t.Fatalf("unexpected Claude session title: %+v", result.Sessions)
	}
}

func TestScanSessionsClaudeTitleFallsBackWhenOnlyLocalCommandsExist(t *testing.T) {
	const sessionID = "87654321-4321-4321-4321-210987654321"
	root := t.TempDir()
	file := filepath.Join(root, "projects", "project", sessionID+".jsonl")
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		t.Fatal(err)
	}
	writeSessionRows(t, file, []M{
		{"type": "user", "sessionId": sessionID, "message": M{"content": "<local-command-stdout>Changed effort</local-command-stdout>"}},
		{"type": "user", "sessionId": sessionID, "message": M{"content": "<command-name>/effort</command-name>"}},
	})

	result, err := ScanSessions(context.Background(), SessionPaths{"claude": root})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Sessions) != 1 || result.Sessions[0].Title != "(未命名会话)" {
		t.Fatalf("expected unnamed fallback for local commands, got %+v", result.Sessions)
	}
}

func TestScanSessionsClaudeCustomTitleOverridesConversationTitle(t *testing.T) {
	const sessionID = "abcdefab-cdef-abcd-efab-cdefabcdefab"
	root := t.TempDir()
	file := filepath.Join(root, "projects", "project", sessionID+".jsonl")
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		t.Fatal(err)
	}
	writeSessionRows(t, file, []M{
		{"type": "user", "sessionId": sessionID, "message": M{"content": "Actual request"}},
		{"type": "custom-title", "sessionId": sessionID, "customTitle": "Pinned title"},
	})

	result, err := ScanSessions(context.Background(), SessionPaths{"claude": root})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Sessions) != 1 || result.Sessions[0].Title != "Pinned title" {
		t.Fatalf("custom title was not preserved: %+v", result.Sessions)
	}
}

func writeSessionRows(t *testing.T, path string, rows []M) {
	t.Helper()
	file, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	encoder := json.NewEncoder(file)
	for _, row := range rows {
		if err := encoder.Encode(row); err != nil {
			file.Close()
			t.Fatal(err)
		}
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}
}
