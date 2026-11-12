//go:build windows

package gateway

import (
	"errors"
	"os"
	"path/filepath"
	"syscall"
)

// Windows directory junctions are reparse points, even when Lstat does not
// classify them as symbolic links. Inspect every ancestor before pruning.
func safeBackupRetentionPath(path string, allowMissing bool) (string, error) {
	path, err := safeLocalPath(path, allowMissing)
	if err != nil {
		return "", err
	}
	for current := path; ; current = filepath.Dir(current) {
		info, err := os.Lstat(current)
		if err != nil {
			if !allowMissing || !os.IsNotExist(err) {
				return "", err
			}
		} else if attributes, ok := info.Sys().(*syscall.Win32FileAttributeData); !ok || attributes.FileAttributes&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
			return "", errors.New("备份路径包含重解析点，已停止自动清理")
		}
		if filepath.Dir(current) == current {
			break
		}
	}
	return path, nil
}
