import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  RemoteDesktopAudioBuffer, RemoteDesktopAudioStreamDecoder,
} from '../main/ets/remote-desktop/RemoteDesktopAudio.ts';

const vectors = JSON.parse(readFileSync(new URL('../../../../../src/shared/remote/rd-audio-vectors.json',
  import.meta.url), 'utf8'));

for (const example of vectors.cases) {
  test('rd/audio shared vector: ' + example.name, () => {
    const decoder = new RemoteDesktopAudioStreamDecoder();
    const packets = [];
    let error;
    for (const chunk of example.chunks) {
      const result = decoder.push(Buffer.from(chunk, 'hex'));
      for (const packet of result.packets) {
        packets.push({ ...packet, payload: Buffer.from(packet.payload).toString('hex') });
      }
      if (!result.ok) error = result.code;
    }
    assert.equal(error, example.error);
    assert.deepEqual(packets, example.packets.map(packet => ({ ...packet, timestampUs: BigInt(packet.timestampUs) })));
  });
}

test('rd/audio accepts a byte at a time, the longest packet and the full timestamp', () => {
  const decoder = new RemoteDesktopAudioStreamDecoder();
  const wire = Buffer.concat([Buffer.from('010004fb12345678ffffffffffffffff', 'hex'), Buffer.alloc(1275, 42)]);
  for (let i = 0; i < wire.length - 1; i++) {
    assert.deepEqual(decoder.push(wire.subarray(i, i + 1)), { ok: true, packets: [] });
  }
  const last = decoder.push(wire.subarray(-1));
  wire.fill(0);
  assert.deepEqual(last.packets, [{
    seq: 0x12345678, timestampUs: 0xffffffffffffffffn, flags: 0, payload: new Uint8Array(1275).fill(42),
  }]);
});

test('rd/audio rejects an entire malformed chunk and never resumes on the same stream', () => {
  const decoder = new RemoteDesktopAudioStreamDecoder();
  const packet = Buffer.from(vectors.cases.find(c => c.name === 'single').chunks[0], 'hex');
  const failure = { ok: false, packets: [], code: 'audio_failed' };
  assert.deepEqual(decoder.push(Buffer.concat([packet, Buffer.alloc(16)])), failure);
  assert.deepEqual(decoder.push(packet), failure);
});

const samples = 960 * 2;
const stereo = level => {
  const pcm = new Int16Array(samples);
  for (let i = 0; i < samples; i += 2) {
    pcm[i] = level;
    pcm[i + 1] = -level;
  }
  return pcm;
};
const pull = (buffer, length = samples) => {
  const out = new Int16Array(length).fill(-1);
  buffer.pull(out);
  return out;
};
const silent = out => assert.ok(out.every(sample => sample === 0));
const levels = out => Array.from({ length: out.length / samples }, (_, i) => out[i * samples + samples / 2]);

test('rd/audio waits for 60 ms, preserves stereo across renderer sizes and clears underruns', () => {
  const buffer = new RemoteDesktopAudioBuffer();
  const input = stereo(500);
  buffer.push(0, 0, input, 0);
  input.fill(0);
  buffer.push(1, 0, stereo(1000), 20);
  silent(pull(buffer));
  buffer.push(2, 0, stereo(1500), 40);
  const out = [...pull(buffer, 1600), ...pull(buffer, 2048), ...pull(buffer, 4 * samples - 3648)];
  assert.deepEqual(levels(out), [500, 1000, 1500, 0]);
  for (let i = 0; i < out.length; i += 2) assert.equal(out[i] + out[i + 1], 0);
  assert.equal(out[3 * samples - 2], 0);
  silent(pull(buffer));
  buffer.push(3, 0, stereo(2000), 60);
  silent(pull(buffer));
});

test('rd/audio grows on jitter, waits for at most 200 ms of audio and relaxes on a stable link', () => {
  const buffer = new RemoteDesktopAudioBuffer();
  const frame = stereo(1000);
  buffer.push(0, 0, frame, 0);
  for (let i = 1; i < 10; i++) {
    buffer.push(i, 0, frame, i * 40);
    if (i < 9) silent(pull(buffer));
  }
  assert.equal(buffer.targetMs, 200);
  assert.deepEqual(levels(pull(buffer)), [1000]);
  for (let i = 10; i < 360; i++) {
    buffer.push(i, 0, frame, 180 + i * 20);
    pull(buffer);
  }
  assert.equal(buffer.targetMs, 60);
});

test('rd/audio coalescing pairs costs one extra packet, not an extra packet every pair', () => {
  const buffer = new RemoteDesktopAudioBuffer();
  for (let i = 0; i < 50; i++) {
    buffer.push(i, 0, stereo(2000), Math.floor(i / 2) * 40);
    pull(buffer);
  }
  assert.equal(buffer.targetMs, 80);
});

test('rd/audio builds extra delay in a quiet passage without cutting the preceding speech', () => {
  const buffer = new RemoteDesktopAudioBuffer();
  for (let i = 0; i < 3; i++) buffer.push(i, 0, stereo(4000 + i), i * 20);
  pull(buffer);
  buffer.push(3, 0, stereo(40), 80);
  assert.equal(buffer.targetMs, 80);
  const out = pull(buffer, 3 * samples);
  assert.deepEqual(levels(out), [4001, 4002, 0]);
  assert.equal(out[2 * samples - 2], 0);
  for (let i = 4; i <= 6; i++) buffer.push(i, 0, stereo(8000 + i), 20 + i * 20);
  assert.deepEqual(levels(pull(buffer, 2 * samples)), [40, 8004]);
});

