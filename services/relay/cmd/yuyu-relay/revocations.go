package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/tokencheck"
	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

func (rt *relayRuntime) watchRevocations(ctx context.Context) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		rt.fetchRevocations(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// Use the configured verifier directly. Never forward its secret on a redirect.
func (rt *relayRuntime) fetchRevocations(ctx context.Context) bool {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rt.cfg.VerifyURL, nil)
	if err != nil {
		return false
	}
	nonce := relay.NewToken()
	req.Header.Set("X-Relay-Verify-Secret", rt.cfg.VerifySecret)
	req.Header.Set("X-Relay-Revocations", nonce)
	client := http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return false
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return false
	}
	const limit = 1 << 20
	body, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	var answer struct {
		Revocations tokencheck.Revocations `json:"revocations"`
	}
	if err != nil || len(body) > limit || json.Unmarshal(body, &answer) != nil || !rt.tokens.ApplyRevocations(rt.core, nonce, answer.Revocations) {
		return false
	}
	if rt.webhooks != nil {
		rt.webhooks.RevokeStale()
	}
	return true
}
