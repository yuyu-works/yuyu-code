package tokencheck

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

// RDAdmission never falls back to ordinary node or external authorization.
// The relay checks the generation again under the lock that reserves the slot.
type RDAdmission struct {
	Verifier *Verifier
}

var _ relay.DeviceGrants = RDAdmission{}

func (g *Grant) RDClaims() (account, family string, generation int64, expires time.Time) {
	return g.Account, g.Family, g.rdGeneration, g.rdDeadline
}

func (a RDAdmission) check(token string) *Grant {
	v := a.Verifier
	if v == nil || v.node == nil {
		return nil
	}
	role := v.node.role.Load()
	if role == nil || !role.Good() || role.Official || role.Region == "main" {
		return nil
	}
	local, now := time.Now(), v.now()
	c, ok := verifySigned(token, NodeTokenPrefix, NodeTokenContext, role.Keys, now)
	if !ok || !c.expires.After(now) || c.expires.Sub(c.issued) > time.Hour || v.Revoked(c.family) {
		return nil
	}
	payload, _, _ := strings.Cut(strings.TrimPrefix(token, NodeTokenPrefix), ".")
	raw, _ := relay.Decode(payload)
	var fields map[string]json.RawMessage
	var node string
	var generation int64
	if json.Unmarshal(raw, &fields) != nil || json.Unmarshal(fields["n"], &node) != nil || node != role.Region ||
		json.Unmarshal(fields["rd"], &generation) != nil || generation < 1 || generation > maxSafeInt {
		return nil
	}
	// Convert the corrected clock to a local timer deadline exactly once.
	return &Grant{Account: c.account, Family: c.family, Expires: c.expires,
		rdGeneration: generation, rdDeadline: local.Add(c.expires.Sub(now))}
}

func (a RDAdmission) Host(_ context.Context, _, credential string) (relay.Grant, error) {
	g := a.check(credential)
	if g == nil {
		return nil, relay.ErrUnauthorized
	}
	return g, nil
}

func (a RDAdmission) Renew(_ context.Context, _ string, current relay.Grant, credential string) (relay.Grant, error) {
	cur, _ := current.(*Grant)
	g := a.check(credential)
	if g == nil || cur == nil || cur.Account != g.Account || cur.Family != g.Family || cur.rdGeneration != g.rdGeneration ||
		!cur.rdDeadline.After(time.Now()) || !cur.Expires.After(a.Verifier.now()) {
		return nil, relay.ErrUnauthorized
	}
	if !g.Expires.After(cur.Expires) {
		return cur, nil
	}
	return g, nil
}

func (a RDAdmission) Device(ctx context.Context, id string, connect relay.DeviceMessage, host relay.Grant) error {
	_, err := a.DeviceGrant(ctx, id, connect, host)
	return err
}

func (a RDAdmission) DeviceGrant(_ context.Context, _ string, connect relay.DeviceMessage, host relay.Grant) (relay.Grant, error) {
	h, _ := host.(*Grant)
	if !connect.HasCredential || h == nil {
		return nil, relay.ErrForbidden
	}
	g := a.check(connect.Credential)
	if g == nil || h.Account != g.Account || h.rdGeneration != g.rdGeneration || a.Verifier.Revoked(h.Family) ||
		!h.rdDeadline.After(time.Now()) || !h.Expires.After(a.Verifier.now()) {
		return nil, relay.ErrForbidden
	}
	return g, nil
}
