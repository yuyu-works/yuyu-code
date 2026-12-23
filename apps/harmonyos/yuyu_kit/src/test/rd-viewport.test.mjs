import test from 'node:test';
import assert from 'node:assert/strict';
import { RemoteDesktopStickyModifiers, TrackpadViewport } from '../main/ets/remote-desktop/TrackpadViewport.ts';

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `Expected ${expected}, got ${actual}`);
}

test('trackpad gain is nonlinear, direction-preserving and capped for quick swipes', () => {
  const accelerate = TrackpadViewport.accelerateDelta;
  near(accelerate(1, 0).x, 0.96);
  near(accelerate(3, -4).x, 3 * (0.72 + 0.24 * Math.pow(5, 0.55)));
  near(accelerate(3, -4).y, -4 * (0.72 + 0.24 * Math.pow(5, 0.55)));
  near(accelerate(100, 0).x, 285);
  near(accelerate(100, 0, 0.5).x, 142.5);
  assert.deepEqual(accelerate(NaN, 10), { x: 0, y: 0 });
  assert.deepEqual(accelerate(1, 0, -1), accelerate(1, 0));
});

test('trackpad gain goes by how fast the finger is, not by how often it is told of', () => {
  const accelerate = TrackpadViewport.accelerateDelta;
  const frame = 1000 / 60;
  const usual = accelerate(3, -4);
  near(accelerate(3, -4, 1, frame).x, usual.x);
  for (const share of [0.25, 0.5, 2, 3]) {
    const step = accelerate(3 * share, -4 * share, 1, frame * share);
    near(step.x / share, usual.x);
    near(step.y / share, usual.y);
  }
  assert.ok(accelerate(3, -4, 1, 2 * frame).x < usual.x);
  for (const ms of [0, -1, NaN, Infinity]) assert.deepEqual(accelerate(3, -4, 1, ms), usual);
  const start = new TrackpadViewport();
  const slow = start.applyTrackpadDelta(10, 0, 1000, 1000, 1000, 1000, 2, 500);
  near(slow.remoteDx, 2 * accelerate(10, 0, 1, 500).x);
  near(slow.state.cursorX, 0.5 + slow.remoteDx / 1000);
});

test('trackpad scales logical deltas by zoom and clamps local cursor independently', () => {
  const start = new TrackpadViewport({ cursorX: 0.95, cursorY: 0.05 });
  const move = start.applyTrackpadDelta(600, -600, 1000, 1000, 1920, 1080);
  assert.equal(move.state.cursorX, 1);
  assert.equal(move.state.cursorY, 0);
  near(move.remoteDx, 1.71 * 1920);
  near(move.remoteDy, -1.71 * 1080);
  assert.equal(start.cursorX, 0.95);
  const zoomed = start.applyPinchZoom(2).applyTrackpadDelta(600, -600, 1000, 1000, 1920, 1080);
  near(zoomed.remoteDx, move.remoteDx / 2);
  near(zoomed.remoteDy, move.remoteDy / 2);
  assert.equal(zoomed.state.panX, 0.75);
  assert.equal(zoomed.state.panY, 0.25);
  const invalid = start.applyTrackpadDelta(0, Infinity, 0, 0, 0, 0);
  assert.deepEqual(invalid, { state: start, remoteDx: 0, remoteDy: 0 });
});

test('pinching preserves the focal point and panning cannot expose space outside the desktop', () => {
  const initial = new TrackpadViewport({ cursorX: 0.75, cursorY: 0.25 });
  const zoomed = initial.applyPinchZoom(2, 0.75, 0.25);
  assert.deepEqual(zoomed.screenToDesktopNormalized(750, 250, 0, 0, 1000, 1000), { x: 0.75, y: 0.25 });
  const panned = zoomed.applyDirectPan(0.25, -0.25);
  assert.equal(panned.panX, 0.5);
  assert.equal(panned.panY, 0.5);
  assert.deepEqual(initial.applyPinchZoom(2, 0.75, 0.25, 0.25, -0.25), panned);
  const limit = panned.applyPinchZoom(10).applyDirectPan(2, -2);
  assert.equal(limit.zoom, 4);
  assert.equal(limit.panX, 0.125);
  assert.equal(limit.panY, 0.875);
  assert.deepEqual(limit.applyPinchZoom(0.1), initial);
  assert.deepEqual(limit.resetZoom(), initial);
  assert.deepEqual(initial.applyPinchZoom(NaN), initial);
});

test('edge follow respects the inner 14% margin and can be disabled for host cursor updates', () => {
  const zoomed = new TrackpadViewport({ zoom: 2 });
  const follow = zoomed.withRemoteCursor(0.74, 0.26);
  near(follow.panX, 0.56);
  near(follow.panY, 0.44);
  const cursor = follow.desktopToViewportNormalized(follow.cursorX, follow.cursorY);
  near(cursor.x, 0.86);
  near(cursor.y, 0.14);
  const fixed = zoomed.withRemoteCursor(1, 0, false);
  assert.deepEqual(fixed.desktopToViewportNormalized(1, 0), { x: 1.5, y: -0.5 });
  assert.deepEqual(fixed.withRemoteCursor(NaN, Infinity, false), fixed);
});

