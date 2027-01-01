import { usagePage } from './usage-page-fixture.mjs';
import { ProviderBoard } from '../main/ets/yuyu/parity/ProviderBoard.ts';
import * as names from '../main/ets/yuyu/parity/UsageNames.ts';
import * as quota from '../main/ets/yuyu/parity/QuotaBoard.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { all, controls, load, open, textNodes, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { UsageFeed } from '../main/ets/state/UsageFeed.ts';
import * as limits from '../main/ets/state/UsageLimitsModel.ts';
import * as model from '../main/ets/yuyu/parity/YuyuUsageModel.ts';
import * as tileModel from '../main/ets/yuyu/parity/UsageTileModel.ts';

import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import * as words from '../main/ets/yuyu/parity/YuyuUsageText.ts';
import * as types from '../main/ets/state/UsageTypes.ts';
import * as stats from '../main/ets/components/UsageStats.ts';
import * as numbers from '../main/ets/components/UsageFormat.ts';
import { usageExport } from '../main/ets/components/UsageExport.ts';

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

function storeFor(hosts, usage) {
  const limitHosts = hosts.map((host, index) => computer(host, 'same@example.invalid', 20 + index));
  return {
    hosts, usage, selectedHostId: 'unchanged', usageLimitHosts: limitHosts, usageLimits: limits.usageLimitsCards(limitHosts),
    hostOnline: id => hosts.find(host => host.id === id)?.online === true,
    usageLimitsBusy: false, usageLimitsPhase: 'ready', usageLimitsFailedHosts: [], planLimitDisplayMode: 'used',
  };
}

function press(page, label) {
  const result = controls(page).find(button => button.label.includes(label) &&
    (!button.label.includes('Plan quota') || label === 'Plan quota'));
  assert.ok(result, label + ' in ' + textOn(page));
  result.press();
}

