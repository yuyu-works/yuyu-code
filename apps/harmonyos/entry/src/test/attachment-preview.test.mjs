import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const traySource = readFileSync(
  new URL('../main/ets/components/AttachmentTray.ets', import.meta.url),
  'utf8',
);
const viewerSource = readFileSync(
  new URL('../main/ets/components/MediaViewerSheet.ets', import.meta.url),
  'utf8',
);
const stringsSource = readFileSync(
  new URL('../main/ets/theme/SessionStrings.ets', import.meta.url),
  'utf8',
);

const SAMPLE_THUMB = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

test('draftImagePreviewSource prefers full localUri over thumbnail and filters non-images and errors', async () => {
  const {
    draftImagePreviewSource,
    isPreviewableDraftImage,
  } = await import('../main/ets/state/AttachmentPreview.ts');

  const uploading = { key: 'u1', name: 'Image 1', localUri: 'file://media/Photo/1/IMG_001.jpg' };
  assert.equal(isPreviewableDraftImage(uploading), true);
  assert.equal(draftImagePreviewSource(uploading), 'file://media/Photo/1/IMG_001.jpg');

  const ready = {
    key: 'r1',
    name: 'Image 2',
    localUri: 'file://media/Photo/2/IMG_002.jpg',
    thumb: SAMPLE_THUMB,
    record: { id: 'att-2', type: 'image', name: 'Image 2', mimeType: 'image/jpeg', size: 12345 },
  };
  assert.equal(isPreviewableDraftImage(ready), true);
  assert.equal(draftImagePreviewSource(ready), 'file://media/Photo/2/IMG_002.jpg');

  const restored = {
    key: 'att-3',
    name: 'Image 3',
    thumb: SAMPLE_THUMB,
    confirming: true,
    record: { id: 'att-3', type: 'image', name: 'Image 3', thumb: SAMPLE_THUMB },
  };
  assert.equal(isPreviewableDraftImage(restored), true);
  assert.equal(draftImagePreviewSource(restored), SAMPLE_THUMB);

  const blankUriFallback = { key: 'b1', name: 'Image 4', localUri: '   ', thumb: SAMPLE_THUMB };
  assert.equal(draftImagePreviewSource(blankUriFallback), SAMPLE_THUMB);

  const nonImageFile = { key: 'f1', name: 'notes.pdf' };
  assert.equal(isPreviewableDraftImage(nonImageFile), false);
  assert.equal(draftImagePreviewSource(nonImageFile), undefined);

  const pastedText = { key: 'p1', name: 'Pasted text 1', pasted: 'hello', thumb: SAMPLE_THUMB };
  assert.equal(isPreviewableDraftImage(pastedText), false);
  assert.equal(draftImagePreviewSource(pastedText), undefined);

  const failed = {
    key: 'e1',
    name: 'Image 5',
    localUri: 'file://media/Photo/5/IMG_005.jpg',
    thumb: SAMPLE_THUMB,
    error: 'attachment_expired',
  };
  assert.equal(isPreviewableDraftImage(failed), false);
  assert.equal(draftImagePreviewSource(failed), undefined);
});

test('buildDraftImageViewerSelection keeps previewable images in order and starts at the tapped tile', async () => {
  const { buildDraftImageViewerSelection } = await import('../main/ets/state/AttachmentPreview.ts');

  const tiles = [
    { key: 'pdf', name: 'spec.pdf' },
    { key: 'img-1', name: 'Image 1', localUri: 'file://media/Photo/1/first.jpg' },
    { key: 'img-fail', name: 'Image 2', thumb: SAMPLE_THUMB, error: 'upload_failed' },
    {
      key: 'img-3',
      name: 'photo.png',
      localUri: 'file://docs/storage/photo.png',
      thumb: SAMPLE_THUMB,
      record: { id: 'rec-3', type: 'image', name: 'photo.png', mimeType: 'image/png', size: 8096 },
    },
    { key: 'paste-1', name: 'Pasted text 1', pasted: 'stack trace' },
    { key: 'img-4', name: 'Image 4', thumb: SAMPLE_THUMB },
  ];

  const fromFirst = buildDraftImageViewerSelection(tiles, 'img-1');
  assert.ok(fromFirst !== null);
  assert.equal(fromFirst.startIndex, 0);
  assert.equal(fromFirst.initialSourceKey, 'draft:img-1');
  assert.deepEqual(
    fromFirst.items.map((item) => ({
      sourceKey: item.sourceKey,
      sourceKind: item.sourceKind,
      mediaKind: item.mediaKind,
      name: item.name,
      dataUrl: item.dataUrl,
      mimeType: item.mimeType,
      size: item.size,
    })),
    [
      {
        sourceKey: 'draft:img-1',
        sourceKind: 'carried',
        mediaKind: 'image',
        name: 'Image 1',
        dataUrl: 'file://media/Photo/1/first.jpg',
        mimeType: undefined,
        size: undefined,
      },
      {
        sourceKey: 'draft:img-3',
        sourceKind: 'carried',
        mediaKind: 'image',
        name: 'photo.png',
        dataUrl: 'file://docs/storage/photo.png',
        mimeType: 'image/png',
        size: 8096,
      },
      {
        sourceKey: 'draft:img-4',
        sourceKind: 'carried',
        mediaKind: 'image',
        name: 'Image 4',
        dataUrl: SAMPLE_THUMB,
        mimeType: undefined,
        size: undefined,
      },
    ],
  );

  const fromMiddle = buildDraftImageViewerSelection(tiles, 'img-3');
  assert.ok(fromMiddle !== null);
  assert.equal(fromMiddle.startIndex, 1);
  assert.equal(fromMiddle.initialSourceKey, 'draft:img-3');

  const fromLast = buildDraftImageViewerSelection(tiles, 'img-4');
  assert.ok(fromLast !== null);
  assert.equal(fromLast.startIndex, 2);
  assert.equal(fromLast.initialSourceKey, 'draft:img-4');

  assert.equal(buildDraftImageViewerSelection(tiles, 'pdf'), null);
  assert.equal(buildDraftImageViewerSelection(tiles, 'img-fail'), null);
  assert.equal(buildDraftImageViewerSelection(tiles, 'paste-1'), null);
  assert.equal(buildDraftImageViewerSelection(tiles, 'missing'), null);
});

