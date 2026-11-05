package gateway

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// New writes use an application-owned random key, never Windows DPAPI.
// DPAPI is read-only compatibility for existing profiles and encrypted backups.
type DataCodec struct {
	aead   cipher.AEAD
	legacy Codec
}

const dataCipherPrefix = "aesgcm:v1:"

func OpenDataCodec(dir string) (*DataCodec, error) {
	if e := os.MkdirAll(dir, 0700); e != nil {
		return nil, e
	}
	keyPath := filepath.Join(dir, "encryption.key")
	if _, e := safeLocalPath(keyPath, true); e != nil {
		return nil, e
	}
	key, e := os.ReadFile(keyPath)
	if os.IsNotExist(e) {
		if info, err := os.Stat(filepath.Join(dir, "gateway.sqlite")); err == nil && info.Size() > 0 {
			return nil, errors.New("缺少 encryption.key，无法解密已有数据库；请恢复原密钥文件")
		}
		key = make([]byte, 32)
		if _, e = rand.Read(key); e != nil {
			return nil, e
		}
		f, err := os.OpenFile(keyPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if os.IsExist(err) {
			key, e = os.ReadFile(keyPath)
		} else if err != nil {
			return nil, err
		} else {
			_, e = f.Write(key)
			if e == nil {
				e = f.Sync()
			}
			closeErr := f.Close()
			if e == nil {
				e = closeErr
			}
		}
	}
	if e != nil {
		return nil, fmt.Errorf("读取应用加密密钥失败: %w", e)
	}
	if len(key) != 32 {
		return nil, errors.New("应用加密密钥损坏，原文件已保留")
	}
	block, e := aes.NewCipher(key)
	if e != nil {
		return nil, e
	}
	aead, e := cipher.NewGCM(block)
	if e != nil {
		return nil, e
	}
	return &DataCodec{aead: aead, legacy: DPAPICodec{}}, nil
}
func (c *DataCodec) Encrypt(plain string) (string, error) {
	nonce := make([]byte, c.aead.NonceSize())
	if _, e := rand.Read(nonce); e != nil {
		return "", e
	}
	sealed := c.aead.Seal(nonce, nonce, []byte(plain), []byte(dataCipherPrefix))
	return dataCipherPrefix + base64.StdEncoding.EncodeToString(sealed), nil
}
func (c *DataCodec) Decrypt(value string) (string, error) {
	if strings.HasPrefix(value, "dpapi:") {
		return c.legacy.Decrypt(value)
	}
	if !strings.HasPrefix(value, dataCipherPrefix) {
		return "", errors.New("不支持的加密数据格式")
	}
	data, e := base64.StdEncoding.DecodeString(strings.TrimPrefix(value, dataCipherPrefix))
	if e != nil || len(data) < c.aead.NonceSize()+c.aead.Overhead() {
		return "", errors.New("加密数据损坏")
	}
	plain, e := c.aead.Open(nil, data[:c.aead.NonceSize()], data[c.aead.NonceSize():], []byte(dataCipherPrefix))
	if e != nil {
		return "", errors.New("无法解密数据，请检查 encryption.key 是否与数据库配套")
	}
	return string(plain), nil
}

func reencrypt(codec Codec, value string) (string, error) {
	if value == "" {
		return "", nil
	}
	plain, e := codec.Decrypt(value)
	if e != nil {
		return "", e
	}
	return codec.Encrypt(plain)
}

func readJSONFile(path string, maximum int64) ([]byte, error) {
	f, e := os.Open(path)
	if os.IsNotExist(e) {
		return nil, nil
	}
	if e != nil {
		return nil, e
	}
	defer f.Close()
	b, e := io.ReadAll(io.LimitReader(f, maximum+1))
	if e != nil {
		return nil, e
	}
	if int64(len(b)) > maximum {
		return nil, errors.New("配置文件超过允许大小")
	}
	return b, nil
}
