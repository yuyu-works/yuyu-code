import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import {
  ClientDataLane, DATA_LANE_FEATURE, DataLaneFailure, LaneRequestError, RemoteDesktopControlDecoder,
  currentCryptoPrimitives, encodeBase64Url, encodeRemoteDesktopControlMessage, encodeRemoteDesktopVideoFrame,
  shortcutEvents, shortcutKey,
} from '@yuyu/kit';
import * as viewer from '../main/ets/state/RemoteDesktopViewer.ts';
import { RemoteDesktopGestures } from '../main/ets/state/RemoteDesktopGestures.ts';
import {
  DesktopChoices, DesktopReconnect, DesktopViewState, RemoteDesktopViewer,
} from '../main/ets/state/RemoteDesktopViewer.ts';
import { rdApprovalRetryText, rdApprovalTimeoutText } from '../main/ets/yuyu/YuyuDesktopText.ts';

const ready = { supported: true, installed: true, enabled: true, permissionsReady: true };
const viewerId = 'test-viewer';
const displays = [{ index: 0 }, { index: 1 }];
const opened = { viewerId, mode: 'control', activeDisplayIndex: 0, displays };
const move = { kind: 'mouseMove', x: 0.4, y: 0.2 };
const avcConfig = Uint8Array.of(1, 0x42, 0xe0, 30, 0xff, 0xe1, 0, 2, 0x67, 1, 1, 0, 2, 0x68, 1);
const frame = (seq, displayIndex = 0, kind = 'jpeg') => ({
  kind, displayIndex, seq, timestampUs: seq * 1000, width: 640, height: 480,
  cursorIncluded: false, hardwareEncoded: false, payload: kind === 'config' ? avcConfig : Uint8Array.of(seq),
});

function fixture(t, route = 'direct', version = '1.1.1', choices = new DesktopChoices()) {
  const f = { calls: [], states: [], cursors: [], packets: [], disposed: 0, depth: 0, now: 1000, choices };
  f.logs = [];
  f.writes = [];
  f.notices = [];
  f.viewer = new RemoteDesktopViewer({
    async writeClipboard(text) { f.writes.push(text); await f.write?.(text); },
    clipboardNotice(notice) { f.notices.push(notice); },
    watching: () => f.watching !== false,
    network: 'vpn', log: line => f.logs.push(line),
    update(state) { f.state = state; f.states.push(state); },
    cursor(...args) { f.cursors.push(args); },
    video(packet) { f.packets.push(packet); },
    resetDisplay(visible) { f.presented = visible; },
    depth: () => f.depth,
    nowMs: () => f.now,
  }, version);
  f.answers = {
    status: () => ready,
    open: () => opened,
    setMode: params => ({ mode: params.mode }),
    takeOver: () => ({ mode: 'control' }),
    selectDisplay: params => ({ activeDisplayIndex: params.displayIndex }),
  };
  const hostId = 'fixture-host';
  f.binding = {
    allowed: () => true,
    link: {
      hostId, route, features: [],
      async request(method, params) {
        assert.ok(method.startsWith('remoteDesktop.'));
        const name = method.slice('remoteDesktop.'.length);
        f.calls.push({ name, params });
        return f.answers[name]?.(params) ?? {};
      },
    },
    options: { host: { id: hostId } },
    dispose() { f.disposed++; },
  };
  f.start = (retry = false) => f.viewer.start(f.binding, f.choices, retry);
  f.emit = (name, data = {}) => f.viewer.event({ type: 'remoteDesktop.' + name, viewerId, ...data });
  f.frame = (seq, screen = 0) => f.emit('frame', { ...frame(seq, screen), data: Uint8Array.of(seq) });
  f.sent = name => f.calls.filter(call => call.name === name).map(call => call.params);
  t.after(() => f.viewer.close('paused'));
  return f;
}

test('setup stops at the first missing prerequisite before opening or dialing', async t => {
  for (const [field, issue] of [['supported', 'unsupported'], ['installed', 'install'],
    ['enabled', 'enable'], ['permissionsReady', 'permission']]) {
    const f = fixture(t, 'cloud');
    f.answers.status = () => ({ ...ready, [field]: false });
    await f.start();
    assert.equal(f.state.phase, 'stopped');
    assert.equal(f.state.issue, issue);
    assert.deepEqual(f.calls.map(c => c.name), ['status']);
    assert.equal(f.disposed, 1);
  }
  const f = fixture(t);
  await f.viewer.start(undefined, f.choices, false);
  assert.equal(f.state.issue, 'offline');
  assert.deepEqual(f.calls, []);
});

test('public relay and peer control links never carry legacy viewer calls', async t => {
  for (const route of ['cloud', 'p2p']) {
    const f = fixture(t, route);
    await f.start();
    f.viewer.input(move);
    assert.deepEqual(f.calls.map(c => c.name), ['status']);
    assert.equal(f.state.issue, 'restricted');
    assert.ok(f.state.failure instanceof DataLaneFailure);
    assert.equal(f.disposed, 1);
  }
});

test('early legacy events replay in order for the accepted viewer only, with bounded ACK deferral', async t => {
  const f = fixture(t, 'ownRelay');
  f.depth = 3;
  f.answers.open = () => {
    f.emit('closed', { viewerId: 'another' });
    f.emit('cursor', { x: 0.25, y: 0.75, visible: false });
    f.emit('frame', { ...frame(1), data: 'AQ==' });
    f.frame(2);
    return opened;
  };
  await f.start();
  f.presented();
  assert.equal(f.state.phase, 'live');
  assert.equal(f.state.route, 'ownRelay');
  assert.deepEqual(f.cursors, [[0.25, 0.75, false, 'arrow']]);
  assert.deepEqual(f.packets.map(p => p.payload[0]), [1, 2]);
  assert.equal(f.sent('ack').length, 0);
  f.depth = 0;
  f.viewer.drained();
  assert.deepEqual(f.sent('ack').map(p => [p.seq, p.recvAtUs, p.bytes]), [[1, 1000000, 1], [2, 1000000, 1]]);
  f.emit('frame', { ...frame(3), data: '%' });
  f.viewer.decodeFailed();
  assert.equal(f.sent('requestKeyframe').length, 1);
  f.now += 1000;
  f.viewer.decodeFailed();
  assert.equal(f.sent('requestKeyframe').length, 2);
});

test('legacy early queue overflow stops and a late open cannot resurrect a closed viewer', async t => {
  const f = fixture(t);
  f.answers.open = () => {
    for (let i = 1; i <= 33; i++) f.frame(i);
    return opened;
  };
  await f.start();
  assert.equal(f.state.phase, 'stopped');
  assert.equal(f.disposed, 1);
  assert.equal(f.packets.length, 0);
  assert.deepEqual(f.sent('close'), [{ viewerId }]);
});

test('legacy input requires live control and ignores stale takeover replies after demotion', async t => {
  const f = fixture(t);
  await f.start();
  f.viewer.input(move);
  assert.deepEqual(f.sent('input'), []);
  f.frame(1);
  f.presented();
  f.viewer.input(move);
  f.emit('modeChanged', { mode: 'view', activeController: { viewerId: 'other', deviceName: 'Tablet' } });
  assert.equal(f.state.owner, 'Tablet');
  const gate = Promise.withResolvers();
  f.answers.takeOver = () => gate.promise;
  f.viewer.setMode('control', true);
  f.emit('status', { status: { ...ready, activeController: {
    viewerId: 'other', callerKind: 'agent', agentName: 'Helper',
  } } });
  gate.resolve({ mode: 'control' });
  await setImmediate();
  assert.equal(f.state.control, false);
  assert.equal(f.state.owner, 'Helper');
  assert.equal(f.state.operator, true);
  f.viewer.input(move);
  assert.deepEqual(f.sent('input'), [{ viewerId, event: move }]);
  f.viewer.setMode('control', true);
  await setImmediate();
  assert.equal(f.state.control, true);
  f.viewer.setMode('view');
  f.emit('modeChanged', { mode: 'control' });
  await setImmediate();
  assert.equal(f.state.control, false);
  assert.equal(f.sent('releaseAll').length, 1);
});

test('the name of the controlling device goes away when that device leaves', async t => {
  const f = fixture(t);
  await f.start();
  f.frame(1);
  f.presented();
  const status = activeController => f.emit('status', { status: { ...ready, activeController } });
  status(null);
  assert.equal(f.state.control, true);
  f.emit('modeChanged', { mode: 'view', activeController: { viewerId: 'other', deviceName: 'Tablet' } });
  assert.equal(f.state.owner, 'Tablet');
  status(null);
  assert.deepEqual([f.state.owner, f.state.control], ['', false]);
});

test('mouse readiness requires a presented picture from the current display, even after a live wake', async t => {
  const f = await binary(t);
  f.ready();
  f.control('notice', { code: 'display_asleep' });
  assert.equal(f.state.phase, 'live');
  assert.equal(f.state.hasPicture, false);
  f.video(1);
  assert.equal(f.state.hasPicture, false);
  f.presented();
  assert.equal(f.state.hasPicture, true);
  const old = f.presented;
  f.viewer.selectDisplay(1);
  assert.equal(f.state.hasPicture, false);
  await setImmediate();
  f.control('displays.changed', { activeDisplayIndex: 1, displays });
  f.video(2, 1);
  old();
  assert.equal(f.state.hasPicture, false);
  f.presented();
  assert.equal(f.state.hasPicture, true);
  f.control('notice', { code: 'no_active_display' });
  assert.equal(f.state.hasPicture, false);
  for (const code of ['screen_locked', 'screen_unlocked']) {
    f.control('notice', { code });
    f.viewer.input({ kind: 'wheel', x: 0.5, y: 0.5, deltaX: 0, deltaY: 40 });
    assert.equal(f.state.hasPicture, false);
  }
  const stale = f.presented;
  f.control('displays.changed', { activeDisplayIndex: 1, displays });
  f.video(3, 1);
  stale();
  assert.equal(f.state.hasPicture, false);
  f.viewer.input(buttonEvent('click'));
  assert.equal(f.messages.filter(m => m.type === 'input').length, 0);
  f.presented();
  assert.equal(f.state.hasPicture, true);
});

for (const [mode, order] of [
  ['control', ['empty', 'sleep']],
  ['control', ['empty', 'sleep', 'old lock']],
  ['control', ['sleep', 'empty', 'old lock']],
  ['control', ['empty', 'lock', 'sleep']],
  ['view', ['empty', 'sleep', 'old lock']],
]) {
  test('sleep with no listed display in ' + mode + ': ' + order.join(', '), async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = await binary(t);
    f.control('session.ready', { mode, activeDisplayIndex: 0, displays });
    f.video(1);
    f.presented();
    const prior = f.presented;
    const wake = keyEvent('ShiftLeft', 'press');
    const inputs = () => f.messages.filter(m => m.type === 'input').map(m => m.event);
    for (const step of order) {
      if (step === 'empty') f.emit('status', { status: { ...ready, displays: [] } });
      if (step === 'sleep') f.control('notice', { code: 'display_asleep' });
      if (step === 'lock') f.control('notice', { code: 'screen_locked', afterSeq: 1 });
      if (step === 'old lock') f.control('notice', { code: 'screen_locked' });
    }
    f.now += 20000;
    t.mock.timers.tick(20000);
    assert.notEqual(f.state.phase, 'stopped');
    assert.equal(f.state.notice, 'display_asleep');
    assert.equal(f.state.awaitingWake, mode === 'control');
    f.video(20002);
    prior();
    assert.equal(f.state.hasPicture, false);
    assert.deepEqual(f.packets.map(p => p.seq), [1]);
    for (const event of [enterKey, move, buttonEvent('click'), { ...wake, modifiers: ['meta'] }, wake]) f.viewer.input(event);
    await setImmediate();
    assert.deepEqual(inputs(), mode === 'control' ? [wake] : []);
    f.control('notice', { code: 'no_active_display' });
    assert.equal(f.state.notice, 'no_active_display');
    assert.equal(f.state.awaitingWake, false);
    f.control('notice', { code: 'display_asleep' });
    assert.equal(f.state.notice, 'no_active_display');
    f.viewer.input(wake);
    f.viewer.input(move);
    await setImmediate();
    assert.deepEqual(inputs(), mode === 'control' ? [wake] : []);
    f.control('displays.changed', { activeDisplayIndex: 0, displays });
    f.video(20003);
    f.viewer.input(enterKey);
    assert.deepEqual(inputs(), mode === 'control' ? [wake] : []);
    f.presented();
    f.viewer.input(enterKey);
    assert.deepEqual(inputs(), mode === 'control' ? [wake, enterKey] : []);
  });
}

for (const [mode, lockFirst, numbered] of [
  ['control', false, true], ['view', false, false], ['control', true, false], ['view', true, true],
]) {
  test('confirmed display loss survives a ' + (numbered ? 'numbered' : 'legacy') +
    ' lock ' + (lockFirst ? 'before' : 'after') + ' removal in ' + mode, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = await binary(t);
    f.control('session.ready', { mode, activeDisplayIndex: 0, displays });
    f.video(1);
    f.presented();
    const lock = () => f.control('notice', { code: 'screen_locked', afterSeq: numbered ? 7 : undefined });
    if (lockFirst) lock();
    f.control('notice', { code: 'no_active_display' });
    if (!lockFirst) lock();
    assert.equal(f.state.notice, 'no_active_display');
    assert.equal(f.state.screenLocked, true);
    f.control('notice', { code: 'screen_unlocked' });
    f.now += 30000;
    t.mock.timers.tick(30000);
    assert.notEqual(f.state.phase, 'stopped');
    assert.equal(f.state.notice, 'no_active_display');
    assert.equal(f.state.awaitingWake, false);
    assert.equal(f.state.lockCover, true);
    f.control('displays.changed', { activeDisplayIndex: 0, displays });
    assert.equal(f.state.notice, '');
    f.video(30002);
    f.viewer.input(enterKey);
    assert.equal(f.state.lockCover, true);
    assert.ok(!f.messages.some(m => m.type === 'input'));
    f.presented();
    assert.equal(f.state.hasPicture, true);
    assert.equal(f.state.lockCover, false);
  });
}

test('a screen saver behind the no-display card still defers recovery after reattachment', async t => {
  const f = await binary(t);
  f.ready();
  f.video(1);
  f.presented();
  const requests = () => f.messages.filter(m => m.type === 'video.requestKeyframe').length;
  f.control('notice', { code: 'no_active_display' });
  f.control('notice', { code: 'screen_locked', afterSeq: 1 });
  f.control('notice', { code: 'screen_saver_active' });
  assert.equal(f.state.notice, 'no_active_display');
  f.control('displays.changed', { activeDisplayIndex: 0, displays });
  assert.equal(f.state.notice, 'screen_locked');
  assert.equal(f.state.lockCover, true);
  assert.equal(requests(), 0);
  f.control('notice', { code: 'screen_saver_cleared' });
  assert.equal(requests(), 1);
  f.video(2);
  f.presented();
  assert.equal(f.state.lockCover, false);
  assert.equal(f.state.screenLocked, true);
});

for (const report of ['status', 'displays.changed']) {
  for (const codec of ['jpeg', 'h264']) {
    for (const early of [true, false]) {
      const order = early ? 'before' : 'after';
      test('picture recovery: static ' + codec + ' wakes ' + order + ' ' + report, async t => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const f = await binary(t);
        const step = (ms = 1600) => { f.now += ms; t.mock.timers.tick(ms); };
        const list = rows => {
          if (report === 'status') f.emit('status', { status: { ...ready, displays: rows } });
          else f.control('displays.changed', { activeDisplayIndex: 0, displays: rows });
        };
        const picture = seq => {
          if (codec === 'h264') f.video(seq - 1, 0, 'config');
          f.video(seq, 0, codec === 'jpeg' ? 'jpeg' : 'key');
        };
        const requests = () => f.messages.filter(m => m.type === 'video.requestKeyframe').length;
        f.ready();
        picture(2);
        f.presented();
        const old = f.presented;
        step();
        list([]);
        f.control('notice', { code: 'display_asleep' });
        const wake = keyEvent('ShiftLeft', 'press');
        f.viewer.input(wake);
        const before = f.packets.length;
        step();
        if (early) picture(4000);
        assert.equal(f.packets.length, before);
        assert.equal(requests(), 0);
        step();
        list(displays);
        list(displays);
        assert.equal(requests(), 1);
        assert.equal(f.state.notice, 'display_asleep');
        assert.equal(f.state.awaitingWake, true);
        step(21000);
        assert.equal(f.state.phase, 'opening');
        assert.equal(requests(), 1);
        assert.ok(!f.messages.some(m => m.type === 'video.pause'));
        // A static desktop only repeats the lost picture in response to the request.
        if (!early || requests()) picture(30000);
        old();
        f.viewer.input(enterKey);
        assert.equal(f.state.hasPicture, false);
        assert.equal(f.state.notice, 'display_asleep');
        assert.deepEqual(f.messages.filter(m => m.type === 'input').map(m => m.event), [wake]);
        f.presented();
        assert.equal(f.state.notice, '');
        assert.equal(f.state.hasPicture, true);
        assert.equal(f.state.awaitingWake, false);
        step(21000);
        assert.equal(f.state.phase, 'live');
        assert.equal(requests(), 1);
      });
    }
  }
}

for (const lane of [true, false]) {
  for (const lockFirst of [true, false]) {
    const route = lane ? 'rd/control' : 'RPC';
    test('static legacy lock on ' + route + (lockFirst ? ' before sleep' : ' after sleep'), async t => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const f = lane ? await binary(t) : fixture(t);
      if (lane) f.ready();
      else await f.start();
      const step = ms => { f.now += ms; t.mock.timers.tick(ms); };
      const list = rows => lane ? f.control('displays.changed', { activeDisplayIndex: 0, displays: rows }) :
        f.emit('status', { status: { ...ready, displays: rows } });
      const notice = code => lane ? f.control('notice', { code }) : f.emit('notice', { code });
      const requests = () => lane ? f.messages.filter(m => m.type === 'video.requestKeyframe').length :
        f.sent('requestKeyframe').length;
      const picture = lane ? f.video : f.frame;
      picture(1);
      f.presented();
      step(1600);
      list([]);
      notice(lockFirst ? 'screen_locked' : 'display_asleep');
      notice(lockFirst ? 'display_asleep' : 'screen_locked');
      const stale = f.presented;
      const wake = keyEvent('ShiftLeft', 'press');
      f.viewer.input(wake);
      step(1600);
      picture(8001);
      assert.deepEqual(f.packets.map(p => p.seq), [1]);
      assert.equal(requests(), 0);
      step(1600);
      list(displays);
      list(displays);
      assert.equal(requests(), 1);
      assert.equal(f.state.notice, 'display_asleep');
      assert.equal(f.state.lockCover, true);
      step(21000);
      assert.equal(requests(), 1);
      picture(30000);
      stale();
      f.viewer.input(enterKey);
      assert.equal(f.state.lockCover, true);
      assert.equal(f.state.hasPicture, false);
      const inputs = lane ? f.messages.filter(m => m.type === 'input') : f.sent('input');
      assert.deepEqual(inputs.map(m => m.event), [wake]);
      f.presented();
      assert.equal(f.state.hasPicture, true);
      assert.equal(f.state.lockCover, false);
      assert.equal(f.state.screenLocked, true);
      assert.equal(f.state.notice, '');
      assert.equal(requests(), 1);
    });
  }
}

for (const source of ['status', 'displays.changed', 'session.ready']) {
  test('empty display list from ' + source + ' retires held and queued input without inventing a notice', async t => {
    const f = await binary(t);
    const report = rows => {
      if (source === 'status') f.emit('status', { status: { ...ready, displays: rows } });
      else f.control(source, { activeDisplayIndex: 0, mode: 'control', displays: rows });
    };
    const inputs = () => f.messages.filter(m => m.type === 'input').map(m => m.event);
    f.ready();
    f.video(5000);
    f.presented();
    const down = buttonEvent('down');
    f.viewer.input(down);
    const read = Promise.withResolvers();
    f.viewer.paste('darwin', () => read.promise);
    f.viewer.input({ kind: 'wheel', deltaX: 0, deltaY: 40 });
    f.now += 500;
    report([]);
    assert.equal(f.state.notice, '');
    assert.deepEqual(f.state.screens, []);
    assert.equal(f.state.hasPicture, false);
    assert.equal(f.state.awaitingWake, false);
    f.viewer.input(move);
    f.video(5501);
    f.presented();
    assert.equal(f.state.hasPicture, false);
    assert.deepEqual(f.packets.map(p => p.seq), [5000]);
    await setImmediate();
    assert.equal(f.messages.filter(m => m.type === 'input.releaseAll').length, 1);
    f.now += 100; // The delayed banner must not move the original capture cutoff.
    f.control('notice', { code: 'no_active_display' });
    assert.equal(f.state.notice, 'no_active_display');
    assert.equal(f.messages.filter(m => m.type === 'input.releaseAll').length, 1);
    f.control('notice', { code: 'screen_locked' });
    f.control('notice', { code: 'screen_unlocked' });
    f.viewer.input(enterKey);
    report(displays);
    f.video(5502);
    f.viewer.input(enterKey);
    f.presented();
    read.resolve({ text: 'too late', shareable: false });
    await setImmediate();
    assert.equal(f.state.hasPicture, true);
    assert.deepEqual(f.state.screens, [0, 1]);
    assert.deepEqual(inputs(), [down]);
    f.viewer.input(enterKey);
    await setImmediate();
    assert.deepEqual(inputs(), [down, enterKey]);
  });
}

for (const accepted of [true, false]) {
  test('empty display list followed by a fresh status before a legacy selection ' +
    (accepted ? 'receipt' : 'failure'), async t => {
    const f = fixture(t);
    const reply = Promise.withResolvers();
    f.answers.selectDisplay = () => reply.promise;
    await f.start();
    f.frame(5000);
    f.presented();
    f.viewer.selectDisplay(1);
    f.now += 500;
    f.emit('status', { status: { ...ready, displays: [] } });
    f.emit('status', { status: { ...ready, displays } });
    const target = accepted ? 1 : 0;
    f.frame(5501, target);
    assert.deepEqual(f.packets.map(p => p.seq), [5000]);
    if (accepted) reply.resolve({ activeDisplayIndex: 1 });
    else reply.reject(new Error('selection failed'));
    await setImmediate();
    f.frame(5500, target);
    f.presented();
    assert.equal(f.state.hasPicture, false);
    f.frame(5600, target);
    assert.equal(f.state.hasPicture, false);
    f.presented();
    assert.equal(f.state.hasPicture, true);
    assert.equal(f.state.screen, target);
    assert.deepEqual(f.packets.map(p => p.seq), [5000, 5600]);
  });
}

test('empty display list is harmless before enumeration and as an index-only selection receipt', async t => {
  const f = await binary(t);
  f.control('session.ready', { mode: 'control', activeDisplayIndex: 0, displays: [] });
  f.control('displays.changed', { activeDisplayIndex: 0, displays: [] });
  f.video(1);
  f.presented();
  assert.equal(f.state.hasPicture, true);
  f.control('displays.changed', { activeDisplayIndex: 0, displays });
  for (const data of [{}, { displays: null }, { displays: [{ index: -1 }] }]) {
    f.control('displays.changed', { activeDisplayIndex: 0, ...data });
    assert.equal(f.state.hasPicture, true);
  }
  f.viewer.selectDisplay(1);
  await setImmediate();
  f.control('displays.changed', { activeDisplayIndex: 1, displays: [] });
  f.video(2, 1);
  f.presented();
  assert.equal(f.state.hasPicture, true);
  f.control('displays.changed', { activeDisplayIndex: 1, displays: [] });
  assert.equal(f.state.hasPicture, false);
});

for (const clock of ['continuous', 'restarted', 'untimed']) {
  test(`restoring the same display ignores pre-removal JPEGs until a fresh draw (${clock})`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = await binary(t);
    const tick = ms => { f.now += ms; t.mock.timers.tick(ms); };
    const inputs = () => f.messages.filter(m => m.type === 'input').map(m => m.event.kind);
    const attempt = () => {
      f.viewer.input(buttonEvent('click'));
      f.viewer.input({ kind: 'wheel', x: 0.5, y: 0.5, deltaX: 0, deltaY: 40 });
    };
    f.ready();
    f.video(1);
    f.presented();
    tick(4000);
    for (const code of ['no_active_display', 'screen_locked', 'screen_unlocked']) f.control('notice', { code });
    f.control('displays.changed', { activeDisplayIndex: 0, displays });
    assert.equal(f.state.awaitingWake, false);
    assert.equal(f.state.hasPicture, false);
    f.video(50);
    assert.equal(f.state.hasPicture, false);
    const stale = f.presented;
    stale();
    attempt();
    assert.deepEqual(inputs(), []);
    assert.equal(f.state.hasPicture, false);
    tick(2000);
    assert.equal(f.messages.filter(m => m.type === 'video.pause' && !m.paused).length, 1);
    if (clock === 'untimed') {
      f.video(0);
      f.presented();
      assert.equal(f.state.hasPicture, false);
      tick(1001);
    }
    f.video(clock === 'continuous' ? 6001 : clock === 'restarted' ? 2 : 0);
    stale();
    attempt();
    assert.equal(f.state.hasPicture, false);
    assert.deepEqual(inputs(), []);
    f.presented();
    assert.equal(f.state.hasPicture, true);
    attempt();
    assert.deepEqual(inputs(), ['mouseButton', 'wheel']);
  });
}

test('a frame queued before a missing display notice cannot supply the first picture after ready', async t => {
  const f = await binary(t);
  f.video(1);
  f.control('notice', { code: 'no_active_display' });
  f.control('notice', { code: 'screen_locked' });
  f.ready();
  assert.deepEqual(f.packets.map(p => p.seq), []);
  assert.equal(f.state.hasPicture, false);
  f.video(2);
  f.presented();
  assert.equal(f.state.hasPicture, true);
  assert.deepEqual(f.packets.map(p => p.seq), [2]);
});

test('a status list can restore the same missing screen without clearing its lock', async t => {
  const f = fixture(t);
  await f.start();
  f.frame(1);
  f.presented();
  const old = f.presented;
  f.emit('notice', { code: 'no_active_display' });
  f.emit('notice', { code: 'screen_locked' });
  f.emit('status', { status: { ...ready, displays: [{ index: 0 }] } });
  assert.notEqual(old, f.presented);
  assert.equal(f.state.notice, 'screen_locked');
  assert.equal(f.state.hasPicture, false);
  f.frame(2);
  f.presented();
  assert.equal(f.state.hasPicture, true);
  assert.equal(f.state.screenLocked, true);
  f.viewer.input(move);
  assert.equal(f.sent('input').length, 1);
});

test('legacy desktop mouse holds are released before retirement and never replayed on reconnect', async t => {
  for (const how of ['background', 'cut', 'view']) {
    const f = fixture(t, 'direct', '1.1.0');
    await f.start();
    const mouse = new RemoteDesktopGestures({
      input: event => f.viewer.input(event), release: () => f.viewer.release(),
      held() {}, toggleChrome() {}, changed() {},
    });
    mouse.layout(400, 400, 640, 480);
    mouse.mode(false, true, false);
    const at = { x: 120, y: 200 };
    mouse.mouse(at, 'right', true);
    mouse.mouse(at, 'right', false);
    mouse.wheel(at, 0, 40);
    assert.deepEqual(f.sent('input'), []);
    f.frame(1);
    assert.equal(f.state.hasPicture, false);
    f.presented();
    assert.equal(f.state.hasPicture, true);
    mouse.mouse(at, 'right', true);
    mouse.mouse(at, 'middle', true);
    mouse.wheel(at, -40, 40);
    if (how === 'view') f.viewer.setMode('view');
    else f.viewer.disconnected(how);
    mouse.mode(false, false, false);
    mouse.mouse(at, 'right', false);
    await setImmediate();
    const events = f.sent('input').map(packet => packet.event);
    assert.deepEqual(events.filter(e => e.kind === 'mouseButton').map(e => [e.button, e.action, e.clicks]), [
      ['right', 'down', undefined], ['middle', 'down', undefined], ['right', 'up', undefined], ['middle', 'up', undefined],
    ]);
    assert.deepEqual(events.find(e => e.kind === 'wheel'), { kind: 'wheel', x: 0.3, y: 0.5, deltaX: -40, deltaY: 40 });
    assert.equal(f.sent('releaseAll').length, 0);
    const next = fixture(t, 'direct', '1.1.0', f.choices);
    await next.start();
    next.frame(1);
    next.presented();
    assert.deepEqual(next.sent('input'), []);
  }
});

test('older plugins receive key ups in reverse order before display selection and stale frames stay hidden', async t => {
  const f = fixture(t, 'direct', '1.1.0');
  await f.start();
  f.frame(1);
  f.presented();
  for (const code of ['ShiftLeft', 'KeyF']) f.viewer.input({ kind: 'key', code, action: 'down' });
  f.viewer.selectDisplay(8);
  f.viewer.selectDisplay(1);
  await setImmediate();
  assert.deepEqual(f.sent('input').slice(2).map(p => [p.event.action, p.event.code]), [['up', 'KeyF'], ['up', 'ShiftLeft']]);
  assert.deepEqual(f.sent('selectDisplay'), [{ viewerId, displayIndex: 1 }]);
  assert.equal(f.sent('releaseAll').length, 0);
  f.frame(2);
  f.frame(3, 1);
  assert.deepEqual(f.packets.map(p => p.seq), [1, 3]);
  f.viewer.setQuality('smooth');
  assert.equal(f.state.quality, 'smooth');
  assert.deepEqual(f.sent('setQuality'), [{ viewerId, quality: 'smooth' }]);
});

