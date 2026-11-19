package gateway

import (
	"archive/tar"
	"bufio"
	"compress/gzip"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"filippo.io/age"
)

// Archives contain data, never executable/runtime/cache files or arbitrary client paths.
const archiveMaxBytes = int64(8) << 30
const archiveMaxFiles = 16384

var backupMember = regexp.MustCompile(`^backups/(safety/(codex|claude|opencode|pi)-[0-9a-f]{32}|codex|claude|opencode|pi)\.json$`)
var scriptMember = regexp.MustCompile(`^script/s_[0-9a-f]{16}-[0-9a-f]{16}\.cjs$`)

func archiveAllowed(n string) bool {
	switch n {
	case "gateway.sqlite", "encryption.key", "usage/catalog.sqlite", "scripts/logs.sqlite", "statusline/claude-settings.json", "statusline/claude-original.enc", "statusline/codex-original.enc":
		return true
	}
	return strings.HasPrefix(n, "usage/chunks/") && usageChunkName.MatchString(strings.TrimPrefix(n, "usage/chunks/")) || backupMember.MatchString(n) || scriptMember.MatchString(n)
}

func (b *Backend) profileArchive(ctx context.Context, in M) (any, error) {
	op, pw := str(in["op"]), str(in["password"])
	if length := utf8.RuneCountInString(pw); length < 12 || length > 256 {
		return nil, errors.New("备份密码须为 12 至 256 个字符")
	}
	if op == "export" {
		if b.Gateway.Running() {
			return nil, errors.New("请先暂停网关，以生成一致的备份")
		}
		if b.hooks.ChooseDirectory == nil {
			return nil, errors.New("文件夹选择不可用")
		}
		dir, e := b.hooks.ChooseDirectory(b.home)
		if e != nil || dir == "" {
			return M{"cancelled": true}, e
		}
		if _, e = safeLocalPath(dir, false); e != nil {
			return nil, e
		}
		if within(b.Store.Dir, dir) || samePath(dir, b.Store.Dir) {
			return nil, errors.New("请选择数据目录以外的备份位置")
		}
		path := filepath.Join(dir, "MyGateway-"+time.Now().Format("20060102-150405")+"-"+ID("")[:6]+".mgb")
		if e = b.writeArchive(ctx, path, pw); e != nil {
			return nil, e
		}
		return M{"message": "已创建加密备份：\n" + path}, nil
	}
	if op != "restore" || b.hooks.ChooseFile == nil {
		return nil, errors.New("恢复操作无效")
	}
	file, e := b.hooks.ChooseFile(b.home, []string{"mgb"})
	if e != nil || file == "" {
		return M{"cancelled": true}, e
	}
	if _, e = safeLocalPath(file, false); e != nil {
		return nil, e
	}
	return b.confirm(ctx, M{"kind": "confirm", "title": "验证并恢复网关备份？", "text": "将创建独立数据副本，重启后启用。当前数据不会覆盖。", "warning": "恢复的脚本需重新信任；客户端配置需手动同步。", "confirmLabel": "验证并恢复"}, func(any) (any, error) {
		if e := b.restoreArchive(ctx, file, pw); e != nil {
			return nil, e
		}
		return M{"message": "已验证并准备独立副本。请从托盘退出再重新打开；确认路由后再同步客户端。"}, nil
	})
}

type archiveReader struct {
	ctx context.Context
	r   io.Reader
}

func (r archiveReader) Read(p []byte) (int, error) {
	if e := r.ctx.Err(); e != nil {
		return 0, e
	}
	return r.r.Read(p)
}
func archiveNames(root string) ([]string, error) {
	names := []string{"gateway.sqlite", "encryption.key", "usage/catalog.sqlite", "scripts/logs.sqlite"}
	for _, d := range []string{"usage/chunks", "backups", "backups/safety", "statusline", "script"} {
		dir := filepath.Join(root, filepath.FromSlash(d))
		if _, e := safeLocalPath(dir, true); e != nil {
			return nil, e
		}
		entries, e := os.ReadDir(dir)
		if os.IsNotExist(e) {
			continue
		}
		if e != nil {
			return nil, e
		}
		for _, f := range entries {
			n := d + "/" + f.Name()
			if d == "backups" && strings.HasSuffix(n, ".pending") {
				return nil, errors.New("客户端配置有未完成事务，请先恢复或同步")
			}
			if archiveAllowed(n) {
				if !f.Type().IsRegular() {
					return nil, errors.New("备份项不是普通文件")
				}
				names = append(names, n)
			}
		}
	}
	slices.Sort(names)
	if len(names) > archiveMaxFiles {
		return nil, errors.New("备份文件数量超过限制")
	}
	return names, nil
}

