# Development Guide

## Prerequisites

1. **For `@yuyu/kit` protocol & model tests (no IDE required)**
   - Node.js 24 (provides WebCrypto X25519, Ed25519, AES-256-GCM, SHA-256, HMAC-SHA256, and `node:test`).
2. **For building & running the HarmonyOS HAP**
   - [DevEco Studio 6.1.0+](https://developer.huawei.com/consumer/en/deveco-studio/) or HarmonyOS Command Line Tools (`ohpm`, `hvigorw`, `hdc`).
   - HarmonyOS NEXT SDK **API 23** (`6.1.0(23)`) or newer.
   - A HarmonyOS 6.1.0+ emulator (arm64 / x86_64) or a HarmonyOS 6.1.0+ device with Developer Mode enabled.

## Running `@yuyu/kit` Tests

`@yuyu/kit` is written in a strict ArkTS-compatible TypeScript subset with zero Node-only or browser-only globals in its core modules. It is verified directly against the shared Kettu protocol test vectors (`noise-vectors.json`, `relay-vectors.json`, `push-vectors.json`, and `pair-code-vectors.json`).

```sh
npm test --prefix yuyu_kit
```

## Building in DevEco Studio

1. Open `/path/to/harmonyos` in **DevEco Studio 6.1.0+**.
2. Let DevEco Studio sync `oh-package.json5` workspaces (`@yuyu/kit` and `entry`).
3. Configure automatic signing under **File › Project Structure › Project › Signing Configs** for local debugging (never commit `.p12`, `.p7b`, `.cer`, or passwords).
4. Select the `entry` run configuration and launch on the HarmonyOS emulator or a physical device.

Or from the command line once `ohpm` and `hvigorw` are on your `PATH`:

```sh
ohpm install --all
hvigorw assembleHap --mode module -p module=entry@default -p product=default
```

### Native peer transport

The first HAP build downloads the source archives pinned in
[PeerSources.cmake](../entry/src/main/cpp/cmake/PeerSources.cmake) from GitHub and verifies
their SHA-256 digests. CMake builds libdatachannel 0.25.0 with Mbed TLS 3.6.8, libjuice,
usrsctp and plog for each ABI (arm64-v8a and x86_64). Only the data channel is enabled.
The native module links the libraries statically. [Licenses and source links](../entry/src/main/resources/rawfile/licenses/Peer-LICENSES.txt)
ship in the HAP.

Both ABIs share the downloaded archives under `entry/.cxx/peer-archives`. Set
`YUYU_RTC_CACHE` to an absolute directory before running hvigorw or the preview script
to reuse the downloads across clean builds or exported source trees. Once populated,
the cache also works offline for the native dependencies.

## Session Verification

`npm test --prefix yuyu_kit` includes live session snapshots/patches, structured permissions, history cursors, optimistic echoes, Markdown, tool groups, composer decisions and reconnect tests over real Noise handshakes using in-memory transports.

For emulator validation, install the built debug HAP and inspect the current layout before interacting when the emulator is shared. Pair a computer and open a session in light and dark modes, expand the plan and tool groups, change the text size, scroll away from the end and return, and send during a reconnection.

With the paired computer, send an idle prompt and a running follow-up, answer permissions/questions, change an available model/mode option, stop a turn, and edit/remove/send a queued item. Load older history while new patches arrive. Interrupt the network during a request, restore it, and verify ordered delivery and the absence of duplicated prompts. Repeat with background/foreground and Wi-Fi/cellular changes. Automated in-memory tests and HAP compilation are complemented by this device and production-host check.

Draft text and messages held during reconnection are stored locally per session. A restored draft with an uncertain-delivery message requires checking the conversation before sending again. Long-press the send control to send the current draft immediately or queue it while a turn runs. On a connected computer advertising the byte-stream capability, the composer's **+** menu accepts photos, camera captures and files. Pick up to 20 attachments per message. Each appears in the draft while it uploads. When every attachment is ready, send or queue the message with or without text. The same menu is available for the first message of a new session. Restored attachment drafts are checked against their owning computer before sending. Local conversation history caching is follow-up work.

## Signing in and chatting

When the computer offers a next-message suggestion, the empty session input shows it in gray. Swipe left inside the input to copy it into the draft, then edit or send it.

Choose **Sign in** on the Welcome screen or in **You**. Complete the Yuyu Code sign-in in the system browser and return to the app. The client signs in as `yuyu-harmonyos` and returns to `com.anzhiyu.yuyucode.harmonyos:/signin/callback`, with a new PKCE verifier for each attempt and a matching state on callback. The app encrypts the refresh token and pending verifier with a key held in HarmonyOS Asset Store.

Pair a computer to access its sessions. Open a session to read its thread, send a message or queue a follow-up during a running turn. To start a session, choose the compose button, select a connected computer and an installed agent, and optionally enter a directory on that computer.

## Pairing with Yuyu Code on Your Computer

1. Launch [Yuyu Code](../../../README.md) on macOS, Windows, or Linux (or headless `yuyu daemon`).
2. Open **Settings › Remote access › Add device**.
3. In Yuyu Code for HarmonyOS, tap **Add computer** and scan the QR code or paste the `https://code.anzhiyu.com/pair#...` link.
4. Compare the 6-digit codes on both screens, tap **Codes match** on the phone, and approve the device on your computer. The app reloads saved computers and attempts to reconnect on launch. For a certificate-pinned relay, the client verifies the leaf public key before sending the WebSocket upgrade or a latency probe.

## Offline demo

In a debug build, launch EntryAbility with the boolean parameter `kettu_demo` set to true to
use sample hosts and sessions. Release builds ignore this parameter.

## Preview packages

Run from the repository root on a computer with Node.js 24. The build step also requires
the HarmonyOS command line tools. Supply a release version and a file of public release notes.

```sh
node apps/harmonyos/tools/preview.mjs build "$version" "$notes_file"
```

The script extracts the committed app at HEAD into a fresh directory, writes the release
version there, runs `ohpm install --all` and `hvigorw assembleHap` in release mode and stages
the unsigned HAP and `SHA256SUMS` in `out/harmonyos/<version>/`. The adjacent
`harmonyos/latest.json` is for the download service. The script does not publish anything.
For each new build, increment the version. Minor and patch must each be below 100.

For a downloaded package, verify the original before following the [local signing instructions](../README.md#install-on-a-device).
The checksum applies only to the unsigned file. Sign locally and keep the signed copy separate.

```sh
node apps/harmonyos/tools/preview.mjs verify "$unsigned_hap" SHA256SUMS
# After signing locally, choose a target from the list.
hdc list targets
node apps/harmonyos/tools/preview.mjs install "$target" entry-signed.hap
```

The install step uses `hdc -t` with the target you specify. The script does not sign, read
your signing material, log into an account or uninstall an existing application.

## Verification and distribution

The [HarmonyOS checks](../../../.github/workflows/harmonyos.yml) run the offline tests, check
localized text and generated avatars, and scan for upstream service references. The main CI
also type-checks the kit and compares the mobile and desktop relay verification keys.
Workflows under this app directory are upstream references only.

Building a HAP and checking ArkUI require the HarmonyOS toolchain. The community preview
does not ship through AppGallery. Use a local debug signature for device testing and keep
signing files out of the repository.
