//go:build !windows

package desktop

import "os/exec"

func hideProcess(*exec.Cmd) {}
