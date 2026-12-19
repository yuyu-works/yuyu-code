// Command genvectors prints the test vectors of node mode: relay tokens, region lists, and what a
// node and the account service sign and answer. It shares no code with the programs tested against
// them, so a mistake in one does not hide in the other. Every key in them is a public test key.
//
//	go run ./internal/node/genvectors > internal/node/testdata/vectors.json
package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"strings"
)

const (
	now    = int64(1797500000000)
	minute = int64(60_000)
	hour   = 60 * minute

	mainURL = "https://relay.example.com"
	// A public address: the account service refuses those reserved for documentation.
	address = "1.2.3.4:24443"

	account = "7d1f0c7e-3b5a-4c7e-9a51-0d2f4b6c8e10"
	family  = "c2a4e6f8-1b3d-4f5a-8c7e-9f0b1d3e5a72"
)

type pair struct {
	ID        string `json:"id,omitempty"`
	Seed      string `json:"seed"`
	PublicKey string `json:"publicKey"`
	private   ed25519.PrivateKey
}

type pseudonym struct {
	Region  string `json:"regionId"`
	Account string `json:"account"`
	Family  string `json:"family"`
	A       string `json:"a"`
	F       string `json:"f"`
}

type tokenCase struct {
	Name    string `json:"name"`
	Token   string `json:"token"`
	Now     int64  `json:"now"`
	Role    string `json:"role"`
	Region  string `json:"regionId,omitempty"`
	Expect  string `json:"expect"`
	Account string `json:"account,omitempty"`
	Family  string `json:"family,omitempty"`
}

type signedList struct {
	Key       string `json:"key"`
	Payload   string `json:"payload"`
	Signature string `json:"signature"`
}

type listCase struct {
	Name   string     `json:"name"`
	List   string     `json:"list"`
	Newest int64      `json:"newestSerial"`
	Signed signedList `json:"signed"`
	Expect string     `json:"expect"`
	// Regions are the ids left once the entries a client drops are gone.
	Regions []string `json:"regions,omitempty"`
}

type joinCase struct {
	Name   string `json:"name"`
	Body   string `json:"body"`
	Source string `json:"source"`
	// Known is the address the node had before, "" for a node that never joined.
	Known   string `json:"knownAddress,omitempty"`
	Expires int64  `json:"codeExpiresAt"`
	Used    bool   `json:"codeUsed,omitempty"`
	// UsedBy is the machine that used the code.
	UsedBy *joinedCase `json:"usedBy,omitempty"`
	Now    int64       `json:"now"`
	Status int         `json:"status"`
	Expect string      `json:"expect"`
}

type joinedCase struct {
	PublicKey string `json:"publicKey"`
	Pin       string `json:"pin"`
	Address   string `json:"address"`
	Port      int    `json:"port"`
}

type helloCase struct {
	Name      string `json:"name"`
	PublicKey string `json:"publicKey"`
	Nonce     string `json:"nonce"`
	Address   string `json:"address"`
	Pin       string `json:"pin"`
	Answer    string `json:"answer"`
	Expect    string `json:"expect"`
}

type heartbeatCase struct {
	Name      string `json:"name"`
	PublicKey string `json:"publicKey"`
	LastTime  int64  `json:"lastTime"`
	Now       int64  `json:"now"`
	Node      string `json:"xNode"`
	Time      string `json:"xNodeTime"`
	Signature string `json:"xNodeSignature"`
	Body      string `json:"body"`
	Status    int    `json:"status"`
	Expect    string `json:"expect"`
}

