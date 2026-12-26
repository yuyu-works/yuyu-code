import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as model from '../main/ets/yuyu/parity/YuyuNeedModel.ts';
import * as words from '../main/ets/yuyu/parity/YuyuNeedText.ts';
import * as team from '../main/ets/yuyu/YuyuTeamViewText.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';
import { homeWaitingCount } from '../main/ets/yuyu/YuyuWaitingText.ts';
import { botWorkAskedInChats } from '../main/ets/state/RequestStore.ts';

function request(hostId, risk = 'safe', target = 'token') {
  const req = kit.waitingOpenRequests([{
    id: 'entry', kind: 'permission', createdAt: 100, permission: {
      requestId: target, sessionId: 's', actionKind: 'execute', toolKind: 'execute',
      title: 'Run', command: 'git status', summary: '', risk, options: [
        { optionId: 'yes', label: 'Allow once', kind: 'allow_once', tone: 'primary' },
        { optionId: 'no', label: 'Deny', kind: 'reject_once', tone: 'danger' },
      ],
    },
  }])[0];
  return {
    id: 'identical', hostId, hostName: 'Computer ' + hostId, hostOnline: true, kind: 'session',
    title: 'Check repo', sessionId: hostId + '/s', folder: '', projectName: '', askedAt: 100,
    agentIds: [], request: req,
  };
}

const scope = {
  ...kit, ...model, ...words, ...team, botWorkAskedInChats, partsWords, homeWaitingCount,
  scaledFont: (n, index) => index > 2 ? n * 2 : n,
  ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
};
for (const path of ['theme/Strings', 'theme/OverviewStrings', 'theme/ProjectStrings', 'theme/RequestStrings',
  'theme/SessionStrings', 'theme/BotStrings', 'theme/BotV2Strings', 'theme/RoutineStrings',
  'components/RequestCopy', 'components/OverviewReviewTypes']) {
  Object.assign(scope, load(path + '.ets', scope));
}
scope.PopEntry = load('components/PopMenu.ets', scope).PopEntry;
const { LIGHT_PALETTE } = load('theme/Palette.ets', scope);
const { YuyuNeedPage } = load('yuyu/parity/YuyuNeedPage.ets', scope);

const { YuyuNeedRoute } = load('yuyu/parity/YuyuNeedRoute.ets', {
  ...scope, YuyuNeedPage, HostCallError: class extends Error {},
  accountSession: { sessionGeneration: 1 }, accountScopeKey: () => 'one',
});
const tick = () => new Promise(resolve => setImmediate(resolve));
const report = title => ({
  id: 'm', title, taskTitle: '', kind: 'report', unread: true, status: 'open', sessionId: 's', createdAt: 1, updatedAt: 2,
});
const host = id => ({ id, name: 'Mac ' + id, online: id !== 'c' });
function mount(t, data = {}, props = {}) {
  const calls = [];
  const events = new Set();
  const connections = new Set();
  const watch = set => fn => { set.add(fn); return () => set.delete(fn); };
  const generation = { a: 1, b: 1, c: 1 };
  const noWrite = () => assert.fail('actions belong to the caller');
  const store = {
    hosts: ['a', 'b', 'c'].map(host), selectedHostId: 'c', hostsUnread: false, unreadableHostIds: [],
    workflowOwner: () => 'me', hostConnectionGeneration: id => generation[id],
    isHostConnected: id => store.hosts.some(h => h.id === id && h.online),
    onHostConnectionChange: watch(connections), onHostEvent: watch(events),
    agentInboxState: kit.applyAgentInboxList(kit.createEmptyAgentInboxState(), 'a', [report('Cached report')]),
    agentInboxRevision: 1, pendingAsksBySession: {}, overviewResolvedRecords: [], overviewDeferredAt: {},
    bots: [], botSessions: [], botRequests: [], sessions: [], tasks: [], routines: [],
    globalNeedItems: () => [], pendingBotDeliveries: () => [], refreshPendingAsks() {},
    openAgentInboxItems: () => kit.selectOpenAgentInboxItems(store.agentInboxState, Date.now(), null),
    doneAgentInboxItems: () => kit.selectDoneAgentInboxItems(store.agentInboxState, null),
    resolvePermissionWithReason: noWrite, markRequestAnsweredOptimistically: noWrite, answerAgentInbox: noWrite,
    recordOverviewResolved: noWrite, markAllAgentInboxRead: noWrite,
    requestHost: async (id, method) => { calls.push([id, method]); throw new Error('timeout'); },
    ...data,
  };
  const page = open(YuyuNeedRoute, { store, palette: LIGHT_PALETTE, ...props });
  const child = mountedComponent(page, YuyuNeedPage);
  const close = () => { child.aboutToDisappear?.(); page.aboutToDisappear(); };
  t.after(close);
  return { page, store, child, calls, events, connections, close, reconnect(id) {
    generation[id]++;
    for (const fn of connections) fn(id);
  } };
}

