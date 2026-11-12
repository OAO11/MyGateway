//go:build !windows

package gateway

import (
	"errors"
	"os"
)

func lockMutableFile(path string) (*os.File, error) {
	return nil, errors.New("当前会话删除事务仅支持 Windows 文件锁")
}
func deleteLockedFile(file *os.File) error {
	return errors.New("当前会话删除事务仅支持 Windows")
}

func openDeletableSessionFile(path string) (*os.File, error) {
	return lockMutableFile(path)
}
