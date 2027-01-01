import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { readFileSync } from 'node:fs';
import { SessionCardFeed } from '../main/ets/form/SessionCardFeed.ts';
import * as home from '../main/ets/form/HomeSnapshot.ts';
import { homeData } from '../main/ets/form/HomeData.ts';

import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import * as copy from '../main/ets/yuyu/YuyuSessionCardText.ts';
import { utf8Encode } from '@yuyu/kit';
import { readSnapshot } from '../main/ets/form/SessionSnapshot.ts';

const host = { id: 'h', name: 'Private Mac', connection: 'direct', addresses: ['192.0.2.55'] };
const now = new Date(2026, 7, 2, 23, 55).getTime();
const day = new Date(2026, 7, 2).getTime();
const reset = now + 60_000;
const summary = {
  days: [{ day: 13, agentId: 'a', input: 42, cacheRead: 8 }, { day: 0, agentId: 'a', input: 12 }],
  models: [], projects: [], sources: {}, agents: [], pricesAsOf: '',
};
const agents = [{ id: 'codex', name: 'Private agent', state: 'ready', token: 'never',
  account: { kind: 'subscription', label: 'Private plan', email: 'hidden@example.org' },
  limits: [{ window: 'five_hour', label: '5h', observedAt: now, usedPercent: 80, resetsAt: reset, state: 'ok' }] }];
const bot = { id: 'a', name: 'Private Bot', hostId: 'h', status: 'needs_you', needsYouCount: 1, updatedAt: now };
const session = { hostId: 'h', id: 'h/one', title: 'Private session', phase: 'needs_you', updatedAt: now };
function cards() {
  const files = new Map();
  const calls = [];
  const feed = new SessionCardFeed({
    save(snapshot, name) {
      if (snapshot === null) files.delete(name);
      else files.set(name, JSON.stringify(snapshot));
      return true;
    },
    async refresh() {},
  });
  const update = (details = true, fresh) => feed.update([host], [session], details, fresh, false, [bot]);
  feed.observe('a', { status: 'signedOut' });
  update(true, 'h');
  feed.receivedBots('h');
  const ask = async (id, method) => {
    calls.push([id, method]);
    return method === 'agents.list' ? agents : summary;
  };
  const read = name => home.readHome(files.get(name));
  return { feed, files, calls, ask, update, read };
}

test('only installed usage widgets read, once per live computer in 15 minutes, never over an open page', async () => {
  const { feed, calls, ask } = cards();
  await feed.readUsage([], false, ask, now);
  await feed.readUsage(['Sessions', 'Bot'], false, ask, now);
  await feed.readUsage(['Usage', 'PlanLimits'], true, ask, now);
  assert.deepEqual(calls, []);
  await feed.readUsage(['Usage', 'Overview', 'PlanLimits'], false, ask, now);
  await feed.readUsage(['Usage', 'Overview'], false, ask, now + 899999);
  assert.deepEqual(calls.sort(), [['h', 'agents.list'], ['h', 'usage.summary']]);
  await feed.readUsage(['Usage'], false, ask, now + 900000);
  assert.equal(calls.length, 3);
});

test('old account replies, restored Bot names and sessions cannot populate the new owner', async () => {
  const { feed, update, files } = cards();
  const gate = Promise.withResolvers();
  const read = feed.readUsage(['Usage', 'Overview'], false, () => gate.promise, now);
  await settle();
  feed.observe('b', { status: 'signedOut' });
  update();
  assert.doesNotMatch(JSON.stringify([...files.values()]), /Private/);
  feed.update([host], [], true, 'h', false, []);
  gate.resolve(summary);
  await read;
  feed.update([host], [], true, undefined, false, []);
  assert.doesNotMatch(JSON.stringify([...files.values()]), /Private/);
  assert.equal(JSON.parse(files.get('Usage')).spend, undefined);
});

