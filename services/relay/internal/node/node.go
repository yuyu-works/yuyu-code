// Package node runs a relay as a node of an account service. The node joins with a one-time code,
// proves its key when the service connects back, reports once a minute, and passes traffic within
// the bandwidth and the monthly limit the service tells it.
package node

import (
	"cmp"
	"context"
	"crypto/ed25519"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math/rand/v2"
	"net"
	"net/http"
	"net/netip"
	"path/filepath"
	"runtime"
	"strconv"
	"sync"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/certs"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/stunserver"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/tokencheck"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/udprelay"
	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

const (
	// overhead is what is counted for each byte of a message, with TLS, TCP and IP around it.
	overhead = 1.05
	// helloPath is where the account service checks that the node it heard from is the one that
	// listens here.
	helloPath = "/v1/node/hello"
	nonceSize = 32
	// queuedMessages is how many messages wait for one slow reader, 64 KiB each at most.
	queuedMessages = 4

	// quickRetries is how many heartbeats in a row without an answer are sent again early. Two fit
	// in a desktop lease even when each one times out, and a third when they fail at once. After
	// that the service is down rather than the line, and nodes must not press it together.
	quickRetries = 3

	operatorOfficial = "yuyu"
	operatorSponsor  = "sponsor"
)

// ErrStopped is returned by Run when starting again would change nothing: the code was refused,
// or the node was removed.
var ErrStopped = errors.New("the node has stopped for good")

// Timing holds how long a node waits; zero values take the defaults.
type Timing struct {
	// JoinRetry is between tries while the service cannot connect back, for JoinPatience.
	JoinRetry, JoinPatience time.Duration
	// Heartbeat replaces what the service asks for, and Jitter is the most added to it.
	Heartbeat, Jitter time.Duration
	// HeartbeatTimeout is how long one heartbeat may take, and HeartbeatRetry the wait after one that
	// got no answer, before Jitter.
	HeartbeatTimeout, HeartbeatRetry time.Duration
	// Distrust is the wait after the service refused the node's signature.
	Distrust time.Duration
	// Alone is how long a node takes new clients without hearing from the service.
	Alone time.Duration
	// Leave is how long clients have to move once the node was removed, or before it switches to
	// another version.
	Leave time.Duration
	// Tick is how often the meter is read, and Save how often it is kept on disk.
	Tick, Save time.Duration
	// UpdateRetry is the wait before a version that could not be had is tried again. It doubles with
	// each try.
	UpdateRetry time.Duration
}

func (t Timing) withDefaults() Timing {
	for _, d := range []struct {
		value    *time.Duration
		fallback time.Duration
	}{
		{&t.JoinRetry, 20 * time.Second},
		{&t.JoinPatience, 10 * time.Minute},
		{&t.Jitter, 5 * time.Second},
		{&t.HeartbeatTimeout, 10 * time.Second},
		{&t.HeartbeatRetry, 10 * time.Second},
		{&t.Distrust, time.Hour},
		{&t.Alone, 24 * time.Hour},
		{&t.Leave, time.Minute},
		{&t.Tick, time.Second},
		{&t.Save, 10 * time.Second},
		{&t.UpdateRetry, 5 * time.Minute},
	} {
		if *d.value <= 0 {
			*d.value = d.fallback
		}
	}
	return t
}

// Options configure a Node.
type Options struct {
	// Account is the account service's origin.
	Account    string
	Dir        string
	Listen     string
	STUNListen string
	RDUDP      bool
	ProxyIPs   []netip.Addr
	Port       int
	Version    string
	Logf       func(string, ...any)
	// Relay holds the limits its owner set; the node fills in the rest.
	Relay  relay.Options
	Timing Timing
	// Updates lets the node update itself.
	Updates Updates
	// MemoryLimit is told how much memory the node may use, whenever that changes; nil for nobody.
	MemoryLimit func(bytes int64)
	// Now is the computer's clock; nil for time.Now.
	Now func() time.Time
}

// Node is a relay that belongs to an account service.
type Node struct {
	opts     Options
	store    store
	key      ed25519.PrivateKey
	cert     tls.Certificate
	pin      string
	bootID   string
	started  time.Time
	client   *http.Client
	relay    *relay.Relay
	udp      *udprelay.Forwarder
	verifier *tokencheck.Verifier
	meter    *meter
	// updates is nil for a node that does not update itself.
	updates *updater

	// unanswered counts the heartbeats since the last one taken that got no answer. Only live uses it.
	unanswered int

	// saveMu keeps an older state from being written over a newer one.
	saveMu sync.Mutex

	mu    sync.Mutex
	state State
	// joining is set while a code waits to be used: the service may then call the node by an
	// address other than the one it had.
	joining bool
	// distrusted is set while the service refuses the node's heartbeats.
	distrusted bool
	// Sponsor approval comes from the latest heartbeat and is never saved.
	stunApproved bool
	throughput   throughput
	mode         mode
	rd           *rdListener
	lastRD       rdPolicy
	stopping     bool
	// leaving is set while clients move before a switch to another version.
	leaving bool
}

// mode is what the node does for clients.
type mode int

const (
	// closed refuses new clients and leaves those connected, who were told to move.
	closed mode = iota
	// serving takes clients.
	serving
	// moving takes clients and tells all of them to move.
	moving
	// cut refuses new clients and closed all the others.
	cut
)

// New prepares a node from its data directory, making its key and certificate on the first run.
func New(opts Options) (*Node, error) {
	if len(opts.ProxyIPs) > 0 && (opts.STUNListen != "" || opts.RDUDP) {
		return nil, errors.New("a proxied node only serves the ordinary TCP relay")
	}
	opts.Timing = opts.Timing.withDefaults()
	if opts.Now == nil {
		opts.Now = time.Now
	}
	if opts.Logf == nil {
		opts.Logf = func(string, ...any) {}
	}
	s, err := openStore(opts.Dir)
	if err != nil {
		return nil, err
	}
	key, err := s.identity()
	if err != nil {
		return nil, err
	}
	// Clients check the pin alone, and the node does not know its address yet, so the
	// certificate names none.
	cert, pin, err := certs.SelfSigned(filepath.Join(opts.Dir, "tls"), net.IPv4zero)
	if err != nil {
		return nil, fmt.Errorf("self-signed certificate: %w", err)
	}
	updates := newUpdater(opts)
	state, err := s.load()
	if err != nil {
		var ok bool
		if state, ok = updates.before(); !ok {
			return nil, err
		}
		opts.Logf("going on from the state before the last switch, since the one after it cannot be read: %v", err)
	}
	n := &Node{
		opts: opts, store: s, key: key, cert: cert, pin: pin,
		bootID: relay.NewToken()[:22], started: time.Now(), client: newClient(),
		state: state, meter: newMeter(state.Usage), updates: updates,
	}
	n.throughput.at = n.started
	n.verifier = tokencheck.NewNodeVerifier(n.now)
	core := opts.Relay
	core.Admission = tokencheck.Admission{Verifier: n.verifier}
	core.Origin = func(*http.Request) string { return "https://" + n.address() }
	core.RDAdmission = tokencheck.RDAdmission{Verifier: n.verifier}
	core.RDOrigin = n.rdOrigin
	if opts.RDUDP {
		n.udp = new(udprelay.Forwarder)
		core.RDUDP = n.udp
	}
	core.Address = remoteAddress
	core.Features = func() []string { return []string{relay.FeatureRelayTokens, relay.FeatureDrain} }
	core.Version = opts.Version
	core.QueuedMessages = queuedMessages
	core.MaxConnections = cmp.Or(core.MaxConnections, defaultConnections)
	if n.relay, err = relay.New(core); err != nil {
		return nil, err
	}
	n.applyRole()
	n.applyLimits(nil)
	return n, nil
}

func remoteAddress(req *http.Request) string {
	if at, err := netip.ParseAddrPort(req.RemoteAddr); err == nil {
		return at.Addr().Unmap().String()
	}
	return req.RemoteAddr
}

// now is the account service's time, as well as the node knows it.
func (n *Node) now() time.Time {
	n.mu.Lock()
	defer n.mu.Unlock()
	return n.nowLocked()
}

func (n *Node) nowLocked() time.Time {
	return n.opts.Now().Add(time.Duration(n.state.ClockOffset) * time.Millisecond)
}

// address is what clients reach the node by, with its port.
func (n *Node) address() string {
	n.mu.Lock()
	defer n.mu.Unlock()
	return net.JoinHostPort(n.state.Address, strconv.Itoa(n.opts.Port))
}

func (n *Node) applyRole() {
	n.mu.Lock()
	defer n.mu.Unlock()
	keys, err := tokencheck.ParsePublicKeys(n.state.TokenKeys)
	if err != nil {
		return
	}
	n.verifier.SetRole(tokencheck.NodeRole{
		Region: n.state.Region, Official: n.state.Operator == operatorOfficial, Keys: keys,
	})
	n.relay.SetRate(int64(float64(n.state.LimitMbps) * 1e6 / 8 / overhead))
}

// ServeHTTP answers the account service at any time, and clients while the node takes them.
func (n *Node) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	if req.URL.Path == helloPath {
		n.hello(w, req)
		return
	}
	n.mu.Lock()
	takes := n.mode == serving || n.mode == moving
	n.mu.Unlock()
	if !takes {
		w.Header().Set("Retry-After", "60")
		http.Error(w, http.StatusText(http.StatusServiceUnavailable), http.StatusServiceUnavailable)
		return
	}
	if !n.relay.Handles(req.URL.Path) {
		http.NotFound(w, req)
		return
	}
	n.relay.ServeHTTP(w, req)
}

