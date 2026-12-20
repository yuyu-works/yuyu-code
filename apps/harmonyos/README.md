<div align="center">

<img src="../../src/renderer/src/assets/yuyu-icon.svg" alt="" width="96">

<h1>Yuyu Code for HarmonyOS</h1>

<p>
  The native ArkTS and ArkUI companion to Yuyu Code: follow and steer the coding agents on your own
  computers from your HarmonyOS phone or tablet, end-to-end encrypted.
</p>

<p>
  <a href="https://code.anzhiyu.com/en/">Website</a> &nbsp;·&nbsp;
  <a href="../../README.md">Desktop app</a> &nbsp;·&nbsp;
  <a href="./README.zh-CN.md">简体中文</a>
</p>

</div>

> [!NOTE]
> Yuyu Code for HarmonyOS is a **Community Preview** and has no AppGallery release yet. Build it
> from source with DevEco Studio to try it. Remote Desktop and Huawei Push Kit are unavailable. Its bundle name is `com.anzhiyu.yuyucode.harmonyos`.

## Based on Kettu for HarmonyOS

This app is a modified version of [Kettu for HarmonyOS](https://github.com/KettuAI/harmonyos) by
Amigoer. It pairs with Yuyu Code on your computer, the desktop app or the daemon.

## Development

It targets HarmonyOS NEXT API 23 (HarmonyOS 6.1.0) or later and builds with DevEco Studio, `ohpm`
and `hvigorw`. Pure TypeScript protocol and model tests run directly on Node.js 24. See
[docs/development.md](./docs/development.md) for setup, commands and offline demo mode. Read
[AGENTS.md](./AGENTS.md) before changing the app.

```sh
# Pure TypeScript protocol & model tests (no DevEco Studio needed)
npm test --prefix yuyu_kit

# Full HarmonyOS app build (requires DevEco Studio / ohpm / hvigorw)
ohpm install --all
hvigorw assembleHap --mode module -p product=default -p buildMode=debug --no-daemon
```

## Feedback and security

Open an issue in [yuyu-works/yuyu-code](https://github.com/yuyu-works/yuyu-code/issues/new/choose).
Report a vulnerability privately, as [SECURITY.md](./SECURITY.md) says.

## License

[AGPL-3.0](./LICENSE), with the additional permission for Huawei AppGallery and HarmonyOS platform
SDKs in [LICENSE-EXCEPTION](./LICENSE-EXCEPTION). The license covers the code. It grants no rights
to the names Yuyu Code and Kettu, or to their logos.