test('a display-list update takes priority over an older selection reply', async t => {
  const f = fixture(t);
  await f.start();
  f.frame(1);
  f.presented();
  const gate = Promise.withResolvers();
  f.answers.selectDisplay = () => gate.promise;
  f.viewer.selectDisplay(1);
  f.emit('displays', { activeDisplayIndex: 0, displays: [{ index: 0 }] });
  gate.resolve({ activeDisplayIndex: 1 });
  await setImmediate();
  assert.deepEqual(f.state.screens, [0]);
  assert.equal(f.state.screen, 0);
});

for (const [reason, statusFirst] of [
  ['recording', true], ['recording', false], ['empty', true], ['empty', false], ['accessibility', true],
]) {
  test('permission after a live picture: ' + reason + ', ' + (statusFirst ? 'status' : 'notice') + ' first', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = await binary(t);
    f.ready();
    f.video(1);
    f.presented();
    const status = () => f.emit('status', { status: {
      ...ready, permissionsReady: false, displays: reason === 'empty' ? [] : displays,
      permissions: { screenRecording: reason !== 'recording', accessibility: reason === 'recording' },
    } });
    if (statusFirst) {
      status();
      if (reason !== 'accessibility') assert.equal(f.state.issue, 'permission');
    }
    f.control('notice', { code: 'permission_lost' });
    if (!statusFirst) status();
    if (reason === 'accessibility') {
      f.video(2);
      assert.equal(f.state.notice, 'permission_lost');
      f.viewer.dismissPermission();
      assert.equal(f.state.notice, '');
      assert.equal(f.state.hasPicture, true);
      assert.deepEqual(f.packets.map(p => p.seq), [1, 2]);
      return;
    }
    assert.equal(f.state.phase, 'stopped');
    assert.equal(f.state.issue, 'permission');
    assert.equal(f.state.hasPicture, false);
    f.viewer.dismissPermission();
    f.viewer.input(buttonEvent('click'));
    f.viewer.selectDisplay(1);
    f.control('notice', { code: 'screen_locked', afterSeq: 1 });
    f.control('notice', { code: 'screen_unlocked' });
    t.mock.timers.tick(16000);
    assert.equal(f.state.issue, 'permission');
    assert.ok(!f.messages.some(m => ['input', 'session.selectDisplay', 'video.requestKeyframe'].includes(m.type)));
    assert.equal(f.disposed, 1);
  });
}

async function permissionLane(t, status, before = 0) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await binary(t);
  f.ready();
  f.video(1);
  f.presented();
  f.answers.status = status;
  f.deny = () => f.control('notice', { viewerId: undefined, code: 'permission_lost', message: 'Permission lost' });
  f.tick = ms => { f.now += ms; t.mock.timers.tick(ms); };
  f.requests = () => f.messages.filter(m => m.type === 'video.requestKeyframe').length;
  f.tick(before);
  f.deny();
  return f;
}

test('pending denial releases held inputs and discards the paste queue without replay', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await binary(t);
  f.ready();
  f.video(1);
  f.presented();
  f.viewer.input(keyEvent('ShiftLeft', 'down'));
  f.viewer.input(buttonEvent('down'));
  const read = Promise.withResolvers();
  f.viewer.paste('darwin', () => read.promise);
  f.viewer.input(enterKey);
  const status = Promise.withResolvers();
  f.answers.status = () => status.promise;
  const start = f.messages.length;
  f.control('notice', { code: 'permission_lost' });
  f.viewer.dismissPermission();
  f.viewer.input(buttonEvent('click'));
  f.viewer.input(enterKey);
  f.viewer.input({ kind: 'wheel', deltaX: 0, deltaY: 20 });
  f.video(2);
  f.viewer.input(enterKey);
  await setImmediate();
  const sent = () => f.messages.slice(start).filter(m => m.type.startsWith('input'));
  assert.deepEqual(sent().map(m => m.type), ['input.releaseAll']);
  f.presented();
  read.resolve({ text: 'stale', shareable: false });
  status.resolve({ permissions: { screenRecording: true, accessibility: false } });
  await setImmediate();
  assert.equal(sent().length, 1);
  f.viewer.input(enterKey);
  assert.deepEqual(sent().map(m => m.event), [undefined, enterKey]);
});

test('rd/control permission: recording revoked after the first draw, no main-link push', async t => {
  const f = await permissionLane(t, () => ({
    ...ready, permissionsReady: false, permissions: { screenRecording: false, accessibility: true },
  }));
  await setImmediate();
  assert.equal(f.state.issue, 'permission');
  assert.equal(f.state.phase, 'stopped');
  assert.equal(f.state.hasPicture, false);
  f.tick(16000);
  assert.equal(f.requests(), 0);
  assert.equal(f.disposed, 1);

  // Restore the previous dial before installing the replacement viewer's mock.
  t.mock.restoreAll();
  f.choices.openedByUser();
  const restored = await binary(t, f.choices);
  restored.ready();
  restored.video(1);
  restored.presented();
  assert.equal(restored.state.hasPicture, true);
  assert.equal(restored.state.notice, '');
});

test('rd/control permission: accessibility alone leaves the stream and dismissible banner live', async t => {
  const f = await permissionLane(t, () => ({
    ...ready, permissionsReady: false, permissions: { screenRecording: true, accessibility: false },
  }));
  await setImmediate();
  assert.equal(f.sent('status').length, 2);
  f.tick(1500);
  assert.equal(f.requests(), 1);
  f.video(2);
  f.presented();
  assert.equal(f.state.notice, 'permission_lost');
  assert.equal(f.state.hasPicture, true);
  f.viewer.dismissPermission();
  f.tick(15000);
  assert.equal(f.state.notice, '');
  assert.equal(f.state.phase, 'live');
  assert.equal(f.requests(), 1);
});

test('rd/control permission: a restored picture beats a late denial from the main link', async t => {
  const status = Promise.withResolvers();
  const f = await permissionLane(t, () => status.promise);
  const previous = f.presented;
  f.tick(1500);
  f.video(2);
  assert.notEqual(f.presented, previous);
  f.presented();
  status.resolve({ ...ready, permissionsReady: false, permissions: { screenRecording: false, accessibility: true } });
  await setImmediate();
  f.tick(16000);
  assert.equal(f.state.phase, 'live');
  assert.equal(f.state.hasPicture, true);
  assert.equal(f.requests(), 1);
  f.deny();
  await setImmediate();
  assert.equal(f.state.issue, 'permission');
});

test('rd/control permission: offline status and unpresented packets cannot keep a frozen picture alive', async t => {
  const f = await permissionLane(t, () => { throw new Error('offline'); });
  await setImmediate();
  const oldDraw = f.presented;
  f.tick(1500);
  f.video(2, 1);
  f.video(3, 0, 'config');
  f.control('notice', { code: 'display_ready' });
  f.tick(2500);
  f.deny();
  f.viewer.dismissPermission();
  f.video(4);
  oldDraw();
  f.tick(10999);
  assert.equal(f.state.phase, 'live');
  assert.equal(f.requests(), 2);
  assert.equal(f.sent('status').length, 2);
  f.tick(1);
  assert.equal(f.state.issue, 'permission');
  assert.equal(f.state.hasPicture, false);
});

test('rd/control permission: a pending check belongs only to the picture that was visible', async t => {
  const status = Promise.withResolvers();
  const f = await permissionLane(t, () => status.promise);
  f.video(2);
  const lateDraw = f.presented;
  assert.equal(f.sent('status').length, 2);
  f.control('notice', { code: 'screen_locked' });
  status.resolve({ ...ready, permissionsReady: false, permissions: { screenRecording: true, accessibility: false } });
  await setImmediate();
  lateDraw();
  f.tick(16000);
  assert.equal(f.state.phase, 'live');
  assert.equal(f.state.lockCover, true);
  f.control('notice', { code: 'screen_unlocked' });
  lateDraw();
  f.tick(15000);
  assert.equal(f.state.issue, 'timeout');
});

test('rd/control permission: a lock-screen picture can freeze too, but only expires after unlock', async t => {
  const f = await permissionLane(t, () => { throw new Error('offline'); });
  f.control('notice', { code: 'screen_locked', afterSeq: 1 });
  f.video(2);
  f.presented();
  f.deny();
  f.viewer.dismissPermission();
  f.tick(20000);
  assert.equal(f.state.phase, 'live');
  f.control('notice', { code: 'screen_unlocked' });
  f.tick(14999);
  assert.equal(f.state.phase, 'live');
  f.tick(1);
  assert.equal(f.state.issue, 'permission');
});

for (const queued of [true, false]) {
  test('rd/control permission: a capture failure that recovers restarts the check, queued=' + queued, async t => {
    for (const recovers of [true, false]) {
      const f = await permissionLane(t, () => { throw new Error('offline'); });
      const inputs = () => f.messages.filter(m => m.type === 'input').length;
      if (queued) f.video(2);
      f.control('notice', { code: 'capture_failed' });
      if (queued) f.presented();
      f.tick(20000);
      assert.equal(f.state.phase, 'live');
      f.control('notice', { code: 'display_ready' });
      f.viewer.input(enterKey);
      assert.equal(inputs(), 0);
      const before = f.requests();
      f.tick(1500);
      assert.equal(f.requests(), before + 1);
      if (recovers) {
        f.video(30000);
        f.presented();
        f.viewer.input(enterKey);
        assert.equal(inputs(), 1);
      }
      f.tick(13500);
      assert.equal(f.state.phase, recovers ? 'live' : 'stopped');
      if (!recovers) assert.equal(f.state.issue, 'permission');
      t.mock.restoreAll();
      t.mock.timers.reset();
    }
  });
}

for (const end of ['denied', 'fresh picture', 'nothing']) {
  test('rd/control permission: a picture from before the check only lifts an old lock, then ' + end, async t => {
    const status = Promise.withResolvers();
    const f = await permissionLane(t, () => status.promise, 1000);
    const inputs = () => f.messages.filter(m => m.type === 'input').length;
    f.control('notice', { code: 'screen_locked' });
    f.tick(500);
    f.video(2, 0, 'jpeg', 500000);
    f.presented();
    assert.equal(f.state.lockCover, false);
    assert.equal(f.state.hasPicture, true);
    f.viewer.input(enterKey);
    assert.equal(inputs(), 0);
    if (end === 'denied') {
      status.resolve({ ...ready, permissionsReady: false, permissions: { screenRecording: false } });
      await setImmediate();
      assert.equal(f.state.issue, 'permission');
      return;
    }
    status.reject(new Error('offline'));
    await setImmediate();
    f.tick(20000);
    assert.equal(f.state.phase, 'live');
    f.control('notice', { code: 'screen_unlocked' });
    f.tick(1500);
    if (end === 'fresh picture') {
      f.video(3, 0, 'jpeg', 22000000);
      f.presented();
      f.viewer.input(enterKey);
      assert.equal(inputs(), 1);
    }
    f.tick(13500);
    assert.equal(f.state.phase, end === 'nothing' ? 'stopped' : 'live');
    if (end === 'nothing') assert.equal(f.state.issue, 'permission');
  });
}

test('live permission loss keeps video running and can be dismissed even when status arrives first', async t => {
  for (const statusFirst of [false, true]) {
    const f = fixture(t);
    await f.start();
    f.frame(1);
    f.presented();
    if (statusFirst) f.emit('status', { status: { ...ready, permissionsReady: false } });
    f.emit('notice', { code: 'permission_lost' });
    assert.equal(f.state.notice, 'permission_lost');
    assert.equal(f.state.phase, 'live');
    assert.equal(f.state.hasPicture, true);
    f.frame(2);
    assert.deepEqual(f.packets.map(p => p.seq), [1, 2]);
    f.viewer.dismissPermission();
    assert.equal(f.state.notice, '');
    assert.equal(f.disposed, 0);
    f.emit('notice', { code: 'permission_lost' });
    assert.equal(f.state.notice, 'permission_lost');
    f.emit('notice', { code: 'display_asleep' });
    f.viewer.dismissPermission();
    assert.equal(f.state.notice, 'display_asleep');
    f.emit('notice', { code: 'permission_lost' });
    assert.equal(f.state.issue, 'permission');
    assert.equal(f.state.phase, 'stopped');
  }
});

test('permission loss before a draw and disconnect release the binding once and drop further input and video', async t => {
  for (const reason of ['permission', 'disconnected']) {
    const f = fixture(t);
    await f.start();
    f.frame(1);
    if (reason !== 'permission') f.presented();
    if (reason === 'permission') f.emit('notice', { code: 'permission_lost' });
    else f.emit('closed');
    const sent = f.calls.length;
    f.viewer.close('paused');
    f.viewer.input(move);
    f.viewer.setQuality('crisp');
    f.frame(2);
    f.emit('modeChanged', { mode: 'control' });
    assert.equal(f.state.issue, reason);
    assert.equal(f.state.control, false);
    assert.equal(f.disposed, 1);
    assert.equal(f.packets.length, 1);
    assert.equal(f.calls.length, sent);
  }
});

test('a missing first frame times out and a retry uses a fresh binding and JPEG request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  await f.start();
  assert.equal(f.state.phase, 'opening');
  t.mock.timers.tick(15001);
  assert.equal(f.state.issue, 'timeout');
  const next = fixture(t);
  Object.assign(next.choices, { quality: 'smooth', jpeg: true });
  await next.start(true);
  next.frame(1);
  next.presented();
  assert.equal(next.state.phase, 'live');
  assert.equal(next.sent('open')[0].codec, 'jpeg');
  assert.equal(next.sent('open')[0].quality, 'smooth');
  assert.equal(next.binding.options.bypassPeerBackoff, true);
  assert.equal(f.disposed, 1);
});

test('frames that never reach the screen time out rather than leave it blank', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  await f.start();
  f.frame(1);
  f.frame(2);
  f.viewer.input(move);
  assert.equal(f.state.phase, 'opening');
  assert.deepEqual(f.sent('input'), []);
  const shown = fixture(t);
  await shown.start();
  shown.frame(1);
  shown.presented();
  t.mock.timers.tick(15001);
  assert.equal(f.state.issue, 'timeout');
  assert.equal(f.disposed, 1);
  assert.equal(shown.state.phase, 'live');
});

test('an unavailable backup node explains the first failure without ending retries on the other routes', async t => {
  const r = reconnecting(t);
  const keys = currentCryptoPrimitives();
  const hostKey = encodeBase64Url((await keys.generateX25519KeyPair()).publicKey);
  const deviceKey = await keys.generateX25519KeyPair();
  const origin = 'https://owner.invalid';
  const relay = { id: 'a'.repeat(26), urls: [origin], own: { url: origin } };
  for (const route of ['direct', 'p2p', 'ownRelay']) {
    for (const reason of ['policy', 'signed-out', 'host-signed-out', 'unsupported', 'no-node']) {
      let attempts = 0;
      const miss = async () => { attempts++; throw new Error('temporary'); };
      const options = {
        host: { id: hostKey, hostKey, addresses: route === 'direct' ? [{ host: 'one.invalid', port: 12345 }] : [],
          relay }, deviceKey, dialer: { dialDirect: miss, dialRelay: miss },
        relayTargets: route === 'ownRelay' ? [{ origin, pin: null, own: true, sendsToken: false }] : [],
        openPeer: route === 'p2p' ? miss : undefined,
        controlFeatures: ['data-lane', 'p2p-data', ...(reason === 'unsupported' ? [] : ['rd-relay-v1'])],
        rd: { check: () => reason }, lastRoute: route,
      };
      const failure = await ClientDataLane.dial(options, { viewerId: 'rd_0123456789abcdef' }).catch(e => e);
      assert.ok(failure instanceof DataLaneFailure, String(failure?.stack ?? failure));
      assert.equal(attempts, 1, route);
      assert.equal(failure.relay, reason, 'keep the explanation for a first opening');
      const state = { issue: 'restricted', failure };
      r.stopped(false, state);
      assert.equal(r.active, false, 'an initial miss waits for the user');
      r.stopped(true, { route, lost: true });
      t.mock.timers.tick(0);
      r.stopped(false, state);
      assert.equal(r.active, true, route + ' can return despite ' + reason);
      const before = r.opened;
      r.wait(1000);
      assert.equal(r.opened, before + 1);
      r.stop();
    }
  }
});

function offerLane(t, connect) {
  return t.mock.method(ClientDataLane, 'dial', async (options, request) => {
    const lane = connect(options);
    await request.attach?.(lane);
    return lane;
  });
}

// Keep the real binary session, packet decoders and input gate. Replace only the dialed lane.
async function binary(t, choices, modern = false, hostAnswers, route = 'p2p', node, statusDisplays, early = []) {
  const f = fixture(t, 'cloud', '1.1.1', choices);
  if (statusDisplays !== undefined) f.answers.status = () => ({ ...ready, displays: statusDisplays });
  f.binding.link.features = [DATA_LANE_FEATURE, ...(modern ? ['remote-desktop-replaces'] : [])];
  f.binding.link.hostAnswers = hostAnswers;
  f.messages = [];
  f.laneClosed = 0;
  const decoder = new RemoteDesktopControlDecoder();
  const streams = new Map();
  const dial = offerLane(t, options => {
    options.onStage('direct');
    options.onStage(route);
    return {
      node,
      async openStream(target, config) {
        const channel = target.channel;
        if (channel === 'rd/control') {
          f.meta = config.meta;
          f.id = config.meta.viewerId;
        }
        assert.equal(config.meta.viewerId, f.id);
        if (channel === 'rd/video') {
          for (const message of early) {
            streams.get('rd/control')(encodeRemoteDesktopControlMessage({ viewerId: f.id, ...message }));
          }
        }
        return {
          onData(callback) { streams.set(channel, callback); },
          onEnd(callback) { f.end = callback; },
          onClose(callback) { f.fail = callback; },
          consume() {},
          async write(bytes) {
            const result = decoder.push(bytes);
            assert.ok(result.ok);
            f.messages.push(...result.messages);
            if (result.messages[0]?.type === 'clipboard') await f.hold;
            if (result.messages[0]?.type === 'input' && f.inputHold) await f.inputHold;
          },
        };
      },
      close() { f.laneClosed++; },
    };
  });
  await f.start(true);
  f.request = dial.mock.calls[0].arguments[1];
  assert.equal(dial.mock.calls[0].arguments[0].bypassPeerBackoff, true);
  assert.deepEqual([...streams.keys()], ['rd/control', 'rd/video']);
  assert.equal(f.state.route, route);
  f.control = (type, data = {}) => streams.get('rd/control')(
    encodeRemoteDesktopControlMessage({ type, viewerId: f.id, ...data }));
  f.video = (seq, index = 0, kind = 'jpeg', timestampUs = seq * 1000) =>
    streams.get('rd/video')(encodeRemoteDesktopVideoFrame({ ...frame(seq, index, kind), timestampUs }));
  f.ready = () => f.control('session.ready', { mode: 'control', activeDisplayIndex: 0, displays });
  return f;
}

test('a host without separate video keeps playing an unlisted active display until the user switches', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const f = await binary(t);
  f.control('session.ready', { mode: 'control', activeDisplayIndex: 1, displays });
  f.video(1, 1);
  f.presented();
  f.control('displays.changed', { activeDisplayIndex: 1, displays: [displays[0]] });
  f.now += 60000;
  t.mock.timers.tick(60000);
  f.video(2, 1);
  assert.equal(f.state.hasPicture, true);
  assert.deepEqual(f.packets.map(p => p.seq), [1, 2]);
  assert.deepEqual(f.state.screens, [0, 1]);
  f.viewer.selectDisplay(0);
  await setImmediate();
  assert.deepEqual(f.messages.filter(m => m.type === 'session.selectDisplay').map(m => m.displayIndex), [0]);
});

for (const lane of ['binary', 'legacy']) {
  test(lane + ' omits unchosen quality and sends the first Auto only once', async t => {
    const choices = new DesktopChoices();
    const saved = [];
    choices.saveQuality = value => saved.push(value);
    const connect = async () => {
      if (lane === 'binary') {
        const f = await binary(t, choices);
        f.ready();
        return { f, params: f.meta, updates: () => f.messages.filter(m => m.type === 'session.setQuality') };
      }
      const f = fixture(t, 'direct', '1.1.1', choices);
      await f.start();
      return { f, params: f.sent('open')[0], updates: () => f.sent('setQuality') };
    };
    const first = await connect();
    assert.equal(Object.hasOwn(first.params, 'quality'), false);
    assert.equal(first.f.state.quality, undefined);
    assert.deepEqual(first.updates(), []);
    first.f.viewer.close('paused');
    const again = await connect();
    assert.equal(Object.hasOwn(again.params, 'quality'), false);
    again.f.viewer.setQuality('auto');
    again.f.viewer.setQuality('auto');
    await setImmediate();
    assert.deepEqual(again.updates().map(m => m.quality), ['auto']);
    assert.deepEqual(saved, ['auto']);
    again.f.viewer.close('paused');
    const last = await connect();
    assert.equal(last.params.quality, 'auto');
    assert.deepEqual(last.updates(), []);
    assert.deepEqual(saved, ['auto']);
    assert.equal(last.f.sent('takeOver').length, 0);
  });
}

test('only the active viewer saves quality and an older reply cannot replace Auto', async t => {
  const f = fixture(t);
  const saved = [];
  f.choices.saveQuality = q => saved.push(q);
  const crisp = Promise.withResolvers();
  f.answers.setQuality = p => p.quality === 'crisp' ? crisp.promise : {};
  await f.start();
  f.viewer.setQuality('crisp');
  f.viewer.setQuality('auto');
  crisp.resolve({ quality: 'crisp' });
  await setImmediate();
  f.watching = false;
  f.viewer.setQuality('native');
  f.watching = true;
  f.binding.allowed = () => false;
  f.viewer.setQuality('smooth');
  f.viewer.close('paused');
  f.viewer.setQuality('native');
  assert.deepEqual(saved, ['crisp', 'auto']);
  assert.deepEqual(f.sent('setQuality').map(m => m.quality), saved);
  assert.equal(f.choices.quality, 'auto');
});

test('a resolution retry uses Smooth on just one opening and preserves the manual choice', async t => {
  for (const quality of [undefined, 'native']) {
    const choices = new DesktopChoices();
    choices.quality = quality;
    choices.smoothOnce = true;
    choices.saveQuality = assert.fail;
    const retry = await binary(t, choices);
    assert.equal(retry.meta.quality, 'smooth');
    retry.ready();
    retry.viewer.close('paused');
    assert.equal(choices.quality, quality);
    const next = fixture(t, 'direct', '1.1.1', choices);
    await next.start(true);
    assert.equal(Object.hasOwn(next.sent('open')[0], 'quality'), quality !== undefined);
    assert.equal(next.sent('open')[0].quality, quality);
  }
});

test('the host sends the keys the phone shows, without swapping Ctrl and Command', async t => {
  const legacy = fixture(t);
  await legacy.start();
  assert.equal(legacy.sent('open')[0].mapPrimaryModifier, false);
  const lane = await binary(t);
  assert.equal(lane.meta.mapPrimaryModifier, false);
});

// What a computer names, and whether it takes the count of a click.
const NAMED = [
  [['input.clicks'], true],
  [undefined, false],
  [['input.other', 'input.clicks'], true],
  [[], false],
  [['input.clicks'], true],
  ['input.clicks', false],
  [['input.clicks'], true],
  [{ 0: 'input.clicks', length: 1 }, false],
  [[1, null, ['input.clicks'], 'Input.Clicks'], false],
  [null, false],
];
const secondClick = { kind: 'mouseButton', button: 'left', action: 'click', x: 0.5, y: 0.5, clicks: 2 };

test('a computer takes the count of a click only when it says so as the desktop opens', async t => {
  for (const [capabilities, counts] of NAMED) {
    const f = fixture(t);
    f.answers.open = () => ({ ...opened, capabilities });
    await f.start();
    f.frame(1);
    f.presented();
    assert.equal(f.state.phase, 'live');
    assert.equal(f.state.countsClicks, counts, JSON.stringify(capabilities));
    f.viewer.input(secondClick);
    assert.deepEqual(f.sent('input'), [{ viewerId, event: secondClick }]);
  }
});

test('every ready message on the lane says anew whether the computer takes the count of a click', async t => {
  const f = await binary(t);
  assert.equal(f.state.countsClicks, false);
  f.ready();
  f.video(1);
  f.presented();
  // A computer sends another one when its plugin starts, which can be another version by then.
  for (const [capabilities, counts] of NAMED) {
    f.control('session.ready', { mode: 'control', activeDisplayIndex: 0, displays, capabilities });
    assert.equal(f.state.countsClicks, counts, JSON.stringify(capabilities));
    // Nothing else says.
    f.control('mode.changed', { mode: 'control' });
    f.control('displays.changed', { activeDisplayIndex: 0, displays });
    assert.equal(f.state.countsClicks, counts);
  }
  f.viewer.input(secondClick);
  assert.deepEqual(f.messages.at(-1), { type: 'input', event: secondClick });
});

test('a reopened desktop goes by what the computer says then', async t => {
  let choices;
  for (const capabilities of [['input.clicks'], undefined, ['input.clicks']]) {
    const f = fixture(t, 'direct', '1.1.1', choices);
    f.answers.open = () => ({ ...opened, capabilities });
    await f.start(!!choices);
    assert.equal(f.state.countsClicks, !!capabilities);
    choices = f.choices;
    f.viewer.lose();
  }
});

test('a viewer that only looks on sends no click to a computer that takes the count', async t => {
  const legacy = fixture(t);
  legacy.answers.open = () => ({ ...opened, mode: 'view', capabilities: ['input.clicks'] });
  legacy.choices.viewOnly = true;
  await legacy.start();
  legacy.frame(1);
  legacy.presented();
  assert.equal(legacy.state.countsClicks, true);
  legacy.viewer.input(secondClick);
  assert.deepEqual(legacy.sent('input'), []);
  const lane = await binary(t);
  lane.control('session.ready', { mode: 'view', activeDisplayIndex: 0, displays, capabilities: ['input.clicks'] });
  lane.video(1);
  lane.presented();
  assert.deepEqual([lane.state.phase, lane.state.countsClicks, lane.state.control], ['live', true, false]);
  lane.viewer.input(secondClick);
  assert.equal(lane.messages.some(m => m.type === 'input'), false);
});

test('capture failure covers an old picture, blocks input and ends on ready or a fresh draw', async t => {
  for (const ready of [true, false]) {
    const f = await binary(t);
    f.ready();
    f.video(1);
    const old = f.presented;
    old();
    const notice = code => f.control('notice', { code, message: '' });
    notice('capture_failed');
    notice('display_waiting');
    notice('future_notice');
    old();
    f.video(2, 0, 'config');
    f.viewer.input(move);
    f.viewer.input(enterKey);
    assert.equal(f.state.notice, 'capture_failed');
    assert.ok(!f.messages.some(m => m.type === 'input'));
    if (ready) notice('display_ready');
    else {
      f.video(3);
      assert.equal(f.state.notice, 'capture_failed');
      f.presented();
    }
    assert.equal(f.state.notice, '');
    notice('future_notice');
    assert.equal(f.state.notice, '');
  }
});

test('capture failure suspends the first picture timeout and ready restarts it', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  await f.start();
  f.emit('notice', { code: 'capture_failed', message: '' });
  t.mock.timers.tick(30000);
  assert.equal(f.state.notice, 'capture_failed');
  assert.equal(f.state.phase, 'opening');
  f.emit('notice', { code: 'display_ready' });
  assert.equal(f.state.notice, '');
  t.mock.timers.tick(15000);
  assert.equal(f.state.issue, 'timeout');
});

test('an early capture failure clears on the first draw even without a ready notice', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  f.answers.open = () => {
    f.emit('notice', { code: 'capture_failed', message: '' });
    return opened;
  };
  await f.start();
  t.mock.timers.tick(16000);
  assert.equal(f.state.notice, 'capture_failed');
  f.frame(1);
  assert.equal(f.state.notice, 'capture_failed');
  f.presented();
  assert.equal(f.state.notice, '');
  assert.equal(f.state.hasPicture, true);
});

test('numbered locks end sleep, request a fresh frame and never expire on the login screen', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await binary(t);
  const requests = () => f.messages.filter(m => m.type === 'video.requestKeyframe').length;
  f.ready();
  f.control('notice', { code: 'display_asleep' });
  f.control('notice', { code: 'screen_locked', afterSeq: 7 });
  assert.equal(f.state.awaitingWake, false);
  assert.equal(f.state.notice, 'screen_locked');
  f.control('notice', { code: 'display_asleep' });
  assert.equal(f.state.awaitingWake, true);
  f.viewer.input(keyEvent('ShiftLeft', 'press'));
  const before = requests();
  f.control('notice', { code: 'screen_locked', afterSeq: 9 });
  assert.equal(f.state.notice, 'screen_locked');
  assert.equal(f.state.numberedLock, true);
  assert.equal(f.state.awaitingWake, false);
  assert.equal(requests(), before + 1);
  f.video(9);
  f.presented();
  assert.equal(f.state.lockCover, true);
  t.mock.timers.tick(20000);
  assert.equal(requests(), before + 1);
  assert.notEqual(f.state.phase, 'stopped');
  f.video(10);
  assert.equal(f.state.lockCover, true);
  f.presented();
  assert.equal(f.state.lockCover, false);
  assert.equal(f.state.screenLocked, true);
});

