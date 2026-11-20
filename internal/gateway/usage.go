package gateway

import (
	"database/sql"
	"errors"
	"slices"
	"strconv"
	"strings"
	"time"
)

const routeColumns = "providerName,keyId,keyLabel,clientModel,upstreamModel,routeId,requestSource"
const effortColumns = "requestedReasoningEffort,reportedReasoningEffort"
const optionalUsageColumns = routeColumns + "," + effortColumns + ",reportedModel"
const usageColumns = "id,startedAt,client,providerId,provider,model,endpoint,status,outcome,durationMs,firstTokenMs,streaming,inputTokens,newInputTokens,outputTokens,cacheReadTokens,cacheWriteTokens,reasoningTokens,totalTokens,usageState,usageNote,reasoningEffort,upstreamStatus,errorMessage,upstreamRequestId," + optionalUsageColumns
const aggregate = "COUNT(*) AS requests,SUM(CASE WHEN outcome='success' THEN 1 ELSE 0 END) AS succeeded,SUM(CASE WHEN outcome='success' THEN 0 ELSE 1 END) AS failed,COUNT(totalTokens) AS knownUsage,SUM(CASE WHEN usageState='partial' THEN 1 ELSE 0 END) AS partialUsage,SUM(CASE WHEN usageState='missing' THEN 1 ELSE 0 END) AS unknownUsage,SUM(totalTokens) AS totalTokens,SUM(inputTokens) AS inputTokens,SUM(newInputTokens) AS newInputTokens,SUM(outputTokens) AS outputTokens,SUM(cacheReadTokens) AS cacheReadTokens,SUM(cacheWriteTokens) AS cacheWriteTokens,COUNT(inputTokens) AS knownInput,COUNT(outputTokens) AS knownOutput,SUM(CASE WHEN cacheReadTokens IS NOT NULL AND inputTokens IS NOT NULL THEN cacheReadTokens END) AS comparableCache,SUM(CASE WHEN cacheReadTokens IS NOT NULL AND inputTokens IS NOT NULL THEN inputTokens END) AS comparableInput,COUNT(CASE WHEN cacheReadTokens IS NOT NULL AND inputTokens IS NOT NULL THEN 1 END) AS knownCache,COUNT(durationMs) AS knownDuration,COUNT(firstTokenMs) AS knownFirstToken,AVG(durationMs) AS avgDurationMs,AVG(firstTokenMs) AS avgFirstTokenMs"

type queryer interface {
	Query(string, ...any) (*sql.Rows, error)
}

func queryMaps(db queryer, q string, args ...any) ([]M, error) {
	r, e := db.Query(q, args...)
	if e != nil {
		return nil, e
	}
	defer r.Close()
	cols, e := r.Columns()
	if e != nil {
		return nil, e
	}
	out := []M{}
	for r.Next() {
		v := make([]any, len(cols))
		d := make([]any, len(cols))
		for i := range d {
			d[i] = &v[i]
		}
		if e = r.Scan(d...); e != nil {
			return nil, e
		}
		m := M{}
		for i, k := range cols {
			if b, ok := v[i].([]byte); ok {
				m[k] = string(b)
			} else {
				m[k] = v[i]
			}
		}
		out = append(out, m)
	}
	return out, r.Err()
}
func first(db queryer, q string, args ...any) (M, error) {
	r, e := queryMaps(db, q, args...)
	if e != nil {
		return nil, e
	}
	if len(r) == 0 {
		return M{}, nil
	}
	return r[0], nil
}

type usageFilter struct {
	Coverage, Key                                                                     string
	Names                                                                             map[string]string
	Range, Client, Provider, Model, Status, Search, RequestID, UpstreamRequestID, Tab string
	Page, PageSize                                                                    int
	Snapshot                                                                          int64
	Start, End                                                                        *time.Time
}

