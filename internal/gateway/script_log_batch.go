package gateway

import (
	"database/sql"
	"time"
)

const scriptLogRowLimit = 20000
const scriptLogMaxAge = 30 * 24 * time.Hour
const scriptLogBatchSize = 64
const scriptLogFlushInterval = 200 * time.Millisecond

type scriptLogEntry struct {
	at                                          int64
	run, id, name, pid, provider, level, cipher string
}
type logExecer interface {
	Exec(string, ...any) (sql.Result, error)
}

func pruneScriptLogs(db logExecer) (int64, error) {
	r, err := db.Exec(`DELETE FROM script_logs WHERE time<? OR seq<=(SELECT COALESCE(MAX(seq),0)-? FROM script_logs)`, time.Now().Add(-scriptLogMaxAge).UnixMilli(), scriptLogRowLimit)
	if err != nil {
		return 0, err
	}
	return r.RowsAffected()
}
func (l *ScriptLogs) recordFailure(n int, err error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.failed += n
	l.lastError = err.Error()
}
func (l *ScriptLogs) flush() error {
	l.batchMu.Lock()
	defer l.batchMu.Unlock()
	return l.flushLocked()
}
func (l *ScriptLogs) flushLocked() error {
	if l.timer != nil {
		l.timer.Stop()
		l.timer = nil
	}
	if len(l.pending) == 0 {
		return nil
	}
	batch := l.pending
	l.pending = nil
	err := l.writeBatch(batch)
	if err != nil {
		l.recordFailure(len(batch), err)
	}
	return err
}
func (l *ScriptLogs) writeBatch(batch []scriptLogEntry) error {
	tx, err := l.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	st, err := tx.Prepare(`INSERT INTO script_logs(time,runId,scriptId,scriptName,providerId,provider,level,cipher) VALUES(?,?,?,?,?,?,?,?)`)
	if err != nil {
		return err
	}
	defer st.Close()
	for _, r := range batch {
		if _, err = st.Exec(r.at, r.run, r.id, r.name, r.pid, r.provider, r.level, r.cipher); err != nil {
			return err
		}
	}
	if _, err = pruneScriptLogs(tx); err != nil {
		return err
	}
	return tx.Commit()
}