test('date the token totals and discard an expired limit even on a redraw without a host', async () => {
  const { feed, ask, read, update } = cards();
  await feed.readUsage(['Usage', 'Overview', 'PlanLimits'], false, ask, now);
  update();
  const usage = read('Usage');
  assert.equal(usage.spend.day, day);
  assert.deepEqual(usage.spend.days, [12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 50]);
  const shown = (name, time) => homeData(name, read(name), false, time);
  assert.match(JSON.stringify(shown('Usage', now)), /50/);
  assert.match(JSON.stringify(shown('Usage', now)), /62/);
  assert.equal(shown('Usage', now + 3600000).rows[0].title, '08/02');
  assert.equal(homeData('Usage', usage, false, now, 2).rows.length, 1);
  assert.equal(homeData('Overview', read('Overview'), false, now, 3, 1.4).rows.length, 2);
  assert.match(shown('PlanLimits', now).rows[0].detail, /08\/02 23:56/);
  for (const name of ['PlanLimits', 'Overview']) {
    assert.match(JSON.stringify(shown(name, now)), /80%/);
    assert.doesNotMatch(JSON.stringify(shown(name, reset)), /80%/);
  }
  assert.deepEqual(shown('Overview', now).rows.slice(0, 3).map(row => row.link),
    ['session/h/one', 'bot/h/a', 'usage/h']);
});

test('a privacy change removes all names without saving the transport or account', async () => {
  const { feed, ask, files, update, read } = cards();
  await feed.readUsage(['Usage', 'PlanLimits', 'Overview'], false, ask, now);
  update();
  assert.match(files.get('Overview'), /Private Bot/);
  assert.doesNotMatch(files.get('Overview'), /192\.0|never|hidden@/);
  update(false);
  assert.doesNotMatch(JSON.stringify([...files.values()]), /Private/);
  const data = read('Overview');
  assert.ok(data);
  for (const bad of [{ ...data, updatedAt: -1 }, { ...data, limits: [{ percent: '2' }] },
    { ...data, bots: [{ ...data.bots[0], title: 'x'.repeat(121) }] }]) {
    assert.equal(home.readHome(JSON.stringify(bad)), null);
  }
});

test('a tap can only open a current computer and a live Bot', () => {
  const { feed, update } = cards();
  const resolve = value => feed.destination(feed.link({ homeCard: value }), [host], [session], 'en');
  update();
  assert.deepEqual(resolve(homeData('PlanLimits', null, false, now, 2).link), { usage: true, openQuota: true });
  assert.deepEqual(resolve(homeData('Usage', null, false, now, 2).link), { usage: true });
  assert.equal(resolve('usage/h').hostId, 'h');
  assert.ok(resolve('usage/removed').notice);
  assert.equal(resolve('bot/h/a').botId, 'a');
  assert.ok(resolve('bot/h/removed').notice);
  // Overview used session/ for waiting rows before the inbox had a separate destination.
  assert.equal(feed.link({ homeCard: 'session/h/one' }).inbox, true);
  assert.equal(feed.link({ sessionCardId: 'h/one' }).inbox, undefined);
  assert.equal(feed.link({ homeCard: 'delete/h/one' }), null);
  assert.equal(feed.link({ params: 'null' }), null);
});

test('gallery supports the requested sizes and scheduled local redraws', () => {
  const forms = JSON.parse(readFileSync(new URL('../main/resources/base/profile/form_config.json', import.meta.url))).forms;
  for (const name of ['Usage', 'PlanLimits', 'Overview']) {
    const item = forms.find(form => form.name === name);
    assert.deepEqual(item.supportDimensions, name === 'Overview' ? ['2*4', '4*4'] : ['2*2', '2*4']);
    assert.ok(item.updateEnabled && item.updateDuration > 0);
  }
});


