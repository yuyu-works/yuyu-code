import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { BackSteps } from '../main/ets/state/BackSteps.ts';
import { DesktopMouseAxis } from '../main/ets/state/DesktopMouseAxis.ts';
import * as gestures from '../main/ets/state/RemoteDesktopGestures.ts';
import * as layout from '../main/ets/state/RemoteDesktopLayout.ts';
import * as pointer from '../main/ets/state/RemoteDesktopPointer.ts';
import * as toolbar from '../main/ets/state/RemoteDesktopToolbarInput.ts';
import { DesktopChoices, DesktopReconnect, DesktopViewState, RemoteDesktopViewer } from '../main/ets/state/RemoteDesktopViewer.ts';

const parts = { ...kit, ...gestures, ...layout, ...pointer, ...toolbar, desktopHaptic() {}, supportsVoiceInput: () => true };
const { RemoteDesktopCanvas } = load('components/RemoteDesktopCanvas.ets', {
  ...parts, DesktopMouseAxis, DesktopMouseCursor: class { update() { return true; } restore() {} },
  watchDesktopCoast: () => () => {},
});

// Feed the system device list and hot-plug callbacks into the stage. Mouse
// events go to its mounted ArkUI canvas, including the mouseEpoch watcher.
function desktop(t, { devices = [], kept = {}, unavailable, noList, noWatch, listWait } = {}) {
  const f = { kept, sent: [], starts: 0, releases: 0, scans: 0, lookups: [], listeners: new Set(), devices: new Map(devices) };
  const inputDevice = {
    on(type, listener) {
      if (noWatch) throw new Error('denied');
      if (type === 'change') f.listeners.add(listener);
    },
    off(type, listener) { if (type === 'change') f.listeners.delete(listener); },
    async getDeviceList() {
      f.scans++;
      if (noList) throw new Error('denied');
      const ids = [...f.devices.keys()];
      await listWait;
      return ids;
    },
    async getDeviceInfo(id) {
      f.lookups.push(id);
      const device = f.devices.get(id);
      if (!device || device.denied) throw new Error('unavailable');
      await device.wait;
      return device;
    },
  };
  f.change = (deviceId, device) => {
    if (device) f.devices.set(deviceId, device);
    else f.devices.delete(deviceId);
    for (const listener of f.listeners) listener({ type: device ? 'add' : 'remove', deviceId });
  };
  const prefs = load('state/AppearancePrefs.ets', { preferences: { getPreferencesSync: () => ({
    getSync: (key, fallback) => kept[key] ?? fallback,
    putSync: (key, value) => { kept[key] = value; },
    async flush() {},
  }) } });
  prefs.initializeAppearancePrefs({});
  const { DesktopStage } = load('pages/RemoteDesktopPage.ets', {
    ...parts, ...prefs, ...load('yuyu/RemoteDesktopStrings.ets'), desktopChange: () => 1,
    ...load('state/DesktopCursorPictures.ets', { ...kit }),
    ...load('state/DesktopMouseDevices.ets', { canIUse: () => !unavailable, inputDevice }),
    backSteps: new BackSteps(), DesktopChoices, DesktopViewState, RemoteDesktopCanvas,
    emptyRelaySnapshot: () => ({ relayOn: false }), emptySecuritySnapshot: () => ({ locked: false }),
    resolveProtectedPalette: () => ({}), TransitionEffect: { translate: () => ({ animation() {} }) },
    RemoteDesktopVideoController: class { close() {} },
    RemoteDesktopViewer: class {
      constructor(output) { f.output = this.output = output; }
      start() { f.starts++; }
      allowsNodes() { return false; }
      close(issue) { this.output.update({ ...new DesktopViewState(), phase: 'stopped', issue }); }
      release() { f.releases++; }
      blurClipboard() {}
      input(event) { f.sent.push(event); }
    },
    showAppToast() {}, $stickyRevision: 0, RemoteDesktopKeyRow: props => { f.keys = props; },
    RemoteDesktopControls: props => { f.controls = props; },
    RemoteDesktopPanel: props => { f.panel = props; },
  });
  const store = { hostOnline: () => false, onHostConnectionChange: () => () => {}, hostById: () => ({ platform: 'darwin' }), hostPlugins: () => [],
    desktopConnection: () => ({ observe: () => () => {} }) };
  const stage = f.stage = open(DesktopStage, { store, hostId: 'mac', language: 'en', palette: {}, phone: true,
    getUIContext: () => ({ animateTo: (_, change) => change(), vp2px: value => value }) });
  f.live = more => f.output.update({ ...new DesktopViewState(), phase: 'live', control: true, hasPicture: true, ...more });
  f.canvas = () => mountedComponent(stage, RemoteDesktopCanvas);
  f.stack = () => all(stage, 'Stack').find(s => s.onMouse);
  f.resize = (width, height, w, h) => {
    Object.assign(stage, { areaWidth: width, areaHeight: height, windowWidth: width, windowHeight: height });
    stage.video.onVideoSizeChanged(w, h);
    f.stack().onAreaChange[0]({}, { width, height });
  };
  f.mouse = (deviceId, action, x = 195, y = 420, button = 'Right') =>
    f.stack().onMouse[0]({ deviceId, action: `MouseAction.${action}`, button: 'MouseButton.' + button, x, y });
  f.wheel = (x = 195, y = 420) => f.stack().onAxisEvent[0]({ action: 'AxisAction.BEGIN', x, y, deviceId: 1,
    getHorizontalAxisValue: () => 0, getVerticalAxisValue: () => 15, getPinchAxisScaleValue: () => 0 });
  f.click = (x = 195, y = 420) => {
    for (const action of ['Press', 'Release']) {
      f.stack().onMouse[0]({ deviceId: 1, action: 'MouseAction.' + action, button: 'MouseButton.Left', x, y });
    }
  };
  f.buttons = () => f.sent.filter(event => event.kind === 'mouseButton').map(e => `${e.button} ${e.action}`);
  f.live();
  f.resize(390, 840, 1600, 900);
  t.after(() => stage.aboutToDisappear());
  return f;
}

const mouse = { sources: ['mouse'] };
const pad = { sources: ['keyboard', 'touchpad'] };

