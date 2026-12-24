package node

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/launch"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/launch/launchtest"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/node/fakeapi"
)

// shelf serves releases as the download service does.
type shelf struct {
	signer *launchtest.Signer
	key    launch.Key
	beats  atomic.Int64

	mu    sync.Mutex
	files map[string][]byte
	asked []string
	// cut has an archive end halfway.
	cut bool
}

func (s *shelf) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	s.mu.Lock()
	content, ok := s.files[req.URL.Path]
	s.asked = append(s.asked, req.URL.Path)
	cut := s.cut && strings.HasSuffix(req.URL.Path, ".tar.gz")
	s.mu.Unlock()
	if !ok {
		http.NotFound(w, req)
		return
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(content)))
	if cut {
		content = content[:len(content)/2]
	}
	w.Write(content)
}

func (s *shelf) set(change func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	change()
}

// put publishes a release under a version, which is its own but for one that lies.
func (s *shelf) put(version string, release launchtest.Release) {
	s.set(func() {
		for name, content := range release {
			s.files["/relay/download/v"+version+"/"+name] = content
		}
	})
}

func says(version string) string { return "#!/bin/sh\n[ \"$1\" = version ] && echo " + version + "\n" }

// updating makes w's node one that a launcher started.
func (w *world) updating() *shelf {
	w.t.Helper()
	s := &shelf{signer: launchtest.NewSigner(w.t), files: map[string][]byte{}}
	var err error
	if s.key, err = launch.ParseKey(s.signer.Public); err != nil {
		w.t.Fatal(err)
	}
	w.updates = Updates{Launcher: 1, Heartbeat: func() { s.beats.Add(1) }, Key: s.key}
	w.releases = s
	w.timing.UpdateRetry = time.Hour
	return s
}

// said is what the last heartbeat said about updates.
func (w *world) said() string { return string(w.api.Update(nodeID, nil).Updater) }

func (w *world) order(version string, change bool) {
	w.api.Update(nodeID, func(n *fakeapi.Node) {
		n.Update = map[string]any{"version": version, "switch": change}
	})
}

// beat waits until the node has followed the answers to some more heartbeats.
func (w *world) beat() {
	w.t.Helper()
	from := w.api.Update(nodeID, nil).Beats
	wait(w.t, "more heartbeats", func() bool { return w.api.Update(nodeID, nil).Beats >= from+3 })
}

func (w *world) waitSaid(what, want string) {
	w.t.Helper()
	last := ""
	defer func() {
		if w.t.Failed() {
			w.t.Logf("the last heartbeat said %s\n%s", last, w.log)
		}
	}()
	wait(w.t, what, func() bool { last = w.said(); return last == want })
}

func (w *world) waitOver() {
	w.t.Helper()
	select {
	case <-w.over:
	case <-time.After(10 * time.Second):
		w.t.Fatalf("the node goes on\n%s", w.log)
	}
}

func (w *world) isOver() bool {
	select {
	case <-w.over:
		return true
	default:
		return false
	}
}

// names lists what is under a folder of the data folder.
func (w *world) names(parts ...string) string {
	dir := filepath.Join(append([]string{w.dir}, parts...)...)
	var names []string
	filepath.WalkDir(dir, func(path string, entry os.DirEntry, err error) error {
		if err == nil && path != dir {
			name, _ := filepath.Rel(dir, path)
			names = append(names, name)
		}
		return nil
	})
	return strings.Join(names, " ")
}

const idle = `{"launcher":1,"enabled":true}`

