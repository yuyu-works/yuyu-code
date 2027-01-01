import { SessionSendCoordinator } from '../main/ets/state/SessionSendCoordinator.ts';
import { normalizeLoadedDraft } from '../main/ets/state/DraftTypes.ts';
import * as sends from '../main/ets/state/PendingSend.ts';
// A running time counts by the computer's clock (#296), and a plan left over from an earlier turn is
// not the progress of the one that runs (#297).
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as drafts from '../main/ets/state/ComposerDrafts.ts';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import { AttachmentDraft, restoredTile } from '../main/ets/state/AttachmentDraft.ts';
import * as swarm from '../main/ets/state/SwarmProtocol.ts';
import { withSessionChanges, withThread } from '../main/ets/state/SessionUpdates.ts';
import { listAllAgentProviders, listModelProviders } from '../main/ets/state/ProvidersProtocol.ts';
import { parseDiscoveryRequestEvent } from '../main/ets/state/DiscoveryProtocol.ts';
import { cachePhase, cacheRemainingMs, resolvePromptCacheSnapshot } from '../main/ets/state/PromptCacheModel.ts';
import { buildGlobalNeedItems, isSessionPending, pendingAskReadKey } from '../main/ets/state/RequestStore.ts';

const AT = 1_798_000_000_000;
const HOUR = 3_600_000;

const source = stripTypeScriptTypes(readFileSync(new URL('../main/ets/state/AppStore.ets', import.meta.url), 'utf8')
  .replace(/^@Observed\r?\n/gm, '')).replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
const deps = {
  systemDateTime: { getUptime: () => Date.now(), TimeType: { STARTUP: 0 } },
  ...kit, ...sends, normalizeLoadedDraft, SessionSendCoordinator, currentHostStorageScope: () => 'official', ...swarm, HostCallError, HostSessions, AttachmentDraft, restoredTile, withSessionChanges, withThread,
  buildGlobalNeedItems, isSessionPending, pendingAskReadKey, listAllAgentProviders, listModelProviders,
  writeAppearancePref: () => {}, APPEARANCE_KEY_STAR_RECORD: 'star', util: { generateRandomUUID: randomUUID },
  ...drafts, PreferencesDraftStorage: class { read() { return ''; } async write() {} },
};
const Store = new Function(...Object.keys(deps), source + '\nreturn AppStore;')(...Object.values(deps));

/** What a connection reads besides, which these tests do without. */
const BESIDES = ['refreshHostAgents', 'syncRelayPrefer', 'loadHostList', 'readChangingLists', 'refreshBots', 'refreshSshServers',
  'refreshAgentInbox', 'refreshPendingDiscovery', 'refreshHostSettings', 'refreshStarState', 'attachDaemonAccountIfNeeded',
  'reconcileHostUpdateOnConnect'];
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 1000, `${what}: ${actual} is not ${expected}`);
const session = (id, status = 'running') => ({
  id, agentId: 'claude-code', projectPath: '/demo', status, title: id, createdAt: AT, updatedAt: AT, origin: 'user', turnStartedAt: AT,
});

/** Computers whose clocks are `ahead` of the phone's; null for one that does not tell its clock. */
function phone(ahead) {
  const store = new Store();
  store.languagePreference = 'en';
  store.refreshDevices = async () => {};
  for (const name of BESIDES) store[name] = async () => {};
  store.pruneExpiredPairingRequests = () => {};
  store.hosts = Object.keys(ahead).map((id) => ({ id, name: id, connection: 'direct', signal: 'connected' }));
  const hosts = {};
  for (const id of Object.keys(ahead)) {
    const host = { ahead: ahead[id], asked: [] };
    const client = new HostSessions(id, id, async (raw) => {
      const { id: requestId, method, params } = JSON.parse(raw);
      const known = method === 'sessions.snapshot';
      if (known) host.asked.push(params);
      queueMicrotask(() => client.receive(known
        ? { type: 'response', id: requestId, result: {
          session: session(params.sessionId), entries: [], seq: 1, older: null, plan: null,
          ...(host.ahead === null ? {} : { hostNow: Date.now() + host.ahead }),
        } }
        : { type: 'error', id: requestId, error: { code: 'unknown_method', message: method } }));
    }, (update) => store.receiveUpdate(id, update));
    host.client = client;
    host.runs = (status = 'running') => client.receive({ type: 'event', event: { type: 'session.summary', summary: session('s1', status) } });
    store.clients.set(id, client);
    hosts[id] = host;
  }
  return { store, hosts };
}

