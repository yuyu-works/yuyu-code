import test from 'node:test';
import assert from 'node:assert/strict';
import { RemoteDesktopStickyModifiers } from '@yuyu/kit';
import { RemoteDesktopGestures, showsDesktopPointer } from '../main/ets/state/RemoteDesktopGestures.ts';

const point = (x, y) => ({ x, y });
const center = point(200, 200);
const fingers = (radius, y = 200) => [point(200 - radius, y), point(200 + radius, y)];

// `counts`: the computer takes which click in a row one is.
function setup(t, pad = true, counts = false) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const events = [];
  const holds = { count: 0 };
  const keys = new RemoteDesktopStickyModifiers();
  const g = new RemoteDesktopGestures({
    input: e => {
      keys.attach(e);
      events.push(e);
    },
    release: () => events.push('release'),
    toggleChrome: () => events.push('chrome'),
    changed: () => {},
    held: () => { holds.count++; },
  });
  g.layout(400, 400, 1920, 1080);
  g.mode(pad, true, false, false, counts);
  events.length = 0;
  const tap = p => { g.touch([p], true); g.touch([], false); };
  const wait = ms => t.mock.timers.tick(ms);
  // Goes to the right by `length`, at `speed` vp a second, as a screen tells of it.
  const slide = (from, length, speed) => {
    const count = Math.max(1, Math.round(length / speed * 1000 / 16));
    for (let i = 1; i <= count; i++) {
      wait(16);
      g.touch([point(from.x + length * i / count, from.y)], false);
    }
  };
  return { g, events, holds, keys, tap, wait, slide };
}

const names = events => events.map(e => e.action ?? e.kind ?? e);

// Each with which click in a row it says it is, and moves that follow each other as one.
const heard = events => events
  .map(e => e.kind === 'mouseButton' ? (e.button === 'left' ? '' : e.button + ' ') + e.action + (e.clicks ?? '') :
    e.kind ?? e)
  .filter((name, i, all) => !name.startsWith('mouseMove') || name !== all[i - 1]);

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

// What a hand does in pointer mode, what a computer that counts clicks hears, and what any other does.
const HANDS = [
  ['one tap', h => h.tap(center), ['click1'], ['click']],
  ['two taps', h => {
    h.tap(center);
    h.wait(120);
    h.tap(center);
  }, ['click1', 'click2'], ['doubleClick']],
  ['three taps', h => {
    for (let i = 0; i < 3; i++) {
      h.tap(center);
      h.wait(120);
    }
  }, ['click1', 'click2', 'click3'], ['doubleClick', 'click']],
  ['two taps too far apart in time', h => {
    h.tap(center);
    h.wait(330);
    h.tap(center);
  }, ['click1', 'click1'], ['click', 'click']],
  ['a tap, then a touch that stays and slides', h => {
    h.tap(center);
    h.wait(100);
    h.g.touch([center], true);
    h.wait(200);
    h.slide(center, 60, 200);
    h.g.touch([], false);
  }, ['click1', 'down1', 'mouseMove', 'up1'], ['down', 'mouseMove', 'up']],
  ['a tap, then a slide at once', h => {
    h.tap(center);
    h.wait(100);
    h.g.touch([center], true);
    h.slide(center, 60, 300);
    h.g.touch([], false);
  }, ['click1', 'mouseMove'], ['click', 'mouseMove']],
  ['a tap, then a slow slide', h => {
    h.tap(center);
    h.wait(200);
    h.g.touch([center], true);
    h.slide(center, 40, 20);
    h.g.touch([], false);
  }, ['click1', 'mouseMove'], ['click', 'mouseMove']],
  ['a rest of half a second, then a slide', h => {
    h.g.touch([center], true);
    h.wait(500);
    h.slide(center, 60, 300);
    h.g.touch([], false);
  }, ['mouseMove'], ['mouseMove']],
  ['a rest of two seconds, then a slow slide', h => {
    h.g.touch([center], true);
    h.wait(2000);
    h.slide(center, 40, 20);
    h.g.touch([], false);
  }, ['mouseMove'], ['mouseMove']],
  ['a long touch', h => {
    h.g.touch([center], true);
    h.wait(600);
    h.g.touch([], false);
  }, [], []],
  ['a tap, then two fingers one after the other', h => {
    h.tap(center);
    h.wait(100);
    h.g.touch([center], true);
    h.wait(30);
    h.g.touch(fingers(40), true);
    h.wait(50);
    h.g.touch([], false);
  }, ['click1', 'right click'], ['click', 'right click']],
  ['a second finger on a drag', h => {
    h.tap(center);
    h.wait(100);
    h.g.touch([center], true);
    h.wait(200);
    h.slide(center, 60, 300);
    h.g.touch([point(260, 200), point(340, 200)], true);
    h.wait(50);
    h.g.touch([], false);
  }, ['click1', 'down1', 'mouseMove', 'up1'], ['down', 'mouseMove', 'up']],
];

