package gateway

import (
	context "context"
	errors "errors"
	filepath "path/filepath"
	strings "strings"
)

func (b *Backend) invokeScripts(ctx context.Context, method string, payload any, input M) (any, error) {
	switch method {
	case "scriptList":
		instances, paused := b.Scripts.Snapshot()
		return M{"scripts": b.Registry.List(), "instances": instances, "paused": paused, "logs": b.Logs.Status(), "storage": b.Registry.Status()}, nil
	case "scriptGet":
		return b.Registry.Get(str(payload))
	case "scriptLogs":
		return b.Logs.Query(input)
	case "scriptImport":
		selected, e := b.pick(ctx, "导入代理脚本", "open", []string{"js", "cjs"}, "", 512<<10)
		if e != nil {
			return nil, e
		}
		if selected == nil {
			return M{"cancelled": true}, nil
		}
		return M{"name": strings.TrimSuffix(filepath.Base(selected.Path), filepath.Ext(selected.Path)), "code": strings.TrimPrefix(string(selected.Data), "\ufeff")}, nil
	case "scriptSave":
		return b.saveScript(ctx, input)
	case "scriptDelete":
		id := str(payload)
		item, e := b.Registry.Get(id)
		if e != nil {
			return nil, e
		}
		return b.confirm(ctx, M{"kind": "delete", "title": "删除「" + str(item["name"]) + "」？", "text": "停止本应用启动的实例并移除绑定，删除内容仍一致的托管副本。原始导入文件和运行日志保留。", "confirmLabel": "删除脚本"}, func(any) (any, error) {
			r, e := b.Registry.Delete(id)
			if e != nil {
				return nil, e
			}
			b.Scripts.Reconcile(b.Gateway.Running())
			b.emit()
			return r, nil
		})
	case "scriptPause":
		e := b.Scripts.Pause(str(payload))
		b.emit()
		return M{"paused": e == nil}, e
	case "scriptRestart":
		e := b.Scripts.Restart(str(payload))
		b.emit()
		return M{"restarted": e == nil}, e
	default:
		return nil, errors.New("未知操作：" + method)
	}
}
