package gateway

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

var uuidID = regexp.MustCompile(`(?i)^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$`)
var ocID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{4,150}$`)
var controlChars = regexp.MustCompile(`[\x00-\x1f\x7f]`)

type SessionPaths map[string]string

func ResolveSessionPaths(home string, env func(string) string) SessionPaths {
	val := func(key, fallback string) string {
		if v := env(key); v != "" {
			return v
		}
		return fallback
	}
	return SessionPaths{"codex": val("CODEX_HOME", filepath.Join(home, ".codex")), "claude": val("CLAUDE_CONFIG_DIR", filepath.Join(home, ".claude")), "opencode": val("OPENCODE_DATA_DIR", filepath.Join(val("XDG_DATA_HOME", filepath.Join(home, ".local", "share")), "opencode"))}
}
func displayDirectory(s string) string {
	if controlChars.MatchString(s) {
		return ""
	}
	if strings.HasPrefix(strings.ToLower(s), `\\?\unc\`) {
		s = `\\` + s[8:]
	} else {
		s = strings.TrimPrefix(s, `\\?\`)
	}
	if filepath.IsAbs(s) {
		return filepath.Clean(s)
	}
	return s
}
func directoryKey(s string) string {
	s = displayDirectory(s)
	if s == "" || !filepath.IsAbs(s) {
		return ""
	}
	return strings.ToLower(s)
}
func cleanTitle(s string) string {
	r := []rune(strings.TrimSpace(controlChars.ReplaceAllString(s, " ")))
	if len(r) > 180 {
		r = r[:180]
	}
	return string(r)
}
func isoTime(v any, fallback time.Time) string {
	switch x := v.(type) {
	case string:
		if t, e := time.Parse(time.RFC3339Nano, x); e == nil {
			return t.UTC().Format(time.RFC3339Nano)
		}
	default:
		n := num(v)
		if n > 0 {
			if n < 1e11 {
				n *= 1000
			}
			return time.UnixMilli(int64(n)).UTC().Format(time.RFC3339Nano)
		}
	}
	return fallback.UTC().Format(time.RFC3339Nano)
}
func sessionTitle(v any) string {
	if s, ok := v.(string); ok {
		return cleanTitle(s)
	}
	out := []string{}
	if arr, ok := v.([]any); ok {
		for _, item := range arr {
			m := object(item)
			if m["type"] == "text" {
				out = append(out, str(m["text"]))
			}
		}
	}
	return cleanTitle(strings.Join(out, " "))
}

func claudeSessionTitle(v any) string {
	title := sessionTitle(v)
	if title == "" || strings.Contains(title, "<command-name>") {
		return ""
	}
	for _, marker := range []string{
		"<local-command-caveat>",
		"<local-command-stdout>",
		"<local-command-stderr>",
		"<task-notification>",
	} {
		if strings.Contains(title, marker) {
			return ""
		}
	}
	return title
}

type Session struct {
	Key          string `json:"key"`
	Client       string `json:"client"`
	ID           string `json:"id"`
	Directory    string `json:"directory"`
	DirectoryKey string `json:"directoryKey"`
	Title        string `json:"title"`
	UpdatedAt    string `json:"updatedAt"`
	CreatedAt    string `json:"createdAt"`
	Model        string `json:"model"`
	Source       string `json:"source"`
	Resumable    bool   `json:"resumable"`
}
type SessionScan struct {
	Sessions     []Session `json:"sessions"`
	Groups       []M       `json:"groups"`
	Warnings     []string  `json:"warnings"`
	Sources      []M       `json:"sources"`
	UnknownCount int       `json:"unknownCount"`
	Truncated    bool      `json:"truncated"`
	ScannedAt    string    `json:"scannedAt"`
	Loading      bool      `json:"loading"`
	Deleting     bool      `json:"deleting"`
	Error        string    `json:"error"`
}

func listTree(ctx context.Context, root string, depth, limit int) ([]string, bool, error) {
	out := []string{}
	limited := false
	var walk func(string, int) error
	walk = func(dir string, left int) error {
		if e := ctx.Err(); e != nil {
			return e
		}
		entries, e := os.ReadDir(dir)
		if os.IsNotExist(e) {
			return nil
		}
		if e != nil {
			return e
		}
		for _, entry := range entries {
			if entry.Type()&os.ModeSymlink != 0 {
				continue
			}
			path := filepath.Join(dir, entry.Name())
			if entry.IsDir() {
				if left > 0 {
					if e = walk(path, left-1); e != nil {
						return e
					}
				}
			} else if entry.Type().IsRegular() {
				out = append(out, path)
			}
			if len(out) >= limit {
				limited = true
				break
			}
		}
		return nil
	}
	e := walk(root, depth)
	return out, limited, e
}
func readJSONLines(path string, limit int64, tail bool) ([]M, error) {
	f, e := os.Open(path)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	st, e := f.Stat()
	if e != nil {
		return nil, e
	}
	start := int64(0)
	if tail && st.Size() > limit {
		start = st.Size() - limit
		f.Seek(start, io.SeekStart)
	}
	b, e := io.ReadAll(io.LimitReader(f, limit))
	if e != nil {
		return nil, e
	}
	if start > 0 {
		if n := bytes.IndexByte(b, '\n'); n >= 0 {
			b = b[n+1:]
		} else {
			return []M{}, nil
		}
	}
	if !tail && st.Size() > limit {
		if n := bytes.LastIndexByte(b, '\n'); n >= 0 {
			b = b[:n]
		}
	}
	rows := []M{}
	for _, line := range bytes.Split(b, []byte{'\n'}) {
		m := M{}
		if json.Unmarshal(line, &m) == nil && m != nil {
			rows = append(rows, m)
		}
	}
	return rows, nil
}
func openSessionDB(path string, write bool) (*sql.DB, error) {
	for _, suffix := range []string{"", "-wal", "-shm", "-journal"} {
		if _, e := safeLocalPath(path+suffix, suffix != ""); e != nil {
			return nil, e
		}
	}
	mode := "ro"
	if write {
		mode = "rw"
	}
	uriPath := filepath.ToSlash(path)
	if !strings.HasPrefix(uriPath, "/") {
		uriPath = "/" + uriPath
	}
	dsn := (&url.URL{Scheme: "file", Path: uriPath}).String() + "?mode=" + mode
	db, e := sql.Open("sqlite", dsn)
	if e != nil {
		return nil, e
	}
	db.SetMaxOpenConns(1)
	if _, e = db.Exec("PRAGMA busy_timeout=1500;"); e != nil {
		db.Close()
		return nil, e
	}
	return db, nil
}
func sqlQuote(s string) string { return `"` + strings.ReplaceAll(s, `"`, `""`) + `"` }
func tableColumns(db queryer, table string) ([]string, error) {
	rows, e := queryMaps(db, "PRAGMA table_info("+sqlQuote(table)+")")
	if e != nil {
		return nil, e
	}
	cols := []string{}
	for _, r := range rows {
		cols = append(cols, str(r["name"]))
	}
	return cols, nil
}
func sessionDBRows(path, client string) ([]M, error) {
	db, e := openSessionDB(path, false)
	if e != nil {
		return nil, e
	}
	defer db.Close()
	table := "threads"
	required := []string{"id", "cwd", "title"}
	fields := []string{"id", "cwd", "title", "source", "created_at", "updated_at", "created_at_ms", "updated_at_ms", "model", "name"}
	where := ""
	order := "updated_at"
	if client == "opencode" {
		table = "session"
		required = []string{"id", "directory", "title"}
		fields = []string{"id", "directory", "title", "time_created", "time_updated", "model"}
		order = "time_updated"
	}
	cols, e := tableColumns(db, table)
	if e != nil {
		return nil, e
	}
	for _, c := range required {
		if !slices.Contains(cols, c) {
			return nil, errors.New("数据库结构不兼容")
		}
	}
	if client == "codex" {
		if slices.Contains(cols, "archived") {
			where = " WHERE archived=0"
		}
		if slices.Contains(cols, "updated_at_ms") {
			order = "updated_at_ms"
		}
	} else {
		conditions := []string{}
		if slices.Contains(cols, "parent_id") {
			conditions = append(conditions, "parent_id IS NULL")
		}
		if slices.Contains(cols, "time_archived") {
			conditions = append(conditions, "(time_archived IS NULL OR time_archived=0)")
		}
		if len(conditions) > 0 {
			where = " WHERE " + strings.Join(conditions, " AND ")
		}
	}
	selected := []string{}
	for _, f := range fields {
		if slices.Contains(cols, f) {
			selected = append(selected, sqlQuote(f))
		}
	}
	if !slices.Contains(cols, order) {
		order = "id"
	}
	return queryMaps(db, "SELECT "+strings.Join(selected, ",")+" FROM "+table+where+" ORDER BY "+sqlQuote(order)+" DESC LIMIT 5001")
}
func ScanSessions(ctx context.Context, paths SessionPaths) (SessionScan, error) {
	result := SessionScan{Sessions: []Session{}, Groups: []M{}, Warnings: []string{}, Sources: []M{}, ScannedAt: Now()}
	add := func(client string, m M) {
		id := str(m["id"])
		valid := uuidID.MatchString(id)
		if client == "opencode" {
			valid = ocID.MatchString(id)
		}
		if !valid {
			return
		}
		dir := displayDirectory(str(m["directory"]))
		key := directoryKey(dir)
		title := cleanTitle(str(m["title"]))
		if title == "" {
			title = "(未命名会话)"
		}
		fallback := time.Now()
		if n := num(m["mtime"]); n > 0 {
			fallback = time.UnixMilli(int64(n))
		}
		result.Sessions = append(result.Sessions, Session{Client: client, ID: id, Directory: dir, DirectoryKey: key, Title: title, UpdatedAt: isoTime(m["updatedAt"], fallback), CreatedAt: isoTime(m["createdAt"], fallback), Model: cleanTitle(str(m["model"])), Source: str(m["source"]), Resumable: key != "", Key: client + ":" + id + ":" + func() string {
			if key == "" {
				return "unknown"
			}
			return key
		}()})
	}
	entries, _ := os.ReadDir(paths["codex"])
	dbNames := []string{}
	pattern := regexp.MustCompile(`^state_\d+\.sqlite$`)
	for _, entry := range entries {
		if pattern.MatchString(entry.Name()) && entry.Type().IsRegular() {
			dbNames = append(dbNames, entry.Name())
		}
	}
	slices.SortFunc(dbNames, func(a, b string) int {
		var x, y int
		fmt.Sscanf(a, "state_%d.sqlite", &x)
		fmt.Sscanf(b, "state_%d.sqlite", &y)
		return y - x
	})
	codexDB := false
	if len(dbNames) > 0 {
		rows, e := sessionDBRows(filepath.Join(paths["codex"], dbNames[0]), "codex")
		if e != nil {
			result.Warnings = append(result.Warnings, "Codex 数据库读取失败，已尝试 JSONL 会话记录："+e.Error())
		} else {
			codexDB = true
			result.Truncated = len(rows) > 5000
			for _, r := range rows[:min(5000, len(rows))] {
				if strings.Contains(str(r["source"]), "subagent") {
					continue
				}
				title := r["name"]
				if str(title) == "" {
					title = r["title"]
				}
				created, updated := r["created_at_ms"], r["updated_at_ms"]
				if created == nil {
					created = r["created_at"]
				}
				if updated == nil {
					updated = r["updated_at"]
				}
				add("codex", M{"id": r["id"], "directory": r["cwd"], "title": title, "createdAt": created, "updatedAt": updated, "model": r["model"], "source": "Codex SQLite"})
			}
			result.Sources = append(result.Sources, M{"client": "codex", "source": "SQLite", "count": len(rows)})
		}
	}
	if !codexDB {
		files, limited, e := listTree(ctx, filepath.Join(paths["codex"], "sessions"), 6, 5000)
		result.Truncated = result.Truncated || limited
		if e != nil {
			result.Warnings = append(result.Warnings, e.Error())
		}
		for _, file := range files {
			if filepath.Ext(file) != ".jsonl" {
				continue
			}
			records, e := readJSONLines(file, 512<<10, false)
			if e != nil {
				continue
			}
			meta := M{}
			title := ""
			for _, r := range records {
				if r["type"] == "session_meta" {
					meta = object(r["payload"])
				}
				if title == "" && r["type"] == "event_msg" && object(r["payload"])["type"] == "user_message" {
					title = str(object(r["payload"])["message"])
				}
			}
			b, _ := json.Marshal(meta["source"])
			if strings.Contains(string(b), "subagent") {
				continue
			}
			st, e := os.Stat(file)
			if e != nil {
				continue
			}
			add("codex", M{"id": meta["id"], "directory": meta["cwd"], "title": title, "createdAt": meta["timestamp"], "mtime": st.ModTime().UnixMilli(), "source": "Codex JSONL"})
		}
		result.Sources = append(result.Sources, M{"client": "codex", "source": "JSONL", "count": len(files)})
	}
	hints := map[string]M{}
	history := filepath.Join(paths["claude"], "history.jsonl")
	if regular(history) {
		rows, e := readJSONLines(history, 8<<20, true)
		if e != nil {
			result.Warnings = append(result.Warnings, "Claude history 索引不可读")
		}
		for _, r := range rows {
			if str(r["sessionId"]) != "" && str(r["project"]) != "" {
				hints[str(r["sessionId"])] = r
			}
		}
	}
	files, limited, e := listTree(ctx, filepath.Join(paths["claude"], "projects"), 1, 15000)
	result.Truncated = result.Truncated || limited
	if e != nil {
		result.Warnings = append(result.Warnings, e.Error())
	}
	count := 0
	for _, file := range files {
		if filepath.Ext(file) != ".jsonl" {
			continue
		}
		id := strings.TrimSuffix(filepath.Base(file), ".jsonl")
		if !uuidID.MatchString(id) {
			continue
		}
		count++
		if count > 5000 {
			result.Truncated = true
			break
		}
		st, e := os.Stat(file)
		if e != nil {
			continue
		}
		records, e := readJSONLines(file, 1<<20, false)
		if e != nil {
			continue
		}
		tail := records
		if st.Size() > 1<<20 {
			tail, _ = readJSONLines(file, 128<<10, true)
		}
		hint := hints[id]
		dir, title, created := str(hint["project"]), str(hint["display"]), any(nil)
		for _, r := range records {
			if r["sessionId"] != id || r["isSidechain"] == true {
				continue
			}
			if str(r["cwd"]) != "" {
				dir = str(r["cwd"])
				if created == nil {
					created = r["timestamp"]
				}
			}
			if r["type"] == "user" && r["isMeta"] != true {
				if text := claudeSessionTitle(object(r["message"])["content"]); text != "" {
					title = text
					break
				}
			}
		}
		for i := len(tail) - 1; i >= 0; i-- {
			r := tail[i]
			if r["type"] == "custom-title" || r["type"] == "summary" {
				title = str(r["customTitle"])
				if title == "" {
					title = str(r["summary"])
				}
				break
			}
		}
		add("claude", M{"id": id, "directory": dir, "title": title, "createdAt": created, "mtime": st.ModTime().UnixMilli(), "source": "Claude JSONL"})
	}
	result.Sources = append(result.Sources, M{"client": "claude", "source": "JSONL", "count": count})
	ocDB := false
	dbPath := filepath.Join(paths["opencode"], "opencode.db")
	if regular(dbPath) {
		rows, e := sessionDBRows(dbPath, "opencode")
		if e != nil {
			result.Warnings = append(result.Warnings, "OpenCode 数据库读取失败，已尝试旧存储目录："+e.Error())
		} else {
			ocDB = true
			result.Truncated = result.Truncated || len(rows) > 5000
			for _, r := range rows[:min(5000, len(rows))] {
				add("opencode", M{"id": r["id"], "directory": r["directory"], "title": r["title"], "createdAt": r["time_created"], "updatedAt": r["time_updated"], "model": r["model"], "source": "OpenCode SQLite"})
			}
			result.Sources = append(result.Sources, M{"client": "opencode", "source": "SQLite", "count": len(rows)})
		}
	}
	if !ocDB {
		files, limited, e := listTree(ctx, filepath.Join(paths["opencode"], "storage", "session"), 1, 5000)
		result.Truncated = result.Truncated || limited
		if e != nil {
			result.Warnings = append(result.Warnings, e.Error())
		}
		for _, file := range files {
			if filepath.Ext(file) != ".json" {
				continue
			}
			b, e := os.ReadFile(file)
			if e != nil || len(b) > 1<<20 {
				continue
			}
			r := M{}
			if json.Unmarshal(b, &r) != nil || r["parentID"] != nil || object(r["time"])["archived"] != nil {
				continue
			}
			add("opencode", M{"id": r["id"], "directory": r["directory"], "title": r["title"], "createdAt": object(r["time"])["created"], "updatedAt": object(r["time"])["updated"], "source": "OpenCode JSON"})
		}
		result.Sources = append(result.Sources, M{"client": "opencode", "source": "JSON", "count": len(files)})
	}
	rebuildSessionGroups(&result)
	return result, ctx.Err()
}

