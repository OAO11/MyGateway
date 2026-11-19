package gateway

import (
	context "context"
	json "encoding/json"
	errors "errors"
	fmt "fmt"
	strings "strings"
	sync "sync"
	time "time"
)

func (b *Backend) invokeProviders(ctx context.Context, method string, payload any, input M) (any, error) {
	switch method {
	case "getProviderKey":
		// Accepts a provider id (primary key) or {id,index} for one saved key.
		id, index := str(payload), 0
		if _, ok := payload.(map[string]any); ok {
			id, index = str(input["id"]), integer(input["index"])
		}
		p, e := ProviderByID(b.Store.Snapshot(), id)
		if e != nil {
			return nil, e
		}
		ciphers := providerCiphers(p)
		if index < 0 || index >= len(ciphers) {
			return nil, errors.New("API Key 不存在，请重新打开供应商")
		}
		key, e := b.Store.Decrypt(ciphers[index])
		return M{"key": key}, e
	case "saveProviderOrder":
		var order []string
		if e := decode(payload, &order); e != nil || order == nil {
			return nil, errors.New("供应商顺序无效，请刷新列表后重试")
		}
		e := b.Store.Update(func(s *State) error {
			if len(order) != len(s.Providers) {
				return errors.New("供应商列表已变化，请刷新列表后重新排序")
			}
			byID := make(map[string]Provider, len(s.Providers))
			for _, p := range s.Providers {
				byID[p.ID] = p
			}
			providers := make([]Provider, 0, len(order))
			for _, id := range order {
				p, ok := byID[id]
				if !ok {
					return errors.New("供应商顺序无效，请刷新列表后重试")
				}
				providers = append(providers, p)
				delete(byID, id)
			}
			s.Providers = providers
			return nil
		})
		if e == nil {
			b.emit()
		}
		return M{"saved": e == nil}, e
	case "saveProvider":
		before := b.Store.Snapshot()
		result, e := b.saveProvider(input)
		if e == nil {
			result["autoSync"] = b.autoSync(ctx, clientsChangedByProvider(before, b.Store.Snapshot(), str(input["id"])))
		}
		return result, e
	case "deleteProvider":
		return b.deleteProviders(ctx, []string{str(payload)})
	case "deleteProviders":
		return b.deleteProviders(ctx, stringsOf(payload))
	case "discover":
		state := b.Store.Snapshot()
		var prior *Provider
		if id := str(input["id"]); id != "" {
			p, e := ProviderByID(state, id)
			if e != nil {
				return nil, e
			}
			prior = &p
		}
		p, e := PrepareProvider(input, prior)
		if e != nil {
			return nil, e
		}
		if LoopbackURL(p.BaseURL, state.Port) {
			return nil, errors.New("上游不能指向本工具自身")
		}
		keys, e := b.providerKeySet(input, prior)
		if e != nil {
			return nil, e
		}
		if len(keys) == 0 {
			return nil, errors.New("请先输入 API Key")
		}
		// Keys are queried concurrently so a slow upstream costs one timeout, not one per key.
		catalogs, errs := make([][]any, len(keys)), make([]error, len(keys))
		client := b.Network.Client(20 * time.Second)
		slots := make(chan struct{}, 4)
		var wg sync.WaitGroup
		for i := range keys {
			wg.Add(1)
			go func() {
				defer wg.Done()
				select {
				case slots <- struct{}{}:
					defer func() { <-slots }()
				case <-ctx.Done():
					errs[i] = ctx.Err()
					return
				}
				catalogs[i], errs[i] = Discover(ctx, p, keys[i].plain, client)
			}()
		}
		wg.Wait()
		if e := ctx.Err(); e != nil {
			return nil, e
		}
		items := []any{}
		failures := []string{}
		for i, key := range keys {
			if errs[i] != nil {
				failures = append(failures, key.label+"："+errs[i].Error())
				continue
			}
			items = append(items, catalogs[i]...)
		}
		if len(failures) == len(keys) {
			if len(keys) == 1 {
				return nil, errs[0]
			}
			return nil, errors.New("所有 API Key 获取模型列表失败：" + strings.Join(failures, "；"))
		}
		models, e := MergeDiscovered(p.Models, items)
		if e != nil {
			return nil, e
		}
		result := M{"lastDiscovery": Now()}
		// Old releases did not distinguish manual entries. Preserve selected entries of unknown origin.
		keysForRoute := routeKeys(p)
		seenModels := map[string]bool{}
		for _, m := range models {
			seenModels[m.ID] = true
		}
		for _, m := range p.Models {
			if seenModels[m.ID] {
				continue
			}
			protect := m.Pinned || m.Listed && !m.CatalogSeen
			for _, k := range keysForRoute {
				rid := keyRouteID(p, m, k)
				for _, c := range state.Clients {
					if c.DefaultModel == rid {
						protect = true
					}
				}
			}
			if protect {
				m.Missing = true
				models = append(models, m)
			}
		}
		if len(failures) > 0 {
			// A failed key may be the only one serving some local models, so absence from
			// the surviving catalogues proves nothing: keep them as they were.
			seen := map[string]bool{}
			for _, m := range models {
				seen[m.ID] = true
			}
			for _, m := range p.Models {
				if !seen[m.ID] {
					models = append(models, m)
				}
			}
			result["warning"] = "部分 API Key 获取模型列表失败，本地已有模型已保留：" + strings.Join(failures, "；")
		}
		result["models"] = models
		return result, nil
	case "checkProviders":
		return b.checkProviders(ctx, stringsOf(payload))
	case "importProviders":
		return b.importProviders(ctx)
	case "exportProviders":
		selected, e := b.pick(ctx, "导出供应商模板（不含 Key）", "save", []string{"json"}, "my-gateway-providers.json", 4<<20)
		if e != nil {
			return nil, e
		}
		if selected == nil {
			return M{"cancelled": true}, nil
		}
		items := arrayOf(b.Store.Public()["providers"])
		for _, raw := range items {
			p := object(raw)
			delete(p, "id")
			delete(p, "hasKey")
			delete(p, "keyCount")
			delete(p, "keyRefs")
			p["key"] = ""
		}
		data, _ := json.MarshalIndent(M{"providers": items}, "", "  ")
		e = WriteSelectedFile(*selected, data)
		return M{"count": len(items)}, e
	default:
		return nil, errors.New("未知操作：" + method)
	}
}

