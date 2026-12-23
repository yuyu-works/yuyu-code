package node

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/disk"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/launch"
	"github.com/yuyu-works/yuyu-code/services/relay/link"
)

const (
	// downloads is where releases come from. The account service names a version and never an
	// address, so whoever takes that service over cannot point nodes anywhere.
	downloads = "https://yuyu-code-download.anzhiyu.com/relay"
	// stagedDir holds a version that is downloaded and not switched to yet. The launcher does not
	// look there, so a restart in between changes nothing.
	stagedDir = "staged"
	// trashDir holds what is being deleted.
	trashDir = "trash"
	// beforeFile is the node's state from before it switched to the version it lies beside.
	beforeFile = "before.json"

	// spareDisk is the free space below which nothing is downloaded: the disk is the owner's.
	spareDisk = 100 << 20
	// fetchTimeout is for all of a version, and tryTimeout for its program to say what it is.
	fetchTimeout = 15 * time.Minute
	tryTimeout   = 30 * time.Second
	// lastRetry is the longest wait before a version that could not be had is tried again.
	lastRetry = 6 * time.Hour
)

// Why the version that the account service named is not ready.
const (
	notNewer     = "not_newer"
	failedBefore = "failed"
	noDownload   = "download"
	noSpace      = "no_space"
	badSignature = "signature"
	badChecksum  = "checksum"
	cannotRun    = "cannot_run"
	blocked      = "blocked"
)

// Updates is what a node needs to update itself. The zero value is for one that does not: it says
// nothing about updates in its heartbeats and takes no orders for them.
type Updates struct {
	// Launcher is the generation of the launcher that started this program, 0 for none.
	Launcher int
	// Off is set when the owner turned updates off, which the account service cannot change.
	Off bool
	// Heartbeat tells the launcher that the account service took a heartbeat.
	Heartbeat func()
	// Key is what releases must be signed with.
	Key launch.Key
	// Program is a path to the file this program runs from.
	Program string
}

// note is a version and what is the matter with it.
type note struct {
	Version string `json:"version"`
	Reason  string `json:"reason"`
}

// updaterReport is what a heartbeat says about updates.
type updaterReport struct {
	Launcher int    `json:"launcher"`
	Enabled  bool   `json:"enabled"`
	Trial    bool   `json:"trial,omitempty"`
	Ready    string `json:"ready,omitempty"`
	Failed   *note  `json:"failed,omitempty"`
	Problem  *note  `json:"problem,omitempty"`
}

// updater downloads the version the account service names and puts it where the launcher looks for
// it. When to do either is up to the account service. Its methods do nothing on nil.
type updater struct {
	Updates
	dir     string
	running launch.Version
	// installed is set when this program is the one that came with the launcher, and not one from dir.
	installed bool
	// proven is set once the launcher was found to have seen the running version work.
	proven     bool
	trash      trash
	from       string
	client     *http.Client
	logf       func(string, ...any)
	retryAfter time.Duration
	// ctx ends the download when the node stops, and busy waits for it.
	ctx  context.Context
	stop context.CancelFunc
	busy sync.WaitGroup

	mu sync.Mutex
	// named is the version of the last heartbeat's answer, "" for none, and change whether to switch
	// to it.
	named  string
	change bool
	// ready is the version in stagedDir, "" for none.
	ready string
	// problem is why named is not ready, "" while nothing is wrong.
	problem string
	// fetching is the version on its way, which cancel calls off.
	fetching string
	cancel   context.CancelFunc
	failures int
	retry    time.Time
}

// newUpdater tidies up after earlier versions; nil when no launcher started this program.
func newUpdater(opts Options) *updater {
	if opts.Updates.Launcher < 1 {
		return nil
	}
	u := &updater{Updates: opts.Updates, dir: opts.Dir, from: downloads, client: downloadClient(), logf: opts.Logf, retryAfter: opts.Timing.UpdateRetry}
	u.trash.dir = filepath.Join(u.dir, trashDir)
	u.ctx, u.stop = context.WithCancel(context.Background())
	if at, err := url.Parse(opts.Account); err == nil && link.Loopback(at.Hostname()) {
		// An account service on this computer is one under test, and brings its own releases.
		u.from = opts.Account + "/relay"
	}
	var release bool
	if u.running, release = launch.ParseVersion(opts.Version); !release {
		// No version is newer or older than this one, and the launcher starts no other.
		u.Off, u.installed = true, true
		return u
	}
	u.installed = !sameFile(u.Program, filepath.Join(launch.VersionsDir(u.dir), opts.Version, launch.Program))
	u.tidy()
	return u
}

