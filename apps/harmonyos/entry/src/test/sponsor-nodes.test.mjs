// A session through a sponsor node, from the host's `relay.sponsors` to the dial: the real region
// store, account session, connection and dialer, over a fake network.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';

const strip = path => stripTypeScriptTypes(readFileSync(new URL(path, import.meta.url), 'utf8')
  .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, ''));
const storeSource = strip('../main/ets/state/RelayRegionStore.ets');
const dialerSource = strip('../../../yuyu_kit/src/main/ets/transport/HarmonyTransport.ets');
const turn = () => new Promise(resolve => setImmediate(resolve));
const pinOf = seed => kit.encodeBase64Url(new Uint8Array(32).fill(seed));

const MAIN = kit.RELAY_URL;
const HOST = 'aaaaaaaaaaaaaaaaaaaaaaaaaa';
const official = { id: 'cn-1', origin: 'https://203.0.113.10:7443', pin: pinOf(10) };
const nodeA = { id: 's-a', origin: 'https://203.0.113.11:7443', pin: pinOf(11) };
const nodeB = { id: 's-b', origin: 'https://203.0.113.12:7443', pin: pinOf(12) };

/** The app as it opens; after `from`, it finds the files that one left. */
async function setup({ sponsors = [nodeA, nodeB], tokens = [nodeA.id, nodeB.id], from = null, online = true } = {}) {
  const crypto = kit.currentCryptoPrimitives();
  const signer = from?.signer ?? await crypto.generateEd25519KeyPair();
  const keys = { test: kit.encodeBase64Url(signer.publicKey) };
  const f = {
    signer, files: new Map(from?.files), online,
    uptime: 1_000_000, wall: 1_700_000_000_000, dials: [], timed: [], exchanges: 0, serial: from?.serial ?? 0, tokens: new Set(tokens),
    pings: { [official.origin]: 80, [nodeA.origin]: 10, [nodeB.origin]: 20 },
    answer: () => { throw new kit.HostClosedError('offline'); },
  };
  f.sign = async (context, regions, serial = ++f.serial) => {
    const payload = kit.encodeBase64Url(kit.utf8Encode(JSON.stringify({
      v: 1, serial, issuedAt: f.wall,
      regions: regions.map(({ origin, ...rest }) => ({ name: rest.id, state: 'active', url: origin, ...rest })),
    })));
    const signature = kit.encodeBase64Url(
      await crypto.ed25519Sign(signer.seed, kit.utf8Encode(context + payload)));
    return { key: 'test', payload, signature };
  };
  f.nodeToken = (id, claims = {}) => 'kr2.' + kit.encodeBase64Url(kit.utf8Encode(JSON.stringify(
    { a: '1'.repeat(32), f: '2'.repeat(32), n: id, x: f.exchanges, ...claims }))) + '.' + pinOf(3);
  f.exchange = () => ({
    token: `kr1.account-${++f.exchanges}`, expiresAt: f.wall + 3_600_000,
    nodeTokens: Object.fromEntries([...f.tokens].map(id =>
      [id, { token: f.nodeToken(id), expiresAt: f.wall + (f.nodeLife ?? 3_600_000) }])),
  });

  const vault = { value: null, read() { return this.value; }, write(value) { this.value = value; } };
  const reading = { account: { id: 'account', email: 'test@example.invalid', name: 'Test' }, subscription: { status: 'active' } };
  const service = new kit.AccountService({
    async request(path) {
      if (path === '/api/v1/relay/token' && f.exchangeReply) return f.exchangeReply();
      if (path === '/api/oauth/token' && f.refreshReply) return f.refreshReply();
      const body = path === '/api/v1/me' ? reading : path === '/api/v1/relay/token' ? f.exchange()
        : { access_token: 'access', refresh_token: 'refresh', expires_in: 360000 };
      return path === '/api/v1/relay/token' && f.exchangeFails ? { status: 503, body: '{}' }
        : { status: 200, body: JSON.stringify(body) };
    },
  }, () => f.wall);
  f.account = new kit.AccountSession(service, vault, {
    randomToken: bytes => randomBytes(bytes).toString('base64url'),
    challenge: async verifier => createHash('sha256').update(verifier).digest('base64url'),
  }, () => {}, () => f.wall);
  f.reopen = () => f.account.reconfigure(service, vault);
  await f.account.signIn({ kind: 'harmonyos', name: 'Phone', os: 'HarmonyOS', arch: 'arm64', version: '1' }, async () => {});
  await f.account.completeSignIn(
    `${kit.ACCOUNT_REDIRECT_URI}?state=${JSON.parse(vault.value).pending.state}&code=code`);

  f.officialList = await f.sign(kit.REGIONS_CONTEXT, [official]);
  const http = { RequestMethod: { GET: 'GET' }, HttpDataType: { STRING: 'STRING' }, createHttp: () => ({
    destroy() {},
    async request(url) {
      if (!f.online) throw new Error('offline');
      if (url === MAIN + '/v1') {
        return { responseCode: 200, result: JSON.stringify({ relay: 'kettu', protocol: 1, features: ['regions', 'relay-tokens'] }) };
      }
      return (f.timed.push([url, null]), url === MAIN + '/v1/regions') ? { responseCode: 200, result: JSON.stringify(f.officialList), header: {} }
        : { responseCode: 200 };
    },
  }) };
  const storeDeps = {
    ...kit, http, accountSession: f.account, Date: { now: () => f.wall }, setTimeout: () => 0,
    verifySignedRegionList: (signed, main, _keys, kind) => kit.verifySignedRegionList(signed, main, keys, kind),
    verifyRdSponsors: signed => kit.verifyRdSponsors(signed, MAIN, keys),
    fileIo: { OpenMode: {}, accessSync: path => f.files.has(path), readTextSync: path => f.files.get(path),
      openSync: path => ({ fd: path }), closeSync() {}, fsyncSync() {},
      writeSync: (path, text) => { f.files.set(path, text); return text.length; },
      renameSync: (path, to) => { f.files.set(to, f.files.get(path)); f.files.delete(path); } },
    preferences: { getPreferencesSync: () => ({ getSync: (_key, fallback) => fallback, putSync() {}, async flush() {} }) },
    AppStorage: { setOrCreate() {} }, pinnedPing: async (origin, pin) => { f.timed.push([origin, pin]); return f.pings[origin] ?? null; }, pinnedHttpGet: async () => null,
    systemDateTime: { TimeType: { STARTUP: 0 }, getUptime: () => f.uptime },
  };
  f.store = new Function(...Object.keys(storeDeps), storeSource + '\nreturn relayRegions;')(...Object.values(storeDeps));

  const dialerDeps = { ...kit, webSocket: { createWebSocket: () => ({ on() {}, off() {}, close() {} }) },
    hilog: { info() {}, warn() {} } };
  const wire = new Function(...Object.keys(dialerDeps),
    dialerSource + '\nreturn { HarmonyTransportDialer, PinnedRelayTransport, HarmonyRelayTransport };')(...Object.values(dialerDeps));
  const joined = async (origin, pin, token) => {
    const dial = { origin, pin, token };
    f.dials.push(dial);
    return f.answer(dial);
  };
  wire.PinnedRelayTransport.join = (origin, _host, pin, token) => joined(origin, pin, token);
  wire.HarmonyRelayTransport.prototype.join = (origin, _host, token) => joined(origin, null, token);
  f.dialer = new wire.HarmonyTransportDialer();
  f.dialer.pinOf = origin => f.store.officialPinOf(origin);

  f.store.initialize('/cache', {});
  await f.store.tick();
  await f.store.adoptHostRegions(HOST, { type: 'relay.regions', list: f.officialList, regions: [{ id: official.id, rtt: 5 }] });
  f.sponsorsMessage = async (regions, serial) => ({
    type: 'relay.sponsors', list: await f.sign(kit.SPONSOR_LIST_CONTEXT, regions, serial),
    regions: regions.map(({ id }) => ({ id, rtt: 5 })),
  });
  if (sponsors.length > 0) await f.store.adoptHostSponsors(HOST, await f.sponsorsMessage(sponsors));

  const key = await crypto.generateX25519KeyPair();
  const host = await crypto.generateX25519KeyPair();
  f.relay = { id: HOST, urls: [MAIN] };
  // The options AppStore gives a connection.
  f.options = {
    appVersion: '1', osVersion: 'HarmonyOS', device: { name: 'Phone', model: 'Test' },
    getRelayPin: origin => f.store.officialPinOf(origin),
    getSponsorNode: origin => f.store.sponsorNode(origin),
    isRelayBarred: origin => f.store.isRelayBarred(origin),
    isOfficialRelayAllowed: () => f.store.relayOn && f.account.state.status === 'signedIn',
    prepareRelayToken: (refused, onIndependent) => f.store.token(refused ?? '', onIndependent),
    resolveRelayTargets: (relay, options) => f.store.resolveTargets(relay, options),
    onRelayAttempted: (origin, attempt, node) => f.store.dialed(origin, attempt, node),
    getRelayPenalty: origin => f.store.regionPenalty(origin),
    getRelayGroup: origin => f.store.cloudRelayGroup(origin),
  };
  f.dial = async () => {
    f.dials.length = 0;
    const connection = new kit.HostConnection(f.dialer, f.options,
      { onReceive() {}, onDisconnect() {}, onVerificationCode() {} });
    const id = kit.encodeBase64Url(host.publicKey);
    try {
      await connection.prepareRelay({ id, hostKey: id, name: 'Desktop', platform: 'linux', version: '1',
        route: 'relay', addresses: [], relay: f.relay }, key, { timeoutMs: 1000 });
      return null;
    } catch (error) {
      return error;
    } finally {
      connection.disconnect();
      await turn();
    }
  };
  f.dialed = origin => f.dials.filter(dial => dial.origin === origin);
  return f;
}

