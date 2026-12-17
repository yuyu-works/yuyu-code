package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

var testNow = time.UnixMilli(1762560000000)

func TestBuildNotification(t *testing.T) {
	const topic = "com.example.app"
	at := testNow.Unix()
	cases := []struct {
		name string
		push gatewayPush
		want notification
		json string
	}{
		{
			"alert",
			gatewayPush{kind: "alert", sealed: "AAAA", collapse: "tag", ttl: 600},
			notification{pushType: "alert", topic: topic, priority: "10", expiration: at + 600, collapseID: "tag"},
			`{"aps":{"alert":{"loc-key":"push.fallback.body","title-loc-key":"push.fallback.title"},"mutable-content":1,"sound":"default"},"sealed":"AAAA"}`,
		},
		{
			"alert without a ttl",
			gatewayPush{kind: "alert", sealed: "AAAA", collapse: "tag"},
			notification{pushType: "alert", topic: topic, priority: "10", expiration: at + maxAlertTTL, collapseID: "tag"},
			`{"aps":{"alert":{"loc-key":"push.fallback.body","title-loc-key":"push.fallback.title"},"mutable-content":1,"sound":"default"},"sealed":"AAAA"}`,
		},
		{
			"background",
			gatewayPush{kind: "background", sealed: "AAAA"},
			notification{pushType: "background", topic: topic, priority: "5", expiration: at + 3600},
			`{"aps":{"content-available":1},"sealed":"AAAA"}`,
		},
		{
			"activity start",
			gatewayPush{kind: "liveactivity", event: "start", sealed: "AAAA", attributes: "BBBB", staleAfter: 600},
			notification{pushType: "liveactivity", topic: topic + ".push-type.liveactivity", priority: "10", expiration: at + 600},
			`{"aps":{"alert":{"body":{"loc-key":"push.activity.body"},"title":{"loc-key":"push.activity.title"}},` +
				`"attributes":{"sealed":"BBBB"},"attributes-type":"WaitingRequestsAttributes","content-state":{"sealed":"AAAA"},` +
				`"event":"start","stale-date":1762560600,"timestamp":1762560000}}`,
		},
		{
			"activity update",
			gatewayPush{kind: "liveactivity", event: "update", sealed: "AAAA", staleAfter: 120},
			notification{pushType: "liveactivity", topic: topic + ".push-type.liveactivity", priority: "10", expiration: at + 120},
			`{"aps":{"content-state":{"sealed":"AAAA"},"event":"update","stale-date":1762560120,"timestamp":1762560000}}`,
		},
		{
			"activity end",
			gatewayPush{kind: "liveactivity", event: "end", sealed: "AAAA"},
			notification{pushType: "liveactivity", topic: topic + ".push-type.liveactivity", priority: "10", expiration: at + 3600},
			`{"aps":{"content-state":{"sealed":"AAAA"},"dismissal-date":1762560000,"event":"end","timestamp":1762560000}}`,
		},
	}
	for _, c := range cases {
		got := buildNotification(c.push, topic, testNow)
		if string(got.payload) != c.json {
			t.Errorf("%s payload:\n%s\nwant\n%s", c.name, got.payload, c.json)
		}
		if got.pushType != c.want.pushType || got.topic != c.want.topic || got.priority != c.want.priority ||
			got.expiration != c.want.expiration || got.collapseID != c.want.collapseID {
			got.payload = nil
			t.Errorf("%s: got %+v, want %+v", c.name, got, c.want)
		}
	}
}

func newTestKey(t *testing.T) *ecdsa.PrivateKey {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return key
}

// checkProviderToken checks a provider token as Apple does and returns its claims.
func checkProviderToken(t *testing.T, token string, key *ecdsa.PublicKey) map[string]any {
	t.Helper()
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		t.Fatalf("not a JWT: %q", token)
	}
	var header map[string]string
	var claims map[string]any
	for i, into := range []any{&header, &claims} {
		data, err := base64.RawURLEncoding.DecodeString(parts[i])
		if err != nil || json.Unmarshal(data, into) != nil {
			t.Fatalf("part %d does not read: %v", i, err)
		}
	}
	if header["alg"] != "ES256" || header["kid"] != "KEY1234567" {
		t.Fatalf("header %v", header)
	}
	signature, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || len(signature) != 64 {
		t.Fatalf("signature of %d bytes", len(signature))
	}
	digest := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	r, s := new(big.Int).SetBytes(signature[:32]), new(big.Int).SetBytes(signature[32:])
	if !ecdsa.Verify(key, digest[:], r, s) {
		t.Fatal("the provider token's signature does not check out")
	}
	return claims
}