test('an empty widget reading needs explicit availability before replacing the last total', async () => {
  const { feed, read, update, ask } = cards();
  const empty = { ...summary, days: [] };
  await feed.readUsage(['Usage'], false, async (_, method) => method === 'usage.status'
    ? { fromComputer: false, logs: [], unavailable: true } : empty, now - 2700000);
  update();
  assert.equal(read('Usage').spend, undefined);
  await feed.readUsage(['Usage'], false, ask, now - 1800000);
  update();
  assert.equal(read('Usage').spend.days[13], 50);
  for (const unavailable of [true, undefined, false]) {
    await feed.readUsage(['Usage'], false, async (_, method) => method === 'usage.status'
      ? { fromComputer: false, logs: [], unavailable } : empty, unavailable === true ? now - 900000 : now);
    update();
    assert.equal(read('Usage').spend.days[13], unavailable === false ? 0 : 50);
  }
});

test('empty page results leave the card free to check availability itself', async () => {
  const { feed, read, update, ask } = cards();
  await feed.readUsage(['Usage'], false, ask, now - 900000);
  const dayStarts = Array.from({ length: 15 }, (_, i) => day + (i - 13) * 86400000);
  const empty = { ...summary, days: [] };
  feed.pageRead('h', 'usage.summary', { scope: 'computer', dayStarts }, now)(empty);
  update();
  assert.equal(read('Usage').spend.days[13], 50);
  await feed.readUsage(['Usage'], false, async (_, method) => method === 'usage.status'
    ? { fromComputer: false, logs: [], unavailable: false } : empty, now);
  update();
  assert.equal(read('Usage').spend.days[13], 0);
});

test('the open page supplies daily totals, ignores hourly and filtered replies and supersedes a slow widget', async () => {
  const { feed, read, update } = cards();
  const gate = Promise.withResolvers();
  const slow = feed.readUsage(['Usage'], false, () => gate.promise, now);
  const dayStarts = Array.from({ length: 15 }, (_, i) => day + (i - 13) * 86400000);
  const page = feed.pageRead('h', 'usage.summary', { scope: 'computer', dayStarts }, now);
  page(summary);
  gate.resolve({ ...summary, days: [] });
  await slow;
  assert.equal(feed.pageRead('h', 'usage.summary', { scope: 'kettu', dayStarts }), undefined);
  assert.equal(feed.pageRead('h', 'usage.summary', { scope: 'computer', dayStarts: [0, 3600000] }), undefined);
  update();
  assert.equal(read('Usage').spend.days[13], 50);
});

function usageLauncher() {
  const files = new Map();
  const fileIo = {
    accessSync: path => files.has(path), readTextSync: path => files.get(path), OpenMode: {},
    openSync: path => ({ fd: path }), closeSync() {}, unlinkSync: path => files.delete(path),
    writeSync(path, bytes) { files.set(path, Buffer.from(bytes).toString()); return bytes.byteLength; },
    renameSync(from, to) { files.set(to, files.get(from)); files.delete(from); },
  };
  const data = load('form/SessionCardData.ets', {
    ...copy, fileIo, readSnapshot, ...home, homeData, formBindingData: { createFormBindingData: v => v },
    i18n: { System: { getAppPreferredLanguage: () => 'zh-CN' } },
  });
  let enabled = false;
  const installed = [];
  const shown = new Map();
  const formProvider = {
    getPublishedRunningFormInfos: async () => installed.map(formName => ({ formName, formId: formName, dimension: 3 })),
    updateForm: async (id, data) => shown.set(id, data),
  };
  const widget = load('form/SessionWidget.ets', {
    ...data, fileIo, formProvider, utf8Encode, SessionCardFeed,
    securityLock: { snapshot: () => ({ enabled, loaded: true }) },
    notificationController: { snapshot: () => ({ prefs: { showDetails: true } }) },
  });
  return { widget, shown, files, data, installed, lock: () => { enabled = true; } };
}

