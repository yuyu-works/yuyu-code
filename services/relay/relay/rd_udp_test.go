package relay

import (
	"bytes"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/coder/websocket"
	"github.com/pion/stun/v3"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/stunserver"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/udprelay"
)

const (
	registerUDP = `{"type":"udp","host":{"ufrag":"host","pwd":"hostPassword0123456789"},"device":{"ufrag":"device","pwd":"devicePassword0123456789"}}`
	removeUDP   = `{"type":"udp"}`
)

func udpPair(t *testing.T, r *Relay, a *rdTestAdmission, name, token string) *socket {
	t.Helper()
	g := a.grants["host"]
	g.account = a.grants[token].account
	host := testRDHost(t, r, name, g)
	device := testRDConnect(host, token)
	if device.ended {
		t.Fatalf("connect: %d", device.code)
	}
	s := joinRDTestPair(r, device)
	s.out = make(chan frame, queueLength)
	return s
}

func udpText(t *testing.T, s *socket, msg string, port int) {
	t.Helper()
	s.rd.message(s, websocket.MessageText, []byte(msg))
	want := removeUDP
	if port != 0 {
		want = fmt.Sprintf(`{"type":"udp","port":%d}`, port)
	}
	select {
	case f := <-s.out:
		if f.typ != websocket.MessageText || string(f.data) != want {
			t.Fatalf("got %q, want %q", f.data, want)
		}
	default:
		t.Fatalf("missing response, close %d", s.code)
	}
}

func udpInfo(t *testing.T, r *Relay, enabled bool) {
	t.Helper()
	w := httptest.NewRecorder()
	r.ServeRDHTTP(w, httptest.NewRequest(http.MethodGet, "/v1", nil), 7)
	want := `{"relay":"yuyu","protocol":1,"regions":[],"features":["relay-tokens","rd-relay-v1"],"source":"https://github.com/yuyu-works/yuyu-code"}`
	if enabled {
		want = strings.Replace(want, `"rd-relay-v1"`, `"rd-relay-v1","rd-udp-v1"`, 1)
	}
	if w.Body.String() != want {
		t.Fatalf("unexpected dedicated response: %s", w.Body)
	}
}

func TestRDUDPDisabled(t *testing.T) {
	r, a := testRDRelay(t)
	udpInfo(t, r, false)
	s := udpPair(t, r, a, "host", "one")
	r.message(s, websocket.MessageText, []byte(registerUDP))
	if s.code != CloseMalformed || s.pair.code != CloseMalformed {
		t.Fatal("disabled relay accepted registration")
	}
	r.opts.Features = func() []string { return []string{FeatureDrain, FeatureRDRelay, "rd-udp-v1"} }
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/v1", nil))
	if strings.Contains(w.Body.String(), "rd-") {
		t.Fatal("ordinary listener advertised a desktop feature")
	}
}

func startUDP(t *testing.T, r *Relay) (*stunserver.Server, int) {
	t.Helper()
	f := new(udprelay.Forwarder)
	r.opts.RDUDP = f
	s, err := stunserver.StartWithUDP("127.0.0.1:0", t.Logf, f)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s, f.Port()
}

func TestRDUDPMessage(t *testing.T) {
	r, a := testRDRelay(t)
	srv, port := startUDP(t, r)
	udpInfo(t, r, true)
	s := udpPair(t, r, a, "one", "one")
	udpText(t, s, registerUDP, port)
	udpText(t, s, registerUDP, port)
	other := udpPair(t, r, a, "other", "other")
	udpText(t, other, registerUDP, 0)
	udpText(t, s, removeUDP, 0)
	udpText(t, other, registerUDP, port)
	udpText(t, other, removeUDP, 0)
	maxName := strings.Replace(registerUDP, `"host","pwd"`, `"`+strings.Repeat("+/", 128)+`","pwd"`, 1)
	maxName = strings.Replace(maxName, "hostPassword0123456789", strings.Repeat("0", 256), 1)
	udpText(t, s, maxName+strings.Repeat(" ", 2048-len(maxName)), port)
	srv.Close()
	udpInfo(t, r, false)
	udpText(t, s, registerUDP, 0)
	udpText(t, s, removeUDP, 0)
}

