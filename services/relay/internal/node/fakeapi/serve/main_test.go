package main

import (
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func getText(t *testing.T, url string) (int, string) {
	t.Helper()
	res, err := http.Get(url)
	if err != nil {
		t.Fatalf("GET %s: %v", url, err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatalf("read %s: %v", url, err)
	}
	return res.StatusCode, string(body)
}

func TestLegacySingleNodeContractUnchanged(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "sample.txt"), []byte("archive-data\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, entries, handler := setupServer(1, dir)
	if len(entries) != 1 || entries[0].id != "nd_0123456789abcdef" || entries[0].region != "s-1a2b3c4d" {
		t.Fatalf("unexpected default entries: %+v", entries)
	}
	srv := httptest.NewServer(handler)
	defer srv.Close()

	status, body := getText(t, srv.URL+"/control/node")
	if status != 200 || strings.TrimSpace(body) != `{"beats":0,"pin":"","port":0,"status":"approved","updater":null,"version":""}` {
		t.Fatalf("unexpected /control/node: %d %q", status, body)
	}

	status, code := getText(t, srv.URL+"/control/code")
	if status != 200 || !strings.HasPrefix(code, "yn1_") {
		t.Fatalf("unexpected /control/code: %d %q", status, code)
	}

	status, body = getText(t, srv.URL+"/control/node?status=removed")
	if status != 200 || strings.TrimSpace(body) != `{"beats":0,"pin":"","port":0,"status":"removed","updater":null,"version":""}` {
		t.Fatalf("unexpected /control/node?status=removed: %d %q", status, body)
	}

	for _, endpoint := range []string{
		"/control/fail?call=join&status=424&error=unreachable",
		"/control/order?version=0.4.0&switch=true",
		"/control/refuse?version=0.4.0",
		"/control/archives?end=cut",
	} {
		if status, body = getText(t, srv.URL+endpoint); status != 200 || body != "" {
			t.Fatalf("unexpected %s: %d %q", endpoint, status, body)
		}
	}

	status, body = getText(t, srv.URL+"/control/held")
	if status != 200 || body != "none\n" {
		t.Fatalf("unexpected /control/held: %d %q", status, body)
	}

	status, body = getText(t, srv.URL+"/relay/sample.txt")
	if status != 200 || body != "archive-data\n" {
		t.Fatalf("unexpected /relay/sample.txt: %d %q", status, body)
	}

	// Single-node mode rejects unknown second node queries.
	status, _ = getText(t, srv.URL+"/control/node?node=b")
	if status != http.StatusNotFound {
		t.Fatalf("expected 404 for unknown node in 1-node mode, got %d", status)
	}
}

func TestTwoNodesTokensAndRevocation(t *testing.T) {
	api, entries, handler := setupServer(2, t.TempDir())
	if len(entries) != 2 {
		t.Fatalf("expected 2 entries, got %d", len(entries))
	}
	srv := httptest.NewServer(handler)
	defer srv.Close()

	// Both nodes issue distinct join codes and accept status updates independently.
	_, codeA := getText(t, srv.URL+"/control/code?node=a")
	_, codeB := getText(t, srv.URL+"/control/code?node=b")
	if !strings.HasPrefix(codeA, "yn1_") || !strings.HasPrefix(codeB, "yn1_") || codeA == codeB {
		t.Fatalf("expected two distinct codes, got %q and %q", codeA, codeB)
	}

	status, _ := getText(t, srv.URL+"/control/node?node=b&status=removed")
	if status != 200 {
		t.Fatalf("status update for node b failed: %d", status)
	}
	if gotA := api.Update(entries[0].id, nil).Status; gotA != "approved" {
		t.Fatalf("node a status changed unexpectedly: %q", gotA)
	}
	if gotB := api.Update(entries[1].id, nil).Status; gotB != "removed" {
		t.Fatalf("node b status not updated: %q", gotB)
	}

	// Issue kr1. (no region) and kr2. (scoped to node b with custom family).
	status, kr1 := getText(t, srv.URL+"/control/token?account=acct-1&family=fam-main")
	if status != 200 || !strings.HasPrefix(kr1, "kr1.") {
		t.Fatalf("unexpected kr1 token: %d %q", status, kr1)
	}
	status, kr2 := getText(t, srv.URL+"/control/token?node=b&account=acct-1&family=fam-dev")
	if status != 200 || !strings.HasPrefix(kr2, "kr2.") {
		t.Fatalf("unexpected kr2 token: %d %q", status, kr2)
	}
	parts := strings.Split(strings.TrimPrefix(kr2, "kr2."), ".")
	if len(parts) != 2 {
		t.Fatalf("malformed kr2 token: %q", kr2)
	}
	rawClaims, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		t.Fatalf("decode claims: %v", err)
	}
	var claims struct {
		N string `json:"n"`
		A string `json:"a"`
		F string `json:"f"`
	}
	if err := json.Unmarshal(rawClaims, &claims); err != nil {
		t.Fatalf("unmarshal claims: %v", err)
	}
	if claims.N != entries[1].region || claims.A != "acct-1" || claims.F != "fam-dev" {
		t.Fatalf("unexpected kr2 claims: %+v", claims)
	}

	// Revoke a family across both nodes without duplicates, then clear on node a alone.
	status, _ = getText(t, srv.URL+"/control/revoke?family=fam-dev")
	if status != 200 {
		t.Fatalf("revoke failed: %d", status)
	}
	status, _ = getText(t, srv.URL+"/control/revoke?family=fam-dev")
	if status != 200 {
		t.Fatalf("idempotent revoke failed: %d", status)
	}
	for _, entry := range entries {
		got := api.Update(entry.id, nil).Revoked
		if len(got) != 1 || got[0] != "fam-dev" {
			t.Fatalf("node %s revoked = %v, want [fam-dev]", entry.id, got)
		}
	}
	status, _ = getText(t, srv.URL+"/control/revoke?node=a&clear=true")
	if status != 200 {
		t.Fatalf("clear revoke failed: %d", status)
	}
	if got := api.Update(entries[0].id, nil).Revoked; len(got) != 0 {
		t.Fatalf("node a revocations not cleared: %v", got)
	}
	if got := api.Update(entries[1].id, nil).Revoked; len(got) != 1 || got[0] != "fam-dev" {
		t.Fatalf("node b revocations changed unexpectedly: %v", got)
	}

	// /control/nodes reports both nodes.
	status, body := getText(t, srv.URL+"/control/nodes")
	if status != 200 {
		t.Fatalf("/control/nodes failed: %d", status)
	}
	var list []struct {
		ID      string   `json:"id"`
		Region  string   `json:"region"`
		Revoked []string `json:"revoked"`
	}
	if err := json.Unmarshal([]byte(body), &list); err != nil {
		t.Fatalf("unmarshal /control/nodes: %v", err)
	}
	if len(list) != 2 || list[0].ID != entries[0].id || list[1].ID != entries[1].id {
		t.Fatalf("unexpected /control/nodes: %+v", list)
	}
}