test('foreground discovery and lock changes go through the actual launcher and extension bindings', async () => {
  const { widget, shown, files, data, installed, lock } = usageLauncher();
  const { calls, ask } = cards();
  const store = { sessionCardHosts: () => [host], sessions: [session], bots: [bot], requestHost: ask,
    cardForeground: () => true, usagePageOpen: false };
  widget.observeCardAccount('app', 'a', { status: 'signedOut' });
  widget.sessionCardFeed.receivedBots('h');
  widget.updateSessionCard(store, 'h');
  await settle();
  assert.equal(calls.length, 0);
  installed.push('Usage', 'PlanLimits', 'Overview');
  await widget.readCardUsage(store);
  await settle();
  assert.equal(calls.length, 2);
  assert.match(JSON.stringify(shown.get('Overview')), /Private Bot/);
  lock();
  widget.updateSessionCard(store);
  await settle();
  assert.doesNotMatch(JSON.stringify([...files.values(), ...shown.values()]), /Private/);
  assert.equal(data.storedSessionCard('app', 'Overview').heading, '总览');
  widget.observeCardAccount('app', 'b', { status: 'signedOut' });
  assert.equal(files.size, 0);
});

test('a custom date range cannot replace today or delay the widget read', async () => {
  const { feed, read, update, calls, ask } = cards();
  const starts = Array.from({ length: 15 }, (_, i) => day + (i - 14) * 86400000);
  assert.equal(feed.pageRead('h', 'usage.summary', { scope: 'computer', dayStarts: starts }, day), undefined);
  const future = starts.map(t => t + 2 * 86400000);
  assert.equal(feed.pageRead('h', 'usage.summary', { scope: 'computer', dayStarts: future }, now), undefined);
  await feed.readUsage(['Usage'], false, ask, now);
  update();
  assert.equal(calls.length, 1);
  assert.equal(read('Usage').spend.day, day);
});

test('cold, unread and successfully empty readings have distinct copy', async () => {
  const { feed, read } = cards();
  const show = (name, data) => homeData(name, data, true, now).hint;
  const names = ['Usage', 'PlanLimits', 'Overview'];
  for (const name of names) assert.equal(show(name, null), '打开鱼鱼 Code 更新');
  feed.observe('b', { status: 'signedOut' });
  feed.update([host], [], false, undefined, true, []);
  for (const name of names) assert.equal(show(name, read(name)), '打开鱼鱼 Code 更新');
  feed.receivedBots('h');
  feed.update([host], [], false, 'h', true, []);
  await feed.readUsage(['PlanLimits'], false, async () => [], now);
  feed.update([host], [], false, 'h', true, []);
  assert.equal(show('Overview', read('Overview')), '暂时没有待处理的事');
  assert.equal(show('PlanLimits', read('PlanLimits')), '还没有套餐限额');
  assert.equal(show('Usage', read('Usage')), '打开鱼鱼 Code 更新');
});

test('redraw picks the next tightest window and marks a fully reset plan as waiting for a refresh', async () => {
  const { feed, read, update } = cards();
  const other = { ...agents[0].limits[0], window: 'seven_day', usedPercent: 41, resetsAt: reset + 70000 };
  await feed.readUsage(['PlanLimits'], false, async () => [{ ...agents[0], limits: [...agents[0].limits, other] }], now);
  update();
  for (const name of ['PlanLimits', 'Overview']) {
    const data = read(name);
    const row = time => homeData(name, data, false, time).rows.find(item => item.link === 'usage/h');
    assert.equal(row(now).label, 'Used 80%');
    assert.equal(row(reset).label, 'Used 41%');
    assert.equal(row(other.resetsAt).label, 'Awaiting refresh');
    assert.equal(row(other.resetsAt).detail, '');
    data.limits[0].windows[1].reset = 'bad';
    assert.equal(home.readHome(JSON.stringify(data)), null);
  }
});

