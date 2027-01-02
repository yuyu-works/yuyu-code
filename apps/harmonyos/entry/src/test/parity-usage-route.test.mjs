import { usagePage } from './usage-page-fixture.mjs';
import { refreshModelProviderBalance, listProviderPresets } from '../main/ets/state/ProvidersProtocol.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { setCryptoPrimitives } from '@yuyu/kit';
import { DeviceCache } from '../main/ets/state/DeviceCache.ts';
import { usageExport } from '../main/ets/components/UsageExport.ts';
import { setImmediate as settle } from 'node:timers/promises';
import { all, controls, load, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as model from '../main/ets/yuyu/parity/YuyuUsageModel.ts';
import * as limits from '../main/ets/state/UsageLimitsFeed.ts';
import { UsageFeed } from '../main/ets/state/UsageFeed.ts';
import { UsageCalendar } from '../main/ets/state/UsageCalendar.ts';
import * as limitModel from '../main/ets/state/UsageLimitsModel.ts';
import * as limitFormat from '../main/ets/state/UsageLimitsFormat.ts';
import * as words from '../main/ets/yuyu/parity/YuyuUsageText.ts';
import { parseUsageStatus } from '../main/ets/state/UsageProtocol.ts';
import { HostCallError, HostRequestNotStarted, HostSessions, isUnsentHostRequest } from '../main/ets/state/HostSessions.ts';
import { isUnknownMethodError } from '../main/ets/yuyu/YuyuServerCopy.ts';
import { openApp } from './app-store.mjs';

function route(t, id = '', plans = new Map(), options = {}) {
  const calls = [], events = new Set(), connections = new Set();
  const accountSession = { sessionGeneration: 0, scope: 'official' };
  const generations = { a: 1, b: 1 };
  const gates = new Map(), failed = new Set(['b']);
  let child, reset;
  const toast = [], exports = [], modes = [], timers = new Map();
  const share = { run: async () => true };
  const listen = group => fn => { group.add(fn); return () => group.delete(fn); };
  const store = {
    hostProvidersByHost: {}, refreshHostProviders: async () => false,
    hosts: ['a', 'b', 'c', 'old'].map(id => ({ id, name: id.toUpperCase() })),
    hostOnline: id => id !== 'c', hostConnectionGeneration: id => generations[id] ?? 0, selectedHostId: 'b',
    workflowOwner: () => 'first', hostWriteGuard: () => () => true, planLimitDisplayMode: 'used',
    setPlanLimitDisplayMode(mode) { modes.push(mode); this.planLimitDisplayMode = mode; },
    spendUsageReset(host, agent, credit, request, feed) {
      return feed.spendReset(host, agent, credit, request);
    },
    onHostConnectionChange: listen(connections), onHostEvent: listen(events),
    async requestHost(host, method, params) {
      calls.push([host, method, params]);
      if (host === 'old') throw Object.assign(new Error('old'), { code: 'unknown_method' });
      if (failed.has(host)) throw new Error('retry');
      if (method === 'usage.status') return { fromComputer: true, logs: [{ agentId: 'codex', found: true, rows: 2, locations: [] }],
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
  Object.assign(store, options);
  const parts = {
    refreshModelProviderBalance, listProviderPresets, ...limitModel, ...limitFormat, ...words, isUnknownMethodError, HostCallError, HostRequestNotStarted, isUnsentHostRequest, parseUsageStatus,
    setTimeout(run, ms) { timers.set(run, ms); return run; }, clearTimeout(run) { timers.delete(run); },
    scaledFont: n => n, util: { generateRandomUUID: () => 'TEST-ID' },
    UsageLimitsResetSheet: props => { reset = props; },
    showAppToast: message => toast.push(message),
    shareUsage: async (context, file) => { exports.push([context, file]); return share.run(); },
    i18n: { getCalendar: () => ({ getFirstDayOfWeek: () => 1 }), getTimeZone: () => ({ getID: () => 'UTC' }) },
    ...model, ...limits, UsageFeed, UsageCalendar, accountSession, initialAccountState: () => ({}),
    accountScopeKey: () => accountSession.scope, YuyuUsagePage: props => { child = { ...props, input: props.readInput() }; },
  };
  Object.assign(parts, load('yuyu/parity/YuyuUsageActions.ets', parts));
  const { YuyuUsageRoute } = load('yuyu/parity/YuyuUsageRoute.ets', parts);
  const page = open(YuyuUsageRoute, { store, palette: {}, hostId: id,
    getUIContext: () => ({ getHostContext: () => 'context' }) });
  const openReset = () => {
    reset = undefined;
    props().onSpendReset(board().accounts[0]);
    textOn(page);
    assert.ok(reset, 'reset confirmation');
    return open(load('components/UsageLimitsResetSheet.ets', parts).UsageLimitsResetSheet, reset);
  };
  t.after(() => page.aboutToDisappear());
  const props = () => { textOn(page); return child; };
  props();
  const board = () => {
    const input = props().input;
    return model.usageBoard(input, child.initialHostId, '', Date.now());
  };
  const reconnect = host => { generations[host]++; for (const fn of connections) fn(host); };
  return { page, props, board, timers, reconnect, openReset, toast, exports, modes, share, store, events, connections, gates, accountSession, failed, calls };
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
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(2026, 11, 29, 12).getTime() });
  const f = route(t, 'a');
  await settle();
  const before = f.calls.length;
  for (const fn of f.events) fn('a', { type: 'usage.changed', raw: { type: 'usage.changed' } });
  await settle();
  assert.equal(f.calls.length, before);
  t.mock.timers.tick(15000);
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

test('today keeps the last reading until a zero is confirmed, including unselected computers', async t => {
  const f = route(t, 'a');
  f.failed.clear();
  await settle();
  const today = () => [f.board().hosts[0].value, f.board().allHostsValue];
  assert.deepEqual(today(), ['32', '32']);
  const zero = { total: 0, byAgent: {}, requests: 0, turns: 0, unpricedTokens: 0, cacheSaved: 0 };
  let unavailable = true;
  intercept(f, 'usage.total', () => zero);
  intercept(f, 'usage.status', () => ({ fromComputer: false, logs: [], unavailable }));
  f.props().onRefresh('a');
  f.props().onOpenFilters();
  await settle();
  assert.deepEqual(today(), ['32', '32']);
  assert.equal(f.board().hosts[1].value, '—');
  unavailable = undefined;
  f.props().onRefresh('a');
  await settle();
  assert.deepEqual(today(), ['32', '32']);
  unavailable = false;
  f.props().onRefresh('a');
  f.props().onOpenFilters();
  await settle();
  assert.deepEqual(today(), ['0', '0']);
  assert.equal(f.board().hosts[1].value, '0');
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

function plan(email = 'user@example.invalid', credit = 'credit') {
  return [{
    id: 'codex', name: 'Codex', state: 'ready', account: { kind: 'account', label: 'Plan', email },
    limits: [{ window: 'five_hour', label: '5h', state: 'ok', usedPercent: 40, observedAt: Date.now() }],
    resets: { count: 1, observedAt: Date.now(), each: [{ id: credit }] },
  }];
}

test('quota actions follow the place with expired credentials, including live status changes', async t => {
  const other = { ...plan()[0], id: 'codex~work', limits: [], limitsError: '401 private details' };
  const f = route(t, '', new Map([['a', plan()], ['b', [other]]]));
  const opened = [];
  f.page.onOpenAgent = (...args) => opened.push(args);
  await settle();
  f.failed.clear();
  f.props().onRefresh('');
  await settle();
  const [card] = f.board().accounts;
  assert.deepEqual(card.places.map(p => p.hostId), ['a', 'b']);
  const actions = () => model.usageAgentLinks(f.props().input, '', card.key);
  const [login] = actions();
  assert.equal(login?.kind, 'signIn');
  assert.doesNotMatch(JSON.stringify(f.props().input), /private details/);
  f.props().onOpenAgent(login);
  assert.deepEqual(opened, [['b', 'codex~work']]);
  const change = limitsError => {
    for (const handler of f.events) handler('b', { raw: { type: 'agent.status', status: { ...other, limitsError } } });
  };
  change('certificate expired');
  assert.deepEqual(actions(), []);
  f.props().onOpenAgent(login);
  assert.equal(opened.length, 1);
  change('verification required (403)');
  const [verify] = actions();
  assert.equal(verify?.kind, 'verify');
  f.props().onSelectHost('a');
  f.props().onOpenAgent(verify);
  assert.equal(opened.length, 1);
});

test('only a confirmed empty list opens agents, and a signed-in account without a reading is not empty', async t => {
  const plans = new Map();
  const f = route(t, 'a', plans);
  const opened = [];
  f.page.onOpenAgent = (...args) => opened.push(args);
  const empty = () => model.usageAgentLinks(f.props().input, 'a', '');
  await settle();
  const [link] = empty();
  assert.equal(link?.kind, 'agents');
  f.props().onOpenAgent(link);
  assert.deepEqual(opened, [['a', undefined]]);
  const signedIn = { ...plan()[0], id: 'unused', capabilities: { reports: true }, limits: [] };
  plans.set('a', [signedIn]);
  f.props().onRefresh('a');
  await settle();
  assert.deepEqual(empty(), []);
  f.props().onOpenAgent(link);
  assert.equal(opened.length, 1);
  assert.equal(f.board().accounts[0].state, 'notYet');
  assert.deepEqual(limits.reportedPlans('a', [{ ...signedIn, resets: undefined }]).cards, []);
  const { cards } = limits.reportedPlans('a', [signedIn, { ...signedIn, credentialExpired: true }]);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].state, 'notYet');
  assert.equal(cards[0].resets?.count, 1);
  assert.equal(cards[0].loginRequired, true);
  assert.equal(cards[0].subscription, undefined);
});

test('an unused expired account and a provider requiring verification open their own agents', async t => {
  const f = route(t, 'a', new Map([['a', [
    { id: 'claude', state: 'ready', name: 'Claude', credentialExpired: true },
    { id: 'opencode~one', state: 'ready', name: 'OC', providers: [
      { id: 'model', name: 'Model', usage: { state: 'error', limits: [], balances: [], observedAt: 1, error: 'verify account' } },
    ] },
  ]]]));
  const opened = [];
  f.page.onOpenAgent = (...args) => opened.push(args);
  await settle();
  const links = f.board().accounts.flatMap(card => model.usageAgentLinks(f.props().input, 'a', card.key));
  assert.deepEqual(links.map(l => l.kind), ['signIn', 'verify']);
  for (const link of links) f.props().onOpenAgent(link);
  assert.deepEqual(opened, [['a', 'claude'], ['a', 'opencode~one']]);
  f.accountSession.sessionGeneration++;
  f.props().onOpenAgent(links[0]);
  assert.equal(opened.length, 2);
});

function intercept(f, method, run) {
  const request = f.store.requestHost.bind(f.store);
  f.store.requestHost = async (host, name, params, start, valid) => {
    if (name !== method) return request(host, name, params, start, valid);
    f.calls.push([host, name, params]);
    return run(valid);
  };
}

const writes = f => f.calls.filter(([, name]) =>
  ['agents.spendReset', 'usage.reimport', 'usage.clearRecord'].includes(name));

test('reset confirms the original credit, debounces, refreshes and never retries an uncertain reply itself', async t => {
  const f = route(t, 'a', new Map([['a', plan()]]));
  await settle();
  const gate = Promise.withResolvers();
  intercept(f, 'agents.spendReset', () => gate.promise);
  const sheet = f.openReset();
  assert.equal(writes(f).length, 0);
  const pending = sheet.confirm();
  await sheet.confirm();
  await settle();
  assert.deepEqual(writes(f), [['a', 'agents.spendReset',
    { agentId: 'codex', creditId: 'credit', requestId: 'test-id' }]]);
  gate.reject(new Error('timeout'));
  await pending;
  assert.match(sheet.failure, /confirm the reset/);
  await settle();
  assert.equal(writes(f).length, 1);
  assert.equal(f.toast.length, 0);
  const before = f.calls.length;
  intercept(f, 'agents.spendReset', () => ({ code: 'reset' }));
  await sheet.confirm();
  assert.equal(writes(f).length, 2);
  assert.deepEqual(writes(f)[0], writes(f)[1]);
  assert.ok(f.calls.slice(before).some(([, method]) => method === 'agents.refreshLimits'));
  assert.match(f.toast.at(-1), /Reset applied/);
});

test('reset handles a declined credit and rechecks the account, credit and connection on the final list', async t => {
  for (const change of ['owner', 'connection', 'unpaired', 'account', 'credit', 'refused', 'leave']) {
    const plans = new Map([['a', plan()]]);
    const f = route(t, 'a', plans);
    await settle();
    const sheet = f.openReset();
    const gate = Promise.withResolvers();
    plans.set('a', gate.promise);
    intercept(f, 'agents.spendReset', () => ({ code: 'no_credit' }));
    const pending = sheet.confirm();
    await settle();
    if (change === 'owner') f.accountSession.sessionGeneration++;
    if (change === 'connection') f.reconnect('a');
    if (change === 'unpaired') f.store.hosts = [];
    if (change === 'leave') f.page.aboutToDisappear();
    gate.resolve(change === 'account' ? plan('changed@example.invalid') :
      change === 'credit' ? plan(undefined, 'changed') : plan());
    await pending;
    assert.equal(writes(f).length, change === 'refused' ? 1 : 0, change);
    if (change === 'refused') assert.match(sheet.failure, /no longer available/);
    assert.ok(!f.toast.includes('Reset applied.'));
  }
});

function press(page, label) {
  const control = controls(page).find(item => item.label === label);
  assert.ok(control, label + ' in ' + textOn(page));
  control.press();
  return control;
}

function confirmRecords(f, action) {
  f.props().onOpenRecords('a', action);
  if (action === 'logs') {
    assert.match(textOn(f.page), /codex.*2 requests/is);
    press(f.page, 'Re-import…');
    assert.match(textOn(f.page), /Re-import codex/i);
  } else {
    assert.match(textOn(f.page), /record on A\?/);
  }
  assert.equal(writes(f).length, 0);
  return press(f.page, action === 'logs' ? 'Re-import' : 'Clear record');
}

for (const [action, method] of [['logs', 'usage.reimport'], ['clear', 'usage.clearRecord']]) {
  test(action + ' requires confirmation, acts once on the displayed computer and reloads its local feed', async t => {
    const f = route(t, 'a');
    await settle();
    const gate = Promise.withResolvers();
    intercept(f, method, () => gate.promise);
    const again = confirmRecords(f, action);
    again.press();
    await settle();
    assert.deepEqual(writes(f), [['a', method, action === 'logs' ? { agentId: 'codex' } : null]]);
    const start = f.calls.length;
    gate.resolve(null);
    await settle();
    assert.match(f.toast.at(-1), action === 'logs' ? /Re-importing/ : /Cleared/);
    assert.ok(f.calls.slice(start).some(([, name]) => name === 'usage.summary'));
  });

  test(action + ' rejects a change during confirmation, including a record or log that has gone away', async t => {
    for (const change of ['owner', 'reconnect', 'offline', 'gone', 'leave']) {
      const f = route(t, 'a');
      await settle();
      const gate = Promise.withResolvers();
      intercept(f, 'usage.status', () => gate.promise);
      confirmRecords(f, action);
      if (change === 'owner') f.accountSession.sessionGeneration++;
      if (change === 'reconnect') f.reconnect('a');
      if (change === 'offline') f.store.hostOnline = () => false;
      if (change === 'leave') f.page.aboutToDisappear();
      gate.resolve({ fromComputer: true, unavailable: false, recordSince: change === 'gone' ? 42 : 25,
        logs: change === 'gone' ? [] : [{ agentId: 'codex', found: true, rows: 2, locations: [] }] });
      await settle();
      assert.equal(writes(f).length, 0, change);
    }
  });

  test(action + ' distinguishes a refusal from a lost receipt and never submits on refresh', async t => {
    for (const unknown of [false, true]) {
      const f = route(t, 'a');
      await settle();
      intercept(f, method, () => { throw unknown ? new Error('timeout') : new HostCallError('forbidden', 'denied'); });
      confirmRecords(f, action);
      await settle();
      assert.match(f.toast.at(-1), unknown ? /confirm whether/ : action === 'logs' ? /re-import logs/ : /clear usage/);
      f.props().onRefresh('a');
      await settle();
      assert.equal(writes(f).length, 1);
    }
  });
}

test('export shares the filtered file once, including offline, and reports only current failures', async t => {
  const f = route(t, 'a');
  await settle();
  f.store.hostOnline = () => false;
  f.reconnect('a');
  const file = { text: 'filtered', name: 'usage.json' };
  const gate = Promise.withResolvers();
  f.share.run = () => gate.promise;
  f.props().onExport(file);
  f.props().onExport(file);
  assert.equal(f.props().exporting, true);
  assert.deepEqual(f.exports, [['context', file]]);
  gate.resolve(true);
  await settle();
  assert.equal(f.props().exporting, false);
  assert.equal(f.toast.length, 0);
  f.share.run = async () => false;
  f.props().onExport(file);
  await settle();
  assert.match(f.toast.pop(), /File not shared/);
  f.share.run = async () => { throw new Error('disk'); };
  f.props().onExport(file);
  await settle();
  assert.match(f.toast.pop(), /export usage/);
  f.props().onExport(file);
  f.accountSession.sessionGeneration++;
  await settle();
  assert.equal(f.toast.length, 0);
});

test('display mode is saved once per change, reports a failure and rejects stale owners', async t => {
  const f = route(t, 'a');
  await settle();
  const props = f.props();
  props.onDisplayModeChange('left');
  props.onDisplayModeChange('left');
  assert.deepEqual(f.modes, ['left']);
  f.store.setPlanLimitDisplayMode = () => { throw new Error('disk'); };
  props.onDisplayModeChange('used');
  assert.match(f.toast.pop(), /save/);
  f.accountSession.sessionGeneration++;
  props.onDisplayModeChange('used');
  assert.equal(f.toast.length, 0);
});

test('only a saved display preference reaches the usage page and cards', async t => {
  for (const failure of ['write', 'flush', 'none']) {
    const f = route(t, 'a');
    const disk = new Map([['planLimitDisplayMode', 'left']]);
    const gate = Promise.withResolvers();
    let writes = 0, redraws = 0;
    const prefs = load('state/AppearancePrefs.ets', { preferences: { getPreferencesSync: () => ({
      hasSync: key => disk.has(key), getSync: (key, fallback) => disk.get(key) ?? fallback,
      putSync(key, value) {
        if (failure === 'write') throw new Error('full');
        writes++;
        disk.set(key, value);
      },
      async flush() { await gate.promise; if (failure === 'flush') throw new Error('full'); },
    }) } });
    prefs.initializeAppearancePrefs({});
    const { store } = openApp(new Map(), { ...prefs, ...words, showAppToast: message => f.toast.push(message) });
    store.planLimitDisplayMode = prefs.loadAppearancePrefs().planLimitDisplayMode;
    store.onSessionCardChange = () => { redraws++; };
    Object.defineProperty(f.store, 'planLimitDisplayMode', { get: () => store.planLimitDisplayMode });
    f.store.setPlanLimitDisplayMode = store.setPlanLimitDisplayMode.bind(store);
    const change = f.props().onDisplayModeChange;
    change('used');
    change('used');
    assert.equal(store.planLimitDisplayMode, 'left');
    assert.equal(redraws, 0);
    assert.equal(writes, failure === 'write' ? 0 : 1);
    gate.resolve();
    await settle();
    const saved = failure === 'none';
    assert.equal(f.store.planLimitDisplayMode, saved ? 'used' : 'left');
    assert.equal(prefs.loadAppearancePrefs().planLimitDisplayMode, f.store.planLimitDisplayMode);
    assert.equal(redraws, saved ? 1 : 0);
    assert.deepEqual(f.toast, saved ? [] : [words.usageWords('en').saveFailed]);
  }
});

test('the store dispatches confirmed usage changes only once and rechecks the target in the send queue', async t => {
  for (const [action, method] of [['reset', 'agents.spendReset'], ['logs', 'usage.reimport'], ['clear', 'usage.clearRecord']]) {
    const f = route(t, 'a', new Map([['a', plan()]]));
    await settle();
    const { store } = openApp();
    const queue = [], gate = Promise.withResolvers();
    store.clients.set('a', {
      wire: { request: (name, params) => ({ id: 1, method: name, params }) },
      call: async (request, _, valid, mode) => {
        queue.push({ request, valid, mode });
        return gate.promise;
      },
    });
    store.hostOnline = f.store.hostOnline;
    f.store.spendUsageReset = store.spendUsageReset.bind(store);
    const read = f.store.requestHost.bind(f.store);
    f.store.requestHost = (...args) => args[1] === method ? store.requestHost(...args) : read(...args);
    if (action === 'reset') void f.openReset().confirm();
    else confirmRecords(f, action);
    await settle();
    assert.equal(queue.length, 1, action);
    assert.equal(queue[0].mode, 'noReplay', action);
    assert.equal(queue[0].valid(), true);
    if (action === 'reset') f.page.input.limits.cards.length = 0;
    else if (action === 'logs') f.page.input.usage.hosts[0].status.logs.length = 0;
    else f.page.input.usage.hosts[0].status.recordSince++;
    assert.equal(queue[0].valid(), false, action);
    gate.reject(new Error('offline'));
    await settle();
  }
});

test('a new storage owner or account scope invalidates cached readings and queued confirmations immediately', async t => {
  for (const change of ['storage', 'scope']) {
    const f = route(t, 'a', new Map([['a', plan()]]));
    await settle();
    const sheet = f.openReset();
    const gate = Promise.withResolvers();
    intercept(f, 'agents.list', () => gate.promise);
    const pending = sheet.confirm();
    if (change === 'storage') f.store.workflowOwner = () => 'second';
    else f.accountSession.scope = 'other';
    gate.resolve(plan());
    await pending;
    assert.equal(writes(f).length, 0, change);
    f.store.hostOnline = () => false;
    f.page.syncHosts();
    assert.equal(f.board().page, null);
  }
});

test('each usage sheet handles only its own dismissal and cancel callbacks', async t => {
  const f = route(t, 'a', new Map([['a', plan()]]));
  await settle();
  const options = () => all(f.page, 'Stack').find(stack => stack.bindSheet).bindSheet[2];
  const reset = f.openReset();
  const oldReset = options();
  reset.onCancel();
  f.props().onOpenRecords('a', 'logs');
  const oldLogs = options();
  const close = press(f.page, 'Close');
  f.props().onOpenRecords('a', 'clear');
  const current = options();
  const id = f.page.target.id;
  let dismissed = 0;
  const action = { dismiss() { dismissed++; } };
  oldReset.onWillDismiss(action);
  oldLogs.onDisappear();
  oldReset.onDisappear();
  reset.onCancel();
  close.press();
  assert.equal(dismissed, 0);
  assert.equal(f.page.target?.id, id);
  assert.match(textOn(f.page), /record on A/);
  current.onWillDismiss(action);
  assert.equal(dismissed, 1);
  current.onDisappear();
  assert.equal(f.page.target, null);
  assert.deepEqual(writes(f), []);
});

test('usage confirmations stay with the same unlocked session through the last send check', async t => {
  for (const action of ['reset', 'logs', 'clear']) {
    for (const change of ['locked', 'unlocked', 'client', 'owner', 'queue']) {
      const f = route(t, 'a', new Map([['a', plan()]]));
      await settle();
      const securityLock = { lockCount: 0, isLocked: false };
      const accountSession = { sessionGeneration: 1, state: { status: 'signedIn', reading: { account: { id: 'one' } } } };
      const { store } = openApp(new Map(), { securityLock, accountSession });
      store.hostOnline = () => true;
      store.clients.set('a', {});
      f.store.hostWriteGuard = id => store.hostWriteGuard(id);
      const gate = Promise.withResolvers();
      const checking = action === 'reset' ? 'agents.list' : 'usage.status';
      const current = await f.store.requestHost('a', checking);
      intercept(f, checking, () => gate.promise);
      let sent = false;
      const method = { reset: 'agents.spendReset', logs: 'usage.reimport', clear: 'usage.clearRecord' }[action];
      intercept(f, method, valid => {
        if (change === 'queue') securityLock.lockCount++;
        sent = valid();
        return null;
      });
      if (action === 'reset') void f.openReset().confirm();
      else confirmRecords(f, action);
      if (change === 'locked') securityLock.isLocked = true;
      if (change === 'unlocked') securityLock.lockCount++;
      if (change === 'client') store.clients.set('a', {});
      if (change === 'owner') accountSession.state.reading.account.id = 'two';
      gate.resolve(current);
      await settle();
      assert.equal(sent, false, action + ' ' + change);
      assert.equal(writes(f).length, change === 'queue' ? 1 : 0, action + ' ' + change);
    }
  }
});

test('a reset rechecks the plan account id even when its email and credit look the same', async t => {
  for (const email of ['user@example.invalid', null]) {
    const initial = plan(email);
    initial[0].account.id = 'personal';
    const plans = new Map([['a', initial]]);
    const f = route(t, 'a', plans);
    await settle();
    const sheet = f.openReset();
    const next = plan(email);
    next[0].account.id = 'work';
    plans.set('a', next);
    await sheet.confirm();
    assert.deepEqual(writes(f), []);
    assert.match(sheet.failure, /no longer available/);
  }
});

function logReading(f, host, status, fromComputer) {
  for (const event of f.events) event(host, { raw: { type: 'usage.status', status: { ...status, fromComputer } } });
}

async function refreshSummary(t, f, fail = false) {
  const summary = Promise.withResolvers();
  f.gates.set('a', summary);
  for (const event of f.events) event('a', { raw: { type: 'usage.changed' } });
  t.mock.timers.tick(15000);
  await settle();
  if (fail) summary.reject(new Error('summary failed'));
  else summary.resolve(32);
  await settle();
  f.gates.delete('a');
  assert.equal(f.page.input.usage.hosts[0].error, fail ? 'summary failed' : null);
}

test('re-import requires a fresh tap after summary recovery despite a late status reply', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(2026, 11, 29, 12).getTime() });
  const f = route(t, 'a');
  await settle();
  const status = await f.store.requestHost('a', 'usage.status');
  const gate = Promise.withResolvers();
  let reads = 0;
  intercept(f, 'usage.status', () => ++reads === 1 ? gate.promise : status);
  const old = confirmRecords(f, 'logs');
  assert.equal(reads, 1);
  await refreshSummary(t, f, true);
  const available = controls(f.page).map(item => item.label);
  await refreshSummary(t, f);
  gate.resolve(status);
  await settle();
  assert.deepEqual(writes(f), []);
  assert.ok(available.includes('Cancel') && !available.includes('Re-import'));
  assert.match(textOn(f.page), /Re-import codex/);
  old.press();
  await settle();
  assert.equal(reads, 1);
  assert.deepEqual(writes(f), []);
  press(f.page, 'Re-import');
  await settle();
  assert.deepEqual(writes(f), [['a', 'usage.reimport', { agentId: 'codex' }]]);
});

