package gateway

import (
	"container/heap"
	"slices"
	"strings"
	"time"
)

func mergeUsageAggregate(dst, src M) {
	for _, key := range strings.Split("requests,succeeded,failed,knownUsage,partialUsage,unknownUsage,totalTokens,inputTokens,newInputTokens,outputTokens,cacheReadTokens,cacheWriteTokens,knownInput,knownOutput,comparableCache,comparableInput,knownCache,knownDuration,knownFirstToken", ",") {
		if src[key] != nil {
			dst[key] = num(dst[key]) + num(src[key])
		}
	}
	for _, pair := range [][3]string{{"avgDurationMs", "knownDuration", "_durationSum"}, {"avgFirstTokenMs", "knownFirstToken", "_firstSum"}} {
		if src[pair[0]] != nil {
			dst[pair[2]] = num(dst[pair[2]]) + num(src[pair[0]])*num(src[pair[1]])
		}
	}
	if num(src["latestSeq"]) > num(dst["latestSeq"]) {
		dst["latestSeq"] = src["latestSeq"]
		dst["provider"] = src["provider"]
	}
}
func finishUsageAggregate(m M) M {
	for _, key := range strings.Split("requests,succeeded,failed,knownUsage,partialUsage,unknownUsage,knownInput,knownOutput,knownCache,knownDuration,knownFirstToken", ",") {
		if m[key] == nil {
			m[key] = 0
		}
	}
	for _, pair := range [][3]string{{"avgDurationMs", "knownDuration", "_durationSum"}, {"avgFirstTokenMs", "knownFirstToken", "_firstSum"}} {
		m[pair[0]] = nil
		if num(m[pair[1]]) > 0 {
			m[pair[0]] = num(m[pair[2]]) / num(m[pair[1]])
		}
		delete(m, pair[2])
	}
	return summarize(m)
}
func (u *UsageDB) Query(in M) (M, error) {
	return u.queryNamed(in, nil)
}
func (u *UsageDB) queryNamed(in M, names map[string]string) (M, error) {
	q, e := parseUsage(in)
	q.Names = names
	if e != nil {
		return nil, e
	}
	u.readers.RLock()
	defer u.readers.RUnlock()
	view, e := u.readView(q)
	if e != nil {
		return nil, e
	}
	defer view.close()
	return view.query(q)
}

