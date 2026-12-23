package relay

import (
	"context"
	"crypto/ed25519"
	"net/http"
	"slices"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/coder/websocket"
)

// testRate is 30 Mbps as a node sets it, less the 5% it allows for TLS, TCP and IP.
const testRate = 3_571_428

// onFakeClock runs a relay over connections in memory, so that nothing but its rate takes time.
func onFakeClock(t *testing.T, test func(*testing.T, *harness)) {
	synctest.Test(t, func(t *testing.T) {
		p := newPipeHarness(t, 0)
		h := &harness{t: t, relay: p.relay, origin: "http://pipe"}
		h.options.HTTPClient = &http.Client{Transport: p.transport}
		defer func() {
			h.relay.CloseAll()
			synctest.Wait()
			h.relay.rate.mu.Lock()
			defer h.relay.rate.mu.Unlock()
			if n := h.relay.rate.computers.Len(); n != 0 {
				t.Errorf("%d computers still wait after all sockets closed", n)
			}
		}()
		test(t, h.computer())
	})
}

// computer is one more on the same relay.
func (h *harness) computer() *harness {
	other := *h
	_, other.key, _ = ed25519.GenerateKey(nil)
	other.id = HostID(other.key.Public().(ed25519.PublicKey))
	return &other
}

// transfer has the host send a device a file in messages of size bytes for as long as ctx lasts,
// and counts what arrives.
func (h *harness) transfer(ctx context.Context, host *websocket.Conn, size int, arrived *atomic.Int64) {
	h.t.Helper()
	device, accept := h.join(host, map[string]any{"type": "connect"})
	go func() {
		for body := make([]byte, size); accept.Write(ctx, websocket.MessageBinary, body) == nil; {
		}
	}()
	go func() {
		for {
			_, data, err := device.Read(ctx)
			if err != nil {
				return
			}
			arrived.Add(int64(len(data)))
		}
	}()
}

func TestTransfersDoNotDelaySmallMessages(t *testing.T) {
	for _, test := range []struct {
		name        string
		rate        int64
		own, others int
	}{
		{"of other computers", testRate, 0, 12},
		{"of the same computer", testRate, 12, 0},
		{"of both", testRate, 4, 8},
		{"of both on a slow node", testRate / 6, 4, 8},
	} {
		t.Run(test.name, func(t *testing.T) {
			onFakeClock(t, func(t *testing.T, h *harness) {
				h.relay.SetRate(test.rate)
				ctx, stop := context.WithCancel(t.Context())
				defer stop()
				host := h.ready()
				device, accept := h.join(host, map[string]any{"type": "connect"})
				go func() {
					for {
						_, data, err := accept.Read(ctx)
						if err != nil || accept.Write(ctx, websocket.MessageBinary, data) != nil {
							return
						}
					}
				}()
				answered := func(size int) time.Duration {
					sent := time.Now()
					send(t, device, websocket.MessageBinary, make([]byte, size))
					if _, data, err := read(t, device); err != nil || len(data) != size {
						t.Fatalf("answer of %d bytes, %v", len(data), err)
					}
					return time.Since(sent)
				}
				// What the connection carried before a quiet moment does not count against it.
				for range 20 {
					answered(MaxMessage)
				}
				time.Sleep(time.Second)

				var files atomic.Int64
				for range test.own {
					h.transfer(ctx, host, MaxMessage, &files)
				}
				for range test.others {
					other := h.computer()
					other.transfer(ctx, other.ready(), MaxMessage, &files)
				}
				var slowest time.Duration
				start := time.Now()
				for range 50 {
					took := answered(400)
					slowest = max(slowest, took)
					time.Sleep(100*time.Millisecond - took)
				}
				if slowest > 20*time.Millisecond {
					t.Errorf("a small message took %v", slowest)
				}
				got, took, rate := float64(files.Load()), time.Since(start), float64(test.rate)
				if got < 0.95*rate*took.Seconds() || got > rate*(took+rateBurst).Seconds() {
					t.Errorf("the files got %.0f bytes in %v", got, took)
				}
			})
		})
	}
}

