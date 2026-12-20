package relay

import "time"

// Both directions charge the device's account. Registration traffic without
// an active viewer still goes through the listener-wide limiter.
func (rd *rdState) usage(s *socket) *rdAccount {
	if s.kind == kindAccept {
		s = s.pair
	}
	if s == nil {
		return nil
	}
	return rd.used[s.rdIdentity.account]
}

// Pace each account before it can reserve listener bandwidth. Never wait
// under the room lock or let a large queue pre-book another account's turn.
func (r *Relay) waitRD(s *socket, f frame, timeout time.Duration) bool {
	now := time.Now()
	if !f.queued.IsZero() {
		timeout -= now.Sub(f.queued)
	}
	if timeout <= 0 {
		r.stalledRD(s)
		return false
	}
	deadline := now.Add(timeout)
	r.mu.Lock()
	if s.ended {
		r.mu.Unlock()
		return false
	}
	var delay time.Duration
	if usage := r.rd.usage(s); usage != nil {
		delay = reserveRate(&usage.free, r.rd.share(), len(f.data), now, timeout)
		// Even an idle listener must pace a frame larger than its burst. Do
		// not charge that part of the wait twice.
		if delay <= timeout && r.rd.policy.BytesPerSecond > 0 {
			delay -= max(0, transferTime(len(f.data), r.rd.policy.BytesPerSecond)-rateBurst)
		}
	}
	r.mu.Unlock()
	if delay > timeout {
		r.stalledRD(s)
		return false
	}
	if !waitForRate(delay, s.dead) {
		return false
	}
	now = time.Now()
	timeout = deadline.Sub(now)
	if timeout <= 0 {
		r.stalledRD(s)
		return false
	}
	delay = r.rd.rate.reserveWithin(len(f.data), now, timeout)
	if delay > timeout {
		r.stalledRD(s)
		return false
	}
	if !waitForRate(delay, s.dead) {
		return false
	}

	// A deadline can pass while the writer is waiting for its turn.
	r.mu.Lock()
	defer r.mu.Unlock()
	if s.ended {
		return false
	}
	if !r.rd.active(r.rd.policy.Generation) {
		r.end(s, CloseGoingAway, CloseGoingAway)
		return false
	}
	switch {
	case s.kind == kindAccept:
		return r.checkRDPair(s.pair)
	case s.kind == kindDevice && (s.state == waiting || s.state == joined):
		return r.checkRDPair(s)
	case s.kind == kindHost && s.state == ready && !s.rdIdentity.expires.After(time.Now()):
		r.end(s, CloseUnauthorized, CloseUnauthorized)
		return false
	}
	return true
}

func (r *Relay) stalledRD(s *socket) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !s.ended {
		r.rd.stats.RejectedBandwidth++
		r.end(s, CloseRDBandwidth, CloseRDBandwidth)
	}
}

func (r *Relay) writtenRD(s *socket, n int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.rd.stats.BytesOut += uint64(n)
	if usage := r.rd.usage(s); !s.ended && usage != nil {
		usage.window.update(time.Now(), n, r.rd.share())
	}
}

// rdWindow tracks a five-second rolling mean in fixed-size buckets.
// Advance through idle buckets too, so recovery needs no background ticker.
type rdWindow struct {
	buckets [50]int64
	index   int
	total   int64
	start   time.Time
	blocked bool
	low     time.Time
}

const rdInterval = 5 * time.Second

func (w *rdWindow) update(now time.Time, n int, perSecond int64) bool {
	const step = rdInterval / 50
	if w.start.IsZero() || now.Sub(w.start) >= 2*rdInterval {
		*w = rdWindow{start: now}
	}
	for now.Sub(w.start) >= step {
		w.start = w.start.Add(step)
		w.index = (w.index + 1) % len(w.buckets)
		w.total -= w.buckets[w.index]
		w.buckets[w.index] = 0
		w.measure(w.start, perSecond)
	}
	w.total += int64(n)
	w.buckets[w.index] += int64(n)
	w.measure(now, perSecond)
	return w.blocked
}

func (w *rdWindow) measure(now time.Time, perSecond int64) {
	utilization := float64(w.total) / (float64(perSecond) * rdInterval.Seconds())
	switch {
	case utilization >= 0.95:
		w.blocked = true
		w.low = time.Time{}
	case utilization >= 0.90:
		w.low = time.Time{}
	case w.blocked && w.low.IsZero():
		w.low = now
	case w.blocked && now.Sub(w.low) >= rdInterval:
		w.blocked = false
	}
}
