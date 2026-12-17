package syncstore

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"testing/iotest"
	"time"
)

const (
	keyOne = "0123456789abcdef0123456789abcdef"
	keyTwo = "fedcba9876543210fedcba9876543210"
	themeA = "/v1/sync/items/themes/a"
)

var vaultStart = time.Date(2026, 12, 18, 8, 0, 0, 0, time.UTC)

// vaultFixture keeps one data folder across restarts. Credentials are "<account>" for reads and
// writes and "purge:<account>" for erasing.
type vaultFixture struct {
	*Vault
	t     *testing.T
	root  string
	clock atomic.Int64
	quota atomic.Int64
	free  atomic.Int64
	max   int
	logs  bytes.Buffer
	logMu sync.Mutex
}

func newVaultFixture(t *testing.T) *vaultFixture {
	f := &vaultFixture{t: t, root: t.TempDir(), max: 5000}
	f.clock.Store(vaultStart.UnixMilli())
	f.quota.Store(1 << 30)
	f.free.Store(DefaultMinFreeBytes)
	f.restart()
	return f
}

func (f *vaultFixture) now() time.Time { return time.UnixMilli(f.clock.Load()) }

func (f *vaultFixture) advance(d time.Duration) { f.clock.Add(d.Milliseconds()) }

func (f *vaultFixture) restart() {
	f.t.Helper()
	v, err := NewVault(VaultOptions{
		Dir:       filepath.Join(f.root, "vaults"),
		LedgerDir: filepath.Join(f.root, "ledgers"),
		MaxItems:  f.max,
		Now:       f.now,
		Verify: func(credential string) (VaultGrant, bool) {
			if account, ok := strings.CutPrefix(credential, "purge:"); ok {
				return VaultGrant{Name: VaultName(account), Purge: true}, true
			}
			return VaultGrant{Name: VaultName(credential), QuotaBytes: f.quota.Load()}, credential != "bad"
		},
		Logf: func(format string, args ...any) {
			f.logMu.Lock()
			defer f.logMu.Unlock()
			fmt.Fprintf(&f.logs, format+"\n", args...)
		},
	})
	if err != nil {
		f.t.Fatal(err)
	}
	v.rpm = 1 << 30
	v.fsync = func(*os.File) error { return nil }
	v.freeBytes = func(string) (int64, error) { return f.free.Load(), nil }
	f.Vault = v
}

type answer struct {
	*httptest.ResponseRecorder
	body map[string]any
}

func (a answer) num(name string) int64 {
	n, _ := a.body[name].(float64)
	return int64(n)
}

func (f *vaultFixture) send(account, method, path string, body io.Reader, headers ...string) answer {
	r := httptest.NewRequest(method, path, body)
	r.Header.Set("Authorization", "Bearer "+account)
	for i := 0; i < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	f.ServeHTTP(w, r)
	a := answer{ResponseRecorder: w}
	if strings.HasPrefix(w.Header().Get("Content-Type"), "application/json") {
		_ = json.Unmarshal(w.Body.Bytes(), &a.body)
	}
	return a
}

func (f *vaultFixture) expect(a answer, status int, code string) answer {
	f.t.Helper()
	got, _ := a.body["error"].(string)
	if a.Code != status || got != code {
		f.t.Fatalf("got %d %q, want %d %q", a.Code, got, status, code)
	}
	return a
}

func (f *vaultFixture) generation(account string) int64 {
	f.t.Helper()
	return f.expect(f.send(account, "GET", "/v1/sync/status", nil), 200, "").num("vaultGeneration")
}

func (f *vaultFixture) put(account, path, content string, generation int64, key string, condition ...string) answer {
	return f.send(account, "PUT", path, strings.NewReader(content), append([]string{
		"X-Sync-Schema-Version", "1", "X-Sync-Vault-Generation", strconv.FormatInt(generation, 10),
		"X-Sync-Key-Id", key, "X-Sync-Device-Id", "laptop",
	}, condition...)...)
}

func (f *vaultFixture) create(account, path, content string) answer {
	f.t.Helper()
	return f.expect(f.put(account, path, content, f.generation(account), keyOne, "If-None-Match", "*"), 200, "")
}

func (f *vaultFixture) remove(account, path, etag string) answer {
	return f.send(account, "DELETE", path, nil, "If-Match", etag, "X-Sync-Key-Id", keyOne,
		"X-Sync-Vault-Generation", strconv.FormatInt(f.generation(account), 10))
}

