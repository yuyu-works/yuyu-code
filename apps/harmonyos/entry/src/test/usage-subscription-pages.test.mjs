import { ProviderBoard, balanceAmount } from '../main/ets/yuyu/parity/ProviderBoard.ts';
import { secondTab } from '../main/ets/yuyu/parity/UsageBalances.ts';
import { QuotaBoard } from '../main/ets/yuyu/parity/QuotaBoard.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { all, controls, load, mountedComponent, open, textOn } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { launch } from './external-arrival.mjs';
import { ShellNav } from '../main/ets/yuyu/parity/YuyuShellNav.ts';
import { shellRouteFor } from '../main/ets/yuyu/parity/YuyuShellModel.ts';
import { reportedPlans, UsageLimitsFeed } from '../main/ets/state/UsageLimitsFeed.ts';
import { UsageFeed } from '../main/ets/state/UsageFeed.ts';
import { UsageCalendar } from '../main/ets/state/UsageCalendar.ts';
import * as usage from '../main/ets/yuyu/parity/YuyuUsageModel.ts';
import * as usageWords from '../main/ets/yuyu/parity/YuyuUsageText.ts';
import * as model from '../main/ets/state/UsageLimitsModel.ts';
import * as format from '../main/ets/state/UsageLimitsFormat.ts';

import * as subscriptions from '../main/ets/state/UsageSubscriptions.ts';
import * as subscriptionText from '../main/ets/state/UsageSubscriptionText.ts';

const now = new Date(2026, 11, 25, 12).getTime();
const props = { palette: {}, language: 'zh-CN', now, subscriptionDates: true };
const host = { hostId: 'one', hostName: 'Laptop', connected: true, agentName: 'Studio', agentId: 'claude-code~a', harnessName: 'Claude' };
const plan = (day, source = 'exact') => ({ date: { day, source }, renews: source === 'estimated' });
function card(extra = {}) {
  return { key: 'a', id: 'a', name: 'Studio', agentId: host.agentId, hostId: host.hostId, provider: false,
    plan: 'Claude Max', tier: 'Max', email: 'example@example.invalid', limits: [], balances: [], resets: null,
    state: 'notYet', readAt: null, places: [host], targets: [host], subscription: plan('2026-12-25'), ...extra };
}
function pages(extra = {}) {
  const parts = { ...model, ...format, ...subscriptions, ...subscriptionText, ...usageWords,
    i18n: { System: { is24HourClock: () => true } },
    scaledFont: size => size, usageLimitsColor: () => '', ...extra };
  Object.assign(parts, load('components/UsageSubscriptionRow.ets', parts));
  Object.assign(parts, load('components/UsageSubscriptionPanel.ets', parts));
  return { ...parts, ...load('components/UsageLimitsSection.ets', parts), ...load('components/UsageLimitsAccountPage.ets', parts) };
}

test('the plan heading and account detail use the computer that last read the limits', () => {
  const at = new Date(2026, 11, 24, 14, 30).getTime();
  const second = { ...host, hostId: 'two', hostName: 'Studio Mac', connected: false };
  const item = card({ readAt: at, readOn: second.hostId, places: [host, second], state: 'ready',
    limits: [{ window: 'weekly', label: '7d', usedPercent: 34, state: 'ok', observedAt: at }] });
  const older = card({ id: 'old', key: 'old', readAt: at - 60000, readOn: host.hostId });
  let hour24 = true;
  const parts = pages({ i18n: { System: { is24HourClock: () => hour24 } } });
  const list = open(parts.UsageLimitsSection, { ...props, cards: [older, item] });
  const detail = open(parts.UsageLimitsAccountPage, { ...props, card: item, hostsCount: 2 });
  assert.match(textOn(list), /已离线 · 上次读取 12-24 14:30/);
  assert.match(textOn(detail), /Studio Mac · 已离线 · 上次读取 12-24 14:30/);
  second.connected = true;
  hour24 = false;
  for (const view of [list, detail]) {
    view.language = 'en';
    view.now = at + 60000;
    assert.match(textOn(view), /Last read 2:30 PM/);
    assert.doesNotMatch(textOn(view), /Offline · Last read/);
  }
});

test('a first read and its retry never claim there are no accounts', () => {
  let retries = 0;
  const list = open(pages().UsageLimitsSection, { ...props, phase: 'reading', busy: true, onRetry: () => retries++ });
  assert.match(textOn(list), /正在读取/);
  assert.doesNotMatch(textOn(list), /还没有/);
  Object.assign(list, { phase: 'failed', failedHosts: ['Laptop'], busy: false });
  assert.match(textOn(list), /Laptop.*无法读取|无法读取.*Laptop/);
  controls(list).find(c => c.label === '重试').press();
  assert.equal(retries, 1);
  Object.assign(list, { phase: 'offline', failedHosts: [] });
  assert.match(textOn(list), /离线/);
  Object.assign(list, { phase: 'unreported', unreported: [{ name: 'Bot' }] });
  assert.match(textOn(list), /Bot 未报告额度/);
  assert.doesNotMatch(textOn(list), /还没有/);
  Object.assign(list, { phase: 'empty', unreported: [] });
  assert.match(textOn(list), /还没有/);
});

