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
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.perSecond <= 0 {
		return 0
	}
	if earliest := now.Add(-rateBurst); l.free.Before(earliest) {
		l.free = earliest
	}
	l.free = l.free.Add(time.Duration(float64(n) / float64(l.perSecond) * float64(time.Second)))
	return l.free.Sub(now)
}

// wait holds a message of n bytes back until its turn; false when dead closed first.
func (l *rate) wait(n int, dead <-chan struct{}) bool {
	d := l.reserve(n, time.Now())
	if d <= 0 {
		return true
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
