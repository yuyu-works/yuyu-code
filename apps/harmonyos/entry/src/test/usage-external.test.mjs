import assert from 'node:assert/strict';
import test from 'node:test';
import { UsageFeed } from '../main/ets/state/UsageFeed.ts';
import { UsageLimitsFeed } from '../main/ets/state/UsageLimitsFeed.ts';

const a = { id: 'a', name: 'One', online: true };
const b = { id: 'b', name: 'Two', online: true };
const offline = { ...a, online: false };
const change = { type: 'usage.externalQuotasChanged' };
const read = 'usage.externalQuotas';
const force = 'usage.refreshExternalQuotas';
const tick = () => new Promise(resolve => setImmediate(resolve));
const source = { sourceKey: 'plugin:p:s', title: 'Source', state: 'ready', readAt: 12, error: null };
const balance = { label: 'Wallet', currency: 'CNY', amount: 0, expiresAt: 500 };
const window = { window: 'hour', label: 'Hour', usedPercent: null, state: 'ok', observedAt: 12, resetsAt: 800 };
const card = { key: 'ext:plugin:p:s:x', title: 'Plan', sourceKey: source.sourceKey, state: 'ready',
  observedAt: 12, limits: [window], balances: [balance] };
const snapshot = (title, extra = {}) => ({ sources: [source], cards: [{ ...card, title, ...extra }], updatedAt: 14 });
const empty = { sources: [], cards: [], updatedAt: 15 };
const fail = code => Object.assign(Error('private detail'), { code });

function setup(reply, native = []) {
  let state;
  const calls = [];
  const feed = new UsageLimitsFeed(async (id, method, params) => {
    if (method === 'agents.list') return native;
    if (method === 'agents.refreshLimits') return null;
    calls.push([id, method, params]);
    return reply(id, method);
  }, next => { state = next; });
  return { feed, calls, external: () => state.limits.external ?? [], native: () => state.limits.cards };
}

test('only the selected online computers read on open, change events never force or wake the composer', async () => {
  const { feed, calls } = setup(id => snapshot(id));
  feed.updateHosts([a, b]);
  feed.ensureHostAgents('a');
  await tick();
  assert.deepEqual(calls, []);
  feed.open([a, b], ['a']);
  await tick();
  assert.deepEqual(calls, [['a', read, null]]);
  feed.updateHosts([a, b], ['a']);
  feed.receive('b', change);
  const stats = new UsageFeed(async () => null, () => {});
  for (const event of [change, { type: 'event', event: change }]) {
    assert.equal(stats.receive('a', event), false);
    assert.equal(feed.receive('a', event), true);
    await tick();
  }
  assert.deepEqual(calls, Array(3).fill(['a', read, null]));
  feed.updateHosts([offline, b]);
  await tick();
  feed.receive('a', change);
  feed.refresh();
  feed.refresh();
  await tick();
  assert.deepEqual(calls.slice(3), [['b', read, null], ['b', force, { force: true }]]);
  feed.close();
  feed.receive('b', change);
  await tick();
  assert.equal(calls.length, 5);
});

test('per-host pending reads coalesce changes and manual refreshes without delaying native cards', async () => {
  const pending = [];
  const { feed, calls, external, native } = setup(id => id === 'b' ? snapshot('fast') :
    new Promise(resolve => pending.push(resolve)), [{ id: 'codex', name: 'Codex', state: 'ready', limits: [window] }]);
  feed.open([a, b]);
  await tick();
  assert.ok(native().length);
  assert.ok(external().some(row => row.title === 'fast'));
  for (let i = 0; i < 3; i++) feed.receive('a', change);
  assert.equal(pending.length, 1);
  pending.shift()(snapshot('first'));
  await tick();
  assert.equal(pending.length, 1);
  feed.refresh();
  feed.refresh();
  pending.shift()(snapshot('second'));
  await tick();
  feed.refresh();
  feed.receive('a', change);
  feed.receive('a', change);
  pending.shift()(snapshot('forced'));
  await tick();
  pending.shift()(snapshot('last'));
  await tick();
  assert.deepEqual(calls.filter(call => call[0] === 'a').map(call => call[1]), [read, read, force, read]);
  assert.ok(external().some(row => row.title === 'last'));
});

