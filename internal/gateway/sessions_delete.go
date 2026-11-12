package gateway

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

type sessionDBQuery struct {
	Table, Where string
	Args         []any
}
type sessionDBAction struct {
	Root, Path, Stamp string
	Queries           []sessionDBQuery
	Count             int
	Optional          bool
}
type sessionFileAction struct {
	Root, Path, Stamp, Kind string
	Content                 []byte
	Optional                bool
}
type SessionDeletePlan struct {
	Selected []Session
	Groups   []M
	Files    []sessionFileAction
	DBs      []sessionDBAction
	Token    string
	Warnings []string
}

func checkedSessionPath(root, path string) (string, error) {
	root, path = displayDirectory(root), displayDirectory(path)
	if !filepath.IsAbs(root) || !filepath.IsAbs(path) {
		return "", errors.New("会话文件必须使用完整本地路径")
	}
	root, e := filepath.Abs(root)
	if e != nil {
		return "", e
	}
	path, e = filepath.Abs(path)
	if e != nil {
		return "", e
	}
	if samePath(root, path) || !within(root, path) {
		return "", errors.New("会话文件超出已确认的数据目录")
	}
	return safeLocalPath(path, true)
}
func sessionDBFiles(ctx context.Context, root, client string) ([]string, error) {
	pattern := regexp.MustCompile(`^(state|logs|memories|goals|queue|thread_history)_\d+\.sqlite(\.bak(\..*)?)?$`)
	if client == "opencode" {
		pattern = regexp.MustCompile(`^opencode\.db(\.bak(\..*)?)?$`)
	}
	entries, e := os.ReadDir(root)
	if os.IsNotExist(e) {
		return []string{}, nil
	}
	if e != nil {
		return nil, e
	}
	paths := []string{}
	for _, entry := range entries {
		if entry.IsDir() && regexp.MustCompile(`(?i)^backups?([-_.]|$)`).MatchString(entry.Name()) {
			files, limited, e := deletionTree(ctx, filepath.Join(root, entry.Name()), 16, 50000)
			if e != nil || limited {
				return nil, errors.New("会话备份目录无法完整扫描")
			}
			for _, file := range files {
				if pattern.MatchString(filepath.Base(file)) {
					paths = append(paths, file)
				}
			}
		} else if entry.Type().IsRegular() && pattern.MatchString(entry.Name()) {
			paths = append(paths, filepath.Join(root, entry.Name()))
		}
	}
	slices.Sort(paths)
	for _, p := range paths {
		if _, e = checkedSessionPath(root, p); e != nil {
			return nil, e
		}
	}
	return paths, nil
}
func dbSchema(db queryer) (map[string][]string, error) {
	rows, e := queryMaps(db, "SELECT name FROM sqlite_master WHERE type='table'")
	if e != nil {
		return nil, e
	}
	out := map[string][]string{}
	for _, r := range rows {
		table := str(r["name"])
		if strings.HasPrefix(table, "sqlite_") {
			continue
		}
		cols, e := tableColumns(db, table)
		if e != nil {
			return nil, e
		}
		out[table] = cols
	}
	return out, nil
}
func deletionQueries(db queryer, client string, ids, rollouts []string) ([]sessionDBQuery, error) {
	schema, e := dbSchema(db)
	if e != nil {
		return nil, e
	}
	place := strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",")
	out := []sessionDBQuery{}
	names := []string{}
	for name := range schema {
		names = append(names, name)
	}
	slices.Sort(names)
	for _, table := range names {
		cols := schema[table]
		if strings.HasPrefix(table, "session_content_fts_") || strings.HasPrefix(table, "_") || table == "credential" || table == "account" {
			continue
		}
		refs := []string{"session_id"}
		if client == "codex" {
			refs = []string{"thread_id", "parent_thread_id", "child_thread_id"}
			if table == "threads" {
				refs = append(refs, "id")
			}
			if table == "jobs" {
				refs = append(refs, "job_key")
			}
		} else {
			if table == "session" {
				refs = append(refs, "id", "parent_id")
			}
			if table == "event" || table == "event_sequence" {
				refs = append(refs, "aggregate_id")
			}
		}
		conditions := []string{}
		args := []any{}
		for _, field := range refs {
			if slices.Contains(cols, field) {
				conditions = append(conditions, sqlQuote(field)+" IN ("+place+")")
				for _, id := range ids {
					args = append(args, id)
				}
			}
		}
		if client == "codex" && slices.Contains(cols, "rollout_path") && len(rollouts) > 0 {
			conditions = append(conditions, "rollout_path IN ("+strings.TrimSuffix(strings.Repeat("?,", len(rollouts)), ",")+")")
			for _, path := range rollouts {
				args = append(args, path)
			}
		}
		if client == "opencode" && table == "event" && slices.Contains(cols, "data") {
			for _, jsonPath := range []string{"$.sessionID", "$.session_id", "$.info.sessionID", "$.info.session_id", "$.part.sessionID", "$.properties.sessionID"} {
				conditions = append(conditions, "CASE WHEN json_valid(data) THEN json_extract(data,?) END IN ("+place+")")
				args = append(args, jsonPath)
				for _, id := range ids {
					args = append(args, id)
				}
			}
		}
		if len(conditions) > 0 {
			out = append(out, sessionDBQuery{table, strings.Join(conditions, " OR "), args})
		}
	}
	if client == "opencode" && slices.Contains(schema["scheduled_task"], "session_id") && slices.Contains(schema["scheduled_task_run"], "task_id") {
		args := []any{}
		for _, id := range ids {
			args = append(args, id)
		}
		out = append([]sessionDBQuery{{"scheduled_task_run", "task_id IN (SELECT id FROM scheduled_task WHERE session_id IN (" + place + "))", args}}, out...)
	}
	return out, nil
}
func dbDeletionStamp(db queryer, queries []sessionDBQuery) (string, int, error) {
	hashes := []string{}
	count := 0
	for _, q := range queries {
		rows, e := queryMaps(db, "SELECT * FROM "+sqlQuote(q.Table)+" WHERE "+q.Where, q.Args...)
		if e != nil {
			return "", 0, e
		}
		for _, row := range rows {
			b, _ := json.Marshal(row)
			hashes = append(hashes, q.Table+":"+digest(b))
			count++
		}
	}
	slices.Sort(hashes)
	b, _ := json.Marshal(hashes)
	return digest(b), count, nil
}

