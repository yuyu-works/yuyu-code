// Pure-logic tests for HarmonyOS slow-connection sends, agent handover tracking,
// reconnect delivery verification, and duplicate-send prevention (Refs #424).

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { AttachmentDraft, restoredTile } from '../main/ets/state/AttachmentDraft.ts';
import * as drafts from '../main/ets/state/ComposerDrafts.ts';
import * as sends from '../main/ets/state/PendingSend.ts';
import {
  handoverMessageOf,
  isDraftEmpty,
  normalizeLoadedDraft,
  serializeDraftForStorage,
  visibleHeldCards,
} from '../main/ets/state/DraftTypes.ts';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
import { effectiveAppLanguageTag } from '../main/ets/state/LanguagePreferenceSync.ts';
import {
  checkSentDelivery,
  createSentMark,
  ECHO_SKEW_MS,
  messageContent,
} from '../main/ets/state/OptimisticSend.ts';
import * as botHelpers from '../main/ets/state/BotHelpers.ts';
import * as requestStore from '../main/ets/state/RequestStore.ts';
import * as swarmProtocol from '../main/ets/state/SwarmProtocol.ts';
import {
  isLostConnectionError,
  SessionSendCoordinator,
} from '../main/ets/state/SessionSendCoordinator.ts';
import { withSessionChanges, withThread } from '../main/ets/state/SessionUpdates.ts';
import { subSessionDraftId } from '../main/ets/state/SubSessionDraft.ts';
import { rpcFailureWords } from '../main/ets/yuyu/YuyuServerCopy.ts';
import {
  connectionDroppedUnansweredText,
  goesToWhenBackText,
  handingOverToText,
  queuedForLaterText,
  sendingStatusText,
  sendsWhenBackText,
  slowConnectionWaitingText,
} from '../main/ets/yuyu/YuyuSessionText.ts';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 12) {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

function makeSnapshot(sessionId, {
  agentId = 'claude',
  status = 'idle',
  entries = [],
  queue = [],
  older = undefined,
  seq = 0,
} = {}) {
  return {
    seq,
    session: {
      id: sessionId,
      agentId,
      agentName: agentId === 'codex' ? 'Codex' : 'Claude Code',
      title: 'HarmonyOS Slow Send',
      projectPath: '/repo',
      status,
      updatedAt: 1_700_000_000_000,
      queue,
    },
    entries,
    ...(older !== undefined ? { older } : {}),
  };
}

function makeUserEntry(id, text, at, deviceId = 'dev-harmony', extra = {}) {
  return {
    id,
    kind: 'user',
    at,
    content: [{ type: 'text', text }],
    ...(deviceId ? { device: { id: deviceId, name: 'Mate 70', kind: 'harmonyos' } } : {}),
    ...extra,
  };
}

function createAppStoreHarness({ deviceId = 'dev-harmony', initialDrafts = {}, onWriteDraft = null } = {}) {
  const rawAppStore = readFileSync(
    new URL('../main/ets/state/AppStore.ets', import.meta.url),
    'utf8',
  );
  const source = stripTypeScriptTypes(rawAppStore.replace(/^@Observed\r?\n/gm, ''))
    .replace(/^import[\s\S]*?;\r?\n/gm, '')
    .replace(/^export /gm, '');

  const persisted = new Map(Object.entries(initialDrafts));
  class PreferencesDraftStorage {
    async removePrefix(prefix) {
      for (const key of persisted.keys()) if (key.startsWith(prefix)) persisted.delete(key);
    }
    read(id) {
      const saved = persisted.get(id);
      return saved === undefined ? '' : (typeof saved === 'string' ? saved : JSON.stringify(saved));
    }
    async write(id, encoded) {
      const parsed = encoded === null ? { text: '', held: [] } : JSON.parse(encoded);
      if (onWriteDraft) await onWriteDraft(id, parsed);
      const clean = serializeDraftForStorage(parsed);
      if (encoded === null || isDraftEmpty(clean)) persisted.delete(id);
      else persisted.set(id, JSON.parse(JSON.stringify(clean)));
    }
  }
  const deps = {
    ...kit, forgetHomeModes() {}, forgetBotChatOrder() {}, pruneBotChatOrdersForHost() { return false; },
    securityLock: { isLocked: false },
    ...drafts,
    ...sends,
    queuedForLaterText,
    ...botHelpers,
    ...requestStore,
    ...swarmProtocol,
    PreferencesDraftStorage,
    currentHostStorageScope: () => 'official',
    sessionStrings: () => ({ maybeArrived: '{host}' }),
    AttachmentDraft,
    restoredTile,
    withSessionChanges,
    withThread,
    HostCallError,
    HostSessions,
    effectiveAppLanguageTag,
    rpcFailureWords,
    LiveHost: { forgetHost: async () => {}, pairingKey: id => id },
    normalizeLoadedDraft,
    SessionSendCoordinator,
    subSessionDraftId,
    showAppToast: () => {},
    askLinkConfirmation: () => true,
    deleteAppearancePref: key => persisted.delete(key),
    writeAppearancePref: () => {},
    writeStoredStringListPref: () => {},
    HOME_DISPLAY_STORAGE_KEYS: { hostOrder: 'hostOrder', flatProjectOrder: 'flatProjectOrder', folds: 'folds' },
    homeHostFoldKey: (id) => `host:${id}`,
    APPEARANCE_KEY_HOST_FILTER: 'hostFilter',
    APPEARANCE_KEY_HOME_BOT_ORDER: 'homeBotOrder',
    APPEARANCE_KEY_STAR_RECORD: 'starRecord',
    util: { generateRandomUUID: randomUUID },
    readDraft: (id) => {
      const saved = persisted.get(id);
      return saved ? JSON.parse(JSON.stringify(saved)) : { text: '', held: [] };
    },
    writeDraft: async (id, draft) => {
      if (onWriteDraft) await onWriteDraft(id, draft);
      const clean = serializeDraftForStorage(draft);
      if (isDraftEmpty(clean)) {
        persisted.delete(id);
      } else {
        persisted.set(id, JSON.parse(JSON.stringify(clean)));
      }
    },
    listModelProviders: async () => [],
    listAllAgentProviders: async () => ({}),
    refreshAccountComputers: async () => null,
    refreshOwnRelayComputers: async () => {},
    ownRelayDiscoveryStore: {
      saveLink: async () => ({ ok: false }),
      clearLink: async () => {},
      getSummary: () => ({ configured: false, url: '', label: '', pin: '', pinned: false, keyTail: '' }),
    },
    accountSession: { state: { status: 'signedOut' }, relayToken: async () => null },
    relayRegions: {
      relayOn: false,
      signedList: () => null,
      preferredRegions: () => [],
      regionName: () => null,
      registerOwnRelays: async () => {},
      setHostRoutePreference() {},
      failed() {},
      officialPinOf: () => null,
    },
    deviceInfo: { marketName: 'Mate 70', osFullName: 'HarmonyOS' },
    i18n: { System: { getSystemLanguage: () => 'en' } },
  };

  const Store = new Function(...Object.keys(deps), source + '\nreturn AppStore;')(...Object.values(deps));
  const store = new Store();

  const hostId = 'h1';
  const rawSessionId = 's1';
  const fullSessionId = `${hostId}/${rawSessionId}`;
  let snapshot = makeSnapshot(rawSessionId, {
    agentId: 'claude',
    status: 'idle',
    entries: [makeUserEntry('u:1', 'Initial question', 1_700_000_000_000)],
  });
  let rpcHandler = null;
  const rpcCalls = [];

  const installHostClient = () => {
    const client = new HostSessions(
      hostId,
      'Mac Studio',
      async (raw) => {
        const req = JSON.parse(raw);
        rpcCalls.push(req);
        if (rpcHandler) {
          const handled = await rpcHandler(req, client);
          if (handled === true) return;
        }
        if (req.method === 'sessions.open' || req.method === 'sessions.snapshot') {
          client.receive({ type: 'response', id: req.id, result: snapshot });
          return;
        }
        if (req.method === 'sessions.watch' || req.method === 'sessions.show' || req.method === 'sessions.unwatch') {
          client.receive({ type: 'response', id: req.id, result: null });
          return;
        }
        if (req.method === 'sessions.queue') {
          client.receive({ type: 'response', id: req.id, result: { itemId: null } });
          return;
        }
        if (req.method === 'sessions.switchAgent') {
          client.receive({ type: 'response', id: req.id, result: { ok: true } });
          return;
        }
        client.receive({ type: 'response', id: req.id, result: {} });
      },
      (update) => store.receiveUpdate(hostId, update),
    );
    client.wire.identify('Mac Studio', deviceId, false);
    store.clients.set(hostId, client);
    store.hostDeviceIds.set(hostId, deviceId);
    return client;
  };

  store.hosts = [{ id: hostId, name: 'Mac Studio', connection: 'direct', signal: 'connected' }];
  store.sessions = [{
    id: fullSessionId,
    hostId,
    hostName: 'Mac Studio',
    agentId: 'claude',
    agentName: 'Claude Code',
    title: 'HarmonyOS Slow Send',
    projectPath: '/repo',
    phase: 'idle',
    updatedAt: 1_700_000_000_000,
    contextPercent: 0,
  }];
  let client = installHostClient();

  return {
    store,
    hostId,
    rawSessionId,
    fullSessionId,
    persisted,
    rpcCalls,
    get client() { return client; },
    setSnapshot(next) { snapshot = next; },
    setRpcHandler(fn) { rpcHandler = fn; },
    disconnect() {
      store.hosts = [{ id: hostId, name: 'Mac Studio', connection: 'direct', signal: 'reconnecting' }];
      store.readySession = null;
      client.close();
      store.clients.delete(hostId);
    },
    async reconnect({ nextSnapshot, resumed = false } = {}) {
      if (nextSnapshot !== undefined) snapshot = nextSnapshot;
      client = installHostClient();
      store.hosts = [{ id: hostId, name: 'Mac Studio', connection: 'direct', signal: 'connected' }];
      if (resumed) {
        store.readySession = fullSessionId;
        store.connected(
          { id: hostId, name: 'Mac Studio', hostKey: hostId, platform: 'darwin', version: '1.0', addresses: [] },
          true,
          deviceId,
        );
      } else {
        await store.loadSession(fullSessionId);
      }
      await flushMicrotasks(20);
    },
  };
}

// ---------------------------------------------------------------------------
// 1. AppStore end-to-end slow-send tests (core Issue #424 scenarios)
// ---------------------------------------------------------------------------

function approvalSnapshot(requestId, answered = false) {
  return makeSnapshot('s1', {
    status: 'awaiting_permission',
    entries: [{
      id: 'tool', kind: 'tool', toolKind: 'execute', title: 'Run',
      permission: { requestId, options: [{ id: 'no', name: 'Deny', kind: 'reject_once' }] },
      ...(answered ? { permissionResult: { optionId: 'no', kind: 'reject_once' } } : {}),
    }],
  });
}

async function actionSession(t, snapshot = approvalSnapshot('shown')) {
  const h = createAppStoreHarness();
  t.after(() => h.store.closeConnections());
  h.setSnapshot(snapshot);
  await h.store.openSession(h.fullSessionId);
  h.setRpcHandler((request, client) => {
    if (request.method !== 'sessions.queue') return false;
    client.receive({ type: 'response', id: request.id, result: { itemId: 'queued' } });
    return true;
  });
  h.rpcCalls.length = 0;
  return h;
}

for (const action of ['deny', 'now']) {
  test(`Send actions: ${action} bypasses a message awaiting review without changing its receipt`, async t => {
    const h = await actionSession(t, action === 'deny' ? approvalSnapshot('shown') : makeSnapshot('s1', { status: 'running' }));
    const { store, fullSessionId: id } = h;
    const review = { id: 'old', text: 'First', sending: false,
      send: { requestId: 'original', scope: 's1', message: 'First', options: '', unsure: true, needsReview: true } };
    store.updateDraft(id, { text: 'Instead', held: [structuredClone(review)] });
    assert.equal(await store.sendMessage(id, 'Instead', action, [], true, false, 'shown'), true);
    await flushMicrotasks();
    const methods = h.rpcCalls.map(call => call.method);
    assert.deepEqual(methods, action === 'deny'
      ? ['permissions.respond', 'sessions.queue', 'sessions.sendNow'] : ['sessions.queue', 'sessions.sendNow']);
    if (action === 'deny') {
      assert.deepEqual(h.rpcCalls[0].params, { sessionId: 's1', requestId: 'shown', optionId: 'no' });
    }
    assert.equal(h.rpcCalls.at(-2).params.content[0].text, 'Instead');
    assert.equal(h.rpcCalls.at(-1).params.itemId, 'queued');
    assert.deepEqual(store.loadDraft(id).held, [review]);
  });
}

for (const reason of ['disconnected', 'waiting', 'replaced', 'answered']) {
  test(`Send actions: ${reason} leaves a denial and its attachments and refs in the composer`, async t => {
    const h = await actionSession(t, approvalSnapshot(reason === 'replaced' ? 'other' : 'shown', reason === 'answered'));
    const { store, fullSessionId: id } = h;
    const box = store.attachmentBox(id, h.hostId);
    const image = { id: 'a', type: 'image', name: 'a.png', mimeType: 'image/png', size: 10 };
    const refs = [{ kind: 'page', id: 'page', name: 'Page', token: '@page:Page' }];
    if (reason === 'disconnected') h.disconnect();
    if (reason === 'waiting') store.updateDraft(id, { text: '', held: [{ id: 'old', text: 'First' }] });
    box.addRecord(image);
    store.setDraft(id, '  Instead  ');
    store.setDraftRefs(id, refs);
    const before = structuredClone(store.loadDraft(id));
    const accepted = await store.sendMessage(id, before.text, 'deny', refs, true, false, 'shown');
    assert.deepEqual(h.rpcCalls, []);
    assert.equal(accepted, false);
    assert.deepEqual(store.loadDraft(id), before);
    assert.deepEqual(box.records(), [image]);
    assert.equal(store.sessionIssue, reason === 'disconnected' ? 'denyOffline' :
      reason === 'waiting' ? 'denyWaiting' : 'denyChanged');
    if (reason === 'disconnected') await h.reconnect();
    await store.flushHeld(id);
    const writes = h.rpcCalls.filter(call => ['permissions.respond', 'sessions.queue', 'sessions.sendNow'].includes(call.method));
    assert.deepEqual(writes.map(call => call.params.content?.[0].text), reason === 'waiting' ? ['First'] : []);
    assert.equal(store.loadDraft(id).text, before.text);
  });
}

async function actionComposer(h) {
  const { load } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const { PendingActionTracker } = await import('../main/ets/yuyu/YuyuPendingActions.ts');
  const { attachmentsReady } = await import('../main/ets/state/AttachmentDraft.ts');
  const { resolvePromptCacheSnapshot } = await import('../main/ets/state/PromptCacheModel.ts');
  const { ComposerBar } = load('components/ComposerBar.ets', {
    ...kit, PendingActionTracker, attachmentsReady, resolvePromptCacheSnapshot, KeyType: { Down: 0 },
  });
  const { store, fullSessionId: id } = h;
  store.setDraft(id, 'Instead');
  const source = readFileSync(new URL('../main/ets/pages/SessionDetailPage.ets', import.meta.url), 'utf8');
  const binding = /(onDeny: [\s\S]*?),\n\s*onSwitchAgentSend:/.exec(source)[1];
  const actions = new Function(`return ${stripTypeScriptTypes('({' + binding + '})')};`)
    .call({ store, sessionId: id, followToEnd() {} });
  return Object.assign(new ComposerBar.struct(), {
    session: store.activeSummary, thread: store.activeThread, draft: store.activeDraft,
    online: store.isLive(id), canSend: store.canSend(id), items: [], queuedSend: '', strings: { language: 'en' },
  }, actions);
}

for (const status of ['running', 'awaiting_permission']) {
  test('Return waits for attachments without stopping a session while ' + status, async t => {
    const h = await actionSession(t, status === 'running' ? makeSnapshot('s1', { status }) : approvalSnapshot('shown'));
    const composer = await actionComposer(h);
    composer.returnToSend = true;
    composer.items = [{ key: 'upload', name: 'pending.txt' }];
    composer.onStop = () => h.store.sessionAction(h.fullSessionId, 'cancel');
    assert.equal(composer.controls().action, 'stop');
    composer.handleKeyEvent({ type: 0, keyCode: 2054 });
    await flushMicrotasks();
    await composer.submit();
    await flushMicrotasks();
    assert.deepEqual(h.rpcCalls, []);
    assert.equal(h.store.loadDraft(h.fullSessionId).text, 'Instead');
    composer.primaryClick()();
    await flushMicrotasks();
    assert.deepEqual(h.rpcCalls.map(call => call.method), ['sessions.cancel']);
  });
}

test('Return sends only the current draft, even when the button can send a queued message', async t => {
  const h = await actionSession(t, makeSnapshot('s1', { status: 'running' }));
  const composer = await actionComposer(h);
  const actions = [];
  composer.onQueue = async () => { actions.push('queue'); return true; };
  composer.onSend = async text => { actions.push(text); return true; };
  composer.thread.queuedMessages = [{ id: 'first', text: 'Queued' }];
  composer.draft = { ...composer.draft, text: '' };
  assert.equal(composer.controls().action, 'sendQueued');
  await composer.submit();
  assert.deepEqual(actions, []);
  composer.draft = { ...composer.draft, text: 'Ready' };
  await composer.submit();
  assert.deepEqual(actions, ['Ready']);
});

test('Send actions: Send now from the composer while reconnecting goes into the turn', async t => {
  const h = await actionSession(t, makeSnapshot('s1', { status: 'running' }));
  h.disconnect();
  const composer = await actionComposer(h);
  await composer.sendDraft('now');
  assert.deepEqual(h.rpcCalls, []);
  assert.equal(h.store.loadDraft(h.fullSessionId).held[0]?.text, 'Instead');
  await h.reconnect();
  await h.store.flushHeld(h.fullSessionId);
  assert.deepEqual(h.rpcCalls.filter(call => call.method === 'sessions.sendNow').map(call => call.params.itemId), ['queued']);
});

function queuedNow(id, deviceId = 'dev-harmony') {
  return { id, at: Date.now(), device: { id: deviceId }, content: [{ type: 'text', text: 'Instead' }] };
}

// Publish each patch before the next action, without waiting for a UI frame.
function applySendPatches(h, patches) {
  const wire = h.client.wire;
  const sessionId = h.rawSessionId;
  const seq = wire.threadSequence(sessionId) + 1;
  wire.receive({ type: 'event', event: { type: 'session.patches', batch: { sessionId, seq, patches } } });
  h.store.sendCoordinator.onThreadUpdated(h.fullSessionId, wire.takeSettledOptimistic(sessionId));
}

// Drop the link while waiting for the queue receipt or during Send now.
async function loseNowReply(t, { before = [], acknowledged = false, earlyEntry, session } = {}) {
  const h = session ?? await actionSession(t, makeSnapshot('s1', { status: 'running', queue: before }));
  const { store, fullSessionId: id } = h;
  const notices = [];
  store.showToast = message => notices.push(message);
  store.effectiveAppLanguage = () => 'en';
  h.setRpcHandler((req, client) => {
    if (req.method === 'sessions.queue' && acknowledged) {
      client.receive({ type: 'response', id: req.id, result: { itemId: 'target' } });
    }
    return req.method === 'sessions.queue' || req.method === 'sessions.sendNow';
  });
  store.setDraft(id, 'Instead');
  const send = store.sendMessage(id, 'Instead', 'now', [], true);
  await flushMicrotasks(40);
  assert.equal(h.rpcCalls.at(-1).method, acknowledged ? 'sessions.sendNow' : 'sessions.queue');
  if (earlyEntry) {
    applySendPatches(h, [
      { op: 'session.update', changes: { queue: [] } },
      { op: 'entry.add', entry: earlyEntry },
    ]);
    await flushMicrotasks();
    assert.equal(h.client.wire.rawThreadState(h.rawSessionId).entries.at(-1)?.id, earlyEntry.id);
  }
  h.disconnect();
  await send;
  const recover = async (queue, { entries = [], old = false, sent = true, refusal, review = false } = {}) => {
    h.setRpcHandler((req, client) => {
      if (req.method === 'sessions.checkSend') {
        const answer = old ? { type: 'error', error: { code: 'unknown_method', message: 'Unknown method' } }
          : { type: 'response', result: { sent } };
        client.receive({ ...answer, id: req.id });
        return true;
      }
      if (req.method === 'sessions.sendNow' && refusal) {
        client.receive({ type: 'error', id: req.id, error: { code: refusal, message: 'Refused' } });
        return true;
      }
      return false;
    });
    await h.reconnect({ nextSnapshot: makeSnapshot('s1', { status: 'running', queue, entries, seq: earlyEntry ? 2 : 1 }) });
    await store.flushHeld(id);
    await flushMicrotasks(40);
    assert.equal(h.rpcCalls.filter(c => c.method === 'sessions.queue').length, 1);
    const held = store.loadDraft(id).held;
    if (review) {
      assert.equal(held.length, 1);
      assert.equal(held[0].send.needsReview, true);
      assert.equal(held[0].sendNow, true);
      assert.equal(held[0].text, 'Instead');
      const requestId = h.rpcCalls.find(c => c.method === 'sessions.queue').params.requestId;
      assert.equal(held[0].send.requestId, requestId);
      assert.deepEqual(h.rpcCalls.find(c => c.method === 'sessions.checkSend')?.params,
        { scope: h.rawSessionId, requestId });
      assert.equal(h.persisted.get(id).held[0].send.needsReview, true);
    } else assert.deepEqual(held, []);
    assert.equal(store.loadDraft(id).text, '');
    return h.rpcCalls.filter(c => c.method === 'sessions.sendNow').map(c => c.params.itemId);
  };
  return { h, notices, recover };
}

async function queueFirstCopy(t, patchFirst, withdraw = false) {
  const h = await actionSession(t, makeSnapshot('s1', { status: 'running' }));
  const { store, fullSessionId: id } = h;
  const patch = queue => applySendPatches(h, [{ op: 'session.update', changes: { queue } }]);
  h.setRpcHandler((req, client) => {
    if (req.method !== 'sessions.queue') return false;
    if (patchFirst) patch([queuedNow('queued')]);
    client.receive({ type: 'response', id: req.id, result: { itemId: 'queued' } });
    return true;
  });
  assert.equal(await store.sendMessage(id, 'Instead'), true);
  assert.deepEqual(store.loadDraft(id).held, []);
  if (withdraw) {
    if (!patchFirst) patch([queuedNow('queued')]);
    assert.equal(await store.queueAction(id, { id: 'queued' }, 'remove'), true);
    patch([]);
  }
  assert.deepEqual(h.client.wire.rawThreadState(h.rawSessionId).queue.map(item => item.id),
    patchFirst && !withdraw ? ['queued'] : []);
  h.rpcCalls.length = 0;
  return h;
}

test('Send now remembers a late queue patch across an offline drain and restart', async t => {
  const h = await actionSession(t, makeSnapshot('s1', { status: 'running' }));
  const { store, fullSessionId: id } = h;
  h.disconnect();
  await store.sendMessage(id, 'Instead');
  await store.sendMessage(id, 'Instead', 'now');
  const requests = [];
  h.setRpcHandler((req, client) => {
    if (req.method !== 'sessions.queue') return false;
    requests.push(req.params.requestId);
    if (requests.length === 1) client.receive({ type: 'response', id: req.id, result: { itemId: 'first' } });
    return true;
  });
  await h.reconnect();
  await flushMicrotasks(40);
  assert.equal(requests.length, 2);
  assert.notEqual(requests[0], requests[1]);
  h.disconnect();
  await flushMicrotasks(40);
  const app = createAppStoreHarness({ initialDrafts: Object.fromEntries(h.persisted) });
  t.after(() => app.store.closeConnections());
  app.setSnapshot(makeSnapshot('s1', { status: 'running', queue: [queuedNow('first')] }));
  app.setRpcHandler((req, client) => {
    if (req.method !== 'sessions.checkSend') return false;
    client.receive({ type: 'error', id: req.id, error: { code: 'unknown_method', message: 'Unknown method' } });
    return true;
  });
  await app.store.openSession(id);
  await flushMicrotasks(40);
  assert.deepEqual(app.rpcCalls.filter(c => ['sessions.queue', 'sessions.sendNow'].includes(c.method)), []);
  const [kept] = app.store.loadDraft(id).held;
  assert.equal(kept.send.requestId, requests[1]);
  assert.equal(kept.send.needsReview, true);
});

for (const patchFirst of [false, true]) {
  test('Send now retries only the missing second request, queue patch first=' + patchFirst, async t => {
    const session = await queueFirstCopy(t, patchFirst);
    const { h } = await loseNowReply(t, { session });
    const { store, fullSessionId: id } = h;
    const requestId = h.rpcCalls.find(c => c.method === 'sessions.queue').params.requestId;
    let retry;
    h.setRpcHandler((req, client) => {
      if (req.method === 'sessions.queue') {
        retry = req;
        return true;
      }
      if (req.method !== 'sessions.checkSend') return false;
      client.receive({ type: 'response', id: req.id, result: { sent: false } });
      return true;
    });
    await h.reconnect({ nextSnapshot: makeSnapshot('s1', { status: 'running', queue: [queuedNow('queued')] }) });
    const expedited = () => h.rpcCalls.filter(c => c.method === 'sessions.sendNow').map(c => c.params.itemId);
    assert.deepEqual(expedited(), []);
    assert.equal(store.loadDraft(id).held[0]?.send.requestId, requestId);
    assert.equal(retry?.params.requestId, requestId);
    h.client.receive({ type: 'response', id: retry.id, result: { itemId: 'second' } });
    await flushMicrotasks(40);
    assert.deepEqual(expedited(), ['second']);
    assert.deepEqual(store.loadDraft(id).held, []);
  });

  test('Send now keeps the second request on an old host, queue patch first=' + patchFirst, async t => {
    const session = await queueFirstCopy(t, patchFirst);
    const { recover } = await loseNowReply(t, { session });
    assert.deepEqual(await recover([queuedNow('queued')], { old: true, review: true }), []);
  });

  test('Send now forgets a withdrawn first copy, queue patch first=' + patchFirst, async t => {
    const session = await queueFirstCopy(t, patchFirst, true);
    const { recover } = await loseNowReply(t, { session });
    const entries = [makeUserEntry('second', 'Instead', Date.now())];
    assert.deepEqual(await recover([], { entries, old: true }), []);
  });
}

for (const old of [false, true]) {
  test('Send now preserves an unseen first copy across a live echo and reconnect, old=' + old, async t => {
    const session = await queueFirstCopy(t, false);
    const earlyEntry = makeUserEntry('first', 'Instead', Date.now());
    const { recover } = await loseNowReply(t, { session, earlyEntry });
    assert.deepEqual(await recover([], { entries: [earlyEntry], old, sent: false, review: true }), []);
  });
}

for (const old of [true, false]) {
  test('Send now recovers only the new queue item on reconnect, old computer=' + old, async t => {
    const prior = queuedNow('prior');
    const { recover, notices } = await loseNowReply(t, { before: [prior] });
    const queue = [queuedNow('target'), prior, queuedNow('foreign', 'another-phone')];
    assert.deepEqual(await recover(queue, { old }), ['target']);
    assert.deepEqual(notices, []);
  });
}

for (const lateReceipt of [false, true]) {
  test('Send now under review leaves a later identical queue choice alone, late receipt=' + lateReceipt, async t => {
    const { h, notices } = await loseNowReply(t);
    const { store, fullSessionId: id } = h;
    let received = false;
    h.setRpcHandler((req, client) => {
      if (req.method === 'sessions.checkSend') {
        const answer = received ? { type: 'response', result: { sent: true } }
          : { type: 'error', error: { code: 'unknown_method', message: 'Unknown method' } };
        client.receive({ ...answer, id: req.id });
        return true;
      }
      if (req.method === 'sessions.queue') {
        client.receive({ type: 'response', id: req.id, result: { itemId: 'later' } });
        return true;
      }
      return false;
    });
    await h.reconnect({ nextSnapshot: makeSnapshot('s1', { status: 'running', seq: 1 }) });
    const [original] = store.loadDraft(id).held;
    assert.equal(original.send.needsReview, true);
    store.setDraft(id, 'Instead');
    assert.equal(await store.sendMessage(id, 'Instead', 'send', [], true), true);
    h.disconnect();
    received = lateReceipt;
    await h.reconnect({ nextSnapshot: makeSnapshot('s1', { status: 'running', queue: [queuedNow('later')], seq: 2 }) });
    await flushMicrotasks(40);
    assert.deepEqual(h.rpcCalls.filter(c => c.method === 'sessions.sendNow'), []);
    assert.equal(h.rpcCalls.filter(c => c.method === 'sessions.queue').length, 2);
    assert.deepEqual(store.loadDraft(id).held, lateReceipt ? [] : [original]);
    if (lateReceipt) assert.match(notices.at(-1), /queue.*Send now/i);
  });
}

test('Send now leaves ambiguous copies in the queue and explains the manual action', async t => {
  const { recover, notices } = await loseNowReply(t);
  assert.deepEqual(await recover([queuedNow('first'), queuedNow('second')]), []);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /queue.*Send now/i);
});

