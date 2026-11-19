package gateway

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
)

var previewRoute = regexp.MustCompile(`^p_[a-f0-9]{12}/[a-zA-Z0-9_./:\[\]-]{1,160}$`)

type configChange struct {
	File   string `json:"file"`
	Field  string `json:"field"`
	Kind   string `json:"kind"`
	Before string `json:"before"`
	After  string `json:"after"`
}

func (c configChange) summary() string {
	return fmt.Sprintf("%s · %s：%s → %s", c.File, c.Field, c.Before, c.After)
}

func previewChange(path string, keys []string, a, b configField) configChange {
	field := strings.Join(keys, ".")
	if field == "" {
		field = "模型目录"
	}
	// Values are explicitly allowlisted. Credential helpers, URLs, environment blocks and nested objects never reach the renderer.
	show := func(f configField) string {
		if !f.Exists {
			return "未设置"
		}
		switch field {
		case "model", "defaultModel", "model_reasoning_effort", "model_context_window", "model_auto_compact_token_limit", "model_supports_reasoning_summaries", "autoCompactEnabled", "model_provider", "autoupdate", "compaction.auto", "compaction.enabled", "retry.enabled", "retry.maxRetries":
			switch v := f.Value.(type) {
			case bool, int, int64, float64:
				return fmt.Sprint(v)
			case string:
				level := strings.ToLower(strings.TrimSpace(v))
				if field == "model_reasoning_effort" && (slices.Contains(reasoningLevels, level) || level == "auto") {
					return strings.TrimSpace(v)
				}
				if (field == "model" || field == "defaultModel") && previewRoute.MatchString(v) && !strings.Contains(v, "://") || field == "model_provider" && v == "my_gateway" {
					return SanitizeError(v)
				}
			}
		}
		return "已设置（内容隐藏）"
	}
	kind := "update"
	if !a.Exists {
		kind = "add"
	} else if !b.Exists {
		kind = "remove"
	}
	return configChange{File: path, Field: field, Kind: kind, Before: show(a), After: show(b)}
}

type approvedPlanContext struct{}

func (b *Backend) draftPlan(in M) (*ConfigPlan, error) {
	s := b.Store.Snapshot()
	id := str(in["client"])
	if !slices.Contains(RoutingClients, id) {
		return nil, errors.New("未知客户端")
	}
	var c Client
	if e := decode(in, &c); e != nil {
		return nil, e
	}
	if id == "opencode" {
		c.Mode = "providers"
	} else if c.Mode != "direct" && c.Mode != "aggregate" {
		return nil, errors.New("接入模式无效")
	}
	if e := applyClientSelection(&s, id, c, in["modelIds"] != nil); e != nil {
		return nil, e
	}
	restoring := len(Routes(s, id, "")) == 0
	if restoring {
		j, _, e := b.Syncer.readJournal(id)
		if e != nil || j == nil {
			return nil, e
		}
	}
	return b.Syncer.Plan(id, s, restoring)
}
func (b *Backend) prepareClientSave(ctx context.Context, in M) (context.Context, bool, error) {
	p, e := b.draftPlan(in)
	if e != nil || p == nil {
		return ctx, false, e
	}
	if len(p.Conflicts) > 0 {
		ok, e := b.confirmConfigPlan(ctx, p)
		if e != nil || !ok {
			return ctx, !ok, e
		}
	}
	return context.WithValue(ctx, approvedPlanContext{}, p.Token), false, nil
}
func (b *Backend) confirmConfigPlan(ctx context.Context, p *ConfigPlan) (bool, error) {
	details := []string{}
	for _, v := range p.Conflicts {
		details = append(details, str(v["summary"]))
	}
	r, e := b.Prompts.Request(ctx, M{"kind": "config", "title": "受管配置已被其他工具修改", "text": "取消将保留外部修改；确认将先备份再写入下列字段。", "details": details, "detailsLabel": "查看文件和字段差异", "confirmLabel": "备份并覆盖"}, nil)
	return !r.Cancelled && e == nil, e
}
