// Package fakeapi is an account service in memory, for testing nodes. It checks what a node sends
// with code of its own, connects back for real, and gives every error the real one may.
package fakeapi

import (
	"bytes"
	"cmp"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/tokencheck"
)

const skew = 5 * time.Minute

// RDPolicy is the lease offered on each heartbeat. Leave V zero to omit it.
type RDPolicy struct {
	V          int           `json:"v"`
	Enabled    bool          `json:"enabled"`
	Generation int64         `json:"generation"`
	Port       int           `json:"port"`
	LimitMbps  int64         `json:"limitMbps"`
	MaxStreams int           `json:"maxStreams"`
	Lifetime   time.Duration `json:"-"`
}

type RDReport struct {
	RDCores             int   `json:"rdCores,omitempty"`
	RDMemoryBytes       int64 `json:"rdMemoryBytes,omitempty"`
	RDVersion           int   `json:"rdVersion"`
	RDGeneration        int64 `json:"rdGeneration"`
	RDBytesOut          int64 `json:"rdBytesOut"`
	RDStreams           int64 `json:"rdStreams"`
	RDRejectedBandwidth int64 `json:"rdRejectedBandwidth"`
	RDRejectedStreams   int64 `json:"rdRejectedStreams"`
}

// Node is one node's row. Change it only within Server.Update.
type Node struct {
	ID, Region, Operator string
	STUNAllowed          bool
	Status               string
	PublicKey            ed25519.PublicKey
	Pin                  string
	Address              string
	Port                 int
	LimitMbps            int64
	LimitBytes           *int64
	ResetsAt             int64

	LastTime      int64
	BootID        string
	BootBytes     int64
	Used          int64
	Beats         int
	LastHeartbeat string `json:"-"`
	Revoked       []string
	Computers     int
	Devices       int
	RDPolicy      RDPolicy
	RDReport
	rdUntil time.Time
	// Update and Tuning go into the answers to heartbeats as they are; nil for neither.
	Update, Tuning any
	// HeartbeatSeconds is the interval a node is told when it joins, 0 for 60.
	HeartbeatSeconds int64
	// Refused is a version that no heartbeat is taken from, "" for none, and Refusals how many were
	// not.
	Refused  string
	Refusals int
	// Version and Updater are what the last heartbeat said, Updater nil for one that says nothing
	// about updates.
	Version string
	Updater json.RawMessage

	code    string
	expires time.Time
	// used keeps the code until it expires, for the machine that used it: the answer may have been
	// lost on its way there.
	used bool
}

// Failure is an answer given in place of the real one.
type Failure struct {
	Status     int
	Code       string
	RetryAfter int
}

// Server is the account service. Make one with New.
type Server struct {
	key ed25519.PrivateKey

	mu               sync.Mutex
	now              func() time.Time
	source           func(*http.Request) string
	allowSameAddress bool
	nodes            map[string]*Node
	fail             map[string]Failure
	seen             []string
}

// New makes an account service without nodes.
func New() *Server {
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		panic(err)
	}
	return &Server{
		now: time.Now,
		source: func(req *http.Request) string {
			host, _, _ := net.SplitHostPort(req.RemoteAddr)
			return host
		},
		key: key, nodes: map[string]*Node{}, fail: map[string]Failure{},
	}
}

// SetNow changes the service's clock.
func (s *Server) SetNow(now func() time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.now = now
}

// SetSource changes the address a request counts as coming from.
func (s *Server) SetSource(source func(*http.Request) string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.source = source
}

// SetAllowSameAddress lets distinct nodes share an IP address on different ports, for local tests.
func (s *Server) SetAllowSameAddress(allow bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.allowSameAddress = allow
}

func encode(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

func random(n int) []byte {
	b := make([]byte, n)
	rand.Read(b)
	return b
}

// Add approves a node.
func (s *Server) Add(n Node) {
	s.mu.Lock()
	defer s.mu.Unlock()
	n.Status = "approved"
	s.nodes[n.ID] = &n
}

// Code makes a node's one-time code, which replaces the one before.
func (s *Server) Code(id string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := s.nodes[id]
	n.code, n.expires, n.used = "yn1_"+encode(random(32)), s.now().Add(24*time.Hour), false
	return n.code
}

// Update changes a node, or with a nil change only reads it.
func (s *Server) Update(id string, change func(*Node)) Node {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := s.nodes[id]
	if change != nil {
		change(n)
	}
	return *n
}

// Fail answers "join" or "heartbeat" with a failure until Status 0 ends it.
func (s *Server) Fail(call string, f Failure) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if f.Status == 0 {
		delete(s.fail, call)
		return
	}
	s.fail[call] = f
}

