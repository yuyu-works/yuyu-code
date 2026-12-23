<div align="center">

<img src="../../src/renderer/src/assets/yuyu-icon.svg" alt="" width="96">

<h1>鱼鱼 Code Android 版</h1>

<p>
  鱼鱼 Code 的原生 Kotlin 与 Jetpack Compose 手机端：在手机上跟进、指挥你自己电脑上的编码 Agent，全程端到端加密。
</p>

<p>
  <a href="https://code.anzhiyu.com/">官网</a> &nbsp;·&nbsp;
  <a href="../../README.md">桌面端</a> &nbsp;·&nbsp;
  <a href="./README.en.md">English</a>
</p>

</div>

> [!NOTE]
> 鱼鱼 Code Android 版的安装包在[下载页](https://code.anzhiyu.com/download/)，需要 Android 8.0 或更高。应用 ID 为 `com.anzhiyu.yuyucode.android`。

## 基于 Kettu Android 版

这个 App 是在 Amigoer 的 [Kettu Android 版](https://github.com/KettuAI/android) 基础上修改的版本。它和你电脑上的鱼鱼 Code（桌面端或守护进程）配对。

## 开发

需要 JDK 17（`JAVA_HOME`）和 Android SDK（`ANDROID_HOME`），App 支持 Android 8.0（API 26）及以上。模块结构、离线演示模式和素材生成见 [docs/development.md](./docs/development.md)；改代码前先读 [AGENTS.md](./AGENTS.md)。

```sh
# 单元测试、调试版 APK 和 lint
./gradlew :yuyu-kit:test :app:testDebugUnitTest :app:assembleDebug :app:lintDebug
```

## 反馈与安全

在 [yuyu-works/yuyu-code](https://github.com/yuyu-works/yuyu-code/issues/new/choose) 提 issue。安全漏洞请按 [SECURITY.md](./SECURITY.md) 私下报告。

## 许可

采用 [AGPL-3.0](./LICENSE) 许可，另有应用商店分发与 Android 平台 SDK 的附加许可，见 [LICENSE-EXCEPTION](./LICENSE-EXCEPTION)。许可只管代码，不授予「鱼鱼 Code」「Kettu」这两个名字及其 logo 的任何权利。
