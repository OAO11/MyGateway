//go:build !windows

package updatepack

import (
	"os"

	"golang.org/x/sys/unix"
)

func cacheFileLock(path string, exclusive, create bool) (*os.File, error) {
	if err := SafePath(path); err != nil {
		return nil, err
	}
	flags := os.O_RDWR
	if create {
		flags |= os.O_CREATE
	}
	file, err := os.OpenFile(path, flags, 0600)
	if err != nil {
		return nil, err
	}
	mode := unix.LOCK_SH
	if exclusive {
		mode = unix.LOCK_EX
	}
	if err = unix.Flock(int(file.Fd()), mode|unix.LOCK_NB); err != nil {
		file.Close()
		return nil, err
	}
	return file, nil
}
