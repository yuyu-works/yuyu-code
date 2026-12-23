<div align="center">

<img src="../../src/renderer/src/assets/yuyu-icon.svg" alt="" width="96">

<h1>Yuyu Code for iPhone and iPad</h1>

<p>
  The native SwiftUI companion to Yuyu Code: follow and steer the coding agents on your own
  computers from your phone, end-to-end encrypted.
</p>

<p>
  <a href="https://code.anzhiyu.com/en/">Website</a> &nbsp;·&nbsp;
  <a href="../../README.en.md">Desktop app</a> &nbsp;·&nbsp;
  <a href="./README.md">简体中文</a>
</p>

</div>

> [!NOTE]
> Yuyu Code for iPhone and iPad is in public beta on
> [TestFlight](https://testflight.apple.com/join/pRDaYPyp). It needs iOS 18 or later and is not on
> the App Store yet. To build it from source, see [Development](#development).

## Based on Kettu for iOS

This app is a modified version of [Kettu for iOS](https://github.com/KettuAI/ios) by Amigoer. Our
changes so far are its name, icons and text, its bundle IDs (`com.anzhiyu.yuyucode.ios`), and the
services it uses: sign-in, the relay and notifications go to Yuyu Code's instead of Kettu's. It
pairs with Yuyu Code on your computer, the desktop app or the daemon.

## Development

It needs Xcode 26 or later and runs on iOS 18 or later. [docs/development.md](./docs/development.md)
covers the setup, pairing in the simulator and the asset generators. Read [AGENTS.md](./AGENTS.md)
before changing the app.

```sh
# The YuyuKit package's protocol, crypto, relay, push and highlighting tests
swift test --package-path Packages/YuyuKit

# Format the Swift sources
swift format -i -r YuyuCode YuyuWidgets YuyuShare YuyuNotifications Packages/YuyuKit
```

## Feedback and security

Open an issue in [yuyu-works/yuyu-code](https://github.com/yuyu-works/yuyu-code/issues/new/choose),
or use **Settings › Report a Problem…** in the app. Report a vulnerability privately, as
[SECURITY.md](./SECURITY.md) says.

## License

[AGPL-3.0](./LICENSE), with the additional permission for the Apple App Store and Apple's platform
SDKs in [LICENSE-EXCEPTION](./LICENSE-EXCEPTION). The license covers the code. It grants no rights
to the names Yuyu Code and Kettu, or to their logos.