func TestUpdateWaitsForTheWordToSwitch(t *testing.T) {
	w := newWorld(t, "sponsor")
	shelf := w.updating()
	shelf.put("0.3.0", shelf.signer.Release(t, "0.3.0", says("0.3.0")))
	// So long that only clients that left can end it.
	w.timing.Leave = time.Hour
	_, stop := w.joined()
	host, device, accept := w.pair(w.api.Token(region, "alice"), w.api.Token(region, "alice"))
	w.waitSaid("a node without orders", idle)
	if shelf.beats.Load() == 0 {
		t.Error("the launcher hears of no heartbeats")
	}

	w.order("0.3.0", false)
	w.waitSaid("the version to be ready", `{"launcher":1,"enabled":true,"ready":"0.3.0"}`)
	w.beat()
	if got := w.names("versions"); got != "" || !w.taking() {
		t.Errorf("it went ahead without the word: %s", got)
	}
	w.pass(accept, device, 1000)

	w.order("0.3.0", true)
	for name, conn := range map[string]*websocket.Conn{"computer": host, "device": device} {
		if got, err := w.read(conn); err != nil || got != `{"type":"drain"}` {
			t.Errorf("the %s got %q, %v", name, got, err)
		}
	}
	if w.taking() {
		t.Error("it takes new clients")
	}
	w.pass(accept, device, 1000)
	if got := w.names("versions"); got != "" || w.isOver() {
		t.Errorf("it did not wait for its clients: %s", got)
	}
	device.Close(websocket.StatusNormalClosure, "")
	host.Close(websocket.StatusNormalClosure, "")
	w.waitOver()
	if err := stop(); err != nil {
		t.Errorf("it ended with %v", err)
	}

	folder := filepath.Join(w.dir, "versions", "0.3.0")
	if got := w.names("versions"); got != "0.3.0 0.3.0/SHA256SUMS 0.3.0/SHA256SUMS.sig 0.3.0/before.json 0.3.0/yuyu-relay 0.3.0/"+launchtest.ArchiveName("0.3.0") {
		t.Errorf("versions holds %s", got)
	}
	if got := w.names("staged"); got != "" {
		t.Errorf("staged holds %s", got)
	}
	version, _ := launch.ParseVersion("0.3.0")
	program, err := shelf.key.Open(folder, version)
	if err != nil {
		t.Fatalf("the launcher would not take it: %v", err)
	}
	program.Close()
	var before, now State
	data, _ := os.ReadFile(filepath.Join(folder, "before.json"))
	json.Unmarshal(data, &before)
	data, _ = os.ReadFile(filepath.Join(w.dir, stateFile))
	json.Unmarshal(data, &now)
	if before.Node != nodeID || before.Node != now.Node || before.Address != now.Address {
		t.Errorf("the state beside it is %+v, and the node's %+v", before, now)
	}
}

func TestClientsThatStayDoNotStopASwitch(t *testing.T) {
	w := newWorld(t, "sponsor")
	shelf := w.updating()
	shelf.put("0.3.0", shelf.signer.Release(t, "0.3.0", says("0.3.0")))
	_, stop := w.joined()
	w.pair(w.api.Token(region, "alice"), w.api.Token(region, "alice"))
	w.order("0.3.0", true)
	w.waitOver()
	if err := stop(); err != nil || !strings.HasPrefix(w.names("versions"), "0.3.0 ") {
		t.Errorf("%v, versions holds %s", err, w.names("versions"))
	}
}

