package relay

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

// ErrUnauthorized is what an Admission returns for a host credential it does not take; the host
// is closed with 4401.
var ErrUnauthorized = errors.New("relay: credential not accepted")

// ErrForbidden is what an Admission returns for a device it does not let reach the host; the
// device is closed with 4403.
var ErrForbidden = errors.New("relay: device not allowed")

// Grant is what an Admission gave a signed-in host. The relay keeps it with the host and with
// each device that reached the host through it.
type Grant interface {
	// Deadline is when the grant lapses and the host is closed with 4401; zero for never.
	Deadline() time.Time
}

// Admission decides who may use the relay. Any other error than ErrUnauthorized and ErrForbidden
// closes the socket with 1011, so the client tries again.
type Admission interface {
	// Host checks the credential a host signs in with, the sign-in's token, after its signature
	// proved it holds the id's key.
	Host(ctx context.Context, id, credential string) (Grant, error)
	// Renew checks the credential of a signed-in host's token message against its grant.
	Renew(ctx context.Context, id string, current Grant, credential string) (Grant, error)
	// Device checks a device's connect against the grant of the host it asks for.
	Device(ctx context.Context, id string, connect DeviceMessage, host Grant) error
}

// DeviceGrants is an Admission that gives each device a grant of its own, such as one for the
// credential in its connect. When the Admission is one, the relay calls DeviceGrant in place of
// Device, and Revoke matches a device by its own grant as well as by its host's. A device grant's
// Deadline is not used.
type DeviceGrants interface {
	DeviceGrant(ctx context.Context, id string, connect DeviceMessage, host Grant) (Grant, error)
}

// Options configure a Relay. Zero numbers take the defaults below.
type Options struct {
	Admission Admission
	// RDAdmission and RDOrigin apply only to ServeRDHTTP. The dedicated listener
	// requires a separate verifier that returns an RDGrant for each endpoint.
	RDAdmission Admission
	RDOrigin    func(*http.Request) string
	RDUDP       RDUDP
	// Origin is the relay origin hosts sign, for a request; it must be the origin clients use.
	Origin func(*http.Request) string
	// Address is the client address a request counts against for the limits.
	Address func(*http.Request) string
	// Features are what GET /v1 lists; the relay itself serves FeatureDrain.
	Features func() []string
	// Version is the program's version, which GET /v1 names.
	Version string
	// ConnectionsPerMinute caps new sockets per address.
	ConnectionsPerMinute int
	// DevicesPerMinute caps new device sockets per host id from one address, so one source
	// cannot spend another's turn at a host.
	DevicesPerMinute int
	// MaxConnections caps the sockets the relay holds at once, closing ones included; past it,
	// requests are refused with 503 before the upgrade.
	MaxConnections int
	// MaxConnectionsPerAddress caps the sockets one address holds at once; past it, requests are
	// refused with 429 before the upgrade.
	MaxConnectionsPerAddress int
	// MaxDevicesPerHost caps the waiting and joined device sockets one host id may have at once;
	// past it, a device's connect is closed with 4429.
	MaxDevicesPerHost int
	// MaxPendingDevices caps a host id's device sockets that have not joined. When it is full, a
	// new device takes the place of the oldest one that has not even sent its connect.
	MaxPendingDevices int
	// JoinTimeout is how long a joined pair has for the host's side to send its first binary
	// message, which shows the host took the device; a pair that stays silent is closed with
	// 4408, freeing its slot.
	JoinTimeout time.Duration
	// QueuedMessages caps the binary messages held for one socket that reads slowly, which bounds
	// the relay's memory; 0 for as many as its queue takes.
	QueuedMessages int
}

// Defaults of the Options.
const (
	DefaultConnectionsPerMinute     = 120
	DefaultDevicesPerMinute         = 60
	DefaultMaxConnections           = 4096
	DefaultMaxConnectionsPerAddress = 64
	DefaultMaxDevicesPerHost        = MaxDevices
	DefaultMaxPendingDevices        = 32
	DefaultJoinTimeout              = 10 * time.Second
)

const (
	keepaliveInterval = 30 * time.Second
	writeTimeout      = 15 * time.Second
	admissionTimeout  = 10 * time.Second
	// closeTimeout bounds the close handshake, so a peer that never answers frees its slot.
	closeTimeout  = 2 * time.Second
	httpTimeout   = 10 * time.Second
	queueLength   = 64
	maxRevocation = 64
)

type kind int

const (
	kindHost kind = iota
	kindDevice
	kindAccept
)

type state int

const (
	challenged state = iota
	verifying
	ready
	opened
	waiting
	joined
)

type frame struct {
	typ    websocket.MessageType
	data   []byte
	queued time.Time
}