test('opening statistics for one agent starts on its dashboard without changing the global computer', async () => {
  const usage = await reading([a]);
  const store = storeFor([a, b], usage);
  const focus = { account: 'work', places: [{ hostId: 'a', agentId: 'codex' }], window: null };
  const page = open(usagePage(), { store, initialHostId: 'a', focus, palette: {} });
  assert.match(textOn(page), /Trend.*Breakdown/s);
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

test('the quota tile isolates the reading even if the same figure occurs in the account name', async t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const store = storeFor([a], await reading([a]));
  const page = open(usagePage(), { store, palette: {} });
  page.board.fullest.title = 'Studio 20%';
  for (const language of ['en', 'zh-CN']) {
    page.language = language;
    const parts = page.tileParts(false);
    assert.equal(parts.join(''), page.quotaLine());
    assert.ok(parts[0].startsWith('Studio 20%'));
    assert.equal(parts[1], '20%');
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
  const page = open(usagePage({ i18n: { System: { is24HourClock: () => hour24 } } }), {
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
  assert.deepEqual(line(), ['Last read Dec 29, 14:30']);
  page.language = 'zh-CN';
  assert.deepEqual(line(), ['上次读取 12-29 14:30']);
  hour24 = false;
  assert.deepEqual(line(), ['上次读取 12-29 下午2:30']);
  page.language = 'en';
  assert.deepEqual(line(), ['Last read Dec 29, 2:30 PM']);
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
  const page = open(usagePage(), { store: storeFor([a, b], data.usage), input: data, initialHostId: 'b',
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
      assert.equal(style(label).fontFamily?.[0], 'Outfit-SemiBold, sans-serif');
      assert.equal(style(label).fontWeight[0], 600);
      assert.equal(style(label).letterSpacing[0], -0.015 * style(label).fontSize[0]);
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
      const page = open(Page, { ...props, store, onSelectHost: id => selected.push(id) });
      const content = textOn(page);
      assert.ok(content.includes(w.quota));
      assert.match(content, /Codex/);
      assert.doesNotMatch(content, /Studio · Laptop/);
      press(page, w.stats);
      const chart = textOn(page);
      assert.match(chart, language === 'en' ? /Trend.*Breakdown/s : /趋势.*明细/s);
      assert.ok(chart.includes(w.export));
      assert.ok(!chart.includes(w.clear));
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
  const page = open(usagePage(), { store, palette: {}, recordActions: [{ hostId: 'a', logs: true, clear: true }],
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
  assert.match(textOn(page), /Plan window/);
  page.menu = 'windows';
  page.entries()[0].action();
  assert.equal(calls.pop().window, active);
  page.menu = 'export';
  page.entries().find(item => item.name === 'JSON').action();
  const data = JSON.parse(calls.pop().text);
  assert.equal(data.totals.tokens, 35);
  assert.equal(data.filters.host, 'Studio');
  press(page, 'Usage records & logs');
  press(page, 'Clear record');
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
      // The page fixture separates adjacent spans with a space.
      const text = textOn(page).replace(/ +/g, ' ');
      assert.match(text, /本窗口 · 607/);
      assert.match(text, new RegExp('今天 · ' + today + '(?![0-9])'));
      assert.doesNotMatch(text, /30 天 · 607/);
      assert.deepEqual(page.tileParts(true), ['今天 · ', String(today), ' Token']);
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
  const page = open(usagePage({ UsageFilters: props => { filters = props; } }), {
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
  const page = open(usagePage({ UsageFilters: props => { filters = props; } }), {
    store: storeFor([a], usage), palette: {}, onOpenFilters: () => opened++ });
  page.stats = true;
  assert.doesNotMatch(textOn(page), /2026-10-30/);
  assert.deepEqual(filters.agents.map(h => h.value), ['35', '—']);
  assert.equal(filters.allAgentsValue, '35');
  filters.onOpenFilters();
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
  assert.match(textOn(page), /Studio · Reading/);
  store.usageLimitsBusy = false;
  assert.doesNotMatch(textOn(page), /Studio · Reading/);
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


test('quota shortcuts bring an open dashboard back to the quota list', async () => {
  const page = open(usagePage(), { store: storeFor([a], await reading([a])), palette: {} });
  page.changePart(true);
  page.quotaVisit = 2;
  page.revisitQuota();
  assert.equal(page.stats, false);
});

test('hidden account names stay out of exported files', async () => {
  const page = (await reading([a])).page;
  const labels = new Map([['codex', 'Agent 2']]);
  for (const format of ['csv', 'json']) {
    assert.doesNotMatch(usageExport(page, 'tokens', 'codex', labels, format, now, true).text, /codex/);
  }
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
      const content = textOn(page);
      assert.match(content, new RegExp('搜 ' + n + ' 个账号'));
      assert.doesNotMatch(content, /个能用|用得少/);
      if (n === 100) assert.match(content, /全部\s*要处理\s*\d+/);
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

test('a key-only reading is labelled as quota on the tile and provider card', async () => {
  const store = storeFor([a], await reading([a]));
  store.usageLimits = { cards: [], unreported: [] };
  store.usageLimitsPhase = 'empty';
  store.hostProvidersByHost = { a: [{ id: 'p', enabled: true, name: 'Gateway', balanceReader: 'new-api',
    balance: { total: 8, currency: 'USD', scope: 'key' } }] };
  const page = open(usagePage(), { store, openQuota: true, palette: {} });
  assert.match(textOn(page), /Key quota.*\$8.00.*Gateway.*Key quota.*\$8.00\s+left/);
  assert.doesNotMatch(textOn(page), /Balance \$8.00|undefined%|Left in account/);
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

test('hidden quota cards omit the sign-in label from the list and drawer', () => {
  const card = { ...fakeAccounts(1)[0], tier: null, plan: null, signInLabel: 'private@example.invalid' };
  const aliases = new Map([[card.key, 'Agent 1']]);
  const item = new quota.QuotaBoard([card], now, 'en', false, aliases).items.get(card.key);
  assert.doesNotMatch(item.subtitle, /private/);
  assert.equal(item.tier, '');
});

test('narrow quota cards fit short window and login labels beside the ring', async () => {
  const store = storeFor([a], await reading([a]));
  const cards = fakeAccounts(4);
  cards[0].loginRequired = true;
  cards[1].limits = [{ ...plan, usedPercent: 100, observedAt: Date.now(), resetsAt: Date.now() + 3600000 }];
  store.usageLimits.cards = cards;
  const page = open(usagePage(), { store, language: 'zh-CN', openQuota: true, widthVp: 360, palette: {} });
  const labels = textNodes(page);
  for (const label of ['登录过期了', '5 小时']) {
    const attrs = labels.find(node => node.text === label)?.set;
    assert.ok(attrs, label);
    assert.equal(attrs.maxLines?.[0], 1, label);
    assert.ok(attrs.minFontSize[0] < attrs.maxFontSize[0]);
  }
  assert.match(textOn(page), /已用完/);
});

test('the quota tile groups each nonzero reason with its count', async () => {
  const store = storeFor([a], await reading([a]));
  const cards = fakeAccounts(4);
  cards[0].loginRequired = true;
  cards[1].subscription = { renews: false, stoppedAt: now };
  store.usageLimits.cards = cards;
  const page = open(usagePage(), { store, openQuota: true, palette: {}, language: 'zh-CN' });
  assert.deepEqual(page.quota.reasons, ['已停 1', '要登录 1']);
  const text = textOn(page);
  assert.match(text, /已停 1\s*·\s*要登录 1/);
  const parts = textNodes(page).map(node => node.text).filter(label => /已停 1|要登录 1/.test(label));
  assert.deepEqual(parts, ['已停 1\u00a0·', '要登录 1']);
  assert.doesNotMatch(text, /快到期/);
  const day = new Date(now + 86400000).toISOString().slice(0, 10);
  cards[2].subscription = { renews: false, date: { day, source: 'exact', checkedAt: now } };
  cards[3].loginRequired = true;
  const board = new quota.QuotaBoard(cards, now, 'zh-CN');
  assert.deepEqual(board.reasons, ['已停 1', '要登录 2', '快到期 1']);
  assert.deepEqual(new quota.QuotaBoard(cards, now, 'zh-CN', false, undefined, board).reasons, board.reasons);
  assert.deepEqual(new quota.QuotaBoard(fakeAccounts(2), now).reasons, []);
});

test('the original tiles and dashboard share quota attention with the list', async () => {
  const store = storeFor([a], await reading([a]));
  store.usageLimits.cards = fakeAccounts(15);
  store.usageLimits.cards[0].loginRequired = true;
  const page = open(usagePage(), { store, openQuota: true, palette: {} });
  assert.equal(page.quota.counts[1], 1);
  assert.deepEqual(page.tileParts(false), ['', '1', ' account needs attention']);
  assert.match(textOn(page).replace(/ +/g, ' '), /Usage statistics.*Plan quota.*1 account needs attention.*15 accounts.*Most at risk/);
  const snapshot = page.quota;
  press(page, 'Usage statistics');
  assert.match(textOn(page), /Trend.*Breakdown/s);
  assert.equal(page.quota, snapshot);
  press(page, 'Plan quota');
  assert.equal(page.quota, snapshot);
});

test('the balance tile keeps readable totals when a different provider needs attention', async () => {
  const store = storeFor([a], await reading([a]));
  store.usageLimits = { cards: [], unreported: [] };
  store.usageLimitsPhase = 'empty';
  store.hostProvidersByHost = { a: [0, 20, 12].map((total, i) => ({
    enabled: true, id: 'p' + i, name: 'Vendor ' + i, presetId: 'vendor-' + i, balanceReader: 'custom',
    balance: { total, currency: i === 2 ? 'USD' : 'CNY' },
  })) };
  const page = open(usagePage(), { store, openQuota: true, palette: {} });
  const text = textOn(page);
  assert.match(text, /Balance.*¥20.00 \+ \$12.00.*3 model providers · 1 needs attention.*Vendor 0/);
  assert.equal(text.split('¥20.00 + $12.00').length, 2);
  const nodes = textNodes(page);
  for (const value of ['¥20.00 + $12.00', '¥20.00', '$12.00']) {
    assert.equal(nodes.find(node => node.text === value)?.set.fontFamily?.[0], 'Outfit-SemiBold, sans-serif');
  }
  assert.equal(nodes.find(node => node.text === 'Vendor 0').set.fontFamily, undefined);
});

test('a late matching usage snapshot restores quota and subsequent range changes reuse it', async () => {
  const current = input([a], await reading([a]), 'ready');
  current.limits.cards = fakeAccounts(17);
  const data = { ...current, usage: null };
  const page = open(usagePage(), { store: storeFor([a], current.usage), palette: {}, readInput: () => data });
  assert.equal(page.board.accounts.length, 0);
  data.usage = current.usage;
  page.update();
  assert.ok(page.board.accounts.length);
  const accounts = page.board.accounts;
  const quota = page.quota;
  data.usage = { ...current.usage, range: { kind: 'days', days: 7 } };
  page.update();
  assert.equal(page.board.accounts, accounts);
  assert.equal(page.quota, quota);
});

test('the original dashboard uses masked labels only when names are hidden', async () => {
  let shown;
  const page = open(usagePage({ UsageDashboard: props => { shown = props; } }), {
    store: storeFor([a], await reading([a])), palette: {},
  });
  page.changePart(true);
  textOn(page);
  assert.deepEqual(shown.agentNames ?? {}, {});
  page.toggleNames();
  textOn(page);
  assert.equal(shown.agentNames?.codex, page.board.names.get('codex'));
  assert.ok(shown.agentNames?.codex);
});

test('one turn using two models counts once per agent and once per model', () => {
  const row = { agentId: 'codex', day: 0, parts: { ...types.emptyParts(), input: 8, turns: 1 } };
  const page = { starts: [10], range: { from: 10, to: 20 }, scope: 'kettu',
    summary: { days: [row], models: ['first', 'second'].map(model => ({ ...row, model })) } };
  assert.equal(stats.usageBreakdown(page, 'agent', 'requests')[0].value, 1);
  assert.deepEqual(stats.usageBreakdown(page, 'model', 'requests').map(r => r.value), [1, 1]);
});

test('Codex credits follow the computer with the newest limits', () => {
  const first = computer(a, 'same@example.org', 30);
  const latest = computer(b, 'same@example.org', 80);
  first.agents[0].balances = [{ label: 'Balance', amount: 50, currency: 'credits' }];
  latest.agents[0].balances = [{ label: 'Balance', amount: 0, currency: 'credits' }];
  const card = () => limits.usageLimitsCards([first, latest]).cards[0];
  assert.equal(card().readOn, 'b');
  assert.equal(card().balances[0].amount, 0);
  delete latest.agents[0].balances;
  assert.deepEqual(card().balances, []);
});

test('new and legacy New API copies show one quota card and never add the old amount to the wallet', async () => {
  const provider = (total, fetchedAt, scope) => ({
    id: 'p', name: 'Gateway', enabled: true, last4: '1234', endpoints: { openaiChat: 'https://api.example/v1' },
    balanceReader: 'new-api', balance: { total, fetchedAt, currency: 'USD', scope },
  });
  for (const hosts of [[a, b], [b, a]]) {
    const store = storeFor(hosts, await reading(hosts));
    store.usageLimits = { cards: [], unreported: [] };
    store.usageLimitsPhase = 'empty';
    store.hostProvidersByHost = { a: [provider(8, 2, 'key')], b: [provider(12, 1)] };
    const page = open(usagePage(), { store, openQuota: true, palette: {} });
    assert.equal(page.providers.cards.length, 1);
    assert.match(textOn(page), /Key quota.*\$8.00.*Gateway.*Key quota.*\$8.00/);
    store.hostProvidersByHost.a.push({ ...provider(30, 2, 'account'), id: 'w', name: 'Wallet',
      endpoints: { openaiChat: 'https://different.example/v1' } });
    page.update();
    assert.equal(page.providers.cards.length, 2);
    assert.equal(page.providers.total, '$30.00');
    assert.match(textOn(page), /Balance.*\$30.00/);
    assert.doesNotMatch(textOn(page), /\$12.00|\$42.00/);
    assert.equal(store.hostProvidersByHost.b[0].balance.scope, undefined);
  }
});


test('usageBoard spark carries 30 ordered daily totals ending at today, and stays empty for windows or zero usage', async () => {
  let state;
  const feed = new UsageFeed(async (_id, method, params) => {
    if (method === 'usage.status') return { fromComputer: false, unavailable: false, logs: [], recordSince: now };
    if (method !== 'usage.summary') return null;
    const todayIndex = params.dayStarts.indexOf(params.from);
    return {
      days: [
        { day: todayIndex - 29, agentId: 'codex', input: 10 },
        { day: todayIndex - 2, agentId: 'codex', input: 25 },
        { day: todayIndex, agentId: 'codex', input: 40 },
      ],
      models: [{ day: todayIndex, agentId: 'codex', model: 'example', input: 40 }],
      projects: [], agents: ['codex'], pricesAsOf: '', sources: {}, first: params.from, clock: [],
    };
  }, value => { state = value; }, undefined, () => now);
  try {
    feed.open([a]);
    await new Promise(resolve => setImmediate(resolve));
  } finally {
    feed.close();
  }
  const board = model.usageBoard(input([a], state, 'ready'), '', '', now);
  assert.equal(board.spark.length, 30);
  assert.equal(board.spark[0], 10);
  assert.equal(board.spark[1], 0);
  assert.equal(board.spark[27], 25);
  assert.equal(board.spark[28], 0);
  assert.equal(board.spark[29], board.today);
  assert.equal(board.spark[29], 40);
  assert.equal(board.spark.reduce((s, n) => s + n, 0), board.month);

  // Zero usage -> empty spark
  const emptyBoard = model.usageBoard(input([a], await reading([a], '', true), 'empty'), '', '', now);
  assert.deepEqual(emptyBoard.spark, []);

  // Reading / failed -> empty spark
  assert.deepEqual(model.usageBoard(input([a], null, 'reading'), '', '', now).spark, []);
  assert.deepEqual(model.usageBoard(input([a], await reading([a], a.id), 'failed'), '', '', now).spark, []);

  // PlanCalendar window -> empty spark
  const focus = { account: 'sub', places: [], window: { window: 'seven_day', resetsAt: now + 3600000 } };
  const calendar = model.usageCalendar(state.page.calendar, focus);
  let winUsage;
  const winFeed = new UsageFeed(async (_, method) => {
    if (method !== 'usage.summary') return null;
    return {
      days: [{ day: 0, agentId: 'codex', input: 120 }],
      models: [], projects: [], agents: ['codex'], pricesAsOf: '', sources: {}, clock: [],
    };
  }, value => { winUsage = value; }, () => calendar, () => now);
  try {
    winFeed.open([a]);
    await new Promise(resolve => setImmediate(resolve));
  } finally {
    winFeed.close();
  }
  const winBoard = model.usageBoard(input([a], winUsage, 'ready'), '', '', now);
  assert.equal(winBoard.windowTotal, 120);
  assert.deepEqual(winBoard.spark, []);
});


test('usageSparkBars scales 30 daily bars with minimum height 3, 0.78 fill width and today highlight', () => {
  assert.deepEqual(tileModel.usageSparkBars([], 134), []);
  assert.deepEqual(tileModel.usageSparkBars(new Array(30).fill(0), 134), []);
  const values = new Array(30).fill(0);
  values[0] = 50;
  values[15] = 100;
  values[29] = 1;
  const bars = tileModel.usageSparkBars(values, 150, 34);
  assert.equal(bars.length, 30);
  assert.equal(bars[0].width, 5 * 0.78);
  assert.equal(bars[0].height, 17);
  assert.equal(bars[1].height, 3);
  assert.equal(bars[1].y, 31);
  assert.equal(bars[15].height, 34);
  assert.equal(bars[15].y, 0);
  assert.equal(bars[29].height, 3);
  assert.equal(bars[29].today, true);
  assert.equal(bars.filter(bar => bar.today).length, 1);
});

test('usageTileRingPlan fits counts, screen widths and text sizes without overflowing tile content width', () => {
  const counts = [0, 1, 2, 3, 4, 15, 1000];
  const widths = [320, 360, 390, 430, 760];
  for (const width of widths) {
    for (let step = 0; step <= 6; step++) {
      const inner = tileModel.usageTileInnerWidth(width, step);
      for (const count of counts) {
        const plan = tileModel.usageTileRingPlan(count, inner, step);
        assert.equal(plan.visible + plan.more, count, `sum mismatch w=${width} step=${step} n=${count}`);
        assert.ok(plan.width <= inner, `overflow w=${width} step=${step} n=${count}: ${plan.width} > ${inner}`);
        if (count === 0) {
          assert.equal(plan.visible, 0);
          assert.equal(plan.more, 0);
        } else {
          assert.ok(plan.visible >= 1);
          assert.ok(plan.more === 0 || plan.more >= 2);
        }
      }
    }
  }
  // 360vp default font fits 3 rings + "+12" for 15 accounts.
  const at360 = tileModel.usageTileRingPlan(15, tileModel.usageTileInnerWidth(360, 2), 2);
  assert.equal(at360.visible, 3);
  assert.equal(at360.more, 12);
  // Narrower 320vp or larger font step=3 reduces visible rings and updates remainder.
  const at320 = tileModel.usageTileRingPlan(15, tileModel.usageTileInnerWidth(320, 2), 2);
  assert.equal(at320.visible, 2);
  assert.equal(at320.more, 13);
  const at360Step3 = tileModel.usageTileRingPlan(15, tileModel.usageTileInnerWidth(360, 3), 3);
  assert.equal(at360Step3.visible, 2);
  assert.equal(at360Step3.more, 13);
  // Stacked large text at 360vp step=5 uses full row width.
  const at360Step5 = tileModel.usageTileRingPlan(15, tileModel.usageTileInnerWidth(360, 5), 5);
  assert.equal(at360Step5.visible, 5);
  assert.equal(at360Step5.more, 10);
  // Wide 760vp uses the 8-slot tier (7 rings + "+8").
  const at760 = tileModel.usageTileRingPlan(15, tileModel.usageTileInnerWidth(760, 2), 2);
  assert.equal(at760.visible, 7);
  assert.equal(at760.more, 8);
});

test('usageTileRing helpers format stopped, login, reading, unread, used and remaining states', () => {
  const base = fakeAccounts(5);
  base[0].limits = [{ ...plan, usedPercent: 35 }];
  base[1].subscription = { renews: false, stoppedAt: now };
  base[2].loginRequired = true;
  base[3].state = 'reading';
  base[3].limits = [];
  base[4].state = 'failed';
  base[4].limits = [];

  for (const left of [false, true]) {
    const board = new quota.QuotaBoard(base, now, 'en', left);
    const items = base.map(card => board.items.get(card.key));

    assert.equal(tileModel.usageTileRingArcs(items[0]).length, 1);
    assert.equal(tileModel.usageTileRingLabel(items[0], 'en'), left ? '65%' : '35%');
    assert.equal(tileModel.usageTileRingLabel(items[0], 'zh-CN'), left ? '65%' : '35%');
    assert.equal(tileModel.usageTileRingTone(items[0]), 'normal');

    assert.equal(tileModel.usageTileRingArcs(items[1]).length, 0);
    assert.equal(tileModel.usageTileRingEmpty(items[1]), true);
    assert.equal(tileModel.usageTileRingLabel(items[1], 'en'), 'Ended');
    assert.equal(tileModel.usageTileRingLabel(items[1], 'zh-CN'), '停了');
    assert.equal(tileModel.usageTileRingTone(items[1]), 'stopped');

    assert.equal(tileModel.usageTileRingArcs(items[2]).length, 0);
    assert.equal(tileModel.usageTileRingEmpty(items[2]), true);
    assert.equal(tileModel.usageTileRingLabel(items[2], 'en'), 'Sign in');
    assert.equal(tileModel.usageTileRingLabel(items[2], 'zh-CN'), '登录');
    assert.equal(tileModel.usageTileRingTone(items[2]), 'login');

    assert.equal(tileModel.usageTileRingArcs(items[3]).length, 0);
    assert.equal(tileModel.usageTileRingEmpty(items[3]), false);
    assert.equal(tileModel.usageTileRingLabel(items[3], 'en'), '…');

    assert.equal(tileModel.usageTileRingArcs(items[4]).length, 0);
    assert.equal(tileModel.usageTileRingEmpty(items[4]), true);
    assert.equal(tileModel.usageTileRingLabel(items[4], 'en'), '–');
  }
});


test('usage top tiles stretch side-by-side with minHeight 156, stack for large text, and render accessible spark and rings', async () => {
  const store = storeFor([a], await reading([a]));
  store.usageLimits.cards = fakeAccounts(15);
  const page = open(usagePage(), { store, openQuota: true, palette: { limitOk: '#2A78D6', lineStrong: '#29000000' }, widthVp: 360 });
  const text = textOn(page);
  assert.match(text, /\+12/);
  // Side-by-side Flex uses ItemAlign.Stretch and tiles enforce minHeight 156.
  const flexNodes = all(page, 'Flex');
  assert.ok(flexNodes.length >= 1);
  const columns = all(page, 'Column');
  const tileColumns = columns.filter(set => set.constraintSize?.[0]?.minHeight === 156 && set.accessibilitySelected !== undefined);
  assert.equal(tileColumns.length, 2, 'both tiles must have minHeight 156');
  assert.equal(tileColumns[0].justifyContent?.[0], 'FlexAlign.SpaceBetween');
  assert.equal(tileColumns[1].justifyContent?.[0], 'FlexAlign.SpaceBetween');
  // Sparkline canvas has accessibilityLevel no; rings container hides descendants from screen reader.
  const sparkCanvas = all(page, 'Canvas').find(set => set.width?.[0] === '100%' && set.height?.[0] === 34);
  assert.ok(sparkCanvas, 'usage sparkline Canvas (height 34) must be rendered');
  assert.equal(sparkCanvas.accessibilityLevel?.[0], 'no');
  const hiddenRingRow = all(page, 'Row').find(set => set.accessibilityLevel?.[0] === 'no-hide-descendants');
  assert.ok(hiddenRingRow, 'quota rings row must hide descendants from screen reader');

  // Stacked when textSizeIndex > 3 (step 5 at 360vp shows 5 rings + "+10").
  page.textSizeIndex = 5;
  assert.match(textOn(page), /\+10/);

  // Hidden account names do not affect rings or leak account names.
  page.textSizeIndex = 2;
  page.toggleNames();
  const masked = textOn(page);
  assert.match(masked, /\+12/);
  assert.doesNotMatch(masked, /Fixture|@example\.invalid/);

  // Balance-only mode hides rings.
  store.usageLimits = { cards: [], unreported: [] };
  store.usageLimitsPhase = 'empty';
  store.hostProvidersByHost = { a: [{ id: 'p', enabled: true, name: 'DeepSeek', balanceReader: 'deepseek',
    balance: { total: 20, currency: 'CNY' } }] };
  page.update();
  assert.equal(page.lastBalance, true);
  assert.equal(all(page, 'Row').find(set => set.accessibilityLevel?.[0] === 'no-hide-descendants'), undefined);

  // Zero usage omits sparkline Canvas without leaving a placeholder.
  const emptyPage = open(usagePage(), { store: storeFor([a], await reading([a], '', true)), palette: {}, widthVp: 360 });
  assert.equal(all(emptyPage, 'Canvas').find(set => set.width?.[0] === '100%' && set.height?.[0] === 34), undefined);
});

test('usage top tiles pad the text block by 8 only when a spark chart or rings sit underneath', async () => {
  const textBottomPaddings = page => {
    const columns = all(page, 'Column');
    const out = [];
    for (let i = 0; i < columns.length; i++) {
      if (columns[i].constraintSize?.[0]?.minHeight === 156 && columns[i].accessibilitySelected !== undefined) {
        const textBlock = columns[i + 1];
        assert.equal(textBlock.alignItems?.[0], 'HorizontalAlign.Start');
        assert.equal(textBlock.width?.[0], '100%');
        out.push(textBlock.padding?.[0]?.bottom ?? 0);
      }
    }
    return out;
  };

  // Both tiles have visuals (spark chart + quota rings) -> [8, 8].
  const store = storeFor([a], await reading([a]));
  store.usageLimits.cards = fakeAccounts(4);
  const page = open(usagePage(), { store, openQuota: true, palette: {}, widthVp: 390 });
  assert.deepEqual(textBottomPaddings(page), [8, 8]);

  // Balance-only right tile has no rings -> [8, 0].
  store.usageLimits = { cards: [], unreported: [] };
  store.usageLimitsPhase = 'empty';
  store.hostProvidersByHost = { a: [{ id: 'p', enabled: true, name: 'DeepSeek', balanceReader: 'deepseek',
    balance: { total: 20, currency: 'CNY' } }] };
  page.update();
  assert.equal(page.lastBalance, true);
  assert.deepEqual(textBottomPaddings(page), [8, 0]);

  // Zero usage on left tile (no spark chart), quota rings on right tile -> [0, 8].
  const emptyUsageStore = storeFor([a], await reading([a], '', true));
  emptyUsageStore.usageLimits.cards = fakeAccounts(1);
  const emptyUsagePage = open(usagePage(), { store: emptyUsageStore, openQuota: true, palette: {}, widthVp: 360 });
  assert.deepEqual(textBottomPaddings(emptyUsagePage), [0, 8]);

  // Zero usage and no quota accounts -> [0, 0].
  emptyUsageStore.usageLimits = { cards: [], unreported: [] };
  emptyUsageStore.usageLimitsPhase = 'empty';
  emptyUsagePage.update();
  assert.deepEqual(textBottomPaddings(emptyUsagePage), [0, 0]);
});

test('quota tile rings show stopped, login, reading, unread, used and left states on the page', async t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const store = storeFor([a], await reading([a]));
  const cards = fakeAccounts(5);
  cards[0].subscription = { renews: false, stoppedAt: now };
  cards[1].loginRequired = true;
  cards[2].limits = [{ ...plan, usedPercent: 30, resetsAt: now + 3600000 }];
  cards[3].state = 'reading';
  cards[3].limits = [];
  cards[4].state = 'failed';
  cards[4].limits = [];
  store.usageLimits.cards = cards;
  const page = open(usagePage(), { store, openQuota: true, palette: {}, widthVp: 760, language: 'zh-CN' });
  const zhText = textOn(page);
  assert.match(zhText, /停了/);
  assert.match(zhText, /登录/);
  assert.match(zhText, /30%/);
  assert.match(zhText, /…/);
  assert.match(zhText, /–/);

  // Switch to English + remaining display mode.
  page.language = 'en';
  store.planLimitDisplayMode = 'left';
  page.update();
  const enText = textOn(page);
  assert.match(enText, /Ended/);
  assert.match(enText, /Sign in/);
  assert.match(enText, /70%/);
  assert.match(enText, /…/);
  assert.match(enText, /–/);
  const marks = all(page, 'AgentMark');
  assert.ok(marks.some(set => set.grayscale?.[0] === 1 && set.opacity?.[0] === 0.45), 'blocked ring icon must be gray and dimmed');
  assert.ok(marks.some(set => set.grayscale?.[0] === 0 && set.opacity?.[0] === 1), 'normal ring icon must keep full color and opacity');
});

test('quota tile rings follow sort changes (reset and custom) and cache ordering for 1000 accounts', async t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const store = storeFor([a], await reading([a]));
  const cards = fakeAccounts(4);
  // Make risk order distinct from soonest-reset order and custom order.
  cards[0].limits = [{ ...plan, usedPercent: 95, resetsAt: now + 4 * 3600000 }];
  cards[1].limits = [{ ...plan, usedPercent: 15, resetsAt: now + 1 * 3600000 }];
  cards[2].limits = [{ ...plan, usedPercent: 50, resetsAt: now + 3 * 3600000 }];
  cards[3].limits = [{ ...plan, usedPercent: 30, resetsAt: now + 2 * 3600000 }];
  store.usageLimits.cards = cards;
  const page = open(usagePage(), { store, openQuota: true, palette: {}, widthVp: 760 });
  assert.deepEqual(page.tileRings.map(item => item.id), page.cards().map(card => card.key));
  assert.deepEqual(page.tileRings.map(item => item.id), [cards[0].key, cards[2].key, cards[3].key, cards[1].key]);

  // Switch to soonest reset -> order follows reset time.
  page.selectSort('reset');
  assert.deepEqual(page.tileRings.map(item => item.id), [cards[1].key, cards[3].key, cards[2].key, cards[0].key]);

  // Switch to custom order -> order follows saved keys.
  page.ids = new Map(cards.map((card, i) => [card.key, 'id-' + i]));
  page.saved = ['id-3', 'id-1', 'id-0', 'id-2'].join('\n');
  page.selectSort('custom');
  assert.deepEqual(page.tileRings.map(item => item.id), [cards[3].key, cards[1].key, cards[0].key, cards[2].key]);

  // 1000 accounts: repeated renders do not re-sort quota.list.
  const bigStore = storeFor([a], await reading([a]));
  bigStore.usageLimits.cards = fakeAccounts(1000);
  const bigPage = open(usagePage(), { store: bigStore, openQuota: true, palette: {}, widthVp: 360 });
  let listCalls = 0;
  const origList = bigPage.quota.list.bind(bigPage.quota);
  bigPage.quota.list = (...args) => { listCalls++; return origList(...args); };
  textOn(bigPage);
  bigPage.widthVp = 390;
  textOn(bigPage);
  bigPage.changePart(true);
  textOn(bigPage);
  bigPage.changePart(false);
  textOn(bigPage);
  assert.equal(listCalls, 0, 'redraws without quota/sort/custom change must not re-sort 1000 accounts');
  bigPage.selectSort('reset');
  assert.ok(listCalls >= 1, 'sort change must recompute tile preview');
});
