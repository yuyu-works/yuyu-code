import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { DEMO_HERO_SESSION_RAW_ID, DEMO_MAC_HOST_ID, DemoHostResponder } from '../main/ets/state/DemoHostResponder.ts';
import * as drafts from '../main/ets/state/ComposerDrafts.ts';
import { normalizeLoadedDraft } from '../main/ets/state/DraftTypes.ts';
import * as sends from '../main/ets/state/PendingSend.ts';
import { SessionSendCoordinator } from '../main/ets/state/SessionSendCoordinator.ts';
import { withSessionChanges, withThread } from '../main/ets/state/SessionUpdates.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { formatQueueMovedAnnouncement, yuyuQueueStrings } from '../main/ets/yuyu/YuyuQueueText.ts';

const read = path => readFileSync(new URL(`../main/ets/${path}`, import.meta.url), 'utf8');
const source = path => stripTypeScriptTypes(read(path).replace(/^@Observed\r?\n/gm, ''))
  .replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/^export /gm, '');

function gate() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function makeQueuedWire(id, text) {
  return { id, content: [{ type: 'text', text }] };
}

function openQueuedThread(live, queueItems, queuePaused = false) {
  const reqs = live.openSession('s1');
  live.receive({ type: 'response', id: reqs[0].id, result: null });
  return live.receive({
    type: 'response',
    id: reqs[1].id,
    result: {
      session: {
        id: 's1',
        agentId: 'claude-code',
        projectPath: '/repo/app',
        title: 'Queue session',
        status: 'running',
        queue: queueItems,
        queuePaused,
        updatedAt: 1000,
      },
      entries: [],
      seq: 1,
    },
  });
}

function queueStoreFixture() {
  const account = {
    state: { status: 'signedIn', reading: { account: { id: 'account-one' } } },
    async relayToken() { return { token: 'fixture-relay-token' }; },
  };
  const regions = {
    relayOn: true, onStateChange: null,
    async mainCredential() { return 'fixture-main-credential'; },
    async token(refused = '') { return this.mainCredential(refused); },
    resolveEndpoints: () => [kit.RELAY_URL],
    resolveTargets: () => [{ origin: kit.RELAY_URL, pin: null, sendsToken: true }],
    officialPinOf: () => null,
    setHostRoutePreference() {},
    regionName: () => null,
    signedList: () => ({ key: 'fixture', payload: 'fixture', signature: 'fixture' }),
    preferredRegions: () => ['main'],
    accountChanged() {},
    dialed() {},
    async registerOwnRelays() {},
    async adoptHostOwn() {},
    failed() {},
    regionPenalty: () => 0,
  };
  class LiveHost {
    constructor(options, callbacks) { Object.assign(this, { options, callbacks, queueReorderSupported: false }); }
    static async savePairedHost() {}
    static async updatePairedHost() {}
    static async loadPairedHosts() { return { hosts: [], unreadable: [], copied: [], copyProblem: '' }; }
    static async forgetHost() {}
    setForeground() {}
    setDesktopLocked() {}
    networkChanged() {}
    accountChanged() {}
    relayChanged() {}
    relayRegionsChanged() {}
    relayDrained() {}
    setRelayPreference() {}
    updateHostRelay() {}
    retry() {}
    disconnect() {}
    async sendControl() {}
  }
  const toasts = [];
  const deps = {
    ...kit,
    ...drafts,
    ...sends,
    PreferencesDraftStorage: class { read() { return ''; } async write() {} },
    currentHostStorageScope: () => 'official',
    HostCallError,
    LiveHost,
    normalizeLoadedDraft,
    readDraft: () => ({ text: '', held: [] }),
    SessionSendCoordinator,
    withSessionChanges,
    withThread,
    showAppToast: (...args) => toasts.push(args),
    accountSession: account,
    relayRegions: regions,
    daemonRequests: { run: async () => {} },
    HarmonyTransportDialer: class {},
    i18n: { System: { getSystemLanguage: () => 'en' } },
    dialAccountHost: async () => null,
    dialOwnRelayHost: async () => null,
    ownRelayDiscoveryStore: {
      saveLink: async () => ({ ok: true }),
      clearLink: async () => {},
      getSummary: () => ({ configured: false, url: '', label: '', pin: '', pinned: false, keyTail: '' }),
    },
    getAppVersionName: () => '0.2.5',
    deviceKey: async () => ({ publicKey: new Uint8Array(32), privateKey: new Uint8Array(32) }),
    deviceInfo: { marketName: 'Test', osFullName: 'HarmonyOS' },
    refreshAccountComputers: async () => null,
    refreshOwnRelayComputers: async () => {},
    threadHasGrantedSshLease: () => false,
  };
  const Store = new Function(...Object.keys(deps), source('state/AppStore.ets') + '\nreturn AppStore;')(...Object.values(deps));
  const store = new Store();
  return { store, toasts };
}

