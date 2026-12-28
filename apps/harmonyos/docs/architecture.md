# Yuyu Code for HarmonyOS

The community preview targets HarmonyOS NEXT API 23. It uses two modules.

- The [kit](../yuyu_kit) implements pairing, the encrypted channel, relay selection,
  account requests and session models. Its TypeScript tests use in-memory transports
  and the original, unmodified protocol vectors.
- The [entry module](../entry) provides ArkUI screens, QR scanning, notifications,
  local storage and the HarmonyOS lifecycle. The kit's platform adapters supply
  cryptography and network transports on devices.

[Brand and service settings](../yuyu_kit/src/main/ets/yuyu/YuyuBrand.ts) keep the public
endpoints separate from protocol identifiers shared with the other clients. Bot avatars
draw the desktop's own figures in each set, from `entry/src/main/resources/rawfile`, and
preserve existing preset IDs.

The preview includes a Remote Desktop viewer (direct, P2P, self-hosted relay and
Remote Desktop nodes; hardware decoding, input and clipboard are still being verified on
physical devices), and has no Huawei Push Kit integration. Relay policies and the push
envelope format are part of the shared protocol.

The system follows the app's chosen color mode. Approval controls pause as the keyboard moves,
and a one-line approval requires a complete, single-step request within 60 width units.
Terminal replay and subsequent output share [one ordered stream](terminals.md).

See [development](development.md) for builds, tests and pairing.
