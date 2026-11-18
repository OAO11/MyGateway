package gateway

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	upstreamMaxRetries          = 2
	upstreamRateLimitMaxRetries = 5
	upstreamRetryBase           = 500 * time.Millisecond
	upstreamRetryMax            = 30 * time.Second
)

func retryableUpstreamStatus(status int) bool {
	switch status {
	case http.StatusRequestTimeout, http.StatusTooEarly, http.StatusTooManyRequests,
		http.StatusInternalServerError, http.StatusBadGateway, http.StatusServiceUnavailable,
		http.StatusGatewayTimeout, 520, 521, 522, 523, 524, 529:
		return true
	default:
		return false
	}
}

func upstreamRetryLimit(status int) int {
	if status == http.StatusTooManyRequests {
		return upstreamRateLimitMaxRetries
	}
	return upstreamMaxRetries
}

func retryableUpstreamError(err error) bool {
	if err == nil {
		return false
	}
	var urlError *url.Error
	if errors.As(err, &urlError) {
		return retryableUpstreamError(urlError.Err)
	}
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
		return true
	}
	var networkError net.Error
	return errors.As(err, &networkError) && (networkError.Timeout() || networkError.Temporary())
}

func upstreamRetryDelay(response *http.Response, retry int, now time.Time) time.Duration {
	if response != nil {
		if delay, ok := parseRetryAfter(response.Header.Get("Retry-After"), now); ok {
			return min(delay, upstreamRetryMax)
		}
	}
	return min(upstreamRetryBase<<retry, upstreamRetryMax)
}

func parseRetryAfter(value string, now time.Time) (time.Duration, bool) {
	value = strings.TrimSpace(value)
	if value == "" {
		return 0, false
	}
	if seconds, err := strconv.ParseInt(value, 10, 64); err == nil {
		if seconds < 0 {
			return 0, false
		}
		if seconds > int64(upstreamRetryMax/time.Second) {
			return upstreamRetryMax, true
		}
		return time.Duration(seconds) * time.Second, true
	}
	when, err := http.ParseTime(value)
	if err != nil {
		return 0, false
	}
	return max(when.Sub(now), 0), true
}

func waitForUpstreamRetry(ctx context.Context, delay time.Duration) bool {
	if delay <= 0 {
		return ctx.Err() == nil
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}
