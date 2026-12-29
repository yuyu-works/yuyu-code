import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { UsageCalendar } from '../main/ets/state/UsageCalendar.ts';
import { UsageFeed, mergeUsageSummaries, offlineCachedPage } from '../main/ets/state/UsageFeed.ts';
import { parseUsageSummary } from '../main/ets/state/UsageProtocol.ts';
import { usageDayTotals, usageFigures } from '../main/ets/components/UsageStats.ts';

const calendar = new UsageCalendar(1, 'Local');
const from = new Date(2026, 4, 2).getTime();
const agentId = 'codex';
const names = new Map([[agentId, 'Codex'], ['other', 'hidden']]);
const projects = ['=中文,"一"\r\n二', '+x', '-x', '@x', '\tx', '\rx', '  =x'];
function summary(start, end) {
  const models = projects.slice(start, end).map((project, i) => {
    const index = start + i;
    const cost = index === 6 ? null : 1;
    const row = { model: 'm' + index, agentId, input: index + 1, cost, cacheSaved: cost === null ? 0 : 0.01,
      requests: index + 2, turns: 1, unpricedTokens: cost === null ? 7 : 0 };
    if (index === 0) row.currencies = [{ currency: 'CNY', cost: 7.25, cacheSaved: 0.5 }];
    return row;
  });
  const other = { agentId: 'other', model: 'hidden', input: 1000, day: 1, hour: 4 };
  return parseUsageSummary({ days: [...models.map((row) => ({ ...row, day: row.input < 4 ? 1 : 2 })),
    other, { day: 0, agentId, input: 500 }], models: [...models, other],
    projects: models.map((row, i) => ({ ...row, project: projects[start + i] })),
    clock: [...models.map((row) => ({ ...row, hour: 4 })), other], sources: { secret: 'hidden' },
    agents: [agentId, 'other'], first: from, pricesAsOf: '2026-05-01' });
}
function page() {
  const range = { from, to: calendar.add(2, from) };
  return { range, starts: calendar.dayStarts({ from: calendar.add(-1, from), to: range.to }),
    calendar, today: calendar.add(1, from), scope: 'kettu', hours: null, clock: range,
    summary: mergeUsageSummaries([summary(0, 3), summary(3, 7)]),
    hostNames: ['One', 'Two'], cached: true, error: 'hidden', accountIdentityHash: 'a'.repeat(64) };
}
async function exported(p, metric = 'tokens', agent = agentId) {
  const { usageExport } = await import('../main/ets/components/UsageExport.ts');
  return (format) => usageExport(p, metric, agent, names, format, from);
}

function csv(text) {
  assert.equal(text[0], '\uFEFF');
  const rows = [];
  let quoted = false, field = '', row = [];
  for (let i = 1; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { field += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && c === ',') { row.push(field); field = ''; }
    else if (!quoted && c === '\r') {
      assert.equal(text[++i], '\n');
      rows.push([...row, field]); row = []; field = '';
    } else field += c;
  }
  assert.deepEqual([quoted, row, field], [false, [], '']);
  const [columns, ...values] = rows;
  return values.map((line) => {
    assert.equal(line.length, columns.length);
    return Object.fromEntries(columns.map((key, i) => [key, line[i]]));
  });
}

test('money buckets survive decoding and summing without adding the USD estimate again', () => {
  const p = page();
  const facts = usageFigures(usageDayTotals(p.summary.days, p.starts, agentId), p.range);
  assert.equal(facts.parts.cost, 6);
  assert.equal(facts.parts.currencies?.find((item) => item.currency === 'CNY')?.cost, 7.25);
  assert.equal(facts.parts.currencies.find((item) => item.currency === 'USD').cost, 5);
});

