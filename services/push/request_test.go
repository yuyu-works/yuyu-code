package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"os"
	"strings"
	"testing"
)

// The hosts' push vectors, which their own tests write and check: the gateway reads the same file.
const vectorsPath = "../../src/shared/remote/push-vectors.json"

type pushVectors struct {
	Keys struct {
		HostPublicKey string `json:"hostPublicKey"`
		HostID        string `json:"hostId"`
	} `json:"keys"`
	Request struct {
		Origin      string `json:"origin"`
		ID          string `json:"id"`
		AccessToken string `json:"accessToken"`
		Body        string `json:"body"`
		Text        string `json:"text"`
		Signature   string `json:"signature"`
	} `json:"request"`
	Requests struct {
		Valid   []string `json:"valid"`
		Invalid []string `json:"invalid"`
	} `json:"requests"`
}

func readVectors(t *testing.T) pushVectors {
	t.Helper()
	data, err := os.ReadFile(vectorsPath)
	if err != nil {
		t.Fatal(err)
	}
	var v pushVectors
	if err := json.Unmarshal(data, &v); err != nil {
		t.Fatal(err)
	}
	if len(v.Requests.Valid) == 0 || len(v.Requests.Invalid) == 0 || v.Request.Body == "" {
		t.Fatal("the vectors hold no requests")
	}
	return v
}

func TestVectorRequestsParse(t *testing.T) {
	v := readVectors(t)
	kinds := map[string]bool{}
	for i, body := range v.Requests.Valid {
		req, ok := parseRequest([]byte(body))
		if !ok {
			t.Errorf("valid request %d refused: %s", i, body)
			continue
		}
		kinds[req.push.kind+" "+req.push.event] = true
	}
	if len(kinds) < 2 {
		t.Errorf("the valid requests cover only %v", kinds)
	}
	for i, body := range v.Requests.Invalid {
		if _, ok := parseRequest([]byte(body)); ok {
			t.Errorf("invalid request %d taken: %.120s", i, body)
		}
	}
}

func TestVectorSignature(t *testing.T) {
	v := readVectors(t)
	key, err := base64.RawURLEncoding.DecodeString(v.Keys.HostPublicKey)
	if err != nil {
		t.Fatal(err)
	}
	if id := hostID(key); id != v.Keys.HostID || id != v.Request.ID {
		t.Fatalf("host id %q, want %q", id, v.Keys.HostID)
	}
	text := signedText(v.Request.Origin, v.Request.ID, []byte(v.Request.Body))
	if string(text) != v.Request.Text {
		t.Fatalf("signed text differs:\n%q\n%q", text, v.Request.Text)
	}
	signature, ok := headerBytes(v.Request.Signature, ed25519.SignatureSize)
	if !ok || !ed25519.Verify(key, text, signature) {
		t.Fatal("the host's signature does not check out")
	}
	if _, ok := parseRequest([]byte(v.Request.Body)); !ok {
		t.Fatal("the signed body does not parse")
	}
}

const testToken = "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"

