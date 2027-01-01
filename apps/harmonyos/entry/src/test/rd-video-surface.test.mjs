import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES } from '@yuyu/kit';

const source = readFileSync(new URL('../main/ets/components/RemoteDesktopVideoSurface.ets', import.meta.url), 'utf8')
  .split('@Component')[0].replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
const controller = new Function('XComponentController', 'createDecoder', 'image', 'setInterval', 'clearInterval',
  'REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES', stripTypeScriptTypes(source) + '\nreturn RemoteDesktopVideoController;');

function packet(kind, id = 1) {
  return { kind, width: 320, height: 180, timestampUs: id, payload: Uint8Array.of(99, id, 99).subarray(1, 2) };
}

function harness() {
  const events = [];
  const status = { depth: 0, width: 320, height: 180, rendered: 1, needsKeyframe: false, unavailable: false };
  let poll;
  function createDecoder(id) {
    events.push('open ' + id);
    return {
      submit(kind) { events.push('submit ' + kind); return true; },
      poll() { return status; },
      close() { events.push('close ' + id); },
    };
  }
  const image = {
    DecodingDynamicRange: { SDR: 1 },
    createImageSource(buffer) {
      assert.equal(buffer.byteLength, 1);
      const id = new Uint8Array(buffer)[0];
      events.push('start ' + id);
      return {
        async getImageInfo() { return { mimeType: 'image/jpeg', size: { width: id === 9 ? 9000 : 320, height: 240 } }; },
        async createPixelMap() {
          events.push('decoded ' + id);
          return { id, async release() { events.push('release ' + id); } };
        },
        async release() {},
      };
    },
  };
  const Controller = controller(class {}, createDecoder, image, fn => { poll = fn; return 1; },
    () => { poll = undefined; }, REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES);
  const video = new Controller();
  video.bindOutput((w, h, pixels) => events.push(pixels ? 'frame ' + pixels.id : w + 'x' + h));
  video.onDecodeFailed = () => events.push('recover');
  video.onHardwareDecoderUnavailable = () => events.push('fallback');
  video.onDecoderDrained = () => events.push('depth ' + video.decoderQueueDepth());
  return { video, status, events, tick: () => poll?.() };
}

test('media decode samples follow rendered pictures and never repeat on idle polls', () => {
  const { video, status, tick } = harness();
  const reports = [];
  video.onSurfaceCreated('5');
  video.onDecoded = (seq, ms) => reports.push([seq, ms]);
  video.submit(packet('config'));
  video.submit({ ...packet('key'), seq: 0 });
  status.decodedSeq = 0;
  status.decodeMs = 7;
  tick();
  delete status.decodeMs;
  delete status.decodedSeq;
  tick();
  assert.deepEqual(reports, [[0, 7]]);
  video.onDecoded = undefined;
  status.decodedSeq = 2;
  status.decodeMs = 19;
  tick();
  assert.equal(reports.length, 1);
  video.close();
});

test('media overflow clears queued decoder work and keeps the last surface', () => {
  const { video, tick, events } = harness();
  video.onSurfaceCreated('5');
  video.submit(packet('config'));
  video.submit(packet('key'));
  tick();
  const shown = events.length;
  video.submit(packet('delta'));
  video.discardPictures();
  assert.deepEqual(events.slice(shown), ['submit 3', 'close 5']);
  assert.equal(video.decoderQueueDepth(), 0);
  video.submit(packet('config'));
  video.submit(packet('key'));
  assert.deepEqual(events.slice(-3), ['open 5', 'submit 1', 'submit 2']);
  video.close();
});

test('wait for a surface, replay config after detach and ignore stale destruction', () => {
  const { video, events, tick } = harness();
  video.submit(packet('config'));
  video.submit(packet('key'));
  assert.deepEqual(events, []);
  video.onSurfaceCreated('18446744073709551614');
  tick();
  assert.deepEqual(events, ['open 18446744073709551614', 'submit 1', '320x180', 'recover', 'depth 0']);
  video.onSurfaceDestroyed('18446744073709551614');
  assert.equal(events.at(-2), 'close 18446744073709551614');
  video.onSurfaceCreated('2');
  video.onSurfaceDestroyed('18446744073709551614');
  video.submit(packet('key'));
  video.submit(packet('delta'));
  assert.equal(video.decoderQueueDepth(), 3);
  tick();
  assert.deepEqual(events.slice(-5), ['open 2', 'submit 1', 'submit 2', 'submit 3', 'depth 0']);
  video.close();
  video.close();
  tick();
  video.submit(packet('key'));
  assert.equal(events.at(-1), 'close 2');
  assert.equal(events.filter(e => e === 'close 2').length, 1);
});

