import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import { setImmediate } from 'node:timers/promises';
import * as kit from '@yuyu/kit';
import {
  ClientDataLane, DATA_LANE_FEATURE, REMOTE_DESKTOP_REPLACES, RemoteDesktopControlDecoder, RemoteDesktopStickyModifiers,
  StreamMux, encodeRemoteDesktopControlMessage, encodeRemoteDesktopVideoFrame, harmonyKeyCodeToW3C,
} from '@yuyu/kit';
import {
  CANCEL, CONTENT, HEADER, OFFER, PART, WANT, ClipDecoder, clipFrame,
} from '../../../yuyu_kit/src/main/ets/remote-desktop/RemoteDesktopClip.ts';
import { all, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { RemoteDesktopGestures } from '../main/ets/state/RemoteDesktopGestures.ts';
import * as pointer from '../main/ets/state/RemoteDesktopPointer.ts';
import * as toolbarInput from '../main/ets/state/RemoteDesktopToolbarInput.ts';
import * as keyboard from '../main/ets/state/RemoteDesktopKeyboard.ts';
import * as layout from '../main/ets/state/RemoteDesktopLayout.ts';
import { DesktopTyping } from '../main/ets/state/RemoteDesktopTyping.ts';
import { DesktopChoices, RemoteDesktopViewer } from '../main/ets/state/RemoteDesktopViewer.ts';

const vectors = JSON.parse(readFileSync(
  new URL('../../../../../src/shared/remote/rd-clip-vectors.json', import.meta.url), 'utf8'));
const audio = JSON.parse(readFileSync(
  new URL('../../../../../src/shared/remote/rd-audio-vectors.json', import.meta.url), 'utf8'));
const soundPacket = Buffer.from(audio.cases.find(c => c.name === 'single').chunks[0], 'hex');
const png = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
const info = { kind: 'image', mime: 'image/png', width: 1, height: 1 };
const offer = (id, bytes = png) =>
  clipFrame(OFFER, id, bytes.length, new TextEncoder().encode(JSON.stringify(info)));
const local = (change = 1, bytes = png) => ({
  shareable: true, text: '', change,
  image: async current => current() ? { bytes, mime: 'image/png', width: 1, height: 1 } : undefined,
});
const move = { kind: 'mouseMove', x: 0.3, y: 0.5 };
const click = { kind: 'mouseButton', button: 'left', action: 'click' };
const key = { kind: 'key', code: 'Enter', action: 'press' };
const typing = { kind: 'text', text: 'here' };
const pair = ['rd/control', 'rd/video'];
const tick = async (t, ms) => { t.mock.timers.tick(ms); await setImmediate(); };
const clock = t => t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 10000 });

// Inject the wire at dial time. Record control and binary messages in a single
// timeline so the host's target marker must precede the offer, even on a fast link.
async function desktop(t, {
  capabilities = ['clipboard.image'], clipboard = true, mode = 'control', early = false,
  refuse = false, refuseAudio = false, hold, change, pluginVersion, choices = new DesktopChoices(), route = 'direct', retry = false,
} = {}) {
  const f = { change, opens: [], log: [], pictures: [], images: [], texts: [], notices: [], debt: 0 };
  const control = new RemoteDesktopControlDecoder();
  const clip = new ClipDecoder();
  const held = [];
  const phone = new StreamMux({
    role: 'initiator', transport: {
      async send(frame) {
        host.receive(frame);
        if (f.holdTarget && frame.kind === 'bytes' && frame.stream === f.control.id &&
            f.log.at(-1)?.type === 'clipboard.target') await f.holdTarget.promise;
      },
    },
  });
  const host = new StreamMux({
    role: 'responder',
    transport: {
      async send(frame) {
        if (frame.value?.type === 'lane.ack' && hold && f.opens.at(-1).target.channel === hold) held.push(frame);
        else if (f.delayImage && frame.kind === 'bytes' && frame.stream === f.clip.id) held.push(frame);
        else phone.receive(frame);
      },
    },
    onIncoming({ open, accept, reject }) {
      f.opens.push(open);
      switch (open.target.channel) {
        case 'rd/control':
          f.id = open.meta.viewerId;
          f.control = accept();
          f.control.onData(chunk => {
            f.log.push(...control.push(chunk).messages);
            f.control.consume(chunk.length);
          });
          if (early) void f.ready();
          break;
        case 'rd/video': f.video = accept(); break;
        case 'rd/audio':
          if (refuseAudio) return reject({ code: 'audio_denied', message: 'Denied' });
          f.sound = accept();
          break;
        case 'rd/clip':
          if (refuse) return reject({ code: 'unsupported', message: 'Unavailable' });
          f.clip = accept(32768);
          f.clip.onData(chunk => {
            f.log.push(...clip.push(chunk));
            if (f.blockCredit) f.debt += chunk.length;
            else f.clip.consume(chunk.length);
          });
          break;
      }
    },
  });
  f.viewer = new RemoteDesktopViewer({
    update(state) { f.state = state; },
    video(frame) { f.pictures.push(frame.seq); },
    resetDisplay(presented) { f.presented = presented; },
    nowMs: () => Date.now(), depth: () => 0, cursor() {},
    clipboardChange: () => f.change ?? 1,
    watchClipboard(fn) { f.changed = fn; return () => { f.changed = undefined; }; },
    clipboardNotice(code) { f.notices.push(code); },
    async writeClipboard(text) { f.texts.push(text); f.textWritten?.(); },
    async writeImage(bytes, current, written) {
      if (f.onWrite) return f.onWrite(bytes, current, written);
      if (f.writing) await f.writing;
      if (!current()) return;
      f.images.push(bytes);
      return 900 + f.images.length;
    },
    audio: {
      supported: () => true, load: () => true, save() {}, notice(code) { f.notices.push(code); },
      create: () => ({
        start() {}, async pause() {}, close() {},
        packet(packet, _arrival, done) { f.heard = packet.seq; done(); },
      }),
    },
  }, pluginVersion);
  t.after(() => { f.viewer.close('paused'); phone.close(); host.close(); });
  f.channels = () => f.opens.map(open => open.target.channel);
  f.frames = kind => f.log.filter(m => m.kind === kind);
  f.messages = type => f.log.filter(m => m.type === type);
  f.release = async () => {
    assert.ok(held.length);
    for (const frame of held.splice(0)) phone.receive(frame);
    await setImmediate();
  };
  f.send = async message => {
    await f.control.write(encodeRemoteDesktopControlMessage({ viewerId: f.id, ...message }));
    await setImmediate();
  };
  f.ready = changes => f.send({
    type: 'session.ready', mode, activeDisplayIndex: 0, clipboard, capabilities: capabilities ?? undefined, ...changes,
  });
  f.receipt = (id, status = 'pasted') => f.send({ type: 'clipboard.image', id, status });
  f.draw = async (size = 1) => {
    const seq = f.pictures.length + 1;
    await f.video.write(encodeRemoteDesktopVideoFrame({
      seq, displayIndex: 0, kind: 'jpeg', width: 320, height: 240, timestampUs: seq * 1000,
      cursorIncluded: false, hardwareEncoded: false, payload: new Uint8Array(size),
    }));
    assert.equal(f.pictures.at(-1), seq);
    f.presented?.();
    f.presented = undefined;
    await setImmediate();
    assert.equal(f.state.phase, 'live');
  };
  f.paste = async (copy = local(), platform = 'darwin') => {
    f.viewer.paste(platform, async () => copy);
    await setImmediate();
  };
  f.write = async (...frames) => {
    for (const frame of frames) await f.clip.write(frame);
    await setImmediate();
  };
  const dial = t.mock.method(ClientDataLane, 'dial', async (options, request) => {
    options.onStage(route);
    if (route === 'rdRelay') phone.nodeViewerId = request.freshId();
    await request.attach(phone);
    return phone;
  });
  await f.viewer.start({
    link: {
      hostId: 'host', route: 'direct', features: [DATA_LANE_FEATURE, REMOTE_DESKTOP_REPLACES],
      async request(method) {
        assert.equal(method, 'remoteDesktop.status');
        return { supported: true, installed: true, enabled: true, permissionsReady: true };
      },
    },
    options: { host: { id: 'host' } }, allowed: () => true, dispose() {},
  }, choices, retry);
  dial.mock.restore();
  if (!early) await f.ready();
  await f.draw();
  assert.deepEqual(f.channels().slice(0, 2), pair);
  if (route === 'rdRelay') assert.equal(f.id, phone.nodeViewerId);
  for (const open of f.opens.filter(o => o.target.channel === 'rd/clip')) {
    assert.deepEqual(open.target, { ...f.opens[0].target, channel: 'rd/clip' });
    assert.deepEqual(open.meta, { viewerId: f.id, v: 1 });
    assert.equal(open.initWindow, 32768);
  }
  return f;
}

test('old computers still get the same two streams and plain text pastes', async t => {
  for (const capabilities of [null, [], ['clipboard'], ['audio.listen']]) {
    const f = await desktop(t, { capabilities });
    assert.equal(f.state.canPasteImage, false);
    assert.deepEqual(f.channels(), capabilities?.includes('audio.listen') ? [...pair, 'rd/audio'] : pair);
    await f.paste(local());
    assert.deepEqual(f.messages('clipboard.target'), []);
    await f.paste({ text: 'words', shareable: true });
    assert.deepEqual(f.messages('clipboard').map(m => [m.text, m.paste]), [['words', true]]);
    await f.send({ type: 'clipboard', id: 1, part: 0, parts: 1, text: 'copy' });
    assert.deepEqual(f.texts, ['copy']);
    f.viewer.close('paused');
  }
  for (const clipboard of [false, 'true']) {
    const f = await desktop(t, { clipboard });
    assert.equal(f.state.canPasteImage, false);
    await f.paste();
    assert.deepEqual(f.channels(), pair);
    assert.deepEqual(f.messages('clipboard.target'), []);
  }
});

test('video and ready can arrive in either order and neither optional stream waits for the other', async t => {
  for (const hold of ['rd/audio', 'rd/clip']) {
    const f = await desktop(t, { capabilities: ['audio.listen', 'clipboard.image'], early: hold === 'rd/clip', hold });
    assert.deepEqual(f.channels().slice(2).sort(), ['rd/audio', 'rd/clip']);
    if (hold === 'rd/audio') {
      await f.write(offer(5));
      assert.equal(f.frames(WANT)[0].id, 5);
    } else {
      await f.sound.write(soundPacket);
      assert.equal(f.heard, 0);
    }
    await f.release();
    await f.ready();
    assert.equal(f.state.canPasteImage, true);
    assert.equal(f.channels().filter(c => c === 'rd/clip').length, 1);
    await f.control.end();
    await setImmediate();
    assert.equal(f.clip.closed, true);
  }
});

test('refusing, corrupting or ending images leaves video, input, audio and text running', async t => {
  const invalid = vectors.find(vector => vector.invalid);
  for (const how of ['refuse', 'corrupt', 'end', 'waiting']) {
    const f = await desktop(t, { refuse: how === 'refuse', hold: how === 'waiting' ? 'rd/clip' : undefined, capabilities: ['clipboard.image', 'audio.listen'] });
    assert.equal(f.channels().filter(c => c === 'rd/clip').length, 1);
    if (how === 'end' || how === 'corrupt') {
      const done = how === 'end' ? f.clip.end() : f.clip.write(Buffer.from(invalid.chunks[0], 'hex'));
      await done.catch(error => assert.match(error.message, /Peer cancelled stream/));
      await setImmediate();
      assert.equal(f.clip.closed, true);
    }
    assert.equal(f.state.canPasteImage, true, how);
    assert.equal(f.state.imageWritable, false);
    await f.paste(local(5));
    assert.deepEqual(f.notices, ['imageFailed']);
    assert.deepEqual(f.messages('input'), []);
    assert.deepEqual(f.frames(OFFER), []);
    if (how === 'waiting') {
      await f.release();
      assert.equal(f.state.imageWritable, true);
      assert.deepEqual(f.frames(OFFER), []);
    }
    await f.draw();
    f.viewer.input(move);
    await f.paste({ text: 'still works', shareable: true });
    assert.deepEqual(f.messages('input').at(-1).event, move);
    assert.equal(f.messages('clipboard').at(-1).text, 'still works');
    await f.sound.write(soundPacket);
    assert.equal(f.heard, 0);
    assert.equal(f.state.listening, true);
    assert.deepEqual(f.images, []);
    f.viewer.close('paused');
  }
});

test('refusing or ending sound keeps the same image stream, picture and input', async t => {
  for (const refuseAudio of [true, false]) {
    const f = await desktop(t, { refuseAudio, capabilities: ['clipboard.image', 'audio.listen'] });
    if (!refuseAudio) await f.sound.end().catch(error => assert.match(error.message, /Peer cancelled stream/));
    await setImmediate();
    assert.equal(f.state.listening, false);
    assert.deepEqual(f.notices, refuseAudio ? ['audio_denied'] : []);
    await f.draw();
    await f.write(offer(9), clipFrame(CONTENT, 9, 0, png));
    assert.deepEqual(f.images, [png]);
    await f.paste(local(10));
    assert.equal(f.frames(OFFER).length, 1);
    f.viewer.input(key);
    await setImmediate();
    assert.deepEqual(f.messages('input').map(m => m.event), [key]);
    assert.equal(f.channels().filter(c => c === 'rd/clip').length, 1);
    assert.equal(f.clip.closed, false);
    f.viewer.close('paused');
  }
});

test('the target precedes the image, only its receipt confirms it, and a repeat uses the host shortcut', async t => {
  clock(t);
  const f = await desktop(t);
  await f.paste();
  const [image] = f.frames(OFFER);
  const [target] = f.messages('clipboard.target');
  assert.deepEqual(target, { type: 'clipboard.target', id: image.id });
  assert.ok(f.log.indexOf(target) < f.log.indexOf(image));
  assert.equal(image.value, png.length);
  assert.equal(image.paste, true);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(image.data)), info);
  assert.deepEqual(f.frames(CONTENT), []);
  await f.receipt(image.id, 'stored');
  assert.deepEqual(f.notices, []);
  await f.write(clipFrame(WANT, image.id));
  await tick(t, 501);
  assert.deepEqual(f.frames(CONTENT).map(part => [part.id, part.value, part.data]), [[image.id, 0, png]]);
  assert.deepEqual(f.messages('input'), []);
  await f.receipt(image.id + 1, 'stored');
  assert.equal(f.state.imagePercent, 99);
  assert.deepEqual(f.notices, []);
  await f.receipt(image.id);
  assert.equal(f.state.imagePercent, undefined);
  await f.paste();
  assert.equal(f.frames(OFFER).length, 1);
  assert.deepEqual(f.messages('input').map(m => m.event), [
    { kind: 'key', code: 'KeyV', action: 'press', modifiers: ['meta'] },
  ]);
  await f.paste(local(2));
  assert.equal(f.frames(OFFER).length, 2);
  assert.notEqual(f.frames(OFFER)[1].id, image.id);
});

