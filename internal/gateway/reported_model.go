package gateway

import (
	"strings"
	"unicode"
)

const (
	modelBody = 1 + iota
	modelFinalBody
	modelRoutingHeader // Explicit serving-model metadata can differ from an echoed alias.
)

type modelReport struct {
	name   string
	rank   int
	failed bool
}

// Conflicting reports at the same rank stay unknown, even if another chunk repeats one.
func (p *UsageParser) modelCandidate(raw any, rank int) {
	if rank < p.modelReport.rank {
		return
	}
	s, ok := raw.(string)
	if !ok || len(s) > 512 {
		return
	}
	s = strings.Trim(s, " ")
	if s == "" || strings.IndexFunc(s, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r) && !strings.ContainsRune("-._/:@+~()[]", r)
	}) >= 0 {
		return
	}
	for _, secret := range p.secrets {
		if secret != "" && strings.Contains(s, secret) {
			return
		}
	}
	if rank == p.modelReport.rank && s != p.modelReport.name {
		s = ""
	}
	p.modelReport.name, p.modelReport.rank = s, rank
}

// Some Codex Responses streams carry the serving-model header in event metadata.
func (p *UsageParser) modelEventHeaders(raw any) {
	for key, v := range object(raw) {
		if !strings.EqualFold(key, "openai-model") && !strings.EqualFold(key, "x-openai-model") {
			continue
		}
		if vs, ok := v.([]any); ok {
			for _, item := range vs {
				p.modelCandidate(item, modelRoutingHeader)
			}
		} else {
			p.modelCandidate(v, modelRoutingHeader)
		}
	}
}

func (p *UsageParser) observeModel(m M, kind string) {
	scope, rank := m, modelBody
	switch p.protocol {
	case "responses":
		if p.SSE {
			switch kind {
			case "response.completed":
				rank = modelFinalBody
			case "response.created", "response.in_progress", "response.metadata":
			default:
				return
			}
			scope = object(m["response"])
		} else if _, output := m["output"].([]any); m["object"] != "response" && !output {
			return
		}
		if scope["error"] != nil || scope["status"] == "incomplete" || scope["status"] == "failed" {
			p.modelReport.failed = true
			return
		}
		p.modelEventHeaders(m["headers"])
		if p.SSE {
			p.modelEventHeaders(scope["headers"])
		}
	case "messages":
		if p.SSE {
			if kind != "message_start" {
				return
			}
			scope = object(m["message"])
		} else if kind != "message" {
			return
		}
	case "chat":
		if _, choices := m["choices"].([]any); !choices && m["object"] != "chat.completion" && m["object"] != "chat.completion.chunk" {
			return
		}
	default:
		return
	}
	p.modelCandidate(scope["model"], rank)
}