func TestRDUDPRejectsMalformed(t *testing.T) {
	r, a := testRDRelay(t)
	startUDP(t, r)
	for i, msg := range []string{
		`{"type":"udp","device":{}}`, `{"type":"udp","host":null,"device":null}`,
		`{"type":"udp","port":1234}`, `{"type":"udp","host":{}}`, `{"type":"other"}`,
		strings.Replace(registerUDP, `"host","pwd"`, `"abc","pwd"`, 1),
		strings.Replace(registerUDP, `"host","pwd"`, `"ab_c","pwd"`, 1),
		strings.Replace(registerUDP, "hostPassword0123456789", "hostPassword012345678", 1),
		strings.Replace(registerUDP, "devicePassword0123456789", "devicePassword012345678=", 1),
		strings.Replace(registerUDP, "hostPassword0123456789", strings.Repeat("a", 257), 1),
		strings.Replace(registerUDP, `"device","pwd"`, `"`+strings.Repeat("0", 257)+`","pwd"`, 1),
		registerUDP + strings.Repeat(" ", 2049-len(registerUDP)),
	} {
		s := udpPair(t, r, a, fmt.Sprint(i), "one")
		r.message(s, websocket.MessageText, []byte(msg))
		if s.code != CloseMalformed || s.pair.code != CloseMalformed {
			t.Fatalf("malformed request %d: close %d", i, s.code)
		}
	}
	for _, role := range []string{"device", "waiting", "host", "ordinary", "unjoined"} {
		host := testRDHost(t, r, role, a.grants["host"])
		s := testRDConnect(host, "one")
		switch role {
		case "device":
			joinRDTestPair(r, s)
		case "host":
			s = host
		case "ordinary", "unjoined":
			s = joinRDTestPair(r, s)
			if role == "ordinary" {
				s.rd = nil
			} else {
				s.state = opened
			}
		}
		r.message(s, websocket.MessageText, []byte(registerUDP))
		if s.code != CloseMalformed {
			t.Fatalf("%s: close %d", role, s.code)
		}
	}
}

type udpPeers struct {
	a, b   *net.UDPConn
	ha, db []byte
}

func udpSend(t *testing.T, c *net.UDPConn, p []byte) {
	t.Helper()
	if _, err := c.Write(p); err != nil {
		t.Fatal(err)
	}
}

func udpReceive(t *testing.T, c *net.UDPConn) []byte {
	t.Helper()
	c.SetReadDeadline(time.Now().Add(2 * time.Second))
	p := make([]byte, 1600)
	n, err := c.Read(p)
	if err != nil {
		t.Fatal(err)
	}
	return p[:n]
}

func udpQuiet(t *testing.T, c *net.UDPConn) {
	t.Helper()
	req := stun.MustBuild(stun.BindingRequest, stun.TransactionID)
	udpSend(t, c, req.Raw)
	m := stun.Message{Raw: udpReceive(t, c)}
	if m.Decode() != nil || m.Type != stun.BindingSuccess || m.TransactionID != req.TransactionID {
		t.Fatal("unexpected datagram before STUN response")
	}
}

func connectUDP(t *testing.T, s *socket, port int, suffix string) udpPeers {
	t.Helper()
	dial := func() *net.UDPConn {
		c, err := net.DialUDP("udp4", nil, &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: port})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.Close() })
		return c
	}
	msg := strings.ReplaceAll(registerUDP, `"ufrag":"host"`, `"ufrag":"host`+suffix+`"`)
	msg = strings.ReplaceAll(msg, `"ufrag":"device"`, `"ufrag":"device`+suffix+`"`)
	udpText(t, s, msg, port)
	check := func(to, by, pwd string) []byte {
		return stun.MustBuild(stun.BindingRequest, stun.TransactionID, stun.NewUsername(to+suffix+":"+by+suffix), stun.NewShortTermIntegrity(pwd)).Raw
	}
	p := udpPeers{dial(), dial(), check("device", "host", "devicePassword0123456789"), check("host", "device", "hostPassword0123456789")}
	udpSend(t, p.a, p.ha)
	udpSend(t, p.b, p.db)
	if !bytes.Equal(udpReceive(t, p.a), p.db) {
		t.Fatal("wrong ICE check")
	}
	return p
}

