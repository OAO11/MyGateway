package gateway

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(request *http.Request) (*http.Response, error) {
	return f(request)
}

func TestGatewayRetriesTransientUpstreamStatusesBeforeForwarding(t *testing.T) {
	for _, status := range []int{http.StatusTooManyRequests, http.StatusBadGateway, http.StatusServiceUnavailable, 529} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			var calls atomic.Int32
			b := responseFixture(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer provider-key-p_223456789abc" {
					t.Error("retry changed the selected provider key")
				}
				if calls.Add(1) == 1 {
					w.Header().Set("Retry-After", "0")
					w.WriteHeader(status)
					_, _ = io.WriteString(w, "transient upstream failure")
					return
				}
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = io.WriteString(w, "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"input_tokens\":1,\"output_tokens\":1}}}\n\n")
			})

			w := postResponse(t, b, "p_223456789abc/fixture-model", "responses", "retry-thread", M{"input": []any{}, "stream": true})
			if w.Code != http.StatusOK || calls.Load() != 2 || strings.Contains(w.Body.String(), "transient upstream failure") || !strings.Contains(w.Body.String(), "response.completed") {
				t.Fatalf("retry did not recover transient status %d: calls=%d status=%d body=%s", status, calls.Load(), w.Code, w.Body.String())
			}
			result, err := b.Usage.Query(M{"tab": "requests", "pageSize": 10})
			if err != nil {
				t.Fatal(err)
			}
			if rows := result["rows"].([]M); len(rows) != 1 {
				t.Fatalf("internal retry created duplicate usage records: %d", len(rows))
			}
		})
	}
}

func TestGatewayRetriesTransientTransportFailure(t *testing.T) {
	var calls atomic.Int32
	b := responseFixture(t, func(w http.ResponseWriter, r *http.Request) {
		t.Fatal("custom transport should bypass the fixture server")
	})
	b.Gateway.client = &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		if calls.Add(1) == 1 {
			return nil, &url.Error{Op: "Post", URL: request.URL.String(), Err: &net.DNSError{Err: "timeout", IsTimeout: true}}
		}
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     http.Header{"Content-Type": []string{"text/event-stream"}},
			Body:       io.NopCloser(strings.NewReader("event: response.completed\ndata: {\"type\":\"response.completed\"}\n\n")),
			Request:    request,
		}, nil
	})}
	w := postResponse(t, b, "p_223456789abc/fixture-model", "responses", "retry-thread", M{"input": []any{}, "stream": true})
	if w.Code != http.StatusOK || calls.Load() != 2 || !strings.Contains(w.Body.String(), "response.completed") {
		t.Fatalf("transport retry failed: calls=%d status=%d body=%s", calls.Load(), w.Code, w.Body.String())
	}
}

func TestRetryableUpstreamErrorExcludesPermanentFailures(t *testing.T) {
	for _, err := range []error{io.EOF, io.ErrUnexpectedEOF, &net.OpError{Op: "read", Err: &net.DNSError{Err: "timeout", IsTimeout: true}}} {
		if retryableUpstreamError(err) {
			t.Errorf("ambiguous transport error marked safe to replay: %v", err)
		}
	}
	if retryableUpstreamError(&url.Error{Op: "Post", URL: "https://upstream.invalid", Err: &net.DNSError{Err: "no such host", IsNotFound: true}}) {
		t.Fatal("permanent DNS failure was marked retryable")
	}
	if retryableUpstreamError(&url.Error{Op: "Post", URL: "https://upstream.invalid", Err: io.ErrClosedPipe}) {
		t.Fatal("permanent transport failure was marked retryable")
	}
	if !retryableUpstreamError(&url.Error{Op: "Post", URL: "https://upstream.invalid", Err: &net.DNSError{Err: "timeout", IsTimeout: true}}) {
		t.Fatal("network timeout was not marked retryable")
	}
}

func TestGatewayDoesNotReplayStreamAfterClientVisibleOutput(t *testing.T) {
	var calls atomic.Int32
	b := responseFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"partial\"}\n\n")
	})
	w := postResponse(t, b, "p_223456789abc/fixture-model", "responses", "stream-thread", M{"input": []any{}, "stream": true})
	if w.Code != http.StatusOK || calls.Load() != 1 || !strings.Contains(w.Body.String(), "partial") {
		t.Fatalf("partially delivered stream was replayed: calls=%d status=%d body=%s", calls.Load(), w.Code, w.Body.String())
	}
	result, err := b.Usage.Query(M{"tab": "requests", "pageSize": 10})
	if err != nil {
		t.Fatal(err)
	}
	if rows := result["rows"].([]M); len(rows) != 1 || rows[0]["outcome"] != "interrupted" {
		t.Fatalf("incomplete output was not logged as interrupted: %#v", result["rows"])
	}
}

func TestGatewayBoundsRetriesAndDoesNotRetryPermanentStatuses(t *testing.T) {
	for _, tc := range []struct {
		name      string
		status    int
		wantCalls int32
	}{
		{name: "rate-limit", status: http.StatusTooManyRequests, wantCalls: upstreamRateLimitMaxRetries + 1},
		{name: "server-failure-limit", status: http.StatusServiceUnavailable, wantCalls: upstreamMaxRetries + 1},
		{name: "unauthorized", status: http.StatusUnauthorized, wantCalls: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			b := responseFixture(t, func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				w.Header().Set("Retry-After", "0")
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, "upstream error")
			})
			w := postResponse(t, b, "p_223456789abc/fixture-model", "responses", "retry-thread", M{"input": []any{}, "stream": true})
			if calls.Load() != tc.wantCalls || w.Code != tc.status || w.Body.String() != "upstream error" {
				t.Fatalf("unexpected retry behavior: calls=%d status=%d body=%s", calls.Load(), w.Code, w.Body.String())
			}
		})
	}
}

func TestUpstreamRetryDelayAndCancellation(t *testing.T) {
	now := time.Date(2026, time.November, 18, 12, 0, 0, 0, time.UTC)
	if got, ok := parseRetryAfter("3", now); !ok || got != 3*time.Second {
		t.Fatalf("seconds Retry-After = %v, %v", got, ok)
	}
	if got, ok := parseRetryAfter(now.Add(5*time.Second).Format(http.TimeFormat), now); !ok || got != 5*time.Second {
		t.Fatalf("date Retry-After = %v, %v", got, ok)
	}
	if got := upstreamRetryDelay(&http.Response{Header: http.Header{"Retry-After": []string{"999"}}}, 0, now); got != upstreamRetryMax {
		t.Fatalf("Retry-After cap = %v", got)
	}
	if got, ok := parseRetryAfter("9223372036854775807", now); !ok || got != upstreamRetryMax {
		t.Fatalf("overflowing Retry-After = %v, %v", got, ok)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if waitForUpstreamRetry(ctx, time.Second) {
		t.Fatal("cancelled retry delay unexpectedly completed")
	}
}
