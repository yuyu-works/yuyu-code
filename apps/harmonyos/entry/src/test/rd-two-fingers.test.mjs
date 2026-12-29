import test from 'node:test';
import assert from 'node:assert/strict';
import { RemoteDesktopGestures } from '../main/ets/state/RemoteDesktopGestures.ts';

const point = (x, y) => ({ x, y });
const center = point(200, 200);
// Two fingers beside each other, `span` apart, with `x`, `y` in the middle.
const pair = (y = 200, span = 60, x = 200) => [point(x - span / 2, y), point(x + span / 2, y)];
const MODES = [[true, 'pointer mode'], [false, 'direct touch']];

// The picture is 400 wide and shows a screen of 1600 points, so a page under a finger goes 4 of them for each vp.
function setup(t, pad = true, { screen = 1600, mac = true, control = true, counts = false } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const events = [];
  const g = new RemoteDesktopGestures({
    input: e => events.push(e),
    release: () => events.push('release'),
    toggleChrome: () => events.push('chrome'),
    changed: () => {},
    held: () => events.push('held'),
  });
  g.mac = mac;
  g.screenWidth = screen;
  g.layout(400, 400, 1920, 1080);
  g.mode(pad, control, false, false, counts);
  events.length = 0;
  // Ticks by the millisecond, since a timer that is set during a longer one would only run in the next.
  const wait = ms => {
    for (let i = 0; i < ms; i++) t.mock.timers.tick(1);
  };
  let at = [];
  const h = {
    g, events, wait,
    down: fingers => {
      at = fingers;
      g.touch(at, true);
    },
    // Takes the fingers evenly to where `to` has them, with a touch every 10 ms.
    slide: (to, ms) => {
      const from = at;
      for (let i = 10; i <= ms; i += 10) {
        wait(10);
        at = from.map((p, n) => point(p.x + (to[n].x - p.x) * i / ms, p.y + (to[n].y - p.y) * i / ms));
        g.touch(at, false);
      }
    },
    up: () => {
      at = [];
      g.touch(at, false);
    },
    tap: (...fingers) => {
      h.down(fingers);
      wait(50);
      h.up();
    },
    wheels: () => events.filter(e => e.kind === 'wheel'),
    // How far down the page went.
    scrolled: () => h.wheels().reduce((sum, e) => sum + e.deltaY, 0),
    // What reached the computer or the app, in order, with repeats as one.
    kinds: () => events.map(e => e.button ? `${e.button} ${e.action}` : e.kind ?? e)
      .filter((kind, i, all) => kind !== all[i - 1]),
  };
  return h;
}

const near = (actual, expected, by, where) =>
  assert.ok(Math.abs(actual - expected) <= by, `${where ?? 'it'} is ${actual}, not ${expected}`);

for (const [pad, mode] of MODES) {
  test('fingers whose distance changes while they slide only scroll, in ' + mode, t => {
    for (const span of [40, 80]) {
      const h = setup(t, pad);
      h.down(pair(300));
      h.slide(pair(100, span), 1000);
      h.up();
      assert.deepEqual(h.kinds(), ['wheel']);
      assert.equal(h.g.viewport.zoom, 1);
      // Up shows what is further down, which a wheel counts as positive. The first 10 vp tell what the fingers do.
      assert.ok(h.wheels().every(e => e.deltaY > 0 && e.deltaX === 0));
      near(h.scrolled(), 190 * 4, 1);
      t.mock.timers.reset();
    }
  });

  test('a second finger soon after one that slides scrolls, in ' + mode, t => {
    for (const counts of [true, false]) {
      const h = setup(t, pad, { counts });
      h.down([point(180, 300)]);
      h.slide([point(180, 260)], 80);
      h.down([point(180, 260), point(230, 260)]);
      h.slide([point(180, 160), point(230, 160)], 500);
      h.up();
      assert.deepEqual(h.kinds(), ['wheel']);
      near(h.scrolled(), 90 * 4, 1);
      t.mock.timers.reset();
    }
  });
}

test('direct touch scrolls a zoomed picture where the fingers came down, and leaves the picture alone', t => {
  const h = setup(t, false);
  h.g.pinch(center, 2);
  h.down(pair(250, 60, 300));
  h.slide(pair(150, 60, 240), 400);
  h.up();
  assert.deepEqual(h.kinds(), ['wheel']);
  assert.deepEqual([h.g.viewport.zoom, h.g.viewport.panX, h.g.viewport.panY], [2, 0.5, 0.5]);
  // A quarter of the screen to the right of its middle, and as far down as 25 of the 225 vp it is high.
  for (const { x, y } of h.wheels()) assert.deepEqual([x, y.toFixed(4)], [0.625, (0.5 + 50 / 225 / 2).toFixed(4)]);
});

