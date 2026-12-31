import test from 'node:test';
import * as remoteText from '../main/ets/yuyu/YuyuRemoteText.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';

const source = readFileSync(new URL('../main/ets/state/RelayRegionStore.ets', import.meta.url), 'utf8')
  .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
const factory = new Function(...Object.keys(kit), 'http', 'fileIo', 'preferences', 'accountSession', 'accountScopeKey',
  'AppStorage', 'Date', 'setTimeout', 'clearTimeout', 'pinnedPing', 'pinnedHttpGet', 'systemDateTime',
  stripTypeScriptTypes(source) + '\nreturn { store: relayRegions, relayRowsForDisplay };');
const main = kit.RELAY_URL;
const region = (id, overrides = {}) => ({
  id, origin: `https://${id}.yuyu-code-relay.anzhiyu.com`, name: id, names: {}, pin: null, state: 'active', penaltyMs: 0, ...overrides,
});
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const turn = () => new Promise(resolve => setImmediate(resolve));

function setup(session) {
  const f = {
    now: 1_000_000, wall: 1_700_000_000_000, requests: [], pings: [], pinnedGets: [], httpRequests: [], snapshots: [], files: new Map(), prefs: new Map(), lists: new Map(),
    account: { state: { status: 'signedOut' }, scoped: true, sessionGeneration: 1,
      get hasRelayToken() { return this.state.status === 'signedIn' && this.scoped; },
      discardRelayToken() { this.scoped = false; },
      async relayToken(refused = '') {
        f.relayTokenCalls.push(refused);
        return this.state.status === 'signedIn' && this.scoped
          ? { token: 'fixture-relay-token', expiresAt: Number.MAX_SAFE_INTEGER } : null;
      },
      async mainRelayCredential(refused, useRelayToken) {
        f.credentials.push([refused, useRelayToken]);
        return 'fixture-main-credential';
      } },
    credentials: [], relayTokenCalls: [],
    timers: [], waitTimers: [], etag: '"current"', failWrite: false, identities: [], identifyHost: kit.relayHostId,
  };
  if (session) f.account = session;
  f.signed = (serial, regions) => {
    const signed = { key: 'test', payload: `list-${f.lists.size}`, signature: 'AA' };
    f.lists.set(signed.payload, { serial, regions });
    return signed;
  };
  f.answer = f.signed(1, [region('hk'), region('sh'), region('primary', { origin: main })]);
  f.respond = async (url, options) => {
    if (url === main + '/v1') {
      return { responseCode: 200, result: JSON.stringify({ relay: 'kettu', protocol: 1, features: ['regions', 'relay-tokens'] }) };
    }
    if (url.endsWith('/v1/regions')) {
      return options.header['If-None-Match'] === f.etag
        ? { responseCode: 304 }
        : { responseCode: 200, result: JSON.stringify(f.answer), header: { ETag: f.etag } };
    }
    f.pings.push(url);
    f.now += 3;
    return { responseCode: 200 };
  };
  const http = { RequestMethod: { GET: 'GET' }, HttpDataType: { STRING: 'STRING' }, createHttp: () => {
    const tracker = { calls: 0, destroyed: false };
    f.httpRequests.push(tracker);
    return {
      request: async (url, options) => {
        tracker.calls += 1;
        f.requests.push({ url, options });
        return f.respond(url, options);
      }, destroy() { tracker.destroyed = true; },
    };
  } };
  const fileIo = {
    OpenMode: { CREATE: 1, TRUNC: 2, READ_WRITE: 4 },
    accessSync: path => f.files.has(path), readTextSync: path => f.files.get(path),
    openSync: path => ({ fd: path }), closeSync() {}, fsyncSync() {},
    writeSync: (path, text) => { f.files.set(path, text); return f.failWrite ? 1 : text.length; },
    renameSync: (from, to) => { f.files.set(to, f.files.get(from)); f.files.delete(from); },
  };
  const prefs = { getPreferencesSync: () => ({
    getSync: (key, fallback) => f.prefs.get(key) ?? fallback,
    putSync: (key, value) => f.prefs.set(key, value), flush: async () => {},
  }) };
  const verify = async signed => f.lists.get(signed.payload) ?? null;
  f.verify = verify;
  const overrides = {
    verifySignedRegionList: (signed, mainArg, keysArg, kindArg) => f.verify(signed, mainArg, keysArg, kindArg),
    verifyRdSponsors: signed => f.verifySponsors(signed),
    relayHostId: key => {
      const pending = f.identifyHost(key);
      f.identities.push(pending);
      return pending;
    },
  };
  const values = Object.keys(kit).map(key => overrides[key] ?? kit[key]);
  const result = factory(...values, http, fileIo, prefs, f.account, () => f.scope ?? '',
    { setOrCreate: (_key, snapshot) => f.snapshots.push(snapshot) }, { now: () => f.wall },
    (callback, ms) => {
      const timers = ms === 200 ? f.waitTimers : f.timers;
      const timer = () => {
        const index = timers.indexOf(timer);
        if (index >= 0) timers.splice(index, 1);
        callback();
      };
      timer.at = f.wall + ms;
      timers.push(timer);
      return timer;
    },
    timer => {
      for (const timers of [f.timers, f.waitTimers]) {
        const index = timers.indexOf(timer);
        if (index >= 0) timers.splice(index, 1);
      }
    },
    async (origin, pin, timeoutMs, signal) => {
      f.pings.push(origin);
      return f.pinPing ? f.pinPing(origin, pin, timeoutMs, signal) : 7;
    },
    async (origin, path, pin, headers, timeout, signal) => {
      f.pinnedGets.push({ origin, path, pin, headers });
      return f.pinGet ? f.pinGet(origin, path, pin, headers, timeout, signal) : null;
    },
    { TimeType: { STARTUP: 0 }, getUptime: type => { assert.equal(type, 0); return f.getUptime ? f.getUptime() : f.now; } });
  f.store = result.store;
  f.rows = result.relayRowsForDisplay;
  f.snapshot = () => f.snapshots.at(-1);
  f.initialize = async () => { f.store.initialize('/cache', {}); await f.store.loading; await turn(); };
  f.start = async () => { await f.initialize(); f.account.state.status = 'signedIn'; await f.store.tick(); };
  f.listRequests = () => f.requests.filter(r => r.url.endsWith('/v1/regions'));
  f.message = (signed, regions) => ({ type: 'relay.regions', list: signed, regions });
  f.identify = async hosts => {
    for (const host of hosts) f.store.hostRelayStatus(host.id);
    await Promise.all(f.identities);
    await turn();
  };
  return f;
}

async function relayHost(seed, overrides = {}) {
  const key = new Uint8Array(32).fill(seed);
  return {
    host: { id: kit.encodeBase64Url(key), name: 'Desktop', connection: 'offline', signal: 'offline' },
    relay: { id: await kit.relayHostId(key), urls: [main], ...overrides },
  };
}

test('cache verification completes before a conditional request and serial zero is accepted', async () => {
  const f = setup();
  f.answer = f.signed(0, [region('cached')]);
  f.files.set('/cache/relay-regions.json', kit.serializeRegionCache({ version: 1, signed: f.answer, serial: 0, etag: f.etag }));
  const gate = deferred();
  const verify = f.verify;
  f.verify = async signed => { await gate.promise; return verify(signed); };
  f.account.state.status = 'signedIn';
  f.store.initialize('/cache', {});
  const refresh = f.store.refreshList();
  await turn();
  assert.equal(f.requests.length, 0);
  gate.resolve();
  await refresh;
  assert.equal(f.listRequests()[0].options.header['If-None-Match'], f.etag);
  assert.equal(f.snapshot().loaded, true);
  assert.equal(f.store.signedList().payload, f.answer.payload);
});

test('invalid signed cache retains the serial floor and refetches an equal serial without ETag', async () => {
  const f = setup();
  f.files.set('/cache/relay-regions.json', kit.serializeRegionCache({
    version: 1, signed: { key: 'test', payload: 'invalid', signature: 'AA' }, serial: 1, etag: f.etag,
  }));
  await f.start();
  assert.equal(f.listRequests()[0].options.header['If-None-Match'], undefined);
  assert.equal(f.snapshot().loaded, true);
  assert.equal(f.store.signedList().payload, f.answer.payload);
});

test('lower or invalid HTTP lists do not replace the cache or count as a successful refresh', async () => {
  const f = setup();
  await f.start();
  const held = f.store.signedList();
  const success = f.store.lastListSuccess;
  f.answer = f.signed(0, [region('old')]);
  f.etag = '"older"';
  f.now += 100;
  await f.store.refreshList();
  assert.equal(f.store.signedList(), held);
  assert.equal(f.store.lastListSuccess, success);
  f.answer = { key: 'test', payload: 'invalid', signature: 'AA' };
  await f.store.refreshList();
  assert.equal(f.store.lastListSuccess, success);
});

test('equal serial HTTP list can change geography and updates its ETag', async () => {
  const f = setup();
  await f.start();
  f.answer = f.signed(1, [region('new-place')]);
  f.etag = '"new-place"';
  await f.store.refreshList();
  assert.deepEqual(f.rows(f.snapshot().rows, []).map(r => r.id), ['new-place']);
  await f.store.refreshList();
  assert.equal(f.listRequests().at(-1).options.header['If-None-Match'], f.etag);
});

test('a partial cache write preserves the previous complete file', async () => {
  const f = setup();
  await f.start();
  const previous = f.files.get('/cache/relay-regions.json');
  f.failWrite = true;
  f.answer = f.signed(2, [region('new')]);
  f.etag = '"2"';
  await f.store.refreshList();
  assert.equal(f.files.get('/cache/relay-regions.json'), previous);
});

test('host geography stays separate and pinned active legs remain resolvable', async () => {
  const f = setup();
  await f.start();
  const held = f.store.signedList();
  const pinned = region('elsewhere', { origin: 'https://203.0.113.8:7443', pin: 'fixture-pin' });
  const forwarded = f.signed(1, [pinned, region('probe', { state: 'probe' })]);
  await f.store.adoptHostRegions('host', f.message(forwarded, [{ id: 'elsewhere', rtt: 4 }, { id: 'probe', rtt: 1 }]));
  assert.equal(f.store.signedList(), held);
  assert.deepEqual(f.store.hostLegs('host').map(l => l.region.id), ['elsewhere']);
  assert.equal(f.store.officialPinOf(pinned.origin), pinned.pin);
  assert.equal(f.store.resolveEndpoints({ id: 'host', urls: [main] })[0], pinned.origin);
  assert.equal(f.rows(f.snapshot().rows, []).some(r => r.id === 'elsewhere'), false);
  assert.equal(f.rows(f.snapshot().rows, [pinned.origin])[0].id, 'elsewhere');
});

test('older or invalid host lists resolve against the local list and preserve unresolved legs', async () => {
  const f = setup();
  await f.start();
  const old = f.signed(0, [region('hk', { origin: 'https://old.yuyu-code-relay.anzhiyu.com' })]);
  await f.store.adoptHostRegions('host', f.message(old, [{ id: 'hk', rtt: 9 }]));
  assert.equal(f.store.hostLegs('host')[0].region.origin, region('hk').origin);
  const invalid = { key: 'test', payload: 'bad', signature: 'AA' };
  await f.store.adoptHostRegions('host', f.message(invalid, [{ id: 'absent', rtt: null }]));
  assert.equal(f.store.hostLegs('host').length, 1);
  await f.store.adoptHostRegions('host', f.message(f.answer, []));
  assert.deepEqual(f.store.hostLegs('host'), []);
});

test('late verification of an earlier host message cannot replace its newest legs', async () => {
  const f = setup();
  await f.start();
  const first = f.signed(1, [region('earlier')]);
  const second = f.signed(1, [region('latest')]);
  const gate = deferred();
  const verify = f.verify;
  f.verify = async signed => {
    if (signed.payload === first.payload) await gate.promise;
    return verify(signed);
  };
  const earlier = f.store.adoptHostRegions('host', f.message(first, [{ id: 'earlier', rtt: 1 }]));
  await turn();
  await f.store.adoptHostRegions('host', f.message(second, [{ id: 'latest', rtt: 2 }]));
  gate.resolve();
  await earlier;
  assert.deepEqual(f.store.hostLegs('host').map(leg => leg.region.id), ['latest']);
});

test('a forwarded newer serial raises the persisted floor without replacing the local list', async () => {
  const f = setup();
  await f.start();
  const held = f.store.signedList();
  const newer = f.signed(4, [region('host-place')]);
  await f.store.adoptHostRegions('host', f.message(newer, [{ id: 'host-place', rtt: 2 }]));
  const cache = kit.parseRegionCache(f.files.get('/cache/relay-regions.json'));
  assert.equal(cache.serial, 4);
  assert.equal(cache.signed.payload, held.payload);
  f.etag = '"stale"';
  await f.store.refreshList();
  assert.equal(f.store.signedList(), held);
  assert.equal(f.store.lastListSuccess, null);
});

test('STUN uses verified current lists only while active and never falls back below the serial floor', async () => {
  const f = setup();
  f.lists.get(f.answer.payload).stun = ['local.invalid:17001'];
  await f.start();
  assert.deepEqual(f.store.stunServers(), ['local.invalid:17001']);
  const forwarded = f.signed(2, [region('remote')]);
  f.lists.get(forwarded.payload).stun = ['forwarded.invalid:17002'];
  await f.store.adoptHostRegions('host', f.message(forwarded, [{ id: 'remote', rtt: 2 }]));
  assert.deepEqual(f.store.stunServers(), ['forwarded.invalid:17002']);
  f.account.state.status = 'signedOut';
  assert.deepEqual(f.store.stunServers(), []);
  f.account.state.status = 'signedIn';
  f.store.relayOn = false;
  assert.deepEqual(f.store.stunServers(), []);
  f.store.relayOn = true;
  f.store.setForeground(false);
  assert.deepEqual(f.store.stunServers(), []);
  f.store.setForeground(true);
  assert.deepEqual(f.store.stunServers(), ['forwarded.invalid:17002']);
  await f.store.adoptHostRegions('host', f.message(f.signed(3, [region('remote')]), [{ id: 'remote', rtt: 1 }]));
  assert.deepEqual(f.store.stunServers(), []);
});

test('a selected sponsor id persists as the relay preference across app restarts', async () => {
  const first = setup();
  await first.initialize();
  first.store.setPreference({ kind: 'official', id: 'sponsor-sg' });
  assert.equal(first.prefs.get('preferredRelay'), 'official:sponsor-sg');

  const reopened = setup();
  reopened.prefs.set('preferredRelay', first.prefs.get('preferredRelay'));
  await reopened.initialize();
  assert.equal(reopened.snapshot().preference, 'official:sponsor-sg');
});

test('manual pin choice leads relay.prefer while official:main never wastes a regional slot', async () => {
  const f = setup();
  f.answer = f.signed(1, [
    region('primary', { origin: main }),
    region('pinned', { origin: 'https://203.0.113.5:34945', pin: 'fixture-pin' }),
    region('hk'),
    region('sh'),
    region('probe', { state: 'probe' }),
  ]);
  await f.start();
  f.store.setPreference({ kind: 'official', id: 'pinned' });
  assert.equal(f.store.preferredRegions()[0], 'pinned');
  // Selecting official:main must NOT insert 'main' or 'primary' into relay.prefer; keep both slots regional.
  f.store.setPreference({ kind: 'official', id: 'main' });
  const preferMain = f.store.preferredRegions();
  assert.equal(preferMain.length, 2);
  assert.equal(preferMain.includes('main'), false);
  assert.equal(preferMain.includes('primary'), false);
  assert.equal(preferMain.includes('probe'), false);
  assert.equal(f.store.regionOrigins()[0], main);
  assert.equal(f.store.regionOrigins().includes(region('probe').origin), false);
});

test('manual requests share work and remain pending until the queued host region finishes', async () => {
  const f = setup();
  await f.start();
  const gate = deferred();
  const respond = f.respond;
  f.respond = async (url, options) => {
    if (url.endsWith('/v1/ping')) await gate.promise;
    return respond(url, options);
  };
  let finished = false;
  const first = f.store.measureAll();
  const second = f.store.measureAll().then(() => { finished = true; });
  await turn();
  assert.equal(f.snapshot().measuring, true);
  assert.equal(finished, false);
  const host = f.store.adoptHostRegions('host', f.message(f.signed(1, [region('extra')]), [{ id: 'extra', rtt: 1 }]));
  gate.resolve();
  await Promise.all([first, second, host]);
  assert.equal(f.snapshot().measuring, false);
  assert.equal(f.pings.filter(url => url === region('extra').origin + '/v1/ping').length, 2);
});

test('manual refresh of a new list measures each node once', async () => {
  const f = setup();
  await f.initialize();
  f.account.state.status = 'signedIn';
  await f.store.measureAll();
  assert.equal(f.pings.length, 6);
  f.answer = f.signed(2, [region('new')]);
  f.etag = '"2"';
  f.pings.length = 0;
  await f.store.measureAll();
  assert.equal(f.pings.length, 2);
});

test('measurement concurrency stays at four across overlapping batches', async () => {
  const f = setup();
  f.answer = f.signed(1, Array.from({ length: 8 }, (_, i) => region(`node-${i}`, { pin: 'fixture-pin' })));
  let running = 0;
  let peak = 0;
  f.pinPing = async () => {
    running++;
    peak = Math.max(peak, running);
    await turn();
    running--;
    return 5;
  };
  await f.start();
  await Promise.all([f.store.measureAll(), f.store.registerOwnRelays([{ id: 'own', urls: [], own: { url: 'https://own.example', pin: 'fixture-own-pin' } }])]);
  assert.equal(peak, 4);
});

test('failed timing retries after five minutes while successful timing lasts four hours', async () => {
  const f = setup();
  f.answer = f.signed(1, [region('good', { pin: 'fixture-pin' }), region('bad', { pin: 'fixture-pin' })]);
  f.pinPing = async origin => origin.includes('good') ? 2 : null;
  await f.start();
  const before = f.pings.length;
  f.now += kit.REGION_TIMING.retryMeasure - 1;
  await f.store.tick();
  assert.equal(f.pings.length, before);
  f.now++;
  f.pinPing = async () => 8;
  await f.store.tick();
  assert.equal(f.pings.length, before + 1);
  assert.equal(f.snapshot().rows.find(r => r.id === 'good').rtt, 2);
  assert.equal(f.snapshot().rows.find(r => r.id === 'bad').rtt, 8);
});

test('background, signed-out and official-off states gate reads and official timing', async () => {
  const f = setup();
  await f.start();
  f.store.setForeground(false);
  const before = f.requests.length;
  await f.store.measureAll();
  await f.store.refreshList();
  assert.equal(f.requests.length, before);
  f.store.setRelayOn(false);
  f.store.setForeground(true);
  await f.store.measureAll();
  assert.equal(f.requests.length, before);
  f.account.state.status = 'signedOut';
  f.store.setRelayOn(true);
  await f.store.measureAll();
  assert.equal(f.requests.length, before);
});

test('own endpoints are measured and selected with official relay off and without an account', async () => {
  const f = setup();
  await f.initialize();
  f.store.setRelayOn(false);
  const own = { url: 'https://own.example:7443', pin: 'fixture-own-pin' };
  const relay = { id: 'host', urls: [main], own };
  await f.store.registerOwnRelays([relay]);
  f.store.setPreference({ kind: 'own', origin: own.url });
  assert.deepEqual(f.store.resolveEndpoints(relay), [own.url]);
  assert.equal(f.snapshot().ownRows[0].rtt, 7);
  assert.equal(f.snapshot().preference, `own:${own.url}`);
  assert.equal(f.prefs.get('preferredRelay'), `own:${own.url}`);
  assert.equal(f.listRequests().length, 0);
  assert.equal(f.store.officialPinOf(own.url), null);
  await f.store.registerOwnRelays([]);
  assert.deepEqual(f.snapshot().ownRows, []);
});

test('display rows exclude probe nodes, preserve used old nodes and fall back to main only when empty', () => {
  const f = setup();
  const row = (id, state = 'active', rtt = null) => ({
    ...region(id), state, pinned: false, measured: rtt !== null, rtt,
  });
  const rows = [row('slow', 'active', 80), row('probe', 'probe', 1), row('fast', 'active', 2),
    { ...row('main', 'fallback'), origin: main }, row('old', 'known', 5)];
  assert.deepEqual(f.rows(rows, []).map(r => r.id), ['fast', 'slow']);
  assert.deepEqual(f.rows(rows, [region('old').origin]).map(r => r.id), ['old', 'fast', 'slow']);
  assert.deepEqual(f.rows(rows.filter(r => r.state !== 'active'), []).map(r => r.id), ['main']);
  assert.equal(f.rows(rows, ['https://used.yuyu-code-relay.anzhiyu.com'])[0].id, 'used');
});

test('initialization is idempotent and drain rereads respect the thirty-second gap', async () => {
  const f = setup();
  await f.start();
  f.store.initialize('/cache', {});
  assert.equal(f.timers.length, 1);
  const before = f.listRequests().length;
  f.store.noteDrain(region('hk').origin);
  await turn();
  assert.equal(f.listRequests().length, before);
  f.now += kit.REGION_TIMING.retryGap;
  f.store.noteDrain(region('hk').origin);
  await f.store.refreshList();
  assert.equal(f.listRequests().length, before + 1);
});

test('own endpoints rank by full path, respect draining and preserve manual choices', async () => {
  const f = setup();
  await f.start();
  const own = { url: 'https://own.example', pin: kit.encodeBase64Url(new Uint8Array(32)) };
  const relay = { id: 'host', urls: [main], own };
  await f.store.registerOwnRelays([relay]);
  await f.store.adoptHostRegions('host', f.message(f.answer, [{ id: 'primary', rtt: 30 }]));
  await f.store.adoptHostOwn('host', { type: 'relay.own', own: { ...own, rtt: 1 } });
  assert.equal(f.store.resolveEndpoints(relay)[0], own.url);
  // What each takes from this device to the host.
  const roundTrips = () => f.store.resolveTargets(relay).map(target => [target.origin, target.rttMs]);
  assert.deepEqual(roundTrips(), [[own.url, 8], [main, 33]]);
  await f.store.adoptHostOwn('host', { type: 'relay.own', own: { ...own, rtt: 100 } });
  assert.equal(f.store.resolveEndpoints(relay)[0], main);
  assert.deepEqual(roundTrips(), [[main, 33], [own.url, 107]]);
  f.store.setPreference({ kind: 'own', origin: own.url });
  assert.equal(f.store.resolveEndpoints(relay)[0], own.url);
  assert.equal(f.store.resolveEndpoints({ id: 'other', urls: [main] }).includes(own.url), false);
  f.store.setPreference({ kind: 'official', id: 'main' });
  assert.equal(f.store.resolveEndpoints(relay)[0], main);
  f.store.setPreference({ kind: 'auto' });
  f.store.noteDrain(main);
  assert.equal(f.store.resolveEndpoints(relay)[0], own.url);
  assert.deepEqual(roundTrips(), [[own.url, 107], [main, undefined]]);
});

test('withdrawing or unpairing a pushed own endpoint removes its row and timing', async () => {
  const f = setup();
  await f.initialize();
  const own = { url: 'https://pushed.example', rtt: 10 };
  await f.store.adoptHostOwn('host', { type: 'relay.own', own });
  assert.equal(f.snapshot().ownRows.length, 1);
  await f.store.adoptHostOwn('host', { type: 'relay.own', own: null });
  assert.deepEqual(f.snapshot().ownRows, []);
  assert.equal(f.store.ownTimes.size, 0);
  await f.store.adoptHostOwn('host', { type: 'relay.own', own });
  await f.store.registerOwnRelays([]);
  assert.deepEqual(f.snapshot().ownRows, []);
  assert.equal(f.store.ownTimes.size, 0);
});

test('own-only legacy relays do not gain an official fallback', async () => {
  const f = setup();
  await f.start();
  const relay = { id: 'host', urls: ['https://legacy.example'], pin: 'fixture-pin' };
  await f.store.registerOwnRelays([relay]);
  assert.deepEqual(f.store.resolveEndpoints(relay), relay.urls);
  assert.equal(kit.ownRelayEndpoint({ id: 'mixed', urls: ['https://legacy.example', main] }, main), null);
});

test('new lists retime fresh nodes and backgrounding cancels active and queued probes without marking failures', async () => {
  const f = setup();
  const nodes = Array.from({ length: 6 }, (_, i) => region(`node-${i}`, { pin: 'fixture-pin' }));
  f.answer = f.signed(1, nodes);
  await f.start();
  const before = f.pings.length;
  f.answer = f.signed(2, nodes);
  f.etag = '"2"';
  await f.store.refreshList();
  assert.equal(f.pings.length, before + nodes.length);
  const gate = deferred();
  const pingsBeforeManual = f.pings.length;
  f.pinPing = async () => { await gate.promise; return 9; };
  const pending = f.store.measureAll();
  await turn();
  f.store.setForeground(false);
  await pending;
  gate.resolve();
  await turn();
  assert.equal(f.snapshot().measuring, false);
  assert.equal(f.pings.length, pingsBeforeManual + 4);
  const rows = f.snapshot().rows.filter(row => row.state === 'active');
  assert.equal(rows.filter(row => row.rtt === 7).length, 6);
  // Returning to foreground immediately allows re-measuring all 6 nodes without skipping.
  f.pinPing = async () => 12;
  f.store.setForeground(true);
  await f.store.measureAll();
  const after = f.snapshot().rows.filter(row => row.state === 'active');
  assert.equal(after.filter(row => row.rtt === 12).length, 6);
});

test('a removed own endpoint discards in-flight timing', async () => {
  const f = setup();
  await f.initialize();
  const gate = deferred();
  f.pinPing = async () => { await gate.promise; return 9; };
  const own = { url: 'https://rotate.example', pin: 'fixture-old-pin' };
  const pending = f.store.registerOwnRelays([{ id: 'host', urls: [], own }]);
  await turn();
  const removed = f.store.registerOwnRelays([]);
  gate.resolve();
  await Promise.all([pending, removed]);
  assert.equal(f.store.ownTimes.size, 0);
  assert.deepEqual(f.snapshot().ownRows, []);
});

test('rotating a pin during measurement schedules the replacement and discards the old result', async () => {
  const f = setup();
  await f.initialize();
  const gate = deferred();
  f.pinPing = async (_origin, pin) => {
    if (pin === 'fixture-old-pin') { await gate.promise; return 99; }
    return 4;
  };
  const own = { url: 'https://rotate.example', pin: 'fixture-old-pin' };
  const first = f.store.registerOwnRelays([{ id: 'host', urls: [], own }]);
  await turn();
  const second = f.store.registerOwnRelays([{ id: 'host', urls: [], own: { ...own, pin: 'fixture-new-pin' } }]);
  gate.resolve();
  await Promise.all([first, second]);
  assert.equal(f.snapshot().ownRows[0].rtt, 4);
});