test('re-import accepts a late status reply once when the summary refresh succeeds', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(2026, 11, 29, 12).getTime() });
  const f = route(t, 'a');
  await settle();
  const status = await f.store.requestHost('a', 'usage.status');
  const gate = Promise.withResolvers();
  intercept(f, 'usage.status', () => gate.promise);
  confirmRecords(f, 'logs');
  await refreshSummary(t, f);
  assert.deepEqual(writes(f), []);
  gate.resolve(status);
  await settle();
  assert.deepEqual(writes(f), [['a', 'usage.reimport', { agentId: 'codex' }]]);
  assert.match(f.toast.at(-1), /Re-importing/);
});

test('re-import queued before a failed summary stays invalid after recovery', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(2026, 11, 29, 12).getTime() });
  const f = route(t, 'a');
  await settle();
  const gate = Promise.withResolvers();
  let canSend;
  intercept(f, 'usage.reimport', valid => {
    canSend = valid;
    return gate.promise;
  });
  confirmRecords(f, 'logs');
  await settle();
  assert.equal(canSend(false, false), true);
  await refreshSummary(t, f, true);
  await refreshSummary(t, f);
  assert.equal(canSend(false, true), false);
  gate.reject(new HostRequestNotStarted('offline'));
  await settle();
  assert.match(textOn(f.page), /Re-import codex/);
  press(f.page, 'Cancel');
  assert.doesNotMatch(textOn(f.page), /Re-import codex/);
});

