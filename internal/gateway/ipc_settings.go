package gateway

import (
	context "context"
	errors "errors"
	regexp "regexp"
	slices "slices"
)

func (b *Backend) invokeSettings(ctx context.Context, method string, payload any, input M) (any, error) {
	switch method {
	case "saveTheme":
		var theme Theme
		if e := decode(payload, &theme); e != nil || !themePreset.MatchString(theme.Preset) || theme.Hue < 0 || theme.Hue > 359 || theme.Saturation < 0 || theme.Saturation > 140 {
			return nil, errors.New("主题设置无效")
		}
		e := b.Store.Update(func(s *State) error { s.Theme = theme; return nil })
		b.emit()
		return M{"saved": e == nil}, e
	case "saveMenuOrder":
		order := stringsOf(payload)
		if len(order) != len(DefaultMenu) {
			return nil, errors.New("菜单顺序无效")
		}
		seen := map[string]bool{}
		for _, id := range order {
			if seen[id] || !slices.Contains(DefaultMenu, id) {
				return nil, errors.New("菜单顺序无效")
			}
			seen[id] = true
		}
		e := b.Store.Update(func(s *State) error { s.MenuOrder = order; return nil })
		b.emit()
		return M{"saved": e == nil}, e
	case "saveNetworkSettings":
		var settings NetworkSettings
		if e := decode(payload, &settings); e != nil {
			return nil, e
		}
		normalized, e := normalizeNetwork(settings)
		if e != nil {
			return nil, e
		}
		e = b.Store.Update(func(s *State) error { s.Network = normalized; return nil })
		if e == nil {
			b.Network.CloseIdleConnections()
			b.emit()
		}
		return M{"saved": e == nil}, e
	case "saveAppUpdateSettings":
		e := b.Updates.SaveSettings(input)
		return M{"saved": e == nil}, e
	case "checkAppUpdate":
		return M{"started": b.Updates.Check()}, nil
	case "dismissAppUpdate":
		e := b.Updates.Dismiss()
		return M{"saved": e == nil}, e
	case "installAppUpdate":
		if b.Prompts.View() != nil {
			return nil, errors.New("请先完成当前弹窗中的操作")
		}
		e := b.Updates.Install()
		return M{"started": e == nil}, e
	case "saveGatewayPort":
		return b.savePort(ctx, payload)
	case "setAutostart":
		value, ok := payload.(bool)
		if !ok {
			return nil, errors.New("开机启动参数无效")
		}
		if b.hooks.Autostart == nil {
			return nil, errors.New("当前运行环境不支持开机启动")
		}
		prior := b.Store.Snapshot().LaunchAtLogin
		if e := b.hooks.Autostart(value); e != nil {
			return nil, e
		}
		e := b.Store.Update(func(s *State) error { s.LaunchAtLogin = value; return nil })
		if e != nil {
			b.hooks.Autostart(prior)
			return nil, e
		}
		b.emit()
		return M{"saved": true}, nil
	default:
		return nil, errors.New("未知操作：" + method)
	}
}

var themePreset = regexp.MustCompile(`^[a-z]{1,20}$`)