test('text wins over images and the private share scope never reads image bytes', async t => {
  const f = await desktop(t);
  let reads = 0;
  const copy = { ...local(), image: async () => { reads++; } };
  await f.paste({ ...copy, text: 'words' });
  await f.paste({ ...copy, shareable: false });
  assert.deepEqual(f.messages('clipboard').map(m => m.text), ['words']);
  assert.equal(reads, 0);
  assert.deepEqual(f.messages('clipboard.target'), []);
  assert.deepEqual(f.frames(OFFER), []);
});

test('a click, key or typed text during conversion disarms paste, motion alone does not', async t => {
  for (const event of [move, click, key, typing]) {
    const f = await desktop(t);
    const gate = Promise.withResolvers();
    const copy = local();
    await f.paste({ ...copy, image: async current => { await gate.promise; return copy.image(current); } });
    f.viewer.input(event);
    await setImmediate();
    assert.deepEqual(f.messages('input').at(-1).event, event);
    gate.resolve();
    await setImmediate();
    const [image] = f.frames(OFFER);
    assert.equal(image.paste, event === move);
    f.viewer.close('paused');
  }
});

test('video pacing and mux credit bound large pastes while all input continues', async t => {
  clock(t);
  const f = await desktop(t, { route: 'rdRelay' });
  const bytes = new Uint8Array(50000);
  bytes.set(png);
  f.blockCredit = true;
  await f.paste(local(4, bytes));
  const [image] = f.frames(OFFER);
  await f.write(clipFrame(WANT, image.id));
  await tick(t, 100);
  assert.deepEqual(f.frames(CONTENT), []);
  await f.draw(19000);
  await tick(t, 10);
  assert.equal(f.frames(CONTENT).length, 1);
  assert.ok(f.frames(CONTENT)[0].data.length <= 19000 * 3 / 7);
  for (let i = 0; i < 8; i++) await tick(t, 310);
  assert.equal(f.debt, HEADER + image.data.length + 4 * (PART + HEADER));
  for (const event of [move, click, key, typing]) f.viewer.input(event);
  await setImmediate();
  assert.deepEqual(f.messages('input').map(m => m.event), [move, click, key, typing]);
  f.blockCredit = false;
  f.clip.consume(f.debt);
  for (let i = 0; i < 6; i++) await tick(t, 10);
  let offset = 0;
  for (const part of f.frames(CONTENT)) {
    assert.equal(part.id, image.id);
    assert.equal(part.value, offset);
    assert.ok(part.data.length <= 8192);
    assert.deepEqual(part.data, bytes.subarray(offset, offset + part.data.length));
    offset += part.data.length;
  }
  assert.equal(offset, bytes.length);
  await f.receipt(image.id, 'stored');
  await f.receipt(image.id, 'stored');
  assert.deepEqual(f.notices, ['stored']);
  assert.equal(f.state.imagePercent, undefined);
});

test('a received image goes straight to the clipboard, supersedes the prior one and never echoes', async t => {
  const f = await desktop(t);
  await f.write(offer(7), clipFrame(CONTENT, 7, 0, png.subarray(0, 2)), offer(8));
  assert.deepEqual(f.frames(WANT).map(frame => frame.id), [7, 8]);
  assert.deepEqual(f.frames(CANCEL).map(frame => frame.id), [7]);
  await f.write(clipFrame(CONTENT, 7, 2, png.subarray(2)));
  assert.deepEqual(f.images, []);
  await f.write(clipFrame(CONTENT, 8, 0, png));
  assert.deepEqual(f.images, [png]);
  assert.deepEqual(f.notices, []);
  await f.paste(local(901), 'win32');
  assert.deepEqual(f.messages('input').map(m => m.event), [
    { kind: 'key', code: 'KeyV', action: 'press', modifiers: ['ctrl'] },
  ]);
  assert.deepEqual(f.frames(OFFER), []);
});

test('progress starts at half a second, cancellation drops late bytes and permits another paste', async t => {
  clock(t);
  const f = await desktop(t);
  const bytes = new Uint8Array(100);
  bytes.set(png);
  await f.write(offer(10, bytes), clipFrame(CONTENT, 10, 0, bytes.subarray(0, 37)));
  await tick(t, 499);
  assert.equal(f.state.imagePercent, undefined);
  await tick(t, 1);
  assert.equal(f.state.imagePercent, 37);
  f.viewer.cancelImage();
  await setImmediate();
  assert.equal(f.state.imagePercent, undefined);
  assert.deepEqual(f.frames(CANCEL).map(frame => frame.id), [10]);
  await f.write(clipFrame(CONTENT, 10, 37, bytes.subarray(37)));
  assert.deepEqual(f.images, []);
  await f.paste();
  const first = f.frames(OFFER)[0];
  await tick(t, 500);
  assert.equal(f.state.imagePercent, 0);
  f.viewer.cancelImage();
  await f.write(clipFrame(WANT, first.id));
  await tick(t, 100);
  assert.deepEqual(f.frames(CONTENT), []);
  await f.receipt(first.id, 'stored');
  assert.deepEqual(f.notices, []);
  await f.paste();
  const second = f.frames(OFFER)[1];
  assert.notEqual(second.id, first.id);
  await f.write(clipFrame(WANT, second.id));
  await tick(t, 10);
  assert.deepEqual(f.frames(CONTENT).map(frame => frame.id), [second.id]);
});

test('cancelling a slow image conversion prevents even the target marker', async t => {
  clock(t);
  const f = await desktop(t);
  const gate = Promise.withResolvers();
  await f.paste({ ...local(), image: () => gate.promise });
  await tick(t, 500);
  assert.equal(f.state.imagePercent, 0);
  f.viewer.cancelImage();
  gate.resolve(await local().image(() => true));
  await setImmediate();
  assert.equal(f.state.imagePercent, undefined);
  assert.deepEqual(f.messages('clipboard.target'), []);
  assert.deepEqual(f.frames(OFFER), []);
  await f.paste();
  assert.equal(f.frames(OFFER).length, 1);
});

test('local and remote size warnings never share an oversized copy', async t => {
  const f = await desktop(t);
  await f.paste({ ...local(), image: async () => 'large' });
  assert.deepEqual(f.notices, ['large']);
  assert.deepEqual(f.frames(OFFER), []);
  await f.send({ type: 'clipboard.image', status: 'large' });
  assert.deepEqual(f.notices, ['large', 'large']);
  await f.write(clipFrame(OFFER, 6, 20 * 1024 * 1024 + 1, new TextEncoder().encode(JSON.stringify(info))));
  assert.deepEqual(f.frames(CANCEL).map(frame => frame.id), [6]);
  assert.deepEqual(f.frames(WANT), []);
  assert.deepEqual(f.notices, ['large', 'large', 'large']);
});

test('two quick pastes of the same image result in a single transfer', async t => {
  clock(t);
  const f = await desktop(t);
  const copy = local();
  f.viewer.paste('darwin', async () => copy);
  f.viewer.paste('darwin', async () => copy);
  await setImmediate();
  assert.equal(f.frames(OFFER).length, 1);
  const [image] = f.frames(OFFER);
  await f.write(clipFrame(WANT, image.id));
  await tick(t, 310);
  assert.deepEqual(f.frames(CONTENT).map(part => part.id), [image.id]);
  await f.receipt(image.id);
  assert.deepEqual(f.messages('input'), []);
});

test('view-only sessions cannot exchange images in either direction', async t => {
  const f = await desktop(t, { mode: 'view' });
  assert.equal(f.state.canPasteImage, false);
  await f.paste();
  if (f.clip) await f.write(offer(9), clipFrame(CONTENT, 9, 0, png));
  assert.deepEqual(f.frames(WANT), []);
  assert.deepEqual(f.frames(OFFER), []);
  assert.deepEqual(f.messages('clipboard.target'), []);
  assert.deepEqual(f.images, []);
});

test('reopening the clipboard cannot attribute a late receipt to a new image', async t => {
  clock(t);
  const f = await desktop(t);
  await f.paste();
  const [old] = f.frames(OFFER);
  await f.write(clipFrame(WANT, old.id));
  await tick(t, 501);
  assert.equal(f.state.imagePercent, 99);
  await f.ready({ clipboard: false });
  assert.equal(f.state.imagePercent, undefined);
  assert.equal(f.clip.closed, true);
  await f.ready();
  await f.paste(local(2));
  const next = f.frames(OFFER)[1];
  assert.notEqual(next.id, old.id);
  await f.write(clipFrame(WANT, next.id));
  await tick(t, 501);
  await f.receipt(old.id, 'stored');
  assert.equal(f.state.imagePercent, 99);
  assert.deepEqual(f.notices, []);
  await f.receipt(next.id);
  assert.equal(f.state.imagePercent, undefined);
});

test('reconnecting uses only the lock state and sequence of the new desktop', async t => {
  clock(t);
  const choices = new DesktopChoices();
  const first = await desktop(t, { choices });
  await first.send({ type: 'notice', code: 'screen_locked', afterSeq: 99 });
  first.viewer.close('paused');
  const second = await desktop(t, { choices, retry: true });
  assert.equal(second.state.hasPicture, true);
  assert.equal(second.state.canPasteImage, true);
  await second.send({ type: 'notice', code: 'screen_locked', afterSeq: 1 });
  assert.equal(second.state.hasPicture, false);
  await second.draw();
  assert.equal(second.state.hasPicture, true);
  assert.equal(second.state.canPasteImage, false);
});

test('a panel tap on a drawn lock screen reads once and types only text in pieces', async t => {
  clock(t);
  const f = await desktop(t);
  const first = 'a'.repeat(4096);
  let reads = 0;
  const panel = () => focusActions(f, async () => { reads++; return copyData(first + '字'); });
  await f.send({ type: 'notice', code: 'screen_locked', afterSeq: 1 });
  panel().tap();
  assert.equal(reads, 0);
  await f.draw();
  panel().tap();
  await setImmediate();
  assert.equal(reads, 1);
  assert.deepEqual(f.messages('input').map(m => m.event), [
    { kind: 'text', text: first }, { kind: 'text', text: '字' },
  ]);
  const image = focusActions(f, async () => ({ hasType: () => false }));
  image.tap();
  await setImmediate();
  assert.deepEqual(f.notices, ['No plain text to paste']);
  assert.deepEqual(image.decoded, []);
  assert.deepEqual(f.messages('clipboard'), []);
  assert.deepEqual(f.frames(OFFER), []);
});

test('a drawn lock screen gets physical paste keys without reading the phone until unlock', async t => {
  clock(t);
  const f = await desktop(t);
  let reads = 0;
  const keyboard = () => focusActions(f, async () => { reads++; return copyData('local'); });
  await f.send({ type: 'notice', code: 'screen_locked', afterSeq: 1 });
  await f.draw();
  assert.equal(f.state.hasPicture, true);
  assert.equal(f.state.canPasteImage, false);
  keyboard().ctrlV();
  await setImmediate();
  assert.equal(reads, 0);
  assert.deepEqual(f.messages('input').map(m => m.event.code), ['MetaLeft', 'KeyV', 'KeyV', 'MetaLeft']);
  await f.send({ type: 'notice', code: 'screen_unlocked' });
  assert.equal(f.state.canPasteImage, true);
  keyboard().ctrlV();
  await setImmediate();
  assert.equal(reads, 1);
});

for (const change of ['lock', 'demotion', 'clipboard disabled']) {
  test(`${change} invalidates partial images and outstanding reads, even after access returns`, async t => {
    clock(t);
    const f = await desktop(t);
    const off = async () => {
      if (change === 'lock') await f.send({ type: 'notice', code: 'screen_locked' });
      else if (change === 'demotion') await f.send({ type: 'mode.changed', mode: 'view' });
      else await f.ready({ clipboard: false });
    };
    const on = async () => {
      if (change === 'lock') {
        await f.send({ type: 'notice', code: 'screen_unlocked' });
        await f.draw();
      } else if (change === 'demotion') {
        f.viewer.setMode('control');
        await f.send({ type: 'mode.changed', mode: 'control' });
      } else await f.ready();
    };
    await f.paste();
    const [first] = f.frames(OFFER);
    await f.write(clipFrame(WANT, first.id));
    await off();
    await f.paste(local(2));
    if (!f.clip.closed) await f.write(offer(39), clipFrame(CONTENT, 39, 0, png));
    await on();
    await tick(t, 1000);
    assert.deepEqual(f.frames(CONTENT), []);
    assert.deepEqual(f.frames(WANT), []);
    assert.equal(f.state.imagePercent, undefined);
    assert.deepEqual(f.images, []);
    const held = Promise.withResolvers();
    f.viewer.paste('darwin', () => held.promise);
    await off();
    await on();
    held.resolve(local(3));
    await setImmediate();
    assert.equal(f.frames(OFFER).length, 1);
    if (f.clip.closed) return;
    await f.write(offer(40), clipFrame(CONTENT, 40, 0, png.subarray(0, 2)));
    assert.equal(f.frames(WANT).at(-1).id, 40);
    await off();
    await on();
    if (!f.clip.closed) await f.write(clipFrame(CONTENT, 40, 2, png.subarray(2)));
    assert.deepEqual(f.images, []);
  });
}

test('a newer text cancels a pending image write before the phone clipboard is touched', async t => {
  const f = await desktop(t);
  const writing = Promise.withResolvers();
  f.writing = writing.promise;
  await f.write(offer(5), clipFrame(CONTENT, 5, 0, png));
  await f.send({ type: 'clipboard', id: 5, part: 0, parts: 1, text: 'newest' });
  writing.resolve();
  await setImmediate();
  assert.deepEqual(f.images, []);
  assert.deepEqual(f.texts, ['newest']);
});

