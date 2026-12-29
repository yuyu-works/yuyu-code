// The line that takes the place of a request in its session once it was answered.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../../../yuyu_kit/src/main/ets/index.ts';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';

const { requestVerdict } = kit;
const { ApprovalCard } = load('components/ApprovalCard.ets', {
  ...kit, ...load('theme/RequestStrings.ets', kit),
});

/** What the card says of a request the computer has settled: the answer, and no options any more. */
function line(request, language = 'en') {
  const page = Object.assign(Object.create(ApprovalCard.struct.prototype), {
    request: { options: [], ...request }, strings: { language }, subjectText: () => request.command ?? 'rm -rf .cache',
  });
  return [page.settledText(), page.settledIcon(), page.settledTone()];
}

test('a read-only answer names the step only when the computer granted it', () => {
  const answer = { command: 'git status', resolvedOptionId: '__kettu_allow_read_only__', resultKind: 'allow_always' };
  assert.equal(line(answer)[0], "Don't ask again for read-only actions in this step · git status");
  assert.equal(line(answer, 'zh-CN')[0], '这一步里只看不改的不再问 · git status');
  assert.equal(line({ ...answer, resolvedOptionId: 'always' })[0], 'Always allow · git status');
  for (const resolvedOptionId of ['once', answer.resolvedOptionId]) {
    assert.equal(line({ ...answer, resolvedOptionId, resultKind: 'allow_once' })[0], 'Allowed · git status');
  }
});

test('a denied request says so, and not that it failed', () => {
  for (const [resolvedOptionId, resultKind] of [['reject-once', 'reject_once'], ['reject-always', 'reject_always']]) {
    assert.deepEqual(line({ resolvedOptionId, resultKind, toolStatus: 'error' }),
      ['Denied · rm -rf .cache', 'x-circle', 'danger']);
  }
});

test('an answer of an unknown kind never counts as allowed', () => {
  for (const request of [{ resultKind: 'something_new' }, { resultKind: '' }, {}]) {
    const settled = { resolvedOptionId: 'allow-once', options: [], ...request };
    assert.equal(requestVerdict(settled), 'unknown');
    assert.deepEqual(line(settled), ['Answered · rm -rf .cache', 'minus-circle', 'muted']);
  }
});

test('allowed, cancelled and withdrawn requests read as before', () => {
  assert.deepEqual(line({ resolvedOptionId: 'a', resultKind: 'allow_once', toolStatus: 'done' }),
    ['Allowed · rm -rf .cache', 'check-circle', 'ok']);
  assert.deepEqual(line({ resolvedOptionId: 'a', resultKind: 'allow_once', toolStatus: 'error' }),
    ['Allowed · rm -rf .cache · Failed', 'check-circle', 'danger']);
  assert.equal(line({ resolvedOptionId: 'a', resultKind: 'allow_always' })[0], 'Always allow · rm -rf .cache');
  assert.equal(line({ resolvedOptionId: 'cancelled', resultKind: 'cancelled' })[0], 'Cancelled · rm -rf .cache');
  assert.equal(line({ resolvedOptionId: 'withdrawn', resultKind: 'withdrawn' })[0], 'Withdrawn · rm -rf .cache');
});

test('an answer that came without its kind is read from the option it names', () => {
  const options = [{ optionId: 'no', kind: 'reject_once' }, { optionId: 'yes', kind: 'allow_once' }];
  assert.equal(requestVerdict({ resolvedOptionId: 'no', options }), 'denied');
  assert.equal(requestVerdict({ resolvedOptionId: 'yes', options }), 'allowed');
});
