package node

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/launch"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/launch/launchtest"
)

func TestAnOrderToSwitchHoldsOnce(t *testing.T) {
	u := &updater{named: "0.3.0", ready: "0.3.0", change: true}
	if !u.due() {
		t.Error("it is not followed")
	}
	if u.due() {
		t.Error("it is followed again, without another answer")
	}
	u.change, u.named = true, "0.4.0"
	if u.due() {
		t.Error("it is followed with another version than the one named")
	}
}

func TestReasons(t *testing.T) {
	for want, errs := range map[string][]error{
		noSpace: {
			errNoSpace, &fs.PathError{Op: "write", Err: syscall.ENOSPC}, &downloadError{&fs.PathError{Op: "write", Err: syscall.EDQUOT}},
			fmt.Errorf("%w: %w", errBlocked, &fs.PathError{Op: "write", Err: syscall.ENOSPC}),
		},
		noDownload:   {&downloadError{io.ErrUnexpectedEOF}, &downloadError{&url.Error{Op: "Get", Err: syscall.ECONNREFUSED}}},
		badSignature: {fmt.Errorf("x: %w", launch.ErrSignature)},
		badChecksum:  {launch.ErrChecksum},
		cannotRun:    {errors.New("exit status 1"), &fs.PathError{Op: "fork/exec", Err: syscall.EACCES}},
		blocked:      {fmt.Errorf("%w: %w", errBlocked, launch.ErrCrowded)},
	} {
		for _, err := range errs {
			if got := reason(err); got != want {
				t.Errorf("%v is %s, not %s", err, got, want)
			}
		}
	}
}

func TestReleasesAreOnlyFetchedFromSafePlaces(t *testing.T) {
	for account, want := range map[string]string{
		"https://account.example.com": downloads, "https://192.168.1.2": downloads,
		"http://127.0.0.1:8080": "http://127.0.0.1:8080/relay", "http://[::1]:8080": "http://[::1]:8080/relay",
	} {
		u := newUpdater(Options{Account: account, Dir: t.TempDir(), Version: "0.2.0", Updates: Updates{Launcher: 1}})
		if u.from != want {
			t.Errorf("a node of %s fetches from %s", account, u.from)
		}
	}
	client := downloadClient()
	for to, good := range map[string]bool{"https://example.com/x": true, "http://example.com/x": false, "file:///etc/passwd": false} {
		at, _ := url.Parse(to)
		if err := client.CheckRedirect(&http.Request{URL: at}, make([]*http.Request, 1)); (err == nil) != good {
			t.Errorf("sent on to %s: %v", to, err)
		}
	}
	at, _ := url.Parse("https://example.com/x")
	if client.CheckRedirect(&http.Request{URL: at}, make([]*http.Request, 6)) == nil {
		t.Error("sent on without end")
	}
}

// versionsIn puts versions with these marks into dir, each with all the files it may have.
func versionsIn(t *testing.T, dir string, marks map[string]string) {
	t.Helper()
	signer := launchtest.NewSigner(t)
	for version, mark := range marks {
		in := filepath.Join(launch.VersionsDir(dir), version)
		release := signer.Release(t, version, "")
		release[launch.Program], release["before.json"], release["tried.1"] = nil, []byte(`{"node":"nd_`+version+`"}`), nil
		if mark != "" {
			release[mark] = nil
		}
		release.Write(t, in)
	}
}

func TestTidy(t *testing.T) {
	kept := func(running string, installed bool) string {
		dir := t.TempDir()
		versionsIn(t, dir, map[string]string{
			"0.1.0": "good", "0.2.0": "good", "0.2.1": "bad.exited", "0.2.2": "", "0.3.0": "good", "0.4.0": "bad.no_heartbeat", "0.5.0": "", "0.6.0": "good",
		})
		os.MkdirAll(filepath.Join(dir, stagedDir, "0.7.0"), 0o700)
		os.WriteFile(filepath.Join(dir, launch.VersionsDir(""), "notes"), nil, 0o600)
		program := filepath.Join(dir, "elsewhere")
		os.WriteFile(program, nil, 0o700)
		if !installed {
			program = filepath.Join(launch.VersionsDir(dir), running, launch.Program)
		}
		u := newUpdater(Options{Dir: dir, Version: running, Updates: Updates{Launcher: 1, Program: program}, Logf: t.Logf})
		if u.installed != installed {
			t.Errorf("%s from %s: installed is %v", running, program, u.installed)
		}
		if _, err := os.Stat(filepath.Join(dir, stagedDir)); !errors.Is(err, fs.ErrNotExist) {
			t.Errorf("what was staged is still there: %v", err)
		}
		var left []string
		folders, _ := os.ReadDir(launch.VersionsDir(dir))
		for _, folder := range folders {
			files, _ := os.ReadDir(filepath.Join(launch.VersionsDir(dir), folder.Name()))
			left = append(left, fmt.Sprintf("%s:%d", folder.Name(), len(files)))
		}
		return strings.Join(left, " ")
	}
	// 7 files each: 4 of the release, before.json, tried.1 and the mark. A failed one keeps 3.
	for _, c := range []struct {
		running   string
		installed bool
		want      string
	}{
		{"0.3.0", false, "0.2.0:7 0.3.0:7 0.4.0:3 0.6.0:7 notes:0"},
		{"0.3.0", true, "0.4.0:3 0.6.0:7 notes:0"},
		{"0.0.9", true, "0.1.0:7 0.2.0:7 0.2.1:3 0.3.0:7 0.4.0:3 0.6.0:7 notes:0"},
		{"1.0.0", true, "notes:0"},
	} {
		if got := kept(c.running, c.installed); got != c.want {
			t.Errorf("%s, installed %v: left %s, not %s", c.running, c.installed, got, c.want)
		}
	}
}

func TestStateFromBeforeAFailedSwitch(t *testing.T) {
	open := func(dir string, launcher int) (*Node, error) {
		return New(Options{Account: "https://account.example.com", Dir: dir, Port: 24443, Version: "0.2.0", Updates: Updates{Launcher: launcher}})
	}
	dir := t.TempDir()
	broken := []byte(`{"node":{"id":"nd_0123456789abcdef"}}`)
	put := func(name string, data []byte) {
		if err := os.WriteFile(filepath.Join(dir, name), data, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	put(stateFile, broken)
	if _, err := open(dir, 1); err == nil {
		t.Fatal("a state nobody can read is taken, with none to go back to")
	}
	versionsIn(t, dir, map[string]string{"0.1.0": "bad.exited", "0.3.0": "good"})
	if _, err := open(dir, 1); err == nil {
		t.Fatal("the state goes back to that of a switch that did not fail")
	}
	versionsIn(t, dir, map[string]string{"0.4.0": "bad.exited", "0.5.0": "bad.exited"})
	os.WriteFile(filepath.Join(launch.VersionsDir(dir), "0.5.0", beforeFile), []byte("{"), 0o600)
	if _, err := open(dir, 0); err == nil {
		t.Fatal("a node without a launcher goes back too")
	}
	n, err := open(dir, 1)
	if err != nil || n.state.Node != "nd_0.4.0" {
		t.Fatalf("%v", err)
	}
	// One that can be read stays, whatever failed.
	put(stateFile, []byte(`{"node":"nd_now"}`))
	if n, err = open(dir, 1); err != nil || n.state.Node != "nd_now" {
		t.Errorf("went back to %q, %v", n.state.Node, err)
	}
}
