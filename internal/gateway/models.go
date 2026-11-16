package gateway

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"
)

// This offline snapshot is shared with the migrated UI. It describes model
// vendors, not the capacity or entitlements of a particular upstream account.
//
//go:embed data/models.json
var modelSnapshot []byte

type modelMetadata struct {
	ID              string   `json:"id"`
	Vendor          string   `json:"vendor"`
	ContextWindow   int      `json:"contextWindow"`
	MaxOutput       int      `json:"maxOutput"`
	MaxInput        int      `json:"maxInput"`
	ContextDerived  bool     `json:"contextDerived"`
	ReasoningLevels []string `json:"reasoningLevels"`
	InputModalities []string `json:"inputModalities"`
	Source          string
}

var modelData = func() struct {
	Official  []modelMetadata
	Community struct{ Models []modelMetadata }
} {
	var data struct {
		Official  []modelMetadata
		Community struct{ Models []modelMetadata }
	}
	if err := json.Unmarshal(modelSnapshot, &data); err != nil {
		panic(err)
	}
	return data
}()
var reasoningLevels = []string{"none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"}
var limitSourceNames = []string{"upstream", "official", "derived", "default", "manual", "unknown", "relay", "community"}
var limitFields = []string{"contextWindow", "maxOutput", "maxInput"}
var upstreamFields = map[string][]string{"contextWindow": {"context_window", "context_length"}, "maxOutput": {"max_output_tokens"}, "maxInput": {"max_input_tokens"}}
var omittedGPTHyphen = regexp.MustCompile(`^gpt(\d)`)

func canonicalModelID(id string) string {
	parts := strings.Split(strings.ToLower(id), "/")
	return omittedGPTHyphen.ReplaceAllString(strings.TrimSuffix(parts[len(parts)-1], "[1m]"), "gpt-$1")
}
func officialModel(id, selected string) *modelMetadata {
	key := selected
	if key == "" {
		key = canonicalModelID(id)
		aliases := map[string]string{"claude-opus-4-5-20251101": "claude-opus-4-5", "claude-sonnet-4-5-20250929": "claude-sonnet-4-5", "claude-haiku-4-5-20251001": "claude-haiku-4-5"}
		if alias := aliases[key]; alias != "" {
			key = alias
		}
	}
	for _, row := range modelData.Official {
		if row.ID == key {
			row.Source = "official"
			return &row
		}
	}
	return nil
}
func metadataFor(id, selected string) *modelMetadata {
	key := selected
	if key == "" {
		key = canonicalModelID(id)
	}
	official := officialModel(id, selected)
	for _, candidate := range []string{key, func() string {
		if official != nil {
			return official.ID
		}
		return ""
	}()} {
		for _, row := range modelData.Community.Models {
			if strings.ToLower(row.ID) == candidate {
				row.Source = "models.dev"
				return &row
			}
		}
	}
	return official
}
func limitInteger(v any) (int, bool) {
	var f float64
	switch n := v.(type) {
	case string:
		var e error
		if strings.TrimSpace(n) == "" {
			return 0, false
		}
		f, e = strconv.ParseFloat(strings.TrimSpace(n), 64)
		if e != nil {
			return 0, false
		}
	case json.Number:
		var e error
		f, e = n.Float64()
		if e != nil {
			return 0, false
		}
	case float64:
		f = n
	case int:
		return n, true
	default:
		return 0, false
	}
	if math.IsNaN(f) || math.IsInf(f, 0) || math.Trunc(f) != f || math.Abs(f) > 9007199254740991 {
		return 0, false
	}
	return int(f), true
}

