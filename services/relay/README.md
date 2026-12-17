<div align="center">

<img src="../../src/renderer/src/assets/yuyu-icon.svg" alt="" width="96">

<h1>Yuyu Code Relay</h1>

<p>
  Your own end-to-end encrypted relay for Yuyu Code: one Go program, or a Docker image, that joins
  your phone, browser and computers from any network and passes only ciphertext it cannot read.
</p>

<p>
  <a href="./docs/deploy.md">Deployment guide</a> &nbsp;·&nbsp;
  <a href="./PROTOCOL.md">Protocol</a> &nbsp;·&nbsp;
  <a href="https://code.anzhiyu.com/en/">Website</a> &nbsp;·&nbsp;
  <a href="./README.zh-CN.md">简体中文</a>
</p>

</div>

> [!NOTE]
> Yuyu Code has no release yet, so the relay has no download either. Build it from source as
> below.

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

## Quick start

Point a domain at your server and open ports 80 and 443. Then, in `services/relay` of a checkout
of this repository, build the image and run it:

```sh
docker build -t yuyu-relay .
docker run -d --name yuyu-relay --restart unless-stopped \
  -p 80:80 -p 443:443 \
  -e KETTU_RELAY_DOMAIN=relay.example.com \
  -v yuyu-relay:/data \
  yuyu-relay
docker exec yuyu-relay yuyu-relay link
```

Paste the link it prints into Yuyu Code under **Settings › Remote access › Relay › Your own
relay**. Without Docker, build the program with `go build -o yuyu-relay ./cmd/yuyu-relay` and run
it as a service. The [deployment guide](./docs/deploy.md) covers that, running behind your own
proxy or on an IP address alone, and every setting.

## Security

Report a vulnerability privately, as [SECURITY.md](./SECURITY.md) says.

## License

[AGPL-3.0](./LICENSE). The license covers the code. It grants no rights to the names Yuyu Code and
Kettu, or to their logos.