func TestVersionsThatAreNotTaken(t *testing.T) {
	w := newWorld(t, "sponsor")
	shelf := w.updating()
	other := launchtest.NewSigner(t)
	release := func(version, program string) launchtest.Release { return shelf.signer.Release(t, version, program) }
	w.joined()
	for i, c := range []struct {
		name, version, reason string
		publish               func(version string)
	}{
		{"another's signature", "", badSignature, func(v string) { shelf.put(v, other.Release(t, v, says(v))) }},
		{"a changed list", "", badSignature, func(v string) { r := release(v, says(v)); r["SHA256SUMS"][0] ^= 1; shelf.put(v, r) }},
		{"a changed archive", "", badChecksum, func(v string) { r := release(v, says(v)); r[launchtest.ArchiveName(v)][50] ^= 1; shelf.put(v, r) }},
		{"an older release under its name", "", badChecksum, func(v string) {
			r := release("0.1.0", says(v))
			r[launchtest.ArchiveName(v)] = r[launchtest.ArchiveName("0.1.0")]
			shelf.put(v, r)
		}},
		{"nothing there", "", noDownload, func(string) {}},
		{"no archive", "", noDownload, func(v string) { r := release(v, says(v)); delete(r, launchtest.ArchiveName(v)); shelf.put(v, r) }},
		{"a list without end", "", noDownload, func(v string) {
			r := release(v, says(v))
			r["SHA256SUMS"] = make([]byte, launch.MaxSums+1)
			shelf.put(v, r)
		}},
		{"a program that does not run here", "", cannotRun, func(v string) { shelf.put(v, release(v, "#!/nonexistent/sh\n")) }},
		{"a program that fails", "", cannotRun, func(v string) { shelf.put(v, release(v, "#!/bin/sh\necho "+v+"\nexit 1\n")) }},
		{"a program of another version", "", cannotRun, func(v string) { shelf.put(v, release(v, says("0.2.0"))) }},
		{"an older one", "0.1.9", notNewer, func(v string) { shelf.put(v, release(v, says(v))) }},
		{"a beta", "0.3.0-beta.1", notNewer, func(v string) { shelf.put(v, release(v, says(v))) }},
		{"no version", "latest", notNewer, func(string) {}},
		{"a path", "../../0.3.0", notNewer, func(string) {}},
	} {
		if c.version == "" {
			c.version = fmt.Sprintf("0.3.%d", i)
		}
		c.publish(c.version)
		w.order(c.version, true)
		w.waitSaid(c.name, fmt.Sprintf(`{"launcher":1,"enabled":true,"problem":{"version":%q,"reason":%q}}`, c.version, c.reason))
		if got := w.names("versions"); got != "" || w.isOver() || !w.taking() {
			t.Fatalf("%s: versions holds %s", c.name, got)
		}
	}
	w.api.Update(nodeID, func(n *fakeapi.Node) { n.Update = nil })
	w.waitSaid("nothing to be named any more", idle)
	// The version that runs is no order at all.
	w.order("0.2.0", true)
	w.beat()
	w.waitSaid("the running version", idle)
}

func TestAVersionThatFailedIsNotTakenAgain(t *testing.T) {
	w := newWorld(t, "sponsor")
	shelf := w.updating()
	versionsIn(t, w.dir, map[string]string{"0.3.0": "bad.exited"})
	shelf.put("0.3.0", shelf.signer.Release(t, "0.3.0", says("0.3.0")))
	shelf.put("0.3.1", shelf.signer.Release(t, "0.3.1", says("0.3.1")))
	w.joined()
	w.order("0.3.0", true)
	w.waitSaid("the one that failed", `{"launcher":1,"enabled":true,"failed":{"version":"0.3.0","reason":"exited"},"problem":{"version":"0.3.0","reason":"failed"}}`)
	w.beat()
	if len(shelf.asked) != 0 || w.isOver() {
		t.Errorf("it asked for %q", shelf.asked)
	}
	w.order("0.3.1", false)
	w.waitSaid("the next one", `{"launcher":1,"enabled":true,"ready":"0.3.1","failed":{"version":"0.3.0","reason":"exited"}}`)
}

func TestADownloadThatIsCutShortIsTriedAgain(t *testing.T) {
	w := newWorld(t, "sponsor")
	shelf := w.updating()
	shelf.put("0.3.0", shelf.signer.Release(t, "0.3.0", says("0.3.0")))
	shelf.cut = true
	w.timing.UpdateRetry = 20 * time.Millisecond
	w.joined()
	w.order("0.3.0", false)
	w.waitSaid("the download to break off", `{"launcher":1,"enabled":true,"problem":{"version":"0.3.0","reason":"download"}}`)
	shelf.set(func() { shelf.cut = false })
	w.waitSaid("the next try", `{"launcher":1,"enabled":true,"ready":"0.3.0"}`)

	// Naming another one replaces it, and naming none leaves it there.
	shelf.put("0.4.0", shelf.signer.Release(t, "0.4.0", says("0.4.0")))
	w.order("0.4.0", false)
	w.waitSaid("another version", `{"launcher":1,"enabled":true,"ready":"0.4.0"}`)
	if got := w.names("staged"); strings.Contains(got, "0.3.0") {
		t.Errorf("staged holds %s", got)
	}
	w.api.Update(nodeID, func(n *fakeapi.Node) { n.Update = nil })
	w.beat()
	w.waitSaid("a pause", `{"launcher":1,"enabled":true,"ready":"0.4.0"}`)
}

