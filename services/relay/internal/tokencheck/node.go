package tokencheck

import (
	"encoding/json"
	"regexp"
	"strings"
	"sync/atomic"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

const (
	// NodeTokenPrefix marks a relay token that names the one node it is for.
	NodeTokenPrefix = "kr2."
	// NodeTokenContext keeps its signature apart from a kr1. token's, which uses the same key.
	NodeTokenContext = "yuyu-relay-token/2\n"
)

var nodeRegion = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,31}$`)

// NodeRole is what the account service told a node about the tokens it takes.
type NodeRole struct {
	// Region is the node's id in the region list; a kr2. token must name it.
	Region string
	// Official nodes take kr1. tokens too, which older clients still send them.
	Official bool
	Keys     PublicKeys
}

// Good reports whether the role is complete enough to take tokens under.
func (r NodeRole) Good() bool { return nodeRegion.MatchString(r.Region) && len(r.Keys) > 0 }

// nodeVerifier holds the role of a node, which is unknown until it joined and may change after.
type nodeVerifier struct {
	role atomic.Pointer[NodeRole]
}

// NewNodeVerifier makes a Verifier that refuses every token until SetRole. It reads the time from
// now, since a node corrects its clock by the account service's without changing the system's.
func NewNodeVerifier(now func() time.Time) *Verifier {
	return &Verifier{now: now, node: &nodeVerifier{}}
}

// SetRole changes what tokens a Verifier of NewNodeVerifier takes.
func (v *Verifier) SetRole(role NodeRole) {
	keys := make(PublicKeys, len(role.Keys))
	for id, key := range role.Keys {
		keys[id] = key
	}
	role.Keys = keys
	v.node.role.Store(&role)
}

func (n *nodeVerifier) verify(token string, now time.Time) *Grant {
	role := n.role.Load()
	if role == nil || !role.Good() {
		return nil
	}
	var claims relayClaims
	var ok bool
	switch {
	case strings.HasPrefix(token, NodeTokenPrefix):
		claims, ok = verifyNodeToken(token, role.Region, role.Keys, now)
	case role.Official:
		claims, ok = verifyRelayToken(token, role.Keys, now)
	}
	if !ok {
		return nil
	}
	return &Grant{Account: claims.account, Family: claims.family, Expires: claims.expires}
}

func verifyNodeToken(token, region string, keys PublicKeys, now time.Time) (relayClaims, bool) {
	claims, ok := verifySigned(token, NodeTokenPrefix, NodeTokenContext, keys, now)
	if !ok {
		return relayClaims{}, false
	}
	payload, _, _ := strings.Cut(strings.TrimPrefix(token, NodeTokenPrefix), ".")
	raw, _ := relay.Decode(payload)
	var named struct {
		Node string `json:"n"`
	}
	if json.Unmarshal(raw, &named) != nil || named.Node != region {
		return relayClaims{}, false
	}
	return claims, true
}