var sessionRefKeys = map[string]bool{"id": true, "sessionId": true, "session_id": true, "sessionID": true, "threadId": true, "thread_id": true, "parent_thread_id": true, "child_thread_id": true, "parentID": true, "parent_id": true, "leadSessionId": true}

func targetRef(value any, ids map[string]bool) bool {
	for key, v := range object(value) {
		if sessionRefKeys[key] && ids[str(v)] {
			return true
		}
	}
	return false
}
func includesSessionID(text string, ids map[string]bool) bool {
	for id := range ids {
		if strings.Contains(text, id) {
			return true
		}
	}
	return false
}
func scrubSessionJSON(value any, ids map[string]bool) any {
	switch v := value.(type) {
	case []any:
		out := []any{}
		for _, item := range v {
			if text, ok := item.(string); ok && ids[text] {
				continue
			}
			if targetRef(item, ids) {
				continue
			}
			out = append(out, scrubSessionJSON(item, ids))
		}
		return out
	case M:
		out := M{}
		last := ids[str(v["lastSessionId"])]
		for k, item := range v {
			if ids[k] {
				continue
			}
			if text, ok := item.(string); ok && ids[text] {
				continue
			}
			if last && regexp.MustCompile(`^last(Session|Cost|API|Tool|Duration|Lines|Total|Model|Fps)`).MatchString(k) {
				continue
			}
			if targetRef(item, ids) {
				continue
			}
			out[k] = scrubSessionJSON(item, ids)
		}
		return out
	case string:
		if includesSessionID(v, ids) && strings.ContainsAny(strings.TrimSpace(v)[:min(1, len(strings.TrimSpace(v)))], "[{") {
			var nested any
			if json.Unmarshal([]byte(v), &nested) == nil {
				b, _ := json.Marshal(scrubSessionJSON(nested, ids))
				return string(b)
			}
		}
	}
	return value
}
func rewriteSessionIndex(data []byte, kind string, ids map[string]bool) ([]byte, error) {
	if !includesSessionID(string(data), ids) {
		return data, nil
	}
	if kind == "json" {
		var v any
		if json.Unmarshal(bytes.TrimPrefix(data, []byte{0xef, 0xbb, 0xbf}), &v) != nil {
			return nil, errors.New("会话共享索引 JSON 损坏，未执行删除")
		}
		next := scrubSessionJSON(v, ids)
		if same(v, next) {
			return data, nil
		}
		return json.MarshalIndent(next, "", "  ")
	}
	out := []byte{}
	for _, line := range bytes.SplitAfter(data, []byte{'\n'}) {
		if !includesSessionID(string(line), ids) {
			out = append(out, line...)
			continue
		}
		if kind == "plain" {
			continue
		}
		var m M
		if json.Unmarshal(bytes.TrimPrefix(line, []byte{0xef, 0xbb, 0xbf}), &m) != nil {
			return nil, errors.New("含所选会话的索引行正在写入或损坏，请稍后重试")
		}
		if !targetRef(m, ids) && !targetRef(m["payload"], ids) {
			out = append(out, line...)
		}
	}
	return out, nil
}

