package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// accountService answers the token check with the status and body its handler picks, and counts.
type accountService struct {
	calls  atomic.Int32
	answer func(w http.ResponseWriter, r *http.Request)
}

func startAccounts(t *testing.T, answer func(w http.ResponseWriter, r *http.Request)) (*accounts, *accountService, *time.Time) {
	t.Helper()
	service := &accountService{answer: answer}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		service.calls.Add(1)
		service.answer(w, r)
	}))
	t.Cleanup(server.Close)
	now := testNow
	return newAccounts(server.URL+"/api/v1/me", "", func() time.Time { return now }), service, &now
}

func TestAccountsReadMe(t *testing.T) {
	a, service, now := startAccounts(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer yca_good" || r.URL.Path != "/api/v1/me" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"account":{"id":"0193b2c4-7d1e-7a00-8f00-000000000001","email":"a@example.com"},"plan":{"id":"free"}}`))
	})
	for range 3 {
		id, err := a.accountOf(context.Background(), "yca_good")
		if err != nil || id != "0193b2c4-7d1e-7a00-8f00-000000000001" {
			t.Fatalf("account %q, %v", id, err)
		}
	}
	if calls := service.calls.Load(); calls != 1 {
		t.Fatalf("asked %d times within five minutes", calls)
	}
	*now = now.Add(accountTTL)
	if _, err := a.accountOf(context.Background(), "yca_good"); err != nil || service.calls.Load() != 2 {
		t.Fatalf("not asked again after five minutes: %v, %d calls", err, service.calls.Load())
	}
}

func TestAccountsRefused(t *testing.T) {
	status := http.StatusUnauthorized
	a, service, now := startAccounts(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(status) })
	for range 2 {
		if _, err := a.accountOf(context.Background(), "yca_bad"); !errors.Is(err, errSignedOut) {
			t.Fatalf("err %v", err)
		}
	}
	if service.calls.Load() != 1 {
		t.Fatalf("a refused token asked %d times at once", service.calls.Load())
	}
	*now = now.Add(refusedTTL)
	status = http.StatusForbidden // a disabled account
	if _, err := a.accountOf(context.Background(), "yca_bad"); !errors.Is(err, errSignedOut) || service.calls.Load() != 2 {
		t.Fatalf("err %v after %d calls", err, service.calls.Load())
	}
}

func TestAccountsUnavailable(t *testing.T) {
	cases := map[string]func(w http.ResponseWriter, r *http.Request){
		"server error": func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusInternalServerError) },
		"rate limited": func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusTooManyRequests) },
		"no account":   func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(`{"account":{}}`)) },
		"odd account":  func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(`{"accountId":"a b"}`)) },
		"not json":     func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(`<html>`)) },
		"redirect away": func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "https://example.com/", http.StatusFound)
		},
	}
	for name, answer := range cases {
		a, service, _ := startAccounts(t, answer)
		for range 2 {
			if _, err := a.accountOf(context.Background(), "yca_x"); err == nil || errors.Is(err, errSignedOut) {
				t.Fatalf("%s: err %v", name, err)
			}
		}
		if service.calls.Load() != 2 {
			t.Errorf("%s: an answer that tells nothing was kept", name)
		}
	}
}

func TestAccountsExpiresAt(t *testing.T) {
	var expires string
	a, service, now := startAccounts(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"accountId":"acct-1","expiresAt":` + expires + `}`))
	})
	expires = strconv.FormatInt(testNow.Add(time.Minute).UnixMilli(), 10)
	if id, err := a.accountOf(context.Background(), "t1"); err != nil || id != "acct-1" {
		t.Fatalf("account %q, %v", id, err)
	}
	*now = now.Add(time.Minute)
	expires = strconv.FormatInt(now.Add(time.Minute).UnixMilli(), 10)
	if _, err := a.accountOf(context.Background(), "t1"); err != nil || service.calls.Load() != 2 {
		t.Fatalf("kept past the token's expiry: %v, %d calls", err, service.calls.Load())
	}
	expires = `"` + now.Add(-time.Second).UTC().Format(time.RFC3339) + `"`
	if _, err := a.accountOf(context.Background(), "t2"); !errors.Is(err, errSignedOut) {
		t.Fatalf("an expired token: %v", err)
	}
}

func TestAccountsOneAskAtOnce(t *testing.T) {
	release := make(chan struct{})
	a, service, _ := startAccounts(t, func(w http.ResponseWriter, r *http.Request) {
		<-release
		_, _ = w.Write([]byte(`{"accountId":"acct-1"}`))
	})
	var wg sync.WaitGroup
	errs := make(chan error, 10)
	for range 10 {
		wg.Go(func() {
			if _, err := a.accountOf(context.Background(), "same"); err != nil {
				errs <- err
			}
		})
	}
	for service.calls.Load() == 0 {
		time.Sleep(time.Millisecond)
	}
	close(release)
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Error(err)
	}
	if calls := service.calls.Load(); calls != 1 {
		t.Fatalf("asked %d times", calls)
	}
}

func TestAccountsGiveUpWithTheRequest(t *testing.T) {
	release := make(chan struct{})
	defer close(release)
	a, _, _ := startAccounts(t, func(w http.ResponseWriter, r *http.Request) { <-release })
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := a.accountOf(ctx, "slow"); !errors.Is(err, context.Canceled) {
		t.Fatalf("err %v", err)
	}
}

func TestAccountsSecret(t *testing.T) {
	var got string
	a, _, _ := startAccounts(t, func(w http.ResponseWriter, r *http.Request) {
		got = r.Header.Get(verifySecretHeader)
		_, _ = w.Write([]byte(`{"accountId":"acct-1"}`))
	})
	a.secret = "s3cret"
	if _, err := a.accountOf(context.Background(), "t"); err != nil || got != "s3cret" {
		t.Fatalf("secret %q, %v", got, err)
	}
}

func TestAccountsEvict(t *testing.T) {
	now := testNow
	a := newAccounts("https://example.com", "", func() time.Time { return now })
	for i := range maxAccounts {
		var key [32]byte
		key[0], key[1] = byte(i), byte(i>>8)
		until := now.Add(time.Minute)
		if i%2 == 0 {
			until = now.Add(-time.Second)
		}
		a.cache[key] = knownAccount{id: "a", until: until}
	}
	a.evict()
	if n := len(a.cache); n != maxAccounts/2 {
		t.Fatalf("%d left after dropping the expired", n)
	}
	for i := range maxAccounts {
		var key [32]byte
		key[0], key[1], key[2] = byte(i), byte(i>>8), 1
		a.cache[key] = knownAccount{id: "a", until: now.Add(time.Minute)}
	}
	a.evict()
	if n := len(a.cache); n >= maxAccounts*9/10 || n < maxAccounts*8/10 {
		t.Fatalf("%d left of a full cache", n)
	}
}