test('LiveSessions encodes sessions.moveQueued requests, decodes moved replies, and applies queue patches', () => {
  const live = new LiveSessions('host-1', 'Mac Studio');
  const opened = openQueuedThread(live, [
    makeQueuedWire('q1', 'First'),
    makeQueuedWire('q2', 'Second'),
    makeQueuedWire('q3', 'Third'),
  ], true);
  assert.equal(opened.thread.queuePaused, true);
  assert.deepEqual(opened.thread.queuedMessages.map(item => item.id), ['q1', 'q2', 'q3']);

  // Move before another item
  const req1 = live.moveQueued('s1', 'q3', 'q1');
  assert.equal(req1.type, 'request');
  assert.equal(req1.method, 'sessions.moveQueued');
  assert.deepEqual(req1.params, { sessionId: 's1', itemId: 'q3', beforeItemId: 'q1' });
  const res1 = live.receive({ type: 'response', id: req1.id, result: { moved: true } });
  assert.deepEqual(res1.moveQueuedResult, { moved: true });

  // Move to end (beforeItemId: null)
  const req2 = live.moveQueued('s1', 'q1', null);
  assert.equal(req2.method, 'sessions.moveQueued');
  assert.deepEqual(req2.params, { sessionId: 's1', itemId: 'q1', beforeItemId: null });
  const res2 = live.receive({ type: 'response', id: req2.id, result: { moved: false } });
  assert.deepEqual(res2.moveQueuedResult, { moved: false });

  // Authoritative host session.update patch updates queue order while paused
  const patchUpdate = live.receive({
    type: 'event',
    event: {
      type: 'session.patches',
      batch: {
        sessionId: 's1',
        seq: 2,
        patches: [
          {
            op: 'session.update',
            changes: {
              queue: [
                makeQueuedWire('q3', 'Third'),
                makeQueuedWire('q1', 'First'),
                makeQueuedWire('q2', 'Second'),
              ],
              queuePaused: true,
            },
          },
        ],
      },
    },
  });
  assert.equal(patchUpdate.thread.queuePaused, true);
  assert.deepEqual(patchUpdate.thread.queuedMessages.map(item => item.id), ['q3', 'q1', 'q2']);
});

