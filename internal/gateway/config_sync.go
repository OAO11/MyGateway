package gateway

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"sort"
	"strings"
	"sync"

	"github.com/pelletier/go-toml/v2"
	"github.com/tailscale/hujson"
)

type configField struct {
	Exists bool
	Value  any
}
type configEdit struct {
	Keys  []string
	Field configField
}
type ConfigFile struct {
	Key, Path, Format                  string
	Before, Content, Original, Desired []byte
}
type ConfigPlan struct {
	Client      string
	Restoring   bool
	Files       []ConfigFile
	Conflicts   []M
	Changes     []configChange
	Token       string
	JournalHash string
}
type backupFile struct {
	Key      string  `json:"key"`
	Path     string  `json:"path"`
	Original *string `json:"original"`
	Applied  *string `json:"applied"`
	Desired  *string `json:"desired"`
}
type configJournal struct {
	Version int          `json:"version"`
	Client  string       `json:"client"`
	Time    string       `json:"time"`
	Files   []backupFile `json:"files"`
}
type ConfigSync struct {
	mu    sync.Mutex
	Dir   string
	Paths ClientPaths
	codec Codec
}

func NewConfigSync(dir string, paths ClientPaths, codec Codec) *ConfigSync {
	s := &ConfigSync{Dir: filepath.Join(dir, "backups"), Paths: paths, codec: codec}
	s.cleanupSafetyBackups()
	return s
}
func digest(b []byte) string {
	if b == nil {
		return "absent"
	}
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}
func readOptional(path string) ([]byte, error) {
	b, e := os.ReadFile(path)
	if os.IsNotExist(e) {
		return nil, nil
	}
	return b, e
}
func getField(m M, keys []string) configField {
	var v any = m
	for _, key := range keys {
		x, ok := v.(M)
		if !ok {
			return configField{}
		}
		v, ok = x[key]
		if !ok {
			return configField{}
		}
	}
	return configField{true, v}
}
func same(a, b any) bool {
	aa, _ := json.Marshal(a)
	bb, _ := json.Marshal(b)
	return bytes.Equal(aa, bb)
}
func setField(m M, keys []string, field configField) M {
	if len(keys) == 0 {
		if field.Exists {
			return cloneConfig(object(field.Value))
		}
		return M{}
	}
	target := m
	for _, k := range keys[:len(keys)-1] {
		next, ok := target[k].(M)
		if !ok {
			next = M{}
			target[k] = next
		}
		target = next
	}
	last := keys[len(keys)-1]
	if field.Exists {
		target[last] = cloneConfig(field.Value)
	} else {
		delete(target, last)
	}
	return m
}
func managedPaths(client, key string, objects ...M) [][]string {
	if key == "codexCatalog" {
		return [][]string{{}}
	}
	paths := [][]string{}
	add := func(keys ...string) { paths = append(paths, keys) }
	top := func(keys ...string) {
		for _, k := range keys {
			add(k)
		}
	}
	switch client {
	case "codex":
		top("model_provider", "model", "model_catalog_json", "model_context_window", "model_auto_compact_token_limit", "model_auto_compact_token_limit_scope", "model_supports_reasoning_summaries", "model_reasoning_effort", "model_reasoning_summary", "model_verbosity")
		add("model_providers", "my_gateway")
	case "claude":
		top("model", "modelPicker", "availableModels", "apiKeyHelper", "modelOverrides", "autoCompactEnabled", "autoCompactWindow")
		for _, o := range objects {
			for k := range object(o["env"]) {
				if claudeEnv.MatchString(k) {
					add("env", k)
				}
			}
		}
		for _, id := range managedClaudeCompactionIDs(objects...) {
			add("modelSettings", id, "autoCompactWindow")
		}

	case "opencode":
		top("model", "autoupdate")
		for _, k := range []string{"auto", "buffer", "reserved"} {
			add("compaction", k)
		}
		for _, o := range objects {
			for k := range object(o["provider"]) {
				if strings.HasPrefix(k, "my-gateway-") {
					add("provider", k)
				}
			}
		}
	case "pi":
		if key == "piModels" {
			for _, o := range objects {
				for k := range object(o["providers"]) {
					if strings.HasPrefix(k, "my-gateway-p_") {
						add("providers", k)
					}
				}
			}
		} else {
			top("defaultProvider", "defaultModel", "enabledModels")
			add("retry", "enabled")
			add("retry", "maxRetries")
			add("compaction", "enabled")
			for _, o := range objects {
				for k := range object(o["modelThinkingLevels"]) {
					if strings.HasPrefix(k, "my-gateway-p_") {
						add("modelThinkingLevels", k)
					}
				}
				for k := range object(object(o["compaction"])["modelOverrides"]) {
					if strings.HasPrefix(k, "my-gateway-p_") {
						add("compaction", "modelOverrides", k, "reserveTokens")
						add("compaction", "modelOverrides", k, "keepRecentTokens")
					}
				}
			}
		}
	}
	unique := map[string][]string{}
	for _, p := range paths {
		b, _ := json.Marshal(p)
		unique[string(b)] = p
	}
	keys := []string{}
	for k := range unique {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := [][]string{}
	for _, k := range keys {
		out = append(out, unique[k])
	}
	return out
}
func renderConfig(data []byte, format string, edits []configEdit) ([]byte, error) {
	if len(edits) == 0 {
		return data, nil
	}
	m, e := parseConfig(data, format)
	if e != nil {
		return nil, e
	}
	for _, edit := range edits {
		m = setField(m, edit.Keys, edit.Field)
	}
	if format == "toml" {
		return toml.Marshal(m)
	}
	if len(data) == 0 {
		data = []byte("{}")
	}
	v, e := hujson.Parse(slices.Clone(data))
	if e != nil {
		return nil, e
	}
	pointer := func(keys []string) string {
		out := ""
		for _, key := range keys {
			out += "/" + strings.ReplaceAll(strings.ReplaceAll(key, "~", "~0"), "/", "~1")
		}
		return out
	}
	patch := func(op, path string, value any) error {
		body, _ := json.Marshal([]M{{"op": op, "path": path, "value": value}})
		return v.Patch(body)
	}
	for _, edit := range edits {
		if len(edit.Keys) == 0 {
			b, e := json.MarshalIndent(edit.Field.Value, "", "  ")
			return b, e
		}
		path := pointer(edit.Keys)
		if !edit.Field.Exists {
			if v.Find(path) != nil {
				if e = patch("remove", path, nil); e != nil {
					return nil, e
				}
			}
			continue
		}
		for i := 1; i < len(edit.Keys); i++ {
			parent := pointer(edit.Keys[:i])
			node := v.Find(parent)
			if node == nil {
				if e = patch("add", parent, M{}); e != nil {
					return nil, e
				}
			} else if _, ok := node.Value.(*hujson.Object); !ok {
				if e = patch("replace", parent, M{}); e != nil {
					return nil, e
				}
			}
		}
		if e = patch("add", path, edit.Field.Value); e != nil {
			return nil, e
		}
	}
	v.Format()
	return v.Pack(), nil
}
func (s *ConfigSync) journalPath(client string) string { return filepath.Join(s.Dir, client+".json") }
func (s *ConfigSync) readJournal(client string) (*configJournal, []byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.currentJournalLocked(client)
}
func (s *ConfigSync) currentJournalLocked(client string) (*configJournal, []byte, error) {
	j, b, e := s.storedJournal(client)
	if e != nil {
		return nil, b, e
	}
	changed, err := s.recoverPendingLocked(client, b)
	if err != nil {
		return nil, nil, err
	}
	if changed {
		return s.storedJournal(client)
	}
	return j, b, nil
}
func (s *ConfigSync) storedJournal(client string) (*configJournal, []byte, error) {
	if !slices.Contains(RoutingClients, client) {
		return nil, nil, errors.New("未知客户端")
	}
	b, e := readOptional(s.journalPath(client))
	if e != nil || b == nil {
		return nil, b, e
	}
	j, e := s.parseJournal(client, b)
	return j, b, e
}
func (s *ConfigSync) parseJournal(client string, b []byte) (*configJournal, error) {
	j := &configJournal{}
	if e := json.Unmarshal(b, j); e != nil || j.Version != 3 || j.Client != client {
		return nil, errors.New("配置备份格式无效，已保留原文件")
	}
	seen := map[string]bool{}
	for _, f := range j.Files {
		if !slices.Contains(configFileKeys(client), f.Key) || filepath.Clean(f.Path) != filepath.Clean(s.Paths[f.Key]) || seen[f.Key] {
			return nil, errors.New("备份路径与当前客户端目录不匹配")
		}
		seen[f.Key] = true
	}
	if len(seen) != len(configFileKeys(client)) {
		return nil, errors.New("配置备份缺少文件")
	}
	return j, nil
}
func (s *ConfigSync) encode(b []byte) (*string, error) {
	if b == nil {
		return nil, nil
	}
	str, e := s.codec.Encrypt(string(b))
	return &str, e
}
func (s *ConfigSync) decode(b *string) ([]byte, error) {
	if b == nil {
		return nil, nil
	}
	str, e := s.codec.Decrypt(*b)
	return []byte(str), e
}
func (s *ConfigSync) List() ([]M, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []M{}
	for _, c := range RoutingClients {
		j, _, e := s.storedJournal(c)
		if e != nil {
			return nil, e
		}
		_, statErr := os.Lstat(s.journalPath(c) + ".pending")
		if statErr != nil && !os.IsNotExist(statErr) {
			return nil, statErr
		}
		if j != nil || statErr == nil {
			files := []string{}
			for _, k := range configFileKeys(c) {
				files = append(files, s.Paths[k])
			}
			stamp := ""
			if j != nil {
				stamp = j.Time
			}
			out = append(out, M{"client": c, "time": stamp, "files": files, "pending": statErr == nil})
		}
	}
	return out, nil
}
func (s *ConfigSync) Plan(client string, state State, restoring bool) (*ConfigPlan, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	j, jb, e := s.currentJournalLocked(client)
	if e != nil {
		return nil, e
	}
	if restoring && j == nil {
		return nil, errors.New("此客户端没有可恢复的备份")
	}
	current := map[string]M{}
	before := map[string][]byte{}
	for _, key := range configFileKeys(client) {
		b, e := readOptional(s.Paths[key])
		if e != nil {
			return nil, e
		}
		before[key] = b
		format := "jsonc"
		if key == "codex" {
			format = "toml"
		}
		m, e := parseConfig(b, format)
		if e != nil {
			return nil, fmt.Errorf("%s: %w", s.Paths[key], e)
		}
		current[key] = m
	}
	desired := map[string]M{}
	if !restoring {
		desired, e = BuildClientConfig(client, state, s.Paths, current)
		if e != nil {
			return nil, e
		}
	}
	plan := &ConfigPlan{Client: client, Restoring: restoring, Files: []ConfigFile{}, Conflicts: []M{}, JournalHash: digest(jb)}
	for _, key := range configFileKeys(client) {
		format := "jsonc"
		if key == "codex" {
			format = "toml"
		}
		originalBytes := before[key]
		var appliedBytes, intentBytes []byte
		prior := false
		if j != nil {
			for _, f := range j.Files {
				if f.Key == key {
					prior = true
					originalBytes, e = s.decode(f.Original)
					if e != nil {
						return nil, e
					}
					appliedBytes, e = s.decode(f.Applied)
					if e != nil {
						return nil, e
					}
					intentBytes, e = s.decode(f.Desired)
					if e != nil {
						return nil, e
					}
					break
				}
			}
		}
		original, e := parseConfig(originalBytes, format)
		if e != nil {
			return nil, e
		}
		baseline, e := parseConfig(appliedBytes, format)
		if e != nil {
			return nil, e
		}
		intent, e := parseConfig(intentBytes, format)
		if e != nil {
			return nil, e
		}
		if restoring {
			desired[key] = original
		}
		cur, dst := current[key], desired[key]
		paths := managedPaths(client, key, original, cur, dst, baseline)
		edits := []configEdit{}
		for _, keys := range paths {
			c, d, b := getField(cur, keys), getField(dst, keys), getField(baseline, keys)
			if sameConfig(c, d, format) {
				continue
			}
			soft := !restoring && prior && reflect.DeepEqual(keys, []string{"model"}) && sameConfig(d, getField(intent, keys), format)
			valid := false
			if soft {
				v := str(c.Value)
				if client == "codex" {
					for _, r := range Routes(state, client, "") {
						valid = valid || r.ID == v
					}
				}
				if client == "claude" {
					valid = slices.Contains(stringsOf(dst["availableModels"]), v)
				}
				if client == "opencode" {
					for pid, p := range object(dst["provider"]) {
						for mid := range object(object(p)["models"]) {
							valid = valid || pid+"/"+mid == v
						}
					}
				}
			}
			if valid {
				continue
			}
			change := previewChange(s.Paths[key], keys, c, d)
			plan.Changes = append(plan.Changes, change)
			if prior && !sameConfig(c, b, format) {
				plan.Conflicts = append(plan.Conflicts, M{"file": s.Paths[key], "field": strings.Join(keys, "."), "reason": "受管字段已被外部修改", "summary": change.summary()})
			}
			edits = append(edits, configEdit{keys, d})
		}
		merged := cloneConfig(cur)
		for _, edit := range edits {
			merged = setField(merged, edit.Keys, edit.Field)
		}
		parents := map[string][]string{}
		for _, p := range paths {
			for i := 1; i < len(p); i++ {
				parents[strings.Join(p[:i], "\x00")] = p[:i]
			}
		}
		sorted := [][]string{}
		for _, p := range parents {
			sorted = append(sorted, p)
		}
		slices.SortFunc(sorted, func(a, b []string) int { return len(b) - len(a) })
		for _, p := range sorted {
			f := getField(merged, p)
			if m, ok := f.Value.(M); ok && len(m) == 0 && !getField(dst, p).Exists {
				edit := configEdit{p, configField{}}
				edits = append(edits, edit)
				setField(merged, p, edit.Field)
			}
		}
		content, e := renderConfig(before[key], format, edits)
		if e != nil {
			return nil, e
		}
		if restoring && sameConfig(cur, baseline, format) {
			unmanaged, oldUnmanaged := cloneConfig(cur), cloneConfig(original)
			for _, p := range paths {
				unmanaged = setField(unmanaged, p, configField{})
				oldUnmanaged = setField(oldUnmanaged, p, configField{})
			}
			if sameConfig(unmanaged, oldUnmanaged, format) {
				content = originalBytes
			}
		}
		if restoring && originalBytes == nil && len(merged) == 0 {
			content = nil
		}
		dstBytes, e := json.Marshal(dst)
		if format == "toml" {
			dstBytes, e = toml.Marshal(dst)
		}
		if e != nil {
			return nil, e
		}
		plan.Files = append(plan.Files, ConfigFile{Key: key, Path: s.Paths[key], Format: format, Before: before[key], Content: content, Original: originalBytes, Desired: dstBytes})
	}
	stamp := M{"client": client, "restore": restoring, "journal": plan.JournalHash, "files": []M{}}
	for _, f := range plan.Files {
		stamp["files"] = append(stamp["files"].([]M), M{"path": f.Path, "before": digest(f.Before), "after": digest(f.Content)})
	}
	b, _ := json.Marshal(stamp)
	plan.Token = digest(b)
	return plan, nil
}
func (s *ConfigSync) Execute(plan *ConfigPlan, expected string, force bool) (M, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if expected != "" && expected != plan.Token {
		return nil, errors.New("配置在预览后变化，请重新确认")
	}
	if len(plan.Conflicts) > 0 && !force {
		return nil, errors.New("配置存在受管字段冲突，请确认合并")
	}
	_, jb, e := s.currentJournalLocked(plan.Client)
	if e != nil {
		return nil, e
	}
	if digest(jb) != plan.JournalHash {
		return nil, errors.New("配置备份在预览后发生变化")
	}
	journal := configJournal{Version: 3, Client: plan.Client, Time: Now(), Files: []backupFile{}}
	safety := configJournal{Version: 3, Client: plan.Client, Time: journal.Time, Files: []backupFile{}}
	for _, f := range plan.Files {
		b, e := readOptional(f.Path)
		if e != nil {
			return nil, e
		}
		if digest(b) != digest(f.Before) {
			return nil, errors.New("配置在写入前变化，未覆盖外部修改")
		}
		original, e := s.encode(f.Original)
		if e != nil {
			return nil, e
		}
		applied, e := s.encode(f.Content)
		if e != nil {
			return nil, e
		}
		desired, e := s.encode(f.Desired)
		if e != nil {
			return nil, e
		}
		saved, e := s.encode(f.Before)
		if e != nil {
			return nil, e
		}
		journal.Files = append(journal.Files, backupFile{Key: f.Key, Path: f.Path, Original: original, Applied: applied, Desired: desired})
		safety.Files = append(safety.Files, backupFile{Key: f.Key, Path: f.Path, Original: saved})
	}
	saveBytes, _ := json.MarshalIndent(safety, "", "  ")
	if e = AtomicWrite(filepath.Join(s.Dir, "safety", plan.Client+"-"+ID("")+".json"), saveBytes); e != nil {
		return nil, e
	}
	// Run after commit or rollback, while the sync lock is still held.
	defer s.cleanupSafetyBackups()
	journalBytes, _ := json.MarshalIndent(journal, "", "  ")
	pending := s.journalPath(plan.Client) + ".pending"
	receipt, e := json.Marshal(pendingConfig{Version: 4, Prior: plan.JournalHash, Restoring: plan.Restoring, Journal: journalBytes, Before: saveBytes})
	if e != nil {
		return nil, e
	}
	if e = AtomicWrite(pending, receipt); e != nil {
		return nil, e
	}
	written := []ConfigFile{}
	for _, f := range plan.Files {
		b, err := readOptional(f.Path)
		if err != nil {
			e = err
			break
		}
		if digest(b) != digest(f.Before) {
			e = errors.New("配置在写入期间变化，已停止")
			break
		}
		if e = replaceConfigFile(f.Path, f.Content); e != nil {
			break
		}
		written = append(written, f)
	}
	if e == nil {
		if plan.Restoring {
			e = os.Remove(s.journalPath(plan.Client))
		} else {
			e = AtomicWrite(s.journalPath(plan.Client), journalBytes)
		}
	}
	if e != nil {
		clean := true
		for i := len(written) - 1; i >= 0; i-- {
			f := written[i]
			actual, err := readOptional(f.Path)
			if err != nil || digest(actual) != digest(f.Content) {
				clean = false
				continue
			}
			if err = replaceConfigFile(f.Path, f.Before); err != nil {
				clean = false
			}
		}
		if clean {
			os.Remove(pending)
		}
		return nil, e
	}
	if e = os.Remove(pending); e != nil {
		return nil, e
	}
	files := []string{}
	for _, f := range plan.Files {
		files = append(files, f.Path)
	}
	return M{"client": plan.Client, "files": files, "time": journal.Time, "restored": plan.Restoring}, nil
}
