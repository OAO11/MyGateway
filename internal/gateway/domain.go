package gateway

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

type M = map[string]any

var RoutingClients = []string{"codex", "claude", "opencode", "pi"}
var Protocols = []string{"responses", "messages", "chat"}

const MaxProviderKeys = 20

type Model struct {
	specifiedLimits        map[string]bool
	displaySet, requestSet bool
	ID                     string            `json:"id"`
	Listed                 bool              `json:"listed"`
	DisplayName            string            `json:"displayName"`
	RequestModel           string            `json:"requestModel"`
	ReasoningLevels        []string          `json:"reasoningLevels"`
	ReasoningDefault       string            `json:"reasoningDefault"`
	InputModalities        []string          `json:"inputModalities"`
	SettingsManual         bool              `json:"settingsManual"`
	MetadataSource         string            `json:"metadataSource"`
	MetadataVendor         string            `json:"metadataVendor"`
	DefaultProfile         string            `json:"defaultProfile"`
	Clients                []string          `json:"clients"`
	ContextWindow          int               `json:"contextWindow"`
	MaxInput               int               `json:"maxInput"`
	MaxOutput              int               `json:"maxOutput"`
	Context1M              bool              `json:"context1m"`
	OfficialModelID        string            `json:"officialModelId,omitempty"`
	LimitSources           map[string]string `json:"limitSources"`
	UpstreamLimitFields    map[string]string `json:"upstreamLimitFields"`
	CapabilitySource       string            `json:"capabilitySource"`
	Missing                bool              `json:"missing"`
	Pinned                 bool              `json:"pinned,omitempty"`
	CatalogSeen            bool              `json:"catalogSeen,omitempty"`
	OpenCodeProtocol       string            `json:"opencodeProtocol"`
}
type Provider struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	BaseURL       string   `json:"baseUrl"`
	Kind          string   `json:"kind"`
	Protocols     []string `json:"protocols"`
	AuthMode      string   `json:"authMode"`
	Enabled       bool     `json:"enabled"`
	Models        []Model  `json:"models"`
	LastDiscovery any      `json:"lastDiscovery"`
	Secret        string   `json:"secret,omitempty"`
	KeyCiphers    []string `json:"keyCiphers,omitempty"`
	KeyRefs       []KeyRef `json:"keyRefs,omitempty"`
	CreatedAt     string   `json:"createdAt"`
}
type Client struct {
	Mode             string   `json:"mode"`
	ActiveProviderID string   `json:"activeProviderId"`
	ProviderIDs      []string `json:"providerIds"`
	ModelIDs         []string `json:"modelIds"`
	DefaultModel     string   `json:"defaultModel"`
}
type UpdateSettings struct {
	TokenCipher      string `json:"tokenCipher,omitempty"`
	DismissedVersion string `json:"dismissedVersion"`
}

// Theme is the interface colour theme: a preset id, or "custom" with a brand hue (0-359)
// and a saturation percentage (0-140).
type Theme struct {
	Preset     string `json:"preset"`
	Hue        int    `json:"hue"`
	Saturation int    `json:"saturation"`
}
type State struct {
	Theme          Theme                        `json:"theme"`
	Network        NetworkSettings              `json:"network"`
	AppUpdates     UpdateSettings               `json:"appUpdates"`
	Version        int                          `json:"version"`
	Port           int                          `json:"port"`
	GatewayToken   string                       `json:"gatewayToken"`
	Providers      []Provider                   `json:"providers"`
	Clients        map[string]Client            `json:"clients"`
	RoutingPresets map[string]map[string]Client `json:"routingPresets,omitempty"`
	SyncStatus     map[string]M                 `json:"syncStatus"`
	LaunchAtLogin  bool                         `json:"launchAtLogin"`
	MenuOrder      []string                     `json:"menuOrder"`
}

var DefaultMenu = []string{"overview", "providers", "models", "clients", "statusline", "global-logs", "sessions", "scripts", "usage", "settings"}

