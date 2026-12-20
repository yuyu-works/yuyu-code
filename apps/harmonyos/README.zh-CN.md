<div align="center">

<img src="../../src/renderer/src/assets/yuyu-icon.svg" alt="" width="96">

<h1>鱼鱼 Code 鸿蒙版</h1>

<p>
  鱼鱼 Code 的原生 ArkTS 与 ArkUI 鸿蒙端：在鸿蒙手机或平板上跟进、指挥你自己电脑上的编码 Agent，全程端到端加密。
</p>

<p>
  <a href="https://code.anzhiyu.com/">官网</a> &nbsp;·&nbsp;
  <a href="../../README.zh-CN.md">桌面端</a> &nbsp;·&nbsp;
  <a href="./README.md">English</a>
</p>

</div>

> [!NOTE]
> **鸿蒙社区预览版**支持 HarmonyOS NEXT 6.1.0（API 23）及以上。不在华为应用市场提供，需开启开发者模式并自行签名安装。也可以直接使用网页版。
> 本版不支持远程桌面、华为推送和 App Linking。配对时请在应用内扫码或粘贴链接。

## 在设备上安装

1. 打开手机或平板的「设置」，点设备名称或「关于本机」，连续点 7 次「软件版本」后确认，按提示重启。在「系统 → 开发者选项」中打开 USB 调试，连接电脑并允许调试。运行 `hdc list targets` 确认设备已连接。参见[华为开发者选项说明](https://developer.huawei.com/consumer/cn/doc/harmonyos-Guides/ide-developer-mode/)。
2. 以下两种方式任选其一。请用自己的华为账号和本地签名材料，项目不代签。
   - **从源码运行**。用 DevEco Studio 和 API 23 或更高版本的 SDK 打开 `apps/harmonyos`，选中设备。进入 **File → Project Structure → Project → Signing Configs**，勾选 **Automatically generate signature**，按提示自行登录并确认，运行 `entry`。参见[自动签名](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-signing-auto/)。
   - **安装下载的 HAP**。有预览包后，从[同一版发布页](https://github.com/yuyu-works/yuyu-code/releases)下载 `Yuyu-Code-<版本号>-harmonyos-unsigned.hap` 和 `SHA256SUMS`，先校验。未签名包不能直接安装。按华为[命令行签名指南](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/ide-command-line-building-app/)使用 `hap-sign-tool.jar sign-app` 本地签名。密钥库和调试证书需配套，调试 Profile 需匹配包名 `com.anzhiyu.yuyucode.harmonyos` 并包含本机 UDID。输入未签名包，另存为 `entry-signed.hap`。只连一台设备时运行 `hdc install entry-signed.hap`，多台设备请按 [hdc 指南](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/hdc/)指定目标。
3. 调试证书过期可能导致应用无法启动。证书不能续期，请重新生成调试证书和配套 Profile，重新签名安装。使用自动签名时重做上述工程签名步骤。覆盖安装前请确认设备和签名身份匹配，若需卸载请先备份数据。参见[华为证书常见问题](https://developer.huawei.com/consumer/cn/doc/app/agc-help-cert-faq-0000002329508280/)。

可用[预览版脚本](./docs/development.md#preview-packages)校验下载文件、指定设备安装签名后的副本。请把签名材料只保存在自己电脑上。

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