for (const mode of ['control', 'view']) {
  test('unlock restarts a full 15 seconds with immediate, 1.5s and 4s requests in ' + mode, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = await binary(t);
    const tick = ms => { f.now += ms; t.mock.timers.tick(ms); };
    const requests = () => f.messages.filter(m => m.type === 'video.requestKeyframe').length;
    f.control('session.ready', { mode, activeDisplayIndex: 0, displays });
    tick(1000);
    f.control('notice', { code: 'screen_locked', afterSeq: 7 });
    tick(20000);
    assert.notEqual(f.state.phase, 'stopped');
    const before = requests();
    f.control('notice', { code: 'screen_unlocked' });
    assert.equal(f.state.lockCover, true);
    assert.equal(f.state.screenLocked, false);
    assert.equal(requests(), before + 1);
    tick(1499);
    assert.equal(requests(), before + 1);
    tick(1);
    assert.equal(requests(), before + 2);
    f.control('notice', { code: 'screen_unlocked' });
    tick(2499);
    assert.equal(requests(), before + 2);
    tick(1);
    assert.equal(requests(), before + 3);
    tick(10999);
    assert.notEqual(f.state.phase, 'stopped');
    tick(1);
    assert.equal(f.state.issue, 'timeout');
    assert.equal(f.state.phase, 'stopped');
    assert.equal(requests(), before + 3);
  });
}

test('unlock keeps input and clipboard covered until a fresh draw, which cancels both retries', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await clipboardLane(t);
  const requests = () => f.messages.filter(m => m.type === 'video.requestKeyframe').length;
  f.control('notice', { code: 'screen_locked', afterSeq: 1 });
  f.control('notice', { code: 'display_asleep' });
  f.control('notice', { code: 'screen_unlocked' });
  assert.equal(f.state.awaitingWake, false);
  assert.equal(f.state.notice, '');
  const before = requests();
  f.receive(11, 0, 1, 'before draw');
  f.viewer.input(move);
  await setImmediate();
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.actions(), []);
  f.video(2);
  f.presented();
  f.receive(12, 0, 1, 'after draw');
  f.viewer.input(move);
  await setImmediate();
  assert.deepEqual(f.writes, ['after draw']);
  assert.deepEqual(f.actions().map(m => m.event), [move]);
  t.mock.timers.tick(16000);
  assert.equal(f.state.phase, 'live');
  assert.equal(requests(), before);
});

for (const end of ['display_asleep', 'screen_locked', 'legacy lock', 'permission_lost', 'paused']) {
  test('the unlock retries and deadline stop on ' + end, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture(t);
    await f.start();
    f.frame(1);
    f.presented();
    f.emit('notice', { code: 'screen_locked', afterSeq: 1 });
    const requests = () => f.sent('requestKeyframe').length;
    const before = requests();
    f.emit('notice', { code: 'screen_unlocked' });
    assert.equal(requests(), before + 1);
    if (end === 'paused') f.viewer.close('paused');
    else if (end === 'legacy lock') f.emit('notice', { code: 'screen_locked' });
    else f.emit('notice', { code: end, afterSeq: 2 });
    f.now += 1000;
    t.mock.timers.tick(1000); // A legacy lock can have its own throttled keyframe request.
    const count = requests();
    f.now += 16000;
    t.mock.timers.tick(16000);
    assert.equal(requests(), count);
    if (end === 'permission_lost' || end === 'paused') {
      assert.equal(f.state.issue, end === 'paused' ? 'paused' : 'permission');
    } else assert.equal(f.state.phase, 'live');
  });
}

test('unlock queued before video opens keeps both retries and skips the startup resume', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await binary(t, undefined, true, undefined, 'p2p', undefined, displays, [
    { type: 'session.ready', mode: 'control', activeDisplayIndex: 0, displays },
    { type: 'notice', code: 'screen_locked', afterSeq: 3 },
    { type: 'notice', code: 'screen_unlocked' },
  ]);
  const requests = () => f.messages.filter(m => m.type === 'video.requestKeyframe').length;
  const tick = ms => { f.now += ms; t.mock.timers.tick(ms); };
  assert.equal(f.state.lockCover, true);
  assert.equal(requests(), 2, 'one on lock, one immediately on unlock');
  tick(1500);
  assert.equal(requests(), 3);
  tick(2500);
  assert.equal(requests(), 4);
  assert.ok(!f.messages.some(m => m.type === 'video.pause'));
  tick(10999);
  assert.notEqual(f.state.phase, 'stopped');
  tick(1);
  assert.equal(f.state.issue, 'timeout');
});

for (const delay of [500, 5000]) {
  test('switch confirmation ' + delay + ' ms after unlock takes over retries without moving the deadline', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = await binary(t);
    const tick = ms => { f.now += ms; t.mock.timers.tick(ms); };
    const requests = () => f.messages.filter(m => m.type === 'video.requestKeyframe').length;
    f.ready();
    f.video(1);
    f.presented();
    f.viewer.selectDisplay(1);
    await setImmediate();
    f.control('notice', { code: 'screen_locked', afterSeq: 1 });
    tick(20000);
    f.control('notice', { code: 'screen_unlocked' });
    tick(delay);
    assert.equal(requests(), 0, 'no request for the previous display');
    f.control('displays.changed', { activeDisplayIndex: 1, displays });
    assert.equal(f.state.screen, 1);
    assert.equal(requests(), 1);
    tick(1499);
    assert.equal(requests(), 1);
    tick(1);
    assert.equal(requests(), 2);
    tick(2500);
    assert.equal(requests(), 3);
    tick(10999 - delay);
    assert.ok(!f.messages.some(m => m.type === 'video.pause'));
    assert.notEqual(f.state.phase, 'stopped');
    tick(1);
    assert.equal(f.state.issue, 'timeout');
  });
}

for (const order of [['switch', 'sleep'], ['sleep', 'switch']]) {
  test('waiting for Wake never times out when ' + order.join(' and ') + ' beat the first video stream', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const steps = {
      switch: { type: 'displays.changed', activeDisplayIndex: 1, displays },
      sleep: { type: 'notice', code: 'display_asleep' },
    };
    const f = await binary(t, undefined, false, undefined, 'p2p', undefined, undefined, [
      { type: 'session.ready', mode: 'control', activeDisplayIndex: 0, displays }, ...order.map(step => steps[step]),
    ]);
    const tick = ms => { f.now += ms; t.mock.timers.tick(ms); };
    assert.equal(f.state.screen, 1);
    tick(20000);
    assert.notEqual(f.state.phase, 'stopped');
    assert.equal(f.state.awaitingWake, true);
    const wake = keyEvent('ShiftLeft', 'press');
    f.viewer.input(wake);
    assert.deepEqual(f.messages.filter(m => m.type === 'input').map(m => m.event), [wake]);
    assert.ok(!f.messages.some(m => m.type === 'video.pause'));
    f.video(21000, 1);
    tick(14999);
    assert.notEqual(f.state.phase, 'stopped');
    if (order[0] === 'switch') {
      f.presented();
      assert.equal(f.state.hasPicture, true);
    }
    tick(1);
    assert.equal(f.state.phase, order[0] === 'switch' ? 'live' : 'stopped');
  });
}

for (const confirmed of [true, false]) {
  test('a sleeping display selected during opening waits for Wake only once confirmed=' + confirmed, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const choices = new DesktopChoices();
    Object.assign(choices, { screen: 1, displayId: 11, listed: true });
    const rows = [{ index: 0, id: 10 }, { index: 1, id: 11 }];
    const f = await binary(t, choices, false, undefined, 'p2p', undefined, undefined, [
      { type: 'session.ready', mode: 'control', activeDisplayIndex: 0, displays: rows },
      { type: 'notice', code: 'display_asleep' },
    ]);
    await setImmediate();
    assert.deepEqual(f.messages.filter(m => m.type === 'session.selectDisplay').map(m => m.displayIndex), [1]);
    assert.equal(f.state.awaitingWake, false);
    t.mock.timers.tick(14999);
    assert.notEqual(f.state.phase, 'stopped');
    if (confirmed) f.control('displays.changed', { activeDisplayIndex: 1, displays: rows });
    assert.equal(f.state.awaitingWake, confirmed);
    t.mock.timers.tick(20000);
    assert.equal(f.state.phase === 'stopped', !confirmed);
    if (!confirmed) assert.equal(f.state.issue, 'timeout');
  });
}

test('unlock restarts the deadline even when a display switch has not been confirmed', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await binary(t);
  f.ready();
  f.video(1);
  f.presented();
  f.viewer.selectDisplay(1);
  await setImmediate();
  f.control('notice', { code: 'screen_locked', afterSeq: 1 });
  t.mock.timers.tick(20000);
  assert.equal(f.state.lockCover, true);
  f.control('notice', { code: 'screen_unlocked' });
  t.mock.timers.tick(14999);
  assert.notEqual(f.state.phase, 'stopped');
  assert.equal(f.state.hasPicture, false);
  t.mock.timers.tick(1);
  assert.equal(f.state.issue, 'timeout');
});

test('a queued frame cannot extend the unlock deadline while the canvas is still covered', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  await f.start();
  f.frame(1);
  f.presented();
  f.emit('notice', { code: 'display_asleep' });
  f.emit('notice', { code: 'screen_locked' });
  f.emit('notice', { code: 'screen_unlocked' });
  f.now += 14000;
  t.mock.timers.tick(14000);
  f.frame(15000);
  f.viewer.input(move);
  assert.deepEqual(f.sent('input'), []);
  assert.equal(f.state.lockCover, true);
  t.mock.timers.tick(1000);
  assert.equal(f.state.issue, 'timeout');
  f.presented();
  assert.equal(f.state.hasPicture, false);
});

test('a locked picture ends the cover but clipboard sharing still waits for unlock', async t => {
  const f = await clipboardLane(t);
  f.control('notice', { code: 'screen_locked', afterSeq: 1 });
  f.video(2);
  f.presented();
  assert.equal(f.state.hasPicture, true);
  f.receive(1, 0, 1, 'locked');
  await setImmediate();
  assert.deepEqual(f.writes, []);
  f.control('notice', { code: 'screen_unlocked' });
  f.receive(2, 0, 1, 'unlocked');
  await setImmediate();
  assert.deepEqual(f.writes, ['unlocked']);
});

test('sleep over a lock keeps the old desktop covered until the lock picture is drawn', async t => {
  const f = await binary(t);
  f.ready();
  f.video(1);
  f.presented();
  const notice = code => f.control('notice', { code, afterSeq: 2 });
  notice('screen_locked');
  assert.equal(f.state.hasPicture, false);
  assert.equal(f.state.lockCover, true);
  f.viewer.input(move);
  notice('display_asleep');
  assert.equal(f.state.lockCover, true);
  assert.equal(f.state.screenLocked, true);
  assert.equal(f.state.awaitingWake, true);
  assert.equal(f.state.notice, 'display_asleep');
  const wake = keyEvent('ShiftLeft', 'press');
  f.viewer.input(wake);
  assert.deepEqual(f.messages.filter(m => m.type === 'input').map(m => m.event), [wake]);
  notice('screen_locked');
  assert.equal(f.state.hasPicture, false);
  assert.equal(f.state.notice, 'screen_locked');
  assert.equal(f.state.awaitingWake, false, 'the numbered lock means the display is awake');
  f.viewer.input(move);
  f.viewer.input(wake);
  assert.deepEqual(f.messages.filter(m => m.type === 'input').map(m => m.event), [wake]);
  f.video(2);
  f.presented();
  assert.equal(f.state.hasPicture, false);
  f.video(3);
  assert.equal(f.state.hasPicture, false);
  f.presented();
  assert.equal(f.state.hasPicture, true);
  assert.equal(f.state.lockCover, false);
  assert.equal(f.state.screenLocked, true);
  assert.equal(f.state.notice, '');
  notice('screen_unlocked');
  assert.equal(f.state.screenLocked, false);
  assert.equal(f.state.notice, '');
});

test('a mouse can wake a sleeping legacy host under the lock cover without uncovering an old picture', async t => {
  const f = fixture(t);
  await f.start();
  f.frame(1);
  f.presented();
  f.now += 100;
  f.emit('notice', { code: 'screen_locked' });
  const covered = f.presented;
  f.viewer.input(move);
  f.emit('notice', { code: 'display_asleep' });
  f.viewer.input(buttonEvent('click'));
  f.viewer.input(enterKey);
  f.viewer.input(move);
  assert.deepEqual(f.sent('input').map(p => p.event), [move]);
  f.emit('modeChanged', { mode: 'view' });
  f.viewer.input(move);
  assert.equal(f.sent('input').length, 1);
  f.frame(2);
  covered();
  assert.equal(f.state.lockCover, true);
  assert.equal(f.state.notice, 'display_asleep');
  f.frame(102);
  covered();
  assert.equal(f.state.lockCover, true);
  f.presented();
  assert.equal(f.state.lockCover, false);
  assert.equal(f.state.hasPicture, true);
  assert.equal(f.state.notice, '');
});

test('a ready notice after a quick unlock cannot expose the previous desktop', async t => {
  const f = await binary(t);
  f.ready();
  f.video(1);
  f.presented();
  f.control('notice', { code: 'screen_locked', afterSeq: 1 });
  for (const code of ['screen_unlocked', 'capture_failed', 'display_ready']) f.control('notice', { code });
  assert.equal(f.state.notice, '');
  assert.equal(f.state.hasPicture, false);
  f.video(2);
  f.presented();
  assert.equal(f.state.hasPicture, true);
  assert.equal(f.state.lockCover, false);
});

test('missing permissions during open use the permission card', async t => {
  const f = fixture(t);
  f.answers.open = () => { throw new LaneRequestError({ code: 'forbidden', dataReason: 'rd_permissions_missing', message: '' }); };
  await f.start();
  assert.equal(f.state.issue, 'permission');
});

test('display_ready clears only a pending display wait on the legacy viewer', async t => {
  const f = fixture(t);
  await f.start();
  const notice = code => f.emit('notice', { code, message: '' });
  notice('display_waiting');
  assert.equal(f.state.notice, 'display_waiting');
  f.emit('notice', { code: 'display_ready', viewerId: 'old' });
  notice('future_notice');
  notice('uipi_cleared');
  assert.equal(f.state.notice, 'display_waiting');
  notice('display_ready');
  assert.equal(f.state.notice, '');
  for (const code of ['screen_locked', 'screen_saver_protected', 'display_asleep', 'uipi_blocked']) {
    notice(code);
    notice('display_waiting');
    notice('display_ready');
    assert.equal(f.state.notice, code);
    if (code === 'screen_locked') {
      assert.equal(f.state.screenLocked, true);
      notice('screen_unlocked');
    }
  }
  notice('permission_lost');
  assert.equal(f.state.issue, 'permission');
});

test('a sleeping display wakes only on presentation of a fresh picture', async t => {
  const f = await binary(t);
  f.ready();
  f.video(1);
  const beforeSleep = f.presented;
  f.now += 100;
  f.control('notice', { code: 'display_asleep' });
  beforeSleep();
  f.control('notice', { code: 'display_ready' });
  f.video(50); // Captured before the notice, delivered after it.
  f.presented();
  f.video(150, 1);
  f.video(151, 0, 'config');
  assert.equal(f.state.notice, 'display_asleep');
  f.now += 100;
  f.video(201, 0, 'key');
  const firstWake = f.presented;
  assert.equal(f.state.notice, 'display_asleep');
  f.control('notice', { code: 'display_asleep' });
  firstWake();
  f.now += 100;
  f.video(301, 0, 'delta');
  beforeSleep();
  firstWake();
  assert.equal(f.state.notice, 'display_asleep');
  f.presented();
  assert.equal(f.state.notice, '');
  assert.equal(f.state.phase, 'live');
  f.viewer.selectDisplay(1);
  await setImmediate();
  f.control('displays.changed', { activeDisplayIndex: 1, displays });
  assert.equal(f.messages.filter(m => m.type === 'video.requestKeyframe').length, 1);
});

test('a numbered lock allows keyframe recovery on the login screen before unlock', async t => {
  const f = await binary(t);
  f.ready();
  f.video(1);
  f.presented();
  f.control('notice', { code: 'screen_locked', afterSeq: 1 });
  f.video(2);
  f.presented();
  assert.equal(f.state.lockCover, false);
  const requests = () => f.messages.filter(m => m.type === 'video.requestKeyframe').length;
  const before = requests();
  f.now += 1000;
  f.viewer.decodeFailed();
  assert.equal(requests(), before + 1);
  f.control('notice', { code: 'screen_unlocked' });
  assert.equal(requests(), before + 1);
});

test('a locked sleeping computer without a frame boundary can still wake on mouse movement', async t => {
  const f = fixture(t);
  await f.start();
  f.emit('notice', { code: 'display_asleep' });
  f.emit('notice', { code: 'screen_locked' });
  assert.equal(f.state.notice, 'display_asleep');
  assert.equal(f.state.awaitingWake, true);
  const wake = keyEvent('ShiftLeft', 'press');
  f.viewer.input(wake);
  f.viewer.input(move);
  f.viewer.input(enterKey);
  f.viewer.input(buttonEvent('click'));
  assert.deepEqual(f.sent('input').map(m => m.event), [wake, move]);
});

test('a numbered lock releases held keys and blocks wake moves until the fresh draw', async t => {
  const f = await binary(t);
  const inputs = () => f.messages.filter(m => m.type === 'input').map(m => m.event);
  f.ready();
  f.control('notice', { code: 'display_asleep' });
  f.viewer.input(keyEvent('ShiftLeft', 'down'));
  f.control('notice', { code: 'screen_locked', afterSeq: 1 });
  f.viewer.input(keyEvent('ShiftLeft', 'up'));
  f.viewer.input(move);
  f.viewer.input(enterKey);
  assert.deepEqual(inputs(), [keyEvent('ShiftLeft', 'down')]);
  f.video(1);
  f.control('notice', { code: 'screen_unlocked' });
  f.viewer.input(move);
  f.video(2);
  f.viewer.input(move);
  assert.equal(f.messages.filter(m => m.type === 'input.releaseAll').length, 1);
  assert.deepEqual(f.packets.map(p => p.seq), [2]);
  assert.equal(f.state.hasPicture, false);
  assert.deepEqual(inputs(), [keyEvent('ShiftLeft', 'down')]);
  f.presented();
  f.viewer.input(move);
  assert.equal(f.state.hasPicture, true);
  assert.deepEqual(inputs(), [keyEvent('ShiftLeft', 'down'), move]);
});

test('initial sleep allows wake input and releases, then waits for the new picture', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await binary(t);
  const inputs = () => f.messages.filter(m => m.type === 'input').map(m => m.event);
  f.ready();
  f.control('notice', { code: 'display_asleep' });
  t.mock.timers.tick(16000);
  assert.equal(f.state.phase, 'live');
  assert.equal(f.choices.lastRoute, undefined);
  assert.ok(!f.messages.some(m => m.type === 'video.pause' || m.type === 'video.requestKeyframe'));
  const down = keyEvent('ShiftLeft', 'down');
  const up = keyEvent('ShiftLeft', 'up');
  f.viewer.input(move);
  f.viewer.input(down);
  f.viewer.input(buttonEvent('click'));
  f.viewer.input({ kind: 'text', text: 'hidden' });
  f.viewer.input({ kind: 'key', code: 'KeyV', action: 'press', modifiers: ['meta'] });
  f.video(1);
  f.viewer.input(up);
  f.viewer.input(enterKey);
  f.viewer.input(move);
  assert.deepEqual(inputs(), [move, down, up]);
  f.presented();
  assert.equal(f.choices.lastRoute, 'p2p');
  f.viewer.input(enterKey);
  assert.deepEqual(inputs(), [move, down, up, enterKey]);
});

test('sleep does not suspend the deadline for an unconfirmed switch', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await binary(t);
  f.ready();
  f.video(1);
  f.presented();
  f.viewer.selectDisplay(1);
  await setImmediate();
  f.control('notice', { code: 'display_asleep' });
  f.viewer.input(move);
  f.viewer.input(keyEvent('ShiftLeft', 'press'));
  assert.equal(f.state.awaitingWake, false);
  assert.ok(!f.messages.some(m => m.type === 'input'));
  t.mock.timers.tick(15000);
  assert.equal(f.state.issue, 'timeout');
  assert.equal(f.state.awaitingWake, false);
});

for (const when of ['before confirmation', 'after confirmation', 'while locked', 'during unlock']) {
  test('confirmed switch allows Wake and stops waiting for a picture on sleep ' + when, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = await binary(t);
    const tick = ms => { f.now += ms; t.mock.timers.tick(ms); };
    const confirm = () => f.control('displays.changed', { activeDisplayIndex: 1, displays });
    const inputs = () => f.messages.filter(m => m.type === 'input').map(m => m.event);
    const wake = keyEvent('ShiftLeft', 'press');
    f.ready();
    f.video(1);
    f.presented();
    f.viewer.selectDisplay(1);
    await setImmediate();
    if (when === 'after confirmation' || when === 'during unlock') confirm();
    if (when === 'while locked' || when === 'during unlock') f.control('notice', { code: 'screen_locked', afterSeq: 1 });
    if (when === 'during unlock') f.control('notice', { code: 'screen_unlocked' });
    const before = f.messages.length;
    f.control('notice', { code: 'display_asleep' });
    if (when === 'before confirmation' || when === 'while locked') {
      tick(14000);
      confirm();
    }
    assert.equal(f.state.awaitingWake, true);
    assert.equal(f.state.hasPicture, false);
    f.viewer.input(move);
    f.viewer.input(buttonEvent('click'));
    f.viewer.input({ kind: 'wheel', deltaX: 0, deltaY: 3 });
    f.viewer.input(enterKey);
    f.viewer.input(wake);
    tick(5000);
    f.viewer.input(wake);
    assert.deepEqual(inputs(), [move, wake, wake]);
    f.control('mode.changed', { mode: 'view' });
    f.viewer.input(wake);
    assert.equal(inputs().length, 3);
    tick(15000);
    assert.notEqual(f.state.phase, 'stopped');
    assert.ok(!f.messages.slice(before).some(m => ['video.pause', 'video.requestKeyframe'].includes(m.type)));
    f.video(40000, 1);
    f.presented();
    assert.equal(f.state.hasPicture, true);
  });
}

test('a fresh packet restarts the draw timeout after a confirmed sleeping switch', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await binary(t);
  f.ready();
  f.video(1);
  f.presented();
  f.viewer.selectDisplay(1);
  await setImmediate();
  f.control('displays.changed', { activeDisplayIndex: 1, displays });
  f.control('notice', { code: 'display_asleep' });
  t.mock.timers.tick(20000);
  f.video(2, 1);
  assert.equal(f.state.awaitingWake, false);
  t.mock.timers.tick(14999);
  assert.notEqual(f.state.phase, 'stopped');
  t.mock.timers.tick(1);
  assert.equal(f.state.issue, 'timeout');
});

test('the next sleep uses the restarted capture clock and still accepts untimed video', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await binary(t);
  f.ready();
  f.video(1000);
  f.presented();
  for (const seq of [1, 2, 0]) {
    f.control('notice', { code: 'display_asleep' });
    if (seq === 0) {
      f.now += 3001;
      t.mock.timers.tick(3001);
    }
    f.video(seq);
    f.presented();
    assert.equal(f.state.notice, '');
  }
});

test('a second sleep cancels wake recovery and retires its draw callback', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  await f.start();
  const sleep = () => f.emit('notice', { code: 'display_asleep' });
  sleep();
  f.frame(1);
  const stale = f.presented;
  f.viewer.decodeFailed();
  f.viewer.decodeFailed();
  sleep();
  stale();
  f.viewer.decodeFailed();
  t.mock.timers.tick(16000);
  assert.equal(f.state.notice, 'display_asleep');
  assert.equal(f.sent('requestKeyframe').length, 1);
  f.frame(2);
  stale();
  f.viewer.input(enterKey);
  assert.deepEqual(f.sent('input'), []);
  t.mock.timers.tick(14000);
  f.frame(3);
  t.mock.timers.tick(1000);
  assert.equal(f.state.issue, 'timeout');
});

test('sleep retires pending paste and wheel input even across a late draw', async t => {
  const f = fixture(t);
  await f.start();
  f.frame(1);
  f.presented();
  f.frame(2);
  const stale = f.presented;
  const read = Promise.withResolvers();
  const wheel = { kind: 'wheel', deltaX: 0, deltaY: 3 };
  f.viewer.paste('darwin', () => read.promise);
  f.viewer.input(wheel);
  f.now += 100;
  f.emit('notice', { code: 'display_asleep' });
  f.emit('notice', { code: 'display_ready' });
  stale();
  f.frame(50);
  f.presented();
  let reads = 0;
  f.viewer.paste('darwin', async () => { reads++; });
  f.viewer.input(wheel);
  f.viewer.input(buttonEvent('click'));
  assert.equal(f.state.notice, 'display_asleep');
  assert.equal(reads, 0);
  assert.equal(f.sent('releaseAll').length, 1);
  f.frame(201);
  stale();
  f.viewer.input(wheel);
  f.presented();
  read.resolve({ text: 'late', shareable: false });
  await setImmediate();
  assert.deepEqual(f.sent('input'), []);
  f.viewer.input(wheel);
  assert.deepEqual(f.sent('input'), [{ viewerId, event: wheel }]);
});

test('stale timed replies cannot turn wake recovery into polling', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await binary(t);
  const tick = ms => { f.now += ms; t.mock.timers.tick(ms); };
  const requests = () => f.messages.filter(m => m.type === 'video.requestKeyframe').length;
  f.ready();
  f.video(1);
  f.presented();
  tick(500);
  f.control('notice', { code: 'display_asleep' });
  f.video(100);
  tick(300);
  assert.equal(requests(), 1);
  f.video(101);
  tick(1000);
  assert.equal(requests(), 1);
  // A later untimed reply still needs one request after arrival time becomes usable.
  f.video(102, 0, 'jpeg', 0);
  tick(1700);
  assert.equal(requests(), 1);
  tick(1);
  assert.equal(requests(), 2);
  f.video(103, 0, 'jpeg', 0);
  f.presented();
  assert.equal(f.state.hasPicture, true);
});

test('a wake refresh respects a later key request and keeps H.264 references', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await binary(t);
  const tick = ms => { f.now += ms; t.mock.timers.tick(ms); };
  const requests = () => f.messages.filter(m => m.type === 'video.requestKeyframe').length;
  f.ready();
  f.video(1);
  f.presented();
  f.control('notice', { code: 'display_asleep' });
  f.video(2, 0, 'jpeg', 0);
  tick(2900);
  f.video(3, 0, 'delta'); // Missing configuration asks for a key immediately.
  f.video(4, 0, 'config');
  f.video(5, 0, 'key', 0);
  await setImmediate();
  assert.equal(requests(), 1);
  tick(101);
  tick(198);
  await setImmediate();
  assert.equal(requests(), 1);
  tick(1);
  await setImmediate();
  assert.equal(requests(), 2);
  f.video(6, 0, 'delta', 0);
  f.presented();
  assert.equal(f.packets.at(-1).seq, 6);
  assert.equal(f.state.hasPicture, true);
});

for (const end of ['fresh', 'replaced', 'removed', 'paused', 'hidden', 'revoked', 'asleep again']) {
  test('a queued wake picture request expires when ' + end, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = await binary(t);
    const notice = code => f.control('notice', { code });
    const requests = () => f.messages.filter(m => m.type === 'video.requestKeyframe').length;
    f.control('session.ready', { mode: 'view', activeDisplayIndex: 0, displays: [{ index: 0, id: 10 }] });
    f.video(1);
    f.presented();
    notice('display_asleep');
    f.video(2, 0, 'jpeg', 0);
    if (end === 'fresh') f.video(3);
    if (end === 'replaced') f.control('displays.changed', { activeDisplayIndex: 0, displays: [{ index: 0, id: 11 }] });
    if (end === 'removed') notice('no_active_display');
    if (end === 'paused') f.viewer.close('paused');
    if (end === 'hidden') f.watching = false;
    if (end === 'revoked') f.binding.allowed = () => false;
    if (end === 'asleep again') notice('display_asleep');
    await setImmediate();
    const before = requests();
    f.now += 3500;
    t.mock.timers.tick(3500);
    await setImmediate();
    assert.equal(requests(), before);
  });
}

