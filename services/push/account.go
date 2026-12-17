package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// verifySecretHeader carries PUSH_VERIFY_SECRET to an account service that asks for one.
	verifySecretHeader = "X-Push-Verify-Secret"

	accountTTL     = 5 * time.Minute
	refusedTTL     = 30 * time.Second
	accountTimeout = 5 * time.Second
	maxAccounts    = 10_000
	maxAccountBody = 16 * 1024
)

var (
	errSignedOut = errors.New("the access token is not a signed-in account's")
	accountIDs   = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
)

// accounts asks the account service whose access token a request carries, as the relay does with
// KETTU_RELAY_VERIFY_URL, and keeps each answer a while so a busy host asks once every few minutes.
type accounts struct {
	url    string
	secret string
	client *http.Client
	now    func() time.Time

	mu       sync.Mutex
	cache    map[[32]byte]knownAccount
	inflight map[[32]byte]*lookup
}

type knownAccount struct {
	id    string // empty for a token the service refused
	until time.Time
}

type lookup struct {
	done chan struct{}
	id   string
	err  error
}

func newAccounts(url, secret string, now func() time.Time) *accounts {
	return &accounts{
		url:    url,
		secret: secret,
		// Never follow a redirect, which would carry the access token somewhere else.
		client: &http.Client{
			Timeout:       accountTimeout,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		now:      now,
		cache:    map[[32]byte]knownAccount{},
		inflight: map[[32]byte]*lookup{},
	}
}

// accountOf is the id of the account the access token is signed in to, errSignedOut when it is
// none, or another error when the account service cannot tell now.
func (a *accounts) accountOf(ctx context.Context, token string) (string, error) {
	key := sha256.Sum256([]byte(token))
	a.mu.Lock()
	if known, ok := a.cache[key]; ok && a.now().Before(known.until) {
		a.mu.Unlock()
		if known.id == "" {
			return "", errSignedOut
		}
		return known.id, nil
	}
	// Requests that carry the same token at once wait for one answer.
	l, ok := a.inflight[key]
	if !ok {
		l = &lookup{done: make(chan struct{})}
		a.inflight[key] = l
		go a.resolve(key, token, l)
	}
	a.mu.Unlock()
	select {
	case <-l.done:
		return l.id, l.err
	case <-ctx.Done():
		return "", ctx.Err()
	}
}

func (a *accounts) resolve(key [32]byte, token string, l *lookup) {
	id, until, err := a.ask(token)
	a.mu.Lock()
	delete(a.inflight, key)
	if err == nil || errors.Is(err, errSignedOut) {
		if len(a.cache) >= maxAccounts {
			a.evict()
		}
		a.cache[key] = knownAccount{id: id, until: until}
	}
	a.mu.Unlock()
	l.id, l.err = id, err
	close(l.done)
}

// evict drops the answers that have run out and, while the cache is still full, a tenth of it.
func (a *accounts) evict() {
	now := a.now()
	for key, known := range a.cache {
		if !now.Before(known.until) {
			delete(a.cache, key)
		}
	}
	for key := range a.cache {
		if len(a.cache) < maxAccounts*9/10 {
			break
		}
		delete(a.cache, key)
	}
}

// ask asks the account service once: the account and how long to believe it.
func (a *accounts) ask(token string) (string, time.Time, error) {
	ctx, cancel := context.WithTimeout(context.Background(), accountTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, a.url, nil)
	if err != nil {
		return "", time.Time{}, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "application/json")
	if a.secret != "" {
		req.Header.Set(verifySecretHeader, a.secret)
	}
	resp, err := a.client.Do(req)
	if err != nil {
		return "", time.Time{}, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxAccountBody+1))
	if err != nil {
		return "", time.Time{}, err
	}
	now := a.now()
	switch {
	case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
		return "", now.Add(refusedTTL), errSignedOut
	case resp.StatusCode != http.StatusOK:
		return "", time.Time{}, fmt.Errorf("the account service answered %d", resp.StatusCode)
	case len(body) > maxAccountBody:
		return "", time.Time{}, errors.New("the account service's answer is too long")
	}
	id, expires, ok := readAccount(body)
	if !ok {
		return "", time.Time{}, errors.New("the account service's answer names no account")
	}
	until := now.Add(accountTTL)
	if !expires.IsZero() && expires.Before(until) {
		until = expires
	}
	if !until.After(now) {
		return "", now.Add(refusedTTL), errSignedOut
	}
	return id, until, nil
}

// readAccount reads the answers the relay's token check reads: an introspection's
// {"accountId", "expiresAt"} or /api/v1/me's {"account": {"id"}}, expiresAt in ms or RFC 3339.
func readAccount(body []byte) (id string, expires time.Time, ok bool) {
	var root struct {
		AccountID string          `json:"accountId"`
		Account   json.RawMessage `json:"account"`
		ExpiresAt json.RawMessage `json:"expiresAt"`
	}
	if json.Unmarshal(body, &root) != nil {
		return "", time.Time{}, false
	}
	id = strings.TrimSpace(root.AccountID)
	if id == "" && len(root.Account) > 0 {
		var account struct {
			ID string `json:"id"`
		}
		if json.Unmarshal(root.Account, &account) == nil {
			id = strings.TrimSpace(account.ID)
		}
	}
	if !accountIDs.MatchString(id) {
		return "", time.Time{}, false
	}
	raw := bytes.TrimSpace(root.ExpiresAt)
	switch {
	case len(raw) == 0 || string(raw) == "null":
	case raw[0] == '"':
		var text string
		if json.Unmarshal(raw, &text) != nil {
			return "", time.Time{}, false
		}
		parsed, err := time.Parse(time.RFC3339, text)
		if err != nil {
			return "", time.Time{}, false
		}
		expires = parsed
	default:
		ms, err := strconv.ParseInt(string(raw), 10, 64)
		if err != nil || ms <= 0 {
			return "", time.Time{}, false
		}
		expires = time.UnixMilli(ms)
	}
	return id, expires, true
}