type socket struct {
	rd            *Relay
	conn          *websocket.Conn
	kind          kind
	room          *room
	out           chan frame
	slots         chan struct{}
	dead          chan struct{}
	written       chan struct{}
	once          sync.Once
	code          int
	bytes         *atomic.Uint64
	bytesOut      *atomic.Uint64
	writtenBytes  *atomic.Uint64
	writeTimeouts *atomic.Uint64
	queueDrops    *atomic.Uint64
	writeTimeout  time.Duration
	keepalives    time.Duration
	// silentSince is when the relay began to wait for the next message, nil while it has one.
	silentSince atomic.Pointer[time.Time]

	// Guarded by Relay.mu.
	state      state
	ended      bool
	gen        int
	timer      *time.Timer
	opened     time.Time
	nonce      string
	origin     string
	grant      Grant
	own        Grant
	profile    *Profile
	since      uint64
	features   []string
	token      string
	via        *socket
	pair       *socket
	live       bool
	rdIdentity rdIdentity
	udp        *udpRegistration

	// Guarded by Relay.rate.
	share share
}

type roomKey struct {
	id string
	rd bool
}

// A host can register for each purpose independently.
type room struct {
	roomKey
	host    *socket
	hosts   map[*socket]struct{}
	devices map[*socket]struct{}
	waiting map[string]*socket
	accepts int

	// Guarded by Relay.rate.
	share share
}

func (rm *room) sockets() int {
	return len(rm.hosts) + len(rm.devices) + rm.accepts
}

type revocation struct {
	seq   uint64
	match func(Grant) bool
}

// Relay serves protocol 1. Its zero value is not usable; make one with New.
type Relay struct {
	opts    Options
	limiter *limiter

	mu            sync.Mutex
	rooms         map[roomKey]*room
	rd            rdState
	draining      bool
	stopped       bool
	conns         int
	perAddress    map[string]int
	revoked       uint64
	revocations   []revocation
	active        sync.WaitGroup
	writeTimeout  time.Duration
	rate          fairRate
	acceptTimeout time.Duration
	bytes         atomic.Uint64
	bytesOut      atomic.Uint64
	writtenBytes  atomic.Uint64
	writeTimeouts atomic.Uint64
	queueDrops    atomic.Uint64

	// Guarded by mu.
	limits Limits
	// line is the rate for messages that pass in the order they come, while inOrder is set.
	line    rate
	inOrder atomic.Bool
}

// New makes a relay from its options; Admission, Origin and Address are required.
func New(opts Options) (*Relay, error) {
	if opts.Admission == nil || opts.Origin == nil || opts.Address == nil {
		return nil, errors.New("relay: Admission, Origin and Address are required")
	}
	if opts.Features == nil {
		opts.Features = func() []string { return []string{FeatureDrain} }
	}
	positive := func(v *int, fallback int) {
		if *v <= 0 {
			*v = fallback
		}
	}
	positive(&opts.ConnectionsPerMinute, DefaultConnectionsPerMinute)
	positive(&opts.DevicesPerMinute, DefaultDevicesPerMinute)
	positive(&opts.MaxConnections, DefaultMaxConnections)
	positive(&opts.MaxConnectionsPerAddress, DefaultMaxConnectionsPerAddress)
	positive(&opts.MaxDevicesPerHost, DefaultMaxDevicesPerHost)
	positive(&opts.MaxPendingDevices, DefaultMaxPendingDevices)
	if opts.JoinTimeout <= 0 {
		opts.JoinTimeout = DefaultJoinTimeout
	}
	r := &Relay{opts: opts, limiter: newLimiter(), rooms: map[roomKey]*room{}, perAddress: map[string]int{}}
	r.SetLimits(Limits{})
	return r, nil
}

// Handles reports whether a path is the relay's, so a program can serve other paths beside it.
func (r *Relay) Handles(path string) bool {
	return path == "/v1" || strings.HasPrefix(path, "/v1/")
}

// ServeHTTP answers GET /v1, /v1/ping and the socket paths; everything else under /v1 is 404.
func (r *Relay) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	switch req.URL.Path {
	case "/v1":
		var features []string
		for _, f := range r.opts.Features() {
			if f != FeatureRDRelay && f != FeatureRDUDP {
				features = append(features, f)
			}
		}
		r.serveInfo(w, req, features)
		return
	case "/v1/ping":
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.WriteHeader(http.StatusNoContent)
		return
	}
	path, ok := ParseSocketPath(req.URL.Path)
	if !ok {
		http.NotFound(w, req)
		return
	}
	r.upgrade(w, req, path, 0)
}