// hello signs the service's nonce with the address it called. Before the node joined, only the
// service knows that address, so it is taken from the request; afterwards it must be the node's.
func (n *Node) hello(w http.ResponseWriter, req *http.Request) {
	nonce := req.URL.Query().Get("nonce")
	raw, ok := relay.Decode(nonce)
	called, err := netip.ParseAddrPort(req.Host)
	n.mu.Lock()
	joined := n.state.Node != "" && !n.joining
	n.mu.Unlock()
	if req.Method != http.MethodGet || !ok || len(raw) != nonceSize || relay.Encode(raw) != nonce || err != nil ||
		!called.Addr().Is4() || int(called.Port()) != n.opts.Port || (joined && called.String() != n.address()) {
		http.Error(w, http.StatusText(http.StatusBadRequest), http.StatusBadRequest)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(map[string]string{
		"publicKey": relay.Encode(n.key.Public().(ed25519.PublicKey)),
		"signature": signHello(n.key, nonce, called.String(), n.pin),
	})
}

func (n *Node) tlsServer(handler http.Handler) *http.Server {
	var protocols http.Protocols
	protocols.SetHTTP1(true)
	return &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       60 * time.Second,
		// Its errors name client addresses, which a node does not keep.
		ErrorLog:  log.New(io.Discard, "", 0),
		Protocols: &protocols,
		TLSConfig: &tls.Config{
			Certificates: []tls.Certificate{n.cert},
			MinVersion:   tls.VersionTLS12,
			NextProtos:   []string{"http/1.1"},
		},
	}
}

