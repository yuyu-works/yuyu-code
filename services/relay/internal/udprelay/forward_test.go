package udprelay

import (
	"bytes"
	"net/netip"
	"testing"
	"time"

	"github.com/pion/stun/v3"
)

func TestCheckBudget(t *testing.T) {
	var a, b endpoint
	now := time.Now()
	for i := range 100 {
		if !a.allowCheck(now.Add(time.Duration(i) * time.Millisecond)) {
			t.Fatal("early limit")
		}
	}
	if a.allowCheck(now.Add(999*time.Millisecond)) || !b.allowCheck(now) ||
		!a.allowCheck(now.Add(time.Second)) || a.allowCheck(now.Add(time.Second)) {
		t.Fatal("expected 100 checks per endpoint in a sliding second")
	}
}

func FuzzParse(f *testing.F) {
	const key = "devicePassword0123456789"
	name := stun.NewUsername("device:host")
	mac := stun.NewShortTermIntegrity(key)
	f.Add(stun.MustBuild(stun.BindingRequest, name, mac, stun.Fingerprint).Raw)
	f.Add(stun.MustBuild(stun.BindingRequest, mac, name).Raw)
	f.Add(stun.MustBuild(stun.BindingRequest).Raw)
	f.Add(stun.MustBuild(stun.BindingSuccess).Raw)
	f.Add([]byte{0x80, 0x60})
	f.Add([]byte{})
	f.Fuzz(func(t *testing.T, p []byte) {
		original := bytes.Clone(p)
		var r Forwarder
		from := netip.MustParseAddrPort("127.0.0.1:12345")
		e := &endpoint{key: key, peer: &endpoint{}}
		r.users = map[string]*endpoint{"device:host": e}
		r.addrs = make(map[netip.AddrPort]*endpoint)
		r.Handle(p, from)
		if !bytes.Equal(original, p) {
			t.Fatal("packet changed")
		}
		if e.addr.IsValid() {
			m := stun.Message{Raw: p}
			if len(p) > 1500 || m.Decode() != nil || int(m.Length)+20 != len(p) ||
				m.Type != stun.BindingRequest || mac.Check(&m) != nil {
				t.Fatal("learned address without a valid check")
			}
		}
	})
}