test('same-key date, login, stop and recovery redraw the row, click target and account together', () => {
  let selected;
  const { UsageLimitsSection, UsageLimitsAccountPage } = pages();
  const list = open(UsageLimitsSection, { ...props, onOpenCard: item => { selected = item; } });
  const detail = open(UsageLimitsAccountPage, { ...props, card: card() });
  for (const [extra, words] of [
    [{}, /今天到期/],
    [{ subscription: plan('2026-12-29') }, /12月29日/],
    [{ loginRequired: true, loginHosts: ['Laptop'] }, /登录过期/],
    [{ subscription: { ...plan('2026-12-29'), stoppedAt: now, renews: true }, loginRequired: true }, /已停/],
    [{ subscription: plan('2027-01-02', 'user') }, /你填的/],
  ]) {
    list.cards = [card(extra)];
    detail.card = list.cards[0];
    assert.match(textOn(list), words);
    assert.match(textOn(detail), extra.loginRequired && extra.subscription ? /12月25日停了/ :
      extra.loginRequired || extra.subscription ? words : /12月25日到期/);
    controls(list).find(c => c.label.includes('Studio')).press();
    assert.deepEqual(selected, detail.card);
  }
  detail.card = null;
  assert.match(textOn(detail), /暂无套餐限额/);
  assert.doesNotMatch(textOn(detail), /你填的/);
});

test('across midnight the same account updates expiry and the past-date warning without reopening', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: new Date(2026, 11, 26, 23, 59).getTime() });
  let picker;
  const parts = pages({ CalendarPickerDialog: { show: args => { picker = args; } } });
  const current = () => card({ subscription: plan('2026-12-27') });
  const store = { usageLimits: { cards: [current()] }, hosts: [host], openUsage() { feed.open([]); },
    refreshUsageLimit: async () => { store.usageLimits = { cards: [current()] }; } };
  const feed = new UsageFeed(async () => null, usage => { store.usage = usage; });
  t.after(() => feed.close());
  const { UsageTabView } = load('pages/UsageTabView.ets', { ...model, ...parts, SUBSCRIPTION_DATES: true,
    usageText: format.usageLimitsText, loadUsageFilterSelection: () => ({}) });
  const tab = open(UsageTabView, { store, strings: { language: 'zh-CN' }, palette: {} });
  tab.build = tab.Account;
  tab.accountKey = 'a';
  const detail = mountedComponent(tab, parts.UsageLimitsAccountPage);
  assert.match(textOn(tab), /12月27日到期.*还有 1 天/);
  const previous = store.usage;
  t.mock.timers.tick(120000);
  assert.notEqual(store.usage, previous);
  assert.match(textOn(tab), /12月27日到期.*今天到期/);
  await tab.refreshAccount();
  assert.equal(mountedComponent(tab, parts.UsageLimitsAccountPage), detail);
  controls(tab).find(c => c.label.includes('改日期')).press();
  picker.onAccept(new Date(2026, 11, 26));
  const words = textOn(tab);
  assert.deepEqual([words.includes('今天到期'), words.includes('已经过了')], [true, true]);
  assert.doesNotMatch(words, /12月27日到期.*还有 1 天/);
  t.mock.timers.setTime(new Date(2026, 11, 28, 9).getTime());
  feed.tick();
  assert.match(textOn(tab), /12月27日过了.*选了 12月26日.*已经过了/);
});

