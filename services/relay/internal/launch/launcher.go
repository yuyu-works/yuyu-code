package launch

import (
	"context"
	"os"
	"os/exec"
	"strconv"
	"syscall"
	"time"
)

const (
	// Generation is this launcher's number, which it gives the program in the variable Environment.
	// A launcher that can do more than this one gets a higher one.
	Generation  = 1
	Environment = "YUYU_NODE_LAUNCHER"
	// StoppedForGood is the exit status of a node that is not to be started again. The service file
	// names it too.
	StoppedForGood = 78

	// candidates is how many versions one start looks into at most. A node has the one it switched
	// to, the one before and the one before that; checking and judging any number of others would
	// keep the node down meanwhile.
	candidates = 3
)

// Launcher runs one version of the program to its end and judges it while it is new here.
type Launcher struct {
	// Bundled is the program the install script put beside the launcher, where only root writes, and
	// Version the release that both came with. It runs when nothing newer does, and nothing older
	// ever runs.
	Bundled, Version string
	// Data is the node's data folder.
	Data string
	Key  Key
	// Stop gets the signals to pass on.
	Stop <-chan os.Signal
	Logf func(string, ...any)

	firstHeartbeat, proven, patience time.Duration
}

// Run starts the newest version that did not fail here and returns once it ended, with the status
// to exit with. The service file then starts the launcher again, which picks anew.
func (l Launcher) Run() int {
	if l.proven == 0 {
		l.firstHeartbeat, l.proven, l.patience = firstHeartbeat, proven, patience
	}
	if own, ok := ParseVersion(l.Version); ok && l.Data != "" {
		versions, err := Versions(l.Data)
		if err != nil {
			l.Logf("some versions cannot be read and are left alone: %v", err)
		}
		left := candidates
		for _, v := range versions {
			if v.Bad != "" || v.Version.Compare(own) <= 0 || left == 0 {
				continue
			}
			left--
			if status, ran := l.start(&v); ran {
				return status
			}
		}
	}
	l.Logf("starting %s, the version that was installed", l.Version)
	status, err := l.watch(nil, nil)
	if err != nil {
		l.Logf("it does not start: %v", err)
		return 1
	}
	return status
}

// start runs a version from the data folder; false when it did not come to that.
func (l Launcher) start(v *Installed) (status int, ran bool) {
	var trial *Installed
	if !v.Good {
		trial = v
		if v.tried >= tries {
			// The last try ended with the computer, so nothing else noted it.
			l.judge(v, Exited)
			return 0, false
		}
		if err := v.begin(); err != nil {
			l.Logf("not starting %s, since that cannot be noted: %v", v.Version, err)
			return 0, false
		}
	}
	program, err := l.Key.Open(v.Dir, v.Version)
	if err == nil {
		defer program.Close()
		if trial == nil {
			l.Logf("starting %s", v.Version)
		} else {
			l.Logf("starting %s, which is new here, try %d of %d", v.Version, v.tried, tries)
		}
		status, err = l.watch(program, trial)
	}
	if err != nil {
		l.Logf("%s does not start: %v", v.Version, err)
		if trial != nil {
			l.judge(v, NotStarted)
		}
		return 0, false
	}
	return status, true
}

func (l Launcher) judge(v *Installed, reason string) {
	l.Logf("%s failed (%s) and is not started again; the version before it takes over", v.Version, reason)
	if err := v.end(markBad + reason); err != nil {
		l.Logf("that could not be noted: %v", err)
	}
}

// watch runs a program to its end, the bundled one for nil. trial is its version while that has to
// prove itself.
func (l Launcher) watch(program *Checked, trial *Installed) (int, error) {
	heartbeats, pipe, err := os.Pipe()
	if err != nil {
		return 0, err
	}
	defer heartbeats.Close()
	cmd := exec.Command(l.Bundled)
	if program == nil {
		cmd.ExtraFiles = []*os.File{pipe}
	} else {
		cmd = program.Command(context.Background(), []*os.File{pipe})
	}
	cmd.Env = append(os.Environ(), Environment+"="+strconv.Itoa(Generation))
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	err = cmd.Start()
	pipe.Close()
	if err != nil {
		return 0, err
	}
	if program != nil && !program.Unchanged() {
		cmd.Process.Kill()
		cmd.Wait()
		return 0, errChanged
	}

	ended, first := make(chan struct{}), make(chan struct{})
	go func() {
		cmd.Wait()
		close(ended)
	}()
	go func() {
		// Read on after the first one, or the pipe would fill up.
		line := make([]byte, 64)
		for heard := false; ; heard = true {
			if _, err := heartbeats.Read(line); err != nil {
				return
			}
			if !heard {
				close(first)
			}
		}
	}()

	heard := (<-chan struct{})(first)
	var silent, proven, killed <-chan time.Time
	if trial != nil {
		silent, proven = time.After(l.firstHeartbeat), time.After(l.proven)
	}
	stopping, failed := false, false
	for {
		select {
		case sig := <-l.Stop:
			stopping = true
			cmd.Process.Signal(sig)
		case <-heard:
			heard, silent = nil, nil
		case <-silent:
			if stopping {
				continue
			}
			l.judge(trial, NoHeartbeat)
			failed, trial, proven = true, nil, nil
			cmd.Process.Signal(syscall.SIGTERM)
			killed = time.After(l.patience)
		case <-killed:
			cmd.Process.Kill()
		case <-proven:
			l.Logf("%s works", trial.Version)
			if err := trial.end(markGood); err != nil {
				l.Logf("that could not be noted: %v", err)
			}
			trial = nil
		case <-ended:
			status := exitStatus(cmd.ProcessState)
			switch {
			case failed:
				// Any status but StoppedForGood has the launcher started again.
				return 1, nil
			case trial == nil:
			case stopping:
				// Its owner stopped it, so this was no try.
				if err := trial.end(""); err != nil {
					l.Logf("the try could not be taken back: %v", err)
				}
			case status == StoppedForGood:
				l.judge(trial, Stopped)
				return 1, nil
			case trial.tried >= tries:
				l.judge(trial, Exited)
				return 1, nil
			}
			return status, nil
		}
	}
}

func exitStatus(state *os.ProcessState) int {
	if status, ok := state.Sys().(syscall.WaitStatus); ok && status.Signaled() {
		return 128 + int(status.Signal())
	}
	return state.ExitCode()
}

// Attach is for the program: the generation of the launcher that started it, 0 for none, and what
// tells that launcher that the account service took a heartbeat.
func Attach() (generation int, heartbeat func()) {
	generation, _ = strconv.Atoi(os.Getenv(Environment))
	if generation < 1 {
		return 0, func() {}
	}
	// Looked at by its name: a file made from the descriptor closes it once nobody holds that file,
	// and without a launcher it is something else's.
	if info, err := os.Stat("/proc/self/fd/3"); err != nil || info.Mode()&os.ModeNamedPipe == 0 {
		return 0, func() {}
	}
	pipe := os.NewFile(3, "launcher")
	attached()
	return generation, func() { pipe.WriteString("heartbeat\n") }
}
