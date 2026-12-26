package node

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/pion/stun/v3"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/node/fakeapi"
)

func TestRDUDPApproval(t *testing.T) {
	w := newWorld(t, "sponsor")
	w.stunListen = "127.0.0.1:0"
	w.rdUDP = true
	d, _ := startRDIn(t, w, 0)
	host := d.hostRD(w.api.RDToken(nodeID, "account", "host"))
	device := d.device(w.api.RDToken(nodeID, "account", "device"))
	accept := d.accept(host, device)
	register := func(port int) {
		t.Helper()
		d.send(accept, json.RawMessage(`{"type":"udp","host":{"ufrag":"host","pwd":"hostPassword0123456789"},"device":{"ufrag":"device","pwd":"devicePassword0123456789"}}`))
		want := `{"type":"udp"}`
		if port != 0 {
			want = fmt.Sprintf(`{"type":"udp","port":%d}`, port)
		}
		if msg, err := d.read(accept); err != nil || msg != want {
			t.Fatalf("registration got %q, %v, want %q", msg, err, want)
		}
	}
	approval := func(on bool) int {
		t.Helper()
		w.api.Update(nodeID, func(n *fakeapi.Node) { n.STUNAllowed = on })
		var port float64
		wait(t, "reported UDP port and dedicated feature", func() bool {
			port, _ = w.heartbeat()["udpPort"].(float64)
			if (port > 0) != on {
				return false
			}
			res, err := d.client.Get("https://" + d.address + "/v1")
			if err != nil {
				return false
			}
			defer res.Body.Close()
			body, err := io.ReadAll(res.Body)
			return res.StatusCode == 200 && err == nil && bytes.Contains(body, []byte(`"rd-udp-v1"`)) == on
		})
		return int(port)
	}
	register(approval(false))
	port := approval(true)
	register(port)
	if _, info := w.get("/v1"); strings.Contains(info, "rd-udp-v1") {
		t.Fatal("advertised on ordinary listener")
	}

	client := func() *net.UDPConn {
		c, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.Close() })
		return c
	}
	a, b := client(), client()
	put := func(c *net.UDPConn, p []byte) {
		t.Helper()
		if _, err := c.WriteToUDP(p, &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: port}); err != nil {
			t.Fatal(err)
		}
	}
	read := func(c *net.UDPConn) []byte {
		t.Helper()
		c.SetReadDeadline(time.Now().Add(2 * time.Second))
		buf := make([]byte, 1500)
		n, src, err := c.ReadFromUDP(buf)
		if err != nil || src.Port != port {
			t.Fatalf("unexpected UDP source %v: %v", src, err)
		}
		return buf[:n]
	}
	check := func(name, key string) []byte {
		return stun.MustBuild(stun.BindingRequest, stun.TransactionID, stun.NewUsername(name), stun.NewShortTermIntegrity(key), stun.Fingerprint).Raw
	}
	ha, db := check("device:host", "devicePassword0123456789"), check("host:device", "hostPassword0123456789")
	data := bytes.Repeat([]byte{128}, 1200)
	put(a, ha)
	put(b, db)
	if !bytes.Equal(read(a), db) {
		t.Fatal("wrong check")
	}
	put(a, data)
	if !bytes.Equal(read(b), data) {
		t.Fatal("changed video payload")
	}
	// No WebSocket writes while comparing the next heartbeat's counters.
	wait(t, "settled traffic", func() bool { return w.api.Update(nodeID, nil).RDBytesOut >= 31200 })
	before := w.api.Update(nodeID, nil)
	put(b, data)
	if !bytes.Equal(read(a), data) {
		t.Fatal("wrong return data")
	}
	wait(t, "UDP heartbeat accounting", func() bool {
		n := w.api.Update(nodeID, nil)
		return n.RDBytesOut-before.RDBytesOut == int64(len(data)) && n.BootBytes-before.BootBytes == int64(len(data))
	})
	approval(false)
	d.pass(accept, device, 42)
	port = approval(true)
	put(a, ha)
	put(b, db)
	put(a, data)
	req := stun.MustBuild(stun.BindingRequest, stun.TransactionID)
	for _, c := range []*net.UDPConn{a, b} {
		put(c, req.Raw)
		reply := stun.Message{Raw: read(c)}
		if reply.Decode() != nil || reply.Type != stun.BindingSuccess || reply.TransactionID != req.TransactionID {
			t.Fatal("stale registration survived withdrawal")
		}
	}
	register(port)
	d.send(device, map[string]string{"type": "udp"})
	d.closed(device, websocket.StatusCode(4400))
}
