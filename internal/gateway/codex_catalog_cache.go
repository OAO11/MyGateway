package gateway

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// Codex checks its disk cache on model/list even in an already running process.
// Invalidate only catalogs issued by this gateway, identified by our HTTP ETag.
// Do not touch another provider's catalog, auth.json, sessions or CLI state.
func (s *ConfigSync) invalidateCodexCatalogCache() error {
	dir := filepath.Dir(s.Paths["codex"])
	paths, err := filepath.Glob(filepath.Join(dir, "models_cache*.json"))
	if err != nil {
		return err
	}
	for _, path := range paths {
		info, err := os.Lstat(path)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			continue
		}
		// Cache metadata must remain bounded, and the path must pass the same local
		// path checks as client config writes before any mutation.
		if info.Size() > 16<<20 {
			continue
		}
		if _, err = safeLocalPath(path, false); err != nil {
			return err
		}
		data, err := os.ReadFile(path)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return err
		}
		var cache struct {
			ETag string `json:"etag"`
		}
		if json.Unmarshal(data, &cache) != nil || !strings.HasPrefix(strings.Trim(cache.ETag, "\""), "my-gateway-") {
			continue
		}
		if err = os.Remove(path); err != nil && !os.IsNotExist(err) {
			return fmt.Errorf("Codex 模型缓存刷新失败：%w", err)
		}
	}
	return nil
}
