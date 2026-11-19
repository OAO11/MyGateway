package gateway

import (
	"fmt"
	"slices"
	"strings"
)

// Only bounded, comparable level names belong in the evidence fields. Never log
// arbitrary provider strings, token budgets, generated text or configured defaults as client intent.
func knownEffort(v any) string {
	s, ok := v.(string)
	if !ok || len(s) > 32 {
		return ""
	}
	s = strings.ToLower(strings.TrimSpace(s))
	if slices.Contains(reasoningLevels, s) {
		return s
	}
	return ""
}

// Inspect response metadata only, not output, deltas, usage or echoed errors.
// A final event supersedes provisional metadata; conflicting peers are inconclusive.
func (p *UsageParser) observeEffort(m M, kind string) {
	scope := m
	priority := 1
	switch p.protocol {
	case "responses":
		if p.SSE && kind != "" && kind != "response.created" && kind != "response.in_progress" && kind != "response.completed" {
			return
		}
		if nested, ok := m["response"].(M); ok {
			scope = nested
		}
		if kind == "response.completed" {
			priority = 2
		}
	case "messages":
		if p.SSE && kind != "message_start" && kind != "message_delta" && kind != "message_stop" {
			return
		}
		if kind == "message_start" {
			scope = object(m["message"])
		}
		if kind == "message_stop" {
			priority = 2
		}
	case "chat":
	default:
		return
	}
	if scope["error"] != nil || scope["status"] == "failed" || scope["status"] == "incomplete" {
		return
	}
	value, present := object(scope["reasoning"])["effort"]
	if !present && p.protocol == "chat" {
		value, present = scope["reasoning_effort"]
	}
	if !present && p.protocol == "messages" {
		value, present = object(scope["output_config"])["effort"]
	}
	if !present || priority < p.effortPriority {
		return
	}
	level := knownEffort(value)
	if priority == p.effortPriority && p.reportedEffort != level {
		level = ""
	}
	p.reportedEffort, p.effortPriority = level, priority
}

// Codex treats lowercase ultra as a local alias and rewrites it before sending.
// Uppercase ULTRA is a custom effort, which the gateway canonicalizes on the wire.
func codexEffort(level any) any {
	if level == "ultra" {
		return "ULTRA"
	}
	return level
}

// prepareReasoning preserves explicit client choices. A configured default only
// fills an absent value; it never disguises a high request as ultra in the log.
func prepareReasoning(body M, protocol string, model Model) error {
	var field M
	var key string
	switch protocol {
	case "responses":
		field, key = object(body["reasoning"]), "effort"
	case "chat":
		field, key = body, "reasoning_effort"
	case "messages":
		field, key = object(body["output_config"]), "effort"
	default:
		return nil
	}
	raw, explicit := field[key]
	if !explicit || raw == nil {
		// An explicit token budget / disabled thinking is already a client choice.
		if protocol == "messages" && body["thinking"] != nil {
			return nil
		}
		if model.ReasoningDefault == "" || model.ReasoningDefault == "auto" {
			return nil
		}
		raw = model.ReasoningDefault
	}
	level, ok := raw.(string)
	if !ok {
		return fmt.Errorf("思考强度必须是字符串")
	}
	level = strings.ToLower(strings.TrimSpace(level))
	if !slices.Contains(reasoningLevels, level) {
		return fmt.Errorf("未知思考强度 %q，不会自动降级", level)
	}
	if len(model.ReasoningLevels) > 0 && !slices.Contains(model.ReasoningLevels, level) {
		return fmt.Errorf("模型未配置思考强度 %s，不会自动降级", strings.ToUpper(level))
	}
	field[key] = level
	switch protocol {
	case "responses":
		body["reasoning"] = field
	case "messages":
		body["output_config"] = field
	}
	return nil
}

func openCodeEffort(protocol, level string) M {
	if protocol == "messages" {
		return M{"effort": level}
	}
	return M{"reasoningEffort": level}
}

// Claude and Pi cannot expose every upstream effort as a native picker value.
// Fixed entries let users explicitly select such efforts without mapping them
// to a different level. Base routes keep respecting native client selections.
func clientModelRoutes(state State, client, pid string) []Route {
	base := Routes(state, client, pid)
	out := append([]Route(nil), base...)
	for _, r := range base {
		for _, level := range r.Model.ReasoningLevels {
			if client != "claude" && !(client == "pi" && level == "ultra") {
				continue
			}
			fixed := r
			fixed.ID = r.ID + "?effort=" + level
			fixed.Label = r.Label + " · " + strings.ToUpper(level)
			fixed.FixedEffort = level
			out = append(out, fixed)
		}
	}
	return out
}
func applyFixedEffort(body M, protocol, level string) {
	switch protocol {
	case "responses":
		r := object(body["reasoning"])
		r["effort"] = level
		body["reasoning"] = r
	case "chat":
		body["reasoning_effort"] = level
	case "messages":
		r := object(body["output_config"])
		r["effort"] = level
		body["output_config"] = r
		// Explicit fixed selection supersedes a client's inherited token budget.
		if level == "none" {
			body["thinking"] = M{"type": "disabled"}
		} else {
			body["thinking"] = M{"type": "adaptive"}
		}
	}
}
