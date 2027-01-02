import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { HostCallError, ownAnswers } from '../main/ets/state/HostSessions.ts';
import { deliverOverviewDecisionNote } from '../main/ets/state/OverviewDecisionNote.ts';
import * as need from '../main/ets/yuyu/parity/YuyuNeedModel.ts';
import { needWords } from '../main/ets/yuyu/parity/YuyuNeedText.ts';
import { openApp } from './app-store.mjs';

const item = (id, extra = {}) => ({
  id, sessionId: 's', title: id, kind: 'report', renderKind: 'report', taskTitle: 'Task',
  status: 'open', createdAt: 1, updatedAt: 1, unread: true, ...extra,
});

function inbox(legacy = false, system = {}) {
  const app = openApp(new Map(), system);
  const { store } = app;
  store.hostOnline = () => true;
  store.workflowOwner = () => 'one';
  store.agentInboxState = kit.applyAgentInboxList(store.agentInboxState, 'h1',
    [item('a'), item('b', { createdAt: 2 })], legacy ? undefined : []);
  return app;
}

test('Later refreshes the inbox at each deadline without a new event and catches up on return', async t => {
  const now = Date.UTC(2027, 0, 1);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const { store, answers } = inbox();
  const a = item('a', { kind: 'hand_off' });
  const b = item('b', { kind: 'hand_off', sessionId: 's2' });
  answers['agentInbox.list'] = { agentInboxItems: [a, kit.cloneAgentInboxItemLater(b, now + 60000, now)] };
  await store.refreshAgentInbox('h1');
  answers['agentInbox.later'] = { agentInboxItem: kit.cloneAgentInboxItemLater(a, now + 30000, now) };
  await store.laterAgentInbox('h1', 'a', now + 30000);
  assert.equal(kit.inboxTabDot(store.inboxThreads()), 'none');
  const deferred = store.agentInboxState;
  t.mock.timers.tick(29999);
  assert.equal(store.agentInboxState, deferred);
  t.mock.timers.tick(1);
  assert.notEqual(store.agentInboxState, deferred);
  assert.equal(kit.inboxTabDot(store.inboxThreads()), 'waiting');
  assert.deepEqual(store.inboxThreads().filter(row => row.hasWaitingHandOff).map(row => row.latest.id), ['a']);
  store.connections.get('h1').setForeground = () => {};
  Object.assign(store, { refreshDevices() {}, readChangingLists() {}, connectDeferredPairs() {} });
  store.setForeground(false);
  const sleeping = store.agentInboxState;
  t.mock.timers.setTime(now + 60001);
  store.setForeground(true);
  assert.notEqual(store.agentInboxState, sleeping);
  assert.equal(store.inboxThreads().filter(row => row.hasWaitingHandOff).length, 2);
});

test('a direct computer still signals a waiting hand-off at its deadline after an account switch', async t => {
  const now = Date.UTC(2027, 0, 1);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const accountSession = { state: { status: 'signedIn', reading: { account: { id: 'next' } } } };
  const { store, answers } = openApp(new Map(), { accountSession, relayRegions: { accountChanged() {} } });
  store.signedInAccount = 'first';
  store.botShareQueue = () => ({ accountChanged() {} });
  store.closePairingSheet = store.refreshDevices = () => {};
  store.connections.get('h1').accountChanged = () => {};
  answers['agentInbox.list'] = { agentInboxItems: [item('a', { kind: 'hand_off', unread: false, laterAt: now + 1000 })] };
  await store.refreshAgentInbox('h1');
  assert.equal(store.inboxThreads().length, 1);
  store.accountChanged();
  const afterSwitch = store.agentInboxState;
  t.mock.timers.tick(999);
  assert.equal(store.agentInboxState, afterSwitch);
  assert.equal(kit.inboxTabDot(store.inboxThreads()), 'none');
  t.mock.timers.tick(1);
  assert.notEqual(store.agentInboxState, afterSwitch);
  assert.equal(kit.inboxTabDot(store.inboxThreads()), 'waiting');
  assert.equal(store.inboxThreads()[0].waitingHandOff.id, 'a');
});

const { YuyuNeedPage } = load('yuyu/parity/YuyuNeedPage.ets', {
  ...kit, ...need, needWords, ...load('components/OverviewReviewTypes.ets', kit),
  ...load('theme/WorkflowStrings.ets', { ...kit, ...load('theme/RoutineStrings.ets', kit) }),
  buildUnifiedReviewItems: () => [], TEAM_INSTANCES: false,
});

