package relay

import (
	"bytes"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestRateSpreadsMessages(t *testing.T) {
	var l rate
	now := time.Unix(1000, 0)
	if d := l.reserveWithin(1<<30, now, -1); d != 0 {
		t.Fatalf("no rate waits %v", d)
	}
	l.set(1000)
	for i, want := range []time.Duration{0, 250 * time.Millisecond, 750 * time.Millisecond} {
		n := []int{250, 250, 500}[i]
		if d := l.reserveWithin(n, now, -1); d != want {
			t.Errorf("message %d waits %v, want %v", i, d, want)
		}
	}
	if d := l.reserveWithin(250, now.Add(time.Hour), -1); d != 0 {
		t.Errorf("after a quiet hour it waits %v", d)
	}
}

func TestSetRateAndCounts(t *testing.T) {
	h := newHarness(t, Options{QueuedMessages: 2})
	host := h.ready()
	device, accept := h.join(host, map[string]any{"type": "connect"})
	before := h.relay.Stats()
	const size, count = 50_000, 10
	h.relay.SetRate(1_000_000)
	start := time.Now()
	go func() {
		for range count {
			if accept.Write(t.Context(), websocket.MessageBinary, bytes.Repeat([]byte{1}, size)) != nil {
				return
			}
		}
	}()
	for range count {
		if _, data, err := read(t, device); err != nil || len(data) != size {
			t.Fatalf("read %d bytes, %v", len(data), err)
		}
	}
	// 500 kB at 1 MB/s, less the burst of a quarter second.
	if took := time.Since(start); took < 200*time.Millisecond || took > 3*time.Second {
		t.Errorf("took %v", took)
	}
	after := h.relay.Stats()
	if in, out := after.BytesIn-before.BytesIn, after.BytesOut-before.BytesOut; in != size*count || out != size*count {
		t.Errorf("counted %d in, %d out", in, out)
	}
	if after.Bytes != after.BytesIn+after.BytesOut {
		t.Error("Bytes is not the sum of both")
	}
}
