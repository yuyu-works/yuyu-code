import test from 'node:test';
import assert from 'node:assert/strict';
import { RemoteDesktopGestures, showsDesktopPointer } from '../main/ets/state/RemoteDesktopGestures.ts';

const point = (x, y) => ({ x, y });
const center = point(200, 200);
const fingers = (radius, y = 200) => [point(200 - radius, y), point(200 + radius, y)];

function setup(t, pad = true) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const events = [];
  const holds = { count: 0 };
  const g = new RemoteDesktopGestures({
    input: e => events.push(e),
    release: () => events.push('release'),
    toggleChrome: () => events.push('chrome'),
    changed: () => {},
    held: () => { holds.count++; },
  });
  g.layout(400, 400, 1920, 1080);
  g.mode(pad, true, false);
  events.length = 0;
  const tap = p => { g.touch([p], true); g.touch([], false); };
  return { g, events, holds, tap, wait: ms => t.mock.timers.tick(ms) };
}

const names = events => events.map(e => e.action ?? e.kind ?? e);

test('direct input maps the fitted video, ignores the bars and separates taps and holds', t => {
  const { g, events, holds, tap, wait } = setup(t, false);
  // The toolbar stands on the bars, so a tap that misses a button must not hide it.
  tap(point(200, 10));
  wait(330);
  assert.deepEqual(events, []);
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
  assert.equal(holds.count, 1);
});

test('direct touch shows the pointer only for the mouse buttons, while pointer mode and a viewer keep it', () => {
  assert.equal(showsDesktopPointer(false, true, false, false), false);
  assert.equal(showsDesktopPointer(false, true, false, true), true);
  assert.equal(showsDesktopPointer(true, true, false, false), true);
  assert.equal(showsDesktopPointer(false, false, false, false), true);
  assert.equal(showsDesktopPointer(false, false, true, true), false);
});

test('with the mouse buttons shown, direct touch leaves the pointer at the last tap', t => {
  const { g, events, tap, wait } = setup(t, false);
  assert.equal(g.cursor(), null);
  g.mode(false, true, false, true);
  assert.deepEqual(g.cursor(), center);
  tap(point(100, 143.75));
  wait(330);
  assert.deepEqual(g.cursor(), point(100, 143.75));
  events.length = 0;
  g.press('right', true);
  g.press('right', false);
  assert.deepEqual(events, [
    { kind: 'mouseButton', button: 'right', action: 'down', x: 0.25, y: 0.25 },
    { kind: 'mouseButton', button: 'right', action: 'up', x: 0.25, y: 0.25 },
  ]);
});

test('in pointer mode a long press holds the left button until the finger lifts', t => {
  const { g, events, holds, wait } = setup(t);
  g.touch([center], true);
  wait(430);
  assert.equal(holds.count, 1);
  assert.equal(g.dragging, true);
  g.touch([point(260, 200)], false);
  g.touch([], false);
  wait(500);
  assert.deepEqual(names(events), ['down', 'mouseMoveRel', 'up']);
  // A slide that starts at once only moves the pointer.
  events.length = 0;
  g.touch([center], true);
  g.touch([point(150, 200)], false);
  wait(500);
  g.touch([], false);
  wait(500);
  assert.deepEqual(names(events), ['mouseMoveRel']);
});

for (const pad of [true, false]) {
  const mode = pad ? 'pointer mode' : 'direct touch';
  test('holding the on-screen left button drags with another finger in ' + mode, t => {
    const { g, events, wait } = setup(t, pad);
    g.mode(pad, true, false, true);
    g.remote(0.5, 0.5);
    events.length = 0;
    g.press('left', true);
    g.touch([point(100, 200)], true);
    g.touch([point(140, 200)], false);
    g.touch([], false);
    // Lifting the finger to reach further does not drop what is dragged.
    g.touch([point(100, 200)], true);
    g.touch([point(140, 200)], false);
    g.touch([], false);
    wait(500);
    assert.equal(g.dragging, true);
    const move = pad ? 'mouseMoveRel' : 'mouseMove';
    assert.deepEqual(names(events), ['down', move, move]);
    assert.equal(events[0].x, 0.5);
    if (!pad) assert.deepEqual(events.slice(1).map(e => +e.x.toFixed(3)), [0.6, 0.7]);
    g.press('left', false);
    assert.equal(events.at(-1).action, 'up');
    assert.ok(events.at(-1).x > 0.6);
    assert.equal(g.dragging, false);
  });
}

