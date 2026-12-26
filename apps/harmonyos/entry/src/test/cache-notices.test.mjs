import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as cache from '../main/ets/state/PromptCacheModel.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import { openApp } from './app-store.mjs';

function phone(disk) {
  const live = new Map();
  const storage = {
    getSync: (key, fallback) => disk.get(key) ?? fallback,
    hasSync: key => disk.has(key),
    putSync(key, value) {
      if (disk.fail === 'write') throw new Error('full');
      disk.set(key, value);
    },
    deleteSync: key => disk.delete(key),
    async flush() {
      if (disk.fail === 'flush') throw new Error('full');
      if (disk.hold) await disk.hold.promise;
    },
  };
  const prefs = load('state/AppearancePrefs.ets', { preferences: { getPreferencesSync: () => storage } });
  prefs.initializeAppearancePrefs({});
  const app = openApp(disk, {
    ...prefs, AppStorage: { setOrCreate: (key, value) => live.set(key, value), get: key => live.get(key) },
  });
  const saved = prefs.loadAppearancePrefs();
  app.store.restoreCacheNotices(saved.cacheExpiryNotice, saved.cacheDropNotice);
  return { ...app, prefs, live };
}

test('local cache preferences default independently, survive restart and never call the computer', async () => {
  const disk = new Map();
  const { store, calls, live, prefs } = phone(disk);
  assert.equal(store.cacheExpiryNotice, true);
  assert.equal(store.cacheDropNotice, false);
  await store.setCacheNotice('expiry', false);
  assert.equal(live.get(prefs.APPEARANCE_KEY_CACHE_EXPIRY_NOTICE), false);
  assert.equal(store.cacheDropNotice, false);
  await store.setCacheNotice('drop', true);
  assert.equal(live.get(prefs.APPEARANCE_KEY_CACHE_DROP_NOTICE), true);
  assert.deepEqual(calls, []);
  const next = phone(disk);
  assert.equal(next.store.cacheExpiryNotice, false);
  assert.equal(next.store.cacheDropNotice, true);
});

test('a failed write or flush does not publish or leave an unsaved cache choice in preferences', async () => {
  for (const fail of ['write', 'flush']) {
    const disk = new Map();
    const { store, live, prefs, calls } = phone(disk);
    await store.setCacheNotice('drop', true);
    disk.fail = fail;
    await assert.rejects(store.setCacheNotice('drop', false));
    await assert.rejects(store.setCacheNotice('expiry', false));
    assert.equal(live.get(prefs.APPEARANCE_KEY_CACHE_DROP_NOTICE), true);
    assert.equal(store.cacheExpiryNotice, true);
    assert.equal(phone(disk).store.cacheDropNotice, true);
    assert.equal(phone(disk).store.cacheExpiryNotice, true);
    assert.deepEqual(calls, []);
  }
});

const { ComposerBar } = load('components/ComposerBar.ets', { ...kit, ...cache, PendingActionTracker });
const start = 1000000;
const end = start + 300000;
const drop = { at: start, baselineShare: 0.91, currentShare: 0.23, reason: 'compacted' };
function composer(expiry, hitDrop) {
  return Object.assign(new ComposerBar.struct(), {
    session: { id: 'h1/s', agentId: 'claude' },
    thread: { sessionId: 'h1/s', usage: { used: 30000, cache: { lastRequestAt: start, ttl: end - start } },
      cacheDrop: { ...drop } },
    cacheExpiryNotice: expiry, cacheDropNotice: hitDrop, cacheNow: start,
    items: [], draft: { text: 'hello', refs: [] }, strings: { language: 'en' },
  });
}