test('reconnection, a route change and background retirement drop old writes, frames and pending pastes', async t => {
  const choices = new DesktopChoices();
  const ids = new Set();
  let old;
  for (const route of ['direct', 'rdRelay', 'p2p']) {
    const f = await desktop(t, { route, choices, retry: ids.size > 0 });
    if (old) await old();
    assert.deepEqual(f.channels(), [...pair, 'rd/clip']);
    ids.add(f.id);
    const writing = Promise.withResolvers();
    f.writing = writing.promise;
    await f.write(offer(8), clipFrame(CONTENT, 8, 0, png));
    const pending = Promise.withResolvers();
    f.viewer.paste('darwin', () => pending.promise);
    f.delayImage = true;
    await f.write(offer(9), clipFrame(CONTENT, 9, 0, png));
    f.viewer.disconnected(route === 'rdRelay' ? 'background' : 'cut');
    assert.ok(f.clip.closed);
    old = async () => {
      writing.resolve();
      pending.resolve(local());
      await f.release();
      assert.equal(f.state.phase, 'stopped');
      assert.equal(f.state.imagePercent, undefined);
      assert.deepEqual(f.images, []);
      assert.deepEqual(f.frames(OFFER), []);
      assert.deepEqual(f.notices, []);
    };
  }
  await old();
  assert.equal(ids.size, 3);
});

test('switching, replacing, losing or sleeping the screen disarms a pending image immediately', async t => {
  clock(t);
  for (const when of ['select', 'confirm', 'replace', 'no_active_display', 'display_asleep']) {
    const f = await desktop(t);
    const displays = [{ index: 0, id: 11 }, { index: 1, id: 12 }];
    const report = (index, list) => f.send({ type: 'displays.changed', activeDisplayIndex: index, displays: list });
    await report(0, displays);
    const gate = Promise.withResolvers();
    await f.paste({ ...local(), image: () => gate.promise });
    if (when === 'select' || when === 'confirm') {
      f.viewer.selectDisplay(1);
      if (when === 'confirm') await report(1, displays);
    } else if (when === 'replace') await report(0, [{ index: 0, id: 13 }]);
    else await f.send({ type: 'notice', code: when });
    gate.resolve(await local().image(() => true));
    await setImmediate();
    const [frame] = f.frames(OFFER);
    assert.equal(frame.paste, false, when);
    await f.write(clipFrame(WANT, frame.id));
    await tick(t, 350);
    await f.receipt(frame.id, 'stored');
    await f.receipt(frame.id, 'stored');
    assert.deepEqual(f.notices, ['stored']);
    f.viewer.close('paused');
  }
});

test('input waits for the second read and precedes the last image fragment', async t => {
  clock(t);
  for (const event of [click, key, typing]) {
    const f = await desktop(t);
    await f.paste();
    const [frame] = f.frames(OFFER);
    let reads = 0;
    const second = Promise.withResolvers();
    f.viewer.paste('darwin', () => { reads++; return second.promise; });
    f.viewer.input(event);
    await setImmediate();
    const replacement = f.frames(OFFER)[1];
    assert.deepEqual(f.frames(CANCEL).map(m => m.id), [frame.id]);
    assert.equal(replacement.paste, false);
    await f.write(clipFrame(WANT, replacement.id));
    assert.deepEqual(f.messages('input'), []);
    second.resolve(local());
    await setImmediate();
    assert.deepEqual(f.messages('input').map(m => m.event), [event]);
    assert.deepEqual(f.frames(CONTENT), []);
    await tick(t, 350);
    const [input] = f.messages('input');
    const [last] = f.frames(CONTENT);
    assert.ok(input && last && f.log.indexOf(input) < f.log.indexOf(last));
    assert.equal(reads, 1);
    assert.deepEqual(input.event, event);
    assert.equal(last.id, replacement.id);
    assert.equal(f.frames(OFFER).length, 2);
    f.viewer.close('paused');
  }
});

test('each tap reads the board, repeated images share one offer until a new copy replaces it', async t => {
  const f = await desktop(t);
  let reads = 0, version = 12;
  f.change = version;
  const gate = Promise.withResolvers();
  const repeat = () => f.viewer.paste('darwin', async () => { reads++; await gate.promise; return local(version); });
  repeat();
  repeat();
  assert.equal(reads, 2);
  gate.resolve();
  await setImmediate();
  repeat();
  assert.equal(reads, 3);
  await setImmediate();
  assert.equal(f.frames(OFFER).length, 1);
  f.change = ++version;
  repeat();
  await setImmediate();
  assert.equal(reads, 4);
  assert.equal(f.frames(OFFER).length, 2);
  assert.equal(f.frames(CANCEL)[0].id, f.frames(OFFER)[0].id);
});

test('denied keyboard reads send the remote shortcut only without a new phone copy', async t => {
  for (const platform of ['darwin', 'win32']) {
    const f = await desktop(t, { change: 9 });
    const board = {
      getChangeCount: () => f.change,
      async getData() { throw Error('grant denied'); },
    };
    const { desktopPaste } = load('state/DesktopPasteboard.ets', { pasteboard: { getSystemPasteboard: () => board } });
    const press = async () => {
      f.viewer.paste(platform, active => desktopPaste(active, true));
      await setImmediate();
    };
    await press();
    assert.equal(f.messages('input')[0].event.code, 'KeyV');
    assert.deepEqual(f.notices, []);
    f.change++;
    await press();
    assert.equal(f.messages('input').length, 1);
    assert.deepEqual(f.notices, ['pasteButton']);
    assert.deepEqual(f.messages('clipboard'), []);
    assert.deepEqual(f.frames(OFFER), []);
    f.viewer.close('paused');
  }
});

test('a missing image representation is reported without sending a paste key', async t => {
  const f = await desktop(t);
  await f.paste({ ...local(), image: async () => undefined });
  assert.deepEqual(f.notices, ['imageFailed']);
  assert.deepEqual(f.messages('input'), []);
  assert.deepEqual(f.frames(OFFER), []);
});

test('a local copy or clear after OFFER wins during receive, queueing and decode', async t => {
  for (const phase of ['receiving', 'decoding', 'clear', 'unknown']) {
    const f = await desktop(t, { change: 8 });
    const gate = Promise.withResolvers();
    f.writing = gate.promise;
    await f.write(offer(40));
    if (phase === 'receiving') f.change++;
    await f.write(clipFrame(CONTENT, 40, 0, png));
    if (phase === 'decoding') f.change++;
    if (phase === 'clear') f.changed?.();
    if (phase === 'unknown') f.change = 0;
    gate.resolve();
    await setImmediate();
    assert.deepEqual(f.images, [], phase);
    assert.equal(f.changed, undefined);
    f.change = 10;
    await f.write(offer(41), clipFrame(CONTENT, 41, 0, png));
    assert.deepEqual(f.images, [png]);
    assert.deepEqual(f.notices, []);
    f.viewer.close('paused');
  }
});

test('a local copy while another viewer holds the system write queue retires the queued image', async t => {
  const a = await desktop(t), b = await desktop(t, { change: 55 });
  const gate = Promise.withResolvers();
  a.writing = gate.promise;
  await a.write(offer(1), clipFrame(CONTENT, 1, 0, png));
  await b.write(offer(2), clipFrame(CONTENT, 2, 0, png));
  b.change++;
  gate.resolve();
  await setImmediate();
  assert.deepEqual(b.images, []);
});

test('a paste during native cleanup uses the just-written version but not a later copy', async t => {
  const f = await desktop(t, { change: 8 });
  const gate = Promise.withResolvers();
  f.onWrite = async (bytes, current, written) => {
    if (!current()) return;
    f.change++;
    written?.(f.change);
    await gate.promise;
    return f.change;
  };
  await f.write(offer(8), clipFrame(CONTENT, 8, 0, png));
  await f.paste(local(9));
  const keys = f.messages('input');
  f.change++;
  gate.resolve();
  await setImmediate();
  assert.deepEqual(keys.map(m => m.event.code), ['KeyV']);
  assert.deepEqual(f.frames(OFFER), []);
  await f.paste(local(10));
  assert.equal(f.frames(OFFER).length, 1);
});

test('incoming and outgoing pixels share one slot across viewers even after a write timeout', async t => {
  clock(t);
  const a = await desktop(t), b = await desktop(t);
  const gate = Promise.withResolvers(), second = Promise.withResolvers();
  const calls = [];
  a.onWrite = async () => { calls.push('decode'); await gate.promise; calls.push('released'); };
  await a.write(offer(61), clipFrame(CONTENT, 61, 0, png));
  await tick(t, 5001);
  a.viewer.close('paused');
  for (let i = 1; i <= 2; i++) {
    b.viewer.cancelImage();
    await b.paste({ ...local(i), image: async current => {
      calls.push(i);
      await second.promise;
      return local(i).image(current);
    } });
  }
  const before = calls.slice();
  gate.resolve();
  await setImmediate();
  await b.write(offer(62), clipFrame(CONTENT, 62, 0, png));
  const waiting = b.images.length;
  second.resolve();
  await setImmediate();
  assert.deepEqual(before, ['decode']);
  assert.deepEqual(calls, ['decode', 'released', 2]);
  assert.equal(waiting, 0);
  assert.deepEqual(b.images, [png]);
  assert.deepEqual(b.messages('clipboard.target'), []);
});

test('remote text writes are not phone copies when keyboard paste has no grant', async t => {
  const f = await desktop(t, { change: 7 });
  f.textWritten = () => f.change++;
  const send = id => f.send({ type: 'clipboard', id, part: 0, parts: 1, text: 'remote ' + id });
  const denied = () => f.paste({ keyboardDenied: true, shareable: false, text: '' });
  for (const id of [1, 2]) {
    await send(id);
    await denied();
  }
  assert.deepEqual(f.messages('input').map(m => m.event.code), ['KeyV', 'KeyV']);
  assert.deepEqual(f.notices, []);
  f.textWritten = () => { f.change += 2; }; // the user's copy followed setData
  await send(3);
  await denied();
  assert.deepEqual(f.notices, ['pasteButton']);
  assert.equal(f.messages('input').length, 2);
});

test('a system read pending at display selection can only finish as store-only, never as text or a key', async t => {
  for (const data of [local(), { text: 'old', shareable: true }, { keyboardDenied: true }]) {
    const f = await desktop(t);
    const displays = [{ index: 0, id: 11 }, { index: 1, id: 12 }];
    const report = index => f.send({ type: 'displays.changed', activeDisplayIndex: index, displays });
    await report(0);
    const gate = Promise.withResolvers();
    f.viewer.paste('darwin', async current => { await gate.promise; return current() ? data : undefined; });
    f.viewer.selectDisplay(1);
    await report(1);
    gate.resolve();
    await setImmediate();
    assert.deepEqual(f.frames(OFFER).map(x => x.paste), data.image ? [false] : []);
    assert.deepEqual(f.messages('input'), []);
    assert.deepEqual(f.messages('clipboard'), []);
    f.viewer.close('paused');
  }
});

test('a screen going to sleep while waiting for WANT revokes the armed offer and only stores its replacement', async t => {
  clock(t);
  const f = await desktop(t);
  await f.paste();
  const [first] = f.frames(OFFER);
  await f.send({ type: 'notice', code: 'display_asleep' });
  await f.write(clipFrame(WANT, first.id));
  await tick(t, 350);
  assert.deepEqual(f.frames(CONTENT), []);
  assert.deepEqual(f.frames(CANCEL).map(x => x.id), [first.id]);
  const next = f.frames(OFFER)[1];
  assert.notEqual(next.id, first.id);
  assert.equal(next.paste, false);
  await f.write(clipFrame(WANT, next.id));
  await tick(t, 350);
  assert.deepEqual(f.frames(CONTENT).map(x => x.id), [next.id]);
  await f.receipt(next.id, 'stored');
  assert.deepEqual(f.notices, ['stored']);
});

test('switch control precedes the replacement of an armed offer even with a held key', async t => {
  const f = await desktop(t);
  const displays = [{ index: 0, id: 11 }, { index: 1, id: 12 }];
  await f.send({ type: 'displays.changed', activeDisplayIndex: 0, displays });
  f.viewer.input({ kind: 'key', code: 'KeyA', action: 'down' });
  await f.paste();
  f.viewer.selectDisplay(1);
  await setImmediate();
  const [first, replacement] = f.frames(OFFER);
  assert.equal(replacement.paste, false);
  assert.deepEqual(f.frames(CANCEL).map(x => x.id), [first.id]);
  const [selection] = f.messages('session.selectDisplay');
  assert.ok(selection && f.log.indexOf(selection) < f.log.indexOf(replacement));
});

test('a last fragment waiting for credit can still become store-only on a screen change', async t => {
  clock(t);
  const f = await desktop(t);
  const bytes = new Uint8Array(35000);
  bytes.set(png);
  f.blockCredit = true;
  await f.paste(local(1, bytes));
  const [first] = f.frames(OFFER);
  await f.write(clipFrame(WANT, first.id));
  for (let i = 0; i < 6; i++) await tick(t, 310);
  assert.equal(f.frames(CONTENT).length, 4);
  await f.send({ type: 'notice', code: 'no_active_display' });
  f.blockCredit = false;
  f.clip.consume(f.debt);
  await setImmediate();
  const next = f.frames(OFFER)[1];
  assert.equal(next?.paste, false);
  await f.write(clipFrame(WANT, next.id));
  for (let i = 0; i < 6; i++) await tick(t, 310);
  const parts = f.frames(CONTENT);
  assert.equal(parts.filter(x => x.id === first.id).length, 4);
  assert.deepEqual(Buffer.concat(parts.filter(x => x.id === next.id).map(x => x.data)), Buffer.from(bytes));
});

// Use the actual gesture read and desktop queue. Only the system pasteboard and
// the image decoder are stand-ins. The peer decodes both streams in f.log.
function phonePaste(f, getData) {
  const board = { getChangeCount: () => f.change, getData };
  const { desktopPaste } = load('state/DesktopPasteboard.ets', {
    pasteboard: { MIMETYPE_TEXT_PLAIN: 'text/plain', ShareOption: { CROSSDEVICE: 2 },
      getSystemPasteboard: () => board },
    readDesktopImage: (_, current) => local(f.change).image(current),
  });
  return () => f.viewer.paste('darwin', active => desktopPaste(active, false));
}

