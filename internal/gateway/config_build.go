package gateway

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/pelletier/go-toml/v2"
	"github.com/tailscale/hujson"
)

type ClientPaths map[string]string

func ResolveClientPaths(home string, env func(string) string) ClientPaths {
	val := func(key, fallback string) string {
		if v := env(key); v != "" {
			return v
		}
		return fallback
	}
	ch := val("CODEX_HOME", filepath.Join(home, ".codex"))
	cl := val("CLAUDE_CONFIG_DIR", filepath.Join(home, ".claude"))
	pi := val("PI_CODING_AGENT_DIR", filepath.Join(home, ".pi", "agent"))
	op := filepath.Join(val("XDG_CONFIG_HOME", filepath.Join(home, ".config")), "opencode", "opencode.json")
	if _, e := os.Stat(op + "c"); e == nil {
		op += "c"
	}
	return ClientPaths{"codex": filepath.Join(ch, "config.toml"), "codexCatalog": filepath.Join(ch, "my-gateway-models.json"), "claude": filepath.Join(cl, "settings.json"), "opencode": val("OPENCODE_CONFIG", op), "pi": filepath.Join(pi, "settings.json"), "piModels": filepath.Join(pi, "models.json")}
}
func parseConfig(data []byte, format string) (M, error) {
	m := M{}
	if len(data) == 0 {
		return m, nil
	}
	data = []byte(strings.TrimPrefix(string(data), "\ufeff"))
	var e error
	if format == "toml" {
		e = toml.Unmarshal(data, &m)
	} else {
		var b []byte
		b, e = hujson.Standardize(slices.Clone(data))
		if e == nil {
			e = json.Unmarshal(b, &m)
		}
	}
	if e != nil || m == nil {
		return nil, errors.New("配置文件不是有效的 " + format + " 对象，未修改原文件")
	}
	return m, nil
}
func child(parent M, key string) (M, error) {
	if parent[key] == nil {
		v := M{}
		parent[key] = v
		return v, nil
	}
	m, ok := parent[key].(map[string]any)
	if !ok {
		return nil, fmt.Errorf("配置字段 %s 必须是对象，未修改原文件", key)
	}
	return m, nil
}
func budget(m Model) int { ctx, input, _ := ModelLimits(m); return min(input, ctx*90/100) }

var claudeFamily = regexp.MustCompile(`(?i)claude-(opus|sonnet|haiku|fable|mythos)([-./]|$)|^(opus|sonnet|haiku|fable|mythos)(\[1m\])?$`)
var gatewayID = regexp.MustCompile(`^p_[a-f0-9]{12}/`)
var claudeEnv = regexp.MustCompile(`^(ANTHROPIC_(BASE_URL|AUTH_TOKEN|API_KEY|MODEL|SMALL_FAST_MODEL|DEFAULT_.*_MODEL(_NAME)?|CUSTOM_HEADERS|CUSTOM_MODEL_OPTION.*)|CLAUDE_CODE_USE_.*|CLAUDE_CODE_(MAX_CONTEXT_TOKENS|MAX_RETRIES|DISABLE_1M_CONTEXT|DISABLE_NONESSENTIAL_TRAFFIC|ENABLE_GATEWAY_MODEL_DISCOVERY|AUTO_COMPACT_WINDOW|DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT)|NO_PROXY|no_proxy|DISABLE_AUTOUPDATER|DISABLE_AUTO_COMPACT|DISABLE_COMPACT|CLAUDE_AUTOCOMPACT_PCT_OVERRIDE)$`)

