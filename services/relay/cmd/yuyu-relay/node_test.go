package main

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/config"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/tokencheck"
	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

func signRelayToken(t *testing.T, key ed25519.PrivateKey, prefix, context, node string) string {
	t.Helper()
	now := time.Now()
	claims := map[string]any{"k": "k1", "a": "account", "f": "device", "i": now.UnixMilli(), "e": now.Add(time.Hour).UnixMilli()}
	if node != "" {
		claims["n"] = node
	}
	raw, err := json.Marshal(claims)
	if err != nil {
		t.Fatal(err)
	}
	payload := relay.Encode(raw)
	return prefix + payload + "." + relay.Encode(ed25519.Sign(key, []byte(context+payload)))
}

func TestN03MainRelayWebhooksTakeAccountTokensOnly(t *testing.T) {
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	account := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Header.Get("Authorization") != "Bearer account-token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Write([]byte(`{"accountId":"account"}`))
	}))
	defer account.Close()
	keys, _ := json.Marshal(map[string]string{"k1": relay.Encode(public)})
	env := map[string]string{
		"KETTU_RELAY_DATA": t.TempDir(), "KETTU_RELAY_WEB": "off", "KETTU_RELAY_REGIONS": "on",
		"KETTU_RELAY_TOKEN_KEYS": string(keys), "KETTU_RELAY_VERIFY_URL": account.URL,
	}
	cfg, err := config.Parse(func(name string) string { return env[name] })
	if err != nil {
		t.Fatal(err)
	}
	rt, err := newRelayRuntime(cfg, nil, nil, "test")
	if err != nil {
		t.Fatal(err)
	}
	defer rt.webhooks.Close()
	srv := httptest.NewServer(rt.handler)
	defer srv.Close()

	kr1 := signRelayToken(t, private, tokencheck.RelayTokenPrefix, tokencheck.RelayTokenContext, "")
	kr2 := signRelayToken(t, private, tokencheck.NodeTokenPrefix, tokencheck.NodeTokenContext, "jp-1")
	ws := "ws" + strings.TrimPrefix(srv.URL, "http")
	for token, want := range map[string]int{kr1: 401, kr2: 401, "account-token": 101} {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		conn, res, err := websocket.Dial(ctx, ws+"/v1/host?hostId=wh-0123456789abcdef", &websocket.DialOptions{
			HTTPHeader: http.Header{"Authorization": {"Bearer " + token}},
		})
		cancel()
		if res == nil || res.StatusCode != want {
			t.Errorf("webhooks with %.4s: %v %v, want %d", token, res, err, want)
		}
		if conn != nil {
			conn.CloseNow()
		}
	}
	// The relay's own sockets still take kr1.
	dialTestHost(t, srv, kr1, nil)
	for token, want := range map[string]int{kr1: 200, kr2: 401} {
		req, _ := http.NewRequest(http.MethodGet, srv.URL+"/v1/hosts", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		res, err := srv.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != want {
			t.Errorf("hosts with %.4s: %d, want %d", token, res.StatusCode, want)
		}
	}

	res, err := http.Get(srv.URL + "/v1")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var info relay.Info
	if json.NewDecoder(res.Body).Decode(&info) != nil || !slices.Contains(info.Features, relay.FeatureRegions) || slices.Contains(info.Features, "reports") {
		t.Errorf("features %v", info.Features)
	}
}

