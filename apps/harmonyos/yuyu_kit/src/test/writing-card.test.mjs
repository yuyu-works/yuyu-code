// While an artifact is being written its card says so without a spinner of its own: the turn has one already.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = (path) => readFileSync(new URL(`../../../entry/src/main/ets/${path}`, import.meta.url), 'utf8');

test('only the line under the thread moves', () => {
  const cards = page('components/ThreadRichCards.ets');
  assert.match(cards, /artifactWriting/);
  assert.doesNotMatch(cards, /TurnDots\(/);
  assert.match(page('components/RunStatusLine.ets'), /TurnDots\(/);
});