test('overview persists at most six displayed rows without sorting times and ignores invisible changes', async () => {
  const saves = [];
  let refreshed = 0;
  const feed = new SessionCardFeed({
    save(snapshot, name) { if (snapshot) saves.push([name, JSON.stringify(snapshot)]); return true; },
    async refresh() { refreshed++; },
  });
  feed.observe('a', { status: 'signedOut' });
  feed.receivedBots('h');
  const bots = Array.from({ length: 20 }, (_, i) => ({ ...bot, id: 'a' + i, updatedAt: now - i }));
  const sessions = Array.from({ length: 20 }, (_, i) => ({ ...session, id: 'h/s' + i, updatedAt: now - i }));
  const update = () => feed.update([host], sessions, true, 'h', false, bots);
  update();
  await settle();
  const data = JSON.parse(saves.find(([name]) => name === 'Overview')[1]);
  assert.equal(data.waiting.length + data.bots.length + data.limits.length, 6);
  assert.ok([...data.waiting, ...data.bots].every(item => !('updatedAt' in item)));
  const before = refreshed;
  saves.length = 0;
  bots[0].updatedAt++;
  bots[18].name = 'Off screen';
  update();
  await settle();
  assert.deepEqual(saves, []);
  assert.equal(refreshed, before);
});

for (const failure of ['rejected', 'malformed']) {
  test(failure + ' usage and limits reads release the throttle without duplicating an in-flight request', async () => {
    const { feed, calls, ask } = cards();
    const gate = Promise.withResolvers();
    const names = ['Usage', 'PlanLimits'];
    const pending = feed.readUsage(names, false, () => gate.promise, now);
    await feed.readUsage(names, false, ask, now + 1);
    assert.equal(calls.length, 0);
    if (failure === 'rejected') gate.reject(new Error('disconnected'));
    else gate.resolve({ unexpected: true });
    await pending;
    await feed.readUsage(names, false, ask, now + 2);
    assert.equal(calls.length, 2);
    await feed.readUsage(names, false, ask, now + 3);
    assert.equal(calls.length, 2);
  });
}

test('a known offline or connecting computer can open cached usage but not its Bot chat', () => {
  const { feed, update } = cards();
  update();
  const resolve = (action, signal) => feed.destination(feed.link({ homeCard: action }),
    [{ ...host, signal, connection: 'offline' }], [], 'en');
  for (const signal of ['connecting', 'offline']) {
    assert.deepEqual(resolve('usage/h', signal), { usage: true, hostId: 'h' });
    assert.ok(resolve('usage/missing', signal).notice);
  }
  assert.equal(resolve('bot/h/a', 'connecting'), null);
  assert.ok(resolve('bot/h/a', 'offline').notice);
});

test('changing the page preference republishes both forms and survives a cold redraw without a new request', async () => {
  const { openApp } = await import('./app-store.mjs');
  const { store } = openApp(new Map(), { saveAppearancePref: async () => true, APPEARANCE_KEY_PLAN_LIMIT_DISPLAY: 'mode' });
  const { widget, data, shown, installed, files } = usageLauncher();
  installed.push('PlanLimits', 'Overview');
  const id = 'h1';
  const later = Date.now() + 3600000;
  const report = [{ ...agents[0], limits: [{ ...agents[0].limits[0], resetsAt: later }] }];
  let calls = 0;
  widget.observeCardAccount('app', 'a', { status: 'signedOut' });
  store.onSessionCardChange = fresh => widget.updateSessionCard(store, fresh);
  const wire = store.clients.get(id).wire;
  store.receiveUpdate(id, wire.receive({ type: 'response', id: wire.listSessions().id, result: [] }));
  await widget.sessionCardFeed.readUsage(installed, false, async () => { calls++; return report; });
  store.onSessionCardChange();
  await settle();
  assert.equal(calls, 1);
  const labels = () => installed.map(name => shown.get(name).rows[0].label);
  assert.deepEqual(labels(), ['已用 80%', '已用 80%']);
  store.setPlanLimitDisplayMode('left');
  await settle();
  assert.deepEqual(labels(), ['剩余 20%', '剩余 20%']);
  for (const name of installed) {
    assert.equal(data.storedSessionCard('app', name).rows[0].label, '剩余 20%');
    const saved = home.readHome(files.get(data.snapshotPath('app', name)));
    assert.equal(homeData(name, saved, false, Date.now()).rows[0].label, 'Left 20%');
    saved.displayMode = 'invalid';
    assert.equal(home.readHome(JSON.stringify(saved)), null);
  }
  store.setPlanLimitDisplayMode('used');
  await settle();
  assert.deepEqual(labels(), ['已用 80%', '已用 80%']);
  assert.equal(calls, 1);
});

