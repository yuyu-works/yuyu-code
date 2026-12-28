# Kettu relay protocol 1

This is the protocol between Kettu clients and a Kettu relay, as kettu-relay serves it. Every relay
of protocol 1 speaks the same messages; relays differ only in who they let sign in and in the
features they add. The test vectors are in [`relay/testdata`](relay/testdata).

A **host** is a Kettu computer: the desktop app or the daemon. A **device** is anything that
connects to a host: the iPhone app, a browser, another computer. The relay joins a device's socket
to a socket the host opens for it and then passes binary messages between them unchanged. They are
the Noise messages of Kettu's encrypted channel; the relay cannot read them.

## For client developers

The facts a client of a self-hosted relay relies on:

- **Discovery.** `GET /v1` answers `{"relay":"yuyu","protocol":1,"regions":[],"features":[...],"version":"0.2.0"}`.
  Kettu's original relay program answers `"relay":"kettu"`; Yuyu Code's clients take either name and refuse any other.
  In default access-key mode a self-hosted relay lists `access-key`, `hosts` (unless `KETTU_RELAY_DISCOVERY=off`),
  and `drain`, plus `web` while it serves the web client. In account token mode (`KETTU_RELAY_TOKEN_KEYS` or
  `KETTU_RELAY_VERIFY_URL`), it lists `hosts` (unless disabled), `relay-tokens` (when public keys are configured),
  and `drain` (plus `web` if enabled), without `access-key`. `regions` is always an empty array on a standalone
  relay. `version` is the program's version and may be missing on other relays.
- **Host sign-in.** In access-key mode, the host puts the relay's access key in the sign-in message's
  existing `token` field: `{"type":"sign-in","publicKey":"...","signature":"...","token":"krk_..."}`.
  The relay compares it in constant time; a wrong key closes the socket with 4401. In account token mode,
  the host sends an account access token or a signed `kr1.` relay token in `token`.
- **Devices.** In access-key mode, a device sends `{"type":"connect","features":["drain"]}` with **no `token` field**.
  The relay also takes an empty or any other token and ignores it. A device must never send a Kettu
  account token to a relay it does not trust for one. In account token mode, the device must include a
  valid token belonging to the same account as the target host; otherwise the relay closes with 4403.
- **Host listing (`GET /v1/hosts`).** When the relay lists `hosts`, signed-in discoverable hosts send a
  `profile` message on their control socket and authorized clients query `GET /v1/hosts` with
  `Authorization: Bearer <credential>` (the relay's `krk_...` access key in access-key mode, or an account /
  `kr1.` relay token in account token mode). Access-key discovery requires no Kettu account and enforces no
  device-count quota.
- **The link.** `kettu-relay link` prints `<origin>#key=<access key>`, plus `&pin=<pin>` for a relay at
  an IP address: `https://relay.example.com#key=krk_...` or
  `https://203.0.113.7#key=krk_...&pin=...`. The origin is `https://host[:port]` with no path; it
  is `http://` only on a loopback address. The key is `krk_` followed by 43 characters of base64url
  (32 bytes). Unknown fields after `#` are ignored. The relay prints the full link on its first
  start and on `kettu-relay link` only; its log shows the key masked as `krk_…` and its last four
  characters, which is not a link a client takes.
- **The pin.** A relay at an IP address has a self-signed certificate. Its pin is the SHA-256 of the
  certificate's SubjectPublicKeyInfo in DER, in base64url without padding (43 characters), the same
  pin clients already use for relays reached by IP. A client checks the pin alone, not the
  certificate's issuer, name or dates.
- **The signed origin** is the origin in the link, exactly as printed.

## Discovery

`GET /v1` returns JSON, readable from any origin (`Access-Control-Allow-Origin: *`):

| Field | Meaning |
| --- | --- |
| `relay` | `"yuyu"` for Yuyu Code or `"kettu"` for Kettu. |
| `protocol` | `1`. A client refuses a relay of another protocol. |
| `regions` | Other relays a client may use. Always `[]` on a self-hosted relay; clients require the field. |
| `features` | What the relay offers beyond the protocol; see Features. |
| `version` | The relay program's version, when it names one. |
| `source` | Optional URL for the relay's AGPL-3.0 source code. Yuyu Code links to the build's release tag or commit when known. |

`GET /v1/ping` answers 204 with no body, for timing a round trip.

## Sockets

All sockets are WebSockets without compression. Text messages are JSON objects except `ping`. A
message, text or binary, is at most 64 KiB; a longer one closes the socket with 1009. Any socket may
send the text `ping` at any time and gets the text `pong`; the relay also sends WebSocket pings and
drops a socket that does not answer.

A host's id is the first 16 bytes of the SHA-256 of its Ed25519 public key, in lowercase base32
without padding: 26 characters of `a-z2-7`. Tokens and nonces are 32 random bytes in base64url.

### Host control socket: `/v1/hosts/<id>`

1. The relay sends `{"type":"challenge","nonce":"<nonce>"}`.
2. Within 10 seconds the host sends
   `{"type":"sign-in","publicKey":"<key>","signature":"<signature>","token":"<credential>"}`, with
   its raw 32-byte Ed25519 public key and a signature over the UTF-8 text

   ```
   kettu-relay/1
   <relay origin>
   <id>
   <nonce>
   ```

   (four lines joined by `\n`, no trailing newline). The origin is the relay's, as the host reached
   it, so a signature cannot be replayed to another relay, id or challenge. The relay checks that
   the key is the id's and the signature verifies, then the credential.
3. The relay sends `{"type":"ready"}`. Another sign-in for the same id later takes this one's place:
   the old socket gets `{"type":"replaced"}` and is closed with 4409.
4. For each device that asks for the host, the relay sends `{"type":"incoming","token":"<token>"}`,
   and the host has 10 seconds to open the accept socket.