for (const sideways of [true, false]) {
  test('visible mouse edges follow the toolbar in ' + (sideways ? 'landscape' : 'portrait'), t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
    const f = desktop(t);
    const [width, height, x, y] = sideways ? [800, 450, 770, 220] : [450, 800, 220, 770];
    f.resize(width, height, width, height);
    const free = f.canvas().free;
    const attempt = (open, px = x, py = y) => {
      f.sent.length = 0;
      f.mouse(1, 'Move', px, py);
      f.click(px, py);
      f.wheel(px, py);
      if (!open) return assert.deepEqual(f.sent, []);
      assert.equal(f.sent[0]?.kind, 'mouseMove');
      assert.deepEqual(f.buttons(), ['left down', 'left up']);
      assert.equal(f.sent.at(-1).kind, 'wheel');
      for (const event of f.sent) {
        assert.ok(Math.abs(event.x - px / width) < 1e-6);
        assert.ok(Math.abs(event.y - py / height) < 1e-6);
      }
    };
    attempt(false);
    f.canvas().onToggleChrome();
    assert.deepEqual(f.canvas().free, free);
    attempt(true);
    f.canvas().onToggleChrome();
    attempt(false);
    f.controls.onKeyboard();
    attempt(sideways);
    attempt(false, 220, height - 12);
    f.keys.onClose();
    f.canvas().onToggleChrome();
    const g = f.canvas().gestures;
    g.pinch({ x: width / 2, y: height / 2 }, 2);
    f.mouse(1, 'Move', sideways ? width - 5 : 220, sideways ? 220 : height - 5);
    for (let frame = 0; frame < 60; frame++) t.mock.timers.tick(16);
    const box = g.zoomed();
    assert.equal(sideways ? box.x + box.width : box.y + box.height, sideways ? width : height);
    assert.deepEqual(f.canvas().free, free);
  });
}

test('tablet pan stops at the floating toolbar in the middle and the safe bottom on either side', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  for (const x of [512, 192, 832]) {
    const f = desktop(t);
    Object.assign(f.stage, { side: 12, bottom: 16 });
    f.resize(1024, 768, 1024, 768);
    const { bar, free } = f.stage.plan;
    const g = f.canvas().gestures;
    g.pinch({ x: 512, y: 344 }, 2);
    const before = g.viewport.panY;
    f.mouse(1, 'Move', x, bar.y - 4);
    t.mock.timers.tick(16);
    assert.equal(g.viewport.panY > before, x === 512, 'above the bar at x=' + x);
    const edge = x === 512 ? bar.y : 768 - 16;
    f.mouse(1, 'Move', x, edge - 4);
    for (let i = 0; i < 60; i++) t.mock.timers.tick(16);
    assert.equal(g.zoomed().y + g.zoomed().height, edge);
    f.click(x, edge - 4);
    f.click(x, edge + 1);
    assert.deepEqual(f.buttons(), ['left down', 'left up']);
    assert.deepEqual(f.canvas().free, free);
  }
});

for (const end of [16, 1008]) {
  test('a horizontal tablet drag from the bottom above the toolbar stays on its row to x=' + end, t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
    const f = desktop(t);
    Object.assign(f.stage, { side: 12, bottom: 16 });
    f.resize(1024, 768, 1024, 768);
    const g = f.canvas().gestures;
    g.pinch({ x: 512, y: 344 }, 2);
    f.mouse(1, 'Move', 512, 684);
    for (let i = 0; i < 60; i++) t.mock.timers.tick(16);
    assert.equal(g.zoomed().y + g.zoomed().height, 688);
    f.mouse(1, 'Move', 512, 520);
    f.mouse(1, 'Press', 512, 520, 'Left');
    const { panX, panY, cursorY } = g.viewport;
    assert.ok(Math.abs(cursorY - 0.877907) < 1e-6);
    for (let i = 1; i <= 16; i++) {
      if (i <= 8) f.mouse(1, 'Move', 512 + (end - 512) * i / 8, 520);
      t.mock.timers.tick(16);
      assert.equal(g.viewport.panY, panY, 'frame ' + i);
      assert.equal(g.viewport.cursorY, cursorY);
    }
    assert.ok((g.viewport.panX - panX) * (end - 512) > 0);
    f.mouse(1, 'Release', end, 520, 'Left');
    assert.deepEqual(f.sent.filter(e => e.kind === 'mouseButton').map(e => [e.action, e.y]),
      [['down', cursorY], ['up', cursorY]]);
  });
}

test('hiding the toolbar at full pan exposes the last columns instead of leaving a dead strip', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const f = desktop(t);
  f.resize(800, 450, 1600, 900);
  const g = f.canvas().gestures;
  g.pinch({ x: 400, y: 225 }, 2);
  f.mouse(1, 'Move', 731, 220);
  for (let frame = 0; frame < 60; frame++) t.mock.timers.tick(16);
  assert.equal(g.zoomed().x + g.zoomed().width, 736);
  f.canvas().onToggleChrome();
  f.click(770, 220);
  assert.deepEqual(f.buttons(), ['left down', 'left up']);
  assert.equal(g.zoomed().x + g.zoomed().width, 800);
});

function threeFingers(f) {
  const fingers = [1, 2, 3].map(id => ({ id, x: 200 + id * 40, y: 200 }));
  for (const type of ['Down', 'Up']) {
    f.stack().onTouch[0]({ type: 'TouchType.' + type, touches: type === 'Up' ? [] : fingers,
      changedTouches: fingers, stopPropagation() {} });
  }
  return f.canvas().gestures;
}

for (const from of ['mouse', 'direct touch', 'pointer', 'view only']) {
  test('a three-finger tap at full pan leaves no strip where the toolbar was, from ' + from, t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
    for (const sideways of [true, false]) {
      const f = desktop(t);
      f.stage.trackpad = from === 'pointer';
      if (from === 'view only') f.live({ control: false });
      f.resize(...(sideways ? [800, 450, 1600, 900] : [450, 800, 900, 1600]));
      const g = f.canvas().gestures;
      const end = () => Math.round(1000 * (sideways ? g.zoomed().x + g.zoomed().width :
        g.zoomed().y + g.zoomed().height)) / 1000;
      const before = sideways ? 736 : f.stage.plan.bar.y;
      g.pinch({ x: 200, y: 200 }, 2);
      if (from === 'mouse') {
        f.mouse(1, 'Move', ...(sideways ? [731, 220] : [220, before - 5]));
        for (let frame = 0; frame < 120; frame++) t.mock.timers.tick(16);
      } else g.pinch({ x: 200, y: 200 }, 1, -2000, -2000);
      assert.equal(end(), before);
      threeFingers(f);
      assert.equal(f.stage.chrome, false);
      f.stack();
      assert.equal(end(), 800);
      g.pinch({ x: 200, y: 200 }, 1, -50, -50);
      assert.equal(end(), 800, 'panning on keeps the edge');
      const kept = g.zoomed();
      threeFingers(f);
      assert.equal(f.stage.chrome, true);
      f.stack();
      if (from !== 'pointer') assert.deepEqual(g.zoomed(), kept, 'the toolbar comes back over the picture');
    }
  });
}

test('the toolbar never comes back over the pointer, and leaves a picture that is not at an edge alone', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const f = desktop(t);
  f.stage.trackpad = true;
  f.resize(800, 450, 1600, 900);
  const g = f.canvas().gestures;
  g.pinch({ x: 400, y: 225 }, 2);
  const middle = g.zoomed();
  threeFingers(f);
  f.stack();
  assert.deepEqual(g.zoomed(), middle);
  f.stage.cursorX = 1;
  f.stage.cursorY = 0.5;
  f.stack();
  assert.equal(g.cursor().x, 800);
  threeFingers(f);
  f.stack();
  assert.ok(g.cursor().x <= 736, 'the pointer is at ' + g.cursor().x);
});

