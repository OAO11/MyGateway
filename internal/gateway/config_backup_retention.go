package gateway

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
)

const configSafetyBackupLimit = 5

var configSafetyBackupName = regexp.MustCompile(`^([a-z]+)-[0-9a-f]{32}\.json$`)

// Called before the syncer is published, or while Execute holds s.mu. Retention
// is maintenance: a locked old snapshot must not turn a successful save into an error.
func (s *ConfigSync) cleanupSafetyBackups() {
	if err := s.pruneSafetyBackups(); err != nil {
		log.Printf("客户端配置历史备份清理未完成，将在下次启动或同步时重试：%v", err)
	}
}

func (s *ConfigSync) pruneSafetyBackups() error {
	dir, err := filepath.Abs(filepath.Join(s.Dir, "safety"))
	if err != nil {
		return err
	}
	if _, err = safeBackupRetentionPath(dir, true); err != nil {
		return err
	}
	// An interrupted write may need an older snapshot even when another client saves.
	for _, client := range RoutingClients {
		if _, err := os.Lstat(s.journalPath(client) + ".pending"); err == nil {
			return nil
		} else if !os.IsNotExist(err) {
			return err
		}
	}
	entries, err := os.ReadDir(dir)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	type snapshot struct {
		path    string
		created time.Time
		info    os.FileInfo
	}
	candidates := []snapshot{}
	for _, entry := range entries {
		match := configSafetyBackupName.FindStringSubmatch(entry.Name())
		if len(match) != 2 || !slices.Contains(RoutingClients, match[1]) || !entry.Type().IsRegular() {
			continue
		}
		path := filepath.Join(dir, entry.Name())
		info, err := os.Lstat(path)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			continue
		}
		raw, err := os.ReadFile(path)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return err
		}
		var header struct {
			Version int    `json:"version"`
			Client  string `json:"client"`
			Time    string `json:"time"`
		}
		if json.Unmarshal(raw, &header) != nil || header.Version != 3 || header.Client != match[1] {
			continue
		}
		created, err := time.Parse(time.RFC3339Nano, header.Time)
		if err != nil {
			continue
		}
		candidates = append(candidates, snapshot{path, created, info})
	}
	slices.SortFunc(candidates, func(a, b snapshot) int {
		if order := b.created.Compare(a.created); order != 0 {
			return order
		}
		return strings.Compare(b.path, a.path)
	})
	failures := []error{}
	for _, old := range candidates[min(configSafetyBackupLimit, len(candidates)):] {
		// Delete only regular files directly inside this verified directory; never recurse.
		if filepath.Dir(old.path) != dir {
			return errors.New("配置备份清理路径越界")
		}
		if _, err = safeBackupRetentionPath(old.path, false); os.IsNotExist(err) {
			continue
		} else if err != nil {
			return err
		}
		current, err := os.Lstat(old.path)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return err
		}
		if !current.Mode().IsRegular() || !os.SameFile(old.info, current) || current.Size() != old.info.Size() || !current.ModTime().Equal(old.info.ModTime()) {
			failures = append(failures, fmt.Errorf("历史备份在清理前变化，已保留：%s", filepath.Base(old.path)))
			continue
		}
		if err = os.Remove(old.path); err != nil && !os.IsNotExist(err) {
			failures = append(failures, err)
		}
	}
	return errors.Join(failures...)
}