func TestRDUDPEnd(t *testing.T) {
	for _, reason := range []string{"accept", "device", "host", "device expiry", "host expiry", "revoke device", "revoke host", "generation", "policy", "lease", "shutdown", "remove", "replace"} {
		t.Run(reason, func(t *testing.T) {
			r, a := testRDRelay(t)
			_, port := startUDP(t, r)
			s := udpPair(t, r, a, "host", "one")
			p := connectUDP(t, s, port, "")
			device := s.pair
			h := device.via
			switch reason {
			case "accept", "device", "host":
				r.mu.Lock()
				r.end(map[string]*socket{"accept": s, "device": device, "host": h}[reason], CloseNormal, CloseNormal)
				r.mu.Unlock()
			case "device expiry", "host expiry":
				target, g := device, a.grants["one"]
				if reason == "host expiry" {
					target, g = h, a.grants["host"]
				}
				g.expires = time.Now().Add(50 * time.Millisecond)
				r.mu.Lock()
				ok := r.installRDGrant(target, g)
				r.mu.Unlock()
				if !ok {
					t.Fatal("renewal failed")
				}
			case "revoke device", "revoke host":
				grant := a.grants["one"]
				if reason == "revoke host" {
					grant = a.grants["host"]
				}
				r.Revoke(func(g Grant) bool { return g == grant })
			case "generation", "lease":
				policy := r.rd.policy
				if reason == "generation" {
					policy.Generation++
				} else {
					policy.Expires = time.Now().Add(50 * time.Millisecond)
				}
				r.SetRDPolicy(policy)
			case "policy":
				r.SetRDPolicy(RDPolicy{})
			case "shutdown":
				r.Shutdown(t.Context())
			case "remove":
				udpText(t, s, removeUDP, 0)
			case "replace":
				udpText(t, s, strings.Replace(registerUDP, `"host","pwd"`, `"next","pwd"`, 1), port)
			}
			if reason != "remove" && reason != "replace" {
				select {
				case <-s.dead:
				case <-time.After(2 * time.Second):
					t.Fatal("pair did not close")
				}
			}
			udpSend(t, p.a, p.ha)
			udpSend(t, p.b, p.db)
			udpSend(t, p.a, []byte{128, 1})
			udpSend(t, p.b, []byte{22})
			udpQuiet(t, p.a)
			udpQuiet(t, p.b)
		})
	}
}

func TestRDUDPBudget(t *testing.T) {
	r, a := testRDRelay(t)
	policy := r.rd.policy
	policy.BytesPerSecond = 8000
	r.SetRDPolicy(policy)
	_, port := startUDP(t, r)
	one := udpPair(t, r, a, "one", "one")
	two := udpPair(t, r, a, "two", "other")
	p := connectUDP(t, one, port, "")
	q := connectUDP(t, two, port, "2")
	// A reply on the same reader also fences the successful write counters.
	udpQuiet(t, q.a)
	if r.RDStats().BytesOut != uint64(len(p.db)+len(q.db)) {
		t.Fatal("charged an unforwarded check")
	}
	before := r.Stats()
	start := r.RDStats()
	data := bytes.Repeat([]byte{128}, 1500)
	// The account burst is 1000 bytes. The whole listener allows 2000.
	udpSend(t, p.a, data)
	udpQuiet(t, p.b)
	udpSend(t, q.a, data[:500])
	if !bytes.Equal(udpReceive(t, q.b), data[:500]) {
		t.Fatal("second account affected")
	}
	udpQuiet(t, q.b)
	after := r.Stats()
	stats := r.RDStats()
	if stats.BytesOut-start.BytesOut != 500 || stats.TopAccount != "b" || stats.RejectedBandwidth != 0 ||
		after.Bytes-before.Bytes != 1000 || after.BytesIn-before.BytesIn != 500 || after.BytesOut-before.BytesOut != 500 || after.WrittenBytes-before.WrittenBytes != 500 {
		t.Fatalf("accounting: %+v -> %+v, %+v -> %+v", before, after, start, stats)
	}
	r.mu.Lock()
	usage := r.rd.usage(one)
	free := usage.free
	r.mu.Unlock()
	r.rd.rate.mu.Lock()
	r.rd.rate.free = time.Now().Add(time.Minute)
	r.rd.rate.mu.Unlock()
	udpSend(t, p.b, data[:500])
	udpQuiet(t, p.a)
	r.mu.Lock()
	charged := usage.free != free
	r.mu.Unlock()
	if charged || r.RDStats() != stats || r.Stats() != after {
		t.Fatal("listener drop charged the account or closed the pair")
	}
	r.rd.rate.mu.Lock()
	r.rd.rate.free = time.Time{}
	r.rd.rate.mu.Unlock()
	r.message(one, websocket.MessageBinary, []byte("tls"))
	if got := <-one.pair.out; string(got.data) != "tls" || !r.waitRD(one.pair, got, time.Second) {
		t.Fatal("TLS stopped after a UDP drop")
	}
}