test('the keyboard returns the side strip but keeps its key row, safe insets and black bars out of mouse input', t => {
  const f = desktop(t);
  Object.assign(f.stage, { side: 10, bottom: 12 });
  f.resize(800, 450, 1600, 900);
  f.controls.onKeyboard();
  f.stage.areaHeight = 306;
  f.click(770, 220);
  assert.deepEqual(f.buttons(), ['left down', 'left up']);
  f.sent.length = 0;
  f.click(770, 251);
  f.click(795, 220);
  f.wheel(3, 220);
  f.keys.onClose();
  f.canvas().onToggleChrome();
  f.click(220, 445);
  f.resize(800, 450, 800, 800);
  f.click(770, 220);
  assert.deepEqual(f.sent, []);
});

// Keep the mounted stage and canvas, but let a real viewer publish readiness
// and send input. The test controls presentation.
async function connected(t, binary = false, capabilities, resume = false) {
  const f = desktop(t);
  const viewerId = 'mouse';
  f.now = 1000;
  const viewer = new RemoteDesktopViewer({
    ...f.output, nowMs: () => f.now, log() {}, depth: () => 0, video() {},
    resetDisplay(draw) { f.present = draw; },
  }, '1.1.1');
  f.stage.viewer = viewer;
  f.emit = (type, data) => viewer.event({ type: 'remoteDesktop.' + type, viewerId, ...data });
  f.notice = code => f.emit('notice', { code });
  f.frame = (seq, displayIndex = 0) => f.emit('frame', { seq, displayIndex, kind: 'jpeg', data: Uint8Array.of(seq),
    timestampUs: seq * 1000, width: 1600, height: 900, cursorIncluded: false, hardwareEncoded: false });
  const binding = {
    allowed: () => true, dispose() {}, options: { host: { id: 'mac' } },
    link: { hostId: 'mac', route: 'direct', features: [], async request(method, params) {
      if (method === 'remoteDesktop.status') {
        if (f.readStatus) return f.readStatus();
        return { supported: true, installed: true, enabled: true, permissionsReady: true };
      }
      if (method === 'remoteDesktop.open') {
        return { viewerId, mode: 'control', activeDisplayIndex: 0, displays: [{ index: 0 }], capabilities };
      }
      if (method === 'remoteDesktop.selectDisplay') return { activeDisplayIndex: params.displayIndex };
      if (method === 'remoteDesktop.input') f.sent.push(params.event);
      return { ok: true };
    } },
  };
  if (resume) {
    const opened = Promise.withResolvers();
    f.stage.reconnect = new DesktopReconnect(() => true, () => {
      f.stage.streamed = false;
      opened.resolve(connectStreams(t, f, viewer, binding, true));
    }, active => { f.stage.reconnecting = active; }, () => f.now);
    f.stage.reconnect.resume();
    t.mock.timers.tick(0);
    await opened.promise;
  } else if (binary) await connectStreams(t, f, viewer, binding);
  else await viewer.start(binding, new DesktopChoices(), false);
  return f;
}

async function connectStreams(t, f, viewer, binding, resume = false) {
  const decoder = new kit.RemoteDesktopControlDecoder();
  const phone = new kit.StreamMux({ role: 'initiator', transport: { async send(frame) { host.receive(frame); } } });
  const host = new kit.StreamMux({
    role: 'responder', transport: { async send(frame) { phone.receive(frame); } },
    onIncoming({ open, accept }) {
      const stream = accept();
      if (open.target.channel === 'rd/control') {
        f.messages = [];
        stream.onData(bytes => {
          for (const m of decoder.push(bytes).messages) {
            f.messages.push(m);
            if (m.type === 'input') f.sent.push(m.event);
          }
          stream.consume(bytes.length);
        });
        f.control = (type, data) => stream.write(kit.encodeRemoteDesktopControlMessage({
          type, viewerId: open.meta.viewerId, ...data,
        }));
      } else {
        assert.equal(open.target.channel, 'rd/video');
        f.frame = (seq, displayIndex = 0) => stream.write(kit.encodeRemoteDesktopVideoFrame({
          seq, displayIndex, kind: 'jpeg', timestampUs: seq * 1000, width: 1600, height: 900,
          cursorIncluded: false, hardwareEncoded: false, payload: Uint8Array.of(seq),
        }));
      }
    },
  });
  t.after(() => { phone.close(); host.close(); });
  const dial = t.mock.method(kit.ClientDataLane, 'dial', async (options, request) => {
    options.onStage('direct');
    await request.attach(phone);
    return phone;
  });
  binding.link.features = [kit.DATA_LANE_FEATURE];
  await viewer.start(binding, f.stage.choices, resume);
  dial.mock.restore();
  f.ready = mode => f.control('session.ready', { mode, activeDisplayIndex: 0, displays: [{ index: 0 }] });
  if (!resume) await f.ready('control');
}

function tap(f, x, y, stack) {
  const finger = { id: 2, x, y };
  for (const type of ['Down', 'Up']) {
    (stack ?? f.stack()).onTouch[0]({ type: 'TouchType.' + type, touches: type === 'Up' ? [] : [finger],
      changedTouches: [finger], stopPropagation() {} });
  }
}

for (const action of ['click', 'wheel']) {
  for (const report of [false, true]) {
    test(`keyboard avoidance preserves both the pending touch and the ${action} target (cursor report=${report})`, async t => {
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
      const f = await connected(t);
      f.frame(1);
      f.present();
      f.stage.trackpad = false;
      f.resize(800, 450, 1600, 900);
      f.controls.onKeyboard();
      f.stage.areaHeight = 306;
      const y = report ? 100 : 240;
      assert.equal(f.canvas().lift, 0);
      tap(f, 160, y);
      t.mock.timers.tick(40);
      if (report) {
        f.emit('cursor', { x: 0.2, y: 300 / 450, visible: true });
        assert.equal(f.canvas().lift, 98);
      }
      t.mock.timers.tick(10);
      f[action](480, 100);
      t.mock.timers.tick(500);
      const events = f.sent.filter(e => e.kind === 'mouseButton' || e.kind === 'wheel');
      assert.deepEqual(events.map(e => e.action ?? e.kind),
        action === 'click' ? ['click', 'down', 'up'] : ['click', 'wheel']);
      for (const [i, event] of events.entries()) {
        assert.ok(Math.abs(event.x - (i ? 480 : 160) / 800) < 1e-6);
        const expectedY = i ? 100 + (report ? 98 : 0) : y;
        assert.ok(Math.abs(event.y * 450 - expectedY) < 1e-6, `${event.kind} ${event.y * 450} vs ${expectedY}`);
      }
    });
  }
}

