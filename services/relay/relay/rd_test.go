package relay

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/coder/websocket"
)

type rdTestGrant struct {
	account, family string
	generation      int64
	expires         time.Time
}

func (g rdTestGrant) Deadline() time.Time { return time.Time{} }
func (g rdTestGrant) RDClaims() (string, string, int64, time.Time) {
	return g.account, g.family, g.generation, g.expires
}

type rdTestAdmission struct {
	keyAdmission
	grants      map[string]rdTestGrant
	beforeRenew func()
}

func (a *rdTestAdmission) DeviceGrant(_ context.Context, _ string, msg DeviceMessage, _ Grant) (Grant, error) {
	return a.grants[msg.Credential], nil
}

func (a *rdTestAdmission) Renew(_ context.Context, _ string, _ Grant, credential string) (Grant, error) {
	if a.beforeRenew != nil {
		a.beforeRenew()
	}
	return a.grants[credential], nil
}

func testRDRelay(t *testing.T) (*Relay, *rdTestAdmission) {
	t.Helper()
	later := time.Now().Add(time.Hour)
	a := &rdTestAdmission{grants: map[string]rdTestGrant{
		"host":  {"a", "host", 7, later},
		"one":   {"a", "device", 7, later},
		"two":   {"a", "tablet", 7, later},
		"other": {"b", "guest", 7, later},
		"old":   {"a", "device", 6, later},
		"short": {"a", "device", 7, time.Now().Add(time.Second)},
	}}
	origin := func(*http.Request) string { return "https://node.example" }
	r, err := New(Options{
		Admission: &keyAdmission{}, Origin: origin, Address: origin,
		RDAdmission: a, RDOrigin: origin,
	})
	if err != nil {
		t.Fatal(err)
	}
	r.SetRDPolicy(RDPolicy{Generation: 7, BytesPerSecond: 1000, MaxStreams: 3, Expires: time.Now().Add(time.Minute)})
	t.Cleanup(func() { r.SetRDPolicy(RDPolicy{}) })
	return r, a
}

func testRDHost(t *testing.T, r *Relay, id string, grant Grant) *socket {
	t.Helper()
	r.mu.Lock()
	defer r.mu.Unlock()
	rm := &room{
		roomKey: roomKey{id: id, rd: true},
		hosts:   make(map[*socket]struct{}), devices: make(map[*socket]struct{}), waiting: make(map[string]*socket),
	}
	s := &socket{rd: r, kind: kindHost, room: rm, state: ready, grant: grant, dead: make(chan struct{}), out: make(chan frame, queueLength)}
	if !r.installRDGrant(s, grant) {
		t.Fatal("host grant refused")
	}
	rm.host = s
	rm.hosts[s] = struct{}{}
	r.rooms[rm.roomKey] = rm
	return s
}

func testRDConnect(host *socket, credential string) *socket {
	r := host.rd
	s := &socket{rd: r, kind: kindDevice, room: host.room, state: opened, dead: make(chan struct{}), out: make(chan frame, queueLength)}
	r.mu.Lock()
	host.room.devices[s] = struct{}{}
	r.deviceMessage(s, websocket.MessageText, []byte(`{"type":"connect","token":"`+credential+`"}`))
	return s
}

func TestRDConcurrentReservations(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r, a := testRDRelay(t)
		hosts := []*socket{testRDHost(t, r, "left", a.grants["host"]), testRDHost(t, r, "right", a.grants["host"])}
		other := testRDHost(t, r, "guest", a.grants["other"])
		for _, credential := range []string{"old", "other", "missing"} {
			if d := testRDConnect(hosts[0], credential); d.code != CloseForbidden {
				t.Fatalf("invalid grant got %d", d.code)
			}
		}
		var wg sync.WaitGroup
		var devices [12]*socket
		for i := range devices {
			wg.Go(func() {
				devices[i] = testRDConnect(hosts[i%len(hosts)], []string{"one", "two"}[i%2])
			})
		}
		wg.Wait()
		accepted := 0
		for _, d := range devices {
			switch {
			case d.state == waiting && !d.ended:
				accepted++
			case d.code != CloseRDStreams:
				t.Fatalf("unexpected close %d", d.code)
			}
		}
		if accepted != 3 || testRDConnect(other, "other").ended {
			t.Fatalf("account isolation failed, accepted %d", accepted)
		}
		if got := r.RDStats(); got.Streams != 4 || got.RejectedStreams != 9 || got.RejectedBandwidth != 0 {
			t.Fatalf("counts %+v", got)
		}
		time.Sleep(AcceptTimeout)
		synctest.Wait()
		if got := r.RDStats(); got.Streams != 0 || len(r.rd.used) != 0 {
			t.Fatalf("accept timeout leaked a slot %+v", got)
		}
		d := testRDConnect(hosts[0], "one")
		r.mu.Lock()
		r.end(d, CloseNormal, CloseNormal)
		r.end(d, CloseNormal, CloseNormal)
		r.mu.Unlock()
		if d.code != CloseNormal || r.RDStats().Streams != 0 {
			t.Fatal("cancellation must release exactly one slot")
		}
	})
}

