//go:build windows

package gateway

import (
	"golang.org/x/sys/windows/registry"
	"net/http"
	"net/url"
	"strings"
)

func systemProxy(req *http.Request) (*url.URL, error) {
	key, e := registry.OpenKey(registry.CURRENT_USER, `Software\Microsoft\Windows\CurrentVersion\Internet Settings`, registry.QUERY_VALUE)
	if e != nil {
		return nil, nil
	}
	defer key.Close()
	enabled, _, _ := key.GetIntegerValue("ProxyEnable")
	if enabled == 0 {
		return nil, nil
	}
	bypass, _, _ := key.GetStringValue("ProxyOverride")
	if proxyBypass(req.URL.Hostname(), bypass, ";") {
		return nil, nil
	}
	servers, _, _ := key.GetStringValue("ProxyServer")
	target := strings.TrimSpace(servers)
	if strings.Contains(target, "=") {
		target = ""
		fallback := ""
		for _, entry := range strings.Split(servers, ";") {
			protocol, address, ok := strings.Cut(strings.TrimSpace(entry), "=")
			if !ok {
				continue
			}
			if strings.EqualFold(protocol, req.URL.Scheme) {
				target = address
				break
			}
			if strings.EqualFold(protocol, "socks") {
				fallback = "socks5://" + address
			}
		}
		if target == "" {
			target = fallback
		}
	}
	if target == "" {
		return nil, nil
	}
	if !strings.Contains(target, "://") {
		target = "http://" + target
	}
	u, e := url.Parse(target)
	if e != nil || u.Hostname() == "" {
		return nil, nil
	}
	return u, nil
}