test('risk summary replaces the fullest window above the sorted groups', t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const rows = [
    { name: 'Eight', subscription: plan('2027-01-02') },
    { name: 'Past', subscription: plan('2026-12-24') },
    { name: 'Login', loginRequired: true, loginHosts: ['Laptop'] },
    { name: 'Week', subscription: plan('2027-01-01') },
    { name: 'Stop', loginRequired: true, subscription: { renews: true, stoppedAt: now } },
    { name: 'Spent', subscription: undefined, limits: [{ window: 'five_hour', label: '5h',
      state: 'reached', usedPercent: 100, observedAt: now, resetsAt: now + 4000 }] },
    { name: 'Auto', subscription: plan('2026-12-25', 'estimated') },
    { name: 'Today' },
  ];
  const list = open(pages().UsageLimitsSection, { ...props, cards: rows.map(r => card({ ...r, id: r.name, key: r.name })) });
  const words = textOn(list);
  assert.doesNotMatch(words, /个账号要你处理/);
  const { UsageTabView } = load('pages/UsageTabView.ets', { ...pages(), SUBSCRIPTION_DATES: true,
    loadUsageFilterSelection: () => ({}) });
  const tab = Object.assign(new UsageTabView.struct(), { store: { usageLimits: { cards: list.cards } },
    strings: { language: 'zh-CN' }, palette: {}, font: size => size });
  tab.build = tab.Headline;
  assert.match(textOn(tab), /4 个账号要你处理.*已停 1.*要登录 1.*快到期 2/);
  assert.match(words, /Stop.*Login.*Week.*7 天后到期.*Today.*今天到期.*其余.*Spent.*100%.*Eight/);
  assert.match(words, /12月24日过了.*还没核对/);
  assert.match(words, /约12月25日/);
});

test('the calendar preserves the chosen local day and warns before saving a past date, with independent clears', async () => {
  let picker;
  const writes = [];
  const { UsageLimitsAccountPage } = pages({ CalendarPickerDialog: { show: args => { picker = args; } } });
  const detail = open(UsageLimitsAccountPage, { ...props, card: card({ subscription: { renews: false } }),
    onSaveSubscription: async (key, patch) => { writes.push([key, patch]); return []; } });
  const press = label => controls(detail).find(c => c.label.includes(label)).press();
  assert.match(textOn(detail), /填到期日/);
  press('填到期日');
  picker.onAccept(new Date(2024, 1, 29));
  assert.match(textOn(detail), /已经过了/);
  assert.deepEqual(writes, []);
  await press('保存');
  assert.deepEqual(writes, [['a', { day: '2024-02-29' }]]);
  detail.card = card({ subscription: { ...plan('2024-02-29', 'user'), renewsSet: true } });
  await press('还用原来的日期');
  await press('恢复默认');
  await all(detail, 'Toggle')[0].onChange[0](true);
  assert.deepEqual(writes.slice(1), [['a', { day: null }], ['a', { renews: null }], ['a', { renews: true }]]);
  detail.card = card({ subscription: undefined });
  assert.doesNotMatch(textOn(detail), /会自动续费|填到期日|打开官网/);
});

test('the usage tab keeps the selected account across resorting, then shows it as gone', () => {
  const store = { usageLimits: { cards: [card()], unreported: [] }, hosts: [host], textSizeIndex: 2,
    usageLimitsPhase: 'ready', usageLimitsFailedHosts: [], usageLimitsBusy: false, openUsage() {} };
  const { UsageTabView } = load('pages/UsageTabView.ets', { ...model, ...pages(), SUBSCRIPTION_DATES: true,
    usageText: format.usageLimitsText, loadUsageFilterSelection: () => ({}) });
  const tab = open(UsageTabView, { store, strings: { language: 'en' }, palette: {} });
  tab.build = tab.Limits;
  assert.match(textOn(tab), /Dec 25/);
  controls(tab).find(c => c.label.includes('Studio')).press();
  const other = card({ key: 'other', id: 'other', name: 'Other', email: 'other@example.invalid' });
  store.usageLimits = { cards: [other, card({ subscription: { renews: false, date: {
    day: '2027-02-09', source: 'exact', asOf: '2026-11-11' } } })], unreported: [] };
  assert.match(textOn(tab), /example@example.invalid.*Feb 9.*As of Nov 11/);
  store.usageLimits = { cards: [other], unreported: [] };
  assert.match(textOn(tab), /This account no longer reports/);
});

test('stopped usage is identified as the last reading, and a balance is not an unread window', () => {
  const { UsageLimitsAccountPage } = pages();
  const detail = open(UsageLimitsAccountPage, { ...props, card: card({
    subscription: { renews: true, stoppedAt: now }, readAt: now - 1000, state: 'ready',
    limits: [{ window: 'five_hour', label: '5h', state: 'ok', usedPercent: 42, observedAt: now - 1000 }] }) });
  assert.match(textOn(detail), /停了以后读不到.*最后一次是.*5 小时用了 42%/);
  detail.card = card({ subscription: undefined, state: 'ready',
    balances: [{ label: 'Balance', amount: 100, currency: 'credits', expiresAt: now + 86400000 }] });
  assert.match(textOn(detail), /余额.*100/);
  assert.doesNotMatch(textOn(detail), /尚未读取|会自动续费/);
});

