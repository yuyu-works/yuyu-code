import * as remoteText from '../main/ets/yuyu/YuyuRemoteText.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as pairingCopy from '../main/ets/yuyu/YuyuPairingText.ts';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import { GitHubReferenceWatch } from '../main/ets/state/GitHubReferences.ts';
import { rpcFailureWords } from '../main/ets/yuyu/YuyuServerCopy.ts';
import { rememberComputer, restoreComputer } from '../main/ets/yuyu/parity/YuyuComputersModel.ts';
import { parseDeviceActivityList } from '../main/ets/state/HostAdminProtocol.ts';
import { sameHostAccount } from '../main/ets/state/AgentSettingsModel.ts';
import * as drafts from '../main/ets/state/ComposerDrafts.ts';
import { SLOW_LOOK_MS, SLOW_PING_MS } from '../main/ets/yuyu/YuyuPendingActions.ts';
import { normalizeLoadedDraft } from '../main/ets/state/DraftTypes.ts';
import { SessionSendCoordinator } from '../main/ets/state/SessionSendCoordinator.ts';
import * as languageSync from '../main/ets/state/LanguagePreferenceSync.ts';
import { withSessionChanges, withThread } from '../main/ets/state/SessionUpdates.ts';

const read = path => readFileSync(new URL(`../main/ets/${path}`, import.meta.url), 'utf8');
const source = path => stripTypeScriptTypes(read(path).replace(/^@Observed\r?\n/gm, ''))
  .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');

function gate() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function discoveryFixture() {
  const storage = new Map();
  const requests = [];
  const pinnedRequests = [];
  const account = {
    state: { status: 'signedIn', reading: { account: { id: 'account-one' } } },
    sessionGeneration: 1,
    async clients() { return []; },
    async relayToken() { return null; },
    refuseRelayCredential() {},
  };
  const regions = {
    relayOn: true,
    supportsRelayTokens: null,
    discoveryEndpoints: () => [{ url: kit.RELAY_URL }],
    relayCredentialCheck: token => ({ canSend: () => true, refused: () => account.refuseRelayCredential(token) }),
    officialPinOf: () => null,
    async mainCredential() { return 'fixture-main-credential'; },
  };
  const f = {
    account, regions, requests, pinnedRequests,
    respond: async () => ({ responseCode: 200, result: '{"hosts":[]}' }),
    pinnedRespond: async () => null,
  };
  const http = {
    RequestMethod: { GET: 'GET' }, HttpDataType: { STRING: 'STRING' },
    createHttp: () => ({
      async request(url, options) { requests.push({ url, options }); return f.respond(url, options); },
      destroy() {},
    }),
  };
  const pinnedHttpGet = async (origin, path, pin, headers, timeoutMs) => {
    pinnedRequests.push({ origin, path, pin, headers, timeoutMs });
    return f.pinnedRespond(origin, path, pin, headers, timeoutMs);
  };
  const factory = new Function(...Object.keys(kit), 'pinnedHttpGet', 'http', 'accountSession', 'relayRegions', 'AppStorage',
    source('state/AccountComputers.ets') + '\nreturn { refreshAccountComputers, fetchHosts, ACCOUNT_COMPUTERS_KEY };');
  const loaded = factory(...Object.values(kit), pinnedHttpGet, http, account, regions, {
    get: key => storage.get(key), setOrCreate: (key, value) => storage.set(key, value),
  });
  return Object.assign(f, {
    refresh: loaded.refreshAccountComputers,
    fetchHosts: loaded.fetchHosts,
    state: () => storage.get(loaded.ACCOUNT_COMPUTERS_KEY),
  });
}

test('account discovery includes known keys, uses only the main origin and disables redirects', async () => {
  const f = discoveryFixture();
  const publicKey = kit.encodeBase64Url(new Uint8Array(32));
  f.respond = async () => ({ responseCode: 200, result: JSON.stringify({ hosts: [{
    id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', key: publicKey, name: 'Renamed', platform: 'linux',
  }] }) });
  await f.refresh([{ id: 'saved', publicKey, name: 'Old name', platform: 'linux' }]);
  assert.equal(f.state().status, 'ready');
  assert.deepEqual(f.state().computers.map(row => [row.name, row.state]), [['Renamed', { kind: 'added', hostId: 'saved' }]]);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].url, kit.RELAY_URL + '/v1/hosts');
  assert.equal(f.requests[0].options.maxRedirects, 0);
  assert.equal(f.requests[0].options.maxLimit, 64 * 1024);
});

test('discovery retires a refused credential even when another relay lists hosts', async () => {
  const f = discoveryFixture();
  const refused = [];
  f.account.refuseRelayCredential = value => refused.push(value);
  f.account.relayToken = async () => ({ token: 'kr1.discovery' });
  f.regions.discoveryEndpoints = () => [
    { url: kit.RELAY_URL }, { url: 'https://hk.yuyu-code-relay.anzhiyu.com' },
  ];
  f.respond = async url => url === kit.RELAY_URL + '/v1/hosts'
    ? { responseCode: 403, result: '' } : { responseCode: 200, result: '{"hosts":[]}' };
  await f.refresh([]);
  assert.equal(f.state().status, 'ready');
  assert.deepEqual(refused, ['kr1.discovery']);
});

test('main discovery transport rejects every non-main origin before sending credentials', async () => {
  const f = discoveryFixture();
  for (const origin of ['https://owner.example', kit.RELAY_URL + '/other', kit.RELAY_URL + '.invalid']) {
    assert.equal(await f.fetchHosts(origin, 'fixture-main-credential'), null);
  }
  assert.equal(f.requests.length, 0);
  assert.equal((await f.fetchHosts(kit.RELAY_URL, 'fixture-main-credential')).status, 200);
  assert.equal(f.requests[0].url, kit.RELAY_URL + '/v1/hosts');
});

test('failed relay and account reads expose unavailable while disabled relays make no request', async () => {
  const f = discoveryFixture();
  f.respond = async () => ({ responseCode: 503, result: '' });
  await f.refresh([]);
  assert.equal(f.state().status, 'unavailable');
  f.regions.relayOn = false;
  f.regions.mainCredential = async () => { assert.fail('disabled relay must not request credentials'); };
  await f.refresh([]);
  assert.equal(f.requests.length, 1);
  f.regions.relayOn = true;
  f.regions.mainCredential = async () => 'fixture-main-credential';
  f.account.clients = async () => null;
  f.respond = async () => ({ responseCode: 200, result: '{"hosts":[]}' });
  await f.refresh([]);
  assert.equal(f.state().status, 'unavailable');
});

test('latest discovery wins and sign-out cannot be overwritten by an old response', async () => {
  const f = discoveryFixture();
  const held = gate();
  const dispatched = gate();
  f.respond = async () => { dispatched.resolve(); return held.promise; };
  const old = f.refresh([]);
  await dispatched.promise;
  f.respond = async () => ({ responseCode: 503, result: '' });
  await f.refresh([]);
  held.resolve({ responseCode: 200, result: '{"hosts":[]}' });
  await old;
  assert.equal(f.state().status, 'unavailable');
  const late = gate();
  const sent = gate();
  f.respond = async () => { sent.resolve(); return late.promise; };
  const pending = f.refresh([]);
  await sent.promise;
  f.account.state = { status: 'signedOut', reading: null };
  await f.refresh([]);
  late.resolve({ responseCode: 200, result: '{"hosts":[]}' });
  await pending;
  assert.deepEqual(f.state(), { status: 'signedOut', computers: [] });
});

test('an account switch clears previous rows and drops in-flight discovery data', async () => {
  const f = discoveryFixture();
  const known = [{ id: 'saved', publicKey: '', name: 'Private desktop', platform: 'linux', account: 'account-one' }];
  await f.refresh(known);
  assert.equal(f.state().computers.length, 1);
  const held = gate();
  f.account.state.reading.account.id = 'account-two';
  f.account.clients = async () => held.promise;
  const pending = f.refresh(known);
  assert.deepEqual(f.state(), { status: 'loading', computers: [] });
  held.resolve([]);
  await pending;
  assert.deepEqual(f.state().computers, []);
});

test('main discovery delegates credentials and retries a refusal only once', async () => {
  const f = discoveryFixture();
  const credentials = [];
  f.regions.mainCredential = async (refused = '') => {
    credentials.push(refused);
    return refused === '' ? 'first-main-credential' : 'renewed-main-credential';
  };
  f.respond = async (_url, options) => options.header.Authorization === 'Bearer first-main-credential'
    ? { responseCode: 401, result: '' }
    : { responseCode: 200, result: '{"hosts":[]}' };
  await f.refresh([]);
  assert.equal(f.state().status, 'ready');
  assert.deepEqual(credentials, ['', 'first-main-credential']);
  assert.deepEqual(f.requests.map((r) => r.url), [kit.RELAY_URL + '/v1/hosts', kit.RELAY_URL + '/v1/hosts']);
  assert.ok(f.requests.every((r) => r.options.maxRedirects === 0));
});

test('main discovery bounds repeated refusal and never retries unchanged or missing credentials', async () => {
  for (const renewed of [null, 'same-credential', 'new-credential']) {
    const f = discoveryFixture();
    let asked = 0;
    const refused = [];
    f.account.refuseRelayCredential = token => refused.push(token);
    f.regions.mainCredential = async () => ++asked === 1 ? 'same-credential' : renewed;
    f.respond = async () => ({ responseCode: 401, result: '' });
    await f.refresh([]);
    assert.equal(asked, 2);
    assert.equal(f.requests.length, renewed === 'new-credential' ? 2 : 1);
    assert.deepEqual(refused, renewed === 'new-credential' ? ['same-credential', renewed] : ['same-credential']);
    assert.equal(f.state().status, 'unavailable');
  }
});

test('main discovery never refreshes the next session for a late refusal', async () => {
  const f = discoveryFixture();
  const held = gate();
  const sent = gate();
  let asked = 0;
  f.regions.mainCredential = async () => { asked++; return 'old-credential'; };
  f.respond = async () => { sent.resolve(); return held.promise; };
  const pending = f.refresh([]);
  await sent.promise;
  f.account.sessionGeneration++;
  held.resolve({ responseCode: 401, result: '' });
  await pending;
  assert.equal(asked, 1);
  assert.equal(f.requests.length, 1);
});

test('main discovery drops a credential obtained across same-account re-login', async () => {
  const f = discoveryFixture();
  const held = gate();
  f.regions.mainCredential = async () => held.promise;
  const pending = f.refresh([]);
  f.account.sessionGeneration++;
  held.resolve('old-credential');
  await pending;
  assert.equal(f.requests.length, 0);
});

test('same-account re-login clears discovery rows and drops previous responses', async () => {
  const f = discoveryFixture();
  await f.refresh([{ id: 'saved', publicKey: '', name: 'Desktop', platform: 'linux', account: 'account-one' }]);
  assert.equal(f.state().computers.length, 1);
  const held = gate();
  const sent = gate();
  f.respond = async () => { sent.resolve(); return held.promise; };
  const old = f.refresh([]);
  await sent.promise;
  f.account.sessionGeneration++;
  const clients = gate();
  f.account.clients = async () => clients.promise;
  f.respond = async () => ({ responseCode: 503, result: '' });
  const current = f.refresh([]);
  assert.deepEqual(f.state(), { status: 'loading', computers: [] });
  clients.resolve([]);
  await current;
  held.resolve({ responseCode: 200, result: '{"hosts":[]}' });
  await old;
  assert.equal(f.state().status, 'unavailable');
});

test('main discovery cancels a pending retry after sign-in replacement or relay disable', async () => {
  for (const switchAccount of [false, true]) {
    const f = discoveryFixture();
    const held = gate();
    const retrying = gate();
    f.regions.mainCredential = async (refused = '') => {
      if (refused === '') return 'first-credential';
      retrying.resolve();
      return held.promise;
    };
    f.respond = async () => ({ responseCode: 401, result: '' });
    const pending = f.refresh([]);
    await retrying.promise;
    if (switchAccount) f.account.sessionGeneration++;
    else f.regions.relayOn = false;
    held.resolve('new-credential');
    await pending;
    assert.equal(f.requests.length, 1);
  }
});

function storeFixture(parity = kit.IOS_PARITY_UI) {
  const saved = [];
  const pairings = [];
  const links = [];
  const notices = [];
  const account = {
    state: { status: 'signedIn', reading: { account: { id: 'account-one' } } },
    setLanguage() {},
    async relayToken() { return { token: 'fixture-relay-token' }; },
  };
  const regions = {
    relayOn: true, onStateChange: null,
    isOfficialOrigin: origin => kit.trustedRelay(origin, kit.RELAY_URL),
    async mainCredential() { return 'fixture-main-credential'; },
    async token(refused = '') { return this.mainCredential(refused); },
    resolveEndpoints: () => [kit.RELAY_URL],
    resolveTargets: () => [{ origin: kit.RELAY_URL, pin: null, sendsToken: true }],
    officialPinOf: () => null,
    setHostRoutePreference() {},
    regionName: origin => origin === 'https://hk.yuyu-code-relay.anzhiyu.com' ? 'Hong Kong' : null,
    signedList: () => ({ key: 'fixture', payload: 'fixture', signature: 'fixture' }),
    preferredRegions: () => ['main'],
    accountChanged() { notices.push(['accountChanged']); },
    networkChanged() { notices.push(['networkChanged']); },
    dialed(origin, attempt) { notices.push(['dialed', origin, attempt]); },
    async registerOwnRelays(relays) { notices.push(['own', relays]); },
    async adoptHostOwn(id, raw) { notices.push(['hostOwn', id, raw]); },
    failed(origin) { notices.push(origin === undefined ? ['failed'] : ['failed', origin]); },
    regionPenalty(origin) { return f.penalties?.[origin] ?? 0; },
  };
  const f = { account, regions, saved, pairings, links, notices, reviewId: 0, cleared: [], LiveHost: null, appVersion: '0.1.7',
    key: async () => ({ publicKey: new Uint8Array(32), privateKey: new Uint8Array(32) }) };
  class Pairing {
    constructor(host, key, hello, connect, onStep, group, compression) {
      this.group = group;
      this.target = host;
      this.matches = 0;
      this.onStep = onStep;
      this.key = key;
      this.hello = hello;
      this.connect = connect;
      this.compression = compression;
      pairings.push(this);
    }
    async run() { this.running = true; }
    cancel() { this.cancelled = true; }
    async confirm() { this.matches++; this.onStep({ kind: 'compare', code: '123456', matched: true }); }
  }
  class LiveHost {
    constructor(options, callbacks) { Object.assign(this, { options, callbacks, controls: [], relayUpdates: [], routePrefs: [], retries: 0 }); links.push(this); }
    static async beginPairingReview() { return 'fixture-' + ++f.reviewId; }
    static async clearPairingReview(id) { f.cleared.push(id); }
    async discardPairing() { this.disconnect(); }
    static async savePairedHost(host, privateKey) { saved.push(host); if (f.save) await f.save(); }
    static async updatePairedHost(host) { saved.push({ updated: host }); }
    static async loadPairedHosts() { return { hosts: [], unreadable: [], copied: [], copyProblem: '' }; }
    static async forgetHost() {}
    setForeground() {}
    setDesktopLocked(locked) { this.desktopLocked = locked; }
    networkChanged() {}
    accountChanged() { this.accountChanges = (this.accountChanges ?? 0) + 1; }
    relayChanged() {}
    relayRegionsChanged() { this.regionChanges = (this.regionChanges ?? 0) + 1; }
    relayDrained(origin) { this.drained = (this.drained ?? []).concat(origin); }
    setRelayPreference(pref) { this.routePrefs.push(pref); }
    updateHostRelay(relay, lastRelay) { this.relayUpdates.push({ relay, lastRelay }); }
    retry() { this.retries++; }
    disconnect() {}
    async sendControl(raw) { this.controls.push(JSON.parse(raw)); }
  }
  f.LiveHost = LiveHost;
  class CompressionStub {}
  const deps = { ...kit, ...languageSync, ...drafts, sameHostAccount, GitHubReferenceWatch, IOS_PARITY_UI: parity,
    forgetHomeModes() {}, forgetBotChatOrder() {}, pruneBotChatOrdersForHost() { return false; },
    PreferencesDraftStorage: class { read() { return ''; } async write() {} },
    currentHostStorageScope: () => f.currentHostStorageScope?.() ?? 'official',
    parseDeviceActivityList, HostCallError, normalizeLoadedDraft, SessionSendCoordinator, withSessionChanges, withThread,
    AccountPairing: Pairing, LiveHost, accountSession: account, relayRegions: regions,
    accountTransport: { request: (...args) => f.lookup(...args) },
    APPEARANCE_KEY_LANGUAGE: 'appearance.language',
    deleteAppearancePref: key => { f.deletedPrefs = (f.deletedPrefs ?? []).concat(key); },
    writeAppearancePref: (key, value) => { f.appearancePrefs = (f.appearancePrefs ?? []).concat([[key, value]]); },
    securityLock: { get isLocked() { return f.appLocked === true; } },
    daemonRequests: { run: (...args) => f.daemonRun(...args) },
    HarmonyTransportDialer: class {},
    HarmonyChannelCompression: CompressionStub,
    i18n: { System: { getSystemLanguage: () => 'en', setAppPreferredLanguage: () => {} } },
    themeStore: { refreshLanguage: () => {} },
    refreshAccount: async () => {},
    dialAccountHost: async (_target, _dialer, options) => { f.dialOptions = options; return null; },
    dialOwnRelayHost: async (target, dialer, options) => {
      f.ownDialCalls = (f.ownDialCalls ?? []).concat([{ target, dialer }]);
      const origin = target.ownRelayOrigin;
      const access = options?.ownRelayAccess;
      return { origin, transport: { relayCurrent: access && (() => access.allows(origin)) } };
    },
    ownRelayDiscoveryStore: {
      saveLink: async (raw) => { f.savedOwnLinks = (f.savedOwnLinks ?? []).concat([raw]); return { ok: true }; },
      clearLink: async () => { f.clearedOwnLinks = (f.clearedOwnLinks ?? 0) + 1; },
      getSummary: () => ({ configured: false, url: '', label: '', pin: '', pinned: false, keyTail: '' }),
    },
    getAppVersionName: () => f.appVersion,
    deviceKey: () => f.key(), deviceInfo: { marketName: 'Test', osFullName: 'HarmonyOS' },
    refreshAccountComputers: async known => {
      notices.push(['discovery', known]);
      return f.discoveredHosts ? f.discoveredHosts(known) : null;
    },
    refreshOwnRelayComputers: async known => {
      notices.push(['ownDiscovery', known]);
    } };
  const Store = new Function(...Object.keys(deps), source('state/AppStore.ets') + '\nreturn AppStore;')(...Object.values(deps));
  f.store = new Store();
  return f;
}

function sessionFixture(parity) {
  const { store } = storeFixture(parity);
  const host = { id: 'host', name: 'Desk', platform: 'linux', addresses: [], signal: 'connected' };
  const link = store.newLink(host.id);
  store.connections.set(host.id, link);
  store.hosts = [host];
  store.activeSessionId = store.readySession = 'host/s1';
  store.activeHost = host;
  store.scheduleHeld = store.scheduleNotificationSync = store.refreshPendingAsks = store.countSessionOpen = () => {};
  store.refreshWorkflowSuggestions = store.refreshBrowserTabs = async () => {};
  store.loadDraft = () => ({ text: '', held: [] });
  const calls = [];
  const cancelled = [];
  const client = new HostSessions(host.id, host.name, async raw => {
    const request = JSON.parse(raw);
    // State-only calibration is independent of the thread snapshot being resynchronized.
    if (request.method === 'sessions.snapshot' && request.params.from === Number.MAX_SAFE_INTEGER) {
      client.receive({ type: 'response', id: request.id, result: {} });
    } else calls.push(request);
  }, update => store.receiveUpdate(host.id, update), id => cancelled.push(id), slow => store.setHostSlow(host.id, slow));
  store.clients.set(host.id, client);
  const send = message => link.callbacks.onReceive(JSON.stringify(message));
  const requests = method => calls.filter(req => req.method === method);
  const snapshots = () => requests('sessions.snapshot');
  const shows = () => requests('sessions.show');
  const answer = (request, error) => send(error
    ? { type: 'error', id: request.id, error: { code: error, message: 'try again' } }
    : { type: 'response', id: request.id, result: null });
  const resync = seq => send({ type: 'resync', sessionId: 's1', seq });
  async function reply(seq, markdown, request = snapshots().at(-1)) {
    const id = request.id;
    if (seq === null) send({ type: 'error', id, error: { code: 'unavailable', message: 'try again' } });
    else send({ type: 'response', id, result: {
      session: { id: request.params.sessionId, agentId: 'claude', status: 'ready', projectPath: '/repo' }, seq,
      entries: [{ kind: 'agent', id: 'entry', at: 1000, markdown }],
    } });
    await new Promise(resolve => setImmediate(resolve));
  }
  return { store, host, link, client, calls, cancelled, requests, send, answer, snapshots, shows, resync, reply };
}

