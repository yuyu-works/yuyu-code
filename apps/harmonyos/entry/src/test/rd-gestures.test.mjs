import test from 'node:test';
import assert from 'node:assert/strict';
import { RemoteDesktopGestures, showsDesktopPointer } from '../main/ets/state/RemoteDesktopGestures.ts';

const point = (x, y) => ({ x, y });
const center = point(200, 200);
const fingers = (radius, y = 200) => [point(200 - radius, y), point(200 + radius, y)];

function setup(t, pad = true) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const events = [];
  const g = new RemoteDesktopGestures({
    input: e => events.push(e),
    release: () => events.push('release'),
    toggleChrome: () => events.push('chrome'),
    changed: () => {},
  });
  g.layout(400, 400, 1920, 1080);
  g.mode(pad, true, false);
  events.length = 0;
  const tap = p => { g.touch([p], true); g.touch([], false); };
  return { g, events, tap, wait: ms => t.mock.timers.tick(ms) };
}

test('direct input maps the fitted video, ignores the bars and separates taps and holds', t => {
  const { g, events, tap, wait } = setup(t, false);
  tap(point(200, 10));
  assert.deepEqual(events, ['chrome']);
  tap(point(100, 143.75));
  wait(330);
  assert.deepEqual(events.at(-1), { kind: 'mouseButton', action: 'click', button: 'left', x: 0.25, y: 0.25 });
  tap(center);
  wait(120);
  tap(center);
  wait(500);
  assert.equal(events.at(-1).action, 'doubleClick');
  g.touch([center], true);
  wait(421);
  g.touch([], false);
  wait(500);
  assert.equal(events.at(-1).button, 'right');
  assert.equal(events.filter(e => e.kind === 'mouseButton').length, 3);
});

test('direct touch hides the pointer in control, while the trackpad and a viewer keep it', () => {
  assert.equal(showsDesktopPointer(false, true, false), false);
  assert.equal(showsDesktopPointer(true, true, false), true);
  assert.equal(showsDesktopPointer(false, false, false), true);
  assert.equal(showsDesktopPointer(false, false, true), false);
});

test('direct drag presses at its origin and releases before a pinch, ignoring the last finger', t => {
  const { g, events, wait } = setup(t, false);
  g.touch([center], true);
  g.touch([point(300, 200)], false);
  g.touch(fingers(30), true);
  g.touch(fingers(60), false);
  g.touch([center], false);
  g.touch([], false);
  wait(500);
  assert.deepEqual(events.map(e => e.action ?? e.kind), ['mouseMove', 'down', 'mouseMove', 'up']);
  assert.equal(events[1].x, 0.5);
  assert.equal(events[3].x, 0.75);
  assert.equal(g.viewport.zoom, 2);
});

test('trackpad accelerates, follows edges, and a rapid second tap drags without a phantom click', t => {
  const { g, events, tap, wait } = setup(t);
  g.touch(fingers(30), true);
  g.touch(fingers(60), false);
  g.touch([], false);
  tap(center);
  wait(315);
  g.touch([center], true);
  g.touch([point(350, 200)], false);
  g.touch([], false);
  wait(500);
  assert.deepEqual(events.map(e => e.action ?? e.kind), ['down', 'mouseMoveRel', 'up']);
  assert.ok(events[1].dx > 150);
  assert.ok(g.viewport.panX > 0.5);
  assert.ok(g.cursor().x <= 400);
});

test('trackpad clicks use the selected display cursor even when zoomed or after a display reset', t => {
  const { g, events, tap, wait } = setup(t);
  g.pinch(center, 2);
  g.remote(0.8, 0.25);
  tap(center);
  wait(330);
  tap(center);
  tap(center);
  g.touch(fingers(50), true);
  g.touch([], false);
  assert.deepEqual(events, [
    { kind: 'mouseButton', button: 'left', action: 'click', x: 0.8, y: 0.25 },
    { kind: 'mouseButton', button: 'left', action: 'doubleClick', x: 0.8, y: 0.25 },
    { kind: 'mouseButton', button: 'right', action: 'click', x: 0.8, y: 0.25 },
  ]);
  g.reset();
  tap(point(30, 130));
  wait(330);
  assert.deepEqual(events.at(-1), { kind: 'mouseButton', button: 'left', action: 'click', x: 0.5, y: 0.5 });
});

test('trackpad drag presses and releases target the cursor, including cancellation at a screen edge', t => {
  const { g, events, tap, wait } = setup(t);
  g.remote(0.75, 0.2);
  tap(center);
  g.touch([center], true);
  wait(230);
  g.touch([point(380, 200)], false);
  g.cancel();
  assert.deepEqual(events.filter(e => e.kind === 'mouseButton'), [
    { kind: 'mouseButton', button: 'left', action: 'down', x: 0.75, y: 0.2 },
    { kind: 'mouseButton', button: 'left', action: 'up', x: 1, y: 0.2 },
  ]);
  assert.equal(events.at(-1), 'release');
});

test('two-finger scroll targets the selected display cursor or the direct touch midpoint', t => {
  const { g, events } = setup(t);
  const scroll = () => {
    g.touch(fingers(30, 160), true);
    g.touch(fingers(30, 200), false);
    g.touch([], false);
  };
  g.remote(0.125, 0.75);
  scroll();
  assert.deepEqual(events, [{ kind: 'wheel', deltaX: 0, deltaY: 54, x: 0.125, y: 0.75 }]);
  g.mode(false, true, false);
  events.length = 0;
  scroll();
  assert.deepEqual(events, [{ kind: 'wheel', deltaX: 0, deltaY: 54, x: 0.5, y: 0.5 }]);
});

