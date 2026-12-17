package main

import (
	"net/http/httptest"
	"testing"
	"time"
)

func TestLimiter(t *testing.T) {
	now := testNow
	l := newLimiter(1, 3, func() time.Time { return now })
	for i := range 3 {
		if wait := l.take("a"); wait != 0 {
			t.Fatalf("take %d waits %v within the burst", i, wait)
		}
	}
	if wait := l.take("a"); wait != time.Second {
		t.Fatalf("waits %v past the burst", wait)
	}
	if wait := l.take("b"); wait != 0 {
		t.Fatal("another key shares the bucket")
	}
	now = now.Add(500 * time.Millisecond)
	if wait := l.take("a"); wait != 500*time.Millisecond {
		t.Fatalf("waits %v half a second on", wait)
	}
	now = now.Add(500 * time.Millisecond)
	if wait := l.take("a"); wait != 0 {
		t.Fatalf("waits %v once a token came back", wait)
	}
	now = now.Add(time.Hour)
	l.take("c")
	if _, kept := l.buckets["a"]; kept || len(l.buckets) != 1 {
		t.Fatalf("idle buckets kept: %d", len(l.buckets))
	}
}

func TestClientAddress(t *testing.T) {
	cases := []struct {
		remote, header, value, want string
	}{
		{"192.0.2.1:1234", "", "", "192.0.2.1"},
		{"[2001:db8:1:2:3:4:5:6]:443", "", "", "2001:db8:1:2::/64"},
		{"[::ffff:192.0.2.1]:1", "", "", "192.0.2.1"},
		{"[fe80::1%en0]:1", "", "", "fe80::/64"},
		{"10.0.0.2:1", "X-Real-Ip", "198.51.100.7", "198.51.100.7"},
		{"10.0.0.2:1", "X-Forwarded-For", "203.0.113.1, 198.51.100.7", "198.51.100.7"},
		{"10.0.0.2:1", "X-Real-Ip", "not an address", "10.0.0.2"},
		{"10.0.0.2:1", "", "198.51.100.7", "10.0.0.2"},
	}
	for _, c := range cases {
		r := httptest.NewRequest("POST", pushPath, nil)
		r.RemoteAddr = c.remote
		if c.value != "" {
			r.Header.Set("X-Real-Ip", c.value)
			r.Header.Set("X-Forwarded-For", c.value)
		}
		if got := clientAddress(r, c.header); got != c.want {
			t.Errorf("%s with %s %q: %q, want %q", c.remote, c.header, c.value, got, c.want)
		}
	}
}