function usageCardRoute(visits, saved) {
  const { UsageTabView } = load('pages/UsageTabView.ets', { ...pages(),
    usageText: format.usageLimitsText, loadUsageFilterSelection: () => ({}),
    keepUsageFilterSelection: selection => saved?.push(selection), sameUsageRange: () => true });
  const { YuyuShellPage } = load('yuyu/parity/YuyuShellPage.ets', { UsageTabView, ShellNav, shellRouteFor });
  const { page } = launch({ ShellNav, IOS_PARITY_UI: true, SUBSCRIPTION_DATES: subscriptions.SUBSCRIPTION_DATES,
    securityLock: { isLocked: false }, accountScopeKey: () => 'official', emptyInstanceSnapshot: () => ({ gate: '' }) });
  page.syncShellOwner();
  const nav = page.shellNav();
  if (visits) {
    nav.back = () => visits.push('back');
    nav.openComputer = (...args) => visits.push(args);
  }
  return async (selected, fresh) => {
    const listed = Promise.withResolvers();
    const store = { hosts: [host], planLimitDisplayMode: 'used', usageLimits: { cards: [selected] },
      openUsage() {}, closeUsage() {}, waitForUsageAgents: () => listed.promise };
    if (saved) nav.openPage({ kind: 'usage', hostId: selected.hostId });
    const list = page.topRoute();
    nav.openUsageCard(selected);
    const view = open(YuyuShellPage, { route: page.topRoute().parity, nav, store, palette: {}, strings: { language: 'en' } });
    assert.match(textOn(view), /Reading/);
    store.usageLimits = { cards: fresh };
    listed.resolve();
    await new Promise(setImmediate);
    if (saved) return { view, nav, page, list, store };
    if (visits) return view;
    return textOn(view);
  };
}

function providerCards(...ids) {
  const providers = ids.map(id => ({ id, name: 'Provider', usage: {
    state: 'ready', observedAt: now,
    limits: [{ window: 'five_hour', label: '5h', state: 'ok', usedPercent: id === 'one' ? 23 : 78, observedAt: now }],
    balances: [{ label: 'Balance', currency: 'credits', amount: id === 'one' ? 315 : 902 }],
  } }));
  return reportedPlans(host.hostId, [{ id: 'opencode~work', name: 'OpenCode', state: 'ready', providers }]).cards;
}

test('opening an OpenCode provider card shows its limits and balance', async () => {
  const [selected] = providerCards('one');
  const detail = await usageCardRoute()(selected, providerCards('one'));
  assert.match(detail, /23%.*315 credits/);
  assert.doesNotMatch(detail, /No plan limits/);
});

test('two providers on one OpenCode agent open separately even with identical names and reversed order', async () => {
  const visit = usageCardRoute();
  const [first, second] = providerCards('one', 'two');
  const fresh = providerCards('two', 'one');
  const one = await visit(first, fresh);
  assert.match(one, /23%.*315 credits/);
  assert.doesNotMatch(one, /78%|902 credits/);
  const two = await visit(second, fresh);
  assert.match(two, /78%.*902 credits/);
  assert.doesNotMatch(two, /23%|315 credits/);
});

test('a removed provider never falls back to another on the same OpenCode agent', async () => {
  const [removed] = providerCards('one', 'two');
  const detail = await usageCardRoute()(removed, providerCards('two'));
  assert.match(detail, /No plan limits/);
  assert.doesNotMatch(detail, /23%|315 credits|78%|902 credits/);
});

test('an ordinary account card still opens its own limits through the shell', async () => {
  const account = card({ state: 'ready', limits: [
    { window: 'five_hour', label: '5h', state: 'ok', usedPercent: 47, observedAt: now },
  ] });
  const detail = await usageCardRoute()(account, [...providerCards('one'), account]);
  assert.match(detail, /example@example.invalid.*47%/);
  assert.doesNotMatch(detail, /23%|315 credits|No plan limits/);
});

test('a place opened from the usage list goes to its agent even on the original computer', async () => {
  const visits = [];
  const view = await usageCardRoute(visits)(card(), [card()]);
  controls(view).find(c => c.label.includes(host.hostName)).press();
  assert.deepEqual(visits, [[host.hostId, 'agents', host.agentId]]);
});

test('choosing another account from a usage card opens the original agent instead of backing out to usage', async () => {
  const visits = [];
  const stopped = card({ subscription: { renews: false, stoppedAt: now, routines: 1 }, stoppedPlaces: [host] });
  const view = await usageCardRoute(visits)(stopped, [stopped]);
  controls(view).find(c => c.label.includes('Choose another account')).press();
  assert.deepEqual(visits, [[host.hostId, 'agents', host.agentId]]);
});