test('a slow slide scrolls in whole units that add up to how far the fingers went', t => {
  for (const [mac, scale] of [[true, 4], [false, 1.6]]) {
    const h = setup(t, true, { mac });
    h.down(pair(300));
    // 10 vp a second. The page is not thrown by that.
    h.slide(pair(270), 3000);
    h.up();
    h.wait(1000);
    assert.ok(h.wheels().every(e => Number.isInteger(e.deltaY) && e.deltaY > 0));
    near(h.scrolled(), 20 * scale, 1);
    // Back and forth, what is left over goes back too.
    h.events.length = 0;
    h.down(pair(300));
    h.slide(pair(290.1), 100);
    for (let i = 0; i < 20; i++) {
      h.slide(pair(280.3), 200);
      h.slide(pair(290.1), 200);
    }
    near(h.scrolled(), 0, 1);
    h.up();
    t.mock.timers.reset();
  }
});

test('fingers that pinch only zoom, and take the picture along', t => {
  for (const [pad] of MODES) {
    const h = setup(t, pad);
    h.down(pair());
    h.slide(pair(200, 130), 300);
    near(h.g.viewport.zoom, 130 / 70, 1e-9, 'the zoom');
    const { panX, panY } = h.g.viewport;
    // Now they slide, even far, but that does not turn the pinch into something else.
    h.slide(pair(205, 130, 160), 300);
    near(h.g.viewport.panX - panX, 40 / 400 / (130 / 70), 1e-9, 'the way to the right');
    near(h.g.viewport.panY - panY, -5 / 225 / (130 / 70), 1e-9, 'the way down');
    h.up();
    h.wait(1000);
    assert.deepEqual(h.events, []);
    t.mock.timers.reset();
  }
});

test('two fingers do what they do more of, however close together they came down', t => {
  for (const span of [25, 60, 300]) {
    for (const [slid, spread, wheels, zooms] of [
      [12, 8, true, false], [12, -8, true, false], [8, 12, false, true],
      // Not clear yet, and then it is a tap.
      [9, 9, false, false], [9.9, 0, false, false], [0, 9.9, false, false],
    ]) {
      const h = setup(t);
      h.down(pair(200, span));
      h.slide(pair(200 - slid, span + spread), 200);
      h.wait(100);
      assert.deepEqual([h.wheels().length > 0, h.g.viewport.zoom > 1], [wheels, zooms], [span, slid, spread].join());
      h.up();
      t.mock.timers.reset();
    }
  }
});

test('what two fingers do stays the same until the last one lifts', t => {
  for (const [pad, mode] of MODES) {
    const h = setup(t, pad);
    h.down(pair(300));
    h.slide(pair(280), 200);
    // Apart, with a third finger, and with one that lifts and comes back somewhere else: still only the page moves.
    h.slide(pair(280, 160), 200);
    h.down([...pair(280, 160), point(60, 60)]);
    h.slide([...pair(260, 160), point(60, 40)], 200);
    h.g.touch(pair(260, 160), false);
    h.wait(100);
    h.g.touch([point(120, 260)], false);
    h.wait(100);
    h.down([point(120, 260), point(320, 100)]);
    h.slide([point(120, 240), point(320, 80)], 200);
    h.wait(100);
    h.up();
    h.wait(1000);
    assert.deepEqual(h.kinds(), ['wheel'], mode);
    assert.equal(h.g.viewport.zoom, 1);
    near(h.scrolled(), (10 + 20 + 20) * 4, 2, mode);
    // It is also the same page, not the one under the fingers by then.
    const y = pad ? 0.5 : 0.5 + 100 / 225;
    for (const e of h.wheels()) assert.deepEqual([e.x, e.y.toFixed(6)], [0.5, y.toFixed(6)], mode);
    // The next fingers are free to do something else.
    h.down(pair());
    h.slide(pair(200, 130), 300);
    h.up();
    assert.ok(h.g.viewport.zoom > 1);
    t.mock.timers.reset();
  }
});

test('two fingers click right where they are with direct touch, and at the pointer in pointer mode', t => {
  const h = setup(t, false);
  h.g.pinch(center, 2);
  h.tap(...pair(225, 60, 300));
  const at = { x: 0.625, y: 0.5 + 25 / 225 / 2 };
  assert.deepEqual(h.events, [
    { kind: 'mouseMove', ...at }, { kind: 'mouseButton', button: 'right', action: 'click', ...at },
  ]);
  h.events.length = 0;
  h.g.reset();
  h.events.length = 0;
  // Beside the picture there is nothing to click.
  h.tap(...pair(50));
  h.wait(1000);
  assert.deepEqual(h.events, []);
  h.g.mode(true, true, false);
  h.g.remote(0.25, 0.75);
  h.events.length = 0;
  h.tap(...pair(50));
  h.wait(1000);
  assert.deepEqual(h.events, [{ kind: 'mouseButton', button: 'right', action: 'click', x: 0.25, y: 0.75 }]);
});

