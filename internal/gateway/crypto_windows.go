//go:build windows

package gateway

import (
	"encoding/base64"
	"errors"
	"fmt"
	"runtime"
	"strings"
	"syscall"
	"unsafe"
)

type DPAPICodec struct{}
type dataBlob struct {
	size uint32
	data *byte
}

var crypt32 = syscall.NewLazyDLL("crypt32.dll")
var protect = crypt32.NewProc("CryptProtectData")
var unprotect = crypt32.NewProc("CryptUnprotectData")
var localFree = syscall.NewLazyDLL("kernel32.dll").NewProc("LocalFree")

func crypt(data []byte, encrypt bool) ([]byte, error) {
	if len(data) == 0 {
		return nil, errors.New("加密数据为空")
	}
	in := dataBlob{uint32(len(data)), &data[0]}
	var out dataBlob
	proc := unprotect
	if encrypt {
		proc = protect
	}
	r, _, e := proc.Call(uintptr(unsafe.Pointer(&in)), 0, 0, 0, 0, 1, uintptr(unsafe.Pointer(&out)))
	runtime.KeepAlive(data)
	if r == 0 {
		return nil, fmt.Errorf("Windows DPAPI 失败: %w", e)
	}
	defer localFree.Call(uintptr(unsafe.Pointer(out.data)))
	return append([]byte{}, unsafe.Slice(out.data, out.size)...), nil
}
func (DPAPICodec) Encrypt(value string) (string, error) {
	b, e := crypt([]byte(value), true)
	if e != nil {
		return "", e
	}
	return "dpapi:" + base64.StdEncoding.EncodeToString(b), nil
}
func (DPAPICodec) Decrypt(value string) (string, error) {
	if !strings.HasPrefix(value, "dpapi:") {
		return "", errors.New("未知密钥格式")
	}
	b, e := base64.StdEncoding.DecodeString(strings.TrimPrefix(value, "dpapi:"))
	if e != nil {
		return "", e
	}
	b, e = crypt(b, false)
	return string(b), e
}
