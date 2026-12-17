package main

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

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