const nodeOf = token => kit.relayTokenNode(token);

/** Every token went only where it may: a node's own to that node, the account's to official relays. */
function assertTokensKept(f) {
  for (const { origin, token } of f.dials) {
    const node = [nodeA, nodeB].find(entry => entry.origin === origin);
    if (node !== undefined) assert.equal(nodeOf(token), node.id);
    else if (origin === MAIN || origin === official.origin) assert.match(token, /^kr1\./);
    else assert.equal(token, null);
  }
}

test('a host that names its sponsor nodes is dialed through the nearest, by its signed pin and own token', async () => {
  const f = await setup();
  const failure = await f.dial();
  assert.equal(failure.reason, 'offline');
  assert.deepEqual(f.dials.map(dial => dial.origin), [nodeA.origin, nodeB.origin, official.origin, MAIN]);
  assert.deepEqual(f.dials.map(dial => dial.pin), [nodeA.pin, nodeB.pin, official.pin, null]);
  assert.deepEqual(f.dials.map(dial => nodeOf(dial.token)), [nodeA.id, nodeB.id, null, null]);
  assertTokensKept(f);
  assert.equal(f.store.regionName(nodeA.origin), nodeA.id);
});

test('a sponsor node without a token is passed over, and new ones are asked for once a minute', async () => {
  const f = await setup({ tokens: [nodeB.id] });
  const before = f.exchanges;
  const revision = f.store.nodeTokensRevision;
  await f.dial();
  assert.equal(f.dialed(nodeA.origin).length, 0);
  assert.equal(f.dialed(nodeB.origin).length, 1);
  assert.equal(f.dialed(official.origin).length, 1);
  assertTokensKept(f);
  assert.equal(f.exchanges, before + 1);
  assert.equal(f.store.nodeTokensRevision, revision);
  f.tokens.add(nodeA.id);
  await f.dial();
  assert.equal(f.exchanges, before + 1);
  f.uptime += 60_001;
  await f.dial();
  assert.equal(f.exchanges, before + 2);
  assert.equal(f.store.nodeTokensRevision, revision + 1);
  await f.dial();
  assert.equal(nodeOf(f.dialed(nodeA.origin)[0].token), nodeA.id);
});