test('a finger already on the picture turns into a drag when the on-screen left button goes down', t => {
  const { g, events, wait } = setup(t, false);
  g.touch([center], true);
  g.press('left', true);
  wait(500);
  g.touch([point(240, 200)], false);
  g.press('left', false);
  g.touch([], false);
  wait(500);
  assert.deepEqual(names(events), ['down', 'mouseMove', 'up']);
  // The button takes over a drag the finger began, and lets go of it.
  events.length = 0;
  g.touch([center], true);
  g.touch([point(240, 200)], false);
  g.press('left', true);
  g.touch([], false);
  assert.equal(g.dragging, true);
  g.press('left', false);
  assert.deepEqual(names(events), ['mouseMove', 'down', 'mouseMove', 'up']);
});

test('the on-screen left button clicks once, twice as a double click, and holds when kept down', t => {
  const { g, events, wait } = setup(t);
  const press = ms => { g.press('left', true); wait(ms); g.press('left', false); };
  press(80);
  wait(300);
  assert.deepEqual(names(events), ['click']);
  events.length = 0;
  press(80);
  wait(120);
  press(80);
  wait(500);
  assert.deepEqual(names(events), ['doubleClick']);
  events.length = 0;
  press(400);
  assert.deepEqual(names(events), ['down', 'up']);
  // A click, then a drag from the same place.
  events.length = 0;
  press(80);
  g.press('left', true);
  g.touch([center], true);
  g.touch([point(240, 200)], false);
  g.press('left', false);
  g.touch([], false);
  wait(500);
  assert.deepEqual(names(events), ['click', 'down', 'mouseMoveRel', 'up']);
});

test('a waiting tap goes out before another button, the keyboard or a tap by the on-screen button', t => {
  const { g, events, tap, wait } = setup(t, false);
  tap(point(100, 143.75));
  g.press('middle', true);
  g.press('middle', false);
  assert.deepEqual(names(events), ['mouseMove', 'click', 'down', 'up']);
  assert.equal(events[2].x, 0.25);
  events.length = 0;
  tap(center);
  g.press('left', true);
  g.press('left', false);
  wait(300);
  assert.deepEqual(names(events), ['mouseMove', 'click', 'click']);
  events.length = 0;
  tap(center);
  g.mode(false, true, true);
  assert.deepEqual(names(events), ['mouseMove', 'click', 'release']);
});

test('losing control lets go of the on-screen buttons and ignores the late lift', t => {
  const { g, events, wait } = setup(t);
  g.press('left', true);
  wait(300);
  g.press('right', true);
  g.mode(true, false, false);
  g.press('left', false);
  g.press('right', false);
  g.press('left', true);
  g.scroll(30);
  wait(500);
  assert.deepEqual(names(events), ['down', 'down', 'up', 'up', 'release']);
});

test('the on-screen wheel scrolls at the pointer in both modes', t => {
  const { g, events } = setup(t);
  g.remote(0.25, 0.75);
  g.scroll(-30);
  g.mode(false, true, false, true);
  events.length = 0;
  g.scroll(40);
  assert.deepEqual(events, [{ kind: 'wheel', deltaX: 0, deltaY: 40, x: 0.25, y: 0.75 }]);
});