// Seen lists every credential and signature nodes sent, which no log may hold.
func (s *Server) Seen() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.seen...)
}

// Token signs a relay token: kr2. for region, or kr1. when region is "".
func (s *Server) Token(region, account string) string {
	return s.FamilyToken(region, account, "family")
}

func (s *Server) FamilyToken(region, account, family string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.token(region, account, family, 0)
}

// RDToken issues a scoped token only after the node confirmed its lease.
func (s *Server) RDToken(id, account, family string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := s.nodes[id]
	if n == nil || n.Region == "" || n.Region == "main" || n.Operator != "sponsor" || n.Status != "online" ||
		!n.RDPolicy.Enabled || n.RDPolicy.V != 1 || n.RDVersion != 1 ||
		n.RDGeneration <= 0 || n.RDGeneration != n.RDPolicy.Generation || !s.now().Before(n.rdUntil) {
		return ""
	}
	return s.token(n.Region, account, family, n.RDGeneration)
}

func (s *Server) token(region, account, family string, generation int64) string {
	prefix, signed, named := "kr1.", "kettu-relay-token/1\n", ""
	if region != "" {
		prefix, signed, named = "kr2.", "yuyu-relay-token/2\n", fmt.Sprintf(`"n":%q,`, region)
	}
	rd := ""
	if generation > 0 {
		rd = fmt.Sprintf(`,"rd":%d`, generation)
	}
	now := s.now().UnixMilli()
	payload := encode(fmt.Appendf(nil, `{"k":"k1",%s"a":%q,"f":%q,"i":%d,"e":%d%s}`, named, account, family, now, now+3600_000, rd))
	return prefix + payload + "." + encode(ed25519.Sign(s.key, []byte(signed+payload)))
}

func (s *Server) tokenKeys() map[string]string {
	return map[string]string{"k1": encode(s.key.Public().(ed25519.PublicKey))}
}

func answer(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(body)
}

func refuse(w http.ResponseWriter, status int, code string) {
	answer(w, status, map[string]any{"error": code})
}

// ServeHTTP answers the two calls nodes make.
func (s *Server) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	call := strings.TrimPrefix(req.URL.Path, "/api/v1/nodes/")
	if req.Method != http.MethodPost || (call != "join" && call != "heartbeat") {
		http.NotFound(w, req)
		return
	}
	body, err := io.ReadAll(io.LimitReader(req.Body, 1<<16))
	if err != nil {
		return
	}
	s.mu.Lock()
	f, failing := s.fail[call]
	s.mu.Unlock()
	if failing {
		if f.RetryAfter > 0 {
			w.Header().Set("Retry-After", strconv.Itoa(f.RetryAfter))
		}
		refuse(w, f.Status, f.Code)
		return
	}
	if call == "join" {
		s.join(w, req, body)
	} else {
		s.heartbeat(w, req, body)
	}
}