func (r *Relay) upgrade(w http.ResponseWriter, req *http.Request, path SocketPath, rdGeneration int64) {
	if req.Method != http.MethodGet || !strings.EqualFold(req.Header.Get("Upgrade"), "websocket") {
		w.WriteHeader(http.StatusUpgradeRequired)
		return
	}
	address := r.opts.Address(req)
	status, busy := r.acquire(address)
	if status != 0 {
		w.Header().Set("Retry-After", "5")
		http.Error(w, http.StatusText(status), status)
		return
	}
	defer r.release(address)

	refusal := 0
	switch {
	case !r.limiter.take(address, r.opts.ConnectionsPerMinute):
		refusal = CloseTooMany
	case path.Kind == "connect" && !r.limiter.take("device:"+path.ID+"\x00"+address, r.opts.DevicesPerMinute):
		refusal = CloseTooMany
	case path.Kind == "accept" && !IsToken(path.Token):
		refusal = CloseOffline
	}
	if refusal == CloseTooMany && busy {
		// Under load a refusal costs no upgrade or close handshake.
		w.Header().Set("Retry-After", "5")
		http.Error(w, http.StatusText(http.StatusTooManyRequests), http.StatusTooManyRequests)
		return
	}
	conn, err := websocket.Accept(w, req, &websocket.AcceptOptions{
		// The ordinary relay also serves clients from other origins. The
		// dedicated listener has no such browser clients.
		InsecureSkipVerify: rdGeneration == 0,
		CompressionMode:    websocket.CompressionDisabled,
	})
	if err != nil {
		return
	}
	if refusal != 0 {
		// Accepted only to be closed with the code, the one refusal a browser can read.
		closeBounded(conn, refusal)
		return
	}
	origin := r.opts.Origin
	if rdGeneration != 0 {
		origin = r.opts.RDOrigin
	}
	r.serveSocket(conn, path, origin(req), rdGeneration)
}

// acquire counts a socket against the relay's and the address's caps before its upgrade; it
// returns the status to refuse with, and whether the relay is busy enough that refusals should
// skip the upgrade.
func (r *Relay) acquire(address string) (status int, busy bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	switch {
	case r.stopped:
		return http.StatusServiceUnavailable, true
	case r.conns >= r.limits.MaxConnections:
		return http.StatusServiceUnavailable, true
	case r.perAddress[address] >= r.limits.MaxConnectionsPerAddress:
		return http.StatusTooManyRequests, true
	}
	r.conns++
	r.perAddress[address]++
	return 0, r.conns*4 >= r.limits.MaxConnections*3
}

func (r *Relay) release(address string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.conns--
	if r.perAddress[address]--; r.perAddress[address] <= 0 {
		delete(r.perAddress, address)
	}
}

// closeBounded sends a close and drops the connection if the peer has not answered in time.
func closeBounded(conn *websocket.Conn, code int) {
	timer := time.AfterFunc(closeTimeout, func() { conn.CloseNow() })
	defer timer.Stop()
	conn.Close(websocket.StatusCode(code), "")
}

func (r *Relay) serveInfo(w http.ResponseWriter, req *http.Request, features []string) {
	http.NewResponseController(w).SetWriteDeadline(time.Now().Add(httpTimeout))
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Cache-Control", "no-cache")
	if req.Method != http.MethodGet && req.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if features == nil {
		features = []string{}
	}
	body, _ := json.Marshal(Info{
		Relay:    "yuyu", // yuyu: Kettu's own relay program says "kettu"; clients take both
		Protocol: Protocol,
		Regions:  []json.RawMessage{},
		Features: features,
		Version:  r.opts.Version,
		Source:   sourceURL(r.opts.Version),
	})
	w.Header().Set("Content-Type", "application/json")
	if req.Method == http.MethodHead {
		return
	}
	w.Write(body)
}

