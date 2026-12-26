import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as model from '../main/ets/yuyu/parity/YuyuBotAboutModel.ts';
import * as protocol from '../main/ets/state/BotProtocol.ts';
import { parseRoutineList } from '../main/ets/state/RoutineProtocol.ts';

function route(t, hostId = 'a') {
  const accountSession = { sessionGeneration: 1 };
  const requests = [], events = new Set(), connections = new Set(), replies = new Map();
  const failed = new Set(['b']);
  const generations = { a: 1, b: 1 };
  const listen = group => fn => { group.add(fn); return () => group.delete(fn); };
  let child;
  const store = {
    hosts: ['a', 'b', 'c', 'old'].map(id => ({ id, name: id.toUpperCase() })), bots: [], routines: [],
    routinesLoadedByHost: { a: true, b: true }, routinesErrorByHost: {},
    botById: (h, id) => store.bots.find(bot => bot.hostId === h && bot.id === id),
    isHostConnected: h => h !== 'c', hostConnectionGeneration: h => generations[h] ?? 1,
    onHostConnectionChange: listen(connections), onHostEvent: listen(events),
    async requestHost(h, method, params) {
      requests.push([h, method, params?.botId]);
      if (failed.has(h)) throw new Error('offline');
      if (h === 'old' && method !== 'bots.get') throw Object.assign(new Error('old'), { code: 'unknown_method' });
      if (method === 'bots.get') return { id: params.botId, name: 'Bot ' + h };
      if (method === 'routines.list') return { routines: [] };
      assert.equal(method, 'bots.spaceList');
      return replies.get(h) ?? { botId: params.botId, notes: [], inbox: [], temp: [], totalBytes: 27 };
    },
  };
  const { YuyuBotAboutRoute } = load('yuyu/parity/YuyuBotAboutRoute.ets', {
    ...protocol, ...model, parseRoutineList, accountSession, initialAccountState: () => ({}),
    accountScopeKey: () => 'official', YuyuBotAboutPage: props => { child = props; },
  });
  const page = open(YuyuBotAboutRoute, { store, hostId, botId: 'bot', palette: {} });
  t.after(() => page.aboutToDisappear());
  const props = () => { textOn(page); return child; };
  const profile = () => model.botAbout(page.hostId, page.botId, store.hosts, store.bots,
    store.isHostConnected(page.hostId), props().readings);
  props();
  return { page, props, profile, store, replies, requests, events, connections, failed, accountSession, generations };
}

test('Bot details distinguish online, failed and disconnected computers and hide unavailable files', async t => {
  const f = route(t);
  for (const [hostId, state] of [['a', 'ready'], ['b', 'failed'], ['c', 'offline'], ['old', 'ready']]) {
    f.page.hostId = hostId;
    f.props();
    await settle();
    assert.equal(f.profile().state, state);
    if (hostId === 'a') assert.equal(f.profile().bytes, 27);
  }
  assert.ok(!f.profile().panels.includes('space'));
  assert.ok(!f.profile().groups.flatMap(g => g.rows).includes('routines'));
  assert.ok(!f.requests.some(([id]) => id === 'c'));
});

test('retry reads the current Bot and can reuse a stored profile and routines', async t => {
  const f = route(t, 'b');
  await settle();
  assert.equal(f.profile().state, 'failed');
  f.failed.clear();
  f.props().onRefresh('b', 'bot');
  await settle();
  assert.equal(f.profile().bot.name, 'Bot b');
  assert.equal(f.profile().bytes, 27);
  f.store.bots = [protocol.parseBotView({ id: 'next', name: 'New' }, 'a')];
  f.page.hostId = 'a';
  f.page.botId = 'next';
  f.props();
  await settle();
  assert.equal(f.profile().bot.name, 'New');
  assert.deepEqual(f.requests.filter(([id]) => id === 'a').map(([, method]) => method), ['bots.spaceList']);
});

test('Bot reads are scoped to a single target, connection, account and attempt', async t => {
  const f = route(t);
  await settle();
  for (const change of ['bot', 'reconnect', 'account', 'retry']) {
    const gate = Promise.withResolvers();
    const oldId = f.page.botId;
    f.replies.set('a', gate.promise);
    f.props().onRefresh('a', oldId);
    await settle();
    f.replies.clear();
    if (change === 'bot') f.page.botId = 'next';
    if (change === 'reconnect') { f.generations.a++; for (const fn of f.connections) fn('a'); }
    if (change === 'account') { f.accountSession.sessionGeneration++; f.page.account = {}; }
    if (change === 'retry') f.props().onRefresh('a', oldId);
    f.props();
    await settle();
    gate.resolve({ botId: oldId, notes: [], inbox: [], temp: [], totalBytes: 555 });
    await settle();
    assert.equal(f.profile().bytes, 27);
  }
});

test('closing Bot details drops delayed results, listeners and refreshes', async t => {
  const f = route(t);
  const gate = Promise.withResolvers();
  f.replies.set('a', gate.promise);
  await settle();
  const before = f.props();
  f.page.aboutToDisappear();
  gate.resolve({ botId: 'bot', notes: [], inbox: [], temp: [], totalBytes: 333 });
  await settle();
  assert.equal(f.events.size + f.connections.size, 0);
  assert.equal(f.props().readings, before.readings);
});

test('older computers can supply workspace files, without treating an unavailable Bot as empty', async t => {
  const f = route(t, 'c');
  f.store.requestHost = async (id, method) => {
    if (id === 'a' && method === 'bots.get') return { id: 'bot', name: 'Legacy' };
    if (method === 'bots.workspaceList') return { botId: 'bot', entries: [], totalBytes: 91 };
    throw Object.assign(new Error('Unavailable'), { code: 'method_not_found' });
  };
  f.page.hostId = 'a';
  f.props();
  await settle();
  assert.equal(f.profile().bytes, 91);
  f.page.hostId = 'b';
  f.props();
  await settle();
  assert.equal(f.profile().state, 'unsupported');
});

test('Bot changes from the computer take precedence over an earlier profile request', async t => {
  const f = route(t);
  await settle();
  const gate = Promise.withResolvers();
  f.replies.set('a', gate.promise);
  f.props().onRefresh('a', 'bot');
  await settle();
  f.replies.clear();
  f.store.bots = [protocol.parseBotView({ id: 'bot', name: 'Fresh' }, 'a')];
  for (const handler of f.events) handler('a', { type: 'bot.changed' });
  await settle();
  gate.resolve({ botId: 'bot', notes: [], inbox: [], temp: [], totalBytes: 555 });
  await settle();
  assert.equal(f.profile().bot.name, 'Fresh');
  assert.equal(f.profile().bytes, 27);
  f.store.bots = [];
  for (const handler of f.events) handler('a', { type: 'bot.removed' });
  assert.equal(f.profile().state, 'empty');
});
