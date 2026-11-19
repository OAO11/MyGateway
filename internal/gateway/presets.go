package gateway

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"unicode"
)

func (b *Backend) routingPreset(ctx context.Context, in M) (any, error) {
	name := strings.TrimSpace(str(in["name"]))
	if name == "" || len([]rune(name)) > 40 || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return nil, errors.New("请输入 1 至 40 字的预设名称")
	}
	op := str(in["op"])
	if !slices.Contains([]string{"save", "apply", "delete"}, op) {
		return nil, errors.New("未知预设操作")
	}
	changed := []string{}
	e := b.Store.Update(func(s *State) error {
		if s.RoutingPresets == nil {
			s.RoutingPresets = map[string]map[string]Client{}
		}
		profile, exists := s.RoutingPresets[name]
		switch op {
		case "save":
			if exists {
				return errors.New("预设名称已存在")
			}
			if len(s.RoutingPresets) >= 16 {
				return errors.New("最多保存 16 个预设")
			}
			s.RoutingPresets[name] = copyOf(s.Clients)
			return nil
		case "delete":
			if !exists {
				return errors.New("预设不存在")
			}
			delete(s.RoutingPresets, name)
			return nil
		}
		if !exists {
			return errors.New("预设不存在")
		}
		for _, id := range RoutingClients {
			c, ok := profile[id]
			if !ok {
				continue
			}
			unchanged := reflect.DeepEqual(c, s.Clients[id])
			for _, pid := range append(slices.Clone(c.ProviderIDs), c.ActiveProviderID) {
				if pid == "" {
					continue
				}
				if p, e := ProviderByID(*s, pid); e != nil || !p.Enabled {
					return fmt.Errorf("%s 的供应商不存在或已停用，未应用预设", id)
				}
			}
			s.Clients[id] = c
			if e := applyClientSelection(s, id, c, true); e != nil {
				return fmt.Errorf("%s：%w", id, e)
			}
			if c.DefaultModel != "" && !slices.ContainsFunc(Routes(*s, id, ""), func(r Route) bool { return r.ID == c.DefaultModel }) {
				return fmt.Errorf("%s 默认路由已失效，未应用预设", id)
			}
			if unchanged {
				continue
			}
			MarkDirty(s, id)
			changed = append(changed, id)
		}
		return nil
	})
	if e != nil {
		return nil, e
	}
	b.emit()
	return M{"saved": true, "autoSync": b.autoSync(ctx, changed)}, nil
}