test('a node token that ran out is not sent, and nothing else is in its place', async () => {
  const f = await setup();
  f.wall += 3_600_000 - 1;
  await f.account.relayToken();
  f.nodeLife = 1000;
  await f.account.renewRelayToken();
  f.wall += 1001;
  f.tokens.clear();
  await f.dial();
  assert.deepEqual(f.dials.map(dial => dial.origin), [official.origin, MAIN]);
  assertTokensKept(f);
});

test('an independently valid sponsor can still dial while the expired main credential is unavailable', async () => {
  const f = await setup();
  const exchange = f.exchange;
  const until = f.wall + 12 * 3600000;
  f.exchange = () => {
    const answer = exchange();
    answer.nodeTokens[nodeA.id].validUntil = until;
    return answer;
  };
  await f.account.renewRelayToken();
  f.wall += 3600000;
  f.exchangeFails = true;
  f.options.prepareRelayToken = async () => null;
  const result = await f.dial();
  assert.equal(result.reason, 'offline');
  assert.deepEqual(f.dials.map(dial => dial.origin), [nodeA.origin]);
  assert.equal(nodeOf(f.dials[0].token), nodeA.id);
  const node = f.store.sponsorNode(nodeA.origin);
  assert.equal(node.expiresAtMs, until);
  f.store.dialed(nodeA.origin, 'refusedNodeToken', { ...node, sessionGeneration: node.sessionGeneration - 1 });
  assert.equal(f.account.nodeToken(nodeA.id), node.token);
});

