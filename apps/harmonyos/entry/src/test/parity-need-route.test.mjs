import assert from 'node:assert/strict';
import test from 'node:test';
import * as decisionNote from '../main/ets/state/OverviewDecisionNote.ts';
import { pendingErrorMessage } from '../main/ets/yuyu/YuyuPendingText.ts';
import { missingTargetComputerKind, targetComputerNotPairedText } from '../main/ets/yuyu/YuyuWorkflowText.ts';
import { yuyuSecurityText } from '../main/ets/yuyu/YuyuSecurityText.ts';
import { openApp } from './app-store.mjs';
import * as botFeedback from '../main/ets/state/BotActionFeedback.ts';
import * as requestFeedback from '../main/ets/state/RequestAnswerFeedback.ts';
import { PendingActionTracker } from '../main/ets/yuyu/YuyuPendingActions.ts';
import { withSessionChanges } from '../main/ets/state/SessionUpdates.ts';
import { HostCallError, HostRequestNotStarted, HostSessions, ownAnswers } from '../main/ets/state/HostSessions.ts';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { all, controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as model from '../main/ets/yuyu/parity/YuyuNeedModel.ts';
import * as words from '../main/ets/yuyu/parity/YuyuNeedText.ts';
import * as stopText from '../main/ets/yuyu/YuyuTaskStopText.ts';
import * as team from '../main/ets/yuyu/YuyuTeamViewText.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';
import { homeWaitingCount } from '../main/ets/yuyu/YuyuWaitingText.ts';
import { yuyuUiCopy } from '../main/ets/yuyu/YuyuUiCopy.ts';
import { botWorkAskedInChats, buildGlobalNeedItems, isSessionPending, pendingAskReadKey } from '../main/ets/state/RequestStore.ts';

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

const securityLock = { lockCount: 0, snapshot: () => ({ locked: false }) };
const docks = [];
const session = { sessionGeneration: 1 };
const scope = {
  accountSession: session, accountScopeKey: () => 'test',
  withSessionChanges,
  RequestDock: props => docks.push(props),
  securityLock, ownAnswers, emptySecuritySnapshot: securityLock.snapshot,
  ...kit, ...model, ...words, ...team, botWorkAskedInChats, partsWords, homeWaitingCount, yuyuUiCopy,
  scaledFont: (n, index) => index > 2 ? n * 2 : n, withAlpha: c => c, glassOptions: () => ({}), MONO_FONT_FAMILY: 'mono',
  ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
};
for (const path of ['theme/Strings', 'theme/OverviewStrings', 'theme/ProjectStrings', 'theme/RequestStrings',
  'theme/SessionStrings', 'theme/BotStrings', 'theme/BotV2Strings', 'theme/RoutineStrings', 'theme/WorkflowStrings',
  'components/RequestCopy', 'components/OverviewReviewTypes']) {
  Object.assign(scope, load(path + '.ets', scope));
}
scope.PopEntry = load('components/PopMenu.ets', scope).PopEntry;
scope.popMenuOptions = () => ({});
const { LIGHT_PALETTE, resolveProtectedPalette } = load('theme/Palette.ets', scope);
Object.assign(scope, { resolveProtectedPalette }, load('components/ReviewItemTitle.ets', scope));
const taskDockScope = { ...scope, ...stopText, ANSWER_WAIT_OPACITY: 0.5, TurnDots: () => {} };
Object.assign(taskDockScope, load('yuyu/YuyuTaskPauseDock.ets', taskDockScope));
Object.assign(scope, load('components/TaskDock.ets', taskDockScope));
Object.assign(scope, load('components/RequestSheet.ets', scope));
const { YuyuNeedPage } = load('yuyu/parity/YuyuNeedPage.ets', scope);
Object.assign(scope, load('yuyu/parity/YuyuNeedActions.ets', scope));

const threadRefScope = { ...scope, ...load('theme/ThreadRefStrings.ets', scope) };
Object.assign(scope, load('state/ThreadRefDirectory.ets', threadRefScope));
const markdownCalls = [];
const notices = { replyKey: async () => '' };
const questionCards = [];
const { YuyuInboxDetailPage } = load('yuyu/parity/YuyuInboxDetailPage.ets', {
  ...scope, ...decisionNote, ...requestFeedback, ownAnswers, pendingErrorMessage, permissionOptionLabel: option => option.label,
  NoticeSubjects: notices, missingTargetComputerKind, targetComputerNotPairedText, ...load('theme/DamagedPairingsStrings.ets'), QuestionCard: props => questionCards.push(props),
  BotWorkRequestCard: props => questionCards.push(props),
  MarkdownText: props => markdownCalls.push(props),
  ANSWER_WAIT_OPACITY: 0.5, showSwitchedTitle() {}, showsAskedAccess: () => false,
});
const { YuyuNeedRoute } = load('yuyu/parity/YuyuNeedRoute.ets', {
  ...scope, YuyuNeedPage, YuyuInboxDetailPage, HostCallError,
  accountSession: session, accountScopeKey: () => 'one',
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
  const noWrite = () => assert.fail('unexpected write');
  const store = {
    hosts: ['a', 'b', 'c'].map(host), selectedHostId: 'c', hostsUnread: false, unreadableHostIds: [],
    workflowOwner: () => 'me', hostConnectionGeneration: id => generation[id],
    hostPairingKey: id => 'pair-' + id, threads: {}, sessionOutputsFor() {}, refreshSessionOutputs() {},
    onPhoneClock: (_hostId, at) => at,
    showToast() {}, requestsCameUp() {}, hostById: id => store.hosts.find(h => h.id === id), hasPairedHost: () => true, inboxNotes: new Map(), inboxTaskWrites: new Set(), inboxReplies: new Map(),
    findSession() {}, hostOnline: id => store.isHostConnected(id), textSizeIndex: 2,
    inboxThreads: () => kit.inboxSenderThreads(Object.values(store.agentInboxState.byKey ?? {}),
      store.agentInboxState.mutedByHost),
    overviewResolutionScope: id => id, overviewBatchGuard: () => () => true,
    approvalEpoch: 0,
    botWriteGuard(id) {
      const pairing = this.hostPairingKey(id), connection = this.hostConnectionGeneration(id);
      const locks = securityLock.lockCount, epoch = this.approvalEpoch;
      return () => this.inForeground !== false && this.isHostConnected(id) && this.approvalEpoch === epoch &&
        this.hostPairingKey(id) === pairing && this.hostConnectionGeneration(id) === connection && securityLock.lockCount === locks;
    },
    isCurrentOverviewResolution: item => store.overviewResolutionScope(item.hostId) === item.resolutionScope,
    readingPendingAsks: id => store.pendingAsksBySession[id]?.loading === true,
    isHostConnected: id => store.hosts.some(h => h.id === id && h.online),
    onHostConnectionChange: watch(connections), onHostEvent: watch(events),
    agentInboxState: kit.applyAgentInboxList(kit.createEmptyAgentInboxState(), 'a', [report('Cached report')]),
    agentInboxRevision: 1, agentInboxChanged() { this.agentInboxRevision++; },
    pendingAsksBySession: {}, overviewResolvedRecords: [], overviewDeferredAt: {},
    bots: [], botSessions: [], botRequests: [], sessions: [], subSessions: [], taskSessions: [], archivedSessions: [], tasks: [], routines: [],
    botById: (h, id) => store.bots.find(b => b.hostId === h && b.id === id),
    hasCurrentBotList: () => false,
    resolveBotHomeHost: (worker, ref) => ref?.homeHostId || worker,
    resolveBotForSession: (worker, ref) => {
      if (!ref?.botId) return undefined;
      const home = store.resolveBotHomeHost(worker, ref);
      return store.hasPairedHost(home) ? store.botById(home, ref.botId) : undefined;
    },
    globalNeedItems: () => [], pendingBotDeliveries: () => [], refreshPendingAsks() {},
    openAgentInboxItems: () => kit.selectOpenAgentInboxItems(store.agentInboxState, Date.now(), null),
    doneAgentInboxItems: () => kit.selectDoneAgentInboxItems(store.agentInboxState, null),
    resolvePermissionWithReason: noWrite, markRequestAnsweredOptimistically: noWrite, answerAgentInbox: noWrite,
    recordOverviewResolved: noWrite, markAllAgentInboxRead: noWrite,
    requestHost: async (id, method) => { calls.push([id, method]); throw new Error('timeout'); },
    ...data,
  };
  const alerts = [];
  const page = open(YuyuNeedRoute, {
    store, palette: LIGHT_PALETTE, getUIContext: () => ({ showAlertDialog: alert => alerts.push(alert) }), ...props,
  });
  const child = mountedComponent(page, YuyuNeedPage);
  const close = () => { child?.aboutToDisappear?.(); page.aboutToDisappear(); };
  t.after(close);
  return { page, store, child, calls, alerts, events, connections, close, reconnect(id) {
    generation[id]++;
    for (const fn of connections) fn(id);
  } };
}


test('a cached sender can open links and older messages offline but cannot answer or mark read', t => {
  const opened = [];
  const old = { ...report('Earlier report'), id: 'old' };
  const url = 'https://example.invalid/report';
  const latest = { ...report('Current report'), createdAt: 3, link: { url, label: 'Report link' } };
  const { page, store } = mount(t, {
    hosts: [{ ...host('a'), online: false }],
    agentInboxState: kit.applyAgentInboxList(kit.createEmptyAgentInboxState(), 'a', [old, latest]),
    markInboxThread: () => assert.fail('must not mark read offline'),
  }, {
    targetHostId: 'a', targetId: 'msg:a/m',
    onOpenLink: link => opened.push(link), onSelectTarget: (host, id) => opened.push([host, id]),
  });
  const card = mountedComponent(page, YuyuInboxDetailPage);
  assert.equal(card.visitCurrent(), false);
  card.answersWait = false;
  const buttons = controls(page);
  const link = buttons.find(c => c.label.includes('Report link'));
  const earlier = buttons.find(c => c.label === old.title);
  assert.ok(link && earlier, JSON.stringify(buttons.map(c => c.label)));
  link.press();
  earlier.press();
  assert.deepEqual(opened, [url, ['a', 'msg:a/old']]);
  store.hostPairingKey = () => 'replaced';
  link.press();
  earlier.press();
  assert.equal(opened.length, 2);
});

test('phone and split layouts open a single exact request, ignore the second tap and reject stale rows', t => {
  for (const isWide of [false, true]) {
    const rows = [request('a'), request('b')];
    const selected = [], notices = [];
    const { child } = mount(t, {
      globalNeedItems: () => rows, showToast: text => notices.push(text),
    }, { isWide, onSelectTarget: (...args) => selected.push(args) });
    const [first, second] = child.view.waiting;
    child.onOpen(first);
    child.onOpen(first);
    child.onOpen(second);
    assert.deepEqual(selected, [['a', 'identical'], ['b', 'identical']]);
    rows[0].request.entry.permission.command = 'git diff';
    child.onOpen(first);
    assert.equal(selected.length, 2);
    assert.deepEqual(notices, [words.needWords('en').gone]);
  }
});

function detailFor(t, page, need) {
  page.targetHostId = need.hostId;
  page.targetId = need.id;
  page.sync();
  assert.deepEqual(page.selected, { hostId: need.hostId, key: need.id });
  const version = page.detailVersion();
  const detail = open(YuyuInboxDetailPage, {
    store: page.store, hostId: page.selected.hostId, rowId: page.selected.key, hostScope: page.selected.hostId,
    palette: page.palette, getUIContext: page.getUIContext,
    visitCurrent: () => !!page.stop && page.pageVisible && version === page.detailVersion(),
  });
  t.after(() => detail.aboutToDisappear());
  detail.answersWait = false;
  detail.drawn.id = detail.desk.idOf(detail.view.item);
  return detail;
}

test('a resolved notification still opens its own session or workflow without picking another approval', t => {
  for (const task of [false, true]) {
    const opened = [];
    const item = { ...request('a'), id: 'a/s::another' };
    const source = { id: 'a/s', hostId: 'a' };
    const { page, store } = mount(t, {
      hosts: [host('a'), host('b')],
      tasks: ['a', 'b'].map(hostId => ({ hostId, id: 'one' })),
      findSession: id => id === source.id ? source : undefined,
      globalNeedItems: () => [item],
    }, {
      targetHostId: 'a', targetId: task ? 'a/task/one' : 'a/s::gone',
      onOpenSession: id => opened.push(id), onOpenTask: (host, id) => opened.push([host, id]),
    });
    assert.equal(page.selected.key, '');
    const button = controls(page).find(c => c.label === (task ? 'Open task' : 'Open session'));
    assert.ok(button, textOn(page));
    button.press();
    assert.deepEqual(opened, [task ? ['a', 'one'] : 'a/s']);
    store.tasks = store.tasks.filter(row => row.hostId !== 'a');
    store.findSession = () => undefined;
    button.press();
    assert.equal(opened.length, 1);
    assert.ok(!controls(page).some(c => c.label === 'Open task' || c.label === 'Open session'));
  }
});

test('request links match the actual request on one computer and never fall back to the first result', t => {
  const rows = [request('a'), request('b')];
  const { page } = mount(t, { globalNeedItems: () => rows });
  page.targetId = 'token';
  page.sync();
  assert.equal(page.selected.key, '');
  page.targetHostId = 'b';
  page.sync();
  assert.deepEqual(page.selected, { hostId: 'b', key: rows[1].id });
  rows.shift();
  page.targetHostId = 'a';
  page.sync();
  assert.equal(page.selected.key, '');
});

test('ambiguous legacy request and session links return to the list even after a late request expansion', t => {
  for (const id of ['entry', 'token', 's', 'a/s']) {
    const rows = [{ ...request('a'), id: 'a/s::one' }, { ...request('a'), id: 'a/s::two' }];
    const selections = [];
    const { page, child, store } = mount(t, {
      hosts: [host('a')], agentInboxState: kit.applyAgentInboxList(kit.createEmptyAgentInboxState(), 'a', []),
      globalNeedItems: () => rows,
    }, { onSelectTarget: (...target) => selections.push(target) });
    page.targetHostId = 'a';
    page.targetId = id;
    if (id === 'a/s') {
      store.globalNeedItems = () => [{ ...request('a'), id, request: undefined }];
      page.sync();
      assert.equal(page.selected.key, id);
      store.globalNeedItems = () => rows;
    }
    page.sync();
    assert.equal(page.selected.key, '');
    assert.deepEqual(selections, [['', '']]);
    page.targetHostId = '';
    page.targetId = '';
    page.sync();
    child.update();
    assert.equal(child.view.waiting.length, 2);
  }
});

test('an open Bot hand-off stays accessible after a later report, even when muted', t => {
  for (const muted of [false, true]) {
    const ask = { ...report('Choose'), botId: 'bot', kind: 'hand_off', id: 'ask' };
    const newer = { ...report('Progress'), botId: 'bot', createdAt: 2 };
    const state = kit.applyAgentInboxList(kit.createEmptyAgentInboxState(), 'a', [ask, newer]);
    if (muted) state.mutedByHost = new Map([['a', [{ kind: 'bot', id: 'bot' }]]]);
    const opened = [];
    const { child } = mount(t, {
      hosts: [host('a')], bots: [{ id: 'bot', hostId: 'a' }], agentInboxState: state,
      markInboxThread: async () => opened.push('read'),
    }, { onOpenBot: () => opened.push('bot'), onSelectTarget: (...args) => opened.push(args) });
    child.onOpen(child.view.messages[0]);
    assert.deepEqual(opened, [['a', muted ? 'msg:a/m' : 'msg:a/ask']]);
  }
});

test('a waiting sender opens the unanswered hand-off ahead of a later report', t => {
  const handOff = { ...report('Decide'), kind: 'hand_off', id: 'ask', createdAt: 1 };
  const newer = { ...report('Status'), id: 'info', createdAt: 2 };
  const opened = [];
  const { child } = mount(t, {
    hosts: [host('a')], agentInboxState: kit.applyAgentInboxList(kit.createEmptyAgentInboxState(), 'a', [handOff, newer]),
  }, { onSelectTarget: (...args) => opened.push(args) });
  const [row] = child.view.messages;
  assert.equal(row.title, 'Decide');
  child.onOpen(row);
  assert.deepEqual(opened, [['a', 'msg:a/ask']]);
});

test('sender actions still apply once each five seconds after the list was drawn', async t => {
  let now = 10000;
  t.mock.method(Date, 'now', () => now);
  const writes = [];
  const { page, child } = mount(t, {
    hosts: [host('a')],
    markInboxThread: async (thread, unread) => { writes.push([thread.latest.id, unread]); return true; },
    changeInboxSender: async (thread, action) => { writes.push([thread.latest.id, action]); return true; },
    removeInboxSender: async thread => { writes.push([thread.latest.id, 'remove']); return async () => true; },
  });
  const { thread } = child.view.messages[0];
  now += 5000;
  for (const action of ['read', 'unread', 'mute', 'remove']) await page.threadAction(thread, action);
  assert.deepEqual(writes, [['m', false], ['m', true], ['m', 'mute'], ['m', 'remove']]);
});

test('five seconds alone do not replace the inbox list view', t => {
  let now = 10000;
  t.mock.method(Date, 'now', () => now);
  const { child } = mount(t, { hosts: [host('a')] });
  const drawn = child.view;
  assert.equal(drawn.messages[0].thread.latest.id, 'm');
  now += 5000;
  child.update();
  assert.strictEqual(child.view, drawn);
});

test('a new message invalidates actions from the previous sender row even at the same instant', async t => {
  t.mock.method(Date, 'now', () => 10000);
  const stale = () => assert.fail('an old row must not change a newer message');
  const { page, store, child } = mount(t, {
    hosts: [host('a')], markInboxThread: stale, changeInboxSender: stale, removeInboxSender: stale,
  });
  const { thread } = child.view.messages[0];
  store.agentInboxState = kit.applyAgentInboxEvent(store.agentInboxState, 'a',
    { item: { ...report('Newer'), createdAt: 3, id: 'after' } });
  child.update();
  const current = child.view.messages[0].thread;
  assert.equal(current.id, thread.id);
  assert.equal(current.latest.id, 'after');
  for (const action of ['read', 'unread', 'mute', 'remove']) await page.threadAction(thread, action);
});

test('sender read follows foreground and leaves a new message unread while the original is open', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1800000000000 });
  const writes = [];
  const { page, store } = mount(t, {
    hosts: [host('a')], markInboxThread: async (thread, unread) => { writes.push([thread.latest.id, unread]); return true; },
  });
  page.targetHostId = 'a';
  page.targetId = 'msg:a/m';
  page.foreground = false;
  page.sync();
  assert.deepEqual(writes, []);
  page.foreground = true;
  page.sync();
  page.sync();
  assert.deepEqual(writes, [['m', false]]);
  const shown = store.inboxThreads()[0];
  t.mock.timers.tick(1000);
  await page.threadAction(shown, 'unread');
  page.sync();
  assert.deepEqual(writes, [['m', false], ['m', true]]);
  store.agentInboxState = kit.applyAgentInboxEvent(store.agentInboxState, 'a',
    { item: { ...report('Newer'), createdAt: 3, id: 'after' } });
  page.sync();
  await page.threadAction(shown, 'read');
  assert.deepEqual(writes, [['m', false], ['m', true]]);
});

