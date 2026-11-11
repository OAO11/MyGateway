package gateway

import (
	"context"
	"fmt"
)

// Preflight every managed file before stopping. A conflict leaves the listener
// available so the user can resolve it with the existing restore action.
func (b *Backend) toggleGateway(ctx context.Context) (M, error) {
	results := []M{}
	if b.Gateway.Running() {
		state := b.Store.Snapshot()
		plans := []*ConfigPlan{}
		for _, id := range RoutingClients {
			journal, _, err := b.Syncer.readJournal(id)
			if err != nil {
				return nil, err
			}
			if journal == nil {
				continue
			}
			plan, err := b.Syncer.Plan(id, state, true)
			if err != nil {
				return nil, err
			}
			if len(plan.Conflicts) > 0 {
				return nil, fmt.Errorf("%s 配置有外部修改，请先在客户端页恢复或合并配置，再停止网关", id)
			}
			plans = append(plans, plan)
		}
		for _, plan := range plans {
			if _, err := b.Syncer.Execute(plan, plan.Token, false); err != nil {
				return nil, err
			}
			if err := b.Store.Update(func(s *State) error {
				s.SyncStatus[plan.Client] = M{"suspended": true, "dirty": true, "time": Now()}
				return nil
			}); err != nil {
				return nil, err
			}
			if plan.Client == "codex" {
				if err := b.Syncer.invalidateCodexCatalogCache(); err != nil {
					return nil, err
				}
			}
			results = append(results, M{"client": plan.Client, "status": "restored"})
		}
		if err := b.Gateway.Stop(); err != nil {
			return nil, err
		}
	} else {
		if err := b.Gateway.Start(b.Store.Snapshot().Port); err != nil {
			return nil, err
		}
		results = b.resumeGatewayClients(ctx)
	}
	err := b.Scripts.Reconcile(b.Gateway.Running())
	b.mu.Lock()
	b.lastError = ""
	if err != nil {
		b.lastError = err.Error()
	}
	b.mu.Unlock()
	b.emit()
	message := "网关已启动"
	if len(results) > 0 {
		message += "，已重新应用客户端接入配置"
	}
	for _, result := range results {
		if result["status"] == "error" || result["status"] == "cancelled" {
			message = "网关已启动，部分客户端同步未完成"
			break
		}
	}
	if !b.Gateway.Running() {
		message = "网关已停止，已恢复客户端原配置；已运行的客户端需重新加载配置"
	}
	return M{"running": b.Gateway.Running(), "autoSync": results, "message": message}, err
}
func (b *Backend) resumeGatewayClients(ctx context.Context) []M {
	ids := []string{}
	for _, id := range RoutingClients {
		if b.Store.Snapshot().SyncStatus[id]["suspended"] == true {
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		return []M{}
	}
	return b.autoSync(ctx, ids)
}
