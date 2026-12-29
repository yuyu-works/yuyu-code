import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as model from '../main/ets/yuyu/parity/YuyuNeedModel.ts';
import * as words from '../main/ets/yuyu/parity/YuyuNeedText.ts';
import * as team from '../main/ets/yuyu/YuyuTeamViewText.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';
import { homeWaitingCount } from '../main/ets/yuyu/YuyuWaitingText.ts';
import { botWorkAskedInChats } from '../main/ets/state/RequestStore.ts';

const now = new Date(2026, 11, 27, 12).getTime();
const hosts = ['a', 'b'].map(id => ({ id, name: 'Computer ' + id, online: true, loaded: true }));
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

function blocking(item) {
  return { kind: 'blocking', hostId: item.hostId, key: item.id, title: item.title, detail: '', at: item.askedAt,
    need: item, batchEligible: kit.canBatchSelectRequest(item.request, item.hostOnline, item.kind === 'bot_work') };
}
const source = (extra = {}) => ({
  hosts, readings: [], teams: [], reviews: [], jobs: [], done: [], pending: {}, hostsUnread: false, ...extra,
});

test('no success message until every computer has returned a complete result', () => {
  assert.equal(model.needView(source(), now).empty, true);
  for (const [patch, state] of [[{ loaded: false }, 'reading'], [{ online: false }, 'offline'], [{}, 'failed']]) {
    const input = source({ hosts: [{ ...hosts[0], ...patch }, hosts[1]],
      readings: state === 'failed' ? [{ hostId: 'a', phase: 'failed' }] : [] });
    const view = model.needView(input, now);
    assert.equal(view.empty, false);
    assert.equal(view.notes[0].state, state);
    input.reviews = [blocking(request('b'))];
    assert.equal(model.needView(input, now).waiting[0].hostId, 'b');
  }
  assert.equal(model.needView(source({ hosts: [], hostsUnread: true }), now).empty, false);
});

test('same request on two computers stays distinct through grouping, answers and batching', () => {
  const reviews = hosts.map(h => blocking(request(h.id)));
  const store = Object.freeze({ selectedHostId: 'b', reviews });
  const view = model.needView(source({ reviews: store.reviews }), now);
  assert.equal(view.waiting.length, 2);
  assert.notEqual(model.needKey(view.waiting[0]), model.needKey(view.waiting[1]));
  assert.equal(view.batch.length, 2);
  const pending = { 'a/s': { answeredRequestIds: [JSON.stringify(['a/s', 'token'])] } };
  assert.deepEqual(model.needView(source({ reviews, pending }), now).waiting.map(r => r.hostId), ['b']);
  const done = [{ kind: 'blocking', key: 'blk:' + JSON.stringify(['a/s', 'token']), hostId: 'a', at: now }];
  assert.deepEqual(model.needView(source({ reviews, done }), now).waiting.map(r => r.hostId), ['b']);
  assert.equal(store.selectedHostId, 'b');
});

test('batch eligibility is the existing permission policy and cannot expand on an older or offline computer', () => {
  const safe = blocking(request('a'));
  const unsafe = blocking(request('b', 'risky'));
  const reviews = [safe, unsafe];
  assert.deepEqual(model.needView(source({ reviews }), now).batch, [safe.need]);
  const readings = [{ hostId: 'a', missing: ['sessions.requests'] }];
  assert.deepEqual(model.needView(source({ reviews, readings }), now).waiting, [unsafe]);
  assert.equal(model.needView(source({ reviews, hosts: [{ ...hosts[0], online: false }, hosts[1]] }), now).batch.length, 0);
  assert.equal(model.needView(source({ reviews: [{ ...safe, batchEligible: false }] }), now).batch.length, 0);
});

test('messages, live jobs and local calendar days stay separate across computers', () => {
  const reviews = hosts.map(h => ({ kind: 'message', hostId: h.id, key: 'm', unread: true }));
  const jobs = ['running', 'paused', 'needs-you', 'queued'].map(state => ({ hostId: 'a', key: state, state }));
  const done = [now - 86400000, now, now - 100].map((at, i) => ({ hostId: i === 1 ? 'a' : 'b', key: 'd', at }));
  const view = model.needView(source({ reviews, jobs, done, readings: [{ hostId: 'a', missing: ['agentInbox.list'] }] }), now);
  assert.deepEqual(view.messages, [reviews[1]]);
  assert.deepEqual(view.running, [jobs[0]]);
  assert.deepEqual(view.paused, [jobs[1]]);
  assert.deepEqual(view.days.map(day => [day.kind, day.items.length]), [['today', 2], ['yesterday', 1]]);
  assert.equal(view.empty, false);
});

