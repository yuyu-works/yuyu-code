// The line that takes the place of a request in its session once it was answered. ArkUI does not run
// here, so the methods that word and colour it are taken from the card.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { requestVerdict } from '../../../yuyu_kit/src/main/ets/index.ts';

const card = readFileSync(new URL('../main/ets/components/ApprovalCard.ets', import.meta.url), 'utf8');
const method = (name) => {
  const from = card.indexOf(`  private ${name}(`);
  return card.slice(from, card.indexOf('\n  }\n', from) + 4);
};
const words = {
  allowed: 'Allowed', denied: 'Denied', cancelled: 'Cancelled', withdrawn: 'Withdrawn', answered: 'Answered',
  failed: 'Failed', alwaysAllow: 'Always allow',
};

/** What the card says of a request the computer has settled: the answer, and no options any more. */
function line(request) {
  const Card = new Function('requestVerdict', 'requestStrings', 'KETTU_ALLOW_BOT_MCP_OPTION_ID', 'KETTU_ALLOW_SESSION_OPTION_ID',
    `${stripTypeScriptTypes(`class Card { ${['settledTone', 'settledIcon', 'settledText'].map(method).join('\n')} }`)}\nreturn Card;`)(
    requestVerdict, () => words, 'bot', 'session');
  const page = Object.assign(new Card(), { request: { options: [], ...request }, strings: {}, subjectText: () => 'rm -rf .cache' });
  return [page.settledText(), page.settledIcon(), page.settledTone()];
}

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
