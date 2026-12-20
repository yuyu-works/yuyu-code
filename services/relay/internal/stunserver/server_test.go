package stunserver

import (
	"bytes"
	"encoding/binary"
	"encoding/hex"
	"log"
	"net"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/pion/stun/v3"
)

func TestBinding(t *testing.T) {
	// RFC 5769 sections 2.2 and 2.3, with only XOR-MAPPED-ADDRESS in the reply.
	request, err := hex.DecodeString("000100002112a442b7e7a701bc34d686fa87dfae")
	if err != nil {
		t.Fatal(err)
	}
	for address, want := range map[string]string{
		"192.0.2.1:32853": "002000080001a147e112a643",
		"[2001:db8:1234:5678:11:2233:4455:6677]:32853": "002000140002a1470113a9faa5d3f179bc25f4b5bed2b9d9",
	} {
		got := binding(request, netip.MustParseAddrPort(address))
		if len(got) < 20 || hex.EncodeToString(got[20:]) != want ||
			binary.BigEndian.Uint16(got) != 0x0101 || int(binary.BigEndian.Uint16(got[2:])) != len(got)-20 ||
			!bytes.Equal(got[4:20], request[4:]) {
			t.Fatalf("%s: %x", address, got)
		}
	}
}

func TestDrop(t *testing.T) {
	req := stun.MustBuild(stun.BindingRequest, stun.TransactionID)
	corrupt := func(at int) []byte {
		b := bytes.Clone(req.Raw)
		b[at] ^= 0x80
		return b
	}
	withAttr := func(attr stun.AttrType, size int) []byte {
		m := stun.MustBuild(stun.BindingRequest, stun.TransactionID)
		m.Add(attr, make([]byte, size))
		return m.Raw
	}
	truncated := withAttr(stun.AttrSoftware, 4)
	binary.BigEndian.PutUint16(truncated[22:], 8)
	misplaced := stun.MustBuild(stun.BindingRequest, stun.Fingerprint, stun.NewSoftware("test"))
	for name, packet := range map[string][]byte{
		"short": req.Raw[:19], "cookie": corrupt(4), "length": corrupt(2), "reserved bits": corrupt(0),
		"trailing": append(bytes.Clone(req.Raw), 0), "response": stun.MustBuild(stun.BindingSuccess).Raw,
		"indication":            stun.MustBuild(stun.NewType(stun.MethodBinding, stun.ClassIndication)).Raw,
		"allocate":              stun.MustBuild(stun.NewType(stun.MethodAllocate, stun.ClassRequest)).Raw,
		"unsupported":           withAttr(0x0026, 4),
		"bad fingerprint":       withAttr(stun.AttrFingerprint, 4),
		"misplaced fingerprint": misplaced.Raw,
		"truncated attribute":   truncated,
		"oversize":              withAttr(0x8888, maxPacket),
	} {
		if got := binding(packet, netip.MustParseAddrPort("192.0.2.1:3478")); got != nil {
			t.Errorf("%s received a reply", name)
		}
	}
}

func TestLimit(t *testing.T) {
	var l limiter
	a := netip.MustParseAddr("192.0.2.1")
	for range perSecond {
		if !l.allow(a, 1) {
			t.Fatal("early drop")
		}
	}
	if l.allow(netip.MustParseAddr("::ffff:192.0.2.1"), 1) || !l.allow(a.Next(), 1) || !l.allow(a, 2) {
		t.Fatal("limit must be per address and expire")
	}
}

func TestGlobalLimit(t *testing.T) {
	var l limiter
	first := netip.MustParseAddr("192.0.2.1")
	next := first
	for range 512 {
		if !l.allow(next, 1) {
			t.Fatal("early global drop")
		}
		next = next.Next()
	}
	if l.allow(first, 1) || l.allow(next, 1) {
		t.Fatal("global limit exceeded across sources")
	}
	if !l.allow(next, 2) || !l.allow(first, 2) {
		t.Fatal("global budget did not reset")
	}
}

func TestRecentEndpoints(t *testing.T) {
	var activity recentEndpoints
	a := netip.MustParseAddrPort("192.0.2.1:2300")
	b := netip.MustParseAddrPort("192.0.2.1:2301")
	start := time.Now()
	activity.record(a, start)
	activity.record(b, start)
	activity.record(a, start.Add(30*time.Second))
	if activity.count(start.Add(59*time.Second)) != 2 || activity.count(start.Add(time.Minute)) != 1 ||
		activity.count(start.Add(90*time.Second)) != 0 {
		t.Fatal("count distinct endpoints for one minute from the latest response")
	}
	for i := range 65535 {
		activity.record(netip.AddrPortFrom(a.Addr(), uint16(i+1)), start.Add(time.Hour))
	}
	if activity.count(start.Add(time.Hour)) > 64*globalPerSecond {
		t.Fatal("unbounded endpoint tracking")
	}
}

func TestListen(t *testing.T) {
	var logs bytes.Buffer
	logf := log.New(&logs, "", 0).Printf
	if s, err := Start("", logf); err != nil || s != nil {
		t.Fatal("enabled by default")
	}
	for _, addr := range []string{"127.0.0.1:0", "[::1]:0"} {
		t.Run(addr, func(t *testing.T) {
			s, err := Start(addr, logf)
			if err != nil {
				t.Fatal(err)
			}
			defer s.Close()
			c, err := net.DialUDP("udp", nil, s.conn.LocalAddr().(*net.UDPAddr))
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			if err := c.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
				t.Fatal(err)
			}
			req := stun.MustBuild(stun.BindingRequest, stun.TransactionID, stun.NewSoftware("test"), stun.Fingerprint)
			if _, err := c.Write(req.Raw); err != nil {
				t.Fatal(err)
			}
			reply := stun.New()
			if _, err := reply.ReadFrom(c); err != nil {
				t.Fatal(err)
			}
			var mapped stun.XORMappedAddress
			local := c.LocalAddr().(*net.UDPAddr)
			if reply.Type != stun.BindingSuccess || reply.TransactionID != req.TransactionID ||
				stun.Fingerprint.Check(reply) != nil || mapped.GetFrom(reply) != nil ||
				!local.IP.Equal(mapped.IP) || local.Port != mapped.Port {
				t.Fatalf("unexpected response: %v", reply)
			}
		})
	}
	if strings.Contains(logs.String(), "127.0.0.1") || strings.Contains(logs.String(), "::1") ||
		strings.Count(logs.String(), "answered=1") != 2 {
		t.Fatal("expected totals only")
	}
}