test('daily CSV and JSON keep all rows, currency buckets, shares and literal spreadsheet cells', async () => {
  const p = page();
  const run = await exported(p);
  const json = run('json');
  const file = run('csv');
  assert.equal(file.name, 'yuyu-usage-2026-05-02-to-2026-05-03.csv');
  const data = JSON.parse(json.text);
  assert.equal(data.schemaVersion, 1);
  assert.equal(data.timezone, 'Local');
  assert.equal(data.pricesAsOf, '2026-05-01');
  assert.equal(data.exportedAt, new Date(from).toISOString());
  assert.deepEqual(data.filters.range, { from: '2026-05-02', to: '2026-05-03' });
  assert.equal(data.filters.agent, agentId);
  assert.equal(data.filters.host, 'One, Two');
  assert.equal(data.filters.cached, true);
  assert.equal(data.totals.tokens, 28);
  assert.equal(data.totals.unpricedTokens, 7);
  assert.deepEqual(data.totals.estimatedCost, { CNY: 7.25, USD: 5 });
  assert.equal(data.breakdowns.models.find((r) => r.key === 'm6').estimatedCost.USD, null);
  assert.equal(data.timeOfDay.length, 24);
  assert.equal(data.timeOfDay[4].tokens, 28);
  assert.deepEqual(data.series.points.map((r) => r.tokens), [6, 22]);
  const rows = csv(file.text);
  assert.equal(rows[0].estimated_cost_cny, '7.25');
  assert.equal(rows[0].cache_saved_usd, '0.05');
  assert.equal(rows.find((r) => r.key === 'm6').estimated_cost_usd, '');
  for (const [section, count] of [['summary', 1], ['model', 7], ['project', 7], ['agent', 1], ['daily', 2]]) {
    const group = rows.filter((r) => r.section === section);
    assert.equal(group.length, count);
    assert.equal(group.reduce((n, r) => n + Number(r.total_tokens), 0), 28);
    assert.ok(Math.abs(group.reduce((n, r) => n + Number(r.share_percent), 0) - 100) < 0.05);
    if (section !== 'summary' && section !== 'daily') {
      const items = data.breakdowns[section + 's'];
      assert.equal(items.length, count);
      assert.equal(items.reduce((n, r) => n + r.tokens, 0), 28);
      assert.ok(Math.abs(items.reduce((n, r) => n + r.share, 0) - 1) < 0.001);
    }
  }
  for (const project of projects) {
    assert.ok(rows.some((r) => r.key === "'" + project && r.name === "'" + project));
    assert.ok(data.breakdowns.projects.some((r) => r.key === project));
  }
  p.hostNames = ['a@example.org', 'a'.repeat(64)];
  p.summary.projects[0].project = '/path/sk-abcdef123456789012345';
  assert.doesNotMatch(run('json').text + run('csv').text, /hidden|a@example|a{64}|sk-abcdef|secret/);
});

test('Today waits for the hourly reading instead of using the last month in the chart or export', async () => {
  const p = page();
  p.range.to = calendar.add(1, from);
  p.clock = calendar.clockRange(p.range);
  p.summary = summary(0, 3);
  const dashboard = await dashboardFor(p, agentId);
  const run = await exported(p);
  assert.deepEqual(dashboard.clockValues, []);
  assert.deepEqual(JSON.parse(run('json').text).timeOfDay, []);
  p.hours = { starts: calendar.hourStarts(p.range), summary: summary(0, 3) };
  p.hours.summary.days = p.hours.summary.days.slice(0, 3).map((row, i) => ({ ...row, day: i }));
  dashboard.refresh();
  assert.deepEqual(dashboard.clockValues.slice(0, 5), [1, 2, 3, 0, 0]);
  assert.doesNotMatch(dashboard.clockNote(), /30 days/);
  assert.deepEqual(JSON.parse(run('json').text).timeOfDay.slice(0, 5).map(row => row.tokens), [1, 2, 3, 0, 0]);
});

test('hourly points use the selected day and turns, and an empty selection produces no file', async () => {
  const p = page();
  p.range.to = calendar.add(1, from);
  p.summary = summary(0, 3);
  p.hours = { starts: calendar.hourStarts(p.range), summary: summary(0, 3) };
  p.hours.summary.days = p.hours.summary.days.slice(0, 3).map((row, i) => ({ ...row, day: i }));
  const run = await exported(p, 'requests');
  const file = run('json');
  const rows = csv(run('csv').text).filter((r) => r.section === 'hourly');
  const data = JSON.parse(file.text);
  assert.equal(file.name, 'yuyu-usage-2026-05-02.json');
  assert.equal(rows.length, 24);
  assert.equal(rows[1].share_percent, '33.33');
  assert.equal(data.series.unit, 'hour');
  assert.equal(data.series.points[0].timestamp, from);
  assert.match(data.series.points[0].at, /^2026-05-02 00:00[+-]\d\d:\d\d$/);
  assert.equal(data.totals.tokens, 6);
  assert.equal((await exported(p, 'tokens', 'absent'))('csv'), null);
});

