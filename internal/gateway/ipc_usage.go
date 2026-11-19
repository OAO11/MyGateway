package gateway

import (
	context "context"
	errors "errors"
	fmt "fmt"
)

func (b *Backend) invokeUsage(ctx context.Context, method string, payload any, input M) (any, error) {
	switch method {
	case "usageQuery":
		names := map[string]string{}
		for _, p := range b.Store.routingSnapshot().Providers {
			names[p.ID] = p.Name
		}
		return b.Usage.queryNamed(input, names)
	case "exportUsage":
		return b.exportUsage(ctx, input)
	case "deleteGlobalLogs":
		ids := stringsOf(payload)
		if _, e := b.Usage.Delete(ids, false); e != nil {
			return nil, e
		}
		return b.confirm(ctx, M{"kind": "delete", "title": fmt.Sprintf("删除 %d 条日志？", len(ids)), "text": "会从本地永久删除所选请求记录，不经过回收站，无法撤销。", "warning": "全局日志与用量统计共用这些记录，删除后请求数、Token 和趋势统计会同步减少。", "count": len(ids), "details": ids, "detailsLabel": "查看将删除的请求 ID", "confirmLabel": "永久删除"}, func(any) (any, error) {
			b.Prompts.Progress("deleting")
			r, e := b.Usage.Delete(ids, true)
			b.emit()
			return r, e
		})
	default:
		return nil, errors.New("未知操作：" + method)
	}
}