func (r *Relay) serveSocket(conn *websocket.Conn, path SocketPath, origin string, rdGeneration int64) {
	conn.SetReadLimit(MaxMessage)
	r.mu.Lock()
	limits, timeout := r.limits, r.writeTimeout
	r.mu.Unlock()
	if limits.WriteTimeout > 0 {
		timeout = limits.WriteTimeout
	}
	s := &socket{
		conn:          conn,
		out:           make(chan frame, queueLength),
		dead:          make(chan struct{}),
		written:       make(chan struct{}),
		bytes:         &r.bytes,
		bytesOut:      &r.bytesOut,
		writtenBytes:  &r.writtenBytes,
		writeTimeouts: &r.writeTimeouts,
		queueDrops:    &r.queueDrops,
		writeTimeout:  timeout,
		keepalives:    limits.Keepalive,
	}
	if n := limits.QueuedMessages; n > 0 && n < queueLength {
		s.slots = make(chan struct{}, n)
	}

	r.mu.Lock()
	if r.stopped || (rdGeneration != 0 && !r.rd.active(rdGeneration)) {
		r.mu.Unlock()
		closeBounded(conn, CloseGoingAway)
		return
	}
	if rdGeneration != 0 {
		s.rd = r
	}
	r.active.Add(1)
	defer r.active.Done()
	key := roomKey{id: path.ID, rd: rdGeneration != 0}
	rm := r.rooms[key]
	if rm == nil {
		rm = &room{roomKey: key, hosts: map[*socket]struct{}{}, devices: map[*socket]struct{}{}, waiting: map[string]*socket{}}
		r.rooms[key] = rm
	}
	s.room = rm
	refusal := 0
	switch path.Kind {
	case "host":
		s.kind, s.state, s.origin, s.nonce = kindHost, challenged, origin, NewToken()
		rm.hosts[s] = struct{}{}
		r.deadline(s, SignInTimeout, CloseTimeout)
		s.trySend(websocket.MessageText, challengeMessage(s.nonce))
	case "connect":
		if !r.makeRoom(rm) {
			refusal = CloseTooMany
			break
		}
		s.kind, s.state, s.opened = kindDevice, opened, time.Now()
		rm.devices[s] = struct{}{}
		r.deadline(s, ConnectTimeout, CloseTimeout)
	case "accept":
		device := rm.waiting[path.Token]
		if device == nil || device.ended {
			refusal = CloseOffline
			break
		}
		if s.rd != nil && !r.checkRDPair(device) {
			refusal = CloseOffline
			break
		}
		if r.joinedDevices(rm) >= r.opts.MaxDevicesPerHost {
			r.end(device, CloseTooMany, CloseTooMany)
			refusal = CloseTooMany
			break
		}
		delete(rm.waiting, path.Token)
		s.kind, s.state, s.pair = kindAccept, joined, device
		rm.accepts++
		device.state, device.pair = joined, s
		r.deadline(device, r.opts.JoinTimeout, CloseTimeout)
		device.trySend(websocket.MessageText, msgJoined)
		if r.draining && hasDrain(device) {
			device.trySend(websocket.MessageText, msgDrain)
		}
	}
	if refusal != 0 {
		r.tidy(rm)
		r.mu.Unlock()
		closeBounded(conn, refusal)
		return
	}
	r.mu.Unlock()

	go s.write()
	go s.keepalive()
	r.read(s)
	// The socket's slot is held until its transport is gone, the close handshake included.
	<-s.written
}

// makeRoom reports whether a host id can take one more pending device, closing the oldest that
// sent no connect when the pending ones are at their cap. Runs with r.mu held.
func (r *Relay) makeRoom(rm *room) bool {
	var oldest *socket
	pending := 0
	for d := range rm.devices {
		if d.state == joined {
			continue
		}
		pending++
		if d.state == opened && (oldest == nil || d.opened.Before(oldest.opened)) {
			oldest = d
		}
	}
	if pending < r.opts.MaxPendingDevices {
		return true
	}
	if oldest == nil {
		return false
	}
	r.end(oldest, CloseTooMany, CloseTooMany)
	return true
}

func hasDrain(s *socket) bool {
	for _, f := range s.features {
		if f == FeatureDrain {
			return true
		}
	}
	return false
}

func (r *Relay) read(s *socket) {
	ctx := context.Background()
	for {
		now := time.Now()
		s.silentSince.Store(&now)
		typ, data, err := s.conn.Read(ctx)
		s.silentSince.Store(nil)
		if err != nil {
			r.mu.Lock()
			if errors.Is(err, websocket.ErrMessageTooBig) {
				r.end(s, CloseTooBig, CloseTooBig)
			} else {
				r.end(s, CloseNormal, CloseNormal)
			}
			r.mu.Unlock()
			return
		}
		r.bytes.Add(uint64(len(data)))
		if typ == websocket.MessageText && string(data) == Ping {
			s.trySend(websocket.MessageText, []byte(Pong))
			continue
		}
		if typ == websocket.MessageBinary && !r.waitTurn(s, len(data)) {
			continue
		}
		r.message(s, typ, data)
	}
}

func (r *Relay) message(s *socket, typ websocket.MessageType, data []byte) {
	r.mu.Lock()
	if s.ended {
		r.mu.Unlock()
		return
	}
	switch {
	case s.rd != nil && s.kind == kindDevice && (s.state == waiting || s.state == joined) && typ == websocket.MessageText:
		message, ok := ParseHostMessage(data)
		if !ok || message.Type != "token" {
			r.end(s, CloseMalformed, CloseMalformed)
		} else {
			r.renew(s, message.Credential)
		}
		r.mu.Unlock()
	case s.rd != nil && s.kind == kindAccept && s.state == joined && s.pair != nil &&
		typ == websocket.MessageText && r.opts.RDUDP != nil:
		r.udpMessage(s, data)
		r.mu.Unlock()
	case s.kind == kindAccept || (s.kind == kindDevice && s.state == joined):
		if typ != websocket.MessageBinary {
			r.end(s, CloseMalformed, CloseMalformed)
			r.mu.Unlock()
			return
		}
		pair := s.pair
		if s.kind == kindAccept && pair != nil && !pair.live {
			// The host answered on the pair, so the device is one it took.
			pair.live = true
			r.stopTimer(pair)
		}
		r.mu.Unlock()
		if pair == nil {
			r.mu.Lock()
			r.end(s, CloseNormal, CloseNormal)
			r.mu.Unlock()
			return
		}
		// Blocks while the pair's queue is full, which slows this socket's reads in turn.
		pair.send(frame{typ: websocket.MessageBinary, data: data})
	case s.kind == kindDevice:
		r.deviceMessage(s, typ, data)
	default:
		r.hostMessage(s, typ, data)
	}
}