test('Usage on this account opens statistics for the current matching profiles without routing account details', async t => {
  const profile = (id, owner) => ({ id, name: id, state: 'ready', harnessId: 'claude-code',
    account: { kind: 'account', label: 'Claude Max', id: owner, email: owner + '@example.invalid' },
    limits: [{ window: 'five_hour', label: '5h', state: 'ok', usedPercent: 30, observedAt: now }] });
  const selected = profile(host.agentId, 'private-owner');
  const [item] = reportedPlans(host.hostId, [selected]).cards;
  const saved = [];
  const { view, page, nav, store, list } = await usageCardRoute(undefined, saved)(item, [item]);
  const dispatched = [];
  const push = nav.openPage;
  nav.openPage = target => { dispatched.push(JSON.stringify(target)); push(target); };
  controls(view).find(c => c.label.includes('Usage on this account')).press();
  const route = page.topRoute().parity;
  assert.equal(route.hostId, host.hostId);
  assert.notEqual(page.topRoute().id, list.id);
  assert.doesNotMatch(JSON.stringify([dispatched, page.navStack, saved]), /private-owner|@example\.invalid/);
  assert.deepEqual(saved, []);

  // The first profile belongs to another account. A second matching profile joined after the tap.
  const profiles = [profile('claude-code~other', 'another'), selected, profile('claude-code~second', 'private-owner')];
  const listing = Promise.withResolvers();
  let child;
  Object.assign(store, { hosts: [{ id: host.hostId, name: host.hostName }], workflowOwner: () => 'owner',
    onHostEvent: () => () => {}, onHostConnectionChange: () => () => {},
    hostOnline: () => true, hostConnectionGeneration: () => 1 });
  const { YuyuUsageRoute } = load('yuyu/parity/YuyuUsageRoute.ets', {
    ...usage, reportedPlans, UsageFeed, UsageLimitsFeed, UsageCalendar, initialAccountState: () => ({}),
    accountSession: { sessionGeneration: 1 }, accountScopeKey: () => 'official',
    i18n: { getCalendar: () => ({ getFirstDayOfWeek: () => 1 }), getTimeZone: () => ({ getID: () => 'UTC' }) },
    YuyuUsagePage: props => { child = { ...props, input: props.readInput() }; },
    usageRequest: async (_, id, method, params) => {
      if (method === 'agents.list') return listing.promise;
      if (method === 'usage.externalQuotas') return { sources: [], cards: [], updatedAt: now };
      if (method === 'usage.status') return { fromComputer: false, unavailable: false, logs: [], recordSince: now };
      if (method === 'usage.total') return { total: 100, byAgent: {}, requests: 3, turns: 3, unpricedTokens: 0, cacheSaved: 0 };
      if (method !== 'usage.summary') return null;
      const days = profiles.map((p, i) => ({ day: params.dayStarts.indexOf(params.from), agentId: p.id, input: [90, 3, 7][i] }));
      return { days, models: [], projects: [], clock: [], agents: profiles.map(p => p.id), pricesAsOf: '', sources: {}, first: params.from };
    },
  });
  const { YuyuShellPage } = load('yuyu/parity/YuyuShellPage.ets', { YuyuUsageRoute, ShellNav, shellRouteFor });
  const shell = open(YuyuShellPage, { route, nav, store, palette: {}, strings: { language: 'en' } });
  const mounted = mountedComponent(shell, YuyuUsageRoute);
  t.after(() => mounted.aboutToDisappear());
  await new Promise(setImmediate);
  textOn(shell);
  assert.ok(!child?.input?.usage?.page?.summary.agents.includes('claude-code~other'));
  listing.resolve(profiles);
  await new Promise(setImmediate);
  textOn(shell);
  const { YuyuUsagePage } = load('yuyu/parity/YuyuUsagePage.ets', { ...usage, ...subscriptions, ...format, ...pages(), ...load('yuyu/parity/QuotaDrawer.ets', pages()), ProviderBoard, balanceAmount, secondTab, QuotaBoard, ...load('yuyu/parity/UsageRows.ets'), Scroller: class {},
    PersistentStorage: { persistProp() {} }, setInterval: () => 0, clearInterval() {} });
  const stats = open(YuyuUsagePage, child);
  assert.equal(stats.stats, true);
  assert.equal(stats.board.today, 10);
  assert.deepEqual(stats.board.page.summary.agents, [host.agentId, 'claude-code~second']);
});