func TestTransfersGetEqualParts(t *testing.T) {
	eight := slices.Repeat([]int{MaxMessage}, 8)
	for _, test := range []struct {
		name string
		// The message size of each transfer on the left and on the right.
		left, right  []int
		sameComputer bool
	}{
		{"eight sockets against one", eight, []int{MaxMessage}, false},
		{"small messages against large ones", []int{4096}, []int{MaxMessage}, false},
		{"sockets of one computer", []int{4096}, []int{MaxMessage}, true},
	} {
		t.Run(test.name, func(t *testing.T) {
			onFakeClock(t, func(t *testing.T, h *harness) {
				h.relay.SetRate(testRate)
				ctx, stop := context.WithCancel(t.Context())
				defer stop()
				var left, right atomic.Int64
				host := h.ready()
				for _, size := range test.left {
					h.transfer(ctx, host, size, &left)
				}
				if !test.sameComputer {
					h = h.computer()
					host = h.ready()
				}
				for _, size := range test.right {
					h.transfer(ctx, host, size, &right)
				}
				time.Sleep(time.Second)
				l, r := left.Load(), right.Load()
				time.Sleep(10 * time.Second)
				l, r = left.Load()-l, right.Load()-r
				if more, less := max(l, r), min(l, r); float64(more-less) > 0.05*float64(more) {
					t.Errorf("one side got %d bytes and the other %d", l, r)
				}
			})
		})
	}
}

func TestQuietMomentClearsPastUse(t *testing.T) {
	for _, test := range []struct {
		name         string
		sameComputer bool
	}{
		{"among computers", false},
		{"among sockets of one computer", true},
	} {
		t.Run(test.name, func(t *testing.T) {
			onFakeClock(t, func(t *testing.T, h *harness) {
				// A message takes a second, and a quarter of it passes at once.
				h.relay.SetRate(MaxMessage)
				host := h.ready()
				device, accept := h.join(host, map[string]any{"type": "connect"})
				pass := func(size int) time.Duration {
					sent := time.Now()
					send(t, device, websocket.MessageBinary, make([]byte, size))
					if _, data, err := read(t, accept); err != nil || len(data) != size {
						t.Fatalf("read %d bytes, %v", len(data), err)
					}
					return time.Since(sent)
				}
				pass(MaxMessage)
				time.Sleep(time.Second)
				for range 3 {
					if !test.sameComputer {
						h = h.computer()
						host = h.ready()
					}
					next, _ := h.join(host, map[string]any{"type": "connect"})
					send(t, next, websocket.MessageBinary, make([]byte, MaxMessage))
					synctest.Wait()
				}
				if took := pass(1); took > 20*time.Millisecond {
					t.Errorf("a small message took %v", took)
				}
			})
		})
	}
}

func TestRateChangeReachesWaitingMessages(t *testing.T) {
	onFakeClock(t, func(t *testing.T, h *harness) {
		device, accept := h.join(h.ready(), map[string]any{"type": "connect"})
		for _, faster := range []int64{testRate, 0} {
			// At this rate the message takes over a minute.
			h.relay.SetRate(1000)
			send(t, device, websocket.MessageBinary, make([]byte, MaxMessage))
			time.Sleep(time.Second)
			changed := time.Now()
			h.relay.SetRate(faster)
			if _, data, err := read(t, accept); err != nil || len(data) != MaxMessage {
				t.Fatalf("at %d a second read %d bytes, %v", faster, len(data), err)
			}
			if took := time.Since(changed); took > 20*time.Millisecond {
				t.Errorf("at %d a second it took %v more", faster, took)
			}
		}
	})
}

func TestClosedSocketGivesUpItsTurn(t *testing.T) {
	onFakeClock(t, func(t *testing.T, h *harness) {
		first, firstAccept := h.join(h.ready(), map[string]any{"type": "connect"})
		h = h.computer()
		next, nextAccept := h.join(h.ready(), map[string]any{"type": "connect"})
		// The next has used more, so its small message comes after the first's, which takes a second.
		h.relay.SetRate(MaxMessage)
		send(t, next, websocket.MessageBinary, make([]byte, MaxMessage))
		if _, _, err := read(t, nextAccept); err != nil {
			t.Fatal(err)
		}
		start := time.Now()
		send(t, first, websocket.MessageBinary, make([]byte, MaxMessage))
		synctest.Wait()
		send(t, next, websocket.MessageBinary, []byte{1})
		time.Sleep(500 * time.Millisecond)
		firstAccept.CloseNow()
		if _, data, err := read(t, nextAccept); err != nil || len(data) != 1 {
			t.Fatalf("read %d bytes, %v", len(data), err)
		}
		if took := time.Since(start); took != 500*time.Millisecond {
			t.Errorf("the next message took %v", took)
		}
	})
}

