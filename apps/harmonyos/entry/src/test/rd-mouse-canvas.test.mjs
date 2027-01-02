import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '@yuyu/kit';
import { all, load, open } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as gestures from '../main/ets/state/RemoteDesktopGestures.ts';
import * as pointer from '../main/ets/state/RemoteDesktopPointer.ts';
import { DesktopMouseAxis } from '../main/ets/state/DesktopMouseAxis.ts';

const MouseAction = { Press: 0, Release: 1, Move: 2, Hover: 3, ENTER_WINDOW: 4, LEAVE_WINDOW: 5, CANCEL: 13 };
const MouseButton = { Left: 1, Right: 2, Middle: 4 };
const SourceTool = { Pen: 2, MOUSE: 3, TOUCHPAD: 4 };
const AxisAction = { BEGIN: 1, UPDATE: 2, END: 3, CANCEL: 4 };
const TouchType = { Down: 0, Move: 1, Up: 2, Cancel: 3 };
const SourceType = { Mouse: 2 };
const a = { x: 80, y: 100 };
const b = { x: 240, y: 200 };

function screen(t, props = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const f = { sent: [], hidden: false, detached: false };
  const { RemoteDesktopCanvas } = load('components/RemoteDesktopCanvas.ets', {
    ...kit, ...pointer, ...gestures, DesktopMouseAxis, MouseAction, MouseButton, SourceTool, SourceType, AxisAction, TouchType,
    desktopHaptic() {}, Visibility: { Visible: true, Hidden: false },
    DesktopMouseCursor: class {
      update(_ctx, hide) { f.hidden = hide && !f.denied; return f.hidden; }
      restore() { f.hidden = false; }
    },
    watchDesktopCoast(slot, callback) {
      assert.ok(slot);
      f.coast = callback;
      return () => { f.detached = true; };
    },
  });
  const view = f.view = open(RemoteDesktopCanvas, {
    videoSize: { width: 800, height: 800 }, mouseReady: true, canControl: true, controlling: true,
    free: { x: 0, y: 0, width: 400, height: 400 }, screenWidth: 400, mac: true, countsClicks: true,
    trackpad: false, visibleHeight: 400, onInput: e => f.sent.push(e),
    getUIContext: () => ({ animateTo: (_, change) => change(), vp2px: x => x }),
    ...props,
  });
  f.root = () => all(view, 'Stack')[0];
  const root = f.root();
  root.onAppear[0]();
  root.onAreaChange[0]({}, { width: 400, height: 400 });
  f.local = () => all(view, 'Canvas')[0].visibility[0];
  f.mouse = (action, p, button, more) => root.onMouse[0]({
    sourceTool: SourceTool.MOUSE, deviceId: 7, action: MouseAction[action], ...p, button: MouseButton[button], ...more,
  });
  f.touch = (type, p, sourceTool = 1) => {
    const finger = { id: 1, ...p };
    root.onTouch[0]({ type: TouchType[type], sourceTool, changedTouches: [finger], stopPropagation() {},
      touches: type === 'Up' ? [] : [finger] });
  };
  f.pad = (action, p, dx = 0, dy = 0, pinch = 0) => root.onAxisEvent[0]({
    deviceId: 7, action: AxisAction[action], sourceTool: SourceTool.TOUCHPAD, ...p,
    getHorizontalAxisValue: () => dx, getVerticalAxisValue: () => dy, getPinchAxisScaleValue: () => pinch,
  });
  f.buttons = () => f.sent.filter(e => e.kind === 'mouseButton');
  f.wait = ms => t.mock.timers.tick(ms);
  t.after(() => { if (view.mounted) view.aboutToDisappear(); });
  return f;
}

for (const trackpad of [false, true]) {
  test('first draw cancels old touches and deferred clicks on ' + (trackpad ? 'trackpad' : 'direct touch'), t => {
    const f = screen(t, { trackpad, countsClicks: false });
    const g = f.view.gestures;
    f.touch('Down', a);
    g.restore({ zoom: 2, x: 0.7, y: 0.6 });
    f.wait(500);
    f.touch('Up', a);
    f.wait(500);
    assert.deepEqual(f.buttons(), []);
    f.touch('Down', b);
    f.touch('Up', b);
    g.restore({ zoom: 2, x: 0.4, y: 0.5 });
    f.wait(500);
    assert.deepEqual(f.buttons(), []);
    f.touch('Down', b);
    g.restore(g.view());
    f.touch('Up', b);
    f.wait(500);
    assert.deepEqual(f.buttons().map(e => e.action), ['click'], 'an unchanged view keeps the touch');
  });
}

