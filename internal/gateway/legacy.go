package gateway

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// Imports are prepared in an independent data directory. The next application
// launch activates that verified directory, leaving both original profiles intact.
func (b *Backend) importLegacy(ctx context.Context) (any, error) {
	if b.hooks.ChooseDirectory == nil {
		return nil, errors.New("原生目录选择不可用")
	}
	source, e := b.hooks.ChooseDirectory(b.home)
	if e != nil {
		return nil, e
	}
	if source == "" {
		return M{"cancelled": true}, nil
	}
	if _, e = safeLocalPath(source, false); e != nil {
		return nil, e
	}
	profile := source
	if !regular(filepath.Join(profile, "state.json")) {
		profile = filepath.Join(source, "profile")
	}
	data, e := readLegacyFile(filepath.Join(profile, "state.json"), 32<<20)
	if e != nil {
		return nil, errors.New("未找到旧版 state.json，请选择完整 data 目录")
	}
	var old State
	if json.Unmarshal([]byte(strings.TrimPrefix(string(data), "\ufeff")), &old) != nil || old.Version != 1 {
		return nil, errors.New("所选目录不是有效的 Electron 旧版数据")
	}
	if e := validateLegacyState(&old, data); e != nil {
		return nil, e
	}
	codec, e := openLegacyCodec(source, profile)
	if e != nil {
		return nil, e
	}
	if _, e = codec.Decrypt(old.GatewayToken); e != nil {
		return nil, errors.New("旧网关凭据无法解密，未导入")
	}
	for _, p := range old.Providers {
		if _, e = codec.Decrypt(p.Secret); e != nil {
			return nil, errors.New("旧供应商凭据无法解密，未导入")
		}
	}
	return b.confirm(ctx, M{"kind": "confirm", "title": "导入旧版 My Gateway 数据？", "text": fmt.Sprintf("来源：%s\n供应商：%d 个\n将创建独立的新数据副本，重启重构版后使用。", source, len(old.Providers)), "warning": "旧版目录和客户端配置保留。旧脚本会导入为停用状态，重新确认信任后才能运行。当前重构版数据也会保留。", "confirmLabel": "创建副本并导入"}, func(any) (any, error) {
		current, e := readLegacyFile(filepath.Join(profile, "state.json"), 32<<20)
		if e != nil || digest(current) != digest(data) {
			return nil, errors.New("旧版配置在确认后发生变化，请重新导入")
		}
		target := filepath.Join(b.Store.Dir, "imports", ID("legacy_"))
		if _, e := safeLocalPath(target, true); e != nil {
			return nil, e
		}
		if e = os.MkdirAll(target, 0700); e != nil {
			return nil, e
		}
		marker := filepath.Join(target, "IMPORT_INCOMPLETE")
		if e = AtomicWrite(marker, []byte("Import is incomplete; do not activate this directory.")); e != nil {
			return nil, e
		}
		targetCodec := b.Store.codec
		if _, ok := targetCodec.(*DataCodec); ok {
			targetCodec, e = OpenDataCodec(target)
			if e != nil {
				return nil, e
			}
		}
		next, e := OpenStore(target, targetCodec)
		if e != nil {
			return nil, e
		}
		defer next.Close()
		old.Version = 2
		old.GatewayToken, e = codec.Decrypt(old.GatewayToken)
		if e != nil {
			return nil, e
		}
		old.LaunchAtLogin = false
		if old.SyncStatus == nil {
			old.SyncStatus = map[string]M{}
		}
		if len(old.MenuOrder) == 0 {
			old.MenuOrder = DefaultMenu
		}
		for i, p := range old.Providers {
			key, e := codec.Decrypt(p.Secret)
			if e != nil {
				return nil, e
			}
			p.Secret, e = next.Encrypt(key)
			if e != nil {
				return nil, e
			}
			for n, m := range p.Models {
				p.Models[n], e = NormalizeModel(m)
				if e != nil {
					return nil, e
				}
			}
			old.Providers[i] = p
		}
		defaults := DefaultState()
		if old.Clients == nil {
			old.Clients = map[string]Client{}
		}
		for _, client := range RoutingClients {
			c, ok := old.Clients[client]
			if !ok {
				c = defaults.Clients[client]
			}
			if c.ProviderIDs == nil {
				c.ProviderIDs = []string{}
			}
			if !ok || c.ModelIDs == nil {
				c.ModelIDs = []string{}
				for _, p := range old.Providers {
					for _, m := range p.Models {
						if slicesContains(m.Clients, client) {
							c.ModelIDs = append(c.ModelIDs, p.ID+"/"+m.ID)
						}
					}
				}
			}
			old.Clients[client] = c
		}
		if e = next.Update(func(s *State) error { *s = old; return nil }); e != nil {
			return nil, e
		}
		counts := M{"providers": len(old.Providers), "requests": 0, "scripts": 0, "scriptLogs": 0, "backups": 0}
		usage, e := OpenUsage(target)
		if e != nil {
			return nil, e
		}
		defer usage.Close()
		oldUsage := filepath.Join(profile, "usage", "usage.sqlite")
		if regular(oldUsage) {
			count, e := walkLegacyRows(ctx, oldUsage, "usage_requests", func(row M) error { return usage.Record(row) })
			if e != nil {
				return nil, e
			}
			counts["requests"] = count
		}
		registry, e := OpenScripts(target, filepath.Join(target, "script"), NodeRuntime(), targetCodec)
		if e != nil {
			return nil, e
		}
		defer registry.Close()
		oldRegistry := filepath.Join(profile, "scripts", "registry.json")
		if regular(oldRegistry) {
			raw, e := readLegacyFile(oldRegistry, 64<<20)
			if e != nil {
				return nil, e
			}
			envelope := M{}
			if json.Unmarshal(raw, &envelope) != nil || !slicesContainsInt([]int{1, 2}, integer(envelope["version"])) {
				return nil, errors.New("旧脚本注册表损坏")
			}
			plain, e := codec.Decrypt(str(envelope["encrypted"]))
			if e != nil {
				return nil, e
			}
			var scripts []Script
			if json.Unmarshal([]byte(plain), &scripts) != nil || len(scripts) > 100 {
				return nil, errors.New("旧脚本数据损坏")
			}
			scriptIDs := map[string]bool{}
			for i := range scripts {
				s := &scripts[i]
				if !scriptID.MatchString(s.ID) || scriptIDs[s.ID] || len(s.Code) > 512<<10 {
					return nil, errors.New("旧脚本身份或大小无效")
				}
				scriptIDs[s.ID] = true
				s.Enabled = false
				s.Approval = ""
				s.ManagedFile = managedScriptName(*s)
				if e = AtomicWrite(filepath.Join(registry.ScriptDir, s.ManagedFile), []byte(s.Code)); e != nil {
					return nil, e
				}
			}
			if e = registry.persist(scripts); e != nil {
				return nil, e
			}
			counts["scripts"] = len(scripts)
		}
		logs, e := OpenScriptLogs(target, targetCodec)
		if e != nil {
			return nil, e
		}
		defer logs.Close()
		oldLogs := filepath.Join(profile, "scripts", "logs.sqlite")
		if regular(oldLogs) {
			count, e := walkLegacyRows(ctx, oldLogs, "script_logs", func(row M) error {
				plain, e := codec.Decrypt(str(row["cipher"]))
				if e != nil {
					return e
				}
				encrypted, e := targetCodec.Encrypt(plain)
				if e != nil {
					return e
				}
				_, e = logs.db.Exec("INSERT INTO script_logs(time,runId,scriptId,scriptName,providerId,provider,level,cipher) VALUES(?,?,?,?,?,?,?,?)", row["time"], row["runId"], row["scriptId"], row["scriptName"], row["providerId"], row["provider"], row["level"], encrypted)
				return e
			})
			if e != nil {
				return nil, e
			}
			counts["scriptLogs"] = count
		}
		syncer := NewConfigSync(target, b.Syncer.Paths, targetCodec)
		for _, client := range RoutingClients {
			file := filepath.Join(profile, "backups", client+".json")
			if regular(file + ".pending") {
				return nil, errors.New("旧数据存在未完成的配置同步，请先在旧版本处理 pending 记录")
			}
			raw, e := readLegacyOptional(file, 32<<20)
			if e != nil {
				return nil, e
			}
			if raw == nil {
				continue
			}
			oldJournal := M{}
			if json.Unmarshal(raw, &oldJournal) != nil {
				return nil, errors.New("旧配置备份损坏")
			}
			j := configJournal{Version: 3, Client: client, Time: str(oldJournal["time"]), Files: []backupFile{}}
			for _, rawFile := range arrayOf(oldJournal["files"]) {
				f := object(rawFile)
				key := ""
				for _, candidate := range configFileKeys(client) {
					if samePath(str(f["path"]), b.Syncer.Paths[candidate]) {
						key = candidate
					}
				}
				if key == "" {
					return nil, errors.New("旧备份路径与当前客户端目录不同，未启用导入副本")
				}
				converted := backupFile{Key: key, Path: b.Syncer.Paths[key]}
				for field, dst := range map[string]**string{"original": &converted.Original, "applied": &converted.Applied, "desired": &converted.Desired} {
					if f[field] == nil {
						continue
					}
					plain, e := codec.Decrypt(str(f[field]))
					if e != nil {
						return nil, e
					}
					bytes, e := base64.StdEncoding.DecodeString(plain)
					if e != nil {
						return nil, e
					}
					*dst, e = syncer.encode(bytes)
					if e != nil {
						return nil, e
					}
				}
				if converted.Applied == nil {
					return nil, errors.New("旧备份缺少合并基线，请先用旧版本恢复或重新同步")
				}
				j.Files = append(j.Files, converted)
			}
			if len(j.Files) != len(configFileKeys(client)) {
				return nil, errors.New("旧备份缺少文件")
			}
			data, _ := json.MarshalIndent(j, "", "  ")
			if e = AtomicWrite(syncer.journalPath(client), data); e != nil {
				return nil, e
			}
			counts["backups"] = integer(counts["backups"]) + 1
		}
		verifiedStore, e := OpenStore(target, targetCodec)
		if e != nil {
			return nil, e
		}
		if e = verifiedStore.Close(); e != nil {
			return nil, e
		}
		verifiedScripts, e := OpenScripts(target, registry.ScriptDir, registry.Node, targetCodec)
		if e != nil {
			return nil, e
		}
		if e = verifiedScripts.Close(); e != nil {
			return nil, e
		}
		if _, e = syncer.List(); e != nil {
			return nil, e
		}
		report := M{"source": source, "target": target, "time": Now(), "counts": counts, "status": "verified"}
		reportBytes, _ := json.MarshalIndent(report, "", "  ")
		if e = AtomicWrite(filepath.Join(target, "import-report.json"), reportBytes); e != nil {
			return nil, e
		}
		if e = os.Remove(marker); e != nil {
			return nil, e
		}
		pointer, _ := json.Marshal(M{"version": 1, "directory": target, "source": source})
		if e = AtomicWrite(filepath.Join(b.Store.Dir, "next-profile.json"), pointer); e != nil {
			return nil, e
		}
		b.mu.Lock()
		b.migration = M{"status": "restart-required", "source": source, "destination": target, "message": "旧数据副本导入完成，退出并重新启动重构版后启用。"}
		b.mu.Unlock()
		b.emit()
		return M{"count": len(old.Providers), "message": "旧数据已复制并验证。请从托盘退出重构版，再重新打开以启用导入数据。", "counts": counts, "directory": target}, nil
	})
}
func slicesContains(values []string, value string) bool {
	for _, v := range values {
		if v == value {
			return true
		}
	}
	return false
}

// Follow only verified import directories inside the current data tree.
func ResolveActiveDataDir(root string) (string, error) {
	dir, e := filepath.Abs(root)
	if e != nil {
		return "", e
	}
	for i := 0; i < 16; i++ {
		b, e := readOptional(filepath.Join(dir, "next-profile.json"))
		if e != nil {
			return "", e
		}
		if b == nil {
			return dir, nil
		}
		m := M{}
		if json.Unmarshal(b, &m) != nil || integer(m["version"]) != 1 {
			return "", errors.New("数据切换记录损坏")
		}
		next := str(m["directory"])
		if !within(filepath.Join(dir, "imports"), next) || samePath(dir, next) {
			return "", errors.New("数据切换目标越界")
		}
		if _, e = safeLocalPath(next, false); e != nil {
			return "", e
		}
		if regular(filepath.Join(next, "IMPORT_INCOMPLETE")) || !regular(filepath.Join(next, "import-report.json")) {
			return "", errors.New("导入副本尚未验证，未启用")
		}
		dir = next
	}
	return "", errors.New("数据切换记录循环过多")
}
