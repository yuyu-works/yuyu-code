import { yuyuSecurityText } from '../main/ets/yuyu/YuyuSecurityText.ts';
import { SessionSendCoordinator } from '../main/ets/state/SessionSendCoordinator.ts';
import { normalizeLoadedDraft } from '../main/ets/state/DraftTypes.ts';
import * as sends from '../main/ets/state/PendingSend.ts';
import { effectiveAppLanguageTag } from '../main/ets/state/LanguagePreferenceSync.ts';
import { evaluateAnswerOutcome, formatRequestAnswerError } from '../main/ets/state/RequestAnswerFeedback.ts';
// The requests a session waits with are read again when they may be others, though the session's
// `updatedAt` and count look the same (#294).
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as drafts from '../main/ets/state/ComposerDrafts.ts';
import { HostCallError, HostRequestNotStarted, HostSessions, isUnsentHostRequest } from '../main/ets/state/HostSessions.ts';
import { AttachmentDraft, restoredTile } from '../main/ets/state/AttachmentDraft.ts';
import * as swarm from '../main/ets/state/SwarmProtocol.ts';
import { withSessionChanges, withThread } from '../main/ets/state/SessionUpdates.ts';
import { listAllAgentProviders, listModelProviders } from '../main/ets/state/ProvidersProtocol.ts';
import { buildGlobalNeedItems, isSessionPending, pendingAskReadKey } from '../main/ets/state/RequestStore.ts';

const AT = 1_798_000_000_000;
const GONE = 'gone';

const source = stripTypeScriptTypes(readFileSync(new URL('../main/ets/state/AppStore.ets', import.meta.url), 'utf8')
  .replace(/^@Observed\r?\n/gm, '')).replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');
const deps = {
  LiveHost: { pairingKey: id => id }, accountSession: { state: { status: 'signedOut' } },
  i18n: { System: { getSystemLanguage: () => 'en' } },
  yuyuSecurityText, HostRequestNotStarted, isUnsentHostRequest, effectiveAppLanguageTag, formatRequestAnswerError, ...kit, ...sends, normalizeLoadedDraft, SessionSendCoordinator, currentHostStorageScope: () => 'official',
    securityLock: { isLocked: false, snapshot: () => ({ confirmFullAccess: true }) },
    notificationController: { snapshot: () => ({ prefs: { requireAuthBeforeAllow: false } }) }, ...swarm, HostCallError, HostSessions, AttachmentDraft, restoredTile, withSessionChanges, withThread,
  buildGlobalNeedItems, isSessionPending, pendingAskReadKey, listAllAgentProviders, listModelProviders,
  requestStrings: () => ({ requestGone: GONE, requestsGone: `{n} ${GONE}` }),
  writeAppearancePref: () => {}, APPEARANCE_KEY_STAR_RECORD: 'star', util: { generateRandomUUID: randomUUID },
  ...drafts, PreferencesDraftStorage: class { read() { return ''; } async write() {} },
};
const Store = new Function(...Object.keys(deps), source + '\nreturn AppStore;')(...Object.values(deps));

/** What a connection reads besides, which these tests do without. */
const BESIDES = ['refreshHostAgents', 'syncRelayPrefer', 'loadHostList', 'readChangingLists', 'refreshBots', 'refreshSshServers',
  'refreshAgentInbox', 'refreshPendingDiscovery', 'refreshHostSettings', 'refreshStarState', 'attachDaemonAccountIfNeeded',
  'reconcileHostUpdateOnConnect'];
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const permission = (id) => ({
  id, kind: 'tool', toolKind: 'execute', title: `Run ${id}`, status: 'pending', rawInput: { command: id }, createdAt: AT,
  permission: { requestId: `r-${id}`, options: [
    { id: 'allow', name: 'Allow', kind: 'allow_once' }, { id: 'deny', name: 'Deny', kind: 'reject_once' }] },
});
const waiting = (...ids) => ({
  entries: ids.map(permission), askedAt: Object.fromEntries(ids.map((id) => [id, AT])), suggestions: [],
});

