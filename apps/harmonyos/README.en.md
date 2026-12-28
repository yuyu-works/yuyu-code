<div align="center">

<img src="../../src/renderer/src/assets/yuyu-icon.svg" alt="" width="96">

<h1>Yuyu Code for HarmonyOS</h1>

<p>
  The native ArkTS and ArkUI companion to Yuyu Code: follow and steer the coding agents on your own
  computers from your HarmonyOS phone or tablet, end-to-end encrypted.
</p>

<p>
  <a href="https://code.anzhiyu.com/en/">Website</a> &nbsp;·&nbsp;
  <a href="../../README.en.md">Desktop app</a> &nbsp;·&nbsp;
  <a href="./README.md">简体中文</a>
</p>

</div>

> [!NOTE]
> Yuyu Code for HarmonyOS is a **community preview** for HarmonyOS NEXT 6.1.0 (API 23) or later.
> It is distributed outside AppGallery. Use developer mode and sign for your own device.
> Remote Desktop is included as a preview, though hardware decoding, input and clipboard are not yet verified on physical devices.
> Huawei Push Kit and App Linking are unavailable; for pairing, scan or paste the link inside the app.
> You can also use the web client without installing a HAP.

## Install on a device

Enable [developer mode](https://developer.huawei.com/consumer/cn/doc/harmonyos-Guides/ide-developer-mode/) and USB debugging on your phone or tablet. Connect it by USB and authorize your computer. On a Mac, choose one of these methods.

- **Community tool**. When an unsigned HAP is available, check its SHA-256 against the [download page](https://code.anzhiyu.com/en/download/) before signing. In Terminal, type `shasum -a 256` followed by a space, drag in the HAP and press Return. Stop if the hashes differ. Review the risks of third-party tools. If you trust the open-source [HapSign](https://github.com/guantw/HapSign), drag in the HAP, choose **Sign and install** and authorize your Huawei account yourself. Never share your password or verification codes.
- **From source**. Open `apps/harmonyos` in DevEco Studio 26.0 or later with HarmonyOS SDK API 26 or later. Select your device, enable [automatic signing](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-signing-auto/) with your own Huawei account and run `entry`.
- **Command line**. Use the [local signing and installation guide](./docs/development.md#sideload-an-unsigned-hap).

Keep the original bundle name `com.anzhiyu.yuyucode.harmonyos`. The debug profile must include your device's UDID. Back up your data and update in place with the same signing identity. Keep the existing app installed.

[Huawei's debug certificates](https://developer.huawei.com/consumer/cn/doc/app/agc-help-cert-faq-0000002329508280/) last **14 days** without identity verification or **one year** with it. Check the profile's own expiry date too. An invalid certificate also invalidates its profiles. When the certificate expires, get a new certificate and profile, sign again and reinstall.

We used the SDK in DevEco Studio 26.0.1.450 to sign the HAP automatically, verified its signature with `hap-sign-tool.jar` 1.0.0 and installed it with `hdc` 3.2.0f on a HarmonyOS 7.0.0.130 emulator (API 26). HapSign 0.3.0 installed the already signed HAP over the existing app on the same emulator and preserved the language setting. We tested the command-line signing prompts only with a mock signer and did not test manual signing, physical devices or account authorization through a third-party tool.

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
