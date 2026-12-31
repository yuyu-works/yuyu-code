import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  CANCEL, CLIP_WINDOW, CONTENT, ClipDecoder, ClipPace, HEADER, MAX_IMAGE_BYTES, OFFER, PART, WANT,
  clipFrame, clipOffer, imageInfo,
} from '../main/ets/remote-desktop/RemoteDesktopClip.ts';
import {
  RemoteDesktopControlDecoder, encodeRemoteDesktopControlMessage, encodeRemoteDesktopVideoFrame,
} from '../main/ets/remote-desktop/RemoteDesktopBinary.ts';
import { RemoteDesktopBinarySession } from '../main/ets/remote-desktop/RemoteDesktopClient.ts';
import { StreamMux } from '../main/ets/remote-desktop/StreamMux.ts';

const shared = new URL('../../../../../src/shared/remote/', import.meta.url);
const vectors = JSON.parse(readFileSync(new URL('rd-clip-vectors.json', shared), 'utf8'));
const audio = JSON.parse(readFileSync(new URL('rd-audio-vectors.json', shared), 'utf8'));
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const jpeg = Buffer.from('ffd8ffc0000b080001000201011100ffd9', 'hex');
const picture = { kind: 'image', mime: 'image/png', width: 1, height: 1 };
const offer = (id, changes = {}, size = png.length) =>
  clipFrame(OFFER, id, size, Buffer.from(JSON.stringify({ ...picture, ...changes })));
const settle = () => new Promise(resolve => setImmediate(resolve));

async function pair(t) {
  const state = {
    frames: [], controls: [], images: [], progress: [], video: [], sound: [], active: true,
    waiting: 0, large: 0, sent: Promise.withResolvers(), stalled: Promise.withResolvers(),
  };
  const controls = new RemoteDesktopControlDecoder();
  const phone = new StreamMux({
    role: 'initiator',
    transport: {
      async send(frame) {
        computer.receive(frame);
        if (frame.kind === 'bytes' && frame.stream === state.control.id) await state.holdTarget?.promise;
      },
    },
  });
  const computer = new StreamMux({
    role: 'responder', transport: { async send(frame) { phone.receive(frame); } },
    onIncoming({ open, accept }) {
      const channel = open.target.channel;
      if (channel === 'rd/control') {
        state.control = accept();
        state.control.onData(chunk => {
          state.controls.push(...controls.push(chunk).messages);
          state.control.consume(chunk.length);
        });
        void state.control.write(encodeRemoteDesktopControlMessage({
          type: 'session.ready', viewerId: open.meta.viewerId, mode: 'control', activeDisplayIndex: 0,
          clipboard: true, capabilities: ['clipboard.image', 'audio.listen'],
        }));
      } else if (channel === 'rd/video') state.display = accept();
      else if (channel === 'rd/audio') state.audio = accept();
      else if (channel === 'rd/clip') {
        const clips = new ClipDecoder();
        state.open = open;
        state.clip = accept(CLIP_WINDOW);
        state.clip.onData(chunk => {
          for (const frame of clips.push(chunk)) {
            state.frames.push(frame);
            if (state.early && frame.kind === CONTENT) {
              void state.control.write(encodeRemoteDesktopControlMessage({
                type: 'clipboard.image', id: frame.id, status: 'pasted',
              }));
            }
          }
          if (!state.holdCredit) state.clip.consume(chunk.length);
          else {
            state.waiting += chunk.length;
            if (state.waiting === CLIP_WINDOW) state.stalled.resolve();
          }
        });
      }
    },
  });
  t.after(() => { phone.close(); computer.close(); });
  state.session = await RemoteDesktopBinarySession.attach(phone, { mode: 'control' }, {
    nowUs: () => 1000, decoderQueueDepth: () => 0, onClose() {},
    onControl(message) {
      if (message.type === 'clipboard.image') state.early.resolve(state.link.receipt(message.id));
    },
    onVideo(packet) { state.video.push(packet.seq); },
    images: {
      active: () => state.active,
      connected(link) { state.link = link; },
      offered() {},
      large() { state.large++; },
      progress(part) {
        state.progress.push(part);
        if (part === 1) state.sent.resolve();
      },
      async image(bytes, item) {
        await state.holdImage?.promise;
        if (item.current()) state.images.push(Buffer.from(bytes));
      },
    },
  }, undefined, 'rd_1234567890abcdef');
  await settle();
  assert.equal(state.open.initWindow, 32768);
  assert.deepEqual(state.open.meta, { viewerId: state.session.viewerId, v: 1 });
  assert.ok(state.link);
  return state;
}