func TestTheOwnerTurnsUpdatesOff(t *testing.T) {
	w := newWorld(t, "sponsor")
	shelf := w.updating()
	w.updates.Off = true
	shelf.put("0.3.0", shelf.signer.Release(t, "0.3.0", says("0.3.0")))
	w.joined()
	w.order("0.3.0", true)
	w.beat()
	w.waitSaid("a node that takes no updates", `{"launcher":1,"enabled":false}`)
	if len(shelf.asked) != 0 || w.isOver() || w.names("versions", "staged") != "" || !w.taking() {
		t.Errorf("it follows the order: asked for %q", shelf.asked)
	}
	if shelf.beats.Load() == 0 {
		t.Error("the launcher hears of no heartbeats")
	}
}

// The launcher takes a heartbeat it hears of for a sign that this version works.
func TestTheLauncherHearsOfNoRefusedHeartbeat(t *testing.T) {
	w := newWorld(t, "sponsor")
	shelf := w.updating()
	_, stop := w.joined()
	if err := stop(); err != nil {
		t.Fatal(err)
	}
	w.api.Update(nodeID, func(n *fakeapi.Node) { n.Refused = w.version })
	before := shelf.beats.Load()
	w.start()
	wait(t, "some heartbeats to be refused", func() bool { return w.api.Update(nodeID, nil).Refusals > 2 })
	if got := shelf.beats.Load() - before; got != 0 {
		t.Errorf("it hears of %d", got)
	}
}

func TestANodeWithoutALauncherIsAsItWas(t *testing.T) {
	w := newWorld(t, "sponsor")
	shelf := w.updating()
	w.updates.Launcher = 0
	shelf.put("0.3.0", shelf.signer.Release(t, "0.3.0", says("0.3.0")))
	w.api.Update(nodeID, func(n *fakeapi.Node) { n.Tuning = map[string]any{"maxConnections": 2000} })
	w.order("0.3.0", true)
	n, _ := w.joined()
	n.opts.MemoryLimit = func(int64) { t.Error("it changes its memory limit") }
	w.beat()
	if said := w.api.Update(nodeID, nil).LastHeartbeat; strings.Contains(said, "updater") {
		t.Errorf("its heartbeat says %s", said)
	}
	if len(shelf.asked) != 0 || w.isOver() || w.names("versions", "staged") != "" || !w.taking() {
		t.Errorf("it follows the order: asked for %q", shelf.asked)
	}
}

func TestNoSwitchWhileADesktopIsWatched(t *testing.T) {
	w := newWorld(t, "sponsor")
	shelf := w.updating()
	shelf.put("0.3.0", shelf.signer.Release(t, "0.3.0", says("0.3.0")))
	d, _ := startRDIn(t, w, 0)
	host := d.hostRD(d.api.RDToken(nodeID, "alias", "host"))
	device := d.device(d.api.RDToken(nodeID, "alias", "viewer"))
	accept := d.accept(host, device)
	w.order("0.3.0", true)
	w.waitSaid("the version to be ready", `{"launcher":1,"enabled":true,"ready":"0.3.0"}`)
	w.beat()
	if !w.taking() || w.names("versions") != "" {
		t.Error("it began to switch")
	}
	d.pass(accept, device, 1000)
	device.Close(websocket.StatusNormalClosure, "")
	w.waitOver()
	if !strings.HasPrefix(w.names("versions"), "0.3.0 ") {
		t.Errorf("versions holds %s", w.names("versions"))
	}
}