func (u *usageReadView) query(q usageFilter) (M, error) {
	// Legacy rows only have a combined display label. Never parse it as a key identity.
	const nameExpr = "COALESCE(substr(MAX(CASE WHEN providerName IS NOT NULL THEN printf('%020d',seq)||providerName END),21),CASE WHEN providerId='' THEN '未路由' ELSE providerId END)"
	name := func(row M, id, field string) {
		if s := q.Names[str(row[id])]; s != "" {
			row[field] = s
		}
	}
	if q.Snapshot < 0 || q.Snapshot > u.next {
		q.Snapshot = u.next
	}
	summary := M{}
	groups := map[string]M{}
	providerRanks := map[string]M{}
	modelRanks := map[string]M{}
	providerOptions := map[string]M{}
	modelOptions, statusOptions := map[string]bool{}, map[int]bool{}
	var firstTime, lastTime int64
	historyTotal, historyFirst, e := u.history()
	if e != nil {
		return nil, e
	}
	countsProviders, countsModels := map[string]bool{}, map[string]bool{}
	for _, c := range u.chunks {
		db, e := u.chunk(c)
		if e != nil {
			return nil, e
		}
		where, args, e := u.chunkWhere(q, c, true)
		if e != nil {
			return nil, e
		}
		row, e := first(db, "SELECT "+aggregate+",MIN(startedAt) AS first,MAX(startedAt) AS last FROM usage_requests"+where, args...)
		if e != nil {
			return nil, e
		}
		mergeUsageAggregate(summary, row)
		providerRankRows, e := queryMaps(db, "SELECT providerId,"+nameExpr+" AS provider,MAX(seq) AS latestSeq,"+aggregate+" FROM usage_requests"+where+" GROUP BY providerId", args...)
		if e != nil {
			return nil, e
		}
		for _, r := range providerRankRows {
			name(r, "providerId", "provider")
			key := str(r["providerId"])
			dst := providerRanks[key]
			if dst == nil {
				dst = M{"providerId": r["providerId"]}
				providerRanks[key] = dst
			}
			mergeUsageAggregate(dst, r)
		}
		modelRankRows, e := queryMaps(db, "SELECT model,"+aggregate+" FROM usage_requests"+where+" GROUP BY model", args...)
		if e != nil {
			return nil, e
		}
		for _, r := range modelRankRows {
			key := str(r["model"])
			dst := modelRanks[key]
			if dst == nil {
				dst = M{"model": r["model"]}
				modelRanks[key] = dst
			}
			mergeUsageAggregate(dst, r)
		}
		if num(row["requests"]) > 0 {
			f, l := int64(num(row["first"])), int64(num(row["last"]))
			if firstTime == 0 || f < firstTime {
				firstTime = f
			}
			lastTime = max(lastTime, l)
			dimensions, e := queryMaps(db, "SELECT providerId,model FROM usage_requests"+where+" GROUP BY providerId,model", args...)
			if e != nil {
				return nil, e
			}
			for _, d := range dimensions {
				countsProviders[str(d["providerId"])] = true
				countsModels[str(d["providerId"])+"\x00"+str(d["model"])] = true
			}
		}
		if q.Tab != "requests" {
			group, model := "providerId", ""
			if q.Tab == "models" {
				group += ",model"
				model = "model,"
			}
			if q.Tab == "keys" {
				group += ",COALESCE(keyId,'')"
				model = "COALESCE(keyId,'') AS keyId,substr(MAX(printf('%020d',seq)||COALESCE(keyLabel,'')),21) AS keyLabel,"
			}
			rows, e := queryMaps(db, "SELECT providerId,"+model+nameExpr+" AS provider,MAX(seq) AS latestSeq,"+aggregate+",MAX(startedAt) AS lastAt FROM usage_requests"+where+" GROUP BY "+group, args...)
			if e != nil {
				return nil, e
			}
			for _, r := range rows {
				name(r, "providerId", "provider")
				key := str(r["providerId"])
				if q.Tab == "keys" {
					key += "\x00" + str(r["keyId"])
				}
				if q.Tab == "models" {
					key += "\x00" + str(r["model"])
				}
				dst := groups[key]
				if dst == nil {
					dst = M{"providerId": r["providerId"], "model": r["model"]}
					groups[key] = dst
				}
				if q.Tab == "keys" && num(r["latestSeq"]) > num(dst["latestSeq"]) {
					dst["keyId"], dst["keyLabel"] = r["keyId"], r["keyLabel"]
				}
				mergeUsageAggregate(dst, r)
				dst["lastAt"] = max(num(dst["lastAt"]), num(r["lastAt"]))
			}
		}
		op, oa, e := u.chunkWhere(q, c, false)
		if e != nil {
			return nil, e
		}
		providers, e := queryMaps(db, "SELECT providerId AS id,"+nameExpr+" AS name,MAX(seq) AS seq FROM usage_requests"+op+" GROUP BY providerId", oa...)
		if e != nil {
			return nil, e
		}
		for _, r := range providers {
			name(r, "id", "name")
			key := str(r["id"])
			if num(r["seq"]) > num(providerOptions[key]["seq"]) {
				providerOptions[key] = r
			}
		}
		mw, ma := op, slices.Clone(oa)
		if q.Provider != "" && q.Provider != "all" {
			v := q.Provider
			if v == "unrouted" {
				v = ""
			}
			mw += " AND providerId=?"
			ma = append(ma, v)
		}
		models, e := queryMaps(db, "SELECT DISTINCT model FROM usage_requests"+mw, ma...)
		if e != nil {
			return nil, e
		}
		for _, r := range models {
			modelOptions[str(r["model"])] = true
		}
		statuses, e := queryMaps(db, "SELECT DISTINCT status FROM usage_requests"+op, oa...)
		if e != nil {
			return nil, e
		}
		for _, r := range statuses {
			statusOptions[integer(r["status"])] = true
		}
	}
	finishUsageAggregate(summary)
	total := integer(summary["requests"])
	if q.Tab != "requests" {
		total = len(groups)
	}
	pages := max(1, (total+q.PageSize-1)/q.PageSize)
	q.Page = min(q.Page, pages)
	rows := []M{}
	if q.Tab == "requests" {
		rows, e = u.requestPage(q)
		if e != nil {
			return nil, e
		}
	} else {
		for _, r := range groups {
			finishUsageAggregate(r)
			rows = append(rows, r)
		}
		slices.SortFunc(rows, func(a, b M) int {
			if n := integer(b["requests"]) - integer(a["requests"]); n != 0 {
				return n
			}
			if n := strings.Compare(str(a["providerId"]), str(b["providerId"])); n != 0 {
				return n
			}
			if q.Tab == "keys" {
				return strings.Compare(str(a["keyId"]), str(b["keyId"]))
			}
			return strings.Compare(str(a["model"]), str(b["model"]))
		})
		start := min(len(rows), (q.Page-1)*q.PageSize)
		rows = rows[start:min(len(rows), start+q.PageSize)]
	}
	start, end := time.Now(), time.Now()
	if firstTime > 0 {
		start = time.UnixMilli(firstTime)
	}
	if lastTime > 0 {
		end = time.UnixMilli(lastTime + 1)
	}
	if q.Start != nil {
		start = *q.Start
	}
	if q.End != nil {
		end = *q.End
	}
	bucket := "day"
	if end.Sub(start) <= 48*time.Hour {
		bucket = "hour"
	} else if end.Sub(start) > 180*24*time.Hour {
		bucket = "month"
	}
	chart := map[string]M{}
	for _, c := range u.chunks {
		db, e := u.chunk(c)
		if e != nil {
			return nil, e
		}
		w, a, e := u.chunkWhere(q, c, true)
		if e != nil {
			return nil, e
		}
		part, e := queryMaps(db, "SELECT mygateway_bucket(startedAt,?) AS label,COUNT(*) AS requests,SUM(totalTokens) AS tokens,COUNT(totalTokens) AS knownUsage FROM usage_requests"+w+" GROUP BY label", append([]any{bucket}, a...)...)
		if e != nil {
			return nil, e
		}
		for _, r := range part {
			label := str(r["label"])
			dst := chart[label]
			if dst == nil {
				dst = M{"label": label, "requests": 0, "tokens": nil, "knownUsage": 0}
				chart[label] = dst
			}
			for _, k := range []string{"requests", "knownUsage", "tokens"} {
				if r[k] != nil {
					dst[k] = num(dst[k]) + num(r[k])
				}
			}
		}
	}
	chartRows := []M{}
	for _, r := range chart {
		chartRows = append(chartRows, r)
	}
	chartRows = fillChart(chartRows, start, end, bucket)
	providers := []M{}
	for _, r := range providerOptions {
		delete(r, "seq")
		providers = append(providers, r)
	}
	slices.SortFunc(providers, func(a, b M) int { return strings.Compare(str(a["name"]), str(b["name"])) })
	models := []string{}
	for value := range modelOptions {
		models = append(models, value)
	}
	slices.Sort(models)
	statuses := []int{}
	for value := range statusOptions {
		statuses = append(statuses, value)
	}
	slices.Sort(statuses)
	var historyFirstValue any
	if historyFirst > 0 {
		historyFirstValue = historyFirst
	}
	return M{"summary": summary, "rows": rows, "chart": chartRows, "bucket": bucket, "timeZone": time.Local.String(), "counts": M{"requests": summary["requests"], "providers": len(countsProviders), "models": len(countsModels)}, "totalRows": total, "page": q.Page, "pageSize": q.PageSize, "pageCount": pages, "snapshot": q.Snapshot, "options": M{"providers": providers, "models": models, "statuses": statuses}, "topProviders": topUsageRanks(providerRanks, "provider", 5), "topModels": topUsageRanks(modelRanks, "model", 5), "history": M{"total": historyTotal, "first": historyFirstValue, "retention": "all", "storage": "sqlite-chunks", "chunks": len(u.all)}, "refreshedAt": Now()}, nil
}

