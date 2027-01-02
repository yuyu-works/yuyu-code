import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import {
  ClientDataLane, DATA_LANE_FEATURE, RemoteDesktopControlDecoder, StreamMux,
  encodeRemoteDesktopControlMessage, encodeRemoteDesktopVideoFrame,
} from '@yuyu/kit';
import { DesktopChoices, RemoteDesktopViewer } from '../main/ets/state/RemoteDesktopViewer.ts';

const ready = { supported: true, installed: true, enabled: true, permissionsReady: true };
const screen0 = { index: 0, id: 10, primary: true };
const screen1 = { index: 1, id: 11, primary: false };
const avcConfig = Uint8Array.of(1, 0x42, 0xe0, 30, 0xff, 0xe1, 0, 2, 0x67, 1, 1, 0, 2, 0x68, 1);

function encodedFrame(kind, seq, displayIndex, timestampUs) {
  return encodeRemoteDesktopVideoFrame({
    kind, seq, displayIndex, width: 640, height: 480, timestampUs,
    cursorIncluded: false, hardwareEncoded: false, payload: kind === 'config' ? avcConfig : Uint8Array.of(seq & 0xff),
  });
}

async function openViewer(t, { media = false, initialDisplays = [screen0, screen1], enableTimers = true } = {}) {
  if (enableTimers) t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const f = {
    now: 1000, watching: true, allowed: true, statusCalls: [], statusAt: [],
    messages: [], frames: [], draws: [], videos: [], nextStatus: () => ready,
  };
  f.tick = async ms => {
    f.now += ms;
    t.mock.timers.tick(ms);
    await setImmediate();
  };
  const decoder = new RemoteDesktopControlDecoder();
  let phone, computer;
  if (media) {
    const stream = (target, meta) => ({
      target, meta, closed: false,
      onData(read) { this.deliver = read; return () => {}; },
      onEnd(end) { this.ended = end; return () => {}; },
      onClose(close) { this.closedByPeer = close; return () => {}; },
      consume() {},
      async cancel() { this.closed = true; },
      write: async bytes => {
        if (target.channel === 'rd/control') f.messages.push(...decoder.push(bytes).messages);
      },
    });
    const lane = {
      route: 'direct', supportsMedia: true, closed: false,
      close() { this.closed = true; },
      async openStream(target, { meta }) {
        const s = stream(target, meta);
        if (target.channel === 'rd/control') f.controlStream = s;
        else if (target.channel === 'rd/video') f.videos.push(s);
        return s;
      },
    };
    const dial = t.mock.method(ClientDataLane, 'dial', async (options, request) => {
      options.onStage('direct');
      await request.attach(lane);
      return lane;
    });
    f.sendControl = msg => f.controlStream.deliver(encodeRemoteDesktopControlMessage(msg));
    f.sendPicture = (seq, displayIndex = 0) => {
      const target = f.videos.at(-1);
      target.deliver(encodedFrame('config', seq, displayIndex, f.now * 1000));
      target.deliver(encodedFrame('key', seq + 1, displayIndex, f.now * 1000));
    };
    f.viewer = new RemoteDesktopViewer({
      media: {
        create: () => ({ offer() {}, answer() {}, openMedia() { return true; }, sendSide() { return true; }, close() {} }),
        clock: { now: () => f.now, after: (ms, run) => { const id = setTimeout(run, ms); return () => clearTimeout(id); } },
      },
      watching: () => f.watching,
      update(state) { f.state = state; },
      resetDisplay(presented) { f.presented = presented; },
      video(packet) { f.frames.push(packet); if (packet.kind === 'key' || packet.kind === 'jpeg') f.draws.push(f.presented); },
      nowMs: () => f.now, depth: () => 0, cursor() {}, async writeClipboard() {}, clipboardNotice() {},
    });
    t.after(() => f.viewer.close('paused'));
    await f.viewer.start({
      link: {
        hostId: 'host', route: 'direct', features: [DATA_LANE_FEATURE],
        async request(method) {
          assert.equal(method, 'remoteDesktop.status');
          if (f.started) {
            f.statusCalls.push(f.now);
            f.statusAt.push(f.now);
            return f.nextStatus();
          }
          return ready;
        },
      },
      options: { host: { id: 'host' } }, allowed: () => f.allowed, dispose() {},
    }, new DesktopChoices(), false);
    dial.mock.restore();
    f.id = f.controlStream.meta.viewerId;
    f.started = true;
    f.sendControl({ type: 'session.ready', viewerId: f.id, mode: 'control', activeDisplayIndex: 0, displays: initialDisplays });
    f.sendPicture(1, 0);
    f.draws.at(-1)();
    await setImmediate();
    return f;
  }

  phone = new StreamMux({ role: 'initiator', transport: { async send(frame) { computer.receive(frame); } } });
  computer = new StreamMux({
    role: 'responder',
    transport: { async send(frame) { phone.receive(frame); } },
    onIncoming({ open, accept }) {
      if (open.target.channel === 'rd/control') {
        f.id = open.meta.viewerId;
        f.control = accept();
        f.control.onData(chunk => {
          f.messages.push(...decoder.push(chunk).messages);
          f.control.consume(chunk.length);
        });
      } else if (open.target.channel === 'rd/video') {
        f.video = accept();
      }
    },
  });
  const dial = t.mock.method(ClientDataLane, 'dial', async (options, request) => {
    options.onStage('direct');
    await request.attach(phone);
    return phone;
  });
  f.viewer = new RemoteDesktopViewer({
    watching: () => f.watching,
    update(state) { f.state = state; },
    resetDisplay(presented) { f.presented = presented; },
    video(packet) { f.frames.push(packet); if (packet.kind === 'jpeg' || packet.kind === 'key') f.draws.push(f.presented); },
    nowMs: () => f.now, depth: () => 0, cursor() {}, async writeClipboard() {}, clipboardNotice() {},
  });
  t.after(() => { f.viewer.close('paused'); phone.close(); computer.close(); });
  await f.viewer.start({
    link: {
      hostId: 'host', route: 'direct', features: [DATA_LANE_FEATURE],
      async request(method) {
        assert.equal(method, 'remoteDesktop.status');
        if (f.started) {
          f.statusCalls.push(f.now);
          f.statusAt.push(f.now);
          return f.nextStatus();
        }
        return ready;
      },
    },
    options: { host: { id: 'host' } }, allowed: () => f.allowed, dispose() {},
  }, new DesktopChoices(), false);
  dial.mock.restore();
  f.sendControl = msg => f.control.write(encodeRemoteDesktopControlMessage(msg));
  f.sendPicture = async (seq, displayIndex = 0) => {
    await f.video.write(encodedFrame('jpeg', seq, displayIndex, f.now * 1000));
    await setImmediate();
  };
  f.started = true;
  await f.sendControl({ type: 'session.ready', viewerId: f.id, mode: 'control', activeDisplayIndex: 0, displays: initialDisplays });
  await f.sendPicture(1, 0);
  f.draws.at(-1)();
  await setImmediate();
  return f;
}