func claudeModel(r Route) string {
	ctx, _, _ := ModelLimits(r.Model)
	if ctx >= 1000000 && !strings.HasSuffix(strings.ToLower(r.ID), "[1m]") {
		return r.ID + "[1m]"
	}
	return r.ID
}
func piProvider(r Route) string {
	return "my-gateway-" + r.Provider.ID + "-" + ClientProtocol("pi", r.Provider, r.Model)
}
func configFileKeys(client string) []string {
	switch client {
	case "codex":
		return []string{"codexCatalog", "codex"}
	case "pi":
		return []string{"piModels", "pi"}
	default:
		return []string{client}
	}
}
func BuildClientConfig(client string, state State, paths ClientPaths, current map[string]M) (map[string]M, error) {
	if !slices.Contains(RoutingClients, client) {
		return nil, errors.New("未知客户端")
	}
	rows := clientModelRoutes(state, client, "")
	if len(rows) == 0 {
		return nil, errors.New("此客户端没有可用模型，请先选择供应商与模型")
	}
	selected := rows[0]
	for _, r := range rows {
		if r.ID == state.Clients[client].DefaultModel {
			selected = r
			break
		}
	}
	if def := selected.Model.ReasoningDefault; def != "" && def != "auto" {
		for _, r := range rows {
			if r.ID == selected.ID+"?effort="+def {
				selected = r
				break
			}
		}
	}
	root := fmt.Sprintf("http://127.0.0.1:%d", state.Port)
	out := map[string]M{}
	for _, key := range configFileKeys(client) {
		out[key] = cloneConfig(current[key])
		if out[key] == nil {
			out[key] = M{}
		}
	}
	c := out[client]
	switch client {
	case "codex":
		c["model_provider"] = "my_gateway"
		c["model"] = selected.ID
		// A startup-only catalog overrides live discovery in Codex.
		delete(c, "model_catalog_json")
		for _, k := range []string{"model_context_window", "model_auto_compact_token_limit", "model_auto_compact_token_limit_scope", "model_supports_reasoning_summaries", "model_reasoning_effort", "model_reasoning_summary", "model_verbosity"} {
			delete(c, k)
		}
		providers, e := child(c, "model_providers")
		if e != nil {
			return nil, e
		}
		providers["my_gateway"] = M{"name": "My Gateway", "base_url": root + "/codex/v1", "wire_api": "responses", "requires_openai_auth": false, "experimental_bearer_token": state.GatewayToken, "model_catalog_url": root + "/codex/v1/models", "request_max_retries": 15, "stream_max_retries": 15, "supports_websockets": false}
		out["codexCatalog"] = CodexCatalog(state)
		if e := ValidateCatalog(out["codexCatalog"]); e != nil {
			return nil, e
		}
	case "claude":
		env, e := child(c, "env")
		if e != nil {
			return nil, e
		}
		noProxy := func(v string) string {
			items := strings.Split(v, ",")
			for _, s := range []string{"127.0.0.1", "localhost"} {
				if !slices.Contains(items, s) {
					items = append(items, s)
				}
			}
			return strings.Trim(strings.Join(items, ","), ",")
		}
		np, npLower := str(env["NO_PROXY"]), str(env["no_proxy"])
		for k := range env {
			if claudeEnv.MatchString(k) {
				delete(env, k)
			}
		}
		def := claudeModel(selected)
		unknown := 200000
		found := false
		for _, r := range rows {
			ctx, _, _ := ModelLimits(r.Model)
			if ctx < 1000000 && !claudeFamily.MatchString(r.Model.ID) {
				if !found || ctx < unknown {
					unknown = ctx
					found = true
				}
			}
		}
		for k, v := range (M{"ANTHROPIC_BASE_URL": root + "/claude", "ANTHROPIC_AUTH_TOKEN": state.GatewayToken, "ANTHROPIC_DEFAULT_OPUS_MODEL": def, "ANTHROPIC_DEFAULT_SONNET_MODEL": def, "ANTHROPIC_DEFAULT_HAIKU_MODEL": def, "ANTHROPIC_DEFAULT_FABLE_MODEL": def, "ANTHROPIC_SMALL_FAST_MODEL": def, "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1", "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY": "0", "CLAUDE_CODE_DISABLE_1M_CONTEXT": "0", "DISABLE_AUTOUPDATER": "1", "DISABLE_AUTO_COMPACT": "0", "DISABLE_COMPACT": "0", "CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT": "0", "CLAUDE_CODE_MAX_CONTEXT_TOKENS": fmt.Sprint(unknown), "CLAUDE_CODE_MAX_RETRIES": "15", "NO_PROXY": noProxy(np), "no_proxy": noProxy(npLower)}) {
			env[k] = v
		}
		c["model"] = def
		c["autoCompactEnabled"] = true
		for _, k := range []string{"apiKeyHelper", "modelOverrides", "autoCompactWindow"} {
			delete(c, k)
		}
		options := []M{}
		models := []string{}
		settings, e := child(c, "modelSettings")
		if e != nil {
			return nil, e
		}
		requested := M{}
		for _, row := range rows {
			requested[row.ID] = M{}
		}
		managed := managedClaudeCompactionIDs(M{"modelSettings": settings}, M{"modelSettings": requested})
		for k, v := range settings {
			if slices.Contains(managed, k) {
				m, ok := v.(M)
				if !ok {
					return nil, errors.New("Claude 模型设置无效")
				}
				delete(m, "autoCompactWindow")
				if len(m) == 0 {
					delete(settings, k)
				}
			}
		}
		for _, r := range rows {
			ctx, _, _ := ModelLimits(r.Model)
			models = append(models, claudeModel(r))
			options = append(options, M{"model": claudeModel(r), "label": r.Label, "description": fmt.Sprintf("固定路由 · %dK（需上游支持）", ctx/1000)})
			native := unknown
			if claudeFamily.MatchString(r.Model.ID) {
				native = 200000
			}
			if ctx >= 1000000 || strings.Contains(strings.ToLower(r.Model.ID), "[1m]") || slices.Contains(nativeClaude1M, claudeCanonicalID(r.Model.ID)) {
				native = 1000000
			}
			m, e := child(settings, r.ID)
			if e != nil {
				return nil, e
			}
			m["autoCompactWindow"] = max(100000, min(1000000, min(budget(r.Model), native*90/100)))
		}
		c["availableModels"] = models
		c["modelPicker"] = M{"replaceBuiltInOptions": true, "options": options}
	case "opencode":
		providers, e := child(c, "provider")
		if e != nil {
			return nil, e
		}
		for k := range providers {
			if strings.HasPrefix(k, "my-gateway-") {
				delete(providers, k)
			}
		}
		for _, r := range rows {
			protocol := ClientProtocol(client, r.Provider, r.Model)
			key := "my-gateway-" + r.Provider.ID + "-" + protocol
			if list, ok := c["enabled_providers"]; ok && !slices.Contains(stringsOf(list), key) {
				return nil, errors.New("OpenCode enabled_providers 限制阻止网关供应商，请先解除冲突")
			}
			if slices.Contains(stringsOf(c["disabled_providers"]), key) {
				return nil, errors.New("OpenCode disabled_providers 禁用了网关供应商")
			}
			if providers[key] == nil {
				providers[key] = M{"name": r.Provider.Name, "npm": map[string]string{"responses": "@ai-sdk/openai", "chat": "@ai-sdk/openai-compatible", "messages": "@ai-sdk/anthropic"}[protocol], "options": M{"baseURL": root + "/opencode/" + r.Provider.ID + "/v1", "apiKey": state.GatewayToken}, "models": M{}}
			}
			ctx, _, output := ModelLimits(r.Model)
			variants := M{}
			for _, level := range r.Model.ReasoningLevels {
				variants[level] = openCodeEffort(protocol, level)
			}
			model := M{"id": r.ID, "name": r.Label, "limit": M{"context": ctx, "input": budget(r.Model), "output": output}, "variants": variants}
			if def := r.Model.ReasoningDefault; def != "" && def != "auto" {
				model["options"] = openCodeEffort(protocol, def)
			}
			object(object(providers[key])["models"])[r.ID] = model
		}
		c["model"] = "my-gateway-" + selected.Provider.ID + "-" + selected.Model.OpenCodeProtocol + "/" + selected.ID
		c["autoupdate"] = false
		comp, e := child(c, "compaction")
		if e != nil {
			return nil, e
		}
		comp["auto"] = true
		comp["reserved"] = 0
		delete(comp, "buffer")
	case "pi":
		retry, e := child(c, "retry")
		if e != nil {
			return nil, e
		}
		retry["enabled"] = true
		retry["maxRetries"] = 15
		providers, e := child(out["piModels"], "providers")
		if e != nil {
			return nil, e
		}
		comp, e := child(c, "compaction")
		if e != nil {
			return nil, e
		}
		overrides, e := child(comp, "modelOverrides")
		if e != nil {
			return nil, e
		}
		levels, e := child(c, "modelThinkingLevels")
		if e != nil {
			return nil, e
		}
		for _, obj := range []M{providers, overrides, levels} {
			for k := range obj {
				if strings.HasPrefix(k, "my-gateway-p_") {
					delete(obj, k)
				}
			}
		}
		enabled := []string{}
		for _, r := range rows {
			id := piProvider(r)
			key := id + "/" + r.ID
			protocol := ClientProtocol(client, r.Provider, r.Model)
			suffix := "/v1"
			if protocol == "messages" {
				suffix = ""
			}
			if providers[id] == nil {
				providers[id] = M{"name": r.Provider.Name, "baseUrl": root + "/pi" + suffix, "api": map[string]string{"responses": "openai-responses", "messages": "anthropic-messages", "chat": "openai-completions"}[protocol], "apiKey": state.GatewayToken, "authHeader": true, "models": []M{}}
			}
			thinking := M{}
			reasoning := false
			for _, level := range []string{"off", "minimal", "low", "medium", "high", "xhigh", "max"} {
				adv := level
				if adv == "off" {
					adv = "none"
				}
				thinking[level] = nil
				if slices.Contains(r.Model.ReasoningLevels, adv) {
					thinking[level] = adv
					if adv != "none" {
						reasoning = true
					}
				}
			}
			ctx, _, output := ModelLimits(r.Model)
			p := object(providers[id])
			p["models"] = append(p["models"].([]M), M{"id": r.ID, "name": r.Label, "reasoning": reasoning, "input": r.Model.InputModalities, "contextWindow": ctx, "maxTokens": output, "thinkingLevelMap": thinking})
			def := r.Model.ReasoningDefault
			if def == "none" {
				def = "off"
			}
			if thinking[def] != nil {
				levels[key] = def
			}
			b := budget(r.Model)
			overrides[key] = M{"reserveTokens": ctx - b, "keepRecentTokens": min(20000, b/2)}
			enabled = append(enabled, key)
		}
		c["defaultProvider"] = piProvider(selected)
		c["defaultModel"] = selected.ID
		c["enabledModels"] = enabled
		comp["enabled"] = true
	}
	return out, nil
}