const scope = {
  ownAnswers: new kit.OwnAnswers(),
  ...kit, ...model, ...words, ...team, botWorkAskedInChats, partsWords, homeWaitingCount,
  scaledFont: (n, index) => index > 2 ? n * 2 : n,
  ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
};
for (const path of ['theme/Strings', 'theme/OverviewStrings', 'theme/ProjectStrings', 'theme/RequestStrings',
  'theme/SessionStrings', 'theme/BotStrings', 'theme/BotV2Strings', 'theme/RoutineStrings', 'theme/WorkflowStrings',
  'components/RequestCopy', 'components/OverviewReviewTypes']) {
  Object.assign(scope, load(path + '.ets', scope));
}
scope.PopEntry = load('components/PopMenu.ets', scope).PopEntry;
const { LIGHT_PALETTE, DARK_PALETTE } = load('theme/Palette.ets', scope);
const { YuyuNeedPage } = load('yuyu/parity/YuyuNeedPage.ets', scope);

const teamState = { servers: [{ isInUse: true, accountId: 'me', teams: [{
  teamId: 'team', name: 'Navigation', farewell: null, approval: 'approved', pauses: new Set(),
  content: { handled: [], waiting: [{ requestId: 'device', name: 'Alex', accountId: 'you', kind: 'phone', askedAt: 10 }] },
}] }] };
const message = { hostId: 'b', key: 'b/msg', item: {
  id: 'msg', title: 'Review notes', kind: 'report', taskTitle: '', unread: true, createdAt: 1,
} };
const session = { hostId: 'b', id: 'b/session', title: 'Build docs', agentId: 'agent',
  agentName: 'Agent', status: 'running', phase: 'running', updatedAt: 3, projectName: '' };
const finished = { hostId: 'b', hostName: 'Computer b', key: 'finished', title: 'Earlier decision',
  answerLabel: 'Completed', at: Date.now(), projectName: '' };

function fixture(props = {}, data = {}) {
  const calls = [];
  const record = name => (...args) => calls.push([name, ...args]);
  const noWrite = () => assert.fail('an overview must never answer a request or change the inbox');
  const store = {
    hosts, selectedHostId: 'a', isHostConnected: () => true, hostsUnread: false, unreadableHostIds: [],
    onPhoneClock: (_hostId, at) => at,
    agentInboxState: { loadedHosts: { a: true, b: true } }, pendingAsksBySession: {},
    overviewResolvedRecords: [], overviewDeferredAt: {}, bots: [], botSessions: [], botRequests: [],
    overviewResolutionScope: id => id,
    sessions: [], tasks: [], routines: [], globalNeedItems: () => [], pendingBotDeliveries: () => [],
    openAgentInboxItems: () => [], doneAgentInboxItems: () => [],
    resolvePermissionWithReason: noWrite, markRequestAnsweredOptimistically: noWrite, answerAgentInbox: noWrite,
    recordOverviewResolved: noWrite, markAllAgentInboxRead: noWrite, ...data,
  };
  const page = open(YuyuNeedPage, {
    store, palette: LIGHT_PALETTE, onOpenTeam: record('team'), onOpenRequest: record('request'),
    onOpenMessage: record('message'), onOpenDone: record('done'), onOpenJob: record('job'),
    onOpenLegacy: record('legacy'), onBatch: record('batch'), onMarkAllRead: record('read'), ...props,
  });
  return { calls, page, store };
}

function press(page, label) {
  const target = controls(page).find(c => c.label.includes(label));
  assert.ok(target, 'missing control: ' + label);
  target.press();
}

test('empty pages in both languages never claim success when a read failed, is pending or went offline', () => {
  for (const language of ['zh-CN', 'en']) {
    const { page, store } = fixture({ language, textSizeIndex: 5 });
    const w = words.needWords(language);
    assert.ok(textOn(page).includes(w.empty));
    page.readings = [{ hostId: 'a', phase: 'failed' }];
    assert.ok(textOn(page).includes(w.failed));
    assert.ok(!textOn(page).includes(w.empty));
    page.readings = [];
    store.agentInboxState = { loadedHosts: { b: true } };
    assert.ok(textOn(page).includes(scope.projectStrings(language).readingDots));
    store.isHostConnected = id => id !== 'a';
    assert.ok(textOn(page).includes(scope.projectStrings(language).offline));
    assert.ok(!textOn(page).includes(w.empty));
  }
});

test('a live job announces the state once when it is already in the visible detail', () => {
  for (const language of ['zh-CN', 'en']) {
    const { page } = fixture({ language }, { sessions: [session] });
    const spoken = all(page, 'Row').map(attrs => attrs.accessibilityText?.[0])
      .find(text => text?.startsWith(session.title));
    const row = page.view.running[0];
    assert.ok(row.detail.includes(scope.overviewStrings(language).liveStatusRunning));
    assert.equal(spoken, row.title + ' ' + row.detail);
  }
});