func ID(prefix string) string {
	b := make([]byte, 16)
	if _, e := rand.Read(b); e != nil {
		panic(e)
	}
	return prefix + hex.EncodeToString(b)
}
func Now() string { return time.Now().UTC().Format(time.RFC3339Nano) }
func str(v any) string {
	if v == nil {
		return ""
	}
	if s, ok := v.(string); ok {
		return s
	}
	return fmt.Sprint(v)
}
func num(v any) float64 {
	switch v := v.(type) {
	case float64:
		return v
	case int:
		return float64(v)
	case int64:
		return float64(v)
	case json.Number:
		f, _ := v.Float64()
		return f
	}
	return 0
}
func integer(v any) int { return int(num(v)) }
func object(v any) M {
	if m, ok := v.(map[string]any); ok && m != nil {
		return m
	}
	return M{}
}
func stringsOf(v any) []string {
	out := []string{}
	switch a := v.(type) {
	case []string:
		return a
	case []any:
		for _, x := range a {
			if s, ok := x.(string); ok {
				out = append(out, s)
			}
		}
	}
	return out
}
func providerKeyValues(v any) ([]string, error) {
	var values []string
	switch keys := v.(type) {
	case []string:
		values = keys
	case []any:
		for _, key := range keys {
			value, ok := key.(string)
			if !ok {
				return nil, errors.New("API Key 列表无效")
			}
			values = append(values, value)
		}
	case nil:
	default:
		return nil, errors.New("API Key 列表无效")
	}
	clean := make([]string, 0, len(values))
	for _, value := range values {
		if value = strings.TrimSpace(value); value != "" {
			clean = append(clean, value)
		}
	}
	return clean, nil
}
func copyOf[T any](v T) T {
	b, _ := json.Marshal(v)
	var out T
	_ = json.Unmarshal(b, &out)
	return out
}
func mapOf(v any) M { b, _ := json.Marshal(v); m := M{}; _ = json.Unmarshal(b, &m); return m }
func decode(v any, out any) error {
	b, e := json.Marshal(v)
	if e != nil {
		return e
	}
	return json.Unmarshal(b, out)
}
func DefaultState() State {
	clients := map[string]Client{}
	for _, id := range RoutingClients {
		mode := "direct"
		if id == "opencode" {
			mode = "providers"
		}
		clients[id] = Client{Mode: mode, ProviderIDs: []string{}, ModelIDs: []string{}}
	}
	return State{Version: 2, Port: 17890, GatewayToken: ID(""), Providers: []Provider{}, Clients: clients, SyncStatus: map[string]M{}, MenuOrder: slices.Clone(DefaultMenu), Network: NetworkSettings{Mode: "system"}, AppUpdates: UpdateSettings{}}
}
func ValidateURL(raw string) (string, error) {
	u, e := url.Parse(strings.TrimSpace(raw))
	if e != nil || u.Hostname() == "" || !slices.Contains([]string{"http", "https"}, u.Scheme) || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", errors.New("请输入有效 HTTP/HTTPS 根地址，不允许内嵌凭据、参数或片段")
	}
	for _, end := range []string{"/responses", "/responses/compact", "/messages", "/messages/count_tokens", "/chat/completions", "/models"} {
		if strings.HasSuffix(strings.TrimRight(u.Path, "/"), end) {
			return "", errors.New("请填写站点或 /v1 根地址，不要填写完整模型接口路径")
		}
	}
	return strings.TrimRight(u.String(), "/"), nil
}
func UpstreamURL(base, endpoint string) string {
	return strings.TrimSuffix(strings.TrimRight(base, "/"), "/v1") + "/v1/" + endpoint
}
func LoopbackURL(base string, port int) bool {
	u, e := url.Parse(base)
	return e == nil && slices.Contains([]string{"localhost", "127.0.0.1", "::1"}, strings.ToLower(u.Hostname())) && u.Port() == fmt.Sprint(port)
}
func PrepareProvider(input M, prior *Provider) (Provider, error) {
	var p Provider
	if e := decode(input, &p); e != nil {
		return p, e
	}
	p.Name = strings.TrimSpace(p.Name)
	if p.Name == "" || len([]rune(p.Name)) > 60 {
		return p, errors.New("供应商名称需为 1–60 个字符")
	}
	var e error
	p.BaseURL, e = ValidateURL(p.BaseURL)
	if e != nil {
		return p, e
	}
	if _, ok := input["enabled"]; !ok {
		p.Enabled = true
	}
	valid := []string{}
	for _, s := range p.Protocols {
		if slices.Contains(Protocols, s) && !slices.Contains(valid, s) {
			valid = append(valid, s)
		}
	}
	if len(valid) == 0 {
		return p, errors.New("至少选择一种请求协议")
	}
	p.Protocols = valid
	if p.AuthMode != "x-api-key" {
		p.AuthMode = "bearer"
	}
	if !slices.Contains([]string{"newapi", "sub2api", "custom"}, p.Kind) {
		p.Kind = "custom"
	}
	if prior != nil {
		p.ID = prior.ID
		p.CreatedAt = prior.CreatedAt
		p.Secret = prior.Secret
		p.KeyCiphers = slices.Clone(prior.KeyCiphers)
		p.KeyRefs = providerKeyRefs(*prior)
	} else {
		p.ID = "p_" + ID("")[:12]
		p.CreatedAt = Now()
		// Ciphertext is never accepted from input; only saveProvider and import encrypt keys.
		p.Secret = ""
		p.KeyCiphers = nil
		p.KeyRefs = nil
	}
	seen := map[string]bool{}
	if p.Models == nil {
		p.Models = []Model{}
	}
	for i, m := range p.Models {
		p.Models[i], e = NormalizeModel(m)
		if e != nil {
			return p, e
		}
		if seen[p.Models[i].ID] {
			return p, errors.New("供应商内模型 ID 重复")
		}
		seen[p.Models[i].ID] = true
	}
	return p, nil
}

