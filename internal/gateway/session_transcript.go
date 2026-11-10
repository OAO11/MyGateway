package gateway

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

const transcriptPageRows = 120
const transcriptReadLimit = 8 << 20
const transcriptLineLimit = 2 << 20
const transcriptTextLimit = 32 << 10

type SessionEntry struct {
	ID        string `json:"id"`
	Kind      string `json:"kind"`
	Role      string `json:"role,omitempty"`
	Time      string `json:"time,omitempty"`
	Text      string `json:"text,omitempty"`
	Name      string `json:"name,omitempty"`
	CallID    string `json:"callId,omitempty"`
	Input     string `json:"input,omitempty"`
	Output    string `json:"output,omitempty"`
	Status    string `json:"status,omitempty"`
	Phase     string `json:"phase,omitempty"`
	Truncated bool   `json:"truncated,omitempty"`
}
type SessionTranscript struct {
	Session    Session        `json:"session"`
	Entries    []SessionEntry `json:"entries"`
	NextCursor string         `json:"nextCursor"`
	HasMore    bool           `json:"hasMore"`
	Warnings   []string       `json:"warnings"`
}

func transcriptResult(session Session) SessionTranscript {
	return SessionTranscript{Session: session, Entries: []SessionEntry{}, Warnings: []string{}}
}
func transcriptCursor(value string) (int64, error) {
	if value == "" {
		return 0, nil
	}
	n, err := strconv.ParseInt(value, 10, 64)
	if err != nil || n < 0 {
		return 0, errors.New("会话分页位置无效，请重新打开会话")
	}
	return n, nil
}
func transcriptTime(value any) string {
	if value == nil || value == "" {
		return ""
	}
	return isoTime(value, time.Time{})
}
func (s *SessionManager) Transcript(ctx context.Context, input M) (SessionTranscript, error) {
	if err := ctx.Err(); err != nil {
		return SessionTranscript{}, err
	}
	selected, err := s.Selected(M{"keys": []any{str(input["key"])}, "directoryKey": input["directoryKey"]})
	if err != nil {
		return SessionTranscript{}, err
	}
	session := selected[0]
	result := transcriptResult(session)
	offset, err := transcriptCursor(str(input["cursor"]))
	if err != nil {
		return result, err
	}
	root, err := filepath.Abs(displayDirectory(s.Paths[session.Client]))
	if err != nil {
		return result, err
	}
	if _, err = safeLocalPath(root, false); err != nil {
		return result, err
	}
	if session.Client == "opencode" {
		return readOpenCodeTranscript(ctx, root, session, offset)
	}
	path, err := findSessionTranscript(ctx, root, session)
	if err != nil {
		return result, err
	}
	return readSessionTranscript(ctx, path, session, offset)
}

// Resolve only a key from the current session index. Never accept a client path.
func findSessionTranscript(ctx context.Context, root string, session Session) (string, error) {
	if session.Client == "codex" {
		entries, err := os.ReadDir(root)
		if err != nil {
			return "", err
		}
		dbs := []string{}
		for _, entry := range entries {
			var n int
			if _, err := fmt.Sscanf(entry.Name(), "state_%d.sqlite", &n); err == nil && entry.Name() == fmt.Sprintf("state_%d.sqlite", n) {
				dbs = append(dbs, entry.Name())
			}
		}
		slices.SortFunc(dbs, func(a, b string) int {
			var x, y int
			fmt.Sscanf(a, "state_%d.sqlite", &x)
			fmt.Sscanf(b, "state_%d.sqlite", &y)
			return y - x
		})
		for _, name := range dbs {
			db, err := openSessionDB(filepath.Join(root, name), false)
			if err != nil {
				continue
			}
			var path, cwd string
			err = db.QueryRowContext(ctx, "SELECT rollout_path,cwd FROM threads WHERE id=?", session.ID).Scan(&path, &cwd)
			db.Close()
			if err != nil {
				continue
			}
			if directoryKey(cwd) != session.DirectoryKey {
				return "", errors.New("会话所属目录已变化，请刷新列表")
			}
			if path != "" {
				path = displayDirectory(path)
				if path == "" {
					return "", errors.New("会话文件路径无效")
				}
				if !filepath.IsAbs(path) {
					path = filepath.Join(root, path)
				}
				if _, err = checkedSessionPath(root, path); err != nil {
					return "", err
				}
				if regular(path) {
					if err = validateTranscriptIdentity(path, session); err != nil {
						return "", err
					}
					return path, nil
				}
			}
		}
	}
	folders := []string{"sessions", "archived_sessions"}
	depth := 6
	if session.Client == "claude" {
		folders = []string{"projects"}
		depth = 1
	}
	for _, folder := range folders {
		files, limited, err := listTree(ctx, filepath.Join(root, folder), depth, 30000)
		if err != nil {
			return "", err
		}
		for _, path := range files {
			match := strings.HasSuffix(filepath.Base(path), session.ID+".jsonl")
			if session.Client == "claude" {
				match = filepath.Base(path) == session.ID+".jsonl"
			}
			if !match {
				continue
			}
			if _, err := checkedSessionPath(root, path); err != nil {
				return "", err
			}
			if err := validateTranscriptIdentity(path, session); err != nil {
				return "", err
			}
			return path, nil
		}
		if limited {
			return "", errors.New("会话文件过多，未能完整定位，请刷新会话后重试")
		}
	}
	return "", errors.New("未找到此会话的对话文件，文件可能已被移动或清理；会话索引仍然保留")
}
func validateTranscriptIdentity(path string, session Session) error {
	rows, err := readJSONLines(path, transcriptLineLimit, false)
	if err != nil {
		return err
	}
	for _, row := range rows {
		if session.Client == "codex" && row["type"] == "session_meta" {
			meta := object(row["payload"])
			if str(meta["id"]) == session.ID && directoryKey(str(meta["cwd"])) == session.DirectoryKey {
				return nil
			}
			return errors.New("会话文件身份与当前索引不一致")
		}
		if session.Client == "claude" && str(row["sessionId"]) == session.ID && str(row["cwd"]) != "" {
			if directoryKey(str(row["cwd"])) == session.DirectoryKey {
				return nil
			}
			return errors.New("会话文件所属目录与当前索引不一致")
		}
	}
	return errors.New("无法确认对话文件身份，请刷新列表后重试")
}

