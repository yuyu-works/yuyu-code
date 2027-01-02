import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CANVAS_MAX_AUTO_OPENS,
  CANVAS_MAX_LIVE_FRAMES,
  CANVAS_STILL_MAX_RAW_BYTES,
  canvasLowMemoryPauseUntil,
  clampAutoOpenCountForRetry,
  clampCanvasPageIndex,
  computeCanvasStillSize,
  isCanvasLowMemoryPaused,
  isCanvasStillUniformPixels,
  planCanvasReconnectRetries,
  planCanvasStillTrim,
  resolveInFlightCanvasCapture,
  selectLiveCanvasFrames,
  selectNextCanvasCapture,
  shouldRetryUniformCanvasStill,
} from '../main/ets/model/CanvasStillPlan.ts';

function rowFrames(count, w = 400, h = 800, gap = 40) {
  return Array.from({ length: count }, (_, i) => ({
    index: i,
    x: i * (w + gap),
    y: 0,
    width: w,
    height: h,
    eligible: true,
  }));
}

test('7 frames overview captures center-out one by one and keeps only selected live once captured', () => {
  const frames = rowFrames(7);
  const vp = { panX: 20, panY: 100, zoom: 0.12, fitZoom: 0.12, width: 400, height: 800 };
  const order = [];
  const captured = new Set([0]);
  const opens = new Map();
  for (;;) {
    const next = selectNextCanvasCapture(frames, vp, 0, captured, new Set(), new Set(), false, opens);
    if (next === null) break;
    const live = selectLiveCanvasFrames(frames, vp, 0, next, new Set(), new Set(), false);
    assert.deepEqual(live, [0, next]);
    assert.ok(live.length <= CANVAS_MAX_LIVE_FRAMES);
    opens.set(next, (opens.get(next) ?? 0) + 1);
    order.push(next);
    captured.add(next);
  }
  assert.deepEqual(order, [3, 2, 4, 1, 5, 6]);
  assert.equal(selectNextCanvasCapture(frames, vp, 0, captured, new Set(), new Set(), false, opens), null);
  assert.deepEqual(selectLiveCanvasFrames(frames, vp, 0, null, new Set(), new Set(), false), [0]);
});

test('30 frames skip beyond 1.5 screens and wake up to 3 live when zoomed in', () => {
  const frames = rowFrames(30);
  const zoomedVp = { panX: 0, panY: 50, zoom: 0.5, fitZoom: 0.03, width: 400, height: 800 };
  const reachable = [];
  const captured = new Set([0]);
  for (;;) {
    const next = selectNextCanvasCapture(frames, zoomedVp, 0, captured, new Set(), new Set(), false);
    if (next === null) break;
    reachable.push(next);
    captured.add(next);
  }
  assert.deepEqual(reachable, [1, 2, 3, 4]);

  assert.deepEqual(selectLiveCanvasFrames(frames, zoomedVp, 0, null, new Set(), new Set(), false), [0, 1]);
  const wideVp = { panX: 0, panY: 50, zoom: 0.5, fitZoom: 0.03, width: 700, height: 800 };
  assert.deepEqual(selectLiveCanvasFrames(frames, wideVp, 0, 3, new Set(), new Set(), false), [0, 3, 1]);
  assert.deepEqual(selectLiveCanvasFrames(frames, wideVp, 0, null, new Set(), new Set(), false), [0, 1, 2]);

  const pannedVp = { ...zoomedVp, panX: -25 * 220 };
  assert.equal(selectNextCanvasCapture(frames, pannedVp, 0, captured, new Set(), new Set(), false), 25);
});

test('selected at last stays live while capture fills visible center first', () => {
  const frames = rowFrames(7);
  const vp = { panX: 20, panY: 100, zoom: 0.12, fitZoom: 0.12, width: 400, height: 800 };
  const next = selectNextCanvasCapture(frames, vp, 6, new Set(), new Set(), new Set(), false);
  assert.equal(next, 3);
  assert.deepEqual(selectLiveCanvasFrames(frames, vp, 6, next, new Set(), new Set(), false), [6, 3]);

  const thirty = rowFrames(30);
  const zoomedLeft = { panX: 0, panY: 50, zoom: 0.5, fitZoom: 0.03, width: 700, height: 800 };
  assert.deepEqual(selectLiveCanvasFrames(thirty, zoomedLeft, 29, null, new Set(), new Set(), false), [29, 1, 2]);
});