test('the overview distinguishes loading, failure and offline while retaining other computers', async t => {
  const { page, child, store, calls } = mount(t);
  assert.equal(child.readings.find(r => r.hostId === 'b').phase, 'reading');
  await tick();
  const text = textOn(page);
  assert.match(text, /Cached report/);
  assert.ok(text.includes('Mac b · ' + words.needWords('en').failed));
  assert.match(text, /Mac c · Offline/);
  assert.deepEqual(calls, [['b', 'agentInbox.list']]);
  assert.equal(store.selectedHostId, 'c');
});

test('pressing the failure retries that computer alone and installs the new inbox', async t => {
  const { page, store, calls } = mount(t);
  await tick();
  store.requestHost = async (id, method) => { calls.push([id, method]); return { items: [report('Recovered report')] }; };
  controls(page).find(c => c.label.includes('Mac b ·')).press();
  await tick();
  assert.match(textOn(page), /Recovered report/);
  assert.match(textOn(page), /Cached report/);
  assert.deepEqual(calls, [['b', 'agentInbox.list'], ['b', 'agentInbox.list']]);
});

test('a late inbox cannot follow the same computer id to another connection or account', async t => {
  const pending = [];
  const cancelled = [];
  const { page, store, reconnect } = mount(t, { requestHost: (id, method, params, onStart) => new Promise(resolve => {
    onStart(() => cancelled.push(id));
    pending.push(resolve);
  }) });
  reconnect('b');
  store.workflowOwner = () => 'second owner';
  textOn(page);
  assert.deepEqual(cancelled, ['b', 'b']);
  pending[1]({ items: [report('Old owner')] });
  await tick();
  assert.doesNotMatch(textOn(page), /Old owner/);
  assert.equal(store.agentInboxState.loadedHosts.b, undefined);
  pending[2]({ items: [report('Current report')] });
  await tick();
  pending[0]({ items: [report('Old connection')] });
  await tick();
  assert.match(textOn(page), /Current report/);
  assert.doesNotMatch(textOn(page), /Old owner|Old connection/);
});

test('exit cancels inbox reads and listeners even if transport completion ignores cancellation', async t => {
  let finish;
  let cancelled = 0;
  const { close, store, events, connections } = mount(t, {
    requestHost: (id, method, params, onStart) => new Promise(resolve => {
      onStart(() => cancelled++);
      finish = resolve;
    }),
  });
  assert.equal(connections.size, 1);
  close();
  assert.equal(cancelled, 1);
  assert.equal(events.size + connections.size, 0);
  finish({ items: [report('Too late')] });
  await tick();
  assert.equal(store.agentInboxState.loadedHosts.b, undefined);
});

