package gateway

import (
	context "context"
	json "encoding/json"
	errors "errors"
	fmt "fmt"
	strings "strings"
	time "time"
)

func (b *Backend) invokeProviders(ctx context.Context, method string, payload any, input M) (any, error) {
	switch method {
	case "getProviderKey":
		p, e := ProviderByID(b.Store.Snapshot(), str(payload))
		if e != nil {
			return nil, e
		}
		key, e := b.Store.Secret(p)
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
		return b.saveProvider(input)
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
		var keys []string
		if rawKeys, hasKeys := input["keys"]; hasKeys {
			keys, e = providerKeyValues(rawKeys)
			if e == nil && prior != nil {
				var saved []string
				saved, e = b.Store.Secrets(*prior)
				keys = append(saved, keys...)
			}
		} else if key := strings.TrimSpace(str(input["key"])); key != "" {
			keys = []string{key}
		} else if prior != nil {
			keys, e = b.Store.Secrets(*prior)
		}
		if e != nil {
			return nil, e
		}
		if len(keys) > MaxProviderKeys {
			return nil, errors.New("同一供应商最多添加20个 API Key")
		}
		if len(keys) == 0 {
			return nil, errors.New("请先输入 API Key")
		}
		items := []any{}
		failures := []string{}
		for i, key := range keys {
			catalog, err := Discover(ctx, p, key, b.Network.Client(20*time.Second))
			if err != nil {
				failures = append(failures, fmt.Sprintf("第%d个 API Key：%s", i+1, err.Error()))
				continue
			}
			items = append(items, catalog...)
		}
		if len(items) == 0 {
			return nil, errors.New("所有 API Key 获取模型列表失败：" + strings.Join(failures, "；"))
		}
		models, e := MergeDiscovered(p.Models, items)
		result := M{"models": models, "lastDiscovery": Now()}
		if len(failures) > 0 {
			result["warning"] = "部分 API Key 获取模型列表失败：" + strings.Join(failures, "；")
		}
		return result, e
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
			p["key"] = ""
		}
		data, _ := json.MarshalIndent(M{"providers": items}, "", "  ")
		e = WriteSelectedFile(*selected, data)
		return M{"count": len(items)}, e
	default:
		return nil, errors.New("未知操作：" + method)
	}
}