for (const pending of ['exchange', 'refresh', 'long exchange']) {
  test('a late independent node wakes the current dial during ' + pending, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
    const f = await setup({ sponsors: [nodeA], tokens: [nodeA.id] });
    const read = Promise.withResolvers();
    const network = Promise.withResolvers();
    let saved;
    f.account.relayVault = {
      write(_binding, value) { saved = value; }, remove() {}, readAsync: () => read.promise,
    };
    const issue = f.exchange;
    f.exchange = () => {
      const result = issue();
      result.validUntil = f.wall + 2 * 3600000;
      result.nodeTokens[nodeA.id].validUntil = f.wall + 12 * 3600000;
      return result;
    };
    await f.account.renewRelayToken();
    assert.ok(saved);
    f.wall += 3 * 3600000;
    f.uptime += 3 * 3600000;
    let calls = 0;
    const wait = () => { calls++; return network.promise; };
    if (pending === 'refresh') f.refreshReply = wait;
    else f.exchangeReply = wait;
    f.options.relayCredentialCheck = value => f.store.relayCredentialCheck(value);
    assert.ok(f.reopen());
    const attempt = f.dial();
    try {
      await turn();
      assert.equal(calls, 1);
      assert.deepEqual(f.dials, []);
      // The ordinary connection budget starts once the first grant is available.
      if (pending === 'long exchange') t.mock.timers.tick(1001);
      read.resolve(saved);
      await turn();
      assert.equal(f.store.sponsorNode(nodeA.origin)?.independent, true);
      assert.equal(f.account.usableRelayToken, null);
      assert.deepEqual(f.dials.map(d => d.origin), pending === 'refresh' ? [nodeA.origin] : [nodeA.origin, MAIN]);
      assert.equal(nodeOf(f.dials[0].token), nodeA.id);
      if (pending === 'exchange') assert.equal(f.dials[1].token, 'access');
      assert.equal(calls, 1);
    } finally {
      network.resolve(pending === 'refresh'
        ? { status: 200, body: JSON.stringify({ access_token: 'rotated', refresh_token: 'next', expires_in: 3600 }) }
        : { status: 503, body: '{}' });
      await attempt;
    }
    assert.deepEqual(f.dials.map(d => d.origin), [nodeA.origin, MAIN]);
    assert.equal(f.dials[1].token, pending === 'refresh' ? 'rotated' : 'access');
  });
}

