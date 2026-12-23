<div align="center">

<img src="../../src/renderer/src/assets/yuyu-icon.svg" alt="" width="96">

<h1>Yuyu Code for Android</h1>

<p>
  The native Kotlin and Jetpack Compose companion to Yuyu Code: follow and steer the coding agents
  on your own computers from your phone, end-to-end encrypted.
</p>

<p>
  <a href="https://code.anzhiyu.com/en/">Website</a> &nbsp;·&nbsp;
  <a href="../../README.en.md">Desktop app</a> &nbsp;·&nbsp;
  <a href="./README.md">简体中文</a>
</p>

</div>

> [!NOTE]
> The APK of Yuyu Code for Android is on the
> [download page](https://code.anzhiyu.com/en/download/). It needs Android 8.0 or later.
> Its application ID is `com.anzhiyu.yuyucode.android`.

## Based on Kettu for Android

This app is a modified version of [Kettu for Android](https://github.com/KettuAI/android) by
Amigoer. It pairs with Yuyu Code on your computer, the desktop app or the daemon.

## Development

It needs JDK 17 (`JAVA_HOME`) and the Android SDK (`ANDROID_HOME`), and runs on Android 8.0 (API
26) or later. [docs/development.md](./docs/development.md) covers the modules, the offline demo
mode and the asset generators. Read [AGENTS.md](./AGENTS.md) before changing the app.

```sh
# Unit tests, a debug APK and lint
./gradlew :yuyu-kit:test :app:testDebugUnitTest :app:assembleDebug :app:lintDebug
```

## Feedback and security

Open an issue in [yuyu-works/yuyu-code](https://github.com/yuyu-works/yuyu-code/issues/new/choose).
Report a vulnerability privately, as [SECURITY.md](./SECURITY.md) says.

## License

[AGPL-3.0](./LICENSE), with the additional permission for app stores and Android's platform SDKs
in [LICENSE-EXCEPTION](./LICENSE-EXCEPTION). The license covers the code. It grants no rights to
the names Yuyu Code and Kettu, or to their logos.
