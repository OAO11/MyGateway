package gateway

import "testing"

func TestSessionDeletionResultConfirmsOnlyRemovedIdentities(t *testing.T) {
	a := Session{Client: "codex", ID: "a", Key: "codex:a:project"}
	b := Session{Client: "claude", ID: "a", Key: "claude:a:project"}
	plan := &SessionDeletePlan{Selected: []Session{a, b}, Groups: []M{{"client": "codex", "ids": []string{"a", "child"}}, {"client": "claude", "ids": []string{"a"}}}}
	for _, tc := range []struct {
		name      string
		failures  []string
		remaining *SessionScan
		want      []SessionRemoval
		count     int
	}{
		{name: "success includes related sessions", want: []SessionRemoval{{Client: "codex", ID: "a"}, {Client: "codex", ID: "child"}, {Client: "claude", ID: "a"}}, count: 2},
		{name: "partial preserves failed client with same id", failures: []string{"locked"}, remaining: &SessionScan{Sessions: []Session{b}}, want: []SessionRemoval{{Client: "codex", ID: "a"}}, count: 1},
		{name: "failed scan proves no removals", failures: []string{"locked"}},
		{name: "truncated scan proves no removals", failures: []string{"locked"}, remaining: &SessionScan{Truncated: true}},
		{name: "scan warnings prove no removals", failures: []string{"locked"}, remaining: &SessionScan{Warnings: []string{"unreadable"}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			result := sessionDeletionResult(plan, tc.failures, []string{}, tc.remaining)
			removed := result["removed"].([]SessionRemoval)
			if result["deleted"] != tc.count || len(removed) != len(tc.want) {
				t.Fatalf("unexpected deletion result: %v", result)
			}
			for i, identity := range removed {
				if identity != tc.want[i] {
					t.Fatalf("unexpected removal: %+v", identity)
				}
			}
		})
	}
}

func TestRebuildSessionGroupsAfterRemoval(t *testing.T) {
	data := SessionScan{UnknownCount: 3, Groups: []M{{"key": "gone", "count": 99}}, Sessions: []Session{
		{Key: "a", DirectoryKey: "project", Directory: "Project", UpdatedAt: "2026-11-11"},
		{Key: "b", DirectoryKey: "project", Directory: "Project", UpdatedAt: "2026-11-12"},
		{Key: "b", DirectoryKey: "project", Directory: "Project", UpdatedAt: "2026-11-12"},
		{Key: "unknown"},
	}}
	rebuildSessionGroups(&data)
	if len(data.Sessions) != 3 || len(data.Groups) != 1 || data.UnknownCount != 1 || data.Groups[0]["count"] != 2 || data.Groups[0]["updatedAt"] != "2026-11-12" {
		t.Fatalf("invalid catalogue: %+v", data)
	}
}
