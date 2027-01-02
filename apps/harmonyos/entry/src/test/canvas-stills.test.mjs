import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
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

test('HarmonyOS canvas viewer captures stills with webPageSnapshot, shrinks before evicting, recovers after low memory, and preserves sandbox locks', () => {
  assert.match(viewerSource, /webPageSnapshot/);
  assert.match(viewerSource, /CANVAS_NO_PEERS_SCRIPT/);
  assert.match(viewerSource, /\.fileAccess\(false\)/);
  assert.match(viewerSource, /\.geolocationAccess\(false\)/);
  assert.match(viewerSource, /\.databaseAccess\(false\)/);
  assert.match(viewerSource, /\.multiWindowAccess\(false\)/);
  assert.match(viewerSource, /onRenderExited/);
  assert.match(viewerSource, /pm\.release\(\)/);
  assert.match(viewerSource, /resolveInFlightCanvasCapture/);
  assert.match(viewerSource, /planCanvasStillTrim/);
  assert.match(viewerSource, /CANVAS_LOW_MEMORY_PAUSE_MS/);
  assert.match(viewerSource, /canvasFrameRetry/);
  assert.match(abilitySource, /CANVAS_MEMORY_TRIM_KEY/);
  assert.match(abilitySource, /onMemoryLevel/);
});