test('Send now does not interrupt a turn again after the message reached the thread', async t => {
  const { recover, notices } = await loseNowReply(t);
  const entries = [makeUserEntry('delivered', 'Instead', Date.now())];
  assert.deepEqual(await recover([], { entries }), []);
  assert.deepEqual(notices, []);
});

for (const early of [false, true]) {
  for (const old of [false, true]) {
    test(`Send now keeps an unconfirmed request when a prior copy enters the thread, early=${early}, old=${old}`, async t => {
      const entry = makeUserEntry('prior-entry', 'Instead', Date.now());
      const { recover } = await loseNowReply(t, {
        before: [queuedNow('prior')], earlyEntry: early ? entry : undefined,
      });
      assert.deepEqual(await recover([], { entries: [entry], old, sent: false, review: true }), []);
    });
  }

  test('Send now accepts a positive receipt beside a prior copy without replay, early=' + early, async t => {
    const entry = makeUserEntry('prior-entry', 'Instead', Date.now());
    const { h, recover, notices } = await loseNowReply(t, {
      before: [queuedNow('prior')], earlyEntry: early ? entry : undefined,
    });
    assert.deepEqual(await recover([], { entries: [entry] }), []);
    assert.ok(h.rpcCalls.some(c => c.method === 'sessions.checkSend'));
    assert.deepEqual(notices, []);
  });
}

