//go:build !windows

package desktop

import "errors"

func launchUpdateProcess(string, string) error {
	return errors.New("仅 Windows Setup 支持自动更新")
}
