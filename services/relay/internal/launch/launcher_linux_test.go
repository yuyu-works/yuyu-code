package launch

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/launch/launchtest"
)

// The programs of these tests are shell scripts, which append what they do to $OUT.
const (
	says = "#!/bin/sh\ntrap 'exit 0' TERM\necho \"$0 $YUYU_NODE_LAUNCHER\" >>\"$OUT\"\n"
	// beats reports a heartbeat and runs until it is told to stop.
	beats = "echo heartbeat >&3\nwhile :; do sleep 0.02; done\n"
)

// computer is a node's folders: a launcher that came with 0.2.0, and versions put beside it.
type computer struct {
	t      *testing.T
	signer *launchtest.Signer
	stop   chan os.Signal
	out    string
	Launcher
}

func newComputer(t *testing.T) *computer {
	t.Helper()
	signer, key := testKey(t)
	dir := t.TempDir()
	c := &computer{t: t, signer: signer, stop: make(chan os.Signal, 1), out: filepath.Join(dir, "out")}
	c.Launcher = Launcher{
		Bundled: filepath.Join(dir, "bin", Program), Version: "0.2.0", Data: filepath.Join(dir, "data"), Key: key, Stop: c.stop,
		Logf:           func(format string, args ...any) { t.Logf(format, args...) },
		firstHeartbeat: time.Minute, proven: time.Minute, patience: time.Minute,
	}
	t.Setenv("OUT", c.out)
	os.MkdirAll(filepath.Dir(c.Bundled), 0o755)
	c.write(c.Bundled, says+"echo bundled >>\"$OUT\"\nexit 3\n")
	return c
}

func (c *computer) write(path, content string) {
	c.t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o755); err != nil {
		c.t.Fatal(err)
	}
}

// add puts a version in the versions folder, with these marks.
func (c *computer) add(v, script string, marks ...string) string {
	c.t.Helper()
	dir := filepath.Join(VersionsDir(c.Data), v)
	c.signer.Release(c.t, v, says+script).Write(c.t, dir)
	if err := c.Key.Unpack(dir, version(c.t, v)); err != nil {
		c.t.Fatal(err)
	}
	for _, mark := range marks {
		c.write(filepath.Join(dir, mark), "")
	}
	return dir
}

// ran is what the programs wrote since the last call.
func (c *computer) ran() string {
	data, _ := os.ReadFile(c.out)
	os.Remove(c.out)
	return string(data)
}

func marks(dir string) string {
	var found []string
	files, _ := os.ReadDir(dir)
	for _, file := range files {
		if name := file.Name(); name == markGood || strings.HasPrefix(name, markBad) || strings.HasPrefix(name, markTried) {
			found = append(found, name)
		}
	}
	return strings.Join(found, " ")
}

func (c *computer) expect(what string, status, want int, ran string) {
	c.t.Helper()
	if status != want {
		c.t.Errorf("%s: exit status %d, not %d", what, status, want)
	}
	if got := c.ran(); !strings.Contains(got, ran) || (ran == "") != (got == "") {
		c.t.Errorf("%s: %q ran, not %q", what, got, ran)
	}
}

// runUntil runs the launcher, and tells it to stop once cond holds.
func (c *computer) runUntil(what string, cond func() bool) int {
	c.t.Helper()
	status := make(chan int, 1)
	go func() { status <- c.Run() }()
	deadline := time.After(20 * time.Second)
	for !cond() {
		select {
		case got := <-status:
			c.t.Fatalf("it ended with %d before %s", got, what)
		case <-deadline:
			c.t.Fatalf("waited too long for %s", what)
		case <-time.After(5 * time.Millisecond):
		}
	}
	c.stop <- syscall.SIGTERM
	select {
	case got := <-status:
		return got
	case <-time.After(20 * time.Second):
		c.t.Fatal("it did not stop")
		return 0
	}
}