test('AppStore.moveQueued optimistically reorders, honors host push, stays silent on moved:false, and enforces queue-reorder capability', async () => {
  const { store, toasts } = queueStoreFixture();
  const hostId = 'host-qr';
  const sessionId = `${hostId}/s1`;
  const live = new LiveSessions(hostId, 'Studio');
  const moveCalls = [];
  let nextReply = async () => ({ moveQueuedResult: { moved: true } });

  const link = store.newLink(hostId);
  link.queueReorderSupported = true;
  store.connections.set(hostId, link);
  store.clients.set(hostId, {
    wire: live,
    setConnected() {},
    cancelCalls() {},
    async call(request) {
      if (request.method === 'sessions.moveQueued') {
        moveCalls.push(request);
        return await nextReply(request);
      }
      return {};
    },
  });
  store.connected({
    id: hostId,
    hostKey: hostId,
    name: 'Studio',
    platform: 'darwin',
    version: '0.2.5',
    route: 'direct',
    addresses: [{ host: '127.0.0.1', port: 9001 }],
  }, false, 'dev-1');
  assert.equal(store.hosts.find(h => h.id === hostId)?.queueReorderSupported, true);

  store.sessions = [{
    id: sessionId,
    hostId,
    title: 'Queue session',
    agentId: 'claude-code',
    projectPath: '/repo/app',
    phase: 'running',
    updatedAt: 1000,
  }];
  store.activeSessionId = sessionId;
  store.readySession = sessionId;
  store.syncSelection();
  const initialThread = {
    sessionId,
    entries: [],
    queuePaused: true,
    queuedMessages: [
      { id: 'q1', text: 'First', textOnly: true, sendable: true },
      { id: 'q2', text: 'Second', textOnly: true, sendable: true },
      { id: 'q3', text: 'Third', textOnly: true, sendable: true },
    ],
  };
  store.installThread(sessionId, initialThread);

  // 1) Optimistic reorder happens synchronously even while paused, survives unrelated streaming patch,
  //    then host push wins and clears optimistic state so returning to prior order never resurrects it.
  const hold1 = gate();
  nextReply = async () => await hold1.promise;
  const move1 = store.moveQueued(sessionId, 'q3', 'q1');
  assert.deepEqual(store.activeThread.queuedMessages.map(m => m.id), ['q3', 'q1', 'q2']);
  assert.equal(moveCalls.length, 1);
  assert.equal(moveCalls[0].method, 'sessions.moveQueued');
  assert.deepEqual(moveCalls[0].params, { sessionId: 's1', itemId: 'q3', beforeItemId: 'q1' });

  // Unrelated streaming update (same server queue [q1, q2, q3]) keeps optimistic order while in flight.
  store.receiveUpdate(hostId, {
    thread: {
      sessionId: 's1',
      entries: [{ id: 'e1', kind: 'agent', text: 'Streaming...' }],
      queuePaused: true,
      queuedMessages: [
        { id: 'q1', text: 'First', textOnly: true, sendable: true },
        { id: 'q2', text: 'Second', textOnly: true, sendable: true },
        { id: 'q3', text: 'Third', textOnly: true, sendable: true },
      ],
    },
  });
  assert.deepEqual(store.activeThread.queuedMessages.map(m => m.id), ['q3', 'q1', 'q2']);

  // Authoritative host push arrives with host order -> clears optimistic state.
  store.receiveUpdate(hostId, {
    thread: {
      sessionId: 's1',
      entries: [{ id: 'e1', kind: 'agent', text: 'Streaming...' }],
      queuePaused: true,
      queuedMessages: [
        { id: 'q3', text: 'Third', textOnly: true, sendable: true },
        { id: 'q2', text: 'Second', textOnly: true, sendable: true },
        { id: 'q1', text: 'First', textOnly: true, sendable: true },
      ],
    },
  });
  hold1.resolve({ moveQueuedResult: { moved: true } });
  assert.equal(await move1, 'moved');
  assert.deepEqual(store.activeThread.queuedMessages.map(m => m.id), ['q3', 'q2', 'q1']);
  assert.equal(store.sessionIssue, '');
  assert.equal(toasts.length, 0);

  // Returning to prior server order [q1, q2, q3] must NEVER resurrect stale optimistic [q3, q1, q2]!
  store.receiveUpdate(hostId, {
    thread: {
      sessionId: 's1',
      entries: [{ id: 'e1', kind: 'agent', text: 'Streaming...' }],
      queuePaused: true,
      queuedMessages: [
        { id: 'q1', text: 'First', textOnly: true, sendable: true },
        { id: 'q2', text: 'Second', textOnly: true, sendable: true },
        { id: 'q3', text: 'Third', textOnly: true, sendable: true },
      ],
    },
  });
  assert.deepEqual(store.activeThread.queuedMessages.map(m => m.id), ['q1', 'q2', 'q3']);

  // Restore [q3, q2, q1] for subsequent moved:false assertions.
  store.receiveUpdate(hostId, {
    thread: {
      sessionId: 's1',
      entries: [],
      queuePaused: true,
      queuedMessages: [
        { id: 'q3', text: 'Third', textOnly: true, sendable: true },
        { id: 'q2', text: 'Second', textOnly: true, sendable: true },
        { id: 'q1', text: 'First', textOnly: true, sendable: true },
      ],
    },
  });

  // 2) moved: false without a host push reverts optimistic order and returns 'unchanged' with no error
  nextReply = async () => ({ moveQueuedResult: { moved: false } });
  const movedFalse = await store.moveQueued(sessionId, 'q1', 'q3');
  assert.equal(movedFalse, 'unchanged');
  assert.deepEqual(store.activeThread.queuedMessages.map(m => m.id), ['q3', 'q2', 'q1']);
  assert.equal(store.sessionIssue, '');
  assert.equal(toasts.length, 0);

  // 2b) Transport/timeout throw reverts optimistic order and returns 'failed' so the UI can notify the user
  nextReply = async () => { throw new Error('request timed out'); };
  const movedFailed = await store.moveQueued(sessionId, 'q1', 'q3');
  assert.equal(movedFailed, 'failed');
  assert.deepEqual(store.activeThread.queuedMessages.map(m => m.id), ['q3', 'q2', 'q1']);

  // 3) moved: false AFTER a newer host push arrived must NOT overwrite the host's newer queue
  const hold3 = gate();
  nextReply = async () => await hold3.promise;
  const move3 = store.moveQueued(sessionId, 'q1', 'q3');
  assert.deepEqual(store.activeThread.queuedMessages.map(m => m.id), ['q1', 'q3', 'q2']);
  // Host popped q3 while move was in flight
  store.receiveUpdate(hostId, {
    thread: {
      sessionId: 's1',
      entries: [],
      queuePaused: false,
      queuedMessages: [
        { id: 'q2', text: 'Second', textOnly: true, sendable: true },
        { id: 'q1', text: 'First', textOnly: true, sendable: true },
      ],
    },
  });
  hold3.resolve({ moveQueuedResult: { moved: false } });
  assert.equal(await move3, 'unchanged');
  assert.deepEqual(store.activeThread.queuedMessages.map(m => m.id), ['q2', 'q1']);
  assert.equal(store.sessionIssue, '');
  assert.equal(toasts.length, 0);

  // 4) Bot chat sessions (store.botSessions) use the same moveQueued path
  const botSessionId = `${hostId}/bot-s1`;
  store.botSessions = [{
    id: botSessionId,
    hostId,
    title: 'Bot chat',
    agentId: 'claude-code',
    projectPath: '/repo/bot',
    phase: 'running',
    origin: 'bot_main',
    updatedAt: 1000,
  }];
  store.activeSessionId = botSessionId;
  store.readySession = botSessionId;
  store.syncSelection();
  store.installThread(botSessionId, {
    sessionId: botSessionId,
    entries: [],
    queuePaused: false,
    queuedMessages: [
      { id: 'b1', text: 'Bot first', textOnly: true, sendable: true },
      { id: 'b2', text: 'Bot second', textOnly: true, sendable: true },
    ],
  });
  nextReply = async () => ({ moveQueuedResult: { moved: true } });
  const botMoved = await store.moveQueued(botSessionId, 'b1', null);
  assert.equal(botMoved, 'moved');
  assert.deepEqual(store.activeThread.queuedMessages.map(m => m.id), ['b2', 'b1']);
  assert.deepEqual(moveCalls[moveCalls.length - 1].params, {
    sessionId: 'bot-s1', itemId: 'b1', beforeItemId: null,
  });

  // 5) Legacy host without queue-reorder capability never calls sessions.moveQueued
  store.activeSessionId = sessionId;
  store.readySession = sessionId;
  store.syncSelection();
  link.queueReorderSupported = false;
  store.showHost({
    id: hostId,
    hostKey: hostId,
    name: 'Studio',
    platform: 'darwin',
    version: '0.2.4',
    route: 'direct',
    addresses: [{ host: '127.0.0.1', port: 9001 }],
  }, 'connected');
  assert.equal(store.hosts.find(h => h.id === hostId)?.queueReorderSupported, false);
  const callsBefore = moveCalls.length;
  assert.equal(await store.moveQueued(sessionId, 'q1', 'q2'), 'unchanged');
  assert.equal(moveCalls.length, callsBefore);
});

