package main

import (
	"encoding/json"
	"fmt"
	"strings"
)

// rdVectors reuses the synthetic keys and aliases from vectors.json.
func rdVectors() []byte {
	var base struct {
		Pseudonyms struct{ Cases []pseudonym }
	}
	if err := json.Unmarshal(vectors(), &base); err != nil {
		panic(err)
	}
	mine := base.Pseudonyms.Cases[0]
	rk, tk, nk := key("yr1", "region list yr1"), key("k1", "relay token k1"), key("", "node identity")
	const marker = `{"v":1,"generation":7,"port":35443,"maxStreams":3}`
	entry := fmt.Sprintf(`{"id":%q,"name":"Sample","url":"https://192.0.2.4:34443","pin":%q,"state":"active","group":"community","operator":"sponsor","rd":%s}`, mine.Region, encode(digest("sample pin")), marker)
	sponsor := payload(`"v":1,`, now/1000, entry)
	old := claims("k1", mine.Region, mine.A, mine.F, now, now+hour)
	scoped := strings.TrimSuffix(old, "}") + `,"rd":7}`
	nonce := encode(digest("sample heartbeat"))
	body := fmt.Sprintf(`{"revocationNonce":%q,"bootId":"b7Jm2cQe5nR8tUxY","version":"1.0.0","bytesOut":400000,"bytesIn":390000,"computers":4,"devices":5,"uptimeSeconds":60,"rdVersion":1,"rdGeneration":7,"rdBytesOut":310000,"rdStreams":1,"rdRejectedBandwidth":8,"rdRejectedStreams":4}`, nonce)
	h := heartbeatCase{"applied policy", nk.PublicKey, now - minute, now, "nd_00000000000000000000000000000000", fmt.Sprint(now), sign(nk, fmt.Sprintf("yuyu-node/1\nPOST\n/api/v1/nodes/heartbeat\n%d\n%x", now, digest(body))), body, 200, "ok"}
	out := map[string]any{
		"now": now, "regionId": mine.Region, "a": mine.A, "f": mine.F,
		"regionKey": rk.PublicKey, "tokenKey": tk.PublicKey,
		"sponsors": list(rk, sponsorsContext, sponsor),
		"ordinary": kr2(tk, old), "token": kr2(tk, scoped),
		"heartbeat": h,
		"answer": map[string]any{
			"serverTime": now, "operator": "sponsor", "state": "online", "yield": false,
			"tokenKeys":   map[string]string{tk.ID: tk.PublicKey},
			"revocations": map[string]any{"key": tk.ID, "families": []string{}, "signature": sign(tk, "yuyu-relay-revocations/1\n"+mine.Region+"\n"+nonce+"\n[]")},
			"rdPolicy":    map[string]any{"v": 1, "enabled": true, "generation": 7, "port": 35443, "limitMbps": 37, "maxStreams": 3, "expiresAt": now + 150000},
		},
	}
	b, err := json.MarshalIndent(out, "", "  ")
	if err != nil {
		panic(err)
	}
	return append(b, '\n')
}
