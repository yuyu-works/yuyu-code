import assert from 'node:assert/strict';
import test from 'node:test';
import * as decisionNote from '../main/ets/state/OverviewDecisionNote.ts';
import { pendingErrorMessage } from '../main/ets/yuyu/YuyuPendingText.ts';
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
import * as team from '../main/ets/yuyu/YuyuTeamViewText.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';
import { homeWaitingCount } from '../main/ets/yuyu/YuyuWaitingText.ts';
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
const { LIGHT_PALETTE, resolveProtectedPalette } = load('theme/Palette.ets', scope);
Object.assign(scope, { resolveProtectedPalette }, load('components/ReviewItemTitle.ets', scope));
Object.assign(scope, load('components/TaskDock.ets', { ...scope, ANSWER_WAIT_OPACITY: 0.5, TurnDots: () => {} }));
Object.assign(scope, load('components/RequestSheet.ets', scope));
const { YuyuNeedPage } = load('yuyu/parity/YuyuNeedPage.ets', scope);
Object.assign(scope, load('yuyu/parity/YuyuNeedActions.ets', scope));

const { YuyuNeedRoute } = load('yuyu/parity/YuyuNeedRoute.ets', {
  ...scope, YuyuNeedPage, HostCallError,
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
    showToast() {},
    overviewResolutionScope: id => id,
    isCurrentOverviewResolution: item => store.overviewResolutionScope(item.hostId) === item.resolutionScope,
    readingPendingAsks: id => store.pendingAsksBySession[id]?.loading === true,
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
  const alerts = [];
  const page = open(YuyuNeedRoute, {
    store, palette: LIGHT_PALETTE, getUIContext: () => ({ showAlertDialog: alert => alerts.push(alert) }), ...props,
  });
  const child = mountedComponent(page, YuyuNeedPage);
  const close = () => { child.aboutToDisappear?.(); page.aboutToDisappear(); };
  t.after(close);
  return { page, store, child, calls, alerts, events, connections, close, reconnect(id) {
    generation[id]++;
    for (const fn of connections) fn(id);
  } };
}

test('wide requests answer on distinct cards, headers open sources and phones still use the pager', t => {
  const rows = [request('a'), request('b')];
  const opened = [];
  const { page } = mount(t, {
    globalNeedItems: () => rows, openRequestSheet: (...args) => opened.push(args),
  }, { isWide: true, onOpenSession: id => opened.push(id) });
  docks.length = 0;
  textOn(page);
  const cards = docks.slice();
  assert.deepEqual(cards.map(c => c.sessionId).sort(), ['a/s', 'b/s']);
  assert.equal(all(page, 'Scrim').length, 0);
  const sheet = mountedComponent(page, scope.RequestSheet);
  sheet.answersWait = false;
  const card = cards.find(c => c.hostId === sheet.scopeHostId);
  card.check('token');
  assert.throws(() => card.check('not-this-request'), kit.AnswerNotShown);
  sheet.onOpenItem(rows.find(r => r.hostId === card.hostId));
  assert.deepEqual(opened, [card.sessionId]);
  page.isWide = false;
  docks.length = 0;
  textOn(page);
  assert.equal(docks.length, 0);
  controls(page).find(button => button.label.includes('git status')).press();
  assert.equal(opened[1][0], 'identical');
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
    const sheet = mountedComponent(page, scope.RequestSheet);
    assert.ok(sheet);
    sheet.answersWait = false;
    const check = docks.at(-1).check;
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
  const initial = mountedComponent(page, scope.RequestSheet);
  initial.answersWait = false;
  const original = docks.at(-1).check;
  original('token');
  row = next;
  child.update();
  const replacement = mountedComponent(page, scope.RequestSheet);
  replacement.answersWait = false;
  assert.throws(() => original('token'), kit.AnswerNotShown);
  docks.at(-1).check('token');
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
  const sheet = mountedComponent(page, scope.RequestSheet);
  sheet.answersWait = false;
  const inline = real.resolvePermission('a/s', 'token', 'no', undefined, docks.at(-1).check);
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

function needPager(t, rows, { verify, send, wide = false, enabled = true } = {}) {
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
  const view = mount(t, {
    hosts: [host('h1')], agentInboxState: { byKey: {}, loadedHosts: { h1: true } },
    pendingAsksBySession: store.pendingAsksBySession, globalNeedItems: store.globalNeedItems,
    openRequestSheet: (...args) => store.openRequestSheet(...args),
    resolveBatchPermission: (...args) => store.resolveBatchPermission(...args),
    recordOverviewResolved() {}, markRequestAnsweredOptimistically() {},
  }, { isWide: wide });
  function show() {
    view.page.isWide = false;
    view.child.cardsWait = false;
    textOn(view.page);
    const title = view.child.reviewRows(false).find(row => row.need).title;
    controls(view.page).find(button => button.label.includes(title)).press();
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
  const batch = () => {
    view.child.menu()[1].action();
    assert.equal(view.alerts.length, 1);
    view.alerts[0].secondaryButton.action();
    return view.alerts[0].message;
  };
  return { ...f, show, batch };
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
  }, { isWide: true });
  const dock = () => mountedComponent(f.page, scope.TaskDock);
  const type = note => all(f.page, 'TextInput').find(field => field.onChange).onChange[0](note);
  return { ...f, dock, type, row, view };
}

test('reconnecting another computer preserves inline draft and buttons, changing the source discards them', t => {
  const f = taskCard(t);
  const original = f.dock();
  f.type('please explain');
  assert.equal(original.noteText, 'please explain');
  f.reconnect('b');
  assert.ok(f.dock() === original);
  assert.equal(f.dock().noteText, 'please explain');
  f.reconnect('a');
  assert.notEqual(f.dock(), original);
  assert.equal(f.dock().noteText, '');
});

test('a card follows its own pairing, Bot home and lock, independent of other computers', t => {
  const row = { ...request('a'), botHomeHostId: 'b' };
  const { page, store, reconnect } = mount(t, {
    hosts: [host('a'), host('b'), { ...host('c'), online: true }], globalNeedItems: () => [row],
    agentInboxState: { byKey: {}, loadedHosts: { a: true, b: true, c: true } },
  }, { isWide: true });
  const card = () => mountedComponent(page, scope.RequestSheet);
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
  const sheet = mountedComponent(f.page, scope.RequestSheet);
  sheet.answersWait = false;
  f.child.cardsWait = false;
  f.dock().answersWait = false;
  const button = controls(f.page).find(c => c.label === action);
  assert.ok(button, action);
  return button;
}

for (const [kind, label, choice] of [['review', 'reply Send back', false], ['review', 'check Approve', true],
  ['person', 'go', 'go']]) {
  test('inline ' + label + ' keeps the note through failure and clears it only on success', async t => {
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
    await tick();
    assert.deepEqual(sent, [['round', choice, 'check the result']]);
    assert.equal(f.dock().noteText, '  check the result  ');
    taskButton(f, label).press();
    await tick();
    assert.deepEqual(sent[1], sent[0]);
    assert.equal(f.dock().noteText, '  check the result  ');
    gate.resolve(f.view);
    await tick();
    assert.equal(f.dock().noteText, '');
  });
}

test('a task note survives an unsent answer and a late success leaves newer typing alone', async t => {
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
  assert.deepEqual(notes, ['review comment']);
  f.type('a newer draft');
  gate.resolve(f.view);
  await tick();
  assert.equal(f.dock().noteText, 'a newer draft');
});

test('answering a wide card keeps its scroll offset even when the list would get shorter than the viewport', t => {
  const rows = [request('a', 'safe', 'one'), request('b', 'safe', 'two')];
  const { page, child } = mount(t, { globalNeedItems: () => rows }, { isWide: true });
  textOn(page);
  child.viewport = 540;
  child.scroll = { currentOffset: () => ({ yOffset: 180 }) };
  ownAnswers.sending('one');
  try {
    rows.shift();
    child.update();
    assert.equal(child.heldHeight, 720);
    assert.equal(child.view.waiting.length, 1);
    page.isWide = false;
    textOn(page);
    assert.equal(child.heldHeight, 0);
  } finally {
    ownAnswers.failed('one');
  }
});

test('a wide task shows the first review or person step and rechecks that round before writing', async t => {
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
    }, { isWide: true });
    const dock = mountedComponent(page, scope.TaskDock);
    assert.ok(dock);
    assert.deepEqual(dock.taskView.needs, [first]);
    assert.deepEqual(reads, [['a', 'task', 123]]);
    dock.noteText = 'fix';
    const button = taskButton({ page, child, dock: () => dock }, kind === 'review' ? 'reply Send back' : 'go');
    button.press();
    await tick();
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].slice(0, -1), ['a', 'task', 'first', kind === 'review' ? false : 'go', 'fix']);
    const current = writes[0].at(-1);
    assert.equal(current(), true);
    view = { ...view, needs: view.needs.slice(1) };
    assert.equal(current(), false);
    button.press();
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
  return { ...data, rows, sent, marked, records, notices };
}