test('unsupported inbox and request methods are kept separate from transport errors', async t => {
  const { page, child } = mount(t, {
    globalNeedItems: () => [{ ...request('a'), request: undefined }],
    pendingAsksBySession: { 'a/s': { requests: [], loading: false, failure: 'unknown_method: sessions.requests' } },
    requestHost: async () => { throw new Error('unknown method: agentInbox.list'); },
  });
  await tick();
  textOn(page);
  const read = id => child.readings.find(r => r.hostId === id);
  assert.deepEqual(read('b').missing.sort(), ['agentInbox.list', 'agentInbox.markAllRead']);
  assert.equal(read('b').phase, 'ready');
  assert.deepEqual(read('a').missing, ['sessions.requests']);
  assert.equal(child.view.waiting.length, 0);
  assert.ok(!textOn(page).includes(words.needWords('en').failed));
});

test('allow and deny pass exactly the safe rows to the caller and never submit them', async t => {
  const sent = [];
  const asks = [request('a'), request('b'), request('c')];
  const { page, child, store } = mount(t, { globalNeedItems: () => asks,
    agentInboxState: { byKey: {}, loadedHosts: { a: true, b: true } } },
  { onBatch: (items, allow) => sent.push([items, allow]) });
  await tick();
  textOn(page);
  const [allow, deny] = child.menu();
  allow.action();
  deny.action();
  assert.deepEqual(sent, [[asks.slice(0, 2), true], [asks.slice(0, 2), false]]);
  store.globalNeedItems = () => [request('a', 'risky'), asks[1]];
  allow.action();
  assert.equal(sent.length, 2);
});

test('mark all read only forwards hosts, and a missing write method is never probed', async t => {
  let missing;
  const sent = [];
  const { page, child, calls } = mount(t, { hosts: [host('a')] }, {
    onMarkAllRead: (ids, unavailable) => { sent.push(ids); missing = unavailable; },
  });
  await tick();
  textOn(page);
  child.menu()[0].action();
  assert.deepEqual(sent, [['a']]);
  missing('a');
  textOn(page);
  assert.deepEqual(child.view.unreadHosts, []);
  assert.match(textOn(page), /Cached report/);
  assert.deepEqual(calls, []);
});

test('an inbox event is newer than a pending list and does not cause another read', async t => {
  let finish;
  let reads = 0;
  const { page, store } = mount(t, { hosts: [host('a')],
    requestHost: () => { reads++; return new Promise(resolve => { finish = resolve; }); },
  });
  mountedComponent(page, YuyuNeedPage).onRefresh();
  store.agentInboxState = kit.applyAgentInboxEvent(store.agentInboxState, 'a', { item: report('New event') });
  store.agentInboxRevision++;
  assert.match(textOn(page), /New event/);
  finish({ items: [report('Old list')] });
  await tick();
  assert.match(textOn(page), /New event/);
  assert.doesNotMatch(textOn(page), /Old list/);
  assert.equal(reads, 1);
});

test('a failed request refresh is scoped to unresolved sessions on that computer', async t => {
  const sessions = [];
  const { page, calls } = mount(t, {
    agentInboxState: { byKey: {}, loadedHosts: { a: true, b: true } },
    globalNeedItems: () => ['a', 'b'].map(id => ({ ...request(id), request: undefined })),
    pendingAsksBySession: { 'a/s': { failure: 'timeout' }, 'b/s': { failure: 'timeout' } },
    refreshPendingAsks: ids => sessions.push(ids),
  });
  await tick();
  controls(page).find(c => c.label.includes('Mac b ·')).press();
  assert.deepEqual(sessions, [['b/s']]);
  assert.deepEqual(calls, []);
});

test('an unreadable inbox is not an empty one and never erases a cached message', async t => {
  const { page, child } = mount(t, { hosts: [host('a')], requestHost: async () => ({ items: [{}] }) });
  child.onRefresh();
  await tick();
  assert.match(textOn(page), /Cached report/);
  assert.equal(child.readings[0].phase, 'failed');
});
