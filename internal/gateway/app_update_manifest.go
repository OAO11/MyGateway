package gateway

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"

	"mygateway/internal/updatepack"
)

type updateIndex struct {
	Version     string                    `json:"version"`
	Notes       string                    `json:"notes"`
	PublishedAt string                    `json:"pub_date"`
	Platforms   map[string]updatePlatform `json:"platforms"`
}
type updatePlatform struct {
	URL     string             `json:"url"`
	SHA256  string             `json:"sha256"`
	Size    int64              `json:"size"`
	Format  string             `json:"format"`
	Runtime updatepack.Runtime `json:"runtime"`
}

func (u *AppUpdater) selectProgramUpdate(ctx context.Context, release appRelease, result *updateRelease) error {
	var index, pack releaseAsset
	name := updatepack.PackageName(result.Version)
	for _, asset := range release.Assets {
		switch asset.Name {
		case "latest.json":
			if index.ID != 0 {
				return errors.New("发布版本包含重复更新清单")
			}
			index = asset
		case name:
			if pack.ID != 0 {
				return errors.New("发布版本包含重复更新包")
			}
			pack = asset
		}
	}
	// Older releases can still be installed through Setup. Never silently switch
	// to a large download when a new-format release has a broken manifest.
	if index.ID == 0 && pack.ID == 0 {
		return nil
	}
	if index.ID <= 0 || index.Size <= 0 || index.Size > 128<<10 || pack.ID <= 0 || pack.Size <= 0 || pack.Size > updatepack.MaxExecutableSize {
		return errors.New("此正式版缺少有效的 latest.json 或程序更新包")
	}
	response, err := u.request(ctx, fmt.Sprintf("/repos/%s/releases/assets/%d", updateRepository, index.ID), "application/octet-stream")
	if err != nil {
		return err
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(response.Body, (128<<10)+1))
	if err != nil {
		return err
	}
	digest := sha256.Sum256(raw)
	if int64(len(raw)) != index.Size || (index.Digest != "" && index.Digest != "sha256:"+hex.EncodeToString(digest[:])) {
		return errors.New("latest.json 大小或摘要与 GitHub 发布信息不一致")
	}
	var manifest updateIndex
	if json.Unmarshal(raw, &manifest) != nil || manifest.Version != result.Version {
		return errors.New("latest.json 版本与 Release 标签不一致")
	}
	platform, exists := manifest.Platforms[updatepack.Platform]
	expectedURL := "https://github.com/" + updateRepository + "/releases/download/" + release.Tag + "/" + name
	if !exists || platform.Format != updatepack.Format || platform.URL != expectedURL || platform.Size != pack.Size || !updatepack.ValidHash(platform.SHA256) || (pack.Digest != "" && pack.Digest != "sha256:"+platform.SHA256) {
		return errors.New("latest.json 中的 Windows 更新包信息无效")
	}
	if !updatepack.ValidHash(platform.Runtime.NodeSHA256) || platform.Runtime.WebView2Version == "" {
		return errors.New("latest.json 缺少运行库兼容信息")
	}
	if platform.Runtime != updatepack.CurrentRuntime() {
		return nil
	} // Runtime changes require the complete installer.
	result.Setup = pack
	result.Kind = "program"
	result.SHA256 = platform.SHA256
	return nil
}
