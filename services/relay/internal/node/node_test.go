package node

import (
	"context"
	"crypto/ed25519"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/pion/stun/v3"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/node/fakeapi"
	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

type nodeVectors struct {
	Keys struct {
		Node struct{ Seed, PublicKey string }
	}
	Hello []struct{ Name, PublicKey, Nonce, Address, Pin, Answer, Expect string }

	Heartbeat struct {
		Cases []struct {
			Name, PublicKey, XNodeTime, XNodeSignature, Body, Expect string
			LastTime, Now                                            int64
		}
	}
}

func TestN01N15SignedVectors(t *testing.T) {
	data, err := os.ReadFile("testdata/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v nodeVectors
	if err := json.Unmarshal(data, &v); err != nil {
		t.Fatal(err)
	}
	decode := func(s string) []byte {
		b, ok := relay.Decode(s)
		if !ok {
			t.Fatalf("not base64url: %q", s)
		}
		return b
	}
	key := ed25519.NewKeyFromSeed(decode(v.Keys.Node.Seed))
	if len(v.Hello) == 0 || len(v.Heartbeat.Cases) == 0 {
		t.Fatal("no vectors")
	}
	for i, c := range v.Hello {
		if good := fakeapi.GoodHello([]byte(c.Answer), decode(c.PublicKey), c.Nonce, c.Address, c.Pin); good != (c.Expect == "ok") {
			t.Errorf("%s: good is %v", c.Name, good)
		}
		if i == 0 && !strings.Contains(c.Answer, signHello(key, c.Nonce, c.Address, c.Pin)) {
			t.Error("the node signs hello otherwise")
		}
	}
	for i, c := range v.Heartbeat.Cases {
		got := fakeapi.CheckHeartbeat(decode(c.PublicKey), c.LastTime, time.UnixMilli(c.Now), c.XNodeTime, c.XNodeSignature, []byte(c.Body))
		if c.Expect == "ok" {
			c.Expect = ""
		}
		if got != c.Expect {
			t.Errorf("%s: got %q, want %q", c.Name, got, c.Expect)
		}
		at, _ := strconv.ParseInt(c.XNodeTime, 10, 64)
		if i == 0 && signHeartbeat(key, at, []byte(c.Body)) != c.XNodeSignature {
			t.Error("the node signs heartbeats otherwise")
		}
	}
}

type logs struct {
	mu sync.Mutex
	b  strings.Builder
}

func (l *logs) logf(format string, args ...any) {
	l.mu.Lock()
	defer l.mu.Unlock()
	fmt.Fprintf(&l.b, format+"\n", args...)
}

func (l *logs) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

// world is an account service with one node on this computer.
type world struct {
	t          *testing.T
	api        *fakeapi.Server
	srv        *httptest.Server
	dir        string
	port       int
	stunListen string
	rdUDP      bool
	log        *logs
	ahead      *atomic.Int64
	timing     Timing
	version    string
	updates    Updates
	// releases answers under /relay/, where a node looks for new versions.
	releases http.Handler
	// over is closed once the node that was started last has ended.
	over <-chan struct{}
}

const nodeID, region = "nd_0123456789abcdef", "s-1a2b3c4d"

func freePort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port
}

func newWorld(t *testing.T, operator string) *world {
	t.Helper()
	w := &world{
		t: t, api: fakeapi.New(), dir: t.TempDir(), log: &logs{}, ahead: &atomic.Int64{}, version: "0.2.0",
		releases: http.NotFoundHandler(),
		timing: Timing{
			JoinRetry: 20 * time.Millisecond, JoinPatience: time.Minute, Heartbeat: 30 * time.Millisecond, Jitter: time.Millisecond,
			Distrust: 50 * time.Millisecond, Leave: 100 * time.Millisecond, Tick: 10 * time.Millisecond, Save: 20 * time.Millisecond,
		},
	}
	w.api.Add(fakeapi.Node{ID: nodeID, Region: region, Operator: operator, LimitMbps: 200})
	mux := http.NewServeMux()
	mux.Handle("/", w.api)
	mux.HandleFunc("/relay/", func(res http.ResponseWriter, req *http.Request) { w.releases.ServeHTTP(res, req) })
	w.srv = httptest.NewServer(mux)
	t.Cleanup(w.srv.Close)
	return w
}

func (w *world) putCode(code string) {
	w.t.Helper()
	if err := os.WriteFile(filepath.Join(w.dir, CodeFile), []byte(code+"\n"), 0o600); err != nil {
		w.t.Fatal(err)
	}
}

// start runs the node; stop ends it and returns what Run did.
func (w *world) start() (n *Node, stop func() error) {
	w.t.Helper()
	if w.port == 0 {
		w.port = freePort(w.t)
	}
	n, err := New(Options{
		STUNListen: w.stunListen, RDUDP: w.rdUDP,
		Account: w.srv.URL, Dir: w.dir, Listen: net.JoinHostPort("127.0.0.1", strconv.Itoa(w.port)), Port: w.port,
		Version: w.version, Logf: w.log.logf, Timing: w.timing, Updates: w.updates,
		Now: func() time.Time { return time.Now().Add(time.Duration(w.ahead.Load())) },
	})
	if err != nil {
		w.t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	over := make(chan struct{})
	w.over = over
	var result error
	go func() {
		result = n.Run(ctx)
		close(over)
	}()
	stop = func() error {
		cancel()
		select {
		case <-over:
			return result
		case <-time.After(15 * time.Second):
			w.t.Error("the node did not stop")
			return nil
		}
	}
	w.t.Cleanup(func() { stop() })
	return n, stop
}

// ended waits for a node that stops by itself.
func (w *world) ended() error {
	w.t.Helper()
	port := w.port
	if port == 0 {
		port = 8443
	}
	// Bind an ephemeral port directly because these tests stop before any callback dials the node.
	n, err := New(Options{
		Account: w.srv.URL, Dir: w.dir, Listen: "127.0.0.1:0", Port: port,
		Version: "0.2.0", Logf: w.log.logf, Timing: w.timing,
	})
	if err != nil {
		w.t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return n.Run(ctx)
}

func (w *world) status() string {
	data, _ := os.ReadFile(filepath.Join(w.dir, StatusFile))
	return string(data)
}

func wait(t *testing.T, what string, cond func() bool) {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		if cond() {
			return
		}
	}
	t.Fatalf("waited too long for %s", what)
}

var insecure = &http.Client{
	Timeout:   5 * time.Second,
	Transport: &http.Transport{DisableKeepAlives: true, TLSClientConfig: &tls.Config{InsecureSkipVerify: true}},
}

func (w *world) get(path string) (int, string) {
	res, err := insecure.Get(fmt.Sprintf("https://127.0.0.1:%d%s", w.port, path))
	if err != nil {
		return 0, ""
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(body)
}

func (w *world) taking() bool { status, _ := w.get("/v1"); return status == 200 }

func (w *world) joined() (n *Node, stop func() error) {
	w.t.Helper()
	w.putCode(w.api.Code(nodeID))
	n, stop = w.start()
	wait(w.t, "the node to join", func() bool { return w.taking() && w.api.Update(nodeID, nil).Beats > 0 })
	return n, stop
}

func (w *world) dial(path string) *websocket.Conn {
	w.t.Helper()
	conn, _, err := websocket.Dial(w.t.Context(), fmt.Sprintf("wss://127.0.0.1:%d%s", w.port, path), &websocket.DialOptions{HTTPClient: &http.Client{Transport: insecure.Transport}})
	if err != nil {
		w.t.Fatal(err)
	}
	conn.SetReadLimit(relay.MaxMessage)
	w.t.Cleanup(func() { conn.CloseNow() })
	return conn
}

func (w *world) read(c *websocket.Conn) (string, error) {
	ctx, cancel := context.WithTimeout(w.t.Context(), 5*time.Second)
	defer cancel()
	_, data, err := c.Read(ctx)
	return string(data), err
}

func (w *world) send(c *websocket.Conn, v any) {
	w.t.Helper()
	data, _ := json.Marshal(v)
	if err := c.Write(w.t.Context(), websocket.MessageText, data); err != nil {
		w.t.Fatal(err)
	}
}

// host signs a computer in; the string is what the node answered or closed with.
func (w *world) host(token string) (*websocket.Conn, string, string) {
	w.t.Helper()
	_, key, _ := ed25519.GenerateKey(nil)
	public := key.Public().(ed25519.PublicKey)
	id := relay.HostID(public)
	conn := w.dial("/v1/hosts/" + id)
	raw, err := w.read(conn)
	if err != nil {
		w.t.Fatal(err)
	}
	var challenge struct{ Nonce string }
	json.Unmarshal([]byte(raw), &challenge)
	origin := fmt.Sprintf("https://127.0.0.1:%d", w.port)
	w.send(conn, map[string]string{
		"type": "sign-in", "publicKey": relay.Encode(public), "token": token,
		"signature": relay.Encode(ed25519.Sign(key, relay.SignInText(origin, id, challenge.Nonce))),
	})
	answer, err := w.read(conn)
	if err != nil {
		answer = strconv.Itoa(int(websocket.CloseStatus(err)))
	}
	return conn, id, answer
}

const ready = `{"type":"ready"}`

// pair joins a device to a host and passes one message each way.
func (w *world) pair(hostToken, deviceToken string) (host, device, accept *websocket.Conn) {
	w.t.Helper()
	host, id, answer := w.host(hostToken)
	if answer != ready {
		w.t.Fatalf("the host got %s", answer)
	}
	device = w.dial("/v1/hosts/" + id + "/connect")
	w.send(device, map[string]any{"type": "connect", "token": deviceToken, "features": []string{"drain"}})
	raw, err := w.read(host)
	if err != nil {
		w.t.Fatal(err)
	}
	var incoming struct{ Token string }
	json.Unmarshal([]byte(raw), &incoming)
	accept = w.dial("/v1/hosts/" + id + "/accept/" + incoming.Token)
	if joined, err := w.read(device); err != nil || joined != `{"type":"joined"}` {
		w.t.Fatalf("the device got %q %v", joined, err)
	}
	w.pass(accept, device, 10)
	w.pass(device, accept, 10)
	return host, device, accept
}

func (w *world) pass(from, to *websocket.Conn, size int) {
	w.t.Helper()
	if err := from.Write(w.t.Context(), websocket.MessageBinary, make([]byte, size)); err != nil {
		w.t.Fatal(err)
	}
	if got, err := w.read(to); err != nil || len(got) != size {
		w.t.Fatalf("read %d bytes, %v", len(got), err)
	}
}

func (w *world) heartbeat() map[string]any {
	w.t.Helper()
	body := w.api.Update(nodeID, nil).LastHeartbeat
	var fields map[string]any
	if err := json.Unmarshal([]byte(body), &fields); err != nil {
		w.t.Fatal(err)
	}
	for name, value := range fields {
		switch name {
		case "bootId", "revocationNonce", "version":
		default:
			if _, ok := value.(float64); !ok {
				w.t.Fatalf("unexpected non-numeric heartbeat field %s", name)
			}
		}
	}
	return fields
}

func TestHeartbeatLoad(t *testing.T) {
	w := newWorld(t, "sponsor")
	w.joined()
	idle := w.heartbeat()
	for _, name := range []string{"computers", "devices", "tcpConnections", "udpConnections"} {
		if idle[name] != 0.0 {
			t.Fatalf("expected zero %s at startup", name)
		}
	}
	for _, name := range []string{"udpPort", "measuredMbps"} {
		if _, present := idle[name]; present {
			t.Fatalf("unexpected %s at startup", name)
		}
	}

	token := w.api.Token(region, "private-alias")
	host, id, answer := w.host(token)
	if answer != ready {
		t.Fatal("host did not sign in")
	}
	device := w.dial("/v1/hosts/" + id + "/connect")
	w.send(device, map[string]any{"type": "connect", "token": token})
	wait(t, "admitted device awaiting its host", func() bool {
		h := w.heartbeat()
		return h["computers"] == 1.0 && h["devices"] == 1.0 && h["tcpConnections"] == 2.0
	})
	host.CloseNow()
	device.CloseNow()
	host, device, accept := w.pair(token, token)
	wait(t, "joined device and both host sockets", func() bool {
		w.pass(device, accept, 2000)
		h := w.heartbeat()
		speed, _ := h["measuredMbps"].(float64)
		return h["computers"] == 1.0 && h["devices"] == 1.0 && h["tcpConnections"] == 3.0 && speed > 0 && speed < 200
	})
	host.CloseNow()
	device.CloseNow()
	accept.CloseNow()
	wait(t, "empty rooms and an idle sampling interval", func() bool {
		h := w.heartbeat()
		_, sampled := h["measuredMbps"]
		return h["computers"] == 0.0 && h["devices"] == 0.0 && h["tcpConnections"] == 0.0 && !sampled
	})
}

func TestHeartbeatSTUNLoad(t *testing.T) {
	w := newWorld(t, "sponsor")
	w.stunListen = "127.0.0.1:0"
	w.api.Update(nodeID, func(n *fakeapi.Node) { n.STUNAllowed = true })
	w.joined()
	var port float64
	wait(t, "actual UDP port", func() bool {
		port, _ = w.heartbeat()["udpPort"].(float64)
		return port > 0
	})
	for range 2 {
		conn, err := net.DialUDP("udp4", nil, &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: int(port)})
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		if err := conn.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
			t.Fatal(err)
		}
		for range 2 {
			req := stun.MustBuild(stun.BindingRequest, stun.TransactionID)
			if _, err := conn.Write(req.Raw); err != nil {
				t.Fatal(err)
			}
			if _, err := stun.New().ReadFrom(conn); err != nil {
				t.Fatal(err)
			}
		}
	}
	wait(t, "two distinct UDP endpoints", func() bool { return w.heartbeat()["udpConnections"] == 2.0 })
	w.api.Update(nodeID, func(n *fakeapi.Node) { n.STUNAllowed = false })
	wait(t, "closed UDP listener", func() bool {
		h := w.heartbeat()
		_, open := h["udpPort"]
		return !open && h["udpConnections"] == 0.0
	})
}

func TestSTUNFollowsOperator(t *testing.T) {
	w := newWorld(t, "sponsor")
	w.stunListen = "127.0.0.1:0"
	w.joined()
	if strings.Contains(w.log.String(), "STUN listening") {
		t.Fatal("a sponsor started STUN")
	}
	w.api.Update(nodeID, func(n *fakeapi.Node) { n.Operator = operatorOfficial })
	wait(t, "official STUN", func() bool { return strings.Contains(w.log.String(), "STUN listening") })
	w.api.Update(nodeID, func(n *fakeapi.Node) { n.Operator = operatorSponsor })
	wait(t, "STUN shutdown", func() bool { return strings.Contains(w.log.String(), "STUN stopped") })
}

func TestSTUNFollowsApproval(t *testing.T) {
	w := newWorld(t, "sponsor")
	w.stunListen = "127.0.0.1:0"
	w.joined()
	approve := func(enabled bool) {
		w.api.Update(nodeID, func(n *fakeapi.Node) { n.STUNAllowed = enabled })
	}
	waitFor := func(event string, count int) {
		t.Helper()
		wait(t, event, func() bool { return strings.Count(w.log.String(), event) == count })
	}
	approve(true)
	waitFor("STUN listening", 1)
	approve(false)
	waitFor("STUN stopped", 1)
	if !w.taking() {
		t.Fatal("withdrawing STUN approval stopped the relay")
	}
	approve(true)
	waitFor("STUN listening", 2)
	w.api.Fail("heartbeat", fakeapi.Failure{Status: 503, Code: "unavailable"})
	waitFor("STUN stopped", 2)
	w.api.Fail("heartbeat", fakeapi.Failure{})
	waitFor("STUN listening", 3)
}

func TestSTUNStopsBeforeDrain(t *testing.T) {
	w := newWorld(t, "sponsor")
	w.timing.Leave = time.Minute
	socket, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := socket.LocalAddr()
	w.stunListen = addr.String()
	socket.Close()
	w.api.Update(nodeID, func(n *fakeapi.Node) { n.STUNAllowed = true })
	w.joined()
	wait(t, "STUN listener", func() bool { return strings.Contains(w.log.String(), "STUN listening") })
	token := w.api.Token(region, "alias")
	_, device, accept := w.pair(token, token)

	client, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	binding := func(timeout time.Duration) bool {
		t.Helper()
		req := stun.MustBuild(stun.BindingRequest, stun.TransactionID)
		if err := client.SetDeadline(time.Now().Add(timeout)); err != nil {
			t.Fatal(err)
		}
		if _, err := client.WriteTo(req.Raw, addr); err != nil {
			t.Fatal(err)
		}
		var buf [512]byte
		n, _, err := client.ReadFrom(buf[:])
		if errors.Is(err, os.ErrDeadlineExceeded) {
			return false
		}
		reply := stun.Message{Raw: buf[:n]}
		if err != nil || reply.Decode() != nil || reply.Type != stun.BindingSuccess || reply.TransactionID != req.TransactionID {
			t.Fatalf("invalid Binding response: %v", err)
		}
		return true
	}
	if !binding(5 * time.Second) {
		t.Fatal("no Binding response before removal")
	}
	w.api.Update(nodeID, func(n *fakeapi.Node) { n.Status = "removed" })
	wait(t, "removal", func() bool { return strings.Contains(w.status(), "state=removed") })
	if binding(200 * time.Millisecond) {
		t.Error("received a Binding response after removal")
	}
	reopened, err := net.ListenPacket("udp4", w.stunListen)
	if err != nil {
		t.Fatalf("UDP port still in use during drain: %v", err)
	}
	defer reopened.Close()
	if got, err := w.read(device); err != nil || got != `{"type":"drain"}` {
		t.Fatalf("expected drain, got %q %v", got, err)
	}
	w.pass(accept, device, 10)
}

func TestN02TokensAtNodes(t *testing.T) {
	w := newWorld(t, "sponsor")
	w.joined()
	own, old, other := w.api.Token(region, "alias"), w.api.Token("", "account"), w.api.Token("s-5e6f7a8b", "alias")
	for name, token := range map[string]string{"kr1": old, "another node's kr2": other, "none": "x"} {
		if _, _, got := w.host(token); got != "4401" {
			t.Errorf("a computer with %s got %s", name, got)
		}
	}
	host, id, got := w.host(own)
	if got != ready {
		t.Fatalf("its own kr2 got %s", got)
	}
	for name, token := range map[string]string{"kr1": old, "another node's kr2": other, "another account": w.api.Token(region, "stranger")} {
		device := w.dial("/v1/hosts/" + id + "/connect")
		w.send(device, map[string]any{"type": "connect", "token": token})
		if _, err := w.read(device); websocket.CloseStatus(err) != 4403 {
			t.Errorf("a device with %s got %v", name, err)
		}
	}
	host.CloseNow()
	w.pair(own, own)

	// The node offers nothing but the relay.
	_, body := w.get("/v1")
	var info relay.Info
	if json.Unmarshal([]byte(body), &info) != nil || !slices.Equal(info.Features, []string{"relay-tokens", "drain"}) {
		t.Errorf("features %s", body)
	}
	for _, path := range []string{"/v1/hosts", "/v1/host", "/v1/sync/status", "/hooks/entry_0123456789ab", "/", "/pair"} {
		if status, _ := w.get(path); status != 404 {
			t.Errorf("%s answers %d", path, status)
		}
	}
}

func TestN26OldAndNewClientsMeet(t *testing.T) {
	w := newWorld(t, "yuyu")
	w.joined()
	old, own := w.api.Token("", "account"), w.api.Token(region, "account")
	for _, pair := range [][2]string{{old, old}, {old, own}, {own, old}, {own, own}} {
		host, _, _ := w.pair(pair[0], pair[1])
		host.CloseNow()
	}
}

func TestN11Codes(t *testing.T) {
	w := newWorld(t, "sponsor")
	first := w.api.Code(nodeID)
	second := w.api.Code(nodeID)
	expired := second
	for name, c := range map[string]struct {
		code  string
		ahead time.Duration
	}{
		"replaced": {first, 0}, "expired": {expired, 25 * time.Hour}, "unknown": {"yn1_" + strings.Repeat("A", 43), 0}, "malformed": {"yn2_x", 0},
	} {
		w.api.SetNow(func() time.Time { return time.Now().Add(c.ahead) })
		w.putCode(c.code)
		if err := w.ended(); !errors.Is(err, ErrStopped) {
			t.Errorf("%s: %v", name, err)
		}
		if got := w.status(); !strings.Contains(got, "state=failed\nerror=invalid_code\n") {
			t.Errorf("%s: status %q", name, got)
		}
		if _, err := os.Stat(filepath.Join(w.dir, CodeFile)); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("%s: the code is still there", name)
		}
	}
	w.api.SetNow(time.Now)

	// Two machines with one code: one joins.
	other := *w
	other.dir, other.port = t.TempDir(), freePort(t)
	w.putCode(second)
	other.putCode(second)
	w.start()
	(&other).start()
	wait(t, "both to end", func() bool {
		a, b := w.status(), other.status()
		return strings.Contains(a+b, "state=online") && strings.Contains(a+b, "error=invalid_code")
	})
	if w.taking() == other.taking() {
		t.Error("the code was good for both or none")
	}
}

