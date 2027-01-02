import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { homeListPlan } from '../main/ets/yuyu/parity/YuyuHomeListPlan.ts';

const cases = JSON.parse(readFileSync(new URL('./home-list-cases.json', import.meta.url), 'utf8'));
assert.equal(cases.length, 32);
for (const { name, kind, items, max, short, total, want } of cases) {
  test(name, () => {
    items.forEach(Object.freeze);
    assert.deepEqual(homeListPlan(kind, Object.freeze(items), max, short, total), want);
  });
}