// Run listens, joins when a code waits, and reports until ctx is done.
func (n *Node) Run(ctx context.Context) error {
	code, err := n.store.code()
	if err != nil {
		return err
	}
	if code == "" {
		switch {
		case n.state.Removed:
			n.status("state=removed")
			n.opts.Logf("this node was taken offline; get a new install command to join again")
			return ErrStopped
		case n.state.Node == "":
			n.status("state=failed", "error=no_code")
			n.opts.Logf("this node has not joined and has no code; get an install command first")
			return ErrStopped
		}
	}
	n.joining = code != ""
	if !n.joining {
		// What the last run knew still holds, until the first heartbeat says otherwise.
		n.refresh()
	}

	listener, err := n.listen()
	if err != nil {
		n.status("state=failed", "error=port_in_use")
		return err
	}
	server := n.tlsServer(n)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	results := make(chan error, 2)
	go func() { results <- server.ServeTLS(listener, "", "") }()
	go func() { results <- n.live(ctx, code) }()
	n.updates.sweep()
	watched := make(chan struct{})
	go func() { n.watch(ctx); close(watched) }()
	n.opts.Logf("yuyu-relay %s node listening on %s, pin %s", n.opts.Version, n.opts.Listen, n.pin)

	err = <-results
	cancel()
	n.updates.close()
	<-watched
	stop, done := context.WithTimeout(context.Background(), 5*time.Second)
	defer done()
	n.mu.Lock()
	n.stopping = true
	n.stopRDLocked()
	n.mu.Unlock()
	n.relay.Shutdown(stop)
	server.Shutdown(stop)
	n.refresh()
	if saveErr := n.save(); err == nil {
		err = saveErr
	}
	return err
}

