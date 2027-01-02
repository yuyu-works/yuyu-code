import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import {
  ClientDataLane, DATA_LANE_FEATURE, RemoteDesktopControlDecoder,
  encodeRemoteDesktopControlMessage, encodeRemoteDesktopVideoFrame,
} from '@yuyu/kit';
import { DesktopChoices, RemoteDesktopViewer } from '../main/ets/state/RemoteDesktopViewer.ts';

const ready = { supported: true, installed: true, enabled: true, permissionsReady: true };
const original = { index: 0, id: 10 };
const beside = { index: 1, id: 11 };
const replacement = { index: 0, id: 12 };
const click = { kind: 'mouseButton', button: 'left', action: 'click', x: 0.4, y: 0.5 };
const avcConfig = Uint8Array.of(1, 0x42, 0xe0, 30, 0xff, 0xe1, 0, 2, 0x67, 1, 1, 0, 2, 0x68, 1);
const sdp = ['v=0', 'o=- 1 2 IN IP4 192.0.2.1', 's=-', 't=0 0',
  'm=video 9 UDP/TLS/RTP/SAVPF 96', 'a=mid:v', 'a=rtpmap:96 H264/90000', ''].join('\r\n');
const down = { kind: 'key', code: 'ShiftLeft', action: 'down', modifiers: [] };
const up = { ...down, action: 'up' };

function encodedFrame(kind, seq, displayIndex, timestampUs = seq * 1000) {
  return encodeRemoteDesktopVideoFrame({
    kind, seq, displayIndex, width: 640, height: 480, timestampUs,
    cursorIncluded: false, hardwareEncoded: true, payload: kind === 'config' ? avcConfig : Uint8Array.of(seq),
  });
}

// Save the read callback to simulate a delivery already queued when the old stream was retired.
function stream(target, meta) {
  const done = Promise.withResolvers();
  return {
    target, meta, closed: false, done: done.promise,
    onData(read) { this.deliver = read; return () => {}; },
    onEnd(end) { this.ended = end; return () => { this.ended = undefined; }; },
    onClose(close) { this.closedByPeer = close; return () => { this.closedByPeer = undefined; }; },
    consume() {},
    async cancel() {
      if (this.closed) return;
      this.closed = true;
      done.resolve();
      this.closedByPeer?.(new Error('Peer cancelled stream'));
    },
    frame(kind, seq, displayIndex = 0, timestampUs) {
      this.deliver(encodedFrame(kind, seq, displayIndex, timestampUs));
    },
    picture(seq, index = 0, timestampUs) {
      this.frame('config', seq, index, timestampUs);
      this.frame('key', seq + 1, index, timestampUs);
    },
  };
}

