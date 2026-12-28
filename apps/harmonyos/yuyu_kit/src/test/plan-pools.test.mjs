import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  usageLimitsClosest, usageLimitsSummary,
} from '../../../entry/src/main/ets/state/UsageLimitsModel.ts';
import { usageLimitsUsedUpText } from '../../../entry/src/main/ets/state/UsageLimitsFormat.ts';

// The same file as in Kettu for Android, so both apps keep one rule.
const fixture = JSON.parse(readFileSync(new URL('./vectors/plan-pools.json', import.meta.url), 'utf8'));
const limitsOf = name => fixture.cases.find(item => item.name === name).limits;
const card = (name, limits) => ({ key: name, name, plan: null, provider: false, email: null, places: [], limits });

for (const item of fixture.cases) {
  test(`plan pools: ${item.name}`, () => {
    const summary = usageLimitsSummary(item.limits, fixture.now);
    const actual = summary && {
      usedUp: summary.usedUp,
      pools: summary.pools.map(pool => ({
        name: pool.name,
        window: pool.window.limit.window,
        percent: pool.window.percent,
        reached: pool.window.reached,
      })),
    };
    assert.deepEqual(actual, item.expected);
  });
}

test('a plan that is used up comes before one with a pool used up', () => {
  const closest = (a, b) =>
    usageLimitsClosest([card('a', limitsOf(a)), card('b', limitsOf(b))], fixture.now)?.title;
  assert.equal(closest('one pool used up', "the plan's own limit used up"), 'b');
  assert.equal(closest("the plan's own limit used up", 'one pool used up'), 'a');
  assert.equal(closest('a plan far from its limit', 'one pool used up'), 'b');
  assert.equal(usageLimitsClosest([card('a', limitsOf('no reading at all'))], fixture.now), null);
});

test('the alert names the pool and its window, and the plan only when nothing is left', () => {
  const text = (name, language) =>
    usageLimitsUsedUpText(usageLimitsClosest([card('Antigravity', limitsOf(name))], fixture.now), language);
  assert.equal(text('one pool used up', 'en'), 'Antigravity · Claude/GPT weekly limit used up');
  assert.equal(text('one pool used up', 'zh-CN'), 'Antigravity · Claude/GPT 周额度已用完');
  assert.equal(text('a pool without a reading keeps the plan open', 'en'), 'Antigravity · Claude/GPT weekly limit used up');
  assert.equal(text('each provider is a pool', 'en'), 'Antigravity · Z.AI weekly limit used up');
  assert.equal(text('extra usage is not the plan', 'en'), 'Antigravity · Extra usage limit used up');
  assert.equal(text('every pool used up', 'en'), 'Antigravity plan limit reached');
  assert.equal(text('every pool used up', 'zh-CN'), 'Antigravity 额度已达上限');
});
