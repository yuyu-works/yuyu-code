package node

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/tokencheck"
	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

const (
	joinPath      = "/api/v1/nodes/join"
	heartbeatPath = "/api/v1/nodes/heartbeat"

	heartbeatContext = "yuyu-node/1\n"
	helloContext     = "yuyu-node-hello/1\n"

	// The account service connects back, for 5 seconds at most, before it answers a join.
	requestTimeout = 30 * time.Second
	maxAnswer      = 64 * 1024
	maxRetryAfter  = 10 * time.Minute
)

type joinRequest struct {
	Code      string `json:"code"`
	PublicKey string `json:"publicKey"`
	Pin       string `json:"pin"`
	Port      int    `json:"port"`
	Version   string `json:"version"`
	OS        string `json:"os"`
	Arch      string `json:"arch"`
	Distro    string `json:"distro"`
	BootID    string `json:"bootId"`
}

type joinAnswer struct {
	Node       string            `json:"node"`
	Region     string            `json:"regionId"`
	Operator   string            `json:"operator"`
	Address    string            `json:"address"`
	TokenKeys  map[string]string `json:"tokenKeys"`
	LimitMbps  int64             `json:"limitMbps"`
	Heartbeat  int64             `json:"heartbeatSeconds"`
	ServerTime int64             `json:"serverTime"`
}

type heartbeatRequest struct {
	RDCores             int     `json:"rdCores,omitempty"`
	RDMemoryBytes       int64   `json:"rdMemoryBytes,omitempty"`
	RDVersion           int     `json:"rdVersion"`
	RDGeneration        int64   `json:"rdGeneration"`
	RDBytesOut          uint64  `json:"rdBytesOut"`
	RDStreams           int     `json:"rdStreams"`
	RDRejectedBandwidth uint64  `json:"rdRejectedBandwidth"`
	RDRejectedStreams   uint64  `json:"rdRejectedStreams"`
	RevocationNonce     string  `json:"revocationNonce"`
	BootID              string  `json:"bootId"`
	Version             string  `json:"version"`
	BytesOut            uint64  `json:"bytesOut"`
	BytesIn             uint64  `json:"bytesIn"`
	Computers           int     `json:"computers"`
	Devices             int     `json:"devices"`
	TCPConnections      int     `json:"tcpConnections"`
	UDPConnections      int     `json:"udpConnections"`
	UDPPort             int     `json:"udpPort,omitempty"`
	MeasuredMbps        float64 `json:"measuredMbps,omitempty"`
	Uptime              int64   `json:"uptimeSeconds"`
	// Updater is left out by a node that does not update itself.
	Updater *updaterReport `json:"updater,omitempty"`
}

type heartbeatAnswer struct {
	STUNAllowed bool                    `json:"stunAllowed"`
	RDPolicy    json.RawMessage         `json:"rdPolicy"`
	Revocations *tokencheck.Revocations `json:"revocations"`
	State       string                  `json:"state"`
	Yield       bool                    `json:"yield"`
	Used        int64                   `json:"usedBytes"`
	Limit       *int64                  `json:"limitBytes"`
	ResetsAt    int64                   `json:"resetsAt"`
	LimitMbps   int64                   `json:"limitMbps"`
	Operator    string                  `json:"operator"`
	TokenKeys   map[string]string       `json:"tokenKeys"`
	Latest      string                  `json:"latestVersion"`
	ServerTime  int64                   `json:"serverTime"`
	// Update and Tuning are for a node that sent its Updater. They are read on their own, so that
	// one that makes no sense spoils nothing else.
	Update json.RawMessage `json:"update"`
	Tuning json.RawMessage `json:"tuning"`
}

// refusal is an answer of the account service other than 200.
type refusal struct {
	Status     int           `json:"-"`
	RetryAfter time.Duration `json:"-"`
	Code       string        `json:"error"`
	Address    string        `json:"address"`
	Port       int           `json:"port"`
	ServerTime int64         `json:"serverTime"`
}

func (r *refusal) Error() string {
	return fmt.Sprintf("the account service answered %d %s", r.Status, r.Code)
}

// noAnswer is why a request got no answer, or only part of a good one.
type noAnswer struct{ error }

func (e *noAnswer) Unwrap() error { return e.error }

// newClient reaches the account service over IPv4 and without a proxy, since it takes the
// address a request comes from for the node's own.
func newClient() *http.Client {
	dialer := &net.Dialer{Timeout: 10 * time.Second}
	return &http.Client{
		Timeout: requestTimeout,
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, address string) (net.Conn, error) {
				return dialer.DialContext(ctx, "tcp4", address)
			},
			TLSHandshakeTimeout: 10 * time.Second,
			IdleConnTimeout:     90 * time.Second,
			MaxIdleConns:        1,
		},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

func (n *Node) post(ctx context.Context, path string, body []byte, header http.Header, into any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, n.opts.Account+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	for name, values := range header {
		req.Header[name] = values
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "yuyu-relay/"+n.opts.Version)
	res, err := n.client.Do(req)
	if err != nil {
		return &noAnswer{err}
	}
	defer res.Body.Close()
	limit := maxAnswer
	if path == heartbeatPath {
		limit = tokencheck.MaxRevocationResponse
	}
	answer, err := io.ReadAll(io.LimitReader(res.Body, int64(limit)+1))
	if err != nil {
		if res.StatusCode == http.StatusOK {
			return &noAnswer{err}
		}
		return err
	}
	if len(answer) > limit {
		return errors.New("the account service's answer is too long")
	}
	if res.StatusCode != http.StatusOK {
		refused := &refusal{}
		if json.Unmarshal(answer, refused) != nil || !plainWord(refused.Code) {
			// A page of some proxy on the way, say.
			refused = &refusal{}
		}
		refused.Status = res.StatusCode
		if seconds, err := strconv.Atoi(res.Header.Get("Retry-After")); err == nil && seconds > 0 {
			refused.RetryAfter = min(time.Duration(seconds)*time.Second, maxRetryAfter)
		}
		return refused
	}
	if err := json.Unmarshal(answer, into); err != nil {
		return errors.New("the account service's answer is malformed")
	}
	return nil
}

// plainWord reports whether an error code is one that may go to the log and the status file.
func plainWord(s string) bool {
	if len(s) > 64 {
		return false
	}
	for _, c := range s {
		if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '_') {
			return false
		}
	}
	return true
}

func signHeartbeat(key ed25519.PrivateKey, at int64, body []byte) string {
	text := fmt.Sprintf("%sPOST\n%s\n%d\n%x", heartbeatContext, heartbeatPath, at, sha256.Sum256(body))
	return relay.Encode(ed25519.Sign(key, []byte(text)))
}

func signHello(key ed25519.PrivateKey, nonce, address, pin string) string {
	return relay.Encode(ed25519.Sign(key, []byte(helloContext+nonce+"\n"+address+"\n"+pin)))
}
