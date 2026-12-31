import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeRemoteDesktopInputEvent } from '@yuyu/kit';
import { RemoteDesktopGestures } from '../main/ets/state/RemoteDesktopGestures.ts';

function fixture(t, trackpad = false, counts = true) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const sent = [];
  const g = new RemoteDesktopGestures({
    input(e) { sent.push(e); }, release() {}, toggleChrome() {}, changed() {}, held() {},
  });
  g.layout(400, 400, 800, 800);
  g.mode(trackpad, true, false, false, counts);
  const wait = ms => t.mock.timers.tick(ms);
  const buttons = () => sent.filter(e => e.kind === 'mouseButton');
  t.after(() => g.cancel());
  return { g, sent, wait, buttons };
}

const a = { x: 80, y: 100 };
const b = { x: 240, y: 200 };
const center = { x: 200, y: 200 };

test('touch takes over a mouse drag without jumping back on a late release or synthetic enter', t => {
  const { g, sent, buttons } = fixture(t);
  g.mouse(a, 'right', true);
  g.touch([b], true);
  g.touch([], false, b);
  const after = sent.length;
  g.mouse(a, 'right', false);
  g.mouse(a);
  assert.equal(sent.length, after);
  assert.deepEqual(buttons().map(e => e.action), ['down', 'up', 'click']);
  assert.equal(buttons()[2].x, 0.6);
  g.mouse(center);
  assert.equal(sent.at(-1).x, 0.5);
});

for (const pad of [true, false]) {
  test('mouse takes over even a jittering old finger in ' + (pad ? 'pointer' : 'touch') + ' mode', t => {
    const { g, sent, wait, buttons } = fixture(t, pad);
    for (const hold of [1, 700]) {
      g.touch([a], true);
      const next = { x: b.x + hold / 10, y: b.y };
      g.mouse(next);
      g.touch([{ x: 81, y: 100 }], false);
      wait(hold);
      g.touch([], false, a);
      wait(501);
      assert.deepEqual(buttons(), []);
      assert.equal(sent.at(-1).x, next.x / 400);
    }
  });
}

test('three buttons release independently on drag, unplug and control loss, even on old hosts', t => {
  const { g, sent, wait, buttons } = fixture(t, true, false);
  g.mouse(a, 'right', true);
  wait(800);
  g.mouse(b);
  g.mouse(b, 'left', true);
  g.mouse(b, 'middle', true);
  g.mouse({ x: 450, y: 390 }, 'left', false);
  g.mouseGone();
  g.mouse(b, 'middle', false);
  g.mouse(b, 'left', true);
  g.mode(true, false, false);
  g.mouse(a);
  g.wheel(a, 2, 3);
  assert.deepEqual(buttons().map(e => [e.button, e.action]), [
    ['right', 'down'], ['left', 'down'], ['middle', 'down'], ['left', 'up'],
    ['right', 'up'], ['middle', 'up'], ['left', 'down'], ['left', 'up'],
  ]);
  assert.equal(buttons()[3].x, 1);
  assert.ok(buttons().every(e => e.clicks === undefined));
  assert.deepEqual(sent.map(sanitizeRemoteDesktopInputEvent), sent);
  assert.equal(g.mouseOver, false);
});

test('a hardware modifier belongs to its key and a pointer-only modifier brackets just the wheel', t => {
  const { g, sent, buttons } = fixture(t);
  g.mac = true;
  g.key(2072, true, true, false, false, false);
  g.mouse(b, 'left', true, 3, ['ctrl', 'shift']);
  assert.deepEqual(buttons()[0].modifiers, ['meta', 'shift']);
  g.wheel(b, -10, 24, 3, ['ctrl', 'shift']);
  assert.deepEqual(sent.slice(-3).map(e => e.code ?? e.kind), ['ShiftLeft', 'wheel', 'ShiftLeft']);
  assert.equal(sent.at(-1).action, 'up');
  g.mouse(b, 'left', false, 3);
  g.key(2072, false, false, false, false, false);
  assert.deepEqual(sent.filter(e => e.code === 'MetaLeft').map(e => e.action), ['down', 'up']);
});

test('a second click after lifting physical Shift no longer carries Shift', t => {
  const { g, wait, buttons } = fixture(t);
  g.key(2047, true, false, false, true, false);
  g.mouse(a, 'left', true);
  g.mouse(a, 'left', false);
  g.key(2047, false, false, false, false, false);
  wait(110);
  g.mouse(a, 'left', true);
  assert.deepEqual(buttons()[0].modifiers, ['shift']);
  assert.equal(buttons()[2].clicks, 2);
  assert.equal(buttons()[2].modifiers, undefined);
});

test('hover uses the visible zoom, ignores finger speed and rejects delayed cursor reports', t => {
  const { g, sent, wait } = fixture(t, true);
  g.speed = 8;
  g.pinch(center, 2);
  g.mouse(a);
  assert.deepEqual(sent.at(-1), { kind: 'mouseMove', x: 0.35, y: 0.375 });
  g.remote(0.9, 0.9);
  wait(2000);
  assert.deepEqual(g.cursor(), a);
  assert.equal(g.mouseOver, true);
  g.layout(400, 400, 400, 40);
  assert.equal(g.mouseOver, false);
});

test('edge pan continues under a stationary mouse through a keyboard lift and stops at the limit', t => {
  const { g, sent, wait } = fixture(t);
  g.pinch(center, 2);
  const edge = { x: 200, y: 291 };
  g.mouse(edge);
  g.mode(false, true, true, false, true);
  g.keyboardArea(352);
  assert.ok(g.lift > 0);
  const start = g.viewport.panY;
  wait(16);
  assert.ok(g.viewport.panY > start);
  for (let i = 0; i < 100; i++) wait(16);
  assert.ok(g.viewport.cursorY > 0.98);
  const count = sent.length;
  wait(64);
  assert.equal(sent.length, count);
  assert.equal(g.cursor().y - g.lift, edge.y);
  assert.equal(g.mouseOver, true);
});

test('edge speed increases toward the edge and a resize can end it without another move', t => {
  const { g, sent, wait } = fixture(t);
  g.pinch(center, 2);
  g.mouse({ x: 380, y: 200 });
  wait(16);
  const first = g.viewport.panX;
  assert.ok(first > 0.5);
  g.mouse({ x: 398, y: 200 });
  wait(16);
  assert.ok(g.viewport.panX - first > first - 0.5);
  g.layout(600, 400, 800, 800);
  const before = sent.length;
  wait(64);
  assert.equal(sent.length, before);
  assert.equal(g.mouseOver, true);
});

test('closing the keyboard restores the pan limits after chasing the bottom edge', t => {
  const { g, wait } = fixture(t);
  g.pinch(center, 2);
  const edge = { x: 200, y: 293 };
  g.mouse(edge);
  g.mode(false, true, true, false, true);
  g.keyboardArea(352);
  for (let i = 0; i < 50; i++) wait(16);
  assert.ok(g.viewport.panY > 0.75);
  g.mode(false, true, false, false, true);
  g.keyboardArea(400);
  assert.equal(g.lift, 0);
  assert.equal(g.viewport.panY, 0.75);
  assert.deepEqual(g.cursor(), edge);
  assert.equal(g.zoomed().y + g.zoomed().height, 400);
});
