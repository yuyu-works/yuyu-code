package node

import (
	"context"
	"crypto/ed25519"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/certs"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/node/fakeapi"
	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

type rdWorld struct {
	*world
	client      *http.Client
	address, id string
	key         ed25519.PrivateKey
}

func startRD(t *testing.T) (*rdWorld, func() error) {
	t.Helper()
	return startRDIn(t, newWorld(t, "sponsor"), 0)
}

// startRDIn starts a sponsor node in w with leases of the given length, 0 for the longest.
func startRDIn(t *testing.T, w *world, lease time.Duration) (*rdWorld, func() error) {
	t.Helper()
	_, stop := w.joined()
	row := w.api.Update(nodeID, nil)
	if row.RDCores < 1 || row.RDVersion != 1 || row.RDGeneration != 0 {
		t.Fatalf("unexpected initial report: %+v", row.RDReport)
	}
	// Use the ordinary listener's SPKI pin for discovery and every upgrade.
	client := &http.Client{
		Transport: &http.Transport{DisableKeepAlives: true, TLSClientConfig: &tls.Config{
			InsecureSkipVerify: true,
			VerifyConnection: func(state tls.ConnectionState) error {
				if certs.Pin(state.PeerCertificates[0]) != row.Pin {
					return errors.New("wrong node pin")
				}
				return nil
			},
		}},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	pub, key, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	p := fakeapi.RDPolicy{V: 1, Enabled: true, Generation: 7, Port: freePort(t), LimitMbps: 37, MaxStreams: 1, Lifetime: lease}
	d := &rdWorld{world: w, client: client, address: fmt.Sprintf("127.0.0.1:%d", p.Port), id: relay.HostID(pub), key: key}
	w.api.Update(nodeID, func(n *fakeapi.Node) { n.RDPolicy = p })
	d.waitReady(p.Generation)
	return d, stop
}

func (d *rdWorld) available() bool {
	ctx, cancel := context.WithTimeout(d.t.Context(), time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, "https://"+d.address+"/v1", nil)
	res, err := d.client.Do(req)
	if err != nil {
		return false
	}
	defer res.Body.Close()
	var info relay.Info
	return res.StatusCode == 200 && json.NewDecoder(res.Body).Decode(&info) == nil &&
		info.Protocol == 1 && slices.Contains(info.Features, "rd-relay-v1")
}

func (d *rdWorld) waitReady(generation int64) {
	d.t.Helper()
	wait(d.t, "a confirmed generation and dedicated listener", func() bool {
		return d.api.Update(nodeID, nil).RDGeneration == generation && d.available()
	})
}

func (d *rdWorld) socket(suffix string) *websocket.Conn {
	d.t.Helper()
	ctx, cancel := context.WithTimeout(d.t.Context(), 5*time.Second)
	defer cancel()
	c, _, err := websocket.Dial(ctx, "wss://"+d.address+"/v1/rd/hosts/"+d.id+suffix, &websocket.DialOptions{HTTPClient: d.client})
	if err != nil {
		d.t.Fatal(err)
	}
	d.t.Cleanup(func() { c.CloseNow() })
	return c
}

func (d *rdWorld) signIn(c *websocket.Conn, origin, token string) {
	d.t.Helper()
	raw, err := d.read(c)
	var challenge struct{ Nonce string }
	if err != nil || json.Unmarshal([]byte(raw), &challenge) != nil || !relay.IsToken(challenge.Nonce) {
		d.t.Fatalf("host challenge: %v", err)
	}
	d.send(c, map[string]string{
		"type": "sign-in", "token": token, "publicKey": relay.Encode(d.key.Public().(ed25519.PublicKey)),
		"signature": relay.Encode(ed25519.Sign(d.key, relay.SignInText(origin, d.id, challenge.Nonce))),
	})
}

func (d *rdWorld) hostRD(token string) *websocket.Conn {
	d.t.Helper()
	c := d.socket("")
	d.signIn(c, "https://"+d.address, token)
	if msg, err := d.read(c); err != nil || msg != ready {
		d.t.Fatalf("dedicated sign-in: %q %v", msg, err)
	}
	return c
}

func (d *rdWorld) device(token string) *websocket.Conn {
	d.t.Helper()
	c := d.socket("/connect")
	d.send(c, map[string]string{"type": "connect", "token": token})
	return c
}

func (d *rdWorld) accept(host, device *websocket.Conn) *websocket.Conn {
	d.t.Helper()
	raw, err := d.read(host)
	var incoming struct{ Token string }
	if err != nil || json.Unmarshal([]byte(raw), &incoming) != nil || !relay.IsToken(incoming.Token) {
		d.t.Fatalf("incoming: %v", err)
	}
	accept := d.socket("/accept/" + incoming.Token)
	if msg, err := d.read(device); err != nil || msg != `{"type":"joined"}` {
		d.t.Fatalf("join: %q %v", msg, err)
	}
	d.pass(accept, device, 19000)
	d.pass(device, accept, 11000)
	return accept
}

func (d *rdWorld) closed(c *websocket.Conn, code websocket.StatusCode) {
	d.t.Helper()
	_, err := d.read(c)
	if err == nil || errors.Is(err, context.DeadlineExceeded) || (code != 0 && websocket.CloseStatus(err) != code) {
		d.t.Fatalf("expected close %d, got %v", code, err)
	}
}

func (d *rdWorld) ping(c *websocket.Conn) {
	d.t.Helper()
	if err := c.Write(d.t.Context(), websocket.MessageText, []byte(relay.Ping)); err != nil {
		d.t.Fatal(err)
	}
	if got, err := d.read(c); err != nil || got != relay.Pong {
		d.t.Fatalf("ping: %q %v", got, err)
	}
}

func TestHeartbeatCountsHostOnceAcrossListeners(t *testing.T) {
	d, _ := startRD(t)
	token := d.api.RDToken(nodeID, "alias", "host")
	control := d.dial("/v1/hosts/" + d.id)
	d.signIn(control, fmt.Sprintf("https://127.0.0.1:%d", d.port), token)
	if got, err := d.read(control); err != nil || got != ready {
		t.Fatalf("ordinary sign-in: %q %v", got, err)
	}
	check := func(sockets int) {
		t.Helper()
		// Wait for two more serial heartbeats so any in-flight sample taken before sign-in
		// has already landed, then check computers strictly on the same heartbeat.
		before := d.api.Update(nodeID, nil).Beats
		var got map[string]any
		wait(t, fmt.Sprintf("%d sockets in a settled heartbeat", sockets), func() bool {
			row := d.api.Update(nodeID, nil)
			if row.Beats < before+2 {
				return false
			}
			var h map[string]any
			if err := json.Unmarshal([]byte(row.LastHeartbeat), &h); err != nil {
				t.Fatal(err)
			}
			if h["tcpConnections"] != float64(sockets) {
				return false
			}
			got = h
			return true
		})
		if got["computers"] != 1.0 {
			t.Fatalf("got %v hosts for %d sockets, want 1", got["computers"], sockets)
		}
	}
	check(1)
	d.hostRD(token)
	check(2)
	control.CloseNow()
	check(1)
}

func TestRDListenerIsolationAndAccounting(t *testing.T) {
	d, _ := startRD(t)
	if status, _ := d.get("/v1/rd/hosts/" + d.id); status != 404 {
		t.Fatalf("ordinary listener accepts a dedicated route: %d", status)
	}
	res, err := d.client.Get("https://" + d.address + "/v1/hosts/" + d.id)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 404 {
		t.Fatalf("dedicated listener accepts an ordinary route: %d", res.StatusCode)
	}
	_, body := d.get("/v1")
	var info relay.Info
	if json.Unmarshal([]byte(body), &info) != nil || slices.Contains(info.Features, "rd-relay-v1") {
		t.Fatal("unexpected ordinary capabilities")
	}

	// One key and one node token work on both origins, with separate rooms.
	token := d.api.RDToken(nodeID, "alias", "host")
	origin := fmt.Sprintf("https://127.0.0.1:%d", d.port)
	control := d.dial("/v1/hosts/" + d.id)
	d.signIn(control, origin, token)
	if got, err := d.read(control); err != nil || got != ready {
		t.Fatalf("ordinary sign-in: %q %v", got, err)
	}
	wrongOrigin := d.socket("")
	d.signIn(wrongOrigin, origin, token)
	d.closed(wrongOrigin, 4401)
	viewer := d.api.RDToken(nodeID, "alias", "viewer")
	d.closed(d.device(viewer), 4404)
	host := d.hostRD(token)
	d.closed(d.device(d.api.RDToken(nodeID, "other", "viewer")), 4403)
	device := d.device(viewer)
	wait(t, "pending reservation", func() bool { return d.api.Update(nodeID, nil).RDStreams == 1 })
	other := d.api.RDToken(nodeID, "alias", "other-device")
	d.closed(d.device(other), 4431)
	d.accept(host, device)
	d.closed(d.device(other), 4431)
	wait(t, "both stream refusals and forwarded bytes", func() bool {
		n := d.api.Update(nodeID, nil)
		return n.RDRejectedStreams == 2 && n.RDBytesOut >= 30000
	})
	n := d.api.Update(nodeID, nil)
	if n.RDStreams != 1 || n.RDRejectedBandwidth != 0 || n.RDBytesOut > 32000 || n.BootBytes < n.RDBytesOut || n.BootBytes > 34000 {
		t.Fatalf("wrong usage: %+v, total %d", n.RDReport, n.BootBytes)
	}

	d.api.Update(nodeID, func(n *fakeapi.Node) { n.RDPolicy.Generation++ })
	d.closed(device, 0)
	d.waitReady(n.RDGeneration + 1)
	stale := d.socket("")
	d.signIn(stale, "https://"+d.address, token)
	d.closed(stale, 4401)
	d.hostRD(d.api.RDToken(nodeID, "alias", "host"))
	d.api.Update(nodeID, func(n *fakeapi.Node) { n.RDPolicy.Enabled = false })
	wait(t, "dedicated shutdown", func() bool { return d.api.Update(nodeID, nil).RDGeneration == 0 && !d.available() })
	d.ping(control)
}

func TestRDHeartbeatOmitsAccounts(t *testing.T) {
	const alias = "0123456789abcdef0123456789abcdef"
	for _, tc := range []struct {
		name, account string
	}{
		{"node alias", alias},
		{"plain account", "sample-account"},
		{"uppercase", "0123456789abcdef0123456789abcdeF"},
		{"short", alias[:31]},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d, _ := startRD(t)
			host := d.hostRD(d.api.RDToken(nodeID, tc.account, "host"))
			viewer := d.device(d.api.RDToken(nodeID, tc.account, "viewer"))
			d.accept(host, viewer)
			wait(t, "a signed heartbeat covering both directions", func() bool {
				return d.api.Update(nodeID, nil).RDBytesOut >= 30000
			})
			if _, present := d.heartbeat()["rdTopAccount"]; present {
				t.Fatal("sent account data in a heartbeat")
			}
		})
	}
}