function copyData(text, records = []) {
  return {
    getProperty: () => ({ shareOption: 2 }), hasType: type => type === 'text/plain',
    getPrimaryText: () => text, getRecordCount: () => records.length,
    getRecord: i => ({ getValidTypes: () => ['text/plain'], getData: records[i] }),
  };
}

test('a new copy starts its own read at 150 ms and the peer receives A, B, here in order', async t => {
  clock(t);
  for (const first of ['A', 'failed', 'image']) {
    const f = await desktop(t, { change: 7 });
    const gate = Promise.withResolvers();
    const reads = [];
    const paste = phonePaste(f, async () => {
      reads.push(f.change);
      if (f.change === 8) return copyData('B');
      await gate.promise;
      if (first === 'failed') throw Error('unavailable');
      return copyData(first === 'A' ? 'A' : '');
    });
    paste();
    await tick(t, 150);
    f.change = 8;
    paste();
    f.viewer.input(typing);
    await tick(t, 100);
    assert.deepEqual(f.messages('input'), []);
    assert.deepEqual(f.messages('clipboard'), []);
    gate.resolve();
    await setImmediate();
    assert.deepEqual(reads, [7, 8], first);
    const order = f.log.filter(m => m.type === 'clipboard' || m.type === 'input').map(m => m.text ?? m.event.text);
    assert.deepEqual(order, first === 'A' ? ['A', 'B', 'here'] : ['B', 'here'], first);
    assert.deepEqual(f.frames(OFFER), []);
    assert.deepEqual(f.notices, first === 'A' ? [] : ['readFailed']);
    f.viewer.close('paused');
  }
});

test('two presses of a pending text copy preserve both pastes with independent board reads', async t => {
  const f = await desktop(t, { change: 7 });
  const gate = Promise.withResolvers();
  let reads = 0;
  const paste = phonePaste(f, async () => { reads++; await gate.promise; return copyData('same'); });
  paste();
  paste();
  gate.resolve();
  await setImmediate();
  assert.equal(reads, 2);
  assert.deepEqual(f.messages('clipboard').map(m => m.text), ['same']);
  assert.deepEqual(f.messages('input').map(m => m.event.code), ['KeyV']);
});

test('an image copied during an earlier read supersedes the old picture but follows old text', async t => {
  for (const first of ['', 'first']) {
    const f = await desktop(t, { change: 7 });
    const gate = Promise.withResolvers();
    let reads = 0;
    const paste = phonePaste(f, async () => {
      if (++reads === 1) { await gate.promise; return copyData(first); }
      return copyData('');
    });
    paste();
    f.change++;
    paste();
    paste();
    gate.resolve();
    await setImmediate();
    assert.equal(reads, 3);
    assert.deepEqual(f.messages('clipboard').map(m => m.text), first ? [first] : []);
    assert.equal(f.frames(OFFER).length, 1, first);
    assert.equal(f.frames(OFFER)[0].paste, true);
    f.viewer.close('paused');
  }
});

for (const late of ['empty', 'text', 'reject', 'cancel']) {
  test('a delayed alternate text releases all 142 inputs at 300 ms with a late ' + late, async t => {
    clock(t);
    const f = await desktop(t, { change: 7 });
    const gate = Promise.withResolvers();
    let lookups = 0;
    const paste = phonePaste(f, async () => copyData('', [type => {
      assert.equal(type, 'text/plain');
      lookups++;
      return gate.promise;
    }]));
    paste();
    await setImmediate();
    assert.equal(lookups, 1);
    const expected = [];
    function input(event) {
      expected.push(event);
      f.viewer.input(event);
    }
    input(click);
    input(move);
    let atDeadline;
    for (let i = 0; i < 70; i++) {
      input({ kind: 'key', code: 'KeyA', action: 'down' });
      input({ kind: 'key', code: 'KeyA', action: 'up' });
      if (i === 2) {
        await tick(t, 59);
        assert.deepEqual(f.frames(OFFER), []);
        await tick(t, 1);
        atDeadline = f.messages('input').map(m => m.event);
        if (late === 'cancel') f.viewer.cancelImage();
        await tick(t, 60);
      } else await tick(t, 120);
    }
    assert.equal(f.state.phase, 'live');
    assert.equal(expected.length, 142);
    assert.equal(f.messages('input').length, 142);
    assert.deepEqual(atDeadline, expected.slice(0, 8));
    assert.deepEqual(f.frames(OFFER).map(frame => frame.paste), [false]);
    assert.deepEqual(f.messages('input').map(m => m.event), expected);
    if (late === 'reject') gate.reject(Error('expired'));
    else gate.resolve(late === 'empty' ? '' : 'too late');
    await setImmediate();
    const [frame] = f.frames(OFFER);
    await f.write(clipFrame(WANT, frame.id));
    await tick(t, 10);
    assert.equal(f.frames(CONTENT).length, late === 'cancel' ? 0 : 1);
    assert.deepEqual(f.messages('input').map(m => m.event), expected);
    assert.deepEqual(f.messages('clipboard'), []);
    assert.deepEqual(f.notices, []);
    assert.equal(f.frames(OFFER).length, 1);
  });
}

test('all alternate records share one 300 ms budget and timely text still wins', async t => {
  clock(t);
  for (const timely of [true, false]) {
    const f = await desktop(t, { change: 9 });
    const a = Promise.withResolvers(), b = Promise.withResolvers();
    let second = false;
    phonePaste(f, async () => copyData('', [() => a.promise, () => {
      second = true;
      return b.promise;
    }]))();
    await setImmediate();
    f.viewer.input(click);
    await tick(t, 240);
    a.resolve('');
    await setImmediate();
    assert.equal(second, true);
    await tick(t, 59);
    assert.deepEqual(f.frames(OFFER), []);
    if (timely) {
      b.resolve('notes');
      await setImmediate();
    }
    await tick(t, 1);
    assert.deepEqual(f.messages('clipboard').map(m => m.text), timely ? ['notes'] : []);
    assert.deepEqual(f.frames(OFFER).map(m => m.paste), timely ? [] : [false]);
    assert.deepEqual(f.messages('input').map(m => m.event), [click]);
    b.resolve('late');
    await setImmediate();
    f.viewer.close('paused');
  }
});

// Bind the real page callbacks to the viewer above and let ArkUI's blur and
// foreground watchers run through the same release path as on the device.
function focusActions(f, getData, trackpad = false, platform = 'darwin', videoSize = { width: 320, height: 240 }) {
  let props, toolbar, keys;
  const board = { getChangeCount: () => f.change, getData };
  const pasteboard = { getSystemPasteboard: () => board, ShareOption: { CROSSDEVICE: 2 },
    MIMETYPE_TEXT_PLAIN: 'text/plain' };
  const decoded = [];
  const { desktopPaste } = load('state/DesktopPasteboard.ets', {
    pasteboard, readDesktopImage(data, current) {
      const bytes = data.bytes ?? png;
      decoded.push(bytes.length);
      return local(f.change, bytes).image(current);
    },
  });
  const KeyType = { Down: 0, Up: 1, CANCEL: 3 };
  const rdStrings = load('yuyu/RemoteDesktopStrings.ets');
  const shortcutStrings = load('yuyu/DesktopShortcutStrings.ets', { ...kit, ...rdStrings });
  const { RemoteDesktopPanel } = load('components/RemoteDesktopPanel.ets', {
    ...kit, pasteboard, desktopPaste, PasteButtonOnClickResult: { SUCCESS: 1 },
    ...rdStrings, ...shortcutStrings, showAppToast: text => f.notices.push(text),
  });
  const panel = Object.assign(Object.create(RemoteDesktopPanel.struct.prototype), {
    open: true, live: true, control: true, language: 'en', canPasteImage: f.state.canPasteImage,
  });
  const { DesktopStage } = load('pages/RemoteDesktopPage.ets', {
    ...kit, ...toolbarInput, ...keyboard, ...layout, harmonyKeyCodeToW3C, KeyType, desktopPaste, overlaps: () => false,
    RemoteDesktopCanvas: values => { props = values; },
    RemoteDesktopKeyRow: values => { keys = values; }, $stickyRevision: 0,
    RemoteDesktopControls: values => { toolbar = values; },
    RemoteDesktopPanel: values => { panel.onPaste = values.onPaste; panel.onInput = values.onInput; },
  });
  const stage = Object.assign(Object.create(DesktopStage.struct.prototype), {
    viewer: f.viewer, info: f.state, visible: true, foreground: true, inactive: false,
    security: { locked: false }, preview: null, sticky: new RemoteDesktopStickyModifiers(), stickyRevision: 0,
    chrome: true, areaWidth: 320, areaHeight: 240, fullHeight: 240, bottom: 0, side: 0,
    plan: { free: { x: 0, y: 0, width: 320, height: 240 }, panel: {} },
    mouseDevices: { start() {}, stop() {}, detected() {} },
    choices: {}, shortcutItems: [], shortcutOS: kit.shortcutOS(platform),
    trackpad, store: { hostById: () => ({ platform, name: 'desktop' }), hostOnline: () => false, onHostConnectionChange: () => () => {} }, buttons: () => false,
    connection() {}, facts() {}, holder() {}, canSpeak() {}, nodeRows() {}, regions: {},
    Notices() {}, latencyWords: () => '', videoSize,
  });
  textOn(stage);
  stage.Panel();
  const { RemoteDesktopCanvas } = load('components/RemoteDesktopCanvas.ets', {
    ...pointer, RemoteDesktopGestures, KeyType,
    DesktopMouseCursor: class { update() { return true; } restore() {} },
  });
  const canvas = open(RemoteDesktopCanvas, { ...props, getUIContext: () => ({ animateTo: (_, change) => change() }) });
  const controls = all(canvas, 'Stack')[0];
  controls.onAreaChange[0]({}, { width: 320, height: 240 });
  const hardware = (keyCode, type, metaKey = 0, ctrl = false) => controls.onKeyEvent[0]({
    keyCode, type, metaKey, getModifierKeyState: ([name]) => ctrl && name === 'Ctrl',
  });
  return {
    decoded, blur: controls.onBlur[0],
    cancelKey: code => hardware(code, KeyType.CANCEL),
    external(entry) {
      this.mouse('Move');
      this.keyboard('after');
      textOn(stage);
      const { RemoteDesktopKeyRow } = load('components/RemoteDesktopKeyRow.ets', {
        ...keyboard, ...toolbarInput, ...layout, ...load('yuyu/RemoteDesktopStrings.ets'),
        harmonyKeyCodeToW3C, KeyType, RemoteDesktopStickyModifiers, DesktopTyping,
      });
      const row = open(RemoteDesktopKeyRow, { ...keys, language: 'en', palette: {},
        getUIContext: () => ({ getFocusController: () => ({ requestFocus() {} }) }) });
      const field = all(row, 'TextInput')[0];
      const key = (code, down, flags) => {
        const event = { keyCode: code, type: down ? KeyType.Down : KeyType.Up, metaKey: Number(flags.includes('Meta')),
          getModifierKeyState: ([name]) => flags.includes(name) };
        if (!stage.ime) return controls.onKeyEvent[0](event);
        const taken = field.onKeyEvent[0](event);
        if (!taken && down && !flags.length) field.onWillInsert[0]({ insertValue: code === 2038 ? 'v' : 'a' });
        return taken;
      };
      return {
        mod(name, lock = false) {
          const button = all(row, 'Stack').find(s => s.accessibilityText?.[0].trim() === toolbarInput.toolbarModifier(platform, name));
          button.onClick[0]();
          if (lock) button.onClick[0]();
        },
        ready(destination = entry) {
          if (destination === 'canvas') {
            keys.onClose();
            canvas.imeOpen = stage.ime;
            all(canvas, 'Stack');
          }
        },
        sticky: stage.sticky,
        v: (down, ...flags) => key(2038, down, flags),
        a() { key(2017, true, []); key(2017, false, []); },
        tab() {
          if (stage.ime) return all(row, 'Stack').find(s => s.accessibilityText?.[0] === 'Tab').onClick[0]();
          for (const down of [true, false]) key(2049, down, []);
        },
      };
    },
    finger(down, point = { x: 80, y: 100 }) {
      stage.gestures.touch(down ? [point] : [], down, point);
    },
    click(kind) {
      if (kind === 'button') {
        toolbar.onPress('left', true);
        toolbar.onPress('left', false);
      } else {
        this.finger(true);
        this.finger(false);
      }
    },
    ctrlV() {
      hardware(2072, KeyType.Down, 0, true);
      hardware(2038, KeyType.Down, 0, true);
      hardware(2038, KeyType.Up, 0, true);
      hardware(2072, KeyType.Up);
    },
    tap: () => panel.pasteResult(1),
    macro: code => panel.onInput(toolbarInput.toolbarMacro(platform, code)),
    shortcut() {
      assert.equal(hardware(2038, KeyType.Down, 1), true);
      hardware(2038, KeyType.Up, 1);
    },
    key: (down, code = 2017) => hardware(code, down ? KeyType.Down : KeyType.Up),
    mouse: (action, button = 'Left') => controls.onMouse[0]({
      action: 'MouseAction.' + action, x: 160, y: 120, button: 'MouseButton.' + button,
    }),
    keyboard(order) {
      toolbar.onKeyboard();
      if (order === 'before') controls.onBlur[0]();
      const render = () => {
        canvas.imeOpen = stage.ime;
        all(canvas, 'Stack');
      };
      if (order === 'before') return render;
      render();
      if (order === 'after') controls.onBlur[0]();
    },
    inactive() {
      stage.inactive = true;
      stage.checkVisibility();
      stage.inactive = false;
      stage.checkVisibility();
    },
    release() { stage.release(); },
    background() {
      stage.foreground = false;
      stage.video = { close() {} };
      stage.checkVisibility();
    },
  };
}