func sameFile(a, b string) bool {
	one, err := os.Stat(a)
	if err != nil {
		return false
	}
	other, err := os.Stat(b)
	return err == nil && os.SameFile(one, other)
}

// tidy puts the versions away that nothing will start again. sweep deletes them once the node is up.
func (u *updater) tidy() {
	err := u.trash.put(filepath.Join(u.dir, stagedDir))
	versions, readErr := launch.Versions(u.dir)
	if errors.Is(readErr, launch.ErrCrowded) && u.installed {
		// The launcher looks at none of them any more.
		readErr = u.trash.put(launch.VersionsDir(u.dir))
	}
	err = errors.Join(err, readErr)
	kept := false
	for _, v := range versions {
		switch age := v.Version.Compare(u.running); {
		case age == 0 && !u.installed:
		case age > 0 && v.Bad != "":
			// Its marks keep it from being tried again, and it may hold the state to go back to.
			for _, name := range []string{launch.Sums, launch.Signature, launch.Archive(v.Version), launch.Program} {
				err = errors.Join(err, u.trash.put(filepath.Join(v.Dir, name)))
			}
		case age > 0 && v.Good:
			// The launcher could not start it just now. It may the next time.
		case age < 0 && v.Good && !kept && !u.installed:
			// The one to go back to. The launcher starts none that is older than its own.
			kept = true
		default:
			err = errors.Join(err, u.trash.put(v.Dir))
		}
	}
	if err != nil {
		u.logf("could not tidy up old versions: %v", err)
	}
}

// sweep deletes in the background what was put away.
func (u *updater) sweep() {
	if u != nil {
		u.busy.Go(func() { u.empty(u.ctx) })
	}
}

func (u *updater) empty(ctx context.Context) {
	if err := u.trash.empty(ctx); err != nil && ctx.Err() == nil {
		u.logf("could not delete everything that was put away: %v", err)
	}
}

// before is the state from before a switch to a version that failed, newest first; false for none.
func (u *updater) before() (State, bool) {
	if u == nil {
		return State{}, false
	}
	versions, _ := launch.Versions(u.dir)
	for _, v := range versions {
		if v.Bad == "" || v.Version.Compare(u.running) <= 0 {
			continue
		}
		var state State
		if data, err := os.ReadFile(filepath.Join(v.Dir, beforeFile)); err == nil && json.Unmarshal(data, &state) == nil {
			return state, true
		}
	}
	return State{}, false
}

