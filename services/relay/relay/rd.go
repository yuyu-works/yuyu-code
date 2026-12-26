package relay

import (
	"net/http"
	"strings"
	"time"
)

// RDGrant is a verified, node-scoped login. Its strict expiry is expressed
// on the local clock. RDClaims must not block or call back into the relay.
type RDGrant interface {
	Grant
	RDClaims() (account, family string, generation int64, expires time.Time)
}

// RDPolicy is a short lease on the dedicated listener. The byte rate is
// the application budget after allowing for transport overhead.
type RDPolicy struct {
	Generation     int64
	BytesPerSecond int64
	MaxStreams     int
	Expires        time.Time
}

// RDStats reports usage and the leading node-local alias. Counters survive
// lease changes within this process.
type RDStats struct {
	Generation        int64
	TopAccount        string
	BytesOut          uint64
	Streams           int
	RejectedBandwidth uint64
	RejectedStreams   uint64
}

type rdState struct {
	policy RDPolicy
	timer  *time.Timer
	stats  RDStats
	used   map[string]*rdAccount
	recent map[string]*rdAccount
	rate   rate
}

type rdAccount struct {
	streams int
	window  rdWindow
	free    time.Time
	idle    *time.Timer
}

func (rd *rdState) share() int64 {
	return max(1, rd.policy.BytesPerSecond/int64(max(1, len(rd.used))))
}

func (rd *rdState) active(generation int64) bool {
	return generation > 0 && generation == rd.policy.Generation && time.Now().Before(rd.policy.Expires)
}

func (r *Relay) RDStats() RDStats {
	r.mu.Lock()
	defer r.mu.Unlock()
	stats := r.rd.stats
	if r.rd.active(r.rd.policy.Generation) {
		stats.Generation = r.rd.policy.Generation
		now, share := time.Now(), r.rd.share()
		var top int64
		for alias, account := range r.rd.used {
			account.window.update(now, 0, share)
			n := account.window.total
			if n > top || (n > 0 && n == top && alias < stats.TopAccount) {
				top, stats.TopAccount = n, alias
			}
		}
	}
	return stats
}

// SetRDPolicy closes old rooms before activating a different generation.
// An incomplete or expired policy disables only the dedicated listener.
func (r *Relay) SetRDPolicy(p RDPolicy) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.setRDPolicy(p)
}

// EndIdleRD ends the lease on the dedicated listener when no desktop is being watched through it,
// and reports whether none was. No other can begin until the next SetRDPolicy.
func (r *Relay) EndIdleRD() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.rd.stats.Streams > 0 {
		return false
	}
	r.setRDPolicy(RDPolicy{})
	return true
}

func (r *Relay) setRDPolicy(p RDPolicy) {
	rd := &r.rd
	old := rd.policy
	_, grants := r.opts.RDAdmission.(DeviceGrants)
	if !grants || r.opts.RDOrigin == nil || r.draining || r.stopped ||
		p.Generation <= 0 || p.BytesPerSecond <= 0 || p.MaxStreams <= 0 || !p.Expires.After(time.Now()) {
		p = RDPolicy{}
	}
	if rd.timer != nil {
		rd.timer.Stop()
		rd.timer = nil
	}
	if old.Generation != 0 && (!rd.active(p.Generation) ||
		old.BytesPerSecond != p.BytesPerSecond || old.MaxStreams != p.MaxStreams) {
		for key, rm := range r.rooms {
			if !key.rd {
				continue
			}
			for s := range rm.devices {
				r.end(s, CloseGoingAway, CloseGoingAway)
			}
			for s := range rm.hosts {
				r.end(s, CloseGoingAway, CloseGoingAway)
			}
		}
		for _, usage := range rd.recent {
			usage.idle.Stop()
		}
		clear(rd.recent)
	}
	rd.policy = p
	rd.rate.set(p.BytesPerSecond)
	if p.Generation != 0 {
		rd.timer = time.AfterFunc(time.Until(p.Expires), func() {
			r.mu.Lock()
			defer r.mu.Unlock()
			if rd.policy == p {
				r.setRDPolicy(RDPolicy{})
			}
		})
	}
}

