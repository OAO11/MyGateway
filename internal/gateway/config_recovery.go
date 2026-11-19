package gateway

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// Both nested journals contain encrypted file contents. Keep the exact proposed
// journal bytes so its durable commit can be distinguished from a partial write.
type pendingConfig struct {
	Version   int    `json:"version"`
	Prior     string `json:"prior"`
	Restoring bool   `json:"restoring"`
	Journal   []byte `json:"journal"`
	Before    []byte `json:"before"`
}

func replaceConfigFile(path string, data []byte) error {
	if data != nil {
		return AtomicWrite(path, data)
	}
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

func (s *ConfigSync) legacyBefore(client, stamp string) (*configJournal, error) {
	dir := filepath.Join(s.Dir, "safety")
	if _, err := safeBackupRetentionPath(dir, false); err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var found *configJournal
	for _, entry := range entries {
		m := configSafetyBackupName.FindStringSubmatch(entry.Name())
		if len(m) != 2 || m[1] != client || !entry.Type().IsRegular() {
			continue
		}
		path := filepath.Join(dir, entry.Name())
		if _, err := safeBackupRetentionPath(path, false); err != nil {
			return nil, err
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		j, err := s.parseJournal(client, raw)
		if err != nil || j.Time != stamp {
			continue
		}
		if found != nil {
			return nil, errors.New("旧事务有多份同时间备份，已保留文件")
		}
		found = j
	}
	if found == nil {
		return nil, errors.New("未找到旧事务对应的写入前备份，已保留文件")
	}
	return found, nil
}

func (s *ConfigSync) recoverPendingLocked(client string, durable []byte) (bool, error) {
	pending := s.journalPath(client) + ".pending"
	if _, err := os.Lstat(pending); os.IsNotExist(err) {
		return false, nil
	} else if err != nil {
		return false, err
	}
	for _, p := range []string{pending, s.journalPath(client)} {
		if _, err := safeBackupRetentionPath(p, true); err != nil {
			return false, err
		}
	}
	raw, err := os.ReadFile(pending)
	if err != nil {
		return false, err
	}
	var tx pendingConfig
	if err = json.Unmarshal(raw, &tx); err != nil {
		return false, errors.New("配置事务记录损坏，未改动任何文件")
	}
	legacy := tx.Version == 3
	if legacy {
		tx.Journal = raw
	} else if tx.Version != 4 {
		return false, errors.New("未知的配置事务版本")
	}
	j, err := s.parseJournal(client, tx.Journal)
	if err != nil {
		return false, err
	}
	committed := digest(durable) == digest(tx.Journal) || !legacy && tx.Restoring && durable == nil
	if !legacy && !committed && digest(durable) != tx.Prior {
		return false, errors.New("配置备份已在事务外更改，未覆盖文件")
	}

	var before *configJournal
	if !committed && !legacy {
		before, err = s.parseJournal(client, tx.Before)
		if err != nil {
			return false, err
		}
		if before.Time != j.Time {
			return false, errors.New("配置事务的两个备份不匹配")
		}
	}
	type recoveryFile struct {
		key, path             string
		actual, after, before []byte
	}
	files := make([]recoveryFile, 0, len(j.Files))
	allAfter := true
	allOriginal := true
	for _, f := range j.Files {
		path := s.Paths[f.Key]
		if _, err := safeBackupRetentionPath(path, true); err != nil {
			return false, err
		}
		actual, err := readOptional(path)
		if err != nil {
			return false, err
		}
		after, err := s.decode(f.Applied)
		if err != nil {
			return false, err
		}
		original, err := s.decode(f.Original)
		if err != nil {
			return false, err
		}
		allAfter = allAfter && digest(actual) == digest(after)
		allOriginal = allOriginal && digest(actual) == digest(original)
		files = append(files, recoveryFile{key: f.Key, path: path, actual: actual, after: after})
	}
	if committed {
		// The journal is durable. No client file needs rewriting; subsequent Plan
		// performs its usual three-way conflict check, including later user edits.
		return true, os.Remove(pending)
	}
	if allAfter && (!legacy || durable == nil) {
		// Old receipts did not record the direction. With no durable journal, a
		// restored original is already detached; otherwise retain its recovery journal.
		if tx.Restoring || legacy && allOriginal {
			err = replaceConfigFile(s.journalPath(client), nil)
		} else {
			err = AtomicWrite(s.journalPath(client), tx.Journal)
		}
		if err != nil {
			return false, err
		}
		return true, os.Remove(pending)
	}
	if legacy {
		before, err = s.legacyBefore(client, j.Time)
		if err != nil {
			return false, err
		}
	}
	snapshots := map[string]*string{}
	for _, f := range before.Files {
		snapshots[f.Key] = f.Original
	}
	// Validate every file before rolling back even one. Unknown external edits
	// keep the entire receipt intact; repeated recovery is safe after another crash.
	for i := range files {
		f := &files[i]
		f.before, err = s.decode(snapshots[f.key])
		if err != nil {
			return false, err
		}
		if digest(f.actual) != digest(f.after) && digest(f.actual) != digest(f.before) {
			return false, fmt.Errorf("%s 在事务外被修改，未覆盖；请核对外部修改后重试", f.path)
		}
	}
	for _, f := range files {
		if digest(f.actual) == digest(f.before) {
			continue
		}
		current, err := readOptional(f.path)
		if err != nil {
			return false, err
		}
		if digest(current) != digest(f.actual) {
			return false, errors.New("配置在恢复期间变化，已停止")
		}
		if err = replaceConfigFile(f.path, f.before); err != nil {
			return false, err
		}
	}
	return true, os.Remove(pending)
}