test('failed independent nodes fall back once to main access without waiting for the scoped renewal', async () => {
  const f = await setup();
  f.wall += 61_000;
  f.uptime += 61_000;
  const exchange = f.exchange;
  f.exchange = () => {
    const answer = exchange();
    answer.nodeTokens[nodeA.id].validUntil = f.wall + 12 * 3600000;
    return answer;
  };
  await f.account.renewRelayToken();
  f.wall += 3600000;
  f.uptime += 3600000;
  const renewal = Promise.withResolvers();
  f.account.relayToken = () => renewal.promise;
  f.options.relayCredentialCheck = value => f.store.relayCredentialCheck(value);
  const attempt = f.dial();
  await turn();
  const early = f.dials.slice();
  renewal.resolve(null);
  await attempt;
  assert.deepEqual(early.map(dial => dial.origin), [nodeA.origin, MAIN]);
  assert.equal(nodeOf(early[0].token), nodeA.id);
  assert.equal(early[1].token, 'access');
  assert.equal(f.dials.length, 2);
});

test('renewal while a sponsor socket opens uses the new grant and refuses exactly what was sent', async () => {
  const f = await setup();
  const original = f.account.nodeToken(nodeA.id);
  let sent;
  let rejected;
  const record = f.options.onRelayAttempted;
  f.options.onRelayAttempted = (origin, attempt, node) => {
    if (origin === nodeA.origin && attempt === 'refusedNodeToken') rejected = node?.token;
    record(origin, attempt, node);
  };
  f.dialer.dialRelay = async (origin, id, token, drain, pin, options) => {
    if (origin !== nodeA.origin) throw new kit.HostClosedError('offline');
    f.wall += 61_000;
    f.uptime += 61_000;
    await f.account.renewRelayToken();
    if (options.canSend()) sent = options.credential ? options.credential() : token;
    f.exchangeFails = true;
    throw new kit.HostClosedError('forbidden');
  };
  await f.dial();
  assert.ok(sent && sent !== original && nodeOf(sent) === nodeA.id);
  assert.equal(rejected, sent);
  assert.equal(f.account.nodeToken(nodeA.id), null);
});

test('a node that refuses its token loses that one alone, and the account token is not renewed for it', async () => {
  const f = await setup();
  const refusedTokens = [];
  const prepare = f.options.prepareRelayToken;
  f.options.prepareRelayToken = refused => { refusedTokens.push(refused); return prepare(refused); };
  f.answer = dial => {
    throw new kit.HostClosedError(dial.origin === nodeA.origin ? 'forbidden' : 'offline');
  };
  // What was refused is not sent again, even while no new ones can be had.
  f.exchangeFails = true;
  const failure = await f.dial();
  assert.equal(failure.reason, 'offline');
  assert.deepEqual(refusedTokens, [undefined]);
  assert.equal(f.account.nodeToken(nodeA.id), null);
  assert.equal(nodeOf(f.account.nodeToken(nodeB.id)), nodeB.id);
  await f.dial();
  assert.equal(f.dialed(nodeA.origin).length, 0);
  assert.equal(f.dialed(nodeB.origin).length, 1);
});

test('a late sponsor refusal rejects the sent token and keeps its replacement on disk', async () => {
  const f = await setup();
  const saved = { write(_binding, value) { this.value = value; }, remove() { this.value = null; } };
  f.account.relayVault = saved;
  let sent, replacement;
  f.answer = async dial => {
    if (dial.origin !== nodeA.origin) throw new kit.HostClosedError('offline');
    sent = dial.token;
    await f.account.renewRelayToken();
    replacement = f.account.nodeToken(nodeA.id);
    throw new kit.HostClosedError('forbidden');
  };
  await f.dial();
  assert.ok(sent && replacement && sent !== replacement);
  assert.ok(f.account.nodeToken(nodeA.id) === replacement, 'late refusal removed the replacement');
  assert.ok(JSON.parse(saved.value).nodeTokens[nodeA.id].token === replacement, 'saved replacement changed');
  const exchange = f.exchange;
  f.exchange = () => {
    const answer = exchange();
    answer.nodeTokens[nodeA.id].token = sent;
    return answer;
  };
  await f.account.renewRelayToken();
  assert.ok(!f.account.nodeToken(nodeA.id), 'a refused token returned');
  assert.ok(!JSON.parse(saved.value).nodeTokens[nodeA.id]);
});

