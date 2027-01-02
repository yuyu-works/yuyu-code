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


test('pulled-in selected and waiting rows keep their original order instead of appending out of order', () => {
  const items = [
    { id: 'a', state: 'read', running: 0 },
    { id: 'b', state: 'read', running: 0 },
    { id: 'c', state: 'read', running: 0 },
    { id: 'w', state: 'wait', running: 0 },
    { id: 'd', state: 'read', running: 0 },
    { id: 'sel', state: 'read', running: 0 },
    { id: 'e', state: 'read', running: 0 },
  ];
  // Waiting row (index 3) precedes selected row (index 5): both pulled in, keeping [a, b, w, sel]
  const plan1 = homeListPlan('project', items, 2, 1, undefined, 'sel');
  assert.deepEqual(plan1.full, ['a', 'b', 'w', 'sel']);
  assert.deepEqual(plan1.short, ['a', 'w', 'sel']);
  // Selected row (index 2) precedes waiting row (index 5): keeping [a, b, c, w2]
  const items2 = [
    { id: 'a', state: 'read', running: 0 },
    { id: 'b', state: 'read', running: 0 },
    { id: 'sel', state: 'read', running: 0 },
    { id: 'd', state: 'read', running: 0 },
    { id: 'e', state: 'read', running: 0 },
    { id: 'w2', state: 'wait', running: 0 },
    { id: 'f', state: 'read', running: 0 },
  ];
  const plan2 = homeListPlan('project', items2, 2, 1, undefined, 'sel');
  assert.deepEqual(plan2.full, ['a', 'b', 'sel', 'w2']);
  assert.deepEqual(plan2.short, ['a', 'sel', 'w2']);
});
