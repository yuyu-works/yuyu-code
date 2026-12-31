# Development Guide

## Prerequisites

1. **For `@yuyu/kit` protocol & model tests (no IDE required)**
   - Node.js 24 (provides WebCrypto X25519, Ed25519, AES-256-GCM, SHA-256, HMAC-SHA256, and `node:test`).
   - On macOS and Linux, the sideload terminal tests use Python 3.9+ (`python3`) and its standard library. They use local stand-ins for the SDK and device.
2. **For building & running the HarmonyOS HAP**
   - [DevEco Studio 26.0+](https://developer.huawei.com/consumer/en/deveco-studio/) or HarmonyOS Command Line Tools (`ohpm`, `hvigorw`, `hdc`).
   - HarmonyOS SDK **API 26** (`26.0.1`) or newer for builds. The app runs on HarmonyOS 6.1.0 (API 23) or later.
   - A HarmonyOS 6.1.0+ emulator (arm64 / x86_64) or a HarmonyOS 6.1.0+ device with Developer Mode enabled.

## Running `@yuyu/kit` Tests

`@yuyu/kit` is written in a strict ArkTS-compatible TypeScript subset with zero Node-only or browser-only globals in its core modules. It is verified directly against the shared Kettu protocol test vectors (`noise-vectors.json`, `relay-vectors.json`, `push-vectors.json`, and `pair-code-vectors.json`).

```sh
npm test --prefix yuyu_kit
```

## Building in DevEco Studio

1. Open `apps/harmonyos` in **DevEco Studio 26.0+**.
2. Let DevEco Studio sync `oh-package.json5` workspaces (`@yuyu/kit` and `entry`).
3. Under **File › Project Structure › Project › Signing Configs**, enable **Automatically generate signature**, sign in with your own Huawei account when prompted and apply. See [Huawei's automatic signing guide](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-signing-auto/). Keep signing files and passwords out of the repository.
4. Select the `entry` run configuration and launch on the HarmonyOS emulator or a physical device.

Or from the command line once `ohpm` and `hvigorw` are on your `PATH`:

```sh
ohpm install --all
hvigorw assembleHap --mode module -p module=entry@default -p product=default
```

### Native peer transport

The first HAP build downloads the source archives pinned in
[PeerSources.cmake](../entry/src/main/cpp/cmake/PeerSources.cmake) from GitHub and verifies
their SHA-256 digests. CMake 3.21 or later builds libdatachannel 0.25.0 with libSRTP 2.8.0,
libjuice, usrsctp and plog for each ABI (arm64-v8a and x86_64). Both libdatachannel and
libSRTP use the same Mbed TLS 3.6.8 build. The peer supports an H.264 media track for
remote desktop video and keeps the data channel available for fallback.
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

Drafts (text, attachments, mentions and the options chosen with them) and messages held during reconnection are stored locally per session, per empty Bot chat and for New session, until they are sent or emptied. `ComposerDrafts` owns them; a text area reports its changes through `typeDraft`, which only counts for the open session. A restored draft with an uncertain-delivery message requires checking the conversation before sending again. Long-press the send control to send the current draft immediately or queue it while a turn runs. On a connected computer advertising the byte-stream capability, the composer's **+** menu accepts photos, camera captures and files. Pick up to 20 attachments per message. Each appears in the draft while it uploads. When every attachment is ready, send or queue the message with or without text. The same menu is available for the first message of a new session. Restored attachment drafts are checked against their owning computer before sending. `DeviceCache` keeps each host's lists and latest threads on the device, which the app draws until the host answers. `ThreadReadAhead` fills it ahead of a tap: while the user waits for nothing, it reads the sessions they are likely to open next, only over `sessions.snapshot`, which starts no agent and marks nothing as seen.

## Terminals

[terminals.md](./terminals.md) has the rule for joining a terminal's replay with the output that follows it.

## Signing in and chatting

When the computer offers a next-message suggestion, the empty session input shows it in gray. Swipe left inside the input to copy it into the draft, then edit or send it.

Choose **Sign in** on the Welcome screen or in **You**. Complete the Yuyu Code sign-in in the system browser and return to the app. The client signs in as `yuyu-harmonyos` and returns to `com.anzhiyu.yuyucode.harmonyos:/signin/callback`, with a new PKCE verifier for each attempt and a matching state on callback. Every sign-in, to a company server too, checks which server answered: `iss` in the callback has to be the address the sign-in began at. Only the app's own account service may leave it out. The app encrypts the refresh token and pending verifier with a key held in HarmonyOS Asset Store.

Pair a computer to access its sessions. Open a session to read its thread, send a message or queue a follow-up during a running turn. To start a session, choose the compose button, select a connected computer and an installed agent, and optionally enter a directory on that computer.

## Pairing with Yuyu Code on Your Computer

1. Launch [Yuyu Code](../../../README.en.md) on macOS, Windows, or Linux (or headless `yuyu daemon`).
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

## Sideload an unsigned HAP

For a graphical installer or a build from source, see [Install on a device](../README.en.md#install-on-a-device).
The following commands are for a Mac with Node.js 24 and `java`, `unzip` and `hdc` on
`PATH`. Run them from the repository root in an interactive terminal.

With DevEco Studio in the default location, set up the SDK tools in the same terminal.

```sh
D=/Applications/DevEco-Studio.app/Contents
TOOLS="$D/sdk/default/openharmony/toolchains"
export PATH="$D/jbr/Contents/Home/bin:$TOOLS:$PATH"
```

### Prepare the device and signing files

1. On your HarmonyOS NEXT 6.1.0 (API 23) or later device, open **Settings** and select the
   device name or **About**. Tap **Software version** seven times and confirm. Restart if
   prompted. Enable USB debugging under **System › Developer options**, connect the device
   over USB and authorize your Mac. See [Huawei's device setup](https://developer.huawei.com/consumer/cn/doc/harmonyos-Guides/ide-developer-mode/).
2. Find the target in [hdc](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/hdc/) and use it to read the physical device's UDID.

   ```sh
   hdc list targets
   target='replace-with-the-target-from-the-list'
   hdc -t "$target" shell bm get --udid
   ```

3. Obtain a [debug certificate](https://developer.huawei.com/consumer/cn/doc/app/agc-help-add-debugcert-0000001914263178/)
   for your own signing key and a matching debug profile for
   `com.anzhiyu.yuyucode.harmonyos`. Include the UDID from the last command in the profile.
   Set `keystore`, `cert` and `profile` to the paths of your local `.p12`, `.cer` and `.p7b`
   files, and `alias` to the key alias. If you only use automatic signing and do not
   know the alias, [run the project in DevEco Studio](#building-in-deveco-studio)
   instead. Keep signing files on your Mac.

### Verify, sign and install

When a preview is available, set `unsigned_hap` to the downloaded
`Yuyu-Code-<version>-harmonyos-unsigned.hap` path. Set `sha256` to the 64 hexadecimal digits
from the [download page](https://code.anzhiyu.com/en/download/) or, for a local build, the
path to the matching `SHA256SUMS` file.
Keep the original filename when using the checksum file. The checksum covers the unsigned HAP.

```sh
node apps/harmonyos/tools/preview.mjs sideload "$target" "$unsigned_hap" "$sha256" \
  --tool "$TOOLS/lib/hap-sign-tool.jar" --keystore "$keystore" --alias "$alias" \
  --cert "$cert" --profile "$profile"
```

The script checks the checksum before signing a temporary local copy with
`SHA256withECDSA`. Enter passwords directly at the signing tool's interactive prompts
(`-pwdInputMode 1`). The script takes no password arguments. It uses
`hdc -t "$target" install -r` to install the signed copy on the selected device.

To check the file separately or install a copy you already signed, use the individual commands.

```sh
node apps/harmonyos/tools/preview.mjs verify "$unsigned_hap" "$sha256"
node apps/harmonyos/tools/preview.mjs install "$target" entry-signed.hap
```

### Updates and expiry

Back up your data before updating. Keep the original bundle name and use the same signing
identity to install over the existing app. If the update fails, check the device UDID,
profile and signing key before considering an uninstall, which can erase local data.

[Huawei's certificate FAQ](https://developer.huawei.com/consumer/cn/doc/app/agc-help-cert-faq-0000002329508280/)
lists debug certificate lifetimes of **14 days** for accounts without identity verification
and **one year** for verified accounts. Check the actual expiry on the profile as well.
A profile becomes invalid when its certificate expires or is revoked. Expiry can prevent
launch. Request a new debug certificate for the same key and a matching profile, then
sign and install again. For automatic signing, repeat the DevEco Studio signing step.
You can use the web client to avoid local signing.

## Verification and distribution

The [HarmonyOS checks](../../../.github/workflows/harmonyos.yml) run the offline tests, check
localized text and generated avatars, and scan for upstream service references. The main CI
also type-checks the kit and compares the mobile and desktop relay verification keys.
Workflows under this app directory are upstream references only.

Building a HAP and checking ArkUI require the HarmonyOS toolchain. The community preview
does not ship through AppGallery. Use a local debug signature for device testing and keep
signing files out of the repository.
