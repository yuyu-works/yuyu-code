# kettu-browser-host

Standard-library-only Rust Native Messaging bridge spawned by Chromium browsers for the `com.anzhiyu.yuyucode.browser` Native Messaging host. The binary keeps Kettu's name, `kettu-browser-host`, inside Yuyu Code's own folder.

It relays Chrome Native Messaging frames (4-byte little-endian length prefix + UTF-8 JSON payload, up to 1 MiB per frame) full-duplex between `stdin`/`stdout` and Yuyu Code desktop's local IPC socket (Unix domain socket on macOS/Linux, authenticated loopback socket on Windows).

## Build and test

```bash
cargo test
node native/browser-host/build.mjs out/helpers
```
