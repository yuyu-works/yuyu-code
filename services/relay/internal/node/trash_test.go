//go:build unix

package node

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

func TestTrash(t *testing.T) {
	data := t.TempDir()
	at := func(parts ...string) string { return filepath.Join(append([]string{data}, parts...)...) }
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	names := func(dir string) int {
		t.Helper()
		found, err := os.ReadDir(dir)
		must(err)
		return len(found)
	}
	must(os.WriteFile(at("kept"), []byte("kept"), 0o600))

	// Deeper than a path may be long.
	must(os.Mkdir(at("away"), 0o700))
	for range 3000 {
		must(os.Mkdir(at("outer"), 0o700))
		must(os.Rename(at("away"), at("outer", "away")))
		must(os.Rename(at("outer"), at("away")))
	}
	for i := range 2500 {
		must(os.WriteFile(at("away", fmt.Sprint(i)), nil, 0o400))
	}
	must(os.Symlink(at("kept"), at("away", "link")))
	must(os.Symlink(data, at("away", "link to a folder")))
	must(syscall.Mkfifo(at("away", "pipe"), 0o600))
	for name, mode := range map[string]os.FileMode{"read-only": 0o500, "closed": 0} {
		must(os.MkdirAll(at("away", name, "inner"), 0o700))
		must(os.WriteFile(at("away", name, "inner", "file"), nil, 0o600))
		must(os.Chmod(at("away", name, "inner"), mode))
		must(os.Chmod(at("away", name), mode))
	}
	must(os.Chmod(at("away"), 0o500))

	must(os.WriteFile(at("file"), nil, 0o400))

	// What is in the place of the folder is none of ours either.
	bin := &trash{dir: at("trash")}
	must(os.Symlink(data, at("trash")))
	must(bin.empty(t.Context()))
	must(bin.put(at("away")))
	must(bin.put(at("file")))
	must(bin.put(at("nothing")))
	if _, err := os.Lstat(at("away")); !errors.Is(err, os.ErrNotExist) || names(data) != 2 || names(at("trash")) != 1 {
		t.Fatalf("it is not put away: %v, %d names", err, names(data))
	}

	stopped, stop := context.WithCancel(t.Context())
	stop()
	if err := bin.empty(stopped); !errors.Is(err, context.Canceled) || names(at("trash")) == 0 {
		t.Errorf("it goes on after it was stopped: %v", err)
	}
	must(bin.empty(t.Context()))
	if names(at("trash")) != 0 {
		t.Errorf("%d names are left", names(at("trash")))
	}
	if kept, err := os.ReadFile(at("kept")); err != nil || string(kept) != "kept" {
		t.Errorf("what a link points to is gone: %v", err)
	}
	must(bin.empty(t.Context()))
}
