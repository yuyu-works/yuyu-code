import assert from 'node:assert/strict';
import test from 'node:test';
import { HostSessions } from '../main/ets/state/HostSessions.ts';
import { openApp } from './app-store.mjs';

function connected(keys = []) {
  const disk = new Map([['botsTabPinnedKeys', keys]]);
  const { store } = openApp(disk, {
    IOS_PARITY_UI: false,
    writeStoredStringListPref: (key, value) => disk.set(key, value.slice()),
  });
  store.hosts.push({ ...store.hosts[0], id: 'h2', name: 'Other' });
  store.localBotPinnedKeys = keys.slice();
  store.refreshPendingAsks = () => {};
  store.measureHostClock = () => {};
  const sent = [];
  const client = new HostSessions('h1', 'Mac', async raw => {
    sent.push(JSON.parse(raw).method);
  }, update => store.receiveUpdate('h1', update));
  store.clients.set('h1', client);
  store.refreshBotGroups = async () => {};
  store.receiveUpdate('h1', { noProject: { sidebarPins: true } });
  assert.equal(store.hostSupportsSidebarPins('h1'), true);
  return { store, client, sent, saved: () => disk.get('botsTabPinnedKeys').slice().sort() };
}

test('closing one connection with two pending migrations preserves both local pins', async () => {
  const keys = ['h1/one', 'h1/two'];
  const { store, client, sent, saved } = connected(keys);
  const first = store.pinBot('h1', 'one', true, 'sidebar');
  const second = store.pinBot('h1', 'two', true, 'sidebar');
  assert.deepEqual(sent, ['bots.pin', 'bots.pin']);
  assert.equal(store.effectiveBotPinScope('h1', 'one'), 'sidebar');
  client.close();
  assert.deepEqual(await Promise.all([first, second]), [false, false]);
  assert.deepEqual(saved(), keys);
  assert.deepEqual(store.localBotPinnedKeys.slice().sort(), keys);
  assert.equal(store.effectiveBotPinScope('h1', 'one'), 'global');
  assert.equal(store.effectiveBotPinScope('h1', 'two'), 'global');
});

test('a pending migration survives a local write on another computer and a host pin update', async () => {
  const { store, client, saved } = connected(['h1/one']);
  const first = store.pinBot('h1', 'one', true, 'sidebar');
  assert.equal(await store.pinBot('h2', 'two', true, 'global'), true);
  const pending = saved();
  store.receiveUpdate('h1', { botGroups: { pins: { three: { pinnedAt: 5 } } } });
  client.close();
  assert.equal(await first, false);
  assert.deepEqual(saved(), ['h1/one', 'h2/two']);
  assert.deepEqual(store.botPinsByHost.h1, { three: { pinnedAt: 5 } });
  assert.deepEqual(pending, ['h1/one', 'h2/two']);
});

test('only the acknowledged Bot loses its local pin, including an optimistic unpin', async () => {
  const keys = ['h1/one', 'h1/two'];
  const { store, client, saved } = connected(keys);
  const reply = Promise.withResolvers();
  client.call = () => reply.promise;
  const first = store.pinBot('h1', 'one', false);
  assert.equal(store.effectiveBotPinScope('h1', 'one'), null);
  assert.deepEqual(saved(), keys);
  reply.resolve({});
  assert.equal(await first, true);
  assert.deepEqual(saved(), ['h1/two']);
  assert.deepEqual(store.localBotPinnedKeys, ['h1/two']);
});

test('a failed session pin preserves new sessions on another computer and live edits', async () => {
  const { store, client } = connected();
  const session = { hostId: 'h1', id: 's', title: 'old', projectPath: '/p', pinned: true, pinnedAt: 2, pinScope: 'project' };
  store.receiveUpdate('h1', { sessions: [session] });
  const other = { ...session, hostId: 'h2' };
  store.receiveUpdate('h2', { sessions: [other] });
  const first = store.pinSession('h1/s', true, 'sidebar');
  const current = store.findSession('h1/s');
  assert.equal(current.pinScope, 'sidebar');
  store.receiveUpdate('h1', { sessions: [{ ...current, id: 's', title: 'edited' }] });
  store.receiveUpdate('h2', { sessions: [other, { ...other, id: 'new', title: 'new work' }] });
  assert.equal(store.findSession('h2/new')?.title, 'new work');
  client.close();
  assert.equal(await first, false);
  assert.equal(store.findSession('h2/new')?.title, 'new work');
  const restored = store.findSession('h1/s');
  assert.equal(restored.title, 'edited');
  assert.deepEqual([restored.pinned, restored.pinnedAt, restored.pinScope], [true, 2, 'project']);
});

test('a failed task pin preserves other tasks and edits to the list and detail', async () => {
  const { store, client } = connected();
  const task = { hostId: 'h1', id: 't', title: 'old', pinnedAt: 2, pinScope: 'project' };
  store.tasks = [task];
  store.taskViews = { 'h1/t': { summary: task, text: 'old' } };
  const first = store.pinTask('h1', 't', true, 'sidebar');
  assert.equal(store.tasks[0].pinScope, 'sidebar');
  const edited = { ...store.tasks[0], title: 'edited' };
  const other = { ...task, hostId: 'h2' };
  store.tasks = [edited, other];
  store.taskViews['h1/t'] = { summary: edited, text: 'new' };
  client.close();
  assert.equal(await first, false);
  assert.deepEqual(store.tasks[1], other);
  const view = store.taskViews['h1/t'];
  assert.equal(view.text, 'new');
  for (const item of [store.tasks[0], view.summary]) {
    assert.deepEqual([item.title, item.pinnedAt, item.pinScope], ['edited', 2, 'project']);
  }
});

test('a resumed client waits for its own pin capability even with the same generation', async () => {
  const { store, client, sent } = connected();
  client.setConnected(false);
  assert.equal(store.hostSupportsSidebarPins('h1'), false);
  client.setConnected(true);
  assert.equal(store.hostSupportsSidebarPins('h1'), false);
  assert.equal(await store.pinBot('h1', 'one', true, 'sidebar'), false);
  assert.deepEqual(sent, []);
  store.receiveUpdate('h1', { noProject: { sidebarPins: true } });
  assert.equal(store.hostSupportsSidebarPins('h1'), true);
});

test('a pre-disconnect projects reply cannot enable pins on the resumed client', async () => {
  const { store, client } = connected();
  store.receiveUpdate('h1', { noProject: {} });
  const reply = Promise.withResolvers();
  client.call = async request => request.method === 'projects.noProject' ? reply.promise : {};
  const refresh = store.refreshHostProjects('h1');
  client.setConnected(false);
  client.setConnected(true);
  reply.resolve({ noProject: { sidebarPins: true } });
  await refresh;
  assert.equal(store.hostSupportsSidebarPins('h1'), false);
});