function switchingInbox(t) {
  const now = Date.UTC(2027, 0, 1);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const signedIn = id => ({ status: 'signedIn', reading: { account: { id } } });
  const accountSession = { state: signedIn('A') };
  const deadlines = new Map();
  const { store } = openApp(new Map(), {
    accountSession, relayRegions: { accountChanged() {} }, shownHostName: h => h.name,
    setTimeout(run, ms) {
      const timer = setTimeout(run, ms);
      deadlines.set(timer, { run, at: Date.now() + ms });
      return timer;
    },
  });
  store.signedInAccount = 'A';
  store.hosts = [];
  store.connections.clear();
  store.clients.clear();
  store.botShareQueue = () => ({ accountChanged() {} });
  store.closePairingSheet = store.refreshDevices = store.connectDeferredPairs = () => {};
  store.syncSelection = store.updateUsageHosts = () => {};
  const page = Object.assign(new YuyuNeedPage.struct(), { store });
  function add(id, account, delay, offline = false) {
    const host = { id, name: id, account, addresses: [], route: 'direct' };
    store.savedHosts.set(id, host);
    store.hosts.push({ id, name: id, signal: offline ? 'offline' : 'connected', connection: offline ? 'offline' : 'direct' });
    const link = new kit.HostLink({}, { getAccount: () => accountSession.state.reading?.account.id }, {
      onState: (signal, reason) => store.showHost(host, signal, reason),
    });
    Object.assign(link, { host, welcomed: true, signal: 'connected' });
    if (!offline) store.connections.set(id, { accountChanged: () => link.accountChanged(), setForeground() {} });
    const handoff = item('same', { title: id, kind: 'hand_off', unread: false, laterAt: now + delay });
    store.agentInboxState = kit.applyAgentInboxList(store.agentInboxState, id, [handoff], [{ kind: 'bot', id: 'muted' }]);
    store.agentInboxChanged();
    return link;
  }
  function change(id) {
    accountSession.state = id ? signedIn(id) : { status: 'signedOut' };
    store.accountChanged();
  }
  return { store, now, add, change, messages: () => page.read().messages, timer: () => deadlines.get(store.inboxTimer) };
}

test('an account change keeps only the direct computer’s messages, read markers and mutes', t => {
  const { store, add, change, messages, timer, now } = switchingInbox(t);
  add('H', 'A', 1000);
  add('D', undefined, 2000);
  const before = store.agentInboxState;
  const revision = store.agentInboxRevision;
  change('B');
  assert.equal(store.hostById('H').connectionReason, 'other_account');
  assert.equal(store.hostById('D').signal, 'connected');
  const after = store.agentInboxState;
  assert.deepEqual(Object.keys(after.byKey), ['D/same']);
  assert.deepEqual(after.loadedHosts, { D: true });
  assert.deepEqual([...after.mutedByHost.keys()], ['D']);
  assert.equal(after.byKey['D/same'], before.byKey['D/same']);
  assert.equal(after.mutedByHost.get('D'), before.mutedByHost.get('D'));
  assert.deepEqual(messages().map(row => row.hostId), ['D']);
  assert.equal(store.agentInboxRevision, revision + 1);
  assert.equal(timer().at, now + 2000);
});

test('only the retained hand-off refreshes the inbox and its badge at the second deadline', t => {
  const { store, add, change, messages } = switchingInbox(t);
  add('H', 'A', 1000);
  add('D', undefined, 2000);
  change('B');
  const revision = store.agentInboxRevision;
  for (const elapsed of [999, 1, 999]) {
    t.mock.timers.tick(elapsed);
    assert.equal(store.agentInboxRevision, revision);
    assert.equal(kit.inboxTabDot(store.inboxThreads()), 'none');
  }
  t.mock.timers.tick(1);
  assert.equal(store.agentInboxRevision, revision + 1);
  assert.equal(kit.inboxTabDot(store.inboxThreads()), 'waiting');
  assert.deepEqual(messages().map(row => [row.hostId, row.status]), [['D', needWords('en').waiting]]);
  assert.equal(store.inboxTimer, -1);
});

test('offline pairings follow their saved owner without a connection callback', t => {
  const { store, add, change, timer, now } = switchingInbox(t);
  add('H', 'A', 1000, true);
  add('other', 'A', 1500, true);
  add('mine', 'B', 2000, true);
  const revision = store.agentInboxRevision;
  change('B');
  assert.equal(store.agentInboxRevision, revision + 1);
  assert.deepEqual(store.agentInboxState.loadedHosts, { mine: true });
  assert.deepEqual([...store.agentInboxState.mutedByHost.keys()], ['mine']);
  assert.equal(timer().at, now + 2000);
  t.mock.timers.tick(2000);
  assert.deepEqual(store.inboxThreads().map(row => row.hostId), ['mine']);
  assert.equal(kit.inboxTabDot(store.inboxThreads()), 'waiting');
});