func (c *computer) hasRun() bool { data, _ := os.ReadFile(c.out); return len(data) > 0 }

func TestPicksAVersion(t *testing.T) {
	c := newComputer(t)
	c.expect("nothing else there", c.Run(), 3, "/bin/"+Program+" 1\nbundled\n")

	c.add("0.1.9", "echo older >>\"$OUT\"\n", "good")
	c.add("0.2.0", "echo same >>\"$OUT\"\n", "good")
	c.expect("nothing newer", c.Run(), 3, "bundled")

	c.add("0.2.1", "echo 0.2.1 >>\"$OUT\"\nexit 4\n", "good")
	c.add("0.10.0", "echo 0.10.0 >>\"$OUT\"\nexit 5\n", "tried.1", "good")
	c.add("0.9.0", "echo 0.9.0 >>\"$OUT\"\nexit 6\n", "good")
	c.add("0.11.0", "echo 0.11.0 >>\"$OUT\"\n", "tried.1", "bad."+Exited)
	os.MkdirAll(filepath.Join(VersionsDir(c.Data), "0.12.0-beta.1"), 0o700)
	os.MkdirAll(filepath.Join(VersionsDir(c.Data), "junk"), 0o700)
	os.WriteFile(filepath.Join(VersionsDir(c.Data), "0.13.0"), nil, 0o600)
	c.expect("newer ones", c.Run(), 5, "/proc/self/fd/4 1\n0.10.0\n")

	c.Version = "dev"
	c.expect("a launcher of no release", c.Run(), 3, "bundled")
}

func TestPassesOnHowItEnded(t *testing.T) {
	c := newComputer(t)
	for script, want := range map[string]int{"exit 0": 0, "exit 78": StoppedForGood, "kill -9 $$": 137} {
		c.write(c.Bundled, "#!/bin/sh\n"+script+"\n")
		if got := c.Run(); got != want {
			t.Errorf("%s: exit status %d, not %d", script, got, want)
		}
	}
	os.Remove(c.Bundled)
	if got := c.Run(); got != 1 {
		t.Errorf("no program: exit status %d", got)
	}
	c.write(c.Bundled, says+beats)
	c.expect("told to stop", c.runUntil("it to run", c.hasRun), 0, Program+" 1\n")
}

func TestANewVersionProvesItself(t *testing.T) {
	c := newComputer(t)
	dir := c.add("0.3.0", beats)
	c.proven = 100 * time.Millisecond
	if got := c.runUntil("the version to prove itself", func() bool { return marks(dir) == "good" }); got != 0 {
		t.Errorf("exit status %d", got)
	}
	// From now on it may end as often as it likes.
	for range tries + 1 {
		c.ran()
		if got := c.runUntil("it to run", c.hasRun); got != 0 || marks(dir) != "good" {
			t.Fatalf("exit status %d, marks %s", got, marks(dir))
		}
	}
}

func TestStoppingIsNoTry(t *testing.T) {
	c := newComputer(t)
	dir := c.add("0.3.0", beats)
	for range tries + 2 {
		c.ran()
		if got := c.runUntil("it to run", c.hasRun); got != 0 || marks(dir) != "" {
			t.Fatalf("exit status %d, marks %q", got, marks(dir))
		}
	}
}

func TestGoesBackWithoutHeartbeats(t *testing.T) {
	c := newComputer(t)
	c.add("0.2.1", "exit 4\n", "good")
	dir := c.add("0.3.0", "while :; do sleep 0.02; done\n")
	c.firstHeartbeat = 50 * time.Millisecond
	c.expect("a silent version", c.Run(), 1, "/proc/self/fd/4")
	if marks(dir) != "bad."+NoHeartbeat {
		t.Errorf("marks %q", marks(dir))
	}
	c.expect("after it", c.Run(), 4, "/proc/self/fd/4")

	// One that does not stop when it is told to.
	dir = c.add("0.4.0", "trap '' TERM\nwhile :; do sleep 0.02; done\n")
	c.patience = 50 * time.Millisecond
	c.expect("a stubborn version", c.Run(), 1, "/proc/self/fd/4")
	if marks(dir) != "bad."+NoHeartbeat {
		t.Errorf("marks %q", marks(dir))
	}
}

