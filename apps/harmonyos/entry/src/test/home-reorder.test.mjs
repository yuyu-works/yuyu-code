import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { botWorkGroupKey, reorderHome, stripHostPrefix } from '../../../yuyu_kit/src/main/ets/model/HomeReorder.ts';

const cases = JSON.parse(readFileSync(new URL('./home-reorder-cases.json', import.meta.url), 'utf8'));
assert.equal(cases.length, 14);

for (const { name, input, want } of cases) {
  test(name, () => {
    assert.deepEqual(reorderHome(input), want);
  });
}

test('botWorkGroupKey and stripHostPrefix match desktop ids', () => {
  assert.equal(botWorkGroupKey('B1', '/p'), 'bot-work:B1:/p');
  assert.equal(stripHostPrefix('h1', 'h1/sess-1'), 'sess-1');
  assert.equal(stripHostPrefix('h1', 'sess-1'), 'sess-1');
});
