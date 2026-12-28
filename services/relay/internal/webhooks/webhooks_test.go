package webhooks

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

type fakeAuth struct {
	mu     sync.Mutex
	tokens map[string]Identity
	minGen uint64
}

func (a *fakeAuth) Authenticate(_ context.Context, cred string) (Identity, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	id, ok := a.tokens[cred]
	if !ok {
		return Identity{}, ErrUnauthorized
	}
	return id, nil
}

func (a *fakeAuth) IsStale(id Identity) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return id.Generation < a.minGen
}

func dialWebhookHost(t *testing.T, srv *httptest.Server, path, hostID, bearer string) *websocket.Conn {
	t.Helper()
	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + path + "?hostId=" + hostID
	var opts *websocket.DialOptions
	if bearer != "" {
		opts = &websocket.DialOptions{
			HTTPHeader: http.Header{"Authorization": {"Bearer " + bearer}},
		}
	}
	conn, _, err := websocket.Dial(context.Background(), wsURL, opts)
	if err != nil {
		t.Fatalf("dial %s: %v", wsURL, err)
	}
	t.Cleanup(func() { conn.CloseNow() })
	return conn
}

func readJSON(t *testing.T, ctx context.Context, conn *websocket.Conn) map[string]any {
	t.Helper()
	_, raw, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read ws: %v", err)
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("unmarshal %s: %v", raw, err)
	}
	return out
}

func writeJSONFrame(t *testing.T, ctx context.Context, conn *websocket.Conn, v any) {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	if err := conn.Write(ctx, websocket.MessageText, b); err != nil {
		t.Fatalf("write ws: %v", err)
	}
}

func TestWebhookSignatureHeadersSurviveHeaderLimit(t *testing.T) {
	headers := make(http.Header)
	for i := 0; i < MaxHeaders; i++ {
		headers.Set(fmt.Sprintf("X-Extra-%d", i), "extra")
	}
	for _, prefix := range []string{"X-Yuyu-", "X-Kettu-"} {
		headers.Set(prefix+"Timestamp", "1800000000")
		headers.Set(prefix+"Signature", "sha256=test")
	}
	got := pickWebhookHeaders(headers)
	for _, prefix := range []string{"x-yuyu-", "x-kettu-"} {
		if got[prefix+"timestamp"] != "1800000000" || got[prefix+"signature"] != "sha256=test" {
			t.Errorf("lost %s signature headers at the header limit", prefix)
		}
	}
}

