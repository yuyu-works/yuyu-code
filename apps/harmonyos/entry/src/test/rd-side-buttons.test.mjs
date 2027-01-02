import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import * as kit from '@yuyu/kit';
import {
  ClientDataLane, DATA_LANE_FEATURE, RemoteDesktopControlDecoder, StreamMux,
  encodeRemoteDesktopControlMessage, encodeRemoteDesktopVideoFrame,
} from '@yuyu/kit';
import { all, load, open } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as gestures from '../main/ets/state/RemoteDesktopGestures.ts';
import * as pointer from '../main/ets/state/RemoteDesktopPointer.ts';
import { DesktopMouseAxis } from '../main/ets/state/DesktopMouseAxis.ts';
import { DesktopChoices, RemoteDesktopViewer } from '../main/ets/state/RemoteDesktopViewer.ts';

const MouseAction = { Press: 0, Release: 1, Move: 2, Hover: 3, ENTER_WINDOW: 4, LEAVE_WINDOW: 5, CANCEL: 13 };
const MouseButton = { Left: 0, Right: 1, Middle: 2, Back: 3, Forward: 4, None: 5 };
const SourceTool = { Pen: 2, MOUSE: 3, TOUCHPAD: 4 };
const AxisAction = { BEGIN: 1, UPDATE: 2, END: 3, CANCEL: 4 };
const TouchType = { Down: 0, Move: 1, Up: 2, Cancel: 3 };
const SourceType = { Mouse: 2 };
const ready = { supported: true, installed: true, enabled: true, permissionsReady: true };
const displays = [{ index: 0, id: 10 }, { index: 1, id: 11 }];
const pt = { x: 200, y: 200 };

async function mountSideDesktop(t, {
  capabilities = ['input.clicks', 'input.sideButtons'],
  mode = 'control',
  pluginVersion = '1.1.0',
  enableTimers = true,
} = {}) {
  if (enableTimers) t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const f = { messages: [], now: 10000 };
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
  const { RemoteDesktopCanvas } = load('components/RemoteDesktopCanvas.ets', {
    ...kit, ...pointer, ...gestures, DesktopMouseAxis, MouseAction, MouseButton, SourceTool, SourceType, AxisAction, TouchType,
    desktopHaptic() {}, Visibility: { Visible: true, Hidden: false },
    DesktopMouseCursor: class { update() { return true; } restore() {} },
    watchDesktopCoast() { return () => {}; },
  });

  f.viewer = new RemoteDesktopViewer({
    update(state) {
      f.state = state;
      if (f.canvas) {
        f.canvas.canControl = state.control && state.phase === 'live';
        f.canvas.controlling = state.control;
        f.canvas.mouseReady = state.phase === 'live' && state.hasPicture && !state.lockCover;
        f.canvas.countsClicks = state.countsClicks;
        f.canvas.sideButtons = state.sideButtons;
        all(f.canvas, 'Stack');
      }
    },
    video() {},
    resetDisplay(cb) { f.presented = cb; },
    nowMs: () => f.now, depth: () => 0, cursor() {}, async writeClipboard() {}, clipboardNotice() {},
  }, pluginVersion);

  await f.viewer.start({
    link: { hostId: 'h1', route: 'direct', features: [DATA_LANE_FEATURE], request: async () => ready },
    options: { host: { id: 'h1' } }, allowed: () => true, dispose() {},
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
    type: 'session.ready', viewerId: f.id, mode, activeDisplayIndex: 0, displays, capabilities,
  });
  await f.draw(1, 0);

  f.canvas = open(RemoteDesktopCanvas, {
    videoSize: { width: 800, height: 800 },
    mouseReady: f.state.phase === 'live' && f.state.hasPicture,
    canControl: f.state.control && f.state.phase === 'live',
    controlling: f.state.control,
    free: { x: 0, y: 0, width: 400, height: 400 }, screenWidth: 400, mac: false,
    countsClicks: f.state.countsClicks, sideButtons: f.state.sideButtons,
    trackpad: false, visibleHeight: 400,
    onInput: (event, releaseOnly) => f.viewer.input(event, releaseOnly),
    onRelease: lostFocus => f.viewer.release(lostFocus),
    getUIContext: () => ({ animateTo: (_, change) => change(), vp2px: x => x }),
  });
  f.root = () => all(f.canvas, 'Stack')[0];
  f.root().onAppear[0]();
  f.root().onAreaChange[0]({}, { width: 400, height: 400 });
  f.mouse = (action, button, more) => f.root().onMouse[0]({
    sourceTool: SourceTool.MOUSE, deviceId: 7, action: MouseAction[action], ...pt,
    button: button ? MouseButton[button] : MouseButton.None, ...more,
  });
  f.buttonInputs = () => f.messages.filter(m => m.type === 'input' && m.event.kind === 'mouseButton').map(m => m.event);
  t.after(() => { if (f.canvas.mounted) f.canvas.aboutToDisappear(); f.viewer.close('paused'); phone.close(); computer.close(); });
  return f;
}