type providerKey struct {
	cipher, plain, label, id string
	legacy                   bool
}

// providerKeySet resolves the keys a save or discovery request refers to: the saved keys
// the editor kept (all of them unless keepKeys is sent), then newly typed keys, without
// duplicates. A legacy single "key" replaces the saved keys.
func (b *Backend) providerKeySet(input M, prior *Provider) ([]providerKey, error) {
	fresh, e := providerKeyValues(input["keys"])
	if e != nil {
		return nil, e
	}
	_, hasKeys := input["keys"]
	_, hasKeep := input["keepKeys"]
	replace := false
	if key := strings.TrimSpace(str(input["key"])); !hasKeys && key != "" {
		fresh, replace = []string{key}, !hasKeep
	}
	keys := []providerKey{}
	seen := map[string]bool{}
	if prior != nil && !replace {
		ciphers := providerCiphers(*prior)
		refs := providerKeyRefs(*prior)
		keep := make([]int, len(ciphers))
		for i := range keep {
			keep[i] = i
		}
		if hasKeep {
			keep = nil
			used := map[int]bool{}
			if decode(input["keepKeys"], &keep) != nil {
				return nil, errors.New("API Key 列表无效")
			}
			for _, i := range keep {
				if i < 0 || i >= len(ciphers) || used[i] {
					return nil, errors.New("已保存的 API Key 已变化，请重新打开供应商")
				}
				used[i] = true
			}
		}
		for _, i := range keep {
			plain, e := b.Store.Decrypt(ciphers[i])
			if e != nil {
				return nil, fmt.Errorf("已保存的第%d个 API Key 无法解密，请将其移除后重试", i+1)
			}
			if !seen[plain] {
				seen[plain] = true
				label := refs[i].Label
				if raw, ok := object(input["savedKeyLabels"])[fmt.Sprint(i)]; ok {
					label = strings.TrimSpace(str(raw))
				}
				if expected, ok := object(input["savedKeyIds"])[fmt.Sprint(i)]; ok && str(expected) != refs[i].ID {
					return nil, errors.New("API Key 列表已变化，请重新打开供应商")
				}
				keys = append(keys, providerKey{cipher: ciphers[i], plain: plain, label: label, id: refs[i].ID, legacy: refs[i].Legacy})
			}
		}
	}
	for i, plain := range fresh {
		if !seen[plain] {
			seen[plain] = true
			label := fmt.Sprintf("key-%d", len(keys)+1)
			labels := stringsOf(input["newKeyLabels"])
			if i < len(labels) && strings.TrimSpace(labels[i]) != "" {
				label = strings.TrimSpace(labels[i])
			}
			key := providerKey{plain: plain, label: label, id: ID("k_"), legacy: prior == nil && len(keys) == 0}
			if replace && prior != nil && len(keys) == 0 {
				refs := providerKeyRefs(*prior)
				if len(refs) > 0 {
					key.id, key.legacy, key.label = refs[0].ID, refs[0].Legacy, refs[0].Label
				}
			}
			keys = append(keys, key)
		}
	}
	if len(keys) > MaxProviderKeys {
		return nil, fmt.Errorf("同一供应商最多添加%d个 API Key", MaxProviderKeys)
	}
	return keys, validateKeyLabels(keys)
}
