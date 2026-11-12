package gateway

import (
	context "context"
	json "encoding/json"
	errors "errors"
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
		key := strings.TrimSpace(str(input["key"]))
		if key == "" && prior != nil {
			key, e = b.Store.Secret(*prior)
		}
		if e != nil {
			return nil, e
		}
		if key == "" {
			return nil, errors.New("请先输入 API Key")
		}
		items, e := Discover(ctx, p, key, b.Network.Client(20*time.Second))
		if e != nil {
			return nil, e
		}
		models, e := MergeDiscovered(p.Models, items)
		return M{"models": models, "lastDiscovery": Now()}, e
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
