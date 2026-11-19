package gateway

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

//go:embed script_host.cjs
var scriptHost []byte

type Script struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Code        string   `json:"code"`
	Enabled     bool     `json:"enabled"`
	ProviderIDs []string `json:"providerIds"`
	MaxRetries  int      `json:"maxRetries"`
	BaseDelayMS int      `json:"baseDelayMs"`
	MaxDelayMS  int      `json:"maxDelayMs"`
	CreatedAt   string   `json:"createdAt"`
	UpdatedAt   string   `json:"updatedAt"`
	Approval    string   `json:"approval,omitempty"`
	ManagedFile string   `json:"managedFile"`
}

var scriptID = regexp.MustCompile(`^s_[a-f0-9]{16}$`)

func scriptFingerprint(s Script) string {
	ids := slices.Clone(s.ProviderIDs)
	slices.Sort(ids)
	b, _ := json.Marshal(M{"id": s.ID, "name": s.Name, "code": s.Code, "providerIds": ids, "maxRetries": s.MaxRetries, "baseDelayMs": s.BaseDelayMS, "maxDelayMs": s.MaxDelayMS})
	return digest(b)
}

type ScriptRegistry struct {
	mu                   sync.RWMutex
	Dir, ScriptDir, Node string
	codec                Codec
	items                []Script
	warnings             []string
	db                   *sql.DB
}