for (const counts of [true, false]) {
  const computer = counts ? 'a computer that counts clicks' : 'one that does not';
  for (const [name, play, counted, plain] of HANDS) {
    test(`${name}, for ${computer}`, t => {
      const h = setup(t, true, counts);
      play(h);
      h.wait(1000);
      assert.deepEqual(heard(h.events), counts ? counted : plain);
      assert.equal(h.g.dragging, false);
      // Only a touch that takes hold of something is felt.
      assert.equal(h.holds.count, (counts ? counted : plain).some(e => e.startsWith('down')) ? 1 : 0);
    });
  }
}

function secondPointerTouch(t, counts) {
  const h = setup(t, true, counts);
  h.tap(center);
  h.wait(60);
  h.g.touch([center], true);
  return h;
}

for (const counts of [false, true]) {
  const prefix = 'pointer input during a second touch, counts=' + counts + ': ';
  const click = counts ? 'click1' : 'click';

  test(prefix + 'Ctrl settles the first tap and preserves all nine steps of the slide', t => {
    const { g, events, wait, holds } = secondPointerTouch(t, counts);
    wait(30);
    g.key(2072, true, true, false, false, false);
    assert.deepEqual(heard(events), [click, 'key']);
    assert.equal(events[1].code, 'ControlLeft');
    wait(50);
    for (let i = 1; i <= 9; i++) {
      g.touch([point(200 + 10 * i, 200)], false);
      wait(20);
    }
    g.touch([], false);
    g.key(2072, false, false, false, false, false);
    wait(500);
    assert.deepEqual(heard(events), [click, 'key', 'mouseMove', 'key']);
    const moves = events.filter(e => e.kind === 'mouseMove');
    assert.equal(moves.length, 9);
    assert.equal(moves.at(-1).x, g.viewport.cursorX);
    assert.equal(g.viewport.cursorX.toFixed(4), '0.8113');
    assert.equal(holds.count, 0);
  });

  test(prefix + 'Ctrl with V lets a short second touch start a new click sequence', t => {
    const { g, events, wait } = secondPointerTouch(t, counts);
    wait(30);
    g.key(2038, true, true, false, false, false);
    assert.deepEqual(heard(events.slice(0, 1)), [click]);
    assert.ok(events.some(e => e.code === 'KeyV' && e.action === 'down'));
    wait(40);
    g.touch([], false);
    g.key(2038, false, true, false, false, false);
    wait(500);
    assert.deepEqual(heard(events.filter(e => e.kind !== 'key')), [click, click]);
  });

  test(prefix + 'Ctrl preserves a move waiting for a possible second finger', t => {
    const { g, events, wait } = secondPointerTouch(t, counts);
    wait(20);
    g.touch([point(220, 200)], false);
    assert.ok(!events.some(e => e.kind === 'mouseMove'));
    wait(10);
    g.key(2072, true, true, false, false, false);
    assert.equal(events[0].action, 'click');
    wait(80);
    g.touch([], false);
    g.key(2072, false, false, false, false, false);
    wait(500);
    assert.deepEqual(heard(events.filter(e => e.kind !== 'key')), [click, 'mouseMove']);
    assert.ok(g.viewport.cursorX > 0.5);
  });

  test(prefix + 'a real mouse takes over after Ctrl and cancels the unfinished touch', t => {
    const { g, events, wait, holds } = secondPointerTouch(t, counts);
    wait(30);
    g.key(2072, true, true, false, false, false);
    wait(50);
    g.mouse(point(300, 200));
    g.touch([point(210, 200)], false);
    g.touch([], false);
    g.key(2072, false, false, false, false, false);
    wait(500);
    assert.deepEqual(heard(events), [click, 'key', 'mouseMove', 'key']);
    assert.deepEqual(events.filter(e => e.kind === 'mouseMove'), [{ kind: 'mouseMove', x: 0.75, y: 0.5 }]);
    assert.equal(holds.count, 0);
  });
}

