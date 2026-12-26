<div align="center">

<img src="../../src/renderer/src/assets/yuyu-icon.svg" alt="" width="96">

<h1>Yuyu Code Relay</h1>

<p>
  Your own end-to-end encrypted relay for Yuyu Code: one Go program, or a Docker image, that joins
  your phone, browser and computers from any network and passes only ciphertext it cannot read.
</p>

<p>
  <a href="https://code.anzhiyu.com/en/docs/relay/">Setup guide</a> &nbsp;·&nbsp;
  <a href="./docs/deploy.md">Deployment guide</a> &nbsp;·&nbsp;
  <a href="./PROTOCOL.md">Protocol</a> &nbsp;·&nbsp;
  <a href="https://code.anzhiyu.com/en/">Website</a> &nbsp;·&nbsp;
  <a href="./README.md">简体中文</a>
</p>

</div>

## Based on Kettu's relay

`yuyu-relay` is a modified version of [Kettu's relay](https://github.com/KettuAI/relay) by Amigoer,
kept in Yuyu Code's repository. Our changes are its name, and where it gets the web client and
where its install script downloads from: Yuyu Code's releases. It speaks the same relay protocol,
including the original message labels. It still reads `KETTU_RELAY_*` settings.

## What it does

Computers running Yuyu Code sign in to the relay with its access key, and your phone, browser or
other computers find and reach them through it from any network, with no Yuyu Code account and no
limit on devices. It only passes Yuyu Code's end-to-end encrypted channel (Noise_IK / IKpsk1), so it
never sees your sessions, code, files or keys. It also serves Yuyu Code's web client, lists your
computers to those who have the access key (`GET /v1/hosts`), and can sign people in with an
account service of your own instead of the access key (`KETTU_RELAY_TOKEN_KEYS`,
`KETTU_RELAY_VERIFY_URL`; see [PROTOCOL.md](./PROTOCOL.md)).

Sponsor nodes can set `KETTU_RELAY_RD_UDP=on` to [forward desktop video](./PROTOCOL.md#desktop-video-over-udp) on the approved `KETTU_RELAY_STUN_LISTEN` port. This is off by default.

If the account service has provisioned a separate TCP proxy endpoint for the node, set
`KETTU_RELAY_NODE_PROXY_IPS` to the trusted proxy source IPs, separated by commas. This is off by
default. Once enabled, the instance accepts TCP connections only from those addresses. Each
connection must start with PROXY v1 or v2 (TCP4 or TCP6, without TLVs) before TLS so the node
can apply limits per client IP. Trust only proxies that guarantee the source address, restrict
inbound traffic at the firewall and route the account service's callback through the proxy too.
This setting leaves the registered node address unchanged. Keep a separate instance for direct
connections. The proxied instance supports neither STUN nor remote desktop.

## Quick start

On a Linux server with systemd, point a domain at it, open ports 80 and 443, and run:

```sh
curl -fsSL https://code.anzhiyu.com/relay/install | sudo sh -s -- --domain relay.example.com
```

It downloads the latest release, checks it against `SHA256SUMS`, sets up the `yuyu-relay` service
and prints the relay's link. Paste that link into Yuyu Code under **Settings › Remote access ›
Relay › Use your own relay** on each computer, and into **Find on your own relay** on your phone. The
[setup guide](https://code.anzhiyu.com/en/docs/relay/) on Yuyu Code's website walks through it.

With Docker, build the image in `services/relay` of a checkout of this repository and run it:

```sh
docker build -t yuyu-relay .
docker run -d --name yuyu-relay --restart unless-stopped \
  -p 80:80 -p 443:443 \
  -e KETTU_RELAY_DOMAIN=relay.example.com \
  -v yuyu-relay:/data \
  yuyu-relay
docker exec yuyu-relay yuyu-relay link
```

The [deployment guide](./docs/deploy.md) covers the install script's options, building the program
from source, running behind your own proxy or on an IP address alone, and every setting.

## Security

Report a vulnerability privately, as [SECURITY.md](./SECURITY.md) says.

## License

[AGPL-3.0](./LICENSE). The license covers the code. It grants no rights to the names Yuyu Code and
Kettu, or to their logos.