func topUsageRanks(groups map[string]M, label string, limit int) []M {
	rows := make([]M, 0, len(groups))
	for _, group := range groups {
		if group["totalTokens"] == nil || num(group["knownUsage"]) == 0 {
			continue
		}
		rows = append(rows, M{label: group[label], "totalTokens": group["totalTokens"], "knownUsage": group["knownUsage"]})
	}
	slices.SortFunc(rows, func(a, b M) int {
		av, bv := num(a["totalTokens"]), num(b["totalTokens"])
		if av > bv {
			return -1
		}
		if av < bv {
			return 1
		}
		return strings.Compare(str(a[label]), str(b[label]))
	})
	return rows[:min(len(rows), limit)]
}

func fillChart(rows []M, start, end time.Time, bucket string) []M {
	start = start.In(time.Local)
	switch bucket {
	case "hour":
		start = start.Add(-time.Duration(start.Minute())*time.Minute - time.Duration(start.Second())*time.Second - time.Duration(start.Nanosecond()))
	case "month":
		start = time.Date(start.Year(), start.Month(), 1, 0, 0, 0, 0, start.Location())
	default:
		start = time.Date(start.Year(), start.Month(), start.Day(), 0, 0, 0, 0, start.Location())
	}
	byLabel := map[string]M{}
	for _, row := range rows {
		byLabel[str(row["label"])] = row
	}
	for n := 0; start.Before(end) && n < 2400; n++ {
		key := chartBucket(start, bucket)
		if byLabel[key] == nil {
			byLabel[key] = M{"label": key, "requests": 0, "tokens": 0, "knownUsage": 0}
		}
		switch bucket {
		case "hour":
			start = start.Add(time.Hour)
		case "month":
			start = start.AddDate(0, 1, 0)
		default:
			start = start.AddDate(0, 0, 1)
		}
	}
	out := []M{}
	for _, r := range byLabel {
		out = append(out, r)
	}
	slices.SortFunc(out, func(a, b M) int { return strings.Compare(str(a["label"]), str(b["label"])) })
	return out
}