// report is what the next heartbeat says.
func (u *updater) report() *updaterReport {
	if u == nil {
		return nil
	}
	r := &updaterReport{Launcher: u.Launcher, Enabled: !u.Off}
	versions, _ := launch.Versions(u.dir)
	r.Trial = u.onTrial(versions)
	for _, v := range versions {
		if v.Bad != "" && v.Version.Compare(u.running) > 0 {
			r.Failed = &note{v.Version.String(), v.Bad}
			break
		}
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	r.Ready = u.ready
	if u.problem != "" {
		r.Problem = &note{u.named, u.problem}
	}
	return r
}

// onTrial reports whether the launcher has yet to see the running version work. What cannot be read
// counts as such.
func (u *updater) onTrial(versions []launch.Installed) bool {
	for _, v := range versions {
		u.proven = u.proven || (v.Version == u.running && v.Good)
	}
	return !u.installed && !u.proven
}

// take follows the answer to a heartbeat. An order holds until the next answer, so one that names
// no version calls off what is not done yet.
func (u *updater) take(raw json.RawMessage) {
	if u == nil {
		return
	}
	u.Heartbeat()
	if u.Off {
		return
	}
	var order struct {
		Version string `json:"version"`
		Switch  bool   `json:"switch"`
	}
	if len(raw) > 0 && json.Unmarshal(raw, &order) != nil {
		order.Version = ""
	}
	versions, _ := launch.Versions(u.dir)
	if u.onTrial(versions) {
		// This version may have to give way itself.
		order.Version = ""
	}

	u.mu.Lock()
	defer u.mu.Unlock()
	if order.Version != u.named {
		u.named, u.problem, u.failures, u.retry = order.Version, "", 0, time.Time{}
	}
	u.change = order.Switch
	if u.fetching != "" {
		if u.fetching != u.named {
			// The next heartbeat goes on from there.
			u.cancel()
		}
		return
	}
	if u.named == "" || u.named == u.ready || time.Now().Before(u.retry) {
		return
	}
	version, ok := launch.ParseVersion(u.named)
	if !ok || version.Compare(u.running) < 0 {
		u.problem = notNewer
		return
	}
	if version == u.running {
		return
	}
	for _, v := range versions {
		if v.Version == version && v.Bad != "" {
			u.problem = failedBefore
			return
		}
	}
	ctx, cancel := context.WithTimeout(u.ctx, fetchTimeout)
	u.ready, u.fetching, u.cancel = "", u.named, cancel
	u.busy.Go(func() { u.fetch(ctx, version) })
}

func (u *updater) fetch(ctx context.Context, version launch.Version) {
	u.logf("downloading %s", version)
	err := u.stage(ctx, version)
	u.mu.Lock()
	defer u.mu.Unlock()
	calledOff := errors.Is(ctx.Err(), context.Canceled)
	u.cancel()
	u.fetching = ""
	switch {
	case calledOff:
	case err != nil:
		u.failed(err)
	default:
		u.ready, u.problem, u.failures = version.String(), "", 0
		u.logf("%s is ready; the account service says when to switch", version)
	}
}

// failed notes why the named version is not ready and when to try again. Runs with u.mu held.
func (u *updater) failed(err error) {
	wait := min(u.retryAfter<<min(u.failures, 16), lastRetry)
	u.failures++
	u.problem, u.retry = reason(err), time.Now().Add(wait)
	u.logf("%s is not ready, trying again in %v: %v", u.named, wait, err)
}

type downloadError struct{ error }

func (e *downloadError) Unwrap() error { return e.error }

var (
	errNoSpace = errors.New("there is too little free space")
	errBlocked = errors.New("the launcher would not come to it")
)

func reason(err error) string {
	var download *downloadError
	switch {
	case errors.Is(err, errNoSpace), errors.Is(err, syscall.ENOSPC), errors.Is(err, syscall.EDQUOT):
		return noSpace
	case errors.Is(err, launch.ErrSignature):
		return badSignature
	case errors.Is(err, launch.ErrChecksum):
		return badChecksum
	case errors.Is(err, errBlocked):
		return blocked
	case errors.As(err, &download):
		return noDownload
	}
	return cannotRun
}

// stage downloads a version and returns once the launcher would take it.
func (u *updater) stage(ctx context.Context, v launch.Version) error {
	staged := filepath.Join(u.dir, stagedDir)
	err := u.clear()
	if err == nil {
		err = u.trash.put(staged)
	}
	// What was put away takes room until it is deleted. The next try may need it too.
	u.empty(ctx)
	if err != nil {
		return err
	}
	dir := filepath.Join(staged, v.String())
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if free, err := disk.Free(dir); err == nil && free < spareDisk {
		return errNoSpace
	}
	get := func(name string, limit int64) error {
		return u.get(ctx, u.from+"/download/v"+v.String()+"/"+name, filepath.Join(dir, name), limit)
	}
	if err := get(launch.Sums, launch.MaxSums); err != nil {
		return err
	}
	if err := get(launch.Signature, launch.MaxSignature); err != nil {
		return err
	}
	if _, err := u.Key.Check(dir, v); err != nil {
		return err
	}
	if err := get(launch.Archive(v), launch.MaxArchive); err != nil {
		return err
	}
	if err := u.Key.Unpack(dir, v); err != nil {
		return err
	}
	return u.try(ctx, dir, v)
}

// try starts the program as the launcher will and has it say its version.
func (u *updater) try(ctx context.Context, dir string, v launch.Version) error {
	program, err := u.Key.Open(dir, v)
	if err != nil {
		return err
	}
	defer program.Close()
	ctx, cancel := context.WithTimeout(ctx, tryTimeout)
	defer cancel()
	command := program.Command(ctx, nil, "version")
	command.Env = []string{}
	said, err := command.Output()
	if err != nil {
		return fmt.Errorf("it does not run on this computer: %w", err)
	}
	if strings.TrimSpace(string(said)) != v.String() {
		return errors.New("it says it is another version")
	}
	return nil
}

func downloadClient() *http.Client {
	return &http.Client{
		Transport: &http.Transport{
			DialContext:           (&net.Dialer{Timeout: 10 * time.Second}).DialContext,
			TLSHandshakeTimeout:   10 * time.Second,
			ResponseHeaderTimeout: 30 * time.Second,
			DisableKeepAlives:     true,
		},
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if req.URL.Scheme != "https" || len(via) > 5 {
				return errors.New("sent on to where no release is")
			}
			return nil
		},
	}
}