func (s *Server) join(w http.ResponseWriter, req *http.Request, body []byte) {
	var in struct {
		Code, PublicKey, Pin, Version, OS, Arch, Distro, BootID string
		Port                                                    int
	}
	key, keyErr := []byte(nil), error(nil)
	if json.Unmarshal(body, &in) == nil {
		key, keyErr = base64.RawURLEncoding.DecodeString(in.PublicKey)
	}
	pin, pinErr := base64.RawURLEncoding.DecodeString(in.Pin)
	if keyErr != nil || len(key) != ed25519.PublicKeySize || pinErr != nil || len(pin) != sha256.Size {
		refuse(w, 400, "invalid_request")
		return
	}
	s.mu.Lock()
	source := s.source(req)
	s.seen = append(s.seen, in.Code)
	n, status, code := s.match(in.Code, key, in.Pin, source, in.Port)
	again := n != nil && n.used
	s.mu.Unlock()
	if code != "" {
		refuse(w, status, code)
		return
	}
	if !again {
		if code := callBack(source, in.Port, key, in.Pin); code != "" {
			answer(w, 424, map[string]any{"error": code, "address": source, "port": in.Port})
			return
		}
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	// The code may have been used while the service connected back.
	now, status, code := s.match(in.Code, key, in.Pin, source, in.Port)
	if code != "" || now != n {
		refuse(w, status, code)
		return
	}
	if !n.used {
		n.used = true
		n.PublicKey, n.Pin, n.Address, n.Port, n.Status, n.LastTime = key, in.Pin, source, in.Port, "online", 0
		n.RDReport = RDReport{}
	}
	answer(w, 200, map[string]any{
		"node": n.ID, "regionId": n.Region, "operator": n.Operator, "address": source, "tokenKeys": s.tokenKeys(),
		"limitMbps": n.LimitMbps, "heartbeatSeconds": cmp.Or(n.HeartbeatSeconds, 60), "serverTime": s.now().UnixMilli(),
	})
}

// match finds the node a code is for. Runs with s.mu held.
func (s *Server) match(code string, key ed25519.PublicKey, pin, source string, port int) (*Node, int, string) {
	var found *Node
	for _, n := range s.nodes {
		if code != "" && n.code == code && s.now().Before(n.expires) {
			found = n
		}
	}
	if found == nil {
		return nil, 401, "invalid_code"
	}
	if found.used {
		if (found.Status == "online" || found.Status == "offline") && found.PublicKey.Equal(key) &&
			found.Pin == pin && found.Address == source && found.Port == port {
			return found, 0, ""
		}
		return nil, 401, "invalid_code"
	}
	if ip := net.ParseIP(source); ip == nil || ip.To4() == nil || port < 1024 {
		return nil, 422, "bad_address"
	}
	if found.Address != "" && found.Address != source {
		return nil, 409, "address_changed"
	}
	for _, n := range s.nodes {
		if n != found && n.Address == source && (n.Status == "online" || n.Status == "offline") {
			if !s.allowSameAddress || n.Port == port {
				return nil, 409, "address_in_use"
			}
		}
	}
	return found, 0, ""
}

// callBack checks that the node that asked to join is the one that listens there.
func callBack(address string, port int, key ed25519.PublicKey, pin string) string {
	mismatch := errors.New("pin mismatch")
	client := &http.Client{
		Timeout:       5 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport: &http.Transport{DisableKeepAlives: true, TLSClientConfig: &tls.Config{
			InsecureSkipVerify: true,
			VerifyPeerCertificate: func(raw [][]byte, _ [][]*x509.Certificate) error {
				leaf, err := x509.ParseCertificate(raw[0])
				if err != nil {
					return err
				}
				if sum := sha256.Sum256(leaf.RawSubjectPublicKeyInfo); encode(sum[:]) != pin {
					return mismatch
				}
				return nil
			},
		}},
	}
	at := net.JoinHostPort(address, strconv.Itoa(port))
	nonce := encode(random(32))
	req, _ := http.NewRequestWithContext(context.Background(), http.MethodGet, "https://"+at+"/v1/node/hello?nonce="+nonce, nil)
	res, err := client.Do(req)
	if errors.Is(err, mismatch) {
		return "pin_mismatch"
	}
	if err != nil {
		return "unreachable"
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
	if res.StatusCode != 200 || !GoodHello(body, key, nonce, at, pin) {
		return "pin_mismatch"
	}
	return ""
}

// GoodHello checks a node's answer to hello.
func GoodHello(body []byte, key ed25519.PublicKey, nonce, address, pin string) bool {
	var hello struct{ PublicKey, Signature string }
	if json.Unmarshal(body, &hello) != nil || hello.PublicKey != encode(key) {
		return false
	}
	signature, err := base64.RawURLEncoding.DecodeString(hello.Signature)
	return err == nil && ed25519.Verify(key, []byte("yuyu-node-hello/1\n"+nonce+"\n"+address+"\n"+pin), signature)
}

// CheckHeartbeat returns "" for a good heartbeat, or the error it gets.
func CheckHeartbeat(key ed25519.PublicKey, last int64, now time.Time, at, signature string, body []byte) string {
	sig, err := base64.RawURLEncoding.DecodeString(signature)
	sum := sha256.Sum256(body)
	text := "yuyu-node/1\nPOST\n/api/v1/nodes/heartbeat\n" + at + "\n" + fmt.Sprintf("%x", sum)
	if err != nil || !ed25519.Verify(key, []byte(text), sig) {
		return "invalid_signature"
	}
	ms, err := strconv.ParseInt(at, 10, 64)
	if err != nil {
		return "invalid_signature"
	}
	if off := now.UnixMilli() - ms; off > skew.Milliseconds() || off < -skew.Milliseconds() || ms <= last {
		return "clock_skew"
	}
	return ""
}

func (s *Server) heartbeat(w http.ResponseWriter, req *http.Request, body []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	signature := req.Header.Get("X-Node-Signature")
	s.seen = append(s.seen, signature)
	n := s.nodes[req.Header.Get("X-Node")]
	if n == nil || n.PublicKey == nil {
		refuse(w, 401, "invalid_signature")
		return
	}
	at := req.Header.Get("X-Node-Time")
	switch code := CheckHeartbeat(n.PublicKey, n.LastTime, now, at, signature, body); code {
	case "":
	case "clock_skew":
		answer(w, 401, map[string]any{"error": code, "serverTime": now.UnixMilli()})
		return
	default:
		refuse(w, 401, code)
		return
	}
	if n.Status == "removed" {
		refuse(w, 410, "removed")
		return
	}
	if s.source(req) != n.Address {
		n.Status = "offline"
		refuse(w, 409, "address_changed")
		return
	}
	var in struct {
		RevocationNonce    string
		BootID             string
		BytesOut, BytesIn  int64
		Computers, Devices int
		Version            string
		Updater            json.RawMessage
		RDReport
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	if decoder.Decode(&in) != nil {
		refuse(w, 400, "invalid_request")
		return
	}
	if n.Refused != "" && in.Version == n.Refused {
		n.Refusals++
		refuse(w, 503, "unavailable")
		return
	}
	n.LastTime, _ = strconv.ParseInt(at, 10, 64)
	if in.BootID != n.BootID {
		n.BootID, n.BootBytes = in.BootID, 0
	}
	n.Used += (in.BytesOut - n.BootBytes) * 105 / 100
	n.BootBytes = in.BytesOut
	n.Computers, n.Devices, n.Status = in.Computers, in.Devices, "online"
	n.RDReport = in.RDReport
	n.Version, n.Updater = in.Version, in.Updater
	n.LastHeartbeat = string(body)
	n.Beats++
	response := map[string]any{
		"state": "online", "yield": n.LimitBytes != nil && n.Used*10 >= *n.LimitBytes*9,
		"usedBytes": n.Used, "limitBytes": n.LimitBytes, "resetsAt": n.ResetsAt, "limitMbps": n.LimitMbps,
		"operator": n.Operator, "tokenKeys": s.tokenKeys(), "latestVersion": "0.2.0", "serverTime": now.UnixMilli(),
	}
	if n.STUNAllowed {
		response["stunAllowed"] = true
	}
	if n.Update != nil {
		response["update"] = n.Update
	}
	if n.Tuning != nil {
		response["tuning"] = n.Tuning
	}
	if p := n.RDPolicy; p.V != 0 && in.RDVersion == 1 {
		if p.Lifetime == 0 {
			p.Lifetime = 150 * time.Second
		}
		n.rdUntil = now.Add(p.Lifetime)
		response["rdPolicy"] = struct {
			RDPolicy
			ExpiresAt int64 `json:"expiresAt"`
		}{p, n.rdUntil.UnixMilli()}
	}
	if in.RevocationNonce != "" && (n.Revoked != nil || n.RDPolicy.V != 0) {
		families := n.Revoked
		if families == nil {
			families = []string{}
		}
		sig := ed25519.Sign(s.key, tokencheck.RevocationMessage(n.Region, in.RevocationNonce, families))
		response["revocations"] = map[string]any{"key": "k1", "families": families, "signature": encode(sig)}
	}
	answer(w, 200, response)
}
