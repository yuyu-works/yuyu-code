package launch

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/launch/launchtest"
)

func version(t *testing.T, s string) Version {
	t.Helper()
	v, ok := ParseVersion(s)
	if !ok {
		t.Fatalf("%q is no version", s)
	}
	return v
}

func TestVersions(t *testing.T) {
	for _, s := range []string{"", "1", "1.2", "1.2.3.4", "1.2.x", "1.2.-3", "1.2.+3", "01.2.3", "1.2.3-beta.1", "v1.2.3", "1.2.1000000", " 1.2.3", "1.2.3\n", "1..3"} {
		if v, ok := ParseVersion(s); ok {
			t.Errorf("%q is taken for %s", s, v)
		}
	}
	ordered := []string{"0.2.9", "0.2.10", "0.3.0", "0.10.0", "1.0.0"}
	for i, older := range ordered {
		if version(t, older).String() != older {
			t.Errorf("%s is written as %s", older, version(t, older))
		}
		for _, newer := range ordered[i+1:] {
			if version(t, older).Compare(version(t, newer)) >= 0 || version(t, newer).Compare(version(t, older)) <= 0 {
				t.Errorf("%s is not older than %s", older, newer)
			}
		}
	}
}

// The launcher, the program and the install script take the same releases.
func TestOfficialKeyIsTheInstallScripts(t *testing.T) {
	script, err := os.ReadFile("../../install-node.sh")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(script), "\nnode_key='"+strings.TrimSuffix(string(official), "\n")+"'\n") {
		t.Error("install-node.sh checks releases with another key than key.pem")
	}
}

// testdata holds what 0.2.8 was released with.
func TestARealRelease(t *testing.T) {
	key, err := Official()
	if err != nil {
		t.Fatal(err)
	}
	sums, err := os.ReadFile("testdata/SHA256SUMS")
	if err != nil {
		t.Fatal(err)
	}
	signature, err := os.ReadFile("testdata/SHA256SUMS.sig")
	if err != nil {
		t.Fatal(err)
	}
	if sum, err := key.Listed(sums, signature, version(t, "0.2.8")); err != nil || !bytes.Contains(sums, fmt.Appendf(nil, "%x  yuyu-relay-0.2.8-", sum)) {
		t.Errorf("0.2.8 gives %x, %v", sum, err)
	}
	if _, err := key.Listed(sums, signature, version(t, "0.2.9")); !errors.Is(err, ErrChecksum) {
		t.Errorf("0.2.8 passes for 0.2.9: %v", err)
	}
	other, err := ParseKey(launchtest.NewSigner(t).Public)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := other.Listed(sums, signature, version(t, "0.2.8")); !errors.Is(err, ErrSignature) {
		t.Errorf("another key takes it: %v", err)
	}
	if _, err := (Key{}).Listed(sums, signature, version(t, "0.2.8")); !errors.Is(err, ErrSignature) {
		t.Errorf("no key takes it: %v", err)
	}
	sums[0] ^= 1
	if _, err := key.Listed(sums, signature, version(t, "0.2.8")); !errors.Is(err, ErrSignature) {
		t.Errorf("a changed list is taken: %v", err)
	}
}

func TestParseKey(t *testing.T) {
	for name, data := range map[string]string{
		"nothing": "",
		"Ed25519": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAGb9ECWmEzf6FQbrBZ9w7lshQhqowtrbLDFw4rXAxZuE=\n-----END PUBLIC KEY-----\n",
		"no point of the curve": "-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n" +
			"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==\n-----END PUBLIC KEY-----\n",
	} {
		if _, err := ParseKey([]byte(data)); err == nil {
			t.Errorf("%s is a key", name)
		}
	}
}

func testKey(t *testing.T) (*launchtest.Signer, Key) {
	t.Helper()
	signer := launchtest.NewSigner(t)
	key, err := ParseKey(signer.Public)
	if err != nil {
		t.Fatal(err)
	}
	return signer, key
}