test('Send now still trusts a thread entry when only unrelated queue items left', async t => {
  const prior = queuedNow('prior');
  const other = { ...queuedNow('other'), content: [{ type: 'text', text: 'Different' }] };
  const { recover, notices } = await loseNowReply(t, { before: [prior, other, queuedNow('foreign', 'another-phone')] });
  const entries = [makeUserEntry('delivered', 'Instead', Date.now())];
  assert.deepEqual(await recover([prior], { entries, old: true }), []);
  assert.deepEqual(notices, []);
});

test('Send now keeps the prior copy separate across restart until a late receipt', async t => {
  const { h } = await loseNowReply(t, { before: [queuedNow('prior')] });
  const app = createAppStoreHarness({ initialDrafts: Object.fromEntries(h.persisted) });
  const { store, fullSessionId: id } = app;
  t.after(() => store.closeConnections());
  const entries = [makeUserEntry('prior-entry', 'Instead', Date.now())];
  app.setSnapshot(makeSnapshot('s1', { status: 'running', entries }));
  let sent = false;
  app.setRpcHandler((req, client) => {
    if (req.method !== 'sessions.checkSend') return false;
    client.receive({ type: 'response', id: req.id, result: { sent } });
    return true;
  });
  await store.openSession(id);
  await flushMicrotasks(40);
  assert.equal(store.loadDraft(id).held[0]?.send.needsReview, true);
  sent = true;
  await store.flushHeld(id);
  assert.deepEqual(store.loadDraft(id).held, []);
  assert.deepEqual(app.rpcCalls.filter(c => ['sessions.queue', 'sessions.sendNow'].includes(c.method)), []);
});

test('Send now warns about a new queued copy even when the prior entry arrived live', async t => {
  const entry = makeUserEntry('prior-entry', 'Instead', Date.now());
  const { recover, notices } = await loseNowReply(t, { before: [queuedNow('prior')], earlyEntry: entry });
  assert.deepEqual(await recover([queuedNow('target')], { entries: [entry] }), []);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /queue.*Send now/i);
});

test('Send now resumes only the confirmed queue id after a live prior entry', async t => {
  const entry = makeUserEntry('prior-entry', 'Instead', Date.now());
  const { recover, notices } = await loseNowReply(t, {
    before: [queuedNow('prior')], earlyEntry: entry, acknowledged: true,
  });
  assert.deepEqual(await recover([queuedNow('other'), queuedNow('target')], { entries: [entry] }), ['target', 'target']);
  assert.deepEqual(notices, []);
});

