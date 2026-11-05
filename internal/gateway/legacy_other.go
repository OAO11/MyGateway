//go:build !windows

package gateway

import "errors"

func openLegacyCodec(root, profile string) (Codec, error) {
	return nil, errors.New("旧版数据导入仅支持 Windows")
}