for (const pad of [false, true]) {
  for (const gesture of ['drag', 'legacy double', 'counted double']) {
    test(`opening the keyboard keeps a mouse ${gesture} in ${pad ? 'pointer' : 'direct'} mode`, t => {
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
      for (const order of ['after', 'before', 'none']) {
        const f = desktop(t);
        f.stage.trackpad = pad;
        f.live({ countsClicks: gesture === 'counted double' });
        const blur = f.stack().onBlur[0];
        const before = f.releases;
        if (gesture !== 'drag') f.click(150, 420);
        f.mouse(1, 'Press', 150, 420, 'Left');
        if (gesture === 'drag') f.mouse(1, 'Move', 175, 420);
        t.mock.timers.tick(100);
        f.controls.onKeyboard();
        if (order === 'before') blur();
        f.stack();
        if (order === 'after') blur();
        t.mock.timers.tick(40);
        assert.equal(f.buttons().at(-1), 'left down', order);
        const x = gesture === 'drag' ? 245 : 150;
        f.mouse(1, 'Move', x, 420);
        f.mouse(1, 'Release', x, 420, 'Left');
        const buttons = f.sent.filter(e => e.kind === 'mouseButton');
        const pair = ['left down', 'left up'];
        assert.deepEqual(f.buttons(), gesture === 'drag' ? pair : gesture === 'legacy double' ?
          [...pair, ...pair, 'left doubleClick'] : [...pair, ...pair], order);
        assert.ok(Math.abs(buttons.at(-1).x - x / 390) < 1e-6);
        if (gesture === 'counted double') assert.deepEqual(buttons.map(e => e.clicks), [1, 1, 2, 2]);
        else assert.ok(buttons.every(e => !('clicks' in e)));
        assert.equal(f.releases, before);
      }
    });
  }

  test('opening the keyboard sends the completed tap before Shift up in ' + (pad ? 'pointer' : 'direct') + ' mode', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
    const f = await connected(t);
    f.frame(1);
    f.present();
    f.stage.trackpad = pad;
    const shift = down => f.stack().onKeyEvent[0]({
      keyCode: 2047, type: down ? 'KeyType.Down' : 'KeyType.Up',
      getModifierKeyState: ([name]) => down && name === 'Shift',
    });
    shift(true);
    tap(f, 160, 420);
    t.mock.timers.tick(100);
    f.controls.onKeyboard();
    f.stack().onBlur[0]();
    shift(false);
    t.mock.timers.tick(500);
    assert.deepEqual(f.sent.filter(e => e.kind !== 'mouseMove').map(e => [e.code ?? e.button, e.action]),
      [['ShiftLeft', 'down'], ['left', 'click'], ['ShiftLeft', 'up']]);
    f.keys.onClose();
    shift(false);
    f.click();
    f.wheel();
    assert.deepEqual(f.buttons(), ['left click', 'left down', 'left up']);
    assert.equal(f.sent.at(-1).kind, 'wheel');
    assert.equal(f.sent.filter(e => e.kind === 'key').length, 2);
    assert.deepEqual(f.sent[0].modifiers, ['shift']);
    assert.ok(f.sent.slice(1).every(e => !e.modifiers?.includes('shift')));
  });
}

for (const source of ['direct', 'pointer', 'button']) {
  for (const counts of [false, true]) {
    test(`display loss clears local ${source} ${counts ? 'click counts' : 'pending taps'} before the canvas redraw`, async t => {
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
      const wait = source === 'button' ? 250 : 320;
      const first = source === 'button' ? [['down', 1], ['up', 1]] : [['click', 1]];
      for (const index of [0, 1]) {
        for (const redrawFirst of [false, true]) {
          const f = await connected(t, false, counts ? ['input.clicks'] : []);
          const tick = ms => { f.now += ms; t.mock.timers.tick(ms); };
          const context = `screen=${index}, redrawFirst=${redrawFirst}`;
          f.frame(5000);
          f.present();
          f.stage.trackpad = source !== 'direct';
          // Calling f.stack() again would force the prop update we need to race.
          const stack = f.stack();
          const press = f.controls.onPress;
          const click = () => {
            if (source !== 'button') return tap(f, 195, 420, stack);
            press('left', true);
            press('left', false);
          };
          const buttons = () => f.sent.filter(e => e.kind === 'mouseButton').map(e => [e.action, e.clicks]);
          click();
          tick(wait - 6);
          assert.deepEqual(buttons(), counts ? first : [], context);
          f.sent.length = 0;
          f.emit('displays', { activeDisplayIndex: 0, displays: [] });
          assert.equal(f.stage.info.hasPicture, false);
          f.emit('displays', { activeDisplayIndex: index, displays: [{ index }] });
          tick(1);
          f.frame(5000 + wait - 5, index);
          if (redrawFirst) f.canvas();
          f.present();
          assert.equal(f.stage.info.hasPicture, true);
          if (redrawFirst) f.canvas();
          if (!counts) {
            tick(6);
            assert.deepEqual(f.sent, [], context);
            f.canvas();
          }
          // Counted taps land before the old double-click window closes.
          click();
          tick(500);
          assert.deepEqual(buttons(), counts ? first : [['click', undefined]], context);
          f.wheel();
          assert.equal(f.sent.filter(e => e.kind === 'wheel').length, 1, context);
        }
      }
    });
  }
}

for (const binary of [false, true]) {
  test('empty display list blocks the canvas until a fresh draw without a notice on ' +
    (binary ? 'paired streams' : 'legacy events'), async t => {
    const f = await connected(t, binary);
    const display = { index: 0, id: 10 };
    const report = displays => {
      const data = { activeDisplayIndex: 0, displays };
      return binary ? f.control('displays.changed', data) : f.emit('displays', data);
    };
    const attempt = async blocked => {
      f.click();
      f.wheel();
      await setImmediate();
      if (blocked) assert.deepEqual(f.sent, []);
      assert.equal(f.canvas().mouseReady, !blocked);
    };
    await report([display]);
    await f.frame(5000);
    f.present();
    assert.equal(f.canvas().mouseReady, true);
    const old = f.present;
    f.now += 500;
    await report([]);
    assert.equal(f.stage.info.notice, '');
    await attempt(true);
    await report([display]);
    old();
    await attempt(true);
    for (const time of [5480, 5500]) {
      await f.frame(time);
      f.present();
      await attempt(true);
    }
    const stale = f.present;
    f.now += 100;
    await f.frame(5600);
    stale();
    await attempt(true);
    f.present();
    await attempt(false);
    assert.deepEqual(f.buttons(), ['left down', 'left up']);
    assert.equal(f.sent.filter(e => e.kind === 'wheel').length, 1);
  });
}

