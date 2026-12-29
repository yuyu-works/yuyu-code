<div align="center">

<img src="../../src/renderer/src/assets/yuyu-icon.svg" alt="" width="96">

<h1>鱼鱼 Code 自建中继</h1>

<p>
  部署在你自己服务器上的端到端加密中继：一个 Go 程序（或 Docker 镜像），让手机、浏览器和电脑
  在任何网络下互相连上，中继只转发它解不开的密文。
</p>

<p>
  <a href="https://code.anzhiyu.com/docs/relay/">上手指南</a> &nbsp;·&nbsp;
  <a href="./docs/deploy.zh-CN.md">部署指南</a> &nbsp;·&nbsp;
  <a href="./PROTOCOL.md">通信协议</a> &nbsp;·&nbsp;
  <a href="https://code.anzhiyu.com/">官网</a> &nbsp;·&nbsp;
  <a href="./README.en.md">English</a>
</p>

</div>

## 基于 Kettu 的中继

`yuyu-relay` 改自 Amigoer 的 [Kettu 中继](https://github.com/KettuAI/relay)，放在鱼鱼 Code 的仓库里。我们改了它的名字，以及它获取网页版、安装脚本下载程序的地方：都换成鱼鱼 Code 的发布。它沿用原有的中继协议、消息标签和 `KETTU_RELAY_*` 设置。

## 它做什么

运行鱼鱼 Code 的电脑用访问密钥登录中继后，你的手机、浏览器或其他电脑就能在任何网络下经它找到并连上这些电脑，不需要鱼鱼 Code 账号，也不限设备数。它只转发鱼鱼 Code 端到端加密的通道（Noise_IK / IKpsk1），看不到你的会话、代码、文件和密钥。它还提供鱼鱼 Code 的网页版，向持有访问密钥的设备列出你的电脑（`GET /v1/hosts`），也可以改用你自己的账号服务代替访问密钥来登录（`KETTU_RELAY_TOKEN_KEYS`、`KETTU_RELAY_VERIFY_URL`，见 [PROTOCOL.md](./PROTOCOL.md)）。

赞助节点可设置 `KETTU_RELAY_RD_UDP=on`，在获批的 `KETTU_RELAY_STUN_LISTEN` 端口上[转发远程桌面画面](./PROTOCOL.md#desktop-video-over-udp)，默认关闭。

如果账号服务已为节点配置独立的四层转发入口，可将 `KETTU_RELAY_NODE_PROXY_IPS` 设为可信代理的回源 IP，用逗号分隔，默认关闭。启用后，该实例仅接受这些地址的 TCP 连接。代理须在 TLS 前发送 PROXY v1 或 v2（TCP4 或 TCP6，不含 TLV），以便节点按真实客户端 IP 限流。请只信任由你控制或能保证来源的代理，限制防火墙入站，并让账号服务的回连验证也经过代理。此设置不会修改节点的注册地址。直连请保留独立实例。转发实例不支持 STUN 或远程桌面。

## 快速开始

在有 systemd 的 Linux 服务器上，把域名解析过来，放开 80 和 443 端口，然后运行：

```sh
curl -fsSL https://code.anzhiyu.com/relay/install | sudo sh -s -- --domain relay.example.com
```

它会下载最新的发布、用 `SHA256SUMS` 校验、装好 `yuyu-relay` 服务，再打印中继的链接。把链接粘贴到每台电脑上鱼鱼 Code 的 **设置 › 远程访问 › 中继 › 使用自建中继**，以及手机上的 **通过自建中继发现**。鱼鱼 Code 官网的[上手指南](https://code.anzhiyu.com/docs/relay/)一步步讲了这些。

用 Docker 的话，在本仓库检出的 `services/relay` 目录里构建镜像并运行：

```sh
docker build -t yuyu-relay .
docker run -d --name yuyu-relay --restart unless-stopped \
  -p 80:80 -p 443:443 \
  -e KETTU_RELAY_DOMAIN=relay.example.com \
  -v yuyu-relay:/data \
  yuyu-relay
docker exec yuyu-relay yuyu-relay link
```

安装脚本的选项、从源码构建程序、放在你自己的反向代理后面、只用 IP 地址部署和全部设置，见[部署指南](./docs/deploy.zh-CN.md)。

## 安全

请按 [SECURITY.md](./SECURITY.md) 私下报告安全漏洞。

## 许可证

采用 [AGPL-3.0](./LICENSE) 许可。许可只管代码，不授予「鱼鱼 Code」「Kettu」这两个名字及其 logo 的任何权利。