func TestStoppingAHandOver(t *testing.T) {
	w := newWorld(t, "sponsor")
	shelf := w.updating()
	shelf.put("0.3.0", shelf.signer.Release(t, "0.3.0", says("0.3.0")))
	w.timing.Leave = time.Hour
	_, stop := w.joined()
	w.host(w.api.Token(region, "alice"))
	w.order("0.3.0", true)
	wait(t, "the node to turn clients away", func() bool { return !w.taking() })
	if err := stop(); err != nil {
		t.Error(err)
	}
	if got := w.names("versions"); got != "" {
		t.Errorf("versions holds %s", got)
	}
	// It starts as if nothing had been said.
	w.api.Update(nodeID, func(n *fakeapi.Node) { n.Update = nil })
	w.start()
	wait(t, "the node to take clients", w.taking)
	w.waitSaid("a new start", idle)
}

func TestAHandOverThatFails(t *testing.T) {
	w := newWorld(t, "sponsor")
	shelf := w.updating()
	shelf.put("0.3.0", shelf.signer.Release(t, "0.3.0", says("0.3.0")))
	w.joined()
	// From here on the node's state cannot be written. It is, now and then, so this may take a few tries.
	state := filepath.Join(w.dir, stateFile)
	wait(t, "a folder in its place", func() bool { os.Remove(state); return os.Mkdir(state, 0o700) == nil })
	w.order("0.3.0", true)
	w.waitSaid("the switch to fail", `{"launcher":1,"enabled":true,"problem":{"version":"0.3.0","reason":"cannot_run"}}`)
	wait(t, "the node to take clients again", w.taking)
	w.pair(w.api.Token(region, "alice"), w.api.Token(region, "alice"))
	w.beat()
	if w.isOver() || !w.taking() {
		t.Error("it goes on trying")
	}
	if got := w.names("versions"); got != "" {
		t.Errorf("versions holds %s", got)
	}
}

// inUse has the node run from the versions folder, as a version with these marks, and not as the one
// that came with the launcher.
func (w *world) inUse(shelf *shelf, marks ...string) (dir string) {
	w.t.Helper()
	dir = filepath.Join(w.dir, "versions", w.version)
	shelf.signer.Release(w.t, w.version, says(w.version)).Write(w.t, dir)
	version, _ := launch.ParseVersion(w.version)
	if err := shelf.key.Unpack(dir, version); err != nil {
		w.t.Fatal(err)
	}
	for _, mark := range marks {
		if err := os.WriteFile(filepath.Join(dir, mark), nil, 0o600); err != nil {
			w.t.Fatal(err)
		}
	}
	w.updates.Program = filepath.Join(dir, launch.Program)
	return dir
}

// stuff adds names to the versions folder until it holds this many.
func (w *world) stuff(count int) {
	w.t.Helper()
	dir := filepath.Join(w.dir, "versions")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		w.t.Fatal(err)
	}
	for i := 0; ; i++ {
		if names, _ := os.ReadDir(dir); len(names) >= count {
			return
		}
		if err := os.WriteFile(filepath.Join(dir, "x"+strconv.Itoa(i)), nil, 0o600); err != nil {
			w.t.Fatal(err)
		}
	}
}

// launched is what the launcher would try, in that order.
func (w *world) launched() string {
	versions, err := launch.Versions(w.dir)
	var all []string
	for _, v := range versions {
		if v.Bad == "" {
			all = append(all, v.Version.String())
		}
	}
	if err != nil {
		all = append(all, err.Error())
	}
	return strings.Join(all, " ")
}

// The launcher looks at nothing in a folder that holds more than a node puts there, and starts the
// version that it came with. Until that one clears the folder, every switch would lead back to it.
func TestAStuffedFolderIsCleared(t *testing.T) {
	w := newWorld(t, "sponsor")
	shelf := w.updating()
	shelf.put("0.3.0", shelf.signer.Release(t, "0.3.0", says("0.3.0")))
	versionsIn(t, w.dir, map[string]string{"0.9.0": "bad.exited"})
	w.stuff(65)
	w.joined()
	wait(t, "all of it to be gone", func() bool { return w.names("versions")+w.names("trash") == "" })
	w.waitSaid("nothing to be left of it", idle)
	w.order("0.3.0", true)
	w.waitOver()
	if got := w.launched(); got != "0.3.0" {
		t.Errorf("the launcher comes to %s", got)
	}
}