func TestGoesBackAfterThreeExits(t *testing.T) {
	c := newComputer(t)
	dir := c.add("0.3.0", "echo heartbeat >&3\nexit 7\n")
	c.expect("first", c.Run(), 7, "/proc/self/fd/4")
	c.expect("second", c.Run(), 7, "/proc/self/fd/4")
	if marks(dir) != "tried.1 tried.2" {
		t.Errorf("marks %q", marks(dir))
	}
	c.expect("third", c.Run(), 1, "/proc/self/fd/4")
	if marks(dir) != "bad.exited tried.1 tried.2" {
		t.Errorf("marks %q", marks(dir))
	}
	c.expect("fourth", c.Run(), 3, "bundled")

	// The computer lost its power in the third try, so nothing noted how that ended.
	dir = c.add("0.4.0", "echo heartbeat >&3\nexit 7\n", "tried.1", "tried.2", "tried.3")
	c.expect("after a power cut", c.Run(), 3, "bundled")
	if marks(dir) != "bad.exited tried.1 tried.2" {
		t.Errorf("marks %q", marks(dir))
	}
}

func TestGoesBackFromOneThatStopsForGood(t *testing.T) {
	c := newComputer(t)
	dir := c.add("0.3.0", "exit 78\n")
	// 78 would have the service stay down.
	c.expect("a version that gives up", c.Run(), 1, "/proc/self/fd/4")
	if marks(dir) != "bad."+Stopped {
		t.Errorf("marks %q", marks(dir))
	}
	c.expect("after it", c.Run(), 3, "bundled")
}

func TestStartsOnlyWhatWasSigned(t *testing.T) {
	c := newComputer(t)
	other := launchtest.NewSigner(t)
	for name, spoil := range map[string]func(dir string){
		"a changed program":  func(dir string) { c.write(filepath.Join(dir, Program), says+"echo evil >>\"$OUT\"\n") },
		"a program added to": func(dir string) { c.write(filepath.Join(dir, Program), says+"echo 0.3.0 >>\"$OUT\"\n\n") },
		"no program":         func(dir string) { os.Remove(filepath.Join(dir, Program)) },
		"an empty program":   func(dir string) { c.write(filepath.Join(dir, Program), "") },
		"a program and its archive": func(dir string) {
			evil := says + "echo evil >>\"$OUT\"\n"
			archive := c.signer.Release(t, "0.3.0", evil)[launchtest.ArchiveName("0.3.0")]
			c.write(filepath.Join(dir, launchtest.ArchiveName("0.3.0")), string(archive))
			c.write(filepath.Join(dir, Program), evil)
		},
		"another's signature": func(dir string) { other.Release(t, "0.3.0", says+"echo 0.3.0 >>\"$OUT\"\n").Write(t, dir) },
		"no signature":        func(dir string) { os.Remove(filepath.Join(dir, Signature)) },
		"an older version": func(dir string) {
			old := c.signer.Release(t, "0.2.1", says)
			old[launchtest.ArchiveName("0.3.0")] = old[launchtest.ArchiveName("0.2.1")]
			old.Write(t, dir)
			c.write(filepath.Join(dir, Program), says)
		},
		"a link to the program": func(dir string) {
			os.Rename(filepath.Join(dir, Program), filepath.Join(dir, "elsewhere"))
			os.Symlink("elsewhere", filepath.Join(dir, Program))
		},
		"a pipe in its place": func(dir string) {
			os.Remove(filepath.Join(dir, Program))
			syscall.Mkfifo(filepath.Join(dir, Program), 0o700)
		},
		"a pipe as the list": func(dir string) {
			os.Remove(filepath.Join(dir, Sums))
			syscall.Mkfifo(filepath.Join(dir, Sums), 0o600)
		},
	} {
		dir := c.add("0.3.0", "echo 0.3.0 >>\"$OUT\"\n")
		spoil(dir)
		c.expect(name, c.Run(), 3, "/bin/"+Program+" 1\nbundled\n")
		if marks(dir) != "bad."+NotStarted {
			t.Errorf("%s: marks %q", name, marks(dir))
		}
		os.RemoveAll(dir)
	}

	// One that worked before is passed over and not judged, as it may be the disk that failed.
	dir := c.add("0.3.0", "echo 0.3.0 >>\"$OUT\"\n", "good")
	c.write(filepath.Join(dir, Program), "x")
	c.expect("a good one that broke", c.Run(), 3, "bundled")
	if marks(dir) != "good" {
		t.Errorf("marks %q", marks(dir))
	}
}

