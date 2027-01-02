import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as model from '../main/ets/yuyu/parity/YuyuNeedModel.ts';
import * as words from '../main/ets/yuyu/parity/YuyuNeedText.ts';
import * as team from '../main/ets/yuyu/YuyuTeamViewText.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';
import { homeWaitingCount } from '../main/ets/yuyu/YuyuWaitingText.ts';
import { shellMarks } from '../main/ets/yuyu/parity/YuyuShellModel.ts';
import { botWorkAskedInChats } from '../main/ets/state/RequestStore.ts';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeItem(overrides = {}) {
  return {
    id: 'item-1',
    sessionId: 's-1',
    sender: { kind: 'bot', id: 'bot-1' },
    agentId: 'claude-code',
    agentName: 'Claude Code',
    botId: 'bot-1',
    kind: 'report',
    renderKind: 'card',
    title: 'Initial title',
    taskTitle: 'Task Alpha',
    createdAt: 1700000001000,
    updatedAt: 1700000002000,
    unread: true,
    laterAt: undefined,
    status: 'open',
    options: [{ id: 'opt-1', label: 'OK' }],
    done: undefined,
    notDone: undefined,
    sessionArchived: false,
    wasArchived: false,
    autoArchiveSummary: false,
    ...overrides,
  };
}