func TestWebhookForwardRoundtripAndHeaderFiltering(t *testing.T) {
	auth := &fakeAuth{
		tokens: map[string]Identity{
			"krk_secret": {Owner: "default", Generation: 1},
		},
	}
	storePath := filepath.Join(t.TempDir(), "webhooks.json")
	gw, err := New(Options{
		Auth:        auth,
		StorePath:   storePath,
		AckTimeout:  3 * time.Second,
		GracePeriod: 2 * time.Second,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer gw.Close()

	srv := httptest.NewServer(gw)
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	hostID := "wh-0123456789abcdef0123456789abcdef"
	entryID := "entry_0123456789abcdef"

	conn := dialWebhookHost(t, srv, "/v1/host", hostID, "krk_secret")
	welcome := readJSON(t, ctx, conn)
	if welcome["type"] != "welcome" || welcome["hostId"] != hostID {
		t.Fatalf("unexpected welcome: %v", welcome)
	}

	writeJSONFrame(t, ctx, conn, map[string]any{"type": "hello", "hostId": hostID, "bots": []any{}})
	writeJSONFrame(t, ctx, conn, map[string]any{"type": "webhooks", "entryIds": []string{entryID}})
	reg := readJSON(t, ctx, conn)
	if reg["type"] != "webhooks_result" {
		t.Fatalf("expected webhooks_result, got %v", reg)
	}

	// Host echo loop that checks received payload and replies accepted.
	received := make(chan map[string]any, 1)
	go func() {
		msg := readJSON(t, ctx, conn)
		received <- msg
		writeJSONFrame(t, ctx, conn, map[string]any{
			"type":       "webhook_ack",
			"deliveryId": msg["deliveryId"],
			"status":     "accepted",
		})
	}()

	body := []byte(`{"event":"push","branch":"dev"}`)
	req, err := http.NewRequest(http.MethodPost, srv.URL+"/hooks/"+entryID+"?env=prod&token=abc", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Codeup-Token", "static-secret")
	req.Header.Set("X-Custom-Header", "hello")
	req.Header.Set("Cookie", "session=should-strip")
	req.Header.Set("CF-Connecting-IP", "1.2.3.4")
	req.Header.Set("X-Forwarded-For", "5.6.7.8")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusAccepted {
		rawResp, _ := io.ReadAll(resp.Body)
		t.Fatalf("expected 202, got %d: %s", resp.StatusCode, rawResp)
	}

	var respBody map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&respBody); err != nil {
		t.Fatal(err)
	}
	if respBody["ok"] != true {
		t.Fatalf("unexpected response body: %v", respBody)
	}

	frame := <-received
	if frame["type"] != "webhook" || frame["entryId"] != entryID || frame["method"] != "POST" {
		t.Fatalf("unexpected webhook frame: %v", frame)
	}
	if frame["query"] != "env=prod&token=abc" {
		t.Fatalf("unexpected query: %v", frame["query"])
	}
	decoded, err := base64.StdEncoding.DecodeString(frame["bodyBase64"].(string))
	if err != nil || !bytes.Equal(decoded, body) {
		t.Fatalf("decoded body mismatch: %q (%v)", decoded, err)
	}
	hdrs := frame["headers"].(map[string]any)
	if hdrs["x-codeup-token"] != "static-secret" || hdrs["x-custom-header"] != "hello" {
		t.Fatalf("missing expected headers: %v", hdrs)
	}
	for _, stripped := range []string{"cookie", "cf-connecting-ip", "x-forwarded-for", "host"} {
		if _, found := hdrs[stripped]; found {
			t.Fatalf("expected header %q to be stripped, got %v", stripped, hdrs)
		}
	}
}

func TestWebhookFirstFrameAuthAndMultiTenantIsolation(t *testing.T) {
	auth := &fakeAuth{
		tokens: map[string]Identity{
			"tok-alice": {Owner: "acc-alice"},
			"tok-bob":   {Owner: "acc-bob"},
		},
	}
	gw, err := New(Options{Auth: auth, AckTimeout: 2 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	defer gw.Close()

	srv := httptest.NewServer(gw)
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	sharedEntry := "entry_shared_12345678"

	// Alice connects using first-frame auth on alias path /v1/webhooks/host.
	alice := dialWebhookHost(t, srv, "/v1/webhooks/host", "wh-alice-1", "")
	writeJSONFrame(t, ctx, alice, map[string]any{"type": "auth", "token": "tok-alice"})
	if w := readJSON(t, ctx, alice); w["type"] != "welcome" {
		t.Fatalf("alice welcome: %v", w)
	}
	writeJSONFrame(t, ctx, alice, map[string]any{"type": "webhooks", "entryIds": []string{sharedEntry}})
	aliceReg := readJSON(t, ctx, alice)
	if len(aliceReg["taken"].([]any)) != 0 {
		t.Fatalf("alice should own entry, got %v", aliceReg)
	}

	// Bob tries to hijack Alice's entry -> must appear in taken.
	bob := dialWebhookHost(t, srv, "/v1/host", "wh-bob-1", "tok-bob")
	_ = readJSON(t, ctx, bob)
	writeJSONFrame(t, ctx, bob, map[string]any{"type": "webhooks", "entryIds": []string{sharedEntry}})
	bobReg := readJSON(t, ctx, bob)
	taken := bobReg["taken"].([]any)
	if len(taken) != 1 || taken[0] != sharedEntry {
		t.Fatalf("expected bob to see entry as taken, got %v", bobReg)
	}
}

func TestWebhookStatusCodesLimitsAndGraceReconnect(t *testing.T) {
	auth := &fakeAuth{
		tokens: map[string]Identity{
			"krk_1": {Owner: "default", Generation: 1},
		},
	}
	gw, err := New(Options{
		Auth:           auth,
		AckTimeout:     1500 * time.Millisecond,
		GracePeriod:    2 * time.Second,
		IPPerMinute:    50,
		EntryPerMinute: 50,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer gw.Close()

	srv := httptest.NewServer(gw)
	defer srv.Close()

	// Method not allowed.
	resp, err := http.Get(srv.URL + "/hooks/entry_0123456789abcdef")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("expected 405, got %d", resp.StatusCode)
	}

	// Unknown entry -> 404.
	resp, err = http.Post(srv.URL+"/hooks/entry_0123456789abcdef", "application/json", strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", resp.StatusCode)
	}

	// Body > 64 KiB -> 413.
	oversized := bytes.Repeat([]byte("a"), MaxBodyBytes+1)
	resp, err = http.Post(srv.URL+"/hooks/entry_0123456789abcdef", "text/plain", bytes.NewReader(oversized))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413, got %d", resp.StatusCode)
	}

	// Query > 4 KiB -> 414.
	longQuery := strings.Repeat("q", MaxQueryBytes+1)
	resp, err = http.Post(srv.URL+"/hooks/entry_0123456789abcdef?"+longQuery, "text/plain", nil)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusRequestURITooLong {
		t.Fatalf("expected 414, got %d", resp.StatusCode)
	}

	// A call waiting for the host to reconnect gets its rejection (409).
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	entryID := "entry_grace_1234567890"
	hostID := "wh-grace-host"

	c1 := dialWebhookHost(t, srv, "/v1/host", hostID, "krk_1")
	_ = readJSON(t, ctx, c1)
	writeJSONFrame(t, ctx, c1, map[string]any{"type": "webhooks", "entryIds": []string{entryID}})
	_ = readJSON(t, ctx, c1)
	_ = c1.Close(websocket.StatusNormalClosure, "restart")

	key := hostKey{owner: "default", hostID: hostID}
	waitFor := func(what string, ready func() bool) {
		t.Helper()
		for {
			gw.mu.Lock()
			ok := ready()
			gw.mu.Unlock()
			if ok {
				return
			}
			select {
			case <-ctx.Done():
				t.Fatalf("timed out waiting for %s", what)
			case <-time.After(time.Millisecond):
			}
		}
	}
	waitFor("host detach", func() bool { return !gw.disconnected[key].IsZero() })

	callDone := make(chan int, 1)
	go func() {
		r, postErr := http.Post(srv.URL+"/hooks/"+entryID, "application/json", strings.NewReader(`{"ok":1}`))
		if postErr != nil {
			callDone <- 0
			return
		}
		defer r.Body.Close()
		callDone <- r.StatusCode
	}()

	waitFor("call in the grace window", func() bool { return len(gw.waiters[key]) == 1 })
	c2 := dialWebhookHost(t, srv, "/v1/host", hostID, "krk_1")
	if first := readJSON(t, ctx, c2); first["type"] != "welcome" {
		t.Fatalf("expected welcome before delivery, got %v", first["type"])
	}
	msg := readJSON(t, ctx, c2)
	if id, _ := msg["deliveryId"].(string); msg["type"] != "webhook" || id == "" {
		t.Fatalf("expected a webhook with a delivery ID, got %v", msg)
	}
	writeJSONFrame(t, ctx, c2, map[string]any{
		"type":       "webhook_ack",
		"deliveryId": msg["deliveryId"],
		"status":     "rejected",
		"reason":     "bot paused",
	})

	if code := <-callDone; code != http.StatusConflict {
		t.Fatalf("expected 409 conflict after grace reconnect, got %d", code)
	}
}

func TestWebhookPersistenceAndRevokeStale(t *testing.T) {
	storePath := filepath.Join(t.TempDir(), "webhooks.json")
	auth := &fakeAuth{
		tokens: map[string]Identity{
			"krk_v1": {Owner: "default", Generation: 1},
		},
		minGen: 1,
	}

	gw1, err := New(Options{Auth: auth, StorePath: storePath})
	if err != nil {
		t.Fatal(err)
	}
	srv1 := httptest.NewServer(gw1)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	entryID := "entry_persist_12345678"
	hostID := "wh-persist-host"

	c1 := dialWebhookHost(t, srv1, "/v1/host", hostID, "krk_v1")
	_ = readJSON(t, ctx, c1)
	writeJSONFrame(t, ctx, c1, map[string]any{"type": "webhooks", "entryIds": []string{entryID}})
	_ = readJSON(t, ctx, c1)

	// Simulate key reset -> RevokeStale should disconnect c1.
	auth.mu.Lock()
	auth.minGen = 2
	auth.mu.Unlock()
	gw1.RevokeStale()
	if _, _, readErr := c1.Read(ctx); readErr == nil {
		t.Fatal("expected stale webhook host connection to close")
	}

	gw1.Close()
	srv1.Close()

	// Reload from disk into a fresh Gateway: entry binding must survive restart.
	gw2, err := New(Options{Auth: auth, StorePath: storePath, AckTimeout: 2 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	defer gw2.Close()
	gw2.mu.Lock()
	binding, ok := gw2.entries[entryID]
	gw2.mu.Unlock()
	if !ok || binding.HostID != hostID || binding.Owner != "default" {
		t.Fatalf("persisted binding missing after reload: ok=%v binding=%+v", ok, binding)
	}
}
