package node

import (
	"testing"
	"time"
)

func limit(n int64) *int64 { return &n }

func TestThroughputSamples(t *testing.T) {
	start := time.Now()
	rate := throughput{at: start}
	rate.sample(start.Add(time.Second/2), 500000, time.Second)
	if rate.peak != 0 {
		t.Fatal("counted an incomplete interval")
	}
	rate.sample(start.Add(2*time.Second), 7500000, time.Second)
	rate.sample(start.Add(3*time.Second), 8000000, time.Second)
	if rate.peak != 30 {
		t.Fatalf("peak rate = %v Mbps, want 30", rate.peak)
	}
	if rate.report() != 30 || rate.report() != 30 {
		t.Fatal("lost the peak on heartbeat retry")
	}
	rate.sample(start.Add(4*time.Second), 9000000, time.Second)
	rate.pending = 0
	if rate.report() != 8 {
		t.Fatal("lost traffic while waiting for the response")
	}
	rate.pending = 0
	rate.sample(start.Add(5*time.Second), 9000000, time.Second)
	if rate.report() != 0 {
		t.Fatal("reported a stale peak after an idle interval")
	}
}

func TestN16Levels(t *testing.T) {
	now := time.Date(2026, 12, 18, 12, 0, 0, 0, beijing)
	reset := time.Date(2027, 1, 1, 0, 0, 0, 0, beijing)
	for _, c := range []struct {
		name  string
		used  int64
		limit *int64
		yield bool
		sent  uint64
		want  level
	}{
		{"no limit", 1 << 50, nil, false, 0, open},
		{"no limit, told to yield", 0, nil, true, 0, yielding},
		{"under 90%", 899, limit(1000), false, 0, open},
		{"at 90%", 900, limit(1000), false, 0, yielding},
		{"90% by what was sent since", 800, limit(1000), false, 96, yielding},
		{"under 100%", 999, limit(1000), false, 0, yielding},
		{"at 100%", 1000, limit(1000), false, 0, full},
		{"100% by what was sent since", 900, limit(1000), false, 96, full},
		{"a limit lowered below the use", 5000, limit(1000), false, 0, full},
	} {
		m := newMeter(Usage{})
		m.count(0, 0)
		m.answer(0, 0, c.used, c.limit, reset.UnixMilli(), c.yield)
		m.count(c.sent, 0)
		if got := m.level(now); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

func TestN16MonthEndsWhileAway(t *testing.T) {
	reset := time.Date(2027, 1, 28, 0, 0, 0, 0, beijing)
	m := newMeter(Usage{Used: 1000, Limit: limit(1000), ResetsAt: reset.UnixMilli(), Yield: true, PendingOut: 10})
	if got := m.level(reset.Add(-time.Millisecond)); got != full {
		t.Fatalf("before the reset: %v", got)
	}
	if got := m.level(reset); got != open {
		t.Fatalf("at the reset: %v", got)
	}
	if want := time.Date(2027, 2, 28, 0, 0, 0, 0, beijing).UnixMilli(); m.keep().ResetsAt != want {
		t.Errorf("next reset %d, want %d", m.keep().ResetsAt, want)
	}
	if kept := m.keep(); kept.Used != 0 || kept.PendingOut != 0 {
		t.Errorf("kept %+v", kept)
	}
}

func TestN16RestartGoesOnCounting(t *testing.T) {
	now := time.Date(2026, 12, 18, 12, 0, 0, 0, beijing)
	m := newMeter(Usage{})
	m.count(100, 50)
	m.answer(100, 50, 105, limit(1000), now.Add(time.Hour).UnixMilli(), false)
	m.count(400, 70)
	kept := m.keep()
	if kept.PendingOut != 300 || kept.PendingIn != 20 {
		t.Fatalf("kept %+v", kept)
	}

	// The next run's relay counts from 0 again; what went unreported is in its first report.
	m = newMeter(kept)
	if out, in := m.count(200, 5); out != 500 || in != 25 {
		t.Errorf("reports %d out, %d in", out, in)
	}
	if got := m.used(); got != 105+525 {
		t.Errorf("used %d", got)
	}
	m.answer(500, 25, 630, limit(1000), now.Add(time.Hour).UnixMilli(), false)
	if kept := m.keep(); kept.PendingOut != 0 || kept.Used != 630 {
		t.Errorf("kept %+v", kept)
	}
	// A restart without an answer in between loses nothing and counts nothing twice.
	m.count(300, 5)
	again := newMeter(m.keep())
	again = newMeter(again.keep())
	if out, _ := again.count(0, 0); out != 100 {
		t.Errorf("after two restarts it reports %d", out)
	}
}
