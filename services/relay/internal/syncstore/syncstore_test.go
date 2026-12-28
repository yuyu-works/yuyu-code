package syncstore

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type mapAuth map[string]string

func (m mapAuth) Authenticate(_ context.Context, cred string) (string, error) {
	ns, ok := m[cred]
	if !ok {
		return "", ErrUnauthorized
	}
	return ns, nil
}

func doReq(t *testing.T, srv *httptest.Server, method, path, token string, body []byte, hdrs map[string]string) *http.Response {
	t.Helper()
	var rdr io.Reader
	if body != nil {
		rdr = bytes.NewReader(body)
	}
	req, err := http.NewRequest(method, srv.URL+path, rdr)
	if err != nil {
		t.Fatal(err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range hdrs {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

func TestSyncStoreFullLifecycleAndIsolation(t *testing.T) {
	dir := t.TempDir()
	auth := mapAuth{
		"krk_alice": "alice",
		"krk_bob":   "bob",
	}
	store, err := New(Options{
		Dir:        dir,
		Auth:       auth,
		QuotaBytes: 100,
		MaxItems:   20,
	})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(store)
	defer srv.Close()

	// Unauthenticated -> 401.
	resp := doReq(t, srv, http.MethodGet, "/v1/sync/status", "", nil, nil)
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", resp.StatusCode)
	}

	// Put across all new domains (memory, secrets, hosts-network, tasks-board, client-prefs).
	payload := []byte("opaque-ciphertext-bytes")
	putHdrs := map[string]string{
		"X-Sync-Schema-Version":   "1",
		"X-Sync-Vault-Generation": "1",
		"X-Sync-Device-Id":        "macbook-1",
		"If-None-Match":           "*",
	}
	resp = doReq(t, srv, http.MethodPut, "/v1/sync/items/secrets/provider.openai", "krk_alice", payload, putHdrs)
	if resp.StatusCode != http.StatusOK {
		raw, _ := io.ReadAll(resp.Body)
		t.Fatalf("put failed %d: %s", resp.StatusCode, raw)
	}
	var putOut map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&putOut)
	resp.Body.Close()
	etag := putOut["etag"].(string)

	// Duplicate create with If-None-Match: * -> 412.
	resp = doReq(t, srv, http.MethodPut, "/v1/sync/items/secrets/provider.openai", "krk_alice", payload, putHdrs)
	resp.Body.Close()
	if resp.StatusCode != http.StatusPreconditionFailed {
		t.Fatalf("expected 412, got %d", resp.StatusCode)
	}

	// Get blob & headers.
	resp = doReq(t, srv, http.MethodGet, "/v1/sync/items/secrets/provider.openai", "krk_alice", nil, nil)
	got, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !bytes.Equal(got, payload) {
		t.Fatalf("get mismatch status=%d body=%q", resp.StatusCode, got)
	}
	if resp.Header.Get("ETag") != `"`+etag+`"` {
		t.Fatalf("unexpected ETag header: %q", resp.Header.Get("ETag"))
	}

	// Cross-namespace isolation: Bob cannot see Alice's blob.
	resp = doReq(t, srv, http.MethodGet, "/v1/sync/items/secrets/provider.openai", "krk_bob", nil, nil)
	resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 for Bob, got %d", resp.StatusCode)
	}

	// Quota exceeded (100B cap).
	tooBig := bytes.Repeat([]byte("x"), 90)
	resp = doReq(t, srv, http.MethodPut, "/v1/sync/items/memory/global.m1", "krk_alice", tooBig, map[string]string{
		"X-Sync-Schema-Version":   "1",
		"X-Sync-Vault-Generation": "1",
	})
	resp.Body.Close()
	if resp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 quota exceeded, got %d", resp.StatusCode)
	}

	// Delete with If-Match -> tombstone -> GET returns 410, incremental since=0 returns deleted item.
	resp = doReq(t, srv, http.MethodDelete, "/v1/sync/items/secrets/provider.openai", "krk_alice", nil, map[string]string{
		"If-Match": `"` + etag + `"`,
	})
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("delete failed: %d", resp.StatusCode)
	}

	resp = doReq(t, srv, http.MethodGet, "/v1/sync/items/secrets/provider.openai", "krk_alice", nil, nil)
	resp.Body.Close()
	if resp.StatusCode != http.StatusGone {
		t.Fatalf("expected 410 tombstone, got %d", resp.StatusCode)
	}

	resp = doReq(t, srv, http.MethodGet, "/v1/sync/items?since=0", "krk_alice", nil, nil)
	var listOut struct {
		VaultGeneration int `json:"vaultGeneration"`
		NextCursor      int `json:"nextCursor"`
		Items           []struct {
			Deleted bool `json:"deleted"`
		} `json:"items"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&listOut)
	resp.Body.Close()
	if len(listOut.Items) != 1 || !listOut.Items[0].Deleted || listOut.NextCursor != 2 {
		t.Fatalf("unexpected incremental list: %+v", listOut)
	}

	// Reload from disk into a fresh Store instance -> state persists.
	store2, err := New(Options{Dir: dir, Auth: auth, QuotaBytes: 100, Now: func() time.Time { return time.Now() }})
	if err != nil {
		t.Fatal(err)
	}
	srv2 := httptest.NewServer(store2)
	defer srv2.Close()

	checkStatus := func(generation, cursor int) {
		t.Helper()
		resp := doReq(t, srv2, http.MethodGet, "/v1/sync/status", "krk_alice", nil, nil)
		defer resp.Body.Close()
		var status struct {
			VaultGeneration int  `json:"vaultGeneration"`
			Cursor          *int `json:"cursor"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&status); err != nil {
			t.Fatal(err)
		}
		if status.Cursor == nil {
			t.Fatal("missing cursor in sync status")
		}
		if status.VaultGeneration != generation || *status.Cursor != cursor {
			t.Fatalf("got generation %d cursor %d, want %d and %d", status.VaultGeneration, *status.Cursor, generation, cursor)
		}
	}
	checkStatus(listOut.VaultGeneration, listOut.NextCursor)

	resp = doReq(t, srv2, http.MethodPost, "/v1/sync/reset", "krk_alice", nil, map[string]string{
		"X-Sync-Vault-Generation": "1",
	})
	var resetOut map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&resetOut)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || int(resetOut["vaultGeneration"].(float64)) != 2 {
		t.Fatalf("unexpected reset result: %d %+v", resp.StatusCode, resetOut)
	}
	checkStatus(2, 0)
}

