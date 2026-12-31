import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import * as rules from '../../../entry/src/main/ets/yuyu/parity/UsageAccounts.ts';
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
  titles: row => rules.title(row.accounts, row.left),
  orders: row => ({ ids: rules.order(row.accounts).map(item => item.id), count: rules.count(row.accounts) }),
  agents: row => rules.agents(row.accounts, row.max),
  steps: row => rules.step(row.percent),
  fits: row => rules.fit(row.counts, row),
  resetSlots: row => rules.resetSlot(row.at, row.now, day),
  resetRows: row => rules.resetRows(row.accounts, data.now, day).map(r => ({ total: r.total, by: Object.fromEntries(r.by) })),
  dueSlots: row => rules.dueSlot(row),
  balances: row => money(row.provider),
  balancePages: row => balancePage(row.providers),
  secondTab: row => secondTab(row.plans, row.providers, row.last),
  colors: row => rules.series(row.seen),
};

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
