<div align="center">

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/lockup-horizontal-dark.svg">
    <img src="./assets/lockup-horizontal.svg" alt="Kettu" width="280">
  </picture>
  <br>
  for Android
</h1>

<p>
  <a href="https://github.com/KettuAI/android/releases/latest"><img src="https://img.shields.io/github/v/release/KettuAI/android?include_prereleases&label=release&style=flat-square&labelColor=3f3f46&color=fa5615" alt="Latest release"></a>
  <a href="https://github.com/KettuAI/android/releases"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fdownload.kettu.sh%2Fbadges%2Fandroid-downloads.json&label=downloads&style=flat-square&labelColor=3f3f46&color=15803d" alt="Downloads"></a>
  <a href="#install"><img src="https://img.shields.io/badge/platform-Android%208.0%2B-2563eb?style=flat-square&labelColor=3f3f46" alt="Android 8.0+"></a>
  <a href="./docs/development.md"><img src="https://img.shields.io/badge/built%20with-Kotlin%20%7C%20Compose-0f766e?style=flat-square&labelColor=3f3f46" alt="Built with Kotlin and Jetpack Compose"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-71717a?style=flat-square&labelColor=3f3f46" alt="AGPL-3.0 License"></a>
</p>

<h3>Beauty is productivity.</h3>

<p>
  Native Kotlin &amp; Jetpack Compose companion for <b>Kettu</b> — reach <b>Claude Code</b>, <b>Codex</b>,<br>
  <b>OpenCode</b>, <b>Pi</b>, and 44 more coding agents on your own computers, end-to-end encrypted.
</p>

<p>
  <a href="#install"><b>Download APK</b></a> ·
  <a href="https://github.com/KettuAI/Kettu">Desktop App</a> ·
  <a href="https://github.com/KettuAI/ios">iOS App</a> ·
  <a href="https://github.com/KettuAI/harmonyos">HarmonyOS App</a> ·
  <a href="https://www.kettu.sh">Website</a> ·
  <a href="https://www.kettu.sh/docs/">Docs</a> ·
  <a href="https://github.com/KettuAI/relay">Self-Hosted Relay</a> ·
  <a href="https://kettu.sh/discord">Discord</a> ·
  <a href="https://t.me/KettuAI">Telegram</a> ·
  <a href="https://www.kettu.sh/community/">Community</a> ·
  <a href="./README.zh-CN.md">简体中文</a>
</p>

</div>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/mobile-dark.webp">
    <img src="./assets/mobile-light.webp" width="100%" alt="Kettu running natively on iOS and Android: multi-computer session inbox, inline code diff approval, and structured agent questions on mobile">
  </picture>
</p>

<a id="install"></a>

## Download & Install

Kettu for Android is free and open source, with built-in in-app updates. Everything on your local network or VPN works **without an account**.