func TestProviderToken(t *testing.T) {
	key := newTestKey(t)
	now := testNow
	a := newAPNs(apnsConfig{teamID: "TEAM123456", keyID: "KEY1234567", key: key, topic: "com.example.app"},
		func() time.Time { return now })
	first, err := a.providerToken()
	if err != nil {
		t.Fatal(err)
	}
	claims := checkProviderToken(t, first, &key.PublicKey)
	if claims["iss"] != "TEAM123456" || claims["iat"] != float64(testNow.Unix()) {
		t.Fatalf("claims %v", claims)
	}
	now = testNow.Add(39 * time.Minute)
	if again, _ := a.providerToken(); again != first {
		t.Error("a new token before 40 minutes")
	}
	now = testNow.Add(40 * time.Minute)
	if later, _ := a.providerToken(); later == first {
		t.Error("the same token after 40 minutes")
	} else if claims := checkProviderToken(t, later, &key.PublicKey); claims["iat"] != float64(now.Unix()) {
		t.Errorf("iat %v", claims["iat"])
	}
}

// fakeApple is Apple's push service over HTTP/2, answering each push with the next status.
type fakeApple struct {
	mu       sync.Mutex
	requests []*http.Request
	bodies   []string
	status   int
	reason   string
}

func (f *fakeApple) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	f.mu.Lock()
	defer f.mu.Unlock()
	f.requests = append(f.requests, r)
	f.bodies = append(f.bodies, string(body))
	w.Header().Set("apns-id", "11111111-2222-3333-4444-555555555555")
	if f.status == 0 || f.status == http.StatusOK {
		return
	}
	w.WriteHeader(f.status)
	_ = json.NewEncoder(w).Encode(map[string]string{"reason": f.reason})
}

func startApple(t *testing.T) (*apns, *fakeApple, *ecdsa.PrivateKey) {
	t.Helper()
	fake := &fakeApple{}
	server := httptest.NewUnstartedServer(fake)
	server.EnableHTTP2 = true
	server.StartTLS()
	t.Cleanup(server.Close)
	key := newTestKey(t)
	a := newAPNs(apnsConfig{teamID: "TEAM123456", keyID: "KEY1234567", key: key, topic: "com.example.app"},
		func() time.Time { return testNow })
	// The gateway's own transport, HTTP/2 only, trusting the test server's certificate.
	roots := x509.NewCertPool()
	roots.AddCert(server.Certificate())
	a.client.Transport.(*http.Transport).TLSClientConfig.RootCAs = roots
	a.urls = map[string]string{"production": server.URL + "/production", "sandbox": server.URL + "/sandbox"}
	return a, fake, key
}

func TestAPNsSend(t *testing.T) {
	a, fake, key := startApple(t)
	req := pushRequest{time: testNow.UnixMilli(), token: testToken, environment: "sandbox",
		push: gatewayPush{kind: "alert", sealed: "AAAA", collapse: "tag", ttl: 600}}
	res, detail := a.send(context.Background(), req)
	if res != delivered || !strings.HasPrefix(detail, "200") {
		t.Fatalf("result %v %q", res, detail)
	}
	r := fake.requests[0]
	if r.ProtoMajor != 2 {
		t.Errorf("sent over HTTP/%d", r.ProtoMajor)
	}
	if r.URL.Path != "/sandbox/3/device/"+testToken {
		t.Errorf("path %q", r.URL.Path)
	}
	want := map[string]string{
		"Apns-Push-Type":   "alert",
		"Apns-Topic":       "com.example.app",
		"Apns-Priority":    "10",
		"Apns-Expiration":  "1762560600",
		"Apns-Collapse-Id": "tag",
	}
	for name, value := range want {
		if got := r.Header.Get(name); got != value {
			t.Errorf("%s: %q, want %q", name, got, value)
		}
	}
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "bearer ")
	if !ok {
		t.Fatalf("authorization %q", r.Header.Get("Authorization"))
	}
	checkProviderToken(t, token, &key.PublicKey)
	if !strings.Contains(fake.bodies[0], `"sealed":"AAAA"`) {
		t.Errorf("body %s", fake.bodies[0])
	}

	activity := pushRequest{time: testNow.UnixMilli(), token: testToken, environment: "production",
		push: gatewayPush{kind: "liveactivity", event: "update", sealed: "AAAA", staleAfter: 60}}
	if res, _ := a.send(context.Background(), activity); res != delivered {
		t.Fatalf("activity result %v", res)
	}
	r = fake.requests[1]
	if r.URL.Path != "/production/3/device/"+testToken || r.Header.Get("Apns-Topic") != "com.example.app.push-type.liveactivity" ||
		r.Header.Get("Apns-Collapse-Id") != "" {
		t.Errorf("activity sent to %q with topic %q", r.URL.Path, r.Header.Get("Apns-Topic"))
	}
}

