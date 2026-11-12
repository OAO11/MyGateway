//go:build !windows

package gateway

func safeBackupRetentionPath(path string, allowMissing bool) (string, error) {
	return safeLocalPath(path, allowMissing)
}