// live is the node's talk with the account service; nil when ctx is done.
func (n *Node) live(ctx context.Context, code string) error {
	var stun *stunserver.Server
	defer func() { stun.Close() }()
	if code != "" {
		if err := n.join(ctx, code); err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
	}
	for {
		wait, removed := n.beat(ctx, stun)
		if removed {
			// Only existing relay connections get time to move.
			stun.Close()
			stun = nil
			return n.leave(ctx)
		}
		if n.updates.due() && n.relay.EndIdleRD() {
			stun.Close()
			stun = nil
			if n.handOver(ctx) {
				return nil
			}
		}
		if n.opts.STUNListen != "" {
			n.mu.Lock()
			allowed := !n.distrusted && (n.state.Operator == operatorOfficial || n.stunApproved)
			n.mu.Unlock()
			if !allowed && stun != nil {
				stun.Close()
				stun = nil
			} else if allowed && stun == nil {
				var err error
				stun, err = stunserver.StartWithUDP(n.opts.STUNListen, n.opts.Logf, n.udp)
				if err != nil {
					return fmt.Errorf("KETTU_RELAY_STUN_LISTEN: %w", err)
				}
			}
		}
		if !sleep(ctx, wait) {
			return nil
		}
	}
}

// watch reads the meter, so a node at its limit stops by itself.
func (n *Node) watch(ctx context.Context) {
	ticker := time.NewTicker(n.opts.Timing.Tick)
	defer ticker.Stop()
	saved := time.Now()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		n.refresh()
		if time.Since(saved) >= n.opts.Timing.Save {
			saved = time.Now()
			if err := n.save(); err != nil {
				n.opts.Logf("could not keep the traffic count: %v", err)
			}
		}
	}
}

// refresh counts what passed and settles what the node does for clients.
func (n *Node) refresh() {
	st := n.relay.Stats()
	sampledAt := time.Now()
	n.meter.count(st.BytesOut, st.BytesIn)
	n.mu.Lock()
	defer n.mu.Unlock()
	n.throughput.sample(sampledAt, st.WrittenBytes, n.opts.Timing.Tick)
	now := n.nowLocked()
	left := n.meter.level(now)
	next := serving
	switch {
	case n.state.Node == "":
		next = closed
	case left == full:
		next = cut
	case n.state.Removed, n.leaving, n.distrusted, now.Sub(time.UnixMilli(n.state.LastContact)) >= n.opts.Timing.Alone:
		next = closed
	case left == yielding:
		next = moving
	}
	if n.rd != nil && (next != serving || !n.rd.expires.After(time.Now()) || now.UnixMilli() >= n.lastRD.ExpiresAt) {
		n.stopRDLocked()
	}
	if next == n.mode {
		if next == cut {
			// One may have been on its way in when the rest were closed.
			n.relay.CloseAll()
		}
		return
	}
	n.mode = next
	switch next {
	case serving:
		n.relay.Undrain()
		n.opts.Logf("taking clients")
	case moving:
		n.relay.Drain()
		n.opts.Logf("close to the month's traffic limit; asking clients to move")
	case closed:
		n.relay.Drain()
		n.opts.Logf("taking no new clients")
	case cut:
		n.relay.CloseAll()
		n.opts.Logf("the month's traffic is used up; closed every connection")
	}
}

func (n *Node) save() error {
	n.saveMu.Lock()
	defer n.saveMu.Unlock()
	n.mu.Lock()
	n.state.Usage = n.meter.keep()
	state := n.state
	n.mu.Unlock()
	return n.store.save(state)
}

func (n *Node) status(lines ...string) {
	if err := n.store.status(lines...); err != nil {
		n.opts.Logf("could not write the status: %v", err)
	}
}