test('old hosts stay hidden until reconnect, failures retain readings, uninstall clears them', async () => {
  let answer = fail('unknown_method');
  const { feed, calls, external } = setup(id => {
    if (id === 'b') return snapshot('new');
    if (answer instanceof Error) throw answer;
    return answer;
  });
  feed.open([a, b]);
  await tick();
  feed.receive('a', change);
  await feed.refresh();
  assert.equal(calls.filter(call => call[0] === 'a').length, 1);
  assert.deepEqual(external().map(row => row.title), ['new']);
  feed.updateHosts([offline, b]);
  answer = snapshot('back');
  feed.updateHosts([a, b]);
  await tick();
  const item = () => external().find(row => row.hostId === 'a');
  assert.equal(item().balances[0].expiresAt, 500);
  assert.equal(item().balances[0].amount, 0);
  assert.equal(item().limits[0].usedPercent, null);
  for (answer of [fail('permission_denied'), fail('timeout'), null, {}, { ...empty, cards: [{}] },
    snapshot('bad', { balances: [{ ...balance, amount: null }] })]) {
    feed.receive('a', change);
    await tick();
    assert.equal(item().title, 'back');
    assert.equal(item().state, 'error');
    assert.doesNotMatch(JSON.stringify(item()), /private detail/);
  }
  answer = empty;
  feed.receive('a', change);
  await tick();
  assert.equal(item(), undefined);
});

test('closing, forgetting, changing selection and reconnecting discard late snapshots', async () => {
  for (const transition of ['close', 'forget', 'select', 'offline']) {
    const pending = [];
    const { feed, external } = setup(() => new Promise(resolve => pending.push(resolve)));
    feed.open([a]);
    await tick();
    if (transition === 'close') feed.close();
    if (transition === 'forget') feed.forget('a');
    if (transition === 'select') feed.updateHosts([a], []);
    if (transition === 'offline') feed.updateHosts([offline]);
    feed.open([a]);
    await tick();
    assert.equal(pending.length, 2, transition);
    pending[1](snapshot('current'));
    await tick();
    pending[0](snapshot('late'));
    await tick();
    assert.deepEqual(external().map(row => row.title), ['current']);
  }
});

test('a silent host times out and its late response cannot replace a retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let late;
  let attempt = 0;
  const { feed, external } = setup(() => ++attempt === 2 ? new Promise(resolve => { late = resolve; }) :
    snapshot(attempt === 1 ? 'cached' : 'retry'));
  feed.open([a]);
  await tick();
  feed.receive('a', change);
  assert.equal(external()[0].state, 'reading');
  t.mock.timers.tick(60000);
  await tick();
  assert.equal(external()[0].failure, 'timeout');
  assert.equal(external()[0].title, 'cached');
  await feed.refresh();
  late(snapshot('late'));
  await tick();
  assert.equal(external()[0].title, 'retry');
});

test('identity uses the native brand and email, never the label, tier, or unselected hosts', async t => {
  const { setCryptoPrimitives } = await import('@yuyu/kit');
  const { createHash } = await import('node:crypto');
  const previous = setCryptoPrimitives({ sha256: async bytes => createHash('sha256').update(bytes).digest() });
  t.after(() => setCryptoPrimitives(previous));
  const identity = createHash('sha256').update('kettu:quota-account:v1\0claude\0person@example.org').digest('hex');
  const { feed, external, native } = setup(id => snapshot(id, { accountIdentityHash: identity }));
  feed.open([a, b]);
  await tick();
  assert.equal(external().length, 1);
  feed.receive('a', { type: 'agent.status', status: { id: 'claude-code~work', name: 'Claude', state: 'ready',
    account: { kind: 'account', label: 'Team', tier: 'Plus', email: ' Person@EXAMPLE.org ' }, limits: [window] } });
  assert.equal(external().length, 0, 'no duplicate while the native digest is pending');
  await tick();
  assert.equal(native().length, 1);
  assert.equal(external().length, 0);
  feed.updateHosts([a, b], ['b']);
  await tick();
  assert.equal(native().length, 0);
  assert.deepEqual(external().map(row => row.hostId), ['b']);
  assert.doesNotMatch(JSON.stringify(external()), /person@example|[0-9a-f]{64}/i);
  feed.updateHosts([a, b], []);
  assert.equal(external().length, 0);
});

test('same titles, missing identities and pools stay separate, usable readings win over newer stale ones', async () => {
  const hash = 'a'.repeat(64);
  const { feed, external } = setup(id => {
    const rows = [
      { accountIdentityHash: hash, observedAt: id === 'a' ? 100 : 10, state: id === 'a' ? 'stale' : 'ready' },
      { accountIdentityHash: (id === 'a' ? 'b' : 'c').repeat(64) },
      {}, { pooled: { count: 2 }, accountIdentityHash: hash },
    ];
    return { sources: [source], updatedAt: 1, cards: rows.map((row, i) => ({ ...card, ...row, key: card.key + i, limits: [{ ...window, usedPercent: 35, resetsAt: null }], balances: [] })) };
  });
  feed.open([a, b]);
  await tick();
  assert.equal(external().length, 7);
  assert.equal(new Set(external().map(row => row.key)).size, 7);
  assert.ok(external().every(row => row.twin));
  assert.equal(external().find(row => row.key.endsWith('0')).hostId, 'b');
  feed.forget('b');
  assert.equal(external().length, 4);
  assert.equal(external().find(row => row.key.endsWith('0')).state, 'stale');
});