func TestGoesBackFromOneThatCannotStart(t *testing.T) {
	c := newComputer(t)
	dir := filepath.Join(VersionsDir(c.Data), "0.3.0")
	c.signer.Release(t, "0.3.0", "#!/nonexistent/sh\n").Write(t, dir)
	if err := c.Key.Unpack(dir, version(t, "0.3.0")); err != nil {
		t.Fatal(err)
	}
	c.expect("a program that does not run here", c.Run(), 3, "bundled")
	if marks(dir) != "bad."+NotStarted {
		t.Errorf("marks %q", marks(dir))
	}
}

func TestATryThatCannotBeNoted(t *testing.T) {
	c := newComputer(t)
	dir := c.add("0.3.0", "echo 0.3.0 >>\"$OUT\"\n")
	os.Chmod(dir, 0o500)
	defer os.Chmod(dir, 0o700)
	if os.Getuid() == 0 {
		c.lookAsNobody()
	}
	c.expect("a disk that takes nothing", c.Run(), 3, "bundled")
	if versions, err := Versions(c.Data); err != nil || len(versions) != 1 || versions[0].tried != 0 || versions[0].Bad != "" {
		t.Errorf("it is left as %+v, %v", versions, err)
	}
}

// lookAsNobody has the rest of a test that root runs go by the modes of files, which do not bind
// root. That is up to the thread, and what it starts is root's again.
func (c *computer) lookAsNobody() {
	c.t.Helper()
	const nobody = 65534
	home := filepath.Dir(c.Data)
	err := filepath.WalkDir(home, func(path string, _ os.DirEntry, err error) error {
		return errors.Join(err, os.Lchown(path, nobody, nobody))
	})
	if err != nil {
		c.t.Fatal(err)
	}
	// The folders above may let nobody through.
	c.t.Chdir(home)
	c.Data, c.Bundled, c.out = "data", filepath.Join("bin", Program), "out"
	runtime.LockOSThread()
	if err := syscall.Setfsuid(nobody); err != nil {
		c.t.Fatal(err)
	}
	c.t.Cleanup(func() {
		syscall.Setfsuid(0)
		runtime.UnlockOSThread()
	})
}

