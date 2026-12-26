import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as model from '../main/ets/yuyu/parity/YuyuYouModel.ts';

function mount(t, options = {}) {
  const accountSession = { sessionGeneration: 1 };
  const connections = new Set(), actions = [], generation = { a: 1, b: 1, c: 1 };
  const reads = { granted: true, bytes: 13, ...options };
  const store = {
    hosts: ['a', 'b', 'c'].map(id => ({ id, signal: id === 'c' ? 'offline' : 'connected' })),
    selectedHostId: 'b', hostConnectionGeneration: id => generation[id],
    starStateByHost: { a: { ghInstalled: true, ghAccount: 'A' }, b: { gh: false },
      c: { ghInstalled: true, ghAccount: 'C' } },
    onHostConnectionChange(fn) { connections.add(fn); return () => connections.delete(fn); },
  };
  let child;
  const cache = { size: () => 7, pictures: { async size() {
    if (reads.bytes === null) throw new Error('Cannot measure');
    return reads.bytes;
  } } };
  const { YuyuYouRoute } = load('yuyu/parity/YuyuYouRoute.ets', {
    ...kit, ...model, accountSession, deviceCache: () => cache,
    emptyInstanceSnapshot: () => ({ activeId: 'official', policy: { allowVendorPush: true } }),
    emptyNotificationSnapshot: () => ({ rev: 0, enabled: false }),
    folderSize: () => 5, artifactCacheRoot: () => 'artifacts', linkIconCacheRoot: () => 'links',
    accountAvatarCacheRoot: () => 'accounts', botAvatarCacheRoot: () => 'bots',
    canIUse: () => reads.supported !== false,
    notificationManager: { async isNotificationEnabled() {
      if (reads.granted === null) throw new Error('Cannot query');
      return reads.granted;
    } },
    YuyuYouPage: props => { child = props; },
  });
  const page = open(YuyuYouRoute, { store, strings: { language: 'zh-CN' }, palette: {},
    onOpen: key => actions.push(key), onStar: id => actions.push(id) });
  t.after(() => page.aboutToDisappear());
  const props = () => { textOn(page); return child; };
  props();
  return { page, props, store, reads, generation, accountSession, connections, actions };
}

test('device readings are independent of missing and disconnected computers', async t => {
  const f = mount(t, { granted: null });
  await settle();
  assert.equal(f.props().storageBytes, 40);
  assert.equal(f.props().notificationAccess, 'failed');
  const data = f.props().store;
  const connections = model.youConnections(data.hosts, data.starStateByHost, data.selectedHostId);
  assert.deepEqual(connections.hosts.map(host => host.id), ['a', 'b', 'c']);
  assert.equal(connections.via, 'a');
  f.props().onOpen('security');
  f.props().onStar('a');
  assert.deepEqual(f.actions, ['security', 'a']);
});

test('retry can distinguish an unreadable cache and denied access from an unsupported system', async t => {
  const f = mount(t, { bytes: null, granted: false });
  await settle();
  assert.equal(f.props().notificationAccess, 'off');
  assert.equal(f.props().storageFailed, true);
  f.reads.bytes = 14;
  f.reads.granted = true;
  f.props().onRefresh();
  await settle();
  assert.equal(f.props().notificationAccess, 'on');
  assert.equal(f.props().storageBytes, 41);
  assert.equal(f.props().storageFailed, false);
  f.reads.supported = false;
  f.props().onRefresh();
  await settle();
  assert.equal(f.props().notificationAccess, 'unsupported');
});

test('You ignores previous device reads on account, selection, connection or attempt changes', async t => {
  const f = mount(t);
  for (const change of ['account', 'selection', 'reconnect', 'retry']) {
    const gate = Promise.withResolvers();
    f.reads.bytes = gate.promise;
    f.props().onRefresh();
    f.reads.bytes = 13;
    if (change === 'account') { f.accountSession.sessionGeneration++; f.page.account = {}; }
    if (change === 'selection') f.page.selected = 'storage';
    if (change === 'reconnect') { f.generation.a++; for (const fn of f.connections) fn('a'); }
    if (change === 'retry') f.props().onRefresh();
    f.props();
    await settle();
    gate.resolve(999);
    await settle();
    assert.equal(f.props().storageBytes, 40);
  }
});

test('dismissal stops listening and drops both outstanding device reads', async t => {
  const gate = Promise.withResolvers();
  const f = mount(t, { granted: gate.promise, bytes: gate.promise });
  f.page.aboutToDisappear();
  gate.resolve(900);
  await settle();
  assert.equal(f.connections.size, 0);
  assert.equal(f.props().notificationAccess, 'unknown');
  assert.equal(f.props().storageBytes, -1);
});
