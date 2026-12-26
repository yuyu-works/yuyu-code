import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as model from '../main/ets/yuyu/parity/YuyuComputersModel.ts';
import { HostCallError } from '../main/ets/state/HostSessions.ts';
import { RolesProtocol, rolesUnsupported } from '../main/ets/state/RolesProtocol.ts';

const screen = { supported: true, installed: true, enabled: true, permissionsReady: true };
function mount(t, hostId = '') {
  const connections = new Set(), watching = new Set(), events = new Set(), calls = [], opened = [];
  const failed = new Set(['b']), old = new Set(['old']), responses = new Map();
  const accountSession = { sessionGeneration: 1 };
  const generation = { a: 1, b: 1, c: 1, old: 1 };
  const listen = group => fn => { group.add(fn); return () => group.delete(fn); };
  const store = {
    hosts: Object.keys(generation).map(id => ({ id, pairedAt: 1, name: id, terminalAllowed: true,
      signal: id === 'c' ? 'offline' : 'connected', connection: id === 'c' ? 'offline' : 'direct' })),
    sessions: [{ hostId: 'a', phase: 'running' }], selectedHostId: 'c',
    failedListHosts: [], hostsUnread: false, unreadableHostIds: [], hostStorageError: false, nothingPaired: false,
    hostUpdateSupportedByHost: { a: true, b: false }, hostConnectionGeneration: id => generation[id],
    hostOnline: id => id !== 'c', hasPairedHost: () => true, desktopReachable: id => id !== 'c',
    hostDetails: () => ({}), hostRichAgents: () => [{ id: 'agent' }], hostDiagnostics: () => ({}),
    hostSettings: () => ({}), isHostLoadSupported: id => id === 'a', probeHostFiles: async id => !old.has(id),
    onHostConnectionChange: listen(connections), onHostEvent: listen(events),
    startWatchingHostLoad: id => watching.add(id), stopWatchingHostLoad: id => watching.delete(id),
    retryCardList(id) {
      if (!store.failedListHosts.includes(id)) return;
      store.failedListHosts = store.failedListHosts.filter(key => key !== id);
      calls.push([id, 'sessions.list']);
    },
    async refreshDevices() { calls.push(['devices']); },
    async requestHost(id, method) {
      calls.push([id, method]);
      if (old.has(id)) throw new HostCallError('unknown_method', 'Unavailable');
      if (failed.has(id)) throw new Error('Read failed');
      if (method === 'remoteDesktop.status') return responses.get(id) ?? screen;
      if (method === 'sessions.list') return [];
      if (method === 'roles.listEditable') return { roles: [], rolesDir: '/roles' };
      return {};
    },
  };
  let child;
  const { YuyuComputersRoute } = load('yuyu/parity/YuyuComputersRoute.ets', {
    ...kit, ...model, accountSession, HostCallError, RolesProtocol, rolesUnsupported,
    emptyAccountComputers: () => ({ status: 'ready' }), emptyOwnRelayComputers: () => ({ status: 'ready' }),
    YuyuComputersPage: props => { child = props; },
  });
  const page = open(YuyuComputersRoute, { store, hostId, strings: { language: 'en' }, palette: {},
    onOpen: link => opened.push(link), onHost: (...args) => opened.push(args) });
  t.after(() => page.aboutToDisappear());
  const props = () => { textOn(page); return child; };
  const view = () => model.computersModel(store, props().pairingsRead, child.choice, child.facts, {});
  props();
  return { accountSession, calls, connections, events, failed, generation, opened, page, props, responses, store, view, watching };
}

test('computers distinguish loaded, failed, offline and unsupported session lists', async t => {
  const f = mount(t);
  await settle();
  assert.deepEqual(f.view().rows.map(row => row.state), ['ready', 'failed', 'offline', 'unsupported']);
  assert.equal(f.view().rows[0].counts.running, 1);
  assert.equal(f.view().rows[1].counts, undefined);
  assert.ok(!f.calls.some(([id, method]) => id === 'c' || (id === 'a' && method === 'sessions.list')));
  assert.ok(!f.calls.some(([, method]) => method === 'remoteDesktop.status'));
  assert.ok(f.view().across.includes('updates'));
});

