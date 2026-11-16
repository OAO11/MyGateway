package gateway

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
)

func TestResponsesInspectionIsBoundedLosslessAndHandlesFinalSSEBlock(t *testing.T) {
	for _, encoded := range []bool{false, true} {
		body := []byte(`{"error":{"message":"The encrypted content could not be verified ` + strings.Repeat("x", responsesPreviewLimit) + `"}}`)
		h := http.Header{"Content-Type": []string{"application/json"}}
		if encoded {
			var buf bytes.Buffer
			writer := gzip.NewWriter(&buf)
			_, _ = writer.Write(body)
			_ = writer.Close()
			body = buf.Bytes()
			h.Set("Content-Encoding", "gzip")
		}
		res := &http.Response{StatusCode: 400, Header: h, Body: io.NopCloser(bytes.NewReader(body))}
		if inspectResponses(res) != nil {
			t.Fatal("oversized error was treated as a safe retry")
		}
		restored, _ := io.ReadAll(res.Body)
		if !bytes.Equal(restored, body) {
			t.Fatal("inspection truncated or changed response bytes")
		}
	}
	for _, body := range []string{
		"event: error\ndata: {\"code\":\"invalid_encrypted_content\",\"message\":\"bad\"}",
		"data: {\"type\":\"response.failed\",\"response\":" + foreignReasoningError + "}",
	} {
		res := &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": []string{"text/event-stream"}}, Body: io.NopCloser(strings.NewReader(body))}
		if inspectResponses(res) == nil {
			t.Fatal("final error block without delimiter was missed")
		}
	}
}

func TestResponsesCompactionRetainedMessagesAreNotDuplicated(t *testing.T) {
	b := responseFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var body M
		_ = json.NewDecoder(r.Body).Decode(&body)
		if strings.HasSuffix(r.URL.Path, "/responses/compact") {
			output := []any{visibleResponseHistory()[0], M{"type": "compaction", "encrypted_content": "checkpoint-with-retained-user"}}
			_ = json.NewEncoder(w).Encode(M{"output": output})
			return
		}
		for _, raw := range arrayOf(body["input"]) {
			if compactionItem(object(raw)) {
				w.WriteHeader(400)
				io.WriteString(w, foreignReasoningError)
				return
			}
		}
		if !reflect.DeepEqual(body["input"], visibleResponseHistory()) {
			t.Errorf("retained user message duplicated/reordered: %v", body["input"])
		}
		io.WriteString(w, `{"id":"continued"}`)
	})
	postResponse(t, b, "p_123456789abc/fixture-model", "responses/compact", "retained-thread", M{"input": visibleResponseHistory()})
	w := postResponse(t, b, "p_223456789abc/fixture-model", "responses", "retained-thread", M{"input": []any{visibleResponseHistory()[0], M{"type": "compaction", "encrypted_content": "checkpoint-with-retained-user"}}})
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
}

func TestResponsesReadableCompactionSummaryIsPreserved(t *testing.T) {
	b := syncStatusBackend(t)
	for _, field := range []string{"content", "summary"} {
		input := []any{M{"type": "context_compaction", field: []any{M{"type": "summary_text", "text": "real checkpoint text"}}}}
		recovered, _, err := b.Gateway.recoverResponseInput("", input, responsesRejection{})
		if err != nil || !strings.Contains(string(mustJSON(t, recovered)), "real checkpoint text") {
			t.Fatal("readable checkpoint lost", err)
		}
	}
	if _, _, err := b.Gateway.recoverResponseInput("", []any{M{"type": "compaction", "content": []any{M{"type": "encrypted_content", "encrypted_content": "only-context"}}}}, responsesRejection{}); err == nil {
		t.Fatal("encrypted checkpoint was silently erased")
	}
}

type continuationScriptFixture struct {
	calls, releases atomic.Int32
	t               *testing.T
}