func TestSyncStoreResetRequiresCurrentGeneration(t *testing.T) {
	store, err := New(Options{Dir: t.TempDir(), Auth: mapAuth{"krk_a": "alice"}})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(store)
	defer srv.Close()

	reset := func(target string, wantStatus int, wantError string, wantGeneration int) {
		t.Helper()
		headers := map[string]string{}
		if target != "" {
			headers["X-Sync-Vault-Generation"] = target
		}
		resp := doReq(t, srv, http.MethodPost, "/v1/sync/reset", "krk_a", nil, headers)
		defer resp.Body.Close()
		var reply struct {
			Error           string `json:"error"`
			VaultGeneration int    `json:"vaultGeneration"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&reply); err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode != wantStatus || reply.Error != wantError || reply.VaultGeneration != wantGeneration {
			t.Fatalf("reset targeting %q: got %d %+v, want %d %q generation %d", target, resp.StatusCode, reply, wantStatus, wantError, wantGeneration)
		}
	}

	reset("1", http.StatusOK, "", 2)
	const path = "/v1/sync/items/memory/replacement"
	payload := []byte("new ciphertext")
	resp := doReq(t, srv, http.MethodPut, path, "krk_a", payload, map[string]string{
		"X-Sync-Schema-Version":   "1",
		"X-Sync-Vault-Generation": "2",
	})
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("put in generation 2: got %d", resp.StatusCode)
	}

	// A second device replays its reset after the first one has filled the new vault.
	reset("1", http.StatusConflict, "vault_generation_mismatch", 2)
	reset("3", http.StatusConflict, "vault_generation_mismatch", 2)
	for _, target := range []string{"", "0", "-1", "invalid"} {
		reset(target, http.StatusBadRequest, "invalid_request", 0)
	}
	resp = doReq(t, srv, http.MethodGet, path, "krk_a", nil, nil)
	got, err := io.ReadAll(resp.Body)
	resp.Body.Close()
	if err != nil || resp.StatusCode != http.StatusOK || !bytes.Equal(got, payload) {
		t.Fatalf("read after refused resets: got %d %q, err %v", resp.StatusCode, got, err)
	}

	reset("2", http.StatusOK, "", 3)
	resp = doReq(t, srv, http.MethodGet, path, "krk_a", nil, nil)
	resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("read after current reset: got %d, want 404", resp.StatusCode)
	}
}

func TestIsValidItemIDAcceptsUnicodeAndRejectsUnsafe(t *testing.T) {
	cases := []struct {
		id   string
		want bool
	}{
		{"general", true},
		{"foo.bar-1_2", true},
		{"新功能研究", true},
		{"记忆-中文-Entry", true},
		{"emoji-\U0001f680", true},
		{"", false},
		{".", false},
		{"..", false},
		{"a..b", false},
		{"a/b", false},
		{`a\b`, false},
		{"a\x01b", false},
		{"a\x7fb", false},
		{"bad\xffid", false},
		{"\x80", false},
		{strings.Repeat("a", 129), false},      // over the rune cap
		{strings.Repeat("中", 80) + "x", false}, // 241 bytes, over NAME_MAX margin
		{strings.Repeat("中", 80), true},        // exactly 240 bytes, 80 runes
	}
	for _, tc := range cases {
		if got := isValidItemID(tc.id); got != tc.want {
			t.Errorf("isValidItemID(%q) = %v, want %v", tc.id, got, tc.want)
		}
	}
}

func TestSyncStoreUnicodeItemIDRoundTrip(t *testing.T) {
	store, err := New(Options{
		Dir:        t.TempDir(),
		Auth:       mapAuth{"krk_a": "default"},
		QuotaBytes: 1 << 20,
		MaxItems:   10,
	})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(store)
	defer srv.Close()

	payload := []byte("opaque-ciphertext")
	hdrs := map[string]string{"X-Sync-Schema-Version": "1", "X-Sync-Vault-Generation": "1"}
	resp := doReq(t, srv, http.MethodPut, "/v1/sync/items/memory/新功能研究", "krk_a", payload, hdrs)
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		t.Fatalf("expected 200 on put, got %d: %s", resp.StatusCode, body)
	}
	resp.Body.Close()

	resp = doReq(t, srv, http.MethodGet, "/v1/sync/items/memory/新功能研究", "krk_a", nil, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on get, got %d", resp.StatusCode)
	}
	got, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if !bytes.Equal(got, payload) {
		t.Fatalf("round-trip mismatch: got %q", got)
	}
}

func TestSyncStoreRejectsInvalidUTF8ItemID(t *testing.T) {
	store, err := New(Options{
		Dir:        t.TempDir(),
		Auth:       mapAuth{"krk_a": "default"},
		QuotaBytes: 1 << 20,
		MaxItems:   10,
	})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(store)
	defer srv.Close()

	badPath := "/v1/sync/items/memory/" + url.PathEscape("bad\xffid")
	hdrs := map[string]string{
		"X-Sync-Schema-Version":   "1",
		"X-Sync-Vault-Generation": "1",
	}

	for _, method := range []string{http.MethodPut, http.MethodGet, http.MethodDelete} {
		var body []byte
		var reqHdrs map[string]string
		if method == http.MethodPut {
			body = []byte("opaque")
			reqHdrs = hdrs
		}
		resp := doReq(t, srv, method, badPath, "krk_a", body, reqHdrs)
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		resp.Body.Close()
		if resp.StatusCode != http.StatusBadRequest || out["error"] != "invalid_request" {
			t.Fatalf("%s invalid UTF-8 itemId: got %d %v, want 400 invalid_request", method, resp.StatusCode, out)
		}
	}
}

func TestSyncStoreLoadsLegacyIndexWithInvalidItemEntry(t *testing.T) {
	dir := t.TempDir()
	auth := mapAuth{"krk_a": "default"}

	// Seed a valid item first, then inject a legacy entry into index.json as older versions wrote it.
	store1, err := New(Options{Dir: dir, Auth: auth, QuotaBytes: 1 << 20, MaxItems: 10})
	if err != nil {
		t.Fatal(err)
	}
	srv1 := httptest.NewServer(store1)
	payload := []byte("valid-ciphertext")
	resp := doReq(t, srv1, http.MethodPut, "/v1/sync/items/memory/good-id", "krk_a", payload, map[string]string{
		"X-Sync-Schema-Version":   "1",
		"X-Sync-Vault-Generation": "1",
	})
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("seed put status = %d", resp.StatusCode)
	}
	srv1.Close()

	idxPath := filepath.Join(dir, "default", "index.json")
	raw, err := os.ReadFile(idxPath)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	items := doc["items"].(map[string]any)
	items["memory\x00bad\ufffdid"] = map[string]any{
		"domain":        "memory",
		"itemId":        "bad\ufffdid",
		"schemaVersion": 1,
		"etag":          "legacyetag",
		"revision":      2,
		"sizeBytes":     4,
		"updatedAt":     1,
		"blobPath":      "blobs/1/memory/bad\ufffdid/legacyetag",
	}
	doc["nextRevision"] = 2
	patched, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(idxPath, patched, 0o600); err != nil {
		t.Fatal(err)
	}

	// Reloading a store with the legacy entry must succeed without error and keep valid items working.
	store2, err := New(Options{Dir: dir, Auth: auth, QuotaBytes: 1 << 20, MaxItems: 10})
	if err != nil {
		t.Fatal(err)
	}
	srv2 := httptest.NewServer(store2)
	defer srv2.Close()

	resp = doReq(t, srv2, http.MethodGet, "/v1/sync/status", "krk_a", nil, nil)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status after reload = %d, want 200", resp.StatusCode)
	}

	resp = doReq(t, srv2, http.MethodGet, "/v1/sync/items", "krk_a", nil, nil)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("list after reload = %d, want 200", resp.StatusCode)
	}

	resp = doReq(t, srv2, http.MethodGet, "/v1/sync/items/memory/good-id", "krk_a", nil, nil)
	got, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !bytes.Equal(got, payload) {
		t.Fatalf("valid item after reload: status=%d body=%q", resp.StatusCode, got)
	}
}
