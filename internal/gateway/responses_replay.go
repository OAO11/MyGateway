package gateway

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"strings"
	"time"
)

// Only compacted conversations need a portable plaintext snapshot. It is
// application-encrypted on disk and scoped to the real caller's session, never
// exposed in snapshots/logs and never keyed by provider credentials. Bounds
// prevent upstream-controlled compaction output from growing the DB forever.
const responseReplayEntryLimit = 16 << 20
const responseReplayTotalLimit = 128 << 20
const responseReplayEntries = 256

func responseReplayScope(client string, headers http.Header) string {
	for _, name := range []string{"Session_id", "Session-Id", "X-Codex-Session-Id", "Thread-Id", "Conversation_id", "X-Codex-Conversation-Id", "X-Opencode-Session"} {
		if id := strings.TrimSpace(headers.Get(name)); id != "" && len(id) <= 256 {
			return digest([]byte(client + "\x00" + id))
		}
	}
	return "" // No global fallback that could mix two clients' conversations.
}

func (s *Store) responseReplay(scope string, item M) ([]any, error) {
	// Prefer real readable checkpoint content if the upstream supplies it.
	var parts []any
	if summary := str(item["summary"]); summary != "" {
		parts = []any{M{"type": "input_text", "text": summary}}
	}
	for _, field := range []string{"summary", "content"} {
		for _, raw := range arrayOf(item[field]) {
			part := object(raw)
			if str(part["text"]) != "" {
				parts = append(parts, M{"type": "input_text", "text": str(part["text"])})
			}
		}
	}
	if len(parts) > 0 {
		return []any{M{"type": "message", "role": "user", "content": parts}}, nil
	}
	blob := str(item["encrypted_content"])
	if blob == "" {
		if len(arrayOf(item["content"])) > 0 || len(arrayOf(item["summary"])) > 0 {
			return nil, errUnrecoverableResponseContext
		}
		if item["encrypted_content"] != nil && item["encrypted_content"] != "" {
			return nil, errUnrecoverableResponseContext
		}
		return []any{}, nil // Marker only; no checkpoint payload exists to lose.
	}
	if scope == "" {
		return nil, errUnrecoverableResponseContext
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	var cipher string
	err := s.db.QueryRow("SELECT cipher FROM response_replay WHERE scope=? AND digest=?", scope, digest([]byte(blob))).Scan(&cipher)
	if err == sql.ErrNoRows {
		return nil, errUnrecoverableResponseContext
	}
	if err != nil {
		return nil, err
	}
	raw, err := s.codec.Decrypt(cipher)
	if err != nil {
		return nil, errUnrecoverableResponseContext
	}
	var input []any
	if len(raw) > responseReplayEntryLimit || json.Unmarshal([]byte(raw), &input) != nil {
		return nil, errUnrecoverableResponseContext
	}
	return input, nil
}

func (s *Store) saveResponseReplay(scope, blob string, input []any) error {
	if scope == "" || blob == "" || len(blob) > responsesWireLimit {
		return nil
	}
	raw, err := json.Marshal(input)
	if err != nil {
		return err
	}
	if len(raw) > responseReplayEntryLimit {
		return errUnrecoverableResponseContext
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	cipher, err := s.codec.Encrypt(string(raw))
	if err != nil {
		return err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	_, err = tx.Exec(`INSERT INTO response_replay(scope,digest,created_at,cipher,size) VALUES(?,?,?,?,?)
        ON CONFLICT(scope,digest) DO UPDATE SET created_at=excluded.created_at,cipher=excluded.cipher,size=excluded.size`, scope, digest([]byte(blob)), time.Now().UnixMilli(), cipher, len(cipher))
	if err != nil {
		return err
	}
	// Oldest records are evicted first, retaining the newest checkpoint for
	// active sessions while respecting both entry and encrypted-byte budgets.
	rows, err := tx.Query("SELECT scope,digest,size FROM response_replay ORDER BY created_at DESC,rowid DESC")
	if err != nil {
		return err
	}
	type key struct{ scope, digest string }
	var remove []key
	total, count := 0, 0
	for rows.Next() {
		var k key
		var size int
		if err = rows.Scan(&k.scope, &k.digest, &size); err != nil {
			rows.Close()
			return err
		}
		total += size
		count++
		if count > responseReplayEntries || total > responseReplayTotalLimit {
			remove = append(remove, k)
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	for _, k := range remove {
		if _, err = tx.Exec("DELETE FROM response_replay WHERE scope=? AND digest=?", k.scope, k.digest); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (g *Gateway) captureResponseReplay(parser *UsageParser, body M, scope string) {
	if scope == "" {
		return
	}
	var pending []string
	retained := map[string]int{}
	saved := map[string]bool{}
	parser.onPayload = func(payload M) {
		kind := str(payload["type"])
		if kind == "response.output_item.done" {
			item := object(payload["item"])
			if compactionItem(item) {
				if len(pending) < 8 {
					pending = append(pending, str(item["encrypted_content"]))
				}
			} else if len(retained) < 4096 {
				retained[responseItemFingerprint(item)]++
			}
			return
		}
		response := object(payload["response"])
		if _, hasResponse := payload["response"]; !hasResponse {
			response = payload
		}
		if kind == "response.failed" || kind == "response.incomplete" || response["error"] != nil || response["status"] == "incomplete" || response["status"] == "failed" {
			pending = nil
			return
		}
		// JSON compact responses have no event type. For streams only commit
		// checkpoints once the response completes, never from a failed attempt.
		if kind != "" && kind != "response.completed" {
			return
		}
		if len(arrayOf(response["output"])) > 0 {
			retained = map[string]int{}
		}
		for _, raw := range arrayOf(response["output"]) {
			item := object(raw)
			if compactionItem(item) {
				if len(pending) < 8 {
					pending = append(pending, str(item["encrypted_content"]))
				}
			} else if len(retained) < 4096 {
				retained[responseItemFingerprint(item)]++
			}
		}
		if len(pending) == 0 {
			return
		}
		input, _, err := g.recoverResponseInput(scope, body["input"], responsesRejection{})
		if err != nil {
			parser.Note = "continuation_snapshot_unavailable"
			pending = nil
			return
		}
		compacted := make([]any, 0, len(input))
		for _, item := range input {
			key := responseItemFingerprint(object(item))
			if retained[key] > 0 {
				retained[key]--
				continue
			}
			compacted = append(compacted, item)
		}
		for _, blob := range pending {
			if blob == "" || saved[blob] {
				continue
			}
			if err = g.store.saveResponseReplay(scope, blob, compacted); err != nil {
				parser.Note = "continuation_snapshot_failed"
				continue
			}
			saved[blob] = true
		}
		pending = nil
	}
}

// Match visible item identity without resource-specific opaque metadata.
func responseItemFingerprint(item M) string {
	plain := copyOf(item)
	for _, field := range []string{"id", "encrypted_content", "internal_chat_message_metadata_passthrough", "status"} {
		delete(plain, field)
	}
	raw, _ := json.Marshal(plain)
	return digest(raw)
}
