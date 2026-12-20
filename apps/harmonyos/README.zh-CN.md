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
> 鱼鱼 Code 鸿蒙版目前为**社区预览版**，尚未上架华为应用市场，可使用 DevEco Studio 从源码构建体验。暂不支持远程桌面和华为推送。包名为 `com.anzhiyu.yuyucode.harmonyos`。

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
