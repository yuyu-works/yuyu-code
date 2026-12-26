import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as model from '../main/ets/yuyu/parity/YuyuUsageModel.ts';
import * as limits from '../main/ets/state/UsageLimitsFeed.ts';
import { UsageFeed } from '../main/ets/state/UsageFeed.ts';
import { UsageCalendar } from '../main/ets/state/UsageCalendar.ts';
import { usageLimitsLength } from '../main/ets/state/UsageLimitsModel.ts';

function route(t, id = '', plans = new Map()) {
  const calls = [], events = new Set(), connections = new Set();
  const accountSession = { sessionGeneration: 0 };
  const generations = { a: 1, b: 1 };
  const gates = new Map(), failed = new Set(['b']);
  let child;
  const listen = group => fn => { group.add(fn); return () => group.delete(fn); };
  const store = {
    hosts: ['a', 'b', 'c', 'old'].map(id => ({ id, name: id.toUpperCase() })),
    hostOnline: id => id !== 'c', hostConnectionGeneration: id => generations[id] ?? 0, selectedHostId: 'b',
    onHostConnectionChange: listen(connections), onHostEvent: listen(events),
    async requestHost(host, method, params) {
      calls.push([host, method, params]);
      if (host === 'old') throw Object.assign(new Error('old'), { code: 'unknown_method' });
      if (failed.has(host)) throw new Error('retry');
      if (method === 'usage.status') return { fromComputer: false, logs: [{ agentId: 'codex', rows: 2, locations: [] }],
        recordSince: host === 'a' ? 25 : null, unavailable: false };
      if (method === 'usage.total') return { total: host === 'a' ? 32 : 8, byAgent: {}, requests: 1, turns: 1, unpricedTokens: 0, cacheSaved: 0 };
      if (method === 'usage.externalQuotas') return { sources: [], cards: [], updatedAt: 1 };
      if (method === 'agents.list') return plans.get(host) ?? [];
      if (method !== 'usage.summary') return null;
      const gate = gates.get(host);
      const value = gate ? await gate.promise : host === 'a' ? 32 : 8;
      return { days: [{ day: params.dayStarts.indexOf(params.from), agentId: 'codex', input: value }],
        models: [], projects: [], clock: [], agents: ['codex'], pricesAsOf: '', sources: {}, first: params.from };
    },
  };
  const { YuyuUsageRoute } = load('yuyu/parity/YuyuUsageRoute.ets', {
    i18n: { getCalendar: () => ({ getFirstDayOfWeek: () => 1 }), getTimeZone: () => ({ getID: () => 'UTC' }) },
    ...model, ...limits, UsageFeed, UsageCalendar, usageLimitsLength, accountSession, initialAccountState: () => ({}),
    accountScopeKey: () => 'official', YuyuUsagePage: props => { child = props; },
  });
  const page = open(YuyuUsageRoute, { store, palette: {}, hostId: id });
  t.after(() => page.aboutToDisappear());
  const props = () => { textOn(page); return child; };
  props();
  const board = () => {
    const input = props().input;
    return model.usageBoard(input, child.initialHostId, '', Date.now());
  };
  const reconnect = host => { generations[host]++; for (const fn of connections) fn(host); };
  return { page, props, board, reconnect, store, events, connections, gates, accountSession, failed, calls };
}

test('usage shows good, failed, unsupported and offline computers independently', async t => {
  const f = route(t);
  await settle();
  assert.equal(f.board().today, 32);
  assert.deepEqual(f.board().issues.map(i => i.phase), ['failed', 'offline', 'unsupported']);
  assert.deepEqual(f.board().records, [{ hostId: 'a', name: 'A', logs: true, clear: true }]);
  assert.ok(!f.calls.some(([id]) => id === 'c'));
  assert.ok(f.props().input.failedHosts.includes('B'));
});

test('retry restores a reading without changing the global computer or offering unsupported actions', async t => {
  const f = route(t, 'b');
  await settle();
  assert.equal(f.board().stats, 'failed');
  f.failed.clear();
  f.props().onRefresh('b');
  await settle();
  assert.equal(f.board().today, 8);
  assert.equal(f.board().records[0].clear, false);
  f.props().onSelectHost('');
  await settle();
  assert.equal(f.board().today, 40);
  assert.equal(f.store.selectedHostId, 'b');
});

test('manual refresh keeps usage and limits visible until new readings arrive and retries failed computers', async t => {
  const plan = usedPercent => [{
    id: 'codex', name: 'Codex', state: 'ready', account: { kind: 'account', label: 'Plan', email: 'a@example.invalid' },
    limits: [{ window: 'five_hour', label: '5h', state: 'ok', usedPercent, observedAt: Date.now() }],
  }];
  const plans = new Map([['a', plan(40)]]);
  const f = route(t, '', plans);
  await settle();
  assert.equal(f.board().today, 32);
  assert.equal(f.board().accounts[0].limits[0].usedPercent, 40);
  assert.ok(f.props().input.failedHosts.includes('B'));

  const a = Promise.withResolvers(), b = Promise.withResolvers(), quota = Promise.withResolvers();
  f.gates.set('a', a);
  f.gates.set('b', b);
  plans.set('a', quota.promise);
  f.failed.clear();
  f.props().onRefresh('');
  assert.equal(f.board().today, 32);
  await settle();
  assert.equal(f.board().today, 32);
  assert.equal(f.board().accounts[0].limits[0].usedPercent, 40);

  a.resolve(48);
  b.resolve(8);
  quota.resolve(plan(65));
  await settle();
  assert.equal(f.board().today, 56);
  assert.equal(f.board().accounts[0].limits[0].usedPercent, 65);
  assert.ok(!f.props().input.failedHosts.includes('B'));
  assert.ok(!f.board().issues.some(issue => issue.name === 'B'));
});