type Codec interface {
	Encrypt(string) (string, error)
	Decrypt(string) (string, error)
}
type Store struct {
	mu          sync.RWMutex
	state       State
	publicCache M
	Dir         string
	codec       Codec
	db          *sql.DB
}

func (s *Store) Snapshot() State { s.mu.RLock(); defer s.mu.RUnlock(); return copyOf(s.state) }
func (s *Store) Public() M {
	s.mu.RLock()
	cached := s.publicCache
	s.mu.RUnlock()
	if cached == nil {
		s.mu.Lock()
		if s.publicCache == nil {
			s.publicCache = publicSnapshot(s.state)
		}
		cached = s.publicCache
		s.mu.Unlock()
	}
	return clonePublicValue(cached).(M)
}

// Published state is immutable: Update persists a detached replacement. Only
// the read-only proxy path may borrow it; other consumers keep using Snapshot.
func (s *Store) routingSnapshot() State {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.state
}

// The public cache contains only decoded JSON data; callers can edit their copy.
func clonePublicValue(value any) any {
	switch v := value.(type) {
	case M:
		out := make(M, len(v))
		for k, item := range v {
			out[k] = clonePublicValue(item)
		}
		return out
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = clonePublicValue(item)
		}
		return out
	default:
		return v
	}
}

func publicSnapshot(state State) M {
	publicState := state
	publicState.RoutingPresets = nil // The renderer only needs names, not up to 16 copies of every selection.
	publicState.GatewayToken, publicState.AppUpdates.TokenCipher = "", ""
	publicState.Providers = slices.Clone(state.Providers)
	for i := range publicState.Providers {
		publicState.Providers[i].KeyRefs = providerKeyRefs(publicState.Providers[i])
		publicState.Providers[i].Secret, publicState.Providers[i].KeyCiphers = "", nil
	}
	m := mapOf(publicState)
	names := []any{}
	for _, name := range slices.Sorted(maps.Keys(state.RoutingPresets)) {
		names = append(names, name)
	}
	m["routingPresetNames"] = names
	delete(m, "gatewayToken")
	updates := object(m["appUpdates"])
	updates["hasToken"] = state.AppUpdates.TokenCipher != ""
	delete(updates, "tokenCipher")
	if object(m["network"])["mode"] == "" {
		object(m["network"])["mode"] = "system"
	}
	for i, raw := range arrayOf(m["providers"]) {
		p := object(raw)
		count := len(state.Providers[i].KeyCiphers)
		if state.Providers[i].Secret != "" {
			count++
		}
		p["hasKey"] = count > 0
		p["keyCount"] = count
		delete(p, "secret")
		delete(p, "keyCiphers")
	}
	return m
}
func (s *Store) Update(fn func(*State) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := copyOf(s.state)
	if e := fn(&next); e != nil {
		return e
	}
	if e := s.persist(next); e != nil {
		return e
	}
	s.state = next
	s.publicCache = nil
	return nil
}

// providerCiphers lists a provider's encrypted keys in priority order.
func providerCiphers(p Provider) []string {
	ciphers := make([]string, 0, 1+len(p.KeyCiphers))
	if p.Secret != "" {
		ciphers = append(ciphers, p.Secret)
	}
	return append(ciphers, p.KeyCiphers...)
}
func (s *Store) Decrypt(cipher string) (string, error) { return s.codec.Decrypt(cipher) }
func (s *Store) Secrets(p Provider) ([]string, error) {
	ciphers := providerCiphers(p)
	keys := make([]string, 0, len(ciphers))
	for _, cipher := range ciphers {
		key, err := s.codec.Decrypt(cipher)
		if err != nil {
			return nil, err
		}
		keys = append(keys, key)
	}
	return keys, nil
}