test('sanitizeRemoteDesktopInputEvent accepts back and forward side buttons without click counts', () => {
  assert.equal(kit.REMOTE_DESKTOP_SIDE_BUTTONS_CAPABILITY, 'input.sideButtons');
  assert.equal(kit.isRemoteDesktopSideButton('back'), true);
  assert.equal(kit.isRemoteDesktopSideButton('forward'), true);
  assert.equal(kit.isRemoteDesktopSideButton('left'), false);
  for (const button of ['back', 'forward']) {
    assert.deepEqual(
      kit.sanitizeRemoteDesktopInputEvent({ kind: 'mouseButton', button, action: 'down', x: 0.5, y: 0.5, clicks: 2 }),
      { kind: 'mouseButton', button, action: 'down', x: 0.5, y: 0.5 },
    );
  }
});

test('forwards Back and Forward only when host advertises input.sideButtons and session controls', async t => {
  const supported = await mountSideDesktop(t, { capabilities: ['input.clicks', 'input.sideButtons'] });
  for (const [key, wire] of [['Back', 'back'], ['Forward', 'forward']]) {
    supported.mouse('Press', key);
    supported.mouse('Release', key);
    await setImmediate();
    const pair = supported.buttonInputs().slice(-2);
    assert.deepEqual(pair.map(e => [e.button, e.action, e.clicks]), [
      [wire, 'down', undefined],
      [wire, 'up', undefined],
    ]);
  }

  // Unsupported host: neither canvas nor raw viewer input emits side buttons.
  const unsupported = await mountSideDesktop(t, { capabilities: ['input.clicks'], enableTimers: false });
  unsupported.mouse('Press', 'Back');
  unsupported.mouse('Release', 'Back');
  unsupported.mouse('Press', 'Forward');
  unsupported.mouse('Release', 'Forward');
  unsupported.viewer.input({ kind: 'mouseButton', button: 'back', action: 'down', x: 0.5, y: 0.5 });
  await setImmediate();
  assert.deepEqual(unsupported.buttonInputs(), []);

  // View-only session with capability: never sends side buttons.
  const viewing = await mountSideDesktop(t, { capabilities: ['input.sideButtons'], mode: 'view', enableTimers: false });
  viewing.mouse('Press', 'Back');
  viewing.mouse('Release', 'Back');
  viewing.mouse('Press', 'Forward');
  viewing.mouse('Release', 'Forward');
  await setImmediate();
  assert.deepEqual(viewing.buttonInputs(), []);
});

test('releases held Back and Forward buttons on blur, disconnect, lock, pause, and display switch', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  for (const trigger of ['blur', 'disconnect', 'pause', 'lock', 'switch']) {
    const f = await mountSideDesktop(t, { enableTimers: false, pluginVersion: '1.1.0' });
    f.mouse('Press', 'Back');
    f.mouse('Press', 'Forward');
    await setImmediate();
    assert.deepEqual(f.buttonInputs().map(e => [e.button, e.action]), [['back', 'down'], ['forward', 'down']]);

    if (trigger === 'blur') f.root().onBlur[0]();
    else if (trigger === 'disconnect') f.viewer.close('disconnected');
    else if (trigger === 'pause') { f.canvas.mouseReady = false; f.root(); }
    else if (trigger === 'lock') await f.sendControl({ type: 'notice', code: 'screen_locked', afterSeq: 1 });
    else if (trigger === 'switch') f.viewer.selectDisplay(1);
    await setImmediate();

    const ups = f.buttonInputs().filter(e => e.action === 'up').map(e => e.button).sort();
    assert.deepEqual(ups, ['back', 'forward'], trigger);
  }
});

