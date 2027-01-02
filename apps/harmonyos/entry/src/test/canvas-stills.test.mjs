import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  CANVAS_STILL_MAX_RAW_BYTES,
  CANVAS_STILL_RELEASE_DELAY_MS,
  buildCanvasContentSignature,
  clampAutoOpenCountForRetry,
  clampCanvasPageIndex,
  computeCanvasSnapshotRequestSize,
  computeCanvasStillSize,
  isCanvasGenerationCurrent,
  planCanvasStillTrim,
} from '../../../yuyu_kit/src/main/ets/model/CanvasStillPlan.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';

const viewerSource = readFileSync(
  new URL('../main/ets/components/ArtifactNativeViewers.ets', import.meta.url),
  'utf8',
);
const abilitySource = readFileSync(
  new URL('../main/ets/entryability/EntryAbility.ets', import.meta.url),
  'utf8',
);

test('canvas retry prompt exists in both English and Chinese copy tables', () => {
  assert.equal(yuyuUiCopy('en').canvasFrameRetry, 'Couldn’t load. Tap to retry.');
  assert.equal(yuyuUiCopy('zh-CN').canvasFrameRetry, '没取到，点一下重试');
});

test('canvas generation guard rejects stale sheet/version callbacks and content signature tracks host & artifact', () => {
  assert.equal(isCanvasGenerationCurrent(1, 1), true);
  assert.equal(isCanvasGenerationCurrent(1, 2), false);

  const base = buildCanvasContentSignature('host-a', 'art-1', '', 1, 'canvas.json:200', 0);
  assert.notEqual(base, buildCanvasContentSignature('host-b', 'art-1', '', 1, 'canvas.json:200', 0));
  assert.notEqual(base, buildCanvasContentSignature('host-a', 'art-2', '', 1, 'canvas.json:200', 0));
  assert.notEqual(base, buildCanvasContentSignature('host-a', 'art-1', 'source-c', 1, 'canvas.json:200', 0));
  assert.notEqual(base, buildCanvasContentSignature('host-a', 'art-1', '', 2, 'canvas.json:200', 0));
  assert.notEqual(base, buildCanvasContentSignature('host-a', 'art-1', '', 1, 'canvas.json:201', 0));
});

test('HarmonyOS snapshot request size preserves aspect ratio and stays within ~14 MB for wide and tall pages', () => {
  const cases = [
    { w: 390, h: 844, target: computeCanvasStillSize(390, 844, 120, 3) },
    { w: 1280, h: 800, target: computeCanvasStillSize(1280, 800, 360, 3.25) },
    { w: 1440, h: 2000, target: computeCanvasStillSize(1440, 2000, 360, 3) },
    { w: 390, h: 5000, target: computeCanvasStillSize(390, 5000, 390, 3) },
    { w: 1280, h: 3500, target: { widthPx: 4096, heightPx: 4096 } },
  ];
  for (const c of cases) {
    const req = computeCanvasSnapshotRequestSize(c.w, c.h, c.target);
    assert.ok(req.widthPx * req.heightPx * 4 <= CANVAS_STILL_MAX_RAW_BYTES, `raw bytes exceeded for ${c.w}x${c.h}`);
    assert.ok(req.widthPx <= 1200 && req.heightPx <= 3000);
    const srcRatio = c.w / c.h;
    const reqRatio = req.widthPx / req.heightPx;
    assert.ok(Math.abs(srcRatio - reqRatio) / srcRatio < 0.03, `aspect ratio distorted for ${c.w}x${c.h}`);
  }
  assert.equal(CANVAS_STILL_RELEASE_DELAY_MS, 200);
  assert.equal(clampAutoOpenCountForRetry(3), 2);
  assert.equal(clampCanvasPageIndex(5, 2), 1);
});

test('HarmonyOS trim decision protects in-flight shrink from second shrink or premature eviction', () => {
  const frames = [
    { index: 0, x: 0, y: 0, width: 400, height: 800, eligible: true },
    { index: 1, x: 2000, y: 0, width: 400, height: 800, eligible: true },
  ];
  const vp = { panX: 0, panY: 0, zoom: 0.5, fitZoom: 0.1, width: 500, height: 800 };
  const plan = planCanvasStillTrim(frames, vp, [
    { index: 0, widthPx: 800, heightPx: 1600, bytes: 2000, shrunk: false, shrinking: false },
    { index: 1, widthPx: 800, heightPx: 1600, bytes: 4000, shrunk: false, shrinking: true },
  ], 1000, true);
  assert.equal(plan.shrink.some((item) => item.index === 1), false);
  assert.equal(plan.evict.includes(1), false);
});

test('HarmonyOS canvas viewer enforces sandbox locks, deferred 200ms PixelMap release, generation guards, and single-pass liveFrames', () => {
  assert.match(viewerSource, /webPageSnapshot/);
  assert.match(viewerSource, /CANVAS_NO_PEERS_SCRIPT/);
  assert.match(viewerSource, /\.fileAccess\(false\)/);
  assert.match(viewerSource, /\.geolocationAccess\(false\)/);
  assert.match(viewerSource, /\.databaseAccess\(false\)/);
  assert.match(viewerSource, /\.multiWindowAccess\(false\)/);
  assert.match(viewerSource, /onRenderExited/);
  assert.match(viewerSource, /releasePixelMapDeferred/);
  assert.match(viewerSource, /CANVAS_STILL_RELEASE_DELAY_MS/);
  assert.match(viewerSource, /scalePixelMapToCopy/);
  assert.match(viewerSource, /computeCanvasSnapshotRequestSize/);
  assert.match(viewerSource, /stillGen/);
  assert.match(viewerSource, /canvasLoadGen/);
  assert.match(viewerSource, /document\.fonts/);
  assert.match(viewerSource, /requestAnimationFrame/);
  assert.match(viewerSource, /this\.liveFrames\.has/);
  assert.doesNotMatch(viewerSource, /this\.liveFrameSet\(/);
  assert.doesNotMatch(viewerSource, /\bpm\.scale\(/);
  assert.match(viewerSource, /idx !== this\.capturingIndex \|\| idx === this\.selectedPageIndex/);
  assert.match(viewerSource, /this\.capturingIndex < this\.sheetPages\(\)\.length/);
  assert.match(viewerSource, /getComponentSnapshot/);
  assert.match(viewerSource, /isCanvasStillUniformPixels/);
  assert.match(viewerSource, /shouldRetryUniformCanvasStill/);
  assert.doesNotMatch(viewerSource, /enableWholeWebPageDrawing/);
  assert.match(abilitySource, /CANVAS_MEMORY_TRIM_KEY/);
  assert.match(abilitySource, /onMemoryLevel/);
});
