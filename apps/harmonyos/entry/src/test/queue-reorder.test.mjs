import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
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
    static async loadPairedHosts() { return []; }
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
    HostCallError,
    LiveHost,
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
  assert.equal(await move1, true);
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

  // 2) moved: false without a host push reverts optimistic order and raises no error
  nextReply = async () => ({ moveQueuedResult: { moved: false } });
  const movedFalse = await store.moveQueued(sessionId, 'q1', 'q3');
  assert.equal(movedFalse, false);
  assert.deepEqual(store.activeThread.queuedMessages.map(m => m.id), ['q3', 'q2', 'q1']);
  assert.equal(store.sessionIssue, '');
  assert.equal(toasts.length, 0);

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
  assert.equal(await move3, false);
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
  assert.equal(botMoved, true);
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
  assert.equal(await store.moveQueued(sessionId, 'q1', 'q2'), false);
  assert.equal(moveCalls.length, callsBefore);
});

test('YuyuQueueText holds Yuyu-only queue reorder strings without importing @yuyu/kit', () => {
  const src = read('yuyu/YuyuQueueText.ts');
  assert.doesNotMatch(src, /@yuyu\/kit/);

  const zh = yuyuQueueStrings('zh-CN');
  assert.equal(zh.moveUp, '上移');
  assert.equal(zh.moveDown, '下移');
  assert.equal(zh.moveToFront, '移到最前');
  assert.equal(formatQueueMovedAnnouncement('zh-CN', 2), '已移到第 2 条');

  const en = yuyuQueueStrings('en');
  assert.equal(en.moveUp, 'Move up');
  assert.equal(en.moveDown, 'Move down');
  assert.equal(en.moveToFront, 'Move to front');
  assert.equal(formatQueueMovedAnnouncement('en', 2), 'Moved to position 2');
});

test('ComposerQueue, ComposerBar, SessionDetailPage, and BotChatPage wire drag reorder, menu actions, and announcements', () => {
  const queueSrc = read('components/ComposerQueue.ets');
  const barSrc = read('components/ComposerBar.ets');
  const detailSrc = read('pages/SessionDetailPage.ets');
  const botChatSrc = read('pages/BotChatPage.ets');

  assert.match(queueSrc, /List\(\{\s*space:\s*5\s*\}\)/);
  assert.match(queueSrc, /\.onMove\(\s*\(from:\s*number,\s*to:\s*number\):\s*void\s*=>/);
  assert.match(queueSrc, /onDragStart:\s*\(index:\s*number\):\s*void\s*=>/);
  assert.match(queueSrc, /onMoveThrough:\s*\(from:\s*number,\s*to:\s*number\):\s*void\s*=>/);
  assert.match(queueSrc, /onDrop:\s*\(_index:\s*number\):\s*void\s*=>/);
  assert.match(queueSrc, /@Watch\('onQueuedStateChanged'\)/);
  assert.match(queueSrc, /reconcileQueueDrag/);
  assert.match(queueSrc, /commitQueueDrag/);
  assert.match(queueSrc, /DragGripHandle/);
  assert.match(queueSrc, /vibrator\.startVibration/);
  assert.match(queueSrc, /haptic\.effect\.sharp/);
  assert.match(queueSrc, /haptic\.effect\.soft/);
  assert.match(queueSrc, /flashMovedRow/);
  assert.match(queueSrc, /highlightedItemId/);
  assert.match(queueSrc, /reduceMotion/);
  assert.match(queueSrc, /minHeight:\s*44/);
  assert.match(queueSrc, /responseRegion/);
  assert.match(queueSrc, /yuyuQueueStrings\(this\.language\)\.moveUp/);
  assert.match(queueSrc, /yuyuQueueStrings\(this\.language\)\.moveDown/);
  assert.match(queueSrc, /yuyuQueueStrings\(this\.language\)\.moveToFront/);
  assert.match(queueSrc, /announceForAccessibility/);
  assert.match(queueSrc, /formatQueueMovedAnnouncement/);
  assert.match(queueSrc, /canReorderQueuedMessages/);

  assert.match(barSrc, /queueReorderSupported:\s*this\.queueReorderSupported/);
  assert.match(barSrc, /reduceMotion:\s*this\.reduceMotion/);
  assert.match(barSrc, /onMoveQueued:\s*this\.onMoveQueued/);

  assert.match(detailSrc, /queueReorderSupported:\s*this\.supportsQueueReorderNow\(\)/);
  assert.match(detailSrc, /this\.store\.moveQueued\(this\.sessionId,\s*itemId,\s*beforeItemId\)/);
  assert.match(botChatSrc, /SessionDetailPage\(/);
});