test('first draw releases a held button at the old position only once', t => {
  const f = screen(t);
  const g = f.view.gestures;
  g.press('left', true);
  g.restore({ zoom: 2, x: 0.7, y: 0.6 });
  assert.deepEqual(f.buttons().map(e => e.action), ['down', 'up']);
  g.press('left', false);
  f.wait(500);
  assert.deepEqual(f.buttons().map(e => e.action), ['down', 'up']);
  const [down, up] = f.buttons();
  assert.deepEqual([up.x, up.y], [down.x, down.y]);
});

for (const mac of [true, false]) {
  test('entering the keyboard releases physical modifiers once in reverse order on ' + (mac ? 'Mac' : 'Windows'), t => {
    const f = screen(t, { mac });
    const key = (code, down) => f.root().onKeyEvent[0]({
      keyCode: code, type: down ? 'KeyType.Down' : 'KeyType.Up',
      getModifierKeyState: ([name]) => down && (name === 'Ctrl' || (code === 2047 && name === 'Shift')),
    });
    const primary = mac ? 'MetaLeft' : 'ControlLeft';
    const keys = () => f.sent.filter(e => e.kind === 'key').map(e => [e.code, e.action]);
    f.view.gestures.pinch(b, 2);
    f.mouse('Move', { x: 395, y: 110 });
    key(2072, true);
    key(2047, true);
    assert.deepEqual(keys(), [[primary, 'down'], ['ShiftLeft', 'down']]);
    const start = f.view.viewport.panX;
    f.view.imeOpen = true;
    f.root().onBlur[0]();
    key(2047, false);
    key(2072, false);
    const expected = [[primary, 'down'], ['ShiftLeft', 'down'], ['ShiftLeft', 'up'], [primary, 'up']];
    assert.deepEqual(keys(), expected);
    f.wait(16);
    assert.ok(f.view.viewport.panX > start);
    f.mouse('Press', b, 'Left');
    f.mouse('Release', b, 'Left');
    f.pad('BEGIN', b, 0, 40);
    assert.equal(f.buttons()[0].modifiers, undefined);
    assert.equal(f.sent.at(-1).kind, 'wheel');
    f.view.imeOpen = false;
    f.root();
    key(2047, false);
    key(2072, false);
    assert.deepEqual(keys(), expected);
  });
}

test('onBlur returns early without clearing active fingers while the keyboard is open', t => {
  const f = screen(t);
  f.touch('Down', a);
  assert.equal(f.view.fingers.has(1), true);
  f.view.imeOpen = true;
  f.root().onBlur[0]();
  assert.equal(f.view.fingers.has(1), true, 'active finger survives blur while keyboard is open');
  f.touch('Up', a);
  assert.equal(f.view.fingers.has(1), false);
});

test('the canvas shows exactly one cursor in both modes for every host visibility and capture pair', t => {
  const f = screen(t);
  for (const trackpad of [true, false]) {
    f.view.trackpad = trackpad;
    f.root();
    for (const included of [false, true]) {
      for (const visible of [false, true]) {
        f.view.cursorIncluded = included;
        f.view.cursorVisible = visible;
        f.mouse('Move', a);
        assert.equal(f.hidden, true, JSON.stringify({ trackpad, included, visible, sent: f.sent.length }));
        assert.equal(Number(f.local()) + Number(included && visible), 1);
        f.view.cursorX = 0.99;
        f.view.cursorY = 0.85;
        f.root();
        assert.equal(f.view.pointerX, a.x);
        f.root().onHover[0](false);
        assert.equal(f.hidden, false);
      }
    }
  }
  f.view.cursorIncluded = false;
  f.view.cursorVisible = true;
  f.denied = true;
  f.mouse('Move', b);
  assert.equal(f.hidden, false);
  assert.equal(f.local(), false);
});