test('a re-sliced offline range cannot leak totals from its original breakdowns', async () => {
  const cached = offlineCachedPage(page(), { kind: 'custom', from, to: from });
  const data = JSON.parse((await exported(cached))('json').text);
  assert.equal(data.totals.tokens, 6);
  assert.equal(data.filters.cached, true);
  assert.equal(data.filters.dailyOnly, true);
  assert.deepEqual(data.breakdowns.projects, []);
  assert.deepEqual(data.timeOfDay, []);
  assert.equal(data.breakdowns.agents[0].tokens, 6);
});

test('share closes unique files first, survives short writes, cancellation and rejection, then retries', async () => {
  const source = readFileSync(new URL('../main/ets/components/UsageShare.ets', import.meta.url), 'utf8');
  const body = stripTypeScriptTypes(source.replace(/^import .*$/gm, '').replace('export async', 'async'));
  const opened = new Set(), paths = new Set(), shared = [];
  let mode = 'full';
  const io = {
    OpenMode: {}, mkdir() {}, open(path) {
      assert.ok(!paths.has(path)); paths.add(path); opened.add(path); return { fd: path };
    },
    write(fd, buffer) { if (mode === 'full') throw Error('disk full'); return mode === 'short' ? 0 : buffer.byteLength; },
    fsync() {}, close(file) { opened.delete(file.fd); }, unlink() {}, rmdir() {},
  };
  const share = new Function('fileIo', 'util', 'utf8Encode', 'shareLocalDeliverables', body + '\nreturn shareUsage;')(
    io, { generateRandomUUID: () => paths.size }, (s) => Buffer.from(s), async (_, [file]) => {
      assert.equal(opened.size, 0); shared.push(file.name);
      if (mode === 'denied') throw Error('denied');
      return mode !== 'cancel';
    });
  for (mode of ['full', 'short', 'cancel', 'denied', 'ok', 'ok']) {
    assert.equal(await share({ cacheDir: '/cache' }, { name: 'day.csv', text: '中文' }), mode === 'ok');
    assert.equal(opened.size, 0);
  }
  assert.equal(shared.length, 4);
});

async function dashboardFor(page, agentId) {
  const { load } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const stats = await import('../main/ets/components/UsageStats.ts');
  const { UsageDashboard } = load('components/UsageDashboard.ets', {
    ...stats, ...await import('../main/ets/state/UsageTypes.ts'), ...await import('../main/ets/components/UsageFormat.ts'),
  });
  const dashboard = Object.assign(new UsageDashboard.struct(), { page, agentId });
  dashboard.refresh();
  return dashboard;
}

test('offline dashboards and exports count the same days and agents without stale detail', async () => {
  const cached = offlineCachedPage(page(), { kind: 'custom', from, to: from });
  const dashboard = await dashboardFor(cached, agentId);
  const data = JSON.parse((await exported(cached))('json').text);
  assert.equal(dashboard.facts.total, data.totals.tokens);
  assert.equal(dashboard.grouping, 'agent');
  assert.deepEqual(dashboard.rows.map(row => [row.key, row.value]), [[agentId, data.breakdowns.agents[0].tokens]]);
  assert.deepEqual(dashboard.clockValues, []);
  dashboard.page = page();
  dashboard.refresh();
  assert.ok(dashboard.clockValues.some(n => n > 0));
});