func parseUsage(in M) (usageFilter, error) {
	q := usageFilter{Range: str(in["range"]), Client: str(in["client"]), Provider: str(in["provider"]), Model: str(in["model"]), Status: str(in["status"]), Search: str(in["search"]), RequestID: str(in["requestId"]), UpstreamRequestID: str(in["upstreamRequestId"]), Tab: str(in["tab"]), Page: integer(in["page"]), PageSize: integer(in["pageSize"]), Snapshot: -1}
	if q.Range == "" {
		q.Range = "today"
	}
	if q.Tab == "" {
		q.Tab = "requests"
	}
	if q.Status == "" {
		q.Status = "all"
	}
	if q.Client == "" {
		q.Client = "all"
	}
	if q.Page == 0 {
		q.Page = 1
	}
	if q.PageSize == 0 {
		q.PageSize = 20
	}
	if x, ok := in["snapshot"]; ok && x != nil {
		q.Snapshot = int64(num(x))
		if q.Snapshot < 0 {
			return q, errors.New("快照无效")
		}
	}
	q.Coverage, q.Key = str(in["coverage"]), str(in["keyId"])
	if !slices.Contains([]string{"", "all", "incomplete", "complete", "partial", "missing"}, q.Coverage) || len(q.Key) > 256 {
		return q, errors.New("无效的用量或 Key 筛选")
	}
	if !validPaginationPageSize(q.PageSize) || q.Page < 1 || !slices.Contains([]string{"requests", "providers", "models", "keys"}, q.Tab) {
		return q, errors.New("统计分页参数无效")
	}
	if q.Client != "all" && !slices.Contains(RoutingClients, q.Client) {
		return q, errors.New("客户端筛选无效")
	}
	if len(q.Search) > 800 || len(q.RequestID) > 256 || len(q.UpstreamRequestID) > 256 {
		return q, errors.New("搜索内容过长")
	}
	today := time.Now()
	today = time.Date(today.Year(), today.Month(), today.Day(), 0, 0, 0, 0, time.Local)
	start, end := today, today.AddDate(0, 0, 1)
	switch q.Range {
	case "all":
		return q, nil
	case "today":
	case "yesterday":
		start = today.AddDate(0, 0, -1)
		end = today
	case "7d":
		start = today.AddDate(0, 0, -6)
	case "30d":
		start = today.AddDate(0, 0, -29)
	case "custom":
		var e error
		start, e = time.ParseInLocation("2006-01-02", str(in["from"]), time.Local)
		if e != nil {
			return q, errors.New("开始日期无效")
		}
		end, e = time.ParseInLocation("2006-01-02", str(in["to"]), time.Local)
		if e != nil || end.Before(start) {
			return q, errors.New("结束日期不能早于开始日期")
		}
		end = end.AddDate(0, 0, 1)
	default:
		return q, errors.New("日期范围无效")
	}
	q.Start = &start
	q.End = &end
	return q, nil
}
func (q usageFilter) where(dim bool) (string, []any) {
	cs := []string{"seq<=?"}
	args := []any{q.Snapshot}
	add := func(s string, v any) { cs = append(cs, s); args = append(args, v) }
	if q.Start != nil {
		add("startedAt>=?", q.Start.UnixMilli())
	}
	if q.End != nil {
		add("startedAt<?", q.End.UnixMilli())
	}
	if q.Client != "all" {
		add("client=?", q.Client)
	}
	if dim && q.Provider != "" && q.Provider != "all" {
		v := q.Provider
		if v == "unrouted" {
			v = ""
		}
		add("providerId=?", v)
	}
	if dim && q.Model != "" && q.Model != "all" {
		add("model=?", q.Model)
	}
	if dim && q.Key != "" {
		if q.Key == "unknown" {
			cs = append(cs, "COALESCE(keyId,'')=''")
		} else {
			add("keyId=?", q.Key)
		}
	}
	if dim {
		switch q.Coverage {
		case "incomplete":
			cs = append(cs, "totalTokens IS NULL")
		case "complete":
			cs = append(cs, "totalTokens IS NOT NULL")
		case "missing", "partial":
			add("usageState=?", q.Coverage)
		}
	}
	if q.Search != "" {
		v := "%" + strings.NewReplacer("!", "!!", "%", "!%", "_", "!_").Replace(q.Search) + "%"
		cs = append(cs, "(model LIKE ? ESCAPE '!' OR clientModel LIKE ? ESCAPE '!' OR upstreamModel LIKE ? ESCAPE '!' OR reportedModel LIKE ? ESCAPE '!' OR provider LIKE ? ESCAPE '!' OR errorMessage LIKE ? ESCAPE '!' OR id LIKE ? ESCAPE '!')")
		args = append(args, v, v, v, v, v, v, v)
	}
	if q.RequestID != "" {
		add("id=?", q.RequestID)
	}
	if q.UpstreamRequestID != "" {
		add("upstreamRequestId=?", q.UpstreamRequestID)
	}
	switch q.Status {
	case "all":
	case "success":
		cs = append(cs, "outcome='success'")
	case "errors":
		cs = append(cs, "outcome IN ('http_error','stream_error','rejected')")
	case "failed":
		// Transport failures, interruptions and unclassified historical failures.
		cs = append(cs, "outcome NOT IN ('success','http_error','stream_error','rejected','cancelled')")
	case "cancelled":
		cs = append(cs, "outcome='cancelled'")
	default:
		n, _ := strconv.Atoi(q.Status)
		add("status=?", n)
	}
	return " WHERE " + strings.Join(cs, " AND "), args
}
func summarize(m M) M {
	m["successRate"] = nil
	m["cacheHitRate"] = nil
	if n := num(m["requests"]); n > 0 {
		m["successRate"] = num(m["succeeded"]) / n
	}
	if n := num(m["comparableInput"]); n > 0 {
		m["cacheHitRate"] = num(m["comparableCache"]) / n
	}
	return m
}