test('randomized side-button sequences across blur, disconnect, lock, switch, view-only, and paste stay balanced', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  let seed = 0x4b1d9e23;
  const rand = n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % n;
  };
  const sideNames = ['Back', 'Forward'];
  let totalSentSide = 0;

  for (let run = 0; run < 40; run++) {
    const supportsSide = run % 4 !== 0;
    const f = await mountSideDesktop(t, {
      capabilities: supportsSide ? ['input.clicks', 'input.sideButtons'] : ['input.clicks'],
      mode: run % 5 === 0 ? 'view' : 'control',
      pluginVersion: run % 2 === 0 ? '1.1.0' : '1.2.0',
      enableTimers: false,
    });
    let seq = 2;
    let pasteGate;

    for (let step = 0; step < 20; step++) {
      const op = rand(10);
      if (op < 3) {
        const key = sideNames[rand(2)];
        f.mouse(rand(2) ? 'Press' : 'Release', key);
      } else if (op === 3) {
        const held = [];
        if (rand(2)) held.push(MouseButton.Back);
        if (rand(2)) held.push(MouseButton.Forward);
        f.mouse('Move', undefined, { pressedButtons: held });
      } else if (op === 4) {
        f.root().onBlur[0]();
      } else if (op === 5) {
        if (f.state.phase !== 'stopped') {
          await f.sendControl({ type: 'mode.changed', viewerId: f.id, mode: rand(2) ? 'view' : 'control' });
        }
      } else if (op === 6) {
        if (f.state.phase !== 'stopped') {
          const locked = rand(2) === 0;
          await f.sendControl({ type: 'notice', code: locked ? 'screen_locked' : 'screen_unlocked', ...(locked ? { afterSeq: seq } : {}) });
          if (!locked) await f.draw(++seq, f.state.screen);
        }
      } else if (op === 7) {
        if (f.state.phase !== 'stopped' && f.state.hasPicture) {
          const next = f.state.screen === 0 ? 1 : 0;
          f.viewer.selectDisplay(next);
          await f.sendControl({ type: 'displays.changed', viewerId: f.id, activeDisplayIndex: next, displays });
          await f.draw(++seq, next);
        }
      } else if (op === 8) {
        if (!pasteGate && f.state.phase === 'live' && f.state.control) {
          pasteGate = Promise.withResolvers();
          f.viewer.paste('win32', () => pasteGate.promise);
        } else if (pasteGate) {
          pasteGate.resolve({ text: 'ok', shareable: true });
          pasteGate = undefined;
        }
      } else {
        // Background / pause or disconnect
        if (rand(2)) {
          f.canvas.mouseReady = !f.canvas.mouseReady;
          f.root();
        } else {
          f.viewer.close('disconnected');
        }
      }
      await setImmediate();
      for (const e of f.buttonInputs()) {
        if (kit.isRemoteDesktopSideButton(e.button)) {
          assert.equal(supportsSide, true, `run=${run}: unsupported host received side button`);
          assert.equal(e.clicks, undefined, `run=${run}: side button must not carry clicks`);
        }
      }
    }

    if (pasteGate) pasteGate.resolve(undefined);
    f.root().onBlur[0]();
    f.viewer.close('paused');
    await setImmediate();

    const sideEvents = f.buttonInputs().filter(e => kit.isRemoteDesktopSideButton(e.button));
    totalSentSide += sideEvents.length;
    if (run % 2 === 0) {
      // On plugins without input.releaseAll, every down must be matched by an explicit up.
      const held = new Set();
      for (const e of sideEvents) {
        if (e.action === 'down') held.add(e.button);
        else if (e.action === 'up') held.delete(e.button);
      }
      assert.equal(held.size, 0, `run=${run}: unreleased side buttons ${[...held]}`);
    }
  }
  assert.ok(totalSentSide > 0);
});