func (f *vaultFixture) folder(account string) string {
	return filepath.Join(f.root, "vaults", VaultName(account))
}

func (f *vaultFixture) ledger(account string) string {
	return filepath.Join(f.root, "ledgers", VaultName(account)+".json")
}

func countFiles(t *testing.T, root string) (files, dirs int) {
	t.Helper()
	err := filepath.WalkDir(root, func(_ string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			dirs++
		} else {
			files++
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return files, dirs
}

func TestVaultNewVaultGeneration(t *testing.T) {
	f := newVaultFixture(t)
	first := f.expect(f.send("a", "GET", "/v1/sync/status", nil), 200, "")
	if first.num("vaultGeneration") != vaultStart.Unix() || first.body["keyId"] != nil || first.num("quotaBytes") != 1<<30 {
		t.Fatalf("unexpected new vault %v", first.body)
	}
	f.advance(time.Hour)
	f.restart()
	if f.generation("a") != vaultStart.Unix() {
		t.Fatal("the generation was not saved on the first visit")
	}
}

func TestVaultRoundTrip(t *testing.T) {
	f := newVaultFixture(t)
	content := string([]byte{0, 1, 2, 255, '\n'})
	made := f.create("a", themeA, content)
	got := f.send("a", "GET", themeA, nil, "If-None-Match", `"`+made.body["etag"].(string)+`"`)
	if got.Code != 200 || got.Body.String() != content {
		t.Fatalf("read back %d %q", got.Code, got.Body)
	}
	for name, want := range map[string]string{
		"ETag":                    `"` + made.body["etag"].(string) + `"`,
		"X-Sync-Revision":         "1",
		"X-Sync-Schema-Version":   "1",
		"X-Sync-Vault-Generation": strconv.FormatInt(vaultStart.Unix(), 10),
		"X-Sync-Updated-At":       strconv.FormatInt(vaultStart.UnixMilli(), 10),
		"X-Sync-Device-Id":        "laptop",
		"X-Sync-Used-Bytes":       strconv.Itoa(len(content) + 512),
		"Cache-Control":           "no-store",
	} {
		if got.Header().Get(name) != want {
			t.Errorf("%s is %q, want %q", name, got.Header().Get(name), want)
		}
	}
	f.create("a", "/v1/sync/items/skills/b", "two")
	list := f.expect(f.send("a", "GET", "/v1/sync/items?since=1&includeDeleted=1", nil), 200, "")
	items := list.body["items"].([]any)
	if len(items) != 1 || items[0].(map[string]any)["itemId"] != "b" || list.num("nextCursor") != 2 || list.body["keyId"] != keyOne {
		t.Fatalf("unexpected list %v", list.body)
	}
	if n := len(f.send("a", "GET", "/v1/sync/items?domain=themes", nil).body["items"].([]any)); n != 1 {
		t.Fatalf("the domain filter kept %d items", n)
	}
	if n := len(f.send("b", "GET", "/v1/sync/items", nil).body["items"].([]any)); n != 0 {
		t.Fatal("another account's items are listed")
	}
}

func TestVaultOneKeyPerVault(t *testing.T) {
	f := newVaultFixture(t)
	generation := f.generation("a")
	var wins [2]answer
	var wg sync.WaitGroup
	for i, key := range []string{keyOne, keyTwo} {
		wg.Go(func() {
			wins[i] = f.put("a", "/v1/sync/items/themes/"+key, key, generation, key, "If-None-Match", "*")
		})
	}
	wg.Wait()
	winner, loser, key := wins[0], wins[1], keyOne
	if winner.Code != 200 {
		winner, loser, key = loser, winner, keyTwo
	}
	f.expect(winner, 200, "")
	if f.expect(loser, 409, "key_mismatch").body["keyId"] != key {
		t.Fatal("the refusal does not name the vault's key")
	}
	status := f.send("a", "GET", "/v1/sync/status", nil)
	if status.body["keyId"] != key || status.num("itemCount") != 1 || status.num("cursor") != 1 {
		t.Fatalf("the refused write changed the vault: %v", status.body)
	}
}

func TestVaultConcurrentWrites(t *testing.T) {
	f := newVaultFixture(t)
	etag := f.create("a", themeA, "base").body["etag"].(string)
	generation := f.generation("a")
	var results [2]answer
	var wg sync.WaitGroup
	for i := range results {
		wg.Go(func() {
			results[i] = f.put("a", themeA, fmt.Sprint("side ", i), generation, keyOne, "If-Match", `W/"`+etag+`"`)
		})
	}
	wg.Wait()
	won := 0
	if results[0].Code != 200 {
		won = 1
	}
	f.expect(results[won], 200, "")
	lost := f.expect(results[1-won], 412, "etag_mismatch")
	if lost.body["etag"] != results[won].body["etag"] || lost.num("revision") != 2 {
		t.Fatalf("the refusal does not name the current version: %v", lost.body)
	}
	if got := f.send("a", "GET", themeA, nil).Body.String(); got != fmt.Sprint("side ", won) {
		t.Fatalf("kept %q", got)
	}
	if files, _ := countFiles(t, f.folder("a")); files != 2 {
		t.Fatalf("%d files for one item", files)
	}
}

func TestVaultDeletionsStay(t *testing.T) {
	f := newVaultFixture(t)
	etag := f.create("a", themeA, "one").body["etag"].(string)
	removed := f.expect(f.remove("a", themeA, etag), 200, "")
	f.advance(100 * 24 * time.Hour)
	f.restart()
	gone := f.expect(f.send("a", "GET", themeA, nil), 410, "item_deleted")
	if gone.num("revision") != removed.num("revision") || gone.body["deviceId"] != "laptop" || gone.num("updatedAt") == 0 {
		t.Fatalf("unexpected deletion %v", gone.body)
	}
	again := f.expect(f.remove("a", themeA, gone.body["etag"].(string)), 200, "")
	if again.num("revision") != removed.num("revision") {
		t.Fatal("deleting twice moved the revision")
	}
	f.expect(f.remove("a", themeA, etag), 412, "etag_mismatch")
	f.expect(f.remove("a", "/v1/sync/items/themes/never", etag), 412, "etag_mismatch")
	list := f.send("a", "GET", "/v1/sync/items?since=0", nil)
	if items := list.body["items"].([]any); len(items) != 1 || items[0].(map[string]any)["deleted"] != true {
		t.Fatal("the deletion is not listed")
	}
	f.create("a", themeA, "two")
	if got := f.send("a", "GET", themeA, nil).Body.String(); got != "two" {
		t.Fatalf("made again as %q", got)
	}
}

func TestVaultReset(t *testing.T) {
	f := newVaultFixture(t)
	f.create("a", themeA, "one")
	generation := f.generation("a")
	reset := func(value int64) answer {
		return f.send("a", "POST", "/v1/sync/reset", nil, "X-Sync-Vault-Generation", strconv.FormatInt(value, 10))
	}
	f.expect(f.send("a", "POST", "/v1/sync/reset", nil), 400, "invalid_request")
	if f.expect(reset(generation-1), 409, "vault_generation_mismatch").num("vaultGeneration") != generation {
		t.Fatal("the refusal does not name the generation")
	}
	// The clock has not moved, and has even gone back: the number still grows.
	f.advance(-time.Hour)
	if next := f.expect(reset(generation), 200, "").num("vaultGeneration"); next != generation+1 {
		t.Fatalf("generation %d follows %d", next, generation)
	}
	status := f.send("a", "GET", "/v1/sync/status", nil)
	if status.body["keyId"] != nil || status.num("cursor") != 0 || status.num("usedBytes") != 0 {
		t.Fatalf("left after the reset: %v", status.body)
	}
	f.expect(f.put("a", themeA, "late", generation, keyOne, "If-None-Match", "*"), 409, "vault_generation_mismatch")
	if files, _ := countFiles(t, f.folder("a")); files != 1 {
		t.Fatalf("%d files left after the reset", files)
	}
	f.expect(f.put("a", themeA, "new", generation+1, keyTwo, "If-None-Match", "*"), 200, "")
	f.advance(2 * time.Hour)
	if next := reset(generation + 1).num("vaultGeneration"); next != f.now().Unix() {
		t.Fatalf("generation %d does not follow the clock", next)
	}
}

func TestVaultRestartAndLostData(t *testing.T) {
	f := newVaultFixture(t)
	f.create("a", themeA, "one")
	generation := f.generation("a")
	index := filepath.Join(f.folder("a"), "index.json")
	old, err := os.ReadFile(index)
	if err != nil {
		t.Fatal(err)
	}
	f.create("a", "/v1/sync/items/themes/b", "two")
	for range 10 {
		f.advance(time.Minute)
		f.restart()
		if f.generation("a") != generation || f.send("a", "GET", themeA, nil).Code != 200 {
			t.Fatal("a plain restart changed the vault")
		}
	}
	lost := func(damage func() error) {
		t.Helper()
		before := f.generation("a")
		if err := damage(); err != nil {
			t.Fatal(err)
		}
		f.restart()
		status := f.expect(f.send("a", "GET", "/v1/sync/status", nil), 200, "")
		if status.num("vaultGeneration") <= before || status.num("itemCount") != 0 || status.body["keyId"] != nil {
			t.Fatalf("went on with old data: %v", status.body)
		}
		f.create("a", themeA, "rebuilt")
	}
	lost(func() error { return os.WriteFile(index, old, 0o600) })
	lost(func() error { return os.Remove(index) })
	lost(func() error { return os.RemoveAll(filepath.Join(f.root, "vaults")) })
	aside, err := os.ReadDir(filepath.Join(f.root, "vaults", lostDirName))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	if len(aside) != 0 {
		t.Fatalf("%d vaults set aside in a folder that was removed", len(aside))
	}
	lost(func() error { return os.WriteFile(index, old, 0o600) })
	f.advance(29 * 24 * time.Hour)
	f.Maintain()
	if n, _ := os.ReadDir(filepath.Join(f.root, "vaults", lostDirName)); len(n) != 1 {
		t.Fatal("the old vault was not set aside")
	}
	f.advance(2 * 24 * time.Hour)
	f.Maintain()
	if n, _ := os.ReadDir(filepath.Join(f.root, "vaults", lostDirName)); len(n) != 0 {
		t.Fatal("the old vault was kept for more than 30 days")
	}

	// Without a ledger the index is right, and the ledger is written again.
	before := f.generation("a")
	if err := os.Remove(f.ledger("a")); err != nil {
		t.Fatal(err)
	}
	f.restart()
	if f.generation("a") != before {
		t.Fatal("a missing ledger changed the vault")
	}
	if _, err := os.Stat(f.ledger("a")); err != nil {
		t.Fatal(err)
	}
	// A damaged index waits for a person.
	if err := os.WriteFile(index, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	f.restart()
	f.expect(f.send("a", "GET", "/v1/sync/status", nil), 500, "internal")
	if raw, _ := os.ReadFile(index); string(raw) != "{" {
		t.Fatal("a damaged index was replaced")
	}
}

func TestVaultLimits(t *testing.T) {
	f := newVaultFixture(t)
	f.max = 3
	f.restart()
	f.expect(f.put("a", themeA, strings.Repeat("x", int(MaxItemBytes)+1), f.generation("a"), keyOne, "If-None-Match", "*"), 413, "item_too_large")
	etag := f.create("a", themeA, strings.Repeat("x", 1000)).body["etag"].(string)

	// Usage is 1512 now. Another 100 bytes need 612 with the record.
	f.quota.Store(1512 + 611)
	add := func(path string) answer {
		return f.put("a", path, strings.Repeat("y", 100), f.generation("a"), keyOne, "If-None-Match", "*")
	}
	full := f.expect(add("/v1/sync/items/themes/b"), 413, "storage_quota_exceeded")
	if full.num("usedBytes") != 1512 || full.num("quotaBytes") != 1512+611 {
		t.Fatalf("unexpected refusal %v", full.body)
	}
	f.quota.Store(1512 + 612)
	f.expect(add("/v1/sync/items/themes/b"), 200, "")

	// Over a lowered quota: smaller is taken, larger is not, deleting always is.
	f.quota.Store(600)
	f.expect(f.put("a", themeA, strings.Repeat("x", 1001), f.generation("a"), keyOne, "If-Match", etag), 413, "storage_quota_exceeded")
	etag = f.expect(f.put("a", themeA, strings.Repeat("x", 900), f.generation("a"), keyOne, "If-Match", etag), 200, "").body["etag"].(string)
	f.expect(f.remove("a", themeA, etag), 200, "")
	f.quota.Store(1 << 30)

	f.free.Store(DefaultMinFreeBytes - 1)
	f.expect(add("/v1/sync/items/themes/c"), 507, "store_full")
	if f.send("a", "GET", "/v1/sync/items/themes/b", nil).Code != 200 {
		t.Fatal("a full disk stopped reads")
	}
	f.free.Store(DefaultMinFreeBytes)
	f.expect(add("/v1/sync/items/themes/c"), 200, "")
	f.expect(add("/v1/sync/items/themes/d"), 413, "item_limit_exceeded")
	f.expect(add(themeA), 200, "")
}

func TestVaultRateLimit(t *testing.T) {
	f := newVaultFixture(t)
	f.rpm = 2
	f.advance(15 * time.Second)
	f.generation("a")
	f.generation("a")
	limited := f.expect(f.send("a", "GET", "/v1/sync/status", nil), 429, "rate_limited")
	if limited.Header().Get("Retry-After") != "45" {
		t.Fatalf("Retry-After is %q", limited.Header().Get("Retry-After"))
	}
	f.generation("b")
}

func TestVaultPurge(t *testing.T) {
	f := newVaultFixture(t)
	index := filepath.Join(f.folder("a"), "index.json")
	f.create("a", themeA, "one")
	old, _ := os.ReadFile(index)
	f.create("a", "/v1/sync/items/themes/b", "two")
	if err := os.WriteFile(index, old, 0o600); err != nil {
		t.Fatal(err)
	}
	f.restart()
	f.create("a", themeA, "three")
	f.create("b", themeA, "other")
	if f.generation("a") == f.generation("b") {
		t.Fatal("no vault was set aside")
	}

	// The write is already past its checks when the account goes.
	generation := f.generation("a")
	reading, release := make(chan struct{}), make(chan struct{})
	late := make(chan answer)
	go func() {
		body := io.MultiReader(strings.NewReader("la"), readerFunc(func([]byte) (int, error) {
			close(reading)
			<-release
			return 0, io.EOF
		}))
		late <- f.send("a", "PUT", "/v1/sync/items/themes/late", body, "X-Sync-Schema-Version", "1",
			"X-Sync-Vault-Generation", strconv.FormatInt(generation, 10), "X-Sync-Key-Id", keyOne, "If-None-Match", "*")
	}()
	<-reading
	if a := f.send("purge:a", "POST", VaultPurgePath, nil); a.Code != 204 || a.Body.Len() != 0 {
		t.Fatalf("purge answered %d", a.Code)
	}
	close(release)
	f.expect(<-late, 403, "vault_erased")
	f.restart()
	f.expect(f.send("a", "GET", "/v1/sync/status", nil), 403, "vault_erased")
	if a := f.send("purge:a", "POST", VaultPurgePath, nil); a.Code != 204 {
		t.Fatalf("the second purge answered %d", a.Code)
	}

	// An old copy of the folder put back is erased by running the queue again.
	if err := os.MkdirAll(f.folder("a"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(index, old, 0o600); err != nil {
		t.Fatal(err)
	}
	f.expect(f.send("a", "GET", "/v1/sync/status", nil), 403, "vault_erased")
	f.send("purge:a", "POST", VaultPurgePath, nil)
	err := filepath.WalkDir(filepath.Join(f.root, "vaults"), func(path string, _ fs.DirEntry, err error) error {
		if strings.Contains(path, VaultName("a")) {
			t.Errorf("left after the purge: %s", path)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if f.send("b", "GET", themeA, nil).Body.String() != "other" {
		t.Fatal("another account was erased")
	}
	// An account that never synced can be erased too.
	if a := f.send("purge:never", "POST", VaultPurgePath, nil); a.Code != 204 {
		t.Fatalf("purge answered %d", a.Code)
	}
	f.expect(f.send("never", "GET", "/v1/sync/status", nil), 403, "vault_erased")
}

type readerFunc func([]byte) (int, error)

func (f readerFunc) Read(p []byte) (int, error) { return f(p) }

func TestVaultShortUpload(t *testing.T) {
	f := newVaultFixture(t)
	body := io.MultiReader(strings.NewReader("half"), iotest.ErrReader(io.ErrUnexpectedEOF))
	f.expect(f.send("a", "PUT", themeA, body, "X-Sync-Schema-Version", "1", "X-Sync-Key-Id", keyOne,
		"X-Sync-Vault-Generation", strconv.FormatInt(f.generation("a"), 10), "If-None-Match", "*"), 400, "invalid_request")
	f.expect(f.send("a", "GET", themeA, nil), 404, "not_found")
}

func TestVaultCredentials(t *testing.T) {
	f := newVaultFixture(t)
	f.expect(f.send("bad", "GET", "/v1/sync/status", nil), 401, "unauthorized")
	f.expect(f.send("a", "POST", VaultPurgePath, nil), 401, "unauthorized")
	f.expect(f.send("purge:a", "GET", "/v1/sync/status", nil), 401, "unauthorized")
	f.expect(f.send("purge:a", "GET", VaultPurgePath, nil), 404, "not_found")
	if files, _ := countFiles(t, f.root); files != 0 {
		t.Fatal("a refused credential made files")
	}
}

func TestVaultLogsStayAnonymous(t *testing.T) {
	f := newVaultFixture(t)
	f.create("person", "/v1/sync/items/themes/private-name", "private-content")
	blobs := filepath.Join(f.folder("person"), "blobs", strconv.FormatInt(f.generation("person"), 10))
	entries, err := os.ReadDir(blobs)
	if err != nil || len(entries) != 1 {
		t.Fatal(err, len(entries))
	}
	if err := os.WriteFile(filepath.Join(blobs, entries[0].Name()), []byte("private-"), 0o600); err != nil {
		t.Fatal(err)
	}
	f.expect(f.send("person", "GET", "/v1/sync/items/themes/private-name", nil), 404, "blob_missing")
	f.fsync = func(*os.File) error { return errors.New("no disk") }
	f.expect(f.put("person", "/v1/sync/items/themes/private-two", "private-content", f.generation("person"), keyOne, "If-None-Match", "*"), 500, "internal")
	if f.logs.Len() == 0 || strings.Contains(f.logs.String(), "private") || strings.Contains(f.logs.String(), "person") {
		t.Fatalf("unexpected log:\n%s", f.logs.String())
	}
}

func TestVaultRequestRules(t *testing.T) {
	f := newVaultFixture(t)
	etag := f.create("a", themeA, "one").body["etag"].(string)
	generation := strconv.FormatInt(f.generation("a"), 10)
	full := map[string]string{"X-Sync-Schema-Version": "1", "X-Sync-Vault-Generation": generation, "X-Sync-Key-Id": keyOne, "If-Match": etag}
	send := func(method, path string, changes ...string) answer {
		var headers []string
		for name, value := range full {
			headers = append(headers, name, value)
		}
		return f.send("a", method, path, strings.NewReader("x"), append(headers, changes...)...)
	}
	for _, changes := range [][]string{
		{"X-Sync-Vault-Generation", ""},
		{"X-Sync-Key-Id", ""},
		{"X-Sync-Key-Id", strings.ToUpper(keyOne)},
		{"If-Match", ""},
		{"If-Match", "*"},
		{"If-None-Match", "*"},
		{"X-Sync-Device-Id", strings.Repeat("d", 129)},
	} {
		f.expect(send("PUT", themeA, changes...), 400, "invalid_request")
		f.expect(send("DELETE", themeA, changes...), 400, "invalid_request")
	}
	f.expect(send("PUT", themeA, "X-Sync-Schema-Version", "0"), 400, "invalid_request")
	f.expect(send("PUT", themeA, "If-Match", "", "If-None-Match", etag), 400, "invalid_request")
	for _, path := range []string{"/v1/sync/items/themes/a..b", "/v1/sync/items/themes/.", "/v1/sync/items/other/a", "/v1/sync/items/themes/" + strings.Repeat("a", 129), "/v1/sync/items?since=-1", "/v1/sync/items?includeDeleted=2", "/v1/sync/items?domain=other"} {
		f.expect(f.send("a", "GET", path, nil), 400, "invalid_request")
	}
	for _, request := range []string{"GET /v1/sync", "GET /v1/sync/", "GET /v1/sync/items/", "GET /v1/sync/items/themes", "GET /v1/sync/items//a", "GET /v1/sync//items", "GET /v1/sync/items/themes/a/b", "GET /v1/sync/items/themes/%61", "GET /v1/sync/reset", "HEAD /v1/sync/status", "OPTIONS /v1/sync/status", "POST /v1/sync/items/themes/a"} {
		method, path, _ := strings.Cut(request, " ")
		a := f.send("a", method, path, nil)
		if a.Code != 404 || a.Header().Get("Access-Control-Allow-Origin") != "" {
			t.Errorf("%s answered %d", request, a.Code)
		}
	}
	if got := f.send("a", "GET", themeA, nil).Body.String(); got != "one" {
		t.Fatalf("a refused request changed the item to %q", got)
	}
}

// Adding and deleting leaves nothing behind but the records themselves.
func TestVaultUsageAndLeftovers(t *testing.T) {
	f := newVaultFixture(t)
	for i := range 1000 {
		path := fmt.Sprintf("/v1/sync/items/themes/item-%d", i)
		f.expect(f.remove("a", path, f.create("a", path, "content").body["etag"].(string)), 200, "")
	}
	status := f.send("a", "GET", "/v1/sync/status", nil)
	files, dirs := countFiles(t, f.folder("a"))
	if status.num("usedBytes") != 1000*512 || status.num("itemCount") != 0 || files != 1 || dirs != 3 {
		t.Fatalf("used %d, %d files, %d folders", status.num("usedBytes"), files, dirs)
	}

	// Files of writes cut short go when the vault is next read; the ones in use stay.
	f.create("a", themeA, "kept")
	generation := strconv.FormatInt(f.generation("a"), 10)
	for _, name := range []string{"blobs/" + generation + "/orphan", "blobs/" + generation + "/.sync-1", "blobs/7/old", ".sync-2"} {
		path := filepath.Join(f.folder("a"), name)
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	f.restart()
	if f.send("a", "GET", themeA, nil).Body.String() != "kept" {
		t.Fatal("ciphertext in use was removed")
	}
	if files, dirs := countFiles(t, f.folder("a")); files != 2 || dirs != 3 {
		t.Fatalf("%d files and %d folders left", files, dirs)
	}
}

// Every file reaches the disk before the one that relies on it, and a failed step leaves the last
// good state behind.
func TestVaultWriteOrder(t *testing.T) {
	f := newVaultFixture(t)
	etag := f.create("a", themeA, "one").body["etag"].(string)
	generation := f.generation("a")
	kind := func(file *os.File) string {
		info, err := file.Stat()
		switch {
		case err != nil || info.IsDir():
			return ""
		case strings.Contains(file.Name(), "/blobs/"):
			return "blob"
		case strings.Contains(file.Name(), "/ledgers/"):
			return "ledger"
		}
		return "index"
	}
	failing, order := "", []string{}
	f.fsync = func(file *os.File) error {
		step := kind(file)
		if step == "" {
			return nil
		}
		order = append(order, step)
		if step == failing {
			return syscall.EIO
		}
		return nil
	}
	write := func(content string) answer {
		return f.put("a", themeA, content, generation, keyOne, "If-Match", etag)
	}
	for _, failing = range []string{"blob", "index"} {
		f.expect(write("two"), 500, "internal")
		if f.send("a", "GET", themeA, nil).Body.String() != "one" || f.send("a", "GET", "/v1/sync/status", nil).num("cursor") != 1 {
			t.Fatalf("a failed %s write changed the vault", failing)
		}
		if files, _ := countFiles(t, f.folder("a")); files != 2 {
			t.Fatalf("a failed %s write left %d files", failing, files)
		}
	}
	failing, order = "", nil
	etag = f.expect(write("two"), 200, "").body["etag"].(string)
	if got := strings.Join(order, " "); got != "blob index ledger" {
		t.Fatalf("wrote %s", got)
	}

	// A ledger that could not be written catches up later.
	failing = "ledger"
	f.expect(write("three"), 200, "")
	var ledger vaultLedger
	if _, err := readJSON(f.ledger("a"), &ledger); err != nil || ledger.Revision != 2 {
		t.Fatal(err, ledger)
	}
	failing = ""
	f.Maintain()
	if _, err := readJSON(f.ledger("a"), &ledger); err != nil || ledger.Revision != 3 {
		t.Fatal(err, ledger)
	}

	f.fsync = func(*os.File) error { return syscall.ENOSPC }
	f.expect(f.put("a", "/v1/sync/items/themes/b", "x", generation, keyOne, "If-None-Match", "*"), 507, "store_full")
}