func TestRDRenewAndRevoke(t *testing.T) {
	d, _ := startRD(t)
	token := func(family string) string { return d.api.RDToken(nodeID, "alias", family) }
	host := d.hostRD(token("host"))
	device := d.device(token("viewer"))
	accept := d.accept(host, device)
	renew := func(c *websocket.Conn, family string) {
		d.send(c, map[string]string{"type": "token", "token": token(family)})
	}
	renew(host, "host")
	renew(device, "viewer")
	d.ping(host)
	d.ping(device)
	d.pass(accept, device, 512)
	renew(device, "new-login")
	d.closed(device, 4403)
	d.closed(accept, 0)
	d.ping(host)

	removed := token("removed")
	device = d.device(removed)
	accept = d.accept(host, device)
	d.api.Update(nodeID, func(n *fakeapi.Node) { n.Revoked = []string{"removed"} })
	d.closed(device, 4403)
	d.closed(accept, 0)
	d.closed(d.device(removed), 4403)

	device = d.device(token("viewer"))
	accept = d.accept(host, device)
	d.api.Update(nodeID, func(n *fakeapi.Node) { n.Revoked = []string{"removed", "host"} })
	d.closed(host, 4401)
	d.closed(device, 4404)
	d.closed(accept, 0)
	wait(t, "revoked reservations to return", func() bool { return d.api.Update(nodeID, nil).RDStreams == 0 })
}