for (const lane of [false, true]) {
  test('a static view requests one picture after two untimed wake frames on ' + (lane ? 'binary' : 'legacy'), async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = lane ? await binary(t) : fixture(t);
    if (lane) f.control('session.ready', { ...opened, viewerId: f.id, mode: 'view' });
    else {
      f.answers.open = () => ({ ...opened, mode: 'view' });
      await f.start();
    }
    const tick = ms => { f.now += ms; t.mock.timers.tick(ms); };
    const requests = () => lane ? f.messages.filter(m => m.type === 'video.requestKeyframe').length :
      f.sent('requestKeyframe').length;
    const untimed = seq => lane ? f.video(seq, 0, 'jpeg', 0) :
      f.emit('frame', { ...frame(seq), timestampUs: 0, data: Uint8Array.of(seq) });
    if (lane) f.video(1);
    else f.frame(1);
    f.presented();
    tick(50);
    if (lane) f.control('notice', { code: 'display_asleep' });
    else f.emit('notice', { code: 'display_asleep' });
    untimed(2);
    tick(100);
    untimed(3);
    assert.deepEqual(f.packets.map(p => p.seq), [1]);
    assert.equal(f.state.hasPicture, false);
    tick(2900);
    await setImmediate();
    assert.equal(requests(), 0);
    tick(1);
    await setImmediate();
    assert.equal(requests(), 1);
    tick(4000);
    assert.equal(requests(), 1);
    untimed(4);
    f.presented();
    assert.deepEqual(f.packets.map(p => p.seq), [1, 4]);
    assert.equal(f.state.hasPicture, true);
    assert.equal(f.state.control, false);
  });

  test('delayed pre-sleep pictures cannot enable clicks on ' + (lane ? 'binary' : 'legacy'), async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = lane ? await binary(t) : fixture(t);
    if (lane) f.ready();
    else await f.start();
    const picture = lane ? f.video : f.frame;
    const inputs = () => lane ? f.messages.filter(m => m.type === 'input') : f.sent('input');
    const tick = ms => { f.now += ms; t.mock.timers.tick(ms); };
    picture(1);
    f.presented();
    tick(100);
    if (lane) f.control('notice', { code: 'display_asleep' });
    else f.emit('notice', { code: 'display_asleep' });
    for (const [delay, capture] of [[3000, 50], [1, 60]]) {
      tick(delay);
      picture(capture);
      f.presented();
      f.viewer.input(buttonEvent('click'));
      assert.deepEqual(inputs(), []);
      assert.equal(f.state.notice, 'display_asleep');
    }
    picture(3100);
    f.viewer.input(buttonEvent('click'));
    assert.deepEqual(inputs(), []);
    f.presented();
    f.viewer.input(buttonEvent('click'));
    assert.equal(inputs().length, 1);
    assert.equal(f.state.notice, '');
  });

  test('a failed wake JPEG requests a throttled replacement on ' + (lane ? 'binary' : 'legacy'), async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = lane ? await binary(t) : fixture(t);
    if (lane) f.ready();
    else await f.start();
    const picture = lane ? f.video : f.frame;
    const sleep = () => lane ? f.control('notice', { code: 'display_asleep' }) :
      f.emit('notice', { code: 'display_asleep' });
    const requests = () => lane ? f.messages.filter(m => m.type === 'video.requestKeyframe').length :
      f.sent('requestKeyframe').length;
    const inputs = () => lane ? f.messages.filter(m => m.type === 'input') : f.sent('input');
    const tick = ms => { f.now += ms; t.mock.timers.tick(ms); };
    const delay = lane ? 300 : 1000;
    picture(1);
    f.presented();
    sleep();
    f.viewer.decodeFailed();
    tick(2000);
    assert.equal(requests(), 0);
    picture(2002);
    f.viewer.decodeFailed();
    picture(2003);
    f.viewer.decodeFailed();
    f.viewer.input(enterKey);
    f.viewer.input(move);
    tick(delay - 1);
    assert.equal(requests(), 1);
    assert.equal(f.state.notice, 'display_asleep');
    assert.deepEqual(inputs(), []);
    tick(1);
    assert.equal(requests(), 2);
    picture(4000);
    f.viewer.decodeFailed();
    picture(4001);
    f.presented();
    f.viewer.input(enterKey);
    assert.equal(inputs().length, 1);
    tick(15000);
    assert.equal(requests(), 2);
    assert.equal(f.state.phase, 'live');
  });
}

test('a screen lock before ready keeps the configuration and only later pictures', async t => {
  const f = await binary(t);
  f.video(1, 0, 'config');
  f.video(2);
  f.control('notice', { code: 'screen_locked' });
  f.video(3);
  f.control('notice', { code: 'screen_locked' });
  f.video(4);
  f.ready();
  assert.deepEqual(f.packets.map(packet => packet.seq), [1, 4]);
  assert.equal(f.state.lockCover, true);
  f.presented();
  assert.equal(f.state.hasPicture, true);
});

for (const lane of [false, true]) {
  test((lane ? 'reliable' : 'RPC') + ' lock rejects late JPEGs and stale draws until a fresh frame is drawn', async t => {
    const f = lane ? await binary(t) : fixture(t);
    if (lane) f.ready();
    else await f.start();
    const picture = lane ? f.video : f.frame;
    const notice = lane ? f.control : f.emit;
    picture(1);
    const stale = f.presented;
    notice('notice', { code: 'screen_locked', afterSeq: 3 });
    picture(2);
    notice('notice', { code: 'screen_unlocked' });
    picture(3);
    stale();
    f.viewer.input(move);
    assert.equal(f.state.hasPicture, false);
    picture(4);
    assert.equal(f.state.lockCover, true);
    f.viewer.input(move);
    f.presented();
    assert.equal(f.state.hasPicture, true);
    picture(2);
    assert.deepEqual(f.packets.map(packet => packet.seq), [1, 4]);
    f.viewer.input(move);
    await setImmediate();
    assert.equal((lane ? f.messages.filter(m => m.type === 'input') : f.sent('input')).length, 1);
  });
}

test('old H.264 packets cannot spend a throttled lock refresh', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await binary(t);
  f.ready();
  f.video(1, 0, 'config');
  f.video(2, 0, 'key');
  f.presented();
  f.viewer.decodeFailed();
  f.control('notice', { code: 'screen_locked', afterSeq: 6 });
  f.video(5, 0, 'config');
  f.video(6, 0, 'key');
  assert.deepEqual(f.packets.map(packet => packet.seq), [1, 2]);
  f.now += 300;
  t.mock.timers.tick(300);
  assert.equal(f.messages.filter(m => m.type === 'video.requestKeyframe').length, 2);
  f.video(7, 0, 'config');
  f.video(8, 0, 'key');
  f.presented();
  assert.equal(f.state.hasPicture, true);
});

test('a lock without a sequence needs a keyframe even if the old decoder can take deltas', async t => {
  const f = fixture(t);
  await f.start();
  f.frame(1);
  f.presented();
  f.emit('notice', { code: 'screen_locked' });
  f.emit('frame', { ...frame(2, 0, 'delta'), data: Uint8Array.of(2) });
  assert.deepEqual(f.packets.map(packet => packet.seq), [1]);
  assert.equal(f.sent('requestKeyframe').length, 1);
  f.emit('frame', { ...frame(3, 0, 'key'), data: Uint8Array.of(3) });
  assert.equal(f.state.hasPicture, false);
  f.presented();
  assert.equal(f.state.hasPicture, true);
});

test('a picture queued before sleep cannot wake the display when ready arrives', async t => {
  const f = await binary(t);
  f.video(1);
  f.control('notice', { code: 'display_asleep' });
  f.ready();
  f.presented();
  assert.equal(f.state.notice, 'display_asleep');
  f.video(2);
  f.presented();
  assert.equal(f.state.notice, '');
});

test('a first JPEG after sleep must be presented and cannot clear a newer notice', async t => {
  const f = fixture(t);
  await f.start();
  f.emit('notice', { code: 'display_asleep' });
  f.frame(1);
  assert.equal(f.state.notice, 'display_asleep');
  f.presented();
  assert.equal(f.state.notice, '');
  f.emit('notice', { code: 'display_asleep' });
  f.frame(2);
  assert.equal(f.state.notice, 'display_asleep');
  f.presented();
  assert.equal(f.state.notice, '');
  f.emit('notice', { code: 'display_asleep' });
  f.frame(3);
  f.emit('notice', { code: 'no_active_display' });
  f.presented();
  assert.equal(f.state.notice, 'no_active_display');
});

test('only presentation on the selected display ends its wait without display_ready', async t => {
  const f = await binary(t);
  f.ready();
  const wait = () => f.control('notice', { code: 'display_waiting', message: 'From host' });
  wait();
  f.video(1);
  const old = f.presented;
  assert.equal(f.state.notice, 'display_waiting');
  old();
  assert.equal(f.state.notice, '');
  wait();
  assert.equal(f.state.notice, '');
  f.viewer.selectDisplay(1);
  wait();
  f.control('displays.changed', { activeDisplayIndex: 1, displays });
  f.control('cursor.state', { x: 0.5, y: 0.5, visible: true });
  f.video(2, 0);
  old();
  f.video(3, 1, 'config');
  f.video(4, 1, 'key');
  assert.equal(f.state.phase, 'opening');
  assert.equal(f.state.notice, 'display_waiting');
  assert.deepEqual(f.packets.map(p => p.seq), [1, 3, 4]);
  f.presented();
  assert.equal(f.state.phase, 'live');
  assert.equal(f.state.notice, '');
});

test('a second ready on another screen invalidates the old presentation callback', async t => {
  const f = await binary(t);
  f.ready();
  f.video(1);
  const stale = f.presented;
  f.control('session.ready', { mode: 'control', activeDisplayIndex: 1, displays });
  f.control('notice', { code: 'display_waiting' });
  stale();
  assert.equal(f.state.phase, 'opening');
  assert.equal(f.state.notice, 'display_waiting');
  f.video(2, 1);
  f.presented();
  assert.equal(f.state.phase, 'live');
  assert.equal(f.state.notice, '');
});

test('display waits keep startup and display switch recovery and deadlines', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const switching of [false, true]) {
    const f = await binary(t);
    f.ready();
    if (switching) {
      f.video(1);
      f.presented();
      f.viewer.selectDisplay(1);
      f.control('displays.changed', { activeDisplayIndex: 1, displays });
    }
    const wait = () => f.control('notice', { code: 'display_waiting' });
    wait();
    t.mock.timers.tick(2000);
    assert.equal(f.messages.filter(m => m.type === 'video.pause' && !m.paused).length, 1);
    t.mock.timers.tick(12999);
    wait();
    assert.equal(f.state.phase, 'opening');
    assert.equal(f.state.notice, 'display_waiting');
    t.mock.timers.tick(1);
    assert.equal(f.state.issue, 'timeout');
  }
});

for (const event of ['session.ready', 'displays.changed']) {
  test(event + ' replacing the same index invalidates presentation and the decoder', async t => {
    const f = await binary(t);
    const report = id => f.control(event, { mode: 'control', activeDisplayIndex: 0, displays: [{ index: 0, id }] });
    f.control('session.ready', { mode: 'control', activeDisplayIndex: 0, displays: [{ index: 0, id: 0 }] });
    f.video(1);
    const old = f.presented;
    report(0);
    report(-1);
    assert.equal(f.presented, old);
    report(99);
    f.control('notice', { code: 'display_waiting' });
    old();
    f.viewer.input(move);
    assert.equal(f.state.phase, 'opening');
    assert.equal(f.state.notice, 'display_waiting');
    assert.ok(!f.messages.some(m => m.type === 'input'));
    f.video(2);
    f.presented();
    assert.equal(f.state.phase, 'live');
    assert.equal(f.state.notice, '');
    report(100);
    assert.equal(f.state.phase, 'opening');
  });

  test(event + ' confirming a selection at 14s keeps the original deadline', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = await binary(t);
    f.ready();
    f.video(1);
    f.presented();
    f.viewer.selectDisplay(1);
    t.mock.timers.tick(14000);
    f.control(event, { mode: 'control', activeDisplayIndex: 1, displays });
    f.control('notice', { code: 'display_waiting' });
    t.mock.timers.tick(999);
    assert.equal(f.state.phase, 'opening');
    t.mock.timers.tick(1);
    assert.equal(f.state.issue, 'timeout');
  });
}

test('an unnumbered stream stays visible on a host with no display list', async t => {
  const lane = await binary(t);
  const legacy = fixture(t);
  const screen = { ...opened, activeDisplayIndex: 1, displays: [] };
  legacy.answers.open = () => screen;
  await legacy.start();
  lane.control('session.ready', { ...screen, viewerId: lane.id });
  lane.control('notice', { code: 'display_waiting' });
  legacy.emit('notice', { code: 'display_waiting' });
  lane.video(1, 2);
  legacy.frame(1, 2);
  lane.video(2);
  legacy.frame(2);
  for (const f of [lane, legacy]) {
    assert.deepEqual(f.packets.map(p => p.seq), [2]);
    f.presented();
    assert.equal(f.state.notice, '');
    assert.equal(f.state.screen, 1);
  }
});

test('a status list replacing the same index retires the pending picture without changing control', async t => {
  const f = fixture(t);
  f.answers.open = () => ({ ...opened, displays: [{ index: 0, id: 111 }] });
  await f.start();
  f.frame(1);
  const previous = f.presented;
  f.emit('status', { status: { ...ready, displays: [{ index: 0, id: 222 }] } });
  f.emit('notice', { code: 'display_waiting' });
  previous();
  assert.equal(f.state.phase, 'opening');
  assert.equal(f.state.notice, 'display_waiting');
  assert.equal(f.state.control, true);
  f.frame(2);
  f.presented();
  assert.equal(f.state.phase, 'live');
});

for (const source of ['receipt', 'report', 'binary report']) {
  test('a display removed during decoding cannot restore input after a ' + source, async t => {
    const a = { index: 0, id: 10 };
    const b = { index: 1, id: 11 };
    const lane = source === 'binary report';
    const f = lane ? await binary(t) : fixture(t);
    const openedHere = { ...opened, viewerId: f.id ?? viewerId, displays: [a, b] };
    if (lane) f.control('session.ready', openedHere);
    else {
      f.answers.open = () => openedHere;
      await f.start();
    }
    const picture = lane ? f.video : f.frame;
    const report = activeDisplayIndex => {
      const data = { activeDisplayIndex, displays: activeDisplayIndex ? [a, b] : [a] };
      if (lane) f.control('displays.changed', data);
      else f.emit('displays', data);
    };
    picture(1);
    f.presented();
    f.viewer.selectDisplay(1);
    if (source !== 'receipt') report(1);
    await setImmediate();
    picture(2, 1);
    const stale = f.presented;
    f.emit('status', { status: { ...ready, displays: [] } });
    assert.equal(f.presented, stale);
    f.emit('status', { status: { ...ready, displays: [a] } });
    stale();
    picture(3, 1);
    f.viewer.input(move);
    await setImmediate();
    const inputs = () => lane ? f.messages.filter(m => m.type === 'input') : f.sent('input');
    assert.equal(inputs().length, 0);
    assert.equal(f.state.phase, 'opening');
    assert.notEqual(f.presented, stale);
    report(0);
    picture(4);
    stale();
    assert.equal(f.state.phase, 'opening');
    f.presented();
    f.viewer.input(move);
    await setImmediate();
    assert.deepEqual(f.packets.map(p => p.seq), [1, 2, 4]);
    assert.equal(inputs().length, 1);
  });
}

for (const list of ['empty', 'full']) {
  test('a replacement retires queued input after selection (' + list + ' list)', async t => {
    const f = await binary(t);
    const a = { index: 0, id: 10 };
    const b = { index: 1, id: 11 };
    f.control('session.ready', { mode: 'control', activeDisplayIndex: 0, displays: [a, b] });
    f.video(1);
    f.presented();
    f.viewer.selectDisplay(1);
    f.control('displays.changed', { activeDisplayIndex: 1, displays: list === 'empty' ? [] : [a, b] });
    f.video(2, 1);
    f.presented();
    assert.equal(f.state.phase, 'live');
    const read = Promise.withResolvers();
    f.viewer.paste('darwin', () => read.promise);
    f.viewer.input({ kind: 'wheel', deltaX: 0, deltaY: 10 });
    f.control('displays.changed', { activeDisplayIndex: 1, displays: [a, { index: 1, id: 12 }] });
    f.viewer.input(enterKey);
    f.viewer.input(buttonEvent('click'));
    assert.equal(f.state.phase, 'opening');
    f.video(3, 1);
    f.presented();
    read.resolve(undefined);
    await setImmediate();
    const inputs = () => f.messages.filter(m => m.type === 'input').map(m => m.event);
    assert.deepEqual(inputs(), []);
    f.viewer.input(enterKey);
    await setImmediate();
    assert.deepEqual(inputs(), [enterKey]);
  });
}

for (const source of ['empty list', 'full list', 'index-only receipt']) {
  test('a failed return restores the painted status replacement (' + source + ')', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture(t);
    const a = { index: 0, id: 10 };
    const b = { index: 1, id: 11 };
    f.answers.open = () => ({ ...opened, displays: [a, b] });
    await f.start();
    f.frame(1);
    f.presented();
    f.viewer.selectDisplay(1);
    if (source !== 'index-only receipt') {
      f.emit('displays', { activeDisplayIndex: 1, displays: source === 'empty list' ? [] : [a, b] });
    }
    await setImmediate();
    f.frame(2, 1);
    f.presented();
    f.emit('status', { status: { ...ready, displays: [a, { index: 1, id: 12 }] } });
    f.viewer.input(enterKey);
    assert.deepEqual(f.sent('input'), []);
    f.frame(3, 1);
    f.presented();
    f.answers.selectDisplay = () => Promise.reject(new Error('failed'));
    f.viewer.selectDisplay(0);
    await setImmediate();
    assert.equal(f.sent('selectDisplay').length, 2);
    f.frame(4, 0);
    f.viewer.input(buttonEvent('click'));
    assert.deepEqual(f.sent('input'), []);
    f.frame(5, 1);
    f.presented();
    t.mock.timers.tick(15000);
    assert.equal(f.state.phase, 'live');
    assert.equal(f.state.screen, 1);
    assert.deepEqual(f.packets.map(p => p.seq), [1, 2, 3, 5]);
    f.viewer.input(enterKey);
    assert.deepEqual(f.sent('input'), [{ viewerId, event: enterKey }]);
  });
}

for (const when of ['before failure', 'during decode', 'moved', 'ambiguous', 'empty list']) {
  const title = when === 'empty list' ? 'empty display list keeps a legacy rollback waiting for the same screen' :
    'legacy rollback follows the last available display: ' + when;
  test(title, async t => {
    const f = fixture(t);
    const a = { index: 0, id: 10 };
    const b = { index: 1, id: 11 };
    const c = { index: 1, id: 12 };
    const moved = { ...b, index: 2 };
    f.answers.open = () => ({ ...opened, displays: [a, b] });
    await f.start();
    f.frame(1);
    f.presented();
    f.viewer.selectDisplay(1);
    await setImmediate();
    f.frame(2, 1);
    f.presented();
    const reply = Promise.withResolvers();
    f.answers.selectDisplay = () => reply.promise;
    f.viewer.selectDisplay(0);
    const next = when === 'moved' ? [a, c, moved] : when === 'ambiguous' ? [a, c] : when === 'empty list' ? [] : [a];
    const update = () => f.emit('status', { status: { ...ready, displays: next } });
    if (when !== 'during decode') update();
    reply.reject(new Error('Selection failed'));
    await setImmediate();
    const active = when === 'moved' ? 2 : when === 'empty list' ? 1 : 0;
    if (when === 'during decode') {
      f.frame(3, 1);
      const old = f.presented;
      update();
      old();
    }
    if (when === 'ambiguous') {
      f.frame(4, 0);
      f.frame(5, 1);
      assert.equal(f.packets.length, 2);
      f.emit('displays', { activeDisplayIndex: 0, displays: next });
    }
    if (when === 'empty list') {
      // The failed selection resolves the index, but cannot restore a removed screen.
      f.frame(5, active);
      f.presented();
      assert.equal(f.state.hasPicture, false);
      f.emit('status', { status: { ...ready, displays: [a, b] } });
    }
    f.viewer.input(move);
    assert.equal(f.sent('input').length, 0);
    assert.equal(f.state.screen, active);
    f.frame(6, active === 1 ? 0 : 1);
    f.frame(7, active);
    assert.deepEqual(f.packets.map(p => p.seq), when === 'during decode' ? [1, 2, 3, 7] : [1, 2, 7]);
    f.presented();
    f.viewer.input(move);
    assert.equal(f.sent('input').length, 1);
    assert.equal(f.choices.screen, active);
  });
}

test('a display wait ends when the connection drops before presentation', async t => {
  const f = fixture(t);
  await f.start();
  f.emit('notice', { code: 'display_waiting' });
  assert.equal(f.state.notice, 'display_waiting');
  f.viewer.disconnected('cut');
  assert.equal(f.state.phase, 'stopped');
  assert.equal(f.state.notice, '');
});

test('a failed selection restores the confirmed display and ignores a late failure', async t => {
  for (const confirmed of [false, true]) {
    const f = fixture(t);
    const reply = Promise.withResolvers();
    f.answers.selectDisplay = () => reply.promise;
    await f.start();
    f.frame(1);
    f.presented();
    f.viewer.selectDisplay(1);
    if (confirmed) f.emit('displays', { activeDisplayIndex: 1, displays });
    reply.reject(new Error('Selection failed'));
    await setImmediate();
    assert.equal(f.state.phase, 'opening');
    assert.equal(f.sent('requestKeyframe').length, 1);
    f.frame(2, confirmed ? 0 : 1);
    f.frame(3, confirmed ? 1 : 0);
    assert.deepEqual(f.packets.map(p => p.seq), [1, 3]);
    f.presented();
    assert.equal(f.state.phase, 'live');
  }
});

test('a status update invalidates binary video configuration without confirming a switch', async t => {
  const f = await binary(t);
  const report = id => f.emit('status', { status: { ...ready, displays: [{ index: 0, id }] } });
  f.ready();
  report(10);
  f.video(1, 0, 'config');
  f.video(2, 0, 'key');
  f.presented();
  report(20);
  f.video(3, 0, 'key');
  f.video(4, 0, 'config');
  f.video(5, 0, 'key');
  f.presented();
  f.viewer.selectDisplay(1);
  report(30);
  f.video(6);
  f.video(7, 1);
  assert.deepEqual(f.packets.map(packet => packet.seq), [1, 2, 4, 5]);
  assert.equal(f.state.phase, 'opening');
});

test('a selected ID follows reordering even when another screen inherits its index', async t => {
  const f = await binary(t);
  const a = { index: 0, id: 10 };
  const b = { index: 1, id: 11 };
  f.control('session.ready', { mode: 'control', activeDisplayIndex: 0, displays: [a, b] });
  f.video(1);
  f.presented();
  f.viewer.selectDisplay(1);
  const next = [a, { index: 1, id: 12 }, { index: 2, id: 11 }];
  f.control('displays.changed', { activeDisplayIndex: 1, displays: next });
  f.video(2, 1);
  f.control('displays.changed', { activeDisplayIndex: 2, displays: next });
  f.video(3, 2);
  assert.deepEqual(f.packets.map(p => p.seq), [1, 3]);
  f.presented();
  assert.equal(f.state.screen, 2);
  assert.equal(f.state.phase, 'live');
});

for (const when of ['before receipt', 'after receipt', 'timeout']) {
  test('a receipt-only host reselects a moved monitor without restarting the wait: ' + when, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture(t);
    const a = { index: 0, id: 10 };
    const b = { index: 1, id: 11 };
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    f.answers.open = () => ({ ...opened, displays: [a, b] });
    f.answers.selectDisplay = ({ displayIndex }) => displayIndex === 1 ? first.promise : second.promise;
    await f.start();
    f.frame(1);
    f.presented();
    f.viewer.selectDisplay(1);
    if (when !== 'before receipt') {
      first.resolve({ activeDisplayIndex: 1 });
      await setImmediate();
      f.frame(2, 1);
    }
    const stale = f.presented;
    t.mock.timers.tick(14000);
    const moved = [a, { index: 1, id: 12 }, { ...b, index: 2 }];
    const status = () => f.emit('status', { status: { ...ready, displays: moved } });
    status();
    status();
    if (when === 'before receipt') {
      assert.equal(f.sent('selectDisplay').length, 1);
      first.resolve({ activeDisplayIndex: 1, display: b });
      await setImmediate();
    }
    f.frame(3, 1);
    f.frame(4, 2);
    stale();
    f.viewer.input(move);
    assert.deepEqual(f.sent('input'), []);
    assert.deepEqual(f.sent('selectDisplay').map(p => p.displayIndex), [1, 2]);
    second.resolve({ activeDisplayIndex: 2 });
    await setImmediate();
    status();
    f.frame(5, 1);
    stale();
    f.viewer.input(move);
    assert.deepEqual(f.sent('input'), []);
    assert.ok(!f.packets.some(p => p.seq >= 3));
    if (when !== 'timeout') {
      f.frame(6, 2);
      assert.equal(f.packets.at(-1).seq, 6);
      f.presented();
      f.viewer.input(move);
      assert.equal(f.sent('input').length, 1);
      assert.equal(f.state.screen, 2);
      assert.equal(f.choices.screen, 2);
      assert.deepEqual(f.state.screens, [0, 1, 2]);
    }
    t.mock.timers.tick(1000);
    if (when === 'timeout') assert.equal(f.state.issue, 'timeout');
    else assert.equal(f.state.phase, 'live');
  });
}

test('legacy reversal failure recovers the display presented from the preceding receipt', async t => {
  const f = fixture(t);
  await f.start();
  f.frame(1);
  f.presented();
  f.viewer.selectDisplay(1);
  await setImmediate();
  f.frame(2, 1);
  f.presented();
  f.answers.selectDisplay = () => Promise.reject(new Error('failed'));
  f.viewer.selectDisplay(0);
  await setImmediate();
  f.frame(3, 0);
  f.frame(4, 1);
  f.presented();
  assert.equal(f.state.screen, 1);
  assert.deepEqual(f.packets.map(p => p.seq), [1, 2, 4]);
});

test('a status list cannot let an older RPC receipt confirm a reused index', async t => {
  const f = fixture(t);
  const a = { index: 0, id: 10 };
  const b = { index: 1, id: 11 };
  f.answers.open = () => ({ ...opened, displays: [a, b] });
  const reply = Promise.withResolvers();
  f.answers.selectDisplay = () => reply.promise;
  await f.start();
  f.frame(1);
  f.presented();
  f.viewer.selectDisplay(1);
  const next = [a, { index: 1, id: 12 }, { index: 2, id: 11 }];
  f.emit('status', { status: { ...ready, displays: next } });
  reply.resolve({ activeDisplayIndex: 1, display: b });
  await setImmediate();
  f.frame(2, 1);
  f.emit('displays', { activeDisplayIndex: 2, displays: next });
  f.frame(3, 2);
  f.presented();
  assert.deepEqual(f.packets.map(p => p.seq), [1, 3]);
  assert.equal(f.state.screen, 2);
  assert.equal(f.sent('requestKeyframe').length, 1);
});

for (const source of ['status', 'displays']) {
  test('a receipt before a reordered ' + source + ' keeps the selected ID until presentation', async t => {
    const f = fixture(t);
    const a = { index: 0, id: 10 };
    const b = { index: 1, id: 11 };
    const next = [a, { index: 1, id: 12 }, { index: 2, id: 11 }];
    f.answers.open = () => ({ ...opened, displays: [a, b] });
    f.answers.selectDisplay = () => ({ activeDisplayIndex: 1, display: b });
    await f.start();
    f.frame(1);
    f.presented();
    f.viewer.selectDisplay(1);
    await setImmediate();
    const before = f.presented;
    if (source === 'status') f.emit('status', { status: { ...ready, displays: next } });
    else f.emit('displays', { displays: next, activeDisplayIndex: 1 });
    f.frame(2, 1);
    before();
    if (f.packets.at(-1).seq === 2) f.presented();
    f.viewer.input(move);
    assert.deepEqual(f.sent('input'), []);
    assert.equal(f.state.phase, 'opening');
    f.emit('displays', { displays: next, activeDisplayIndex: 2 });
    f.frame(3, 2);
    assert.deepEqual(f.packets.map(p => p.seq), [1, 3]);
    f.presented();
    f.viewer.input(move);
    assert.equal(f.sent('input').length, 1);
    assert.equal(f.state.screen, 2);
  });
}

for (const kind of ['jpeg', 'key']) {
  test('retries a static ' + kind + ' after an early decode failure', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = await binary(t);
    const tick = ms => { f.now += ms; t.mock.timers.tick(ms); };
    const requests = () => f.messages.filter(m => m.type === 'video.requestKeyframe').length;
    f.ready();
    f.video(1);
    f.presented();
    f.viewer.selectDisplay(1);
    await setImmediate();
    tick(5000);
    f.control('displays.changed', { activeDisplayIndex: 1, displays });
    assert.equal(requests(), 1);
    tick(50);
    if (kind === 'key') f.video(2, 1, 'config');
    f.video(3, 1, kind);
    f.viewer.decodeFailed();
    f.viewer.decodeFailed();
    f.viewer.input(move);
    assert.ok(!f.messages.some(m => m.type === 'input'));
    tick(249);
    assert.equal(requests(), 1);
    tick(1);
    assert.equal(requests(), 2);
    f.video(4, 1, kind);
    f.presented();
    f.viewer.input(move);
    assert.ok(f.messages.some(m => m.type === 'input'));
    tick(10000);
    assert.equal(f.state.phase, 'live');
    assert.equal(requests(), 2);
  });
}

test('a legacy static picture retries only until a successful presentation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  const tick = ms => { f.now += ms; t.mock.timers.tick(ms); };
  await f.start();
  f.frame(1);
  f.presented();
  f.viewer.selectDisplay(1);
  await setImmediate();
  f.frame(2, 1);
  tick(60);
  f.viewer.decodeFailed();
  assert.equal(f.sent('requestKeyframe').length, 1);
  tick(940);
  assert.equal(f.sent('requestKeyframe').length, 2);
  f.frame(3, 1);
  f.viewer.decodeFailed();
  f.frame(4, 1);
  f.presented();
  tick(15000);
  assert.equal(f.sent('requestKeyframe').length, 2);
  assert.equal(f.state.phase, 'live');
});

