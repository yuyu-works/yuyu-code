package relay

import "time"

// Limits are what a program may change while the relay runs. A zero value stands for what New was
// given, or for the relay's own default.
type Limits struct {
	MaxConnections           int
	MaxConnectionsPerAddress int
	// QueuedMessages, Keepalive and WriteTimeout hold for the sockets that come from now on.
	QueuedMessages int
	// Keepalive is how often a socket is asked whether it is still there, and how long it has to
	// answer.
	Keepalive time.Duration
	// WriteTimeout is how long one message may take to go out.
	WriteTimeout time.Duration
	// InOrder passes messages in the order they come when they are more than the rate allows, in
	// place of giving each computer an equal part.
	InOrder bool
}

// SetLimits replaces the limits. Connections over a lowered cap stay until they end by themselves.
func (r *Relay) SetLimits(l Limits) {
	for _, d := range []struct {
		value    *int
		fallback int
	}{
		{&l.MaxConnections, r.opts.MaxConnections},
		{&l.MaxConnectionsPerAddress, r.opts.MaxConnectionsPerAddress},
		{&l.QueuedMessages, r.opts.QueuedMessages},
	} {
		if *d.value <= 0 {
			*d.value = d.fallback
		}
	}
	r.inOrder.Store(l.InOrder)
	r.mu.Lock()
	defer r.mu.Unlock()
	r.limits = l
}

// chargeUDP leaves ordinary transfers to wait for the time a desktop
// datagram uses, even when the line already has a queue.
func (r *Relay) chargeUDP(n int, now time.Time) {
	if r.inOrder.Load() {
		r.line.reserveWithin(n, now, -1)
		return
	}
	r.rate.charge(n, now)
}

// waitTurn holds a message back until the rate lets it through; false when the socket died first.
func (r *Relay) waitTurn(s *socket, n int) bool {
	if r.inOrder.Load() {
		return waitForRate(r.line.reserveWithin(n, time.Now(), -1), s.dead)
	}
	return r.rate.wait(s, n)
}
