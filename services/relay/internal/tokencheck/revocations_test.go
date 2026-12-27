package tokencheck

import (
	"crypto/ed25519"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

func revocationRelay(t *testing.T, v *Verifier) *relay.Relay {
	t.Helper()
	core, err := relay.New(relay.Options{
		Admission: Admission{Verifier: v},
		Origin:    func(*http.Request) string { return "https://relay.example.com" },
		Address:   func(*http.Request) string { return "127.0.0.1" },
	})
	if err != nil {
		t.Fatal(err)
	}
	return core
}

func TestRevocationVectors(t *testing.T) {
	vectors, keys := loadTokenVectors(t)
	if len(vectors.Revocations) != 3 {
		t.Fatal("missing revocation vectors")
	}
	for _, c := range vectors.Revocations {
		t.Run(c.RegionID, func(t *testing.T) {
			v, err := NewVerifier(keys, nil)
			if err != nil {
				t.Fatal(err)
			}
			if c.RegionID != "main" {
				v = NewNodeVerifier(time.Now)
				v.SetRole(NodeRole{Region: c.RegionID, Keys: keys})
			}
			core := revocationRelay(t, v)
			if v.ApplyRevocations(core, relay.NewToken(), c.Snapshot) || !v.ApplyRevocations(core, c.Nonce, c.Snapshot) {
				t.Fatal("expected only the original nonce to work")
			}
			for _, id := range c.Snapshot.Families {
				if !v.Revoked(id) {
					t.Fatal("missing revoked login")
				}
			}
		})
	}
}

func TestRevocationLimitsAndExpiry(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		pub, key, err := ed25519.GenerateKey(nil)
		if err != nil {
			t.Fatal(err)
		}
		v, err := NewVerifier(PublicKeys{"k1": pub}, nil)
		if err != nil {
			t.Fatal(err)
		}
		core := revocationRelay(t, v)
		apply := func(ids []string) bool {
			nonce := relay.NewToken()
			sig := ed25519.Sign(key, RevocationMessage("main", nonce, ids))
			return v.ApplyRevocations(core, nonce, Revocations{"k1", ids, relay.Encode(sig)})
		}
		ids := make([]string, maxRevocations+1)
		for i := range ids {
			ids[i] = strconv.Itoa(i)
		}
		if !apply(ids[:maxRevocations]) || !v.Revoked(ids[maxRevocations-1]) {
			t.Fatal("failed to apply the largest allowed snapshot")
		}
		expires := time.Now().Add(MaxTokenTTL + TokenGrace)
		time.Sleep(2 * time.Hour)
		if !v.Revoked("0") {
			t.Fatal("snapshot expired after only two hours")
		}
		time.Sleep(time.Until(expires) - time.Second)
		if !v.Revoked("0") {
			t.Fatal("snapshot expired before the maximum token lifetime plus grace")
		}
		for _, bad := range [][]string{nil, ids, {"invalid id"}, {""}, {strings.Repeat("a", 65)}, {"other", "other"}} {
			if apply(bad) || !v.Revoked("0") || v.Revoked("other") || v.Revoked(ids[maxRevocations]) {
				t.Fatal("invalid snapshot replaced the last valid one")
			}
		}
		time.Sleep(time.Second)
		if v.Revoked("0") {
			t.Fatal("invalid updates extended the last valid snapshot")
		}
		if !apply([]string{"old"}) || !apply([]string{}) || v.Revoked("old") {
			t.Fatal("a fresh empty snapshot did not replace the old one")
		}
	})
}
