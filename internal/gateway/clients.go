package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

type ApplicationInfo struct {
	ID, Label, Command, Package string
	Legacy, AllowScripts        []string
	Preview                     bool
}

var Applications = []ApplicationInfo{
	{ID: "claude", Label: "Claude Code", Command: "claude", Package: "@anthropic-ai/claude-code"},
	{ID: "codex", Label: "Codex", Command: "codex", Package: "@openai/codex"},
	{ID: "opencode", Label: "OpenCode", Command: "opencode", Package: "opencode-ai"},
	{ID: "gemini", Label: "Gemini CLI", Command: "gemini", Package: "@google/gemini-cli"},
	{ID: "grok", Label: "Grok Build", Command: "grok", Package: "@xai-official/grok"},
	{ID: "openclaw", Label: "OpenClaw", Command: "openclaw", Package: "openclaw"},
	{ID: "pi", Label: "Pi", Command: "pi", Package: "@earendil-works/pi-coding-agent", Legacy: []string{"@mariozechner/pi-coding-agent"}},
	{ID: "minimax", Label: "MiniMax Code", Command: "mcode", Package: "@minimax-ai/code", AllowScripts: []string{"@minimax-ai/code", "better-sqlite3"}},
	{ID: "kimi", Label: "Kimi Code", Command: "kimi", Package: "@moonshot-ai/kimi-code"},
	{ID: "deepseek", Label: "DeepSeek Harness", Command: "dsh", Package: "@deepseek-ai/dsh", Preview: true},
}

func applicationInfo(id string) (ApplicationInfo, error) {
	for _, a := range Applications {
		if a.ID == id {
			return a, nil
		}
	}
	return ApplicationInfo{}, errors.New("未知客户端")
}

