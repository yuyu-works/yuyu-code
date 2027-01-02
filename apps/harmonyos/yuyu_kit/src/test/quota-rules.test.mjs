import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { quotaMetric, sortQuotaCards, reorderCardKeys } from '../../../entry/src/main/ets/yuyu/parity/QuotaRules.ts';

const fixture = JSON.parse(readFileSync(new URL('./vectors/quota-rules-cases.json', import.meta.url)));
for (const item of fixture.windows) {
  test(item.name, () => {
    const { percent, analysis } = quotaMetric(item.limit, fixture.now, item.credits, item.pack);
    const { reached, covered, tone, status, passed, showTimeGone } = analysis;
    assert.deepEqual({ percent, reached, covered, tone, status: status.kind,
      at: status.outAt ?? status.resetsAt ?? null,
      passed: passed === null ? null : Number(passed.toFixed(4)), timeMark: showTimeGone }, item.want);
  });
}
for (const item of fixture.sorts) {
  const cards = item.accounts.map(account => {
    const windows = account.windows.map(row => quotaMetric(row.limit, fixture.now));
    return { ...account, windows, main: windows.filter((_, i) => account.windows[i].main) };
  });
  for (const [mode, expected] of Object.entries(item.want)) {
    test(item.name + ' / ' + mode, () => {
      assert.deepEqual(sortQuotaCards(cards, mode, fixture.now, item.saved).map(row => row.key), expected);
    });
  }
}
test('moving a visible account preserves other computers and appends new accounts', () => {
  assert.deepEqual(reorderCardKeys(['a', 'b', 'c'], ['a', 'other', 'b'], 2, 0), ['c', 'other', 'a', 'b']);
});
