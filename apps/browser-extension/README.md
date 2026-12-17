# Yuyu Code Browser Connector

**English** · [简体中文](./README.zh-CN.md)

Manifest V3 browser extension for Chrome, Microsoft Edge, Brave, Arc, Vivaldi, and Chromium that connects your desktop browser to the local Yuyu Code desktop app over Native Messaging (`com.anzhiyu.yuyucode.browser`). It is based on [Kettu](https://github.com/KettuAI/browser-extension)'s browser extension.

## Highlights

- **Zero host permissions (`<all_urls>` not requested)**: only declares `debugger`, `tabs`, `tabGroups`, `nativeMessaging`, `storage`, and `alarms`.
- **Orange `Yuyu Code` tab groups**: tabs created by Yuyu Code agents are automatically organized into an orange `Yuyu Code` tab group.
- **Per-session tab isolation**: private tabs remain hidden from agents unless you explicitly share a tab from the extension popup or Yuyu Code's side panel.
- **Instant user takeover**: clicking or typing in a controlled tab immediately pauses the agent and hands control back to you.
- **768 KiB message chunking**: transparently splits large screenshots and accessibility trees across Chrome's 1 MiB Native Messaging frame cap.

## Development

```bash
pnpm install
pnpm test
pnpm typecheck
pnpm build:dev
```

Load the generated `dist/` folder via `chrome://extensions` (or `edge://extensions`) with **Developer mode** enabled. The dev build uses a fixed public key so unpacked installs always keep extension ID `nelbkkdgehbchfekkgjeclholjdkanop`, which Yuyu Code desktop registers automatically. It differs from Kettu's, so both extensions can be installed side by side.

## Packaging

```bash
pnpm build:release
pnpm build:store
```

`build:release` outputs `dist-release/yuyu-code-browser-connector-<version>-chrome.zip` and `-edge.zip` for loading unpacked, with the development key. `build:store` outputs `dist-store/yuyu-code-browser-connector-<version>-store.zip` without the development `"key"` field.

`pnpm release:manifest` then writes `dist-release/latest.json` and `SHA256SUMS` from those zips and [release-notes.md](./release-notes.md). The desktop app reads `latest.json` from the download service to offer unpacked installs the update, so rewrite the notes with each version.

## Community & Support

- **Issues & feedback**: Open an issue in [yuyu-works/yuyu-code](https://github.com/yuyu-works/yuyu-code/issues/new).
- **Community**: Join the QQ group listed at [code.anzhiyu.com](https://code.anzhiyu.com/en/#community).

## License

AGPL-3.0-only
