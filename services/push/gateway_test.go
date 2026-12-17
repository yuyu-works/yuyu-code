package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

const testOrigin = "https://push.example.com"

// fakeAccounts maps access tokens to accounts: a token it lacks is signed out, and one it maps
// to "" finds the account service down.
type fakeAccounts map[string]string

func (f fakeAccounts) accountOf(_ context.Context, token string) (string, error) {
	id, ok := f[token]
	switch {
	case !ok:
		return "", errSignedOut
	case id == "":
		return "", errors.New("the account service is down")
	}
	return id, nil
}

type fakeSender struct {
	mu     sync.Mutex
	sent   []pushRequest
	result result
}

func (f *fakeSender) send(_ context.Context, req pushRequest) (result, string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sent = append(f.sent, req)
	return f.result, "test"
}

type testGateway struct {
	*gateway
	apple *fakeSender
	now   *time.Time
}

func newTestGateway(origins ...string) testGateway {
	if len(origins) == 0 {
		origins = []string{testOrigin}
	}
	now := testNow
	apple := &fakeSender{}
	g := newGateway(config{origins: origins}, fakeAccounts{"yca_good": "acct-1", "yca_down": ""}, apple,
		func() time.Time { return now }, slog.New(slog.NewTextHandler(io.Discard, nil)))
	return testGateway{gateway: g, apple: apple, now: &now}
}

type testHost struct {
	key ed25519.PrivateKey
	id  string
}

func newTestHost(t *testing.T) testHost {
	t.Helper()
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return testHost{key: private, id: hostID(public)}
}

// request is a push as the host posts it, signed for origin.
func (h testHost) request(origin, body, accessToken string) *http.Request {
	r := httptest.NewRequest(http.MethodPost, pushPath, strings.NewReader(body))
	r.RemoteAddr = "192.0.2.1:40000"
	r.Header.Set("Authorization", "Bearer "+accessToken)
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set(hostKeyHeader, base64.RawURLEncoding.EncodeToString(h.key.Public().(ed25519.PublicKey)))
	signature := ed25519.Sign(h.key, signedText(origin, h.id, []byte(body)))
	r.Header.Set(signatureHeader, base64.RawURLEncoding.EncodeToString(signature))
	return r
}

func alertBody(at time.Time) string {
	return fmt.Sprintf(`{"time":%d,"token":"%s","environment":"sandbox","push":{"type":"alert","sealed":"AAAA","collapse":"tag","ttl":600}}`,
		at.UnixMilli(), testToken)
}

func serve(g http.Handler, r *http.Request) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	g.ServeHTTP(w, r)
	return w
}

func expect(t *testing.T, w *httptest.ResponseRecorder, status int, body string) {
	t.Helper()
	if w.Code != status || strings.TrimSpace(w.Body.String()) != body {
		t.Fatalf("answered %d %s, want %d %s", w.Code, strings.TrimSpace(w.Body.String()), status, body)
	}
}

func TestGatewayTakesTheHostsVector(t *testing.T) {
	v := readVectors(t)
	g := newTestGateway(v.Request.Origin)
	*g.now = time.UnixMilli(1762560000000)
	r := httptest.NewRequest(http.MethodPost, pushPath, strings.NewReader(v.Request.Body))
	r.Header.Set("Authorization", "Bearer yca_good")
	r.Header.Set(hostKeyHeader, v.Keys.HostPublicKey)
	r.Header.Set(signatureHeader, v.Request.Signature)
	expect(t, serve(g, r), http.StatusOK, `{}`)
	if len(g.apple.sent) != 1 || g.apple.sent[0].push.kind != "alert" {
		t.Fatalf("sent %+v", g.apple.sent)
	}
}

func TestGatewaySends(t *testing.T) {
	g := newTestGateway("http://127.0.0.1:18461", testOrigin)
	host := newTestHost(t)
	expect(t, serve(g, host.request(testOrigin, alertBody(testNow), "yca_good")), http.StatusOK, `{}`)
	if len(g.apple.sent) != 1 {
		t.Fatalf("sent %d", len(g.apple.sent))
	}
	sent := g.apple.sent[0]
	if sent.token != testToken || sent.environment != "sandbox" || sent.push.collapse != "tag" || sent.push.ttl != 600 {
		t.Fatalf("sent %+v", sent)
	}
}