test('complete individual requests can be allowed once without granting a list or batch action', t => {
  for (const flag of ['clippedDetails', 'mustAsk', 'risky', 'destructive']) {
    const row = request('a', ['risky', 'destructive'].includes(flag) ? flag : 'safe');
    const perm = row.request.entry.permission;
    if (flag === 'clippedDetails') perm.clippedDetails = ['command'];
    if (flag === 'mustAsk') perm.mustAsk = true;
    perm.options.push({ kind: 'allow_always', optionId: 'always', label: 'Always' });
    const { page } = mount(t, { globalNeedItems: () => [row] });
    const detail = detailFor(t, page, row);
    const actions = () => detail.permissionActions(row, perm).map(action => action.id);
    assert.equal(actions().includes('once'), flag !== 'clippedDetails', flag);
    assert.deepEqual(scope.choosePermissions(page.store, [row], true, 'en', () => () => true), []);
    assert.equal(kit.isBatchSafePermission(row.request), false);
    if (flag === 'clippedDetails') assert.ok(actions().includes('open_session'));
    detail.setTargetOpen(perm, true);
    assert.equal(actions().includes('once'), flag !== 'clippedDetails');
    assert.ok(!actions().includes('always'));
    assert.ok(actions().includes('deny'));
  }
});

test('a queued inline permission cannot follow an old card across a change of owner, connection or request', async t => {
  for (const change of ['owner', 'account', 'pair', 'connection', 'lock', 'option', 'leave', 'unchanged']) {
    const { store: real } = openApp(new Map(), { HostRequestNotStarted, IOS_PARITY_UI: true });
    real.hostPairingKey = id => 'pair-' + id;
    const gate = Promise.withResolvers();
    const writes = [];
    const queued = [];
    const client = new HostSessions('a', 'Computer', async (raw, _upload, _receive, current, mode) => {
      const req = JSON.parse(raw);
      queued.push(mode);
      await gate.promise;
      if (!current()) throw new Error('offline');
      writes.push(req.params.requestId);
      client.receive({ type: 'response', id: req.id, result: null });
    }, () => {});
    t.after(() => client.close());
    const row = request('a');
    real.clients.set('a', client);
    real.hostOnline = () => true;
    real.botWorkApprovalRouteFor = () => undefined;
    real.globalNeedItems = () => [row];
    const { page, store, reconnect, close } = mount(t, {
      hosts: [host('a')], globalNeedItems: real.globalNeedItems,
    }, { isWide: true });
    const detail = detailFor(t, page, row);
    const check = detail.checkFor(detail.view.item);
    const pending = real.resolvePermission('a/s', 'token', 'no', undefined, check);
    assert.deepEqual(queued, ['guarded']);
    if (change === 'owner') store.workflowOwner = () => 'another';
    if (change === 'account') session.sessionGeneration++;
    if (change === 'pair') store.hostPairingKey = () => 'other';
    if (change === 'connection') reconnect('a');
    if (change === 'lock') securityLock.lockCount++;
    if (change === 'option') row.request.entry.permission.options[1].label = 'Changed';
    if (change === 'leave') close();
    gate.resolve();
    await pending;
    assert.deepEqual(writes, change === 'unchanged' ? ['token'] : [], change);
    if (change !== 'unchanged') assert.throws(() => check('token'), kit.AnswerNotShown);
  }
});

test('a replacement request with the same visible title and IDs receives a fresh inline check', t => {
  const first = request('a');
  const next = request('a');
  next.request.entry.createdAt++;
  let row = first;
  const { page, child } = mount(t, { globalNeedItems: () => [row] }, { isWide: true });
  const initial = detailFor(t, page, first);
  const original = initial.checkFor(initial.view.item);
  original('token');
  row = next;
  child.update();
  assert.throws(() => original('token'), kit.AnswerNotShown);
  const replacement = detailFor(t, page, next);
  replacement.checkFor(replacement.view.item)('token');
});

test('opening the source releases the inline check without releasing an already queued answer', async t => {
  const { store: real } = openApp(new Map(), { HostRequestNotStarted, IOS_PARITY_UI: true });
  real.hostPairingKey = id => 'pair-' + id;
  const gates = [];
  const client = new HostSessions('a', 'Computer', async (raw, _upload, _receive, current, mode) => {
    const gate = Promise.withResolvers();
    gates.push({ current, mode, gate });
    await gate.promise;
    if (!current()) throw new HostRequestNotStarted('changed');
    client.receive({ type: 'response', id: JSON.parse(raw).id, result: null });
  }, () => {});
  t.after(() => client.close());
  const row = request('a');
  real.clients.set('a', client);
  real.hostOnline = () => true;
  real.botWorkApprovalRouteFor = () => undefined;
  const { page } = mount(t, {
    hosts: [host('a')], globalNeedItems: () => [row],
  }, { isWide: true });
  const detail = detailFor(t, page, row);
  const inline = real.resolvePermission('a/s', 'token', 'no', undefined, detail.checkFor(detail.view.item));
  page.pageVisible = false;
  textOn(page);
  const source = real.resolvePermission('a/s', 'token', 'no');
  const allowed = gates.map(g => g.current());
  for (const g of gates) g.gate.resolve();
  await assert.rejects(inline, HostRequestNotStarted);
  assert.deepEqual(await source, {});
  assert.deepEqual(allowed, [false, true]);
  assert.deepEqual(gates.map(g => g.mode), ['guarded', 'guarded']);
});

function inlineAnswers(t, verify, send, enabled = true) {
  const prompts = [];
  const writes = [];
  const { store } = openApp(new Map(), {
    HostRequestNotStarted, IOS_PARITY_UI: enabled,
    notificationController: { snapshot: () => ({ prefs: { requireAuthBeforeAllow: !!verify } }) },
    securityLock: { ...securityLock, verifySensitiveAction: title => { prompts.push(title); return verify(); } },
  });
  const client = new HostSessions('h1', 'Mac', async (raw, _upload, _receive, current, mode) => {
    if (current && !current()) throw new HostRequestNotStarted('changed');
    const message = JSON.parse(raw);
    writes.push(message);
    if (send) return send(client, message, mode, current);
    client.receive({ type: 'response', id: message.id, result: null });
  }, () => {});
  t.after(() => client.close());
  store.clients.set('h1', client);
  store.installApprovalCheck('h1', client);
  store.hostPairingKey = id => 'pair-' + id;
  store.hostOnline = () => true;
  store.botWorkApprovalRouteFor = () => undefined;
  store.permissionForAnswer = () => request('h1').request.entry.permission;
  return { store, client, prompts, writes };
}

test('inline grants ask for verification once and a refusal never asks', async t => {
  const { store, client, prompts, writes } = inlineAnswers(t, async () => 'canceled');
  const row = request('h1');
  const cases = [
    ['settings.answerChange', 'change', 'keep'],
    ['surfaces.answerAccess', 'allow', 'deny'],
    ['devices.answerAccess', 'session', 'deny'],
    ['devices.answerAccess', 'always', 'deny'],
    ['sessions.answerProjectMcp', 'all', 'skip'],
    ['sessions.answerProjectHooks', 'use', 'skip'],
    ['market.answerExtensionChange', 'confirm', 'decline'],
    ['market.answerMcpChange', 'confirm', 'decline'],
    ['bots.answerChange', 'confirm', 'decline'],
    ['sessions.answerBotTargetAccess', 'allow_permanent', 'decline'],
    ['sessions.answerBotSshAccess', 'allow_once', 'decline'],
    ['sessions.answerSshAccess', 'allow_readonly', 'deny'],
    ['sessions.answerSshExec', 'run', 'deny'],
    ['sessions.answerSshRollout', 'continue', 'stop'],
    ['routines.answerChange', 'confirm', 'decline'],
    ['computer.answerApp', 'always', 'deny'],
    ['browser.answerOrigin', 'project', 'deny'],
    ['decisions.answer', 'pick', 'revise', 'kind'],
  ];
  for (const [method, positive, negative, field = 'decision'] of cases) {
    const send = value => client.call(client.wire.request(method, { sessionId: 's', entryId: 'entry', [field]: value }));
    const before = prompts.length;
    await assert.rejects(send(positive), HostRequestNotStarted, method);
    assert.equal(prompts.length, before + 1, method);
    assert.equal(writes.length, 0, method);
    await send(negative);
    assert.equal(prompts.length, before + 1, method);
    assert.equal(writes.shift().params[field], negative);
  }
  const count = prompts.length;
  await store.resolvePermission('h1/s', 'token', 'yes');
  assert.equal(prompts.length, count + 1);
  assert.equal(writes.length, 0);
  await store.resolvePermission('h1/s', 'token', 'no');
  assert.equal(prompts.length, count + 1);
  assert.equal(writes.shift().params.optionId, 'no');
  await assert.rejects(client.call(client.wire.respondWithValues('s', 'token', {})), HostRequestNotStarted);
  assert.equal(prompts.length, count + 2);
  await client.call(client.wire.answer('s', 'token', []));
  assert.equal(prompts.length, count + 2);
  assert.deepEqual(writes.shift().params.answers, []);
});

test('resuming an inline delivery verifies just like merging or opening a PR', async t => {
  const { store, client, prompts, writes } = inlineAnswers(t, async () => 'canceled');
  const row = request('h1');
  row.request = kit.waitingOpenRequests([{
    id: 'entry', kind: 'bot_delivery', createdAt: 100,
    botDelivery: { requestId: 'delivery', delivery: { steps: [{ kind: 'merge', state: 'failed' }] } },
  }])[0];
  assert.equal(row.request.kind, 'bot_delivery');
  const answer = action => client.call(client.wire.botDeliveryAction('delivery', action));
  for (const action of ['merge', 'push_pr', 'continue']) {
    await assert.rejects(answer(action), HostRequestNotStarted, action);
  }
  await answer('hold');
  await answer('discard');
  assert.equal(prompts.length, 3);
  assert.deepEqual(writes.map(r => r.params.action), ['hold', 'discard']);
});

test('task approval and human outcomes require verification, sending back does not', async t => {
  const { store, writes, prompts } = inlineAnswers(t, async () => 'canceled');
  const current = () => true;
  await assert.rejects(store.reviewTaskRound('h1', 'task', 'round', true, undefined, current));
  await assert.rejects(store.answerTaskStep('h1', 'task', 'round', 'go', undefined, current));
  assert.deepEqual([prompts.length, writes.length], [2, 0]);
  // The fake returns no task view, but the refusal must have reached it.
  await assert.rejects(store.reviewTaskRound('h1', 'task', 'round', false, 'fix', current), /Missing task view/);
  assert.equal(prompts.length, 2);
  assert.deepEqual(writes.map(r => r.params.approve), [false]);
});

test('inline approval verifies before dispatch and checks the same target after the prompt', async t => {
  for (const unchanged of [true, false]) {
    const gate = Promise.withResolvers();
    const { store, prompts, writes } = inlineAnswers(t, () => gate.promise);
    let current = true;
    const pending = assert.rejects(store.reviewTaskRound('h1', 'task', 'round', true, undefined, () => current),
      unchanged ? /Missing task view/ : HostRequestNotStarted);
    const before = [prompts.length, writes.length];
    current = unchanged;
    gate.resolve('success');
    await pending;
    assert.deepEqual(before, [1, 0]);
    assert.deepEqual(writes.map(r => r.params.roundId), unchanged ? ['round'] : []);
  }
});

function pagerRow(kind) {
  const row = request('h1');
  const fields = {
    device: { kind: 'device_access', deviceAccess: { id: 'entry', deviceName: 'Phone' } },
    target: { kind: 'bot_target_access', botTargetAccess: { id: 'entry', level: 'full', expiresAt: 0,
      botName: 'Reader', hostName: 'Work', availableProjects: [], existingProjects: [] } },
    bot: { kind: 'bot_change', botChange: { id: 'entry', action: 'create', expiresAt: 0,
      bot: { name: 'Reader', description: '', agentId: 'agent', grants: [], limits: {
        maxConcurrent: null, maxDaily: null, timeLimitMinutes: null } } } },
    surface: { kind: 'surface_access', surfaceAccess: { id: 'entry', surface: 'terminal', targetName: 'Terminal' } },
    settings: { kind: 'settings_change', settingsChange: { id: 'entry', asked: true,
      items: [{ name: 'fontSize', before: 14, after: 16 }] } },
  };
  row.request = kit.waitingOpenRequests([{ id: 'entry', createdAt: 100, ...fields[kind] }])[0];
  return row;
}

function permissionPair() {
  const second = request('h1', 'safe', 'another');
  second.id = 'second';
  second.askedAt = 90;
  second.request.id = second.request.entryId = second.request.entry.id = 'second';
  second.request.entry.permission.command = 'ls';
  return [request('h1'), second];
}

function needPager(t, rows, { verify, send, enabled = true } = {}) {
  const f = inlineAnswers(t, verify, send, enabled);
  const { store } = f;
  const { RequestSheet } = load('components/RequestSheet.ets', {
    ...scope, IOS_PARITY_UI: enabled, accountSession: session, accountScopeKey: () => 'one',
  });
  const { RequestDock } = load('components/RequestDock.ets', {
    ...scope, ...botFeedback, ...requestFeedback, IOS_PARITY_UI: enabled, PendingActionTracker, showAppToast() {},
  });
  Object.assign(store, {
    globalNeedItems: () => rows, refreshPendingAsks() {}, sessionOutputsFor() {}, refreshSessionOutputs() {},
    pendingAsksBySession: { 'h1/s': { requests: rows.map(row => row.request), readKey: 'first' } },
    markRequestAnsweredOptimistically() {}, showToast() {}, clearActionIssue() {}, requestsMayDiffer() {},
    agentNameForHost: () => 'Agent',
  });
  function show() {
    store.openRequestSheet(rows[0].id, null, 'all', rows);
    assert.ok(store.requestSheetOpen);
    const sheet = open(RequestSheet, {
      store, palette: LIGHT_PALETTE, lang: 'en', initialItemId: store.requestSheetStartId,
      scopeHostId: store.requestSheetScopeHostId, inboxFilter: store.requestSheetFilter,
      onDismiss: () => store.closeRequestSheet(),
    });
    t.after(() => sheet.aboutToDisappear());
    function shownDock() {
      docks.length = 0;
      sheet.answersWait = false;
      textOn(sheet);
      assert.ok(docks.length);
      const dock = Object.assign(new RequestDock.struct(), docks.at(-1), { onAnswered() {} });
      if (dock.current().kind === 'bot_target_access') dock.botGrantLevel = 'full';
      dock.secondTap.choose(kit.requestAnswerId(dock.current()));
      return action => dock.runAction(dock.current(), action);
    }
    return { sheet, answer: shownDock(), shownDock };
  }
  return { ...f, show };
}

for (const [kind, allow, method] of [
  ['device', 'session', 'devices.answerAccess'],
  ['surface', 'allow', 'surfaces.answerAccess'],
  ['settings', 'change', 'settings.answerChange'],
]) {
  test('the need pager verifies ' + kind + ' before allowing and permits a retry after cancellation', async t => {
    let result = 'canceled';
    const f = needPager(t, [pagerRow(kind)], { verify: async () => result });
    const { answer } = f.show();
    await answer(allow);
    assert.equal(f.prompts.length, 1);
    assert.equal(f.writes.length, 0);
    result = 'success';
    await answer(allow);
    assert.equal(f.prompts.length, 2);
    assert.deepEqual(f.writes.map(m => [m.method, m.params.decision]), [[method, allow]]);
  });
}

test('the need pager never prompts for a refusal', async t => {
  for (const [kind, refusal] of [['device', 'deny'], ['surface', 'deny'], ['settings', 'keep']]) {
    const f = needPager(t, [pagerRow(kind)], { verify: async () => 'canceled' });
    await f.show().answer(refusal);
    assert.equal(f.prompts.length, 0);
    assert.deepEqual(f.writes.map(m => m.params.decision), [refusal]);
  }
});

test('the legacy request pager uses the same approval check', async t => {
  const f = needPager(t, [pagerRow('device')], { enabled: false, verify: async () => 'canceled' });
  await f.show().answer('session');
  assert.equal(f.prompts.length, 1);
  assert.equal(f.writes.length, 0);
});

test('the need pager drops the original grant after changing page, request, owner or connection', async t => {
  for (const change of ['swipe', 'reopen', 'replace', 'account', 'pair', 'session', 'lock', 'background', 'unrelated']) {
    const first = pagerRow('device');
    const rows = [first, permissionPair()[1]];
    const gate = Promise.withResolvers();
    const f = needPager(t, rows, { verify: () => gate.promise });
    const { sheet, answer } = f.show();
    const pending = answer('session');
    await tick();
    assert.equal(f.prompts.length, 1, change);
    if (change === 'swipe') { sheet.step(1); sheet.step(-1); }
    if (change === 'reopen') { f.store.closeRequestSheet(); f.store.openRequestSheet(first.id); }
    if (change === 'replace') first.request.entry.deviceAccess.deviceName = 'Other phone';
    if (change === 'account') session.sessionGeneration++;
    if (change === 'pair') f.store.hostPairingKey = () => 'different';
    if (change === 'session') f.store.hostConnectionGeneration = () => 999;
    if (change === 'lock') securityLock.lockCount++;
    if (change === 'background') sheet.hostForeground = false;
    if (change === 'unrelated') rows[1].title = 'New title';
    sheet.onItemsChanged();
    gate.resolve('success');
    await pending;
    assert.equal(f.writes.length, change === 'unrelated' ? 1 : 0, change);
  }
});

test('the need pager binds a queued grant to the original visit through the first write', async t => {
  for (const change of ['swipe', 'close', 'pair', 'account', 'other']) {
    const gate = Promise.withResolvers();
    const sent = [];
    const f = needPager(t, [pagerRow('surface'), permissionPair()[1]], {
      verify: async () => 'success',
      async send(client, message, mode, current) {
        await gate.promise;
        if (!current()) throw new HostRequestNotStarted('changed');
        sent.push([message.method, mode]);
        client.receive({ type: 'response', id: message.id, result: null });
      },
    });
    const { sheet, answer } = f.show();
    const pending = answer('allow');
    await tick();
    assert.equal(f.writes.length, 1);
    if (change === 'swipe') sheet.step(1);
    if (change === 'close') sheet.onDismiss();
    if (change === 'pair') f.store.hostPairingKey = () => 'another';
    if (change === 'account') session.sessionGeneration++;
    if (change === 'other') sheet.onItemsChanged();
    gate.resolve();
    await pending;
    assert.deepEqual(sent, change === 'other' ? [['surfaces.answerAccess', 'noReplay']] : [], change);
  }
});

