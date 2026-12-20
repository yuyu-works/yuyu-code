package node

import (
	"crypto/ed25519"
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/yuyu-works/yuyu-code/services/relay/internal/node/fakeapi"
	"github.com/yuyu-works/yuyu-code/services/relay/internal/tokencheck"
	"github.com/yuyu-works/yuyu-code/services/relay/relay"
)

// RD_TEST_VECTOR can also point to an independently issued test response.
func TestRDWire(t *testing.T) {
	path := os.Getenv("RD_TEST_VECTOR")
	if path == "" {
		path = "testdata/rd.json"
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	type signedCatalog struct{ Payload, Signature string }
	var example struct {
		RegionID, RegionKey, Token, Ordinary, A, F, SecondToken string
		Sponsors, MultiSponsors                                 signedCatalog
		Heartbeat                                               struct {
			PublicKey, XNodeTime, XNodeSignature, Body string
			LastTime, Now                              int64
		}
		Answer heartbeatAnswer
	}
	if err := json.Unmarshal(data, &example); err != nil {
		t.Fatal(err)
	}
	h := example.Heartbeat
	pub, ok := relay.Decode(h.PublicKey)
	if !ok || fakeapi.CheckHeartbeat(pub, h.LastTime, time.UnixMilli(h.Now), h.XNodeTime, h.XNodeSignature, []byte(h.Body)) != "" {
		t.Fatal("heartbeat signature")
	}
	var req heartbeatRequest
	if json.Unmarshal([]byte(h.Body), &req) != nil || req.RDCores < 1 || req.RDMemoryBytes < 1 || req.RDVersion != 1 || req.RDGeneration <= 0 || req.RDBytesOut == 0 ||
		req.RDBytesOut > req.BytesOut || req.RDStreams < 1 || req.RDRejectedBandwidth < 1 || req.RDRejectedStreams < 1 {
		t.Fatal("heartbeat fields")
	}
	a := example.Answer
	p, ok := a.desktopPolicy(34443)
	if !ok || p.Generation != req.RDGeneration || a.Revocations == nil {
		t.Fatal("policy")
	}
	catalogs := []signedCatalog{example.Sponsors}
	if example.MultiSponsors.Payload != "" {
		catalogs = append(catalogs, example.MultiSponsors)
	}
	pk, _ := relay.Decode(example.RegionKey)
	for _, s := range catalogs {
		sig, _ := relay.Decode(s.Signature)
		if len(pk) != ed25519.PublicKeySize || !ed25519.Verify(pk, []byte("yuyu-sponsor-regions/1\n"+s.Payload), sig) ||
			ed25519.Verify(pk, []byte("kettu-regions/1\n"+s.Payload), sig) {
			t.Fatal("catalog signature context")
		}
		var list struct {
			Regions []struct {
				ID, Operator, Group, State string
				RD                         struct {
					V, Port, MaxStreams, Load int
					Generation                int64
					WebOrigin                 json.RawMessage
				}
			}
		}
		raw, _ := relay.Decode(s.Payload)
		if json.Unmarshal(raw, &list) != nil {
			t.Fatal("sponsor list")
		}
		found := false
		for _, entry := range list.Regions {
			if entry.ID != example.RegionID {
				continue
			}
			if found {
				t.Fatal("duplicate node ID")
			}
			found = true
			if entry.Operator != "sponsor" || entry.Group != "community" || entry.State != "active" ||
				entry.RD.V != 1 || entry.RD.Load < 0 || entry.RD.Load > 100 || entry.RD.Port != p.Port ||
				entry.RD.MaxStreams != p.MaxStreams || entry.RD.Generation != p.Generation || entry.RD.WebOrigin != nil {
				t.Fatal("catalog scope")
			}
		}
		if !found {
			t.Fatal("missing desktop entry")
		}
	}
	keys, err := tokencheck.ParsePublicKeys(a.TokenKeys)
	if err != nil {
		t.Fatal(err)
	}
	v := tokencheck.NewNodeVerifier(func() time.Time { return time.UnixMilli(a.ServerTime) })
	v.SetRole(tokencheck.NodeRole{Region: example.RegionID, Keys: keys})
	admission := tokencheck.RDAdmission{Verifier: v}
	node, err := New(Options{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	if !v.ApplyRevocations(node.relay, req.RevocationNonce, *a.Revocations) {
		t.Fatal("revocation snapshot")
	}
	g, err := admission.Host(t.Context(), "", example.Token)
	if err != nil {
		t.Fatal(err)
	}
	account, family, generation, _ := g.(relay.RDGrant).RDClaims()
	if account != example.A || family != example.F || generation != p.Generation {
		t.Fatal("wrong token scope")
	}
	if example.SecondToken != "" {
		if _, err := admission.Host(t.Context(), "", example.SecondToken); err != relay.ErrUnauthorized {
			t.Fatal("another node grant accepted")
		}
	}
	if _, err := admission.Host(t.Context(), "", example.Ordinary); err != relay.ErrUnauthorized {
		t.Fatal("ordinary token accepted")
	}
}

func TestRDPolicyLimits(t *testing.T) {
	a := heartbeatAnswer{LimitMbps: 81, ServerTime: 1000, Operator: operatorSponsor, State: "online", TokenKeys: map[string]string{"k1": relay.NewToken()}}
	good := rdPolicy{V: 1, Enabled: true, Generation: 7, Port: 35443, MaxStreams: 3, LimitMbps: 37, ExpiresAt: 151000}
	for name, change := range map[string]func(*rdPolicy){
		"disabled":       func(p *rdPolicy) { p.Enabled = false },
		"unknown":        func(p *rdPolicy) { p.V++ },
		"zero":           func(p *rdPolicy) { p.Generation = 0 },
		"unsafe":         func(p *rdPolicy) { p.Generation = 1 << 53 },
		"ordinary port":  func(p *rdPolicy) { p.Port = 34443 },
		"reserved port":  func(p *rdPolicy) { p.Port = 80 },
		"out of range":   func(p *rdPolicy) { p.Port = 65536 },
		"no headroom":    func(p *rdPolicy) { p.LimitMbps = a.LimitMbps },
		"exceeds budget": func(p *rdPolicy) { p.LimitMbps = a.LimitMbps + 1 },
		"missing rate":   func(p *rdPolicy) { p.LimitMbps = 0 },
		"negative rate":  func(p *rdPolicy) { p.LimitMbps = -1 },
		"negative count": func(p *rdPolicy) { p.MaxStreams = -1 },
		"missing count":  func(p *rdPolicy) { p.MaxStreams = 0 },
		"expired":        func(p *rdPolicy) { p.ExpiresAt = a.ServerTime },
		"too long":       func(p *rdPolicy) { p.ExpiresAt++ },
	} {
		p := good
		change(&p)
		a.RDPolicy, _ = json.Marshal(p)
		if _, ok := a.desktopPolicy(34443); ok {
			t.Errorf("accepted %s", name)
		}
	}
	a.RDPolicy, _ = json.Marshal(good)
	if _, ok := a.desktopPolicy(34443); !ok {
		t.Fatal("refused valid lease")
	}
	a.Yield = true
	if _, ok := a.desktopPolicy(34443); ok {
		t.Fatal("accepted while yielding")
	}
	a.Yield, a.Operator = false, operatorOfficial
	if _, ok := a.desktopPolicy(34443); ok {
		t.Fatal("accepted for official node")
	}
}

func TestRDMemory(t *testing.T) {
	file := t.TempDir() + "/meminfo"
	if memoryBytes(file) != 0 {
		t.Fatal("missing report")
	}
	for input, want := range map[string]int64{"MemTotal:   8388608 kB\nMemFree: 0 kB\n": 8589934592, "MemTotal: -1 kB": 0, "MemTotal: 123 MB": 0, "MemFree: 100 kB": 0, "MemTotal: 18446744073709551615 kB": 0} {
		if err := os.WriteFile(file, []byte(input), 0600); err != nil {
			t.Fatal(err)
		}
		if got := memoryBytes(file); got != want {
			t.Errorf("got %d, want %d", got, want)
		}
	}
}
