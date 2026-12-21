// Pure-logic tests for HarmonyOS slow-connection sends, agent handover tracking,
// reconnect delivery verification, and duplicate-send prevention (Refs #424).

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { AttachmentDraft, restoredTile } from '../main/ets/state/AttachmentDraft.ts';
import {
  handoverMessageOf,
  normalizeLoadedDraft,
  serializeDraftForStorage,
  visibleHeldCards,
} from '../main/ets/state/DraftTypes.ts';
import { HostCallError, HostSessions } from '../main/ets/state/HostSessions.ts';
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
import {
  connectionDroppedUnansweredText,
  goesToWhenBackText,
  handingOverToText,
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

function createAppStoreHarness({ deviceId = 'dev-harmony', initialDrafts = {} } = {}) {
  const rawAppStore = readFileSync(
    new URL('../main/ets/state/AppStore.ets', import.meta.url),
    'utf8',
  );
  const source = stripTypeScriptTypes(rawAppStore.replace(/^@Observed\r?\n/gm, ''))
    .replace(/^import[\s\S]*?;\r?\n/gm, '')
    .replace(/^export /gm, '');

  const persisted = new Map(Object.entries(initialDrafts));
  const deps = {
    ...kit,
    ...botHelpers,
    ...requestStore,
    ...swarmProtocol,
    AttachmentDraft,
    restoredTile,
    withSessionChanges,
    withThread,
    HostCallError,
    HostSessions,
    normalizeLoadedDraft,
    SessionSendCoordinator,
    showAppToast: () => {},
    askLinkConfirmation: () => true,
    writeAppearancePref: () => {},
    APPEARANCE_KEY_HOST_FILTER: 'hostFilter',
    APPEARANCE_KEY_HOME_BOT_ORDER: 'homeBotOrder',
    APPEARANCE_KEY_STAR_RECORD: 'starRecord',
    util: { generateRandomUUID: randomUUID },
    readDraft: (id) => {
      const saved = persisted.get(id);
      return saved ? JSON.parse(JSON.stringify(saved)) : { text: '', held: [] };
    },
    writeDraft: async (id, draft) => {
      persisted.set(id, JSON.parse(JSON.stringify(serializeDraftForStorage(draft))));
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

test('AppStore: in-flight switchAgent disconnects when host did NOT receive it -> holds on disconnect and automatically resends switchAgent on reconnect', async (t) => {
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

  // Reconnect: host snapshot still only has u:1 on claude (message never arrived).
  const resentRequests = [];
  h.setRpcHandler((req, client) => {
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

  // Coordinator verified 'missing' and resent via sessions.switchAgent with original switchTo!
  assert.equal(resentRequests.length, 1);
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

test('AppStore: explicit HostCallError refusal restores draft and switchTo with send issue; unknown delivery sets unanswered issue', async (t) => {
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

  // Part 2: Lost connection followed by snapshot moved past older window -> 'unknown' -> restores draft + 'unanswered'.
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

  h.setRpcHandler(null);
  const futureAt = Date.now() + 120_000;
  await h.reconnect({
    nextSnapshot: makeSnapshot(h.rawSessionId, {
      agentId: 'claude',
      status: 'idle',
      older: 25,
      entries: [makeUserEntry('u:99', 'Much later message from desktop', futureAt, 'dev-desktop')],
    }),
  });

  assert.equal(h.store.activeDraft.held.length, 0);
  assert.equal(h.store.activeDraft.text, 'Refused handover');
  assert.equal(h.store.activeDraft.switchAgentId, 'codex');
  assert.equal(h.store.sessionIssue, 'unanswered');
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