test('a reached window counts as full even with a lower raw reading in both modes', async () => {
  const { feed, read, update } = cards();
  const report = [{ ...agents[0], limits: [{ ...agents[0].limits[0], state: 'reached', usedPercent: 12 }] }];
  await feed.readUsage(['PlanLimits'], false, async () => report, now);
  update();
  for (const name of ['PlanLimits', 'Overview']) {
    const saved = read(name);
    const row = () => homeData(name, saved, false, now).rows.find(item => item.link === 'usage/h');
    assert.equal(row().label, 'Used 100%');
    assert.equal(row().attention, true);
    saved.displayMode = 'left';
    assert.equal(row().label, 'Left 0%');
    assert.equal(row().attention, true);
  }
});

test('reached plans come before less constrained plans even when the host reports a lower percentage', async () => {
  const { feed, read, update } = cards();
  const window = { ...agents[0].limits[0], state: 'reached', usedPercent: 12, resetsAt: Date.now() + 3600000 };
  const report = [{ ...agents[0], name: 'Nearly', limits: [{ ...window, state: 'ok', usedPercent: 87 }] },
    { ...agents[0], name: 'Full', id: 'second', limits: [window] }];
  await feed.readUsage(['PlanLimits'], false, async () => report);
  update();
  const shown = homeData('PlanLimits', read('PlanLimits'), false, Date.now());
  assert.equal(shown.rows[0].title, 'Full');
});

test('identical plan rows have stable non-personal keys even after reset, and redraw on a label change', async () => {
  const report = ['a', 'b'].map(agent => ({
    ...agents[0], id: 'codex~' + agent, harnessId: 'codex', name: 'Same name',
    account: { kind: 'account', label: 'Codex', tier: 'Pro', email: agent + '@example.org' },
  }));
  const collect = async agents => {
    const { feed, read, files, update } = cards();
    await feed.readUsage(['PlanLimits'], false, async () => agents, now);
    update();
    assert.doesNotMatch(JSON.stringify([...files.values()]), /example.org|codex~|account:/);
    return read;
  };
  const read = await collect(report);
  const reversed = await collect([...report].reverse());
  const moved = await collect(report.map(agent => ({ ...agent, account: {
    ...agent.account, email: 'other-' + agent.account.email,
  } })));
  for (const name of ['PlanLimits', 'Overview']) {
    const item = read(name);
    const keys = data => data.limits.map(plan => plan.key);
    assert.equal(new Set(keys(item)).size, 2);
    assert.deepEqual(keys(reversed(name)).reverse(), keys(item));
    assert.deepEqual(keys(moved(name)), keys(item));
    const rows = time => homeData(name, item, true, time, 4).rows.filter(row => row.link === 'usage/h');
    const live = rows(now);
    const stale = rows(reset);
    for (const pair of [live, stale]) {
      assert.equal(pair.length, 2);
      assert.equal(pair[0].title, pair[1].title);
      assert.equal(pair[0].label, pair[1].label);
      assert.notEqual(pair[0].key, pair[1].key);
      for (const line of pair) assert.match(line.key, /^[0-9a-f]{16}$/);
    }
    assert.equal(stale[0].label, '待刷新');
    assert.notEqual(stale[0].key, live[0].key);
    item.displayMode = 'left';
    assert.equal(rows(reset)[1].label, '待刷新');
    assert.notEqual(rows(now)[1].key, live[1].key);
    item.limits[1].key = item.limits[0].key;
    assert.equal(home.readHome(JSON.stringify(item)), null);
    item.limits[1].key = 'private@example.org';
    assert.equal(home.readHome(JSON.stringify(item)), null);
  }
});

