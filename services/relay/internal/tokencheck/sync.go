package tokencheck

import (
	"bytes"
	"crypto/ed25519"
	"encoding/json"
	"regexp"
	"strings"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

const (
	// SyncTokenPrefix marks a credential an account service signs for one sync request.
	SyncTokenPrefix = "ks1."
	// SyncTokenContext keeps its signature apart from a relay token's, which uses the same key.
	SyncTokenContext = "kettu-sync-token/1\n"
	// MaxSyncTokenTTL is the longest life of a sync credential. Both services run on one computer,
	// so no clock difference is allowed for.
	MaxSyncTokenTTL = 30 * time.Second
)

var accountDigest = regexp.MustCompile(`^[0-9a-f]{32}$`)

// SyncGrant is what a sync credential allows.
type SyncGrant struct {
	// Account is the account id, or the digest of one that is gone when Purge is set.
	Account    string
	QuotaBytes int64
	Purge      bool
}

// VerifySyncToken checks a ks1. credential. It takes neither account tokens nor kr1. relay tokens.
func VerifySyncToken(token string, keys PublicKeys, now time.Time) (SyncGrant, bool) {
	rest, ok := strings.CutPrefix(token, SyncTokenPrefix)
	if !ok {
		return SyncGrant{}, false
	}
	payload, signature, ok := strings.Cut(rest, ".")
	if !ok || payload == "" || len(payload) > maxPayload {
		return SyncGrant{}, false
	}
	raw, ok := relay.Decode(payload)
	if !ok {
		return SyncGrant{}, false
	}
	var claims struct {
		Key       string `json:"k"`
		Account   string `json:"a"`
		Family    string `json:"f"`
		Issued    int64  `json:"i"`
		Expires   int64  `json:"e"`
		Quota     int64  `json:"q"`
		Operation string `json:"o"`
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&claims) != nil || decoder.More() {
		return SyncGrant{}, false
	}
	key := keys[claims.Key]
	sig, ok := relay.Decode(signature)
	if key == nil || !ok || len(sig) != ed25519.SignatureSize ||
		!ed25519.Verify(key, []byte(SyncTokenContext+payload), sig) {
		return SyncGrant{}, false
	}
	at := now.UnixMilli()
	if claims.Issued > at || claims.Expires <= at || claims.Expires-claims.Issued > MaxSyncTokenTTL.Milliseconds() {
		return SyncGrant{}, false
	}
	switch claims.Operation {
	case "rw":
		if !claimID.MatchString(claims.Account) || !claimID.MatchString(claims.Family) || claims.Quota <= 0 {
			return SyncGrant{}, false
		}
		return SyncGrant{Account: claims.Account, QuotaBytes: claims.Quota}, true
	case "purge":
		if !accountDigest.MatchString(claims.Account) {
			return SyncGrant{}, false
		}
		return SyncGrant{Account: claims.Account, Purge: true}, true
	}
	return SyncGrant{}, false
}