test('polls status after 5s with no active display and resumes picture when a display returns', async t => {
  const f = await openViewer(t);
  f.nextStatus = () => ({ ...ready, displays: [screen0] });
  await f.sendControl({ type: 'notice', code: 'no_active_display' });
  await setImmediate();
  assert.equal(f.state.notice, 'no_active_display');
  assert.equal(f.state.hasPicture, false);

  await f.tick(4999);
  assert.equal(f.statusCalls.length, 0);
  await f.tick(1);
  assert.equal(f.statusCalls.length, 1);
  assert.equal(f.state.notice, '');
  assert.ok(f.messages.some(m => m.type === 'video.requestKeyframe'));

  await f.sendPicture(10, 0);
  f.draws.at(-1)();
  await setImmediate();
  assert.equal(f.state.hasPicture, true);
  assert.equal(f.state.phase, 'live');

  // Once recovered, no further status polls are issued.
  await f.tick(30000);
  assert.equal(f.statusCalls.length, 1);
});

test('polls status after 5s on separate-video media sessions and selects the returning display', async t => {
  const f = await openViewer(t, { media: true });
  f.nextStatus = () => ({ ...ready, displays: [screen0] });
  f.sendControl({ type: 'notice', code: 'no_active_display' });
  await setImmediate();
  await f.tick(5000);
  assert.equal(f.statusCalls.length, 1);
  assert.deepEqual(f.messages.filter(m => m.type === 'session.selectDisplay').map(m => m.displayIndex), [0]);
  f.sendControl({ type: 'displays.changed', viewerId: f.id, activeDisplayIndex: 0, displays: [screen0] });
  await setImmediate();
  f.sendPicture(20, 0);
  f.draws.at(-1)();
  await setImmediate();
  assert.equal(f.state.hasPicture, true);
  assert.equal(f.state.notice, '');
  await f.tick(30000);
  assert.equal(f.statusCalls.length, 1);
});

