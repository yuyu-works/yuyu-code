import test from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { decodeFlexibleBase64, mediaBytesToDataUrl } from '../main/ets/state/MediaProtocol.ts';
import {
  inferGalleryImageMime,
  isGalleryExternalUrl,
  isGallerySvg,
  ReplyGalleryCache,
} from '../main/ets/state/ReplyGalleryCache.ts';

async function openCachedImage(path, original, current, online = true) {
  const saved = [];
  const reads = [];
  const mime = path.endsWith('.svg') ? 'image/svg+xml' : 'image/png';
  const image = bytes => ({
    kind: 'granted', bytes, bytesBase64: bytes.toString('base64'),
    media: { kind: 'image', mimeType: mime, size: bytes.length },
  });
  const rasterize = async () => 'data:image/png;base64,iVBORw0KGgo=';
  const cache = new ReplyGalleryCache(async () => image(original), rasterize);
  await cache.loaderFor('h', '/repo', 's').load(path);
  const store = {
    peekGalleryImage: cache.peek.bind(cache),
    isHostConnected: () => online,
    readMediaFile: async (...args) => {
      reads.push(args);
      if (!online) throw new Error('offline');
      return image(current);
    },
  };
  const { SessionDetailPage } = load('pages/SessionDetailPage.ets', kit);
  const page = Object.assign(Object.create(SessionDetailPage.struct.prototype), {
    store, sessionId: 's', resolvedHostId: () => 'h', resolvedFolder: () => '/repo',
    collectThreadMediaItems: () => [], openSheet() {},
  });
  page.openLocalFileLink(path);
  const { MediaViewerSheet } = load('components/MediaViewerSheet.ets', {
    ...kit, window: { Orientation: {} }, readOrientation() {}, writeOrientation() {},
    decodeFlexibleBase64, mediaBytesToDataUrl, isGallerySvg, svgToPngDataUrl: rasterize,
    sessionStrings: () => ({ delegateOfflineHost: 'Offline', previewAttachment: 'Preview' }),
    saveMediaBytesToDeviceResult: async (_, name, bytes) => {
      saved.push([name, Buffer.from(bytes)]);
      return { status: 'saved' };
    },
  });
  const key = page.mediaViewerInitialKey;
  const viewer = Object.assign(new MediaViewerSheet.struct(), {
    store, alive: true, hostId: 'h', items: page.mediaViewerItems, online,
    currentSourceKey: key, initialSourceKey: key, getUIContext: () => ({ getHostContext() {} }),
  });
  await viewer.loadActiveAndNeighbors();
  return { saved, reads, viewer, state: () => viewer.slotStateOf(key), reconnect: () => {
    online = true;
    viewer.online = true;
    viewer.onConnectionChanged();
  } };
}

test('a regular file link rereads a replaced gallery image and saves the new bytes', async () => {
  const fresh = Buffer.from('updated');
  const { viewer, state, reads, saved } = await openCachedImage('shots/a.png', Buffer.from('old'), fresh);
  assert.deepEqual(reads, [['h', '/repo', 'shots/a.png', 's']]);
  assert.equal(state().dataUrl, 'data:image/png;base64,' + fresh.toString('base64'));
  await viewer.saveActiveMedia();
  assert.deepEqual(saved, [['a.png', fresh]]);
});

test('an offline SVG preview saves as PNG until the original can be read again', async () => {
  const svg = Buffer.from('<svg width="512" height="512"></svg>');
  const { viewer, state, reads, saved, reconnect } = await openCachedImage('shots/icon.svg', svg, svg, false);
  assert.equal(reads.length, 0);
  assert.match(viewer.detailSubtitle(viewer.items[0], state()), /preview/i);
  await viewer.saveActiveMedia();
  assert.deepEqual(saved[0], ['icon.png', Buffer.from('89504e470d0a1a0a', 'hex')]);
  reconnect();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads.length, 1);
  await viewer.saveActiveMedia();
  assert.deepEqual(saved[1], ['icon.svg', svg]);
});

test('isGalleryExternalUrl and inferGalleryImageMime classify gallery targets cleanly', () => {
  assert.equal(isGalleryExternalUrl('https://example.com/a.png'), true);
  assert.equal(isGalleryExternalUrl('http://example.com/a.png'), true);
  assert.equal(isGalleryExternalUrl('/Users/me/a.png'), false);
  assert.equal(isGalleryExternalUrl('shots/a.png'), false);
  assert.equal(isGalleryExternalUrl('file:///Users/me/a.png'), false);

  assert.equal(inferGalleryImageMime('shots/a.jpg'), 'image/jpeg');
  assert.equal(inferGalleryImageMime('shots/a.webp', 'application/octet-stream'), 'image/webp');
  assert.equal(inferGalleryImageMime('shots/a.bin', 'image/png; charset=utf-8'), 'image/png');
  assert.equal(inferGalleryImageMime('shots/a.unknown'), 'image/png');
});

