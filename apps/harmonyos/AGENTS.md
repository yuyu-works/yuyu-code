# AGENTS.md

Guidance for coding agents working in this directory. `CLAUDE.md` imports this file, so edit this one and keep a single source of truth.

## Project

Yuyu Code for HarmonyOS is the native ArkTS + ArkUI companion for [Yuyu Code](../../README.en.md), targeting HarmonyOS NEXT API 23 (HarmonyOS 6.1.0) and later.

- **Structure**: Two-module Hvigor project: `yuyu_kit` (`@yuyu/kit` HAR — pure ArkTS/TypeScript protocol, Noise_IK / IKpsk1 crypto, relay/direct transport, signed relay region list, and domain models with Node.js unit tests) and `entry` (ArkUI application module). Keep `com.anzhiyu.yuyucode.harmonyos` as `bundleName`, `@yuyu/kit` as the kit package name, and `compatibleSdkVersion = "6.1.0(23)"`.
- **ArkTS strict rules**: Never use `any`, `unknown`, `obj[key]` dynamic indexing on plain objects, object spread `{ ...x }`, destructuring parameters, or untyped object literals. Always use explicit interfaces/classes and `Map<K, V>`.
- **Build & test**: See [docs/development.md](./docs/development.md) for setup, commands, and offline demo mode.
- **Verification**: Run `npm test --prefix yuyu_kit`, `node ../../tools/yuyu/harmonyos-strings.mjs --check`, `node ../../tools/yuyu/bot-monsters.mjs --check`, and `node ../../tools/yuyu/check-leaks.mjs` on Node.js. When DevEco Studio is available, also run `ohpm install --all` and `hvigorw assembleHap --mode module -p product=default -p buildMode=debug --no-daemon`.
- **Generated & branded files**: Bilingual strings (`../../tools/yuyu/harmonyos-strings.mjs`), the messages a computer sends (`../../tools/yuyu/host-messages.mjs`), Bot avatar names (`../../tools/yuyu/bot-monsters.mjs`), Bot avatar figures and felt (`../../tools/yuyu/bot-figures.mjs`, `../../tools/yuyu/bot-felt.mjs`), notification tones (`../../tools/yuyu/harmonyos-sounds.mjs`), and app icons (`../../tools/yuyu/brand/build.mjs --only=harmonyos`) write files under `apps/harmonyos/`. Re-run the generators rather than hand-editing generated tables.

## Conventions

- **License & third-party code**: Licensed under [AGPL-3.0](./LICENSE) with the AppGallery and HarmonyOS platform SDK exception in [LICENSE-EXCEPTION](./LICENSE-EXCEPTION). Check third-party licenses before reusing code; do not pull in GPL/AGPL code from external projects without compatible exception terms.
- **Comments & commits**: Code comments, commit messages (Conventional Commits 1.0.0), and pull requests are in English, except localized user-facing copy and `README.md`.
- **Docs**: Keep `README.md` (Chinese) and `README.en.md` in sync.
- **Signing & releases**: Never commit signing certificates, `.p12`, `.p7b`, `.cer`, or passwords. Only build unsigned HAP files for distribution. Each user signs for their own device.