async function acrossMidnight(t, range = { kind: 'days', days: 7 }, history = {}, afterMidnight = 'read') {
  const a = { id: 'a', name: 'One', online: true };
  const b = { id: 'b', name: 'Two', online: true };
  const offline = { ...b, online: false };
  const sunday = calendar.add(1, from);
  const monday = calendar.add(2, from);
  let now = monday - 60000;
  let state;
  const feed = new UsageFeed(async (id, method, params) => {
    const result = id === 'a' && now >= monday ? afterMidnight : 'read';
    if (method === 'usage.status' && afterMidnight !== 'read') {
      if (result === 'failed status') throw Error('Status failed');
      return { fromComputer: false, unavailable: result === 'unavailable database', logs: [] };
    }
    if (method !== 'usage.summary') throw Error('unavailable');
    if (result === 'failed summary') throw Error('Request failed');
    if (result !== 'read') {
      return { days: [], models: [], projects: [], clock: [], sources: {}, agents: [], pricesAsOf: '', first: null };
    }
    const entries = params.scope === 'kettu' ? [[from, 8]] : history[id] ??
      [[from, id === 'a' ? 30 : 60], [sunday, 9], [monday, 11]];
    const days = entries.filter(([at]) => at >= params.dayStarts[0] && at < params.dayStarts.at(-1))
      .map(([at, input]) => ({ day: params.dayStarts.indexOf(at), agentId, input }));
    const models = entries.filter(([at]) => at >= params.from && at < params.to)
      .map(([, input]) => ({ model: 'M', agentId, input }));
    return { days, models, projects: [], clock: [], sources: {}, agents: [agentId], pricesAsOf: '', first: entries[0][0] };
  }, value => { state = value; }, () => calendar, () => now);
  t.after(() => feed.close());
  feed.setRange(range);
  feed.open([a, b]);
  await new Promise(setImmediate);
  feed.updateHosts([offline, a]);
  const oldIndex = state.page.starts.indexOf(from);
  now = monday + 60000;
  feed.tick();
  await new Promise(setImmediate);
  if (afterMidnight === 'read') assert.notEqual(state.page.starts.indexOf(from), oldIndex);
  const { load } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const { UsageTabView } = load('pages/UsageTabView.ets', {
    ...await import('../main/ets/yuyu/parity/YuyuUsageText.ts'), ...load('theme/UsageFilterStrings.ets'),
    ...await import('../main/ets/components/UsageStats.ts'), ...await import('../main/ets/components/UsageFormat.ts'),
    i18n: { System: { is24HourClock: () => true } },
    loadUsageFilterSelection: () => ({ metric: 'tokens' }),
  });
  const tab = Object.assign(new UsageTabView.struct(), { strings: { language: 'en' } });
  return { feed, a, offline, monday, tab, state: () => state };
}

test('cached usage in the computer notice follows the system clock without changing log sync time', async t => {
  const { tab } = await acrossMidnight(t);
  const at = new Date(2026, 11, 29, 14, 30).getTime();
  t.mock.timers.enable({ apis: ['Date'], now: at + 60000 });
  const host = { name: 'Two', online: true, cached: true, readAt: at };
  assert.equal(tab.hostNotice(host), 'Two · Last read 14:30');
  host.online = false;
  t.mock.timers.setTime(new Date(2026, 11, 30, 0, 1).getTime());
  assert.equal(tab.hostNotice(host), 'Two · Offline · Last read Dec 29, 14:30');
  tab.strings.language = 'zh-CN';
  assert.equal(tab.hostNotice(host), 'Two · 已离线 · 上次读取 12-29 14:30');
  assert.equal(tab.syncLabel({ status: { logs: [{ syncedAt: at }] } }), '⟳ 同步于 12月29日 14:30');
});

test('across midnight the dashboard, CSV and JSON add the same historical day on both computers', async t => {
  const { feed, a, offline, tab, state } = await acrossMidnight(t);
  feed.setRange({ kind: 'custom', from, to: from });
  await new Promise(setImmediate);
  const p = state().page;
  const dashboard = await dashboardFor(p, null);
  const run = await exported(p, 'tokens', null);
  const data = JSON.parse(run('json').text);
  const rows = csv(run('csv').text);
  assert.deepEqual([dashboard.facts.tokens, data.totals.tokens, Number(rows[0].total_tokens)], [90, 90, 90]);
  assert.deepEqual(data.series.points.map(point => [point.timestamp, point.tokens]), [[from, 90]]);
  assert.deepEqual(rows.filter(row => row.section === 'daily').map(row => row.total_tokens), ['90']);
  assert.deepEqual(p.hostIds, ['b', 'a']);
  assert.equal(data.filters.host, 'Two, One');
  assert.equal(data.filters.cached, true);
  assert.equal(data.filters.dailyOnly, true);
  assert.deepEqual(data.breakdowns.models, []);
  assert.deepEqual(dashboard.rows.map(row => row.value), [90]);
  assert.equal(tab.allAgentsValue(p), '90');
  feed.updateHosts([offline]);
  assert.equal((await dashboardFor(state().page, null)).facts.tokens, 60);
  feed.updateHosts([a]);
  assert.equal((await dashboardFor(state().page, null)).facts.tokens, 30);
});

