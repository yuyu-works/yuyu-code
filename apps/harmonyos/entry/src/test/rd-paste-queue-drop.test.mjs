import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import {
  ClientDataLane, DATA_LANE_FEATURE, RemoteDesktopControlDecoder, StreamMux,
  encodeRemoteDesktopControlMessage, encodeRemoteDesktopVideoFrame,
} from '@yuyu/kit';
import { RemoteDesktopPasteQueue } from '../main/ets/state/RemoteDesktopPasteQueue.ts';
import { DesktopChoices, RemoteDesktopViewer } from '../main/ets/state/RemoteDesktopViewer.ts';

const ready = { supported: true, installed: true, enabled: true, permissionsReady: true };
const displays = [{ index: 0, id: 10 }, { index: 1, id: 11 }];
const enterKey = { kind: 'key', code: 'Enter', action: 'press' };
const keyEvent = (code, action) => ({ kind: 'key', code, action });
const buttonEvent = (action, button = 'left') => ({ kind: 'mouseButton', button, action, x: 0.5, y: 0.5 });
const copyChord = [
  keyEvent('MetaLeft', 'down'),
  keyEvent('KeyC', 'down'),
  keyEvent('KeyC', 'up'),
  keyEvent('MetaLeft', 'up'),
];

async function mountPasteDesktop(t, { enableTimers = true } = {}) {
  if (enableTimers) t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 10000 });
  const f = { messages: [], notices: [], now: 10000, holdClipboard: undefined };
  const decoder = new RemoteDesktopControlDecoder();
  const phone = new StreamMux({ role: 'initiator', transport: { async send(frame) { computer.receive(frame); } } });
  const computer = new StreamMux({
    role: 'responder',
    transport: { async send(frame) { phone.receive(frame); } },
    onIncoming({ open: req, accept }) {
      if (req.target.channel === 'rd/control') {
        f.id = req.meta.viewerId;
        f.control = accept();
        f.control.onData(chunk => {
          f.messages.push(...decoder.push(chunk).messages);
          f.control.consume(chunk.length);
        });
      } else if (req.target.channel === 'rd/video') {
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
    update(state) { f.state = state; },
    video() {},
    resetDisplay(cb) { f.presented = cb; },
    nowMs: () => f.now,
    depth: () => 0,
    cursor() {},
    async writeClipboard() {},
    clipboardNotice(notice) { f.notices.push(notice); },
  }, '1.2.0');

  f.allowed = true;
  await f.viewer.start({
    link: { hostId: 'h1', route: 'direct', features: [DATA_LANE_FEATURE], request: async () => ready },
    options: { host: { id: 'h1' } },
    allowed: () => f.allowed,
    dispose() {},
  }, new DesktopChoices(), false);
  dial.mock.restore();

  f.sendControl = msg => f.control.write(encodeRemoteDesktopControlMessage(msg));
  f.draw = async (seq = 1, displayIndex = 0) => {
    await f.video.write(encodeRemoteDesktopVideoFrame({
      seq, displayIndex, kind: 'jpeg', width: 800, height: 800, timestampUs: f.now * 1000,
      cursorIncluded: false, hardwareEncoded: false, payload: Uint8Array.of(seq & 0xff),
    }));
    await setImmediate();
    f.presented?.();
    await setImmediate();
  };

  await f.sendControl({
    type: 'session.ready',
    viewerId: f.id,
    mode: 'control',
    activeDisplayIndex: 0,
    displays,
    clipboard: true,
    capabilities: ['input.releaseAll'],
  });
  await f.draw(1, 0);
  t.after(() => f.viewer.close('paused'));
  f.inputs = () => f.messages.filter(m => m.type === 'input').map(m => m.event);
  return f;
}

test('overflowing a stalled paste reports inputDropped once across all four queue-full drop sites without changing dropped items', async t => {
  const f = await mountPasteDesktop(t);

  // Site 1: regular input overflow (129th item) + repeated drops stay at one notice.
  const read1 = Promise.withResolvers();
  f.viewer.paste('darwin', () => read1.promise);
  for (let i = 0; i < 128; i++) f.viewer.input(enterKey);
  assert.deepEqual(f.notices, []);
  f.viewer.input(enterKey);
  assert.deepEqual(f.notices, ['inputDropped']);
  for (let i = 0; i < 10; i++) f.viewer.input(enterKey);
  f.viewer.shortcut(copyChord);
  let extraPasteReads = 0;
  f.viewer.paste('darwin', () => { extraPasteReads++; return Promise.resolve({ text: 'x', shareable: true }); });
  assert.equal(extraPasteReads, 0);
  assert.deepEqual(f.notices, ['inputDropped']);
  read1.resolve({ text: 'one', shareable: true });
  await setImmediate();
  assert.equal(f.inputs().filter(e => e.code === 'Enter').length, 128);

  // Site 2: key down needing 2 slots when only 1 slot remains (next paste notifies once again).
  f.messages.length = 0;
  const read2 = Promise.withResolvers();
  f.viewer.paste('darwin', () => read2.promise);
  for (let i = 0; i < 127; i++) f.viewer.input(enterKey);
  assert.deepEqual(f.notices, ['inputDropped']);
  f.viewer.input(keyEvent('KeyB', 'down'));
  assert.deepEqual(f.notices, ['inputDropped', 'inputDropped']);
  f.viewer.input(keyEvent('KeyB', 'up'));
  f.viewer.input(enterKey);
  assert.deepEqual(f.notices, ['inputDropped', 'inputDropped']);
  read2.resolve({ text: 'two', shareable: true });
  await setImmediate();
  assert.equal(f.inputs().filter(e => e.code === 'Enter').length, 128);
  assert.equal(f.inputs().filter(e => e.code === 'KeyB').length, 0);

  // Site 3: shortcut chord needing 4 slots when only 3 remain.
  f.messages.length = 0;
  const read3 = Promise.withResolvers();
  f.viewer.paste('darwin', () => read3.promise);
  for (let i = 0; i < 125; i++) f.viewer.input(enterKey);
  f.viewer.shortcut(copyChord);
  assert.deepEqual(f.notices, ['inputDropped', 'inputDropped', 'inputDropped']);
  for (let i = 0; i < 4; i++) f.viewer.input(enterKey);
  assert.deepEqual(f.notices, ['inputDropped', 'inputDropped', 'inputDropped']);
  read3.resolve({ text: 'three', shareable: true });
  await setImmediate();
  assert.equal(f.inputs().filter(e => e.code === 'Enter').length, 128);
  assert.equal(f.inputs().filter(e => e.code === 'KeyC').length, 0);

  // Site 4: second paste needing 1 slot when queue is full.
  f.messages.length = 0;
  const read4 = Promise.withResolvers();
  f.viewer.paste('darwin', () => read4.promise);
  for (let i = 0; i < 128; i++) f.viewer.input(enterKey);
  assert.equal(f.notices.length, 3);
  let blockedReads = 0;
  f.viewer.paste('darwin', () => { blockedReads++; return Promise.resolve({ text: 'blocked', shareable: true }); });
  assert.equal(blockedReads, 0);
  assert.equal(f.notices.length, 4);
  read4.resolve({ text: 'four', shareable: true });
  await setImmediate();
  assert.equal(f.inputs().filter(e => e.code === 'Enter').length, 128);
});

test('held downs keep their reserved release slot and coalesced moves or invalid input never trigger inputDropped', async t => {
  const f = await mountPasteDesktop(t);
  f.viewer.input(keyEvent('KeyA', 'down'));
  const read = Promise.withResolvers();
  f.viewer.paste('darwin', () => read.promise);

  // Queue KeyB down (takes 1 slot + reserves 1 slot for KeyB up), coalesced moves (1 slot), invalid/empty events (0 slots).
  f.viewer.input(keyEvent('KeyB', 'down'));
  for (let i = 0; i < 200; i++) f.viewer.input({ kind: 'mouseMove', x: i / 200, y: 0.5 });
  f.viewer.input({ kind: 'key', code: '', action: 'press' });
  f.viewer.shortcut([]);
  // Releasing KeyA (pressed before paste) sends immediately and does not count as a drop.
  f.viewer.input(keyEvent('KeyA', 'up'));
  // Fill remaining 125 slots: 1 (KeyB down) + 1 (reserved KeyB up) + 1 (mouseMove) + 125 (Enter) = 128.
  for (let i = 0; i < 125; i++) f.viewer.input(enterKey);
  assert.deepEqual(f.notices, []);

  // Next input overflows once.
  f.viewer.input(enterKey);
  f.viewer.input(enterKey);
  assert.deepEqual(f.notices, ['inputDropped']);

  // KeyB up still fits into its reserved slot and releases cleanly.
  f.viewer.input(keyEvent('KeyB', 'up'));
  read.resolve({ text: 'ok', shareable: true });
  await setImmediate();
  const keyB = f.inputs().filter(e => e.code === 'KeyB').map(e => e.action);
  assert.deepEqual(keyB, ['down', 'up']);
  assert.equal(f.inputs().filter(e => e.code === 'Enter').length, 125);
  assert.deepEqual(f.notices, ['inputDropped']);

  // A queue cleared directly resets its drop notification flag for reuse.
  let drops = 0;
  const q = new RemoteDesktopPasteQueue(() => { drops++; });
  for (let i = 0; i < 130; i++) q.input(enterKey);
  assert.equal(drops, 1);
  q.clear();
  for (let i = 0; i < 130; i++) q.input(enterKey);
  assert.equal(drops, 2);
});

test('overflow during slow paste write or read timeout reports once and interruptions silence detached queues', async t => {
  const f = await mountPasteDesktop(t);

  // Part A: slow sendPaste (inputHold on text paste) overflows once while writing.
  const hold = Promise.withResolvers();
  const originalClipboard = f.viewer.binary.clipboard.bind(f.viewer.binary);
  let heldOnce = false;
  f.viewer.binary.clipboard = async part => {
    if (!heldOnce) {
      heldOnce = true;
      await hold.promise;
    }
    return originalClipboard(part);
  };
  f.viewer.paste('darwin', () => Promise.resolve({ text: 'chunked', shareable: true }));
  await setImmediate();
  for (let i = 0; i < 135; i++) f.viewer.input(enterKey);
  assert.deepEqual(f.notices, ['inputDropped']);
  hold.resolve();
  await setImmediate();
  assert.equal(f.inputs().filter(e => e.code === 'Enter').length, 128);
  f.viewer.binary.clipboard = originalClipboard;

  // Part B: 10s read timeout still reports readFailed separately after inputDropped.
  f.notices.length = 0;
  const stuck = Promise.withResolvers();
  f.viewer.paste('darwin', () => stuck.promise);
  for (let i = 0; i < 130; i++) f.viewer.input(enterKey);
  assert.deepEqual(f.notices, ['inputDropped']);
  t.mock.timers.tick(10000);
  await setImmediate();
  assert.deepEqual(f.notices, ['inputDropped', 'readFailed']);

  // Part C: closing on background/disconnect cancels pending read without late notices.
  f.notices.length = 0;
  const bg = Promise.withResolvers();
  f.viewer.paste('darwin', () => bg.promise);
  for (let i = 0; i < 50; i++) f.viewer.input(enterKey);
  f.viewer.close('paused');
  for (let i = 0; i < 140; i++) f.viewer.input(enterKey);
  t.mock.timers.tick(10000);
  bg.resolve({ text: 'late', shareable: true });
  await setImmediate();
  assert.deepEqual(f.notices, []);
});

test('randomized paste timing, overflow bursts, and lifecycle interruptions preserve drop-once and release invariants', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 10000 });
  const keyCodes = ['KeyA', 'KeyB', 'KeyC', 'ShiftLeft'];
  const buttons = ['left', 'right'];

  let totalDropNotices = 0;
  for (let run = 0; run < 40; run++) {
    let seed = (0x6d2b79f5 ^ (run + 1) * 0x9e3779b1) >>> 0;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
    const pick = list => list[Math.floor(rand() * list.length)];

    const f = await mountPasteDesktop(t, { enableTimers: false });
    let seq = 2;
    let pasteSeq = 0;
    const pendingReads = [];
    const dropCounts = new Map();
    let activeQueue = undefined;
    let currentQueueId = 0;

    // Wrap clipboardNotice to check per-queue drop count and live-state guard.
    const origNotice = f.viewer.output.clipboardNotice;
    f.viewer.output.clipboardNotice = notice => {
      origNotice(notice);
      if (notice === 'inputDropped') {
        assert.equal(f.viewer.closed, false, `run ${run}: inputDropped must not fire after close`);
        assert.ok(f.viewer.pasting !== undefined, `run ${run}: inputDropped must only fire with an active paste queue`);
        if (f.viewer.pasting !== activeQueue) {
          activeQueue = f.viewer.pasting;
          currentQueueId++;
        }
        const nextCount = (dropCounts.get(currentQueueId) ?? 0) + 1;
        dropCounts.set(currentQueueId, nextCount);
        assert.ok(nextCount <= 1, `run ${run}: queue ${currentQueueId} reported inputDropped ${nextCount} times`);
        totalDropNotices++;
      }
    };

    let closed = false;
    let viewOnly = false;
    let locked = false;
    let screen = 0;

    for (let step = 0; step < 36 && !closed; step++) {
      const r = rand();
      if (r < 0.24) {
        // Start a paste whose read resolves early, late, fails, or stays pending.
        pasteSeq++;
        const mode = rand();
        if (mode < 0.25) {
          f.viewer.paste('darwin', () => Promise.resolve({ text: `p${pasteSeq}`, shareable: true }));
        } else if (mode < 0.35) {
          f.viewer.paste('darwin', () => Promise.reject(new Error('denied')));
        } else {
          const text = `p${pasteSeq}`;
          f.viewer.paste('darwin', () => {
            const d = Promise.withResolvers();
            pendingReads.push({ d, text });
            return d.promise;
          });
        }
        if (f.viewer.pasting && f.viewer.pasting !== activeQueue) {
          activeQueue = f.viewer.pasting;
          currentQueueId++;
        }
      } else if (r < 0.52) {
        // Burst of inputs that may or may not overflow 128 slots.
        const bigChance = f.viewer.pasting ? 0.7 : 0.3;
        const count = rand() < bigChance ? 130 + Math.floor(rand() * 25) : 1 + Math.floor(rand() * 20);
        for (let i = 0; i < count; i++) {
          const kind = rand();
          if (kind < 0.55) f.viewer.input(enterKey);
          else if (kind < 0.72) f.viewer.input(keyEvent(pick(keyCodes), rand() < 0.55 ? 'down' : 'up'));
          else if (kind < 0.84) f.viewer.input(buttonEvent(rand() < 0.55 ? 'down' : 'up', pick(buttons)));
          else if (kind < 0.92) f.viewer.input({ kind: 'mouseMove', x: rand(), y: rand() });
          else f.viewer.shortcut(copyChord);
        }
        await setImmediate();
      } else if (r < 0.62 && pendingReads.length) {
        // Resolve or reject a pending paste read out of order.
        const idx = Math.floor(rand() * pendingReads.length);
        const [item] = pendingReads.splice(idx, 1);
        if (rand() < 0.8) item.d.resolve({ text: item.text, shareable: true });
        else item.d.reject(new Error('failed'));
        await setImmediate();
      } else if (r < 0.68) {
        // Advance timers (sometimes hitting the 10s read timeout).
        const dt = rand() < 0.5 ? 1500 : 10000;
        f.now += dt;
        t.mock.timers.tick(dt);
        await setImmediate();
      } else if (r < 0.74) {
        // Blur / release held keys.
        f.viewer.release(rand() < 0.5);
        await setImmediate();
      } else if (r < 0.86) {
        // Lock or unlock the computer screen.
        locked = !locked;
        await f.sendControl({ type: 'notice', code: locked ? 'screen_locked' : 'screen_unlocked' });
        await setImmediate();
        if (!locked) await f.draw(seq++, screen);
      } else if (r < 0.80) {
        // Switch display.
        screen = screen === 0 ? 1 : 0;
        f.viewer.selectDisplay(screen);
        await f.sendControl({ type: 'displays.changed', activeDisplayIndex: screen, displays });
        await f.draw(seq++, screen);
      } else if (r < 0.92) {
        // Toggle view-only / control.
        viewOnly = !viewOnly;
        await f.sendControl({ type: 'mode.changed', mode: viewOnly ? 'view' : 'control', owner: viewOnly ? 'other' : '' });
        if (viewOnly) f.messages.push({ type: 'host.viewOnlyRelease' });
        await setImmediate();
      } else if (r < 0.96) {
        // Release all currently held keys/buttons via explicit ups.
        for (const code of keyCodes) f.viewer.input(keyEvent(code, 'up'));
        for (const button of buttons) f.viewer.input(buttonEvent('up', button));
        await setImmediate();
      } else {
        // Background pause or disconnect.
        if (rand() < 0.5) f.viewer.close('paused');
        else f.viewer.lose();
        closed = true;
      }
    }

    // Drain any remaining pending reads and ensure explicit release leaves zero stuck keys/buttons.
    while (pendingReads.length) {
      const { d, text } = pendingReads.shift();
      d.resolve({ text, shareable: true });
    }
    await setImmediate();
    if (!closed) {
      f.viewer.release();
      await setImmediate();
      f.viewer.close('paused');
    }
    const noticesAfterClose = f.notices.length;
    for (let i = 0; i < 140; i++) f.viewer.input(enterKey);
    t.mock.timers.tick(10000);
    await setImmediate();
    assert.equal(f.notices.length, noticesAfterClose, `run ${run}: no notices may fire after close`);

    // Verify wire input stream leaves zero held keys or mouse buttons at end of session.
    const heldKeys = new Set();
    const heldButtons = new Set();
    for (const msg of f.messages) {
      if (msg.type === 'input.releaseAll' || msg.type === 'host.viewOnlyRelease') {
        heldKeys.clear();
        heldButtons.clear();
      } else if (msg.type === 'input' && msg.event) {
        const e = msg.event;
        if (e.kind === 'key' && e.action === 'down') heldKeys.add(e.code);
        else if (e.kind === 'key' && e.action === 'up') heldKeys.delete(e.code);
        else if (e.kind === 'mouseButton' && e.action === 'down') heldButtons.add(e.button);
        else if (e.kind === 'mouseButton' && e.action === 'up') heldButtons.delete(e.button);
      }
    }
    assert.equal(heldKeys.size, 0, `run ${run}: stuck keys ${[...heldKeys]}`);
    assert.equal(heldButtons.size, 0, `run ${run}: stuck buttons ${[...heldButtons]}`);
  }
  assert.ok(totalDropNotices >= 10, `expected >= 10 drop notices across 40 runs, got ${totalDropNotices}`);
});