// The service may have taken a join whose answer never came: the node still has its code and asks again.
func TestUsedCodeIsGoodForTheSameMachine(t *testing.T) {
	w := newWorld(t, "sponsor")
	code := w.api.Code(nodeID)
	w.putCode(code)
	_, stop := w.start()
	wait(t, "the node to join", w.taking)
	stop()
	if err := os.Remove(filepath.Join(w.dir, stateFile)); err != nil {
		t.Fatal(err)
	}
	w.putCode(code)
	_, stop = w.start()
	wait(t, "the node to join again", w.taking)
	stop()

	w.api.SetNow(func() time.Time { return time.Now().Add(25 * time.Hour) })
	if err := os.Remove(filepath.Join(w.dir, stateFile)); err != nil {
		t.Fatal(err)
	}
	w.putCode(code)
	if err := w.ended(); !errors.Is(err, ErrStopped) || !strings.Contains(w.status(), "error=invalid_code") {
		t.Errorf("the code outlived its day: %v, %q", err, w.status())
	}
}

func TestN12CodeOutlivesAnUnreachableNode(t *testing.T) {
	w := newWorld(t, "sponsor")
	w.api.Fail("join", fakeapi.Failure{Status: 424, Code: "unreachable"})
	w.putCode(w.api.Code(nodeID))
	w.start()
	wait(t, "the status to say so", func() bool { return strings.Contains(w.status(), "state=retrying\nerror=unreachable\n") })
	if status, _ := w.get("/v1"); status != 503 {
		t.Errorf("before it joined the node answers clients with %d", status)
	}
	nonce := relay.NewToken()
	if status, body := w.get("/v1/node/hello?nonce=" + nonce); status != 200 || !strings.Contains(body, "signature") {
		t.Errorf("hello answers %d", status)
	}
	if status, _ := w.get("/v1/node/hello?nonce=x"); status != 400 {
		t.Errorf("hello signs any text: %d", status)
	}
	w.api.Fail("join", fakeapi.Failure{Status: 503, RetryAfter: 0})
	wait(t, "a wait", func() bool { return strings.Contains(w.status(), "state=waiting") })
	w.api.Fail("join", fakeapi.Failure{})
	wait(t, "the node to join", w.taking)
	wait(t, "the status to say so", func() bool {
		return strings.Contains(w.status(), "state=online\naddress=127.0.0.1\nport="+strconv.Itoa(w.port)+"\n")
	})
	if _, err := os.Stat(filepath.Join(w.dir, CodeFile)); !errors.Is(err, os.ErrNotExist) {
		t.Error("the code is still there")
	}
}