for (const vector of vectors) {
  test('rd/clip shared vector: ' + vector.name, async t => {
    const state = await pair(t);
    const decoder = new ClipDecoder();
    const events = [];
    for (const id of vector.offers ?? []) await state.clip.write(offer(id));
    if (vector.invalid) {
      state.session.listen({
        opened() {}, ended() {}, nowMs: () => 1,
        packet(packet, done) { state.sound.push(packet.seq); done(); },
      });
      await settle();
    }
    const decode = () => {
      for (const hex of vector.chunks) {
        for (const frame of decoder.push(Buffer.from(hex, 'hex'))) events.push(frame.kind + ':' + frame.id);
      }
    };
    if (vector.invalid) assert.throws(decode, /Invalid clipboard/);
    else {
      decode();
      assert.deepEqual(events, vector.events);
    }
    for (const hex of vector.chunks) {
      const write = state.clip.write(Buffer.from(hex, 'hex'));
      if (vector.invalid) await write.catch(() => {});
      else await write;
    }
    await settle();
    assert.deepEqual(state.images, []);
    assert.deepEqual(state.frames.filter(f => f.kind === CANCEL).map(f => f.id), vector.cancelled ?? []);
    assert.equal(state.clip.closed, !!vector.invalid);
    if (vector.invalid) {
      assert.equal(state.session.closed, false);
      await state.session.input({ kind: 'text', text: 'typing' });
      await state.session.clipboard({ type: 'clipboard', id: 10, part: 0, parts: 1, text: 'paste', paste: true });
      await state.display.write(encodeRemoteDesktopVideoFrame({
        kind: 'jpeg', seq: 12, timestampUs: 40, displayIndex: 0, width: 2, height: 1, payload: jpeg,
        hardwareEncoded: false, cursorIncluded: false,
      }));
      await state.audio.write(Buffer.from(audio.cases.find(c => c.name === 'single').chunks[0], 'hex'));
      assert.deepEqual(state.controls.map(c => c.type), ['input', 'clipboard', 'video.ack']);
      assert.deepEqual(state.video, [12]);
      assert.deepEqual(state.sound, [0]);
    }
  });
}

test('rd/clip preserves payload bytes, big-endian fields and flag through every split', () => {
  const wire = clipFrame(OFFER, 0xfedcba98, 0x1020304, Uint8Array.of(3, 4, 5), true);
  assert.equal(Buffer.from(wire).toString('hex'), '01010001fedcba980102030400000003030405');
  const joined = Buffer.concat([wire, clipFrame(CONTENT, 0xffffffff, 91, png), clipFrame(CANCEL, 0)]);
  for (let split = 0; split <= joined.length; split++) {
    const decoder = new ClipDecoder();
    const frames = [...decoder.push(joined.subarray(0, split)), ...decoder.push(joined.subarray(split))];
    assert.deepEqual(frames.map(f => [f.kind, f.id, f.value, f.paste, Buffer.from(f.data)]), [
      [OFFER, 0xfedcba98, 0x1020304, true, Buffer.from([3, 4, 5])],
      [CONTENT, 0xffffffff, 91, false, png],
      [CANCEL, 0, 0, false, Buffer.alloc(0)],
    ]);
  }
});

test('rd/clip validates the entire header before waiting for a payload', () => {
  for (const frame of [
    clipFrame(0, 0), clipFrame(5, 0), clipFrame(CONTENT, 1), clipFrame(OFFER, 2),
    clipFrame(CANCEL, 1, 2), clipFrame(WANT, 1, 0, png), clipFrame(WANT, 4, 0, undefined, true),
    clipFrame(CONTENT, 4, 0, png, true), Object.assign(offer(1), { 2: 1 }),
  ]) {
    const decoder = new ClipDecoder();
    assert.throws(() => decoder.push(frame.subarray(0, HEADER)), /Invalid clipboard/);
    assert.throws(() => decoder.push(offer(1)), /Invalid clipboard/);
  }
  const decoder = new ClipDecoder();
  for (const [kind, size] of [[OFFER, 4096], [CONTENT, 65536]]) {
    const frame = clipFrame(kind, 1, 0, new Uint8Array(size).fill(7));
    for (const byte of frame.subarray(0, HEADER)) assert.deepEqual(decoder.push(Uint8Array.of(byte)), []);
    const [whole] = decoder.push(frame.subarray(HEADER));
    frame.fill(0);
    assert.equal(whole.data.length, size);
    assert.ok(whole.data.every(b => b === 7));
  }
});

