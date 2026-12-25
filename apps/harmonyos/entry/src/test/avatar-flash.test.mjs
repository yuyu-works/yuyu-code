import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { HostSessions } from '../main/ets/state/HostSessions.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import * as drafts from '../main/ets/state/ComposerDrafts.ts';
import { normalizeLoadedDraft } from '../main/ets/state/DraftTypes.ts';
import * as sends from '../main/ets/state/PendingSend.ts';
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
    ...Object.keys(drafts),
    ...Object.keys(sends),
    'PreferencesDraftStorage', 'currentHostStorageScope',
    'HostSessions', 'AttachmentDraft', 'restoredTile', 'withSessionChanges', 'withThread',
    'buildGlobalNeedItems', 'isSessionPending', 'pendingAskReadKey', 'showAppToast', 'askLinkConfirmation',
    'writeAppearancePref', 'APPEARANCE_KEY_HOST_FILTER', 'APPEARANCE_KEY_HOME_BOT_ORDER',
    'util', 'readDraft', 'writeDraft', 'normalizeLoadedDraft', 'SessionSendCoordinator',
    source + '\nreturn AppStore;',
  );
  const Store = factory(
    ...Object.values(kit),
    ...Object.values(drafts),
    ...Object.values(sends),
    class { read() { return ''; } async write() {} }, () => 'official',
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

  // Memory pressure trim activates on LOW (1) only in background, and on CRITICAL (2+) regardless of foreground.
  assert.equal(shouldTrimAvatarMemoryOnLevel(0, false), false);
  assert.equal(shouldTrimAvatarMemoryOnLevel(0, true), false);
  assert.equal(shouldTrimAvatarMemoryOnLevel(1, false), true);
  assert.equal(shouldTrimAvatarMemoryOnLevel(1, true), false);
  assert.equal(shouldTrimAvatarMemoryOnLevel(2, false), true);
  assert.equal(shouldTrimAvatarMemoryOnLevel(2, true), true);
  assert.equal(shouldTrimAvatarMemoryOnLevel(3, true), true);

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
  assert.doesNotMatch(accountStore, /\bremoveFolder\(/);
  assert.match(accountStore, /fileIo\.rename/);
  assert.match(accountStore, /selectAccountAvatarDiskRemovals/);

  const botStore = readMain('state/BotAvatarImageStore.ets');
  assert.match(botStore, /fitAvatarDecodeSize/);
  assert.match(botStore, /createPixelMap\(/);
  assert.doesNotMatch(botStore, /createPixelMapSync/);
  assert.doesNotMatch(botStore, /writeSync/);
  assert.doesNotMatch(botStore, /\bremoveFolder\(/);
  assert.match(botStore, /fileIo\.rename/);
  assert.match(botStore, /beginAuthoritativeSeed/);
  assert.match(botStore, /selectBotAvatarDiskPrune/);

  const entryAbility = readMain('entryability/EntryAbility.ets');
  assert.match(entryAbility, /onMemoryLevel\(/);
  assert.match(entryAbility, /shouldTrimAvatarMemoryOnLevel\(\s*level,\s*this\.isForeground\s*\)/);
  assert.match(entryAbility, /accountAvatarStore\.clearMemory\(\)/);
  assert.match(entryAbility, /botAvatarImageStore\.clearMemory\(\)/);

  const settingsPage = readMain('pages/SettingsPage.ets');
  assert.match(settingsPage, /await\s+Promise\.all\(\[\s*accountAvatarStore\.clearCache\(\),\s*botAvatarImageStore\.clearCache\(\),?\s*\]\)/);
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
  assert.equal(store.botAvatarUrl('h1', 'bot-dev'), 'data:image/png;base64,VVBMT0FE');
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

test('Disk pruning helpers clean stale account avatars, stray temp files, and enforce bot global mtime quota', async () => {
  const { selectAccountAvatarDiskRemovals } = await import('../main/ets/state/AccountAvatarCache.ts');
  const {
    BOT_AVATAR_MAX_DISK_BYTES,
    BOT_AVATAR_MAX_DISK_FILES,
    selectBotAvatarDiskPrune,
  } = await import('../main/ets/state/BotAvatarImageCache.ts');

  assert.ok(BOT_AVATAR_MAX_DISK_FILES >= 48);
  assert.ok(BOT_AVATAR_MAX_DISK_BYTES >= 16 * 1024 * 1024);

  // Account avatar directory keeps only the current file and removes old acct-*.img + stray *.tmp.*.
  assert.deepEqual(
    selectAccountAvatarDiskRemovals(
      ['acct-old1.img', 'acct-current.img', 'acct-old2.img', 'acct-current.img.tmp.3', 'stray.tmp.1', 'notes.txt'],
      'acct-current.img',
    ).sort(),
    ['acct-current.img.tmp.3', 'acct-old1.img', 'acct-old2.img', 'stray.tmp.1'],
  );

  // Bot avatar global pruning always drops stray *.tmp.*, then evicts oldest mtime by file count and byte cap,
  // while never evicting keepFileName.
  const entries = [
    { name: 'bot-h1-b1-old.img', size: 600, mtime: 100 },
    { name: 'bot-h1-b2-mid.img', size: 600, mtime: 200 },
    { name: 'bot-h1-b3-new.img', size: 600, mtime: 300 },
    { name: 'bot-h1-b4-keep.img', size: 900, mtime: 50 },
    { name: 'bot-h1-b4-keep.img.tmp.7', size: 120, mtime: 400 },
  ];
  // Max 3 files, max 2000 bytes: tmp dropped, then oldest non-keep (old) dropped -> 3 files, 2100 bytes -> mid also dropped -> 2 files, 1500 bytes.
  assert.deepEqual(
    selectBotAvatarDiskPrune(entries, 'bot-h1-b4-keep.img', 3, 2000),
    ['bot-h1-b4-keep.img.tmp.7', 'bot-h1-b1-old.img', 'bot-h1-b2-mid.img'],
  );
  // Keep file is never evicted even when its own size exceeds maxBytes.
  assert.deepEqual(
    selectBotAvatarDiskPrune(
      [
        { name: 'bot-h1-b1-a.img', size: 200, mtime: 10 },
        { name: 'bot-h1-b2-huge.img', size: 5000, mtime: 20 },
      ],
      'bot-h1-b2-huge.img',
      10,
      1000,
    ),
    ['bot-h1-b1-a.img'],
  );
  // When already within quota, only stray *.tmp.* files are removed.
  assert.deepEqual(
    selectBotAvatarDiskPrune(
      [
        { name: 'bot-h1-b1-a.img', size: 200, mtime: 10 },
        { name: 'bot-h1-b1-a.img.tmp.2', size: 200, mtime: 11 },
      ],
      'bot-h1-b1-a.img',
      10,
      1000,
    ),
    ['bot-h1-b1-a.img.tmp.2'],
  );
});

test('InlineAvatarCache separates clear generation from UI revision so concurrent data URLs do not cancel each other', async () => {
  const { InlineAvatarCache } = await import('../main/ets/state/BotAvatarImageCache.ts');

  const released = [];
  const inline = new InlineAvatarCache(4, (img) => img.release());
  const urlA = 'data:image/png;base64,QUFB';
  const urlB = 'data:image/png;base64,QkJC';
  const urlC = 'data:image/png;base64,Q0ND';

  const genA = inline.beginLoad(urlA);
  const genB = inline.beginLoad(urlB);
  assert.equal(genA, 0);
  assert.equal(genB, 0);
  assert.equal(inline.beginLoad(urlA), null);

  const rev0 = inline.getRevision();
  const bmpA = fakeBitmap('inline-a', released);
  assert.equal(inline.finishLoad(urlA, genA, bmpA), true);
  assert.equal(inline.getGeneration(), 0);
  assert.equal(inline.getRevision(), rev0 + 1);

  // Completing urlA must NOT invalidate concurrent urlB decode.
  const bmpB = fakeBitmap('inline-b', released);
  assert.equal(inline.finishLoad(urlB, genB, bmpB), true);
  assert.equal(inline.getGeneration(), 0);
  assert.equal(inline.getRevision(), rev0 + 2);
  assert.deepEqual(released, []);
  assert.equal(inline.resolve(urlA).image, bmpA);
  assert.equal(inline.resolve(urlB).image, bmpB);

  // clear() increments generation and invalidates any in-flight inline decode without disturbing new loads.
  const genC = inline.beginLoad(urlC);
  assert.equal(genC, 0);
  inline.clear();
  assert.equal(inline.getGeneration(), 1);
  assert.ok(released.includes('inline-a'));
  assert.ok(released.includes('inline-b'));

  const genC2 = inline.beginLoad(urlC);
  assert.equal(genC2, 1);

  const staleBmpC = fakeBitmap('inline-c-stale', released);
  assert.equal(inline.finishLoad(urlC, genC, staleBmpC), false);
  assert.ok(released.includes('inline-c-stale'));
  assert.equal(inline.failLoad(urlC, genC), false);
  assert.equal(inline.resolve(urlC).kind, 'loading');

  const freshBmpC = fakeBitmap('inline-c-fresh', released);
  assert.equal(inline.finishLoad(urlC, genC2, freshBmpC), true);
  assert.equal(inline.resolve(urlC).image, freshBmpC);
});

function createFakeFileIo() {
  const dirs = new Set();
  const files = new Map();
  let clock = 1000;
  let nextFd = 1;
  const openFds = new Map();
  let writeHook = null;

  const parentDir = (p) => {
    const idx = p.lastIndexOf('/');
    return idx > 0 ? p.slice(0, idx) : '/';
  };

  const fileIo = {
    OpenMode: { READ_ONLY: 1, CREATE: 2, TRUNC: 4, READ_WRITE: 8 },
    async access(path) {
      return dirs.has(path) || files.has(path);
    },
    async mkdir(path) {
      dirs.add(path);
    },
    async listFile(dir) {
      const prefix = dir.endsWith('/') ? dir : `${dir}/`;
      const out = [];
      for (const key of files.keys()) {
        if (key.startsWith(prefix)) {
          const rest = key.slice(prefix.length);
          if (!rest.includes('/')) out.push(rest);
        }
      }
      return out;
    },
    async stat(path) {
      if (dirs.has(path)) return { size: 0, mtime: clock, isDirectory: () => true };
      const rec = files.get(path);
      if (!rec) throw new Error(`ENOENT: ${path}`);
      return { size: rec.buf.byteLength, mtime: rec.mtime, isDirectory: () => false };
    },
    async open(path, mode) {
      const fd = nextFd++;
      if ((mode & 2) !== 0 && !files.has(path)) {
        files.set(path, { buf: new ArrayBuffer(0), mtime: ++clock });
      }
      openFds.set(fd, path);
      return { fd };
    },
    async read(fd, buf) {
      const path = openFds.get(fd);
      const rec = files.get(path);
      if (!rec) return 0;
      const src = new Uint8Array(rec.buf);
      const dst = new Uint8Array(buf);
      const n = Math.min(src.byteLength, dst.byteLength);
      dst.set(src.subarray(0, n));
      return n;
    },
    async write(fd, buf) {
      if (writeHook) await writeHook(openFds.get(fd));
      const path = openFds.get(fd);
      const copy = buf.slice(0);
      files.set(path, { buf: copy, mtime: ++clock });
      return copy.byteLength;
    },
    async close(file) {
      openFds.delete(file.fd);
    },
    async rename(from, to) {
      const rec = files.get(from);
      if (!rec) throw new Error(`ENOENT rename: ${from}`);
      files.delete(from);
      dirs.add(parentDir(to));
      files.set(to, { buf: rec.buf, mtime: ++clock });
    },
    async unlink(path) {
      files.delete(path);
    },
    async rmdir(path) {
      dirs.delete(path);
    },
  };

  return {
    fileIo,
    dirs,
    files,
    seedFile(path, bytesLen, mtime) {
      dirs.add(parentDir(path));
      files.set(path, { buf: new ArrayBuffer(bytesLen), mtime });
    },
    setWriteHook(fn) {
      writeHook = fn;
    },
  };
}

function loadStoreForTest(relPath, extraDeps) {
  const source = stripTypeScriptTypes(readMain(relPath))
    .replace(/^import[\s\S]*?;\r?\n/gm, '')
    .replace(/^export type[\s\S]*?;\r?\n/gm, '')
    .replace(/^export /gm, '');
  const storage = new Map();
  const AppStorage = {
    has(k) { return storage.has(k); },
    setOrCreate(k, v) { storage.set(k, v); },
    get(k) { return storage.get(k); },
  };
  const depNames = Object.keys(extraDeps);
  const depValues = Object.values(extraDeps);
  const fn = new Function(
    'AppStorage',
    ...depNames,
    source + '\nreturn typeof accountAvatarStore !== "undefined" ? accountAvatarStore : botAvatarImageStore;',
  );
  return { store: fn(AppStorage, ...depValues), storage };
}

test('AccountAvatarStore: prunes stale disk files and stray temps after write, and serializes clearCache on diskQueue', async () => {
  const accountCacheMod = await import('../main/ets/state/AccountAvatarCache.ts');
  const fs = createFakeFileIo();
  const root = '/cache/account-avatars';
  fs.seedFile(`${root}/acct-stale1.img`, 64, 100);
  fs.seedFile(`${root}/acct-stale2.img.tmp.9`, 32, 110);

  let syncRemoveCalled = 0;
  const { store } = loadStoreForTest('state/AccountAvatarStore.ets', {
    fileIo: fs.fileIo,
    image: { createImageSource: () => { throw new Error('unused'); } },
    http: { createHttp: () => { throw new Error('unused'); }, RequestMethod: { GET: 'GET' }, HttpDataType: { ARRAY_BUFFER: 2 } },
    ...accountCacheMod,
    accountAvatarCacheRoot: () => root,
    removeFolder: () => { syncRemoveCalled++; },
  });

  const acct = 'acct-1';
  const url = 'https://cdn.example.com/v2.png';
  const gen = store.cache.getGeneration();
  store.scheduleWriteDisk(acct, url, new ArrayBuffer(128), gen);
  await store.diskQueue;

  const expected = `${root}/${accountCacheMod.accountAvatarDiskFileName(acct, url)}`;
  assert.deepEqual([...fs.files.keys()], [expected]);

  // Serialize clearCache behind an in-flight disk write without calling synchronous removeFolder.
  let releaseWrite;
  const writeStarted = new Promise((resolve) => {
    fs.setWriteHook(async () => {
      resolve();
      await new Promise((r) => { releaseWrite = r; });
    });
  });

  const url2 = 'https://cdn.example.com/v3.png';
  store.scheduleWriteDisk(acct, url2, new ArrayBuffer(128), store.cache.getGeneration());
  await writeStarted;

  const clearPromise = store.clearCache();
  assert.equal(syncRemoveCalled, 0);
  assert.ok(clearPromise && typeof clearPromise.then === 'function', 'clearCache() must return a Promise');

  // While the prior write is paused, clearCache is queued behind it and must not race ahead.
  assert.ok(fs.files.has(expected));
  releaseWrite();
  await clearPromise;

  assert.equal(fs.files.size, 0);
  assert.equal(fs.dirs.has(root), false);
});

test('BotAvatarImageStore: concurrent inline decodes survive without false invalidation, disk quota prunes by mtime, clearCache serializes on diskQueue', async () => {
  const accountCacheMod = await import('../main/ets/state/AccountAvatarCache.ts');
  const botCacheMod = await import('../main/ets/state/BotAvatarImageCache.ts');
  const avatarSvgMod = await import('../main/ets/state/AvatarSvg.ts');
  const fs = createFakeFileIo();
  const root = '/cache/bot-avatars';

  const pendingDecodes = [];
  const released = [];
  let decodeCount = 0;
  let syncRemoveCalled = 0;

  const { store, storage } = loadStoreForTest('state/BotAvatarImageStore.ets', {
    util: {
      Base64Helper: class {
        async decode(b64) {
          return new Uint8Array(Buffer.from(b64, 'base64'));
        }
      },
    },
    fileIo: fs.fileIo,
    image: {
      createImageSource() {
        const id = ++decodeCount;
        return {
          async getImageInfo() { return { size: { width: 100, height: 100 } }; },
          createPixelMap() {
            return new Promise((resolve) => {
              pendingDecodes.push({ id, resolve: () => resolve(fakeBitmap(`pm-${id}`, released)) });
            });
          },
          async release() {},
        };
      },
    },
    fitAvatarDecodeSize: accountCacheMod.fitAvatarDecodeSize,
    ...botCacheMod,
    ...avatarSvgMod,
    botAvatarCacheRoot: () => root,
    removeFolder: () => { syncRemoveCalled++; },
  });

  // Two concurrent inline data URLs: first finishing must NOT discard the second PixelMap.
  const urlA = 'data:image/png;base64,QUFB';
  const urlB = 'data:image/png;base64,QkJC';
  assert.equal(store.resolveInlineDataUrl(urlA).kind, 'loading');
  assert.equal(store.resolveInlineDataUrl(urlB).kind, 'loading');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(pendingDecodes.length, 2);

  pendingDecodes[0].resolve();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(store.resolveInlineDataUrl(urlA).kind, 'ready');
  const revAfterA = storage.get('yuyu_bot_avatar_rev');

  pendingDecodes[1].resolve();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(store.resolveInlineDataUrl(urlB).kind, 'ready');
  assert.ok(storage.get('yuyu_bot_avatar_rev') > revAfterA);
  assert.equal(decodeCount, 2, 'second inline data URL must not be discarded and re-decoded');

  // Seed > BOT_AVATAR_MAX_DISK_FILES existing files plus a stray *.tmp.*, then write one new bot avatar.
  for (let i = 0; i < botCacheMod.BOT_AVATAR_MAX_DISK_FILES + 2; i++) {
    fs.seedFile(`${root}/bot-h0-b${String(i).padStart(3, '0')}-x.img`, 128, 100 + i);
  }
  fs.seedFile(`${root}/bot-h0-b000-x.img.tmp.5`, 64, 999);

  const tok = store.cache.beginLoad('h1', 'bot-new', botCacheMod.botAvatarVersion('avatar.png', 5000));
  store.scheduleWriteDiskAndPruneOldVersions('h1', 'bot-new', botCacheMod.botAvatarVersion('avatar.png', 5000), new ArrayBuffer(256), tok);
  await store.diskQueue;

  assert.equal(fs.files.size, botCacheMod.BOT_AVATAR_MAX_DISK_FILES);
  assert.equal(fs.files.has(`${root}/bot-h0-b000-x.img.tmp.5`), false);
  assert.equal(fs.files.has(`${root}/bot-h0-b000-x.img`), false);
  assert.equal(fs.files.has(`${root}/bot-h0-b001-x.img`), false);
  assert.equal(fs.files.has(`${root}/bot-h0-b002-x.img`), false);
  const keptPath = `${root}/${botCacheMod.botAvatarDiskFileName('h1', 'bot-new', botCacheMod.botAvatarVersion('avatar.png', 5000))}`;
  assert.equal(fs.files.has(keptPath), true);

  // clearCache() must serialize asynchronously behind an in-flight write on diskQueue.
  let releaseWrite;
  const writeStarted = new Promise((resolve) => {
    fs.setWriteHook(async () => {
      resolve();
      await new Promise((r) => { releaseWrite = r; });
    });
  });

  const tok2 = store.cache.beginLoad('h1', 'bot-2', botCacheMod.botAvatarVersion('avatar.png', 6000));
  store.scheduleWriteDiskAndPruneOldVersions('h1', 'bot-2', botCacheMod.botAvatarVersion('avatar.png', 6000), new ArrayBuffer(128), tok2);
  await writeStarted;

  const clearPromise = store.clearCache();
  assert.equal(syncRemoveCalled, 0);
  assert.ok(clearPromise && typeof clearPromise.then === 'function', 'clearCache() must return a Promise');
  assert.ok(fs.files.has(keptPath));
  releaseWrite();
  await clearPromise;

  assert.equal(fs.files.size, 0);
  assert.equal(fs.dirs.has(root), false);
});


test('AppStore: botAvatars consistently uses 3-part botAvatarKey for fetch, upload, switch-away, and bot removal', async () => {
  const store = createAppStoreForAvatarTest();
  store.hosts = [{ id: 'h1', name: 'Studio', signal: 'connected', connection: 'direct' }];
  const bot = parseBotView(sampleBotWire({
    id: 'bot-dev',
    avatar: { kind: 'image', file: 'v1.png', crop: { x: 0, y: 0, scale: 1 } },
  }), 'h1');
  store.bots = [bot];

  let fetchFn = null;
  store.attachBotAvatarImages({
    setFetcher(fn) { fetchFn = fn; },
    prefetch() {},
    evictBot() {},
    reconcileHost() {},
    seedFromBase64: async () => {},
  });
  const wire = new LiveSessions('h1', 'Studio');
  store.clients.set('h1', {
    wire,
    close() { wire.reset(); },
    async call(req) {
      if (req.method === 'bots.readAvatar') {
        return { botAvatarDataUrl: 'data:image/png;base64,QUJD' };
      }
      if (req.method === 'bots.uploadAvatar') {
        return {
          botChanged: parseBotView(sampleBotWire({
            id: 'bot-dev',
            avatar: { kind: 'image', file: 'v2.png', crop: { x: 0, y: 0, scale: 1 } },
            updatedAt: 3000,
          }), 'h1'),
        };
      }
      return {};
    },
  });
  assert.ok(fetchFn, 'fetcher registered');

  // 1. Fetch stores under 3-part key (never 2-part) and botAvatarUrl reads it
  const res = await fetchFn('h1', 'bot-dev', 'v1.png');
  assert.equal(res.kind, 'ok');
  assert.equal(store.botAvatarUrl('h1', 'bot-dev'), 'data:image/png;base64,QUJD');
  assert.equal(store.botAvatars['h1/bot-dev'], undefined);
  assert.deepEqual(Object.keys(store.botAvatars), [kit.botAvatarKey('h1', 'bot-dev', 'v1.png')]);

  // 2. Upload replaces old 3-part key with new 3-part key
  await store.uploadBotAvatar('h1', 'bot-dev', 'image/png', 'REVG');
  assert.equal(store.botAvatarUrl('h1', 'bot-dev'), 'data:image/png;base64,REVG');
  assert.deepEqual(Object.keys(store.botAvatars), [kit.botAvatarKey('h1', 'bot-dev', 'v2.png')]);

  // 3. Switching avatar away from picture evicts the 3-part key cleanly
  const monsterBot = parseBotView(sampleBotWire({
    id: 'bot-dev',
    avatar: { kind: 'monster', shape: 'round', eyes: 'dots', palette: 'amber' },
  }), 'h1');
  store.bots = [monsterBot];
  store.syncBotAvatarForBot(monsterBot);
  assert.deepEqual(Object.keys(store.botAvatars), []);
  assert.equal(store.botAvatarUrl('h1', 'bot-dev'), '');
});
