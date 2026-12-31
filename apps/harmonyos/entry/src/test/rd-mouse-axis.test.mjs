import assert from 'node:assert/strict';
import test from 'node:test';
import { TrackpadViewport } from '@yuyu/kit';
import { DesktopMouseAxis } from '../main/ets/state/DesktopMouseAxis.ts';

const origin = { x: 120, y: 195 };
const pad = {
  phase: 'update', source: 'touchpad', device: 7, ...origin, horizontal: 0, vertical: 0, pinchScale: 0,
};
const mouse = { ...pad, source: 'mouse', scrollStep: 3 };
const wheel = (deltaX, deltaY, point = origin) => ({ point, deltaX, deltaY });
const target = (view, point) => view.screenToDesktopNormalized(point.x, point.y, 0, 0, 400, 400);

test('a Windows notch is 40 regardless of wheel settings, zoom or density, at the current cursor', () => {
  const axis = new DesktopMouseAxis();
  assert.deepEqual(axis.step({
    ...mouse, phase: 'begin', vertical: -45, horizontal: 90, density: 3,
  }, 1920, 400, false), wheel(80, -40));
  const here = { x: 140, y: 225 };
  assert.deepEqual(axis.step({
    ...mouse, ...here, scrollStep: 5, vertical: 75, horizontal: -150,
  }, 1920, 800, false), wheel(-80, 40, here));
  assert.deepEqual(axis.step({ ...mouse, scrollStep: undefined, vertical: 15 }, 800, 400, false), wheel(0, 40));
  assert.deepEqual(axis.step({ ...mouse, phase: 'end', vertical: 15 }, 800, 400, false), undefined);
  assert.equal(axis.coast('begin', 0, 15), undefined);
});

test('a Mac scrolls by the configured wheel distance in vp scaled to the zoomed picture', () => {
  const axis = new DesktopMouseAxis();
  // Three lines of 21 vp each, with the picture shown at half its logical width.
  assert.deepEqual(axis.step({
    ...mouse, vertical: 45, horizontal: -90, density: 3,
  }, 1600, 800, true), wheel(-252, 126));
  assert.deepEqual(axis.step({ ...mouse, vertical: -45 }, 1600, 1600, true), wheel(0, -63));
});

test('smooth wheel movement follows desktop distance and never turns a partial notch into a full one', () => {
  const axis = new DesktopMouseAxis();
  // 7.5 degrees = 10.5 vp, then Windows takes 0.4 units per vp here.
  assert.deepEqual(axis.step({ ...mouse, horizontal: 7.5, vertical: -45 }, 400, 400, false), wheel(4, -40));
  assert.deepEqual(axis.step({ ...mouse, horizontal: -45, vertical: 7.5 }, 400, 400, false), wheel(-40, 4));
});

test('touchpad scroll stays in the starting pane even if subsequent coordinates move into a bar', () => {
  const axis = new DesktopMouseAxis();
  const view = new TrackpadViewport();
  assert.equal(axis.step({ ...pad, phase: 'begin' }, 400, 400, true), undefined);
  for (const y of [225, 410]) {
    const step = axis.step({ ...pad, x: 190, y, horizontal: 12, vertical: -30 }, 400, 400, true);
    assert.deepEqual(step, wheel(12, -30));
    assert.deepEqual(target(view, step.point), { x: 0.3, y: 0.4875 });
  }
  assert.equal(axis.step({ ...pad, phase: 'end' }, 400, 400, true), undefined);
  const next = { x: 210, y: 310 };
  assert.deepEqual(axis.step({ ...pad, ...next, vertical: 5 }, 400, 400, true), wheel(0, 5, next));
});

test('touchpad input keeps signed fractions on both axes, follows system direction and ignores mouse steps', () => {
  const axis = new DesktopMouseAxis();
  const move = (horizontal, vertical) =>
    axis.step({ ...pad, density: 2, scrollStep: 3, horizontal, vertical }, 1000, 400, false);
  assert.equal(move(1, -1), undefined);
  assert.deepEqual(move(1, 1), wheel(1, 0));
  assert.deepEqual(move(-4, 3), wheel(-2, 1));
  assert.deepEqual(move(0, 1), wheel(0, 1));
  assert.deepEqual(move(0, 90), wheel(0, 45));
  assert.deepEqual(move(0, -90), wheel(0, -45));
});