func (b *Backend) writeArchive(ctx context.Context, path, pw string) (err error) {
	if b.Gateway.Running() {
		return errors.New("备份前请暂停网关")
	}
	if e := b.Logs.flush(); e != nil {
		return e
	}
	names, e := archiveNames(b.Store.Dir)
	if e != nil {
		return e
	}
	recipient, e := age.NewScryptRecipient(pw)
	if e != nil {
		return e
	}
	recipient.SetWorkFactor(16)
	temp, e := os.MkdirTemp(filepath.Join(b.Store.Dir, "temp"), "snapshot-")
	if e != nil {
		return e
	}
	defer os.RemoveAll(temp)
	out, e := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if e != nil {
		return e
	}
	defer func() {
		if closeErr := out.Close(); err == nil {
			err = closeErr
		}
		if err != nil {
			_ = os.Remove(path)
		}
	}()
	encrypted, e := age.Encrypt(out, recipient)
	if e != nil {
		return e
	}
	gz := gzip.NewWriter(encrypted)
	tw := tar.NewWriter(gz)
	var total int64
	for _, n := range names {
		if e := ctx.Err(); e != nil {
			return e
		}
		source, e := safeLocalPath(filepath.Join(b.Store.Dir, filepath.FromSlash(n)), false)
		if e != nil {
			return e
		}
		snap := filepath.Join(temp, "snapshot.sqlite")
		if strings.HasSuffix(n, ".sqlite") {
			db, e := sql.Open("sqlite", source)
			if e != nil {
				return e
			}
			_, e = db.ExecContext(ctx, "VACUUM INTO ?", snap)
			ce := db.Close()
			if e != nil || ce != nil {
				return errors.Join(e, ce)
			}
			source = snap
		}
		e = func() error {
			f, e := os.Open(source)
			if e != nil {
				return e
			}
			defer f.Close()
			st, e := f.Stat()
			if e != nil {
				return e
			}
			if !st.Mode().IsRegular() || st.Size() > archiveMaxBytes-total {
				return errors.New("备份文件或总大小超过限制")
			}
			total += st.Size()
			if e = tw.WriteHeader(&tar.Header{Name: n, Mode: 0600, Size: st.Size(), Typeflag: tar.TypeReg}); e != nil {
				return e
			}
			_, e = io.CopyN(tw, archiveReader{ctx, f}, st.Size())
			return e
		}()
		if e != nil {
			return e
		}
		if source == snap {
			if e = os.Remove(snap); e != nil {
				return e
			}
		}
	}
	if e = tw.Close(); e != nil {
		return e
	}
	if e = gz.Close(); e != nil {
		return e
	}
	if e = encrypted.Close(); e != nil {
		return e
	}
	return out.Sync()
}

func extractArchive(ctx context.Context, f io.Reader, target, pw string) error {
	ident, e := age.NewScryptIdentity(pw)
	if e != nil {
		return e
	}
	ident.SetMaxWorkFactor(16)
	dec, e := age.Decrypt(archiveReader{ctx, f}, ident)
	if e != nil {
		return errors.New("密码不正确或备份头损坏")
	}
	br := bufio.NewReader(dec)
	gz, e := gzip.NewReader(br)
	if e != nil {
		return errors.New("备份压缩头损坏")
	}
	defer gz.Close()
	gz.Multistream(false)
	tr := tar.NewReader(gz)
	seen := map[string]bool{}
	var total int64
	for {
		h, e := tr.Next()
		if e == io.EOF {
			break
		}
		if e != nil {
			return e
		}
		if h.Typeflag != tar.TypeReg || !archiveAllowed(h.Name) || seen[h.Name] || len(seen) >= archiveMaxFiles || h.Size < 0 || h.Size > archiveMaxBytes-total {
			return errors.New("备份包含不受支持、重复或过大的文件")
		}
		seen[h.Name] = true
		total += h.Size
		name := filepath.Join(target, filepath.FromSlash(h.Name))
		if _, e = safeLocalPath(name, true); e != nil {
			return e
		}
		if e = os.MkdirAll(filepath.Dir(name), 0700); e != nil {
			return e
		}
		dst, e := os.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if e != nil {
			return e
		}
		_, e = io.CopyN(dst, archiveReader{ctx, tr}, h.Size)
		ce := dst.Close()
		if e != nil || ce != nil {
			return errors.Join(e, ce)
		}
	}
	// Read through both trailers. A tar end marker alone does not authenticate the final age chunk.
	if n, e := io.CopyN(io.Discard, gz, 1); n != 0 || e != io.EOF {
		return errors.New("备份尾部校验失败")
	}
	if _, e = br.ReadByte(); e != io.EOF {
		return errors.New("备份不完整或存在额外内容")
	}
	for _, required := range []string{"encryption.key", "gateway.sqlite", "usage/catalog.sqlite", "scripts/logs.sqlite"} {
		if !seen[required] {
			return fmt.Errorf("备份缺少 %s", required)
		}
	}
	return nil
}