test('focused mode, paused, stopped process, and failed fetches are excluded from live and capture', () => {
  const frames = rowFrames(7);
  const vp = { panX: 20, panY: 100, zoom: 0.5, fitZoom: 0.12, width: 1000, height: 800 };

  assert.deepEqual(selectLiveCanvasFrames(frames, vp, 0, 1, new Set(), new Set(), true), []);
  assert.equal(selectNextCanvasCapture(frames, vp, 0, new Set(), new Set(), new Set(), true), null);

  assert.deepEqual(selectLiveCanvasFrames(frames, vp, 0, 1, new Set(), new Set([0, 1]), false), [2, 3, 4]);
  assert.equal(selectNextCanvasCapture(frames, vp, 0, new Set(), new Set(), new Set([0, 1]), false), 2);

  assert.deepEqual(
    selectLiveCanvasFrames(frames, vp, 0, null, new Set([0, 2]), new Set([4, 5, 6]), false),
    [1, 3],
  );
  assert.equal(selectNextCanvasCapture(frames, vp, 0, new Set(), new Set([0, 2]), new Set(), false), 1);

  assert.deepEqual(planCanvasReconnectRetries(new Set([0, 2]), new Set()), [0, 2]);
  assert.deepEqual(planCanvasReconnectRetries(new Set([0, 2]), new Set([0, 2])), []);
});

test('interrupted capture retries until still exists and stops at 3 auto opens', () => {
  const frames = rowFrames(7);
  const vp = { panX: 20, panY: 100, zoom: 0.12, fitZoom: 0.12, width: 400, height: 800 };
  const captured = new Set([0]);
  const opens = new Map();

  assert.equal(selectNextCanvasCapture(frames, vp, 0, captured, new Set(), new Set(), false, opens), 3);
  opens.set(3, 1);

  // Short pause keeps in-flight capture running without starting a new one.
  assert.equal(
    resolveInFlightCanvasCapture(frames, vp, 0, 3, captured, new Set(), new Set(), true, false),
    3,
  );
  assert.equal(selectNextCanvasCapture(frames, vp, 0, captured, new Set(), new Set(), true, opens), null);

  // Hard pause releases frame 3 without marking it captured; returning retries it, and once captured it does not reopen.
  assert.equal(
    resolveInFlightCanvasCapture(frames, vp, 0, 3, captured, new Set(), new Set(), false, true),
    null,
  );
  assert.equal(selectNextCanvasCapture(frames, vp, 0, captured, new Set(), new Set(), false, opens), 3);
  opens.set(3, 2);
  captured.add(3);
  assert.equal(selectNextCanvasCapture(frames, vp, 0, captured, new Set(), new Set(), false, opens), 2);

  // Reaching CANVAS_MAX_AUTO_OPENS stops further automatic opens.
  opens.set(2, CANVAS_MAX_AUTO_OPENS);
  assert.equal(selectNextCanvasCapture(frames, vp, 0, captured, new Set(), new Set(), false, opens), 4);
});

