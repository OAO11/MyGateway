package gateway

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
)

type ScriptRouter interface {
	Target(context.Context, Provider, string, string, http.Header) (string, http.Header, func(), error)
	Bound(string) bool
}
type Gateway struct {
	store     *Store
	usage     *UsageDB
	mu        sync.Mutex
	lifecycle sync.Mutex
	inflight  sync.WaitGroup
	stopping  bool
	servers   map[*http.Server]context.CancelFunc
	server    *http.Server
	cancel    context.CancelFunc
	port      int
	client    *http.Client
	Scripts   ScriptRouter
	OnChange  func()
}

func NewGateway(store *Store, usage *UsageDB) *Gateway {
	return &Gateway{store: store, usage: usage, client: NewNetwork(store).Client(0)}
}
func (g *Gateway) Running() bool { g.mu.Lock(); defer g.mu.Unlock(); return g.server != nil }
func (g *Gateway) Start(port int) error {
	g.lifecycle.Lock()
	defer g.lifecycle.Unlock()
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.server != nil {
		return nil
	}
	return g.startLocked(port)
}
func (g *Gateway) startLocked(port int) error {
	ln, e := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if e != nil {
		return e
	}
	ctx, cancel := context.WithCancel(context.Background())
	server := &http.Server{Handler: g, ReadHeaderTimeout: 15 * time.Second, MaxHeaderBytes: 1 << 20, BaseContext: func(net.Listener) context.Context { return ctx }}
	g.stopping = false
	if g.servers == nil {
		g.servers = map[*http.Server]context.CancelFunc{}
	}
	g.servers[server] = cancel
	g.server = server
	g.cancel = cancel
	g.port = ln.Addr().(*net.TCPAddr).Port
	go server.Serve(ln)
	return nil
}
func (g *Gateway) Stop() error {
	g.lifecycle.Lock()
	defer g.lifecycle.Unlock()
	g.mu.Lock()
	g.stopping = true
	servers := g.servers
	g.servers = map[*http.Server]context.CancelFunc{}
	g.server = nil
	g.mu.Unlock()
	errs := []error{}
	for server, cancel := range servers {
		cancel()
		if e := server.Close(); e != nil {
			errs = append(errs, e)
		}
	}
	g.inflight.Wait()
	g.client.CloseIdleConnections()
	return errors.Join(errs...)
}
func (g *Gateway) Rebind(port int, persist func() error) error {
	g.lifecycle.Lock()
	defer g.lifecycle.Unlock()
	g.mu.Lock()
	old, cancel, oldPort, wasStopping := g.server, g.cancel, g.port, g.stopping
	if e := g.startLocked(port); e != nil {
		g.mu.Unlock()
		return e
	}
	if e := persist(); e != nil {
		g.cancel()
		g.server.Close()
		delete(g.servers, g.server)
		g.stopping = wasStopping
		g.server, g.cancel, g.port = old, cancel, oldPort
		g.mu.Unlock()
		return e
	}
	g.mu.Unlock()
	if old != nil {
		go func() {
			ctx, done := context.WithTimeout(context.Background(), 5*time.Minute)
			defer done()
			if e := old.Shutdown(ctx); e != nil {
				_ = old.Close()
			}
			cancel()
			g.mu.Lock()
			delete(g.servers, old)
			g.mu.Unlock()
		}()
	}
	return nil
}
func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func failHTTP(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, M{"error": M{"type": "gateway_error", "message": msg}})
}
func AuthHeaders(p Provider, key string) http.Header {
	h := http.Header{}
	if p.AuthMode == "x-api-key" {
		h.Set("x-api-key", key)
	} else {
		h.Set("Authorization", "Bearer "+key)
	}
	return h
}
func (g *Gateway) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	g.mu.Lock()
	if g.stopping {
		g.mu.Unlock()
		failHTTP(w, 503, "网关已停止")
		return
	}
	g.inflight.Add(1)
	g.mu.Unlock()
	defer g.inflight.Done()
	state := g.store.routingSnapshot()

	authorized := func() bool {
		if req.Header.Get("Origin") != "" {
			failHTTP(w, 403, "不允许浏览器跨源访问网关")
			return false
		}
		token := strings.TrimPrefix(req.Header.Get("Authorization"), "Bearer ")
		if token == "" {
			token = req.Header.Get("x-api-key")
		}
		if subtle.ConstantTimeCompare([]byte(token), []byte(state.GatewayToken)) != 1 {
			failHTTP(w, 401, "本地网关凭据无效")
			return false
		}
		return true
	}
	parts := strings.Split(strings.Trim(req.URL.Path, "/"), "/")
	if len(parts) < 3 || !slices.Contains(RoutingClients, parts[0]) {
		failHTTP(w, 404, "不支持的网关路径")
		return
	}
	client, pid, v1 := parts[0], "", 1
	if client == "opencode" {
		if len(parts) < 4 {
			failHTTP(w, 404, "缺少供应商路径")
			return
		}
		pid = parts[1]
		v1 = 2
	}
	if parts[v1] != "v1" {
		failHTTP(w, 404, "不支持的网关路径")
		return
	}
	endpoint := strings.Join(parts[v1+1:], "/")
	if req.Method == "GET" && endpoint == "models" {
		if !authorized() {
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		if client == "codex" {
			catalog := CodexCatalog(state)
			if e := ValidateCatalog(catalog); e != nil {
				failHTTP(w, 400, e.Error())
				return
			}
			encoded, _ := json.Marshal(catalog)
			w.Header().Set("ETag", `"my-gateway-`+digest(encoded)+`"`)
			writeJSON(w, 200, catalog)
			return
		}
		rows := []M{}
		for _, r := range clientModelRoutes(state, client, pid) {
			rows = append(rows, M{"id": r.ID, "object": "model", "display_name": r.Label, "description": "固定路由到 " + r.Provider.Name})
		}
		writeJSON(w, 200, M{"object": "list", "data": rows, "has_more": false})
		return
	}
	protocol := ""
	switch endpoint {
	case "responses", "responses/compact":
		protocol = "responses"
	case "messages", "messages/count_tokens":
		protocol = "messages"
	case "chat/completions":
		protocol = "chat"
	}
	if req.Method != "POST" || protocol == "" {
		failHTTP(w, 404, "此接口不在原生转发范围内")
		return
	}
	started := time.Now()
	row := M{"id": ID("r_"), "startedAt": started.UnixMilli(), "client": client, "endpoint": endpoint, "providerId": "", "provider": "未路由", "model": "未知模型", "status": 400, "outcome": "rejected", "streaming": 0, "usageState": "missing"}
	secrets := []string{state.GatewayToken}
	parser := NewParser(protocol, "")
	continuationRecovered := false
	probe, _ := req.Context().Value(routeProbeContext{}).(*routeProbeResult)
	if probe != nil {
		row["requestSource"] = "route-test"
	}
	defer func() {
		ms := float64(time.Since(started).Microseconds()) / 1000
		// Empty means observed by this version but not reported; NULL is pre-observation history.
		row["reportedModel"] = ""
		for k, v := range parser.Finish(ms) {
			row[k] = v
		}
		if row["durationMs"] == nil {
			row["durationMs"] = ms
		}
		if parser.SSE {
			row["streaming"] = 1
		}
		if row["outcome"] == "success" {
			if parser.StreamError {
				row["outcome"] = "stream_error"
			} else if parser.SSE && !parser.Terminal {
				row["outcome"] = "interrupted"
			}
		}
		if row["outcome"] != "success" {
			msg := str(row["errorMessage"])
			if parser.ErrorMessage != "" {
				msg = parser.ErrorMessage
			}
			if row["outcome"] == "http_error" {
				if row["upstreamStatus"] == 401 {
					msg += "；供应商拒绝了 API Key，请检查此供应商的 Key、鉴权方式和地址"
				}
				if row["upstreamStatus"] == 403 {
					msg += "；供应商拒绝访问，请检查账号权限或客户端限制"
				}
			}
			row["errorMessage"] = nilIfEmpty(SanitizeError(msg, secrets...))
		}
		if continuationRecovered {
			note := str(row["usageNote"])
			if note != "" {
				note += ";"
			}
			row["usageNote"] = note + "responses_history_recovered"
		}
		if endpoint != "messages/count_tokens" {
			if probe != nil {
				probe.OK = row["outcome"] == "success" && (parser.Generated || parser.SSE && parser.FirstToken != nil) && !parser.StreamError
				probe.Status = integer(row["status"])
				probe.RequestID = str(row["id"])
				if !probe.OK && row["outcome"] == "success" {
					row["outcome"] = "stream_error"
					row["errorMessage"] = "未取得所选协议的有效生成响应"
				}
			}
			if row["outcome"] != "success" {
				delete(row, "reportedReasoningEffort")
				row["reportedModel"] = ""
			}
			_ = g.usage.Record(row)
			if g.OnChange != nil {
				g.OnChange()
			}
		}
	}()
	if !authorized() {
		row["status"] = 401
		row["errorMessage"] = "本地网关凭据无效，请重新应用客户端配置"
		if req.Header.Get("Origin") != "" {
			row["status"] = 403
			row["errorMessage"] = "不允许浏览器跨源访问网关"
		}
		return
	}
	reject := func(status int, msg string) {
		row["status"] = status
		row["errorMessage"] = msg
		failHTTP(w, status, msg)
	}
	body := M{}
	data, e := io.ReadAll(http.MaxBytesReader(w, req.Body, 64<<20))
	if e != nil {
		reject(413, "请求正文过大或已中断")
		return
	}
	if json.Unmarshal(data, &body) != nil || body == nil {
		reject(400, "请求必须是 JSON")
		return
	}
	row["model"] = str(body["model"])
	row["clientModel"] = row["model"]
	if body["stream"] == true {
		row["streaming"] = 1
	}
	route, e := ResolveRoute(state, client, str(body["model"]), protocol, pid)
	if e != nil {
		reject(404, e.Error())
		return
	}
	p := route.Provider
	row["providerId"] = p.ID
	row["providerName"], row["keyId"], row["keyLabel"] = p.Name, route.KeyID, routeKeys(p)[route.KeyIndex].Label
	row["upstreamModel"], row["routeId"] = route.Model.RequestModel, route.ID
	row["provider"] = keyRouteLabel(p, routeKeys(p)[route.KeyIndex])
	row["model"] = route.Model.ID
	scripted := g.Scripts != nil && g.Scripts.Bound(p.ID)
	if body["previous_response_id"] != nil && !scripted {
		reject(400, "请发送完整会话请求，当前不支持服务端 previous_response_id 续接")
		return
	}
	row["requestedReasoningEffort"] = nilIfEmpty(knownEffort(ReasoningFromRequest(body, protocol)))
	body["model"] = route.Model.RequestModel
	if route.FixedEffort != "" {
		applyFixedEffort(body, protocol, route.FixedEffort)
	}
	if err := prepareReasoning(body, protocol, route.Model); err != nil {
		reject(400, err.Error())
		return
	}
	forwardEffort := ReasoningFromRequest(body, protocol)
	if protocol == "chat" && body["stream"] == true {
		options := object(body["stream_options"])
		options["include_usage"] = true
		body["stream_options"] = options
	}
	payload, _ := json.Marshal(body)
	target := UpstreamURL(p.BaseURL, endpoint)
	if req.URL.RawQuery != "" {
		target += "?" + req.URL.RawQuery
	}
	if LoopbackURL(p.BaseURL, state.Port) {
		reject(400, "上游指向网关自身，已拒绝循环请求")
		return
	}
	ciphers := providerCiphers(p)
	if route.KeyIndex < 0 || route.KeyIndex >= len(ciphers) {
		reject(500, "所选 API Key 不存在，请重新同步客户端")
		return
	}
	cipher := ciphers[route.KeyIndex]
	key, e := g.store.Decrypt(cipher)
	if e != nil {
		reject(500, "无法解密所选供应商凭据")
		return
	}
	secrets = append(secrets, key)
	headers := AuthHeaders(p, key)
	ctx, cancel := context.WithCancel(req.Context())
	var budget *scriptAttemptBudget
	if scripted {
		budget = &scriptAttemptBudget{}
		if probe != nil {
			budget.configure(1)
		}
		ctx = context.WithValue(ctx, scriptBudgetContext{}, budget)
	}
	defer cancel()
	timer := time.AfterFunc(5*time.Minute, cancel)
	defer timer.Stop()
	scope := responseReplayScope(client, req.Header)
	var res *http.Response
	for attempt := 0; ; attempt++ {
		requestTarget, requestHeaders := target, headers.Clone()
		release := func() {}
		if scripted {
			requestTarget, requestHeaders, release, e = g.Scripts.Target(context.WithValue(ctx, selectedKeyCipherContext{}, cipher), p, endpoint, req.URL.RawQuery, req.Header)
			if e != nil {
				reject(503, e.Error())
				return
			}
		}
		out, err := http.NewRequestWithContext(ctx, "POST", requestTarget, bytes.NewReader(payload))
		if err != nil {
			release()
			reject(400, "上游请求地址无效")
			return
		}
		out.Header = requestHeaders
		out.Header.Set("Content-Type", "application/json")
		forwardClientHeaders(out.Header, req.Header)
		if protocol == "messages" && out.Header.Get("anthropic-version") == "" {
			out.Header.Set("anthropic-version", "2023-06-01")
		}
		res, e = g.client.Do(out)
		if e != nil {
			release()
			if req.Context().Err() != nil {
				row["outcome"] = "cancelled"
				return
			}
			if probe == nil && !scripted && attempt < upstreamMaxRetries && retryableUpstreamError(e) {
				if waitForUpstreamRetry(ctx, upstreamRetryDelay(nil, attempt, time.Now())) {
					continue
				}
				if req.Context().Err() != nil {
					row["outcome"] = "cancelled"
					return
				}
				row["outcome"] = "network_error"
				reject(http.StatusGatewayTimeout, "等待上游重试超时")
				return
			}
			row["outcome"] = "network_error"
			reject(502, "上游连接失败："+SanitizeError(e.Error(), secrets...))
			return
		}
		// A returned HTTP response confirms that this hop received the prepared request.
		row["reasoningEffort"] = forwardEffort
		if probe == nil && !scripted && retryableUpstreamStatus(res.StatusCode) && attempt < upstreamRetryLimit(res.StatusCode) {
			delay := upstreamRetryDelay(res, attempt, time.Now())
			_ = res.Body.Close()
			release()
			if waitForUpstreamRetry(ctx, delay) {
				continue
			}
			if req.Context().Err() != nil {
				row["outcome"] = "cancelled"
				return
			}
			row["outcome"] = "network_error"
			reject(http.StatusGatewayTimeout, "等待上游重试超时")
			return
		}
		if protocol == "responses" && !continuationRecovered && (budget == nil || budget.available()) && responsesState(body["input"]) {
			if rejection := inspectResponses(res); rejection != nil {
				input, changed, err := g.recoverResponseInput(scope, body["input"], *rejection)
				if err != nil {
					_ = res.Body.Close()
					release()
					row["upstreamStatus"] = res.StatusCode
					row["status"] = 400
					row["errorMessage"] = errUnrecoverableResponseContext.Error()
					writeJSON(w, 400, M{"error": M{"type": "gateway_error", "code": "unrecoverable_session_context", "message": errUnrecoverableResponseContext.Error()}})
					return
				}
				if changed {
					_ = res.Body.Close()
					release()
					body["input"] = input
					payload, _ = json.Marshal(body)
					continuationRecovered = true
					continue
				}
			}
		}
		defer res.Body.Close()
		defer release()
		break
	}
	row["upstreamStatus"] = res.StatusCode
	for _, header := range []string{"x-request-id", "request-id", "anthropic-request-id"} {
		if value := res.Header.Get(header); value != "" {
			row["upstreamRequestId"] = value
			break
		}
	}
	if res.StatusCode >= 300 && res.StatusCode < 400 {
		row["outcome"] = "http_error"
		reject(502, "上游返回重定向，已阻止凭据外发")
		return
	}
	clientStatus := res.StatusCode
	if clientStatus == 520 {
		clientStatus = http.StatusBadGateway
	}
	row["status"] = clientStatus
	row["outcome"] = "success"
	if res.StatusCode >= 400 {
		row["outcome"] = "http_error"
	}
	parser = NewParser(protocol, res.Header.Get("Content-Type"), secrets...)
	if protocol == "responses" || protocol == "chat" {
		for _, name := range []string{"OpenAI-Model", "X-OpenAI-Model"} {
			for _, value := range res.Header.Values(name) {
				parser.modelCandidate(value, modelRoutingHeader)
			}
		}
	}
	parser.checkGeneration = probe != nil
	if protocol == "responses" && res.StatusCode >= 200 && res.StatusCode < 300 {
		g.captureResponseReplay(parser, body, scope)
	}
	streaming := parser.SSE || body["stream"] == true
	observer := observeResponse(parser, res.Header.Get("Content-Encoding"), started)
	defer observer.Close()
	if streaming {
		row["streaming"] = 1
	}
	for _, k := range []string{"Content-Type", "Content-Encoding", "Cache-Control", "Retry-After", "X-Request-ID", "Request-ID"} {
		if v := res.Header.Get(k); v != "" {
			w.Header().Set(k, v)
		}
	}
	if continuationRecovered {
		w.Header().Set("X-Mygateway-Continuation-Recovered", "true")
	}
	w.WriteHeader(clientStatus)
	rc := http.NewResponseController(w)
	_ = rc.Flush()
	buf := make([]byte, 32*1024)
	for {
		n, readErr := res.Body.Read(buf)
		if n > 0 {
			timer.Reset(5 * time.Minute)
			observer.Push(buf[:n])
			if _, e = w.Write(buf[:n]); e != nil {
				row["outcome"] = "cancelled"
				return
			}
			if streaming {
				_ = rc.Flush()
			}
		}
		if readErr != nil {
			if readErr != io.EOF {
				row["outcome"] = "interrupted"
				row["errorMessage"] = "上游响应中断"
			}
			return
		}
	}
}
func ReasoningFromRequest(body M, protocol string) any {
	if protocol == "responses" {
		return object(body["reasoning"])["effort"]
	}
	if protocol == "chat" {
		return body["reasoning_effort"]
	}
	if v := object(body["output_config"])["effort"]; v != nil {
		return v
	}
	t := object(body["thinking"])
	if t["type"] == "enabled" {
		// Budgets are numbers, not comparable effort levels or arbitrary client text.
		if n, ok := t["budget_tokens"].(float64); ok && n > 0 && n <= 1e12 && n == float64(int64(n)) {
			return fmt.Sprintf("budget:%d", int64(n))
		}
	}
	return nil
}
func Discover(ctx context.Context, p Provider, key string, clients ...*http.Client) ([]any, error) {
	req, e := http.NewRequestWithContext(ctx, "GET", UpstreamURL(p.BaseURL, "models"), nil)
	if e != nil {
		return nil, e
	}
	req.Header = AuthHeaders(p, key)
	req.Header.Set("anthropic-version", "2023-06-01")
	// The model picker explicitly refreshes the upstream catalogue on each open.
	req.Header.Set("Cache-Control", "no-cache")
	client := http.Client{Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	if len(clients) > 0 && clients[0] != nil {
		client = *clients[0]
		client.Timeout = 20 * time.Second
	}
	res, e := client.Do(req)
	if e != nil {
		return nil, fmt.Errorf("无法连接上游，请检查代理或网络：%s", SanitizeError(e.Error(), key))
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, fmt.Errorf("模型目录返回 HTTP %d", res.StatusCode)
	}
	b, e := io.ReadAll(io.LimitReader(res.Body, 4<<20+1))
	if e != nil || len(b) > 4<<20 {
		return nil, errors.New("模型目录读取失败或超过 4 MiB")
	}
	var v any
	if json.Unmarshal(b, &v) != nil {
		return nil, errors.New("上游模型目录不是有效 JSON")
	}
	if a, ok := v.([]any); ok {
		return a, nil
	}
	m := object(v)
	if m["has_more"] == true {
		return nil, errors.New("上游目录分页未完整返回，请手动添加模型")
	}
	for _, key := range []string{"data", "models"} {
		if a, ok := m[key].([]any); ok {
			return a, nil
		}
	}
	return nil, errors.New("未返回模型数组")
}
func MergeDiscovered(old []Model, items []any) ([]Model, error) {
	known := map[string]Model{}
	for _, m := range old {
		known[m.ID] = m
	}
	seen := map[string]bool{}
	result := []Model{}
	for _, raw := range items {
		item := object(raw)
		id := str(item["id"])
		if s, ok := raw.(string); ok {
			id = s
		}
		if id == "" {
			id = str(item["slug"])
		}
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		m, ok := known[id]
		if !ok {
			m = Model{ID: id, Listed: false}
		}
		var e error
		m, e = NormalizeModel(m)
		if e != nil {
			return nil, e
		}
		m.Missing = false
		m.CatalogSeen = true
		for _, field := range limitFields {
			if slices.Contains([]string{"manual", "unknown"}, m.LimitSources[field]) {
				continue
			}
			found := false
			for _, key := range upstreamFields[field] {
				value, ok := limitInteger(item[key])
				ceiling := m.ContextWindow
				if field == "maxInput" {
					ceiling = m.ContextWindow - m.MaxOutput + 1
				}
				valid := ok && value > 0 && value < ceiling
				if field == "contextWindow" {
					valid = ok && value >= 1024 && value <= 10000000
				}
				if !valid {
					continue
				}
				switch field {
				case "contextWindow":
					m.ContextWindow = value
				case "maxOutput":
					m.MaxOutput = value
				case "maxInput":
					m.MaxInput = value
				}
				m.LimitSources[field] = "upstream"
				m.UpstreamLimitFields[field] = key
				found = true
				break
			}
			if !found && field == "maxOutput" && m.MaxOutput >= m.ContextWindow {
				m.MaxOutput = min(8192, m.ContextWindow-1)
				m.LimitSources[field] = "default"
				delete(m.UpstreamLimitFields, field)
			}
		}
		m, e = NormalizeModel(m)
		if e != nil {
			return nil, e
		}
		result = append(result, m)
	}
	return result, nil
}
func CodexCatalog(state State) M {
	models := []M{}
	for i, r := range Routes(state, "codex", "") {
		context, input, _ := ModelLimits(r.Model)
		levels := []M{}
		for _, level := range r.Model.ReasoningLevels {
			levels = append(levels, M{"effort": codexEffort(level), "description": strings.ToUpper(level) + " · 原样传递给上游"})
		}
		reason := codexEffort(resolvedReasoning(r.Model))
		models = append(models, M{"slug": r.ID, "display_name": r.Label, "description": "固定供应商：" + r.Provider.Name, "visibility": "list", "supported_in_api": true, "priority": i + 1, "upgrade": nil, "context_window": context, "max_context_window": context, "auto_compact_token_limit": min(input, context*90/100), "effective_context_window_percent": 100, "default_reasoning_level": reason, "supported_reasoning_levels": levels, "default_reasoning_summary": "none", "supports_reasoning_summaries": false, "support_verbosity": false, "supports_parallel_tool_calls": false, "supports_image_detail_original": false, "supports_search_tool": false, "input_modalities": r.Model.InputModalities, "shell_type": "shell_command", "truncation_policy": M{"mode": "bytes", "limit": 10000}, "experimental_supported_tools": []any{}, "service_tiers": []any{}, "additional_speed_tiers": []any{}, "default_service_tier": nil, "base_instructions": "You are a coding assistant. Follow user instructions and applicable AGENTS.md, inspect before editing, preserve unrelated changes, verify results and never disclose secrets."})
	}
	return M{"models": models}
}