func TestRDDeadlinesAndRenewals(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r, a := testRDRelay(t)
		host := testRDHost(t, r, "host", a.grants["host"])
		lapsed := testRDConnect(host, "short")
		current := testRDConnect(host, "short")
		r.message(current, websocket.MessageText, []byte(`{"type":"token","token":"one"}`))
		time.Sleep(time.Second)
		synctest.Wait()
		if lapsed.code != CloseForbidden || current.ended || r.RDStats().Streams != 1 {
			t.Fatal("the device expiry must be independent of the accept timeout")
		}
		r.message(current, websocket.MessageText, []byte(`{"type":"token","token":"two"}`))
		if current.code != CloseForbidden || r.RDStats().Streams != 0 {
			t.Fatal("renewal changed the login")
		}
		h := testRDHost(t, r, "short", rdTestGrant{"a", "host", 7, time.Now().Add(time.Second)})
		d := testRDConnect(h, "one")
		time.Sleep(time.Second)
		synctest.Wait()
		if h.code != CloseUnauthorized || d.code != CloseOffline || r.RDStats().Streams != 0 {
			t.Fatal("a device survived its host's strict deadline")
		}
		d = testRDConnect(host, "one")
		a.beforeRenew = func() { r.Revoke(func(grant Grant) bool { return grant == a.grants["one"] }) }
		r.message(d, websocket.MessageText, []byte(`{"type":"token","token":"one"}`))
		if d.code != CloseForbidden || r.RDStats().Streams != 0 {
			t.Fatal("renewal survived concurrent revocation")
		}
	})
}

func TestRDLeaseAndDrain(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r, a := testRDRelay(t)
		h := testRDHost(t, r, "host", a.grants["host"])
		p := r.rd.policy
		p.Expires = time.Now().Add(15 * time.Second)
		r.SetRDPolicy(p)
		time.Sleep(time.Second)
		p.Expires = p.Expires.Add(time.Second)
		r.SetRDPolicy(p)
		time.Sleep(14 * time.Second)
		synctest.Wait()
		if h.ended {
			t.Fatal("old policy timer closed the renewed lease")
		}
		d := testRDConnect(h, "one")
		time.Sleep(time.Second)
		synctest.Wait()
		if !d.ended || !h.ended || r.RDStats().Generation != 0 || r.RDStats().Streams != 0 {
			t.Fatal("lease expired with a pending device")
		}
		p.Generation++
		p.Expires = time.Now().Add(time.Minute)
		r.SetRDPolicy(p)
		for gen, want := range map[int64]int{7: 404, 8: 200, 0: 404} {
			w := httptest.NewRecorder()
			r.ServeRDHTTP(w, httptest.NewRequest(http.MethodGet, "/v1", nil), gen)
			if w.Code != want {
				t.Fatalf("listener %d got %d", gen, w.Code)
			}
		}
		h = testRDHost(t, r, "next", rdTestGrant{"a", "host", 8, time.Now().Add(time.Minute)})
		r.Drain()
		r.Undrain()
		if !h.ended || r.RDStats().Generation != 0 {
			t.Fatal("drain left the listener active")
		}
	})
}

func joinRDTestPair(r *Relay, d *socket) *socket {
	r.mu.Lock()
	delete(d.room.waiting, d.token)
	d.state = joined
	accept := &socket{rd: r, room: d.room, kind: kindAccept, state: joined, pair: d, dead: make(chan struct{})}
	d.pair = accept
	d.room.accepts++
	r.stopTimer(d)
	r.mu.Unlock()
	return accept
}

func TestRDBandwidthRecovery(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r, a := testRDRelay(t)
		host := testRDHost(t, r, "host", a.grants["host"])
		watching := testRDConnect(host, "one")
		joinRDTestPair(r, watching)
		r.writtenRD(watching, 4749)
		if testRDConnect(host, "one").ended {
			t.Fatal("below the high watermark")
		}
		r.writtenRD(watching, 1)
		if d := testRDConnect(host, "one"); d.code != CloseRDBandwidth || watching.ended {
			t.Fatal("a full listener must only refuse new streams")
		}
		time.Sleep(5 * time.Second)
		r.writtenRD(watching, 4500)
		time.Sleep(5 * time.Second)
		if d := testRDConnect(host, "one"); d.code != CloseRDBandwidth {
			t.Fatal("exactly 90 percent should not reopen the listener")
		}
		time.Sleep(5*time.Second - time.Millisecond)
		if d := testRDConnect(host, "one"); d.code != CloseRDBandwidth {
			t.Fatal("reopened too early")
		}
		time.Sleep(time.Millisecond)
		if testRDConnect(host, "one").ended {
			t.Fatal("failed to reopen after sustained recovery")
		}
		if st := r.RDStats(); st.BytesOut != 9250 || st.RejectedBandwidth != 3 || st.RejectedStreams != 0 {
			t.Fatalf("bandwidth counters %+v", st)
		}
	})
}