test('rate-limits polls to at most once every 5s and stops on leave, disconnect, or pause', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  for (const stopKind of ['leave', 'disconnect', 'pause', 'disallowed']) {
    const f = await openViewer(t, { enableTimers: false });
    f.nextStatus = () => ({ ...ready, displays: [] });
    await f.sendControl({ type: 'notice', code: 'no_active_display' });
    await setImmediate();
    // Repeated notices cannot trigger extra polls inside 5s.
    await f.tick(2000);
    await f.sendControl({ type: 'notice', code: 'no_active_display' });
    await f.tick(2999);
    assert.equal(f.statusCalls.length, 0, stopKind);
    await f.tick(1);
    assert.equal(f.statusCalls.length, 1, stopKind);

    if (stopKind === 'leave') f.viewer.close('paused');
    else if (stopKind === 'disconnect') f.viewer.disconnected('cut');
    else if (stopKind === 'pause') f.watching = false;
    else f.allowed = false;

    await f.tick(60000);
    assert.equal(f.statusCalls.length, 1, stopKind);
  }
});

test('randomized ordering of display loss, status replies, locks, switches, and teardown preserves invariants', async t => {
  let seed = 0x51a7c0de;
  const rand = n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % n;
  };

  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let totalPolls = 0;
  for (let run = 0; run < 40; run++) {
    const f = await openViewer(t, { media: run % 2 === 1, enableTimers: false });
    let seq = 5;
    const inflight = [];
    f.nextStatus = () => {
      const p = Promise.withResolvers();
      inflight.push(p);
      return p.promise;
    };

    const actions = [
      async () => {
        if (f.state.phase === 'stopped') return;
        if (run % 2 === 1) f.sendControl({ type: 'notice', code: 'no_active_display' });
        else await f.sendControl({ type: 'notice', code: 'no_active_display' });
      },
      async () => {
        if (!inflight.length) return;
        const idx = rand(inflight.length);
        const item = inflight.splice(idx, 1)[0];
        const outcome = rand(4);
        if (outcome === 0) item.resolve({ ...ready, displays: [] });
        else if (outcome === 1) item.resolve({ ...ready, displays: [rand(2) ? screen0 : screen1] });
        else if (outcome === 2) item.reject(new Error('offline'));
        // outcome 3: drop without resolving (no reply)
        await setImmediate();
      },
      async () => {
        if (f.state.phase === 'stopped') return;
        const target = rand(2) ? screen0 : screen1;
        const msg = { type: 'displays.changed', viewerId: f.id, activeDisplayIndex: target.index, displays: [screen0, screen1] };
        if (run % 2 === 1) f.sendControl(msg);
        else await f.sendControl(msg);
        await setImmediate();
        seq += 2;
        if (run % 2 === 1) f.sendPicture(seq, target.index);
        else await f.sendPicture(seq, target.index);
        f.draws.at(-1)?.();
      },
      async () => {
        if (f.state.phase === 'stopped') return;
        const code = rand(2) ? 'screen_locked' : 'screen_unlocked';
        const msg = { type: 'notice', code, ...(code === 'screen_locked' ? { afterSeq: seq } : {}) };
        if (run % 2 === 1) f.sendControl(msg);
        else await f.sendControl(msg);
      },
      async () => {
        await f.tick([500, 2500, 5000, 10000][rand(4)]);
      },
      async () => {
        f.watching = !f.watching;
      },
      async () => {
        if (rand(3) === 0) f.viewer.close(rand(2) ? 'paused' : 'disconnected');
      },
    ];

    for (let step = 0; step < 18; step++) {
      const closedBefore = f.state.phase === 'stopped';
      const callsBefore = f.statusCalls.length;
      await actions[rand(actions.length)]();
      await setImmediate();
      if (closedBefore) {
        assert.equal(f.statusCalls.length, callsBefore, `run=${run} step=${step}: no polls after close`);
      }
      // Every pair of consecutive status polls must be at least 5000ms apart.
      for (let i = 1; i < f.statusAt.length; i++) {
        assert.ok(f.statusAt[i] - f.statusAt[i - 1] >= 5000,
          `run=${run}: polls ${f.statusAt[i - 1]} and ${f.statusAt[i]} closer than 5000ms`);
      }
    }

    // Drain any remaining late replies after close and ensure closed viewer never resurrects.
    f.viewer.close('paused');
    const callsAtClose = f.statusCalls.length;
    for (const pending of inflight) pending.resolve({ ...ready, displays: [screen0] });
    await f.tick(20000);
    assert.equal(f.state.phase, 'stopped');
    assert.equal(f.statusCalls.length, callsAtClose);
    totalPolls += f.statusCalls.length;
  }
  assert.ok(totalPolls > 0);
});