test('a lock and unlock cannot restore a missing monitor before a new draw at the same index', async t => {
  const f = await connected(t);
  f.frame(1);
  f.present();
  const old = f.present;
  assert.equal(f.canvas().mouseReady, true);
  const attempt = () => { f.click(); f.wheel(); };
  f.notice('no_active_display');
  attempt();
  f.notice('screen_locked');
  attempt();
  f.notice('screen_unlocked');
  attempt();
  f.emit('displays', { activeDisplayIndex: 0, displays: [] });
  attempt();
  f.emit('displays', { activeDisplayIndex: 0, displays: [{ index: 0 }] });
  old();
  attempt();
  f.frame(2);
  attempt();
  assert.deepEqual(f.sent, []);
  assert.notEqual(f.present, old);
  f.present();
  attempt();
  assert.deepEqual(f.buttons(), ['left down', 'left up']);
  assert.equal(f.sent.filter(e => e.kind === 'wheel').length, 1);
});

test('a lock received before the resumed session is ready still shows Reconnecting', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const f = await connected(t, true, undefined, true);
  await f.control('notice', { code: 'screen_locked', afterSeq: 1 });
  assert.match(textOn(f.stage), /Reconnecting/);
  assert.doesNotMatch(textOn(f.stage), /is locked/);
  assert.equal(f.stage.mouseAvailable(true), false);
  await f.ready('control');
  assert.match(textOn(f.stage), /is locked/);
  assert.doesNotMatch(textOn(f.stage), /Reconnecting/);
});

async function reconnectingDesktop(t, mode, latency, empty = true, waitingFirst = false) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const f = await connected(t, true, undefined, true);
  f.stage.showsLatency = latency;
  f.button = label => controls(f.stage).find(c => c.label === label);
  f.tick = ms => { f.now += ms; t.mock.timers.tick(ms); };
  f.displays = displays => f.control('displays.changed', { activeDisplayIndex: 0, displays });
  assert.match(textOn(f.stage), /Reconnecting/);
  assert.equal(f.button('Wake'), undefined);
  if (waitingFirst) {
    await f.control('notice', { code: 'display_waiting' });
    assert.match(textOn(f.stage), /Reconnecting/);
    assert.doesNotMatch(textOn(f.stage), /Waiting for a picture/);
  }
  await f.ready(mode);
  if (empty) await f.displays([]);
  if (!waitingFirst) assert.match(textOn(f.stage), /Reconnecting/);
  return f;
}

for (const mode of ['control', 'view']) {
  for (const latency of [true, false]) {
    for (const first of [true, false]) {
      const order = first ? 'before' : 'after';
      test('resumed display_waiting ' + order + ' ready, ' + mode + ', latency=' + latency, async t => {
        const f = await reconnectingDesktop(t, mode, latency, false, first);
        if (!first) await f.control('notice', { code: 'display_waiting' });
        f.tick(8000);
        assert.equal(f.stage.info.lockCover, false);
        assert.deepEqual(f.stage.info.screens, [0]);
        assert.doesNotMatch(textOn(f.stage), /Reconnecting/);
        assert.match(textOn(f.stage), /Waiting for a picture from this display…/);
        f.stage.language = 'zh-CN';
        assert.match(textOn(f.stage), /正在等待这块显示器的画面…/);
        assert.equal(f.button('重试'), undefined);
        await f.control('notice', { code: 'capture_failed' });
        assert.doesNotMatch(textOn(f.stage), /正在重新连接|正在等待这块显示器/);
        assert.match(textOn(f.stage), /那台电脑暂时抓不到画面/);
        assert.ok(f.button('重试'));
        await f.frame(9000);
        assert.ok(f.button('重试'));
        f.present();
        assert.equal(f.stage.info.hasPicture, true);
        assert.doesNotMatch(textOn(f.stage), /正在重新连接|正在等待这块显示器|暂时抓不到画面/);
        assert.equal(f.button('重试'), undefined);
      });
    }
  }
}

for (const [mode, lock] of [['control', 'none'], ['control', 'legacy'], ['control', 'numbered'], ['view', 'legacy']]) {
  test('picture recovery: reconnected before the first draw, asleep, ' + mode + ' ' + lock, async t => {
    const f = await reconnectingDesktop(t, mode, lock === 'numbered');
    if (lock === 'numbered') await f.control('notice', { code: 'screen_locked', afterSeq: 1 });
    await f.control('notice', { code: 'display_asleep' });
    if (lock === 'legacy') await f.control('notice', { code: 'screen_locked' });
    f.tick(21000);
    assert.equal(f.stage.reconnect.isActive, true);
    assert.equal(f.stage.info.hasPicture, false);
    assert.doesNotMatch(textOn(f.stage), /Reconnecting/);
    assert.match(textOn(f.stage), /display is asleep/);
    assert.equal(f.stage.mouseAvailable(), false);
    assert.equal(f.stage.mouseAvailable(true), mode === 'control');
    if (mode === 'control') {
      const wake = f.button('Wake').press;
      f.stage.inactive = true;
      wake();
      await setImmediate();
      assert.deepEqual(f.sent, []);
      f.stage.inactive = false;
      wake();
      f.tick(4999);
      wake();
      await setImmediate();
      const key = { kind: 'key', action: 'press', code: 'ShiftLeft' };
      assert.deepEqual(f.sent, [key]);
      f.tick(1);
      f.button('Wake').press();
      await setImmediate();
      assert.deepEqual(f.sent, [key, key]);
    } else {
      assert.equal(f.button('Wake'), undefined);
      f.stage.wakeDisplay();
      await setImmediate();
      assert.deepEqual(f.sent, []);
    }
    await f.displays([{ index: 0 }]);
    await f.frame(30000);
    f.present();
    assert.equal(f.stage.info.hasPicture, true);
    assert.equal(f.stage.reconnect.isActive, false);
    assert.doesNotMatch(textOn(f.stage), /Reconnecting|display is asleep/);
    assert.equal(f.button('Wake'), undefined);
  });
}

for (const [code, message, empty = true] of [
  ['no_active_display', /Connect one or open the lid/],
  ['capture_failed', /can’t capture its screen/],
  ['capture_failed', /can’t capture its screen/, false],
  ['screen_locked', /is locked/],
]) {
  test('picture recovery: a reconnected host reports ' + code + (empty ? ' after an empty list' : ' directly'), async t => {
    const f = await reconnectingDesktop(t, 'control', code !== 'capture_failed', empty);
    await f.control('notice', { code, afterSeq: 1 });
    assert.doesNotMatch(textOn(f.stage), /Reconnecting/);
    assert.match(textOn(f.stage), message);
    if (code === 'screen_locked') {
      assert.equal(f.button('Retry'), undefined);
      await f.control('notice', { code: 'screen_unlocked' });
      assert.match(textOn(f.stage), /Waiting for a picture/);
    }
    assert.equal(f.button('Wake'), undefined);
    let retries = 0;
    f.stage.onRetry = () => { retries++; };
    f.button('Retry').press();
    assert.equal(retries, 1);
    await f.displays([{ index: 0 }]);
    await f.frame(2);
    f.present();
    assert.equal(f.stage.info.hasPicture, true);
    assert.doesNotMatch(textOn(f.stage), /Reconnecting|Waiting for a picture/);
    assert.doesNotMatch(textOn(f.stage), message);
    assert.equal(f.button('Retry'), undefined);
  });
}

