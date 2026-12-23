//go:build !linux && !darwin

package disk

import "errors"

// Free is not known on this system.
func Free(string) (int64, error) {
	return 0, errors.New("not supported on this system")
}