func TestListed(t *testing.T) {
	signer, key := testKey(t)
	v := version(t, "1.2.3")
	sum := fmt.Sprintf("%x", sha256.Sum256([]byte("x")))
	line := sum + "  " + Archive(v) + "\n"
	for name, c := range map[string]struct {
		sums string
		good bool
	}{
		"listed":              {line, true},
		"in binary mode":      {sum + " *" + Archive(v) + "\n", true},
		"last without a line": {"0  x\n" + strings.TrimSuffix(line, "\n"), true},
		"twice":               {line + line, false},
		"not at all":          {strings.Replace(line, "1.2.3", "1.2.4", 1), false},
		"as part of a name":   {sum + "  x" + Archive(v) + "\n", false},
		"with another mark":   {sum + " ?" + Archive(v) + "\n", false},
		"no digits":           {strings.Repeat("g", 64) + "  " + Archive(v) + "\n", false},
		"nothing":             {"", false},
	} {
		signature := signer.SignSums(t, []byte(c.sums))
		if got, err := key.Listed([]byte(c.sums), signature, v); (err == nil) != c.good || (c.good && fmt.Sprintf("%x", got) != sum) {
			t.Errorf("%s: %x, %v", name, got, err)
		} else if !c.good && !errors.Is(err, ErrChecksum) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestUnpack(t *testing.T) {
	signer, key := testKey(t)
	v := version(t, "1.2.3")
	dir := filepath.Join(t.TempDir(), "good")
	signer.Release(t, "1.2.3", "the program").Write(t, dir)
	if err := key.Unpack(dir, v); err != nil {
		t.Fatal(err)
	}
	if program, err := os.ReadFile(filepath.Join(dir, Program)); err != nil || string(program) != "the program" {
		t.Errorf("unpacked %q, %v", program, err)
	}
	if info, _ := os.Stat(filepath.Join(dir, Program)); info.Mode().Perm() != 0o700 {
		t.Errorf("the program has mode %v", info.Mode())
	}

	for name, spoil := range map[string]func(launchtest.Release){
		"a changed archive": func(r launchtest.Release) { r[launchtest.ArchiveName("1.2.3")][100] ^= 1 },
		"an archive cut short": func(r launchtest.Release) {
			r[launchtest.ArchiveName("1.2.3")] = r[launchtest.ArchiveName("1.2.3")][:100]
		},
		"a changed signature": func(r launchtest.Release) { r["SHA256SUMS.sig"][20] ^= 1 },
		"no signature":        func(r launchtest.Release) { delete(r, "SHA256SUMS.sig") },
		"another archive of the version": func(r launchtest.Release) {
			r[launchtest.ArchiveName("1.2.3")] = signer.Release(t, "1.2.3", "another program")[launchtest.ArchiveName("1.2.3")]
		},
		"an older one of the name": func(r launchtest.Release) {
			r[launchtest.ArchiveName("1.2.3")] = signer.Release(t, "1.2.2", "old")[launchtest.ArchiveName("1.2.2")]
		},
		"an older one's list": func(r launchtest.Release) {
			old := signer.Release(t, "1.2.2", "old")
			r["SHA256SUMS"], r["SHA256SUMS.sig"], r[launchtest.ArchiveName("1.2.3")] = old["SHA256SUMS"], old["SHA256SUMS.sig"], old[launchtest.ArchiveName("1.2.2")]
		},
		"another folder in the archive": func(r launchtest.Release) {
			r[launchtest.ArchiveName("1.2.3")] = signer.Release(t, "1.2.2", "old")[launchtest.ArchiveName("1.2.2")]
			signer.Sign(t, r, "1.2.3")
		},
		"no archive in the archive": func(r launchtest.Release) {
			r[launchtest.ArchiveName("1.2.3")] = []byte("plain text")
			signer.Sign(t, r, "1.2.3")
		},
	} {
		dir := filepath.Join(t.TempDir(), "bad")
		release := signer.Release(t, "1.2.3", "the program")
		spoil(release)
		release.Write(t, dir)
		if err := key.Unpack(dir, v); err == nil {
			t.Errorf("%s is unpacked", name)
		}
	}
}

func TestReadTakesOnlyFiles(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "file"), make([]byte, 10), 0o600)
	os.Symlink("file", filepath.Join(dir, "link"))
	if data, err := read(filepath.Join(dir, "file"), 10); err != nil || len(data) != 10 {
		t.Errorf("read %d bytes, %v", len(data), err)
	}
	for name, limit := range map[string]int64{"file": 9, "link": 10, ".": 1 << 20, "none": 10} {
		if _, err := read(filepath.Join(dir, name), limit); err == nil && (name != "link" || openFlags != 0) {
			t.Errorf("%s is read with a limit of %d", name, limit)
		}
	}
}

// The launcher never updates itself, so it holds as little as can be: nothing that reaches the
// network or reads what came over it, and nobody else's code.
func TestTheLauncherIsSmall(t *testing.T) {
	command := exec.Command("go", "list", "-deps", "-f", "{{if not .Standard}}+{{end}}{{.ImportPath}}", "../../cmd/yuyu-node-launcher")
	command.Env = append(os.Environ(), "GOOS=linux", "CGO_ENABLED=0")
	command.Stderr = io.Discard
	list, err := command.Output()
	if err != nil {
		t.Fatal(err)
	}
	const own = "+github.com/yuyu-works/yuyu-code/services/relay/"
	for name := range strings.FieldsSeq(string(list)) {
		if name == "net" || strings.HasPrefix(name, "net/") || strings.HasPrefix(name, "crypto/tls") || name == "crypto/x509" || name == "encoding/json" ||
			(strings.HasPrefix(name, "+") && name != own+"internal/launch" && name != own+"cmd/yuyu-node-launcher") {
			t.Errorf("the launcher has %s in it", name)
		}
	}
	if !strings.Contains(string(list), own+"internal/launch") {
		t.Error("the list is not that of the launcher")
	}
}
