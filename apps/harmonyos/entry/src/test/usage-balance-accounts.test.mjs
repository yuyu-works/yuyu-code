import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHostModelProvider } from '../main/ets/state/ProvidersProtocol.ts';
import { emptyParts } from '../main/ets/state/UsageTypes.ts';
import { ProviderBoard } from '../main/ets/yuyu/parity/ProviderBoard.ts';
import { usageWords } from '../main/ets/yuyu/parity/YuyuUsageText.ts';

function board(copies, language = 'en', failed = []) {
  const hosts = [], providers = {}, bindings = {};
  for (const [host, options] of Object.entries(copies)) {
    const { preset = 'demo', name = 'Demo', suffix = '4321', endpoint, online = true,
      total = 10, currency = 'USD', at = 1, error, unread, limit, configured } = options;
    hosts.push({ id: host, name: 'Computer ' + host, online });
    const id = options.id ?? 'provider-' + host;
    providers[host] = [parseHostModelProvider({
      id, name, presetId: preset, endpoints: { chat: endpoint, responses: options.responses }, key: { set: true, last4: suffix },
      balanceSpec: { reader: 'demo' }, currency: configured,
      balance: unread ? undefined : { total, currency, scope: options.scope, limit, error, fetchedAt: at, updatedAt: 100 - at },
    })];
    const config = { bindings: [{ providerId: id }] };
    bindings[host] = { common: config, [host]: config };
  }
  return new ProviderBoard(hosts, providers, bindings, null, language, failed);
}

test('synced balances use the latest success, union agents and target the right computer', () => {
  const copies = { a: {}, b: { at: 2, total: 24 }, c: { error: 'offline' } };
  const data = board(copies);
  assert.equal(data.cards.length, 1);
  const [row] = data.cards;
  assert.equal(row.read.amount, 24);
  assert.equal(row.host, 'b');
  assert.equal(row.key, 'provider-b');
  assert.equal(row.hostName, '');
  assert.deepEqual(row.agents, ['common', 'a', 'b', 'c']);
  assert.deepEqual(data.page.title.sums, [{ currency: 'USD', amount: 24 }]);
  assert.equal(data.note, '1 account');
  assert.doesNotMatch(JSON.stringify(data), /4321/);
  copies.b.online = false;
  copies.c.online = false;
  const [fallback] = board(copies).cards;
  assert.equal(fallback.host, 'a');
  assert.equal(fallback.key, 'provider-a');
  assert.equal(fallback.read.amount, 24);
});

test('all failures keep the newest stale balance or invalid key only once', () => {
  const copies = { a: { total: 11, at: 4, error: 'timeout', online: false }, b: { error: 'offline' } };
  const stale = board(copies);
  assert.equal(stale.page.title.failed, 1);
  assert.equal(stale.cards[0].read.old, 11);
  assert.equal(stale.cards[0].host, 'b');
  copies.a.error = '(HTTP 401)';
  const invalid = board(copies);
  assert.equal(invalid.page.needs, 1);
  assert.equal(invalid.heading, '1 needs attention');
  assert.equal(invalid.note, '1 invalid key');
});

test('different display names keep separate cards but share one total and one account', () => {
  const data = board({ a: {}, b: { name: 'Work', total: 15, at: 2 }, c: { name: 'Work', error: 'timeout' } });
  assert.deepEqual(data.cards.map(row => row.read.amount), [10, 15]);
  assert.deepEqual(data.cards.map(row => row.hostName), ['', '']);
  assert.deepEqual(data.page.title.sums, [{ currency: 'USD', amount: 15 }]);
  assert.equal(data.note, '1 account');
  const capped = board({ a: { limit: 20 }, b: { name: 'Work', at: 2, limit: 20, total: 3 } });
  assert.equal(capped.page.title.kind, 'keys');
  assert.equal(capped.page.title.sums[0].amount, 3);
});

test('only distinct accounts with matching names get computer labels', () => {
  const data = board({ a: {}, b: { suffix: 'abcd' }, c: { preset: 'other' }, d: { currency: 'CNY' },
    e: { suffix: null }, f: { id: 'same', suffix: '' }, g: { id: 'same', suffix: ' ' }, h: { name: 'Extra', suffix: '' } });
  assert.deepEqual(data.cards.map(row => row.hostName), [...'abcdefg'].map(id => 'Computer ' + id).concat(''));
  assert.deepEqual(data.page.title.sums.map(sum => sum.amount), [10, 10]);
  assert.match(data.note, /not added.*2 accounts/);
});

test('custom providers match by known hostname only and never by a preset of that name', () => {
  const data = board({ a: { preset: null, endpoint: 'https://API.example.org/v1' },
    b: { preset: null, endpoint: 'https://api.example.org:8443/v2', at: 2, total: 8 },
    c: { preset: null, endpoint: 'https://other.example.org/v1' },
    d: { preset: null }, e: { preset: null }, f: { preset: 'api.example.org' } });
  assert.equal(data.cards.length, 5);
  assert.equal(data.cards[0].host, 'b');
  assert.equal(data.page.title.sums[0].amount, 48);
});

