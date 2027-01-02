// Shared canvas still-planning vectors (1:1 identical with Android CanvasStillPlanTest.kt):
// 7 frames, 30 frames, selected at last, focused mode, stopped render process, failed fetches.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CANVAS_MAX_LIVE_FRAMES,
  computeCanvasStillSize,
  planCanvasReconnectRetries,
  selectCanvasStillsToEvict,
  selectLiveCanvasFrames,
  selectNextCanvasCapture,
} from '../main/ets/model/CanvasStillPlan.ts';

function rowFrames(count, w = 400, h = 800, gap = 40) {
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push({ index: i, x: i * (w + gap), y: 0, width: w, height: h, eligible: true });
  }
  return out;
}

test('seven frames overview captures center-out one by one and keeps only selected live once captured', () => {
  const frames = rowFrames(7);
  const vp = { panX: 20, panY: 100, zoom: 0.12, fitZoom: 0.12, width: 400, height: 800 };
  const order = [];
  const captured = new Set([0]);
  const empty = new Set();
  for (;;) {
    const next = selectNextCanvasCapture(frames, vp, 0, captured, empty, empty, false);
    if (next === null) break;
    const live = selectLiveCanvasFrames(frames, vp, 0, next, empty, empty, false);
    assert.deepEqual(live, [0, next]);
    assert.ok(live.length <= CANVAS_MAX_LIVE_FRAMES);
    order.push(next);
    captured.add(next);
  }
  assert.deepEqual(order, [3, 2, 4, 1, 5, 6]);
  assert.equal(selectNextCanvasCapture(frames, vp, 0, captured, empty, empty, false), null);
  assert.deepEqual(selectLiveCanvasFrames(frames, vp, 0, null, empty, empty, false), [0]);
});

test('thirty frames skip beyond 1.5 screens and wake up to three live when zoomed in', () => {
  const frames = rowFrames(30);
  const zoomedVp = { panX: 0, panY: 50, zoom: 0.5, fitZoom: 0.03, width: 400, height: 800 };
  const reachable = [];
  const captured = new Set([0]);
  const empty = new Set();
  for (;;) {
    const next = selectNextCanvasCapture(frames, zoomedVp, 0, captured, empty, empty, false);
    if (next === null) break;
    reachable.push(next);
    captured.add(next);
  }
  assert.deepEqual(reachable, [1, 2, 3, 4]);

  assert.deepEqual(selectLiveCanvasFrames(frames, zoomedVp, 0, null, empty, empty, false), [0, 1]);

  const wideVp = { panX: 0, panY: 50, zoom: 0.5, fitZoom: 0.03, width: 700, height: 800 };
  assert.deepEqual(selectLiveCanvasFrames(frames, wideVp, 0, 3, empty, empty, false), [0, 3, 1]);
  assert.deepEqual(selectLiveCanvasFrames(frames, wideVp, 0, null, empty, empty, false), [0, 1, 2]);

  const pannedVp = { ...zoomedVp, panX: -25 * 220 };
  assert.equal(selectNextCanvasCapture(frames, pannedVp, 0, captured, empty, empty, false), 25);
});

test('selected at last stays live while capture fills visible center first', () => {
  const frames = rowFrames(7);
  const vp = { panX: 20, panY: 100, zoom: 0.12, fitZoom: 0.12, width: 400, height: 800 };
  const empty = new Set();
  const next = selectNextCanvasCapture(frames, vp, 6, empty, empty, empty, false);
  assert.equal(next, 3);
  assert.deepEqual(selectLiveCanvasFrames(frames, vp, 6, next, empty, empty, false), [6, 3]);

  const thirty = rowFrames(30);
  const zoomedLeft = { panX: 0, panY: 50, zoom: 0.5, fitZoom: 0.03, width: 700, height: 800 };
  assert.deepEqual(selectLiveCanvasFrames(thirty, zoomedLeft, 29, null, empty, empty, false), [29, 1, 2]);
});

test('focused mode, paused, stopped process, and failed fetches are excluded from live and capture', () => {
  const frames = rowFrames(7);
  const vp = { panX: 20, panY: 100, zoom: 0.5, fitZoom: 0.12, width: 1000, height: 800 };
  const empty = new Set();

  assert.deepEqual(selectLiveCanvasFrames(frames, vp, 0, 1, empty, empty, true), []);
  assert.equal(selectNextCanvasCapture(frames, vp, 0, empty, empty, empty, true), null);

  const stopped = new Set([0, 1]);
  assert.deepEqual(selectLiveCanvasFrames(frames, vp, 0, 1, empty, stopped, false), [2, 3, 4]);
  assert.equal(selectNextCanvasCapture(frames, vp, 0, empty, empty, stopped, false), 2);

  const failed = new Set([0, 2]);
  assert.deepEqual(selectLiveCanvasFrames(frames, vp, 0, null, failed, new Set([4, 5, 6]), false), [1, 3]);
  assert.equal(selectNextCanvasCapture(frames, vp, 0, empty, failed, empty, false), 1);

  assert.deepEqual(planCanvasReconnectRetries(failed, empty), [0, 2]);
  assert.deepEqual(planCanvasReconnectRetries(failed, new Set([0, 2])), []);
});

test('still eviction drops farthest over budget and keeps only visible on low memory', () => {
  const frames = rowFrames(30);
  const vp = { panX: 0, panY: 50, zoom: 0.5, fitZoom: 0.03, width: 700, height: 800 };
  const entries = [0, 1, 2, 10, 20, 29].map((index) => ({ index, bytes: 1000 }));

  assert.deepEqual(selectCanvasStillsToEvict(frames, vp, entries, 4000, false), [29, 20]);
  assert.deepEqual(selectCanvasStillsToEvict(frames, vp, entries, 100_000, true), [10, 20, 29]);
  assert.deepEqual(selectCanvasStillsToEvict(frames, vp, entries, 2000, true), [10, 20, 29, 0]);
});

test('still size uses fit width times density times two capped at 1200 px', () => {
  assert.deepEqual(computeCanvasStillSize(390, 844, 80, 3), { widthPx: 480, heightPx: 1039 });
  assert.deepEqual(computeCanvasStillSize(1280, 800, 360, 3), { widthPx: 1200, heightPx: 750 });
});