for (const pad of [true, false]) {
  const mode = pad ? 'pointer mode' : 'direct touch';
  test('a computer that counts clicks gets each one as the finger lifts, in ' + mode, t => {
    const { g, events, tap, wait } = setup(t, pad, true);
    for (let i = 1; i <= 11; i++) {
      tap(center);
      assert.deepEqual(events.filter(e => e.kind === 'mouseButton').at(-1),
        { kind: 'mouseButton', button: 'left', action: 'click', x: 0.5, y: 0.5, clicks: Math.min(i, 9) });
      assert.equal(events.filter(e => e.kind === 'mouseButton').length, i);
      wait(200);
    }
    wait(120);
    tap(center);
    assert.equal(events.at(-1).clicks, 1);
    // Any other computer still waits to see whether a second one follows.
    g.mode(pad, true, false);
    events.length = 0;
    tap(center);
    wait(319);
    assert.deepEqual(events, []);
    wait(1);
    assert.deepEqual(heard(events), pad ? ['click'] : ['mouseMove', 'click']);
  });

  test('later clicks of a row go where the first one went, with the same modifiers, in ' + mode, t => {
    const { g, events, keys, tap, wait } = setup(t, pad, true);
    g.remote(0.5, 0.5);
    keys.tap('meta', 0);
    tap(center);
    wait(60);
    // The computer rounds the pointer to a pixel, and the finger comes down a little beside.
    g.remote(0.5004, 0.4996);
    tap(point(206, 195));
    wait(60);
    tap(point(195, 203));
    const clicks = events.filter(e => e.kind === 'mouseButton');
    assert.deepEqual(clicks.map(e => [e.clicks, e.x, e.y, e.modifiers]),
      [1, 2, 3].map(i => [i, 0.5, 0.5, ['meta']]));
    // The next row starts over.
    wait(400);
    tap(center);
    assert.equal(events.at(-1).clicks, 1);
    assert.equal(events.at(-1).modifiers, undefined);
  });

  test('a drag after a tap says it is a first click and keeps the modifiers of the tap, in ' + mode, t => {
    const { g, events, keys, tap, wait, slide } = setup(t, pad, true);
    keys.tap('alt', 0);
    tap(center);
    wait(100);
    g.touch([center], true);
    if (pad) wait(200);
    slide(center, 100, 400);
    g.touch([], false);
    assert.deepEqual(heard(events),
      pad ? ['click1', 'down1', 'mouseMove', 'up1'] : ['mouseMove', 'click1', 'mouseMove', 'down1', 'mouseMove', 'up1']);
    const buttons = events.filter(e => e.kind === 'mouseButton');
    assert.deepEqual(buttons.map(e => e.modifiers), [['alt'], ['alt'], undefined]);
    assert.ok(buttons[2].x > buttons[1].x);
  });

  test('the on-screen left button goes down and up at once, and says which click it is, in ' + mode, t => {
    const { g, events, keys, wait } = setup(t, pad, true);
    g.mode(pad, true, false, true, true);
    g.remote(0.25, 0.75);
    events.length = 0;
    keys.tap('shift', 0);
    for (let i = 1; i <= 3; i++) {
      g.press('left', true);
      assert.deepEqual(events.at(-1),
        { kind: 'mouseButton', button: 'left', action: 'down', x: 0.25, y: 0.75, clicks: i, modifiers: ['shift'] });
      wait(80);
      g.press('left', false);
      assert.deepEqual(events.at(-1), { kind: 'mouseButton', button: 'left', action: 'up', x: 0.25, y: 0.75, clicks: i });
      wait(150);
    }
    // Slow presses follow each other too, as long as one goes down within half a second of the last.
    for (const held of [300, 480, 600, 80]) {
      g.press('left', true);
      wait(held);
      g.press('left', false);
      wait(10);
    }
    wait(420);
    g.press('left', true);
    g.press('left', false);
    assert.deepEqual(heard(events).slice(6),
      ['down4', 'up4', 'down5', 'up5', 'down6', 'up6', 'down1', 'up1', 'down1', 'up1']);
    // So does one after another button, or after a tap on the picture.
    events.length = 0;
    g.press('right', true);
    g.press('right', false);
    g.press('left', true);
    g.press('left', false);
    g.touch([center], true);
    g.touch([], false);
    g.press('left', true);
    g.press('left', false);
    assert.deepEqual(heard(events).filter(name => name !== 'mouseMove'),
      ['right down', 'right up', 'down1', 'up1', 'click1', 'down1', 'up1']);
  });

  test('a pointer that moved between two presses of the on-screen left button starts over, in ' + mode, t => {
    for (const counts of [true, false]) {
      const { g, events, wait, slide } = setup(t, pad, counts);
      g.mode(pad, true, false, true, counts);
      g.remote(0.5, 0.5);
      events.length = 0;
      // The finger that steers stays on the picture.
      g.press('left', true);
      g.touch([center], true);
      wait(60);
      g.press('left', false);
      slide(center, 40, 1000);
      g.press('left', true);
      wait(60);
      g.press('left', false);
      wait(500);
      assert.deepEqual(heard(events), counts ? ['down1', 'up1', 'mouseMove', 'down1', 'up1'] : ['click', 'mouseMove', 'click']);
      const [first, second] = events.filter(e => e.action === (counts ? 'down' : 'click'));
      assert.equal(first.x, 0.5);
      assert.ok(second.x > 0.55);
      g.touch([], false);
      t.mock.timers.reset();
    }
  });
}

