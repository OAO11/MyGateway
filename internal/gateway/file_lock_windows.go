//go:build windows

package gateway

import (
	"errors"
	"golang.org/x/sys/windows"
	"os"
	"strings"
)

func lockMutableFile(path string) (*os.File, error) {
	return openSessionFile(path, windows.GENERIC_READ|windows.GENERIC_WRITE|windows.DELETE, windows.FILE_SHARE_READ)
}

// Deleting an owned transcript requires read/delete access, not exclusive write
// access. Respect the existing handle's delete sharing, as normal file deletion does.
func openDeletableSessionFile(path string) (*os.File, error) {
	return openSessionFile(path, windows.GENERIC_READ|windows.DELETE, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE)
}
func openSessionFile(path string, access, sharing uint32) (*os.File, error) {
	p, e := windows.UTF16PtrFromString(path)
	if e != nil {
		return nil, e
	}
	h, e := windows.CreateFile(p, access, sharing, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if e != nil {
		return nil, e
	}
	f := os.NewFile(uintptr(h), path)
	var info windows.ByHandleFileInformation
	if e = windows.GetFileInformationByHandle(h, &info); e != nil {
		f.Close()
		return nil, e
	}
	if info.NumberOfLinks != 1 || info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		f.Close()
		return nil, errors.New("文件具有多个硬链接或重解析路径，未执行修改")
	}
	buf := make([]uint16, 32768)
	n, e := windows.GetFinalPathNameByHandle(h, &buf[0], uint32(len(buf)), 0)
	if e != nil || n >= uint32(len(buf)) {
		f.Close()
		return nil, errors.New("无法验证实际会话文件路径")
	}
	final := strings.TrimPrefix(windows.UTF16ToString(buf[:n]), `\\?\`)
	if !samePath(final, path) {
		f.Close()
		return nil, errors.New("文件实际路径与确认路径不同")
	}
	return f, nil
}
func deleteLockedFile(file *os.File) error {
	flag := byte(1)
	return windows.SetFileInformationByHandle(windows.Handle(file.Fd()), windows.FileDispositionInfo, &flag, 1)
}