test('the gap between two clocks is corrected from two seconds on', () => {
  assert.equal(kit.clockOffsetOf(AT, AT + 1999), 0);
  assert.equal(kit.clockOffsetOf(AT + 1999, AT), 0);
  assert.equal(kit.clockOffsetOf(AT, AT + 2000), 2000);
  assert.equal(kit.clockOffsetOf(AT + HOUR, AT), -HOUR);
});

test('a list corrects each computer by its own clock before any session was opened', async () => {
  const { store, hosts } = phone({ fast: HOUR, slow: -HOUR, close: 500, old: null });
  for (const host of Object.values(hosts)) host.runs();
  await settle();
  near(store.onPhoneClock('fast', AT), AT - HOUR, 'fast');
  near(store.onPhoneClock('slow', AT), AT + HOUR, 'slow');
  assert.equal(store.onPhoneClock('close', AT), AT);
  assert.equal(store.onPhoneClock('old', AT), AT);
  near(store.hostClockNow('fast'), Date.now() + HOUR, 'the clock of the computer');
  assert.equal(store.sessions.every((s) => s.startedAt === AT), true);

  for (const host of Object.values(hosts)) {
    host.runs();
    assert.equal(host.asked.length, 1);
    assert.ok(host.asked[0].from > 0);
  }
  await settle();
  assert.deepEqual(Object.keys(store.threads), [], 'asking for the clock opened a session');
});

test('idle computers give clock samples on first list, reconnect and foreground', async () => {
  const { store, hosts } = phone({ h1: HOUR });
  const link = { connectionGeneration: 1, welcomeGeneration: 1, setForeground() {} };
  store.connections.set('h1', link);
  hosts.h1.runs('ready');
  await settle();
  assert.equal(hosts.h1.asked.length, 1);
  link.connectionGeneration++;
  store.connected({ id: 'h1', name: 'h1', addresses: [] }, true, '');
  await settle();
  assert.equal(hosts.h1.asked.length, 1, 'metadata on a probed connection is not another welcome');
  link.welcomeGeneration++;
  hosts.h1.ahead = -HOUR;
  store.connected({ id: 'h1', name: 'h1', addresses: [] }, true, '');
  await settle();
  assert.equal(hosts.h1.asked.length, 2);
  near(store.hostClockNow('h1'), Date.now() - HOUR, 'reconnected');
  store.connectDeferredPairs = () => {};
  store.foreground = false;
  hosts.h1.ahead = 0;
  store.setForeground(true);
  await settle();
  assert.equal(hosts.h1.asked.length, 3);
  near(store.hostClockNow('h1'), Date.now(), 'foreground');
  assert.deepEqual(Object.keys(store.threads), []);
});

test('the clock is measured again on the next connection, also when that one resumes', async () => {
  const { store, hosts } = phone({ h1: HOUR });
  hosts.h1.runs();
  await settle();
  hosts.h1.ahead = 0;
  store.connections.set('h1', { connectionGeneration: 1, welcomeGeneration: 1 });
  store.connected({ id: 'h1', name: 'h1', addresses: [] }, true, '');
  await settle();
  assert.equal(store.onPhoneClock('h1', AT), AT);
});

test('a session that is read tells the clock too', async () => {
  const { store, hosts } = phone({ h1: HOUR });
  await hosts.h1.client.call(hosts.h1.client.wire.snapshotSession('s1'));
  near(store.onPhoneClock('h1', AT), AT - HOUR, 'h1');
});

// What counts down to a time the computer set (#309), with this phone five minutes ahead of the
// computer, five behind, and right.
const DIFFERENCES = [300_000, -300_000, 0];

