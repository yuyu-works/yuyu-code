package launch

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"syscall"
)

const (
	openFlags   = syscall.O_NOFOLLOW | syscall.O_NONBLOCK
	folderFlags = syscall.O_NOFOLLOW | syscall.O_DIRECTORY
)

// Checked is a program that was checked and cannot have changed since. It stays open under a read
// lease: the kernel gives none while anyone has the file open for writing, and takes it back before
// anyone may open it so again. It runs from the open file, so another one put in its place on disk
// is never what starts.
//
// A copy in memory would do as well, but programs that run from memory are what the security
// software of cloud servers takes for malware.
type Checked struct {
	// file has the lease. The program itself gets run, which is the same file opened once more, so
	// that it cannot take a lease back that was lost.
	file, run *os.File
}

func hold(file *os.File) (*Checked, error) {
	if _, err := lease(file, syscall.F_SETLEASE, syscall.F_RDLCK); err != nil {
		return nil, fmt.Errorf("%s cannot be kept from changing: %w", file.Name(), err)
	}
	run, err := os.Open("/proc/self/fd/" + strconv.Itoa(int(file.Fd())))
	if err != nil {
		return nil, err
	}
	return &Checked{file, run}, nil
}

func lease(file *os.File, command, kind uintptr) (uintptr, error) {
	held, _, errno := syscall.Syscall(syscall.SYS_FCNTL, file.Fd(), command, kind)
	if errno != 0 {
		return 0, errno
	}
	return held, nil
}

// Command runs the program with args. It inherits the files in extra from descriptor 3 on, and
// after them the one it is started from.
func (c *Checked) Command(ctx context.Context, extra []*os.File, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "/proc/self/fd/"+strconv.Itoa(3+len(extra)), args...)
	cmd.Args[0] = Program
	cmd.ExtraFiles = append(append(cmd.ExtraFiles, extra...), c.run)
	return cmd
}

// Unchanged reports whether nobody has opened the program for writing since it was checked. Asked
// once it has started, it says that what started is what was checked.
func (c *Checked) Unchanged() bool {
	kind, err := lease(c.file, syscall.F_GETLEASE, 0)
	return err == nil && kind == syscall.F_RDLCK
}

func (c *Checked) Close() error { return errors.Join(c.run.Close(), c.file.Close()) }

var errChanged = errors.New("the program was opened for writing while it was started")

// attached keeps the descriptors that came from the launcher out of the programs this one starts,
// and has process lists show the program's name instead of the number it was started from.
func attached() {
	syscall.CloseOnExec(3)
	syscall.CloseOnExec(4)
	os.WriteFile("/proc/self/comm", []byte(Program), 0)
}