test('surface loss rearms presentation and rejects old decoder and JPEG completions', async () => {
  const { video, events, tick, status } = harness();
  let lost = 0;
  let draws = 0;
  const arm = () => video.resetDisplay(() => draws++, true);
  video.onSurfaceLost = () => { lost++; arm(); };
  arm();
  video.onSurfaceCreated('1');
  video.submit(packet('config'));
  video.submit(packet('key'));
  tick();
  assert.equal(draws, 1);
  video.onSurfaceDestroyed('1');
  assert.equal(lost, 1);
  video.onSurfaceCreated('2');
  video.onSurfaceDestroyed('1');
  assert.equal(lost, 1);
  assert.ok(events.includes('open 2'));
  status.rendered = 0;
  video.submit(packet('key'));
  tick();
  assert.equal(draws, 1);
  video.submit(packet('jpeg', 2));
  await Promise.resolve();
  video.onSurfaceDestroyed('2');
  video.onSurfaceCreated('3');
  await setImmediate();
  assert.equal(draws, 1);
  video.submit(packet('jpeg', 3));
  await setImmediate();
  assert.equal(draws, 2);
  assert.equal(lost, 2);
  video.close();
  assert.equal(lost, 2);
});

test('limit JPEG work, reject implausible image sizes and resume AVC with the cached config', async () => {
  const { video, events } = harness();
  video.onSurfaceCreated('1');
  video.submit(packet('config'));
  for (const id of [1, 2, 3]) video.submit(packet('jpeg', id));
  assert.equal(video.decoderQueueDepth(), 2);
  await setImmediate();
  assert.deepEqual(events.filter(e => e.startsWith('frame')), ['frame 1', 'frame 3']);
  assert.ok(events.includes('release 1'));
  video.submit(packet('jpeg', 9));
  await setImmediate();
  assert.ok(events.includes('recover'));
  assert.ok(!events.includes('decoded 9'));
  video.submit(packet('key'));
  assert.ok(events.includes('release 3'));
  assert.deepEqual(events.slice(-3), ['open 1', 'submit 1', 'submit 2']);
  video.close();
});

test('a persistently oversized desktop asks for lower quality once instead of requesting keyframes', () => {
  const { video, events, tick } = harness();
  video.onResolutionLimit = () => events.push('lower quality');
  video.onSurfaceCreated('1');
  for (let round = 0; round < 4; round++) {
    for (const kind of ['config', 'key', 'delta']) {
      video.submit({ ...packet(kind), width: 6016, height: 3384 });
    }
    tick();
  }
  assert.deepEqual(events, ['lower quality']);
  video.submit(packet('config'));
  video.submit(packet('key'));
  assert.deepEqual(events.slice(-3), ['open 1', 'submit 1', 'submit 2']);
  video.close();
});

test('report native failure once and release a late JPEG after surface loss', async () => {
  const { video, events, tick, status } = harness();
  video.onSurfaceCreated('1');
  video.submit(packet('config'));
  status.unavailable = true;
  tick();
  tick();
  video.submit(packet('config'));
  assert.deepEqual(events, ['open 1', 'submit 1', 'close 1', 'depth 0', 'fallback']);
  video.submit(packet('jpeg', 4));
  await Promise.resolve();
  video.onSurfaceDestroyed('1');
  await setImmediate();
  assert.ok(events.includes('release 4'));
  assert.ok(!events.includes('frame 4'));
  assert.equal(video.decoderQueueDepth(), 0);
  video.close();
});