// join uses the code, waiting out what may pass; a refusal that stays returns ErrStopped, or nil
// when the node had joined before and goes on as it was.
func (n *Node) join(ctx context.Context, code string) error {
	t := n.opts.Timing
	n.status("state=joining")
	if !codePattern.MatchString(code) {
		return n.giveUp("invalid_code", "")
	}
	body, err := json.Marshal(joinRequest{
		Code: code, PublicKey: relay.Encode(n.key.Public().(ed25519.PublicKey)), Pin: n.pin, Port: n.opts.Port,
		Version: n.opts.Version, OS: runtime.GOOS, Arch: runtime.GOARCH, Distro: distro("/etc/os-release"), BootID: n.bootID,
	})
	if err != nil {
		return err
	}
	var unreachable time.Time
	for {
		var answer joinAnswer
		err := n.post(ctx, joinPath, body, nil, &answer)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		var refused *refusal
		wait := t.JoinRetry
		switch {
		case err == nil:
			if !n.joined(answer) {
				return n.giveUp("unexpected_answer", "")
			}
			// The code is used up, so what it gave is on disk before anything else.
			if err := n.save(); err != nil {
				return err
			}
			if err := n.store.dropCode(); err != nil {
				return err
			}
			n.applyRole()
			n.refresh()
			n.status("state=online", "address="+answer.Address, "port="+strconv.Itoa(n.opts.Port))
			n.opts.Logf("joined as %s, reached at %s", answer.Region, n.address())
			return nil
		case !errors.As(err, &refused):
			n.opts.Logf("could not reach the account service, trying again: %v", err)
			n.status("state=waiting")
		case refused.Status == http.StatusFailedDependency:
			if unreachable.IsZero() {
				unreachable = time.Now()
			}
			reason := refused.Code
			if reason != "pin_mismatch" {
				reason = "unreachable"
			}
			address := ""
			if at, err := netip.ParseAddr(refused.Address); err == nil {
				address = at.String()
			}
			if time.Since(unreachable) >= t.JoinPatience {
				return n.giveUp(reason, address)
			}
			n.status("state=retrying", "error="+reason, "address="+address, "port="+strconv.Itoa(n.opts.Port))
			n.opts.Logf("the account service could not reach this node (%s), trying again", reason)
		case refused.Status == http.StatusTooManyRequests || refused.Status >= 500:
			wait = max(wait, refused.RetryAfter)
			n.status("state=waiting")
			n.opts.Logf("%v, trying again", refused)
		default:
			reason := refused.Code
			if reason == "" {
				reason = "unexpected_answer"
			}
			return n.giveUp(reason, "")
		}
		if !sleep(ctx, wait) {
			return ctx.Err()
		}
	}
}