test('the need pager renews the check when the next card replaces the previous request', async t => {
  const first = pagerRow('device');
  const f = needPager(t, [first, permissionPair()[1]], { verify: async () => 'success' });
  const { sheet, answer, shownDock } = f.show();
  sheet.step(1);
  sheet.step(-1);
  await answer('session');
  assert.equal(f.prompts.length, 0);
  await shownDock()('session');
  assert.equal(f.prompts.length, 1);
  assert.deepEqual(f.writes.map(m => m.method), ['devices.answerAccess']);
  Object.assign(first, pagerRow('settings'));
  sheet.onItemsChanged();
  await shownDock()('change');
  assert.equal(f.prompts.length, 2);
  assert.equal(f.writes.at(-1).method, 'settings.answerChange');
});

for (const [kind, action, method] of [['bot', 'confirm', 'bots.answerChange'],
  ['target', 'allow_once', 'sessions.answerBotTargetAccess']]) {
  test('the need pager verifies ' + kind + ' once and checks the visit after the prompt', async t => {
    for (const leave of [false, true]) {
      const gate = Promise.withResolvers();
      const f = needPager(t, [pagerRow(kind)], { verify: () => gate.promise });
      const { sheet, answer } = f.show();
      const pending = answer(action);
      await tick();
      if (leave) { sheet.onDismiss(); sheet.aboutToDisappear(); }
      gate.resolve('success');
      await pending;
      assert.equal(f.prompts.length, 1);
      assert.deepEqual(f.writes.map(m => m.method), leave ? [] : [method]);
    }
  });
}

function taskCard(t, kind = 'review', data = {}) {
  const summary = { id: 'task', updatedAt: 123, needsYou: true, steps: [] };
  const first = { kind, stepId: 'start', roundId: 'round' };
  const view = { summary, needs: [first], rounds: [],
    fullWorkflow: { steps: [{ id: 'start', name: 'First step', outcomes: [{ name: 'go' }] }] } };
  const row = { ...request('a'), id: 'a/task/task', sessionId: undefined, kind: 'task', task: summary, request: undefined };
  const f = mount(t, {
    hosts: [host('a'), host('b')], agentInboxState: { byKey: {}, loadedHosts: { a: true, b: true } },
    globalNeedItems: () => [row], taskViewFor: () => view, loadTaskView() {}, ...data,
  }, { isWide: true, targetHostId: row.hostId, targetId: row.id });
  const dock = () => mountedComponent(f.page, scope.TaskDock);
  const type = note => all(f.page, 'TextInput').find(field => field.onChange).onChange[0](note);
  return { ...f, dock, type, row, view };
}

test('reconnecting the same pairing renews task buttons but only a new pairing loses the note', t => {
  const f = taskCard(t, 'review', { overviewResolutionScope(id) { return this.hostPairingKey(id); } });
  const original = f.dock();
  f.type('please explain');
  assert.equal(original.noteText, 'please explain');
  f.reconnect('b');
  assert.ok(f.dock() === original);
  assert.equal(f.dock().noteText, 'please explain');
  f.reconnect('a');
  assert.notEqual(f.dock(), original);
  // yuyu: A fresh connection invalidates old buttons. The note belongs to the paired host and round.
  assert.equal(f.dock().noteText, 'please explain');
  f.store.hostPairingKey = id => 'other-' + id;
  f.page.sync();
  assert.equal(f.dock().noteText, '');
});

test('a card follows its own pairing, Bot home and lock, independent of other computers', t => {
  const row = { ...request('a'), botHomeHostId: 'b' };
  const { page, store, reconnect } = mount(t, {
    hosts: [host('a'), host('b'), { ...host('c'), online: true }], globalNeedItems: () => [row],
    agentInboxState: { byKey: {}, loadedHosts: { a: true, b: true, c: true } },
  }, { isWide: true, targetHostId: row.hostId, targetId: row.id });
  const card = () => mountedComponent(page, YuyuInboxDetailPage);
  let original = card();
  reconnect('c');
  assert.ok(card() === original);
  reconnect('b');
  assert.notEqual(card(), original);
  original = card();
  store.hostPairingKey = id => id === 'a' ? 'replaced' : 'pair-' + id;
  page.sync();
  assert.notEqual(card(), original);
  original = card();
  securityLock.lockCount++;
  page.sync();
  assert.notEqual(card(), original);
});

function taskButton(f, action) {
  const sheet = mountedComponent(f.page, YuyuInboxDetailPage);
  sheet.answersWait = false;
  f.dock().answersWait = false;
  const button = controls(f.page).find(c => c.label === action);
  assert.ok(button, action);
  return button;
}

test('a held workflow answer can be undone without losing its note when leaving and returning', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  let undo;
  const f = taskCard(t, 'review', {
    showToast: (_text, _label, action) => { if (action) undo = action; },
    reviewTaskRound: (...args) => writes.push(args),
  });
  f.type('needs work');
  taskButton(f, 'reply Send back').press();
  t.mock.timers.tick(4999);
  assert.deepEqual(writes, []);
  undo();
  await tick();
  f.page.targetId = '';
  textOn(f.page);
  f.page.targetId = f.row.id;
  assert.equal(f.dock().noteText, 'needs work');
  taskButton(f, 'reply Send back').press();
  f.view.needs[0].roundId = 'replacement';
  t.mock.timers.tick(5000);
  await tick();
  assert.deepEqual(writes, []);
});

for (const [kind, label, choice] of [['review', 'reply Send back', false], ['review', 'check Approve', true],
  ['person', 'go', 'go']]) {
  test('a held ' + label + ' survives leaving the task unless undone or no longer current', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    for (const change of ['leave', 'undo', 'pair', 'lock', 'round']) {
      const writes = [];
      let undo;
      const answer = (...args) => writes.push(args.slice(0, 5));
      const f = taskCard(t, kind, {
        overviewResolutionScope(id) { return this.hostPairingKey(id); },
        reviewTaskRound: answer, answerTaskStep: answer,
        showToast: (_text, _label, action) => { if (action) undo = action; },
      });
      f.type('my note');
      taskButton(f, label).press();
      f.page.targetId = '';
      assert.equal(f.dock(), undefined);
      t.mock.timers.tick(4999);
      assert.deepEqual(writes, []);
      if (change === 'undo') undo();
      if (change === 'pair') f.store.hostPairingKey = id => 'other-' + id;
      if (change === 'lock') securityLock.lockCount++;
      if (change === 'round') f.view.needs[0].roundId = 'next';
      t.mock.timers.tick(1);
      await tick();
      assert.deepEqual(writes, change === 'leave' ? [['a', 'task', 'round', choice, 'my note']] : [], change);
      assert.equal(f.store.inboxTaskWrites.size, 0);
    }
  });

  test('inline ' + label + ' keeps the note through failure and clears it only on success', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
    const sent = [];
    const gate = Promise.withResolvers();
    const answer = async (...args) => {
      sent.push(args.slice(2, 5));
      if (sent.length === 1) throw new HostCallError('method_not_found', 'unavailable');
      return gate.promise;
    };
    const f = taskCard(t, kind, { reviewTaskRound: answer, answerTaskStep: answer });
    f.type('  check the result  ');
    taskButton(f, label).press();
    t.mock.timers.tick(5000);
    await tick();
    assert.deepEqual(sent, [['round', choice, 'check the result']]);
    assert.equal(f.dock().noteText, '  check the result  ');
    taskButton(f, label).press();
    t.mock.timers.tick(5000);
    await tick();
    assert.deepEqual(sent[1], sent[0]);
    assert.equal(f.dock().noteText, '  check the result  ');
    gate.resolve(f.view);
    await tick();
    assert.equal(f.dock().noteText, '');
  });
}

test('backgrounding cancels a held answer and reports it on return without dropping the draft', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const away of [100, 5000]) {
    const writes = [], notices = [];
    const f = taskCard(t, 'review', {
      inForeground: true,
      reviewTaskRound: (...args) => writes.push(args),
      showToast(text) { if (this.inForeground) notices.push(text); },
    });
    f.type('try again');
    taskButton(f, 'reply Send back').press();
    notices.length = 0;
    f.store.inForeground = f.page.foreground = false;
    f.store.approvalEpoch++;
    textOn(f.page);
    t.mock.timers.tick(away);
    await tick();
    f.store.inForeground = f.page.foreground = true;
    for (const listener of f.connections) listener('');
    textOn(f.page);
    t.mock.timers.tick(5000);
    await tick();
    assert.deepEqual(writes, [], String(away));
    assert.deepEqual(notices, [words.needWords('en').taskChanged]);
    assert.equal(f.dock().noteText, 'try again');
  }
});

test('a task note survives an unsent answer and a late success leaves newer typing alone', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const gate = Promise.withResolvers();
  const notes = [];
  const f = taskCard(t, 'review', { reviewTaskRound: (...args) => { notes.push(args[4]); return gate.promise; } });
  f.type('review comment');
  f.store.inForeground = false;
  taskButton(f, 'reply Send back').press();
  await tick();
  assert.deepEqual(notes, []);
  assert.equal(f.dock().noteText, 'review comment');
  f.store.inForeground = true;
  taskButton(f, 'reply Send back').press();
  t.mock.timers.tick(5000);
  await tick();
  assert.deepEqual(notes, ['review comment']);
  f.type('a newer draft');
  gate.resolve(f.view);
  await tick();
  assert.equal(f.dock().noteText, 'a newer draft');
});

test('retyping the same note during Overview hold keeps it in both the dock and store', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const gate = Promise.withResolvers();
  const notes = [];
  const f = taskCard(t, 'review', { reviewTaskRound: (...args) => { notes.push(args[4]); return gate.promise; } });
  f.type('same note');
  taskButton(f, 'reply Send back').press();
  t.mock.timers.tick(5000);
  await tick();
  assert.deepEqual(notes, ['same note']);
  // The same words typed again while the answer is held or in flight are a new note, which must survive its success.
  f.type('same not');
  f.type('same note');
  gate.resolve(f.view);
  await tick();
  assert.equal(f.dock().noteText, 'same note');
  f.page.targetId = '';
  textOn(f.page);
  f.page.targetId = f.row.id;
  assert.equal(f.dock().noteText, 'same note');
});

test('a note that went from Overview is dropped though its page was left and opened again meanwhile', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = taskCard(t, 'review', { reviewTaskRound: async () => f.view });
  f.type('my note');
  taskButton(f, 'reply Send back').press();
  f.page.targetId = '';
  textOn(f.page);
  f.page.targetId = f.row.id;
  // A field reports the words it comes up with, too, which nobody typed.
  f.type(f.dock().noteText);
  assert.equal(f.dock().noteText, 'my note');
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(f.store.inboxNotes.size, 0);
});

test('the Overview dock follows a note changed on its document page', t => {
  const f = taskCard(t, 'review', { workflowNoteRevision: 0 });
  f.type('draft');
  const [key] = f.store.inboxNotes.keys();
  f.store.inboxNotes.set(key, { text: 'changed on the page' });
  f.store.workflowNoteRevision++;
  assert.equal(f.dock().noteText, 'changed on the page');
});

test('a wide task shows the first review or person step and rechecks that round before writing', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const kind of ['review', 'person']) {
    const summary = { id: 'task', updatedAt: 123, needsYou: true, steps: [] };
    const first = { kind, stepId: 'start', roundId: 'first' };
    let view = { summary, needs: [first, { ...first, roundId: 'next' }], rounds: [],
      fullWorkflow: { steps: [{ id: 'start', name: 'First step', outcomes: [{ name: 'go' }] }] } };
    const row = { ...request('a'), sessionId: undefined, kind: 'task', task: summary, request: undefined };
    const reads = [];
    const writes = [];
    const answer = (...args) => writes.push(args);
    const { page, child } = mount(t, {
      hosts: [host('a')], globalNeedItems: () => [row], taskViewFor: () => view,
      loadTaskView: (...args) => reads.push(args), reviewTaskRound: answer, answerTaskStep: answer,
    }, { isWide: true, targetHostId: row.hostId, targetId: row.id });
    const dock = mountedComponent(page, scope.TaskDock);
    assert.ok(dock);
    assert.deepEqual(dock.taskView.needs, [first]);
    assert.deepEqual(reads, [['a', 'task', 123]]);
    dock.noteText = 'fix';
    const button = taskButton({ page, child, dock: () => dock }, kind === 'review' ? 'reply Send back' : 'go');
    button.press();
    t.mock.timers.tick(5000);
    await tick();
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].slice(0, -1), ['a', 'task', 'first', kind === 'review' ? false : 'go', 'fix']);
    const current = writes[0].at(-1);
    assert.equal(current(), true);
    view = { ...view, needs: view.needs.slice(1) };
    assert.equal(current(), false);
    button.press();
    t.mock.timers.tick(5000);
    await tick();
    assert.equal(writes.length, 1);
  }
});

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

function approvals(t, send = async () => ({ status: 'answered' })) {
  const rows = [request('a'), request('b')];
  const sent = [];
  const marked = [];
  const records = [];
  const notices = [];
  const data = mount(t, {
    globalNeedItems: () => rows, agentInboxState: { byKey: {}, loadedHosts: { a: true, b: true } },
    pendingAsksBySession: Object.fromEntries(rows.map(row => [row.sessionId, { readKey: 'first', requests: [row.request] }])),
    requiresApprovalVerification: () => false,
    resolveBatchPermission: async (sid, id, option, valid) => {
      assert.ok(valid());
      sent.push([sid, id, option]);
      return send(sid, valid);
    },
    markRequestAnsweredOptimistically: (session, entry, permission) => marked.push([session, entry, permission]),
    recordOverviewResolved: record => records.push(record),
    showToast: text => notices.push(text),
  });
  const pick = (items, allow) => scope.choosePermissions(data.store, items, allow, 'en', id => {
    const source = data.page.sources.get(id);
    return () => data.page.connected(source);
  });
  const prepare = (items, allow) => {
    const choices = pick(items, allow);
    const active = data.page.activeOwner();
    return () => scope.answerChoices(data.store, choices, allow, 'en', active);
  };
  return { ...data, rows, sent, marked, records, notices, pick, prepare };
}

for (const allow of [true, false]) {
  test((allow ? 'allow once' : 'deny') + ' confirms only the supplied rows and checks each one again', async t => {
    const gate = Promise.withResolvers();
    const { rows, prepare, sent, marked, records, notices } = approvals(t, () => gate.promise);
    const late = { ...request('a', 'safe', 'late'), id: 'another', sessionId: 'a/another' };
    late.request.entry.permission.sessionId = 'another';
    rows.push(late);
    const confirm = prepare(rows.slice(0, 2), allow);
    assert.deepEqual(sent, []);
    const newer = { ...request('b', 'safe', 'newer'), id: 'after', sessionId: 'b/after' };
    newer.request.entry.permission.sessionId = 'after';
    rows.push(newer);
    void confirm();
    rows[1].request.entry.permission.command = 'git diff';
    gate.resolve({ status: 'answered' });
    await tick();
    assert.deepEqual(sent, [['a/s', 'token', allow ? 'yes' : 'no']]);
    assert.deepEqual(marked, [['a/s', rows[0].request.id, 'token']]);
    assert.deepEqual(records.map(r => [r.hostId, r.declined]), [['a', !allow]]);
    assert.match(notices.at(-1), /changed|skipped|no longer/i);
  });

  test((allow ? 'allow' : 'deny') + ' reports failures without clearing unrelated requests', async t => {
    const { prepare, rows, sent, marked, records, notices } = approvals(t, async id => {
      if (id === 'a/s') throw new Error('timeout');
      return { status: 'failed', error: 'no reply' };
    });
    void prepare(rows, allow)();
    await tick();
    assert.deepEqual(sent.map(args => args[0]), ['a/s', 'b/s']);
    assert.deepEqual([marked, records], [[], []]);
    assert.match(notices.at(-1), /timeout|no reply/);
  });
}

test('a stale confirmation never transfers to a new owner, connection or reused request', async t => {
  for (const change of ['owner', 'connection', 'gone', 'unsafe', 'option', 'answered', 'refresh', 'replaced', 'resolved', 'cancel', 'exit']) {
    const { prepare, rows, sent, store, reconnect, close } = approvals(t);
    const confirm = prepare(rows.slice(), true);
    if (change === 'owner') store.workflowOwner = () => 'new';
    if (change === 'connection') reconnect('a');
    if (change === 'gone') rows.shift();
    if (change === 'unsafe') rows[0] = request('a', 'risky');
    if (change === 'option') rows[0].request.entry.permission.options[0].optionId = 'different';
    if (change === 'answered') store.pendingAsksBySession['a/s'] = { answeredHere: true };
    if (change === 'refresh') store.readingPendingAsks = id => id === 'a/s';
    if (change === 'replaced') rows[0] = request('a', 'safe', 'other');
    if (change === 'resolved') rows[0].request.entry.permission.resolvedOptionId = 'no';
    if (change === 'exit') close();
    if (change !== 'cancel') await confirm();
    await tick();
    assert.deepEqual(sent.map(call => call[0]), ['owner', 'cancel', 'exit'].includes(change) ? [] : ['b/s'], change);
    if (change === 'refresh') assert.deepEqual(sent, [['b/s', 'token', 'yes']]);
  }
});

test('Inbox keeps unabridged command values and batch submission rechecks their last character', async t => {
  const { rows, child, pick, prepare, sent } = approvals(t);
  const commands = ['echo ' + 'a'.repeat(56), 'echo ' + 'b'.repeat(115)];
  rows.forEach((row, i) => { row.request.entry.permission.command = commands[i]; });
  child.textSizeIndex = 4;
  child.update();
  assert.deepEqual(pick(rows, true).map(choice => choice.title), commands);
  for (const command of commands) assert.ok(textOn(child).includes(command));
  const confirm = prepare(rows, true);
  rows[1].request.entry.permission.command = commands[1].slice(0, -1) + 'c';
  await confirm();
  await tick();
  assert.deepEqual(sent, [['a/s', 'token', 'yes']]);
});

test('unsafe, ambiguous, persistent and cross-computer choices cannot become a batch', t => {
  const { pick, rows } = approvals(t);
  rows[0].request.entry.permission.options[0].optionId = kit.KETTU_ALLOW_SESSION_OPTION_ID;
  rows[1].sessionId = 'a/s';
  assert.equal(pick(rows, true).length, 0);
  rows.splice(0, rows.length, request('a'), request('a'), request('b', 'risky'));
  assert.equal(pick(rows, false).length, 0);
});