test('rd/clip checks PNG and JPEG dimensions and bounds offer allocations', () => {
  assert.deepEqual(imageInfo(png), picture);
  const photo = { ...picture, mime: 'image/jpeg', width: 2 };
  assert.deepEqual(imageInfo(jpeg), photo);
  assert.deepEqual(imageInfo(Buffer.from('ffd8ffffe100040000ffd0ffc2000b080001000201011100ffd9', 'hex')), photo);
  for (const data of [png.subarray(0, 23), jpeg.subarray(0, 8), Buffer.from('ffd8ffe10001', 'hex'),
    Buffer.from('ffd8ffda0002ffc0000b080001000201011100ffd9', 'hex'), Buffer.from('GIF89a')]) {
    assert.equal(imageInfo(data), null);
  }
  const sized = Buffer.from(png);
  sized.writeUInt32BE(8000, 16);
  sized.writeUInt32BE(5000, 20);
  assert.deepEqual(imageInfo(sized), { ...picture, width: 8000, height: 5000 });
  sized.writeUInt32BE(5001, 20);
  assert.equal(imageInfo(sized), 'large');
  sized.writeUInt32BE(0, 20);
  assert.equal(imageInfo(sized), null);
  const decode = frame => clipOffer(new ClipDecoder().push(frame)[0]);
  assert.deepEqual(decode(offer(1, {}, MAX_IMAGE_BYTES)), picture);
  assert.equal(decode(offer(1, {}, MAX_IMAGE_BYTES + 1)), 'large');
  assert.equal(decode(offer(1, { width: 40000001 })), 'large');
  assert.equal(decode(offer(1, { width: 0.5 })), 'invalid');
  assert.equal(decode(offer(1, { kind: 'other' })), null);
  assert.equal(decode(clipFrame(OFFER, 1, 1, Uint8Array.of(0xc0, 0x80))), null);
});

test('rd/clip only writes images matching the latest offer and rejects oversize before WANT', async t => {
  const state = await pair(t);
  await state.clip.write(offer(1, {}, MAX_IMAGE_BYTES + 1));
  assert.equal(state.large, 1);
  await state.clip.write(offer(2, { mime: 'image/jpeg' }));
  await state.clip.write(clipFrame(CONTENT, 2, 0, png));
  await state.clip.write(offer(3, { width: 2 }));
  await state.clip.write(clipFrame(CONTENT, 3, 0, png));
  await state.clip.write(offer(4, {}, png.length - 1));
  await state.clip.write(clipFrame(CONTENT, 4, 0, png));
  assert.deepEqual(state.frames.map(f => [f.kind, f.id]),
    [[CANCEL, 1], [WANT, 2], [CANCEL, 2], [WANT, 3], [CANCEL, 3], [WANT, 4], [CANCEL, 4]]);
  state.holdImage = Promise.withResolvers();
  await state.clip.write(offer(5));
  await state.clip.write(clipFrame(CONTENT, 5, 0, png));
  await state.clip.write(offer(6));
  state.holdImage.resolve();
  await settle();
  assert.deepEqual(state.images, []);
  assert.equal(state.link.busy, true);
  await state.clip.write(clipFrame(CONTENT, 6, 0, png.subarray(0, 32)));
  await state.clip.write(clipFrame(CONTENT, 6, 32, png.subarray(32)));
  await settle();
  assert.deepEqual(state.images, [png]);
  assert.equal(state.link.busy, false);
  assert.equal(state.progress.at(-1), null);
});

