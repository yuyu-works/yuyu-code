package main

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/config"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/tokencheck"
	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

// With a sync socket the public port has no sync store, and neither an account token nor a
// relay token opens the socket's.
func TestSyncSocketIsTheOnlyWayIn(t *testing.T) {
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	sign := func(prefix, context string, life time.Duration) string {
		now := time.Now()
		claims := map[string]any{"k": "k1", "a": "account", "f": "device", "i": now.UnixMilli(), "e": now.Add(life).UnixMilli()}
		if prefix == tokencheck.SyncTokenPrefix {
			claims["q"], claims["o"] = 1<<30, "rw"
		}
		raw, err := json.Marshal(claims)
		if err != nil {
			t.Fatal(err)
		}
		payload := relay.Encode(raw)
		return prefix + payload + "." + relay.Encode(ed25519.Sign(private, []byte(context+payload)))
	}
	relayToken := sign(tokencheck.RelayTokenPrefix, tokencheck.RelayTokenContext, time.Hour)
	syncToken := sign(tokencheck.SyncTokenPrefix, tokencheck.SyncTokenContext, 30*time.Second)

	// macOS allows socket paths of 104 bytes, fewer than t.TempDir may take.
	dir, err := os.MkdirTemp("/tmp", "yuyu-relay-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	socket := filepath.Join(dir, "relay.sock")
	keys, _ := json.Marshal(map[string]string{"k1": relay.Encode(public)})
	env := map[string]string{
		"KETTU_RELAY_DATA": filepath.Join(dir, "data"), "KETTU_RELAY_TOKEN_KEYS": string(keys),
		"KETTU_RELAY_SYNC_SOCKET": socket, "KETTU_RELAY_SYNC_MIN_FREE": "1B", "KETTU_RELAY_WEB": "off",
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

	get := func(client *http.Client, url, token string) (int, string) {
		t.Helper()
		req, _ := http.NewRequest(http.MethodGet, url, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		body, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(body)
	}
	port := httptest.NewServer(rt.handler)
	defer port.Close()
	for _, token := range []string{relayToken, syncToken} {
		if status, _ := get(port.Client(), port.URL+"/v1/sync/status", token); status != http.StatusNotFound {
			t.Errorf("the public port answers sync with %d", status)
		}
	}
	_, body := get(port.Client(), port.URL+"/v1", relayToken)
	var info relay.Info
	if json.Unmarshal([]byte(body), &info) != nil || slices.Contains(info.Features, relay.FeatureSync) {
		t.Errorf("the public port offers sync: %s", body)
	}

	quiet := log.New(io.Discard, "", 0)
	client := &http.Client{Transport: &http.Transport{DisableKeepAlives: true, DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", socket)
	}}}
	serve := func() *http.Server {
		t.Helper()
		listener, err := listenSyncSocket(socket)
		if err != nil {
			t.Fatal(err)
		}
		// A killed relay leaves its socket file behind.
		listener.(*net.UnixListener).SetUnlinkOnClose(false)
		server := syncServer(rt.vault, quiet)
		go server.Serve(listener)
		return server
	}
	server := serve()
	if info, err := os.Stat(socket); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("socket mode %v %v", info, err)
	}
	for token, want := range map[string]int{syncToken: 200, relayToken: 401, "yca_" + strings.Repeat("a", 43): 401} {
		if status, _ := get(client, "http://relay/v1/sync/status", token); status != want {
			t.Errorf("the socket answers %d, want %d", status, want)
		}
	}
	if _, err := listenSyncSocket(socket); err == nil {
		t.Fatal("a second relay took the socket over")
	}
	server.Close()
	if _, err := os.Stat(socket); err != nil {
		t.Fatal(err)
	}
	defer serve().Close()
	if status, _ := get(client, "http://relay/v1/sync/status", syncToken); status != 200 {
		t.Errorf("after a restart the socket answers %d", status)
	}

	plain := filepath.Join(dir, "plain")
	if err := os.WriteFile(plain, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := listenSyncSocket(plain); err == nil {
		t.Fatal("a plain file was replaced")
	}
}
