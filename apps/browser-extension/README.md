# 鱼鱼 Code 浏览器连接器（Yuyu Code Browser Connector）

[English](./README.en.md) · **简体中文**

鱼鱼 Code 的 Manifest V3 浏览器扩展，支持 Chrome、Microsoft Edge、Brave、Arc、Vivaldi 与 Chromium，通过本机 Native Messaging（`com.anzhiyu.yuyucode.browser`）将桌面浏览器安全连接到本机运行的鱼鱼 Code 桌面应用。基于 [Kettu](https://github.com/KettuAI/browser-extension) 的浏览器扩展。

## 核心特性

- **零宽泛站点权限（不申请 `<all_urls>`）**：仅声明 `debugger`、`tabs`、`tabGroups`、`nativeMessaging`、`storage`、`alarms` 最小权限集。
- **橙色 `Yuyu Code` 标签组**：智能体新建的标签页自动归入橙色 `Yuyu Code` 标签组，视觉边界一目了然。
- **默认标签隐私隔离**：你的其他私人标签默认对智能体完全不可见，仅在扩展弹窗或鱼鱼 Code 侧边栏点击共享后才可访问。
- **点击即刻接管**：在受控标签页中点击或按键，立即暂停智能体并将控制权交还给你。
- **768 KiB 分片传输**：自动对超长截图与无障碍树快照分片重组，透明突破 Chrome Native Messaging 1 MiB 单条消息上限。

## 本地开发与加载

```bash
pnpm install
pnpm test
pnpm typecheck
pnpm build:dev
```

在 `chrome://extensions`（或 `edge://extensions`）开启**开发者模式**，点击**加载已解压的扩展程序**并选择生成的 `dist/` 目录。开发构建内置固定公钥，解包加载后扩展 ID 恒定为 `nelbkkdgehbchfekkgjeclholjdkanop`，可与鱼鱼 Code 桌面端自动握手连接。这个 ID 和 Kettu 的不同，两个扩展可以同时安装。

## 打包

```bash
pnpm build:release
pnpm build:store
```

`build:release` 输出带开发公钥、可解压加载的 `dist-release/yuyu-code-browser-connector-<version>-chrome.zip` 和 `-edge.zip`；`build:store` 输出剔除开发 `key` 字段的商店安装包 `dist-store/yuyu-code-browser-connector-<version>-store.zip`。

接着运行 `pnpm release:manifest`，用这两个 ZIP 和 [release-notes.md](./release-notes.md) 生成 `dist-release/latest.json` 和 `SHA256SUMS`。桌面端从下载站读 `latest.json` 提示离线安装的扩展更新，每发一版要改一次说明。

## 社区与反馈

- **问题与建议**：在 [yuyu-works/yuyu-code](https://github.com/yuyu-works/yuyu-code/issues/new) 提交 Issue。
- **用户交流群**：加入[官网](https://code.anzhiyu.com/#community)列出的 QQ 群。

## 隐私与协议

所有通信仅限本机 Native Messaging 与用户独享本地 IPC（`0600`），不经过云端中转、不收集任何浏览遥测数据。详见 [PRIVACY.md](./PRIVACY.md)。

许可证：AGPL-3.0-only
