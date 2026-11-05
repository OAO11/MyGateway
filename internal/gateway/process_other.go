//go:build !windows

package gateway

import (
	"context"
	"os/exec"
)

func hideCommand(cmd *exec.Cmd) {}
func executableCommand(ctx context.Context, path string, args ...string) *exec.Cmd {
	return exec.CommandContext(ctx, path, args...)
}
func registryPaths() string { return "" }
