package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

type DesktopHooks struct {
	Changed         func()
	Prompt          func(M)
	ChooseDirectory func(string) (string, error)
	ChooseFile      func(string, []string) (string, error)
	OpenPath        func(string) error
	Clipboard       func(string) error
	Autostart       func(bool) error
	InstallUpdate   func(string) error
}
type BackendOptions struct {
	DataDir, Home              string
	AppVersion                 string
	UpdateSupported            bool
	Env                        func(string) string
	Codec                      Codec
	Hooks                      DesktopHooks
	SkipDetection, SkipGateway bool
}
type Backend struct {
	Network   *Network
	Updates   *AppUpdater
	Store     *Store
	Usage     *UsageDB
	Gateway   *Gateway
	Syncer    *ConfigSync
	Clients   *ClientManager
	Sessions  *SessionManager
	Registry  *ScriptRegistry
	Scripts   *ScriptRuntime
	Logs      *ScriptLogs
	Prompts   *Prompts
	hooks     DesktopHooks
	ctx       context.Context
	cancel    context.CancelFunc
	tasks     sync.WaitGroup
	calls     sync.WaitGroup
	mutations sync.Mutex
	clientOps sync.Mutex
	mu        sync.RWMutex
	checks    map[string]M
	lastError string
	autoState M
	migration M
	started   time.Time
	readyMS   int64
	home      string
	closing   bool
}