test('a failed summary cancels the final status read but preserves an in-flight re-import receipt', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(2026, 11, 29, 12).getTime() });
  for (const method of ['usage.status', 'usage.reimport']) {
    const f = route(t, 'a');
    await settle();
    const { sent, canceled, reply } = delayReceipt(t, f, method);
    confirmRecords(f, 'logs');
    await settle();
    assert.equal(sent.length, 1);
    await refreshSummary(t, f, true);
    if (method === 'usage.status') {
      assert.deepEqual(canceled, [sent[0].request.id]);
      assert.equal(f.timers.size, 0);
      press(f.page, 'Cancel');
      reply();
      await settle();
      assert.deepEqual(writes(f), []);
      assert.deepEqual(f.toast, []);
    } else {
      assert.deepEqual(canceled, []);
      assert.equal(f.page.busy, true);
      reply();
      await settle();
      assert.match(f.toast.at(-1), /Re-importing/);
      assert.equal(sent.length, 1);
    }
  }
});

test('re-import keeps the selected log through a failed summary refresh and reordered rows', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(2026, 11, 29, 12).getTime() });
  const f = route(t, 'a');
  await settle();
  const status = await f.store.requestHost('a', 'usage.status');
  const other = { ...status.logs[0], agentId: 'other' };
  logReading(f, 'a', { ...status, logs: [...status.logs, other] }, true);
  f.props().onOpenRecords('a', 'logs');
  press(f.page, 'Re-import…');
  assert.match(textOn(f.page), /Re-import codex/);
  logReading(f, 'a', { ...status, logs: [{ ...other, rows: 7 }, { ...status.logs[0], syncedAt: 50 }] }, true);
  assert.match(textOn(f.page), /Re-import codex/);
  f.failed.add('a');
  for (const event of f.events) event('a', { raw: { type: 'usage.changed' } });
  t.mock.timers.tick(15000);
  await settle();
  assert.match(textOn(f.page), /Re-import codex/);
  f.failed.clear();
  f.props().onRefresh('a');
  await settle();
  assert.deepEqual(writes(f), []);
  press(f.page, 'Re-import');
  await settle();
  assert.deepEqual(writes(f), [['a', 'usage.reimport', { agentId: 'codex' }]]);
});

