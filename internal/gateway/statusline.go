package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"

	"mygateway/internal/statuslineassets"
)

// Statusline files are deliberately separate from routing backups and fields.
// The frontend never receives the rest of a client's configuration.
type statuslineRequest struct {
	Client    string   `json:"client"`
	Revision  string   `json:"revision"`
	Settings  M        `json:"settings"`
	Enabled   bool     `json:"enabled"`
	Items     []string `json:"items"`
	UseColors bool     `json:"useColors"`
	Width     int      `json:"width"`
}
type statuslineView struct {
	Client    string   `json:"client"`
	Path      string   `json:"path"`
	Source    string   `json:"source"`
	Revision  string   `json:"revision"`
	Enabled   bool     `json:"enabled"`
	Managed   bool     `json:"managed"`
	HasBackup bool     `json:"hasBackup"`
	Settings  M        `json:"settings"`
	Items     []string `json:"items"`
	UseColors bool     `json:"useColors"`
	Lines     []string `json:"lines"`
	Catalog   []M      `json:"catalog"`
	Themes    []string `json:"themes"`
	Warning   string   `json:"warning"`
}
type statuslineBackup struct {
	Path  string       `json:"path"`
	Edits []configEdit `json:"edits"`
}

func (b *Backend) statuslineRoot() string {
	return filepath.Join(filepath.Dir(b.Syncer.Dir), "statusline")
}
func (b *Backend) statuslineFile() string {
	return filepath.Join(b.statuslineRoot(), "claude-settings.json")
}
func (b *Backend) statuslineBackupPath(client string) string {
	return filepath.Join(b.statuslineRoot(), client+"-original.enc")
}
func statuslineRead(path string) ([]byte, error) {
	if _, err := safeLocalPath(path, true); err != nil {
		return nil, err
	}
	f, err := os.Open(path)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > 2<<20 {
		return nil, errors.New("状态栏配置必须是小于 2 MiB 的普通文件")
	}
	data, err := io.ReadAll(io.LimitReader(f, (2<<20)+1))
	if len(data) > 2<<20 {
		return nil, errors.New("状态栏配置过大")
	}
	return data, err
}
func statuslineWrite(path string, data []byte) error {
	if _, err := safeLocalPath(path, true); err != nil {
		return err
	}
	return AtomicWrite(path, data)
}
func statuslineRestoreFile(path string, data []byte) error {
	if data != nil {
		return statuslineWrite(path, data)
	}
	if _, err := safeLocalPath(path, true); err != nil {
		return err
	}
	err := os.Remove(path)
	if os.IsNotExist(err) {
		return nil
	}
	return err
}
func statuslineFormat(client string) string {
	if client == "codex" {
		return "toml"
	}
	return "json"
}
func statuslineKeys(client string) [][]string {
	if client == "codex" {
		return [][]string{{"tui", "status_line"}, {"tui", "status_line_use_colors"}}
	}
	return [][]string{{"statusLine"}}
}

// Quotes target the POSIX shell used by Claude Code (Git Bash on Windows).
// Forward slashes avoid backslash interpretation by that shell.
func statuslineShellArg(value string) string {
	if runtime.GOOS == "windows" {
		value = filepath.ToSlash(value)
	}
	return "'" + strings.ReplaceAll(value, "'", "'\"'\"'") + "'"
}
func (b *Backend) statuslineCommand() string {
	root := filepath.Join(b.statuslineRoot(), "runtime-"+statuslineassets.ID())
	return statuslineShellArg(NodeRuntime()) + " " + statuslineShellArg(filepath.Join(root, "dist", "ccstatusline.js")) + " --config " + statuslineShellArg(b.statuslineFile())
}

var nativeStatuslineID = regexp.MustCompile(`^[a-z][a-z0-9-]{0,63}$`)

var statuslineConfigArg = regexp.MustCompile(`(?:^|\s)--config(?:=|\s+)(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s]+))`)

