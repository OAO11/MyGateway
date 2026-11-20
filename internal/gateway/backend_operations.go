package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
)

func (b *Backend) setClient(input M) error {
	id := str(input["client"])
	if !slices.Contains(RoutingClients, id) {
		return errors.New("未知客户端")
	}
	var next Client
	if e := decode(input, &next); e != nil {
		return e
	}
	if id == "opencode" {
		next.Mode = "providers"
	} else if !slices.Contains([]string{"direct", "aggregate"}, next.Mode) {
		return errors.New("客户端接入模式无效")
	}
	return b.Store.Update(func(s *State) error {
		if err := applyClientSelection(s, id, next, input["modelIds"] != nil); err != nil {
			return err
		}
		MarkDirty(s, id)
		return nil
	})
}
func applyClientSelection(s *State, id string, next Client, modelsProvided bool) error {
	prior := s.Clients[id]
	validProviders := map[string]bool{}
	available := map[string]bool{}
	for _, p := range s.Providers {
		validProviders[p.ID] = true
		if !p.Enabled {
			continue
		}
		for route := range availableRoutes(p, id) {
			available[route.ID] = true
		}
	}
	if !modelsProvided {
		next.ModelIDs = prior.ModelIDs
	}
	if len(next.ModelIDs) > 10000 {
		return errors.New("最多选择 10000 个模型")
	}
	selected := []string{}
	for _, mid := range next.ModelIDs {
		if !available[mid] {
			return errors.New("所选模型不存在、已停用或不支持此客户端协议")
		}
		if !slices.Contains(selected, mid) {
			selected = append(selected, mid)
		}
	}
	next.ModelIDs = selected
	ids := []string{}
	for _, pid := range next.ProviderIDs {
		if validProviders[pid] && !slices.Contains(ids, pid) {
			ids = append(ids, pid)
		}
	}
	if id != "opencode" && prior.Mode == "direct" && next.Mode == "aggregate" {
		active := next.ActiveProviderID
		if active == "" {
			active = prior.ActiveProviderID
		}
		for _, mid := range selected {
			if strings.HasPrefix(mid, active+"/") && active != "" && !slices.Contains(ids, active) {
				ids = append(ids, active)
			}
		}
	}
	next.ProviderIDs = ids
	if !validProviders[next.ActiveProviderID] {
		next.ActiveProviderID = ""
	}
	s.Clients[id] = next
	return nil
}

