package tokencheck

import (
	"crypto/ed25519"
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

func TestRDAdmission(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	now := time.UnixMilli(1800000000000)
	role := NodeRole{Region: "sample", Keys: PublicKeys{"k1": pub}}
	v := NewNodeVerifier(func() time.Time { return now })
	v.SetRole(role)
	a := RDAdmission{Verifier: v}
	issue := func(region, account, family string, generation any, lifetime time.Duration, context string) string {
		b, err := json.Marshal(map[string]any{"k": "k1", "n": region, "a": account, "f": family, "i": now.UnixMilli(), "e": now.Add(lifetime).UnixMilli(), "rd": generation})
		if err != nil {
			t.Fatal(err)
		}
		payload := relay.Encode(b)
		return NodeTokenPrefix + payload + "." + relay.Encode(ed25519.Sign(priv, []byte(context+payload)))
	}
	makeToken := func(account, family string, generation any) string {
		return issue("sample", account, family, generation, time.Minute, NodeTokenContext)
	}
	good := makeToken("acct", "host", 7)
	ctx := t.Context()
	host, err := a.Host(ctx, "", good)
	if err != nil || time.Until(host.Deadline()) > time.Minute || time.Until(host.Deadline()) < 55*time.Second {
		t.Fatal("incorrect corrected deadline", err)
	}
	connect := func(token string) relay.DeviceMessage {
		return relay.DeviceMessage{HasCredential: true, Credential: token}
	}
	device := makeToken("acct", "viewer", 7)
	if err := a.Device(ctx, "", connect(device), host); err != nil {
		t.Fatal(err)
	}
	main := signTestToken(t, priv, "k1", "acct", "host", now, now.Add(time.Hour))
	for name, bad := range map[string]string{
		"missing": "", "main": main, "access": "opaque", "tampered": good + "x",
		"context":  issue("sample", "acct", "host", 7, time.Minute, RelayTokenContext),
		"node":     issue("other", "acct", "host", 7, time.Minute, NodeTokenContext),
		"too long": issue("sample", "acct", "host", 7, time.Hour+time.Millisecond, NodeTokenContext),
		"null":     makeToken("acct", "host", nil), "zero": makeToken("acct", "host", 0), "negative": makeToken("acct", "host", -1),
		"fraction": makeToken("acct", "host", 1.5), "string": makeToken("acct", "host", "7"), "unsafe": makeToken("acct", "host", maxSafeInt+1),
	} {
		if _, err := a.Host(ctx, "", bad); err != relay.ErrUnauthorized || a.Device(ctx, "", connect(bad), host) != relay.ErrForbidden {
			t.Errorf("accepted %s", name)
		}
	}
	for _, bad := range []string{makeToken("other", "host", 7), makeToken("acct", "host", 8)} {
		if a.Device(ctx, "", connect(bad), host) != relay.ErrForbidden {
			t.Error("changed account or generation")
		}
		if _, err := a.Renew(ctx, "", host, bad); err != relay.ErrUnauthorized {
			t.Error("changed host grant")
		}
	}
	if _, err := a.Renew(ctx, "", host, device); err != relay.ErrUnauthorized {
		t.Error("switched login")
	}
	now = now.Add(30 * time.Second)
	later, err := a.Renew(ctx, "", host, makeToken("acct", "host", 7))
	if err != nil || !later.(*Grant).Expires.After(host.(*Grant).Expires) {
		t.Fatal("failed to extend login", err)
	}
	now = now.Add(30 * time.Second)
	if _, err := a.Host(ctx, "", good); err != relay.ErrUnauthorized {
		t.Error("expiry grace on dedicated path")
	}
	if _, err := (Admission{Verifier: v}).Host(ctx, "", good); err != nil {
		t.Error("ordinary grace changed")
	}
	role.Official = true
	v.SetRole(role)
	if _, err := a.Host(ctx, "", makeToken("acct", "host", 7)); err != relay.ErrUnauthorized {
		t.Error("official role eligible")
	}
	if _, err := (Admission{Verifier: v}).Host(ctx, "", main); err != nil {
		t.Error("ordinary official admission changed")
	}
}

func TestRDGrantVector(t *testing.T) {
	b, err := os.ReadFile("../node/testdata/rd.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Now                                       int64
		RegionID, TokenKey, A, F, Token, Ordinary string
	}
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	keys, err := ParsePublicKeys(map[string]string{"k1": f.TokenKey})
	if err != nil {
		t.Fatal(err)
	}
	v := NewNodeVerifier(func() time.Time { return time.UnixMilli(f.Now) })
	v.SetRole(NodeRole{Region: f.RegionID, Keys: keys})
	a := RDAdmission{Verifier: v}
	g := a.check(f.Token)
	if g == nil || g.Account != f.A || g.Family != f.F || g.rdGeneration != 7 || a.check(f.Ordinary) != nil {
		t.Fatal("grant scope")
	}
}