test('black bars, view only, missing frames and reconnect leave the system cursor and send no input', t => {
  const f = screen(t, { videoSize: { width: 800, height: 200 } });
  f.mouse('Move', b);
  assert.ok(f.hidden);
  f.sent.length = 0;
  f.mouse('Move', a);
  f.mouse('Press', a, 'Right');
  f.pad('BEGIN', a, 40, 40);
  assert.equal(f.hidden, false);
  for (const [canControl, mouseReady] of [[false, true], [true, false]]) {
    Object.assign(f.view, { canControl, mouseReady });
    f.root();
    f.mouse('Press', b, 'Left');
    f.mouse('Move', b);
    f.pad('BEGIN', b, 0, 45);
    f.mouse('Release', b, 'Left');
    assert.equal(f.hidden, false);
  }
  assert.deepEqual(f.sent, []);
});

test('a late exit from the old mouse cannot release the new mouse or cancel a direct tap', t => {
  const f = screen(t);
  f.mouse('Move', a);
  f.mouse('Press', b, 'Left', { deviceId: 8 });
  f.mouse('LEAVE_WINDOW', a);
  assert.deepEqual(f.buttons().map(e => e.action), ['down']);
  f.mouse('Release', b, 'Left', { deviceId: 8 });
  f.touch('Down', a);
  f.mouse('LEAVE_WINDOW', b, undefined, { deviceId: 8 });
  f.touch('Up', a);
  assert.deepEqual(f.buttons().map(e => [e.action, e.x, e.y]),
    [['down', 0.6, 0.5], ['up', 0.6, 0.5], ['click', 0.2, 0.25]]);
});

test('touch after mouse cancel ignores synthetic enter and release while a real move takes over', t => {
  const f = screen(t);
  f.mouse('Press', a, 'Left');
  f.mouse('CANCEL', a);
  f.touch('Down', b);
  f.touch('Up', b);
  const length = f.sent.length;
  f.mouse('ENTER_WINDOW', a);
  f.mouse('Release', a, 'Left');
  f.mouse('Move', a);
  assert.equal(f.sent.length, length);
  assert.equal(f.view.pointerX, b.x);
  assert.deepEqual(f.buttons().map(e => e.action), ['down', 'up', 'click']);
  f.mouse('Move', { x: 160, y: 190 });
  assert.equal(f.sent.at(-1).x, 0.4);
});

test('a mouse takes ownership from a pen or finger without reviving its old tap and hold timers', t => {
  const f = screen(t);
  for (const [tool, ms] of [[1, 5], [SourceTool.Pen, 700]]) {
    f.touch('Down', a, tool);
    f.mouse('Move', { x: b.x + tool, y: b.y });
    f.touch('Move', { x: a.x + 1, y: a.y }, tool);
    f.wait(ms);
    f.touch('Up', a, tool);
    f.wait(500);
    assert.deepEqual(f.buttons(), []);
  }
  f.mouse('Press', b, 'Left', { sourceTool: SourceTool.Pen });
  assert.deepEqual(f.buttons(), []);
  f.touch('Down', b, SourceTool.Pen);
  f.touch('Up', b, SourceTool.Pen);
  assert.equal(f.buttons()[0].action, 'click');
});

test('a two-axis trackpad scroll and its system coast stay at the original pane until a click', t => {
  const f = screen(t);
  f.pad('BEGIN', { x: 120, y: 195 });
  f.pad('UPDATE', { x: 140, y: 225 }, 20, -30);
  f.pad('UPDATE', { x: 190, y: 410 }, 50, -185);
  f.pad('END', b);
  f.coast(1, 0, -17);
  f.coast(2, 0, -4);
  f.wait(500);
  assert.deepEqual(f.sent.map(e => [e.kind, e.y, e.deltaX, e.deltaY]), [
    ['wheel', 0.4875, 20, -30], ['wheel', 0.4875, 50, -185],
    ['wheel', 0.4875, 0, -17], ['wheel', 0.4875, 0, -4],
  ]);
  f.mouse('Press', b, 'Right');
  f.mouse('Release', b, 'Right');
  const length = f.sent.length;
  f.coast(2, 0, -2);
  assert.equal(f.sent.length, length);
  f.view.aboutToDisappear();
  assert.equal(f.detached, true);
  assert.equal(f.hidden, false);
  f.coast(1, 0, 50);
  assert.equal(f.sent.length, length);
});