for (const old of [true, false]) {
  test('Send now warns when an earlier copy entered the thread, old computer=' + old, async t => {
    const { recover, notices } = await loseNowReply(t, { before: [queuedNow('prior')] });
    const entries = [makeUserEntry('prior-entry', 'Instead', Date.now())];
    assert.deepEqual(await recover([queuedNow('target')], { entries, old }), []);
    assert.equal(notices.length, 1);
    assert.match(notices[0], /queue.*Send now/i);
  });
}

test('Send now ignores earlier, foreign and already expedited copies beside a delivered message', async t => {
  const prior = queuedNow('prior');
  const { recover, notices } = await loseNowReply(t, { before: [prior] });
  const entries = [makeUserEntry('delivered', 'Instead', Date.now())];
  const queue = [prior, queuedNow('foreign', 'another-phone'), { ...queuedNow('target'), now: true }];
  assert.deepEqual(await recover(queue, { entries }), []);
  assert.deepEqual(notices, []);
});

test('Send now keeps the confirmed queue id when the second call loses its reply', async t => {
  const { recover, notices, h } = await loseNowReply(t, { acknowledged: true });
  const saved = h.persisted.get(h.fullSessionId);
  assert.equal(saved?.held[0]?.send?.queuedItemId, 'target');
  assert.deepEqual(await recover([queuedNow('target'), queuedNow('other')]), ['target', 'target']);
  assert.deepEqual(notices, []);
});

test('Send now never substitutes another item after the confirmed one leaves the queue', async t => {
  const { recover } = await loseNowReply(t, { acknowledged: true });
  assert.deepEqual(await recover([queuedNow('other')]), ['target']);
});

test('Send now leaves a changed queue item alone even with a confirmed id', async t => {
  const { recover, notices } = await loseNowReply(t, { acknowledged: true });
  const edited = { ...queuedNow('target'), content: [{ type: 'text', text: 'Edited on the computer' }] };
  assert.deepEqual(await recover([edited]), ['target']);
  assert.equal(notices.length, 1);
});

test('Send now reports a refused follow-up without restoring the body', async t => {
  const { h, recover, notices } = await loseNowReply(t);
  h.store.effectiveAppLanguage = () => 'zh-CN';
  assert.deepEqual(await recover([queuedNow('target')], { refusal: 'busy' }), ['target']);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /队列.*立即发送/);
});

test('Send now uses the saved queue id after restarting with identical queued messages', async t => {
  const { h } = await loseNowReply(t, { acknowledged: true });
  const app = createAppStoreHarness({ initialDrafts: Object.fromEntries(h.persisted) });
  t.after(() => app.store.closeConnections());
  app.setSnapshot(makeSnapshot('s1', { status: 'running', queue: [queuedNow('target'), queuedNow('copy')] }));
  await app.store.openSession(app.fullSessionId);
  await app.store.flushHeld(app.fullSessionId);
  await flushMicrotasks(40);
  const writes = app.rpcCalls.filter(c => c.method === 'sessions.queue' || c.method === 'sessions.sendNow');
  assert.deepEqual(writes.map(c => [c.method, c.params.itemId]), [['sessions.sendNow', 'target']]);
  assert.deepEqual(app.store.loadDraft(app.fullSessionId).held, []);
});

test('Send now retains the normal unsupported-action error on an older computer', async t => {
  const { h, recover, notices } = await loseNowReply(t);
  assert.deepEqual(await recover([queuedNow('target')], { old: true, refusal: 'unknown_method' }), ['target']);
  assert.deepEqual(notices, []);
  assert.equal(h.store.sessionIssue, 'send');
});

test('Send now never promotes a matching message from another phone', async t => {
  const { recover, notices } = await loseNowReply(t);
  assert.deepEqual(await recover([queuedNow('foreign', 'other')]), []);
  assert.equal(notices.length, 1);
});

test('Send actions: a tap on the old button cannot deny the replacement request', async t => {
  const h = await actionSession(t);
  const { store, fullSessionId: id } = h;
  const composer = await actionComposer(h);
  const tap = composer.primaryClick();
  const next = approvalSnapshot('replacement');
  next.seq = 1;
  next.entries[0].permission.options[0].note = true;
  const wire = h.client.wire;
  composer.thread = wire.receive({ type: 'response', id: wire.snapshotSession('s1').id, result: next }).thread;
  tap();
  await flushMicrotasks();
  assert.equal(store.sessionIssue, 'denyChanged');
  assert.equal(store.loadDraft(id).text, 'Instead');
  assert.deepEqual(h.rpcCalls, []);
  composer.primaryClick()();
  await flushMicrotasks();
  assert.deepEqual(h.rpcCalls.map(call => call.method), ['permissions.respond']);
  assert.deepEqual(h.rpcCalls[0].params, { sessionId: 's1', requestId: 'replacement', optionId: 'no', note: 'Instead' });
  assert.equal(store.loadDraft(id).text, '');
  assert.deepEqual(store.loadDraft(id).held, []);
});

test('Send actions: a refs-only draft follows a note-capable denial into the turn', async t => {
  const snapshot = approvalSnapshot('shown');
  snapshot.entries[0].permission.options[0].note = true;
  const h = await actionSession(t, snapshot);
  const { store, fullSessionId: id } = h;
  const page = { kind: 'page', id: 'tab-42', name: 'Preview', token: '@page:Preview' };
  store.setDraftRefs(id, [page]);
  assert.equal(await store.sendMessage(id, '', 'deny', store.activeDraft.refs, true, false, 'shown'), true);
  assert.deepEqual(h.rpcCalls.map(call => call.method), ['permissions.respond', 'sessions.queue', 'sessions.sendNow']);
  assert.deepEqual(h.rpcCalls[0].params, { sessionId: 's1', requestId: 'shown', optionId: 'no' });
  assert.deepEqual(h.rpcCalls[1].params.content, [
    { type: 'ref', ref: { kind: 'page', tabId: page.id, name: page.name } },
  ]);
  assert.deepEqual(h.rpcCalls[2].params, { sessionId: 's1', itemId: 'queued' });
  assert.deepEqual(store.activeDraft.refs, []);
  assert.deepEqual(store.loadDraft(id).held, []);
});

test('Send actions: a disconnect during denial never retries the draft as a message', async t => {
  const h = await actionSession(t);
  const { store, fullSessionId: id } = h;
  h.setRpcHandler(request => {
    if (request.method === 'permissions.respond') h.disconnect();
    return false;
  });
  store.setDraft(id, 'Instead');
  assert.equal(await store.sendMessage(id, 'Instead', 'deny', [], true, false, 'shown'), false);
  await h.reconnect();
  await store.flushHeld(id);
  assert.equal(store.loadDraft(id).text, 'Instead');
  assert.deepEqual(store.loadDraft(id).held, []);
  assert.deepEqual(h.rpcCalls.filter(call => ['permissions.respond', 'sessions.queue', 'sessions.sendNow'].includes(call.method))
    .map(call => call.method), ['permissions.respond']);
});

test('AppStore: in-flight switchAgent disconnects when host ALREADY received it -> verifies on reconnect, does not restore or duplicate', async (t) => {
  const h = createAppStoreHarness();
  t.after(() => h.store.closeConnections());

  await h.store.openSession(h.fullSessionId);
  assert.equal(h.store.isLive(h.fullSessionId), true);

  h.store.stageSessionSwitch?.(h.fullSessionId, 'codex');
  h.store.setSessionSwitchSummarize?.(h.fullSessionId, true);
  h.store.setDraft(h.fullSessionId, 'Take over and inspect the failing test');

  const switchGate = deferred();
  let switchReqId = null;
  h.setRpcHandler((req) => {
    if (req.method === 'sessions.switchAgent') {
      switchReqId = req.id;
      return switchGate.promise;
    }
    return false;
  });

  const sendPromise = h.store.switchSessionAgent(
    h.fullSessionId,
    'codex',
    h.store.activeDraft.text,
    {},
    true,
    [],
    undefined,
    true,
  );

  // While in flight: draft cleared, tracked in held, handover banner active, optimistic bubble shown, send disabled.
  assert.equal(h.store.activeDraft.text, '');
  assert.equal(h.store.activeDraft.handingOver, true);
  assert.equal(h.store.activeDraft.switchTaken, true);
  assert.equal(h.store.activeDraft.switchAgentId, 'codex');
  assert.equal(h.store.canSend(h.fullSessionId), false);
  assert.equal(h.store.activeDraft.held.length, 1);
  assert.equal(h.store.activeDraft.held[0].sending, true);
  assert.equal(h.store.activeDraft.held[0].sent?.after, 'u:1');
  assert.equal(
    h.store.activeThread.entries.some((e) => e.id.startsWith('optimistic:') && e.text === 'Take over and inspect the failing test'),
    true,
    'optimistic bubble should appear in thread while handover is in flight',
  );

  // Connection drops mid-flight before the host answer reaches the phone.
  h.disconnect();
  switchGate.resolve(true);
  const ok = await sendPromise;
  assert.equal(ok, false);
  assert.notEqual(switchReqId, null);

  // After disconnect: message MUST stay in held (NOT dumped back into composer!), keeping SentMark and switchTo.
  assert.equal(h.store.activeDraft.text, '');
  assert.equal(h.store.activeDraft.handingOver, false);
  assert.equal(h.store.activeDraft.switchTaken, true);
  assert.equal(h.store.activeDraft.switchAgentId, 'codex');
  assert.equal(h.store.activeDraft.held.length, 1);
  assert.equal(h.store.activeDraft.held[0].sending, false);
  assert.equal(h.store.activeDraft.held[0].switchTo?.agentId, 'codex');
  assert.equal(h.store.activeDraft.held[0].sent?.after, 'u:1');
  assert.equal(h.store.sessionIssue, '');

  // Host actually received the switch + message while offline. Reconnect fetches fresh snapshot.
  h.setRpcHandler(null);
  const switchCallsBeforeReconnect = h.rpcCalls.filter((c) => c.method === 'sessions.switchAgent').length;
  const queueCallsBeforeReconnect = h.rpcCalls.filter((c) => c.method === 'sessions.queue').length;

  await h.reconnect({
    nextSnapshot: makeSnapshot(h.rawSessionId, {
      agentId: 'codex',
      status: 'running',
      entries: [
        makeUserEntry('u:1', 'Initial question', 1_700_000_000_000),
        { id: 't:1', kind: 'takeover', at: Date.now() - 200, fromAgent: 'claude', toAgent: 'codex' },
        makeUserEntry('u:2', 'Take over and inspect the failing test', Date.now() - 100),
      ],
    }),
  });

  // Settled cleanly: no duplicate RPCs, held cleared, switch cleared, composer stays empty.
  assert.equal(h.rpcCalls.filter((c) => c.method === 'sessions.switchAgent').length, switchCallsBeforeReconnect);
  assert.equal(h.rpcCalls.filter((c) => c.method === 'sessions.queue').length, queueCallsBeforeReconnect);
  assert.equal(h.store.activeDraft.held.length, 0);
  assert.equal(h.store.activeDraft.switchAgentId, '');
  assert.equal(h.store.activeDraft.switchTaken, false);
  assert.equal(h.store.activeDraft.text, '');
  assert.equal(h.store.sessionIssue, '');
});

