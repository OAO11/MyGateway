package gateway

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode"
)

// cleanLocalPathInput removes formatting marks that can be introduced when a
// Windows path is copied from a rich-text source.  They are invisible in the
// UI but make filepath.IsAbs fail for an otherwise valid path, for example
// "\u202aD:\\Scripts\\strip-proxy.js".
func cleanLocalPathInput(raw string) string {
	return strings.TrimFunc(strings.TrimSpace(raw), func(r rune) bool {
		return unicode.IsSpace(r) || unicode.Is(unicode.Bidi_Control, r) || r == '\ufeff'
	})
}

func normalizedFileExtensions(extensions []string) []string {
	result := make([]string, 0, len(extensions))
	seen := map[string]bool{}
	for _, extension := range extensions {
		extension = strings.ToLower(strings.TrimPrefix(strings.TrimSpace(extension), "."))
		if extension != "" && !seen[extension] {
			seen[extension] = true
			result = append(result, extension)
		}
	}
	return result
}

func fileExtensionAllowed(path string, extensions []string) bool {
	extension := strings.ToLower(strings.TrimPrefix(filepath.Ext(path), "."))
	return extension != "" && slices.Contains(normalizedFileExtensions(extensions), extension)
}

func safeLocalPath(path string, allowMissing bool) (string, error) {
	path = cleanLocalPathInput(path)
	if !filepath.IsAbs(path) || strings.ContainsAny(path, "\x00\r\n") {
		return "", errors.New("请输入完整本地路径")
	}
	path = filepath.Clean(path)
	current := path
	for {
		info, e := os.Lstat(current)
		if e != nil {
			if !allowMissing || !os.IsNotExist(e) {
				return "", e
			}
		} else if info.Mode()&os.ModeSymlink != 0 {
			return "", errors.New("不允许通过符号链接或目录联接操作文件")
		}
		parent := filepath.Dir(current)
		if parent == current {
			break
		}
		current = parent
	}
	return path, nil
}
func BrowseFiles(input M, extensions []string) (M, error) {
	dir, e := safeLocalPath(str(input["directory"]), false)
	if e != nil {
		return nil, e
	}
	entries, e := os.ReadDir(dir)
	if e != nil {
		return nil, e
	}
	needle := strings.ToLower(str(input["query"]))
	items := []M{}
	for _, entry := range entries {
		if entry.Type()&os.ModeSymlink != 0 || !strings.Contains(strings.ToLower(entry.Name()), needle) {
			continue
		}
		if !entry.IsDir() && !fileExtensionAllowed(entry.Name(), extensions) {
			continue
		}
		if !entry.IsDir() && !entry.Type().IsRegular() {
			continue
		}
		items = append(items, M{"name": entry.Name(), "directory": entry.IsDir()})
	}
	slices.SortFunc(items, func(a, b M) int {
		if a["directory"] != b["directory"] {
			if a["directory"] == true {
				return -1
			}
			return 1
		}
		return strings.Compare(strings.ToLower(str(a["name"])), strings.ToLower(str(b["name"])))
	})
	offset := max(0, integer(input["offset"]))
	start := min(offset, len(items))
	return M{"directory": dir, "parent": filepath.Dir(dir), "entries": items[start:min(start+200, len(items))], "offset": start, "total": len(items)}, nil
}

type FileSelection struct {
	Path     string
	Data     []byte
	Expected string
}

func SelectFile(mode string, extensions []string, maxBytes int, value any) (FileSelection, error) {
	input := object(value)
	file, e := safeLocalPath(str(input["path"]), mode == "save")
	if e != nil {
		return FileSelection{}, e
	}
	allowed := normalizedFileExtensions(extensions)
	if !fileExtensionAllowed(file, allowed) {
		return FileSelection{}, errors.New("文件类型必须为 " + strings.Join(allowed, " / "))
	}
	parent, e := os.Stat(filepath.Dir(file))
	if e != nil || !parent.IsDir() {
		return FileSelection{}, errors.New("文件夹不存在")
	}
	before, e := os.Stat(file)
	if os.IsNotExist(e) && mode == "save" {
		return FileSelection{Path: file, Expected: "absent"}, nil
	}
	if e != nil {
		return FileSelection{}, e
	}
	if !before.Mode().IsRegular() || before.Size() > int64(maxBytes) {
		return FileSelection{}, errors.New("请选择大小符合限制的普通文件")
	}
	if mode == "save" && input["overwrite"] != true {
		return FileSelection{}, errors.New("文件已存在，请勾选允许覆盖或更换文件名")
	}
	b, e := os.ReadFile(file)
	if e != nil {
		return FileSelection{}, e
	}
	after, e := os.Stat(file)
	if e != nil || !os.SameFile(before, after) || before.Size() != after.Size() || !before.ModTime().Equal(after.ModTime()) {
		return FileSelection{}, errors.New("选择期间文件发生变化，请重新选择")
	}
	return FileSelection{Path: file, Data: b, Expected: digest(b)}, nil
}
func WriteSelectedFile(selection FileSelection, data []byte) error {
	if _, e := safeLocalPath(selection.Path, true); e != nil {
		return e
	}
	b, e := readOptional(selection.Path)
	if e != nil {
		return e
	}
	if digest(b) != selection.Expected {
		return errors.New("目标文件在确认后发生变化，请重新选择")
	}
	if selection.Expected == "absent" {
		f, e := os.OpenFile(selection.Path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if e != nil {
			return e
		}
		_, e = f.Write(data)
		closeErr := f.Close()
		if e != nil {
			return e
		}
		return closeErr
	}
	return AtomicWrite(selection.Path, data)
}

// Use the active prompt's file types, never filters supplied by the renderer.
// This only selects a path; SelectFile validates and reads it on confirmation.
func (b *Backend) chooseFile(ctx context.Context, input, current M) (M, error) {
	spec := object(current["file"])
	if spec["mode"] != "open" {
		return nil, errors.New("当前窗口不是文件导入窗口")
	}
	if b.hooks.ChooseFile == nil {
		return nil, errors.New("原生文件选择不可用，请在下方列表中选择文件")
	}
	directory, err := safeLocalPath(str(input["directory"]), false)
	if err != nil {
		return nil, err
	}
	if info, err := os.Stat(directory); err != nil || !info.IsDir() {
		return nil, errors.New("请选择有效的文件夹路径")
	}
	extensions := normalizedFileExtensions(stringsOf(spec["extensions"]))
	selected, err := b.hooks.ChooseFile(directory, extensions)
	if err != nil {
		return nil, err
	}
	next := b.Prompts.View()
	if selected == "" || ctx.Err() != nil || next == nil || next["id"] != current["id"] || next["phase"] != "ready" {
		return M{"cancelled": true}, nil
	}
	path, err := safeLocalPath(selected, false)
	if err != nil {
		return nil, err
	}
	if !fileExtensionAllowed(path, extensions) {
		return nil, errors.New("文件类型必须为 " + strings.Join(extensions, " / "))
	}
	if info, err := os.Stat(path); err != nil || !info.Mode().IsRegular() {
		return nil, errors.New("请选择普通文件，不能选择文件夹")
	}
	return M{"cancelled": false, "path": path, "directory": filepath.Dir(path)}, nil
}
