// Package stunserver answers unauthenticated STUN Binding requests over UDP.
package stunserver

import (
	"encoding/binary"
	"errors"
	"hash/maphash"
	"net"
	"net/netip"
	"time"

	"github.com/pion/stun/v3"
)

const (
	maxPacket  = 512
	perSecond  = 20
	maxSources = 4096
)

type Server struct {
	conn *net.UDPConn
	done chan struct{}
}

// Start leaves the socket closed unless an operator supplied a listen address.
func Start(listen string, logf func(string, ...any)) (*Server, error) {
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
	s := &Server{conn: conn, done: make(chan struct{})}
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
	var received, answered uint64
	var limit limiter
	// Read one extra byte so a truncated datagram cannot pass as a complete request.
	var buf [maxPacket + 1]byte
	for {
		n, from, err := s.conn.ReadFromUDPAddrPort(buf[:])
		if errors.Is(err, net.ErrClosed) {
			break
		}
		if err != nil {
			continue
		}
		received++
		if n > maxPacket || !stun.IsMessage(buf[:n]) || !limit.allow(from.Addr(), time.Now().Unix()) {
			continue
		}
		if reply := binding(buf[:n], from); reply != nil {
			if _, err := s.conn.WriteToUDPAddrPort(reply, from); err == nil {
				answered++
			}
		}
	}
	logf("STUN stopped: received=%d answered=%d", received, answered)
}

// One reader owns the counters. Rotate the seed and discard the counts every
// second so no address is kept and a flood of distinct sources has a fixed cost.
type limiter struct {
	second int64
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
		l.second, l.seed = second, maphash.MakeSeed()
	}
	key := maphash.Comparable(l.seed, ip.Unmap())
	count := l.counts[key]
	if count >= perSecond || (count == 0 && len(l.counts) >= maxSources) {
		return false
	}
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