const page = readFileSync(new URL('../main/ets/pages/ConnectionSettings.ets', import.meta.url), 'utf8');
const methods = [
  'regionName',
  'sponsorDisplayName',
  'effectiveOfficialPreference',
  'officialRegionRows',
  'selectedSponsorRow',
  'sponsorPickerRows',
  'selectedOfficialSummary',
  'inUseOrigins',
  'reachLabel',
  'summaryOf',
  'rowPreference',
  'rowKey',
  'hostKey',
  'nodeState',
  'nodeStateLabel',
].map(name => {
  const method = page.match(new RegExp(`  (?:private |static )${name}\\([\\s\\S]*?\\n  }`));
  assert.ok(method, `ConnectionSettings.${name} exists`);
  return method[0];
});
const comboSource = readFileSync(new URL('../main/ets/theme/RelayComboStrings.ets', import.meta.url), 'utf8');
const relayComboStrings = new Function(
  stripTypeScriptTypes(comboSource.replace(/^export /gm, '')) + '\nreturn relayComboStrings;',
)();
const sponsorCopySource = readFileSync(new URL('../main/ets/yuyu/ConnectionStrings.ets', import.meta.url), 'utf8');
const connectionSponsorStrings = new Function(
  stripTypeScriptTypes(sponsorCopySource.replace(/^export /gm, '')) + '\nreturn connectionSponsorStrings;',
)();
const pageFactory = new Function(
  'RELAY_URL',
  'safeOfficialRegionName',
  'sanitizeOfficialRegionLabel',
  'resolveGlobalOfficialPreference',
  'officialRegionsForPicker',
  'officialPreferenceSummary',
  'regionGroupOf',
  'relayComboStrings',
  'relayRegions',
  'connectionSponsorStrings',
  'formatSponsorRouteLabel',
  'accountUnreachableText',
  stripTypeScriptTypes(`class PageLogic {\n${methods.join('\n')}\n}`) + '\nreturn PageLogic;',
);
const PageLogic = pageFactory(
  main,
  kit.safeOfficialRegionName,
  kit.sanitizeOfficialRegionLabel,
  kit.resolveGlobalOfficialPreference,
  kit.officialRegionsForPicker,
  kit.officialPreferenceSummary,
  kit.regionGroupOf,
  relayComboStrings,
  setup().store,
  connectionSponsorStrings,
  kit.formatSponsorRouteLabel,
  remoteText.accountUnreachableText,
);
const strings = {
  language: 'en',
  connStandby: 'Standing by',
  connInUse: 'In use',
  connStatusUnreachable: "Can't reach",
  connMainRelay: 'Main relay',
  connAutomatic: 'Automatic',
  connLan: 'LAN',
  connReconnecting: 'Reconnecting',
  connectionOffline: 'Offline',
  connPausedLanOnly: 'LAN only (official off)',
  hostsRouteOfficialBadge: 'Official relay',
  hostsRouteOfficialRegionBadge: 'Official · %s',
  hostsRouteOwnBadge: 'Own relay',
  youRelay: 'Relay',
  youNeedsAccount: 'Needs account',
  youOff: 'Off',
  connStatusConnected: 'Connected',
  connStatusStandby: 'Not in use',
};
function pageLogic(regionStore = setup().store) {
  const Logic = pageFactory(
    main,
    kit.safeOfficialRegionName,
    kit.sanitizeOfficialRegionLabel,
    kit.resolveGlobalOfficialPreference,
    kit.officialRegionsForPicker,
    kit.officialPreferenceSummary,
    kit.regionGroupOf,
    relayComboStrings,
    regionStore,
    connectionSponsorStrings,
    kit.formatSponsorRouteLabel,
    remoteText.accountUnreachableText,
  );
  const view = new Logic();
  view.strings = { ...strings };
  view.store = { hosts: [] };
  view.regions = { rows: [], sponsorRows: [], ownRows: [], preference: 'auto', relayOn: true, officialOnly: false };
  return view;
}

test('the relay picker and route badges use one official relay in both languages', () => {
  for (const [language, label, badge] of [['en', 'Official relay', 'Official · %s'], ['zh-CN', '官方中继', '官方 · %s']]) {
    const copy = relayComboStrings(language);
    assert.equal(copy.communityTitle, label);
    assert.equal(copy.pickerCommunitySection, label);
    assert.equal(copy.routeBadgeOfficial, label);
    assert.equal(copy.routeBadgeCommunity, label);
    assert.equal(copy.routeBadgeCommunityRegion, badge);
    assert.doesNotMatch(Object.values(copy).join('\n'), /\bpro\b|community|公益|社区/i);
  }
  assert.doesNotMatch(relayComboStrings('en').officialDescSignedOut, /Official Relay/);
  const tables = [
    readFileSync(new URL('../main/ets/theme/Strings.ets', import.meta.url), 'utf8'),
    readFileSync(new URL('../main/ets/theme/ProvidersThemesStrings.ets', import.meta.url), 'utf8'),
    readFileSync(new URL('../main/ets/theme/HostAdminStrings.ets', import.meta.url), 'utf8'),
  ].join('\n');
  assert.doesNotMatch(
    tables,
    /Official Yuyu Code relay|Yuyu Code Relay|官方鱼鱼 Code|鱼鱼 Code 官方中继/,
  );
  assert.match(tables, /raOfficialRelayTitle: 'Official relay'/);
  assert.match(tables, /connOfficialAccountNeeded: 'Official relay'/);
  assert.match(tables, /connPickerAutoNote: '自动选择延迟最低的节点'/);
  assert.match(tables, /connPickerAutoNote: 'Picks the fastest node automatically'/);
  assert.match(tables, /remoteOfficialRelay: 'Official relay'/);
  assert.match(tables, /remoteOfficialRelay: '官方中继'/);
  assert.match(tables, /hostRelayOfficial: 'Official relay'/);
  assert.match(tables, /hostRelayOfficial: '官方中继'/);
  assert.match(tables, /make sure the official relay or your own relay is enabled/);
  assert.match(tables, /在该电脑开启官方中继或自建中继/);
  assert.match(tables, /Even when using the official relay, traffic is opaque ciphertext/);
  assert.match(tables, /即使经过官方中继也只是密文转发/);
});

test('relay copy including release history omits paid and community relay offers', () => {
  const releaseData = readFileSync(new URL('../../../yuyu_kit/src/main/ets/yuyu/ReleaseNotesData.ts', import.meta.url), 'utf8');
  const history = releaseData.match(/export const HARMONY_RELEASE_NOTES[^=]*= (\[[\s\S]*?\n\]);/);
  assert.ok(history);
  const stale = /Community (?:Sponsored )?(?:Pool|relay|nodes)|Upgrade to Pro|Official Relay \(Pro\)|社区(?:赞助|公益)|公益节点|三层中继|升级\s*Pro|官方中继（Pro）/i;
  for (const line of history[1].split('\n')) assert.doesNotMatch(line, stale);
  for (const language of ['en', 'zh-CN']) {
    for (const value of Object.values(relayComboStrings(language))) assert.doesNotMatch(value, stale);
  }
});

test('a single free region keeps the picker available to change a saved main preference', () => {
  const view = pageLogic();
  view.regions.preference = 'official:main';
  view.regions.rdNodes = [];
  view.regions.rows = [region('sg', { group: 'community' })];
  assert.deepEqual(view.officialRegionRows().map(row => row.id), ['sg']);
  assert.equal(view.effectiveOfficialPreference(), 'official:main');
  const picker = page.slice(page.indexOf('this.DesktopNodes();'), page.indexOf('this.pickerOpen = true;'));
  assert.match(picker, /connOfficialRegionRow/);
  assert.doesNotMatch(picker, /officialRegionRows\(\)\.length|rdNodes\.length/);
  assert.match(page, /this\.AutomaticRow\(\)/);
  assert.match(page, /relayRegions\.setPreference\(\{ kind: 'auto' \}\)/);
});

test('the free picker excludes paid regions even when selected or in use', () => {
  const view = pageLogic();
  const paid = region('hk', { name: 'Hong Kong', group: 'official' });
  const free = region('sg', { name: 'Singapore', group: 'community' });
  view.store.hosts = [{ id: 'host', connection: 'relay', relayOrigin: paid.origin }];
  view.regions.rows = [paid, free];
  view.regions.preference = 'official:hk';
  assert.deepEqual(view.officialRegionRows().map(row => row.id), ['sg']);
  assert.equal(view.effectiveOfficialPreference(), 'auto');
  assert.equal(view.selectedOfficialSummary(), 'Automatic');
  assert.equal(view.reachLabel({ id: 'host', connection: 'relay', relayOrigin: free.origin }), 'Official · Singapore');
  view.regions.rows = [paid, region('main', { origin: main, state: 'fallback' })];
  assert.deepEqual(view.officialRegionRows().map(row => row.id), ['main']);
});

test('used sponsor origins never enter the official picker', () => {
  const view = pageLogic();
  const sponsor = { ...region('sponsor-ip', { origin: 'https://192.0.2.45:7443', name: 'City Sponsor' }),
    rtt: 11, measured: true };
  view.regions.rows = [region('main', { origin: main, group: 'main', state: 'active' })];
  view.regions.sponsorRows = [sponsor];
  view.store.hosts = [{ id: 'host', connection: 'relay', relayOrigin: sponsor.origin, relayIsOwn: false }];
  assert.equal(view.officialRegionRows().some(row => row.origin === sponsor.origin), false);
});

test('unavailable global preferences show Automatic until their node returns', () => {
  const view = pageLogic();
  view.regions.rows = [region('main', { origin: main, group: 'main', state: 'active' })];
  view.regions.preference = 'official:missing-sponsor';
  assert.equal(view.effectiveOfficialPreference(), 'auto');
  assert.equal(view.selectedOfficialSummary(), 'Automatic');
  view.regions.sponsorRows = [region('missing-sponsor', { name: 'Returned Sponsor' })];
  assert.equal(view.effectiveOfficialPreference(), 'official:missing-sponsor');
  assert.equal(view.selectedOfficialSummary(), 'Returned Sponsor');
  view.regions.officialOnly = true;
  assert.equal(view.effectiveOfficialPreference(), 'auto');
  view.regions.officialOnly = false;
  assert.equal(view.effectiveOfficialPreference(), 'official:missing-sponsor');
});

test('sponsor picker rows sort in-use first and then by latency with unknown timings last', () => {
  const view = pageLogic();
  const slowUsed = { ...region('s-slow', { origin: 'https://192.0.2.50:7443' }), rtt: 50, measured: true };
  const fast = { ...region('s-fast', { origin: 'https://192.0.2.51:7443' }), rtt: 10, measured: true };
  const unknown = { ...region('s-unknown', { origin: 'https://192.0.2.52:7443' }), rtt: null, measured: false };
  view.regions.sponsorRows = [unknown, fast, slowUsed];
  view.store.hosts = [{ id: 'used', connection: 'relay', relayOrigin: slowUsed.origin }];
  assert.deepEqual(view.sponsorPickerRows().map(row => row.id), ['s-slow', 's-fast', 's-unknown']);
});

test('sponsor selection shows its safe name and becomes automatic while official-only is on', () => {
  const view = pageLogic();
  const sponsor = { ...region('sponsor-1', { name: 'Singapore Sponsor', names: { 'zh-CN': '新加坡赞助' } }),
    rtt: 19, measured: true };
  view.regions.sponsorRows = [sponsor];
  view.regions.preference = 'official:sponsor-1';
  assert.equal(view.selectedOfficialSummary(), 'Singapore Sponsor');
  view.store.hosts = [{ id: 'host', connection: 'relay', relayOrigin: sponsor.origin }];
  assert.equal(view.nodeStateLabel(sponsor), 'In use · 19 ms');
  view.store.hosts = [];
  view.strings.language = 'zh-CN';
  assert.equal(view.selectedOfficialSummary(), '新加坡赞助');
  view.regions.officialOnly = true;
  assert.equal(view.effectiveOfficialPreference(), 'auto');
  assert.equal(view.selectedOfficialSummary(), 'Automatic');
  view.regions.officialOnly = false;
  assert.equal(view.selectedOfficialSummary(), '新加坡赞助');
  const privateSponsor = { ...sponsor, name: '192.0.2.45', names: {}, origin: 'https://192.0.2.45:7443' };
  view.regions.sponsorRows = [privateSponsor];
  assert.equal(view.selectedOfficialSummary(), '赞助节点');
});

test('sponsored host routes use the sponsored label in connection settings', () => {
  const view = pageLogic();
  const sponsor = { ...region('sponsor-route', {
    origin: 'https://192.0.2.45:7443', name: 'Singapore Sponsor',
  }) };
  view.regions.sponsorRows = [sponsor];
  const host = {
    id: 'sponsor-host', connection: 'relay', relayOrigin: sponsor.origin, relayIsOwn: false,
    relayRegion: 'Singapore Sponsor',
  };
  assert.equal(view.reachLabel(host), 'Sponsored · Singapore Sponsor');
  view.strings.language = 'zh-CN';
  assert.equal(view.reachLabel(host), '赞助 · Singapore Sponsor');
});

test('node row identity changes for timing, failure, selection, usage and language', () => {
  const view = pageLogic();
  const row = { ...region('hk'), pinned: false, measured: false, rtt: null };
  const initial = view.rowKey(row);
  assert.equal(view.nodeStateLabel(row), 'Standing by');
  const timed = { ...row, measured: true, rtt: 12 };
  assert.notEqual(view.rowKey(timed), initial);
  assert.equal(view.nodeStateLabel(timed), 'Standing by · 12 ms');
  const failed = { ...row, measured: true };
  assert.notEqual(view.rowKey(failed), initial);
  assert.equal(view.nodeStateLabel(failed), 'Standing by');
  view.regions.rows = [row];
  view.regions.preference = 'official:hk';
  assert.notEqual(view.rowKey(row), initial);
  const selected = view.rowKey(row);
  view.store.hosts = [{ id: 'host', connection: 'relay', relayOrigin: row.origin }];
  assert.notEqual(view.rowKey(row), selected);
  assert.equal(view.nodeStateLabel(failed), 'In use');
  const used = view.rowKey(row);
  view.strings.language = 'zh-CN';
  assert.notEqual(view.rowKey(row), used);
  assert.match(page, /\(row: RelayRegionRow\) => this\.rowKey\(row\)/);
});

test('host row identity changes for reconnect state, origin and localized region name', () => {
  const view = pageLogic();
  const host = { id: 'host', name: 'Desktop', connection: 'offline', signal: 'connecting' };
  const initial = view.hostKey(host);
  assert.notEqual(view.hostKey({ ...host, signal: 'unreachable' }), initial);
  const relayed = { ...host, connection: 'relay', signal: 'connected', relayOrigin: region('hk').origin };
  const connected = view.hostKey(relayed);
  assert.notEqual(view.hostKey({ ...relayed, relayOrigin: region('sh').origin }), connected);
  view.regions.rows = [{ ...region('hk'), names: { 'zh-CN': '香港' } }];
  assert.notEqual(view.hostKey(relayed), connected);
  view.strings.language = 'zh-CN';
  assert.match(view.reachLabel(relayed), /香港/);
  assert.match(page, /\(host: HostSummary\) => this\.hostKey\(host\)/);
});