func TestJoinStopsOnEveryLastingRefusal(t *testing.T) {
	for _, f := range []fakeapi.Failure{
		{Status: 400, Code: "invalid_request"}, {Status: 409, Code: "address_changed"}, {Status: 409, Code: "address_in_use"}, {Status: 422, Code: "bad_address"},
	} {
		t.Run(f.Code, func(t *testing.T) {
			w := newWorld(t, "sponsor")
			w.api.Fail("join", f)
			w.putCode(w.api.Code(nodeID))
			if err := w.ended(); !errors.Is(err, ErrStopped) || !strings.Contains(w.status(), "error="+f.Code+"\n") {
				t.Errorf("%s: %v, status %q", f.Code, err, w.status())
			}
		})
	}
	// One that could pass ends too, once the patience is over.
	t.Run("pin_mismatch", func(t *testing.T) {
		w := newWorld(t, "sponsor")
		w.timing.JoinPatience = 50 * time.Millisecond
		w.api.Fail("join", fakeapi.Failure{Status: 424, Code: "pin_mismatch"})
		w.putCode(w.api.Code(nodeID))
		if err := w.ended(); !errors.Is(err, ErrStopped) || !strings.Contains(w.status(), "state=failed\nerror=pin_mismatch\n") {
			t.Errorf("%v, status %q", err, w.status())
		}
	})
}