for (const pinch of [true, false]) {
  test('edge pan resumes at the anchor after ' + (pinch ? 'a pinch' : 'trackpad inertia'), t => {
    const f = screen(t);
    const edge = { x: 395, y: 200 };
    f.view.gestures.pinch(b, 2);
    f.mouse('Move', edge);
    f.wait(16);
    f.pad('BEGIN', edge, 0, 0, pinch ? 1 : 0);
    f.pad('UPDATE', b, 0, pinch ? 0 : 30, pinch ? 1.5 : 0);
    const pan = f.view.viewport.panX;
    f.wait(48);
    assert.equal(f.view.viewport.panX, pan);
    f.pad('END', b);
    if (!pinch) {
      f.coast(1, 0, 20);
      f.coast(2, 0, 10);
      f.wait(48);
      assert.equal(f.view.viewport.panX, pan);
      f.coast(3, 0, 0);
    }
    f.wait(16);
    assert.ok(f.view.viewport.panX > pan);
    assert.equal(f.view.pointerX, edge.x);
  });
}

test('a pinch keeps the desktop position under the two-finger center and never sends a wheel', t => {
  const f = screen(t);
  const focus = { x: 140, y: 220 };
  f.pad('BEGIN', focus, 0, 0, 1);
  f.pad('UPDATE', { x: 100, y: 220 }, 0, 0, 1.5);
  f.pad('UPDATE', { x: 60, y: 220 }, 0, 0, 2);
  f.pad('END', focus);
  assert.equal(f.view.viewport.zoom, 2);
  assert.ok(Math.abs(f.view.viewport.cursorX - 0.35) < 0.000001);
  assert.ok(Math.abs(f.view.viewport.cursorY - 0.55) < 0.000001);
  assert.equal(f.view.pointerX, focus.x);
  assert.deepEqual(f.sent, []);
});

test('a trackpad pinch or resize limits the mouse lift through hover exit', t => {
  const f = screen(t, { videoSize: { width: 800, height: 400 } });
  const g = f.view.gestures;
  const bottom = () => g.zoomed().y + g.zoomed().height - f.view.lift;
  for (const change of ['pinch', 'resize']) {
    const edge = { x: change === 'pinch' ? 200 : 160, y: 291 };
    g.pinch({ x: 200, y: 200 }, 2 / g.viewport.zoom);
    f.mouse('Move', edge);
    f.view.imeOpen = true;
    f.view.visibleHeight = 352; // The top of the key row is at 296.
    f.root();
    assert.equal(f.view.lift, 43, change);
    if (change === 'pinch') {
      f.pad('BEGIN', edge, 0, 0, 1);
      f.pad('UPDATE', edge, 0, 0, 0.55);
      f.pad('END', edge);
      assert.equal(g.viewport.zoom, 1.1);
    } else {
      f.root().onAreaChange[0]({}, { width: 220, height: 400 });
    }
    assert.equal(bottom(), 296, change);
    assert.equal(f.view.lift, 14);
    assert.ok(g.mouseOver);
    assert.equal(f.view.pointerY - f.view.lift, edge.y);
    f.wait(16);
    assert.equal(bottom(), 296);
    if (change === 'resize') {
      // The resized keyboard area can arrive after the canvas width.
      f.view.visibleHeight = 353;
      f.root();
      assert.equal(bottom(), 297);
      assert.ok(g.mouseOver);
      f.touch('Down', a);
      assert.equal(g.mouseOver, false);
      assert.equal(f.view.lift, 13);
      f.touch('Up', a);
      f.mouse('Move', { x: edge.x - 1, y: edge.y });
      assert.ok(g.mouseOver);
    }
    f.root().onHover[0](false);
    assert.equal(g.mouseOver, false);
    assert.equal(f.view.lift, change === 'pinch' ? 14 : 13);
    f.view.imeOpen = false;
    f.root();
  }
  // At 1x the narrow window already has a natural black border.
  const focus = { x: 110, y: 250 };
  f.mouse('Move', focus);
  f.view.imeOpen = true;
  f.root();
  f.pad('BEGIN', focus, 0, 0, 1);
  f.pad('UPDATE', focus, 0, 0, 0.5);
  f.pad('END', focus);
  assert.equal(f.view.lift, 0);
  assert.equal(bottom(), 255);
});

