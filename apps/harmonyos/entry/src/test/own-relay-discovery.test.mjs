
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';

const VALID_KEY = `krk_${kit.encodeBase64Url(new Uint8Array(32).fill(6))}`;
const VALID_PIN = kit.encodeBase64Url(new Uint8Array(32).fill(11));
const HOST_RELAY_ID = 'eh7ddx5bksrgcytl7bkai36se4';
const HOST_PUBKEY = kit.encodeBase64Url(new Uint8Array(32).fill(3));

function createStoreHarness() {
  const tags = {
    ALIAS: 1,
    SECRET: 2,
    RETURN_TYPE: 3,
    ACCESSIBILITY: 4,
    SYNC_TYPE: 5,
    CONFLICT_RESOLUTION: 6,
    RETURN_LIMIT: 7,
    RETURN_OFFSET: 8,
  };
  const assetRecords = new Map();
  const keyQueries = [];
  let failAdd = false;
  let failRemove = false;
  const asset = {
    Tag: tags,
    ReturnType: { ALL: 1, ATTRIBUTES: 2 },
    Accessibility: { DEVICE_FIRST_UNLOCKED: 2 },
    SyncType: { NEVER: 0 },
    ConflictResolution: { OVERWRITE: 1 },
    ErrorCode: { NOT_FOUND: 24000002 },
    async add(attrs) {
      if (failAdd) {
        throw Object.assign(new Error('asset store unavailable'), { code: 24000001 });
      }
      const alias = kit.utf8Decode(attrs.get(tags.ALIAS));
      assert.equal(attrs.get(tags.SYNC_TYPE), 0);
      assert.equal(attrs.get(tags.ACCESSIBILITY), 2);
      assert.equal(attrs.get(tags.CONFLICT_RESOLUTION), 1);
      assetRecords.set(alias, attrs.get(tags.SECRET));
    },
    async query(query) {
      if (query.get(tags.RETURN_TYPE) === this.ReturnType.ATTRIBUTES) {
        const offset = query.get(tags.RETURN_OFFSET) ?? 0;
        return Array.from(assetRecords.keys()).slice(offset, offset + query.get(tags.RETURN_LIMIT)).map((alias) => ({
          get(tag) {
            assert.equal(tag, tags.ALIAS);
            return kit.utf8Encode(alias);
          },
        }));
      }
      const alias = kit.utf8Decode(query.get(tags.ALIAS));
      keyQueries.push(alias);
      if (!assetRecords.has(alias)) {
        throw Object.assign(new Error('not found'), { code: 24000002 });
      }
      return [new Map([[tags.SECRET, assetRecords.get(alias)]])];
    },
    async remove(query) {
      if (failRemove) throw Object.assign(new Error('asset store unavailable'), { code: 24000001 });
      assert.equal(query.size, 1);
      const alias = kit.utf8Decode(query.get(tags.ALIAS));
      if (!assetRecords.has(alias)) {
        throw Object.assign(new Error('not found'), { code: 24000002 });
      }
      assetRecords.delete(alias);
    },
  };

  const prefsData = new Map();
  const preferences = {
    getPreferencesSync() {
      return {
        getSync(key, fallback) {
          return prefsData.has(key) ? prefsData.get(key) : fallback;
        },
        putSync(key, value) {
          prefsData.set(key, value);
        },
        async flush() {},
      };
    },
  };

  const appStorageMap = new Map();
  const AppStorage = {
    setOrCreate(key, value) {
      appStorageMap.set(key, value);
    },
    get(key) {
      return appStorageMap.get(key);
    },
  };

  const source = readFileSync(new URL('../main/ets/state/OwnRelayDiscoveryStore.ets', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from '[^']+';\r?\n/gm, '')
    .replace(/^export /gm, '');

  const bindings = {
    removeCompanyAliases: load('state/CompanyAssets.ets', { asset, utf8Encode: kit.utf8Encode }).removeCompanyAliases,
    preferences,
    asset,
    AppStorage,
    isOwnRelayAccessKey: kit.isOwnRelayAccessKey,
    isOwnRelayLoopbackHost: kit.isOwnRelayLoopbackHost,
    isOwnRelayOfficialHost: kit.isOwnRelayOfficialHost,
    isValidPin: kit.isValidPin,
    ownRelayDisplayName: kit.ownRelayDisplayName,
    ownRelayKeyTail: kit.ownRelayKeyTail,
    parseHttpOrigin: kit.parseHttpOrigin,
    parseOwnRelayDiscoveryLink: kit.parseOwnRelayDiscoveryLink,
    pinnedTarget: kit.pinnedTarget,
    utf8Decode: kit.utf8Decode,
    utf8Encode: kit.utf8Encode,
  };

  const factory = new Function(
    ...Object.keys(bindings),
    stripTypeScriptTypes(source) +
      '\nreturn { OWN_RELAY_DISCOVERY_SUMMARY_KEY, OWN_RELAY_DISCOVERY_LIST_KEY, OwnRelayDiscoveryStore, ownRelayDiscoveryStore, initializeOwnRelayDiscovery, emptyOwnRelayDiscoverySummary };',
  );
  const mod = factory(...Object.values(bindings));
  return {
    mod,
    assetRecords,
    keyQueries,
    prefsData,
    appStorageMap,
    setFailAdd(v) { failAdd = v; },
    setFailRemove(v) { failRemove = v; },
  };
}

test('removal retains the company relay index until every key can be deleted', async () => {
  const h = createStoreHarness();
  const store = h.mod.ownRelayDiscoveryStore;
  const scope = kit.computeInstanceScopeKey('https://corp.example', '550e8400-e29b-41d4-a716-446655440010');
  store.initialize({}, scope);
  for (const host of ['one', 'two']) {
    assert.equal((await store.addLink(`https://${host}.example.test#key=${VALID_KEY}`)).ok, true);
  }
  store.switchScope('official');
  h.setFailRemove(true);
  await assert.rejects(store.purgeScope(scope));
  assert.equal(JSON.parse(h.prefsData.get('entries')).length, 2);
  h.setFailRemove(false);
  await store.purgeScope(scope);
  assert.equal(h.assetRecords.size, 0);
  assert.equal(h.prefsData.get('entries'), '');
});

test('a damaged company relay index can be cleared by exact alias without opening any keys', async () => {
  const h = createStoreHarness();
  const store = h.mod.ownRelayDiscoveryStore;
  const scope = 'inst_' + 'a'.repeat(24);
  store.initialize({});
  h.prefsData.set('entries', '{broken');
  const keep = ['kettu.own-relay-discovery.key', `yuyu.inst.${scope}.own-relay-extra.abc`,
    `yuyu.inst.${scope}1.own-relay.abc`, `yuyu.inst.${scope}.damaged-host.abc`];
  for (const name of keep) h.assetRecords.set(name, new Uint8Array());
  for (let i = 0; i < 90; i++) h.assetRecords.set(`yuyu.inst.${scope}.own-relay.${i}`, new Uint8Array());
  await store.purgeScope(scope);
  assert.deepEqual(h.keyQueries, []);
  assert.deepEqual([...h.assetRecords.keys()], keep);
  assert.equal(h.prefsData.get('entries'), '');
});

test('company relay reads never return a late key or fall back to a personal key after switching', async () => {
  for (const missing of [true, false]) {
    const h = createStoreHarness();
    const store = h.mod.ownRelayDiscoveryStore;
    const scope = 'inst_' + 'a'.repeat(24);
    store.initialize({}, scope);
    assert.equal((await store.saveLink(`https://company.example.test#key=${VALID_KEY}`)).ok, true);
    const alias = `yuyu.inst.${scope}.own-relay.default`;
    h.assetRecords.set('kettu.own-relay-discovery.key', kit.utf8Encode(VALID_KEY));
    if (missing) h.assetRecords.delete(alias);
    const read = store.loadAccessKeyFor('default');
    store.switchScope('official');
    assert.equal(await read, null);
    assert.deepEqual(h.keyQueries, [alias]);
  }
});

test('OwnRelayDiscoveryStore stores access keys only in the asset store', async () => {
  const h = createStoreHarness();
  const store = h.mod.ownRelayDiscoveryStore;
  store.initialize({});
  assert.equal(store.getSummary().configured, false);

  const badOfficial = await store.saveLink(`https://relay.kettu.sh#key=${VALID_KEY}`);
  assert.equal(badOfficial.ok, false);
  assert.equal(badOfficial.error, 'invalid_link');
  assert.equal(h.assetRecords.size, 0);

  const saved = await store.saveLink(`https://relay.example.test:7443#key=${VALID_KEY}&pin=${VALID_PIN}`);
  assert.equal(saved.ok, true);
  assert.equal(saved.summary.configured, true);
  assert.equal(saved.summary.url, 'https://relay.example.test:7443');
  assert.equal(saved.summary.label, 'relay.example.test:7443');
  assert.equal(saved.summary.pinned, true);
  assert.equal(saved.summary.pin, VALID_PIN);
  assert.equal(saved.summary.keyTail, kit.ownRelayKeyTail(VALID_KEY));

  const prefsDump = JSON.stringify(Array.from(h.prefsData.entries()));
  const appStorageDump = JSON.stringify(Array.from(h.appStorageMap.entries()));
  assert.equal(prefsDump.includes(VALID_KEY), false);
  assert.equal(appStorageDump.includes(VALID_KEY), false);
  assert.equal(await store.loadAccessKey(), VALID_KEY);

  const restarted = new h.mod.OwnRelayDiscoveryStore();
  restarted.initialize({});
  assert.equal(restarted.getSummary().configured, true);
  assert.equal(restarted.getSummary().url, 'https://relay.example.test:7443');
  assert.equal(restarted.getSummary().pinned, true);
  assert.equal(await restarted.loadAccessKey(), VALID_KEY);

  h.setFailAdd(true);
  const failedWrite = await store.saveLink(`https://other.example.test#key=${VALID_KEY}`);
  assert.equal(failedWrite.ok, false);
  assert.equal(failedWrite.error, 'storage');
  assert.equal(store.getSummary().url, 'https://relay.example.test:7443');
  h.setFailAdd(false);

  await store.clearLink();
  assert.equal(store.getSummary().configured, false);
  assert.equal(h.assetRecords.size, 0);
  assert.equal(await store.loadAccessKey(), null);
  assert.equal(h.appStorageMap.get(h.mod.OWN_RELAY_DISCOVERY_SUMMARY_KEY).configured, false);

  h.prefsData.set('url', 'https://relay.kettu.sh');
  const poisoned = new h.mod.OwnRelayDiscoveryStore();
  poisoned.initialize({});
  assert.equal(poisoned.getSummary().configured, false);
});

function createComputersHarness(options = {}) {
  const appStorageMap = new Map();
  const AppStorage = {
    setOrCreate(key, value) { appStorageMap.set(key, value); },
    get(key) { return appStorageMap.get(key); },
  };
  const httpCalls = [];
  const pinnedCalls = [];
  let accountTouched = 0;

  const http = {
    RequestMethod: { GET: 'GET' },
    HttpDataType: { STRING: 'STRING' },
    createHttp: () => ({
      async request(url, opts) {
        httpCalls.push({ url, opts });
        const resp = options.onHttp ? await options.onHttp(url, opts) : { status: 200, body: '{"hosts":[]}' };
        if (resp === null) throw new Error('network error');
        return { responseCode: resp.status, result: resp.body };
      },
      destroy() {},
    }),
  };

  const pinnedHttpGet = async (origin, path, pin, headers, timeoutMs) => {
    pinnedCalls.push({ origin, path, pin, headers, timeoutMs });
    return options.onPinned ? await options.onPinned(origin, path, pin, headers) : null;
  };

  const accountSession = {
    sessionGeneration: 1,
    state: { status: 'signedOut', error: '' },
    async relayToken() { accountTouched++; return null; },
    async clients() { accountTouched++; return null; },
  };

  const relayRegions = {
    relayOn: true,
    supportsRelayTokens: true,
    discoveryEndpoints: () => [],
    officialPinOf: () => null,
    async mainCredential() { accountTouched++; return null; },
  };

  let currentSummary = options.summary;
  let currentAccessKey = options.accessKey;
  let currentEntries = options.entries ?? null;
  let currentKeysById = options.keysById ?? null;
  const ownRelayDiscoveryStore = {
    getSummary: () => currentSummary,
    loadAccessKey: async () => currentAccessKey,
    listEntries: () => {
      if (currentEntries !== null) return currentEntries;
      if (currentSummary && currentSummary.configured) {
        return [{
          id: 'default',
          url: currentSummary.url,
          label: currentSummary.label,
          name: '',
          pin: currentSummary.pin,
          pinned: currentSummary.pinned,
          keyTail: currentSummary.keyTail,
          addedAt: 0,
        }];
      }
      return [];
    },
    loadAccessKeyFor: async (id) => {
      if (currentKeysById !== null) return currentKeysById[id] ?? null;
      return currentAccessKey;
    },
  };

  const source = readFileSync(new URL('../main/ets/state/AccountComputers.ets', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from '[^']+';\r?\n/gm, '')
    .replace(/^export /gm, '');

  const bindings = {
    http,
    AppStorage,
    accountSession,
    ownRelayDiscoveryStore,
    relayRegions,
    pinnedHttpGet,
    collectAccountHosts: kit.collectAccountHosts,
    collectOwnRelayHosts: kit.collectOwnRelayHosts,
    isOwnRelayLoopbackHost: kit.isOwnRelayLoopbackHost,
    isOwnRelayOfficialHost: kit.isOwnRelayOfficialHost,
    isValidPin: kit.isValidPin,
    mapOwnRelayHostsToComputers: kit.mapOwnRelayHostsToComputers,
    mergeAccountComputers: kit.mergeAccountComputers,
    parseHttpOrigin: kit.parseHttpOrigin,
    pinnedTarget: kit.pinnedTarget,
    RELAY_URL: kit.RELAY_URL,
    trustedRelay: kit.trustedRelay,
  };

  const factory = new Function(
    ...Object.keys(bindings),
    stripTypeScriptTypes(source) +
      '\nreturn { OWN_RELAY_COMPUTERS_KEY, refreshOwnRelayComputers, emptyOwnRelayComputers };',
  );
  const mod = factory(...Object.values(bindings));
  return {
    mod,
    appStorageMap,
    httpCalls,
    pinnedCalls,
    getAccountTouched: () => accountTouched,
    setSummary: (s) => { currentSummary = s; },
    setAccessKey: (k) => { currentAccessKey = k; },
  };
}

test('Own relay discovery supports pinned and unpinned hosts and classifies 401 and 404', async () => {
  const hostsBody = JSON.stringify({
    hosts: [{ id: HOST_RELAY_ID, key: HOST_PUBKEY, name: 'HomeMac', platform: 'darwin' }],
  });

  const plain = createComputersHarness({
    summary: {
      configured: true,
      url: 'https://relay.home.test',
      label: 'relay.home.test',
      pin: '',
      pinned: false,
      keyTail: 'BBBB',
    },
    accessKey: VALID_KEY,
    onHttp: async () => ({ status: 200, body: hostsBody }),
  });
  await plain.mod.refreshOwnRelayComputers([]);
  assert.equal(plain.getAccountTouched(), 0);
  assert.equal(plain.pinnedCalls.length, 0);
  assert.equal(plain.httpCalls.length, 1);
  assert.equal(plain.httpCalls[0].url, 'https://relay.home.test/v1/hosts');
  assert.equal(plain.httpCalls[0].opts.header.Authorization, `Bearer ${VALID_KEY}`);
  assert.equal(plain.httpCalls[0].opts.maxRedirects, 0);
  const plainState = plain.appStorageMap.get(plain.mod.OWN_RELAY_COMPUTERS_KEY);
  assert.equal(plainState.status, 'ready');
  assert.equal(plainState.computers.length, 1);
  assert.equal(plainState.computers[0].state.kind, 'connect');
  assert.equal(plainState.computers[0].state.host.own, true);

  await plain.mod.refreshOwnRelayComputers([{ id: HOST_PUBKEY, publicKey: HOST_PUBKEY, name: 'HomeMac', platform: 'darwin' }]);
  assert.equal(plain.appStorageMap.get(plain.mod.OWN_RELAY_COMPUTERS_KEY).computers.length, 0);

  let pinnedStatus = 200;
  const pinned = createComputersHarness({
    summary: {
      configured: true,
      url: 'https://198.51.100.20:7443',
      label: '198.51.100.20:7443',
      pin: VALID_PIN,
      pinned: true,
      keyTail: 'BBBB',
    },
    accessKey: VALID_KEY,
    onPinned: async () => ({ status: pinnedStatus, body: hostsBody, headers: {} }),
  });
  await pinned.mod.refreshOwnRelayComputers([]);
  assert.equal(pinned.httpCalls.length, 0);
  assert.equal(pinned.pinnedCalls.length, 1);
  assert.equal(pinned.pinnedCalls[0].origin, 'https://198.51.100.20:7443');
  assert.equal(pinned.pinnedCalls[0].path, '/v1/hosts');
  assert.equal(pinned.pinnedCalls[0].pin, VALID_PIN);
  assert.equal(pinned.pinnedCalls[0].headers.Authorization, `Bearer ${VALID_KEY}`);
  assert.equal(pinned.appStorageMap.get(pinned.mod.OWN_RELAY_COMPUTERS_KEY).status, 'ready');

  pinnedStatus = 401;
  await pinned.mod.refreshOwnRelayComputers([]);
  assert.equal(pinned.appStorageMap.get(pinned.mod.OWN_RELAY_COMPUTERS_KEY).status, 'keyRefused');
  assert.equal(pinned.getAccountTouched(), 0);

  // 404 -> unsupported
  pinnedStatus = 404;
  await pinned.mod.refreshOwnRelayComputers([]);
  assert.equal(pinned.appStorageMap.get(pinned.mod.OWN_RELAY_COMPUTERS_KEY).status, 'unsupported');

  pinned.setSummary({ configured: false, url: '', label: '', pin: '', pinned: false, keyTail: '' });
  await pinned.mod.refreshOwnRelayComputers([]);
  assert.equal(pinned.appStorageMap.get(pinned.mod.OWN_RELAY_COMPUTERS_KEY).status, 'idle');
});

test('Own relay discovery works while signed out and respects read-only discoverability', () => {
  const readEts = (rel) => readFileSync(new URL(`../main/ets/${rel}`, import.meta.url), 'utf8');

  const ability = readEts('entryability/EntryAbility.ets');
  assert.match(ability, /initializeOwnRelayDiscovery\(this\.context\)/);

  const section = readEts('components/AccountComputersSection.ets');
  assert.match(section, /OWN_RELAY_DISCOVERY_SUMMARY_KEY/);
  assert.match(section, /OWN_RELAY_COMPUTERS_KEY/);
  assert.match(section, /if\s*\(this\.ownSummary\.configured\)/);

  const appStore = readEts('state/AppStore.ets');
  assert.match(appStore, /dialOwnRelayHost\(target,\s*dialer,\s*\{\s*signal,\s*ownRelayAccess\s*\}\)/);
  assert.match(appStore, /if\s*\(isOwnRelayDiscoveredHost\(discovered\)\)/);

  const remotePage = readEts('pages/RemoteAccessPage.ets');
  assert.match(remotePage, /resolveHostDiscoverableStatus\(/);
  assert.match(remotePage, /raDiscoverableLabel/);
  assert.doesNotMatch(remotePage, /discoverable\s*:\s*(true|false|on)/);
});

test('OwnRelayDiscoveryStore multi-link isolation, legacy migration, and deduplicated multi-relay discovery', async () => {
  const keyA = `krk_${kit.encodeBase64Url(new Uint8Array(32).fill(21))}`;
  const keyB = `krk_${kit.encodeBase64Url(new Uint8Array(32).fill(22))}`;

  // 1) Legacy single-link storage migrates seamlessly on initialize() and supports adding a second link
  const h = createStoreHarness();
  h.prefsData.set('url', 'https://relay-a.example.test');
  h.prefsData.set('pin', '');
  h.prefsData.set('keyTail', kit.ownRelayKeyTail(keyA));
  h.assetRecords.set('kettu.own-relay-discovery.key', kit.utf8Encode(keyA));

  const store = new h.mod.OwnRelayDiscoveryStore();
  store.initialize({});
  assert.equal(store.listEntries().length, 1);
  assert.equal(store.listEntries()[0].id, 'default');
  assert.equal(await store.loadAccessKeyFor('default'), keyA);

  const addedB = await store.addLink(`https://198.51.100.30:7443#key=${keyB}&pin=${VALID_PIN}`, 'Office');
  assert.equal(addedB.ok, true);
  assert.equal(store.listEntries().length, 2);
  const entryB = store.listEntries()[1];
  assert.equal(entryB.name, 'Office');
  assert.equal(entryB.pinned, true);
  assert.equal(await store.loadAccessKeyFor('default'), keyA);
  assert.equal(await store.loadAccessKeyFor(entryB.id), keyB);

  // Zero plaintext secret leakage into Preferences or AppStorage
  const prefsDump = JSON.stringify(Array.from(h.prefsData.entries()));
  const appStorageDump = JSON.stringify(Array.from(h.appStorageMap.entries()));
  assert.equal(prefsDump.includes(keyA), false);
  assert.equal(prefsDump.includes(keyB), false);
  assert.equal(appStorageDump.includes(keyA), false);
  assert.equal(appStorageDump.includes(keyB), false);

  // Removing entry B deletes only B's AssetStore record and keeps A intact
  await store.removeLink(entryB.id);
  assert.equal(store.listEntries().length, 1);
  assert.equal(await store.loadAccessKeyFor(entryB.id), null);
  assert.equal(await store.loadAccessKeyFor('default'), keyA);

  // 2) refreshOwnRelayComputers queries multiple relays with isolated keys and deduplicates by relayId
  const sharedHostId = 'eh7ddx5bksrgcytl7bkai36se4';
  const uniqueHostId = 'fh7ddx5bksrgcytl7bkai36se5';
  const pubKeyShared = kit.encodeBase64Url(new Uint8Array(32).fill(41));
  const pubKeyUnique = kit.encodeBase64Url(new Uint8Array(32).fill(42));
  const multi = createComputersHarness({
    summary: { configured: true, url: 'https://relay-a.example.test', label: 'Home', pin: '', pinned: false, keyTail: 'aaaa', count: 2 },
    entries: [
      { id: 'default', url: 'https://relay-a.example.test', label: 'relay-a.example.test', name: 'Home', pin: '', pinned: false, keyTail: 'aaaa', addedAt: 1 },
      { id: 'office', url: 'https://198.51.100.30:7443', label: '198.51.100.30:7443', name: 'Office', pin: VALID_PIN, pinned: true, keyTail: 'bbbb', addedAt: 2 },
    ],
    keysById: { default: keyA, office: keyB },
    onHttp: async (url, opts) => {
      assert.equal(url, 'https://relay-a.example.test/v1/hosts');
      assert.equal(opts.header.Authorization, `Bearer ${keyA}`);
      return {
        status: 200,
        body: JSON.stringify({
          hosts: [{ id: sharedHostId, key: pubKeyShared, name: 'Mac Studio', platform: 'darwin' }],
        }),
      };
    },
    onPinned: async (origin, _path, pin, headers) => {
      assert.equal(origin, 'https://198.51.100.30:7443');
      assert.equal(pin, VALID_PIN);
      assert.equal(headers.Authorization, `Bearer ${keyB}`);
      return {
        status: 200,
        body: JSON.stringify({
          hosts: [
            { id: sharedHostId, key: pubKeyShared, name: 'Mac Studio', platform: 'darwin' },
            { id: uniqueHostId, key: pubKeyUnique, name: 'Linux Dev', platform: 'linux' },
          ],
        }),
        headers: {},
      };
    },
  });
  await multi.mod.refreshOwnRelayComputers([]);
  assert.equal(multi.getAccountTouched(), 0);
  const state = multi.appStorageMap.get(multi.mod.OWN_RELAY_COMPUTERS_KEY);
  assert.equal(state.status, 'ready');
  assert.equal(state.computers.length, 2);
  const merged = state.computers.find((c) => c.name === 'Mac Studio');
  assert.ok(merged);
  assert.deepEqual(merged.state.host.relays, ['https://relay-a.example.test', 'https://198.51.100.30:7443']);
  assert.equal(state.entries.length, 2);
  assert.equal(state.entries[0].count, 1);
  assert.equal(state.entries[1].count, 2);
});

test('Self-hosted relay discovery and connection settings link to the localized relay guide until saved', async () => {
  const ownRelayText = await import('../main/ets/yuyu/YuyuOwnRelayText.ts');
  assert.equal(ownRelayText.ownRelayGuideLabelText('en'), 'How to set up your own relay');
  assert.equal(ownRelayText.ownRelayGuideLabelText('zh-CN'), '如何自建中继');
  assert.equal(ownRelayText.ownRelayGuideLabelText('zh'), '如何自建中继');
  assert.equal(ownRelayText.ownRelayGuideUrl('en'), 'https://code.anzhiyu.com/en/docs/relay/');
  assert.equal(ownRelayText.ownRelayGuideUrl('zh-CN'), 'https://code.anzhiyu.com/docs/relay/');
  assert.equal(ownRelayText.ownRelayGuideUrl('zh'), 'https://code.anzhiyu.com/docs/relay/');

  const readEts = (rel) => readFileSync(new URL(`../main/ets/${rel}`, import.meta.url), 'utf8');
  const card = readEts('components/OwnRelayDiscoveryCard.ets');
  assert.match(card, /import\s*\{[^}]*ownRelayGuideLabelText[^}]*ownRelayGuideUrl[^}]*\}\s*from\s*'\.\.\/yuyu\/YuyuOwnRelayText'/);
  assert.match(card, /!this\.summary\.configured\s*&&\s*this\.displayEntries\(\)\.length\s*===\s*0/);
  assert.match(card, /openGuardedExternalLink\(ctx,\s*ownRelayGuideUrl\(this\.strings\.language\)/);

  const conn = readEts('pages/ConnectionSettings.ets');
  assert.match(conn, /OwnRelayDiscoveryCard\(\{[\s\S]*?compact:\s*false/);

  const pairing = readEts('pages/PairingSheet.ets');
  assert.match(pairing, /OwnRelayDiscoveryCard\(\{/);

  const welcome = readEts('pages/WelcomeView.ets');
  assert.match(welcome, /OwnRelayDiscoveryCard\(\{/);
});