func TestGatewayRefuses(t *testing.T) {
	host := newTestHost(t)
	other := newTestHost(t)
	body := alertBody(testNow)
	cases := []struct {
		name   string
		build  func() *http.Request
		status int
		reason string
	}{
		{"another origin", func() *http.Request { return host.request("https://push.other.example", body, "yca_good") },
			http.StatusUnauthorized, "unauthorized"},
		{"another host's key", func() *http.Request {
			r := host.request(testOrigin, body, "yca_good")
			r.Header.Set(hostKeyHeader, base64.RawURLEncoding.EncodeToString(other.key.Public().(ed25519.PublicKey)))
			return r
		}, http.StatusUnauthorized, "unauthorized"},
		{"a body it did not sign", func() *http.Request {
			r := host.request(testOrigin, body, "yca_good")
			r.Body = io.NopCloser(strings.NewReader(strings.Replace(body, "sandbox", "production", 1)))
			r.ContentLength = -1
			return r
		}, http.StatusUnauthorized, "unauthorized"},
		{"no key", func() *http.Request {
			r := host.request(testOrigin, body, "yca_good")
			r.Header.Del(hostKeyHeader)
			return r
		}, http.StatusUnauthorized, "unauthorized"},
		{"a short signature", func() *http.Request {
			r := host.request(testOrigin, body, "yca_good")
			r.Header.Set(signatureHeader, "AAAA")
			return r
		}, http.StatusUnauthorized, "unauthorized"},
		{"six minutes slow", func() *http.Request {
			return host.request(testOrigin, alertBody(testNow.Add(-6*time.Minute)), "yca_good")
		}, http.StatusUnauthorized, "unauthorized"},
		{"six minutes fast", func() *http.Request {
			return host.request(testOrigin, alertBody(testNow.Add(6*time.Minute)), "yca_good")
		}, http.StatusUnauthorized, "unauthorized"},
		{"a body that is not one", func() *http.Request {
			return host.request(testOrigin, `{"time":1762560000000,"token":"a1"}`, "yca_good")
		}, http.StatusBadRequest, "malformed"},
		{"too big", func() *http.Request {
			return host.request(testOrigin, body[:len(body)-1]+`,"pad":"`+strings.Repeat("x", maxBody)+`"}`, "yca_good")
		}, http.StatusRequestEntityTooLarge, "too_big"},
		{"too big without a length", func() *http.Request {
			r := host.request(testOrigin, body[:len(body)-1]+`,"pad":"`+strings.Repeat("x", maxBody)+`"}`, "yca_good")
			r.ContentLength = -1
			return r
		}, http.StatusRequestEntityTooLarge, "too_big"},
		{"no access token", func() *http.Request {
			r := host.request(testOrigin, body, "yca_good")
			r.Header.Del("Authorization")
			return r
		}, http.StatusForbidden, "signed_out"},
		{"a signed-out account", func() *http.Request { return host.request(testOrigin, body, "yca_gone") },
			http.StatusForbidden, "signed_out"},
		{"the account service down", func() *http.Request { return host.request(testOrigin, body, "yca_down") },
			http.StatusServiceUnavailable, "unavailable"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			g := newTestGateway()
			w := serve(g, c.build())
			expect(t, w, c.status, `{"error":"`+c.reason+`"}`)
			if len(g.apple.sent) != 0 {
				t.Fatal("sent a refused push")
			}
			if c.status == http.StatusServiceUnavailable && w.Header().Get("Retry-After") != "30" {
				t.Fatalf("Retry-After %q", w.Header().Get("Retry-After"))
			}
		})
	}
}

func TestGatewayPassesAppleOn(t *testing.T) {
	cases := []struct {
		result     result
		status     int
		body       string
		retryAfter string
	}{
		{unregistered, http.StatusGone, `{"error":"unregistered"}`, ""},
		{throttled, http.StatusTooManyRequests, `{"error":"too_many"}`, "60"},
		{failed, http.StatusBadGateway, `{"error":"apns"}`, ""},
	}
	host := newTestHost(t)
	for _, c := range cases {
		g := newTestGateway()
		g.apple.result = c.result
		w := serve(g, host.request(testOrigin, alertBody(testNow), "yca_good"))
		expect(t, w, c.status, c.body)
		if got := w.Header().Get("Retry-After"); got != c.retryAfter {
			t.Errorf("%d: Retry-After %q", c.status, got)
		}
	}
}

func TestGatewayLimits(t *testing.T) {
	g := newTestGateway()
	host := newTestHost(t)
	for i := range 60 {
		if w := serve(g, host.request(testOrigin, alertBody(*g.now), "yca_good")); w.Code != http.StatusOK {
			t.Fatalf("push %d answered %d within the host's burst", i, w.Code)
		}
	}
	w := serve(g, host.request(testOrigin, alertBody(*g.now), "yca_good"))
	expect(t, w, http.StatusTooManyRequests, `{"error":"too_many"}`)
	if w.Header().Get("Retry-After") != "1" {
		t.Fatalf("Retry-After %q", w.Header().Get("Retry-After"))
	}
	// Another host of the same account goes on, until the account's own limit.
	second := newTestHost(t)
	for i := range 60 {
		if w := serve(g, second.request(testOrigin, alertBody(*g.now), "yca_good")); w.Code != http.StatusOK {
			t.Fatalf("second host's push %d answered %d", i, w.Code)
		}
	}
	third := newTestHost(t)
	expect(t, serve(g, third.request(testOrigin, alertBody(*g.now), "yca_good")), http.StatusTooManyRequests, `{"error":"too_many"}`)
	*g.now = g.now.Add(time.Second)
	expect(t, serve(g, third.request(testOrigin, alertBody(*g.now), "yca_good")), http.StatusOK, `{}`)
}

func TestGatewayLimitsAddresses(t *testing.T) {
	g := newTestGateway()
	host := newTestHost(t)
	// Requests that never get past the signature count against their address too.
	for range 200 {
		r := host.request("https://push.other.example", alertBody(*g.now), "yca_good")
		if w := serve(g, r); w.Code != http.StatusUnauthorized {
			t.Fatalf("answered %d", w.Code)
		}
	}
	expect(t, serve(g, host.request(testOrigin, alertBody(*g.now), "yca_good")), http.StatusTooManyRequests, `{"error":"too_many"}`)
	r := host.request(testOrigin, alertBody(*g.now), "yca_good")
	r.RemoteAddr = "198.51.100.9:1"
	expect(t, serve(g, r), http.StatusOK, `{}`)
}

func TestGatewayOtherPaths(t *testing.T) {
	g := newTestGateway()
	expect(t, serve(g, httptest.NewRequest(http.MethodGet, "/healthz", nil)), http.StatusOK, `{"ok":true}`)
	expect(t, serve(g, httptest.NewRequest(http.MethodGet, "/", nil)), http.StatusNotFound, `{"error":"not_found"}`)
	w := serve(g, httptest.NewRequest(http.MethodGet, pushPath, nil))
	expect(t, w, http.StatusMethodNotAllowed, `{"error":"method_not_allowed"}`)
	if w.Header().Get("Allow") != "POST" {
		t.Fatalf("Allow %q", w.Header().Get("Allow"))
	}
}