for (const kind of ['button', 'direct', 'pointer']) {
  test(`a ${kind} tap precedes a clipboard read, its target and the next click row`, async t => {
    clock(t);
    for (const counts of [false, true]) {
      for (const entry of ['shortcut', 'ctrlV', 'tap']) {
        const capabilities = counts ? ['clipboard.image', 'input.clicks'] : ['clipboard.image'];
        const f = await desktop(t, { capabilities, change: 7 });
        const image = entry !== 'ctrlV';
        const ui = focusActions(f, async () => copyData(image ? '' : 'words'), kind === 'pointer');
        ui.click(kind);
        await tick(t, 50);
        ui[entry]();
        await setImmediate();
        const buttons = () => f.messages('input').filter(m => m.event.kind === 'mouseButton');
        const first = buttons()[0];
        assert.ok(first, entry);
        assert.equal(first.event.modifiers?.length ?? 0, 0);
        const target = f.messages(image ? 'clipboard.target' : 'clipboard')[0];
        assert.ok(f.log.indexOf(first) < f.log.indexOf(target), entry);
        if (image) {
          const [offer] = f.frames(OFFER);
          assert.equal(offer.paste, true);
          await f.write(clipFrame(WANT, offer.id));
          await f.draw(19000);
          await tick(t, 10);
          assert.equal(f.frames(CONTENT).length, 1);
        } else {
          assert.equal(target.text, 'words');
          assert.ok(f.log.indexOf(first) < f.log.indexOf(f.messages('input').find(m => m.event.code === 'MetaLeft')));
        }
        await tick(t, 50);
        ui.click(kind);
        await tick(t, 350);
        const pair = counts && kind === 'button' ? [['down', 1], ['up', 1]] : [['click', counts ? 1 : undefined]];
        assert.deepEqual(buttons().map(m => [m.event.action, m.event.clicks]), [...pair, ...pair], entry);
        f.viewer.close('paused');
      }
    }
  });

  test(`without images a ${kind} tap still precedes physical Ctrl+V`, async t => {
    clock(t);
    const f = await desktop(t, { capabilities: [] });
    let reads = 0;
    const ui = focusActions(f, async () => { reads++; return copyData('unused'); }, kind === 'pointer');
    ui.click(kind);
    await tick(t, 50);
    ui.ctrlV();
    await tick(t, 350);
    assert.equal(reads, 0);
    const actions = f.messages('input').map(m => m.event).filter(e => e.action);
    assert.deepEqual(actions.map(e => e.code ?? e.action), ['click', 'MetaLeft', 'KeyV', 'KeyV', 'MetaLeft']);
  });
}

for (const kind of ['button', 'direct', 'pointer']) {
  for (const phase of ['read', 'offer']) {
    test(`a deferred ${kind} tap disarms a paste during ${phase} before the click is sent`, async t => {
      clock(t);
      for (const pluginVersion of ['1.2.0', '1.0.0']) {
        for (const delay of [20, 360]) {
          const f = await desktop(t, { pluginVersion, change: 7 });
          const gate = Promise.withResolvers();
          const ui = focusActions(f, () => gate.promise, kind === 'pointer');
          ui.shortcut();
          if (phase === 'offer') gate.resolve(copyData(''));
          await tick(t, 32);
          const original = f.frames(OFFER)[0];
          assert.equal(original?.paste, phase === 'offer' ? true : undefined);
          const target = f.viewer.images.target;
          ui.click(kind);
          await tick(t, delay);
          const buttons = () => f.messages('input').map(m => m.event).filter(e => e.kind === 'mouseButton');
          // An unfinished read still owns the wire after the click timer fires.
          assert.equal(buttons().length, original && delay === 360 ? 1 : 0);
          if (original) await f.write(clipFrame(WANT, original.id));
          else gate.resolve(copyData(''));
          await setImmediate();
          assert.deepEqual(f.frames(OFFER).map(m => m.paste), original ? [true, false] : [false]);
          assert.deepEqual(f.frames(CANCEL).map(m => m.id), original ? [original.id] : []);
          const stored = f.frames(OFFER).at(-1);
          await f.write(clipFrame(WANT, stored.id));
          await f.draw(19000);
          await tick(t, 10);
          assert.deepEqual(f.frames(CONTENT).map(m => [m.id, m.data]), [[stored.id, png]]);
          await tick(t, 350);
          assert.deepEqual(buttons().map(e => e.action), ['click']);
          assert.equal(f.viewer.images.target, target + 1);
          assert.equal(f.messages('input.releaseAll').length, 0);
          f.viewer.close('paused');
        }
      }
    });
  }

  test(`a deferred ${kind} tap preserves earlier text, even after the click timeout`, async t => {
    clock(t);
    for (const delay of [20, 360]) {
      const f = await desktop(t, { change: 7 });
      const gate = Promise.withResolvers();
      const ui = focusActions(f, () => gate.promise, kind === 'pointer');
      ui.tap();
      await tick(t, 32);
      ui.click(kind);
      await tick(t, delay);
      gate.resolve(copyData('first'));
      await setImmediate();
      await tick(t, 350);
      assert.deepEqual(f.log.map(m => m.text ?? m.event?.action).filter(Boolean), ['first', 'click']);
      f.viewer.close('paused');
    }
  });
}

for (const platform of ['darwin', 'win32']) for (const entry of ['canvas', 'row']) {
  test(`bare V with the non-primary screen modifier leaves the clipboard alone on ${platform} ${entry}`, async t => {
    const f = await desktop(t, { change: 7 });
    let reads = 0;
    const ui = focusActions(f, async () => { ++reads; return copyData(''); }, false, platform);
    const keys = ui.external(entry);
    const other = platform === 'darwin' ? 'ctrl' : 'meta';
    keys.mod(other);
    keys.ready();
    keys.v(true);
    keys.v(false);
    await setImmediate();
    assert.equal(reads, 0);
    assert.deepEqual(f.frames(OFFER), []);
    assert.deepEqual(f.messages('clipboard.target'), []);
    const v = f.messages('input').map(m => m.event).find(e => e.code === 'KeyV');
    assert.deepEqual(v?.modifiers, [other]);
    keys.mod(platform === 'darwin' ? 'meta' : 'ctrl');
    keys.v(true);
    keys.v(false);
    await setImmediate();
    assert.equal(reads, 1);
    assert.deepEqual(f.frames(OFFER).map(m => m.paste), [true]);
  });
}

for (const kind of ['direct', 'pointer', 'button']) {
  test(`alternate text cannot land after a deferred ${kind} tap and Tab`, async t => {
    clock(t);
    for (const delay of [180, 299, 301, 500]) {
      const f = await desktop(t, { change: 7 });
      const gate = Promise.withResolvers();
      let reads = 0;
      const ui = focusActions(f, async () => copyData('', [() => { reads++; return gate.promise; }]), kind === 'pointer');
      ui.tap();
      await setImmediate();
      assert.equal(reads, 1);
      await tick(t, 10);
      ui.click(kind);
      await tick(t, 50);
      ui.key(true, 2049);
      ui.key(false, 2049);
      await tick(t, delay - 60);
      gate.resolve('old destination');
      await setImmediate();
      await tick(t, 501);
      const wire = f.log.filter(m => m.type === 'clipboard' || m.type === 'input' && m.event.kind !== 'mouseMove');
      assert.deepEqual(f.messages('clipboard').map(m => m.text), delay < 300 ? ['old destination'] : []);
      if (delay < 300) assert.equal(wire[0].text, 'old destination');
      assert.equal(wire.filter(m => m.event?.action === 'click').length, 1);
      assert.deepEqual(wire.filter(m => m.event?.code === 'Tab').map(m => m.event.action), ['down', 'up']);
      assert.ok(f.frames(OFFER).every(m => !m.paste));
      f.viewer.close('paused');
    }
  });
}

for (const why of ['timeout', 'new copy', 'rejected']) {
  test(`an obsolete image write preserves the following text pastes on ${why}`, async t => {
    clock(t);
    const f = await desktop(t, { change: 7 });
    const stale = Promise.withResolvers(), read = Promise.withResolvers();
    f.writing = stale.promise;
    await f.write(offer(40), clipFrame(CONTENT, 40, 0, png));
    f.viewer.paste('darwin', () => read.promise);
    await f.paste({ text: 'second', shareable: true });
    if (why === 'new copy') ++f.change;
    if (why === 'timeout') await tick(t, 5001);
    if (why === 'rejected') stale.reject(new Error('write failed'));
    else stale.resolve();
    await setImmediate();
    assert.deepEqual(f.images, []);
    assert.deepEqual(f.messages('clipboard'), []);
    read.resolve({ text: 'first', shareable: true });
    await setImmediate();
    assert.deepEqual(f.messages('clipboard').map(m => m.text), ['first', 'second']);
  });
}

test('an obsolete image write timeout leaves the queued computer text on the phone', async t => {
  clock(t);
  const f = await desktop(t, { change: 7 });
  const stale = Promise.withResolvers();
  f.writing = stale.promise;
  await f.write(offer(40), clipFrame(CONTENT, 40, 0, png));
  await f.send({ type: 'clipboard', id: 42, part: 0, parts: 1, text: 'newer' });
  assert.deepEqual(f.texts, []);
  await tick(t, 5001);
  assert.deepEqual(f.texts, ['newer']);
  stale.resolve();
  await setImmediate();
  assert.deepEqual(f.images, []);
  assert.deepEqual(f.texts, ['newer']);
});

test('an obsolete image read timeout preserves a queued text paste', async t => {
  clock(t);
  const f = await desktop(t, { change: 7 });
  const late = Promise.withResolvers();
  f.viewer.paste('darwin', () => late.promise);
  await tick(t, 150);
  await f.paste({ text: 'newer', shareable: true });
  assert.deepEqual(f.messages('clipboard'), []);
  await tick(t, 9851);
  late.resolve(local(7));
  await setImmediate();
  assert.deepEqual(f.messages('clipboard').map(m => m.text), ['newer']);
  assert.deepEqual(f.frames(OFFER), []);
});

test('direct taps on the letterbox bars leave an announced image armed', async t => {
  clock(t);
  const f = await desktop(t, { change: 7 });
  const ui = focusActions(f, async () => copyData(''), false, 'darwin', { width: 1600, height: 900 });
  ui.shortcut();
  await setImmediate();
  const [item] = f.frames(OFFER);
  assert.equal(item.paste, true);
  for (const y of [10, 230]) {
    ui.finger(true, { x: 80, y });
    ui.finger(false, { x: 80, y });
    await tick(t, 500);
  }
  await f.write(clipFrame(WANT, item.id));
  await tick(t, 350);
  assert.deepEqual(f.messages('input'), []);
  assert.deepEqual(f.frames(CANCEL), []);
  assert.equal(f.frames(OFFER).length, 1);
  assert.deepEqual(f.frames(CONTENT).map(m => m.id), [item.id]);
  await f.receipt(item.id);
});

test('motion alone preserves a paste during a read and while waiting for WANT', async t => {
  clock(t);
  const f = await desktop(t, { change: 7 });
  const gate = Promise.withResolvers();
  const ui = focusActions(f, () => gate.promise);
  ui.shortcut();
  await tick(t, 32);
  ui.mouse('Move');
  gate.resolve(copyData(''));
  await setImmediate();
  const [image] = f.frames(OFFER);
  ui.mouse('Move');
  await f.write(clipFrame(WANT, image.id));
  await tick(t, 350);
  assert.deepEqual(f.frames(OFFER).map(m => m.paste), [true]);
  assert.deepEqual(f.frames(CANCEL), []);
  assert.deepEqual(f.frames(CONTENT).map(m => m.id), [image.id]);
});

for (const platform of ['darwin', 'win32']) {
  const primary = platform === 'darwin' ? 'meta' : 'ctrl';
  const physical = platform === 'darwin' ? 'Meta' : 'Ctrl';
  for (const entry of ['canvas', 'row']) {
    test(`${entry} finishes the pending tap before reading sticky V modifiers on ${platform}`, async t => {
      clock(t);
      for (const kind of ['direct', 'pointer', 'button']) {
        for (const name of [primary, 'shift']) {
          for (const locked of [false, true]) {
            const f = await desktop(t, { change: 7 });
            let reads = 0;
            const ui = focusActions(f, async () => { reads++; return copyData('words'); }, kind === 'pointer', platform);
            const keys = ui.external(entry);
            keys.mod(name, locked);
            keys.ready();
            ui.click(kind);
            await tick(t, 50);
            keys.v(true, ...(name === 'shift' ? [physical] : []));
            keys.v(false);
            const paste = name === 'shift' ? !locked : locked;
            assert.equal(reads, Number(paste), kind + ' ' + name + ' locked=' + locked);
            await setImmediate();
            await tick(t, 350);
            const sent = f.messages('input').map(m => m.event).filter(e => e.kind !== 'mouseMove');
            assert.deepEqual(sent.filter(e => e.kind === 'mouseButton').map(e => [e.action, e.modifiers]),
              [['click', [name]]]);
            assert.equal(sent[0].kind, 'mouseButton');
            assert.equal(keys.sticky.modeOf(name), locked ? 'locked' : 'off');
            if (paste) {
              assert.deepEqual(f.messages('clipboard').map(m => m.text), ['words']);
              assert.equal(sent.length, 1);
            } else if (locked) {
              assert.deepEqual(sent[1].modifiers.slice().sort(), [primary, name].sort());
            } else {
              assert.ok(sent[1].text === 'v' || (sent[1].code === 'KeyV' && !sent[1].modifiers?.length));
            }
            f.viewer.close('paused');
          }
        }
      }
    });

    test(`${entry} combines physical and on-screen modifiers before paste on ${platform}`, async t => {
      for (const mod of ['shift', 'alt', 'ctrl', 'meta', 'locked shift', 'locked primary']) {
        const f = await desktop(t, { change: 7 });
        let reads = 0;
        const ui = focusActions(f, async () => { reads++; return copyData('words'); }, false, platform);
        const keys = ui.external(entry);
        const locked = mod.startsWith('locked');
        const name = mod === 'locked primary' ? primary : mod === 'locked shift' ? 'shift' : mod;
        keys.mod(name, locked);
        keys.ready();
        assert.equal(keys.sticky.modeOf(name), locked ? 'locked' : 'one-shot');
        keys.v(true, physical);
        keys.v(true, physical);
        keys.v(false);
        keys.a();
        await setImmediate();
        const plain = name === primary;
        assert.equal(reads, plain ? 1 : 0, mod);
        assert.deepEqual(f.messages('clipboard').map(m => m.text), plain ? ['words'] : []);
        const inputs = f.messages('input').map(m => m.event).filter(e => e.action !== 'up');
        const v = inputs.find(e => e.code === 'KeyV');
        if (plain) assert.equal(v, undefined);
        else assert.deepEqual(v?.modifiers?.slice().sort(), [primary, name].sort(), mod);
        const a = inputs.find(e => e.code === 'KeyA' || e.text === 'a');
        assert.ok(a);
        assert.deepEqual(a.modifiers ?? [], locked ? [name] : [], mod);
        assert.equal(keys.sticky.modeOf(name), locked ? 'locked' : 'off');
        f.viewer.close('paused');
      }
    });

    test(`${entry} consumes a one-shot only on the intercepted V down on ${platform}`, async t => {
      const f = await desktop(t, { change: 7 });
      let reads = 0;
      const ui = focusActions(f, async () => { reads++; return copyData('words'); }, false, platform);
      const keys = ui.external(entry);
      keys.mod(primary);
      keys.ready();
      keys.v(true);
      assert.equal(reads, 1);
      assert.equal(keys.sticky.modeOf(primary), 'off');
      keys.sticky.tap('alt', Date.now());
      keys.v(true);
      keys.v(false);
      assert.equal(keys.sticky.modeOf('alt'), 'one-shot');
      keys.a();
      await setImmediate();
      assert.equal(reads, 1);
      const inputs = f.messages('input').map(m => m.event);
      assert.ok(!inputs.some(e => e.code === 'KeyV' || e.text === 'v'));
      assert.deepEqual(inputs.find(e => e.code === 'KeyA').modifiers, ['alt']);
    });
  }
}