test('pinch uses the initial cursor and successive scale ratios without also scrolling', () => {
  const axis = new DesktopMouseAxis();
  const pinch = (pinchScale, x, phase = 'update') =>
    axis.step({ ...pad, x, phase, pinchScale, vertical: 45 }, 400, 400, false);
  let view = new TrackpadViewport();
  const before = target(view, origin);
  assert.equal(pinch(1, origin.x, 'begin'), undefined);
  for (const [scale, factor, x] of [[1.5, 1.5, 90], [3, 2, 45], [1.5, 0.5, 90]]) {
    const step = pinch(scale, x);
    assert.deepEqual(step, { ...wheel(0, 0), factor });
    view = view.applyPinchZoom(step.factor, step.point.x / 400, step.point.y / 400);
    assert.equal(view.zoom, scale);
    const after = target(view, origin);
    assert.ok(Math.hypot(before.x - after.x, before.y - after.y) < 1e-12);
  }
  assert.equal(pinch(1.5, 90), undefined);
  assert.equal(pinch(1.5, 90, 'end'), undefined);
  assert.equal(axis.coast('begin', 0, 100), undefined);
  assert.deepEqual(pinch(2, 180, 'begin'), { ...wheel(0, 0, { x: 180, y: 195 }), factor: 2 });
});

test('only system coasting after a touchpad scroll continues the same position, scale and fractions', () => {
  const axis = new DesktopMouseAxis();
  assert.equal(axis.coast('begin', 200, 200), undefined);
  assert.equal(axis.step({ ...pad, phase: 'begin', density: 4, horizontal: 1, vertical: -1 }, 800, 400, true),
    undefined);
  assert.equal(axis.step({ ...pad, phase: 'end', x: 400, y: 400 }, 1920, 400, false), undefined);
  assert.equal(axis.coast('update', 80, 80), undefined);
  assert.deepEqual(axis.coast('begin', 3, -7), wheel(2, -4));
  assert.deepEqual(axis.coast('update', 2, -4), wheel(1, -2));
  assert.equal(axis.coast('update', 0, 0), undefined);
  assert.equal(axis.coast('end', 5, 5), undefined);
  assert.equal(axis.coast('update', 10, 10), undefined);
  assert.equal(axis.coast('begin', 10, 10), undefined);
});

test('a click blocks a late coast and a stale coast end cannot stop a new scroll', () => {
  const axis = new DesktopMouseAxis();
  const move = e => axis.step({ ...pad, ...e }, 400, 400, true);
  assert.deepEqual(move({ vertical: 8 }), wheel(0, 8));
  move({ phase: 'end' });
  axis.reset();
  assert.equal(axis.coast('begin', 1, 3), undefined);
  const next = { x: 200, y: 300 };
  move({ ...next, phase: 'begin', vertical: 0.5 });
  assert.equal(axis.coast('end', 0, 0), undefined);
  assert.deepEqual(move({ vertical: 0.5 }), wheel(0, 1, next));
});

test('click, cancellation, a new wheel and another device all cut off coasting and discard old fractions', () => {
  for (const change of ['click', 'cancel', 'wheel', 'device', 'begin']) {
    const axis = new DesktopMouseAxis();
    const move = e => axis.step({ ...pad, ...e }, 400, 400, true);
    assert.equal(move({ phase: 'begin', vertical: 0.75 }), undefined);
    if (change === 'cancel') {
      move({ phase: 'cancel' });
    } else {
      move({ phase: 'end' });
      assert.equal(axis.coast('begin', 0, 0), undefined);
      if (change === 'click') axis.reset();
      if (change === 'wheel') assert.deepEqual(move({ ...mouse, vertical: 15 }), wheel(0, 21));
      if (change === 'device') move({ device: 8, x: 230 });
      if (change === 'begin') move({ phase: 'begin', x: 230 });
    }
    assert.equal(axis.coast('update', 4, 4), undefined);
    const device = change === 'device' ? 8 : 7;
    assert.equal(move({ device, x: 230, vertical: 0.5 }), undefined);
    assert.deepEqual(move({ device, vertical: 0.5 }), wheel(0, 1, { x: 230, y: 195 }));
  }
});

test('changing the device mid-gesture resets the pinch reference and ignores a late end from the old one', () => {
  const axis = new DesktopMouseAxis();
  const move = e => axis.step({ ...pad, ...e }, 400, 400, true);
  assert.deepEqual(move({ pinchScale: 2 }), { ...wheel(0, 0), factor: 2 });
  const point = { x: 240, y: 230 };
  assert.deepEqual(move({ device: 8, ...point, pinchScale: 1.5 }), { ...wheel(0, 0, point), factor: 1.5 });
  assert.equal(move({ phase: 'end' }), undefined);
  assert.deepEqual(move({ device: 8, pinchScale: 3 }), { ...wheel(0, 0, point), factor: 2 });
});
