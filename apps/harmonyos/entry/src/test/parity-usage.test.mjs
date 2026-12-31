import { ProviderBoard, balanceAmount } from '../main/ets/yuyu/parity/ProviderBoard.ts';
import { secondTab } from '../main/ets/yuyu/parity/UsageBalances.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { controls, load, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { UsageFeed, effectiveUsageRange } from '../main/ets/state/UsageFeed.ts';
import * as limits from '../main/ets/state/UsageLimitsModel.ts';
import * as model from '../main/ets/yuyu/parity/YuyuUsageModel.ts';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as words from '../main/ets/yuyu/parity/YuyuUsageText.ts';
import { partsWords } from '../main/ets/yuyu/YuyuParityText.ts';
import * as format from '../main/ets/state/UsageLimitsFormat.ts';
import * as subscription from '../main/ets/state/UsageSubscriptions.ts';
import * as subscriptionText from '../main/ets/state/UsageSubscriptionText.ts';
import * as types from '../main/ets/state/UsageTypes.ts';
import * as stats from '../main/ets/components/UsageStats.ts';
import * as numbers from '../main/ets/components/UsageFormat.ts';
import * as filters from '../main/ets/components/UsageFilterState.ts';
import { usageExport } from '../main/ets/components/UsageExport.ts';

import * as quota from '../main/ets/yuyu/parity/QuotaBoard.ts';
import * as charts from '../main/ets/yuyu/parity/UsageCharts.ts';
import * as names from '../main/ets/yuyu/parity/UsageNames.ts';
import * as style from '../main/ets/yuyu/parity/UsageStyle.ts';

const a = { id: 'a', name: 'Studio', online: true };
const b = { id: 'b', name: 'Laptop', online: true };
const now = new Date(2026, 11, 24, 11).getTime();
const plan = { window: 'five_hour', label: '5h', state: 'ok', usedPercent: 40,
  observedAt: now, resetsAt: now + 7200000 };

function computer(host, email, percent) {
  return { id: host.id, name: host.name, connected: true, agents: [{
    id: 'codex', name: 'Codex', account: { kind: 'account', label: 'Plan', email, tier: 'Pro' },
    limits: [{ ...plan, usedPercent: percent, observedAt: now + percent }],
  }] };
}

async function reading(hosts, fail = '', empty = false) {
  let state;
  const feed = new UsageFeed(async (id, method, params) => {
    if (id === fail) throw Error('private details');
    if (method === 'usage.status') return { fromComputer: false, unavailable: false, logs: [], recordSince: now };
    if (method !== 'usage.summary') return null;
    const row = { day: params.dayStarts.indexOf(params.from), agentId: 'codex', input: id === 'a' ? 35 : 15 };
    return { days: empty ? [] : [row], models: empty ? [] : [{ ...row, model: 'example' }],
      projects: [], agents: ['codex'], pricesAsOf: '', sources: {}, first: empty ? null : params.from, clock: [] };
  }, value => { state = value; }, undefined, () => now);
  try {
    feed.open(hosts);
    await new Promise(resolve => setImmediate(resolve));
    return state;
  } finally {
    feed.close();
  }
}

function input(hosts, usage, phase = 'empty') {
  return { hosts, usage, limits: { cards: [], unreported: [] }, phase, busy: false, failedHosts: [],
    limitHosts: [], actions: [] };
}

test('usage distinguishes reading, failure, offline, empty and current figures on both tiles', async () => {
  const offline = { ...a, online: false };
  for (const [snapshot, expected] of [
    [input([a], null, 'reading'), 'reading'],
    [input([a], await reading([a], a.id), 'failed'), 'failed'],
    [input([offline], await reading([offline]), 'offline'), 'offline'],
    [input([a], await reading([a], '', true)), 'empty'],
  ]) {
    const board = model.usageBoard(snapshot, '', '', now);
    assert.equal(board.stats, expected);
    assert.equal(board.quota, expected);
  }
});

test('the feed owns day boundaries, account identity, places and the newest reading', async () => {
  const hosts = [a, b];
  const data = input(hosts, await reading(hosts), 'ready');
  data.limitHosts = [computer(a, 'same@example.invalid', 10), computer(b, 'Same@example.invalid', 80)];
  data.limits = limits.usageLimitsCards(data.limitHosts);
  const board = model.usageBoard(data, '', '', now);
  assert.equal(board.stats, 'ready');
  assert.equal(board.quota, 'ready');
  assert.equal(board.today, 50);
  assert.equal(board.month, 50);
  assert.equal(board.accounts.length, 1);
  assert.equal(board.accounts[0], data.limits.cards[0]);
  assert.equal(board.accounts[0].limits[0].usedPercent, 80);
  assert.deepEqual(board.accounts[0].places.map(p => p.hostName), ['Studio', 'Laptop']);
  assert.deepEqual(model.planWindows(board.accounts[0], now), [board.accounts[0].limits[0]]);
  assert.deepEqual(model.planWindows(board.accounts[0], plan.resetsAt), []);
  const pending = model.usageBoard(data, 'a', '', now);
  assert.equal(pending.page, null);
  assert.equal(pending.stats, 'reading');
  assert.equal(data.usage.hosts.length, 2);
  assert.equal(data.limits.cards[0].places.length, 2);
});

