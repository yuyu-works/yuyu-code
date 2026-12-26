import assert from 'node:assert/strict';
import test from 'node:test';

import { popHeight, popPlace } from '../main/ets/theme/PopPlace.ts';

test('a menu opens away from the nearer edge, into the room there is', () => {
  assert.deepEqual(popPlace(400, 40, 780), { up: true, room: 310 });
  assert.deepEqual(popPlace(60, 40, 780), { up: false, room: 590 });
  assert.equal(popPlace(180, 40, 300).room, 160);
});

test('each page of a menu is as tall as its own rows', () => {
  const first = popHeight(['row', 'row', 'line', 'row', 'row', 'row'], false, 44, 6, 0);
  const further = popHeight(['row', 'row', 'row'], true, 44, 6, 0);
  assert.equal(first, 12 + 5 * 44 + 10.5);
  assert.equal(further, 12 + 40 + 3 * 44);
  assert.equal(popHeight(['row', 'row', 'row'], true, 44, 6, 160), 160);
  assert.equal(popHeight(['actions', 'head', 'line', 'row'], false, 44, 6, 0), 12 + 68 + 28 + 10.5 + 44);
});
