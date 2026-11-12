package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// Destructive operations require a complete, local tree. UI scans may skip a
// symlink or truncate a large directory; deletion must refuse those ambiguities.
func deletionTree(ctx context.Context, root string, depth, limit int) ([]string, bool, error) {
	if _, e := safeLocalPath(root, true); e != nil {
		return nil, false, e
	}
	out := []string{}
	if _, e := os.Lstat(root); os.IsNotExist(e) {
		return out, false, nil
	}
	e := filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if e := ctx.Err(); e != nil {
			return e
		}
		if entry.Type()&os.ModeSymlink != 0 {
			return errors.New("关联目录含符号链接或目录联接，无法确认删除范围")
		}
		rel, _ := filepath.Rel(root, path)
		if len(strings.Split(filepath.ToSlash(rel), "/")) > depth+2 {
			return errors.New("关联目录过深，未执行删除")
		}
		if !entry.IsDir() {
			if !entry.Type().IsRegular() {
				return errors.New("关联路径不是普通文件")
			}
			out = append(out, path)
			if len(out) > limit {
				return errors.New("关联目录过大，未执行删除")
			}
		}
		return nil
	})
	return out, false, e
}

var artifactFieldNames = map[string]bool{"path": true, "file_path": true, "filePath": true, "outputPath": true, "output_path": true, "outputFile": true, "attachment_path": true, "image_path": true}

func artifactRefs(value any) []string {
	out := []string{}
	var walk func(any)
	walk = func(v any) {
		switch x := v.(type) {
		case []any:
			for _, item := range x {
				walk(item)
			}
		case M:
			for key, item := range x {
				if text, ok := item.(string); ok && artifactFieldNames[key] {
					out = append(out, text)
				} else {
					walk(item)
				}
			}
		}
	}
	walk(value)
	return out
}
func readSessionArtifact(path string) ([]byte, error) {
	if _, e := safeLocalPath(path, false); e != nil {
		return nil, e
	}
	st, e := os.Stat(path)
	if e != nil {
		return nil, e
	}
	if !st.Mode().IsRegular() || st.Size() > 256<<20 {
		return nil, errors.New("关联会话或附件过大，无法安全验证")
	}
	return os.ReadFile(path)
}
func collectSessionArtifacts(ctx context.Context, root, client string, ids []string, dbs []string, actions map[string]sessionFileAction) error {
	candidates := map[string]string{}
	allowed := map[string][]string{"codex": {"attachments", "thread-attachments"}, "claude": {"plans", "paste-cache", "shell-snapshots"}, "opencode": {"tool-output"}}[client]
	add := func(value string) error {
		if !filepath.IsAbs(value) {
			return nil
		}
		p := filepath.Clean(value)
		valid := false
		for _, folder := range allowed {
			if within(filepath.Join(root, folder), p) && !samePath(filepath.Join(root, folder), p) {
				valid = true
			}
		}
		if !valid {
			return nil
		}
		if _, e := checkedSessionPath(root, p); e != nil {
			return e
		}
		st, e := os.Stat(p)
		if os.IsNotExist(e) {
			return nil
		}
		if e != nil {
			return e
		}
		if !st.Mode().IsRegular() {
			return errors.New("关联附件路径指向目录，拒绝扩大删除范围")
		}
		candidates[strings.ToLower(p)] = p
		return nil
	}
	selectedPaths := map[string]bool{}
	for _, action := range actions {
		if action.Kind == "delete" && samePath(action.Root, root) {
			selectedPaths[strings.ToLower(action.Path)] = true
		}
	}
	for _, action := range actions {
		if !samePath(action.Root, root) || action.Kind != "delete" || !slices.Contains([]string{".jsonl", ".json"}, filepath.Ext(action.Path)) {
			continue
		}
		b, e := readSessionArtifact(action.Path)
		if e != nil {
			return e
		}
		chunks := [][]byte{b}
		if filepath.Ext(action.Path) == ".jsonl" {
			chunks = bytes.Split(b, []byte{'\n'})
		}
		for _, chunk := range chunks {
			var value any
			if json.Unmarshal(chunk, &value) != nil {
				continue
			}
			if client == "claude" {
				slug := str(object(value)["slug"])
				if regexp.MustCompile(`^[A-Za-z0-9_-]+$`).MatchString(slug) {
					if e = add(filepath.Join(root, "plans", slug+".md")); e != nil {
						return e
					}
				}
			}
			for _, ref := range artifactRefs(value) {
				if e = add(ref); e != nil {
					return e
				}
			}
		}
	}
	type check struct{ table, field, body string }
	checks := []check{}
	if client == "codex" {
		checks = []check{{"thread_attachments", "thread_id", "payload"}}
	} else if client == "opencode" {
		checks = []check{{"message", "session_id", "data"}, {"part", "session_id", "data"}}
	}
	otherBodies := []string{}
	for _, path := range dbs {
		db, e := openSessionDB(path, false)
		if e != nil {
			return e
		}
		schema, e := dbSchema(db)
		if e != nil {
			db.Close()
			return e
		}
		for _, check := range checks {
			cols := schema[check.table]
			if !slices.Contains(cols, check.field) || !slices.Contains(cols, check.body) {
				continue
			}
			rows, e := queryMaps(db, "SELECT "+sqlQuote(check.field)+" AS owner,"+sqlQuote(check.body)+" AS body FROM "+sqlQuote(check.table))
			if e != nil {
				db.Close()
				return e
			}
			for _, row := range rows {
				body := str(row["body"])
				if !slices.Contains(ids, str(row["owner"])) {
					otherBodies = append(otherBodies, body)
					continue
				}
				var value any
				if json.Unmarshal([]byte(body), &value) != nil {
					continue
				}
				for _, ref := range artifactRefs(value) {
					if e = add(ref); e != nil {
						db.Close()
						return e
					}
				}
			}
		}
		db.Close()
	}
	if len(candidates) == 0 {
		return nil
	}
	references := func(text string) bool {
		for _, path := range candidates {
			if strings.Contains(strings.ToLower(text), strings.ToLower(filepath.Base(path))) {
				return true
			}
			if samePath(filepath.Dir(path), filepath.Join(root, "plans")) && strings.Contains(text, `"`+strings.TrimSuffix(filepath.Base(path), ".md")+`"`) {
				return true
			}
		}
		return false
	}
	for _, body := range otherBodies {
		if references(body) {
			return errors.New("关联附件被未选会话引用，未执行删除")
		}
	}
	folders := map[string][]string{"codex": {"sessions", "archived_sessions"}, "claude": {"projects"}, "opencode": {"storage"}}[client]
	for _, folder := range folders {
		files, _, e := deletionTree(ctx, filepath.Join(root, folder), 24, 100000)
		if e != nil {
			return e
		}
		for _, file := range files {
			if selectedPaths[strings.ToLower(file)] || !slices.Contains([]string{".jsonl", ".json"}, filepath.Ext(file)) {
				continue
			}
			b, e := readSessionArtifact(file)
			if e != nil {
				return e
			}
			if references(string(b)) {
				return errors.New("关联附件被未选会话引用；请先单独处理共享附件")
			}
		}
	}
	for _, path := range candidates {
		b, e := readSessionArtifact(path)
		if e != nil {
			return e
		}
		actions[path] = sessionFileAction{Root: root, Path: path, Stamp: digest(b), Kind: "delete", Optional: true}
	}
	return nil
}
