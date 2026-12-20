# Mobile voice input

iOS and Android default to system recognition. With Volcengine selected, the phone opens
`wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async` directly. The optimized bidirectional
endpoint streams revisions and supports a second recognition pass. Only confirmed text enters the
existing Remote Desktop text channel. Keep secrets in the device Keychain or Android Keystore-backed
storage, out of sync, logs and reports. Never forward credentials on redirects.

## WebSocket upgrade

- Use `X-Api-Key` for the new console. For the legacy console send the App ID in `X-Api-App-Key` and
  the access token in `X-Api-Access-Key` instead.
- Set `X-Api-Request-Id` and `X-Api-Connect-Id` to fresh UUIDs and `X-Api-Sequence` to `-1`.
- Set `X-Api-Resource-Id` to the user's subscription. The default is `volc.seedasr.sauc.duration`
  (Doubao 2.0). Use `bigasr` in place of `seedasr` for 1.0 or `concurrent` in place of `duration`
  for a concurrency plan. Duration plans accumulate audio seconds and charge by the hour against
  a package or metered usage. Concurrency plans charge for capacity. The user's account pays for
  recognition, including the 600 ms synthetic clip sent when testing credentials.

## Streaming

Each binary message starts with four header bytes, then a signed 32-bit sequence, an unsigned
32-bit compressed byte count and a gzip payload. Integers in the envelope are big-endian.

1. Send header `11 11 11 00` (hex), sequence 1 and UTF-8 JSON. Set `audio` to mono
   `pcm` / `raw`, rate 16000, bits 16, channel 1. Omit `language` for mixed Chinese and English.
   Set `request.model_name` to `bigmodel`, `result_type` to `full` and `show_utterances` to true.
   Explicitly enable `enable_punc` (punctuation), `enable_itn` (number normalization), `enable_ddc`
   (disfluency smoothing) and `enable_nonstream` (second pass) by default.
2. Send `11 21 01 00` with sequences 2, 3, ... and 200 ms of little-endian signed PCM (6400 bytes)
   at a time. On stop, send `11 23 01 00` once with the next sequence negated and any remaining
   samples, including an empty payload at an exact boundary.
3. Read type 9 replies independently of writes. Replace the partial transcript with `result.text`.
   The low flag bit indicates a sequence, bit 1 marks the last reply. Wait for that reply before
   sending text. Type 15 carries an error code and a length-prefixed message. Distinguish rejection,
   quota, packet timeout (45000081) and server overload (55000031). Never display raw errors.

See the [streaming API](https://www.volcengine.com/docs/6561/1354869?lang=zh) and
[billing rules](https://docs.volcengine.com/docs/doubao-voice/billing-instructions?lang=zh).