// get downloads a file of a release, on disk for good.
func (u *updater) get(ctx context.Context, from, to string, limit int64) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, from, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "yuyu-relay/"+u.running.String())
	res, err := u.client.Do(req)
	if err != nil {
		return &downloadError{err}
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return &downloadError{fmt.Errorf("%s answered %d", from, res.StatusCode)}
	}
	file, err := os.OpenFile(to, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	n, err := io.Copy(file, io.LimitReader(res.Body, limit+1))
	if err != nil {
		err = &downloadError{err}
	} else if n > limit {
		err = &downloadError{fmt.Errorf("%s is too large", from)}
	}
	if err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	return err
}

// clear makes sure that the launcher will look at the versions folder with one more version in it.
// Where it would not, a switch would only send clients away and lead back to the version that came
// with the launcher, time and again. When that is the one running, it needs nothing in the folder.
func (u *updater) clear() error {
	versions := launch.VersionsDir(u.dir)
	err := makeFolder(versions)
	if err == nil {
		err = launch.Room(u.dir)
	}
	if errors.Is(err, launch.ErrCrowded) && u.installed {
		if err = u.trash.put(versions); err == nil {
			err = makeFolder(versions)
		}
	}
	if err == nil {
		// The last step of a switch, with an empty file.
		const probe = "probe"
		err = store{u.dir}.write(filepath.Join(launch.VersionsDir(""), probe), nil)
		if err == nil {
			err = os.Remove(filepath.Join(versions, probe))
		}
	}
	if err != nil {
		return fmt.Errorf("%w: %w", errBlocked, err)
	}
	return nil
}

// makeFirst puts away what the launcher would come to before the version that is ready. It could not
// start any of that, or this program would not be running.
func (u *updater) makeFirst() error {
	ready, _ := launch.ParseVersion(u.ready)
	away := []string{filepath.Join(launch.VersionsDir(u.dir), u.ready)}
	versions, _ := launch.Versions(u.dir)
	for _, v := range versions {
		if v.Bad == "" && v.Version.Compare(ready) > 0 {
			away = append(away, v.Dir)
		}
	}
	for _, path := range away {
		if err := u.trash.put(path); err != nil {
			return fmt.Errorf("%w: %w", errBlocked, err)
		}
	}
	return nil
}

// due reports whether the last heartbeat's answer asked for a switch to the version that is ready.
// It says so once for each answer: a version that starts while the account service is out of reach
// would be taken for one that does not work.
func (u *updater) due() bool {
	if u == nil {
		return false
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	change := u.change
	u.change = false
	if !change || u.ready == "" || u.ready != u.named {
		return false
	}
	// Whatever is in the way shows before clients are sent away.
	err := u.clear()
	if err == nil {
		err = u.makeFirst()
	}
	if err != nil {
		u.ready = ""
		u.failed(err)
	}
	return err == nil
}

// commit puts the version that is ready where the launcher looks, with the state that save writes
// beside it. The rename comes last: whatever ends this program earlier leaves its version in place.
func (u *updater) commit(save func() error) error {
	u.mu.Lock()
	defer u.mu.Unlock()
	err := func() error {
		if err := save(); err != nil {
			return err
		}
		state, err := os.ReadFile(filepath.Join(u.dir, stateFile))
		if err != nil {
			return err
		}
		staged := filepath.Join(u.dir, stagedDir, u.ready)
		if err := (store{staged}).write(beforeFile, state); err != nil {
			return err
		}
		versions := launch.VersionsDir(u.dir)
		for _, dir := range []string{staged, versions, u.dir} {
			if err := launch.SyncDir(dir); err != nil {
				return err
			}
		}
		if err := os.Rename(staged, filepath.Join(versions, u.ready)); err != nil {
			return err
		}
		if err := launch.SyncDir(versions); err != nil {
			u.logf("the switch may not outlast a power cut: %v", err)
		}
		return nil
	}()
	if err != nil {
		u.ready = ""
		u.failed(err)
	}
	return err
}

// close calls off a download and waits for its end.
func (u *updater) close() {
	if u != nil {
		u.stop()
		u.busy.Wait()
	}
}
