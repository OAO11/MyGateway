package gateway

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"unicode"
)

// KeyRef contains only public identity. The cipher at the same position remains private.
// Legacy reserves the pre-label route for its original key, even after reordering/removal.
type KeyRef struct {
	ID     string `json:"id"`
	Label  string `json:"label"`
	Legacy bool   `json:"legacy,omitempty"`
}

func providerKeyRefs(p Provider) []KeyRef {
	count := len(providerCiphers(p))
	refs := make([]KeyRef, count)
	for i := range refs {
		refs[i] = KeyRef{ID: fmt.Sprintf("k_legacy_%d", i+1), Legacy: i == 0}
		if count > 1 {
			refs[i].Label = fmt.Sprintf("key-%d", i+1)
		}
		if i < len(p.KeyRefs) {
			refs[i] = p.KeyRefs[i]
		}
	}
	return refs
}
func routeKeys(p Provider) []KeyRef {
	refs := providerKeyRefs(p)
	if len(refs) == 0 {
		return []KeyRef{{Legacy: true}}
	}
	return refs
}
func keyRouteID(p Provider, m Model, k KeyRef) string {
	if k.Legacy {
		return p.ID + "/" + m.ID
	}
	return p.ID + "/" + k.ID + "/" + m.ID
}
func keyRouteLabel(p Provider, k KeyRef) string {
	if k.Label == "" {
		return p.Name
	}
	return p.Name + "-" + k.Label
}

func validateKeyRoutes(p Provider) error {
	keys := routeKeys(p)
	seen := make(map[string]bool, len(keys)*len(p.Models))
	for _, m := range p.Models {
		for _, k := range keys {
			id := keyRouteID(p, m, k)
			if seen[id] {
				return fmt.Errorf("模型路由 ID 冲突：%s；请修改模型 ID", id)
			}
			seen[id] = true
		}
	}
	return nil
}
func validateKeyLabels(keys []providerKey) error {
	seen := map[string]bool{}
	for _, k := range keys {
		if len([]rune(k.label)) > 60 || strings.ContainsAny(k.label, "[]") || strings.IndexFunc(k.label, unicode.IsControl) >= 0 {
			return fmt.Errorf("Key 标识最多 60 个字符，不能含控制字符或方括号")
		}
		if seen[strings.ToLower(k.label)] {
			return fmt.Errorf("同一供应商的 Key 标识不能重复")
		}
		seen[strings.ToLower(k.label)] = true
	}
	return nil
}
func clientsUsingProviders(s State, ids ...string) []string {
	out := []string{}
	for _, id := range RoutingClients {
		c := s.Clients[id]
		for _, pid := range ids {
			if pid == "" {
				continue
			}
			uses := c.ActiveProviderID == pid && c.Mode == "direct" && id != "opencode"
			if c.Mode != "direct" || id == "opencode" {
				uses = slices.Contains(c.ProviderIDs, pid)
			}
			// Include saved selections so removing/disablement also clears stale routes.
			for _, mid := range c.ModelIDs {
				uses = uses || strings.HasPrefix(mid, pid+"/")
			}
			if uses {
				out = append(out, id)
				break
			}
		}
	}
	return out
}
func markClientsDirty(s *State, ids []string) {
	if len(ids) > 0 {
		MarkDirty(s, ids...)
	}
}

// Compare only selected routes; editing Codex-only models on a shared provider
// must not rewrite a Claude configuration that uses different models.
func clientsChangedByProvider(before, after State, pid string) []string {
	if pid == "" {
		return nil
	}
	fingerprint := func(s State, client string) string {
		values := []M{}
		for _, r := range Routes(s, client, pid) {
			cipher := ""
			if keys := providerCiphers(r.Provider); r.KeyIndex < len(keys) {
				cipher = keys[r.KeyIndex]
			}
			values = append(values, M{"id": r.ID, "label": r.Label, "model": r.Model, "baseUrl": r.Provider.BaseURL, "authMode": r.Provider.AuthMode, "cipher": cipher})
		}
		raw, _ := json.Marshal(values)
		return digest(raw)
	}
	out := []string{}
	for _, client := range clientsUsingProviders(before, pid) {
		if fingerprint(before, client) != fingerprint(after, client) {
			out = append(out, client)
		}
	}
	return out
}