test('a full overview opens the right requests, team, message, live job and history without writing', () => {
  const asks = hosts.map(h => request(h.id));
  const { calls, page, store } = fixture({ teamState }, {
    globalNeedItems: () => asks, openAgentInboxItems: () => [message],
    sessions: [session, { ...session, id: 'b/paused', title: 'Design notes', phase: 'idle',
      status: 'idle', lastTurnReason: 'interrupted' }], overviewResolvedRecords: [finished],
  });
  const full = textOn(page);
  assert.match(full, /Navigation .*Needs you .*git status .*To look at .*Review notes .*Working .*Build docs .*Paused .*Design notes .*Today .*Earlier decision/);
  assert.doesNotMatch(full, /Allow once|Deny|All caught up/);
  press(page, 'Navigation');
  const requests = controls(page).filter(c => c.label.includes('git status'));
  assert.equal(requests.length, 1);
  const first = page.view.waiting[0].need;
  assert.match(requests[0].label, /2 need you/);
  requests[0].press();
  press(page, 'Review notes');
  press(page, 'Build docs');
  press(page, 'Earlier decision');
  page.menu().find(e => e.name === scope.projectStrings('en').markAllAsRead).action();
  assert.deepEqual(calls, [
    ['team', 'team', 'device'], ['request', first.hostId, first.id, page.view.waiting.map(row => row.need)], ['message', 'b', 'msg'],
    ['job', 'b', 'session:b/session'], ['done', 'b', 'blk:finished'], ['read', ['b']],
  ]);
  for (const entry of page.menu().slice(-5)) entry.action();
  assert.deepEqual(calls.slice(-5).map(c => c[1]), ['review', 'panorama', 'done', 'sources', 'runs']);
  assert.equal(store.selectedHostId, 'a');
  page.language = 'zh-CN';
  page.textSizeIndex = 5;
  page.isDark = true;
  page.palette = DARK_PALETTE;
  assert.match(textOn(page), /团队 .*等你处理 .*可以看看 .*正在工作 .*已暂停 .*今天/);
  const capped = textNodes(page).filter(node => node.set.maxLines);
  assert.deepEqual(capped.map(node => [node.text, node.set.maxLines[0]]), [[page.title(), 2]]);
  store.globalNeedItems = () => [asks[1]];
  assert.equal(controls(page).filter(c => c.label.includes('git status')).length, 1);
  store.pendingAsksBySession = { 'b/s': { answeredRequestIds: [kit.permissionAnswerKey('b/s', asks[1].request)] } };
  assert.doesNotMatch(textOn(page), /git status/);
});

test('each tablet request gets a distinct content slot with no inline permission actions', () => {
  const seen = [];
  const asks = hosts.map(h => request(h.id));
  const { page } = fixture({ isWide: true, requestCard: item => seen.push(item.hostId) }, {
    globalNeedItems: () => asks,
  });
  assert.doesNotMatch(textOn(page), /Allow|Deny/);
  assert.deepEqual(seen.sort(), ['a', 'b']);
  const preview = fixture({ isWide: true, language: 'zh-CN' }, { globalNeedItems: () => asks }).page;
  assert.match(textOn(preview), /2 个等你 .*Computer [ab] .*Computer [ab]/);
  assert.doesNotMatch(textOn(preview), /允许|拒绝/);
});

test('only the same two safe requests can be sent to the caller for confirmation', () => {
  const asks = [request('a'), request('b')];
  const { page, calls, store } = fixture({}, { globalNeedItems: () => asks });
  textOn(page);
  const [allow, deny] = page.menu();
  assert.match(allow.name, /Allow 2 safe requests once/);
  assert.match(deny.name, /Deny 2 safe requests/);
  allow.action();
  deny.action();
  assert.deepEqual(calls.map(c => [c[0], c[1].length, c[2]]), [['batch', 2, true], ['batch', 2, false]]);
  store.globalNeedItems = () => [request('a', 'safe', 'replacement'), asks[1]];
  allow.action();
  assert.equal(calls.length, 2);
  store.globalNeedItems = () => [asks[0], request('b', 'risky')];
  textOn(page);
  assert.ok(!page.menu().some(entry => entry.name.includes('safe requests')));
  deny.action();
  assert.equal(calls.length, 2);
  assert.equal(store.selectedHostId, 'a');
});