for (const allow of [true, false]) {
  test((allow ? 'allow once' : 'deny') + ' confirms only the supplied rows and checks each one again', async t => {
    const gate = Promise.withResolvers();
    const { rows, child, alerts, sent, marked, records, notices } = approvals(t, () => gate.promise);
    const late = { ...request('a', 'safe', 'late'), id: 'another', sessionId: 'a/another' };
    late.request.entry.permission.sessionId = 'another';
    rows.push(late);
    child.onBatch(rows.slice(0, 2), allow);
    child.onBatch(rows, !allow);
    assert.equal(alerts.length, 1);
    assert.match(alerts[0].title, /2/);
    assert.match(alerts[0].message, /git status/);
    assert.deepEqual(sent, []);
    const newer = { ...request('b', 'safe', 'newer'), id: 'after', sessionId: 'b/after' };
    newer.request.entry.permission.sessionId = 'after';
    rows.push(newer);
    alerts[0].secondaryButton.action();
    alerts[0].secondaryButton.action();
    child.onBatch(rows, allow);
    assert.equal(alerts.length, 1);
    rows[1].request.entry.permission.command = 'git diff';
    gate.resolve({ status: 'answered' });
    await tick();
    assert.deepEqual(sent, [['a/s', 'token', allow ? 'yes' : 'no']]);
    assert.deepEqual(marked, [['a/s', rows[0].request.id, 'token']]);
    assert.deepEqual(records.map(r => [r.hostId, r.declined]), [['a', !allow]]);
    assert.match(notices.at(-1), /changed|skipped|no longer/i);
  });

  test((allow ? 'allow' : 'deny') + ' reports failures without clearing unrelated requests', async t => {
    const { child, alerts, sent, marked, records, notices } = approvals(t, async id => {
      if (id === 'a/s') throw new Error('timeout');
      return { status: 'failed', error: 'no reply' };
    });
    child.menu()[allow ? 0 : 1].action();
    alerts[0].secondaryButton.action();
    await tick();
    assert.deepEqual(sent.map(args => args[0]), ['a/s', 'b/s']);
    assert.deepEqual([marked, records], [[], []]);
    assert.match(notices.at(-1), /timeout|no reply/);
  });
}