test('host state pauses slow probes and resumes only for outstanding actions', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = sessionFixture();
  const { store, client, host, link } = f;
  store.savedHosts.set(host.id, host);
  stubSessionRefresh(f);
  const probes = () => f.requests('projects.noProject');
  const resume = () => {
    link.callbacks.onConnected(host, true, 'phone');
    f.answer(f.shows().at(-1));
  };
  const request = client.wire.sessionAction('cancel', 's1');
  const action = client.call(request);
  t.after(async () => {
    client.close();
    await Promise.allSettled([action]);
  });

  for (const signal of ['reconnecting', 'unreachable', 'offline']) {
    link.callbacks.onState(signal);
    t.mock.timers.tick(2 * SLOW_LOOK_MS);
    assert.equal(probes().length, 0, signal);
    resume();
  }
  t.mock.timers.tick(SLOW_LOOK_MS);
  assert.equal(probes().length, 1);
  t.mock.timers.tick(SLOW_PING_MS);
  assert.equal(store.isHostSlow(host.id), true);

  link.callbacks.onState('reconnecting');
  assert.deepEqual(f.cancelled, [probes()[0].id]);
  assert.equal(client.isSlow, false);
  assert.equal(store.isHostSlow(host.id), false);
  resume();
  t.mock.timers.tick(SLOW_LOOK_MS);
  assert.equal(probes().length, 2);
  t.mock.timers.tick(SLOW_PING_MS);
  assert.equal(store.isHostSlow(host.id), true);

  link.callbacks.onState('offline');
  assert.deepEqual(f.cancelled, probes().map(probe => probe.id));
  f.answer(request);
  await action;
  resume();
  t.mock.timers.tick(2 * SLOW_LOOK_MS);
  assert.equal(probes().length, 2);
  assert.equal(store.isHostSlow(host.id), false);
});

test('session visibility retries a busy show after the previous empty set was accepted', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = sessionFixture();
  f.store.closeSession();
  f.answer(f.shows()[0]);
  await new Promise(resolve => setImmediate(resolve));
  const opening = f.store.openSession('host/s2');
  f.answer(f.requests('sessions.watch')[0]);
  await f.reply(1, 'ready', f.requests('sessions.open')[0]);
  await opening;
  assert.equal(f.store.readySession, 'host/s2');
  assert.deepEqual(f.shows().map(r => r.params.sessionIds), [[], ['s2']]);
  f.answer(f.shows()[1], 'busy');
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(999);
  assert.equal(f.shows().length, 2);
  t.mock.timers.tick(1);
  assert.deepEqual(f.shows()[2]?.params, { sessionIds: ['s2'], patchResync: true });
  f.answer(f.shows()[2]);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(120000);
  assert.equal(f.shows().length, 3);
});

test('session visibility serializes updates and never retries a screen after leaving it', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = sessionFixture();
  const opening = f.store.openSession('host/s2');
  f.answer(f.requests('sessions.watch')[0]);
  await f.reply(1, 'ready', f.requests('sessions.open')[0]);
  await opening;
  assert.deepEqual(f.shows().map(r => r.params.sessionIds), [[]]);
  f.answer(f.shows()[0], 'busy');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.shows().map(r => r.params.sessionIds), [[], ['s2']]);
  f.answer(f.shows()[1], 'busy');
  await new Promise(resolve => setImmediate(resolve));
  f.store.closeSession();
  f.answer(f.shows()[2]);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(120000);
  assert.deepEqual(f.shows().map(r => r.params.sessionIds), [[], ['s2'], []]);
});

test('session visibility retries an unanswered show and cancels the retry on disconnect', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = sessionFixture();
  f.store.closeSession();
  t.mock.timers.tick(60000);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(1000);
  assert.deepEqual(f.shows().map(r => r.params.sessionIds), [[], []]);
  f.answer(f.shows()[1], 'busy');
  await new Promise(resolve => setImmediate(resolve));
  f.link.callbacks.onState('reconnecting');
  t.mock.timers.tick(60000);
  assert.equal(f.shows().length, 2);
});

test('session resync expires an unanswered snapshot and ignores the late reply', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = sessionFixture();
  f.resync(2);
  const expired = f.snapshots()[0];
  t.mock.timers.tick(60000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.store.threadError, 'host/s1');
  assert.equal(f.store.sessionSyncPending, true);
  assert.equal(f.store.readySession, null);
  assert.equal(f.client.calls.size, 0);
  assert.equal(f.client.wire.pending.size, 0);
  const probes = f.requests('projects.noProject');
  assert.equal(probes.length, 1);
  assert.deepEqual(f.cancelled.toSorted(), [expired.id, probes[0].id].toSorted());
  t.mock.timers.tick(1000);
  assert.equal(f.snapshots().length, 2);
  await f.reply(2, 'current');
  await f.reply(3, 'late', expired);
  assert.equal(f.store.activeThread.entries[0].text, 'current');
  assert.equal(f.store.readySession, 'host/s1');
  assert.equal(f.store.sessionSyncPending, false);
});

test('host call deadlines cancel only the listed methods at 60 or 120 seconds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const minute = ['sessions.watch', 'sessions.snapshot', 'sessions.show', 'worktrees.setupLog',
    'worktrees.retrySetup', 'worktrees.skipSetup', 'roles.listEditable', 'roles.save', 'roles.delete',
    'sshVault.discoverConfig', 'sshVault.get', 'sshVault.importServers'];
  const twoMinutes = ['sessions.open', 'sessions.importBatch', 'sessions.discoverImportable', 'storage.clean', 'storage.scan'];
  const methods = [...minute, ...twoMinutes, 'files.write', 'fs.write', 'sessions.list', 'rolesExtra.list'];
  const expired = [];
  const client = new HostSessions('host', 'Mac', async () => {}, () => {}, id => expired.push(id));
  client.setConnected(false); // Keep slow-line probes out of the deadline checks.
  t.after(() => client.close());
  const requests = methods.map(method => client.wire.request(method, {}));
  const calls = requests.map(request => client.call(request).catch(error => error.message));
  t.mock.timers.tick(59999);
  assert.deepEqual(expired, []);
  t.mock.timers.tick(1);
  assert.deepEqual(expired, requests.slice(0, minute.length).map(r => r.id));
  t.mock.timers.tick(59999);
  assert.equal(expired.length, minute.length);
  t.mock.timers.tick(1);
  const timed = minute.length + twoMinutes.length;
  assert.deepEqual(expired, requests.slice(0, timed).map(r => r.id));
  client.close();
  assert.deepEqual(await Promise.all(calls), methods.map((_, i) => i < timed ? 'Request timed out' : 'host_restarted'));
});

test('session resync during a stalled open keeps the gap until a fresh read succeeds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = sessionFixture();
  const opening = f.store.openSession('host/s2');
  f.answer(f.shows()[0]);
  f.answer(f.requests('sessions.watch')[0]);
  const expired = f.requests('sessions.open')[0];
  f.send({ type: 'resync', sessionId: 's2', seq: 4 });
  t.mock.timers.tick(119999);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.store.threadError, null);
  t.mock.timers.tick(1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.store.threadError, 'host/s2');
  assert.equal(f.store.sessionSyncPending, true);
  await opening;
  t.mock.timers.tick(1000);
  assert.equal(f.requests('sessions.open').length, 2);
  f.answer(f.requests('sessions.watch')[1]);
  await f.reply(4, 'current', f.requests('sessions.open')[1]);
  await f.reply(5, 'late', expired);
  assert.equal(f.store.activeThread.entries[0].text, 'current');
  assert.equal(f.store.readySession, 'host/s2');
  assert.equal(f.store.sessionSyncPending, false);
});

test('session resync retains the highest sequence while a snapshot is in flight', async () => {
  const f = sessionFixture();
  f.resync(1);
  f.resync(2);
  f.resync(1);
  assert.equal(f.snapshots().length, 1);
  await f.reply(1, 'old');
  assert.equal(f.store.activeThread.entries[0].text, 'old');
  assert.equal(f.store.readySession, null);
  assert.equal(f.snapshots().length, 2);
  await f.reply(2, 'old' + 'x'.repeat(300 * 1024));
  assert.equal(f.store.activeThread.entries[0].text.length, 307203);
  assert.equal(f.store.readySession, 'host/s1');
  assert.equal(f.store.threadError, null);
  f.send({ type: 'resync', sessionId: 'other', seq: 3 });
  f.resync(2);
  assert.equal(f.snapshots().length, 2);
});

test('session resync retries a failed final snapshot without another event', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = sessionFixture();
  f.resync(1);
  await f.reply(null);
  assert.equal(f.store.readySession, null);
  assert.equal(f.store.threadError, 'host/s1');
  assert.equal(f.snapshots().length, 1);
  t.mock.timers.tick(1000);
  assert.equal(f.snapshots().length, 2);
  await f.reply(1, 'recovered');
  assert.equal(f.store.activeThread.entries[0].text, 'recovered');
  assert.equal(f.store.readySession, 'host/s1');
  assert.equal(f.store.threadError, null);
  t.mock.timers.tick(60000);
  assert.equal(f.snapshots().length, 2);
});

test('session resync follows up a legacy invalidation without reloading an already covered sequence', async () => {
  const f = sessionFixture();
  f.resync(1);
  f.resync(2);
  await f.reply(2, 'current');
  assert.equal(f.snapshots().length, 1);
  f.send({ type: 'resync' });
  f.send({ type: 'resync' });
  await f.reply(3, 'old');
  assert.equal(f.snapshots().length, 3);
  await f.reply(4, 'current again');
  assert.equal(f.store.activeThread.entries[0].text, 'current again');
  assert.equal(f.store.readySession, 'host/s1');
});

test('session resync stops backing off when the watch closes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = sessionFixture();
  f.send({ type: 'resync' });
  await f.reply(null);
  t.mock.timers.tick(1000);
  assert.equal(f.snapshots().length, 2);
  await f.reply(null);
  t.mock.timers.tick(1000);
  assert.equal(f.snapshots().length, 2);
  f.store.closeSession();
  t.mock.timers.tick(60000);
  assert.equal(f.snapshots().length, 2);
});

function stubSessionRefresh(f) {
  for (const method of ['refreshHostAgents', 'refreshHostProjects', 'refreshHostModelProviders', 'syncRelayPrefer',
    'refreshArtifacts', 'refreshDevices', 'loadHostList', 'refreshTasks', 'refreshRoutines', 'refreshWorkflows',
    'refreshBots', 'refreshSshServers', 'refreshAgentInbox', 'refreshPendingDiscovery', 'refreshHostSettings',
    'refreshStarState', 'reconcileHostUpdateOnConnect']) {
    f.store[method] = async () => {};
  }
}

test('session resync opts in again when resuming a ready session', async () => {
  const f = sessionFixture();
  stubSessionRefresh(f);
  f.store.showHost = () => {};
  f.store.connected(f.host, true, 'phone');
  assert.deepEqual(f.calls.find(r => r.method === 'sessions.show')?.params, { sessionIds: ['s1'], patchResync: true });
  assert.equal(f.snapshots().length, 0);
  f.store.closeSession();
  f.calls.length = 0;
  f.store.connected(f.host, true, 'phone');
  assert.deepEqual(f.calls.find(r => r.method === 'sessions.show')?.params, { sessionIds: [], patchResync: true });
  f.answer(f.shows()[0]);
  await new Promise(resolve => setImmediate(resolve));
  f.client.close();
});

async function pairingPreview(store) {
  for (let i = 0; i < 200 && ['preparing', 'resolving'].includes(store.pairing.step); i++) {
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  assert.equal(store.pairing.step, 'review');
  return store.pairing.preview;
}

test('a short code authorizes lookup only and its target still needs Pair and matching digits', async () => {
  const f = daemonFixture();
  const lookup = gate();
  const paired = gate();
  const sent = [];
  f.lookup = async (...args) => { sent.push(args); return lookup.promise; };
  f.link.pair = async raw => {
    assert.equal(raw, f.raw);
    f.calls.push(['pair']);
    f.link.callbacks.onVerificationCode('123456');
    return paired.promise;
  };
  f.link.confirmPairing = matched => f.calls.push(['match', matched]);
  const done = f.store.submitPairingLink('k7m9 p4x2');
  const code = await pairingPreview(f.store);
  assert.equal(code.code, 'K7M9-P4X2');
  assert.equal(sent.length, 0);
  f.store.answerPairingReview(code.id, true);
  f.store.answerPairingReview(code.id, true);
  await Promise.resolve();
  assert.equal(f.store.pairing.step, 'resolving');
  assert.equal(sent.length, 1);
  assert.deepEqual(JSON.parse(sent[0][3]), { code: 'K7M9-P4X2' });
  lookup.resolve({ status: 200, body: JSON.stringify({ link: f.raw }) });
  const target = await pairingPreview(f.store);
  assert.notEqual(target.id, code.id);
  assert.deepEqual(target.addresses, ['127.0.0.1:4831']);
  assert.match(target.fingerprint, /^[a-f0-9]{4}( [a-f0-9]{4}){3}$/);
  assert.ok(!JSON.stringify(f.store.pairing).includes(f.raw.split('#')[1]));
  f.store.answerPairingReview(code.id, true);
  await f.store.confirmPairing();
  assert.deepEqual(f.events(), []);
  f.store.answerPairingReview(target.id, true);
  f.store.answerPairingReview(target.id, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.events(), ['pair']);
  assert.equal(f.store.pairing.step, 'verifying');
  assert.equal(f.store.pairing.verificationCode, '123456');
  await f.store.confirmPairing();
  assert.deepEqual(f.calls.at(-1), ['match', true]);
  f.store.closePairingSheet();
  paired.resolve(f.host);
  assert.equal(await done, false);
  assert.equal(f.store.savedHosts.size, 0);
});

test('the same short code and target prompts cover scanned, pasted and opened pairing links', async () => {
  const f = daemonFixture();
  const scanner = load('state/PairingScanner.ets', kit);
  const sent = [];
  f.lookup = async (...args) => { sent.push(args); return { status: 404 }; };
  for (const prefix of [kit.PAIRING_URL, 'yuyu://pairing']) {
    const code = prefix + '#k7m9p4x2';
    const full = prefix + '#' + f.raw.split('#')[1];
    for (const uri of [code, full]) {
      const opened = kit.parseExternalDeepLink(uri);
      assert.equal(opened?.kind, 'pairing_link');
      assert.equal(scanner.isValidPairingInput(uri), true);
      const done = f.store.submitPairingLink(opened.rawUri);
      const preview = await pairingPreview(f.store);
      if (uri === code) assert.equal(preview.code, 'K7M9-P4X2');
      else assert.deepEqual(preview.addresses, ['127.0.0.1:4831']);
      f.store.answerPairingReview(preview.id, false);
      assert.equal(await done, false);
    }
  }
  for (const uri of ['https://other.test/pair#K7M9-P4X2', 'yuyu://pairing?code=K7M9-P4X2', 'yuyu://pairing#bad']) {
    assert.equal(scanner.isValidPairingInput(uri), false);
    assert.equal(await f.store.submitPairingLink(uri), false);
    assert.equal(f.store.pairing.errorMessage, 'invalid_link');
  }
  assert.deepEqual(sent, []);
  assert.deepEqual(f.events(), []);
});

test('a replaced or cancelled link cannot dial from a stale pairing button or lookup', async () => {
  const f = daemonFixture();
  const lookup = gate();
  f.lookup = async () => lookup.promise;
  const old = f.store.submitPairingLink('K7M9-P4X2');
  const code = await pairingPreview(f.store);
  f.store.answerPairingReview(code.id, true);
  await Promise.resolve();
  const next = f.store.submitPairingLink(f.raw);
  const first = await pairingPreview(f.store);
  lookup.resolve({ status: 200, body: JSON.stringify({ link: f.raw }) });
  assert.equal(await old, false);
  assert.equal(f.store.pairing.preview.id, first.id);
  const latest = f.store.submitPairingLink(f.raw);
  const second = await pairingPreview(f.store);
  assert.equal(await next, false);
  assert.notEqual(first.id, second.id);
  f.store.answerPairingReview(first.id, true);
  f.store.answerPairingReview(first.id, false);
  assert.equal(f.store.pairing.preview.id, second.id);
  f.store.answerPairingReview(second.id, false);
  f.store.answerPairingReview(second.id, true);
  assert.equal(await latest, false);
  assert.equal(f.store.pairing.active, false);
  assert.deepEqual(f.events(), []);
});

test('pairing review belongs to the current account, server and foreground', async () => {
  for (const interrupt of [
    f => f.account.sessionGeneration++,
    f => { f.account.state.reading.account.id = 'new'; },
    f => { f.currentHostStorageScope = () => 'company'; },
    f => { f.store.onAddComputerRefused = () => true; },
    f => f.store.setDesktopLocked(true),
    f => f.store.setForeground(false),
    f => { f.appLocked = true; },
  ]) {
    const f = daemonFixture();
    const done = f.store.submitPairingLink(f.raw);
    const target = await pairingPreview(f.store);
    interrupt(f);
    f.store.answerPairingReview(target.id, true);
    assert.equal(await done, false);
    assert.equal(f.store.pairing.active, false);
    assert.deepEqual(f.events(), []);
  }
});

function openPairingSheet(f, overrides) {
  const parts = { ...kit, ...pairingCopy, ...load('theme/SystemTabletStrings.ets'), ...load('theme/Typography.ets') };
  const { PairingSheet } = load('pages/PairingSheet.ets', {
    ...parts, ...load('components/YuyuControls.ets', parts),
    accountSession: f.account, securityLock: { get isLocked() { return f.appLocked === true; } }, ...overrides,
  });
  return open(PairingSheet, {
    store: f.store, palette: {}, strings: load('theme/Strings.ets').stringsFor('en'),
    getUIContext: () => ({ getHostContext: () => ({}) }),
  });
}

test('pairing sheet reviews the exact addresses and fingerprint and ignores taps carried over from input', async () => {
  const f = daemonFixture();
  let now = 1000;
  const sheet = openPairingSheet(f, { Date: { now: () => now } });
  const link = kit.pairingLink({
    ...kit.parsePairingLink(f.raw),
    hostKey: Uint8Array.from({ length: 32 }, (_, i) => i),
    addresses: [{ host: '::1', port: 4822 }, { host: 'desk.test', port: 7000 }],
    relay: { id: 'a'.repeat(26), urls: [kit.RELAY_URL], own: { url: 'https://relay.test:444' } },
  });
  const first = f.store.submitPairingLink(link);
  const preview = await pairingPreview(f.store);
  assert.equal(preview.fingerprint, '630d cd29 66c4 3366');
  const words = textOn(sheet);
  assert.ok(words.includes('[::1]:4822') && words.includes(preview.fingerprint));
  assert.ok(words.includes('Official relay') && words.includes('relay.test:444'));
  assert.ok(!words.includes('desk.test') && !words.includes(link.split('#')[1]));
  const button = label => controls(sheet).find(c => c.label === label).press;
  button('1 more')();
  assert.ok(textOn(sheet).includes('desk.test:7000'));
  const oldPress = button('Pair');
  oldPress();
  await Promise.resolve();
  assert.equal(f.store.pairing.step, 'review');
  now += 600;
  const second = f.store.submitPairingLink(f.raw);
  assert.equal(await first, false);
  await pairingPreview(f.store);
  assert.ok(textOn(sheet).includes('127.0.0.1:4831'));
  assert.ok(!textOn(sheet).includes('relay.test'));
  oldPress();
  button('Pair')();
  await Promise.resolve();
  assert.equal(f.store.pairing.step, 'review');
  now += 500;
  f.link.pairingDaemon = null;
  button('Pair')();
  assert.equal(await second, true);
});

function pairingScanner(startScanForResult) {
  return load('state/PairingScanner.ets', {
    ...kit, canIUse: () => true, scanCore: { ScanType: { QR_CODE: 1 } }, scanBarcode: { startScanForResult },
  });
}

function scanButton(sheet) {
  return controls(sheet).find(c => c.label.endsWith(sheet.strings.pairScanQr)).press;
}

for (const source of ['link', 'scan']) {
  test(`scan again after an expired short code from a ${source} and review the new target`, async () => {
    const f = daemonFixture();
    f.lookup = async () => ({ status: 404 });
    const uri = 'yuyu://pairing#K7M9-P4X2';
    let scans = 0;
    const scanner = pairingScanner(async () => {
      scans++;
      return { originalValue: source === 'scan' && scans === 1 ? uri : f.raw };
    });
    f.store.openPairingSheet();
    const sheet = openPairingSheet(f, scanner);
    if (source === 'link') void f.store.submitPairingLink(kit.parseExternalDeepLink(uri).rawUri);
    else scanButton(sheet)();
    await new Promise(resolve => setImmediate(resolve));
    const code = await pairingPreview(f.store);
    assert.equal(code.code, 'K7M9-P4X2');
    f.store.answerPairingReview(code.id, true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.store.pairing.errorMessage, 'code_not_found');

    scanButton(sheet)();
    assert.equal(scans, source === 'scan' ? 2 : 1);
    await new Promise(resolve => setImmediate(resolve));
    const target = await pairingPreview(f.store);
    assert.deepEqual(target.addresses, ['127.0.0.1:4831']);
    assert.deepEqual(f.events(), []);
    f.store.answerPairingReview(target.id, false);
  });
}

async function failedCodeSheet(source, status = 404) {
  const f = daemonFixture();
  const input = source === 'scan' ? 'yuyu://pairing#K7M9-P4X2' : 'k7m9 p4x2';
  const rescan = gate();
  const clipboard = gate();
  let reads = 0;
  let firstScan = source === 'scan';
  let lookups = 0;
  f.lookup = async () => { lookups++; return { status }; };
  f.store.openPairingSheet();
  const scanner = pairingScanner(async () => {
    if (!firstScan) return rescan.promise;
    firstScan = false;
    return { originalValue: input };
  });
  const sheet = openPairingSheet(f, {
    ...scanner, PasteButtonOnClickResult: { SUCCESS: 1 },
    pasteboard: { getSystemPasteboard: () => ({ getData() { reads++; return clipboard.promise; } }) },
  });
  const edit = value => all(sheet, 'TextInput')[0].onChange[0](value);
  if (source === 'scan') {
    scanButton(sheet)();
    await new Promise(resolve => setImmediate(resolve));
  } else {
    edit(input);
    controls(sheet).find(c => c.label === sheet.strings.pairConnect).press();
  }
  const code = await pairingPreview(f.store);
  assert.equal(code.code, 'K7M9-P4X2');
  f.store.answerPairingReview(code.id, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.store.pairing.errorMessage, status === 404 ? 'code_not_found' : 'rate_limited');
  assert.equal(lookups, 1);
  assert.equal(sheet.linkInput, input);
  const paste = () => {
    all(sheet, 'PasteButton')[0].onClick[0]({}, 1);
    assert.equal(reads, 1);
  };
  const finishPaste = async (value = input) => {
    clipboard.resolve({ getPrimaryText: () => value });
    await new Promise(resolve => setImmediate(resolve));
  };
  const finishScan = async value => {
    const failure = f.store.pairing;
    const sent = lookups;
    assert.equal(sheet.scanning, true);
    if (value === undefined) rescan.reject(Object.assign(new Error('Cancelled'), { code: 1000500002 }));
    else rescan.resolve({ originalValue: value });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.store.pairing, failure);
    assert.equal(sheet.scanning, false);
    assert.equal(lookups, sent);
    assert.deepEqual(f.events(), []);
  };
  return { sheet, input, edit, paste, finishPaste, rescan, finishScan, store: f.store, raw: f.raw };
}

