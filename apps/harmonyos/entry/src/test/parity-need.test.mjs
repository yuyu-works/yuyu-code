import assert from 'node:assert/strict';
import test from 'node:test';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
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
    need: item };
}
const source = (extra = {}) => ({
  hosts, readings: [], teams: [], reviews: [], done: [], pending: {}, hostsUnread: false, ...extra,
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

test('same request on two computers stays distinct through grouping and answers', () => {
  const reviews = hosts.map(h => blocking(request(h.id)));
  const store = Object.freeze({ selectedHostId: 'b', reviews });
  const view = model.needView(source({ reviews: store.reviews }), now);
  assert.equal(view.waiting.length, 2);
  assert.notEqual(model.needKey(view.waiting[0]), model.needKey(view.waiting[1]));
  assert.equal('batch' in view, false);
  const pending = { 'a/s': { answeredRequestIds: [JSON.stringify(['a/s', 'token'])] } };
  assert.deepEqual(model.needView(source({ reviews, pending }), now).waiting.map(r => r.hostId), ['b']);
  const done = [{ kind: 'blocking', key: JSON.stringify(['a/s', 'token']), hostId: 'a', at: now }];
  assert.deepEqual(model.needView(source({ reviews, done }), now).waiting.map(r => r.hostId), ['b']);
  assert.equal(store.selectedHostId, 'b');
});


test('unsupported methods only remove the matching rows on that computer', () => {
  const reviews = hosts.map(h => blocking(request(h.id)));
  const messages = hosts.map(h => ({ kind: 'message', hostId: h.id, key: 'm', unread: true }));
  const view = model.needView(source({ reviews: [...reviews, ...messages], readings: [
    { hostId: 'a', missing: ['sessions.requests'] }, { hostId: 'b', missing: ['agentInbox.list'] },
  ] }));
  assert.deepEqual(view.waiting, [reviews[1]]);
  assert.deepEqual(view.messages, [messages[0]]);
  assert.deepEqual(view.unreadHosts, ['a']);
});

test('legacy links cannot guess a computer or a request from a shared alias', () => {
  const rows = hosts.map(h => ({ hostId: h.id, key: 'entry', aliases: ['shared', 'session'] }));
  assert.equal(model.resolveInboxTarget('', 'entry', rows), null);
  assert.equal(model.resolveInboxTarget('', 'session', rows), null);
  assert.deepEqual(model.resolveInboxTarget('a', 'shared', rows), { hostId: 'a', key: 'entry' });
  rows.push({ hostId: 'a', key: 'new', aliases: ['session', 'entry'] });
  assert.equal(model.resolveInboxTarget('a', 'session', rows), null);
  assert.deepEqual(model.resolveInboxTarget('a', 'entry', rows), { hostId: 'a', key: 'entry' });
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
scope.TEAM_INSTANCES = true;
Object.assign(scope, load('components/TeamOverviewParts.ets', scope));
const { LIGHT_PALETTE, DARK_PALETTE } = load('theme/Palette.ets', scope);
const { YuyuNeedPage } = load('yuyu/parity/YuyuNeedPage.ets', scope);

const teamState = { servers: [{ isInUse: true, accountId: 'me', teams: [{
  teamId: 'team', name: 'Navigation', farewell: null, approval: 'approved', pauses: new Set(),
  content: { handled: [], waiting: [{ requestId: 'device', name: 'Alex', accountId: 'you', kind: 'phone', askedAt: 10 }] },
}] }] };
const message = { hostId: 'b', key: 'b/msg', item: {
  id: 'msg', sessionId: 'session', status: 'open', title: 'Review notes', kind: 'report', taskTitle: '', unread: true, createdAt: 1,
} };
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
    inboxThreads: () => kit.inboxSenderThreads(Object.values(store.agentInboxState.byKey ?? {}),
      store.agentInboxState.mutedByHost),
    resolvePermissionWithReason: noWrite, markRequestAnsweredOptimistically: noWrite, answerAgentInbox: noWrite,
    recordOverviewResolved: noWrite, markAllAgentInboxRead: noWrite, ...data,
  };
  const page = open(YuyuNeedPage, {
    store, palette: LIGHT_PALETTE, onOpenTeam: record('team'), onOpen: record('open'),
    onThreadAction: record('action'), onMarkAllRead: record('read'), ...props,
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


test('waiting requests and team devices stay visible without granting anything on the list', () => {
  for (const palette of [LIGHT_PALETTE, DARK_PALETTE]) {
    const a = request('a');
    a.request.entry.permission.clippedDetails = ['command'];
    const b = request('b', 'destructive');
    b.request.entry.permission.clippedDetails = ['command'];
    const { page, calls } = fixture({ palette, teamState, isWide: true, textSizeIndex: 5 },
      { globalNeedItems: () => [a, b] });
    const text = textOn(page);
    assert.match(text, /Alex/);
    assert.ok(!text.includes(words.needWords('en').clipped));
    const labels = scope.overviewStrings('en');
    const status = host => page.view.waiting.find(row => row.hostId === host).status;
    assert.equal(status('a'), labels.tagPermission);
    assert.equal(status('b'), labels.tagPermissionDestructive);
    assert.equal(page.view.waiting.length, 2);
    assert.deepEqual(calls, []);
    assert.equal(page.onBatch, undefined);
    assert.equal(all(page, 'RequestDock').length, 0);
    press(page, 'Alex');
    page.onOpen(page.view.waiting.find(item => item.hostId === 'b'));
    assert.deepEqual(calls[0], ['team', 'team', 'device']);
    assert.equal(calls[1][1].need, b);
    assert.equal(calls[1][1].hostId, 'b');
  }
});

test('the notification list shows one newest message per sender and only supported sender controls', () => {
  for (const supported of [false, true]) {
    const latest = { ...message.item, title: 'Newer notes', id: 'next', createdAt: 8 };
    const inbox = kit.applyAgentInboxList(kit.applyAgentInboxList(kit.createEmptyAgentInboxState(), 'a', []),
      'b', [message.item, latest], supported ? [] : undefined);
    const { page, calls } = fixture({ isWide: true, selectedHost: 'b', selectedItem: 'msg:b/msg' },
      { agentInboxState: inbox });
    assert.match(textOn(page), /Newer notes/);
    assert.doesNotMatch(textOn(page), /Review notes/);
    assert.equal(page.view.messages.length, 1);
    const row = page.view.messages[0];
    assert.equal(page.selected(row), true);
    press(page, 'Newer notes');
    assert.equal(calls[0][1].key, 'msg:b/next');
    const wordsEn = words.needWords('en');
    page.menuKey = model.needKey(row);
    const menu = textOn(page);
    assert.equal(menu.includes(wordsEn.remove), supported);
    assert.equal(menu.includes(wordsEn.mute), supported);
    press(page, supported ? wordsEn.mute : wordsEn.markRead);
    assert.deepEqual(calls[1], ['action', row.thread, supported ? 'mute' : 'read']);
    press(page, scope.projectStrings('en').markAllAsRead);
    assert.deepEqual(calls[2], ['read', ['b']]);
  }
});

test('identical updates keep the current list while changed request content gets a fresh identity', () => {
  const item = request('a');
  const { page } = fixture({}, { globalNeedItems: () => [item] });
  const original = page.view;
  const revision = original.waiting[0].revision;
  page.update();
  assert.equal(page.view, original);
  item.request.entry.permission.command = 'git diff';
  page.update();
  assert.notEqual(page.view.waiting[0].revision, revision);
});
