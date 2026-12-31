import assert from 'node:assert/strict';
import test from 'node:test';
import * as copy from '../main/ets/state/UsageSubscriptionText.ts';
import { UsageLimitsFeed } from '../main/ets/state/UsageLimitsFeed.ts';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import { parseRichAgentStatus } from '../main/ets/state/HostAgentsProtocol.ts';

const now = new Date(2026, 11, 25, 12).getTime();
const one = { id: 'one', name: 'Laptop', online: true };
const two = { id: 'two', name: 'Studio', online: true };
const window = { window: 'five_hour', label: '5h', state: 'ok', usedPercent: 43, resetsAt: now + 5000, observedAt: 9 };
const account = { kind: 'account', label: 'Claude Max', tier: '5x', email: 'example@example.invalid' };
const plan = (day, source = 'exact', checkedAt = 1) => ({ date: { day, source, checkedAt }, renews: source === 'estimated' });
const agent = (extra = {}) => ({ id: 'claude-code~a', harnessId: 'claude-code', name: 'A', state: 'ready',
  signIn: 'signed-in', account, subscription: plan('2026-12-25'), ...extra });
const tick = () => new Promise(resolve => setImmediate(resolve));

function setup(list, enabled = true) {
  const frames = [];
  const requests = [];
  const feed = new UsageLimitsFeed(async (host, method, params) => {
    requests.push([host, method, params]);
    if (method === 'agents.list') return list(host);
    if (method === 'usage.externalQuotas') return { sources: [], cards: [], updatedAt: now };
    return null;
  }, frame => frames.push(frame), () => now, enabled);
  const last = () => frames.at(-1);
  const cards = () => last().limits.cards;
  const status = (status, id = one.id) => feed.receive(id, { type: 'event', event: { type: 'agent.status', status } });
  return { feed, frames, last, cards, status, requests };
}

test('the very first frame reads, then distinguishes empty, unreported and offline', async () => {
  const pending = Promise.withResolvers();
  const { feed, frames, last } = setup(() => pending.promise);
  feed.setUsed({});
  feed.open([one]);
  await tick();
  assert.ok(frames.length);
  for (const frame of frames) {
    assert.equal(frame.phase, 'reading');
    assert.equal(frame.busy, true);
  }
  pending.resolve([]);
  await feed.refresh();
  assert.equal(last().phase, 'empty');
  feed.setUsed({ one: ['plain'] });
  feed.receive('one', { type: 'agent.status', status: { id: 'plain', name: 'Plain', state: 'ready' } });
  assert.equal(last().phase, 'unreported');
  feed.updateHosts([{ ...one, online: false }]);
  assert.equal(last().phase, 'offline');
  assert.equal(last().busy, false);
  feed.close();
});

test('first failure is retryable, later list failure keeps rows and successful retry clears the error', async () => {
  let fail = true;
  const { feed, last, cards } = setup(() => {
    if (fail) throw Error('private detail');
    return [agent({ limits: [window] })];
  });
  feed.open([one]);
  await feed.refresh();
  assert.equal(last().phase, 'failed');
  assert.deepEqual(last().failedHosts, ['Laptop']);
  fail = false;
  await feed.refresh();
  assert.equal(last().phase, 'ready');
  fail = true;
  await feed.refresh();
  assert.equal(cards()[0].limits[0].usedPercent, 43);
  assert.equal(last().phase, 'failed');
  assert.equal(cards()[0].state, 'failed');
  fail = false;
  await feed.refresh();
  assert.equal(cards()[0].state, 'ready');
  assert.deepEqual(last().failedHosts, []);
  feed.close();
});

