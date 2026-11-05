//go:build !windows

package gateway

import "errors"

type DPAPICodec struct{}

func (DPAPICodec) Encrypt(string) (string, error) {
	return "", errors.New("本版本密钥存储需要 Windows DPAPI")
}
func (DPAPICodec) Decrypt(string) (string, error) {
	return "", errors.New("本版本密钥存储需要 Windows DPAPI")
}
