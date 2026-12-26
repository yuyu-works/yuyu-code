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
  t.mock.timers.tick(60000);
  await tick();
  assert.equal(external()[0].failure, 'timeout');
  assert.equal(external()[0].title, 'cached');
  await feed.refresh();
  late(snapshot('late'));
  await tick();
  assert.equal(external()[0].title, 'retry');
});
