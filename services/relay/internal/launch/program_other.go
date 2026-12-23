//go:build !linux

package launch

import (
	"context"
	"errors"
	"os"
	"os/exec"
)

const openFlags, folderFlags = 0, 0

// Checked needs a way to keep a file from changing between its check and its start, which only
// Linux has a lease for. Elsewhere no version is ever started from the data folder.
type Checked struct{}

func hold(*os.File) (*Checked, error) { return nil, errors.ErrUnsupported }

func (*Checked) Command(context.Context, []*os.File, ...string) *exec.Cmd { return &exec.Cmd{} }

func (*Checked) Unchanged() bool { return false }

func (*Checked) Close() error { return nil }

var errChanged = errors.ErrUnsupported

func attached() {}