function lifted(t, trackpad, countsClicks = true) {
  const f = screen(t, { trackpad, countsClicks, videoSize: { width: 400, height: 500 },
    free: { x: 0, y: 0, width: 400, height: 500 }, visibleHeight: 500 });
  f.root().onAreaChange[0]({}, { width: 400, height: 500 });
  f.mouse('Move', { x: 200, y: 272 });
  f.view.imeOpen = true;
  f.view.visibleHeight = 336;
  f.root();
  assert.equal(f.view.lift, 40);
  return f;
}

for (const trackpad of [false, true]) {
  for (const exit of ['hover', 'LEAVE_WINDOW', 'CANCEL', 'unplug']) {
    test(`lift survives ${exit} before or after touch (trackpad=${trackpad})`, t => {
      const f = lifted(t, trackpad);
      for (const before of [true, false]) {
        for (const redraw of [true, false]) {
          f.mouse('Move', { x: 200 + Number(redraw), y: 272 });
          const leave = () => {
            if (exit === 'unplug') { f.view.mouseEpoch++; f.root(); }
            else if (exit === 'hover') f.root().onHover[0](false);
            else f.mouse(exit, a);
          };
          if (before) leave();
          f.touch('Down', a);
          if (!before) leave();
          if (redraw) f.root();
          assert.equal(f.view.lift, 40);
          f.touch('Up', a);
          f.root();
          f.wait(500);
          const click = f.buttons().at(-1);
          assert.equal(click.action, 'click');
          assert.equal(Math.round(click.y * 500), trackpad ? 312 : 140);
          assert.equal(f.view.lift, 40);
        }
      }
      assert.equal(f.buttons().length, 4);
    });
  }

  test('a second mouse presses and releases on the same lifted row, trackpad=' + trackpad, t => {
    const f = lifted(t, trackpad);
    for (const deviceId of [7, 8]) {
      f.mouse('Press', { x: 200, y: 100 }, 'Left', { deviceId });
      f.wait(30);
      f.root();
      f.mouse('Release', { x: 200, y: 100 }, 'Left', { deviceId });
      assert.deepEqual(f.buttons().slice(-2).map(e => [e.action, Math.round(e.y * 500)]),
        [['down', 140], ['up', 140]]);
      assert.equal(f.view.pointerY - f.view.lift, 100);
      f.mouse('Move', { x: 200, y: 272 }, undefined, { deviceId });
    }
  });
}

for (const liftedFirst of [false, true]) {
  test('mouse takes the lifted row with a finger ' + (liftedFirst ? 'already up' : 'still down'), t => {
    const f = lifted(t, false, false);
    f.touch('Down', a);
    if (liftedFirst) f.touch('Up', a);
    f.root();
    f.mouse('Press', b, 'Left');
    if (!liftedFirst) f.touch('Up', a);
    f.mouse('Release', b, 'Left');
    f.wait(500);
    const expected = [['down', 240], ['up', 240]];
    if (liftedFirst) expected.unshift(['click', 140]);
    assert.deepEqual(f.buttons().map(e => [e.action, Math.round(e.y * 500)]), expected);
    assert.equal(f.view.lift, 40);
  });
}

test('touch without a mouse still follows the cursor after a tap under the keyboard', t => {
  const f = screen(t, { imeOpen: true, visibleHeight: 336 });
  f.view.cursorX = 0.5;
  f.view.cursorY = 0.68;
  f.root();
  assert.equal(f.view.lift, 40);
  f.touch('Down', a);
  assert.equal(f.view.lift, 40);
  f.touch('Up', a);
  assert.equal(f.buttons()[0].y * 400, 140);
  assert.equal(f.view.lift, 0);
});

