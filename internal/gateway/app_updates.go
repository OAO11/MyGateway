package gateway

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const updateRepository = "OAO11/MyGateway"
const maxSetupSize int64 = 2 << 30

var stableVersionPattern = regexp.MustCompile(`^v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`)

func versionParts(value string) ([3]uint64, error) {
	var parts [3]uint64
	match := stableVersionPattern.FindStringSubmatch(value)
	if match == nil {
		return parts, errors.New("版本号格式不正确")
	}
	for i := range parts {
		v, e := strconv.ParseUint(match[i+1], 10, 64)
		if e != nil {
			return parts, e
		}
		parts[i] = v
	}
	return parts, nil
}
func newerVersion(latest, current string) bool {
	a, e := versionParts(latest)
	if e != nil {
		return false
	}
	b, e := versionParts(current)
	if e != nil {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return a[i] > b[i]
		}
	}
	return false
}

type releaseAsset struct {
	ID     int64  `json:"id"`
	Name   string `json:"name"`
	Size   int64  `json:"size"`
	Digest string `json:"digest"`
}
type appRelease struct {
	Tag         string         `json:"tag_name"`
	Draft       bool           `json:"draft"`
	Prerelease  bool           `json:"prerelease"`
	PublishedAt string         `json:"published_at"`
	Assets      []releaseAsset `json:"assets"`
}
type updateRelease struct {
	Version, PublishedAt string
	Setup, Checksums     releaseAsset
}
type AppUpdateStatus struct {
	CurrentVersion string `json:"currentVersion"`
	LatestVersion  string `json:"latestVersion"`
	Status         string `json:"status"`
	Available      bool   `json:"available"`
	ShowNotice     bool   `json:"showNotice"`
	Supported      bool   `json:"supported"`
	CheckedAt      string `json:"checkedAt"`
	PublishedAt    string `json:"publishedAt"`
	Error          string `json:"error"`
	Downloaded     int64  `json:"downloaded"`
	Total          int64  `json:"total"`
	Progress       int    `json:"progress"`
}

type AppUpdater struct {
	mu           sync.Mutex
	tasks        sync.WaitGroup
	ctx          context.Context
	store        *Store
	http         *http.Client
	apiBase      string
	launch       func(string) error
	changed      func()
	status       AppUpdateStatus
	release      *updateRelease
	busy, closed bool
	checkAgain   bool
}