test('Wake on an empty screen list reaches the computer until it confirms there is no display', async t => {
  const f = await connected(t, true);
  await f.frame(1);
  f.present();
  const button = label => controls(f.stage).find(c => c.label === label);
  f.emit('status', { status: { supported: true, installed: true, enabled: true, permissionsReady: true, displays: [] } });
  assert.equal(button('Wake'), undefined);
  await f.control('notice', { code: 'display_asleep' });
  await f.control('notice', { code: 'screen_locked' });
  assert.ok(button('Wake'));
  button('Wake').press();
  await setImmediate();
  assert.deepEqual(f.sent, [{ kind: 'key', action: 'press', code: 'ShiftLeft' }]);
  await f.control('notice', { code: 'no_active_display' });
  for (const code of ['screen_locked', 'screen_unlocked']) {
    await f.control('notice', { code, afterSeq: 1 });
    assert.match(textOn(f.stage), /Connect one or open the lid/);
    assert.ok(button('Retry'));
    assert.equal(button('Wake'), undefined);
  }
});

async function pendingPermission(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const f = await connected(t, true);
  f.tick = ms => { f.now += ms; t.mock.timers.tick(ms); };
  f.list = (activeDisplayIndex, displays) => f.control('displays.changed', { activeDisplayIndex, displays });
  f.status = Promise.withResolvers();
  f.readStatus = () => f.status.promise;
  f.retry = () => controls(f.stage).find(c => c.label === 'Retry');
  await f.frame(1);
  f.present();
  return f;
}

const permissionMessage = /That computer hasn’t allowed Screen Recording or Accessibility\. In its System Settings, allow Yuyu Code under Screen & System Audio Recording and Accessibility \(macOS 27: Device Control and Data Access; 27\.3 and later: System & App Protection Override\), then retry\./;

for (const transition of ['empty list', 'switch', 'lock and unlock']) {
  test('pending denial survives ' + transition + ' without a fresh draw', async t => {
    const f = await pendingPermission(t);
    const screens = [{ index: 0 }, { index: 1 }];
    await f.list(0, screens);
    await f.control('notice', { code: 'permission_lost' });
    f.stage.viewer.dismissPermission();
    f.tick(3000);
    await f.frame(3001);
    const stale = f.present;
    if (transition === 'empty list') await f.list(0, []);
    if (transition === 'switch') {
      f.stage.viewer.selectDisplay(1);
      await f.list(1, screens);
    }
    if (transition === 'lock and unlock') {
      await f.control('notice', { code: 'screen_locked', afterSeq: 3001 });
      await f.control('notice', { code: 'screen_unlocked' });
    }
    stale();
    f.tick(1200);
    f.status.resolve({ permissionsReady: false, permissions: { screenRecording: false, accessibility: true } });
    await setImmediate();
    assert.equal(f.stage.info.issue, 'permission');
    assert.match(textOn(f.stage), permissionMessage);
    const count = f.messages.length;
    f.stage.viewer.input({ kind: 'key', action: 'press', code: 'Enter' });
    f.tick(20000);
    assert.equal(f.messages.length, count);
    let retried = false;
    f.stage.onRetry = () => { retried = true; };
    f.retry().press();
    assert.equal(retried, true);
  });
}

test('pending denial leaves Retry when the status lookup fails and the display disappears', async t => {
  const f = await pendingPermission(t);
  await f.control('notice', { code: 'permission_lost' });
  f.stage.viewer.dismissPermission();
  f.status.reject(new Error('offline'));
  await setImmediate();
  await f.list(0, []);
  f.tick(20000);
  assert.match(textOn(f.stage), permissionMessage);
  assert.ok(f.retry());
});

test('pending denial cannot close a newly drawn display', async t => {
  const f = await pendingPermission(t);
  const screens = [{ index: 0 }, { index: 1 }];
  await f.list(0, screens);
  await f.control('notice', { code: 'permission_lost' });
  f.stage.viewer.selectDisplay(1);
  await f.list(1, screens);
  await f.frame(2, 1);
  f.present();
  f.status.resolve({ permissions: { screenRecording: false } });
  await setImmediate();
  f.tick(16000);
  assert.equal(f.stage.info.hasPicture, true);
  assert.equal(f.stage.info.screen, 1);
  assert.equal(f.retry(), undefined);
});

for (const offline of [false, true]) {
  test('pending denial blocks taps, mouse, wheel and keys until a draw, offline=' + offline, async t => {
    const f = await pendingPermission(t);
    f.stage.trackpad = false;
    const key = () => f.stack().onKeyEvent[0]({
      keyCode: 2047, type: 'KeyType.Down', getModifierKeyState: ([name]) => name === 'Shift',
    });
    tap(f, 160, 420);
    await f.control('notice', { code: 'permission_lost' });
    if (offline) f.status.reject(new Error('offline'));
    await setImmediate();
    f.sent.length = 0;
    f.tick(3500);
    assert.equal(f.stage.info.hasPicture, true);
    assert.match(textOn(f.stage), permissionMessage);
    f.stage.viewer.dismissPermission();
    tap(f, 160, 420);
    f.click();
    f.wheel();
    key();
    f.tick(500);
    await f.frame(4001);
    f.click();
    await setImmediate();
    assert.deepEqual(f.sent, []);
    f.present();
    f.tick(600);
    await setImmediate();
    assert.deepEqual(f.sent, []);
    f.click();
    await setImmediate();
    assert.deepEqual(f.buttons(), ['left down', 'left up']);
    if (!offline) f.status.resolve({ permissions: { screenRecording: true, accessibility: false } });
  });
}

test('rd/control permission: a frozen display gets the permission card and Retry without a status push', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const f = await connected(t, true);
  await f.frame(1);
  f.present();
  await f.control('notice', { code: 'permission_lost' });
  let retried = false;
  f.stage.onRetry = () => { retried = true; };
  const retry = () => controls(f.stage).find(c => c.label === 'Retry');
  assert.equal(retry(), undefined);
  f.now += 15000;
  t.mock.timers.tick(15000);
  assert.match(textOn(f.stage), permissionMessage);
  retry().press();
  assert.equal(retried, true);
});

test('an explicit recording denial replaces the live banner with the permission retry card', async t => {
  const f = await connected(t, true);
  await f.frame(1);
  f.present();
  await f.control('notice', { code: 'permission_lost' });
  assert.ok(!controls(f.stage).some(c => c.label === 'Retry'));
  f.emit('status', { status: {
    supported: true, installed: true, enabled: true, permissionsReady: false,
    permissions: { screenRecording: false, accessibility: true }, displays: [{ index: 0 }],
  } });
  assert.match(textOn(f.stage), permissionMessage);
  assert.ok(controls(f.stage).some(c => c.label === 'Retry'));
});