test('trim shrinks before evicting, caps offscreen at 320px on low memory, and allows evicted recapture', () => {
  const frames = rowFrames(30);
  const vp = { panX: 0, panY: 50, zoom: 0.5, fitZoom: 0.03, width: 700, height: 800 };
  const fullEntries = [0, 1, 2, 10, 20, 29].map((index) => ({
    index,
    widthPx: 800,
    heightPx: 1600,
    bytes: 4000,
    shrunk: false,
  }));

  // Over budget: shrink farthest 2 to half width, evict none.
  const overBudget = planCanvasStillTrim(frames, vp, fullEntries, 18_000, false);
  assert.deepEqual(overBudget.shrink, [
    { index: 29, widthPx: 400, heightPx: 800 },
    { index: 20, widthPx: 400, heightPx: 800 },
  ]);
  assert.deepEqual(overBudget.evict, []);

  // Low memory under budget: shrink offscreen frames to <= 320px wide, evict none.
  const lowMem = planCanvasStillTrim(frames, vp, fullEntries, 100_000, true);
  assert.deepEqual(lowMem.shrink, [
    { index: 29, widthPx: 320, heightPx: 640 },
    { index: 20, widthPx: 320, heightPx: 640 },
    { index: 10, widthPx: 320, heightPx: 640 },
  ]);
  assert.deepEqual(lowMem.evict, []);

  // Already shrunk and still over budget: evict farthest 2.
  const shrunkEntries = [0, 1, 2, 10, 20, 29].map((index) => ({
    index,
    widthPx: 320,
    heightPx: 640,
    bytes: 1000,
    shrunk: true,
  }));
  const evicted = planCanvasStillTrim(frames, vp, shrunkEntries, 4000, false);
  assert.deepEqual(evicted.shrink, []);
  assert.deepEqual(evicted.evict, [29, 20]);

  // Evicted frame 29 is recaptured when panned into range.
  const pannedTo29 = { ...vp, panX: -28 * 220 };
  assert.equal(
    selectNextCanvasCapture(frames, pannedTo29, 0, new Set([0, 1, 2, 10]), new Set(), new Set(), false, new Map([[29, 1]])),
    29,
  );
});

test('low-memory pause recovers after 10 seconds or next gesture', () => {
  const frames = rowFrames(7);
  const vp = { panX: 20, panY: 100, zoom: 0.12, fitZoom: 0.12, width: 400, height: 800 };
  const pauseUntil = canvasLowMemoryPauseUntil(1_000);
  assert.equal(pauseUntil, 11_000);

  assert.equal(isCanvasLowMemoryPaused(pauseUntil, 5_000), true);
  assert.equal(selectNextCanvasCapture(frames, vp, 0, new Set([0]), new Set(), new Set(), true), null);

  assert.equal(isCanvasLowMemoryPaused(pauseUntil, 11_000), false);
  assert.equal(selectNextCanvasCapture(frames, vp, 0, new Set([0]), new Set(), new Set(), false), 3);

  assert.equal(isCanvasLowMemoryPaused(0, 2_000), false);
});

test('still size uses fit width * density * 2 capped at 1200px and caps tall 5000px page', () => {
  assert.deepEqual(computeCanvasStillSize(390, 844, 80, 3), { widthPx: 480, heightPx: 1039 });
  assert.deepEqual(computeCanvasStillSize(1280, 800, 360, 3), { widthPx: 1200, heightPx: 750 });

  // Tall 390x5000 page must clamp height at 3000px while preserving aspect ratio (width -> 234px).
  const tall = computeCanvasStillSize(390, 5000, 390, 3);
  assert.deepEqual(tall, { widthPx: 234, heightPx: 3000 });
  assert.ok(tall.widthPx * tall.heightPx * 4 <= CANVAS_STILL_MAX_RAW_BYTES);
});

test('background and low memory reduce zoomed live frames to selected only', () => {
  const frames = rowFrames(30);
  const zoomedWideVp = { panX: 0, panY: 50, zoom: 0.5, fitZoom: 0.03, width: 700, height: 800 };
  assert.deepEqual(selectLiveCanvasFrames(frames, zoomedWideVp, 0, null, new Set(), new Set(), false), [0, 1, 2]);
  assert.deepEqual(selectLiveCanvasFrames(frames, zoomedWideVp, 0, 3, new Set(), new Set(), false, true, false), [0]);
  assert.deepEqual(selectLiveCanvasFrames(frames, zoomedWideVp, 0, 3, new Set(), new Set(), false, false, true), [0]);
});