func (b *Backend) statuslineLoad(client string) (statuslineView, []byte, error) {
	view := statuslineView{Client: client, Path: b.Syncer.Paths[client], Items: []string{}, Lines: []string{}, Catalog: []M{}, Themes: []string{}}
	raw, err := statuslineRead(view.Path)
	if err != nil {
		return view, nil, err
	}
	config, err := parseConfig(raw, statuslineFormat(client))
	if err != nil {
		return view, nil, err
	}
	backup, err := statuslineRead(b.statuslineBackupPath(client))
	if err != nil {
		return view, nil, err
	}
	view.HasBackup = len(backup) > 0
	revision := digest(raw)
	if client == "codex" {
		if config["tui"] != nil {
			if _, ok := config["tui"].(M); !ok {
				return view, nil, errors.New("Codex 的 tui 配置必须为表，原文件未修改")
			}
		}
		field := getField(config, []string{"tui", "status_line"})
		view.Items = []string{"model-with-reasoning", "context-remaining", "current-dir"}
		if field.Exists {
			data, _ := json.Marshal(field.Value)
			if err = json.Unmarshal(data, &view.Items); err != nil || view.Items == nil {
				return view, nil, errors.New("Codex status_line 必须为字符串数组")
			}
		}
		view.Enabled = len(view.Items) > 0
		view.UseColors = true
		colors := getField(config, []string{"tui", "status_line_use_colors"})
		if colors.Exists {
			v, ok := colors.Value.(bool)
			if !ok {
				return view, nil, errors.New("Codex status_line_use_colors 必须为布尔值")
			}
			view.UseColors = v
		}
		view.Revision = digest([]byte(revision))
		view.Source = view.Path
		return view, raw, nil
	}
	line := object(config["statusLine"])
	command := str(line["command"])
	view.Enabled = command != "" && line["type"] == "command"
	view.Managed = command != "" && strings.Contains(command, statuslineShellArg(b.statuslineFile())) && strings.Contains(command, "ccstatusline.js")
	if !view.Enabled && view.HasBackup {
		saved, e := statuslineRead(b.statuslineFile())
		if e != nil {
			return view, nil, e
		}
		view.Managed = len(saved) > 0
	}
	view.Source = filepath.Join(b.home, ".config", "ccstatusline", "settings.json")
	if view.Managed {
		view.Source = b.statuslineFile()
	} else if strings.Contains(command, "ccstatusline") {
		if matches := statuslineConfigArg.FindStringSubmatch(command); matches != nil {
			for _, m := range matches[1:] {
				if m != "" {
					if !filepath.IsAbs(m) {
						return view, nil, errors.New("现有状态栏使用相对配置路径，请先在 Claude 配置中改为绝对路径")
					}
					view.Source = m
					break
				}
			}
		}
	} else if command != "" {
		view.Warning = "当前使用其他状态栏命令；下方显示 ccstatusline 布局，保存后将切换到此布局，原命令可恢复。"
	}
	widgets, err := statuslineRead(view.Source)
	if err != nil {
		return view, nil, err
	}
	if len(widgets) > 0 {
		view.Settings, err = parseConfig(widgets, "json")
		if err != nil {
			return view, nil, err
		}
	}
	view.Revision = digest([]byte(revision + "\n" + view.Source + "\n" + digest(widgets)))
	return view, raw, nil
}
func validateStatuslineSettings(settings M) error {
	data, err := json.Marshal(settings)
	if err != nil || len(data) > 512<<10 {
		return errors.New("状态栏设置过大")
	}
	var shape struct {
		Lines [][]M `json:"lines"`
	}
	if err = json.Unmarshal(data, &shape); err != nil || len(shape.Lines) < 1 || len(shape.Lines) > 12 {
		return errors.New("Claude 状态栏需要 1 到 12 行")
	}
	count := 0
	for _, line := range shape.Lines {
		for _, widget := range line {
			count++
			if str(widget["id"]) == "" || str(widget["type"]) == "" {
				return errors.New("组件缺少标识或类型")
			}
		}
	}
	if count > 180 {
		return errors.New("状态栏最多支持 180 个组件")
	}
	return nil
}
func (b *Backend) statuslinePreview(ctx context.Context, settings M, width int) (statuslineView, error) {
	result := statuslineView{}
	if settings != nil {
		if err := validateStatuslineSettings(settings); err != nil {
			return result, err
		}
	}
	if width < 40 || width > 240 {
		width = 100
	}
	node := NodeRuntime()
	if node == "" {
		return result, errors.New("未找到 Node.js，请修复 My Gateway 安装")
	}
	root := filepath.Join(b.statuslineRoot(), "runtime-"+statuslineassets.ID())
	if err := statuslineassets.Install(root, statuslineWrite, func(path string) error { _, err := safeLocalPath(path, true); return err }); err != nil {
		return result, err
	}
	// A fresh temporary file isolates upstream's migration/default writes.
	temp, err := os.CreateTemp(root, "preview-*.json")
	if err != nil {
		return result, err
	}
	name := temp.Name()
	defer os.Remove(name)
	if settings == nil {
		settings = M{}
	}
	data, _ := json.Marshal(settings)
	_, err = temp.Write(data)
	closeErr := temp.Close()
	if err != nil {
		return result, err
	}
	if closeErr != nil {
		return result, closeErr
	}
	input, _ := json.Marshal(M{"config": name, "width": width})
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	cmd := executableCommand(ctx, node, filepath.Join(root, "bridge.mjs"))
	hideCommand(cmd)
	cmd.Stdin = bytes.NewReader(input)
	cmd.Dir = root
	cmd.WaitDelay = time.Second
	output := &tailBuffer{limit: 2 << 20}
	stderr := &tailBuffer{limit: 4096}
	cmd.Stdout = output
	cmd.Stderr = stderr
	if err = cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return result, errors.New("状态栏预览超时，请减少组件后重试")
		}
		return result, errors.New("状态栏配置无效，无法生成预览；请检查组件属性")
	}
	if err = json.Unmarshal([]byte(output.String()), &result); err != nil {
		return result, errors.New("状态栏运行时返回无效预览")
	}
	// Preserve fields from newer configurations that the pinned renderer doesn't know.
	for key, value := range settings {
		if key != "version" {
			result.Settings[key] = value
		}
	}
	return result, nil
}
func (b *Backend) invokeStatusline(ctx context.Context, method string, payload any) (any, error) {
	var input statuslineRequest
	if err := decode(payload, &input); err != nil {
		return nil, err
	}
	if input.Client != "claude" && input.Client != "codex" {
		return nil, errors.New("仅支持 Claude Code 和 Codex CLI 状态栏")
	}
	b.Syncer.mu.Lock()
	defer b.Syncer.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if method == "previewStatusline" {
		if input.Client != "claude" {
			return nil, errors.New("Codex 使用原生状态栏预览")
		}
		return b.statuslinePreview(ctx, input.Settings, input.Width)
	}
	view, raw, err := b.statuslineLoad(input.Client)
	if err != nil {
		return nil, err
	}
	if method == "getStatusline" {
		if input.Client == "claude" {
			preview, err := b.statuslinePreview(ctx, view.Settings, input.Width)
			if err != nil {
				return nil, err
			}
			view.Settings = preview.Settings
			view.Catalog = preview.Catalog
			view.Themes = preview.Themes
			view.Lines = preview.Lines
		}
		return view, nil
	}
	if input.Revision == "" || input.Revision != view.Revision {
		return nil, errors.New("客户端配置已在外部修改，请重新读取后再保存")
	}
	config, err := parseConfig(raw, statuslineFormat(input.Client))
	if err != nil {
		return nil, err
	}
	edits := []configEdit{}
	backupPath := b.statuslineBackupPath(input.Client)
	var settings []byte
	if method == "restoreStatusline" {
		encoded, e := statuslineRead(backupPath)
		if e != nil {
			return nil, e
		}
		if len(encoded) == 0 {
			return nil, errors.New("暂无可恢复的状态栏备份")
		}
		plain, e := b.Syncer.codec.Decrypt(string(encoded))
		if e != nil {
			return nil, errors.New("状态栏备份无法解密")
		}
		var backup statuslineBackup
		if e = json.Unmarshal([]byte(plain), &backup); e != nil || backup.Path != view.Path {
			return nil, errors.New("状态栏备份与当前配置路径不匹配")
		}
		edits = backup.Edits
	} else if method == "saveStatusline" {
		if input.Client == "claude" {
			if input.Settings == nil {
				return nil, errors.New("缺少 Claude 状态栏布局")
			}
			if _, err = b.statuslinePreview(ctx, input.Settings, input.Width); err != nil {
				return nil, err
			}
			settings, err = json.MarshalIndent(input.Settings, "", "  ")
			if err != nil {
				return nil, err
			}
			line := cloneConfig(object(config["statusLine"]))
			line["type"] = "command"
			line["command"] = b.statuslineCommand()
			if line["padding"] == nil {
				line["padding"] = 0
			}
			field := configField{Exists: input.Enabled, Value: line}
			edits = append(edits, configEdit{Keys: []string{"statusLine"}, Field: field})
		} else {
			if len(input.Items) > 64 {
				return nil, errors.New("Codex 状态栏组件过多")
			}
			seen := map[string]bool{}
			for _, item := range input.Items {
				if !nativeStatuslineID.MatchString(item) || seen[item] {
					return nil, errors.New("Codex 组件标识无效或重复")
				}
				seen[item] = true
			}
			items := input.Items
			if !input.Enabled || items == nil {
				items = []string{}
			}
			edits = append(edits, configEdit{[]string{"tui", "status_line"}, configField{true, items}}, configEdit{[]string{"tui", "status_line_use_colors"}, configField{true, input.UseColors}})
		}
	} else {
		return nil, errors.New("未知状态栏操作")
	}
	output, err := renderConfig(raw, statuslineFormat(input.Client), edits)
	if err != nil {
		return nil, err
	}
	// Check both the native config and the widget source after preview validation.
	currentView, _, checkErr := b.statuslineLoad(input.Client)
	if checkErr != nil {
		return nil, checkErr
	}
	if currentView.Revision != input.Revision {
		return nil, errors.New("客户端配置已在外部修改，请重新读取后再保存")
	}
	if err = ctx.Err(); err != nil {
		return nil, err
	}
	// Back up only the owned fields, encrypted, once per management cycle.
	createdBackup := false
	if method == "saveStatusline" && !view.HasBackup {
		backup := statuslineBackup{Path: view.Path}
		for _, keys := range statuslineKeys(input.Client) {
			backup.Edits = append(backup.Edits, configEdit{keys, getField(config, keys)})
		}
		data, _ := json.Marshal(backup)
		encoded, e := b.Syncer.codec.Encrypt(string(data))
		if e != nil {
			return nil, e
		}
		if err = statuslineWrite(backupPath, []byte(encoded)); err != nil {
			return nil, err
		}
		createdBackup = true
	}
	var prior []byte
	settingsWritten := false
	if settings != nil {
		prior, err = statuslineRead(b.statuslineFile())
		if err == nil {
			err = statuslineWrite(b.statuslineFile(), settings)
			settingsWritten = err == nil
		}
	}
	if err == nil {
		// Detect edits made while the renderer was validating the draft.
		current, e := statuslineRead(view.Path)
		if e != nil {
			err = e
		} else if digest(current) != digest(raw) {
			err = errors.New("客户端配置已在外部修改，请重新读取后再保存")
		} else {
			err = statuslineWrite(view.Path, output)
		}
	}
	if err != nil {
		var rollback error
		if settingsWritten {
			rollback = statuslineRestoreFile(b.statuslineFile(), prior)
		}
		if createdBackup {
			rollback = errors.Join(rollback, statuslineRestoreFile(backupPath, nil))
		}
		return nil, errors.Join(err, rollback)
	}
	if method == "restoreStatusline" {
		if err = statuslineRestoreFile(backupPath, nil); err != nil {
			return nil, fmt.Errorf("状态栏已恢复，但备份清理失败：%w", err)
		}
	}
	result, _, err := b.statuslineLoad(input.Client)
	if err != nil {
		return nil, err
	}
	if input.Client == "claude" {
		preview, e := b.statuslinePreview(ctx, result.Settings, input.Width)
		if e == nil {
			result.Settings = preview.Settings
			result.Catalog = preview.Catalog
			result.Themes = preview.Themes
			result.Lines = preview.Lines
		} else {
			result.Warning = "配置已保存，但预览暂不可用；重新读取可重试。"
		}
	}
	return result, nil
}
