// Package stunserver answers unauthenticated STUN Binding requests over UDP.
package stunserver

import (
	"encoding/binary"
	"errors"
	"hash/maphash"
	"net"
	"net/netip"
	"sync"
	"time"

	"github.com/pion/stun/v3"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/udprelay"
)

const (
	maxPacket       = 512
	perSecond       = 20
	globalPerSecond = 512 // At most 100 bytes per IPv6 reply including IP and UDP headers.
)

type Server struct {
	conn   *net.UDPConn
	done   chan struct{}
	recent recentEndpoints
	udp    *udprelay.Forwarder
}

// Load returns the number of distinct endpoints answered in the last minute
// and the actual UDP port. A disabled listener has neither.
func (s *Server) Load() (connections, port int) {
	if s == nil {
		return 0, 0
	}
	return s.recent.count(time.Now()), s.conn.LocalAddr().(*net.UDPAddr).Port
}

// Start leaves the socket closed unless an operator supplied a listen address.
func Start(listen string, logf func(string, ...any)) (*Server, error) {
	return StartWithUDP(listen, logf, nil)
}

// StartWithUDP shares the Binding listener with an optional desktop forwarder.
func StartWithUDP(listen string, logf func(string, ...any), udp *udprelay.Forwarder) (*Server, error) {
	if listen == "" {
		return nil, nil
	}
	addr, err := net.ResolveUDPAddr("udp", listen)
	if err != nil {
		return nil, err
	}
	conn, err := net.ListenUDP("udp", addr)
	if err != nil {
		return nil, err
	}
	s := &Server{conn: conn, done: make(chan struct{}), udp: udp}
	if udp != nil {
		udp.SetConn(conn)
	}
	logf("STUN listening on UDP")
	go s.serve(logf)
	return s, nil
}

func (s *Server) Close() {
	if s != nil {
		s.conn.Close()
		<-s.done
	}
}

func (s *Server) serve(logf func(string, ...any)) {
	defer close(s.done)
	if s.udp != nil {
		defer s.udp.SetConn(nil)
	}
	var received, answered uint64
	var limit limiter
	// Read one extra byte so a truncated datagram cannot pass as a complete request.
	size := maxPacket
	if s.udp != nil {
		size = udprelay.MaxPacket
	}
	buf := make([]byte, size+1)
	for {
		n, from, err := s.conn.ReadFromUDPAddrPort(buf)
		if errors.Is(err, net.ErrClosed) {
			break
		}
		if err != nil {
			continue
		}
		if s.udp != nil && s.udp.Handle(buf[:n], from) {
			continue
		}
		received++
		if n > maxPacket || !stun.IsMessage(buf[:n]) || !limit.allow(from.Addr(), time.Now().Unix()) {
			continue
		}
		if reply := binding(buf[:n], from); reply != nil {
			if n, err := s.conn.WriteToUDPAddrPort(reply, from); err == nil && n == len(reply) {
				answered++
				s.recent.record(from, time.Now())
			}
		}
	}
	logf("STUN stopped: received=%d answered=%d", received, answered)
}

// UDP has no connection lifetime. Keep only per-listener hashes, with a
// hard bound just above the global request budget for a sliding minute.
type recentEndpoints struct {
	mu    sync.Mutex
	seed  maphash.Seed
	last  map[uint64]time.Time
	swept time.Time
}

func (r *recentEndpoints) record(from netip.AddrPort, now time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.last == nil {
		r.seed, r.last = maphash.MakeSeed(), make(map[uint64]time.Time)
	}
	if now.Sub(r.swept) >= time.Second {
		r.sweep(now)
	}
	key := maphash.Comparable(r.seed, from)
	if _, known := r.last[key]; known || len(r.last) < 64*globalPerSecond {
		r.last[key] = now
	}
}

func (r *recentEndpoints) sweep(now time.Time) {
	for key, seen := range r.last {
		if now.Sub(seen) >= time.Minute {
			delete(r.last, key)
		}
	}
	r.swept = now
}

func (r *recentEndpoints) count(now time.Time) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.sweep(now)
	return len(r.last)
}

// One reader owns the counters. The global budget also bounds the number
// of hashes stored until the first request in a new second.
type limiter struct {
	second int64
	total  int
	seed   maphash.Seed
	counts map[uint64]int
}

func (l *limiter) allow(ip netip.Addr, second int64) bool {
	if l.counts == nil || l.second != second {
		if l.counts == nil {
			l.counts = make(map[uint64]int)
		} else {
			clear(l.counts)
		}
		l.second, l.seed, l.total = second, maphash.MakeSeed(), 0
	}
	if l.total >= globalPerSecond {
		return false
	}
	key := maphash.Comparable(l.seed, ip.Unmap())
	if l.counts[key] >= perSecond {
		return false
	}
	l.total++
	l.counts[key]++
	return true
}

func binding(packet []byte, from netip.AddrPort) []byte {
	// The decoder also accepts a message at the start of a longer buffer.
	if len(packet) < 20 || len(packet) > maxPacket || binary.BigEndian.Uint16(packet) != stun.BindingRequest.Value() ||
		int(binary.BigEndian.Uint16(packet[2:])) != len(packet)-20 {
		return nil
	}
	req := stun.Message{Raw: packet}
	if req.Decode() != nil {
		return nil
	}
	fingerprint := false
	for i, attr := range req.Attributes {
		// Plain Binding needs no comprehension-required attributes.
		if attr.Type.Required() {
			return nil
		}
		if attr.Type == stun.AttrFingerprint {
			if i != len(req.Attributes)-1 || stun.Fingerprint.Check(&req) != nil {
				return nil
			}
			fingerprint = true
		}
	}
	mapped := stun.XORMappedAddress{IP: from.Addr().Unmap().AsSlice(), Port: int(from.Port())}
	response, err := stun.Build(stun.BindingSuccess, &req, mapped)
	if err != nil || (fingerprint && stun.Fingerprint.AddTo(response) != nil) {
		return nil
	}
	return response.Raw
}