for (const countsClicks of [true, false]) {
  test(`a direct tap takes over the lifted mouse picture without moving its target (counts=${countsClicks})`, t => {
    const f = screen(t, { countsClicks });
    f.mouse('Move', { x: 200, y: 272 });
    f.view.imeOpen = true;
    f.view.visibleHeight = 336;
    f.root();
    assert.equal(f.view.lift, 40);
    f.touch('Down', a);
    const down = f.view.lift;
    f.wait(90);
    const held = f.view.lift;
    f.touch('Up', a);
    const up = f.view.lift;
    f.wait(500);
    assert.deepEqual(f.buttons().map(e => [e.action, e.x * 400, e.y * 400]), [['click', a.x, a.y + 40]]);
    assert.deepEqual([down, held, up, f.view.lift], [40, 40, 40, 40]);
  });

  for (const first of ['Press', 'Move']) {
    test(`mouse ${first} after a direct tap matches the lifted hotspot (counts=${countsClicks})`, t => {
      const f = screen(t, { countsClicks, imeOpen: true, visibleHeight: 336 });
      f.view.cursorX = 0.5;
      f.view.cursorY = 0.68;
      f.root();
      assert.equal(f.view.lift, 40);
      const finger = { x: 120, y: 260 };
      f.touch('Down', finger);
      f.touch('Up', finger);
      f.wait(40);
      const lift = f.view.lift;
      assert.ok(lift > 0);
      f.mouse(first, b, 'Left');
      assert.equal(f.view.lift, lift);
      if (first === 'Press') f.mouse('Release', b, 'Left');
      f.wait(500);
      assert.equal(f.view.lift, lift);
      assert.deepEqual(f.buttons().map(e => e.action), first === 'Press' ? ['click', 'down', 'up'] : ['click']);
      const events = first === 'Press' ? f.buttons().slice(1) : [f.sent.at(-1)];
      if (first === 'Move') assert.equal(events[0].kind, 'mouseMove');
      for (const event of events) {
        assert.equal(event.x * 400, b.x);
        assert.equal(event.y * 400 - lift, b.y);
      }
      assert.deepEqual([f.view.pointerX, f.view.pointerY - f.view.lift], [b.x, b.y]);
    });
  }
}

test('mouse drag, extra button, out-of-bounds release and unplug travel through the canvas', t => {
  const f = screen(t);
  f.mouse('Press', a, 'Left');
  f.mouse('Press', a, 'Right');
  f.wait(700);
  f.mouse('Move', b);
  f.mouse('Release', { x: 490, y: 200 }, 'Left');
  f.view.mouseEpoch++;
  f.root();
  f.mouse('Release', b, 'Right');
  assert.deepEqual(f.buttons().map(e => [e.button, e.action, e.clicks]), [
    ['left', 'down', 1], ['right', 'down', 1], ['left', 'up', 1], ['right', 'up', 1],
  ]);
  assert.equal(f.buttons()[2].x, 1);
  assert.equal(f.hidden, false);
});

test('button snapshots recover a second press and a release missed while crossing a toolbar', t => {
  const f = screen(t);
  f.mouse('Press', a, 'Left');
  f.mouse('Move', b, undefined, { pressedButtons: [MouseButton.Left, MouseButton.Right] });
  f.mouse('Press', b, 'Right');
  f.root().onHover[0](false);
  f.mouse('Move', b, undefined, { pressedButtons: [MouseButton.Left] });
  assert.deepEqual(f.buttons().map(e => [e.button, e.action]), [
    ['left', 'down'], ['right', 'down'], ['right', 'up'],
  ]);
  f.mouse('Release', b, 'Right');
  f.mouse('Release', b, 'Left');
  assert.equal(f.buttons().length, 4);
  assert.equal(f.buttons().at(-1).button, 'left');
});


test('narrowing the canvas hides the remote pointer and restores the system cursor until widening brings it back', t => {
  const f = screen(t);
  const pos = { x: 350, y: 200 };
  f.mouse('Move', pos);
  assert.equal(f.hidden, true);
  assert.equal(f.local(), true);

  // Split-screen narrows the canvas past (350, 200): remote pointer hides, system cursor restores, wheel is ignored.
  const beforeNarrow = f.sent.length;
  f.view.free = { x: 0, y: 0, width: 200, height: 400 };
  f.root().onAreaChange[0]({}, { width: 200, height: 400 });
  assert.equal(f.hidden, false);
  assert.equal(f.local(), false);
  f.pad('BEGIN', pos, 0, 40);
  f.pad('END', pos);
  assert.equal(f.sent.length, beforeNarrow);

  // Widening back to 600x400 brings (350, 200) back onto the centered 400x400 picture without moving the mouse.
  f.view.free = { x: 0, y: 0, width: 600, height: 400 };
  f.root().onAreaChange[0]({}, { width: 600, height: 400 });
  assert.equal(f.hidden, true);
  assert.equal(f.local(), true);
  assert.equal(f.view.pointerX, pos.x);
  assert.equal(f.view.pointerY, pos.y);
  assert.deepEqual(f.sent.slice(beforeNarrow), [{ kind: 'mouseMove', x: 0.625, y: 0.5 }]);
});