test('offline All time keeps the earlier start from the older computer across midnight', async t => {
  const friday = calendar.add(-1, from);
  const { feed, a, offline, monday, tab, state } = await acrossMidnight(t, { kind: 'days', days: 7 }, {
    a: [[from, 30]], b: [[friday, 5], [from, 60]],
  });
  feed.updateHosts([offline, { ...a, online: false }]);
  feed.setRange({ kind: 'all' });
  const p = state().page;
  const dashboard = await dashboardFor(p, null);
  const run = await exported(p, 'tokens', null);
  const data = JSON.parse(run('json').text);
  const rows = csv(run('csv').text);
  assert.deepEqual([dashboard.facts.tokens, data.totals.tokens, Number(rows[0].total_tokens)], [95, 95, 95]);
  assert.equal(tab.allAgentsValue(p), '95');
  assert.deepEqual(p.range, { from: friday, to: calendar.add(1, monday) });
  assert.deepEqual(data.series.points.map(point => point.tokens), [5, 90, 0, 0]);
  assert.deepEqual(rows.filter(row => row.section === 'daily').map(row => row.total_tokens), ['5', '90', '0', '0']);
  assert.equal(data.filters.host, 'Two (2026-05-01..2026-05-03), One (2026-05-02..2026-05-04)');
  assert.ok(rows[0].name.includes(data.filters.host));
  assert.match(tab.hostNotice(state().hosts[0]), /Two.*May 1.*May 3/);
  assert.equal(data.filters.dailyOnly, true);
  feed.setScope('kettu');
  assert.equal(state().page, null);
  assert.deepEqual(state().hosts.map(host => host.cacheMiss), ['kettu', 'kettu']);
  feed.setScope('computer');
  feed.setRange({ kind: 'custom', from, to: from });
  assert.equal((await dashboardFor(state().page, null)).facts.tokens, 90);
});

test('offline All time and custom ranges align days before the newest heatmap starts', async t => {
  const shared = calendar.heatmapRange(calendar.add(2, from)).from;
  const earlier = calendar.add(-1, shared);
  const { feed, a, offline, state } = await acrossMidnight(t, { kind: 'days', days: 7 }, {
    a: [[shared, 30]], b: [[earlier, 5], [shared, 60]],
  });
  feed.updateHosts([{ ...a, online: false }, offline]);
  feed.setRange({ kind: 'all' });
  const data = JSON.parse((await exported(state().page))('json').text);
  assert.equal(data.totals.tokens, 95);
  assert.deepEqual(data.series.points.slice(0, 2).map(p => [p.timestamp, p.tokens]), [[earlier, 5], [shared, 90]]);
  for (const [start, expected] of [[earlier, 95], [shared, 90]]) {
    feed.setRange({ kind: 'custom', from: start, to: shared });
    const p = state().page;
    const dashboard = await dashboardFor(p, null);
    const run = await exported(p, 'tokens', null);
    assert.equal(dashboard.facts.tokens, expected);
    assert.equal(JSON.parse(run('json').text).totals.tokens, expected);
    assert.equal(Number(csv(run('csv').text)[0].total_tokens), expected);
    assert.deepEqual(p.range, { from: start, to: calendar.add(1, shared) });
  }
});

async function checkOfflineDays(p, tab, expected) {
  const dashboard = await dashboardFor(p, null);
  const run = await exported(p, 'tokens', null);
  const data = JSON.parse(run('json').text);
  const rows = csv(run('csv').text);
  const total = expected.reduce((sum, value) => sum + value, 0);
  assert.deepEqual([dashboard.facts.tokens, data.totals.tokens, Number(rows[0].total_tokens)], [total, total, total]);
  assert.equal(tab.allAgentsValue(p), String(total));
  assert.deepEqual(dashboard.trend.bars.map(bar => bar.total), expected);
  assert.deepEqual(data.series.points.map(point => point.tokens), expected);
  assert.deepEqual(rows.filter(row => row.section === 'daily').map(row => Number(row.total_tokens)), expected);
  assert.deepEqual(p.hostIds, ['b', 'a']);
  assert.equal(data.filters.host, 'Two, One');
}