// ServeRDHTTP binds every request to the generation of the listener that
// accepted it. A keep-alive connection on a retired port cannot change roles.
func (r *Relay) ServeRDHTTP(w http.ResponseWriter, req *http.Request, generation int64) {
	r.mu.Lock()
	active := r.rd.active(generation)
	r.mu.Unlock()
	if !active {
		http.NotFound(w, req)
		return
	}
	if req.URL.Path == "/v1" {
		features := []string{FeatureRelayTokens, FeatureRDRelay}
		if r.opts.RDUDP != nil && r.opts.RDUDP.Port() != 0 {
			features = append(features, FeatureRDUDP)
		}
		r.serveInfo(w, req, features)
		return
	}
	suffix, dedicated := strings.CutPrefix(req.URL.Path, "/v1/rd/")
	path, ok := ParseSocketPath("/v1/" + suffix)
	if !dedicated || !ok {
		http.NotFound(w, req)
		return
	}
	r.upgrade(w, req, path, generation)
}

type rdIdentity struct {
	account, family string
	expires         time.Time
	timer           *time.Timer
}

// A device may be waiting for an accept or the first frame when its
// credential lapses, so it needs a timer independent of the join deadline.
func (r *Relay) installRDGrant(s *socket, grant Grant) bool {
	g, ok := grant.(RDGrant)
	if !ok {
		return false
	}
	account, family, generation, expires := g.RDClaims()
	now := time.Now()
	if account == "" || family == "" || !r.rd.active(generation) || !expires.After(now) {
		return false
	}
	id := &s.rdIdentity
	if id.timer != nil {
		if id.account != account || id.family != family || !id.expires.After(now) {
			return false
		}
		id.timer.Stop()
	}
	id.account, id.family, id.expires = account, family, expires
	id.timer = time.AfterFunc(time.Until(expires), func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		if !s.ended && id.expires == expires {
			code := CloseForbidden
			if s.kind == kindHost {
				code = CloseUnauthorized
			}
			r.end(s, code, code)
		}
	})
	return true
}

// reserveRD runs under the same lock as the transition to waiting.
func (r *Relay) reserveRD(s, host *socket, own Grant) int {
	if !host.rdIdentity.expires.After(time.Now()) {
		return CloseOffline
	}
	if !r.installRDGrant(s, own) || s.rdIdentity.account != host.rdIdentity.account {
		return CloseForbidden
	}
	rd := &r.rd
	account := s.rdIdentity.account
	usage := rd.used[account]
	if usage != nil && usage.streams >= rd.policy.MaxStreams {
		rd.stats.RejectedStreams++
		return CloseRDStreams
	}
	// A busy account may not take a second slot at the expense of a newcomer.
	if usage != nil && usage.window.update(time.Now(), 0, rd.share()) {
		rd.stats.RejectedBandwidth++
		return CloseRDBandwidth
	}
	if rd.used == nil {
		rd.used = make(map[string]*rdAccount)
	}
	if usage == nil {
		usage = rd.recent[account]
		if usage != nil {
			usage.idle.Stop()
			delete(rd.recent, account)
		} else {
			usage = &rdAccount{}
		}
		rd.used[account] = usage
	}
	usage.streams++
	rd.stats.Streams++
	return 0
}

func (r *Relay) releaseRD(s *socket) {
	if s.rdIdentity.timer != nil {
		s.rdIdentity.timer.Stop()
	}
	if s.kind != kindDevice || (s.state != waiting && s.state != joined) {
		return
	}
	account := s.rdIdentity.account
	r.rd.stats.Streams--
	if usage := r.rd.used[account]; usage != nil {
		usage.streams--
		if usage.streams == 0 {
			delete(r.rd.used, account)
			r.rememberRDUsage(account, usage)
		}
	}
}

// Preserve recent pressure across a reconnect without reserving an idle share.
// Bound the cache independently of the number of logins seen over time.
func (r *Relay) rememberRDUsage(account string, usage *rdAccount) {
	const maxRecentAccounts = 256
	if usage.window.total == 0 || len(r.rd.recent) >= maxRecentAccounts {
		return
	}
	if r.rd.recent == nil {
		r.rd.recent = make(map[string]*rdAccount)
	}
	// A fresh entry also distinguishes an earlier timer finishing during a reconnect.
	entry := &rdAccount{window: usage.window, free: usage.free}
	r.rd.recent[account] = entry
	entry.idle = time.AfterFunc(2*rdInterval, func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		if r.rd.recent[account] == entry {
			delete(r.rd.recent, account)
		}
	})
}

func (r *Relay) checkRDPair(device *socket) bool {
	now := time.Now()
	if !device.rdIdentity.expires.After(now) {
		r.end(device, CloseForbidden, CloseForbidden)
		return false
	}
	if !device.via.rdIdentity.expires.After(now) {
		r.end(device.via, CloseUnauthorized, CloseUnauthorized)
		return false
	}
	return true
}