test('an official node that refuses the account token has it renewed, and sponsor nodes still get their own', async () => {
  const f = await setup();
  f.answer = dial => {
    throw new kit.HostClosedError(dial.token === 'kr1.account-1' ? 'forbidden' : 'offline');
  };
  await f.dial();
  assert.deepEqual(f.dialed(official.origin).map(dial => dial.token), ['kr1.account-1', 'kr1.account-2']);
  assert.equal(f.dialed(nodeA.origin).length, 2);
  assertTokensKept(f);
});

test('keeping to official nodes, a company policy or signing out leaves every sponsor node alone', async () => {
  for (const [name, change, left] of [
    ['official only', f => f.store.setOfficialOnly(true), [official.origin, MAIN]],
    ['no community relays', f => { f.relay = { ...f.relay, groups: ['official'] }; }, []],
    ['policy', f => {
      f.store.setOfficialRelayAllowed(() => false);
      f.options.isOfficialRelayAllowed = () => false;
    }, []],
    ['signed out', f => f.account.signOut(), []],
  ]) {
    const f = await setup();
    await change(f);
    await f.dial();
    assert.deepEqual(f.dials.map(dial => dial.origin), left, name);
    assertTokensKept(f);
    if (name !== 'no community relays') assert.equal(f.store.sponsorNode(nodeA.origin), null, name);
  }
});

test('company policy and sign-out still dial the owner without requesting account credentials', async () => {
  for (const mode of ['company policy', 'signed out']) {
    const f = await setup();
    if (mode === 'company policy') {
      f.store.setOfficialRelayAllowed(() => false);
      f.options.isOfficialRelayAllowed = () => false;
    } else {
      await f.account.signOut();
    }
    let lookups = 0;
    f.options.prepareRelayToken = async () => { lookups++; return null; };
    f.options.relayCredentialCheck = () => { lookups++; return null; };
    const own = { url: 'https://own.example:7443', pin: pinOf(91) };
    f.relay = { ...f.relay, own };
    await f.dial();
    assert.deepEqual(f.dials, [{ origin: own.url, pin: own.pin, token: null }], mode);
    assert.equal(lookups, 0, mode);
  }
});

test('a sponsor node that its list drops or stops is no longer dialed, and official nodes are', async () => {
  for (const list of [[nodeB], [{ ...nodeA, state: 'probe' }, nodeB]]) {
    const f = await setup();
    await f.store.adoptHostSponsors('another-host', await f.sponsorsMessage(list));
    await f.dial();
    assert.equal(f.store.sponsorNode(nodeA.origin), null);
    assert.equal(f.dialed(nodeA.origin).length, 0);
    assert.equal(f.dialed(official.origin).length, 1);
    assertTokensKept(f);
  }
});

test('sponsor nodes turned on again are timed through their pins, but for one its list dropped', async () => {
  const f = await setup();
  f.store.setOfficialOnly(true);
  await f.store.adoptHostSponsors('another-host', await f.sponsorsMessage([nodeB]));
  f.uptime += 86_400_000;
  f.timed.length = 0;
  f.store.setOfficialOnly(false);
  for (let i = 0; i < 50; i++) await turn();
  const nodes = f.timed.filter(([url]) => [nodeA, nodeB].some(node => url.startsWith(node.origin)));
  assert.deepEqual(nodes, [[nodeB.origin, nodeB.pin]]);
});

test('a node with another certificate is refused before any token, and the next is tried', async () => {
  const f = await setup();
  f.answer = dial => {
    if (dial.origin === nodeA.origin) throw new Error('certificate pin mismatch');
    throw new kit.HostClosedError('offline');
  };
  const failure = await f.dial();
  assert.equal(failure.reason, 'offline');
  assert.equal(f.dialed(nodeA.origin)[0].pin, nodeA.pin);
  assert.equal(f.dialed(official.origin).length, 1);
  assert.equal(f.store.recentFailureCount(nodeA.origin), 1);
});

test('an official node keeps its place from a sponsor entry with its address or its id', async () => {
  for (const entry of [{ ...nodeA, origin: official.origin }, { ...nodeA, id: official.id }]) {
    const f = await setup({ sponsors: [entry], tokens: [nodeA.id, official.id] });
    assert.equal(f.store.sponsorNode(entry.origin), null);
    await f.dial();
    assert.deepEqual(f.dials.map(({ origin, pin }) => [origin, pin]), [[official.origin, official.pin], [MAIN, null]]);
    assertTokensKept(f);
  }
});

