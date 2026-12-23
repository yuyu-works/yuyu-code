package launch

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

// What the launcher leaves in a version's folder, as empty files: how often it was tried, and what
// came of it.
const (
	markGood  = "good"
	markBad   = "bad."
	markTried = "tried."
)

// Why a version is never started again on this computer.
const (
	NoHeartbeat = "no_heartbeat"
	Exited      = "exited"
	Stopped     = "stopped"
	NotStarted  = "not_started"
)

const (
	// maxNames is the most the versions folder may hold, and each version's in it. A node has a
	// handful in either.
	maxNames = 64
	// maxFolder is the most such a folder may take on disk. Many file systems never shrink one that
	// held more, and read all of it to find what is left.
	maxFolder = 64 << 10
)

// ErrCrowded is for a versions folder with more in it than a node puts there. The node's user can
// write anything there, so reading on could take the launcher forever or all its memory.
var ErrCrowded = errors.New("there is more in it than a node puts there")

// VersionsDir is the folder of a node's data that holds the versions it switched to, one folder each.
func VersionsDir(data string) string { return filepath.Join(data, "versions") }

// Installed is a version in that folder.
type Installed struct {
	Version Version
	Dir     string
	// Good is set once it ran well for long enough. From then on it is only ever started again.
	Good bool
	// Bad is why it is not started any more, "" while it may be.
	Bad string
	// tried is how often it was started without coming to either.
	tried int
}

// list reads one of these folders, and nothing but a folder.
func list(path string) ([]fs.DirEntry, error) {
	folder, err := os.OpenFile(path, os.O_RDONLY|folderFlags, 0)
	if err != nil {
		return nil, err
	}
	defer folder.Close()
	info, err := folder.Stat()
	if err != nil {
		return nil, err
	}
	if info.Size() > maxFolder {
		return nil, fmt.Errorf("%s: %w", path, ErrCrowded)
	}
	names, err := folder.ReadDir(maxNames + 1)
	if len(names) > maxNames {
		return nil, fmt.Errorf("%s: %w", path, ErrCrowded)
	}
	if err == io.EOF {
		err = nil
	}
	return names, err
}

// Versions lists what is in the versions folder, the newest first. The error is for what could not
// be read and is missing from the list; no folder at all is no error. With ErrCrowded there is no
// list.
func Versions(data string) ([]Installed, error) {
	folders, err := list(VersionsDir(data))
	if errors.Is(err, fs.ErrNotExist) {
		err = nil
	}
	unread := []error{err}
	var all []Installed
	for _, folder := range folders {
		version, ok := ParseVersion(folder.Name())
		if !ok || !folder.IsDir() {
			continue
		}
		v := Installed{Version: version, Dir: filepath.Join(VersionsDir(data), folder.Name())}
		files, err := list(v.Dir)
		if errors.Is(err, ErrCrowded) {
			return nil, err
		}
		if err != nil {
			unread = append(unread, err)
			continue
		}
		for _, file := range files {
			name := file.Name()
			if name == markGood {
				v.Good = true
			} else if reason, ok := strings.CutPrefix(name, markBad); ok {
				v.Bad = reason
			} else if times, ok := strings.CutPrefix(name, markTried); ok {
				n, _ := strconv.Atoi(times)
				v.tried = max(v.tried, n)
			}
		}
		all = append(all, v)
	}
	slices.SortFunc(all, func(a, b Installed) int { return b.Version.Compare(a.Version) })
	return all, errors.Join(unread...)
}

// Room is why the launcher would not look at the versions folder with one more version in it, nil
// when it would.
func Room(data string) error {
	names, err := list(VersionsDir(data))
	if err != nil {
		return err
	}
	if len(names) == maxNames {
		return fmt.Errorf("%s with another version: %w", VersionsDir(data), ErrCrowded)
	}
	if _, err := Versions(data); errors.Is(err, ErrCrowded) {
		return err
	}
	return nil
}

func (v *Installed) try() string { return filepath.Join(v.Dir, markTried+strconv.Itoa(v.tried)) }

// begin notes that the version is about to be started. The note is on disk before that happens, so
// that a power cut counts as well.
func (v *Installed) begin() error {
	v.tried++
	file, err := os.OpenFile(v.try(), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	err = file.Sync()
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = SyncDir(v.Dir)
	}
	if err != nil {
		os.Remove(v.try())
	}
	return err
}

// end turns the note into what came of the try; "" takes it back. Neither needs room on a disk that
// is full.
func (v *Installed) end(mark string) error {
	var err error
	if mark == "" {
		err = os.Remove(v.try())
	} else {
		err = os.Rename(v.try(), filepath.Join(v.Dir, mark))
	}
	if err != nil {
		return err
	}
	return SyncDir(v.Dir)
}

// SyncDir puts the names in a folder on disk.
func SyncDir(path string) error {
	dir, err := os.Open(path)
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}
