package main

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base32"
	"encoding/base64"
	"encoding/json"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// The protocol of the hosts' src/shared/remote/push.ts, which these mirror.
const (
	pushPath        = "/v1/push"
	hostKeyHeader   = "Kettu-Host-Key"
	signatureHeader = "Kettu-Signature"
	requestContext  = "kettu-push-request/1"

	maxClockSkew  = 5 * time.Minute
	maxBody       = 8192
	maxSealed     = 3000
	minAlertTTL   = 60
	maxAlertTTL   = 24 * 60 * 60
	minStaleAfter = 60
	maxStaleAfter = 8 * 60 * 60
	maxSafeInt    = 1<<53 - 1
)

var (
	// An APNs device or Live Activity token: its bytes in lowercase hex, which Apple says may grow.
	apnsToken  = regexp.MustCompile(`^(?:[0-9a-f]{2}){16,200}$`)
	base64url  = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	collapseID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	hostIDs    = base32.StdEncoding.WithPadding(base32.NoPadding)
	headerB64  = base64.RawURLEncoding.Strict()
)

// pushRequest is a request's body as the gateway reads it.
type pushRequest struct {
	time        int64 // when the host sent it, in ms since the epoch
	token       string
	environment string // production or sandbox
	push        gatewayPush
}

// gatewayPush is what the host asks Apple to deliver, sealed so only the device reads it.
type gatewayPush struct {
	kind       string // alert, background or liveactivity
	event      string // a Live Activity's: start, update or end
	sealed     string
	attributes string // a Live Activity start's fixed attributes, sealed
	collapse   string // an alert's collapse id
	ttl        int64  // an alert's lifetime in seconds; 0 when the host gave none
	staleAfter int64  // seconds until a Live Activity's state is stale; 0 when the host gave none
}

// parseRequest reads a body as the hosts' parsePushRequest does; ok is false when it is not one.
func parseRequest(body []byte) (req pushRequest, ok bool) {
	if len(body) > maxBody {
		return pushRequest{}, false
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(body, &fields) != nil || fields == nil {
		return pushRequest{}, false
	}
	if req.time, ok = safeInteger(fields["time"]); !ok || req.time < 0 {
		return pushRequest{}, false
	}
	if req.token, ok = stringField(fields["token"]); !ok || !apnsToken.MatchString(req.token) {
		return pushRequest{}, false
	}
	req.environment, _ = stringField(fields["environment"])
	if req.environment != "production" && req.environment != "sandbox" {
		return pushRequest{}, false
	}
	if req.push, ok = parsePush(fields["push"]); !ok {
		return pushRequest{}, false
	}
	return req, true
}

func parsePush(raw json.RawMessage) (p gatewayPush, ok bool) {
	var fields map[string]json.RawMessage
	if len(raw) == 0 || json.Unmarshal(raw, &fields) != nil || fields == nil {
		return gatewayPush{}, false
	}
	if p.sealed, ok = sealedField(fields["sealed"]); !ok {
		return gatewayPush{}, false
	}
	p.kind, _ = stringField(fields["type"])
	switch p.kind {
	case "alert":
		if p.collapse, ok = stringField(fields["collapse"]); !ok || !collapseID.MatchString(p.collapse) {
			return gatewayPush{}, false
		}
		if raw, given := fields["ttl"]; given {
			if p.ttl, ok = boundedInteger(raw, minAlertTTL, maxAlertTTL); !ok {
				return gatewayPush{}, false
			}
		}
	case "background":
	case "liveactivity":
		p.event, _ = stringField(fields["event"])
		switch p.event {
		case "start":
			if p.attributes, ok = sealedField(fields["attributes"]); !ok {
				return gatewayPush{}, false
			}
		case "update", "end":
		default:
			return gatewayPush{}, false
		}
		// The hosts' parser reads no staleAfter on an end.
		if raw, given := fields["staleAfter"]; given && p.event != "end" {
			if p.staleAfter, ok = boundedInteger(raw, minStaleAfter, maxStaleAfter); !ok {
				return gatewayPush{}, false
			}
		}
	default:
		return gatewayPush{}, false
	}
	return p, true
}

// stringField reads a JSON string; ok is false for anything else, null and an absent field included.
func stringField(raw json.RawMessage) (string, bool) {
	var value string
	if len(raw) == 0 || raw[0] != '"' || json.Unmarshal(raw, &value) != nil {
		return "", false
	}
	return value, true
}

func sealedField(raw json.RawMessage) (string, bool) {
	value, ok := stringField(raw)
	return value, ok && len(value) <= maxSealed && base64url.MatchString(value)
}

// safeInteger reads a JSON number that JavaScript's Number.isSafeInteger takes, as 1.0 or 1e3.
func safeInteger(raw json.RawMessage) (int64, bool) {
	if len(raw) == 0 || (raw[0] != '-' && (raw[0] < '0' || raw[0] > '9')) {
		return 0, false
	}
	value, err := strconv.ParseFloat(string(raw), 64)
	if err != nil || value != math.Trunc(value) || math.Abs(value) > maxSafeInt {
		return 0, false
	}
	return int64(value), true
}

func boundedInteger(raw json.RawMessage, low, high int64) (int64, bool) {
	value, ok := safeInteger(raw)
	return value, ok && value >= low && value <= high
}

// hostID is a host's id, the relay's: the first 16 bytes of the SHA-256 of its Ed25519 public key
// in lowercase base32 without padding.
func hostID(key ed25519.PublicKey) string {
	sum := sha256.Sum256(key)
	return strings.ToLower(hostIDs.EncodeToString(sum[:16]))
}

// signedText is what a host signs for a request: the context, the gateway's origin, the host's id
// and the body, one per line, so a signature fits only that body at that gateway.
func signedText(origin, id string, body []byte) []byte {
	text := make([]byte, 0, len(requestContext)+len(origin)+len(id)+len(body)+3)
	text = append(text, requestContext...)
	text = append(text, '\n')
	text = append(text, origin...)
	text = append(text, '\n')
	text = append(text, id...)
	text = append(text, '\n')
	return append(text, body...)
}

// headerBytes reads a header's base64url; ok is false unless it holds size bytes.
func headerBytes(value string, size int) ([]byte, bool) {
	b, err := headerB64.DecodeString(value)
	return b, err == nil && len(b) == size
}
