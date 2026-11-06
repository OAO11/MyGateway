package gateway

import (
	"errors"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"strconv"
	"strings"
	"time"
)

type NetworkSettings struct {
	Mode     string `json:"mode"`
	ProxyURL string `json:"proxyUrl"`
}

func normalizeNetwork(value NetworkSettings) (NetworkSettings, error) {
	if value.Mode == "" {
		value.Mode = "system"
	}
	if value.Mode != "system" && value.Mode != "manual" && value.Mode != "direct" {
		return value, errors.New("请选择跟随系统、手动代理或直连")
	}
	value.ProxyURL = strings.TrimSpace(value.ProxyURL)
	if value.ProxyURL == "" && value.Mode != "manual" {
		return value, nil
	}
	if !strings.Contains(value.ProxyURL, "://") {
		value.ProxyURL = "http://" + value.ProxyURL
	}
	u, e := url.Parse(value.ProxyURL)
	if e != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return value, errors.New("代理地址格式不正确，例如 http://127.0.0.1:7897；不支持内嵌账号密码")
	}
	switch u.Scheme {
	case "http", "https", "socks5", "socks5h":
	default:
		return value, errors.New("代理支持 HTTP、HTTPS 或 SOCKS5 地址")
	}
	if u.Port() != "" {
		port, e := strconv.Atoi(u.Port())
		if e != nil || port < 1 || port > 65535 {
			return value, errors.New("代理端口需为 1–65535")
		}
	} else if strings.HasPrefix(u.Scheme, "socks") {
		return value, errors.New("SOCKS5 代理地址需包含端口")
	}
	u.Path = ""
	value.ProxyURL = u.String()
	return value, nil
}

// A single resolver is shared by discovery, forwarding, scripts and updates.
// Read the small settings value per request so changes take effect immediately.
type Network struct {
	transport *http.Transport
	settings  func() NetworkSettings
	system    func(*http.Request) (*url.URL, error)
}

func NewNetwork(store *Store) *Network {
	n := &Network{settings: func() NetworkSettings { store.mu.RLock(); defer store.mu.RUnlock(); return store.state.Network }, system: systemProxy}
	n.transport = &http.Transport{Proxy: n.proxy, DialContext: (&net.Dialer{Timeout: 20 * time.Second, KeepAlive: 30 * time.Second}).DialContext, ResponseHeaderTimeout: 5 * time.Minute, TLSHandshakeTimeout: 20 * time.Second, IdleConnTimeout: 90 * time.Second, MaxIdleConns: 100, DisableCompression: true}
	return n
}
func (n *Network) proxy(req *http.Request) (*url.URL, error) {
	host := strings.ToLower(req.URL.Hostname())
	ip := net.ParseIP(host)
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || (ip != nil && ip.IsLoopback()) {
		return nil, nil
	}
	cfg := n.settings()
	switch cfg.Mode {
	case "direct":
		return nil, nil
	case "manual":
		return url.Parse(cfg.ProxyURL)
	default:
		if proxy, e := http.ProxyFromEnvironment(req); e != nil || proxy != nil {
			return proxy, e
		}
		if proxyBypass(host, os.Getenv("NO_PROXY"), ",") || proxyBypass(host, os.Getenv("no_proxy"), ",") {
			return nil, nil
		}
		return n.system(req)
	}
}
func proxyBypass(host, rules, separator string) bool {
	for _, rule := range strings.Split(strings.ToLower(rules), separator) {
		rule = strings.TrimSpace(rule)
		if rule == "" {
			continue
		}
		if rule == "*" || rule == host || (rule == "<local>" && !strings.Contains(host, ".")) {
			return true
		}
		if _, subnet, e := net.ParseCIDR(rule); e == nil && subnet.Contains(net.ParseIP(host)) {
			return true
		}
		if strings.HasPrefix(rule, ".") && (host == rule[1:] || strings.HasSuffix(host, rule)) {
			return true
		}
		if match, _ := path.Match(rule, host); match {
			return true
		}
	}
	return false
}
func (n *Network) Client(timeout time.Duration) *http.Client {
	return &http.Client{Transport: n.transport, Timeout: timeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}
func (n *Network) CloseIdleConnections() { n.transport.CloseIdleConnections() }