for (const kind of ['button', 'direct', 'pointer']) {
  test(`a ${kind} tap keeps its one-shot and precedes A, Tab and the paste shortcut that follow`, async t => {
    clock(t);
    for (const entry of ['canvas', 'row']) {
      for (const next of ['a', 'tab', 'paste']) {
        const f = await desktop(t, { capabilities: [] });
        const ui = focusActions(f, async () => copyData('unused'), kind === 'pointer');
        const keys = ui.external(entry);
        keys.mod('ctrl');
        keys.ready();
        ui.click(kind);
        await tick(t, 50);
        if (next === 'paste') ui.macro('KeyV');
        else keys[next]();
        await tick(t, 350);
        const sent = f.messages('input').map(m => m.event).filter(e => e.text || (e.action && e.action !== 'up'));
        const context = entry + ' ' + next;
        assert.deepEqual(sent.map(e => e.text ?? e.code ?? e.action),
          ['click', next === 'a' ? (entry === 'row' ? 'a' : 'KeyA') : next === 'tab' ? 'Tab' : 'KeyV'], context);
        assert.deepEqual(sent[0].modifiers, ['ctrl'], context);
        assert.deepEqual(sent[1].modifiers ?? [], next === 'paste' ? ['meta'] : [], context);
        assert.equal(keys.sticky.modeOf('ctrl'), 'off');
        f.viewer.close('paused');
      }
    }
  });
}

for (const capabilities of [[], ['clipboard.image']]) {
  test('a held V repeats with the modifiers it went down with, images=' + capabilities.length, async t => {
    for (const [name, ...flags] of [['shift', 'Meta'], ['alt', 'Meta'], ['shift']]) {
      const f = await desktop(t, { capabilities, change: 7 });
      let reads = 0;
      const ui = focusActions(f, async () => { reads++; return copyData('unused'); });
      const keys = ui.external('canvas');
      keys.mod(name);
      keys.ready();
      keys.v(true, ...flags);
      keys.v(true, ...flags);
      assert.equal(keys.sticky.modeOf(name), 'off');
      keys.sticky.tap('ctrl', Date.now());
      keys.v(true, ...flags);
      assert.equal(keys.sticky.modeOf('ctrl'), 'one-shot', 'a repeat takes nothing tapped since');
      keys.v(false, ...flags);
      keys.a();
      keys.v(true);
      keys.v(false);
      await setImmediate();
      assert.equal(reads, 0);
      const down = f.messages('input').map(m => m.event).filter(e => e.action === 'down');
      const held = [name, ...(flags.length ? ['meta'] : [])];
      assert.deepEqual(down.map(e => [e.code, e.modifiers ?? []]),
        [['KeyV', held], ['KeyV', held], ['KeyV', held], ['KeyA', ['ctrl']], ['KeyV', []]]);
      f.viewer.close('paused');
    }
  });
}

test('a key released by a lost focus takes the next one-shot as a new press', async t => {
  const f = await desktop(t, { capabilities: [] });
  const ui = focusActions(f, async () => copyData('unused'));
  const keys = ui.external('canvas');
  keys.mod('shift');
  keys.ready();
  keys.v(true, 'Meta');
  ui.blur();
  keys.v(false);
  keys.sticky.tap('alt', Date.now());
  keys.v(true, 'Meta');
  keys.v(false, 'Meta');
  await setImmediate();
  const down = f.messages('input').map(m => m.event).filter(e => e.action === 'down');
  assert.deepEqual(down.map(e => e.modifiers), [['shift', 'meta'], ['alt', 'meta']]);
  assert.equal(keys.sticky.modeOf('alt'), 'off');
});

test('without images a tap still consumes its one-shot before a bare V', async t => {
  clock(t);
  for (const entry of ['canvas', 'row']) {
    const f = await desktop(t, { capabilities: [] });
    let reads = 0;
    const ui = focusActions(f, async () => { reads++; return copyData('unused'); });
    const keys = ui.external(entry);
    keys.mod('meta');
    keys.ready();
    ui.click('direct');
    await tick(t, 50);
    keys.v(true);
    keys.v(false);
    await tick(t, 350);
    assert.equal(reads, 0);
    const sent = f.messages('input').map(m => m.event).filter(e => e.action || e.text);
    assert.equal(sent[0].action, 'click');
    assert.deepEqual(sent[0].modifiers, ['meta']);
    assert.ok(sent[1].text === 'v' || (sent[1].code === 'KeyV' && !sent[1].modifiers?.length));
    f.viewer.close('paused');
  }
});

for (const counts of [false, true]) {
  for (const action of ['Ctrl+V', 'V', 'Shift']) {
    test(`pointer tap stays down across ${action} and starts a new click row (counts=${counts})`, async t => {
      clock(t);
      const capabilities = counts ? ['clipboard.image', 'input.clicks'] : ['clipboard.image'];
      const f = await desktop(t, { change: 7, capabilities });
      const gate = Promise.withResolvers();
      const ui = focusActions(f, () => gate.promise, true);
      const keys = action === 'Shift' ? ui.external('row') : undefined;
      ui.click('pointer');
      await tick(t, 60);
      ui.finger(true);
      await tick(t, 30);
      if (keys) keys.mod('shift');
      else if (action === 'V') ui.shortcut();
      else ui.ctrlV();
      await tick(t, 40);
      ui.finger(false);
      gate.resolve(copyData(''));
      await tick(t, 350);
      const buttons = f.messages('input').map(m => m.event).filter(e => e.kind === 'mouseButton');
      assert.deepEqual(buttons.map(e => e.action), ['click', 'click']);
      assert.deepEqual(buttons.map(e => e.clicks), counts ? [1, 1] : [undefined, undefined]);
      assert.deepEqual(buttons.map(e => e.modifiers ?? []), [[], keys ? ['shift'] : []]);
      assert.deepEqual(f.frames(OFFER).map(m => m.paste), keys ? [] : [false]);
      if (keys) assert.equal(keys.sticky.modeOf('shift'), 'off');
    });
  }
}

for (const event of ['blur', 'inactive', 'other cancel', 'keyboard']) {
  test('only cancelling V ends the held paste after ' + event, async t => {
    clock(t);
    const f = await desktop(t, { change: 7 });
    let reads = 0;
    const ui = focusActions(f, async () => { reads++; return copyData('words'); });
    const keys = ui.external('canvas');
    keys.ready();
    keys.v(true, 'Meta');
    await tick(t, 410);
    assert.equal(reads, 1);
    if (event === 'keyboard') ui.keyboard('after');
    else if (event === 'other cancel') ui.cancelKey(2017);
    else ui[event]();
    keys.v(true, 'Meta');
    assert.equal(reads, 1, 'repeat while V is still held');
    // The old target may receive cancellation after focus has moved to the text field.
    ui.cancelKey(2038);
    if (event === 'keyboard') keys.ready('canvas');
    keys.v(true);
    keys.v(false);
    await setImmediate();
    assert.deepEqual(f.messages('input').filter(m => m.event.code === 'KeyV').map(m => m.event.action),
      ['down', 'up']);
    keys.v(true, 'Meta');
    keys.v(false);
    assert.equal(reads, 2);
  });
}

for (const from of ['canvas', 'row']) {
  for (const held of ['one-shot', 'physical', 'plain']) {
    test(`held V from the ${from} crosses keyboard focus without another read (${held})`, async t => {
      clock(t);
      for (const platform of ['darwin', 'win32']) {
        const f = await desktop(t, { change: 7 });
        let reads = 0;
        const gate = Promise.withResolvers();
        const ui = focusActions(f, async () => ++reads === 1 ? gate.promise : copyData('new'), false, platform);
        const keys = ui.external(from);
        if (held === 'one-shot') keys.mod('shift');
        keys.ready();
        const primary = platform === 'darwin' ? 'Meta' : 'Ctrl';
        const flags = held === 'physical' ? [primary, 'Shift'] : [primary];
        if (held !== 'plain') ui.tap();
        keys.v(true, ...flags);
        assert.equal(reads, 1);
        if (from === 'canvas') ui.keyboard('after');
        else keys.ready('canvas');
        await tick(t, 410);
        const taken = keys.v(true, ...flags);
        const up = keys.v(false);
        gate.resolve(copyData('prior'));
        await setImmediate();
        assert.equal(reads, 1);
        if (from === 'canvas') assert.deepEqual([taken, up], [true, true]);
        assert.ok(!f.messages('clipboard').some(m => m.text === 'new'));
        assert.ok(!f.messages('input').some(m => m.event.code === 'KeyV' && m.event.action === 'press' &&
          m.event.modifiers?.length === 1));
        f.change++;
        keys.v(true, primary);
        keys.v(false);
        await setImmediate();
        assert.equal(reads, 2);
        assert.equal(f.messages('clipboard').at(-1).text, 'new');
        f.viewer.close('paused');
      }
    });
  }
}

test('a modifier lit after a tap belongs to V and never to that tap', async t => {
  clock(t);
  for (const name of ['meta', 'shift']) {
    const f = await desktop(t, { change: 7 });
    let reads = 0;
    const ui = focusActions(f, async () => { reads++; return copyData('words'); });
    const keys = ui.external('row');
    ui.click('direct');
    await tick(t, 30);
    keys.mod(name);
    await tick(t, 20);
    keys.v(true, ...(name === 'shift' ? ['Meta'] : []));
    keys.v(false);
    await setImmediate();
    await tick(t, 350);
    const sent = f.messages('input').map(m => m.event).filter(e => e.action);
    assert.equal(sent[0].action, 'click');
    assert.equal(sent[0].modifiers?.length ?? 0, 0);
    assert.equal(reads, Number(name === 'meta'));
    if (name === 'shift') assert.deepEqual(sent[1].modifiers.slice().sort(), ['meta', 'shift']);
    assert.equal(keys.sticky.modeOf(name), 'off');
    f.viewer.close('paused');
  }
});

test('keys, mouse and text each change the paste target once while sound plays', async t => {
  const f = await desktop(t, { capabilities: ['clipboard.image', 'audio.listen'] });
  const ui = focusActions(f);
  const start = f.viewer.images.target;
  ui.key(true);
  ui.key(false);
  assert.equal(f.viewer.images.target, start + 1);
  ui.mouse('Move');
  await f.sound.write(soundPacket);
  assert.equal(f.viewer.images.target, start + 1);
  ui.mouse('Press');
  ui.mouse('Release');
  assert.equal(f.viewer.images.target, start + 2);
  f.viewer.input(typing);
  assert.equal(f.viewer.images.target, start + 3);
  assert.equal(await f.viewer.sendLiteralText('voice', () => true), true);
  assert.equal(f.viewer.images.target, start + 4);
  ui.background();
  await setImmediate();
  assert.ok(f.sound.closed && f.clip.closed);
  assert.equal(f.changed, undefined);
  assert.equal(f.state.hasPicture, false);
});

for (const entry of ['blur', 'inactive']) {
  for (const phase of ['read', 'convert', 'target', 'want', 'credit']) {
    test('desktop ' + entry + ' disarms an image waiting for ' + phase + ' with and without releaseAll', async t => {
      clock(t);
      for (const pluginVersion of ['1.2.0', '1.0.0']) {
        const f = await desktop(t, { pluginVersion });
        const actions = focusActions(f);
        const gate = Promise.withResolvers();
        const bytes = phase === 'credit' ? new Uint8Array(35000) : png;
        if (phase === 'credit') { bytes.set(png); f.blockCredit = true; }
        if (phase === 'target') f.holdTarget = gate;
        const copy = local(1, bytes);
        let converting = false;
        f.viewer.paste('darwin', async () => {
          if (phase === 'read') await gate.promise;
          return { ...copy, image: async current => {
            converting = true;
            if (phase === 'convert') await gate.promise;
            return copy.image(current);
          } };
        });
        await setImmediate();
        assert.equal(converting, phase !== 'read');
        assert.equal(f.messages('clipboard.target').length, ['target', 'want', 'credit'].includes(phase) ? 1 : 0);
        const old = f.frames(OFFER)[0];
        assert.equal(!!old, phase === 'want' || phase === 'credit');
        if (phase === 'credit') {
          await f.write(clipFrame(WANT, old.id));
          for (let i = 0; i < 6; i++) await tick(t, 310);
          assert.equal(f.frames(CONTENT).length, 4);
        }
        actions[entry]();
        await setImmediate();
        if (phase !== 'target') assert.equal(f.messages('input.releaseAll').length, pluginVersion === '1.2.0' ? 1 : 0);
        gate.resolve();
        if (f.blockCredit) {
          f.blockCredit = false;
          f.clip.consume(f.debt);
        }
        await setImmediate();
        const stored = f.frames(OFFER).at(-1);
        assert.equal(stored.paste, false, pluginVersion);
        assert.equal(f.frames(OFFER).filter(frame => !frame.paste).length, 1);
        if (old) {
          assert.deepEqual(f.frames(CANCEL).map(frame => frame.id), [old.id]);
          assert.notEqual(stored.id, old.id);
          await f.write(clipFrame(WANT, old.id));
        }
        await f.write(clipFrame(WANT, stored.id));
        for (let i = 0; i < 6; i++) await tick(t, 310);
        const parts = f.frames(CONTENT);
        assert.equal(parts.filter(x => x.id !== stored.id).length, phase === 'credit' ? 4 : 0);
        assert.deepEqual(Buffer.concat(parts.filter(x => x.id === stored.id).map(x => x.data)), Buffer.from(bytes));
        await f.receipt(stored.id, 'stored');
        await f.receipt(stored.id, 'stored');
        assert.deepEqual(f.notices, ['stored']);
        f.viewer.close('paused');
      }
    });
  }
}