test('a live status beats a late list and invalid dates and stops cannot erase it', async () => {
  const pending = Promise.withResolvers();
  const { feed, status, cards } = setup(() => pending.promise);
  feed.open([one]);
  await tick();
  const stopped = agent({ subscription: { ...plan('2026-12-31'), stopped: { at: now }, bots: 2 } });
  status(stopped);
  pending.resolve([agent()]);
  await feed.refresh();
  assert.deepEqual(cards()[0]?.subscription, parseRichAgentStatus(stopped).subscription);
  for (const subscription of [{ renews: false, stopped: {} }, plan('2026-02-29'), plan('2026-12-31', 'guess'),
    { renews: 'yes' }, { renews: false, date: {} }]) status(agent({ subscription }));
  assert.equal(cards()[0].subscription.stoppedAt, now);
  status(agent({ credentialExpired: true }));
  assert.equal(cards()[0].loginRequired, true);
  assert.equal(cards()[0].subscription.stoppedAt, undefined);
  status(agent());
  assert.equal(cards()[0].loginRequired, false);
  feed.close();
});

test('changing filters, closing or disconnecting detaches a blocked list before another read', async () => {
  for (const action of ['filter', 'close', 'offline']) {
    const old = Promise.withResolvers();
    let first = true;
    const { feed, last, cards } = setup(() => {
      if (first) { first = false; return old.promise; }
      return [agent({ name: 'Fresh', limits: [window] })];
    });
    feed.open([one, two], ['one']);
    await tick();
    if (action === 'close') feed.close();
    if (action === 'offline') feed.updateHosts([{ ...one, online: false }, two], ['one']);
    feed.open([one, two], [action === 'filter' ? 'two' : 'one']);
    await tick();
    assert.equal(cards()[0]?.name, 'Fresh', action);
    old.resolve([agent({ name: 'Old', limits: [window] })]);
    await tick();
    assert.ok(last().hosts.every(h => h.agents.every(a => a.name !== 'Old')));
    feed.close();
  }
});

test('one account has independent winners for date, explicit renewal and quota across a host filter', async () => {
  const { feed, cards } = setup(id => id === 'one' ? [
    agent({ subscription: { ...plan('2027-01-31', 'estimated', 99), renewsSet: true, bots: 2 }, limits: [window] }),
    agent({ id: 'local', account: { ...account, email: null } }),
    agent({ id: 'workspace', account: { ...account, label: 'Claude Team' } }),
  ] : [
    agent({ id: 'other', subscription: { ...plan('2026-12-27', 'user', 20), routines: 3, stopped: { at: now } },
      limits: [{ ...window, observedAt: 12 }] }),
    agent({ id: 'exact', subscription: plan('2026-12-29', 'exact', 2) }),
    agent({ id: 'new', subscription: { ...plan('2026-12-30', 'exact', 3), bots: 1 } }),
    agent({ id: 'local', account: { ...account, email: null } }),
  ]);
  feed.open([one, two]);
  await feed.refresh();
  assert.equal(cards().length, 4);
  const combined = cards().find(c => c.agentId === 'claude-code~a');
  assert.equal(combined.places.length, 4);
  assert.equal(combined.subscription.date.day, '2026-12-30');
  assert.equal(combined.subscription.renews, true);
  assert.equal(combined.subscription.stoppedAt, now);
  assert.equal(combined.subscription.bots, 3);
  assert.equal(combined.subscription.routines, 3);
  feed.updateHosts([one, two], ['one']);
  const filtered = cards().find(c => c.key === combined.key);
  assert.equal(filtered.readOn, 'two');
  assert.equal(filtered.subscription.date.day, '2026-12-30');
  assert.equal(filtered.places.length, 1);
  feed.close();
});

test('login and safe quota errors without windows are visible, never-signed-in and reset errors are separate', async () => {
  const { feed, cards, last } = setup(() => [
    agent({ id: 'expired', account: null, signIn: 'expired', subscription: undefined }),
    agent({ id: 'new', account: null, signIn: 'required', subscription: undefined }),
    agent({ id: 'error', account: null, limitsError: 'network failure: private detail', subscription: undefined }),
    agent({ id: 'reset', account: null, resetsError: 'details', subscription: undefined }),
    agent({ id: 'required', signIn: 'required', subscription: undefined }),
  ]);
  feed.open([one]);
  await feed.refresh();
  assert.deepEqual(cards().map(c => c.agentId).sort(), ['error', 'expired', 'required']);
  assert.equal(cards().find(c => c.agentId === 'error').limitsError, 'offline');
  assert.ok(cards().filter(c => c.loginRequired).length === 2);
  assert.doesNotMatch(JSON.stringify(last()), /private detail/);
  feed.close();
});