test('a stale confirmation never transfers to a new owner, connection or reused request', async t => {
  for (const change of ['owner', 'connection', 'gone', 'unsafe', 'option', 'answered', 'refresh', 'replaced', 'resolved', 'cancel', 'exit']) {
    const { child, alerts, rows, sent, store, reconnect, close } = approvals(t);
    child.onBatch(rows.slice(), true);
    if (change === 'owner') store.workflowOwner = () => 'new';
    if (change === 'connection') reconnect('a');
    if (change === 'gone') rows.shift();
    if (change === 'unsafe') rows[0] = request('a', 'risky');
    if (change === 'option') rows[0].request.entry.permission.options[0].optionId = 'different';
    if (change === 'answered') store.pendingAsksBySession['a/s'] = { answeredHere: true };
    if (change === 'refresh') store.readingPendingAsks = id => id === 'a/s';
    if (change === 'replaced') rows[0] = request('a', 'safe', 'other');
    if (change === 'resolved') rows[0].request.entry.permission.resolvedOptionId = 'no';
    if (change === 'cancel') alerts[0].primaryButton.action();
    if (change === 'exit') close();
    alerts[0].secondaryButton.action();
    await tick();
    assert.deepEqual(sent.map(call => call[0]), ['owner', 'cancel', 'exit'].includes(change) ? [] : ['b/s'], change);
    if (change === 'refresh') assert.deepEqual(sent, [['b/s', 'token', 'yes']]);
  }
});