test('one failure keeps the other computer and old hosts cannot offer unsupported actions', async () => {
  const hosts = [a, b];
  const data = input(hosts, await reading(hosts, b.id), 'failed');
  data.failedHosts = ['Laptop'];
  data.limitHosts = [computer(a, 'work@example.invalid', 90)];
  data.limits = limits.usageLimitsCards(data.limitHosts);
  data.actions = [{ hostId: 'a', logs: true, clear: false }];
  const board = model.usageBoard(data, '', '', now);
  assert.equal(board.stats, 'ready');
  assert.equal(board.today, 35);
  assert.deepEqual(board.page.hostIds, ['a']);
  assert.equal(board.accounts.length, 1);
  assert.deepEqual(board.issues.map(row => row.name), ['Laptop']);
  assert.equal(board.records.length, 1);
  assert.equal(board.records[0].clear, false);
  assert.equal(board.records[0].logs, true);
  assert.equal(board.external.length, 0);
  assert.equal(model.usageBoard(input(hosts, await reading(hosts, b.id, true), 'failed'), '', '', now).stats, 'failed');
});

test('custom order keeps hidden positions, uses opaque keys and does not change the feed', () => {
  const cards = limits.usageLimitsCards([
    computer(a, 'a@example.invalid', 20), computer(b, 'b@example.invalid', 90),
  ]).cards;
  const ids = new Map([[cards[0].key, 'one'], [cards[1].key, 'two']]);
  const order = model.moveQuota(cards, ids, 'one\nhidden\ntwo', 1, 0);
  assert.equal(order, 'two\nhidden\none');
  for (const sort of ['risk', 'custom']) {
    assert.equal(model.orderedQuota(cards, sort, ids, order, now)[0].hostId, 'b');
  }
  assert.equal(cards[0].hostId, 'a');
});

function usagePage(overrides = {}) {
  const parts = {
    ...load('yuyu/parity/UsageRows.ets'), ...quota, ProviderBoard, balanceAmount, secondTab, ...charts, ...names, ...style, curves: { cubicBezierCurve: () => 0 }, ...load('theme/UsageNumbers.ets'), LengthMetrics: { vp: v => v },
    ...kit, ...model, ...words, ...limits, ...format, ...subscription, ...subscriptionText,
    ...types, ...stats, ...numbers, ...filters, effectiveUsageRange, usageExport, partsWords,
    ...load('theme/Metrics.ets', { LengthMetrics: { vp: n => n } }),
    ...load('theme/Strings.ets'), ...load('theme/ProjectStrings.ets'), ...load('theme/UsageFilterStrings.ets'),
    i18n: { System: { is24HourClock: () => true } },
    scaledFont: (n, index) => n * (1 + index / 10), MONO_FONT_FAMILY: 'mono',
    PersistentStorage: { persistProp() {} }, Scroller: class { scrollEdge() {} },
    setInterval: () => 0, clearInterval() {}, $r: () => 0,
  };
  parts.usageChartColors = load('components/UsageCharts.ets', parts).usageChartColors;
  parts.PopEntry = load('components/PopMenu.ets', parts).PopEntry;
  for (const name of ['UsageSubscriptionRow', 'UsageSubscriptionPanel', 'UsageLimitsAccountPage', 'UsageLimitsSection', 'UsageRangeBar', 'UsageFilters', 'UsageDashboard']) {
    Object.assign(parts, load('components/' + name + '.ets', parts));
  }
  for (const name of ['UsagePicker', 'UsageRangePicker', 'UsageStatistics', 'QuotaCard', 'QuotaDrawer', 'ProviderCards']) {
    Object.assign(parts, load('yuyu/parity/' + name + '.ets', parts));
  }
  const page = load('yuyu/parity/YuyuUsagePage.ets', { ...parts, ...overrides }).YuyuUsagePage;
  page.struct.prototype.getUIContext = () => ({ animateTo: (_timing, change) => change() });
  return page;
}

function storeFor(hosts, usage) {
  const limitHosts = hosts.map((host, index) => computer(host, 'same@example.invalid', 20 + index));
  return {
    hosts, usage, selectedHostId: 'unchanged', usageLimitHosts: limitHosts, usageLimits: limits.usageLimitsCards(limitHosts),
    hostOnline: id => hosts.find(host => host.id === id)?.online === true,
    usageLimitsBusy: false, usageLimitsPhase: 'ready', usageLimitsFailedHosts: [], planLimitDisplayMode: 'used',
  };
}

function press(page, label) {
  const result = controls(page).find(button => button.label.includes(label));
  assert.ok(result, label + ' in ' + textOn(page));
  result.press();
}

test('opening statistics for one agent starts on its dashboard without changing the global computer', async () => {
  const usage = await reading([a]);
  const store = storeFor([a, b], usage);
  const focus = { account: 'work', places: [{ hostId: 'a', agentId: 'codex' }], window: null };
  const page = open(usagePage(), { store, initialHostId: 'a', focus, palette: {} });
  assert.match(textOn(page), /Hourly tokens.*Breakdown/s);
  assert.equal(page.stats, true);
  assert.equal(page.agent, ''); // The account can include more than one profile.
  assert.equal(store.selectedHostId, 'unchanged');
});

test('DevEco token and credit cards show the login label and open the exact local agent', async () => {
  const usage = await reading([a]);
  for (const credits of [false, true]) {
    const data = input([a], usage, 'ready');
    data.limitHosts = [{ id: a.id, name: a.name, connected: true, agents: [{
      id: 'deveco~work', name: 'DevEco Code', account: { kind: 'external', label: 'HUAWEI ID' },
      limits: credits ? [] : [plan], balances: credits ? [{ label: 'Balance', amount: 80, currency: 'credits' }] : [],
    }] }];
    data.limits = limits.usageLimitsCards(data.limitHosts);
    const opened = [];
    const page = open(usagePage(), { openQuota: true, store: storeFor([a], usage), input: data, initialHostId: a.id,
      palette: {}, onOpenCard: card => opened.push([card.hostId, card.agentId, card.plan, card.tier]) });
    assert.match(textOn(page), /HUAWEI ID/);
    press(page, 'HUAWEI ID');
    assert.deepEqual(opened, []);
    assert.equal(page.quota.items.get(page.drawerKey).card.agentId, 'deveco~work');
    assert.match(textOn(page), /Account settings/);
  }
});