test('the drawer receives the session-scoped item id and older computers cannot mark messages read', () => {
  const first = request('b');
  const second = { ...first, id: 'b/other::entry', sessionId: 'b/other' };
  const { page, store, calls } = fixture({ readings: [{ hostId: 'b', missing: ['agentInbox.markAllRead'] }] },
    { globalNeedItems: () => [first, second], openAgentInboxItems: () => [message] });
  const read = scope.projectStrings('en').markAllAsRead;
  assert.ok(!page.menu().some(item => item.name === read));
  assert.match(textOn(page), /2 need you/);
  store.pendingAsksBySession = { 'b/s': { answeredHere: true, requests: [] } };
  assert.doesNotMatch(textOn(page), /2 need you/);
  press(page, 'git status');
  assert.deepEqual(calls, [['request', 'b', 'b/other::entry']]);
  page.readings = [{ hostId: 'b', missing: ['agentInbox.list'] }];
  assert.doesNotMatch(textOn(page), /Review notes/);
});

test('unrelated store updates preserve overview cards and a change in one result leaves its neighbors in place', () => {
  const other = { ...finished, key: 'other', title: 'Another decision' };
  const { page, store } = fixture({ teamState }, {
    sessions: [session], overviewResolvedRecords: [finished, other], openAgentInboxItems: () => [message],
  });
  // A Line builder retains its tap callback for as long as its list key is stable.
  const tap = label => controls(page).find(c => c.label.includes(label)).press;
  const labels = ['Navigation', 'Build docs', 'Review notes', 'Earlier decision', 'Another decision'];
  const before = labels.map(tap);
  store.selectedHostId = 'b';
  store.sessions = [{ ...session, updatedAt: session.updatedAt + 1 }];
  labels.forEach((label, i) => assert.equal(tap(label), before[i], label));
  store.overviewResolvedRecords = [{ ...finished, title: 'Updated decision' }, other];
  assert.notEqual(tap('Updated decision'), before[3]);
  assert.equal(tap('Another decision'), before[4]);
  store.sessions = [{ ...session, title: 'Build app' }];
  assert.notEqual(tap('Build app'), before[1]);
  assert.equal(tap('Navigation'), before[0]);
  store.overviewResolvedRecords = [other];
  assert.doesNotMatch(textOn(page), /Updated decision/);
  assert.equal(tap('Another decision'), before[4]);
});

test('identical updates keep the same overview and only a changed detail replaces its row key', () => {
  const other = { ...finished, key: 'other', title: 'Another decision' };
  const { page, store } = fixture({}, { sessions: [session], overviewResolvedRecords: [finished, other] });
  const keys = () => new Map(page.view.days[0].items.map(item => [item.key, page.lineKey(item)]));
  const original = page.view;
  const before = keys();
  page.update();
  page.update();
  assert.deepEqual(keys(), before);
  assert.ok(page.view === original, 'unchanged content should not replace the view');

  store.overviewResolvedRecords = [{ ...finished, answerLabel: 'Revised outcome' }, other];
  page.update();
  const after = keys();
  assert.equal(after.size, 2);
  assert.notEqual(after.get('blk:finished'), before.get('blk:finished'));
  assert.equal(after.get('blk:other'), before.get('blk:other'));
  assert.match(textOn(page), /Revised outcome/);
});

test('team history follows dated decisions and still counts on its own', () => {
  const handled = { kind: 'team', key: 'device', hostId: '', title: 'Team update', at: now };
  const view = model.needView(source({ done: [handled] }), now);
  assert.equal(view.empty, false);
  assert.deepEqual(view.days, []);
  assert.deepEqual(view.handled, [handled]);
  const teams = structuredClone(teamState);
  teams.servers[0].teams[0].content.handled.push({
    ...teams.servers[0].teams[0].content.waiting.pop(), by: 'me', isApproved: true, at: Date.now(),
  });
  const { page } = fixture({ teamState: teams }, { overviewResolvedRecords: [finished] });
  assert.match(textOn(page), /Earlier decision .*Teams .*Alex/);
});

test('inbox messages show age and decisions show local time', () => {
  const at = new Date().setHours(8, 7, 0, 0);
  const { page } = fixture({}, { overviewResolvedRecords: [{ ...finished, at }],
    openAgentInboxItems: () => [{ ...message, item: { ...message.item, createdAt: Date.now() } }] });
  assert.match(textOn(page), /Review notes .*just now .*Earlier decision .*08:07/);
});

test('marking messages read is a separate group from batch decisions', () => {
  const { page } = fixture({}, { globalNeedItems: () => hosts.map(h => request(h.id)),
    openAgentInboxItems: () => [message] });
  assert.deepEqual(page.menu().slice(0, 4).map(row => row.kind), ['row', 'row', 'line', 'row']);
});
