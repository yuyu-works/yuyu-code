<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/hero-zh-dark.webp">
    <img src="./assets/readme/hero-zh-light.webp" alt="鱼鱼 Code：一个工作台，管好每台电脑上的 Agent。iPad、iPhone、Mac 和 iPhone Duo 显示同一个会话，Apple Watch 上是这个会话的审批通知。" width="100%">
  </picture>
  <h1>鱼鱼 Code</h1>
  <p>鱼鱼 Code 是一款编程 Agent 桌面工作台。你可以在一个窗口里并排运行多个会话，逐行审阅改动，出门后用手机审批。</p>
  <p><a href="https://code.anzhiyu.com/download/">下载</a> · <a href="https://code.anzhiyu.com/">官网</a> · <a href="https://code.anzhiyu.com/#community">QQ 群</a> · <a href="./LICENSE">AGPL-3.0</a> · <a href="./README.en.md">English</a></p>
</div>

_同一个会话，在每块屏幕上都能接着处理。iPhone 和 iPad 版在 [TestFlight](https://testflight.apple.com/join/pRDaYPyp) 公开测试，还没有上架 App Store。鸿蒙版为社区预览。Apple Watch 显示 iPhone 转来的通知，没有单独的手表 App。_

<a href="https://code.anzhiyu.com/">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/cover-dark.webp">
  <img src="./assets/readme/cover-light.webp" alt="观看鱼鱼 Code 45 秒演示，了解如何在桌面并排运行多个 Agent、用手机审批改动。" width="100%">
</picture>
</a>

_画面使用模拟项目和会话数据。_

## 安装

Mac 上装了 [Homebrew](https://brew.sh/zh-cn/) 的话，运行这条命令就能安装，以后应用会自己更新。

```sh
brew install --cask yuyu-works/tap/yuyu-code
```

macOS、Windows、Linux 和 Android 的安装包都在[下载页](https://code.anzhiyu.com/download/)，iPhone 和 iPad 从那一页的 TestFlight 链接安装。

[鸿蒙版（社区预览）](./apps/harmonyos/README.md) 需要 HarmonyOS NEXT 6.1.0（API 23）及以上，不在华为应用市场提供。请自行签名后用开发者模式安装。远程桌面已随预览版接入，真机仍在验证；不支持华为推送和 App Linking。

## 工作台里能做什么

### 在一个窗口里并排运行多个 Agent

把不同 Agent 的会话并排打开，侧栏会标出哪些在等你确认。窗口空间足够时，最多能同时显示 9 个会话。要在不同分支上工作，可以给每个会话单独创建 Git 工作树。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/workbench-dark.webp">
  <img src="./assets/readme/workbench-light.webp" alt="分屏工作台并排显示三个会话，侧栏用橙点标出等待审批的会话。" width="100%">
</picture>

### 先看差异，再决定是否批准

展开带有代码差异的编辑请求，逐行查看哪些内容会新增、哪些会删除，再决定允许或拒绝。可选操作取决于 Agent 和权限设置。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/approval-dark.webp">
  <img src="./assets/readme/approval-light.webp" alt="改动审批面板逐行显示代码差异，下方可选「拒绝」或「允许一次」。" width="100%">
</picture>

### 在手机或浏览器上继续会话

把手机或浏览器与电脑配对，就能在同一个会话里查看进度、回复消息、批准或拒绝请求。远程访问时，电脑需要保持在线，代码仍在那台电脑上运行。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/remote-dark.webp">
  <img src="./assets/readme/remote-light.webp" alt="远程访问同一个会话，左侧手机显示待审批的改动，右侧浏览器显示审批后的进度。" width="100%">
</picture>

## 工作流、扩展与 Bot

### 把工作流分给多台电脑

为每个自动步骤指定 Agent 和电脑，让一台电脑复查改动，另一台已配对的电脑跑测试。每台电脑使用独立的项目目录，请先确认跑测试的电脑上已有待测版本。启用人工审阅后，工作流会在指定步骤停下来，等你批准或退回。

把分工表发给助理，就能一次为多个工作流的步骤固定智能体、模型和推理强度，也能恢复自动选择。需要确认时，一张卡会列出每一步的原值和新值。保存后可以整批撤销。分工保存在你的工作流库里，正在运行的任务中尚未开始的步骤也会用上新选择。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/workflow-dark.webp">
  <img src="./assets/readme/workflow-light.webp" alt="跨电脑工作流在审阅点暂停，流程图标出当前步骤，右侧可以退回或批准。" width="100%">
</picture>

### 从市场安装和管理扩展

你可以从官方目录安装技能、插件、MCP 服务器和工作流，再到「已安装」里管理它们。当前版本不开放上传或发布。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/market-dark.webp">
  <img src="./assets/readme/market-light.webp" alt="在市场管理已安装的技能，两个本地技能的开关一开一关。" width="100%">
</picture>

### 为常驻 Bot 设置职责和项目权限

为常驻 Bot 选择 Agent，在 `ROLE.md` 里写明职责。你可以指定它能访问哪些项目，并分别设置权限。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/bot-dark.webp">
  <img src="./assets/readme/bot-light.webp" alt="常驻 Bot 的设置页显示角色说明，以及对一个项目的只读授权。" width="100%">
</picture>

## 支持的 Agent

鱼鱼 Code 可以接入 40 多种编程 Agent，包括 **Claude Code、Codex、OpenCode、Gemini CLI、Pi 和 Cline**。在新会话里选择要用的 Agent，按它的要求完成安装或登录。

想用豆包，可以直接选择 **Doubao CLI**（字节跳动官方豆包命令行 `@bytedance/doubao-cli`）或 **TRAE CLI**（字节跳动官方编程命令行，国内版可用豆包账号和豆包大模型），也可以在「设置 › 模型服务商」里添加 **火山方舟** 或 **方舟 Coding Plan**，供任意兼容的智能体使用。

你还可以把当前会话交给另一个 Agent。等这一轮结束，发送下一条消息时切换 Agent，就能沿用之前的对话上下文。

## 从源码运行

准备好 **Node.js 22.13 或更高版本**和 **pnpm 10**。克隆仓库后，在仓库根目录运行以下命令。

```sh
pnpm install
pnpm dev
```

首次启动向导里不会显示 `Fake agent`。请先完成初始化。如果看到「先跳过」，也可以选它。然后在开发版里打开项目，新建会话，选择 `Fake agent` 并发送 `/basic-turn`，就能体验一次离线会话。

要在本机构建并预览桌面客户端，请按系统运行以下命令。渲染器类型检查可能超出 Node.js 默认的堆内存上限，因此构建时将上限设为 8 GiB。

**macOS 和 Linux**

```sh
NODE_OPTIONS=--max-old-space-size=8192 pnpm build
pnpm preview
```

**Windows（PowerShell）**

```powershell
$env:NODE_OPTIONS="--max-old-space-size=8192"
pnpm build
pnpm preview
```

## 社区与反馈

- **提问和交流**　从[官网社区](https://code.anzhiyu.com/#community)加入 QQ 群。
- **报告问题**　使用客户端里的「报告问题…」，或点[官网](https://code.anzhiyu.com/)页脚的「反馈问题」。提交前请检查描述和附件，移除敏感内容。
- **提交错误或功能建议**　使用 [GitHub 议题表单](https://github.com/yuyu-works/yuyu-code/issues/new/choose)。目前不接受外部 PR，欢迎提交议题；协作者的 PR 目标分支是 `dev`，详见[贡献指南](./CONTRIBUTING.md)。
- **安全问题**　请向[安全政策](./SECURITY.md)中列出的邮箱私下报告，附上版本、现象和复现步骤。请勿公开发到议题、PR 或讨论区。

## 贡献者

<!-- contributors:start -->

感谢每一位帮助打磨鱼鱼 Code 的人——无论是合并的提交、被采纳的问题反馈，还是想法和建议，都在共同塑造这款产品。

<p>
  <a href="https://github.com/anzhiyu-c" title="@anzhiyu-c"><img src="https://avatars.githubusercontent.com/u/73864136?v=4&amp;s=96" width="48" height="48" alt="@anzhiyu-c"></a>
  <a href="https://github.com/shi-gu" title="@shi-gu"><img src="https://avatars.githubusercontent.com/u/208223621?v=4&amp;s=96" width="48" height="48" alt="@shi-gu"></a>
  <a href="https://github.com/MoForgt" title="@MoForgt"><img src="https://avatars.githubusercontent.com/u/115863677?v=4&amp;s=96" width="48" height="48" alt="@MoForgt"></a>
  <a href="https://github.com/472190362" title="@472190362"><img src="https://avatars.githubusercontent.com/u/142491978?v=4&amp;s=96" width="48" height="48" alt="@472190362"></a>
  <a href="https://github.com/stulinjj-crypto" title="@stulinjj-crypto"><img src="https://avatars.githubusercontent.com/u/270819212?v=4&amp;s=96" width="48" height="48" alt="@stulinjj-crypto"></a>
  <a href="https://github.com/Kilic-Moretti" title="@Kilic-Moretti"><img src="https://avatars.githubusercontent.com/u/211611563?v=4&amp;s=96" width="48" height="48" alt="@Kilic-Moretti"></a>
  <a href="https://github.com/niansi-z" title="@niansi-z"><img src="https://avatars.githubusercontent.com/u/44578302?v=4&amp;s=96" width="48" height="48" alt="@niansi-z"></a>
  <a href="https://github.com/Yuan-lai-ru-ci" title="@Yuan-lai-ru-ci"><img src="https://avatars.githubusercontent.com/u/204353127?v=4&amp;s=96" width="48" height="48" alt="@Yuan-lai-ru-ci"></a>
</p>

<!-- contributors:end -->