for (const end of ['presented', 'changed', 'closed', 'screen_locked', 'display_asleep']) {
  test('retires the previous picture request when ' + end, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = await binary(t);
    f.ready();
    f.video(1);
    f.presented();
    f.viewer.selectDisplay(1);
    await setImmediate();
    f.control('displays.changed', { activeDisplayIndex: 1, displays });
    f.video(2, 1);
    f.viewer.decodeFailed();
    if (end === 'presented') { f.video(3, 1); f.presented(); }
    else if (end === 'changed') f.control('displays.changed', { activeDisplayIndex: 0, displays });
    else if (end === 'closed') f.viewer.close('paused');
    else f.control('notice', { code: end });
    const count = () => f.messages.filter(m => m.type === 'video.requestKeyframe').length;
    assert.equal(count(), end === 'changed' ? 2 : 1);
    f.now += 500;
    t.mock.timers.tick(500);
    assert.equal(count(), end === 'changed' || end === 'screen_locked' ? 2 : 1);
    if (end === 'screen_locked') {
      f.control('notice', { code: 'screen_unlocked' });
      assert.equal(count(), 3, 'unlock immediately requests a new picture');
    }
  });
}

test('a missing display survives lock notices and needs a fresh draw on the same screen', async t => {
  const f = await binary(t);
  f.ready();
  f.video(1);
  f.presented();
  const old = f.presented;
  assert.equal(f.state.hasPicture, true);
  const blocked = () => {
    assert.equal(f.state.hasPicture, false);
    f.viewer.input(move);
    assert.ok(!f.messages.some(message => message.type === 'input'));
  };
  for (const code of ['no_active_display', 'screen_locked', 'screen_unlocked']) {
    f.control('notice', { code });
    blocked();
  }
  f.video(2);
  old();
  blocked();
  f.control('displays.changed', { activeDisplayIndex: 0, displays: [] });
  blocked();
  f.control('displays.changed', { activeDisplayIndex: 0, displays });
  f.video(3);
  old();
  blocked();
  f.presented();
  assert.equal(f.state.hasPicture, true);
  f.viewer.input(move);
  assert.deepEqual(f.messages.filter(message => message.type === 'input').map(message => message.event), [move]);
});

test('a replacement surface waits for its own draw and ignores earlier presentation callbacks', async t => {
  const f = fixture(t);
  await f.start();
  f.frame(1);
  f.presented();
  assert.equal(f.state.hasPicture, true);
  f.viewer.surfaceLost();
  assert.equal(f.state.hasPicture, false);
  f.frame(2);
  const stale = f.presented;
  f.viewer.surfaceLost();
  f.frame(3);
  stale();
  assert.equal(f.state.hasPicture, false);
  f.presented();
  assert.equal(f.state.hasPicture, true);
  f.emit('notice', { code: 'display_asleep' });
  f.viewer.surfaceLost();
  f.viewer.input(move);
  assert.deepEqual(f.sent('input'), [{ viewerId, event: move }]);
  f.frame(4);
  assert.equal(f.state.hasPicture, false);
  f.presented();
  assert.equal(f.state.hasPicture, true);
});

for (const first of ['session.ready', 'displays.changed']) {
  test('restores a missing display at 14s with ' + first + ' first', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = await binary(t);
    f.ready();
    f.video(1);
    f.presented();
    f.viewer.selectDisplay(1);
    await setImmediate();
    f.control('notice', { code: 'no_active_display' });
    t.mock.timers.tick(14000);
    const report = event => f.control(event, { mode: 'control', activeDisplayIndex: 1, displays });
    report(first);
    report(first === 'session.ready' ? 'displays.changed' : 'session.ready');
    assert.equal(f.state.notice, '');
    assert.equal(f.messages.filter(m => m.type === 'video.requestKeyframe').length, 1);
    assert.equal(f.state.phase, 'opening');
    f.video(2, 1);
    f.presented();
    t.mock.timers.tick(1000);
    assert.equal(f.state.phase, 'live');
    assert.equal(f.state.notice, '');
  });
}

test('a static binary display confirmed at 14s gets one immediate keyframe request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await binary(t);
  f.ready();
  f.video(1);
  f.presented();
  f.viewer.selectDisplay(1);
  await setImmediate();
  f.video(2, 1);
  t.mock.timers.tick(14000);
  for (let i = 0; i < 2; i++) f.control('displays.changed', { activeDisplayIndex: 1, displays });
  assert.equal(f.messages.filter(m => m.type === 'video.requestKeyframe').length, 1);
  f.video(3, 1);
  f.presented();
  t.mock.timers.tick(1000);
  assert.equal(f.state.phase, 'live');
});

test('encoder fallback allows waits and recovery after selection failure', async t => {
  const f = fixture(t);
  f.answers.selectDisplay = () => Promise.reject(new Error('failed'));
  await f.start();
  f.frame(1);
  f.presented();
  f.viewer.selectDisplay(1);
  f.emit('notice', { code: 'encoder_fallback' });
  f.emit('notice', { code: 'display_waiting' });
  assert.equal(f.state.notice, 'display_waiting');
  await setImmediate();
  assert.equal(f.sent('requestKeyframe').length, 1);
});

test('legacy selection replies at 14s keep the original deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  const reply = Promise.withResolvers();
  f.answers.selectDisplay = () => reply.promise;
  await f.start();
  f.frame(1);
  f.presented();
  f.viewer.selectDisplay(1);
  t.mock.timers.tick(14000);
  reply.resolve({ activeDisplayIndex: 1 });
  await setImmediate();
  assert.equal(f.sent('requestKeyframe').length, 1);
  t.mock.timers.tick(1000);
  assert.equal(f.state.issue, 'timeout');
});

test('a stalled binary viewer resumes video once without extending the first picture deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await binary(t);
  f.ready();
  t.mock.timers.tick(2000);
  assert.deepEqual(f.messages, [
    { type: 'session.ping', id: 1, sentAtMs: 1000 }, { type: 'video.pause', paused: false },
  ]);
  t.mock.timers.tick(13001);
  assert.equal(f.state.issue, 'timeout');
  assert.equal(f.messages.filter(m => m.type === 'video.pause').length, 1);
});

test('a keyframe or JPEG for the selected display cancels startup retry while presentation is pending', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  // H.264: config + keyframe entering the decoder cancels startup retry even if presentation lags > 2s.
  const h264 = await binary(t);
  h264.ready();
  h264.video(1, 0, 'config');
  h264.video(2, 0, 'key');
  assert.deepEqual(h264.packets.map(p => p.kind), ['config', 'key']);
  t.mock.timers.tick(2000);
  assert.equal(h264.messages.some(m => m.type === 'video.pause'), false);
  assert.equal(h264.state.phase, 'opening');
  t.mock.timers.tick(13001);
  assert.equal(h264.state.issue, 'timeout');

  // JPEG entering the decoder cancels startup retry even if presentation lags > 2s.
  const jpeg = await binary(t);
  jpeg.ready();
  jpeg.video(1, 0, 'jpeg');
  assert.deepEqual(jpeg.packets.map(p => p.kind), ['jpeg']);
  t.mock.timers.tick(2000);
  assert.equal(jpeg.messages.some(m => m.type === 'video.pause'), false);
  assert.equal(jpeg.state.phase, 'opening');
  t.mock.timers.tick(13001);
  assert.equal(jpeg.state.issue, 'timeout');
});

test('a config-only packet still allows startup recovery retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await binary(t);
  f.ready();
  f.video(1, 0, 'config');
  assert.deepEqual(f.packets.map(p => p.kind), ['config']);
  t.mock.timers.tick(2000);
  assert.equal(f.messages.filter(m => m.type === 'video.pause' && m.paused === false).length, 1);
  t.mock.timers.tick(13001);
  assert.equal(f.state.issue, 'timeout');
});

for (const [blocked, cleared] of [
  ['screen_locked', 'screen_unlocked'],
  ['screen_saver_protected', 'screen_saver_cleared'],
]) {
  for (const wake of [false, true]) {
    const kind = wake ? 'failed wake JPEG' : 'config-only startup';
    test(kind + ' gets a fresh deadline after unlock only: ' + cleared, async t => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const f = await binary(t);
      const tick = ms => { f.now += ms; t.mock.timers.tick(ms); };
      const notice = code => f.control('notice', { code });
      const requests = () => f.messages.filter(m => m.type === 'video.pause' || m.type === 'video.requestKeyframe');
      f.ready();
      if (wake) {
        f.video(1);
        f.presented();
        notice('display_asleep');
        notice(blocked);
        f.video(2);
        f.viewer.decodeFailed();
      } else {
        f.video(1, 0, 'config');
        notice(blocked);
      }
      const key = { type: 'video.requestKeyframe' };
      const locking = blocked === 'screen_locked';
      const during = locking ? (wake ? [key, key] : [key]) : [];
      tick(3000);
      assert.deepEqual(requests(), during);
      notice(cleared);
      const expected = locking ? [...during, key] : wake ? [key] : [{ type: 'video.pause', paused: false }];
      assert.deepEqual(requests(), expected);
      notice(cleared);
      tick(locking ? 14999 : 11999);
      assert.notEqual(f.state.phase, 'stopped');
      assert.deepEqual(requests(), locking ? [...expected, key, key] : expected);
      tick(1);
      assert.equal(f.state.issue, 'timeout');
    });
  }
}

test('only the current display recovers when the lock and screen saver both clear', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await binary(t);
  const notice = code => f.control('notice', { code });
  const requests = () => f.messages.filter(m => m.type === 'video.pause' || m.type === 'video.requestKeyframe');
  f.ready();
  notice('screen_saver_active');
  notice('screen_locked');
  t.mock.timers.tick(2000);
  f.control('displays.changed', { activeDisplayIndex: 1, displays });
  notice('screen_unlocked');
  assert.deepEqual(requests(), []);
  notice('screen_saver_cleared');
  assert.deepEqual(requests(), [{ type: 'video.requestKeyframe' }]);
  f.video(1, 1);
  f.presented();
  t.mock.timers.tick(15000);
  assert.equal(f.state.phase, 'live');
  assert.equal(requests().length, 1);
});

test('a newer failed keyframe survives a throttled retry while locked', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await binary(t);
  f.ready();
  f.video(1, 0, 'config');
  f.video(2, 0, 'key');
  f.viewer.decodeFailed();
  f.video(3, 0, 'key');
  f.viewer.decodeFailed();
  f.control('notice', { code: 'screen_locked' });
  f.video(4, 0, 'key');
  f.viewer.decodeFailed();
  f.now += 300;
  t.mock.timers.tick(300);
  const requests = () => f.messages.filter(m => m.type === 'video.requestKeyframe').length;
  assert.equal(requests(), 2);
  f.control('notice', { code: 'screen_unlocked' });
  assert.equal(requests(), 3);
});

test('a legacy decode retry due while locked is retired by a successful draw or sent once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const drawn of [true, false]) {
    const f = fixture(t);
    await f.start();
    f.frame(1);
    f.viewer.decodeFailed();
    f.viewer.decodeFailed();
    f.emit('notice', { code: 'screen_locked' });
    if (drawn) { f.frame(2); f.presented(); }
    f.now += 1000;
    t.mock.timers.tick(1000);
    assert.equal(f.sent('requestKeyframe').length, drawn ? 1 : 2);
    f.emit('notice', { code: 'screen_unlocked' });
    assert.equal(f.sent('requestKeyframe').length, drawn ? 1 : 3);
  }
});

test('switching displays re-evaluates startup recovery for the newly selected display', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  // 1. After display 0 goes live, switching to display 1 retries if only stale display-0 frames or config arrive.
  const stalled = await binary(t);
  stalled.ready();
  stalled.video(1, 0, 'config');
  stalled.video(2, 0, 'key');
  stalled.presented();
  assert.equal(stalled.state.phase, 'live');
  stalled.viewer.selectDisplay(1);
  stalled.control('displays.changed', { activeDisplayIndex: 1, displays });
  stalled.video(3, 0, 'key');
  stalled.video(4, 1, 'config');
  t.mock.timers.tick(2000);
  assert.equal(stalled.messages.filter(m => m.type === 'video.pause' && m.paused === false).length, 1);

  // 2. Switching to display 1 suppresses recovery once a keyframe or JPEG for display 1 enters the decoder.
  const h264Switch = await binary(t);
  h264Switch.ready();
  h264Switch.video(1, 0, 'jpeg');
  h264Switch.presented();
  h264Switch.viewer.selectDisplay(1);
  h264Switch.control('displays.changed', { activeDisplayIndex: 1, displays });
  h264Switch.video(2, 1, 'config');
  h264Switch.video(3, 1, 'key');
  t.mock.timers.tick(2000);
  assert.equal(h264Switch.messages.some(m => m.type === 'video.pause'), false);
  assert.equal(h264Switch.state.phase, 'opening');

  const jpegSwitch = await binary(t);
  jpegSwitch.ready();
  jpegSwitch.video(1, 0, 'config');
  jpegSwitch.video(2, 0, 'key');
  jpegSwitch.presented();
  jpegSwitch.viewer.selectDisplay(1);
  jpegSwitch.control('displays.changed', { activeDisplayIndex: 1, displays });
  jpegSwitch.video(3, 1, 'jpeg');
  t.mock.timers.tick(2000);
  assert.equal(jpegSwitch.messages.some(m => m.type === 'video.pause'), false);
  assert.equal(jpegSwitch.state.phase, 'opening');

  // 3. A host display change mid-startup resets display 0's pending timer and re-evaluates for display 1.
  const midStartup = await binary(t);
  midStartup.ready();
  midStartup.video(1, 0, 'config');
  midStartup.video(2, 0, 'key');
  midStartup.control('displays.changed', { activeDisplayIndex: 1, displays });
  midStartup.video(3, 1, 'config');
  t.mock.timers.tick(2000);
  assert.equal(midStartup.messages.filter(m => m.type === 'video.pause' && m.paused === false).length, 1);

  // 4. A host display change while waiting clears display 0's old timer so display 1 gets a full 2s window.
  const resetTimer = await binary(t);
  resetTimer.ready();
  t.mock.timers.tick(1500);
  resetTimer.control('displays.changed', { activeDisplayIndex: 1, displays });
  t.mock.timers.tick(500);
  assert.equal(resetTimer.messages.some(m => m.type === 'video.pause'), false);
  t.mock.timers.tick(1500);
  assert.equal(resetTimer.messages.filter(m => m.type === 'video.pause' && m.paused === false).length, 1);
});

test('a same-display displays.changed event during startup does not cancel the 2s recovery retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await binary(t);
  f.ready();
  t.mock.timers.tick(500);
  f.control('displays.changed', { activeDisplayIndex: 0, displays: [{ index: 0 }, { index: 1 }, { index: 2 }] });
  t.mock.timers.tick(1500);
  assert.deepEqual(f.messages, [
    { type: 'session.ping', id: 1, sentAtMs: 1000 }, { type: 'video.pause', paused: false },
  ]);
  t.mock.timers.tick(13001);
  assert.equal(f.state.issue, 'timeout');
  assert.equal(f.messages.filter(m => m.type === 'video.pause').length, 1);
});

test('a presented picture or closed viewer cancels startup recovery', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await binary(t);
  f.ready();
  f.video(1);
  f.presented();
  const closed = await binary(t);
  closed.viewer.close('paused');
  t.mock.timers.tick(2000);
  assert.equal(f.messages.some(m => m.type === 'video.pause'), false);
  assert.equal(closed.messages.some(m => m.type === 'video.pause'), false);
});

test('an early binary frame for another display cannot mark the active screen live or enable input', async t => {
  const f = await binary(t);
  f.video(1, 1);
  f.ready();
  f.viewer.input(move);
  assert.equal(f.state.phase, 'opening');
  assert.equal(f.packets.length, 0);
  assert.equal(f.messages.some(m => m.type === 'input'), false);
  f.video(2);
  f.presented();
  assert.equal(f.state.phase, 'live');
  assert.deepEqual(f.packets.map(p => p.seq), [2]);
});

test('binary view lock releases once and holds during a late control event', async t => {
  const f = await binary(t);
  f.ready();
  f.video(1);
  f.presented();
  f.viewer.input(move);
  f.viewer.setMode('view');
  await setImmediate();
  f.control('mode.changed', { mode: 'control' });
  f.viewer.input(move);
  assert.equal(f.state.control, false);
  assert.deepEqual(f.messages.map(m => m.type), ['session.ping', 'video.ack', 'input', 'input.releaseAll', 'session.setMode']);
  assert.deepEqual(f.calls.map(c => c.name), ['status']);
});

test('binary stats, ping, quality and display controls stay on the lane and stop after disconnect', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = await binary(t);
  f.ready();
  f.video(1);
  f.presented();
  f.viewer.setQuality('smooth');
  f.viewer.selectDisplay(1);
  await setImmediate();
  f.control('displays.changed', { activeDisplayIndex: 1, displays });
  f.video(2);
  f.video(3, 1);
  assert.deepEqual(f.packets.map(p => p.seq), [1, 3]);
  f.control('session.stats', { fps: 25, rttMs: 5, bitrateBps: 100000, droppedFrames: 1 });
  assert.deepEqual([f.state.fps, f.state.rtt, f.state.bitrate, f.state.dropped], [25, 5, 100000, 1]);
  t.mock.timers.tick(2000);
  const ping = f.messages.at(-1);
  assert.equal(ping.type, 'session.ping');
  f.now += 42;
  f.control('session.pong', { id: ping.id, sentAtMs: ping.sentAtMs });
  assert.equal(f.state.rtt, 42);
  assert.ok(f.messages.some(m => m.type === 'session.setQuality' && m.quality === 'smooth'));
  assert.ok(f.messages.some(m => m.type === 'session.selectDisplay' && m.displayIndex === 1));
  f.end();
  await setImmediate();
  const count = f.messages.length;
  t.mock.timers.tick(5000);
  f.viewer.input(move);
  assert.equal(f.messages.length, count);
  assert.equal(f.state.issue, 'disconnected');
  assert.equal(f.laneClosed, 1);
  assert.equal(f.disposed, 1);
  assert.deepEqual(f.calls.map(c => c.name), ['status']);
});

test('a relay approval timeout dismisses the prompt and Retry asks again', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const node = 'Test node';
  const answers = [];
  const bypasses = [];
  t.mock.method(ClientDataLane, 'dial', async (options, request) => {
    bypasses.push(options.bypassPeerBackoff);
    answers.push(request.consent(node));
    await new Promise(resolve => setTimeout(resolve, 120_000));
    throw new DataLaneFailure('noAddresses', { kind: 'unsupported' }, 'approval-timeout', node);
  });

  for (const retry of [false, true]) {
    const f = fixture(t, 'cloud');
    f.binding.link.features = [DATA_LANE_FEATURE];
    const opening = f.start(retry);
    await setImmediate();
    assert.equal(bypasses.at(-1), retry);
    t.mock.timers.tick(119_999);
    assert.equal(f.state.phase, 'opening');
    assert.equal(f.state.approval, node);
    assert.equal(f.state.failure, undefined);
    t.mock.timers.tick(1);
    await opening;
    assert.equal(f.state.phase, 'stopped');
    assert.equal(f.state.approval, '');
    assert.equal(f.state.issue, 'restricted');
    assert.equal(f.state.failure.relay, 'approval-timeout');
    assert.equal(await answers.at(-1), false);
    assert.equal(f.disposed, 1);
  }
  assert.deepEqual(bypasses, [false, true]);
});

test('a failed binary route keeps its diagnostics and never falls back to legacy', async t => {
  const f = fixture(t);
  f.binding.link.features = [DATA_LANE_FEATURE];
  const failed = new DataLaneFailure('noAddresses', { kind: 'unsupported' }, 'unavailable');
  t.mock.method(ClientDataLane, 'dial', async () => { throw failed; });
  await f.start();
  assert.equal(f.state.failure, failed);
  assert.equal(f.state.issue, 'restricted');
  assert.deepEqual(f.calls.map(c => c.name), ['status', 'status']);
  assert.equal(f.disposed, 1);
});

test('a late status reply cannot restart an abandoned connection or open a second host', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  const gate = Promise.withResolvers();
  f.answers.status = () => gate.promise;
  const checking = f.start();
  t.mock.timers.tick(12001);
  assert.deepEqual([f.state.issue, f.state.answered], ['timeout', false]);
  gate.resolve(ready);
  await checking;
  const next = fixture(t);
  await f.viewer.start(next.binding, next.choices, true);
  assert.deepEqual(f.calls.map(c => c.name), ['status']);
  assert.equal(f.disposed, 1);
  assert.equal(next.disposed, 1);
  assert.equal(next.calls.length, 0);
});

test('a disabled desktop reported during binary dialing takes priority over a network diagnosis', async t => {
  const f = fixture(t, 'cloud');
  f.binding.link.features = [DATA_LANE_FEATURE];
  f.answers.status = () => ({ ...ready, enabled: f.sent('status').length === 1 });
  t.mock.method(ClientDataLane, 'dial', async () => {
    throw new DataLaneFailure('noAddresses', { kind: 'unsupported' }, 'unavailable');
  });
  await f.start();
  assert.equal(f.state.issue, 'enable');
  assert.equal(f.state.failure, undefined);
  assert.deepEqual(f.calls.map(c => c.name), ['status', 'status']);
});

test('the selected display replays early binary frames in order only after session readiness', async t => {
  const f = await binary(t);
  f.video(1);
  f.video(2, 1);
  f.video(3);
  assert.deepEqual(f.packets, []);
  f.ready();
  f.presented();
  assert.equal(f.state.phase, 'live');
  assert.deepEqual(f.packets.map(packet => packet.seq), [1, 3]);
});

test('a missing binary ready event cannot grow the early frame queue indefinitely', async t => {
  const f = await binary(t);
  for (let i = 1; i <= 17; i++) f.video(i);
  f.ready();
  assert.equal(f.state.phase, 'stopped');
  assert.equal(f.state.issue, 'disconnected');
  assert.equal(f.laneClosed, 1);
  assert.equal(f.disposed, 1);
  assert.deepEqual(f.packets, []);
});

test('legacy selection blocks input before acknowledgement and until the new display is presented', async t => {
  const f = fixture(t);
  const reply = Promise.withResolvers();
  f.answers.selectDisplay = () => reply.promise;
  await f.start();
  f.frame(1);
  f.presented();
  f.viewer.selectDisplay(1);
  f.viewer.input(move);
  f.frame(2);
  f.viewer.input(move);
  assert.equal(f.sent('input').length, 0);
  assert.equal(f.state.phase, 'opening');
  reply.resolve({ activeDisplayIndex: 1 });
  await setImmediate();
  f.frame(3);
  f.frame(4, 1);
  f.viewer.input(move);
  assert.deepEqual(f.packets.map(p => p.seq), [1, 4]);
  assert.equal(f.sent('input').length, 0);
  f.presented();
  f.viewer.input(move);
  assert.equal(f.state.phase, 'live');
  assert.equal(f.sent('input').length, 1);
});

test('binary selection and host display changes require a fresh presentation on the active display', async t => {
  const f = await binary(t);
  f.ready();
  f.video(1);
  f.presented();
  f.viewer.selectDisplay(1);
  f.viewer.input(move);
  f.video(2);
  f.control('displays.changed', { activeDisplayIndex: 1, displays });
  f.video(3, 1);
  f.viewer.input(move);
  await setImmediate();
  assert.equal(f.messages.filter(m => m.type === 'input').length, 0);
  assert.deepEqual(f.packets.map(p => p.seq), [1, 3]);
  const previous = f.presented;
  f.control('displays.changed', { activeDisplayIndex: 0, displays });
  previous();
  f.viewer.input(move);
  f.video(4, 1);
  f.video(5);
  f.viewer.input(move);
  await setImmediate();
  assert.equal(f.messages.filter(m => m.type === 'input').length, 0);
  assert.equal(f.state.phase, 'opening');
  f.presented();
  f.viewer.input(move);
  await setImmediate();
  assert.equal(f.messages.filter(m => m.type === 'input').length, 1);
  assert.equal(f.state.phase, 'live');
});

test('the screen that is shown is as wide as the computer says, in points', async t => {
  const laptop = { index: 0, width: 3456, height: 2234, scaleFactor: 2 };
  const beside = { index: 1, width: 2560, height: 1440, scaleFactor: 1 };
  const f = await binary(t);
  assert.equal(f.state.screenWidth, 0);
  f.control('session.ready', { mode: 'control', activeDisplayIndex: 0, displays: [laptop, beside] });
  assert.equal(f.state.screenWidth, 1728);
  f.video(1);
  f.presented();
  f.viewer.selectDisplay(1);
  assert.equal(f.state.screenWidth, 1728);
  f.control('displays.changed', { activeDisplayIndex: 1, displays: [laptop, beside] });
  assert.equal(f.state.screenWidth, 2560);
  f.control('displays.changed', { activeDisplayIndex: 1, displays: [laptop, { ...beside, width: 1920 }] });
  assert.equal(f.state.screenWidth, 1920);
  // Pixels are points on a computer that does not say how many make one.
  for (const scaleFactor of [undefined, null, 0, -2, '2']) {
    f.control('displays.changed', { activeDisplayIndex: 1, displays: [{ ...beside, scaleFactor }] });
    assert.equal(f.state.screenWidth, 2560, String(scaleFactor));
  }
  // It does not know the width, or says what no screen is.
  for (const width of [undefined, null, 0, -1920, 1, 1e9, '1920']) {
    f.control('displays.changed', { activeDisplayIndex: 1, displays: [laptop, { ...beside, width }] });
    assert.equal(f.state.screenWidth, 0, String(width));
  }
  // Nor does it know any more once the screen is not in the list.
  f.control('displays.changed', { activeDisplayIndex: 1, displays: [laptop, beside] });
  f.control('displays.changed', { activeDisplayIndex: 1, displays: [laptop] });
  assert.equal(f.state.screenWidth, 0);

  // An older computer only names the screen it switched to.
  const legacy = fixture(t);
  legacy.answers.open = () => ({ ...opened, displays: [laptop, beside] });
  await legacy.start();
  assert.equal(legacy.state.screenWidth, 1728);
  legacy.frame(1);
  legacy.presented();
  legacy.viewer.selectDisplay(1);
  await setImmediate();
  assert.deepEqual([legacy.state.screen, legacy.state.screenWidth], [1, 2560]);
});