func TestMainRelayRevocations(t *testing.T) {
	public, key, _ := ed25519.GenerateKey(nil)
	// Try another audience, a forged signature, a valid update and a stale nonce.
	var calls atomic.Int32
	var previous atomic.Value
	account := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Relay-Verify-Secret") != "test-secret" {
			w.WriteHeader(403)
			return
		}
		if r.Header.Get("Authorization") == "Bearer account-token" {
			w.Write([]byte(`{"accountId":"account","familyId":"device"}`))
			return
		}
		if r.Header.Get("Authorization") == "Bearer other-token" {
			w.Write([]byte(`{"accountId":"account","familyId":"other"}`))
			return
		}
		nonce := r.Header.Get("X-Relay-Revocations")
		if nonce == "" || r.Header.Get("Authorization") != "" {
			w.WriteHeader(400)
			return
		}
		region := "main"
		call := calls.Add(1)
		switch call {
		case 1:
			region = "other"
		case 3:
			previous.Store(nonce)
		case 4:
			nonce = previous.Load().(string)
		}
		families := []string{"device"}
		if call >= 4 {
			families = []string{}
		}
		sig := ed25519.Sign(key, tokencheck.RevocationMessage(region, nonce, families))
		if call == 2 {
			sig[0] ^= 1
		}
		if call == 5 {
			// Valid JSON outside the byte budget must not clear the prior snapshot.
			w.Write([]byte(strings.Repeat(" ", tokencheck.MaxRevocationResponse)))
		}
		json.NewEncoder(w).Encode(map[string]any{"revocations": map[string]any{
			"key": "k1", "families": families, "signature": relay.Encode(sig),
		}})
	}))
	defer account.Close()
	keys, _ := json.Marshal(map[string]string{"k1": relay.Encode(public)})
	env := map[string]string{
		"KETTU_RELAY_DATA": t.TempDir(), "KETTU_RELAY_WEB": "off", "KETTU_RELAY_TOKEN_KEYS": string(keys),
		"KETTU_RELAY_VERIFY_URL": account.URL, "KETTU_RELAY_VERIFY_SECRET": "test-secret",
	}
	cfg, err := config.Parse(func(name string) string { return env[name] })
	if err != nil {
		t.Fatal(err)
	}
	rt, err := newRelayRuntime(cfg, nil, nil, "test")
	if err != nil {
		t.Fatal(err)
	}
	defer rt.webhooks.Close()
	srv := httptest.NewServer(rt.handler)
	defer srv.Close()
	kr1 := signRelayToken(t, key, tokencheck.RelayTokenPrefix, tokencheck.RelayTokenContext, "")
	host, hostID := dialTestHost(t, srv, kr1, nil)
	cached, _ := dialTestHost(t, srv, "account-token", nil)
	survivor, survivorID := dialTestHost(t, srv, "other-token", nil)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	join := func(host *websocket.Conn, id, token string) *websocket.Conn {
		t.Helper()
		dial := func(path string) *websocket.Conn {
			t.Helper()
			conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http")+"/v1/hosts/"+id+path, nil)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { conn.CloseNow() })
			return conn
		}
		device := dial("/connect")
		if err := wsjson.Write(ctx, device, map[string]string{"type": "connect", "token": token}); err != nil {
			t.Fatal(err)
		}
		var incoming struct{ Token string }
		if err := wsjson.Read(ctx, host, &incoming); err != nil {
			t.Fatal(err)
		}
		dial("/accept/" + incoming.Token)
		if _, got, err := device.Read(ctx); err != nil || string(got) != `{"type":"joined"}` {
			t.Fatalf("device did not join: %q %v", got, err)
		}
		return device
	}
	peer := join(host, hostID, "other-token")
	device := join(survivor, survivorID, "account-token")
	both := join(host, hostID, "account-token")
	hook, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http")+"/v1/host?hostId=wh-0123456789abcdef", &websocket.DialOptions{
		HTTPHeader: http.Header{"Authorization": {"Bearer account-token"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer hook.CloseNow()
	if _, _, err := hook.Read(ctx); err != nil {
		t.Fatal(err)
	}
	if rt.fetchRevocations(ctx) || rt.tokens.Revoked("device") {
		t.Fatal("accepted another audience")
	}
	if rt.fetchRevocations(ctx) || rt.tokens.Revoked("device") {
		t.Fatal("accepted forged signature")
	}
	if !rt.fetchRevocations(ctx) {
		t.Fatal("rejected valid response")
	}
	for _, c := range []*websocket.Conn{host, cached, hook} {
		if _, _, err := c.Read(ctx); websocket.CloseStatus(err) != 4401 {
			t.Fatalf("revoked socket: %v", err)
		}
	}
	if _, _, err := peer.Read(ctx); websocket.CloseStatus(err) != relay.CloseOffline {
		t.Errorf("only the host was revoked: got %v, want offline", err)
	}
	if _, _, err := device.Read(ctx); websocket.CloseStatus(err) != relay.CloseForbidden {
		t.Errorf("only the device was revoked: got %v, want forbidden", err)
	}
	if _, _, err := both.Read(ctx); websocket.CloseStatus(err) != relay.CloseForbidden {
		t.Errorf("both logins were revoked: got %v, want forbidden", err)
	}
	if rt.fetchRevocations(ctx) {
		t.Fatal("accepted stale nonce")
	}
	if rt.fetchRevocations(ctx) || !rt.tokens.Revoked("device") {
		t.Fatal("accepted oversized response or lost the previous snapshot")
	}
	if err := survivor.Write(ctx, websocket.MessageText, []byte(relay.Ping)); err != nil {
		t.Fatal(err)
	}
	if _, pong, err := survivor.Read(ctx); err != nil || string(pong) != relay.Pong {
		t.Fatalf("other login on the same account: %v", err)
	}
	for _, tok := range []string{kr1, "account-token"} {
		g, err := rt.tokens.Verify(ctx, tok)
		if err != nil || rt.tokens.Good(g) {
			t.Fatal("reused revoked credential")
		}
	}
}
