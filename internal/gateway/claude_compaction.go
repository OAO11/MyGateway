package gateway

import (
	"slices"
	"strings"
)

var claudeCanonicalIDs = func() []string {
	ids := []string{}
	for _, m := range modelData.Official {
		if strings.HasPrefix(m.ID, "claude-") {
			ids = append(ids, m.ID)
		}
	}
	slices.SortFunc(ids, func(a, b string) int { return len(b) - len(a) })
	return ids
}()

func claudeCanonicalID(value string) string {
	value = strings.ReplaceAll(strings.ToLower(value), ".", "-")
	for _, id := range claudeCanonicalIDs {
		at := strings.Index(value, id)
		if at >= 0 {
			end := at + len(id)
			if end == len(value) || strings.ContainsRune("-@:/_[", rune(value[end])) {
				return id
			}
		}
	}
	return ""
}

var nativeClaude1M = []string{"claude-fable-5", "claude-fable-5-1", "claude-sonnet-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-4-7", "claude-opus-4-8", "claude-opus-5", "claude-opus-5-5"}

func managedClaudeCompactionIDs(objects ...M) []string {
	canonical, ids := map[string]bool{}, map[string]bool{}
	for _, o := range objects {
		for id := range object(o["modelSettings"]) {
			if gatewayID.MatchString(id) {
				ids[id] = true
				if name := claudeCanonicalID(id); name != "" {
					canonical[name] = true
					ids[name] = true
				}
			}
		}
	}
	for _, o := range objects {
		for id := range object(o["modelSettings"]) {
			if canonical[claudeCanonicalID(id)] {
				ids[id] = true
			}
		}
	}
	out := []string{}
	for id := range ids {
		out = append(out, id)
	}
	slices.Sort(out)
	return out
}
