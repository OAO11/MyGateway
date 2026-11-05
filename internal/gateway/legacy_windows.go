//go:build windows

package gateway

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"encoding/base64"
	"encoding/json"
	"errors"
	"path/filepath"
)

type legacyCodec struct{ key []byte }

func openLegacyCodec(root, profile string) (Codec, error) {
	for _, file := range []string{filepath.Join(root, "browser", "Local State"), filepath.Join(profile, "Local State"), filepath.Join(root, "Local State"), filepath.Join(filepath.Dir(profile), "browser", "Local State")} {
		b, e := readLegacyFile(file, 4<<20)
		if e != nil {
			continue
		}
		if len(b) > 4<<20 {
			return nil, errors.New("旧版 Local State 过大")
		}
		m := M{}
		if json.Unmarshal(b, &m) != nil {
			return nil, errors.New("旧版 Local State 损坏")
		}
		blob, e := base64.StdEncoding.DecodeString(str(object(m["os_crypt"])["encrypted_key"]))
		if e != nil || !bytes.HasPrefix(blob, []byte("DPAPI")) {
			return nil, errors.New("旧版密钥格式不支持")
		}
		key, e := crypt(blob[5:], false)
		if e != nil || len(key) != 32 {
			return nil, errors.New("无法解密旧版数据，请使用原 Windows 用户和电脑")
		}
		return &legacyCodec{key: key}, nil
	}
	return nil, errors.New("未找到旧版 Local State，请选择完整 data 目录")
}
func (c *legacyCodec) Encrypt(s string) (string, error) { return "", errors.New("旧版加密只读") }
func (c *legacyCodec) Decrypt(value string) (string, error) {
	b, e := base64.StdEncoding.DecodeString(value)
	if e != nil {
		return "", e
	}
	if len(b) > 3 && string(b[:3]) == "v10" {
		if len(b) < 3+12+16 {
			return "", errors.New("旧版密文截断")
		}
		block, e := aes.NewCipher(c.key)
		if e != nil {
			return "", e
		}
		gcm, e := cipher.NewGCM(block)
		if e != nil {
			return "", e
		}
		plain, e := gcm.Open(nil, b[3:15], b[15:], nil)
		return string(plain), e
	}
	plain, e := crypt(b, false)
	return string(plain), e
}
