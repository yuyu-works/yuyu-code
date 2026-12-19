package tokencheck

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

type tokenVectors struct {
	Keys struct {
		RelayToken struct{ ID, PublicKey string }
	}
	Revocations []struct {
		RegionID, Nonce string
		Snapshot        Revocations
	}
	Tokens []struct {
		Name, Token, Role, RegionID, Expect, Account, Family string
		Now                                                  int64
	}
}

func loadTokenVectors(t *testing.T) (tokenVectors, PublicKeys) {
	t.Helper()
	b, err := os.ReadFile("../node/testdata/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v tokenVectors
	if err := json.Unmarshal(b, &v); err != nil {
		t.Fatal(err)
	}
	keys, err := ParsePublicKeys(map[string]string{v.Keys.RelayToken.ID: v.Keys.RelayToken.PublicKey})
	if err != nil {
		t.Fatal(err)
	}
	return v, keys
}

func TestN01N02TokenVectors(t *testing.T) {
	v, keys := loadTokenVectors(t)
	if len(v.Tokens) == 0 {
		t.Fatal("no token vectors")
	}
	for _, c := range v.Tokens {
		now := func() time.Time { return time.UnixMilli(c.Now) }
		var verifier *Verifier
		if c.Role == "main" {
			var err error
			// A kr2. token must not be shown to the endpoint either.
			verifier, err = NewVerifier(keys, func(context.Context, string) (*Grant, error) {
				if c.Token != "" {
					t.Errorf("%s: the token went to the verify endpoint", c.Name)
				}
				return nil, nil
			})
			if err != nil {
				t.Fatal(err)
			}
			verifier.now = now
		} else {
			verifier = NewNodeVerifier(now)
			if g, _ := verifier.Verify(context.Background(), c.Token); g != nil {
				t.Errorf("%s: taken before the node has a role", c.Name)
			}
			verifier.SetRole(NodeRole{Region: c.RegionID, Official: c.Role == "official", Keys: keys})
		}
		grant, err := Admission{Verifier: verifier}.Host(context.Background(), "", c.Token)
		if c.Expect != "ok" {
			if err != relay.ErrUnauthorized {
				t.Errorf("%s: got %+v %v", c.Name, grant, err)
			}
			continue
		}
		if err != nil {
			t.Errorf("%s: %v", c.Name, err)
			continue
		}
		if g := grant.(*Grant); g.Account != c.Account || g.Family != c.Family {
			t.Errorf("%s: got %+v", c.Name, g)
		}
	}
}

// N26: at an official node a computer and a phone reach each other whichever token each brings.
func TestN26MixedTokensMeetAtAnOfficialNode(t *testing.T) {
	v, keys := loadTokenVectors(t)
	tokens := map[string]string{}
	for _, c := range v.Tokens {
		tokens[c.Name] = c.Token
	}
	verifier := NewNodeVerifier(func() time.Time { return time.UnixMilli(v.Tokens[0].Now) })
	verifier.SetRole(NodeRole{Region: "jp-1", Official: true, Keys: keys})
	admission := Admission{Verifier: verifier}
	both := []string{tokens["kr1 at an official node"], tokens["kr2 at its official node"]}
	for _, computer := range both {
		host, err := admission.Host(context.Background(), "", computer)
		if err != nil {
			t.Fatal(err)
		}
		for _, phone := range both {
			if _, err := admission.DeviceGrant(context.Background(), "", relay.DeviceMessage{HasCredential: true, Credential: phone}, host); err != nil {
				t.Errorf("computer %.4s, phone %.4s: %v", computer, phone, err)
			}
		}
	}
}
