# Node mode test vectors

`vectors.json` is what `genvectors` prints; change the generator, never the file:

```sh
go run ./internal/node/genvectors > internal/node/testdata/vectors.json
```

The relay, the account service and the clients all test against it. Each case says what it should
give in `expect`: `ok`, `refused`, or the error the account service answers. Signatures are Ed25519,
so the same input always gives the same bytes. Bytes are base64url without padding, or lowercase hex
where the name ends in `Hex`; times are Unix milliseconds.

| Section | What is signed or hashed |
| --- | --- |
| `pseudonyms` | `derivedKeyHex` is HKDF-SHA256 of the secret key's bytes with no salt, the info `yuyu-node-pseudonym/1` and 32 bytes of output. `a` is the first 32 hex digits of HMAC-SHA256(derived key, `account\n<regionId>\n<account id>`), `f` the same with `family` and the family id. |
| `tokens` | `kr1.`: `kettu-relay-token/1\n<payload>`. `kr2.`: `yuyu-relay-token/2\n<payload>`. The order of the claims does not matter; the payload is signed as sent. `role` is who checks the token: `main`, `official` or `sponsor`. Both kinds last at most 24 hours and have 5 minutes of grace at either end. |
| `lists` | `kettu-regions/1\n<payload>` for `regions`, `yuyu-sponsor-regions/1\n<payload>` for `sponsors`. `stale` is a good signature under a serial below `newestSerial`. `regions` lists the ids left after the client dropped the entries it does not take. |
| `join` | Nothing is signed. The account service keeps the SHA-256 of the whole code, `yn1_` included. `source` is the address the request came from. A used code stays good until it expires for the machine in `usedBy` alone, the same key, pin, address and port: the answer may have been lost on its way, so it is given again, without calling back. |
| `hello` | `yuyu-node-hello/1\n<nonce>\n<ip:port>\n<pin>`, with no line end after the pin. `answer` is the body the node sends; the rest is what the account service expects it to match. |
| `heartbeat` | `yuyu-node/1\nPOST\n/api/v1/nodes/heartbeat\n<X-Node-Time>\n<lowercase hex SHA-256 of the body>`, with no line end at the end. The signature is checked before the time. A time that is not above the last one taken is `clock_skew` too. |

A pin is the SHA-256 of the certificate's SubjectPublicKeyInfo, not of the whole certificate.

Clients up to 0.1.1 do not read `operator`, so they keep the region that "a sponsor's region in the
official list is dropped" drops; the rest they read as the vectors say.