for (const source of ['scan', 'input']) {
  test(`cancelling a rescan clears only the expired short code from ${source}`, async () => {
    const { sheet, finishScan } = await failedCodeSheet(source);
    scanButton(sheet)();
    await finishScan();
    assert.equal(sheet.linkInput, '');
    assert.ok(!controls(sheet).some(c => c.label === 'Try again'));
  });
}

for (const when of ['before', 'after']) {
  test(`an earlier paste finishing ${when} a rescan cannot replace the new target`, async () => {
    const { sheet, paste, finishPaste, rescan, store, raw } = await failedCodeSheet('input');
    paste();
    scanButton(sheet)();
    if (when === 'before') await finishPaste();
    rescan.resolve({ originalValue: raw });
    await new Promise(resolve => setImmediate(resolve));
    const target = await pairingPreview(store);
    if (when === 'after') await finishPaste();
    assert.deepEqual(target.addresses, ['127.0.0.1:4831']);
    assert.equal(store.pairing.preview, target);
    assert.equal(sheet.linkInput, raw);
    store.answerPairingReview(target.id, false);
  });

  test(`an earlier paste finishing ${when} rescan cancellation cannot restore an expired code`, async () => {
    const { sheet, paste, finishPaste, finishScan } = await failedCodeSheet('input');
    paste();
    scanButton(sheet)();
    if (when === 'before') await finishPaste();
    await finishScan();
    if (when === 'after') await finishPaste();
    assert.equal(sheet.linkInput, '');
    assert.ok(!controls(sheet).some(c => c.label === 'Try again'));
  });
}

test('a paste started after a rescan takes precedence even while the clipboard is pending', async () => {
  const { sheet, paste, finishPaste, finishScan, raw } = await failedCodeSheet('input');
  scanButton(sheet)();
  paste();
  await finishScan(raw);
  await finishPaste('M7K9-P4X2');
  assert.equal(sheet.linkInput, 'M7K9-P4X2');
});

test('cancelling a rescan preserves edits before and during scanning and a rate-limited code', async () => {
  for (const when of ['before', 'during', 'retyped', 'rate-limited']) {
    const { sheet, input, edit, finishScan } = await failedCodeSheet('input', when === 'rate-limited' ? 429 : 404);
    if (when === 'before' || when === 'retyped') edit('R7M9-P4X2');
    if (when === 'retyped') edit(input);
    scanButton(sheet)();
    if (when === 'during') edit('R7M9-P4X2');
    await finishScan();
    assert.equal(sheet.linkInput, when === 'before' || when === 'during' ? 'R7M9-P4X2' : input, when);
  }
});

test('cancelling a rescan after a separate lookup leaves the previous input alone', async () => {
  const { sheet, store, input, finishScan } = await failedCodeSheet('input');
  const next = store.submitPairingLink('M7K9-P4X2');
  store.answerPairingReview((await pairingPreview(store)).id, true);
  await next;
  assert.equal(store.pairing.errorMessage, 'code_not_found');
  scanButton(sheet)();
  await finishScan('');
  assert.equal(sheet.linkInput, input);
});

test('a late rescan cannot replace retyped input or start another review', async () => {
  const { sheet, input, edit, finishScan } = await failedCodeSheet('scan');
  scanButton(sheet)();
  edit('');
  edit(input);
  await finishScan('M7K9-P4X2');
  assert.equal(sheet.linkInput, input);
});

test('scan respects camera denial and a stale button cannot replace a separate failure screen', async () => {
  const f = daemonFixture();
  let scans = 0;
  const sheet = openPairingSheet(f, pairingScanner(async () => {
    scans++;
    throw Object.assign(new Error('Permission denied'), { code: 1000500001 });
  }));
  f.store.openPairingSheet();
  const scan = scanButton(sheet);
  scan();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sheet.scanError, load('theme/SystemTabletStrings.ets').systemTabletStrings('en').pairScanCameraDenied);
  for (const [kind, failure] of [['link', 'unconfirmed'], ['account', '']]) {
    f.store.pairing = { ...f.store.pairing, kind, step: 'error', failure };
    scan();
    assert.equal(scans, 1);
  }
});

test('a link with no routes and failed short code lookups never offer a connection', async () => {
  const f = daemonFixture();
  const empty = kit.pairingLink({ ...kit.parsePairingLink(f.raw), addresses: [] });
  const done = f.store.submitPairingLink(empty);
  const target = await pairingPreview(f.store);
  f.store.answerPairingReview(target.id, true);
  assert.equal(await done, false);
  for (const [status, error] of [[404, 'code_not_found'], [429, 'rate_limited'], [200, 'connection']]) {
    f.lookup = async () => ({ status, body: '{}' });
    const attempt = f.store.submitPairingLink('K7M9-P4X2');
    const code = await pairingPreview(f.store);
    f.store.answerPairingReview(code.id, true);
    assert.equal(await attempt, false);
    assert.equal(f.store.pairing.errorMessage, error);
  }
  assert.deepEqual(f.events(), []);
});

function daemonFixture() {
  const f = storeFixture();
  const hostKey = new Uint8Array(32).fill(3);
  const id = kit.encodeBase64Url(hostKey);
  f.host = { id, hostKey: id, name: 'Desk', platform: 'linux', version: '1', addresses: [] };
  f.raw = kit.pairingLink({ version: 3, hostKey, secret: new Uint8Array(32).fill(4),
    addresses: [{ host: '127.0.0.1', port: 4831 }] });
  f.account.sessionGeneration = 4;
  f.account.state.reading.account.email = 'owner@example.test';
  f.info = { name: 'Desk', os: 'linux', arch: 'arm64', version: '1' };
  f.calls = [];
  f.store.showHost = () => {};
  f.store.reconnect = async target => { f.calls.push(['reconnect', target]); };
  f.store.refreshDevices = async () => {};
  f.store.scheduleNotificationSync = () => {};
  f.store.flushNewDraft = () => {};
  f.daemonRun = async (owner, target, issue) => {
    f.calls.push(['reserve', owner, target]);
    await issue('fixture-request');
  };
  f.account.grantDaemon = async (info, mode, request, current, canDeliver) => {
    f.calls.push(['prepare', info, mode, request]);
    if (!current() || !(await canDeliver())) throw new kit.AccountError('cancelled');
    f.calls.push(['deliver']);
    await f.delivery?.();
    return { familyId: 'fixture', account: f.account.state.reading.account };
  };
  f.account.revokeDaemon = async () => { f.calls.push(['revoke']); };
  f.link = f.store.newLink(id);
  f.link.pair = async () => f.host;
  f.link.pairingDaemon = f.info;
  f.link.pairingSignedOut = async () => {
    f.calls.push(['status']);
    return f.status ? f.status() : true;
  };
  f.link.attachPairedDaemon = async grant => {
    f.calls.push(['attach', grant.familyId]);
    return f.attach ? f.attach() : true;
  };
  f.store.newLink = () => f.link;
  f.start = async () => {
    f.done = f.store.submitPairingLink(f.raw);
    const preview = await pairingPreview(f.store);
    f.store.answerPairingReview(preview.id, true);
    await new Promise(resolve => setImmediate(resolve));
  };
  f.accept = () => f.store.answerDaemonAdd(f.store.pairing.decisionId, true);
  f.events = () => f.calls.map(c => c[0]);
  return f;
}

test('phone sign-in and reconnect never attempt to sign in a paired computer', async () => {
  const f = daemonFixture();
  const id = f.host.id;
  f.store.connections.set(id, f.link);
  f.store.clients.set(id, { wire: { identify() {}, show() {} }, setConnected() {}, cancelCalls() {}, async call() {} });
  f.store.savedHosts.set(id, f.host);
  f.store.hosts = [f.host];
  f.store.hostOnline = () => true;
  f.link.accountAttachSupported = true;
  for (const method of ['refreshHostAgents', 'refreshHostProjects', 'refreshHostModelProviders', 'syncRelayPrefer',
    'loadHostList', 'refreshTasks', 'refreshRoutines', 'refreshWorkflows', 'refreshBots', 'refreshSshServers',
    'refreshAgentInbox', 'refreshPendingDiscovery', 'refreshHostSettings', 'refreshStarState', 'reconcileHostUpdateOnConnect']) {
    f.store[method] = async () => {};
  }
  f.store.requestHost = async () => { throw new Error('status unavailable'); };
  f.account.delegateDaemon = async () => { f.calls.push(['legacy']); return null; };
  f.store.accountChanged();
  await new Promise(resolve => setImmediate(resolve));
  f.store.connected(f.host, false, 'phone');
  await new Promise(resolve => setImmediate(resolve));
  f.store.connected(f.host, true, 'phone');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.calls, []);
});

test('pairing is independent of Add, including missing status and self-hosted computers', async () => {
  for (const condition of ['decline', 'own', 'missing', 'offline', 'changed', 'unavailable', 'signed-in']) {
    const f = daemonFixture();
    if (condition === 'own') f.store.savedHosts.set(f.host.id, { ...f.host, relayPreference: 'own' });
    if (condition === 'missing') f.link.pairingDaemon = null;
    if (condition === 'offline') f.account.state = { status: 'signedOut' };
    if (condition === 'changed') f.host.hostKey = 'another-key';
    if (condition === 'unavailable') f.status = () => { throw new Error('status unavailable'); };
    if (condition === 'signed-in') f.status = () => false;
    await f.start();
    if (condition === 'decline') {
      assert.equal(f.store.pairing.step, 'daemonAdd');
      f.store.answerDaemonAdd(f.store.pairing.decisionId, false);
    }
    await f.done;
    assert.deepEqual(f.events().filter(n => !['status', 'reconnect'].includes(n)), [], condition);
    if (condition !== 'changed') assert.ok(f.store.savedHosts.has(f.host.id), condition);
  }
});

test('only a live, explicit Add for this account and computer can issue once', async () => {
  for (const known of [false, true]) {
    const f = daemonFixture();
    if (known) f.store.savedHosts.set(f.host.id, f.host);
    await f.start();
    assert.equal(f.store.pairing.step, 'daemonAdd');
    assert.equal(f.store.pairing.computerName, 'Desk');
    assert.equal(f.store.pairing.accountLabel, 'owner@example.test');
    const ticket = f.store.pairing.decisionId;
    f.store.answerDaemonAdd(ticket + 1, true);
    assert.deepEqual(f.events(), ['status']);
    f.accept();
    f.store.answerDaemonAdd(ticket, true);
    await f.done;
    assert.deepEqual(f.calls.filter(([kind]) => kind !== 'status'), [
      ['reserve', 'account-one', f.host.id], ['prepare', f.info, known ? 'existing' : 'new', 'fixture-request'],
      ['deliver'], ['attach', 'fixture'], ['reconnect', f.host.id],
    ]);
    assert.ok(f.events().filter(n => n === 'status').length >= 3);
  }
});

test('Add stops after backgrounding, dismissal, stale target, account, status or connection', async () => {
  for (const change of ['background', 'dismiss', 'host', 'own', 'account', 'session', 'link', 'reconnect', 'timeout', 'status']) {
    const f = daemonFixture();
    await f.start();
    assert.equal(f.store.pairing.step, 'daemonAdd');
    if (change === 'background') f.store.setForeground(false);
    if (change === 'dismiss') f.store.closePairingSheet();
    if (change === 'host') f.host.hostKey = 'another-host';
    if (change === 'own') f.host.relayPreference = 'own';
    if (change === 'account') f.account.state.reading.account.id = 'another-account';
    if (change === 'session') f.account.sessionGeneration++;
    if (change === 'link') f.link.pairingDaemon = { ...f.info };
    if (change === 'reconnect') f.store.connections.set(f.host.id, {});
    if (change === 'status') f.status = () => false;
    const now = Date.now;
    try {
      if (change === 'timeout') Date.now = () => now() + 90_000;
      f.accept();
      await f.done;
    } finally { Date.now = now; }
    assert.equal(f.events().includes('prepare'), false, change);
  }
});

test('dismissing sign-in connects the committed computer once, in the foreground only', async () => {
  for (const change of ['dismiss', 'background', 'locked', 'replaced', 'removed', 'connected', 'scope']) {
    const f = daemonFixture();
    const id = f.host.id;
    await f.start();
    assert.equal(f.store.pairing.step, 'daemonAdd');
    if (change === 'dismiss') f.store.closePairingSheet();
    else f.store.setForeground(false);
    await f.done;
    if (change !== 'dismiss') {
      assert.deepEqual(f.events(), ['status'], change);
      if (change === 'locked') f.store.setDesktopLocked(true);
      if (change === 'replaced') f.store.savedHosts.set(id, { ...f.host });
      if (change === 'removed') f.store.savedHosts.delete(id);
      if (change === 'connected') f.store.connections.set(id, f.link);
      if (change === 'scope') f.store.closeConnections();
      f.store.setForeground(true);
      if (change === 'locked') {
        assert.deepEqual(f.events(), ['status']);
        f.store.setDesktopLocked(false);
      }
      f.store.setForeground(false);
      f.store.setForeground(true);
    }
    const expected = ['dismiss', 'background', 'locked'].includes(change) ? [['status'], ['reconnect', id]] : [['status']];
    assert.deepEqual(f.calls, expected, change);
    assert.equal(f.store.pairing.active, false);
  }
});

test('backgrounding during the initial status check cancels the pending offer', async () => {
  const f = daemonFixture();
  const status = gate();
  f.status = () => status.promise;
  await f.start();
  f.store.setForeground(false);
  f.store.setForeground(true);
  status.resolve(true);
  await new Promise(resolve => setImmediate(resolve));
  const active = f.store.pairing.active;
  f.store.closePairingSheet();
  await f.done;
  assert.equal(active, false);
  assert.deepEqual(f.events(), ['status', 'reconnect']);
});

test('a late grant or a lost attach reply cannot revoke, replay or report success', async () => {
  for (const change of ['session', 'connection', 'account', 'target', 'status', 'lost', 'refused']) {
    const f = daemonFixture();
    f.delivery = () => {
      if (change === 'session') f.account.sessionGeneration++;
      if (change === 'account') f.account.state.reading.account.id = 'changed';
      if (change === 'connection') f.link.pairingDaemon = null;
      if (change === 'target') f.host.hostKey = 'changed';
      if (change === 'status') f.status = () => false;
    };
    f.attach = () => { if (change === 'lost') throw new Error('reply lost'); return false; };
    await f.start();
    f.accept();
    await f.done;
    assert.equal(f.events().filter(x => x === 'attach').length, ['lost', 'refused'].includes(change) ? 1 : 0);
    assert.equal(f.events().includes('revoke'), false);
    assert.equal(f.events().filter(x => x === 'deliver').length, 1);
    assert.equal(f.store.pairing.failure, 'unconfirmed');
  }
});

test('the paired computer stays usable after a device conflict or bad request', async () => {
  for (const reason of ['device_conflict', 'invalid_request', 'device_limit']) {
    const f = daemonFixture();
    f.account.grantDaemon = async () => { throw new kit.AccountError(reason); };
    await f.start();
    f.accept();
    await f.done;
    assert.equal(f.store.pairing.step, 'paired');
    assert.equal(f.store.pairing.failure, reason);
    assert.ok(f.events().includes('reconnect'));
  }
});

test('a slow status check does not consume the approval window shown on screen', async () => {
  const now = Date.now;
  let elapsed = 0;
  try {
    Date.now = () => now() + elapsed;
    const f = daemonFixture();
    f.status = () => { elapsed += 10_000; return true; };
    await f.start();
    elapsed += 51_000;
    f.accept();
    await f.done;
    assert.equal(f.events().includes('attach'), true);
  } finally { Date.now = now; }
});

test('replacing a revoked request needs a distinct second Add for the same computer', async () => {
  for (const replace of [false, true]) {
    const f = daemonFixture();
    f.daemonRun = async (_owner, _key, issue, confirm) => {
      if (await confirm('request_revoked')) await issue('replacement');
      else throw new kit.AccountError('device_conflict');
    };
    await f.start();
    const first = f.store.pairing.decisionId;
    f.accept();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.store.pairing.failure, 'request_revoked');
    assert.notEqual(first, f.store.pairing.decisionId);
    f.store.answerDaemonAdd(first, true);
    f.store.answerDaemonAdd(f.store.pairing.decisionId, replace);
    await f.done;
    assert.equal(f.events().includes('attach'), replace);
  }
});

const computer = { state: { kind: 'connect', host: { relayId: 'aaaaaaaaaaaaaaaaaaaaaaaaaa',
  publicKey: kit.encodeBase64Url(new Uint8Array(32)), name: 'Desktop', platform: 'linux', relays: [kit.RELAY_URL] } } };

test('closing or replacing the pairing sheet during key loading prevents a late pairing', async () => {
  for (const rejected of [false, true]) {
    const f = storeFixture();
    const held = gate();
    f.key = () => held.promise;
    const pending = f.store.pairWithComputer(computer);
    f.store.openPairingSheet();
    if (rejected) held.reject(new Error('key unavailable'));
    else held.resolve({ publicKey: new Uint8Array(32), privateKey: new Uint8Array(32) });
    await pending;
    assert.equal(f.pairings.length, 0);
    assert.equal(f.store.pairing.kind, 'link');
    assert.equal(f.store.pairing.step, 'input');
  }
});

test('account comparison publishes matched and a late save preserves a newer sheet', async () => {
  const f = storeFixture();
  await f.store.pairWithComputer(computer);
  assert.ok(f.pairings[0].compression !== undefined, 'AccountPairing must receive channel compression');
  f.pairings[0].onStep({ kind: 'compare', code: '123456', matched: false });
  f.store.confirmPairing();
  await Promise.resolve();
  assert.equal(f.store.pairing.matched, true);
  const saved = gate();
  f.save = () => saved.promise;
  f.store.reconnect = async () => {};
  const host = { id: 'host', hostKey: 'host', name: 'Desktop', platform: 'linux', version: '1', route: 'relay', addresses: [] };
  const id = computer.state.host.publicKey;
  f.pairings[0].onStep({ kind: 'added', host: { ...host, id, hostKey: id } });
  f.store.openPairingSheet();
  saved.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.saved.length, 1);
  assert.equal(f.store.hosts.length, 0);
  assert.equal(f.store.pairing.kind, 'link');
  assert.equal(f.store.pairing.step, 'input');
  assert.equal(f.store.pairing.active, true);
});

test('pairing and live host delegate main credentials to the region store', async () => {
  const f = storeFixture();
  const refusedCredentials = [];
  f.regions.mainCredential = async (refused = '') => {
    refusedCredentials.push(refused);
    return refused === 'refused-credential' ? null : 'fixture-main-credential';
  };
  await f.store.pairWithComputer(computer);
  await f.pairings[0].connect();
  const link = f.store.newLink('host');
  assert.equal(f.pairings[0].hello().client.version, '0.1.7');
  assert.equal(link.options.appVersion, '0.1.7');
  f.appVersion = '0.2.0';
  assert.equal(f.pairings[0].hello().client.version, '0.2.0');
  assert.equal(f.store.newLink('host-v2').options.appVersion, '0.2.0');
  assert.equal(await f.dialOptions.getMainRelayToken(''), 'fixture-main-credential');
  assert.equal(await f.dialOptions.getMainRelayToken('refused-credential'), null);
  assert.equal(await link.options.getMainRelayToken(), 'fixture-main-credential');
  assert.equal(await link.options.getMainRelayToken('refused-credential'), null);
  assert.deepEqual(refusedCredentials, ['', 'refused-credential', '', 'refused-credential']);
  assert.equal(await f.dialOptions.getRelayToken(''), 'fixture-relay-token');
  assert.equal(await link.options.getRelayToken(), 'fixture-relay-token');
});

test('store forwards current account and keeps owner relay available while signed out', async () => {
  const f = storeFixture();
  f.store.accountChanged();
  const link = f.store.newLink('host');
  f.store.connections.set('host', link);
  assert.equal(link.options.getAccount(), 'account-one');
  f.account.state = { status: 'signedOut', reading: null };
  f.store.accountChanged();
  assert.equal(link.options.getAccount(), undefined);
  assert.equal(link.accountChanges, 1);
  const relay = { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls: [kit.RELAY_URL] };
  assert.deepEqual(link.options.resolveRelayEndpoints(relay), []);
  relay.own = { url: 'https://owner.example', pin: kit.encodeBase64Url(new Uint8Array(32)) };
  assert.deepEqual(link.options.resolveRelayEndpoints(relay), [relay.own.url]);
});

