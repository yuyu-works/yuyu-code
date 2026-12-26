# Running yuyu-relay

How to run the relay on your own server, connect Yuyu Code to it, and every setting. [简体中文](./deploy.zh-CN.md)

For the usual setup step by step, with the install script, see the [setup guide](https://code.anzhiyu.com/en/docs/relay/) on Yuyu Code's website.

## Run it

Point a domain at your server and open ports 80 and 443. Then, in `services/relay` of a checkout of this repository, build the image and run it:

```sh
docker build -t yuyu-relay .
docker run -d --name yuyu-relay --restart unless-stopped \
  -p 80:80 -p 443:443 \
  -e KETTU_RELAY_DOMAIN=relay.example.com \
  -v yuyu-relay:/data \
  yuyu-relay
```

The relay gets and renews its certificate from Let's Encrypt by itself. The image runs as an unprivileged user and writes only to `/data`. Port 80 is only for Let's Encrypt's challenge and the redirect to https; with `KETTU_RELAY_HTTP_LISTEN=off` the relay answers the challenge on 443 alone.

Then print the relay's link, which holds its address and access key:

```sh
docker exec yuyu-relay yuyu-relay link
```

```
https://relay.example.com#key=krk_...
```

> [!IMPORTANT]
> Anyone who has the link can sign computers in to your relay. Keep it to yourself, and if it ever ends up in a log or a chat you do not control, run `yuyu-relay key reset` and paste the new link into each computer.

The first start prints the full link once; later starts log the address with the key masked (`krk_…3hT9`). Running `yuyu-relay link` before the first start keeps the key out of the logs altogether.

## Other ways to run it

### Behind your own proxy

If Caddy, nginx or a tunnel already serves https on the server, run the relay on a local port and tell it the address people use:

```sh
KETTU_RELAY_URL=https://relay.example.com yuyu-relay
```

It listens on `127.0.0.1:8798` (change it with `KETTU_RELAY_LISTEN`). With Caddy:

```
relay.example.com {
	reverse_proxy 127.0.0.1:8798
}
```

nginx needs WebSocket upgrades passed on:

```nginx
location / {
    proxy_pass http://127.0.0.1:8798;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_read_timeout 1h;
}
```

The relay takes the client's address from `X-Forwarded-For` only when the request comes from a trusted proxy: by default loopback addresses, or the addresses and CIDR ranges in `KETTU_RELAY_TRUSTED_PROXIES`. Behind a proxy the relay also takes connections only from those addresses and refuses the rest, since its own port serves plain http.

In Docker, set `KETTU_RELAY_TRUSTED_PROXIES` to your proxy's network and `KETTU_RELAY_LISTEN=:8798`, and keep that port unpublished, reachable only by the proxy. The relay notes this in its log whenever it listens on an address other than loopback.


### On an IP address alone

Without a domain, the relay makes its own certificate and prints its pin, the SHA-256 of its public key, which goes into the link:

```sh
docker run -d --name yuyu-relay --restart unless-stopped \
  -p 443:443 \
  -e KETTU_RELAY_IP=203.0.113.7 \
  -v yuyu-relay:/data \
  yuyu-relay
```

The link then reads `https://203.0.113.7#key=krk_...&pin=...`, and Yuyu Code trusts the relay by that pin instead of a certificate authority. The desktop app, the daemon and the iPhone app can use such a relay. A browser cannot pin a certificate, so it needs a relay with a domain, and the relay serves no web client on an IP address.


### With systemd

The install script does it all on Linux: it downloads the latest release from Yuyu Code's download service, or from the [releases](https://github.com/yuyu-works/yuyu-code/releases) on GitHub when that fails, checks it against `SHA256SUMS`, creates the `yuyu-relay` user, installs the program and the unit in [`deploy/yuyu-relay.service`](../deploy/yuyu-relay.service), writes the settings to `/etc/yuyu-relay.env`, starts the service and prints the link. Give one of `--domain`, `--ip` and `--url`:

```sh
curl -fsSL https://code.anzhiyu.com/relay/install | sudo sh -s -- --domain relay.example.com
```

Run it again to update the program; the settings and the access key stay. `--version X.Y.Z` installs a given version, and `--no-service` (or running it on macOS) installs the program only.

To do it by hand, download the archive for your system from the [releases](https://github.com/yuyu-works/yuyu-code/releases), check it against `SHA256SUMS` and unpack it, or [build the program](#build-from-source); then follow the steps in the unit's header. Each archive holds the program, its license and `THIRD_PARTY_NOTICES.txt`.

Run the relay's commands as its user, so they read the same files:

```sh
sudo -u yuyu-relay sh -c 'set -a; . /etc/yuyu-relay.env; yuyu-relay link'
```


### On one computer, to try it

With none of `KETTU_RELAY_DOMAIN`, `KETTU_RELAY_URL` and `KETTU_RELAY_IP` set, the relay serves plain http on `127.0.0.1:8798` only, for trying it out with Yuyu Code on the same computer. In `services/relay`:

```sh
go run ./cmd/yuyu-relay
```

Plain http is never served on any other address, since the access key crosses the network.


## Connect Yuyu Code

- **On each computer**: in Yuyu Code, open **Settings › Remote access › Relay**, turn on **Use your own relay**, paste the link and choose **Use this relay**. Yuyu Code checks the relay and the key before it switches.
- **On a server running Yuyu Code's daemon**: `yuyu relay use '<link>'`, or set `KETTU_RELAY_LINK` to the link, which is checked and used at every start. `yuyu relay status` shows the relay in use.
- **Discovering computers without a Yuyu Code account**: `yuyu-relay` advertises the `hosts` feature by default and serves `GET /v1/hosts` authenticated by the relay's access key, with **no device-count limit**. Keep **Let devices on your account find this computer** on for each host (it is on by default); other computers using the same relay link, the relay's own web client (by entering the access key), and the iPhone and Android apps (via **Add a computer › Find on your own relay**) can list online hosts and pair in one click with 6-digit code confirmation.
- **Your devices**: you can also add devices with a pairing link or QR code as usual; pairing codes carry your relay address, never its access key. Devices online when you switch move over at once, and they need no Yuyu Code account.

A computer can use Yuyu Code's hosted relay and your own relay side by side, or your own relay alone.

## Self-hosted account / token mode (optional)

If you run your own compatible account service alongside `KETTU_ACCOUNT_URL` and `KETTU_RELAY_URL`, configure `yuyu-relay` in account token mode instead of access-key mode by setting `KETTU_RELAY_TOKEN_KEYS` (or `KETTU_RELAY_TOKEN_KEYS_FILE`) for offline Ed25519 `kr1.` relay-token verification and/or `KETTU_RELAY_VERIFY_URL` for online token verification. In account token mode, hosts and devices are strictly isolated per account and `GET /v1/hosts` lists only the caller's own hosts. See [PROTOCOL.md](../PROTOCOL.md) for the full wire and account API contract.

## Commands

| Command | What it does |
| --- | --- |
| `yuyu-relay` | Runs the relay. The first start prints its link; later ones log it with the key masked. |
| `yuyu-relay link` | Prints the full link, making the access key if there is none yet. |
| `yuyu-relay key reset` | Makes a new access key. A running relay cuts off the computers signed in with the old key within a few seconds; paste the new link into each. |
| `yuyu-relay web update` | Checks for a newer web client right away and switches to it without restarting a running relay or dropping connections (or updates the copy on disk when the relay is stopped). |
| `yuyu-relay version` | Prints the version. |

In Docker, run them in the container: `docker exec yuyu-relay yuyu-relay link`.

## Run a node

A node is a relay that the Yuyu Code service lists for people to use. After your application is
approved, your nodes page gives you one command, good for 24 hours and one use:

```sh
curl -fsSL https://code.anzhiyu.com/relay/node | sudo sh -s -- yn1_...
```

It needs Linux on x86_64 or aarch64 with systemd (Ubuntu 20.04, Debian 11, RHEL, Rocky, Alma or
OpenCloudOS 8 and later), a public IPv4 address, and one TCP port, a random one from 20000 to 32000
unless you add `--port`. The script checks a signature before it unpacks or runs anything, installs
no packages and changes no firewall: when the port is closed it prints what to allow and waits.

From then on the node updates itself. The service tells it when, and it takes only releases with our
signature. It lets the people on it move to another relay first, and when a new version does not work
on your server, it goes back to the one before by itself. If you do not want that, add
`--no-auto-update` to the command, or set `KETTU_RELAY_AUTO_UPDATE=off` in `/etc/yuyu-node.env` and run
`systemctl restart yuyu-node`. The service cannot turn it on again.

| Command | What it does |
| --- | --- |
| `... \| sudo sh -s -- upgrade` | Switches to the latest version, and back if that does not start. A node set up before nodes updated themselves does so after this. |
| `... \| sudo sh -s -- uninstall` | Stops the node and deletes its program, settings, identity and user. |
| `systemctl status yuyu-node`, `journalctl -u yuyu-node` | Shows how it does. The log names no client and no code. |

The program is in `/opt/yuyu-node`, its data in `/var/lib/yuyu-node`, with the versions it updated to,
and its settings in `/etc/yuyu-node.env`: `KETTU_RELAY_NODE` (the account service's origin),
`KETTU_RELAY_LISTEN`, `KETTU_RELAY_DATA`, `KETTU_RELAY_AUTO_UPDATE`, and optionally
`KETTU_RELAY_STUN_LISTEN`, `KETTU_RELAY_RD_UDP` and the connection limits below. A node takes no
other setting. Without limits of yours it holds 1000 connections, or what the service sets for it.

## Settings

All settings are environment variables. Set at most one of the first three, which decide how the relay gets its certificate.

| Variable | Default | Meaning |
| --- | --- | --- |
| `KETTU_RELAY_DOMAIN` | | Serve https for this domain with a Let's Encrypt certificate. |
| `KETTU_RELAY_URL` | | Serve plain http behind your proxy; this is the https address people use. |
| `KETTU_RELAY_IP` | | Serve https at this IP address with a self-signed certificate. |
| `KETTU_RELAY_LISTEN` | `:443`, or `127.0.0.1:8798` behind a proxy or on one computer | The address to listen on. With a domain or an IP, a port other than 443 becomes part of the relay's address. |
| `KETTU_RELAY_RD_UDP` | `off` | Sponsor nodes can set `on` to forward desktop video over UDP. Requires `KETTU_RELAY_STUN_LISTEN` and STUN approval. |
| `KETTU_RELAY_HTTP_LISTEN` | `:80` | With a domain: Let's Encrypt's http challenge and the redirect to https. `off` for none. |
| `KETTU_RELAY_DATA` | `/data` in Docker, else the user's config directory | Where the key, certificates and web client are kept. |
| `KETTU_RELAY_ACCESS_KEY` | | The access key, instead of the key file. It is never printed in full, and `yuyu-relay key reset` cannot change it. |
| `KETTU_RELAY_ACME_EMAIL` | | An address Let's Encrypt may write to about the certificate. |
| `KETTU_RELAY_TRUSTED_PROXIES` | loopback behind a proxy, else none | Addresses and CIDR ranges whose `X-Forwarded-For` is believed. |
| `KETTU_RELAY_WEB` | `on` | `off` stops serving the web client. |
| `KETTU_RELAY_DISCOVERY` | `on` | `off` disables `GET /v1/hosts` host discovery and removes `hosts` from `GET /v1`. |
| `KETTU_RELAY_WEBHOOKS` | `auto` (`on` for Domain/Proxy/Loopback, `off` for IP) | `on` or `off` toggles Bot webhook ingress (`/v1/host` and `/hooks/<entryId>`) and the `webhooks` feature. |
| `KETTU_RELAY_WEBHOOKS_PER_MINUTE` | `60` | Per-IP per-minute rate limit for `/hooks/<entryId>`. |
| `KETTU_RELAY_WEBHOOK_ENTRY_PER_MINUTE` | `120` | Per-entry per-minute rate limit for `/hooks/<entryId>`. |
| `KETTU_RELAY_WEBHOOK_GRACE` | `30` | Seconds to hold an inbound webhook call while a recently disconnected host reconnects. |
| `KETTU_RELAY_SYNC` | `on` | `off` disables the zero-knowledge E2EE sync ciphertext store (`/v1/sync/*`) and removes `sync` from `GET /v1`. |
| `KETTU_RELAY_SYNC_QUOTA` | `2GB` | Per-namespace sync ciphertext quota (e.g. `512MB`, `10GB`, or `unlimited`). |
| `KETTU_RELAY_SYNC_MAX_ITEMS` | `20000` | Maximum active sync items per namespace. |
| `KETTU_RELAY_SYNC_SOCKET` | | Absolute path of a Unix socket that serves the sync store to an account service on this computer, whatever `KETTU_RELAY_SYNC` says, and takes it off the public port. Needs `KETTU_RELAY_DATA` and token keys (see [PROTOCOL.md](../PROTOCOL.md)). |
| `KETTU_RELAY_SYNC_MIN_FREE` | `50GB` | With `KETTU_RELAY_SYNC_SOCKET`, the free disk space below which nothing new is stored. |
| `KETTU_RELAY_TOKEN_KEYS` | | JSON object `{"<kid>":"<base64url Ed25519 public key>"}` enabling account token mode with offline `kr1.` verification (cannot be combined with `KETTU_RELAY_ACCESS_KEY`). |
| `KETTU_RELAY_TOKEN_KEYS_FILE` | | Path to a JSON file with the same format as `KETTU_RELAY_TOKEN_KEYS`. |
| `KETTU_RELAY_VERIFY_URL` | | HTTPS (or loopback HTTP) endpoint used to verify non-`kr1.` account tokens in account token mode (see [PROTOCOL.md](../PROTOCOL.md)). |
| `KETTU_RELAY_VERIFY_SECRET` | | Optional shared secret sent in `X-Relay-Verify-Secret` to `KETTU_RELAY_VERIFY_URL`. |
| `KETTU_RELAY_REGIONS` | `off` | `on` adds `regions` to `GET /v1`. The relay does not serve `GET /v1/regions` itself: have your proxy send that path to the service that signs the list. |
| `KETTU_RELAY_CORS_ORIGINS` | | Comma-separated list of extra HTTPS (or loopback HTTP) browser origins allowed to call `GET /v1/hosts` cross-origin. |
| `KETTU_RELAY_CONNECTIONS_PER_MINUTE` | `120` | New connections a minute from one address. |
| `KETTU_RELAY_DEVICES_PER_MINUTE` | `60` | New device connections a minute to one computer from one address. |
| `KETTU_RELAY_MAX_CONNECTIONS` | `4096` | Connections the relay holds at once; past it new ones are refused with 503. |
| `KETTU_RELAY_MAX_CONNECTIONS_PER_ADDRESS` | `64` | Connections one address holds at once; past it new ones are refused with 429. |
| `KETTU_RELAY_MAX_PENDING_DEVICES` | `32` | Devices waiting to connect to one computer; past it the one that waited longest is let go. |
| `KETTU_RELAY_JOIN_TIMEOUT` | `10` | Seconds a connected device has before the computer answers it, else both sides are closed. |

Each computer may have 32 devices connected at once, a message may be up to 64 KiB, and a computer or device has 10 seconds to sign in or connect, as the protocol sets. Devices bring no key, so these limits are what keep strangers who know a computer's id from filling its slots or the relay: the slots of a computer's real devices are not taken by connections that never pair.


## What the relay sees

- **What it sees**: the address a connection comes from, a computer's relay id (derived from the computer's public key), and the size and timing of the encrypted messages it passes.
- **What it does not**: what is in them. The channel is encrypted between the computer and the device, and the computer decides which devices it talks to.
- **What it keeps**: nothing about connections on disk, and no ids or addresses in its log. On disk it keeps only its access key, its certificates (with the Let's Encrypt account) and a copy of the web client, in a data directory it keeps at mode 0700. It refuses to start when the key file or a private key can be read by other users, or when the data directory belongs to another user.

## The web client

So that a browser can reach your computers through your relay, the relay serves Yuyu Code's web client at its own address. When it starts, and every day after, it downloads the web client built for relays from the latest [Yuyu Code release](https://github.com/yuyu-works/yuyu-code/releases) on GitHub, or from Yuyu Code's download service when GitHub cannot be reached, checks it against the release's SHA-256 checksums and unpacks it into its data directory. Run `yuyu-relay web update` (or `docker exec yuyu-relay yuyu-relay web update`) to check and switch right away without restarting the relay. When a download fails it keeps serving the copy it has; before it ever got one, it serves none and says so in its log.

A computer's **Add device** then gives browsers a link to `https://<your relay>/pair#...`. The page talks only to its own origin, the relay, and pairs and runs sessions like the hosted web client.

Whoever runs a relay can change the pages it serves, so a browser that opens the web client through a relay trusts the relay's operator; on your own relay, that is you. The desktop and iPhone apps do not depend on it.

## Versions

yuyu-relay is released with Yuyu Code and takes its version: each release of the app carries the relay's archives and their `SHA256SUMS`. It serves relay protocol 1, described in [PROTOCOL.md](../PROTOCOL.md), which only grows. [CHANGELOG.md](../CHANGELOG.md) lists the versions of Kettu's relay it is based on.

## Build from source

In `services/relay`:

```sh
go build -o yuyu-relay ./cmd/yuyu-relay
go test -race ./...
```

The relay uses Go's standard library, `golang.org/x/crypto` for Let's Encrypt and `github.com/coder/websocket`. Their licenses are in [`THIRD_PARTY_NOTICES.txt`](../THIRD_PARTY_NOTICES.txt), made by `scripts/notices.sh`. The package `github.com/KettuAI/relay/relay` is the relay itself, with who may sign in left to an `Admission`, so other programs can build on it.