test('AppStore.moveQueued serializes back-to-back moves, aborts follow-ups on rejection or host divergence, and avoids mid-flight snap-back', async () => {
  const { store } = queueStoreFixture();
  const hostId = 'host-serial';
  const sessionId = `${hostId}/s1`;
  const live = new LiveSessions(hostId, 'Studio');
  const sent = [];
  const gates = [];

  const link = store.newLink(hostId);
  link.queueReorderSupported = true;
  store.connections.set(hostId, link);
  store.clients.set(hostId, {
    wire: live,
    setConnected() {},
    cancelCalls() {},
    async call(request) {
      if (request.method === 'sessions.moveQueued') {
        sent.push(request.params);
        const g = gate();
        gates.push(g);
        return await g.promise;
      }
      return {};
    },
  });
  store.connected({
    id: hostId,
    hostKey: hostId,
    name: 'Studio',
    platform: 'darwin',
    version: '0.2.5',
    route: 'direct',
    addresses: [{ host: '127.0.0.1', port: 9001 }],
  }, false, 'dev-1');
  store.sessions = [{
    id: sessionId,
    hostId,
    title: 'Queue serial',
    agentId: 'claude-code',
    projectPath: '/repo/app',
    phase: 'running',
    updatedAt: 1000,
  }];
  store.activeSessionId = sessionId;
  store.readySession = sessionId;
  store.syncSelection();

  const makeItems = ids => ids.map(id => ({ id, text: id, textOnly: true, sendable: true }));

  // Path 1: Turn ends and pops q1 while two rapid drags happen -> RPC 2 must NOT run when RPC 1 returns moved:false.
  store.installThread(sessionId, { sessionId, entries: [], queuePaused: false, queuedMessages: makeItems(['q1', 'q2', 'q3', 'q4']) });
  const m1 = store.moveQueued(sessionId, 'q4', 'q1');
  const m2 = store.moveQueued(sessionId, 'q2', 'q4');
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { sessionId: 's1', itemId: 'q4', beforeItemId: 'q1' });
  assert.deepEqual(store.activeThread.queuedMessages.map(m => m.id), ['q2', 'q4', 'q1', 'q3']);

  // Host popped q1 before RPC 1 arrived -> RPC 1 returns moved:false.
  store.receiveUpdate(hostId, { thread: { sessionId: 's1', entries: [], queuePaused: false, queuedMessages: makeItems(['q2', 'q3', 'q4']) } });
  gates[0].resolve({ moveQueuedResult: { moved: false } });
  assert.equal(await m1, 'unchanged');
  assert.equal(await m2, 'unchanged');
  assert.equal(sent.length, 1);
  assert.deepEqual(store.activeThread.queuedMessages.map(m => m.id), ['q2', 'q3', 'q4']);

  // Path 2: Move 1 rejected by sendNext/steering + rapid Move 2 -> RPC 2 never fires.
  sent.length = 0;
  gates.length = 0;
  store.receiveUpdate(hostId, { thread: { sessionId: 's1', entries: [], queuePaused: false, queuedMessages: makeItems(['q1', 'q2', 'q3', 'q4']) } });
  const r1 = store.moveQueued(sessionId, 'q2', 'q1');
  const r2 = store.moveQueued(sessionId, 'q4', 'q2');
  assert.equal(sent.length, 1);
  gates[0].resolve({ moveQueuedResult: { moved: false } });
  assert.equal(await r1, 'unchanged');
  assert.equal(await r2, 'unchanged');
  assert.equal(sent.length, 1);
  assert.deepEqual(store.activeThread.queuedMessages.map(m => m.id), ['q1', 'q2', 'q3', 'q4']);

  // Path 3: Both rapid moves succeed -> serialized, zero mid-flight snap-back on Move 1 host push.
  sent.length = 0;
  gates.length = 0;
  store.receiveUpdate(hostId, { thread: { sessionId: 's1', entries: [], queuePaused: true, queuedMessages: makeItems(['q1', 'q2', 'q3']) } });
  const s1 = store.moveQueued(sessionId, 'q3', 'q1');
  const s2 = store.moveQueued(sessionId, 'q2', 'q3');
  assert.equal(sent.length, 1);
  assert.deepEqual(store.activeThread.queuedMessages.map(m => m.id), ['q2', 'q3', 'q1']);

  // Move 1's host push [q3, q1, q2] arrives while Move 2 is still queued -> displayed list stays [q2, q3, q1].
  store.receiveUpdate(hostId, { thread: { sessionId: 's1', entries: [], queuePaused: true, queuedMessages: makeItems(['q3', 'q1', 'q2']) } });
  assert.deepEqual(store.activeThread.queuedMessages.map(m => m.id), ['q2', 'q3', 'q1']);

  // Move 1 settles -> Move 2 now dispatches RPC 2.
  gates[0].resolve({ moveQueuedResult: { moved: true } });
  assert.equal(await s1, 'moved');
  for (let i = 0; i < 10 && sent.length < 2; i++) {
    await Promise.resolve();
  }
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], { sessionId: 's1', itemId: 'q2', beforeItemId: 'q3' });
  store.receiveUpdate(hostId, { thread: { sessionId: 's1', entries: [], queuePaused: true, queuedMessages: makeItems(['q2', 'q3', 'q1']) } });
  gates[1].resolve({ moveQueuedResult: { moved: true } });
  assert.equal(await s2, 'moved');
  assert.deepEqual(store.activeThread.queuedMessages.map(m => m.id), ['q2', 'q3', 'q1']);

  // Returning to original order [q1, q2, q3] later must NEVER resurrect stale optimistic state.
  store.receiveUpdate(hostId, { thread: { sessionId: 's1', entries: [], queuePaused: true, queuedMessages: makeItems(['q1', 'q2', 'q3']) } });
  assert.deepEqual(store.activeThread.queuedMessages.map(m => m.id), ['q1', 'q2', 'q3']);

  // Path 4: Host diverges externally right between Move 1 settling and Move 2 sending -> Move 2 aborts.
  sent.length = 0;
  gates.length = 0;
  store.receiveUpdate(hostId, { thread: { sessionId: 's1', entries: [], queuePaused: false, queuedMessages: makeItems(['q1', 'q2', 'q3', 'q4']) } });
  const d1 = store.moveQueued(sessionId, 'q4', 'q2');
  const d2 = store.moveQueued(sessionId, 'q3', 'q4');
  assert.equal(sent.length, 1);
  // Turn ends and pops q1 unexpectedly before d1 settles.
  store.receiveUpdate(hostId, { thread: { sessionId: 's1', entries: [], queuePaused: false, queuedMessages: makeItems(['q4', 'q2', 'q3']) } });
  gates[0].resolve({ moveQueuedResult: { moved: true } });
  assert.equal(await d1, 'moved');
  assert.equal(await d2, 'unchanged');
  assert.equal(sent.length, 1);
  assert.deepEqual(store.activeThread.queuedMessages.map(m => m.id), ['q4', 'q2', 'q3']);
});

