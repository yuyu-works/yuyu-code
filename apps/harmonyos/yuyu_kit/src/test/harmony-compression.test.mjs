import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { deflateRawSync, gzipSync, gunzipSync, inflateRawSync } from 'node:zlib';
import { EncryptedChannel } from '../main/ets/protocol/Channel.ts';
import { HostDownloads } from '../main/ets/protocol/HostDownloads.ts';

const source = readFileSync(new URL('../main/ets/protocol/HarmonyCompression.ets', import.meta.url), 'utf8');
const makeCodec = new Function('taskpool', 'zlib', 'hilog', 'gzip',
  stripTypeScriptTypes(source.replace(/^import .*$/gm, '').replace(/^@Concurrent$/gm, '')
    .replace('export class', 'class')) + '\nreturn new HarmonyChannelCompression(gzip);');

function fixture(gzip = false) {
  const calls = [];
  let running = false;
  const taskpool = {
    async execute(fn, ...args) {
      const transfer = args.filter(arg => arg instanceof ArrayBuffer);
      const owned = structuredClone(args, { transfer });
      calls.push(fn.name);
      await new Promise(resolve => setImmediate(resolve));
      running = true;
      try {
        return await fn(...owned);
      } finally {
        running = false;
      }
    },
  };
  const zlib = {
    CompressLevel: {}, CompressMethod: {}, MemLevel: {}, CompressStrategy: {}, CompressFlushMode: {},
    ReturnStatus: { STREAM_END: 1, BUF_ERROR: -5, OK: 0 },
    createZipSync() {
      assert.ok(running, 'zip created on the caller thread');
      let result;
      function process(stream, transform) {
        assert.ok(running);
        const input = new Uint8Array(stream.nextIn);
        const output = transform(input);
        result = { totalIn: input.length, totalOut: output.length };
        if (output.length > stream.availableOut) throw Object.assign(new Error('full'), { code: 17800007 });
        new Uint8Array(stream.nextOut).set(output);
        return zlib.ReturnStatus.STREAM_END;
      }
      return {
        deflateInit2(_stream, _level, _method, bits) { assert.equal(bits, gzip ? 31 : -15); },
        deflateBound(_stream, size) { return size + 1024; },
        deflate(stream) { return process(stream, gzip ? gzipSync : deflateRawSync); },
        deflateEnd() { assert.ok(running); },
        inflateInit2(_stream, bits) { assert.equal(bits, gzip ? 31 : -15); },
        inflate(stream) { return process(stream, gzip ? gunzipSync : inflateRawSync); },
        inflateEnd() { assert.ok(running); },
        getZStream() { return result; },
      };
    },
  };
  return { codec: makeCodec(taskpool, zlib, { warn() {} }, gzip), calls };
}

test('large sends schedule raw deflate without detaching the caller buffer', async () => {
  const { codec, calls } = fixture();
  const bytes = new Uint8Array(1024 * 1024 + 2).fill(42);
  const message = bytes.subarray(1, -1);
  const compressed = await codec.deflate(message);
  assert.equal(calls.length, 1);
  assert.equal(bytes.byteLength, 1024 * 1024 + 2);
  assert.deepEqual(new Uint8Array(inflateRawSync(compressed)), message);
});

test('small frames that inflate to large snapshots retry inside one worker task', async () => {
  const { codec, calls } = fixture();
  const expected = new Uint8Array(1024 * 1024).fill(65);
  const packed = new Uint8Array(deflateRawSync(expected));
  const size = packed.length;
  assert.ok(size < 4096);
  assert.deepEqual(await codec.inflate(packed, expected.length), expected);
  assert.equal(calls.length, 1);
  assert.equal(packed.length, size);
  assert.equal(await codec.inflate(packed, expected.length - 1), null);
  assert.equal(await codec.inflate(Uint8Array.of(255), expected.length), null);
});

test('decoding a large snapshot lets timers run before the next channel message', async () => {
  const order = [];
  const value = 'a'.repeat(65534) + '🌐'.repeat(131072);
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const compression = {
    async inflate() {
      setTimeout(() => order.push('timer'), 0);
      return bytes;
    },
  };
  const channel = new EncryptedChannel({ receive: { decrypt: async frame => frame } }, {
    message(msg) { order.push(msg.value === value ? 'snapshot' : msg.value); },
    end(error) { order.push(error.message); },
  }, { compression });
  const first = channel.receive(Uint8Array.of(1, 0, 1, 0));
  const second = channel.receive(Uint8Array.of(0, 0, 1, 49));
  await Promise.all([first, second]);
  assert.deepEqual(order, ['timer', 'snapshot', 1]);
});

test('streamed snapshots yield and reject broken UTF-8 at a slice boundary', async () => {
  const value = 'x'.repeat(131070) + '界'.repeat(65536);
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const order = [];
  const downloads = new HostDownloads(raw => order.push(JSON.parse(raw)), assert.fail, {
    async inflate() {
      setTimeout(() => order.push('timer'), 0);
      return bytes;
    },
  }, (id, cause) => order.push({ id, cause }));
  downloads.beginResponse(5, 2, 0, true);
  await downloads.end(2, true);
  assert.equal(order[0], 'timer');
  assert.deepEqual(order[1], { type: 'response', id: 5, result: value });
  bytes[131072] = 0xff;
  downloads.beginResponse(6, 4, 0, true);
  await downloads.end(4, true);
  assert.deepEqual(order.slice(2), ['timer', { id: 6, cause: 'invalid_message' }]);
  assert.equal(downloads.active.size, 0);
  assert.equal(downloads.allocated, 0);
});

test('voice uses gzip including at the empty end packet and enforces an exact output limit', async () => {
  const { codec } = fixture(true);
  for (const data of [new Uint8Array(), new Uint8Array(6400).fill(7)]) {
    assert.deepEqual(new Uint8Array(gunzipSync(await codec.deflate(data))), data);
  }
  const input = new Uint8Array(8200);
  const packed = new Uint8Array(gzipSync(input));
  assert.deepEqual(await codec.inflate(packed, 8200), input);
  assert.equal(await codec.inflate(packed, 8199), null);
  assert.equal(await codec.inflate(packed.subarray(0, -1), 8200), null);
});
