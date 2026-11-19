package gateway

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Each grant carries the selected key without changing the shared script instance.
type selectedKeyCipherContext struct{}
type scriptBudgetContext struct{}
type scriptAttemptBudget struct {
	mu          sync.Mutex
	limit, used int
}

func (b *scriptAttemptBudget) configure(limit int) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.limit == 0 || limit < b.limit {
		b.limit = limit
	}
}
func (b *scriptAttemptBudget) available() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.limit == 0 || b.used < b.limit
}
func (b *scriptAttemptBudget) take() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.used >= b.limit {
		return false
	}
	b.used++
	return true
}

type scriptGrant struct {
	budget                *scriptAttemptBudget
	cipher                string
	endpoint, query       string
	clientHeaders         http.Header
	attempts, maxAttempts int
	ctx                   context.Context
	cancel                context.CancelFunc
	timer                 *time.Timer
}
type scriptInstance struct {
	script                    Script
	provider                  Provider
	signature, runID, ingress string
	port                      int
	status, lastError         string
	startedAt                 int64
	cmd                       *exec.Cmd
	stdin                     io.WriteCloser
	sendMu                    sync.Mutex
	done                      chan struct{}
	ready                     chan error
	bridge                    *http.Server
	bridgeURL                 string
	grantMu                   sync.Mutex
	grants                    map[string]*scriptGrant
	tickets                   []string
	stopping                  bool
	ctx                       context.Context
	cancel                    context.CancelFunc
}
type ScriptRuntime struct {
	mu        sync.RWMutex
	op        sync.Mutex
	store     *Store
	registry  *ScriptRegistry
	logs      *ScriptLogs
	ctx       context.Context
	instances map[string]*scriptInstance
	paused    map[string]bool
	running   bool
	HTTP      *http.Client
	OnChange  func()
}

