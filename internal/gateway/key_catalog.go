package gateway

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"slices"
	"strings"
)

// The renderer may refresh, edit, reorder or remove unsaved keys before Save.
// Bind a draft catalogue to its credential, not its label/index. The opaque
// handle is local to this process; only a random stable KeyRef is persisted.
func (b *Backend) draftCatalogID(plain string) string {
	mac := hmac.New(sha256.New, []byte(b.catalogSalt))
	mac.Write([]byte(plain))
	return "draft_" + hex.EncodeToString(mac.Sum(nil))
}

func (k providerKey) catalogRef() KeyRef {
	id := k.catalogID
	if id == "" {
		id = k.id
	}
	return KeyRef{ID: id, Label: k.label, Legacy: k.legacy}
}

func bindCatalogModels(models []Model, keys []providerKey, prior *Provider) ([]Model, error) {
	live, previous := map[string]string{}, map[string]bool{}
	for _, k := range keys {
		live[k.catalogRef().ID] = k.id
	}
	if prior != nil {
		for _, k := range providerKeyRefs(*prior) {
			previous[k.ID] = true
		}
	}
	out := make([]Model, 0, len(models))
	for _, m := range models {
		if m.KeyID != "" {
			id, ok := live[m.KeyID]
			if !ok {
				// Removing or editing a key discards its rows, never rebinds them.
				if previous[m.KeyID] || strings.HasPrefix(m.KeyID, "draft_") {
					continue
				}
				return nil, errors.New("模型目录的 Key 已变化，请重新获取模型列表")
			}
			m.KeyID = id
		}
		out = append(out, m)
	}
	return out, nil
}

// Secret-free templates refer to numbered slots; local key IDs are not portable.
func templateCatalogScopes(p M) error {
	slots := map[string]string{}
	labels := []string{}
	for i, row := range arrayOf(p["keyRefs"]) {
		ref := object(row)
		slots[str(ref["id"])] = fmt.Sprintf("key-%d", i+1)
		labels = append(labels, str(ref["label"]))
	}
	scoped := false
	for _, row := range arrayOf(p["models"]) {
		m := object(row)
		if id := str(m["keyId"]); id != "" {
			slot, ok := slots[id]
			if !ok {
				return errors.New("模型所属 Key 不存在，无法导出模板")
			}
			m["keyId"] = slot
			scoped = true
		}
	}
	if scoped {
		p["newKeyLabels"], p["keys"] = labels, make([]string, len(labels))
	}
	return nil
}

func importCatalogScopes(p *Provider, keys []providerKey, input M) error {
	slots := map[string]string{}
	for i, k := range keys {
		slots[fmt.Sprintf("key-%d", i+1)] = k.id
	}
	for i, m := range p.Models {
		if m.KeyID == "" {
			continue
		}
		id, ok := slots[m.KeyID]
		if !ok || len(keys) != len(stringsOf(input["newKeyLabels"])) {
			return errors.New("请按模板的渠道顺序填入每个 API Key，不能留空或重复")
		}
		p.Models[i].KeyID = id
	}
	return nil
}

func mergeKeyCatalogs(p Provider, keys []providerKey, catalogs [][]any, errs []error, clients map[string]Client) (M, error) {
	byKey := map[string][]Model{}
	for _, m := range p.Models {
		byKey[m.KeyID] = append(byKey[m.KeyID], m)
	}
	defaults := map[string]bool{}
	for _, c := range clients {
		defaults[c.DefaultModel] = true
	}
	refs := make([]KeyRef, 0, len(keys))
	models := []Model{}
	failures := []string{}
	seenAny := map[string]bool{}
	for i, key := range keys {
		ref := key.catalogRef()
		refs = append(refs, ref)
		previous := byKey[ref.ID]
		var fresh []Model
		if errs[i] == nil {
			// Unscoped legacy settings seed only IDs actually returned by this key.
			fresh, errs[i] = MergeDiscovered(slices.Concat(byKey[""], previous), catalogs[i])
		}
		if errs[i] != nil {
			failures = append(failures, ref.Label+"："+errs[i].Error())
			models = append(models, previous...)
			continue
		}
		seen := map[string]bool{}
		for _, m := range fresh {
			m.KeyID = ref.ID
			models = append(models, m)
			seen[m.ID], seenAny[m.ID] = true, true
		}
		for _, m := range previous {
			if !seen[m.ID] && (m.Pinned || m.Listed && !m.CatalogSeen || defaults[keyRouteID(p, m, ref)]) {
				m.Missing = true
				models = append(models, m)
			}
		}
		for _, m := range byKey[""] {
			if m.CatalogSeen && !m.Pinned && !seen[m.ID] && defaults[keyRouteID(p, m, ref)] {
				m.KeyID, m.Missing = ref.ID, true
				models = append(models, m)
			}
		}
	}
	if len(failures) == len(keys) {
		if len(keys) == 1 {
			return nil, errs[0]
		}
		return nil, errors.New("所有 API Key 获取模型列表失败：" + strings.Join(failures, "；"))
	}
	result := M{"catalogKeys": refs, "lastDiscovery": Now()}
	if len(failures) > 0 {
		if slices.ContainsFunc(byKey[""], func(m Model) bool { return m.CatalogSeen }) {
			return nil, errors.New("旧目录没有 Key 归属；须所有 Key 成功后才能拆分，旧目录未修改：" + strings.Join(failures, "；"))
		}
		result["warning"] = "部分 API Key 获取模型列表失败，已保留对应渠道的本地目录：" + strings.Join(failures, "；")
	}
	for _, m := range byKey[""] {
		if !seenAny[m.ID] && (m.Pinned || m.Listed && !m.CatalogSeen || len(failures) > 0) {
			m.Missing = len(failures) == 0
			models = append(models, m)
		}
	}
	result["models"] = models
	return result, nil
}
