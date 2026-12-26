package relay

import (
	"regexp"
	"strconv"
	"time"

	"github.com/coder/websocket"
)

// RDUDP registers a joined pair on the optional desktop UDP listener.
// Register returns its port and a removal function, or zero and nil.
// Call reserve before each write and written only for successful writes.
type RDUDP interface {
	Port() int
	Register(host, hostPwd, device, devicePwd string, limit int, reserve func(int) bool, written func(int)) (int, func())
}

// Keep the identity of the registration so an in-flight datagram from before
// a replacement cannot spend the new registration's share.
type udpRegistration struct {
	remove func()
}

func (s *socket) removeUDP() {
	if s.udp != nil {
		s.udp.remove()
		s.udp = nil
	}
}

var iceChars = regexp.MustCompile(`^[A-Za-z0-9+/]+$`)

func iceCredentials(data []byte) (string, string, bool) {
	fields, ok := object(data)
	if !ok || len(fields) != 2 {
		return "", "", false
	}
	user, _ := stringField(fields, "ufrag")
	pwd, _ := stringField(fields, "pwd")
	return user, pwd, len(user) >= 4 && len(user) <= 256 && len(pwd) >= 22 && len(pwd) <= 256 &&
		iceChars.MatchString(user) && iceChars.MatchString(pwd)
}

// udpMessage runs with r.mu held on the joined accept socket only.
func (r *Relay) udpMessage(s *socket, data []byte) {
	if len(data) > 2048 {
		r.end(s, CloseMalformed, CloseMalformed)
		return
	}
	kind, fields, ok := messageType(data)
	if !ok || kind != "udp" {
		r.end(s, CloseMalformed, CloseMalformed)
		return
	}
	if !r.rd.active(r.rd.policy.Generation) {
		r.end(s, CloseGoingAway, CloseGoingAway)
		return
	}
	if !r.checkRDPair(s.pair) {
		return
	}
	s.removeUDP()
	if len(fields) != 1 {
		host, hostPwd, hostOK := iceCredentials(fields["host"])
		device, devicePwd, deviceOK := iceCredentials(fields["device"])
		if len(fields) != 3 || !hostOK || !deviceOK {
			r.end(s, CloseMalformed, CloseMalformed)
			return
		}
		reg := new(udpRegistration)
		// Each joined pair already owns a device and an accept socket.
		port, remove := r.opts.RDUDP.Register(host, hostPwd, device, devicePwd, r.limits.MaxConnections/2,
			func(n int) bool { return r.reserveUDP(s, reg, n) },
			func(n int) {
				// Count one read and one write only after the datagram goes out.
				r.bytes.Add(2 * uint64(n))
				r.bytesOut.Add(uint64(n))
				r.writtenBytes.Add(uint64(n))
				r.writtenRD(s, n)
			})
		if port != 0 {
			reg.remove = remove
			s.udp = reg
			s.trySend(websocket.MessageText, []byte(`{"type":"udp","port":`+strconv.Itoa(port)+`}`))
			return
		}
	}
	s.trySend(websocket.MessageText, []byte(`{"type":"udp"}`))
}

// Spend neither budget unless both can send immediately. UDP never queues
// behind TCP writes or treats a skipped packet as a stalled desktop.
func (r *Relay) reserveUDP(s *socket, reg *udpRegistration, n int) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if s.ended || s.udp != reg || !r.rd.active(r.rd.policy.Generation) || !r.checkRDPair(s.pair) {
		return false
	}
	// A writer can signal close before the reader removes the pair.
	if !waitForRate(0, s.dead) || !waitForRate(0, s.pair.dead) {
		return false
	}
	usage := r.rd.usage(s)
	now, free := time.Now(), usage.free
	if reserveRate(&free, r.rd.share(), n, now, 0) > 0 || r.rd.rate.reserveWithin(n, now, 0) > 0 {
		return false
	}
	usage.free = free
	r.chargeUDP(n, now)
	return true
}