test('the quota tile dates the newest reading and tracks its computer even outside the filter', async t => {
  const at = new Date(2026, 11, 29, 14, 30).getTime();
  t.mock.timers.enable({ apis: ['Date'], now: at + 60000 });
  const laptop = { ...b, online: false };
  const data = input([a, laptop], await reading([a]), 'ready');
  const [first, latest] = [a, laptop].map((host, i) => {
    const place = computer(host, 'same@example.invalid', 40);
    place.connected = host.online;
    place.agents[0].limits[0].observedAt = at - (1 - i) * 60000;
    return place;
  });
  data.limitHosts = [first];
  data.limits = limits.usageLimitsCards([first], [first, latest]);
  let hour24 = true;
  const page = open(usagePage({ i18n: { System: { is24HourClock: () => hour24 } } }), { openQuota: true,
    store: storeFor(data.hosts, data.usage), input: data, initialHostId: a.id, language: 'zh-CN', palette: {},
  });
  assert.equal(page.board.fullest.card.hostId, a.id);
  assert.equal(page.board.fullest.card.readOn, laptop.id);
  const line = () => textNodes(page).map(node => node.text).filter(text => /上次读取|Last read/.test(text));
  assert.deepEqual(line(), ['已离线 · 上次读取 14:30']);
  page.language = 'en';
  assert.deepEqual(line(), ['Offline · Last read 14:30']);
  laptop.online = true;
  t.mock.timers.setTime(new Date(2026, 11, 30, 0, 1).getTime());
  page.update();
  assert.ok(textOn(page).includes('9h 31m ago'));
  page.language = 'zh-CN';
  assert.ok(textOn(page).includes('9小时31分钟前'));
  hour24 = false;
  assert.ok(textOn(page).includes('9小时31分钟前'));
  page.language = 'en';
  assert.ok(textOn(page).includes('9h 31m ago'));
});

test('statistics distinguish cached, offline, failed and missing readings across local midnight', async t => {
  const at = new Date(2026, 0, 2, 0, 5).getTime();
  t.mock.timers.enable({ apis: ['Date'], now: at + 60000 });
  const usage = await reading([a]);
  const host = usage.hosts[0];
  Object.assign(host, { cached: true, readAt: at });
  const page = open(usagePage({ i18n: { System: { is24HourClock: () => false } } }), {
    store: storeFor([a], usage), palette: {},
  });
  page.stats = true;
  const lines = () => textNodes(page).map(node => node.text);
  assert.ok(lines().includes('Studio · Reading… · Last read 12:05 AM'));
  host.online = false;
  page.language = 'zh-CN';
  t.mock.timers.setTime(new Date(2026, 0, 3, 0, 1).getTime());
  page.update();
  assert.ok(lines().includes('Studio · 已离线 · 上次读取 01-02 上午12:05'));
  Object.assign(host, { online: true, error: 'unavailable' });
  page.update();
  assert.ok(lines().includes('Studio · 读取失败 · 上次读取 01-02 上午12:05'));
  host.readAt = null;
  page.update();
  assert.ok(lines().includes('Studio · 读取失败'));
});

test('only confirmed empty quota opens agents on the filtered online computer', async () => {
  const data = input([a, b], await reading([b]));
  data.limitHosts = [a, b].map(h => ({ ...h, connected: true, agents: [] }));
  const opened = [];
  const page = open(usagePage(), { openQuota: true, store: storeFor([a, b], data.usage), input: data, initialHostId: 'b',
    palette: {}, onOpenAgent: link => opened.push(link) });
  press(page, 'Open agents');
  assert.equal(opened[0].hostId, 'b');
  for (const change of [{ phase: 'reading' }, { busy: true }, { phase: 'failed' }, { missingLimits: ['Laptop'] },
    { hosts: [a, { ...b, online: false }] }]) {
    page.input = { ...data, ...change };
    page.update();
    assert.doesNotMatch(textOn(page), /Open agents/);
  }
});

test('a quota card offers sign-in and verification for the affected places only', async () => {
  const data = input([a, b], await reading([a, b]), 'ready');
  data.limitHosts = [a, b].map(h => computer(h, 'same@example.invalid', 30));
  data.limitHosts[0].agents[0].planAccess = 'signIn';
  data.limitHosts[1].agents[0].planAccess = 'verify';
  data.limits = limits.usageLimitsCards(data.limitHosts);
  const opened = [];
  const page = open(usagePage(), { openQuota: true, store: storeFor([a, b], data.usage), input: data, palette: {},
    onOpenAgent: link => opened.push(link.hostId) });
  press(page, 'Codex');
  press(page, 'Sign in');
  press(page, 'Codex');
  press(page, 'Open agent');
  assert.deepEqual(opened, ['a', 'b']);
});

