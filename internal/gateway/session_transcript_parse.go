package gateway

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
)

func transcriptJSON(value any) string {
	if value == nil {
		return ""
	}
	if text, ok := value.(string); ok {
		return text
	}
	raw, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return ""
	}
	return string(raw)
}
func transcriptContent(value any) string {
	if text, ok := value.(string); ok {
		return text
	}
	items, ok := value.([]any)
	if !ok {
		return ""
	}
	out := []string{}
	for _, item := range items {
		m := object(item)
		switch str(m["type"]) {
		case "text", "input_text", "output_text", "summary_text":
			out = append(out, str(m["text"]))
		case "image", "input_image":
			out = append(out, "[图片附件]")
		case "file", "input_file", "document":
			out = append(out, "[文件附件]")
		}
	}
	return strings.Join(out, "\n\n")
}

var transcriptExitCode = regexp.MustCompile(`(?im)(?:process exited with code|exit(?:ed)?(?: status| code)?)[ :]+(-?\d+)`)

func transcriptToolStatus(output string, failed bool) string {
	if failed {
		return "error"
	}
	if match := transcriptExitCode.FindStringSubmatch(output); len(match) > 1 {
		if match[1] != "0" {
			return "error"
		}
		return "success"
	}
	return "completed" // An output alone does not prove a successful command.
}
func normalizeSessionRow(client string, row M) []SessionEntry {
	result := []SessionEntry{}
	timestamp := transcriptTime(row["timestamp"])
	if client == "codex" {
		payload := object(row["payload"])
		if row["type"] == "event_msg" {
			// Messages and tool calls also occur in event_msg. response_item is the
			// canonical transcript; reading both would duplicate the conversation.
			switch payload["type"] {
			case "turn_aborted":
				result = append(result, SessionEntry{Kind: "event", Time: timestamp, Text: "本轮执行已中断", Status: "error"})
			case "task_complete":
				result = append(result, SessionEntry{Kind: "event", Time: timestamp, Text: "本轮执行结束"})
			}
			return result
		}
		if row["type"] != "response_item" {
			return result
		}
		entry := SessionEntry{Time: timestamp}
		switch str(payload["type"]) {
		case "message":
			role := str(payload["role"])
			if role != "user" && role != "assistant" {
				return result
			}
			entry.Kind = "message"
			entry.Role = role
			entry.Text = transcriptContent(payload["content"])
			entry.Phase = str(payload["phase"])
			if entry.Text == "" {
				return result
			}
		case "function_call", "custom_tool_call":
			entry.Kind = "tool"
			entry.CallID = str(payload["call_id"])
			entry.Name = str(payload["name"])
			entry.Input = transcriptJSON(payload["arguments"])
			if entry.Input == "" {
				entry.Input = transcriptJSON(payload["input"])
			}
		case "function_call_output", "custom_tool_call_output":
			entry.Kind = "result"
			entry.CallID = str(payload["call_id"])
			entry.Output = transcriptJSON(payload["output"])
			entry.Status = transcriptToolStatus(entry.Output, false)
		case "web_search_call":
			entry.Kind = "tool"
			entry.CallID = str(payload["id"])
			entry.Name = "web_search"
			entry.Input = transcriptJSON(payload["action"])
			entry.Status = str(payload["status"])
		default:
			return result
		}
		result = append(result, entry)
	} else if client == "claude" {
		if row["isSidechain"] == true {
			return result
		}
		if row["type"] != "user" && row["type"] != "assistant" {
			return result
		}
		message := object(row["message"])
		role := str(message["role"])
		if role != "user" && role != "assistant" {
			return result
		}
		if text, ok := message["content"].(string); ok {
			if text != "" {
				result = append(result, SessionEntry{Kind: "message", Role: role, Text: text, Time: timestamp})
			}
			return result
		}
		blocks, _ := message["content"].([]any)
		for _, value := range blocks {
			block := object(value)
			entry := SessionEntry{Time: timestamp}
			switch str(block["type"]) {
			case "text":
				entry.Kind = "message"
				entry.Role = role
				entry.Text = str(block["text"])
			case "tool_use":
				entry.Kind = "tool"
				entry.CallID = str(block["id"])
				entry.Name = str(block["name"])
				entry.Input = transcriptJSON(block["input"])
			case "tool_result":
				entry.Kind = "result"
				entry.CallID = str(block["tool_use_id"])
				entry.Output = transcriptContent(block["content"])
				if entry.Output == "" {
					entry.Output = transcriptJSON(block["content"])
				}
				entry.Status = transcriptToolStatus(entry.Output, block["is_error"] == true)
			case "image", "document":
				entry.Kind = "message"
				entry.Role = role
				entry.Text = "[附件]"
			default:
				continue
			}
			result = append(result, entry)
			if len(result) >= transcriptPageRows {
				result = append(result, SessionEntry{Kind: "event", Text: "单条消息内容较多，后续内容已省略。", Truncated: true})
				break
			}
		}
	}
	return result
}
func normalizeOpenCodePart(part, message M) []SessionEntry {
	role := str(message["role"])
	timestamp := transcriptTime(object(message["time"])["created"])
	entry := SessionEntry{ID: str(part["id"]), Time: timestamp, Role: role}
	switch str(part["type"]) {
	case "text":
		if role != "user" && role != "assistant" {
			return nil
		}
		entry.Kind = "message"
		entry.Text = str(part["text"])
	case "file":
		entry.Kind = "message"
		entry.Text = "[文件附件] " + cleanTitle(str(part["filename"]))
	case "tool":
		entry.Kind = "tool"
		entry.Role = ""
		entry.Name = str(part["tool"])
		entry.CallID = str(part["callID"])
		state := object(part["state"])
		entry.Input = transcriptJSON(state["input"])
		entry.Output = transcriptJSON(state["output"])
		entry.Status = str(state["status"])
		if state["error"] != nil {
			entry.Output = transcriptJSON(state["error"])
			entry.Status = "error"
		}
		if started := object(state["time"])["start"]; started != nil {
			entry.Time = transcriptTime(started)
		}
	case "step-finish":
		entry.Kind = "event"
		entry.Text = "执行步骤结束"
	default:
		return nil
	}
	if entry.ID == "" {
		entry.ID = fmt.Sprint(part["messageID"], ":", part["type"])
	}
	limitSessionEntry(&entry)
	return []SessionEntry{entry}
}
