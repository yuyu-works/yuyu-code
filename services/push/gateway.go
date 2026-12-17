package main

import (
	"context"
	"crypto/ed25519"
	"errors"
	"io"
	"log/slog"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// Why the gateway refuses a push, as the hosts' PushRefusal names it, with its status.
const (
	refusedMalformed    = "malformed"    // 400
	refusedUnauthorized = "unauthorized" // 401: the key, the signature or the time
	refusedSignedOut    = "signed_out"   // 403: the access token is not a signed-in account's
	refusedUnregistered = "unregistered" // 410: Apple no longer takes the token
	refusedTooBig       = "too_big"      // 413
	refusedTooMany      = "too_many"     // 429
	refusedAPNs         = "apns"         // 502
	refusedUnavailable  = "unavailable"  // 503: the account service cannot tell now
)

// How long a host waits before it asks again while the account service or Apple cannot answer.
const (
	unavailableRetry = 30 * time.Second
	throttledRetry   = time.Minute
)

type accountChecker interface {
	accountOf(ctx context.Context, token string) (string, error)
}

// gateway serves POST /v1/push: it checks the host's key, signature and clock, the body, and the
// account behind the access token, holds each address, host and account to a rate, and hands the
// push to Apple. What a notification says stays sealed to the device.
type gateway struct {
	origins  []string
	accounts accountChecker
	apns     sender
	// By client address, host id and account id.
	addressLimit, hostLimit, accountLimit *limiter
	clientIPHeader                        string
	now                                   func() time.Time
	log                                   *slog.Logger
}

func newGateway(cfg config, accounts accountChecker, apns sender, now func() time.Time, log *slog.Logger) *gateway {
	return &gateway{
		origins:        cfg.origins,
		accounts:       accounts,
		apns:           apns,
		addressLimit:   newLimiter(10, 200, now),
		hostLimit:      newLimiter(1, 60, now),
		accountLimit:   newLimiter(2, 120, now),
		clientIPHeader: cfg.clientIPHeader,
		now:            now,
		log:            log,
	}
}

func (g *gateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case pushPath:
	case "/healthz":
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			answer(w, http.StatusMethodNotAllowed, `{"error":"method_not_allowed"}`)
			return
		}
		answer(w, http.StatusOK, `{"ok":true}`)
		return
	default:
		answer(w, http.StatusNotFound, `{"error":"not_found"}`)
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		answer(w, http.StatusMethodNotAllowed, `{"error":"method_not_allowed"}`)
		return
	}
	started := g.now()
	address := clientAddress(r, g.clientIPHeader)
	if wait := g.addressLimit.take(address); wait > 0 {
		// Unlogged: a flood would only flood the log.
		answerRefusal(w, http.StatusTooManyRequests, refusedTooMany, wait)
		return
	}
	if r.ContentLength > maxBody {
		g.refuse(w, http.StatusRequestEntityTooLarge, refusedTooBig, 0, "address", address)
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxBody))
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			g.refuse(w, http.StatusRequestEntityTooLarge, refusedTooBig, 0, "address", address)
		} else {
			g.refuse(w, http.StatusBadRequest, refusedMalformed, 0, "address", address)
		}
		return
	}
	accessToken, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok || accessToken == "" || strings.ContainsAny(accessToken, " \t") {
		g.refuse(w, http.StatusForbidden, refusedSignedOut, 0, "address", address)
		return
	}
	key, keyOK := headerBytes(r.Header.Get(hostKeyHeader), ed25519.PublicKeySize)
	signature, signatureOK := headerBytes(r.Header.Get(signatureHeader), ed25519.SignatureSize)
	if !keyOK || !signatureOK {
		g.refuse(w, http.StatusUnauthorized, refusedUnauthorized, 0, "address", address)
		return
	}
	host := hostID(key)
	if !g.signed(key, host, body, signature) {
		g.refuse(w, http.StatusUnauthorized, refusedUnauthorized, 0, "address", address, "host", host)
		return
	}
	req, ok := parseRequest(body)
	if !ok {
		g.refuse(w, http.StatusBadRequest, refusedMalformed, 0, "host", host)
		return
	}
	if skew := started.Sub(time.UnixMilli(req.time)); skew > maxClockSkew || skew < -maxClockSkew {
		g.refuse(w, http.StatusUnauthorized, refusedUnauthorized, 0, "host", host, "skew", skew.Round(time.Second))
		return
	}
	if wait := g.hostLimit.take(host); wait > 0 {
		g.refuse(w, http.StatusTooManyRequests, refusedTooMany, wait, "host", host)
		return
	}
	account, err := g.accounts.accountOf(r.Context(), accessToken)
	if errors.Is(err, errSignedOut) {
		g.refuse(w, http.StatusForbidden, refusedSignedOut, 0, "host", host)
		return
	}
	if err != nil {
		g.log.Warn("account check failed", "host", host, "err", err)
		g.refuse(w, http.StatusServiceUnavailable, refusedUnavailable, unavailableRetry, "host", host)
		return
	}
	if wait := g.accountLimit.take(account); wait > 0 {
		g.refuse(w, http.StatusTooManyRequests, refusedTooMany, wait, "host", host, "account", account)
		return
	}
	res, detail := g.apns.send(r.Context(), req)
	g.log.Info("push", "host", host, "account", account, "type", req.push.kind, "event", req.push.event,
		"environment", req.environment, "token", req.token[:8], "apns", detail,
		"ms", g.now().Sub(started).Milliseconds())
	switch res {
	case delivered:
		answer(w, http.StatusOK, `{}`)
	case unregistered:
		g.refuse(w, http.StatusGone, refusedUnregistered, 0, "host", host)
	case throttled:
		g.refuse(w, http.StatusTooManyRequests, refusedTooMany, throttledRetry, "host", host, "by", "apns")
	default:
		g.refuse(w, http.StatusBadGateway, refusedAPNs, 0, "host", host)
	}
}

// signed reports whether the host signed the body for one of this gateway's origins.
func (g *gateway) signed(key ed25519.PublicKey, host string, body, signature []byte) bool {
	for _, origin := range g.origins {
		if ed25519.Verify(key, signedText(origin, host, body), signature) {
			return true
		}
	}
	return false
}

// refuse answers {"error": reason}, with Retry-After for a wait, and logs why.
func (g *gateway) refuse(w http.ResponseWriter, status int, reason string, wait time.Duration, details ...any) {
	answerRefusal(w, status, reason, wait)
	g.log.Info("refused", append([]any{"reason", reason}, details...)...)
}

func answerRefusal(w http.ResponseWriter, status int, reason string, wait time.Duration) {
	if wait > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(int(math.Max(1, math.Ceil(wait.Seconds())))))
	}
	answer(w, status, `{"error":"`+reason+`"}`)
}

func answer(w http.ResponseWriter, status int, body string) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, body+"\n")
}