test('with the gate off, a date-only agent stays out of the old list and sends no extra requests', async () => {
  const { feed, cards, requests } = setup(() => [agent()], false);
  feed.open([one]);
  await feed.refresh();
  assert.deepEqual(cards(), []);
  assert.ok(requests.every(([, method]) => method === 'agents.list' || method.startsWith('usage.')));
  feed.close();
});

test('refreshing a single agent before the tab opens reads its host then requests limits only', async () => {
  const { feed, requests } = setup(() => [agent()]);
  feed.updateHosts([one]);
  await feed.refreshAgent('one', 'claude-code~a');
  assert.deepEqual(requests.map(([, method]) => method), ['agents.list', 'agents.refreshLimits']);
});

test('subscription writes omit untouched fields, preserve false and null and reject invalid days', () => {
  const wire = new LiveSessions('one', 'Laptop');
  for (const patch of [{ day: '2024-02-29' }, { day: null }, { renews: false }, { renews: null }]) {
    const req = wire.setAgentSubscription('local', patch);
    assert.equal(req.method, 'agents.setSubscription');
    assert.deepEqual(req.params, { agentId: 'local', ...patch });
    wire.receive({ type: 'response', id: req.id, result: null });
  }
  for (const patch of [{}, { day: '2026-02-29' }, { day: '2026-1-01' }, { renews: 1 }]) {
    assert.throws(() => wire.setAgentSubscription('local', patch));
  }
});

test('saves recheck membership, skip old, offline and other workspaces, and retry only failed computers', async () => {
  const third = { id: 'three', name: 'Away', online: true };
  let moved = false;
  const { feed, cards } = setup(id => id === 'one' ? [
    agent({ subscription: { renews: false }, providers: [] }), agent({ id: 'old', subscription: undefined }),
    agent({ id: 'team', account: { ...account, label: 'Claude Team' } }),
    agent({ id: 'signed-out', signIn: 'expired' }),
  ] : [agent({ id: 'local', account: moved ? { ...account, email: 'other@example.invalid' } : account })]);
  feed.open([one, two, third]);
  await feed.refresh();
  feed.updateHosts([one, two, { ...third, online: false }], ['one']);
  const calls = [];
  const write = async (host, id) => { calls.push([host, id]); if (host === 'two') throw Error('private'); };
  const key = cards()[0]?.key;
  const failed = await feed.saveSubscription(key, { renews: false }, write);
  assert.deepEqual(calls, [['one', 'claude-code~a'], ['two', 'local']]);
  assert.deepEqual(failed.map(f => f.hostName), ['Studio']);
  moved = true;
  await feed.saveSubscription(key, { renews: false }, write, failed);
  assert.equal(calls.length, 2);
  feed.close();
});

test('a failed subscription edit survives offline retries and only reaches the original account on reconnect', async () => {
  const third = { id: 'three', name: 'Away', online: true };
  let owner = 'original';
  const { feed, cards } = setup(host => [agent({
    id: 'claude-code~' + host, account: { ...account, id: host === third.id ? owner : 'original' },
  })]);
  feed.open([one, two, third]);
  await feed.refresh();
  const key = cards()[0].key;
  const change = { day: '2027-01-20' };
  const writes = [];
  const write = async (host, id, patch) => { writes.push([host, id, patch]); };
  const failed = await feed.saveSubscription(key, change, async host => {
    if (host !== one.id) throw Error('offline');
  });
  assert.deepEqual(failed.map(place => place.hostId).sort(), ['three', 'two']);
  feed.updateHosts([one, two, { ...third, online: false }]);
  const remaining = await feed.saveSubscription(key, change, write, failed);
  assert.deepEqual(writes, [['two', 'claude-code~two', change]]);
  assert.deepEqual(remaining.map(place => place.hostId), ['three']);
  const offline = await feed.saveSubscription(key, change, write, remaining);
  assert.deepEqual(offline.map(place => place.hostId), ['three']);
  assert.equal(writes.length, 1);

  owner = 'different';
  feed.updateHosts([one, two, third]);
  await feed.saveSubscription(key, change, write, offline);
  await tick();
  assert.equal(writes.length, 1);
  assert.equal(cards().length, 2);
  owner = 'original';
  await feed.refresh();
  assert.deepEqual(await feed.saveSubscription(key, change, write, offline), []);
  assert.deepEqual(writes, [['two', 'claude-code~two', change], ['three', 'claude-code~three', change]]);
  feed.close();
});