type sessionIdentity struct{ id, parent, directory, rollout, file string }

func relatedSessions(ctx context.Context, root, client string, selected []Session) ([]string, []sessionIdentity, []string, error) {
	dbs, e := sessionDBFiles(ctx, root, client)
	if e != nil {
		return nil, nil, nil, e
	}
	records := []sessionIdentity{}
	for _, path := range dbs {
		db, e := openSessionDB(path, false)
		if e != nil {
			return nil, nil, nil, e
		}
		schema, e := dbSchema(db)
		if e != nil {
			db.Close()
			return nil, nil, nil, e
		}
		table := "threads"
		if client == "opencode" {
			table = "session"
		}
		if len(schema[table]) > 0 {
			fields := []string{}
			for _, field := range []string{"id", "cwd", "directory", "source", "parent_id", "rollout_path"} {
				if slices.Contains(schema[table], field) {
					fields = append(fields, sqlQuote(field))
				}
			}
			rows, e := queryMaps(db, "SELECT "+strings.Join(fields, ",")+" FROM "+sqlQuote(table))
			if e != nil {
				db.Close()
				return nil, nil, nil, e
			}
			for _, row := range rows {
				parent := str(row["parent_id"])
				if client == "codex" {
					source := M{}
					json.Unmarshal([]byte(str(row["source"])), &source)
					parent = str(object(object(source["subagent"])["thread_spawn"])["parent_thread_id"])
				}
				dir := str(row["cwd"])
				if dir == "" {
					dir = str(row["directory"])
				}
				records = append(records, sessionIdentity{id: str(row["id"]), parent: parent, directory: dir, rollout: str(row["rollout_path"])})
			}
		}
		if client == "codex" && slices.Contains(schema["thread_spawn_edges"], "parent_thread_id") && slices.Contains(schema["thread_spawn_edges"], "child_thread_id") {
			rows, e := queryMaps(db, "SELECT parent_thread_id,child_thread_id FROM thread_spawn_edges")
			if e != nil {
				db.Close()
				return nil, nil, nil, e
			}
			for _, row := range rows {
				records = append(records, sessionIdentity{id: str(row["child_thread_id"]), parent: str(row["parent_thread_id"])})
			}
		}
		db.Close()
	}
	folders := []string{"sessions", "archived_sessions"}
	if client == "opencode" {
		folders = []string{"storage/session"}
	}
	for _, folder := range folders {
		files, limited, e := deletionTree(ctx, filepath.Join(root, filepath.FromSlash(folder)), 16, 50000)
		if e != nil || limited {
			return nil, nil, nil, errors.New("会话目录无法完整扫描，未删除")
		}
		for _, file := range files {
			if client == "codex" && filepath.Ext(file) == ".jsonl" {
				rows, e := readJSONLines(file, 256<<10, false)
				if e != nil {
					return nil, nil, nil, e
				}
				for _, row := range rows {
					if row["type"] != "session_meta" {
						continue
					}
					meta := object(row["payload"])
					source := object(meta["source"])
					if text, ok := meta["source"].(string); ok {
						json.Unmarshal([]byte(text), &source)
					}
					records = append(records, sessionIdentity{id: str(meta["id"]), parent: str(object(object(source["subagent"])["thread_spawn"])["parent_thread_id"]), directory: str(meta["cwd"]), file: file})
					break
				}
			} else if client == "opencode" && filepath.Ext(file) == ".json" {
				b, e := os.ReadFile(file)
				if e != nil || len(b) > 64<<20 {
					return nil, nil, nil, errors.New("会话索引不可读或过大")
				}
				row := M{}
				if json.Unmarshal(b, &row) != nil {
					return nil, nil, nil, errors.New("会话索引 JSON 损坏")
				}
				parent := str(row["parentID"])
				if parent == "" {
					parent = str(row["parent_id"])
				}
				records = append(records, sessionIdentity{id: str(row["id"]), parent: parent, directory: str(row["directory"]), file: file})
			}
		}
	}
	ids := map[string]bool{}
	directories := map[string]map[string]bool{}
	for _, s := range selected {
		ids[s.ID] = true
		directories[s.ID] = map[string]bool{s.DirectoryKey: true}
	}
	changed := true
	for changed {
		changed = false
		for _, r := range records {
			if ids[r.parent] && !ids[r.id] {
				if client == "codex" && !uuidID.MatchString(r.id) || client == "opencode" && !ocID.MatchString(r.id) {
					return nil, nil, nil, errors.New("关联子会话 ID 无效")
				}
				ids[r.id] = true
				changed = true
			}
		}
	}
	for _, r := range records {
		if !ids[r.id] {
			continue
		}
		if r.parent != "" && !ids[r.parent] {
			selectedID := false
			for _, s := range selected {
				selectedID = selectedID || s.ID == r.id
			}
			if !selectedID {
				return nil, nil, nil, errors.New("关联子会话同时关联未选会话，未删除")
			}
		}
		if key := directoryKey(r.directory); key != "" {
			if directories[r.id] == nil {
				directories[r.id] = map[string]bool{}
			}
			directories[r.id][key] = true
			if len(directories[r.id]) > 1 {
				return nil, nil, nil, errors.New("同一会话 ID 出现在多个项目目录，未删除")
			}
		}
	}
	out := []string{}
	for id := range ids {
		out = append(out, id)
	}
	slices.Sort(out)
	return out, records, dbs, nil
}
func PlanSessionDeletion(ctx context.Context, paths SessionPaths, selected []Session) (*SessionDeletePlan, error) {
	if len(selected) == 0 || len(selected) > 100 {
		return nil, errors.New("请选择会话")
	}
	group := selected[0].DirectoryKey
	seen := map[string]bool{}
	for _, row := range selected {
		validID := uuidID.MatchString(row.ID)
		if row.Client == "opencode" {
			validID = ocID.MatchString(row.ID)
		}
		if !validID || !slices.Contains([]string{"codex", "claude", "opencode"}, row.Client) || group == "" || row.DirectoryKey != group || row.Key != row.Client+":"+row.ID+":"+group || seen[row.Key] {
			return nil, errors.New("请选择同一目录内 1–100 个有效会话")
		}
		seen[row.Key] = true
	}
	fresh, e := ScanSessions(ctx, paths)
	if e != nil {
		return nil, e
	}
	for _, s := range selected {
		found := false
		for _, row := range fresh.Sessions {
			if row.Client == s.Client && row.ID == s.ID && row.DirectoryKey != s.DirectoryKey {
				return nil, errors.New("同一会话 ID 出现在多个项目目录，未删除")
			}
			if row.Key == s.Key && row.DirectoryKey == s.DirectoryKey {
				found = true
			}
		}
		if !found {
			return nil, errors.New("所选会话发生变化，请刷新")
		}
	}
	plan := &SessionDeletePlan{Selected: slices.Clone(selected), Groups: []M{}, Files: []sessionFileAction{}, DBs: []sessionDBAction{}, Warnings: []string{}}
	actions := map[string]sessionFileAction{}
	for _, client := range []string{"codex", "claude", "opencode"} {
		chosen := []Session{}
		ids := map[string]bool{}
		root := paths[client]
		for _, s := range selected {
			if s.Client == client {
				chosen = append(chosen, s)
				ids[s.ID] = true
			}
		}
		if len(chosen) == 0 {
			continue
		}
		idList := []string{}
		records := []sessionIdentity{}
		dbs := []string{}
		if client != "claude" {
			idList, records, dbs, e = relatedSessions(ctx, root, client, chosen)
			if e != nil {
				return nil, e
			}
			for _, id := range idList {
				ids[id] = true
			}
		} else {
			for id := range ids {
				idList = append(idList, id)
			}
			slices.Sort(idList)
		}
		plan.Groups = append(plan.Groups, M{"client": client, "count": len(chosen), "related": len(ids) - len(chosen), "ids": idList, "directories": sessionScopeDirectories(chosen, idList, records)})
		addFile := func(path, kind string) (err error) {
			optional := !primarySessionFile(root, path, client, kind)
			defer func() {
				if err != nil && optional {
					plan.Warnings = append(plan.Warnings, "关联记录未清理："+filepath.Base(path)+"："+err.Error())
					err = nil
				}
			}()
			path, e := checkedSessionPath(root, path)
			if e != nil {
				return e
			}
			if current, ok := actions[path]; ok && current.Kind == "delete" {
				return nil
			}
			st, e := os.Stat(path)
			if os.IsNotExist(e) {
				return nil
			}
			if e != nil {
				return e
			}
			if !st.Mode().IsRegular() {
				return errors.New("会话删除目标不是普通文件")
			}
			if st.Size() > 256<<20 {
				return errors.New("所选会话或索引过大，无法安全删除")
			}
			b, e := os.ReadFile(path)
			if e != nil {
				return e
			}
			content := []byte(nil)
			if kind != "delete" {
				content, e = rewriteSessionIndex(b, kind, ids)
				if e != nil {
					return e
				}
				if bytes.Equal(b, content) {
					return nil
				}
			}
			actions[path] = sessionFileAction{Root: root, Path: path, Stamp: digest(b), Kind: kind, Content: content, Optional: optional}
			return nil
		}
		rollouts := []string{}
		for _, record := range records {
			if !ids[record.id] {
				continue
			}
			if record.file != "" {
				if e = addFile(record.file, "delete"); e != nil {
					return nil, e
				}
			}
			if record.rollout != "" {
				path, e := checkedSessionPath(root, record.rollout)
				if e != nil {
					return nil, e
				}
				rel, _ := filepath.Rel(root, path)
				first := strings.Split(filepath.ToSlash(rel), "/")[0]
				if filepath.Ext(path) != ".jsonl" || !slices.Contains([]string{"sessions", "archived_sessions"}, first) {
					return nil, errors.New("数据库会话文件路径异常")
				}
				if regular(path) {
					identityOK := false
					for _, r := range records {
						if samePath(displayDirectory(r.file), path) && r.id == record.id {
							identityOK = true
						}
						if samePath(displayDirectory(r.rollout), path) && r.id != record.id {
							return nil, errors.New("多个会话指向同一文件，未删除")
						}
					}
					if !identityOK {
						return nil, errors.New("会话文件与数据库身份不匹配")
					}
				}
				rollouts = append(rollouts, path)
				if e = addFile(path, "delete"); e != nil {
					return nil, e
				}
			}
		}
		for _, path := range dbs {
			db, e := openSessionDB(path, false)
			if e != nil {
				return nil, e
			}
			queries, e := deletionQueries(db, client, idList, rollouts)
			if e != nil {
				db.Close()
				return nil, e
			}
			stamp, count, e := dbDeletionStamp(db, queries)
			db.Close()
			if e != nil {
				return nil, e
			}
			if count > 0 {
				plan.DBs = append(plan.DBs, sessionDBAction{Root: root, Path: path, Stamp: stamp, Queries: queries, Count: count, Optional: !samePath(filepath.Dir(path), root) || client == "codex" && !regexp.MustCompile(`^state_\d+\.sqlite$`).MatchString(filepath.Base(path))})
			}
		}
		// Only recognized session-owned folders and index files are eligible.
		folders := []string{}
		switch client {
		case "codex":
			folders = []string{"sessions", "archived_sessions", "shell_snapshots", "shell-snapshots", "log", "logs"}
		case "claude":
			folders = []string{"projects", "file-history", "session-env", "tasks", "todos", "debug", "sessions", "shell-snapshots", "plans", "tool-results", "backups", "teams", "daemon/attach-journal", "daemon/dispatch", "daemon/pty-pids"}
		case "opencode":
			folders = []string{"storage", "tool-output", "log"}
		}
		entries, _ := os.ReadDir(root)
		for _, entry := range entries {
			if entry.IsDir() && regexp.MustCompile(`(?i)^backups?([-_.]|$)`).MatchString(entry.Name()) && !slices.Contains(folders, entry.Name()) {
				folders = append(folders, entry.Name())
			}
		}
		messageIDs := map[string]bool{}
		if client == "opencode" {
			for _, path := range dbs {
				db, e := openSessionDB(path, false)
				if e != nil {
					return nil, e
				}
				cols, _ := tableColumns(db, "message")
				if slices.Contains(cols, "session_id") && slices.Contains(cols, "id") {
					args := []any{}
					for _, id := range idList {
						args = append(args, id)
					}
					rows, e := queryMaps(db, "SELECT id FROM message WHERE session_id IN ("+strings.TrimSuffix(strings.Repeat("?,", len(idList)), ",")+")", args...)
					if e != nil {
						db.Close()
						return nil, e
					}
					for _, row := range rows {
						messageIDs[str(row["id"])] = true
					}
				}
				db.Close()
			}
		}
		if client == "opencode" {
			files, _, err := deletionTree(ctx, filepath.Join(root, "storage", "message"), 24, 100000)
			if err != nil {
				return nil, err
			}
			for _, file := range files {
				rel, _ := filepath.Rel(root, file)
				for _, part := range strings.Split(filepath.ToSlash(rel), "/") {
					if ids[part] {
						messageIDs[strings.TrimSuffix(filepath.Base(file), ".json")] = true
					}
				}
			}
		}
		for _, folder := range folders {
			files, limited, e := deletionTree(ctx, filepath.Join(root, filepath.FromSlash(folder)), 24, 100000)
			if e != nil || limited {
				return nil, errors.New("关联目录无法完整扫描，未删除")
			}
			for _, file := range files {
				if regexp.MustCompile(`\.(sqlite|db)(\.|$)`).MatchString(filepath.Base(file)) {
					continue
				}
				rel, _ := filepath.Rel(root, file)
				parts := strings.Split(filepath.ToSlash(rel), "/")
				owned := false
				for _, part := range parts {
					if ids[part] || messageIDs[strings.TrimSuffix(part, ".json")] {
						owned = true
					}
				}
				base := filepath.Base(file)
				for id := range ids {
					if strings.Contains(base, id) {
						owned = true
					}
				}
				if owned {
					if e = addFile(file, "delete"); e != nil {
						return nil, e
					}
					continue
				}
				if base == "sessions-index.json" || strings.HasPrefix(base, ".codex-global-state.json") {
					if e = addFile(file, "json"); e != nil {
						return nil, e
					}
				} else if regexp.MustCompile(`^(history|session_index)\.jsonl(\..*)?$`).MatchString(base) {
					if e = addFile(file, "jsonl"); e != nil {
						return nil, e
					}
				} else if folder == "log" || folder == "logs" {
					if e = addFile(file, "plain"); e != nil {
						return nil, e
					}
				} else if client == "claude" && filepath.Ext(file) == ".json" && slices.Contains([]string{"sessions", "tasks", "teams", "daemon/dispatch", "daemon/pty-pids", "backups"}, folder) {
					b, e := os.ReadFile(file)
					if e != nil {
						return nil, e
					}
					if includesSessionID(string(b), ids) {
						var value M
						if json.Unmarshal(b, &value) != nil {
							return nil, errors.New("会话关联 JSON 损坏")
						}
						kind := "json"
						if targetRef(value, ids) {
							kind = "delete"
						}
						if e = addFile(file, kind); e != nil {
							return nil, e
						}
					}
				}
			}
		}
		for _, entry := range entries {
			if !entry.Type().IsRegular() {
				continue
			}
			name := entry.Name()
			kind := ""
			if regexp.MustCompile(`^(history|session_index)\.jsonl(\..*)?$`).MatchString(name) {
				kind = "jsonl"
			}
			if strings.HasPrefix(name, ".codex-global-state.json") || client == "claude" && name == ".claude.json" {
				kind = "json"
			}
			if client == "claude" && (name == "daemon.log" || name == "auto-retry.log") {
				kind = "plain"
			}
			if kind != "" {
				if e = addFile(filepath.Join(root, name), kind); e != nil {
					return nil, e
				}
			}
		}
		if client == "claude" {
			if e = addFile(filepath.Join(root, "daemon", "roster.json"), "json"); e != nil {
				return nil, e
			}
			if strings.EqualFold(filepath.Base(root), ".claude") {
				sibling := filepath.Join(filepath.Dir(root), ".claude.json")
				if regular(sibling) {
					b, e := os.ReadFile(sibling)
					if e != nil {
						return nil, e
					}
					next, e := rewriteSessionIndex(b, "json", ids)
					if e != nil {
						return nil, e
					}
					if !bytes.Equal(b, next) {
						if _, e = safeLocalPath(sibling, false); e != nil {
							return nil, e
						}
						actions[sibling] = sessionFileAction{Root: filepath.Dir(root), Path: sibling, Stamp: digest(b), Kind: "json", Content: next, Optional: true}
					}
				}
			}
		}
		if e = collectSessionArtifacts(ctx, root, client, idList, dbs, actions); e != nil {
			plan.Warnings = append(plan.Warnings, "关联附件未全部清理："+e.Error())
		}
	}
	for _, action := range actions {
		plan.Files = append(plan.Files, action)
	}
	slices.SortFunc(plan.Files, func(a, b sessionFileAction) int { return strings.Compare(a.Path, b.Path) })
	// Confirmation authorizes session identities and project scope, not a
	// snapshot of shared history/log files which other clients keep appending to.
	b, _ := json.Marshal(plan.Groups)
	plan.Token = digest(b)
	return plan, nil
}
func ExecuteSessionDeletion(ctx context.Context, paths SessionPaths, plan *SessionDeletePlan, progress func(string)) (M, error) {
	fresh, e := PlanSessionDeletion(ctx, paths, plan.Selected)
	if e != nil {
		return nil, e
	}
	if fresh.Token != plan.Token {
		return nil, errors.New("所选会话或关联子会话的范围在确认后变化，请刷新后重新确认")
	}
	// Use newly read contents so unrelated index entries written while the
	// confirmation was open are preserved.
	plan = fresh
	warnings := slices.Clone(plan.Warnings)
	type locked struct {
		action sessionFileAction
		file   *os.File
	}
	locks := []locked{}
	defer func() {
		for _, lock := range locks {
			lock.file.Close()
		}
	}()
	for _, a := range plan.Files {
		if _, e = checkedSessionPath(a.Root, a.Path); e != nil {
			return nil, e
		}
		open := lockMutableFile
		if a.Kind == "delete" {
			open = openDeletableSessionFile
		}
		f, err := open(a.Path)
		if err == nil {
			data, readErr := io.ReadAll(io.LimitReader(f, (256<<20)+1))
			if readErr != nil || digest(data) != a.Stamp {
				err = errors.New("会话文件在锁定前发生变化")
			}
		}
		if err != nil {
			if f != nil {
				f.Close()
			}
			if a.Optional {
				warnings = append(warnings, "关联记录未清理："+filepath.Base(a.Path)+"："+err.Error())
				continue
			}
			return nil, fmt.Errorf("无法删除会话文件 %s，请关闭占用该会话的客户端后重试：%w", filepath.Base(a.Path), err)
		}
		locks = append(locks, locked{a, f})
	}
	type transaction struct {
		action sessionDBAction
		db     *sql.DB
		tx     *sql.Tx
	}
	transactions := []transaction{}
	defer func() {
		for _, t := range transactions {
			t.tx.Rollback()
			t.db.Close()
		}
	}()
	for _, a := range plan.DBs {
		prepare := func() (db *sql.DB, tx *sql.Tx, err error) {
			defer func() {
				if err != nil {
					if tx != nil {
						tx.Rollback()
					}
					if db != nil {
						db.Close()
					}
				}
			}()
			if _, err = checkedSessionPath(a.Root, a.Path); err != nil {
				return
			}
			db, err = openSessionDB(a.Path, true)
			if err != nil {
				return
			}
			if _, err = db.Exec("PRAGMA foreign_keys=ON;PRAGMA secure_delete=ON;"); err != nil {
				return
			}
			tx, err = db.BeginTx(ctx, nil)
			if err != nil {
				return
			}
			if _, err = tx.Exec("PRAGMA defer_foreign_keys=ON"); err != nil {
				return
			}
			stamp, _, stampErr := dbDeletionStamp(tx, a.Queries)
			if stampErr != nil {
				err = stampErr
				return
			}
			if stamp != a.Stamp {
				err = errors.New("会话数据库目标记录已变化")
				return
			}
			for _, q := range a.Queries {
				if _, err = tx.Exec("DELETE FROM "+sqlQuote(q.Table)+" WHERE "+q.Where, q.Args...); err != nil {
					return
				}
			}
			violations, checkErr := queryMaps(tx, "PRAGMA foreign_key_check")
			if checkErr != nil {
				err = checkErr
				return
			}
			if len(violations) > 0 {
				err = errors.New("数据库关联约束未通过")
				return
			}
			return
		}
		db, tx, err := prepare()
		if err != nil {
			if !a.Optional {
				return nil, err
			}
			warnings = append(warnings, "关联数据库未清理："+filepath.Base(a.Path)+"："+err.Error())
			continue
		}
		transactions = append(transactions, transaction{a, db, tx})
	}

	if progress != nil {
		progress("deleting")
	}
	errorsList := []string{}
	committed := []transaction{}
	for _, t := range transactions {
		if e = t.tx.Commit(); e != nil {
			if t.action.Optional {
				warnings = append(warnings, "关联数据库未清理："+filepath.Base(t.action.Path)+"："+e.Error())
				continue
			}
			errorsList = append(errorsList, e.Error())
			break
		}
		committed = append(committed, t)
	}
	if len(errorsList) == 0 {
		for _, lock := range locks {
			if lock.action.Kind == "delete" {
				e = deleteLockedFile(lock.file)
			} else {
				_, e = lock.file.Seek(0, io.SeekStart)
				if e == nil {
					_, e = lock.file.Write(lock.action.Content)
				}
				if e == nil {
					e = lock.file.Truncate(int64(len(lock.action.Content)))
				}
				if e == nil {
					e = lock.file.Sync()
				}
			}
			if e != nil {
				if lock.action.Optional {
					warnings = append(warnings, "关联记录未清理："+filepath.Base(lock.action.Path)+": "+e.Error())
				} else {
					errorsList = append(errorsList, filepath.Base(lock.action.Path)+": "+e.Error())
					break
				}
			}
		}
	}
	for _, lock := range locks {
		lock.file.Close()
	}
	if progress != nil {
		progress("cleaning")
	}
	for _, t := range committed {
		if _, e = t.db.Exec("PRAGMA wal_checkpoint(TRUNCATE)"); e != nil {
			warnings = append(warnings, "数据库 WAL 清理未完成："+filepath.Base(t.action.Path))
		}
		if _, e = t.db.Exec("VACUUM"); e != nil {
			warnings = append(warnings, "数据库空闲页清理未完成："+filepath.Base(t.action.Path))
		}
	}
	var remaining *SessionScan
	if len(errorsList) > 0 {
		scan, err := ScanSessions(ctx, paths)
		if err == nil {
			remaining = &scan
		}
	}
	return sessionDeletionResult(plan, errorsList, warnings, remaining), nil
}