test('ReplyGalleryCache deduplicates concurrent loads, caps concurrency, and caches hits', async () => {
  let calls = 0;
  let active = 0;
  let maxActive = 0;
  const resolvers = [];

  const cache = new ReplyGalleryCache(
    async (_hostId, _projectPath, path) => {
      calls++;
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => {
        resolvers.push(resolve);
      });
      active--;
      return {
        kind: 'granted',
        offset: 0,
        length: 4,
        bytesBase64: 'AQIDBA',
        media: { name: path, kind: 'image', mimeType: 'image/png', size: 4, width: 100, height: 200 },
      };
    },
    undefined,
    { maxEntries: 3, maxConcurrent: 2 },
  );

  const loader = cache.loaderFor('h1', '/repo', 'h1/s1');
  assert.equal(loader.peek('shots/a.png'), undefined);

  // Two concurrent requests for the same path share one RPC
  const p1 = loader.load('shots/a.png');
  const p2 = loader.load('/repo/shots/a.png');
  const p3 = loader.load('shots/b.png');
  const p4 = loader.load('shots/c.png');

  await new Promise((r) => setTimeout(r, 0));
  assert.equal(maxActive, 2);
  assert.equal(calls, 2); // a (deduped) + b; c is queued behind concurrency cap

  while (resolvers.length > 0) {
    resolvers.shift()();
    await new Promise((r) => setTimeout(r, 0));
  }

  const [r1, r2, r3, r4] = await Promise.all([p1, p2, p3, p4]);
  assert.equal(calls, 3);
  assert.equal(maxActive, 2);
  assert.equal(r1.status, 'ready');
  assert.equal(r2.status, 'ready');
  assert.equal(r1.image?.dataUrl, 'data:image/png;base64,AQIDBA==');
  assert.equal(r1.image?.width, 100);
  assert.equal(r1.image?.height, 200);
  assert.equal(r3.status, 'ready');
  assert.equal(r4.status, 'ready');

  // Synchronous cache hit + cached load skips reader
  assert.equal(loader.peek('shots/a.png')?.dataUrl, 'data:image/png;base64,AQIDBA==');
  const rCached = await loader.load('shots/a.png');
  assert.equal(rCached.status, 'ready');
  assert.equal(calls, 3);

  // Force retry bypasses cache and re-reads from host
  const pForce = loader.load('shots/a.png', true);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls, 4);
  resolvers.shift()();
  const rForce = await pForce;
  assert.equal(rForce.status, 'ready');
});

test('ReplyGalleryCache rasterizes SVG, handles non-image media and errors, and enforces LRU cap', async () => {
  const responses = new Map([
    ['shots/icon.svg', {
      kind: 'granted',
      offset: 0,
      length: 11,
      bytes: new TextEncoder().encode('<svg></svg>'),
      bytesBase64: 'PHN2Zz48L3N2Zz4',
      media: { name: 'icon.svg', kind: 'image', mimeType: 'image/svg+xml', size: 11 },
    }],
    ['shots/clip.mp4', {
      kind: 'granted',
      offset: 0,
      length: 4,
      bytesBase64: 'AAAA',
      media: { name: 'clip.mp4', kind: 'video', mimeType: 'video/mp4', size: 4 },
    }],
    ['shots/missing.png', { kind: 'not_found', offset: 0, length: 0 }],
    ['shots/secret.png', { kind: 'forbidden', offset: 0, length: 0 }],
    ['shots/readme.md', { kind: 'not_media', offset: 0, length: 0 }],
    ['shots/one.png', {
      kind: 'granted', offset: 0, length: 4, bytesBase64: 'AQIDBA',
      media: { name: 'one.png', kind: 'image', mimeType: 'image/png', size: 4 },
    }],
    ['shots/two.png', {
      kind: 'granted', offset: 0, length: 4, bytesBase64: 'AQIDBA',
      media: { name: 'two.png', kind: 'image', mimeType: 'image/png', size: 4 },
    }],
  ]);

  const cache = new ReplyGalleryCache(
    async (_h, _p, path) => {
      if (path === 'shots/boom.png') throw new Error('offline');
      return responses.get(path) ?? { kind: 'not_found', offset: 0, length: 0 };
    },
    async (svgText) => (svgText.includes('<svg') ? 'data:image/png;base64,U1ZH' : ''),
    { maxEntries: 2 },
  );

  const loader = cache.loaderFor('h1', '/repo', 'h1/s1');
  const svgRes = await loader.load('shots/icon.svg');
  assert.equal(svgRes.status, 'ready');
  assert.equal(svgRes.image?.dataUrl, 'data:image/png;base64,U1ZH');

  const vidRes = await loader.load('shots/clip.mp4');
  assert.equal(vidRes.status, 'non_image');

  const missingRes = await loader.load('shots/missing.png');
  assert.equal(missingRes.status, 'error');
  assert.equal(missingRes.reason, 'not_found');
  assert.equal(missingRes.retryable, true);

  const forbiddenRes = await loader.load('shots/secret.png');
  assert.equal(forbiddenRes.status, 'error');
  assert.equal(forbiddenRes.reason, 'forbidden');

  const notMediaRes = await loader.load('shots/readme.md');
  assert.equal(notMediaRes.status, 'error');
  assert.equal(notMediaRes.reason, 'not_media');
  assert.equal(notMediaRes.retryable, false);

  const boomRes = await loader.load('shots/boom.png');
  assert.equal(boomRes.status, 'error');
  assert.equal(boomRes.reason, 'failed');
  assert.equal(boomRes.retryable, true);

  // LRU eviction keeps newest 2 entries
  await loader.load('shots/one.png');
  await loader.load('shots/two.png');
  assert.equal(cache.size(), 2);
  assert.equal(loader.peek('shots/icon.svg'), undefined);
  assert.ok(loader.peek('shots/one.png'));
  assert.ok(loader.peek('shots/two.png'));
});
