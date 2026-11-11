package gateway

import "net/http"

// Preserve the caller's identity and protocol/session metadata. Authentication
// always comes from the selected provider (or a script ticket), never the client.
func forwardClientHeaders(dst, src http.Header) {
	for _, name := range []string{"Accept", "User-Agent", "Originator", "Version", "Session_id", "Session-Id", "Thread-Id", "Conversation_id", "X-Codex-Window-Id", "X-Codex-Turn-Id", "X-App", "X-Opencode-Session", "OpenAI-Beta", "Anthropic-Version", "Anthropic-Beta", "X-Codex-Turn-State", "X-Codex-Turn-Metadata", "X-Codex-Beta-Features", "X-Codex-Session-Id", "X-Codex-Conversation-Id", "X-Oai-Request-Id", "X-Client-Request-Id"} {
		if values := src.Values(name); len(values) > 0 {
			dst[http.CanonicalHeaderKey(name)] = append([]string(nil), values...)
		}
	}
}