func TestN14Reinstall(t *testing.T) {
	w := newWorld(t, "sponsor")
	_, stop := w.joined()
	w.api.Update(nodeID, func(n *fakeapi.Node) { n.Used = 12345 })

	// A bad code leaves the node that runs here as it was.
	stop()
	w.putCode("yn1_" + strings.Repeat("A", 43))
	_, stop = w.start()
	wait(t, "the old node to go on", w.taking)

	// The same machine with a new key: the old one's heartbeats are refused and it takes no one.
	again := *w
	again.dir, again.port = t.TempDir(), freePort(t)
	again.putCode(w.api.Code(nodeID))
	_, stopAgain := (&again).start()
	wait(t, "the new node to join", again.taking)
	wait(t, "the old node to close", func() bool { status, _ := w.get("/v1"); return status == 503 })
	if used := w.api.Update(nodeID, nil).Used; used != 12345 {
		t.Errorf("the count is now %d", used)
	}
	stop()
	stopAgain()

	// Another machine is refused and the one that joined keeps its row.
	w.api.SetSource(func(*http.Request) string { return "127.0.0.2" })
	before := w.api.Update(nodeID, nil)
	third := *w
	third.dir, third.port = t.TempDir(), 0
	third.putCode(w.api.Code(nodeID))
	if err := third.ended(); !errors.Is(err, ErrStopped) || !strings.Contains(third.status(), "error=address_changed") {
		t.Errorf("%v, status %q", err, third.status())
	}
	if after := w.api.Update(nodeID, nil); !after.PublicKey.Equal(before.PublicKey) || after.Address != before.Address {
		t.Error("the other machine took the node over")
	}
}