test('a live zero with no reset is distinct from an expired window', async () => {
  const { feed, read, update } = cards();
  const active = { ...agents[0].limits[0], usedPercent: 0, resetsAt: undefined };
  const report = [{ ...agents[0], limits: [agents[0].limits[0], active] }];
  await feed.readUsage(['PlanLimits'], false, async () => report, now);
  update();
  const saved = read('PlanLimits');
  assert.equal(homeData('PlanLimits', saved, false, reset).rows[0].label, 'Used 0%');
});

test('the ArkUI list uses the opaque plan key without serializing the account title', () => {
  const source = readFileSync(new URL('../main/ets/form/HomeCard.ets', import.meta.url), 'utf8');
  const expression = source.match(/\(row: HomeLine\): string => (.+)\)$/m)[1];
  const key = new Function('row', 'return ' + expression);
  assert.equal(key({ title: 'private@example.org', key: '0123456789abcdef' }), '0123456789abcdef');
});

test('cold redraws recover missing legacy plan keys per view but reject invalid or repeated keys', async () => {
  const { feed, ask, update, read } = cards();
  await feed.readUsage(['PlanLimits', 'Overview'], false, ask, now);
  update();
  const overview = read('Overview');
  const choice = { id: host.id, ownerId: overview.ownerId };
  feed.setChoices(new Map([['Overview', [choice]]]));
  const { files, data } = usageLauncher();
  const keys = new Set();
  for (const name of ['PlanLimits', 'Overview']) {
    const old = read(name);
    for (const view of [old, ...old.picks]) {
      delete view.limits[0].key;
      view.limits.push(structuredClone(view.limits[0]));
    }
    const path = data.snapshotPath('app', name);
    files.set(path, JSON.stringify(old));
    const redraw = id => data.storedSessionCard('app', name, 4, 1, id);
    const check = card => {
      assert.equal(card.rows.filter(row => row.link === 'usage/h').length, 2);
      if (name === 'Overview') assert.ok(card.rows.some(row => row.link === 'session/h/one'));
    };
    check(redraw(''));
    if (name === 'Overview') {
      files.set('app/card-choice-12.json', JSON.stringify(choice));
      check(redraw('12'));
    }
    const restored = data.storedHome('app', name);
    for (const view of [restored, ...restored.picks]) {
      for (const row of view.limits) {
        assert.match(row.key, /^[0-9a-f]{16}$/);
        if (name === 'Overview') keys.add(row.key);
      }
    }
    const original = restored.limits.map(row => row.key);
    old.limits[0].title = 'Renamed';
    assert.deepEqual(home.readHome(JSON.stringify(old)).limits.map(row => row.key), original);
    const view = old.picks[0] ?? old;
    for (const invalid of [null, '', 'invalid', 123]) {
      view.limits[0].key = invalid;
      assert.equal(home.readHome(JSON.stringify(old)), null);
    }
    view.limits[0].key = view.limits[1].key = '1234567890abcdef';
    assert.equal(home.readHome(JSON.stringify(old)), null);
  }
  assert.equal(keys.size, 4);
});