test('successive account changes and a foreground return keep just the current deadline', t => {
  const { store, add, change, timer, now, messages } = switchingInbox(t);
  add('H', 'A', 1000);
  add('D', undefined, 3000);
  const first = timer();
  change('B');
  add('next', 'B', 2000);
  const second = timer();
  change('C');
  const revision = store.agentInboxRevision;
  first.run();
  second.run();
  assert.equal(store.agentInboxRevision, revision);
  assert.equal(timer().at, now + 3000);
  store.setForeground(false);
  t.mock.timers.setTime(now + 3001);
  store.setForeground(true);
  assert.equal(store.agentInboxRevision, revision + 1);
  assert.deepEqual(messages().map(row => row.hostId), ['D']);
  assert.equal(kit.inboxTabDot(store.inboxThreads()), 'waiting');
  assert.equal(store.inboxTimer, -1);
});

test('an explicit account refusal clears an unbound inbox even without a saved owner', t => {
  const { store, add, change } = switchingInbox(t);
  add('H', undefined, 1000).refusedAccount = 'B';
  change('B');
  assert.equal(store.hostById('H').connectionReason, 'other_account');
  assert.equal(store.inboxTimer, -1);
  assert.deepEqual(store.inboxThreads(), []);
});

test('a refusal arriving after the account change moves the timer to the next computer', t => {
  const { store, add, change, now, timer } = switchingInbox(t);
  add('H', undefined, 1000);
  add('D', undefined, 2000);
  change('B');
  assert.equal(timer().at, now + 1000);
  store.showHost(store.savedHosts.get('H'), 'unreachable', 'other_account');
  assert.deepEqual(store.inboxThreads().map(row => row.hostId), ['D']);
  assert.equal(timer().at, now + 2000);
});

test('a signed-out direct connection retains its paired hand-off', t => {
  const { store, add, change } = switchingInbox(t);
  add('H', 'A', 1000);
  change();
  t.mock.timers.tick(1000);
  assert.equal(kit.inboxTabDot(store.inboxThreads()), 'waiting');
});

test('Later reports a move only when the sender actually moves back', async t => {
  const now = Date.UTC(2027, 0, 1);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const { overviewStrings } = load('theme/OverviewStrings.ets');
  const { YuyuInboxDetailPage } = load('yuyu/parity/YuyuInboxDetailPage.ets', {
    ...kit, ...load('components/OverviewReviewTypes.ets', kit), overviewStrings, ownAnswers,
  });
  const s = overviewStrings('en');
  for (const scenario of ['newer report', 'already last', 'moves back']) {
    const { store, answers } = inbox();
    const ask = item('ask', { kind: 'hand_off', botId: 'bot', createdAt: 2 });
    const other = item('other', { botId: 'other', createdAt: scenario === 'already last' ? 4 : 1 });
    const messages = [ask, other];
    if (scenario === 'newer report') messages.push(item('report', { botId: 'bot', createdAt: 3 }));
    answers['agentInbox.list'] = { agentInboxItems: messages };
    answers['agentInbox.later'] = { agentInboxItem: kit.cloneAgentInboxItemLater(ask, now + 60000, now) };
    await store.refreshAgentInbox('h1');
    const toasts = [];
    store.showToast = text => toasts.push(text);
    const page = Object.assign(new YuyuInboxDetailPage.struct(), {
      store, hostId: 'h1', rowId: 'msg:h1/ask', advanceAfterResolve() {}, refreshQueue() {},
    });
    page.desk.open(page.rowId, page.queueItems());
    const selected = page.desk.view.item;
    page.drawn.enter(page.desk.idOf(selected));
    await page.deferActiveItem(selected);
    assert.equal(store.agentInboxState.byKey['h1/ask'].item.laterAt, now + 60000);
    assert.deepEqual(toasts, [scenario === 'moves back' ? s.toastMovedToEnd : s.tagDeferred], scenario);
  }
});

test('the current host event wins over an older startup list and a late mark-read rollback', async () => {
  for (const method of ['list', 'read']) {
    const { store } = inbox();
    const gate = Promise.withResolvers();
    store.clients.get('h1').call = () => gate.promise;
    const pending = method === 'list' ? store.refreshAgentInbox('h1') : store.markAgentInboxRead('h1', 'a');
    const changed = item('a', { title: 'Changed', unread: false, createdAt: 3 });
    store.agentInboxState = kit.applyAgentInboxEvent(store.agentInboxState, 'h1', { item: changed });
    if (method === 'read') gate.reject(new Error('offline'));
    else gate.resolve({ agentInboxItems: [item('a')] });
    await pending;
    assert.equal(store.inboxThreads()[0].latest, changed);
  }
});

test('reading a sender clears the visible thread, marking unread touches only its latest item', async () => {
  const { store, calls } = inbox();
  const client = store.clients.get('h1');
  client.call = async req => {
    calls.push(req.params.id);
    const message = store.agentInboxState.byKey['h1/' + req.params.id].item;
    return { agentInboxItem: { ...message, unread: req.params.unread === true } };
  };
  await store.markInboxThread(store.inboxThreads()[0], false);
  assert.deepEqual(calls.sort(), ['a', 'b']);
  await store.markInboxThread(store.inboxThreads()[0], true);
  assert.deepEqual(store.inboxThreads()[0].allItems.filter(m => m.unread).map(m => m.id), ['b']);
});