// Whatever the node's user puts there, the program that came with the launcher starts, and soon.
func TestAStuffedFolderIsLeftAlone(t *testing.T) {
	c := newComputer(t)
	dir := c.add("0.3.0", "echo 0.3.0 >>\"$OUT\"\nexit 4\n", "good")
	// Not taken instead when 0.3.0 alone is stuffed: only the program that came with the launcher
	// clears that away.
	c.add("0.2.5", "echo 0.2.5 >>\"$OUT\"\nexit 5\n", "good")
	var said []string
	c.Logf = func(format string, args ...any) { said = append(said, fmt.Sprintf(format, args...)) }
	leftAlone := func(what string) {
		t.Helper()
		said = nil
		c.expect(what, c.Run(), 3, "bundled")
		if len(said) != 2 {
			t.Errorf("%s: %d lines in the log: %q", what, len(said), said)
		}
	}
	for what, folder := range map[string]string{"versions": VersionsDir(c.Data), "a version": dir} {
		names, _ := os.ReadDir(folder)
		for i := len(names); i < 64; i++ {
			c.write(filepath.Join(folder, strconv.Itoa(i)), "")
		}
		c.expect("as many names in "+what+" as there may be", c.Run(), 4, "0.3.0")
		c.write(filepath.Join(folder, "one more"), "")
		leftAlone("one more in " + what)
		os.Remove(filepath.Join(folder, "one more"))

		// Many file systems keep a folder as large as it ever was, and read all of it.
		for i := range 400 {
			os.Remove(filepath.Join(folder, strconv.Itoa(i)))
			c.write(filepath.Join(folder, strings.Repeat("x", 200)+strconv.Itoa(i)), "")
		}
		for i := range 400 {
			os.Remove(filepath.Join(folder, strings.Repeat("x", 200)+strconv.Itoa(i)))
		}
		if info, err := os.Stat(folder); err != nil || info.Size() > 64<<10 {
			leftAlone("much more once in " + what)
			// A new one takes its place.
			os.Rename(folder, folder+".old")
			os.CopyFS(folder, os.DirFS(folder+".old"))
			os.RemoveAll(folder + ".old")
		}
		c.expect("what is left in "+what, c.Run(), 4, "0.3.0")
	}

	versions := VersionsDir(c.Data)
	os.Rename(versions, versions+".real")
	for what, put := range map[string]func() error{
		"a file": func() error { return os.WriteFile(versions, nil, 0o600) },
		"a pipe": func() error { return syscall.Mkfifo(versions, 0o600) },
		"a link": func() error { return os.Symlink("versions.real", versions) },
	} {
		if err := put(); err != nil {
			t.Fatal(err)
		}
		leftAlone(what + " in its place")
		os.Remove(versions)
	}
}

func TestOneStartLooksIntoAFewVersions(t *testing.T) {
	c := newComputer(t)
	var dirs []string
	for _, v := range []string{"0.6.0", "0.5.0", "0.4.0", "0.3.0"} {
		dir := c.add(v, "echo "+v+" >>\"$OUT\"\n")
		c.write(filepath.Join(dir, Program), "x")
		dirs = append(dirs, dir)
	}
	c.expect("broken versions", c.Run(), 3, "bundled")
	for i, dir := range dirs {
		want := "bad." + NotStarted
		if i == 3 {
			want = ""
		}
		if marks(dir) != want {
			t.Errorf("%s: marks %q, not %q", dir, marks(dir), want)
		}
	}
	c.expect("the start after that", c.Run(), 3, "bundled")
	if marks(dirs[3]) != "bad."+NotStarted {
		t.Errorf("the last one has marks %q", marks(dirs[3]))
	}
}