test('source-only failures, setup, reading, disabled and cached cards have safe bilingual labels', async () => {
  const { external, feed } = setup(() => ({
    sources: ['error', 'needs_setup', 'reading', 'disabled'].map(state => ({
      ...source, sourceKey: state, state, title: state, error: 'private detail',
    })).concat([source]),
    cards: [{ ...card, state: 'stale', limits: [], error: null }], updatedAt: 45,
  }));
  feed.open([a]);
  await tick();
  assert.equal(external().length, 5);
  const { externalQuotaNote, externalWindowValue } = await import('../main/ets/state/UsageLimitsFormat.ts');
  const notes = external().map(row => externalQuotaNote(row, 100, 'en'));
  assert.equal(new Set(notes).size, 5);
  assert.doesNotMatch(JSON.stringify(external()) + notes.join(''), /private detail/);
  const stale = external().find(row => row.state === 'stale');
  assert.equal(stale.balances[0].amount, 0);
  assert.match(externalQuotaNote(stale, 100, 'zh-CN'), /上次/);
  assert.equal(externalWindowValue(window, 'used'), '—');
  assert.equal(externalWindowValue({ ...window, usedPercent: 0 }, 'used'), '0%');
  assert.equal(externalWindowValue({ ...window, usedPercent: 0 }, 'left'), '100%');
});

test('external-only cards redraw labels, amounts and used/left on the same usage section', async () => {
  const { load, open, textOn } = await import('../../../yuyu_kit/src/test/ets-page.mjs');
  const model = await import('../main/ets/state/UsageLimitsModel.ts');
  const format = await import('../main/ets/state/UsageLimitsFormat.ts');
  const { UsageLimitsSection } = load('components/UsageLimitsSection.ets',
    { ...model, ...format, scaledFont: size => size, MONO_FONT_FAMILY: 'mono' });
  const entry = { ...card, sourceTitle: 'Source', hostName: 'One', twin: true, tier: null, pooled: null,
    limits: [{ ...window, usedPercent: 0 }], balances: [{ ...balance, amount: 12345678 }] };
  const page = open(UsageLimitsSection, { external: [entry], cards: [], unreported: [], now: 100,
    language: 'en', palette: {}, textSizeIndex: 2, displayMode: 'used' });
  const first = textOn(page);
  assert.match(first, /Plan · One/);
  assert.match(first, /12,345,678/);
  assert.match(first, /0%/);
  assert.doesNotMatch(first, /No agent has reported/);
  page.displayMode = 'left';
  page.language = 'zh-CN';
  page.external = [{ ...entry, title: 'New', state: 'error', failure: 'denied', balances: [],
    limits: [{ ...window, usedPercent: 20 }] }];
  const second = textOn(page);
  assert.match(second, /New · One/);
  assert.match(second, /80%/);
  assert.match(second, /没有读取权限/);
  assert.doesNotMatch(second, /12,345,678/);
});

test('an offline export uses only contributing hosts even while quota requests fail', async () => {
  const { usageExport } = await import('../main/ets/components/UsageExport.ts');
  const calls = [];
  let current;
  const stats = new UsageFeed(async (id, method, params) => {
    calls.push(method);
    if (method !== 'usage.summary') throw Error('private failure');
    const row = { day: params.dayStarts.indexOf(params.from), agentId: 'codex', input: id === 'a' ? 80 : 11 };
    return { days: [row], models: [{ ...row, model: 'model-' + id }], projects: [{ ...row, project: 'project-' + id }],
      agents: ['codex'], pricesAsOf: '', sources: {}, first: params.from, clock: [] };
  }, state => { current = state; });
  const { feed, external } = setup(() => { throw fail('permission_denied'); });
  try {
    stats.open([a, b]);
    feed.open([a, b]);
    await tick();
    assert.equal(external()[0].failure, 'denied');
    stats.updateHosts([offline], [offline, b]);
    const before = calls.length;
    const snapshot = current.page;
    const run = format => usageExport(snapshot, 'tokens', null, new Map(), format, 0);
    const data = JSON.parse(run('json').text);
    assert.equal(data.filters.host, 'One');
    assert.equal(data.filters.cached, true);
    assert.equal(data.totals.tokens, 80);
    assert.doesNotMatch(run('csv').text + run('json').text, /Two|model-b|project-b|private failure|private detail/);
    assert.equal(calls.length, before);
  } finally {
    stats.close();
    feed.close();
  }
});