func TestHeldBackSocketIsNotSilent(t *testing.T) {
	onFakeClock(t, func(t *testing.T, h *harness) {
		// An answer to a ping comes behind the messages sent before it. That is too late here, where
		// each takes 100 seconds, so neither side gives one.
		h.relay.SetRate(MaxMessage / 100)
		h.options.OnPingReceived = func(context.Context, []byte) bool { return false }
		device, accept := h.join(h.ready(), map[string]any{"type": "connect"})
		send(t, accept, websocket.MessageBinary, []byte{1})
		if _, _, err := read(t, device); err != nil {
			t.Fatal(err)
		}
		device.CloseRead(t.Context())
		send(t, device, websocket.MessageBinary, make([]byte, MaxMessage))
		synctest.Wait()
		send(t, accept, websocket.MessageBinary, make([]byte, MaxMessage))
		if _, data, err := accept.Read(t.Context()); err != nil || len(data) != MaxMessage {
			t.Fatalf("read %d bytes, %v", len(data), err)
		}
		// From here on the relay waits for the device, which stays silent.
		passed := time.Now()
		if _, _, err := accept.Read(t.Context()); err == nil {
			t.Error("another message came")
		}
		if took := time.Since(passed); took < keepaliveInterval || took > 2*keepaliveInterval {
			t.Errorf("the silent device was dropped after %v", took)
		}
	})
}

func TestSocketsThatComeAndGo(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var l fairRate
		// At a byte a second none of them gets its turn.
		l.set(1)
		computers := []*room{{}, {}, {}}
		for range 100 {
			var sockets []*socket
			for i := range 100 {
				s := &socket{room: computers[i%len(computers)], dead: make(chan struct{})}
				sockets = append(sockets, s)
				go func() {
					if l.wait(s, 1+i) {
						t.Error("a message passed")
					}
				}()
			}
			synctest.Wait()
			// They leave in another order than they came.
			for i := range sockets {
				close(sockets[i*37%len(sockets)].dead)
			}
			synctest.Wait()
		}
		for i, computer := range computers {
			if n := computer.share.sockets.Len(); n != 0 {
				t.Errorf("%d sockets of computer %d still wait", n, i)
			}
		}
		if n := l.computers.Len(); n != 0 {
			t.Errorf("%d computers still wait", n)
		}
	})
}

func TestNewSocketsGetNoMore(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var l fairRate
		// Nothing passes yet, and what waits meanwhile may not pass all at once later.
		l.set(1000)
		var steady, renewed atomic.Int64
		stop := make(chan struct{})
		one := &socket{room: &room{}, dead: stop}
		go func() {
			for l.wait(one, MaxMessage) {
				steady.Add(MaxMessage)
			}
		}()
		// The other computer opens a socket for every message, so that each looks unused.
		other := &room{}
		for range 4 {
			go func() {
				for l.wait(&socket{room: other, dead: stop}, 4096) {
					renewed.Add(4096)
				}
			}()
		}
		time.Sleep(time.Second)
		l.set(testRate)
		const seconds = 10
		time.Sleep(seconds * time.Second)
		if s, r := steady.Load(), renewed.Load(); float64(r) > 1.05*float64(s) {
			t.Errorf("new sockets got %d bytes and the steady one %d", r, s)
		}
		total, most := steady.Load()+renewed.Load(), int64(testRate*(seconds+rateBurst.Seconds()))
		if total > most || total < most*99/100 {
			t.Errorf("passed %d bytes, the cap is %d", total, most)
		}
		close(stop)
		synctest.Wait()
	})
}