func TestN15ClockSkew(t *testing.T) {
	for _, off := range []time.Duration{-2 * time.Hour, 2 * time.Hour} {
		w := newWorld(t, "sponsor")
		_, stop := w.joined()
		stop()
		beats := w.api.Update(nodeID, nil).Beats
		w.ahead.Store(int64(off))
		w.start()
		wait(t, "heartbeats to go on", func() bool { return w.api.Update(nodeID, nil).Beats > beats+2 })
		// Tokens are checked by the corrected time too.
		if _, _, got := w.host(w.api.Token(region, "alias")); got != ready {
			t.Errorf("%v off, a good token got %s", off, got)
		}
		// A clock that went back is bridged by counting on from the last heartbeat's time.
		if off > 0 && !strings.Contains(w.log.String(), "clock is off") {
			t.Errorf("the clock was never corrected:\n%s", w.log)
		}
	}
}

func TestN16TrafficLimit(t *testing.T) {
	w := newWorld(t, "sponsor")
	_, stop := w.joined()
	token := w.api.Token(region, "alias")
	host, device, accept := w.pair(token, token)
	w.pass(accept, device, 50_000)
	counted := func() int64 { return w.api.Update(nodeID, nil).Used }
	wait(t, "the traffic to be reported", func() bool { return counted() > 52_000 })

	// At 90% everyone is asked to move, and new clients still get in.
	ten := int64(1_000_000)
	w.api.Update(nodeID, func(n *fakeapi.Node) {
		n.LimitBytes, n.Used, n.ResetsAt = &ten, 910_000, time.Now().Add(time.Hour).UnixMilli()
	})
	for _, c := range []*websocket.Conn{host, device} {
		if got, err := w.read(c); err != nil || got != `{"type":"drain"}` {
			t.Errorf("at 90%% a client got %q %v", got, err)
		}
	}
	if !w.taking() {
		t.Error("at 90% the node refuses clients")
	}

	// At 100% the node closes by itself, also while the account service is away.
	w.api.Fail("heartbeat", fakeapi.Failure{Status: 503})
	for range 3 {
		if accept.Write(t.Context(), websocket.MessageBinary, make([]byte, 50_000)) != nil {
			break
		}
	}
	wait(t, "the node to close", func() bool { return !w.taking() })
	for range 5 {
		if _, err := w.read(device); err != nil {
			if websocket.CloseStatus(err) != 1001 {
				t.Errorf("the device was closed with %v", err)
			}
			break
		}
	}

	// A restart does not forget what went out, and what was not reported is reported then.
	stop()
	_, stop = w.start()
	time.Sleep(100 * time.Millisecond)
	if w.taking() {
		t.Error("after a restart the node forgot its limit")
	}
	before := counted()
	w.api.Fail("heartbeat", fakeapi.Failure{})
	wait(t, "the rest to be reported", func() bool { return counted() >= before+50_000 })
	time.Sleep(100 * time.Millisecond)
	if after := counted(); after > before+200_000 {
		t.Errorf("reported twice: %d after %d", after, before)
	}

	// A raised limit opens it again, and so does the next month.
	more := ten * 10
	w.api.Update(nodeID, func(n *fakeapi.Node) { n.LimitBytes = &more })
	wait(t, "the node to open", w.taking)
	w.api.Update(nodeID, func(n *fakeapi.Node) { n.LimitBytes = &ten; n.Used = ten })
	wait(t, "a lowered limit to close it", func() bool { return !w.taking() })
	w.api.Update(nodeID, func(n *fakeapi.Node) { n.Used = 0 })
	wait(t, "the new month to open it", w.taking)
	stop()
}