func TestRDSharedBudgetAndStalledPair(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r, a := testRDRelay(t)
		host := testRDHost(t, r, "host", a.grants["host"])
		d := testRDConnect(host, "one")
		other := testRDConnect(testRDHost(t, r, "guest", a.grants["other"]), "other")
		accept := joinRDTestPair(r, d)

		f := frame{typ: websocket.MessageBinary, data: make([]byte, 250)}
		start := time.Now()
		for _, s := range []*socket{d, accept, other} {
			if !r.waitRD(s, f, time.Second) {
				t.Fatal("unexpected queue timeout")
			}
		}
		if elapsed := time.Since(start); elapsed != time.Second {
			t.Fatalf("both directions must share one account budget, took %v", elapsed)
		}
		if r.waitRD(accept, f, time.Millisecond) || d.code != CloseRDBandwidth || accept.code != CloseRDBandwidth {
			t.Fatal("stalled writer did not close the pair")
		}
		if !r.waitRD(other, f, 250*time.Millisecond) || r.RDStats().Streams != 1 || r.RDStats().RejectedBandwidth != 1 {
			t.Fatal("a rejected reservation delayed the next pair")
		}
	})
}

func TestRDNewAccountCanJoinAtCapacity(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r, a := testRDRelay(t)
		host := testRDHost(t, r, "host", a.grants["host"])
		watching := testRDConnect(host, "one")
		r.writtenRD(watching, 4750)
		if d := testRDConnect(host, "two"); d.code != CloseRDBandwidth {
			t.Fatal("full account added a stream")
		}
		guest := testRDHost(t, r, "guest", a.grants["other"])
		if d := testRDConnect(guest, "other"); d.ended || watching.ended {
			t.Fatal("one full account excluded another account")
		}
	})
}

func TestRDAccountSharesAcrossRooms(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r, a := testRDRelay(t)
		left := testRDConnect(testRDHost(t, r, "left", a.grants["host"]), "one")
		right := testRDConnect(testRDHost(t, r, "right", a.grants["host"]), "two")
		other := testRDConnect(testRDHost(t, r, "guest", a.grants["other"]), "other")
		f := frame{typ: websocket.MessageBinary, data: make([]byte, 125)}
		start := time.Now()
		if !r.waitRD(left, f, time.Second) || !r.waitRD(other, f, time.Second) || !r.waitRD(right, f, time.Second) {
			t.Fatal("unexpected write timeout")
		}
		if got := time.Since(start); got != 250*time.Millisecond {
			t.Fatalf("two rooms should share one half of the node, took %v", got)
		}
		r.mu.Lock()
		r.end(other, CloseNormal, CloseNormal)
		r.mu.Unlock()
		start = time.Now()
		if !r.waitRD(left, frame{data: make([]byte, 500)}, time.Second) || time.Since(start) > 500*time.Millisecond {
			t.Fatal("remaining account did not regain full rate")
		}
	})
}

func TestRDTopAccountUsesRecentSuccessfulWrites(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r, a := testRDRelay(t)
		first := testRDConnect(testRDHost(t, r, "first", a.grants["host"]), "one")
		second := testRDConnect(testRDHost(t, r, "second", a.grants["other"]), "other")
		r.writtenRD(first, 100)
		r.writtenRD(second, 110)
		if r.RDStats().TopAccount != "b" {
			t.Fatal("omitted the busiest account")
		}
		r.writtenRD(&socket{kind: kindAccept, pair: first}, 10)
		if r.RDStats().TopAccount != "a" {
			t.Fatal("both directions must count, with stable ties")
		}
		time.Sleep(rdInterval)
		if st := r.RDStats(); st.TopAccount != "" || st.BytesOut != 220 {
			t.Fatal("idle window retained an alias or lost the aggregate")
		}
	})
}

func TestRDAdmissionUsesOnlyTheRequestingShare(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r, a := testRDRelay(t)
		host := testRDHost(t, r, "host", a.grants["host"])
		guest := testRDHost(t, r, "guest", a.grants["other"])
		first := testRDConnect(host, "one")
		second := testRDConnect(guest, "other")
		r.writtenRD(first, 2375)
		if d := testRDConnect(host, "two"); d.code != CloseRDBandwidth {
			t.Fatal("a full share admitted a new pair")
		}
		if d := testRDConnect(guest, "other"); d.ended || first.ended || second.ended {
			t.Fatal("a busy share blocked a different account")
		}
	})
}

func TestRDRejoiningKeepsRecentUsageWithoutHoldingAShare(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r, a := testRDRelay(t)
		host := testRDHost(t, r, "host", a.grants["host"])
		watching := testRDConnect(host, "one")
		testRDConnect(testRDHost(t, r, "guest", a.grants["other"]), "other")
		r.writtenRD(watching, 2375)
		r.mu.Lock()
		r.end(watching, CloseNormal, CloseNormal)
		remaining := r.rd.share()
		r.mu.Unlock()
		if remaining != 1000 {
			t.Fatal("an idle account kept a share")
		}
		if testRDConnect(host, "one").ended {
			t.Fatal("could not reconnect the first pair")
		}
		if next := testRDConnect(host, "two"); next.code != CloseRDBandwidth || r.RDStats().TopAccount != "a" {
			t.Fatal("rejoining erased recent usage")
		}
	})
}
