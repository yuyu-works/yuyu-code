package node

import (
	"os"
	"strconv"
	"strings"
)

// distro is the system's name and version from os-release, such as "ubuntu 24.04"; "" when the
// file does not say.
func distro(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	values := map[string]string{}
	for line := range strings.Lines(string(data)) {
		if name, value, ok := strings.Cut(strings.TrimSpace(line), "="); ok {
			values[name] = strings.Trim(value, `"'`)
		}
	}
	name := strings.TrimSpace(values["ID"] + " " + values["VERSION_ID"])
	if len(name) > 64 {
		name = name[:64]
	}
	return name
}

// Read the total reported by Linux. Missing data must not imply eligibility.
func memoryBytes(path string) int64 {
	data, err := os.ReadFile(path)
	if err != nil {
		return 0
	}
	for line := range strings.Lines(string(data)) {
		fields := strings.Fields(line)
		if len(fields) != 3 || fields[0] != "MemTotal:" || fields[2] != "kB" {
			continue
		}
		kb, err := strconv.ParseUint(fields[1], 10, 43)
		if err != nil {
			return 0
		}
		return int64(kb) * 1024
	}
	return 0
}
