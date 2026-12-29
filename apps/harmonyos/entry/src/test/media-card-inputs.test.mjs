import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { parseGenUiEntry } from '../main/ets/state/RequestProtocol.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';

const viewer = load('components/MediaViewerSheet.ets', {
  ...kit, window: { Orientation: {} }, readOrientation() {}, writeOrientation() {},
});

test('temporary audio and video files use a single local extension', () => {
  const inline = load('components/ThreadMediaCards.ets');
  for (const name of ['clip.mov/part', 'clip.mov\\part', 'clip.mp4\0', 'clip.' + 'a'.repeat(280)]) {
    assert.equal(viewer.extensionForMime('audio/mpeg', name), 'mp3');
    assert.equal(inline.videoExtForMime('video/webm', name), 'webm');
  }
  assert.equal(viewer.extensionForMime('audio/mpeg', 'clip.FLAC'), 'flac');
  assert.equal(inline.videoExtForMime('video/webm', 'clip.MOV'), 'mov');
});

test('a failed picture waits for a manual retry across item refreshes and neighbor preloads', async () => {
  const item = { mediaKind: 'image', sourceKey: 'blob:first', sourceKind: 'blob', sessionId: 's', blobHash: 'img' };
  const next = { mediaKind: 'image', sourceKey: 'carried:next', dataUrl: 'data:image/jpeg;base64,AA==' };
  let reads = 0;
  const page = new viewer.MediaViewerSheet.struct();
  Object.assign(page, {
    items: [item, next], alive: true, currentSourceKey: item.sourceKey, initialSourceKey: item.sourceKey,
    store: { sessionBlobUrl: () => '', fetchSessionBlobUrl: async () => ++reads === 1 ? '' : next.dataUrl },
  });
  await page.loadActiveAndNeighbors();
  assert.equal(page.slotStateOf(item.sourceKey).retryable, true);
  page.onItemsChanged();
  page.currentSourceKey = next.sourceKey;
  await page.loadActiveAndNeighbors();
  assert.equal(reads, 1);
  await page.loadSlot(item, true);
  assert.equal(reads, 2);
  assert.equal(page.slotStateOf(item.sourceKey).dataUrl, next.dataUrl);
});

test('paging to a failed preload or reconnecting on it retries the visible picture', async () => {
  const first = { mediaKind: 'image', sourceKey: 'carried:first', dataUrl: 'data:image/png;base64,AA==' };
  const next = { mediaKind: 'image', sourceKey: 'blob:next', sourceKind: 'blob', sessionId: 's', blobHash: 'img' };
  let reads = 0;
  const page = new viewer.MediaViewerSheet.struct();
  Object.assign(page, {
    items: [first, next], alive: true, online: true, currentSourceKey: first.sourceKey,
    store: { sessionBlobUrl: () => '', fetchSessionBlobUrl: async () => ++reads < 3 ? '' : first.dataUrl },
  });
  await page.loadActiveAndNeighbors();
  assert.equal(page.slotStateOf(next.sourceKey).status, 'error');
  page.step(1);
  await Promise.resolve();
  assert.equal(reads, 2);
  assert.equal(page.slotStateOf(next.sourceKey).retryable, true);
  page.onConnectionChanged();
  await Promise.resolve();
  assert.equal(reads, 3);
  assert.equal(page.slotStateOf(next.sourceKey).dataUrl, first.dataUrl);
  page.step(-1);
  page.step(1);
  assert.equal(reads, 3);
});

function interactiveCard() {
  const webview = { WebviewController: class {} };
  // The loader also collects function names declared in the embedded web script.
  const names = ['send', 'flush', 'measure'].filter(name => !(name in globalThis));
  try {
    for (const name of names) globalThis[name] = undefined;
    return load('components/WorkflowGenUiCards.ets', { ...kit, PendingActionTracker, webview });
  } finally {
    for (const name of names) delete globalThis[name];
  }
}

test('an older HTML card can submit an empty state without sending an earlier edit', async () => {
  const { GenUiCard } = interactiveCard();
  const card = new GenUiCard.struct();
  const sent = [];
  card.entry = { id: 'form', status: 'waiting' };
  card.online = true;
  card.stateJson = '{"earlier":1}';
  card.onSubmitAction = async (id, action, state) => sent.push({ id, action, state });
  card.handleBridgeMessage(JSON.stringify({ type: 'submit', action: 'ok', state: null }));
  await new Promise(setImmediate);
  assert.deepEqual(sent, [{ id: 'form', action: 'ok', state: {} }]);
});

test('HTML cards retain their last state on empty messages and render state characters literally', () => {
  const { GenUiCard } = interactiveCard();
  const card = new GenUiCard.struct();
  card.entry = { html: '<html><head></head></html>', status: 'active' };
  card.online = false;
  card.palette = {};
  card.stateJson = JSON.stringify({ amount: '$&' });
  for (const message of ['null', '{"type":"saveState","state":null}', '{"type":"saveState","state":[]}']) {
    card.handleBridgeMessage(message);
    assert.equal(JSON.parse(card.stateJson).amount, '$&');
  }
  assert.match(card.preparedHtml(), /\$&/);
});

test('card tables and bound fields handle non-scalar values alongside readable data', () => {
  const invalid = { toString: null };
  const table = { type: 'table', columns: ['name', 'total'], rows: [{ name: 'Total', total: invalid }, ['Sum', invalid]] };
  const entry = parseGenUiEntry({ id: 'one', spec: { body: [table] }, state: { amount: invalid, unit: 'kg' } });
  assert.deepEqual(entry.specBody[0].tableRows, [{ name: 'Total', total: '' }, { name: 'Sum', total: '' }]);
  const { GenUiCard, interpolateGenUiTemplate } = interactiveCard();
  const card = new GenUiCard.struct();
  card.stateJson = entry.stateJson;
  assert.equal(card.readString('amount', 'empty'), 'empty');
  assert.equal(interpolateGenUiTemplate('{{amount}} {{unit}}', card.stateMap()), ' kg');
});

test('older slider and numeric controls normalize inverted ranges and optional limits', () => {
  const entry = parseGenUiEntry({ id: 'one', spec: { body: [
    { type: 'slider', min: 20, max: 5, step: 0 },
    { type: 'number_input', min: 7, max: -1, step: -5 },
    { type: 'text_input', maxLength: -1 },
    { type: 'metric', label: 'Amount', value: '10', expr: 'round(10, 1e50)' },
  ] } });
  const [slider, number, text, metric] = entry.specBody;
  assert.deepEqual([slider.min, slider.max, slider.step ?? 1], [5, 20, 1]);
  assert.deepEqual([number.min, number.max, number.step ?? 1], [-1, 7, 1]);
  assert.equal(text.maxLength, undefined);
  assert.equal(metric.value, '10');
});