test('the store checks the selected permission after verification and as the send queue drains', async () => {
  const { store } = openApp();
  const client = store.clients.get('h1');
  store.hostOnline = () => true;
  store.botWorkApprovalRouteFor = () => undefined;
  store.clearIssue = () => {};
  let current = true;
  let queued;
  client.call = async (request, upload, valid) => { queued = valid; return {}; };
  const answer = await store.resolveBatchPermission('h1/s', 'token', 'yes', () => current);
  assert.equal(answer.status, 'answered');
  assert.equal(queued(), true);
  assert.equal(queued(true), false);
  current = false;
  assert.equal(queued(), false);
  queued = undefined;
  await assert.rejects(store.resolveBatchPermission('h1/s', 'token', 'yes', () => false), kit.AnswerNotShown);
  assert.equal(queued, undefined);
});

test('mark all read stays scoped, single-flight and reports an unsupported computer', async t => {
  const gate = Promise.withResolvers();
  const sent = [];
  const notices = [];
  const { child, page, calls } = mount(t, {
    hosts: [host('a'), host('b')],
    agentInboxState: kit.applyAgentInboxList(kit.applyAgentInboxList(kit.createEmptyAgentInboxState(),
      'a', [report('First')]), 'b', [report('Second')]),
    markAllAgentInboxRead: async id => { sent.push(id); return gate.promise; },
    showToast: text => notices.push(text),
  });
  child.onMarkAllRead(['a', 'a']);
  child.onMarkAllRead(['a', 'b']);
  gate.resolve('unsupported');
  await tick();
  textOn(page);
  assert.deepEqual(sent, ['a']);
  assert.deepEqual(child.view.unreadHosts, ['b']);
  assert.match(notices[0], /support|update/i);
  assert.deepEqual(calls, []);
});

test('mark all read distinguishes success, rejection and a stale result', async t => {
  for (const status of ['read', 'failed', 'reconnect', 'owner']) {
    const notices = [];
    const gate = Promise.withResolvers();
    const { child, store, reconnect } = mount(t, {
      hosts: [host('a')], markAllAgentInboxRead: () => gate.promise, showToast: text => notices.push(text),
    });
    child.onMarkAllRead(child.view.unreadHosts);
    if (status === 'reconnect') reconnect('a');
    if (status === 'owner') store.workflowOwner = () => 'other';
    gate.resolve(status === 'read' ? 'read' : 'failed');
    await tick();
    if (status === 'read') assert.deepEqual(notices, ['Marked all read']);
    else if (status === 'failed') assert.match(notices[0], /could|failed/i);
    else assert.deepEqual(notices, []);
  }
});

test('an unsupported or failed mark-all does not turn an unread inbox into a read one', async () => {
  for (const status of ['read', 'unsupported', 'failed']) {
    const { store } = openApp();
    store.hostOnline = () => true;
    store.agentInboxState = kit.applyAgentInboxList(kit.createEmptyAgentInboxState(), 'h1', [report('Report')]);
    store.clients.get('h1').call = async () => {
      if (status === 'unsupported') throw new HostCallError('unknown_method', 'agentInbox.markAllRead');
      if (status === 'failed') throw new Error('timeout');
      return { agentInboxCount: 1 };
    };
    assert.equal(await store.markAllAgentInboxRead('h1', () => true), status);
    assert.equal(store.agentInboxState.byKey['h1/m'].item.unread, status !== 'read');
  }
});

test('two safe requests on one session can be answered independently without touching a third', async t => {
  const { rows, prepare, marked, sent, records } = approvals(t);
  const second = request('a', 'safe', 'second');
  second.id = 'second-entry';
  second.request.id = 'second-request';
  rows.push(second);
  await prepare([second, second, rows[0]], true)();
  assert.deepEqual(sent, [['a/s', 'second', 'yes'], ['a/s', 'token', 'yes']]);
  assert.deepEqual(marked, [['a/s', 'second-request', 'second'], ['a/s', rows[0].request.id, 'token']]);
  assert.deepEqual(records.map(record => JSON.parse(record.key)), [['a/s', 'second'], ['a/s', 'token']]);
});

test('a grant cannot transfer between sessions or use an ambiguous option', t => {
  const { rows, pick } = approvals(t);
  rows[0].request.entry.permission.sessionId = 'elsewhere';
  rows[1].request.entry.permission.options.push({ optionId: 'yes', kind: 'allow_always' });
  assert.equal(pick(rows, true).length, 0);
});

test('a changed receipt is checked again after system verification, before any call', async () => {
  const gate = Promise.withResolvers();
  const { store, calls } = openApp(new Map(), {
    notificationController: { snapshot: () => ({ prefs: { requireAuthBeforeAllow: true } }) },
    securityLock: { verifySensitiveAction: () => gate.promise },
  });
  store.hostOnline = () => true;
  store.botWorkApprovalRouteFor = () => undefined;
  store.permissionForAnswer = () => request('h1').request.entry.permission;
  let current = true;
  const pending = store.resolveBatchPermission('h1/s', 'token', 'yes', () => current);
  current = false;
  gate.resolve('success');
  await assert.rejects(pending, kit.AnswerNotShown);
  assert.deepEqual(calls, []);
});

test('marking messages read keeps later arrivals and never extends a selection to another computer', async t => {
  const { store } = openApp();
  const gate = Promise.withResolvers();
  store.hostOnline = () => true;
  store.agentInboxState = kit.applyAgentInboxList(kit.createEmptyAgentInboxState(), 'h1', [report('Old')]);
  store.clients.get('h1').call = () => gate.promise;
  const pending = store.markAllAgentInboxRead('h1', () => true);
  store.agentInboxState = kit.applyAgentInboxEvent(store.agentInboxState, 'h1', { item: { ...report('New'), id: 'n' } });
  gate.resolve({ agentInboxCount: 1 });
  await pending;
  assert.equal(store.agentInboxState.byKey['h1/m'].item.unread, false);
  assert.equal(store.agentInboxState.byKey['h1/n'].item.unread, true);
  const sent = [];
  const view = mount(t, {
    hosts: [host('a'), host('b')], markAllAgentInboxRead: async id => { sent.push(id); return 'read'; },
    showToast() {}, requestHost: async () => ({ items: [report('New')] }),
  });
  const mark = view.child.markVisible(view.child.view.unreadHosts);
  await tick();
  textOn(view.page);
  mark();
  await tick();
  assert.deepEqual(sent, ['a']);
});

test('a batch never redirects an answer to a different session or retries a restricted answer', async () => {
  const { store } = openApp();
  const sent = [];
  store.hostOnline = () => true;
  store.clearIssue = () => {};
  store.issue = () => {};
  store.clients.get('h1').call = async (request, upload, valid, mode) => {
    sent.push([request.params.sessionId, mode]);
    throw new HostCallError('restricted', 'Restricted');
  };
  const route = { kind: 'direct', targetHostId: 'h1', targetSessionId: 'other',
    fallbackHostId: 'h1', fallbackSessionId: 'fallback' };
  store.botWorkApprovalRouteFor = () => route;
  const answer = () => store.resolveBatchPermission('h1/s', 'token', 'no', () => true);
  await assert.rejects(answer(), kit.AnswerNotShown);
  route.targetSessionId = 's';
  assert.equal((await answer()).status, 'failed');
  assert.deepEqual(sent, [['s', 'noReplay']]);
});

function permissionEntry(requestId) {
  return { id: 'entry', kind: 'tool', toolKind: 'execute', title: 'Run', rawInput: '{"command":"git status"}',
    permission: { requestId, options: [{ id: 'yes', name: 'Allow once', kind: 'allow_once' },
      { id: 'no', name: 'Deny', kind: 'reject_once' }] } };
}

function pendingAnswer(t, openThread, allow) {
  const { store } = openApp(new Map(), { buildGlobalNeedItems, isSessionPending, pendingAskReadKey, HostRequestNotStarted });
  store.hostPairingKey = id => 'pair-' + id;
  const sent = [];
  const notices = [];
  const id = 'h1/s';
  const client = new HostSessions('h1', 'Mac', async (raw, _upload, _receive, canSend) => {
    assert.equal(canSend(), true);
    sent.push(JSON.parse(raw));
  }, update => store.receiveUpdate('h1', update));
  t.after(() => client.close());
  store.clients.set('h1', client);
  store.hostOnline = () => true;
  store.botWorkApprovalRouteFor = () => undefined;
  store.workflowOwner = () => 'first';
  store.hostPairingKey = id => JSON.stringify([id, 1]);
  store.swarmCoordinatorIdFor = () => null;
  store.pendingBotDeliveries = store.openAgentInboxItems = store.doneAgentInboxItems = () => [];
  store.showToast = (text, _detail, _action, icon) => notices.push([text, icon]);
  const session = { id: 's', agentId: 'codex', title: 'Check', projectPath: '/demo', status: 'awaiting_permission',
    permissionCount: 1, updatedAt: 100, createdAt: 90, origin: 'user' };
  const update = client.wire.receive({ type: 'event', event: { type: 'session.summary', summary: session } });
  const original = request('h1').request;
  store.pendingAsksBySession[id] = { resolutionScope: store.overviewResolutionScope('h1'),
    requests: [original], readKey: pendingAskReadKey(update.sessions[0], store.requestRounds.of(id)),
  };
  // Supply the connection's clock so a running summary needs no separate snapshot.
  store.receiveUpdate('h1', { ...update, hostNow: Date.now() });
  if (openThread) {
    store.activeSessionId = id;
    const snapshot = client.wire.receive({ type: 'response', id: client.wire.snapshotSession('s').id,
      result: { session, entries: [permissionEntry('token')], seq: 1 } });
    store.installThread(id, snapshot.thread);
    assert.equal(store.getThread(id).entries[0].permission.requestId, 'token');
  }
  const items = store.globalNeedItems();
  assert.equal(items.length, 1);
  const picked = scope.choosePermissions(store, items, allow, 'en', () => () => true);
  const visit = { store, stop: () => {} };
  const active = YuyuNeedRoute.struct.prototype.activeOwner.call(visit);
  const pending = scope.answerChoices(store, picked, allow, 'en', active);
  assert.deepEqual(sent.map(call => [call.method, call.params.optionId]), [['permissions.respond', allow ? 'yes' : 'no']]);
  function finish() {
    client.receive({ type: 'response', id: sent[0].id, result: null });
    return pending;
  }
  function clearRequest() {
    if (openThread) {
      client.receive({ type: 'event', event: { type: 'session.patches', batch: { sessionId: 's', from: 2, seq: 2,
        patches: [{ op: 'entry.update', id: 'entry', changes: { permission: null } }] } } });
    }
    client.receive({ type: 'event', event: { type: 'session.summary',
      summary: { ...session, updatedAt: 101, permissionCount: 0, status: 'running' } } });
    assert.equal(store.globalNeedItems().length, 0);
    if (openThread) assert.equal(store.getThread(id).entries[0].permission, undefined);
  }
  return { store, notices, sent, item: items[0], session, clearRequest, finish, visit, client, pending };
}

for (const opened of [false, true]) {
  for (const allow of [false, true]) {
    test('batch receipt follows the last summary when ' + (opened ? 'open' : 'closed') + ' and ' +
      (allow ? 'allowed' : 'denied'), async t => {
      const { store, item, sent, notices, clearRequest, finish } = pendingAnswer(t, opened, allow);
      clearRequest();
      await finish();
      assert.deepEqual(sent.map(call => call.method), ['permissions.respond']);
      const strings = scope.overviewStrings('en');
      const label = allow ? strings.detailAnsweredAllowed : strings.detailAnsweredDenied;
      assert.deepEqual(notices, [[label, 'check-circle']]);
      assert.deepEqual(store.overviewResolvedRecords.map(r => [r.key, r.answerLabel, r.declined]),
        [[JSON.stringify([item.sessionId, 'token']), label, !allow]]);
      assert.match(store.overviewResolvedRecords[0].title, /git status/);
      assert.equal(store.pendingAsksBySession['h1/s'], undefined);
    });
  }
}

test('a late batch receipt cannot mark a request handled on a replacement pairing', async t => {
  const { store, finish } = pendingAnswer(t, false, true);
  store.hostPairingKey = id => JSON.stringify([id, 2]);
  await finish();
  assert.deepEqual(store.overviewResolvedRecords, []);
  assert.equal(store.globalNeedItems().length, 1);
});

test('a batch receipt belongs only to the original account and visit', async t => {
  for (const change of ['account', 'visit']) {
    const { store, notices, visit, finish } = pendingAnswer(t, false, true);
    if (change === 'account') store.workflowOwner = () => 'second';
    else visit.stop = () => {};
    await finish();
    assert.deepEqual(notices, []);
    assert.deepEqual(store.overviewResolvedRecords, []);
    assert.equal(store.globalNeedItems().length, 1);
  }
});

test('a batch receipt leaves a replacement permission on the same session intact', async t => {
  const { store, finish } = pendingAnswer(t, false, false);
  const next = request('h1', 'safe', 'replacement').request;
  store.pendingAsksBySession['h1/s'].requests = [next];
  await finish();
  assert.equal(store.globalNeedItems().length, 1);
  assert.equal(store.globalNeedItems()[0].request, next);
  assert.equal(store.overviewResolvedRecords.length, 1);
  assert.match(store.overviewResolvedRecords[0].title, /git status/);
  assert.equal(scope.choosePermissions(store, store.globalNeedItems(), false, 'en', () => () => true).length, 1);
});

function waitingPermissions(store) {
  const reviews = scope.buildUnifiedReviewItems(store, null).map(row => ({
    key: row.key, hostId: row.hostId, kind: row.kind, at: row.askedAt, need: row.needItem,
  }));
  return model.needView({
    hosts: [{ id: 'h1', online: true, loaded: true }], hostsUnread: false, readings: [], jobs: [], teams: [],
    reviews, pending: store.pendingAsksBySession, done: store.overviewResolvedRecords,
  }, Date.now());
}

for (const allow of [true, false]) {
  for (const order of ['details first', 'summary first', 'refresh with previous entry']) {
    test((allow ? 'allow' : 'deny') + ' keeps the next permission on a reused entry: ' + order, async t => {
      const { store, client, sent, session, clearRequest, finish, item, notices } = pendingAnswer(t, false, allow);
      if (order === 'refresh with previous entry') {
        // Reread the same summary in the background. A changed summary starts a foreground read.
        store.refreshPendingAsks([item.sessionId], true);
      } else {
        clearRequest();
        client.receive({ type: 'event', event: { type: 'session.summary', summary: { ...session, updatedAt: 102 } } });
      }
      const read = sent.find(call => call.method === 'sessions.requests');
      assert.ok(read);
      assert.equal(store.readingPendingAsks(item.sessionId), true);
      if (order === 'refresh with previous entry') {
        assert.equal(store.pendingAsksBySession[item.sessionId].loading, undefined);
        assert.equal(store.globalNeedItems()[0].request, item.request);
      } else {
        assert.equal(store.pendingAsksBySession[item.sessionId].loading, true);
      }
      assert.deepEqual(scope.choosePermissions(store, [item], allow, 'en', () => () => true), []);
      if (order !== 'details first') await finish();
      if (order === 'refresh with previous entry') {
        assert.deepEqual(store.pendingAsksBySession[item.sessionId].requests, [item.request]);
      }
      client.receive({ type: 'response', id: read.id, result: {
        entries: [permissionEntry('replacement')], askedAt: { entry: 102 },
      } });
      await tick();
      if (order === 'details first') await finish();
      assert.equal(store.readingPendingAsks(item.sessionId), false);
      assert.equal(sent.filter(call => call.method === 'permissions.respond').length, 1);
      assert.deepEqual(sent.map(call => call.method), ['permissions.respond', 'sessions.requests']);
      assert.deepEqual(notices.map(n => n[1]), ['check-circle']);
      const view = waitingPermissions(store);
      assert.deepEqual(view.waiting.map(row => row.need.request.entry.permission.requestId), ['replacement']);
      const choices = scope.choosePermissions(store, view.waiting.map(row => row.need), allow, 'en', () => () => true);
      assert.deepEqual(choices.map(pick => pick.target.requestId), ['replacement']);
      assert.deepEqual(store.overviewResolvedRecords.map(r => [r.key, r.declined]),
        [[JSON.stringify([item.sessionId, 'token']), !allow]]);
    });
  }
}

for (const change of ['new version', 'loading']) {
  test('a receipt records the original answer without editing a list with ' + change, async t => {
    const { store, finish, item } = pendingAnswer(t, false, true);
    const state = store.pendingAsksBySession[item.sessionId];
    if (change === 'new version') state.readKey = 'new';
    else state.loading = true;
    store.refreshPendingAsks = () => {};
    await finish();
    assert.equal(store.pendingAsksBySession[item.sessionId], state);
    assert.equal(store.overviewResolvedRecords.length, 1);
    assert.equal(waitingPermissions(store).waiting.length, 0);
    assert.equal(scope.choosePermissions(store, store.globalNeedItems(), true, 'en', () => () => true).length, 0);
  });
}

test('batch choices omit tools whose names are hidden behind the same long escaped prefix', () => {
  const rows = ['terminal_run', 'terminal_stop'].map((tool, i) => {
    const row = request('h1', 'safe', 'r' + (i + 2));
    row.id = tool;
    Object.assign(row.request.entry.permission, {
      title: 'kettu:' + ' \u00a0'.repeat(46) + tool, toolKind: 'other', command: undefined, rawInput: '{}',
    });
    return row;
  });
  rows.push(request('h1', 'safe', 'short'));
  const store = { globalNeedItems: () => rows, pendingAsksBySession: {}, overviewResolvedRecords: [],
    readingPendingAsks: () => false,
    overviewResolutionScope: id => id,
    readingPendingAsks(id) { return this.pendingAsksBySession[id]?.loading === true; },
    isCurrentOverviewResolution: item => item.resolutionScope === store.overviewResolutionScope(item.hostId),
  };
  for (const language of ['en', 'zh-CN']) {
    const choices = scope.choosePermissions(store, rows, true, language, () => () => true);
    assert.deepEqual(choices.map(pick => pick.target.requestId), ['short']);
  }
});

test('a batch keeps a completed answer and stops remaining decisions when confirmation expires', async t => {
  const gate = Promise.withResolvers();
  const { prepare, rows, records, sent, marked, notices } = approvals(t, () => gate.promise);
  void prepare(rows, true)();
  securityLock.lockCount++;
  gate.resolve({ status: 'answered' });
  await tick();
  assert.deepEqual(sent, [['a/s', 'token', 'yes']]);
  assert.deepEqual(records.map(r => r.hostId), ['a']);
  assert.deepEqual(marked, [['a/s', 'entry', 'token']]);
  assert.deepEqual(notices, [words.needWords('en').skipped]);
});