// Fingers that lift while they still go 1 vp a millisecond, `late` after the last touch that says so.
const flick = (h, late = 0) => {
  h.down(pair(300));
  h.slide(pair(200), 100);
  h.wait(late);
  h.up();
};
// What 1 vp a millisecond comes to with the friction of a list, but for the last crawl.
const GLIDE = 4 * (1 - 0.015) / 0.00315;

test('a page goes on after the fingers lift, slower and slower, until it stops', t => {
  // Moves come once a frame, so that a lift can follow the last one by that much.
  for (const [pad, mode, late] of [...MODES, ...MODES.map(row => [...row, 16])]) {
    const h = setup(t, pad);
    flick(h, late);
    const slid = h.scrolled();
    const { length } = h.events;
    h.wait(5000);
    const glide = h.wheels().slice(length);
    assert.deepEqual(h.kinds(), ['wheel']);
    const first = glide[0];
    assert.ok(glide.every((e, i) => e.deltaY > 0 && Number.isInteger(e.deltaY) && e.x === first.x && e.y === first.y));
    // Whole units leave each step up to one off.
    for (let i = 8; i < glide.length; i++) assert.ok(glide[i].deltaY <= glide[i - 8].deltaY, mode);
    near(h.scrolled() - slid, GLIDE, 2, mode);
    t.mock.timers.reset();
  }
});

test('touches that come late and all at once do not look like fast fingers', t => {
  const h = setup(t);
  h.down(pair(400));
  h.slide(pair(300), 100);
  h.wait(100);
  for (let i = 1; i <= 10; i++) h.g.touch(pair(300 - 10 * i), false);
  h.wait(1);
  const slid = h.scrolled();
  h.up();
  h.wait(5000);
  near(h.scrolled() - slid, GLIDE, 2);
});

test('fingers that rest before they lift let the page go on less far, and then not at all', t => {
  const [soon, later, late, last] = [16, 30, 45, 100].map(rest => {
    const h = setup(t);
    flick(h, rest);
    const slid = h.scrolled();
    h.wait(5000);
    t.mock.timers.reset();
    return h.scrolled() - slid;
  });
  assert.ok(soon > later && later > late && late > 0, [soon, later, late].join());
  assert.equal(last, 0);
});

test('the glide starts with the first finger that lifts, and the other one does not end it', t => {
  const h = setup(t);
  h.down(pair(300));
  h.slide(pair(200), 100);
  const slid = h.scrolled();
  h.g.touch([point(170, 200)], false);
  h.wait(40);
  h.g.touch([point(171, 200)], false);
  h.wait(20);
  h.up();
  assert.ok(h.scrolled() > slid);
  h.wait(5000);
  near(h.scrolled() - slid, GLIDE, 2);
  assert.deepEqual(h.kinds(), ['wheel']);
});

for (const [pad, mode] of MODES) {
  test('a touch on the picture ends a glide without a click, in ' + mode, t => {
    for (const counts of [true, false]) {
      for (const [name, touch] of [
        ['tap', h => h.tap(center)],
        ['long press', h => {
          h.down([center]);
          h.wait(600);
          h.up();
        }],
        ['two fingers', h => h.tap(...pair())],
      ]) {
        const h = setup(t, pad, { counts });
        flick(h);
        h.wait(100);
        const { length } = h.events;
        touch(h);
        h.wait(3000);
        assert.deepEqual(h.events.slice(length), [], name);
        // The next touch is an ordinary one, and not the second of two.
        h.tap(center);
        h.wait(1000);
        const clicks = h.events.slice(length).filter(e => e.kind === 'mouseButton');
        assert.deepEqual(clicks.map(e => [e.button, e.action, e.clicks ?? 1]), [['left', 'click', 1]], name);
        t.mock.timers.reset();
      }
    }
  });
}

test('an on-screen button, the wheel and a key end a glide and still do what they are for', t => {
  for (const [name, use, expected] of [
    ['button', h => {
      h.g.press('left', true);
      h.wait(50);
      h.g.press('left', false);
    }, ['left click']],
    ['wheel', h => {
      h.g.scroll(0);
      h.g.scroll(-40);
    }, ['wheel']],
    ['external wheel', h => h.g.wheel(center, 0, -40), ['wheel']],
    ['mouse', h => h.g.mouse(center), ['mouseMove']],
    ['key', h => h.g.key(2017, true, false, false, false, false), ['key']],
    ['elsewhere', h => assert.equal(h.g.stopGlide(), true), []],
  ]) {
    const h = setup(t);
    flick(h);
    h.wait(100);
    h.events.length = 0;
    use(h);
    h.wait(3000);
    assert.deepEqual(h.kinds(), expected, name);
    assert.equal(h.wheels().filter(e => e.deltaY > 0).length, 0, name);
    t.mock.timers.reset();
  }
});