test('a slide counts from where the finger came down, and a slip is still a tap', t => {
  const { g, events, wait, slide } = setup(t);
  g.touch([center], true);
  slide(center, 8, 100);
  g.touch([], false);
  wait(400);
  assert.deepEqual(heard(events), ['click']);
  // Slow enough for the pointer to go as far as the slowest gain takes it, from the first bit on.
  const reach = length => {
    events.length = 0;
    const startX = g.viewport.cursorX;
    g.touch([center], true);
    slide(center, length, 50);
    g.touch([], false);
    return events.at(-1).x - startX;
  };
  const short = reach(20);
  assert.ok(short > 20 * 0.72 / 400);
  assert.ok(Math.abs(reach(40) / short - 2) < 0.02);
});

test('touches that come unevenly take the pointer as far as even ones', t => {
  // One finger at one speed, told of after these times.
  const reach = (speed, times) => {
    const { g, events, wait } = setup(t);
    g.layout(800, 400, 1920, 1080);
    g.remote(0, 0.5);
    g.touch([point(20, 200)], true);
    let time = 0;
    for (let i = 0; speed * time < 240000; i++) {
      wait(times[i % times.length]);
      time += times[i % times.length];
      g.touch([point(20 + speed * time / 1000, 200)], false);
    }
    g.touch([], false);
    t.mock.timers.reset();
    return events.at(-1).x / time / speed;
  };
  for (const speed of [100, 200, 400, 800]) {
    const even = reach(speed, [16]);
    for (const times of [[8], [4, 28], [2, 2, 44], [8, 25], [33]]) {
      const ratio = reach(speed, times) / even;
      assert.ok(Math.abs(ratio - 1) < 0.1, `${times} at ${speed}: ${ratio}`);
    }
  }
});

test('the pointer speed multiplies how far a finger takes the pointer in pointer mode only', t => {
  const { g, events, wait, slide } = setup(t);
  const reach = speed => {
    wait(200);
    g.remote(0.1, 0.5);
    events.length = 0;
    g.speed = speed;
    g.touch([center], true);
    slide(center, 80, 300);
    g.touch([], false);
    return events.at(-1).x - 0.1;
  };
  const usual = reach(1);
  assert.ok(Math.abs(reach(0.5) / usual - 0.5) < 1e-9);
  assert.ok(Math.abs(reach(2) / usual - 2) < 1e-9);
  g.mode(false, true, false);
  reach(2);
  assert.equal(events.at(-1).x, 0.7);
});