test('a loading copy uses the known currency regardless of order and never replaces a reading', () => {
  const ready = { total: 0, online: false };
  const loading = { unread: true };
  for (const copies of [{ a: loading, b: ready }, { b: ready, a: loading }]) {
    const data = board(copies);
    assert.equal(data.cards.length, 1);
    assert.equal(data.cards[0].host, 'a');
    assert.equal(data.cards[0].read.kind, 'out');
    assert.equal(data.page.needs, 1);
  }
  assert.equal(board({ a: { ...loading, configured: 'CNY' }, b: ready }).cards.length, 2);
});

test('English counts agree with singular subjects and Chinese labels stay unchanged', () => {
  assert.equal(usageWords('en').needsAttention(1), '1 account needs attention');
  assert.equal(usageWords('en').needsAttention(2), '2 accounts need attention');
  assert.equal(usageWords('en').accounts(1), '1 account');
  assert.equal(usageWords('en').search(1), 'Search 1 account');
  assert.equal(usageWords('en').requests(1), '1 request');
  assert.equal(usageWords('zh-CN').search(1), '搜 1 个账号');
  assert.equal(board({ a: {} }, 'zh-CN').note, '1 个账户加起来');
});

test('metered spending plots thirty complete days without mixing currencies', () => {
  const stats = {
    today: 30, calendar: { add: (delta, day) => day + delta },
    starts: Array.from({ length: 32 }, (_, i) => i), summary: { days: [] },
  };
  const add = (day, currency, cost) => stats.summary.days.push({ day, agentId: 'agent',
    parts: { ...emptyParts(), currencies: [{ currency, cost, cacheSaved: 0 }] } });
  const metered = () => new ProviderBoard([{ id: 'a', online: true }],
    { a: [{ id: 'api', enabled: true, name: 'API' }] }, {}, stats);
  add(0, 'USD', 10);
  add(1, 'CNY', 3);
  add(30, 'CNY', 2);
  add(30, 'CNY', 4);
  const data = metered();
  assert.equal(data.month, '¥9.00');
  assert.deepEqual(data.monthCosts, [3, ...Array(28).fill(0), 6]);
  add(2, 'USD', 1);
  assert.equal(metered().month, '¥9.00 + $1.00');
  assert.deepEqual(metered().monthCosts, []);
  stats.starts = stats.starts.slice(2);
  assert.equal(metered().month, '');
  assert.deepEqual(metered().monthCosts, []);
});

test('different keys may share a wallet regardless of amounts and labels', () => {
  for (const total of [30, 28]) {
    const copies = { a: { total: 30 }, b: { total, suffix: '1234', name: 'Other label' } };
    const data = board(copies);
    assert.equal(data.cards.length, 2);
    assert.equal(data.total, '');
    assert.match(data.summary, /not added/i);
    assert.ok(board(copies, 'zh-CN').summary.includes('可能共用钱包的余额已分开列出'));
    assert.equal(data.page.title.kind, 'separate');
    const mixed = board({ ...copies, c: { preset: 'elsewhere' } });
    assert.equal(mixed.total, '$10.00');
    assert.deepEqual(mixed.page.title.sums, [{ currency: 'USD', amount: 10 }]);
  }
});

test('a New API key without a cap stays separate from wallet balances', () => {
  const key = { total: 8, scope: 'key' };
  const data = board({ a: key, b: { total: 30, scope: 'account', suffix: '5555' } });
  assert.equal(data.total, '$30.00');
  assert.equal(data.cards[0].read.kind, 'keyQuota');
  assert.equal(data.cards[0].read.left, 8);
  assert.equal(data.cards[0].read.limit, undefined);
  assert.equal(board({ a: key }).total, '');
  assert.equal(board({ a: key }).page.title.kind, 'keys');
  assert.equal(board({ a: key }).keysOnly, true);
  assert.equal(data.keysOnly, false);
  assert.equal(board({ a: { ...key, error: 'timeout' }, b: { preset: 'other' } }).total, '$10.00');
});

test('the balance tile dates an old amount by its last success', () => {
  const at = new Date(2026, 11, 28, 10, 37).getTime();
  const data = board({ a: { at, error: 'timeout' } });
  assert.match(data.summary, /Last read .*10:37/);
  assert.match(data.summary, /failed/i);
  assert.equal(data.cards[0].read.at, at);
  const stale = new ProviderBoard([{ id: 'h', online: true }], {
    h: [{ id: 'p', enabled: true, name: 'Service', balanceReader: 'custom', balance: { total: 5, currency: 'USD', fetchedAt: at } }],
  }, {}, null, 'en', [JSON.stringify(['h', 'p', at])]);
  assert.match(stale.summary, /Last read .*10:37/);
  assert.match(board({ a: { at, error: 'timeout' } }, 'zh-CN').summary, /上次读取.*10:37/);
});