async function desktop(t, initialDisplays = [original, beside], mode = 'control', active = original) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const f = { videos: [], frames: [], draws: [], inputs: [], messages: [], controls: 0, now: 1000 };
  f.tick = ms => { f.now += ms; t.mock.timers.tick(ms); };
  const decoder = new RemoteDesktopControlDecoder();
  const lane = {
    route: 'direct', supportsMedia: true, closed: false,
    close() { this.closed = true; },
    async openStream(target, { meta }) {
      const next = stream(target, meta);
      if (target.channel === 'rd/control') {
        f.controls++;
        f.control = next;
        next.write = async bytes => {
          const result = decoder.push(bytes);
          assert.ok(result.ok);
          f.messages.push(...result.messages);
          for (const message of result.messages) {
            if (message.type === 'input') f.inputs.push(message.event);
          }
        };
      } else if (target.channel === 'rd/media') {
        f.signal = next;
        next.write = async () => {};
      } else {
        assert.equal(target.channel, 'rd/video');
        f.videos.push(next);
        if (f.videos.length > 1) {
          next.ack = Promise.withResolvers();
          await next.ack.promise;
        }
      }
      return next;
    },
  };
  t.mock.method(ClientDataLane, 'dial', async (options, request) => {
    options.onStage(lane.route);
    await request.attach(lane);
    return lane;
  });
  const clock = {
    now: () => f.now,
    after(ms, run) {
      const id = setTimeout(run, ms);
      return () => clearTimeout(id);
    },
  };
  function create(receive) {
    const peer = {
      receive, closes: 0, openMedia: () => true, answer: () => true, sendSide: () => true,
      offer() { receive({ type: 'offer', text: sdp }); return true; },
      close() { this.closes++; },
      picture(seq, index) {
        const time = f.now * 1000;
        receive({ type: 'picture', data: Buffer.concat([
          encodedFrame('config', seq, index, time), encodedFrame('key', seq + 1, index, time),
        ]) });
      },
    };
    f.peer = peer;
    return peer;
  }
  f.viewer = new RemoteDesktopViewer({
    media: { create, clock },
    update(state) { f.state = state; },
    resetDisplay(presented) { f.presented = presented; },
    video(packet) {
      f.frames.push(packet.seq);
      if (packet.kind === 'key') f.draws.push(f.presented);
    },
    nowMs: clock.now, depth: () => f.depth ?? 0, cursor() {}, async writeClipboard() {}, clipboardNotice() {},
  });
  t.after(() => f.viewer.close('paused'));
  await f.viewer.start({
    link: { hostId: 'host', route: 'direct', features: [DATA_LANE_FEATURE], request: async () => ready },
    options: { host: { id: 'host' } }, allowed: () => true, dispose() {},
  }, new DesktopChoices(), false);

  const viewerId = f.control.meta.viewerId;
  f.send = message => f.control.deliver(encodeRemoteDesktopControlMessage(message));
  f.report = (type, screen, displays) => f.send({
    type, viewerId, mode, codec: 'h264', capabilities: ['video.rate'],
    activeDisplayIndex: screen.index, displays,
  });
  f.status = displays => f.viewer.event({
    type: 'remoteDesktop.status', status: { ...ready, displays, activeController: { viewerId } },
  });
  f.report('session.ready', active, initialDisplays);
  assert.equal(f.videos.length, 1);
  f.old = f.videos[0];
  assert.equal(f.old.meta.media, true);
  f.old.picture(1, active.index);
  assert.ok(!f.messages.some(m => m.type === 'session.ping' && m.id < 0), 'wait for the first draw before probing');
  f.draws[0]();
  assert.equal(f.state.phase, 'live');
  f.viewer.input(click);
  await setImmediate();
  assert.equal(f.state.control, mode === 'control');
  assert.deepEqual(f.inputs.splice(0), mode === 'control' ? [click] : []);

  f.blocked = async (missing = false) => {
    f.viewer.input(click);
    await setImmediate();
    assert.deepEqual(f.inputs, [], 'input must wait for the first draw of the confirmed screen');
    assert.equal(f.state.hasPicture, false);
    if (missing) {
      // The merged viewer can keep a live session while there is no display to select.
      assert.ok(f.state.phase === 'live' || f.state.phase === 'opening');
      assert.deepEqual(f.state.screens, []);
      assert.equal(f.state.awaitingWake, false);
    } else assert.equal(f.state.phase, 'opening');
    assert.equal(lane.closed, false);
    assert.equal(f.control.closed, false);
    assert.equal(f.controls, 1);
  };
  return f;
}

async function recover(f, screen) {
  // The old stream can still be delivering pictures while the new open is in flight.
  f.old.picture(7, screen.index);
  f.draws.at(-1)();
  await f.blocked();
  assert.deepEqual(f.frames, [1, 2]);
  assert.equal(f.videos.length, 2);
  const next = f.videos[1];
  assert.equal(next.meta.viewerId, f.control.meta.viewerId);
  assert.equal(next.meta.media, true);

  // The host cancels its previous stream before acknowledging the replacement.
  await f.old.cancel();
  await f.blocked();
  next.ack.resolve();
  await setImmediate();
  f.old.picture(9, screen.index);
  next.frame('key', 11, screen.index);
  f.draws.at(-1)();
  await f.blocked();
  assert.deepEqual(f.frames, [1, 2], 'the new decoder must not inherit even a late config');
  next.frame('config', 12, screen.index);
  await f.blocked();
  next.frame('key', 13, screen.index);
  f.draws[0]();
  await f.blocked();
  assert.deepEqual(f.frames, [1, 2, 12, 13]);
  assert.equal(f.draws.length, 2);
  f.draws[1]();
  assert.equal(f.state.phase, 'live');
  assert.equal(f.state.screen, screen.index);
  f.viewer.input(click);
  await setImmediate();
  assert.deepEqual(f.inputs, [click]);
  assert.equal(f.controls, 1);
  assert.equal(f.videos.length, 2);
}

for (const source of ['remoteDesktop.status', 'session.ready', 'displays.changed']) {
  test(source + ' replaces the screen at the same index and retires its video, keeping control', async t => {
    const f = await desktop(t);
    const screens = [replacement, beside];
    if (source === 'remoteDesktop.status') f.status(screens);
    else f.report(source, replacement, screens);
    await recover(f, replacement);
  });
}