// How long a message takes there and back, and for how long that is not to be believed.
for (const [rtt, late] of [[0, 180], [40, 180], [300, 530], [5000, 1200]]) {
  test(`a click right after a slide goes where the finger took the pointer, ${rtt} ms away`, t => {
    const { g, events, tap, wait, slide } = setup(t, true, true);
    g.remote(0.5, 0.5, rtt);
    g.touch([center], true);
    slide(center, 100, 500);
    g.touch([], false);
    const { cursorX } = g.viewport;
    assert.ok(cursorX > 0.7);
    // Word of where the pointer was a moment ago is still on its way.
    g.remote(0.6, 0.5, rtt);
    wait(late - 20);
    g.remote(0.65, 0.5, rtt);
    tap(center);
    assert.deepEqual(events.at(-1),
      { kind: 'mouseButton', button: 'left', action: 'click', x: cursorX, y: 0.5, clicks: 1 });
    wait(19);
    assert.equal(g.viewport.cursorX, cursorX);
    // After that, what the computer said last counts.
    wait(1);
    assert.equal(g.viewport.cursorX, 0.65);
    g.remote(0.1, 0.5, rtt);
    assert.equal(g.viewport.cursorX, 0.1);
  });
}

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
    assert.deepEqual(names(events), ['down', 'mouseMove', 'mouseMove']);
    assert.equal(events[0].x, 0.5);
    if (!pad) assert.deepEqual(events.slice(1).map(e => +e.x.toFixed(3)), [0.6, 0.7]);
    g.press('left', false);
    assert.equal(events.at(-1).action, 'up');
    assert.ok(events.at(-1).x > 0.6);
    assert.equal(g.dragging, false);
  });
}

for (const pad of [true, false]) {
  const mode = pad ? 'pointer mode' : 'direct touch';
  test('a finger beside a held on-screen button never clicks, in ' + mode, t => {
    for (const counts of [true, false]) {
      const { g, events, tap, wait } = setup(t, pad, counts);
      // It is there first, or comes later.
      g.touch([center], true);
      wait(50);
      g.press('left', true);
      wait(50);
      g.touch([], false);
      wait(300);
      tap(center);
      wait(500);
      g.press('left', false);
      wait(1000);
      assert.deepEqual(heard(events), counts ? ['down1', 'up1'] : ['down', 'up']);
      t.mock.timers.reset();
    }
  });

  test('an on-screen button acts where the finger just took the pointer, in ' + mode, t => {
    const { g, events } = setup(t, pad, true);
    g.remote(0.5, 0.5);
    g.press('left', true);
    g.touch([center], true);
    g.touch([point(280, 200)], false);
    g.touch([], false);
    g.press('left', false);
    const { cursorX } = g.viewport;
    assert.ok(cursorX > 0.6);
    g.remote(0.55, 0.5);
    g.press('left', true);
    assert.equal(events.at(-1).action, 'down');
    assert.equal(events.at(-1).x, cursorX);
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
  assert.deepEqual(names(events), ['click', 'down', 'mouseMove', 'up']);
});

for (const pad of [true, false]) {
  const mode = pad ? 'pointer mode' : 'direct touch';
  test('a waiting tap goes out before another button, the keyboard or a tap by the on-screen button, in ' + mode, t => {
    const { g, events, tap, wait } = setup(t, pad);
    const move = pad ? [] : ['mouseMove'];
    g.remote(0.25, 0.25);
    tap(point(100, 143.75));
    g.press('middle', true);
    g.press('middle', false);
    assert.deepEqual(names(events), [...move, 'click', 'down', 'up']);
    assert.equal(events.at(-2).x, 0.25);
    events.length = 0;
    tap(center);
    g.press('left', true);
    g.press('left', false);
    wait(300);
    assert.deepEqual(names(events), [...move, 'click', 'click']);
    events.length = 0;
    tap(center);
    g.mode(pad, true, true);
    assert.deepEqual(names(events), [...move, 'click', 'release']);
  });
}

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
  // Too late for the second finger to make it one of two from the start.
  wait(100);
  g.touch(fingers(30), true);
  g.touch(fingers(60), false);
  g.touch([center], false);
  g.touch([], false);
  wait(500);
  assert.deepEqual(events.map(e => e.action ?? e.kind), ['mouseMove', 'down', 'mouseMove', 'up']);
  assert.equal(events[1].x, 0.5);
  assert.equal(events[3].x, 0.75);
  // From 10 vp further apart, where it was clear that they pinch.
  assert.equal(g.viewport.zoom, 120 / 70);
});

for (const counts of [true, false]) {
  test(`a tap still clicks when two fingers follow at once with direct touch (${counts})`, t => {
    const { g, events, tap, wait } = setup(t, false, counts);
    tap(center);
    wait(100);
    g.touch([center], true);
    g.touch(fingers(40), true);
    g.touch(fingers(40, 150), false);
    g.touch([], false);
    wait(1000);
    assert.deepEqual(heard(events), ['mouseMove', counts ? 'click1' : 'click', 'wheel']);
  });
}

