import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { deliverOverviewDecisionNote } from '../main/ets/state/OverviewDecisionNote.ts';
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

test('switching accounts cancels a pending inbox deadline', async t => {
  const now = Date.UTC(2027, 0, 1);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const accountSession = { state: { status: 'signedIn', reading: { account: { id: 'next' } } } };
  const { store, answers } = openApp(new Map(), { accountSession, relayRegions: { accountChanged() {} } });
  store.signedInAccount = 'first';
  store.botShareQueue = () => ({ accountChanged() {} });
  store.closePairingSheet = store.refreshDevices = () => {};
  store.connections.get('h1').accountChanged = () => {};
  answers['agentInbox.list'] = { agentInboxItems: [item('a', { kind: 'hand_off', laterAt: now + 1000 })] };
  await store.refreshAgentInbox('h1');
  assert.equal(store.inboxThreads().length, 1);
  store.accountChanged();
  const afterSwitch = store.agentInboxState;
  t.mock.timers.tick(1000);
  assert.equal(store.agentInboxState, afterSwitch);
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
