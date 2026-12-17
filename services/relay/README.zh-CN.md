<div align="center">

<img src="../../src/renderer/src/assets/yuyu-icon.svg" alt="" width="96">

<h1>鱼鱼 Code 自建中继</h1>

<p>
  部署在你自己服务器上的端到端加密中继：一个 Go 程序（或 Docker 镜像），让手机、浏览器和电脑
  在任何网络下互相连上，中继只转发它解不开的密文。
</p>

<p>
  <a href="./docs/deploy.zh-CN.md">部署指南</a> &nbsp;·&nbsp;
  <a href="./PROTOCOL.md">通信协议</a> &nbsp;·&nbsp;
  <a href="https://code.anzhiyu.com/">官网</a> &nbsp;·&nbsp;
  <a href="./README.md">English</a>
</p>

</div>

> [!NOTE]
> 鱼鱼 Code 还没有发布版本，中继也就还没有下载。请照下面的步骤从源码构建。

## 基于 Kettu 的中继

`yuyu-relay` 改自 Amigoer 的 [Kettu 中继](https://github.com/KettuAI/relay)，放在鱼鱼 Code 的仓库里。我们改了它的名字，以及它获取网页版、安装脚本下载程序的地方：都换成鱼鱼 Code 的发布。它沿用原有的中继协议、消息标签和 `KETTU_RELAY_*` 设置。

## 它做什么

运行鱼鱼 Code 的电脑用访问密钥登录中继后，你的手机、浏览器或其他电脑就能在任何网络下经它找到并连上这些电脑，不需要鱼鱼 Code 账号，也不限设备数。它只转发鱼鱼 Code 端到端加密的通道（Noise_IK / IKpsk1），看不到你的会话、代码、文件和密钥。它还提供鱼鱼 Code 的网页版，向持有访问密钥的设备列出你的电脑（`GET /v1/hosts`），也可以改用你自己的账号服务代替访问密钥来登录（`KETTU_RELAY_TOKEN_KEYS`、`KETTU_RELAY_VERIFY_URL`，见 [PROTOCOL.md](./PROTOCOL.md)）。

## 快速开始

把域名解析到你的服务器，放开 80 和 443 端口。然后在本仓库检出的 `services/relay` 目录里构建镜像并运行：

```sh
docker build -t yuyu-relay .
docker run -d --name yuyu-relay --restart unless-stopped \
  -p 80:80 -p 443:443 \
  -e KETTU_RELAY_DOMAIN=relay.example.com \
  -v yuyu-relay:/data \
  yuyu-relay
docker exec yuyu-relay yuyu-relay link
```

把打印出的链接粘贴到鱼鱼 Code 的 **设置 › 远程访问 › 中继 › 自己的中继**。不用 Docker 时，用 `go build -o yuyu-relay ./cmd/yuyu-relay` 构建程序，再把它装成系统服务。这些步骤，以及放在你自己的反向代理后面、只用 IP 地址部署和全部设置，见[部署指南](./docs/deploy.zh-CN.md)。

## 安全

请按 [SECURITY.md](./SECURITY.md) 私下报告安全漏洞。

## 许可证

采用 [AGPL-3.0](./LICENSE) 许可。许可只管代码，不授予「鱼鱼 Code」「Kettu」这两个名字及其 logo 的任何权利。