test('retry distinguishes a confirmed empty list and keeps local navigation and actions separate', async t => {
  const f = mount(t, 'b');
  await settle();
  assert.equal(f.view().chosen.state, 'failed');
  f.failed.clear();
  f.props().onOpen('refresh');
  await settle();
  assert.equal(f.view().chosen.state, 'empty');
  assert.equal(f.view().chosen.counts.total, 0);
  assert.ok(f.view().chosen.quick.includes('remoteDesktop'));
  f.props().onHost('b', 'updates');
  assert.deepEqual(f.opened, ['refresh', ['b', 'updates']]);
  f.props().onChoose('old');
  await settle();
  assert.equal(f.store.selectedHostId, 'c');
  assert.ok(!f.view().chosen.quick.includes('files'));
  assert.ok(!f.view().chosen.quick.includes('remoteDesktop'));
  assert.ok(!f.view().chosen.sections.some(group => group.actions.includes('roles')));
});

test('a delayed screen check belongs to one selection, connection, account and attempt', async t => {
  const f = mount(t, 'a');
  await settle();
  for (const change of ['selection', 'connection', 'account', 'refresh']) {
    const gate = Promise.withResolvers();
    f.responses.set('a', gate.promise);
    f.props().onOpen('refresh');
    await settle();
    f.responses.clear();
    if (change === 'selection') { f.props().onChoose('b'); f.props().onChoose('a'); }
    if (change === 'connection') { f.generation.a++; for (const fn of f.connections) fn('a'); }
    if (change === 'account') { f.accountSession.sessionGeneration++; f.page.account = {}; f.props(); }
    if (change === 'refresh') f.props().onOpen('refresh');
    await settle();
    assert.ok(f.view().chosen.quick.includes('remoteDesktop'));
    gate.resolve({ ...screen, permissionsReady: false });
    await settle();
    assert.ok(f.view().chosen.quick.includes('remoteDesktop'));
    assert.ok(!f.view().chosen.quick.includes('screenSetup'));
  }
});

test('leaving computers releases load and connection watchers and ignores outstanding reads', async t => {
  const f = mount(t, 'a');
  const gate = Promise.withResolvers();
  f.responses.set('a', gate.promise);
  f.props().onOpen('refresh');
  await settle();
  assert.deepEqual([...f.watching], ['a']);
  const before = f.props().facts;
  f.page.aboutToDisappear();
  gate.resolve(screen);
  await settle();
  assert.equal(f.connections.size + f.events.size + f.watching.size, 0);
  assert.equal(f.props().facts, before);
});

test('a previous account cannot publish a screen status while the observer is pending', async t => {
  const f = mount(t, 'a');
  const gate = Promise.withResolvers();
  f.responses.set('a', gate.promise);
  f.props().onOpen('refresh');
  await settle();
  f.accountSession.sessionGeneration++;
  gate.resolve(screen);
  await settle();
  assert.equal(f.props().facts[0].desktop, undefined);
});

test('a failed store list is retried once and an empty result survives a local selection', async t => {
  const f = mount(t, 'c');
  f.failed.clear();
  f.store.failedListHosts = ['b'];
  f.props().onChoose('b');
  await settle();
  assert.equal(f.view().chosen.state, 'failed');
  f.props().onOpen('refresh');
  await settle();
  assert.equal(f.view().chosen.state, 'empty');
  f.props().onChoose('a');
  f.props().onChoose('b');
  await settle();
  assert.equal(f.view().chosen.state, 'empty');
  assert.equal(f.calls.filter(([id, method]) => id === 'b' && method === 'sessions.list').length, 1);
});
