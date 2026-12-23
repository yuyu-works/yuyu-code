<div align="center">

<img src="../../src/renderer/src/assets/yuyu-icon.svg" alt="" width="96">

<h1>鱼鱼 Code iPhone 和 iPad 版</h1>

<p>
  鱼鱼 Code 的原生 SwiftUI 手机端：在手机上跟进、指挥你自己电脑上的编码 Agent，全程端到端加密。
</p>

<p>
  <a href="https://code.anzhiyu.com/">官网</a> &nbsp;·&nbsp;
  <a href="../../README.md">桌面端</a> &nbsp;·&nbsp;
  <a href="./README.en.md">English</a>
</p>

</div>

> [!NOTE]
> 鱼鱼 Code iPhone 和 iPad 版在 [TestFlight](https://testflight.apple.com/join/pRDaYPyp) 公开测试，需要 iOS 18 或更高，还没有上架 App Store。从源码构建见下面的[开发](#开发)一节。

## 基于 Kettu iOS 版

这个 App 是在 Amigoer 的 [Kettu iOS 版](https://github.com/KettuAI/ios) 基础上修改的版本。目前改了名字、图标和文字，bundle ID（`com.anzhiyu.yuyucode.ios`），以及用到的服务：登录、中继和通知都改用鱼鱼 Code 自己的，不再连 Kettu 的。它和你电脑上的鱼鱼 Code（桌面端或守护进程）配对。

## 开发

需要 Xcode 26 或更新版本，App 支持 iOS 18 及以上。环境准备、在模拟器里配对和素材生成见 [docs/development.md](./docs/development.md)；改代码前先读 [AGENTS.md](./AGENTS.md)。

```sh
# YuyuKit 包的协议、加密、中继、推送和代码高亮测试
swift test --package-path Packages/YuyuKit

# 格式化 Swift 源码
swift format -i -r YuyuCode YuyuWidgets YuyuShare YuyuNotifications Packages/YuyuKit
```

## 反馈与安全

在 [yuyu-works/yuyu-code](https://github.com/yuyu-works/yuyu-code/issues/new/choose) 提 issue，或者在 App 里用 **设置 › 报告问题…**。安全漏洞请按 [SECURITY.md](./SECURITY.md) 私下报告。

## 许可

采用 [AGPL-3.0](./LICENSE) 许可，另有 Apple App Store 分发与 Apple 平台 SDK 的附加许可，见 [LICENSE-EXCEPTION](./LICENSE-EXCEPTION)。许可只管代码，不授予「鱼鱼 Code」「Kettu」这两个名字及其 logo 的任何权利。