// Rebuild derived counts from the current catalogue, including after deletion.
func rebuildSessionGroups(result *SessionScan) {
	result.Groups = []M{}
	result.UnknownCount = 0
	slices.SortFunc(result.Sessions, func(a, b Session) int { return strings.Compare(b.UpdatedAt, a.UpdatedAt) })
	unique := []Session{}
	seen := map[string]bool{}
	groups := map[string]M{}
	for _, s := range result.Sessions {
		if seen[s.Key] {
			continue
		}
		seen[s.Key] = true
		unique = append(unique, s)
		if s.DirectoryKey == "" {
			result.UnknownCount++
			continue
		}
		g := groups[s.DirectoryKey]
		if g == nil {
			g = M{"key": s.DirectoryKey, "directory": s.Directory, "count": 0, "updatedAt": s.UpdatedAt}
			groups[s.DirectoryKey] = g
		}
		g["count"] = integer(g["count"]) + 1
	}
	result.Sessions = unique
	for _, g := range groups {
		result.Groups = append(result.Groups, g)
	}
	slices.SortFunc(result.Groups, func(a, b M) int { return strings.Compare(str(b["updatedAt"]), str(a["updatedAt"])) })
}

// ResumeCommand returns a portable command for the terminal's current directory.
// IDs are restricted to shell-safe session identifiers before interpolation.
func ResumeCommand(s Session) (string, error) {
	if !s.Resumable || directoryKey(s.Directory) == "" || (!uuidID.MatchString(s.ID) && !(s.Client == "opencode" && ocID.MatchString(s.ID))) {
		return "", errors.New("会话目录或 ID 无效")
	}
	arg := map[string]string{"codex": "resume", "claude": "--resume", "opencode": "--session"}[s.Client]
	if arg == "" {
		return "", errors.New("未知会话客户端")
	}
	return s.Client + " " + arg + " " + s.ID, nil
}

