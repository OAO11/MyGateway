package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

func readOpenCodeTranscript(ctx context.Context, root string, session Session, offset int64) (SessionTranscript, error) {
	result := transcriptResult(session)
	dbPath := filepath.Join(root, "opencode.db")
	if regular(dbPath) {
		db, err := openSessionDB(dbPath, false)
		if err != nil {
			return result, err
		}
		defer db.Close()
		var directory string
		if err = db.QueryRowContext(ctx, "SELECT directory FROM session WHERE id=?", session.ID).Scan(&directory); err != nil {
			return result, errors.New("会话已不在 OpenCode 数据库中，请刷新列表")
		}
		if directoryKey(directory) != session.DirectoryKey {
			return result, errors.New("会话所属目录与索引不一致")
		}
		// Bound every row before crossing the IPC bridge. Only this session's parts
		// and their message roles are read; prompt/configuration tables are excluded.
		rows, err := db.QueryContext(ctx, `SELECT p.id,substr(p.data,1,?),substr(m.data,1,?) FROM part p JOIN message m ON m.id=p.message_id AND m.session_id=p.session_id WHERE p.session_id=? ORDER BY p.time_created,p.id LIMIT ? OFFSET ?`, transcriptLineLimit, transcriptLineLimit, session.ID, transcriptPageRows+1, offset)
		if err != nil {
			return result, fmt.Errorf("无法读取 OpenCode 对话记录：%w", err)
		}
		defer rows.Close()
		count := 0
		readBytes := 0
		bad := false
		for rows.Next() {
			if count >= transcriptPageRows {
				result.HasMore = true
				break
			}
			var id, raw, msg string
			if err = rows.Scan(&id, &raw, &msg); err != nil {
				return result, err
			}
			if count > 0 && readBytes+len(raw)+len(msg) > transcriptReadLimit {
				result.HasMore = true
				break
			}
			readBytes += len(raw) + len(msg)
			count++
			var part, message M
			if json.Unmarshal([]byte(raw), &part) != nil || json.Unmarshal([]byte(msg), &message) != nil {
				bad = true
				continue
			}
			part["id"] = id
			result.Entries = append(result.Entries, normalizeOpenCodePart(part, message)...)
		}
		if err = rows.Err(); err != nil {
			return result, err
		}
		if result.HasMore {
			result.NextCursor = strconv.FormatInt(offset+int64(count), 10)
		}
		if bad {
			result.Warnings = append(result.Warnings, "部分损坏或过大的消息已跳过。")
		}
		return result, nil
	}
	// Legacy OpenCode stores message/<session>/ and part/<message>/ JSON files.
	messages := filepath.Join(root, "storage", "message", session.ID)
	if _, err := checkedSessionPath(root, messages); err != nil {
		return result, err
	}
	files, limited, err := listTree(ctx, messages, 0, 10000)
	if err != nil {
		return result, err
	}
	if limited {
		return result, errors.New("此旧版会话消息过多，无法完整读取")
	}
	slices.Sort(files)
	type partRef struct {
		path    string
		message M
	}
	refs := []partRef{}
	for _, file := range files {
		if err := ctx.Err(); err != nil {
			return result, err
		}
		if filepath.Ext(file) != ".json" {
			continue
		}
		message, err := readTranscriptObject(root, file)
		if err != nil {
			return result, err
		}
		if str(message["sessionID"]) != session.ID {
			return result, errors.New("消息所属会话与索引不一致")
		}
		// Retain only display metadata while indexing the legacy parts.
		message = M{"id": message["id"], "role": message["role"], "time": message["time"]}
		id := str(message["id"])
		if !ocID.MatchString(id) {
			return result, errors.New("OpenCode 消息 ID 无效")
		}
		partRoot := filepath.Join(root, "storage", "part", id)
		if _, err := checkedSessionPath(root, partRoot); err != nil {
			return result, err
		}
		parts, limited, err := listTree(ctx, partRoot, 0, 10000)
		if err != nil {
			return result, err
		}
		if limited {
			return result, errors.New("此旧版会话内容过多，无法完整读取")
		}
		slices.Sort(parts)
		for _, path := range parts {
			if strings.HasSuffix(path, ".json") {
				refs = append(refs, partRef{path, message})
			}
		}
		if len(refs) > 30000 {
			return result, errors.New("此旧版会话内容过多，无法完整读取")
		}
	}
	if offset > int64(len(refs)) {
		return result, errors.New("会话内容已变化，请重新打开")
	}
	end := min(int64(len(refs)), offset+transcriptPageRows)
	for _, ref := range refs[offset:end] {
		if err := ctx.Err(); err != nil {
			return result, err
		}
		part, err := readTranscriptObject(root, ref.path)
		if err != nil {
			return result, err
		}
		if str(part["sessionID"]) != session.ID || str(part["messageID"]) != str(ref.message["id"]) {
			return result, errors.New("内容所属会话与消息不一致")
		}
		result.Entries = append(result.Entries, normalizeOpenCodePart(part, ref.message)...)
	}
	result.HasMore = end < int64(len(refs))
	if result.HasMore {
		result.NextCursor = strconv.FormatInt(end, 10)
	}
	if len(refs) == 0 {
		result.Warnings = append(result.Warnings, "未找到可读取的对话内容，记录可能已被清理。")
	}
	return result, nil
}
func readTranscriptObject(root, path string) (M, error) {
	if _, err := checkedSessionPath(root, path); err != nil {
		return nil, err
	}
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > transcriptLineLimit {
		return nil, errors.New("会话记录过大或不是普通文件")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var row M
	if json.Unmarshal(raw, &row) != nil {
		return nil, errors.New("会话记录 JSON 损坏")
	}
	return row, nil
}
