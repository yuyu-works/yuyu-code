package node

import (
	"bufio"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

type proxyListener struct {
	net.Listener
	peers []netip.Addr
}

func (n *Node) listen() (net.Listener, error) {
	l, err := net.Listen("tcp", n.opts.Listen)
	if err != nil || len(n.opts.ProxyIPs) == 0 {
		return l, err
	}
	return &proxyListener{Listener: l, peers: n.opts.ProxyIPs}, nil
}

func (l *proxyListener) Accept() (net.Conn, error) {
	for {
		conn, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		peer, ok := conn.RemoteAddr().(*net.TCPAddr)
		if !ok || !slices.Contains(l.peers, peer.AddrPort().Addr().Unmap()) {
			conn.Close()
			continue
		}
		return &proxyConn{Conn: conn, reader: bufio.NewReaderSize(conn, maxProxyLine)}, nil
	}
}

const maxProxyLine = 107 // Includes CRLF per PROXY v1.

var errProxy = errors.New("invalid TCP PROXY header")

// net/http asks for RemoteAddr in the connection's own goroutine, before
// starting its TLS handshake timer. Read the header there, never in Accept.
type proxyConn struct {
	net.Conn
	reader *bufio.Reader
	readMu sync.Mutex
	once   sync.Once
	addr   *net.TCPAddr
	err    error
}

func (c *proxyConn) init() {
	if c.err = c.SetReadDeadline(time.Now().Add(3 * time.Second)); c.err != nil {
		return
	}
	var src netip.AddrPort
	src, c.err = readProxyHeader(c.reader)
	if c.err == nil {
		c.addr = net.TCPAddrFromAddrPort(src)
		c.err = c.SetReadDeadline(time.Time{})
	}
}

func (c *proxyConn) RemoteAddr() net.Addr {
	c.once.Do(c.init)
	if c.err != nil {
		return c.Conn.RemoteAddr()
	}
	return c.addr
}

func (c *proxyConn) Read(p []byte) (int, error) {
	c.once.Do(c.init)
	if c.err != nil {
		return 0, c.err
	}
	// A single TCP segment can contain both the header and the ClientHello.
	c.readMu.Lock()
	defer c.readMu.Unlock()
	return c.reader.Read(p)
}

func readProxyHeader(r *bufio.Reader) (netip.AddrPort, error) {
	var src, dst netip.AddrPort
	first, err := r.Peek(1)
	if err != nil {
		return src, err
	}
	switch first[0] {
	case 'P':
		line, err := r.ReadSlice('\n')
		if err != nil || len(line) > maxProxyLine || !strings.HasSuffix(string(line), "\r\n") {
			return src, errProxy
		}
		fields := strings.Split(string(line[:len(line)-2]), " ")
		if len(fields) != 6 || fields[0] != "PROXY" || (fields[1] != "TCP4" && fields[1] != "TCP6") {
			return src, errProxy
		}
		address := func(host, port string) netip.AddrPort {
			ip, err := netip.ParseAddr(host)
			if err != nil || ip.Zone() != "" || ip.Is4() != (fields[1] == "TCP4") || len(port) > 5 {
				return netip.AddrPort{}
			}
			n, err := strconv.ParseUint(port, 10, 16)
			if err != nil {
				return netip.AddrPort{}
			}
			return netip.AddrPortFrom(ip.Unmap(), uint16(n))
		}
		src, dst = address(fields[2], fields[4]), address(fields[3], fields[5])
	case '\r':
		// Only PROXY STREAM with exactly the IPv4 or IPv6 address block.
		var hdr [16]byte
		if _, err := io.ReadFull(r, hdr[:]); err != nil || string(hdr[:13]) != "\r\n\r\n\x00\r\nQUIT\n\x21" {
			return src, errProxy
		}
		var body [36]byte
		n := int(binary.BigEndian.Uint16(hdr[14:]))
		if !(hdr[13] == 0x11 && n == 12 || hdr[13] == 0x21 && n == 36) {
			return src, errProxy
		}
		if _, err := io.ReadFull(r, body[:n]); err != nil {
			return src, err
		}
		width := (n - 4) / 2
		from, _ := netip.AddrFromSlice(body[:width])
		to, _ := netip.AddrFromSlice(body[width : 2*width])
		src = netip.AddrPortFrom(from.Unmap(), binary.BigEndian.Uint16(body[n-4:]))
		dst = netip.AddrPortFrom(to.Unmap(), binary.BigEndian.Uint16(body[n-2:]))
	default:
		return src, errProxy
	}
	for _, addr := range []netip.AddrPort{src, dst} {
		if addr.Port() == 0 || !(addr.Addr().IsGlobalUnicast() || addr.Addr().IsLoopback()) {
			return netip.AddrPort{}, errProxy
		}
	}
	return src, nil
}
