package node

import (
	"bufio"
	"context"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/coder/websocket"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/certs"
	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

const (
	proxy4  = "PROXY TCP4 192.0.2.10 198.51.100.1 12345 24443\r\n"
	proxy6  = "PROXY TCP6 2001:db8::1 2001:db8::2 12345 24443\r\n"
	v2sig   = "\r\n\r\n\x00\r\nQUIT\n"
	binary4 = v2sig + "\x21\x11\x00\x0c\xc0\x00\x02\x0a\xc6\x33\x64\x01\x30\x39\x5f\x7b"
	binary6 = v2sig + "\x21\x21\x00\x24" +
		"\x20\x01\x0d\xb8" + "\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x01" +
		"\x20\x01\x0d\xb8" + "\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x02\x30\x39\x5f\x7b"
)

func TestProxyHeader(t *testing.T) {
	for header, want := range map[string]string{
		proxy4: "192.0.2.10:12345", binary4: "192.0.2.10:12345",
		proxy6: "[2001:db8::1]:12345", binary6: "[2001:db8::1]:12345",
	} {
		r := bufio.NewReaderSize(strings.NewReader(header+"hello"), maxProxyLine)
		got, err := readProxyHeader(r)
		if err != nil || got.String() != want {
			t.Fatalf("got %v, %v, want %s", got, err, want)
		}
		if rest, err := io.ReadAll(r); err != nil || string(rest) != "hello" {
			t.Fatalf("lost data after header: %q, %v", rest, err)
		}
	}
	for _, bad := range []string{
		"", "PROXY UNKNOWN\r\n", "PROXY " + strings.Repeat("x", 200) + "\r\n",
		strings.Replace(proxy4, "\r\n", "\n", 1), strings.Replace(proxy4, "TCP4", "TCP6", 1),
		strings.Replace(proxy4, "192.0.2.10", "0.0.0.0", 1), strings.Replace(proxy4, "198.51.100.1", "bad", 1),
		strings.Replace(proxy6, "::1", "::1%en0", 1), strings.Replace(proxy6, "12345", "65536", 1),
		strings.Replace(proxy4, "24443", "0", 1), binary4[:len(binary4)-1],
		v2sig + "\x20\x11\x00\x0c" + binary4[16:], v2sig + "\x21\x12\x00\x0c" + binary4[16:],
		v2sig + "\x21\x11\xff\xff", v2sig + "\x21\x21\x00\x0c" + binary4[16:],
	} {
		if _, err := readProxyHeader(bufio.NewReaderSize(strings.NewReader(bad), maxProxyLine)); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
}

func TestNodeProxyDeadline(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		server, peer := net.Pipe()
		defer server.Close()
		defer peer.Close()
		c := &proxyConn{Conn: server, reader: bufio.NewReaderSize(server, maxProxyLine)}
		var timeout net.Error
		if _, err := c.Read(make([]byte, 1)); !errors.As(err, &timeout) || !timeout.Timeout() {
			t.Fatalf("wanted a header timeout, got %v", err)
		}
	})
}

func serveProxyTest(t *testing.T, peers ...netip.Addr) (string, string) {
	t.Helper()
	n, err := New(Options{
		Dir: t.TempDir(), Listen: "127.0.0.1:0", ProxyIPs: peers,
		Relay: relay.Options{MaxConnectionsPerAddress: 1},
	})
	if err != nil {
		t.Fatal(err)
	}
	n.mode = serving
	l, err := n.listen()
	if err != nil {
		t.Fatal(err)
	}
	server := n.tlsServer(n)
	done := make(chan error, 1)
	go func() { done <- server.ServeTLS(l, "", "") }()
	t.Cleanup(func() {
		server.Close()
		if err := <-done; !errors.Is(err, http.ErrServerClosed) {
			t.Error(err)
		}
	})
	return l.Addr().String(), n.pin
}

func proxyClient(header, pin string) *http.Client {
	return &http.Client{Transport: &http.Transport{
		DisableKeepAlives: true,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			c, err := (&net.Dialer{}).DialContext(ctx, network, addr)
			if err == nil && header != "" {
				if _, err := io.WriteString(c, header); err != nil {
					c.Close()
					return nil, err
				}
			}
			return c, err
		},
		TLSClientConfig: &tls.Config{
			InsecureSkipVerify: true,
			VerifyConnection: func(state tls.ConnectionState) error {
				if certs.Pin(state.PeerCertificates[0]) != pin {
					return errors.New("wrong node pin")
				}
				return nil
			},
		},
	}}
}

func TestNodeProxyTLS(t *testing.T) {
	trusted := netip.MustParseAddr("127.0.0.1")
	for _, test := range []struct {
		name   string
		peers  []netip.Addr
		header string
		want   bool
	}{
		{"direct", nil, "", true},
		{"direct-with-header", nil, proxy4, false},
		{"trusted", []netip.Addr{trusted}, proxy4, true},
		{"absent", []netip.Addr{trusted}, "", false},
		{"forged", []netip.Addr{netip.MustParseAddr("192.0.2.7")}, proxy4, false},
		{"malformed", []netip.Addr{trusted}, "PROXY UNKNOWN\r\n", false},
	} {
		t.Run(test.name, func(t *testing.T) {
			addr, pin := serveProxyTest(t, test.peers...)
			client := proxyClient(test.header, pin)
			client.Timeout = 4 * time.Second
			res, err := client.Get("https://" + addr + "/v1/ping")
			if err != nil {
				if test.want {
					t.Fatal(err)
				}
				return
			}
			res.Body.Close()
			if !test.want || res.StatusCode != http.StatusNoContent {
				t.Fatalf("unexpected TLS response %d", res.StatusCode)
			}
		})
	}
}

func TestNodeProxySlowPeerAndPerIPLimits(t *testing.T) {
	addr, pin := serveProxyTest(t, netip.MustParseAddr("127.0.0.1"))
	slow, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer slow.Close()
	if _, err := io.WriteString(slow, "P"); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	for _, test := range []struct {
		header, xff string
		status      int
	}{
		{proxy4, "192.0.2.11", 101},
		{binary4, "192.0.2.12", 429},
		{proxy6, "192.0.2.11", 101},
	} {
		ws, res, err := websocket.Dial(ctx, "wss://"+addr+"/v1/hosts/"+strings.Repeat("a", 26), &websocket.DialOptions{
			HTTPClient: proxyClient(test.header, pin),
			HTTPHeader: http.Header{"X-Forwarded-For": {test.xff}},
		})
		if ws != nil {
			defer ws.CloseNow()
		}
		if res == nil || res.StatusCode != test.status || (err == nil) != (test.status == 101) {
			t.Fatalf("want %d, got %v, %v", test.status, res, err)
		}
	}
}