func TestParseRequestEdges(t *testing.T) {
	body := func(time, push string) string {
		return `{"time":` + time + `,"token":"` + testToken + `","environment":"sandbox","push":` + push + `}`
	}
	alert := func(extra string) string { return `{"type":"alert","sealed":"AAAA","collapse":"t-1"` + extra + `}` }
	activity := func(event, extra string) string {
		return `{"type":"liveactivity","event":"` + event + `","sealed":"AAAA"` + extra + `}`
	}
	cases := []struct {
		name string
		body string
		ok   bool
	}{
		{"alert", body("1", alert("")), true},
		{"time written as a float", body("1.0", alert("")), true},
		{"time in exponent form", body("1e3", alert("")), true},
		{"minus zero time", body("-0", alert("")), true},
		{"fractional time", body("1.5", alert("")), false},
		{"negative time", body("-1", alert("")), false},
		{"time past safe integers", body("9007199254740992", alert("")), false},
		{"time as a string", body(`"1"`, alert("")), false},
		{"null time", body("null", alert("")), false},
		{"ttl at its bounds", body("1", alert(`,"ttl":60`)), true},
		{"ttl of a day", body("1", alert(`,"ttl":86400`)), true},
		{"ttl too short", body("1", alert(`,"ttl":59`)), false},
		{"ttl too long", body("1", alert(`,"ttl":86401`)), false},
		{"null ttl", body("1", alert(`,"ttl":null`)), false},
		{"collapse of 65", body("1", `{"type":"alert","sealed":"AAAA","collapse":"`+strings.Repeat("c", 65)+`"}`), false},
		{"alert without collapse", body("1", `{"type":"alert","sealed":"AAAA"}`), false},
		{"background", body("1", `{"type":"background","sealed":"AAAA","collapse":"ignored"}`), true},
		{"sealed of 3000", body("1", `{"type":"background","sealed":"`+strings.Repeat("A", 3000)+`"}`), true},
		{"sealed of 3001", body("1", `{"type":"background","sealed":"`+strings.Repeat("A", 3001)+`"}`), false},
		{"empty sealed", body("1", `{"type":"background","sealed":""}`), false},
		{"padded sealed", body("1", `{"type":"background","sealed":"AA=="}`), false},
		{"start", body("1", activity("start", `,"attributes":"BBBB","staleAfter":600`)), true},
		{"start without attributes", body("1", activity("start", "")), false},
		{"update", body("1", activity("update", `,"staleAfter":28800`)), true},
		{"update stale too late", body("1", activity("update", `,"staleAfter":28801`)), false},
		{"update stale too soon", body("1", activity("update", `,"staleAfter":59`)), false},
		{"end ignores staleAfter", body("1", activity("end", `,"staleAfter":"x"`)), true},
		{"unknown event", body("1", activity("pause", "")), false},
		{"unknown type", body("1", `{"type":"voip","sealed":"AAAA"}`), false},
		{"push as an array", body("1", `[]`), false},
		{"null push", body("1", `null`), false},
		{"uppercase token", `{"time":1,"token":"` + strings.ToUpper(testToken) + `","environment":"sandbox","push":` + alert("") + `}`, false},
		{"short token", `{"time":1,"token":"a1a1","environment":"sandbox","push":` + alert("") + `}`, false},
		{"unknown environment", `{"time":1,"token":"` + testToken + `","environment":"staging","push":` + alert("") + `}`, false},
		{"null body", `null`, false},
		{"array body", `[]`, false},
		{"too long", body("1", `{"type":"background","sealed":"AAAA","pad":"`+strings.Repeat("x", maxBody)+`"}`), false},
	}
	for _, c := range cases {
		if _, ok := parseRequest([]byte(c.body)); ok != c.ok {
			t.Errorf("%s: parsed %v, want %v", c.name, ok, c.ok)
		}
	}
}

func TestParseRequestFields(t *testing.T) {
	req, ok := parseRequest([]byte(`{"time":1762560000000,"token":"` + testToken +
		`","environment":"production","push":{"type":"liveactivity","event":"start","sealed":"AAAA","attributes":"BBBB","staleAfter":600}}`))
	if !ok {
		t.Fatal("refused")
	}
	want := pushRequest{time: 1762560000000, token: testToken, environment: "production", push: gatewayPush{
		kind: "liveactivity", event: "start", sealed: "AAAA", attributes: "BBBB", staleAfter: 600,
	}}
	if req != want {
		t.Fatalf("got %+v, want %+v", req, want)
	}
}

func TestHeaderBytes(t *testing.T) {
	key := make([]byte, 32)
	encoded := base64.RawURLEncoding.EncodeToString(key)
	if _, ok := headerBytes(encoded, 32); !ok {
		t.Error("a 32-byte key refused")
	}
	if _, ok := headerBytes(encoded+"=", 32); ok {
		t.Error("padding taken")
	}
	if _, ok := headerBytes(encoded, 64); ok {
		t.Error("a key taken for a signature")
	}
	if _, ok := headerBytes("", 32); ok {
		t.Error("nothing taken")
	}
}
