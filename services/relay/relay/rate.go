package relay

import (
	"sync"
	"time"
)

// rateBurst is how much of a rate may pass at once after a quiet moment.
const rateBurst = 250 * time.Millisecond

// rate spreads the binary messages of every socket over time. Its zero value lets all through.
type rate struct {
	mu        sync.Mutex
	perSecond int64
	// free is when the line is free again: each message takes its turn after those before it.
	free time.Time
}

func (l *rate) set(perSecond int64) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if perSecond != l.perSecond {
		l.perSecond, l.free = perSecond, time.Time{}
	}
}

func (l *rate) reserve(n int, now time.Time) time.Duration {
	return l.reserveWithin(n, now, -1)
}

// A reservation beyond the queue deadline must not delay other streams.
// A zero budget permits an immediate write. Only a negative limit is unbounded.
func (l *rate) reserveWithin(n int, now time.Time, limit time.Duration) time.Duration {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.perSecond <= 0 {
		return 0
	}
	return reserveRate(&l.free, l.perSecond, n, now, limit)
}

func transferTime(n int, perSecond int64) time.Duration {
	return time.Duration(float64(n) / float64(perSecond) * float64(time.Second))
}

// The caller owns the reservation clock. Keep existing debt across share changes.
func reserveRate(free *time.Time, perSecond int64, n int, now time.Time, limit time.Duration) time.Duration {
	if earliest := now.Add(-rateBurst); free.Before(earliest) {
		*free = earliest
	}
	next := free.Add(transferTime(n, perSecond))
	delay := next.Sub(now)
	if limit < 0 || delay <= limit {
		*free = next
	}
	return delay
}

// wait holds a message of n bytes back until its turn; false when dead closed first.
func (l *rate) wait(n int, dead <-chan struct{}) bool {
	d := l.reserve(n, time.Now())
	return waitForRate(d, dead)
}

func waitForRate(d time.Duration, dead <-chan struct{}) bool {
	if d <= 0 {
		select {
		case <-dead:
			return false
		default:
			return true
		}
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-dead:
		return false
	case <-timer.C:
		return true
	}
}

// SetRate caps what the relay passes between its sockets in total, in bytes a second; 0 for no
// cap. It holds back reading, so waiting messages stay with their senders and not in memory.
func (r *Relay) SetRate(bytesPerSecond int64) { r.rate.set(bytesPerSecond) }
