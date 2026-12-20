import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RemoteDesktopControlDecoder,
  RemoteDesktopFrameGate,
  RemoteDesktopReceiveAckScheduler,
  RemoteDesktopVideoStreamDecoder,
  decodeRemoteDesktopVideoFrame,
  encodeRemoteDesktopControlMessage,
  encodeRemoteDesktopVideoFrame,
  parseAvcConfiguration,
} from '../main/ets/remote-desktop/RemoteDesktopBinary.ts';
import { concatBytes } from '../main/ets/crypto/BaseEncoding.ts';

const key = {
  kind: 'key', displayIndex: 2, cursorIncluded: false, hardwareEncoded: true,
  seq: 0x01020304, timestampUs: 0x0192aabbccdd, width: 2560, height: 1440,
  payload: Uint8Array.of(0, 0, 0, 4, 0x65, 0x88, 0x84, 0x21),
};

test('rd/video matches the iOS big-endian vector, including the high timestamp word', () => {
  const wire = Uint8Array.of(
    1, 2, 2, 2, 1, 2, 3, 4, 0, 0, 1, 0x92, 0xaa, 0xbb, 0xcc, 0xdd,
    10, 0, 5, 0xa0, 0, 0, 0, 8, ...key.payload,
  );
  assert.deepEqual(encodeRemoteDesktopVideoFrame(key), wire);
  assert.deepEqual(decodeRemoteDesktopVideoFrame(concatBytes([Uint8Array.of(0), wire]).subarray(1)), key);
  assert.equal(decodeRemoteDesktopVideoFrame(wire.subarray(0, -1)), null);
  assert.equal(decodeRemoteDesktopVideoFrame(concatBytes([wire, Uint8Array.of(0)])), null);
});

test('rd/video reassembles coalesced packets at every split, including an empty payload', () => {
  const packets = [
    { ...key, kind: 'config', payload: new Uint8Array(0) },
    key,
    { ...key, kind: 'delta', cursorIncluded: true, displayIndex: 15 },
    { ...key, kind: 'jpeg', hardwareEncoded: false, seq: 0xffffffff, timestampUs: Number.MAX_SAFE_INTEGER },
  ];
  const frames = packets.map(encodeRemoteDesktopVideoFrame);
  assert.deepEqual(frames.map(frame => frame[1]), [1, 2, 3, 16]);
  assert.deepEqual(frames.map(frame => frame[3]), [2, 2, 3, 0]);
  const wire = concatBytes(frames);
  for (let i = 0; i <= wire.length; i++) {
    const decoder = new RemoteDesktopVideoStreamDecoder();
    const left = decoder.push(wire.subarray(0, i));
    const right = decoder.push(wire.subarray(i));
    assert.deepEqual([...left.packets, ...right.packets], packets);
    assert.equal(decoder.hasTrailingBytes(), false);
  }
});

test('rd/video rejects invalid headers immediately and does not resume on later bytes', () => {
  const good = encodeRemoteDesktopVideoFrame(key);
  for (const [index, value] of [[0, 2], [1, 99], [2, 16], [9, 0x20], [20, 0xff]]) {
    const bad = good.slice();
    bad[index] = value;
    const decoder = new RemoteDesktopVideoStreamDecoder();
    assert.equal(decodeRemoteDesktopVideoFrame(bad), null);
    const result = decoder.push(bad.subarray(0, 24));
    assert.equal(result.code, index === 20 ? 'frame_too_large' : 'protocol_error');
    assert.equal(decoder.hasTrailingBytes(), false);
    assert.equal(decoder.push(good).ok, false);
  }
  for (const fields of [
    { kind: 'unknown' }, { displayIndex: 16 }, { width: -1 }, { height: 65536 },
    { seq: 1.5 }, { seq: 0x100000000 }, { timestampUs: 2 ** 53 }, { payload: new Uint8Array(4194305) },
  ]) {
    assert.throws(() => encodeRemoteDesktopVideoFrame({ ...key, ...fields }), RangeError);
  }
});

test('rd/video accepts a 4 MiB payload in mux chunks and owns the filled bytes', () => {
  const wire = encodeRemoteDesktopVideoFrame({ ...key, payload: new Uint8Array(4 * 1024 * 1024) });
  const decoder = new RemoteDesktopVideoStreamDecoder();
  for (let offset = 0; offset < wire.length - 24; offset += 16384) {
    const chunk = wire.subarray(offset, offset + 16384);
    assert.deepEqual(decoder.push(chunk), { ok: true, packets: [] });
    chunk.fill(0xff);
    assert.equal(decoder.hasTrailingBytes(), true);
  }
  const tail = wire.subarray(-24);
  tail[23] = 77;
  const result = decoder.push(tail);
  assert.equal(result.packets[0].payload.length, 4194304);
  assert.equal(result.packets[0].payload[0], 0);
  assert.equal(result.packets[0].payload.at(-1), 77);
  assert.equal(decoder.hasTrailingBytes(), false);
});