type SessionRemoval struct {
	Client string `json:"client"`
	ID     string `json:"id"`
}

// A successful plan includes related sessions, which may live in other directories.
// After partial failure only selected, visible sessions can be confirmed by a complete scan.
func sessionDeletionResult(plan *SessionDeletePlan, errorsList, warnings []string, remaining *SessionScan) M {
	removed := []SessionRemoval{}
	confirmed := map[SessionRemoval]bool{}
	if len(errorsList) == 0 {
		for _, group := range plan.Groups {
			for _, id := range stringsOf(group["ids"]) {
				identity := SessionRemoval{Client: str(group["client"]), ID: id}
				if !confirmed[identity] {
					removed = append(removed, identity)
					confirmed[identity] = true
				}
			}
		}
	} else if remaining != nil && !remaining.Truncated && remaining.Error == "" && len(remaining.Warnings) == 0 {
		present := map[SessionRemoval]bool{}
		for _, row := range remaining.Sessions {
			present[SessionRemoval{Client: row.Client, ID: row.ID}] = true
		}
		for _, row := range plan.Selected {
			identity := SessionRemoval{Client: row.Client, ID: row.ID}
			if !present[identity] && !confirmed[identity] {
				removed = append(removed, identity)
				confirmed[identity] = true
			}
		}
	}
	deleted := 0
	for _, row := range plan.Selected {
		if confirmed[SessionRemoval{Client: row.Client, ID: row.ID}] {
			deleted++
		}
	}
	return M{"deleted": deleted, "removed": removed, "partial": len(errorsList) > 0, "errors": errorsList, "warnings": warnings}
}