test('sender operations honor feature discovery, bound host and server undo deadline', async () => {
  const { store, calls } = inbox(true);
  const thread = store.inboxThreads()[0];
  assert.equal(thread.supportsSenderActions, false);
  assert.equal(await store.changeInboxSender(thread, 'mute'), false);
  assert.equal(calls.length, 0);
  const modern = inbox();
  const sender = modern.store.inboxThreads()[0].sender;
  modern.answers['agentInbox.mute'] = { result: { muted: [sender] } };
  assert.equal(await modern.store.changeInboxSender(modern.store.inboxThreads()[0], 'mute'), true);
  assert.equal(modern.store.inboxThreads()[0].isMuted, true);
  modern.answers['agentInbox.removeSender'] = { result: { removedIds: ['a', 'b'], undoUntil: Date.now() + 8000 } };
  modern.answers['agentInbox.restoreSender'] = { result: { items: [item('a'), item('b')] } };
  const undo = await modern.store.removeInboxSender(modern.store.inboxThreads()[0]);
  assert.equal(modern.store.inboxThreads().length, 0);
  assert.equal(await undo(), true);
  assert.equal(modern.store.inboxThreads()[0].allItems.length, 2);
  assert.equal(await undo(), false);
  const late = await modern.store.removeInboxSender(modern.store.inboxThreads()[0]);
  modern.store.connections.get('h1').connectionGeneration = 2;
  assert.equal(await late(), false);
  assert.deepEqual(modern.calls.map(c => c.method), ['agentInbox.mute', 'agentInbox.removeSender',
    'agentInbox.restoreSender', 'agentInbox.removeSender']);
});

test('an absent receipt does not confirm a reply or replace a new message on retry', async () => {
  const { store } = inbox();
  await assert.rejects(store.answerAgentInbox('h1', 'a', 'decline'));
  assert.equal(store.agentInboxState.byKey['h1/a'].item.status, 'open');
  store.clients.get('h1').call = async () => ({ agentInboxItem: item('elsewhere') });
  await assert.rejects(store.answerAgentInbox('h1', 'a', 'decline'));
  assert.equal(store.agentInboxState.byKey['h1/a'].item.status, 'open');
});

test('an archived step from an older computer is found by its current or earlier session', () => {
  for (const step of [{ sessionId: 's' }, { sessionId: 'later', roundSessions: ['s'] }]) {
    const { store } = inbox(true);
    store.tasks = [{ id: 'task', hostId: 'h2', archivedAt: 4, steps: [step] }];
    assert.equal(store.inboxThreads().length, 1);
    store.tasks[0].hostId = 'h1';
    assert.equal(store.inboxThreads().length, 0);
  }
});

test('a queued follow-up stays single-flight and keeps its request ID across an uncertain receipt', async () => {
  const { store } = inbox();
  const completed = item('a', { status: 'done', done: { answer: 'approve', at: 2 } });
  store.agentInboxState = kit.applyAgentInboxEvent(store.agentInboxState, 'h1', { item: completed });
  const gate = Promise.withResolvers();
  const sent = [];
  store.clients.get('h1').call = async (req, _upload, current, mode) => {
    assert.equal(current(), true);
    assert.equal(mode, 'noReplay');
    sent.push(req);
    return sent.length === 1 ? gate.promise : {};
  };
  const send = () => store.replyToCompletedInbox('h1', 'a', 'Follow up', id => assert.equal(id, 'a'));
  const pending = send();
  await assert.rejects(send(), kit.AnswerNotShown);
  assert.equal(sent.length, 1);
  gate.reject(new Error('timeout'));
  await assert.rejects(pending, /timeout/);
  assert.equal(store.inboxReplies.size, 0);
  await send();
  assert.equal(sent.length, 2);
  assert.ok(sent[0].params.requestId);
  assert.equal(sent[0].params.requestId, sent[1].params.requestId);
  assert.deepEqual(store.inboxReplies.get('h1/a/1'), ['Follow up']);
  store.forgetRequestScope('h1');
  assert.equal(store.inboxReplies.size, 0);
});