test('manual refresh starts fresh when the account changes before the observer runs', async t => {
  const f = route(t, 'a');
  await settle();
  assert.equal(f.board().today, 32);
  const gate = Promise.withResolvers();
  f.gates.set('a', gate);
  f.accountSession.sessionGeneration++;
  f.props().onRefresh('a');
  assert.equal(f.board().today, 0);
  gate.resolve(17);
  await settle();
  assert.equal(f.board().today, 17);
});

test('a late usage response cannot replace another host, connection or signed-in owner', async t => {
  const f = route(t, 'a');
  f.failed.clear();
  await settle();
  for (const change of ['host', 'account', 'reconnect']) {
    const gate = Promise.withResolvers();
    f.gates.set('a', gate);
    f.props().onRefresh('a');
    await settle();
    f.gates.clear();
    if (change === 'host') f.props().onSelectHost('b');
    if (change === 'account') { f.accountSession.sessionGeneration++; f.page.account = {}; f.props(); }
    if (change === 'reconnect') f.reconnect('a');
    await settle();
    gate.resolve(750);
    await settle();
    assert.equal(f.board().today, change === 'host' ? 8 : 32);
    if (change === 'host') { f.props().onSelectHost('a'); await settle(); }
  }
});

test('usage forwards relevant events and closes readers, listeners and clocks on departure', async t => {
  const f = route(t, 'a');
  await settle();
  const before = f.calls.length;
  for (const fn of f.events) fn('a', { type: 'usage.changed', raw: { type: 'usage.changed' } });
  await settle();
  assert.ok(f.calls.length > before);
  const feed = f.page.feed;
  f.page.aboutToDisappear();
  assert.equal(feed.clock, undefined);
  assert.equal(f.events.size + f.connections.size, 0);
  const after = f.calls.length;
  f.reconnect('a');
  await settle();
  assert.equal(f.calls.length, after);
});

test('quota focus uses the exact reset window and never attributes another computer to this plan', async t => {
  const f = route(t);
  f.failed.clear();
  await settle();
  const end = Date.now() + 7200000;
  const focus = { account: 'sub', places: [{ hostId: 'a', agentId: 'codex' }],
    window: { window: 'five_hour', resetsAt: end } };
  f.props().onFocusChange(focus);
  await settle();
  const page = f.board().page;
  assert.deepEqual(page.range, { from: end - 18000000, to: end });
  assert.deepEqual(page.summary.days.map(day => day.parts.input), [32]);
  assert.equal(page.starts[0], page.range.from);
  assert.equal(page.starts.at(-1), end);
});

test('an old owner cannot publish a pending reply before the account observer runs', async t => {
  const f = route(t, 'a');
  const gate = Promise.withResolvers();
  f.gates.set('a', gate);
  await settle();
  f.accountSession.sessionGeneration++;
  const before = f.page.input;
  gate.resolve(800);
  await settle();
  assert.equal(f.page.input, before);
});

test('disconnect keeps the same owner’s usage, even through date and host changes, until unpaired', async t => {
  const f = route(t, 'a');
  f.failed.clear();
  await settle();
  const original = f.store.hostOnline;
  const gate = Promise.withResolvers();
  f.gates.set('a', gate);
  f.props().onRefresh('a');
  await settle();
  f.store.hostOnline = id => id !== 'a' && original(id);
  f.reconnect('a');
  gate.resolve(900);
  await settle();
  assert.equal(f.board().page?.cached, true);
  assert.equal(f.board().today, 32);
  assert.equal(f.board().issues[0].phase, 'offline');
  assert.equal(f.board().records.length, 0);
  f.props().onRangeChange({ kind: 'days', days: 7 });
  assert.equal(f.board().page.range.from, f.board().page.calendar.add(-6, f.board().page.today));
  f.props().onSelectHost('b');
  await settle();
  f.props().onSelectHost('a');
  assert.equal(f.board().today, 32);
  f.props().onSelectHost('');
  await settle();
  assert.equal(f.board().month, 40);
  f.store.hosts = f.store.hosts.filter(h => h.id !== 'a');
  f.page.syncHosts();
  f.store.hosts.push({ id: 'a', name: 'New' });
  f.page.syncHosts();
  f.props().onSelectHost('a');
  assert.equal(f.board().page, null);
});

test('cached readings cannot follow a signed-out owner or a replaced connection', async t => {
  const f = route(t, 'a');
  await settle();
  const gate = Promise.withResolvers();
  f.gates.set('a', gate);
  f.reconnect('a');
  await settle();
  assert.equal(f.board().today, 32);
  gate.resolve(10);
  await settle();
  assert.equal(f.board().today, 10);
  f.store.hostOnline = () => false;
  f.reconnect('a');
  assert.equal(f.board().today, 10);
  f.accountSession.sessionGeneration++;
  f.page.syncHosts();
  assert.equal(f.board().page, null);
});

test('opening filters reads today for the other online computers without loading their full reports', async t => {
  const f = route(t, 'a');
  f.failed.clear();
  await settle();
  assert.equal(f.board().hosts[0].value, '32');
  assert.equal(f.board().hosts[1].value, '—');
  f.props().onOpenFilters();
  f.props().onOpenFilters();
  await settle();
  assert.deepEqual(f.calls.filter(([host]) => host === 'b').map(call => call[1]), ['usage.total']);
  assert.deepEqual(f.board().hosts.map(h => h.value), ['32', '8', '—', '—']);
  assert.equal(f.board().allHostsValue, '40');
  assert.equal(f.board().today, 32);
  assert.equal(f.board().issues.length, 0);
  assert.equal(f.calls.some(([host]) => host === 'c'), false);
});