test('re-import keeps Cancel when the log list empties or the selected history changes', async t => {
  for (const change of ['empty', 'rows', 'location']) {
    const f = route(t, 'a');
    await settle();
    const status = await f.store.requestHost('a', 'usage.status');
    f.props().onOpenRecords('a', 'logs');
    press(f.page, 'Re-import…');
    const confirm = controls(f.page).find(item => item.label === 'Re-import');
    assert.ok(confirm);
    if (change === 'empty') status.logs = [];
    if (change === 'rows') status.logs[0].rows++;
    if (change === 'location') status.logs[0].locations = ['/other'];
    logReading(f, 'a', status, true);
    assert.match(textOn(f.page), /Re-import codex/, change);
    assert.ok(!controls(f.page).some(item => item.label === 'Re-import'), change);
    confirm.press();
    await settle();
    press(f.page, 'Cancel');
    assert.doesNotMatch(textOn(f.page), /Re-import codex/);
    assert.deepEqual(writes(f), [], change);
    if (change === 'empty') continue;
    intercept(f, 'usage.status', () => status);
    press(f.page, 'Re-import…');
    confirm.press();
    await settle();
    assert.deepEqual(writes(f), [], change);
    press(f.page, 'Re-import');
    await settle();
    assert.deepEqual(writes(f), [['a', 'usage.reimport', { agentId: 'codex' }]], change);
  }
});

test('re-import cannot reuse a canceled confirmation for another log', async t => {
  const f = route(t, 'a');
  await settle();
  const status = await f.store.requestHost('a', 'usage.status');
  status.logs.push({ ...status.logs[0], agentId: 'other' });
  intercept(f, 'usage.status', () => status);
  logReading(f, 'a', status, true);
  f.props().onOpenRecords('a', 'logs');
  press(f.page, 'Re-import…');
  const old = controls(f.page).find(item => item.label === 'Re-import');
  press(f.page, 'Cancel');
  status.logs.reverse();
  logReading(f, 'a', status, true);
  press(f.page, 'Re-import…');
  assert.match(textOn(f.page), /Re-import other/);
  old.press();
  await settle();
  assert.deepEqual(writes(f), []);
  press(f.page, 'Re-import');
  await settle();
  assert.deepEqual(writes(f), [['a', 'usage.reimport', { agentId: 'other' }]]);
});

test('log reading belongs to one computer and turning it off retires only its import confirmation', async t => {
  const f = route(t);
  f.failed.clear();
  f.props().onRefresh('');
  await settle();
  const a = await f.store.requestHost('a', 'usage.status');
  const b = await f.store.requestHost('b', 'usage.status');
  f.props().onOpenRecords('a', 'logs');
  press(f.page, 'Re-import…');
  const old = controls(f.page).find(item => item.label === 'Re-import');
  assert.ok(old);
  logReading(f, 'b', b, false);
  assert.equal(f.page.sheetOpen, true);
  logReading(f, 'b', b, true);
  logReading(f, 'a', a, false);
  assert.equal(f.page.sheetOpen, false);
  assert.deepEqual(f.board().records, [
    { hostId: 'a', name: 'A', logs: false, clear: true },
    { hostId: 'b', name: 'B', logs: true, clear: false },
  ]);
  f.props().onOpenRecords('a', 'logs');
  assert.equal(f.page.sheetOpen, false);
  logReading(f, 'a', a, true);
  old.press();
  await settle();
  assert.deepEqual(writes(f), []);
  logReading(f, 'a', a, false);
  intercept(f, 'usage.status', () => ({ ...a, fromComputer: false }));
  confirmRecords(f, 'clear');
  await settle();
  assert.deepEqual(writes(f), [['a', 'usage.clearRecord', null]]);
});