test('only an explicit archive incompatibility can restore and retry on an older computer', async () => {
  for (const result of ['archived', 'project archived', 'timeout', 'changed']) {
    const { store } = inbox(true);
    const previous = item('a', { status: 'done', sessionArchived: true, autoArchiveSummary: true });
    store.agentInboxState = kit.applyAgentInboxEvent(store.agentInboxState, 'h1', { item: previous });
    const sent = [];
    store.clients.get('h1').call = async (req, _upload, valid) => {
      assert.ok(valid());
      sent.push(req);
      if (sent.length === 1) {
        if (result === 'timeout') throw new Error('timeout');
        if (result === 'changed') {
          store.agentInboxState = kit.applyAgentInboxEvent(store.agentInboxState, 'h1', { item: item('a') });
        }
        throw new HostCallError('restricted', result === 'changed' ? 'archived' : result);
      }
      return {};
    };
    const pending = store.replyToCompletedInbox('h1', 'a', 'Go', () => {});
    if (result === 'archived') {
      await pending;
      assert.deepEqual(sent.map(r => r.method), ['sessions.queue', 'sessions.unarchive', 'sessions.queue']);
      assert.equal(sent[0].params.requestId, sent[2].params.requestId);
      assert.equal(sent[2].params.unarchive, undefined);
    } else {
      await assert.rejects(pending);
      assert.equal(sent.length, 1);
    }
    assert.equal(sent[0].params.unarchive, true);
  }
});

test('a queued note cannot steer, send now or retry on a different pairing', async () => {
  for (const allows of [true, false]) {
    const { store } = openApp(new Map(), { deliverOverviewDecisionNote });
    store.hostOnline = () => true;
    const queued = Promise.withResolvers();
    const sent = [];
    store.clients.get('h1').call = async (request, _upload, current, mode) => {
      assert.equal(mode, 'noReplay');
      assert.equal(current(), true);
      sent.push(request.method);
      return queued.promise;
    };
    const owner = store.overviewBatchGuard('h1');
    const sending = store.deliverOverviewDecisionNote('h1/s', 'Note', allows, null, null, owner);
    assert.deepEqual(sent, ['sessions.queue']);
    store.connections.get('h1').connectionGeneration = 2;
    queued.resolve({ ack: { itemId: 'queued' } });
    const pending = await sending;
    assert.equal(pending.delivered, false);
    assert.equal(pending.pendingItemId, 'queued');
    const retry = await store.deliverOverviewDecisionNote('h1/s', 'Note', allows,
      pending.pendingItemId, pending.pendingRequestId, owner);
    assert.equal(retry.delivered, false);
    assert.deepEqual(sent, ['sessions.queue']);
  }
});

test('Later uses each computer clock for the inbox target, open list and detail', t => {
  const now = 1_800_000_000_000;
  t.mock.timers.enable({ apis: ['Date'], now });
  const { inboxReviewItem } = load('components/OverviewReviewTypes.ets', kit);
  for (const skew of [-7200000, 7200000]) {
    const { store } = inbox();
    store.takeHostClock('h1', now + skew);
    const later = item('later', { kind: 'hand_off', laterAt: now + skew + 60000, createdAt: 4 });
    const ready = item('ready', { kind: 'hand_off', createdAt: 1 });
    store.agentInboxState = kit.applyAgentInboxList(store.agentInboxState, 'h1', [later, ready], []);
    const check = deferred => {
      assert.equal(store.inboxThreads()[0].waitingHandOff.id, deferred ? 'ready' : 'later');
      assert.equal(store.openAgentInboxItems()[0].item.id, deferred ? 'ready' : 'later');
      assert.equal(inboxReviewItem(store, 'h1', later).deferred, deferred);
    };
    check(true);
    t.mock.timers.tick(60000);
    check(false);
    t.mock.timers.setTime(now);
  }
});

test('Later orders two computers by the actual time remaining', t => {
  const now = 1_800_000_000_000;
  t.mock.timers.enable({ apis: ['Date'], now });
  const { store } = inbox();
  for (const [id, skew, wait] of [['h1', 7200000, 60000], ['h2', -7200000, 120000]]) {
    store.takeHostClock(id, now + skew);
    store.agentInboxState = kit.applyAgentInboxList(store.agentInboxState, id,
      [item(id, { kind: 'hand_off', laterAt: now + skew + wait })], []);
  }
  assert.deepEqual(store.inboxThreads().map(row => row.hostId), ['h1', 'h2']);
  assert.deepEqual(store.openAgentInboxItems().map(row => row.hostId), ['h1', 'h2']);
});

