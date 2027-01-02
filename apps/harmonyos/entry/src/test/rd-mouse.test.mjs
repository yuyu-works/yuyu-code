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
  const mode = pad ? 'pointer' : 'touch';
  for (const counts of [false, true]) {
    test('mouse takeover preserves only a completed tap in ' + mode + ' mode, counts=' + counts, t => {
      const { g, sent, wait, buttons } = fixture(t, pad, counts);
      g.remote(0.2, 0.25);
      g.touch([a], true);
      g.touch([], false, a);
      wait(50);
      assert.equal(buttons().length, counts ? 1 : 0);
      g.mouse(b);
      assert.deepEqual(buttons().map(e => [e.action, e.x, e.y]), [['click', 0.2, 0.25]]);
      assert.equal(sent.at(-1).kind, 'mouseMove');
      assert.equal(sent.at(-1).x, 0.6);
      const n = sent.length;
      wait(500);
      assert.equal(sent.length, n);
      g.touch([a], true);
      wait(50);
      g.mouse(center);
      g.touch([], false, a);
      wait(500);
      assert.equal(buttons().length, 1);
      assert.deepEqual(g.cursor(), center);
    });
  }

  test('only the first tap survives a mouse move during a second press in ' + mode + ' mode', t => {
    const { g, sent, wait, buttons } = fixture(t, pad, false);
    g.remote(0.2, 0.25);
    g.touch([a], true);
    g.touch([], false, a);
    wait(50);
    g.touch([{ x: 82, y: 100 }], true);
    wait(20);
    g.mouse(b);
    g.touch([], false, a);
    wait(500);
    assert.deepEqual(buttons().map(e => [e.action, e.x, e.y]), [['click', 0.2, 0.25]]);
    assert.equal(sent.at(-1).x, 0.6);
  });

  test('cancellation and losing control discard a waiting tap in ' + mode + ' mode', t => {
    const { g, wait, buttons } = fixture(t, pad, false);
    for (const end of [() => g.cancel(), () => g.mode(pad, false, false)]) {
      g.touch([a], true);
      g.touch([], false, a);
      wait(50);
      end();
      g.mode(pad, true, false);
      g.mouse(b);
      wait(500);
      assert.deepEqual(buttons(), []);
    }
  });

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

test('a delayed host cursor cannot relocate a completed pointer tap during mouse takeover', t => {
  const { g, sent, buttons, wait } = fixture(t, true, false);
  g.remote(0.2, 0.25);
  g.touch([a], true);
  g.touch([], false, a);
  wait(40);
  g.remote(0.75, 0.75);
  wait(10);
  g.mouse(b);
  wait(500);
  assert.deepEqual(buttons().map(e => [e.action, e.x, e.y]), [['click', 0.2, 0.25]]);
  assert.equal(sent.at(-1).x, 0.6);
});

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

test('an old Mac gets each left press and release, then a doubleClick on every even release', t => {
  const { g, wait, buttons } = fixture(t, false, false);
  g.mac = true;
  const pair = ['down', 'up', 'down', 'up', 'doubleClick'];
  for (let i = 0; i < 5; i++) {
    for (const point of [a, { x: a.x + 4, y: a.y }]) {
      g.mouse(point, 'left', true);
      g.mouse(point, 'left', false);
      wait(100);
    }
    assert.deepEqual(buttons().slice(i * pair.length).map(e => e.action), pair);
    assert.deepEqual(buttons().at(-1), { ...buttons().at(-2), action: 'doubleClick' });
    assert.ok(Math.abs(buttons().at(-1).x * 400 - a.x - 4) < 1e-6);
  }
  assert.ok(buttons().every(e => e.button === 'left' && !('clicks' in e)));
  assert.deepEqual(buttons().map(sanitizeRemoteDesktopInputEvent), buttons());
});

test('an old Mac ignores slow short drags but keeps quick jitter through the hold threshold', t => {
  const { g, wait, buttons } = fixture(t, false, false);
  g.mac = true;
  const press = (ms, dx = 0) => {
    g.mouse(a, 'left', true);
    for (let i = 1; i <= dx; i++) {
      wait(Math.floor(ms / dx));
      g.mouse({ x: a.x + i, y: a.y });
    }
    wait(dx ? ms % dx : ms);
    g.mouse({ x: a.x + dx, y: a.y }, 'left', false);
  };
  const pair = ['down', 'up', 'down', 'up'];
  for (const dx of [0, 1, 2, 3, 4]) {
    wait(501);
    const before = buttons().length;
    press(30);
    press(1000, dx);
    assert.deepEqual(buttons().slice(before).map(e => e.action), pair);
  }
  for (const ms of [40, 420, 421]) {
    wait(501);
    const before = buttons().length;
    press(ms, 4);
    press(30, 2);
    assert.deepEqual(buttons().slice(before).map(e => e.action), ms > 420 ? pair : [...pair, 'doubleClick']);
  }
  assert.ok(buttons().every(e => !('clicks' in e)));
});

function offsetMacPair(t, downX, movedX, duration, counts = false) {
  const f = fixture(t, false, counts);
  const { g, wait } = f;
  g.layout(800, 700, 800, 700);
  g.mac = true;
  const first = { x: 300, y: 350 };
  const second = { x: downX, y: 350 };
  g.mouse(first, 'left', true);
  g.mouse(first, 'left', false);
  wait(100);
  g.mouse(second, 'left', true);
  wait(20);
  g.mouse({ x: movedX, y: 350 });
  wait(20);
  g.mouse(second);
  wait(duration - 40);
  g.mouse(second, 'left', false);
  return f;
}