test('large usage text gets full-width notes and legends while figures stay on one line', async () => {
  const columns = [];
  const { UsageDashboard } = load('components/UsageDashboard.ets', {
    ...types, ...stats, ...numbers, ...load('theme/Typography.ets'),
    usageChartColors: load('components/UsageCharts.ets').usageChartColors,
    GridRow: options => {
      columns.push(options.columns);
      return { $(draw) { draw(); return this; }, width() {} };
    },
  });
  const dashboard = open(UsageDashboard, { page: (await reading([a])).page, palette: {}, textSizeIndex: 2 });
  dashboard.facts.parts.cacheRead = 228800;
  dashboard.facts.tokens = 350000;
  dashboard.clockValues[10] = 100;
  for (const step of [2, 6, 2]) {
    dashboard.textSizeIndex = step;
    const labels = textNodes(dashboard);
    const style = label => {
      const node = labels.find(node => node.text === label);
      assert.ok(node, label);
      return node.set;
    };
    assert.deepEqual(columns.splice(0), step === 6 ? [1, 1] : [2, 2]);
    for (const text of ['65% read from prompt cache', dashboard.clockNote(), 'Cache read', 'Cache write']) {
      const item = style(text);
      if (step === 6) {
        assert.notEqual(item.maxLines?.[0], 1, text);
        assert.equal(item.wordBreak?.[0], 'WordBreak.BREAK_WORD');
      } else assert.equal(item.maxLines[0], 1);
    }
    assert.equal(style('Breakdown').layoutWeight?.[0], step === 6 ? undefined : 1);
    for (const label of ['228.8K', '65%']) {
      assert.equal(style(label).maxLines[0], 1);
      assert.equal(style(label).flexShrink[0], 0);
    }
  }
});

test('empty and populated pages build in both languages, including the largest size and live changes', async () => {
  const Page = usagePage();
  const usage = await reading([a, b]);
  for (const language of ['en', 'zh-CN']) {
    for (const textSizeIndex of [2, 6]) {
      const props = { language, textSizeIndex, palette: {}, isDark: textSizeIndex === 6 };
      const w = words.usageWords(language);
      const empty = open(Page, { ...props, store: storeFor([], null) });
      assert.ok(textOn(empty).includes(w.noHost));
      const store = storeFor([a, b], usage);
      const selected = [];
      const page = open(Page, { ...props, openQuota: true, store, onSelectHost: id => selected.push(id) });
      const content = textOn(page);
      assert.ok(content.includes(w.quota));
      assert.match(content, /Codex/);
      assert.doesNotMatch(content, /Studio · Laptop/);
      press(page, w.stats);
      const chart = textOn(page);
      assert.match(chart, language === 'en' ? /Hourly tokens.*Breakdown/s : /每小时的 Token.*明细/s);
      page.menu = 'filters';
      assert.ok(page.entries().some(row => row.name === w.export));
      assert.ok(!page.entries().some(row => row.name?.includes(w.clear)));
      page.language = language === 'en' ? 'zh-CN' : 'en';
      assert.ok(textOn(page).includes(words.usageWords(page.language).stats));
      page.menu = 'hosts';
      page.entries().find(row => row.name === a.name).action();
      assert.deepEqual(selected, ['a']);
      assert.equal(store.selectedHostId, 'unchanged');
      assert.equal(page.board.page, null);
      assert.ok(!textOn(page).includes(words.usageWords(page.language).export));
    }
  }
});

test('provider, window, records and export callbacks use the displayed account and contributing hosts', async () => {
  const store = storeFor([a, b], await reading([a, b], 'b'));
  const active = { ...plan, observedAt: Date.now(), resetsAt: Date.now() + 7200000 };
  store.usageLimits.cards[0].limits = [active];
  store.usageLimits.external = [{ key: 'plugin', title: 'Pool', hostName: 'Studio', hostId: 'a',
    sourceTitle: 'Source', state: 'ready', limits: [], balances: [], observedAt: null, pooled: null }];
  const calls = [];
  const page = open(usagePage(), { openQuota: true, store, palette: {}, recordActions: [{ hostId: 'a', logs: true, clear: true }],
    onOpenCard: card => calls.push(card), onFocusChange: focus => calls.push(focus),
    onExport: file => calls.push(file), onOpenRecords: (id, action) => calls.push([id, action]) });
  assert.match(textOn(page), /Pool/);
  press(page, 'Codex');
  assert.equal(calls.length, 0);
  assert.equal(page.drawerKey, store.usageLimits.cards[0].key);
  assert.match(textOn(page), /Studio.*Laptop/);
  press(page, 'View usage for this account');
  page.focus = calls.pop();
  assert.equal(page.focus.places.length, 2);
  page.menu = 'filters';
  assert.ok(page.entries().some(row => row.name === 'Plan window'));
  page.menu = 'windows';
  page.entries()[0].action();
  assert.equal(calls.pop().window, active);
  page.menu = 'export';
  page.entries().find(item => item.name === 'JSON').action();
  const data = JSON.parse(calls.pop().text);
  assert.equal(data.totals.tokens, 35);
  assert.equal(data.filters.host, 'Studio');
  page.menu = 'filters';
  for (const label of ['Usage records & logs', 'Clear record']) page.entries().find(row => row.name?.startsWith(label)).action();
  assert.deepEqual(calls, [['a', 'logs'], ['a', 'clear']]);
  assert.doesNotMatch(textOn(page), /private details/);
});