test('each edge of a zoomed picture can be moved into the free part of the screen', () => {
  // A toolbar covers the last tenth of the picture, and there is room before it.
  const whole = new TrackpadViewport({ frame: { left: -0.2, top: 0, right: 0.9, bottom: 1 } });
  const start = view => view.desktopToViewportNormalized(0, 0);
  const end = view => view.desktopToViewportNormalized(1, 1);
  assert.deepEqual([start(whole), end(whole)], [{ x: 0, y: 0 }, { x: 1, y: 1 }]);
  const zoomed = whole.applyPinchZoom(2);
  near(start(zoomed.applyDirectPan(9, 9)).x, -0.2);
  near(start(zoomed.applyDirectPan(9, 9)).y, 0);
  near(end(zoomed.applyDirectPan(-9, -9)).x, 0.9);
  near(end(zoomed.applyDirectPan(-9, -9)).y, 1);
  // It fits in there as long as it is not much larger, and then it cannot be moved.
  const small = whole.applyPinchZoom(1.05);
  near(end(small).x, 0.9);
  assert.equal(small.applyDirectPan(9, 0).panX, small.panX);
  // The pointer stays out from under the toolbar.
  const pointer = view => view.desktopToViewportNormalized(view.cursorX, view.cursorY).x;
  near(pointer(zoomed.withRemoteCursor(0.8, 0.5)), 0.9 - 0.14 * 1.1);
  near(pointer(zoomed.withRemoteCursor(1, 0.5)), 0.9);
  assert.deepEqual(zoomed.resetZoom(), whole);
});

test('projection inverts the viewport, also beside its unzoomed place, and handles missing layout data', () => {
  const zoomed = new TrackpadViewport({ zoom: 2, cursorX: 0.3, cursorY: 0.5 });
  assert.deepEqual(zoomed.screenToDesktopNormalized(0, 0, 100, 0, 800, 600), { x: 0.1875, y: 0.25 });
  assert.deepEqual(zoomed.screenToDesktopNormalized(0, 0, 100, 0, 0, 600), { x: 0.3, y: 0.5 });
  for (const state of [zoomed, zoomed.applyDirectPan(0.3, 0.1), zoomed.applyPinchZoom(2)]) {
    for (const x of [40, 100, 250, 500, 900]) {
      const desktop = state.screenToDesktopNormalized(x, 327, 100, 27, 800, 600);
      const projected = state.desktopToViewportNormalized(desktop.x, desktop.y);
      near(projected.x, (x - 100) / 800);
      near(projected.y, 0.5);
    }
  }
});

test('modifier taps keep per-key timing, consume one-shots and retain locks in wire order', () => {
  const keys = new RemoteDesktopStickyModifiers();
  keys.tap('shift', 950);
  keys.tap('ctrl', 1000);
  keys.tap('meta', 1090);
  keys.tap('ctrl', 1350);
  keys.tap('shift', 1351);
  assert.equal(keys.modeOf('shift'), 'off');
  assert.equal(keys.modeOf('ctrl'), 'locked');
  assert.equal(keys.modeOf('meta'), 'one-shot');
  assert.deepEqual(keys.activeModifiers(), ['meta', 'ctrl']);
  keys.consumeOneShot();
  assert.deepEqual(keys.activeModifiers(), ['ctrl']);
  keys.tap('ctrl', 1400);
  assert.deepEqual(keys.activeModifiers(), []);
  keys.tap('alt', 1500);
  keys.tap('alt', 1400);
  assert.equal(keys.modeOf('alt'), 'off');
  keys.tap('meta', 1600, true);
  assert.equal(keys.modeOf('meta'), 'locked');
  keys.clearAll();
  assert.deepEqual(keys.activeModifiers(), []);
});

test('held modifiers go with a press or a key, and one that was tapped once is used up by it', () => {
  const keys = new RemoteDesktopStickyModifiers();
  const press = extra => ({ kind: 'mouseButton', button: 'left', action: 'down', ...extra });
  const sent = event => {
    const used = keys.attach(event);
    return [used, event.modifiers];
  };
  assert.deepEqual(sent(press()), [false, undefined]);
  assert.deepEqual(sent(press({ modifiers: ['alt'] })), [false, ['alt']]);
  keys.tap('shift', 0, true);
  keys.tap('meta', 10);
  assert.deepEqual(sent(press({ action: 'up' })), [false, undefined]);
  assert.deepEqual(sent({ kind: 'mouseMove', x: 0, y: 0 }), [false, undefined]);
  // Another modifier key joins them.
  assert.deepEqual(sent({ kind: 'key', code: 'ControlLeft', action: 'down' }), [false, ['meta', 'shift']]);
  assert.deepEqual(sent(press({ modifiers: ['meta', 'alt'] })), [true, ['meta', 'shift', 'alt']]);
  assert.deepEqual(sent({ kind: 'key', code: 'KeyA', action: 'press' }), [true, ['shift']]);
});