for (const [boundary, last, zeroDays] of [
  ['recent days', calendar.add(1, from), [0, 60]],
  ['the week boundary', calendar.heatmapRange(calendar.add(2, from)).from, [5, 60]],
]) {
  for (const result of ['unavailable database', 'failed summary', 'failed status', 'confirmed zero']) {
    test(`offline days after midnight for ${boundary} with one computer reporting ${result}`, async t => {
      const first = calendar.add(-1, last);
      const { feed, a, offline, state, tab } = await acrossMidnight(t, { kind: 'days', days: 7 }, {
        a: [[first, 5], [last, 30]], b: [[last, 60]],
      }, result);
      await feed.refresh();
      assert.equal(state().hosts.find(host => host.id === a.id).status.unavailable, result === 'unavailable database');
      assert.equal(state().status.unavailable, false);
      feed.updateHosts([offline, { ...a, online: false }]);
      feed.setRange({ kind: 'custom', from: first, to: last });
      await checkOfflineDays(state().page, tab, result === 'confirmed zero' ? zeroDays : [5, 90]);
    });
  }
}

test('offline ranges keep days only the refreshed computer read before the week changed', async t => {
  const shared = calendar.heatmapRange(calendar.add(2, from)).from;
  const earlier = calendar.add(-1, shared);
  const { feed, a, offline, state, tab } = await acrossMidnight(t, { kind: 'days', days: 7 }, {
    a: [[earlier, 5], [shared, 30]], b: [[shared, 60]],
  });
  const refreshed = { ...a, online: false };
  feed.updateHosts([offline, refreshed]);
  for (const [start, end, expected] of [[earlier, earlier, [5]], [shared, shared, [90]], [earlier, shared, [5, 90]]]) {
    feed.setRange({ kind: 'custom', from: start, to: end });
    await checkOfflineDays(state().page, tab, expected);
  }
  feed.updateHosts([refreshed]);
  assert.equal((await dashboardFor(state().page, null)).facts.tokens, 35);
  feed.setRange({ kind: 'all' });
  assert.equal((await dashboardFor(state().page, null)).facts.tokens, 35);
});

test('offline days prefer a newer zero to an older exact range and ignore another time zone', async t => {
  const today = calendar.add(2, from);
  const shared = calendar.heatmapRange(today).from;
  const earlier = calendar.add(-1, shared);
  const range = { kind: 'custom', from: earlier, to: shared };
  const host = { id: 'a', name: 'One', online: true };
  let local = calendar;
  let state;
  const feed = new UsageFeed(async (_, method, params) => {
    if (method !== 'usage.summary') throw Error('unavailable');
    const days = params.from === earlier ? [
      { day: params.dayStarts.indexOf(earlier), agentId, input: 3 },
      { day: params.dayStarts.indexOf(earlier), agentId: 'other', input: 2 },
      { day: params.dayStarts.indexOf(shared), agentId, input: local === calendar ? 30 : 100 },
    ] : [{ day: params.dayStarts.indexOf(today), agentId, input: 7 }];
    const models = days.map(row => ({ ...row, model: 'M' }));
    return { days, models, projects: [], sources: {}, agents: [agentId, 'other'], pricesAsOf: '', first: earlier };
  }, value => { state = value; }, () => local, () => today);
  t.after(() => feed.close());
  feed.setRange(range);
  feed.open([host]);
  await new Promise(setImmediate);
  feed.setRange({ kind: 'days', days: 7 });
  await new Promise(setImmediate);
  local = new UsageCalendar(1, 'Other');
  feed.setRange(range);
  await new Promise(setImmediate);
  feed.updateHosts([{ ...host, online: false }]);
  local = calendar;
  feed.setRange(range);
  const p = state.page;
  const run = await exported(p, 'tokens', null);
  const data = JSON.parse(run('json').text);
  const dashboard = await dashboardFor(p, null);
  assert.equal(dashboard.facts.tokens, 5);
  assert.equal(dashboard.activity.days.at(-1).parts.input, 7);
  assert.deepEqual(data.breakdowns.agents.map(row => row.tokens), [3, 2]);
  assert.deepEqual(data.series.points.map(point => point.tokens), [5, 0]);
  assert.deepEqual(csv(run('csv').text).filter(row => row.section === 'daily').map(row => row.total_tokens), ['5', '0']);
  assert.equal(data.filters.dailyOnly, true);
  assert.deepEqual(data.breakdowns.models, []);
  assert.equal(p.hours, null);
});