test('approval timeout copy stays outside upstream string tables and covers both languages', () => {
  assert.equal(rdApprovalTimeoutText('en'), 'Approval timed out.');
  assert.equal(rdApprovalTimeoutText('zh-CN'), '批准已超时。');
  assert.match(rdApprovalRetryText('en'), /Retry/);
  assert.match(rdApprovalRetryText('zh-CN'), /重试/);
  const page = readFileSync(new URL('../main/ets/pages/RemoteDesktopPage.ets', import.meta.url), 'utf8');
  assert.match(page, /case 'approval-timeout':\s*return rdApprovalTimeoutText\(this\.language\);/);
  assert.match(page, /relay === 'approval-timeout'[\s\S]*rdApprovalRetryText\(this\.language\)/);
  assert.equal(
    existsSync(new URL('../main/ets/theme/RemoteDesktopStrings.ets', import.meta.url)),
    false,
  );
  const yuyuTable = readFileSync(
    new URL('../main/ets/yuyu/RemoteDesktopStrings.ets', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(yuyuTable, /\brdApprovalTimeout\b|\brdApprovalRetry\b/);
});

test('only a failed connection counts as a lost desktop', async t => {
  const dropped = await binary(t);
  dropped.ready();
  dropped.video(1);
  dropped.presented();
  dropped.end();
  await setImmediate();
  assert.deepEqual([dropped.state.issue, dropped.state.lost, dropped.state.answered], ['disconnected', true, true]);
  const ended = fixture(t);
  await ended.start();
  ended.emit('closed');
  assert.deepEqual([ended.state.issue, ended.state.lost], ['disconnected', false]);
});

const beforeMove = [{ index: 0, id: 10 }, { index: 1, id: 11, primary: true }, { index: 2, id: 12 }];
const [zero, primary, side] = beforeMove;
const movedSide = { index: 3, id: 12 };
const reused = { index: 2, id: 99 };
const afterMove = [zero, primary, reused, movedSide];

// Carry only the choices from a real presentation into the new viewer.
async function watchedSide(t, original = beforeMove) {
  const f = fixture(t);
  f.answers.open = () => ({ ...opened, activeDisplayIndex: 2, displays: original });
  await f.start();
  f.frame(1, 2);
  f.presented();
  assert.equal(f.state.hasPicture, true);
  f.viewer.lose();
  return f.choices;
}

async function reopenScreen(t, lane, choices, probe, rows, activeDisplayIndex, pending) {
  const f = lane ? await binary(t, choices, false, undefined, 'p2p', undefined, probe) :
    fixture(t, 'direct', '1.1.0', choices);
  const report = { mode: 'control', activeDisplayIndex };
  if (rows !== undefined) report.displays = rows;
  if (lane) f.control('session.ready', report);
  else {
    if (probe !== undefined) f.answers.status = () => ({ ...ready, displays: probe });
    f.answers.open = () => ({ viewerId, ...report });
    if (pending) f.answers.selectDisplay = () => pending.promise;
    await f.start(true);
  }
  f.openIndex = (lane ? f.meta : f.sent('open')[0]).displayIndex;
  f.picture = lane ? f.video : f.frame;
  f.selections = () => (lane ? f.messages.filter(m => m.type === 'session.selectDisplay') :
    f.sent('selectDisplay')).map(m => m.displayIndex);
  f.inputs = () => (lane ? f.messages.filter(m => m.type === 'input') : f.sent('input')).map(m => m.event);
  f.report = (index, list) => {
    const data = { activeDisplayIndex: index, displays: list };
    if (lane) f.control('displays.changed', data);
    else f.emit('displays', data);
  };
  return f;
}

for (const lane of [false, true]) {
  const path = lane ? 'binary' : 'legacy';
  test('display return preselects the unique monitor or the primary on ' + path, async t => {
    for (const [rows, expected, original] of [
      [beforeMove, 2], [[zero, primary, movedSide], 3], [afterMove, 3],
      [[zero, primary], 1], [[zero, primary, reused], 1], [[zero, primary, { index: 2 }], 1],
      [[zero, primary, side, movedSide], 1], [beforeMove, 1, [zero, primary, { index: 2 }]],
      [[{ index: -1, primary: true }, { index: 4, id: 14 }, zero], 4],
    ]) {
      const f = await reopenScreen(t, lane, await watchedSide(t, original), rows, rows, expected);
      assert.equal(f.openIndex, expected, JSON.stringify(rows));
      f.picture(1, expected);
      f.presented();
      await setImmediate();
      assert.deepEqual(f.selections(), []);
      assert.deepEqual([f.state.hasPicture, f.state.screen], [true, expected]);
      f.viewer.lose();
    }
  });

  for (const [probe, status, rows, initial, target] of [
    ['missing', undefined, afterMove, 0, 3], ['stale', beforeMove, afterMove, 2, 3],
    ['empty', [], [], 0, 3], ['replaced', beforeMove, [zero, primary, reused], 2, 1],
  ]) {
    test('display return corrects a provisional ' + path + ' screen once after ' + probe + ' status', async t => {
      const pending = Promise.withResolvers();
      const f = await reopenScreen(t, lane, await watchedSide(t), status, rows, initial, pending);
      const stale = f.presented;
      f.picture(1, initial);
      stale?.();
      f.viewer.input(move);
      if (!rows.length) f.report(initial, afterMove);
      await setImmediate();
      assert.deepEqual(f.selections(), [target]);
      assert.deepEqual(f.inputs(), []);
      if (lane) f.report(target, rows.length ? rows : afterMove);
      else pending.resolve({ activeDisplayIndex: target, display: target === 3 ? movedSide : primary });
      await setImmediate();
      f.picture(2, initial);
      f.picture(3, target);
      stale?.();
      f.viewer.input(move);
      assert.equal(f.state.hasPicture, false);
      f.presented();
      f.viewer.input(move);
      await setImmediate();
      assert.equal(f.state.screen, target);
      assert.deepEqual(f.inputs(), [move]);
      assert.deepEqual(f.selections(), [target]);
    });
  }

  test('display return keeps the current status when a ' + path + ' receipt has only an index', async t => {
    const choices = await watchedSide(t);
    const corner = choices.view = { zoom: 2, x: 0.7, y: 0.6 };
    const f = await reopenScreen(t, lane, choices, afterMove, undefined, 0, Promise.withResolvers());
    await setImmediate();
    assert.deepEqual(f.selections(), [3]);
    f.report(3, undefined);
    f.picture(1, 3);
    f.presented();
    assert.equal(choices.view, corner);
    f.viewer.close('paused');
  });

  test('display return ignores a late draw from a lost ' + path + ' selection', async t => {
    const choices = await watchedSide(t);
    const f = await reopenScreen(t, lane, choices, beforeMove, beforeMove, 2);
    f.picture(1, 2);
    f.presented();
    f.viewer.selectDisplay(0);
    await setImmediate();
    assert.deepEqual(f.selections(), [0]);
    if (lane) f.report(0, beforeMove);
    f.picture(2, 0);
    assert.equal(f.packets.at(-1).displayIndex, 0);
    const late = f.presented;
    f.viewer.lose();
    late();
    const next = await reopenScreen(t, lane, choices, afterMove, afterMove, 3);
    assert.equal(next.openIndex, 3);
    next.picture(1, 3);
    late();
    assert.equal(next.state.hasPicture, false);
    next.presented();
    assert.equal(next.state.hasPicture, true);
  });
}

for (const lane of [false, true]) {
  const path = lane ? 'binary' : 'legacy';
  test('unnumbered ' + path + ' desktop returns with omitted or empty lists', async t => {
    for (const status of [undefined, []]) for (const rows of [undefined, []]) {
      const first = await reopenScreen(t, lane, new DesktopChoices(), [], [], 1);
      first.picture(1);
      first.presented();
      assert.equal(first.state.hasPicture, true);
      const choices = first.choices;
      choices.view = { zoom: 2, x: 0.6, y: 0.5 };
      first.viewer.lose();
      const again = await reopenScreen(t, lane, choices, status, rows, 1);
      assert.equal(again.openIndex, undefined);
      again.picture(2, 2);
      again.picture(3);
      again.presented();
      assert.deepEqual(again.packets.map(p => p.seq), [3]);
      assert.equal(again.state.hasPicture, true);
      assert.equal(choices.view, undefined);
      if (lane) again.control('notice', { code: 'no_active_display' });
      else again.emit('notice', { code: 'no_active_display' });
      again.report(1, []);
      again.picture(4);
      again.presented();
      assert.equal(again.state.hasPicture, false);
      again.viewer.close('paused');
    }
  });

  test('an empty list on ' + path + ' return gates a previously listed screen even without IDs', async t => {
    const choices = await watchedSide(t, [{ index: 2 }]);
    const f = await reopenScreen(t, lane, choices, [], [], 0);
    f.picture(1);
    f.presented();
    assert.equal(f.state.hasPicture, false);
    f.report(0, [zero]);
    f.picture(2);
    f.presented();
    assert.equal(f.state.hasPicture, true);
    f.viewer.close('paused');
  });

  test('duplicate IDs confirm the requested primary by index on ' + path, async t => {
    const main = { ...movedSide, primary: true };
    for (const rows of [[zero, side, main], [zero, main, side]]) {
      const choices = await watchedSide(t);
      choices.view = { zoom: 2, x: 0.6, y: 0.5 };
      const f = await reopenScreen(t, lane, choices, undefined, rows, 0, Promise.withResolvers());
      await setImmediate();
      assert.deepEqual(f.selections(), [3]);
      f.report(3, rows);
      f.picture(1, 3);
      f.presented();
      await setImmediate();
      assert.deepEqual([f.state.hasPicture, f.state.screen, choices.view], [true, 3, undefined]);
      assert.deepEqual(f.selections(), [3]);
      f.viewer.close('paused');
    }
  });
}

for (const source of ['status', 'displays.changed', 'session.ready']) for (const empty of [false, true]) {
  test('same-index replacement gates old draws and capture times via ' + source + (empty ? ' after empty' : ' directly'), async t => {
    const f = await binary(t);
    const report = displays => {
      if (source === 'status') f.emit('status', { status: { ...ready, displays } });
      else f.control(source, { mode: 'control', activeDisplayIndex: 0, displays });
    };
    f.control('session.ready', { mode: 'control', activeDisplayIndex: 0, displays: [zero] });
    f.video(5000);
    const late = f.presented;
    late();
    const view = f.choices.view = { zoom: 2, x: 0.6, y: 0.5 };
    f.now += 500;
    if (empty) { report([]); f.now += 100; }
    report([{ index: 0, id: 88 }]);
    const pending = f.presented;
    const unchanged = () => assert.deepEqual([f.state.hasPicture, f.choices.displayId, f.choices.view], [false, 10, view]);
    late();
    unchanged();
    f.video(5499);
    pending();
    f.presented();
    f.viewer.input(move);
    unchanged();
    await setImmediate();
    assert.deepEqual(f.messages.filter(m => m.type === 'input'), []);
    f.video(5501);
    pending();
    unchanged();
    f.presented();
    f.viewer.input(move);
    await setImmediate();
    assert.deepEqual([f.state.hasPicture, f.choices.displayId, f.choices.view], [true, 88, undefined]);
    assert.deepEqual(f.messages.filter(m => m.type === 'input').map(m => m.event), [move]);
    f.viewer.close('paused');
  });
}

test('display return honors a manual choice ahead of the automatic correction receipt', async t => {
  const f = await reopenScreen(t, true, await watchedSide(t), undefined, afterMove, 0);
  await setImmediate();
  f.viewer.selectDisplay(2);
  await setImmediate();
  assert.deepEqual(f.selections(), [3, 2]);
  f.report(3, afterMove);
  f.picture(1, 3);
  f.presented?.();
  assert.equal(f.state.hasPicture, false);
  f.report(2, afterMove);
  f.picture(2, 2);
  f.presented();
  assert.deepEqual([f.state.hasPicture, f.state.screen], [true, 2]);
  f.viewer.lose();
  const next = await reopenScreen(t, false, f.choices, afterMove, afterMove, 2);
  assert.equal(next.openIndex, 2);
});

test('a presented matching ID alone inherits the old view across display renumbering', async t => {
  for (const [rows, active, same] of [[afterMove, 3, true], [[zero, primary, reused], 1, false],
    [[{ ...side, primary: true }, movedSide], 2, false], [undefined, 0, false]]) {
    const choices = await watchedSide(t);
    const corner = choices.view = { zoom: 2, x: 0.7, y: 0.6 };
    const f = await reopenScreen(t, true, choices, rows, rows, active);
    f.picture(1, active);
    assert.deepEqual([choices.screen, choices.displayId, choices.view], [2, 12, corner]);
    f.presented();
    assert.equal(choices.screen, active);
    assert.equal(choices.view, same ? corner : undefined);
    if (same) {
      f.viewer.selectDisplay(2);
      f.report(2, afterMove);
      f.picture(2, 2);
      assert.equal(choices.view, corner);
      f.presented();
      assert.equal(choices.view, undefined);
    }
    f.viewer.close('paused');
  }
});

test('display return accepts the default of an old host with no screen fields', async t => {
  const f = await reopenScreen(t, false, await watchedSide(t), undefined, undefined, 0);
  assert.equal(f.openIndex, undefined);
  f.picture(1, 0);
  f.presented();
  f.viewer.input(move);
  assert.deepEqual(f.inputs(), [move]);
  assert.deepEqual(f.selections(), []);
});

test('a reopened desktop keeps the chosen quality, display and view lock', async t => {
  const first = fixture(t);
  first.answers.open = () => ({ ...opened, displays: beforeMove });
  await first.start();
  first.frame(1);
  first.presented();
  first.viewer.setQuality('smooth');
  first.viewer.selectDisplay(1);
  await setImmediate();
  first.frame(2, 1);
  first.presented();
  first.viewer.setMode('view');
  await setImmediate();
  first.viewer.lose();
  const next = fixture(t, 'direct', '1.1.1', first.choices);
  next.answers.status = () => ({ ...ready, displays: beforeMove });
  next.answers.open = () => ({ ...opened, displays: beforeMove, activeDisplayIndex: 1 });
  await next.start(true);
  const { mode, quality, displayIndex } = next.sent('open')[0];
  assert.deepEqual([mode, quality, displayIndex], ['view', 'smooth', 1]);
  next.emit('modeChanged', { mode: 'control' });
  assert.equal(next.state.control, false);
});

test('a reopened desktop takes control back from the lost one only', async t => {
  for (const holder of ['lost', 'other']) {
    const first = fixture(t);
    first.answers.open = () => ({ ...opened, viewerId: 'lost' });
    await first.start();
    first.viewer.lose();
    const next = fixture(t, 'direct', '1.1.1', first.choices);
    next.answers.open = () => ({ ...opened, mode: 'view', activeController: { viewerId: holder } });
    await next.start(true);
    await setImmediate();
    assert.equal(next.sent('takeOver').length, holder === 'lost' ? 1 : 0);
    assert.equal(next.state.control, holder === 'lost');
  }
});

function reconnecting(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = { reachable: true, opened: 0, active: false, now: 0 };
  const reconnect = new DesktopReconnect(() => r.reachable, () => { r.opened++; },
    active => { r.active = active; }, () => r.now);
  r.rule = reconnect;
  r.stop = () => reconnect.stop();
  r.stopped = (streamed, state) => reconnect.stopped(
    Object.assign(new DesktopViewState(), { phase: 'stopped', issue: 'disconnected', ...state }), streamed);
  r.wait = ms => {
    for (let passed = 0; passed < ms; passed += 500) {
      r.now += 500;
      t.mock.timers.tick(500);
    }
  };
  return r;
}

test('a lost desktop opens again as soon as the computer is reachable', t => {
  const r = reconnecting(t);
  r.reachable = false;
  r.stopped(true, { lost: true });
  r.wait(40_000);
  assert.deepEqual([r.opened, r.active], [0, true]);
  r.reachable = true;
  r.wait(1500);
  assert.deepEqual([r.opened, r.active], [1, true]);
  r.stop();
  r.wait(60_000);
  assert.deepEqual([r.opened, r.active], [1, false]);
});

test('desktop retries survive cuts, use 0 1 2 4 8 10 seconds and reset after 30 seconds', t => {
  const r = reconnecting(t);
  r.rule.pictureCame();
  r.stopped(true, { lost: true, route: 'rdRelay' });
  t.mock.timers.tick(0);
  assert.equal(r.opened, 1, 'a sponsored picture retries immediately');
  let opened = 1;
  for (const ms of [1000, 2000, 4000, 8000, ...Array(50).fill(10000)]) {
    r.stopped(false, { issue: 'timeout', answered: true });
    r.wait(ms - 500);
    assert.equal(r.opened, opened);
    r.wait(500);
    assert.equal(r.opened, ++opened);
  }
  r.rule.pictureCame();
  r.wait(29500);
  r.stopped(true, { lost: true });
  r.wait(9500);
  assert.equal(r.opened, opened);
  r.wait(500);
  assert.equal(r.opened, ++opened);
  r.rule.pictureCame();
  r.wait(30000);
  r.stopped(true, { lost: true });
  t.mock.timers.tick(0);
  assert.equal(r.opened, ++opened);
  r.stop();
});

test('session cuts cost no tries, a full node gets 5s and a network change starts over', t => {
  const r = reconnecting(t);
  r.stopped(true, { lost: true });
  t.mock.timers.tick(0);
  for (let tries = 0; tries < 50; tries++) {
    r.stopped(false, { issue: 'offline' });
    r.wait(1500);
  }
  assert.equal(r.opened, 51, 'keep trying beyond a minute');
  const failure = new DataLaneFailure('noAddresses', { kind: 'unsupported' }, 'account-limit');
  r.stopped(false, { issue: 'restricted', failure });
  r.wait(4000);
  r.rule.sessionConnected();
  r.wait(500);
  assert.equal(r.opened, 51);
  r.wait(500);
  assert.equal(r.opened, 52);
  r.stopped(false, { issue: 'timeout' });
  r.rule.networkChanged();
  t.mock.timers.tick(0);
  assert.equal(r.opened, 53);
  r.stop();
  r.rule.networkChanged();
  r.wait(60000);
  assert.equal(r.opened, 53);
});

test('only a lost line can retry the first picture, permissions and explicit endings always stop', t => {
  const r = reconnecting(t);
  for (const issue of ['permission', 'paused', 'unsupported', 'enable', 'install', 'owner', 'disconnected']) {
    r.stopped(true, { issue });
    assert.equal(r.active, false, issue);
  }
  for (const relay of ['forbidden', 'host-policy', 'policy', 'host-signed-out', 'signed-out', 'unsupported',
    'busy', 'approval-timeout']) {
    r.stopped(true, { lost: true });
    r.stopped(false, { issue: 'restricted', failure: new DataLaneFailure('cellular', { kind: 'offline' }, relay) });
    assert.equal(r.active, false, relay);
  }
  r.stopped(false, { issue: 'timeout' });
  assert.equal(r.active, false);
  r.stopped(false, { lost: true });
  assert.equal(r.active, true);
  r.stop();
  r.stopped(true, { stoppedPlugin: true });
  assert.equal(r.active, true);
  r.stop();
});

test('an old host that answers after closing a stream ended it, on any route', async t => {
  for (const route of ['p2p', 'direct', 'ownRelay', 'rdRelay']) {
    for (const answers of [true, false]) {
      const pending = Promise.withResolvers();
      const f = await binary(t, undefined, false, () => pending.promise, route);
      f.ready();
      f.video(1);
      f.presented();
      f.end();
      assert.ok(f.state.askingHost, 'ask the original connection before retrying');
      pending.resolve(answers);
      await setImmediate();
      assert.equal(f.state.lost, !answers);
      assert.equal(f.state.phase, 'stopped');
    }
  }
});

test('a direct stream lost before presentation keeps the last displayed node for the next attempt', async t => {
  const node = { id: 'a' };
  const first = await binary(t, undefined, true, undefined, 'rdRelay', node);
  first.ready();
  first.presented();
  first.viewer.lose();
  const direct = await binary(t, first.choices, true, undefined, 'direct');
  direct.ready();
  direct.video(1);
  direct.viewer.lose();
  direct.presented();
  const retry = await binary(t, direct.choices, true, undefined, 'direct');
  assert.equal(retry.request.preferred, node, 'keep A until a different picture is presented');
  assert.equal(retry.choices.lastRoute, 'rdRelay');
  retry.ready();
  retry.presented();
  assert.equal(retry.choices.lastRoute, 'direct');
  assert.equal(retry.choices.node, undefined);
});

test('declining a node with no other route ends automatic retries until the user retries', async t => {
  const r = reconnecting(t);
  r.rule.pictureCame();
  const choices = new DesktopChoices();
  const start = () => {
    const f = fixture(t, 'cloud', undefined, choices);
    f.binding.link.features = [DATA_LANE_FEATURE];
    f.binding.options.rd = {};
    return f;
  };
  t.mock.method(ClientDataLane, 'dial', async (options, request) => {
    if (options.rd) await request.consent('South');
    throw new DataLaneFailure('unreachable', { kind: 'unsupported' }, options.rd ? 'declined' : 'unavailable');
  });
  const first = start();
  const waiting = first.start(true);
  await setImmediate();
  assert.equal(first.state.approval, 'South');
  first.viewer.answer(false);
  await waiting;
  assert.equal(first.state.failure.relay, 'declined');
  assert.equal(r.rule.stopped(first.state, false), false, 'cancel must stop the reconnect loop');
  r.wait(30000);
  assert.equal(r.opened, 0);
  choices.openedByUser();
  const retry = start();
  const again = retry.start(true);
  await setImmediate();
  assert.equal(retry.state.approval, 'South');
  retry.viewer.answer(false);
  await again;
});

test('a prior decline is still explained when the remaining routes fail on reconnect', async t => {
  const r = reconnecting(t);
  r.rule.pictureCame();
  const f = fixture(t, 'cloud');
  f.choices.declined = true;
  f.binding.link.features = [DATA_LANE_FEATURE];
  f.binding.options.rd = {};
  t.mock.method(ClientDataLane, 'dial', async options => {
    assert.equal(options.rd, undefined);
    throw new DataLaneFailure('unreachable', { kind: 'unsupported' }, 'unavailable');
  });
  await f.start(true);
  assert.equal(f.state.failure.relay, 'declined');
  assert.equal(r.rule.stopped(f.state, false), false);
});

test('a switch preserves the display, quality and control claim and commits only on presentation', async t => {
  for (const mode of ['view', 'control']) {
    const displays = beforeMove;
    const first = await binary(t, undefined, true, undefined, 'rdRelay', { id: 'old' });
    first.control('session.ready', { mode, activeDisplayIndex: 1, displays });
    first.presented();
    first.viewer.setQuality('crisp');
    const target = { node: { id: 'new' }, authorization: {} };
    let saves = 0;
    first.viewer.switchNode(target, () => saves++, () => true);
    first.viewer.close('paused');
    const next = await binary(t, first.choices, true, undefined, 'rdRelay', target.node, displays);
    assert.equal(next.request.switchTo, target);
    assert.equal(next.meta.replaces, first.id);
    assert.equal('takeOver' in next.meta, false);
    assert.equal(next.meta.mode, mode);
    assert.equal(next.meta.quality, 'crisp');
    assert.equal(next.meta.displayIndex, 1);
    next.control('session.ready', { mode, activeDisplayIndex: 1, displays });
    next.video(1, 1);
    assert.equal(saves, 0);
    next.presented();
    assert.equal(saves, 1);
    assert.equal(next.state.control, mode === 'control');
    next.viewer.lose();
    const retry = await binary(t, next.choices, true, undefined, 'rdRelay', target.node);
    assert.equal(retry.request.switchTo, undefined);
    assert.equal(retry.request.preferred, target.node);
    assert.equal(saves, 1);
  }
});

test('a switch cannot dial a new session after consent or while checking desktop status', async t => {
  for (const when of ['before restart', 'during status']) {
    const first = await binary(t, undefined, true, undefined, 'rdRelay', { id: 'old' });
    first.ready();
    first.presented();
    let current = true;
    const target = { node: { id: 'new' }, authorization: {} };
    assert.equal(first.viewer.switchNode(target, assert.fail, () => current), true);
    first.viewer.close('paused');
    const next = fixture(t, 'cloud', undefined, first.choices);
    next.binding.link.features = [DATA_LANE_FEATURE];
    const dial = t.mock.method(ClientDataLane, 'dial', async () => { throw new Error('unexpected dial'); });
    if (when === 'before restart') current = false;
    next.answers.status = () => { current = false; return ready; };
    await next.start(true);
    assert.equal(dial.mock.callCount(), 0, 'stale consent must never reach the data lane');
    assert.equal(next.sent('status').length, when === 'before restart' ? 0 : 1);
    assert.equal(next.state.previousNode.id, 'old');
    assert.equal(next.choices.change, undefined);
  }
});

test('a failed switch offers the previous route without automatic or legacy fallback', async t => {
  const previous = { id: 'old' };
  const target = { node: { id: 'new' }, authorization: {} };
  for (const failure of ['offline', 'legacy', 'lost', 'replaced', 'denied']) {
    const first = await binary(t, undefined, true, undefined, 'rdRelay', previous);
    first.ready();
    first.presented();
    first.viewer.switchNode(target, assert.fail, () => true);
    first.viewer.close('paused');
    const next = !['offline', 'legacy'].includes(failure)
      ? await binary(t, first.choices, true, undefined, 'rdRelay', failure === 'replaced' ? previous : target.node)
      : fixture(t, 'direct', undefined, first.choices);
    if (next.ready) {
      next.ready();
      if (failure === 'denied') next.binding.allowed = () => false;
      if (failure === 'lost') next.viewer.lose();
      next.presented();
    } else if (failure === 'offline') await next.viewer.start(undefined, first.choices, true);
    else await next.start(true);
    assert.equal(next.sent('open').length, 0);
    if (failure === 'legacy') {
      assert.equal(next.state.failure.direct, undefined);
      assert.equal(next.state.failure.peer, undefined);
      assert.equal(next.state.failure.relay, 'unsupported');
    }
    assert.equal(next.state.previousNode, previous);
    assert.equal(next.viewer.switchNode(target, assert.fail, () => true), false);
    const back = { node: previous, authorization: {} };
    assert.equal(next.viewer.switchNode(back, () => {}, () => true), true);
    assert.equal(next.choices.change.target, back);
    const retry = new DesktopReconnect(assert.fail, assert.fail, () => {}, () => 0);
    retry.pictureCame();
    assert.equal(retry.stopped(next.state, false), false);
  }
});

test('automatic replacements name the last viewer without asking for control, a user retry starts fresh', async t => {
  const first = await binary(t, undefined, true, assert.fail);
  first.ready();
  first.video(1);
  first.presented();
  first.end();
  await setImmediate();
  const next = await binary(t, first.choices, true, assert.fail);
  assert.equal(next.meta.replaces, first.id);
  assert.equal('takeOver' in next.meta, false);
  next.control('session.ready', { mode: 'view', activeController: { viewerId: first.id }, activeDisplayIndex: 0 });
  await setImmediate();
  assert.deepEqual(next.messages.map(m => m.type), ['session.ping']);
  assert.equal(next.choices.viewOnly, true);
  next.viewer.lose();
  const last = await binary(t, next.choices, true, assert.fail);
  assert.equal(last.meta.mode, 'view');
  last.choices.openedByUser();
  const manual = await binary(t, last.choices, true);
  assert.equal('replaces' in manual.meta, false);
});

test('two failed control opens and the next automatic dial still replace the last live viewer', async t => {
  const live = await binary(t, undefined, true);
  live.ready();
  live.video(1);
  live.presented();
  live.end();
  await setImmediate();
  const retry = fixture(t, 'cloud', '1.1.1', live.choices);
  retry.binding.link.features = [DATA_LANE_FEATURE, 'remote-desktop-replaces'];
  const opens = [];
  t.mock.method(ClientDataLane, 'dial', async (options, request) => {
    for (const route of ['direct', 'p2p']) {
      options.onStage(route);
      const lost = await request.attach({
        route, close() {},
        async openStream(target, { meta }) {
          opens.push({ channel: target.channel, ...meta });
          throw new Error('line lost before control reached the computer');
        },
      }).catch(error => error);
      if (route === 'p2p') throw lost;
    }
  });
  await retry.start(true);
  assert.equal(retry.state.lost, true);
  const next = await binary(t, retry.choices, true);
  assert.deepEqual(opens.map(m => m.channel), ['rd/control', 'rd/control']);
  assert.equal(new Set([live.id, ...opens.map(m => m.viewerId), next.id]).size, 4);
  assert.deepEqual([...opens, next.meta].map(m => m.replaces), [live.id, live.id, live.id],
    'keep the live viewer across both candidates and the next dial');
  assert.equal(next.choices.replaces, next.id, 'only a complete pair of streams advances the ID');
});

test('an owner demotion stays read-only, and an explicit ending cannot start another try', async t => {
  for (const modern of [true, false]) {
    const first = await binary(t, undefined, modern);
    first.ready();
    first.control('mode.changed', { mode: 'view' });
    first.viewer.lose();
    const next = await binary(t, first.choices, modern);
    assert.equal(next.meta.mode, 'view');
    assert.equal('replaces' in next.meta, modern);
    next.ready();
    next.control('session.closed', { reason: 'host_disconnected' });
    assert.equal(next.state.issue, 'owner');
    assert.equal(next.state.lost, false);
  }
});

test('owner refusal in lane.ack stops a replacement even when the goodbye was lost', async t => {
  const f = fixture(t);
  f.binding.link.features = [DATA_LANE_FEATURE, 'remote-desktop-replaces'];
  offerLane(t, () => ({
    async openStream() {
      throw new LaneRequestError({ code: 'forbidden', dataReason: 'rd_owner_disconnected', message: '' });
    },
    close() {},
  }));
  await f.start(true);
  assert.equal(f.state.issue, 'owner');
  assert.equal(f.state.lost, false);
});

test('a node departure probes once only on old computers, a lost node needs no answer', async t => {
  for (const [modern, end, count, lost] of [
    [false, 'left', 1, false], [true, 'left', 0, true], [false, 'lost', 0, true], [true, 'refused', 0, false],
  ]) {
    let calls = 0;
    const f = await binary(t, undefined, modern, async () => { calls++; return true; }, 'rdRelay');
    f.ready();
    f.video(1);
    f.presented();
    f.fail(new DataLaneFailure('cellular', { kind: 'unsupported' }, 'node-failed', '', 0, end));
    await setImmediate();
    assert.equal(calls, count, end);
    assert.equal(f.state.lost, lost, end);
  }
});

test('the reason on a single stream also ends a replacement, except for a stopped plugin', async t => {
  for (const [word, issue] of [['host_disconnected', 'owner'], ['plugin_stopped', 'disconnected'],
    ['disabled', 'disconnected']]) {
    const f = await binary(t, undefined, true);
    f.ready();
    f.fail(new LaneRequestError({ code: 'closed', message: 'Closed: ' + word }));
    assert.equal(f.state.lost, false, word);
    assert.equal(f.state.issue, issue, word);
    assert.equal(f.state.stoppedPlugin, word === 'plugin_stopped');
  }
});

test('a refusal, lock or user exit wins even while waiting for the computer to answer', async t => {
  for (const how of ['over', 'background', 'exit']) {
    const pending = Promise.withResolvers();
    const f = await binary(t, undefined, false, () => pending.promise);
    f.ready();
    f.end();
    if (how === 'exit') f.viewer.close('paused');
    else f.viewer.disconnected(how);
    pending.resolve(false);
    await setImmediate();
    assert.equal(f.state.lost, false, how);
    assert.equal(f.state.askingHost, false);
    assert.equal(f.state.phase, 'stopped');
  }
});

test('a control cut retries and a background pause leaves the last route for the foreground', async t => {
  const f = await binary(t, undefined, true, undefined, 'rdRelay');
  f.ready();
  f.video(1);
  f.presented();
  f.viewer.disconnected('background');
  assert.equal(f.state.issue, 'paused');
  const next = await binary(t, f.choices, true);
  assert.equal(next.binding.options.lastRoute, 'rdRelay');
  assert.equal(next.meta.replaces, f.id);
  next.viewer.disconnected('cut');
  assert.equal(next.state.cut, true);
});

test('three slow smoothed answers warn once, five calm seconds recover once', () => {
  const latency = new viewer.RemoteDesktopLatency();
  let now = 0;
  let id = 0;
  const answer = ms => {
    latency.sent(++id, now);
    now += ms;
    latency.answered(id, now);
    return latency.poor;
  };
  assert.equal(answer(40), false);
  assert.deepEqual(Array.from({ length: 7 }, () => answer(300)), [false, false, false, false, true, true, true]);
  assert.equal(answer(40), true);
  assert.equal(answer(40), true);
  latency.look(now + 4999);
  assert.equal(latency.poor, true);
  latency.look(now + 5000);
  assert.equal(latency.poor, false);
  assert.ok(latency.shownMs < 200);
});

test('delayed answers keep their own clock and only completed heartbeats change the RTT', () => {
  const latency = new viewer.RemoteDesktopLatency();
  latency.sent(1, 0);
  latency.look(10000);
  assert.equal(latency.shownMs, undefined);
  assert.equal(latency.poor, false);
  latency.sent(2, 10000);
  latency.answered(2, 10040);
  latency.answered(1, 10041);
  assert.equal(latency.shownMs, 40);
  latency.sent(3, 12000);
  latency.sent(4, 14000);
  latency.look(15999);
  assert.equal(latency.shownMs, 40);
  assert.equal(latency.poor, false);
  latency.look(16000);
  assert.equal(latency.poor, true);
  latency.look(18000);
  assert.equal(latency.shownMs, 40);
  latency.answered(4, 18000);
  assert.equal(latency.shownMs, 4000);
  assert.equal(latency.smoothedMs, 1228);
});

test('an unanswered ping warns after four seconds without replacing the measured RTT', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = await binary(t, undefined, true, undefined, 'rdRelay', { id: 'test-node' });
  const first = f.messages.find(m => m.type === 'session.ping');
  assert.ok(first, 'send the first ping immediately');
  f.ready();
  f.video(1);
  f.presented();
  f.now += 40;
  f.control('session.pong', { id: first.id, sentAtMs: -1 });
  assert.equal(f.state.rtt, 40);
  const readings = [];
  for (let i = 1; i <= 6; i++) {
    f.now = 1000 + 1000 * i;
    t.mock.timers.tick(1000);
    readings.push(f.state.rtt);
    f.control('session.stats', { fps: 24, rttMs: 7 });
    assert.equal(f.state.poor, i >= 6);
  }
  assert.deepEqual(readings, [40, 40, 40, 40, 40, 40]);
  assert.equal(f.state.rtt, 40);
  const pings = f.messages.filter(m => m.type === 'session.ping');
  assert.equal(pings.length, 4);
  f.now += 80;
  f.control('session.pong', { id: pings[3].id });
  f.control('session.pong', { id: pings[1].id });
  assert.equal(f.state.rtt, 80);
});

test('desktop stats use elapsed time for local FPS and prefer a current host sample', async t => {
  const f = await binary(t);
  f.ready();
  f.video(1);
  f.presented();
  for (let seq = 2; seq <= 6; seq++) {
    f.now += 100;
    f.video(seq);
  }
  assert.equal(f.state.fps, 12);
  f.control('session.stats', { fps: 25 });
  assert.equal(f.state.fps, 25);
  for (let seq = 7; seq <= 9; seq++) {
    f.now += 250;
    f.video(seq);
    assert.equal(f.state.fps, 25);
  }
  f.control('session.stats', { bitrateBps: 100000 });
  assert.equal(f.state.fps, 4);
  for (const fps of [0, -1, '25']) {
    f.control('session.stats', { fps: 25 });
    f.control('session.stats', { fps });
    assert.equal(f.state.fps, 4);
  }
});

test('desktop stats fall back to local FPS when the host stops reporting', async t => {
  const f = fixture(t);
  await f.start();
  f.frame(1);
  f.presented();
  f.emit('stats', { stats: { fps: 24.8 } });
  for (let seq = 2; seq <= 5; seq++) {
    f.now += 750;
    f.frame(seq);
    if (seq === 3) assert.equal(f.state.fps, 25);
  }
  assert.equal(f.state.fps, 1);
  f.emit('stats', { viewerId: 'old-viewer', stats: { fps: 45 } });
  assert.equal(f.state.fps, 1);
});

for (const route of ['direct', 'ownRelay']) {
  test(`legacy desktop stats expire during silence on ${route}`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const f = fixture(t, route);
    const advance = ms => {
      f.now += ms;
      t.mock.timers.tick(ms);
    };
    await f.start();
    f.frame(1);
    f.presented();
    for (let seq = 2; seq <= 6; seq++) {
      advance(100);
      f.frame(seq);
    }
    assert.equal(f.state.fps, 12);
    f.emit('stats', { stats: { fps: 25, rttMs: 40, bitrateBps: 100000, droppedFrames: 1 } });
    assert.equal(f.state.fps, 25);
    const calls = f.calls.length;
    const updates = f.states.length;
    advance(500);
    advance(1000);
    advance(499);
    const before = f.state.fps;
    advance(1);
    const atExpiry = f.state.fps;
    advance(3000);
    assert.deepEqual([before, atExpiry, f.state.fps], [25, 0, 0]);
    assert.deepEqual([f.state.rtt, f.state.poor, f.state.bitrate, f.state.dropped], [40, false, 100000, 1]);
    assert.equal(f.states.length, updates + 1);
    assert.equal(f.calls.length, calls);
  });
}