func readSessionTranscript(ctx context.Context, path string, session Session, offset int64) (SessionTranscript, error) {
	result := transcriptResult(session)
	file, err := os.Open(path)
	if err != nil {
		return result, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return result, err
	}
	if !info.Mode().IsRegular() || offset > info.Size() {
		return result, errors.New("会话文件已变化，请重新打开")
	}
	if offset > 0 {
		if _, err = file.Seek(offset-1, io.SeekStart); err != nil {
			return result, err
		}
		var b [1]byte
		if _, err = file.Read(b[:]); err != nil || b[0] != '\n' {
			return result, errors.New("会话分页位置不在记录边界，请重新打开")
		}
	}
	if _, err = file.Seek(offset, io.SeekStart); err != nil {
		return result, err
	}
	reader := bufio.NewReaderSize(io.LimitReader(file, info.Size()-offset), 64<<10)
	start := offset
	bad, large, partial := false, false, false
	for len(result.Entries) < transcriptPageRows && offset-start < transcriptReadLimit && offset < info.Size() {
		if err := ctx.Err(); err != nil {
			return result, err
		}
		lineStart := offset
		line := []byte{}
		oversized := false
		for {
			chunk, e := reader.ReadSlice('\n')
			offset += int64(len(chunk))
			if len(line)+len(chunk) <= transcriptLineLimit && !oversized {
				line = append(line, chunk...)
			} else {
				oversized = true
			}
			if oversized && offset-lineStart > transcriptReadLimit {
				result.Warnings = append(result.Warnings, "当前单条记录超过 8 MB，已停止读取；此前读取的内容仍可查看。")
				return result, nil
			}
			if e == bufio.ErrBufferFull {
				if err := ctx.Err(); err != nil {
					return result, err
				}
				continue
			}
			if e != nil && e != io.EOF {
				return result, e
			}
			if e == io.EOF && (oversized || !json.Valid(line)) {
				partial = true
				offset = lineStart
			}
			break
		}
		if partial {
			break
		} // The writer may still be appending this record.
		if oversized {
			large = true
			continue
		}
		var row M
		if json.Unmarshal(line, &row) != nil {
			bad = true
			continue
		}
		if session.Client == "claude" && str(row["sessionId"]) != "" && str(row["sessionId"]) != session.ID {
			continue
		}
		entries := normalizeSessionRow(session.Client, row)
		for i := range entries {
			entries[i].ID = fmt.Sprintf("%d:%d", lineStart, i)
			limitSessionEntry(&entries[i])
		}
		result.Entries = append(result.Entries, entries...)
	}
	if bad {
		result.Warnings = append(result.Warnings, "部分损坏的记录已跳过。")
	}
	if large {
		result.Warnings = append(result.Warnings, "部分单条记录超过 2 MB，已跳过以避免界面卡顿。")
	}
	if partial {
		result.Warnings = append(result.Warnings, "末尾记录尚未写完或不完整，刷新后可重新读取。")
	}
	result.HasMore = !partial && offset < info.Size()
	if result.HasMore {
		result.NextCursor = strconv.FormatInt(offset, 10)
	}
	return result, nil
}
func limitSessionEntry(entry *SessionEntry) {
	for _, value := range []*string{&entry.Text, &entry.Input, &entry.Output} {
		if len(*value) > transcriptTextLimit {
			r := []rune(*value)
			if len(r) > transcriptTextLimit/2 {
				*value = string(r[:transcriptTextLimit/2]) + "\n…（内容较长，已截断）"
				entry.Truncated = true
			}
		}
	}
	entry.Name = cleanTitle(entry.Name)
}