func TestRemovedAndLeftAlone(t *testing.T) {
	w := newWorld(t, "sponsor")
	_, stop := w.joined()
	beats := func() int { return w.api.Update(nodeID, nil).Beats }

	// A day without the account service closes the node to new clients; hearing from it opens it.
	w.api.Fail("heartbeat", fakeapi.Failure{Status: 503})
	// One on its way may still be answered.
	time.Sleep(100 * time.Millisecond)
	w.ahead.Store(int64(23 * time.Hour))
	time.Sleep(100 * time.Millisecond)
	if !w.taking() {
		t.Error("closed within the day")
	}
	w.ahead.Store(int64(25 * time.Hour))
	wait(t, "the node to close", func() bool { return !w.taking() })
	stop()
	_, stop = w.start()
	time.Sleep(50 * time.Millisecond)
	if w.taking() {
		t.Error("a restart gave it another day")
	}
	before := beats()
	w.api.Fail("heartbeat", fakeapi.Failure{})
	wait(t, "the node to open", func() bool { return beats() > before && w.taking() })

	// A changed address closes it until the address is back.
	w.api.Update(nodeID, func(n *fakeapi.Node) { n.Address = "127.0.0.9" })
	wait(t, "the node to close", func() bool { return !w.taking() })
	w.api.Update(nodeID, func(n *fakeapi.Node) { n.Address = "127.0.0.1" })
	wait(t, "the node to open", w.taking)

	host, _, got := w.host(w.api.Token(region, "alias"))
	if got != ready {
		t.Fatal(got)
	}
	w.api.Update(nodeID, func(n *fakeapi.Node) { n.Status = "removed" })
	if got, err := w.read(host); err != nil || got != `{"type":"drain"}` {
		t.Errorf("a removed node told its client %q %v", got, err)
	}
	for {
		if _, err := w.read(host); err != nil {
			if websocket.CloseStatus(err) != 1001 {
				t.Errorf("then closed it with %v", err)
			}
			break
		}
	}
	if err := stop(); !errors.Is(err, ErrStopped) {
		t.Errorf("a removed node ended with %v", err)
	}
	if err := w.ended(); !errors.Is(err, ErrStopped) || !strings.Contains(w.status(), "state=removed") {
		t.Errorf("started again it ended with %v", err)
	}

	// Submitted and approved again, it joins with a new code.
	w.ahead.Store(0)
	w.joined()
}