test('a queued decision belongs to its original confirmation through the first write', async t => {
  const { store } = openApp(new Map(), { HostRequestNotStarted, IOS_PARITY_UI: true });
  store.hostPairingKey = id => id;
  const gate = Promise.withResolvers();
  const queued = [];
  const writes = [];
  store.hostOnline = () => true;
  store.botWorkApprovalRouteFor = () => undefined;
  const client = new HostSessions('h1', 'Mac', async (raw, _upload, _receive, check, mode) => {
    const request = JSON.parse(raw);
    queued.push([request.method, mode]);
    await gate.promise;
    if (!check()) throw new Error('offline');
    writes.push(request.method);
    client.receive({ type: 'response', id: request.id, result: null });
  }, () => {});
  t.after(() => client.close());
  store.clients.set('h1', client);
  const row = request('h1');
  store.globalNeedItems = () => [row];
  store.refreshPendingAsks = () => {};
  const notices = [];
  store.showToast = message => notices.push(message);
  const picked = scope.choosePermissions(store, [row], false, 'en', () => () => true);
  const pending = scope.answerChoices(store, picked, false, 'en', () => true);
  assert.deepEqual(queued, [['permissions.respond', 'noReplay']]);
  securityLock.lockCount++;
  gate.resolve();
  await pending;
  assert.deepEqual(writes, []);
  assert.deepEqual(notices, [words.needWords('en').skipped]);
  assert.deepEqual(store.overviewResolvedRecords, []);
});

test('a missing batch receipt after a summary never records success', async t => {
  const { store, sent, notices, clearRequest, client, pending } = pendingAnswer(t, false, true);
  clearRequest();
  client.cancelRequest(sent[0].id, 'Request timed out');
  await pending;
  assert.deepEqual(notices, [[words.needWords('en').writeFailed, 'alert']]);
  assert.deepEqual(store.overviewResolvedRecords, []);
  assert.deepEqual(sent.map(call => call.method), ['permissions.respond']);
});

test('a confirmed batch receipt still counts after a connection change, without touching the new list', async t => {
  const gate = Promise.withResolvers();
  const { prepare, rows, reconnect, marked, records, notices } = approvals(t, () => gate.promise);
  void prepare([rows[0]], true)();
  reconnect('a');
  gate.resolve({ status: 'answered' });
  await tick();
  assert.equal(records.length, 1);
  assert.deepEqual(marked, []);
  assert.deepEqual(notices, [scope.overviewStrings('en').detailAnsweredAllowed]);
});

test('a missing batch receipt stays visible when a later host refuses its answer', async t => {
  const { prepare, rows, marked, records, notices } = approvals(t, async id =>
    id === 'a/s' ? { status: 'failed' } : { status: 'failed', error: 'refused' });
  void prepare(rows, true)();
  await tick();
  assert.deepEqual([marked, records], [[], []]);
  assert.deepEqual(notices, [words.needWords('en').writeFailed]);
});

test('an allowing write still checks the reviewed command context without a prompt', async () => {
  const { store } = openApp();
  const perm = request('h1').request.entry.permission;
  perm.rawInput = perm.command;
  perm.commandInput = JSON.stringify({ command: perm.command, cwd: '/demo' });
  store.permissionForAnswer = () => perm;
  store.hostOnline = () => true;
  store.botWorkApprovalRouteFor = () => undefined;
  let guard;
  store.clients.get('h1').call = async (_frame, _upload, check) => {
    guard = check;
    return {};
  };
  await store.resolvePermission('h1/s', 'token', 'yes');
  assert.equal(guard(), true);
  perm.commandInput = JSON.stringify({ command: perm.command, cwd: '/demo/sub' });
  assert.equal(guard(), false);
});

test('a verified batch rechecks the command after refreshing and reports a failed read', async () => {
  for (const language of ['en', 'zh-CN']) {
    const { store, calls } = openApp(new Map(), {
      securityLock: { verifySensitiveAction: async () => 'success' },
      notificationController: { snapshot: () => ({ prefs: { requireAuthBeforeAllow: true } }) },
    });
    const permission = request('h1').request.entry.permission;
    store.effectiveAppLanguage = () => language;
    store.permissionForAnswer = () => permission;
    store.hostOnline = () => true;
    store.botWorkApprovalRouteFor = () => undefined;
    const allow = () => store.resolveBatchPermission('h1/s', 'token', 'yes', () => true);
    store.waitForPendingAsks = async () => {
      permission.commandInput = JSON.stringify({ command: permission.command, cwd: '/demo/sub' });
    };
    const changed = await allow();
    assert.equal(changed.status, 'failed');
    assert.equal(changed.verificationFailed, true);
    assert.equal(changed.error, yuyuSecurityText(language).verificationRequired);
    store.waitForPendingAsks = async () => 'refresh failed';
    const failed = await allow();
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error, 'refresh failed');
    assert.deepEqual(calls, []);
  }
});

test('single permission answers still report a host failure and do not use the batch guard', async () => {
  const { store } = openApp();
  store.hostOnline = () => true;
  store.botWorkApprovalRouteFor = () => undefined;
  store.issue = () => {};
  const sent = [];
  const guards = [];
  store.clients.get('h1').call = async (request, upload, guard, mode) => {
    sent.push({ method: request.method, params: request.params, upload, mode });
    guards.push([guard(), guard(true)]);
    throw new Error('host failure');
  };
  const outcome = await store.resolvePermission('h1/s', 'token', 'yes');
  assert.deepEqual(outcome, { failure: 'host failure', failureCode: undefined });
  assert.deepEqual(sent, [{
    method: 'permissions.respond', params: { sessionId: 's', requestId: 'token', optionId: 'yes' },
    upload: undefined, mode: undefined,
  }]);
  assert.deepEqual(guards, [[true, true]]);
});

function verifiedBatch(t, verify) {
  const prompts = [], sent = [], marked = [];
  const { store } = openApp(new Map(), {
    securityLock: { lockCount: 0, verifySensitiveAction: async prompt => {
      prompts.push(prompt);
      return verify(prompts.length);
    } },
    notificationController: { snapshot: () => ({ prefs: { requireAuthBeforeAllow: true } }) },
  });
  const rows = ['one', 'two'].map(sid => {
    const row = request('h1', 'safe', 'same');
    row.id = row.sessionId = 'h1/' + sid;
    row.request.entry.permission.sessionId = sid;
    store.pendingAsksBySession[row.sessionId] = { requests: [row.request], readKey: sid };
    return row;
  });
  const client = new HostSessions('h1', 'Mac', async (raw, _upload, _receive, current, mode) => {
    const call = JSON.parse(raw);
    sent.push([call.params.sessionId, call.params.optionId, mode, current(false), current(true)]);
    client.receive({ type: 'response', id: call.id, result: null });
  }, () => {});
  t.after(() => client.close());
  store.clients.set('h1', client);
  store.installApprovalCheck('h1', client);
  store.globalNeedItems = () => rows;
  store.botWorkApprovalRouteFor = () => undefined;
  store.refreshPendingAsks = () => {};
  store.markRequestAnsweredOptimistically = sid => marked.push(sid);
  store.workflowOwner = () => 'owner';
  const run = (allow, stop) => {
    const picks = scope.choosePermissions(store, rows, allow, 'en', id => store.overviewBatchGuard(id));
    assert.equal(picks.length, 2);
    return scope.answerChoices(store, picks, allow, 'en', () => true, stop);
  };
  return { store, rows, sent, marked, prompts, run };
}

for (const stop of [false, true]) {
  test('one verification covers both selected sessions, stop on change ' + stop, async t => {
    const { prompts, sent, marked, run } = verifiedBatch(t, () => 'success');
    await run(true, stop);
    assert.deepEqual(sent, ['one', 'two'].map(sid => [sid, 'yes', 'noReplay', true, false]));
    assert.deepEqual(marked, ['h1/one', 'h1/two']);
    assert.equal(prompts.length, 1);
  });

  test('cancelling the first prompt keeps the whole batch pending, stop on change ' + stop, async t => {
    const { prompts, sent, marked, run, store } = verifiedBatch(t, n => n === 1 ? 'canceled' : 'success');
    await run(true, stop);
    assert.deepEqual([prompts.length, sent, marked, store.overviewResolvedRecords], [1, [], [], []]);
  });
}

test('a batch refusal never asks for verification', async t => {
  const { prompts, sent, run } = verifiedBatch(t, () => 'canceled');
  await run(false, false);
  assert.deepEqual(prompts, []);
  assert.deepEqual(sent, ['one', 'two'].map(sid => [sid, 'no', 'noReplay', true, false]));
});

test('one verification cannot cover changed options or a new connection', async t => {
  for (const change of ['option', 'connection']) {
    const { store, rows, sent, run } = verifiedBatch(t, () => {
      if (change === 'option') rows[1].request.entry.permission.options[0].kind = 'allow_always';
      else store.clients.get('h1').setConnected(false);
      return 'success';
    });
    await run(true, false);
    assert.deepEqual(sent.map(call => call[0]), change === 'option' ? ['one'] : []);
  }
});

test('verified choices are single-use and bound to the original computer, session, request and option', async t => {
  const { store, rows, sent, prompts } = verifiedBatch(t, () => 'success');
  const [pick] = scope.choosePermissions(store, rows, true, 'en', id => store.overviewBatchGuard(id));
  const send = await store.verifyPermissionBatch([pick.target]);
  const answer = change => send({ ...pick.target, ...change }, () => true, () => true);
  for (const change of [{ sessionId: 'h2/one' }, { sessionId: 'h1/two' }, { requestId: 'other' },
    { optionId: 'no' }, { optionId: kit.KETTU_ALLOW_SESSION_OPTION_ID }]) {
    await assert.rejects(answer(change), kit.AnswerNotShown);
  }
  assert.equal((await answer({})).status, 'answered');
  await assert.rejects(answer({}), kit.AnswerNotShown);
  assert.equal(prompts.length, 1);
  assert.deepEqual(sent, [['one', 'yes', 'noReplay', true, false]]);
});

test('a batch stops if verification becomes required between receipts', async t => {
  const { store, sent, prompts, run } = verifiedBatch(t, () => 'success');
  store.requiresApprovalVerification = () => sent.length > 0;
  await run(true, false);
  assert.deepEqual(sent, [['one', 'yes', 'noReplay', true, false]]);
  assert.deepEqual(prompts, []);
});

function overviewBatch(t, size = 3) {
  const lock = { lockCount: 0, snapshot: () => ({ locked: false }) };
  const { store } = openApp(new Map(), { buildGlobalNeedItems, isSessionPending, pendingAskReadKey,
    securityLock: lock, HostRequestNotStarted });
  store.refreshSessionOutputs = async () => {};
  const sent = [], notices = [], versions = {};
  store.hosts = [];
  store.hostOnline = () => true;
  store.botWorkApprovalRouteFor = () => undefined;
  store.workflowOwner = () => 'first';
  store.hostPairingKey = id => JSON.stringify([id, versions[id] ?? 1]);
  store.swarmCoordinatorIdFor = () => null;
  store.pendingBotDeliveries = store.openAgentInboxItems = store.doneAgentInboxItems = () => [];
  store.showToast = text => notices.push(text);
  store.refreshPendingAsks = () => {};
  for (let i = 1; i <= size; i++) {
    const id = 'h' + i;
    store.hosts.push(host(id));
    const client = new HostSessions(id, id, async (raw, _upload, _receive, canSend) => {
      sent.push({ call: JSON.parse(raw), client, canSend });
    }, update => store.receiveUpdate(id, update));
    t.after(() => client.close());
    store.clients.set(id, client);
    const session = { id: 's', agentId: 'codex', title: 'Check', projectPath: '/demo', status: 'awaiting_permission',
      permissionCount: 1, updatedAt: 100 + i, createdAt: 90, origin: 'user' };
    const update = client.wire.receive({ type: 'event', event: { type: 'session.summary', summary: session } });
    store.pendingAsksBySession[id + '/s'] = {
      resolutionScope: store.overviewResolutionScope(id),
      requests: [request(id, 'safe', 'token' + i).request],
      readKey: pendingAskReadKey(update.sessions[0], store.requestRounds.of(id + '/s')),
    };
    store.receiveUpdate(id, { ...update, hostNow: Date.now() });
  }

  let active = true;
  const review = () => scope.buildUnifiedReviewItems(store, null);
  const run = allow => {
    const selected = scope.choosePermissions(store, store.globalNeedItems(), allow, 'en', id => store.overviewBatchGuard(id));
    return scope.answerChoices(store, selected, allow, 'en', () => active, true);
  };
  const finish = (index, error) => {
    const { call, client } = sent[index];
    client.receive({ type: error ? 'error' : 'response', id: call.id, ...(error ? { error } : { result: null }) });
  };
  return { store, sent, notices, lock, versions, review, run, close: () => { active = false; }, finish };
}

test('overview stops a confirmed batch before a changed request and never replays it', async t => {
  for (const change of ['account', 'pairing', 'connection', 'lock', 'command', 'option', 'exit']) {
    const { store, review, run, close, sent, notices, versions, lock, finish } = overviewBatch(t);
    const next = review()[1];
    const pending = run(true);
    assert.equal(sent.length, 1);
    const permission = next.needItem.request.entry.permission;
    if (change === 'account') store.workflowOwner = () => 'second';
    if (change === 'pairing') versions[next.hostId] = 2;
    if (change === 'connection') store.connections.set(next.hostId, { connectionGeneration: 2 });
    if (change === 'lock') lock.lockCount++;
    if (change === 'command') permission.command = 'git diff';
    if (change === 'option') permission.options[0].optionId = 'different';
    if (change === 'exit') close();
    finish(0);
    await tick();
    assert.equal(sent.length, 1, change);
    await pending;
    if (change === 'command') assert.match(notices.at(-1), /1.*3/);
  }
});

test('overview rechecks a queued permission before the first frame', async t => {
  const { run, sent, versions, finish } = overviewBatch(t, 1);
  const pending = run(false);
  assert.equal(sent[0].canSend(), true);
  versions.h1 = 2;
  assert.equal(sent[0].canSend(), false);
  finish(0);
  await pending;
});

function submitOverviewDeny(t, store, id) {
  const item = scope.buildUnifiedReviewItems(store, null).find(row =>
    row.needItem.request.entry.permission.requestId === id);
  const page = open(YuyuInboxDetailPage, { store, rowId: item.key, lang: 'en' });
  t.mock.timers.tick(kit.OPEN_PAUSE_MS);
  t.after(() => page.aboutToDisappear());
  page.drawn.id = page.desk.idOf(item);
  const permission = item.needItem.request.entry.permission;
  return page.submitPlainPermission(item, item.needItem, permission, permission.options[1]);
}

function nextPermission(id, entryId = 'entry') {
  const original = request('h1', 'safe', id).request.entry;
  return kit.waitingOpenRequests([{ ...original, id: entryId }])[0];
}

test('overview receipts only remove the permission that was answered in the original list', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const change of ['sibling', 'replacement', 'account', 'loading', 'reread']) {
    const { store, sent, finish } = overviewBatch(t, 1);
    const state = store.pendingAsksBySession['h1/s'];
    const other = nextPermission('next', 'different');
    if (change === 'sibling') state.requests.unshift(other);
    const pending = submitOverviewDeny(t, store, 'token1');
    assert.equal(sent[0].call.params.requestId, 'token1');
    if (change === 'account') store.workflowOwner = () => 'new';
    if (change === 'loading') state.loading = true;
    if (change !== 'sibling' && change !== 'loading') {
      store.pendingAsksBySession['h1/s'] = { ...state, requests: change === 'reread' ? [...state.requests] : [other] };
    }
    finish(0);
    await pending;
    const current = store.pendingAsksBySession['h1/s'];
    assert.deepEqual(current.requests.map(r => r.entry.permission.requestId),
      ['loading', 'reread'].includes(change) ? ['token1'] : ['next'], change);
    assert.equal(!!current.answeredHere, false);
    assert.equal(store.overviewResolvedRecords.length, change === 'account' ? 0 : 1);
  }
});

test('the inbox list and detail keep the next permission on an earlier reused entry after a single answer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store, finish } = overviewBatch(t, 1);
  const pending = submitOverviewDeny(t, store, 'token1');
  finish(0);
  await pending;
  const state = store.pendingAsksBySession['h1/s'];
  const next = nextPermission('next');
  store.pendingAsksBySession['h1/s'] = { ...state, answeredHere: false, answeredRequestIds: [],
    requests: [next], readKey: 'refreshed', askedAtByEntry: { entry: 1 } };
  const view = waitingPermissions(store);
  assert.equal(view.waiting.length, 1);
  assert.deepEqual(scope.choosePermissions(store, view.waiting.map(row => row.need), true, 'en', () => () => true)
    .map(p => p.target.requestId), ['next']);
  store.pendingAsksBySession['h1/s'].answeredRequestIds = state.answeredRequestIds;
  assert.deepEqual(store.globalNeedItems().map(i => i.request.entry.permission.requestId), ['next']);
  assert.equal(waitingPermissions(store).waiting.length, 1);
});

test('overview falls back to entry time only when the computer supplies no permission id', () => {
  const need = request('h1');
  delete need.request.entry.permission.requestId;
  const row = { hostId: 'h1', kind: 'blocking', key: need.id, at: 100, need };
  const view = at => model.needView({ hosts: [host('h1')], readings: [], teams: [], jobs: [], pending: {},
    reviews: [row], done: [{ hostId: 'h1', key: row.key, kind: 'blocking', at }] }, 200);
  assert.equal(view(101).waiting.length, 0);
  assert.equal(view(99).waiting.length, 1);
});

test('a stale list arriving between batch receipts cannot put either permission back in Overview', async t => {
  const { store, review, run, sent, finish } = overviewBatch(t, 1);
  const first = store.pendingAsksBySession['h1/s'];
  const second = nextPermission('other', 'entry2');
  first.requests.push(second);
  const choices = scope.choosePermissions(store, store.globalNeedItems().reverse(), true, 'en', () => () => true);
  assert.equal(choices.length, 2);
  store.pendingAsksBySession['h1/s'] = { ...first, readKey: 'new', loading: true };
  assert.deepEqual(scope.choosePermissions(store, store.globalNeedItems(), true, 'en', () => () => true), []);
  store.pendingAsksBySession['h1/s'].loading = false;
  const pending = scope.answerChoices(store, choices, true, 'en', () => true);
  finish(0);
  await tick();
  assert.equal(sent.length, 2);
  const replacement = { ...first, requests: [nextPermission('token1'), nextPermission('other', 'entry2')],
    readKey: 'new', loading: false };
  store.pendingAsksBySession['h1/s'] = replacement;
  finish(1);
  await pending;
  assert.equal(store.overviewResolvedRecords.length, 2);
  assert.equal(waitingPermissions(store).waiting.length, 0);
  assert.equal(review().length, 0);
  await run(false);
  assert.deepEqual(sent.map(x => x.call.params.optionId), ['yes', 'yes']);
  assert.deepEqual(store.filterPendingRequests('h1/s', replacement.requests, [], []), []);
  replacement.requests = [nextPermission('token1', 'moved'), nextPermission('fresh', 'entry2')];
  assert.deepEqual(review().map(row => row.needItem.request.entry.permission.requestId), ['fresh']);
});