test('across midnight a previously selected day keeps matching hourly readings from both computers', async t => {
  const { state } = await acrossMidnight(t, { kind: 'custom', from, to: from });
  const data = JSON.parse((await exported(state().page))('json').text);
  assert.equal(data.filters.dailyOnly, false);
  assert.equal(data.series.unit, 'hour');
  assert.equal(data.series.points[0].tokens, 90);
  assert.equal(data.breakdowns.models[0].tokens, 90);
});

test('across midnight a partial cache contributes only its covered days and identifies them', async t => {
  const { tab, state } = await acrossMidnight(t);
  const p = state().page;
  const run = await exported(p);
  const data = JSON.parse(run('json').text);
  const rows = csv(run('csv').text);
  assert.deepEqual(data.series.points.slice(-3).map(point => point.tokens), [90, 18, 11]);
  assert.equal((await dashboardFor(p, agentId)).facts.tokens, 119);
  assert.equal(rows[0].total_tokens, '119');
  assert.equal(data.filters.host, 'Two (2026-04-28..2026-05-03), One');
  assert.ok(rows[0].name.includes(data.filters.host));
  assert.match(tab.hostNotice(state().hosts[0]), /Two.*Apr 28.*May 3/);
});

test('across midnight missing days and other sources never supply a cached zero or an extra host', async t => {
  const { feed, monday, state } = await acrossMidnight(t);
  feed.setRange({ kind: 'custom', from: monday, to: monday });
  await new Promise(setImmediate);
  assert.deepEqual(state().hosts[0].cacheMiss, { from: monday, to: calendar.add(1, monday) });
  assert.equal(state().hosts[0].readAt, null);
  assert.deepEqual(state().page.hostIds, ['a']);
  assert.equal((await dashboardFor(state().page, null)).facts.tokens, 11);
  feed.setScope('kettu');
  feed.setRange({ kind: 'custom', from, to: from });
  await new Promise(setImmediate);
  const data = JSON.parse((await exported(state().page))('json').text);
  assert.equal(state().hosts[0].cacheMiss, 'kettu');
  assert.deepEqual([data.filters.host, data.filters.scope, data.totals.tokens], ['One', 'kettu', 8]);
});

test('the range selector and title reflect the seven-day offline fallback and clipped dates', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: calendar.add(30, from) });
  const { load } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const feed = await import('../main/ets/state/UsageFeed.ts');
  const { UsageTabView } = load('pages/UsageTabView.ets', {
    ...await import('../main/ets/yuyu/parity/YuyuUsageText.ts'), ...load('theme/UsageFilterStrings.ets'),
    ...feed, usageText: (_lang, en) => en, loadUsageFilterSelection: () => ({}),
    UsageFormat: { range: range => String(range.from) + '/' + range.to },
  });
  const range = { kind: 'days', days: 1 };
  const tab = Object.assign(new UsageTabView.struct(), { selection: { range }, strings: { language: 'en' } });
  const today = calendar.day(Date.now());
  const week = { from: calendar.add(-6, today), to: calendar.add(1, today) };
  const base = { ...page(), starts: calendar.dayStarts(week), today };
  const fallback = offlineCachedPage(base, range);
  assert.equal(tab.rangeLabel(fallback), 'Last 7 days');
  assert.deepEqual(feed.effectiveUsageRange(range, fallback), { kind: 'days', days: 7 });
  const clipped = offlineCachedPage(page(), range);
  assert.equal(tab.rangeLabel(clipped), String(clipped.range.from) + '/' + clipped.range.to);
  assert.deepEqual(calendar.range(feed.effectiveUsageRange(range, clipped), today, null), clipped.range);
});