async function disconnectDuringSwitch(t) {
  const h = createAppStoreHarness();
  t.after(() => h.store.closeConnections());

  await h.store.openSession(h.fullSessionId);
  h.store.stageSessionSwitch?.(h.fullSessionId, 'codex');
  h.store.setSessionSwitchSummarize?.(h.fullSessionId, true);
  h.store.setDraft(h.fullSessionId, 'Please rerun the suite');

  const firstGate = deferred();
  h.setRpcHandler((req) => {
    if (req.method === 'sessions.switchAgent') return firstGate.promise;
    return false;
  });

  const sendPromise = h.store.switchSessionAgent(
    h.fullSessionId,
    'codex',
    h.store.activeDraft.text,
    {},
    true,
    [],
    undefined,
    true,
  );

  // Drop connection with host_restarted before request reaches host.
  h.disconnect();
  firstGate.resolve(true);
  assert.equal(await sendPromise, false);

  // Draft stays empty and held preserves switchTo + SentMark.
  assert.equal(h.store.activeDraft.text, '');
  assert.equal(h.store.activeDraft.held.length, 1);
  assert.equal(h.store.activeDraft.held[0].sending, false);
  assert.equal(h.store.activeDraft.held[0].switchTo?.agentId, 'codex');
  assert.equal(h.store.activeDraft.held[0].switchTo?.summarize, true);
  return h;
}