for (const skew of [-7200000, 7200000]) {
  test('a late clock sample reschedules the inbox timer for phone skew ' + skew, t => {
    const now = 1_800_000_000_000;
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: now + skew });
    const { store } = inbox();
    const later = item('later', { kind: 'hand_off', laterAt: now + 60000 });
    store.agentInboxState = kit.applyAgentInboxList(store.agentInboxState, 'h1', [later], []);
    store.agentInboxChanged();
    store.takeHostClock('h1', now);
    const deferred = store.agentInboxState;
    t.mock.timers.tick(59999);
    assert.equal(store.agentInboxState, deferred);
    assert.equal(store.inboxThreads()[0].hasWaitingHandOff, false);
    t.mock.timers.tick(1);
    assert.notEqual(store.agentInboxState, deferred);
    assert.equal(store.inboxThreads()[0].waitingHandOff.id, 'later');
  });

  test('Later follows elapsed time when correcting phone skew ' + skew, t => {
    const now = 1_800_000_000_000;
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: now + skew });
    const { inboxReviewItem } = load('components/OverviewReviewTypes.ets', kit);
    let uptime = 9000;
    const { store } = inbox(false, { systemDateTime: { TimeType: { STARTUP: 0 }, getUptime: () => uptime } });
    const later = item('later', { kind: 'hand_off', laterAt: now + 60000, createdAt: 4 });
    const ready = item('ready', { kind: 'hand_off', createdAt: 1 });
    store.agentInboxState = kit.applyAgentInboxList(store.agentInboxState, 'h1', [later, ready], []);
    const check = deferred => {
      assert.equal(store.inboxThreads()[0].waitingHandOff.id, deferred ? 'ready' : 'later');
      assert.equal(store.openAgentInboxItems()[0].item.id, deferred ? 'ready' : 'later');
      assert.equal(inboxReviewItem(store, 'h1', later).deferred, deferred);
    };
    check(skew < 0);
    store.takeHostClock('h1', now);
    check(true);
    t.mock.timers.setTime(now);
    check(true);
    uptime += 61000;
    t.mock.timers.tick(61000);
    check(false);
  });
}

test('changeInboxSender succeeds when mute broadcast or new message arrives before reply, or reply drops after broadcast', async () => {
  // 1. Broadcast arrives before RPC reply -> still succeeds
  {
    const { store } = inbox();
    const thread = store.inboxThreads()[0];
    assert.equal(thread.isMuted, false);
    const pending = Promise.withResolvers();
    store.requestHost = async (_id, method, _params, _upload, canSend, mode) => {
      assert.equal(method, 'agentInbox.mute');
      assert.equal(mode, 'noReplay');
      assert.equal(canSend(), true);
      return pending.promise;
    };
    const work = store.changeInboxSender(thread, 'mute');
    store.agentInboxState = kit.applyAgentInboxEvent(store.agentInboxState, 'h1', { muted: [thread.sender] });
    pending.resolve({ muted: [thread.sender] });
    assert.equal(await work, true);
    assert.equal(store.inboxThreads()[0].isMuted, true);
  }

  // 2. A newer message arrives for the same sender while waiting for reply -> still succeeds
  {
    const { store } = inbox();
    const thread = store.inboxThreads()[0];
    const pending = Promise.withResolvers();
    store.requestHost = async () => pending.promise;
    const work = store.changeInboxSender(thread, 'mute');
    store.agentInboxState = kit.applyAgentInboxEvent(store.agentInboxState, 'h1', { item: item('c', { createdAt: 3 }) });
    pending.resolve({ muted: [thread.sender] });
    assert.equal(await work, true);
    assert.equal(store.inboxThreads()[0].isMuted, true);
  }

  // 3. Reply drops (disconnect) after broadcast already arrived -> still succeeds
  {
    const { store } = inbox();
    const thread = store.inboxThreads()[0];
    const pending = Promise.withResolvers();
    store.requestHost = async () => pending.promise;
    const work = store.changeInboxSender(thread, 'mute');
    store.agentInboxState = kit.applyAgentInboxEvent(store.agentInboxState, 'h1', { muted: [thread.sender] });
    store.hostOnline = () => false;
    store.connections.get('h1').connectionGeneration = 2;
    pending.reject(new Error('host_restarted'));
    assert.equal(await work, true);
  }

  // 4. Account changes while waiting -> returns false and does not overwrite state
  {
    const { store } = inbox();
    const thread = store.inboxThreads()[0];
    const pending = Promise.withResolvers();
    store.requestHost = async () => pending.promise;
    const work = store.changeInboxSender(thread, 'mute');
    const before = store.agentInboxState;
    store.workflowOwner = () => 'two';
    pending.resolve({ muted: [thread.sender] });
    assert.equal(await work, false);
    assert.equal(store.agentInboxState, before);
  }

  // 5. Explicit refusal with unchanged state -> returns false
  {
    const { store } = inbox();
    const thread = store.inboxThreads()[0];
    store.requestHost = async () => { throw new HostCallError('restricted', 'Refused'); };
    assert.equal(await store.changeInboxSender(thread, 'mute'), false);
    assert.equal(store.inboxThreads()[0].isMuted, false);
  }
});