test('an agent link waits for its own place, stays on the same account, then returns to its agent', async () => {
  const listed = Promise.withResolvers();
  const visits = [];
  const store = {
    usageLimits: { cards: [card({ key: 'cached' })] }, hosts: [host],
    openUsage: id => visits.push(id), closeUsage: () => visits.push('close'),
    waitForUsageAgents: id => { visits.push(id); return listed.promise; },
  };
  const { UsageTabView } = load('pages/UsageTabView.ets', { ...model, ...pages(), SUBSCRIPTION_DATES: true,
    usageText: format.usageLimitsText, scaledFont: size => size, loadUsageFilterSelection: () => ({}) });
  const tab = open(UsageTabView, { store, strings: { language: 'en' }, palette: {},
    originHost: host.hostId, originAgent: host.agentId, onBack: () => visits.push('back') });
  assert.match(textOn(tab), /Reading/);
  assert.doesNotMatch(textOn(tab), /no longer|example@/);
  const wrongHost = card({ key: 'b', places: [{ ...host, hostId: 'two' }], email: 'wrong@example.invalid' });
  const wrongAgent = card({ key: 'c', places: [{ ...host, agentId: 'else' }], email: 'wrong@example.invalid' });
  const right = card({ key: 'correct', agentId: 'other', places: [{ ...host, agentId: 'other' }, host] });
  store.usageLimits = { cards: [wrongHost, wrongAgent, right] };
  listed.resolve();
  await new Promise(setImmediate);
  assert.equal(tab.accountKey, 'correct');
  assert.match(textOn(tab), /example@example.invalid/);
  store.usageLimits = { cards: [card({ key: 'new' }), { ...wrongAgent, key: 'correct' }] };
  assert.match(textOn(tab), /no longer reports/);
  tab.closeAccount();
  tab.aboutToDisappear();
  assert.deepEqual(visits, ['one', 'one', 'back', 'close']);
});

test('a failed agent lookup can retry and a late list cannot reopen a closed page', async () => {
  const list = Promise.withResolvers();
  const store = { usageLimits: { cards: [card()] }, hosts: [host], openUsage() {}, closeUsage() {},
    waitForUsageAgents: async () => { throw Error('offline'); } };
  const { UsageTabView } = load('pages/UsageTabView.ets', { ...model, ...pages(), SUBSCRIPTION_DATES: true,
    usageText: format.usageLimitsText, scaledFont: size => size, loadUsageFilterSelection: () => ({}) });
  const tab = open(UsageTabView, { store, strings: { language: 'en' }, palette: {},
    originHost: host.hostId, originAgent: host.agentId });
  await new Promise(setImmediate);
  store.waitForUsageAgents = () => list.promise;
  controls(tab).find(c => c.label === 'Try again').press();
  assert.match(textOn(tab), /Reading/);
  tab.aboutToDisappear();
  list.resolve();
  await new Promise(setImmediate);
  assert.equal(tab.accountKey, '');
});