test('the newest valid copy can be offline when its online refresh target times out', () => {
  const copies = { a: { at: 1 }, b: { at: 2, total: 30, online: false }, c: { at: 2, total: 50, error: 'bad', online: false } };
  const data = board(copies, 'en', [JSON.stringify(['a', 'provider-a', 1])]);
  assert.equal(data.total, '$30.00');
  assert.equal(data.page.title.failed, 0);
  assert.equal(data.cards[0].host, 'a');
  assert.deepEqual(data.cards[0].read, { kind: 'amount', amount: 30, currency: 'USD' });
  assert.equal(board(copies).cards[0].read.amount, 30);
  copies.c.at = 3;
  const stale = board(copies);
  assert.equal(stale.total, '');
  assert.deepEqual(stale.cards[0].read, { kind: 'failed', old: 50, currency: 'USD', at: 3 });
});

test('a copy never read gives way to any success, and to a failure when nothing was read', () => {
  const never = { total: null, error: 'timeout', at: 9 };
  const unread = { unread: true };
  for (const copies of [{ a: never, b: {} }, { b: {}, a: never }]) assert.equal(board(copies).total, '$10.00');
  for (const copies of [{ a: unread, b: unread }, { b: unread, a: unread }]) {
    assert.equal(board(copies).cards[0].read.kind, 'unread');
    const failed = [JSON.stringify(['b', 'provider-b', undefined])];
    assert.equal(board(copies, 'en', failed).cards[0].read.kind, 'failed');
  }
});

test('a refresh that times out on the only computer stays a failed reading', () => {
  const data = board({ a: { at: 1, total: 30 } }, 'en', [JSON.stringify(['a', 'provider-a', 1])]);
  assert.equal(data.total, '');
  assert.equal(data.page.title.failed, 1);
  assert.deepEqual(data.cards[0].read, { kind: 'failed', old: 30, currency: 'USD', at: 1 });
  const never = board({ a: { unread: true }, b: { unread: true, online: false } }, 'en', [JSON.stringify(['a', 'provider-a', undefined])]);
  assert.equal(never.cards.length, 1);
  assert.equal(never.cards[0].read.kind, 'failed');
});

test('preset and custom keys sharing a service domain stay out of the wallet sum', () => {
  const a = { preset: 'deepseek', endpoint: 'https://API.DeepSeek.com:443/v1', total: 30, currency: 'CNY', scope: 'account' };
  for (const total of [30, 25]) {
    const b = { ...a, preset: null, endpoint: 'https://api.deepseek.com/v2', suffix: '5678', total };
    const data = board({ a, b });
    assert.equal(data.cards.length, 2);
    assert.equal(data.total, '');
    assert.equal(data.page.title.kind, 'separate');
    const c = { ...b, endpoint: 'https://other.example/v1', total: 30 };
    assert.equal(board({ a, b, c }).total, '¥30.00');
    assert.equal(board({ a, c }).total, '¥60.00');
    assert.equal(board({ a, b: { ...b, currency: 'USD' } }).page.title.sums.length, 2);
  }
});

test('wallet matching checks every endpoint of synced copies without counting one copy twice', () => {
  const a = { preset: 'first', endpoint: 'https://first.example', responses: 'https://Shared.example./v1' };
  const b = { preset: 'first', at: 2, total: 18, endpoint: 'https://second.example' };
  const c = { preset: 'third', endpoint: 'http://shared.example:8080/v2', suffix: '0000' };
  assert.equal(board({ a, b }).total, '$18.00');
  assert.equal(board({ a: { ...a, responses: a.endpoint } }).total, '$10.00');
  assert.equal(board({ a, b, c }).total, '');
});

test('synced legacy amounts inherit only an unambiguous scope before choosing a reading', () => {
  const key = { scope: 'key', total: 8, at: 2 };
  const wallet = { scope: 'account', total: 30, at: 2 };
  for (const total of [12, 8]) {
    const old = { total, at: 1 };
    for (const copies of [{ a: key, b: old }, { b: old, a: key }]) {
      const data = board(copies);
      assert.equal(data.cards.length, 1);
      assert.equal(data.cards[0].read.left, 8);
      assert.equal(data.total, '');
      const mixed = board({ ...copies, c: { ...wallet, preset: 'independent' } });
      assert.equal(mixed.total, '$30.00');
      assert.equal(mixed.cards.length, 2);
    }
  }
  const newest = board({ a: key, b: { at: 3, total: 12 } });
  assert.equal(newest.cards[0].read.left, 12);
  assert.equal(newest.total, '');
  const conflict = board({ a: key, b: wallet });
  assert.equal(conflict.cards.length, 2);
  assert.equal(conflict.total, '$30.00');
  assert.equal(board({ a: key, b: { currency: 'CNY' } }).total, '¥10.00');
  assert.equal(board({ a: key, b: { suffix: '2222' } }).total, '$10.00');
});
