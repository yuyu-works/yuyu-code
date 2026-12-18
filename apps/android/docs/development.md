# Development

How to build, test, benchmark, and sign Kettu for Android. What the app does is in the [README](../README.md). Commands run from the repository's root.

## Modules

- `:yuyu-kit`: Pure Kotlin JVM core library implementing Noise_IK / IKpsk1 encryption (`BouncyCastle`), direct TCP (2-byte length header) + WebSocket relay + self-hosted pinned relay (`OkHttp`), multi-region RTT discovery, pairing codes (`v1`–`v3`), same-account discovery, end-to-end push decryption, incremental `ThreadState` patches, full RPC clients (`HostClient`, `TerminalClient`, `MobileDeviceClient`), offline `DeviceCache`, and 18-language syntax highlighting. Verified against all shared protocol test vectors.
- `:app`: Native Jetpack Compose + Material 3 UI (`com.anzhiyu.yuyucode.android`, `minSdk = 26`, `targetSdk = 36`) covering Welcome onboarding, Home session tree & Needs You inline approvals, streaming Session view with desktop-style Model Picker & request cards, Bots tab & workbench, Workflow Tasks (Timeline + interactive Flowchart canvas), Files / Changes / VT100 Terminal / Remote Devices / Board / Sub-sessions / Model Requests panels, sandboxed Artifacts gallery & viewer (`page-runtime.js`), in-session GenUI renderer, Routines, Usage & Plan Limits charts/heatmap, Computers / Live Load / CameraX+ZXing QR pairing, Marketplace, You & Settings (6 app icons, instant EN/ZH switching, 7 text sizes, biometric lock), Share target, Notifications + Live Updates, and Jetpack Glance widgets.
- `:macrobenchmark`: Macrobenchmarks of startup and of a long session, and the generator of the app's Baseline Profile and Startup Profile ([docs/performance.md](./performance.md)).

## Building & Testing

With JDK 17 (`JAVA_HOME`) and the Android SDK (`ANDROID_HOME`):

```sh
./gradlew :yuyu-kit:test :app:testDebugUnitTest :app:assembleDebug :app:lintDebug
```

Launch with the built-in offline demo host (Debug builds only):

```sh
adb shell am start -n com.anzhiyu.yuyucode.android/.launcher.DefaultIcon --ez kettu_demo true
```

## Regenerating Shared Assets

With sibling checkouts of [`KettuAI/Kettu`](https://github.com/KettuAI/Kettu) and [`KettuAI/ios`](https://github.com/KettuAI/ios) next to this repository:

```sh
node tools/icons/generate.mjs
node tools/agent-marks/generate.mjs
node tools/l10n/generate.mjs
node tools/page-runtime/generate.mjs
```

## Release & Signing

Raise `versionCode` and `versionName` in `app/build.gradle.kts` and merge. Pushing a `v<versionName>` tag runs the Release workflow (`.github/workflows/release.yml`), building and signing `YuyuCode.apk` and `YuyuCode.aab` via `tools/sign.sh`.

Official releases are signed with the release signing certificate (SHA-256 fingerprint):

```text
F6:AF:20:01:C6:4F:83:95:55:59:45:7A:1D:85:D9:FD:D0:F0:6F:78:11:37:A8:61:C6:BB:5D:73:9A:E1:8C:3C
```