function makeThread(overrides = {}) {
  const latest = makeItem();
  const earlier = makeItem({
    id: 'item-0',
    title: 'Earlier title',
    createdAt: 1700000000000,
    updatedAt: 1700000000500,
    unread: false,
    status: 'done',
    done: { answer: 'ok', at: 1700000000600, label: 'Done' },
    options: [],
  });
  return {
    id: 'h1:bot:bot-1',
    hostId: 'h1',
    sender: { kind: 'bot', id: 'bot-1' },
    latest,
    earlier: [earlier],
    allItems: [latest, earlier],
    isMuted: false,
    supportsSenderActions: true,
    hasWaitingHandOff: false,
    waitingHandOff: undefined,
    hasUnread: true,
    isUnreadFailure: false,
    sortTimestamp: 1700000001000,
    ...overrides,
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

// One dedicated test per field read by display, selection, click, or sender actions.
const FIELD_MUTATIONS = [
  ['thread.id', (t) => { t.id = 'h1:bot:bot-2'; }],
  ['thread.hostId', (t) => { t.hostId = 'h2'; }],
  ['thread.sender.kind', (t) => { t.sender.kind = 'session'; }],
  ['thread.sender.id', (t) => { t.sender.id = 'bot-99'; }],
  ['thread.latest.id', (t) => { t.latest.id = 'item-latest-2'; }],
  ['thread.isMuted', (t) => { t.isMuted = true; }],
  ['thread.supportsSenderActions', (t) => { t.supportsSenderActions = false; }],
  ['thread.hasWaitingHandOff', (t) => { t.hasWaitingHandOff = true; }],
  ['thread.waitingHandOff.id', (t) => { t.waitingHandOff = makeItem({ id: 'ho-1', kind: 'hand_off' }); }],
  ['thread.hasUnread', (t) => { t.hasUnread = false; }],
  ['thread.isUnreadFailure', (t) => { t.isUnreadFailure = true; }],
  ['thread.sortTimestamp', (t) => { t.sortTimestamp += 1; }],
  ['allItems length (added item)', (t) => { t.allItems.push(makeItem({ id: 'item-extra' })); }],
  ['allItems[0].id', (t) => { t.allItems[0].id = 'item-1-renamed'; }],
  ['allItems[0].unread', (t) => { t.allItems[0].unread = false; }],
  ['allItems[0].createdAt', (t) => { t.allItems[0].createdAt += 1000; }],
  ['allItems[0].updatedAt', (t) => { t.allItems[0].updatedAt += 1000; }],
  ['allItems[0].kind', (t) => { t.allItems[0].kind = 'failed'; }],
  ['allItems[0].status', (t) => { t.allItems[0].status = 'done'; }],
  ['allItems[0].done (unset -> set)', (t) => { t.allItems[0].done = { answer: 'yes', at: 1700000003000, label: 'Approved' }; }],
  ['allItems[1].done.at', (t) => { t.allItems[1].done.at += 500; }],
  ['allItems[1].done.answer', (t) => { t.allItems[1].done.answer = 'changed'; }],
  ['allItems[1].done.label', (t) => { t.allItems[1].done.label = 'Updated label'; }],
  ['allItems[0].laterAt', (t) => { t.allItems[0].laterAt = 1700009999000; }],
  ['allItems[0].options.length', (t) => { t.allItems[0].options = []; }],
  ['allItems[0].title', (t) => { t.allItems[0].title = 'Changed title'; }],
  ['allItems[0].sessionId', (t) => { t.allItems[0].sessionId = 's-2'; }],
  ['allItems[0].taskTitle', (t) => { t.allItems[0].taskTitle = 'Task Beta'; }],
  ['allItems[0].agentName', (t) => { t.allItems[0].agentName = 'Codex'; }],
  ['allItems[0].agentId', (t) => { t.allItems[0].agentId = 'codex'; }],
  ['allItems[0].botId', (t) => { t.allItems[0].botId = 'bot-2'; }],
  ['allItems[0].notDone', (t) => { t.allItems[0].notDone = 'still waiting'; }],
  ['allItems[0].sessionArchived', (t) => { t.allItems[0].sessionArchived = true; }],
  ['allItems[0].wasArchived', (t) => { t.allItems[0].wasArchived = true; }],
  ['allItems[0].autoArchiveSummary', (t) => { t.allItems[0].autoArchiveSummary = true; }],
  ['allItems[1].unread (earlier item)', (t) => { t.allItems[1].unread = true; }],
];

for (const [field, mutate] of FIELD_MUTATIONS) {
  test(`inboxThreadRevision changes when ${field} changes`, () => {
    const base = makeThread();
    const mutated = clone(base);
    mutate(mutated);
    const revBase = model.inboxThreadRevision(base);
    const revMutated = model.inboxThreadRevision(mutated);
    assert.notEqual(revMutated, revBase, `revision must change when ${field} changes`);
  });
}

test('sameNeedView matches legacy JSON.stringify equality across 500 seeded random view pairs', () => {
  const rng = mulberry32(0x5eed0004);
  // Verbatim legacy equality oracle (strip non-compared NeedItem/thread payloads which are encoded in revision).
  const legacyEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  const makeView = () => {
    const unreadHosts = rng() < 0.5 ? ['h1'] : ['h1', 'h2'];
    const notes = Array.from({ length: Math.floor(rng() * 3) }, (_, i) => ({
      host: { id: `h${i}`, name: `Host ${i}`, online: rng() < 0.5, loaded: rng() < 0.5 },
      state: ['offline', 'failed', 'reading'][Math.floor(rng() * 3)],
    }));
    const teams = Array.from({ length: Math.floor(rng() * 3) }, (_, i) => ({
      teamId: `t${i}`, requestId: `r${i}`, kind: rng() < 0.5 ? 'computer' : 'phone',
      person: `User ${i}`, isMine: rng() < 0.5, title: `Title ${i}`, detail: `Detail ${i}`, askedAt: 1000 + i,
    }));
    const makeReview = (kind, i) => ({
      hostId: `h${i % 2}`, key: `${kind}-${i}`, kind, title: `Row ${i}`, detail: `Sub ${i}`,
      at: 2000 + i, revision: `rev-${i}`, unread: rng() < 0.5,
      messageId: kind === 'message' ? `m-${i}` : undefined,
      status: rng() < 0.5 ? 'Waiting' : '',
      danger: rng() < 0.3,
    });
    const waiting = Array.from({ length: Math.floor(rng() * 4) }, (_, i) => makeReview('blocking', i));
    const messages = Array.from({ length: 1 + Math.floor(rng() * 4) }, (_, i) => makeReview('message', i));
    return {
      teams, waiting, messages, unreadHosts, notes,
      empty: notes.length === 0 && teams.length === 0 && waiting.length === 0 && messages.length === 0,
    };
  };

  let equalCount = 0;
  let diffCount = 0;
  for (let trial = 0; trial < 500; trial++) {
    const a = makeView();
    const b = clone(a);
    const shouldMutate = rng() < 0.7;
    if (shouldMutate) {
      const bucket = Math.floor(rng() * 7);
      if (bucket === 0) b.empty = !b.empty;
      else if (bucket === 1) {
        if (rng() < 0.5) b.unreadHosts.push('h9');
        else b.unreadHosts[0] = 'h-diff';
      } else if (bucket === 2 && b.notes.length > 0) {
        const f = Math.floor(rng() * 5);
        if (f === 0) b.notes[0].state = b.notes[0].state === 'offline' ? 'failed' : 'offline';
        else if (f === 1) b.notes[0].host.id = 'h-changed';
        else if (f === 2) b.notes[0].host.name = 'Changed';
        else if (f === 3) b.notes[0].host.online = !b.notes[0].host.online;
        else b.notes[0].host.loaded = !b.notes[0].host.loaded;
      } else if (bucket === 3 && b.teams.length > 0) {
        const keys = ['teamId', 'requestId', 'kind', 'person', 'isMine', 'title', 'detail', 'askedAt'];
        const k = keys[Math.floor(rng() * keys.length)];
        if (k === 'isMine') b.teams[0][k] = !b.teams[0][k];
        else if (k === 'askedAt') b.teams[0][k] += 1;
        else if (k === 'kind') b.teams[0][k] = b.teams[0][k] === 'phone' ? 'computer' : 'phone';
        else b.teams[0][k] += '!';
      } else if (bucket === 4 && b.waiting.length > 0) {
        const keys = ['hostId', 'key', 'kind', 'title', 'detail', 'at', 'revision', 'unread', 'status', 'danger'];
        const k = keys[Math.floor(rng() * keys.length)];
        if (k === 'unread' || k === 'danger') b.waiting[0][k] = !b.waiting[0][k];
        else if (k === 'at') b.waiting[0][k] += 1;
        else b.waiting[0][k] = String(b.waiting[0][k]) + '!';
      } else if (bucket === 5 && b.messages.length > 0) {
        const keys = ['hostId', 'key', 'title', 'detail', 'at', 'revision', 'unread', 'messageId', 'status', 'danger'];
        const k = keys[Math.floor(rng() * keys.length)];
        if (k === 'unread' || k === 'danger') b.messages[0][k] = !b.messages[0][k];
        else if (k === 'at') b.messages[0][k] += 1;
        else b.messages[0][k] = String(b.messages[0][k]) + '!';
      } else {
        b.messages.pop();
      }
    }

    const expected = legacyEqual(a, b);
    const actual = model.sameNeedView(a, b);
    assert.equal(actual, expected, `trial ${trial}: sameNeedView=${actual} != legacy=${expected}`);
    if (expected) equalCount++;
    else diffCount++;
  }
  assert.ok(equalCount > 100);
  assert.ok(diffCount > 250);
});

const scope = {
  ownAnswers: new kit.OwnAnswers(),
  ...kit, ...model, ...words, ...team, botWorkAskedInChats, partsWords, homeWaitingCount,
  scaledFont: (n) => n,
  ...load('theme/Metrics.ets', { LengthMetrics: { vp: (n) => n } }),
};
for (const path of ['theme/Strings', 'theme/OverviewStrings', 'theme/ProjectStrings', 'theme/RequestStrings',
  'theme/SessionStrings', 'theme/BotStrings', 'theme/BotV2Strings', 'theme/RoutineStrings', 'theme/WorkflowStrings',
  'components/RequestCopy', 'components/OverviewReviewTypes']) {
  Object.assign(scope, load(path + '.ets', scope));
}
scope.TEAM_INSTANCES = true;
Object.assign(scope, load('components/TeamOverviewParts.ets', scope));
const { LIGHT_PALETTE } = load('theme/Palette.ets', scope);
const { YuyuNeedPage } = load('yuyu/parity/YuyuNeedPage.ets', scope);

test('hidden YuyuNeedPage skips recomputation, catches up on becoming visible, and keeps outside badges live', () => {
  let inboxCalls = 0;
  let needCalls = 0;
  const hosts = [{ id: 'a', name: 'Computer A', online: true, loaded: true }];
  const initialMsg = makeItem({ id: 'm1', title: 'Initial reminder', unread: false });
  const waitingHandOff = makeItem({ id: 'm2', kind: 'hand_off', status: 'open', title: 'Needs handoff', unread: true, createdAt: 1700000005000 });
  const store = {
    hosts, selectedHostId: null, isHostConnected: () => true, hostsUnread: false, unreadableHostIds: [],
    onPhoneClock: (_hostId, at) => at,
    agentInboxState: kit.applyAgentInboxList(kit.createEmptyAgentInboxState(), 'a', [initialMsg], []),
    pendingAsksBySession: {}, overviewResolvedRecords: [], overviewDeferredAt: {},
    bots: [], botSessions: [], botRequests: [],
    findSession: () => undefined,
    botById: () => undefined,
    overviewResolutionScope: (id) => id,
    sessions: [], tasks: [], routines: [],
    globalNeedItems: () => { needCalls++; return []; },
    pendingBotDeliveries: () => [],
    inboxThreads: () => {
      inboxCalls++;
      return kit.inboxSenderThreads(
        Object.values(store.agentInboxState.byKey),
        store.agentInboxState.mutedByHost,
      );
    },
  };

  const page = open(YuyuNeedPage, { store, palette: LIGHT_PALETTE, pageVisible: true });
  assert.match(textOn(page), /Initial reminder/);
  assert.equal(page.view.messages.length, 1);
  assert.equal(page.view.messages[0].title, 'Initial reminder');
  assert.equal(inboxCalls, 1);
  assert.equal(needCalls, 1);

  // Hide page: store updates must not trigger read()/inboxThreads()/globalNeedItems() inside YuyuNeedPage.
  page.pageVisible = false;
  textOn(page);
  store.agentInboxState = kit.applyAgentInboxEvent(store.agentInboxState, 'a', { item: waitingHandOff });
  textOn(page);
  page.update();
  page.update();
  assert.equal(inboxCalls, 1, 'hidden page must not recompute inboxThreads');
  assert.equal(needCalls, 1, 'hidden page must not recompute globalNeedItems');
  assert.equal(page.view.messages[0].title, 'Initial reminder');

  // Outside badges (shellMarks & inboxTabDot) stay live while YuyuNeedPage is hidden.
  const dotWhileHidden = kit.inboxTabDot(kit.inboxSenderThreads(
    Object.values(store.agentInboxState.byKey),
    store.agentInboxState.mutedByHost,
  ));
  assert.equal(dotWhileHidden, 'waiting');
  const marksWhileHidden = shellMarks([{ id: 'req-1', hostId: 'a', hostOnline: true }], [], []);
  assert.equal(marksWhileHidden[1], 'waiting');

  // Becoming visible catches up immediately via @Watch('visibilityChanged').
  page.pageVisible = true;
  assert.match(textOn(page), /Needs handoff/);
  assert.equal(inboxCalls, 2);
  assert.equal(needCalls, 2);
  assert.equal(page.view.messages[0].title, 'Needs handoff');

  // Hide and show again with no intervening changes -> no wasted recompute.
  page.pageVisible = false;
  textOn(page);
  page.pageVisible = true;
  textOn(page);
  assert.equal(inboxCalls, 2);
  assert.equal(needCalls, 2);
});

test('inboxThreadRevision handles sparse items with undefined taskTitle or optional fields', () => {
  const base = makeThread();
  const sparseItem = {
    id: 'm1',
    sessionId: 's1',
    status: 'open',
    title: 'Summary',
    createdAt: 1,
    updatedAt: 1,
  };
  const sparseThread = { ...base, latest: sparseItem, allItems: [sparseItem] };
  const rev1 = model.inboxThreadRevision(sparseThread);
  assert.equal(typeof rev1, 'string');
  assert.ok(rev1.length > 0);
  const rev2 = model.inboxThreadRevision({ ...sparseThread, allItems: [{ ...sparseItem, taskTitle: '' }] });
  assert.notEqual(rev1, rev2);
});

test('inboxThreadRevision tracks done.answer reply option/text and outcome', () => {
  const base = makeThread();
  const withReply = (reply, outcome) => {
    const item = { ...base.latest, done: { at: 99, answer: reply, label: 'Sent', outcome } };
    return model.inboxThreadRevision({ ...base, latest: item, allItems: [item] });
  };
  const r1 = withReply({ option: 'a', text: 'go' }, 'ok');
  const r2 = withReply({ option: 'b', text: 'go' }, 'ok');
  const r3 = withReply({ option: 'a', text: 'stop' }, 'ok');
  const r4 = withReply({ option: 'a', text: 'go' }, 'failed');
  const r5 = withReply('approve', 'ok');
  assert.notEqual(r1, r2);
  assert.notEqual(r1, r3);
  assert.notEqual(r1, r4);
  assert.notEqual(r1, r5);
});


const routeSecurityLock = { lockCount: 0, snapshot: () => ({ locked: false }) };
const { YuyuNeedRoute } = load('yuyu/parity/YuyuNeedRoute.ets', {
  ...scope,
  YuyuNeedPage,
  YuyuInboxDetailPage: () => {},
  TaskDock: () => {},
  HostCallError: class extends Error {},
  accountSession: { sessionGeneration: 1 },
  accountScopeKey: () => 'test-scope',
  securityLock: routeSecurityLock,
  emptySecuritySnapshot: routeSecurityLock.snapshot,
  resolveThreadRefBotChat: () => undefined,
  withSessionChanges: (base, patch) => ({ ...base, ...patch }),
});

function reorderKeys(obj) {
  const out = {};
  const keys = Object.keys(obj).reverse();
  for (const k of keys) out[k] = obj[k];
  return out;
}

test('YuyuNeedRoute.threadAction compares by inboxThreadRevision so key-order and non-revision diffs still execute all actions while revision diffs block', async (t) => {
  const recorded = [];
  const baseItem = makeItem({
    id: 'm-act',
    unread: true,
    context: 'initial context',
    facts: [{ label: 'Branch', value: 'main' }],
  });
  let liveThread = makeThread({
    id: 'a/bot/bot-1',
    hostId: 'a',
    latest: baseItem,
    allItems: [baseItem],
    supportsSenderActions: true,
    isMuted: false,
    hasUnread: true,
  });

  const store = {
    hosts: [{ id: 'a', name: 'Computer A', online: true, loaded: true }],
    selectedHostId: null,
    hostsUnread: false,
    unreadableHostIds: [],
    workflowOwner: () => 'me',
    hostConnectionGeneration: () => 1,
    hostPairingKey: () => 'pair-a',
    isHostConnected: () => true,
    onHostConnectionChange: () => () => {},
    onPhoneClock: (_hostId, at) => at,
    requestsCameUp: () => {},
    showToast: () => {},
    findSession: () => undefined,
    botById: () => undefined,
    overviewResolutionScope: (id) => id,
    agentInboxState: { byKey: {}, loadedHosts: { a: true }, mutedByHost: new Map() },
    pendingAsksBySession: {},
    overviewResolvedRecords: [],
    overviewDeferredAt: {},
    bots: [],
    botSessions: [],
    botRequests: [],
    sessions: [],
    tasks: [],
    routines: [],
    globalNeedItems: () => [],
    pendingBotDeliveries: () => [],
    readingPendingAsks: () => false,
    inboxThreads: () => [liveThread],
    markInboxThread: async (thread, unread) => {
      recorded.push(['mark', thread.id, unread]);
      return true;
    },
    changeInboxSender: async (thread, action) => {
      recorded.push(['sender', thread.id, action]);
      return true;
    },
    removeInboxSender: async (thread) => {
      recorded.push(['remove', thread.id]);
      return async () => true;
    },
  };

  const route = open(YuyuNeedRoute, {
    store,
    palette: LIGHT_PALETTE,
    pageVisible: true,
    foreground: true,
  });
  t.after(() => route.aboutToDisappear());

  const actions = ['read', 'unread', 'mute', 'unmute', 'remove'];

  // Case A: identical content but reversed property key order (JSON.stringify differs, revision matches).
  const reorderedItem = reorderKeys(baseItem);
  const reorderedThread = reorderKeys({
    ...liveThread,
    latest: reorderedItem,
    allItems: [reorderedItem],
  });
  assert.notEqual(JSON.stringify(liveThread), JSON.stringify(reorderedThread));
  assert.equal(model.inboxThreadRevision(liveThread), model.inboxThreadRevision(reorderedThread));

  for (const action of actions) {
    await route.threadAction(reorderedThread, action);
  }
  assert.deepEqual(recorded, [
    ['mark', 'a/bot/bot-1', false],
    ['mark', 'a/bot/bot-1', true],
    ['sender', 'a/bot/bot-1', 'mute'],
    ['sender', 'a/bot/bot-1', 'unmute'],
    ['remove', 'a/bot/bot-1'],
  ]);

  // Case B: a field NOT included in inboxThreadRevision changed (context, facts, link, finished).
  recorded.length = 0;
  const nonRevItem = {
    ...baseItem,
    context: 'updated body context at same updatedAt',
    facts: [{ label: 'Branch', value: 'feat/other' }],
    link: { label: 'Logs', url: 'https://example.invalid/log' },
  };
  const nonRevThread = { ...liveThread, latest: nonRevItem, allItems: [nonRevItem] };
  assert.notEqual(JSON.stringify(liveThread), JSON.stringify(nonRevThread));
  assert.equal(model.inboxThreadRevision(liveThread), model.inboxThreadRevision(nonRevThread));

  for (const action of actions) {
    await route.threadAction(nonRevThread, action);
  }
  assert.deepEqual(recorded, [
    ['mark', 'a/bot/bot-1', false],
    ['mark', 'a/bot/bot-1', true],
    ['sender', 'a/bot/bot-1', 'mute'],
    ['sender', 'a/bot/bot-1', 'unmute'],
    ['remove', 'a/bot/bot-1'],
  ]);

  // Case C: a field INCLUDED in inboxThreadRevision changed -> all actions stay blocked.
  recorded.length = 0;
  const staleByUnread = {
    ...liveThread,
    hasUnread: false,
    latest: { ...baseItem, unread: false },
    allItems: [{ ...baseItem, unread: false }],
  };
  const staleByMuted = { ...liveThread, isMuted: true };
  const staleByUpdatedAt = {
    ...liveThread,
    latest: { ...baseItem, updatedAt: baseItem.updatedAt + 1 },
    allItems: [{ ...baseItem, updatedAt: baseItem.updatedAt + 1 }],
  };
  for (const stale of [staleByUnread, staleByMuted, staleByUpdatedAt]) {
    assert.notEqual(model.inboxThreadRevision(liveThread), model.inboxThreadRevision(stale));
    for (const action of actions) {
      await route.threadAction(stale, action);
    }
  }
  assert.deepEqual(recorded, []);
});