test('a queued edge tick cannot wake the display between a sleep notice and the next page draw', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const f = await connected(t);
  f.frame(1);
  f.present();
  f.canvas().gestures.pinch({ x: 195, y: 420 }, 2);
  f.mouse(1, 'Move', 385, 420);
  t.mock.timers.tick(16);
  assert.ok(f.sent.length >= 2);
  const queued = f.stack().onMouse[0];
  f.sent.length = 0;
  f.notice('display_asleep');
  t.mock.timers.tick(16);
  for (const action of ['ENTER_WINDOW', 'Hover', 'Press', 'Release']) {
    queued({ deviceId: 1, action: 'MouseAction.' + action, button: 'MouseButton.Left', x: 385, y: 420 });
  }
  assert.deepEqual(f.sent, []);
  queued({ deviceId: 1, action: 'MouseAction.Move', x: 380, y: 420 });
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].kind, 'mouseMove');
  assert.equal(f.canvas().mouseOver, false);
});

for (const index of [1, 0]) {
  test('a real move wakes a confirmed display before its first draw after ' + (index ? 'switch' : 'reattach'), async t => {
    const f = await connected(t);
    const displays = [{ index: 0 }, { index: 1 }];
    f.frame(1);
    f.present();
    if (index) {
      f.emit('displays', { activeDisplayIndex: 0, displays });
      f.stage.viewer.selectDisplay(index);
    } else f.notice('no_active_display');
    f.mouse(1, 'Move');
    f.click();
    f.wheel();
    await setImmediate();
    f.emit('displays', { activeDisplayIndex: index, displays });
    f.mouse(1, 'Move');
    assert.equal(f.stage.info.screen, index);
    assert.equal(f.stage.info.phase, 'opening');
    f.notice('display_asleep');
    f.mouse(1, 'Hover');
    f.mouse(1, 'ENTER_WINDOW');
    f.mouse(1, 'Move', 100, 20);
    f.click();
    f.wheel();
    f.emit('modeChanged', { mode: 'view' });
    f.mouse(1, 'Move');
    f.emit('modeChanged', { mode: 'control' });
    assert.deepEqual(f.sent, []);
    f.mouse(1, 'Move');
    assert.deepEqual(f.sent, [{ kind: 'mouseMove', x: 0.5, y: 0.5 }]);
    assert.equal(f.stage.info.phase, 'opening');
    f.frame(2, index);
    f.mouse(1, 'Move');
    f.click();
    f.wheel();
    assert.equal(f.sent.length, 1);
    f.present();
    f.click();
    f.wheel();
    assert.deepEqual(f.buttons(), ['left down', 'left up']);
    assert.equal(f.sent.filter(e => e.kind === 'wheel').length, 1);
  });
}

for (const initial of [true, false]) {
  test('only real mouse movement wakes ' + (initial ? 'an initially sleeping display' : 'a sleeping live display'), async t => {
    const f = await connected(t);
    if (initial) f.resize(390, 840, 0, 0);
    else { f.frame(1); f.present(); }
    f.notice('display_asleep');
    assert.equal(f.canvas().mouseReady, false);
    f.mouse(1, 'ENTER_WINDOW');
    f.mouse(1, 'Hover');
    f.mouse(1, 'Move', 100, 20);
    f.click();
    f.wheel();
    f.emit('modeChanged', { mode: 'view' });
    f.mouse(1, 'Move');
    f.emit('modeChanged', { mode: 'control' });
    assert.deepEqual(f.sent, []);
    f.mouse(1, 'Move');
    assert.deepEqual(f.sent, [{ kind: 'mouseMove', x: 0.5, y: 0.5 }]);
    assert.equal(f.canvas().mouseOver, false);
    f.frame(2);
    f.mouse(1, 'Move', 220, 420);
    f.click();
    f.wheel();
    assert.equal(f.sent.length, 1);
    f.resize(390, 840, 1600, 900);
    f.present();
    f.click();
    f.wheel();
    assert.deepEqual(f.buttons(), ['left down', 'left up']);
    assert.equal(f.sent.filter(e => e.kind === 'wheel').length, 1);
  });
}

test('the initial scan hides only the floating mouse keys and preserves the phone layout in both orientations', async t => {
  const f = desktop(t, { devices: [[1, { sources: ['keyboard', 'touchscreen'] }], [2, { denied: true }],
    [3, { ...mouse, isVirtual: true }], [4, pad]] });
  const before = f.canvas().free;
  const portraitBar = f.controls.plan.bar;
  assert.equal(f.controls.buttons, true);
  await setImmediate();
  assert.deepEqual(f.canvas().free, before);
  assert.deepEqual(f.controls.plan.bar, portraitBar);
  assert.equal(f.controls.buttons, false);
  f.resize(844, 390, 1200, 900);
  const room = f.canvas().free;
  const bar = f.controls.plan.bar;
  assert.equal(f.canvas().buttons, false);
  f.change(4);
  assert.deepEqual(f.canvas().free, room);
  assert.deepEqual(f.controls.plan.bar, bar);
  assert.equal(f.controls.buttons, true);
  assert.deepEqual(f.kept, {});
  assert.equal(f.starts, 1);
});

test('a narrow tablet returns the mouse row to the picture on connect or when its buttons are hidden', async t => {
  const f = desktop(t);
  f.stage.phone = false;
  f.resize(768, 1024, 1600, 900);
  const height = f.canvas().free.height;
  f.change(4, pad);
  await setImmediate();
  assert.ok(f.canvas().free.height > height);
  assert.equal(f.canvas().free.height, f.controls.plan.bar.y);
  f.change(4);
  assert.equal(f.canvas().free.height, height);
  f.controls.onPanel();
  f.canvas();
  f.panel.onPointer(false);
  assert.equal(f.canvas().free.height, f.controls.plan.bar.y);
  f.panel.onButtons(true);
  assert.equal(f.canvas().free.height, height);
});

test('connecting and removing devices preserves the two user switches, even when changed while connected', async t => {
  const f = desktop(t);
  f.change(7, mouse);
  await setImmediate();
  assert.equal(f.canvas().buttons, false);
  f.controls.onPanel();
  assert.equal(f.canvas().mouseReady, false);
  assert.equal(f.panel.buttons, true);
  f.panel.onButtons(false);
  f.panel.onPointer(false);
  f.canvas();
  assert.equal(f.panel.buttons, false);
  f.panel.onButtons(true);
  f.panel.onClose();
  assert.equal(f.canvas().buttons, false);
  f.change(7);
  assert.equal(f.canvas().buttons, true);
  assert.equal(f.controls.buttons, true);
  assert.equal(f.canvas().trackpad, false);
  assert.deepEqual(f.kept, { desktopMouseButtons: false, desktopPointer: false, desktopTouchMouseButtons: true });
});

