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
const sessionStringsSource = readFileSync(
  new URL('../main/ets/theme/SessionStrings.ets', import.meta.url),
  'utf8',
);
const appStoreSource = readFileSync(
  new URL('../main/ets/state/AppStore.ets', import.meta.url),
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

test('reconcileDraftImageViewer keeps open on upload completion, prunes invalid siblings, and closes when active disappears', async () => {
  const { reconcileDraftImageViewer } = await import('../main/ets/state/AttachmentPreview.ts');

  const uploadingImg1 = { key: 'img-1', name: 'Image 1', localUri: 'file://temp/camera-1.jpg' };
  const uploadingImg2 = { key: 'img-2', name: 'Image 2', localUri: 'file://temp/camera-2.jpg' };
  const pdf = { key: 'pdf', name: 'spec.pdf' };

  // Normal upload completion keeps the viewer open and updates item metadata.
  const readyImg1 = {
    key: 'img-1',
    name: 'Image 1',
    localUri: 'file://temp/camera-1.jpg',
    thumb: SAMPLE_THUMB,
    record: { id: 'rec-1', type: 'image', name: 'Image 1', mimeType: 'image/jpeg', size: 42000 },
  };
  const afterUpload = reconcileDraftImageViewer([pdf, readyImg1, uploadingImg2], 'draft:img-1');
  assert.equal(afterUpload.open, true);
  assert.equal(afterUpload.activeSourceKey, 'draft:img-1');
  assert.deepEqual(afterUpload.items.map((item) => item.sourceKey), ['draft:img-1', 'draft:img-2']);
  assert.equal(afterUpload.items[0].size, 42000);
  assert.equal(afterUpload.items[0].mimeType, 'image/jpeg');

  // Sibling upload failure prunes the failed tile while keeping the viewed image open.
  const failedImg2 = { key: 'img-2', name: 'Image 2', error: 'upload_failed', localUri: undefined };
  const afterSiblingFail = reconcileDraftImageViewer([pdf, readyImg1, failedImg2], 'draft:img-1');
  assert.equal(afterSiblingFail.open, true);
  assert.equal(afterSiblingFail.activeSourceKey, 'draft:img-1');
  assert.deepEqual(afterSiblingFail.items.map((item) => item.sourceKey), ['draft:img-1']);

  // Active image upload failure closes the viewer even when other tiles remain in the tray.
  const failedImg1 = { key: 'img-1', name: 'Image 1', error: 'upload_failed', localUri: undefined };
  const afterActiveFail = reconcileDraftImageViewer([pdf, failedImg1, uploadingImg2], 'draft:img-1');
  assert.deepEqual(afterActiveFail, { open: false, items: [], activeSourceKey: '' });

  // Active restored image expiring during confirm() closes the viewer.
  const expiredImg1 = {
    key: 'img-1',
    name: 'Image 1',
    thumb: SAMPLE_THUMB,
    confirming: false,
    error: 'attachment_expired',
  };
  const afterActiveExpire = reconcileDraftImageViewer([pdf, expiredImg1], 'draft:img-1');
  assert.deepEqual(afterActiveExpire, { open: false, items: [], activeSourceKey: '' });

  // Removing the active image while another item stays in the tray closes the viewer.
  const afterActiveRemoved = reconcileDraftImageViewer([pdf, uploadingImg2], 'draft:img-1');
  assert.deepEqual(afterActiveRemoved, { open: false, items: [], activeSourceKey: '' });

  // Replacing draft records (e.g. rewind) closes the viewer when the active key is replaced.
  const replaced = [{ key: 'rec-old', name: 'Old', thumb: SAMPLE_THUMB }];
  const afterReplace = reconcileDraftImageViewer(replaced, 'draft:img-1');
  assert.deepEqual(afterReplace, { open: false, items: [], activeSourceKey: '' });

  // Empty tray closes the viewer.
  assert.deepEqual(reconcileDraftImageViewer([], 'draft:img-1'), {
    open: false,
    items: [],
    activeSourceKey: '',
  });
});

test('yuyuMediaPreviewStrings provides bilingual copy outside upstream SessionStrings', async () => {
  const { yuyuMediaPreviewStrings } = await import('../main/ets/yuyu/YuyuMediaPreviewText.ts');
  const en = yuyuMediaPreviewStrings('en');
  const zh = yuyuMediaPreviewStrings('zh-CN');

  for (const key of [
    'openImagePreview',
    'mediaPrevious',
    'mediaNext',
    'mediaZoomOut',
    'mediaZoomFit',
    'mediaZoomIn',
    'mediaPagePosition',
  ]) {
    assert.equal(typeof en[key], 'string');
    assert.ok(en[key].length > 0, `expected non-empty EN copy for ${key}`);
    assert.equal(typeof zh[key], 'string');
    assert.ok(zh[key].length > 0, `expected non-empty ZH copy for ${key}`);
    assert.doesNotMatch(sessionStringsSource, new RegExp(`\\b${key}:`), `${key} must not live in upstream SessionStrings.ets`);
  }
  assert.doesNotMatch(sessionStringsSource, /^export interface SessionStrings\b/m);
});

test('AttachmentTray reuses MediaViewerSheet with item reconciliation, pinch-swipe guard, and Yuyu-owned copy', () => {
  assert.doesNotMatch(traySource, /private ImagePreview\s*\(/);
  assert.match(traySource, /MediaViewerSheet\s*\(/);
  assert.match(traySource, /buildDraftImageViewerSelection\s*\(/);
  assert.match(traySource, /reconcileDraftImageViewer\s*\(/);
  assert.match(traySource, /@Prop\s+@Watch\(['"]onItemsChanged['"]\)\s+items:/);
  assert.match(traySource, /onCurrentKeyChange:/);
  assert.match(traySource, /isPreviewableDraftImage\s*\(/);
  assert.match(traySource, /openImagePreview/);
  assert.match(traySource, /yuyuMediaPreviewStrings/);

  assert.match(viewerSource, /resolveMediaSwipeDelta/);
  assert.match(viewerSource, /panSawPinch/);
  assert.match(viewerSource, /yuyuMediaPreviewStrings/);
  assert.match(viewerSource, /\.accessibilityText\(sessionStrings\(this\.lang\(\)\)\.closeLabel\)/);
  assert.match(viewerSource, /\.accessibilityText\(this\.previewCopy\(\)\.mediaPrevious\)/);
  assert.match(viewerSource, /\.accessibilityText\(this\.previewCopy\(\)\.mediaNext\)/);
  assert.match(viewerSource, /\.accessibilityText\(this\.previewCopy\(\)\.mediaZoomOut\)/);
  assert.match(viewerSource, /\.accessibilityText\(this\.previewCopy\(\)\.mediaZoomIn\)/);

  // queueHeld returns false only after putting restoredTile records back, so tiles are always released.
  assert.doesNotMatch(appStoreSource, /if \(saved\) box\?\.releaseTiles\(tiles\)/);
  assert.doesNotMatch(appStoreSource, /if \(queued\) box\?\.releaseTiles\(tiles\)/);
});

test('a video with a pager ends above it, so that the whole bar of the player can be used', async () => {
  const { MEDIA_CONTROLS_TOP, mediaVideoBox } = await import('../main/ets/state/MediaViewerLayout.ts');
  const paged = mediaVideoBox(true);
  assert.ok(paged.top + paged.height < MEDIA_CONTROLS_TOP);
  const alone = mediaVideoBox(false);
  assert.ok(alone.height > paged.height);
  assert.equal(alone.top, paged.top);

  const video = viewerSource.match(/ Video\([\s\S]*?;\n/)[0];
  assert.match(video, /\.height\(`\$\{mediaVideoBox\(this\.hasPager\(\)\)\.height\}%`\)/);
  assert.match(video, /\.position\(\{ x: 0, y: `\$\{mediaVideoBox\(this\.hasPager\(\)\)\.top\}%` \}\)/);
  const controls = viewerSource.slice(viewerSource.indexOf('// Bottom capsule controls'));
  assert.match(controls, /\.position\(\{ x: 0, y: `\$\{MEDIA_CONTROLS_TOP\}%` \}\)/);
});

test('image records without local previews still open, but invalid records do not', async () => {
  const { isPreviewableDraftImage, draftTileToMediaItem } = await import('../main/ets/state/AttachmentPreview.ts');
  const record = { id: 'held', type: 'image', name: 'pic.png', mimeType: 'image/png', size: 345 };
  const tile = { key: 'i', name: record.name, record };
  assert.equal(isPreviewableDraftImage(tile), true);
  assert.equal(draftTileToMediaItem(tile).attachmentId, record.id);
  assert.equal(draftTileToMediaItem({ ...tile, localUri: 'file://old' }).attachmentId, record.id);
  for (const patch of [{ type: 'file' }, { id: ' ' }, { mimeType: 'text/html' }, { size: 0 }, { size: 21 * 1024 * 1024 }]) {
    assert.equal(draftTileToMediaItem({ ...tile, record: { ...record, ...patch } }), undefined);
  }
});
test('the tray scopes readers to one opening, and older hosts keep local previews only', async () => {
  const { load } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const preview = await import('../main/ets/state/AttachmentPreview.ts');
  const { AttachmentTray, AttachmentTile } = load('components/AttachmentTray.ets', preview);
  const record = { id: 'held', type: 'image', name: 'pic.png', mimeType: 'image/png', size: 345 };
  const item = { key: 'held', name: record.name, record };
  const tray = Object.assign(new AttachmentTray.struct(), { items: [item], draftHost: 'a', draftOwner: 'a/s',
    readDraftImage: async (host, id, current) => current() ? host + '/' + id : undefined });
  tray.openImagePreview(item.key);
  assert.equal(tray.viewerOpen, true);
  const read = tray.viewerReader;
  assert.equal(await read('a', 'held', () => true), 'a/held');
  assert.equal(await read('b', 'held', () => true), undefined);
  tray.closeImagePreview();
  tray.openImagePreview(item.key);
  assert.equal(await read('a', 'held', () => true), undefined);
  tray.items = [];
  tray.onItemsChanged();
  assert.equal(tray.viewerOpen, false);
  const tile = Object.assign(new AttachmentTile.struct(), { item, readUnsupported: true });
  assert.equal(tile.canPreview(), false);
  tile.item = { ...item, localUri: 'file://kept' };
  assert.equal(tile.canPreview(), true);
});