test('two fingers distinguish right-click, wheel and gradual pinch, without clicks on lift', t => {
  const { g, events, wait } = setup(t);
  g.touch(fingers(50), true);
  g.touch([], false);
  g.touch(fingers(50), true);
  g.touch(fingers(50, 226), false);
  g.touch([], false);
  g.touch(fingers(50), true);
  for (let r = 51; r <= 80; r++) g.touch(fingers(r), false);
  g.touch([], false);
  wait(500);
  assert.equal(g.viewport.zoom.toFixed(2), '1.60');
  assert.deepEqual(events.map(e => e.button ?? e.kind), ['right', 'wheel']);
  assert.ok(events[1].deltaY > 0);
});

test('read only permits zoom and pan but never sends physical or touch input', t => {
  const { g, events, tap, wait } = setup(t);
  tap(center);
  g.mode(true, false, false);
  events.length = 0;
  wait(500);
  g.touch(fingers(10), true);
  g.touch(fingers(90), false);
  g.touch([], false);
  assert.equal(g.viewport.zoom, 4);
  g.touch([center], true);
  g.touch([point(220, 200)], false);
  g.touch([], false);
  assert.ok(g.viewport.panX < 0.5);
  g.mouse(center, 'left', true);
  g.wheel(center, 0, 20);
  assert.equal(g.key(2017, true, false, false, false, false), false);
  assert.deepEqual(events, []);
  tap(center);
  assert.deepEqual(events, ['chrome']);
  g.reset();
  assert.equal(g.viewport.zoom, 1);
});

test('blur cancels delayed taps, held buttons and key repeats and leaves IME input local', t => {
  const { g, events, tap, wait } = setup(t);
  tap(center);
  g.cancel();
  wait(500);
  assert.deepEqual(events, ['release']);
  assert.equal(g.key(2072, true, true, false, false, false), true);
  g.key(2072, true, true, false, false, false);
  g.key(2017, true, true, false, false, false);
  assert.deepEqual(events.slice(1).map(e => e.code), ['ControlLeft', 'KeyA']);
  g.mouse(center, 'right', true);
  g.cancel();
  assert.equal(events.at(-2).action, 'up');
  assert.equal(events.at(-1), 'release');
  const count = events.length;
  g.key(2017, false, false, false, false, false);
  assert.equal(events.length, count);
  g.mode(true, true, true);
  assert.equal(g.key(2017, true, false, false, false, false), false);
});

test('mouse targets and cursor use inverse zoom projections, including out of bounds releases', t => {
  const { g, events } = setup(t);
  g.pinch(center, 2);
  g.mouse(point(100, 200), 'middle', true);
  assert.equal(events.at(-1).x, 0.375);
  assert.deepEqual(g.cursor(), point(100, 200));
  g.mouse(point(100, 410), 'middle', false);
  assert.equal(events.at(-1).action, 'up');
  g.wheel(point(100, 200), 10, -20);
  assert.deepEqual(events.at(-1), { kind: 'wheel', x: 0.375, y: 0.5, deltaX: 10, deltaY: -20 });
  g.remote(1, 1);
  assert.ok(g.cursor().x <= 400);
});

test('direct mode hides an unknown pointer and includes the final lift position in drag release', t => {
  const { g, events } = setup(t, false);
  assert.equal(g.cursor(), null);
  g.touch([center], true);
  g.touch([point(225, 200)], false);
  g.touch([], false, point(340, 200));
  assert.deepEqual(events.at(-1), { kind: 'mouseButton', button: 'left', action: 'up', x: 0.85, y: 0.5 });
  g.reset();
  assert.equal(g.cursor(), null);
});

test('double-tap hold is released when control ends and three fingers toggle chrome without a click', t => {
  const { g, events, tap, wait } = setup(t);
  tap(center);
  wait(100);
  g.touch([center], true);
  wait(230);
  assert.equal(g.dragging, true);
  g.mode(true, false, false);
  g.touch([], false);
  g.touch([...fingers(25), center], true);
  g.touch(fingers(25), false);
  g.touch([], false);
  wait(500);
  assert.deepEqual(events.map(e => e.action ?? e), ['down', 'up', 'release', 'chrome']);
});

test('resizing or cancelling with pending work prevents late input from the old target', t => {
  const { g, events, tap, wait } = setup(t, false);
  tap(center);
  g.layout(500, 400, 1280, 720);
  wait(500);
  g.touch([center], true);
  g.cancel();
  g.touch([point(300, 200)], false);
  g.touch([], false);
  wait(500);
  assert.deepEqual(events, ['release', 'release']);
});

test('direct taps land under the finger before and after the phone turns', t => {
  const { g, events, tap, wait } = setup(t, false);
  // The picture fills the width in portrait and the height in landscape.
  for (const [width, height, finger] of [[360, 800, point(90, 349.375)], [800, 360, point(240, 90)]]) {
    g.layout(width, height, 1920, 1080);
    tap(finger);
    wait(330);
    assert.deepEqual(events.at(-1), { kind: 'mouseButton', action: 'click', button: 'left', x: 0.25, y: 0.25 });
  }
});