func NewAppUpdater(ctx context.Context, store *Store, network *Network, version string, supported bool, launch func(string) error, changed func()) *AppUpdater {
	client := network.Client(0)
	client.CheckRedirect = updateRedirect
	updater := &AppUpdater{ctx: ctx, store: store, http: client, apiBase: "https://api.github.com", launch: launch, changed: changed, status: AppUpdateStatus{CurrentVersion: version, Status: "idle", Supported: supported}}
	// Keep a failed post-exit installation visible on the next launch.
	raw, err := os.ReadFile(filepath.Join(store.Dir, "temp", "updates", "update-result.json"))
	var result struct{ Status, Error string }
	if err == nil && json.Unmarshal(raw, &result) == nil && result.Status == "error" {
		updater.status.Status = "error"
		updater.status.Error = "上次自动安装未完成，现有数据已保留；可重新检查更新。详情：" + result.Error
	}
	return updater
}
func updateRedirect(req *http.Request, via []*http.Request) error {
	if len(via) >= 5 {
		return errors.New("更新下载重定向次数过多")
	}
	switch req.URL.Hostname() {
	case "api.github.com", "github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com", "github-releases.githubusercontent.com":
	default:
		return errors.New("更新下载重定向到非 GitHub 地址")
	}
	if req.URL.Scheme != "https" || req.URL.User != nil {
		return errors.New("更新下载需要 HTTPS")
	}
	if len(via) > 0 && !strings.EqualFold(req.URL.Host, via[0].URL.Host) {
		req.Header.Del("Authorization")
	}
	return nil
}
func (u *AppUpdater) emit() {
	if u.changed != nil {
		u.changed()
	}
}
func (u *AppUpdater) Snapshot() AppUpdateStatus {
	u.mu.Lock()
	status := u.status
	u.mu.Unlock()
	prefs := u.preferences()
	status.ShowNotice = status.Supported && status.Available && status.LatestVersion != prefs.DismissedVersion
	return status
}
func (u *AppUpdater) preferences() UpdateSettings {
	u.store.mu.RLock()
	defer u.store.mu.RUnlock()
	return u.store.state.AppUpdates
}
func (u *AppUpdater) Start() {
	u.mu.Lock()
	if u.closed {
		u.mu.Unlock()
		return
	}
	u.tasks.Add(1)
	u.mu.Unlock()
	go func() {
		defer u.tasks.Done()
		timer := time.NewTimer(5 * time.Second)
		defer timer.Stop()
		select {
		case <-u.ctx.Done():
			return
		case <-timer.C:
		}
		if u.Snapshot().Error == "" {
			u.Check()
		}
		ticker := time.NewTicker(6 * time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-u.ctx.Done():
				return
			case <-ticker.C:
				u.Check()
			}
		}
	}()
}
func (u *AppUpdater) Wait() { u.mu.Lock(); u.closed = true; u.mu.Unlock(); u.tasks.Wait() }
func (u *AppUpdater) Check() bool {
	u.mu.Lock()
	if u.closed || u.busy || u.ctx.Err() != nil {
		u.mu.Unlock()
		return false
	}
	u.busy = true
	u.status.Status = "checking"
	u.status.Error = ""
	u.tasks.Add(1)
	u.mu.Unlock()
	u.emit()
	go func() { defer u.tasks.Done(); u.check() }()
	return true
}
func (u *AppUpdater) check() {
	for {
		ctx, cancel := context.WithTimeout(u.ctx, 30*time.Second)
		release, e := u.latest(ctx)
		cancel()
		u.mu.Lock()
		// A saved credential supersedes the in-flight response. Keep the same
		// worker and busy state until one check completes with the current settings.
		retry := u.checkAgain && !u.closed && u.ctx.Err() == nil
		u.checkAgain = false
		if retry {
			u.mu.Unlock()
			continue
		}
		u.busy = false
		u.status.CheckedAt = Now()
		if e != nil {
			u.release = nil
			u.status.LatestVersion = ""
			u.status.PublishedAt = ""
			u.status.Available = false
			u.status.Status = "error"
			u.status.Error = u.safeError(e)
		} else {
			u.release = release
			u.status.LatestVersion = release.Version
			u.status.PublishedAt = release.PublishedAt
			u.status.Available = newerVersion(release.Version, u.status.CurrentVersion)
			u.status.Status = "current"
			if u.status.Available {
				u.status.Status = "available"
			}
			u.status.Error = ""
			u.status.Progress = 0
			u.status.Downloaded = 0
			u.status.Total = 0
		}
		u.mu.Unlock()
		u.emit()
		return
	}
}
func (u *AppUpdater) safeError(e error) string {
	token, _ := u.store.codec.Decrypt(u.preferences().TokenCipher)
	return SanitizeError(e.Error(), token)
}
func (u *AppUpdater) request(ctx context.Context, endpoint, accept string) (*http.Response, error) {
	req, e := http.NewRequestWithContext(ctx, "GET", u.apiBase+endpoint, nil)
	if e != nil {
		return nil, e
	}
	req.Header.Set("User-Agent", "MyGateway-Updater")
	req.Header.Set("Accept", accept)
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	prefs := u.preferences()
	if prefs.TokenCipher != "" {
		token, e := u.store.codec.Decrypt(prefs.TokenCipher)
		if e != nil {
			return nil, errors.New("无法解密 GitHub 更新凭据，请在设置中重新保存")
		}
		req.Header.Set("Authorization", "Bearer "+token)
	}
	response, e := u.http.Do(req)
	if e != nil {
		token := strings.TrimPrefix(req.Header.Get("Authorization"), "Bearer ")
		return nil, fmt.Errorf("连接 GitHub 失败，请检查代理或网络：%s", SanitizeError(e.Error(), token))
	}
	if response.StatusCode != http.StatusOK {
		response.Body.Close()
		switch response.StatusCode {
		case 401:
			return nil, errors.New("GitHub 更新凭据无效或已过期，请在设置中重新填写")
		case 403:
			return nil, errors.New("GitHub 拒绝访问或请求频率受限，请检查更新凭据的 Contents 读取权限后重试")
		case 404:
			if prefs.TokenCipher == "" {
				return nil, errors.New("尚未保存 GitHub 更新凭据，请在设置中填写 Token 并点击“保存凭据”")
			}
			return nil, errors.New("GitHub 未找到可读取的正式发布版本，请确认已保存的 Token 有 OAO11/MyGateway 仓库的 Contents 读取权限，并且仓库已发布正式版 Setup")
		default:
			return nil, fmt.Errorf("GitHub 更新服务返回 HTTP %d", response.StatusCode)
		}
	}
	return response, nil
}
func (u *AppUpdater) latest(ctx context.Context) (*updateRelease, error) {
	response, e := u.request(ctx, "/repos/"+updateRepository+"/releases/latest", "application/vnd.github+json")
	if e != nil {
		return nil, e
	}
	defer response.Body.Close()
	raw, e := io.ReadAll(io.LimitReader(response.Body, (2<<20)+1))
	if e != nil || len(raw) > 2<<20 {
		return nil, errors.New("GitHub 发布信息读取失败或过大")
	}
	var release appRelease
	if json.Unmarshal(raw, &release) != nil || release.Draft || release.Prerelease {
		return nil, errors.New("GitHub 未返回可用的正式发布版本")
	}
	if _, e = versionParts(release.Tag); e != nil {
		return nil, errors.New("GitHub 正式版版本号格式不正确")
	}
	result := &updateRelease{Version: strings.TrimPrefix(release.Tag, "v"), PublishedAt: release.PublishedAt}
	expected := "My-Gateway-Setup-" + result.Version + "-win-x64.exe"
	for _, asset := range release.Assets {
		if asset.Name == expected {
			if result.Setup.ID != 0 {
				return nil, errors.New("发布版本包含重复安装包")
			}
			result.Setup = asset
		}
		if asset.Name == "SHA256SUMS.txt" {
			if result.Checksums.ID != 0 {
				return nil, errors.New("发布版本包含重复校验文件")
			}
			result.Checksums = asset
		}
	}
	if result.Setup.ID <= 0 || result.Setup.Size <= 0 || result.Setup.Size > maxSetupSize || result.Checksums.ID <= 0 || result.Checksums.Size <= 0 || result.Checksums.Size > 128<<10 {
		return nil, errors.New("此正式版缺少匹配的 Windows x64 Setup 或 SHA256 校验文件")
	}
	return result, nil
}
func (u *AppUpdater) SaveSettings(input M) error {
	u.mu.Lock()
	if u.closed || u.ctx.Err() != nil {
		u.mu.Unlock()
		return errors.New("应用正在退出")
	}
	if u.busy && u.status.Status != "checking" {
		u.mu.Unlock()
		return errors.New("正在下载或安装更新，请完成后再修改凭据")
	}
	token := strings.TrimSpace(str(input["token"]))
	clearToken := input["clearToken"] == true
	if len(token) > 8192 || strings.ContainsAny(token, "\r\n\x00") {
		u.mu.Unlock()
		return errors.New("GitHub Token 格式不正确")
	}
	if token == "" && !clearToken {
		saved := u.preferences().TokenCipher != ""
		u.mu.Unlock()
		if !saved {
			return errors.New("请先填写 GitHub Token，再点击保存凭据")
		}
		return nil
	}
	cipher := ""
	var e error
	if !clearToken {
		cipher, e = u.store.codec.Encrypt(token)
	}
	if e == nil {
		e = u.store.Update(func(s *State) error {
			s.AppUpdates.TokenCipher = cipher
			return nil
		})
	}
	if e == nil {
		u.release = nil
		// Never present an old credential's release or error after a successful save.
		u.status = AppUpdateStatus{CurrentVersion: u.status.CurrentVersion, Supported: u.status.Supported, Status: "idle"}
		if u.busy {
			u.checkAgain = true
			u.status.Status = "checking"
		}
	}
	startCheck := e == nil && !u.busy
	u.mu.Unlock()
	if e == nil {
		u.emit()
		if startCheck {
			u.Check()
		}
	}
	return e
}
func (u *AppUpdater) Dismiss() error {
	u.mu.Lock()
	version := u.status.LatestVersion
	busy := u.status.Status == "downloading" || u.status.Status == "verifying" || u.status.Status == "installing"
	u.mu.Unlock()
	if busy {
		return errors.New("更新已开始，请等待下载和安装")
	}
	if version == "" {
		return nil
	}
	e := u.store.Update(func(s *State) error { s.AppUpdates.DismissedVersion = version; return nil })
	if e == nil {
		u.emit()
	}
	return e
}
func (u *AppUpdater) Install() error {
	u.mu.Lock()
	if u.closed || u.ctx.Err() != nil {
		u.mu.Unlock()
		return errors.New("应用正在退出")
	}
	if u.busy {
		u.mu.Unlock()
		return errors.New("请等待当前更新检查或下载完成")
	}
	if !u.status.Supported || u.launch == nil {
		u.mu.Unlock()
		return errors.New("请先使用 Setup 安装版运行程序，再使用自动更新")
	}
	if u.release == nil || !u.status.Available {
		u.mu.Unlock()
		return errors.New("请先获取可用的新版本")
	}
	release := *u.release
	u.busy = true
	u.status.Status = "downloading"
	u.status.Downloaded = 0
	u.status.Total = release.Setup.Size
	u.status.Progress = 0
	u.status.Error = ""
	u.tasks.Add(1)
	u.mu.Unlock()
	u.emit()
	go func() {
		defer u.tasks.Done()
		installer, e := u.download(release)
		if e == nil {
			u.mu.Lock()
			u.status.Status = "installing"
			u.mu.Unlock()
			u.emit()
			if e = u.ctx.Err(); e == nil {
				e = u.launch(installer)
			}
		}
		u.mu.Lock()
		u.busy = e == nil // A successful handoff stays locked until the application exits.
		if e != nil {
			u.status.Status = "error"
			u.status.Error = u.safeError(e)
		}
		u.mu.Unlock()
		u.emit()
	}()
	return nil
}
func checksumFor(raw []byte, name string) (string, error) {
	checksum := ""
	for _, line := range strings.Split(string(raw), "\n") {
		fields := strings.Fields(line)
		if len(fields) != 2 || strings.TrimPrefix(fields[1], "*") != name {
			continue
		}
		digest, e := hex.DecodeString(fields[0])
		if e != nil || len(digest) != sha256.Size || checksum != "" {
			return "", errors.New("安装包 SHA256 校验文件格式无效")
		}
		checksum = strings.ToLower(fields[0])
	}
	if checksum == "" {
		return "", errors.New("校验文件中没有当前安装包的 SHA256")
	}
	return checksum, nil
}
func (u *AppUpdater) download(release updateRelease) (string, error) {
	ctx, cancel := context.WithTimeout(u.ctx, 30*time.Minute)
	defer cancel()
	sums, e := u.request(ctx, fmt.Sprintf("/repos/%s/releases/assets/%d", updateRepository, release.Checksums.ID), "application/octet-stream")
	if e != nil {
		return "", e
	}
	raw, e := io.ReadAll(io.LimitReader(sums.Body, (128<<10)+1))
	sums.Body.Close()
	if e != nil || len(raw) > 128<<10 {
		return "", errors.New("安装包校验文件读取失败")
	}
	expected, e := checksumFor(raw, release.Setup.Name)
	if e != nil {
		return "", e
	}
	if release.Setup.Digest != "" && release.Setup.Digest != "sha256:"+expected {
		return "", errors.New("GitHub 安装包摘要与校验文件不一致")
	}
	root := filepath.Join(u.store.Dir, "temp", "updates")
	if _, e = safeLocalPath(root, true); e != nil {
		return "", e
	}
	if e = os.MkdirAll(root, 0700); e != nil {
		return "", e
	}
	dir, e := os.MkdirTemp(root, "update-")
	if e != nil {
		return "", e
	}
	complete := false
	defer func() {
		if !complete {
			_ = os.RemoveAll(dir)
		}
	}() // dir is a newly-created child of our validated update staging directory.
	response, e := u.request(ctx, fmt.Sprintf("/repos/%s/releases/assets/%d", updateRepository, release.Setup.ID), "application/octet-stream")
	if e != nil {
		return "", e
	}
	defer response.Body.Close()
	if response.ContentLength > 0 && response.ContentLength != release.Setup.Size {
		return "", errors.New("安装包大小与发布信息不一致，请重新检查更新")
	}
	partial := filepath.Join(dir, release.Setup.Name+".partial")
	file, e := os.OpenFile(partial, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if e != nil {
		return "", e
	}
	hash := sha256.New()
	buffer := make([]byte, 128<<10)
	var count int64
	lastProgress := time.Time{}
	reader := io.LimitReader(response.Body, release.Setup.Size+1)
	for {
		read, readErr := reader.Read(buffer)
		if read > 0 {
			if _, e = file.Write(buffer[:read]); e != nil {
				break
			}
			hash.Write(buffer[:read])
			count += int64(read)
			if time.Since(lastProgress) >= 250*time.Millisecond {
				u.mu.Lock()
				u.status.Downloaded = count
				u.status.Progress = int(min(count*100/release.Setup.Size, 100))
				u.mu.Unlock()
				u.emit()
				lastProgress = time.Now()
			}
		}
		if readErr != nil {
			if readErr != io.EOF {
				e = readErr
			}
			break
		}
	}
	if e == nil {
		e = file.Sync()
	}
	e = errors.Join(e, file.Close())
	if e != nil {
		return "", e
	}
	if count != release.Setup.Size {
		return "", errors.New("安装包下载不完整，请重试")
	}
	u.mu.Lock()
	u.status.Status = "verifying"
	u.status.Downloaded = count
	u.status.Progress = 100
	u.mu.Unlock()
	u.emit()
	if hex.EncodeToString(hash.Sum(nil)) != expected {
		return "", errors.New("安装包 SHA256 校验失败，已停止更新并删除下载文件")
	}
	if e = ctx.Err(); e != nil {
		return "", e
	}
	installer := filepath.Join(dir, release.Setup.Name)
	if e = os.Rename(partial, installer); e != nil {
		return "", e
	}
	complete = true
	return installer, nil
}

// Keep all installer switches separate from shell interpretation. NSIS requires
// /D to be the final, unquoted remainder of its command line (including spaces).
func installerCommandLine(installer, dir string) (string, error) {
	if !filepath.IsAbs(installer) || !filepath.IsAbs(dir) || strings.ContainsAny(installer+dir, "\"\r\n\x00") {
		return "", errors.New("更新安装路径无效")
	}
	return `"` + installer + `" /S /D=` + dir, nil
}
func trustedUpdateURL(raw string) bool {
	u, e := url.Parse(raw)
	return e == nil && u.Scheme == "https" && u.User == nil && u.Hostname() == "api.github.com"
}