test('only removal of the dragging device lifts its button, even with another mouse still present', async t => {
  const f = desktop(t, { devices: [[1, mouse], [2, pad]] });
  await setImmediate();
  f.mouse(1, 'Press');
  f.mouse(2, 'Move', 10, 10); // spare pointer over the black margin
  f.change(2);
  assert.equal(f.canvas().buttons, false);
  assert.deepEqual(f.buttons(), ['right down']);
  f.change(3, pad);
  await setImmediate();
  f.mouse(3, 'Move', 10, 10);
  f.change(1);
  assert.equal(f.canvas().buttons, false);
  assert.deepEqual(f.buttons(), ['right down', 'right up']);
  f.mouse(1, 'Release');
  f.change(1);
  f.change(3);
  assert.equal(f.canvas().buttons, true);
  assert.deepEqual(f.buttons(), ['right down', 'right up']);
  assert.equal(f.starts, 1);
});

test('restoring the on-screen buttons after unplug does not release a drag taken over by a finger', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 5000 });
  const f = desktop(t, { devices: [[1, mouse]], kept: { desktopPointer: false, desktopTouchMouseButtons: true } });
  await setImmediate();
  const room = f.canvas().free.height;
  f.mouse(1, 'Press');
  const touch = (type, x) => {
    const finger = { id: 2, x, y: 420 };
    f.stack().onTouch[0]({ type: `TouchType.${type}`, touches: type === 'Up' ? [] : [finger],
      changedTouches: [finger], stopPropagation() {} });
  };
  touch('Down', 180);
  touch('Move', 210);
  t.mock.timers.tick(120);
  const held = ['right down', 'right up', 'left down'];
  assert.deepEqual(f.buttons(), held);
  const releases = f.releases;
  f.change(1);
  assert.equal(f.canvas().free.height, room);
  assert.equal(f.controls.buttons, true);
  assert.equal(f.releases, releases);
  assert.deepEqual(f.buttons(), held);
  touch('Up', 210);
  assert.deepEqual(f.buttons(), [...held, 'left up']);
});

test('late device lists and details never put a removed or reused device back', async t => {
  const list = Promise.withResolvers();
  const details = Promise.withResolvers();
  const f = desktop(t, { devices: [[1, mouse]], listWait: list.promise });
  f.change(1);
  f.change(2, { ...mouse, wait: details.promise });
  f.change(2);
  f.change(2, { sources: ['keyboard'] });
  list.resolve();
  details.resolve();
  await setImmediate();
  assert.deepEqual(f.lookups, [2, 2]);
  assert.equal(f.canvas().buttons, true);
  f.change(2, pad);
  await setImmediate();
  assert.equal(f.canvas().buttons, false);
});

test('a late virtual-device result restores the keys without losing the pending button release', async t => {
  const details = Promise.withResolvers();
  const f = desktop(t);
  f.change(8, { ...mouse, isVirtual: true, wait: details.promise });
  f.mouse(8, 'Press');
  assert.equal(f.canvas().buttons, false);
  details.resolve();
  await setImmediate();
  assert.equal(f.canvas().buttons, true);
  assert.deepEqual(f.buttons(), ['right down']);
  f.change(8);
  f.canvas();
  assert.deepEqual(f.buttons(), ['right down', 'right up']);
});

test('returning to the app scans afresh and rejects callbacks and lookups from the old visit', async t => {
  const pending = Promise.withResolvers();
  const f = desktop(t, { devices: [[1, { ...mouse, wait: pending.promise }]] });
  await setImmediate();
  const [old] = f.listeners;
  f.stage.inactive = true;
  assert.equal(f.canvas().mouseReady, false);
  assert.equal(f.listeners.size, 0);
  f.change(1);
  f.change(2, pad);
  f.stage.inactive = false;
  f.canvas();
  await setImmediate();
  assert.equal(f.listeners.size, 1);
  old({ type: 'remove', deviceId: 2 });
  assert.equal(f.canvas().buttons, false);
  f.change(2);
  pending.resolve();
  await setImmediate();
  assert.equal(f.canvas().buttons, true);
  f.stage.foreground = false;
  f.stage.checkVisibility();
  assert.equal(f.listeners.size, 0);
  f.change(3, mouse);
  f.stage.foreground = true;
  f.stage.checkVisibility();
  await setImmediate();
  assert.equal(f.scans, 3);
  assert.equal(f.stage.mouseConnected, true);
  f.stage.leave();
  assert.equal(f.listeners.size, 0);
});

test('mouse events still work with denied enumeration, a missing subscription or no input-device API', async t => {
  for (const options of [{ noList: true }, { noWatch: true }, { unavailable: true }]) {
    const f = desktop(t, options);
    f.change(9, { denied: true });
    await setImmediate();
    assert.equal(f.canvas().buttons, true);
    f.mouse(9, 'Press');
    assert.equal(f.canvas().buttons, false);
    if (options.noList) {
      f.change(9);
      assert.equal(f.canvas().buttons, true);
    } else {
      f.mouse(9, 'Release');
      f.stage.inactive = true;
      f.canvas();
      f.stage.inactive = false;
      assert.equal(f.canvas().buttons, true);
    }
    assert.deepEqual(f.buttons(), ['right down', 'right up']);
    assert.deepEqual(f.kept, {});
  }
});

test('mouse buttons and scroll are gated by the current picture, mode, panel and reconnect state', t => {
  const f = desktop(t);
  const attempt = () => {
    f.mouse(1, 'Press');
    f.mouse(1, 'Release');
    f.stack().onAxisEvent[0]({ action: 'AxisAction.BEGIN', x: 195, y: 420, deviceId: 1,
      getHorizontalAxisValue: () => 0, getVerticalAxisValue: () => 15, getPinchAxisScaleValue: () => 0 });
  };
  for (const state of [{ hasPicture: false }, { askingHost: true }, { approval: 'relay' }, { phase: 'opening' }]) {
    f.live(state);
    assert.equal(f.canvas().mouseReady, false);
    attempt();
  }
  f.live({ control: false });
  assert.equal(f.canvas().mouseReady, true);
  assert.equal(f.canvas().canControl, false);
  attempt();
  f.live();
  for (const [flag, value] of Object.entries({ reconnecting: true, panel: true,
    voiceStep: 1, switchPrompt: 'relay' })) {
    const original = f.stage[flag];
    f.stage[flag] = value;
    assert.equal(f.canvas().mouseReady, false, flag);
    attempt();
    f.stage[flag] = original;
  }
  assert.deepEqual(f.sent, []);
  attempt();
  assert.deepEqual(f.buttons(), ['right down', 'right up']);
  assert.ok(f.sent.some(event => event.kind === 'wheel'));
});
