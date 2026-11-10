package updatepack

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

const cacheLockName = "active.lock"

var errCacheActive = errors.New("update cache is active")
var stagePattern = regexp.MustCompile(`^update-[0-9]+$`)
var payloadPattern = regexp.MustCompile(`^payload-[0-9]+$`)
var cachedPackagePattern = regexp.MustCompile(`^My-Gateway-(Setup|Update)-(\d+\.\d+\.\d+)-win-x64\.(exe|zip)(\.partial)?$`)

type cachedStage struct {
	dir, version, archive string
	modified              time.Time
}

// LeaseStage pins a download through the helper's readiness handshake. The helper
// opens the same shared lease before acknowledging readiness, so there is no gap.
func LeaseStage(dir string) (*os.File, error) {
	if err := SafePath(dir); err != nil {
		return nil, err
	}
	return cacheFileLock(filepath.Join(dir, cacheLockName), false, true)
}
func compareCacheVersion(a, b string) int {
	left, right := strings.Split(a, "."), strings.Split(b, ".")
	if len(left) != 3 {
		if len(right) == 3 {
			return -1
		}
		return 0
	}
	if len(right) != 3 {
		return 1
	}
	for i := range left {
		x, e1 := strconv.ParseUint(left[i], 10, 64)
		y, e2 := strconv.ParseUint(right[i], 10, 64)
		if e1 != nil || e2 != nil {
			return 0
		}
		if x < y {
			return -1
		}
		if x > y {
			return 1
		}
	}
	return 0
}
func inspectStage(root, dir string) (cachedStage, error) {
	result := cachedStage{dir: dir}
	rel, err := filepath.Rel(root, dir)
	if err != nil || !stagePattern.MatchString(rel) || filepath.Dir(dir) != root {
		return result, errors.New("invalid update cache child")
	}
	if err = SafePath(dir); err != nil {
		return result, err
	}
	err = filepath.WalkDir(dir, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if path == dir {
			return nil
		}
		if err := SafePath(path); err != nil {
			return err
		}
		relative, _ := filepath.Rel(dir, path)
		parts := strings.Split(relative, string(filepath.Separator))
		if d.IsDir() {
			if len(parts) != 1 || !payloadPattern.MatchString(parts[0]) {
				return errors.New("unknown cache directory")
			}
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return errors.New("non-regular cache file")
		}
		if len(parts) == 2 && payloadPattern.MatchString(parts[0]) && (parts[1] == "MyGateway.exe" || parts[1] == "manifest.json") {
			return nil
		}
		if len(parts) != 1 {
			return errors.New("unknown cache file")
		}
		if match := cachedPackagePattern.FindStringSubmatch(d.Name()); match != nil {
			if match[4] == "" && versionPattern.MatchString(match[2]) && (result.archive == "" || compareCacheVersion(match[2], result.version) > 0 || compareCacheVersion(match[2], result.version) == 0 && strings.HasSuffix(d.Name(), ".zip")) {
				result.version = match[2]
				result.archive = path
				result.modified = info.ModTime()
			}
			return nil
		}
		switch d.Name() {
		case cacheLockName, "helper.ready", "install.log", "helper-start.log", "update-helper.ps1":
			return nil
		}
		return errors.New("unknown cache file")
	})
	return result, err
}

// CleanupCache only handles the updater's private, recognized stage layout. It
// never traverses links, removes arbitrary temp content, or touches installed EXEs.
// Successful/obsolete stages are removed; at most one newer package is retained
// for a failed-install retry, for seven days. Extracted copies are never retained.
func CleanupCache(root, currentVersion string) error {
	if !versionPattern.MatchString(currentVersion) {
		return errors.New("invalid installed version")
	}
	root = filepath.Clean(root)
	if err := SafePath(root); err != nil {
		return err
	}
	entries, err := os.ReadDir(root)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	var stages []cachedStage
	for _, entry := range entries {
		if !entry.IsDir() || !stagePattern.MatchString(entry.Name()) {
			continue
		}
		stage, e := inspectStage(root, filepath.Join(root, entry.Name()))
		if e == nil {
			stages = append(stages, stage)
		}
	}
	sort.Slice(stages, func(i, j int) bool {
		if diff := compareCacheVersion(stages[i].version, stages[j].version); diff != 0 {
			return diff > 0
		}
		return stages[i].modified.After(stages[j].modified)
	})
	keep := ""
	for _, stage := range stages {
		if stage.archive != "" && compareCacheVersion(stage.version, currentVersion) > 0 && time.Since(stage.modified) < 7*24*time.Hour {
			keep = stage.dir
			break
		}
	}
	var failures []error
	for _, stage := range stages {
		lease, e := cacheFileLock(filepath.Join(stage.dir, cacheLockName), true, true)
		if e != nil {
			continue
		} // live download/helper, or another cleanup
		e = cleanStage(root, stage, stage.dir == keep)
		lease.Close()
		if errors.Is(e, errCacheActive) {
			continue
		}
		if e != nil {
			failures = append(failures, e)
			continue
		}
		if stage.dir != keep { // Recheck the same validated direct child before final removal.
			if _, e = inspectStage(root, stage.dir); e == nil {
				if e = os.Remove(filepath.Join(stage.dir, cacheLockName)); e == nil {
					e = os.Remove(stage.dir)
				}
			}
			if e != nil && !os.IsNotExist(e) {
				failures = append(failures, e)
			}
		}
	}
	removeFinishedReceipt(root)
	return errors.Join(failures...)
}
func cleanStage(root string, stage cachedStage, keep bool) error {
	if _, err := inspectStage(root, stage.dir); err != nil {
		return err
	}
	// Also detect pre-lease versions still holding their installer/log open.
	err := filepath.WalkDir(stage.dir, func(path string, d fs.DirEntry, e error) error {
		if e != nil {
			return e
		}
		if d.IsDir() || d.Name() == cacheLockName {
			return nil
		}
		f, e := cacheFileLock(path, true, false)
		if e != nil {
			return e
		}
		return f.Close()
	})
	if err != nil {
		return errCacheActive
	} // do not partially clear an active legacy transaction
	entries, err := os.ReadDir(stage.dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		path := filepath.Join(stage.dir, entry.Name())
		if entry.Name() == cacheLockName || keep && (path == stage.archive || entry.Name() == "install.log") {
			continue
		}
		if err := SafePath(path); err != nil {
			return err
		}
		if err := os.RemoveAll(path); err != nil {
			return err
		}
	}
	return nil
}

// One small failure receipt can explain an interrupted install. Successful
// receipts are removed once their inactive stage has been reclaimed.
func removeFinishedReceipt(root string) {
	path := filepath.Join(root, "update-result.json")
	if SafePath(path) != nil {
		return
	}
	file, err := os.Open(path)
	if err != nil {
		return
	}
	raw, err := io.ReadAll(io.LimitReader(file, 16<<10))
	file.Close()
	if err != nil {
		return
	}
	var result struct{ Status, LogPath string }
	if json.Unmarshal(raw, &result) != nil || (result.Status != "success" && result.Status != "error") {
		return
	}
	stage := filepath.Dir(result.LogPath)
	rel, err := filepath.Rel(root, stage)
	if err != nil || !stagePattern.MatchString(rel) {
		return
	}
	if _, err = os.Lstat(stage); os.IsNotExist(err) {
		_ = os.Remove(path)
	}
}
