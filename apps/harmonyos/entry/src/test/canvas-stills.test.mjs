// Structural and copy checks for HarmonyOS canvas stills in ArtifactNativeViewers.ets.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';

const viewerSource = readFileSync(new URL('../main/ets/components/ArtifactNativeViewers.ets', import.meta.url), 'utf8');
const abilitySource = readFileSync(new URL('../main/ets/entryability/EntryAbility.ets', import.meta.url), 'utf8');

test('canvas retry copy is localized in both English and Chinese', () => {
  assert.equal(yuyuUiCopy('zh-CN').canvasFrameRetry, '没取到，点一下重试');
  assert.equal(yuyuUiCopy('en').canvasFrameRetry, 'Couldn’t load. Tap to retry.');
});

test('HarmonyOS canvas viewer uses webPageSnapshot, preserves sandbox restrictions, and releases PixelMaps on exit', () => {
  const start = viewerSource.indexOf('struct CanvasFrameWebView');
  const end = viewerSource.indexOf('export struct ArtifactSheetViewer');
  assert.ok(start > 0 && end > start);
  const block = viewerSource.slice(start, end);

  // Capture & live-set planner integration
  assert.ok(block.includes('webPageSnapshot('));
  assert.ok(block.includes('selectLiveCanvasFrames('));
  assert.ok(block.includes('selectNextCanvasCapture('));
  assert.ok(block.includes('selectCanvasStillsToEvict('));
  assert.ok(block.includes('planCanvasReconnectRetries('));
  assert.ok(block.includes('computeCanvasStillSize('));
  assert.ok(block.includes('getPixelBytesNumber()'));
  assert.ok(block.includes('pm.release()'));
  assert.ok(block.includes('onRenderExited('));
  assert.ok(block.includes('canvasFrameRetry'));

  // Sandbox constraints remain locked down
  assert.ok(block.includes('CANVAS_NO_PEERS_SCRIPT'));
  assert.ok(block.includes('.fileAccess(false)'));
  assert.ok(block.includes('.geolocationAccess(false)'));
  assert.ok(block.includes('.databaseAccess(false)'));
  assert.ok(block.includes('.multiWindowAccess(false)'));
  assert.ok(block.includes('buildArtifactCsp(true)'));

  // EntryAbility publishes low-memory trim tick for canvas stills
  assert.ok(abilitySource.includes('CANVAS_MEMORY_TRIM_KEY'));
  assert.ok(abilitySource.includes('enableWholeWebPageDrawing()'));
});