test('selects the newly attached display when the previous screen index does not return', async t => {
  const f = await openViewer(t);
  f.nextStatus = () => ({ ...ready, displays: [screen1] });
  await f.sendControl({ type: 'notice', code: 'no_active_display' });
  await setImmediate();
  await f.tick(5000);
  assert.equal(f.statusCalls.length, 1);
  assert.deepEqual(f.messages.filter(m => m.type === 'session.selectDisplay').map(m => m.displayIndex), [1]);
  await f.sendControl({ type: 'displays.changed', viewerId: f.id, activeDisplayIndex: 1, displays: [screen1] });
  await f.sendPicture(15, 1);
  f.draws.at(-1)();
  await setImmediate();
  assert.equal(f.state.hasPicture, true);
  assert.equal(f.state.screen, 1);
});


test('polls status after 5s on legacy transport and resumes picture when display returns', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const calls = [];
  let now = 1000;
  let state;
  let presented;
  let displaysReply = [];
  const viewer = new RemoteDesktopViewer({
    watching: () => true,
    update(next) { state = next; },
    resetDisplay(cb) { presented = cb; },
    video() {},
    nowMs: () => now, depth: () => 0, cursor() {}, async writeClipboard() {}, clipboardNotice() {},
  });
  t.after(() => viewer.close('paused'));
  await viewer.start({
    allowed: () => true, dispose() {}, options: { host: { id: 'legacy-host' } },
    link: {
      hostId: 'legacy-host', route: 'direct', features: [],
      async request(method) {
        calls.push(method);
        if (method === 'remoteDesktop.status') return { ...ready, displays: displaysReply };
        if (method === 'remoteDesktop.open') return { viewerId: 'v1', mode: 'control', activeDisplayIndex: 0, displays: [screen0] };
        return { ok: true };
      },
    },
  }, new DesktopChoices(), false);
  viewer.event({
    type: 'remoteDesktop.frame', viewerId: 'v1', kind: 'jpeg', displayIndex: 0, seq: 1,
    timestampUs: 1000, width: 640, height: 480, data: Uint8Array.of(1),
  });
  presented();
  assert.equal(state.hasPicture, true);

  displaysReply = [screen0];
  viewer.event({ type: 'remoteDesktop.notice', viewerId: 'v1', code: 'no_active_display' });
  assert.equal(state.notice, 'no_active_display');
  const before = calls.filter(m => m === 'remoteDesktop.status').length;
  now += 5000;
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.equal(calls.filter(m => m === 'remoteDesktop.status').length, before + 1);
  assert.equal(state.notice, '');
  assert.ok(calls.includes('remoteDesktop.requestKeyframe'));
});