func TestN29NothingSecretIsLogged(t *testing.T) {
	w := newWorld(t, "sponsor")
	code := w.api.Code(nodeID)
	w.putCode(code)
	_, stop := w.start()
	wait(t, "the node to join", func() bool { return w.taking() && w.api.Update(nodeID, nil).Beats > 2 })
	own, old := w.api.Token(region, "alias"), w.api.Token("", "account-id")
	w.pair(own, own)
	w.host(old)
	w.api.Fail("heartbeat", fakeapi.Failure{Status: 503, Code: "unavailable"})
	time.Sleep(100 * time.Millisecond)
	w.srv.Close()
	time.Sleep(100 * time.Millisecond)
	stop()
	kept := w.log.String() + w.status()
	seen := append(w.api.Seen(), code, own, old, "alias", "account-id")
	if len(seen) < 8 {
		t.Fatal("the account service saw too little")
	}
	for _, secret := range seen {
		if secret != "" && strings.Contains(kept, secret) {
			t.Errorf("%.6s... is in the log", secret)
		}
	}
	state, _ := os.ReadFile(filepath.Join(w.dir, stateFile))
	if strings.Contains(string(state), code) {
		t.Error("the code is in the state file")
	}
}

func TestHeartbeatRevokesOnlyRemovedFamilies(t *testing.T) {
	for _, operator := range []string{"yuyu", "sponsor"} {
		t.Run(operator, func(t *testing.T) {
			w := newWorld(t, operator)
			_, stop := w.joined()
			target := region
			if operator == "yuyu" {
				target = ""
			}
			removed := w.api.FamilyToken(target, "same", "removed")
			kept := w.api.FamilyToken(region, "same", "kept")
			host, peer, upstream := w.pair(removed, kept)
			survivor, device, downstream := w.pair(kept, removed)
			w.api.Update(nodeID, func(n *fakeapi.Node) { n.Revoked = []string{"removed"} })
			if _, err := w.read(host); websocket.CloseStatus(err) != 4401 {
				t.Fatalf("removed host: %v", err)
			}
			if _, err := w.read(peer); websocket.CloseStatus(err) != 4404 {
				t.Errorf("only the host was revoked: got %v, want offline", err)
			}
			if _, err := w.read(device); websocket.CloseStatus(err) != 4403 {
				t.Fatalf("removed device: %v", err)
			}
			if _, _, got := w.host(removed); got != "4401" {
				t.Fatalf("reused credential: %s", got)
			}
			if err := survivor.Write(t.Context(), websocket.MessageText, []byte(relay.Ping)); err != nil {
				t.Fatal(err)
			}
			if got, err := w.read(survivor); err != nil || got != relay.Pong {
				t.Fatalf("unrelated host: %s %v", got, err)
			}
			upstream.CloseNow()
			downstream.CloseNow()
			survivor.CloseNow()
			if err := stop(); err != nil {
				t.Fatal(err)
			}

			// Restart while the account service is unavailable, then catch up.
			w.api.Fail("heartbeat", fakeapi.Failure{Status: 503, Code: "unavailable"})
			w.start()
			wait(t, "restart", w.taking)
			reconnected, _, got := w.host(removed)
			if got != ready {
				t.Fatalf("before first update: %s", got)
			}
			w.api.Fail("heartbeat", fakeapi.Failure{})
			if _, err := w.read(reconnected); websocket.CloseStatus(err) != 4401 {
				t.Fatalf("after restart: %v", err)
			}
			w.pair(kept, kept)
		})
	}
}

func TestHeartbeatRevocationsOnKeyRotation(t *testing.T) {
	w := newWorld(t, "sponsor")
	_, stop := w.joined()
	if err := stop(); err != nil {
		t.Fatal(err)
	}
	w.api.Update(nodeID, func(n *fakeapi.Node) { n.Revoked = []string{"removed"} })
	// Start with a previous token key and take exactly one heartbeat.
	n, err := New(Options{Account: w.srv.URL, Dir: w.dir})
	if err != nil {
		t.Fatal(err)
	}
	old, _, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	n.state.TokenKeys = map[string]string{"previous": relay.Encode(old)}
	n.applyRole()
	if err := n.report(t.Context(), nil); err != nil {
		t.Fatal(err)
	}
	if !n.verifier.Revoked("removed") {
		t.Fatal("missed the first snapshot signed with the new token key")
	}
}