// Clients are not sent away for a switch that would only lead back here.
func TestNoSwitchThatTheLauncherWouldNotSee(t *testing.T) {
	w := newWorld(t, "sponsor")
	shelf := w.updating()
	w.timing.UpdateRetry = 20 * time.Millisecond
	shelf.put("0.3.0", shelf.signer.Release(t, "0.3.0", says("0.3.0")))
	w.inUse(shelf, "good")
	w.joined()
	_, device, accept := w.pair(w.api.Token(region, "alice"), w.api.Token(region, "alice"))
	w.order("0.3.0", false)
	w.waitSaid("the version to be ready", `{"launcher":1,"enabled":true,"ready":"0.3.0"}`)
	asked := func() (n int) { shelf.set(func() { n = len(shelf.asked) }); return n }
	before := asked()

	// The running version is in there, so it does not clear the folder.
	const blocked = `{"launcher":1,"enabled":true,"problem":{"version":"0.3.0","reason":"blocked"}}`
	w.stuff(65)
	w.order("0.3.0", true)
	w.waitSaid("a folder with too much in it", blocked)
	os.Remove(filepath.Join(w.dir, "versions", "x0"))
	w.beat()
	// The launcher takes 64, and the new version makes one more.
	w.waitSaid("a folder without room for another", blocked)
	if w.isOver() || !w.taking() || asked() != before {
		t.Errorf("it went ahead: over %v, taking clients %v, asked for %d files", w.isOver(), w.taking(), asked())
	}
	// Nobody was told to leave.
	w.pass(accept, device, 1000)
	os.Remove(filepath.Join(w.dir, "versions", "x1"))
	w.waitOver()
	if got := w.launched(); got != "0.3.0 0.2.0" {
		t.Errorf("the launcher comes to %s", got)
	}
}

func TestTheLauncherComesToTheNewVersionFirst(t *testing.T) {
	w := newWorld(t, "sponsor")
	shelf := w.updating()
	shelf.put("0.3.0", shelf.signer.Release(t, "0.3.0", says("0.3.0")))
	// It passed over these, or none of them would let the program from beside it run.
	versionsIn(t, w.dir, map[string]string{"0.6.0": "good", "0.5.0": "good", "0.4.0": "good", "0.3.5": "bad.exited", "0.2.5": "good"})
	w.joined()
	w.order("0.3.0", false)
	w.waitSaid("the version to be ready", `{"launcher":1,"enabled":true,"ready":"0.3.0","failed":{"version":"0.3.5","reason":"exited"}}`)
	if got := w.launched(); got != "0.6.0 0.5.0 0.4.0 0.2.5" {
		t.Errorf("before the word to switch, the launcher comes to %s", got)
	}
	w.order("0.3.0", true)
	w.waitOver()
	if got := w.launched(); got != "0.3.0 0.2.5" {
		t.Errorf("the launcher comes to %s", got)
	}
}

func TestAVersionOnTrialTakesNoOrders(t *testing.T) {
	w := newWorld(t, "sponsor")
	shelf := w.updating()
	shelf.put("0.3.0", shelf.signer.Release(t, "0.3.0", says("0.3.0")))
	own := w.inUse(shelf)
	w.joined()
	w.order("0.3.0", true)
	w.beat()
	w.waitSaid("a version on trial", `{"launcher":1,"enabled":true,"trial":true}`)
	if len(shelf.asked) != 0 {
		t.Errorf("it asked for %q", shelf.asked)
	}
	if err := os.WriteFile(filepath.Join(own, "good"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	w.waitOver()
	if got := w.names("versions"); !strings.Contains(got, "0.3.0/yuyu-relay") || !strings.Contains(got, w.version+"/yuyu-relay") {
		t.Errorf("versions holds %s", got)
	}
}