test('a new reading replaces the tap target and a pending account never implies an empty list', async () => {
  const store = storeFor([a], await reading([a]));
  let opened;
  const page = open(usagePage(), { openQuota: true, store, palette: {}, onOpenCard: card => { opened = card; } });
  textOn(page);
  const next = computer(a, 'same@example.invalid', 72);
  next.agents[0].name = 'Updated agent';
  store.usageLimits = limits.usageLimitsCards([next]);
  press(page, 'Updated agent');
  assert.equal(opened, undefined);
  assert.equal(page.quota.items.get(page.drawerKey).card.limits[0].usedPercent, 72);
  store.usageLimits = { cards: [], unreported: [] };
  store.usageLimitsPhase = 'reading';
  assert.doesNotMatch(textOn(page), /No plan accounts|Updated agent/);
  store.usageLimitsPhase = 'failed';
  store.usageLimitsFailedHosts = ['Studio'];
  assert.match(textOn(page), /Studio · Couldn't read/);
  assert.doesNotMatch(textOn(page), /No plan accounts/);
});

test('a plan window shows its own total and only the part of today inside it', async () => {
  const clock = new Date(2026, 11, 24, 1).getTime();
  const midnight = new Date(2026, 11, 24).getTime();
  for (const [window, end] of [['seven_day', clock + 3600000], ['five_hour', clock + 3600000],
    ['five_hour', clock + 4 * 3600000]]) {
    const focus = { account: 'sub', places: [], window: { window, resetsAt: end } };
    const calendar = model.usageCalendar((await reading([a])).page.calendar, focus);
    let usage;
    const feed = new UsageFeed(async (_, method, params) => {
      if (method !== 'usage.summary') return null;
      return { days: [{ day: 0, agentId: 'codex', input: 600 },
        { day: Math.max(0, params.dayStarts.indexOf(midnight)), agentId: 'codex', input: 7 }],
        models: [], projects: [], agents: ['codex'], pricesAsOf: '', sources: {}, clock: [] };
    }, state => { usage = state; }, () => calendar, () => clock);
    try {
      feed.open([a]);
      await new Promise(resolve => setImmediate(resolve));
      const board = model.usageBoard(input([a], usage), '', '', clock);
      const today = board.page.range.from >= midnight ? 607 : 7;
      assert.equal(board.today, today);
      const page = open(usagePage(), { store: storeFor([a], usage), focus, palette: {}, language: 'zh-CN' });
      assert.match(textOn(page), /本窗口 · 607/);
      assert.match(textOn(page), new RegExp('今天 · ' + today + '(?![0-9])'));
      assert.doesNotMatch(textOn(page), /30 天 · 607/);
    } finally {
      feed.close();
    }
  }
});

test('offline filters show the actual fallback range and the cached page still exports', async () => {
  const usage = await reading([a]);
  const offline = { ...a, online: false };
  usage.hosts[0].online = false;
  usage.page.cached = true;
  usage.range = { kind: 'days', days: 1 };
  const day = usage.page.calendar.day(Date.now());
  usage.page.range = { from: usage.page.calendar.add(-6, day), to: usage.page.calendar.add(1, day) };
  usage.page.starts = usage.page.calendar.dayStarts(usage.page.range);
  usage.page.summary.days[0].day = 6;
  let filters, file;
  const page = open(usagePage({ UsageRangePicker: props => { filters = props; } }), {
    store: storeFor([offline], usage), palette: {}, onExport: value => { file = value; } });
  page.stats = true;
  assert.match(textOn(page), /[Oo]ffline/);
  assert.deepEqual(filters.range, { kind: 'days', days: 7 });
  page.share('json');
  assert.equal(JSON.parse(file.text).totals.tokens, 35);
});

test('filter options compare agents in the visible range and explain estimates only for costs', async () => {
  const usage = await reading([a]);
  const summary = usage.page.summary;
  const row = summary.days[0];
  row.parts.cost = 2;
  summary.days.push({ ...row, day: row.day - 1, parts: { ...row.parts, cost: 14 } });
  summary.agents.push('other');
  summary.pricesAsOf = '2026-10-30';
  let filters, opened = 0;
  const page = open(usagePage({ UsageFilterSheet: props => { filters = props; } }), {
    store: storeFor([a], usage), palette: {}, onOpenFilters: () => opened++ });
  page.stats = true;
  assert.doesNotMatch(textOn(page), /2026-10-30/);
  page.Filters();
  assert.deepEqual(filters.agents.map(h => h.value), ['35', '—']);
  assert.equal(filters.allAgentsValue, '35');
  page.menu = 'filters';
  page.entries()[0].action();
  assert.equal(opened, 1);
  filters.onMetricChange('cost');
  assert.match(textOn(page), /API prices of 2026-10-30.*Subscription charges may differ/);
  assert.equal(filters.agents[0].value, numbers.UsageFormat.value(2, 'cost'));
  assert.equal(filters.allAgentsValue, filters.agents[0].value);
  page.language = 'zh-CN';
  assert.match(textOn(page), /2026-10-30。订阅的实际费用可能不同/);
  summary.pricesAsOf = '';
  assert.doesNotMatch(textOn(page), /订阅的实际费用/);
});

test('the usage subtitle announces a pending read and clears it on completion', async () => {
  const store = storeFor([a], await reading([a]));
  const page = open(usagePage(), { store, palette: {} });
  store.usageLimitsBusy = true;
  assert.match(textOn(page), /Usage Reading/);
  assert.doesNotMatch(textOn(page), /Studio · Reading/);
  store.usageLimitsBusy = false;
  assert.doesNotMatch(textOn(page), /Usage Reading/);
});

test('a failed statistics page offers an inline retry for the displayed computer only', async () => {
  const ids = [];
  const store = storeFor([b], await reading([b], b.id, true));
  const { LIGHT_PALETTE, DARK_PALETTE } = load('theme/Palette.ets', kit);
  const page = open(usagePage(), { store, palette: LIGHT_PALETTE, initialHostId: 'b', onRefresh: id => ids.push(id) });
  page.stats = true;
  assert.equal(page.board.stats, 'failed');
  for (const palette of [LIGHT_PALETTE, DARK_PALETTE]) {
    page.palette = palette;
    const labels = textNodes(page);
    assert.ok(labels.some(node => node.text === "Couldn't read" && node.set.fontColor[0] === palette.dangerStrong));
    const action = labels.find(node => node.text === 'Read again');
    assert.equal(action.set.fontColor[0], palette.ink);
    assert.equal(action.set.backgroundColor[0], palette.subtle);
  }
  const retry = controls(page).find(button => button.label === 'Read again');
  assert.ok(retry);
  retry.press();
  store.usageLimitsBusy = true;
  retry.press();
  assert.deepEqual(ids, ['b']);
});

test('statistics default, quota shortcuts and the saved page are independent of selecting a computer', async () => {
  const store = storeFor([a], await reading([a]));
  const Page = usagePage();
  const page = open(Page, { store, palette: {} });
  assert.equal(page.stats, true);
  page.changePart(false);
  assert.equal(page.lastStats, false);
  const quota = open(Page, { store, palette: {}, lastStats: true, openQuota: true });
  assert.equal(quota.stats, false);
  assert.equal(quota.lastStats, true);
  const saved = open(Page, { store, palette: {}, lastStats: false });
  assert.equal(saved.stats, false);
});

test('credits, cache gaps, currency selection and anonymized exports use the displayed totals', async () => {
  const page = (await reading([a])).page;
  const p = page.summary.days[0].parts;
  Object.assign(p, { input: 10, output: 60, cacheRead: 30, cacheWrite: 20, currencies: [
    { currency: 'USD', cost: 3, cacheSaved: 2 }, { currency: 'CNY', cost: 4, cacheSaved: 1 },
  ] });
  page.hours = null;
  const labels = new Map([['codex', 'Agent 2']]);
  const data = new charts.UsageCharts(page, labels, '', 3);
  assert.equal(data.average, 0.5);
  assert.equal(data.value(types.emptyParts()), null);
  assert.match(data.figure(data.total, 2), /¥4.00 \+ \$3/);
  assert.equal(new charts.UsageCharts(page, labels, '', 2, 'model', 'USD').bars[0].value, 3);
  const json = usageExport(page, 'tokens', 'codex', labels, 'json', now, true).text;
  assert.equal(JSON.parse(json).totals.cacheRate, 0.5);
  assert.doesNotMatch(json, /codex/);
  const csv = usageExport(page, 'tokens', 'codex', labels, 'csv', now, true).text;
  assert.doesNotMatch(csv, /codex/);
  const [header, summary] = csv.split(/\r?\n/);
  assert.equal(summary.split(',')[header.split(',').indexOf('cache_rate_percent')], '50');
});

test('selecting a series keeps the other legends and filters every account of that family', async () => {
  const page = (await reading([a])).page;
  page.hours = null;
  const row = page.summary.days[0];
  const start = page.starts[row.day];
  page.range = { from: start, to: page.calendar.add(2, start) };
  page.starts = [start, page.calendar.add(1, start), page.range.to];
  page.provisional = false;
  page.dailyOnly = false;
  const ids = ['codex', 'codex~two', 'gemini-cli', 'antigravity', 'claude-code'];
  page.summary.agents = ids;
  page.summary.days = ids.map((agentId, i) => ({ ...row, day: 0, agentId, parts: { ...row.parts, input: i + 1 } }));
  page.summary.models = page.summary.days.map(d => ({ ...d, model: 'Example' }));
  page.summary.clock = page.summary.days.map(d => ({ ...d, hour: 7 }));
  for (const [key, expected] of [['codex', 3], ['google', 7], ['claude', 5]]) {
    const chart = new charts.UsageCharts(page, new Map(), '', 0, 'model', '', 'en', ids, key);
    assert.equal(chart.total.input, expected);
    assert.equal(chart.rows[0].parts.input, expected);
    assert.equal(chart.hours[7], expected);
    assert.equal(chart.bars[0].value, expected);
    assert.equal(chart.legends.length, 3);
    assert.deepEqual(chart.bars[0].values, chart.legends.map(s => s.key === key ? expected : 0));
    const selected = charts.seriesPage(page, key);
    const file = usageExport(selected, 'tokens', null, new Map(), 'json', now, false, 'Example');
    assert.equal(JSON.parse(file.text).totals.input, expected);
    assert.equal(JSON.parse(file.text).filters.model, 'Example');
  }
  assert.equal(page.summary.days.length, 5);
});

test('local aliases keep numbers when accounts move or disappear and store no labels', () => {
  const rows = ['a', 'b', 'c'].map(id => ({ group: 'Codex', digest: id.repeat(64) }));
  const book = new names.UsageNumbers('');
  assert.deepEqual([...book.labels(rows.slice(0, 1)).values()], ['Codex']);
  assert.deepEqual([...book.labels(rows.slice(0, 2)).values()], ['Codex 1', 'Codex 2']);
  const next = new names.UsageNumbers(book.save());
  assert.deepEqual([...next.labels([rows[1], rows[2]]).values()], ['Codex 2', 'Codex 3']);
  assert.deepEqual([...next.labels(rows.reverse()).values()], ['Codex 3', 'Codex 2', 'Codex 1']);
});

test('account labels stay separate across computers and ambiguous upgrades', () => {
  const book = new names.UsageNumbers('');
  const previous = 'a'.repeat(64);
  book.labels([{ group: 'Codex', digest: previous }]);
  const labels = book.labels(['b', 'c'].map(id => ({ group: 'Codex', previous, digest: id.repeat(64) })));
  assert.deepEqual([...labels.values()], ['Codex 2', 'Codex 3']);
  const cards = ['west', 'east'].map(hostId => ({ key: hostId, places: [{ hostId, agentId: 'codex' }] }));
  names.publishUsageNames(new Map([['west', 'Codex 2'], ['east', 'Codex 3']]), cards);
  assert.equal(names.usageLogAlias('west', 'codex'), 'Codex 2');
  assert.equal(names.usageLogAlias('east', 'codex'), 'Codex 3');
  names.publishUsageNames(new Map());
  assert.equal(names.usageLogAlias('west', 'codex'), 'Codex');
});

function fakeAccounts(n) {
  return Array.from({ length: n }, (_, i) => {
    const host = computer(a, 'fixture' + i + '@example.invalid', i % 101);
    const c = limits.usageLimitsCards([host]).cards[0];
    const id = i % 3 === 0 ? 'claude-code' : 'codex';
    return { ...c, name: 'Fixture ' + i, key: 'fixture-' + i, agentId: id + '~' + i,
      places: c.places.map(p => ({ ...p, agentId: id + '~' + i, agentName: 'Fixture ' + i, harnessName: id })) };
  });
}

for (const n of [1, 2, 3, 15, 16, 17, 100, 1000]) {
  test('quota layout, privacy and incremental replacement with ' + n + ' accounts', async () => {
    const store = storeFor([a], await reading([a]));
    const cards = fakeAccounts(n);
    store.usageLimits.cards = cards;
    const page = open(usagePage(), { store, openQuota: true, palette: {}, language: 'zh-CN', widthVp: 360 });
    assert.equal(page.columns(), n < 4 || n > 16 ? 1 : 2);
    assert.equal(page.quota.items.size, n);
    if (n >= 17) {
      assert.equal(page.quota.cells.length, n);
      assert.equal(new Set(page.quota.cells.map(c => c.id)).size, n);
      assert.ok(page.quota.height - (page.quota.bandHeight + 5) * page.quota.bands.length <= 212);
      assert.ok(page.rows.totalCount() < 30);
      page.query = 'Fixture ' + (n - 1);
      page.applyFilter();
      assert.equal(page.rows.totalCount(), 1);
    } else {
      assert.match(textOn(page), /Fixture 0/);
      page.toggleNames();
      assert.doesNotMatch(textOn(page), /Fixture|@example.invalid/);
    }
    const first = new quota.QuotaBoard(cards, now);
    const changed = cards.map((card, i) => i === 0 ? { ...card, loginRequired: true } : card);
    const next = new quota.QuotaBoard(changed, now + 1, 'en', false, undefined, first);
    assert.notEqual(next.items.get(cards[0].key), first.items.get(cards[0].key));
    assert.ok(next.items.get(cards[0].key).blocked);
    assert.equal(next.counts[1], 1);
    if (n > 1) assert.equal(next.items.get(cards[1].key), first.items.get(cards[1].key));
  });
}

test('quota status picks and recovery bars partition accounts without moving dates into usage totals', () => {
  const cards = fakeAccounts(1000);
  const board = new quota.QuotaBoard(cards, now);
  assert.equal(board.rows('early', '', '', -1).length, board.counts[3]);
  assert.equal(board.resets.reduce((n, x) => n + x, 0), board.counts[2]);
  for (const [i, count] of board.resets.entries()) assert.equal(board.rows('used', '', '', i).length, count);
  for (const [i, count] of board.dates.entries()) assert.equal(board.rows('date', '', '', i).length, count);
});

test('API-only, mixed and unavailable balances use provider bindings, not agent cost estimates', async () => {
  const store = storeFor([a], await reading([a]));
  const plan = store.usageLimits;
  store.usageLimits = { cards: [], unreported: [] };
  store.usageLimitsPhase = 'empty';
  const provider = (id, total, currency = 'CNY', error) => ({ id, enabled: true, name: id,
    balanceReader: 'deepseek', balance: { total, currency, error } });
  store.hostProvidersByHost = { a: [
    provider('Alpha', 20), provider('Beta', 12, 'USD'), { ...provider('Local', 999), isLocal: true },
    { ...provider('Gamma', 0), balanceReader: undefined },
  ] };
  store.agentProvidersByHost = { a: { codex: { bindings: [{ providerId: 'Alpha' }] } } };
  const page = open(usagePage(), { store, openQuota: true, palette: {} });
  assert.match(textOn(page), /Balance.*¥20.00 \+ \$12.00.*Alpha.*Beta.*Balance unavailable.*Gamma/);
  assert.doesNotMatch(textOn(page), /Local|No plan accounts/);
  assert.deepEqual(page.providers.cards[0].agents, ['codex']);
  assert.match(textOn(page), /1 agent(?!s)/);
  store.hostProvidersByHost.a = [provider('Fail', 7, 'CNY', 'offline'), provider('Out', 0),
    provider('Key', null, 'USD', 'API (HTTP 401)')];
  page.update();
  assert.equal(page.attention, 2);
  assert.match(textOn(page), /Out.*Top up.*Key.*Replace key.*Fail.*Retry/);
  store.usageLimits = plan;
  page.update();
  assert.equal(page.attention, 0);
  assert.match(textOn(page), /Plan quota.*Model providers.*Out/);
  store.usageLimits = { cards: [], unreported: [] };
  store.hostProvidersByHost.a = [{ ...provider('Meter', 0), balanceReader: undefined }];
  page.update();
  assert.match(textOn(page), /Pay as you go.*Meter/);
  page.providers = new ProviderBoard();
  store.hostProvidersByHost.a = [];
  page.update();
  assert.equal(page.second(), 'Plan quota');
});

test('the mini chart highlights its final bar only when it represents today', async () => {
  const page = (await reading([a])).page;
  const colors = [];
  const { UsagePlot } = load('yuyu/parity/UsagePlot.ets', {
    ...charts, ...style, usageNumberFont: () => 'sans-serif',
    RenderingContextSettings: class {}, CanvasRenderingContext2D: class {},
  });
  const plot = open(UsagePlot, { mini: 0, reduceMotion: true });
  plot.ready = true;
  plot.ctx = { width: 76, height: 28, clearRect() {}, fillRect() { colors.push(this.fillStyle); } };
  const { gray, chart } = style.usageStyle(false);
  for (const offset of [0, -1, 1]) {
    const end = page.calendar.add(offset + 1, page.today);
    page.starts = [page.calendar.add(-2, end), page.calendar.add(-1, end), end];
    page.range = { from: page.starts[0], to: end };
    plot.current = new charts.UsageCharts(page);
    plot.paint();
    assert.deepEqual(colors.splice(0), [gray, offset === 0 ? chart[0] : gray]);
  }
});

test('trend headers and series use product names, never the first account name', () => {
  const { UsageStatistics } = load('yuyu/parity/UsageStatistics.ets', { ...numbers, ...charts, ...names });
  const stats = open(UsageStatistics, { language: 'zh-CN' });
  for (const [unit, prefix] of [['hour', '每小时'], ['day', '每天'], ['week', '每周'], ['month', '每月']]) {
    stats.data.unit = unit;
    for (const [index, metric] of [' Token', '请求', '费用', '缓存率'].entries()) {
      stats.index = index;
      assert.equal(stats.label(), prefix + '的' + metric);
    }
  }
  for (const [key, expected] of [['codex', 'Codex'], ['google', 'Google'], ['claude', 'Claude'],
    ['pi', 'Pi'], ['opencode', 'OpenCode'], ['new-agent', 'new-agent']]) {
    const id = key + '~private';
    stats.names = () => new Map([[id, 'Private account']]);
    assert.equal(stats.legendName({ key, agents: [id], color: 1 }), expected);
  }
});

test('the account picker sorts families stably and looks up recent names from the current list', () => {
  const { UsageAccountPicker } = load('yuyu/parity/UsageAccountPicker.ets', {
    ...load('yuyu/parity/UsageRows.ets'), ...load('components/YuyuIcon.ets'), ...words, ...style,
  });
  const options = Array.from({ length: 18 }, (_, i) => ({
    id: 'id-' + i, group: i < 4 ? 'c' : i < 8 ? 'b' : 'a', key: 'key-' + i, name: 'Name ' + i, note: 'Plan',
  }));
  const picker = open(UsageAccountPicker, { recent: ['missing', 'key-5', 'key-3'], read: () => options });
  assert.deepEqual([0, 1, 2].map(i => picker.rows.getData(i).group), ['a', 'c', 'b']);
  assert.deepEqual(picker.viewed.map(row => row.name), ['Name 5', 'Name 3']);
  options[5].name = 'Alias';
  picker.update();
  assert.equal(picker.viewed[0].name, 'Alias');
  picker.query = 'alias';
  picker.update();
  assert.equal(picker.rows.totalCount(), 1);
  assert.equal(picker.viewed.length, 0);
});

test('quota details and the map follow the later recovery when both windows are exhausted', () => {
  const card = fakeAccounts(1)[0];
  const week = { ...plan, window: 'seven_day', label: '7d', usedPercent: 100, resetsAt: now + 86400000 };
  card.limits = [{ ...plan, usedPercent: 100 }, week];
  const item = new quota.QuotaBoard([card], now).items.get(card.key);
  assert.equal(item.focus, '7d Used up');
  assert.equal(item.primary.at, week.resetsAt);
  assert.match(item.note, /^Back in /);
});

test('an earlier runout takes precedence over a fuller short window in both display modes', () => {
  const card = fakeAccounts(1)[0];
  const week = { ...plan, window: 'seven_day', label: '7d', usedPercent: 74, resetsAt: now + 4 * 86400000 };
  card.limits = [{ ...plan, usedPercent: 80, resetsAt: now + 1800000 }, week];
  for (const left of [false, true]) {
    const item = new quota.QuotaBoard([card], now, 'en', left).items.get(card.key);
    assert.equal(item.primary?.percent, left ? 26 : 74);
    assert.equal(item.primary.at, week.resetsAt);
    assert.match(item.note, /^Runs out in /);
  }
});

test('used-up filters group only populated recovery slots for risk and reset sorting', () => {
  const cards = fakeAccounts(17);
  for (const [i, hours] of [2, 1, 2, 96].entries()) {
    cards[i].limits = [{ ...plan, usedPercent: 100, resetsAt: now + hours * 3600000 }];
  }
  const board = new quota.QuotaBoard(cards, now);
  for (const sort of ['risk', 'reset', 'expiry', 'name', 'custom']) {
    const rows = board.rows('used', '', '', -1, board.list(sort, new Map(), ''), sort);
    assert.equal(rows.filter(row => row.kind === 'account').length, 4);
    const groups = rows.filter(row => row.kind === 'recovery');
    assert.deepEqual(groups.map(row => [row.slot, row.count]),
      ['risk', 'reset'].includes(sort) ? [[0, 1], [1, 2], [5, 1]] : []);
  }
});

test('a window menu can target the picked account before the route publishes its focus', async () => {
  const store = storeFor([a], await reading([a]));
  const card = store.usageLimits.cards[0];
  const active = { ...plan, observedAt: Date.now(), resetsAt: Date.now() + 7200000 };
  card.limits = [active];
  const chosen = [];
  const page = open(usagePage(), { store, palette: {}, onFocusChange: value => chosen.push(value) });
  page.getUIContext = () => ({ px2vp: x => x, getComponentUtils: () => ({
    getRectangleById: () => ({ size: { width: 320, height: 60 }, windowOffset: { x: 0, y: 0 } }),
  }) });
  page.showMenu('windows', card.key);
  assert.equal(page.entries().length, 1);
  page.entries()[0].action();
  assert.equal(chosen.pop().window, active);
  page.showMenu('windows');
  assert.deepEqual(page.entries(), []);
});

test('hidden quota cards omit the sign-in label from the picker and drawer', () => {
  const card = { ...fakeAccounts(1)[0], tier: null, plan: null, signInLabel: 'private@example.invalid' };
  const aliases = new Map([[card.key, 'Agent 1']]);
  const item = new quota.QuotaBoard([card], now, 'en', false, aliases).items.get(card.key);
  assert.doesNotMatch(item.subtitle, /private/);
  assert.equal(item.tier, '');
});