test('workspace ids disambiguate identical labels and emails, and missing emails never merge', async () => {
  const { feed, cards } = setup(id => [
    agent({ account: { ...account, id }, limits: [window] }),
    agent({ id: 'anon', account: { ...account, id: 'common', email: null }, limits: [window] }),
  ]);
  feed.open([one, two]);
  await feed.refresh();
  assert.equal(cards().length, 4);
  assert.equal(new Set(cards().map(c => c.key)).size, 4);
  feed.close();
});

test('a status right after open is not lost before the list starts', async () => {
  const { feed, cards, status } = setup(() => [agent({ limits: [window] })]);
  feed.open([one]);
  status(agent({ subscription: plan('2027-02-15'), limits: [window] }));
  await feed.refresh();
  assert.equal(cards()[0].subscription?.date?.day, '2027-02-15');
  feed.close();
});

test('a new account id without email cannot receive the previous owner’s edit or sheet', async () => {
  let owner = 'old';
  const { feed, cards } = setup(() => [agent({ account: { ...account, email: null, id: owner }, limits: [window] })]);
  feed.open([one]);
  await feed.refresh();
  const before = cards()[0].key;
  owner = 'new';
  const writes = [];
  await feed.saveSubscription(before, { renews: false }, async id => { writes.push(id); });
  assert.deepEqual(writes, []);
  assert.notEqual(cards()[0].key, before);
  feed.close();
});

test('a recheck visits the computer that reported a stop before a newer healthy reading', async () => {
  const { feed, cards } = setup(id => [agent({ id: id + '-local', limits: [window],
    subscription: id === 'two' ? { renews: true, stopped: { at: now } } : plan('2026-12-25') })]);
  feed.open([one, two]);
  await feed.refresh();
  const calls = [];
  const { refreshUsageLimits } = await import('../main/ets/state/UsageLimitsModel.ts');
  await refreshUsageLimits(cards()[0], async (id, agentId) => { calls.push([id, agentId]); });
  assert.deepEqual(calls, [['two', 'two-local']]);
  feed.close();
});

test('a link from the agent joins the list read and discards replies after a disconnect', async () => {
  const first = Promise.withResolvers();
  const { feed, requests } = setup(() => first.promise);
  feed.open([one]);
  const waiting = feed.waitForAgents(one.id);
  await tick();
  assert.equal(requests.filter(([, method]) => method === 'agents.list').length, 1);
  feed.updateHosts([{ ...one, online: false }]);
  first.resolve([agent()]);
  await assert.rejects(waiting);
  feed.close();
});