// Keep omitted fields distinct from explicit invalid zero values at the API
// boundary. Existing JSON without "listed" follows the original true default.
func (m *Model) UnmarshalJSON(data []byte) error {
	type plain Model
	raw := map[string]json.RawMessage{}
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	if raw == nil {
		return errors.New("模型必须是对象")
	}
	limits := map[string]bool{}
	values := map[string]int{}
	for _, field := range limitFields {
		if b := raw[field]; len(b) > 0 && !bytes.Equal(b, []byte("null")) {
			var v any
			d := json.NewDecoder(bytes.NewReader(b))
			d.UseNumber()
			if err := d.Decode(&v); err != nil {
				return err
			}
			value, ok := limitInteger(v)
			if !ok {
				return fmt.Errorf("%s 必须是整数", field)
			}
			limits[field] = true
			values[field] = value
		}
		delete(raw, field)
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return err
	}
	p := plain{Listed: true}
	if err = json.Unmarshal(b, &p); err != nil {
		return err
	}
	*m = Model(p)
	m.ContextWindow, m.MaxOutput, m.MaxInput = values["contextWindow"], values["maxOutput"], values["maxInput"]
	m.specifiedLimits = limits
	m.displaySet = raw["displayName"] != nil && !bytes.Equal(raw["displayName"], []byte("null"))
	m.requestSet = raw["requestModel"] != nil && !bytes.Equal(raw["requestModel"], []byte("null"))
	return nil
}
func validModelText(text string) bool {
	if strings.TrimSpace(text) == "" || len(utf16.Encode([]rune(text))) > 250 {
		return false
	}
	for _, r := range text {
		if r < 32 {
			return false
		}
	}
	return true
}
func NormalizeModel(m Model) (Model, error) {
	if strings.Contains(m.ID, "?effort=") {
		return m, errors.New("模型 ID 不能包含网关保留的 ?effort= 标记")
	}
	m.ID = strings.TrimSpace(m.ID)
	if !validModelText(m.ID) {
		return m, errors.New("模型 ID 不能为空或含控制字符")
	}
	if m.DisplayName == "" && !m.displaySet {
		m.DisplayName = m.ID
	}
	if m.RequestModel == "" && !m.requestSet {
		m.RequestModel = m.ID
	}
	if !validModelText(m.DisplayName) || !validModelText(m.RequestModel) {
		return m, errors.New("菜单名和请求模型不能为空或含控制字符")
	}
	m.DisplayName = strings.TrimSpace(m.DisplayName)
	m.RequestModel = strings.TrimSpace(m.RequestModel)
	original := map[string]int{"contextWindow": m.ContextWindow, "maxOutput": m.MaxOutput, "maxInput": m.MaxInput}
	present := map[string]bool{}
	sources := map[string]string{}
	fields := map[string]string{}
	for _, field := range limitFields {
		present[field] = original[field] != 0 || m.specifiedLimits[field]
		source := m.LimitSources[field]
		if !present[field] {
			if field == "maxInput" {
				source = "derived"
			} else {
				source = "default"
			}
		} else if !slices.Contains(limitSourceNames, source) {
			source = "unknown"
		}
		sources[field] = source
		if source == "upstream" && slices.Contains(upstreamFields[field], m.UpstreamLimitFields[field]) {
			fields[field] = m.UpstreamLimitFields[field]
		}
	}
	m.LimitSources = sources
	m.UpstreamLimitFields = fields
	official := officialModel(m.ID, m.OfficialModelID)
	if official != nil {
		m.OfficialModelID = official.ID
	} else {
		m.OfficialModelID = ""
	}
	for _, entry := range []struct {
		key      string
		value    *int
		fallback int
	}{{"contextWindow", &m.ContextWindow, 128000}, {"maxOutput", &m.MaxOutput, 8192}} {
		key := entry.key
		if official != nil && (!present[key] || slices.Contains([]string{"default", "official"}, sources[key])) {
			if key == "contextWindow" {
				*entry.value = official.ContextWindow
			} else {
				*entry.value = official.MaxOutput
			}
			sources[key] = "official"
			if key == "contextWindow" && official.ContextDerived {
				sources[key] = "derived"
			}
		} else if !present[key] {
			*entry.value = entry.fallback
			sources[key] = "default"
		}
	}
	if m.MaxOutput >= m.ContextWindow && slices.Contains([]string{"default", "official", "derived"}, sources["maxOutput"]) {
		m.MaxOutput = min(8192, m.ContextWindow-1)
		sources["maxOutput"] = "derived"
	}
	budget := m.ContextWindow - m.MaxOutput
	if !present["maxInput"] || slices.Contains([]string{"derived", "default", "official"}, sources["maxInput"]) {
		if official != nil && official.MaxInput > 0 && official.MaxInput <= budget {
			m.MaxInput = official.MaxInput
			sources["maxInput"] = "official"
		} else {
			m.MaxInput = budget
			sources["maxInput"] = "derived"
		}
	}
	meta := metadataFor(m.ID, m.OfficialModelID)
	if official == nil && meta != nil {
		if !present["contextWindow"] || sources["contextWindow"] == "default" {
			m.ContextWindow = meta.ContextWindow
			sources["contextWindow"] = "community"
		}
		if !present["maxOutput"] || sources["maxOutput"] == "default" {
			output := meta.MaxOutput
			if output == 0 {
				output = 8192
			}
			m.MaxOutput = min(output, m.ContextWindow-1)
			sources["maxOutput"] = "community"
		}
		if !present["maxInput"] || slices.Contains([]string{"default", "derived"}, sources["maxInput"]) {
			m.MaxInput = m.ContextWindow - m.MaxOutput
			sources["maxInput"] = "derived"
		}
	}
	if !present["contextWindow"] && m.DefaultProfile != "official" && meta != nil && strings.EqualFold(meta.Vendor, "openai") && strings.HasPrefix(meta.ID, "gpt-") {
		m.ContextWindow = min(meta.ContextWindow, 272000)
		sources["contextWindow"] = "relay"
		m.DefaultProfile = "relay"
		if m.MaxOutput >= m.ContextWindow {
			m.MaxOutput = min(8192, m.ContextWindow-1)
			sources["maxOutput"] = "derived"
		}
		if !present["maxInput"] || slices.Contains([]string{"default", "derived", "official"}, sources["maxInput"]) {
			m.MaxInput = m.ContextWindow - m.MaxOutput
			sources["maxInput"] = "derived"
		}
	}
	if m.ContextWindow < 1024 || m.ContextWindow > 10000000 || m.MaxOutput < 1 || m.MaxOutput >= m.ContextWindow || m.MaxInput < 1 || m.MaxInput > m.ContextWindow-m.MaxOutput || m.Context1M && m.MaxOutput >= 1000000 {
		return m, fmt.Errorf("%s: 上下文、输入预算与最大输出不兼容", m.ID)
	}
	advertised := m.ReasoningLevels
	if advertised == nil && meta != nil {
		advertised = slices.Clone(meta.ReasoningLevels)
		if slices.Contains(advertised, "max") {
			advertised = slices.DeleteFunc(advertised, func(s string) bool { return slices.Index(reasoningLevels, s) < slices.Index(reasoningLevels, "high") })
		}
	}
	m.ReasoningLevels = []string{}
	for _, level := range reasoningLevels {
		if slices.Contains(advertised, level) {
			m.ReasoningLevels = append(m.ReasoningLevels, level)
		}
	}
	if !slices.Contains(m.ReasoningLevels, m.ReasoningDefault) {
		m.ReasoningDefault = "auto"
	}
	modalities := m.InputModalities
	if modalities == nil && meta != nil {
		modalities = meta.InputModalities
	}
	m.InputModalities = []string{"text"}
	if slices.Contains(modalities, "image") {
		m.InputModalities = append(m.InputModalities, "image")
	}
	m.MetadataSource = "unknown"
	m.MetadataVendor = ""
	if meta != nil {
		m.MetadataSource = meta.Source
		m.MetadataVendor = meta.Vendor
	}
	clients := []string{}
	for _, c := range m.Clients {
		if slices.Contains(RoutingClients, c) && !slices.Contains(clients, c) {
			clients = append(clients, c)
		}
	}
	m.Clients = clients
	if !slices.Contains(Protocols, m.OpenCodeProtocol) {
		m.OpenCodeProtocol = "chat"
	}
	if m.DefaultProfile == "" {
		m.DefaultProfile = "preserved"
	}
	m.CapabilitySource = "unverified"
	if sources["contextWindow"] == sources["maxOutput"] && sources["maxOutput"] == sources["maxInput"] && slices.Contains([]string{"manual", "upstream"}, sources["maxInput"]) {
		m.CapabilitySource = sources["maxInput"]
	}
	for field, key := range fields {
		if sources[field] != "upstream" || !slices.Contains(upstreamFields[field], key) {
			delete(fields, field)
		}
	}
	return m, nil
}
func ModelLimits(m Model) (context, input, output int) {
	context, input, output = m.ContextWindow, m.MaxInput, m.MaxOutput
	if m.Context1M {
		context = 1000000
		budget := context - output
		if !slices.Contains([]string{"manual", "upstream", "unknown"}, m.LimitSources["maxInput"]) {
			input = budget
		} else {
			input = min(input, budget)
		}
	}
	return
}
func resolvedReasoning(m Model) any {
	if m.ReasoningDefault != "auto" && slices.Contains(m.ReasoningLevels, m.ReasoningDefault) {
		return m.ReasoningDefault
	}
	if slices.Contains(m.ReasoningLevels, "high") {
		return "high"
	}
	if len(m.ReasoningLevels) > 0 {
		return m.ReasoningLevels[0]
	}
	return nil
}
func ValidateCatalog(catalog M) error {
	data, e := json.Marshal(catalog)
	if e != nil {
		return e
	}
	if len(data) > 1024*1024 {
		return errors.New("Codex 目录超过 1 MiB，请减少启用的模型数")
	}
	return nil
}