func (s *continuationScriptFixture) Bound(string) bool { return true }
func (s *continuationScriptFixture) Target(ctx context.Context, p Provider, endpoint, query string, incoming http.Header) (string, http.Header, func(), error) {
	if ctx.Value(selectedKeyCipherContext{}) != p.Secret {
		s.t.Error("script switched selected key")
	}
	n := s.calls.Add(1)
	return UpstreamURL(p.BaseURL, endpoint), http.Header{"Authorization": []string{fmt.Sprintf("Bearer ticket-%d", n)}}, func() { s.releases.Add(1) }, nil
}
func TestResponsesCompatibilityRenewsScriptGrantWithoutSwitchingKey(t *testing.T) {
	calls := 0
	b := responseFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Header.Get("Authorization") != fmt.Sprintf("Bearer ticket-%d", calls) {
			t.Error("script ticket was reused or replaced with a client key")
		}
		if calls == 1 {
			w.WriteHeader(400)
			io.WriteString(w, foreignReasoningError)
			return
		}
		io.WriteString(w, `{"id":"continued-via-script"}`)
	})
	script := &continuationScriptFixture{t: t}
	b.Gateway.Scripts = script
	w := postResponse(t, b, "p_223456789abc/fixture-model", "responses", "script-thread", M{"input": withForeignReasoning()})
	if w.Code != 200 || calls != 2 || script.calls.Load() != 2 || script.releases.Load() != 2 {
		t.Fatal("script grant lifetime/continuation failed", calls, w.Code, script.calls.Load(), script.releases.Load())
	}
}

func TestResponsesResourceIdentityRecoveryPreservesToolCallIDs(t *testing.T) {
	calls := 0
	b := responseFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls++
		if calls == 1 {
			w.WriteHeader(400)
			io.WriteString(w, `{"error":{"message":"The requested item was created under a different Azure OpenAI resource."}}`)
			return
		}
		var body M
		_ = json.NewDecoder(r.Body).Decode(&body)
		items := arrayOf(body["input"])
		for _, raw := range items {
			if object(raw)["id"] != nil {
				t.Error("foreign resource id survived")
			}
		}
		if object(items[2])["call_id"] != "call_1" || object(items[3])["call_id"] != "call_1" {
			t.Fatal("tool call/result pairing was broken")
		}
		io.WriteString(w, `{"id":"continued"}`)
	})
	w := postResponse(t, b, "p_223456789abc/fixture-model", "responses", "identity-thread", M{"input": visibleResponseHistory()})
	if calls != 2 || w.Code != 200 {
		t.Fatal("resource-id-only history cannot continue", calls, w.Code, w.Body.String())
	}
}

func TestResponsesRecoveryBudgetPreventsCheckpointAmplification(t *testing.T) {
	b := syncStatusBackend(t)
	scope := "fixture-scope"
	large := []any{M{"role": "user", "content": strings.Repeat("x", 1<<20)}}
	if err := b.Store.saveResponseReplay(scope, "shared-checkpoint", large); err != nil {
		t.Fatal(err)
	}
	repeated := make([]any, 70)
	for i := range repeated {
		repeated[i] = M{"type": "compaction", "encrypted_content": "shared-checkpoint"}
	}
	if _, _, err := b.Gateway.recoverResponseInput(scope, repeated, responsesRejection{}); err == nil {
		t.Fatal("unbounded repeated-checkpoint expansion accepted")
	}
	// The snapshot limit is NOT a lower limit on ordinary visible history.
	visible := []any{M{"role": "user", "content": strings.Repeat("x", responseReplayEntryLimit+1)}, M{"type": "reasoning", "encrypted_content": "old"}}
	recovered, changed, err := b.Gateway.recoverResponseInput("", visible, responsesRejection{})
	if err != nil || !changed || len(recovered) != 1 {
		t.Fatal("ordinary history incorrectly limited to snapshot size", err)
	}
}