func TestAPNsResults(t *testing.T) {
	cases := []struct {
		status int
		reason string
		want   result
	}{
		{http.StatusGone, "Unregistered", unregistered},
		{http.StatusGone, "ExpiredToken", unregistered},
		{http.StatusBadRequest, "BadDeviceToken", unregistered},
		{http.StatusBadRequest, "DeviceTokenNotForTopic", unregistered},
		{http.StatusTooManyRequests, "TooManyRequests", throttled},
		{http.StatusBadRequest, "BadCollapseId", failed},
		{http.StatusRequestEntityTooLarge, "PayloadTooLarge", failed},
		{http.StatusForbidden, "InvalidProviderToken", failed},
		{http.StatusInternalServerError, "InternalServerError", failed},
		{http.StatusServiceUnavailable, "ServiceUnavailable", failed},
	}
	a, fake, _ := startApple(t)
	req := pushRequest{time: testNow.UnixMilli(), token: testToken, environment: "sandbox",
		push: gatewayPush{kind: "background", sealed: "AAAA"}}
	for _, c := range cases {
		fake.mu.Lock()
		fake.status, fake.reason = c.status, c.reason
		fake.mu.Unlock()
		if res, detail := a.send(context.Background(), req); res != c.want || !strings.Contains(detail, c.reason) {
			t.Errorf("%d %s: result %v %q, want %v", c.status, c.reason, res, detail, c.want)
		}
	}
}

func TestAPNsUnreachable(t *testing.T) {
	a, _, _ := startApple(t)
	a.urls = map[string]string{"sandbox": "https://127.0.0.1:1"}
	req := pushRequest{token: testToken, environment: "sandbox", push: gatewayPush{kind: "background", sealed: "AAAA"}}
	if res, detail := a.send(context.Background(), req); res != failed || !strings.HasPrefix(detail, "unreachable") {
		t.Fatalf("result %v %q", res, detail)
	}
}

func writePEM(t *testing.T, blockType string, der []byte) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "AuthKey.p8")
	if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: blockType, Bytes: der}), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestReadAPNsKey(t *testing.T) {
	key := newTestKey(t)
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	read, err := readAPNsKey(writePEM(t, "PRIVATE KEY", der))
	if err != nil || !read.Equal(key) {
		t.Fatalf("read %v, %v", read, err)
	}
	if _, err := readAPNsKey(writePEM(t, "EC PRIVATE KEY", der)); err == nil {
		t.Error("a block that is not PKCS #8 taken")
	}
	p384, _ := ecdsa.GenerateKey(elliptic.P384(), rand.Reader)
	der384, _ := x509.MarshalPKCS8PrivateKey(p384)
	if _, err := readAPNsKey(writePEM(t, "PRIVATE KEY", der384)); err == nil {
		t.Error("a P-384 key taken")
	}
	rsaKey, _ := rsa.GenerateKey(rand.Reader, 2048)
	derRSA, _ := x509.MarshalPKCS8PrivateKey(rsaKey)
	if _, err := readAPNsKey(writePEM(t, "PRIVATE KEY", derRSA)); err == nil {
		t.Error("an RSA key taken")
	}
	if _, err := readAPNsKey(filepath.Join(t.TempDir(), "missing.p8")); err == nil {
		t.Error("a missing file taken")
	}
}
