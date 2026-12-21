package node

import (
	"sync"
	"time"
)

// level is how much of the month's traffic is left.
type level int

const (
	// open takes clients as usual.
	open level = iota
	// yielding asks those connected to move, from 90% on or when the account service says so.
	yielding
	// full passes nothing more.
	full
)

// beijing is where a month of traffic starts, at midnight of the node's reset day.
var beijing = time.FixedZone("UTC+8", 8*60*60)

// Usage is what a meter keeps on disk between runs.
type Usage struct {
	// Used is the traffic the account service had counted at its last answer.
	Used int64 `json:"used"`
	// Limit is nil for a node without one.
	Limit    *int64 `json:"limit"`
	ResetsAt int64  `json:"resetsAt"`
	Yield    bool   `json:"yield"`
	// PendingOut and PendingIn are the bytes passed since that answer.
	PendingOut uint64 `json:"pendingOut"`
	PendingIn  uint64 `json:"pendingIn"`
}

// meter counts a node's traffic by itself between heartbeats, so a node at its limit stops
// without waiting to be told, and goes on counting while the account service is away.
type meter struct {
	mu    sync.Mutex
	usage Usage
	// carried is what the last run passed and had not reported. It counts into this run's totals,
	// since the account service starts from 0 at a new boot id.
	carriedOut, carriedIn uint64
	// answered are the totals as of the last answer.
	answeredOut, answeredIn uint64
	// out and in are this run's totals.
	out, in uint64
}

func newMeter(kept Usage) *meter {
	return &meter{
		usage:      kept,
		carriedOut: kept.PendingOut, carriedIn: kept.PendingIn,
		out: kept.PendingOut, in: kept.PendingIn,
	}
}

// forget starts over for another node.
func (m *meter) forget() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.usage = Usage{}
	m.answeredOut, m.answeredIn = m.out, m.in
}

// count takes what the relay passed since it started and returns the totals to report.
func (m *meter) count(out, in uint64) (totalOut, totalIn uint64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.out, m.in = m.carriedOut+out, m.carriedIn+in
	return m.out, m.in
}

// answer takes the account service's reply to a heartbeat that reported these totals.
func (m *meter) answer(reportedOut, reportedIn uint64, used int64, limit *int64, resetsAt int64, yield bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.usage.Used, m.usage.Limit, m.usage.ResetsAt, m.usage.Yield = used, limit, resetsAt, yield
	m.answeredOut, m.answeredIn = reportedOut, reportedIn
}

// level is where the node stands; a month that ended meanwhile starts the count again.
func (m *meter) level(now time.Time) level {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.roll(now)
	if m.usage.Limit != nil {
		used, limit := m.used(), *m.usage.Limit
		switch {
		case used >= limit:
			return full
		case float64(used) >= float64(limit)*0.9:
			return yielding
		}
	}
	if m.usage.Yield {
		return yielding
	}
	return open
}

// used adds 5% to the bytes passed since the last answer, as the account service does, for what
// TLS and TCP put around them.
func (m *meter) used() int64 {
	return m.usage.Used + int64(float64(m.out-m.answeredOut)*overhead)
}

func (m *meter) roll(now time.Time) {
	if m.usage.ResetsAt <= 0 || now.UnixMilli() < m.usage.ResetsAt {
		return
	}
	next := time.UnixMilli(m.usage.ResetsAt).In(beijing)
	for !next.After(now) {
		// A reset day is 28 at most, so every month has it.
		next = next.AddDate(0, 1, 0)
	}
	m.usage.ResetsAt, m.usage.Used, m.usage.Yield = next.UnixMilli(), 0, false
	m.answeredOut, m.answeredIn = m.out, m.in
}

// keep is what to put on disk now.
func (m *meter) keep() Usage {
	m.mu.Lock()
	defer m.mu.Unlock()
	kept := m.usage
	kept.PendingOut, kept.PendingIn = m.out-m.answeredOut, m.in-m.answeredIn
	return kept
}

// Throughput samples use the monotonic clock and bytes written in this boot.
// Neither the billing overhead nor unreported traffic from a previous run applies.
type throughput struct {
	at            time.Time
	written       uint64
	peak, pending float64
}

func (r *throughput) sample(now time.Time, written uint64, interval time.Duration) {
	elapsed := now.Sub(r.at)
	if elapsed < interval || written < r.written {
		return
	}
	mbps := float64(written-r.written) * 8 / elapsed.Seconds() / 1e6
	r.peak = max(r.peak, mbps)
	r.at, r.written = now, written
}

// Keep a failed report's peak for the retry without losing concurrent samples.
func (r *throughput) report() float64 {
	r.pending, r.peak = max(r.pending, r.peak), 0
	return r.pending
}