test('overview distinguishes a local answer, an answer elsewhere and an unconfirmed answer', async t => {
  for (const result of ['not_found', 'internal', 'answered']) {
    const { store, run, sent, notices, finish } = overviewBatch(t, 1);
    delete store.refreshPendingAsks;
    const pending = run(true);
    finish(0, result === 'answered' ? undefined : { code: result, message: result });
    await pending;
    assert.equal(store.overviewResolvedRecords.length, result === 'answered' ? 1 : 0);
    assert.equal(notices.at(-1) === scope.overviewStrings('en').detailAnsweredAllowed, result === 'answered');
    if (result === 'not_found') {
      assert.match(notices.at(-1), /already.*elsewhere/i);
      assert.equal(sent[1]?.call.method, 'sessions.requests');
      sent[1].client.receive({ type: 'response', id: sent[1].call.id,
        result: { entries: [permissionEntry('next')], askedAt: { entry: 100 } } });
      await tick();
      assert.deepEqual(waitingPermissions(store).waiting.map(row => row.need.request.entry.permission.requestId), ['next']);
    }
  }
});

function returnAsk({ client, call }, requestId) {
  assert.equal(call.method, 'sessions.requests');
  client.receive({ type: 'response', id: call.id,
    result: { entries: [permissionEntry(requestId)], askedAt: { entry: 100 } } });
}

async function failedInboxReread(t, prime = false) {
  const { store, sent, finish, review } = overviewBatch(t, 2);
  delete store.refreshPendingAsks;
  store.isHostConnected = () => true;
  store.requestHost = async () => ({ items: [] });
  if (prime) {
    // Start with the exact wire result, including entry timestamps and read metadata.
    store.refreshPendingAsks(['h1/s'], true);
    returnAsk(sent.at(-1), 'token1');
    await tick();
  }
  const start = sent.length;
  const page = open(YuyuNeedRoute, { store, palette: LIGHT_PALETTE });
  t.after(() => page.aboutToDisappear());
  const read = id => sent.findIndex((frame, i) => i >= start && frame.client === store.clients.get(id));
  returnAsk(sent[read('h2')], 'other');
  finish(read('h1'), { code: 'unknown_method', message: 'sessions.requests' });
  await tick();
  assert.equal(sent.at(-1).call.method, 'sessions.snapshot');
  finish(sent.length - 1, { code: 'internal', message: 'snapshot failed' });
  await tick();
  page.sync();
  const visible = () => review().map(row => row.needItem.request.entry.permission.requestId).sort();
  assert.deepEqual(visible(), ['other', 'token1']);
  return { store, sent, page, visible, finish };
}

function denyOnDetail(detail) {
  const item = detail.view.item;
  const permission = item.needItem.request.entry.permission;
  return detail.submitPlainPermission(item, item.needItem, permission, permission.options[1]);
}

test('one tap on a retained approval retries the failed read and answers the identical item once', async t => {
  const { store, sent, page, finish } = await failedInboxReread(t, true);
  const failed = store.pendingAsksBySession;
  assert.equal(failed['h1/s'].readKey, '');
  const need = store.globalNeedItems().find(item => item.hostId === 'h1');
  const detail = detailFor(t, page, need);
  const start = sent.length;
  const first = denyOnDetail(detail);
  const duplicate = denyOnDetail(detail);
  await tick();
  assert.deepEqual(sent.slice(start).map(frame => frame.call.method), ['sessions.requests']);
  assert.equal(sent[start].client, store.clients.get('h1'));
  assert.equal(detail.submitting, true);
  returnAsk(sent[start], 'token1');
  await tick();
  assert.notEqual(store.pendingAsksBySession, failed);
  assert.notEqual(store.pendingAsksBySession['h1/s'].readKey, '');
  assert.deepEqual(sent.slice(start).map(frame => frame.call.method), ['sessions.requests', 'permissions.respond']);
  assert.equal(sent[start + 1].call.params.requestId, 'token1');
  finish(start + 1);
  await Promise.all([first, duplicate]);
  assert.equal(detail.submitting, false);
  assert.equal(sent.filter(frame => frame.call.method === 'permissions.respond').length, 1);
});

test('the final send guard still rejects an unread snapshot on just the affected computer', async t => {
  const { store, page } = await failedInboxReread(t);
  for (const id of ['h1', 'h2']) {
    const need = store.globalNeedItems().find(item => item.hostId === id);
    const detail = detailFor(t, page, need);
    const item = detail.view.item;
    const check = detail.checkFor(item);
    const send = () => check(need.request.entry.permission.requestId);
    if (id === 'h1') assert.throws(send, kit.AnswerNotShown);
    else assert.doesNotThrow(send);
  }
});

test('an Inbox approval times out after 15 seconds and the next tap can finish on a fresh read', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store, sent, notices, review, finish } = overviewBatch(t, 1);
  delete store.refreshPendingAsks;
  store.refreshPendingAsks(['h1/s'], true);
  returnAsk(sent[0], 'token1');
  await tick();
  const [item] = review();
  const detail = open(YuyuInboxDetailPage, { store, rowId: item.key, lang: 'en' });
  t.after(() => detail.aboutToDisappear());
  t.mock.timers.tick(kit.OPEN_PAUSE_MS);
  detail.drawn.id = detail.desk.idOf(item);
  store.refreshPendingAsks(['h1/s'], true);
  assert.equal(store.readingPendingAsks('h1/s'), true);
  const start = sent.length;
  const pending = denyOnDetail(detail);
  await tick();
  t.mock.timers.tick(14999);
  await tick();
  assert.equal(detail.submitting, true);
  assert.deepEqual(notices, []);
  assert.equal(sent.length, start);
  t.mock.timers.tick(1);
  await pending;
  assert.equal(detail.submitting, false);
  assert.equal(notices.length, 1);
  assert.ok(notices[0]);
  assert.notEqual(notices[0], scope.overviewStrings('en').detailItemChanged);
  assert.equal(sent.length, start);
  const retry = denyOnDetail(detail);
  await tick();
  assert.equal(sent.length, start + 1);
  returnAsk(sent[start], 'token1');
  await tick();
  assert.equal(sent[start + 1]?.call.method, 'permissions.respond');
  assert.equal(sent[start + 1].call.params.requestId, 'token1');
  finish(start + 1);
  await retry;
  returnAsk(sent[start - 1], 'replacement');
  await tick();
  assert.equal(sent.filter(frame => frame.call.method === 'permissions.respond').length, 1);
});

for (const retry of ['toolbar', 'failed computer']) {
  test('inbox refresh replaces a retained approval after a failed read via the ' + retry, async t => {
    const { store, sent, page, visible } = await failedInboxReread(t);
    const before = sent.length;
    if (retry === 'toolbar') page.refresh();
    else {
      assert.equal(page.readings.find(row => row.hostId === 'h1').phase, 'failed');
      page.refresh('h1');
    }
    assert.equal(sent.length, before + 1);
    assert.equal(sent[before].client, store.clients.get('h1'));
    returnAsk(sent[before], 'replacement');
    await tick();
    page.sync();
    assert.deepEqual(visible(), ['other', 'replacement']);
    assert.equal(page.readings.find(row => row.hostId === 'h1').phase, 'ready');
  });
}

for (const change of ['account', 'server', 'pairing', 'pairing before the host list']) {
  test('pending approvals reload the same summary on a new ' + change, async t => {
    const { store, review, run, sent, versions, finish } = overviewBatch(t, 1);
    const id = 'h1/s';
    const pending = run(true);
    finish(0);
    await pending;
    delete store.refreshPendingAsks;
    const previous = store.pendingAsksBySession[id];
    assert.equal(previous.answeredHere, true);
    assert.ok(previous.answeredRequestIds.length);
    store.connections.set('h1', { connectionGeneration: 2 });
    store.refreshPendingAsks();
    assert.equal(sent.length, 1, 'same pairing reconnect');
    assert.equal(store.pendingAsksBySession[id], previous);
    assert.equal(store.overviewResolvedRecords.length, 1);
    store.activeSessionId = store.readySession = id;
    store.threads[id] = { entries: [nextPermission('token1').entry] };
    if (change === 'account') store.accountConnectionEpoch++;
    else if (change === 'server') store.workflowOwner = () => 'other-server';
    else {
      if (change === 'pairing') store.pairedAgainOrRemoved('h1');
      versions.h1 = 2;
    }
    store.refreshPendingAsks();
    assert.equal(store.overviewResolvedRecords.length, 0);
    assert.equal(sent.length, 2);
    const next = store.pendingAsksBySession[id];
    assert.equal(next.readKey, previous.readKey);
    assert.deepEqual(next.requests, []);
    assert.equal(next.answeredHere, false);
    assert.equal(next.answeredRequestIds, undefined);
    returnAsk(sent[1], 'next');
    await tick();
    assert.deepEqual(review().map(row => row.needItem.request.entry.permission.requestId), ['next']);
    assert.deepEqual(waitingPermissions(store).waiting.map(row => row.need.request.entry.permission.requestId), ['next']);
  });
}

for (const fallback of [false, true]) {
  test('pending approvals discard an earlier owner\'s ' + (fallback ? 'snapshot' : 'request list'), async t => {
    const { store, sent, versions, finish } = overviewBatch(t, 1);
    delete store.refreshPendingAsks;
    store.refreshPendingAsks(['h1/s'], true);
    if (fallback) {
      finish(0, { code: 'unknown_method', message: 'sessions.requests' });
      await tick();
      assert.equal(sent.at(-1).call.method, 'sessions.snapshot');
    }
    const old = sent.at(-1);
    versions.h1 = 2;
    assert.equal(old.canSend(), false);
    assert.equal(store.globalNeedItems().some(row => row.request), false);
    store.refreshPendingAsks();
    assert.notEqual(sent.at(-1), old);
    returnAsk(sent.at(-1), 'current');
    await tick();
    if (fallback) {
      old.client.receive({ type: 'response', id: old.call.id, result: {
        session: { id: 's', agentId: 'codex', title: 'Old', projectPath: '/demo', status: 'awaiting_permission',
          permissionCount: 1, updatedAt: 101, createdAt: 90, origin: 'user' },
        entries: [permissionEntry('old')], seq: 1,
      } });
    } else returnAsk(old, 'old');
    await tick();
    assert.equal(store.threads['h1/s'], undefined);
    assert.deepEqual(waitingPermissions(store).waiting.map(row => row.need.request.entry.permission.requestId), ['current']);
  });
}

test('a closed detail records its receipt without navigating away from the new selection', async t => {
  const gate = Promise.withResolvers();
  const first = request('a');
  const second = { ...request('b'), id: 'another' };
  const rows = [first, second];
  const recorded = [], navigation = [];
  const { page } = mount(t, {
    globalNeedItems: ids => rows.filter(row => !ids || ids.includes(row.hostId)),
    resolvePermissionOutcome: () => gate.promise,
    markRequestAnsweredOptimistically() {},
    recordOverviewResolved: record => recorded.push(record.hostId),
  });
  const detail = detailFor(t, page, first);
  detail.onSelectKey = key => navigation.push(key);
  detail.onBack = () => navigation.push('back');
  const perm = first.request.entry.permission;
  const sending = detail.submitPlainPermission(detail.view.item, first, perm, perm.options[1]);
  detail.aboutToDisappear();
  rows.shift(); // The computer removes the answered item before its receipt.
  detailFor(t, page, second);
  gate.resolve({ status: 'answered' });
  await sending;
  assert.deepEqual(recorded, ['a']);
  assert.deepEqual(navigation, []);
});

test('approval undo targets the submitted turn even if its receipt came after the request disappeared', async t => {
  for (const change of ['same turn', 'next turn', 'recreated', 'legacy']) {
    const need = request('a');
    let session = { id: need.sessionId, hostId: 'a', createdAt: 10, startedAt: change === 'legacy' ? undefined : 100 };
    let undo;
    const records = [], notes = [], alerts = [], rows = [need];
    const gate = Promise.withResolvers();
    const { page } = mount(t, {
      globalNeedItems: () => rows, findSession: () => session,
      resolvePermissionOutcome: () => gate.promise, markRequestAnsweredOptimistically() {},
      recordOverviewResolved: row => records.push(row),
      showToast: (msg, _label, action) => { if (action) undo = action; else alerts.push(msg); },
      deliverOverviewDecisionNote: async (...args) => {
        notes.push(args);
        // The undo starts a new turn before the transport acknowledges the write.
        session = { ...session, startedAt: 300 };
        return { delivered: true };
      },
    });
    const detail = detailFor(t, page, need);
    const permission = need.request.entry.permission;
    detail.openedKey = kit.permissionOpenKey(permission);
    const sending = detail.submitPlainPermission(detail.view.item, need, permission, permission.options[0]);
    rows.length = 0;
    if (change === 'next turn') session = { ...session, startedAt: 200 };
    gate.resolve({ status: 'answered' });
    await sending;
    assert.equal(records.length, 1);
    if (change === 'recreated') session = { ...session, createdAt: 20 };
    undo?.();
    undo?.();
    await tick();
    assert.equal(notes.length, change === 'same turn' || change === 'legacy' ? 1 : 0, change);
    if (notes.length) assert.deepEqual(alerts, [scope.overviewStrings('en').toastUndone]);
    if (change === 'recreated') assert.deepEqual(alerts, [scope.overviewStrings('en').detailItemChanged]);
  }
});

test('a late decision note cannot create an undo toast in a replacement account', async t => {
  const gate = Promise.withResolvers();
  const need = request('a');
  const sent = [], notices = [];
  const { page, child, store } = mount(t, {
    globalNeedItems: () => [need],
    resolvePermissionOutcome: async () => ({ status: 'answered' }),
    markRequestAnsweredOptimistically() {},
    showToast: (...args) => notices.push(args),
    deliverOverviewDecisionNote(...args) { sent.push(args); return gate.promise; },
  });
  const detail = detailFor(t, page, child.view.waiting[0].need);
  const permission = need.request.entry.permission;
  detail.openedKey = kit.permissionOpenKey(permission);
  detail.editNote('Please follow up');
  const sending = detail.submitPlainPermission(detail.view.item, need, permission, permission.options[0]);
  await tick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0][5](), true);
  store.overviewResolutionScope = () => 'different';
  assert.equal(sent[0][5](), false);
  gate.resolve({ delivered: true });
  await sending;
  assert.equal(notices.length, 0);
});

function noticeQuestion(t, secret = false, forwarded = false) {
  const need = request('a');
  [need.request] = kit.waitingOpenRequests([{
    id: 'entry', kind: 'question', createdAt: 100,
    question: { requestId: 'question', prompt: 'Next?', choices: [], secret },
  }]);
  if (forwarded) {
    const entry = need.request.entry;
    [need.request] = kit.waitingOpenRequests([{
      id: 'forwarded', kind: 'bot_work_request', createdAt: 100,
      botWorkRequest: {
        id: 'work', workSessionId: 'other', workHostId: 'b', workSessionTitle: 'Task',
        toolTitle: 'Next?', toolKind: 'ask', locations: [], permission: { requestId: 'question', options: [] },
        step: entry,
      },
    }]);
  }
  const key = 'a/notice/original';
  const drafts = new Map([[key, { text: 'From notification' }]]);
  const { page, child, store } = mount(t, {
    globalNeedItems: () => [need], inboxNotes: drafts,
    markRequestAnsweredOptimistically() {}, submitQuestion: async () => ({}),
  });
  const detail = detailFor(t, page, child.view.waiting[0].need);
  const card = () => {
    questionCards.length = 0;
    detail.BlockingRequestView(detail.view.item, need, need.request);
    return questionCards[0];
  };
  return { key, store, drafts, detail, card, need };
}

test('the original question recovers a failed notification reply and a receipt only clears that edit', async t => {
  for (const result of ['sent', 'replaced', 'gone']) {
    notices.replyKey = async (need, owner, pairing) => {
      assert.equal(pairing(need.hostId), 'pair-a');
      assert.equal(owner, 'me');
      return 'a/notice/original';
    };
    const { key, store, drafts, card } = noticeQuestion(t);
    assert.equal(card(), undefined);
    await tick();
    const { draft, onSubmit } = card();
    assert.deepEqual(draft.read(), [{ question: 0, choices: [], text: 'From notification' }]);
    const answers = [{ question: 0, choices: [], text: 'Edited' }];
    draft.write(answers);
    assert.equal(drafts.get(key).text, 'Edited');
    const gate = Promise.withResolvers();
    store.submitQuestion = () => gate.promise;
    const sending = onSubmit('question', answers);
    if (result === 'replaced') drafts.set(key, { text: 'Newer' });
    gate.resolve({ gone: result === 'gone' });
    await sending;
    assert.equal(drafts.get(key)?.text, result === 'sent' ? undefined : result === 'replaced' ? 'Newer' : 'Edited');
  }
});

test('a late notification draft never fills another visit, a secret field or a replacement account', async t => {
  for (const change of ['secret', 'moved', 'owner']) {
    const gate = Promise.withResolvers();
    let reads = 0;
    notices.replyKey = () => { reads++; return gate.promise; };
    const { key, store, drafts, card, detail } = noticeQuestion(t, change === 'secret');
    if (change === 'moved') {
      drafts.clear();
      detail.syncDraftForActiveItem();
      drafts.set(key, { text: 'Different' });
    }
    if (change === 'owner') store.overviewResolutionScope = () => 'other';
    gate.resolve(key);
    await tick();
    assert.equal(reads, change === 'secret' ? 0 : 1);
    assert.equal(card().draft, undefined);
  }
});

test('a forwarded Bot question restores only the matching notification and keeps later edits', async t => {
  for (const change of ['sent', 'replaced', 'secret', 'different']) {
    notices.replyKey = async need => need.request.asks.entry.question.requestId === 'question' &&
      need.request.entry.botWorkRequest.workHostId === 'b' && change !== 'different'
      ? 'a/notice/original' : '';
    const { key, drafts, card } = noticeQuestion(t, change === 'secret', true);
    await tick();
    const draft = card().questionDraft;
    if (change === 'secret' || change === 'different') {
      assert.equal(draft, undefined);
      continue;
    }
    assert.equal(draft.read()[0].text, 'From notification');
    if (change === 'replaced') drafts.set(key, { text: 'Later' });
    draft.discard();
    assert.equal(drafts.get(key)?.text, change === 'sent' ? undefined : 'Later');
  }
});

