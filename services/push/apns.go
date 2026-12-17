package main

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/asn1"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"os"
	"strconv"
	"sync"
	"time"
)

const (
	productionAPNs = "https://api.push.apple.com"
	sandboxAPNs    = "https://api.sandbox.push.apple.com"

	// The iOS app's Live Activity, whose state and attributes each carry one sealed envelope.
	activityAttributes = "WaitingRequestsAttributes"

	// Apple takes a provider token for an hour and wants a new one no more often than every 20 minutes.
	providerTokenAge = 40 * time.Minute
	apnsTimeout      = 8 * time.Second
	// How long Apple keeps a background push or a Live Activity's end for a device that is away.
	quietTTL = time.Hour
)

// The text a notification shows until the app's notification service extension opens it, or
// when it cannot: keys of the app's string catalog.
const (
	fallbackTitle = "push.fallback.title"
	fallbackBody  = "push.fallback.body"
	activityTitle = "push.activity.title"
	activityBody  = "push.activity.body"
)

// result is what became of a push at Apple.
type result int

const (
	delivered    result = iota // Apple took it
	unregistered               // Apple no longer takes the token: the app or the activity is gone
	throttled                  // Apple asks for fewer pushes to the token
	failed                     // Apple refused it or could not be reached
)

// sender hands a checked request to Apple: its result and a line for the log.
type sender interface {
	send(ctx context.Context, req pushRequest) (result, string)
}

type apnsConfig struct {
	teamID string
	keyID  string
	key    *ecdsa.PrivateKey
	// The iOS app's bundle id.
	topic string
}

// apns sends to Apple's push service over HTTP/2 with a provider token signed by the .p8 key.
type apns struct {
	cfg    apnsConfig
	client *http.Client
	urls   map[string]string // by environment
	now    func() time.Time

	mu      sync.Mutex
	token   string
	tokenAt time.Time
}

func newAPNs(cfg apnsConfig, now func() time.Time) *apns {
	protocols := new(http.Protocols)
	protocols.SetHTTP2(true)
	transport := &http.Transport{
		Proxy:               http.ProxyFromEnvironment,
		TLSClientConfig:     &tls.Config{MinVersion: tls.VersionTLS12},
		Protocols:           protocols,
		ForceAttemptHTTP2:   true,
		TLSHandshakeTimeout: apnsTimeout,
		// Apple asks providers to keep their connections open; pings find the ones that died.
		HTTP2: &http.HTTP2Config{SendPingTimeout: 30 * time.Second, PingTimeout: 10 * time.Second},
	}
	return &apns{
		cfg:    cfg,
		client: &http.Client{Transport: transport, Timeout: apnsTimeout},
		urls:   map[string]string{"production": productionAPNs, "sandbox": sandboxAPNs},
		now:    now,
	}
}

// readAPNsKey reads the .p8 file Apple gives for a key: a P-256 private key in PKCS #8.
func readAPNsKey(path string) (*ecdsa.PrivateKey, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	block, _ := pem.Decode(data)
	if block == nil || block.Type != "PRIVATE KEY" {
		return nil, errors.New("not a .p8 file: no PRIVATE KEY block")
	}
	parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	key, ok := parsed.(*ecdsa.PrivateKey)
	if !ok || key.Curve != elliptic.P256() {
		return nil, errors.New("not an APNs key: it is not a P-256 key")
	}
	return key, nil
}

func (a *apns) send(ctx context.Context, req pushRequest) (result, string) {
	n := buildNotification(req.push, a.cfg.topic, a.now())
	token, err := a.providerToken()
	if err != nil {
		return failed, "provider token: " + err.Error()
	}
	ctx, cancel := context.WithTimeout(ctx, apnsTimeout)
	defer cancel()
	httpReq, err := http.NewRequestWithContext(
		ctx, http.MethodPost, a.urls[req.environment]+"/3/device/"+req.token, bytes.NewReader(n.payload))
	if err != nil {
		return failed, err.Error()
	}
	h := httpReq.Header
	h.Set("Authorization", "bearer "+token)
	h.Set("Content-Type", "application/json")
	h.Set("apns-push-type", n.pushType)
	h.Set("apns-topic", n.topic)
	h.Set("apns-priority", n.priority)
	h.Set("apns-expiration", strconv.FormatInt(n.expiration, 10))
	if n.collapseID != "" {
		h.Set("apns-collapse-id", n.collapseID)
	}
	resp, err := a.client.Do(httpReq)
	if err != nil {
		return failed, "unreachable: " + err.Error()
	}
	defer resp.Body.Close()
	var answer struct {
		Reason string `json:"reason"`
	}
	if resp.StatusCode != http.StatusOK {
		_ = json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&answer)
	}
	detail := fmt.Sprintf("%d %s", resp.StatusCode, answer.Reason)
	if id := resp.Header.Get("apns-id"); id != "" {
		detail += " " + id
	}
	switch {
	case resp.StatusCode == http.StatusOK:
		return delivered, detail
	// A token of an app that was deleted or of an activity that ended, one of another app or
	// environment, or no token at all: the host drops it, and the app sends its token again.
	case resp.StatusCode == http.StatusGone, answer.Reason == "BadDeviceToken",
		answer.Reason == "DeviceTokenNotForTopic":
		return unregistered, detail
	case resp.StatusCode == http.StatusTooManyRequests:
		return throttled, detail
	default:
		return failed, detail
	}
}