test('rd/audio catches up one quiet packet at a time without changing loud packets', () => {
  const buffer = new RemoteDesktopAudioBuffer();
  [3000, 40, 5000, 6000, 70, 80, 9000].forEach((level, i) => buffer.push(i, 0, stereo(level), i * 20));
  const out = pull(buffer, 6 * samples);
  assert.deepEqual(levels(out), [3000, 5000, 6000, 70, 80, 9000]);
  assert.equal(out[samples - 2], 0);
  assert.equal(out[samples], 0);
});

for (const [name, quiet, missing, dropped] of [
  ['quiet second packet', 1, -1, 1],
  ['missing second packet', -1, 1, 1],
  ['quiet last packet', 10, -1, 10],
  ['all loud packets', -1, -1, 0],
]) {
  test('rd/audio selects ten of eleven packets before the first pull: ' + name, () => {
    for (const spacing of [0, 40]) {
      const buffer = new RemoteDesktopAudioBuffer();
      const expected = [];
      for (let seq = 0; seq <= 10; seq++) {
        if (seq !== dropped) expected.push(1000 + seq);
        if (seq !== missing) buffer.push(seq, 0, stereo(seq === quiet ? 40 : 1000 + seq), seq * spacing);
      }
      assert.equal(buffer.targetMs, spacing ? 200 : 60);
      assert.deepEqual(levels(pull(buffer, 11 * samples)), [...expected, 0]);
    }
  });
}

test('rd/audio counts amplitudes through 163 as quiet and keeps 164 and above', () => {
  for (const level of [163, 164, 200, -163, -164, -200]) {
    const buffer = new RemoteDesktopAudioBuffer();
    buffer.push(0, 0, stereo(level), 0);
    buffer.push(1, 0, stereo(0), 20);
    for (let i = 2; i <= 10; i++) buffer.push(i, 0, stereo(1000 + i), i * 20);
    assert.equal(pull(buffer)[samples / 2], Math.abs(level) < 164 ? 0 : level, String(level));
  }
});

test('rd/audio skips a quiet arrival and fades into its successor without rebuffering', () => {
  const buffer = new RemoteDesktopAudioBuffer();
  for (let seq = 0; seq < 10; seq++) buffer.push(seq, 0, stereo(1000 + seq), seq * 20);
  buffer.push(10, 0, stereo(10), 200);
  assert.deepEqual(levels(pull(buffer)), [1000]);
  buffer.push(11, 0, stereo(1011), 220);
  const out = pull(buffer, 10 * samples);
  assert.deepEqual(levels(out), [1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1009, 1011]);
  assert.equal(out[9 * samples - 2], 0);
  assert.equal(out[9 * samples], 0);
});

test('rd/audio finishes a partially rendered loud packet before dropping the oldest whole one', () => {
  const buffer = new RemoteDesktopAudioBuffer();
  for (let seq = 0; seq < 10; seq++) buffer.push(seq, 0, stereo(1000 + seq), seq * 20);
  pull(buffer, samples / 2);
  buffer.push(10, 0, stereo(1010), 200);
  assert.equal(pull(buffer, samples / 2)[0], 1000);
  assert.deepEqual(levels(pull(buffer, 9 * samples)), [1002, 1003, 1004, 1005, 1006, 1007, 1008, 1009, 1010]);
});

test('rd/audio bounds a stalled renderer even without a quiet packet', () => {
  const buffer = new RemoteDesktopAudioBuffer();
  for (let i = 0; i < 100; i++) buffer.push(i, 0, stereo(1000 + i), i * 20);
  assert.deepEqual(levels(pull(buffer, 11 * samples)), [1090, 1091, 1092, 1093, 1094, 1095, 1096, 1097, 1098, 1099, 0]);
});

test('rd/audio wraps u32, ignores old and duplicate packets and fades around exactly one missing packet', () => {
  const buffer = new RemoteDesktopAudioBuffer();
  buffer.push(0xffffffff, 0, stereo(8000), 0);
  buffer.push(0, 0, stereo(16000), 20);
  buffer.push(0xffffffff, 0, stereo(3000), 22);
  buffer.push(0, 0, stereo(4000), 24);
  buffer.push(2, 0, stereo(24000), 60);
  const out = pull(buffer, 4 * samples);
  assert.deepEqual(levels(out), [8000, 16000, 0, 24000]);
  silent(out.subarray(2 * samples - 2, 3 * samples + 2));
  assert.ok(out[2 * samples - 4] > 0 && out[2 * samples - 4] < 200);
  assert.ok(out[3 * samples + 2] > 0 && out[3 * samples + 2] < 200);
});

test('rd/audio discards pending PCM and buffers anew on bit zero or a large gap', () => {
  const buffer = new RemoteDesktopAudioBuffer();
  for (let i = 0; i < 3; i++) buffer.push(i, 0, stereo(5000), i * 20);
  pull(buffer, 960);
  buffer.push(0, 0x81, stereo(6000), 10000);
  buffer.push(1, 0x80, stereo(7000), 10020);
  silent(pull(buffer));
  buffer.push(2, 0, stereo(8000), 10040);
  assert.deepEqual(levels(pull(buffer)), [6000]);
  buffer.push(0x70000000, 0, stereo(9000), 10060);
  silent(pull(buffer));
  buffer.reset();
  buffer.push(0, 0, stereo(1000), 0);
  buffer.push(1, 0, stereo(2000), 20);
  silent(pull(buffer));
});