test('touches land where the picture is after it moved up for the keyboard', t => {
  const { g, events, tap, wait } = setup(t, false);
  g.mode(false, true, true, true);
  events.length = 0;
  g.lift = 50;
  tap(point(100, 93.75));
  wait(330);
  assert.deepEqual(events.at(-1), { kind: 'mouseButton', action: 'click', button: 'left', x: 0.25, y: 0.25 });
  // The pointer moves with the picture, so its place in it stays the same.
  assert.deepEqual(g.cursor(), point(100, 143.75));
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

test('the page follows two fingers, at the pointer or where they are with direct touch', t => {
  const { g, events } = setup(t);
  const scroll = (from, to) => {
    events.length = 0;
    g.touch(fingers(30, from), true);
    g.touch(fingers(30, to), false);
    g.touch([], false);
  };
  g.remote(0.125, 0.75);
  // Up shows what is further down, which a wheel counts as positive.
  scroll(240, 200);
  assert.deepEqual(events, [{ kind: 'wheel', deltaX: 0, deltaY: 54, x: 0.125, y: 0.75 }]);
  g.mode(false, true, false);
  scroll(160, 200);
  assert.deepEqual(events, [{ kind: 'wheel', deltaX: 0, deltaY: -54, x: 0.5, y: 0.5 }]);
});

test('the keyboard moves the picture up for the pointer, but not under the finger that points at it', t => {
  const { g } = setup(t);
  const shown = () => g.cursor().y - g.lift;
  // The keyboard leaves 200 of 400, and its row of keys takes 56 of those.
  g.remote(0.5, 0);
  g.raise(200);
  assert.equal(g.lift, 0);
  g.remote(0.5, 0.75);
  g.raise(200);
  assert.equal(shown(), 96);
  g.mode(false, true, true);
  const { lift } = g;
  g.touch([point(200, 40)], true);
  g.touch([point(200, 90)], false);
  g.raise(200);
  assert.equal(g.lift, lift);
  assert.equal(shown(), 90);
  g.touch([], false);
  g.raise(200);
  assert.equal(shown(), 96);
});

test('a zoomed picture stays above the keyboard at the pointer too', t => {
  const { g } = setup(t);
  g.pinch(center, 2);
  g.remote(0.5, 1);
  g.raise(200);
  assert.equal(g.cursor().y - g.lift, 120);
});

test('a zoomed picture fills the screen, and each of its edges can be moved clear of what covers it', t => {
  const { g, events, tap, wait } = setup(t, false);
  g.layout(400, 400, 1920, 1080, { x: 0, y: 40, width: 400, height: 300 });
  assert.deepEqual(g.zoomed(), { x: 0, y: 87.5, width: 400, height: 225 });
  g.pinch(center, 2);
  // On what was a black bar.
  tap(point(200, 60));
  wait(330);
  const { x, y } = events.at(-1);
  assert.deepEqual([x, y.toFixed(4)], [0.5, '0.1889']);
  const edges = to => {
    g.touch(fingers(30), true);
    g.touch(fingers(30, to), false);
    g.touch([], false);
    const picture = g.zoomed();
    return [picture.y, picture.y + picture.height].map(Math.round);
  };
  assert.deepEqual(edges(900), [40, 490]);
  assert.deepEqual(edges(-900), [-110, 340]);
  // The pointer moves the picture out from under the toolbar.
  g.mode(true, true, false);
  g.remote(0.5, 0);
  assert.equal(Math.round(g.cursor().y), 40);
  g.remote(0.5, 1);
  assert.equal(Math.round(g.cursor().y), 340);
});

test('turning the phone keeps the pointer of a zoomed picture in sight', t => {
  const { g } = setup(t);
  g.layout(400, 800, 1920, 1080);
  g.pinch(point(200, 400), 4);
  g.remote(0.5, 0.2);
  assert.ok(g.cursor());
  g.layout(800, 400, 1920, 1080);
  assert.ok(g.cursor());
});

test('a new size of the window that changes nothing here leaves a drag alone', t => {
  const { g, events } = setup(t);
  g.mouse(center, 'left', true);
  g.layout(400, 400, 1920, 1080);
  assert.equal(g.dragging, true);
  g.layout(400, 300, 1920, 1080);
  assert.equal(g.dragging, false);
  assert.deepEqual(names(events), ['mouseMove', 'down', 'up', 'release']);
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
  assert.ok(events[1].deltaY < 0);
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