test('re-import requires log reading at the final status check and until dispatch', async t => {
  for (const stage of ['read', 'queued']) {
    const f = route(t, 'a');
    await settle();
    const status = await f.store.requestHost('a', 'usage.status');
    const gate = Promise.withResolvers();
    intercept(f, 'usage.status', () => gate.promise);
    const checks = [];
    intercept(f, 'usage.reimport', valid => {
      checks.push(valid());
      logReading(f, 'a', status, false);
      checks.push(f.page.sheetOpen, valid());
      logReading(f, 'a', status, true);
      checks.push(valid());
      return null;
    });
    confirmRecords(f, 'logs');
    gate.resolve({ ...status, fromComputer: stage !== 'read' });
    await settle();
    assert.equal(writes(f).length, stage === 'read' ? 0 : 1, stage);
    assert.deepEqual(checks, stage === 'read' ? [] : [true, false, false, false], stage);
    assert.equal(f.page.sheetOpen, false);
    if (stage === 'read') assert.equal(f.board().records[0].logs, false);
  }
});

test('re-import follows the chosen log locations and history through a status refresh', async t => {
  for (const change of ['location', 'history', 'scanning', 'queued']) {
    const f = route(t, 'a');
    await settle();
    const status = await f.store.requestHost('a', 'usage.status');
    intercept(f, 'usage.status', () => {
      if (change === 'location') status.logs[0].locations = ['/new'];
      if (change === 'history') status.logs[0].first = 1234;
      if (change === 'scanning') status.scanning = { files: 1, bytes: 8, doneFiles: 0, doneBytes: 0 };
      return status;
    });
    let sent = false;
    intercept(f, 'usage.reimport', valid => {
      if (change === 'queued') f.page.input.usage.hosts[0].status.logs[0].locations = ['/new'];
      sent = valid();
      return null;
    });
    confirmRecords(f, 'logs');
    await settle();
    assert.equal(sent, false, change);
    assert.equal(writes(f).length, change === 'queued' ? 1 : 0, change);
  }
});

test('clear, import and reset confirmations describe the computer, full scope and finality', async t => {
  for (const language of ['en', 'zh-CN']) {
    const f = route(t, 'a', new Map([['a', plan()]]));
    await settle();
    f.page.language = language;
    const zh = language === 'zh-CN';
    const permanent = zh ? /无法撤销/ : /can.t be undone/i;
    f.props().onOpenRecords('a', 'clear');
    const clear = textOn(f.page);
    assert.match(clear, zh ? /A.*所有日期.*所有智能体.*保留/ : /on A.*all dates.*all agents.*stay/i);
    assert.match(clear, permanent);
    press(f.page, zh ? '取消' : 'Cancel');
    f.props().onOpenRecords('a', 'logs');
    press(f.page, zh ? '重新导入…' : 'Re-import…');
    const logs = textOn(f.page);
    assert.match(logs, zh ? /Codex.*A.*所有日期.*共用.*原始日志/ : /codex.*on A.*all dates.*shar.*source logs/i);
    assert.match(logs, permanent);
    press(f.page, zh ? '关闭' : 'Close');
    const reset = textOn(f.openReset());
    assert.match(reset, /Codex · user@example.invalid · A/);
    assert.match(reset, permanent);
    assert.deepEqual(writes(f), []);
  }
});

test('older computers are identified at the final read and at each usage action', async t => {
  for (const [action, method] of [['reset', 'agents.spendReset'], ['logs', 'usage.reimport'], ['clear', 'usage.clearRecord']]) {
    const read = action === 'reset' ? 'agents.list' : 'usage.status';
    for (const failed of [read, method]) {
      const f = route(t, 'a', new Map([['a', plan()]]));
      await settle();
      intercept(f, failed, () => { throw new HostCallError(failed === read ? 'unknown_method' : 'method_not_found', 'old'); });
      if (action === 'reset') {
        const sheet = f.openReset();
        await sheet.confirm();
        assert.equal(sheet.failure, words.usageWords('en').unsupported);
      } else {
        confirmRecords(f, action);
        await settle();
        assert.equal(f.toast.at(-1), words.usageWords('en').unsupported);
      }
      assert.equal(writes(f).length, failed === read ? 0 : 1);
    }
  }
});

test('a reply with an unknown outcome does not say that a reset was unused or a record was unchanged', async t => {
  for (const [action, method] of [['reset', 'agents.spendReset'], ['logs', 'usage.reimport'], ['clear', 'usage.clearRecord']]) {
    for (const reply of ['unrecognized', 'internal']) {
      const f = route(t, 'a', new Map([['a', plan()]]));
      await settle();
      intercept(f, method, () => {
        if (reply === 'internal') throw new HostCallError('internal', 'read failed');
        return { code: 'new_outcome' };
      });
      if (action === 'reset') {
        const sheet = f.openReset();
        await sheet.confirm();
        assert.match(sheet.failure, /confirm the reset.*same request/i);
        assert.equal(f.toast.length, 0);
      } else {
        confirmRecords(f, action);
        await settle();
        assert.match(f.toast.at(-1), /confirm whether/);
      }
      assert.equal(writes(f).length, 1);
    }
  }
});

test('a failed final read or a canceled queue entry is distinct from a lost receipt', async t => {
  for (const action of ['reset', 'clear', 'logs']) {
    const f = route(t, 'a', new Map([['a', plan()]]));
    await settle();
    if (action === 'reset') {
      intercept(f, 'agents.list', () => { throw new Error('timeout'); });
      const sheet = f.openReset();
      await sheet.confirm();
      assert.match(sheet.failure, /not sent/i);
      assert.deepEqual(writes(f), []);
    } else {
      intercept(f, action === 'clear' ? 'usage.clearRecord' : 'usage.reimport',
        () => { throw new HostRequestNotStarted('Request timed out'); });
      confirmRecords(f, action);
      await settle();
      assert.equal(f.toast.at(-1), action === 'clear' ? words.usageWords('en').clearFailed : words.usageWords('en').importFailed);
    }
  }
});

// The client still owns cancellation, including dropping a response that arrives after cancellation.
function delayReceipt(t, f, method) {
  const sent = [], canceled = [];
  const { store } = openApp();
  const client = new HostSessions('a', 'A', async (raw, _, __, valid, mode) => {
    if (valid()) sent.push({ request: JSON.parse(raw), mode });
  }, () => {}, id => canceled.push(id));
  t.after(() => client.close());
  store.clients.set('a', client);
  store.hostOnline = () => true;
  const read = f.store.requestHost.bind(f.store);
  f.store.requestHost = (...args) => args[1] === method ? store.requestHost(...args) : read(...args);
  const reply = () => client.receive({ type: 'response', id: sent[0].request.id,
    result: method === 'agents.spendReset' ? { code: 'reset' } : null });
  return { sent, canceled, reply };
}

for (const [action, method] of [['reset', 'agents.spendReset'], ['logs', 'usage.reimport'], ['clear', 'usage.clearRecord']]) {
  test(action + ' releases a missing receipt and ignores late success without replaying', async t => {
    for (const event of ['timeout', 'disconnect', 'owner']) {
      const f = route(t, 'a', new Map([['a', plan()]]));
      await settle();
      const { sent, canceled, reply } = delayReceipt(t, f, method);
      const reset = action === 'reset' ? f.openReset() : undefined;
      if (reset) void reset.confirm();
      else confirmRecords(f, action);
      await settle();
      assert.equal(sent.length, 1);
      assert.equal(sent[0].mode, 'noReplay');
      if (event === 'timeout') {
        assert.equal(f.timers.size, 1);
        const [expire, ms] = [...f.timers][0];
        assert.ok(ms > 0 && Number.isFinite(ms));
        expire();
      } else {
        if (event === 'owner') f.accountSession.sessionGeneration++;
        f.reconnect('a');
      }
      await settle();
      assert.deepEqual(canceled, [sent[0].request.id]);
      assert.equal(f.page.busy, false);
      assert.equal(f.timers.size, 0);
      if (event === 'owner') assert.deepEqual(f.toast, []);
      else if (reset && event === 'timeout') assert.match(reset.failure, /confirm the reset/);
      else assert.match(f.toast.at(-1), /confirm/);
      const shown = f.toast.slice();
      reply();
      f.props().onRefresh('a');
      await settle();
      assert.deepEqual(f.toast, shown);
      assert.equal(sent.length, 1);
    }
  });
}

