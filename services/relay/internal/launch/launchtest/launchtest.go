// Package launchtest makes signed releases of the node's program, for tests. It spells the names
// out as the release tools do and takes none from package launch, whose own tests use it.
package launchtest

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/pem"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// Signer signs releases with a key of its own.
type Signer struct {
	// Public is the public half, in PEM form.
	Public []byte
	key    *ecdsa.PrivateKey
}

// NewSigner makes a key.
func NewSigner(t testing.TB) *Signer {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKIXPublicKey(key.Public())
	if err != nil {
		t.Fatal(err)
	}
	return &Signer{Public: pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der}), key: key}
}

// Release is a release's files by name.
type Release map[string][]byte

// ArchiveName is the file name of a version's archive for this computer.
func ArchiveName(version string) string {
	return "yuyu-relay-" + version + "-" + runtime.GOOS + "-" + runtime.GOARCH + ".tar.gz"
}

// Release makes and signs a release with this program in it.
func (s *Signer) Release(t testing.TB, version, program string) Release {
	t.Helper()
	folder := "yuyu-relay-" + version + "-" + runtime.GOOS + "-" + runtime.GOARCH
	var archive bytes.Buffer
	zipped := gzip.NewWriter(&archive)
	files := tar.NewWriter(zipped)
	for _, file := range []struct {
		header  tar.Header
		content string
	}{
		{tar.Header{Name: folder + "/", Typeflag: tar.TypeDir, Mode: 0o755}, ""},
		{tar.Header{Name: folder + "/README.md", Typeflag: tar.TypeReg, Mode: 0o644}, "A relay."},
		{tar.Header{Name: folder + "/yuyu-relay", Typeflag: tar.TypeReg, Mode: 0o755}, program},
	} {
		file.header.Size = int64(len(file.content))
		if err := files.WriteHeader(&file.header); err != nil {
			t.Fatal(err)
		}
		if _, err := files.Write([]byte(file.content)); err != nil {
			t.Fatal(err)
		}
	}
	files.Close()
	zipped.Close()
	release := Release{ArchiveName(version): archive.Bytes()}
	s.Sign(t, release, version)
	return release
}

// Sign writes a release's checksums again and signs them.
func (s *Signer) Sign(t testing.TB, release Release, version string) {
	t.Helper()
	sums := fmt.Appendf(nil, "%064x  yuyu-relay-%s-plan9-mips.tar.gz\n%x  %s\n", 0, version, sha256.Sum256(release[ArchiveName(version)]), ArchiveName(version))
	release["SHA256SUMS"], release["SHA256SUMS.sig"] = sums, s.SignSums(t, sums)
}

// SignSums signs a list of checksums as openssl dgst -sha256 -sign does.
func (s *Signer) SignSums(t testing.TB, sums []byte) []byte {
	t.Helper()
	digest := sha256.Sum256(sums)
	signature, err := ecdsa.SignASN1(rand.Reader, s.key, digest[:])
	if err != nil {
		t.Fatal(err)
	}
	return signature
}

// Write puts the files in a folder that it makes.
func (r Release) Write(t testing.TB, dir string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	for name, content := range r {
		if err := os.WriteFile(filepath.Join(dir, name), content, 0o600); err != nil {
			t.Fatal(err)
		}
	}
}