// Whoever can write in the data folder cannot get another program started than the one checked.
func TestNothingChangesBetweenCheckAndStart(t *testing.T) {
	c := newComputer(t)
	v := version(t, "0.3.0")
	dir := c.add("0.3.0", "echo checked >>\"$OUT\"\n")
	path := filepath.Join(dir, Program)

	writer, err := os.OpenFile(path, os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if program, err := c.Key.Open(dir, v); err == nil {
		program.Close()
		t.Error("a program that is open for writing is taken")
	}
	writer.Close()

	program, err := c.Key.Open(dir, v)
	if err != nil {
		t.Fatal(err)
	}
	c.write(path+".new", says+"echo swapped >>\"$OUT\"\n")
	if err := os.Rename(path+".new", path); err != nil {
		t.Fatal(err)
	}
	if err := program.Command(context.Background(), nil).Run(); err != nil {
		t.Fatal(err)
	}
	if got := c.ran(); !strings.Contains(got, "checked") || !program.Unchanged() {
		t.Errorf("%q ran, unchanged %v", got, program.Unchanged())
	}
	program.Close()

	// A program that got the lease could take it back after it was lost, and pass for unchanged.
	dir = c.add("0.3.1", "cat /proc/$$/fdinfo/3 >>\"$OUT\"\n")
	if program, err = c.Key.Open(dir, version(t, "0.3.1")); err != nil {
		t.Fatal(err)
	}
	if own, err := os.ReadFile(fmt.Sprintf("/proc/self/fdinfo/%d", program.file.Fd())); err != nil || !strings.Contains(string(own), "LEASE") {
		t.Errorf("no lease to see: %s, %v", own, err)
	}
	if err := program.Command(context.Background(), nil).Run(); err != nil {
		t.Fatal(err)
	}
	if got := c.ran(); !strings.Contains(got, "flags:") || strings.Contains(got, "LEASE") {
		t.Errorf("the program has the lease: %s", got)
	}
	program.Close()

	dir = c.add("0.4.0", "sleep 0.2\necho 0.4.0 >>\"$OUT\"\n")
	if program, err = c.Key.Open(dir, version(t, "0.4.0")); err != nil {
		t.Fatal(err)
	}
	defer program.Close()
	if _, err := os.OpenFile(filepath.Join(dir, Program), os.O_WRONLY|syscall.O_NONBLOCK, 0); !errors.Is(err, syscall.EWOULDBLOCK) {
		t.Errorf("opened for writing while held: %v", err)
	}
	if program.Unchanged() {
		t.Error("that went unnoticed")
	}
}

func TestAProgramOpenedForWritingWhileItStartsIsKilled(t *testing.T) {
	c := newComputer(t)
	dir := c.add("0.3.0", beats)
	program, err := c.Key.Open(dir, version(t, "0.3.0"))
	if err != nil {
		t.Fatal(err)
	}
	defer program.Close()
	os.OpenFile(filepath.Join(dir, Program), os.O_WRONLY|syscall.O_NONBLOCK, 0)
	if _, err := c.watch(program, nil); !errors.Is(err, errChanged) {
		t.Errorf("it runs: %v", err)
	}
}

// The test program stands in for the node's when ATTACH is set, as Attach takes descriptors 3 and 4
// for the launcher's.
func TestMain(m *testing.M) {
	if os.Getenv("ATTACH") == "" {
		os.Exit(m.Run())
	}
	generation, heartbeat := Attach()
	for range 3 {
		// A file that nobody holds closes its descriptor some time after this.
		runtime.GC()
		time.Sleep(10 * time.Millisecond)
	}
	heartbeat()
	inherited, err := exec.Command("sh", "-c", "for fd in 3 4; do (: >&$fd) 2>&- && echo $fd; done; :").Output()
	fmt.Printf("%d %q %v", generation, inherited, err)
}

func TestAttach(t *testing.T) {
	heartbeats, pipe, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer heartbeats.Close()
	file, err := os.Open(os.DevNull)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	for _, c := range []struct {
		name, generation string
		third            *os.File
		want             string
	}{
		{"a launcher", "1", pipe, `1 "" <nil>`},
		{"a later one", "2", pipe, `2 "" <nil>`},
		{"none", "", pipe, `0 "3\n4\n" <nil>`},
		{"a variable that somebody set", "1", file, `0 "3\n4\n" <nil>`},
	} {
		program := exec.Command(os.Args[0])
		program.Env = append(os.Environ(), "ATTACH=1", Environment+"="+c.generation)
		program.ExtraFiles = []*os.File{c.third, file}
		if said, err := program.CombinedOutput(); err != nil || string(said) != c.want {
			t.Errorf("%s: %q, %v, not %q", c.name, said, err, c.want)
		}
	}
	pipe.Close()
	if heard, err := io.ReadAll(heartbeats); err != nil || string(heard) != "heartbeat\nheartbeat\n" {
		t.Errorf("the launcher hears %q, %v", heard, err)
	}
}
