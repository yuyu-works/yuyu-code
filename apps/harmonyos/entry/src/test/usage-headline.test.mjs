import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(new URL('../main/ets/pages/UsageTabView.ets', import.meta.url), 'utf8');
const headline = page.slice(page.indexOf('struct UsagePlanHeadline {'));

test('the shares of a plan with several groups wrap and are never shortened', () => {
  const start = headline.indexOf('private PoolShares()');
  assert.ok(start > 0, 'the groups have a place of their own, below the name of the plan');
  const shares = headline.slice(start, headline.indexOf('build() {', start));
  assert.ok(shares.includes('FlexWrap.Wrap'));
  const share = shares.slice(shares.indexOf('Text(this.poolShare(pool))'));
  assert.ok(share.startsWith('Text(') && !share.slice(0, share.indexOf(';')).includes('Ellipsis'));
});