test('a relay the host runs at the address of a sponsor node is given no token', async () => {
  const f = await setup();
  f.relay = { ...f.relay, own: { url: nodeA.origin, pin: pinOf(99) } };
  await f.dial();
  assert.deepEqual(f.dialed(nodeA.origin), [{ origin: nodeA.origin, pin: pinOf(99), token: null }]);
});

test('a sponsor node joined while they were turned off is closed and the official ones are dialed', async () => {
  const f = await setup();
  let closed = 0;
  f.answer = dial => {
    if (dial.origin !== nodeA.origin) throw new kit.HostClosedError('offline');
    f.store.setOfficialOnly(true);
    return { close() { closed += 1; }, async send() {}, onFrame() {}, onClose() {} };
  };
  assert.equal((await f.dial()).reason, 'offline');
  assert.equal(closed, 1);
  assert.deepEqual(f.dials.map(dial => dial.origin), [nodeA.origin, official.origin, MAIN]);
});

test('the dialer lets a sponsor node have only the token that names it', async () => {
  const f = await setup();
  const own = { id: nodeA.id, pin: nodeA.pin };
  const dial = (origin, token, pin, options) => f.dialer.dialRelay(origin, HOST, token, undefined, pin, options);
  f.answer = () => 'joined';
  f.dials.length = 0;
  const token = f.nodeToken(nodeA.id);
  const refused = [
    ['another node', nodeA.origin, f.nodeToken(nodeB.id), undefined, { sponsor: own }],
    ['the account', nodeA.origin, 'kr1.account', undefined, { sponsor: own }],
    ['an access token', nodeA.origin, 'access', undefined, { sponsor: own }],
    ['no token', nodeA.origin, null, undefined, { sponsor: own }],
    ['a desktop grant', nodeA.origin, f.nodeToken(nodeA.id, { rd: 1 }), undefined, { sponsor: own }],
    ['an own relay', nodeA.origin, token, pinOf(99), { sponsor: own }],
    ['an own relay, unnamed', nodeA.origin, token, pinOf(99), undefined],
    ['an official node', official.origin, token, undefined, { sponsor: own }],
    ['an official node, unnamed', official.origin, token, undefined, { officialPin: official.pin }],
    ['the main relay', MAIN, token, undefined, { sponsor: own }],
    ['the main relay, unnamed', MAIN, token, undefined, undefined],
  ];
  for (const [name, origin, sent, pin, options] of refused) {
    await assert.rejects(dial(origin, sent, pin, options), undefined, name);
  }
  assert.deepEqual(f.dials, []);
  assert.equal(await dial(nodeA.origin, token, undefined, { sponsor: own }), 'joined');
  assert.deepEqual(f.dials, [{ origin: nodeA.origin, pin: nodeA.pin, token }]);
});

test('only a token that names the node it is listed under is kept', async () => {
  const f = await setup();
  const exchange = f.exchange;
  f.exchange = () => {
    const answer = exchange();
    const expiresAt = f.wall + 60000;
    answer.nodeTokens = {
      's-a': { token: f.nodeToken('s-b'), expiresAt },
      's-b': { token: f.nodeToken('s-b'), expiresAt },
      's-c': { token: 'kr1.account', expiresAt },
      's-d': { token: f.nodeToken('s-d', { rd: 1 }), expiresAt },
      's-e': { token: f.nodeToken('s-e'), expiresAt: f.wall },
      's-f': { token: 'kr2.unreadable.signature', expiresAt },
    };
    return answer;
  };
  await f.account.renewRelayToken();
  assert.deepEqual(['s-a', 's-b', 's-c', 's-d', 's-e', 's-f'].map(id => f.account.nodeToken(id) !== null),
    [false, true, false, false, false, false]);
  await f.account.signOut();
  assert.equal(f.account.nodeToken('s-b'), null);
});

test('LiveHost hands the connection what a sponsor node needs', () => {
  const source = readFileSync(new URL('../main/ets/state/LiveHost.ets', import.meta.url), 'utf8');
  assert.match(source, /getSponsorNode: this\.options\.getSponsorNode,/);
  assert.match(source, /isRelayBarred: this\.options\.isRelayBarred,/);
});

