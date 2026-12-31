<div align="center">

<img src="../../src/renderer/src/assets/yuyu-icon.svg" alt="" width="96">

<h1>鱼鱼 Code 鸿蒙版</h1>

<p>
  鱼鱼 Code 的原生 ArkTS 与 ArkUI 鸿蒙端：在鸿蒙手机或平板上跟进、指挥你自己电脑上的编码 Agent，全程端到端加密。
</p>

<p>
  <a href="https://code.anzhiyu.com/">官网</a> &nbsp;·&nbsp;
  <a href="../../README.md">桌面端</a> &nbsp;·&nbsp;
  <a href="./README.en.md">English</a>
</p>

</div>

> [!NOTE]
> **鸿蒙社区预览版**支持 HarmonyOS NEXT 6.1.0（API 23）及以上。不在华为应用市场提供，需开启开发者模式并自行签名安装。也可以直接使用网页版。
> 远程桌面已随预览版接入，但硬件解码、输入和剪贴板尚未在真机上验证。本版不支持华为推送和 App Linking，配对时请在应用内扫码或粘贴链接。

<a id="install-on-a-device"></a>

## 在设备上安装

在手机或平板上开启[开发者模式](https://developer.huawei.com/consumer/cn/doc/harmonyos-Guides/ide-developer-mode/)和 USB 调试，用数据线连接电脑并允许调试。以 Mac 为例，以下三种方式任选一种。

- **用社区工具安装**。下载未签名 HAP 后，在终端输入 `shasum -a 256` 和一个空格，拖入 HAP，按回车。结果与[下载页](https://code.anzhiyu.com/download/)上的 SHA-256 一致再继续。请自行评估第三方工具的风险。如果你信任开源的 [HapSign](https://github.com/guantw/HapSign)，把 HAP 拖进去，选「签名并安装」，本人完成华为账号授权。别把密码或验证码交给别人。
- **从源码运行**。用 DevEco Studio 26.0 或更高版本打开 `apps/harmonyos`，选择 HarmonyOS SDK API 26 或更高版本，选中设备，用自己的华为账号开启[自动签名](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-signing-auto/)，运行 `entry`。
- **用命令行**。按[本地签名安装指南](./docs/development.md#sideload-an-unsigned-hap)操作。

保留原包名 `com.anzhiyu.yuyucode.harmonyos`，调试 Profile 要包含这台真机的 UDID。升级先备份数据，沿用原签名身份覆盖安装，不要先卸载。

[华为调试证书](https://developer.huawei.com/consumer/cn/doc/app/agc-help-cert-faq-0000002329508280/)的有效期取决于账号是否实名。未实名 **14 天**，已实名 **1 年**。Profile 以实际有效期为准，关联证书失效时也会失效。证书到期后需重新申请证书和 Profile，再签名安装。

我们用 DevEco Studio 26.0.1.450 的 SDK 自动签名，用 `hap-sign-tool.jar` 1.0.0 验签，再用 `hdc` 3.2.0f 安装到 HarmonyOS 7.0.0.130 模拟器（API 26）。用 HapSign 0.3.0 将已签名的 HAP 覆盖安装到同一模拟器后，语言设置保留。命令行签名交互只用模拟程序测试过，尚未验证实际手动签名、真机安装或通过第三方工具授权账号。

## 基于 Kettu 鸿蒙版

这个 App 是在 Amigoer 的 [Kettu 鸿蒙版](https://github.com/KettuAI/harmonyos) 基础上修改的版本。它和你电脑上的鱼鱼 Code（桌面端或守护进程）配对。

## 开发

支持 HarmonyOS NEXT API 23（HarmonyOS 6.1.0）及以上，使用 DevEco Studio、`ohpm` 与 `hvigorw` 构建。纯 TypeScript 协议与模型单元测试可直接在 Node.js 24 上运行。环境配置、命令与离线演示模式见 [docs/development.md](./docs/development.md)；改代码前先读 [AGENTS.md](./AGENTS.md)。

```sh
# 纯 TypeScript 协议与模型单元测试（无需 DevEco Studio）
npm test --prefix yuyu_kit

# 完整鸿蒙应用构建（需要 DevEco Studio / ohpm / hvigorw）
ohpm install --all
hvigorw assembleHap --mode module -p product=default -p buildMode=debug --no-daemon
```

## 反馈与安全

在 [yuyu-works/yuyu-code](https://github.com/yuyu-works/yuyu-code/issues/new/choose) 提 issue。安全漏洞请按 [SECURITY.md](./SECURITY.md) 私下报告。

## 许可

采用 [AGPL-3.0](./LICENSE) 许可，另有华为应用市场分发与 HarmonyOS 平台 SDK 的附加许可，见 [LICENSE-EXCEPTION](./LICENSE-EXCEPTION)。许可只管代码，不授予「鱼鱼 Code」「Kettu」这两个名字及其 logo 的任何权利。