func (s *SessionManager) Delete(ctx context.Context, plan *SessionDeletePlan, progress func(string)) (M, error) {
	s.mu.Lock()
	if s.data.Deleting || s.data.Loading {
		s.mu.Unlock()
		return nil, errors.New("会话操作正在进行")
	}
	s.data.Deleting = true
	s.mu.Unlock()
	s.emit()
	defer func() { s.mu.Lock(); s.data.Deleting = false; s.mu.Unlock(); s.Refresh() }()
	result, err := ExecuteSessionDeletion(ctx, s.Paths, plan, progress)
	if err == nil {
		removed := map[SessionRemoval]bool{}
		for _, identity := range result["removed"].([]SessionRemoval) {
			removed[identity] = true
		}
		s.mu.Lock()
		s.data.Sessions = slices.DeleteFunc(s.data.Sessions, func(row Session) bool { return removed[SessionRemoval{Client: row.Client, ID: row.ID}] })
		rebuildSessionGroups(&s.data)
		s.mu.Unlock()
	}
	return result, err
}
func sessionScopeDirectories(chosen []Session, ids []string, records []sessionIdentity) []M {
	selected := map[string]bool{}
	dirs := map[string]string{}
	for _, s := range chosen {
		selected[s.ID] = true
		dirs[s.ID] = s.Directory
	}
	for _, r := range records {
		if dirs[r.id] == "" && r.directory != "" {
			dirs[r.id] = displayDirectory(r.directory)
		}
	}
	grouped := map[string]M{}
	for _, id := range ids {
		dir := dirs[id]
		key := directoryKey(dir)
		if dir == "" {
			dir = "目录不明"
		}
		group := grouped[key]
		if group == nil {
			group = M{"directoryKey": key, "directory": dir, "count": 0, "related": 0}
			grouped[key] = group
		}
		group["count"] = integer(group["count"]) + 1
		if !selected[id] {
			group["related"] = integer(group["related"]) + 1
		}
	}
	out := []M{}
	for _, g := range grouped {
		out = append(out, g)
	}
	slices.SortFunc(out, func(a, b M) int { return strings.Compare(str(a["directoryKey"]), str(b["directoryKey"])) })
	return out
}

// Shared indexes and sidecars are cleanup, not prerequisites for removing the
// authoritative transcript/session record. Their failures remain visible.
func primarySessionFile(root, path, client, kind string) bool {
	if kind != "delete" {
		return false
	}
	rel, err := filepath.Rel(displayDirectory(root), displayDirectory(path))
	if err != nil {
		return false
	}
	rel = filepath.ToSlash(rel)
	switch client {
	case "codex":
		return filepath.Ext(path) == ".jsonl" && (strings.HasPrefix(rel, "sessions/") || strings.HasPrefix(rel, "archived_sessions/"))
	case "claude":
		return filepath.Ext(path) == ".jsonl" && strings.HasPrefix(rel, "projects/")
	case "opencode":
		return filepath.Ext(path) == ".json" && strings.HasPrefix(rel, "storage/session/")
	}
	return false
}