for (const [name, data, zh, en] of [
  ['estimated', agent({ subscription: plan('2027-01-09', 'estimated') }),
    ['约1月9日续费', '还有 15 天', '约1月9日续费', '还有 15 天。按开通日每月续一次推算，实际以官网为准。'],
    ['Renews around Jan 9', '15 days left', 'Renews around Jan 9', /15 days left.*estimated/i]],
  ['exact', agent({ subscription: plan('2027-01-09') }),
    ['1月9日到期', '还有 15 天', '1月9日到期', '还有 15 天。来自官网的登录信息。'],
    ['Expires Jan 9', '15 days left', 'Expires Jan 9', /15 days left.*sign-in/]],
  ['manual', agent({ subscription: plan('2027-01-09', 'user') }),
    ['1月9日到期', '你填的 · 还有 15 天', '1月9日到期', '还有 15 天。你填的。'],
    ['Expires Jan 9', 'Entered by you · 15 days left', 'Expires Jan 9', '15 days left. Entered by you.']],
  ['soon', agent({ subscription: plan('2026-12-28') }),
    ['3 天后到期', '12月28日', '12月28日到期', '还有 3 天。到期后开不了新会话。'],
    ['Expires in 3 days', 'Dec 28', 'Expires Dec 28', /3 days left.*New sessions/]],
  ['stopped', agent({ subscription: { ...plan('2026-12-20'), stoppedAt: now - 86400000 } }),
    ['已停', '昨天发现的', '12月24日停了', '没续费，或者扣款没成。昨天 12:00 发现的。'],
    ['Plan stopped', 'Detected yesterday', 'Stopped Dec 24', /payment failed.*yesterday/]],
  ['login', { loginRequired: true, loginHosts: ['Laptop'] },
    ['要重新登录', '', '要重新登录', '登录过期了。到 Laptop 上重新登录。'],
    ['Sign in again', '', 'Sign in again', 'Sign-in expired. Sign in again on Laptop.']],
  ['undated', agent({ subscription: { renews: false } }),
    ['填到期日', '登录信息里没有日期', '还没有到期日', '登录信息里没有日期。'],
    ['Set expiry date', 'No date in sign-in information', 'No expiry date yet', 'No date in sign-in information.']],
  ['past', agent({ subscription: plan('2026-12-21') }),
    ['12月21日过了', '还没核对到新日期', '12月21日过了', '还没核对到新日期。'],
    ['Dec 21 has passed', 'Awaiting confirmation', 'Dec 21 has passed', 'Awaiting confirmation.']],
  ['missing', {}, ['', '', '', ''], ['', '', '', '']],
]) {
  test('subscription row and detail in both languages: ' + name, () => {
    for (const [language, expected] of [['zh-CN', zh], ['en', en]]) {
      const { title, detail, heading, note } = copy.subscriptionCopy(data, now, language);
      [title, detail, heading, note].forEach((value, i) => {
        if (expected[i] instanceof RegExp) assert.match(value, expected[i]);
        else assert.equal(value, expected[i]);
      });
    }
  });
}

test('source, discovery day and remaining time occupy the right subtitle once', () => {
  const subtitle = subscription => copy.subscriptionCopy({ subscription }, now, 'zh-CN').detail;
  assert.equal(subtitle({ ...plan('2026-12-28', 'estimated'), renews: false }), '约12月28日');
  assert.equal(subtitle({ date: { ...plan('2027-01-09').date, asOf: '2026-12-10' } }), '截至12月10日');
  assert.equal(subtitle(plan('2026-12-22', 'user')), '你填的');
  assert.equal(subtitle({ stoppedAt: now }), '今天发现的');
  assert.equal(subtitle({ stoppedAt: now - 5 * 86400000 }), '12月20日发现的');
});

test('visible accounts go first without scheduling a new read', async () => {
  const rows = ['a', 'b'].map(id => agent({ id, limits: [window],
    account: { ...account, email: id + '@example.invalid' } }));
  const { feed, requests, cards } = setup(() => rows);
  feed.open([one]);
  await feed.refresh();
  const key = cards().find(card => card.agentId === 'b').key;
  requests.length = 0;
  feed.setVisible(key, true);
  await tick();
  assert.deepEqual(requests, []);
  await feed.refresh();
  const order = () => requests.filter(r => r[1] === 'agents.refreshLimits').map(r => r[2].agentId);
  assert.deepEqual(order(), ['b', 'a']);
  requests.length = 0;
  feed.setVisible(key, false);
  await feed.refresh();
  assert.deepEqual(order(), ['a', 'b']);
  feed.close();
});