async function offlineUsage(t) {
  const { load, textOn } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const usage = await import('../main/ets/state/UsageFeed.ts');
  const host = { id: 'h', name: 'Mac', online: true };
  const store = { hosts: [host], usageLimitHosts: [], usageLimits: { cards: [] } };
  let now = from;
  const feed = new usage.UsageFeed(async (_id, method, params) => {
    if (method !== 'usage.summary') throw Error('unavailable');
    const row = { day: params.dayStarts.indexOf(from), agentId, input: 80, requests: 7, turns: 2 };
    return { days: [row], models: [{ ...row, model: 'M' }], projects: [], clock: [], sources: {},
      agents: [agentId], pricesAsOf: '', first: from };
  }, state => { store.usage = state; }, () => calendar, () => now);
  t.after(() => feed.close());
  feed.setRange({ kind: 'days', days: 7 });
  feed.open([host]);
  await new Promise(resolve => setImmediate(resolve));
  feed.statusChanged('h', { fromComputer: true, unavailable: false, scanning: null, logs: [], recordSince: null });
  store.hosts = [{ ...host, online: false, connection: 'offline' }];
  feed.updateHosts(store.hosts);
  assert.equal(store.usage.page.scope, 'computer');
  assert.equal(store.usage.page.cached, true);

  let filters;
  const { UsageTabView } = load('pages/UsageTabView.ets', {
    ...await import('../main/ets/yuyu/parity/YuyuUsageText.ts'), ...load('theme/UsageFilterStrings.ets'),
    ...usage, ...await import('../main/ets/components/UsageFormat.ts'),
    ...await import('../main/ets/components/UsageStats.ts'), loadUsageFilterSelection: () => ({}),
    i18n: { System: { is24HourClock: () => true } },
    usageLimitsFullest: () => null, scaledFont: n => n,
    UsageFilters: props => { filters = props; return { margin() {} }; },
  });
  const tab = Object.assign(new UsageTabView.struct(), { store, palette: {}, strings: { language: 'en' } });
  tab.build = tab.Content;
  tab.Limits = () => {};
  function render() {
    filters = undefined;
    tab.selection = { scope: store.usage.scope, range: store.usage.range, agentId: '', metric: 'requests' };
    const text = textOn(tab);
    return { text, filters };
  }
  return { feed, store, render, tomorrow() { now = calendar.add(1, now); feed.tick(); return now; } };
}

test('offline scope changes keep the source picker and never export another source', async t => {
  const { feed, store, render } = await offlineUsage(t);
  feed.setScope('kettu');
  assert.equal(store.usage.page?.scope, undefined);
  assert.deepEqual(store.usage.used.h, []);
  const { text, filters } = render();
  assert.match(text, /Only Yuyu Code.*Not read yet/);
  assert.doesNotMatch(text, /Export|No usage yet/);
  assert.equal(filters.fromComputer, true);
  assert.equal(filters.scope, 'kettu');
  feed.setScope('computer');
  assert.match(render().text, /Export full JSON/);
  const data = JSON.parse((await exported(store.usage.page, 'requests'))('json').text);
  assert.equal(data.filters.scope, 'computer');
  assert.equal(data.totals.requests, 7);
});

test('dates outside the cached days show a notice without a zero report or export', async t => {
  const { feed, store, render, tomorrow } = await offlineUsage(t);
  const today = tomorrow();
  feed.setRange({ kind: 'custom', from: today, to: today });
  assert.equal(store.usage.page?.range, undefined);
  const { text, filters } = render();
  assert.match(text, /May 3.*Not read yet/);
  assert.doesNotMatch(text, /Export|No usage yet/);
  assert.equal(filters.range.from, today);
  feed.setScope('kettu');
  assert.match(render().text, /Only Yuyu Code.*Not read yet/);
  feed.setScope('computer');
  feed.setRange({ kind: 'custom', from, to: today });
  assert.deepEqual(store.usage.page.range, { from, to: today });
  const data = JSON.parse((await exported(store.usage.page))('json').text);
  assert.deepEqual(data.filters.range, { from: '2026-05-02', to: '2026-05-02' });
  assert.equal(data.totals.tokens, 80);
});

test('the offline Today preset checks the selected day before falling back to a week', async t => {
  const { feed, store, render, tomorrow } = await offlineUsage(t);
  tomorrow();
  feed.setRange({ kind: 'days', days: 1 });
  assert.equal(store.usage.page?.range, undefined);
  assert.match(render().text, /May 3.*Not read yet/);
});
