package gateway

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/csv"
	"errors"
	"strings"
	"time"
	"unicode"
)

// Never export raw headers, bodies, URLs, or upstream error strings.
func csvSafe(v string) string {
	s := strings.TrimLeftFunc(v, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) || r == '\ufeff' })
	if len(s) > 0 && strings.ContainsRune("=+-@", rune(s[0])) {
		return "'" + v
	}
	return v
}
func usageReason(r M) string {
	if r["totalTokens"] != nil {
		return "完整"
	}
	if r["outcome"] == "rejected" && r["upstreamStatus"] == nil {
		return "本地拒绝或未取得上游响应"
	}
	for _, n := range strings.Split(str(r["usageNote"]), ";") {
		switch n {
		case "incomplete_stream":
			return "流未完成"
		case "capture_limit", "compressed_capture_limit":
			return "响应超出捕获上限"
		case "invalid_usage", "invalid_payload", "decode_timeout", "decode_failed", "unsupported_encoding", "unsupported_content_type":
			return "响应或用量未能解析"
		}
	}
	switch r["outcome"] {
	case "cancelled":
		return "客户端取消"
	case "interrupted", "stream_error":
		return "流中断或报错"
	}
	if r["usageState"] == "partial" {
		return "部分上报"
	}
	if r["upstreamStatus"] != nil {
		return "无完整上游用量"
	}
	return "原因未知"
}

const csvLimit = 16 << 20

func (u *UsageDB) reconciliationCSV(ctx context.Context, q usageFilter, names map[string]string) ([]byte, int, error) {
	u.readers.RLock()
	defer u.readers.RUnlock()
	v, e := u.readView(q)
	if e != nil {
		return nil, 0, e
	}
	defer v.close()
	if q.Snapshot < 0 || q.Snapshot > v.next {
		q.Snapshot = v.next
	}
	var buf bytes.Buffer
	buf.WriteString("\ufeff")
	w := csv.NewWriter(&buf)
	w.UseCRLF = true
	cols := strings.Split("id,upstreamRequestId,startedAt,client,providerId,providerName,keyId,keyLabel,model,clientModel,upstreamModel,endpoint,requestSource,outcome,status,upstreamStatus,usageState,totalTokens,inputTokens,outputTokens,cacheReadTokens,cacheWriteTokens,usageNote", ",")
	if e = w.Write(append(append([]string{}, cols[:len(cols)-1]...), "reason")); e != nil {
		return nil, 0, e
	}
	count := 0
	for _, c := range v.chunks {
		db, e := v.chunk(c)
		if e != nil {
			return nil, 0, e
		}
		where, args, e := v.chunkWhere(q, c, true)
		if e != nil {
			return nil, 0, e
		}
		rows, e := db.QueryContext(ctx, "SELECT "+strings.Join(cols, ",")+" FROM usage_requests"+where+" ORDER BY startedAt,seq", args...)
		if e != nil {
			return nil, 0, e
		}
		e = func(rows *sql.Rows) error {
			defer rows.Close()
			values := make([]any, len(cols))
			ptrs := make([]any, len(cols))
			out := make([]string, len(cols))
			for i := range cols {
				ptrs[i] = &values[i]
			}
			for rows.Next() {
				if e := rows.Scan(ptrs...); e != nil {
					return e
				}
				r := M{}
				for i, k := range cols {
					r[k] = values[i]
					out[i] = csvSafe(str(values[i]))
				}
				out[2] = time.UnixMilli(int64(num(r["startedAt"]))).Local().Format(time.RFC3339Nano)
				if n := names[str(r["providerId"])]; n != "" {
					out[5] = csvSafe(n)
				}
				out[len(out)-1] = usageReason(r)
				if e := w.Write(out); e != nil {
					return e
				}
				count++
				if buf.Len()+4096 > csvLimit {
					return errors.New("导出超过 16 MiB，请缩小日期或供应商范围")
				}
			}
			return rows.Err()
		}(rows)
		if e != nil {
			return nil, 0, e
		}
	}
	w.Flush()
	return buf.Bytes(), count, w.Error()
}
func (b *Backend) exportUsage(ctx context.Context, in M) (any, error) {
	q, e := parseUsage(in)
	if e != nil {
		return nil, e
	}
	sel, e := b.pick(ctx, "导出当前筛选范围的对账明细", "save", []string{"csv"}, "mygateway-usage.csv", csvLimit)
	if e != nil || sel == nil {
		return M{"cancelled": true}, e
	}
	names := map[string]string{}
	for _, p := range b.Store.routingSnapshot().Providers {
		names[p.ID] = p.Name
	}
	buf, n, e := b.Usage.reconciliationCSV(ctx, q, names)
	if e != nil {
		return nil, e
	}
	return M{"count": n}, WriteSelectedFile(*sel, buf)
}