const CACHE = '/cache/relay-regions.json';
const moved = { ...nodeA, origin: 'https://203.0.113.21:7443', pin: pinOf(21) };

/** Whether `f` takes a host's list of `serial` that has node A where it was before it moved. */
async function takesOldList(f, serial) {
  await f.store.adoptHostSponsors(HOST, await f.sponsorsMessage([nodeA], serial));
  await f.dial();
  assertTokensKept(f);
  assert.equal(f.store.sponsorNode(nodeA.origin) !== null, f.dialed(nodeA.origin).length > 0);
  return f.dialed(nodeA.origin).length > 0;
}

test('opened again, the app takes no sponsor list older than the newest it has seen', async () => {
  const before = await setup({ sponsors: [] });
  await before.store.adoptHostSponsors(HOST, await before.sponsorsMessage([moved], 7));
  const f = await setup({ sponsors: [], from: before });
  assert.equal(await takesOldList(f, 6), false);
  assert.equal(f.dialed(official.origin).length, 1);
  // The same list again is no older one.
  await f.store.adoptHostSponsors(HOST, await f.sponsorsMessage([moved], 7));
  await f.dial();
  assert.deepEqual(f.dialed(moved.origin).map(dial => [dial.pin, nodeOf(dial.token)]), [[moved.pin, nodeA.id]]);
});

test('the serial of a sponsor list from the main relay is kept, whatever comes of the official one', async () => {
  for (const officialSerial of [9, 0]) {
    const before = await setup({ sponsors: [] });
    before.officialList = {
      ...await before.sign(kit.REGIONS_CONTEXT, [official], officialSerial),
      sponsors: await before.sign(kit.SPONSOR_LIST_CONTEXT, [moved], 7),
    };
    await before.store.refreshList();
    const f = await setup({ sponsors: [], from: before });
    assert.equal(await takesOldList(f, 6), false, `official serial ${officialSerial}`);
  }
});

test('switching servers keeps the sponsor serial, as it keeps the official one', async () => {
  const before = await setup({ sponsors: [] });
  await before.store.adoptHostSponsors(HOST, await before.sponsorsMessage([moved], 7));
  before.store.onInstanceSwitched();
  assert.equal(await takesOldList(before, 6), false);
  assert.equal(await takesOldList(await setup({ sponsors: [], from: before }), 6), false);
});

test('signing out keeps the sponsor serial, as it keeps the official one', async () => {
  const before = await setup({ sponsors: [] });
  await before.store.adoptHostSponsors(HOST, await before.sponsorsMessage([moved], 7));
  await before.account.signOut();
  before.store.accountChanged();
  await before.store.adoptHostSponsors(HOST, await before.sponsorsMessage([nodeA], 6));
  assert.equal(before.store.sponsorNode(nodeA.origin), null);
  assert.equal(await takesOldList(await setup({ sponsors: [], from: before }), 6), false);
});

test('clearing the data of the app clears the sponsor serial with the official one', async () => {
  const before = await setup({ sponsors: [] });
  await before.store.adoptHostSponsors(HOST, await before.sponsorsMessage([moved], 7));
  assert.deepEqual([...before.files.keys()], [CACHE]);
  assert.equal(JSON.parse(before.files.get(CACHE)).sponsorSerial, 7);
  before.files.clear();
  assert.equal(await takesOldList(await setup({ sponsors: [], from: before }), 6), true);
});

test('a cache from before sponsor serials were kept still gives its official list, and takes any sponsor list', async () => {
  const before = await setup({ sponsors: [] });
  const cache = JSON.parse(before.files.get(CACHE));
  delete cache.sponsorSerial;
  before.files.set(CACHE, JSON.stringify(cache));
  const f = await setup({ sponsors: [], from: before, online: false });
  assert.equal(f.store.signedList().payload, before.officialList.payload);
  assert.equal(await takesOldList(f, 0), true);
  assert.equal(JSON.parse(f.files.get(CACHE)).sponsorSerial, 0);
});
