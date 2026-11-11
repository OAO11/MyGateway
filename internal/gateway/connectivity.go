package gateway

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"strings"
	"time"
)

// 连通性测试与 CC Switch 的探测口径一致：只探测供应商地址是否可达，不发送真实
// 推理请求、不携带上游 Key、也不拉取模型列表。收到任意 HTTP 响应（包括 401、
// 403、404 和 5xx）即判定可达；只有 DNS 解析、连接被拒、TLS 和超时等网络级失败
// 判定不可达。不支持 /v1/models 的供应商因此也能通过测试，其模型可在“选择模型”
// 或“手动添加”中录入。
const (
	// probeTimeout 是单次探测的等待上限；只读取响应头，不等待模型生成。
	probeTimeout = 8 * time.Second
	// probeRetries 是超时类失败的最大重试次数；连接被拒、DNS 失败等立即返回。
	probeRetries = 1
)

// probeReachability 对目标地址执行轻量探测，返回最后一次尝试的 HTTP 状态码与耗时
// （毫秒）。耗时在收到响应头时结束，即 TTFB；重定向不跟随，3xx 本身已证明可达。
func probeReachability(ctx context.Context, target string, client *http.Client, timeout time.Duration, retries int) (int, int64, error) {
	target = strings.TrimSpace(target)
	if target == "" {
		return 0, 0, errors.New("上游地址为空")
	}
	var status int
	var latency int64
	var err error
	for attempt := 0; ; attempt++ {
		started := time.Now()
		status, err = probeOnce(ctx, target, client, timeout)
		latency = time.Since(started).Milliseconds()
		if err == nil || attempt >= retries || !probeRetryable(err) || ctx.Err() != nil {
			break
		}
	}
	return status, latency, err
}

// probeOnce 执行一次探测：GET 目标地址，收到响应头即返回。不读取响应体，也不设置
// 上游凭据——可达不等于配置正确，测试不应代替真实请求验证 Key 与模型。
func probeOnce(ctx context.Context, target string, client *http.Client, timeout time.Duration) (int, error) {
	attemptCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(attemptCtx, http.MethodGet, target, nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Accept", "*/*")
	res, err := client.Do(req)
	if err != nil {
		return 0, err
	}
	_ = res.Body.Close()
	return res.StatusCode, nil
}

// probeRetryable 仅在超时类失败时允许重试；连接被拒、DNS 失败等永久性失败立即返回。
func probeRetryable(err error) bool {
	var netErr net.Error
	return errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &netErr) && netErr.Timeout())
}

// probeFailureMessage 把网络级失败转换为稳定的中文提示，便于在供应商卡片上直接阅读。
func probeFailureMessage(err error, timeout time.Duration) string {
	if probeRetryable(err) {
		return fmt.Sprintf("连接超时（%d 秒），请检查地址、代理与网络", int(timeout.Seconds()))
	}
	return "无法连接上游，请检查地址、代理与网络：" + err.Error()
}
