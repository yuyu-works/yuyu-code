package node

import (
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/node/fakeapi"
)

type answers func(*http.Request) (*http.Response, error)

func (a answers) RoundTrip(req *http.Request) (*http.Response, error) { return a(req) }

func reset(*http.Request) (*http.Response, error) { return nil, syscall.ECONNRESET }

func answered(status int, body string, header http.Header) answers {
	return func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: status, Header: header, Body: io.NopCloser(strings.NewReader(body))}, nil
	}
}

type brokenBody struct{}

func (brokenBody) Read([]byte) (int, error) { return 0, syscall.ECONNRESET }
func (brokenBody) Close() error             { return nil }

func cutOff(status int) answers {
	return func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: status, Header: http.Header{}, Body: brokenBody{}}, nil
	}
}

const taken = `{"state":"online","serverTime":1}`

func beatingNode(t *testing.T, timing Timing) *Node {
	t.Helper()
	n, err := New(Options{Dir: t.TempDir(), Account: "http://account.invalid", Timing: timing})
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func (n *Node) beatWith(t *testing.T, a answers) time.Duration {
	t.Helper()
	n.client.Transport = a
	wait, removed := n.beat(t.Context(), nil)
	if removed {
		t.Fatal("the node counts as removed")
	}
	return wait
}

func between(t *testing.T, what string, got, least, jitter time.Duration) {
	t.Helper()
	if got < least || got >= least+jitter {
		t.Errorf("%s: waits %v, want from %v to %v", what, got, least, least+jitter)
	}
}

func TestUnansweredHeartbeatIsSentAgainSoon(t *testing.T) {
	const jitter = 5 * time.Second
	n := beatingNode(t, Timing{})
	seen := map[time.Duration]bool{}
	for range 2 {
		for range quickRetries {
			wait := n.beatWith(t, reset)
			between(t, "no answer", wait, 10*time.Second, jitter)
			seen[wait] = true
		}
		for range 3 {
			between(t, "still no answer", n.beatWith(t, reset), time.Minute, jitter)
		}
		between(t, "taken", n.beatWith(t, answered(200, taken, nil)), time.Minute, jitter)
	}
	if len(seen) < 2 {
		t.Error("every quick retry waits equally long")
	}
	between(t, "answer cut off", n.beatWith(t, cutOff(200)), 10*time.Second, jitter)

	// A service that asks for heartbeats more often than the retry is not asked less often.
	n = beatingNode(t, Timing{Heartbeat: time.Second, Jitter: time.Millisecond})
	between(t, "a short interval", n.beatWith(t, reset), time.Second, time.Millisecond)
}

func TestAnsweredHeartbeatKeepsItsWait(t *testing.T) {
	const jitter = 5 * time.Second
	for name, c := range map[string]struct {
		answer answers
		wait   time.Duration
		jitter time.Duration
	}{
		"unknown key":     {answered(401, `{"error":"invalid_signature"}`, nil), time.Hour, 1},
		"clock skew":      {answered(401, `{"error":"clock_skew","serverTime":1}`, nil), time.Minute, jitter},
		"address changed": {answered(409, `{"error":"address_changed"}`, nil), time.Minute, jitter},
		"too many":        {answered(429, `{"error":"too_many"}`, http.Header{"Retry-After": {"120"}}), 2 * time.Minute, 1},
		"too many, soon":  {answered(429, `{"error":"too_many"}`, http.Header{"Retry-After": {"1"}}), time.Minute, jitter},
		"unavailable":     {answered(503, "", nil), time.Minute, jitter},
		"error cut off":   {cutOff(502), time.Minute, jitter},
		"malformed":       {answered(200, "<html>", nil), time.Minute, jitter},
	} {
		between(t, name, beatingNode(t, Timing{}).beatWith(t, c.answer), c.wait, c.jitter)
	}
	n := beatingNode(t, Timing{})
	n.client.Transport = answered(410, `{"error":"removed"}`, nil)
	if _, removed := n.beat(t.Context(), nil); !removed {
		t.Error("the node goes on after it was removed")
	}
}

func TestHungHeartbeatLeavesTimeToRetry(t *testing.T) {
	n := beatingNode(t, Timing{HeartbeatTimeout: 20 * time.Millisecond})
	started := time.Now()
	wait := n.beatWith(t, func(req *http.Request) (*http.Response, error) {
		select {
		case <-req.Context().Done():
			return nil, req.Context().Err()
		case <-time.After(5 * time.Second):
			return nil, errors.New("the heartbeat has no timeout of its own")
		}
	})
	if took := time.Since(started); took >= 5*time.Second {
		t.Errorf("gave up after %v", took)
	}
	between(t, "timed out", wait, 10*time.Second, 5*time.Second)

	// Even when every request takes as long as it may, two retries end before the lease does.
	d := Timing{}.withDefaults()
	quick := d.HeartbeatRetry + d.Jitter + d.HeartbeatTimeout
	if end := d.HeartbeatTimeout + time.Minute + d.Jitter + d.HeartbeatTimeout + 2*quick; quickRetries < 2 || end >= rdLease {
		t.Errorf("the second retry ends %v into a lease of %v", end, rdLease)
	}
}

func TestDesktopSurvivesOneLostHeartbeat(t *testing.T) {
	w := newWorld(t, "sponsor")
	w.timing.Heartbeat, w.timing.HeartbeatRetry = time.Second, 50*time.Millisecond
	var mu sync.Mutex
	var drop bool
	var dropped, next time.Time
	w.srv.Close()
	w.srv = httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, req *http.Request) {
		if req.URL.Path == heartbeatPath {
			mu.Lock()
			now, cut := time.Now(), drop
			drop = false
			if cut {
				dropped = now
			} else if !dropped.IsZero() && next.IsZero() {
				next = now
			}
			mu.Unlock()
			if cut {
				conn, _, err := http.NewResponseController(rw).Hijack()
				if err != nil {
					t.Error(err)
					return
				}
				conn.(*net.TCPConn).SetLinger(0)
				conn.Close()
				return
			}
		}
		w.api.ServeHTTP(rw, req)
	}))
	t.Cleanup(w.srv.Close)

	// The lease outlasts one interval, not two.
	d, _ := startRDIn(t, w, 1700*time.Millisecond)
	host := d.hostRD(d.api.RDToken(nodeID, "alias", "host"))
	device := d.device(d.api.RDToken(nodeID, "alias", "viewer"))
	accept := d.accept(host, device)

	before := d.api.Update(nodeID, func(*fakeapi.Node) {
		mu.Lock()
		drop = true
		mu.Unlock()
	})
	wait(t, "a heartbeat after the lost one", func() bool {
		mu.Lock()
		defer mu.Unlock()
		return !next.IsZero()
	})
	mu.Lock()
	gap := next.Sub(dropped)
	mu.Unlock()
	if gap >= w.timing.Heartbeat/2 {
		t.Errorf("sent again after %v", gap)
	}
	wait(t, "the lease to be renewed twice", func() bool { return d.api.Update(nodeID, nil).Beats >= before.Beats+2 })
	d.ping(host)
	d.pass(accept, device, 512)
	d.pass(device, accept, 512)
	if !strings.Contains(w.log.String(), "heartbeat not sent") {
		t.Error("no heartbeat was lost")
	}
}