// hostMessage runs with r.mu held and returns with it released.
func (r *Relay) hostMessage(s *socket, typ websocket.MessageType, data []byte) {
	defer r.mu.Unlock()
	var message HostMessage
	ok := typ == websocket.MessageText
	if ok {
		message, ok = ParseHostMessage(data)
	}
	switch {
	case ok && s.state == challenged && message.Type == "sign-in":
		s.state, s.since = verifying, r.revoked
		r.stopTimer(s)
		id, origin, nonce := s.room.id, s.origin, s.nonce
		r.mu.Unlock()
		if !VerifySignIn(message.PublicKey, message.Signature, origin, id, nonce) {
			r.mu.Lock()
			r.end(s, CloseUnauthorized, CloseUnauthorized)
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), admissionTimeout)
		grant, err := r.admission(s).Host(ctx, id, message.Credential)
		cancel()
		r.mu.Lock()
		if s.ended || s.state != verifying {
			return
		}
		if err == nil && r.revokedSince(s.since, grant) {
			err = ErrUnauthorized
		}
		if err == nil && s.rd != nil && !r.installRDGrant(s, grant) {
			err = ErrUnauthorized
		}
		if err != nil {
			r.end(s, admissionClose(err), CloseNormal)
			return
		}
		rm := s.room
		if old := rm.host; old != nil && old != s {
			old.trySend(websocket.MessageText, msgReplaced)
			r.end(old, CloseReplaced, CloseReplaced)
		}
		rm.host, s.state, s.grant = s, ready, grant
		if s.rd == nil {
			r.grantDeadline(s)
		}
		s.trySend(websocket.MessageText, msgReady)
		if r.draining {
			s.trySend(websocket.MessageText, msgDrain)
		}
	case ok && s.state == ready && message.Type == "token":
		r.renew(s, message.Credential)
	case ok && s.state == ready && message.Type == "profile" && s.rd == nil:
		// Kept for Hosts; a null profile clears it.
		s.profile = message.Profile
	default:
		r.end(s, CloseMalformed, CloseMalformed)
	}
}

func (r *Relay) admission(s *socket) Admission {
	if s.rd != nil {
		return r.opts.RDAdmission
	}
	return r.opts.Admission
}

// renew drops the room lock during verification. The old deadline and any
// concurrent revocation still apply until the new grant is installed.
func (r *Relay) renew(s *socket, credential string) {
	id, current, since := s.room.id, s.grant, r.revoked
	if s.kind == kindDevice {
		current = s.own
	}
	r.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), admissionTimeout)
	grant, err := r.admission(s).Renew(ctx, id, current, credential)
	cancel()
	r.mu.Lock()
	if s.ended {
		return
	}
	if err == nil && r.revokedSince(since, grant) {
		err = ErrUnauthorized
	}
	if s.rd != nil && (err != nil || !r.installRDGrant(s, grant)) {
		code := CloseUnauthorized
		if s.kind == kindDevice {
			code = CloseForbidden
		}
		r.end(s, code, code)
		return
	}
	if err != nil {
		r.end(s, admissionClose(err), CloseNormal)
		return
	}
	if s.kind == kindDevice {
		s.own = grant
		return
	}
	s.grant = grant
	if s.rd == nil {
		r.grantDeadline(s)
	} else {
		for d := range s.room.devices {
			if d.via == s {
				d.grant = grant
			}
		}
	}
}