| Channel             | Target & Requirements                                         | Download                                                                                                                                    |
| :------------------ | :------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------ |
| **Direct APK**      | Android 8.0 (API 26)+ · Signed `Kettu.apk` with auto-updates  | [**Download `Kettu.apk`**](https://download.kettu.sh/android/latest/download/Kettu.apk) · [GitHub Releases](https://github.com/KettuAI/android/releases/latest) |

Requires [Kettu on your computer](https://github.com/KettuAI/Kettu/releases/latest) (macOS, Windows, Linux desktop app, or headless daemon on a server). Open **Settings › Remote access › Add device** on your computer and scan the QR code to pair.

## Highlights

### Every Computer, One Inbox — Built for Quick Decisions

- **Needs-you first**: Sessions across all your computers and dev servers land in one list, with permission approvals, structured agent questions, and active runs surfaced at the top.
- **Live streaming & inline approvals**: Watch replies, tool steps, syntax-highlighted code diffs (18 languages), and native Compose GenUI cards stream in real time. Approve or deny commands, answer multi-step questions, or approve plans with one tap.
- **Desktop-grade composer**: Pick models, reasoning effort, and permission modes, track remaining context, attach photos and files, queue follow-ups, steer a running turn, or fork from any reply.

### Bots, Workflows & Full Session Workbench

- **Bots workbench**: Dedicated **Bots** tab to coordinate autonomous bots, inspect dispatched work sessions, and configure external channels such as Telegram, Feishu / Lark, and GitHub.
- **Visual workflows**: Follow multi-stage agent pipelines on a timeline or interactive flowchart canvas and step in at human review gates.
- **Panels beside the thread**: Browse project files, inspect Git diffs, open an interactive VT100 terminal, view live remote device screens, and check sub-sessions or background tasks without leaving the thread.
- **Artifacts, Routines & Usage**: Preview sandboxed interactive artifacts, manage scheduled **Routines**, and track token usage, daily costs, heatmaps, and subscription rate-limit rings on the **Usage** tab.

### Native Android Craft

- **Jetpack Compose & Material 3**: Smooth predictive back navigation, Baseline Profiles for fast cold starts, 6 selectable app icons, 7 text sizes, light and dark themes, biometric lock, and instant English / Simplified Chinese switching.
- **System integration**: Rich notifications with inline actions and Live Updates, Jetpack Glance Home Screen widgets for sessions and plan limits, and Android Share Sheet target to send text, links, images, and files straight into a session draft.

## Privacy & End-to-End Encryption

- **Local-first, zero telemetry**: Your code, sessions, files, and agent credentials stay on your own computers.
- **End-to-end encrypted transport**: Pure-Kotlin `:yuyu-kit` implements Noise_IK / IKpsk1 authenticated encryption over direct TCP (LAN / VPN / Tailscale) and relay WebSockets — relays only forward ciphertext they cannot decrypt.
- **Optional account & self-hosted relay**: Pair directly over your own network without a Kettu account, sign in to reach your machines anywhere via Kettu's multi-region relays, or point to your own self-hosted [`KettuAI/relay`](https://github.com/KettuAI/relay) with certificate pinning.

## Development

Requires **JDK 17** (`JAVA_HOME`) and the **Android SDK** (`ANDROID_HOME`). See [docs/development.md](./docs/development.md) for module architecture, offline demo mode, shared asset generators, and release signing verification, and [docs/performance.md](./docs/performance.md) for macrobenchmarks and Baseline Profiles.

```sh
# Run unit tests, debug APK build, and lint
./gradlew :yuyu-kit:test :app:testDebugUnitTest :app:assembleDebug :app:lintDebug
```

## Open-Source Ecosystem

| Repository                                                      | Description                                                                                    |
| :-------------------------------------------------------------- | :--------------------------------------------------------------------------------------------- |
| [**KettuAI/Kettu**](https://github.com/KettuAI/Kettu)           | Desktop workbench (macOS, Windows, Linux), headless daemon, and web client                     |
| [**KettuAI/ios**](https://github.com/KettuAI/ios)               | Native SwiftUI app for iPhone and iPad (iOS 18+)                                               |
| [**KettuAI/android**](https://github.com/KettuAI/android)       | Native Kotlin & Jetpack Compose app for Android (Android 8.0+) — _this repository_             |
| [**KettuAI/harmonyos**](https://github.com/KettuAI/harmonyos)   | Community-driven native ArkTS & ArkUI app for HarmonyOS NEXT (API 12+)                         |
| [**KettuAI/relay**](https://github.com/KettuAI/relay)           | Lightweight Go self-hosted relay server (`kettu-relay`) for end-to-end encrypted remote access |
| [**KettuAI/plugins**](https://github.com/KettuAI/plugins)       | Official sandboxed plugins published to the Kettu Marketplace (`@kettu-labs`)                  |
| [**KettuAI/workflows**](https://github.com/KettuAI/workflows)   | Official multi-agent workflow definitions for the Kettu Marketplace                            |
| [**KettuAI/themes**](https://github.com/KettuAI/themes)         | Community and official color themes catalog                                                    |

## Community & Contributing

- **Issues & feedback**: Open an [issue](https://github.com/KettuAI/android/issues/new) in any language, or use **Settings › Report a Problem…** inside the app.
- **Community**: Join [Discord (`kettu.sh/discord`)](https://kettu.sh/discord), the [Telegram group (`@KettuAI`)](https://t.me/KettuAI), or get the latest WeChat group QR code at [kettu.sh/community](https://www.kettu.sh/community/).
- **Security**: Report vulnerabilities privately as described in [SECURITY.md](./SECURITY.md).

## License

[AGPL-3.0](./LICENSE) (with the app store distribution and Android platform SDK exception in [LICENSE-EXCEPTION](./LICENSE-EXCEPTION)).