test('closing a legacy viewer cancels the pending desktop stats refresh', async t => {
  const pending = new Set();
  t.mock.method(globalThis, 'setTimeout', run => {
    pending.add(run);
    return run;
  });
  t.mock.method(globalThis, 'clearTimeout', timer => pending.delete(timer));
  const f = fixture(t);
  await f.start();
  f.frame(1);
  f.presented();
  f.emit('stats', { stats: { fps: 25 } });
  assert.equal(pending.size, 1);
  const [refresh] = pending;
  f.viewer.close('paused');
  assert.equal(pending.size, 0);
  const updates = f.states.length;
  f.now += 5000;
  refresh();
  assert.equal(f.states.length, updates);
  assert.equal(pending.size, 0);
});

test('desktop stats expire on a silent video lane without inventing a first RTT', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = await binary(t);
  f.ready();
  f.video(1);
  f.presented();
  f.control('session.stats', { fps: 25, viewerId: undefined });
  assert.equal(f.state.fps, 25);
  for (let i = 0; i < 5; i++) {
    f.now += 1000;
    t.mock.timers.tick(1000);
  }
  assert.deepEqual([f.state.fps, f.state.rtt, f.state.poor], [0, 0, false]);
});

test('desktop stats count only the selected display while its first picture is pending', async t => {
  const f = await binary(t);
  f.ready();
  f.video(1);
  f.presented();
  f.control('session.stats', { fps: 25 });
  f.viewer.selectDisplay(1);
  f.control('displays.changed', { activeDisplayIndex: 1, displays });
  assert.equal(f.state.fps, 0);
  f.video(2, 1);
  f.now += 750;
  f.video(3, 1);
  f.presented();
  assert.equal(f.state.fps, 3);
});

test('desktop stats and pongs from a previous viewer cannot replace current readings', async t => {
  const f = await binary(t);
  f.ready();
  const id = f.messages.find(m => m.type === 'session.ping').id;
  f.control('session.stats', { fps: 25, rttMs: 7 });
  f.now += 20;
  f.control('session.stats', { viewerId: 'old-viewer', fps: 60, rttMs: 1 });
  f.control('session.pong', { viewerId: 'old-viewer', id });
  assert.deepEqual([f.state.fps, f.state.rtt], [25, 7]);
  f.now += 20;
  f.control('session.pong', { id, viewerId: undefined });
  assert.equal(f.state.rtt, 40);
});

test('one local line for each opening, at the first picture or on failure, without host details', async t => {
  const f = await binary(t);
  f.now += 8;
  f.ready();
  f.video(1);
  f.now += 32;
  f.presented();
  f.video(2);
  f.viewer.lose();
  assert.equal(f.logs.length, 1, 'a retry logs the first presentation once');
  assert.match(f.logs[0], /^desktop retry network=vpn /);
  assert.match(f.logs[0], /status=0ms.*control=0ms.*video=0ms.*ready=8ms.*picture=40ms route=p2p/);
  assert.ok(!f.logs[0].includes(f.id));
  const refused = fixture(t);
  refused.answers.status = () => ({ ...ready, permissionsReady: false, detail: 'private.example' });
  await refused.start();
  assert.deepEqual(refused.logs, ['desktop open network=vpn status=0ms permission=0ms']);
});

test('a node that loses the host while opening video still needs the old computer to answer', async t => {
  let checked = 0;
  const f = fixture(t);
  f.binding.link.features = [DATA_LANE_FEATURE];
  f.binding.link.hostAnswers = async () => { checked++; return true; };
  offerLane(t, () => ({
    async openStream(target) {
      if (target.channel === 'rd/control') return { onData() {}, onEnd() {}, onClose() {} };
      throw new DataLaneFailure('cellular', { kind: 'unsupported' }, 'node-failed', '', 0, 'left');
    },
    close() {},
  }));
  await f.start(true);
  await setImmediate();
  assert.equal(checked, 1, 'probe even if video did not open');
  assert.equal(f.state.lost, false);
  assert.equal(f.state.issue, 'disconnected');
});

test('a refusal is not traced or retried as a broken connection', async t => {
  const f = fixture(t);
  f.answers.status = () => { throw new LaneRequestError({ code: 'forbidden', message: 'private.example' }); };
  await f.start(true);
  assert.equal(f.state.lost, false);
  assert.match(f.logs[0], /forbidden=0ms/);
  assert.doesNotMatch(f.logs[0], /private/);
});

test('an old host demotion before video opens is remembered even when the next path needs a new dial', async t => {
  const f = fixture(t);
  f.binding.link.features = [DATA_LANE_FEATURE];
  offerLane(t, () => ({
    async openStream(target, { meta }) {
      if (target.channel === 'rd/video') throw new Error('connection gone');
      return {
        onData(receive) {
          for (const [type, mode] of [['session.ready', 'control'], ['mode.changed', 'view']]) {
            receive(encodeRemoteDesktopControlMessage({ type, mode, viewerId: meta.viewerId, activeDisplayIndex: 0 }));
          }
        },
        consume() {}, onEnd() {}, onClose() {},
      };
    },
    close() {},
  }));
  await f.start();
  assert.equal(f.choices.viewOnly, true, 'remember a demotion before the last path fails');
  assert.equal(f.state.lost, true);
});

test('only the user can restore control after a live demotion on an old host', async t => {
  const f = await binary(t);
  f.ready();
  f.control('mode.changed', { mode: 'view' });
  f.ready();
  assert.equal(f.state.control, false);
  assert.equal(f.choices.viewOnly, true);
  f.viewer.setMode('control');
  f.control('mode.changed', { mode: 'control' });
  assert.equal(f.state.control, true);
  assert.equal(f.choices.viewOnly, false);
});

test('a ready message naming the previous controller still allows a claim on an old host', async t => {
  const choices = new DesktopChoices();
  choices.lostId = 'previous';
  const f = await binary(t, choices);
  f.control('session.ready', { mode: 'view', activeController: { viewerId: 'previous' }, activeDisplayIndex: 0 });
  assert.equal(f.messages.at(-1).type, 'session.takeOver');
});

const lostViewer = 'rd_0123456789abcdef';
for (const [scenario, controller, demoted, modern, expected] of [
  ['own old viewer', lostViewer, false, false, 'control'],
  ['another viewer', 'rd_123456789abcdef0', false, false, 'view'],
  ['explicit demotion', lostViewer, true, false, 'view'],
  ['host handles replacement', lostViewer, false, true, 'view'],
]) {
  test('the controller before video setup fails determines the next request: ' + scenario, async t => {
    const f = fixture(t);
    f.choices.lostId = lostViewer;
    f.choices.replaces = lostViewer;
    f.binding.link.features = [DATA_LANE_FEATURE, ...(modern ? ['remote-desktop-replaces'] : [])];
    offerLane(t, () => ({
      async openStream(target, { meta }) {
        if (target.channel === 'rd/video') throw new Error('connection gone');
        return {
          onData(receive) {
            const viewerId = meta.viewerId;
            receive(encodeRemoteDesktopControlMessage({ type: 'session.ready', mode: 'view', viewerId,
              activeController: { viewerId: controller }, activeDisplayIndex: 0 }));
            if (demoted) receive(encodeRemoteDesktopControlMessage({ type: 'mode.changed', mode: 'view', viewerId }));
          },
          consume() {}, onEnd() {}, onClose() {},
        };
      },
      close() {},
    }));
    await f.start(true);
    assert.equal(f.state.lost, true);
    const next = await binary(t, f.choices, modern);
    assert.equal(next.meta.mode, expected);
    assert.equal(next.meta.replaces, modern ? lostViewer : undefined);
    assert.equal(next.choices.lostId, expected === 'control' ? lostViewer : '');
    next.control('session.ready', { mode: 'view', activeController: { viewerId: lostViewer }, activeDisplayIndex: 0 });
    assert.equal(next.messages.some(message => message.type === 'session.takeOver'), expected === 'control');
  });
}

// Replace only the system pasteboard. The lane still encodes and decodes each control message.
async function clipboardLane(t, choices, clipboard = true) {
  const f = await binary(t, choices);
  f.control('session.ready', { mode: 'control', activeDisplayIndex: 0, displays, clipboard });
  f.video(1);
  f.presented();
  f.paste = (text, shareable = true, platform = 'darwin') =>
    f.viewer.paste(platform, async () => ({ text, shareable }));
  f.receive = (id, part, parts, text) => f.control('clipboard', { id, part, parts, text });
  f.actions = () => f.messages.filter(m => m.type === 'input' || m.type === 'clipboard');
  return f;
}

test('clipboard paste holds later keys through the read and the last part, then uses only a shortcut', async t => {
  const f = await clipboardLane(t);
  const read = Promise.withResolvers();
  const sent = Promise.withResolvers();
  const text = '字'.repeat(50000);
  f.hold = sent.promise;
  f.viewer.paste('darwin', () => read.promise);
  f.viewer.input({ kind: 'key', action: 'press', code: 'Enter' });
  assert.equal(f.actions().length, 0);
  read.resolve({ text, shareable: true });
  await setImmediate();
  assert.deepEqual(f.actions().map(m => m.type), ['clipboard']);
  sent.resolve();
  await setImmediate();
  assert.deepEqual(f.actions().map(m => m.part ?? m.event.code), [0, 1, 2, 3, 4, 'Enter']);
  assert.equal(f.actions().slice(0, 5).map(m => m.text).join(''), text);
  assert.ok(f.actions().slice(0, 5).every(m => m.paste === true));
  f.paste(text);
  await setImmediate();
  assert.deepEqual(f.actions().slice(6), [
    { type: 'input', event: { kind: 'key', code: 'KeyV', action: 'press', modifiers: ['meta'] } },
  ]);
});

test('only a successful phone write confirms shared text and failures reveal no clipboard content', async t => {
  const f = await clipboardLane(t);
  f.receive(1, 0, 2, 'from ');
  assert.deepEqual(f.writes, []);
  f.receive(1, 1, 2, 'desktop');
  await setImmediate();
  assert.deepEqual(f.writes, ['from desktop']);
  f.paste('from desktop', true, 'win32');
  await setImmediate();
  assert.deepEqual(f.actions(), [
    { type: 'input', event: { kind: 'key', code: 'KeyV', action: 'press', modifiers: ['ctrl'] } },
  ]);
  f.write = async () => { throw new Error('unavailable'); };
  f.receive(2, 0, 1, 'other');
  await setImmediate();
  assert.deepEqual(f.notices, ['writeFailed']);
  f.paste('other');
  await setImmediate();
  assert.equal(f.actions().at(-1).type, 'clipboard');
  f.control('clipboard.long');
  f.paste('other');
  await setImmediate();
  assert.deepEqual(f.notices, ['writeFailed', 'tooLong']);
  assert.equal(f.actions().at(-1).type, 'clipboard');
  assert.equal(f.state.phase, 'live');
  assert.doesNotMatch(f.logs.join(' '), /from desktop|other|unavailable/);
});

test('only explicit sharing carries text and local-only data always uses typing', async t => {
  const f = await clipboardLane(t);
  f.paste('local', false);
  for (const clipboard of [false, undefined, 'true', 1]) {
    await setImmediate();
    f.control('session.ready', { activeDisplayIndex: 0, mode: 'control', clipboard });
    f.control('mode.changed', { mode: 'control', clipboard: true });
    f.receive(1, 0, 1, 'ignored');
    f.control('clipboard.long');
    f.paste('local');
  }
  await setImmediate();
  assert.deepEqual(f.actions().map(m => m.event?.text), Array(5).fill('local'));
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.notices, []);
  const old = fixture(t);
  old.answers.open = () => ({ ...opened, clipboard: true });
  await old.start();
  old.frame(1);
  old.presented();
  const text = '中'.repeat(4000);
  old.viewer.paste('darwin', async () => ({ text, shareable: true }));
  await setImmediate();
  assert.equal(old.sent('open')[0].clipboard, undefined);
  assert.equal(old.sent('input').map(m => m.event.text).join(''), text);
});

test('a long paste sends nothing, even through the typing fallback', async t => {
  const f = await clipboardLane(t);
  for (const shareable of [true, false]) f.paste('a'.repeat(1000001), shareable);
  await setImmediate();
  assert.deepEqual(f.notices, ['tooLong', 'tooLong']);
  assert.equal(f.actions().length, 0);
});

test('losing control cancels pending reads, keys and remaining parts even if control comes back', async t => {
  const f = await clipboardLane(t);
  const read = Promise.withResolvers();
  f.viewer.paste('darwin', () => read.promise);
  f.viewer.input(move);
  f.control('mode.changed', { mode: 'view' });
  f.receive(1, 0, 1, 'ignored');
  let reads = 0;
  f.viewer.paste('darwin', async () => { reads++; });
  f.viewer.setMode('control');
  f.control('mode.changed', { mode: 'control' });
  assert.equal(f.state.control, true);
  read.resolve({ text: 'late', shareable: true });
  await setImmediate();
  assert.equal(reads, 0);
  assert.equal(f.actions().length, 0);
  assert.deepEqual(f.writes, []);
  const sent = Promise.withResolvers();
  f.hold = sent.promise;
  f.paste('x'.repeat(10001));
  await setImmediate();
  f.control('mode.changed', { mode: 'view' });
  f.viewer.setMode('control');
  f.control('mode.changed', { mode: 'control' });
  assert.equal(f.state.control, true);
  sent.resolve();
  await setImmediate();
  assert.deepEqual(f.actions().map(m => m.part), [0]);
});

test('a reopened desktop forgets confirmed text, partial transfers and late pasteboard work', async t => {
  const f = await clipboardLane(t);
  const writing = Promise.withResolvers();
  f.write = () => writing.promise;
  f.receive(1, 0, 1, 'first');
  await setImmediate();
  assert.deepEqual(f.writes, ['first']);
  f.receive(2, 0, 1, 'queued');
  f.receive(3, 0, 2, 'partial');
  f.viewer.close('paused');
  writing.reject(new Error('unavailable'));
  await setImmediate();
  assert.deepEqual(f.writes, ['first']);
  assert.deepEqual(f.notices, []);
  const next = await clipboardLane(t, f.choices);
  next.receive(3, 1, 2, 'tail');
  f.receive(3, 1, 2, 'late');
  next.paste('first');
  await setImmediate();
  assert.deepEqual(next.writes, []);
  assert.equal(next.actions()[0].type, 'clipboard');
  next.viewer.close('paused');
  const last = await clipboardLane(t, next.choices);
  last.paste('first');
  await setImmediate();
  assert.equal(last.actions()[0].type, 'clipboard');
});

test('a slow phone write never confirms an older copy over a newer one', async t => {
  const f = await clipboardLane(t);
  const writing = Promise.withResolvers();
  f.write = () => writing.promise;
  f.receive(1, 0, 1, 'old');
  await setImmediate();
  f.receive(2, 0, 1, 'second');
  f.receive(3, 0, 1, 'last');
  await setImmediate();
  assert.deepEqual(f.writes, ['old']);
  writing.resolve();
  await setImmediate();
  assert.deepEqual(f.writes, ['old', 'last']);
  f.paste('last');
  await setImmediate();
  assert.equal(f.actions()[0].event?.code, 'KeyV');
});

test('an unfinished phone write cannot turn a paste into a shortcut', async t => {
  const f = await clipboardLane(t);
  const writing = Promise.withResolvers();
  f.write = () => writing.promise;
  f.control('clipboard', { viewerId: 'other', id: 0, part: 0, parts: 1, text: 'ignored' });
  f.receive(1, 0, 1, 'pending');
  assert.deepEqual(f.writes, ['pending']);
  f.paste('pending');
  await setImmediate();
  assert.equal(f.actions()[0].type, 'clipboard');
  f.paste('new');
  await setImmediate();
  writing.resolve();
  await setImmediate();
  f.paste('new');
  await setImmediate();
  assert.equal(f.actions().at(-1).event?.code, 'KeyV');
});

const enterKey = { kind: 'key', action: 'press', code: 'Enter' };
const keyEvent = (code, action) => ({ kind: 'key', action, code });
const buttonEvent = action => ({ kind: 'mouseButton', action, button: 'left' });

async function heldPaste(t, size = 50000) {
  const f = await clipboardLane(t);
  const sent = Promise.withResolvers();
  f.hold = sent.promise;
  f.paste('a'.repeat(size));
  await setImmediate();
  assert.deepEqual(f.actions().map(m => m.part), [0]);
  f.resume = async () => { sent.resolve(); await setImmediate(); };
  return f;
}

test('dictation uses literal keyboard pieces on both transports without clipboard or trace text', async t => {
  const text = 'private words\n\t\u0001' + '字'.repeat(1359) + '🦊';
  const f = await clipboardLane(t);
  assert.equal(await f.viewer.sendLiteralText(text, () => true), true);
  const pieces = f.actions().map(m => m.event);
  assert.equal(pieces.length, 2);
  assert.ok(pieces.every(e => e.kind === 'text' && Buffer.byteLength(e.text) <= 4096));
  assert.equal(pieces.map(e => e.text).join(''), text);
  assert.deepEqual(f.writes, []);
  assert.doesNotMatch(JSON.stringify([f.logs, f.states, f.notices]), /private words/);
  const old = fixture(t);
  await old.start();
  assert.equal(await old.viewer.sendLiteralText(text, () => true), false);
  old.frame(1);
  old.presented();
  old.answers.input = () => ({ ok: true });
  assert.equal(await old.viewer.sendLiteralText(text, () => true), true);
  assert.deepEqual(old.sent('input').map(p => p.event), pieces);
  old.answers.input = () => ({});
  assert.equal(await old.viewer.sendLiteralText(text, () => true), false);
  old.answers.input = () => { throw new Error('private words'); };
  assert.equal(await old.viewer.sendLiteralText(text, () => true), false);
  assert.doesNotMatch(JSON.stringify([old.logs, old.states, old.notices]), /private words/);
});

test('dictation never waits behind a paste or continues a partial write on another picture', async t => {
  const f = await heldPaste(t);
  const send = () => f.viewer.sendLiteralText('x'.repeat(4097), () => true);
  assert.equal(await send(), false);
  await f.resume();
  assert.ok(f.actions().every(m => m.type === 'clipboard'));
  assert.equal(await f.viewer.sendLiteralText('\ud800', () => true), false);
  assert.equal(await f.viewer.sendLiteralText('x', () => false), false);
  f.control('notice', { code: 'screen_locked' });
  assert.equal(await send(), false);
  f.control('notice', { code: 'screen_unlocked' });
  assert.equal(await send(), false);
  f.video(2);
  f.presented();
  const gate = Promise.withResolvers();
  f.inputHold = gate.promise;
  const pending = send();
  f.viewer.selectDisplay(1);
  f.control('displays.changed', { activeDisplayIndex: 1, displays });
  f.video(2, 1);
  f.presented();
  gate.resolve();
  assert.equal(await pending, false);
  assert.equal(f.actions().filter(m => m.type === 'input').length, 1);
  f.control('mode.changed', { mode: 'view' });
  assert.equal(await send(), false);
});

test('releasing the keyboard preserves a paste and keeps Enter behind all five parts', async t => {
  const f = await heldPaste(t);
  f.viewer.release();
  f.viewer.input(enterKey);
  await f.resume();
  assert.deepEqual(f.actions().map(m => m.part ?? m.event.code), [0, 1, 2, 3, 4, 'Enter']);
});

test('release drops waiting key and mouse downs without dropping the paste or a press', async t => {
  const f = await heldPaste(t);
  f.viewer.input(keyEvent('KeyA', 'down'));
  f.viewer.input(buttonEvent('down'));
  f.viewer.input(enterKey);
  f.viewer.release();
  await f.resume();
  assert.deepEqual(f.actions().filter(m => m.event).map(m => m.event), [enterKey]);
  assert.equal(f.actions().filter(m => m.type === 'clipboard').length, 5);
});

for (const end of ['view', 'local display change', 'remote display change', 'close']) {
  test('a paste stops at the first part on ' + end, async t => {
    const f = await heldPaste(t);
    f.viewer.input(enterKey);
    if (end === 'view') f.viewer.setMode('view');
    else if (end === 'close') f.viewer.close('paused');
    else {
      if (end === 'local display change') f.viewer.selectDisplay(1);
      f.control('displays.changed', { activeDisplayIndex: 1, displays });
      f.video(2, 1);
      f.presented();
      assert.equal(f.state.phase, 'live');
    }
    await f.resume();
    assert.deepEqual(f.actions().map(m => m.part), [0]);
  });
}

test('a display change preserves an incoming copy and the shared text', async t => {
  const f = await clipboardLane(t);
  f.receive(1, 0, 2, 'first');
  f.viewer.selectDisplay(1);
  f.control('displays.changed', { activeDisplayIndex: 1, displays });
  f.receive(1, 1, 2, 'second');
  await setImmediate();
  assert.deepEqual(f.writes, ['firstsecond']);
  f.control('displays.changed', { activeDisplayIndex: 0, displays });
  f.video(2);
  f.presented();
  f.paste('firstsecond');
  await setImmediate();
  assert.equal(f.actions()[0].event?.code, 'KeyV');
});

test('held Shift and mouse buttons go up immediately while new pairs stay behind the read', async t => {
  const f = await clipboardLane(t);
  const read = Promise.withResolvers();
  f.viewer.input(keyEvent('ShiftLeft', 'down'));
  f.viewer.input(buttonEvent('down'));
  f.viewer.paste('darwin', () => read.promise);
  f.viewer.input(keyEvent('ShiftLeft', 'up'));
  f.viewer.input(buttonEvent('up'));
  const pairs = [keyEvent('KeyA', 'down'), buttonEvent('down'), keyEvent('KeyA', 'up'), buttonEvent('up')];
  for (const event of pairs) f.viewer.input(event);
  assert.deepEqual(f.actions().map(m => m.event.action), ['down', 'down', 'up', 'up']);
  read.resolve({ text: 'paste', shareable: true });
  await setImmediate();
  assert.equal(f.actions()[4].type, 'clipboard');
  assert.deepEqual(f.actions().slice(5).map(m => m.event), pairs);
});

test('a ten-second pasteboard timeout frees Enter and a new paste, ignoring the late text', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await clipboardLane(t);
  const read = Promise.withResolvers();
  f.viewer.paste('darwin', () => read.promise);
  f.viewer.input(enterKey);
  t.mock.timers.tick(9999);
  await setImmediate();
  assert.deepEqual(f.notices, []);
  assert.equal(f.actions().length, 0);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.deepEqual(f.notices, ['readFailed']);
  assert.deepEqual(f.actions().map(m => m.event), [enterKey]);
  f.paste('fresh');
  await setImmediate();
  read.resolve({ text: 'late', shareable: true });
  await setImmediate();
  assert.deepEqual(f.actions().map(m => m.text ?? m.event.code), ['Enter', 'fresh']);
});

test('a million-unit paste coalesces 300 moves before the click and Enter', async t => {
  const f = await heldPaste(t, 1000000);
  for (let i = 1; i <= 300; i++) f.viewer.input({ kind: 'mouseMove', x: i / 300, y: 0 });
  const click = buttonEvent('click');
  f.viewer.input(click);
  f.viewer.input(enterKey);
  await f.resume();
  const actions = f.actions();
  assert.equal(actions.length, 103);
  assert.deepEqual(actions.slice(0, 100).map(m => m.part), Array.from({ length: 100 }, (_, i) => i));
  assert.deepEqual(actions.slice(100).map(m => m.event), [{ kind: 'mouseMove', x: 1, y: 0 }, click, enterKey]);
  assert.equal(f.state.phase, 'live');
});