test('a final read that never returns releases the confirmation without writing', async t => {
  for (const action of ['clear', 'reset']) {
    const f = route(t, 'a', new Map([['a', plan()]]));
    await settle();
    const { canceled } = delayReceipt(t, f, action === 'clear' ? 'usage.status' : 'agents.list');
    if (action === 'reset') void f.openReset().confirm();
    else confirmRecords(f, action);
    await settle();
    assert.equal(f.timers.size, 1);
    [...f.timers.keys()][0]();
    await settle();
    assert.equal(f.timers.size, 0);
    assert.equal(canceled.length, 1);
    assert.equal(f.page.busy, false);
    assert.deepEqual(writes(f), []);
  }
});

test('a failed credit reading cannot authorize a reset with the previous list', async t => {
  for (const change of ['failed', 'sign-in-expired', 'queued']) {
    const plans = new Map([['a', plan()]]);
    const f = route(t, 'a', plans);
    await settle();
    const sheet = f.openReset();
    const next = plan();
    if (change !== 'queued') next[0].resetsError = change;
    plans.set('a', next);
    let sent = false;
    intercept(f, 'agents.spendReset', valid => {
      if (change === 'queued') f.page.input.limits.cards[0].resets.error = 'failed';
      sent = valid();
      if (!sent) throw new HostRequestNotStarted('offline');
      return { code: 'reset' };
    });
    await sheet.confirm();
    assert.equal(sent, false, change);
    assert.equal(writes(f).length, change === 'queued' ? 1 : 0, change);
    assert.match(sheet.failure, /not sent/i);
  }
});

test('re-import reports a scan error even when the computer accepted the request', async t => {
  const f = route(t, 'a');
  await settle();
  const status = await f.store.requestHost('a', 'usage.status');
  intercept(f, 'usage.reimport', () => {
    status.logs[0].found = null;
    status.logs[0].error = 'unreadable log';
    intercept(f, 'usage.status', () => status);
    return null;
  });
  confirmRecords(f, 'logs');
  await settle();
  assert.equal(writes(f).length, 1);
  assert.match(f.toast.at(-1), /not all logs could be read.*records may have changed/i);
  assert.doesNotMatch(f.toast.at(-1), /unreadable log/);
});

test('usage reads each computer once on open, then combines changes per computer with a trailing read', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(2026, 11, 29, 12).getTime() });
  const f = route(t);
  f.failed.clear();
  const reads = host => f.calls.filter(([id, method, params]) =>
    id === host && method === 'usage.summary' && params.clock).length;
  const change = host => {
    for (const event of f.events) event(host, { raw: { type: 'usage.changed' } });
  };
  await settle();
  assert.equal(f.calls.filter(([id, method]) => id === 'a' && method === 'usage.sync').length, 1);
  assert.equal(f.calls.filter(([id, method, params]) => id === 'a' && method === 'usage.summary' && !params.clock).length, 1);
  assert.deepEqual([reads('a'), reads('b')], [1, 1]);
  const slow = Promise.withResolvers();
  f.gates.set('a', slow);
  change('a');
  t.mock.timers.tick(14999);
  change('a');
  await settle();
  assert.equal(reads('a'), 1);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(reads('a'), 2);
  change('a');
  change('a');
  change('b');
  await settle();
  assert.equal(reads('b'), 2);
  t.mock.timers.tick(15000);
  await settle();
  assert.equal(reads('a'), 2);
  slow.resolve(36);
  await settle();
  assert.equal(reads('a'), 3);
  change('a');
  f.store.inForeground = false;
  f.page.syncHosts();
  change('b');
  t.mock.timers.tick(30000);
  await settle();
  assert.deepEqual([reads('a'), reads('b')], [3, 2]);
  f.store.inForeground = true;
  f.page.syncHosts();
  f.page.syncHosts();
  await settle();
  assert.deepEqual([reads('a'), reads('b')], [4, 3]);
  change('a');
  f.page.aboutToDisappear();
  t.mock.timers.tick(15000);
  await settle();
  assert.equal(reads('a'), 4);
});

test('returning to usage replaces pending totals for the selected computer and the filter list', async t => {
  const f = route(t, 'a');
  f.failed.clear();
  const old = Promise.withResolvers();
  const request = f.store.requestHost;
  const reads = { a: 0, b: 0 };
  f.store.requestHost = async (id, method, params) => {
    const result = await request(id, method, params);
    if (method !== 'usage.total') return result;
    if (++reads[id] === 1) {
      await old.promise;
      return result;
    }
    return { ...result, total: id === 'a' ? 50 : 12 };
  };
  f.props().onOpenFilters();
  await settle();
  assert.deepEqual(reads, { a: 1, b: 1 });
  f.store.inForeground = false;
  f.page.syncHosts();
  f.gates.set('a', { promise: Promise.resolve(50) });
  f.store.inForeground = true;
  f.page.syncHosts();
  f.props().onOpenFilters();
  await settle();
  assert.deepEqual(reads, { a: 2, b: 2 });
  assert.equal(f.board().today, 50);
  assert.equal(f.board().allHostsValue, '62');
  old.resolve();
  await settle();
  assert.deepEqual(f.board().hosts.slice(0, 2).map(host => host.value), ['50', '12']);
  assert.equal(f.board().allHostsValue, '62');
});

test('usage publishes the first daily figures before hours and other computers, then marks a failure', async t => {
  const f = route(t);
  f.failed.clear();
  const hours = Promise.withResolvers(), slow = Promise.withResolvers();
  f.gates.set('b', slow);
  const request = f.store.requestHost;
  f.store.requestHost = (id, method, params) => id === 'a' && method === 'usage.summary' && !params.clock
    ? hours.promise : request(id, method, params);
  await settle();
  assert.equal(f.board().today, 32);
  assert.deepEqual(f.board().issues.find(item => item.name === 'B'), { name: 'B', phase: 'reading', readAt: null });
  slow.reject(new Error('unavailable'));
  hours.reject(new Error('no hour support'));
  await settle();
  assert.equal(f.board().today, 32);
  assert.equal(f.board().issues.find(item => item.name === 'B').phase, 'failed');
});

test('usage refresh and range changes bypass a pending notification and consume it', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(2026, 11, 29, 12).getTime() });
  const f = route(t, 'a');
  const reads = () => f.calls.filter(([, method, params]) => method === 'usage.summary' && params.clock).length;
  await settle();
  f.page.feed.receive('a', { type: 'event', event: { type: 'usage.changed' } });
  f.props().onRefresh('a');
  await settle();
  assert.equal(reads(), 2);
  f.page.feed.changed('a');
  f.props().onRangeChange({ kind: 'days', days: 7 });
  await settle();
  assert.equal(reads(), 3);
  f.props().onScopeChange('kettu');
  await settle();
  assert.equal(reads(), 4);
  t.mock.timers.tick(15000);
  await settle();
  assert.equal(reads(), 4);
});

test('refresh keeps full in-memory readings while pending, after a failure and after disconnection', async t => {
  const f = route(t);
  f.failed.clear();
  await settle();
  f.props().onRefresh('');
  await settle();
  assert.equal(f.board().today, 40);
  const a = Promise.withResolvers(), b = Promise.withResolvers();
  f.gates.set('a', a);
  f.gates.set('b', b);
  f.props().onRefresh('');
  await settle();
  assert.equal(f.board().today, 40);
  a.resolve(45);
  await settle();
  assert.equal(f.board().today, 53);
  assert.deepEqual(f.board().page.hostIds, ['a', 'b']);
  assert.equal(f.board().allHostsValue, '40');
  assert.equal(f.board().issues.find(item => item.name === 'B').phase, 'reading');
  b.reject(new Error('unavailable'));
  await settle();
  assert.equal(f.board().today, 53);
  assert.equal(f.board().issues.find(item => item.name === 'B').phase, 'failed');
  const online = f.store.hostOnline;
  f.store.hostOnline = id => id !== 'b' && online(id);
  f.reconnect('b');
  assert.equal(f.board().today, 53);
  assert.equal(f.board().issues.find(item => item.name === 'B').phase, 'offline');
});

test('selecting Today again while one hourly and one daily reading are pending keeps both computers', async t => {
  const f = route(t);
  f.failed.clear();
  const hours = Promise.withResolvers(), slow = Promise.withResolvers();
  f.gates.set('b', slow);
  const request = f.store.requestHost;
  f.store.requestHost = async (id, method, params) => {
    if (id === 'a' && method === 'usage.summary' && !params.clock) await hours.promise;
    return request(id, method, params);
  };
  await settle();
  assert.equal(f.board().today, 32);
  f.props().onRangeChange({ kind: 'days', days: 1 });
  await settle();
  slow.resolve(8);
  hours.resolve();
  await settle();
  assert.equal(f.props().input.usage.loading, false);
  assert.equal(f.board().today, 40);
  assert.deepEqual(f.board().page.hostIds, ['a', 'b']);
  assert.equal(f.board().issues.some(issue => issue.phase === 'reading'), false);
  assert.equal(f.calls.filter(([id, method, params]) =>
    ['a', 'b'].includes(id) && method === 'usage.summary' && params.clock).length, 2);
});

