# AGENTS.md

Guidance for coding agents working in this repository. `CLAUDE.md` imports this file, so edit this one and keep a single source of truth.

## Project

Yuyu Code for Android is the native Kotlin + Jetpack Compose + Material 3 mobile companion for [Yuyu Code](../../README.en.md), targeting Android 8.0 (API 26) and later.

- **Structure**: Multi-module Gradle project: `:yuyu-kit` (pure JVM protocol, Noise_IK / IKpsk1 crypto, relay/direct transport, and domain model with JUnit 5 tests against shared protocol vectors), `:app` (Jetpack Compose + Material 3 application, widgets, notifications, share target), and `:macrobenchmark` (startup/session benchmarks and Baseline Profile generator). Keep `com.anzhiyu.yuyucode.android` as `applicationId` and namespace, `com.anzhiyu.yuyucode.kit` as the kit package and `minSdk = 26`.
- **Build & test**: See [docs/development.md](./docs/development.md) for setup, commands, offline demo mode, and release signing, and [docs/performance.md](./docs/performance.md) for macrobenchmarks and Baseline Profiles.
- **Verification**: Run `./gradlew :yuyu-kit:test :app:testDebugUnitTest :app:assembleDebug :app:lintDebug` before submitting changes.
- **Test scope**: Keep tests focused on core boundaries only: Noise/encryption, relay/direct transport, pairing/discovery, push, account OAuth/storage, protocol wire decoding/thread state, WebView/GenUI sandbox, diagnostic redaction, and security guards. Do not add unit tests for Compose UI layout, animations, haptics, icons, copy formatting, or cosmetic presentation helpers.
- **Generated assets**: Icons (`tools/icons/generate.mjs`), agent marks (`tools/agent-marks/generate.mjs`), bilingual strings (`../../tools/yuyu/android-strings.mjs`), and Bot avatar names (`../../tools/yuyu/bot-figures.mjs`) generate Kotlin sources under `app/src/main/kotlin/com/anzhiyu/yuyucode/android/`. The words for what a computer sends (`HostMessages.json`, from `../../tools/yuyu/host-messages.mjs`) are copied from the iPhone kit when `yuyu-kit` is built. Re-run the generators rather than hand-editing generated tables.

## Conventions

- **License & third-party code**: Licensed under [AGPL-3.0](./LICENSE) with the store distribution and Android platform SDK exception in [LICENSE-EXCEPTION](./LICENSE-EXCEPTION). Check third-party licenses before reusing code; do not pull in GPL/AGPL code from external projects without compatible exception terms.
- **Comments & commits**: Code comments, commit messages (Conventional Commits 1.0.0), and pull requests are in English, except localized user-facing copy and `README.md`.
- **Docs**: Keep `README.md` (Chinese) and `README.en.md` in sync; keep implementation docs in `docs/` up to date with code changes.
- **Signing & releases**: Never commit keystores, keystore passwords, or signing credentials. Tagging `v*`, publishing GitHub Releases, Google Play, and update feeds are maintainer gates.