// deviceMessage runs with r.mu held and returns with it released.
func (r *Relay) deviceMessage(s *socket, typ websocket.MessageType, data []byte) {
	defer r.mu.Unlock()
	if s.state != opened || typ != websocket.MessageText || !IsConnect(data) {
		r.end(s, CloseMalformed, CloseMalformed)
		return
	}
	rm := s.room
	host := rm.host
	if host == nil {
		r.end(s, CloseOffline, CloseOffline)
		return
	}
	connect, ok := ParseDeviceMessage(data)
	if !ok {
		r.end(s, CloseForbidden, CloseForbidden)
		return
	}
	if r.occupiedDevices(rm) >= r.opts.MaxDevicesPerHost {
		r.end(s, CloseTooMany, CloseTooMany)
		return
	}
	s.state, s.since = verifying, r.revoked
	r.stopTimer(s)
	grant := host.grant
	r.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), admissionTimeout)
	var own Grant
	var err error
	if granter, ok := r.admission(s).(DeviceGrants); ok {
		own, err = granter.DeviceGrant(ctx, rm.id, connect, grant)
	} else if s.rd != nil {
		err = ErrForbidden
	} else {
		err = r.opts.Admission.Device(ctx, rm.id, connect, grant)
	}
	cancel()
	r.mu.Lock()
	if s.ended || s.state != verifying {
		return
	}
	if err == nil && own != nil && r.revokedSince(s.since, own) {
		err = ErrForbidden
	}
	if err != nil {
		r.end(s, admissionClose(err), CloseNormal)
		return
	}
	// The host may have gone, been replaced or been revoked while the device was checked.
	if rm.host != host {
		r.end(s, CloseOffline, CloseOffline)
		return
	}
	if r.occupiedDevices(rm) >= r.opts.MaxDevicesPerHost {
		r.end(s, CloseTooMany, CloseTooMany)
		return
	}
	if s.rd != nil {
		if code := r.reserveRD(s, host, own); code != 0 {
			r.end(s, code, code)
			return
		}
		grant = host.grant
	}
	token := NewToken()
	s.state, s.token, s.grant, s.own, s.via, s.features = waiting, token, grant, own, host, connect.Features
	rm.waiting[token] = s
	acceptTimeout := r.acceptTimeout
	if acceptTimeout <= 0 {
		acceptTimeout = AcceptTimeout
	}
	r.deadline(s, acceptTimeout, CloseOffline)
	host.trySend(websocket.MessageText, incomingMessage(token))
}

// occupiedDevices counts devices that hold or have reserved a slot on rm (joined or waiting).
func (r *Relay) occupiedDevices(rm *room) int {
	n := 0
	for d := range rm.devices {
		if d.state == joined || d.state == waiting {
			n++
		}
	}
	return n
}

func (r *Relay) joinedDevices(rm *room) int {
	n := 0
	for d := range rm.devices {
		if d.state == joined {
			n++
		}
	}
	return n
}

func admissionClose(err error) int {
	switch {
	case errors.Is(err, ErrUnauthorized):
		return CloseUnauthorized
	case errors.Is(err, ErrForbidden):
		return CloseForbidden
	}
	return CloseUnavailable
}

// revokedSince reports whether a revocation made after seq matches the grant; a check that
// began before the oldest kept revocation counts as revoked, so it fails closed. Runs with r.mu
// held.
func (r *Relay) revokedSince(seq uint64, grant Grant) bool {
	if seq == r.revoked {
		return false
	}
	if len(r.revocations) == 0 || r.revocations[0].seq > seq+1 {
		return true
	}
	for _, rev := range r.revocations {
		if rev.seq > seq && rev.match(grant) {
			return true
		}
	}
	return false
}

// end closes a socket with code and what hangs on it: its pair with pairCode, and a ready host's
// waiting devices as offline. Runs with r.mu held.
func (r *Relay) end(s *socket, code, pairCode int) {
	if s.ended {
		return
	}
	s.ended = true
	s.removeUDP()
	r.stopTimer(s)
	if s.rd != nil {
		r.releaseRD(s)
	}
	s.close(code)
	rm := s.room
	switch s.kind {
	case kindHost:
		delete(rm.hosts, s)
		if rm.host == s {
			rm.host = nil
			for device := range rm.devices {
				if device.via == s && (rm.rd || device.state == waiting) {
					r.end(device, CloseOffline, CloseOffline)
				}
			}
		}
	case kindDevice:
		delete(rm.devices, s)
		if s.state == waiting {
			delete(rm.waiting, s.token)
		}
		if s.pair != nil {
			r.end(s.pair, pairCode, pairCode)
		}
	case kindAccept:
		rm.accepts--
		if s.pair != nil {
			r.end(s.pair, pairCode, pairCode)
		}
	}
	r.tidy(rm)
}

func (r *Relay) tidy(rm *room) {
	if rm.host == nil && len(rm.hosts) == 0 && len(rm.devices) == 0 && rm.accepts == 0 && r.rooms[rm.roomKey] == rm {
		delete(r.rooms, rm.roomKey)
	}
}

// deadline closes s with code after d unless its state changes first. Runs with r.mu held.
func (r *Relay) deadline(s *socket, d time.Duration, code int) {
	r.stopTimer(s)
	gen := s.gen
	s.timer = time.AfterFunc(d, func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		if s.gen == gen && !s.ended {
			r.end(s, code, code)
		}
	})
}

func (r *Relay) grantDeadline(s *socket) {
	r.stopTimer(s)
	if s.grant == nil {
		return
	}
	if at := s.grant.Deadline(); !at.IsZero() {
		r.deadline(s, time.Until(at), CloseUnauthorized)
	}
}

func (r *Relay) stopTimer(s *socket) {
	s.gen++
	if s.timer != nil {
		s.timer.Stop()
		s.timer = nil
	}
}

