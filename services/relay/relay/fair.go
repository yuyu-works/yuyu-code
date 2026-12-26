package relay

import (
	"container/heap"
	"sync"
	"time"
)

// credit is how much less than the busiest an idle computer or socket counts as having used, in
// bytes. It is a full message, the most that busy ones fall behind each other, so a small message
// after a quiet moment goes ahead of all of theirs.
const credit = MaxMessage

// fairRate caps what the relay's sockets pass in total, and shares it out when they want more. The
// next message to pass is that of whoever will have used the least with it: first among the
// computers, then among that computer's sockets. So busy ones get equal parts however they cut
// their messages, and one that uses less than its part waits for none of them. Its zero value lets
// all through.
type fairRate struct {
	mu        sync.Mutex
	perSecond int64
	// free is when the line is free again. A message passes once its time on the line is over, so
	// one that goes ahead takes the time that others have waited for.
	free      time.Time
	computers shareQueue
	timer     *time.Timer
}

// share is what a computer, or one of its sockets, has used of the rate. It lives in the room or
// socket it is for and goes with it, so there is no table to clean up. Guarded by fairRate.mu.
type share struct {
	used int64
	// size is that of the next message, and after what will have been used with it.
	size, after int64
	index       int
	// turn is closed when a socket's message may pass.
	turn chan struct{}
	// sockets are a computer's.
	sockets shareQueue
}

// shareQueue is a heap of those with a message waiting.
type shareQueue struct {
	waiting []*share
	// floor is what an idle one counts as having used, a credit less than the busiest.
	floor int64
}

// forget has all count as having used the same. None is ever more than two credits above the floor.
func (q *shareQueue) forget() { q.floor += 2 * credit }

// set changes the cap, for the messages that wait already too.
func (l *fairRate) set(perSecond int64) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if perSecond == l.perSecond {
		return
	}
	now := time.Now()
	l.perSecond = perSecond
	l.rest(now)
	l.dispatch(now)
}

// charge takes time from the line without joining the queue. The next
// dispatch checks free again, even if its timer was already running.
func (l *fairRate) charge(n int, now time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.perSecond <= 0 {
		return
	}
	l.rest(now)
	l.free = l.free.Add(transferTime(n, l.perSecond))
}

// wait holds a message of n bytes back until its turn; false when the socket died first.
func (l *fairRate) wait(s *socket, n int) bool {
	l.mu.Lock()
	if l.perSecond <= 0 {
		l.mu.Unlock()
		return waitForRate(0, s.dead)
	}
	now := time.Now()
	if l.computers.Len() == 0 && l.rest(now) {
		// The line had time for all, so no computer has taken any from the others.
		l.computers.forget()
	}
	computer, own, turn := &s.room.share, &s.share, make(chan struct{})
	if computer.sockets.Len() == 0 && computer.used <= l.computers.floor {
		// This one has not used its part, so its sockets have taken nothing from each other either.
		computer.used = l.computers.floor
		computer.sockets.forget()
	}
	own.used = max(own.used, computer.sockets.floor)
	own.size, own.after, own.turn = int64(n), own.used+int64(n), turn
	heap.Push(&computer.sockets, own)
	l.place(computer)
	l.dispatch(now)
	l.mu.Unlock()

	select {
	case <-turn:
		return true
	case <-s.dead:
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if computer.sockets.has(own) {
		heap.Remove(&computer.sockets, own.index)
		l.place(computer)
		l.dispatch(time.Now())
	}
	return false
}

// rest drops the time the line stood idle, but for what may pass at once, and reports whether it
// stood idle for longer than that.
func (l *fairRate) rest(now time.Time) bool {
	earliest := now.Add(-rateBurst)
	if !l.free.Before(earliest) {
		return false
	}
	l.free = earliest
	return true
}

// place puts a computer where its next message belongs, or takes it out when none waits.
func (l *fairRate) place(computer *share) {
	queued := l.computers.has(computer)
	if computer.sockets.Len() == 0 {
		if queued {
			heap.Remove(&l.computers, computer.index)
		}
		return
	}
	next, floor := computer.sockets.waiting[0], computer.sockets.floor
	used := computer.used - l.computers.floor
	if next.after < floor+credit {
		// This socket uses less than the computer's others, so it goes by its own use and not by
		// theirs, but for what puts the computer ahead by more than a credit.
		used = min(used, next.used-floor+max(0, used+next.size-credit))
	}
	computer.size, computer.after = next.size, l.computers.floor+used+next.size
	if queued {
		heap.Fix(&l.computers, computer.index)
	} else {
		heap.Push(&l.computers, computer)
	}
}

// dispatch passes messages for as long as the line has had time for the next one, and comes back
// when it will have.
func (l *fairRate) dispatch(now time.Time) {
	for l.computers.Len() > 0 {
		computer := l.computers.waiting[0]
		if l.perSecond > 0 {
			done := l.free.Add(transferTime(int(computer.size), l.perSecond))
			if d := done.Sub(now); d > 0 {
				l.wake(d)
				return
			}
			l.free = done
		}
		own := heap.Pop(&computer.sockets).(*share)
		own.used = own.after
		computer.used += own.size
		computer.sockets.floor = max(computer.sockets.floor, own.after-credit)
		l.computers.floor = max(l.computers.floor, computer.after-credit)
		l.place(computer)
		close(own.turn)
	}
}

func (l *fairRate) wake(d time.Duration) {
	if l.timer != nil {
		l.timer.Reset(d)
		return
	}
	l.timer = time.AfterFunc(d, func() {
		l.mu.Lock()
		defer l.mu.Unlock()
		l.dispatch(time.Now())
	})
}

func (q *shareQueue) Len() int           { return len(q.waiting) }
func (q *shareQueue) Less(i, j int) bool { return q.waiting[i].after < q.waiting[j].after }
func (q *shareQueue) Swap(i, j int) {
	q.waiting[i], q.waiting[j] = q.waiting[j], q.waiting[i]
	q.waiting[i].index, q.waiting[j].index = i, j
}

func (q *shareQueue) Push(x any) {
	s := x.(*share)
	s.index = len(q.waiting)
	q.waiting = append(q.waiting, s)
}

func (q *shareQueue) Pop() any {
	last := len(q.waiting) - 1
	s := q.waiting[last]
	q.waiting[last] = nil
	q.waiting = q.waiting[:last]
	return s
}

func (q *shareQueue) has(s *share) bool {
	return s.index < len(q.waiting) && q.waiting[s.index] == s
}