// providerToken is the JWT Apple checks each push with, made again every 40 minutes.
func (a *apns) providerToken() (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	now := a.now()
	if a.token != "" && now.Sub(a.tokenAt) < providerTokenAge {
		return a.token, nil
	}
	header, _ := json.Marshal(map[string]string{"alg": "ES256", "kid": a.cfg.keyID})
	claims, _ := json.Marshal(map[string]any{"iss": a.cfg.teamID, "iat": now.Unix()})
	input := base64.RawURLEncoding.EncodeToString(header) + "." + base64.RawURLEncoding.EncodeToString(claims)
	digest := sha256.Sum256([]byte(input))
	der, err := ecdsa.SignASN1(rand.Reader, a.cfg.key, digest[:])
	if err != nil {
		return "", err
	}
	// A JWS signature is r || s, each 32 bytes, not the DER of ECDSA.
	var sig struct{ R, S *big.Int }
	if _, err := asn1.Unmarshal(der, &sig); err != nil {
		return "", err
	}
	raw := make([]byte, 64)
	sig.R.FillBytes(raw[:32])
	sig.S.FillBytes(raw[32:])
	a.token = input + "." + base64.RawURLEncoding.EncodeToString(raw)
	a.tokenAt = now
	return a.token, nil
}

// notification is a push as Apple takes it.
type notification struct {
	pushType   string
	topic      string
	priority   string
	expiration int64 // seconds since the epoch
	collapseID string
	payload    []byte
}

type object = map[string]any

// buildNotification turns a host's push into Apple's. The envelope rides as is: an alert's and a
// background push's in "sealed" beside "aps", a Live Activity's state and attributes each in their
// own "sealed", as the app's WaitingRequestsAttributes reads them.
func buildNotification(p gatewayPush, topic string, now time.Time) notification {
	at := now.Unix()
	switch p.kind {
	case "alert":
		ttl := p.ttl
		if ttl == 0 {
			ttl = maxAlertTTL
		}
		// The notification service extension opens it, so it needs mutable-content; until then,
		// or when it cannot, the alert shows the app's fallback text.
		aps := object{
			"alert":           object{"title-loc-key": fallbackTitle, "loc-key": fallbackBody},
			"sound":           "default",
			"mutable-content": 1,
		}
		return notification{
			pushType: "alert", topic: topic, priority: "10", expiration: at + ttl, collapseID: p.collapse,
			payload: marshal(object{"aps": aps, "sealed": p.sealed}),
		}
	case "background":
		// Apple takes background pushes only at priority 5.
		return notification{
			pushType: "background", topic: topic, priority: "5", expiration: now.Add(quietTTL).Unix(),
			payload: marshal(object{"aps": object{"content-available": 1}, "sealed": p.sealed}),
		}
	default:
		// Apple orders a Live Activity's pushes by their timestamp, so it is this gateway's clock,
		// the same for every host, not the host's.
		aps := object{"timestamp": at, "event": p.event, "content-state": object{"sealed": p.sealed}}
		expiration := now.Add(quietTTL).Unix()
		switch p.event {
		case "start":
			aps["attributes-type"] = activityAttributes
			aps["attributes"] = object{"sealed": p.attributes}
			// Starting one by push takes an alert, which says no more than the fallback; the
			// notification that comes with it rings.
			aps["alert"] = object{"title": object{"loc-key": activityTitle}, "body": object{"loc-key": activityBody}}
		case "end":
			// As the app ends its own: gone at once.
			aps["dismissal-date"] = at
		}
		if p.staleAfter > 0 {
			aps["stale-date"] = at + p.staleAfter
			expiration = at + p.staleAfter
		}
		return notification{
			pushType: "liveactivity", topic: topic + ".push-type.liveactivity", priority: "10",
			expiration: expiration, payload: marshal(object{"aps": aps}),
		}
	}
}

func marshal(value object) []byte {
	data, err := json.Marshal(value)
	if err != nil {
		panic(err) // only maps of strings and numbers
	}
	return data
}

// dryRun checks everything and sends nothing, for a gateway without Apple's key.
type dryRun struct{}

func (dryRun) send(context.Context, pushRequest) (result, string) { return delivered, "dry run" }