test('store forwards host relay information and resends preferences on every connection', async () => {
  const f = storeFixture();
  const link = f.store.newLink('host');
  f.store.connections.set('host', link);
  const host = { id: 'host', hostKey: 'host', name: 'Desktop', platform: 'linux', version: '1', route: 'direct',
    addresses: [], relay: { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls: [kit.RELAY_URL] } };
  f.store.savedHosts.set('host', host);
  f.store.clients.set('host', { wire: { identify() {}, show() {}, listSessions: () => ({ id: 1 }) }, setConnected() {}, cancelCalls() {}, async call() {} });
  link.callbacks.onReceive(JSON.stringify({ type: 'relay.own', own: null }));
  assert.equal(f.notices[0][0], 'hostOwn');
  for (let round = 0; round < 2; round++) {
    f.store.connected(host, true, 'phone');
    await Promise.resolve();
    await Promise.resolve();
  }
  assert.equal(link.controls.length, 2);
  assert.equal(f.notices.some(notice => notice[0] === 'own'), true);
});

function listHost(f, id, answer) {
  const host = { id, name: id, platform: 'linux', version: '1', route: 'direct', addresses: [] };
  const link = f.store.newLink(id);
  f.store.connections.set(id, link);
  let requests = 0;
  const client = { wire: { identify() {}, show: () => ({ id: 0 }), listSessions: () => ({ id: ++requests }) }, setConnected() {}, cancelCalls() {}, call: answer };
  f.store.clients.set(id, client);
  return { link, client, host, requests: () => requests };
}

test('desktop binding only delegates to the foreground online host', () => {
  const f = storeFixture();
  const h = listHost(f, 'desktop', async () => {});
  const event = () => {};
  const reasons = [];
  const disconnected = why => reasons.push(why);
  const open = () => f.store.desktopConnection(h.host.id, event, disconnected);
  let calls = 0;
  let disconnect;
  const binding = {};
  h.link.desktopConnection = (hostId, onEvent, onDisconnect) => {
    calls++;
    assert.equal(hostId, h.host.id);
    assert.equal(onEvent, event);
    disconnect = onDisconnect;
    return binding;
  };
  assert.equal(open(), undefined);
  f.store.savedHosts.set(h.host.id, h.host);
  f.store.hosts = [{ id: h.host.id, signal: 'connected' }];
  assert.equal(open(), binding);
  disconnect('cut');
  assert.deepEqual(reasons, ['cut']);
  f.store.setDesktopLocked(true);
  assert.equal(h.link.desktopLocked, true);
  disconnect('over');
  assert.deepEqual(reasons, ['cut', 'background']);
  assert.equal(open(), undefined);
  f.store.setDesktopLocked(false);
  assert.equal(h.link.desktopLocked, false);
  disconnect('over');
  assert.deepEqual(reasons, ['cut', 'background', 'over']);
  f.store.setForeground(false);
  assert.equal(open(), undefined);
  f.store.setForeground(true);
  h.link.callbacks.onState('reconnecting');
  assert.equal(open(), undefined);
  assert.equal(calls, 1);
});

test('a cold start repeats a failed list read on the connected link without user input', async () => {
  const f = storeFixture();
  const h = listHost(f, 'one', async request => { if (request.id === 1) throw new Error('invalid_message'); });
  h.link.callbacks.onConnected(h.host, false, 'phone');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.requests(), 2);
  assert.deepEqual(f.store.failedListHosts, []);
  assert.equal(f.store.hosts[0].signal, 'connected');
  h.link.callbacks.onState('reconnecting');
  h.link.callbacks.onConnected(h.host, true, 'phone');
  assert.equal(h.requests(), 2);
});

test('a persistent list failure belongs to its host and clears on foreground recovery', async () => {
  const f = storeFixture();
  let unavailable = true;
  const a = listHost(f, 'one', async () => { if (unavailable) throw new Error('unavailable'); });
  const b = listHost(f, 'two', async () => {});
  a.link.callbacks.onConnected(a.host, false, 'phone');
  b.link.callbacks.onConnected(b.host, false, 'phone');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.store.failedListHosts, ['one']);
  assert.equal(a.requests(), 2);
  unavailable = false;
  f.store.setForeground(false);
  f.store.setForeground(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.store.failedListHosts, []);
  assert.equal(a.requests(), 3);
  assert.equal(b.requests(), 1);
});

test('a list lost while offline is fetched on resume and stale failures cannot undo a newer read', async () => {
  const f = storeFixture();
  const first = gate();
  const late = gate();
  const h = listHost(f, 'one', async request => {
    if (request.id === 1) return first.promise;
    if (request.id === 3) return late.promise;
  });
  h.link.callbacks.onConnected(h.host, false, 'phone');
  h.link.callbacks.onState('reconnecting');
  first.reject(new Error('offline'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.requests(), 1);
  h.link.callbacks.onConnected(h.host, true, 'phone');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.requests(), 2);
  const pending = f.store.loadHostList('one', h.client);
  await f.store.loadHostList('one', h.client);
  late.reject(new Error('host_restarted'));
  await pending;
  assert.equal(h.requests(), 4);
  assert.deepEqual(f.store.failedListHosts, []);
});

test('global resync reloads the session list even while on Home with no open session', async () => {
  const f = storeFixture();
  const h = listHost(f, 'one', async () => {});
  h.client.receive = () => {};
  h.link.callbacks.onConnected(h.host, false, 'phone');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.requests(), 1);
  f.store.activeSessionId = null;
  h.link.callbacks.onReceive(JSON.stringify({ type: 'resync' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.requests(), 2);
});

test('returning to foreground reloads the session list when baseline sync is pending', async () => {
  const f = storeFixture();
  const h = listHost(f, 'one', async () => {});
  h.client.wire.needsSessionsSync = false;
  h.link.callbacks.onConnected(h.host, false, 'phone');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.requests(), 1);
  h.client.wire.needsSessionsSync = true;
  f.store.setForeground(false);
  f.store.setForeground(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.requests(), 2);
});

test('host region adoption notifies the current connection after completion and ignores a replaced link', async () => {
  const f = storeFixture();
  const link = f.store.newLink('host');
  f.store.connections.set('host', link);
  f.store.savedHosts.set('host', { relay: { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls: [kit.RELAY_URL] } });
  const first = gate();
  f.regions.adoptHostRegions = async () => first.promise;
  link.callbacks.onReceive(JSON.stringify({ type: 'relay.regions' }));
  assert.equal(link.regionChanges, undefined);
  first.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(link.regionChanges, 1);
  const late = gate();
  f.regions.adoptHostRegions = async () => late.promise;
  link.callbacks.onReceive(JSON.stringify({ type: 'relay.regions' }));
  const replacement = f.store.newLink('host');
  f.store.connections.set('host', replacement);
  late.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(link.regionChanges, 1);
  assert.equal(replacement.regionChanges, undefined);
});

test('relay drain records its origin and notifies only the live host instance', () => {
  const f = storeFixture();
  const link = f.store.newLink('host');
  f.store.connections.set('host', link);
  const origins = [];
  f.regions.noteDrain = origin => origins.push(origin);
  link.options.onRelayDrain(kit.RELAY_URL);
  assert.deepEqual(link.drained, [kit.RELAY_URL]);
  const replacement = f.store.newLink('host');
  f.store.connections.set('host', replacement);
  link.options.onRelayDrain('https://hk.yuyu-code-relay.anzhiyu.com');
  assert.deepEqual(origins, [kit.RELAY_URL, 'https://hk.yuyu-code-relay.anzhiyu.com']);
  assert.deepEqual(link.drained, [kit.RELAY_URL]);
  assert.equal(replacement.drained, undefined);
});

test('computer UI uses connection states, reasons and account recovery controls', () => {
  const method = read('pages/HostsView.ets').split('  private connectionLabel')[1].split('\n  build()')[0];
  const Factory = new Function('sessionStrings', 'accountUnreachableText', stripTypeScriptTypes(`class View { connectionLabel${method} }`) + '\nreturn View;');
  const View = Factory(() => ({ connecting: 'connecting', reconnecting: 'reconnecting', otherAccount: 'other-account' }), remoteText.accountUnreachableText);
  const view = new View();
  view.strings = { language: 'en', connStatusUnreachable: 'unreachable', connectionOffline: 'offline' };
  assert.equal(view.connectionLabel({ connection: 'offline', signal: 'reconnecting' }), 'reconnecting');
  assert.equal(view.connectionLabel({ connection: 'offline', signal: 'unreachable' }), 'unreachable');
  assert.equal(view.connectionLabel({ connection: 'offline', connectionReason: 'other_account' }), 'other-account');
  const failed = { connection: 'offline', signal: 'unreachable', connectionReason: 'account_unreachable' };
  assert.equal(view.connectionLabel(failed), "Can't reach the account service");
  view.strings.language = 'zh-CN';
  assert.equal(view.connectionLabel(failed), '连不上账号服务');
  assert.match(read('pages/Index.ets'), /@Watch\('syncHostAccount'\)/);
  assert.match(read('pages/PairingSheet.ets'), /pairing\.matched === true/);
  assert.match(read('components/AccountComputersSection.ets'), /devices\.status === 'unavailable'/);
  assert.match(read('components/AccountComputersSection.ets'), /Button\(this\.strings\.acctConnect\)/);
});

test('a probe drain is reported to the region store without draining the session on the same relay', () => {
  const f = storeFixture();
  const link = f.store.newLink('host');
  f.store.connections.set('host', link);
  const noted = [];
  f.regions.noteDrain = origin => noted.push(origin);
  link.options.onRelayDrain(kit.RELAY_URL, true, true);
  assert.deepEqual(noted, [kit.RELAY_URL]);
  assert.equal(link.drained, undefined);
  link.options.onRelayDrain(kit.RELAY_URL, true);
  assert.deepEqual(link.drained, [kit.RELAY_URL]);
});

test('an unresolved bearer stays unknown until the platform identifies the network', () => {
  const method = read('pages/Index.ets').split('  syncHostNetwork(): void {')[1].split('  syncHostNetworkCost()')[0];
  const View = new Function(stripTypeScriptTypes('class View { syncHostNetwork(): void {' + method + '}') + '\nreturn View;')();
  const page = new View();
  const seen = [];
  page.store = { setNetworkCost() {}, networkChanged: network => seen.push(network) };
  for (const status of ['', '4:', '4:cellular', '5:1', '']) {
    page.hostNetwork = status;
    page.syncHostNetwork();
  }
  assert.deepEqual(seen, [null, null, true, false, null]);
});

test('the region service and freshly paired or restored links get the same network', () => {
  const f = storeFixture();
  let network;
  f.regions.networkChanged = value => { network = value; };
  f.LiveHost.prototype.networkChanged = function (value) { this.network = value; };
  assert.equal(f.store.newLink('unknown').network, null);
  f.store.networkChanged(true);
  assert.equal(network, true);
  const paired = f.store.newLink('paired');
  const restored = f.store.newLink('restored');
  assert.equal(paired.network, true);
  assert.equal(restored.network, true);
  f.store.connections.set('paired', paired);
  f.store.connections.set('restored', restored);
  f.store.networkChanged(false);
  assert.equal(network, false);
  assert.equal(paired.network, false);
  assert.equal(restored.network, false);
  f.store.networkChanged(null);
  assert.equal(network, null);
  assert.equal(restored.network, null);
});

test('accountChanged wakes relayRegions, empty relay.prefer is suppressed, and relay.own notifies after adoption', async () => {
  const f = storeFixture();
  f.store.networkChanged(true);
  assert.equal(f.notices.some(notice => notice[0] === 'networkChanged'), true);
  f.store.accountChanged();
  assert.equal(f.notices.some(notice => notice[0] === 'accountChanged'), true);
  const link = f.store.newLink('host');
  f.store.connections.set('host', link);
  assert.equal(link.options.isOfficialRelayAllowed(), true);
  link.options.onRelayAttempted('https://hk.yuyu-code-relay.anzhiyu.com', 'unreachable');
  assert.deepEqual(f.notices.at(-1), ['dialed', 'https://hk.yuyu-code-relay.anzhiyu.com', 'unreachable']);
  f.penalties = { 'https://hk.yuyu-code-relay.anzhiyu.com': 180 };
  assert.equal(link.options.getRelayPenalty('https://hk.yuyu-code-relay.anzhiyu.com'), 180);
  assert.equal(link.options.getRelayPenalty('https://own.example'), 0);
  link.options.onRelayFailed('https://hk.yuyu-code-relay.anzhiyu.com');
  assert.deepEqual(f.notices.at(-1), ['failed', 'https://hk.yuyu-code-relay.anzhiyu.com']);

  // Empty preferredRegions must not send relay.prefer or poison preferSent cache.
  f.regions.preferredRegions = () => [];
  const host = { id: 'host', hostKey: 'host', name: 'Desktop', platform: 'linux', version: '1', route: 'relay',
    addresses: [], relay: { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls: [kit.RELAY_URL] }, lastRelay: 'https://hk.yuyu-code-relay.anzhiyu.com' };
  f.store.savedHosts.set('host', host);
  f.store.clients.set('host', { wire: { identify() {}, show() {}, listSessions: () => ({ id: 1 }) }, setConnected() {}, cancelCalls() {}, async call() {} });
  f.store.connected(host, true, 'phone');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(link.controls.length, 0);
  assert.equal(f.store.hosts[0].relayRegion, 'Hong Kong');

  f.regions.preferredRegions = () => ['hk-1'];
  await f.store.syncRelayPrefer('host');
  assert.equal(link.controls.length, 1);
  assert.deepEqual(link.controls[0].regions, ['hk-1']);

  const ownGate = gate();
  f.regions.adoptHostOwn = async () => ownGate.promise;
  link.callbacks.onReceive(JSON.stringify({ type: 'relay.own', own: { url: 'https://own.example', rtt: 4 } }));
  assert.equal(link.regionChanges, undefined);
  ownGate.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(link.regionChanges, 1);
});

test('a host that reads it hears of the sponsor nodes once, and again only when they change', async () => {
  const f = storeFixture();
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const sent = link => link.controls.filter(message => message.type === 'relay.prefer-sponsor');
  const say = rtt => {
    f.regions.preferSponsorMessage = () =>
      rtt === null ? null : JSON.stringify({ type: 'relay.prefer-sponsor', rtts: [{ id: 's-1', rtt }] });
  };
  f.regions.preferring = { kind: 'auto' };
  f.store.refreshHostRelayLabels = () => {};
  await f.store.restoreHosts();
  const older = f.store.newLink('older');
  const link = f.store.newLink('host');
  older.welcomeFeatures = [kit.RELAY_REGIONS_FEATURE];
  link.welcomeFeatures = [kit.RELAY_REGIONS_FEATURE, kit.SPONSORS_CHANNEL_FEATURE];
  f.store.connections.set('older', older);
  f.store.connections.set('host', link);

  say(null);
  f.regions.onStateChange();
  await settle();
  assert.equal(sent(link).length, 0);
  say(10);
  for (let i = 0; i < 3; i++) f.regions.onStateChange();
  await settle();
  f.regions.onStateChange();
  await settle();
  assert.deepEqual(sent(link).map(message => message.rtts[0].rtt), [10]);

  // One that did not go is sent at the next change.
  say(12);
  const send = link.sendControl;
  link.sendControl = async () => { throw new Error('offline'); };
  f.regions.onStateChange();
  await settle();
  link.sendControl = send;
  f.regions.onStateChange();
  await settle();
  assert.deepEqual(sent(link).map(message => message.rtts[0].rtt), [10, 12]);

  f.account.relayToken = async () => null;
  say(14);
  f.regions.onStateChange();
  await settle();
  assert.equal(sent(link).length, 2);
  assert.equal(sent(older).length, 0);
});

test('a host\'s sponsor nodes reach its connection, which hears when they or the official-only switch change', async () => {
  const f = storeFixture();
  const settle = () => new Promise(resolve => setImmediate(resolve));
  Object.assign(f.regions, { preferring: { kind: 'auto' }, officialOnly: false, nodeTokensRevision: 0, preferSponsorMessage: () => null });
  f.store.refreshHostRelayLabels = () => {};
  await f.store.restoreHosts();
  const link = f.store.newLink('host');
  link.welcomeFeatures = [];
  let changes = 0;
  link.relayChanged = () => { changes += 1; };
  f.store.connections.set('host', link);
  f.store.savedHosts.set('host', { id: 'host', relay: { id: 'relay-id', urls: [kit.RELAY_URL] } });
  const adopted = [];
  const adoption = gate();
  f.regions.adoptHostSponsors = async (id, raw) => { adopted.push([id, raw.type]); await adoption.promise; };
  link.callbacks.onReceive(JSON.stringify({ type: 'relay.sponsors' }));
  assert.deepEqual(adopted, [['relay-id', 'relay.sponsors']]);
  assert.equal(link.regionChanges, undefined);
  adoption.resolve();
  await settle();
  assert.equal(link.regionChanges, 1);

  f.regions.onStateChange();
  assert.deepEqual([link.regionChanges, changes], [1, 0]);
  f.regions.nodeTokensRevision += 1;
  f.regions.onStateChange();
  assert.deepEqual([link.regionChanges, changes], [2, 0]);
  f.regions.officialOnly = true;
  f.regions.onStateChange();
  f.regions.onStateChange();
  assert.deepEqual([link.regionChanges, changes], [2, 1]);

  const node = { id: 's-1', pin: 'pin', token: 'kr2.fixture' };
  f.regions.sponsorNode = origin => origin === 'https://203.0.113.21:7443' ? node : null;
  f.regions.isRelayBarred = origin => origin === 'https://203.0.113.21:7443';
  assert.equal(link.options.getSponsorNode('https://203.0.113.21:7443'), node);
  let refused;
  f.regions.dialed = (_origin, _attempt, sent) => { refused = sent; };
  link.options.onRelayAttempted('https://203.0.113.21:7443', 'refusedNodeToken', node);
  assert.ok(refused === node, 'the link lost the refused node credential');
  assert.equal(link.options.getRelayPin('https://203.0.113.21:7443'), null);
  assert.equal(link.options.isRelayBarred('https://203.0.113.21:7443'), true);
  assert.equal(link.options.isRelayBarred(kit.RELAY_URL), false);
});