// Secret returns the primary key only, so one unreadable extra key cannot break requests.
func (s *Store) Secret(p Provider) (string, error) {
	ciphers := providerCiphers(p)
	if len(ciphers) == 0 {
		return "", errors.New("供应商未配置 API Key")
	}
	return s.codec.Decrypt(ciphers[0])
}
func (s *Store) Encrypt(key string) (string, error) {
	if key == "" || len(key) > 8192 || strings.ContainsAny(key, "\r\n") {
		return "", errors.New("Key 不能为空或含换行")
	}
	return s.codec.Encrypt(key)
}
func AtomicWrite(file string, data []byte) error {
	if e := os.MkdirAll(filepath.Dir(file), 0700); e != nil {
		return e
	}
	tmp := file + ".tmp-" + ID("")
	f, e := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if e != nil {
		return e
	}
	defer os.Remove(tmp)
	if _, e = f.Write(data); e != nil {
		f.Close()
		return e
	}
	if e = f.Sync(); e != nil {
		f.Close()
		return e
	}
	if e = f.Close(); e != nil {
		return e
	}
	return os.Rename(tmp, file)
}

// With no client IDs, shared configuration changes invalidate every client.
// Saving a single client's routing must only invalidate that client's status.
func MarkDirty(state *State, clients ...string) {
	for id, v := range state.SyncStatus {
		if len(clients) == 0 || slices.Contains(clients, id) {
			v["dirty"] = true
		}
	}
}
func ProviderByID(state State, id string) (Provider, error) {
	for _, p := range state.Providers {
		if p.ID == id {
			return p, nil
		}
	}
	return Provider{}, errors.New("供应商不存在")
}

type Route struct {
	FixedEffort string   `json:"fixedEffort,omitempty"`
	KeyID       string   `json:"keyId"`
	KeyIndex    int      `json:"-"`
	ID          string   `json:"id"`
	Label       string   `json:"label"`
	Provider    Provider `json:"provider"`
	Model       Model    `json:"model"`
}

func ClientProtocol(client string, p Provider, m Model) string {
	switch client {
	case "codex":
		return "responses"
	case "claude":
		return "messages"
	case "opencode":
		return m.OpenCodeProtocol
	case "pi":
		for _, s := range Protocols {
			if slices.Contains(p.Protocols, s) {
				return s
			}
		}
	}
	return ""
}
func Routes(state State, client, pid string) []Route {
	out := []Route{}
	c, ok := state.Clients[client]
	if !ok {
		return out
	}
	for _, p := range state.Providers {
		if !p.Enabled || pid != "" && p.ID != pid {
			continue
		}
		if client == "opencode" || c.Mode != "direct" {
			if !slices.Contains(c.ProviderIDs, p.ID) {
				continue
			}
		} else if c.ActiveProviderID != p.ID {
			continue
		}
		keys := routeKeys(p)
		for _, m := range p.Models {
			for ki, k := range keys {
				id := keyRouteID(p, m, k)
				if m.Listed && slices.Contains(p.Protocols, ClientProtocol(client, p, m)) && slices.Contains(c.ModelIDs, id) {
					out = append(out, Route{ID: id, Label: m.DisplayName + " [" + keyRouteLabel(p, k) + "]", Provider: p, Model: m, KeyID: k.ID, KeyIndex: ki})
				}
			}
		}
	}
	return out
}
func ResolveRoute(state State, client, id, protocol, pid string) (Route, error) {
	var match Route
	found := false
	for _, r := range clientModelRoutes(state, client, pid) {
		matches := r.ID == id
		if !matches && client == "claude" && strings.EqualFold(r.ID+"[1m]", id) {
			context, _, _ := ModelLimits(r.Model)
			matches = context >= 1000000
		}
		if matches {
			if found {
				return Route{}, errors.New("模型路由不唯一，请修正供应商配置")
			}
			match, found = r, true
		}
	}
	if found {
		if protocol != ClientProtocol(client, match.Provider, match.Model) {
			return Route{}, errors.New("模型未启用所需的原生请求协议")
		}
		return match, nil
	}
	return Route{}, errors.New("模型或供应商不可用，请重新选择；不会自动切换供应商")
}