// Merge small keyset pages so requesting a distant page never loads all request logs into memory.
type requestCursor struct {
	chunk             *usageChunk
	where             string
	args              []any
	rows              []M
	lastTime, lastSeq int64
	done              bool
}
type requestHeap []*requestCursor

func (h requestHeap) Len() int { return len(h) }
func (h requestHeap) Less(i, j int) bool {
	a, b := h[i].rows[0], h[j].rows[0]
	if num(a["startedAt"]) != num(b["startedAt"]) {
		return num(a["startedAt"]) > num(b["startedAt"])
	}
	return num(a["seq"]) > num(b["seq"])
}
func (h requestHeap) Swap(i, j int) { h[i], h[j] = h[j], h[i] }
func (h *requestHeap) Push(v any)   { *h = append(*h, v.(*requestCursor)) }
func (h *requestHeap) Pop() any     { old := *h; n := len(old); v := old[n-1]; *h = old[:n-1]; return v }
func (u *usageReadView) refill(cursor *requestCursor) error {
	if cursor.done {
		return nil
	}
	db, e := u.chunk(cursor.chunk)
	if e != nil {
		return e
	}
	where, args := cursor.where, slices.Clone(cursor.args)
	if cursor.lastSeq > 0 {
		where += " AND (startedAt<? OR (startedAt=? AND seq<?))"
		args = append(args, cursor.lastTime, cursor.lastTime, cursor.lastSeq)
	}
	rows, e := queryMaps(db, "SELECT seq,"+usageColumns+",CASE WHEN streaming=1 AND firstTokenMs IS NOT NULL AND outputTokens>0 AND durationMs>firstTokenMs THEN outputTokens*1000.0/(durationMs-firstTokenMs) END AS tokensPerSecond FROM usage_requests"+where+" ORDER BY startedAt DESC,seq DESC LIMIT 100", args...)
	if e != nil {
		return e
	}
	cursor.rows = rows
	cursor.done = len(rows) < 100
	if len(rows) > 0 {
		last := rows[len(rows)-1]
		cursor.lastTime = int64(num(last["startedAt"]))
		cursor.lastSeq = int64(num(last["seq"]))
	}
	return nil
}
func (u *usageReadView) requestPage(q usageFilter) ([]M, error) {
	h := &requestHeap{}
	heap.Init(h)
	for _, chunk := range u.chunks {
		w, a, e := u.chunkWhere(q, chunk, true)
		if e != nil {
			return nil, e
		}
		c := &requestCursor{chunk: chunk, where: w, args: a}
		if e = u.refill(c); e != nil {
			return nil, e
		}
		if len(c.rows) > 0 {
			heap.Push(h, c)
		}
	}
	out := []M{}
	offset := (q.Page - 1) * q.PageSize
	for n := 0; h.Len() > 0 && len(out) < q.PageSize; n++ {
		c := heap.Pop(h).(*requestCursor)
		r := c.rows[0]
		c.rows = c.rows[1:]
		if n >= offset {
			delete(r, "seq")
			r["coverageReason"] = usageReason(r)
			out = append(out, r)
		}
		if len(c.rows) == 0 {
			if e := u.refill(c); e != nil {
				return nil, e
			}
		}
		if len(c.rows) > 0 {
			heap.Push(h, c)
		}
	}
	return out, nil
}
