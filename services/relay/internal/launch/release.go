// Package launch starts a node's program: the newest version that is signed with the key below and
// did not fail on this computer. It is all of cmd/yuyu-node-launcher, which is installed once and
// never updates itself. Launchers installed today start versions made years from now, so the names,
// files and signals here cannot change.
//
// The program checks what it downloads with the same code, so what it calls ready is what the
// launcher will take.
package launch

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// The files a version's folder holds: the release's checksums and their signature, its archive, and
// the program out of that archive.
const (
	Sums      = "SHA256SUMS"
	Signature = "SHA256SUMS.sig"
	Program   = "yuyu-relay"

	MaxSums      = 1 << 20
	MaxSignature = 1 << 10
	MaxArchive   = 64 << 20
	maxProgram   = 128 << 20
)

var (
	// ErrSignature is for checksums that the key did not sign.
	ErrSignature = errors.New("the signature is wrong")
	// ErrChecksum is for an archive that is not the signed one, or not listed at all.
	ErrChecksum = errors.New("the download does not match its signed checksum")
)

// Folder is the one folder in the archive of a version for this computer.
func Folder(v Version) string {
	return Program + "-" + v.String() + "-" + runtime.GOOS + "-" + runtime.GOARCH
}

// Archive is that archive's file name.
func Archive(v Version) string { return Folder(v) + ".tar.gz" }

// Key is what a release must be signed with.
type Key struct{ public *ecdsa.PublicKey }

//go:embed key.pem
var official []byte

// Official is the key install-node.sh checks releases with too. No setting changes it.
func Official() (Key, error) { return ParseKey(official) }

// spkiP256 comes before the point in the DER form of every P-256 public key. Reading it here spares
// the launcher crypto/x509, which brings the network packages along.
var spkiP256 = []byte{
	0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
	0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
}

// ParseKey reads an ECDSA P-256 public key in PEM form.
func ParseKey(data []byte) (Key, error) {
	block, _ := pem.Decode(data)
	if block == nil || block.Type != "PUBLIC KEY" {
		return Key{}, errors.New("not a public key")
	}
	point, ok := bytes.CutPrefix(block.Bytes, spkiP256)
	if !ok {
		return Key{}, errors.New("not an ECDSA P-256 key")
	}
	public, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), point)
	return Key{public}, err
}

// Listed checks the signature on a release's checksums and returns that of v's archive. The version
// is part of the name it is listed by, so an older release cannot pass for a newer one.
func (k Key) Listed(sums, signature []byte, v Version) (sum [sha256.Size]byte, err error) {
	signed := sha256.Sum256(sums)
	if k.public == nil || !ecdsa.VerifyASN1(k.public, signed[:], signature) {
		return sum, ErrSignature
	}
	const digits = 2 * sha256.Size
	found := false
	for line := range strings.Lines(string(sums)) {
		line = strings.TrimSuffix(line, "\n")
		if len(line) < digits+2 || line[digits+2:] != Archive(v) {
			continue
		}
		mark := line[digits : digits+2]
		n, err := hex.Decode(sum[:], []byte(line[:digits]))
		if found || err != nil || n != len(sum) || (mark != "  " && mark != " *") {
			return sum, ErrChecksum
		}
		found = true
	}
	if !found {
		return sum, ErrChecksum
	}
	return sum, nil
}

// Check is Listed for the files in dir.
func (k Key) Check(dir string, v Version) (sum [sha256.Size]byte, err error) {
	sums, err := read(filepath.Join(dir, Sums), MaxSums)
	if err != nil {
		return sum, err
	}
	signature, err := read(filepath.Join(dir, Signature), MaxSignature)
	if err != nil {
		return sum, err
	}
	return k.Listed(sums, signature, v)
}

// archive reads the archive of the version in dir, once its signature and checksum are right.
// Nothing looks inside it before that.
func (k Key) archive(dir string, v Version) ([]byte, error) {
	want, err := k.Check(dir, v)
	if err != nil {
		return nil, err
	}
	data, err := read(filepath.Join(dir, Archive(v)), MaxArchive)
	if err != nil {
		return nil, err
	}
	if sha256.Sum256(data) != want {
		return nil, ErrChecksum
	}
	return data, nil
}

// unpack copies the program out of an archive, and returns its size.
func unpack(archive []byte, v Version, to io.Writer) (int64, error) {
	unzipped, err := gzip.NewReader(bytes.NewReader(archive))
	if err != nil {
		return 0, err
	}
	files := tar.NewReader(unzipped)
	for {
		file, err := files.Next()
		if err != nil {
			return 0, fmt.Errorf("no program in %s: %w", Archive(v), err)
		}
		if file.Name != Folder(v)+"/"+Program || file.Typeflag != tar.TypeReg {
			continue
		}
		if file.Size > maxProgram {
			return 0, errors.New("the program is too large")
		}
		return io.Copy(to, files)
	}
}

// Unpack puts the program of the version in dir beside its archive, on disk for good.
func (k Key) Unpack(dir string, v Version) error {
	archive, err := k.archive(dir, v)
	if err != nil {
		return err
	}
	file, err := os.OpenFile(filepath.Join(dir, Program), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o700)
	if err != nil {
		return err
	}
	_, err = unpack(archive, v, file)
	if err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	return err
}

// Open checks the version in dir from its signature down to the program, and returns the program
// held as it was checked. The caller closes it.
func (k Key) Open(dir string, v Version) (*Checked, error) {
	archive, err := k.archive(dir, v)
	if err != nil {
		return nil, err
	}
	want := sha256.New()
	size, err := unpack(archive, v, want)
	if err != nil {
		return nil, err
	}
	// A longer file is another one, and reading it would only take time.
	file, err := open(filepath.Join(dir, Program), size)
	if err != nil {
		return nil, err
	}
	held, err := hold(file)
	if err != nil {
		file.Close()
		return nil, err
	}
	got := sha256.New()
	if _, err := io.Copy(got, file); err != nil {
		held.Close()
		return nil, err
	}
	if !bytes.Equal(got.Sum(nil), want.Sum(nil)) {
		held.Close()
		return nil, ErrChecksum
	}
	return held, nil
}

// open opens a regular file of at most limit bytes. It follows no link and waits for no pipe.
func open(path string, limit int64) (*os.File, error) {
	file, err := os.OpenFile(path, os.O_RDONLY|openFlags, 0)
	if err != nil {
		return nil, err
	}
	info, err := file.Stat()
	if err == nil && (!info.Mode().IsRegular() || info.Size() > limit) {
		err = fmt.Errorf("%s is not a file of a release", path)
	}
	if err != nil {
		file.Close()
		return nil, err
	}
	return file, nil
}

func read(path string, limit int64) ([]byte, error) {
	file, err := open(path, limit)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return nil, err
	}
	// io.ReadAll would take about three times the memory. The file may have grown since open looked.
	data := make([]byte, min(info.Size(), limit))
	_, err = io.ReadFull(file, data)
	return data, err
}