test('a change on one computer keeps the previous total until the replacement arrives', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(2026, 11, 29, 12).getTime() });
  const f = route(t);
  f.failed.clear();
  await settle();
  const values = [f.board().today];
  const gate = Promise.withResolvers();
  f.gates.set('a', gate);
  for (const event of f.events) event('a', { raw: { type: 'usage.changed' } });
  t.mock.timers.tick(15000);
  await settle();
  assert.equal(f.props().input.usage.loading, true);
  values.push(f.board().today);
  gate.resolve(33);
  await settle();
  values.push(f.board().today);
  assert.deepEqual(values, [40, 40, 41]);
});

function usageStorage(t) {
  const previous = setCryptoPrimitives({ sha256: async bytes => createHash('sha256').update(bytes).digest() });
  t.after(() => setCryptoPrimitives(previous));
  const disk = new Map();
  const files = {
    read: path => disk.get(path),
    write: (path, text) => disk.set(path, text),
    remove(path) {
      for (const file of disk.keys()) if (file === path || file.startsWith(path + '/')) disk.delete(file);
    },
    list(path) {
      const prefix = path + '/';
      return [...new Set([...disk.keys()].filter(file => file.startsWith(prefix))
        .map(file => prefix + file.slice(prefix.length).split('/')[0]))];
    },
    size: path => disk.get(path)?.length ?? 0,
  };
  const cache = () => {
    const instance = new DeviceCache('/cache', files);
    instance.selectUsageOwner('owner');
    return instance;
  };
  const open = (deviceCache, online = () => true) => {
    const hosts = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
    const f = route(t, '', new Map(), { deviceCache, hosts, hostOnline: online });
    f.failed.clear();
    return f;
  };
  return { files, cache, open };
}

test('clearing A in account statistics then returning offline shows only the other computer', async t => {
  const storage = usageStorage(t);
  const cache = storage.cache();
  const f = storage.open(cache);
  await settle();
  assert.equal(f.board().today, 40);
  assert.ok(await cache.usageFile('a').read());
  assert.ok(await cache.usageFile('b').read());
  f.props().onFocusChange({ account: 'sub', places: [{ hostId: 'a', agentId: 'codex' }] });
  await settle();
  assert.equal(f.board().today, 32);
  f.gates.set('a', { promise: Promise.resolve(0) });
  confirmRecords(f, 'clear');
  await settle();
  assert.deepEqual(writes(f), [['a', 'usage.clearRecord', null]]);
  assert.equal(f.board().today, 0);
  f.store.hostOnline = () => false;
  f.page.syncHosts();
  f.props().onFocusChange(null);
  await settle();
  assert.equal(f.board().today, 8);
  assert.deepEqual(f.board().page.hostIds, ['b']);
});

test('an offline disk total cannot hide fresh model, project, hour and export details', async t => {
  const storage = usageStorage(t);
  const first = storage.open(storage.cache());
  await settle();
  assert.equal(first.board().today, 40);
  first.page.aboutToDisappear();
  const f = storage.open(storage.cache(), id => id === 'a');
  const request = f.store.requestHost;
  f.store.requestHost = async (id, method, params) => {
    const reply = await request(id, method, params);
    if (method !== 'usage.summary') return reply;
    const row = { agentId: 'codex', input: 32 };
    if (!params.clock) return { ...reply, days: [{ ...row, day: 9 }] };
    return { ...reply, models: [{ ...row, model: 'model' }], projects: [{ ...row, project: '/project' }],
      clock: [{ ...row, hour: 4 }] };
  };
  await settle();
  const board = f.board();
  const data = JSON.parse(usageExport(board.page, 'tokens', null, new Map(), 'json').text);
  assert.equal(board.today, 32);
  assert.deepEqual(board.page.hostIds, ['a']);
  assert.equal(board.page.dailyOnly, false);
  assert.equal(board.page.summary.models[0].parts.input, 32);
  assert.equal(board.page.summary.projects[0].parts.input, 32);
  assert.equal(board.page.summary.clock[0].parts.input, 32);
  assert.equal(data.totals.tokens, 32);
  assert.deepEqual(data.breakdowns.models.map(row => row.tokens), [32]);
  assert.deepEqual(data.breakdowns.projects.map(row => row.tokens), [32]);
  assert.deepEqual(data.breakdowns.agents.map(row => row.tokens), [32]);
  assert.equal(data.series.unit, 'hour');
  assert.equal(data.timeOfDay[9].tokens, 32);
  assert.equal(data.timeOfDay[4].tokens, 0);
});

test('clearing a usage record invalidates failed deletes and replies still pending on another page', async t => {
  const storage = usageStorage(t);
  const cache = storage.cache();
  const prior = storage.open(cache);
  await settle();
  const gate = Promise.withResolvers();
  prior.gates.set('a', gate);
  prior.props().onRefresh('');
  await settle();
  const f = storage.open(cache);
  await settle();
  storage.files.remove = () => {}; // The production file adapter can return without unlinking the file.
  const request = f.store.requestHost;
  f.store.requestHost = async (id, method, params) => {
    if (id === 'a' && method === 'usage.summary') throw Error('offline after clear');
    return request(id, method, params);
  };
  confirmRecords(f, 'clear');
  await settle();
  assert.deepEqual(writes(f), [['a', 'usage.clearRecord', null]]);
  gate.resolve(99);
  await settle();
  assert.equal(prior.board().today, 8);
  assert.equal(prior.board().allHostsValue, '8');
  const offline = storage.open(storage.cache(), () => false);
  await settle();
  assert.equal(offline.board().today, 8);
});

test('a disk total without agent details cannot represent a selected agent', async t => {
  const storage = usageStorage(t);
  const first = storage.open(storage.cache());
  await settle();
  first.page.aboutToDisappear();
  const f = storage.open(storage.cache());
  for (const id of ['a', 'b']) f.gates.set(id, Promise.withResolvers());
  await settle();
  assert.equal(f.board().today, 40);
  const filtered = model.usageBoard(f.props().input, '', 'codex', Date.now());
  assert.equal(filtered.page, null);
  assert.equal(filtered.stats, 'reading');
});

test('explicit balance reads are deduplicated and a stale provider cannot trigger another read', async t => {
  const calls = [];
  const item = { host: 'a', key: 'p1', preset: 'test', reader: 'custom', online: true };
  const f = route(t, 'a', new Map(), {
    providersForHost: () => [{ id: 'p1', enabled: true, presetId: 'test', balanceReader: 'custom' }],
    refreshHostProviders: host => calls.push(host),
  });
  await settle();
  assert.ok(!f.calls.some(([, method]) => method.startsWith('providers.')));
  const original = f.store.requestHost;
  f.store.requestHost = async (host, method, params) => {
    if (method !== 'providers.refreshBalance') return original(host, method, params);
    calls.push([host, params.providerId]);
    return { total: 15, currency: 'USD' };
  };
  f.props().onBalances([item]);
  f.props().onBalances([item]);
  await settle();
  assert.deepEqual(calls, [['a', 'p1'], 'a']);
  f.props().onBalances([{ ...item, key: 'removed' }]);
  f.props().onSelectHost('b');
  await settle();
  f.props().onBalances([item]);
  await settle();
  assert.deepEqual(calls, [['a', 'p1'], 'a']);
});

test('balance refresh uses four slots, publishes finished hosts and reports failures once', async t => {
  const items = Array.from({ length: 7 }, (_, i) => ({
    host: i === 0 ? 'a' : 'b', key: 'p' + i, preset: 'test', reader: 'custom', online: true,
  }));
  const published = [];
  const f = route(t, '', new Map(), {
    providersForHost: host => items.filter(row => row.host === host).map(row => ({
      id: row.key, enabled: true, presetId: row.preset, balanceReader: row.reader,
    })),
    refreshHostProviders: host => published.push(host),
  });
  await settle();
  const pending = items.map(() => Promise.withResolvers());
  const calls = [];
  let active = 0, peak = 0;
  f.store.requestHost = async (_host, method, params) => {
    assert.equal(method, 'providers.refreshBalance');
    calls.push(params.providerId);
    peak = Math.max(peak, ++active);
    try {
      return await pending[Number(params.providerId.slice(1))].promise;
    } finally {
      active--;
    }
  };
  const done = f.page.readBalances(items);
  await settle();
  assert.deepEqual(calls, ['p0', 'p1', 'p2', 'p3']);
  for (let i = 1; i < items.length; i++) {
    if (i === 2 || i === 5) pending[i].reject(new Error('offline'));
    else pending[i].resolve({ total: 10, currency: 'USD' });
    await settle();
  }
  assert.deepEqual(published, ['b']);
  assert.equal(f.props().balanceBusy, true);
  pending[0].resolve({ total: 8, currency: 'USD' });
  await done;
  assert.equal(peak, 4);
  assert.deepEqual(calls, items.map(row => row.key));
  assert.deepEqual(published, ['b', 'a']);
  assert.equal(f.toast.length, 1);
  assert.equal(f.props().balanceBusy, false);
  f.store.requestHost = async () => { throw new Error('offline'); };
  await f.page.readBalances(items);
  assert.deepEqual(published, ['b', 'a'], 'no extra provider list when every request failed');
  assert.equal(f.toast.length, 2);
});

