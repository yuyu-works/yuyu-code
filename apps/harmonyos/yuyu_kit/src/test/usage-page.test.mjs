import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import * as rules from '../../../entry/src/main/ets/yuyu/parity/UsageAccounts.ts';
import { ProviderBoard } from '../../../entry/src/main/ets/yuyu/parity/ProviderBoard.ts';
import { balancePage, money, secondTab } from '../../../entry/src/main/ets/yuyu/parity/UsageBalances.ts';
import { parseHostModelProvider } from '../../../entry/src/main/ets/state/ProvidersProtocol.ts';

const data = JSON.parse(readFileSync(new URL('./vectors/usage-page-cases.json', import.meta.url)));
const day = ms => Math.floor((ms + data.offset * 60000) / 86400000);
const readers = {
  accounts({ account }) {
    const kind = rules.kindOf(account);
    const at = rules.backAt(account);
    return { kind, cell: rules.cell(account), rings: rules.rings(account), line: rules.line(account),
      back: kind === 'used' && Number.isFinite(at) ? at : null };
  },
  orders: row => ({ ids: rules.order(row.accounts).map(item => item.id), count: rules.count(row.accounts) }),
  agents: row => rules.agents(row.accounts, row.max),
  steps: row => rules.step(row.percent),
  fits: row => rules.fit(row.counts, row),
  resetSlots: row => rules.resetSlot(row.at, row.now, day),
  resetRows: row => rules.resetRows(row.accounts, data.now, day).map(r => ({ total: r.total, by: Object.fromEntries(r.by) })),
  dueSlots: row => rules.dueSlot(row),
  balances: row => money(row.provider),
  balancePages: row => balancePage(row.providers),
  balanceAccounts({ sources }) {
    const providers = {};
    for (const { host, provider } of sources) (providers[host] ??= []).push(parseHostModelProvider(provider));
    const hosts = sources.map(({ host, online }) => ({ id: host, name: host, online }));
    const { cards, page: { title }, summary } = new ProviderBoard(hosts, providers);
    return { cards: cards.map(card => card.read), kind: title.kind, sums: title.sums ?? [], failed: title.failed,
      separate: summary.includes('not added together') };
  },
  secondTab: row => secondTab(row.plans, row.providers, row.last),
};

for (const [i, { accounts, want }] of data.titles.entries()) {
  test('quota tile count ' + i, () => {
    const counts = rules.count(accounts);
    assert.equal(counts.need, want.big.kind === 'need' ? want.big.count : 0);
    if (want.big.kind === 'usable') assert.equal(counts.ok + counts.early, want.big.count);
    if (want.small?.kind === 'used') assert.equal(counts.used, want.small.count);
    if (want.small?.kind === 'accounts') assert.equal(accounts.length, want.small.count);
  });
}

for (const [group, read] of Object.entries(readers)) {
  for (const [index, row] of data[group].entries()) {
    test(group + ' ' + index + ' ' + (row.name ?? ''), () => assert.deepEqual(read(row), row.want));
  }
}

test('decode the same balance outcomes from provider list replies with or without key caps', () => {
  for (const { provider, want } of data.balances) {
    const parsed = parseHostModelProvider({ id: provider.id, isLocal: provider.local, balance: provider.balance,
      balanceSpec: provider.reader ? { reader: provider.reader } : null });
    assert.deepEqual(money({ local: parsed.isLocal, reader: parsed.balanceReader, balance: parsed.balance }), want);
  }
  const old = parseHostModelProvider({ id: 'test', balance: { total: 29, currency: 'USD' } });
  assert.equal(old.balance.remaining, 29);
  assert.equal(old.balance.limit, undefined);
  assert.equal(old.balance.unlimited, undefined);
});