test('clearing a usage record distinguishes an unsent call from an unconfirmed write', async () => {
  const messages = [];
  const { UsageTabView } = load('pages/UsageTabView.ets', { ...model, ...pages(),
    loadUsageFilterSelection: () => ({}), usageText: (_language, en) => en, showAppToast: text => messages.push(text),
    HostCallError: class extends Error {}, isUnsentHostRequest: error => error.message === 'offline' });
  const tab = Object.assign(new UsageTabView.struct(), { strings: { language: 'en' },
    store: { clearUsageRecord: async reason => { throw new Error(reason); } } });
  await tab.runClearRecord('offline');
  await tab.runClearRecord('Request cancelled');
  assert.match(messages[0], /Couldn't clear/);
  assert.match(messages[1], /confirm/);
});

test('balances qualify only symbols shared across the page and reset when an account leaves', async () => {
  const { UsageLimitsSection, UsageLimitsAccountPage } = pages();
  const money = currency => ({ label: 'Wallet', currency, amount: 12.5 });
  const { UsageLimitsFeed } = await import('../main/ets/state/UsageLimitsFeed.ts');
  let cards = [];
  const codes = ['CNY', 'JPY', 'USD', 'CAD', 'EUR'];
  const hosts = codes.map(id => ({ id, name: id, online: true }));
  const feed = new UsageLimitsFeed(async (id, method) => method === 'agents.list' ? [{
    id: 'claude-code~a', harnessId: 'claude-code', name: id, state: 'ready', signIn: 'signed-in',
    account: { kind: 'account', label: 'Pro', email: id + '@example.invalid' }, balances: [money(id)],
  }] : null, state => { cards = state.limits.cards; }, () => now, true);
  feed.open(hosts);
  await feed.refresh();
  assert.equal(cards.length, 5);
  const list = open(UsageLimitsSection, { ...props, cards });
  const detail = open(UsageLimitsAccountPage, { ...props, card: card({
    state: 'ready', balances: cards.flatMap(c => c.balances),
  }) });
  for (const page of [list, detail]) {
    for (const language of ['en', 'zh-CN']) {
      page.language = language;
      const words = textOn(page);
      for (const sign of ['CN¥', 'JP¥', 'US$', 'CA$', '€']) assert.ok(words.includes(sign), words);
      assert.doesNotMatch(words, /EU€/);
    }
  }
  feed.updateHosts(hosts, ['CNY', 'USD']);
  list.cards = cards;
  assert.equal(cards.length, 2);
  assert.ok(textOn(list).includes(format.usageLimitsMoney(money('CNY'), 'zh-CN')));
  assert.doesNotMatch(textOn(list), /CN¥/);
  feed.close();
  assert.equal(format.usageLimitsMoney(money('credits'), 'zh-CN'), '12.5 积分');
});

test('stopped rows and agents hide stale usage and expiry, only the account labels the last reading', t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const parts = pages();
  const stopped = { ...host, hostId: 'two', agentId: 'claude-code~b' };
  const item = card({ subscription: { ...plan('2026-12-20'), stoppedAt: now, routines: 1, bots: 0 },
    readAt: now - 5000, stoppedPlaces: [stopped], places: [host, stopped],
    limits: [{ window: 'weekly', label: '7d', usedPercent: 34, state: 'ok', observedAt: now - 5000 }] });
  const list = open(parts.UsageLimitsSection, { ...props, cards: [item] });
  const visits = [];
  const detail = open(parts.UsageLimitsAccountPage, { ...props, card: item, onOpenAgent: (...args) => visits.push(args) });
  const { HostAgentDetailPage } = load('pages/HostAgentDetailPage.ets', { ...parts, SUBSCRIPTION_DATES: true,
    hostAdminStrings: () => ({}), agentLoginNote: () => '' });
  const agent = Object.assign(new HostAgentDetailPage.struct(), { agent: () => item, plan: () => item,
    online: () => true, hostName: () => 'Laptop', palette: {}, store: {}, strings: { language: 'zh-CN' },
    shouldShowAccountSection: () => true, offersCodexDeviceSignIn: () => false });
  agent.build = agent.Account;
  for (const view of [list, detail, agent]) {
    assert.doesNotMatch(textOn(view), /12月20日|会自动续费|改日期|尚未读取|0 个 Bot|达到 100%/);
    if (view !== detail) assert.doesNotMatch(textOn(view), /%/);
  }
  assert.match(textOn(detail), /已经停下来的.*1 个定时任务，续好以后自己接着跑.*最后一次是.*7 天用了 34%/);
  controls(detail).find(c => c.label.includes('换个账号')).press();
  assert.deepEqual(visits, [['two', stopped.agentId]]);
  item.subscription.routines = 0;
  assert.doesNotMatch(textOn(detail), /已经停下来的|换个账号/);
  assert.match(textOn(agent), /换个账号/);
});

test('billing is a separate press target and unavailable on unrelated providers', () => {
  const visits = [];
  const { UsageLimitsSection } = pages({ openGuardedExternalLink: (_, url) => visits.push(url) });
  const list = open(UsageLimitsSection, { ...props, getUIContext: () => ({ getHostContext: () => ({}) }),
    cards: [card({ agentId: 'codex~work' })], onOpenCard: () => visits.push('account') });
  assert.ok(!controls(list).some(c => c.label.includes('Studio') && c.label.includes('打开官网')));
  controls(list).find(c => c.label.includes('打开官网')).press();
  assert.deepEqual(visits, ['https://chatgpt.com/#settings/Billing']);
  list.cards = [card({ agentId: 'gemini' })];
  assert.doesNotMatch(textOn(list), /打开官网/);
});

test('login without editable targets, offline plans and past dates have distinct controls', () => {
  const { UsageLimitsAccountPage } = pages();
  const view = open(UsageLimitsAccountPage, { ...props, card: card({ loginRequired: true, targets: [], loginHosts: ['Laptop'] }) });
  assert.match(textOn(view), /要重新登录.*Laptop.*管理订阅/);
  assert.doesNotMatch(textOn(view), /尚未读取|会自动续费|改日期/);
  view.card = card({ targets: [], places: [{ ...host, connected: false }], subscription: plan('2026-12-24') });
  assert.match(textOn(view), /还没核对到新日期。.*重新检查.*会自动续费.*改日期.*管理订阅.*在线电脑/);
  assert.ok(!controls(view).some(c => /改日期|重新检查/.test(c.label)));
  view.card = card({ subscription: { ...plan('2026-12-28', 'user'), routines: 0, bots: 0 } });
  assert.match(textOn(view), /12月28日到期.*还有 3 天。到期后开不了新会话。.*改日期.*打开官网.*会自动续费/);
  assert.doesNotMatch(textOn(view), /会停下来的|换个账号|管理订阅/);
});

