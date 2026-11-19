package gateway

import (
	context "context"
	errors "errors"
)

func (b *Backend) invokeClients(ctx context.Context, method string, payload any, input M) (any, error) {
	switch method {
	case "routeInfo", "testRoute":
		return b.routeCheck(ctx, input, method == "testRoute")
	case "routingPreset":
		return b.routingPreset(ctx, input)
	case "previewClient":
		p, e := b.draftPlan(input)
		if e != nil {
			return nil, e
		}
		changes := []configChange{}
		if p != nil && len(p.Changes) > 0 {
			changes = p.Changes
		}
		return M{"changes": changes}, nil
	case "setClient":
		prepared, cancelled, err := b.prepareClientSave(ctx, input)
		if err != nil {
			return nil, err
		}
		if cancelled {
			return M{"cancelled": true}, nil
		}
		ctx = prepared
		if e := b.setClient(input); e != nil {
			return nil, e
		}
		b.emit()
		return M{"autoSync": b.autoSync(ctx, []string{str(input["client"])})}, nil
	case "sync":
		return b.syncClientWithPolicy(ctx, str(payload), false, false)
	case "restore":
		return b.syncClient(ctx, str(payload), true)
	case "refreshClients":
		r, e := b.Clients.Refresh(ctx)
		if e != nil {
			return nil, e
		}
		updates, e := b.Clients.Check(ctx)
		if e != nil {
			return nil, e
		}
		failed, checked := 0, 0
		for _, u := range updates {
			if u["status"] != "missing" {
				checked++
			}
			if u["status"] == "check-error" {
				failed++
			}
		}
		r["checked"] = checked
		r["failed"] = failed
		return r, nil
	case "checkClientUpdates":
		if _, e := b.Clients.Refresh(ctx); e != nil {
			return nil, e
		}
		return b.Clients.Check(ctx)
	case "installClient", "uninstallClient", "updateClient":
		operation := map[string]string{"installClient": "install", "uninstallClient": "uninstall", "updateClient": "update"}[method]
		return b.manageClient(ctx, str(payload), operation)
	case "updateAllClients":
		return b.updateAll(ctx)
	case "showClientErrorDetails":
		id := str(payload)
		app, e := applicationInfo(id)
		if e != nil {
			return nil, e
		}
		detected, updates, ops, _, batch := b.Clients.Snapshot()
		message := str(ops[id]["error"])
		if message == "" {
			message = str(updates[id]["error"])
		}
		if message == "" {
			message = str(detected[id]["error"])
		}
		if message == "" {
			for _, raw := range arrayOf(batch["results"]) {
				r := object(raw)
				if r["client"] == id {
					message = str(r["error"])
				}
			}
		}
		if message == "" {
			return nil, errors.New("当前客户端没有失败详情")
		}
		return b.confirm(ctx, M{"kind": "info", "title": app.Label + " · 失败详情", "text": message + "\n客户端位置：" + str(detected[id]["path"]), "confirmLabel": "知道了"}, nil)
	default:
		return nil, errors.New("未知操作：" + method)
	}
}