// joined takes a join's answer; false when it is not one a node can work with.
func (n *Node) joined(answer joinAnswer) bool {
	keys, err := tokencheck.ParsePublicKeys(answer.TokenKeys)
	address, addressErr := netip.ParseAddr(answer.Address)
	role := tokencheck.NodeRole{Region: answer.Region, Keys: keys}
	if err != nil || addressErr != nil || !address.Is4() || answer.Node == "" || !role.Good() ||
		(answer.Operator != operatorOfficial && answer.Operator != operatorSponsor) {
		return false
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	kept := n.state
	n.state = State{
		Node: answer.Node, Region: answer.Region, Operator: answer.Operator, Address: address.String(),
		TokenKeys: answer.TokenKeys, LimitMbps: answer.LimitMbps, Heartbeat: answer.Heartbeat,
		ClockOffset: answer.ServerTime - n.opts.Now().UnixMilli(), LastContact: answer.ServerTime,
	}
	if kept.Node != answer.Node {
		// What was counted belongs to another node.
		n.meter.forget()
	}
	n.joining, n.distrusted = false, false
	return true
}

// giveUp ends a join that cannot work and tells the install script why.
func (n *Node) giveUp(reason, address string) error {
	if err := n.store.dropCode(); err != nil {
		n.opts.Logf("could not delete the code: %v", err)
	}
	n.status("state=failed", "error="+reason, "address="+address, "port="+strconv.Itoa(n.opts.Port))
	n.opts.Logf("could not join: %s", reason)
	n.mu.Lock()
	n.joining = false
	goesOn := n.state.Node != "" && !n.state.Removed
	n.mu.Unlock()
	if goesOn {
		n.opts.Logf("going on as the node this was before")
		n.refresh()
		return nil
	}
	return ErrStopped
}

// beat reports when to try again or whether the node was removed.
func (n *Node) beat(ctx context.Context, stun *stunserver.Server) (wait time.Duration, removed bool) {
	t := n.opts.Timing
	every := t.Heartbeat
	if every <= 0 {
		n.mu.Lock()
		asked := n.state.Heartbeat
		n.mu.Unlock()
		if asked <= 0 {
			asked = 60
		}
		every = time.Duration(min(max(asked, 10), 600)) * time.Second
	}
	every += rand.N(t.Jitter)

	err := n.report(ctx, stun)
	var refused *refusal
	if errors.As(err, &refused) && refused.Code == "clock_skew" && refused.ServerTime > 0 {
		n.mu.Lock()
		n.state.ClockOffset = refused.ServerTime - n.opts.Now().UnixMilli()
		n.mu.Unlock()
		n.opts.Logf("this computer's clock is off; going by the account service's time")
		refused = nil
		err = n.report(ctx, stun)
		errors.As(err, &refused)
	}
	if err != nil {
		n.mu.Lock()
		n.stunApproved = false
		n.mu.Unlock()
	}
	switch {
	case ctx.Err() != nil:
		return 0, false
	case err == nil:
		n.unanswered = 0
	case refused == nil:
		n.opts.Logf("heartbeat not sent: %v", err)
		var silent *noAnswer
		if errors.As(err, &silent) && n.unanswered < quickRetries {
			n.unanswered++
			every = min(every, t.HeartbeatRetry+rand.N(t.Jitter))
		}
	case refused.Status == http.StatusGone:
		return 0, true
	case refused.Status == http.StatusUnauthorized && refused.Code != "clock_skew":
		n.distrust("the account service no longer knows this node's key")
		every = t.Distrust
	case refused.Status == http.StatusConflict:
		// It comes back by itself if the address does.
		n.distrust("this computer's public IP address changed; take the node offline and submit it again")
		n.status("state=failed", "error=address_changed")
	default:
		every = max(every, refused.RetryAfter)
		n.opts.Logf("heartbeat not taken: %v", refused)
	}
	n.refresh()
	if err := n.save(); err != nil {
		n.opts.Logf("could not keep the node's state: %v", err)
	}
	return every, false
}

func (n *Node) distrust(why string) {
	n.mu.Lock()
	first := !n.distrusted
	n.distrusted = true
	n.mu.Unlock()
	if first {
		n.opts.Logf("%s", why)
	}
}

// report sends one heartbeat and takes its answer.
func (n *Node) report(ctx context.Context, stun *stunserver.Server) error {
	rd := n.relay.RDStats()
	udp, port := stun.Load()
	st := n.relay.Stats()
	out, in := n.meter.count(st.BytesOut, st.BytesIn)
	n.mu.Lock()
	peak := n.throughput.report()
	// Each time is above the last, also when the clock went back a little.
	at := max(n.nowLocked().UnixMilli(), n.state.LastTime+1)
	n.state.LastTime = at
	id := n.state.Node
	n.mu.Unlock()
	nonce := relay.NewToken()
	rdVersion := 1
	if len(n.opts.ProxyIPs) > 0 {
		rdVersion = 0
	}
	body, err := json.Marshal(heartbeatRequest{
		RevocationNonce: nonce,
		RDCores:         runtime.NumCPU(), RDMemoryBytes: memoryBytes("/proc/meminfo"),
		RDVersion: rdVersion, RDGeneration: rd.Generation, RDBytesOut: rd.BytesOut, RDStreams: rd.Streams,
		RDRejectedBandwidth: rd.RejectedBandwidth, RDRejectedStreams: rd.RejectedStreams,
		BootID: n.bootID, Version: n.opts.Version, BytesOut: out, BytesIn: in,
		Computers: st.Hosts, Devices: st.Devices, Uptime: int64(time.Since(n.started).Seconds()),
		TCPConnections: st.Sockets, UDPConnections: udp, UDPPort: port, MeasuredMbps: peak,
		Updater: n.updates.report(),
	})
	if err != nil {
		return err
	}
	started := time.Now()
	ctx, cancel := context.WithTimeout(ctx, n.opts.Timing.HeartbeatTimeout)
	defer cancel()
	var answer heartbeatAnswer
	err = n.post(ctx, heartbeatPath, body, http.Header{
		"X-Node": {id}, "X-Node-Time": {strconv.FormatInt(at, 10)}, "X-Node-Signature": {signHeartbeat(n.key, at, body)},
	}, &answer)
	var refused *refusal
	if errors.As(err, &refused) && refused.Code == "clock_skew" {
		n.mu.Lock()
		// Earlier tries may have been far ahead of the right time, so go by the clock alone.
		n.state.LastTime = 0
		n.mu.Unlock()
	}
	if err != nil {
		return err
	}
	if answer.ServerTime <= 0 || answer.Used < 0 || (answer.Limit != nil && *answer.Limit < 0) {
		return errors.New("the account service's answer is malformed")
	}
	n.meter.answer(out, in, answer.Used, answer.Limit, answer.ResetsAt, answer.Yield)
	n.mu.Lock()
	n.throughput.pending = 0
	back := n.distrusted
	n.distrusted = false
	n.state.ClockOffset = answer.ServerTime - n.opts.Now().UnixMilli()
	n.state.LastContact = answer.ServerTime
	n.state.LimitMbps = answer.LimitMbps
	n.stunApproved = answer.Operator == operatorSponsor && answer.State == "online" && answer.STUNAllowed
	if answer.Operator == operatorOfficial || answer.Operator == operatorSponsor {
		n.state.Operator = answer.Operator
	}
	if keys, err := tokencheck.ParsePublicKeys(answer.TokenKeys); err == nil && len(keys) > 0 {
		n.state.TokenKeys = answer.TokenKeys
	}
	address := n.state.Address
	n.mu.Unlock()
	// Use the token keys from this authenticated heartbeat even on the first
	// snapshot after a key rotation.
	n.applyRole()
	revocationsOK := answer.Revocations != nil && n.verifier.ApplyRevocations(n.relay, nonce, *answer.Revocations)
	if answer.Revocations != nil && !revocationsOK {
		n.opts.Logf("ignored invalid revocation snapshot")
	}
	n.refresh()
	n.applyRD(answer, started, revocationsOK)
	n.applyLimits(answer.Tuning)
	n.updates.take(answer.Update)
	if back {
		n.status("state=online", "address="+address, "port="+strconv.Itoa(n.opts.Port))
	}
	return nil
}

// leave gives clients time to move after the service said the node is no longer one.
func (n *Node) leave(ctx context.Context) error {
	n.mu.Lock()
	n.state.Removed = true
	n.mu.Unlock()
	n.opts.Logf("this node was taken offline; stopping once clients had time to move")
	n.refresh()
	if err := n.save(); err != nil {
		n.opts.Logf("could not keep the node's state: %v", err)
	}
	n.status("state=removed")
	if !sleep(ctx, n.opts.Timing.Leave) {
		return nil
	}
	n.relay.CloseAll()
	return ErrStopped
}

// handOver gives clients time to move and puts the version that is ready in place of this one. It
// reports whether the program is to end now, for the launcher to start that one; when it cannot be
// put there, the node goes on as it was.
func (n *Node) handOver(ctx context.Context) bool {
	n.opts.Logf("switching to another version once clients had time to move")
	n.mu.Lock()
	n.leaving = true
	n.mu.Unlock()
	n.refresh()
	for until := time.Now().Add(n.opts.Timing.Leave); n.relay.Sockets() > 0 && time.Now().Before(until); {
		if !sleep(ctx, n.opts.Timing.Tick) {
			return false
		}
	}
	err := n.updates.commit(n.save)
	if err == nil {
		// Whoever stayed so long holds nothing up any more.
		n.relay.CloseAll()
		return true
	}
	n.opts.Logf("staying with this version: %v", err)
	n.mu.Lock()
	n.leaving = false
	n.mu.Unlock()
	n.refresh()
	return false
}

func sleep(ctx context.Context, d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}
