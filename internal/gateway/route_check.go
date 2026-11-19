package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"time"
)

type routeProbeContext struct{}
type routeProbeResult struct {
	OK        bool
	Status    int
	RequestID string
}
type discardProbe struct{ header http.Header }

func (w discardProbe) Header() http.Header       { return w.header }
func (discardProbe) WriteHeader(int)             {}
func (discardProbe) Flush()                      {}
func (discardProbe) Write(p []byte) (int, error) { return len(p), nil }

func (b *Backend) routeCheck(ctx context.Context, in M, test bool) (any, error) {
	client, id := str(in["client"]), str(in["route"])
	s := b.Store.routingSnapshot()
	var r Route
	for _, candidate := range Routes(s, client, "") {
		if candidate.ID == id {
			r = candidate
			break
		}
	}
	if r.ID == "" {
		return nil, errors.New("请先保存所选路由")
	}
	protocol := ClientProtocol(client, r.Provider, r.Model)
	endpoint := map[string]string{"chat": "chat/completions", "messages": "messages", "responses": "responses"}[protocol]
	if endpoint == "" {
		return nil, errors.New("协议不受支持")
	}
	keyLabel := routeKeys(r.Provider)[r.KeyIndex].Label
	if keyLabel == "" {
		keyLabel = "默认 Key"
	}
	description := fmt.Sprintf("客户端：%s\n供应商：%s\nKey 标识：%s\n请求模型：%s\n协议：%s", client, r.Provider.Name, keyLabel, r.Model.RequestModel, endpoint)
	if !test {
		last, e := b.Usage.lastRoute(ctx, client, r.ID, r.KeyID, r.Model.RequestModel, endpoint)
		if e != nil {
			return nil, e
		}
		return M{"message": description, "last": last}, nil
	}
	if !b.Gateway.Running() {
		return nil, errors.New("请先启动网关")
	}
	if in["confirmed"] != true {
		return nil, errors.New("未确认发送计费测试")
	}
	payload := M{"model": r.ID, "stream": false}
	if protocol == "responses" {
		payload["input"] = "Reply OK."
		payload["max_output_tokens"] = 16
	} else {
		payload["messages"] = []M{{"role": "user", "content": "Reply OK."}}
		if protocol == "chat" {
			payload["max_completion_tokens"] = 16
		} else {
			payload["max_tokens"] = 16
		}
	}
	raw, _ := json.Marshal(payload)
	res := routeProbeResult{}
	ctx, cancel := context.WithTimeout(context.WithValue(ctx, routeProbeContext{}, &res), 30*time.Second)
	defer cancel()
	path := "/" + client
	if client == "opencode" {
		path += "/" + r.Provider.ID
	}
	req, e := http.NewRequestWithContext(ctx, "POST", path+"/v1/"+endpoint, bytes.NewReader(raw))
	if e != nil {
		return nil, e
	}
	req.Header.Set("Authorization", "Bearer "+s.GatewayToken)
	req.Header.Set("Content-Type", "application/json")
	b.Gateway.ServeHTTP(discardProbe{make(http.Header)}, req)
	return M{"ok": res.OK, "status": res.Status, "requestId": res.RequestID, "message": description}, nil
}
func (u *UsageDB) lastRoute(ctx context.Context, client, route, key, model, endpoint string) (M, error) {
	u.readers.RLock()
	defer u.readers.RUnlock()
	v, e := u.readView(usageFilter{})
	if e != nil {
		return nil, e
	}
	defer v.close()
	var latest M
	for _, c := range slices.Backward(v.chunks) {
		if e := ctx.Err(); e != nil {
			return nil, e
		}
		if latest != nil && time.UnixMilli(int64(num(latest["startedAt"]))).UTC().Format("200601") > c.Month {
			break
		}
		db, e := v.chunk(c)
		if e != nil {
			return nil, e
		}
		w, args, e := v.chunkWhere(usageFilter{Client: client, Snapshot: v.next, Status: "all"}, c, true)
		if e != nil {
			return nil, e
		}
		row, e := first(db, "SELECT id,startedAt,status,outcome FROM usage_requests"+w+" AND routeId=? AND keyId=? AND upstreamModel=? AND endpoint=? AND COALESCE(requestSource,'')!='route-test' ORDER BY startedAt DESC,seq DESC LIMIT 1", append(args, route, key, model, endpoint)...)
		if e != nil {
			return nil, e
		}
		if num(row["startedAt"]) > num(latest["startedAt"]) {
			latest = row
		}
	}
	return latest, nil
}