func TestRDLeaseExpiresAndRestartsClosed(t *testing.T) {
	d, stop := startRD(t)
	// Stop while the lease is still valid. A restart must not trust it.
	first := d.api.Update(nodeID, nil)
	d.hostRD(d.api.RDToken(nodeID, "alias", "host")).CloseNow()
	wait(t, "first boot usage", func() bool { return d.api.Update(nodeID, nil).RDBytesOut > 0 })
	d.api.Fail("heartbeat", fakeapi.Failure{Status: 503})
	if err := stop(); err != nil {
		t.Fatal(err)
	}
	d.start()
	wait(t, "ordinary listener after restart", d.taking)
	if d.available() {
		t.Fatal("reused a lease from disk")
	}
	d.api.Fail("heartbeat", fakeapi.Failure{})
	wait(t, "a new boot report", func() bool { return d.api.Update(nodeID, nil).BootID != first.BootID })
	d.waitReady(first.RDGeneration)
	if row := d.api.Update(nodeID, nil); row.RDBytesOut != 0 || row.RDStreams != 0 {
		t.Fatal("a new boot inherited remote desktop usage")
	}

	host := d.hostRD(d.api.RDToken(nodeID, "alias", "host"))
	device := d.device(d.api.RDToken(nodeID, "alias", "viewer"))
	accept := d.accept(host, device)

	// Apply a shorter lease before cutting contact with the service.
	before := d.api.Update(nodeID, func(n *fakeapi.Node) { n.RDPolicy.Lifetime = time.Second })
	wait(t, "the shorter lease", func() bool { return d.api.Update(nodeID, nil).Beats >= before.Beats+2 })
	d.api.Fail("heartbeat", fakeapi.Failure{Status: 503})
	d.closed(device, 0)
	d.closed(accept, 0)
	d.closed(host, 0)
	if d.available() || !d.taking() {
		t.Fatal("lost contact must close only the dedicated listener")
	}
}