test('a detached demo publishes the session list and usage to installed widgets', async () => {
  const { launch } = await import('./external-arrival.mjs');
  const { openApp } = await import('./app-store.mjs');
  const { DEMO_MAC_HOST_ID, DemoHostResponder } = await import('../main/ets/state/DemoHostResponder.ts');
  const { widget, installed, shown, lock } = usageLauncher();
  const { store: demo } = openApp(new Map(), { IOS_PARITY_UI: true });
  installed.push('Sessions', 'Usage');
  widget.observeCardAccount('app', 'official', { status: 'signedOut' });
  const responder = new DemoHostResponder(DEMO_MAC_HOST_ID);
  const reply = (method, params = {}) => JSON.parse(responder.handle(JSON.stringify({ id: 1, method, params }))).result;
  demo.requestHost = async (_, method, params) => reply(method, params);
  demo.refreshPendingAsks = () => {};
  demo.loadDemoHosts = () => {
    const wire = demo.clients.get('h1').wire;
    demo.receiveUpdate('h1', wire.receive({ type: 'response', id: wire.listSessions().id, result: reply('sessions.list') }));
  };
  const { page } = launch({ ...widget, IOS_PARITY_UI: true, accountScopeKey: () => 'official',
    AppStore: class { constructor() { return demo; } } });
  const previous = page.store;
  previous.onHostEvent = () => () => {};
  previous.closeConnections = () => {};
  delete page.applyDemoLaunch;
  page.demoLaunchJson = JSON.stringify({ enabled: true, seq: 1 });
  page.aboutToAppear();
  await settle();
  assert.ok(demo.sessions.length);
  const row = shown.get('Sessions').rows[0];
  assert.ok(row, 'the demo list reached the launcher');
  assert.equal(row.title, demo.sessions.find(session => session.id === row.id).title);
  const feed = widget.sessionCardFeed;
  assert.deepEqual(feed.destination(feed.link({ sessionCardId: row.id }), demo.hosts, demo.sessions, 'en'),
    { sessionId: row.id });
  assert.equal(shown.get('Usage').rows.length, 2);
  for (const name of ['cardOwner', 'onSessionCardChange', 'onCardRead', 'onCardUsage', 'onCardProjects', 'onCardBots']) {
    assert.equal(previous[name], null, name);
    assert.equal(typeof demo[name], 'function', name);
  }
  lock();
  demo.onSessionCardChange();
  await settle();
  assert.ok(!JSON.stringify(shown.get('Sessions')).includes(row.title));
});

test('a usage reply from the detached store cannot replace the new session list', async () => {
  const { widget, installed, shown } = usageLauncher();
  const delayed = Promise.withResolvers();
  const old = { sessionCardHosts: () => [host], sessions: [session], bots: [], cardForeground: () => true,
    sessionCardHostsReady: true, requestHost: () => delayed.promise, onCardUsage() {} };
  installed.push('Sessions', 'Usage');
  widget.observeCardAccount('app', 'official', { status: 'signedOut' });
  widget.updateSessionCard(old, host.id);
  const read = widget.readCardUsage(old);
  await settle();
  old.onCardUsage = null;
  const next = { sessionCardHosts: () => [{ ...host, id: 'demo' }], bots: [],
    sessions: [{ ...session, id: 'demo/one', hostId: 'demo', title: 'Demo' }] };
  widget.updateSessionCard(next, 'demo');
  await settle();
  assert.equal(shown.get('Sessions').rows[0].title, 'Demo');
  delayed.resolve(summary);
  await read;
  await settle();
  assert.equal(shown.get('Sessions').rows[0]?.title, 'Demo');
  const feed = widget.sessionCardFeed;
  assert.deepEqual(feed.destination(feed.link({ sessionCardId: 'demo/one' }), next.sessionCardHosts(), next.sessions, 'en'),
    { sessionId: 'demo/one' });
});

test('a detached store cannot start a widget read for the replacement computers', async () => {
  const { widget, installed } = usageLauncher();
  installed.push('Usage');
  const calls = [];
  const old = { cardForeground: () => true, onCardUsage() {}, requestHost: async id => calls.push(id) };
  widget.observeCardAccount('app', 'official', { status: 'signedOut' });
  const read = widget.readCardUsage(old);
  old.onCardUsage = null;
  widget.updateSessionCard({ sessionCardHosts: () => [host], sessions: [session], bots: [] }, host.id);
  await read;
  assert.deepEqual(calls, []);
});