test('plain key release, pointer motion and releasing held inputs do not count as focus loss', async t => {
  const f = await desktop(t, { pluginVersion: '1.2.0' });
  const actions = focusActions(f);
  const gate = Promise.withResolvers();
  f.viewer.input({ kind: 'key', code: 'KeyA', action: 'down' });
  await f.paste({ ...local(), image: () => gate.promise });
  f.viewer.input({ kind: 'key', code: 'KeyA', action: 'up' });
  f.viewer.input(move);
  actions.release();
  gate.resolve(await local().image(() => true));
  await setImmediate();
  assert.deepEqual(f.frames(OFFER).map(x => x.paste), [true]);
});

test('going to background retires an image instead of offering it again', async t => {
  const f = await desktop(t, { pluginVersion: '1.2.0' });
  const actions = focusActions(f);
  await f.paste();
  actions.background();
  await setImmediate();
  assert.equal(f.messages('clipboard.target').length, 1);
  assert.equal(f.frames(OFFER).length, 1);
  assert.equal(f.clip.closed, true);
});

for (const outcome of ['denied', 'image']) {
  test('reusing a shared image checks the target after a delayed ' + outcome + ' read', async t => {
    clock(t);
    for (const action of ['none', 'move', 'blur', 'inactive']) {
      const f = await desktop(t, { pluginVersion: '1.2.0', change: 4 });
      f.change = 7;
      await f.paste(local(7));
      const [frame] = f.frames(OFFER);
      await f.write(clipFrame(WANT, frame.id));
      await tick(t, 350);
      await f.receipt(frame.id);
      const gate = Promise.withResolvers();
      const ui = focusActions(f, () => gate.promise);
      ui.shortcut();
      await tick(t, 20);
      if (action === 'move') ui.mouse('Move');
      const lost = action === 'blur' || action === 'inactive';
      if (lost) ui[action]();
      await tick(t, 25);
      if (outcome === 'denied') gate.reject(Error('denied'));
      else gate.resolve(copyData(''));
      await setImmediate();
      assert.equal(f.messages('input.releaseAll').length, lost ? 1 : 0);
      const keys = f.messages('input').map(m => m.event).filter(e => e.kind === 'key');
      assert.deepEqual(keys.map(e => e.code), lost ? [] : ['KeyV'], action);
      assert.equal(f.frames(OFFER).length, 1);
      assert.deepEqual(ui.decoded, []);
      f.viewer.close('paused');
    }
  });
}

for (const pluginVersion of ['1.2.0', '1.0.0']) {
  for (const order of ['after', 'before', 'none']) {
    test(`keyboard transfer with blur ${order} drops only unpaired keys behind the paste on ${pluginVersion}`, async t => {
      clock(t);
      for (const hover of [false, true]) {
        for (const held of ['queued', 'pair and repeat', 'sent']) {
          const f = await desktop(t, { pluginVersion, change: 7 });
          const gate = Promise.withResolvers();
          const ui = focusActions(f, async () => copyData('', [() => gate.promise]));
          if (hover) ui.mouse('Move');
          if (held === 'sent') ui.key(true, 2054);
          ui.shortcut();
          await setImmediate();
          await tick(t, 30);
          ui.key(true, 2054);
          if (held === 'pair and repeat') {
            ui.key(false, 2054);
            ui.key(true, 2054);
            ui.key(true, 2054);
          }
          await tick(t, 60);
          const target = f.viewer.images.target;
          const render = ui.keyboard(order);
          await tick(t, 210);
          // The read may finish after blur but before ArkUI propagates imeOpen.
          render?.();
          await setImmediate();
          const keys = f.messages('input').map(m => m.event).filter(e => e.kind === 'key');
          assert.deepEqual(keys.map(e => [e.code, e.action]), held === 'queued' ? [] :
            [['Enter', 'down'], ['Enter', 'up']], held + ' hover=' + hover);
          assert.equal(f.messages('input.releaseAll').length, 0);
          assert.equal(f.viewer.images.target, target + 1);
          assert.deepEqual(f.frames(OFFER).map(m => m.paste), [false]);
          gate.resolve('');
          f.viewer.close('paused');
        }
      }
    });
  }

  test('keyboard transfer keeps a mouse drag queued behind the paste on ' + pluginVersion, async t => {
    clock(t);
    const f = await desktop(t, { pluginVersion, change: 7 });
    const gate = Promise.withResolvers();
    const ui = focusActions(f, async () => copyData('', [() => gate.promise]));
    ui.shortcut();
    await setImmediate();
    await tick(t, 30);
    ui.mouse('Press');
    ui.key(true, 2054);
    await tick(t, 60);
    ui.keyboard('after');
    await tick(t, 210);
    const actions = () => f.messages('input').map(m => m.event).filter(e => e.action).map(e => [e.button, e.action]);
    assert.deepEqual(actions(), [['left', 'down']]);
    ui.mouse('Release');
    await setImmediate();
    assert.deepEqual(actions(), [['left', 'down'], ['left', 'up']]);
    assert.equal(f.messages('input.releaseAll').length, 0);
    gate.resolve('');
  });

  test('mouse exit keeps physical Shift until its own release on ' + pluginVersion, async t => {
    for (const exit of ['LEAVE_WINDOW', 'CANCEL']) {
      const f = await desktop(t, { pluginVersion });
      const ui = focusActions(f);
      ui.mouse('Move');
      ui.key(true, 2047);
      ui.mouse(exit);
      ui.mouse('ENTER_WINDOW');
      ui.mouse('Press');
      ui.mouse('Release');
      ui.key(false, 2047);
      await setImmediate();
      const events = f.messages('input').map(m => m.event).filter(e => e.action);
      assert.deepEqual(events.map(e => [e.code ?? e.button, e.action]),
        [['ShiftLeft', 'down'], ['left', 'down'], ['left', 'up'], ['ShiftLeft', 'up']], exit);
      assert.deepEqual(events[1].modifiers, ['shift']);
      assert.equal(f.messages('input.releaseAll').length, 0);
      f.viewer.close('paused');
    }
  });

  test('mouse exit keeps the paste target through WANT on ' + pluginVersion, async t => {
    clock(t);
    const f = await desktop(t, { pluginVersion, change: 7 });
    const ui = focusActions(f);
    ui.mouse('Move');
    await f.paste(local(7));
    const [image] = f.frames(OFFER);
    assert.equal(image.paste, true);
    const target = f.viewer.images.target;
    await tick(t, 60);
    ui.mouse('LEAVE_WINDOW');
    await tick(t, 50);
    ui.mouse('ENTER_WINDOW');
    await f.write(clipFrame(WANT, image.id));
    await tick(t, 350);
    assert.equal(f.viewer.images.target, target);
    assert.equal(f.messages('input.releaseAll').length, 0);
    assert.deepEqual(f.frames(CONTENT).map(part => [part.id, part.data]), [[image.id, png]]);
  });

  test('real blur releases both mouse buttons and the physical keyboard once on ' + pluginVersion, async t => {
    const f = await desktop(t, { pluginVersion });
    const ui = focusActions(f);
    ui.key(true, 2047);
    ui.mouse('Press');
    ui.mouse('Press', 'Right');
    ui.blur();
    ui.mouse('Release');
    ui.mouse('Release', 'Right');
    ui.key(false, 2047);
    await setImmediate();
    const ups = f.messages('input').map(m => m.event).filter(e => e.action === 'up');
    assert.deepEqual(ups.map(e => e.code ?? e.button).sort(), ['ShiftLeft', 'left', 'right']);
    assert.equal(f.messages('input.releaseAll').length, pluginVersion === '1.2.0' ? 1 : 0);
  });

  test('window leave preserves completed key and mouse pairs during an alternate read on ' + pluginVersion, async t => {
    clock(t);
    for (const finish of ['timeout', 'text', 'later', 'held', 'twice', 'repeat', 'mouseHeld', 'revoked']) {
      const f = await desktop(t, { pluginVersion, change: 7 });
      const gate = Promise.withResolvers();
      const ui = focusActions(f, async () => copyData('', [() => gate.promise]));
      ui.shortcut();
      await setImmediate();
      await tick(t, 30);
      ui.key(true);
      await tick(t, 45);
      ui.key(false);
      await tick(t, 45);
      ui.mouse('Press');
      await tick(t, 45);
      ui.mouse('Release');
      if (finish === 'twice' || finish === 'held') ui.key(true);
      if (finish === 'twice') ui.key(false);
      if (finish === 'repeat') { ui.key(true); ui.key(true); }
      if (finish === 'mouseHeld') ui.mouse('Press');
      await tick(t, finish === 'later' ? 150 : 45);
      ui.mouse('LEAVE_WINDOW');
      if (finish === 'revoked') await f.send({ type: 'mode.changed', mode: 'view' });
      if (finish === 'text') gate.resolve('words');
      await setImmediate();
      await tick(t, 100);
      const events = f.messages('input').map(m => m.event);
      const pairs = events.filter(e => e.action).map(e => [e.code ?? e.button, e.action]);
      const letters = [['KeyA', 'down'], ['KeyA', 'up']];
      const expected = [...letters, ['left', 'down'], ['left', 'up']];
      if (finish === 'twice') expected.push(...letters);
      // Leaving the window cancels only the mouse. A held keyboard key still awaits its own up.
      if (finish === 'held' || finish === 'repeat') expected.push(letters[0]);
      if (finish === 'repeat') expected.push(letters[0]);
      assert.deepEqual(pairs, finish === 'revoked' ? [] : expected, finish);
      if (finish === 'held' || finish === 'repeat') {
        ui.key(false);
        await setImmediate();
        assert.equal(f.messages('input').length, events.length + 1);
        const last = f.messages('input').at(-1).event;
        assert.deepEqual([last.code, last.action], letters[1]);
      }
      assert.deepEqual(f.messages('clipboard').map(m => m.text), finish === 'text' ? ['words'] : []);
      assert.deepEqual(f.frames(OFFER).map(m => m.paste), ['text', 'revoked'].includes(finish) ? [] : [false]);
      gate.resolve('');
      f.viewer.close('paused');
    }
  });
}

test('window leave still releases a mouse press sent before the pasteboard read', async t => {
  for (const pluginVersion of ['1.2.0', '1.0.0']) {
    const f = await desktop(t, { pluginVersion, change: 7 });
    const gate = Promise.withResolvers();
    const ui = focusActions(f, () => gate.promise);
    ui.mouse('Press');
    ui.shortcut();
    ui.mouse('LEAVE_WINDOW');
    await setImmediate();
    const actions = () => f.messages('input').filter(m => m.event.kind === 'mouseButton').map(m => m.event.action);
    assert.deepEqual(actions(), ['down', 'up']);
    gate.resolve(copyData('text'));
    await setImmediate();
    assert.deepEqual(actions(), ['down', 'up']);
    assert.deepEqual(f.messages('clipboard').map(m => m.text), ['text']);
  }
});

for (const first of ['denied', 'timeout', 'keyboard', 'text']) {
  test('each gesture reads the same version even with a pending first ' + first, async t => {
    clock(t);
    for (const capabilities of first === 'keyboard' ? [['clipboard.image']] : [[], ['clipboard.image']]) {
      const f = await desktop(t, { capabilities, change: 4 });
      f.change = 7;
      const gate = Promise.withResolvers();
      let reads = 0;
      const ui = focusActions(f, async () => ++reads === 1 ? gate.promise : copyData('same'));
      if (first === 'keyboard') ui.shortcut();
      else ui.tap();
      await tick(t, 200);
      f.viewer.input(key);
      ui.tap();
      f.viewer.input(typing);
      const granted = reads;
      await tick(t, 80);
      if (first === 'timeout') await tick(t, 9720);
      if (first === 'text' || first === 'timeout') gate.resolve(copyData('same'));
      else gate.reject(Error('unavailable'));
      await setImmediate();
      const order = f.log.filter(m => m.type === 'clipboard' || m.type === 'input')
        .map(m => m.text ?? m.event.code ?? m.event.text);
      assert.deepEqual(order, first === 'text' ? ['same', 'Enter', 'KeyV', 'here'] : ['Enter', 'same', 'here']);
      assert.equal(granted, 2);
      assert.deepEqual(f.frames(OFFER), []);
      f.viewer.close('paused');
    }
  });
}

// Insert a valid tEXt chunk before IEND, so the two offered PNGs differ on the wire.
function largerPng() {
  const chunk = Buffer.alloc(11723 - png.length, 65);
  chunk.writeUInt32BE(chunk.length - 12);
  chunk.write('tEXtnote\0', 4);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)]);
}