func TestRDAcknowledgementNeedsPortAndRevocations(t *testing.T) {
	w := newWorld(t, "sponsor")
	w.joined()
	occupied, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer occupied.Close()
	p := fakeapi.RDPolicy{V: 1, Enabled: true, Generation: 7, Port: occupied.Addr().(*net.TCPAddr).Port, LimitMbps: 37, MaxStreams: 3}
	check := func(why string, change func(*fakeapi.Node)) {
		t.Helper()
		before := w.api.Update(nodeID, change)
		wait(t, "heartbeat after "+why, func() bool { return w.api.Update(nodeID, nil).Beats >= before.Beats+2 })
		if w.api.Update(nodeID, nil).RDGeneration != 0 || w.api.RDToken(nodeID, "alias", "viewer") != "" || !w.taking() {
			t.Fatalf("failed to isolate %s", why)
		}
	}
	check("port conflict", func(n *fakeapi.Node) { n.RDPolicy = p })
	p.Port = freePort(t)
	p.Generation++
	check("invalid revocation snapshot", func(n *fakeapi.Node) {
		n.RDPolicy = p
		n.Revoked = []string{"duplicate", "duplicate"}
	})
	w.api.Update(nodeID, func(n *fakeapi.Node) { n.Revoked = nil })
	wait(t, "recovery", func() bool { return w.api.Update(nodeID, nil).RDGeneration == p.Generation })
}

func TestRDPolicyCannotRollBack(t *testing.T) {
	d, _ := startRD(t)
	initial := d.api.Update(nodeID, nil).RDPolicy
	for _, change := range []func(*fakeapi.RDPolicy){
		func(p *fakeapi.RDPolicy) { p.Generation-- },
		func(p *fakeapi.RDPolicy) { p.MaxStreams++ },
		func(p *fakeapi.RDPolicy) { p.LimitMbps++ },
	} {
		before := d.api.Update(nodeID, func(n *fakeapi.Node) {
			n.RDPolicy = initial
			change(&n.RDPolicy)
		})
		wait(t, "repeated invalid policy", func() bool { return d.api.Update(nodeID, nil).Beats >= before.Beats+3 })
		if d.api.Update(nodeID, nil).RDGeneration != 0 || d.available() || !d.taking() {
			t.Fatal("policy rollback or unversioned change took effect")
		}
	}
	d.api.Update(nodeID, func(n *fakeapi.Node) { n.RDPolicy.Generation++ })
	d.waitReady(initial.Generation + 1)
}