func OpenBackend(parent context.Context, options BackendOptions) (result *Backend, err error) {
	ctx, cancel := context.WithCancel(parent)
	b := &Backend{ctx: ctx, cancel: cancel, hooks: options.Hooks, started: time.Now(), checks: map[string]M{}, autoState: M{"running": false, "results": []M{}}, migration: M{"status": "none"}, home: options.Home}
	defer func() {
		if err != nil {
			b.Close()
		}
	}()
	if b.home == "" {
		b.home, _ = os.UserHomeDir()
	}
	env := options.Env
	if env == nil {
		env = os.Getenv
	}
	codec := options.Codec

	if options.DataDir == "" {
		return nil, errors.New("数据目录不能为空")
	}
	for _, dir := range []string{options.DataDir, filepath.Join(options.DataDir, "profile"), filepath.Join(options.DataDir, "logs"), filepath.Join(options.DataDir, "temp")} {
		if e := os.MkdirAll(dir, 0700); e != nil {
			return nil, e
		}
		if _, e := safeLocalPath(dir, false); e != nil {
			return nil, e
		}
	}
	if codec == nil {
		codec, err = OpenDataCodec(options.DataDir)
		if err != nil {
			return nil, err
		}
	}
	b.Store, err = OpenStore(options.DataDir, codec)
	if err != nil {
		return nil, err
	}
	b.Usage, err = OpenUsage(options.DataDir)
	if err != nil {
		return nil, err
	}
	b.Logs, err = OpenScriptLogs(options.DataDir, codec)
	if err != nil {
		return nil, err
	}
	b.Registry, err = OpenScripts(options.DataDir, filepath.Join(options.DataDir, "script"), NodeRuntime(), codec)
	if err != nil {
		return nil, err
	}
	b.Network = NewNetwork(b.Store)
	b.Syncer = NewConfigSync(options.DataDir, ResolveClientPaths(b.home, env), codec)
	b.Clients = NewClientManager(options.DataDir)
	b.Clients.OnChange = b.emit
	b.Clients.HTTP = b.Network.Client(20 * time.Second)
	b.Sessions = NewSessionManager(ctx, ResolveSessionPaths(b.home, env))
	b.Sessions.OnChange = b.emit
	b.Scripts = NewScriptRuntime(ctx, b.Store, b.Registry, b.Logs)
	b.Scripts.OnChange = b.emit
	b.Scripts.HTTP = b.Network.Client(0)
	b.Gateway = NewGateway(b.Store, b.Usage)
	b.Gateway.Scripts = b.Scripts
	b.Gateway.OnChange = b.emit
	b.Gateway.client = b.Network.Client(0)
	b.Prompts = &Prompts{OnChange: options.Hooks.Prompt}
	if !options.SkipGateway {
		if e := b.Gateway.Start(b.Store.Snapshot().Port); e != nil {
			b.lastError = "网关启动失败：" + e.Error()
		} else if e = b.Scripts.Reconcile(true); e != nil {
			b.lastError = e.Error()
		}
	}
	b.Updates = NewAppUpdater(ctx, b.Store, b.Network, options.AppVersion, options.UpdateSupported, b.hooks.InstallUpdate, b.emit)
	if !options.SkipDetection {
		b.Updates.Start()
	}
	b.readyMS = time.Since(b.started).Milliseconds()
	if !options.SkipDetection {
		b.tasks.Add(1)
		go func() {
			defer b.tasks.Done()
			b.Clients.Refresh(ctx)
			b.mutations.Lock()
			if b.Gateway.Running() {
				b.resumeGatewayClients(ctx)
			}
			b.mutations.Unlock()
			b.Clients.Check(ctx)
			ticker := time.NewTicker(4 * time.Hour)
			defer ticker.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
					b.Clients.Refresh(ctx)
					b.Clients.Check(ctx)
				}
			}
		}()
	}
	return b, nil
}
func (b *Backend) emit() {
	b.mu.RLock()
	closing := b.closing
	b.mu.RUnlock()
	if !closing && b.hooks.Changed != nil {
		b.hooks.Changed()
	}
}
func (b *Backend) Close() error {
	b.mu.Lock()
	if b.closing {
		b.mu.Unlock()
		return nil
	}
	b.closing = true
	b.mu.Unlock()
	if b.Prompts != nil {
		b.Prompts.Cancel()
	}
	if b.cancel != nil {
		b.cancel()
	}
	b.calls.Wait()
	if b.Sessions != nil {
		b.Sessions.Wait()
	}
	errs := []error{}
	if b.Gateway != nil {
		errs = append(errs, b.Gateway.Stop())
	}
	if b.Scripts != nil {
		errs = append(errs, b.Scripts.Close())
	}
	b.tasks.Wait()
	if b.Updates != nil {
		b.Updates.Wait()
	}
	if b.Network != nil {
		b.Network.CloseIdleConnections()
	}
	if b.Logs != nil {
		errs = append(errs, b.Logs.Close())
	}
	if b.Usage != nil {
		errs = append(errs, b.Usage.Close())
	}
	if b.Registry != nil {
		errs = append(errs, b.Registry.Close())
	}
	if b.Store != nil {
		errs = append(errs, b.Store.Close())
	}
	return errors.Join(errs...)
}
func (b *Backend) Snapshot() (M, error) {
	m := b.Store.Public()
	detected, updates, operations, capabilities, batch := b.Clients.Snapshot()
	backups, e := b.Syncer.List()
	if e != nil {
		return nil, e
	}
	instances, paused := b.Scripts.Snapshot()
	b.mu.RLock()
	checks, lastError, auto, migration := copyOf(b.checks), b.lastError, copyOf(b.autoState), copyOf(b.migration)
	b.mu.RUnlock()
	dataDir := b.Store.Dir
	sessionStatus := b.Sessions.Status()
	m["appUpdate"] = b.Updates.Snapshot()
	m["providerChecks"] = checks
	m["clientsDetected"] = detected
	m["clientUpdates"] = updates
	m["clientOperations"] = operations
	m["clientInstallations"] = capabilities
	m["clientUpdateBatch"] = batch
	m["paths"] = b.Syncer.Paths
	m["backups"] = backups
	m["sessionStatus"] = sessionStatus
	usageStatus := b.Usage.Status()
	m["runtime"] = M{"running": b.Gateway.Running(), "lastError": lastError, "port": m["port"], "startupReadyMs": b.readyMS, "tray": true, "encryption": "AES-256-GCM", "dataDir": dataDir, "autoSync": auto, "usage": usageStatus, "requestCount": usageStatus["totalRequests"], "scripts": M{"instances": instances, "paused": paused, "logs": b.Logs.Status()}, "storage": M{"mode": "wails", "scriptDir": b.Registry.ScriptDir, "profileDir": filepath.Join(dataDir, "profile"), "sessionDir": filepath.Join(dataDir, "profile"), "tempDir": filepath.Join(dataDir, "temp"), "logsDir": filepath.Join(dataDir, "usage", "chunks"), "crashesDir": filepath.Join(dataDir, "logs"), "migration": migration}}
	return m, nil
}
func (b *Backend) confirm(ctx context.Context, view M, execute func(any) (any, error)) (any, error) {
	answer, e := b.Prompts.Request(ctx, view, execute)
	if e != nil {
		return nil, e
	}
	if answer.Cancelled {
		return M{"cancelled": true}, nil
	}
	if execute == nil {
		return M{"cancelled": false, "result": answer.Value}, nil
	}
	return answer.Value, nil
}
func (b *Backend) pick(ctx context.Context, title, mode string, extensions []string, defaultName string, maxBytes int) (*FileSelection, error) {
	dir := filepath.Join(b.home, "Documents")
	if st, e := os.Stat(dir); e != nil || !st.IsDir() {
		dir = b.home
	}
	text := "选择保存文件夹，并填写保存文件名。"
	if mode == "open" {
		text = "点击“选择文件…”直接选取文件，也可在下方列表中选择。"
	}
	answer, e := b.Prompts.Request(ctx, M{"kind": "file", "title": title, "text": text, "confirmLabel": map[string]string{"open": "选择文件", "save": "保存文件"}[mode], "file": M{"mode": mode, "extensions": extensions, "directory": dir, "defaultName": defaultName}}, func(value any) (any, error) { return SelectFile(mode, extensions, maxBytes, value) })
	if e != nil {
		return nil, e
	}
	if answer.Cancelled {
		return nil, nil
	}
	selection := answer.Value.(FileSelection)
	return &selection, nil
}
func (b *Backend) Invoke(ctx context.Context, method string, payload any) (any, error) {
	b.mu.Lock()
	if b.closing {
		b.mu.Unlock()
		return nil, errors.New("应用正在退出")
	}
	b.calls.Add(1)
	b.mu.Unlock()
	defer b.calls.Done()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stop := context.AfterFunc(b.ctx, cancel)
	defer stop()
	// Prompt answers and reads use a separate path so a confirmation cannot deadlock the UI.
	read := slices.Contains([]string{"getProviderKey", "snapshot", "usageQuery", "sessions", "sessionTranscript", "scriptList", "scriptGet", "scriptLogs", "browseFiles", "chooseFileDirectory", "chooseFile", "copySession", "openData", "scriptOpenDirectory", "showClientErrorDetails"}, method)
	// npm and version checks must not hold the configuration mutation lock.
	// Keep the entire batch (including gaps between clients) exclusive, and
	// reject duplicate management calls instead of queueing stale operations.
	clientManagement := slices.Contains([]string{"installClient", "uninstallClient", "updateClient", "updateAllClients", "refreshClients", "checkClientUpdates"}, method)
	if clientManagement {
		if !b.clientOps.TryLock() {
			return nil, errors.New("另一个客户端操作正在进行")
		}
		defer b.clientOps.Unlock()
	} else if !read {
		b.mutations.Lock()
		defer b.mutations.Unlock()
	}
	if e := ctx.Err(); e != nil {
		return nil, e
	}
	b.mu.RLock()
	closing := b.closing
	b.mu.RUnlock()
	if closing {
		return nil, errors.New("应用正在退出")
	}
	input := object(payload)
	switch method {
	case "getProviderKey":
		p, e := ProviderByID(b.Store.Snapshot(), str(payload))
		if e != nil {
			return nil, e
		}
		key, e := b.Store.Secret(p)
		return M{"key": key}, e
	case "snapshot":
		return b.Snapshot()
	case "confirmAction":
		kind := str(input["kind"])
		if kind != "delete" {
			kind = "confirm"
		}
		return b.confirm(ctx, M{"kind": kind, "title": str(input["title"]), "text": str(input["text"]), "confirmLabel": "确认"}, nil)
	case "usageQuery":
		return b.Usage.Query(input)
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
	case "browseFiles", "chooseFileDirectory", "chooseFile":
		current := b.Prompts.View()
		if current == nil || current["id"] != input["id"] || current["kind"] != "file" || current["phase"] != "ready" {
			return nil, errors.New("文件选择窗口未打开")
		}
		if method == "browseFiles" {
			return BrowseFiles(input, stringsOf(object(current["file"])["extensions"]))
		}
		if method == "chooseFile" {
			return b.chooseFile(ctx, input, current)
		}
		if b.hooks.ChooseDirectory == nil {
			return nil, errors.New("原生目录选择不可用")
		}
		directory, e := safeLocalPath(str(input["directory"]), false)
		if e != nil {
			return nil, e
		}
		dir, e := b.hooks.ChooseDirectory(directory)
		if e != nil {
			return nil, e
		}
		next := b.Prompts.View()
		if dir == "" || next == nil || next["id"] != current["id"] {
			return M{"cancelled": true}, nil
		}
		return M{"cancelled": false, "directory": dir}, nil
	case "saveMenuOrder":
		order := stringsOf(payload)
		if len(order) != len(DefaultMenu) {
			return nil, errors.New("菜单顺序无效")
		}
		seen := map[string]bool{}
		for _, id := range order {
			if seen[id] || !slices.Contains(DefaultMenu, id) {
				return nil, errors.New("菜单顺序无效")
			}
			seen[id] = true
		}
		e := b.Store.Update(func(s *State) error { s.MenuOrder = order; return nil })
		b.emit()
		return M{"saved": e == nil}, e
	case "saveNetworkSettings":
		var settings NetworkSettings
		if e := decode(payload, &settings); e != nil {
			return nil, e
		}
		normalized, e := normalizeNetwork(settings)
		if e != nil {
			return nil, e
		}
		e = b.Store.Update(func(s *State) error { s.Network = normalized; return nil })
		if e == nil {
			b.Network.CloseIdleConnections()
			b.emit()
		}
		return M{"saved": e == nil}, e
	case "saveAppUpdateSettings":
		e := b.Updates.SaveSettings(input)
		return M{"saved": e == nil}, e
	case "checkAppUpdate":
		return M{"started": b.Updates.Check()}, nil
	case "dismissAppUpdate":
		e := b.Updates.Dismiss()
		return M{"saved": e == nil}, e
	case "installAppUpdate":
		if b.Prompts.View() != nil {
			return nil, errors.New("请先完成当前弹窗中的操作")
		}
		e := b.Updates.Install()
		return M{"started": e == nil}, e
	case "saveGatewayPort":
		return b.savePort(ctx, payload)
	case "saveProviderOrder":
		var order []string
		if e := decode(payload, &order); e != nil || order == nil {
			return nil, errors.New("供应商顺序无效，请刷新列表后重试")
		}
		e := b.Store.Update(func(s *State) error {
			if len(order) != len(s.Providers) {
				return errors.New("供应商列表已变化，请刷新列表后重新排序")
			}
			byID := make(map[string]Provider, len(s.Providers))
			for _, p := range s.Providers {
				byID[p.ID] = p
			}
			providers := make([]Provider, 0, len(order))
			for _, id := range order {
				p, ok := byID[id]
				if !ok {
					return errors.New("供应商顺序无效，请刷新列表后重试")
				}
				providers = append(providers, p)
				delete(byID, id)
			}
			s.Providers = providers
			return nil
		})
		if e == nil {
			b.emit()
		}
		return M{"saved": e == nil}, e
	case "saveProvider":
		return b.saveProvider(input)
	case "deleteProvider":
		return b.deleteProviders(ctx, []string{str(payload)})
	case "deleteProviders":
		return b.deleteProviders(ctx, stringsOf(payload))
	case "discover":
		state := b.Store.Snapshot()
		var prior *Provider
		if id := str(input["id"]); id != "" {
			p, e := ProviderByID(state, id)
			if e != nil {
				return nil, e
			}
			prior = &p
		}
		p, e := PrepareProvider(input, prior)
		if e != nil {
			return nil, e
		}
		if LoopbackURL(p.BaseURL, state.Port) {
			return nil, errors.New("上游不能指向本工具自身")
		}
		key := strings.TrimSpace(str(input["key"]))
		if key == "" && prior != nil {
			key, e = b.Store.Secret(*prior)
		}
		if e != nil {
			return nil, e
		}
		if key == "" {
			return nil, errors.New("请先输入 API Key")
		}
		items, e := Discover(ctx, p, key, b.Network.Client(20*time.Second))
		if e != nil {
			return nil, e
		}
		models, e := MergeDiscovered(p.Models, items)
		return M{"models": models, "lastDiscovery": Now()}, e
	case "checkProviders":
		return b.checkProviders(ctx, stringsOf(payload))
	case "setClient":
		if e := b.setClient(input); e != nil {
			return nil, e
		}
		b.emit()
		return M{"autoSync": b.autoSync(ctx, []string{str(input["client"])})}, nil
	case "sync":
		return b.syncClient(ctx, str(payload), false)
	case "restore":
		return b.syncClient(ctx, str(payload), true)
	case "toggleGateway":
		return b.toggleGateway(ctx)
	case "setAutostart":
		value, ok := payload.(bool)
		if !ok {
			return nil, errors.New("开机启动参数无效")
		}
		if b.hooks.Autostart == nil {
			return nil, errors.New("当前运行环境不支持开机启动")
		}
		prior := b.Store.Snapshot().LaunchAtLogin
		if e := b.hooks.Autostart(value); e != nil {
			return nil, e
		}
		e := b.Store.Update(func(s *State) error { s.LaunchAtLogin = value; return nil })
		if e != nil {
			b.hooks.Autostart(prior)
			return nil, e
		}
		b.emit()
		return M{"saved": true}, nil
	case "openData", "scriptOpenDirectory":
		if b.hooks.OpenPath == nil {
			return nil, errors.New("无法打开文件夹")
		}
		dir := b.Store.Dir
		if method == "scriptOpenDirectory" {
			dir = b.Registry.ScriptDir
		}
		return M{"opened": true}, b.hooks.OpenPath(dir)
	case "sessions":
		b.Sessions.Ensure()
		return b.Sessions.Snapshot(), nil
	case "sessionTranscript":
		return b.Sessions.Transcript(ctx, input)
	case "refreshSessions":
		return M{"started": b.Sessions.Refresh()}, nil
	case "copySession":
		snapshot := b.Sessions.Snapshot()
		if snapshot.Deleting {
			return nil, errors.New("会话删除中，暂不能复制")
		}
		for _, session := range snapshot.Sessions {
			if session.Key == str(input["key"]) && session.DirectoryKey == str(input["directoryKey"]) {
				text := session.ID
				if input["type"] != "id" {
					var e error
					text, e = ResumeCommand(session)
					if e != nil {
						return nil, e
					}
				}
				if b.hooks.Clipboard == nil {
					return nil, errors.New("剪贴板不可用")
				}
				if e := b.hooks.Clipboard(text); e != nil {
					return nil, e
				}
				return M{"copied": true, "command": text}, nil
			}
		}
		return nil, errors.New("会话不属于所选目录，请刷新")
	case "deleteSessions":
		return b.deleteSessions(ctx, input)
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
	case "importProviders":
		return b.importProviders(ctx)
	case "exportProviders":
		selected, e := b.pick(ctx, "导出供应商模板（不含 Key）", "save", []string{"json"}, "my-gateway-providers.json", 4<<20)
		if e != nil {
			return nil, e
		}
		if selected == nil {
			return M{"cancelled": true}, nil
		}
		items := arrayOf(b.Store.Public()["providers"])
		for _, raw := range items {
			p := object(raw)
			delete(p, "id")
			delete(p, "hasKey")
			p["key"] = ""
		}
		data, _ := json.MarshalIndent(M{"providers": items}, "", "  ")
		e = WriteSelectedFile(*selected, data)
		return M{"count": len(items)}, e
	case "importLegacyData":
		return b.importLegacy(ctx)
	default:
		return nil, errors.New("未知操作：" + method)
	}
}
func arrayOf(v any) []any {
	if a, ok := v.([]any); ok {
		return a
	}
	if a, ok := v.([]M); ok {
		out := []any{}
		for _, m := range a {
			out = append(out, m)
		}
		return out
	}
	return nil
}
func (b *Backend) saveProvider(input M) (M, error) {
	state := b.Store.Snapshot()
	var prior *Provider
	if id := str(input["id"]); id != "" {
		p, e := ProviderByID(state, id)
		if e != nil {
			return nil, e
		}
		prior = &p
	}
	p, e := PrepareProvider(input, prior)
	if e != nil {
		return nil, e
	}
	if LoopbackURL(p.BaseURL, state.Port) {
		return nil, errors.New("上游不能指向本工具自身")
	}
	if key := strings.TrimSpace(str(input["key"])); key != "" {
		p.Secret, e = b.Store.Encrypt(key)
		if e != nil {
			return nil, e
		}
	}
	if p.Secret == "" {
		return nil, errors.New("请输入上游 API Key")
	}
	e = b.Store.Update(func(s *State) error {
		for _, other := range s.Providers {
			if other.ID != p.ID && strings.EqualFold(other.Name, p.Name) {
				return errors.New("供应商名称已存在")
			}
		}
		for i, other := range s.Providers {
			if other.ID == p.ID {
				s.Providers[i] = p
				MarkDirty(s)
				return nil
			}
		}
		s.Providers = append(s.Providers, p)
		MarkDirty(s)
		return nil
	})
	if e != nil {
		return nil, e
	}
	b.mu.Lock()
	delete(b.checks, p.ID)
	b.mu.Unlock()
	b.Scripts.Reconcile(b.Gateway.Running())
	b.emit()
	return M{"id": p.ID, "saved": true}, nil
}
func (b *Backend) deleteProviders(ctx context.Context, ids []string) (any, error) {
	if len(ids) == 0 || len(ids) > 10000 {
		return nil, errors.New("请选择有效供应商")
	}
	state := b.Store.Snapshot()
	seen := map[string]bool{}
	details := []string{}
	for _, id := range ids {
		if seen[id] {
			return nil, errors.New("供应商选择重复")
		}
		p, e := ProviderByID(state, id)
		if e != nil {
			return nil, e
		}
		seen[id] = true
		details = append(details, p.Name)
	}
	return b.confirm(ctx, M{"kind": "delete", "title": fmt.Sprintf("删除 %d 个供应商？", len(ids)), "text": "删除所选供应商及模型路由。客户端配置不会自动改写，请在客户端页保存同步。", "warning": "已有会话、用量统计与历史日志保留。", "count": len(ids), "details": details, "detailsLabel": "查看将删除的供应商", "confirmLabel": "删除供应商"}, func(any) (any, error) {
		e := b.Store.Update(func(s *State) error {
			for _, id := range ids {
				if _, e := ProviderByID(*s, id); e != nil {
					return e
				}
			}
			s.Providers = slices.DeleteFunc(s.Providers, func(p Provider) bool { return seen[p.ID] })
			for id, c := range s.Clients {
				c.ProviderIDs = slices.DeleteFunc(c.ProviderIDs, func(pid string) bool { return seen[pid] })
				if seen[c.ActiveProviderID] {
					c.ActiveProviderID = ""
				}
				c.ModelIDs = slices.DeleteFunc(c.ModelIDs, func(mid string) bool { return seen[strings.SplitN(mid, "/", 2)[0]] })
				if seen[strings.SplitN(c.DefaultModel, "/", 2)[0]] {
					c.DefaultModel = ""
				}
				s.Clients[id] = c
			}
			MarkDirty(s)
			return nil
		})
		if e != nil {
			return nil, e
		}
		b.Scripts.Reconcile(b.Gateway.Running())
		b.emit()
		return M{"deleted": true, "count": len(ids), "ids": ids}, nil
	})
}
func (b *Backend) savePort(ctx context.Context, value any) (M, error) {
	text := str(value)
	port, e := strconv.Atoi(text)
	if e != nil || port < 1 || port > 65535 || strconv.Itoa(port) != text {
		return nil, errors.New("端口必须是 1–65535 之间的整数")
	}
	state := b.Store.Snapshot()
	for _, p := range state.Providers {
		if LoopbackURL(p.BaseURL, port) {
			return nil, errors.New("新端口与上游相同，请选择其他端口")
		}
	}
	if port == state.Port && b.Gateway.Running() {
		return M{"port": port, "autoSync": []M{}}, nil
	}
	e = b.Gateway.Rebind(port, func() error { return b.Store.Update(func(s *State) error { s.Port = port; MarkDirty(s); return nil }) })
	if e != nil {
		return nil, fmt.Errorf("端口 %d 无法监听，原配置保留：%w", port, e)
	}
	b.mu.Lock()
	b.lastError = ""
	b.mu.Unlock()
	connected := []string{}
	backups, e := b.Syncer.List()
	if e != nil {
		return nil, e
	}
	for _, backup := range backups {
		connected = append(connected, str(backup["client"]))
	}
	results := []M{}
	if len(connected) > 0 {
		results = b.autoSync(ctx, connected)
	}
	b.emit()
	return M{"port": port, "autoSync": results}, nil
}