// Revoke closes matching hosts with 4401 and devices whose own grant matches with 4403.
// A device with a valid grant of its own sees a revoked host as offline (4404).
// A sign-in, renewal or device check still running when Revoke is called is held to it too,
// once its grant comes back.
func (r *Relay) Revoke(match func(Grant) bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.revoked++
	r.revocations = append(r.revocations, revocation{seq: r.revoked, match: match})
	if len(r.revocations) > maxRevocation {
		r.revocations = r.revocations[len(r.revocations)-maxRevocation:]
	}
	for _, rm := range r.rooms {
		for s := range rm.devices {
			if s.state != waiting && s.state != joined {
				continue
			}
			if s.own != nil && match(s.own) {
				r.end(s, CloseForbidden, CloseNormal)
			} else if s.grant != nil && match(s.grant) {
				code := CloseOffline
				if s.own == nil {
					// In access-key mode the host's grant is the only credential.
					code = CloseForbidden
				}
				r.end(s, code, CloseNormal)
			}
		}
		if host := rm.host; host != nil && host.grant != nil && match(host.grant) {
			r.end(host, CloseUnauthorized, CloseUnauthorized)
		}
	}
}

// Drain tells every ready host, and every joined device that asked, to move elsewhere; hosts that
// sign in and devices that join from now on are told the same.
func (r *Relay) Drain() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.draining = true
	r.setRDPolicy(RDPolicy{})
	for _, rm := range r.rooms {
		if rm.host != nil {
			rm.host.trySend(websocket.MessageText, msgDrain)
		}
		for s := range rm.devices {
			if s.state == joined && hasDrain(s) {
				s.trySend(websocket.MessageText, msgDrain)
			}
		}
	}
}

// Undrain ends Drain: hosts that sign in and devices that join from now on are not told to move.
// Those already told are not told otherwise.
func (r *Relay) Undrain() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.draining = false
}

// CloseAll closes every socket with 1001, as Shutdown does at its end, but goes on taking new
// ones.
func (r *Relay) CloseAll() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.endAll()
}

// Shutdown drains the relay, waits for its sockets to close until ctx is done, then closes the
// rest with 1001 and takes no more.
func (r *Relay) Shutdown(ctx context.Context) {
	r.Drain()
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	for r.Sockets() > 0 {
		select {
		case <-ctx.Done():
			r.closeAll()
			return
		case <-ticker.C:
		}
	}
	r.closeAll()
}

func (r *Relay) closeAll() {
	r.mu.Lock()
	r.stopped = true
	r.endAll()
	r.mu.Unlock()
	done := make(chan struct{})
	go func() { r.active.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
	}
}

// endAll closes every socket with 1001. Runs with r.mu held.
func (r *Relay) endAll() {
	for _, rm := range r.rooms {
		for s := range rm.hosts {
			r.end(s, CloseGoingAway, CloseGoingAway)
		}
		for s := range rm.devices {
			r.end(s, CloseGoingAway, CloseGoingAway)
		}
	}
}

// Host is a signed-in host, as Hosts lists it.
type Host struct {
	ID    string
	Grant Grant
	// Profile is the last one the host sent, nil when it sent none or a null one.
	Profile *Profile
}

// Hosts lists the signed-in hosts whose grant matches, in no order.
func (r *Relay) Hosts(match func(Grant) bool) []Host {
	r.mu.Lock()
	defer r.mu.Unlock()
	var hosts []Host
	for key, rm := range r.rooms {
		if key.rd {
			continue
		}
		if s := rm.host; s != nil && !s.ended && s.grant != nil && match(s.grant) {
			hosts = append(hosts, Host{ID: key.id, Grant: s.grant, Profile: s.profile})
		}
	}
	return hosts
}

// Stats are counts of what a relay holds and has passed.
type Stats struct {
	// Sockets includes host, device and accept sockets currently in rooms.
	Sockets int
	// Hosts counts distinct signed-in host IDs across both listeners.
	Hosts int
	// Devices are the device sockets let through to a host, waiting for it or joined.
	Devices int
	// Pairs are the joined devices.
	Pairs int
	// Bytes are those of every message read and written since the relay was made.
	Bytes uint64
	// BytesIn and BytesOut are its two halves, read and written.
	BytesIn, BytesOut uint64
	// WrittenBytes counts only successful writes. BytesOut charges attempted writes too.
	WrittenBytes uint64
	// WriteTimeouts are outbound frame writes that exceeded the write deadline since the relay was made.
	WriteTimeouts uint64
	// QueueDrops are non-blocking sends dropped because a socket's send queue was full since the relay was made.
	QueueDrops uint64
}