for (const change of ['leave', 'account']) {
  test('queued balance reads and late results are discarded after ' + change, async t => {
    const items = Array.from({ length: 6 }, (_, i) => ({
      host: 'a', key: 'p' + i, preset: 'test', reader: 'custom', online: true,
    }));
    const published = [];
    const f = route(t, 'a', new Map(), {
      providersForHost: () => items.map(row => ({
        id: row.key, enabled: true, presetId: row.preset, balanceReader: row.reader,
      })),
      refreshHostProviders: host => published.push(host),
    });
    await settle();
    const pending = Promise.withResolvers();
    let calls = 0;
    f.store.requestHost = () => { calls++; return pending.promise; };
    const done = f.page.readBalances(items);
    await settle();
    if (change === 'leave') f.page.aboutToDisappear();
    else f.accountSession.sessionGeneration++;
    pending.resolve({ total: 10, currency: 'USD' });
    await done;
    assert.equal(calls, 4);
    assert.deepEqual(published, []);
    assert.deepEqual(f.toast, []);
  });
}

test('a late provider list cannot publish after the balance page changes owner', async t => {
  const gate = Promise.withResolvers();
  let requested = false;
  const { store } = openApp(new Map(), {
    listModelProviders: () => { requested = true; return gate.promise; },
  });
  store.hostOnline = () => true;
  const item = { host: 'a', key: 'p1', preset: 'test', reader: 'custom', online: true };
  const f = route(t, 'a', new Map(), {
    providersForHost: () => [{ id: 'p1', enabled: true, presetId: 'test', balanceReader: 'custom' }],
    refreshHostProviders: store.refreshHostProviders.bind(store),
  });
  await settle();
  f.store.requestHost = async () => ({ total: 10, currency: 'USD' });
  const before = store.providersRevision;
  const done = f.page.readBalances([item]);
  await settle();
  assert.equal(requested, true);
  f.accountSession.sessionGeneration++;
  gate.resolve([{ id: 'p1' }]);
  await done;
  assert.equal(store.providersRevision, before);
  assert.deepEqual(store.providersForHost('a'), []);
});

test('drawer actions use the route feed and reject stale accounts and places', async t => {
  const saved = [], opened = [];
  const f = route(t, 'a', new Map([['a', plan()]]), {
    async saveUsageSubscription(...args) { saved.push(args); return []; },
  });
  f.page.onOpenAgent = (...args) => opened.push(args);
  await settle();
  const [card] = f.board().accounts;
  const props = f.props();
  const change = { renews: true };
  await props.onSavePlan(card.key, change);
  assert.equal(saved[0][3], f.page.limits);
  assert.deepEqual(saved[0].slice(0, 3), [card.key, change, undefined]);
  props.onOpenPlace(card.key, 'b', card.agentId);
  props.onOpenPlace(card.key, 'a', card.agentId);
  assert.deepEqual(opened, [['a', card.agentId]]);
  f.accountSession.sessionGeneration++;
  props.onOpenPlace(card.key, 'a', card.agentId);
  assert.equal(opened.length, 1);
  await assert.rejects(props.onSavePlan(card.key, change));
  assert.equal(saved.length, 1);
  assert.equal(await props.onReadPlan(card.key), false);
});

test('manual balance failures name only the providers that did not refresh', async t => {
  const items = ['North', 'South', 'West'].map(name => ({
    name, host: 'a', key: name, preset: 'test', reader: 'custom', online: true,
  }));
  const f = route(t, 'a', new Map(), {
    providersForHost: () => items.map(row => ({
      id: row.key, enabled: true, presetId: row.preset, balanceReader: row.reader,
    })),
    refreshHostProviders: async () => true,
  });
  await settle();
  f.store.requestHost = async (_, method, params) => {
    if (params.providerId === 'North') throw new Error('offline');
    return { total: 20, error: params.providerId === 'West' ? 'timeout' : null };
  };
  await f.page.readBalances(items);
  assert.equal(f.props().failedBalances.length, 2);
  assert.match(f.toast.at(-1), /North/);
  assert.match(f.toast.at(-1), /West/);
  assert.doesNotMatch(f.toast.at(-1), /South|synced/i);
});

test('manual refresh retries a missing provider list but respects a completed empty list', async t => {
  let reads = 0;
  const { store } = openApp(new Map(), {
    listModelProviders: async () => {
      if (++reads === 1) throw Error('timeout');
      return [{ id: 'p1', enabled: true }];
    },
  });
  store.hostOnline = () => true;
  await store.refreshHostProviders('a');
  assert.deepEqual(store.providersForHost('a'), []);
  store.hostProvidersByHost.b = [];
  const f = route(t, 'a', new Map(), {
    refreshHostProviders: store.refreshHostProviders.bind(store),
  });
  Object.defineProperty(f.store, 'hostProvidersByHost', { get: () => store.hostProvidersByHost });
  await settle();
  f.props().onRefresh('a');
  await settle();
  assert.equal(store.providersForHost('a')[0]?.id, 'p1');
  f.props().onSelectHost('b');
  await settle();
  f.props().onRefresh('b');
  await settle();
  assert.equal(reads, 2);
});

test('another quota notice from the original host replaces an in-page selection', async t => {
  const f = route(t, 'a');
  f.page.quotaVisit = 1;
  f.props().onSelectHost('b');
  await settle();
  assert.equal(f.props().initialHostId, 'b');
  f.page.quotaVisit++;
  assert.equal(f.props().initialHostId, 'a');
  await settle();
  assert.equal(f.board().today, 32);
});

for (const copy of ['none', 'newer', 'older']) {
  const offline = copy === 'newer';
  test(offline ? 'balance timeout uses a newer valid amount of an offline computer' :
    copy === 'older' ? 'balance timeout keeps its own amount and time over an older one of an offline computer' :
    'balance timeout keeps the latest valid amount on the retry row, outside the total', async t => {
    const at = Date.now() - 60000;
    const provider = (total, fetchedAt) => ({
      id: 'p', name: 'Studio', enabled: true, presetId: 'demo', balanceReader: 'custom', last4: '4321',
      balance: { total, currency: 'CNY', scope: 'account', fetchedAt },
    });
    const old = provider(10, at - 86400000);
    const hostProvidersByHost = { a: [offline ? old : provider(30, at)] };
    if (copy !== 'none') hostProvidersByHost.c = [offline ? provider(30, at) : old];
    const f = route(t, '', new Map(), {
      hosts: [{ id: 'a', name: 'Online' }, ...(copy === 'none' ? [] : [{ id: 'c', name: 'Offline' }])],
      hostProvidersByHost, providersForHost: id => hostProvidersByHost[id],
      agentProvidersByHost: {}, refreshHostProviders: async () => true,
    });
    await settle();
    const render = () => open(usagePage(), { ...f.props(), store: f.store, openQuota: true, palette: {} });
    const [item] = render().providers.cards;
    assert.equal(item.read.amount, 30);
    const calls = [];
    f.store.requestHost = async (host, method) => {
      calls.push([host, method]);
      throw new Error('timeout');
    };
    await f.page.readBalances([item]);
    assert.deepEqual(calls, [['a', 'providers.refreshBalance']]);
    const page = render();
    assert.equal(page.providers.total, offline ? '¥30.00' : '');
    assert.equal(page.providers.page.title.failed, offline ? 0 : 1);
    assert.equal(page.providers.cards.length, 1);
    const [row] = page.providers.cards;
    assert.equal(row.host, 'a');
    const text = textOn(page);
    assert.doesNotMatch(text, /¥10\.00/);
    if (offline) {
      assert.equal(row.read.amount, 30);
      assert.match(text, /Balance ¥30\.00.*Studio.*¥30\.00/);
      return;
    }
    assert.equal(row.read.old, 30);
    assert.equal(row.read.at, at);
    assert.match(text, /Balance Could not read.*Studio.*¥30\.00.*Could not read.*Last read .*\d\d:\d\d.*Retry/);
    assert.doesNotMatch(text, /Left in account/);
  });
}