test('in-flight capture out of range is dropped and shrunk visible frame upgrades to crisp', () => {
  const frames = rowFrames(30);
  const zoomedVp = { panX: 0, panY: 50, zoom: 0.5, fitZoom: 0.03, width: 400, height: 800 };

  assert.equal(resolveInFlightCanvasCapture(frames, zoomedVp, 0, 25, new Set(), new Set(), new Set(), false, false), null);
  assert.equal(resolveInFlightCanvasCapture(frames, zoomedVp, 0, 25, new Set(), new Set(), new Set(), true, false), 25);

  const allCaptured = new Set(Array.from({ length: 30 }, (_, i) => i));
  assert.equal(selectNextCanvasCapture(frames, zoomedVp, 0, allCaptured, new Set(), new Set(), false, undefined, undefined, new Set([10])), null);
  assert.equal(selectNextCanvasCapture(frames, zoomedVp, 0, allCaptured, new Set(), new Set(), false, undefined, undefined, new Set([1, 10])), 1);
  assert.equal(resolveInFlightCanvasCapture(frames, zoomedVp, 0, 1, allCaptured, new Set(), new Set(), false, false, new Set([1])), 1);
  const missing2 = new Set(allCaptured);
  missing2.delete(2);
  assert.equal(selectNextCanvasCapture(frames, zoomedVp, 0, missing2, new Set(), new Set(), false, undefined, undefined, new Set([1])), 2);
});

test('shrinking entries are protected from double-shrink and eviction and retry clamps auto-open count', () => {
  const frames = rowFrames(30);
  const vp = { panX: 0, panY: 50, zoom: 0.5, fitZoom: 0.03, width: 700, height: 800 };
  const entries = [
    { index: 0, widthPx: 800, heightPx: 1600, bytes: 2000, shrunk: false, shrinking: false },
    { index: 29, widthPx: 800, heightPx: 1600, bytes: 4000, shrunk: false, shrinking: true },
  ];
  const plan = planCanvasStillTrim(frames, vp, entries, 1000, true);
  assert.equal(plan.shrink.some((s) => s.index === 29), false);
  assert.equal(plan.evict.includes(29), false);

  const clamped = clampAutoOpenCountForRetry(CANVAS_MAX_AUTO_OPENS);
  assert.equal(clamped, CANVAS_MAX_AUTO_OPENS - 1);
  assert.equal(
    selectNextCanvasCapture(frames, vp, 0, new Set([0]), new Set(), new Set(), false, new Map([[1, clamped]])),
    1,
  );

  assert.equal(clampCanvasPageIndex(6, 2), 1);
  assert.equal(clampCanvasPageIndex(3, 0), 0);
  assert.equal(clampCanvasPageIndex(-2, 5), 0);
});

test('uniform still retries after 300ms then 800ms and accepts solid color on 3rd capture', () => {
  const solidWhite = new Uint8Array(192 * 4).fill(255);
  assert.equal(isCanvasStillUniformPixels(solidWhite), true);
  assert.equal(shouldRetryUniformCanvasStill(0, true), 300);
  assert.equal(shouldRetryUniformCanvasStill(1, true), 800);
  assert.equal(shouldRetryUniformCanvasStill(2, true), null);

  const allTransparent = new Uint8Array(192 * 4).fill(0);
  allTransparent[0] = 10;
  allTransparent[1] = 20;
  allTransparent[4] = 200;
  allTransparent[5] = 100;
  assert.equal(isCanvasStillUniformPixels(allTransparent), true);
  assert.equal(shouldRetryUniformCanvasStill(0, true), 300);

  const solidBlue = new Uint8Array(192 * 4);
  for (let i = 0; i < solidBlue.length; i += 4) {
    solidBlue[i] = 20;
    solidBlue[i + 1] = 80;
    solidBlue[i + 2] = 220;
    solidBlue[i + 3] = 255;
  }
  assert.equal(isCanvasStillUniformPixels(solidBlue), true);

  const varied = new Uint8Array(solidWhite);
  varied[40] = 20;
  assert.equal(isCanvasStillUniformPixels(varied), false);
  assert.equal(shouldRetryUniformCanvasStill(0, false), null);
});