Once ready, a host may send `{"type":"token","token":"<credential>"}` to renew its credential, and
`{"type":"profile","profile":{"key":"<x25519>","name":"<name>","platform":"<platform>"}}` (or
`{"type":"profile","profile":null}` to hide itself) to publish its discovery metadata on relays with
the `hosts` feature. Relays without `hosts` accept and ignore `profile` messages. Anything else, or
anything before sign-in, closes the socket with 4400.

Profile field rules:

| Field | Validation |
| --- | --- |
| `key` | The host's raw 32-byte X25519 static public key in base64url without padding (43 characters). |
| `name` | Non-empty display name, trimmed, at most 64 UTF-16 code units, no control characters (`< 0x20` or `0x7f`–`0x9f`). |
| `platform` | Platform identifier matching `^[a-z0-9_-]{1,32}$` (e.g. `darwin`, `linux`, `win32`). |

### Device socket: `/v1/hosts/<id>/connect`

1. Within 10 seconds the device sends `{"type":"connect","token":"<credential>","features":[...]}`.
   The token is what the relay's admission asks for; a self-hosted relay asks for none. The only
   device feature is `drain`.
2. When the host is signed in, the relay tells it `incoming`; once the host opened the accept
   socket, the device gets `{"type":"joined"}`. A host has 32 device slots by default (configurable
   per relay). A device reserves a slot while waiting for acceptance and keeps that same slot when
   joined. A full host refuses another device with 4429. The separate pending limit (32 by default)
   covers sockets that have not joined yet. Only sockets that have not sent `connect` can be evicted
   for a newer one. Address and rate limits still apply.
3. From then on binary messages pass both ways. Until the first binary message from the host's
   side, the pair is held for 10 seconds (a relay setting), then both sockets are closed with 4408,
   so a device the host never answers does not keep a slot. A text message other than `ping` closes both
   sockets with 4400. Either side closing closes the other with 1000, or with the relay's code
   when the relay closed it.

### Accept socket: `/v1/hosts/<id>/accept/<token>`

The host opens it with an `incoming` token. It is joined at once to the device and passes binary
messages. A token that is not one waiting closes it with 4404.

## Close codes

