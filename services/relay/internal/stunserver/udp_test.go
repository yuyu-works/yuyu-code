package stunserver

import (
	"bytes"
	"encoding/binary"
	"net"
	"testing"
	"time"

	"github.com/pion/stun/v3"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/udprelay"
)

const (
	hostKey   = "hostPassword0123456789"
	deviceKey = "devicePassword0123456789"
)

func check(user, key string) []byte {
	return stun.MustBuild(stun.BindingRequest, stun.TransactionID, stun.NewUsername(user),
		stun.NewShortTermIntegrity(key), stun.Fingerprint).Raw
}

func udpClient(t *testing.T, s *Server) *net.UDPConn {
	t.Helper()
	c, err := net.DialUDP("udp", nil, s.conn.LocalAddr().(*net.UDPAddr))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	return c
}

func put(t *testing.T, c *net.UDPConn, p []byte) {
	t.Helper()
	if _, err := c.Write(p); err != nil {
		t.Fatal(err)
	}
}

func want(t *testing.T, c *net.UDPConn, p []byte) {
	t.Helper()
	c.SetReadDeadline(time.Now().Add(2 * time.Second))
	var buf [1600]byte
	n, err := c.Read(buf[:])
	if err != nil || !bytes.Equal(buf[:n], p) {
		t.Fatalf("received %d bytes, want %d unchanged: %v", n, len(p), err)
	}
}

// The plain request goes through the same reader after the preceding packets.
// An unexpected forward or reply will arrive before its Binding response.
func fence(t *testing.T, c *net.UDPConn) {
	t.Helper()
	p := stun.MustBuild(stun.BindingRequest, stun.TransactionID, stun.Fingerprint).Raw
	put(t, c, p)
	want(t, c, binding(p, c.LocalAddr().(*net.UDPAddr).AddrPort()))
}

func TestSharedPort(t *testing.T) {
	var f udprelay.Forwarder
	s, err := StartWithUDP("127.0.0.1:0", t.Logf, &f)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	a, b, next := udpClient(t, s), udpClient(t, s), udpClient(t, s)
	ha, db := check("device:host", deviceKey), check("host:device", hostKey)
	data := []byte{0x80, 1, 2, 3}
	put(t, a, ha)
	put(t, b, db)
	put(t, a, data)
	fence(t, a)
	fence(t, b)

	register := func(host, device string, limit int) (int, func()) {
		return f.Register(host, hostKey, device, deviceKey, limit, func(int) bool { return true }, func(int) {})
	}
	port, remove := register("host", "device", 1)
	if _, actual := s.Load(); port != actual || f.Port() != actual {
		t.Fatalf("registration returned %d, listener %d", port, actual)
	}
	for _, names := range [][2]string{{"host", "device"}, {"device", "host"}, {"same", "same"}} {
		if p, _ := register(names[0], names[1], 2); p != 0 {
			t.Fatal("ambiguous username accepted")
		}
	}
	if p, _ := register("left", "right", 1); p != 0 {
		t.Fatal("pair limit exceeded")
	}
	put(t, a, ha)
	put(t, a, data)
	fence(t, a)
	fence(t, b)
	put(t, b, db)
	want(t, a, db)

	for _, p := range [][]byte{ha, stun.MustBuild(stun.BindingSuccess, stun.TransactionID).Raw,
		{22, 254, 253}, data, bytes.Repeat([]byte{0x80}, 1500)} {
		put(t, a, p)
		want(t, b, p)
	}
	put(t, b, data)
	want(t, a, data)

	badLen := bytes.Clone(ha)
	binary.BigEndian.PutUint16(badLen[2:], uint16(len(ha)-24))
	badAttr := bytes.Clone(ha)
	binary.BigEndian.PutUint16(badAttr[22:], 1500)
	badFingerprint := bytes.Clone(ha)
	badFingerprint[len(ha)-1] ^= 1
	mi := stun.NewShortTermIntegrity(deviceKey)
	u := stun.NewUsername("device:host")
	for _, p := range [][]byte{
		check("other:host", deviceKey), check("host:device", deviceKey),
		check("device:host", hostKey), db, ha[:9], ha[:len(ha)-1], badLen, badAttr, badFingerprint,
		stun.MustBuild(stun.BindingRequest, u).Raw, stun.MustBuild(stun.BindingRequest, mi).Raw,
		stun.MustBuild(stun.BindingRequest, mi, u).Raw, stun.MustBuild(stun.BindingRequest, u, u, mi).Raw,
		bytes.Repeat([]byte{0x80}, 1501),
	} {
		put(t, a, p)
	}
	put(t, next, check("device:host", hostKey))
	put(t, next, data)
	put(t, b, data)
	want(t, a, data)
	fence(t, b)
	fence(t, next)
	put(t, next, ha)
	want(t, b, ha)
	put(t, a, data)
	put(t, b, data)
	want(t, next, data)
	fence(t, a)
	fence(t, b)

	c, d := udpClient(t, s), udpClient(t, s)
	if p, _ := register("left", "right", 2); p != port {
		t.Fatal("second pair refused")
	}
	put(t, c, check("right:left", deviceKey))
	reply := check("left:right", hostKey)
	put(t, d, reply)
	want(t, c, reply)
	put(t, c, ha)
	put(t, c, data)
	want(t, d, data)
	put(t, b, data)
	want(t, next, data)
	fence(t, b)

	remove()
	put(t, next, ha)
	put(t, b, db)
	put(t, next, data)
	fence(t, b)
	fence(t, next)
	s.Close()
	if f.Port() != 0 {
		t.Fatal("closed socket still advertised")
	}
	if p, _ := register("left", "right", 2); p != 0 {
		t.Fatal("registered while closed")
	}
}

func TestRemovalDuringReservation(t *testing.T) {
	var f udprelay.Forwarder
	s, err := StartWithUDP("127.0.0.1:0", t.Logf, &f)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	a, b := udpClient(t, s), udpClient(t, s)
	cancel := make(chan func(), 1)
	_, remove := f.Register("host", hostKey, "device", deviceKey, 1, func(int) bool {
		(<-cancel)()
		return true
	}, func(int) { t.Error("charged a stale write") })
	cancel <- remove
	put(t, a, check("device:host", deviceKey))
	put(t, b, check("host:device", hostKey))
	fence(t, a)
	if port, _ := f.Register("host", hostKey, "device", deviceKey, 1, func(int) bool { return true }, func(int) {}); port == 0 {
		t.Fatal("removal did not release the names")
	}
	remove()
	put(t, a, check("device:host", deviceKey))
	p := check("host:device", hostKey)
	put(t, b, p)
	want(t, a, p)
}
