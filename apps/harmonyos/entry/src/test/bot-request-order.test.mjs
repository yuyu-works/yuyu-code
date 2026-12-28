import assert from 'node:assert/strict';
import test from 'node:test';

import { openApp } from './app-store.mjs';

const waiting = {
  hostId: 'h1', id: 'work', botId: 'bot', source: { kind: 'main' }, title: 'Work',
  status: 'waiting_host', updatedAt: 10,
};
const done = {
  ...waiting, status: 'delivered', updatedAt: 20,
  deliverables: [{ kind: 'file', name: 'result.txt', path: '/work/result.txt' }],
};

for (const [action, previous, answer] of [
  ['cancel', waiting, { ...waiting, status: 'cancelled', updatedAt: 30 }],
  ['archive', done, { ...done, archivedAt: 30, updatedAt: 30 }],
  ['retry', waiting, { ...waiting, status: 'queued', updatedAt: 30 }],
]) {
  test(`${action} survives five old bot.request pushes`, async () => {
    const { store, answers } = openApp();
    store.receiveUpdate('h1', { botRequest: previous });
    if (action === 'archive') {
      answers['bots.archiveRequests'] = { botRequests: [answer] };
      await store.archiveBotRequests('h1', ['work']);
    } else if (action === 'cancel') {
      answers['bots.cancelRequest'] = { botRequest: answer };
      await store.cancelBotRequest('h1', 'work');
    } else {
      answers['bots.retryPending'] = { botRequest: answer };
      await store.retryBotRequest('h1', 'work');
    }
    assert.deepEqual(store.botRequests, [answer]);
    for (let i = 1; i <= 5; i++) {
      store.receiveUpdate('h1', { botRequest: { ...previous, updatedAt: previous.updatedAt + i } });
      assert.deepEqual(store.botRequests, [answer]);
    }
  });
}

test('equal and newer requests apply and a fresh list can reset the clock', async () => {
  const { store, answers } = openApp();
  const running = { ...waiting, status: 'running' };
  store.receiveUpdate('h1', { botRequest: waiting });
  store.receiveUpdate('h1', { botRequest: running });
  assert.deepEqual(store.botRequests, [running]);
  store.receiveUpdate('h1', { botRequest: done });
  assert.deepEqual(store.botRequests, [done]);
  store.refreshHostBotMeta = async () => {};
  answers['bots.list'] = { botList: { bots: [], requests: [waiting], channels: [] } };
  await store.refreshBots('h1');
  assert.deepEqual(store.botRequests, [waiting]);
});

test('a batch keeps newer work and accepts ties on the same host', () => {
  const { store } = openApp();
  const other = { ...done, hostId: 'h2', updatedAt: 40 };
  const archived = { ...done, archivedAt: 20 };
  store.botRequests = [other, done];
  store.receiveUpdate('h1', { botRequests: [waiting, { ...waiting, id: 'second' }] });
  assert.deepEqual(store.botRequests, [other, done, { ...waiting, id: 'second' }]);
  store.receiveUpdate('h1', { botRequests: [archived] });
  assert.deepEqual(store.botRequests, [other, archived, { ...waiting, id: 'second' }]);
});

test('an old push cannot trigger another delivery after the notification ID expires', () => {
  const { store } = openApp();
  const delivered = [];
  store.allowsLocalNotification = () => true;
  store.onTurnCompleted = entry => delivered.push(entry.requestId);
  store.receiveUpdate('h1', { botRequest: waiting });
  store.receiveUpdate('h1', { botRequest: done });
  assert.deepEqual(delivered, ['work']);
  store.notifiedBotRequestIds.clear();
  store.receiveUpdate('h1', { botRequest: waiting });
  store.receiveUpdate('h1', { botRequest: done });
  assert.deepEqual(delivered, ['work']);
});

test('a batch cannot overwrite its own newer row with a delayed copy', () => {
  const { store } = openApp();
  store.receiveUpdate('h1', { botRequests: [done, waiting] });
  assert.deepEqual(store.botRequests, [done]);
});
