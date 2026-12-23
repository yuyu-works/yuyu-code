package launch

import (
	"slices"
	"strconv"
	"strings"
)

// Version is a release's version, as 1.2.3. One with a suffix is no release that a node takes.
type Version [3]int

// ParseVersion reads a version written in the one way it can be.
func ParseVersion(s string) (Version, bool) {
	var v Version
	parts := strings.Split(s, ".")
	if len(parts) != len(v) {
		return v, false
	}
	for i, part := range parts {
		n, err := strconv.Atoi(part)
		if err != nil || n < 0 || n > 999999 || strconv.Itoa(n) != part {
			return Version{}, false
		}
		v[i] = n
	}
	return v, true
}

func (v Version) String() string {
	return strconv.Itoa(v[0]) + "." + strconv.Itoa(v[1]) + "." + strconv.Itoa(v[2])
}

// Compare is negative when v is older than other, 0 for the same version and positive when newer.
func (v Version) Compare(other Version) int { return slices.Compare(v[:], other[:]) }
