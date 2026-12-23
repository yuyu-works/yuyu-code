import assert from 'node:assert/strict';
import test from 'node:test';
import { TrackpadViewport } from '@yuyu/kit';
import { RemoteDesktopTrackpadTouch } from '../main/ets/state/RemoteDesktopTrackpadTouch.ts';

// The same hands as in the iPhone's RemoteDesktopTrackpadTouchTests.swift. Lengths are in vp and times
// in milliseconds. The touches come 60 times a second and not at all while a finger is still, and the
// time in between passes as in the app.
function play(counts, ...steps) {
  const trackpad = new RemoteDesktopTrackpadTouch();
  trackpad.counts = counts;
  const actions = [];
  let time = 100000;
  let x = 200;
  const at = () => ({ x, y: 300 });
  const pass = ms => {
    time += ms;
    while (trackpad.deadline !== undefined && trackpad.deadline < time) actions.push(...trackpad.wait(trackpad.deadline));
  };
  const hand = {
    down: () => actions.push(...trackpad.down(at(), time)),
    up: () => actions.push(...trackpad.up(at(), time)),
    cancel: () => actions.push(...trackpad.cancel()),
    steer: () => actions.push(...trackpad.steer()),
    rest: pass,
    tap: () => {
      hand.down();
      pass(60);
      hand.up();
    },
    slide: (length, speed) => {
      const count = Math.round(Math.abs(length) / speed * 60);
      for (let i = 0; i < count; i++) {
        pass(1000 / 60);
        x += length / count;
        actions.push(...trackpad.move(at(), time));
      }
    },
  };
  for (const [step, ...rest] of steps) hand[step](...rest);
  return actions;
}

// Both kinds of computer: `play` for one that counts clicks, and for one that does not.
const both = (...steps) => [play(true, ...steps), play(false, ...steps)];
const buttons = actions => actions.filter(a => a.kind !== 'move').map(a => a.kind + (a.again ? ' again' : ''));
// How far the finger took the pointer, before anything speeds that up.
const way = actions => actions.reduce((sum, a) => sum + (a.kind === 'move' ? a.dx : 0), 0);
const near = (actual, expected, where) => assert.ok(Math.abs(actual - expected) < 1e-9, `${where}: ${actual}`);

test('a slide only moves the pointer, however long the finger rested and however slow it is', () => {
  for (const rest of [0, 100, 500, 2000]) {
    for (const speed of [20, 60, 300, 1200]) {
      for (const actions of both(['down'], ['rest', rest], ['slide', 40, speed], ['rest', 1000],
        ['slide', -10, speed], ['up'], ['rest', 1000])) {
        const where = `${rest} ms, ${speed} vp/s`;
        assert.deepEqual(buttons(actions), [], where);
        // From where the finger came down, not from where it was found to slide.
        near(way(actions), 30, where);
      }
    }
  }
});

test('a slide soon after a tap only moves the pointer, and the tap still clicks', () => {
  for (const gap of [100, 200, 300]) {
    for (const speed of [15, 20, 60, 300, 1200]) {
      for (const actions of both(['tap'], ['rest', gap], ['down'], ['slide', 40, speed], ['up'], ['rest', 1000])) {
        const where = `${gap} ms, ${speed} vp/s`;
        // Where the pointer was, so before it moves.
        assert.equal(actions[0].kind, 'click', where);
        assert.deepEqual(buttons(actions), ['click'], where);
        near(way(actions), 40, where);
      }
    }
  }
});

test('the second tap stays in place to hold the button until it lifts', () => {
  const drag = both(['tap'], ['rest', 100], ['down'], ['rest', 200], ['slide', 60, 200], ['rest', 3000],
    ['slide', 9, 20], ['up'], ['rest', 1000]);
  assert.deepEqual(drag.map(buttons), [['click', 'press', 'release'], ['press', 'release']]);
  // It settles a little as it comes down.
  const settling = both(['tap'], ['rest', 100], ['down'], ['slide', 4, 60], ['rest', 200], ['slide', 60, 200], ['up']);
  assert.deepEqual(settling.map(buttons), [['click', 'press', 'release'], ['press', 'release']]);
  for (const actions of drag) near(way(actions), 69, 'drag');
  for (const actions of settling) near(way(actions), 60, 'settling');
  for (const actions of [...drag, ...settling]) assert.equal(actions.at(-1).kind, 'release');
  // Not long enough, or not in place.
  for (const steps of [[['rest', 100], ['slide', 60, 200]], [['slide', 8, 200], ['rest', 400], ['slide', 60, 200]]]) {
    assert.deepEqual(both(['tap'], ['rest', 100], ['down'], ...steps, ['up'], ['rest', 1000]).map(buttons),
      [['click'], ['click']]);
  }
});

test('a drag that is taken away lets go once', () => {
  const drag = [['tap'], ['rest', 100], ['down'], ['rest', 200]];
  for (const steps of [
    [...drag, ['cancel']],
    [...drag, ['slide', 30, 200], ['cancel'], ['slide', 30, 200], ['up'], ['rest', 1000]],
  ]) {
    const actions = both(...steps);
    assert.deepEqual(actions.map(buttons), [['click', 'press', 'release'], ['press', 'release']]);
    for (const list of actions) assert.equal(list.at(-1).kind, 'release');
  }
});