for (const kind of ['permission', 'question']) {
  test('reopening a ' + kind + ' cannot send a second answer until the first write fails', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { store, review, sent, finish } = overviewBatch(t, 1);
    if (kind === 'question') {
      store.pendingAsksBySession['h1/s'].requests = kit.waitingOpenRequests([{
        id: 'entry', kind: 'question', createdAt: 100,
        question: { requestId: 'token1', prompt: 'Next?', choices: [] },
      }]);
    }
    const visit = () => {
      const [item] = review();
      const page = open(YuyuInboxDetailPage, { store, rowId: item.key, lang: 'en' });
      t.mock.timers.tick(kit.OPEN_PAUSE_MS);
      page.drawn.id = page.desk.idOf(item);
      return page;
    };
    const answer = (page, allow) => {
      const item = page.view.item;
      const need = item.needItem;
      if (kind === 'permission') {
        const perm = need.request.entry.permission;
        page.openedKey = kit.permissionOpenKey(perm);
        return page.submitPlainPermission(item, need, perm, perm.options[allow ? 0 : 1]);
      }
      questionCards.length = 0;
      page.BlockingRequestView(item, need, need.request);
      return questionCards[0].onSubmit('token1', [{ question: 0, choices: [], text: allow ? 'yes' : 'no' }]);
    };
    const first = visit();
    const sending = answer(first, true);
    assert.equal(sent[0].canSend(), true);
    first.aboutToDisappear();
    const next = visit();
    t.after(() => next.aboutToDisappear());
    const duplicate = answer(next, false);
    await tick();
    assert.equal(sent.length, 1);
    finish(0, { code: 'internal', message: 'try again' });
    await Promise.all([sending, duplicate]);
    const retry = answer(next, false);
    assert.deepEqual(sent.map(({ call }) => call.params.optionId ?? call.params.answers[0].text), ['yes', 'no']);
    assert.equal(sent[1].canSend(), true);
    finish(1);
    await retry;
  });
}

test('a question receipt leaves the replacement or parallel question open and selected', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const question = (requestId, id = 'entry') => kit.waitingOpenRequests([{
    id, kind: 'question', createdAt: 100,
    question: { requestId, prompt: 'Next?', choices: [] },
  }]);
  for (const change of ['before redraw', 'after redraw', 'parallel']) {
    const { store, review, sent, finish } = overviewBatch(t, 1);
    const original = store.pendingAsksBySession['h1/s'];
    original.requests = question('first');
    const [item] = review();
    const navigation = [];
    const page = open(YuyuInboxDetailPage, {
      store, rowId: item.key, lang: 'en', getUIContext: () => ({}),
      onSelectKey: key => navigation.push(key), onBack: () => navigation.push('back'),
    });
    t.after(() => page.aboutToDisappear());
    t.mock.timers.tick(kit.OPEN_PAUSE_MS);
    page.drawn.id = page.desk.idOf(item);
    questionCards.length = 0;
    page.BlockingRequestView(item, item.needItem, item.needItem.request);
    const sending = questionCards[0].onSubmit('first', [{ question: 0, choices: [], text: 'yes' }]);
    assert.equal(sent[0].canSend(), true);
    const requests = change === 'parallel' ? question('first').concat(question('second', 'other')) : question('second');
    store.pendingAsksBySession['h1/s'] = { ...original, requests };
    if (change !== 'before redraw') page.refreshQueue();
    finish(0);
    await sending;
    assert.deepEqual(review().map(row => row.needItem.request.entry.question.requestId), ['second']);
    assert.equal(page.view.item?.needItem.request.entry.question.requestId, 'second');
    if (change !== 'parallel') assert.deepEqual(navigation, []);
  }
});

test('inbox task and routine links select only the matching computer and return to the list for ambiguous runs', async t => {
  const { externalPage } = await import('../main/ets/yuyu/parity/YuyuShellModel.ts');
  const rows = ['a', 'b'].flatMap(hostId => [
    { ...request(hostId), id: hostId + '/task/t', kind: 'task', sessionId: undefined, request: undefined,
      task: { id: 't', title: 'Check repo', updatedAt: 123, needsYou: true, steps: [] } },
    { ...request(hostId), id: hostId + '/s::entry', kind: 'routine_run', routine: { id: 'r', name: 'Check repo' } },
  ]);
  const selections = [];
  rows.push({ ...request('b'), id: 'b/other::other', sessionId: 'b/t' });
  const { page } = mount(t, { globalNeedItems: () => rows, loadTaskView() {} },
    { onSelectTarget: (...args) => selections.push(args) });
  const follow = uri => {
    const route = externalPage(kit.parseExternalDeepLink(uri), 'a');
    assert.equal(route.kind, 'need');
    page.targetHostId = route.hostId ?? '';
    page.targetId = route.targetId ?? '';
    page.sync();
    return page.selected;
  };
  assert.deepEqual(follow('yuyu://inbox?hostId=b&taskId=t'), { hostId: 'b', key: 'b/task/t' });
  assert.deepEqual(follow('yuyu://overview/inbox?hostId=b&routineId=r'), { hostId: 'b', key: 'b/s::entry' });
  assert.equal(follow('yuyu://inbox?taskId=t').key, '');
  rows.push({ ...rows[3], id: 'b/s::other', request: request('b', 'safe', 'other').request });
  assert.equal(follow('yuyu://inbox?hostId=b&routineId=r').key, '');
  assert.deepEqual(selections, [['', ''], ['', '']]);
});

test('the Inbox detail’s embedded RequestDock waits for the live settings request and answers once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store, sent, review, finish } = overviewBatch(t, 1);
  const request = pagerRow('settings').request;
  store.pendingAsksBySession['h1/s'].requests = [request];
  const [item] = review();
  const detail = open(YuyuInboxDetailPage, { store, rowId: item.key, palette: LIGHT_PALETTE, lang: 'en' });
  t.after(() => detail.aboutToDisappear());
  t.mock.timers.tick(kit.OPEN_PAUSE_MS);
  detail.drawn.id = detail.desk.idOf(item);
  docks.length = 0;
  detail.BlockingRequestView(item, item.needItem, request);
  assert.equal(docks.length, 1);
  const { RequestDock } = load('components/RequestDock.ets', {
    ...scope, ...botFeedback, ...requestFeedback, IOS_PARITY_UI: true, PendingActionTracker, showAppToast() {},
  });
  const dock = Object.assign(new RequestDock.struct(), docks[0]);
  const read = Promise.withResolvers();
  const waits = [];
  let reading = true;
  store.readingPendingAsks = id => reading && id === 'h1/s';
  store.waitForPendingAsks = id => { waits.push(id); return read.promise; };
  const first = dock.runAction(dock.current(), 'keep');
  const duplicate = dock.runAction(dock.current(), 'keep');
  await tick();
  assert.deepEqual(waits, ['h1/s']);
  assert.equal(sent.length, 0);
  reading = false;
  read.resolve();
  await tick();
  assert.deepEqual(sent.map(({ call }) => [call.method, call.params.decision]), [['settings.answerChange', 'keep']]);
  finish(0);
  await Promise.all([first, duplicate]);
  assert.equal(sent.filter(({ call }) => call.method === 'settings.answerChange').length, 1);
});


test('#2387 round4: wide YuyuNeedPage keeps inline GenUI card across draft saves and rebuilds on request or status change', t => {
  const makeNeed = (overrides = {}) => {
    const genUi = {
      id: 'form-1',
      title: 'Choose',
      status: 'waiting',
      interaction: 'blocking',
      stateJson: '{}',
      initialStateJson: '{}',
      mode: 'spec',
      specBody: [{ type: 'input', bind: 'first' }],
      specFooterActions: [{ id: 'ok', actionId: 'submit', label: 'Submit' }],
      ...overrides,
    };
    const entry = { id: genUi.id, kind: 'genui', createdAt: 100, genUi };
    const req = {
      id: genUi.id,
      kind: 'genui',
      entryId: genUi.id,
      calm: false,
      answeredInline: true,
      closesOnExpire: true,
      entry,
    };
    return {
      id: 'need-genui',
      hostId: 'a',
      hostName: 'Computer a',
      hostOnline: true,
      kind: 'session',
      title: 'Design',
      sessionId: 'a/s',
      folder: '',
      projectName: 'Design',
      askedAt: 100,
      agentIds: [],
      request: req,
    };
  };

  let row = makeNeed({ stateJson: '{}' });
  const initialIdentity = model.needCardIdentity(row);
  const { page, child } = mount(t, { globalNeedItems: () => [row] }, { isWide: true });
  const detail = detailFor(t, page, row);
  const initial = detail.view.item;
  const initialKey = scope.reviewItemRevision(initial, 'en');
  const initialGuard = detail.checkFor(initial);
  initialGuard(row.request.id);

  // The embedded inbox draws the stage by reviewItemRevision and checks the live queue at send time.
  row = makeNeed({ stateJson: JSON.stringify({ first: 'hello' }) });
  assert.equal(model.needCardIdentity(row), initialIdentity);
  assert.equal(row.request.entry.genUi.stateJson, JSON.stringify({ first: 'hello' }), 'needCardIdentity must not mutate original stateJson');
  child.update();
  detail.refreshQueue();
  assert.equal(detail.view.item, initial);
  assert.equal(scope.reviewItemRevision(detail.queueItems()[0], 'en'), initialKey);
  initialGuard(row.request.id);

  // Changing id, status, mode, interaction, title, specBody, html, or specFooterActions must change identity.
  for (const [label, patch] of [
    ['id', { id: 'form-2' }],
    ['status', { status: 'expired' }],
    ['mode', { mode: 'html' }],
    ['interaction', { interaction: 'inline' }],
    ['title', { title: 'Other title' }],
    ['specBody', { specBody: [{ type: 'input', bind: 'other' }] }],
    ['html', { html: '<p>new</p>' }],
    ['specFooterActions', { specFooterActions: [{ id: 'ok', actionId: 'submit', label: 'Confirm' }] }],
  ]) {
    assert.notEqual(model.needCardIdentity(makeNeed(patch)), initialIdentity, `changing ${label} must change needCardIdentity`);
  }

  // A status change must rebuild the embedded stage and invalidate the old guard.
  row = makeNeed({ stateJson: JSON.stringify({ first: 'hello' }), status: 'expired' });
  child.update();
  detail.refreshQueue();
  assert.notEqual(scope.reviewItemRevision(detail.view.item, 'en'), initialKey);
  assert.throws(() => initialGuard(row.request.id), kit.AnswerNotShown);
});


test('YuyuInboxDetailPage wires ThreadRefDirectory with syncLists across body, explanation, plan, summary and routes session/request taps', t => {
  const bot = {
    id: 'bot-1', hostId: 'a', name: 'Helper', agentId: 'codex', mainSessionId: 'main-s',
    chats: [{ id: 'main', sessionId: 'main-s', kind: 'main', title: 'Main' }],
  };
  const msgA = {
    id: 'm-a', title: 'Check kettu://artifact/art-1', taskTitle: '', kind: 'hand_off', unread: true, status: 'open',
    sessionId: 's-msg', createdAt: 10, updatedAt: 20,
    context: 'See [Session](kettu://session/shared-1) and [Job](kettu://request/req-0123456789ab)',
    options: [{ id: 'opt-1', label: 'Use remote', summary: 'Step [Remote](kettu://session/b/step-1)' }],
  };
  const msgB = {
    id: 'm-b', title: 'From B', taskTitle: '', kind: 'report', unread: true, status: 'open',
    sessionId: 's-msg-b', createdAt: 30, updatedAt: 40,
    context: 'Check [Session](kettu://session/shared-1)',
  };

  let inboxState = kit.createEmptyAgentInboxState();
  inboxState = kit.applyAgentInboxList(inboxState, 'a', [msgA]);
  inboxState = kit.applyAgentInboxList(inboxState, 'b', [msgB]);

  const openedSessions = [];
  const openedBotChats = [];
  const openedBotTasks = [];
  const { store, page } = mount(t, {
    agentInboxState: inboxState,
    markInboxThread: async () => {},
    bots: [bot],
    sessions: [
      { id: 'a/shared-1', hostId: 'a', title: 'Session on A', phase: 'idle', status: 'idle', updatedAt: 10, pendingRequestCount: 0 },
      { id: 'b/shared-1', hostId: 'b', title: 'Session on B', phase: 'idle', status: 'idle', updatedAt: 10, pendingRequestCount: 0 },
    ],
    botSessions: [
      {
        id: 'a/main-s', hostId: 'a', title: 'Bot Main', origin: 'bot_main', phase: 'idle', status: 'idle',
        updatedAt: 10, pendingRequestCount: 0, bot: { botId: 'bot-1', role: 'main', homeHostId: 'a' },
      },
      {
        id: 'b/work-1', hostId: 'b', title: 'Bot Work', origin: 'bot_work', phase: 'running', status: 'running',
        updatedAt: 10, pendingRequestCount: 0, bot: { botId: 'bot-1', role: 'work', homeHostId: 'a' },
      },
    ],
    taskSessions: [
      { id: 'b/step-1', hostId: 'b', title: 'Remote Step', phase: 'running', status: 'running', updatedAt: 10, pendingRequestCount: 0 },
    ],
    botRequests: [
      { id: 'req-0123456789ab', hostId: 'a', targetHostId: 'b', botId: 'bot-1', title: 'Queued job', status: 'queued', updatedAt: 50 },
      { id: 'req-abcdef012345', hostId: 'a', targetHostId: 'b', botId: 'bot-1', title: 'Running job', status: 'running', sessionId: 'work-1', updatedAt: 60 },
    ],
    botById: (h, id) => store.bots.find(b => b.hostId === h && b.id === id),
    resolveBotHomeHost: (worker, ref) => ref?.homeHostId || worker,
  }, {
    targetHostId: 'a',
    targetId: 'msg:a/m-a',
    onOpenSession: id => openedSessions.push(id),
    onOpenBotChat: (h, b, c) => openedBotChats.push([h, b, c]),
    onOpenBotTasks: (h, b, r) => openedBotTasks.push([h, b, r]),
  });

  markdownCalls.length = 0;
  textOn(page);
  const detail = mountedComponent(page, YuyuInboxDetailPage);
  assert.ok(detail, 'YuyuInboxDetailPage should mount');
  assert.ok(detail.threadRefs, 'YuyuInboxDetailPage should hold a ThreadRefDirectory');
  assert.equal(detail.threadRefs.github, undefined, 'must use syncLists only, never sync with GitHub');

  // Title MarkdownText has no threadRefs; body (context) and summary (opt.summary) both receive threadRefs.
  const titleMd = markdownCalls.find(c => JSON.stringify(c.blocks).includes('art-1'));
  const contextMd = markdownCalls.find(c => JSON.stringify(c.blocks).includes('shared-1'));
  const summaryMd = markdownCalls.find(c => JSON.stringify(c.blocks).includes('step-1'));
  assert.ok(titleMd, 'title MarkdownText rendered');
  assert.equal(titleMd.threadRefs, undefined, 'title should not pass threadRefs');
  assert.ok(contextMd && contextMd.threadRefs === detail.threadRefs, 'body context should pass threadRefs');
  assert.ok(summaryMd && summaryMd.threadRefs === detail.threadRefs, 'option summary with thread ref should render MarkdownText with threadRefs');

  // Bare session resolves on message host A first.
  detail.threadRefs.onOpen({ kind: 'session', id: 'shared-1' });
  // Remote step on host B opens host B session.
  detail.threadRefs.onOpen({ kind: 'session', hostId: 'b', id: 'step-1' });
  // Bot main chat opens Bot chat route.
  detail.threadRefs.onOpen({ kind: 'session', id: 'main-s' });
  // Request without session opens Bot tasks route; request with session opens its session.
  detail.threadRefs.onOpen({ kind: 'request', id: 'req-0123456789ab' });
  detail.threadRefs.onOpen({ kind: 'request', id: 'req-abcdef012345' });
  // Unlisted session does nothing.
  detail.threadRefs.onOpen({ kind: 'session', hostId: 'unpaired', id: 'ghost' });

  assert.deepEqual(openedSessions, ['a/shared-1', 'b/step-1', 'b/work-1']);
  assert.deepEqual(openedBotChats, [['a', 'bot-1', 'main']]);
  assert.deepEqual(openedBotTasks, [['a', 'bot-1', 'req-0123456789ab']]);

  // Switching to a message from host B re-syncs threadRefs to host B.
  detail.hostId = 'b';
  detail.hostScope = 'b';
  detail.rowId = 'msg:b/m-b';
  textOn(detail);
  openedSessions.length = 0;
  detail.threadRefs.onOpen({ kind: 'session', id: 'shared-1' });
  assert.deepEqual(openedSessions, ['b/shared-1']);

  // Plan and LastAgentMessage (explanation) also pass threadRefs when rendering MarkdownText.
  const planPerm = kit.waitingOpenRequests([{
    id: 'plan-1', kind: 'permission', createdAt: 100, permission: {
      requestId: 'plan-req', sessionId: 's', actionKind: 'plan', toolKind: 'other',
      title: 'Review plan', summary: '', risk: 'safe',
      plan: { markdown: 'Inspect [Session](kettu://session/shared-1)' },
      options: [{ optionId: 'yes', label: 'Approve', kind: 'allow_once', tone: 'primary' }],
    },
  }])[0];
  const needItem = {
    id: 'need-plan', hostId: 'a', hostName: 'Mac a', hostOnline: true, kind: 'session',
    title: 'Plan', sessionId: 'a/s', folder: '', projectName: '', askedAt: 100, agentIds: [],
    request: planPerm,
  };
  store.globalNeedItems = () => [needItem];
  markdownCalls.length = 0;
  const planDetail = open(YuyuInboxDetailPage, {
    store, hostId: 'a', hostScope: 'a', rowId: 'need-plan', palette: LIGHT_PALETTE, lang: 'en',
  });
  textOn(planDetail);
  const planMd = markdownCalls.find(c => JSON.stringify(c.blocks).includes('Inspect'));
  assert.ok(planMd && planMd.threadRefs === planDetail.threadRefs, 'plan MarkdownText should pass threadRefs');

  const permNeed = request('a');
  store.globalNeedItems = () => [permNeed];
  store.sessionOutputsFor = () => ({ reply: 'Look at [Session](kettu://session/shared-1)' });
  markdownCalls.length = 0;
  const permDetail = open(YuyuInboxDetailPage, {
    store, hostId: 'a', hostScope: 'a', rowId: permNeed.id, palette: LIGHT_PALETTE, lang: 'en',
  });
  textOn(permDetail);
  const explainMd = markdownCalls.find(c => JSON.stringify(c.blocks).includes('Look at'));
  assert.ok(explainMd && explainMd.threadRefs === permDetail.threadRefs, 'LastAgentMessage with thread ref should render MarkdownText with threadRefs');
  permDetail.aboutToDisappear();

  // Disappearing disposes ThreadRefDirectory.
  let disposed = false;
  const origDispose = planDetail.threadRefs.dispose.bind(planDetail.threadRefs);
  planDetail.threadRefs.dispose = () => { disposed = true; origDispose(); };
  planDetail.aboutToDisappear();
  assert.equal(disposed, true);
});

