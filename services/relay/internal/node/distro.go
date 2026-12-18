package node

import (
	"os"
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