// Client versions are informational; any detected installation can sync its configuration.
func clientVersionProblem(_ string, info M) error {
	if info["installed"] != true {
		return errors.New("未检测到客户端，请先安装并重新检测")
	}
	return nil
}
func (b *Backend) syncClient(ctx context.Context, id string, restoring bool) (M, error) {
	return b.syncClientWithPolicy(ctx, id, restoring, false)
}
func (b *Backend) syncClientWithPolicy(ctx context.Context, id string, restoring, automatic bool) (M, error) {
	if !slices.Contains(RoutingClients, id) {
		return nil, errors.New("未知客户端")
	}
	if !restoring {
		if !b.Gateway.Running() {
			return nil, errors.New("请先启动本地网关")
		}
		detected, _, _, _, _ := b.Clients.Snapshot()
		if e := clientVersionProblem(id, detected[id]); e != nil {
			return nil, e
		}
	}
	plan, e := b.Syncer.Plan(id, b.Store.Snapshot(), restoring)
	if e != nil {
		return nil, e
	}
	requiresRestart := id != "codex" || restoring
	if id == "codex" && !restoring {
		for _, file := range plan.Files {
			if file.Key != "codex" {
				continue
			}
			before, err := parseConfig(file.Before, "toml")
			if err != nil {
				return nil, err
			}
			after, err := parseConfig(file.Content, "toml")
			if err != nil {
				return nil, err
			}
			requiresRestart = before["model_provider"] != "my_gateway" || before["model"] != after["model"] || before["model_catalog_json"] != nil || !sameConfig(getField(before, []string{"model_providers", "my_gateway"}), getField(after, []string{"model_providers", "my_gateway"}), "json")
		}
	}
	force := false
	if token, ok := ctx.Value(approvedPlanContext{}).(string); ok && token != plan.Token {
		return nil, errors.New("预览后配置发生变化，请重新保存")
	}
	if len(plan.Conflicts) > 0 {
		if token, _ := ctx.Value(approvedPlanContext{}).(string); token == plan.Token {
			force = true
		} else if automatic {
			return nil, errors.New("受管字段已被其他工具修改；已保留文件，请在客户端页预览并同步")
		} else {
			ok, err := b.confirmConfigPlan(ctx, plan)
			if err != nil {
				return nil, err
			}
			if !ok {
				return M{"client": id, "cancelled": true}, nil
			}
			force = true
		}
	}
	current, e := b.Syncer.Plan(id, b.Store.Snapshot(), restoring)
	if e != nil {
		return nil, e
	}
	result, e := b.Syncer.Execute(current, plan.Token, force)
	if e != nil {
		return nil, e
	}
	if id == "codex" {
		if e := b.Syncer.invalidateCodexCatalogCache(); e != nil {
			return nil, e
		}
	}
	result["requiresRestart"] = requiresRestart
	e = b.Store.Update(func(s *State) error {
		if restoring {
			delete(s.SyncStatus, id)
		} else {
			s.SyncStatus[id] = M{"time": result["time"], "dirty": false}
		}
		return nil
	})
	if e != nil {
		return nil, e
	}
	if restoring {
		result["message"] = "受管配置已恢复，保留其他修改；请重启客户端。"
	} else {
		result["message"] = "配置已合并同步，保留无关设置。请重新启动客户端。"
		if id == "codex" && !requiresRestart {
			result["message"] = "已同步在线模型目录；在 Codex 打开 /model 刷新并选择模型，无需重启。"
		}
	}
	b.emit()
	return result, nil
}
func (b *Backend) autoSync(ctx context.Context, ids []string) []M {
	results := []M{}
	if len(ids) == 0 {
		return results
	}
	b.mu.Lock()
	b.autoState = M{"running": true, "currentClient": "", "results": results}
	b.mu.Unlock()
	b.emit()
	defer func() {
		b.mu.Lock()
		b.autoState = M{"running": false, "currentClient": "", "results": results}
		b.mu.Unlock()
		b.emit()
	}()
	b.Scripts.Reconcile(b.Gateway.Running())
	for _, id := range ids {
		b.mu.Lock()
		b.autoState = M{"running": true, "currentClient": id, "results": results}
		b.mu.Unlock()
		b.emit()
		state := b.Store.Snapshot()
		restoring := len(Routes(state, id, "")) == 0
		if restoring {
			j, _, e := b.Syncer.readJournal(id)
			if e != nil {
				results = append(results, M{"client": id, "status": "error", "error": e.Error()})
				continue
			}
			if j == nil {
				b.Store.Update(func(s *State) error { delete(s.SyncStatus, id); return nil })
				continue
			}
		}
		result, e := b.syncClientWithPolicy(ctx, id, restoring, true)
		status := "synced"
		if restoring {
			status = "restored"
		}
		message := ""
		if e != nil {
			status = "error"
			message = e.Error()
		} else if result["cancelled"] == true {
			status = "cancelled"
			message = "配置同步已取消"
		}
		if message != "" {
			b.Store.Update(func(s *State) error {
				prior := s.SyncStatus[id]
				if prior == nil {
					prior = M{}
				}
				prior["dirty"] = true
				prior["lastError"] = message
				s.SyncStatus[id] = prior
				return nil
			})
		}
		results = append(results, M{"client": id, "status": status, "error": message, "message": result["message"], "requiresRestart": result["requiresRestart"]})
	}
	return results
}
func (b *Backend) checkProviders(ctx context.Context, ids []string) ([]M, error) {
	if len(ids) == 0 || len(ids) > 100 {
		return nil, errors.New("每次请选择 1–100 个供应商")
	}
	state := b.Store.Snapshot()
	providers := []Provider{}
	seen := map[string]bool{}
	for _, id := range ids {
		if seen[id] {
			continue
		}
		p, e := ProviderByID(state, id)
		if e != nil {
			return nil, e
		}
		if LoopbackURL(p.BaseURL, state.Port) {
			return nil, errors.New("上游不能指向本工具自身")
		}
		providers = append(providers, p)
		seen[id] = true
	}
	b.mu.Lock()
	for _, p := range providers {
		b.checks[p.ID] = M{"status": "queued", "checkedAt": nil}
	}
	b.mu.Unlock()
	b.emit()
	results := make([]M, len(providers))
	var wg sync.WaitGroup
	limit := make(chan struct{}, 3)
	for index, p := range providers {
		wg.Add(1)
		go func(index int, p Provider) {
			defer wg.Done()
			limit <- struct{}{}
			defer func() { <-limit }()
			b.mu.Lock()
			b.checks[p.ID] = M{"status": "checking"}
			b.mu.Unlock()
			b.emit()
			// 连通性测试只探测地址是否可达：任意 HTTP 响应都算可达，
			// 不拉取上游模型列表、不携带 Key，因此不支持模型目录的供应商也能通过。
			status, latencyMs, e := probeReachability(ctx, p.BaseURL, b.Network.Client(0), probeTimeout, probeRetries)
			result := M{"id": p.ID, "providerId": p.ID, "status": "success", "latencyMs": latencyMs, "checkedAt": Now(), "httpStatus": status, "error": nil}
			if e != nil {
				result["status"] = "error"
				result["httpStatus"] = nil
				result["error"] = SanitizeError(probeFailureMessage(e, probeTimeout))
			}
			results[index] = result
			b.mu.Lock()
			b.checks[p.ID] = result
			b.mu.Unlock()
			b.emit()
		}(index, p)
	}
	wg.Wait()
	return results, nil
}
func (b *Backend) deleteSessions(ctx context.Context, input M) (any, error) {
	selected, e := b.Sessions.Selected(input)
	if e != nil {
		return nil, e
	}
	plan, e := PlanSessionDeletion(ctx, b.Sessions.Paths, selected)
	if e != nil {
		return nil, e
	}
	details := []string{}
	related, cross := 0, 0
	for _, group := range plan.Groups {
		related += integer(group["related"])
		for _, raw := range arrayOf(group["directories"]) {
			d := object(raw)
			details = append(details, fmt.Sprintf("%s · %s：%d 个会话（关联 %d 个）", group["client"], d["directory"], integer(d["count"]), integer(d["related"])))
			if d["directoryKey"] != selected[0].DirectoryKey {
				cross += integer(d["related"])
			}
		}
	}
	text := fmt.Sprintf("永久删除所选 %d 个会话及 %d 个关联子会话，清理已识别的会话文件和索引，不经过回收站。", len(selected), related)
	warning := "确认后会重新核对会话身份与关联范围。被客户端独占的会话需关闭后重试；日志、索引或附件清理失败会单独提示。"
	if cross > 0 {
		warning = fmt.Sprintf("包含其他项目目录中的 %d 个关联子会话；项目源码保留。", cross) + warning
	}
	return b.confirm(ctx, M{"kind": "delete", "title": fmt.Sprintf("永久删除 %d 个会话？", len(selected)), "text": text, "warning": warning, "directory": selected[0].Directory, "groups": plan.Groups, "count": len(selected), "details": details, "detailsLabel": "查看涉及的项目目录", "confirmLabel": "永久删除"}, func(any) (any, error) { return b.Sessions.Delete(ctx, plan, b.Prompts.Progress) })
}
func (b *Backend) saveScript(ctx context.Context, input M) (any, error) {
	ids := []string{}
	for _, p := range b.Store.Snapshot().Providers {
		ids = append(ids, p.ID)
	}
	script, e := b.Registry.Prepare(ctx, input, ids)
	if e != nil {
		return nil, e
	}
	approved := ""
	if b.Registry.NeedsApproval(script) {
		answer, e := b.Prompts.Request(ctx, M{"kind": "trust", "title": "确认运行本地自定义脚本", "text": "允许「" + script.Name + "」作为所选供应商的代理脚本？", "details": []string{"绑定供应商：" + strings.Join(script.ProviderIDs, "、"), "代码 SHA-256：" + digest([]byte(script.Code))}, "warning": "脚本拥有本机 Node.js 文件和网络访问能力，并非安全沙箱。只运行你信任的代码。每个供应商独立实例，失败或暂停时不会绕过脚本。", "confirmLabel": "信任并启用"}, nil)
		if e != nil {
			return nil, e
		}
		if answer.Cancelled {
			return M{"cancelled": true}, nil
		}
		approved = scriptFingerprint(script)
	}
	result, e := b.Registry.Save(script, approved)
	if e != nil {
		return nil, e
	}
	if e = b.Scripts.Reconcile(b.Gateway.Running()); e != nil {
		result["warning"] = "脚本已保存，但实例未全部启动：" + e.Error()
	}
	b.emit()
	return result, nil
}
func (b *Backend) manageClient(ctx context.Context, id, operation string) (any, error) {
	if operation == "update" {
		return b.Clients.Update(ctx, id)
	}
	preview, e := b.Clients.Prepare(ctx, id, operation)
	if e != nil {
		return nil, e
	}
	app, _ := applicationInfo(id)
	verb := map[string]string{"install": "安装", "uninstall": "卸载", "update": "更新"}[operation]
	title := verb + " " + app.Label + "？"
	text := "官方 npm 包：" + preview.Plan.Package + "\n位置：" + preview.Plan.Prefix
	if operation != "uninstall" {
		text += "\n目标版本：" + preview.Version
	}
	warning := "确认后通过 npm 执行此操作，完成后核对实际安装位置与版本。正在运行的 CLI 不会被结束。"
	if operation == "uninstall" {
		warning = "只卸载已确认的 npm 包与启动入口。会话文件和用户配置保留。"
	}
	return b.confirm(ctx, M{"kind": operation, "title": title, "text": text, "warning": warning, "confirmLabel": "开始" + verb}, func(any) (any, error) {
		b.Prompts.Progress(map[string]string{"install": "installing", "uninstall": "uninstalling", "update": "updating"}[operation])
		return b.Clients.Execute(ctx, preview)
	})
}
func (b *Backend) updateAll(ctx context.Context) (any, error) {
	_, updates, _, _, _ := b.Clients.Snapshot()
	targets := []string{}
	for _, app := range Applications {
		u := updates[app.ID]
		if u["canUpdate"] == true && slices.Contains([]string{"available", "error"}, str(u["status"])) {
			targets = append(targets, app.ID)
		}
	}
	if len(targets) == 0 {
		return nil, errors.New("没有可在应用内升级的客户端，请先检查更新")
	}
	results := []M{}
	updated, failed := 0, 0
	for index, id := range targets {
		b.Clients.mu.Lock()
		b.Clients.Batch = M{"running": true, "targets": targets, "total": len(targets), "completed": index, "currentClient": id, "results": results}
		b.Clients.mu.Unlock()
		b.emit()
		_, e := b.Clients.Update(ctx, id)
		r := M{"client": id, "updated": e == nil}
		if e != nil {
			r["error"] = e.Error()
			failed++
		} else {
			updated++
		}
		results = append(results, r)
	}
	b.Clients.mu.Lock()
	b.Clients.Batch = M{"running": false, "targets": targets, "total": len(targets), "completed": len(targets), "results": results}
	b.Clients.mu.Unlock()
	b.emit()
	return M{"updated": updated, "failed": failed, "results": results}, nil
}
func (b *Backend) importProviders(ctx context.Context) (any, error) {
	selection, e := b.pick(ctx, "导入供应商（JSON，包含 Key）", "open", []string{"json"}, "", 4<<20)
	if e != nil {
		return nil, e
	}
	if selection == nil {
		return M{"cancelled": true, "count": 0}, nil
	}
	var raw any
	if json.Unmarshal([]byte(strings.TrimPrefix(string(selection.Data), "\ufeff")), &raw) != nil {
		return nil, errors.New("导入文件不是有效 JSON，未导入")
	}
	items, ok := raw.([]any)
	if !ok {
		items, ok = object(raw)["providers"].([]any)
	}
	if !ok || len(items) > 100 {
		return nil, errors.New("导入需为供应商数组，最多 100 个")
	}
	providers := []Provider{}
	state := b.Store.Snapshot()
	names := map[string]bool{}
	for _, p := range state.Providers {
		if err := validateKeyRoutes(p); err != nil {
			return nil, err
		}
		names[strings.ToLower(p.Name)] = true
	}
	for _, raw := range items {
		input := object(raw)
		p, e := PrepareProvider(input, nil)
		if e != nil {
			return nil, e
		}
		if LoopbackURL(p.BaseURL, state.Port) {
			return nil, errors.New("上游不能指向网关自身")
		}
		keys, e := b.providerKeySet(input, nil)
		if e != nil {
			return nil, e
		}
		if len(keys) == 0 {
			return nil, errors.New("供应商 " + p.Name + " 缺少 API Key，未导入任何供应商")
		}
		if e := importCatalogScopes(&p, keys, input); e != nil {
			return nil, e
		}
		for i, key := range keys {
			p.KeyRefs = append(p.KeyRefs, KeyRef{ID: key.id, Label: key.label, Legacy: key.legacy})
			cipher, e := b.Store.Encrypt(key.plain)
			if e != nil {
				return nil, e
			}
			if i == 0 {
				p.Secret = cipher
			} else {
				p.KeyCiphers = append(p.KeyCiphers, cipher)
			}
		}
		if e := validateKeyRoutes(p); e != nil {
			return nil, e
		}
		if names[strings.ToLower(p.Name)] {
			return nil, errors.New("名称重复，未导入任何供应商")
		}
		names[strings.ToLower(p.Name)] = true
		providers = append(providers, p)
	}
	e = b.Store.Update(func(s *State) error { s.Providers = append(s.Providers, providers...); return nil })
	b.emit()
	return M{"count": len(providers)}, e
}
