package relay

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/coder/websocket"
)

func TestLimitsChangeWhileRunning(t *testing.T) {
	given := Limits{MaxConnections: 5, MaxConnectionsPerAddress: 4, QueuedMessages: 3}
	h := newHarness(t, Options{
		ConnectionsPerMinute: 1000, MaxConnections: given.MaxConnections, MaxConnectionsPerAddress: given.MaxConnectionsPerAddress,
		QueuedMessages: given.QueuedMessages,
	})
	path := "/v1/hosts/" + h.id
	refused := func(what, address string, want int) {
		t.Helper()
		if c, status, err := h.dialFrom(address, path); err == nil {
			c.CloseNow()
			t.Errorf("%s: taken", what)
		} else if status != want {
			t.Errorf("%s: refused with %d, not %d", what, status, want)
		}
	}
	taken := func(what, address string) *websocket.Conn {
		t.Helper()
		c, status, err := h.dialFrom(address, path)
		if err != nil {
			t.Fatalf("%s: refused with %d, %v", what, status, err)
		}
		return c
	}
	// Each comes with a challenge, after which a socket is in its room for certain.
	first := taken("the first", "test")
	read(t, first)
	taken("the second", "test")

	h.relay.SetLimits(Limits{MaxConnections: 2})
	refused("one more than the lowered cap", "elsewhere", http.StatusServiceUnavailable)
	send(t, first, websocket.MessageText, []byte(Ping))
	if _, data, err := read(t, first); err != nil || string(data) != Pong {
		t.Errorf("one from before got %q, %v", data, err)
	}
	h.relay.SetLimits(Limits{MaxConnectionsPerAddress: 2})
	refused("one more from an address", "test", http.StatusTooManyRequests)
	taken("another address", "elsewhere")

	// What is left out goes back to what the relay was made with.
	h.relay.SetLimits(Limits{})
	if h.relay.limits != given {
		t.Errorf("got %+v, not %+v", h.relay.limits, given)
	}
	taken("the fourth", "test")
	taken("the fifth", "test")
	refused("the sixth", "elsewhere", http.StatusServiceUnavailable)
}

func TestLimitsOfNewSockets(t *testing.T) {
	h := newHarness(t, Options{})
	socketOf := func(what string) *socket {
		h := h.computer()
		h.ready()
		h.relay.mu.Lock()
		defer h.relay.mu.Unlock()
		if s := h.relay.rooms[roomKey{id: h.id}].host; s != nil {
			return s
		}
		t.Fatalf("no socket %s", what)
		return nil
	}
	before := socketOf("before")
	h.relay.SetLimits(Limits{QueuedMessages: 2, Keepalive: time.Minute, WriteTimeout: 7 * time.Second})
	after := socketOf("after")
	h.relay.SetLimits(Limits{})
	last := socketOf("at the end")
	for _, s := range []*socket{before, last} {
		if s.slots != nil || s.keepalives != 0 || s.writeTimeout != 0 {
			t.Errorf("limits nobody set: %d messages, keepalive %v, write timeout %v", cap(s.slots), s.keepalives, s.writeTimeout)
		}
	}
	if cap(after.slots) != 2 || after.keepalives != time.Minute || after.writeTimeout != 7*time.Second {
		t.Errorf("%d messages, keepalive %v, write timeout %v", cap(after.slots), after.keepalives, after.writeTimeout)
	}
}

func TestInOrder(t *testing.T) {
	onFakeClock(t, func(t *testing.T, h *harness) {
		h.relay.SetRate(testRate)
		ctx, stop := context.WithCancel(t.Context())
		defer stop()
		device, accept := h.join(h.ready(), map[string]any{"type": "connect"})
		// A pair whose computer never says anything is closed.
		send(t, accept, websocket.MessageBinary, []byte("hello"))
		read(t, device)
		var files atomic.Int64
		for range 12 {
			other := h.computer()
			other.transfer(ctx, other.ready(), MaxMessage, &files)
		}
		small := func() time.Duration {
			// Long enough for the messages that wait to settle in their new order.
			time.Sleep(time.Second)
			sent := time.Now()
			send(t, device, websocket.MessageBinary, make([]byte, 400))
			if _, data, err := read(t, accept); err != nil || len(data) != 400 {
				t.Fatalf("got %d bytes, %v", len(data), err)
			}
			return time.Since(sent)
		}
		if took := small(); took > 20*time.Millisecond {
			t.Errorf("a small message took %v while the rate is shared out", took)
		}
		h.relay.SetLimits(Limits{InOrder: true})
		// It waits for a message of each transfer.
		if took := small(); took < 100*time.Millisecond {
			t.Errorf("a small message took only %v in the order they come", took)
		}
		start, sent := time.Now(), files.Load()
		time.Sleep(10 * time.Second)
		if got, want := float64(files.Load()-sent), testRate*time.Since(start).Seconds(); got < 0.95*want || got > 1.05*want {
			t.Errorf("%.0f bytes passed, not %.0f", got, want)
		}
		h.relay.SetLimits(Limits{})
		if took := small(); took > 20*time.Millisecond {
			t.Errorf("a small message took %v once the rate is shared out again", took)
		}
	})
}

func TestEndIdleRD(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r, a := testRDRelay(t)
		listening := func() bool {
			w := httptest.NewRecorder()
			r.ServeRDHTTP(w, httptest.NewRequest(http.MethodGet, "/v1", nil), 7)
			return w.Code == http.StatusOK
		}
		device := testRDConnect(testRDHost(t, r, "host", a.grants["host"]), "one")
		if r.EndIdleRD() || device.ended || !listening() {
			t.Fatal("the lease ended with a device on its way to a desktop")
		}
		joinRDTestPair(r, device)
		if r.EndIdleRD() || device.ended || !listening() {
			t.Fatal("the lease ended while a desktop was watched")
		}
		r.mu.Lock()
		r.end(device, CloseNormal, CloseNormal)
		r.mu.Unlock()
		if !r.EndIdleRD() || listening() {
			t.Fatal("the lease goes on with nobody watching")
		}
	})
}