test('a tap clicks as the finger lifts, or once no second one can follow', () => {
  const taps = (...steps) => both(...steps).map(buttons);
  assert.deepEqual(taps(['tap']), [['click'], []]);
  assert.deepEqual(taps(['tap'], ['rest', 319]), [['click'], []]);
  assert.deepEqual(taps(['tap'], ['rest', 321]), [['click'], ['click']]);
  assert.deepEqual(taps(['tap'], ['rest', 300], ['tap']), [['click', 'click again'], ['doubleClick']]);
  assert.deepEqual(taps(['tap'], ['rest', 330], ['tap'], ['rest', 1000]), [['click', 'click'], ['click', 'click']]);
  assert.deepEqual(taps(['tap'], ['rest', 100], ['tap'], ['rest', 100], ['tap'], ['rest', 1000]),
    [['click', 'click again', 'click again'], ['doubleClick', 'click']]);
  // Fingers slip.
  assert.deepEqual(taps(['down'], ['slide', 8, 100], ['up'], ['rest', 1000]), [['click'], ['click']]);
  assert.deepEqual(taps(['tap'], ['rest', 100], ['down'], ['slide', 8, 100], ['up'], ['rest', 1000]),
    [['click', 'click again'], ['doubleClick']]);
  // One that only rests asks for nothing, even if it trembles.
  assert.deepEqual(both(['down'], ['rest', 500], ['slide', 1, 60], ['slide', -1, 60], ['up'], ['rest', 1000]), [[], []]);
});

test('a second finger takes no click away and adds none', () => {
  const taps = (...steps) => both(...steps).map(buttons);
  assert.deepEqual(taps(['down'], ['rest', 50], ['cancel'], ['up'], ['rest', 1000]), [[], []]);
  // The click that waited comes at once, before what the two fingers do.
  assert.deepEqual(taps(['tap'], ['rest', 100], ['down'], ['cancel']), [['click'], ['click']]);
  assert.deepEqual(taps(['tap'], ['rest', 100], ['cancel']), [['click'], ['click']]);
  assert.deepEqual(taps(['tap'], ['rest', 100], ['down'], ['cancel'], ['up'], ['rest', 1000]), [['click'], ['click']]);
  // The next tap is the first of its own.
  assert.deepEqual(taps(['tap'], ['rest', 100], ['down'], ['cancel'], ['tap'], ['rest', 1000]),
    [['click', 'click'], ['click', 'click']]);
});

test('with an on-screen button down the finger only moves the pointer', () => {
  const taps = (...steps) => both(...steps).map(buttons);
  assert.deepEqual(taps(['down'], ['steer'], ['rest', 100], ['up'], ['rest', 1000]), [[], []]);
  assert.deepEqual(taps(['tap'], ['rest', 100], ['down'], ['steer'], ['rest', 500], ['slide', 40, 200], ['up']),
    [['click'], ['click']]);
  // It takes over what the finger holds.
  assert.deepEqual(taps(['tap'], ['rest', 100], ['down'], ['rest', 200], ['steer'], ['slide', 40, 200], ['up']),
    [['click', 'press'], ['press']]);
  // There is no tap to tell from, so a short way does. One that trembles still moves nothing.
  for (const actions of both(['down'], ['steer'], ['slide', 1.5, 60], ['up'])) near(way(actions), 0, 'trembles');
  for (const actions of both(['down'], ['steer'], ['slide', 3, 60], ['up'])) near(way(actions), 3, 'steers');
});

// How far the pointer goes when a finger that rested slides 240 vp evenly, and its touches come after
// these times. Each tells where the finger is by then, or where it was when that touch was due.
function reach(speed, times, asDue = false, rest = 0) {
  const trackpad = new RemoteDesktopTrackpadTouch();
  const actions = trackpad.down({ x: 0, y: 0 }, 0);
  const step = speed / 1000 * times.reduce((sum, ms) => sum + ms, 0) / times.length;
  let time = rest;
  for (let i = 0; i < Math.round(240 / step); i++) {
    time += times[i % times.length];
    actions.push(...trackpad.move({ x: asDue ? (i + 1) * step : (time - rest) * speed / 1000, y: 0 }, time));
  }
  return actions.reduce((sum, a) => sum + TrackpadViewport.accelerateDelta(a.dx, a.dy, 1, a.ms).x, 0);
}

test('uneven touches take the pointer as far as even ones', () => {
  for (const speed of [100, 200, 400, 600, 800]) {
    const even = reach(speed, [1000 / 60]);
    for (const times of [[4, 29.3], [2, 2, 46], [8.3], [8.3, 25], [12, 21.4, 16.6]]) {
      for (const asDue of [false, true]) {
        const ratio = reach(speed, times, asDue) / even;
        assert.ok(Math.abs(ratio - 1) < 0.1, `${times} at ${speed}, as due ${asDue}: ${ratio}`);
      }
    }
    const rested = reach(speed, [1000 / 60], false, 2000) / even;
    assert.ok(Math.abs(rested - 1) < 0.1, `rested, at ${speed}: ${rested}`);
  }
});