func TestRDUDPCountsOnlyWrittenPackets(t *testing.T) {
	r, a := testRDRelay(t)
	_, port := startUDP(t, r)
	s := udpPair(t, r, a, "host", "one")
	udpText(t, s, registerUDP, port)

	// Withdraw after the reservation, before the forwarder can write.
	if !r.reserveUDP(s, s.udp, 100) {
		t.Fatal("reservation refused")
	}
	udpText(t, s, removeUDP, 0)
	check := func(n uint64) {
		t.Helper()
		got, rd := r.Stats(), r.RDStats()
		if got.Bytes != 2*n || got.BytesOut != n || got.WrittenBytes != n || rd.BytesOut != n {
			t.Errorf("forwarded %d bytes, got %+v and rdBytesOut=%d", n, got, rd.BytesOut)
		}
	}
	check(0)

	// Only the second check has a verified destination.
	p := connectUDP(t, s, port, "")
	udpQuiet(t, p.a)
	check(uint64(len(p.db)))
}

func TestRDUDPNodeLimit(t *testing.T) {
	for name, inOrder := range map[string]bool{"fair": false, "in order": true} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				r, a := testRDRelay(t)
				const nodeRate, packet, count = 2000, 100, 10
				r.SetRate(nodeRate)
				r.SetLimits(Limits{InOrder: inOrder})
				s := udpPair(t, r, a, "host", "one")
				s.udp = &udpRegistration{remove: func() {}}

				// Fill the burst and keep a normal transfer waiting the entire time.
				ordinary := &socket{room: new(room), dead: make(chan struct{})}
				defer ordinary.close(CloseNormal)
				done := make(chan int, 1)
				start := time.Now()
				go func() {
					n := 0
					for r.waitTurn(ordinary, packet) {
						n += packet
					}
					done <- n
				}()
				synctest.Wait()

				// The desktop is entitled to 1000 bytes per second.
				for i := range count {
					if !r.reserveUDP(s, s.udp, packet) {
						t.Fatalf("UDP packet %d dropped behind ordinary traffic", i)
					}
					time.Sleep(100 * time.Millisecond)
					synctest.Wait()
				}
				ordinary.close(CloseNormal)
				tcp := <-done
				if elapsed := time.Since(start); elapsed != time.Second {
					t.Fatalf("UDP waited for the node: elapsed %v", elapsed)
				}
				want := nodeRate + int(nodeRate*rateBurst/time.Second)
				if total := tcp + count*packet; total != want {
					t.Fatalf("ordinary %d plus UDP %d = %d bytes, want %d with burst", tcp, count*packet, total, want)
				}
			})
		})
	}
}

func TestRDUDPClosingPair(t *testing.T) {
	for _, side := range []string{"accept", "device"} {
		t.Run(side, func(t *testing.T) {
			r, a := testRDRelay(t)
			_, port := startUDP(t, r)
			s := udpPair(t, r, a, "host", "one")
			p := connectUDP(t, s, port, "")
			udpQuiet(t, p.a)
			before := r.Stats()

			// The writer can signal close before the reader reaches end.
			closing := s
			if side == "device" {
				closing = s.pair
			}
			closing.close(CloseGoingAway)
			udpSend(t, p.a, []byte{128, 1})
			udpSend(t, p.b, []byte{128, 2})
			udpQuiet(t, p.a)
			udpQuiet(t, p.b)
			if after := r.Stats(); after != before {
				t.Fatalf("traffic after close signal: %+v -> %+v", before, after)
			}
		})
	}
}
