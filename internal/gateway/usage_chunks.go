package gateway

import (
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"modernc.org/sqlite"
)

const usageChunkBytes int64 = 64 << 20
const usageChunkRows int64 = 100000
const chunkSchema = `CREATE TABLE IF NOT EXISTS usage_requests(seq INTEGER PRIMARY KEY,id TEXT NOT NULL UNIQUE,startedAt INTEGER NOT NULL,client TEXT NOT NULL,providerId TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,endpoint TEXT NOT NULL,status INTEGER NOT NULL,outcome TEXT NOT NULL,durationMs REAL,firstTokenMs REAL,streaming INTEGER NOT NULL,inputTokens INTEGER,newInputTokens INTEGER,outputTokens INTEGER,cacheReadTokens INTEGER,cacheWriteTokens INTEGER,reasoningTokens INTEGER,totalTokens INTEGER,usageState TEXT NOT NULL,usageNote TEXT,reasoningEffort TEXT,upstreamStatus INTEGER,errorMessage TEXT,upstreamRequestId TEXT);CREATE INDEX IF NOT EXISTS usage_started ON usage_requests(startedAt DESC,seq DESC);CREATE INDEX IF NOT EXISTS usage_dimensions ON usage_requests(client,providerId,model,startedAt DESC);CREATE INDEX IF NOT EXISTS usage_status ON usage_requests(status,startedAt DESC);CREATE INDEX IF NOT EXISTS usage_upstream_id ON usage_requests(upstreamRequestId);`

var usageChunkName = regexp.MustCompile(`^requests-(\d{6})-(\d{4})\.sqlite$`)

type usageChunk struct {
	Name, Month                  string
	Rows, Bytes, MaxSeq, FirstAt int64
}
type UsageDB struct {
	readers           sync.RWMutex // Delete and Close must not invalidate a live read view.
	mu                sync.Mutex
	db                *sql.DB // Small durable sequence and deletion journal, never request payloads.
	dir               string
	chunks            []*usageChunk
	cache             map[string]*sql.DB
	order             []string
	next              int64
	maxBytes, maxRows int64
	closed            bool
	saved, failed     atomic.Int64
	lastError         atomic.Value
}

