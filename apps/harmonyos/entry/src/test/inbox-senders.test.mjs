import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { openApp } from './app-store.mjs';

const item = (id, extra = {}) => ({
  id, sessionId: 's', title: id, kind: 'report', renderKind: 'report', taskTitle: 'Task',
  status: 'open', createdAt: 1, updatedAt: 1, unread: true, ...extra,
});

function inbox(legacy = false) {
  const app = openApp();
  const { store } = app;
  store.hostOnline = () => true;
  store.workflowOwner = () => 'one';
  store.agentInboxState = kit.applyAgentInboxList(store.agentInboxState, 'h1',
    [item('a'), item('b', { createdAt: 2 })], legacy ? undefined : []);
  return app;
}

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