test('display changes wait for a rendered frame and discard old native and JPEG work', async () => {
  const { video, events, status, tick } = harness();
  video.onSurfaceCreated('1');
  video.submit(packet('config'));
  video.submit(packet('key'));
  tick();
  let visible = 0;
  video.resetDisplay(() => visible++);
  assert.ok(events.includes('close 1'));
  status.rendered = 0;
  video.submit(packet('config'));
  video.submit(packet('key'));
  tick();
  assert.equal(visible, 0);
  status.rendered = 1;
  tick();
  tick();
  assert.equal(visible, 1);
  video.submit(packet('jpeg', 2));
  video.resetDisplay(() => visible++);
  await setImmediate();
  assert.equal(visible, 1);
  video.submit(packet('jpeg', 9));
  await setImmediate();
  assert.equal(visible, 1);
  video.submit(packet('jpeg', 3));
  await setImmediate();
  assert.equal(visible, 2);
  video.close();
});

test('wake waits past queued AVC output and keeps the decoder for a delta', () => {
  const { video, status, events, tick } = harness();
  video.onSurfaceCreated('1');
  video.submit(packet('config'));
  video.submit(packet('key'));
  status.completed = 1;
  tick();
  video.submit(packet('delta', 2));
  let visible = 0;
  video.resetDisplay(() => visible++, true);
  video.submit(packet('delta', 3));
  status.rendered = status.completed = 2;
  tick();
  assert.equal(visible, 0);
  status.rendered = status.completed = 3;
  tick();
  tick();
  assert.equal(visible, 1);
  assert.ok(!events.includes('close 1'));
  video.close();
});

test('a wake key can render even when earlier AVC packets never completed', () => {
  const { video, status, events, tick } = harness();
  video.onSurfaceCreated('1');
  video.submit(packet('config'));
  video.submit(packet('key'));
  video.submit(packet('delta', 2));
  video.resetDisplay(() => events.push('awake'), true);
  status.completed = status.rendered = 0;
  video.submit(packet('key', 3));
  assert.deepEqual(events.slice(-2), ['submit 1', 'submit 2']);
  tick();
  assert.ok(!events.includes('awake'));
  status.completed = status.rendered = 1;
  tick();
  assert.equal(events.at(-1), 'awake');
  video.close();
});

test('wake invalidates a decoding JPEG without erasing the last picture', async () => {
  const { video, events } = harness();
  video.onSurfaceCreated('1');
  video.submit(packet('jpeg', 1));
  await setImmediate();
  video.submit(packet('jpeg', 2));
  video.resetDisplay(() => events.push('awake'), true);
  await setImmediate();
  assert.ok(!events.includes('release 1') && !events.includes('awake'));
  video.submit(packet('jpeg', 3));
  await setImmediate();
  assert.ok(events.includes('frame 3') && events.includes('awake'));
  video.close();
});

test('switching while holding a picture discards JPEG work for the previous display', async () => {
  const { video, events } = harness();
  video.onSurfaceCreated('7');
  video.submit(packet('jpeg', 1));
  await setImmediate();
  video.holdPicture();
  video.resetDisplay(() => events.push('previous'));
  video.submit(packet('jpeg', 2));
  video.resetDisplay(() => events.push('selected'));
  await setImmediate();
  assert.ok(!events.includes('release 1'));
  assert.ok(!events.includes('frame 2'));
  assert.ok(!events.includes('selected'));
  video.submit(packet('jpeg', 3));
  await setImmediate();
  assert.ok(events.includes('frame 3') && events.includes('selected'));
  video.close();
});

test('a reconnect holds the last picture, drops late decodes and replaces it on presentation', async () => {
  const { video, events } = harness();
  video.onSurfaceCreated('7');
  video.submit(packet('jpeg', 1));
  await setImmediate();
  video.submit(packet('jpeg', 2));
  video.holdPicture();
  video.resetDisplay(() => events.push('back'));
  await setImmediate();
  assert.ok(events.includes('frame 1'));
  assert.ok(!events.includes('release 1'));
  assert.ok(!events.includes('frame 2'));
  assert.ok(!events.includes('back'));
  video.submit(packet('jpeg', 3));
  await setImmediate();
  assert.ok(events.includes('frame 3') && events.includes('release 1') && events.includes('back'));
  video.close();
});