test('pure-official region picker excludes own relays, never leaks hostnames/IPs, and keeps isolation note when off', () => {
  const view = pageLogic();
  const primary = region('primary', { origin: main });
  const hk = { ...region('hk', { name: 'Hong Kong', names: { 'zh-CN': '香港' } }), state: 'active', rtt: 18, measured: true };
  const own = { ...region('own', { origin: 'https://relay.corp.internal:7443', name: 'relay.corp.internal' }), state: 'own', rtt: 5, measured: true };
  assert.equal(view.rowPreference(primary), 'official:main');
  assert.equal(view.regionName(primary), 'Main relay');
  assert.equal(view.regionName({ ...region('ip', { origin: 'https://47.77.214.74:34945', name: '47.77.214.74:34945' }), state: 'active' }), 'Official relay');

  // Picker rows NEVER contain own relays, and legacy own preference displays as Automatic.
  view.regions.rows = [hk, own];
  view.regions.ownRows = [own];
  view.regions.preference = `own:${own.origin}`;
  assert.equal(view.effectiveOfficialPreference(), 'auto');
  assert.equal(view.selectedOfficialSummary(), 'Automatic');
  assert.deepEqual(view.officialRegionRows().map(r => r.id), ['hk']);

  // Signed-out own summary remains connected/standby while official-off shows Off on the official row.
  assert.equal(PageLogic.summaryOf({ status: 'signedOut' }, view.regions,
    [{ connection: 'relay', relayOrigin: own.origin }], strings), 'Connected');
  assert.equal(PageLogic.summaryOf({ status: 'signedOut' }, view.regions, [], strings), 'Not in use');
  assert.equal(PageLogic.summaryOf({ status: 'signedOut' }, { ...view.regions, ownRows: [] },
    [{ id: 'host', connection: 'offline', signal: 'unreachable' }], strings), 'Needs account');
  view.regions.relayOn = false;
  assert.equal(view.selectedOfficialSummary(), 'Off');

  // UI invariants: pure-official modal, inline isolation note when OFF, TurnDots instead of LoadingProgress.
  assert.doesNotMatch(page, /LoadingProgress/, 'ConnectionSettings must use TurnDots instead of LoadingProgress');
  assert.match(page, /TurnDots\(/);
  assert.match(page, /connOfficialOffIsolationNote/);
  assert.match(page, /OfficialRegionPickerSheet/);
  assert.match(page, /ForEach\(this\.groupedPickerRows\(\)\.official/);
  assert.match(page, /ForEach\(this\.groupedPickerRows\(\)\.community/);
  assert.match(page, /ForEach\(this\.sponsorPickerRows\(\)/);
  assert.match(page, /if \(!this\.regions\.officialOnly && this\.sponsorPickerRows\(\)\.length > 0\)/);
  assert.match(page, /connectionSponsorStrings/);
  assert.match(page, /private selectedSponsorRow/);
  assert.match(page, /private sponsorPickerRows/);
  const sponsorGroup = page.match(/if \(!this\.regions\.officialOnly && this\.sponsorPickerRows\(\)\.length > 0\) \{[\s\S]*?\n          \}/);
  assert.ok(sponsorGroup, 'sponsor group builder exists');
  assert.match(sponsorGroup[0], /\.alignItems\(HorizontalAlign\.Start\)/);
  assert.match(page, /\.constraintSize\(\{ maxWidth: '45%' \}\)/);
  assert.doesNotMatch(page, /\.width\(8\)\n\s*\.height\(8\)\n\s*\.borderRadius\(4\)/);
  const connectionCopy = readFileSync(new URL('../main/ets/yuyu/ConnectionStrings.ets', import.meta.url), 'utf8');
  assert.match(connectionCopy, /Sponsored nodes/);
  assert.match(connectionCopy, /赞助节点/);
  assert.match(connectionCopy, /Sponsored · %s/);
  assert.match(connectionCopy, /赞助 · %s/);
  const hostsPage = readFileSync(new URL('../main/ets/pages/HostsView.ets', import.meta.url), 'utf8');
  assert.match(hostsPage, /formatSponsorRouteLabel/);
  assert.match(hostsPage, /this\.regions\.sponsorRows/);
  assert.doesNotMatch(page, /sortedOwnRows/, 'Global official picker must never mix own relays');

  // Official region picker sheet must constrain Scroll viewport height and disable colliding system close button
  // so long region lists scroll smoothly without springing back or overlapping header actions.
  assert.match(page, /detents:\s*\[SheetSize\.MEDIUM,\s*SheetSize\.LARGE\]/);
  assert.match(page, /showClose:\s*false/);
  assert.match(page, /scrollSizeMode:\s*ScrollSizeMode\.CONTINUOUS/);
  const sheetBlock = page.match(/private OfficialRegionPickerSheet\(\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(sheetBlock, 'OfficialRegionPickerSheet builder exists');
  assert.match(sheetBlock[0], /\.layoutWeight\(1\)/, 'OfficialRegionPickerSheet Scroll must use layoutWeight(1)');
  assert.match(sheetBlock[0], /\.height\('100%'\)/, 'OfficialRegionPickerSheet root container must fill sheet height');
});

test('host association uses the protocol id once and reads the latest registration after lookup', async () => {
  const f = setup();
  const { host, relay } = await relayHost(1, { own: { url: 'https://old.example' } });
  await f.store.registerOwnRelays([relay]);
  const held = deferred();
  f.identifyHost = () => held.promise;
  const before = f.snapshots.length;
  assert.equal(f.store.hostRelayStatus(host.id), null);
  assert.equal(f.store.hostRelayStatus(host.id), null);
  assert.equal(f.identities.length, 1);
  const own = { url: 'https://new.example' };
  await f.store.registerOwnRelays([{ ...relay, own }]);
  held.resolve(relay.id);
  await f.identify([host]);
  assert.deepEqual(f.store.hostRelayStatus(host.id), { ownOrigin: own.url, usesOfficial: true });
  assert.ok(f.snapshots.length > before);
  assert.equal(f.identities.length, 1);
  await f.store.registerOwnRelays([]);
  assert.equal(f.store.hostRelayStatus(host.id).ownOrigin, null);
  assert.deepEqual(f.snapshot().ownRows, []);
});

test('a failed host id lookup retries on a later read without publishing a false result', async () => {
  const f = setup();
  const { host, relay } = await relayHost(2, { urls: ['https://legacy.example'] });
  await f.store.registerOwnRelays([relay]);
  f.identifyHost = async () => { throw new Error('Crypto temporarily unavailable'); };
  const before = f.snapshots.length;
  assert.equal(f.store.hostRelayStatus(host.id), null);
  await Promise.allSettled(f.identities);
  await turn();
  assert.equal(f.snapshots.length, before);
  f.identities = [];
  f.identifyHost = kit.relayHostId;
  await f.identify([host]);
  assert.deepEqual(f.store.hostRelayStatus(host.id), { ownOrigin: relay.urls[0], usesOfficial: false });
  assert.equal(f.store.hostRelayStatus('invalid-host-id'), null);
});

test('own reachability follows host failure and recovery via summaryOf and reachLabel while picker excludes own rows', async () => {
  const f = setup();
  const { host, relay } = await relayHost(3, { own: { url: 'https://own.example' } });
  await f.store.registerOwnRelays([relay]);
  const view = pageLogic(f.store);
  view.regions = f.snapshot();
  const row = view.regions.ownRows[0];
  // Pure-official picker excludes own rows completely.
  assert.equal(view.officialRegionRows().some(r => r.origin === row.origin), false);
  view.store.hosts = [{ ...host, signal: 'unreachable' }];
  await f.identify([host]);
  view.regions = f.snapshot();
  assert.equal(view.constructor.summaryOf({ status: 'signedOut' }, view.regions, view.store.hosts, strings), "Can't reach");
  for (const signal of ['offline', 'connecting', 'reconnecting']) {
    view.store.hosts = [{ ...host, signal }];
    assert.equal(view.constructor.summaryOf({ status: 'signedOut' }, view.regions, view.store.hosts, strings), 'Not in use');
  }
  view.store.hosts = [{ ...host, connection: 'direct', signal: 'connected' }];
  assert.equal(view.reachLabel(view.store.hosts[0]), 'LAN');
  view.store.hosts = [{ ...host, connection: 'relay', signal: 'connected', relayOrigin: row.origin }];
  assert.equal(view.reachLabel(view.store.hosts[0]), 'Own relay');
  assert.equal(view.constructor.summaryOf({ status: 'signedOut' }, view.regions, view.store.hosts, strings), 'Connected');
  view.store.hosts = [{ ...host, signal: 'unreachable', relayOrigin: row.origin }];
  assert.equal(view.constructor.summaryOf({ status: 'signedOut' }, view.regions, view.store.hosts, strings), "Can't reach");
});

test('global official picker excludes all own rows while summaryOf aggregates shared own hosts accurately', async () => {
  const f = setup();
  const shared = { url: 'https://z-shared.example' };
  const entries = await Promise.all([
    relayHost(4, { own: shared }), relayHost(5, { own: shared }),
    relayHost(6, { own: { url: 'https://b-failed.example' } }),
    relayHost(7, { own: { url: 'https://a-idle.example' } }),
    relayHost(8, { own: { url: 'https://a-failed.example' } }),
  ]);
  await f.store.registerOwnRelays(entries.map(entry => entry.relay));
  await f.identify(entries.map(entry => entry.host));
  const view = pageLogic(f.store);
  view.regions = f.snapshot();
  view.store.hosts = entries.map(entry => ({ ...entry.host, signal: 'unreachable' }));
  view.store.hosts[1] = { ...entries[1].host, connection: 'relay', signal: 'connected', relayOrigin: shared.url };
  view.store.hosts[3] = { ...entries[3].host, connection: 'direct', signal: 'connected' };
  // Zero own relays ever enter officialRegionRows.
  assert.equal(view.officialRegionRows().some(row => row.state === 'own'), false);
  assert.equal(view.constructor.summaryOf({ status: 'signedOut' }, view.regions, view.store.hosts, strings), 'Connected');
  view.store.hosts[1] = { ...entries[1].host, connection: 'direct', signal: 'connected' };
  assert.equal(view.constructor.summaryOf({ status: 'signedOut' }, view.regions, view.store.hosts, strings), "Can't reach");
  for (let i = 0; i < view.store.hosts.length; i++) {
    view.store.hosts[i] = { ...entries[i].host, signal: 'offline' };
  }
  assert.equal(view.constructor.summaryOf({ status: 'signedOut' }, view.regions, view.store.hosts, strings), 'Not in use');
});

test('summary associates failures with each host and respects official relay availability', async () => {
  const f = setup();
  const own = await relayHost(9, { urls: ['https://legacy.example'] });
  const official = await relayHost(10);
  await f.store.registerOwnRelays([own.relay, official.relay]);
  await f.identify([own.host, official.host]);
  const view = pageLogic(f.store);
  view.regions = f.snapshot();
  const summary = (status, relayOn, hosts) => view.constructor.summaryOf({ status },
    { ...view.regions, relayOn }, hosts, strings);
  const unrelatedFailure = [own.host, { ...official.host, signal: 'unreachable' }];
  assert.equal(summary('signedOut', true, unrelatedFailure), 'Not in use');
  assert.equal(summary('signedIn', false, unrelatedFailure), 'Not in use');
  assert.equal(summary('signedIn', true, unrelatedFailure), "Can't reach");
  const ownFailure = [{ ...own.host, signal: 'unreachable' }, official.host];
  for (const status of ['signedOut', 'signedIn']) {
    for (const relayOn of [false, true]) {
      assert.equal(summary(status, relayOn, ownFailure), "Can't reach");
    }
  }
  assert.equal(summary('signedIn', true, [{ ...own.host, connection: 'direct', signal: 'connected' }]), 'Not in use');
});

test('pushed own endpoints and removal update hostRelayStatus, ownRows, and summaryOf', async () => {
  const f = setup();
  const { host, relay } = await relayHost(11, { own: { url: 'https://registered.example' } });
  await f.store.registerOwnRelays([relay]);
  await f.identify([host]);
  const view = pageLogic(f.store);
  view.store.hosts = [{ ...host, signal: 'unreachable' }];
  const own = { url: 'https://pushed.example', rtt: 8 };
  await f.store.adoptHostOwn(relay.id, { type: 'relay.own', own });
  view.regions = f.snapshot();
  assert.deepEqual(view.regions.ownRows.map(row => row.origin), [own.url]);
  assert.equal(f.store.hostRelayStatus(host.id).ownOrigin, own.url);
  assert.equal(view.constructor.summaryOf({ status: 'signedOut' }, view.regions, view.store.hosts, strings), "Can't reach");
  await f.store.adoptHostOwn(relay.id, { type: 'relay.own', own: { url: 'https://replacement.example', rtt: 2 } });
  view.regions = f.snapshot();
  assert.deepEqual(view.regions.ownRows.map(row => row.origin), ['https://replacement.example']);
  assert.equal(f.store.hostRelayStatus(host.id).ownOrigin, 'https://replacement.example');
  await f.store.adoptHostOwn(relay.id, { type: 'relay.own', own: null });
  view.regions = f.snapshot();
  assert.deepEqual(view.regions.ownRows, []);
  assert.equal(f.store.hostRelayStatus(host.id).ownOrigin, null);
  assert.equal(view.constructor.summaryOf({ status: 'signedOut' }, view.regions, view.store.hosts, strings), 'Needs account');
  assert.equal(relay.own.url, 'https://registered.example');
});

test('legacy official preference resolves the host label without a signed list', () => {
  const order = kit.rankedEndpoints({
    main, hostRegions: null, hostUrls: ['https://eu.yuyu-code-relay.anzhiyu.com'], hasRelayToken: true,
    relayTokensFeature: true, includeOfficial: true, isDrained: () => false,
    deviceRtt: origin => origin === main ? 1 : 50, officialOrigin: () => null,
    preference: { kind: 'official', id: 'eu' },
  });
  assert.equal(order[0], 'https://eu.yuyu-code-relay.anzhiyu.com');
});

test('capability getter is unknown until refreshed and scoped availability controls regional candidates', async () => {
  const f = setup();
  assert.equal(f.store.supportsRelayTokens, null);
  await f.start();
  assert.equal(f.store.supportsRelayTokens, true);
  await f.store.adoptHostRegions('host', f.message(f.answer, [{ id: 'hk', rtt: 1 }]));
  const relay = { id: 'host', urls: [region('hk').origin, main] };
  f.account.scoped = false;
  assert.deepEqual(f.store.resolveEndpoints(relay), [main]);
  f.account.scoped = true;
  assert.equal(f.store.resolveEndpoints(relay).includes(region('hk').origin), true);
  f.now += kit.REGION_TIMING.check;
  const respond = f.respond;
  f.respond = (url, options) => url === main + '/v1'
    ? { responseCode: 200, result: JSON.stringify({ relay: 'kettu', protocol: 1, features: [] }) }
    : respond(url, options);
  await f.store.refreshRelayFeatures();
  f.account.scoped = false;
  assert.equal(f.store.supportsRelayTokens, false);
  assert.equal(f.store.resolveEndpoints(relay).includes(region('hk').origin), true);
});

for (const supports of [null, false, true]) {
  test(`main credential refreshes features and normalizes support ${supports}`, async () => {
    const f = setup();
    f.account.state.status = 'signedIn';
    const held = deferred();
    f.respond = () => held.promise;
    const pending = f.store.mainCredential('refused-credential');
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].url, main + '/v1');
    assert.equal(f.requests[0].options.header.Authorization, undefined);
    assert.deepEqual(f.credentials, []);
    held.resolve(supports === null ? { responseCode: 503 } : {
      responseCode: 200, result: JSON.stringify({ relay: 'kettu', protocol: 1,
        features: supports ? ['relay-tokens'] : [] }),
    });
    assert.equal(await pending, 'fixture-main-credential');
    assert.equal(f.store.supportsRelayTokens, supports);
    assert.deepEqual(f.credentials, [['refused-credential', supports === true]]);
    assert.equal(await f.store.mainCredential(), 'fixture-main-credential');
    assert.deepEqual(f.credentials[1], ['', supports === true]);
    assert.equal(f.requests.length, 1);
  });
}

test('concurrent main credentials share the feature request', async () => {
  const f = setup();
  f.account.state.status = 'signedIn';
  const held = deferred();
  const respond = f.respond;
  f.respond = async (url, options) => { await held.promise; return respond(url, options); };
  const first = f.store.mainCredential();
  const second = f.store.mainCredential('refused-credential');
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.credentials, []);
  held.resolve();
  assert.deepEqual(await Promise.all([first, second]), ['fixture-main-credential', 'fixture-main-credential']);
  assert.deepEqual(f.credentials, [['', true], ['refused-credential', true]]);
});

test('replacement sessions share feature discovery without consuming old refusals', async () => {
  const f = setup();
  f.account.state.status = 'signedIn';
  const held = deferred();
  const respond = f.respond;
  f.respond = async (url, options) => { await held.promise; return respond(url, options); };
  const previous = f.store.mainCredential('previous-refusal');
  f.account.sessionGeneration++;
  const current = f.store.mainCredential();
  assert.equal(f.requests.length, 1);
  held.resolve();
  assert.equal(await previous, null);
  assert.equal(await current, 'fixture-main-credential');
  assert.deepEqual(f.credentials, [['', true]]);
});

test('main credential returns null while signed out or relay is disabled', async () => {
  const f = setup();
  assert.equal(await f.store.mainCredential(), null);
  f.account.state.status = 'signedIn';
  f.store.relayOn = false;
  assert.equal(await f.store.mainCredential(), null);
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.credentials, []);
});

for (const during of ['features', 'credential']) {
  for (const change of ['relogin', 'switch', 'signOut', 'relayOff']) {
    test(`main credential discards ${change} during ${during}`, async () => {
      const f = setup();
      f.account.state = { status: 'signedIn', reading: { account: { id: 'account-one' } } };
      const held = deferred();
      const started = deferred();
      const respond = f.respond;
      if (during === 'features') {
        f.respond = async (url, options) => {
          started.resolve();
          await held.promise;
          return respond(url, options);
        };
      } else {
        f.account.mainRelayCredential = async () => {
          started.resolve();
          await held.promise;
          return 'fixture-main-credential';
        };
      }
      const pending = f.store.mainCredential('refused-credential');
      await started.promise;
      if (change === 'relayOff') f.store.relayOn = false;
      else {
        f.account.sessionGeneration++;
        if (change === 'switch') f.account.state.reading.account.id = 'account-two';
        if (change === 'signOut') f.account.state = { status: 'signedOut' };
      }
      held.resolve();
      assert.equal(await pending, null);
      if (during === 'features') assert.deepEqual(f.credentials, []);
    });
  }
}

test('main credential preserves missing credentials after feature refresh', async () => {
  const f = setup();
  f.account.state.status = 'signedIn';
  f.account.mainRelayCredential = async () => null;
  assert.equal(await f.store.mainCredential(), null);
});

test('newer lists revoke host-only pins while keeping their historical display names', async () => {
  const f = setup();
  await f.start();
  const hostRegion = region('host-only', { origin: 'https://203.0.113.9:7443', pin: 'fixture-old-pin' });
  const forwarded = f.signed(1, [hostRegion]);
  await f.store.adoptHostRegions('host', f.message(forwarded, [{ id: 'host-only', rtt: 1 }]));
  assert.equal(f.store.officialPinOf(hostRegion.origin), hostRegion.pin);
  f.answer = f.signed(2, [region('hk')]);
  f.etag = '"2"';
  await f.store.refreshList();
  assert.equal(f.store.officialPinOf(hostRegion.origin), null);
  assert.equal(f.store.resolveEndpoints({ id: 'host', urls: [main] }).includes(hostRegion.origin), false);
  assert.equal(f.rows(f.snapshot().rows, [hostRegion.origin])[0].name, hostRegion.name);
  await f.store.adoptHostRegions('host', f.message(forwarded, [{ id: 'host-only', rtt: 1 }]));
  assert.equal(f.store.officialPinOf(hostRegion.origin), null);
});

test('newer local pins replace old host legs and a newer host floor suspends old local pins', async () => {
  const f = setup();
  const old = region('pin', { origin: 'https://203.0.113.10:7443', pin: 'fixture-old-pin' });
  f.answer = f.signed(1, [old]);
  await f.start();
  await f.store.adoptHostRegions('host', f.message(f.answer, [{ id: 'pin', rtt: 2 }]));
  f.answer = f.signed(2, [{ ...old, pin: 'fixture-new-pin' }]);
  f.etag = '"2"';
  await f.store.refreshList();
  assert.equal(f.store.officialPinOf(old.origin), 'fixture-new-pin');
  assert.equal(f.store.hostLegs('host')[0].region.pin, 'fixture-new-pin');
  await f.store.adoptHostRegions('other', f.message(f.signed(3, [region('new-place')]), [{ id: 'new-place', rtt: 3 }]));
  assert.equal(f.store.officialPinOf(old.origin), null);
  assert.deepEqual(f.store.hostLegs('host'), []);
});

test('wall-clock jumps do not affect ping duration, cooldown or drain expiry', async () => {
  const f = setup();
  f.answer = f.signed(1, [region('primary', { origin: main })]);
  const respond = f.respond;
  f.respond = async (url, options) => {
    if (url.endsWith('/v1/ping')) f.wall -= 3_600_000;
    return respond(url, options);
  };
  await f.start();
  assert.equal(f.snapshot().rows.find(row => row.origin === main).rtt, 3);
  const before = f.pings.length;
  f.wall += 30 * 24 * 3_600_000;
  await f.store.tick();
  assert.equal(f.pings.length, before);
  f.store.noteDrain(main);
  const until = f.store.drainedUntil.get(main);
  f.wall = 0;
  assert.equal(until - f.now, kit.REGION_TIMING.drained);
  f.store.setForeground(false);
  f.now += kit.REGION_TIMING.measureEvery;
  f.store.setForeground(true);
  await f.store.tick();
  assert.equal(f.pings.length, before + 2);
  assert.equal(f.now > until, true);
});

test('a hidden paid preference uses automatic routing without overwriting the saved region', async () => {
  const f = setup();
  const paid = region('hk', { group: 'official', penaltyMs: 500 });
  const free = ['sg', 'jp', 'us'].map(id => region(id, { group: 'community' }));
  f.answer = f.signed(1, [paid, ...free, region('primary', { origin: main })]);
  f.prefs.set('preferredRelay', 'official:hk');
  await f.start();
  const relay = { id: 'host', urls: [main] };
  const view = pageLogic(f.store);
  view.regions = f.snapshot();
  assert.equal(view.effectiveOfficialPreference(), 'auto');
  assert.equal(kit.relayPreferenceRaw(f.store.preferring), view.effectiveOfficialPreference());
  assert.equal(f.store.matchesPreference(paid.origin, relay), false);
  assert.equal(f.store.preferredRelayOriginForHost('host', relay), null);
  assert.equal(f.store.preferredRegions().includes(paid.id), false);
  assert.equal(f.store.resolveEndpoints(relay).includes(paid.origin), false);
  await f.store.adoptHostRegions(relay.id, f.message(f.answer, [{ id: 'sg', rtt: 5 }, { id: 'hk', rtt: 90 }]));
  assert.equal(f.store.resolveEndpoints(relay)[0], free[0].origin);
  assert.equal(f.prefs.get('preferredRelay'), 'official:hk');
  assert.equal(f.snapshot().preference, 'official:hk');
  f.store.setPreference({ kind: 'official', id: 'sg' });
  assert.equal(f.store.matchesPreference(free[0].origin, relay), true);
});

test('legacy host allowing both groups never probes or picks a faster paid node in recommendations or auto candidates', async () => {
  const f = setup();
  const paid = region('hk-pro', { group: 'official', pin: 'fixture-paid-pin', penaltyMs: 0 });
  const free = region('sg-free', { group: 'community', pin: 'fixture-free-pin', penaltyMs: 0 });
  f.answer = f.signed(1, [paid, free, region('primary', { origin: main })]);
  f.pinPing = async origin => (origin === paid.origin ? 1 : origin === free.origin ? 90 : 120);
  const baseRespond = f.respond;
  f.respond = async (url, options) => {
    if (url === main + '/v1/ping') {
      f.pings.push(url);
      f.now += 120;
      return { responseCode: 200 };
    }
    return baseRespond(url, options);
  };
  await f.start();
  await f.store.measureAll();
  assert.equal(f.pings.includes(paid.origin), false);
  assert.equal(f.pings.includes(free.origin), true);
  assert.equal(f.snapshot().rows.find(r => r.id === free.id)?.rtt, 90);
  assert.equal(f.snapshot().rows.find(r => r.origin === main)?.rtt, 120);

  // Even if a cached 1ms RTT exists for the legacy paid node, recommendations and auto routing must ignore it.
  f.store.times.set(paid.origin, { rtt: 1, at: f.now });
  assert.deepEqual(f.store.preferredRegions(), [free.id]);
  assert.equal(f.store.regionOrigins().includes(paid.origin), false);
  assert.equal(f.store.discoveryEndpoints().some(ep => ep.url === paid.origin), false);

  const legacyHost = {
    id: 'legacy-host',
    urls: [paid.origin, free.origin, main],
    groups: ['official', 'community'],
    policy: { mode: 'priority', order: ['official', 'community'] },
  };
  // Cold-start automatic candidates (before `relay.regions`) must exclude paid even when lastRelay was paid.
  const coldStart = f.store.resolveEndpoints(legacyHost, paid.origin);
  assert.equal(coldStart.includes(paid.origin), false);
  assert.equal(coldStart[0], free.origin);

  // Live automatic candidates after host reports paid=1ms and free=90ms must not ping paid and must still exclude it.
  f.store.times.delete(paid.origin);
  await f.store.adoptHostRegions(legacyHost.id, f.message(f.answer, [
    { id: paid.id, rtt: 1 },
    { id: free.id, rtt: 90 },
  ]));
  assert.equal(f.pings.includes(paid.origin), false);
  f.store.times.set(paid.origin, { rtt: 1, at: f.now });
  const live = f.store.resolveEndpoints(legacyHost, paid.origin);
  assert.equal(live.includes(paid.origin), false);
  assert.equal(live[0], free.origin);
  const targets = f.store.resolveTargets(legacyHost, { lastRelay: paid.origin });
  assert.equal(targets.some(t => t.origin === paid.origin), false);
  assert.equal(targets[0].origin, free.origin);
});

test('paid-only signed list and paid-only hosts return empty, own-only, or fall back to main', async () => {
  const f = setup();
  const paid = region('hk-pro', { group: 'official', pin: 'fixture-paid-pin', penaltyMs: 0 });
  const ownOrigin = 'https://own.example';
  f.answer = f.signed(1, [paid]);
  f.pinPing = async () => 1;
  await f.start();
  assert.equal(f.pings.includes(paid.origin), false);
  f.store.times.set(paid.origin, { rtt: 1, at: f.now });

  // Signed list with only legacy paid regions must recommend nothing.
  assert.deepEqual(f.store.preferredRegions(), []);

  const paidOnlyHost = { id: 'paid-only', urls: [paid.origin, main], groups: ['official'] };
  const paidOnlyWithOwn = {
    id: 'paid-only-own',
    urls: [paid.origin, main],
    groups: ['official'],
    own: { url: ownOrigin },
  };
  const implicitGroupsHost = { id: 'legacy-implicit', urls: [paid.origin, main] };

  // Cold-start checks before adoptHostRegions.
  assert.deepEqual(f.store.resolveEndpoints(paidOnlyHost, paid.origin), []);
  assert.deepEqual(f.store.resolveTargets(paidOnlyHost, { lastRelay: paid.origin }), []);
  assert.deepEqual(f.store.resolveEndpoints(paidOnlyWithOwn, paid.origin), [ownOrigin]);
  assert.deepEqual(f.store.resolveTargets(paidOnlyWithOwn, { lastRelay: paid.origin }).map(t => t.origin), [ownOrigin]);
  assert.deepEqual(f.store.resolveEndpoints(implicitGroupsHost, paid.origin), [main]);
  assert.deepEqual(f.store.resolveTargets(implicitGroupsHost, { lastRelay: paid.origin }).map(t => t.origin), [main]);

  // Live checks after adoptHostRegions with paid=1ms (must not ping paid either).
  for (const host of [paidOnlyHost, paidOnlyWithOwn, implicitGroupsHost]) {
    await f.store.adoptHostRegions(host.id, f.message(f.answer, [{ id: paid.id, rtt: 1 }]));
  }
  assert.equal(f.pings.includes(paid.origin), false);
  assert.deepEqual(f.store.resolveEndpoints(paidOnlyHost, paid.origin), []);
  assert.deepEqual(f.store.resolveTargets(paidOnlyHost, { lastRelay: paid.origin }), []);
  assert.deepEqual(f.store.resolveEndpoints(paidOnlyWithOwn, paid.origin), [ownOrigin]);
  assert.deepEqual(f.store.resolveTargets(paidOnlyWithOwn, { lastRelay: paid.origin }).map(t => t.origin), [ownOrigin]);
  assert.deepEqual(f.store.resolveEndpoints(implicitGroupsHost, paid.origin), [main]);
  assert.deepEqual(f.store.resolveTargets(implicitGroupsHost, { lastRelay: paid.origin }).map(t => t.origin), [main]);
});

test('manual selection of a 1ms paid node never displaces free nodes or rewrites disk preference, and preserves a manual slow free choice', async () => {
  const f = setup();
  const paid = region('hk-pro', { group: 'official', pin: 'fixture-paid-pin', penaltyMs: 0 });
  const freeFast = region('jp-free', { group: 'community', pin: 'fixture-fast-pin', penaltyMs: 0 });
  const freeSlow = region('sg-free', { group: 'community', pin: 'fixture-slow-pin', penaltyMs: 0 });
  f.answer = f.signed(1, [paid, freeFast, freeSlow, region('primary', { origin: main })]);
  f.pinPing = async origin => (origin === paid.origin ? 1 : origin === freeFast.origin ? 20 : 90);
  const baseRespond = f.respond;
  f.respond = async (url, options) => {
    if (url === main + '/v1/ping') {
      f.pings.push(url);
      f.now += 120;
      return { responseCode: 200 };
    }
    return baseRespond(url, options);
  };
  f.prefs.set('preferredRelay', `official:${paid.id}`);
  await f.start();
  assert.equal(f.pings.includes(paid.origin), false);
  f.store.times.set(paid.origin, { rtt: 1, at: f.now });

  // Recommendations ignore the 1ms paid selection and do not rewrite the stored preference on disk.
  assert.deepEqual(f.store.preferredRegions(), [freeFast.id, freeSlow.id]);
  assert.equal(f.prefs.get('preferredRelay'), `official:${paid.id}`);
  assert.equal(f.snapshot().preference, `official:${paid.id}`);

  const legacyHost = {
    id: 'legacy-manual',
    urls: [paid.origin, freeFast.origin, freeSlow.origin, main],
    groups: ['official', 'community'],
    policy: { mode: 'priority', order: ['official', 'community'] },
  };
  const coldEndpoints = f.store.resolveEndpoints(legacyHost, paid.origin);
  assert.equal(coldEndpoints.includes(paid.origin), false);
  assert.equal(coldEndpoints[0], freeFast.origin);
  const coldPreferPaid = f.store.resolveTargets(legacyHost, { lastRelay: paid.origin, routePreference: 'prefer:official' });
  assert.equal(coldPreferPaid.some(t => t.origin === paid.origin), false);
  assert.equal(coldPreferPaid[0].origin, freeFast.origin);

  await f.store.adoptHostRegions(legacyHost.id, f.message(f.answer, [
    { id: paid.id, rtt: 1 },
    { id: freeFast.id, rtt: 20 },
    { id: freeSlow.id, rtt: 90 },
  ]));
  const liveEndpoints = f.store.resolveEndpoints(legacyHost, paid.origin);
  assert.equal(liveEndpoints.includes(paid.origin), false);
  assert.equal(liveEndpoints[0], freeFast.origin);
  const livePreferPaid = f.store.resolveTargets(legacyHost, { lastRelay: paid.origin, routePreference: 'prefer:official' });
  assert.equal(livePreferPaid.some(t => t.origin === paid.origin), false);
  assert.equal(livePreferPaid[0].origin, freeFast.origin);
  assert.equal(f.prefs.get('preferredRelay'), `official:${paid.id}`);
  assert.equal(f.snapshot().preference, `official:${paid.id}`);

  // A user's explicit selection of the slow community node stays first and is not displaced by 1ms paid or 20ms free.
  f.store.setPreference({ kind: 'official', id: freeSlow.id });
  assert.equal(f.store.preferredRegions()[0], freeSlow.id);
  assert.equal(f.store.preferredRegions().includes(paid.id), false);
  assert.equal(f.store.resolveEndpoints(legacyHost)[0], freeSlow.origin);
  assert.equal(f.store.resolveEndpoints(legacyHost).includes(paid.origin), false);
  assert.equal(f.store.resolveTargets(legacyHost)[0].origin, freeSlow.origin);
  assert.equal(f.store.resolveTargets(legacyHost).some(t => t.origin === paid.origin), false);
  assert.equal(f.prefs.get('preferredRelay'), `official:${freeSlow.id}`);
});

test('fallbackRegionMirrors skips legacy paid official nodes when main /v1/regions fails', async () => {
  const f = setup();
  const paid = region('hk-pro', { group: 'official', pin: 'fixture-paid-pin', penaltyMs: 0 });
  const free = region('sg-free', { group: 'community', pin: 'fixture-free-pin', penaltyMs: 0 });
  f.answer = f.signed(1, [paid, free, region('primary', { origin: main })]);
  f.pinPing = async origin => (origin === paid.origin ? 1 : 90);
  await f.start();
  f.store.times.set(paid.origin, { rtt: 1, at: f.now });

  const v2 = f.signed(2, [paid, free, region('primary', { origin: main })]);
  const baseRespond = f.respond;
  f.respond = async (url, options) => {
    if (url === main + '/v1/regions') {
      return { responseCode: 503 };
    }
    return baseRespond(url, options);
  };
  f.pinGet = async (origin, path) => {
    if (path === '/v1/regions' && origin === free.origin) {
      return { status: 200, body: JSON.stringify(v2), headers: {} };
    }
    return { status: 503, body: '', headers: {} };
  };

  await f.store.refreshList();
  assert.equal(f.pinnedGets.some(req => req.origin === paid.origin && req.path === '/v1/regions'), false);
  assert.equal(f.pinnedGets.some(req => req.origin === free.origin && req.path === '/v1/regions'), true);
  assert.equal(f.store.serial, 2);
});

test('usesOfficial is false when a host only declares the legacy paid official group', async () => {
  const f = setup();
  const ownOrigin = 'https://own.example';
  const noOwn = await relayHost(11, { urls: [main], groups: ['official'] });
  const withOwn = await relayHost(12, { urls: [main], groups: ['official'], own: { url: ownOrigin } });
  const live = await relayHost(13, { urls: [main], groups: ['community'] });

  await f.store.registerOwnRelays([noOwn.relay, withOwn.relay, live.relay]);
  await f.identify([noOwn.host, withOwn.host, live.host]);
  assert.equal(f.store.hostRelayStatus(noOwn.host.id).usesOfficial, false);
  assert.equal(f.store.hostRelayStatus(withOwn.host.id).usesOfficial, false);
  assert.equal(f.store.hostRelayStatus(live.host.id).usesOfficial, true);

  await f.store.adoptHostOwn(live.relay.id, { type: 'relay.own', own: null, groups: ['official'] });
  assert.equal(f.store.hostRelayStatus(live.host.id).usesOfficial, false);
  assert.equal(f.store.registeredRelays.get(live.relay.id).usesOfficial, false);
});

test('preference matching distinguishes automatic, main, legacy official and own routes', async () => {
  const f = setup();
  await f.start();
  const relay = { id: 'host', urls: [main], own: { url: 'https://own.example' } };
  assert.equal(f.store.matchesPreference(main, relay), false);
  f.store.setPreference({ kind: 'official', id: 'main' });
  assert.equal(f.store.matchesPreference(main, relay), true);
  assert.equal(f.store.matchesPreference(relay.own.url, relay), false);
  f.store.setPreference({ kind: 'official', id: 'eu' });
  assert.equal(f.store.matchesPreference('https://eu.yuyu-code-relay.anzhiyu.com', relay), true);
  assert.equal(f.store.matchesPreference(main, relay), false);
  f.store.setPreference({ kind: 'own', origin: relay.own.url });
  assert.equal(f.store.matchesPreference(relay.own.url, relay), true);
  assert.equal(f.store.matchesPreference(relay.own.url, { id: 'other', urls: [main] }), false);
});

test('tick proactively exchanges relay tokens and ping uses a fresh HttpRequest per GET', async () => {
  const f = setup();
  await f.start();
  assert.ok(f.relayTokenCalls.length >= 1);
  assert.ok(f.httpRequests.length >= 2);
  assert.ok(f.httpRequests.every(req => req.calls <= 1 && req.destroyed));
});

test('token uses cached verified region list when /v1 fails and resolveTargets honors cold-start pinned lastRelay', async () => {
  const f = setup();
  const pinned = region('cn-pin', { origin: 'https://203.0.113.55:34945', pin: 'fixture-pin' });
  f.answer = f.signed(1, [pinned, region('primary', { origin: main })]);
  f.files.set('/cache/relay-regions.json', kit.serializeRegionCache({
    version: 1, signed: f.answer, serial: 1, etag: f.etag,
  }));
  f.respond = async url => url === main + '/v1' ? { responseCode: 503 } : { responseCode: 200 };
  await f.initialize();
  f.account.state.status = 'signedIn';
  f.account.scoped = false;
  f.account.mainRelayCredential = async (refused, useRelayToken) => {
    f.credentials.push([refused, useRelayToken]);
    if (useRelayToken) f.account.scoped = true;
    return 'scoped-from-cache';
  };
  assert.equal(await f.store.token(), 'scoped-from-cache');
  assert.deepEqual(f.credentials, [['', true]]);
  const targets = f.store.resolveTargets({ id: 'cold-host', urls: [main] }, {
    includeOfficial: true, lastRelay: pinned.origin,
  });
  assert.equal(targets[0].origin, pinned.origin);
  assert.equal(targets[0].pin, pinned.pin);
  assert.equal(targets[0].sendsToken, true);
  assert.equal(targets.some(target => target.origin === main), true);
  const excluded = f.store.resolveTargets({ id: 'cold-host', urls: [main] }, {
    includeOfficial: true, lastRelay: pinned.origin, excluding: pinned.origin,
  });
  assert.deepEqual(excluded.map(target => target.origin), [main]);

  // Manual selection of a bare-IP pinned node is also honored on cold start before host legs arrive.
  f.store.setPreference({ kind: 'official', id: 'cn-pin' });
  const manualCold = f.store.resolveTargets({ id: 'fresh-host', urls: [main] }, { includeOfficial: true });
  assert.equal(manualCold[0].origin, pinned.origin);
  assert.equal(manualCold[0].pin, pinned.pin);
  assert.equal(manualCold[0].sendsToken, true);
});

test('dialed unreachable triggers a region list refresh and accountChanged immediately ticks on sign-in', async () => {
  const f = setup();
  await f.initialize();
  assert.equal(f.listRequests().length, 0);
  f.account.state.status = 'signedIn';
  f.store.accountChanged();
  await turn();
  await turn();
  assert.ok(f.listRequests().length >= 1);
  const before = f.listRequests().length;
  f.store.dialed(region('hk').origin, 'joined');
  f.store.dialed(region('hk').origin, 'answered');
  f.now += kit.REGION_TIMING.retryGap;
  assert.equal(f.listRequests().length, before);
  f.store.dialed(region('hk').origin, 'unreachable');
  await turn();
  await turn();
  assert.equal(f.listRequests().length, before + 1);
});

test('matchesPreference guards hostname prefix matching against IP hosts and untrusted domains', async () => {
  const f = setup();
  await f.start();
  const relay = { id: 'host', urls: [main] };
  f.store.setPreference({ kind: 'official', id: '203' });
  assert.equal(f.store.matchesPreference('https://203.0.113.50:34945', relay), false);
  f.store.setPreference({ kind: 'official', id: 'hk' });
  assert.equal(f.store.matchesPreference('https://hk.evil.example', relay), false);
  assert.equal(f.store.matchesPreference('https://hk.yuyu-code-relay.anzhiyu.com', relay), true);
  f.store.setPreference({ kind: 'official', id: 'relay' });
  assert.equal(f.store.matchesPreference(main, relay), false);
});

test('preferredRelayOriginForHost scopes global preference per host and honors per-host routePreference', async () => {
  const f = setup();
  await f.start();
  const relayA = { id: 'host-a', urls: [main] };
  const relayB = { id: 'host-b', urls: [main], own: { url: 'https://b-own.example' } };
  const relayOwnOnly = { id: 'host-c', urls: ['https://c-own.example'] };
  await f.store.registerOwnRelays([relayA, relayB, relayOwnOnly]);
  await f.store.adoptHostRegions('host-a', f.message(f.answer, [{ id: 'hk', rtt: 15 }, { id: 'primary', rtt: 60 }]));

  // Auto returns null for all hosts.
  assert.equal(f.store.preferredRelayOriginForHost('host-a', relayA), null);
  assert.equal(f.store.preferredRelayOriginForHost('host-b', relayB), null);

  // Computer B's own relay matches B, NOT A (so A never freezes!).
  f.store.setPreference({ kind: 'own', origin: 'https://b-own.example' });
  assert.equal(f.store.preferredRelayOriginForHost('host-b', relayB), 'https://b-own.example');
  assert.equal(f.store.preferredRelayOriginForHost('host-a', relayA), null);

  // Official region 'sh' not in host-a's legs returns null for host-a, while 'hk' matches host-a and not own-only host-c.
  f.store.setPreference({ kind: 'official', id: 'sh' });
  assert.equal(f.store.preferredRelayOriginForHost('host-a', relayA), null);
  f.store.setPreference({ kind: 'official', id: 'hk' });
  assert.equal(f.store.preferredRelayOriginForHost('host-a', relayA), region('hk').origin);
  assert.equal(f.store.preferredRelayOriginForHost('host-c', relayOwnOnly), null);

  // Per-host routePreference overrides global preference cleanly.
  assert.equal(f.store.preferredRelayOriginForHost('host-b', relayB, 'own'), 'https://b-own.example');
  f.store.setPreference({ kind: 'own', origin: 'https://b-own.example' });
  assert.equal(f.store.preferredRelayOriginForHost('host-b', relayB, 'official'), null);
});

test('priority honors a healthy pick only when comparing an eligible relay of the same or lower tier', async () => {
  const f = setup();
  await f.start();
  const own = 'https://own.example';
  const relay = { id: 'host', urls: [main], own: { url: own },
    policy: { mode: 'priority', order: ['own:' + own, 'community'] } };
  await f.store.adoptHostRegions(relay.id, f.message(f.answer, [{ id: 'hk', rtt: 15 }, { id: 'primary', rtt: 60 }]));
  const preferred = current => f.store.preferredRelayOriginForHost(relay.id, relay, 'follow', current);
  const hk = region('hk').origin;
  assert.equal(preferred(main), null);
  f.store.setPreference({ kind: 'own', origin: own });
  assert.equal(preferred(main), null);
  f.store.setPreference({ kind: 'official', id: 'sh' });
  assert.equal(preferred(main), null);
  f.store.setPreference({ kind: 'official', id: 'hk' });
  assert.equal(preferred(), null);
  assert.equal(preferred(own), null);
  const cloudFirst = { ...relay, policy: { mode: 'priority', order: ['community', 'own:' + own] } };
  assert.equal(f.store.preferredRelayOriginForHost(relay.id, cloudFirst, 'follow', own), hk);
  assert.equal(preferred(hk), hk);
  assert.equal(preferred(main), hk);
  f.store.failed(hk);
  assert.equal(preferred(main), null);
  f.store.networkChanged();
  assert.equal(preferred(main), hk);
  f.store.noteDrain(hk);
  assert.equal(preferred(main), null);
});

test('automatic routing switches to the same eligible picked sponsor it dials first', async () => {
  const f = setup();
  const node = region('s-picked', { origin: 'https://203.0.113.44:7443', pin: 'pin-picked',
    group: 'community', operator: 'sponsor' });
  const sponsors = f.signed(2, [node]);
  f.verifySponsors = async () => null;
  f.answer = { ...f.answer, sponsors };
  let permitted = true;
  f.account.renewRelayToken = async () => {};
  f.account.nodeToken = id => permitted && id === node.id ? 'node-token' : null;
  await f.start();
  const relay = { id: 'host', urls: [main] };
  const other = { id: 'other', urls: [main] };
  for (const host of [relay, other]) {
    await f.store.adoptHostRegions(host.id, f.message(f.answer, [{ id: 'primary', rtt: 10 }]));
  }
  await f.store.adoptHostSponsors(relay.id, { type: 'relay.sponsors', list: sponsors,
    regions: [{ id: node.id, rtt: 150 }] });
  f.store.setPreference({ kind: 'official', id: node.id });
  const selected = (host = relay) => f.store.preferredRelayOriginForHost(host.id, host, 'follow', main);
  const first = f.store.resolveTargets(relay)[0];
  assert.equal(first.node, node.id);
  assert.equal(first.pin, node.pin);
  assert.equal(selected(), first.origin);
  assert.equal(f.store.preferredRelayOriginForHost(relay.id, relay, 'follow'), first.origin);
  assert.equal(f.store.matchesPreference(node.origin, relay), true);
  assert.equal(selected(other), null);
  permitted = false;
  assert.equal(selected(), null);
  permitted = true;
  f.store.failed(node.origin);
  assert.equal(selected(), null);
  f.store.networkChanged();
  assert.equal(selected(), node.origin);
  f.store.setOfficialOnly(true);
  assert.equal(selected(), null);
  f.store.setOfficialOnly(false);
  assert.equal(selected(), node.origin);
  f.store.noteDrain(node.origin);
  assert.equal(selected(), null);
});

test('priority accepts the picked premium sponsor only while that host can use it', async () => {
  const f = setup();
  const premium = region('s-prem', { origin: 'https://203.0.113.31:7443', pin: 'pin-s-prem',
    group: 'community', operator: 'sponsor', pool: 'premium', pro: true });
  const sponsors = f.signed(2, [premium]);
  f.verifySponsors = async () => null;
  f.account.nodeToken = id => id === premium.id ? 'node-token' : null;
  f.answer = { ...f.answer, sponsors };
  await f.start();
  const relay = { id: 'host', urls: [main], policy: { mode: 'priority', order: ['community'] } };
  await f.store.adoptHostRegions(relay.id, f.message(f.answer, [{ id: 'primary', rtt: 60 }]));
  f.store.setPreference({ kind: 'official', id: premium.id });
  const preferred = () => f.store.preferredRelayOriginForHost(relay.id, relay, 'follow', main);
  assert.equal(preferred(), null);
  await f.store.adoptHostSponsors(relay.id, { type: 'relay.sponsors', list: sponsors, regions: [{ id: premium.id, rtt: 120 }] });
  assert.ok(f.store.resolveTargets(relay).some(target => target.node === premium.id));
  assert.equal(preferred(), premium.origin);
  f.store.setOfficialOnly(true);
  assert.equal(preferred(), null);
});

test('cold-start QR pairing resolveTargets races top 3 fastest active official regions including pinned IPs alongside relay.urls and own', async () => {
  const f = setup();
  const cn1 = region('cn-1', { origin: 'https://203.0.113.10:34945', pin: 'pin-cn1' });
  const hk1 = region('hk-1');
  const sg1 = region('sg-1');
  const us1 = region('us-1');
  const primary = region('primary', { origin: main });
  f.answer = f.signed(1, [primary, us1, sg1, hk1, cn1]);
  const rttByOrigin = { [cn1.origin]: 12, [hk1.origin]: 25, [sg1.origin]: 40, [us1.origin]: 180, [main]: 210 };
  f.pinPing = async origin => rttByOrigin[origin] ?? 999;
  const baseRespond = f.respond;
  f.respond = async (url, opts) => {
    if (url.endsWith('/v1/ping')) {
      const origin = url.slice(0, -'/v1/ping'.length);
      f.pings.push(url);
      f.now += rttByOrigin[origin] ?? 999;
      return { responseCode: 200 };
    }
    return baseRespond(url, opts);
  };
  await f.start();
  const own = { url: 'https://own.example:7443', pin: 'own-pin' };
  const targets = f.store.resolveTargets({ id: 'new-pair-host', urls: [main], own }, { includeOfficial: true });
  const origins = targets.map(t => t.origin);
  // Top 3 fastest active regions (cn-1, hk-1, sg-1) are raced before slower main, and own has sendsToken: false.
  assert.deepEqual(origins.slice(0, 3), [cn1.origin, hk1.origin, sg1.origin]);
  assert.equal(origins.includes(us1.origin), false);
  assert.equal(origins.includes(main), true);
  assert.equal(origins.includes(own.url), true);
  assert.deepEqual(targets[0], { origin: cn1.origin, pin: 'pin-cn1', sendsToken: true, penaltyMs: 0 });
  assert.deepEqual(targets.find(t => t.origin === own.url), { origin: own.url, pin: 'own-pin', sendsToken: false, penaltyMs: 0 });
});

test('/v1/regions refresh falls back to cached active regional mirrors (including SPKI-pinned nodes) and verifies signatures', async () => {
  const f = setup();
  const cnPin = 'fixture-cn-pin';
  const cn = region('cn-1', { origin: 'https://47.77.214.74:34945', pin: cnPin });
  const hk = region('hk-1');
  const initial = f.signed(1, [cn, hk, region('primary', { origin: main })]);
  f.files.set('/cache/relay-regions.json', kit.serializeRegionCache({
    version: 1, signed: initial, serial: 1, etag: '"v1"',
  }));
  const updated = f.signed(2, [cn, hk, region('sg-1'), region('primary', { origin: main })]);
  const forged = { key: 'test', payload: 'unverified-forged', signature: 'AA' };
  // Main relay /v1 and /v1/regions are completely blocked; cn-1 returns forged, hk-1 returns valid serial 2.
  f.respond = async url => {
    if (url.startsWith(main)) {
      throw new Error('main blocked');
    }
    if (url === hk.origin + '/v1/regions') {
      return { responseCode: 200, result: JSON.stringify(updated) };
    }
    return { responseCode: 200 };
  };
  f.pinGet = async (origin, path, pin) => {
    if (origin === cn.origin && path === '/v1/regions' && pin === cnPin) {
      return { status: 200, body: JSON.stringify(forged), headers: {} };
    }
    return null;
  };
  await f.initialize();
  f.account.state.status = 'signedIn';
  await f.store.refreshList();
  assert.equal(f.pinnedGets.length, 1);
  assert.equal(f.pinnedGets[0].origin, cn.origin);
  assert.equal(f.pinnedGets[0].pin, cnPin);
  assert.equal(f.store.signedList().payload, updated.payload);
  assert.equal(f.snapshot().rows.some(r => r.id === 'sg-1'), true);

  // Also test pinned mirror directly delivering verified serial 3 when main and domain mirror fail.
  const serial3 = f.signed(3, [cn, region('bj-1', { origin: 'https://47.77.214.75:34945', pin: 'pin-bj' })]);
  f.respond = async () => { throw new Error('all domain relays blocked'); };
  f.pinGet = async (origin, path, pin) => origin === cn.origin && path === '/v1/regions' && pin === cnPin
    ? { status: 200, body: JSON.stringify(serial3), headers: {} }
    : null;
  await f.store.refreshList();
  assert.equal(f.store.signedList().payload, serial3.payload);
  // Measured fast pinned regional nodes come before blocked/unmeasured main in discoveryEndpoints().
  assert.deepEqual(f.store.discoveryEndpoints().map(e => [e.url, e.pin]), [
    [cn.origin, cnPin],
    ['https://47.77.214.75:34945', 'pin-bj'],
    [main, undefined],
  ]);
});

test('adoptHostRegions remembers full verified forwarded list, persists forwardedSigned, and survives restart with higher serial', async () => {
  const f = setup();
  const localHk = region('hk', { name: 'Hong Kong Old', names: { 'zh-CN': '旧香港' } });
  const localPin = region('local-ip', { origin: 'https://203.0.113.40:34945', pin: 'local-old-pin', name: 'Local Old' });
  f.answer = f.signed(1, [localHk, localPin, region('primary', { origin: main })]);
  await f.start();

  // Peer forwards serial 5 containing an updated name for hk AND a bare-IP node not present in message.regions.
  const peerHk = region('hk', { name: 'Hong Kong', names: { 'zh-CN': '香港' } });
  const peerIp = region('cn-sh', {
    origin: 'https://47.77.214.74:34945',
    pin: 'peer-sh-pin',
    name: 'Shanghai',
    names: { 'zh-CN': '上海' },
  });
  const peerExtraIp = region('cn-bj', {
    origin: 'https://47.77.214.75:34945',
    pin: 'peer-bj-pin',
    name: 'Beijing',
    names: { 'zh-CN': '北京' },
  });
  const forwarded = f.signed(5, [peerHk, peerIp, peerExtraIp]);
  // message.regions only contains cn-sh, NOT cn-bj or hk.
  await f.store.adoptHostRegions('host-a', f.message(forwarded, [{ id: 'cn-sh', rtt: 12 }]));

  // Full forwarded list is remembered: cn-bj is known with pin and localized name even outside message.regions.
  assert.equal(f.store.officialPinOf(peerIp.origin), 'peer-sh-pin');
  assert.equal(f.store.officialPinOf(peerExtraIp.origin), 'peer-bj-pin');
  assert.equal(f.store.regionName(peerExtraIp.origin, 'zh-cn'), '北京');
  // Higher-serial forwarded name overrides older local serial 1 name in both regionName and published rows.
  assert.equal(f.store.regionName(localHk.origin, 'zh-cn'), '香港');
  assert.equal(f.snapshot().rows.find(r => r.origin === localHk.origin).name, 'Hong Kong');
  assert.equal(f.snapshot().rows.find(r => r.origin === localHk.origin).names['zh-CN'], '香港');
  // Anti-rollback invariant: serial 1 local pin is suspended once serial floor rises to 5.
  assert.equal(f.store.officialPinOf(localPin.origin), null);

  // Cache persisted both local signed list and forwardedSigned, with stale etag cleared.
  const persistedText = f.files.get('/cache/relay-regions.json');
  const parsedCache = kit.parseRegionCache(persistedText);
  assert.equal(parsedCache.serial, 5);
  assert.equal(parsedCache.etag, null);
  assert.equal(parsedCache.signed.payload, f.answer.payload);
  assert.equal(parsedCache.forwardedSigned.length, 1);
  assert.equal(parsedCache.forwardedSigned[0].payload, forwarded.payload);

  // Restart with persisted cache: does NOT self-destruct; re-verifies signed & forwardedSigned, keeps pin & names,
  // enforces anti-rollback on serial 1 pin, and fetches without stale If-None-Match.
  const f2 = setup();
  f2.lists = new Map(f.lists);
  f2.files.set('/cache/relay-regions.json', persistedText);
  f2.answer = f2.signed(5, [peerHk, region('primary', { origin: main })]);
  await f2.initialize();
  assert.equal(f2.snapshot().loaded, true);
  assert.equal(f2.store.officialPinOf(peerIp.origin), 'peer-sh-pin');
  assert.equal(f2.store.officialPinOf(peerExtraIp.origin), 'peer-bj-pin');
  assert.equal(f2.store.officialPinOf(localPin.origin), null);
  assert.equal(f2.store.regionName(peerExtraIp.origin, 'zh-cn'), '北京');
  assert.equal(f2.store.regionName(localHk.origin, 'zh-cn'), '香港');
  assert.equal(f2.snapshot().rows.find(r => r.origin === localHk.origin).name, 'Hong Kong');

  // Same-serial geographically truncated local refresh preserves same-serial forwarded bare-IP nodes and pins.
  f2.account.state.status = 'signedIn';
  await f2.store.refreshList();
  assert.equal(f2.listRequests()[0].options.header['If-None-Match'], undefined);
  assert.equal(f2.store.officialPinOf(peerIp.origin), 'peer-sh-pin');
  assert.equal(f2.store.officialPinOf(peerExtraIp.origin), 'peer-bj-pin');
  assert.equal(f2.store.regionName(peerExtraIp.origin, 'zh-cn'), '北京');

  // A strictly newer serial local refresh revokes older serial 5 forwarded pins while keeping historical display names.
  f2.answer = f2.signed(6, [peerHk, region('primary', { origin: main })]);
  f2.etag = '"v6"';
  await f2.store.refreshList();
  assert.equal(f2.store.officialPinOf(peerIp.origin), null);
  assert.equal(f2.store.officialPinOf(peerExtraIp.origin), null);
  assert.equal(f2.store.regionName(peerExtraIp.origin, 'zh-cn'), '北京');
});

test('own-relay noteDrain deprioritizes locally without triggering official list refresh', async () => {
  const f = setup();
  await f.start();
  const own = { url: 'https://own.example:7443' };
  const relay = { id: 'host', urls: [main], own };
  await f.store.registerOwnRelays([relay]);
  const before = f.listRequests().length;
  f.now += kit.REGION_TIMING.retryGap + 1000;
  f.store.noteDrain(own.url, false);
  await turn();
  // Official list refresh must NOT fire for an own-relay drain.
  assert.equal(f.listRequests().length, before);
  assert.equal(f.store.resolveEndpoints(relay).at(-1), own.url);
  // Official drain DOES trigger a refresh after the retry gap.
  f.store.noteDrain(region('hk').origin, true);
  await turn();
  assert.equal(f.listRequests().length, before + 1);
});

test('ConnectionSettings reachLabel uses host.relayIsOwn and host-scoped ownOrigin instead of global ownRows', async () => {
  const f = setup();
  const bareIp = 'https://47.77.214.74:34945';
  const hostA = await relayHost(21, { own: { url: bareIp } });
  const hostB = await relayHost(22, { urls: [main] });
  await f.store.registerOwnRelays([hostA.relay, hostB.relay]);
  await f.identify([hostA.host, hostB.host]);
  const view = pageLogic(f.store);
  view.regions = {
    ...f.snapshot(),
    rows: [
      { id: 'cn-sh', origin: bareIp, name: 'Shanghai', names: { 'zh-CN': '上海' }, state: 'known', pinned: true, rtt: 14, measured: true },
    ],
  };

  // Host B connected via official bare-IP (relayIsOwn === false) is NEVER misclassified as Own relay even if Host A declared the same origin in ownRows.
  const officialHostB = {
    ...hostB.host,
    connection: 'relay',
    signal: 'connected',
    relayOrigin: bareIp,
    relayIsOwn: false,
    relayRegion: 'Shanghai',
  };
  assert.equal(view.reachLabel(officialHostB), 'Official · Shanghai');

  // Host A connected via its own relay (relayIsOwn === true) displays Own relay.
  const ownHostA = {
    ...hostA.host,
    connection: 'relay',
    signal: 'connected',
    relayOrigin: bareIp,
    relayIsOwn: true,
  };
  assert.equal(view.reachLabel(ownHostA), 'Own relay');
  assert.notEqual(view.hostKey(officialHostB), view.hostKey(ownHostA));
});

test('RelayRegionStore tracks 90s/15m failure cooldowns, 3-tier ordering, penaltyMs updates, and relay.prefer exclusion', async () => {
  const f = setup();
  const hk = region('hk-1');
  const sh = region('sh-1');
  const sg = region('sg-1');
  const primary = region('primary', { origin: main });
  f.answer = f.signed(1, [hk, sh, sg, primary]);
  const rttByOrigin = { [hk.origin]: 10, [sh.origin]: 20, [sg.origin]: 90, [main]: 120 };
  f.store.ping = async origin => rttByOrigin[origin] ?? null;
  await f.start();
  const hostId = 'host-stability';
  const relay = { id: hostId, urls: [main] };
  await f.store.adoptHostRegions(hostId, f.message(f.answer, [
    { id: 'hk-1', rtt: 10 }, // total 20 -> effective 7.0
    { id: 'sh-1', rtt: 20 }, // total 40 -> effective 14.0
    { id: 'sg-1', rtt: 30 }, // total 120 -> effective 42.0
    { id: 'primary', rtt: 20 }, // total 140 -> effective 49.0
  ]));

  assert.deepEqual(f.store.resolveEndpoints(relay), [hk.origin, sh.origin, sg.origin, main]);
  assert.deepEqual(f.store.preferredRegions(), ['hk-1', 'sh-1']);

  let stateChanges = 0;
  f.store.onStateChange = () => { stateChanges++; };

  // Manual choice prioritizes hk-1 while healthy.
  f.store.setPreference({ kind: 'official', id: 'hk-1' });
  assert.equal(f.store.preferredRelayOriginForHost(hostId, relay), hk.origin);
  assert.equal(f.store.resolveEndpoints(relay)[0], hk.origin);

  // Single failure on hk-1 activates 90s drop cooldown: moves behind healthy nodes (tier 1),
  // suspends manual preference & preferredRelayOriginForHost, but keeps hk-1 in relay.prefer.
  const changesBeforeFirst = stateChanges;
  f.store.failed(hk.origin);
  assert.equal(f.store.recentFailureCount(hk.origin), 1);
  assert.equal(f.store.isCoolingDown(hk.origin), true);
  assert.equal(f.store.isRepeatedFailureCoolingDown(hk.origin), false);
  assert.equal(f.store.preferredRelayOriginForHost(hostId, relay), null);
  assert.deepEqual(f.store.resolveEndpoints(relay), [sh.origin, sg.origin, main, hk.origin]);
  assert.deepEqual(f.store.preferredRegions(), ['hk-1', 'sh-1']);
  assert.equal(stateChanges, changesBeforeFirst);

  // Draining sh-1 places it behind cooling-down hk-1 (tier 2 > tier 1 > tier 0).
  f.store.noteDrain(sh.origin, true);
  assert.equal(f.store.isDrained(sh.origin), true);
  assert.deepEqual(f.store.resolveEndpoints(relay), [sg.origin, main, hk.origin, sh.origin]);

  // Second failure on hk-1 within 10m enters 15m repeated-failure cooldown, excludes hk-1 from
  // preferredRegions (even though user selected hk-1), and triggers onStateChange to push relay.prefer!
  f.now += 60000;
  const changesBeforeSecond = stateChanges;
  f.store.failed(hk.origin);
  assert.equal(f.store.recentFailureCount(hk.origin), 2);
  assert.equal(f.store.isRepeatedFailureCoolingDown(hk.origin), true);
  assert.deepEqual(f.store.preferredRegions(), ['sh-1', 'sg-1']);
  assert.ok(stateChanges > changesBeforeSecond, 'Entering repeated-failure cooldown must notify onStateChange');

  // 12m after second failure: 10m window expired (recentFailureCount === 0), 15m cooldown stays active.
  f.now += 12 * 60000;
  assert.equal(f.store.recentFailureCount(hk.origin), 0);
  assert.equal(f.store.isRepeatedFailureCoolingDown(hk.origin), true);
  assert.equal(f.store.isCoolingDown(hk.origin), true);
  assert.deepEqual(f.store.preferredRegions(), ['sh-1', 'sg-1']);

  // After 15m total (plus wall-clock jump check): hk-1 recovers in preferredRegions and ranking.
  f.wall -= 10 * 3600 * 1000;
  f.now += 3 * 60000;
  assert.equal(f.store.isRepeatedFailureCoolingDown(hk.origin), false);
  assert.equal(f.store.isCoolingDown(hk.origin), false);
  assert.deepEqual(f.store.preferredRegions(), ['hk-1', 'sh-1']);
  assert.equal(f.store.preferredRelayOriginForHost(hostId, relay), hk.origin);

  // Refreshing signed list with penaltyMs=200 on hk-1 pushes hk-1 behind healthy sh-1/sg-1/main,
  // propagates penaltyMs through regionPenalty(), hostLegs(), resolveTargets(), and preferredRegions().
  f.store.setPreference({ kind: 'auto' });
  const loadedHk = region('hk-1', { penaltyMs: 200 });
  f.answer = f.signed(2, [loadedHk, sh, sg, primary]);
  f.etag = '"v2"';
  await f.store.refreshList();
  assert.equal(f.store.regionPenalty(hk.origin), 200);
  assert.equal(f.store.regionPenalty('https://own.example'), 0);
  assert.equal(f.store.hostLegs(hostId).find(l => l.region.id === 'hk-1').region.penaltyMs, 200);
  assert.deepEqual(f.store.resolveEndpoints(relay), [sh.origin, sg.origin, main, hk.origin]);
  assert.equal(f.store.resolveTargets(relay).find(t => t.origin === hk.origin).penaltyMs, 200);
  assert.deepEqual(f.store.preferredRegions(), ['sh-1', 'sg-1']);

  // dialed(..., 'unreachable') records failure cooldown on the unreachable origin.
  assert.equal(f.store.isCoolingDown(sg.origin), false);
  f.store.dialed(sg.origin, 'unreachable');
  assert.equal(f.store.isCoolingDown(sg.origin), true);
  assert.equal(f.store.recentFailureCount(sg.origin), 1);
});

test('a network change forgets which relays failed and tells the hosts once', async () => {
  const f = setup();
  const hk = region('hk-1');
  const sh = region('sh-1');
  f.answer = f.signed(1, [hk, sh, region('primary', { origin: main })]);
  const rttByOrigin = { [hk.origin]: 10, [sh.origin]: 20, [main]: 120 };
  f.store.ping = async origin => rttByOrigin[origin] ?? null;
  await f.start();
  const relay = { id: 'host-network', urls: [main] };
  await f.store.adoptHostRegions(relay.id, f.message(f.answer, [
    { id: 'hk-1', rtt: 10 }, { id: 'sh-1', rtt: 20 }, { id: 'primary', rtt: 20 },
  ]));
  const order = f.store.resolveEndpoints(relay);
  const preferred = f.store.preferredRegions();
  assert.equal(order[0], hk.origin);

  // Twice, which holds it back for 15 minutes and leaves it out of relay.prefer.
  f.store.failed(hk.origin);
  f.store.failed(hk.origin);
  assert.equal(f.store.resolveEndpoints(relay).at(-1), hk.origin);
  assert.equal(f.store.preferredRegions().includes('hk-1'), false);

  let changes = 0;
  f.store.onStateChange = () => { changes++; };
  f.store.networkChanged();
  assert.deepEqual(f.store.resolveEndpoints(relay), order);
  assert.deepEqual(f.store.preferredRegions(), preferred);
  assert.equal(changes, 1);
  f.store.networkChanged();
  assert.equal(changes, 1);
});

// Use the same signed sponsor catalog and grants as Android and iOS.
const rd = JSON.parse(readFileSync(new URL('../../../../../src/shared/remote/rd-relay-vectors.json', import.meta.url)));
const encoded = body => Buffer.from(JSON.stringify(body)).toString('base64url');
const issued = JSON.parse(Buffer.from(rd.token.split('.')[1], 'base64url'));
const catalog = JSON.parse(Buffer.from(rd.sponsors.payload, 'base64url'));

function desktopFixture() {
  const f = setup();
  f.wall = rd.now;
  const initialize = f.initialize;
  f.initialize = async () => {
    await initialize();
    f.account.state = { status: 'signedIn', reading: { account: { id: 'alice' } } };
  };
  f.answer.sponsors = rd.sponsors;
  f.exchangeCount = 0;
  f.tokens = new Map([[rd.regionId, { token: rd.token, expiresAtMs: issued.e }]]);
  f.rotate = (changes = {}) => {
    const body = { ...issued, i: f.wall, e: f.wall + 3600000, ...changes };
    f.tokens.set(rd.regionId, { token: 'kr2.' + encoded(body) + '.' + rd.token.split('.')[2], expiresAtMs: body.e });
  };
  f.access = (a = 'alice', family = 'login') => {
    const e = f.wall + 3600000;
    const token = 'kr1.' + encoded({ a, f: family, e }) + '.' + Buffer.alloc(64).toString('base64url');
    return { token, expiresAtMs: e, nodeTokens: new Map(f.tokens) };
  };
  f.account.rdRelayToken = async () => { f.exchangeCount++; return f.access(); };
  f.account.relayToken = async () => ({ token: f.access().token, expiresAt: f.access().expiresAtMs });
  f.verifySponsors = async signed => kit.verifyRdSponsors(signed, main, { [rd.sponsors.key]: rd.regionKey });
  f.fakeCatalog = async (serial, change = {}) => {
    const signed = f.signed(serial, []);
    const valid = await kit.verifyRdSponsors(rd.sponsors, main, { [rd.sponsors.key]: rd.regionKey });
    const before = f.verifySponsors;
    f.verifySponsors = async value => value.payload !== signed.payload ? before(value) :
      { serial, origins: valid.origins, nodes: change === null ? [] : [{ ...valid.nodes[0], ...change }] };
    return signed;
  };
  return f;
}

test('RD grants require both verified lists from an authenticated main read, with a login-scoped ETag', async () => {
  const f = desktopFixture();
  await f.initialize();
  const grant = await f.store.rdGrant();
  assert.equal(grant?.token === rd.token, true);
  assert.equal(f.snapshot().rdNodes[0].id, rd.regionId);
  assert.ok(f.snapshot().rows.every(r => r.id !== rd.regionId));
  assert.equal(JSON.stringify(f.snapshot()).includes('kr2.'), false);
  assert.ok([...f.files.values()].every(v => !v.includes('kr2.') && !v.includes('kr1.')));
  assert.ok(f.listRequests().length);
  const first = f.listRequests().at(-1);
  assert.equal(first.url, main + '/v1/regions');
  assert.equal(first.options.header.Authorization === 'Bearer ' + f.access().token, true);
  assert.equal(first.options.maxRedirects, 0);
  assert.equal(first.options.header['If-None-Match'], undefined);
  assert.ok(await f.store.rdGrant(grant));
  assert.equal(f.listRequests().at(-1).options.header['If-None-Match'], f.etag);
  assert.equal(f.exchangeCount, 1);
  f.account.sessionGeneration++;
  f.store.accountChanged();
  assert.equal(f.store.isRdGrantCurrent(grant), false);
  await f.store.rdGrant();
  assert.equal(f.listRequests().at(-1).options.header['If-None-Match'], undefined);
});

for (const cause of ['missing', 'forged', 'ordinary signature', 'sponsor rollback', 'official conflict', 'generation',
  'pin', 'limit', 'etag mismatch']) {
  test('RD main refresh withdraws a grant on ' + cause, async () => {
    const f = desktopFixture();
    await f.initialize();
    const first = await f.store.rdGrant();
    assert.ok(first);
    let revoked = false;
    const stop = f.store.onRdChange(() => { if (!f.store.isRdGrantCurrent(first)) revoked = true; });
    f.etag = '"changed"';
    if (cause === 'missing') delete f.answer.sponsors;
    if (cause === 'forged') f.answer.sponsors = { ...rd.sponsors, signature: 'AA' };
    if (cause === 'ordinary signature') f.answer.payload = 'unverified';
    if (cause === 'sponsor rollback') f.answer.sponsors = await f.fakeCatalog(catalog.serial - 1);
    if (cause === 'official conflict') {
      f.answer = { ...f.signed(2, [region('official', { origin: first.node.origin })]), sponsors: rd.sponsors };
    }
    if (cause === 'generation') f.answer.sponsors = await f.fakeCatalog(catalog.serial + 1, { generation: 8 });
    if (cause === 'pin') f.answer.sponsors = await f.fakeCatalog(catalog.serial + 1, { pin: Buffer.alloc(32).toString('base64url') });
    if (cause === 'limit') f.answer.sponsors = await f.fakeCatalog(catalog.serial + 1, { maxStreams: 2 });
    if (cause === 'etag mismatch') {
      const regular = f.respond;
      f.respond = (url, opts) => url.endsWith('/regions') ? { responseCode: 304, header: { etag: '"different"' } } : regular(url, opts);
    }
    await f.store.refreshList();
    assert.equal(f.store.isRdGrantCurrent(first), false);
    assert.equal(revoked, true);
    stop();
  });
}

test('RD never takes grants from mirrors, a forwarded list or disk, even after an unavailable main', async () => {
  const f = desktopFixture();
  await f.initialize();
  const grant = await f.store.rdGrant();
  assert.ok(grant);
  const normal = f.respond;
  f.respond = (url, opts) => url === main + '/v1/regions' ? { responseCode: 503 } : normal(url, opts);
  assert.equal(await f.store.rdGrant(), null);
  assert.equal(f.store.isRdGrantCurrent(grant), true);
  const withdrawal = await f.fakeCatalog(catalog.serial + 1, null);
  await f.store.adoptHostSponsors('host', { type: 'relay.sponsors', list: withdrawal, regions: [] });
  assert.equal(f.store.isRdGrantCurrent(grant), false);
  assert.equal(f.store.isSponsorOrigin(grant.node.ordinary), true);
  assert.equal(f.store.isSponsorOrigin(grant.node.origin), true);
  const newList = await f.fakeCatalog(catalog.serial + 2);
  await f.store.adoptHostSponsors('host', { type: 'relay.sponsors', list: newList, regions: [] });
  assert.deepEqual(f.snapshot().rdNodes, []);
  f.answer.sponsors = newList;
  await f.store.refreshList();
  assert.ok(f.listRequests().some(req => req.url !== main + '/v1/regions'));
  assert.ok(f.listRequests().filter(req => req.url !== main + '/v1/regions')
    .every(req => !req.options.header.Authorization && !req.options.header['If-None-Match']));
  assert.equal(await f.store.rdGrant(), null);
  const next = desktopFixture();
  for (const [k, v] of f.files) next.files.set(k, v);
  for (const [k, v] of f.prefs) next.prefs.set(k, v);
  await next.initialize();
  assert.deepEqual(next.snapshot().rdNodes, []);
  assert.equal(next.store.isSponsorOrigin(grant.node.origin), true);
  assert.equal(await next.store.rdGrant(), null);
  assert.equal(next.listRequests()[0].options.header['If-None-Match'], undefined);
});

test('RD grants require the signed-in account, a main token and the same uninterrupted login', async () => {
  for (const cause of ['account', 'access', 'session', 'disabled', 'official-only']) {
    const f = desktopFixture();
    await f.initialize();
    const started = deferred();
    const gate = deferred();
    f.account.rdRelayToken = async () => { started.resolve(); return gate.promise; };
    const pending = f.store.rdGrant();
    await started.promise;
    const reply = f.access();
    if (cause === 'account') reply.token = f.access('bob').token;
    if (cause === 'access') reply.token = 'account';
    if (cause === 'session') f.account.sessionGeneration++;
    if (cause === 'disabled') f.store.setRelayOn(false);
    if (cause === 'official-only') f.store.setOfficialOnly(true);
    gate.resolve(reply);
    assert.equal(await pending, null, cause);
    assert.equal(f.listRequests().length, 0, cause);
  }
});

test('RD official-only and live host policy changes invalidate active and pending viewers', async () => {
  const f = desktopFixture();
  await f.initialize();
  const grant = await f.store.rdGrant();
  const relay = { id: 'host-rd', urls: [main], groups: ['community'] };
  assert.equal(f.store.allowsRdRelay('host', relay), true);
  let stopped = false;
  f.store.onRdChange(() => { if (!f.store.allowsRdRelay('host', relay)) stopped = true; });
  await f.store.adoptHostOwn(relay.id, { type: 'relay.own', own: null, groups: ['official'] });
  assert.equal(stopped, true);
  f.store.setOfficialOnly(true);
  assert.equal(f.store.isRdGrantCurrent(grant), false);
  assert.equal(await f.store.rdGrant(), null);
  assert.equal(f.snapshot().officialOnly, true);
  assert.deepEqual(f.snapshot().rdNodes, []);
  f.store.setOfficialOnly(false);
  assert.equal(f.store.isRdGrantCurrent(grant), false);
  assert.ok(await f.store.rdGrant());
  f.store.setRelayOn(false);
  assert.equal(await f.store.rdGrant(), null);
  assert.deepEqual(f.snapshot().rdNodes, []);
});

test('RD missing grants coalesce one retry per minute and reject an ordinary token', async () => {
  const f = desktopFixture();
  await f.initialize();
  f.tokens.clear();
  const missing = await Promise.all([f.store.rdGrant(), f.store.rdGrant()]);
  assert.deepEqual(missing, [null, null]);
  assert.equal(f.exchangeCount, 2);
  assert.equal(await f.store.rdGrant(), null);
  assert.equal(f.exchangeCount, 2);
  f.wall += 60001;
  f.tokens.set(rd.regionId, { token: rd.ordinary, expiresAtMs: issued.e });
  assert.equal(await f.store.rdGrant(), null);
  assert.equal(f.exchangeCount, 3);
});

test('RD scheduled renewal needs a later expiry, while rejected grants can rotate at the same expiry', async () => {
  const f = desktopFixture();
  await f.initialize();
  const first = await f.store.rdGrant();
  assert.ok(first);
  f.wall += 1;
  f.rotate({ e: issued.e });
  const rotations = await Promise.all([f.store.renewRdGrant(first, true), f.store.renewRdGrant(first, true)]);
  assert.ok(rotations[0] && rotations[0].token !== first.token);
  assert.equal(rotations[0].token === rotations[1].token, true);
  assert.equal(f.exchangeCount, 2);
  assert.equal(await f.store.renewRdGrant(rotations[0], true), null);
  assert.equal(await f.store.renewRdGrant(first, false), null);
  f.wall += 60001;
  f.rotate();
  const renewed = await f.store.renewRdGrant(rotations[0], false);
  assert.ok(renewed.expiresAtMs > rotations[0].expiresAtMs);
  assert.equal(f.store.isRdGrantCurrent(first), true);
  f.wall = first.expiresAtMs;
  assert.equal(f.store.isRdGrantCurrent(first), false);
  assert.equal(await f.store.renewRdGrant(first, true), null);
});

test('RD cannot renew across a family replacement or revive a withdrawn grant', async () => {
  const f = desktopFixture();
  await f.initialize();
  const first = await f.store.rdGrant();
  f.wall += 1000;
  f.rotate({ f: 'f'.repeat(32) });
  assert.equal(await f.store.renewRdGrant(first, false), null);
  assert.equal(f.store.isRdGrantCurrent(first), false);
  f.tokens.set(rd.regionId, { token: rd.token, expiresAtMs: issued.e });
  const next = await f.store.rdGrant();
  assert.ok(next);
  assert.equal(f.store.isRdGrantCurrent(first), false);
  f.account.rdRelayToken = async () => f.access('alice', 'replacement');
  f.wall += 60001;
  assert.equal(await f.store.renewRdGrant(next, false), null);
  assert.equal(f.store.isRdGrantCurrent(next), false);
});

test('RD permissions distinguish a local policy change from the end of a login', async () => {
  const f = desktopFixture();
  await f.initialize();
  const relay = { id: 'host-rd', urls: [main] };
  assert.equal(f.store.rdAccountCurrent('alice'), true);
  f.store.setHostRoutePreference('host', 'own');
  assert.equal(f.store.allowsRdRelay('host', relay), false);
  f.store.setHostRoutePreference('host', 'follow');
  assert.equal(f.store.allowsRdRelay('host', relay), true);
  f.store.setOfficialOnly(true);
  assert.equal(f.store.rdAccountCurrent('alice'), true);
  assert.equal(f.store.allowsRdRelay('host', relay), false);
  f.account.state.status = 'signedOut';
  assert.equal(f.store.rdAccountCurrent('alice'), false);
});

test('RD does not start a queued grant under a replacement login', async () => {
  const f = desktopFixture();
  await f.initialize();
  const pending = f.store.rdGrant();
  f.account.sessionGeneration++;
  assert.equal(await pending, null);
  assert.equal(f.exchangeCount, 0);
});

test('a withdrawn RD node must obtain a new grant before it can be used again', async () => {
  const f = desktopFixture();
  await f.initialize();
  const first = await f.store.rdGrant();
  assert.ok(first);
  const withdrawal = await f.fakeCatalog(catalog.serial + 1, null);
  await f.store.adoptHostSponsors('host', { type: 'relay.sponsors', list: withdrawal, regions: [] });
  assert.equal(f.store.isRdGrantCurrent(first), false);
  f.account.rdRelayToken = async () => null;
  f.answer.sponsors = await f.fakeCatalog(catalog.serial + 2);
  f.etag = '"re-added"';
  assert.equal(await f.store.rdGrant() === null, true);
  assert.equal(f.store.isRdGrantCurrent(first), false);
});

test('RD settings do not expose mutable destinations used for authenticated dialing', async () => {
  const f = desktopFixture();
  await f.initialize();
  const first = await f.store.rdGrant();
  const original = first.node.origin;
  f.snapshot().rdNodes[0].origin = 'https://192.0.2.1:45454';
  assert.equal(first.node.origin, original);
});

test('a transport failure cannot turn an unverifiable or unsolicited 304 into an RD grant', async () => {
  const f = desktopFixture();
  await f.initialize();
  f.respond = async () => ({ responseCode: 304, header: { ETag: '"fresh"' } });
  assert.equal(await f.store.rdGrant(), null);
  assert.deepEqual(f.snapshot().rdNodes, []);
});

test('an ordinary authenticated main read can display RD nodes but cannot issue credentials', async () => {
  const f = desktopFixture();
  await f.initialize();
  await f.store.refreshList();
  assert.equal(f.snapshot().rdNodes[0].id, rd.regionId);
  assert.equal(f.exchangeCount, 0);
  f.account.rdRelayToken = async () => null;
  assert.equal(await f.store.rdGrant(), null);
});

test('RD rejects an invalid main credential and revokes previously issued grants', async () => {
  const f = desktopFixture();
  await f.initialize();
  const first = await f.store.rdGrant();
  f.account.rdRelayToken = async () => f.access('someone-else');
  assert.equal(await f.store.renewRdGrant(first, true), null);
  assert.equal(f.store.isRdGrantCurrent(first), false);
});

test('RD main revalidation remains authenticated when the ordinary exchange is not cached', async () => {
  const f = desktopFixture();
  await f.initialize();
  const first = await f.store.rdGrant();
  assert.ok(first);
  f.account.scoped = false;
  f.etag = '"withdrawal"';
  delete f.answer.sponsors;
  await f.store.refreshList();
  assert.equal(f.listRequests().at(-1).options.header.Authorization === 'Bearer ' + f.access().token, true);
  assert.equal(f.store.isRdGrantCurrent(first), false);
});

test('RD settings omit nodes unavailable to this account after the dedicated exchange', async () => {
  const f = desktopFixture();
  f.answer.sponsors = rd.multiSponsors;
  await f.initialize();
  const first = await f.store.rdGrant();
  assert.deepEqual(f.snapshot().rdNodes.map(node => node.id), [first.node.id]);
});

test('a higher official serial forwarded by a host forces a new unconditioned RD main read', async () => {
  const f = desktopFixture();
  await f.initialize();
  const first = await f.store.rdGrant();
  const newer = f.signed(2, [region('eu')]);
  await f.store.adoptHostRegions('host', f.message(newer, []));
  f.answer = { ...newer, sponsors: rd.sponsors };
  assert.ok(await f.store.rdGrant(first));
  assert.equal(f.listRequests().at(-1).options.header['If-None-Match'], undefined);
});

for (const via of ['mirror', 'forwarded list']) {
  test('a newer official ' + via + ' withdraws conflicting RD routes and validators', async () => {
    const f = desktopFixture();
    await f.initialize();
    const first = await f.store.rdGrant();
    const newer = f.signed(2, [region('official', { origin: first.node.ordinary })]);
    f.answer = { ...newer, sponsors: rd.sponsors };
    if (via === 'mirror') {
      const normal = f.respond;
      f.respond = (url, opts) => url === main + '/v1/regions' ? { responseCode: 503 } : normal(url, opts);
      await f.store.refreshList();
      f.respond = normal;
    } else {
      await f.store.adoptHostRegions('host', f.message(newer, []));
    }
    assert.equal(f.store.isRdGrantCurrent(first), false);
    assert.equal(await f.store.rdGrant(), null);
    assert.equal(f.listRequests().at(-1).options.header['If-None-Match'], undefined);
  });
}

test('errors during ping or recording still release measuring state for official and own relays', async () => {
  const f = setup();
  const hk = region('hk');
  f.answer = f.signed(1, [hk]);
  await f.start();
  const own = { url: 'https://own-err.example:7443', pin: 'fixture-own-pin' };
  await f.store.registerOwnRelays([{ id: 'host-own', urls: [main], own }]);

  // 1. Throwing inside ping() must release measuring state in finally.
  const originalPing = f.store.ping.bind(f.store);
  let failOfficial = true;
  let failOwn = true;
  let officialAttempts = 0;
  let ownAttempts = 0;
  f.store.ping = async (origin, pin, signal) => {
    if (origin === hk.origin) {
      officialAttempts++;
      if (failOfficial) throw new Error('simulated ping error');
      return 31;
    }
    if (origin === own.url) {
      ownAttempts++;
      if (failOwn) throw new Error('simulated own ping error');
      return 19;
    }
    return originalPing(origin, pin, signal);
  };

  await f.store.measureAll();
  assert.equal(f.snapshot().measuring, false);
  assert.equal(officialAttempts, 1);
  assert.equal(ownAttempts, 1);

  failOfficial = false;
  failOwn = false;
  await f.store.measureAll();
  assert.equal(officialAttempts, 2, 'subsequent measureAll must not skip official node after ping error');
  assert.equal(ownAttempts, 2, 'subsequent measureAll must not skip own relay after ping error');
  assert.equal(f.snapshot().rows.find(r => r.id === 'hk').rtt, 31);
  assert.equal(f.snapshot().ownRows.find(r => r.origin === own.url).rtt, 19);

  // 2. Throwing while recording results (getUptime throws right after ping returns) must release state.
  let throwNextNow = false;
  f.store.ping = async origin => {
    if (origin === hk.origin) {
      officialAttempts++;
      if (officialAttempts === 3) {
        throwNextNow = true;
        return 44;
      }
      return 52;
    }
    return 19;
  };
  f.getUptime = () => {
    if (throwNextNow) {
      throwNextNow = false;
      throw new Error('simulated clock error while recording');
    }
    return f.now;
  };

  await f.store.measureAll();
  assert.equal(f.snapshot().measuring, false);
  await f.store.measureAll();
  assert.equal(officialAttempts, 4, 'subsequent measureAll must not skip official node after recording error');
  assert.equal(f.snapshot().rows.find(r => r.id === 'hk').rtt, 52);
});

test('cancelling or leaving page destroys in-flight HTTP pings and releases measuring for retry', async () => {
  const f = setup();
  const hk = region('hk');
  f.answer = f.signed(1, [hk]);
  await f.start();

  const gate = deferred();
  const respond = f.respond;
  let pingCalls = 0;
  let blockPing = true;
  f.respond = async (url, options) => {
    if (url.endsWith('/v1/ping')) {
      pingCalls++;
      if (blockPing) await gate.promise;
    }
    return respond(url, options);
  };

  const reqStart = f.httpRequests.length;
  const first = f.store.measureAll();
  await turn();
  await turn();
  assert.equal(f.snapshot().measuring, true);
  assert.ok(pingCalls >= 1);

  f.store.cancelMeasurements();
  await first;
  assert.equal(f.snapshot().measuring, false);
  assert.equal(f.httpRequests.slice(reqStart).some(req => req.destroyed), true);

  // Next measurement runs immediately even before the old gate resolves.
  blockPing = false;
  const beforeRetry = pingCalls;
  await f.store.measureAll();
  assert.ok(pingCalls > beforeRetry, 'subsequent measureAll must re-ping after cancelMeasurements');
  assert.equal(f.snapshot().measuring, false);

  gate.resolve();
  await turn();
  assert.match(page, /aboutToDisappear\(\)\s*:\s*void\s*\{[\s\S]*?relayRegions\.cancelMeasurements\(\)/);
});

test('network switch cancels in-flight measurements and old round finally cannot clobber new round', async () => {
  const f = setup();
  const hk = region('hk', { pin: 'fixture-pin' });
  f.answer = f.signed(1, [hk]);
  await f.start();

  const round1Gate = deferred();
  const round2Gate = deferred();
  let round1Signal = null;
  let round = 0;
  f.pinPing = async (_origin, _pin, _timeoutMs, signal) => {
    round++;
    if (round === 1) {
      round1Signal = signal ?? null;
      await round1Gate.promise;
      return 999;
    }
    await round2Gate.promise;
    return 24;
  };

  const first = f.store.measureAll();
  await turn();
  await turn();
  assert.equal(f.snapshot().measuring, true);

  // Network switch interrupts round 1.
  f.store.networkChanged();
  await first;
  assert.equal(f.snapshot().measuring, false);
  assert.equal(round1Signal?.aborted, true);

  // Immediately start round 2 while round 1's underlying promise is still unsettled.
  const second = f.store.measureAll();
  await turn();
  await turn();
  assert.equal(round, 2, 'round 2 must start probing immediately after network switch');
  assert.equal(f.snapshot().measuring, true);

  // Round 1 settles late: must NOT clear round 2 measuring state or write stale 999ms RTT.
  round1Gate.resolve();
  await turn();
  await turn();
  assert.equal(f.snapshot().measuring, true, 'stale round 1 completion must not clear round 2 measuring flag');
  assert.notEqual(f.snapshot().rows.find(r => r.id === 'hk').rtt, 999);

  // Duplicate call while round 2 is active must still see hk as in-flight (not cleared by round 1).
  const dup = f.store.measureAll();
  await turn();
  assert.equal(round, 2, 'round 1 cleanup must not remove round 2 in-flight token');

  round2Gate.resolve();
  await Promise.all([second, dup]);
  assert.equal(f.snapshot().measuring, false);
  assert.equal(f.snapshot().rows.find(r => r.id === 'hk').rtt, 24);
});

test('backgrounding mid-tick cancels active probes so returning to foreground re-measures cleanly', async () => {
  const f = setup();
  const hk = region('hk', { pin: 'fixture-pin' });
  f.answer = f.signed(1, [hk]);
  await f.start();

  f.now += kit.REGION_TIMING.measureEvery + 1000;
  const gate = deferred();
  let calls = 0;
  let block = true;
  f.pinPing = async () => {
    calls++;
    if (block) {
      await gate.promise;
      return 888;
    }
    return 33;
  };

  const tickRun = f.store.tick();
  await turn();
  await turn();
  assert.equal(calls, 1);
  assert.equal(f.snapshot().measuring, true);

  f.store.setForeground(false);
  await tickRun;
  assert.equal(f.snapshot().measuring, false);

  block = false;
  f.store.setForeground(true);
  await f.store.measureAll();
  assert.ok(calls >= 2, 'foreground retry must re-measure node after background cancellation');
  assert.equal(f.snapshot().rows.find(r => r.id === 'hk').rtt, 33);

  gate.resolve();
  await turn();
  assert.equal(f.snapshot().rows.find(r => r.id === 'hk').rtt, 33);
});

test('cancelling measureAll during refreshList stops stale probes and does not clear a newer run', async () => {
  const f = setup();
  const hk = region('hk', { pin: 'fixture-pin' });
  f.answer = f.signed(1, [hk]);
  await f.start();

  const listGate = deferred();
  const pingGate = deferred();
  const respond = f.respond;
  let blockList = true;
  f.respond = async (url, options) => {
    if (url.endsWith('/v1/regions') && blockList) {
      await listGate.promise;
    }
    return respond(url, options);
  };
  let pingCalls = 0;
  f.pinPing = async () => {
    pingCalls++;
    await pingGate.promise;
    return 17;
  };

  const first = f.store.measureAll();
  await turn();
  assert.equal(f.snapshot().measuring, true);

  // Cancel while refreshList() is still waiting.
  f.store.cancelMeasurements();
  await first;
  assert.equal(f.snapshot().measuring, false);

  // Start a new manual measurement while the old refreshList promise is still pending.
  blockList = false;
  const second = f.store.measureAll();
  await turn();
  assert.equal(f.snapshot().measuring, true);

  // Resolve the old list request; round 1 must NOT start extra probes or clear round 2's manualMeasurement.
  listGate.resolve();
  await turn();
  await turn();
  assert.equal(f.snapshot().measuring, true);

  pingGate.resolve();
  await second;
  assert.equal(f.snapshot().measuring, false);
  assert.equal(pingCalls, 1);
  assert.equal(f.snapshot().rows.find(r => r.id === 'hk').rtt, 17);
});

test('disabling official relay cancels official probes without losing own relay probes or leaving stuck state', async () => {
  const f = setup();
  const hk = region('hk', { pin: 'fixture-pin' });
  const own = { url: 'https://own-keep.example:7443', pin: 'fixture-own-pin' };
  f.answer = f.signed(1, [hk]);
  await f.start();
  await f.store.registerOwnRelays([{ id: 'host-keep', urls: [main], own }]);

  const officialGate = deferred();
  const ownGate = deferred();
  let officialCalls = 0;
  let ownCalls = 0;
  let blockOfficial = true;
  f.pinPing = async origin => {
    if (origin === hk.origin) {
      officialCalls++;
      if (blockOfficial) {
        await officialGate.promise;
        return 777;
      }
      return 29;
    }
    ownCalls++;
    await ownGate.promise;
    return 11;
  };

  const p1 = f.store.measureAll();
  await turn();
  await turn();
  assert.equal(officialCalls, 1);

  // Turning official relay off cancels official probing cleanly; own relay still measures.
  f.store.setRelayOn(false);
  await turn();
  await turn();
  assert.equal(ownCalls, 1);
  ownGate.resolve();
  await p1;
  assert.equal(f.snapshot().ownRows.find(r => r.origin === own.url).rtt, 11);
  assert.notEqual(f.snapshot().rows.find(r => r.id === 'hk').rtt, 777);

  // Turning official relay back on must measure hk without skipping it.
  blockOfficial = false;
  f.store.setRelayOn(true);
  await f.store.measureAll();
  assert.ok(officialCalls >= 2, 're-enabling official relay must re-measure hk');
  assert.equal(f.snapshot().rows.find(r => r.id === 'hk').rtt, 29);
  officialGate.resolve();
  await turn();
});

test('signing out mid-probe and errors in adoptHostRegions or adoptHostOwn still release measuring state', async () => {
  const f = setup();
  const hk = region('hk', { pin: 'fixture-pin' });
  const peer = region('peer', { pin: 'fixture-peer-pin' });
  f.answer = f.signed(1, [hk]);
  await f.start();

  // 1. Sign-out via accountChanged() cancels official probe without sticking.
  const signOutGate = deferred();
  let hkCalls = 0;
  let blockHk = true;
  f.pinPing = async origin => {
    if (origin === hk.origin) {
      hkCalls++;
      if (blockHk) {
        await signOutGate.promise;
        return 666;
      }
      return 21;
    }
    return 14;
  };

  const pending = f.store.measureAll();
  await turn();
  await turn();
  assert.equal(hkCalls, 1);

  f.account.state.status = 'signedOut';
  f.account.sessionGeneration++;
  f.store.accountChanged();
  await pending;
  assert.equal(f.snapshot().measuring, false);

  blockHk = false;
  f.account.state.status = 'signedIn';
  f.account.sessionGeneration++;
  f.store.accountChanged();
  await f.store.measureAll();
  assert.ok(hkCalls >= 2, 'signing back in must re-measure hk cleanly');
  assert.equal(f.snapshot().rows.find(r => r.id === 'hk').rtt, 21);
  signOutGate.resolve();
  await turn();

  // 2. Error during adoptHostRegions() and adoptHostOwn() still releases measuring state for retries.
  let failPeer = true;
  let failPushedOwn = true;
  let peerCalls = 0;
  let pushedOwnCalls = 0;
  const pushedOwn = {
    url: 'https://pushed-err.example:7443',
    pin: kit.encodeBase64Url(new Uint8Array(32).fill(7)),
    rtt: 5,
  };
  f.store.ping = async origin => {
    if (origin === peer.origin) {
      peerCalls++;
      if (failPeer) throw new Error('peer ping error');
      return 16;
    }
    if (origin === pushedOwn.url) {
      pushedOwnCalls++;
      if (failPushedOwn) throw new Error('pushed own ping error');
      return 9;
    }
    return 21;
  };

  const forwarded = f.signed(2, [peer]);
  await f.store.adoptHostRegions('host-peer', f.message(forwarded, [{ id: 'peer', rtt: 4 }]));
  await f.store.adoptHostOwn('host-peer', { type: 'relay.own', own: pushedOwn });
  assert.equal(peerCalls, 1);
  assert.equal(pushedOwnCalls, 1);
  assert.equal(f.snapshot().measuring, false);

  failPeer = false;
  failPushedOwn = false;
  await f.store.adoptHostRegions('host-peer', f.message(forwarded, [{ id: 'peer', rtt: 4 }]));
  await f.store.adoptHostOwn('host-peer', { type: 'relay.own', own: pushedOwn });
  assert.equal(peerCalls, 2, 'subsequent adoptHostRegions must not skip peer after ping error');
  assert.equal(pushedOwnCalls, 2, 'subsequent adoptHostOwn must not skip own relay after ping error');
  assert.equal(f.store.rttForOrigin(peer.origin), 16);
  assert.equal(f.store.rttForOrigin(pushedOwn.url), 9);
});

test('measureScheduler canMeasure gate excludes legacy paid nodes directly and after mid-flight group change', async () => {
  const f = setup();
  const paid = region('hk-pro', { group: 'official', pin: 'fixture-paid-pin' });
  const shifting = region('sg-shift', { group: 'community', pin: 'fixture-shift-pin' });
  f.answer = f.signed(1, [paid, shifting, region('primary', { origin: main })]);
  await f.start();
  assert.equal(f.pings.includes(paid.origin), false);

  // Direct scheduler entry for a disallowed paid origin must neither probe nor leave measuring stuck.
  const pingsBefore = f.pings.length;
  await f.store.measureOrigins([paid.origin], true);
  assert.equal(f.pings.length, pingsBefore);
  assert.equal(f.pings.includes(paid.origin), false);
  assert.equal(f.snapshot().measuring, false);

  // If a community node is reclassified to legacy paid mid-probe, recordMeasurement drops its RTT cleanly.
  const gate = deferred();
  f.pinPing = async origin => {
    if (origin === shifting.origin) {
      await gate.promise;
      return 11;
    }
    return 25;
  };
  const running = f.store.measureOrigins([shifting.origin], true);
  await turn();
  assert.equal(f.snapshot().measuring, true);

  f.answer = f.signed(2, [
    paid,
    region('sg-shift', { group: 'official', pin: 'fixture-shift-pin' }),
    region('primary', { origin: main }),
  ]);
  f.etag = '"v2"';
  const refresh = f.store.refreshList();
  await turn();
  await turn();
  assert.equal(f.store.serial, 2);

  gate.resolve();
  await Promise.all([running, refresh]);
  assert.equal(f.snapshot().measuring, false);
  assert.notEqual(f.store.rttForOrigin(shifting.origin), 11);
});

test('RelayRegionStore verifies signed Pro sponsor pools, isolates mirrors and host catalogs, and clears pool on sign-out', async () => {
  const f = setup();
  const crypto = kit.currentCryptoPrimitives();
  const pair = await crypto.generateEd25519KeyPair();
  const testKeys = { test: kit.encodeBase64Url(pair.publicKey) };
  const pin = kit.encodeBase64Url(new Uint8Array(32).fill(5));
  const encode = body => kit.encodeBase64Url(kit.utf8Encode(JSON.stringify(body)));
  const signSponsors = async (serial, entries) => {
    const payload = encode({
      v: 1,
      serial,
      issuedAt: 1763300000000,
      regions: entries.map(e => ({
        id: e.id,
        name: e.id,
        url: e.origin,
        pin,
        state: 'active',
        group: 'community',
        operator: 'sponsor',
        ...(e.pool !== undefined ? { pool: e.pool } : {}),
        ...(e.pro !== undefined ? { pro: e.pro } : {}),
      })),
    });
    const signature = kit.encodeBase64Url(
      await crypto.ed25519Sign(pair.seed, kit.utf8Encode(kit.SPONSOR_LIST_CONTEXT + payload)),
    );
    return { key: 'test', payload, signature };
  };

  const baseVerify = f.verify;
  f.verifySponsors = async signed => kit.verifyRdSponsors(signed, main, testKeys);
  f.verify = async (signed, mainArg, _keysArg, kindArg) => {
    if (kindArg === 'sponsors') {
      return kit.verifySignedRegionList(signed, mainArg, testKeys, 'sponsors');
    }
    return baseVerify(signed);
  };

  const premOrigin = 'https://203.0.113.31:7443';
  const ordOrigin = 'https://203.0.113.32:7443';
  const proSponsors = await signSponsors(10, [
    { id: 's-prem', origin: premOrigin, pool: 'premium', pro: true },
    { id: 's-ord', origin: ordOrigin, pool: 'sponsor', pro: true },
  ]);
  f.answer = { ...f.signed(1, [region('hk'), region('primary', { origin: main })]), sponsors: proSponsors };
  await f.start();
  assert.deepEqual(f.snapshot().sponsorRows.map(row => row.id), ['s-prem', 's-ord']);
  assert.ok(f.snapshot().sponsorRows.every(row => typeof row.rtt === 'number'));
  assert.doesNotMatch(readFileSync(new URL('../main/ets/state/RelayRegionStore.ets', import.meta.url), 'utf8'), /sponsor\?: boolean/);
  assert.ok(f.snapshot().rows.every(row => !['s-prem', 's-ord'].includes(row.id)));

  // Authenticated main request carries Bearer relay token and adopts Pro pools.
  assert.equal(f.listRequests()[0].options.header.Authorization, 'Bearer fixture-relay-token');
  assert.equal(f.store.proPool(premOrigin), 'premium');
  assert.equal(f.store.proPool(ordOrigin), 'sponsor');
  assert.equal(f.store.isSponsorOrigin(premOrigin), true);
  assert.equal(f.store.proPool(main), undefined);

  // Tampered sponsor signature is rejected whole while valid official catalog still updates.
  const tamperedSponsors = {
    ...proSponsors,
    signature: (proSponsors.signature[0] === 'A' ? 'B' : 'A') + proSponsors.signature.slice(1),
  };
  f.answer = { ...f.signed(2, [region('sh'), region('primary', { origin: main })]), sponsors: tamperedSponsors };
  f.etag = '"v2"';
  await f.store.refreshList();
  assert.equal(f.store.signedList().payload, f.answer.payload);
  assert.equal(f.store.verifiedSponsorList().serial, 10);
  // ETag was not kept after a bad sponsors payload so the next read re-fetches cleanly.
  assert.equal(f.store.etag, null);

  // Host-forwarded relay.sponsors with another plan at the same serial never overrides local proPool.
  const otherPlanSponsors = await signSponsors(10, [
    { id: 's-prem', origin: premOrigin, pool: 'sponsor', pro: true },
    { id: 's-ord', origin: ordOrigin, pool: 'premium', pro: true },
  ]);
  await f.store.adoptHostSponsors('host', { type: 'relay.sponsors', list: otherPlanSponsors, regions: [] });
  assert.equal(f.store.proPool(premOrigin), 'premium');
  assert.equal(f.store.proPool(ordOrigin), 'sponsor');

  // Sign-out / account change drops proPool without losing sponsor nodes and clears ETag.
  f.account.sessionGeneration++;
  f.account.state.status = 'signedOut';
  f.store.accountChanged();
  assert.equal(f.store.proPool(premOrigin), undefined);
  assert.equal(f.store.proPool(ordOrigin), undefined);
  assert.equal(f.store.verifiedSponsorList().regions.length, 2);
  assert.deepEqual(f.snapshot().sponsorRows, []);

  // Mirror fallback (unauthenticated) strips proPool and never sends Authorization.
  f.account.state.status = 'signedIn';
  const mirrorSponsors = await signSponsors(11, [
    { id: 's-prem', origin: premOrigin, pool: 'premium', pro: true },
    { id: 's-ord', origin: ordOrigin, pool: 'sponsor', pro: true },
  ]);
  f.answer = { ...f.signed(3, [region('sh'), region('primary', { origin: main })]), sponsors: mirrorSponsors };
  const normalRespond = f.respond;
  f.respond = async (url, opts) => url === main + '/v1/regions'
    ? { responseCode: 503 }
    : normalRespond(url, opts);
  await f.store.refreshList();
  f.respond = normalRespond;
  const mirrorReq = f.listRequests().at(-1);
  assert.notEqual(mirrorReq.url, main + '/v1/regions');
  assert.equal(mirrorReq.options.header.Authorization, undefined);
  assert.equal(f.store.verifiedSponsorList().serial, 11);
  assert.equal(f.store.proPool(premOrigin), undefined);
  assert.equal(f.store.proPool(ordOrigin), undefined);

  // Non-Pro catalog (pro: false) leaves proPool undefined even from authenticated main.
  const freeSponsors = await signSponsors(12, [
    { id: 's-prem', origin: premOrigin, pool: 'premium', pro: false },
    { id: 's-ord', origin: ordOrigin, pool: 'sponsor', pro: false },
  ]);
  f.answer = { ...f.signed(4, [region('sh'), region('primary', { origin: main })]), sponsors: freeSponsors };
  f.etag = '"v4"';
  await f.store.refreshList();
  assert.equal(f.store.verifiedSponsorList().serial, 12);
  // Legacy catalog without a sponsors field continues working unchanged.
  f.answer = f.signed(5, [region('sh'), region('primary', { origin: main })]);
  f.etag = '"v5"';
  await f.store.refreshList();
  assert.equal(f.store.signedList().payload, f.answer.payload);
  assert.equal(f.store.proPool(premOrigin), undefined);
  f.store.setPreference({ kind: 'official', id: 'sh' });
  const pickedTarget = f.store.resolveTargets({ id: 'host-picked', urls: [main, region('sh').origin] })
    .find(t => t.origin === region('sh').origin);
  assert.equal(pickedTarget?.isPicked, true);
});

test('relay.prefer-sponsor carries the leg to each sponsor node, unless the user chose one', async () => {
  const f = setup();
  const node = (id, ip, overrides = {}) => region(id, {
    origin: `https://203.0.113.${ip}:7443`, pin: `pin-${id}`, group: 'community', operator: 'sponsor', ...overrides,
  });
  const [near, down, far] = [node('s-near', 1), node('s-down', 2), node('s-far', 3)];
  const times = { [near.origin]: 10, [down.origin]: null, [far.origin]: 90 };
  f.verifySponsors = async () => null;
  const official = f.answer;
  const sponsors = f.signed(5, [near, down, far, node('s-probe', 4, { state: 'probe' })]);
  f.answer = { ...official, sponsors };
  const pins = new Map();
  f.pinPing = async (origin, pin) => { pins.set(origin, pin); return times[origin]; };
  const said = () => JSON.parse(f.store.preferSponsorMessage());
  await f.initialize();
  assert.equal(f.store.preferSponsorMessage(), null);
  f.account.state.status = 'signedIn';
  await f.store.tick();

  // Each is timed through the pin its signed entry gives.
  assert.deepEqual([...pins], [near, down, far].map(({ origin, pin }) => [origin, pin]));
  const all = [{ id: near.id, rtt: 10 }, { id: down.id, rtt: null }, { id: far.id, rtt: 90 }];
  assert.deepEqual(said(), { type: 'relay.prefer-sponsor', regions: [near.id, far.id], list: sponsors, rtts: all });
  // A sponsor node stays apart from the official ones.
  assert.equal(f.store.isOfficialOrigin(near.origin), false);
  assert.equal(f.store.officialPinOf(near.origin), null);

  // One that keeps failing is not to be used, though it answers, and the hosts hear of it at once.
  let published = 0;
  f.store.onStateChange = () => { published += 1; };
  for (let i = 0; i < 2; i++) f.store.failed(near.origin);
  assert.ok(published > 0);
  assert.deepEqual(said().rtts[0], { id: near.id, rtt: null });
  // With none left to use instead, it is again.
  for (let i = 0; i < 2; i++) f.store.failed(far.origin);
  assert.deepEqual(said().rtts, all);
  f.store.networkChanged();

  // The user's choice holds by its place in `regions`, as every host reads it.
  f.store.setPreference({ kind: 'official', id: far.id });
  assert.deepEqual(said().regions, [far.id, near.id]);
  assert.equal('rtts' in said(), false);
  f.store.setPreference({ kind: 'official', id: 'hk' });
  assert.deepEqual(said().rtts, all);

  // A node listed since is left out until it is timed.
  const added = node('s-new', 5);
  f.answer = { ...official, sponsors: f.signed(6, [near, added]) };
  f.etag = '"newer"';
  await f.store.refreshList();
  assert.deepEqual(said().rtts, [{ id: near.id, rtt: 10 }]);

  f.store.setOfficialOnly(true);
  assert.equal(f.store.preferSponsorMessage(), null);
  pins.clear();
  await f.store.measureAll();
  assert.equal(pins.size, 0);
});

test('only the last approved server, account, node, generation and pin survive a restart', async () => {
  const f = desktopFixture();
  await f.initialize();
  f.store.accountChanged();
  const { node } = await f.store.rdGrant();
  const consent = (change = {}, id = 'alice') => f.store.rdApproval(id, { ...node, ...change });
  const first = await consent();
  assert.equal(first.approved(), false);
  first.remember();
  assert.equal((await consent({ name: 'New name' })).approved(), true);
  for (const edit of [{ id: 'elsewhere' }, { generation: node.generation + 1 }, { pin: 'other' }]) {
    assert.equal((await consent(edit)).approved(), false);
  }
  assert.equal((await consent({}, 'bob')).approved(), false);
  f.scope = 'elsewhere';
  assert.equal((await consent()).approved(), false);
  f.scope = '';
  const other = await consent({ id: 'second' });
  other.remember();
  assert.equal(first.approved(), false);
  first.remember();
  const next = desktopFixture();
  next.prefs = new Map(f.prefs);
  await next.initialize();
  assert.equal((await next.store.rdApproval('alice', node)).approved(), true);
  const saved = f.prefs.get('rdApproval');
  assert.match(saved, /^[a-f0-9]{64}$/);
  f.account.sessionGeneration++;
  f.account.state = { status: 'signedOut' };
  f.store.accountChanged();
  first.remember();
  f.account.state = { status: 'signedIn', reading: { account: { id: 'alice' } } };
  f.store.accountChanged();
  assert.equal((await consent()).approved(), false);
});

async function multiDesktop() {
  const f = desktopFixture();
  f.answer.sponsors = rd.multiSponsors;
  const { nodes } = await f.verifySponsors(rd.multiSponsors);
  for (const node of nodes) {
    const body = { ...issued, n: node.id, rd: node.generation };
    f.tokens.set(node.id, { token: 'kr2.' + encoded(body) + '.' + rd.token.split('.')[2], expiresAtMs: body.e });
  }
  await f.initialize();
  return { f, nodes };
}

test('RD preference applies only to new pictures with usable grants', async () => {
  const { f, nodes } = await multiDesktop();
  const first = await f.store.rdGrant();
  const other = nodes.find(n => n.id !== first.node.id);
  f.store.setPreference({ kind: 'official', id: other.id });
  const chosen = await f.store.rdGrant();
  assert.equal(chosen.node.id, other.id, 'use the available preference');
  assert.equal((await f.store.rdGrant(undefined, first.node)).node.id, first.node.id, 'reconnect');
  assert.equal((await f.store.rdGrant(first)).node.id, first.node.id, 'confirm preparation');
  f.store.setPreference({ kind: 'official', id: 'missing' });
  assert.equal((await f.store.rdGrant()).node.id, first.node.id);
  f.store.setPreference({ kind: 'auto' });
  assert.equal((await f.store.rdGrant()).node.id, first.node.id);

  f.store.setPreference({ kind: 'official', id: first.node.id });
  f.wall += 60001;
  f.rotate();
  const renewed = await f.store.renewRdGrant(chosen, false);
  assert.equal(renewed.node.id, rd.regionId, 'renew the prepared node');
  f.wall += 60001;
  f.tokens.delete(first.node.id);
  f.rotate();
  assert.ok(await f.store.renewRdGrant(renewed, false));
  assert.equal((await f.store.rdGrant()).node.id, rd.regionId, 'skip an unusable preference');
});

test('the ordinary catalog alone cannot make a desktop node selectable after backgrounding', async () => {
  const { f } = await multiDesktop();
  const first = await f.store.rdGrant();
  f.store.setForeground(false);
  assert.equal(f.store.isRdGrantCurrent(first), false);
  f.store.setForeground(true);
  await f.store.refreshList();
  assert.ok(f.snapshot().rdNodes.some(node => node.id === first.node.id));
  assert.deepEqual(f.store.desktopNodes(), [], 'a catalog entry is not a desktop grant');
  assert.equal(await f.store.confirmDesktopSwitch(first.node, () => true, assert.fail), undefined);
  await f.store.refreshDesktopNodes(first.node);
  const choices = f.store.desktopNodes();
  assert.ok(choices.some(node => node.id === first.node.id));
  assert.equal(f.exchangeCount, 2);
  const approved = await f.store.confirmDesktopSwitch(first.node, () => true, async () => true);
  assert.equal(approved.node.id, first.node.id);
  assert.notEqual(approved.authorization, first.authorization);
});

test('restoring desktop choices cannot substitute another grant for a withdrawn node', async () => {
  const { f } = await multiDesktop();
  const first = await f.store.rdGrant();
  f.store.setForeground(false);
  f.tokens.delete(first.node.id);
  f.store.setForeground(true);
  await f.store.refreshDesktopNodes(first.node);
  const choices = f.store.desktopNodes();
  assert.equal(choices.length, 1);
  assert.notEqual(choices[0].id, first.node.id);
  assert.equal(await f.store.confirmDesktopSwitch(first.node, () => true, assert.fail), undefined);
});

test('desktop choices stay ranked and vanish at sign-out, policy denial or grant expiry', async () => {
  for (const reason of ['sign-out', 'policy', 'expiry']) {
    const { f, nodes } = await multiDesktop();
    const first = await f.store.rdGrant();
    const other = nodes.find(n => n.id !== first.node.id);
    f.store.setPreference({ kind: 'official', id: other.id });
    assert.deepEqual(f.store.desktopNodes().map(n => n.id), [first.node.id, other.id]);
    if (reason === 'policy') f.store.setOfficialOnly(true);
    if (reason === 'expiry') f.wall = issued.e;
    if (reason === 'sign-out') f.account.state = { status: 'signedOut' };
    assert.deepEqual(f.store.desktopNodes(), [], reason);
  }
});

test('a desktop switch asks again and binds consent to the current account, policy and grant', async () => {
  const { f } = await multiDesktop();
  const { node, authorization } = await f.store.rdGrant();
  const approval = await f.store.rdApproval('alice', node);
  const confirm = (ask, allowed = () => true) => f.store.confirmDesktopSwitch(node, allowed, ask);
  const answer = Promise.withResolvers();
  const pending = confirm(() => answer.promise);
  await turn();
  assert.equal(approval.approved(), false);
  answer.resolve(false);
  assert.equal(await pending, undefined);
  assert.equal(approval.approved(), false);
  let current = true;
  assert.equal(await confirm(async () => { current = false; return true; }, () => current), undefined);
  assert.equal(approval.approved(), false);
  assert.deepEqual(await confirm(async () => true), { node, authorization });
  assert.equal(approval.approved(), true);
  assert.equal(await confirm(async () => false), undefined, 'a remembered approval cannot skip a switch prompt');
  assert.equal(await f.store.confirmDesktopSwitch({ ...node, pin: 'changed' }, () => true, assert.fail), undefined);
  assert.equal(await confirm(async () => { f.store.setOfficialOnly(true); return true; }), undefined);
  assert.equal(await confirm(assert.fail), undefined);
});

test('a returning desktop prefers its last node only while it still has a matching grant', async () => {
  const { f, nodes } = await multiDesktop();
  const first = await f.store.rdGrant();
  const other = nodes.find(n => n.id !== first.node.id);
  assert.equal((await f.store.rdGrant(undefined, other)).node.id, other.id, 'use the last node');
  for (const change of [{ generation: other.generation + 1 }, { pin: 'different' }]) {
    assert.equal((await f.store.rdGrant(undefined, { ...other, ...change })).node.id, first.node.id);
  }
});

async function coldStore() {
  const reading = { account: { id: 'account', email: 'test@example.invalid' }, subscription: { status: 'active' } };
  const vault = { read: () => JSON.stringify({ refreshToken: 'refresh', pending: null, reading }), write() {} };
  const now = () => f.wall;
  const service = new kit.AccountService({
    async request(path) {
      if (path === '/api/oauth/token') {
        return { status: 200, body: JSON.stringify({ access_token: 'access', refresh_token: 'next', expires_in: 7200 }) };
      }
      assert.equal(path, '/api/v1/relay/token');
      if (f.exchange) return f.exchange();
      return { status: 200, body: JSON.stringify({ token: 'held', expiresAt: now() + 3600000 }) };
    },
  }, now);
  const session = new kit.AccountSession(service, vault, {}, () => {}, now);
  const f = setup(session);
  await f.initialize();
  assert.ok(session.initialize());
  await f.store.tick();
  f.now += kit.REGION_TIMING.check;
  f.wall += 3300000;
  f.features = deferred();
  f.respond = () => f.features.promise;
  f.renewal = deferred();
  f.exchanges = 0;
  f.exchange = () => { f.exchanges++; return f.renewal.promise; };
  return f;
}

test('a cached region joins on the first round while features and renewal are silent', async () => {
  const f = await coldStore();
  const near = region('hk').origin;
  f.store.setPreference({ kind: 'official', id: 'hk' });
  const key = await kit.currentCryptoPrimitives().generateX25519KeyPair();
  const id = kit.encodeBase64Url(key.publicKey);
  const calls = [];
  const link = new kit.HostConnection({
    async dialRelay(origin, _id, token) {
      calls.push([origin, token === 'held']);
      throw new kit.HostClosedError('offline');
    },
  }, {
    isOfficialRelayAllowed: () => true,
    prepareRelayToken: refused => f.store.token(refused),
    relayCredentialCheck: token => f.store.relayCredentialCheck(token),
    resolveRelayTargets: (relay, opts) => f.store.resolveTargets(relay, opts),
  }, { onDisconnect() {}, onReceive() {}, onVerificationCode() {} });
  const pending = link.connect({ id, hostKey: id, addresses: [], relay: { id, urls: [main] }, lastRelay: near }, key)
    .catch(error => error);
  await turn();
  assert.equal(calls.length > 0, true, 'cached region waited for /v1');
  assert.deepEqual(calls[0], [near, true]);
  assert.equal((await pending).reason, 'offline');
  assert.equal(f.requests.at(-1).url, main + '/v1');
  const before = f.snapshots.length;
  assert.ok((await Promise.all([f.store.token(), f.store.mainCredential()])).every(token => token === 'held'));
  assert.equal(f.exchanges, 1);
  f.renewal.resolve({ status: 200, body: JSON.stringify({ token: 'renewed', expiresAt: f.wall + 3600000 }) });
  await turn();
  assert.ok(await f.store.token() === 'renewed');
  assert.equal(f.snapshots.length, before + 1);
  assert.equal(f.store.etag, null);
  assert.ok(f.store.needsSponsorPoolRefresh);
});

test('a verified list lets main and regional dials exchange before feature discovery', async () => {
  const f = setup();
  await f.start();
  f.account.scoped = false;
  f.store.relayTokensFeature = null;
  f.store.featuresAt = null;
  f.respond = () => deferred().promise;
  void f.store.mainCredential();
  void f.store.token();
  await turn();
  assert.equal(f.credentials.length, 2, 'known relays waited for /v1');
  assert.ok(f.credentials.every(([, scoped]) => scoped));
});

test('a token wait cannot move to another sign-in while the cached list loads', async () => {
  const f = setup();
  f.account.state.status = 'signedIn';
  const loading = deferred();
  f.store.loading = loading.promise;
  const pending = f.store.token();
  f.account.sessionGeneration++;
  loading.resolve();
  assert.ok(await pending === null, 'token lookup crossed a sign-in');
  assert.equal(f.credentials.length, 0);
});

test('missing relay features suspend the cached token until support returns and confine access to main', async () => {
  const f = await coldStore();
  const ready = f.store.token();
  await turn();
  f.features.resolve({ responseCode: 200, result: JSON.stringify({ relay: 'kettu', protocol: 1, features: [] }) });
  await turn();
  assert.ok(await ready === 'held', 'discovery delayed the cached token');
  f.renewal.resolve({ status: 200, body: JSON.stringify({ token: 'late', expiresAt: f.wall + 3600000 }) });
  await turn();
  assert.equal(f.account.hasRelayToken, true, 'missing features must not erase a grant');
  assert.equal(f.account.usableRelayToken, null);
  const access = await f.store.mainCredential();
  assert.ok(access === 'access');
  const check = f.store.relayCredentialCheck(access);
  assert.ok(check.canSend(main));
  assert.ok(!check.canSend(region('hk').origin));
  assert.ok(!f.store.relayCredentialCheck('held').canSend(main));
  f.now += kit.REGION_TIMING.check;
  f.respond = async () => ({ responseCode: 200, result: JSON.stringify({
    relay: 'kettu', protocol: 1, features: ['relay-tokens'],
  }) });
  await f.store.refreshRelayFeatures();
  assert.equal(f.account.usableRelayToken?.token, 'held', 'a late renewal replaced the suspended grant');
});

test('renewal cannot authorize another group or interrupt a valid regional handshake', async () => {
  const f = await coldStore();
  const origin = region('hk').origin;
  let held;
  void f.store.token().then(token => { held = token; });
  await turn();
  assert.ok(held, 'rotation held up a regional handshake');
  const permitted = f.store.relayCredentialCheck(held).canSend;
  f.renewal.resolve({ status: 200, body: JSON.stringify({ token: 'renewed', expiresAt: f.wall + 3600000 }) });
  await turn();
  assert.ok(permitted(origin), 'rotation stopped an authorized handshake');
  assert.equal(permitted('https://own.example'), false);
  f.wall += 270000;
  assert.equal(permitted(origin), false);
});

test('manually disabling official relays discards both the cached token and a background exchange', async () => {
  const f = await coldStore();
  let held;
  void f.store.token().then(token => { held = token; });
  await turn();
  assert.ok(held, 'renewal blocked the dial before switch-off');
  f.store.setRelayOn(false);
  assert.equal(f.account.hasRelayToken, false, 'manual switch-off kept the cached grant');
  f.store.setRelayOn(true);
  f.renewal.resolve({ status: 200, body: JSON.stringify({ token: 'late', expiresAt: f.wall + 3600000 }) });
  await turn();
  assert.equal(f.account.usableRelayToken, null, 'disabled relay kept a late renewal');
});

test('a previous login cannot initiate a retry or redial with the next login after a refusal', async () => {
  for (const change of ['during dial', 'during retry']) {
    const f = await coldStore();
    const key = await kit.currentCryptoPrimitives().generateX25519KeyPair();
    const id = kit.encodeBase64Url(key.publicKey);
    const requested = [];
    const sent = [];
    const link = new kit.HostConnection({
      async dialRelay(_origin, _relayId, token) {
        sent.push(token);
        if (change === 'during dial') f.account.generation++;
        throw new kit.HostClosedError('forbidden');
      },
    }, {
      prepareRelayToken: async refused => {
        requested.push(refused);
        if (!refused) return f.store.token();
        f.account.generation++;
        f.account.access = { accessToken: 'another-login', expiresAt: f.wall + 3600000 };
        return 'another-login';
      },
      relayCredentialCheck: token => f.store.relayCredentialCheck(token),
      resolveRelayTargets: (_, opts) => opts.includeOfficial ? [{ origin: main, sendsToken: true, pin: null }] : [],
    }, { onDisconnect() {}, onReceive() {}, onVerificationCode() {} });
    await link.prepareRelay({ id, hostKey: id, addresses: [], relay: { id: 'a'.repeat(26), urls: [main] } },
      key, { timeoutMs: 2000 }).catch(error => error);
    assert.deepEqual(requested, change === 'during dial' ? [undefined] : [undefined, 'held'], change);
    assert.deepEqual(sent, ['held'], change);
    if (change === 'during dial') assert.equal(f.account.usableRelayToken.token, 'held');
  }
});

test('an official refusal stops other handshakes before the retry', async () => {
  const f = await coldStore();
  const origin = region('hk').origin;
  const calls = [];
  const link = new kit.HostConnection({
    async dialRelay(url) {
      calls.push(url);
      throw new kit.HostClosedError(url === origin ? 'forbidden' : 'offline');
    },
  }, {
    prepareRelayToken: refused => f.store.token(refused),
    relayCredentialCheck: token => f.store.relayCredentialCheck(token),
    resolveRelayTargets: () => [origin, main].map(origin => ({ origin, sendsToken: true, pin: null })),
  }, { onDisconnect() {}, onReceive() {}, onVerificationCode() {} });
  const key = await kit.currentCryptoPrimitives().generateX25519KeyPair();
  const id = kit.encodeBase64Url(key.publicKey);
  const pending = link.connect({ id, hostKey: id, addresses: [], relay: { id, urls: [main] } }, key)
    .catch(error => error);
  await turn();
  assert.equal(f.account.hasRelayToken, false, '4403 left the old token available');
  assert.deepEqual(calls, [origin]);
  const other = f.store.token();
  f.renewal.resolve({ status: 200, body: JSON.stringify({ token: 'renewed', expiresAt: f.wall + 3600000 }) });
  assert.ok(await other === 'renewed');
  assert.equal((await pending).reason, 'forbidden');
  assert.deepEqual(calls, [origin, origin]);
  assert.equal(f.exchanges, 1);
});

function computerRefresh(f, pinnedHttpGet) {
  const code = readFileSync(new URL('../main/ets/state/AccountComputers.ets', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
  const deps = { ...kit, accountSession: f.account, relayRegions: f.store, pinnedHttpGet,
    AppStorage: { setOrCreate() {}, get() {} } };
  f.account.clients = async () => [];
  return new Function(...Object.keys(deps), stripTypeScriptTypes(code) +
    '\nreturn refreshAccountComputers;')(...Object.values(deps));
}

test('pinned computer discovery checks the sign-in and credential at the actual TLS write', async () => {
  const code = readFileSync(new URL('../../../yuyu_kit/src/main/ets/transport/HarmonyTransport.ets', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  const writes = [];
  const socket = { constructTLSSocketInstance: () => ({ async send() { writes.push(true); }, async close() {} }) };
  const wire = new Function(...Object.keys(kit), 'socket', stripTypeScriptTypes(code) +
    '\nreturn { pinnedHttpGet, PinnedSocket };')(...Object.values(kit), socket);
  const pin = kit.encodeBase64Url(new Uint8Array(32).fill(7));
  const url = 'https://203.0.113.21:7443';
  for (const change of ['none', 'sign-out', 'policy', 'refusal', 'pin']) {
    const f = await coldStore();
    f.store.discoveryEndpoints = () => [{ url, pin }];
    f.store.officialPinOf = () => pin;
    let opened = false;
    wire.PinnedSocket.prototype.connect = async () => {
      opened = true;
      if (change === 'sign-out') await f.account.signOut();
      if (change === 'policy') f.store.setRelayOn(false);
      if (change === 'refusal') f.account.refuseRelayCredential('held');
      if (change === 'pin') f.store.officialPinOf = () => null;
    };
    wire.PinnedSocket.prototype.read = async () => new Uint8Array(0);
    writes.length = 0;
    await computerRefresh(f, wire.pinnedHttpGet)([]);
    assert.equal(opened, true, change);
    assert.equal(writes.length, change === 'none' ? 1 : 0, change);
  }
});

test('a late computer-list refusal belongs to the login and token that sent it', async () => {
  const pin = kit.encodeBase64Url(new Uint8Array(32).fill(7));
  const url = 'https://203.0.113.21:7443';
  for (const change of ['refresh', 'replacement', 'login']) {
    const f = await coldStore();
    const previous = f.account.usableRelayToken;
    f.store.discoveryEndpoints = () => [{ url, pin }];
    f.store.officialPinOf = () => pin;
    const reply = deferred();
    let calls = 0;
    const refresh = computerRefresh(f, async () => ++calls === 1 ? reply.promise : { status: 200, body: '{"hosts":[]}' });
    const first = refresh([]);
    await turn();
    assert.equal(calls, 1);
    if (change === 'replacement') {
      f.renewal.resolve({ status: 200, body: JSON.stringify({ token: 'replacement', expiresAt: f.wall + 3600000 }) });
      await turn();
    }
    if (change === 'login') f.account.generation++;
    await refresh([]);
    reply.resolve({ status: 403, body: '' });
    assert.equal(await first, null);
    assert.equal(f.account.relayTokenUsable(previous), change === 'login', change);
    if (change === 'replacement') assert.equal(f.account.usableRelayToken.token, 'replacement');
  }
});

test('computer discovery does not hold a short-lived credential behind the clients request', async () => {
  const f = await coldStore();
  const clients = deferred();
  f.account.clients = () => clients.promise;
  const source = readFileSync(new URL('../main/ets/state/AccountComputers.ets', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
  const load = new Function(...Object.keys(kit), 'http', 'accountSession', 'relayRegions', 'AppStorage',
    stripTypeScriptTypes(source) + '\nreturn refreshAccountComputers;');
  const sent = [];
  const http = {
    RequestMethod: { GET: 'GET' }, HttpDataType: { STRING: 'STRING' },
    createHttp: () => ({
      async request() {
        sent.push(f.account.hasRelayToken);
        return { responseCode: 200, result: '{"hosts":[]}' };
      },
      destroy() {},
    }),
  };
  const refresh = load(...Object.values(kit), http, f.account, f.store, { setOrCreate() {}, get() {} });
  const reading = refresh([]);
  await turn();
  f.wall += 300000;
  clients.resolve([]);
  await turn();
  assert.ok(sent.length && sent.every(Boolean), 'discovery sent the token after expiry');
  await reading;
});

function relayTransports(extra) {
  const code = readFileSync(new URL('../../../yuyu_kit/src/main/ets/transport/HarmonyTransport.ets', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  const deps = { ...kit, ...extra };
  return new Function(...Object.keys(deps), stripTypeScriptTypes(code) +
    '\nreturn { HarmonyTransportDialer, PinnedSocket, PinnedRelayTransport };')(...Object.values(deps));
}

test('legacy joins preserve the thirty-second margin when renewal fails during open', async () => {
  for (const left of [30001, 30000, -1]) {
    const f = await coldStore();
    const held = await f.store.token();
    const hooks = {};
    const writes = [];
    const ws = { on(name, hook) { hooks[name] = hook; }, off() {}, async connect() { return true; },
      async send(value) { writes.push(JSON.parse(value).token); return false; }, close() {} };
    const wire = relayTransports({ webSocket: { createWebSocket: () => ws } });
    const check = f.store.relayCredentialCheck(held);
    const opening = new wire.HarmonyTransportDialer().dialRelay(main, 'a'.repeat(26), held, undefined, undefined,
      { canSend: () => check.canSend(main), credential: () => check.credential(main) }).catch(error => error);
    f.renewal.resolve({ status: 503, body: '{}' });
    await turn();
    assert.equal(f.exchanges, 1);
    f.wall += 300000 - left;
    hooks.open(null);
    await opening;
    assert.deepEqual(writes, left > 30000 ? [held] : [], String(left));
  }
});

test('a main relay opening during renewal writes the replacement and retires only that value', async () => {
  const f = await coldStore();
  const hooks = {};
  const writes = [];
  const ws = { on(name, hook) { hooks[name] = hook; }, off() {}, async connect() { return true; },
    async send(value) { writes.push(JSON.parse(value).token); return true; }, close() {} };
  const wire = relayTransports({ webSocket: { createWebSocket: () => ws } });
  const asked = [];
  const link = new kit.HostConnection(new wire.HarmonyTransportDialer(), {
    prepareRelayToken: async refused => { asked.push(refused); return refused ? null : f.store.token(); },
    relayCredentialCheck: value => f.store.relayCredentialCheck(value),
    resolveRelayTargets: (_, opts) => opts.includeOfficial ? [{ origin: main, sendsToken: true, pin: null }] : [],
  }, { onDisconnect() {}, onReceive() {}, onVerificationCode() {} });
  const key = await kit.currentCryptoPrimitives().generateX25519KeyPair();
  const id = kit.encodeBase64Url(key.publicKey);
  const pending = link.prepareRelay({ id, hostKey: id, addresses: [], relay: { id: 'a'.repeat(26), urls: [main] } },
    key, { timeoutMs: 2000 }).catch(error => error);
  await turn();
  f.renewal.resolve({ status: 200, body: JSON.stringify({ token: 'new', expiresAt: f.wall + 3600000 }) });
  await turn();
  hooks.open(null);
  await turn();
  hooks.close(null, { code: 4403 });
  await pending;
  assert.deepEqual(writes, ['new']);
  assert.deepEqual(asked, [undefined, 'new']);
  assert.equal(f.account.usableRelayToken, null);
});

test('a denied pinned upgrade never refuses an unsent relay credential', async () => {
  let writes = 0;
  const wire = relayTransports({
    util: { Base64Helper: class { encodeToStringSync() { return 'key'; } } },
    cryptoFramework: { createMd: () => ({ async update() {}, async digest() { return { data: [] }; } }) },
    socket: { constructTLSSocketInstance: () => ({ async send() { writes++; }, close() {} }) },
  });
  wire.PinnedSocket.prototype.connect = async () => {};
  const origin = 'https://203.0.113.21:7443';
  for (const status of [401, 403]) {
    wire.PinnedSocket.prototype.read = async () =>
      kit.utf8Encode('HTTP/1.1 ' + status + ' Denied\r\nContent-Length: 0\r\n\r\n');
    const dialer = new wire.HarmonyTransportDialer();
    let rejected = false;
    const outcome = await kit.dialRelays({
      endpoints: [{ origin, pin: 'pin', sendsToken: true }], timeoutMs: 1000,
      open: () => dialer.dialRelay(origin, 'a'.repeat(26), 'held', undefined, undefined, { officialPin: 'pin' }),
      credentialRefused() { rejected = true; },
    });
    assert.equal(rejected, false);
    assert.equal(outcome.kind, 'unreachable');
  }
  assert.equal(writes, 2, 'only the two upgrade requests were sent');
});

test('owner-only pinned upgrades preserve the unauthorized verdict without account credentials', async () => {
  const requests = [];
  const wire = relayTransports({
    util: { Base64Helper: class { encodeToStringSync() { return 'key'; } } },
    cryptoFramework: { createMd: () => ({ async update() {}, async digest() { return { data: [] }; } }) },
    socket: { constructTLSSocketInstance: () => ({
      async send(data) { requests.push(Buffer.from(data).toString()); }, close() {},
    }) },
  });
  wire.PinnedSocket.prototype.connect = async () => {};
  const origin = 'https://own.example:7443';
  for (const status of [401, 403]) {
    wire.PinnedSocket.prototype.read = async () =>
      kit.utf8Encode('HTTP/1.1 ' + status + ' Denied\r\nContent-Length: 0\r\n\r\n');
    const dialer = new wire.HarmonyTransportDialer();
    const result = await kit.dialRelays({
      endpoints: [{ origin, pin: 'owner-pin', own: true, sendsToken: false }], timeoutMs: 1000,
      open: () => dialer.dialRelay(origin, 'a'.repeat(26), null, undefined, 'owner-pin'),
      credentialRefused() { assert.fail('owner refusal must not touch an account'); },
    });
    assert.deepEqual(result, { kind: 'refused', reason: 'unauthorized' });
  }
  assert.equal(requests.length, 2);
  for (const request of requests) assert.doesNotMatch(request, /authorization:|bearer /i);
});

test('a WebSocket denial retires the credential only after connect was written', async () => {
  for (const sent of [false, true]) {
    for (const code of [4401, 4403]) {
      const hooks = {};
      const ws = { on(event, callback) { hooks[event] = callback; }, off() {}, async connect() { return true; },
        async send() { return true; }, close() {} };
      const wire = relayTransports({ webSocket: { createWebSocket: () => ws } });
      const dialer = new wire.HarmonyTransportDialer();
      let refused = false;
      const attempt = kit.dialRelays({
        endpoints: [{ origin: main, pin: null, sendsToken: true }], timeoutMs: 1000,
        open: () => dialer.dialRelay(main, 'a'.repeat(26), 'held'),
        credentialRefused() { refused = true; },
      });
      if (sent) hooks.open(null);
      await turn();
      hooks.close(null, { code });
      await attempt;
      assert.equal(refused, sent);
    }
  }
});

test('a native denial before send completion survives a competing join only if connect was written', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const code of [4401, 4403]) {
    for (const written of [true, false, 'error']) {
      const hooks = {};
      const sent = Promise.withResolvers();
      const ws = { on(key, handler) { hooks[key] = handler; }, off() {}, async connect() { return true; },
        send() { return sent.promise; }, close() {} };
      const wire = relayTransports({ webSocket: { createWebSocket: () => ws } });
      const dialer = new wire.HarmonyTransportDialer();
      const own = 'https://owner.example';
      const denied = [];
      const attempt = kit.dialRelays({
        endpoints: [{ origin: main, pin: null, sendsToken: true }, { origin: own, pin: null, sendsToken: false }],
        timeoutMs: 1000, staggerMs: 10,
        open: (target, signal) => target.origin === main
          ? dialer.dialRelay(main, 'a'.repeat(26), 'held', undefined, undefined, { signal, timeoutMs: 1000 })
          : Promise.resolve({ close() {} }),
        credentialRefused: endpoint => denied.push(endpoint.origin),
      });
      hooks.open(null);
      hooks.close(null, { code });
      t.mock.timers.tick(10);
      assert.equal((await attempt).relay, own);
      assert.deepEqual(denied, []);
      if (written === 'error') sent.reject(new Error('send failed'));
      else sent.resolve(written);
      await turn();
      assert.deepEqual(denied, written === true ? [main] : [], String(code));
    }
  }
});

test('joins recheck the credential after WebSocket open and pinned upgrade', async () => {
  const source = readFileSync(new URL('../../../yuyu_kit/src/main/ets/transport/HarmonyTransport.ets', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  const hooks = {};
  let valid = true;
  let sent = 0;
  const ws = {
    on(name, handler) { hooks[name] = handler; }, off() {}, close() {},
    async connect() { return true; }, async send() { sent++; return false; },
  };
  const create = new Function(...Object.keys(kit), 'webSocket', 'socket', stripTypeScriptTypes(source) +
    '\nreturn { HarmonyTransportDialer, PinnedSocket, PinnedRelayTransport };');
  const { HarmonyTransportDialer, PinnedSocket, PinnedRelayTransport } =
    create(...Object.values(kit), { createWebSocket: () => ws }, { constructTLSSocketInstance: () => ws });
  PinnedSocket.prototype.connect = async () => {};
  PinnedRelayTransport.prototype.handshake = async () => { valid = false; };
  PinnedRelayTransport.prototype.awaitJoin = async () => { sent++; throw new Error('unexpected join'); };
  const dialer = new HarmonyTransportDialer();
  const dial = (origin, officialPin) => dialer.dialRelay(origin, 'aaaaaaaaaaaaaaaaaaaaaaaaaa', 'held',
    undefined, undefined, { officialPin, canSend: () => valid });
  const ordinary = dial(kit.RELAY_URL);
  valid = false;
  hooks.open(null);
  const failure = await ordinary.catch(error => error);
  valid = true;
  const pinned = await dial('https://203.0.113.5:7443', 'pin').catch(error => error);
  assert.equal(sent, 0, 'a revoked credential reached the socket');
  for (const error of [failure, pinned]) assert.match(error.message, /credential no longer valid/);
});

async function savedRegion(extended = false, lifetime = 300000) {
  const reading = { account: { id: 'a', email: 'user@example.invalid' }, subscription: { status: 'active' } };
  const vault = { value: JSON.stringify({ refreshToken: 'first', pending: null, reading }),
    read() { return this.value; }, write(value) { this.value = value; } };
  const relay = {
    read(binding) { return binding === this.binding ? this.value : null; },
    write(binding, value) { this.binding = binding; this.value = value; },
    remove() { this.value = null; },
  };
  const silent = deferred();
  let online = true;
  const requests = [];
  const now = () => f.wall;
  const service = new kit.AccountService({
    async request(path) {
      if (!online) {
        requests.push(path);
        if (path === '/api/oauth/revoke') return { status: 200, body: '{}' };
        if (path === '/api/oauth/token' && f.refreshReply) return f.refreshReply();
        if (!extended || path !== '/api/oauth/token') return silent.promise;
      }
      const body = path === '/api/oauth/token'
        ? { access_token: 'access', refresh_token: online ? 'rotated' : 'again', expires_in: 3600 }
        : { token: 'kr1.near', expiresAt: now() + lifetime, relayGroups: ['community'],
          validUntil: extended ? now() + 3600000 : undefined };
      return { status: 200, body: JSON.stringify(body) };
    },
  }, now);
  const open = () => Object.assign(new kit.AccountSession(service, vault, {}, () => {}, now), { relayVault: relay });
  const f = setup(open());
  assert.ok(await open().relayToken());
  online = false;
  f.files.set('/cache/relay-regions.json', kit.serializeRegionCache({
    version: 1, signed: f.answer, serial: 1, etag: f.etag,
  }));
  f.respond = () => silent.promise;
  return { f, relay, silent, requests };
}

for (const extended of [false, true]) {
  const kind = extended ? 'extended' : 'legacy';
  test('a restored ' + kind + ' grant wins during the second access refresh without cancelling it', async () => {
    const { f, relay, silent, requests } = await savedRegion(extended);
    const read = Promise.withResolvers();
    relay.readAsync = () => read.promise;
    let refreshes = 0;
    // Completing OAuth must not also release the periodic /v1 probe and its own renewal.
    const second = Promise.withResolvers();
    f.refreshReply = () => ++refreshes === 1 ? { status: 503, body: '{}' } : second.promise;
    assert.ok(f.account.initialize());
    await f.initialize();
    const answers = [];
    const first = f.store.token().then(token => answers.push(token));
    await turn();
    assert.equal(refreshes, 2);
    const access = f.account.mainRelayCredential('', false);
    try {
      assert.deepEqual(answers, []);
      read.resolve(relay.value);
      await turn();
      assert.equal(f.account.usableRelayToken?.token, 'kr1.near');
      assert.deepEqual(answers, ['kr1.near']);
      const check = f.store.relayCredentialCheck(answers[0]);
      assert.equal(check.credential(main), 'kr1.near');
      f.account.refuseRelayCredential('kr1.near');
      assert.equal(check.credential(main), null);
    } finally {
      second.resolve({ status: 200,
        body: JSON.stringify({ access_token: 'again', refresh_token: 'third', expires_in: 3600 }) });
      await first;
    }
    assert.equal(await access, 'again');
    assert.equal(refreshes, 2);
    assert.equal(requests.filter(path => path === '/api/v1/relay/token').length, 0);
    silent.resolve({ responseCode: 503, status: 503, body: '{}' });
  });

  for (const failure of ['first', 'second', 'empty', 'other action', 'expired login']) {
    test('relay recovery keeps only relevant account errors for ' + kind + ': ' + failure, async () => {
      const { f, relay, silent } = await savedRegion(extended, 1800000);
      const read = Promise.withResolvers();
      const second = Promise.withResolvers();
      relay.readAsync = () => read.promise;
      let calls = 0;
      f.refreshReply = async () => {
        if (++calls > 1) return second.promise;
        if (failure === 'second') throw new Error('offline');
        return { status: 503, body: '{}' };
      };
      assert.ok(f.account.initialize());
      await f.initialize();
      const answers = [];
      const attempt = f.store.token().then(value => answers.push(value));
      try {
        await turn();
        assert.equal(calls, 2);
        if (failure === 'other action') f.account.publish('service');
        read.resolve(failure === 'empty' ? null : relay.value);
        await turn();
        assert.deepEqual(answers, failure === 'empty' ? [] : ['kr1.near']);
        if (failure === 'expired login') {
          second.resolve({ status: 400, body: JSON.stringify({ error: 'invalid_grant' }) });
        } else if (failure === 'first') {
          second.resolve({ status: 200,
            body: JSON.stringify({ access_token: 'again', refresh_token: 'third', expires_in: 3600 }) });
        } else {
          second.resolve({ status: 503, body: '{}' });
        }
        await turn();
        assert.equal(f.account.state.status, failure === 'expired login' ? 'signedOut' : 'signedIn');
        if (failure !== 'expired login') {
          const expected = failure === 'empty' || failure === 'other action' ? 'service' : '';
          assert.equal(f.account.state.error, expected);
        }
        assert.equal(calls, 2);
      } finally {
        second.resolve({ status: 503, body: '{}' });
        silent.resolve({ status: 503, responseCode: 503, body: '{}' });
        await attempt;
      }
    });
  }

  test('a restored ' + kind + ' main grant dials without waiting for the feature probe', async () => {
    const { f, relay, silent, requests } = await savedRegion(extended, 1800000);
    f.files.delete('/cache/relay-regions.json');
    const read = Promise.withResolvers();
    relay.readAsync = () => read.promise;
    f.refreshReply = () => silent.promise;
    assert.ok(f.account.initialize());
    await f.initialize();
    const calls = [];
    const link = new kit.HostConnection({
      async dialRelay(origin, _id, token) {
        calls.push([origin, token]);
        throw new kit.HostClosedError('offline');
      },
    }, {
      prepareRelayToken: refused => f.store.token(refused),
      relayCredentialCheck: token => f.store.relayCredentialCheck(token),
      resolveRelayTargets: (relay, opts) => f.store.resolveTargets(relay, opts),
    }, { onDisconnect() {}, onReceive() {}, onVerificationCode() {} });
    const key = await kit.currentCryptoPrimitives().generateX25519KeyPair();
    const id = kit.encodeBase64Url(key.publicKey);
    const attempt = link.prepareRelay({ id, hostKey: id, addresses: [],
      relay: { id: 'a'.repeat(26), urls: [main] } }, key, { timeoutMs: 2000 }).catch(error => error);
    try {
      await turn();
      assert.equal(f.requests.filter(r => r.url === main + '/v1').length, 1);
      assert.deepEqual(calls, []);
      read.resolve(relay.value);
      await turn();
      assert.deepEqual(calls, [[main, 'kr1.near']]);
      assert.deepEqual(requests, []);
    } finally {
      silent.resolve({ status: 503, responseCode: 503, body: '{}' });
      await attempt;
      link.disconnect();
    }
  });

  for (const supported of [null, false]) {
    test('late ' + kind + ' restore without a region list when support is ' + supported, async () => {
      const { f, relay, silent } = await savedRegion(extended);
      f.files.delete('/cache/relay-regions.json');
      const probe = Promise.withResolvers();
      const read = Promise.withResolvers();
      relay.readAsync = () => read.promise;
      f.respond = () => probe.promise;
      f.refreshReply = () => silent.promise;
      assert.ok(f.account.initialize());
      await f.initialize();
      const answers = [];
      const attempt = f.store.token().then(value => answers.push(value));
      try {
        await turn();
        assert.ok(f.requests.some(r => r.url === main + '/v1'));
        read.resolve(relay.value);
        await turn();
        assert.equal(f.account.usableRelayToken?.token, 'kr1.near');
        assert.deepEqual(answers, ['kr1.near']);
        const check = f.store.relayCredentialCheck(answers[0]);
        assert.equal(check.credential(main), 'kr1.near');
        probe.resolve(supported === null ? { responseCode: 503, result: '{}' } :
          { responseCode: 200, result: JSON.stringify({ relay: 'kettu', protocol: 1, features: [] }) });
        await turn();
        assert.equal(f.store.supportsRelayTokens, supported);
        assert.equal(check.credential(main), supported === null ? 'kr1.near' : null);
      } finally {
        probe.resolve({ responseCode: 503, result: '{}' });
        silent.resolve({ status: 503, body: '{}' });
        await attempt;
      }
      assert.deepEqual(answers, ['kr1.near']);
    });
  }
}

for (const support of ['unknown', 'disabled']) {
  test('a node restored during feature discovery with no list and support ' + support, async () => {
    const { f, relay, silent } = await savedRegion(true);
    f.files.delete('/cache/relay-regions.json');
    const saved = JSON.parse(relay.value);
    const issued = f.wall;
    const node = 'kr2.' + encoded({ n: 's-near' }) + '.signature';
    saved.nodeTokens = { 's-near': { token: node, expiresAt: issued + 3600000, validUntil: issued + 12 * 3600000 } };
    f.wall += 2 * 3600000;
    const read = Promise.withResolvers();
    const probe = Promise.withResolvers();
    relay.readAsync = () => read.promise;
    f.respond = () => probe.promise;
    f.refreshReply = () => silent.promise;
    assert.ok(f.account.initialize());
    await f.initialize();
    const ready = [];
    const access = f.store.token('', () => ready.push(f.account.nodeToken('s-near')));
    await turn();
    read.resolve(JSON.stringify(saved));
    await turn();
    assert.equal(f.account.usableRelayToken, null);
    assert.equal(f.account.nodeToken('s-near'), node);
    probe.resolve(support === 'unknown' ? { responseCode: 503, result: '{}' } :
      { responseCode: 200, result: JSON.stringify({ relay: 'kettu', protocol: 1, features: [] }) });
    await turn();
    assert.deepEqual(ready, support === 'unknown' ? [node] : []);
    silent.resolve({ status: 200,
      body: JSON.stringify({ access_token: 'access', refresh_token: 'next', expires_in: 3600 }) });
    assert.equal(await access, 'access');
  });
}

test('after restart the first dial uses the saved region credential with the account and main silent', async () => {
  const { f, silent } = await savedRegion();
  assert.ok(f.account.initialize());
  const start = deferred();
  const verify = f.verify;
  f.verify = async signed => { await start.promise; return verify(signed); };
  const ready = f.initialize();
  const near = region('hk').origin;
  const calls = [];
  const key = await kit.currentCryptoPrimitives().generateX25519KeyPair();
  const id = kit.encodeBase64Url(key.publicKey);
  const link = new kit.HostConnection({
    async dialRelay(origin, _id, token) {
      calls.push([origin, token === 'kr1.near']);
      throw new kit.HostClosedError('offline');
    },
  }, {
    prepareRelayToken: refused => f.store.token(refused),
    relayCredentialCheck: token => f.store.relayCredentialCheck(token),
    resolveRelayTargets: (relay, opts) => f.store.resolveTargets(relay, opts),
  }, { onDisconnect() {}, onReceive() {}, onVerificationCode() {} });
  const attempt = link.connect({ id, hostKey: id, addresses: [], relay: { id, urls: [main] }, lastRelay: near }, key)
    .catch(error => error);
  await turn();
  start.resolve();
  await ready;
  await turn();
  silent.resolve({ status: 503, responseCode: 503, body: '{}' });
  assert.ok(calls[0]?.[0] === near && calls[0][1], 'restart missed the nearby relay on the first dial');
  assert.equal((await attempt).reason, 'offline');
});

for (const mode of ['restore', 'access pending', 'sign out', 'refused', 'disabled', 'empty', 'locked']) {
  test('an asynchronous vault read during the first dial: ' + mode, async () => {
    const { f, relay, silent, requests } = await savedRegion(mode !== 'access pending');
    const read = Promise.withResolvers();
    const original = relay.value;
    relay.readAsync = () => read.promise;
    assert.ok(f.account.initialize());
    await f.initialize();
    const writes = [];
    const wire = relayTransports({ webSocket: { createWebSocket() {
      const hooks = {};
      return {
        on(name, hook) { hooks[name] = hook; }, off() {}, close() {},
        async connect(url) { this.url = url; hooks.open(null); return true; },
        async send(value) {
          const message = JSON.parse(value);
          writes.push([new URL(this.url).host, message.type, message.token === 'kr1.near']);
          return false;
        },
      };
    } } });
    const near = region('hk').origin;
    const link = new kit.HostConnection(new wire.HarmonyTransportDialer(), {
      prepareRelayToken: refused => f.store.token(refused),
      relayCredentialCheck: value => f.store.relayCredentialCheck(value),
      resolveRelayTargets: (relay, opts) => f.store.resolveTargets(relay, opts),
    }, { onDisconnect() {}, onReceive() {}, onVerificationCode() {} });
    const key = await kit.currentCryptoPrimitives().generateX25519KeyPair();
    const id = kit.encodeBase64Url(key.publicKey);
    const attempt = link.prepareRelay({ id, hostKey: id, addresses: [],
      relay: { id: 'a'.repeat(26), urls: [main] }, lastRelay: near }, key, { timeoutMs: 2000 }).catch(error => error);
    try {
      await turn();
      const path = mode === 'access pending' ? '/api/oauth/token' : '/api/v1/relay/token';
      assert.equal(requests.filter(p => p === path).length, 1);
      assert.deepEqual(writes, []);
      const other = [];
      const shared = f.account.relayToken().then(grant => other.push(grant?.token === 'kr1.near'));
      if (mode === 'sign out') await f.account.signOut();
      if (mode === 'refused') f.account.refuseRelayCredential('kr1.near');
      if (mode === 'disabled') f.store.setRelayOn(false);
      if (mode === 'locked') read.reject(new Error('locked'));
      else read.resolve(mode === 'empty' ? null : original);
      await turn();
      if (mode === 'restore' || mode === 'access pending') {
        assert.equal(f.account.usableRelayToken?.token, 'kr1.near');
        assert.deepEqual(writes[0], [new URL(near).host, 'connect', true]);
        assert.deepEqual(other, [true]);
      } else {
        assert.deepEqual(writes, []);
        assert.ok(!other.includes(true));
        if (mode === 'locked' || mode === 'empty') assert.deepEqual(other, []);
      }
      assert.equal(requests.filter(p => p === path).length, 1);
      silent.resolve({ status: 200, body: JSON.stringify({ token: 'kr1.fresh', expiresAt: f.wall + 3600000 }) });
      await shared;
      await turn();
      if (['restore', 'empty', 'locked'].includes(mode)) assert.equal(f.account.usableRelayToken?.token, 'kr1.fresh');
      if (mode === 'sign out' || mode === 'disabled') assert.deepEqual(writes, []);
    } finally {
      silent.resolve({ status: 503, responseCode: 503, body: '{}' });
      await attempt;
    }
  });
}

test('the account service failure reaches the connection summary in both languages', async () => {
  const f = setup();
  const { host, relay } = await relayHost(13);
  await f.store.registerOwnRelays([relay]);
  await f.identify([host]);
  const view = pageLogic(f.store);
  const failed = { ...host, signal: 'unreachable', connectionReason: 'account_unreachable' };
  for (const [language, label] of [['en', "Can't reach the account service"], ['zh-CN', '连不上账号服务']]) {
    view.strings = { ...strings, language };
    const summary = hosts => view.constructor.summaryOf({ status: 'signedIn' }, view.regions, hosts, view.strings);
    assert.equal(summary([failed]), label);
    assert.equal(view.reachLabel(failed), label);
    assert.equal(summary([{ ...failed, connectionReason: undefined }]), "Can't reach");
    assert.equal(summary([failed, { connection: 'relay' }]), 'Connected');
  }
});

async function advanceWaits(f, count = 20) {
  for (let i = 0; i < count; i++) {
    for (const callback of f.waitTimers.splice(0)) callback();
    await turn();
  }
}

test('the first round is immediate and extra waits later rank local paths and the reported regions', async () => {
  const f = setup();
  f.store.networkChanged(false);
  const fast = region('fast');
  const steady = region('steady');
  f.answer = f.signed(1, [fast, steady]);
  let count = 0;
  f.store.ping = async origin => origin === steady.origin ? 300 : ++count % 5 === 0 ? 660 : 230;
  await f.start();
  const relay = { id: 'host', urls: [main] };
  await f.store.adoptHostRegions(relay.id, f.message(f.answer, [{ id: fast.id, rtt: 10 }, { id: steady.id, rtt: 10 }]));
  assert.deepEqual(f.store.preferredRegions(), [fast.id, steady.id]);
  assert.equal(f.snapshot().measuring, false);
  assert.equal(count, 1);
  let changed = 0;
  f.store.onStateChange = () => { changed++; };
  await advanceWaits(f);
  assert.deepEqual(f.store.preferredRegions(), [steady.id, fast.id]);
  assert.ok(changed > 0);
  assert.equal(f.store.rttForOrigin(fast.origin), 230);
  assert.equal(f.store.resolveEndpoints(relay)[0], steady.origin);
  assert.equal(f.store.resolveTargets(relay).find(ep => ep.origin === fast.origin).rttMs, 498);
  assert.equal(count, 21);
  await f.store.measureAll();
  await advanceWaits(f);
  assert.equal(count, 22);
  f.store.setPreference({ kind: 'official', id: fast.id });
  assert.equal(f.store.preferredRegions()[0], fast.id);
  assert.equal(f.store.resolveEndpoints(relay)[0], fast.origin);
});

test('sponsor legs include rounded wait cost, disappear on a manual pick and stay silent with no results', async () => {
  const f = setup();
  f.store.networkChanged(false);
  const node = (id, ip) => region(id, { pin: 'pin-' + id, group: 'community', operator: 'sponsor',
    origin: 'https://203.0.113.' + ip + ':7443' });
  const fast = node('s-fast', 31);
  const steady = node('s-steady', 32);
  const none = node('s-none', 33);
  f.verifySponsors = async () => null;
  f.answer = { ...f.signed(1, [region('primary', { origin: main })]), sponsors: f.signed(2, [fast, steady, none]) };
  let count = 0;
  f.pinPing = async (origin, pin) => {
    if (origin === none.origin) return null;
    if (origin === steady.origin) return 300;
    assert.equal(pin, fast.pin);
    return ++count % 6 === 0 ? 661 : 230;
  };
  assert.equal(f.store.preferSponsorMessage(), null);
  await f.start();
  await advanceWaits(f);
  const said = () => JSON.parse(f.store.preferSponsorMessage());
  assert.deepEqual(said().rtts, [{ id: fast.id, rtt: 424 }, { id: steady.id, rtt: 300 }, { id: none.id, rtt: null }]);
  assert.deepEqual(said().regions, [steady.id, fast.id]);
  f.store.setPreference({ kind: 'official', id: fast.id });
  assert.equal(said().regions[0], fast.id);
  assert.equal('rtts' in said(), false);
  f.store.setPreference({ kind: 'auto' });
  f.store.times.clear();
  assert.equal(f.store.preferSponsorMessage(), null);
});

test('follow-up probes stop on background, policy denial, changed pin or network', async t => {
  for (const reason of ['background', 'policy', 'pin', 'network']) await t.test(reason, async () => {
    const f = setup();
    f.store.networkChanged(false);
    const target = region('timed', { origin: 'https://203.0.113.51:7443', pin: 'pinned' });
    f.answer = f.signed(1, [target]);
    let count = 0;
    f.pinPing = async () => { count++; return 70; };
    await f.start();
    await advanceWaits(f, 1);
    assert.equal(count, 2);
    if (reason === 'background') f.store.setForeground(false);
    if (reason === 'policy') f.store.setOfficialRelayAllowed(() => false);
    if (reason === 'pin') target.pin = 'replaced';
    if (reason === 'network') f.store.networkChanged();
    await advanceWaits(f);
    assert.equal(count, 2);
    assert.equal(f.store.rttForOrigin(target.origin), 70);
  });
});

test('a warm connection needs just one more GET per wait sample and none after permission is lost', async () => {
  const f = setup();
  f.store.networkChanged(false);
  const near = region('quick');
  f.answer = f.signed(1, [near]);
  await f.start();
  assert.equal(f.pings.length, 2);
  await advanceWaits(f, 2);
  assert.equal(f.pings.length, 4);
  f.store.setOfficialRelayAllowed(() => false);
  await advanceWaits(f);
  assert.equal(f.pings.length, 4);
});

test('a failed supplement keeps the last estimate until retry and a new network starts from raw timings', async () => {
  const f = setup();
  f.store.networkChanged(false);
  const near = region('quick');
  const far = region('steady');
  f.answer = f.signed(1, [near, far]);
  let count = 0;
  f.store.ping = async origin => origin === far.origin ? 300 : ++count % 5 === 0 ? 630 : 230;
  await f.start();
  await advanceWaits(f);
  assert.equal(f.store.preferredRegions()[0], far.id);
  f.now += kit.REGION_TIMING.measureEvery;
  await f.store.measureAll();
  f.store.ping = async () => null;
  await advanceWaits(f);
  assert.equal(f.store.preferredRegions()[0], far.id);
  f.store.networkChanged();
  assert.equal(f.store.preferredRegions()[0], near.id);
});

test('self-hosted waits use the owner pin and stop when that route is no longer permitted', async () => {
  const f = setup();
  f.store.networkChanged(false);
  const own = { url: 'https://own.example', pin: kit.encodeBase64Url(new Uint8Array(32)) };
  const relay = { id: 'host', urls: [main], own };
  let count = 0;
  f.pinPing = async (origin, pin) => {
    assert.equal(origin, own.url);
    assert.equal(pin, own.pin);
    count++;
    return 30;
  };
  await f.start();
  await advanceWaits(f);
  await f.store.registerOwnRelays([relay]);
  await f.store.measureAll();
  const before = count;
  await advanceWaits(f, 2);
  assert.equal(count, before + 2);
  f.store.setOwnRelayAllowed(() => false);
  await advanceWaits(f);
  assert.equal(count, before + 2);
});

test('one batch with several changed timings sends a single preference update', async () => {
  const f = setup();
  f.store.networkChanged(false);
  f.store.ping = async () => 80;
  await f.start();
  f.store.ping = async () => 120;
  let updates = 0;
  f.store.onStateChange = () => { updates++; };
  await advanceWaits(f);
  assert.equal(updates, 1);
});

test('without a paired host, unknown and cellular allow one reading and wifi starts the extra samples', async () => {
  const f = setup();
  const near = region('quick');
  f.answer = f.signed(1, [near]);
  await f.start();
  await advanceWaits(f);
  assert.equal(f.pings.length, 2, 'network not known');
  f.store.networkChanged(true);
  await f.store.measureAll();
  await advanceWaits(f);
  assert.equal(f.pings.length, 4, 'cellular');
  f.store.networkChanged(false);
  await advanceWaits(f, 2);
  assert.equal(f.pings.length, 6, 'wifi');
  f.store.networkChanged(true);
  await advanceWaits(f);
  assert.equal(f.pings.length, 6, 'the rest of the batch was cancelled');
  f.store.networkChanged(false);
  await advanceWaits(f);
  assert.equal(f.pings.length, 26);
});

function relayHistory(f) {
  return JSON.parse(f.prefs.get('relayRest') ?? '{"nodes":{}}').nodes;
}

function restRelay(f, origin) {
  for (let i = 0; i < 3; i++) f.store.dialed(origin, 'unreachable');
  // Let the existing short cooldown expire without waiting in real time.
  f.now += 16 * 60000;
  f.wall += 16 * 60000;
}

test('relay rests survive a restart, ignore bad data and count each failed dial only once', async () => {
  const f = setup();
  await f.start();
  const hk = region('hk').origin;
  const own = 'https://own.example';
  f.store.dialed(hk, 'answered');
  f.store.failed(hk, false);
  f.store.failed(own);
  f.store.dialed(own, 'joined');
  f.store.dialed(own, 'unreachable');
  assert.deepEqual(relayHistory(f), {});
  f.store.dialed(hk, 'joined');
  f.store.dialed(hk, 'unreachable');
  assert.deepEqual(relayHistory(f)[hk].failures, [f.wall]);
  f.store.failed(hk, true);
  f.store.dialed(hk, 'unreachable');
  const saved = f.prefs.get('relayRest');
  assert.deepEqual(relayHistory(f)[hk], { joins: [f.wall], failures: [f.wall, f.wall, f.wall],
    rests: 1, until: f.wall + 3600000, lastFailure: f.wall });
  assert.ok(!JSON.stringify(f.snapshot()).includes('lastFailure'));
  assert.ok(![...f.files.values()].some(value => value.includes('lastFailure')));

  const reopen = async (data, wall) => {
    const next = setup();
    next.prefs.set('relayRest', data);
    next.wall = wall;
    next.now = 1;
    await next.start();
    return next.store;
  };
  const reopened = await reopen(saved, f.wall + 60000);
  assert.equal(reopened.isCoolingDown(hk), false);
  assert.equal(reopened.preferredRegions().includes('hk'), false);
  for (const bad of ['{broken', JSON.stringify({ ...JSON.parse(saved), version: 2 }), '']) {
    assert.ok((await reopen(bad, f.wall)).preferredRegions().includes('hk'));
  }
  assert.ok((await reopen(saved, f.wall - 1)).preferredRegions().includes('hk'));
});

test('relay rests apply before excluding the current path and never leave only main', async () => {
  const f = setup();
  await f.start();
  const hk = region('hk').origin;
  const sh = region('sh').origin;
  const relay = { id: 'host', urls: [main, hk, sh] };
  await f.store.adoptHostRegions(relay.id, f.message(f.answer,
    [{ id: 'hk', rtt: 1 }, { id: 'sh', rtt: 90 }, { id: 'primary', rtt: 20 }]));
  restRelay(f, hk);
  const targets = excluding => f.store.resolveTargets(relay, { includeOfficial: true, excluding }).map(ep => ep.origin);
  assert.ok(!targets().includes(hk));
  assert.deepEqual(targets(sh), [main]);
  assert.deepEqual(f.store.resolveEndpoints(relay, hk, sh), [main]);
  assert.ok(!f.store.discoveryEndpoints().some(ep => ep.url === hk));
  assert.ok(!f.store.preferredRegions().includes('hk'));
  assert.ok(f.store.rttForOrigin(hk) !== null);
  f.store.setPreference({ kind: 'official', id: 'hk' });
  assert.equal(targets(sh)[0], hk);
  assert.equal(f.store.preferredRegions()[0], 'hk');
  f.store.setPreference({ kind: 'auto' });
  restRelay(f, sh);
  assert.ok(targets().includes(hk) && targets().includes(sh));
  assert.deepEqual(f.store.preferredRegions().sort(), ['hk', 'sh']);
});

test('relay rests do not consume the cold start slots or let a last relay bypass the filter', async () => {
  const f = setup();
  f.answer = f.signed(2, ['hk', 'sh', 'sg', 'jp'].map(id => region(id)));
  await f.start();
  const relay = { id: 'cold', urls: [main] };
  const hk = region('hk').origin;
  restRelay(f, hk);
  const endpoints = f.store.resolveEndpoints(relay, hk);
  assert.ok(!endpoints.includes(hk));
  assert.equal(endpoints.filter(url => url !== main).length, 3);
});

test('relay rests combine both preference lists, keep manual sponsors and omit resting legs', async () => {
  const f = setup();
  const sponsor = (id, ip) => region(id, { origin: 'https://203.0.113.' + ip + ':7443',
    pin: 'pin-' + id, group: 'community', operator: 'sponsor' });
  const [near, far] = [sponsor('s-near', 1), sponsor('s-far', 2)];
  const sponsors = f.signed(5, [near, far]);
  f.account.nodeToken = id => 'token-' + id;
  f.verifySponsors = async () => null;
  f.answer = { ...f.signed(1, [region('hk'), region('primary', { origin: main })]), sponsors };
  await f.start();
  const relay = { id: 'host', urls: [main] };
  await f.store.adoptHostRegions(relay.id, f.message(f.answer, [{ id: 'hk', rtt: 10 }]));
  await f.store.adoptHostSponsors(relay.id, { type: 'relay.sponsors', list: sponsors,
    regions: [{ id: near.id, rtt: 5 }, { id: far.id, rtt: 10 }] });
  const targets = () => f.store.resolveTargets(relay).map(ep => ep.origin);
  const said = () => JSON.parse(f.store.preferSponsorMessage());
  restRelay(f, near.origin);
  f.pinPing = async () => 4;
  await f.store.measureAll();
  assert.equal(f.store.rttForOrigin(near.origin), 4);
  assert.ok(!targets().includes(near.origin));
  assert.deepEqual(said().regions, [far.id]);
  assert.deepEqual(said().rtts, [{ id: far.id, rtt: 4 }]);
  f.store.setPreference({ kind: 'official', id: near.id });
  assert.ok(targets().includes(near.origin));
  assert.equal(said().regions[0], near.id);
  assert.equal(said().rtts, undefined);
  f.store.setPreference({ kind: 'auto' });
  restRelay(f, far.origin);
  assert.equal(said(), null);
  restRelay(f, region('hk').origin);
  assert.deepEqual(said().regions.sort(), [far.id, near.id]);
  assert.deepEqual(f.store.preferredRegions(), ['hk']);
});

test('relay rest clears at ten stable minutes and not on an ordinary probe or short join', async () => {
  const f = setup();
  await f.start();
  const hk = region('hk').origin;
  restRelay(f, hk);
  await f.store.measureAll();
  assert.equal(relayHistory(f)[hk].joins.length, 0);
  f.store.dialed(hk, 'joined');
  f.store.stable(hk, f.wall - 599999);
  assert.equal(relayHistory(f)[hk].rests, 1);
  f.store.stable(hk, f.wall - 600000);
  assert.equal(relayHistory(f)[hk], undefined);
});

const pinnedNode = (id, host) => region(id, { origin: 'https://203.0.113.' + host + ':7443', pin: 'pin-' + id });

test('rest retry sleeps in background, retries once on return and accepts a refusal without timing it', async () => {
  const f = setup();
  const node = pinnedNode('west', 8);
  f.answer = f.signed(1, [node, region('hk')]);
  await f.start();
  restRelay(f, node.origin);
  const deadline = relayHistory(f)[node.origin].until;
  assert.equal(f.timers.filter(t => t.at === deadline).length, 1);
  f.store.setForeground(false);
  assert.equal(f.timers.length, 1); // only the ordinary list refresh
  f.wall = deadline + 1;
  await turn();
  assert.equal(f.pinnedGets.length, 0);
  f.store.setForeground(true);
  await turn();
  assert.deepEqual(f.pinnedGets, [{ origin: node.origin, path: '/v1/ping', pin: node.pin, headers: undefined }]);
  const next = relayHistory(f)[node.origin].until;
  assert.equal(next, f.wall + 4 * 3600000);
  const rtt = f.store.rttForOrigin(node.origin);
  f.pinGet = async () => ({ status: 429 });
  f.wall = next;
  f.timers.find(t => t.at === next)();
  await turn();
  assert.equal(f.pinnedGets.length, 2);
  assert.equal(f.store.rttForOrigin(node.origin), rtt);
  assert.equal(relayHistory(f)[node.origin].until, 0);
  assert.equal(relayHistory(f)[node.origin].rests, 2);
  assert.equal(f.timers.length, 1);
  assert.ok(f.store.preferredRegions().includes(node.id));
});

test('rest retry checks each node once on the new network and ignores an old reply after a join', async () => {
  const f = setup();
  const first = pinnedNode('one', 1);
  const second = pinnedNode('two', 2);
  f.answer = f.signed(1, [first, second, region('hk')]);
  await f.start();
  restRelay(f, first.origin);
  restRelay(f, second.origin);
  const late = deferred();
  let inFlight;
  f.pinGet = (url, path, pin, headers, timeout, signal) => {
    if (url === first.origin) {
      inFlight = signal;
      return late.promise;
    }
    return { status: 503 };
  };
  f.store.networkChanged(true, false); // initial reading on restart
  assert.equal(f.pinnedGets.length, 0);
  f.store.setForeground(false);
  f.store.networkChanged(false);
  assert.equal(f.pinnedGets.length, 0);
  f.store.setForeground(true);
  await turn();
  assert.deepEqual(f.pinnedGets.map(r => r.origin).sort(), [first.origin, second.origin]);
  assert.ok(!f.store.preferredRegions().includes(first.id));
  assert.ok(f.store.preferredRegions().includes(second.id));
  f.store.setPreference({ kind: 'official', id: first.id });
  assert.equal(f.store.preferredRegions()[0], first.id);
  f.store.dialed(first.origin, 'joined');
  assert.equal(inFlight.aborted, true);
  late.resolve(null);
  await turn();
  assert.equal(relayHistory(f)[first.origin].until, 0);
  assert.equal(relayHistory(f)[first.origin].rests, 1);
  assert.equal(f.pinnedGets.length, 2);
});

test('rest retry accepts an HTTP error on a trusted unpinned origin and never contacts a saved address alone', async () => {
  const f = setup();
  const hk = region('hk').origin;
  const removed = region('gone').origin;
  const saved = { failures: [], joins: [], rests: 1, until: f.wall + 120000, lastFailure: null };
  f.prefs.set('relayRest', JSON.stringify({ version: 1, nodes: { [removed]: saved, [hk]: saved } }));
  await f.start();
  const rtt = f.store.rttForOrigin(hk);
  f.requests.length = 0;
  f.respond = async () => ({ responseCode: 403 });
  f.store.networkChanged(true);
  await turn();
  assert.deepEqual(f.requests.map(r => r.url), [hk + '/v1/ping']);
  assert.equal(f.requests[0].options.usingCache, false);
  assert.equal(relayHistory(f)[hk].until, 0);
  assert.equal(f.store.rttForOrigin(hk), rtt);
  assert.equal(f.httpRequests.at(-1).destroyed, true);
});

test('rest retry cancels a sponsor request when only official nodes are allowed', async () => {
  const f = setup();
  const node = { ...pinnedNode('s-near', 3), group: 'community', operator: 'sponsor' };
  f.verifySponsors = async () => null;
  f.answer = { ...f.answer, sponsors: f.signed(2, [node]) };
  await f.start();
  restRelay(f, node.origin);
  const late = deferred();
  let inFlight;
  f.pinGet = (url, path, pin, headers, timeout, signal) => { inFlight = signal; return late.promise; };
  f.store.networkChanged(true);
  await turn();
  assert.equal(f.pinnedGets.length, 1);
  f.store.setOfficialOnly(true);
  assert.equal(inFlight.aborted, true);
  late.resolve(null);
  await turn();
  assert.equal(relayHistory(f)[node.origin].rests, 1);
  f.store.networkChanged(true);
  assert.equal(f.pinnedGets.length, 1);
});

test('rest retry discounts a shared outage without starting another round of checks', async () => {
  const f = setup();
  const first = pinnedNode('one', 1);
  const second = pinnedNode('two', 2);
  f.answer = f.signed(1, [first, second]);
  await f.start();
  restRelay(f, first.origin);
  restRelay(f, second.origin);
  f.store.networkChanged(true);
  await turn();
  assert.equal(f.pinnedGets.length, 2);
  for (const node of [first, second]) {
    assert.equal(relayHistory(f)[node.origin].until, 0);
    assert.equal(relayHistory(f)[node.origin].rests, 1);
  }
  assert.equal(f.timers.length, 1);
});

test('rest retry discards a late failure when a newer signed list replaces the pin', async () => {
  const f = setup();
  const node = pinnedNode('west', 8);
  f.answer = f.signed(1, [node, region('hk')]);
  await f.start();
  restRelay(f, node.origin);
  const late = deferred();
  f.pinGet = (url, path, pin) => pin === node.pin ? late.promise : { status: 200 };
  f.store.networkChanged(true);
  await turn();
  const updated = f.signed(2, [{ ...node, pin: 'new-pin' }]);
  await f.store.adoptHostRegions('host', f.message(updated, [{ id: node.id, rtt: 2 }]));
  await turn();
  assert.deepEqual(f.pinnedGets.filter(r => r.path === '/v1/ping').map(r => r.pin), [node.pin, 'new-pin']);
  late.resolve(null);
  await turn();
  assert.equal(relayHistory(f)[node.origin].until, 0);
  assert.equal(relayHistory(f)[node.origin].rests, 1);
});

test('preferredRegions suppresses stale local lists after a newer host serial until refresh catches up', async () => {
  const hk = region('hk-1');
  const sh = region('sh-1');
  const f = setup();
  f.answer = f.signed(1, [hk, sh]);
  const rttByOrigin = { [hk.origin]: 15, [sh.origin]: 25 };
  f.store.ping = async origin => rttByOrigin[origin] ?? null;
  await f.start();
  assert.deepEqual(f.store.preferredRegions(), ['hk-1', 'sh-1']);

  // Keep the background refresh triggered by adoptHostRegions pending until we check stale state.
  let stateChanges = 0;
  f.store.onStateChange = () => { stateChanges += 1; };
  const newer = f.signed(4, [hk, sh]);
  f.answer = newer;
  f.etag = '"v4"';
  f.now += 1000; // within retryGap so adoptHostRegions's failed() does not finish immediately
  await f.store.adoptHostRegions('host', f.message(newer, [{ id: 'hk-1', rtt: 10 }]));
  assert.deepEqual(f.store.preferredRegions(), []);

  // Once the refresh catches up to serial 4, onStateChange fires and preferredRegions resumes.
  stateChanges = 0;
  f.now += kit.REGION_TIMING.retryGap + 1;
  await f.store.tick();
  assert.ok(stateChanges > 0);
  assert.deepEqual(f.store.preferredRegions(), ['hk-1', 'sh-1']);
});

test('tick republishes preferred regions once a 15-minute repeated-failure cooldown expires', async () => {
  const make = async () => {
    const f = setup();
    const hk = region('hk-1');
    const sh = region('sh-1');
    const sg = region('sg-1');
    const primary = region('primary', { origin: main });
    f.answer = f.signed(1, [hk, sh, sg, primary]);
    const rttByOrigin = { [hk.origin]: 10, [sh.origin]: 20, [sg.origin]: 90, [main]: 120 };
    f.store.ping = async origin => rttByOrigin[origin] ?? null;
    await f.start();
    assert.deepEqual(f.store.preferredRegions(), ['hk-1', 'sh-1']);
    return { f, hk };
  };

  // 1. Foreground tick republishes once when 15-minute repeated-failure cooldown expires.
  {
    const { f, hk } = await make();
    f.store.failed(hk.origin);
    f.now += 60000;
    f.store.failed(hk.origin);
    assert.equal(f.store.isRepeatedFailureCoolingDown(hk.origin), true);
    assert.deepEqual(f.store.preferredRegions(), ['sh-1', 'sg-1']);

    let stateChanges = 0;
    f.store.onStateChange = () => { stateChanges++; };

    // At 14m: still cooling down, tick does not republish.
    f.now += 14 * 60000;
    await f.store.tick();
    assert.equal(f.store.isRepeatedFailureCoolingDown(hk.origin), true);
    assert.deepEqual(f.store.preferredRegions(), ['sh-1', 'sg-1']);
    assert.equal(stateChanges, 0);

    // At 15m: cooldown expires well before the 4-hour measure interval; tick republishes once.
    f.now += 60000;
    await f.store.tick();
    assert.equal(f.store.isRepeatedFailureCoolingDown(hk.origin), false);
    assert.deepEqual(f.store.preferredRegions(), ['hk-1', 'sh-1']);
    assert.equal(stateChanges, 1);

    // Subsequent ticks do not republish redundantly.
    f.now += 60000;
    await f.store.tick();
    assert.equal(stateChanges, 1);
  }

  // 2. Returning to foreground after cooldown expired while backgrounded republishes once.
  {
    const { f, hk } = await make();
    f.store.failed(hk.origin);
    f.now += 60000;
    f.store.failed(hk.origin);
    assert.equal(f.store.isRepeatedFailureCoolingDown(hk.origin), true);
    let stateChanges = 0;
    f.store.onStateChange = () => { stateChanges++; };
    f.store.setForeground(false);
    f.now += 15 * 60000;
    f.store.setForeground(true);
    await f.store.tick();
    assert.deepEqual(f.store.preferredRegions(), ['hk-1', 'sh-1']);
    assert.equal(stateChanges, 1);
  }

  // 3. A network change clears cooldown tracking so a later tick does not double-publish.
  {
    const { f, hk } = await make();
    f.store.failed(hk.origin);
    f.now += 60000;
    f.store.failed(hk.origin);
    let stateChanges = 0;
    f.store.onStateChange = () => { stateChanges++; };
    f.store.networkChanged();
    const afterNet = stateChanges;
    f.now += 15 * 60000;
    await f.store.tick();
    assert.equal(stateChanges, afterNet);
  }
});
