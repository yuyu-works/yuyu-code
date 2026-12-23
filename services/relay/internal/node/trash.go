package node

import (
	"context"
	"crypto/rand"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
)

// trash is a folder for folders that are to be deleted. One that is put there is out of the way at
// once, and deleting it takes no more memory or open files for more names or deeper folders: whoever
// got into an earlier version may have left anything in the data folder.
type trash struct {
	dir string
	mu  sync.Mutex
}

// put moves a folder there, and deletes anything else right away. What does not exist is no error.
func (t *trash) put(path string) error {
	info, err := os.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return os.Remove(path)
	}
	// To get another parent, a folder has to be writable itself.
	if err := os.Chmod(path, 0o700); err != nil {
		return err
	}
	if err := makeFolder(t.dir); err != nil {
		// A full disk has no room for another folder. The one that is to go can take its place.
		if os.Rename(path, t.dir) != nil {
			return err
		}
		return nil
	}
	return os.Rename(path, filepath.Join(t.dir, rand.Text()))
}

// empty deletes what is there until ctx is done. The error is for the first thing that stays.
func (t *trash) empty(ctx context.Context) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if _, err := os.Lstat(t.dir); errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err := makeFolder(t.dir); err != nil {
		return err
	}
	for {
		deleted, err := each(ctx, t.dir, func(path string) (bool, error) {
			left := os.Remove(path)
			if left == nil {
				return true, nil
			}
			if info, err := os.Lstat(path); err != nil || !info.IsDir() {
				return false, left
			}
			// A folder with something in it. The folders in there are moved up for the next round.
			os.Chmod(path, 0o700)
			deleted, err := each(ctx, path, func(inner string) (bool, error) {
				if os.Remove(inner) == nil {
					return true, nil
				}
				err := t.put(inner)
				return err == nil, err
			})
			if last := os.Remove(path); last == nil {
				return true, nil
			} else if err == nil {
				err = last
			}
			return deleted, err
		})
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if !deleted {
			return err
		}
	}
}

// each calls do for the names in a folder until ctx is done, and reports whether any call did
// something, and the first error.
func each(ctx context.Context, dir string, do func(path string) (bool, error)) (did bool, first error) {
	folder, err := os.Open(dir)
	if err != nil {
		return false, err
	}
	defer folder.Close()
	for {
		names, err := folder.Readdirnames(1000)
		for _, name := range names {
			if ctx.Err() != nil {
				return did, first
			}
			done, err := do(filepath.Join(dir, name))
			did = did || done
			if first == nil {
				first = err
			}
		}
		if err == io.EOF {
			return did, first
		}
		if err != nil {
			return did, errors.Join(first, err)
		}
	}
}

// makeFolder makes path a folder that this program can write in, in place of anything else there.
func makeFolder(path string) error {
	if info, err := os.Lstat(path); err == nil && !info.IsDir() {
		if err := os.Remove(path); err != nil {
			return err
		}
	}
	if err := os.MkdirAll(path, 0o700); err != nil {
		return err
	}
	return os.Chmod(path, 0o700)
}
