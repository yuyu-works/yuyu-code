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
> Yuyu Code for HarmonyOS is a **community preview** for HarmonyOS NEXT 6.1.0 (API 23) or later.
> It is distributed outside AppGallery. Use developer mode and sign for your own device.
> Remote Desktop, Huawei Push Kit and App Linking are unavailable. For pairing, scan or paste the link inside the app.
> You can also use the web client without installing a HAP.

## Install on a device

1. On the phone or tablet, open Settings and select the device name or About. Tap **Software version** seven times and confirm. Restart if prompted. Under System, open **Developer options**, enable USB debugging, connect by USB and authorize your computer. Check for the device with `hdc list targets`. See [Huawei's device setup](https://developer.huawei.com/consumer/cn/doc/harmonyos-Guides/ide-developer-mode/).
2. Choose one of these two paths. The project does not sign packages for individual devices.
   - **From source**. Open `apps/harmonyos` in DevEco Studio with SDK API 23 or later. Select your device. In **File → Project Structure → Project → Signing Configs**, select **Automatically generate signature**, sign in with your own Huawei account when prompted and apply. Run `entry`. See [automatic signing](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-signing-auto/).
   - **From an unsigned HAP**. Download `Yuyu-Code-<version>-harmonyos-unsigned.hap` and `SHA256SUMS` from the same [release](https://github.com/yuyu-works/yuyu-code/releases) when available. Verify the file before signing. Follow [Huawei's command-line guide](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/ide-command-line-building-app/) to run `hap-sign-tool.jar sign-app` in local signing mode. Use your own keystore and matching debug certificate and profile for `com.anzhiyu.yuyucode.harmonyos` and your device's UDID. Set the unsigned HAP as input and write a separate `entry-signed.hap`. With one device connected, run `hdc install entry-signed.hap`. With several devices, specify the target as in the [hdc guide](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/hdc/).
3. An expired debug certificate can prevent launch. Generate a new debug certificate and matching profile, sign again and reinstall. For automatic signing, repeat the IDE step. Check the device and signing identity before replacing an installation. Back up data before uninstalling. See [Huawei's certificate FAQ](https://developer.huawei.com/consumer/cn/doc/app/agc-help-cert-faq-0000002329508280/).

The [preview script](./docs/development.md#preview-packages) can verify the download and install your locally signed copy. Keep all signing material on your computer.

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
