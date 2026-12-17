# Yuyu Code push gateway

**English** · [简体中文](README.zh-CN.md)

A computer running Yuyu Code (the desktop app or the daemon) notifies a paired iPhone or iPad
while you are away from it: a request waits for an answer, a turn ended, a run failed. It seals
each notification to the device's key and posts it here; the gateway checks who sent it and hands
it to Apple's push service (APNs). The gateway never sees what a notification says.

The protocol is the hosts' [`src/shared/remote/push.ts`](../../src/shared/remote/push.ts). Kettu's
own gateway is not public, so this one is Yuyu Code's, and its tests read the hosts' test vectors
(`src/shared/remote/push-vectors.json`): a change to the protocol changes both in one pull request.
Browsers get Web Push straight from the host, so the gateway serves only Apple's devices.

## What it checks

For each `POST /v1/push`, in this order:

1. the client's address, at most 10 pushes a second after a burst of 200 (an IPv6 /64 counts as
   one address);
2. the body's length, at most 8,192 bytes;
3. the host's Ed25519 key (`Kettu-Host-Key`) and its signature (`Kettu-Signature`) over
   `kettu-push-request/1`, the gateway's origin, the host's id and the body, one per line, so a
   signature fits only that body at this gateway;
4. the body, as the hosts' `parsePushRequest` reads it, and its time, within five minutes of the
   gateway's clock;
5. the host, at most 1 push a second after a burst of 60;
6. the account behind the access token (`Authorization: Bearer`), which the account service names;
   the gateway keeps the answer five minutes, a refusal 30 seconds;
7. the account, at most 2 pushes a second after a burst of 120.

A refusal is `{"error": <reason>}`, as the hosts' `PushRefusal` lists them:

| Status | Reason         | When                                                         |
| ------ | -------------- | ------------------------------------------------------------ |
| 400    | `malformed`    | the body is not a push request                               |
| 401    | `unauthorized` | the key, the signature or the time does not check out        |
| 403    | `signed_out`   | the access token is not a signed-in account's                |
| 410    | `unregistered` | Apple no longer takes the token; the host drops it           |
| 413    | `too_big`      | the body is longer than 8,192 bytes                          |
| 429    | `too_many`     | too many pushes from the address, host or account, or to the token at Apple; with `Retry-After` |
| 502    | `apns`         | Apple refused the push or could not be reached               |
| 503    | `unavailable`  | the account service cannot tell now; with `Retry-After`      |

A host tries again after a 429 or a 5xx, and not after the rest.

## What Apple gets

The sealed envelope rides as it came. Until the app's notification service extension opens it, or
when it cannot, a notification shows the app's fallback text, named by keys of its string catalog.

| Push              | `apns-push-type` | Topic                                     | Priority | Payload                                                                                          |
| ----------------- | ---------------- | ----------------------------------------- | -------- | ------------------------------------------------------------------------------------------------ |
| Alert             | `alert`          | the bundle id                             | 10       | `aps.alert` with `push.fallback.title` and `push.fallback.body`, `sound`, `mutable-content`; `sealed` beside `aps`; the host's tag as `apns-collapse-id` |
| Background        | `background`     | the bundle id                             | 5        | `aps.content-available`; `sealed` beside `aps`                                                   |
| Live Activity     | `liveactivity`   | the bundle id + `.push-type.liveactivity` | 10       | `aps.content-state.sealed`, `timestamp` and `stale-date` by the gateway's clock; a start adds `WaitingRequestsAttributes` with `attributes.sealed` and an alert with `push.activity.title` and `push.activity.body`; an end is dismissed at once |

An alert expires after the host's `ttl` (a day without one), a Live Activity's push at its stale
date, the rest after an hour. APNs `410`, `BadDeviceToken` and `DeviceTokenNotForTopic` answer
`unregistered`, so the host drops the token and the app sends its token again on its next
connection.

## Running it

It takes its settings from the environment and listens on plain HTTP, behind a proxy that serves
TLS at the origin the hosts post to:

| Variable                | Default                              | What it is                                                                   |
| ----------------------- | ------------------------------------ | ---------------------------------------------------------------------------- |
| `PUSH_LISTEN`           | `:8080`                              | address to listen on                                                         |
| `PUSH_ORIGIN`           | `https://yuyu-code-push.anzhiyu.com` | the origin hosts post to and sign; several with commas                      |
| `PUSH_VERIFY_URL`       | `https://code.anzhiyu.com/api/v1/me` | the account service's token check: https, or http on loopback               |
| `PUSH_VERIFY_SECRET`    |                                      | sent as `X-Push-Verify-Secret`, for a check that asks for one                |
| `PUSH_APNS_KEY_FILE`    |                                      | the `.p8` key from the Apple Developer account                               |
| `PUSH_APNS_KEY_ID`      |                                      | its key id                                                                   |
| `PUSH_APNS_TEAM_ID`     |                                      | the team id                                                                  |
| `PUSH_APNS_TOPIC`       | `com.anzhiyu.yuyucode.ios`           | the iOS app's bundle id                                                      |
| `PUSH_CLIENT_IP_HEADER` |                                      | the header the proxy puts the client's address in, as `X-Real-IP`: set it behind a proxy, or every push counts against the proxy's address; never without one, since a client could then pick its own |
| `PUSH_DRY_RUN`          |                                      | `1` checks and logs each push and sends none, needing no key                 |

The token check answers 200 with `{"account": {"id": …}}`, as `/api/v1/me` does, or
`{"accountId": …, "expiresAt": …}`, with `expiresAt` in milliseconds or RFC 3339, and 401 or 403
for a token that is not a signed-in account's. These are the answers the relay's
`KETTU_RELAY_VERIFY_URL` reads too.

With Docker:

```sh
docker build -t yuyu-push services/push
docker run -d --name yuyu-push --restart unless-stopped -p 127.0.0.1:8080:8080 \
  -v /etc/yuyu-push/AuthKey.p8:/run/secrets/apns.p8:ro \
  -e PUSH_APNS_KEY_FILE=/run/secrets/apns.p8 -e PUSH_APNS_KEY_ID=<key id> -e PUSH_APNS_TEAM_ID=<team id> \
  -e PUSH_CLIENT_IP_HEADER=X-Real-IP yuyu-push
```

The container runs as user 65532, which must be able to read the key. One key serves the
production and sandbox environments; each request names its own. `GET /healthz` answers 200 while
it runs. It logs each push with the host, the account, the kind, the first eight characters of the
token and Apple's answer, and never the access token or the envelope.

## Development

```sh
cd services/push
go test ./...
go build -o /tmp/yuyu-dev/bin/yuyu-push .
```

[`tools/yuyu/README.md`](../../tools/yuyu/README.md) runs it in a dry run beside the other local
services, for a development host to send to.

## License

[AGPL-3.0](../../LICENSE), as the rest of Yuyu Code.