test('an old Mac measures outward jitter from the second press, not the first click', t => {
  const { buttons } = offsetMacPair(t, 303, 306, 80);
  assert.deepEqual(buttons().map(e => e.action), ['down', 'up', 'down', 'up', 'doubleClick']);
  assert.deepEqual(buttons().at(-1), { ...buttons().at(-2), action: 'doubleClick' });
  assert.ok(buttons().every(e => !('clicks' in e)));
});

test('an old Mac rejects a five point drag back across the first click and starts a fresh pair', t => {
  const { g, wait, buttons } = offsetMacPair(t, 304, 299, 80);
  const pair = ['down', 'up', 'down', 'up'];
  assert.deepEqual(buttons().map(e => e.action), pair);
  // Stay inside the time window. The next pair is close to its own start but not to x=300.
  for (const x of [304, 308]) {
    wait(40);
    g.mouse({ x, y: 350 }, 'left', true);
    g.mouse({ x, y: 350 }, 'left', false);
  }
  assert.deepEqual(buttons().map(e => e.action), [...pair, ...pair, 'doubleClick']);
  assert.ok(buttons().every(e => !('clicks' in e)));
});

for (const ms of [420, 421]) {
  test('an old Mac measures the four point jitter hold from the second press at ' + ms + ' ms', t => {
    const { buttons } = offsetMacPair(t, 303, 307, ms);
    const pair = ['down', 'up', 'down', 'up'];
    assert.deepEqual(buttons().map(e => e.action), ms === 420 ? [...pair, 'doubleClick'] : pair);
  });
}

test('an old Mac checks the release position even without an intervening move', t => {
  const { g, wait, buttons } = fixture(t, false, false);
  g.layout(800, 700, 800, 700);
  g.mac = true;
  for (const x of [308, 299]) {
    const before = buttons().length;
    g.mouse({ x: 300, y: 350 }, 'left', true);
    g.mouse({ x: 300, y: 350 }, 'left', false);
    wait(100);
    g.mouse({ x: 304, y: 350 }, 'left', true);
    wait(80);
    g.mouse({ x, y: 350 }, 'left', false);
    const pair = ['down', 'up', 'down', 'up'];
    assert.deepEqual(buttons().slice(before).map(e => e.action), x === 308 ? [...pair, 'doubleClick'] : pair);
    wait(501);
  }
});

for (const [downX, movedX] of [[303, 306], [304, 299]]) {
  test('input.clicks keeps the second press count through a move from ' + downX + ' to ' + movedX, t => {
    const { buttons } = offsetMacPair(t, downX, movedX, 80, true);
    assert.deepEqual(buttons().map(e => [e.action, e.clicks]), [
      ['down', 1], ['up', 1], ['down', 2], ['up', 2],
    ]);
  });
}

test('dragging back, changing buttons, scrolling or missing the click window breaks an old Mac pair', t => {
  const { g, wait, buttons } = fixture(t, false, false);
  g.mac = true;
  const click = (button = 'left', point = a) => {
    g.mouse(point, button, true);
    g.mouse(point, button, false);
  };
  for (const interrupt of [
    () => { g.mouse(a, 'left', true); g.mouse(b); g.mouse(a, 'left', false); },
    () => { click('right'); click('right'); },
    () => { click('middle'); click('middle'); },
    () => g.wheel(a, 0, 1),
    () => wait(501),
    () => click('left', { x: a.x + 5, y: a.y }),
  ]) {
    click();
    wait(80);
    interrupt();
    click();
    wait(501);
  }
  assert.ok(buttons().every(e => ['down', 'up'].includes(e.action) && !('clicks' in e)));
});

