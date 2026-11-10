//go:build !windows

package updatepack

import "os"

func unsafeUpdatePathEntry(info os.FileInfo) bool { return info.Mode()&os.ModeSymlink != 0 }
