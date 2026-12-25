import test from 'node:test';
import assert from 'node:assert/strict';
import { changesTileText } from '../main/ets/index.ts';

test('the Changes tile counts files, and says nothing until the computer has', () => {
  const text = (files, pr) => changesTileText(files, pr, '{count} changed', 'No changes');
  assert.equal(text(undefined, undefined), '');
  assert.equal(text(0, undefined), 'No changes');
  assert.equal(text(3, undefined), '3 changed');
  assert.equal(text(3, 12), '3 changed · #12');
  assert.equal(text(0, 12), 'PR #12');
  assert.equal(text(undefined, 12), 'PR #12');
});