func NodeRuntime() string {
	exe, _ := os.Executable()
	if file := filepath.Join(filepath.Dir(exe), "runtime", "node.exe"); regular(file) {
		return file
	}
	return findExecutable("node", pathDirs(currentEnvironment()))
}
func OpenScripts(dataDir, scriptDir, node string, codec Codec) (result *ScriptRegistry, err error) {
	if codec == nil {
		codec, err = OpenDataCodec(dataDir)
		if err != nil {
			return nil, err
		}
	}
	s := &ScriptRegistry{Dir: filepath.Join(dataDir, "scripts"), ScriptDir: scriptDir, Node: node, codec: codec, items: []Script{}, warnings: []string{}}
	for _, dir := range []string{s.Dir, s.ScriptDir} {
		if err = os.MkdirAll(dir, 0700); err != nil {
			return nil, err
		}
		if _, err = safeLocalPath(dir, false); err != nil {
			return nil, err
		}
	}
	s.db, err = openSettingsDB(dataDir)
	if err != nil {
		return nil, err
	}
	defer func() {
		if err != nil {
			s.db.Close()
		}
	}()
	ready, err := settingReady(s.db, "scripts_ready")
	if err != nil {
		return nil, err
	}
	if ready {
		rows, e := queryMaps(s.db, "SELECT id,cipher FROM scripts ORDER BY position")
		if e != nil {
			return nil, e
		}
		for _, row := range rows {
			plain, e := codec.Decrypt(str(row["cipher"]))
			if e != nil {
				return nil, e
			}
			var item Script
			if json.Unmarshal([]byte(plain), &item) != nil || item.ID != row["id"] {
				return nil, errors.New("脚本配置损坏")
			}
			s.items = append(s.items, item)
		}
	} else {
		b, e := readJSONFile(filepath.Join(s.Dir, "registry.json"), 72<<20)
		if e != nil {
			return nil, e
		}
		if b != nil {
			var envelope struct {
				Version   int    `json:"version"`
				Encrypted string `json:"encrypted"`
			}
			if json.Unmarshal(b, &envelope) != nil || envelope.Version != 3 {
				return nil, errors.New("脚本配置格式不支持，原文件保留")
			}
			plain, e := codec.Decrypt(envelope.Encrypted)
			if e != nil {
				return nil, e
			}
			if json.Unmarshal([]byte(plain), &s.items) != nil {
				return nil, errors.New("脚本配置损坏")
			}
		}
		if err = s.validateItems(); err != nil {
			return nil, err
		}
		if err = s.persist(s.items); err != nil {
			return nil, err
		}
		if b != nil {
			_ = os.Rename(filepath.Join(s.Dir, "registry.json"), filepath.Join(s.Dir, "registry.json.migrated"))
		}
	}
	if err = s.validateItems(); err != nil {
		return nil, err
	}
	return s, nil
}
func (s *ScriptRegistry) validateItems() error {
	if len(s.items) > 100 {
		return errors.New("脚本数量超过限制")
	}
	seen := map[string]bool{}
	for _, item := range s.items {
		if !scriptID.MatchString(item.ID) || seen[item.ID] || item.ManagedFile != managedScriptName(item) {
			return errors.New("脚本配置身份无效")
		}
		seen[item.ID] = true
	}
	return nil
}
func (s *ScriptRegistry) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return closeSettingsDB(s.db)
}
func managedScriptName(s Script) string { return s.ID + "-" + digest([]byte(s.Code))[:16] + ".cjs" }
func (s *ScriptRegistry) persist(items []Script) error {
	tx, e := s.db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	if _, e = tx.Exec("DELETE FROM scripts"); e != nil {
		return e
	}
	for i, item := range items {
		b, e := json.Marshal(item)
		if e != nil {
			return e
		}
		encrypted, e := s.codec.Encrypt(string(b))
		if e != nil {
			return e
		}
		if _, e = tx.Exec("INSERT INTO scripts(id,position,cipher) VALUES(?,?,?)", item.ID, i, encrypted); e != nil {
			return e
		}
	}
	if _, e = tx.Exec("INSERT INTO app_meta(key,value) VALUES('scripts_ready','1') ON CONFLICT(key) DO UPDATE SET value='1'"); e != nil {
		return e
	}
	return tx.Commit()
}
func (s *ScriptRegistry) Prepare(ctx context.Context, input M, providerIDs []string) (Script, error) {
	out := Script{MaxRetries: 3, BaseDelayMS: 5000, MaxDelayMS: 60000}
	if e := decode(input, &out); e != nil {
		return out, e
	}
	out.Name = strings.TrimSpace(out.Name)
	out.Code = strings.TrimPrefix(out.Code, "\ufeff")
	if out.Name == "" || len([]rune(out.Name)) > 80 || controlChars.MatchString(out.Name) {
		return out, errors.New("脚本名称应为 1–80 个字符")
	}
	if strings.TrimSpace(out.Code) == "" || len(out.Code) > 512<<10 {
		return out, errors.New("脚本应为非空 CommonJS JavaScript，最大 512 KiB")
	}
	if out.ID == "" {
		out.ID = "s_" + ID("")[:16]
		out.CreatedAt = Now()
	} else {
		s.mu.RLock()
		found := false
		for _, item := range s.items {
			if item.ID == out.ID {
				out.CreatedAt = item.CreatedAt
				found = true
			}
		}
		s.mu.RUnlock()
		if !found {
			return out, errors.New("脚本不存在")
		}
	}
	if !scriptID.MatchString(out.ID) {
		return out, errors.New("脚本 ID 无效")
	}
	if len(out.ProviderIDs) > 100 {
		return out, errors.New("最多绑定 100 个供应商")
	}
	ids := []string{}
	for _, id := range out.ProviderIDs {
		if !slices.Contains(providerIDs, id) {
			return out, errors.New("绑定供应商不存在")
		}
		if !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}
	out.ProviderIDs = ids
	if out.Enabled && len(ids) == 0 {
		return out, errors.New("启用前至少绑定一个供应商")
	}
	if out.MaxRetries < 0 || out.MaxRetries > 100 || out.BaseDelayMS < 1 || out.BaseDelayMS > 300000 || out.MaxDelayMS < out.BaseDelayMS || out.MaxDelayMS > 600000 {
		return out, errors.New("重试次数或间隔超出允许范围")
	}
	if s.Node == "" {
		return out, errors.New("缺少脚本运行时 Node.js，请安装 Node.js 后重新启动")
	}
	timeout, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cmd := executableCommand(timeout, s.Node, "--check")
	hideCommand(cmd)
	cmd.Stdin = strings.NewReader(out.Code)
	buf := &tailBuffer{limit: 8192}
	cmd.Stderr = buf
	if e := cmd.Run(); e != nil {
		return out, errors.New("脚本语法无效，请使用 CommonJS JavaScript：" + SanitizeError(buf.String()))
	}
	out.UpdatedAt = Now()
	out.ManagedFile = managedScriptName(out)
	return out, nil
}
func (s *ScriptRegistry) inspect(item Script) M {
	path := filepath.Join(s.ScriptDir, item.ManagedFile)
	m := mapOf(item)
	delete(m, "approval")
	m["managedPath"] = path
	m["storageStatus"] = "ready"
	m["storageError"] = ""
	b, e := os.ReadFile(path)
	if e != nil {
		m["storageStatus"] = "missing"
		m["storageError"] = "托管脚本文件不可读，请编辑并重新保存"
	} else if digest(b) != digest([]byte(item.Code)) {
		m["storageStatus"] = "changed"
		m["storageError"] = "托管脚本已被外部修改，请重新确认后运行"
		if len(b) <= 512<<10 {
			m["code"] = string(b)
		}
	}
	m["approved"] = m["storageStatus"] == "ready" && item.Approval == scriptFingerprint(item)
	m["bytes"] = len(str(m["code"]))
	return m
}
func (s *ScriptRegistry) Get(id string) (M, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, item := range s.items {
		if item.ID == id {
			return s.inspect(item), nil
		}
	}
	return nil, errors.New("脚本不存在")
}
func (s *ScriptRegistry) List() []M {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := []M{}
	for _, item := range s.items {
		m := s.inspect(item)
		delete(m, "code")
		out = append(out, m)
	}
	return out
}
func (s *ScriptRegistry) Status() M {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return M{"directory": s.ScriptDir, "migrationError": "", "warnings": slices.Clone(s.warnings)}
}
func (s *ScriptRegistry) NeedsApproval(item Script) bool {
	if !item.Enabled {
		return false
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, prior := range s.items {
		if prior.ID == item.ID {
			return prior.Approval != scriptFingerprint(item)
		}
	}
	return true
}
func (s *ScriptRegistry) Bound(providerID string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, item := range s.items {
		if item.Enabled && slices.Contains(item.ProviderIDs, providerID) {
			return true
		}
	}
	return false
}
func (s *ScriptRegistry) Binding(providerID string) (Script, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var found *Script
	for _, item := range s.items {
		if item.Enabled && slices.Contains(item.ProviderIDs, providerID) {
			if found != nil {
				return Script{}, errors.New("供应商绑定多个启用脚本")
			}
			x := item
			found = &x
		}
	}
	if found == nil {
		return Script{}, errors.New("供应商未绑定启用脚本")
	}
	view := s.inspect(*found)
	if view["approved"] != true {
		return Script{}, errors.New("脚本内容、绑定或参数已变化，需重新信任后运行")
	}
	return *found, nil
}
func (s *ScriptRegistry) Save(item Script, approved string) (M, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := []Script{}
	var prior *Script
	for _, other := range s.items {
		if other.ID == item.ID {
			x := other
			prior = &x
			continue
		}
		if strings.EqualFold(other.Name, item.Name) {
			return nil, errors.New("脚本名称重复")
		}
		if other.Enabled && item.Enabled {
			for _, id := range item.ProviderIDs {
				if slices.Contains(other.ProviderIDs, id) {
					return nil, errors.New("供应商已绑定其他启用脚本")
				}
			}
		}
		next = append(next, other)
	}
	fingerprint := scriptFingerprint(item)
	if approved == fingerprint {
		item.Approval = fingerprint
	} else if prior != nil {
		item.Approval = prior.Approval
	}
	if item.Enabled && item.Approval != fingerprint {
		return nil, errors.New("必须先确认脚本代码和绑定")
	}
	if len(next) >= 100 {
		return nil, errors.New("最多 100 个脚本")
	}
	path := filepath.Join(s.ScriptDir, item.ManagedFile)
	if _, e := safeLocalPath(path, true); e != nil {
		return nil, e
	}
	existing, e := readOptional(path)
	if e != nil {
		return nil, e
	}
	if existing != nil && digest(existing) != digest([]byte(item.Code)) {
		return nil, errors.New("托管文件已被修改，请重新载入当前代码后保存")
	}
	if existing == nil {
		if e = AtomicWrite(path, []byte(item.Code)); e != nil {
			return nil, e
		}
	}
	next = append(next, item)
	if e = s.persist(next); e != nil {
		return nil, e
	}
	s.items = next
	warning := ""
	if prior != nil && prior.ManagedFile != item.ManagedFile {
		warning = s.removeVerified(*prior)
	}
	return M{"id": item.ID, "warning": warning}, nil
}
func (s *ScriptRegistry) removeVerified(item Script) string {
	path := filepath.Join(s.ScriptDir, item.ManagedFile)
	if _, e := safeLocalPath(path, true); e != nil {
		return "已保留路径异常的旧脚本副本"
	}
	b, e := readOptional(path)
	if e != nil || b != nil && digest(b) != digest([]byte(item.Code)) {
		return "已保留被外部修改或不可读的旧脚本副本"
	}
	if b != nil {
		if e = os.Remove(path); e != nil {
			return "旧脚本副本无法删除：" + e.Error()
		}
	}
	return ""
}
func (s *ScriptRegistry) Delete(id string) (M, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := []Script{}
	var target *Script
	for _, item := range s.items {
		if item.ID == id {
			x := item
			target = &x
		} else {
			next = append(next, item)
		}
	}
	if target == nil {
		return nil, errors.New("脚本不存在")
	}
	if e := s.persist(next); e != nil {
		return nil, e
	}
	s.items = next
	warning := s.removeVerified(*target)
	if warning != "" {
		s.warnings = append(s.warnings, warning)
	}
	return M{"deleted": true, "warning": warning}, nil
}

type ScriptLogs struct {
	db              *sql.DB
	codec           Codec
	mu              sync.Mutex
	failed, dropped int
	lastError       string
	batchMu         sync.Mutex
	pending         []scriptLogEntry
	timer           *time.Timer
	closed          bool
}

func OpenScriptLogs(dir string, codec Codec) (*ScriptLogs, error) {
	dir = filepath.Join(dir, "scripts")
	if e := os.MkdirAll(dir, 0700); e != nil {
		return nil, e
	}
	db, e := sql.Open("sqlite", filepath.Join(dir, "logs.sqlite"))
	if e != nil {
		return nil, e
	}
	db.SetMaxOpenConns(1)
	var version int
	if e = db.QueryRow("PRAGMA user_version").Scan(&version); e != nil || version > 1 {
		db.Close()
		return nil, errors.New("脚本日志版本不支持")
	}
	_, e = db.Exec(`PRAGMA busy_timeout=3000;PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;CREATE TABLE IF NOT EXISTS script_logs(seq INTEGER PRIMARY KEY AUTOINCREMENT,time INTEGER NOT NULL,runId TEXT NOT NULL,scriptId TEXT NOT NULL,scriptName TEXT NOT NULL,providerId TEXT NOT NULL,provider TEXT NOT NULL,level TEXT NOT NULL,cipher TEXT NOT NULL);CREATE INDEX IF NOT EXISTS script_logs_filter ON script_logs(scriptId,providerId,level,seq DESC);PRAGMA user_version=1;`)
	if e != nil {
		db.Close()
		return nil, e
	}
	if _, e = db.Exec("CREATE INDEX IF NOT EXISTS script_logs_time ON script_logs(time); PRAGMA journal_size_limit=4194304"); e != nil {
		db.Close()
		return nil, e
	}
	removed, e := pruneScriptLogs(db)
	if e == nil && removed >= scriptLogRowLimit {
		_, e = db.Exec("VACUUM")
	}
	if e != nil {
		db.Close()
		return nil, e
	}
	return &ScriptLogs{db: db, codec: codec}, nil
}
func (l *ScriptLogs) Record(s Script, p Provider, runID, level, text string, secrets ...string) {
	text = SanitizeError(text, secrets...)
	cipher, e := l.codec.Encrypt(text)
	if e != nil {
		l.recordFailure(1, e)
		return
	}
	l.batchMu.Lock()
	defer l.batchMu.Unlock()
	if l.closed {
		l.recordFailure(1, errors.New("脚本日志数据库已关闭"))
		return
	}
	l.pending = append(l.pending, scriptLogEntry{time.Now().UnixMilli(), runID, s.ID, s.Name, p.ID, p.Name, level, cipher})
	if level != "info" || len(l.pending) >= scriptLogBatchSize {
		_ = l.flushLocked()
		return
	}
	if l.timer == nil {
		l.timer = time.AfterFunc(scriptLogFlushInterval, func() { l.batchMu.Lock(); defer l.batchMu.Unlock(); _ = l.flushLocked() })
	}
}
func (l *ScriptLogs) Status() M {
	l.mu.Lock()
	defer l.mu.Unlock()
	return M{"error": l.lastError, "failed": l.failed, "dropped": l.dropped}
}
func (l *ScriptLogs) Query(input M) (M, error) {
	page, size := integer(input["page"]), integer(input["pageSize"])
	if page == 0 {
		page = 1
	}
	if size == 0 {
		size = 50
	}
	if page < 1 || !validPaginationPageSize(size) {
		return nil, errors.New("脚本日志分页无效")
	}
	if err := l.flush(); err != nil {
		return nil, err
	}
	top, e := first(l.db, "SELECT COALESCE(MAX(seq),0) AS n FROM script_logs")
	if e != nil {
		return nil, e
	}
	snapshot := integer(top["n"])
	if input["snapshot"] != nil {
		snapshot = integer(input["snapshot"])
		if snapshot < 0 || snapshot > integer(top["n"]) {
			return nil, errors.New("脚本日志快照无效")
		}
	}
	where := []string{"seq<=?"}
	args := []any{snapshot}
	for _, key := range []string{"scriptId", "providerId", "level"} {
		v := str(input[key])
		if v != "" && v != "all" {
			if len(v) > 80 || key == "level" && !slices.Contains([]string{"info", "warn", "error"}, v) {
				return nil, errors.New("脚本日志筛选无效")
			}
			where = append(where, key+"=?")
			args = append(args, v)
		}
	}
	w := strings.Join(where, " AND ")
	total, e := first(l.db, "SELECT COUNT(*) AS n FROM script_logs WHERE "+w, args...)
	if e != nil {
		return nil, e
	}
	n := integer(total["n"])
	pages := max(1, (n+size-1)/size)
	page = min(page, pages)
	rows, e := queryMaps(l.db, "SELECT * FROM script_logs WHERE "+w+" ORDER BY seq DESC LIMIT ? OFFSET ?", append(slices.Clone(args), size, (page-1)*size)...)
	if e != nil {
		return nil, e
	}
	for _, row := range rows {
		text, e := l.codec.Decrypt(str(row["cipher"]))
		delete(row, "cipher")
		if e != nil {
			row["text"] = "日志无法解密"
		} else {
			row["text"] = text
		}
		row["message"] = row["text"]
	}
	return M{"rows": rows, "total": n, "page": page, "pageSize": size, "pages": pages, "snapshot": snapshot}, nil
}
func (l *ScriptLogs) Close() error {
	l.batchMu.Lock()
	defer l.batchMu.Unlock()
	if l.closed {
		return nil
	}
	l.closed = true
	flushErr := l.flushLocked()
	_, e := l.db.Exec("PRAGMA wal_checkpoint(TRUNCATE)")
	return errors.Join(flushErr, e, l.db.Close())
}
