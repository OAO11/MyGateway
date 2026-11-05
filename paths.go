package main

import (
	"fmt"
	"os"
	"path/filepath"
)

// Every distribution keeps its data beside the executable unless the caller
// explicitly selects a different profile. Never fall back to a system drive.
func applicationDataRoot(executable string, getenv func(string) string) (string, bool, error) {
	testing := getenv("MY_GATEWAY_TEST_MODE") == "1"
	root := getenv("MY_GATEWAY_DATA")
	if profile := getenv("MY_GATEWAY_TEST_DATA"); profile != "" {
		root, testing = profile, true
	}
	if root == "" {
		root = filepath.Join(filepath.Dir(executable), "data")
	}
	root, err := filepath.Abs(root)
	return root, testing, err
}

func prepareLocalRuntime(dataDir string) error {
	for _, name := range []string{"logs", "profile", "temp"} {
		if err := os.MkdirAll(filepath.Join(dataDir, name), 0700); err != nil {
			return fmt.Errorf("无法写入安装目录中的 data，请选择有写入权限的安装目录: %w", err)
		}
	}
	// Scope these variables to this process and its children, including WebView2.
	for _, name := range []string{"TEMP", "TMP", "TMPDIR"} {
		if err := os.Setenv(name, filepath.Join(dataDir, "temp")); err != nil {
			return err
		}
	}
	return os.Setenv("WEBVIEW2_USER_DATA_FOLDER", filepath.Join(dataDir, "profile"))
}
