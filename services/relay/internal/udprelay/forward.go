// Package udprelay forwards datagrams between two ICE endpoints on a shared STUN socket.
package udprelay

import (
	"encoding/binary"
	"net"
	"net/netip"
	"sync"
	"time"

	"github.com/pion/stun/v3"
)

const MaxPacket = 1500

// Forwarder has one reader, the STUN server. Registrations come from the
// desktop listener and may end while a datagram is being checked.
type Forwarder struct {
	mu    sync.Mutex
	conn  *net.UDPConn
	users map[string]*endpoint
	addrs map[netip.AddrPort]*endpoint
}

type endpoint struct {
	peer    *endpoint
	key     string
	addr    netip.AddrPort
	checks  [100]time.Time
	next    int
	reserve func(int) bool
	written func(int)
}

func (e *endpoint) allowCheck(now time.Time) bool {
	if now.Sub(e.checks[e.next]) < time.Second {
		return false
	}
	e.checks[e.next] = now
	e.next = (e.next + 1) % len(e.checks)
	return true
}

// SetConn starts a fresh registration table. Passing nil withdraws the port.
func (f *Forwarder) SetConn(conn *net.UDPConn) {
	f.mu.Lock()
	defer f.mu.Unlock()
	// A socket may keep its removal callback until TLS ends.
	for _, e := range f.users {
		e.key, e.addr = "", netip.AddrPort{}
	}
	f.conn = conn
	f.users = make(map[string]*endpoint)
	f.addrs = make(map[netip.AddrPort]*endpoint)
}

func (f *Forwarder) Port() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.port()
}

func (f *Forwarder) port() int {
	if f.conn == nil {
		return 0
	}
	return f.conn.LocalAddr().(*net.UDPAddr).Port
}

// Register indexes the sender by the full receiver:sender username.
// A stale removal must not release a new registration with the same names.
func (f *Forwarder) Register(host, hostPwd, device, devicePwd string, limit int, reserve func(int) bool, written func(int)) (int, func()) {
	f.mu.Lock()
	defer f.mu.Unlock()
	a, b := device+":"+host, host+":"+device
	if f.conn == nil || len(f.users)/2 >= limit || a == b || f.users[a] != nil || f.users[b] != nil {
		return 0, nil
	}
	h := &endpoint{key: devicePwd, reserve: reserve, written: written}
	d := &endpoint{key: hostPwd, reserve: reserve, written: written}
	h.peer, d.peer = d, h
	f.users[a], f.users[b] = h, d
	return f.port(), func() {
		f.mu.Lock()
		defer f.mu.Unlock()
		if f.users[a] == h {
			delete(f.users, a)
			delete(f.users, b)
			delete(f.addrs, h.addr)
			delete(f.addrs, d.addr)
		}
	}
}

// Handle returns false only for plain Binding requests, which the STUN
// listener answers under its own limits.
func (f *Forwarder) Handle(p []byte, from netip.AddrPort) bool {
	if len(p) == 0 || len(p) > MaxPacket {
		return true
	}
	var req stun.Message
	var user string
	if p[0] < 4 {
		req.Raw = p
		if len(p) < 20 || int(binary.BigEndian.Uint16(p[2:])) != len(p)-20 || req.Decode() != nil {
			return true
		}
		if req.Type == stun.BindingRequest {
			name, err := req.Get(stun.AttrUsername)
			if err != nil {
				return false
			}
			if len(name) == 0 || !validCheck(&req) {
				return true
			}
			user = string(name)
		}
	}
	f.mu.Lock()
	src := f.addrs[from]
	if user != "" {
		sender := f.users[user]
		if sender == nil || (src != nil && src != sender) || !sender.allowCheck(time.Now()) ||
			stun.NewShortTermIntegrity(sender.key).Check(&req) != nil {
			f.mu.Unlock()
			return true
		}
		if sender.addr != from {
			delete(f.addrs, sender.addr)
			sender.addr = from
			f.addrs[from] = sender
		}
		src = sender
	}
	if src == nil || !src.peer.addr.IsValid() {
		f.mu.Unlock()
		return true
	}
	f.mu.Unlock()

	// Never enter the relay with the table locked. Removal takes the locks in
	// the opposite order. Recheck ownership before writing on the one reader.
	if src.reserve(len(p)) && f.write(src, from, p) {
		src.written(len(p))
	}
	return true
}

func (f *Forwarder) write(src *endpoint, from netip.AddrPort, p []byte) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.addrs[from] != src {
		return false
	}
	// Bound a full kernel send buffer while removal waits on this lock.
	if err := f.conn.SetWriteDeadline(time.Now().Add(5 * time.Millisecond)); err != nil {
		return false
	}
	n, err := f.conn.WriteToUDPAddrPort(p, src.peer.addr)
	f.conn.SetWriteDeadline(time.Time{})
	return err == nil && n == len(p)
}

// The username must be unique and covered by MESSAGE-INTEGRITY. The decoder
// retains attributes after it, including ones outside the authenticated prefix.
func validCheck(m *stun.Message) bool {
	var user, integrity bool
	for i, a := range m.Attributes {
		switch a.Type {
		case stun.AttrUsername:
			if user || integrity {
				return false
			}
			user = true
		case stun.AttrMessageIntegrity:
			if !user || integrity || a.Length != 20 {
				return false
			}
			integrity = true
		case stun.AttrFingerprint:
			if i != len(m.Attributes)-1 || stun.Fingerprint.Check(m) != nil {
				return false
			}
		}
	}
	return integrity
}