test('resolveMediaSwipeDelta only steps on deliberate horizontal swipes', async () => {
  const { resolveMediaSwipeDelta } = await import('../main/ets/state/AttachmentPreview.ts');

  assert.equal(resolveMediaSwipeDelta(-64, 8), 1);
  assert.equal(resolveMediaSwipeDelta(64, -12), -1);
  assert.equal(resolveMediaSwipeDelta(-30, 0), 0);
  assert.equal(resolveMediaSwipeDelta(30, 0), 0);
  assert.equal(resolveMediaSwipeDelta(-60, 75), 0);
  assert.equal(resolveMediaSwipeDelta(60, -75), 0);
});

test('AttachmentDraft preserves localUri while held and releases it on remove, failure, or send completion', async () => {
  const { AttachmentDraft } = await import('../main/ets/state/AttachmentDraft.ts');
  const released = [];
  const removedRecords = [];
  let seq = 0;

  const draft = new AttachmentDraft(
    'host-1',
    [],
    {
      add: async (name) => ({ id: `rec-${++seq}`, type: 'image', name }),
      remove: (id) => { removedRecords.push(id); },
      held: async (ids) => ids,
      releaseLocalUri: (uri) => { released.push(uri); },
    },
    () => {},
  );

  const okUri = 'file://temp/camera-ok.jpg';
  await draft.add(
    { key: 'k-ok', name: 'Image 1', localUri: okUri },
    async () => ({ bytes: new Uint8Array([1, 2]), mimeType: 'image/jpeg', thumb: SAMPLE_THUMB }),
  );
  assert.equal(draft.items[0]?.localUri, okUri);
  assert.deepEqual(released, []);

  // Failed send puts the tile back without discarding its localUri.
  const taken = draft.take();
  assert.equal(draft.items.length, 0);
  assert.deepEqual(released, []);
  draft.putBack(taken);
  assert.equal(draft.items[0]?.localUri, okUri);

  // Removing the tile releases both the host record and the local URI.
  draft.remove('k-ok');
  assert.deepEqual(removedRecords, ['rec-1']);
  assert.deepEqual(released, [okUri]);

  // Upload failure drops localUri on the errored tile and releases the temp file.
  const failUri = 'file://temp/camera-fail.jpg';
  await draft.add(
    { key: 'k-fail', name: 'Image 2', localUri: failUri },
    async () => { throw new Error('unreadable'); },
  );
  assert.equal(draft.items[0]?.error, 'unreadable');
  assert.equal(draft.items[0]?.localUri, undefined);
  assert.deepEqual(released, [okUri, failUri]);

  // Successful send releases taken tiles via releaseTiles.
  const sentUri = 'file://temp/camera-sent.jpg';
  await draft.add(
    { key: 'k-sent', name: 'Image 3', localUri: sentUri },
    async () => ({ bytes: new Uint8Array([3]), mimeType: 'image/jpeg', thumb: SAMPLE_THUMB }),
  );
  const toSend = draft.take();
  draft.releaseTiles(toSend);
  assert.deepEqual(released, [okUri, failUri, sentUri]);
});

test('AttachmentTray reuses MediaViewerSheet without the old thumbnail overlay and wires bilingual accessibility copy', () => {
  assert.doesNotMatch(traySource, /private ImagePreview\s*\(/);
  assert.match(traySource, /MediaViewerSheet\s*\(/);
  assert.match(traySource, /buildDraftImageViewerSelection\s*\(/);
  assert.match(traySource, /isPreviewableDraftImage\s*\(/);
  assert.match(traySource, /openImagePreview/);

  assert.match(viewerSource, /resolveMediaSwipeDelta/);
  assert.match(viewerSource, /\.accessibilityText\(this\.copy\(\)\.closeLabel\)/);
  assert.match(viewerSource, /\.accessibilityText\(this\.copy\(\)\.mediaPrevious\)/);
  assert.match(viewerSource, /\.accessibilityText\(this\.copy\(\)\.mediaNext\)/);
  assert.match(viewerSource, /\.accessibilityText\(this\.copy\(\)\.mediaZoomOut\)/);
  assert.match(viewerSource, /\.accessibilityText\(this\.copy\(\)\.mediaZoomIn\)/);

  for (const key of [
    'openImagePreview',
    'mediaPrevious',
    'mediaNext',
    'mediaZoomOut',
    'mediaZoomFit',
    'mediaZoomIn',
    'mediaPagePosition',
  ]) {
    const matches = stringsSource.match(new RegExp(`\\b${key}:`, 'g')) ?? [];
    assert.equal(matches.length, 3, `expected interface + EN + ZH entries for ${key}`);
  }
});
