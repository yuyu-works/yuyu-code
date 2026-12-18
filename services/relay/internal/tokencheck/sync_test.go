package tokencheck

import (
	"crypto/ed25519"
	"encoding/json"
	"maps"
	"strings"
	"testing"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

func TestSyncTokens(t *testing.T) {
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	keys := PublicKeys{"k1": public}
	now := time.UnixMilli(1_800_000_000_000)
	sign := func(prefix, context string, changes map[string]any) string {
		claims := map[string]any{
			"k": "k1", "a": "0193-account", "f": "0193-device", "i": now.UnixMilli(), "e": now.UnixMilli() + 30_000,
			"q": 1 << 30, "o": "rw",
		}
		maps.Copy(claims, changes)
		raw, err := json.Marshal(claims)
		if err != nil {
			t.Fatal(err)
		}
		payload := relay.Encode(raw)
		return prefix + payload + "." + relay.Encode(ed25519.Sign(private, []byte(context+payload)))
	}
	good := sign(SyncTokenPrefix, SyncTokenContext, nil)
	if grant, ok := VerifySyncToken(good, keys, now); !ok || grant != (SyncGrant{Account: "0193-account", QuotaBytes: 1 << 30}) {
		t.Fatalf("unexpected grant %+v %v", grant, ok)
	}
	digest := strings.Repeat("ab", 16)
	purge := sign(SyncTokenPrefix, SyncTokenContext, map[string]any{"o": "purge", "a": digest, "f": "", "q": 0})
	if grant, ok := VerifySyncToken(purge, keys, now); !ok || grant != (SyncGrant{Account: digest, Purge: true}) {
		t.Fatalf("unexpected purge grant %+v %v", grant, ok)
	}

	if _, ok := VerifySyncToken(good, keys, now.Add(30*time.Second)); ok {
		t.Error("an expired credential is taken")
	}
	if _, ok := VerifySyncToken(good, keys, now.Add(-time.Millisecond)); ok {
		t.Error("a credential from the future is taken")
	}
	if _, ok := VerifySyncToken(good, PublicKeys{"k1": make(ed25519.PublicKey, 32)}, now); ok {
		t.Error("another key's signature is taken")
	}
	for name, token := range map[string]string{
		"relay token":            sign(RelayTokenPrefix, RelayTokenContext, nil),
		"renamed relay token":    sign(SyncTokenPrefix, RelayTokenContext, nil),
		"account token":          "yca_" + strings.Repeat("a", 43),
		"long life":              sign(SyncTokenPrefix, SyncTokenContext, map[string]any{"e": now.UnixMilli() + 30_001}),
		"no quota":               sign(SyncTokenPrefix, SyncTokenContext, map[string]any{"q": 0}),
		"unknown operation":      sign(SyncTokenPrefix, SyncTokenContext, map[string]any{"o": "all"}),
		"no operation":           sign(SyncTokenPrefix, SyncTokenContext, map[string]any{"o": ""}),
		"unknown key":            sign(SyncTokenPrefix, SyncTokenContext, map[string]any{"k": "k2"}),
		"unknown claim":          sign(SyncTokenPrefix, SyncTokenContext, map[string]any{"x": 1}),
		"purge by account":       sign(SyncTokenPrefix, SyncTokenContext, map[string]any{"o": "purge"}),
		"path in account":        sign(SyncTokenPrefix, SyncTokenContext, map[string]any{"a": "../x"}),
		"extra part":             good + ".x",
		"empty":                  "",
		"cut short":              good[:len(good)-4],
		"changed after the sign": strings.Replace(good, ".", ".e", 1),
	} {
		if _, ok := VerifySyncToken(token, keys, now); ok {
			t.Errorf("%s is taken", name)
		}
	}
	verifier, err := NewVerifier(keys, nil)
	if err != nil {
		t.Fatal(err)
	}
	if grant, err := verifier.Verify(t.Context(), good); grant != nil || err != nil {
		t.Error("a sync credential signs in to the relay")
	}
}