// Validate the entire copy before publishing the pointer. Nothing restores over the live databases.
func (b *Backend) restoreArchive(ctx context.Context, file, pw string) (err error) {
	if !strings.EqualFold(filepath.Ext(file), ".mgb") {
		return errors.New("请选择 .mgb 备份")
	}
	f, e := os.Open(file)
	if e != nil {
		return e
	}
	defer f.Close()
	st, e := f.Stat()
	if e != nil || !st.Mode().IsRegular() || st.Size() > archiveMaxBytes+(256<<20) {
		return errors.New("备份文件无效或过大")
	}
	root := filepath.Join(b.Store.Dir, "imports")
	if _, e = safeLocalPath(root, true); e != nil {
		return e
	}
	if e = os.MkdirAll(root, 0700); e != nil {
		return e
	}
	target, e := os.MkdirTemp(root, "restore-")
	if e != nil {
		return e
	}
	defer func() {
		if err != nil {
			_ = os.RemoveAll(target)
		}
	}()
	marker := filepath.Join(target, "IMPORT_INCOMPLETE")
	if e = AtomicWrite(marker, []byte("incomplete")); e != nil {
		return e
	}
	if e = extractArchive(ctx, f, target, pw); e != nil {
		return e
	}
	names, e := archiveNames(target)
	if e != nil {
		return e
	}
	for _, n := range names {
		if !strings.HasSuffix(n, ".sqlite") {
			continue
		}
		if e = checkSnapshotDB(ctx, filepath.Join(target, filepath.FromSlash(n))); e != nil {
			return e
		}
	}
	codec, e := OpenDataCodec(target)
	if e != nil {
		return e
	}
	store, e := OpenStore(target, codec)
	if e != nil {
		return e
	}
	e = store.Update(func(s *State) error {
		s.LaunchAtLogin = false
		s.SyncStatus = map[string]M{}
		for _, id := range RoutingClients {
			s.SyncStatus[id] = M{"dirty": true}
		}
		return nil
	})
	ce := store.Close()
	if err = errors.Join(e, ce); err != nil {
		return err
	}
	usage, e := OpenUsage(target)
	if e != nil {
		return e
	}
	if e = usage.Close(); e != nil {
		return e
	}
	logs, e := OpenScriptLogs(target, codec)
	if e != nil {
		return e
	}
	if e = logs.Close(); e != nil {
		return e
	}
	registry, e := OpenScripts(target, filepath.Join(target, "script"), NodeRuntime(), codec)
	if e != nil {
		return e
	}
	for i := range registry.items {
		registry.items[i].Enabled = false
		registry.items[i].Approval = ""
	}
	e = registry.persist(registry.items)
	ce = registry.Close()
	if err = errors.Join(e, ce); err != nil {
		return err
	}
	// Old hosts' baseline paths are not authority to overwrite this machine's client configuration.
	if _, e = os.Stat(filepath.Join(target, "backups")); e == nil {
		if e = os.Rename(filepath.Join(target, "backups"), filepath.Join(target, "source-backups")); e != nil {
			return e
		}
	} else if !os.IsNotExist(e) {
		return e
	}
	for _, id := range []string{"claude", "codex"} {
		n := filepath.Join(target, "statusline", id+"-original.enc")
		if regular(n) {
			if e = os.Rename(n, n+".source"); e != nil {
				return e
			}
		}
	}
	report, _ := json.Marshal(M{"version": 1, "time": Now(), "status": "verified"})
	if e = AtomicWrite(filepath.Join(target, "import-report.json"), report); e != nil {
		return e
	}
	if e = os.Remove(marker); e != nil {
		return e
	}
	pointer, _ := json.Marshal(M{"version": 1, "directory": target})
	if e = ctx.Err(); e != nil {
		return e
	}
	return AtomicWrite(filepath.Join(b.Store.Dir, "next-profile.json"), pointer)
}
func checkSnapshotDB(ctx context.Context, path string) error {
	db, e := sql.Open("sqlite", path)
	if e != nil {
		return e
	}
	defer db.Close()
	var s string
	if e = db.QueryRowContext(ctx, "PRAGMA quick_check(1)").Scan(&s); e != nil || s != "ok" {
		return errors.New("备份数据库完整性校验失败：" + filepath.Base(path))
	}
	// The normal openers initialize missing tables. Reject empty or unrelated
	// databases here, before those openers can turn them into a fresh profile.
	var check string
	switch filepath.Base(path) {
	case "gateway.sqlite":
		check = "SELECT COUNT(*)=2 FROM app_meta WHERE key IN ('state_ready','scripts_ready') AND value='1'"
	case "catalog.sqlite":
		check = "SELECT COUNT(*)=1 FROM metadata WHERE key='sequence'"
	case "logs.sqlite":
		check = "SELECT COUNT(*)=1 FROM sqlite_master WHERE type='table' AND name='script_logs'"
	default:
		check = "SELECT COUNT(*)=1 FROM sqlite_master WHERE type='table' AND name='usage_requests'"
	}
	var valid bool
	if e = db.QueryRowContext(ctx, check).Scan(&valid); e != nil || !valid {
		return errors.New("备份数据库不是完整的网关数据：" + filepath.Base(path))
	}
	return nil
}