test('YuyuQueueText holds Yuyu-only queue reorder strings without importing @yuyu/kit', () => {
  const src = read('yuyu/YuyuQueueText.ts');
  assert.doesNotMatch(src, /@yuyu\/kit/);

  const zh = yuyuQueueStrings('zh-CN');
  assert.equal(zh.moveUp, '上移');
  assert.equal(zh.moveDown, '下移');
  assert.equal(zh.moveToFront, '移到最前');
  assert.equal(zh.moveFailed, '没能调整顺序，请重试。');
  assert.equal(zh.reorderRowAccessibilityHint, '可通过更多菜单调整顺序');
  assert.equal(formatQueueMovedAnnouncement('zh-CN', 2), '已移到第 2 条');

  const en = yuyuQueueStrings('en');
  assert.equal(en.moveUp, 'Move up');
  assert.equal(en.moveDown, 'Move down');
  assert.equal(en.moveToFront, 'Move to front');
  assert.equal(en.moveFailed, "Couldn't move the message. Try again.");
  assert.equal(en.reorderRowAccessibilityHint, 'Use More menu to reorder');
  assert.equal(formatQueueMovedAnnouncement('en', 2), 'Moved to position 2');
});

test('ComposerQueue, ComposerBar, SessionDetailPage, and BotChatPage wire drag reorder, menu actions, accessibility, and reduceMotion', () => {
  const queueSrc = read('components/ComposerQueue.ets');
  const barSrc = read('components/ComposerBar.ets');
  const detailSrc = read('pages/SessionDetailPage.ets');
  const botChatSrc = read('pages/BotChatPage.ets');

  assert.match(queueSrc, /List\(\{\s*space:\s*5\s*\}\)/);
  assert.match(queueSrc, /\.onMove\(\s*\(from:\s*number,\s*to:\s*number\):\s*void\s*=>/);
  assert.match(queueSrc, /onLongPress:\s*\(index:\s*number\):\s*void\s*=>/);
  assert.match(queueSrc, /onDragStart:\s*\(index:\s*number\):\s*void\s*=>/);
  assert.match(queueSrc, /onMoveThrough:\s*\(from:\s*number,\s*to:\s*number\):\s*void\s*=>/);
  assert.match(queueSrc, /onDrop:\s*\(_index:\s*number\):\s*void\s*=>/);
  assert.match(queueSrc, /@Watch\('onSessionChanged'\)\s+sessionId:\s*string/);
  assert.match(queueSrc, /@Watch\('onQueuedStateChanged'\)/);
  assert.match(queueSrc, /reconcileQueueDrag/);
  assert.match(queueSrc, /commitQueueDrag/);
  assert.match(queueSrc, /partitionQueueForSending/);
  assert.match(queueSrc, /isQueueRowDraggable/);
  assert.match(queueSrc, /isHorizontalLeftSwipe/);
  assert.match(queueSrc, /shouldCancelLeftSwipe/);
  assert.match(queueSrc, /DragGripHandle/);
  assert.match(queueSrc, /StaticClockLead/);
  assert.match(queueSrc, /\.padding\(\{\s*left:\s*6,\s*right:\s*4,\s*top:\s*4,\s*bottom:\s*4\s*\}\)/);
  assert.doesNotMatch(queueSrc, /left:\s*this\.canReorder\(\)\s*\?\s*6\s*:\s*11/);
  assert.match(queueSrc, /\.accessibilityLevel\('no-hide-descendants'\)/);
  assert.doesNotMatch(queueSrc, /\.accessibilityText\(yuyuQueueStrings\(this\.language\)\.reorderHandle\)/);
  assert.doesNotMatch(queueSrc, /\.accessibilityDescription\([^)]*reorderHandle/);
  assert.match(queueSrc, /reorderRowAccessibilityHint/);
  assert.match(queueSrc, /requestFocusForAccessibility/);
  assert.match(queueSrc, /announceForAccessibilityNotInterrupt/);
  assert.match(queueSrc, /showAppToast\(yuyuQueueStrings\(this\.language\)\.moveFailed/);
  assert.match(queueSrc, /QUEUE_REORDER_HINT_SEEN_KEY/);
  assert.match(queueSrc, /!this\.reorderHintSeen/);
  assert.match(queueSrc, /if \(this\.reduceMotion\)/);
  assert.match(queueSrc, /\.onItemDragStart\(/);
  assert.match(queueSrc, /\.onItemDrop\(/);
  assert.match(queueSrc, /vibrator\.startVibration/);
  assert.match(queueSrc, /haptic\.effect\.sharp/);
  assert.match(queueSrc, /haptic\.effect\.soft/);
  assert.match(queueSrc, /flashMovedRow/);
  assert.match(queueSrc, /highlightedItemId/);
  assert.match(queueSrc, /minHeight:\s*44/);
  assert.match(queueSrc, /responseRegion/);
  assert.match(queueSrc, /yuyuQueueStrings\(this\.language\)\.moveUp/);
  assert.match(queueSrc, /yuyuQueueStrings\(this\.language\)\.moveDown/);
  assert.match(queueSrc, /yuyuQueueStrings\(this\.language\)\.moveToFront/);
  assert.match(queueSrc, /announceForAccessibility/);
  assert.match(queueSrc, /formatQueueMovedAnnouncement/);
  assert.match(queueSrc, /canReorderQueuedMessages/);

  assert.match(barSrc, /sessionId:\s*this\.session\.id/);
  assert.match(barSrc, /queueReorderSupported:\s*this\.queueReorderSupported/);
  assert.match(barSrc, /reduceMotion:\s*this\.reduceMotion/);
  assert.match(barSrc, /onMoveQueued:\s*this\.onMoveQueued/);

  assert.match(detailSrc, /queueReorderSupported:\s*this\.supportsQueueReorderNow\(\)/);
  assert.match(detailSrc, /this\.store\.moveQueued\(this\.sessionId,\s*itemId,\s*beforeItemId\)/);
  assert.match(botChatSrc, /SessionDetailPage\(/);
});

test('DemoHostResponder mutates demo session queue on sessions.moveQueued and emits session.patches', () => {
  const responder = new DemoHostResponder(DEMO_MAC_HOST_ID);
  // Empty queue -> moved:false and no push
  const emptyReply = JSON.parse(responder.handle(JSON.stringify({
    id: 1,
    method: 'sessions.moveQueued',
    params: { sessionId: DEMO_HERO_SESSION_RAW_ID, itemId: 'missing', beforeItemId: null },
  })));
  assert.deepEqual(emptyReply.result, { moved: false });
  assert.equal(responder.drainPushEvents().length, 0);

  // Queue two items and reorder them
  const q1 = JSON.parse(responder.handle(JSON.stringify({
    id: 2,
    method: 'sessions.queue',
    params: { sessionId: DEMO_HERO_SESSION_RAW_ID, text: 'First demo' },
  }))).result.id;
  const q2 = JSON.parse(responder.handle(JSON.stringify({
    id: 3,
    method: 'sessions.queue',
    params: { sessionId: DEMO_HERO_SESSION_RAW_ID, text: 'Second demo' },
  }))).result.id;
  responder.drainPushEvents();

  const moveReply = JSON.parse(responder.handle(JSON.stringify({
    id: 4,
    method: 'sessions.moveQueued',
    params: { sessionId: DEMO_HERO_SESSION_RAW_ID, itemId: q2, beforeItemId: q1 },
  })));
  assert.deepEqual(moveReply.result, { moved: true });

  const pushes = responder.drainPushEvents().map(raw => JSON.parse(raw));
  assert.equal(pushes.length, 1);
  assert.deepEqual(
    pushes[0].event.batch.patches[0].changes.queue.map(i => i.id),
    [q2, q1],
  );

  // Subsequent snapshot preserves the reordered demo queue
  const snap = JSON.parse(responder.handle(JSON.stringify({
    id: 5,
    method: 'sessions.snapshot',
    params: { sessionId: DEMO_HERO_SESSION_RAW_ID },
  }))).result;
  assert.deepEqual(snap.session.queue.map(i => i.id), [q2, q1]);
});