for (const end of ['new', 'same', 'blur', 'switch', 'text']) {
  test('only the newest queued image after a slow text reaches the peer with ' + end, async t => {
    clock(t);
    const f = await desktop(t, { change: 7 });
    const gate = Promise.withResolvers(), reads = [], large = largerPng();
    const lost = end === 'blur' || end === 'switch';
    if (end === 'switch') await f.send({ type: 'displays.changed', activeDisplayIndex: 0,
      displays: [{ index: 0, id: 11 }, { index: 1, id: 12 }] });
    const ui = focusActions(f, async () => {
      reads.push(f.change);
      if (f.change === 7) return gate.promise;
      if (end === 'text' && f.change === 9) return copyData('last');
      return { ...copyData(''), bytes: f.change === 8 ? png : large };
    });
    ui.tap();
    await tick(t, 800);
    f.change = 8;
    ui.tap();
    await tick(t, 600);
    if (end !== 'same') f.change = 9;
    ui.tap();
    await tick(t, 180);
    if (end === 'blur') ui.blur();
    if (end === 'switch') f.viewer.selectDisplay(1);
    assert.deepEqual(reads, [7, 8, f.change]);
    assert.deepEqual(ui.decoded, []);
    gate.resolve(copyData('first'));
    await setImmediate();
    const words = f.messages('clipboard').map(m => m.text);
    assert.deepEqual(words, end === 'text' ? ['first', 'last'] : lost ? [] : ['first']);
    if (end === 'text') {
      assert.deepEqual(f.frames(OFFER), []);
      return;
    }
    const expected = end === 'same' ? png : large;
    assert.deepEqual(ui.decoded, [expected.length]);
    const [frame] = f.frames(OFFER);
    assert.equal(frame.paste, !lost);
    await f.write(clipFrame(WANT, frame.id));
    for (let n = 0; n < 3; n++) await tick(t, 10);
    assert.deepEqual(Buffer.concat(f.frames(CONTENT).map(x => x.data)), Buffer.from(expected));
    await f.receipt(frame.id, frame.paste ? 'pasted' : 'stored');
    assert.equal(f.frames(OFFER).length, 1);
  });
}

test('a later image read can replace an earlier offer but cannot revive a cancelled queue', async t => {
  for (const first of ['offered', 'failed', 'cancelled', 'remote']) {
    const f = await desktop(t);
    const a = Promise.withResolvers(), b = Promise.withResolvers();
    f.viewer.paste('darwin', () => a.promise);
    f.viewer.paste('darwin', () => b.promise);
    if (first === 'cancelled') f.viewer.cancelImage();
    if (first === 'remote') await f.write(offer(42));
    a.resolve(first === 'failed' ? { ...local(1), image: async () => undefined } : local(1));
    await setImmediate();
    b.resolve(local(2, largerPng()));
    await setImmediate();
    const sizes = first === 'offered' ? [png.length, 11723] : first === 'failed' ? [11723] : [];
    assert.deepEqual(f.frames(OFFER).map(frame => frame.value), sizes, first);
    assert.equal(f.frames(CANCEL).length, first === 'offered' ? 1 : 0);
  }
});

for (const mode of ['keys', 'text', 'leave', 'blur', 'revoked', 'alternate', 'both pending', 'second first']) {
  test('two pending paste reads keep A, B and a click in order with ' + mode, async t => {
    clock(t);
    const f = await desktop(t, { change: 7, pluginVersion: '1.2.0' });
    const a = Promise.withResolvers(), b = Promise.withResolvers();
    let reads = 0;
    const ui = focusActions(f, async () => {
      if (++reads === 1) return a.promise;
      return mode === 'alternate' ? copyData('', [() => b.promise]) : b.promise;
    });
    const keys = mode !== 'text';
    const type = (code, down) => {
      if (keys) ui.key(down, code === 'A' ? 2017 : 2018);
      else if (down) f.viewer.input({ kind: 'text', text: code });
    };
    ui.shortcut();
    await tick(t, 85);
    ui.shortcut();
    assert.equal(reads, 2);
    await setImmediate();
    await tick(t, 25);
    type('A', true);
    await tick(t, 25);
    type('A', false);
    if (mode === 'leave') ui.mouse('LEAVE_WINDOW');
    if (mode === 'blur') ui.blur();
    await tick(t, 15);
    if (mode === 'second first') b.resolve(copyData(''));
    else if (mode !== 'both pending') a.resolve(copyData(''));
    await tick(t, 30);
    type('B', true);
    await tick(t, 30);
    type('B', false);
    ui.mouse('Press');
    ui.mouse('Release');
    await tick(t, 30);
    const events = () => f.messages('input').map(m => m.event).filter(e => e.kind !== 'mouseMove')
      .map(e => e.text ?? (e.code ?? e.button) + '-' + e.action);
    const early = events();
    if (mode === 'revoked') await f.send({ type: 'mode.changed', mode: 'view' });
    if (mode === 'alternate') await tick(t, 145);
    a.resolve(copyData(''));
    b.resolve(mode === 'alternate' ? '' : copyData(''));
    await setImmediate();
    const letters = keys ? ['KeyA-down', 'KeyA-up', 'KeyB-down', 'KeyB-up'] : ['A', 'B'];
    assert.deepEqual(events(), mode === 'revoked' ? [] : [...letters, 'left-down', 'left-up']);
    assert.deepEqual(early, []);
    assert.ok(f.frames(OFFER).every(frame => !frame.paste));
  });
}

for (const entry of ['panel', 'keyboard', 'denied']) {
  for (const phase of ['fast', 'slow', 'after']) {
    test('only a gesture after the image receipt repeats the paste via ' + entry + ' (' + phase + ')', async t => {
      clock(t);
      for (const status of ['pasted', 'stored']) {
        const f = await desktop(t, { change: 4 });
        f.change = 7;
        const second = Promise.withResolvers();
        let reads = 0;
        const ui = focusActions(f, async () => ++reads === 1 ? copyData('') : second.promise);
        const repeat = entry === 'panel' ? ui.tap : ui.shortcut;
        const finish = () => entry === 'denied' ? second.reject(Error('denied')) : second.resolve(copyData(''));
        ui.tap();
        await tick(t, 100);
        const [frame] = f.frames(OFFER);
        if (phase !== 'after') repeat();
        await tick(t, 20);
        await f.write(clipFrame(WANT, frame.id));
        if (phase === 'fast') finish();
        await tick(t, 310);
        assert.deepEqual(f.frames(CONTENT).map(m => m.data), [png]);
        await f.receipt(frame.id, status);
        if (phase === 'after') repeat();
        await tick(t, 30);
        if (phase !== 'fast') finish();
        await setImmediate();
        assert.equal(reads, 2);
        assert.equal(f.frames(OFFER).length, 1);
        assert.deepEqual(f.messages('input').map(m => m.event), phase === 'after' ?
          [{ kind: 'key', action: 'press', code: 'KeyV', modifiers: ['meta'] }] : [], status);
        assert.deepEqual(f.notices, status === 'stored' ? ['stored'] : []);
        f.viewer.close('paused');
      }
    });
  }
}

for (const wait of ['board', 'alternate']) {
  test('an image delivered before the next ' + wait + ' read finishes stays pasted', async t => {
    clock(t);
    const f = await desktop(t, { change: 7 });
    const first = Promise.withResolvers(), last = Promise.withResolvers();
    const large = largerPng();
    const ui = focusActions(f, async () => {
      if (f.change === 7) return first.promise;
      if (f.change === 8) return copyData('');
      if (f.change === 10) return copyData('last');
      if (wait === 'board') await last.promise;
      return { ...copyData('', wait === 'board' ? [] : [() => last.promise]), bytes: large };
    });
    const receive = async (index, bytes) => {
      const frame = f.frames(OFFER)[index];
      assert.equal(frame.paste, true);
      await f.write(clipFrame(WANT, frame.id));
      for (let n = 0; n < 3; n++) await tick(t, 5);
      const parts = f.frames(CONTENT).filter(m => m.id === frame.id);
      assert.deepEqual(Buffer.concat(parts.map(m => m.data)), Buffer.from(bytes));
      await f.receipt(frame.id);
    };
    ui.tap();
    await tick(t, 800);
    f.change = 8;
    ui.tap();
    await tick(t, 600);
    f.change = 9;
    ui.tap();
    await setImmediate();
    await tick(t, 180);
    first.resolve(copyData('first'));
    await setImmediate();
    assert.deepEqual(f.messages('clipboard').map(m => m.text), ['first']);
    await receive(0, png);
    assert.equal(f.frames(OFFER).length, 1);
    if (wait === 'board') last.resolve();
    await tick(t, 105);
    await receive(1, large);
    f.change = 10;
    ui.tap();
    await setImmediate();
    const order = f.log.filter(m => m.type === 'clipboard' || m.kind === OFFER).map(m => m.text ?? m.value);
    assert.deepEqual(order, ['first', png.length, large.length, 'last']);
    assert.deepEqual(f.frames(CANCEL), []);
    assert.equal(f.frames(OFFER).length, 2);
    last.resolve('');
  });
}

for (const [input, read = 'image'] of [
  ['key'], ['key', 'denied'], ['key', 'timeout'], ['key', 'text'],
  ['left click'], ['text'], ['move'], ['wheel'], ['release'],
]) {
  test(`input after the first image fragment during a pending keyboard paste (${input}, ${read})`, async t => {
    clock(t);
    const f = await desktop(t, { change: 4 });
    f.change = 7;
    const bytes = largerPng(), second = Promise.withResolvers();
    let reads = 0;
    const ui = focusActions(f, async () => ++reads === 1 ? { ...copyData(''), bytes } : second.promise);
    const store = !['move', 'wheel', 'release'].includes(input);
    const keys = ['KeyA-down', 'KeyA-up'];
    const events = () => f.messages('input').map(m => m.event).filter(e => e.kind !== 'mouseMove')
      .map(e => e.text ?? (e.action ? (e.code ?? e.button) + '-' + e.action : e.kind));
    if (input === 'release') ui.key(true);
    ui.tap();
    await setImmediate();
    const [old] = f.frames(OFFER);
    assert.equal(old.paste, true);
    await tick(t, 100);
    ui.shortcut();
    assert.equal(reads, 2);
    const deadline = Date.now() + 10000;
    await f.write(clipFrame(WANT, old.id));
    await tick(t, 210);
    const parts = id => f.frames(CONTENT).filter(frame => frame.id === id);
    assert.deepEqual(parts(old.id).map(m => m.data.length), [PART]);

    if (input === 'move') ui.mouse('Move');
    else if (input === 'wheel') f.viewer.input({ kind: 'wheel', deltaX: 0, deltaY: 30 });
    else if (input === 'release') ui.key(false);
    else if (input === 'left click') { ui.mouse('Press'); ui.mouse('Release'); }
    else if (input === 'text') f.viewer.input(typing);
    else { ui.key(true); ui.key(false); }
    await tick(t, 10);
    assert.deepEqual(parts(old.id).map(m => m.value), store ? [0] : [0, PART]);
    assert.deepEqual(f.frames(CANCEL).map(m => m.id), store ? [old.id] : []);
    const final = f.frames(OFFER).at(-1);
    if (store) {
      assert.notEqual(final.id, old.id);
      assert.equal(final.paste, false);
      await f.write(clipFrame(WANT, final.id));
      await tick(t, 10);
      await tick(t, 10);
    }
    assert.deepEqual(parts(final.id).map(m => m.value), [0, PART]);
    assert.deepEqual(Buffer.concat(parts(final.id).map(m => m.data)), bytes);
    await f.receipt(final.id, store ? 'stored' : 'pasted');
    assert.deepEqual(f.notices, store ? ['stored'] : []);
    assert.deepEqual(events(), input === 'release' ? keys : []);
    if (read === 'timeout') {
      await tick(t, deadline - Date.now() - 1);
      assert.deepEqual(events(), []);
      await tick(t, 1);
      assert.deepEqual(events(), keys);
    }
    if (read === 'denied') second.reject(Error('denied'));
    else second.resolve({ ...copyData(read === 'text' ? 'paste' : ''), bytes });
    await setImmediate();
    const expected = input === 'left click' ? ['left-down', 'left-up'] : input === 'text' ? ['here'] :
      input === 'move' ? [] : input === 'wheel' ? ['wheel'] : keys;
    assert.deepEqual(events(), expected);
    if (input === 'move') assert.ok(f.messages('input').some(m => m.event.kind === 'mouseMove'));
    if (read === 'text') {
      const order = f.log.filter(m => m.type === 'clipboard' || m.type === 'input').map(m => m.text ?? m.event.action);
      assert.deepEqual(order, ['paste', 'down', 'up']);
    }
    assert.deepEqual(f.notices, read === 'timeout' ? ['stored', 'readFailed'] : store ? ['stored'] : []);
    assert.equal(f.frames(OFFER).length, store ? 2 : 1);
    assert.deepEqual(ui.decoded, [bytes.length]);
  });
}

test('local-only clipboard items report localOnly without sharing text or images', async t => {
  for (const shareOption of [0, 1]) {
    const f = await desktop(t, { change: 7 });
    let readText = 0;
    const paste = phonePaste(f, async () => ({
      getProperty: () => ({ shareOption }),
      hasType: () => { readText++; return true; },
      getPrimaryText: () => { readText++; return 'secret'; },
      getRecordCount: () => 0,
    }));
    paste();
    await setImmediate();
    assert.deepEqual(f.notices, ['localOnly']);
    assert.equal(readText, 0);
    assert.deepEqual(f.messages('clipboard'), []);
    assert.deepEqual(f.messages('input'), []);
    assert.deepEqual(f.frames(OFFER), []);
    f.viewer.close('paused');
  }
  // Display switch before the read completes suppresses stale localOnly notice too.
  const f = await desktop(t, { change: 7 });
  const displays = [{ index: 0, id: 11 }, { index: 1, id: 12 }];
  await f.send({ type: 'displays.changed', activeDisplayIndex: 0, displays });
  const gate = Promise.withResolvers();
  phonePaste(f, async () => {
    await gate.promise;
    return { getProperty: () => ({ shareOption: 1 }), hasType: () => false, getPrimaryText: () => '', getRecordCount: () => 0 };
  })();
  f.viewer.selectDisplay(1);
  await f.send({ type: 'displays.changed', activeDisplayIndex: 1, displays });
  gate.resolve();
  await setImmediate();
  assert.deepEqual(f.notices, []);
  assert.deepEqual(f.frames(OFFER), []);
});

test('image clipboard changing mid-read reports readFailed without offering an image', async t => {
  const f = await desktop(t, { change: 7 });
  const gate = Promise.withResolvers();
  phonePaste(f, async () => {
    await gate.promise;
    return copyData('');
  })();
  f.change = 8;
  gate.resolve();
  await setImmediate();
  assert.deepEqual(f.notices, ['readFailed']);
  assert.deepEqual(f.messages('clipboard'), []);
  assert.deepEqual(f.messages('input'), []);
  assert.deepEqual(f.frames(OFFER), []);
});