test('batch confirmation shows both wrapping commands in full and rechecks their last character', async t => {
  const { rows, child, alerts, sent } = approvals(t);
  const commands = ['echo ' + 'a'.repeat(56), 'echo ' + 'b'.repeat(115)];
  rows.forEach((row, i) => { row.request.entry.permission.command = commands[i]; });
  child.textSizeIndex = 4;
  child.update();
  assert.equal(child.view.batch.length, 2);
  child.menu()[0].action();
  assert.equal(alerts.length, 1);
  for (const command of commands) assert.ok(alerts[0].message.split('\n').some(line => line.endsWith(command)));
  rows[1].request.entry.permission.command = commands[1].slice(0, -1) + 'c';
  alerts[0].secondaryButton.action();
  await tick();
  assert.deepEqual(sent, [['a/s', 'token', 'yes']]);
});

test('unsafe, ambiguous, persistent and cross-computer choices cannot become a batch', t => {
  const { child, alerts, rows } = approvals(t);
  rows[0].request.entry.permission.options[0].optionId = kit.KETTU_ALLOW_SESSION_OPTION_ID;
  rows[1].sessionId = 'a/s';
  child.onBatch(rows, true);
  assert.equal(alerts.length, 0);
  rows.splice(0, rows.length, request('a'), request('a'), request('b', 'risky'));
  child.onBatch(rows, false);
  assert.equal(alerts.length, 0);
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
    child.menu()[0].action();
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

test('the overview pager visits all 15 visible requests across both computers and only those requests', t => {
  const rows = Array.from({ length: 15 }, (_, i) => {
    const hostId = i < 10 ? 'a' : 'b';
    const id = 'req-' + (i % 10);
    return { ...request(hostId), id, sessionId: hostId + '/' + id };
  });
  const answered = { ...request('b'), id: 'done', sessionId: 'b/done' };
  const { store: app } = openApp(new Map());
  app.requestsCameUp = () => {};
  const { page, store } = mount(t, {
    globalNeedItems: ids => [...rows, answered].filter(item => !ids || ids.includes(item.hostId)),
    pendingAsksBySession: { 'b/done': { answeredHere: true } },
    openRequestSheet: (...args) => app.openRequestSheet(...args),
  });
  controls(page).find(button => button.label.includes('15 need you')).press();
  assert.ok(app.requestSheetOpen);
  app.globalNeedItems = store.globalNeedItems;
  const sheet = Object.assign(new scope.RequestSheet.struct(), {
    store: app, initialItemId: app.requestSheetStartId, scopeHostId: app.requestSheetScopeHostId,
    ensureJustSaidLoaded() {},
  });
  assert.equal(sheet.items().length, 15);
  const visited = new Set();
  for (let i = 0; i < 15; i++) {
    visited.add(sheet.current().sessionId);
    sheet.step(1);
  }
  assert.deepEqual(visited, new Set(rows.map(row => row.sessionId)));
  rows.pop();
  assert.equal(sheet.items().length, 14);
  app.closeRequestSheet();
  app.openRequestSheet();
  assert.equal(sheet.items().length, 15, 'a normal opening is not filtered by the previous overview');
});

test('a grouped overview on one computer keeps its count when another request arrives', t => {
  const rows = ['one', 'two'].map(id => ({ ...request('a'), id: 'a/' + id, sessionId: 'a/' + id }));
  const { store: app } = openApp();
  app.requestsCameUp = () => {};
  const { page, store } = mount(t, {
    globalNeedItems: () => rows,
    openRequestSheet: (...args) => app.openRequestSheet(...args),
  });
  controls(page).find(button => button.label.includes('2 need you')).press();
  app.globalNeedItems = store.globalNeedItems;
  rows.push({ ...request('a'), id: 'a/three', sessionId: 'a/three' });
  const sheet = Object.assign(new scope.RequestSheet.struct(), {
    store: app, initialItemId: app.requestSheetStartId, scopeHostId: app.requestSheetScopeHostId,
  });
  assert.deepEqual(sheet.items().map(item => item.id), ['a/one', 'a/two']);
});

test('requests open on the exact computer once and stale rows do not open', t => {
  const opened = [];
  const notices = [];
  const rows = [request('a'), request('b')];
  const { child, store } = mount(t, {
    globalNeedItems: () => rows, openRequestSheet: (...args) => opened.push(args),
    showToast: text => notices.push(text),
  });
  child.onOpenRequest('a', 'identical');
  child.onOpenRequest('a', 'identical');
  rows.pop();
  child.onOpenRequest('b', 'identical');
  store.hosts[0].online = false;
  child.onOpenRequest('a', 'other');
  assert.deepEqual(opened, [['identical', 'a']]);
  assert.equal(notices.length, 2);
});

test('live and completed rows resolve to their exact destinations or explain why they cannot open', t => {
  const opened = [];
  const notices = [];
  const session = { hostId: 'b', id: 'b/s', title: 'Build', phase: 'running', status: 'running', agentName: 'Agent' };
  const done = { hostId: 'a', key: 'finished', sessionId: 'a/s', title: 'Result', at: 100, projectName: '' };
  const { store, child } = mount(t, {
    sessions: [session], overviewResolvedRecords: [done], showToast: text => notices.push(text),
    tasks: [{ hostId: 'a', id: 'task', title: 'Work', steps: [], status: 'running' }],
    taskViewFor: () => undefined, agentDisplayName: () => 'Agent', hasPairedHost: () => true,
    bots: [{ hostId: 'b', id: 'bot', name: 'Helper' }],
    botRequests: [{ hostId: 'b', id: 'j', botId: 'bot', title: 'Working', status: 'running' }],
    doneAgentInboxItems: () => [{ hostId: 'a', key: 'a/m', item: report('Read') }],
  }, {
    onOpenSession: id => opened.push(['session', id]), onOpenTask: (host, id) => opened.push(['task', host, id]),
    onOpenBot: (host, id) => opened.push(['bot', host, id]),
    onOpenDetail: (key, host) => opened.push(['detail', key, host]),
  });
  for (let i = 0; i < 2; i++) child.onOpenJob('b', 'session:b/s');
  child.onOpenJob('a', 'task:a/task');
  child.onOpenJob('b', 'botreq:b/j');
  child.onOpenDone('a', 'msg:a/m');
  child.onOpenDone('a', 'blk:finished');
  child.onOpenDone('a', 'blk:finished');
  child.onOpenJob('a', 'session:b/s');
  child.onOpenDone('b', 'blk:finished');
  store.hosts[0].online = false;
  child.onOpenJob('a', 'task:a/missing');
  child.onOpenDone('a', 'msg:a/missing');
  assert.deepEqual(opened, [['session', 'b/s'], ['task', 'a', 'task'], ['bot', 'b', 'bot'],
    ['detail', 'msg:a/m', 'a'], ['session', 'a/s']]);
  assert.equal(notices.length, 4);
});

test('two safe requests on one session can be answered independently without touching a third', async t => {
  const { rows, child, alerts, marked, sent, records } = approvals(t);
  const second = request('a', 'safe', 'second');
  second.id = 'second-entry';
  second.request.id = 'second-request';
  rows.push(second);
  child.onBatch([second, second, rows[0]], true);
  assert.match(alerts[0].message, /Computer a/);
  alerts[0].secondaryButton.action();
  await tick();
  assert.deepEqual(sent, [['a/s', 'second', 'yes'], ['a/s', 'token', 'yes']]);
  assert.deepEqual(marked, [['a/s', 'second-request', 'second'], ['a/s', rows[0].request.id, 'token']]);
  assert.deepEqual(records.map(record => JSON.parse(record.key)), [['a/s', 'second'], ['a/s', 'token']]);
});

test('a grant cannot transfer between sessions or survive a changed menu connection', t => {
  const { rows, child, page, reconnect, alerts } = approvals(t);
  const [allow] = child.menu();
  reconnect('a');
  textOn(page);
  allow.action();
  assert.equal(alerts.length, 0);
  rows[0].request.entry.permission.sessionId = 'elsewhere';
  rows[1].request.entry.permission.options.push({ optionId: 'yes', kind: 'allow_always' });
  child.onBatch(rows, true);
  assert.equal(alerts.length, 0);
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
  const mark = view.child.menu()[0];
  await tick();
  textOn(view.page);
  mark.action();
  await tick();
  assert.deepEqual(sent, ['a']);
});

test('current messages, deliveries and handled team requests keep their own detail routes', t => {
  const opened = [];
  const notices = [];
  const device = { requestId: 'd', name: 'Phone', kind: 'phone', accountId: 'you', isApproved: true, by: 'me', at: 12 };
  const teamState = { servers: [{ isInUse: true, accountId: 'me', teams: [{
    teamId: 'team', name: 'Navigation', approval: 'approved', farewell: null, pauses: new Set(),
    content: { handled: [device], waiting: [] },
  }] }] };
  const { child, store } = mount(t, {
    showToast: text => notices.push(text),
    pendingBotDeliveries: () => [{ hostId: 'a', id: 'r', botId: 'b', title: 'Result', projectName: '',
      delivery: { reportedAt: 1, summary: 'Delivered', base: 'dev' } }],
  }, { teamState, onOpenDetail: (...args) => opened.push(args), onOpenTeamMembers: id => opened.push([id]) });
  child.onOpenMessage('a', 'm');
  child.onOpenDelivery('a', 'bot-delivery:a/r');
  const key = 'team:' + JSON.stringify(team.teamHandledRows(teamState, 'en')[0]);
  child.onOpenDone('', key);
  child.onOpenDone('', key);
  store.pendingBotDeliveries = () => [];
  child.onOpenDelivery('a', 'bot-delivery:a/r');
  child.onOpenMessage('b', 'm');
  assert.deepEqual(opened, [['msg:a/m', 'a'], ['bot-delivery:a/r', 'a'], ['team']]);
  assert.equal(notices.length, 2);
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
    key: row.key, hostId: row.hostId, kind: row.kind, at: row.askedAt, need: row.needItem, batchEligible: row.batchEligible,
  }));
  return model.needView({
    hosts: [{ id: 'h1', online: true, loaded: true }], hostsUnread: false, readings: [], jobs: [], teams: [],
    reviews, pending: store.pendingAsksBySession, done: scope.buildOverviewResolvedEntries(store, null, 'en'),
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
      const choices = scope.choosePermissions(store, view.batch, allow, 'en', () => () => true);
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
  const { child, alerts, rows, records, sent, marked, notices } = approvals(t, () => gate.promise);
  child.onBatch(rows, true);
  alerts[0].secondaryButton.action();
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
  const { child, alerts, rows, reconnect, marked, records, notices } = approvals(t, () => gate.promise);
  child.onBatch([rows[0]], true);
  alerts[0].secondaryButton.action();
  reconnect('a');
  gate.resolve({ status: 'answered' });
  await tick();
  assert.equal(records.length, 1);
  assert.deepEqual(marked, []);
  assert.deepEqual(notices, [scope.overviewStrings('en').detailAnsweredAllowed]);
});

test('a missing batch receipt stays visible when a later host refuses its answer', async t => {
  const { child, alerts, rows, marked, records, notices } = approvals(t, async id =>
    id === 'a/s' ? { status: 'failed' } : { status: 'failed', error: 'refused' });
  child.onBatch(rows, true);
  alerts[0].secondaryButton.action();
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

test('long batch confirmations number only eligible requests and announce how many to review', t => {
  const { rows, child, alerts, store, sent } = approvals(t, () => assert.fail('not confirmed'));
  for (let i = 2; i < 6; i++) {
    const key = 'session-' + i;
    const item = { ...request('a', 'safe', key), id: key, sessionId: 'a/' + key };
    item.request.entry.permission.sessionId = key;
    store.pendingAsksBySession[item.sessionId] = { readKey: key, requests: [item.request] };
    rows.push(item);
  }
  child.onBatch(rows, false);
  assert.equal(alerts.length, 1);
  const [notice, ...lines] = alerts[0].message.split('\n');
  assert.equal(notice, 'Scroll to see all 6.');
  assert.equal(lines.length, 6);
  lines.forEach((line, i) => assert.ok(line.startsWith((i + 1) + '. ') && line.includes('git status')));
  assert.deepEqual(sent, []);
  alerts[0].primaryButton.action();
});

const { OverviewPage } = load('pages/OverviewPage.ets', scope);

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
  const page = Object.assign(new OverviewPage.struct(), { store, strings: { language: 'en' }, selecting: true,
    refreshReview() { this.review = scope.buildUnifiedReviewItems(store, null); },
    visibleReview() { return this.review; } });
  page.refreshReview();
  page.selectedBatchKeys = page.safeBatchKeys(page.review);
  assert.equal(page.selectedBatchKeys.length, size);
  const finish = (index, error) => {
    const { call, client } = sent[index];
    client.receive({ type: error ? 'error' : 'response', id: call.id, ...(error ? { error } : { result: null }) });
  };
  return { store, sent, notices, lock, versions, page, finish };
}

test('overview stops a confirmed batch before a changed request and never replays it', async t => {
  for (const change of ['account', 'pairing', 'connection', 'lock', 'command', 'option', 'exit']) {
    const { store, page, sent, notices, versions, lock, finish } = overviewBatch(t);
    const next = page.review[1];
    const pending = page.runBatchAction('allow_once');
    assert.equal(sent.length, 1);
    const permission = next.needItem.request.entry.permission;
    if (change === 'account') store.workflowOwner = () => 'second';
    if (change === 'pairing') versions[next.hostId] = 2;
    if (change === 'connection') store.connections.set(next.hostId, { connectionGeneration: 2 });
    if (change === 'lock') lock.lockCount++;
    if (change === 'command') permission.command = 'git diff';
    if (change === 'option') permission.options[0].optionId = 'different';
    if (change === 'exit') page.aboutToDisappear();
    finish(0);
    await tick();
    assert.equal(sent.length, 1, change);
    await pending;
    if (change === 'command') assert.match(notices.at(-1), /1.*3/);
  }
});

test('overview rechecks a queued permission before the first frame', async t => {
  const { page, sent, versions, finish } = overviewBatch(t, 1);
  const pending = page.runBatchAction('deny');
  assert.equal(sent[0].canSend(), true);
  versions.h1 = 2;
  assert.equal(sent[0].canSend(), false);
  finish(0);
  await pending;
});

const { OverviewDetailPage } = load('pages/OverviewDetailPage.ets', {
  ...scope, ...decisionNote, ownAnswers, pendingErrorMessage, permissionOptionLabel: option => option.label,
});

function submitOverviewDeny(t, store, id) {
  const item = scope.buildUnifiedReviewItems(store, null).find(row =>
    row.needItem.request.entry.permission.requestId === id);
  const page = open(OverviewDetailPage, { store, rowId: item.key, lang: 'en' });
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

test('both overviews keep the next permission on an earlier reused entry after a single answer', async t => {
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
  assert.deepEqual(scope.choosePermissions(store, view.batch, true, 'en', () => () => true)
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
    reviews: [row], done: [{ hostId: 'h1', key: 'blk:' + row.key, kind: 'blocking', at }] }, 200);
  assert.equal(view(101).waiting.length, 0);
  assert.equal(view(99).waiting.length, 1);
});

test('a stale list arriving between batch receipts cannot put either permission back in Overview', async t => {
  const { store, page, sent, finish } = overviewBatch(t, 1);
  const first = store.pendingAsksBySession['h1/s'];
  const second = nextPermission('other', 'entry2');
  first.requests.push(second);
  page.refreshReview();
  const selected = page.safeBatchKeys(page.review);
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
  page.refreshReview();
  assert.equal(page.review.length, 0);
  page.selectedBatchKeys = selected;
  await page.runBatchAction('deny');
  assert.deepEqual(sent.map(x => x.call.params.optionId), ['yes', 'yes']);
  assert.deepEqual(store.filterPendingRequests('h1/s', replacement.requests, [], []), []);
  replacement.requests = [nextPermission('token1', 'moved'), nextPermission('fresh', 'entry2')];
  page.refreshReview();
  assert.deepEqual(page.review.map(row => row.needItem.request.entry.permission.requestId), ['fresh']);
});

test('overview distinguishes a local answer, an answer elsewhere and an unconfirmed answer', async t => {
  for (const result of ['not_found', 'internal', 'answered']) {
    const { store, page, sent, notices, finish } = overviewBatch(t, 1);
    delete store.refreshPendingAsks;
    const pending = page.runBatchAction('allow_once');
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

for (const change of ['account', 'server', 'pairing', 'pairing before the host list']) {
  test('pending approvals reload the same summary on a new ' + change, async t => {
    const { store, page, sent, versions, finish } = overviewBatch(t, 1);
    const id = 'h1/s';
    const pending = page.runBatchAction('allow_once');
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
    page.refreshReview();
    assert.deepEqual(page.review.map(row => row.needItem.request.entry.permission.requestId), ['next']);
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

test('a queued routine job without a session opens the routine detail instead of dropping the tap', t => {
  const opened = [];
  const routine = {
    id: 'daily', hostId: 'a', name: 'Daily', agentId: 'codex', state: 'on', enabled: true, updatedAt: 100,
    trigger: { schedule: kit.standardRoutineSchedule() }, unseen: { ended: 0, failed: 0 },
    activeRun: { id: 'run-1', routineId: 'daily', status: 'queued', startedAt: 100, workingMs: 0 },
  };
  const { page } = mount(t, {
    hosts: [host('a')], routines: [routine], agentDisplayName: () => 'Codex',
  }, {
    onOpenRoutine: (...args) => opened.push(args),
  });
  page.open('job', 'a', 'routine:a/daily:run-1');
  assert.deepEqual(opened, [['a', 'daily']]);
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
  const initialSheet = mountedComponent(page, scope.RequestSheet);
  assert.ok(initialSheet);
  const initialGuard = initialSheet.inlineCurrent;
  assert.equal(initialGuard(), true);

  // Draft save updates only genUi.stateJson: identity, cardGuard, and RequestSheet instance stay unchanged.
  row = makeNeed({ stateJson: JSON.stringify({ first: 'hello' }) });
  assert.equal(model.needCardIdentity(row), initialIdentity);
  assert.equal(row.request.entry.genUi.stateJson, JSON.stringify({ first: 'hello' }), 'needCardIdentity must not mutate original stateJson');
  child.update();
  assert.equal(mountedComponent(page, scope.RequestSheet), initialSheet);
  assert.equal(initialGuard(), true);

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

  // Status change on live wide page must rebuild the inline RequestSheet and invalidate the old guard.
  row = makeNeed({ stateJson: JSON.stringify({ first: 'hello' }), status: 'expired' });
  child.update();
  assert.notEqual(mountedComponent(page, scope.RequestSheet), initialSheet);
  assert.equal(initialGuard(), false);
});