test('tapping an inbox Bot row opens its exact Bot chat only for bot_main and falls back to detail otherwise', t => {
  const botMainMsg = { ...report('Side chat reply'), id: 'm-main', botId: 'bot', sessionId: 'chat-side', createdAt: 10 };
  const botWorkMsg = { ...report('Work progress'), id: 'm-work', botId: 'bot', sessionId: 'work-1', createdAt: 9 };
  const goneBotMsg = { ...report('Moved Bot note'), id: 'm-gone', botId: 'moved', sessionId: 'old-main', createdAt: 8 };
  const sessions = {
    'a/chat-side': { id: 'a/chat-side', hostId: 'a', origin: 'bot_main', bot: { botId: 'bot', role: 'main' } },
    'b/work-1': { id: 'b/work-1', hostId: 'b', origin: 'bot_work', bot: { botId: 'bot', role: 'work', homeHostId: 'a' } },
    'a/old-main': { id: 'a/old-main', hostId: 'a', origin: 'bot_main', bot: { botId: 'moved', role: 'main' } },
  };
  let state = kit.applyAgentInboxList(kit.createEmptyAgentInboxState(), 'a', [botMainMsg, goneBotMsg]);
  state = kit.applyAgentInboxList(state, 'b', [botWorkMsg]);
  const events = [];
  const { child } = mount(t, {
    hosts: [host('a'), host('b')],
    bots: [
      { id: 'bot', hostId: 'a', name: 'Helper', chats: [{ id: 'side', kind: 'user', sessionId: 'chat-side' }] },
      // Colliding same-ID Bot on worker host b must never hijack b's bot_work inbox row.
      { id: 'bot', hostId: 'b', name: 'WorkerSameId', chats: [{ id: 'main', kind: 'main', sessionId: 'other' }] },
    ],
    findSession: id => sessions[id],
    agentInboxState: state,
    markInboxThread: async (thread, unread) => { events.push(['read', thread.latest.id, unread]); return true; },
  }, {
    onOpenBot: (h, b) => events.push(['botAbout', h, b]),
    onOpenBotChat: (h, b, c) => events.push(['botChat', h, b, c]),
    onSelectTarget: (h, k) => events.push(['detail', h, k]),
  });

  const rowFor = id => child.view.messages.find(r => r.messageId === id);
  // 1. bot_main with matching chat -> mark read and open that exact Bot chat, never botAbout.
  child.onOpen(rowFor('m-main'));
  // 2. bot_work on host b (even with colliding same-ID Bot on b) -> open message detail, never botAbout/botChat.
  child.onOpen(rowFor('m-work'));
  // 3. bot_main whose Bot is gone/moved -> open message detail, never botAbout.
  child.onOpen(rowFor('m-gone'));

  assert.deepEqual(events, [
    ['read', 'm-main', false],
    ['botChat', 'a', 'bot', 'side'],
    ['detail', 'b', 'msg:b/m-work'],
    ['detail', 'a', 'msg:a/m-gone'],
  ]);
});

test('YuyuInboxDetailPage checks Bot existence after list load for bot_work and paired host for bot_delivery and blocking open-session', t => {
  const opened = [];
  const toasts = [];
  const botWorkItem = {
    ...request('b'),
    id: 'b/work-1::req',
    kind: 'bot_work',
    hostId: 'b',
    sessionId: 'b/work-1',
    botId: 'bot-1',
    botHomeHostId: 'a',
    request: {
      id: 'dec-1',
      kind: 'decision',
      entry: { id: 'e-dec', kind: 'decision', createdAt: 100 },
    },
  };
  const deliveryReq = {
    id: 'req-deliv',
    hostId: 'a',
    targetHostId: 'unpaired',
    botId: 'bot-1',
    sessionId: 's-deliv',
    title: 'Ship patch',
    updatedAt: 200,
    delivery: { summary: 'Ready to ship', checks: [], steps: [] },
  };
  let botListLoaded = false;
  let pairedHosts = new Set(['a', 'b']);
  const { page, store } = mount(t, {
    hosts: [host('a'), host('b')],
    bots: [],
    hasPairedHost: id => pairedHosts.has(id),
    hasCurrentBotList: id => id === 'a' && botListLoaded,
    globalNeedItems: () => [botWorkItem],
    pendingBotDeliveries: () => [deliveryReq],
    showToast: (text, _a, _b, tone) => toasts.push([text, tone]),
  }, {
    targetHostId: 'b',
    targetId: botWorkItem.id,
    onOpenBot: (h, b) => opened.push(['bot', h, b]),
    onOpenSession: sid => opened.push(['session', sid]),
  });

  const detail = mountedComponent(page, YuyuInboxDetailPage);
  assert.ok(detail);

  // 1. bot_work when host a's Bot list has NOT been read yet -> still opens Bot (Rule 3).
  assert.equal(detail.openSourceLabel(detail.view.item), scope.overviewStrings('en').detailOpenBot);
  detail.openItemSource(detail.view.item);
  assert.deepEqual(opened.splice(0), [['bot', 'a', 'bot-1']]);

  // 2. Once host a's Bot list IS read and bot-1 is absent -> falls back to Open session on paired host b.
  botListLoaded = true;
  assert.equal(detail.openSourceLabel(detail.view.item), scope.overviewStrings('en').detailOpenSession);
  detail.openItemSource(detail.view.item);
  assert.deepEqual(opened.splice(0), [['session', 'b/work-1']]);

  // 3. Blocking card RequestDock onOpenRequest for an unpaired host -> alert toast, never opens session.
  pairedHosts = new Set(['a']);
  store.hosts = [host('a')];
  docks.length = 0;
  textOn(detail);
  assert.ok(docks.length > 0, 'RequestDock should render for blocking item');
  docks.at(-1).onOpenRequest();
  assert.deepEqual(opened, []);
  assert.deepEqual(toasts.splice(0), [[targetComputerNotPairedText('en'), 'alert']]);

  // 4. bot_delivery targeting an unpaired computer -> alert toast, never opens session.
  const deliveryItem = scope.buildUnifiedReviewItems(store, null).find(i => i.kind === 'bot_delivery');
  assert.ok(deliveryItem);
  detail.openItemSource(deliveryItem);
  assert.deepEqual(opened, []);
  assert.deepEqual(toasts.splice(0), [[targetComputerNotPairedText('en'), 'alert']]);
});


test('YuyuInboxDetailPage still opens sessions for computers in the list with other_account, removed, or rejected reasons, and rejects absent computers', t => {
  for (const reason of ['other_account', 'removed', 'rejected']) {
    const opened = [];
    const toasts = [];
    const listedBlocking = {
      ...request('b'),
      id: 'b/s-1::req',
      hostId: 'b',
      sessionId: 'b/s-1',
      request: { id: 'dec-listed', kind: 'decision', entry: { id: 'e-dec', kind: 'decision', createdAt: 100 } },
    };
    const absentBlocking = {
      ...request('ghost'),
      id: 'ghost/s-2::req',
      hostId: 'ghost',
      sessionId: 'ghost/s-2',
    };
    const listedDeliveryWithSession = {
      id: 'req-listed-sid',
      hostId: 'a',
      targetHostId: 'b',
      botId: 'bot-1',
      sessionId: 's-deliv',
      title: 'Delivery on listed host',
      updatedAt: 200,
      delivery: { summary: 'Ready', steps: [] },
    };
    const listedDeliveryNoSession = {
      id: 'req-listed-bot',
      hostId: 'b',
      botId: 'bot-1',
      title: 'Delivery without session on listed host',
      updatedAt: 190,
      delivery: { summary: 'Ready', steps: [] },
    };
    const absentDeliveryWithSession = {
      id: 'req-absent-sid',
      hostId: 'a',
      targetHostId: 'ghost',
      botId: 'bot-1',
      sessionId: 's-ghost',
      title: 'Delivery on absent host',
      updatedAt: 180,
      delivery: { summary: 'Ready', steps: [] },
    };
    const absentDeliveryNoSession = {
      id: 'req-absent-bot',
      hostId: 'ghost',
      botId: 'bot-1',
      title: 'Delivery without session on absent host',
      updatedAt: 170,
      delivery: { summary: 'Ready', steps: [] },
    };
    const hosts = [host('a'), { ...host('b'), connectionReason: reason }];
    const { page, store } = mount(t, {
      hosts,
      bots: [{ id: 'bot-1', hostId: 'b', name: 'Helper' }],
      hostById: id => hosts.find(h => h.id === id),
      hasPairedHost: id => kit.isPairedBotHomeHost(hosts.find(h => h.id === id)),
      globalNeedItems: () => [listedBlocking, absentBlocking],
      pendingBotDeliveries: () => [
        listedDeliveryWithSession,
        listedDeliveryNoSession,
        absentDeliveryWithSession,
        absentDeliveryNoSession,
      ],
      showToast: (text, _a, _b, tone) => toasts.push([text, tone]),
    }, {
      targetHostId: 'b',
      targetId: listedBlocking.id,
      onOpenBot: (h, b) => opened.push(['bot', h, b]),
      onOpenSession: sid => opened.push(['session', sid]),
    });

    assert.equal(store.hasPairedHost('b'), false, reason);
    assert.ok(store.hostById('b'), reason);

    const detail = mountedComponent(page, YuyuInboxDetailPage);
    assert.ok(detail);
    const items = scope.buildUnifiedReviewItems(store, null);
    const byKey = key => items.find(i => i.key === key);

    // Listed host with terminal connectionReason still opens session with no alert toast.
    detail.openItemSource(byKey(listedBlocking.id));
    assert.deepEqual(opened.splice(0), [['session', 'b/s-1']], reason);
    assert.deepEqual(toasts, [], reason);

    docks.length = 0;
    textOn(detail);
    assert.ok(docks.length > 0, reason);
    docks.at(-1).onOpenRequest();
    assert.deepEqual(opened.splice(0), [['session', 'b/s-1']], reason);
    assert.deepEqual(toasts, [], reason);

    detail.openItemSource(byKey(scope.botDeliveryReviewKey('b', 'req-listed-sid')));
    assert.deepEqual(opened.splice(0), [['session', 'b/s-deliv']], reason);
    assert.deepEqual(toasts, [], reason);

    // Listed host with terminal connectionReason & no sessionId must NOT falsely say "not paired" and must NOT open Bot.
    detail.openItemSource(byKey(scope.botDeliveryReviewKey('b', 'req-listed-bot')));
    assert.deepEqual(opened, [], reason);
    assert.deepEqual(toasts, [], reason);

    // Host absent from store.hosts shows alert toast and does not navigate.
    detail.openItemSource(byKey(absentBlocking.id));
    assert.deepEqual(opened, [], reason);
    assert.deepEqual(toasts.splice(0), [[targetComputerNotPairedText('en'), 'alert']], reason);

    detail.openItemSource(byKey(scope.botDeliveryReviewKey('ghost', 'req-absent-sid')));
    assert.deepEqual(opened, [], reason);
    assert.deepEqual(toasts.splice(0), [[targetComputerNotPairedText('en'), 'alert']], reason);

    detail.openItemSource(byKey(scope.botDeliveryReviewKey('ghost', 'req-absent-bot')));
    assert.deepEqual(opened, [], reason);
    assert.deepEqual(toasts.splice(0), [[targetComputerNotPairedText('en'), 'alert']], reason);
  }
});


test('YuyuInboxDetailPage hides the source button for a sessionless bot_delivery whose Bot is missing', t => {
  const opened = [];
  const toasts = [];
  const sessionlessReq = {
    id: 'req-no-sid',
    hostId: 'a',
    botId: 'bot-gone',
    title: 'Ship patch without session',
    updatedAt: 200,
    delivery: { summary: 'Ready to ship', checks: [], steps: [] },
  };
  const withSessionReq = {
    id: 'req-with-sid',
    hostId: 'a',
    botId: 'bot-gone',
    sessionId: 's-keep',
    title: 'Ship patch with session',
    updatedAt: 190,
    delivery: { summary: 'Ready to ship', checks: [], steps: [] },
  };
  let botListLoaded = false;
  const hosts = [host('a')];
  const { page, store } = mount(t, {
    hosts,
    bots: [],
    hostById: id => hosts.find(h => h.id === id),
    hasPairedHost: id => kit.isPairedBotHomeHost(hosts.find(h => h.id === id)),
    hasCurrentBotList: id => id === 'a' && botListLoaded,
    pendingBotDeliveries: () => [sessionlessReq, withSessionReq],
    showToast: (text, _a, _b, tone) => toasts.push([text, tone]),
  }, {
    targetHostId: 'a',
    targetId: scope.botDeliveryReviewKey('a', 'req-no-sid'),
    onOpenBot: (h, b) => opened.push(['bot', h, b]),
    onOpenSession: sid => opened.push(['session', sid]),
  });

  const detail = mountedComponent(page, YuyuInboxDetailPage);
  assert.ok(detail);
  const strings = scope.overviewStrings('en');

  // 1. Before host a's Bot list has loaded, the button is shown and opens the Bot.
  assert.equal(detail.openSourceLabel(detail.view.item), strings.detailOpenBot);
  const beforeBtn = controls(detail).find(c => c.label.includes(strings.detailOpenBot));
  assert.ok(beforeBtn, 'source button should render before Bot list loads');
  beforeBtn.press();
  assert.deepEqual(opened.splice(0), [['bot', 'a', 'bot-gone']]);
  assert.deepEqual(toasts, []);

  // 2. Once host a's Bot list is loaded and bot-gone is absent, hide the button (never show a dead "Open session" button or open "Bot not found").
  botListLoaded = true;
  assert.equal(detail.openSourceLabel(detail.view.item), '');
  const labelsWhenGone = controls(detail).map(c => c.label);
  assert.equal(labelsWhenGone.some(l => l.includes(strings.detailOpenSession) || l.includes(strings.detailOpenBot) || l.includes('external')), false);
  detail.openItemSource(detail.view.item);
  assert.deepEqual(opened, []);
  assert.deepEqual(toasts, []);

  // 3. If the Bot is present in the loaded list, the button returns and opens the Bot.
  store.bots = [{ id: 'bot-gone', hostId: 'a', name: 'Helper' }];
  assert.equal(detail.openSourceLabel(detail.view.item), strings.detailOpenBot);
  const presentBtn = controls(detail).find(c => c.label.includes(strings.detailOpenBot));
  assert.ok(presentBtn);
  presentBtn.press();
  assert.deepEqual(opened.splice(0), [['bot', 'a', 'bot-gone']]);

  // 4. A bot_delivery that DOES have a sessionId still renders "Open session" even when the Bot is gone.
  store.bots = [];
  const withSessionItem = scope.buildUnifiedReviewItems(store, null)
    .find(i => i.key === scope.botDeliveryReviewKey('a', 'req-with-sid'));
  assert.ok(withSessionItem);
  assert.equal(detail.openSourceLabel(withSessionItem), strings.detailOpenSession);
  detail.openItemSource(withSessionItem);
  assert.deepEqual(opened.splice(0), [['session', 'a/s-keep']]);
});


test('YuyuInboxDetailPage distinguishes damaged and unread computer pairings from unpaired computers and opens repair', t => {
  const { damagedPairingsStrings } = load('theme/DamagedPairingsStrings.ets');
  const { stringsFor } = load('theme/Strings.ets');

  for (const lang of ['zh-CN', 'en']) {
    const opened = [];
    const toasts = [];
    let repaired = 0;
    const blocking = {
      ...request('ghost'),
      id: 'ghost/s-2::req',
      hostId: 'ghost',
      sessionId: 'ghost/s-2',
    };
    const deliveryNoSession = {
      id: 'req-damaged-bot',
      hostId: 'ghost',
      botId: 'bot-1',
      title: 'Delivery on damaged host',
      updatedAt: 190,
      delivery: { summary: 'Ready', steps: [] },
    };
    const { page, store } = mount(t, {
      hosts: [host('a')],
      hostsUnread: false,
      unreadableHostIds: ['ghost'],
      bots: [],
      hostById: id => store.hosts.find(h => h.id === id),
      hasPairedHost: id => store.hosts.some(h => h.id === id),
      globalNeedItems: () => [blocking],
      pendingBotDeliveries: () => [deliveryNoSession],
      showToast: (msg, action, onAction, icon) => toasts.push({ msg, action, onAction, icon }),
    }, {
      language: lang,
      targetHostId: 'ghost',
      targetId: blocking.id,
      onOpenBot: (h, b) => opened.push(['bot', h, b]),
      onOpenSession: sid => opened.push(['session', sid]),
      onRepairPairing: () => { repaired += 1; },
    });

    const detail = mountedComponent(page, YuyuInboxDetailPage);
    assert.ok(detail);
    const items = scope.buildUnifiedReviewItems(store, null);
    const byKey = key => items.find(i => i.key === key);

    // 1. Damaged host: both session open and sessionless bot_delivery show oneDamaged + repair action.
    detail.openItemSource(byKey(blocking.id));
    assert.deepEqual(opened, []);
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].msg, damagedPairingsStrings(lang).oneDamaged);
    assert.equal(toasts[0].action, stringsFor(lang).hostsTitle);
    toasts[0].onAction();
    assert.equal(repaired, 1);

    toasts.length = 0;
    detail.openItemSource(byKey(scope.botDeliveryReviewKey('ghost', 'req-damaged-bot')));
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].msg, damagedPairingsStrings(lang).oneDamaged);
    assert.equal(toasts[0].action, stringsFor(lang).hostsTitle);
    toasts[0].onAction();
    assert.equal(repaired, 2);

    // 2. Unread computer list: closedTitle + repair action.
    toasts.length = 0;
    store.hostsUnread = true;
    store.unreadableHostIds = [];
    detail.openItemSource(byKey(blocking.id));
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].msg, damagedPairingsStrings(lang).closedTitle);
    assert.equal(toasts[0].action, stringsFor(lang).hostsTitle);
    toasts[0].onAction();
    assert.equal(repaired, 3);
  }
});