test('rd/control measures UTF-8 bytes, supports split messages and accepts exactly 64 KiB', () => {
  const messages = [
    { type: 'input', event: { kind: 'text', text: '\u03bb\u{1f680}' } },
    { type: 'video.ack', seq: 42, recvAtUs: 1234567, bytes: 18424, decodeMs: 4.5 },
  ];
  const wire = concatBytes(messages.map(encodeRemoteDesktopControlMessage));
  assert.equal(new DataView(wire.buffer).getUint32(0), Buffer.byteLength(JSON.stringify(messages[0])));
  const decoder = new RemoteDesktopControlDecoder();
  assert.deepEqual(decoder.push(wire.subarray(0, 3)).messages, []);
  assert.equal(decoder.hasTrailingBytes(), true);
  assert.deepEqual(decoder.push(wire.subarray(3)).messages, messages);
  assert.equal(decoder.hasTrailingBytes(), false);
  const text = 'x'.repeat(65536 - JSON.stringify({ text: '' }).length);
  assert.deepEqual(decoder.push(encodeRemoteDesktopControlMessage({ text })).messages, [{ text }]);
  assert.throws(() => encodeRemoteDesktopControlMessage({ text: text + 'x' }), RangeError);
  assert.throws(() => encodeRemoteDesktopControlMessage({ text: text.slice(1) + '\u03bb' }), RangeError);
  assert.throws(() => encodeRemoteDesktopControlMessage(null), TypeError);
});

test('rd/control rejects zero length, malformed UTF-8, non-objects and oversized declarations', () => {
  for (const body of [[], [123], [91, 93], [123, 34, 0xc0, 0x80, 34, 58, 49, 125]]) {
    const decoder = new RemoteDesktopControlDecoder();
    assert.equal(decoder.push(Uint8Array.of(0, 0, 0, body.length, ...body)).code, 'invalid_json');
    assert.equal(decoder.push(encodeRemoteDesktopControlMessage({ type: 'session.ping' })).ok, false);
  }
  const decoder = new RemoteDesktopControlDecoder();
  assert.equal(decoder.push(Uint8Array.of(0, 1, 0, 1)).code, 'message_too_large');
});

test('avcC separates SPS and PPS lengths from the access-unit length width', () => {
  const config = Uint8Array.of(1, 0x42, 0xe0, 0x1e, 0xff, 0xe2, 0, 2, 0x67, 1, 0, 2, 0x67, 2, 1, 0, 2, 0x68, 3);
  for (const lengthSize of [1, 2, 4]) {
    config[4] = 0xfc | (lengthSize - 1);
    assert.deepEqual(parseAvcConfiguration(config), {
      lengthSize,
      sps: [Uint8Array.of(0x67, 1), Uint8Array.of(0x67, 2)],
      pps: [Uint8Array.of(0x68, 3)],
    });
  }
  for (let i = 0; i < config.length; i++) {
    assert.equal(parseAvcConfiguration(config.subarray(0, i)), null);
  }
  for (const [index, value] of [[0, 0], [4, 0xfe], [5, 0xe0], [7, 0], [8, 0x68], [14, 0], [15, 0xff], [17, 0x67]]) {
    const bad = config.slice();
    bad[index] = value;
    assert.equal(parseAvcConfiguration(bad), null);
  }
});

test('receive ACKs defer only above two decodes and drain in arrival order with original metrics', () => {
  const scheduler = new RemoteDesktopReceiveAckScheduler();
  const ack = seq => ({ seq, recvAtUs: 1000 * seq, bytes: 1024 * seq });
  const receive = (seq, depth) => scheduler.onPacketReceived(seq, seq * 1000, seq * 1024, depth);
  assert.deepEqual(receive(1, 0), [ack(1)]);
  assert.deepEqual(receive(2, 2), [ack(2)]);
  assert.deepEqual(receive(3, 3), []);
  assert.deepEqual(receive(4, 4), []);
  assert.deepEqual(scheduler.onDecoderQueueDrained(3), []);
  assert.deepEqual(scheduler.onDecoderQueueDrained(2), [ack(3), ack(4)]);
  assert.deepEqual(scheduler.onDecoderQueueDrained(0), []);
  for (let seq = 5; seq < 70; seq++) receive(seq, 3);
  assert.equal(scheduler.deferredCount, 64);
  const flushed = receive(70, 0);
  assert.equal(flushed.length, 65);
  assert.deepEqual(flushed[0], ack(6));
  assert.deepEqual(flushed.at(-1), ack(70));
  receive(71, 3);
  scheduler.reset();
  assert.equal(scheduler.deferredCount, 0);
});

test('frame gate waits for configuration and IDR after loss, throttling keyframe requests', () => {
  const gate = new RemoteDesktopFrameGate();
  assert.equal(gate.admit('delta'), 'skip');
  assert.equal(gate.admit('key'), 'skip');
  assert.equal(gate.admit('config'), 'configure');
  assert.equal(gate.admit('delta'), 'skip');
  assert.equal(gate.shouldRequestKeyframe(0), true);
  assert.equal(gate.admit('jpeg'), 'jpeg');
  assert.equal(gate.admit('delta'), 'skip');
  assert.equal(gate.admit('key'), 'decode');
  assert.equal(gate.admit('delta'), 'decode');
  assert.equal(gate.shouldRequestKeyframe(100), false);
  gate.lost();
  assert.equal(gate.admit('delta'), 'skip');
  assert.equal(gate.shouldRequestKeyframe(299), false);
  assert.equal(gate.shouldRequestKeyframe(300), true);
  assert.equal(gate.admit('key'), 'decode');
  assert.equal(gate.admit('config'), 'configure');
  assert.equal(gate.admit('delta'), 'skip');
  gate.lost(false);
  assert.equal(gate.admit('key'), 'skip');
});