var semver = regexp.MustCompile(`\b\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?\b`)
var validVersion = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$`)

func validAppVersion(app ApplicationInfo, v string) bool {
	if len(v) > 100 || !validVersion.MatchString(v) || (!app.Preview && strings.Contains(v, "-")) {
		return false
	}
	if _, pre, ok := strings.Cut(v, "-"); ok {
		for _, p := range strings.Split(pre, ".") {
			if len(p) > 1 && p[0] == '0' {
				if _, e := strconv.ParseUint(p, 10, 64); e == nil {
					return false
				}
			}
		}
	}
	return true
}
func compareVersions(a, b string) int {
	aa, ap, _ := strings.Cut(a, "-")
	bb, bp, _ := strings.Cut(b, "-")
	x, y := strings.Split(aa, "."), strings.Split(bb, ".")
	for i := 0; i < min(len(x), len(y)); i++ {
		n, _ := strconv.Atoi(x[i])
		m, _ := strconv.Atoi(y[i])
		if n < m {
			return -1
		}
		if n > m {
			return 1
		}
	}
	if ap == bp {
		return 0
	}
	if ap == "" {
		return 1
	}
	if bp == "" {
		return -1
	}
	x, y = strings.Split(ap, "."), strings.Split(bp, ".")
	for i := 0; i < max(len(x), len(y)); i++ {
		if i >= len(x) {
			return -1
		}
		if i >= len(y) {
			return 1
		}
		if x[i] == y[i] {
			continue
		}
		nx, ex := strconv.ParseUint(x[i], 10, 64)
		ny, ey := strconv.ParseUint(y[i], 10, 64)
		if ex == nil && ey == nil {
			if nx < ny {
				return -1
			}
			return 1
		}
		if ex == nil {
			return -1
		}
		if ey == nil {
			return 1
		}
		return strings.Compare(x[i], y[i])
	}
	return 0
}

type tailBuffer struct {
	mu    sync.Mutex
	b     []byte
	limit int
}

func (b *tailBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.b = append(b.b, p...)
	if len(b.b) > b.limit {
		b.b = append([]byte{}, b.b[len(b.b)-b.limit:]...)
	}
	return len(p), nil
}
func (b *tailBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return strings.ToValidUTF8(string(b.b), "�")
}
func runProcess(ctx context.Context, file string, args []string, env []string, dir string) (string, error) {
	cmd := executableCommand(ctx, file, args...)
	hideCommand(cmd)
	cmd.Env = append(slices.Clone(env), "DISABLE_AUTOUPDATER=1", "OPENCODE_DISABLE_AUTOUPDATE=1", "npm_config_update_notifier=false")
	cmd.Dir = dir
	cmd.WaitDelay = 3 * time.Second
	out, errout := &tailBuffer{limit: 65536}, &tailBuffer{limit: 65536}
	cmd.Stdout = out
	cmd.Stderr = errout
	e := cmd.Run()
	if e != nil {
		return out.String(), fmt.Errorf("执行失败：%s\n%s\n%s", filepath.Base(file), e, SanitizeError(errout.String()+"\n"+out.String()))
	}
	return strings.TrimSpace(out.String()), nil
}
func pathDirs(env []string) []string {
	out := []string{}
	for _, v := range env {
		key, value, _ := strings.Cut(v, "=")
		if strings.EqualFold(key, "PATH") {
			for _, dir := range filepath.SplitList(value) {
				dir = strings.Trim(strings.TrimSpace(dir), "\"")
				if dir != "" && !slices.Contains(out, dir) {
					out = append(out, dir)
				}
			}
		}
	}
	return out
}
func currentEnvironment() []string {
	env := os.Environ()
	extra := registryPaths()
	if extra != "" {
		for i, v := range env {
			key, value, _ := strings.Cut(v, "=")
			if strings.EqualFold(key, "PATH") {
				env[i] = key + "=" + value + string(os.PathListSeparator) + extra
			}
		}
	}
	return env
}
func regular(path string) bool { st, e := os.Stat(path); return e == nil && st.Mode().IsRegular() }
func findExecutable(command string, dirs []string) string {
	exts := []string{""}
	if runtime.GOOS == "windows" {
		exts = []string{".exe", ".cmd", ".bat", ".ps1"}
	}
	for _, dir := range dirs {
		for _, ext := range exts {
			p := filepath.Join(dir, command+ext)
			if regular(p) {
				abs, e := filepath.Abs(p)
				if e == nil {
					return abs
				}
			}
		}
	}
	return ""
}

type NpmPlan struct {
	Supported  bool     `json:"supported"`
	File       string   `json:"file"`
	Args       []string `json:"args"`
	Prefix     string   `json:"prefix"`
	NpmVersion string   `json:"npmVersion"`
	Package    string   `json:"packageName"`
	Method     string   `json:"method"`
	Path       string   `json:"path"`
	Identity   string   `json:"identity"`
}
type ClientPreview struct {
	Client, Operation, Version, Token string
	Registry                          string
	Plan                              NpmPlan
}
type ClientManager struct {
	mu                                          sync.RWMutex
	op                                          sync.Mutex
	Detected, Updates, Operations, Capabilities map[string]M
	Batch                                       M
	Receipts                                    map[string]string
	Dir                                         string
	Env                                         func() []string
	HTTP                                        *http.Client
	OnChange                                    func()
	checking                                    bool
	registryURL                                 string
	registryAt                                  time.Time
}

const officialRegistry = "https://registry.npmjs.org"

// registry returns the package source npm itself is configured to use. Forcing the
// official registry made installs crawl where the user relies on a mirror: npm removes
// the old launcher first, so hitting the timeout left the client half installed.
func (m *ClientManager) registry(ctx context.Context, env []string) string {
	m.mu.RLock()
	cached, at := m.registryURL, m.registryAt
	m.mu.RUnlock()
	if cached != "" && time.Since(at) < 10*time.Minute {
		return cached
	}
	registry := officialRegistry
	if tool, e := npmTool(env); e == nil {
		timeout, cancel := context.WithTimeout(ctx, 15*time.Second)
		home, _ := os.UserHomeDir()
		out, e := runProcess(timeout, tool.File, append(slices.Clone(tool.Args), "config", "get", "registry"), env, home)
		cancel()
		if u, parseErr := url.Parse(strings.TrimSpace(out)); e == nil && parseErr == nil && u.Scheme == "https" && u.Host != "" && u.User == nil && u.RawQuery == "" && u.Fragment == "" {
			registry = strings.TrimRight(u.String(), "/")
		}
	}
	if ctx.Err() == nil {
		m.mu.Lock()
		m.registryURL, m.registryAt = registry, time.Now()
		m.mu.Unlock()
	}
	return registry
}

func NewClientManager(dir string) *ClientManager {
	m := &ClientManager{Detected: map[string]M{}, Updates: map[string]M{}, Operations: map[string]M{}, Capabilities: map[string]M{}, Receipts: map[string]string{}, Dir: dir, Env: currentEnvironment, HTTP: &http.Client{Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	if b, e := os.ReadFile(filepath.Join(dir, "client-installations.json")); e == nil && len(b) < 65536 {
		_ = json.Unmarshal(b, &m.Receipts)
	}
	return m
}
func (m *ClientManager) emit() {
	if m.OnChange != nil {
		m.OnChange()
	}
}
func (m *ClientManager) Snapshot() (map[string]M, map[string]M, map[string]M, map[string]M, M) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return copyOf(m.Detected), copyOf(m.Updates), copyOf(m.Operations), copyOf(m.Capabilities), copyOf(m.Batch)
}
func npmTool(env []string) (NpmPlan, error) {
	for _, dir := range pathDirs(env) {
		exe := filepath.Join(dir, "node.exe")
		if runtime.GOOS != "windows" {
			exe = filepath.Join(dir, "node")
		}
		cli := filepath.Join(dir, "node_modules", "npm", "bin", "npm-cli.js")
		if regular(exe) && regular(cli) {
			p := NpmPlan{Supported: true, File: exe, Args: []string{cli}, Method: "npm"}
			b, e := os.ReadFile(filepath.Join(dir, "node_modules", "npm", "package.json"))
			if e == nil {
				meta := M{}
				json.Unmarshal(b, &meta)
				p.NpmVersion = str(meta["version"])
			}
			return p, nil
		}
	}
	return NpmPlan{}, errors.New("未找到 Node.js 和 npm，请先安装 Node.js，再重新检测")
}
func validPrefix(s string) bool {
	return filepath.IsAbs(s) && len(s) < 32000 && !strings.ContainsAny(s, "\r\n\x00") && filepath.Clean(s) != filepath.VolumeName(s)+string(os.PathSeparator)
}
func samePath(a, b string) bool { return strings.EqualFold(filepath.Clean(a), filepath.Clean(b)) }
func within(root, path string) bool {
	rel, e := filepath.Rel(root, path)
	return e == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(os.PathSeparator)) && !filepath.IsAbs(rel)
}
func installation(app ApplicationInfo, info M, env []string) (NpmPlan, error) {
	path := str(info["path"])
	if info["installed"] != true || path == "" {
		return NpmPlan{}, errors.New("未检测到客户端安装")
	}
	prefix := filepath.Dir(path)
	tool, e := npmTool(env)
	if e != nil {
		return tool, e
	}
	ext := strings.ToLower(filepath.Ext(path))
	if !slices.Contains([]string{".cmd", ".bat", ".ps1"}, ext) {
		return NpmPlan{}, errors.New("未确认当前 npm 安装，无法在此更新或卸载")
	}
	st, e := os.Lstat(path)
	if e != nil || st.Mode()&os.ModeSymlink != 0 {
		return NpmPlan{}, errors.New("客户端入口不是普通 npm 启动文件")
	}
	shim, e := os.ReadFile(path)
	if e != nil {
		return NpmPlan{}, e
	}
	for _, pkg := range append([]string{app.Package}, app.Legacy...) {
		dir := filepath.Join(prefix, "node_modules", filepath.FromSlash(pkg))
		file := filepath.Join(dir, "package.json")
		b, e := os.ReadFile(file)
		if e != nil {
			continue
		}
		meta := M{}
		if json.Unmarshal(b, &meta) != nil || meta["name"] != pkg {
			continue
		}
		entry, ok := meta["bin"].(string)
		if !ok {
			entry = str(object(meta["bin"])[app.Command])
		}
		target := filepath.Join(dir, filepath.FromSlash(entry))
		if entry == "" || !within(dir, target) || !regular(target) {
			continue
		}
		real, e := filepath.EvalSymlinks(dir)
		if e != nil || !samePath(real, dir) {
			continue
		}
		realTarget, e := filepath.EvalSymlinks(target)
		if e != nil || !within(real, realTarget) {
			continue
		}
		needle := strings.ToLower(filepath.ToSlash(filepath.Join("node_modules", pkg, entry)))
		if !strings.Contains(strings.ToLower(strings.ReplaceAll(string(shim), "\\", "/")), needle) {
			continue
		}
		tool.Prefix = prefix
		tool.Package = pkg
		tool.Path = path
		tool.Identity = digest(bytes.Join([][]byte{[]byte(path), []byte(real), b, shim, []byte(tool.File)}, []byte{0}))
		return tool, nil
	}
	return NpmPlan{}, errors.New("未确认当前 npm 包和启动入口的归属，无法在此更新或卸载")
}
func (m *ClientManager) Refresh(ctx context.Context) (M, error) {
	env := m.Env()
	dirs := pathDirs(env)
	home, _ := os.UserHomeDir()
	dirs = append(dirs, filepath.Join(home, ".local", "bin"), filepath.Join(home, ".opencode", "bin"), filepath.Join(os.Getenv("APPDATA"), "npm"))
	m.mu.RLock()
	previous := copyOf(m.Detected)
	for _, dir := range m.Receipts {
		if validPrefix(dir) {
			dirs = append(dirs, dir)
		}
	}
	m.mu.RUnlock()
	results, caps := map[string]M{}, map[string]M{}
	var wg sync.WaitGroup
	var lock sync.Mutex
	for _, entry := range Applications {
		wg.Add(1)
		go func(app ApplicationInfo) {
			defer wg.Done()
			path := findExecutable(app.Command, dirs)
			info := M{"installed": path != "", "version": "未检测到"}
			cap := M{"canInstall": path == "", "channel": "npm"}
			if path != "" {
				info["path"] = path
				versionCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
				out, e := runProcess(versionCtx, path, []string{"--version"}, env, home)
				cancel()
				version := semver.FindString(out)
				info["version"] = version
				if e != nil {
					info["version"] = "版本检测失败"
					info["error"] = e.Error()
				} else if version == "" {
					info["version"] = "版本未知"
					info["error"] = "客户端没有返回可识别的版本号"
				}
				plan, e := installation(app, info, env)
				cap = M{"canUninstall": e == nil, "channel": "unmanaged", "directory": filepath.Dir(path)}
				if e == nil {
					cap["channel"] = "npm"
					cap["packageDirectory"] = filepath.Join(plan.Prefix, "node_modules", filepath.FromSlash(plan.Package))
				} else {
					cap["reason"] = e.Error()
				}
			}
			lock.Lock()
			results[app.ID] = info
			caps[app.ID] = cap
			lock.Unlock()
		}(entry)
	}
	wg.Wait()
	m.mu.Lock()
	m.Detected = results
	m.Capabilities = caps
	m.mu.Unlock()
	m.emit()
	added := []string{}
	for id, info := range results {
		if info["installed"] == true && previous[id]["installed"] != true {
			added = append(added, id)
		}
	}
	return M{"detected": true, "newClients": added}, ctx.Err()
}

// latest asks the configured registry first, so the version offered is one that source can
// actually deliver, and falls back to the official registry. It returns the registry used.
func (m *ClientManager) latest(ctx context.Context, app ApplicationInfo, pkg, registry string) (string, string, error) {
	if registry != "" && registry != officialRegistry {
		if version, e := m.latestFrom(ctx, app, pkg, registry); e == nil {
			return version, registry, nil
		}
	}
	version, e := m.latestFrom(ctx, app, pkg, officialRegistry)
	return version, officialRegistry, e
}
func (m *ClientManager) latestFrom(ctx context.Context, app ApplicationInfo, pkg, registry string) (string, error) {
	if !slices.Contains(append([]string{app.Package}, app.Legacy...), pkg) {
		return "", errors.New("未知发布渠道")
	}
	req, e := http.NewRequestWithContext(ctx, "GET", registry+"/"+url.PathEscape(pkg)+"/latest", nil)
	if e != nil {
		return "", e
	}
	req.Header.Set("Accept", "application/json")
	res, e := m.HTTP.Do(req)
	if e != nil {
		return "", e
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return "", fmt.Errorf("官方版本检查失败（HTTP %d）", res.StatusCode)
	}
	b, e := io.ReadAll(io.LimitReader(res.Body, (1<<20)+1))
	if e != nil || len(b) > 1<<20 {
		return "", errors.New("官方版本响应读取失败或过大")
	}
	data := M{}
	if json.Unmarshal(b, &data) != nil || data["name"] != pkg || !validAppVersion(app, str(data["version"])) {
		return "", errors.New("官方版本数据无效，未执行更新")
	}
	return str(data["version"]), nil
}
func (m *ClientManager) Check(ctx context.Context) (map[string]M, error) {
	m.mu.Lock()
	if m.checking {
		out := copyOf(m.Updates)
		m.mu.Unlock()
		return out, nil
	}
	m.checking = true
	detected := copyOf(m.Detected)
	m.mu.Unlock()
	defer func() { m.mu.Lock(); m.checking = false; m.mu.Unlock(); m.emit() }()
	env := m.Env()
	registry := m.registry(ctx, env)
	var wg sync.WaitGroup
	limit := make(chan struct{}, 4)
	for _, app := range Applications {
		info := detected[app.ID]
		m.mu.Lock()
		m.Updates[app.ID] = M{"status": "missing"}
		if info["installed"] == true {
			m.Updates[app.ID] = M{"status": "checking", "currentVersion": info["version"]}
		}
		m.mu.Unlock()
		if info["installed"] != true {
			continue
		}
		wg.Add(1)
		go func(app ApplicationInfo, info M) {
			defer wg.Done()
			limit <- struct{}{}
			defer func() { <-limit }()
			plan, planErr := installation(app, info, env)
			pkg := app.Package
			if planErr == nil {
				pkg = plan.Package
			}
			version, _, e := m.latest(ctx, app, pkg, registry)
			status := M{"status": "current", "currentVersion": info["version"], "path": info["path"], "canUpdate": planErr == nil, "method": "npm"}
			if planErr != nil {
				status["reason"] = planErr.Error()
				status["method"] = "unmanaged"
			}
			if e != nil {
				status["status"] = "check-error"
				status["error"] = e.Error()
			} else {
				status["latestVersion"] = version
				if !validAppVersion(app, str(info["version"])) {
					status["status"] = "check-error"
					status["canUpdate"] = false
					status["error"] = "无法确认当前版本"
				} else if compareVersions(str(info["version"]), version) < 0 {
					status["status"] = "available"
				}
			}
			m.mu.Lock()
			m.Updates[app.ID] = status
			m.mu.Unlock()
			m.emit()
		}(app, info)
	}
	m.emit()
	wg.Wait()
	m.mu.RLock()
	out := copyOf(m.Updates)
	m.mu.RUnlock()
	return out, nil
}
func (m *ClientManager) Prepare(ctx context.Context, id, operation string) (ClientPreview, error) {
	app, e := applicationInfo(id)
	if e != nil {
		return ClientPreview{}, e
	}
	m.mu.RLock()
	info := copyOf(m.Detected[id])
	m.mu.RUnlock()
	env := m.Env()
	preview := ClientPreview{Client: id, Operation: operation, Token: ID("")}
	if operation == "install" {
		if info["installed"] == true {
			return preview, errors.New("客户端已安装，请先重新检测")
		}
		tool, e := npmTool(env)
		if e != nil {
			return preview, e
		}
		timeout, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		home, _ := os.UserHomeDir()
		prefix, e := runProcess(timeout, tool.File, append(slices.Clone(tool.Args), "prefix", "--global"), env, home)
		if e != nil {
			return preview, e
		}
		if !validPrefix(prefix) {
			return preview, errors.New("npm 返回的安装目录无效")
		}
		tool.Prefix = filepath.Clean(prefix)
		tool.Package = app.Package
		preview.Plan = tool
		if e = vacant(app, tool.Prefix); e != nil {
			return preview, e
		}
	} else if operation == "update" || operation == "uninstall" {
		preview.Plan, e = installation(app, info, env)
		if e != nil {
			return preview, e
		}
	} else {
		return preview, errors.New("未知安装操作")
	}
	if operation != "uninstall" {
		preview.Version, preview.Registry, e = m.latest(ctx, app, preview.Plan.Package, m.registry(ctx, env))
		if e != nil {
			return preview, e
		}
	}
	return preview, nil
}
func vacant(app ApplicationInfo, prefix string) error {
	for _, ext := range []string{"", ".exe", ".cmd", ".bat", ".ps1"} {
		if _, e := os.Lstat(filepath.Join(prefix, app.Command+ext)); e == nil {
			return errors.New("目标目录存在客户端入口或残留安装")
		}
	}
	// A package directory without a launcher is what an interrupted npm run leaves behind;
	// installing over it is the only way to repair it, and npm replaces it cleanly.
	return nil
}
func npmArguments(app ApplicationInfo, preview ClientPreview) ([]string, error) {
	p := preview.Plan
	if !p.Supported || p.Method != "npm" || !validPrefix(p.Prefix) || !slices.Contains(append([]string{app.Package}, app.Legacy...), p.Package) {
		return nil, errors.New("npm 安装目标无效")
	}
	for _, path := range []string{p.File, p.Prefix} {
		if _, e := safeLocalPath(path, true); e != nil {
			return nil, e
		}
	}
	if len(p.Args) != 1 || filepath.Base(p.Args[0]) != "npm-cli.js" {
		return nil, errors.New("npm 命令入口无效")
	}
	if _, e := safeLocalPath(p.Args[0], false); e != nil {
		return nil, e
	}
	args := slices.Clone(p.Args)
	if preview.Operation == "uninstall" {
		return append(args, "uninstall", "--global", "--prefix", p.Prefix, "--no-fund", "--no-audit", "--no-update-notifier", "--ignore-scripts", p.Package), nil
	}
	if !validAppVersion(app, preview.Version) {
		return nil, errors.New("安装版本无效")
	}
	registry := preview.Registry
	if registry == "" {
		registry = officialRegistry
	}
	args = append(args, "install", "--global", "--prefix", p.Prefix, "--registry", registry)
	if strings.HasPrefix(p.Package, "@") {
		args = append(args, "--"+strings.Split(p.Package, "/")[0]+":registry="+registry)
	}
	args = append(args, "--no-fund", "--no-audit", "--no-update-notifier", "--engine-strict", "--include=optional", "--ignore-scripts=false")
	if validVersion.MatchString(p.NpmVersion) && compareVersions(p.NpmVersion, "11.16.0") >= 0 {
		allow := app.AllowScripts
		if len(allow) == 0 {
			allow = []string{p.Package}
		}
		args = append(args, "--allow-scripts="+strings.Join(allow, ","))
	}
	return append(args, p.Package+"@"+preview.Version), nil
}

// Update publishes progress before version lookup and keeps the operation lock
// through installation verification. The click itself authorizes this update.
func (m *ClientManager) Update(ctx context.Context, id string) (result M, err error) {
	if _, err = applicationInfo(id); err != nil {
		return nil, err
	}
	if !m.op.TryLock() {
		return nil, errors.New("另一个客户端操作正在进行")
	}
	defer m.op.Unlock()
	m.mu.Lock()
	m.Operations[id] = M{"status": "updating", "operation": "update"}
	m.mu.Unlock()
	m.emit()
	defer func() {
		if err != nil {
			m.mu.Lock()
			m.Operations[id] = M{"status": "error", "operation": "updating", "error": err.Error()}
			if m.Updates[id] == nil {
				m.Updates[id] = M{}
			}
			m.Updates[id]["status"] = "error"
			m.Updates[id]["error"] = err.Error()
			m.mu.Unlock()
		}
		m.emit()
	}()
	preview, err := m.Prepare(ctx, id, "update")
	if err != nil {
		return nil, err
	}
	return m.execute(ctx, preview)
}

func (m *ClientManager) Execute(ctx context.Context, preview ClientPreview) (M, error) {
	if !m.op.TryLock() {
		return nil, errors.New("另一个客户端操作正在进行")
	}
	defer m.op.Unlock()
	return m.execute(ctx, preview)
}

func (m *ClientManager) execute(ctx context.Context, preview ClientPreview) (result M, err error) {
	app, e := applicationInfo(preview.Client)
	if e != nil {
		return nil, e
	}
	env := m.Env()
	if preview.Operation == "install" {
		if e = vacant(app, preview.Plan.Prefix); e != nil {
			return nil, e
		}
	} else {
		plan, e := installation(app, M{"installed": true, "path": preview.Plan.Path}, env)
		if e != nil {
			return nil, e
		}
		if plan.Identity != preview.Plan.Identity {
			return nil, errors.New("安装位置在确认后发生变化，请重新检测")
		}
	}
	args, e := npmArguments(app, preview)
	if e != nil {
		return nil, e
	}
	status := map[string]string{"install": "installing", "update": "updating", "uninstall": "uninstalling"}[preview.Operation]
	m.mu.Lock()
	m.Operations[app.ID] = M{"status": status, "error": ""}
	m.mu.Unlock()
	m.emit()
	defer func() {
		m.mu.Lock()
		if err != nil {
			m.Operations[app.ID] = M{"status": "error", "operation": status, "error": err.Error()}
		}
		m.mu.Unlock()
		m.emit()
	}()
	// Killing npm mid-install breaks the client, so the limit only guards against a dead connection.
	timeout, cancel := context.WithTimeout(ctx, 30*time.Minute)
	defer cancel()
	home, _ := os.UserHomeDir()
	if _, e = runProcess(timeout, preview.Plan.File, args, env, home); e != nil {
		return nil, e
	}
	if preview.Operation == "uninstall" {
		if regular(filepath.Join(preview.Plan.Prefix, "node_modules", filepath.FromSlash(preview.Plan.Package), "package.json")) {
			return nil, errors.New("npm 返回成功，但所选客户端包仍存在")
		}
	} else {
		b, e := os.ReadFile(filepath.Join(preview.Plan.Prefix, "node_modules", filepath.FromSlash(preview.Plan.Package), "package.json"))
		meta := M{}
		if e != nil || json.Unmarshal(b, &meta) != nil || meta["name"] != preview.Plan.Package || meta["version"] != preview.Version {
			return nil, errors.New("npm 执行后未检测到目标包版本")
		}
		m.mu.Lock()
		m.Receipts[app.ID] = preview.Plan.Prefix
		receipt, _ := json.MarshalIndent(m.Receipts, "", "  ")
		m.mu.Unlock()
		if e = AtomicWrite(filepath.Join(m.Dir, "client-installations.json"), receipt); e != nil {
			return nil, e
		}
	}
	if _, e = m.Refresh(ctx); e != nil {
		return nil, e
	}
	m.mu.RLock()
	detected := copyOf(m.Detected[app.ID])
	m.mu.RUnlock()
	if preview.Operation != "uninstall" {
		if detected["installed"] != true || detected["version"] != preview.Version {
			return nil, errors.New("包已写入，但客户端版本或 PATH 检测未通过，请查看安装位置")
		}
	}
	state := map[string]string{"install": "installed", "update": "updated", "uninstall": "uninstalled"}[preview.Operation]
	m.mu.Lock()
	m.Operations[app.ID] = M{"status": state}
	if preview.Operation == "uninstall" && detected["installed"] == true {
		m.Operations[app.ID]["remainingPath"] = detected["path"]
	}
	if preview.Operation == "update" {
		m.Updates[app.ID] = M{"status": "updated", "currentVersion": preview.Version, "latestVersion": preview.Version, "path": detected["path"], "canUpdate": true}
	}
	m.mu.Unlock()
	return M{"client": app.ID, state: true, "version": preview.Version}, nil
}