test('window groups keep model names and separate percentages', () => {
  const list = open(pages().UsageLimitsSection, { ...props, cards: [card({ subscription: undefined, state: 'ready',
    limits: ['seven_day', 'five_hour', 'seven_day_fable'].map((window, index) => ({
      window, label: window, usedPercent: [70, 90, 41][index], state: 'ok', observedAt: now })) })] });
  assert.match(textOn(list), /7天.*70%.*5小时.*90%.*Fable.*7天.*41%/);
  assert.doesNotMatch(textOn(list), /填到期日/);
});

test('a chosen date stays next to the action and a failed write can be retried', async () => {
  let calendar;
  const writes = [];
  const { UsageLimitsAccountPage } = pages({ CalendarPickerDialog: { show: options => { calendar = options; } } });
  const view = open(UsageLimitsAccountPage, { ...props, card: card(), onSaveSubscription: async (...args) => {
    writes.push(args);
    return writes.length === 1 ? [host] : [];
  } });
  const press = label => controls(view).find(c => c.label.includes(label)).press();
  press('改日期');
  calendar.onAccept(new Date(2027, 0, 9));
  assert.match(textOn(view), /改日期.*打开官网.*选了 1月9日，只记在 Laptop 上。.*保存.*取消.*会自动续费/);
  await press('保存');
  assert.match(textOn(view), /未能在 Laptop 上保存。.*重试/);
  await press('重试');
  await new Promise(setImmediate);
  assert.deepEqual(writes[1], ['a', { day: '2027-01-09' }, [host]]);
  assert.doesNotMatch(textOn(view), /重试|选了/);
});

test('disabled subscription dates keep the original quota and account controls', () => {
  const item = card({ subscription: { renews: false, stoppedAt: now }, state: 'ready',
    limits: [{ window: 'weekly', label: '7d', usedPercent: 34, state: 'ok', observedAt: now }] });
  const view = open(pages().UsageLimitsAccountPage, { ...props, card: item, subscriptionDates: false });
  assert.match(textOn(view), /34%.*用量窗口.*达到 100%/);
  assert.doesNotMatch(textOn(view), /停了|管理订阅|重新检查|改日期/);
});

function drawRings(item, detail, subscriptionDates = true, displayMode = 'used') {
  const strokes = [];
  const rings = load('components/UsageLimitsRings.ets', {
    RenderingContextSettings: class {},
    CanvasRenderingContext2D: class {
      resetTransform() {}
      clearRect() { strokes.length = 0; }
      beginPath() {}
      arc(x, y, radius, start, end) { this.share = (end - start) / (2 * Math.PI); }
      stroke() { strokes.push({ track: this.strokeStyle === 'track', percent: Math.round(100 * this.share) }); }
    },
  });
  const parts = pages(rings);
  const view = open(detail ? parts.UsageLimitsAccountPage : parts.UsageLimitsSection, {
    ...props, subscriptionDates, displayMode, cards: [item], card: item, palette: { ringTrack: 'track' },
    getUIContext: () => ({ vp2px: value => value }),
  });
  all(view, 'Canvas')[0].onReady[0]();
  return { tracks: strokes.filter(s => s.track).length, values: strokes.filter(s => !s.track).map(s => s.percent) };
}

function ringCard(windows) {
  return card({ state: 'ready', limits: windows.map(([window, usedPercent]) => ({
    window, label: window, usedPercent, state: 'ok', observedAt: now })) });
}

test('subscription list rings follow the first group in account details, including model-only plans', () => {
  for (const item of [
    ringCard([['seven_day', 61], ['seven_day_fable', 41], ['five_hour', 29]]),
    ringCard([['seven_day_gemini', 61], ['five_hour_gemini', 29], ['seven_day_claude', 12], ['five_hour_claude', 4]]),
  ]) {
    assert.deepEqual(drawRings(item, true), { tracks: 2, values: [61, 29] });
    assert.deepEqual(drawRings(item, false), drawRings(item, true));
    assert.deepEqual(drawRings(item, false, true, 'left'), { tracks: 2, values: [39, 71] });
  }
});

test('stopped and signed-out rows draw two empty tracks even in remaining mode', () => {
  const item = ringCard([['seven_day', 34], ['five_hour', 0]]);
  for (const extra of [{ subscription: { stoppedAt: now } }, { loginRequired: true, loginHosts: ['Laptop'] }]) {
    for (const mode of ['used', 'left']) {
      assert.deepEqual(drawRings({ ...item, ...extra }, false, true, mode), { tracks: 2, values: [] });
    }
  }
});

test('the original account ring still includes all model windows when subscription dates are off', () => {
  const item = ringCard([['seven_day', 61], ['seven_day_fable', 41], ['five_hour', 29]]);
  assert.deepEqual(drawRings(item, true, false), { tracks: 3, values: [61, 41, 29] });
});