// Stats counts what the relay holds now.
func (r *Relay) Stats() Stats {
	r.mu.Lock()
	defer r.mu.Unlock()
	// Read in reverse update order so written <= out <= total.
	written := r.writtenBytes.Load()
	out := r.bytesOut.Load()
	total := r.bytes.Load()
	st := Stats{
		WrittenBytes:  written,
		Bytes:         total,
		BytesIn:       total - out,
		BytesOut:      out,
		WriteTimeouts: r.writeTimeouts.Load(),
		QueueDrops:    r.queueDrops.Load(),
	}
	for _, rm := range r.rooms {
		st.Sockets += rm.sockets()
		if rm.host != nil {
			if !rm.rd {
				st.Hosts++
			} else if ordinary := r.rooms[roomKey{id: rm.id}]; ordinary == nil || ordinary.host == nil {
				st.Hosts++
			}
		}
		for d := range rm.devices {
			switch d.state {
			case waiting:
				st.Devices++
			case joined:
				st.Devices++
				st.Pairs++
			}
		}
	}
	return st
}

// Sockets is how many sockets the relay holds now in its rooms.
func (r *Relay) Sockets() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	n := 0
	for _, rm := range r.rooms {
		n += rm.sockets()
	}
	return n
}

// Connections is how many sockets count against MaxConnections now, closing ones included.
func (r *Relay) Connections() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.conns
}

// close asks the writer to send what is queued and close with code.
func (s *socket) close(code int) {
	s.once.Do(func() {
		s.code = code
		close(s.dead)
	})
}

// trySend queues a message without waiting; a socket whose queue is full is stuck and is closed.
func (s *socket) trySend(typ websocket.MessageType, data []byte) {
	select {
	case <-s.dead:
		return
	default:
	}
	select {
	case <-s.dead:
	case s.out <- frame{typ: typ, data: data}:
	default:
		if s.queueDrops != nil {
			s.queueDrops.Add(1)
		}
		s.close(CloseGoingAway)
	}
}

func (s *socket) send(f frame) {
	if s.rd != nil {
		f.queued = time.Now()
	}
	select {
	case <-s.dead:
		return
	default:
	}
	if s.slots != nil {
		select {
		case <-s.dead:
			return
		case s.slots <- struct{}{}:
		}
	}
	select {
	case <-s.dead:
	case s.out <- f:
	}
}

func (s *socket) write() {
	defer close(s.written)
	for {
		select {
		case f := <-s.out:
			if !s.writeFrame(f) {
				return
			}
		case <-s.dead:
			if s.rd != nil {
				// A revoked or expired grant must not flush queued ciphertext.
				closeBounded(s.conn, s.code)
				return
			}
			// Only what was queued before the close goes out; a peer that keeps sending pings
			// cannot hold the socket open.
			for n := len(s.out); n > 0; n-- {
				if !s.writeFrame(<-s.out) {
					return
				}
			}
			closeBounded(s.conn, s.code)
			return
		}
	}
}

func (s *socket) writeFrame(f frame) bool {
	timeout := s.writeTimeout
	if timeout <= 0 {
		timeout = writeTimeout
	}
	if s.rd != nil && !s.rd.waitRD(s, f, timeout) {
		closeBounded(s.conn, s.code)
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	if s.bytes != nil {
		s.bytes.Add(uint64(len(f.data)))
	}
	if s.bytesOut != nil {
		s.bytesOut.Add(uint64(len(f.data)))
	}
	if err := s.conn.Write(ctx, f.typ, f.data); err != nil {
		if errors.Is(err, context.DeadlineExceeded) || ctx.Err() == context.DeadlineExceeded {
			if s.writeTimeouts != nil {
				s.writeTimeouts.Add(1)
			}
			if s.rd != nil {
				s.rd.stalledRD(s)
			}
		}
		s.close(CloseGoingAway)
		s.conn.CloseNow()
		return false
	}
	if s.writtenBytes != nil {
		s.writtenBytes.Add(uint64(len(f.data)))
	}
	if s.rd != nil {
		s.rd.writtenRD(s, len(f.data))
	}
	if s.slots != nil && f.typ == websocket.MessageBinary {
		<-s.slots
	}
	return true
}

// keepalive pings the socket and drops it when a ping goes unanswered. The answer comes behind the
// messages sent before it, so while the relay reads those, or holds one back, it is only late.
// A ping that never went, since a message held the socket for all of the 5 seconds the library
// gives a ping to go out, says nothing of the peer: the next one asks again. A peer that is gone
// still ends the socket then, by the message's own write timeout. A ping that did begin to go out
// and got stuck has closed the connection, which ends the socket where it is read.
func (s *socket) keepalive() {
	every := s.keepalives
	if every <= 0 {
		every = keepaliveInterval
	}
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		select {
		case <-s.dead:
			return
		case <-ticker.C:
			ctx, cancel := context.WithTimeout(context.Background(), every)
			err := s.conn.Ping(ctx)
			late := ctx.Err() != nil
			cancel()
			since := s.silentSince.Load()
			if late && (since == nil || time.Since(*since) < every) {
				continue
			}
			if !late && errors.Is(err, context.DeadlineExceeded) {
				continue
			}
			if err != nil {
				s.close(CloseGoingAway)
				s.conn.CloseNow()
				return
			}
		}
	}
}