func init() {
	e := sqlite.RegisterDeterministicScalarFunction("mygateway_bucket", 2, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		timestamp, ok := args[0].(int64)
		if !ok {
			return nil, errors.New("invalid chart timestamp")
		}
		return chartBucket(time.UnixMilli(timestamp), str(args[1])), nil
	})
	if e != nil {
		panic(e)
	}
}
func chartBucket(t time.Time, bucket string) string {
	t = t.In(time.Local)
	switch bucket {
	case "hour":
		return t.Add(-time.Duration(t.Minute())*time.Minute - time.Duration(t.Second())*time.Second - time.Duration(t.Nanosecond())).Format(time.RFC3339)
	case "month":
		return t.Format("2006-01")
	default:
		return t.Format("2006-01-02")
	}
}
func OpenUsage(root string) (result *UsageDB, err error) {
	dir := filepath.Join(root, "usage")
	if err = os.MkdirAll(filepath.Join(dir, "chunks"), 0700); err != nil {
		return nil, err
	}
	if _, err = safeLocalPath(filepath.Join(dir, "chunks"), false); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", filepath.Join(dir, "catalog.sqlite"))
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	u := &UsageDB{db: db, dir: dir, cache: map[string]*sql.DB{}, maxBytes: usageChunkBytes, maxRows: usageChunkRows}
	defer func() {
		if err != nil {
			u.Close()
		}
	}()
	var version int
	if err = db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version > 1 {
		return nil, errors.New("日志分片索引版本不支持")
	}
	_, err = db.Exec(`PRAGMA busy_timeout=5000;PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA journal_size_limit=8388608;CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value INTEGER NOT NULL);INSERT OR IGNORE INTO metadata VALUES('sequence',0);CREATE TABLE IF NOT EXISTS pending_deletions(id TEXT PRIMARY KEY,chunk TEXT NOT NULL);PRAGMA user_version=1;`)
	if err != nil {
		return nil, err
	}
	if err = db.QueryRow("SELECT value FROM metadata WHERE key='sequence'").Scan(&u.next); err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(filepath.Join(dir, "chunks"))
	if err != nil {
		return nil, err
	}
	for _, entry := range entries {
		match := usageChunkName.FindStringSubmatch(entry.Name())
		if match == nil {
			continue
		}
		if !entry.Type().IsRegular() {
			return nil, errors.New("日志分片路径异常")
		}
		c := &usageChunk{Name: entry.Name(), Month: match[1]}
		u.chunks = append(u.chunks, c)
		chunk, e := u.chunk(c, false)
		if e != nil {
			return nil, e
		}
		r, e := first(chunk, "SELECT COUNT(*) AS n,MIN(startedAt) AS first,COALESCE(MAX(seq),0) AS seq FROM usage_requests")
		if e != nil {
			return nil, e
		}
		c.Rows = int64(num(r["n"]))
		c.FirstAt = int64(num(r["first"]))
		c.MaxSeq = int64(num(r["seq"]))
		u.next = max(u.next, c.MaxSeq)
		if e = u.measure(c, chunk); e != nil {
			return nil, e
		}
	}
	slices.SortFunc(u.chunks, func(a, b *usageChunk) int { return strings.Compare(a.Name, b.Name) })
	if _, err = db.Exec("UPDATE metadata SET value=? WHERE key='sequence'", u.next); err != nil {
		return nil, err
	}
	if err = u.cleanupDeletions(); err != nil {
		return nil, err
	}
	if err = u.migrateLegacy(); err != nil {
		return nil, err
	}
	return u, nil
}
func (u *UsageDB) chunk(c *usageChunk, create bool) (*sql.DB, error) {
	if db := u.cache[c.Name]; db != nil {
		u.order = slices.DeleteFunc(u.order, func(n string) bool { return n == c.Name })
		u.order = append(u.order, c.Name)
		return db, nil
	}
	path := filepath.Join(u.dir, "chunks", c.Name)
	if _, e := safeLocalPath(path, create); e != nil {
		return nil, e
	}
	if !create && !regular(path) {
		return nil, errors.New("日志分片缺失，未跳过历史记录")
	}
	db, e := sql.Open("sqlite", path)
	if e != nil {
		return nil, e
	}
	db.SetMaxOpenConns(1)
	fail := func(e error) (*sql.DB, error) { db.Close(); return nil, e }
	var version int
	if e = db.QueryRow("PRAGMA user_version").Scan(&version); e != nil || version > 1 {
		return fail(errors.New("日志分片版本无效"))
	}
	if !create && version < 1 {
		return fail(errors.New("日志分片格式无效"))
	}
	if _, e = db.Exec("PRAGMA busy_timeout=5000;PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA journal_size_limit=8388608;PRAGMA wal_autocheckpoint=512;"); e != nil {
		return fail(e)
	}
	if create && version == 0 {
		if _, e = db.Exec("PRAGMA auto_vacuum=INCREMENTAL;" + chunkSchema + "PRAGMA user_version=1;"); e != nil {
			return fail(e)
		}
	}
	// Nullable additions are compatible with 0.4.62's explicit column lists. Keep
	// user_version=1 so rolling the executable back can still open and append logs.
	cols, e := tableColumns(db, "usage_requests")
	if e != nil {
		return fail(e)
	}
	missing := slices.DeleteFunc(strings.Split(routeColumns+","+effortColumns, ","), func(c string) bool { return slices.Contains(cols, c) })
	if len(missing) != 0 {
		tx, err := db.Begin()
		if err != nil {
			return fail(err)
		}
		for _, col := range missing {
			if _, err = tx.Exec("ALTER TABLE usage_requests ADD COLUMN " + col + " TEXT"); err != nil {
				break
			}
		}
		if err == nil && slices.Contains(missing, "routeId") {
			_, err = tx.Exec("CREATE INDEX IF NOT EXISTS usage_real_route ON usage_requests(client,routeId,keyId,upstreamModel,endpoint,startedAt DESC,seq DESC) WHERE routeId IS NOT NULL AND COALESCE(requestSource,'')!='route-test'")
		}
		if err != nil {
			tx.Rollback()
			return fail(err)
		}
		if err = tx.Commit(); err != nil {
			return fail(err)
		}
	}
	if len(u.order) >= 4 {
		name := u.order[0]
		if e = u.cache[name].Close(); e != nil {
			return fail(e)
		}
		delete(u.cache, name)
		u.order = u.order[1:]
	}
	u.cache[c.Name] = db
	u.order = append(u.order, c.Name)
	return db, nil
}
func (u *UsageDB) measure(c *usageChunk, db *sql.DB) error {
	var pages, size int64
	if e := db.QueryRow("PRAGMA page_count").Scan(&pages); e != nil {
		return e
	}
	if e := db.QueryRow("PRAGMA page_size").Scan(&size); e != nil {
		return e
	}
	c.Bytes = pages * size
	return nil
}
func (u *UsageDB) migrateLegacy() error {
	var migrated int
	e := u.db.QueryRow("SELECT value FROM metadata WHERE key='legacy_migrated'").Scan(&migrated)
	if e == nil && migrated == 1 {
		return nil
	}
	if e != nil && !errors.Is(e, sql.ErrNoRows) {
		return e
	}
	path := filepath.Join(u.dir, "usage.sqlite")
	if !regular(path) {
		return nil
	}
	old, e := sql.Open("sqlite", path)
	if e != nil {
		return e
	}
	old.SetMaxOpenConns(1)
	defer old.Close()
	var version int
	if e = old.QueryRow("PRAGMA user_version").Scan(&version); e != nil || version > 2 {
		return errors.New("旧日志数据库版本不支持，原文件保留")
	}
	columns, e := tableColumns(old, "usage_requests")
	if e != nil {
		return e
	}
	if len(columns) == 0 {
		return errors.New("旧日志数据库缺少请求表")
	}
	names := strings.Split(usageColumns, ",")
	selected := []string{}
	for _, name := range names {
		if slices.Contains(columns, name) {
			selected = append(selected, name)
		} else {
			selected = append(selected, "NULL AS "+name)
		}
	}
	// Bounded batches permit resumable migration without loading the database into memory.
	var after int64
	for {
		batch, e := queryMaps(old, "SELECT seq,"+strings.Join(selected, ",")+" FROM usage_requests WHERE seq>? ORDER BY seq LIMIT 500", after)
		if e != nil {
			return e
		}
		if len(batch) == 0 {
			break
		}
		for _, row := range batch {
			after = int64(num(row["seq"]))
			if e = u.Record(row); e != nil {
				return e
			}
		}
	}
	if _, e = u.db.Exec("INSERT INTO metadata(key,value) VALUES('legacy_migrated',1) ON CONFLICT(key) DO UPDATE SET value=1"); e != nil {
		return e
	}
	if _, e = old.Exec("PRAGMA wal_checkpoint(TRUNCATE)"); e != nil {
		return e
	}
	if e = old.Close(); e != nil {
		return e
	}
	if e = os.Rename(path, path+".migrated"); e != nil {
		return fmt.Errorf("日志已迁入分片，旧数据库备份重命名失败: %w", e)
	}
	return nil
}
func (u *UsageDB) Record(input M) (err error) {
	u.mu.Lock()
	defer u.mu.Unlock()
	defer func() {
		if err != nil {
			u.failed.Add(1)
			u.lastError.Store(err.Error())
		}
	}()
	if u.closed {
		return errors.New("日志数据库已关闭")
	}
	row := copyOf(input)
	for _, key := range []string{"requestedReasoningEffort", "reportedReasoningEffort"} {
		row[key] = nilIfEmpty(knownEffort(row[key]))
	}
	if str(row["id"]) == "" || len(str(row["id"])) > 256 || !slices.Contains(RoutingClients, str(row["client"])) || num(row["startedAt"]) <= 0 {
		return errors.New("无效请求记录")
	}
	month := time.UnixMilli(int64(num(row["startedAt"]))).UTC().Format("200601")
	if len(month) != 6 {
		return errors.New("请求日期超出日志范围")
	}
	// Request IDs are generated once per request. Restrict migration deduplication
	// to its immutable request month so writes never scan unrelated historical files.
	for _, c := range u.chunks {
		if c.Month != month {
			continue
		}
		db, e := u.chunk(c, false)
		if e != nil {
			return e
		}
		var found int
		e = db.QueryRow("SELECT 1 FROM usage_requests WHERE id=?", row["id"]).Scan(&found)
		if e == nil {
			return nil
		}
		if !errors.Is(e, sql.ErrNoRows) {
			return e
		}
	}
	for k, v := range (M{"provider": "未路由", "providerId": "", "model": "未知模型", "usageState": "missing", "streaming": 0, "endpoint": "", "status": 0, "outcome": "rejected"}) {
		if row[k] == nil {
			row[k] = v
		}
	}
	for _, key := range []string{"provider", "model", "endpoint", "errorMessage", "usageNote", "upstreamRequestId", "reasoningEffort", "clientModel", "upstreamModel", "routeId", "providerName", "keyId", "keyLabel"} {
		if v := str(row[key]); len(v) > 8192 {
			row[key] = v[:8192]
		}
	}
	var c *usageChunk
	part := 0
	for _, candidate := range u.chunks {
		if candidate.Month != month {
			continue
		}
		part++
		if candidate.Rows < u.maxRows && candidate.Bytes < u.maxBytes {
			c = candidate
		}
	}
	if c == nil {
		c = &usageChunk{Name: fmt.Sprintf("requests-%s-%04d.sqlite", month, part+1), Month: month}
		if _, e := u.chunk(c, true); e != nil {
			return e
		}
		u.chunks = append(u.chunks, c)
	}
	db, e := u.chunk(c, false)
	if e != nil {
		return e
	}
	u.next++
	if _, e = u.db.Exec("UPDATE metadata SET value=? WHERE key='sequence'", u.next); e != nil {
		return e
	}
	keys := strings.Split(usageColumns, ",")
	args := []any{u.next}
	for _, key := range keys {
		args = append(args, row[key])
	}
	if _, e = db.Exec("INSERT INTO usage_requests(seq,"+usageColumns+") VALUES("+strings.TrimRight(strings.Repeat("?,", len(args)), ",")+")", args...); e != nil {
		return e
	}
	c.Rows++
	at := int64(num(row["startedAt"]))
	if c.FirstAt == 0 || at < c.FirstAt {
		c.FirstAt = at
	}
	c.MaxSeq = u.next
	if e = u.measure(c, db); e != nil {
		return e
	}
	u.saved.Add(1)
	return nil
}
func (u *UsageDB) Status() M {
	u.mu.Lock()
	defer u.mu.Unlock()
	last, _ := u.lastError.Load().(string)
	var retained int64
	for _, c := range u.chunks {
		retained += c.Rows
	}
	return M{"totalRequests": retained, "error": last, "failedWrites": u.failed.Load(), "savedThisRun": u.saved.Load(), "pending": 0, "storage": "sqlite-chunks", "chunks": len(u.chunks), "chunkMaxBytes": u.maxBytes, "chunkMaxRows": u.maxRows}
}
func (u *UsageDB) Close() error {
	u.readers.Lock()
	defer u.readers.Unlock()
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.closed {
		return nil
	}
	u.closed = true
	errs := []error{}
	for _, db := range u.cache {
		_, e := db.Exec("PRAGMA wal_checkpoint(TRUNCATE)")
		errs = append(errs, e, db.Close())
	}
	u.cache = nil
	if u.db != nil {
		_, e := u.db.Exec("PRAGMA wal_checkpoint(TRUNCATE)")
		errs = append(errs, e, u.db.Close())
	}
	return errors.Join(errs...)
}
func (u *UsageDB) chunkWhere(q usageFilter, c *usageChunk, dim bool) (string, []any, error) {
	where, args := q.where(dim)
	pending, e := queryMaps(u.db, "SELECT id FROM pending_deletions WHERE chunk=?", c.Name)
	if e != nil {
		return "", nil, e
	}
	if len(pending) > 0 {
		where += " AND id NOT IN (" + strings.TrimRight(strings.Repeat("?,", len(pending)), ",") + ")"
		for _, r := range pending {
			args = append(args, r["id"])
		}
	}
	return where, args, nil
}
func (u *UsageDB) cleanupDeletions() error {
	pending, e := queryMaps(u.db, "SELECT id,chunk FROM pending_deletions")
	if e != nil {
		return e
	}
	groups := map[string][]any{}
	for _, r := range pending {
		groups[str(r["chunk"])] = append(groups[str(r["chunk"])], r["id"])
	}
	for name, ids := range groups {
		var c *usageChunk
		for _, candidate := range u.chunks {
			if candidate.Name == name {
				c = candidate
				break
			}
		}
		if c == nil {
			return errors.New("待清理日志分片缺失")
		}
		db, e := u.chunk(c, false)
		if e != nil {
			return e
		}
		_, e = db.Exec("DELETE FROM usage_requests WHERE id IN ("+strings.TrimRight(strings.Repeat("?,", len(ids)), ",")+")", ids...)
		if e != nil {
			return e
		}
		if e = db.QueryRow("SELECT COUNT(*),COALESCE(MIN(startedAt),0) FROM usage_requests").Scan(&c.Rows, &c.FirstAt); e != nil {
			return e
		}
		if _, e = db.Exec("PRAGMA incremental_vacuum(256);PRAGMA wal_checkpoint(TRUNCATE)"); e != nil {
			return e
		}
		if _, e = u.db.Exec("DELETE FROM pending_deletions WHERE chunk=?", name); e != nil {
			return e
		}
	}
	return nil
}
func (u *UsageDB) Delete(ids []string, execute bool) (M, error) {
	u.readers.Lock()
	defer u.readers.Unlock()
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.closed {
		return nil, errors.New("日志数据库已关闭")
	}
	if len(ids) < 1 || len(ids) > 500 {
		return nil, errors.New("请选择 1 至 500 条日志")
	}
	seen := map[string]bool{}
	args := []any{}
	for _, id := range ids {
		if id == "" || seen[id] {
			return nil, errors.New("日志 ID 无效或重复")
		}
		seen[id] = true
		args = append(args, id)
	}
	locations := map[string]string{}
	for _, c := range u.chunks {
		db, e := u.chunk(c, false)
		if e != nil {
			return nil, e
		}
		where, wa, e := u.chunkWhere(usageFilter{Snapshot: u.next, Client: "all", Status: "all"}, c, true)
		if e != nil {
			return nil, e
		}
		rows, e := queryMaps(db, "SELECT id FROM usage_requests"+where+" AND id IN ("+strings.TrimRight(strings.Repeat("?,", len(args)), ",")+")", append(wa, args...)...)
		if e != nil {
			return nil, e
		}
		for _, r := range rows {
			locations[str(r["id"])] = c.Name
		}
	}
	if len(locations) != len(ids) {
		return nil, errors.New("部分记录已改变，请刷新后重试")
	}
	if !execute {
		return M{"count": len(ids)}, nil
	}
	// A durable atomic tombstone transaction makes a batch invisible together across any number of chunks.
	tx, e := u.db.Begin()
	if e != nil {
		return nil, e
	}
	defer tx.Rollback()
	for id, name := range locations {
		if _, e = tx.Exec("INSERT INTO pending_deletions(id,chunk) VALUES(?,?)", id, name); e != nil {
			return nil, e
		}
	}
	if e = tx.Commit(); e != nil {
		return nil, e
	}
	cleanup := u.cleanupDeletions()
	return M{"count": len(ids), "deleted": len(ids), "cleanupPending": cleanup != nil}, nil
}