test('rd/clip awaits the target, retires a superseded target and waits for the matching receipt', async t => {
  const state = await pair(t);
  state.holdTarget = Promise.withResolvers();
  const first = state.link.offer(png, true);
  state.link.cancel();
  const id = state.link.offer(png, true);
  await settle();
  assert.deepEqual(state.frames, []);
  assert.equal(state.link.sending, true);
  assert.equal(state.link.receipt(id), false);
  state.holdTarget.resolve();
  await settle();
  assert.deepEqual(state.controls, [
    { type: 'clipboard.target', id: first }, { type: 'clipboard.target', id },
  ]);
  assert.deepEqual(state.frames.map(f => [f.kind, f.id, f.paste]), [[OFFER, id, true]]);
  await state.clip.write(clipFrame(WANT, id));
  await state.clip.write(clipFrame(WANT, id));
  await state.sent.promise;
  assert.deepEqual(state.frames.filter(f => f.kind === CONTENT).map(f => Buffer.from(f.data)), [png]);
  assert.equal(state.link.receipt(first), false);
  assert.equal(state.link.busy, true);
  assert.equal(state.link.receipt(id), true);
  assert.equal(state.link.receipt(id), false);
  assert.equal(state.link.busy, false);
  assert.deepEqual(state.progress, [0, null, 0, 1, null]);
});

test('rd/clip keeps IDs across a capability change and accepts a receipt during the last write', async t => {
  const state = await pair(t);
  const ready = capabilities => state.control.write(encodeRemoteDesktopControlMessage({
    type: 'session.ready', viewerId: state.session.viewerId, mode: 'control', activeDisplayIndex: 0,
    clipboard: true, capabilities,
  }));
  const old = state.clip;
  const first = state.link.offer(png);
  await settle();
  await ready([]);
  assert.equal(old.closed, true);
  assert.equal(state.link, undefined);
  await ready(['clipboard.image']);
  await settle();
  const id = state.link.offer(png);
  assert.notEqual(id, first);
  await settle();
  state.early = Promise.withResolvers();
  await state.clip.write(clipFrame(WANT, id));
  assert.equal(await state.early.promise, true);
  await settle();
  assert.equal(state.progress.at(-1), null);
  assert.equal(state.link.busy, false);
});

test('rd/clip cancels at zero mux credit and sends only the next picture after credit returns', async t => {
  const state = await pair(t);
  state.holdCredit = true;
  const id = state.link.offer(Buffer.concat([png, Buffer.alloc(PART * 8)]));
  await settle();
  await state.clip.write(clipFrame(WANT, id));
  await state.stalled.promise;
  assert.equal(state.frames.filter(f => f.kind === CONTENT).length, 4);
  state.link.cancel();
  assert.equal(state.link.busy, false);
  assert.equal(state.progress.at(-1), null);
  const next = state.link.offer(png);
  state.holdCredit = false;
  state.clip.consume(state.waiting);
  await settle();
  assert.deepEqual(state.frames.slice(-2).map(f => [f.kind, f.id]), [[CANCEL, id], [OFFER, next]]);
  await state.clip.write(clipFrame(WANT, next));
  await state.sent.promise;
  assert.equal(state.link.receipt(next), true);
  const parts = state.frames.filter(f => f.kind === CONTENT);
  assert.ok(parts.every(f => f.data.length + HEADER <= 8192));
  assert.deepEqual(parts.map(f => [f.id, f.value]), [
    [id, 0], [id, PART], [id, PART * 2], [id, PART * 3], [id, PART * 4], [next, 0],
  ]);
});

test('rd/clip shares at most 30 percent of moving traffic with a one-window burst', () => {
  let now = 0;
  const pace = new ClipPace(() => now);
  pace.picture(70000);
  assert.equal(pace.allow(30000), true);
  assert.equal(pace.allow(1), false);
  now = 300;
  assert.equal(pace.allow(1), false);
  now++;
  assert.equal(pace.allow(8192), true);
  pace.picture(7);
  assert.equal(pace.allow(4), false);
  assert.equal(pace.allow(3), true);
  pace.picture(1000000);
  assert.equal(pace.allow(CLIP_WINDOW + 1), false);
  assert.equal(pace.allow(CLIP_WINDOW), true);
});

test('rd/clip checks the selected screen again after awaiting the target', async t => {
  const state = await pair(t);
  state.holdTarget = Promise.withResolvers();
  let same = true;
  const id = state.link.offer(png, true, () => same);
  await settle();
  same = false;
  state.holdTarget.resolve();
  await settle();
  assert.deepEqual(state.frames.map(f => [f.kind, f.id, f.paste]), [[OFFER, id, false]]);
});