func NewScriptRuntime(ctx context.Context, store *Store, registry *ScriptRegistry, logs *ScriptLogs) *ScriptRuntime {
	return &ScriptRuntime{store: store, registry: registry, logs: logs, ctx: ctx, instances: map[string]*scriptInstance{}, paused: map[string]bool{}, HTTP: NewNetwork(store).Client(0)}
}
func (r *ScriptRuntime) emit() {
	if r.OnChange != nil {
		r.OnChange()
	}
}
func (r *ScriptRuntime) Snapshot() ([]M, []string) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	rows := []M{}
	paused := []string{}
	for id := range r.paused {
		paused = append(paused, id)
	}
	for _, i := range r.instances {
		rows = append(rows, M{"providerId": i.provider.ID, "provider": i.provider.Name, "scriptId": i.script.ID, "scriptName": i.script.Name, "runId": i.runID, "status": i.status, "error": i.lastError, "startedAt": i.startedAt, "port": i.port})
	}
	return rows, paused
}
func (r *ScriptRuntime) Bound(id string) bool { return r.registry.Bound(id) }
func (r *ScriptRuntime) selected() map[string]bool {
	selected := map[string]bool{}
	state := r.store.Snapshot()
	for _, client := range RoutingClients {
		for _, route := range Routes(state, client, "") {
			selected[route.Provider.ID] = true
		}
	}
	return selected
}
func scriptSignature(s Script, p Provider) string {
	return digest([]byte(scriptFingerprint(s) + "|" + p.ID + "|" + p.BaseURL + "|" + p.AuthMode + "|" + strings.Join(providerCiphers(p), "|")))
}
func (r *ScriptRuntime) log(i *scriptInstance, level, text string) {
	secrets := []string{i.ingress, r.store.Snapshot().GatewayToken}
	for _, cipher := range providerCiphers(i.provider) {
		if key, err := r.store.Decrypt(cipher); err == nil {
			secrets = append(secrets, key)
		}
	}
	i.grantMu.Lock()
	secrets = append(secrets, i.tickets...)
	i.grantMu.Unlock()
	r.logs.Record(i.script, i.provider, i.runID, level, text, secrets...)
}
func (i *scriptInstance) send(value M) error {
	i.sendMu.Lock()
	defer i.sendMu.Unlock()
	if i.stdin == nil {
		return errors.New("脚本进程未就绪")
	}
	b, e := json.Marshal(value)
	if e != nil {
		return e
	}
	_, e = i.stdin.Write(append(b, '\n'))
	return e
}
func (r *ScriptRuntime) startLocked(script Script, p Provider) (*scriptInstance, error) {
	r.mu.RLock()
	running, paused, existing := r.running, r.paused[p.ID], r.instances[p.ID]
	r.mu.RUnlock()
	if !running || paused {
		return nil, errors.New("脚本已停止或暂停，请重启脚本")
	}
	if !r.selected()[p.ID] {
		return nil, errors.New("供应商未被客户端选择")
	}
	sig := scriptSignature(script, p)
	if existing != nil {
		r.mu.RLock()
		status, lastError := existing.status, existing.lastError
		r.mu.RUnlock()
		if existing.signature == sig {
			if status == "running" {
				return existing, nil
			}
			return nil, errors.New("脚本实例不可用，请手动重启：" + lastError)
		}
		r.stopLocked(existing, "配置变化，重建脚本实例")
	}
	current, e := r.registry.Binding(p.ID)
	if e != nil || scriptFingerprint(current) != scriptFingerprint(script) {
		return nil, errors.New("脚本配置在启动前变化")
	}
	ctx, cancel := context.WithCancel(r.ctx)
	i := &scriptInstance{script: script, provider: p, signature: sig, runID: ID("run_"), ingress: ID("") + ID(""), status: "starting", startedAt: time.Now().UnixMilli(), done: make(chan struct{}), ready: make(chan error, 1), grants: map[string]*scriptGrant{}, ctx: ctx, cancel: cancel}
	r.mu.Lock()
	r.instances[p.ID] = i
	r.mu.Unlock()
	r.emit()
	failed := func(e error) (*scriptInstance, error) {
		r.mu.Lock()
		i.status = "error"
		i.lastError = e.Error()
		r.mu.Unlock()
		cancel()
		if i.bridge != nil {
			i.bridge.Close()
		}
		r.log(i, "error", e.Error())
		r.emit()
		return nil, e
	}
	workspace := filepath.Join(r.registry.Dir, "work", p.ID)
	if !within(filepath.Join(r.registry.Dir, "work"), workspace) {
		return failed(errors.New("脚本工作目录无效"))
	}
	if e = os.MkdirAll(workspace, 0700); e != nil {
		return failed(e)
	}
	if _, e = safeLocalPath(workspace, false); e != nil {
		return failed(e)
	}
	host := filepath.Join(r.registry.Dir, "script-host.cjs")
	if e = AtomicWrite(host, scriptHost); e != nil {
		return failed(e)
	}
	listener, e := net.Listen("tcp", "127.0.0.1:0")
	if e != nil {
		return failed(e)
	}
	i.bridgeURL = "http://" + listener.Addr().String()
	i.bridge = &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) { r.bridge(i, w, q) }), ReadHeaderTimeout: 15 * time.Second, BaseContext: func(net.Listener) context.Context { return ctx }}
	go i.bridge.Serve(listener)
	cmd := executableCommand(ctx, r.registry.Node, host)
	hideCommand(cmd)
	cmd.Dir = workspace
	allowed := []string{"SystemRoot", "WINDIR", "ComSpec", "SystemDrive", "PATHEXT", "PATH", "USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA"}
	cmd.Env = []string{}
	for _, env := range currentEnvironment() {
		key, _, _ := strings.Cut(env, "=")
		for _, a := range allowed {
			if strings.EqualFold(key, a) {
				cmd.Env = append(cmd.Env, env)
				break
			}
		}
	}
	cmd.Env = append(cmd.Env, "TEMP="+workspace, "TMP="+workspace, "NODE_ENV=production")
	cmd.WaitDelay = 3 * time.Second
	i.cmd = cmd
	stdin, e := cmd.StdinPipe()
	if e != nil {
		return failed(e)
	}
	i.stdin = stdin
	stdout, e := cmd.StdoutPipe()
	if e != nil {
		return failed(e)
	}
	stderr, e := cmd.StderrPipe()
	if e != nil {
		return failed(e)
	}
	if e = cmd.Start(); e != nil {
		close(i.done)
		return failed(e)
	}
	go func() {
		scanner := bufio.NewScanner(stdout)
		scanner.Buffer(make([]byte, 4096), 65536)
		for scanner.Scan() {
			var m M
			if json.Unmarshal(scanner.Bytes(), &m) != nil {
				continue
			}
			switch m["type"] {
			case "ready":
				port := integer(m["port"])
				if port < 1 || port > 65535 {
					select {
					case i.ready <- errors.New("脚本返回无效端口"):
					default:
					}
				} else {
					r.mu.Lock()
					i.port = port
					r.mu.Unlock()
					select {
					case i.ready <- nil:
					default:
					}
				}
			case "fatal":
				select {
				case i.ready <- errors.New(str(m["message"])):
				default:
				}
				r.mu.Lock()
				i.lastError = str(m["message"])
				r.mu.Unlock()
			}
		}
	}()
	go r.captureOutput(i, stderr)
	go func() {
		err := cmd.Wait()
		close(i.done)
		r.mu.Lock()
		if !i.stopping {
			i.status = "error"
			if i.lastError == "" {
				i.lastError = "脚本进程已退出，请手动重启"
				if err != nil {
					i.lastError += "：" + err.Error()
				}
			}
		}
		r.mu.Unlock()
		cancel()
		i.bridge.Close()
		select {
		case i.ready <- errors.New("脚本进程在就绪前退出"):
		default:
		}
		r.emit()
	}()
	if e = i.send(M{"type": "init", "code": script.Code, "upstream": i.bridgeURL, "providerId": p.ID, "providerName": p.Name, "ingressToken": i.ingress, "maxRetries": script.MaxRetries, "baseDelayMs": script.BaseDelayMS, "maxDelayMs": script.MaxDelayMS}); e != nil {
		return failed(e)
	}
	timer := time.NewTimer(15 * time.Second)
	defer timer.Stop()
	select {
	case e = <-i.ready:
		if e != nil {
			return failed(e)
		}
	case <-timer.C:
		return failed(errors.New("脚本启动超时"))
	case <-ctx.Done():
		return failed(ctx.Err())
	}
	r.mu.Lock()
	i.status = "running"
	r.mu.Unlock()
	go func() {
		ticker := time.NewTicker(3 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if i.send(M{"type": "ping"}) != nil {
					return
				}
			}
		}
	}()
	r.log(i, "info", "独立脚本实例已启动")
	r.emit()
	return i, nil
}
func (r *ScriptRuntime) captureOutput(i *scriptInstance, reader io.Reader) {
	buffer := bufio.NewReaderSize(reader, 8192)
	window := time.Now()
	count := 0
	overflow := false
	for {
		part, prefix, e := buffer.ReadLine()
		if e != nil {
			break
		}
		if prefix {
			overflow = true
			continue
		}
		if overflow {
			overflow = false
			r.log(i, "warn", "脚本单行输出超长，整行已丢弃")
			continue
		}
		if time.Since(window) >= time.Second {
			window = time.Now()
			count = 0
		}
		count++
		if count > 100 {
			if count == 101 {
				r.log(i, "warn", "脚本输出过快，已限流后续日志")
			}
			r.logs.mu.Lock()
			r.logs.dropped++
			r.logs.mu.Unlock()
			continue
		}
		r.log(i, "info", string(part))
	}
}
func (r *ScriptRuntime) stopLocked(i *scriptInstance, reason string) {
	r.mu.Lock()
	i.stopping = true
	i.status = "stopping"
	r.mu.Unlock()
	i.grantMu.Lock()
	for _, grant := range i.grants {
		grant.cancel()
		grant.timer.Stop()
	}
	i.grants = map[string]*scriptGrant{}
	i.grantMu.Unlock()
	if i.bridge != nil {
		i.bridge.Close()
	}
	if i.cmd != nil && i.cmd.Process != nil {
		_ = i.send(M{"type": "stop"})
		select {
		case <-i.done:
		case <-time.After(1500 * time.Millisecond):
			i.cancel()
			select {
			case <-i.done:
			case <-time.After(3 * time.Second):
			}
		}
	}
	i.cancel()
	r.mu.Lock()
	if r.instances[i.provider.ID] == i {
		delete(r.instances, i.provider.ID)
	}
	r.mu.Unlock()
	r.log(i, "info", reason)
	r.emit()
}
func (r *ScriptRuntime) Reconcile(running bool) error {
	r.op.Lock()
	defer r.op.Unlock()
	r.mu.Lock()
	r.running = running
	instances := []*scriptInstance{}
	for _, i := range r.instances {
		instances = append(instances, i)
	}
	r.mu.Unlock()
	selected := r.selected()
	state := r.store.Snapshot()
	for _, i := range instances {
		p, e := ProviderByID(state, i.provider.ID)
		script, err := r.registry.Binding(i.provider.ID)
		r.mu.RLock()
		paused := r.paused[i.provider.ID]
		r.mu.RUnlock()
		if !running || !selected[i.provider.ID] || paused || e != nil || err != nil || scriptSignature(script, p) != i.signature {
			r.stopLocked(i, "网关、供应商或脚本配置变化，实例已停止")
		}
	}
	if !running {
		return nil
	}
	errs := []error{}
	for _, p := range state.Providers {
		if !selected[p.ID] || !r.registry.Bound(p.ID) {
			continue
		}
		r.mu.RLock()
		paused := r.paused[p.ID]
		r.mu.RUnlock()
		if paused {
			continue
		}
		script, e := r.registry.Binding(p.ID)
		if e == nil {
			_, e = r.startLocked(script, p)
		}
		if e != nil {
			errs = append(errs, fmt.Errorf("%s: %w", p.Name, e))
		}
	}
	return errors.Join(errs...)
}
func (r *ScriptRuntime) Pause(id string) error {
	r.op.Lock()
	defer r.op.Unlock()
	if !r.registry.Bound(id) {
		return errors.New("供应商未绑定启用脚本")
	}
	r.mu.Lock()
	r.paused[id] = true
	i := r.instances[id]
	r.mu.Unlock()
	if i != nil {
		r.stopLocked(i, "用户手动暂停脚本；新请求将拒绝，直到重启")
	}
	r.emit()
	return nil
}
func (r *ScriptRuntime) Restart(id string) error {
	r.op.Lock()
	defer r.op.Unlock()
	r.mu.Lock()
	delete(r.paused, id)
	i := r.instances[id]
	r.mu.Unlock()
	if i != nil {
		r.stopLocked(i, "用户重启脚本")
	}
	p, e := ProviderByID(r.store.Snapshot(), id)
	if e != nil {
		return e
	}
	script, e := r.registry.Binding(id)
	if e != nil {
		return e
	}
	_, e = r.startLocked(script, p)
	return e
}
func (r *ScriptRuntime) Target(ctx context.Context, p Provider, endpoint, query string, incoming http.Header) (string, http.Header, func(), error) {
	script, e := r.registry.Binding(p.ID)
	if e != nil {
		return "", nil, nil, e
	}
	r.op.Lock()
	i, e := r.startLocked(script, p)
	r.op.Unlock()
	if e != nil {
		return "", nil, nil, e
	}
	if e = ctx.Err(); e != nil {
		return "", nil, nil, e
	}
	ticket := ID("") + ID("")
	grantCtx, cancel := context.WithCancel(ctx)
	attempts := 1
	if endpoint == "responses" {
		attempts = script.MaxRetries + 1
	}
	budget, _ := ctx.Value(scriptBudgetContext{}).(*scriptAttemptBudget)
	if budget == nil {
		budget = &scriptAttemptBudget{}
	}
	budget.configure(attempts)
	clientHeaders := http.Header{}
	forwardClientHeaders(clientHeaders, incoming)
	cipher, _ := ctx.Value(selectedKeyCipherContext{}).(string)
	if cipher == "" {
		cipher = p.Secret
	}
	grant := &scriptGrant{budget: budget, cipher: cipher, clientHeaders: clientHeaders, endpoint: endpoint, query: query, maxAttempts: attempts, ctx: grantCtx, cancel: cancel}
	var once sync.Once
	release := func() {
		once.Do(func() {
			i.grantMu.Lock()
			delete(i.grants, ticket)
			if grant.timer != nil {
				grant.timer.Stop()
			}
			i.grantMu.Unlock()
			cancel()
		})
	}
	i.grantMu.Lock()
	grant.timer = time.AfterFunc(30*time.Minute, release)
	i.grants[ticket] = grant
	i.tickets = append(i.tickets, ticket)
	if len(i.tickets) > 1000 {
		i.tickets = i.tickets[len(i.tickets)-1000:]
	}
	i.grantMu.Unlock()
	stop := context.AfterFunc(ctx, release)
	url := fmt.Sprintf("http://127.0.0.1:%d/v1/%s", i.port, endpoint)
	if query != "" {
		url += "?" + query
	}
	return url, http.Header{"Authorization": []string{"Bearer " + ticket}, "X-Mygateway-Instance": []string{i.ingress}}, func() { stop(); release() }, nil
}
func (r *ScriptRuntime) bridge(i *scriptInstance, w http.ResponseWriter, req *http.Request) {
	ticket := strings.TrimPrefix(req.Header.Get("Authorization"), "Bearer ")
	if ticket == "" {
		ticket = req.Header.Get("x-api-key")
	}
	i.grantMu.Lock()
	grant := i.grants[ticket]
	if req.Header.Get("Origin") != "" || req.Method != "POST" || grant == nil || req.URL.Path != "/v1/"+grant.endpoint || grant.attempts >= grant.maxAttempts || grant.budget == nil || !grant.budget.take() {
		i.grantMu.Unlock()
		failHTTP(w, 403, "脚本请求票据无效或已耗尽")
		return
	}
	grant.attempts++
	endpoint, query, grantCtx := grant.endpoint, grant.query, grant.ctx
	i.grantMu.Unlock()
	ctx, cancel := context.WithCancel(grantCtx)
	defer cancel()
	stop := context.AfterFunc(req.Context(), cancel)
	defer stop()
	target := UpstreamURL(i.provider.BaseURL, endpoint)
	if query != "" {
		target += "?" + query
	}
	cipher := grant.cipher
	if cipher == "" {
		cipher = i.provider.Secret
	}
	key, e := r.store.Decrypt(cipher)
	if e != nil {
		failHTTP(w, 502, "上游凭据不可用")
		return
	}
	out, e := http.NewRequestWithContext(ctx, "POST", target, http.MaxBytesReader(w, req.Body, 64<<20))
	if e != nil {
		failHTTP(w, 502, "上游地址无效")
		return
	}
	out.Header = AuthHeaders(i.provider, key)
	out.Header.Set("Content-Type", "application/json")
	forwardClientHeaders(out.Header, req.Header)
	// Restore the real caller metadata even if the script rebuilds its headers.
	forwardClientHeaders(out.Header, grant.clientHeaders)
	out.ContentLength = req.ContentLength
	res, e := r.HTTP.Do(out)
	if e != nil {
		failHTTP(w, 502, "脚本上游连接失败："+SanitizeError(e.Error(), key, ticket))
		return
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 && res.StatusCode < 400 {
		failHTTP(w, 502, "脚本上游重定向已阻止")
		return
	}
	for _, h := range []string{"Content-Type", "Content-Encoding", "Content-Length", "Cache-Control", "Retry-After", "Retry-After-Ms", "X-Request-ID", "Request-ID"} {
		if v := res.Header.Get(h); v != "" {
			w.Header().Set(h, v)
		}
	}
	w.WriteHeader(res.StatusCode)
	controller := http.NewResponseController(w)
	controller.Flush()
	buffer := make([]byte, 32<<10)
	for {
		n, e := res.Body.Read(buffer)
		if n > 0 {
			if _, err := w.Write(buffer[:n]); err != nil {
				return
			}
			controller.Flush()
		}
		if e != nil {
			return
		}
	}
}
func (r *ScriptRuntime) Close() error { return r.Reconcile(false) }
