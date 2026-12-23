//go:build linux || darwin

// Package disk tells how much room is left on a disk.
package disk

import "syscall"

// Free is how many bytes the program's user can still write in the file system that dir is on.
func Free(dir string) (int64, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(dir, &st); err != nil {
		return 0, err
	}
	return int64(st.Bavail) * int64(st.Bsize), nil
}