test('inbox list and detail show Bot name for local and cross-host Bot work with session fallback', () => {
  const reviewMod = load('components/OverviewReviewTypes.ets', kit);
  const { YuyuNeedPage: NeedPage } = load('yuyu/parity/YuyuNeedPage.ets', {
    ...kit, ...need, needWords, ...reviewMod,
    ...load('theme/WorkflowStrings.ets', { ...kit, ...load('theme/RoutineStrings.ets', kit) }),
    buildUnifiedReviewItems: () => [], TEAM_INSTANCES: false,
  });

  const makeStore = (hosts, bots, botSessions, messages) => {
    const { store } = openApp(new Map(), {});
    store.hosts = hosts;
    store.bots = bots;
    store.botSessions = botSessions;
    store.hostOnline = () => true;
    store.workflowOwner = () => 'one';
    let state = kit.createEmptyAgentInboxState();
    for (const [hostId, list] of Object.entries(messages)) {
      state = kit.applyAgentInboxList(state, hostId, list, []);
    }
    store.agentInboxState = state;
    return store;
  };

  const botMsg = (id, overrides = {}) => item(id, {
    sender: { kind: 'bot', id: 'bot-1' },
    botId: 'bot-1',
    sessionId: 'work-s',
    taskTitle: 'Build release',
    agentId: 'codex',
    agentName: 'Codex',
    projectPath: '/repo/app',
    ...overrides,
  });

  // 1. Local Bot on the message host (even without a loaded session).
  {
    const store = makeStore(
      [{ id: 'a', name: 'Mac', signal: 'connected' }],
      [{ id: 'bot-1', hostId: 'a', name: 'Release Bot', agentId: 'codex' }],
      [],
      { a: [botMsg('m-local')] },
    );
    const page = Object.assign(new NeedPage.struct(), { store, language: 'en' });
    const [row] = page.read().messages;
    assert.ok(row.detail.startsWith('Release Bot · Mac · '), row.detail);
    const detailItem = reviewMod.inboxReviewItem(store, 'a', store.inboxThreads()[0].latest);
    assert.equal(reviewMod.reviewItemSubtitle(detailItem, true), 'Release Bot · app · Mac');
  }

  // 2. Cross-host Bot dispatched from paired home host A to worker host B (even when B has same-ID Impostor).
  {
    const store = makeStore(
      [{ id: 'a', name: 'Mac', signal: 'connected' }, { id: 'b', name: 'Linux', signal: 'connected' }],
      [
        { id: 'bot-1', hostId: 'a', name: 'Deployer', agentId: 'claude-code' },
        { id: 'bot-1', hostId: 'b', name: 'Impostor', agentId: 'codex' },
      ],
      [{
        id: 'b/work-s', hostId: 'b', title: 'Remote work', origin: 'bot_work', phase: 'running',
        updatedAt: 10, pendingRequestCount: 0,
        bot: { botId: 'bot-1', role: 'work', homeHostId: 'a', botName: 'Stale Name' },
      }],
      { b: [botMsg('m-remote')] },
    );
    const page = Object.assign(new NeedPage.struct(), { store, language: 'en' });
    const [row] = page.read().messages;
    assert.ok(row.detail.startsWith('Deployer · Linux · '), row.detail);
    const detailItem = reviewMod.inboxReviewItem(store, 'b', store.inboxThreads()[0].latest);
    assert.equal(reviewMod.reviewItemSubtitle(detailItem, true), 'Deployer · app · Linux');
  }

  // 3. Cross-host Bot whose home host is unpaired falls back to session.bot.botName, never worker Impostor.
  {
    const store = makeStore(
      [{ id: 'b', name: 'Linux', signal: 'connected' }],
      [{ id: 'bot-1', hostId: 'b', name: 'Impostor', agentId: 'codex' }],
      [{
        id: 'b/work-s', hostId: 'b', title: 'Remote work', origin: 'bot_work', phase: 'running',
        updatedAt: 10, pendingRequestCount: 0,
        bot: { botId: 'bot-1', role: 'work', homeHostId: 'unpaired-a', botName: 'Snapshot Bot' },
      }],
      { b: [botMsg('m-unpaired')] },
    );
    const page = Object.assign(new NeedPage.struct(), { store, language: 'en' });
    const [row] = page.read().messages;
    assert.ok(row.detail.startsWith('Snapshot Bot · Linux · '), row.detail);
    const detailItem = reviewMod.inboxReviewItem(store, 'b', store.inboxThreads()[0].latest);
    assert.equal(reviewMod.reviewItemSubtitle(detailItem, true), 'Snapshot Bot · app · Linux');
  }

  // 4. Cross-host Bot without session botName and unpaired home host falls back to original taskTitle/agentName.
  {
    const store = makeStore(
      [{ id: 'b', name: 'Linux', signal: 'connected' }],
      [],
      [{
        id: 'b/work-s', hostId: 'b', title: 'Remote work', origin: 'bot_work', phase: 'running',
        updatedAt: 10, pendingRequestCount: 0,
        bot: { botId: 'bot-1', role: 'work', homeHostId: 'unpaired-a' },
      }],
      { b: [botMsg('m-fallback')] },
    );
    const page = Object.assign(new NeedPage.struct(), { store, language: 'en' });
    const [row] = page.read().messages;
    assert.ok(row.detail.startsWith('Build release · Linux · '), row.detail);
    const detailItem = reviewMod.inboxReviewItem(store, 'b', store.inboxThreads()[0].latest);
    assert.equal(reviewMod.reviewItemSubtitle(detailItem, true), 'Codex · app · Linux');
  }

  // 5. Non-Bot sender (session) keeps original behavior.
  {
    const store = makeStore(
      [{ id: 'a', name: 'Mac', signal: 'connected' }],
      [{ id: 'bot-1', hostId: 'a', name: 'Release Bot', agentId: 'codex' }],
      [],
      { a: [item('m-session', { sender: { kind: 'session', id: 's1' }, sessionId: 's1', taskTitle: 'My task', agentName: 'Codex' })] },
    );
    const page = Object.assign(new NeedPage.struct(), { store, language: 'en' });
    const [row] = page.read().messages;
    assert.ok(row.detail.startsWith('My task · Mac · '), row.detail);
    const detailItem = reviewMod.inboxReviewItem(store, 'a', store.inboxThreads()[0].latest);
    assert.equal(reviewMod.reviewItemSubtitle(detailItem, true), 'Codex · My task · Mac');
  }

  // 6. Session belonging to a different Bot ID must not lend its live or saved botName.
  {
    const store = makeStore(
      [{ id: 'a', name: 'Mac', signal: 'connected' }, { id: 'b', name: 'Linux', signal: 'connected' }],
      [{ id: 'other-bot', hostId: 'a', name: 'Wrong Live Bot', agentId: 'claude-code' }],
      [{
        id: 'b/work-s', hostId: 'b', title: 'Remote work', origin: 'bot_work', phase: 'running',
        updatedAt: 10, pendingRequestCount: 0,
        bot: { botId: 'other-bot', role: 'work', homeHostId: 'a', botName: 'Wrong Saved Bot' },
      }],
      { b: [botMsg('m-mismatch')] },
    );
    const page = Object.assign(new NeedPage.struct(), { store, language: 'en' });
    const [row] = page.read().messages;
    assert.ok(row.detail.startsWith('Build release · Linux · '), row.detail);
    const detailItem = reviewMod.inboxReviewItem(store, 'b', store.inboxThreads()[0].latest);
    assert.equal(reviewMod.reviewItemSubtitle(detailItem, true), 'Codex · app · Linux');
  }
});