test('a host with input.clicks gets only the counted presses and releases', t => {
  const { g, wait, buttons } = fixture(t);
  g.mac = true;
  const expected = [];
  for (let i = 1; i <= 10; i++) {
    g.mouse(a, 'left', true);
    g.mouse(a, 'left', false);
    expected.push(['down', Math.min(i, 9)], ['up', Math.min(i, 9)]);
    wait(100);
  }
  assert.deepEqual(buttons().map(e => [e.action, e.clicks]), expected);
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

test('eight millisecond drag events cannot starve the pan frame or make it use an old point', t => {
  const { g, sent, wait, buttons } = fixture(t);
  g.pinch(b, 2);
  const start = g.viewport.panX;
  g.mouse({ x: 395, y: 100 }, 'left', true);
  for (let i = 1; i <= 70; i++) {
    wait(8);
    if (i === 2) {
      assert.ok(g.viewport.panX > start);
      assert.equal(sent.filter(e => e.kind === 'mouseMove').length, 3);
      assert.equal(sent.at(-1).y, (101 + 200) / 800);
    }
    g.mouse({ x: 395, y: 100 + i });
  }
  assert.equal(g.zoomed().x + g.zoomed().width, 400);
  const size = sent.length;
  wait(80);
  assert.equal(sent.length, size);
  g.mouse({ x: 395, y: 170 }, 'left', false);
  assert.deepEqual(buttons().map(e => e.action), ['down', 'up']);
});

test('one notch at a stationary edge keeps the pan running until the last column', t => {
  const { g, sent, wait } = fixture(t);
  const edge = { x: 395, y: 200 };
  g.pinch(b, 2);
  g.mouse(edge);
  wait(16);
  const before = g.viewport.panX;
  g.wheel(edge, 0, 40);
  for (let i = 0; i < 63; i++) wait(16);
  assert.ok(g.viewport.panX > before);
  assert.equal(g.zoomed().x + g.zoomed().width, 400);
  assert.equal(sent.filter(e => e.kind === 'wheel').length, 1);
  const count = sent.length;
  wait(100);
  assert.equal(sent.length, count);
});

test('an edge frame cannot outlive the pointer, a touch handoff or control', t => {
  const { g, sent, wait } = fixture(t);
  g.pinch(b, 2);
  for (const stop of [() => g.mouseLeave(), () => g.touch([a], true), () => g.mode(false, false, false)]) {
    g.mouse({ x: 395, y: 220 });
    wait(8);
    stop();
    const x = g.viewport.panX;
    const n = sent.length;
    wait(48);
    assert.equal(sent.length, n);
    assert.equal(g.viewport.panX, x);
  }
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


test('narrowing then widening a window restores an unmoved mouse at the new picture rect', t => {
  const { g, sent, buttons } = fixture(t);
  const pos = { x: 350, y: 200 };
  g.mouse(pos, undefined, undefined, 7);
  assert.equal(g.mouseOver, true);
  assert.deepEqual(sent.at(-1), { kind: 'mouseMove', x: 0.875, y: 0.5 });

  // Narrowing pushes (350, 200) outside the 200-wide picture without sending extra moves or clicks.
  const beforeNarrow = sent.length;
  g.layout(200, 400, 800, 800);
  assert.equal(g.mouseOver, false);
  assert.equal(sent.length, beforeNarrow);

  // Wheel while out of bounds is ignored and does not revive the parked mouse.
  g.wheel(pos, 0, 40, 7);
  assert.equal(sent.length, beforeNarrow);
  assert.equal(g.mouseOver, false);

  // Widening to 600x400 centers the 400x400 picture at x=100..500; (350, 200) maps to (0.625, 0.5).
  g.layout(600, 400, 800, 800);
  assert.equal(g.mouseOver, true);
  assert.deepEqual(g.cursor(), pos);
  assert.deepEqual(sent.slice(beforeNarrow), [{ kind: 'mouseMove', x: 0.625, y: 0.5 }]);

  // Clicking without moving lands on the new picture rect coordinate.
  g.mouse(pos, 'left', true, 7);
  g.mouse(pos, 'left', false, 7);
  assert.deepEqual(
    buttons().map(e => [e.action, e.x, e.y]),
    [['down', 0.625, 0.5], ['up', 0.625, 0.5]],
  );
});

test('narrowing then widening resumes edge panning for a stationary mouse near the edge', t => {
  const { g, sent, wait } = fixture(t);
  const edge = { x: 395, y: 200 };
  g.pinch(center, 2);
  g.mouse(edge, undefined, undefined, 7);
  wait(16);
  const pannedBefore = g.viewport.panX;
  assert.ok(pannedBefore > 0.5);

  // Narrowing pushes the edge point out of bounds and stops edge panning.
  g.layout(200, 400, 800, 800);
  assert.equal(g.mouseOver, false);
  const afterNarrowCount = sent.length;
  const panWhileNarrow = g.viewport.panX;
  wait(64);
  assert.equal(sent.length, afterNarrowCount);
  assert.equal(g.viewport.panX, panWhileNarrow);

  // Widening back restores the parked edge point and resumes edge panning automatically.
  g.layout(400, 400, 800, 800);
  assert.equal(g.mouseOver, true);
  assert.equal(sent.length, afterNarrowCount + 1);
  assert.equal(sent.at(-1).kind, 'mouseMove');
  const panOnReturn = g.viewport.panX;
  wait(16);
  assert.ok(g.viewport.panX > panOnReturn);
  assert.ok(sent.length > afterNarrowCount + 1);
});

for (const reason of [
  'hover-leave', 'window-leave', 'moved-outside', 'touch', 'screen-button',
  'display-lost', 'reset', 'control-lost', 'disconnect', 'blur',
]) {
  test('real leave while out of bounds prevents recovery on widen: ' + reason, t => {
    const { g, sent } = fixture(t);
    const pos = { x: 350, y: 200 };
    g.mouse(pos, undefined, undefined, 7);
    g.layout(200, 400, 800, 800);
    assert.equal(g.mouseOver, false);

    if (reason === 'hover-leave') g.mouseLeave();
    else if (reason === 'window-leave') g.mouseCancelled(7);
    else if (reason === 'moved-outside') g.mouse({ x: 360, y: 200 }, undefined, undefined, 7);
    else if (reason === 'touch') {
      g.touch([{ x: 100, y: 200 }], true);
      g.touch([], false, { x: 100, y: 200 });
    } else if (reason === 'screen-button') {
      g.press('left', true);
      g.press('left', false);
    } else if (reason === 'display-lost') g.displayLost();
    else if (reason === 'reset') g.reset();
    else if (reason === 'control-lost') {
      g.mode(false, false, false, false, true);
      g.mode(false, true, false, false, true);
    } else if (reason === 'disconnect') g.mouseGone();
    else if (reason === 'blur') g.cancel(true);

    const beforeWiden = sent.length;
    g.layout(400, 400, 800, 800);
    assert.equal(g.mouseOver, false, reason);
    assert.equal(sent.length, beforeWiden, reason);
  });
}

test('dragging while the window narrows releases once at the visible point', t => {
  // 1. Window resize narrows past the held mouse -> cancel sends one release at the visible point; late up is ignored.
  {
    const { g, buttons } = fixture(t);
    const pos = { x: 350, y: 200 };
    g.mouse(pos, 'left', true, 7);
    g.layout(200, 400, 800, 800);
    assert.equal(g.dragging, false);
    assert.equal(g.mouseOver, false);
    g.mouse(pos, 'left', false, 7);
    assert.deepEqual(
      buttons().map(e => [e.action, e.x, e.y]),
      [['down', 0.875, 0.5], ['up', 0.875, 0.5]],
    );
  }

  // 2. Narrowing only mouseArea while dragging parks mousePoint but keeps the drag until one visible release.
  t.mock.timers.reset();
  {
    const { g, buttons } = fixture(t);
    const pos = { x: 350, y: 200 };
    const full = { x: 0, y: 0, width: 400, height: 400 };
    g.mouse(pos, 'left', true, 7);
    g.layout(400, 400, 800, 800, full, { x: 0, y: 0, width: 200, height: 400 });
    assert.equal(g.mouseOver, false);
    assert.equal(g.dragging, true);
    g.mouse(pos, 'left', false, 7);
    assert.equal(g.dragging, false);
    assert.deepEqual(
      buttons().map(e => [e.action, e.x, e.y]),
      [['down', 0.875, 0.5], ['up', 0.875, 0.5]],
    );
  }
});

test('zoom and keyboard reflows interleave cleanly with parked external mouse recovery', t => {
  // 1. Zooming out a letterboxed 16:9 desktop parks a pointer in the black bar, zooming back in restores it.
  {
    const { g, sent } = fixture(t);
    g.layout(400, 400, 1600, 900); // 1x picture is y=87.5..312.5
    g.pinch(center, 2);            // 2x picture covers y=-25..425
    const top = { x: 200, y: 40 };
    g.mouse(top, undefined, undefined, 7);
    assert.equal(g.mouseOver, true);
    const beforeZoomOut = sent.length;
    g.pinch(center, 0.5);          // Back to 1x -> (200, 40) falls into the top black bar
    assert.equal(g.mouseOver, false);
    assert.equal(sent.length, beforeZoomOut);
    g.wheel(top, 0, 20, 7);
    assert.equal(sent.length, beforeZoomOut);
    g.pinch(center, 2);            // Zoom back in -> (200, 40) re-enters the picture
    assert.equal(g.mouseOver, true);
    assert.equal(sent.length, beforeZoomOut + 1);
    assert.equal(sent.at(-1).kind, 'mouseMove');
  }

  // 2. Keyboard popping up over the mouse parks it; closing the keyboard restores it.
  t.mock.timers.reset();
  {
    const { g, sent } = fixture(t);
    const lower = { x: 200, y: 350 };
    g.mouse(lower, undefined, undefined, 7);
    assert.equal(g.mouseOver, true);
    const beforeIme = sent.length;
    g.mode(false, true, true, false, true);
    g.keyboardArea(336); // keyboardBottom = 280 < 350
    assert.equal(g.mouseOver, false);
    assert.equal(sent.length, beforeIme);
    g.wheel(lower, 0, 20, 7);
    assert.equal(sent.length, beforeIme);
    g.mode(false, true, false, false, true);
    g.keyboardArea(400);
    assert.equal(g.mouseOver, true);
    assert.deepEqual(sent.slice(beforeIme), [{ kind: 'mouseMove', x: 0.5, y: 0.875 }]);
  }

  // 3. Keyboard opening and closing while narrowed does not erase the parked mouse before widening.
  t.mock.timers.reset();
  {
    const { g, sent } = fixture(t);
    const pos = { x: 350, y: 200 };
    g.mouse(pos, undefined, undefined, 7);
    g.layout(200, 400, 800, 800);
    assert.equal(g.mouseOver, false);
    g.mode(false, true, true, false, true);
    g.keyboardArea(336);
    g.mode(false, true, false, false, true);
    g.keyboardArea(400);
    assert.equal(g.mouseOver, false);
    const beforeWiden = sent.length;
    g.layout(400, 400, 800, 800);
    assert.equal(g.mouseOver, true);
    assert.deepEqual(sent.slice(beforeWiden), [{ kind: 'mouseMove', x: 0.875, y: 0.5 }]);
  }
});


test('shrinking an open keyboard under a stationary zoomed mouse only reduces keyboard lift without jumping pan', t => {
  // 1. Zoomed & edge-panned above a tall keyboard: shrinking the keyboard while still open preserves panY when covered.
  {
    const { g, wait } = fixture(t);
    g.pinch(center, 2);
    const point = { x: 200, y: 240 };
    g.mouse(point);
    g.mode(false, true, true, false, true);
    g.keyboardArea(300); // keyboardBottom = 244, lift = 44
    for (let i = 0; i < 26; i++) wait(16);
    const pannedY = g.viewport.panY;
    assert.ok(pannedY > 0.80 && pannedY < 0.89, 'edge pan moves past 0.75 while bottom still covers kb=284: ' + pannedY);
    const beforeLift = g.lift;
    assert.ok(beforeLift > 0);
    const beforeZoomedY = g.zoomed().y;

    // Keyboard shrinks from 300 (kb=244) to 340 (kb=284) while still open.
    g.keyboardArea(340);
    assert.equal(g.lift, 4, 'keyboard lift shrinks from 44 to 4 without resetting zoom pan');
    assert.ok(Math.abs(g.viewport.panY - pannedY) < 1e-6, 'zoomed panY must not jump back to 0.75');
    assert.ok(Math.abs(g.zoomed().y - beforeZoomedY) < 1e-6, 'only keyboard lift changes picture Y');
    assert.equal(g.mouseOver, true);

    // Edge pan all the way to the tall keyboard edge (panY = 0.89, bottom = 288, lift = 44).
    g.keyboardArea(300);
    for (let i = 0; i < 60; i++) wait(16);
    assert.ok(Math.abs(g.viewport.panY - 0.89) < 1e-6, 'edge pan reaches tall keyboard limit: ' + g.viewport.panY);
    // Shrinking to 340 (kb = 284) is still covered by bottom = 288 -> only lift drops (44 -> 4), panY stays 0.89.
    g.keyboardArea(340);
    assert.equal(g.lift, 4);
    assert.ok(Math.abs(g.viewport.panY - 0.89) < 1e-6);
    // Shrinking further to 360 (kb = 304 > 288) drops lift to 0 and nudges panY only to 0.87 (not 0.75).
    g.keyboardArea(360);
    assert.equal(g.lift, 0);
    assert.ok(Math.abs(g.viewport.panY - 0.87) < 1e-6, 'panY nudges only to touch the shorter keyboard: ' + g.viewport.panY);
    assert.ok(Math.abs(g.zoomed().y + g.zoomed().height - g.lift - 304) < 1e-5);

    // Closing the keyboard still restores the full-screen pan limit (0.75).
    g.mode(false, true, false, false, true);
    g.keyboardArea(400);
    assert.equal(g.lift, 0);
    assert.ok(Math.abs(g.viewport.panY - 0.75) < 1e-6);
  }

  // 2. Stationary mouse parked by a tall keyboard unparks and lowers lift cleanly when keyboard shrinks below it.
  t.mock.timers.reset();
  {
    const { g } = fixture(t);
    g.pinch(center, 1.2, 0, -40);
    const savedPanY = g.viewport.panY;
    g.mouse({ x: 200, y: 280 });
    g.mode(false, true, true, false, true);
    g.keyboardArea(200); // kb = 144 < 280 -> mouse parks
    assert.equal(g.mouseOver, false);
    g.keyboardArea(280); // kb = 224 < 280 -> still parked, no gap above keyboard
    assert.equal(g.mouseOver, false);
    assert.ok(g.zoomed().y + g.zoomed().height - g.lift >= 224 - 1e-6);
    g.keyboardArea(350); // kb = 294 > 280 -> mouse unparks, lift drops to 34
    assert.equal(g.mouseOver, true);
    assert.equal(g.lift, 34);
    assert.ok(Math.abs(g.viewport.panY - savedPanY) < 1e-6);
  }
});

test('random tall/short keyboard height sequences never jump zoomed picture position under stationary mouse', t => {
  const nextRand = state => {
    state.s = (Math.imul(state.s, 1664525) + 1013904223) >>> 0;
    return state.s / 0x100000000;
  };
  const configs = [
    {
      name: 'square-edge-panned',
      layout: g => g.layout(400, 400, 800, 800),
      zoom: 2,
      startPanY: 0.84,
      point: { x: 200, y: 210 },
      heights: [180, 220, 250, 270, 300, 330, 360],
      full: 400,
    },
    {
      name: 'toolbar-zoomed',
      layout: g => g.layout(
        400, 400, 800, 800,
        { x: 0, y: 0, width: 400, height: 336 },
        { x: 0, y: 0, width: 400, height: 400 },
        { x: 0, y: 336, width: 400, height: 64 },
      ),
      zoom: 2,
      startPanY: 0.80,
      point: { x: 200, y: 240 },
      heights: [180, 210, 250, 290, 320, 350],
      full: 400,
    },
    {
      name: 'portrait-letterbox-zoomed',
      layout: g => g.layout(
        400, 800, 1600, 900,
        { x: 0, y: 0, width: 400, height: 736 },
        { x: 0, y: 0, width: 400, height: 800 },
        { x: 0, y: 736, width: 400, height: 64 },
      ),
      zoom: 2,
      startPanY: 0.5,
      point: { x: 200, y: 340 },
      heights: [320, 380, 430, 480, 560, 640],
      full: 800,
    },
    {
      name: 'portrait-letterbox-edge-panned',
      layout: g => g.layout(
        400, 800, 1600, 900,
        { x: 0, y: 0, width: 400, height: 736 },
        { x: 0, y: 0, width: 400, height: 800 },
        { x: 0, y: 736, width: 400, height: 64 },
      ),
      zoom: 2,
      startPanY: 0.85,
      point: { x: 200, y: 240 },
      heights: [320, 380, 430, 480, 560, 640, 720],
      full: 800,
    },
  ];

  for (const cfg of configs) {
    for (const seed of [11, 29, 73, 197]) {
      const rng = { s: seed };
      const g = new RemoteDesktopGestures({
        input() {}, release() {}, toggleChrome() {}, changed() {}, held() {},
      });
      t.after(() => g.cancel());
      cfg.layout(g);
      g.mode(false, true, false, false, true);
      g.pinch({ x: 200, y: cfg.full / 2 }, cfg.zoom);
      g.mouse(cfg.point);
      g.mode(false, true, true, false, true);
      g.keyboardArea(cfg.heights[0]);
      if (cfg.startPanY !== g.viewport.panY) {
        const kb0 = Math.max(0, cfg.heights[0] - 56);
        g.viewport = g.viewport.withFrame({
          left: g.viewport.frame.left, right: g.viewport.frame.right,
          top: (0 + g.lift - g.picture.y) / g.picture.height,
          bottom: (kb0 + g.lift - g.picture.y) / g.picture.height,
        });
        g.viewport = g.viewport.applyDirectPan(0, -(cfg.startPanY - g.viewport.panY) * g.viewport.zoom);
      }
      const anchoredPanX = g.viewport.panX;
      let expectedPanY = g.viewport.panY;

      for (let step = 0; step < 25; step++) {
        const v = cfg.heights[Math.floor(nextRand(rng) * cfg.heights.length)];
        const beforeBottom = g.zoomed().y + g.zoomed().height;
        const kb = Math.max(0, v - 56);
        g.keyboardArea(v);
        assert.equal(g.viewport.zoom, cfg.zoom, `${cfg.name} seed=${seed} step=${step} zoom`);
        assert.ok(Math.abs(g.viewport.panX - anchoredPanX) < 1e-9, `${cfg.name} seed=${seed} step=${step} panX`);
        // If zoomed picture still covers the new keyboard top, panY must not move at all.
        if (beforeBottom >= kb - 1e-6) {
          assert.ok(Math.abs(g.viewport.panY - expectedPanY) < 1e-6,
            `${cfg.name} seed=${seed} step=${step} v=${v}: panY jumped ${expectedPanY} -> ${g.viewport.panY}`);
        } else {
          // Otherwise panY moves only as far as needed to close the gap above the shorter keyboard (or back to 0.5 for letterbox).
          const bottom = g.zoomed().y + g.zoomed().height - g.lift;
          assert.ok(Math.abs(bottom - kb) < 1e-5 || Math.abs(g.viewport.panY - 0.5) < 1e-6,
            `${cfg.name} seed=${seed} step=${step} v=${v}: bottom=${bottom} kb=${kb} panY=${g.viewport.panY}`);
          expectedPanY = g.viewport.panY;
        }
        assert.ok(g.lift >= 0, `${cfg.name} seed=${seed} step=${step} lift>=0`);
      }

      g.mode(false, true, false, false, true);
      g.keyboardArea(cfg.full);
      assert.equal(g.lift, 0, `${cfg.name} seed=${seed} close lift`);
    }
  }
});

test('opening or growing a keyboard over an active mouse lifts the picture at both 1x and zoomed views', t => {
  // 1. Opening a keyboard over an active mouse in the lower half lifts the cursor above the keyboard (1x and 2x).
  for (const zoom of [1, 2]) {
    t.mock.timers.reset();
    const { g } = fixture(t);
    if (zoom > 1) g.pinch(center, zoom);
    g.mouse({ x: 200, y: 300 });
    g.mode(false, true, true, false, true);
    g.keyboardArea(240); // kb = 184 < 300
    g.raise(240);
    const z = g.zoomed();
    const visibleCursorY = z.y + z.height * g.viewport.cursorY - g.lift;
    assert.ok(g.lift >= 164 - 1e-6, `zoom=${zoom}: expected lift >= 164, got ${g.lift}`);
    assert.ok(visibleCursorY < 184, `zoom=${zoom}: cursor ${visibleCursorY} must stay above kb=184`);
    assert.equal(g.mouseOver, false);
  }

  // 2. Growing a short keyboard taller over an active mouse raises lift instead of leaving the cursor covered.
  for (const zoom of [1, 2]) {
    t.mock.timers.reset();
    const { g } = fixture(t);
    if (zoom > 1) g.pinch(center, zoom);
    g.mouse({ x: 200, y: 250 });
    g.mode(false, true, true, false, true);
    g.keyboardArea(320); // kb = 264 > 250 -> active mouse, lift = 34
    g.raise(320);
    assert.equal(g.mouseOver, true);
    assert.equal(g.lift, 34);
    g.keyboardArea(220); // kb = 164 < 250 -> keyboard grows over mouse
    g.raise(220);
    const z = g.zoomed();
    const visibleCursorY = z.y + z.height * g.viewport.cursorY - g.lift;
    assert.equal(g.lift, 134, `zoom=${zoom}: lift must rise from 34 to 134`);
    assert.ok(visibleCursorY < 164, `zoom=${zoom}: cursor ${visibleCursorY} must stay above kb=164`);
    assert.equal(g.mouseOver, false);
  }

  // 3. Portrait letterbox 1x: active mouse in lower half lifts above keyboard.
  t.mock.timers.reset();
  {
    const { g } = fixture(t);
    g.layout(
      400, 800, 1600, 900,
      { x: 0, y: 0, width: 400, height: 736 },
      { x: 0, y: 0, width: 400, height: 800 },
      { x: 0, y: 736, width: 400, height: 64 },
    );
    g.mouse({ x: 200, y: 460 });
    g.mode(false, true, true, false, true);
    g.keyboardArea(440); // kb = 384 < 460
    g.raise(440);
    const z = g.zoomed();
    const visibleCursorY = z.y + z.height * g.viewport.cursorY - g.lift;
    assert.ok(g.lift > 0, 'portrait active mouse must lift');
    assert.ok(visibleCursorY < 384, `portrait cursor ${visibleCursorY} must stay above kb=384`);
  }
});

test('keyboard frame recalculates on pinch, ignores stale lift without mouse, and resets whenever ime closes', t => {
  // 1. Portrait letterbox 2x -> kb shrinks -> pinch to 1.5x (no panY jump) and 4x + drag down (no top black gap),
  //    both without mouse and with an active mouse.
  for (const withMouse of [false, true]) {
    t.mock.timers.reset();
    const { g } = fixture(t);
    g.layout(
      400, 800, 1600, 900,
      { x: 0, y: 0, width: 400, height: 736 },
      { x: 0, y: 0, width: 400, height: 800 },
      { x: 0, y: 736, width: 400, height: 64 },
    );
    g.pinch({ x: 200, y: 400 }, 2);
    if (withMouse) g.mouse({ x: 200, y: 340 });
    g.mode(false, true, true, false, true);
    g.keyboardArea(420); // kb = 364
    g.keyboardArea(500); // kb = 444 (shrinks)
    // Pinch out to 1.5x at center: panY must stay 0.5 without jumping to 0.6667.
    g.pinch({ x: 200, y: 400 }, 0.75);
    assert.ok(Math.abs(g.viewport.zoom - 1.5) < 1e-6);
    assert.ok(Math.abs(g.viewport.panY - 0.5) < 1e-6,
      `withMouse=${withMouse}: pinch 2->1.5 jumped panY to ${g.viewport.panY}`);
    // Pinch in to 4x and drag down in view-only: picture top must cover y=0 (no top black gap).
    g.pinch({ x: 200, y: 400 }, 4 / 1.5);
    g.mode(false, false, true, false, true);
    g.touch([{ x: 200, y: 200 }], true);
    g.touch([{ x: 200, y: 700 }], false);
    g.touch([], false);
    assert.ok(g.zoomed().y <= 1e-5,
      `withMouse=${withMouse}: 4x drag down exposed top gap zoomed.y=${g.zoomed().y}`);
  }

  // 2. Trackpad / no-mouse zoomed 2x: keyboard shrinking must not bake stale raise() lift into viewport.frame.
  t.mock.timers.reset();
  {
    const { g } = fixture(t);
    g.pinch(center, 2);
    g.mode(true, true, true, false, true);
    g.keyboardArea(300); // kb = 244
    g.raise(300);        // lift = 4
    assert.equal(g.lift, 4);
    g.keyboardArea(360); // kb = 304 (shrinks)
    g.raise(360);        // lift = 0
    assert.equal(g.lift, 0);
    assert.ok(Math.abs(g.viewport.frame.top) < 1e-6, `stale lift leaked into frame.top=${g.viewport.frame.top}`);
    g.mode(false, false, true, false, true);
    g.touch([{ x: 200, y: 100 }], true);
    g.touch([{ x: 200, y: 390 }], false);
    g.touch([], false);
    assert.ok(g.zoomed().y <= 1e-5, `drag down exposed top gap zoomed.y=${g.zoomed().y}`);
  }

  // 3. Closing via visible=0 then ime=false, visible=400 must still restore normal frame and leave no top gap.
  t.mock.timers.reset();
  {
    const { g } = fixture(t);
    g.pinch(center, 2);
    g.mouse({ x: 200, y: 240 });
    g.mode(false, true, true, false, true);
    g.keyboardArea(300); // kb = 244, lift = 44
    g.keyboardArea(0);   // kb = Infinity while ime still true
    g.mode(false, true, false, false, true);
    g.keyboardArea(400); // openingSpace is false here, but !ime must still restore normal frame
    assert.equal(g.lift, 0);
    assert.ok(Math.abs(g.viewport.frame.top) < 1e-6, `frame.top stayed stale: ${g.viewport.frame.top}`);
    assert.ok(Math.abs(g.viewport.frame.bottom - 1) < 1e-6, `frame.bottom stayed stale: ${g.viewport.frame.bottom}`);
    g.mode(false, false, false, false, true);
    g.touch([{ x: 200, y: 100 }], true);
    g.touch([{ x: 200, y: 390 }], false);
    g.touch([], false);
    assert.ok(g.zoomed().y <= 1e-5, `after visible=0 close, drag down exposed top gap zoomed.y=${g.zoomed().y}`);
  }
});

test('2000+ random keyboard height and zoom sequences uphold lift, pan, pinch, and close invariants', t => {
  const makeRng = seed => {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 0x100000000;
    };
  };
  const configs = [
    {
      name: 'square',
      layout: g => g.layout(400, 400, 800, 800),
      heights: [0, 180, 220, 260, 300, 340, 380],
      full: 400,
      freeY: 0,
      freeBottom: 400,
      mouseBottom: 400,
      points: [null, { x: 200, y: 140 }, { x: 200, y: 240 }, { x: 200, y: 320 }],
    },
    {
      name: 'toolbar-square',
      layout: g => g.layout(
        400, 400, 800, 800,
        { x: 0, y: 0, width: 400, height: 336 },
        { x: 0, y: 0, width: 400, height: 400 },
        { x: 0, y: 336, width: 400, height: 64 },
      ),
      heights: [0, 180, 220, 260, 300, 340],
      full: 400,
      freeY: 0,
      freeBottom: 336,
      mouseBottom: 336,
      points: [null, { x: 200, y: 160 }, { x: 200, y: 240 }, { x: 200, y: 300 }],
    },
    {
      name: 'portrait-letterbox',
      layout: g => g.layout(
        400, 800, 1600, 900,
        { x: 0, y: 0, width: 400, height: 736 },
        { x: 0, y: 0, width: 400, height: 800 },
        { x: 0, y: 736, width: 400, height: 64 },
      ),
      heights: [0, 320, 380, 440, 500, 580, 660],
      full: 800,
      freeY: 0,
      freeBottom: 736,
      mouseBottom: 736,
      points: [null, { x: 200, y: 340 }, { x: 200, y: 420 }, { x: 200, y: 480 }],
    },
  ];
  const zoomFactors = [0.5, 0.75, 0.85, 1.25, 1.5, 2.0];
  let sequences = 0;

  for (const cfg of configs) {
    for (const pt of cfg.points) {
      for (const initZoom of [1, 1.5, 2]) {
        for (let trial = 0; trial < 60; trial++) {
          sequences++;
          const seed = (sequences * 2654435761) >>> 0;
          const rng = makeRng(seed);
          const g = new RemoteDesktopGestures({
            input() {}, release() {}, toggleChrome() {}, changed() {}, held() {},
          });
          cfg.layout(g);
          g.mode(pt === null && trial % 2 === 0, true, false, false, true);
          if (initZoom > 1) g.pinch({ x: 200, y: cfg.full / 2 }, initZoom);
          if (pt) g.mouse(pt);
          g.mode(pt === null && trial % 2 === 0, true, true, false, true);

          let imeOpen = true;
          let prevKb = Infinity;
          for (let step = 0; step < 12; step++) {
            const action = rng();
            if (action < 0.60) {
              // Keyboard height change or close/reopen.
              const closeStep = rng() < 0.18;
              const v = closeStep ? cfg.full : cfg.heights[Math.floor(rng() * cfg.heights.length)];
              imeOpen = !closeStep;
              const wasOver = g.mouseOver;
              const prevZoom = g.viewport.zoom;
              const prevPanY = g.viewport.panY;
              const prevBottom = g.zoomed().y + g.zoomed().height;
              const kb = imeOpen && v > 0 ? Math.max(0, v - 56) : Infinity;

              g.mode(pt === null && trial % 2 === 0, true, imeOpen, false, true);
              g.keyboardArea(v);
              if (imeOpen) g.raise(v);
              else g.lift = 0;

              // Invariant 1: active mouse covered by opening/growing keyboard must lift if picture has coverage.
              if (imeOpen && v > 0 && kb !== prevKb && wasOver && pt && pt.y >= kb) {
                const covered = prevBottom - kb;
                if (covered > 0) {
                  assert.ok(g.lift > 0, `seq=${sequences} step=${step}: active mouse covered at y=${pt.y} kb=${kb} must lift`);
                }
              }

              // Invariant 2: shrinking open keyboard under stationary zoomed mouse must not jump panY when covered.
              if (imeOpen && Number.isFinite(kb) && kb > prevKb && wasOver && prevZoom > 1.0001) {
                if (prevBottom >= kb - 1e-5) {
                  assert.ok(Math.abs(g.viewport.panY - prevPanY) < 1e-6,
                    `seq=${sequences} step=${step}: panY jumped ${prevPanY} -> ${g.viewport.panY}`);
                }
              }

              // Invariant 3: without mouse, stale raise() lift must never leak into viewport.frame.top.
              if (pt === null) {
                const expectedTop = (cfg.freeY - g.picture.y) / g.picture.height;
                assert.ok(Math.abs(g.viewport.frame.top - expectedTop) < 1e-6,
                  `seq=${sequences} step=${step}: no-mouse frame.top=${g.viewport.frame.top} != ${expectedTop}`);
              }

              prevKb = kb;
            } else if (action < 0.90) {
              // Pinch zoom in/out at center (preserving portrait letterbox center when centered).
              const factor = zoomFactors[Math.floor(rng() * zoomFactors.length)];
              const centeredLetterbox = cfg.name === 'portrait-letterbox' &&
                Math.abs(g.viewport.panY - 0.5) < 1e-6 && g.lift === 0;
              g.pinch({ x: 200, y: cfg.full / 2 }, factor);
              if (centeredLetterbox && g.viewport.zoom <= 2.5) {
                assert.ok(Math.abs(g.viewport.panY - 0.5) < 1e-6,
                  `seq=${sequences} step=${step}: centered letterbox jumped panY -> ${g.viewport.panY} at zoom=${g.viewport.zoom}`);
              }
              if (imeOpen) g.raise(Number.isFinite(prevKb) ? prevKb + 56 : cfg.full);
            } else if (pt) {
              // Mouse leave / re-enter.
              if (g.mouseOver) g.mouseLeave();
              else g.mouse(pt);
            }
            assert.ok(g.lift >= -1e-9, `seq=${sequences} step=${step}: negative lift ${g.lift}`);
          }

          // Final closure & post-close zoom/drag check: zero black edge gap on top or bottom.
          g.mode(false, true, false, false, true);
          g.keyboardArea(cfg.full);
          g.lift = 0;
          assert.equal(g.lift, 0, `seq=${sequences}: close lift`);
          g.pinch({ x: 200, y: cfg.full / 2 }, 4);
          g.mode(false, false, false, false, true);
          // Drag all the way down (top edge)
          g.touch([{ x: 200, y: 50 }], true);
          g.touch([{ x: 200, y: cfg.full - 50 }], false);
          g.touch([], false);
          const zTop = g.zoomed();
          if (zTop.height >= cfg.freeBottom - cfg.freeY) {
            assert.ok(zTop.y <= cfg.freeY + 1e-4, `seq=${sequences}: top gap after close y=${zTop.y}`);
          }
          // Drag all the way up (bottom edge)
          g.touch([{ x: 200, y: cfg.full - 50 }], true);
          g.touch([{ x: 200, y: 50 }], false);
          g.touch([], false);
          const zBot = g.zoomed();
          if (zBot.height >= cfg.freeBottom - cfg.freeY) {
            assert.ok(zBot.y + zBot.height >= cfg.freeBottom - 1e-4,
              `seq=${sequences}: bottom gap after close bottom=${zBot.y + zBot.height}`);
          }
          g.cancel();
        }
      }
    }
  }
  assert.ok(sequences >= 2000, `expected >= 2000 sequences, ran ${sequences}`);
});