test('queued relative moves and wheels preserve totals, limits and click boundaries', async t => {
  const f = await heldPaste(t);
  for (let i = 0; i < 300; i++) f.viewer.input({ kind: 'mouseMoveRel', dx: 91, dy: -3 });
  f.viewer.input(buttonEvent('click'));
  f.viewer.input({ kind: 'mouseMoveRel', dx: 5, dy: 1 });
  for (let i = 1; i <= 300; i++) f.viewer.input({ kind: 'wheel', deltaX: 1, deltaY: -42, x: i / 300, y: 0 });
  f.viewer.input(enterKey);
  f.viewer.input({ kind: 'wheel', deltaX: 8, deltaY: 9 });
  await f.resume();
  const events = f.actions().slice(5).map(m => m.event);
  assert.equal(events.length, 9);
  assert.deepEqual(events.map(e => e.kind), ['mouseMoveRel', 'mouseMoveRel', 'mouseMoveRel', 'mouseButton',
    'mouseMoveRel', 'wheel', 'wheel', 'key', 'wheel']);
  const sum = (batch, key) => batch.reduce((total, event) => {
    assert.ok(Math.abs(event[key]) <= 10000);
    return total + event[key];
  }, 0);
  assert.equal(sum(events.slice(0, 3), 'dx'), 27300);
  assert.equal(sum(events.slice(0, 3), 'dy'), -900);
  assert.equal(sum(events.slice(5, 7), 'deltaX'), 300);
  assert.equal(sum(events.slice(5, 7), 'deltaY'), -12600);
  assert.equal(events[6].x, 1);
  assert.equal(events[8].deltaY, 9);
  assert.equal(f.state.phase, 'live');
});

test('waiting input drains one write at a time and preserves the next paste position', async t => {
  const f = await heldPaste(t);
  const gate = Promise.withResolvers();
  f.inputHold = gate.promise;
  f.viewer.input(keyEvent('KeyA', 'press'));
  f.viewer.input(keyEvent('KeyB', 'press'));
  f.paste('next');
  await f.resume();
  assert.equal(f.actions().length, 6);
  f.viewer.input(enterKey);
  gate.resolve();
  await setImmediate();
  assert.deepEqual(f.actions().slice(5).map(m => m.event?.code ?? m.text), ['KeyA', 'KeyB', 'next', 'Enter']);
});

test('a Windows screenshot joins the paste queue only when the whole chord fits', async t => {
  const screenshot = shortcutEvents(shortcutKey({ id: 'screenshot' }, 'windows'));
  for (const slots of [2, screenshot.length]) {
    const f = await heldPaste(t);
    for (let i = 0; i < 128 - slots; i++) f.viewer.input(enterKey);
    f.viewer.shortcut(screenshot);
    await f.resume();
    const keys = f.actions().filter(m => m.event).map(m => m.event);
    assert.deepEqual(keys.slice(128 - slots), slots === 2 ? [] : screenshot);
  }
});

test('a queued shortcut checks live access when its paste finishes', async t => {
  const f = await heldPaste(t);
  f.viewer.shortcut(shortcutEvents(shortcutKey({ id: 'copy' }, 'mac')));
  f.binding.allowed = () => false;
  await f.resume();
  assert.deepEqual(f.actions().filter(m => m.event), []);
});

for (const interrupt of ['lock', 'release', 'surface loss']) {
  test('a queued shortcut releases its held keys on ' + interrupt + ' during a legacy input reply', async t => {
    const f = fixture(t, 'direct', '1.1.0');
    await f.start();
    f.frame(1);
    f.presented();
    const read = Promise.withResolvers();
    const reply = Promise.withResolvers();
    const keys = () => f.sent('input').map(p => [p.event.action, p.event.code]);
    const downs = interrupt === 'lock' ? ['ControlLeft'] : ['MetaLeft', 'ShiftLeft'];
    f.answers.input = () => keys().length === downs.length ? reply.promise : { ok: true };
    f.viewer.paste('win32', () => read.promise);
    f.viewer.shortcut(shortcutEvents(shortcutKey({ id: interrupt === 'lock' ? 'copy' : 'screenshot' }, 'windows')));
    read.resolve(undefined);
    await setImmediate();
    assert.deepEqual(keys(), downs.map(code => ['down', code]));
    if (interrupt === 'lock') {
      f.emit('notice', { code: 'screen_locked' });
      f.emit('notice', { code: 'screen_unlocked' });
    } else if (interrupt === 'release') f.viewer.release();
    else f.viewer.surfaceLost();
    const released = [...downs.map(code => ['down', code]), ...downs.toReversed().map(code => ['up', code])];
    assert.deepEqual(keys(), released);
    reply.resolve({ ok: true });
    await setImmediate();
    assert.deepEqual(keys(), released);
    assert.equal(f.viewer.keys.size, 0);
  });
}

test('a quick lock while a binary shortcut is writing releases the chord and stops its remaining keys', async t => {
  const f = await heldPaste(t);
  const reply = Promise.withResolvers();
  f.inputHold = reply.promise;
  f.viewer.shortcut(shortcutEvents(shortcutKey({ id: 'copy' }, 'mac')));
  await f.resume();
  assert.equal(f.actions().at(-1).event.code, 'MetaLeft');
  f.control('notice', { code: 'screen_locked' });
  f.control('notice', { code: 'screen_unlocked' });
  reply.resolve();
  await setImmediate();
  assert.deepEqual(f.messages.filter(m => m.type.startsWith('input')).map(m => m.type), ['input', 'input.releaseAll']);
  assert.equal(f.viewer.binary.keys.size, 0);
});

test('a full paste queue retains accepted input and suppresses both halves of rejected holds', async t => {
  const f = await heldPaste(t);
  for (let i = 0; i < 128; i++) f.viewer.input(enterKey);
  f.viewer.input(keyEvent('KeyB', 'down'));
  f.viewer.input(buttonEvent('down'));
  f.viewer.input(keyEvent('KeyB', 'up'));
  await f.resume();
  f.viewer.input(buttonEvent('up'));
  const events = f.actions().slice(5).map(m => m.event);
  assert.equal(events.length, 128);
  assert.ok(events.every(e => e.code === 'Enter'));
  assert.equal(f.state.phase, 'live');
});

test('a waiting down reserves room for its up when the queue fills', async t => {
  const f = await heldPaste(t);
  f.viewer.input(keyEvent('KeyA', 'down'));
  for (let i = 0; i < 130; i++) f.viewer.input(enterKey);
  f.viewer.input(keyEvent('KeyA', 'up'));
  await f.resume();
  const events = f.actions().slice(5).map(m => m.event);
  assert.equal(events.length, 128);
  assert.deepEqual([events[0].action, events.at(-1).action], ['down', 'up']);
});

test('a repeated key during a paste cannot remain down after the physical release', async t => {
  const f = await clipboardLane(t);
  const read = Promise.withResolvers();
  f.viewer.input(keyEvent('KeyA', 'down'));
  f.viewer.paste('darwin', () => read.promise);
  f.viewer.input(keyEvent('KeyA', 'down'));
  f.viewer.input(keyEvent('KeyA', 'up'));
  assert.equal(f.actions().at(-1).event.action, 'up');
  read.resolve({ text: 'paste', shareable: true });
  await setImmediate();
  assert.equal(f.actions().filter(m => m.event).at(-1).event.action, 'up');
});

test('closing cancels both active and queued pasteboard reads without later notices', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await clipboardLane(t);
  const active = [];
  const held = Promise.withResolvers();
  const read = valid => { active.push(valid); return held.promise; };
  f.viewer.paste('darwin', read);
  f.viewer.paste('darwin', read);
  assert.ok(active.length === 2 && active.every(valid => valid()));
  f.viewer.close('paused');
  assert.ok(active.every(valid => !valid()));
  t.mock.timers.tick(10000);
  held.resolve({ text: 'late', shareable: true });
  await setImmediate();
  assert.deepEqual(f.notices, []);
  assert.equal(f.actions().length, 0);
});

test('locking the computer stops the rest of a paste even after a quick unlock', async t => {
  const f = await heldPaste(t);
  f.viewer.input(enterKey);
  f.control('notice', { code: 'screen_locked' });
  f.control('notice', { code: 'screen_unlocked' });
  await f.resume();
  assert.deepEqual(f.actions().map(m => m.part), [0]);
});

test('a locked computer gets pasted text as input despite other notices until unlock', async t => {
  const f = await clipboardLane(t);
  f.paste('shared');
  await setImmediate();
  assert.equal(f.actions()[0].type, 'clipboard');
  f.control('notice', { code: 'screen_locked' });
  f.control('notice', { code: 'encoder_fallback' });
  f.video(2);
  f.presented();
  f.paste('shared');
  await setImmediate();
  f.paste('new');
  await setImmediate();
  assert.deepEqual(f.actions().slice(1).map(m => m.event), [
    { kind: 'text', text: 'shared' }, { kind: 'text', text: 'new' },
  ]);
  f.viewer.input(enterKey);
  assert.deepEqual(f.actions().at(-1).event, enterKey);
  f.control('notice', { code: 'screen_unlocked' });
  f.paste('new');
  await setImmediate();
  assert.equal(f.actions().at(-1).type, 'clipboard');
  f.paste('new');
  await setImmediate();
  assert.equal(f.actions().at(-1).event.code, 'KeyV');
});

test('a login paste stays keyboard-only if the computer unlocks during the read', async t => {
  const f = await clipboardLane(t);
  const read = Promise.withResolvers();
  let reads = 0;
  const tap = () => f.viewer.paste('darwin', () => { reads++; return read.promise; });
  f.control('notice', { code: 'screen_locked' });
  tap();
  f.video(2);
  tap();
  assert.equal(reads, 0);
  f.presented();
  tap();
  assert.equal(reads, 1);
  f.receive(12, 0, 1, 'locked');
  f.control('notice', { code: 'screen_unlocked' });
  read.resolve({ text: 'late', shareable: true });
  await setImmediate();
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.actions().map(m => m.event), [{ kind: 'text', text: 'late' }]);
  f.paste('late');
  await setImmediate();
  assert.equal(f.actions()[1].type, 'clipboard');
});

test('locking again stops the remaining login paste pieces even after a fresh draw', async t => {
  const f = await clipboardLane(t);
  f.control('notice', { code: 'screen_locked' });
  f.video(2);
  f.presented();
  const gate = Promise.withResolvers();
  f.inputHold = gate.promise;
  const first = 'a'.repeat(4096);
  f.paste(first + 'last');
  await setImmediate();
  assert.equal(f.actions().length, 1);
  f.control('notice', { code: 'screen_locked' });
  f.video(3);
  f.presented();
  gate.resolve();
  await setImmediate();
  assert.deepEqual(f.actions().map(m => m.event), [{ kind: 'text', text: first }]);
});

test('a screen lock forgets partial and confirmed copies without stopping a phone write', async t => {
  const f = await clipboardLane(t);
  const writing = Promise.withResolvers();
  const finished = [];
  f.write = async text => { await writing.promise; finished.push(text); };
  f.receive(1, 0, 1, 'whole');
  f.receive(2, 0, 2, 'old');
  f.control('notice', { code: 'screen_locked' });
  writing.resolve();
  await setImmediate();
  assert.deepEqual(finished, ['whole']);
  f.control('notice', { code: 'screen_unlocked' });
  f.video(2);
  f.presented();
  f.receive(2, 1, 2, 'tail');
  await setImmediate();
  assert.deepEqual(f.writes, ['whole']);
  f.paste('whole');
  await setImmediate();
  assert.equal(f.actions().at(-1).type, 'clipboard');
  f.control('notice', { code: 'screen_locked' });
  f.control('notice', { code: 'screen_unlocked' });
  f.video(3);
  f.presented();
  f.paste('whole');
  await setImmediate();
  assert.equal(f.actions().at(-1).type, 'clipboard');
});

test('release sends a held mouse up during a paste on plugins without releaseAll', async t => {
  const f = fixture(t, 'direct', '1.1.0');
  await f.start();
  f.frame(1);
  f.presented();
  const read = Promise.withResolvers();
  f.viewer.input(buttonEvent('down'));
  f.viewer.paste('darwin', () => read.promise);
  f.viewer.release();
  assert.deepEqual(f.sent('input').map(p => p.event.action), ['down', 'up']);
  f.viewer.input(buttonEvent('up'));
  f.viewer.input(enterKey);
  read.resolve({ text: 'paste', shareable: true });
  await setImmediate();
  assert.deepEqual(f.sent('input').map(p => p.event.kind), ['mouseButton', 'mouseButton', 'text', 'key']);
  assert.equal(f.sent('releaseAll').length, 0);
});

const privacyReady = { mode: 'view', activeDisplayIndex: 0, displays, capabilities: ['privacy.screen', 1] };
const privacyMessages = f => f.messages.filter(m => m.type === 'session.setPrivacy');

test('privacy requires a binary ready and strict control fields', async t => {
  const legacy = fixture(t);
  legacy.answers.open = () => ({ ...opened, ...privacyReady });
  await legacy.start();
  legacy.viewer.togglePrivacy();
  assert.equal(legacy.state.privacy.visible, false);
  assert.deepEqual(legacy.sent('setPrivacy'), []);
  const f = await binary(t);
  for (const capabilities of [undefined, 'privacy.screen', [true], ['other']]) {
    f.control('session.ready', { ...privacyReady, capabilities });
    f.control('privacy.changed', { state: 'on', removable: true });
    f.viewer.togglePrivacy();
    assert.equal(f.state.privacy.visible, false);
  }
  assert.deepEqual(privacyMessages(f), []);
  f.control('session.ready', privacyReady);
  for (const removable of [undefined, 'true', 1, null, false]) {
    f.control('privacy.changed', { state: 'on', removable });
    f.viewer.togglePrivacy();
    assert.ok(f.state.privacy.selected && !f.state.privacy.enabled);
  }
  assert.deepEqual(privacyMessages(f), []);
  for (const state of ['future', true, null, undefined, 'off']) {
    f.control('privacy.changed', { state });
    assert.ok(!f.state.privacy.selected && !f.state.privacy.warns && f.state.privacy.enabled);
  }
  f.control(false, { state: 'on', removable: true });
  assert.equal(f.state.privacy.selected, false);
});

test('privacy in view mode times out after five seconds and accepts a late reply', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await binary(t);
  f.control('session.ready', privacyReady);
  f.video(1);
  f.presented();
  f.viewer.togglePrivacy();
  f.viewer.togglePrivacy();
  f.control('privacy.changed', { state: 'failed' });
  t.mock.timers.tick(1000);
  f.viewer.togglePrivacy();
  t.mock.timers.tick(4999);
  assert.ok(f.state.privacy.selected && !f.state.privacy.enabled && f.state.privacy.warns);
  t.mock.timers.tick(1);
  assert.ok(!f.state.privacy.selected && f.state.privacy.enabled && f.state.privacy.warns);
  f.control('privacy.changed', { state: 'on', removable: true });
  assert.ok(f.state.privacy.selected && !f.state.privacy.warns);
  f.viewer.togglePrivacy();
  assert.deepEqual(privacyMessages(f), [true, true, false].map(on => ({ type: 'session.setPrivacy', on })));
  f.control('session.closed', { reason: 'host_disconnected' });
  assert.equal(f.state.privacy.visible, false);
});

test('privacy survives a route change without replaying a request', async t => {
  const first = await binary(t);
  first.control('session.ready', privacyReady);
  first.control('privacy.changed', { state: 'on', removable: true });
  first.viewer.togglePrivacy();
  first.viewer.disconnected('cut');
  assert.ok(first.state.privacy.selected && !first.state.privacy.enabled);
  const next = await binary(t, first.choices, true, undefined, 'direct');
  assert.ok(next.state.privacy.selected && !next.state.privacy.enabled);
  next.viewer.togglePrivacy();
  next.control('session.ready', privacyReady);
  assert.ok(next.state.privacy.selected && next.state.privacy.enabled);
  assert.deepEqual(privacyMessages(next), []);
  next.viewer.close('paused');
  next.choices.openedByUser();
  const fresh = await binary(t, next.choices);
  fresh.control('session.ready', privacyReady);
  assert.equal(fresh.state.privacy.selected, false);
});

test('legacy privacy notices never show or displace another notice', async t => {
  const f = await binary(t);
  f.ready();
  for (const prior of ['', 'uipi_blocked']) {
    if (prior) f.control('notice', { code: prior });
    for (const code of ['privacy_uncovered', 'privacy_covered']) {
      f.control('notice', { code, message: 'warning' });
      assert.equal(f.state.notice, prior);
    }
  }
});

test('a slow clipboard write from a closed or switched viewer never overwrites the new viewer copy', async t => {
  for (const outcome of ['resolve', 'reject']) {
    const board = { text: '', events: [] };
    const slowA = Promise.withResolvers();
    t.after(() => slowA.resolve());
    const a = await clipboardLane(t);
    a.write = async text => {
      board.events.push('start:A');
      await slowA.promise;
      if (outcome === 'reject') {
        board.events.push('err:A');
        throw new Error('unavailable');
      }
      board.text = text;
      board.events.push('end:A');
    };
    a.receive(1, 0, 1, 'from A');
    await setImmediate();
    assert.deepEqual(board.events, ['start:A']);
    a.viewer.close('paused');

    // Switch to another computer (fresh DesktopChoices) while A's pasteboard write is still in flight.
    const b = await clipboardLane(t);
    b.write = async text => {
      board.events.push('start:B');
      board.text = text;
      board.events.push('end:B');
    };
    b.receive(1, 0, 1, 'from B');
    await setImmediate();
    assert.deepEqual(b.writes, []);

    slowA.resolve();
    await setImmediate();
    await setImmediate();
    assert.equal(board.text, 'from B');
    assert.deepEqual(board.events, [
      'start:A',
      outcome === 'reject' ? 'err:A' : 'end:A',
      'start:B',
      'end:B',
    ]);
    assert.deepEqual(a.notices, []);
    b.paste('from B');
    await setImmediate();
    assert.equal(b.actions()[0].event?.code, 'KeyV');
    b.viewer.close('paused');
  }

  // Closing the old viewer after the new viewer already queued a write must not cancel the new write,
  // and closing the new viewer before its queued write starts skips writing stale text.
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  let latest = '';
  const oldV = await clipboardLane(t);
  oldV.write = async text => { await gate.promise; latest = text; };
  oldV.receive(1, 0, 1, 'old');
  await setImmediate();

  const newV = await clipboardLane(t, oldV.choices);
  newV.write = async text => { latest = text; };
  newV.receive(2, 0, 1, 'new');
  oldV.viewer.close('paused');
  gate.resolve();
  await setImmediate();
  await setImmediate();
  assert.equal(latest, 'new');
  newV.viewer.close('paused');

  const gate2 = Promise.withResolvers();
  t.after(() => gate2.resolve());
  const first = await clipboardLane(t);
  first.write = async () => { await gate2.promise; };
  first.receive(1, 0, 1, 'hold');
  await setImmediate();
  const dropped = await clipboardLane(t);
  dropped.receive(2, 0, 1, 'stale');
  dropped.viewer.close('paused');
  gate2.resolve();
  await setImmediate();
  await setImmediate();
  assert.deepEqual(dropped.writes, []);
  first.viewer.close('paused');
});


test('a hung clipboard write times out after five seconds and late arrivals never trigger extra writes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const slowA = Promise.withResolvers();
  let aStarted = 0;
  const a = await clipboardLane(t);
  a.write = async () => {
    aStarted++;
    await slowA.promise;
  };
  a.receive(1, 0, 1, 'hung from A');
  await setImmediate();
  assert.equal(aStarted, 1);
  assert.deepEqual(a.notices, []);

  const bWrites = [];
  const b = await clipboardLane(t);
  b.write = async text => { bWrites.push(text); };
  b.receive(1, 0, 1, 'fresh from B');
  await setImmediate();

  t.mock.timers.tick(4999);
  await setImmediate();
  assert.deepEqual(bWrites, []);
  assert.deepEqual(a.notices, []);

  t.mock.timers.tick(1);
  await setImmediate();
  await setImmediate();
  assert.deepEqual(a.notices, ['writeFailed']);
  assert.deepEqual(bWrites, ['fresh from B']);

  b.paste('fresh from B');
  await setImmediate();
  assert.equal(b.actions()[0].event?.code, 'KeyV');

  // Late resolution of the timed-out write is ignored and never writes again.
  t.mock.timers.tick(1000);
  slowA.resolve();
  await setImmediate();
  await setImmediate();
  assert.deepEqual(bWrites, ['fresh from B']);
  assert.deepEqual(a.notices, ['writeFailed']);
  assert.deepEqual(b.notices, []);

  // A truly never-returning write also times out without blocking a later viewer.
  const stuck = await clipboardLane(t);
  stuck.write = () => new Promise(() => {});
  stuck.receive(1, 0, 1, 'never returns');
  await setImmediate();

  const afterStuck = [];
  const next = await clipboardLane(t);
  next.write = async text => { afterStuck.push(text); };
  next.receive(1, 0, 1, 'after stuck');
  await setImmediate();

  t.mock.timers.tick(5000);
  await setImmediate();
  await setImmediate();
  assert.deepEqual(stuck.notices, ['writeFailed']);
  assert.deepEqual(afterStuck, ['after stuck']);

  t.mock.timers.tick(10000);
  await setImmediate();
  assert.deepEqual(next.notices, []);
  assert.deepEqual(afterStuck, ['after stuck']);

  a.viewer.close('paused');
  b.viewer.close('paused');
  stuck.viewer.close('paused');
  next.viewer.close('paused');
});

test('closing, view-only, lock, or paste drops queued writes and late settlements never overwrite user clipboard', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  // Reproduction 1: A times out -> B writes secret-B -> B closes & user copies locally -> A settles late.
  const board = [];
  const slowA = Promise.withResolvers();
  const a = await clipboardLane(t);
  a.write = async () => { await slowA.promise; };
  a.receive(1, 0, 1, 'stale-A');
  await setImmediate();

  const b = await clipboardLane(t);
  b.write = async text => { board.push('B:' + text); };
  b.receive(1, 0, 1, 'secret-B');
  await setImmediate();

  t.mock.timers.tick(5000);
  await setImmediate();
  await setImmediate();
  assert.deepEqual(board, ['B:secret-B']);

  b.viewer.close('paused');
  board.push('USER_LOCAL_COPY');

  t.mock.timers.tick(1000);
  slowA.resolve();
  await setImmediate();
  await setImmediate();
  assert.deepEqual(board, ['B:secret-B', 'USER_LOCAL_COPY']);
  assert.deepEqual(b.notices, []);
  a.viewer.close('paused');

  // Queued writes dropped by close, view-only, screen lock, or local paste never execute.
  for (const invalidate of [
    v => v.viewer.close('paused'),
    v => v.viewer.setMode('view'),
    v => v.control('notice', { code: 'screen_locked' }),
    v => v.paste('user local paste'),
  ]) {
    const hold = Promise.withResolvers();
    const blocker = await clipboardLane(t);
    blocker.write = async () => { await hold.promise; };
    blocker.receive(1, 0, 1, 'block');
    await setImmediate();

    const targetWrites = [];
    const target = await clipboardLane(t);
    target.write = async text => { targetWrites.push(text); };
    target.receive(1, 0, 1, 'should drop');
    await setImmediate();

    invalidate(target);
    await setImmediate();
    hold.resolve();
    await setImmediate();
    await setImmediate();
    assert.deepEqual(targetWrites, []);
    blocker.viewer.close('paused');
    target.viewer.close('paused');
  }
});

test('late arrival during a superseded queued write never replays closed viewer text on a later failure', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  // Reproduction 2: w1 times out -> w2 writes old-W2 while queuing a superseded write & w1 resolves late ->
  // w2 closes & user copies locally -> w3 write fails -> closed w2 text must never be written back.
  const board = [];
  const slowW1 = Promise.withResolvers();
  const holdW2 = Promise.withResolvers();

  const w1 = await clipboardLane(t);
  w1.write = async () => { await slowW1.promise; };
  w1.receive(1, 0, 1, 'stale-1');
  await setImmediate();

  const w2 = await clipboardLane(t);
  w2.write = async text => {
    if (text === 'old-W2') await holdW2.promise;
    board.push('W2:' + text);
  };
  w2.receive(1, 0, 1, 'old-W2');
  await setImmediate();

  t.mock.timers.tick(5000);
  await setImmediate();

  w2.receive(2, 0, 1, 'superseded-W2');
  w2.receive(3, 0, 2, 'part0');
  slowW1.resolve();
  await setImmediate();

  holdW2.resolve();
  await setImmediate();
  await setImmediate();
  assert.deepEqual(board, ['W2:old-W2']);

  w2.viewer.close('paused');
  w1.viewer.close('paused');
  board.push('USER_LOCAL_COPY_2');

  const w3 = await clipboardLane(t);
  w3.write = () => { throw new Error('sync pasteboard error'); };
  w3.receive(1, 0, 1, 'from-W3');
  await setImmediate();
  await setImmediate();

  assert.deepEqual(w3.notices, ['writeFailed']);
  assert.deepEqual(w2.notices, []);
  assert.deepEqual(board, ['W2:old-W2', 'USER_LOCAL_COPY_2']);
  w3.viewer.close('paused');
});

test('queued absolute moves keep only the last position before a drag press and release', async t => {
  const f = await heldPaste(t);
  f.viewer.input({ kind: 'mouseMove', x: 0.2, y: 0.2 });
  f.viewer.input({ kind: 'mouseMove', x: 0.4, y: 0.3 });
  const down = { kind: 'mouseButton', button: 'left', action: 'down', x: 0.4, y: 0.3 };
  f.viewer.input(down);
  f.viewer.input({ kind: 'mouseMove', x: 0.6, y: 0.5 });
  f.viewer.input({ kind: 'mouseMove', x: 0.8, y: 0.7 });
  const up = { kind: 'mouseButton', button: 'left', action: 'up', x: 0.8, y: 0.7 };
  f.viewer.input(up);
  await f.resume();
  const events = f.actions().slice(5).map(m => m.event);
  assert.deepEqual(events, [
    { kind: 'mouseMove', x: 0.4, y: 0.3 },
    down,
    { kind: 'mouseMove', x: 0.8, y: 0.7 },
    up,
  ]);
  assert.equal(f.state.phase, 'live');
});

test('cursor state forwards all six known shapes and falls back to arrow on unknown or missing shape', async t => {
  const f = await binary(t);
  f.ready();
  f.video(1);
  f.presented();
  const cases = [
    ['arrow', 'arrow'],
    ['ibeam', 'ibeam'],
    ['pointingHand', 'pointingHand'],
    ['crosshair', 'crosshair'],
    ['resizeHorizontal', 'resizeHorizontal'],
    ['resizeVertical', 'resizeVertical'],
    ['grabbing', 'arrow'],
    [undefined, 'arrow'],
    [42, 'arrow'],
  ];
  for (const [wire, expected] of cases) {
    const msg = { x: 0.4, y: 0.6, visible: true };
    if (wire !== undefined) msg.shape = wire;
    f.control('cursor.state', msg);
    assert.deepEqual(f.cursors.at(-1), [0.4, 0.6, true, expected]);
  }
  f.viewer.close('paused');
});

test('legacy cursor events forward normalized cursor shape', async t => {
  const f = fixture(t);
  await f.start();
  f.frame(1);
  f.presented();
  f.emit('cursor', { x: 0.3, y: 0.7, visible: true, shape: 'pointingHand' });
  f.emit('cursor', { x: 0.3, y: 0.7, visible: true, shape: 'customUnknown' });
  assert.deepEqual(f.cursors, [
    [0.3, 0.7, true, 'pointingHand'],
    [0.3, 0.7, true, 'arrow'],
  ]);
});

for (const before of [true, false]) {
  test('a local surface swap preserves a binary paste and clicks, paste finishes first=' + before, async t => {
    const f = await heldPaste(t);
    if (before) await f.resume();
    else f.viewer.shortcut(shortcutEvents(shortcutKey({ id: 'copy' }, 'mac')));
    f.viewer.surfaceLost();
    assert.equal(f.state.hasPicture, false);
    const click = buttonEvent('click');
    f.viewer.input(click);
    f.viewer.shortcut(shortcutEvents(shortcutKey({ id: 'undo' }, 'mac')));
    f.video(2);
    f.presented();
    if (!before) await f.resume();
    await setImmediate();
    assert.deepEqual(f.actions().map(m => m.part ?? m.event), [0, 1, 2, 3, 4, click]);
    assert.ok(!f.messages.some(m => m.type === 'input.releaseAll'));
  });

  test('a local surface swap preserves legacy paste chunks and clicks, paste finishes first=' + before, async t => {
    const f = fixture(t, 'direct', '1.1.0');
    await f.start();
    f.frame(1);
    f.presented();
    const gate = Promise.withResolvers();
    const release = async () => { gate.resolve({ ok: true }); await setImmediate(); };
    f.answers.input = () => gate.promise;
    f.viewer.paste('darwin', async () => ({ text: 'x'.repeat(8193), shareable: true }));
    await setImmediate();
    assert.equal(f.sent('input').length, 1);
    if (before) await release();
    f.viewer.surfaceLost();
    f.viewer.input(buttonEvent('click'));
    if (!before) await release();
    f.frame(2);
    f.presented();
    await setImmediate();
    assert.deepEqual(f.sent('input').map(p => p.event.text?.length ?? p.event.action), [4096, 4096, 1, 'click']);
  });
}

test('surface loss releases only the active chord and keeps ordinary input behind it', async t => {
  const f = await heldPaste(t);
  const reply = Promise.withResolvers();
  f.inputHold = reply.promise;
  f.viewer.shortcut(shortcutEvents(shortcutKey({ id: 'copy' }, 'mac')));
  f.viewer.input(buttonEvent('down'));
  f.viewer.input(buttonEvent('up'));
  await f.resume();
  f.viewer.surfaceLost();
  reply.resolve();
  await setImmediate();
  assert.deepEqual(f.actions().filter(m => m.event).map(({ event }) => [event.code ?? event.button, event.action]),
    [['MetaLeft', 'down'], ['MetaLeft', 'up'], ['left', 'down'], ['left', 'up']]);
  assert.equal(f.viewer.binary.keys.size, 0);
});