test('an archived task hides inbox messages from its remote step sessions across hosts', () => {
  for (const step of [
    { id: 'remote', name: 'Remote', state: 'done', rounds: 1, sessionId: 'h2/s-remote' },
    { id: 'remote', name: 'Remote', state: 'done', rounds: 2, sessionId: 'h2/s-later', roundSessions: ['h2/s-remote', 'h2/s-later'] },
  ]) {
    const { store } = inbox(true);
    store.tasks = [{ id: 't1', hostId: 'h1', archivedAt: 4, steps: [step] }];
    store.taskSessions = [{
      id: 'h2/s-remote', hostId: 'h2', title: 'Remote step', phase: 'idle', updatedAt: 5,
      pendingRequestCount: 0, task: { taskId: 't1', stepId: 'remote', roundId: 'r1' },
    }];
    let state = kit.createEmptyAgentInboxState();
    // Remote step message without taskId, with bare taskId, and an unrelated same-id local session on h1.
    state = kit.applyAgentInboxList(state, 'h2', [
      item('m-remote-plain', { sessionId: 's-remote', sender: { kind: 'session', id: 's-remote' } }),
      item('m-remote-task', { sessionId: 's-remote', taskId: 't1', sender: { kind: 'bot', id: 'bot-step' } }),
    ], []);
    state = kit.applyAgentInboxList(state, 'h1', [
      item('m-local-same-id', { sessionId: 's-remote', sender: { kind: 'session', id: 's-remote' } }),
    ], []);
    store.agentInboxState = state;
    const threads = store.inboxThreads();
    assert.deepEqual(threads.map(row => row.hostId + '/' + row.latest.id), ['h1/m-local-same-id']);
  }

  // An active task on h1 whose step runs on h2 must not be hidden by an unrelated archived h2/t1.
  {
    const { store } = inbox(true);
    store.tasks = [
      { id: 't1', hostId: 'h1', steps: [{ id: 'remote', name: 'Remote', state: 'running', rounds: 1, sessionId: 'h2/s-remote' }] },
      { id: 't1', hostId: 'h2', archivedAt: 9, steps: [] },
    ];
    let state = kit.createEmptyAgentInboxState();
    state = kit.applyAgentInboxList(state, 'h2', [
      item('m-active', { sessionId: 's-remote', taskId: 't1', sender: { kind: 'session', id: 's-remote' } }),
    ], []);
    store.agentInboxState = state;
    const threads = store.inboxThreads();
    assert.deepEqual(threads.map(row => row.hostId + '/' + row.latest.id), ['h2/m-active']);
  }
});
