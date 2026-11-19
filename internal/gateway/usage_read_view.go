package gateway

import (
	"database/sql"
	"errors"
	"net/url"
	"path/filepath"
	"strings"
	"time"
)

// Records are append-only while the reader gate is held. Copy the small catalog
// and sequence boundary, not the databases. SQLite WAL readers never use the writer's handles.
type usageReadView struct {
	dir         string
	next        int64
	all, chunks []*usageChunk
	pending     map[string][]any
	cache       map[string]*sql.DB
	order       []string
}

func (u *UsageDB) readView(q usageFilter) (*usageReadView, error) {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.closed {
		return nil, errors.New("日志数据库已关闭")
	}
	view := &usageReadView{dir: u.dir, next: u.next, cache: map[string]*sql.DB{}, pending: map[string][]any{}}
	rows, err := queryMaps(u.db, "SELECT id,chunk FROM pending_deletions")
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		k := str(row["chunk"])
		view.pending[k] = append(view.pending[k], row["id"])
	}
	var first, last string
	if q.Start != nil {
		first = q.Start.UTC().Format("200601")
	}
	if q.End != nil {
		last = q.End.Add(-time.Nanosecond).UTC().Format("200601")
	}
	for _, c := range u.chunks {
		snapshot := *c
		view.all = append(view.all, &snapshot)
		if (first == "" || c.Month >= first) && (last == "" || c.Month <= last) {
			view.chunks = append(view.chunks, &snapshot)
		}
	}
	return view, nil
}

func (v *usageReadView) close() {
	for _, db := range v.cache {
		_ = db.Close()
	}
}
func (v *usageReadView) chunk(c *usageChunk) (*sql.DB, error) {
	if db := v.cache[c.Name]; db != nil {
		return db, nil
	}
	p, err := safeLocalPath(filepath.Join(v.dir, "chunks", c.Name), false)
	if err != nil {
		return nil, err
	}
	// file:///C:/... on Windows; URL escaping protects spaces, quotes and ?/#.
	path := filepath.ToSlash(p)
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	uri := url.URL{Scheme: "file", Path: path, RawQuery: "mode=ro&_pragma=busy_timeout(5000)"}
	db, err := sql.Open("sqlite", uri.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	var version int
	if err = db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != 1 {
		db.Close()
		if err != nil {
			return nil, err
		}
		return nil, errors.New("日志分片版本无效")
	}
	if len(v.order) >= 4 {
		oldest := v.order[0]
		v.cache[oldest].Close()
		delete(v.cache, oldest)
		v.order = v.order[1:]
	}
	v.order = append(v.order, c.Name)
	v.cache[c.Name] = db
	return db, nil
}
func (v *usageReadView) chunkWhere(q usageFilter, c *usageChunk, dim bool) (string, []any, error) {
	w, a := q.where(dim)
	ids := v.pending[c.Name]
	if len(ids) > 0 {
		w += " AND id NOT IN (" + strings.TrimRight(strings.Repeat("?,", len(ids)), ",") + ")"
		a = append(a, ids...)
	}
	return w, a, nil
}
func (v *usageReadView) history() (int64, int64, error) {
	var total, firstAt int64
	for _, c := range v.all {
		n, at := c.Rows, c.FirstAt
		if len(v.pending[c.Name]) > 0 {
			db, err := v.chunk(c)
			if err != nil {
				return 0, 0, err
			}
			w, a, _ := v.chunkWhere(usageFilter{Client: "all", Status: "all", Snapshot: v.next}, c, true)
			if err = db.QueryRow("SELECT COUNT(*),COALESCE(MIN(startedAt),0) FROM usage_requests"+w, a...).Scan(&n, &at); err != nil {
				return 0, 0, err
			}
		}
		total += n
		if at > 0 && (firstAt == 0 || at < firstAt) {
			firstAt = at
		}
	}
	return total, firstAt, nil
}