test('no glide outlives the page, the connection, the mode or the screen it began on', t => {
  for (const [name, change] of [
    ['a page that closes', g => g.cancel()],
    ['a lost connection or control', g => g.mode(true, false, false)],
    ['the other mode', g => g.mode(false, true, false)],
    ['another screen', g => g.reset()],
    ['a phone that turns', g => g.layout(800, 400, 1920, 1080)],
  ]) {
    const h = setup(t);
    flick(h);
    h.wait(100);
    assert.ok(h.wheels().length > 0);
    change(h.g);
    h.events.length = 0;
    h.wait(5000);
    assert.deepEqual(h.events, [], name);
    t.mock.timers.reset();
  }
});

test('a computer that sends a smaller video does not interrupt what the fingers do', t => {
  const h = setup(t);
  h.down(pair(300));
  h.slide(pair(250), 200);
  h.g.layout(400, 400, 1280, 720);
  h.slide(pair(150), 100);
  // Its sides are rounded to even numbers of pixels.
  h.g.layout(400, 400, 854, 480);
  h.up();
  h.wait(100);
  h.g.layout(400, 400, 1920, 1080);
  h.wait(5000);
  assert.deepEqual(h.kinds(), ['wheel']);
  near(h.scrolled(), 4 * (140 + (1 - 0.015) / 0.00315), 2);
});

test('the page keeps to the fingers on any screen, with any zoom', t => {
  // A slide of 100 vp, of which 90 count. The picture is 400 vp wide, times its zoom.
  const slide = (options, zoom = 1) => {
    const h = setup(t, true, options);
    h.g.pinch(center, zoom);
    h.down(pair(300));
    h.slide(pair(200), 1000);
    h.wait(100);
    h.up();
    t.mock.timers.reset();
    assert.ok(h.wheels().length > 0);
    assert.ok(h.wheels().every(e => Number.isInteger(e.deltaY) && Math.abs(e.deltaY) <= 10000));
    return h.scrolled();
  };
  near(slide({ screen: 1600 }), 360, 1);
  near(slide({ screen: 1600 }, 2), 180, 1);
  near(slide({ screen: 3200 }), 720, 1);
  // Windows takes 40 units for a notch, which scrolls about 100 pixels.
  near(slide({ screen: 1600, mac: false }), 144, 1);
  // Computers that do not say, or say something that no screen is.
  for (const screen of [0, -1600, NaN, Infinity, null, '1600']) near(slide({ screen }), 432, 1, String(screen));
});

test('another screen changes how far the page goes, and no step is longer than a computer takes', t => {
  const h = setup(t);
  h.down(pair(300));
  h.slide(pair(250), 500);
  const first = h.scrolled();
  h.g.screenWidth = 800;
  h.slide(pair(200), 500);
  near(first, 160, 1);
  near(h.scrolled() - first, 100, 1);
  h.g.screenWidth = 1e9;
  h.slide(pair(100), 10);
  h.up();
  h.wait(5000);
  assert.ok(h.wheels().every(e => Math.abs(e.deltaY) <= 10000));
});

test('who only watches still moves the picture with two fingers', t => {
  for (const [pad] of MODES) {
    const h = setup(t, pad, { control: false });
    h.g.pinch(center, 2);
    h.down(pair(200));
    h.slide(pair(200, 60, 140), 200);
    h.up();
    h.wait(1000);
    near(h.g.viewport.panX, 0.5 + 50 / 400 / 2, 1e-9, 'the middle');
    assert.deepEqual(h.events, []);
    t.mock.timers.reset();
  }
});

test('slow frames above 60ms keep inertia on lift and still stop after a real pause', t => {
  for (const frameMs of [70, 80, 100]) {
    const h = setup(t);
    h.down(pair(400));
    let y = 400;
    for (let i = 0; i < 3; i++) {
      h.wait(frameMs);
      y -= frameMs;
      h.g.touch(pair(y), false);
    }
    const slid = h.scrolled();
    h.wait(frameMs);
    h.up();
    h.wait(5000);
    near(h.scrolled() - slid, GLIDE, 2, `frame=${frameMs}ms`);
    t.mock.timers.reset();
  }

  // Resting well beyond one slow frame before lifting still stops with no inertia.
  const paused = setup(t);
  paused.down(pair(400));
  paused.wait(70);
  paused.g.touch(pair(330), false);
  paused.wait(70);
  paused.g.touch(pair(260), false);
  const slidPaused = paused.scrolled();
  paused.wait(200);
  paused.up();
  paused.wait(5000);
  assert.equal(paused.scrolled() - slidPaused, 0);
});