test('account discovery queries active verified regional IP nodes with SPKI pin, deduplicates by relayId, and survives blocked main', async () => {
  const f = discoveryFixture();
  const cnOrigin = 'https://47.77.214.74:34945';
  const cnPin = kit.encodeBase64Url(new Uint8Array(32).fill(7));
  const hkOrigin = 'https://hk.yuyu-code-relay.anzhiyu.com';
  const pubKey = kit.encodeBase64Url(new Uint8Array(32).fill(2));
  const rowJson = JSON.stringify({
    hosts: [{ id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', key: pubKey, name: 'Studio', platform: 'darwin' }],
  });

  f.account.relayToken = async () => ({ token: 'scoped-discovery-token' });
  f.regions.supportsRelayTokens = true;
  f.regions.discoveryEndpoints = () => [{ url: cnOrigin, pin: cnPin }, { url: hkOrigin }, { url: kit.RELAY_URL }];
  f.regions.officialPinOf = origin => origin === cnOrigin ? cnPin : null;
  f.respond = async url => {
    if (url.startsWith(kit.RELAY_URL)) throw new Error('main relay blocked');
    if (url === hkOrigin + '/v1/hosts') return { responseCode: 200, result: rowJson };
    return { responseCode: 503, result: '' };
  };
  f.pinnedRespond = async (origin, path, pin, headers) => {
    assert.equal(origin, cnOrigin);
    assert.equal(path, '/v1/hosts');
    assert.equal(pin, cnPin);
    assert.equal(headers.Authorization, 'Bearer scoped-discovery-token');
    return { status: 200, body: rowJson, headers: {} };
  };

  const listed = await f.refresh([]);
  assert.equal(f.state().status, 'ready');
  assert.equal(listed.length, 1);
  assert.deepEqual(listed[0].relays, [cnOrigin, hkOrigin]);
  assert.deepEqual(listed[0].relayEndpoints, [{ url: cnOrigin, pin: cnPin }, { url: hkOrigin }]);
  assert.equal(f.pinnedRequests.length, 1);

  // Untrusted origin or mismatched pin is rejected even when allowRegional = true.
  assert.equal(await f.fetchHosts('https://evil.example', 'scoped-discovery-token', true), null);
  assert.equal(await f.fetchHosts(cnOrigin, 'scoped-discovery-token', true, kit.encodeBase64Url(new Uint8Array(32).fill(9))), null);
});

test('same-account offline relay auto-heal updates offline host relay metadata, reconnects, and skips online or rejected hosts', async () => {
  const f = storeFixture();
  const offlineKey = kit.encodeBase64Url(new Uint8Array(32).fill(11));
  const onlineKey = kit.encodeBase64Url(new Uint8Array(32).fill(12));
  const rejectedKey = kit.encodeBase64Url(new Uint8Array(32).fill(13));
  const cnOrigin = 'https://47.77.214.74:34945';

  const offlineHost = { id: offlineKey, hostKey: offlineKey, name: 'OfflineMac', platform: 'darwin', version: '1', route: 'direct', addresses: [] };
  const onlineHost = { id: onlineKey, hostKey: onlineKey, name: 'OnlineMac', platform: 'darwin', version: '1', route: 'relay', addresses: [],
    relay: { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls: [kit.RELAY_URL] } };
  const rejectedHost = { id: rejectedKey, hostKey: rejectedKey, name: 'OtherAcct', platform: 'linux', version: '1', route: 'direct', addresses: [] };

  const offlineLink = f.store.newLink(offlineKey);
  const onlineLink = f.store.newLink(onlineKey);
  const rejectedLink = f.store.newLink(rejectedKey);
  f.store.connections.set(offlineKey, offlineLink);
  f.store.connections.set(onlineKey, onlineLink);
  f.store.connections.set(rejectedKey, rejectedLink);
  f.store.savedHosts.set(offlineKey, offlineHost);
  f.store.savedHosts.set(onlineKey, onlineHost);
  f.store.savedHosts.set(rejectedKey, rejectedHost);
  f.store.showHost(offlineHost, 'unreachable');
  f.store.showHost(onlineHost, 'connected');
  f.store.showHost(rejectedHost, 'unreachable', 'other_account');

  f.discoveredHosts = () => [
    { relayId: 'bbbbbbbbbbbbbbbbbbbbbbbbbb', publicKey: offlineKey, name: 'OfflineMac', platform: 'darwin', relays: [cnOrigin, kit.RELAY_URL] },
    { relayId: 'cccccccccccccccccccccccccc', publicKey: onlineKey, name: 'OnlineMac', platform: 'darwin', relays: [cnOrigin] },
    { relayId: 'dddddddddddddddddddddddddd', publicKey: rejectedKey, name: 'OtherAcct', platform: 'linux', relays: [kit.RELAY_URL] },
  ];

  await f.store.refreshDevices();

  // Offline host healed, persisted, and triggered relay update + reconnect!
  assert.equal(f.store.savedHosts.get(offlineKey).relay.id, 'bbbbbbbbbbbbbbbbbbbbbbbbbb');
  assert.equal(f.store.savedHosts.get(offlineKey).lastRelay, cnOrigin);
  assert.equal(offlineLink.relayUpdates.length, 1);
  assert.equal(offlineLink.relayUpdates[0].lastRelay, cnOrigin);
  assert.equal(f.saved.some(entry => entry.updated?.id === offlineKey), true);

  // Already-online host and other_account host were NOT touched.
  assert.equal(onlineLink.relayUpdates.length, 0);
  assert.equal(f.store.savedHosts.get(onlineKey).relay.id, 'aaaaaaaaaaaaaaaaaaaaaaaaaa');
  assert.equal(rejectedLink.relayUpdates.length, 0);
  assert.equal(f.store.savedHosts.get(rejectedKey).relay, undefined);

  // Per-host route preference updates summary, persists, and notifies link ('follow' is omitted default; 'auto' is explicit).
  f.store.setHostRelayPreference(offlineKey, 'own');
  assert.equal(f.store.savedHosts.get(offlineKey).relayPreference, 'own');
  assert.equal(f.store.hosts.find(h => h.id === offlineKey).relayPreference, 'own');
  assert.deepEqual(offlineLink.routePrefs, ['own']);
  f.store.setHostRelayPreference(offlineKey, 'official');
  assert.equal(f.store.hosts.find(h => h.id === offlineKey).relayPreference, 'official');
  assert.deepEqual(offlineLink.routePrefs, ['own', 'official']);
  f.store.setHostRelayPreference(offlineKey, 'auto');
  assert.equal(f.store.savedHosts.get(offlineKey).relayPreference, 'auto');
  assert.equal(f.store.hosts.find(h => h.id === offlineKey).relayPreference, 'auto');
  assert.deepEqual(offlineLink.routePrefs, ['own', 'official', 'auto']);
  f.store.setHostRelayPreference(offlineKey, 'prefer:own:https://nas.example:7443');
  assert.equal(f.store.savedHosts.get(offlineKey).relayPreference, 'prefer:own:https://nas.example:7443');
  f.store.setHostRelayPreference(offlineKey, 'follow');
  assert.equal(f.store.savedHosts.get(offlineKey).relayPreference, undefined);
  assert.equal(f.store.hosts.find(h => h.id === offlineKey).relayPreference, 'follow');
  assert.deepEqual(offlineLink.routePrefs, ['own', 'official', 'auto', 'prefer:own:https://nas.example:7443', 'follow']);
});

test('Phase 2 connection & remote-access ArkUI pages uphold D2-D4, TurnDots, and zero-leak contracts', () => {
  const hostsView = read('pages/HostsView.ets');
  assert.doesNotMatch(hostsView, /LoadingProgress/);
  assert.match(hostsView, /RouteSegmentButton\(/, 'Dual-relay host detail must expose 3-way route segmented control');
  assert.match(hostsView, /setHostRelayPreference\(hostId, pref\)/);
  assert.match(hostsView, /RemoteAccessPage\(/, 'HostsView must navigate to RemoteAccessPage');
  assert.match(hostsView, /hostOneWayNote/, 'Host detail must state D4 one-way pairing');
  assert.match(hostsView, /reopenPairingRequestSheet\(\)/, 'HostsView top banner must reopen collapsed approval requests');
  assert.doesNotMatch(hostsView, /reversePair|pairBack/i, 'D4 strictly forbids reverse-pair shortcuts');

  const remotePage = read('pages/RemoteAccessPage.ets');
  assert.doesNotMatch(remotePage, /LoadingProgress/, 'RemoteAccessPage must use TurnDots, never LoadingProgress');
  assert.match(remotePage, /TurnDots\(/);
  assert.match(remotePage, /RevokeConfirmDialog\(/);
  assert.match(remotePage, /measureHostRemoteRelays\(/);

  const acctSection = read('components/AccountComputersSection.ets');
  assert.doesNotMatch(acctSection, /LoadingProgress/);
  assert.match(acctSection, /TurnDots\(/);
  assert.match(acctSection, /acctRefresh/);

  const pairingSheet = read('pages/PairingSheet.ets');
  assert.doesNotMatch(pairingSheet, /LoadingProgress/);
  assert.match(pairingSheet, /TurnDots\(/);
  assert.doesNotMatch(pairingSheet, /reversePair|pairBack/i);
});

test('AppStore loads remote access status/settings, receives remote.changed push events, and revokes devices', async () => {
  const f = storeFixture();
  const hostId = 'host-ra';
  const host = {
    id: hostId,
    hostKey: hostId,
    name: 'Mac Studio',
    platform: 'darwin',
    version: '0.1.47',
    route: 'relay',
    addresses: ['192.168.1.20'],
    relay: { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls: [kit.RELAY_URL], own: { url: 'https://own.corp:7443', pin: 'pin-1' } },
  };
  f.store.savedHosts.set(hostId, host);
  f.store.showHost(host, 'connected');
  f.store.hostDeviceIds.set(hostId, 'dev-harmony');

  const calls = [];
  f.store.clients.set(hostId, {
    wire: {
      request(method, params) { return { id: calls.length + 1, method, params }; },
    },
    async call(req) {
      calls.push({ method: req.method, params: req.params });
      if (req.method === 'remote.status') {
        return {
          result: {
            state: 'running',
            hostName: 'Mac Studio',
            online: ['dev-harmony'],
            devices: [
              { id: 'dev-harmony', name: 'Mate 70', platform: 'HarmonyOS', kind: 'harmonyos' },
              { id: 'dev-ipad', name: 'Work iPad', platform: 'iOS', kind: 'ios' },
            ],
            relay: {
              state: 'connected',
              regions: [{ id: 'jp', name: 'Tokyo', url: 'https://jp.yuyu-code-relay.anzhiyu.com', state: 'connected', rtt: 18 }],
              own: { url: 'https://own.corp:7443', state: 'connected', enabled: true, pinned: true, rtt: 9 },
            },
          },
        };
      }
      if (req.method === 'settings.get') {
        return {
          result: { remote: { enabled: true, name: 'Mac Studio', relay: true, ownRelayEnabled: true, ownRelay: { url: 'https://own.corp:7443' } } },
        };
      }
      return { result: { ok: true } };
    },
  });

  await f.store.loadHostRemoteAccess(hostId);
  const status = f.store.remoteStatusForHost(hostId);
  const settings = f.store.remoteSettingsForHost(hostId);
  assert.ok(status);
  assert.ok(settings);
  assert.equal(status.devices.length, 2);
  assert.equal(status.officialRegions[0].label, 'Tokyo');
  assert.equal(settings.officialRelay, true);
  assert.equal(settings.ownRelayEnabled, true);

  // Dual-relay capabilities reflect saved host metadata cleanly.
  const caps = f.store.hostRelayCapabilities(hostId);
  assert.equal(kit.isDualRelayHost(caps), true);
  assert.equal(caps.ownPinned, true);

  // Live push update refreshes cached remote status immediately.
  f.store.receiveUpdate(hostId, {
    remoteChanged: {
      state: 'running',
      hostName: 'Studio Renamed',
      online: ['dev-harmony', 'dev-ipad'],
      devices: status.devices,
      relay: { state: 'connected', regions: [] },
    },
  });
  assert.equal(f.store.remoteStatusForHost(hostId).hostName, 'Studio Renamed');
  assert.equal(f.store.remoteStatusForHost(hostId).devices.every(d => d.online), true);

  // Revoking another device returns removedSelf=false; revoking current device returns removedSelf=true.
  assert.equal(await f.store.removeHostPairedDevice(hostId, 'dev-ipad'), false);
  assert.equal(await f.store.removeHostPairedDevice(hostId, 'dev-harmony'), true);
});

function remoteFixture(answer) {
  const f = storeFixture();
  const calls = [];
  f.store.savedHosts.set('host-a', {});
  f.store.requestHost = async (hostId, method, params) => {
    calls.push({ method, params });
    return answer(method, params);
  };
  f.store.remoteAccessStatusByHost = { 'host-a': { devices: [{ id: 'dev-one', name: 'Phone' }, { id: 'dev-two', name: 'Tablet' }] } };
  return { store: f.store, calls };
}

test('activity is asked for each paired device and listed newest first', async () => {
  const { store, calls } = remoteFixture((method, params) => params.id === 'dev-one'
    ? [{ at: 30, kind: 'connected' }, { at: 10, kind: 'session-created', sessionId: 's1', title: null }]
    : [{ at: 20, kind: 'terminal-opened', projectPath: '/work/site' }]);
  const list = await store.fetchHostDeviceActivity('host-a');
  assert.deepEqual(calls, [
    { method: 'remote.activity', params: { id: 'dev-one' } },
    { method: 'remote.activity', params: { id: 'dev-two' } },
  ]);
  assert.deepEqual(list.map(e => [e.at, e.kind, e.deviceName, e.title, e.projectPath]), [
    [30, 'connected', 'Phone', undefined, undefined],
    [20, 'terminal-opened', 'Tablet', undefined, '/work/site'],
    [10, 'session-created', 'Phone', undefined, undefined],
  ]);
});

test('activity that cannot be read is not shown as none', async () => {
  const part = remoteFixture((method, params) => {
    if (params.id === 'dev-one') throw new Error('gone');
    return [{ at: 1, kind: 'connected' }];
  });
  assert.equal((await part.store.fetchHostDeviceActivity('host-a')).length, 1);
  const none = remoteFixture(() => { throw new Error('gone'); });
  await assert.rejects(none.store.fetchHostDeviceActivity('host-a'));
});

test('a device the computer did not rename or remove is not taken as done', async () => {
  const { store } = remoteFixture(method => method === 'remote.renameDevice' ? 'not_renamed' : 'not_removed');
  await assert.rejects(store.renameHostPairedDevice('host-a', 'dev-one', 'Desk phone'));
  await assert.rejects(store.removeHostPairedDevice('host-a', 'dev-one'));
});

test('AppStore sets authoritative relayIsOwn, preserves load metrics in refreshHostRelayLabels, hot-updates relay.own, and isolates own drain', async () => {
  const f = storeFixture();
  const bareIp = 'https://47.77.214.74:34945';
  const ownOrigin = 'https://198.51.100.20:7443';
  const drainLog = [];
  f.regions.noteDrain = (origin, official) => drainLog.push([origin, official]);
  let regionLabel = null;
  let originRtt = null;
  f.regions.regionName = origin => origin === bareIp ? regionLabel : null;
  f.regions.rttForOrigin = origin => origin === bareIp ? originRtt : null;

  const link = f.store.newLink('host-ip');
  link.loadSupported = true;
  f.store.connections.set('host-ip', link);
  f.store.clients.set('host-ip', { wire: { identify() {}, listSessions: () => ({ id: 1 }) }, setConnected() {}, cancelCalls() {}, async call() {} });

  // 1) Official bare-IP connection has relayIsOwn === false even without a loaded region name yet.
  const host = {
    id: 'host-ip',
    hostKey: 'host-ip',
    name: 'Studio',
    platform: 'darwin',
    version: '0.1.54',
    route: 'relay',
    addresses: [],
    relay: { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', urls: [kit.RELAY_URL] },
    lastRelay: bareIp,
    lastRelayOwn: false,
    relayPreference: 'own',
  };
  f.store.connected(host, false, 'dev-1');
  const initialRow = f.store.hosts.find(h => h.id === 'host-ip');
  assert.equal(initialRow.relayOrigin, bareIp);
  assert.equal(initialRow.relayIsOwn, false);
  assert.equal(initialRow.loadSupported, true);

  // Inject live CPU/memory metrics and verify refreshHostRelayLabels preserves them while hot-updating region & latency.
  initialRow.cpuPercent = 37;
  initialRow.memoryPercent = 64;
  regionLabel = 'Shanghai';
  originRtt = 16;
  const revBefore = f.store.hostAdminRevision;
  f.store.refreshHostRelayLabels();
  const refreshedRow = f.store.hosts.find(h => h.id === 'host-ip');
  assert.equal(refreshedRow.relayRegion, 'Shanghai');
  assert.equal(refreshedRow.relayIsOwn, false);
  assert.equal(refreshedRow.latencyMs, 16);
  assert.equal(refreshedRow.loadSupported, true);
  assert.equal(refreshedRow.cpuPercent, 37);
  assert.equal(refreshedRow.memoryPercent, 64);
  assert.ok(f.store.hostAdminRevision > revBefore);

  // 2) Fallback without lastRelayOwn checks ONLY this host's explicit ownRelayEndpoint, never !trustedRelay.
  const fallbackHost = {
    id: 'host-fallback',
    hostKey: 'host-fallback',
    name: 'Fallback',
    platform: 'linux',
    version: '0.1.54',
    route: 'relay',
    addresses: [],
    relay: { id: 'bbbbbbbbbbbbbbbbbbbbbbbbbb', urls: [kit.RELAY_URL] },
    lastRelay: bareIp,
  };
  f.store.savedHosts.set('host-fallback', fallbackHost);
  f.store.showHost(fallbackHost, 'connected');
  assert.equal(f.store.hosts.find(h => h.id === 'host-fallback').relayIsOwn, false);

  // 3) relay.own push updates savedHosts and triggers hot-refresh of host metadata.
  const revBeforeOwn = f.store.hostAdminRevision;
  link.callbacks.onReceive(JSON.stringify({ type: 'relay.own', own: { url: ownOrigin, rtt: 5 } }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.store.savedHosts.get('host-ip').relay.own.url, ownOrigin);
  assert.ok(f.store.hostAdminRevision > revBeforeOwn);

  // 4) onRelayDrain forwards official=false for own relays and official=true for official relays.
  link.options.onRelayDrain(ownOrigin, false);
  link.options.onRelayDrain(bareIp, true);
  assert.deepEqual(drainLog, [[ownOrigin, false], [bareIp, true]]);
});

test('UI route labels and ArkUI ForEach keys never misclassify official bare-IP relays as own relays', () => {
  const homeHostGroupsSrc = read('components/HomeHostGroups.ets');
  const computerPickerSrc = read('components/ComputerPicker.ets');
  const hostViewSrc = read('pages/HostViewPage.ets');
  const homeSessionsSrc = read('pages/HomeSessionsTab.ets');
  const hostsViewSrc = read('pages/HostsView.ets');

  // HomeHostGroups must not classify own relays via isOwnRelayOrigin or relayPreference === 'own'.
  assert.doesNotMatch(homeHostGroupsSrc, /isOwnRelayOrigin/);
  assert.doesNotMatch(homeHostGroupsSrc, /relayPreference\s*===\s*'own'/);
  assert.match(homeHostGroupsSrc, /host\.relayIsOwn\s*===\s*true/);

  // ComputerPicker must rely on host.relayIsOwn === true and include relay metadata in ForEach keys.
  assert.doesNotMatch(computerPickerSrc, /relayPreference\s*===\s*'own'/);
  assert.match(computerPickerSrc, /host\.relayIsOwn\s*===\s*true/);
  assert.match(computerPickerSrc, /host\.relayOrigin[\s\S]*host\.relayRegion[\s\S]*host\.relayIsOwn/);

  // HostViewPage distinguishes own vs official relay via relayIsOwn and reacts to RelayRegionStore updates.
  assert.match(hostViewSrc, /h\.relayIsOwn\s*===\s*true/);
  assert.match(hostViewSrc, /RELAY_REGION_STATE_KEY/);
  assert.match(hostViewSrc, /sanitizeOfficialRegionLabel/);

  // HomeSessionsTab and HostsView include relay ownership & origin fields in ForEach keys for live redraws.
  assert.match(homeSessionsSrc, /group\.host\.relayOrigin[\s\S]*group\.host\.relayRegion[\s\S]*group\.host\.relayIsOwn/);
  assert.match(homeSessionsSrc, /host\.relayOrigin[\s\S]*host\.relayRegion[\s\S]*host\.relayIsOwn/);
  assert.match(hostsViewSrc, /host\.relayIsOwn[\s\S]*caps\.ownOrigin/);

  // Execute compactHeaderConnection and pickerConnectionText directly for official bare-IP vs own relay.
  const compactMatch = homeHostGroupsSrc.match(/export function compactHeaderConnection[\s\S]*?\n}/);
  assert.ok(compactMatch);
  const compactFn = new Function(
    'projectStrings', 'hostNeedsKettuUpdate', 'hostSignalOf', 'formatCompactRelative',
    stripTypeScriptTypes(compactMatch[0].replace(/^export /, '')) + '\nreturn compactHeaderConnection;',
  )(
    () => ({ sameNetwork: 'Same network', yourRelay: 'Your relay', connectingDots: 'Connecting…', reconnectingDots: 'Reconnecting…', cantConnect: "Can't connect", offline: 'Offline' }),
    () => false,
    h => h.signal ?? 'connected',
    () => 'now',
  );
  const stringsEn = { language: 'en', homeUpdateNeeded: 'Update', homeHeaderRelay: 'Relay', homeHeaderOfflineSince: 'Offline {when}' };
  const officialBareIpHost = {
    id: 'h1', connection: 'relay', signal: 'connected',
    relayOrigin: 'https://47.77.214.74:34945', relayIsOwn: false, relayPreference: 'own', relayRegion: 'Shanghai',
  };
  const ownHost = {
    id: 'h2', connection: 'relay', signal: 'connected',
    relayOrigin: 'https://198.51.100.20:7443', relayIsOwn: true, relayPreference: 'auto',
  };
  assert.equal(compactFn(officialBareIpHost, undefined, stringsEn), 'Relay');
  assert.equal(compactFn(ownHost, undefined, stringsEn), 'Your relay');

  const pickerMatch = computerPickerSrc.match(/export function pickerConnectionText[\s\S]*?\n}/);
  assert.ok(pickerMatch);
  const pickerFn = new Function(
    'projectStrings', 'hostNeedsKettuUpdate', 'hostSignalOf', 'formatOfflineDuration',
    stripTypeScriptTypes(pickerMatch[0].replace(/^export /, '')) + '\nreturn pickerConnectionText;',
  )(
    () => ({ sameNetwork: 'Same network', yourRelay: 'Your relay', kettuRelayRegion: 'Kettu relay · {region}', kettuRelay: 'Kettu relay', connectingDots: 'Connecting…', reconnectingDots: 'Reconnecting…', offlineSince: 'Offline {when}', offline: 'Offline', needsKettuUpdate: 'Update' }),
    () => false,
    h => h.signal ?? 'connected',
    () => '',
  );
  assert.equal(pickerFn(officialBareIpHost, undefined, 'en', 0), 'Kettu relay · Shanghai');
  assert.equal(pickerFn(ownHost, undefined, 'en', 0), 'Your relay');
});

test('AppStore decodes desktop remote.status relay.relays / relay.available with local knownRegionRows fallback', async () => {
  const f = storeFixture();
  const hostId = 'host-desktop-relays';
  f.regions.knownRegionRows = () => [
    {
      id: 'hz',
      origin: 'https://hz.yuyu-code-relay.anzhiyu.com',
      name: 'Hangzhou',
      names: { 'zh-CN': '杭州', en: 'Hangzhou' },
      state: 'active',
      pinned: false,
      rtt: 30,
      measured: true,
    },
  ];
  const host = {
    id: hostId,
    hostKey: hostId,
    name: 'DESKTOP-O9J83F7',
    platform: 'win32',
    version: '0.2.5',
    route: 'direct',
    addresses: ['192.168.1.25'],
  };
  f.store.savedHosts.set(hostId, host);
  f.store.showHost(host, 'connected');
  f.store.hostDeviceIds.set(hostId, 'dev-harmony');
  f.store.clients.set(hostId, {
    wire: { request(method, params) { return { id: 1, method, params }; } },
    async call(req) {
      if (req.method === 'remote.status') {
        return {
          result: {
            state: 'on',
            hostName: 'DESKTOP-O9J83F7',
            online: ['dev-harmony'],
            devices: [{ id: 'dev-harmony', name: 'Mate 70', platform: 'HarmonyOS', kind: 'harmonyos' }],
            relay: {
              state: 'on',
              relays: [{ id: 'hz', url: 'https://hz.yuyu-code-relay.anzhiyu.com', connection: { state: 'connected' }, rtt: 30 }],
              available: [
                { id: 'hz', url: 'https://hz.yuyu-code-relay.anzhiyu.com', connection: { state: 'connected' }, rtt: 30 },
                { id: 'main', url: kit.RELAY_URL, connection: { state: 'standby' }, rtt: 190 },
              ],
            },
          },
        };
      }
      if (req.method === 'settings.get') {
        return { result: { remote: { enabled: true, name: 'DESKTOP-O9J83F7', relay: true, ownRelayEnabled: false } } };
      }
      return { result: { ok: true } };
    },
  });

  await f.store.loadHostRemoteAccess(hostId);
  const status = f.store.remoteStatusForHost(hostId);
  assert.ok(status);
  assert.equal(status.officialState, 'connected');
  assert.equal(status.officialRegions.length, 2);
  assert.equal(status.officialRegions[0].id, 'hz');
  assert.equal(status.officialRegions[0].active, true);
  assert.equal(status.officialRegions[0].rtt, 30);
  assert.equal(status.officialRegions[1].id, 'main');
  assert.equal(status.officialRegions[1].active, false);
});

test('AppStore pairs through an own relay without requesting an account token', async () => {
  const f = storeFixture();
  f.account.state = { status: 'signedOut', error: '' };
  let officialTokenCalls = 0;
  f.account.relayToken = async () => { officialTokenCalls++; return { token: 'should-not-use' }; };
  let officialMainCalls = 0;
  f.regions.mainCredential = async () => { officialMainCalls++; return 'should-not-use'; };

  const ownOrigin = 'https://relay.selfhosted.test:7443';
  const ownPin = kit.encodeBase64Url(new Uint8Array(32).fill(5));
  const ownComputer = {
    id: `own:${ownOrigin}:aaaaaaaaaaaaaaaaaaaaaaaaaa`,
    name: 'HomeServer',
    platform: 'linux',
    client: undefined,
    state: {
      kind: 'connect',
      host: {
        relayId: 'aaaaaaaaaaaaaaaaaaaaaaaaaa',
        publicKey: kit.encodeBase64Url(new Uint8Array(32).fill(2)),
        name: 'HomeServer',
        platform: 'linux',
        relays: [ownOrigin],
        relayEndpoints: [{ url: ownOrigin, pin: ownPin, own: true }],
        own: true,
        ownRelayOrigin: ownOrigin,
      },
    },
  };

  await f.store.pairWithComputer(ownComputer);
  assert.equal(f.pairings.length, 1);
  assert.equal(f.store.pairing.isOwnRelay, true);
  assert.equal(f.store.pairing.ownRelayLabel, 'relay.selfhosted.test:7443');

  const hello = f.pairings[0].hello();
  assert.equal(hello.account, undefined);

  await f.pairings[0].connect();
  assert.equal(f.ownDialCalls?.length, 1);
  assert.equal(f.ownDialCalls[0].target.own, true);
  assert.equal(f.ownDialCalls[0].dialer.pinOf, undefined);
  assert.equal(f.dialOptions, undefined);
  assert.equal(officialTokenCalls, 0);
  assert.equal(officialMainCalls, 0);
  assert.equal(f.notices.some((n) => n[0] === 'dialed'), false);

  const res = await f.store.saveOwnRelayDiscoveryLink(`https://relay.selfhosted.test#key=krk_${kit.encodeBase64Url(new Uint8Array(32).fill(1))}`);
  assert.equal(res.ok, true);
  assert.equal(f.notices.some((n) => n[0] === 'ownDiscovery'), true);
  await f.store.clearOwnRelayDiscoveryLink();
  assert.equal(f.clearedOwnLinks, 1);
});

test('AppStore language switch re-translates active fallback errors, does not resurrect cleared errors, and ticks usageFeed', async () => {
  const f = storeFixture();
  const hostCleared = 'host-cleared';
  const hostActive = 'host-active';
  f.store.languagePreference = 'en';
  f.store.hostOnline = () => true;

  for (const hostId of [hostCleared, hostActive]) {
    const emptyFailureClient = {
      wire: {
        listRoutines: () => ({ method: 'routines.list' }),
        listWorkflows: () => ({ method: 'workflows.list' }),
        updatesCheck: () => ({ method: 'updates.check' }),
      },
      call: async () => { throw new Error('   '); },
    };
    f.store.clients.set(hostId, emptyFailureClient);
    await f.store.refreshRoutines(hostId);
    await f.store.refreshWorkflows(hostId);
    await assert.rejects(() => f.store.checkHostUpdate(hostId));
  }

  assert.equal(f.store.routinesErrorByHost[hostCleared], 'Failed to load routines');
  assert.equal(f.store.workflowsErrorByHost[hostCleared], 'Failed to load workflows');
  assert.equal(f.store.hostUpdateErrorByHost[hostCleared], 'Check failed');
  assert.equal(f.store.routinesErrorByHost[hostActive], 'Failed to load routines');
  assert.equal(f.store.workflowsErrorByHost[hostActive], 'Failed to load workflows');
  assert.equal(f.store.hostUpdateErrorByHost[hostActive], 'Check failed');

  f.store.receiveUpdate(hostCleared, {
    fullRoutines: [],
    workflows: [],
    updateStatus: { state: 'upToDate' },
  });

  assert.equal(f.store.routinesErrorByHost[hostCleared], undefined);
  assert.equal(f.store.workflowsErrorByHost[hostCleared], undefined);
  assert.equal(f.store.hostUpdateErrorByHost[hostCleared], undefined);
  assert.equal(f.store.routinesFallbackErrorByHost.has(hostCleared), false);
  assert.equal(f.store.workflowsFallbackErrorByHost.has(hostCleared), false);
  assert.equal(f.store.hostUpdateFallbackErrorByHost.has(hostCleared), false);

  let usageTicks = 0;
  f.store.usageFeed = { tick() { usageTicks++; } };

  f.store.setLanguagePreference('zh-CN');

  assert.equal(f.store.routinesErrorByHost[hostCleared], undefined);
  assert.equal(f.store.workflowsErrorByHost[hostCleared], undefined);
  assert.equal(f.store.hostUpdateErrorByHost[hostCleared], undefined);
  assert.equal(f.store.routinesErrorByHost[hostActive], '加载定时任务失败');
  assert.equal(f.store.workflowsErrorByHost[hostActive], '加载工作流失败');
  assert.equal(f.store.hostUpdateErrorByHost[hostActive], '检查更新失败');
  assert.equal(usageTicks, 1);

  f.store.setLanguagePreference('system');
  assert.equal(usageTicks, 2);
  f.store.onSystemLanguageChanged();
  assert.equal(usageTicks, 3);
});

// Paired computers of which a stored record is damaged, or that are out of reach for a while.

const hostKeyOf = byte => kit.encodeBase64Url(new Uint8Array(32).fill(byte));
const desk = { id: hostKeyOf(0x11), hostKey: hostKeyOf(0x11), name: 'desk-linux', platform: 'linux', addresses: [] };
/** `attic-pc` with addresses that are no list, and a field no version of the app knows. */
const damagedAttic = { id: hostKeyOf(0x22), hostKey: hostKeyOf(0x22), name: 'attic-pc', platform: 'win32', addresses: 'front door', shelf: [1, 2] };
const travel = { id: hostKeyOf(0x33), hostKey: hostKeyOf(0x33), name: 'travel-mac', platform: 'darwin', addresses: [] };

test('a pairing identity survives metadata updates and restarts but changes on replacement', async () => {
  const f = pairedFixture(desk);
  const prior = f.LiveHost.pairingKey(desk.id);
  const save = async phone => {
    const review = await phone.LiveHost.beginPairingReview();
    await phone.LiveHost.savePairedHost(desk, new Uint8Array(32).fill(4), { review, current: () => true });
    await phone.LiveHost.clearPairingReview(review);
    return phone.LiveHost.pairingKey(desk.id);
  };
  const initial = await save(f);
  assert.notEqual(initial, prior);
  await f.LiveHost.updatePairedHost({ ...desk, name: 'New name' });
  const restarted = f.restart();
  await restarted.LiveHost.loadPairedHosts();
  assert.equal(restarted.LiveHost.pairingKey(desk.id), initial);
  assert.notEqual(await save(restarted), initial);
});

/** The store of the app over the real `LiveHost` storage and a made-up asset store. */
function pairedFixture(...records) {
  return pairedFixtureForUI(kit.IOS_PARITY_UI, ...records);
}

function pairedFixtureForUI(parity, ...records) {
  const f = storeFixture(parity);
  f.regions.onStateChange = () => {};
  const Tag = { ALIAS: 'alias', DATA_LABEL_NORMAL_1: 'group', DATA_LABEL_NORMAL_2: 'data', DATA_LABEL_NORMAL_3: 'version', SECRET: 'secret',
    ACCESSIBILITY: 'accessibility', SYNC_TYPE: 'sync', CONFLICT_RESOLUTION: 'conflict', RETURN_TYPE: 'return',
    RETURN_LIMIT: 'limit', RETURN_OFFSET: 'offset' };
  const NOT_FOUND = 24000002;
  const rows = new Map();
  const missing = () => Object.assign(new Error('not found'), { code: NOT_FOUND });
  const alias = query => kit.utf8Decode(query.get(Tag.ALIAS));
  const asset = {
    Tag, ReturnType: { ATTRIBUTES: 0, ALL: 1 }, ErrorCode: { NOT_FOUND }, Accessibility: {}, SyncType: {}, ConflictResolution: { THROW_ERROR: 1, OVERWRITE: 0 },
    async query(query) {
      if (f.locked) throw Object.assign(new Error('locked'), { code: 24000005 });
      if (query.has(Tag.RETURN_LIMIT)) {
        assert.equal(query.get(Tag.RETURN_TYPE), asset.ReturnType.ATTRIBUTES);
        const offset = query.get(Tag.RETURN_OFFSET) ?? 0;
        return [...rows.keys()].slice(offset, offset + query.get(Tag.RETURN_LIMIT)).map((alias) => ({
          get(tag) {
            assert.equal(tag, Tag.ALIAS);
            return kit.utf8Encode(alias);
          },
        }));
      }
      const group = kit.utf8Decode(query.get(Tag.DATA_LABEL_NORMAL_1));
      const found = [...rows.values()].filter(row => (!query.has(Tag.ALIAS) || alias(row) === alias(query)) && row.has(Tag.DATA_LABEL_NORMAL_1) && kit.utf8Decode(row.get(Tag.DATA_LABEL_NORMAL_1)) === group);
      if (found.length === 0) throw missing();
      return found;
    },
    addSync(attributes) {
      if (f.full) throw Object.assign(new Error('no room'), { code: 24000006 });
      if (attributes.get(Tag.CONFLICT_RESOLUTION) === 1 && rows.has(alias(attributes))) throw new Error('conflict');
      rows.set(alias(attributes), new Map(attributes));
    },
    async add(attributes) {
      this.addSync(attributes);
      if (attributes.has(Tag.DATA_LABEL_NORMAL_2) && !alias(attributes).startsWith('kettu.damaged-host.')) {
        await f.added?.();
      }
    },
    async remove(query) {
      if (f.locked) throw Object.assign(new Error('locked'), { code: 24000005 });
      if (!query.has(Tag.ALIAS)) {
        const group = kit.utf8Decode(query.get(Tag.DATA_LABEL_NORMAL_1));
        assert.ok(f.allowedRemovalGroups.has(group), group);
        for (const [key, row] of rows) {
          if (row.has(Tag.DATA_LABEL_NORMAL_1) && kit.utf8Decode(row.get(Tag.DATA_LABEL_NORMAL_1)) === group) rows.delete(key);
        }
        return;
      }
      if (!rows.delete(alias(query))) throw missing();
    },
    async update(query, attributes) { for (const [tag, value] of attributes) rows.get(alias(query)).set(tag, value); },
  };
  const { removeCompanyAliases } = load('state/CompanyAssets.ets', { asset, utf8Encode: kit.utf8Encode });
  f.forgottenSound = [];
  const deps = { ...kit, IOS_PARITY_UI: parity, asset, removeCompanyAliases, registerHarmonyCrypto() {},
    forgetDesktopSound: (...args) => f.forgottenSound.push(args), HarmonyTransportDialer: class {}, relayRegions: f.regions };
  const code = source('state/LiveHost.ets').replace(/^\{ LiveHostCallbacks[^\n]*\n/m, '');
  const storage = new Function(...Object.keys(deps),
    code + '\nreturn { LiveHost, currentHostStorageScope, setHostStorageScope };')(...Object.values(deps));
  f.currentHostStorageScope = storage.currentHostStorageScope;
  f.setHostStorageScope = storage.setHostStorageScope;
  f.purgeScopeHosts = storage.LiveHost.purgeScopeHosts;
  f.allowedRemovalGroups = new Set(['yuyu.pending-pairing.v1']);
  for (const name of ['loadPairedHosts', 'savePairedHost', 'updatePairedHost', 'forgetHost', 'pairingKey', 'beginPairingReview', 'clearPairingReview']) f.LiveHost[name] = storage.LiveHost[name];
  f.connected = [];
  f.store.reconnect = async id => { f.connected.push(f.store.savedHosts.get(id).name); };
  f.put = (id, text) => rows.set(`kettu.host.${id}`, new Map([
    [Tag.ALIAS, kit.utf8Encode(`kettu.host.${id}`)], [Tag.DATA_LABEL_NORMAL_1, kit.utf8Encode('kettu.paired-host.v1')],
    [Tag.DATA_LABEL_NORMAL_2, kit.utf8Encode(text)], [Tag.SECRET, new Uint8Array(32).fill(9)],
  ]));
  f.rows = rows;
  f.restart = () => {
    const restarted = pairedFixtureForUI(parity);
    for (const [name, data] of rows) restarted.rows.set(name, new Map(data));
    return restarted;
  };
  f.secret = id => rows.get(`kettu.host.${id}`)?.get(Tag.SECRET);
  f.stored = id => kit.utf8Decode(rows.get(`kettu.host.${id}`)?.get(Tag.DATA_LABEL_NORMAL_2) ?? new Uint8Array(0));
  f.copy = id => rows.get(`kettu.damaged-host.${id}`);
  f.copied = id => kit.utf8Decode(f.copy(id)?.get(Tag.DATA_LABEL_NORMAL_2) ?? new Uint8Array(0));
  f.repair = async host => {
    await f.store.pairWithComputer({ state: { kind: 'connect', host: { ...computer.state.host, publicKey: host.id } } });
    const member = f.pairings.at(-1);
    member.onStep({ kind: 'compare', code: '123456', matched: false });
    await f.store.confirmPairing();
    member.onStep({ kind: 'added', host });
    await new Promise(resolve => setImmediate(resolve));
  };
  f.names = () => f.store.hosts.map(host => host.name);
  for (const record of records) f.put(record.id, JSON.stringify(record));
  return f;
}

test('a company host cleanup reports storage failures and also clears its isolated damaged copies', async () => {
  const f = pairedFixture(desk);
  const scope = kit.computeInstanceScopeKey('https://corp.example', '550e8400-e29b-41d4-a716-446655440010');
  const alias = `yuyu.inst.${scope}.host.${desk.id}`;
  f.allowedRemovalGroups.add(`yuyu.inst.${scope}.paired-host.v1`);
  const other = `yuyu.inst.${scope}.damaged-host-other.${desk.id}`;
  f.rows.set(other, new Map());
  f.rows.set(`yuyu.inst.${scope}.damaged-host.${travel.id}`, new Map());
  f.rows.set(alias, new Map([
    ['alias', kit.utf8Encode(alias)], ['group', kit.utf8Encode(`yuyu.inst.${scope}.paired-host.v1`)],
    ['data', kit.utf8Encode('{broken')],
  ]));
  f.setHostStorageScope(scope);
  assert.deepEqual((await f.LiveHost.loadPairedHosts()).copied, [desk.id]);
  f.setHostStorageScope('official');
  f.locked = true;
  await assert.rejects(f.purgeScopeHosts(scope));
  assert.deepEqual(f.forgottenSound, []);
  f.locked = false;
  await f.purgeScopeHosts(scope);
  assert.deepEqual(f.forgottenSound, [[scope]]);
  assert.deepEqual([...f.rows.keys()], [`kettu.host.${desk.id}`, other]);
});

test('forgetting a pairing drops only that computer sound choice after removal', async () => {
  const f = pairedFixture(desk);
  assert.equal(await f.LiveHost.forgetHost(desk.id, () => false), false);
  assert.deepEqual(f.forgottenSound, []);
  assert.equal(await f.LiveHost.forgetHost(desk.id), true);
  assert.deepEqual(f.forgottenSound, [['official', desk.id]]);
});

test('wide computer choice survives two restores of the same two records at different times', async t => {
  let now = 10000;
  t.mock.method(Date, 'now', () => now);
  const first = pairedFixtureForUI(true, desk, travel);
  await first.store.restoreHosts();
  const scope = JSON.stringify(['official', 'account-one']);
  const selected = first.store.hosts.find(host => host.id === travel.id);
  assert.equal(selected.pairedAt, 10000);
  const saved = rememberComputer('[]', scope, selected, first.store.hostPairingKey(travel.id));
  now = 20000;
  const next = first.restart();
  await next.store.restoreHosts();
  assert.deepEqual(next.store.hosts.map(host => host.pairedAt), [20000, 20000]);
  const restored = restoreComputer(saved, scope, next.store.hosts, id => next.store.hostPairingKey(id));
  assert.equal(restored, travel.id);
});

test('a new pairing identity survives a rename and restart but expires after removal and pairing again', async () => {
  const first = pairedFixtureForUI(true, desk);
  await first.store.restoreHosts();
  await first.repair(travel);
  const key = first.store.hostPairingKey(travel.id);
  await first.LiveHost.updatePairedHost({ ...travel, name: 'renamed' });
  const next = first.restart();
  await next.store.restoreHosts();
  assert.ok(next.names().includes('renamed'));
  assert.equal(next.store.hostPairingKey(travel.id), key);
  await next.store.removeHost(travel.id);
  await next.repair(travel);
  const last = next.restart();
  await last.store.restoreHosts();
  assert.ok(last.names().includes(travel.name));
  assert.notEqual(last.store.hostPairingKey(travel.id), key);
});

test('the legacy interface also keeps its pairing identity across restarts', async () => {
  const first = pairedFixtureForUI(false, desk);
  await first.store.restoreHosts();
  await first.repair(travel);
  const identity = first.store.hostPairingKey(travel.id);
  assert.notEqual(identity, JSON.stringify(['official', travel.id, 0]));
  assert.ok(first.rows.get('kettu.host.' + travel.id).has('version'));
  const next = first.restart();
  await next.store.restoreHosts();
  assert.equal(next.store.hostPairingKey(travel.id), identity);
});

const { buildUnifiedReviewItems } = load('components/OverviewReviewTypes.ets', kit);

async function handledRequests(...hosts) {
  const f = pairedFixture(...hosts);
  const { store } = f;
  store.accountChanged();
  await store.restoreHosts();
  store.globalNeedItems = () => hosts.map(host => ({
    id: host.id + '/request', kind: 'session', hostId: host.id, hostName: host.name, askedAt: 1,
  }));
  const receipt = host => {
    const item = buildUnifiedReviewItems(store, null).find(row => row.hostId === host.id);
    return {
      key: item.key, hostId: item.hostId, hostName: item.hostName, resolutionScope: item.resolutionScope,
      title: 'Review change', projectName: 'Project', answerLabel: 'Allowed', declined: false, at: 2,
    };
  };
  f.handled = (id = null) => store.overviewResolvedRecords.filter(row => !id || row.hostId === id).map(row => row.hostName);
  f.receipts = hosts.map(receipt);
  for (const row of f.receipts) store.recordOverviewResolved(row);
  assert.equal(f.handled().length, hosts.length);
  return f;
}

test('handled requests follow the signed-in account even when it has no computers', async () => {
  const f = await handledRequests(desk);
  const { store } = f;
  const [receipt] = f.receipts;
  f.account.state.reading.account.id = 'second';
  store.accountChanged();
  store.hosts = [];
  assert.deepEqual(f.handled(), []);
  f.account.state.reading.account.id = 'account-one';
  store.accountChanged();
  store.showHost(desk, 'connected');
  store.recordOverviewResolved(receipt);
  assert.deepEqual(store.overviewResolvedRecords, []);
});

test('handled requests stay on one server for the same account', async () => {
  const f = await handledRequests(desk);
  f.setHostStorageScope('another');
  await f.store.handleInstanceSwitched(null);
  assert.deepEqual(f.handled(), []);
  assert.deepEqual(f.store.overviewResolvedRecords, []);
});

test('removing and pairing a computer with the same id keeps handled requests only for other computers', async () => {
  const f = await handledRequests(desk, travel);
  await f.store.removeHost(desk.id);
  assert.deepEqual(f.handled(), [travel.name]);
  await f.repair({ ...desk, name: 'Replacement' });
  assert.ok(f.names().includes('Replacement'));
  assert.deepEqual(f.handled(desk.id), []);
  assert.deepEqual(f.handled(), [travel.name]);
});

test('handled requests are rechecked as soon as the pairing changes, before the host list refreshes', async () => {
  const f = await handledRequests(desk);
  const review = await f.LiveHost.beginPairingReview();
  await f.LiveHost.savePairedHost({ ...desk, name: 'Replacement' }, new Uint8Array(32).fill(4),
    { review, current: () => true });
  assert.deepEqual(f.handled(), []);
  assert.deepEqual(f.handled(desk.id), []);
});

test('handled requests survive backgrounding and reconnecting the same pairing', async () => {
  const f = await handledRequests(desk);
  f.store.setForeground(false);
  f.store.showHost(desk, 'offline');
  assert.deepEqual(f.handled(), [desk.name]);
  f.store.setForeground(true);
  f.store.showHost(desk, 'reconnecting');
  f.store.showHost(desk, 'connected');
  f.store.accountChanged();
  assert.deepEqual(f.handled(desk.id), [desk.name]);
});

test('a damaged pairing hides no other computer and stays as it is stored', async () => {
  for (const bad of [JSON.stringify(damagedAttic), JSON.stringify(damagedAttic).slice(0, 40)]) {
    const f = pairedFixture();
    f.put(damagedAttic.id, bad);
    f.put(desk.id, JSON.stringify(desk));
    await f.store.restoreHosts();
    assert.deepEqual(f.names(), ['desk-linux']);
    assert.deepEqual(f.connected, ['desk-linux']);
    assert.deepEqual(f.store.unreadableHostIds, [damagedAttic.id]);
    assert.equal(f.store.hostsUnread, false);

    // A save of a good record, and a new pairing.
    await f.LiveHost.updatePairedHost({ ...desk, name: 'desk-2' });
    await f.repair(travel);
    await f.store.removeHost(desk.id);
    assert.deepEqual(f.deletedPrefs, [`nf.official.${desk.id}`]);
    assert.equal(f.stored(damagedAttic.id), bad);
    assert.deepEqual(f.names(), ['travel-mac']);
    assert.deepEqual(f.store.unreadableHostIds, [damagedAttic.id]);
  }
});

test('pairing the computer again replaces its damaged record', async () => {
  const f = pairedFixture(damagedAttic, desk);
  await f.store.restoreHosts();
  await f.repair({ ...damagedAttic, addresses: [] });
  assert.deepEqual(f.store.unreadableHostIds, []);
  assert.deepEqual((await f.LiveHost.loadPairedHosts()).hosts.map(host => host.name), ['attic-pc', 'desk-linux']);
});

test('removing takes the damaged records only, and says why when it does not work', async () => {
  const f = pairedFixture(damagedAttic, desk);
  await f.store.restoreHosts();
  f.locked = true;
  assert.equal(await f.store.removeUnreadableHosts(), 'locked');
  assert.deepEqual(f.store.unreadableHostIds, [damagedAttic.id]);
  assert.equal(f.stored(damagedAttic.id), JSON.stringify(damagedAttic));
  f.locked = false;
  assert.equal(await f.store.removeUnreadableHosts(), null);
  assert.deepEqual(f.store.unreadableHostIds, []);
  assert.equal(f.stored(damagedAttic.id), '');
  assert.equal(f.stored(desk.id), JSON.stringify(desk));
  assert.equal(f.copied(damagedAttic.id), JSON.stringify(damagedAttic));
  assert.equal(kit.utf8Decode(f.copy(damagedAttic.id).get('secret')), 'no key');
  // The copy is no paired computer.
  await f.store.restoreHosts();
  assert.deepEqual(f.store.unreadableHostIds, []);
  assert.deepEqual(f.names(), ['desk-linux']);
});

test('a damaged record without a copy cannot be removed, and the reason is there', async () => {
  const f = pairedFixture(damagedAttic, desk);
  f.full = true;
  await f.store.restoreHosts();
  assert.deepEqual(f.store.unreadableHostIds, [damagedAttic.id]);
  assert.deepEqual(f.store.removableHostIds, []);
  assert.equal(f.store.hostCopyProblem, 'no room');
  assert.equal(await f.store.removeUnreadableHosts(), null);
  assert.equal(f.stored(damagedAttic.id), JSON.stringify(damagedAttic));
  // Trying again when there is room makes the copy.
  f.full = false;
  await f.store.restoreHosts();
  assert.deepEqual(f.store.removableHostIds, [damagedAttic.id]);
  assert.equal(f.store.hostCopyProblem, '');
});

test('pairings out of reach at first are read when the app is opened again', async () => {
  const f = pairedFixture(desk);
  f.locked = true;
  await f.store.restoreHosts();
  assert.deepEqual(f.names(), []);
  assert.equal(f.store.hostsUnread, true);
  // Nothing is damaged as far as it can tell, so there is nothing to remove.
  assert.deepEqual(f.store.removableHostIds, []);
  assert.equal(f.store.showsOnboarding, false);
  assert.equal(f.store.nothingPaired, false, 'Home does not say that no computer is paired');
  // A new pairing has a record of its own.
  await f.repair(travel);
  assert.equal(f.stored(desk.id), JSON.stringify(desk));
  f.locked = false;
  f.store.setForeground(false);
  f.store.setForeground(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.store.hostsUnread, false);
  assert.deepEqual(f.names().sort(), ['desk-linux', 'travel-mac']);
});

test('The lock screen covers every page (37)', async () => {
  const f = daemonFixture();
  f.delivery = async () => { f.appLocked = true; };
  await f.start();
  f.accept();
  await f.done;
  assert.ok(f.events().includes('deliver'));
  assert.ok(!f.events().includes('attach'));
});

test('a local parse failure releases the snapshot without publishing a computer refusal', async () => {
  const published = [];
  const client = new HostSessions('host', 'Mac', async () => {}, update => published.push(update));
  const request = client.wire.snapshotSession('s');
  const result = client.call(request);
  client.receive({ type: 'response', id: request.id, result: 17 });
  await assert.rejects(result, error => !(error instanceof HostCallError) && error.code === 'invalid_message');
  assert.equal(client.calls.size, 0);
  assert.equal(client.wire.pending.size, 0);
  assert.equal(client.isAwaited, false);
  assert.ok(!published.some(update => update.error));
  for (const code of ['busy', 'invalid_message', 'stream', 'download']) {
    const save = client.wire.request('roles.save');
    const call = client.call(save);
    client.receive({ type: 'error', id: save.id, error: { code, message: 'Denied', data: { reason: 'host_reason' } } });
    await assert.rejects(call, error => error instanceof HostCallError && error.code === code &&
      error.reason === 'host_reason' && error.hostText === 'Denied');
  }
  client.close();
});

test('report and sharing failures keep the reasons in ordinary replies', async () => {
  const client = new HostSessions('host', 'Mac', async () => {}, () => {});
  const answer = (request, result) => {
    const call = client.call(request);
    client.receive({ type: 'response', id: request.id, result });
    return call.catch(error => error);
  };
  for (const reason of ['too_large', 'failed']) {
    const error = await answer(client.wire.buildReport('Details', 'day', []), { ok: false, reason });
    assert.ok(error instanceof HostCallError);
    assert.equal(error.reason, reason);
    assert.match(rpcFailureWords(error, 'zh-CN'), reason === 'too_large' ? /过大|太大/ : /失败/);
  }
  const malformed = await answer(client.wire.buildReport('Details', 'day', []), { ok: true });
  assert.ok(malformed instanceof kit.HostResponseError);
  const refused = await answer(client.wire.openSharedLink('page'), { failed: 'network', message: 'No connection' });
  assert.ok(refused instanceof HostCallError);
  assert.equal(refused.reason, 'network');
  assert.equal(refused.hostText, 'No connection');
  client.close();
});

test('an unreadable reply on the pairing connection settles only its own call', async () => {
  const deps = { ...kit, registerHarmonyCrypto() {}, HarmonyTransportDialer: class {},
    HarmonyChannelCompression: class {} };
  const code = source('state/LiveHost.ets').replace(/^\{ LiveHostCallbacks[^\n]*\n/m, '');
  const LiveHost = new Function(...Object.keys(deps), code + '\nreturn LiveHost;')(...Object.values(deps));
  const live = new LiveHost({}, {});
  live.busy = true;
  const connection = live.createConnection(live.generation);
  const client = new HostSessions('host', 'Mac', async () => {}, () => {});
  live.pairingCalls = client;
  const request = client.wire.remoteStatus();
  const reply = client.call(request).catch(error => error);
  connection.downloads.beginResponse(request.id, 2, -1, false);
  assert.equal(client.calls.size, 0);
  assert.equal((await reply).message, 'invalid_message');
  client.close();
});

test('a cancelled write restores the previous credential and cannot erase a later pairing', async () => {
  for (const previous of [true, false]) {
    const f = pairedFixture(...(previous ? [desk] : []));
    const first = await f.LiveHost.beginPairingReview();
    const second = await f.LiveHost.beginPairingReview();
    const started = gate();
    const finish = gate();
    let current = true;
    f.added = async () => { started.resolve(); await finish.promise; };
    const cancelled = f.LiveHost.savePairedHost({ ...desk, name: 'stale' }, new Uint8Array(32).fill(1),
      { review: first, current: () => current });
    await started.promise;
    current = false;
    f.added = undefined;
    const check = assert.rejects(cancelled, /cancelled/);
    const fresh = f.LiveHost.savePairedHost({ ...desk, name: 'fresh' }, new Uint8Array(32).fill(2),
      { review: second, current: () => true });
    finish.resolve();
    await check;
    await fresh;
    await f.LiveHost.clearPairingReview(second);
    assert.equal(JSON.parse(f.stored(desk.id)).name, 'fresh');
    assert.equal(f.secret(desk.id)[0], 2);
    assert.deepEqual((await f.LiveHost.loadPairedHosts()).reviews, [first]);
  }
});

test('cancellation during storage leaves only the original record, including its key', async () => {
  for (const previous of [true, false]) {
    const f = pairedFixture(...(previous ? [desk] : []));
    const review = await f.LiveHost.beginPairingReview();
    let current = true;
    f.added = () => { current = false; };
    await assert.rejects(f.LiveHost.savePairedHost({ ...desk, name: 'stale' }, new Uint8Array(32).fill(1),
      { review, current: () => current }), /cancelled/);
    assert.equal(f.stored(desk.id), previous ? JSON.stringify(desk) : '');
    if (previous) assert.equal(f.secret(desk.id)[0], 9);
  }
});

test('after a crash reviewing devices cannot promote an unfinished pairing or replace an old key', async () => {
  for (const target of [travel, desk]) {
    const f = pairedFixture(desk);
    const review = await f.LiveHost.beginPairingReview();
    const other = await f.LiveHost.beginPairingReview();
    await f.LiveHost.clearPairingReview(other);
    // Preserve exactly what was on disk before the pending save could finish or undo itself.
    let restart;
    f.added = () => { restart ??= f.restart(); };
    await assert.rejects(f.LiveHost.savePairedHost({ ...target, name: 'pending' }, new Uint8Array(32).fill(1),
      { review, current: () => !restart }), /cancelled/);
    await restart.store.restoreHosts();
    assert.deepEqual(restart.connected, [desk.name]);
    assert.deepEqual(restart.store.pairingReviews, [review]);
    assert.match(review, /^[A-Za-z0-9_-]{22}$/);
    assert.doesNotMatch(JSON.stringify(restart.store.pairingReviews), /travel|address|key|nonce/);
    await restart.store.reviewedPairings();
    const second = restart.restart();
    const stored = await second.LiveHost.loadPairedHosts();
    assert.deepEqual(stored.reviews, []);
    assert.deepEqual(stored.hosts.map(host => host.name), [desk.name]);
    assert.equal(second.stored(desk.id), JSON.stringify(desk));
    assert.equal(second.secret(desk.id)[0], 9);
    assert.equal(second.secret(travel.id), undefined);
    assert.equal(second.rows.size, 1);
    await second.store.restoreHosts();
    assert.deepEqual(second.connected, [desk.name]);
  }
});

test('only a company denying every self-hosted route explains a connection failure as policy', async () => {
  const origin = 'https://own.corp.test';
  const backup = 'https://backup.corp.test';
  for (const scenario of ['company', 'personal', 'fallback', 'withdrawn']) {
    const f = pairedFixture();
    let permitted = scenario === 'withdrawn';
    if (scenario !== 'personal') f.regions.companyRelays = new kit.OwnRelayAccess(url => permitted || url === backup);
    const relays = scenario === 'fallback' ? [origin, backup] : [origin];
    const target = { ...computer.state.host, own: true, ownRelayOrigin: origin, relays,
      relayEndpoints: relays.map(url => ({ url, own: true })) };
    await f.store.pairWithComputer({ ...computer, state: { kind: 'connect', host: target } });
    const pairing = f.pairings[0];
    if (scenario === 'withdrawn') {
      await pairing.connect();
      permitted = false;
    }
    pairing.onStep({ kind: 'failed', failure: 'unreachable' });
    const expected = ['company', 'withdrawn'].includes(scenario) ? 'company_relay' : 'unreachable';
    assert.equal(f.store.pairing.failure, expected, scenario);
    const host = { ...desk, addresses: [], relay: { id: target.relayId, urls: relays, owns: relays.map(url => ({ url })) } };
    assert.equal(f.store.hostSummary(host, 'offline', 'unreachable').connectionReason,
      expected === 'company_relay' ? expected : undefined);
    assert.equal(f.store.hostSummary(host, 'offline', 'unreachable', 'removed').connectionReason, 'removed');
    assert.equal(f.store.hostSummary(host, 'connected', 'connected').connectionReason, undefined);
  }
});

test('withdrawing the pairing relay during a pending save keeps the review and leaves the sheet usable', async () => {
  const f = pairedFixture();
  const started = gate();
  const finish = gate();
  f.added = async () => { started.resolve(); await finish.promise; };
  let allowed = true;
  const origin = 'https://own.corp.test';
  f.regions.companyRelays = new kit.OwnRelayAccess(url => allowed && url === origin);
  const target = { ...computer.state.host, own: true, ownRelayOrigin: origin, relays: [origin],
    relayEndpoints: [{ url: origin, own: true }] };
  await f.store.pairWithComputer({ ...computer, state: { kind: 'connect', host: target } });
  const pairing = f.pairings[0];
  await pairing.connect();
  readyMember(pairing);
  await f.store.confirmPairing();
  const id = target.publicKey;
  pairing.onStep({ kind: 'added', host: { ...desk, id, hostKey: id } });
  await started.promise;
  allowed = false;
  finish.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.stored(id), '');
  assert.deepEqual(f.connected, []);
  assert.equal(f.store.pairingReviews.length, 1);
  assert.equal(f.store.pairing.failure, 'unconfirmed');
  allowed = true;
  await f.store.retryPairingMember(f.store.pairing.retryAttempt);
  assert.equal(f.store.pairing.step, 'connecting');
});

test('a stale pairing generation and a locked or changed account cannot publish a pending save', async () => {
  for (const change of ['close', 'lock', 'switch', 'session']) {
    const f = pairedFixture();
    const finish = gate();
    const started = gate();
    f.added = async () => { started.resolve(); await finish.promise; };
    f.store.refreshDevices = async () => {};
    await f.store.pairWithComputer(computer);
    const pairing = f.pairings[0];
    pairing.onStep({ kind: 'compare', code: '123456', matched: false });
    await f.store.confirmPairing();
    const id = computer.state.host.publicKey;
    pairing.onStep({ kind: 'added', host: { ...desk, id, hostKey: id } });
    await started.promise;
    if (change === 'close') f.store.closePairingSheet();
    if (change === 'lock') f.store.setDesktopLocked(true);
    if (change === 'switch') f.account.state.reading.account.id = 'changed';
    if (change === 'session') f.account.sessionGeneration++;
    finish.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(f.connected, [], change);
    assert.equal(f.stored(id), '', change);
    assert.equal(f.store.pairingReviews.length, 1, change);
  }
});

const pairingRows = ['c', 'a', 'b'].map((letter, i) => {
  const id = letter.repeat(26);
  return { id, name: letter, state: { kind: 'connect',
    host: { ...computer.state.host, relayId: id, name: letter, publicKey: hostKeyOf(40 + i) } } };
});

const readyMember = (member, transcript = true) => member.onStep({
  kind: 'compare', code: '123456', matched: false,
  transcript: transcript ? { hash: hostKeyOf(1), hostNonce: hostKeyOf(2), deviceNonce: member.target.publicKey } : undefined,
});

const addedMember = member => member.onStep({ kind: 'added', host: {
  ...desk, id: member.target.publicKey, hostKey: member.target.publicKey, account: 'account-one',
} });

async function groupFixture() {
  const f = storeFixture();
  f.connected = [];
  f.store.refreshDevices = async () => {};
  f.store.reconnect = async id => { f.connected.push(id); };
  f.store.scheduleNotificationSync = () => {};
  await f.store.pairWithComputers(pairingRows, 'account-one');
  assert.equal(f.pairings.length, 3);
  assert.deepEqual(f.pairings.map(m => m.target.name), ['a', 'b', 'c']);
  assert.deepEqual(f.pairings.map(m => m.group), Array(3).fill(f.pairings[0].group));
  return f;
}

test('selection excludes signed-out, self-hosted, already added, offline and duplicate targets', async () => {
  const f = storeFixture();
  const a = pairingRows[0];
  for (const rows of [[], [a, a], [a, { state: { kind: 'added' } }], [a, { state: { kind: 'offline' } }],
    [a, { state: { kind: 'connect', host: { ...pairingRows[1].state.host, own: true } } }]]) {
    await f.store.pairWithComputers(rows, 'account-one');
  }
  await f.store.pairWithComputers(pairingRows, 'old-account');
  f.store.savedHosts.set(a.state.host.publicKey, desk);
  await f.store.pairWithComputers(pairingRows, 'account-one');
  assert.equal(f.pairings.length, 0);
  await f.store.pairWithComputers([pairingRows[1]], 'account-one');
  assert.equal(f.pairings.length, 1);
  assert.equal(f.pairings[0].group, undefined);
});

test('only a complete current code can confirm all, and each outcome is independent', async () => {
  for (const failure of ['', 'rejected', 'confirmation_incomplete']) {
    const f = await groupFixture();
    const [a, b, c] = f.pairings;
    readyMember(c);
    readyMember(a);
    await f.store.confirmPairing('123456');
    assert.equal(f.store.pairing.verificationCode, '');
    const ready = Promise.withResolvers();
    const publish = f.store.publishAccountRound.bind(f.store);
    f.store.publishAccountRound = round => { publish(round); if (round.code) ready.resolve(); };
    readyMember(b);
    await ready.promise;
    const code = f.store.pairing.verificationCode;
    assert.match(code, /^\d{6}$/);
    await f.store.confirmPairing('different');
    assert.deepEqual(f.pairings.map(m => m.matches), [0, 0, 0]);
    await f.store.confirmPairing(code);
    await f.store.confirmPairing(code);
    assert.deepEqual(f.pairings.map(m => m.matches), [1, 1, 1]);
    assert.equal(f.saved.length, 0);
    addedMember(c);
    if (failure) b.onStep({ kind: 'failed', failure });
    else addedMember(b);
    addedMember(a);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(f.store.pairing.members.map(m => m.phase), ['added', failure ? 'failed' : 'added', 'added']);
    assert.equal(f.store.pairingReviews.length, failure === 'confirmation_incomplete' ? 1 : 0);
    assert.deepEqual(f.saved.map(h => h.id).sort(), (failure ? [a, c] : [a, b, c]).map(m => m.target.publicKey).sort());
    if (!failure) continue;
    const old = f.store.pairing.members[1].attempt;
    await f.store.retryPairingMember(old);
    const retry = f.pairings[3];
    assert.equal(retry.group, undefined);
    readyMember(retry);
    await f.store.confirmPairing(code);
    await f.store.confirmPairingMember(old);
    assert.equal(retry.matches, 0);
    await f.store.confirmPairingMember(f.store.pairing.members[1].attempt);
    addedMember(retry);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(retry.matches, 1);
    assert.equal(f.saved.length, 3);
    assert.equal(new Set(f.connected).size, 3);
  }
});

test('legacy member codes require separate taps and late successes are ignored', async () => {
  const f = await groupFixture();
  const [a, b, c] = f.pairings;
  readyMember(a, false);
  readyMember(c);
  readyMember(b);
  await f.store.confirmPairing('');
  await f.store.confirmPairingMember(f.store.pairing.members[0].attempt);
  assert.deepEqual(f.pairings.map(m => m.matches), [1, 0, 0]);
  addedMember(b);
  assert.deepEqual(f.saved, []);
  f.store.closePairingSheet();
  addedMember(a);
  addedMember(c);
  assert.equal(f.pairings.every(m => m.cancelled), true);
  assert.deepEqual(f.saved, []);
  assert.deepEqual(f.connected, []);
  assert.equal(f.store.pairingReviews.length, 1);
});

test('only an online connection publishes joined events, keeps unseen notices until dwelled, and never sends remove', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 5000 });
  const f = sessionFixture();
  const event = { type: 'event', event: { type: 'remote.deviceJoined', via: 'account',
    device: { id: 'c'.repeat(32), name: 'Phone' } } };
  f.send(event);
  assert.deepEqual(f.store.deviceJoins.map(j => [j.name, j.hosts, j.receivedAt]), [['Phone', ['Desk'], 5000]]);
  f.store.setDesktopLocked(true);
  assert.deepEqual(f.store.deviceJoins, []);
  f.store.setDesktopLocked(false);
  // Leaving the Computers page closed keeps the notice alive past 30 seconds.
  t.mock.timers.tick(30001);
  assert.equal(f.store.deviceJoins.length, 1);
  // A brief view shorter than the dwell threshold or while backgrounded does not start expiry.
  f.store.setDeviceJoinsViewing(true);
  t.mock.timers.tick(1000);
  f.store.setDeviceJoinsViewing(false);
  t.mock.timers.tick(40000);
  assert.equal(f.store.deviceJoins.length, 1);
  f.store.setDeviceJoinsViewing(true);
  f.store.setForeground(false);
  t.mock.timers.tick(40000);
  assert.equal(f.store.deviceJoins.length, 1);
  // Returning to foreground on the Computers page dwells, then expires 30s after dwell completes.
  f.store.setForeground(true);
  t.mock.timers.tick(2000);
  assert.equal(f.store.deviceJoins.length, 1);
  t.mock.timers.tick(29999);
  assert.equal(f.store.deviceJoins.length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(f.store.deviceJoins, []);
  f.store.setDeviceJoinsViewing(false);
  f.store.connections.delete(f.host.id);
  f.send(event);
  assert.deepEqual(f.store.deviceJoins, []);
  assert.equal(f.requests('remote.removeDevice').length, 0);
});

test('an unreadable previous credential cannot be overwritten by a new pairing', async () => {
  const f = pairedFixture(desk);
  const review = await f.LiveHost.beginPairingReview();
  f.locked = true;
  await assert.rejects(f.LiveHost.savePairedHost({ ...desk, name: 'changed' }, new Uint8Array(32),
    { review, current: () => true }), /conflict/);
  assert.equal(f.stored(desk.id), JSON.stringify(desk));
  assert.equal(f.secret(desk.id)[0], 9);
});

test('closing before review persistence or switching accounts cannot confirm a member', async () => {
  for (const change of ['close', 'switch', 'lock']) {
    const f = await groupFixture();
    const held = gate();
    f.LiveHost.beginPairingReview = () => held.promise;
    readyMember(f.pairings[0]);
    const confirming = f.store.confirmPairingMember(f.store.pairing.members[0].attempt);
    if (change === 'switch') f.account.state.reading.account.id = 'another';
    if (change === 'lock') f.store.setDesktopLocked(true);
    if (change === 'close') f.store.closePairingSheet();
    held.resolve('never-sent');
    await confirming;
    assert.deepEqual(f.cleared, ['never-sent']);
    assert.equal(f.pairings[0].matches, 0);
    assert.deepEqual(f.store.pairingReviews, []);
  }
});

test('a welcome must name the selected computer and account', async () => {
  for (const change of ['computer', 'account', 'relay']) {
    const f = await groupFixture();
    const a = f.pairings[0];
    readyMember(a);
    await f.store.confirmPairingMember(f.store.pairing.members[0].attempt);
    const key = change === 'computer' ? desk.id : a.target.publicKey;
    a.onStep({ kind: 'added', host: { ...desk, id: key, hostKey: key,
      account: change === 'account' ? 'another' : 'account-one',
      relay: { id: change === 'relay' ? f.pairings[1].target.relayId : a.target.relayId } } });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(f.saved, []);
    assert.equal(f.store.pairingReviews.length, 1);
  }
});

test('an old connection cannot update metadata while a replacement key is being stored', async () => {
  const f = pairedFixture(desk);
  const review = await f.LiveHost.beginPairingReview();
  const saving = gate();
  const written = gate();
  f.added = async () => { saving.resolve(); await written.promise; };
  const fresh = f.LiveHost.savePairedHost({ ...desk, name: 'new' }, new Uint8Array(32).fill(2),
    { review, current: () => true });
  await saving.promise;
  const old = f.LiveHost.updatePairedHost({ ...desk, name: 'old' });
  written.resolve();
  await Promise.all([fresh, old]);
  assert.equal(JSON.parse(f.stored(desk.id)).name, 'new');
  assert.equal(f.secret(desk.id)[0], 2);
});
test('retry shares a new device key read after a temporary storage failure', async () => {
  const f = storeFixture();
  const key = f.key;
  let reads = 0;
  f.key = async () => {
    if (++reads === 1) throw new Error('locked');
    return key();
  };
  await f.store.pairWithComputers(pairingRows, 'account-one');
  assert.deepEqual(f.store.pairing.members.map(m => m.phase), ['failed', 'failed', 'failed']);
  assert.equal(reads, 1);
  const attempts = f.store.pairing.members.map(m => m.attempt);
  await Promise.all(attempts.slice(0, 2).map(a => f.store.retryPairingMember(a)));
  assert.equal(reads, 2);
  assert.equal(f.pairings.length, 2);
  assert.ok(f.pairings.every(m => !m.group && !m.matches));
  assert.equal(f.store.pairing.members[2].phase, 'failed');
});

test('leaving the app stops pending comparisons and approvals but keeps the scanner input', async () => {
  const f = await groupFixture();
  const [a, b, c] = f.pairings;
  readyMember(a);
  readyMember(b);
  await f.store.confirmPairingMember(f.store.pairing.members[0].attempt);
  f.store.setForeground(false);
  assert.equal(f.store.pairing.active, false);
  assert.ok(f.pairings.every(member => member.cancelled));
  addedMember(a);
  addedMember(b);
  readyMember(c);
  assert.deepEqual(f.saved, []);
  assert.deepEqual(f.connected, []);
  assert.equal(f.store.pairingReviews.length, 1);
  f.store.openPairingSheet();
  f.store.setForeground(false);
  assert.equal(f.store.pairing.active, true);
  assert.equal(f.store.pairing.step, 'input');
});

test('only a possibly accepted comparison offers review before pairing again', async () => {
  const f = await groupFixture();
  const [lost, rejected, unsent] = f.pairings;
  for (const member of f.pairings) readyMember(member);
  await f.store.confirmPairingMember(f.store.pairing.members[0].attempt);
  await f.store.confirmPairingMember(f.store.pairing.members[1].attempt);
  lost.onStep({ kind: 'failed', failure: 'confirmation_incomplete' });
  rejected.onStep({ kind: 'failed', failure: 'rejected' });
  unsent.onStep({ kind: 'failed', failure: 'confirmation_incomplete' });
  assert.deepEqual(f.store.pairing.members.map(m => m.failure), ['unconfirmed', 'rejected', 'confirmation_incomplete']);
  assert.deepEqual(f.store.pairingReviews, ['fixture-1']);
  const attempt = f.store.pairing.members[0].attempt;
  await f.store.retryPairingMember(attempt);
  assert.equal(f.store.pairing.members[0].failure, '');
  assert.equal(f.pairings[3].matches, 0);
  assert.deepEqual(f.store.pairingReviews, ['fixture-1']);
});

test('a missing rollback receipt flags only the failed scan that needs review', async () => {
  for (const unknown of [true, false]) {
    const f = daemonFixture();
    f.link.pair = async (_link, _previous, _current, warn) => {
      if (unknown) warn('uncertain-scan', true);
      throw new Error('disconnected');
    };
    await f.start();
    assert.equal(await f.done, false);
    assert.equal(f.store.pairing.step, 'error');
    assert.equal(f.store.pairing.failure, unknown ? 'unconfirmed' : '');
    assert.deepEqual(f.store.pairingReviews, unknown ? ['uncertain-scan'] : []);
    assert.deepEqual(f.events(), []);
  }
});

test('a single computer warns before pairing again after a lost welcome', async () => {
  const f = storeFixture();
  await f.store.pairWithComputer(computer);
  readyMember(f.pairings[0]);
  await f.store.confirmPairing();
  f.pairings[0].onStep({ kind: 'failed', failure: 'confirmation_incomplete' });
  assert.equal(f.store.pairing.failure, 'unconfirmed');
  await f.store.retryPairingMember(f.store.pairing.retryAttempt);
  assert.equal(f.pairings[1].matches, 0);
  assert.equal(f.store.pairing.step, 'connecting');
});

test('the same group code covers the remaining members after an individual match', async () => {
  for (const when of ['before', 'after']) {
    const f = await groupFixture();
    const [a, b, c] = f.pairings;
    const ready = gate();
    const publish = f.store.publishAccountRound.bind(f.store);
    f.store.publishAccountRound = round => { publish(round); if (round.code) ready.resolve(round.code); };
    readyMember(a);
    if (when === 'before') await f.store.confirmPairingMember(f.store.pairing.members[0].attempt);
    readyMember(c);
    readyMember(b);
    assert.ok(f.store.accountRound.group, when);
    const code = await ready.promise;
    if (when === 'after') {
      await f.store.confirmPairingMember(f.store.pairing.members[0].attempt);
      addedMember(a);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(f.store.pairing.members[0].phase, 'added');
    }
    assert.match(code, /^\d{6}$/);
    assert.equal(f.store.pairing.verificationCode, code);
    assert.deepEqual(f.pairings.map(m => m.matches), [1, 0, 0]);
    await f.store.confirmPairing(code);
    await f.store.confirmPairing(code);
    assert.deepEqual(f.pairings.map(m => m.matches), [1, 1, 1]);
    assert.equal(f.store.pairing.verificationCode, code);
    b.onStep({ kind: 'failed', failure: 'rejected' });
    assert.equal(f.store.pairing.verificationCode, code);
    await f.store.retryPairingMember(f.store.pairing.members[1].attempt);
    assert.equal(f.store.pairing.verificationCode, '');
    readyMember(f.pairings[3]);
    await f.store.confirmPairing(code);
    assert.equal(f.pairings[3].matches, 0);
    f.store.closePairingSheet();
  }
});

test('an older pending record stays inactive after review and a second restart', async () => {
  const f = pairedFixture();
  const unfinished = await f.LiveHost.beginPairingReview();
  const completed = await f.LiveHost.beginPairingReview();
  f.put(travel.id, JSON.stringify({ ...travel, review: unfinished }));
  f.put(desk.id, JSON.stringify({ ...desk, review: completed }));
  await f.LiveHost.clearPairingReview(completed);
  const restart = f.restart();
  await restart.store.restoreHosts();
  assert.deepEqual(restart.connected, [desk.name]);
  assert.deepEqual(restart.store.pairingReviews, [unfinished]);
  await restart.store.reviewedPairings();
  const second = restart.restart();
  await second.store.restoreHosts();
  assert.deepEqual(second.store.pairingReviews, []);
  assert.deepEqual(second.connected, [desk.name]);
  assert.equal(second.secret(desk.id)[0], 9);
  assert.equal(second.secret(travel.id)[0], 9);
  await second.repair(travel);
  assert.deepEqual((await second.LiveHost.loadPairedHosts()).hosts.map(h => h.id).sort(), [desk.id, travel.id].sort());
});

test('relay rest preserves the failure reason and the live session start across the store boundary', () => {
  const f = storeFixture();
  const events = [];
  f.regions.failed = (origin, unexpected) => events.push([origin, unexpected]);
  f.regions.stable = (origin, since) => events.push([origin, since]);
  const link = f.store.newLink('host');
  link.options.onRelayFailed(kit.RELAY_URL, false);
  link.options.onRelayFailed(kit.RELAY_URL, true);
  link.options.onRelayStable(kit.RELAY_URL, 1234);
  assert.deepEqual(events, [[kit.RELAY_URL, false], [kit.RELAY_URL, true], [kit.RELAY_URL, 1234]]);
});

test('rest retry skips the initial bearer sync when the app starts', () => {
  const f = storeFixture();
  const changes = [];
  f.regions.networkChanged = (cellularOnly, changed) => changes.push([cellularOnly, changed]);
  f.store.networkChanged(null);
  f.store.networkChanged(false);
  f.store.networkChanged(false);
  assert.deepEqual(changes, [[null, false], [false, false], [false, true]]);
});

test('the name of a relay gives way to the badge beside it, which stays inside the card', () => {
  const page = readFileSync(new URL('../main/ets/pages/RemoteAccessPage.ets', import.meta.url), 'utf8');
  const row = page.slice(page.indexOf('Text(this.entryDisplayTitle(entry))'), page.indexOf('Text(this.entrySubtitle(entry))'));
  assert.match(row, /\.flexShrink\(1\)/);
  assert.match(row, /\}\s*\.width\('100%'\)\s*\.alignItems\(VerticalAlign\.Center\);\s*$/);
});

for (const enabled of [false, true]) {
  for (const reader of [false, true]) {
    test(`usage between two patches preserves the frame (parity ${enabled}, reader ${reader})`, t => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const { store, client, send } = sessionFixture(enabled);
      t.after(() => client.close());
      const request = client.wire.snapshotSession('s1');
      client.wire.receive({ type: 'response', id: request.id, result: {
        session: { id: 's1', agentId: 'codex', status: 'ready', projectPath: '/repo' }, entries: [], seq: 1,
      } });
      const published = [], heard = [], reads = [], forwarded = [];
      const receive = client.receive.bind(client);
      client.receive = (message, ...rest) => {
        forwarded.push((message.event ?? message).type);
        receive(message, ...rest);
      };
      const update = store.receiveUpdate.bind(store);
      store.receiveUpdate = (id, change) => {
        published.push(change.thread?.title ?? change.agentChanged?.id ?? change.hostEvent?.type);
        if (!change.thread) update(id, change);
      };
      store.onHostEvent((_id, event) => heard.push(event.type));
      if (reader) store.usageFeed = { receive(_id, message) {
        const type = (message.event ?? message).type;
        if (!type.startsWith('usage.')) return false;
        reads.push(type);
        return true;
      } };
      const patch = seq => send({ type: 'event', event: { type: 'session.patches', batch: {
        sessionId: 's1', seq, patches: [{ op: 'session.update', changes: { title: 'title ' + seq } }],
      } } });
      patch(2);
      send({ type: 'event', event: { type: 'usage.changed' } });
      patch(3);
      send({ type: 'usage.status', status: { logs: [], scanning: null } });
      assert.deepEqual(published, []);
      t.mock.timers.tick(16);
      assert.deepEqual(published, ['title 3']);
      const types = ['usage.changed', 'usage.status'];
      assert.deepEqual(reads, reader ? types : []);
      assert.deepEqual(forwarded.filter(type => type.startsWith('usage.')), reader || enabled ? [] : types);
      send({ type: 'agent.status', status: { id: 'codex', name: 'Codex', state: 'ready' } });
      assert.deepEqual(published, ['title 3', 'codex']);
      assert.deepEqual(heard, enabled ? [...types, 'agent.status'] : []);
    });
  }
}

for (const connection of ['direct', 'relay']) {
  test(connection + ' usage events reach both the existing reader and the page listener exactly once', t => {
    const { store, host, client, send } = sessionFixture(true);
    t.after(() => client.close());
    host.connection = connection;
    const events = [
      { type: 'usage.changed' },
      { type: 'usage.status', status: { fromComputer: true, logs: [], scanning: null } },
      { type: 'agent.status', status: { id: 'codex', name: 'Codex', state: 'ready' } },
    ];
    const read = [], limits = [], received = [];
    store.usageFeed = { receive(id, message) {
      const event = message.event ?? message;
      if (!event.type.startsWith('usage.')) return false;
      read.push([id, event]);
      return true;
    } };
    store.usageLimitsFeed = { receive(id, message) { limits.push([id, message.event ?? message]); } };
    const stop = store.onHostEvent((id, event) => received.push([id, event.type, event.raw]));
    for (const event of events) send({ type: 'event', event });
    assert.deepEqual(read, events.slice(0, 2).map(event => [host.id, event]));
    assert.deepEqual(limits, [[host.id, events[2]]]);
    assert.deepEqual(received, events.map(event => [host.id, event.type, event]));
    stop();
    send(events[0]);
    assert.equal(received.length, 3);
    assert.equal(read.length, 3);
    store.usageFeed = undefined;
    store.usageLimitsFeed = undefined;
    const alone = store.onHostEvent((id, event) => received.push([id, event.type, event.raw]));
    for (const event of events) send(event);
    assert.deepEqual(received.slice(3), events.map(event => [host.id, event.type, event]));
    store.connections.delete(host.id);
    send(events[0]);
    assert.equal(received.length, 6);
    alone();
  });
}

test('a removal queued behind a replacement leaves the new record and local data intact', async () => {
  const f = pairedFixture(desk);
  await f.store.restoreHosts();
  const started = gate(), resume = gate();
  const review = await f.LiveHost.beginPairingReview();
  f.added = async () => { started.resolve(); await resume.promise; };
  const saved = f.LiveHost.savePairedHost({ ...desk, name: 'replacement' }, new Uint8Array(32).fill(4),
    { review, current: () => true });
  await started.promise;
  const removal = f.store.removeHost(desk.id, () => true);
  resume.resolve();
  await Promise.all([saved, removal]);
  assert.equal(f.stored(desk.id), JSON.stringify({ ...desk, name: 'replacement' }));
  assert.deepEqual(f.deletedPrefs ?? [], []);
  assert.deepEqual(f.names(), [desk.name]);
});

for (const change of ['server switch', 'replacement', 'removal']) {
  test('an offline rename stays with its original computer after a ' + change, async () => {
    const f = pairedFixture(desk);
    await f.store.restoreHosts();
    const saved = gate(), reply = gate();
    const update = f.LiveHost.updatePairedHost;
    f.LiveHost.updatePairedHost = async host => {
      await update(host);
      saved.resolve();
      await reply.promise;
    };
    const pending = f.store.renameHost(desk.id, 'Local name');
    const next = { ...desk, name: 'Other computer' };
    if (change === 'server switch') f.setHostStorageScope('other');
    await saved.promise;
    assert.equal(JSON.parse(f.stored(desk.id)).localName, 'Local name');
    if (change === 'replacement') {
      const review = await f.LiveHost.beginPairingReview();
      await f.LiveHost.savePairedHost(next, new Uint8Array(32).fill(4), { review, current: () => true });
    }
    if (change === 'removal') {
      await f.store.removeHost(desk.id);
    } else {
      f.store.savedHosts.set(desk.id, next);
      f.store.showHost(next, 'offline');
    }
    reply.resolve();
    await pending;
    assert.equal(f.store.savedHosts.get(desk.id), change === 'removal' ? undefined : next);
    assert.deepEqual(f.names(), change === 'removal' ? [] : [next.name]);
  });
}

test('pending approvals clear with their owner and keep other pairings on the same server', async () => {
  for (const change of ['account', 'server', 'pairing']) {
    const f = await handledRequests(desk, travel);
    const { store } = f;
    for (const host of [desk, travel]) {
      const sid = host.id + '/s';
      store.pendingAsksBySession[sid] = { requests: [], answeredHere: true, answeredRequestIds: ['done'],
        resolutionScope: store.overviewResolutionScope(host.id), readKey: 'unchanged' };
      store.pendingAskInFlight.set(sid, 1);
    }
    store.showHost(desk, 'reconnecting');
    store.showHost(desk, 'connected');
    store.accountChanged();
    assert.equal(store.pendingAsksBySession[desk.id + '/s'].answeredHere, true);
    if (change === 'account') {
      f.account.state.reading.account.id = 'second';
      store.accountChanged();
    } else if (change === 'server') {
      f.setHostStorageScope('another');
      await store.handleInstanceSwitched(null);
    } else {
      store.pairedAgainOrRemoved(desk.id);
    }
    const kept = change === 'pairing' ? [travel.id + '/s'] : [];
    assert.deepEqual(Object.keys(store.pendingAsksBySession), kept, change);
    assert.deepEqual([...store.pendingAskInFlight.keys()], kept, change);
  }
});

test('a host list read across removal restores only the remaining pairings', async () => {
  const f = pairedFixture(desk, travel);
  await f.store.restoreHosts();
  const original = f.LiveHost.loadPairedHosts;
  const started = gate();
  const finish = gate();
  f.LiveHost.loadPairedHosts = async () => {
    const snapshot = await original();
    started.resolve();
    await finish.promise;
    return snapshot;
  };
  const loading = f.store.restoreHosts();
  await started.promise;
  await f.store.removeHost(desk.id);
  finish.resolve();
  await loading;
  assert.deepEqual(f.names(), [travel.name]);
  assert.equal(f.store.savedHosts.has(desk.id), false);
  assert.deepEqual(f.store.personalHosts.map(h => h.id), [travel.id]);
});

test('forgetting a computer drops its open Git panel subscriptions only', async () => {
  const f = pairedFixture(desk, travel);
  await f.store.restoreHosts();
  for (const id of [desk.id, travel.id]) await f.store.watchPanelGit(id, '/project');
  await f.store.removeHost(desk.id);
  assert.deepEqual([...f.store.gitPanelWatches.keys()], [travel.id + '\n/project']);
  await f.store.watchPanelGit(desk.id, '/late');
  assert.deepEqual([...f.store.gitPanelWatches.keys()], [travel.id + '\n/project']);
});

test('a late GitHub reference cannot restore a removed pairing subscription', async () => {
  const f = pairedFixture(desk, travel);
  await f.store.restoreHosts();
  const watch = f.store.gitHubReferenceWatch(desk.id);
  f.store.gitHubReferenceWatch(travel.id);
  await f.store.removeHost(desk.id);
  const late = f.store.gitHubReferenceWatch(desk.id);
  assert.notEqual(late, watch);
  assert.deepEqual([...f.store.gitHubWatches.keys()], [travel.id]);
});

test('account pairing applies the current official relay choice before confirmation', async () => {
  const f = storeFixture();
  await f.store.pairWithComputer(computer);
  const pairing = f.pairings[0];
  pairing.onStep({ kind: 'compare', code: '123456', matched: false });
  f.regions.relayOn = false;
  await f.store.confirmPairing();
  assert.equal(pairing.matches, 0);
  assert.equal(f.saved.length, 0);
});