type SessionManager struct {
	tasks    sync.WaitGroup
	mu       sync.Mutex
	Paths    SessionPaths
	data     SessionScan
	started  bool
	OnChange func()
	ctx      context.Context
}

func NewSessionManager(ctx context.Context, paths SessionPaths) *SessionManager {
	return &SessionManager{Paths: paths, ctx: ctx, data: SessionScan{Sessions: []Session{}, Groups: []M{}, Warnings: []string{}, Sources: []M{}}}
}

// Status is used by frequent UI snapshots; it must not copy the session catalogue.
func (s *SessionManager) Status() M {
	s.mu.Lock()
	defer s.mu.Unlock()
	return M{"loading": s.data.Loading, "deleting": s.data.Deleting, "error": s.data.Error, "scannedAt": s.data.ScannedAt}
}
func (s *SessionManager) Snapshot() SessionScan {
	s.mu.Lock()
	defer s.mu.Unlock()
	return copyOf(s.data)
}
func (s *SessionManager) Refresh() bool {
	s.mu.Lock()
	if s.data.Loading || s.data.Deleting || s.ctx.Err() != nil {
		s.mu.Unlock()
		return false
	}
	s.started = true
	s.data.Loading = true
	s.data.Error = ""
	s.tasks.Add(1)
	s.mu.Unlock()
	s.emit()
	go func() {
		defer s.tasks.Done()
		data, e := ScanSessions(s.ctx, s.Paths)
		s.mu.Lock()
		if e != nil {
			s.data.Error = e.Error()
			s.data.Loading = false
		} else {
			s.data = data
		}
		s.mu.Unlock()
		s.emit()
	}()
	return true
}
func (s *SessionManager) emit() {
	if s.OnChange != nil {
		s.OnChange()
	}
}
func (s *SessionManager) Ensure() {
	s.mu.Lock()
	started := s.started
	s.mu.Unlock()
	if !started {
		s.Refresh()
	}
}
func (s *SessionManager) Selected(input M) ([]Session, error) {
	keys := stringsOf(input["keys"])
	group := str(input["directoryKey"])
	if len(keys) == 0 || len(keys) > 100 || group == "" {
		return nil, errors.New("请选择同一目录中的有效会话")
	}
	snapshot := s.Snapshot()
	if snapshot.Loading || snapshot.Deleting {
		return nil, errors.New("会话扫描或删除正在进行")
	}
	out := []Session{}
	seen := map[string]bool{}
	for _, key := range keys {
		if seen[key] {
			continue
		}
		found := false
		for _, row := range snapshot.Sessions {
			if row.Key == key && row.DirectoryKey == group {
				out = append(out, row)
				found = true
				break
			}
		}
		if !found {
			return nil, errors.New("会话不属于所选目录，请刷新列表")
		}
		seen[key] = true
	}
	return out, nil
}

func (s *SessionManager) Wait() { s.tasks.Wait() }