test('all four choices follow the clock while typing, with expiry first and the countdown independent', () => {
  for (const expiry of [false, true]) {
    for (const hitDrop of [false, true]) {
      const bar = composer(expiry, hitDrop);
      const lower = hitDrop ? 'drop' : null;
      assert.equal(bar.cacheNotice(), lower);
      bar.cacheNow = end - 60000;
      assert.equal(bar.cacheNotice(), expiry ? 'ending' : lower);
      assert.equal(bar.shouldShowExpiredCachePop(), false);
      assert.equal(bar.cacheCountdownText(), '1:00');
      bar.cacheNow = end;
      bar.draft.text = ' ';
      assert.equal(bar.cacheNotice(), lower);
      bar.draft.text = 'new draft';
      assert.equal(bar.cacheNotice(), expiry ? 'expired' : lower);
      assert.equal(bar.shouldShowExpiredCachePop(), expiry);
      assert.deepEqual(bar.cacheSnapshot().drop, drop);
    }
  }
});

test('closing one reminder keeps the other, deduplicates by occurrence and does not disable later notices', () => {
  const bar = composer(true, true);
  bar.cacheNow = end;
  bar.dismissCacheNotice();
  assert.equal(bar.cacheNotice(), 'drop');
  bar.dismissCacheNotice();
  assert.equal(bar.cacheNotice(), null);
  bar.thread.cacheDrop = { ...drop, missedTokens: 2000 };
  assert.equal(bar.cacheNotice(), null);
  bar.thread.cacheDrop.at++;
  assert.equal(bar.cacheNotice(), 'drop');
  bar.thread.usage.cache.lastRequestAt++;
  bar.cacheNow++;
  assert.equal(bar.cacheNotice(), 'expired');
  assert.equal(bar.cacheExpiryNotice, true);
  assert.equal(bar.cacheDropNotice, true);
});

test('a draft never inherits a previous thread notice or its dismissal, even at the same timestamp', () => {
  const bar = composer(false, true);
  bar.dismissCacheNotice();
  bar.session.id = 'h2/s';
  assert.equal(bar.cacheNotice(), null);
  bar.thread.sessionId = bar.session.id;
  assert.equal(bar.cacheNotice(), 'drop');
  bar.thread = { sessionId: 'h1/s', cacheDrop: drop };
  assert.equal(bar.cacheNotice(), null);
  bar.thread = { sessionId: 'h2/s' };
  assert.equal(bar.cacheNotice(), null);
});

test('dismissing an expiry never closes another session with the same expiry time', () => {
  const bar = composer(true, true);
  bar.cacheNow = end - 30000;
  assert.match(bar.cacheNoticeText(), /expires in 0:30/);
  bar.strings.language = 'zh-CN';
  assert.match(bar.cacheNoticeText(), /即将到期/);
  bar.dismissCacheNotice();
  assert.match(bar.cacheNoticeText(), /91%.*23%/);
  bar.cacheNow = end;
  assert.equal(bar.cacheNotice(), 'drop');
  bar.session.id = 'h2/s';
  bar.thread.sessionId = 'h2/s';
  assert.equal(bar.cacheNotice(), 'expired');
});

test('the composer keeps the confirmed preferences until a flush completes', async () => {
  const disk = new Map();
  disk.hold = Promise.withResolvers();
  const { store, live, prefs } = phone(disk);
  const write = store.setCacheNotice('expiry', false);
  assert.equal(live.get(prefs.APPEARANCE_KEY_CACHE_EXPIRY_NOTICE), true);
  assert.equal(store.cacheExpiryNotice, true);
  disk.hold.resolve();
  await write;
  assert.equal(live.get(prefs.APPEARANCE_KEY_CACHE_EXPIRY_NOTICE), false);
});

test('each local switch keeps its own change when both are saved together', async () => {
  const disk = new Map();
  const { store, calls } = phone(disk);
  await Promise.all([store.setCacheNotice('expiry', false), store.setCacheNotice('drop', true)]);
  assert.equal(store.cacheExpiryNotice, false);
  assert.equal(store.cacheDropNotice, true);
  assert.deepEqual(calls, []);
});