test('blocked reliable frames release the host window exactly once without starting new probes', async t => {
  const f = await desktop(t);
  const probes = () => f.messages.filter(m => m.type === 'session.ping' && m.id < 0).length;
  const acks = () => f.messages.filter(m => m.type === 'video.ack' && m.bytes > 0).map(m => m.seq);
  const before = probes();
  f.viewer.input(down);
  f.viewer.selectDisplay(1);
  await setImmediate();
  f.depth = 4; // Nothing from the old decoder can drain to release these receipts.
  f.old.picture(3);
  f.old.frame('delta', 5);
  f.old.frame('delta', 6);
  await setImmediate();
  assert.deepEqual(acks(), [1, 2, 3, 4, 5, 6]);
  assert.equal(probes(), before);
  assert.deepEqual(f.frames, [1, 2]);
  f.report('displays.changed', beside, [original, beside]);
  const current = f.videos.at(-1);
  current.ack.resolve();
  await setImmediate();
  current.picture(7, 0);
  current.frame('key', 9, 1);
  current.frame('delta', 10, 1);
  assert.deepEqual(acks(), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(probes(), before);
  assert.deepEqual(f.frames, [1, 2]);
  f.depth = 0;
  f.viewer.drained();
  current.picture(11, 1);
  assert.equal(probes(), before, 'the new display has not drawn yet');
  f.draws.at(-1)();
  assert.deepEqual(acks(), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.deepEqual(f.frames, [1, 2, 11, 12]);
  assert.equal(probes(), before + 1);
  assert.deepEqual(f.inputs, [down, up]);
  assert.equal(f.controls, 1);
  assert.equal(f.control.closed, false);
  assert.equal(f.state.hasPicture, true);
});

test('a remaining screen waits for a valid active index before reopening video', async t => {
  const f = await desktop(t, [original, beside], 'control', beside);
  f.report('displays.changed', beside, [original]);
  assert.equal(f.old.closed, true);
  assert.deepEqual(f.state.screens, [0]);
  f.tick(14000);
  await f.blocked();
  assert.equal(f.videos.length, 1);
  assert.equal(f.messages.some(m => m.type === 'session.selectDisplay'), false);
  f.report('displays.changed', original, [original]);
  await recover(f, original);
  f.tick(2000);
  assert.equal(f.state.hasPicture, true);
});

test('repeated reports without the active screen cannot postpone the 15 second timeout', async t => {
  const f = await desktop(t, [original, beside], 'control', beside);
  f.report('displays.changed', beside, [original]);
  f.tick(14000);
  f.report('displays.changed', beside, [original]);
  f.tick(999);
  await f.blocked();
  f.tick(1);
  assert.equal(f.state.phase, 'stopped');
  assert.equal(f.state.issue, 'timeout');
});

test('an empty list suspends the deadline until another screen is available to select', async t => {
  const f = await desktop(t, [original, beside], 'control', beside);
  f.status([original]);
  f.tick(14000);
  f.report('displays.changed', beside, []);
  f.tick(16000);
  await f.blocked(true);
  f.status([original]);
  assert.deepEqual(f.state.screens, [0]);
  f.viewer.selectDisplay(0);
  f.viewer.selectDisplay(0);
  await setImmediate();
  assert.deepEqual(f.messages.filter(m => m.type === 'session.selectDisplay').map(m => m.displayIndex), [0]);
  assert.equal(f.videos.length, 1);
  f.report('displays.changed', original, [original]);
  await recover(f, original);
});

for (const empty of [false, true]) {
  test('removing ' + (empty ? 'all screens' : 'the active screen') + ' waits for confirmation before drawing', async t => {
    const f = await desktop(t);
    f.status(empty ? [] : [beside]);
    f.old.picture(3);
    f.draws.at(-1)();
    await f.blocked(empty);
    assert.deepEqual(f.frames, [1, 2]);
    // Even a list containing the old ID again does not confirm which screen the host is now sharing.
    const screen = empty ? original : beside;
    f.status([screen]);
    f.old.picture(5, screen.index);
    f.draws.at(-1)();
    await f.blocked();
    assert.deepEqual(f.frames, [1, 2]);
    f.report('displays.changed', screen, [screen]);
    await recover(f, screen);
  });
}

// Negotiate the actual media line. Retain its native callback so a retired peer can still race the new video.
async function startMedia(f) {
  const probes = new Set();
  for (let i = 0; i < 3; i++) {
    if (i) f.tick(200);
    const ping = f.messages.findLast(m => m.type === 'session.ping' && m.id < 0);
    assert.ok(ping && !probes.has(ping.id));
    probes.add(ping.id);
    f.tick(25);
    f.send({ type: 'session.pong', id: ping.id });
  }
  await setImmediate();
  f.signal.deliver(encodeRemoteDesktopControlMessage({ type: 'media.answer', sdp }));
  f.peer.receive({ type: 'mediaOpen' });
  f.peer.picture(3, original.index);
  assert.equal(f.state.media, true);
  assert.deepEqual(f.frames, [1, 2, 3, 4]);
  f.viewer.input(down);
  await setImmediate();
  assert.deepEqual(f.inputs, f.state.control ? [down] : []);
  return f.peer;
}

for (const first of ['lock', 'picture']) {
  test('the media surface waits for a draw past the lock boundary, first is ' + first, async t => {
    const f = await desktop(t);
    const peer = await startMedia(f);
    const lock = afterSeq => f.send({ type: 'notice', code: 'screen_locked', afterSeq });
    const unpainted = f.draws.at(-1);
    if (first === 'picture') peer.picture(5, 0);
    lock(6);
    if (first === 'lock') peer.picture(5, 0);
    const expected = first === 'lock' ? [1, 2, 3, 4] : [1, 2, 3, 4, 5, 6];
    assert.deepEqual(f.frames, expected);
    unpainted();
    f.viewer.input(click);
    await setImmediate();
    assert.equal(f.state.hasPicture, false);
    assert.equal(f.state.lockCover, true);
    assert.deepEqual(f.inputs.splice(0), [down, up]);
    assert.equal(f.messages.filter(m => m.type === 'video.requestKeyframe').length, 1);
    peer.picture(7, 0);
    const stale = f.draws.at(-1);
    lock(8);
    f.send({ type: 'notice', code: 'screen_unlocked' });
    stale();
    f.viewer.input(click);
    peer.picture(9, 0);
    f.viewer.input(click);
    assert.equal(f.state.lockCover, true);
    assert.deepEqual(f.frames, [...expected, 7, 8, 9, 10]);
    f.draws.at(-1)();
    f.viewer.input(click);
    await setImmediate();
    assert.equal(f.state.hasPicture, true);
    assert.equal(f.state.media, true);
    assert.deepEqual(f.inputs, [click]);
    assert.equal(f.controls, 1);
    assert.equal(f.videos.length, 1);
  });
}

test('the lock boundary survives media fallback onto a slow reliable stream', async t => {
  const f = await desktop(t);
  const peer = await startMedia(f);
  const pending = encodedFrame('config', 5, 0);
  f.old.deliver(pending.slice(0, 20));
  f.send({ type: 'notice', code: 'screen_locked', afterSeq: 6 });
  peer.receive({ type: 'failed', text: 'overflow' });
  f.old.deliver(pending.slice(20));
  f.old.frame('key', 6);
  assert.deepEqual(f.frames, [1, 2, 3, 4]);
  assert.equal(f.state.media, false);
  assert.equal(f.state.hasPicture, false);
  f.old.picture(7);
  f.draws.at(-1)();
  assert.deepEqual(f.frames, [1, 2, 3, 4, 7, 8]);
  assert.equal(f.state.hasPicture, true);
});

for (const first of ['replacement', 'lock']) {
  test('the same display index needs a fresh draw through a lock, first is ' + first, async t => {
    const f = await desktop(t);
    const peer = await startMedia(f);
    const lock = () => f.send({ type: 'notice', code: 'screen_locked', afterSeq: 6 });
    if (first === 'lock') lock();
    f.report('displays.changed', replacement, [replacement, beside]);
    if (first === 'replacement') lock();
    await setImmediate();
    f.videos[1].ack.resolve();
    await setImmediate();
    f.tick(10);
    peer.picture(9, 0);
    f.videos[1].picture(5, 0, f.now * 1000);
    f.draws.at(-1)();
    assert.equal(f.state.hasPicture, false);
    assert.deepEqual(f.frames, [1, 2, 3, 4]);
    f.videos[1].picture(7, 0, f.now * 1000);
    assert.equal(f.state.lockCover, true);
    f.draws.at(-1)();
    assert.equal(f.state.hasPicture, true);
    assert.equal(f.state.lockCover, false);
    assert.equal(f.controls, 1);
  });
}

test('a sleeping display with a replacement video port waits for that port without an extra request', async t => {
  const f = await desktop(t, [original]);
  f.report('displays.changed', original, []);
  f.send({ type: 'notice', code: 'display_asleep' });
  f.status([original]);
  await setImmediate();
  assert.equal(f.videos.length, 1);
  f.report('displays.changed', original, [original]);
  await setImmediate();
  assert.equal(f.videos.length, 2);
  assert.equal(f.state.notice, 'display_asleep');
  assert.ok(!f.messages.some(m => m.type === 'video.requestKeyframe'));
  f.videos[1].ack.resolve();
  await setImmediate();
  f.videos[1].picture(10);
  assert.equal(f.state.hasPicture, false);
  f.draws.at(-1)();
  assert.equal(f.state.hasPicture, true);
  assert.equal(f.state.notice, '');
});

for (const code of ['display_asleep', 'no_active_display']) for (const confirms of [true, false]) {
  test(code + ' says it waits for the active screen after an empty list, confirms=' + confirms, async t => {
    const f = await desktop(t, [original]);
    f.status([]);
    f.send({ type: 'notice', code });
    f.tick(20000);
    assert.equal(f.state.confirmingDisplay, false);
    f.status([original]);
    assert.equal(f.state.notice, code);
    assert.equal(f.state.confirmingDisplay, true);
    f.tick(14999);
    f.status([original]);
    assert.equal(f.state.phase, 'opening');
    if (confirms) {
      f.report('displays.changed', original, [original]);
      assert.equal(f.state.confirmingDisplay, false);
      await setImmediate();
      f.videos[1].ack.resolve();
      await setImmediate();
      f.videos[1].picture(10, 0, f.now * 1000);
      f.draws.at(-1)();
      assert.equal(f.state.hasPicture, true);
      assert.equal(f.state.notice, '');
    }
    f.tick(1);
    assert.equal(f.state.phase, confirms ? 'live' : 'stopped');
    if (!confirms) assert.equal(f.state.issue, 'timeout');
  });
}

test('a static media viewer gets one fresh picture after two untimed wake frames', async t => {
  const f = await desktop(t, [original], 'view');
  const peer = await startMedia(f);
  const viewerId = f.control.meta.viewerId;
  const requests = () => f.messages.filter(m => m.type === 'video.requestKeyframe').length;
  f.send({ type: 'notice', viewerId, code: 'display_asleep' });
  const picture = seq => peer.receive({ type: 'picture', data: encodedFrame('key', seq, 0, 0) });
  picture(5);
  f.tick(100);
  picture(6);
  f.tick(2900);
  await setImmediate();
  assert.equal(f.state.control, false);
  assert.equal(f.state.hasPicture, false);
  assert.equal(requests(), 0);
  f.tick(1);
  await setImmediate();
  assert.equal(requests(), 1);
  picture(7);
  f.draws.at(-1)();
  assert.equal(f.state.hasPicture, true);
  assert.equal(f.state.media, true);
  assert.equal(f.videos.length, 1);
  assert.equal(f.controls, 1);
});

for (const [loss, emptyFirst, screen, screens] of [
  ['empty list then notice, same screen', true, original, [original, beside]],
  ['empty list then notice, another screen with the old index still listed', true, beside, [replacement, beside]],
  ['notice alone, same screen and ID', false, original, [original, beside]],
]) {
  test('missing display does not spend the first-picture deadline: ' + loss, async t => {
    const f = await desktop(t);
    const oldPeer = await startMedia(f);
    const staleDraw = f.draws.at(-1);
    f.tick(500);
    // The last media picture used the same clock as the receiver. The first loss signal fixes this cutoff.
    const cutoff = f.now * 1000;
    if (emptyFirst) {
      f.report('displays.changed', original, []);
      assert.deepEqual(f.state.screens, []);
      assert.equal(f.state.hasPicture, false);
      assert.equal(oldPeer.closes, 1);
      f.tick(3500);
    }
    f.send({ type: 'notice', code: 'no_active_display' });
    await setImmediate();
    assert.equal(f.state.notice, 'no_active_display');
    assert.equal(f.state.media, false);
    assert.equal(oldPeer.closes, 1);
    assert.equal(f.signal.closed, true);
    assert.equal(f.old.closed, true);
    assert.deepEqual(f.inputs.splice(0), [down, up]);
    await f.blocked(true);
    f.tick(16000);
    oldPeer.picture(70, original.index);
    f.old.picture(72);
    staleDraw();
    await f.blocked(true);
    assert.deepEqual(f.frames, [1, 2, 3, 4]);
    assert.equal(f.peer, oldPeer);
    assert.equal(oldPeer.closes, 1);
    assert.equal(f.videos.length, 1, 'the placeholder index cannot start another video stream');

    f.report('displays.changed', screen, screens);
    await f.blocked();
    assert.equal(f.state.screen, screen.index);
    assert.equal(f.state.notice, '');
    assert.equal(f.videos.length, 2);
    const next = f.videos[1];
    assert.equal(next.meta.viewerId, f.control.meta.viewerId);
    next.ack.resolve();
    await setImmediate();
    f.tick(14999);
    oldPeer.picture(80, screen.index);
    f.old.picture(82, screen.index);
    staleDraw();
    await f.blocked();
    assert.deepEqual(f.frames, [1, 2, 3, 4]);
    assert.equal(f.state.media, false);

    // A key without configuration is acknowledged but not decoded. At the cutoff the decoder may
    // retain H.264 reference pictures, but the old presentation still cannot enable input.
    const probes = () => f.messages.filter(m => m.type === 'session.ping' && m.id < 0).length;
    const before = probes();
    next.frame('key', 95, screen.index, cutoff);
    assert.deepEqual(f.frames, [1, 2, 3, 4]);
    next.picture(96, screen.index, cutoff);
    const oldCapture = f.draws.at(-1);
    oldCapture();
    await f.blocked();
    assert.equal(probes(), before, 'reference pictures at the cutoff cannot start probes');
    next.picture(100, screen.index, cutoff + 1000);
    oldCapture();
    await f.blocked();
    assert.deepEqual(f.frames.slice(-2), [100, 101]);
    assert.notEqual(f.draws.at(-1), oldCapture);
    f.draws.at(-1)();
    f.tick(2);
    assert.equal(f.state.phase, 'live');
    assert.equal(f.state.hasPicture, true);
    assert.equal(f.state.screen, screen.index);
    f.viewer.input(click);
    await setImmediate();
    assert.deepEqual(f.inputs, [click]);
    assert.deepEqual(f.messages.filter(m => m.type === 'input' && m.event.kind === 'key').map(m => m.event), [down, up]);
    assert.deepEqual(f.messages.filter(m => m.type === 'video.ack' && m.seq >= 95).map(m => m.seq), [95, 96, 97, 100, 101]);
    assert.equal(f.messages.some(m => m.type === 'session.selectDisplay'), false);
    assert.equal(f.controls, 1);
    assert.equal(f.videos.length, 2);
  });
}

test('an explicit selection still waits for its requested screen across an empty display list', async t => {
  const f = await desktop(t);
  f.viewer.selectDisplay(beside.index);
  await setImmediate();
  f.report('displays.changed', original, []);
  f.send({ type: 'notice', code: 'no_active_display' });
  f.tick(16000);
  await f.blocked(true);
  f.report('displays.changed', original, [original, beside]);
  await f.blocked();
  // The host has a display again, but it has not yet confirmed our selection.
  const current = f.videos.at(-1);
  if (current.ack) {
    current.ack.resolve();
    await setImmediate();
    current.picture(5, original.index, f.now * 1000);
  }
  f.draws.at(-1)();
  await f.blocked();
  assert.deepEqual(f.frames, [1, 2]);
  f.report('displays.changed', beside, [original, beside]);
  await setImmediate();
  const selected = f.videos.at(-1);
  selected.ack.resolve();
  await setImmediate();
  selected.picture(7, beside.index, f.now * 1000);
  await f.blocked();
  f.draws.at(-1)();
  assert.equal(f.state.screen, beside.index);
  assert.equal(f.state.hasPicture, true);
  assert.deepEqual(f.messages.filter(m => m.type === 'session.selectDisplay').map(m => m.displayIndex), [beside.index]);
});

test('an initial empty list or a selection confirmed by index alone is not an unplug', async t => {
  const f = await desktop(t, []);
  f.report('displays.changed', original, []);
  assert.equal(f.state.hasPicture, true);
  assert.equal(f.old.closed, false);
  f.report('displays.changed', original, [original, beside]);
  f.viewer.selectDisplay(beside.index);
  await setImmediate();
  f.report('displays.changed', beside, []);
  await recover(f, beside);
  f.report('displays.changed', beside, []);
  assert.equal(f.state.hasPicture, false, 'the receipt exemption only applies to the outstanding selection');
  assert.equal(f.videos[1].closed, true);
});
