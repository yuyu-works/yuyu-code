package node

import (
	"encoding/json"
	"math"
	"net"
	"net/http"
	"strconv"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/tokencheck"
	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

const rdLease = 150 * time.Second

type rdPolicy struct {
	V          int   `json:"v"`
	Enabled    bool  `json:"enabled"`
	Generation int64 `json:"generation"`
	Port       int   `json:"port"`
	LimitMbps  int64 `json:"limitMbps"`
	MaxStreams int   `json:"maxStreams"`
	ExpiresAt  int64 `json:"expiresAt"`
}

// The lease and confirmation are deliberately absent from the persistent state.
type rdListener struct {
	server  *http.Server
	expires time.Time
}

func (n *Node) rdOrigin(*http.Request) string {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.rd == nil {
		return ""
	}
	return "https://" + net.JoinHostPort(n.state.Address, strconv.Itoa(n.lastRD.Port))
}

func (a heartbeatAnswer) desktopPolicy(port int) (rdPolicy, bool) {
	var p rdPolicy
	if a.State != "online" || a.Operator != operatorSponsor || a.Yield || a.ServerTime <= 0 ||
		json.Unmarshal(a.RDPolicy, &p) != nil || p.V != 1 || !p.Enabled || p.Generation < 1 || p.Generation > 1<<53-1 ||
		p.Port < 1024 || p.Port > 65535 || p.Port == port || p.LimitMbps < 1 || p.LimitMbps >= a.LimitMbps || p.LimitMbps > math.MaxInt32 ||
		p.MaxStreams < 1 || p.MaxStreams > math.MaxInt32 || p.ExpiresAt <= a.ServerTime || p.ExpiresAt-a.ServerTime > rdLease.Milliseconds() {
		return rdPolicy{}, false
	}
	keys, err := tokencheck.ParsePublicKeys(a.TokenKeys)
	return p, err == nil && len(keys) > 0
}

func (n *Node) stopRDLocked() {
	if n.rd != nil {
		n.relay.SetRDPolicy(relay.RDPolicy{})
		n.rd.server.Close()
		n.rd = nil
	}
}

func (n *Node) applyRD(answer heartbeatAnswer, started time.Time, revocationsOK bool) {
	if len(n.opts.ProxyIPs) > 0 {
		return
	}
	p, ok := answer.desktopPolicy(n.opts.Port)
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.stopping || !ok || !revocationsOK || n.mode != serving || n.state.Region == "main" || n.state.Region == "" {
		n.stopRDLocked()
		return
	}
	// Subtract the whole round trip, including time spent applying revocations.
	expires := started.Add(time.Duration(p.ExpiresAt-answer.ServerTime) * time.Millisecond)
	if !time.Now().Before(expires) {
		n.stopRDLocked()
		return
	}
	// Keep the high-water mark even while the listener is down.
	if prev := n.lastRD; prev.Generation != 0 {
		prev.ExpiresAt = p.ExpiresAt
		if p.Generation < prev.Generation || (p.Generation == prev.Generation && prev != p) {
			n.stopRDLocked()
			return
		}
		if prev.Generation != p.Generation {
			n.stopRDLocked()
		}
	}
	if n.rd == nil {
		host, _, err := net.SplitHostPort(n.opts.Listen)
		if err != nil {
			return
		}
		listener, err := net.Listen("tcp", net.JoinHostPort(host, strconv.Itoa(p.Port)))
		if err != nil {
			n.opts.Logf("desktop listener unavailable")
			return
		}
		server := n.tlsServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			n.relay.ServeRDHTTP(w, r, p.Generation)
		}))
		n.rd = &rdListener{server: server}
		go func() {
			if err := server.ServeTLS(listener, "", ""); err != nil && err != http.ErrServerClosed {
				n.mu.Lock()
				if n.rd != nil && n.rd.server == server {
					n.stopRDLocked()
				}
				n.mu.Unlock()
				n.opts.Logf("desktop listener stopped")
			}
		}()
	}
	n.lastRD, n.rd.expires = p, expires
	n.relay.SetRDPolicy(relay.RDPolicy{
		Generation: p.Generation, MaxStreams: p.MaxStreams, BytesPerSecond: int64(float64(p.LimitMbps) * 1e6 / 8 / overhead), Expires: expires,
	})
}