test('AppStore: reconnect resends switchAgent once when checkSend confirms it did not arrive', async (t) => {
  const h = await disconnectDuringSwitch(t);
  const { requestId } = h.store.activeDraft.held[0].send;
  const resentRequests = [];
  h.setRpcHandler((req, client) => {
    if (req.method === 'sessions.checkSend') {
      client.receive({ type: 'response', id: req.id, result: { sent: false } });
      return true;
    }
    if (req.method === 'sessions.switchAgent') {
      resentRequests.push(req.params);
      client.receive({ type: 'response', id: req.id, result: { ok: true } });
      return true;
    }
    return false;
  });

  await h.reconnect({
    nextSnapshot: makeSnapshot(h.rawSessionId, {
      agentId: 'claude',
      status: 'idle',
      entries: [makeUserEntry('u:1', 'Initial question', 1_700_000_000_000)],
    }),
  });

  const check = h.rpcCalls.find((c) => c.method === 'sessions.checkSend');
  assert.deepEqual(check?.params, { scope: h.rawSessionId, requestId });
  assert.equal(resentRequests.length, 1);
  assert.equal(resentRequests[0].requestId, requestId);
  assert.equal(resentRequests[0].agentId, 'codex');
  assert.equal(resentRequests[0].summarize, true);
  assert.deepEqual(resentRequests[0].content, [{ type: 'text', text: 'Please rerun the suite' }]);
  assert.equal(h.store.activeDraft.held.length, 0);
  assert.equal(h.store.activeDraft.text, '');
  assert.equal(h.store.activeDraft.switched, true);

  // Live patch from host confirms the new agent -> clears staged switch cleanly without flicker.
  h.client.receive({
    type: 'event',
    event: {
      type: 'session.patches',
      batch: {
        sessionId: h.rawSessionId,
        seq: 1,
        patches: [
          { op: 'session.update', changes: { agentId: 'codex', status: 'running' } },
          { op: 'entry.add', entry: makeUserEntry('u:2', 'Please rerun the suite', Date.now()) },
        ],
      },
    },
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(h.store.activeDraft.switchAgentId, '');
  assert.equal(h.store.activeDraft.switched, false);
});

async function checkSwitchReview(h, nextSnapshot, text, summarize) {
  const before = h.rpcCalls.length;
  h.setRpcHandler((req, client) => {
    if (req.method !== 'sessions.checkSend') return false;
    client.receive({ type: 'error', id: req.id, error: { code: 'unknown_method', message: 'Unknown method' } });
    return true;
  });
  await h.reconnect({ nextSnapshot });

  const calls = h.rpcCalls.slice(before);
  assert.ok(calls.some((c) => c.method === 'sessions.checkSend'));
  const sendMethods = ['sessions.switchAgent', 'sessions.queue', 'sessions.prompt'];
  assert.deepEqual(calls.filter((c) => sendMethods.includes(c.method)), []);
  assert.equal(h.store.activeDraft.text, '');
  assert.equal(h.store.activeDraft.held.length, 1);
  const [held] = h.store.activeDraft.held;
  assert.equal(held.send.needsReview, true);
  assert.equal(held.text, text);
  assert.equal(held.switchTo.agentId, 'codex');
  assert.equal(held.switchTo.summarize, summarize);

  h.store.restoreHeld(h.fullSessionId, held.id);
  assert.equal(h.store.activeDraft.held.length, 0);
  assert.equal(h.store.activeDraft.text, text);
  assert.equal(h.store.activeDraft.switchAgentId, 'codex');
  assert.equal(h.store.activeDraft.switchSummarize, summarize);
  assert.equal(h.store.activeDraft.switchTaken, false);
  assert.equal(h.store.sessionIssue, 'delivery');
}

test('AppStore: an old computer with no matching snapshot entry keeps switchAgent for manual review', async (t) => {
  const h = await disconnectDuringSwitch(t);
  const snapshot = makeSnapshot(h.rawSessionId, {
    entries: [makeUserEntry('u:1', 'Initial question', 1_700_000_000_000)],
  });
  await checkSwitchReview(h, snapshot, 'Please rerun the suite', true);
});

test('AppStore: clicking Send twice in a row after reconnect sends only once (switchAgent and normal send)', async (t) => {
  const h = createAppStoreHarness();
  t.after(() => h.store.closeConnections());

  await h.store.openSession(h.fullSessionId);
  h.disconnect();
  await h.reconnect();

  // Case A: double-tap switchAgent after reconnect while first call is in flight.
  h.store.stageSessionSwitch?.(h.fullSessionId, 'codex');
  h.store.setDraft(h.fullSessionId, 'Check memory leak');
  const switchGate = deferred();
  const switchPayloads = [];
  h.setRpcHandler((req, client) => {
    if (req.method === 'sessions.switchAgent') {
      switchPayloads.push(req);
      return switchGate.promise.then(() => {
        client.receive({ type: 'response', id: req.id, result: { ok: true } });
        return true;
      });
    }
    return false;
  });

  const firstSwitch = h.store.switchSessionAgent(
    h.fullSessionId, 'codex', 'Check memory leak', {}, false, [], undefined, true,
  );
  const secondSwitch = h.store.switchSessionAgent(
    h.fullSessionId, 'codex', 'Check memory leak', {}, false, [], undefined, true,
  );

  assert.equal(await secondSwitch, false, 'second rapid switch click must be rejected');
  assert.equal(switchPayloads.length, 1, 'only one sessions.switchAgent RPC may fire');

  switchGate.resolve();
  assert.equal(await firstSwitch, true);

  // Live patch settles switch.
  h.client.receive({
    type: 'event',
    event: {
      type: 'session.patches',
      batch: {
        sessionId: h.rawSessionId,
        seq: 1,
        patches: [{ op: 'session.update', changes: { agentId: 'codex', status: 'idle' } }],
      },
    },
  });
  await new Promise((r) => setTimeout(r, 30));

  // Case B: double-tap normal composer send (fromDraft = true) after reconnect.
  h.store.setDraft(h.fullSessionId, 'Ship the patch');
  const queueGate = deferred();
  const queuePayloads = [];
  h.setRpcHandler((req, client) => {
    if (req.method === 'sessions.queue' || req.method === 'sessions.prompt') {
      queuePayloads.push(req);
      return queueGate.promise.then(() => {
        client.receive({ type: 'response', id: req.id, result: { itemId: null } });
        return true;
      });
    }
    return false;
  });

  const firstSend = h.store.sendMessage(h.fullSessionId, 'Ship the patch', 'send', [], true);
  const secondSend = h.store.sendMessage(h.fullSessionId, 'Ship the patch', 'send', [], true);

  assert.equal(await secondSend, false, 'second rapid normal send click must see synchronously cleared draft');
  assert.equal(queuePayloads.length, 1, 'only one sessions.queue RPC may fire');

  queueGate.resolve();
  assert.equal(await firstSend, true);
});

test('AppStore: resumed reconnect with unverified held message forces snapshot and matches host session.queue', async (t) => {
  const h = createAppStoreHarness();
  t.after(() => h.store.closeConnections());

  h.setSnapshot(makeSnapshot(h.rawSessionId, {
    agentId: 'claude',
    status: 'running',
    entries: [makeUserEntry('u:1', 'Long running task', 1_700_000_000_000)],
  }));
  await h.store.openSession(h.fullSessionId);

  h.store.setDraft(h.fullSessionId, 'Follow up after tests');
  const queueGate = deferred();
  h.setRpcHandler((req) => {
    if (req.method === 'sessions.queue') {
      return queueGate.promise.then(() => Promise.reject(new Error('host_restarted')));
    }
    return false;
  });

  const sendPromise = h.store.sendMessage(h.fullSessionId, 'Follow up after tests', 'send', [], true);
  h.store.hosts = [{ id: h.hostId, name: 'Mac Studio', connection: 'direct', signal: 'reconnecting' }];
  queueGate.resolve();
  const ok = await sendPromise;
  assert.equal(ok, false);
  assert.equal(h.store.activeDraft.text, '');
  assert.equal(h.store.activeDraft.held.length, 1);
  assert.equal(h.store.activeDraft.held[0].sent?.after, 'u:1');

  // Reconnect with resumed=true: AppStore MUST force loadSession because held has unverified SentMark.
  h.setRpcHandler(null);
  const queueBefore = h.rpcCalls.filter((c) => c.method === 'sessions.queue').length;
  await h.reconnect({
    resumed: true,
    nextSnapshot: makeSnapshot(h.rawSessionId, {
      agentId: 'claude',
      status: 'running',
      entries: [makeUserEntry('u:1', 'Long running task', 1_700_000_000_000)],
      queue: [{
        id: 'q:9',
        content: [{ type: 'text', text: 'Follow up after tests' }],
        at: Date.now() - 50,
        device: { id: 'dev-harmony', name: 'Mate 70', kind: 'harmonyos' },
      }],
    }),
  });

  assert.equal(h.rpcCalls.filter((c) => c.method === 'sessions.queue').length, queueBefore, 'queued echo must prevent resend');
  assert.equal(h.store.activeDraft.held.length, 0);
  assert.equal(h.store.activeDraft.text, '');
});

test('AppStore: refusal restores the switch draft while an unmatched handover on an old computer needs review', async (t) => {
  const h = createAppStoreHarness();
  t.after(() => h.store.closeConnections());

  await h.store.openSession(h.fullSessionId);

  // Part 1: Explicit host refusal (HostCallError) puts draft + switchTo back immediately.
  h.store.stageSessionSwitch(h.fullSessionId, 'codex');
  h.store.setDraft(h.fullSessionId, 'Refused handover');
  h.setRpcHandler((req, client) => {
    if (req.method === 'sessions.switchAgent') {
      client.receive({
        type: 'error',
        id: req.id,
        error: { code: 'busy', message: 'Session is busy' },
      });
      return true;
    }
    return false;
  });

  const refused = await h.store.switchSessionAgent(
    h.fullSessionId, 'codex', 'Refused handover', {}, false, [], undefined, true,
  );
  assert.equal(refused, false);
  assert.equal(h.store.activeDraft.held.length, 0);
  assert.equal(h.store.activeDraft.text, 'Refused handover');
  assert.equal(h.store.activeDraft.switchAgentId, 'codex');
  assert.equal(h.store.activeDraft.switchTaken, false);
  assert.equal(h.store.sessionIssue, 'send');

  // Part 2: The old computer's snapshot starts after the missing handover.
  const dropGate = deferred();
  h.setRpcHandler((req) => {
    if (req.method === 'sessions.switchAgent') {
      return dropGate.promise.then(() => Promise.reject(new Error('host_restarted')));
    }
    return false;
  });
  const dropPromise = h.store.switchSessionAgent(
    h.fullSessionId, 'codex', 'Refused handover', {}, false, [], undefined, true,
  );
  h.disconnect();
  dropGate.resolve();
  await dropPromise;
  assert.equal(h.store.activeDraft.text, '');
  assert.equal(h.store.activeDraft.held.length, 1);

  const futureAt = Date.now() + 120_000;
  const snapshot = makeSnapshot(h.rawSessionId, {
    older: 25,
    entries: [makeUserEntry('u:99', 'Much later message from desktop', futureAt, 'dev-desktop')],
  });
  await checkSwitchReview(h, snapshot, 'Refused handover', false);
});

// ---------------------------------------------------------------------------
// 2. Pure unit tests for checkSentDelivery, SessionSendCoordinator, DraftTypes, YuyuSessionText
// ---------------------------------------------------------------------------

test('checkSentDelivery distinguishes own device, other device, queue items, duplicate sends, and older-page unknown', () => {
  const now = 1_700_000_100_000;
  const mark = createSentMark([makeUserEntry('u:1', 'Prev', now - 10_000)], now);
  assert.deepEqual(mark, { after: 'u:1', at: now });

  const content = messageContent('Same prompt');

  // Another device's identical message does NOT satisfy our own device's SentMark.
  const otherDeviceThread = {
    entries: [
      makeUserEntry('u:1', 'Prev', now - 10_000),
      makeUserEntry('u:2', 'Same prompt', now + 100, 'dev-iphone'),
    ],
  };
  assert.equal(checkSentDelivery(mark, content, otherDeviceThread, 'dev-harmony', new Set()), 'missing');

  // Bot channel or approval entry with same text does NOT satisfy own device send.
  const botChannelThread = {
    entries: [
      makeUserEntry('u:1', 'Prev', now - 10_000),
      makeUserEntry('u:2', 'Same prompt', now + 100, 'dev-harmony', { channel: { kind: 'lark', id: 'c1' } }),
    ],
  };
  assert.equal(checkSentDelivery(mark, content, botChannelThread, 'dev-harmony', new Set()), 'missing');

  // Two identical messages in held share a `taken` set so 1 host copy satisfies only the first.
  const oneCopyThread = {
    entries: [
      makeUserEntry('u:1', 'Prev', now - 10_000),
      makeUserEntry('u:2', 'Same prompt', now + 100, 'dev-harmony'),
    ],
  };
  const taken = new Set();
  assert.equal(checkSentDelivery(mark, content, oneCopyThread, 'dev-harmony', taken), 'arrived');
  assert.equal(checkSentDelivery(mark, content, oneCopyThread, 'dev-harmony', taken), 'missing');

  // Empty thread mark (`wasEmpty: true`) matches entry 0 even with clock skew.
  const emptyMark = createSentMark([], now);
  assert.deepEqual(emptyMark, { wasEmpty: true, at: now });
  const firstEntryThread = {
    entries: [makeUserEntry('u:1', 'Same prompt', now - ECHO_SKEW_MS - 5_000, 'dev-harmony')],
  };
  assert.equal(checkSentDelivery(emptyMark, content, firstEntryThread, 'dev-harmony', new Set()), 'arrived');

  // Thread with older > 0 whose oldest loaded entry is still older than mark.at - skew -> 'missing' (not unknown).
  const loadedCoversMark = {
    older: 10,
    entries: [makeUserEntry('u:5', 'Earlier message', now - ECHO_SKEW_MS - 1_000, 'dev-desktop')],
  };
  assert.equal(checkSentDelivery(mark, content, loadedCoversMark, 'dev-harmony', new Set()), 'missing');

  // Thread with older > 0 whose oldest loaded entry is newer than mark.at - skew -> 'unknown'.
  const movedPast = {
    older: 10,
    entries: [makeUserEntry('u:50', 'Later message', now + 5_000, 'dev-desktop')],
  };
  assert.equal(checkSentDelivery(mark, content, movedPast, 'dev-harmony', new Set()), 'unknown');
});

test('SessionSendCoordinator: live echo before lost-connection error settles cleanly; concurrent flushHeld sends once', async () => {
  let draft = { text: 'Hello slow link', held: [] };
  let live = true;
  let seq = 0;
  let queueCount = 0;
  let currentReceipt = null;
  const gate = deferred();

  const coordinator = new SessionSendCoordinator({
    now: () => 1_700_000_000_000,
    nextId: () => `id-${++seq}`,
    isLive: () => live,
    canSend: () => true,
    isRunning: () => false,
    hasOptimistic: () => false,
    ownDeviceId: () => 'dev-harmony',
    rawThread: () => ({ entries: [], queue: [], agentId: 'claude' }),
    loadDraft: () => draft,
    updateDraft: (_sid, next) => { draft = next; },
    persistDraft: async () => true,
    clearIssue: () => {},
    setIssue: () => {},
    putBackDraft: (_sid, text) => { draft = { ...draft, text }; },
    beginOptimistic: (_sid, _id, _text, _steered, _at, receipt) => { currentReceipt = receipt; },
    rollbackOptimistic: () => {},
    sendSwitchAgent: async () => {},
    sendQueue: async () => {
      queueCount++;
      await gate.promise;
      throw new Error('host_restarted');
    },
    sendNow: async () => {},
    lateDelayMs: -1,
  });

  const p = coordinator.send('h1/s1', { text: draft.text, fromDraft: true });
  assert.equal(draft.held.length, 1);
  const bubbleId = draft.held[0].bubbleId;
  assert.ok(bubbleId);

  // Echo lands via thread patch BEFORE the RPC rejects with host_restarted.
  currentReceipt.echoed = true;
  coordinator.onThreadUpdated('h1/s1', [bubbleId], false);
  assert.equal(draft.held.length, 0);

  gate.resolve();
  assert.equal(await p, true, 'already-echoed message must ignore late connection drop');
  assert.equal(draft.held.length, 0);
  assert.equal(draft.text, '');
  assert.equal(queueCount, 1);

  // Now verify concurrent flushHeld calls only dispatch a waiting item once.
  const flushGate = deferred();
  let flushDispatches = 0;
  draft = {
    text: '',
    held: [{ id: 'w-1', text: 'Queued offline', sending: false }],
  };
  const c2 = new SessionSendCoordinator({
    now: () => 1_700_000_000_000,
    nextId: () => `id-${++seq}`,
    isLive: () => true,
    canSend: () => true,
    isRunning: () => false,
    hasOptimistic: () => false,
    ownDeviceId: () => 'dev-harmony',
    rawThread: () => ({ entries: [], queue: [], agentId: 'claude' }),
    loadDraft: () => draft,
    updateDraft: (_sid, next) => { draft = next; },
    persistDraft: async () => true,
    clearIssue: () => {},
    setIssue: () => {},
    putBackDraft: () => {},
    beginOptimistic: () => {},
    rollbackOptimistic: () => {},
    sendSwitchAgent: async () => {},
    sendQueue: async () => {
      flushDispatches++;
      await flushGate.promise;
      return null;
    },
    sendNow: async () => {},
    lateDelayMs: -1,
  });

  const f1 = c2.flushHeld('h1/s1');
  const f2 = c2.flushHeld('h1/s1');
  flushGate.resolve();
  await Promise.all([f1, f2]);
  assert.equal(flushDispatches, 1, 'concurrent flushHeld calls must not duplicate send');
  assert.equal(draft.held.length, 0);
});

test('DraftTypes: normalizeLoadedDraft preserves SentMark items across restart and visibleHeldCards filters bubbles/fresh sends', () => {
  const withMark = normalizeLoadedDraft({
    text: '',
    held: [{
      id: 'h1',
      text: 'In-flight handover',
      sending: true,
      switchTo: { agentId: 'codex', summarize: true },
      sent: { after: 'u:1', at: 1_700_000_000_000 },
    }],
  });
  assert.equal(withMark.legacyUncertain, false);
  assert.equal(withMark.draft.text, '');
  assert.equal(withMark.draft.held.length, 1);
  assert.equal(withMark.draft.held[0].sending, false);
  assert.equal(withMark.draft.switchTo?.agentId, 'codex');
  assert.equal(handoverMessageOf(withMark.draft.held)?.id, 'h1');

  const legacy = normalizeLoadedDraft({
    text: 'New typing',
    held: [{ id: 'old', text: 'Legacy sending without mark', sending: true }],
  });
  assert.equal(legacy.legacyUncertain, true);
  assert.equal(legacy.draft.held.length, 0);
  assert.equal(legacy.draft.text, 'Legacy sending without mark\n\nNew typing');

  const cards = visibleHeldCards([
    { id: 'bubble', text: 'In thread', sending: true, bubbleId: 'optimistic:1', late: true },
    { id: 'fresh', text: 'Just sent', sending: true, late: false },
    { id: 'slow', text: 'Still waiting', sending: true, late: true },
    { id: 'queued', text: 'Offline', sending: false },
  ]);
  assert.deepEqual(cards.map((c) => c.id), ['slow', 'queued']);

  assert.equal(isLostConnectionError(new Error('host_restarted')), true);
  assert.equal(isLostConnectionError(new Error('offline')), true);
  assert.equal(isLostConnectionError(new Error('transport')), true);
  assert.equal(isLostConnectionError(new HostCallError('busy', 'Session is busy')), false);
});

test('YuyuSessionText provides English and Chinese copy for handover, slow wait, held cards, and unanswered drop', () => {
  assert.equal(handingOverToText('en', 'Codex'), 'Handing over to Codex…');
  assert.equal(handingOverToText('zh-CN', 'Codex'), '正在交给 Codex…');

  assert.equal(
    slowConnectionWaitingText('en', 'Mac Studio'),
    'Slow connection. Waiting for Mac Studio to answer.',
  );
  assert.equal(
    slowConnectionWaitingText('zh-Hans', 'Mac Studio'),
    '线路较慢，正在等 Mac Studio 回应。',
  );

  assert.equal(goesToWhenBackText('en', 'Codex'), 'Goes to Codex when it is back');
  assert.equal(goesToWhenBackText('zh-CN', 'Codex'), '恢复连接后交给 Codex');

  assert.equal(sendsWhenBackText('en'), 'Sends when it is back');
  assert.equal(sendsWhenBackText('zh-CN'), '恢复连接后发送');

  assert.equal(sendingStatusText('en'), 'Sending…');
  assert.equal(sendingStatusText('zh-CN'), '正在发送…');

  assert.match(connectionDroppedUnansweredText('en', 'Mac Studio'), /Mac Studio/);
  assert.match(connectionDroppedUnansweredText('zh-CN', 'Mac Studio'), /Mac Studio/);
});

// ---------------------------------------------------------------------------
// 3. Regression tests for review findings on #576
// ---------------------------------------------------------------------------

test('AppStore: lost-connection error clears live readiness before persistDraft so follow-up send never duplicate-sends against stale thread', async (t) => {
  let blockNextPersist = null;
  let activePersistGate = null;
  const h = createAppStoreHarness({
    onWriteDraft: async () => {
      if (blockNextPersist) {
        activePersistGate = blockNextPersist;
        blockNextPersist = null;
        await activePersistGate.promise;
      }
    },
  });
  t.after(() => h.store.closeConnections());

  await h.store.openSession(h.fullSessionId);
  h.store.setDraft(h.fullSessionId, 'First message');

  const snapshotGate = deferred();
  let queueCount = 0;
  h.setRpcHandler((req, client) => {
    if (req.method === 'sessions.queue') {
      queueCount++;
      if (queueCount === 1) {
        blockNextPersist = deferred();
        return Promise.reject(new Error('host_restarted'));
      }
      client.receive({ type: 'response', id: req.id, result: { itemId: null } });
      return true;
    }
    if (req.method === 'sessions.snapshot') {
      return snapshotGate.promise.then(() => {
        client.receive({
          type: 'response',
          id: req.id,
          result: makeSnapshot(h.rawSessionId, {
            agentId: 'claude',
            status: 'running',
            seq: 1,
            entries: [
              makeUserEntry('u:1', 'Initial question', 1_700_000_000_000),
              makeUserEntry('u:2', 'First message', Date.now()),
            ],
          }),
        });
        return true;
      });
    }
    return false;
  });

  const p1 = h.store.sendMessage(h.fullSessionId, 'First message', 'send', [], true);
  await flushMicrotasks(20);

  // Before persistDraft finishes, live readiness MUST already be cleared so nothing flushes on stale thread.
  assert.equal(h.store.isLive(h.fullSessionId), false, 'readySession must be cleared synchronously before persistDraft');

  // Calling flushHeld or sending while persistDraft & resync snapshot are in flight must not duplicate M1.
  await h.store.flushHeld(h.fullSessionId);
  const p2WhileResyncing = await h.store.sendMessage(h.fullSessionId, 'Second message', 'send', [], false);
  assert.equal(p2WhileResyncing, false, 'cannot flush or send against stale thread while resync snapshot is pending');

  const sentBeforeSnapshot = h.rpcCalls
    .filter((c) => c.method === 'sessions.queue')
    .map((c) => c.params.content[0].text);
  assert.deepEqual(sentBeforeSnapshot, ['First message'], 'must not resend First message before fresh snapshot');

  if (activePersistGate) activePersistGate.resolve();
  else if (blockNextPersist) blockNextPersist.resolve();
  snapshotGate.resolve();
  await p1;
  await flushMicrotasks(30);

  // Fresh snapshot settled M1 as arrived without duplicating it, and subsequent send works normally.
  assert.equal(h.store.activeDraft.held.length, 0);
  assert.equal(await h.store.sendMessage(h.fullSessionId, 'Second message', 'send', [], false), true);
  const allSent = h.rpcCalls
    .filter((c) => c.method === 'sessions.queue')
    .map((c) => c.params.content[0].text);
  assert.deepEqual(allSent, ['First message', 'Second message'], 'First message must not be sent twice');

  // Coordinator-level check: even if an adapter keeps isLive()=true during persistDraft,
  // pendingResync blocks flushHeld from checking SentMark against stale rawThread until a live snapshot arrives.
  let cDraft = { text: 'First message', held: [] };
  let cRaw = { entries: [makeUserEntry('u:1', 'Init', 1_700_000_000_000)], queue: [], agentId: 'claude' };
  const cPersistGate = deferred();
  let holdNextPersist = false;
  const cSent = [];
  let cSeq = 0;
  const coord = new SessionSendCoordinator({
    now: () => 1_700_000_010_000,
    nextId: () => `c-${++cSeq}`,
    isLive: () => true,
    canSend: () => true,
    isRunning: () => false,
    hasOptimistic: () => false,
    ownDeviceId: () => 'dev-harmony',
    rawThread: () => cRaw,
    loadDraft: () => cDraft,
    updateDraft: (_sid, next) => { cDraft = next; },
    persistDraft: async () => {
      if (holdNextPersist) {
        holdNextPersist = false;
        await cPersistGate.promise;
      }
      return true;
    },
    clearIssue: () => {},
    setIssue: () => {},
    putBackDraft: () => {},
    beginOptimistic: () => {},
    rollbackOptimistic: () => {},
    sendSwitchAgent: async () => {},
    sendQueue: async (_sid, text) => {
      cSent.push(text);
      if (cSent.length === 1) {
        holdNextPersist = true;
        throw new Error('host_restarted');
      }
      return null;
    },
    sendNow: async () => {},
    lateDelayMs: -1,
  });

  const cp1 = coord.send('h1/s1', { text: cDraft.text, fromDraft: true });
  await flushMicrotasks(15);
  // Follow-up send queues M2 behind M1 and calls flushHeld, which MUST NOT resend M1 on stale cRaw.
  const cp2 = coord.send('h1/s1', { text: 'Second message', fromDraft: false });
  await flushMicrotasks(15);
  assert.deepEqual(cSent, ['First message'], 'pendingResync must block stale-thread flushHeld during persistDraft');

  cPersistGate.resolve();
  await Promise.all([cp1, cp2]);

  // Now fresh snapshot arrives containing First message -> settles M1 as arrived and sends Second message once.
  cRaw = {
    entries: [
      makeUserEntry('u:1', 'Init', 1_700_000_000_000),
      makeUserEntry('u:2', 'First message', 1_700_000_010_050),
    ],
    queue: [],
    agentId: 'claude',
  };
  coord.onThreadUpdated('h1/s1', [], true);
  await coord.flushHeld('h1/s1');
  assert.deepEqual(cSent, ['First message', 'Second message']);
  assert.equal(cDraft.held.length, 0);
});

test('AppStore: sending with attachments clears persisted draft attachments, releases tiles, and avoids double putBack on persist failure', async (t) => {
  // Part A: successful send clears draft.attachments in memory and storage and calls releaseTiles.
  {
    const h = createAppStoreHarness();
    t.after(() => h.store.closeConnections());
    await h.store.openSession(h.fullSessionId);

    const att = {
      id: 'att-1',
      type: 'image',
      name: 'shot.png',
      mimeType: 'image/png',
      size: 123,
      uri: null,
      sent: null,
      thumb: null,
      blob: null,
    };
    const box = h.store.attachmentBox(h.fullSessionId, h.hostId);
    const releasedUris = [];
    box.host.releaseLocalUri = (uri) => releasedUris.push(uri);
    box.replaceRecords([att]);
    box.items[0].localUri = 'file://temp/shot.png';
    h.store.setDraft(h.fullSessionId, 'Check screenshot');
    assert.equal(h.store.loadDraft(h.fullSessionId)?.attachments?.length, 1);

    const ok = await h.store.sendMessage(h.fullSessionId, 'Check screenshot', 'send', [], true);
    assert.equal(ok, true);
    await flushMicrotasks(20);

    assert.equal(box.items.length, 0);
    assert.equal(h.store.loadDraft(h.fullSessionId)?.attachments?.length ?? 0, 0, 'in-memory draft must not retain sent attachments');
    assert.equal(h.persisted.get(h.fullSessionId), undefined, 'persisted draft must be cleared after send');
    assert.deepEqual(releasedUris, ['file://temp/shot.png'], 'taken attachment tiles must be released after send');
  }

  // Part B: offline persistDraft failure restores each attachment tile only once (no duplicate putBack).
  {
    let failWrite = false;
    const h = createAppStoreHarness({
      onWriteDraft: async () => {
        if (failWrite) throw new Error('disk full');
      },
    });
    t.after(() => h.store.closeConnections());
    await h.store.openSession(h.fullSessionId);

    const att = {
      id: 'att-2',
      type: 'image',
      name: 'retry.png',
      mimeType: 'image/png',
      size: 456,
      uri: null,
      sent: null,
      thumb: null,
      blob: null,
    };
    const box = h.store.attachmentBox(h.fullSessionId, h.hostId);
    box.addRecord(att);
    h.store.setDraft(h.fullSessionId, 'Offline with photo');

    h.disconnect();
    failWrite = true;
    const ok = await h.store.sendMessage(h.fullSessionId, 'Offline with photo', 'send', [], true);
    assert.equal(ok, false);
    assert.equal(box.items.length, 1, 'failed offline persist must not duplicate restored attachment tiles');
    assert.equal(h.store.activeDraft.text, 'Offline with photo');
  }
});

test('ComposerBar/SessionDetailPage prompt suggestion Send now passes fromDraft=false and sends with empty draft', async (t) => {
  const composerSource = readFileSync(
    new URL('../main/ets/components/ComposerBar.ets', import.meta.url),
    'utf8',
  );
  const pageSource = readFileSync(
    new URL('../main/ets/pages/SessionDetailPage.ets', import.meta.url),
    'utf8',
  );

  // ComposerBar.sendSuggestionNow must guard handingOver and pass fromDraft=false so suggestion text is not ignored.
  const suggestionFn = composerSource.match(/private async sendSuggestionNow\(\): Promise<void> \{[\s\S]*?\n  \}/);
  assert.ok(suggestionFn, 'sendSuggestionNow method should exist');
  assert.match(suggestionFn[0], /this\.draft\.handingOver/, 'sendSuggestionNow must guard handingOver');
  assert.match(suggestionFn[0], /this\.onSend\(accepted,\s*'send',\s*\[\],\s*false\)/, 'sendSuggestionNow must pass fromDraft=false');
  assert.match(
    pageSource,
    /onSend:\s*\(text:\s*string,\s*action:\s*'send' \| 'now' \| 'deny',\s*refs:\s*ContentRefItem\[\],\s*fromDraft:\s*boolean\s*=\s*true,\s*compact:\s*boolean\s*=\s*false\):\s*Promise<boolean>\s*=>\s*\{\s*this\.followToEnd\(\);\s*return this\.store\.sendMessage\(this\.sessionId,\s*text,\s*action,\s*refs,\s*fromDraft,\s*compact\)/,
    'SessionDetailPage must forward fromDraft to store.sendMessage',
  );

  // Runtime check: AppStore.sendMessage(..., fromDraft=false) sends explicit suggestion text even when draft is empty.
  const h = createAppStoreHarness();
  t.after(() => h.store.closeConnections());
  await h.store.openSession(h.fullSessionId);
  assert.equal(h.store.activeDraft.text, '');

  const ok = await h.store.sendMessage(h.fullSessionId, 'Run the unit tests now', 'send', [], false);
  assert.equal(ok, true);
  const queueCalls = h.rpcCalls.filter((c) => c.method === 'sessions.queue');
  assert.equal(queueCalls.length, 1);
  assert.deepEqual(queueCalls[0].params.content, [{ type: 'text', text: 'Run the unit tests now' }]);
});

test('AppStore: deleting a session or removing a host clears persisted switchTo, draft, and coordinator state', async (t) => {
  // Part A: session.removed clears staged switchTo, pending draft timer, persisted DraftStore record, and ignores late ack.
  {
    const h = createAppStoreHarness();
    t.after(() => h.store.closeConnections());
    await h.store.openSession(h.fullSessionId);

    h.store.stageSessionSwitch(h.fullSessionId, 'codex');
    h.store.setDraft(h.fullSessionId, 'Draft to be deleted');
    await flushMicrotasks(15);
    assert.equal(h.persisted.get(h.fullSessionId)?.switchTo?.agentId, 'codex');

    const switchGate = deferred();
    h.setRpcHandler((req, client) => {
      if (req.method === 'sessions.switchAgent') {
        return switchGate.promise.then(() => {
          client.receive({ type: 'response', id: req.id, result: { ok: true } });
          return true;
        });
      }
      return false;
    });
    const inFlight = h.store.switchSessionAgent(
      h.fullSessionId, 'codex', 'Draft to be deleted', {}, false, [], undefined, true,
    );
    await flushMicrotasks(10);

    // Session is removed while handover is in flight.
    h.client.receive({ type: 'event', event: { type: 'session.removed', sessionId: h.rawSessionId } });
    await flushMicrotasks(15);

    assert.equal(drafts.draftHasContent(h.store.loadDraft(h.fullSessionId)), false, 'in-memory draft must be cleared on session.removed');
    assert.equal(h.persisted.get(h.fullSessionId), undefined, 'persisted switchTo/draft must be deleted on session.removed');
    assert.equal(h.store.drafts.timers.has(h.fullSessionId), false, 'pending draft write timer must be cancelled');

    // Late response for the removed session must not resurrect switchTo or mark switchedSessions.
    switchGate.resolve();
    await inFlight;
    await flushMicrotasks(15);
    assert.equal(drafts.draftHasContent(h.store.loadDraft(h.fullSessionId)), false);
    assert.equal(h.persisted.get(h.fullSessionId), undefined);
    assert.equal(h.store.sendCoordinator.isSwitched(h.fullSessionId), false);
  }

  // Part B: removeHost clears persisted switchTo/drafts for both active and background sessions on that host.
  {
    const h = createAppStoreHarness();
    t.after(() => h.store.closeConnections());
    const otherSessionId = `${h.hostId}/s2`;
    await h.store.openSession(h.fullSessionId);
    h.store.stageSessionSwitch(h.fullSessionId, 'codex');
    h.store.stageSessionSwitch(otherSessionId, 'codex');
    h.store.setDraft(otherSessionId, 'Background draft');
    await flushMicrotasks(15);
    assert.equal(h.persisted.get(h.fullSessionId)?.switchTo?.agentId, 'codex');
    assert.equal(h.persisted.get(otherSessionId)?.switchTo?.agentId, 'codex');

    h.persisted.set(`nf.official.${h.hostId}`, ['permission']);
    await h.store.removeHost(h.hostId);
    assert.equal(h.persisted.has(`nf.official.${h.hostId}`), false);
    await flushMicrotasks(15);

    assert.equal(drafts.draftHasContent(h.store.loadDraft(h.fullSessionId)), false);
    assert.equal(drafts.draftHasContent(h.store.loadDraft(otherSessionId)), false);
    assert.equal(h.persisted.get(h.fullSessionId), undefined);
    assert.equal(h.persisted.get(otherSessionId), undefined);
  }
});

for (const outcome of ['sent', 'refused', 'other session', 'same text', 'discarded', 'summary unavailable']) {
  test('Keep the submitted message together through compaction: ' + outcome, async (t) => {
    const { load } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
    const { PendingActionTracker } = await import('../main/ets/yuyu/YuyuPendingActions.ts');
    const { ComposerBar } = load('components/ComposerBar.ets', { ...kit, PendingActionTracker });
    const h = createAppStoreHarness();
    const { store, fullSessionId } = h;
    t.after(() => store.closeConnections());
    await store.openSession(fullSessionId);
    const box = store.attachmentBox(fullSessionId, h.hostId);
    const image = { id: 'a', type: 'image', name: 'a.png', mimeType: 'image/png', size: 10 };
    const page = { kind: 'page', id: 'a', name: 'A', token: '@page:A' };
    box.addRecord(image);
    store.setDraft(fullSessionId, 'First');
    store.setDraftRefs(fullSessionId, [page]);
    const gate = deferred();
    const requests = [];
    h.setRpcHandler(async (req, client) => {
      if (req.method !== 'sessions.queue') return false;
      requests.push(req.params);
      if (requests.length === 1) await gate.promise;
      if ((requests.length === 1 && outcome === 'summary unavailable') ||
          (requests.length === 2 && outcome === 'refused')) {
        client.receive({ type: 'error', id: req.id, error: { code: 'busy', message: 'Busy' } });
        return true;
      }
      return false;
    });
    const source = readFileSync(new URL('../main/ets/pages/SessionDetailPage.ets', import.meta.url), 'utf8');
    const binding = /onSend: ([\s\S]*?),\n\s*onSwitchAgentSend/.exec(source)[1];
    const detail = { store, sessionId: fullSessionId, followToEnd() {} };
    const onSend = new Function(`return ${stripTypeScriptTypes(binding)};`).call(detail);
    const composer = Object.assign(new ComposerBar.struct(), {
      draft: store.activeDraft, session: store.activeSummary, strings: { language: 'en' },
      onSend,
    });
    const notices = [];
    store.showToast = message => notices.push(message);
    const sending = composer.sendTrackedDraft('send', true);
    await flushMicrotasks();
    assert.equal(requests.length, 1);
    const waiting = store.loadDraft(fullSessionId).held;
    assert.equal(waiting.length, 1);
    assert.equal(waiting[0].text, 'First');
    assert.equal(waiting[0].sent, undefined);
    const later = outcome === 'same text' ? 'First' : 'Second';
    store.setDraft(fullSessionId, later);
    store.setDraftRefs(fullSessionId, [{ ...page, id: 'b', name: 'B', token: '@page:B' }]);
    box.addRecord({ ...image, id: 'b', name: 'b.png' });
    if (outcome === 'other session') {
      const active = 'h1/other';
      detail.sessionId = active;
      store.sessions.push({ ...store.activeSummary, id: active });
      store.setDraft(active, 'Other');
      h.setSnapshot(makeSnapshot('other'));
      await store.openSession(active);
    }
    if (outcome === 'discarded') store.discardSessionDraft(fullSessionId);
    if (outcome === 'sent') store.setDesktopLocked(true);
    gate.resolve();
    await sending;
    if (outcome === 'discarded') {
      assert.equal(requests.length, 1);
      assert.equal(store.loadDraft(fullSessionId).text, '');
      return;
    }
    assert.equal(requests.length, 2);
    assert.equal(requests[1].sessionId, h.rawSessionId);
    assert.deepEqual(requests[1].content, messageContent('First', [image], [page]));
    assert.deepEqual(requests[0].content, messageContent('/compact'));
    assert.equal(notices.length, outcome === 'summary unavailable' ? 1 : 0);
    const draft = store.loadDraft(fullSessionId);
    const refused = outcome === 'refused';
    assert.equal(draft.text, refused ? 'First\n\nSecond' : later);
    assert.deepEqual(draft.refs.map((ref) => ref.id), refused ? ['a', 'b'] : ['b']);
    assert.deepEqual(box.records().map((record) => record.id), refused ? ['a', 'b'] : ['b']);
    if (outcome === 'other session') assert.equal(store.activeDraft.text, 'Other');
  });
}

for (const files of [false, true]) {
  test('A pending denial keeps its review draft' + (files ? ' with attachments and refs' : ' as a note'), async t => {
    const snapshot = approvalSnapshot('shown');
    snapshot.entries[0].permission.options[0].note = true;
    const h = await actionSession(t, snapshot);
    const { store, fullSessionId: id } = h;
    const image = { id: 'a', type: 'image', name: 'a.png', mimeType: 'image/png', size: 10 };
    const refs = files ? [{ kind: 'page', id: 'page', name: 'Page', token: '@page:Page' }] : [];
    if (files) store.attachmentBox(id, h.hostId).addRecord(image);
    store.setDraft(id, 'Instead');
    store.setDraftRefs(id, refs);
    h.setRpcHandler(req => req.method === 'permissions.respond');
    const pending = store.sendMessage(id, 'Instead', 'deny', refs, true, false, 'shown');
    await flushMicrotasks(40);
    assert.equal(h.rpcCalls[0].method, 'permissions.respond');
    assert.equal(h.rpcCalls[0].params.note, files ? undefined : 'Instead');
    const disk = structuredClone(h.persisted.get(id));
    h.disconnect();
    await pending;
    const next = createAppStoreHarness({ initialDrafts: { [id]: disk } });
    t.after(() => next.store.closeConnections());
    next.setSnapshot(approvalSnapshot('shown', true));
    await next.store.openSession(id);
    await next.store.flushHeld(id);
    await next.store.flushHeld(id);
    assert.deepEqual(next.rpcCalls.filter(c => ['sessions.queue', 'sessions.checkSend', 'sessions.prompt',
      'sessions.sendNow', 'permissions.respond'].includes(c.method)), []);
    assert.equal(disk.held[0].denyRequestId, 'shown');
    const held = next.store.activeDraft.held[0];
    assert.equal(held.denyRequestId, 'shown');
    assert.equal(held.sending, false);
    assert.equal(next.store.loadDraft(id).text, '');
    next.store.setDraft(id, 'New text');
    next.store.restoreHeld(id, held.id);
    assert.equal(next.store.loadDraft(id).text, 'Instead\n\nNew text');
    assert.deepEqual(next.store.activeDraft.refs, refs);
    assert.deepEqual(next.store.attachmentBox(id, h.hostId).records(), files ? [image] : []);
    assert.deepEqual(next.store.activeDraft.held, []);
  });
}

test('A pending denial stays for review alongside a queued message', async t => {
  const id = 'h1/s1';
  const held = [{ id: 'first', text: 'Note', denyRequestId: 'shown', sending: false },
    { id: 'second', text: 'Later' }];
  const h = createAppStoreHarness({ initialDrafts: { [id]: { text: '', held } } });
  t.after(() => h.store.closeConnections());
  await h.store.openSession(id);
  await h.store.flushHeld(id);
  await flushMicrotasks(40);
  assert.deepEqual(h.rpcCalls.filter(c => c.method === 'sessions.queue').map(c => c.params.content[0].text), ['Later']);
  assert.equal(h.store.loadDraft(id).held[0]?.denyRequestId, 'shown');
});
