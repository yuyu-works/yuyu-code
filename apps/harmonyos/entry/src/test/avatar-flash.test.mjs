import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { HostSessions } from '../main/ets/state/HostSessions.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { normalizeLoadedDraft } from '../main/ets/state/DraftTypes.ts';
import { SessionSendCoordinator } from '../main/ets/state/SessionSendCoordinator.ts';
import { parseBotView } from '../main/ets/state/BotProtocol.ts';
import { AttachmentDraft, restoredTile } from '../main/ets/state/AttachmentDraft.ts';
import { withSessionChanges, withThread } from '../main/ets/state/SessionUpdates.ts';
import { buildGlobalNeedItems, isSessionPending, pendingAskReadKey } from '../main/ets/state/RequestStore.ts';

function readMain(rel) {
  return readFileSync(new URL(`../main/ets/${rel}`, import.meta.url), 'utf8');
}

function fakeBitmap(tag, released) {
  return {
    tag,
    release() {
      released.push(tag);
      return Promise.resolve();
    },
  };
}

function sampleBotWire(overrides = {}) {
  return {
    id: 'bot-dev',
    name: 'Dev Bot',
    handle: 'dev',
    description: 'Handles dev tasks',
    avatar: { kind: 'image', file: 'avatar.png', crop: { x: 0, y: 0, scale: 1 } },
    agentId: 'claude',
    status: 'idle',
    paused: false,
    unread: false,
    activeCount: 0,
    needsYouCount: 0,
    mainSessionId: 's-main',
    targets: [],
    scope: { level: 'read_only', webAllowed: false },
    limits: { maxConcurrent: 1, maxDaily: null, timeLimitMinutes: null, maxUnattendedRounds: null },
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

function createAppStoreForAvatarTest() {
  const source = stripTypeScriptTypes(readMain('state/AppStore.ets').replace(/^@Observed\r?\n/gm, ''))
    .replace(/^import[\s\S]*?;\r?\n/gm, '')
    .replace(/^export /gm, '');
  const factory = new Function(
    ...Object.keys(kit),
    'HostSessions', 'AttachmentDraft', 'restoredTile', 'withSessionChanges', 'withThread',
    'buildGlobalNeedItems', 'isSessionPending', 'pendingAskReadKey', 'showAppToast', 'askLinkConfirmation',
    'writeAppearancePref', 'APPEARANCE_KEY_HOST_FILTER', 'APPEARANCE_KEY_HOME_BOT_ORDER',
    'util', 'readDraft', 'writeDraft', 'normalizeLoadedDraft', 'SessionSendCoordinator',
    source + '\nreturn AppStore;',
  );
  const Store = factory(
    ...Object.values(kit),
    HostSessions, AttachmentDraft, restoredTile, withSessionChanges, withThread,
    buildGlobalNeedItems, isSessionPending, pendingAskReadKey, () => {}, () => true,
    () => {}, 'hostFilter', 'homeBotOrder',
    { generateRandomUUID: randomUUID }, () => ({ text: '', held: [] }), async () => {},
    normalizeLoadedDraft, SessionSendCoordinator,
  );
  return new Store();
}

test('AccountAvatarCache: decode downscale, memory trim threshold, sync hit, URL swap, account switch isolation, sign-out purge', async () => {
  const {
    AccountAvatarCache,
    accountAvatarDiskFileName,
    fitAvatarDecodeSize,
    isFetchableAccountAvatarUrl,
    shouldTrimAvatarMemoryOnLevel,
  } = await import('../main/ets/state/AccountAvatarCache.ts');

  // Aspect-preserving downscale never upscales and shrinks large images cleanly.
  assert.equal(fitAvatarDecodeSize(128, 128, 256), null);
  assert.equal(fitAvatarDecodeSize(256, 200, 256), null);
  assert.deepEqual(fitAvatarDecodeSize(2000, 1000, 256), { width: 256, height: 128 });
  assert.deepEqual(fitAvatarDecodeSize(900, 1800, 256), { width: 128, height: 256 });
  assert.equal(fitAvatarDecodeSize(0, 100, 256), null);

  // Memory pressure trim activates on LOW (1) and CRITICAL (2+), not MODERATE (0).
  assert.equal(shouldTrimAvatarMemoryOnLevel(0), false);
  assert.equal(shouldTrimAvatarMemoryOnLevel(1), true);
  assert.equal(shouldTrimAvatarMemoryOnLevel(2), true);

  assert.equal(isFetchableAccountAvatarUrl('https://cdn.example.com/a.png'), true);
  assert.equal(isFetchableAccountAvatarUrl('http://cdn.example.com/a.png'), true);
  assert.equal(isFetchableAccountAvatarUrl(''), false);
  assert.equal(isFetchableAccountAvatarUrl('javascript:alert(1)'), false);

  // Disk filenames isolate accounts even when two accounts share an identical URL.
  const urlShared = 'https://cdn.example.com/shared.png';
  assert.notEqual(
    accountAvatarDiskFileName('acct-a', urlShared),
    accountAvatarDiskFileName('acct-b', urlShared),
  );

  const released = [];
  const cache = new AccountAvatarCache(2, (img) => img.release());

  // Cold start straight into signed-in account must NOT purge disk cache.
  assert.deepEqual(cache.syncAccount('acct-a'), { changed: true, shouldPurgeDisk: false });

  // Absent or non-fetchable URL falls back immediately.
  assert.equal(cache.resolve('acct-a', '').kind, 'fallback');
  assert.equal(cache.resolve('acct-a', 'javascript:alert(1)').kind, 'fallback');

  // Cold load with URL shows neutral loading state, never fallback initials.
  const url1 = 'https://cdn.example.com/a1.png';
  assert.equal(cache.resolve('acct-a', url1).kind, 'loading');
  assert.equal(cache.needsLoad('acct-a', url1), true);

  const gen1 = cache.beginLoad('acct-a', url1);
  assert.notEqual(gen1, null);
  assert.equal(cache.needsLoad('acct-a', url1), false);

  const bmp1 = fakeBitmap('a1', released);
  assert.equal(cache.finishLoad('acct-a', url1, gen1, bmp1), true);
  const hit1 = cache.resolve('acct-a', url1);
  assert.equal(hit1.kind, 'ready');
  assert.equal(hit1.image, bmp1);
  assert.equal(hit1.stale, false);

  // Changing URL for the same account keeps old bitmap visible until the new one decodes.
  const url2 = 'https://cdn.example.com/a2.png';
  const whileChanging = cache.resolve('acct-a', url2);
  assert.equal(whileChanging.kind, 'ready');
  assert.equal(whileChanging.image, bmp1);
  assert.equal(whileChanging.stale, true);

  const gen2 = cache.beginLoad('acct-a', url2);
  assert.notEqual(gen2, null);
  const bmp2 = fakeBitmap('a2', released);
  assert.equal(cache.finishLoad('acct-a', url2, gen2, bmp2), true);
  const hit2 = cache.resolve('acct-a', url2);
  assert.equal(hit2.kind, 'ready');
  assert.equal(hit2.image, bmp2);
  assert.equal(hit2.stale, false);

  // Bounded LRU evicts the oldest image when exceeding capacity (maxEntries = 2).
  const url3 = 'https://cdn.example.com/a3.png';
  const gen3 = cache.beginLoad('acct-a', url3);
  const bmp3 = fakeBitmap('a3', released);
  assert.equal(cache.finishLoad('acct-a', url3, gen3, bmp3), true);
  assert.deepEqual(released, ['a1']);

  // Real load failure transitions to fallback instead of looping forever.
  const urlBroken = 'https://cdn.example.com/broken.png';
  const genBroken = cache.beginLoad('acct-a', urlBroken);
  assert.equal(cache.failLoad('acct-a', urlBroken, genBroken), true);
  assert.equal(cache.resolve('acct-a', urlBroken).kind, 'fallback');
  assert.equal(cache.needsLoad('acct-a', urlBroken), false);

  // Switching to another account purges memory + disk even if both accounts share the same URL.
  const bmpShared = fakeBitmap('shared-a', released);
  cache.seed('acct-a', urlShared, bmpShared);
  assert.equal(cache.resolve('acct-a', urlShared).image, bmpShared);

  const inFlightOldGen = cache.beginLoad('acct-a', 'https://cdn.example.com/slow.png');
  assert.notEqual(inFlightOldGen, null);

  assert.deepEqual(cache.syncAccount('acct-b'), { changed: true, shouldPurgeDisk: true });
  assert.equal(cache.resolve('acct-b', urlShared).kind, 'loading');

  // Stale in-flight decode from the previous account is discarded and released immediately.
  const staleBmp = fakeBitmap('stale-a', released);
  assert.equal(cache.finishLoad('acct-a', 'https://cdn.example.com/slow.png', inFlightOldGen, staleBmp), false);
  assert.ok(released.includes('stale-a'));
  assert.ok(released.includes('shared-a'));

  // Sign-out purges memory + disk.
  const genB = cache.beginLoad('acct-b', urlShared);
  const bmpB = fakeBitmap('shared-b', released);
  cache.finishLoad('acct-b', urlShared, genB, bmpB);
  assert.deepEqual(cache.syncAccount(null), { changed: true, shouldPurgeDisk: true });
  assert.ok(released.includes('shared-b'));
  assert.equal(cache.resolve('', urlShared).kind, 'fallback');
});

test('BotAvatarImageCache: fixed filename + updatedAt versioning, unchanged hash reuse, upload invalidation, offline retry, reconcileHost', async () => {
  const {
    BotAvatarImageCache,
    botAvatarBotPrefix,
    botAvatarContentHash,
    botAvatarDiskFileName,
    botAvatarHostPrefix,
    botAvatarVersion,
    parseImageDataUrl,
  } = await import('../main/ets/state/BotAvatarImageCache.ts');

  assert.deepEqual(parseImageDataUrl('data:image/png;base64,QUJD'), { mimeType: 'image/png', base64: 'QUJD' });
  assert.equal(parseImageDataUrl('https://example.com/x.png'), null);
  assert.equal(parseImageDataUrl('data:text/plain;base64,QUJD'), null);

  // Fixed filename (`avatar.png`) with newer updatedAt produces a distinct version & disk filename,
  // and format round-trips (`avatar.png` -> `avatar.jpg` -> `avatar.png`) also never collide.
  const vPng1 = botAvatarVersion('avatar.png', 1000);
  const vPng2 = botAvatarVersion('avatar.png', 2000);
  const vJpg3 = botAvatarVersion('avatar.jpg', 3000);
  const vPng4 = botAvatarVersion('avatar.png', 4000);
  assert.notEqual(vPng1, vPng2);
  assert.notEqual(vPng2, vJpg3);
  assert.notEqual(vPng1, vPng4);

  const f1 = botAvatarDiskFileName('h1', 'b1', vPng1);
  const f2 = botAvatarDiskFileName('h1', 'b1', vPng2);
  assert.notEqual(f1, f2);
  assert.ok(f1.startsWith(botAvatarBotPrefix('h1', 'b1')));
  assert.ok(f1.startsWith(botAvatarHostPrefix('h1')));

  const released = [];
  const cache = new BotAvatarImageCache(3, (img) => img.release());

  // Cold bot image starts in neutral loading state (not fallback initials).
  assert.equal(cache.resolve('h1', 'b1', vPng1).kind, 'loading');
  const tok1 = cache.beginLoad('h1', 'b1', vPng1);
  assert.notEqual(tok1, null);
  const bmp1 = fakeBitmap('b1-v1', released);
  const hash1 = botAvatarContentHash('AAAABBBB');
  assert.equal(cache.finishLoad('h1', 'b1', vPng1, tok1, bmp1, hash1), true);

  // Same filename + same updatedAt hits memory synchronously with zero reload.
  const hit1 = cache.resolve('h1', 'b1', vPng1);
  assert.equal(hit1.kind, 'ready');
  assert.equal(hit1.image, bmp1);
  assert.equal(hit1.stale, false);
  assert.equal(cache.needsLoad('h1', 'b1', vPng1), false);

  // Crop-only or name edit bumps updatedAt while bytes stay identical: old bitmap stays visible
  // during re-fetch, and tryReuseUnchanged promotes it under the new version without re-decoding.
  const duringCropBump = cache.resolve('h1', 'b1', vPng2);
  assert.equal(duringCropBump.kind, 'ready');
  assert.equal(duringCropBump.image, bmp1);
  assert.equal(duringCropBump.stale, true);

  const tokCrop = cache.beginLoad('h1', 'b1', vPng2);
  assert.notEqual(tokCrop, null);
  assert.equal(cache.tryReuseUnchanged('h1', 'b1', vPng2, tokCrop, hash1), true);
  const afterCropReuse = cache.resolve('h1', 'b1', vPng2);
  assert.equal(afterCropReuse.kind, 'ready');
  assert.equal(afterCropReuse.image, bmp1);
  assert.equal(afterCropReuse.stale, false);

  // Transient offline failure on replacement keeps showing previous image (no blink!) and retries on reconnect.
  const tokOffline = cache.beginLoad('h1', 'b1', vJpg3);
  assert.equal(cache.failLoad('h1', 'b1', vJpg3, tokOffline, true), true);
  const offlineSwap = cache.resolve('h1', 'b1', vJpg3);
  assert.equal(offlineSwap.kind, 'ready');
  assert.equal(offlineSwap.image, bmp1);
  assert.equal(offlineSwap.stale, true);
  assert.equal(cache.retryHost('h1'), true);
  assert.equal(cache.needsLoad('h1', 'b1', vJpg3), true);

  // Cold offline failure (no prior image) falls back to initials and retries on reconnect.
  const tokCold = cache.beginLoad('h1', 'b2', botAvatarVersion('avatar.png', 100));
  assert.equal(cache.failLoad('h1', 'b2', botAvatarVersion('avatar.png', 100), tokCold, true), true);
  assert.equal(cache.resolve('h1', 'b2', botAvatarVersion('avatar.png', 100)).kind, 'fallback');
  assert.equal(cache.retryHost('h1'), true);
  assert.equal(cache.needsLoad('h1', 'b2', botAvatarVersion('avatar.png', 100)), true);

  // Terminal failure falls back and is NOT retried by retryHost.
  const vMissing = botAvatarVersion('avatar.png', 200);
  const tokMissing = cache.beginLoad('h1', 'b3', vMissing);
  assert.equal(cache.failLoad('h1', 'b3', vMissing, tokMissing, false), true);
  assert.equal(cache.resolve('h1', 'b3', vMissing).kind, 'fallback');
  assert.equal(cache.retryHost('h1'), false);

  // Authoritative upload seed synchronously invalidates in-flight older fetch while keeping old
  // bitmap visible during async decode, then publishes the uploaded bitmap cleanly.
  const inFlightOld = cache.beginLoad('h1', 'b1', vJpg3);
  assert.notEqual(inFlightOld, null);
  const uploadTok = cache.beginAuthoritativeSeed('h1', 'b1', vPng4);
  // While upload is decoding, previous bitmap stays visible (no placeholder flash).
  assert.equal(cache.resolve('h1', 'b1', vPng4).image, bmp1);
  // Late completion of older in-flight fetch is rejected and immediately released.
  const lateBmp = fakeBitmap('b1-late-stale', released);
  assert.equal(cache.finishLoad('h1', 'b1', vJpg3, inFlightOld, lateBmp), false);
  assert.ok(released.includes('b1-late-stale'));

  const bmpUpload = fakeBitmap('b1-v4-upload', released);
  assert.equal(cache.finishLoad('h1', 'b1', vPng4, uploadTok, bmpUpload, botAvatarContentHash('NEWDATA')), true);
  const afterUpload = cache.resolve('h1', 'b1', vPng4);
  assert.equal(afterUpload.kind, 'ready');
  assert.equal(afterUpload.image, bmpUpload);
  assert.equal(afterUpload.stale, false);

  // reconcileHost evicts deleted or non-image bots while preserving live image bots.
  const bmpB2 = fakeBitmap('b2-live', released);
  cache.seed('h1', 'b2', botAvatarVersion('avatar.png', 500), bmpB2);
  const evictedIds = cache.reconcileHost('h1', ['b1']);
  assert.deepEqual(evictedIds, ['b2']);
  assert.ok(released.includes('b2-live'));
  assert.equal(cache.resolve('h1', 'b1', vPng4).image, bmpUpload);

  // Evicting host purges all remaining bitmaps for that host.
  assert.equal(cache.evictHost('h1'), true);
  assert.ok(released.includes('b1-v4-upload'));
});

test('Plush felt guard blocks painting unbacked layers before felt pair decodes', async () => {
  const { shouldPaintFigureLayers } = await import('../main/ets/components/BotAvatarFeltCache.ts');
  assert.equal(shouldPaintFigureLayers(false, false), true);
  assert.equal(shouldPaintFigureLayers(false, true), true);
  assert.equal(shouldPaintFigureLayers(true, false), false);
  assert.equal(shouldPaintFigureLayers(true, true), true);

  const avatarView = readMain('components/BotAvatarView.ets');
  assert.match(avatarView, /shouldPaintFigureLayers\(\s*figure\.felt,\s*felt !== undefined\s*\)/);
});

test('Stores decode asynchronously with downscale, write disk asynchronously, and trim RAM on onMemoryLevel', () => {
  const accountStore = readMain('state/AccountAvatarStore.ets');
  assert.match(accountStore, /fitAvatarDecodeSize/);
  assert.match(accountStore, /createPixelMap\(/);
  assert.doesNotMatch(accountStore, /createPixelMapSync/);
  assert.doesNotMatch(accountStore, /writeSync/);
  assert.match(accountStore, /fileIo\.rename/);

  const botStore = readMain('state/BotAvatarImageStore.ets');
  assert.match(botStore, /fitAvatarDecodeSize/);
  assert.match(botStore, /createPixelMap\(/);
  assert.doesNotMatch(botStore, /createPixelMapSync/);
  assert.doesNotMatch(botStore, /writeSync/);
  assert.match(botStore, /fileIo\.rename/);
  assert.match(botStore, /beginAuthoritativeSeed/);

  const entryAbility = readMain('entryability/EntryAbility.ets');
  assert.match(entryAbility, /onMemoryLevel\(/);
  assert.match(entryAbility, /accountAvatarStore\.clearMemory\(\)/);
  assert.match(entryAbility, /botAvatarImageStore\.clearMemory\(\)/);
});

test('AccountAvatar, SwarmYouMark, and BotAvatarView render cached PixelMaps with syncLoad and no loading-state initials flash', () => {
  const accountParts = readMain('components/AccountParts.ets');
  assert.match(accountParts, /accountAvatarStore/);
  assert.match(accountParts, /ACCOUNT_AVATAR_REV_KEY/);
  assert.match(accountParts, /\.syncLoad\(true\)/);
  assert.doesNotMatch(accountParts, /@State private imageFailed/);

  const swarmMarks = readMain('components/SwarmMarks.ets');
  assert.match(swarmMarks, /accountAvatarStore/);
  assert.match(swarmMarks, /ACCOUNT_AVATAR_REV_KEY/);
  assert.match(swarmMarks, /\.syncLoad\(true\)/);
  assert.doesNotMatch(swarmMarks, /@State private imageFailed/);

  const avatarView = readMain('components/BotAvatarView.ets');
  assert.match(avatarView, /botAvatarImageStore/);
  assert.match(avatarView, /BOT_AVATAR_REV_KEY/);
  assert.match(avatarView, /\.syncLoad\(true\)/);
  assert.match(avatarView, /@Prop botHostId: string = ''/);
  assert.match(avatarView, /@Prop botId: string = ''/);
  assert.match(avatarView, /@Prop botUpdatedAt: number = 0/);

  const accountState = readMain('state/AccountState.ets');
  assert.match(accountState, /observeAccountState/);
});

test('Overview, badge, and thread BotAvatarView sites pass botHostId, botId, and botUpdatedAt', () => {
  const checks = [
    ['components/OverviewResolvedView.ets', /BotAvatarView\(\{[\s\S]*?botHostId:[\s\S]*?botUpdatedAt:/],
    ['components/OverviewPanoramaView.ets', /BotAvatarView\(\{[\s\S]*?botHostId:\s*bot\.hostId[\s\S]*?botId:\s*bot\.id[\s\S]*?botUpdatedAt:\s*bot\.updatedAt/],
    ['pages/OverviewPage.ets', /BotAvatarView\(\{[\s\S]*?botHostId:\s*item\.botRequest\.hostId[\s\S]*?botId:\s*item\.botRequest\.botId[\s\S]*?botUpdatedAt:/],
    ['components/BotBadges.ets', /BotAvatarView\(\{[\s\S]*?botHostId:\s*this\.bot\.hostId[\s\S]*?botId:\s*this\.bot\.id[\s\S]*?botUpdatedAt:\s*this\.bot\.updatedAt/],
    ['components/BotThreadCards.ets', /BotAvatarView\(\{[\s\S]*?botHostId:\s*this\.hostId[\s\S]*?botId:\s*this\.entry\.botId[\s\S]*?botUpdatedAt:/],
  ];
  for (const [file, pattern] of checks) {
    assert.match(readMain(file), pattern, `${file} must pass botHostId, botId, and botUpdatedAt to BotAvatarView`);
  }
});

test('AppStore uploadBotAvatar seeds with updatedAt, refreshBots reconciles, and pairing revocation evicts host cache', async () => {
  const store = createAppStoreForAvatarTest();
  const events = [];
  let registeredFetcher = null;

  store.attachBotAvatarImages({
    setFetcher(fn) {
      registeredFetcher = fn;
    },
    warmFromDisk(hostId, botId, file, updatedAt) {
      events.push(['warmFromDisk', hostId, botId, file, updatedAt]);
    },
    prefetch(hostId, botId, file, updatedAt) {
      events.push(['prefetch', hostId, botId, file, updatedAt]);
    },
    async seedFromBase64(hostId, botId, file, updatedAt, dataBase64) {
      events.push(['seedFromBase64', hostId, botId, file, updatedAt, dataBase64]);
      return true;
    },
    reconcileHost(hostId, liveImageBotIds) {
      events.push(['reconcileHost', hostId, liveImageBotIds]);
    },
    retryHost(hostId) {
      events.push(['retryHost', hostId]);
    },
    evictBot(hostId, botId) {
      events.push(['evictBot', hostId, botId]);
    },
    evictHost(hostId) {
      events.push(['evictHost', hostId]);
    },
  });

  assert.equal(typeof registeredFetcher, 'function');

  const wire = new LiveSessions('h1', 'Mac');
  store.hosts = [{ id: 'h1', name: 'Mac', connection: 'direct', signal: 'connected' }];
  store.clients.set('h1', {
    wire,
    close() { wire.reset(); },
    async call(req) {
      if (req.method === 'bots.uploadAvatar') {
        return {
          botChanged: parseBotView(sampleBotWire({
            avatar: { kind: 'image', file: 'avatar.png', crop: { x: 0.1, y: 0, scale: 1.5 } },
            updatedAt: 5500,
          }), 'h1'),
        };
      }
      if (req.method === 'bots.readAvatar') {
        return { botAvatarDataUrl: 'data:image/png;base64,RkVUQ0g=' };
      }
      if (req.method === 'bots.list') {
        return {
          botList: {
            bots: [
              parseBotView(sampleBotWire({
                id: 'bot-dev',
                avatar: { kind: 'image', file: 'avatar.png', crop: { x: 0, y: 0, scale: 1 } },
                updatedAt: 6600,
              }), 'h1'),
              parseBotView(sampleBotWire({
                id: 'bot-preset',
                avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
                updatedAt: 6700,
              }), 'h1'),
            ],
            requests: [],
            channels: [],
          },
        };
      }
      return wire.receive({ type: 'response', id: req.id, result: null });
    },
  });

  // Upload seeds asynchronously with fixed filename + updatedAt and retains the data URL.
  const uploaded = await store.uploadBotAvatar('h1', 'bot-dev', 'image/png', 'VVBMT0FE', { x: 0.1, y: 0, scale: 1.5 });
  assert.equal(uploaded.updatedAt, 5500);
  assert.equal(store.botAvatars['h1/bot-dev'], 'data:image/png;base64,VVBMT0FE');
  assert.deepEqual(
    events.find((e) => e[0] === 'seedFromBase64'),
    ['seedFromBase64', 'h1', 'bot-dev', 'avatar.png', 5500, 'VVBMT0FE'],
  );

  // refreshBots retries host failures, reconciles live image bot IDs, prefetches updatedAt, and evicts removed/non-image bots.
  store.bots = store.bots.concat([parseBotView(sampleBotWire({ id: 'bot-gone' }), 'h1')]);
  events.length = 0;
  await store.refreshBots('h1');
  assert.ok(events.some((e) => e[0] === 'retryHost' && e[1] === 'h1'));
  assert.deepEqual(events.find((e) => e[0] === 'reconcileHost'), ['reconcileHost', 'h1', ['bot-dev']]);
  assert.ok(events.some((e) => e[0] === 'prefetch' && e[1] === 'h1' && e[2] === 'bot-dev' && e[3] === 'avatar.png' && e[4] === 6600));
  assert.ok(events.some((e) => e[0] === 'evictBot' && e[1] === 'h1' && e[2] === 'bot-preset'));
  assert.ok(events.some((e) => e[0] === 'evictBot' && e[1] === 'h1' && e[2] === 'bot-gone'));

  // restoreCachedLists warms disk-cached image bots with file + updatedAt on cold start.
  store.bots = [];
  store.deviceCache = {
    lists(hostId) {
      return hostId === 'h1' ? {
        sessions: [],
        bots: [parseBotView(sampleBotWire({ id: 'bot-warm', avatar: { kind: 'image', file: 'avatar.png' }, updatedAt: 7700 }), 'h1')],
      } : null;
    },
    saveLists() {},
  };
  events.length = 0;
  store.restoreCachedLists('h1');
  assert.deepEqual(events, [['warmFromDisk', 'h1', 'bot-warm', 'avatar.png', 7700]]);

  // Registered fetcher reads bot avatar over host wire and reports transient when offline.
  assert.deepEqual(await registeredFetcher('h1', 'bot-dev'), {
    kind: 'ok',
    dataUrl: 'data:image/png;base64,RkVUQ0g=',
  });
  store.hosts = [{ id: 'h1', name: 'Mac', connection: 'direct', signal: 'offline' }];
  assert.deepEqual(await registeredFetcher('h1', 'bot-dev'), { kind: 'transient' });

  // Revoked pairing (`removed`, `rejected`, `other_account`) immediately purges that host's bot avatar cache.
  store.botAvatars = { 'h1/bot-dev': 'data:image/png;base64,QUJD', 'h2/bot-other': 'data:image/png;base64,REVG' };
  events.length = 0;
  store.showHost(
    { id: 'h1', hostKey: 'h1', name: 'Mac', platform: 'macos', route: 'direct', addresses: [] },
    'unreachable',
    'removed',
  );
  assert.equal(store.botAvatars['h1/bot-dev'], undefined);
  assert.equal(store.botAvatars['h2/bot-other'], 'data:image/png;base64,REVG');
  assert.deepEqual(events, [['evictHost', 'h1']]);

  // Switching away from image avatar or removing the bot evicts its cached image.
  events.length = 0;
  store.upsertBot(parseBotView(sampleBotWire({ avatar: { kind: 'preset', preset: 'fox', palette: 'fox' } }), 'h1'));
  assert.ok(events.some((e) => e[0] === 'evictBot' && e[1] === 'h1' && e[2] === 'bot-dev'));

  events.length = 0;
  store.removeBotLocal('h1', 'bot-dev');
  assert.deepEqual(events, [['evictBot', 'h1', 'bot-dev']]);
});