| Code | Reason | When |
| --- | --- | --- |
| 1000 | | The other end of a pair went. |
| 1001 | | The relay is stopping. |
| 1009 | `too_big` | A message over 64 KiB. |
| 1011 | | The relay could not check a credential; try again. |
| 4400 | `malformed` | A message that is malformed or out of turn. |
| 4401 | `unauthorized` | A key that is not the id's, a bad signature, or a credential not taken, such as a wrong or reset access key. |
| 4403 | `forbidden` | The relay refused the device, the device's own login was revoked, or the relay's access key was reset. |
| 4404 | `offline` | The host is offline, only the host's login was revoked, the host did not accept in time, or the accept token is invalid. |
| 4408 | `timeout` | No sign-in or connect within 10 seconds, or a joined pair the host's side did not answer in time. |
| 4409 | `replaced` | Another sign-in for the same id took this one's place. |
| 4429 | `too_many` | Too many connections from an address or to a host in a minute, more than 32 devices at once (or the relay's configured per-host cap), or a full pending queue where only a device that has not sent `connect` may be evicted. |

A refused upgrade is accepted and closed with its code, since a browser cannot read an HTTP status
on a failed WebSocket. Only when the relay is under load does it refuse before the upgrade, with an
HTTP status and `Retry-After`: 503 when it holds as many connections as it takes, or is stopping,
and 429 when one address holds as many as it may, or, while the relay is busy, past the per-minute
limits. A client should try again later, as after 4429. A request on a socket path that is not an upgrade gets 426; an unknown path
gets 404.

## Features

| Feature | Meaning |
| --- | --- |
| `access-key` | Hosts sign in with the relay's access key in `token`; devices bring no token on `/connect`. |
| `hosts` | Hosts may publish a `profile` on their control socket and authorized clients may list online discoverable hosts via `GET /v1/hosts`. |
| `relay-tokens` | The relay verifies short-lived Ed25519-signed relay tokens offline: `kr1.` with configured public keys, and on a node `kr2.`. |
| `regions` | The relay's origin serves a signed regional relay catalog at `GET /v1/regions`. `yuyu-relay` lists the feature with `KETTU_RELAY_REGIONS=on` and leaves the path to the proxy in front of it. |
| `drain` | The relay is about to stop and tells ready hosts, and joined devices whose `connect` listed `drain`, `{"type":"drain"}`. They move elsewhere and close their sockets themselves. |
| `webhooks` | The relay forwards inbound Bot webhook calls at `/hooks/<entryId>` to hosts connected on `/v1/host`. |
| `sync` | The relay offers a zero-knowledge E2EE sync ciphertext store at `/v1/sync/*`, HTTP-isomorphic with Kettu Cloud sync. |
| `web` | The relay serves the Kettu web client at its own origin, with the pairing page at `/pair`. |

Multi-region deployments may also advertise `reports` for client latency reporting.

## Host discovery (`GET /v1/hosts`)

When a relay advertises `hosts`, clients discover online hosts with:

```http
GET /v1/hosts
Authorization: Bearer <credential>
```

- **In `access-key` mode**: `<credential>` is the relay's access key (`krk_...`), compared in constant
  time. Every currently signed-in host that sent a non-null `profile` is returned. There is no account
  requirement and no per-account device cap.
- **In account token mode**: `<credential>` is a `kr1.` relay token or an account access token verified
  against the configured public keys or verify endpoint. Only currently signed-in, non-expired hosts
  belonging to the **same account** that sent a non-null `profile` are returned. If the host's verified
  grant carries a non-empty token family id, it is returned as `clientId` (always sourced from the verified
  grant, never trusted from the host's `profile` frame).

Response (`200 OK`, `Cache-Control: no-store`, `Vary: Origin`):

```json
{
  "hosts": [
    {
      "id": "eh7ddx5bksrgcytl7bkai36se4",
      "key": "<43-char base64url X25519 public key>",
      "name": "Mac Studio",
      "platform": "darwin",
      "clientId": "optional-token-family-id"
    }
  ]
}
```

- Hosts are sorted ascending by `name`, then by `id`, comparing UTF-16 code units, and capped at 64 entries.
- Error responses are JSON `{"error":"<code>"}` with `Cache-Control: no-store`:
  - `401` `unauthorized` — missing, malformed, revoked, expired, or mismatched credential.
  - `405` `Method Not Allowed` (`Allow: GET, OPTIONS`) — methods other than `GET` / `OPTIONS`.
  - `429` `too_many` — per-address rate limit exceeded (default 120 requests/minute).
  - `503` `unavailable` — upstream token verification failed temporarily.
- Cross-origin browser requests (`Origin` header) receive `Access-Control-Allow-Origin: <origin>` only
  when `<origin>` matches the relay's own origin or an explicitly configured origin in
  `KETTU_RELAY_CORS_ORIGINS` (never `*`).

After selecting a discovered host, the client connects to `/v1/hosts/<id>/connect` (without a token in
`access-key` mode, or with the same account's token in account mode) and performs a Noise_IK handshake
with prologue `"kettu-channel/1 discover"`, followed by commit-then-reveal 6-digit code confirmation
approved by both sides before the host adds the device.

## Bot webhook forwarding (`webhooks`)

When a relay advertises `webhooks` (enabled by default in Domain, Proxy, and Loopback modes), hosts
receive external webhook calls through the relay without any Kettu cloud account:

1. **Host WebSocket (`GET /v1/host?hostId=<id>`, aliased at `/v1/webhooks/host`)**:
   - Authenticate via `Authorization: Bearer <credential>` on upgrade (access key `krk_...` in
     access-key mode, or account token in account mode, where a relay token is refused), or via a first text frame
     `{"type":"auth","token":"<credential>"}` within 10 seconds.
   - Server replies `{"type":"welcome","hostId":"<id>","connectedAt":<unix-ms>}`.
   - Host registers its webhook entries with `{"type":"webhooks","entryIds":["<entryId>", ...]}` (up
     to 100 entries, each `^[A-Za-z0-9_-]{16,64}$`); server replies
     `{"type":"webhooks_result","entryIds":[...],"taken":[...]}`.
   - Keepalive: host sends `{"type":"ping"}` and server answers `{"type":"pong"}`.
2. **Public ingress (`POST | PUT | PATCH /hooks/<entryId>`)**:
   - Body is capped at 64 KiB (`413` `payload_too_large`), query string at 4 KiB (`414` `uri_too_long`).
   - Infrastructure/cookie/proxy headers are stripped; up to 64 headers / 8 KiB are forwarded with
     signature, auth, and event headers prioritized.
   - The relay forwards `{"type":"webhook","deliveryId":"wh_<uuid>","entryId":"...","method":"...","headers":{...},"query":"...","bodyBase64":"...","receivedAt":<unix-ms>}`
     to the owning host (waiting up to the reconnect grace window if the host just disconnected) and
     waits up to 10 seconds for `{"type":"webhook_ack","deliveryId":"...","status":"accepted"|"invalid_signature"|"rate_limited"|"rejected","reason":"..."}`.
   - HTTP responses: `202` (`accepted`), `401` (`invalid_signature`), `404` (`unknown_entry`),
     `405` (`method_not_allowed`), `409` (`rejected`), `429` (`rate_limited`), `503` (`offline` / `timeout`).
   - All webhook secrets and signature checks remain strictly on the Kettu host; the relay never
     stores secrets or request bodies.

## Zero-knowledge E2EE sync store (`sync`)

When a relay advertises `sync` (enabled by default; disable with `KETTU_RELAY_SYNC=off`), authorized
clients store and pull end-to-end encrypted workspace sync blobs without any Kettu cloud account:

- **Authentication**: `Authorization: Bearer <credential>` — the relay access key (`krk_...`,
  single default namespace) in access-key mode, or an account token (isolated per account) in
  account token mode.
- **Endpoints** (wire-compatible with `/api/v1/sync/*`):
  - `GET /v1/sync/status` returns `vaultGeneration` and the current revision as `cursor`,
    the same value as `nextCursor` in the item list for that snapshot.
  - `GET /v1/sync/items?domain=&since=&includeDeleted=`
  - `GET /v1/sync/items/<domain>/<itemId>`
  - `PUT /v1/sync/items/<domain>/<itemId>` (`X-Sync-Schema-Version`, `X-Sync-Vault-Generation`, optional `If-Match` / `If-None-Match` / `X-Sync-Device-Id`, 2 MiB max blob)
  - `DELETE /v1/sync/items/<domain>/<itemId>` (90-day tombstone, deletes ciphertext blob immediately)
  - `POST /v1/sync/reset` requires the current `X-Sync-Vault-Generation`. A missing or invalid
    generation returns 400 `invalid_request`. A mismatch returns 409 `vault_generation_mismatch`
    with the current `vaultGeneration` and leaves the vault intact. A successful reset deletes
    all blobs, increments `vaultGeneration` and resets the revision cursor.
- **Item ids**: 1–128 runes (at most 240 bytes) of valid UTF-8, excluding `/` and `\`,
  with no control characters; an id may not be `.` or `..` or contain `..`, since it is used
  verbatim as a blob path segment.
- **Allowed domains**: `settings`, `themes`, `skills`, `mcp`, `workflows`, `commands-roles`,
  `plugins`, `optional`, `memory`, `secrets`, `hosts-network`, `tasks-board`, `client-prefs`.
- All blobs are stored opaque on disk (`0600`) under `<data_dir>/sync/`; the relay never sees
  plaintext or encryption keys.

### Behind an account service

With `KETTU_RELAY_SYNC_SOCKET` set, the relay serves the same paths on that Unix socket only, to an
account service on the same computer that has already signed the user in. The public port answers
`/v1/sync/*` with 404 and does not advertise `sync`. The store differs from the one above:

- **Authentication**: a `ks1.<payload>.<signature>` credential, signed with a relay token key over
  `kettu-sync-token/1\n<payload>`, valid for at most 30 seconds and with no clock grace. The claims
  are `k`, `a`, `f`, `i` and `e` as in a relay token, plus `q` (the account's space in bytes) and `o`
  (`rw` or `purge`). Account tokens and `kr1.` tokens are refused.
- **Writes** are conditional: `PUT` needs `If-Match` or `If-None-Match: *`, `DELETE` needs
  `If-Match`, and both need `X-Sync-Vault-Generation` and `X-Sync-Key-Id` (32 lowercase hexadecimal
  characters). The first write of a generation fixes the key id; another one gets 409
  `key_mismatch`. `POST /v1/sync/reset` needs the current generation.
- **Generations** are Unix seconds. Each account has a ledger apart from its data; when the data is
  missing or older than the ledger, it is set aside for 30 days and an empty vault starts with a
  larger generation.
- **Deletions** do not expire. Usage is the size of the ciphertexts plus 512 bytes for every record,
  deletions included, and is also sent as `X-Sync-Used-Bytes`.
- `POST /v1/sync/purge` takes an `o: "purge"` credential whose `a` is the first 16 bytes of
  `SHA-256("ns:" + accountId)` in hexadecimal. It answers 204, also when repeated, and from then on
  every request for that account gets 403 `vault_erased`.
- Item ids match `[a-zA-Z0-9._-]{1,128}` without `..`. Unknown paths and methods get 404.

## Signed relay tokens (`kr1.`)

Relays advertising `relay-tokens` verify short-lived Ed25519 tokens without contacting the account
service on every connection:

```text
kr1.<payload>.<signature>
```

- `<payload>` is unpadded base64url of a UTF-8 JSON object (at most 1024 base64url characters):
  ```json
  { "k": "<key-id>", "a": "<account-id>", "f": "<token-family-id>", "i": 1733572800000, "e": 1733616000000 }
  ```
  - `k`: signing key id matching `^[A-Za-z0-9_-]{1,16}$`.
  - `a`: account id matching `^[A-Za-z0-9_-]{1,64}$`.
  - `f`: client token family id matching `^[A-Za-z0-9_-]{1,64}$`.
  - `i`, `e`: issued-at and expires-at timestamps in Unix milliseconds (`e > i`, `e - i <= 24h`).
- `<signature>` is the unpadded base64url 64-byte Ed25519 signature over the UTF-8 string:
  ```text
  kettu-relay-token/1\n<payload>
  ```
- Relays allow a 5-minute clock-skew grace window past `e` (and before `i`).

### Tokens for one node (`kr2.`)

A `kr2.` token is bound to one node of the region catalog. It differs from a `kr1.` token in its
prefix, in the text signed, `yuyu-relay-token/2\n<payload>`, and in one more claim, `n`: the region id
of the node it is for, matching `^[a-z0-9][a-z0-9-]{0,31}$`.

| Who checks | `kr1.` | `kr2.` |
| --- | --- | --- |
| A relay with `KETTU_RELAY_TOKEN_KEYS` | taken | refused |
| An official node | taken | taken when `n` is its own id |
| A sponsor's node | refused | taken when `n` is its own id |

The account service tells a node which of the two it is when the node joins. For a sponsor's node `a`
and `f` are names that only that node sees, not the account's and the family's own ids. A client sends
a node nothing but that node's `kr2.` token. Vectors are in
[`internal/node/testdata`](internal/node/testdata).

## Nodes

A node is a relay that an account service lists in its region catalog. `yuyu-relay` runs as one with
`KETTU_RELAY_NODE` set to the account service's origin. It serves protocol 1 at its public IPv4
address under a self-signed certificate, with the features `relay-tokens` and `drain` alone, and
answers clients with 503 until it joined and whenever it takes none.

Bytes are base64url without padding, times are Unix milliseconds. Errors are `{"error":"<code>"}`.

**`POST /api/v1/nodes/join`** uses a one-time code, `yn1_` and 43 characters:
`{"code","publicKey","pin","port","version","os","arch","distro","bootId"}`, where `publicKey` is the
node's Ed25519 key. The service takes the address the request came from for the node's, and before it
answers calls `https://<address>:<port>/v1/node/hello?nonce=<32 random bytes>`, checking the pin. The
node answers `{"publicKey","signature"}`, signed over the text `yuyu-node-hello/1`, the nonce, the
address with its port as in the request's `Host`, and the pin, joined by `\n`. Then the join answers
`{"node","regionId","operator","address","tokenKeys","limitMbps","heartbeatSeconds","serverTime"}`.
Until the code expires, the same key, pin, address and port get that answer again, in case it was lost
on its way; from anyone else a used code is `invalid_code`.

| Status | `error` | The node |
| --- | --- | --- |
| 424 | `unreachable`, `pin_mismatch` | tries again every 20 seconds for 10 minutes; the code stays good |
| 429, 5xx | | tries again after `Retry-After` |
| other | `invalid_request`, `invalid_code`, `address_changed`, `address_in_use`, `bad_address` | stops |

**`POST /api/v1/nodes/heartbeat`**, once a minute:
`{"bootId","version","bytesOut","bytesIn","computers","devices","uptimeSeconds"}`. The byte counts are
those of messages passed since the node started under this `bootId`, plus what its last run had not
reported; the service adds 5% for TLS and TCP. The headers are `X-Node`, `X-Node-Time` and
`X-Node-Signature`, signed over the lines `yuyu-node/1`, `POST`, the path, the time and the lowercase
hex SHA-256 of the body. Each time is above the last. The answer is `{"state","yield","usedBytes",
"limitBytes","resetsAt","limitMbps","operator","tokenKeys","latestVersion","serverTime"}`, with the 5%
in `usedBytes` and `null` for no limit. A heartbeat that gets no answer within 10 seconds, or whose
connection fails, is sent again 10 to 15 seconds later, three times in a row at most; then the node
goes back to once a minute until a heartbeat is taken. Any answer other than 200 keeps its usual wait.

The signed body includes aggregate load only. Keep missing readings from older nodes unknown.
A zero count means the node measured no activity. Never include a client address, account alias
or device identifier in the load report.

| Field | Meaning |
| --- | --- |
| `computers`, `devices` | Signed-in hosts and admitted device sockets, including devices awaiting host acceptance |
| `tcpConnections` | Current relay WebSockets across host, device and accept connections |
| `udpConnections` | Distinct UDP endpoints that received a STUN Binding reply in the last 60 seconds. Zero when disabled. |
| `udpPort` | Actual STUN listener port. Omit when disabled. The TCP port comes from registration. |
| `measuredMbps` | Peak observed outbound application throughput since the last successful heartbeat, in decimal Mbps. Sample successful writes over elapsed monotonic time at the meter interval (normally one second). Omit when idle or before the first sample. |

| Status | `error` | The node |
| --- | --- | --- |
| 401 | `clock_skew`, with `serverTime` | goes by the service's time and sends it again |
| 401 | `invalid_signature` | takes no new clients and tries again in an hour |
| 409 | `address_changed` | takes no new clients until a heartbeat is taken |
| 410 | `removed` | sends `drain`, closes every socket a minute later and stops |

From 90% of its limit, or when told `yield`, a node sends `drain`; at 100% it closes every socket and
takes none until the limit or the month changes. After 24 hours without an answer it takes no new
clients.

### Nodes that update themselves

`install-node.sh` sets a node up with a launcher, which starts the newest version of `yuyu-relay` that
is signed and works on the computer. Such a node adds `updater` to its heartbeats, as
`{"launcher":1,"enabled":true,"ready":"0.4.0"}`, and follows two more objects in the answers. The service
leaves both out for a node without `updater`, which would ignore them.

| `updater` | Meaning |
| --- | --- |
| `launcher` | Generation of the launcher, which no update changes. |
| `enabled` | `false` when the owner turned updates off. No answer turns them on. |
| `trial` | `true` while the running version has yet to prove itself. Omit otherwise. |
| `ready` | The version that is downloaded, checked and found to run here. Omit for none. |
| `failed` | `{"version","reason"}` of the newest version above the running one that failed on this node and is never tried again: `no_heartbeat`, `exited`, `stopped` or `not_started`. Omit for none. |
| `problem` | `{"version","reason"}`: why the version named by the service is not ready. `not_newer` and `failed` stay; `download`, `no_space`, `signature`, `checksum`, `cannot_run` and `blocked` are tried again after 5 minutes, and after twice as long each time, up to 6 hours. `blocked`: what else is in the node's data would keep the launcher from starting that version, and the node cannot clear it away. Omit for none. |

Each answer says everything anew: what it leaves out no longer holds.

`"update":{"version":"0.4.0","switch":true}` names the version to have ready. The node downloads it from
Yuyu Code's download service, at an address built into it, and checks its signature. With `switch` it
then changes over, unless a remote desktop is being watched: it sends `drain`, takes no new clients and
answers with 503 until all have left or a minute has passed, and exits for the launcher to start the
new version. A version on trial does not switch. The new version has two minutes to have a heartbeat
taken and ten to run without a break. When it misses the first, exits three times before the second, or
exits with status 78, the one before it comes back and reports it as `failed`.

`"tuning"` sets limits. The node goes by its own value for one that is missing, out of its bounds or of
another type, and `KETTU_RELAY_MAX_CONNECTIONS` and `KETTU_RELAY_MAX_CONNECTIONS_PER_ADDRESS` in its
settings come before both.

| `tuning` | Own value | Bounds | Holds for |
| --- | --- | --- | --- |
| `maxConnections` | 1000 | 100 to 4000, and no more than four tenths of the computer's memory hold, at 200 KiB each and 50 KiB more for each queued message above 4 | new connections |
| `maxConnectionsPerAddress` | 64 | 16 to 1000 | new connections |
| `keepaliveSeconds` | 30 | 15 to 120 | new connections |
| `writeTimeoutSeconds` | 15 | 5 to 60 | new connections |
| `queuedMessages` | 4 | 2 to 8; more than 4 only where that memory holds 1000 connections | new connections |
| `fairShare` | `true` | | all; `false` passes messages in the order they come |

### Remote Desktop on a sponsor node

Any number of active, non-main `community` regions operated by a `sponsor` may
independently carry `rd` in the signed `sponsors` payload. An example is
`{"v":1,"generation":7,"port":35443,"maxStreams":3}`. The version must be 1, the
generation a positive safe integer, the stream count a positive signed 32-bit integer
per account, and the dedicated port in 1024..65535, distinct from the ordinary port.
`webOrigin` is reserved for a future HTTPS origin and is omitted. This version has no
browser endpoint. The main catalog, ordinary routing and `official` checks are unchanged.

Both peers must independently revalidate the current catalog at the main relay using
their own `kr1.` (a 304 is valid only for the same account and verified view). Check the
sponsor signature context, nondecreasing serial and each entry's unique region ID,
original group, operator, state, IP, pin and all fields. Exclude invalid markers and
all entries involved in duplicate IDs or conflicting ordinary or dedicated endpoints.
On signature failure, stale disk data or a missing sponsor list, keep ordinary routing
and disable this path. Discard the view
and ETag on account change. A peer, node or historical address cannot confer permission.
Both peers must support `rd-relay-v1` on their paired control connection. Only try this
path if settings allow it and the user agreed to it, and beside direct and P2P attempts:
the viewer may connect here while P2P is tried, and shows a picture from here once P2P
failed or had three seconds. P2P goes on behind that picture, which moves over when it is
through, so a node may see a pair end within seconds. When the line to the node breaks
before there is a picture, the viewer may connect again after 1, 2, 4 and 8 seconds, until
20 seconds after it began. A viewer whose connection dropped may go back to its node
first, while that entry and its generation are unchanged.

The optional signed `rd.load` is integer egress utilization in percent (0..100,
default 0). It affects ranking only. The viewer ranks eligible nodes with measured
latency first, by RTT in milliseconds plus `penaltyMs` plus twice `load`. For unmeasured
nodes omit the RTT term. Break ties by ascending ASCII region ID. The host independently
checks the requested ID and generation against its own eligible set. Renewals stay on
that binding even when rankings change. Each grant, stream count, budget, lease and
withdrawal applies to one node only.

Each peer calls `POST /api/v1/relay/token?rd=1` itself. An eligible account gets the
usual `nodeTokens[id].token` for each eligible node, with an additional signed integer
claim `rd` equal to the catalog generation. The one-hour `kr2.` still works for ordinary
traffic. A legacy request or ineligible account gets no such claim. Free and paid
accounts use the same rules. The request parameter alone grants nothing.

- Use the signed IP, dedicated port and original SPKI pin. Require `rd-relay-v1` from
  `GET /v1` there and the entry in the catalog as revalidated before sending a credential;
  the socket may open meanwhile. Refuse redirects. Check `kr2.`, `n`,
  `rd` and expiry against the verified entry. Never substitute the top-level token,
  a `kr1.`, an access token, another node's token or a credential supplied by a peer.
  On a missing token, 4401 or 4403, recheck account and catalog and coalesce refreshes
  to one retry per node per 60 seconds.
- Only the dedicated listener accepts `/v1/rd/hosts/<id>`, its `/connect` and one-use
  `/accept/<token>`. Use the host challenge above with origin `https://<ip>:<rd-port>`.
  The ordinary listener never advertises this feature or accepts these paths. Disabled
  or invalid routes return 404. No host profiles or discovery on the dedicated path.
- The host signs in and waits for `ready` before inviting the device. Both grants must
  be signed for this sponsor, current generation and same pseudonymous account `a`.
  Families `f` may differ. Host registration is shared only within this purpose.
  The host renews on its registration socket for all associated pairs. Each device
  renews on its own connect socket. Send `{"type":"token","token":"<kr2>"}` before
  expiry, preserving each login, account, node and generation. No expiry grace.
  Close on expiry, failed renewal, either family's revocation or loss of policy.
  Host authorization failures use 4401, device failures 4403. A device whose host
  disappears or loses authorization sees 4404, or 1000 when the host's accepted socket
  goes before its registration. Both codes come alike from a host that ended the picture
  and from one whose line broke. So before a viewer opens the picture again by itself, it
  asks the host over the control connection it prepared the pair on, and leaves it to the
  user if that answers within three seconds. A host that names `remote-desktop-replaces`
  in its features needs no asking: it turns away a viewer its owner disconnected.
- A pending or joined pair occupies one slot until it ends. A registration or accept
  socket takes no additional slot. Inside the encrypted data connection the peers
  enforce pairing, one prepared viewer and only its control and video streams.
  The relay cannot inspect the ciphertext. Close the registration after the last
  viewer or preparation timeout. Keep ordinary traffic separate.
- Reject a new pair with WebSocket **4431** (`rd_streams`) for the account limit or
  **4430** (`rd_bandwidth`) for bandwidth pressure. Keep 4429 distinct. Do not
  automatically retry a capacity refusal, except for a viewer whose connection dropped:
  the node may still count that pair, so the viewer may try again every few seconds for up
  to a minute, and every ten seconds after that while its window is open. Divide the
  desktop budget equally among accounts with pending or joined pairs. All rooms and both
  directions for one account share its allocation. Pace each account before the aggregate
  limiter under the whole-node budget, allowing 5% overhead. At 95% of its share over
  five seconds, stop admitting additional pairs for that account until usage
  stays below 90% for five seconds. A new account can still join. Reclaim a
  share when its last pair ends. Keep recent usage briefly across reconnects
  so a new first pair does not reset the admission window. A stalled pair may
  close with 4430.

The signed heartbeat adds these top-level fields:

| Field | Meaning |
| --- | --- |
| `rdCores`, `rdMemoryBytes` | Logical CPUs and total physical memory reported by the node. Omit unavailable values. Never accept applicant-supplied measurements. |
| `rdVersion` | Supported protocol version, currently 1 |
| `rdGeneration` | Applied generation, zero at boot or while disabled |
| `rdBytesOut` | Successfully written application bytes on this listener since boot, already included in `bytesOut` |
| `rdStreams` | Current pending and joined pairs |
| `rdRejectedBandwidth`, `rdRejectedStreams` | Cumulative refusals by reason since boot |

The response can include `rdPolicy` with `v: 1`, `enabled: true`, `generation`,
`port`, `maxStreams`, `limitMbps` (positive signed 32-bit integer) and `expiresAt`
(Unix milliseconds, at most 150 seconds after `serverTime`). Apply only with valid
node identity, keys and revocations. The dedicated rate must be strictly below
the whole-node `limitMbps` in that same response. A missing, disabled, invalid or expired policy
turns this path off. Start closed, bind the listener and enforce both limits before
acknowledging on the next heartbeat. Only advertise and issue grants after that
acknowledgement. On withdrawal or generation change close old pairs immediately.
Never extend this lease using the ordinary offline allowance. Compute Mbps as
`deltaBytes * 8 * 1.05 / deltaSeconds / 1000000` only for adjacent fresh samples of
the same boot with nondecreasing counters. Report no account or device identifiers.

[Signed examples](internal/node/testdata/rd.json) use synthetic identities and limits.
Run `go test -race -count=1 -run ^TestRDWire$ ./internal/node` with `RD_TEST_VECTOR`
set to an independently generated fixture in the same format to check interoperability.

#### Desktop video over UDP

With `KETTU_RELAY_RD_UDP=on`, a sponsor node adds `rd-udp-v1` to the dedicated
`GET /v1` only while its [STUN listener](#optional-stun-listener) is open.
The setting defaults to `off` and requires `KETTU_RELAY_STUN_LISTEN`. Ordinary
and standalone relays never advertise it. Keep the TLS pair open and use it
for video if the feature is absent or the UDP path stops working.

Only the joined host-side `/v1/rd/hosts/<id>/accept/<token>` socket may send
these text messages. The node replies on that same socket.

| Request | Reply |
| --- | --- |
| `{"type":"udp","host":{"ufrag":"…","pwd":"…"},"device":{"ufrag":"…","pwd":"…"}}` | `{"type":"udp","port":3478}` with the actual UDP port on success. Each request replaces the pair's previous registration. |
| `{"type":"udp"}` | `{"type":"udp"}` after removing the registration. |

Use the two video ICE credentials. Each `ufrag` has 4 to 256 characters and
each `pwd` has 22 to 256. Only ASCII letters, digits, `+` and `/` are valid.
The message limit is 2048 bytes. Malformed messages, other sockets (including
the device) and nodes with the setting off follow the existing 4400 rule.
With the setting on, a closed UDP port, a full table or a conflicting username
returns `{"type":"udp"}` and leaves TLS open. Each joined pair has at most one
registration. The node refuses a new registration if the table already holds
at least half the current socket limit, rounded down. Lowering the limit
leaves existing registrations in place.

- An ICE Binding request names the sender with the complete
  `receiver-ufrag:sender-ufrag` username. The node checks MESSAGE-INTEGRITY
  with the receiver's password, at most 100 checks per sender per second.
  Only a valid check can bind or replace the sender's source IP and port.
  A replacement immediately retires the old address. An address already
  bound to another endpoint cannot be claimed.
- Once both addresses are verified, the node forwards checks, STUN responses,
  DTLS and SRTP unchanged to the opposite endpoint. It drops malformed checks,
  unknown sources, packets without a verified destination and datagrams over
  1500 bytes. Registration sends no UDP traffic. There is no queue or retry.
- Both directions share the account and desktop bandwidth limits with TLS,
  including the 250 ms burst. A packet that would have to wait for either
  budget is dropped without closing TLS. UDP packets also count toward the
  node-wide rate limit. Ordinary traffic waits longer to keep the combined
  rate within that limit. Its queue alone cannot delay or drop a UDP packet.
  Only successful UDP writes count toward `rdBytesOut`, node traffic and
  throughput.
- Ending the pair removes its registration, including on grant expiry,
  revocation, policy loss, generation change and shutdown. Closing the STUN
  listener clears all registrations without a notification. Register again
  after it reopens.

## Signed region catalog (`GET /v1/regions`)

Relays advertising `regions` serve `GET /v1/regions` (`HEAD` and `OPTIONS` supported, `ETag` / `If-None-Match`
supported, `Access-Control-Allow-Origin: *`, `Cache-Control: no-cache`) returning:

```json
{
  "key": "<key-id>",
  "payload": "<base64url UTF-8 JSON>",
  "signature": "<base64url 64-byte Ed25519 signature>"
}
```

- `<signature>` is Ed25519 over `"kettu-regions/1\n" + payload`.
- The answer may hold `sponsors`, a second list of the same three fields for nodes that sponsors run.
  Its payload has the same form and a serial of its own; its signature is over
  `"yuyu-sponsor-regions/1\n" + payload`, so neither list can stand in for the other. Clients that do
  not know the field ignore it.
- Decoded `<payload>` JSON:
  ```json
  {
    "v": 1,
    "serial": 1,
    "issuedAt": 1733572800000,
    "place": { "country": "US", "asn": 64512 },
    "regions": [
      {
        "id": "us-west",
        "name": "US West",
        "names": { "en": "US West", "zh-CN": "美国西部" },
        "country": "US",
        "url": "https://us-west.relay.example.com",
        "state": "active"
      },
      {
        "id": "jp-1",
        "name": "Japan",
        "country": "JP",
        "url": "https://203.0.113.7:24443",
        "pin": "<43-char base64url SPKI SHA-256>",
        "state": "active",
        "group": "community",
        "operator": "yuyu"
      }
    ],
    "stun": ["stun.example.com:3478"]
  }
  ```
  - `v` is `1`; a payload without it is refused whole.
  - `state` is `"active"` or `"probe"`. Regions reached by bare IP name their port and set `pin` to the
    43-char base64url SPKI SHA-256 certificate pin; domain regions leave `pin` out. A region with
    `"pin": null` is dropped.
  - `operator` is `"yuyu"` or `"sponsor"`: who runs a node. The main relay has none.
  - Entries in the signed `sponsors` list can include `pool` (`"sponsor"` or `"premium"`) and,
    only for Pro viewers, `"pro": true`. Clients rank nodes by speed, not by pool. A sponsor node
    counts as 30 ms slower than it is, so that an official one goes before it when about as fast;
    for Pro viewers a premium node is spared that. Treat an unknown or missing pool as ordinary.
    These hints leave ownership, official-only filtering and independent `rd` approval unchanged.
    Different views of the same serial can have different ETags.
  - `penaltyMs`, from 0 to 60000, counts as that much more latency when a client ranks regions.
  - Desktop and daemon clients accept additional custom region signing keys via `KETTU_REGION_KEYS`
    (`id=base64urlKey,...`).

## Optional STUN listener

Set `KETTU_RELAY_STUN_LISTEN=:3478` and allow inbound UDP on that port to answer STUN Binding
requests. Leave it unset to keep the listener off. Use `127.0.0.1:3478` or `[::1]:3478` for local
testing. In node mode an official node can run the listener. A sponsor node also needs
explicit approval from the account service for that node. Its latest successful heartbeat
response must include `"operator": "sponsor"`, `"state": "online"` and `"stunAllowed": true`.
A failed heartbeat or a response without approval closes the sponsor's UDP listener. Approval
is never persisted and does not change the node's operator or relay permissions. On removal,
the node closes UDP before giving existing relay connections time to move.

Publish the reachable addresses of two servers with distinct public IPs in the signed main
list's `stun` array, as `host:port` or `[IPv6]:port`. Leave the sponsor list's array empty.
Clients use the mapped addresses to try a direct connection.

The UDP service answers unauthenticated RFC 5389/8489 Binding requests with XOR-MAPPED-ADDRESS.
It provides no TURN service. See [Desktop video over UDP](#desktop-video-over-udp) for
authenticated forwarding on this port. Plain Binding requests retain their 512-byte limit
and rate limits of 20 per source IP and 512 across all sources per second. Only aggregate
packet counts are logged.

## Self-hosted account service contract

Desktop and daemon clients can point to a compatible self-hosted account service and main relay via
`KETTU_ACCOUNT_URL` and `KETTU_RELAY_URL` (web and mobile builds configure these at build time). To run
`kettu-relay` alongside a self-hosted account service, configure `KETTU_RELAY_TOKEN_KEYS` (or
`KETTU_RELAY_TOKEN_KEYS_FILE`) and/or `KETTU_RELAY_VERIFY_URL`.

### Account service HTTP endpoints expected by Kettu clients

| Method & Path | Auth | Purpose & Response Shape |
| --- | --- | --- |
| `POST /api/oauth/token` | Form (`application/x-www-form-urlencoded`) | OAuth 2.0 token endpoint supporting `grant_type=authorization_code` (PKCE, `client_id` e.g. `kettu-desktop` / `kettu-web`), `grant_type=refresh_token`, and `grant_type=urn:ietf:params:oauth:grant-type:device_code` (`kettu-daemon`). Returns `{"access_token","refresh_token","expires_in"}`. |
| `POST /api/oauth/device` | Form (`client_id`, `client_info` JSON) | RFC 8628 device authorization start for headless daemons. Returns `{"device_code","user_code","verification_uri","verification_uri_complete"?,"expires_in","interval"}`. |
| `POST /api/oauth/revoke` | Form (`token`, `token_type_hint`, `client_id`) | RFC 7009 sign-out / family revocation. |
| `GET /api/v1/me` | `Bearer <access_token>` | Returns `{"account":{"id","email","name","avatarUrl"},"subscription":{"status"},"plan"?,"usage"?,"points"?}`. `plan` (optional) is `{"id","name","maxDevices","storageBytes"}` (`maxDevices` is `null` when unlimited); `usage` (optional) is `{"devices","storageBytes"}`. |
| `GET /api/v1/me/clients` | `Bearer <access_token>` | Returns `{"clients":[{"id","kind","name","os","version"?,"lastUsedAt","current"}]}` (up to 200 items, `lastUsedAt` ISO-8601 or ms). |
| `PATCH /api/v1/me/clients/current` | `Bearer <access_token>` | Optional JSON patch updating `name`, `version`, `os`, `arch`, `deviceId`. |
| `POST /api/v1/relay/token` | `Bearer <access_token>` | Issues a short-lived `kr1.` relay token for relays advertising `relay-tokens`: returns `{"token":"kr1....","expiresAt":<unix-ms>}`. |

### External verify endpoint (`KETTU_RELAY_VERIFY_URL`)

When `KETTU_RELAY_VERIFY_URL` is configured on `kettu-relay`, the relay validates non-`kr1.` Bearer tokens
by sending `GET <KETTU_RELAY_VERIFY_URL>` with `Authorization: Bearer <token>` (and optional
`X-Relay-Verify-Secret: <KETTU_RELAY_VERIFY_SECRET>`, without following redirects):

- `200 OK` JSON in either form:
  - Dedicated format: `{"accountId":"<id>","familyId":"<optional-family-id>","expiresAt":<optional-unix-ms-or-rfc3339>}`
  - `/api/v1/me`-compatible format: `{"account":{"id":"<id>"},"clientId":"<optional-family-id>","expiresAt":<optional-unix-ms-or-rfc3339>}`
- `401` / `403`: token rejected (cached briefly for 1 minute).
- Any other status or redirect: treated as transient verification failure (`503` on HTTP, `1011` on WebSocket).

### Revoking relay logins

At startup and once a minute, a main relay with token keys and a verify secret sends a GET to the
same verify URL with the secret and `X-Relay-Revocations: <nonce>`, without a bearer token. A listed
node includes `revocationNonce` in its signed heartbeat instead. Each nonce is 32 fresh random bytes
in unpadded base64url. Older nodes omit it and keep their existing response and expiry behavior.
The main relay logs a failure once and retries after one, two, four and then five minutes at most.
A successful fetch logs recovery and restores the one-minute interval.

The optional response field `revocations` contains `key` (token key ID), `families` (a JSON array of
up to 16,384 unique login family IDs), and `signature` (unpadded base64url Ed25519). Sign the UTF-8
bytes of `yuyu-relay-revocations/1\n<region>\n<nonce>\n<families>` with the token signing key. Use
`main` or the node's region ID and compact JSON for the array, in the order sent. The relay checks
the signature with a configured key on the main relay. Nodes apply the token keys from the
authenticated heartbeat before checking its snapshot, including on the first response after a key
rotation. The full response is limited to 1 MiB. Missing, invalid or oversized responses leave the
last valid snapshot in effect for up to 24 hours and 5 minutes from receipt. This local retention
limit is the maximum token lifetime plus clock grace. A new valid snapshot replaces the previous
one immediately.

Each response from the account service covers the issued token lifetime plus clock grace
(currently one hour plus five minutes).
Account deletion and explicit removals take priority over replacements and routine expiry.
Within each priority the newest entries win. Any omitted login still expires with its token.
IDs match the verified `f` or `familyId`, including the per-node aliases on sponsored nodes.
Removing an account revokes all its login families. A match closes existing sockets and prevents
reuse of the credential. A missed update or restart needs no cursor. The next valid snapshot
covers the same window.

## Changing the protocol

Protocol 1, everything under `/v1`, only grows. Fields, messages and close codes keep their meaning;
something new is added with a feature in `GET /v1`, and a side that does not know it keeps working.
Every side ignores fields, messages and features it does not know. A change that cannot be made that
way is protocol 2, under `/v2`; relays then serve `/v1` beside it for at least 12 months, and
clients keep speaking 1 for at least 12 months after relays can speak 2. kettu-relay takes nothing
away except in a major version after those 12 months.