func encode(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

func digest(s string) []byte {
	sum := sha256.Sum256([]byte(s))
	return sum[:]
}

func key(id, name string) pair {
	seed := digest("yuyu-code public test key: " + name)
	private := ed25519.NewKeyFromSeed(seed)
	return pair{ID: id, Seed: encode(seed), PublicKey: encode(private.Public().(ed25519.PublicKey)), private: private}
}

func sign(k pair, text string) string { return encode(ed25519.Sign(k.private, []byte(text))) }

func compact(v any) string {
	var b bytes.Buffer
	e := json.NewEncoder(&b)
	e.SetEscapeHTML(false)
	if err := e.Encode(v); err != nil {
		panic(err)
	}
	return strings.TrimSuffix(b.String(), "\n")
}

// flip changes one bit of the byte in the middle of base64url text.
func flip(s string) string {
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil {
		panic(err)
	}
	b[len(b)/2] ^= 1
	return encode(b)
}

func claims(k, n, a, f string, issued, expires int64) string {
	node := ""
	if n != "" {
		node = fmt.Sprintf(`"n":%q,`, n)
	}
	return fmt.Sprintf(`{"k":%q,%s"a":%q,"f":%q,"i":%d,"e":%d}`, k, node, a, f, issued, expires)
}

func token(k pair, prefix, context, claims string) string {
	payload := encode([]byte(claims))
	return prefix + payload + "." + sign(k, context+payload)
}

func kr1(k pair, claims string) string { return token(k, "kr1.", "kettu-relay-token/1\n", claims) }
func kr2(k pair, claims string) string { return token(k, "kr2.", "yuyu-relay-token/2\n", claims) }

const (
	regionsContext  = "kettu-regions/1\n"
	sponsorsContext = "yuyu-sponsor-regions/1\n"
)

func list(k pair, context, payload string) signedList {
	encoded := encode([]byte(payload))
	return signedList{Key: k.ID, Payload: encoded, Signature: sign(k, context+encoded)}
}

func payload(v string, serial int64, regions ...string) string {
	return fmt.Sprintf(`{%s"serial":%d,"issuedAt":%d,"place":{"country":"CN"},"regions":[%s],"stun":[]}`,
		v, serial, serial*1000, strings.Join(regions, ","))
}

func main() { os.Stdout.Write(vectors()) }

func vectors() []byte {
	relayKey := key("k1", "relay token k1")
	strangerKey := key("k1", "stranger")
	regionKey := key("yr1", "region list yr1")
	nodeKey := key("", "node identity")
	otherNode := key("", "another node's identity")
	pin := encode(digest("node certificate"))
	otherPin := encode(digest("another certificate"))

	secret := digest("yuyu-code public test key: secret_key")
	derived, err := hkdf.Key(sha256.New, secret, nil, "yuyu-node-pseudonym/1", 32)
	if err != nil {
		panic(err)
	}
	alias := func(kind, region, id string) string {
		mac := hmac.New(sha256.New, derived)
		mac.Write([]byte(kind + "\n" + region + "\n" + id))
		return hex.EncodeToString(mac.Sum(nil))[:32]
	}
	name := func(region string) pseudonym {
		return pseudonym{region, account, family, alias("account", region, account), alias("family", region, family)}
	}
	const official, sponsor, sponsor2 = "jp-1", "s-1a2b3c4d", "s-5e6f7a8b"
	mine := name(sponsor)

	var tokens []tokenCase
	add := func(name, token, role, region string, at int64, a, f string) {
		c := tokenCase{Name: name, Token: token, Now: at, Role: role, Region: region, Expect: "refused"}
		if a != "" {
			c.Expect, c.Account, c.Family = "ok", a, f
		}
		tokens = append(tokens, c)
	}
	old := kr1(relayKey, claims("k1", "", account, family, now, now+hour))
	forOfficial := kr2(relayKey, claims("k1", official, account, family, now, now+hour))
	sponsorClaims := claims("k1", sponsor, mine.A, mine.F, now, now+hour)
	forSponsor := kr2(relayKey, sponsorClaims)
	body, signature, _ := strings.Cut(strings.TrimPrefix(forSponsor, "kr2."), ".")

	add("kr1 at the main relay", old, "main", "", now, account, family)
	add("kr1 at an official node", old, "official", official, now, account, family)
	add("kr1 at a sponsor node", old, "sponsor", sponsor, now, "", "")
	add("kr2 at the main relay", forOfficial, "main", "", now, "", "")
	add("a sponsor node's kr2 at the main relay", forSponsor, "main", "", now, "", "")
	add("kr2 at its official node", forOfficial, "official", official, now, account, family)
	add("kr2 at its sponsor node", forSponsor, "sponsor", sponsor, now, mine.A, mine.F)
	add("kr2 at another sponsor node", forSponsor, "sponsor", sponsor2, now, "", "")
	add("a sponsor node's kr2 at an official node", forSponsor, "official", official, now, "", "")
	add("kr2 expired within the grace", forSponsor, "sponsor", sponsor, now+hour+4*minute, mine.A, mine.F)
	add("kr2 expired", forSponsor, "sponsor", sponsor, now+hour+6*minute, "", "")
	add("kr2 issued within the grace ahead", forSponsor, "sponsor", sponsor, now-4*minute, mine.A, mine.F)
	add("kr2 issued in the future", forSponsor, "sponsor", sponsor, now-6*minute, "", "")
	add("kr2 valid for too long", kr2(relayKey, claims("k1", sponsor, mine.A, mine.F, now, now+25*hour)), "sponsor", sponsor, now, "", "")
	add("kr2 with a bit of the payload changed", "kr2."+flip(body)+"."+signature, "sponsor", sponsor, now, "", "")
	add("kr2 with a bit of the signature changed", "kr2."+body+"."+flip(signature), "sponsor", sponsor, now, "", "")
	add("kr2 renamed for another node, signature kept", "kr2."+encode([]byte(strings.Replace(sponsorClaims, sponsor, sponsor2, 1)))+"."+signature, "sponsor", sponsor2, now, "", "")
	add("kr2 signed over the kr1 context", token(relayKey, "kr2.", "kettu-relay-token/1\n", sponsorClaims), "sponsor", sponsor, now, "", "")
	add("a kr2 token relabelled kr1", "kr1."+strings.TrimPrefix(forOfficial, "kr2."), "official", official, now, "", "")
	add("a kr1 token relabelled kr2", "kr2."+strings.TrimPrefix(old, "kr1."), "official", official, now, "", "")
	add("kr1 naming a node is still a kr1", kr1(relayKey, claims("k1", sponsor, account, family, now, now+hour)), "sponsor", sponsor, now, "", "")
	add("kr2 naming no node", kr2(relayKey, claims("k1", "", mine.A, mine.F, now, now+hour)), "sponsor", sponsor, now, "", "")
	add("kr2 signed with another key", kr2(strangerKey, sponsorClaims), "sponsor", sponsor, now, "", "")
	add("kr2 with an unknown key id", kr2(relayKey, claims("k9", sponsor, mine.A, mine.F, now, now+hour)), "sponsor", sponsor, now, "", "")
	add("kr2 with a third part", forSponsor+".AA", "sponsor", sponsor, now, "", "")
	add("empty", "", "sponsor", sponsor, now, "", "")

	const serial = int64(1797500000)
	region := func(id, name, country, url, pin, group, operator, more string) string {
		s := fmt.Sprintf(`{"id":%q,"name":%q,"country":%q,"url":%q`, id, name, country, url)
		if pin != "" {
			s += fmt.Sprintf(`,"pin":%q`, pin)
		}
		s += `,"state":"active"`
		if group != "" {
			s += fmt.Sprintf(`,"group":%q`, group)
		}
		if operator != "" {
			s += fmt.Sprintf(`,"operator":%q`, operator)
		}
		return s + more + "}"
	}
	mainRegion := region("main", "美国", "US", mainURL, "", "", "", "")
	gz := region("gz-1", "广州", "CN", "https://198.51.100.20:24443", otherPin, "community", "yuyu", "")
	jp := region(official, "日本", "JP", "https://198.51.100.30:24443", pin, "community", "yuyu", "")
	slow := region(official, "日本", "JP", "https://198.51.100.30:24443", pin, "community", "yuyu", `,"penaltyMs":300`)
	s1 := region(sponsor, "小明的节点", "CN", "https://"+address, pin, "community", "sponsor", "")
	s2 := region(sponsor2, "Tokyo <3 & co", "JP", "https://1.2.3.8:20001", otherPin, "community", "sponsor", "")
	const v = `"v":1,`

	var lists []listCase
	addList := func(name, which string, newest int64, signed signedList, expect string, regions ...string) {
		lists = append(lists, listCase{name, which, newest, signed, expect, regions})
	}
	regions := list(regionKey, regionsContext, payload(v, serial, gz, jp, mainRegion))
	sponsors := list(regionKey, sponsorsContext, payload(v, serial+7, s1, s2))
	changed := func(l signedList, payload, signature bool) signedList {
		if payload {
			l.Payload = flip(l.Payload)
		}
		if signature {
			l.Signature = flip(l.Signature)
		}
		return l
	}
	renamed := regions
	renamed.Key = "yr9"
	stranger := strangerKey
	stranger.ID = "yr1"

	addList("the official list", "regions", 0, regions, "ok", "gz-1", official, "main")
	addList("the sponsors' list", "sponsors", 0, sponsors, "ok", sponsor, sponsor2)
	addList("the same list again", "regions", serial, regions, "ok", "gz-1", official, "main")
	addList("an official list with a penalty", "regions", 0, list(regionKey, regionsContext, payload(v, serial, gz, slow, mainRegion)), "ok", "gz-1", official, "main")
	addList("main alone, which turns the nodes off", "regions", serial, list(regionKey, regionsContext, payload(v, serial+60, mainRegion)), "ok", "main")
	addList("an empty sponsors' list, which turns the sponsor nodes off", "sponsors", serial+7, list(regionKey, sponsorsContext, payload(v, serial+60)), "ok")
	addList("an older serial than one seen", "regions", serial+1, regions, "stale")
	addList("an older sponsors' serial than one seen", "sponsors", serial+8, sponsors, "stale")
	addList("a bit of the payload changed", "regions", 0, changed(regions, true, false), "refused")
	addList("a bit of the signature changed", "regions", 0, changed(regions, false, true), "refused")
	addList("a bit of the sponsors' payload changed", "sponsors", 0, changed(sponsors, true, false), "refused")
	addList("a bit of the sponsors' signature changed", "sponsors", 0, changed(sponsors, false, true), "refused")
	addList("the sponsors' list served as the official one", "regions", 0, sponsors, "refused")
	addList("the official list served as the sponsors' one", "sponsors", 0, regions, "refused")
	addList("an unknown key id", "regions", 0, renamed, "refused")
	addList("signed with another key", "regions", 0, list(stranger, regionsContext, payload(v, serial, gz, jp, mainRegion)), "refused")
	addList("no v", "regions", 0, list(regionKey, regionsContext, payload("", serial, gz, jp, mainRegion)), "refused")
	addList("a region with a null pin is dropped", "regions", 0, list(regionKey, regionsContext, payload(v, serial,
		strings.Replace(gz, `"pin":"`+otherPin+`"`, `"pin":null`, 1), jp, mainRegion)), "ok", official, "main")
	addList("a sponsor's region in the official list is dropped", "regions", 0, list(regionKey, regionsContext, payload(v, serial, s1, jp, mainRegion)), "ok", official, "main")
	addList("an official region in the sponsors' list is dropped", "sponsors", 0, list(regionKey, sponsorsContext, payload(v, serial+7, jp, s1)), "ok", sponsor)

	const nodeID = "nd_0123456789abcdef"
	code := "yn1_" + encode(digest("join code"))
	join := func(code, key, pin string, port int) string {
		return fmt.Sprintf(`{"code":%q,"publicKey":%q,"pin":%q,"port":%d,"version":"0.2.0","os":"linux","arch":"amd64","distro":"ubuntu 24.04","bootId":"b7Jm2cQe5nR8tUxY"}`,
			code, key, pin, port)
	}
	const source = "1.2.3.4"
	good := join(code, nodeKey.PublicKey, pin, 24443)
	expires := now + 24*hour
	usedBy := &joinedCase{nodeKey.PublicKey, pin, source, 24443}
	joins := []joinCase{
		{"a first join", good, source, "", expires, false, nil, now, 200, "ok"},
		{"a reinstall at the same address", good, source, source, expires, false, nil, now, 200, "ok"},
		{"a code at another machine", good, "1.2.3.9", source, expires, false, nil, now, 409, "address_changed"},
		{"an expired code", good, source, "", now, false, nil, now, 401, "invalid_code"},
		{"a used code, again from the machine that used it", good, source, source, expires, true, usedBy, now, 200, "ok"},
		{"a used code with another key", join(code, otherNode.PublicKey, pin, 24443), source, source, expires, true, usedBy, now, 401, "invalid_code"},
		{"a used code with another certificate", join(code, nodeKey.PublicKey, otherPin, 24443), source, source, expires, true, usedBy, now, 401, "invalid_code"},
		{"a used code from another address", good, "1.2.3.9", source, expires, true, usedBy, now, 401, "invalid_code"},
		{"a used code at another port", join(code, nodeKey.PublicKey, pin, 24444), source, source, expires, true, usedBy, now, 401, "invalid_code"},
		{"a used code that has expired", good, source, source, now, true, usedBy, now, 401, "invalid_code"},
		{"an unknown code", join("yn1_"+encode(digest("another code")), nodeKey.PublicKey, pin, 24443), source, "", expires, false, nil, now, 401, "invalid_code"},
		{"a code with another prefix", join("yn2_"+strings.TrimPrefix(code, "yn1_"), nodeKey.PublicKey, pin, 24443), source, "", expires, false, nil, now, 401, "invalid_code"},
		{"a private source", good, "10.0.0.5", "", expires, false, nil, now, 422, "bad_address"},
		{"a loopback source", good, "127.0.0.1", "", expires, false, nil, now, 422, "bad_address"},
		{"an IPv6 source", good, "2001:db8::7", "", expires, false, nil, now, 422, "bad_address"},
		{"a port below 1024", join(code, nodeKey.PublicKey, pin, 443), source, "", expires, false, nil, now, 422, "bad_address"},
		{"a public key of the wrong length", join(code, nodeKey.PublicKey[:42], pin, 24443), source, "", expires, false, nil, now, 400, "invalid_request"},
		{"a pin of the wrong length", join(code, nodeKey.PublicKey, pin+"A", 24443), source, "", expires, false, nil, now, 400, "invalid_request"},
		{"not JSON", good[:40], source, "", expires, false, nil, now, 400, "invalid_request"},
	}

	nonce := encode(digest("hello nonce"))
	answer := func(k pair, context, nonce, address, pin string) string {
		return compact(struct {
			PublicKey string `json:"publicKey"`
			Signature string `json:"signature"`
		}{k.PublicKey, sign(k, context+nonce+"\n"+address+"\n"+pin)})
	}
	const helloContext = "yuyu-node-hello/1\n"
	hello := func(name, answer, expect string) helloCase {
		return helloCase{name, nodeKey.PublicKey, nonce, address, pin, answer, expect}
	}
	var swapped map[string]string
	if err := json.Unmarshal([]byte(answer(nodeKey, helloContext, nonce, address, pin)), &swapped); err != nil {
		panic(err)
	}
	hellos := []helloCase{
		hello("the node answers", answer(nodeKey, helloContext, nonce, address, pin), "ok"),
		hello("an answer to another nonce", answer(nodeKey, helloContext, encode(digest("old nonce")), address, pin), "refused"),
		hello("an answer for another address", answer(nodeKey, helloContext, nonce, "1.2.3.9:24443", pin), "refused"),
		hello("an answer for another port", answer(nodeKey, helloContext, nonce, "1.2.3.4:24444", pin), "refused"),
		hello("an answer for another certificate", answer(nodeKey, helloContext, nonce, address, otherPin), "refused"),
		hello("another node answers", answer(otherNode, helloContext, nonce, address, pin), "refused"),
		hello("signed over another context", answer(nodeKey, "yuyu-node/1\n", nonce, address, pin), "refused"),
		hello("a bit of the signature changed", strings.Replace(answer(nodeKey, helloContext, nonce, address, pin), swapped["signature"], flip(swapped["signature"]), 1), "refused"),
		hello("not JSON", "hello", "refused"),
	}

	beatBody := `{"bootId":"b7Jm2cQe5nR8tUxY","version":"0.2.0","bytesOut":123456789,"bytesIn":98765432,"computers":3,"devices":5,"uptimeSeconds":3600}`
	const path = "/api/v1/nodes/heartbeat"
	beat := func(k pair, context, path string, at int64, body string) string {
		return sign(k, fmt.Sprintf("%sPOST\n%s\n%d\n%x", context, path, at, sha256.Sum256([]byte(body))))
	}
	heartbeat := func(name string, last, at int64, signature, body string, status int, expect string) heartbeatCase {
		return heartbeatCase{name, nodeKey.PublicKey, last, now, nodeID, fmt.Sprint(at), signature, body, status, expect}
	}
	const beatContext = "yuyu-node/1\n"
	goodBeat := beat(nodeKey, beatContext, path, now, beatBody)
	heartbeats := []heartbeatCase{
		heartbeat("a heartbeat", now-minute, now, goodBeat, beatBody, 200, "ok"),
		heartbeat("the first heartbeat", 0, now, goodBeat, beatBody, 200, "ok"),
		heartbeat("a clock 5 minutes behind", now-10*minute, now-5*minute, beat(nodeKey, beatContext, path, now-5*minute, beatBody), beatBody, 200, "ok"),
		heartbeat("a clock more than 5 minutes behind", 0, now-5*minute-1, beat(nodeKey, beatContext, path, now-5*minute-1, beatBody), beatBody, 401, "clock_skew"),
		heartbeat("a clock more than 5 minutes ahead", 0, now+5*minute+1, beat(nodeKey, beatContext, path, now+5*minute+1, beatBody), beatBody, 401, "clock_skew"),
		heartbeat("sent again", now, now, goodBeat, beatBody, 401, "clock_skew"),
		heartbeat("older than the last one", now+1000, now, goodBeat, beatBody, 401, "clock_skew"),
		heartbeat("the body changed", now-minute, now, goodBeat, strings.Replace(beatBody, `"bytesOut":1`, `"bytesOut":2`, 1), 401, "invalid_signature"),
		heartbeat("the time changed", now-minute, now+1, goodBeat, beatBody, 401, "invalid_signature"),
		heartbeat("a bit of the signature changed", now-minute, now, flip(goodBeat), beatBody, 401, "invalid_signature"),
		heartbeat("signed with the key from before a reinstall", now-minute, now, beat(otherNode, beatContext, path, now, beatBody), beatBody, 401, "invalid_signature"),
		heartbeat("signed over another context", now-minute, now, beat(nodeKey, helloContext, path, now, beatBody), beatBody, 401, "invalid_signature"),
		heartbeat("signed for another path", now-minute, now, beat(nodeKey, beatContext, "/api/v1/nodes/join", now, beatBody), beatBody, 401, "invalid_signature"),
	}

	revocations := func(region string, families []string) map[string]any {
		nonce := encode(digest("revocation nonce for " + region))
		raw, _ := json.Marshal(families)
		return map[string]any{
			"regionId": region, "nonce": nonce,
			"snapshot": map[string]any{
				"key": relayKey.ID, "families": families,
				"signature": sign(relayKey, "yuyu-relay-revocations/1\n"+region+"\n"+nonce+"\n"+string(raw)),
			},
		}
	}
	tokenKeys := map[string]string{relayKey.ID: relayKey.PublicKey}
	out := map[string]any{
		"comment": "Made by services/relay/internal/node/genvectors; do not edit. Every key here is a public test key. Bytes are base64url without padding unless a name ends in Hex; times are Unix milliseconds.",
		"keys": map[string]any{
			"relayToken": relayKey, "regionList": regionKey, "node": nodeKey, "otherNode": otherNode,
		},
		"pseudonyms": map[string]any{
			"secretKeyHex":  hex.EncodeToString(secret),
			"derivedKeyHex": hex.EncodeToString(derived),
			"cases":         []pseudonym{mine, name(sponsor2)},
		},
		"revocations": []map[string]any{
			revocations("main", []string{"11000000-0000-4000-8000-000000000001", family}),
			revocations(official, []string{}),
			revocations(sponsor, []string{mine.F}),
		},
		"tokens": tokens,
		"lists": map[string]any{
			"main":     mainURL,
			"response": map[string]any{"key": regions.Key, "payload": regions.Payload, "signature": regions.Signature, "sponsors": sponsors},
			"cases":    lists,
		},
		"join": map[string]any{
			"code":          code,
			"codeSha256Hex": fmt.Sprintf("%x", sha256.Sum256([]byte(code))),
			"cases":         joins,
			"answer": map[string]any{
				"node": nodeID, "regionId": sponsor, "operator": "sponsor", "address": source, "tokenKeys": tokenKeys,
				"limitMbps": 200, "heartbeatSeconds": 60, "serverTime": now,
			},
		},
		"hello": hellos,
		"heartbeat": map[string]any{
			"cases": heartbeats,
			"answer": map[string]any{
				"state": "online", "yield": false, "usedBytes": int64(129629628), "limitBytes": int64(2_000_000_000_000),
				"resetsAt": int64(1798732800000), "limitMbps": 200, "operator": "sponsor", "tokenKeys": tokenKeys,
				"latestVersion": "0.2.0", "serverTime": now,
			},
		},
	}
	var b bytes.Buffer
	e := json.NewEncoder(&b)
	e.SetEscapeHTML(false)
	e.SetIndent("", "  ")
	if err := e.Encode(out); err != nil {
		panic(err)
	}
	return b.Bytes()
}