test('a request in a session has the time the computer gave it', async t => {
  // Both clock samples must describe the same instant at the exact second boundary.
  t.mock.timers.enable({ apis: ['Date'], now: AT });
  for (const ahead of DIFFERENCES) {
    const { store, hosts } = phone({ h1: -ahead });
    await hosts.h1.client.call(hosts.h1.client.wire.snapshotSession('s1'));
    const offset = store.onPhoneClock('h1', 0);
    near(offset, ahead, 'the difference');
    const expiresAt = AT - offset + 120_000;
    assert.equal(kit.formatCountdown(store.onPhoneClock('h1', expiresAt), AT), '2:00');
    assert.equal(kit.formatCountdown(expiresAt + offset, AT + 119_000), '0:01');
    assert.equal(kit.formatCountdown(expiresAt + offset, AT + 121_000), '0:00');
  }
});

test('the prompt cache ends when the computer says', () => {
  for (const ahead of DIFFERENCES) {
    const summary = { ...session('s1'), cache: { lastRequestAt: AT - ahead - 180_000, ttl: 300_000 } };
    const { expiry } = resolvePromptCacheSnapshot(undefined, summary, null, ahead);
    assert.equal(cacheRemainingMs(expiry, AT), 120_000);
    assert.equal(cachePhase(expiry, AT), 'warm');
    assert.equal(cachePhase(expiry, AT + 120_000), 'expired');
  }
});

test('the time left of a device to confirm is read from the computer', () => {
  const read = (remainingMs) => parseDiscoveryRequestEvent({ requestId: 1, request: {
    state: 'confirm', device: { name: "Sam's iPad" }, code: '482915', startedAt: AT, expiresAt: AT + 300_000,
    deviceConfirmed: false, remainingMs,
  } }).request.remainingMs;
  assert.equal(read(60_000), 60_000);
  for (const unsaid of [undefined, null, '300000', -1]) assert.equal(read(unsaid), undefined);
});

const user = (id, over = {}) => ({ id, kind: 'user', content: [{ type: 'text', text: id }], createdAt: AT, ...over });
const plan = (id) => ({ id, kind: 'plan', items: [{ content: 'Step', status: 'in_progress', priority: 'medium' }], createdAt: AT });

test('only a plan made in the latest turn is its progress', async () => {
  const cases = [
    ['made in this turn', [user('u1'), plan('p1')], null, true],
    ['left over from the turn before', [user('u1'), plan('p1'), user('u2')], null, false],
    ['a steered message joins the turn', [user('u1'), plan('p1'), user('u2', { steered: true })], null, true],
    ['made again in this turn', [user('u1'), plan('p1'), user('u2'), plan('p2')], null, true],
    ['from before the page', [user('u2')], plan('p1'), false],
  ];
  for (const [name, entries, before, own] of cases) {
    const updates = [];
    const client = new HostSessions('h1', 'h1', async (raw) => {
      const { id } = JSON.parse(raw);
      queueMicrotask(() => client.receive({ type: 'response', id, result: { session: session('s1'), entries, seq: 1, older: null, plan: before } }));
    }, (update) => updates.push(update));
    const { thread } = await client.call(client.wire.snapshotSession('s1'));
    assert.equal(thread.plan.length, 1, name);
    assert.equal(thread.planOwnTurn, own, name);
    if (own) {
      client.receive({ type: 'event', event: { type: 'session.patches', batch: { sessionId: 's1', seq: 2, patches: [{ op: 'entry.add', entry: user('u9') }] } } });
      assert.equal(client.wire.thread('s1').planOwnTurn, false, `${name}, then the next prompt`);
    }
    client.close();
  }
});

test('a computer with only an inbox sender can give a sample before its session list', async () => {
  const { store, hosts } = phone({ h1: HOUR });
  store.agentInboxState = kit.applyAgentInboxList(store.agentInboxState, 'h1', [
    { id: 'm1', sessionId: 'inbox-session', kind: 'hand_off', status: 'open', createdAt: AT, updatedAt: AT },
  ], []);
  store.connected({ id: 'h1', name: 'h1', addresses: [] }, true, '');
  await settle();
  assert.deepEqual(hosts.h1.asked.map(r => r.sessionId), ['inbox-session']);
  near(store.hostClockNow('h1'), Date.now() + HOUR, 'sender');
});