test('trackpad accelerates and follows edges', t => {
  const { g, events, wait } = setup(t);
  g.touch(fingers(30), true);
  g.touch(fingers(60), false);
  g.touch([], false);
  g.touch([center], true);
  wait(16);
  g.touch([point(350, 200)], false);
  g.touch([], false);
  wait(500);
  assert.deepEqual(names(events), ['mouseMove']);
  assert.ok(events[0].x > 0.5 + 150 / 400 / 2 * 2);
  assert.equal(events[0].x, g.viewport.cursorX);
  assert.equal(events[0].y, g.viewport.cursorY);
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
  g.mac = true;
  g.screenWidth = 1600;
  const scroll = to => {
    events.length = 0;
    g.touch(fingers(30), true);
    g.touch(fingers(30, to), false);
    g.touch([], false);
  };
  g.remote(0.125, 0.75);
  // Up shows what is further down, which a wheel counts as positive.
  scroll(160);
  assert.deepEqual(events, [{ kind: 'wheel', deltaX: 0, deltaY: 120, x: 0.125, y: 0.75 }]);
  g.mode(false, true, false);
  scroll(240);
  assert.deepEqual(events, [{ kind: 'wheel', deltaX: 0, deltaY: -120, x: 0.5, y: 0.5 }]);
});