/** A computer whose session `s1` waits; `says` tells the phone how many requests it waits with. */
function phone(...ids) {
  const store = new Store();
  store.languagePreference = 'en';
  store.refreshDevices = async () => {};
  for (const name of BESIDES) store[name] = async () => {};
  store.pruneExpiredPairingRequests = () => {};
  store.toasts = [];
  store.showToast = (text) => store.toasts.push(text);
  store.hosts = [{ id: 'h1', name: 'h1', connection: 'direct', signal: 'connected' }];
  const host = { requests: waiting(...ids), reads: 0, held: undefined, fails: false, gone: false };
  const client = new HostSessions('h1', 'h1', async (raw) => {
    const { id, method } = JSON.parse(raw);
    const reply = (content) => queueMicrotask(() => client.receive({ type: 'response', id, ...content }));
    const refuse = (code) => queueMicrotask(() => client.receive({ type: 'error', id, error: { code, message: code } }));
    if (method === 'sessions.show') return reply({ result: {} });
    if (method === 'permissions.respond') return host.gone ? refuse('not_found') : reply({ result: {} });
    if (method !== 'sessions.requests' || host.fails) return refuse('failed');
    host.reads += 1;
    const result = structuredClone(host.requests);
    if (host.held !== undefined) await host.held;
    reply({ result });
  }, (update) => store.receiveUpdate('h1', update));
  store.clients.set('h1', client);
  host.says = (count) => client.receive({ type: 'event', event: { type: 'session.summary', summary: {
    id: 's1', agentId: 'claude-code', projectPath: '/demo', title: 's1', createdAt: AT, updatedAt: AT, origin: 'user',
    status: count > 0 ? 'awaiting_permission' : 'running', permissionCount: count,
    attention: count > 0 ? 'permission' : 'none',
  } } });
  host.hold = () => {
    let release;
    host.held = new Promise((resolve) => { release = resolve; });
    return () => { host.held = undefined; release(); };
  };
  return { store, host };
}
const shown = (store) => (store.pendingAsksBySession['h1/s1']?.requests ?? []).map((r) => r.entryId);

async function showing(...ids) {
  const it = phone(...ids);
  it.host.says(ids.length);
  await settle();
  assert.deepEqual(shown(it.store), ids);
  return it;
}

test('a request that takes the place of another in the same turn is shown', async () => {
  const { store, host } = await showing('a');
  host.requests = waiting('b');
  host.says(0);
  host.says(1);
  await settle();
  assert.deepEqual(shown(store), ['b']);
});

test('one of two requests answered on another device goes away', async () => {
  const { store, host } = await showing('a', 'b');
  host.requests = waiting('b');
  host.says(1);
  await settle();
  assert.deepEqual(shown(store), ['b']);
});

test('a request replaced while the computer is asked is not lost', async () => {
  const { store, host } = await showing('a');
  const release = host.hold();
  store.requestsCameUp();
  await settle();
  host.requests = waiting('b');
  host.says(0);
  host.says(1);
  release();
  await settle();
  assert.deepEqual(shown(store), ['b']);
});

test('what waits is read again when a page comes up, on return to the app and on reconnecting', async () => {
  const comesUp = {
    page: (store) => store.requestsCameUp(),
    foreground: (store) => { store.setForeground(false); store.setForeground(true); },
    reconnect: (store) => store.connected({ id: 'h1', name: 'h1', addresses: [] }, true, ''),
  };
  for (const [name, comes] of Object.entries(comesUp)) {
    const { store, host } = await showing('a');
    host.requests = waiting('b');
    comes(store);
    await settle();
    assert.deepEqual(shown(store), ['b'], name);
    store.setForeground(false);
    store.clients.get('h1')?.close();
  }
});

test('reading the same request again changes nothing on the screen', async () => {
  const { store, host } = await showing('a');
  const before = store.pendingAsksBySession;
  const release = host.hold();
  store.requestsCameUp();
  await settle();
  assert.equal(store.pendingAsksBySession, before);
  release();
  await settle();
  assert.equal(host.reads, 2);
  assert.equal(store.pendingAsksBySession, before);
  assert.equal(before['h1/s1'].loading, false);
});

test('a failed read keeps what is shown, is not repeated by itself, and the next look asks again', async () => {
  const { store, host } = await showing('a');
  host.fails = true;
  store.requestsCameUp();
  await settle();
  assert.deepEqual(shown(store), ['a']);
  assert.equal(store.pendingAsksBySession['h1/s1'].failure, undefined);
  host.fails = false;
  host.requests = waiting('b');
  store.refreshPendingAsks();
  await settle();
  assert.deepEqual(shown(store), ['b']);
});

test('a read that began before an answer does not bring the answered request back', async () => {
  const { store, host } = await showing('a', 'b');
  const release = host.hold();
  store.requestsCameUp();
  await settle();
  store.markRequestAnsweredOptimistically('h1/s1', 'a');
  assert.deepEqual(shown(store), ['b']);
  host.requests = waiting('b');
  release();
  await settle();
  assert.deepEqual(shown(store), ['b']);
});

test('an answer to a request that is gone is said to be late, and what waits now is shown', async () => {
  const { store, host } = await showing('a');
  host.gone = true;
  host.requests = waiting('b');
  assert.equal(await store.resolvePermissionWithReason('h1/s1', 'r-a', 'allow'), GONE);
  await settle();
  assert.deepEqual(shown(store), ['b']);

  await store.resolvePermission('h1/s1', 'r-a', 'allow');
  assert.deepEqual(store.toasts, [GONE]);
  assert.equal(store.requestsGoneText(3), `3 ${GONE}`);
});

test('an absent receipt cannot dismiss a waiting request', () => {
  for (const language of ['en', 'zh-CN']) {
    const decision = evaluateAnswerOutcome(undefined, language);
    assert.equal(decision.kind, 'failed');
    assert.equal(decision.leaveRequest, false);
    assert.ok(decision.message.length > 0);
  }
});
