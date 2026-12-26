package tokencheck

import (
	"crypto/ed25519"
	"encoding/json"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

const (
	maxRevocations = 16_384
	// MaxRevocationResponse bounds the full response, including heartbeat metadata.
	MaxRevocationResponse = 1 << 20
	// Keep the last valid snapshot for the longest token lifetime plus grace if updates stop.
	revocationWindow = MaxTokenTTL + TokenGrace
)

// Revocations is a bounded snapshot for one relay, signed over the compact
// JSON array and bound to this request even on a loopback HTTP connection.
type Revocations struct {
	Key       string   `json:"key"`
	Families  []string `json:"families"`
	Signature string   `json:"signature"`
}

type revokedFamilies struct {
	ids   map[string]struct{}
	until time.Time
}

// RevocationMessage binds the exact family array to the audience and request.
func RevocationMessage(region, nonce string, families []string) []byte {
	raw, _ := json.Marshal(families)
	return append([]byte("yuyu-relay-revocations/1\n"+region+"\n"+nonce+"\n"), raw...)
}

// ApplyRevocations checks against the keys already trusted by this relay.
// A failed update leaves the last good snapshot in place.
func (v *Verifier) ApplyRevocations(core *relay.Relay, nonce string, update Revocations) bool {
	region, keys := "main", v.keys
	if v.node != nil {
		role := v.node.role.Load()
		if role == nil {
			return false
		}
		region, keys = role.Region, role.Keys
	}
	key := keys[update.Key]
	sig, ok := relay.Decode(update.Signature)
	if len(key) != ed25519.PublicKeySize || !ok || nonce == "" || update.Families == nil || len(update.Families) > maxRevocations {
		return false
	}
	if !ed25519.Verify(key, RevocationMessage(region, nonce, update.Families), sig) {
		return false
	}

	// Family IDs are globally unique per login. A sponsor gets the same
	// node-specific aliases as in its tokens.
	ids := make(map[string]struct{}, len(update.Families))
	for _, id := range update.Families {
		if _, duplicate := ids[id]; duplicate || !claimID.MatchString(id) {
			return false
		}
		ids[id] = struct{}{}
	}
	// Publish before walking sockets so new admissions and cached grants are
	// covered too. Revoke remembers its predicate for checks already in flight.
	v.revoked.Store(&revokedFamilies{ids: ids, until: time.Now().Add(revocationWindow)})
	if len(ids) > 0 {
		core.Revoke(func(g relay.Grant) bool {
			grant, ok := g.(*Grant)
			return ok && grant != nil && v.Revoked(grant.Family)
		})
	}
	return true
}

func (v *Verifier) Revoked(family string) bool {
	current := v.revoked.Load()
	if current == nil {
		return false
	}
	_, found := current.ids[family]
	return found && time.Now().Before(current.until)
}