test('the keyboard moves the picture up for the pointer, but not under the finger that points at it', t => {
  const { g, wait } = setup(t);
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
  wait(100);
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
  // Without control two fingers move the picture instead of the page.
  g.mode(false, false, false);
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

test('desktop view keeps the window center across 4K to 1080p and rotation, ignoring keyboard lift', t => {
  const { g } = setup(t);
  g.layout(1024, 768, 3840, 2160, { x: 0, y: 0, width: 1024, height: 576 });
  g.pinch(point(704, 360), 3);
  const before = g.zoomed();
  g.raise(200);
  assert.ok(g.lift > 0);
  const view = g.view();
  assert.equal(view.zoom, 3);
  assert.ok(Math.abs(view.x - (512 - before.x) / before.width) < 1e-9);
  assert.ok(Math.abs(view.y - (384 - before.y) / before.height) < 1e-9);
  g.lift = 0;
  for (const [width, height, videoWidth, videoHeight, free] of [
    [800, 450, 1920, 1080],
    [600, 800, 1024, 768, { x: 0, y: 0, width: 540, height: 800 }],
  ]) {
    g.reset();
    g.layout(width, height, videoWidth, videoHeight, free);
    g.restore(view);
    const picture = g.zoomed();
    assert.equal(g.viewport.zoom, 3);
    assert.ok(Math.abs((width / 2 - picture.x) / picture.width - view.x) < 1e-9);
    assert.ok(Math.abs((height / 2 - picture.y) / picture.height - view.y) < 1e-9);
  }
});

test('desktop view clamps to the new frame and manual reset returns to the whole screen', t => {
  const { g } = setup(t);
  g.layout(400, 800, 1920, 1080);
  g.restore({ zoom: 2, x: 0.75, y: 0.75 });
  assert.deepEqual(g.zoomed(), { x: -400, y: 175, width: 800, height: 450 });
  g.reset();
  assert.deepEqual(g.view(), { zoom: 1, x: 0.5, y: 0.5 });
  assert.deepEqual(g.zoomed(), g.picture);
});

test('desktop view ignores initial cursor panning and follows the cursor again after a slide', t => {
  const { g, wait, slide } = setup(t);
  g.layout(400, 400, 400, 400);
  g.restore({ zoom: 3, x: 0.75, y: 0.75 });
  const before = g.zoomed();
  g.remote(0.1, 0.1);
  wait(1300);
  assert.deepEqual(g.zoomed(), before);
  g.touch([center], true);
  slide(center, 60, 300);
  g.touch([], false);
  wait(1300);
  g.remote(0, 0);
  assert.ok(g.cursor());
  assert.ok(g.viewport.panX < 0.25 && g.viewport.panY < 0.25);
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
  assert.equal(g.viewport.zoom.toFixed(2), '1.45');
  assert.deepEqual(events.map(e => e.button ?? e.kind), ['right', 'wheel']);
  assert.ok(events[1].deltaY < 0);
});

for (const counts of [false, true]) {
  test(`read only permits zoom and pan but never sends physical or touch input (${counts})`, t => {
    const { g, events, tap, wait } = setup(t, true, counts);
    tap(center);
    g.mode(true, false, false, true, counts);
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
    g.scroll(20);
    g.press('left', true);
    g.press('left', false);
    assert.equal(g.key(2017, true, false, false, false, false), false);
    assert.deepEqual(events, []);
    for (const pad of [true, false]) {
      g.mode(pad, false, false, true, counts);
      events.length = 0;
      tap(center);
      wait(100);
      tap(center);
      wait(100);
      g.touch([center], true);
      wait(600);
      g.touch([], false);
      wait(500);
      assert.deepEqual(events, ['chrome', 'chrome', 'chrome']);
    }
    g.reset();
    assert.equal(g.viewport.zoom, 1);
  });
}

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

for (const pad of [true, false]) {
  const mode = pad ? 'pointer mode' : 'direct touch';
  test('resizing or cancelling with pending work prevents late input from the old target, in ' + mode, t => {
    const { g, events, tap, wait } = setup(t, pad);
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
}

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

test('pointer mode sends identical normalized positions regardless of video resolution across drag, zoom, display switch and rotation', t => {
  const run = (videoWidth, videoHeight) => {
    const { g, events, tap, wait, slide } = setup(t);
    g.screenWidth = 1920;
    g.layout(400, 800, videoWidth, videoHeight);
    g.remote(0.25, 0.4);
    events.length = 0;

    // Plain slide.
    g.touch([center], true);
    slide(center, 80, 300);
    g.touch([], false);
    const afterSlide = { x: g.viewport.cursorX, y: g.viewport.cursorY };

    // Double-tap drag.
    tap(center);
    wait(100);
    g.touch([center], true);
    wait(200);
    slide(center, 60, 200);
    g.touch([], false);
    const afterDoubleTapDrag = { x: g.viewport.cursorX, y: g.viewport.cursorY };

    // Hold on-screen button drag.
    g.mode(true, true, false, true, false);
    g.press('left', true);
    g.touch([point(100, 400)], true);
    slide(point(100, 400), 50, 200);
    g.touch([], false);
    g.press('left', false);
    const afterButtonDrag = { x: g.viewport.cursorX, y: g.viewport.cursorY };

    // Zoomed slide with edge-follow pan.
    g.pinch(point(200, 400), 2);
    g.touch([point(100, 400)], true);
    slide(point(100, 400), 160, 400);
    g.touch([], false);
    const afterZoomEdge = { x: g.viewport.cursorX, y: g.viewport.cursorY, panX: g.viewport.panX };

    // Display switch (reset + new resolution) then slide.
    g.reset();
    g.layout(400, 800, videoWidth, videoHeight);
    g.touch([point(200, 400)], true);
    slide(point(200, 400), 60, 250);
    g.touch([], false);
    const afterSwitch = { x: g.viewport.cursorX, y: g.viewport.cursorY };

    // Screen rotation then slide.
    g.layout(800, 400, videoWidth, videoHeight);
    g.touch([point(300, 200)], true);
    slide(point(300, 200), 100, 250);
    g.touch([], false);
    const afterRotate = { x: g.viewport.cursorX, y: g.viewport.cursorY };

    wait(500);
    t.mock.timers.reset();
    return {
      events,
      afterSlide,
      afterDoubleTapDrag,
      afterButtonDrag,
      afterZoomEdge,
      afterSwitch,
      afterRotate,
    };
  };

  const full = run(1920, 1080);
  const half = run(960, 540);
  const third = run(640, 360);

  assert.equal(full.events.some(e => e.kind === 'mouseMoveRel'), false);
  const moves = full.events.filter(e => e.kind === 'mouseMove');
  assert.ok(moves.length > 0);
  assert.deepEqual(half.events, full.events);
  assert.deepEqual(third.events, full.events);
  assert.ok(full.afterZoomEdge.panX > 0.5);
  assert.equal(moves.at(-1).x, full.afterRotate.x);
  assert.equal(moves.at(-1).y, full.afterRotate.y);
});

test('pointer mode delivers the pointer position before pressing down to drag', t => {
  for (const counts of [true, false]) {
    const { g, events, wait, slide } = setup(t, true, counts);
    g.mode(true, true, false, true, counts);
    g.remote(0.2, 0.3);
    events.length = 0;

    // Move within the join window, then press the left button to drag from the new position.
    g.touch([center], true);
    wait(16);
    g.touch([point(240, 200)], false);
    g.press('left', true);
    slide(point(240, 200), 60, 250);
    g.touch([], false);
    g.press('left', false);
    wait(500);

    const firstMoveIndex = events.findIndex(e => e.kind === 'mouseMove');
    const downIndex = events.findIndex(e => e.kind === 'mouseButton' && e.action === 'down');
    const upIndex = events.findIndex(e => e.kind === 'mouseButton' && e.action === 'up');
    assert.ok(firstMoveIndex >= 0 && downIndex > firstMoveIndex && upIndex > downIndex);
    assert.equal(events[firstMoveIndex].x, events[downIndex].x);
    assert.equal(events[firstMoveIndex].y, events[downIndex].y);
    assert.ok(events[downIndex].x > 0.2);
    assert.equal(events[upIndex].x, g.viewport.cursorX);
    assert.equal(events[upIndex].y, g.viewport.cursorY);
    t.mock.timers.reset();
  }
});

test('external mouse carries matching click counts for consecutive presses on a counting host', t => {
  const { g, events, keys, wait } = setup(t, true, true);
  const clickAt = (p, button = 'left', hold = 40) => {
    g.mouse(p, button, true);
    wait(hold);
    g.mouse(p, button, false);
  };
  const buttonEvents = () => events.filter(e => e.kind === 'mouseButton');

  // Double-click and triple-click within 500 ms and 4 vp, with small jitter and moves in between.
  keys.tap('meta', 0);
  clickAt(point(200, 200));
  wait(120);
  g.mouse(point(202, 201));
  clickAt(point(203, 202)); // distance = hypot(3, 2) ~= 3.6 <= 4
  wait(120);
  clickAt(point(204, 200)); // distance = 4 <= 4
  assert.deepEqual(
    buttonEvents().map(e => [e.button, e.action, e.clicks, e.modifiers]),
    [
      ['left', 'down', 1, ['meta']],
      ['left', 'up', 1, undefined],
      ['left', 'down', 2, ['meta']],
      ['left', 'up', 2, undefined],
      ['left', 'down', 3, ['meta']],
      ['left', 'up', 3, undefined],
    ],
  );

  // Over 500 ms resets to 1.
  events.length = 0;
  wait(501);
  clickAt(point(200, 200));
  assert.deepEqual(buttonEvents().map(e => [e.action, e.clicks]), [['down', 1], ['up', 1]]);

  // Over 4 vp away resets to 1.
  events.length = 0;
  wait(100);
  clickAt(point(205, 200));
  assert.deepEqual(buttonEvents().map(e => [e.action, e.clicks]), [['down', 1], ['up', 1]]);

  // Different button resets the row, and right button counts its own consecutive clicks.
  events.length = 0;
  wait(100);
  clickAt(point(205, 200), 'right');
  wait(100);
  clickAt(point(205, 200), 'right');
  wait(100);
  clickAt(point(205, 200), 'left');
  assert.deepEqual(
    buttonEvents().map(e => [e.button, e.action, e.clicks]),
    [
      ['right', 'down', 1],
      ['right', 'up', 1],
      ['right', 'down', 2],
      ['right', 'up', 2],
      ['left', 'down', 1],
      ['left', 'up', 1],
    ],
  );

  // Drag keeps the same count on down and release (even out of bounds) and caps rapid clicks at 9.
  events.length = 0;
  wait(100);
  g.mouse(point(205, 200), 'left', true);
  g.mouse(point(260, 200));
  g.mouse(point(420, 200), 'left', false);
  assert.deepEqual(buttonEvents().map(e => [e.action, e.clicks]), [['down', 2], ['up', 2]]);

  events.length = 0;
  g.wheel(point(200, 200), 0, 10);
  for (let i = 1; i <= 11; i++) {
    clickAt(point(200, 200), 'left', 10);
    wait(10);
  }
  const downs = buttonEvents().filter(e => e.action === 'down').map(e => e.clicks);
  const ups = buttonEvents().filter(e => e.action === 'up').map(e => e.clicks);
  assert.deepEqual(downs, [1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 9]);
  assert.deepEqual(ups, downs);
});

test('external mouse omits click counts when the host does not count clicks', t => {
  const { g, events, wait } = setup(t, true, false);
  g.mouse(center, 'left', true);
  wait(30);
  g.mouse(center, 'left', false);
  wait(100);
  g.mouse(center, 'left', true);
  wait(30);
  g.mouse(center, 'left', false);
  const buttons = events.filter(e => e.kind === 'mouseButton');
  assert.deepEqual(buttons.map(e => e.action), ['down', 'up', 'down', 'up', 'doubleClick']);
  assert.ok(buttons.every(e => e.clicks === undefined));
});
