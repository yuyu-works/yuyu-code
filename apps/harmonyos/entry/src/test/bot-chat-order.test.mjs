import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  moveBotChat,
  orderBotChats,
  ownerOrdersTransition,
  parseBotChatLists,
  pruneBotChatLists,
} from '../../../yuyu_kit/src/main/ets/model/BotChatOrder.ts';

const fixture = JSON.parse(readFileSync(new URL('./bot-chat-order-cases.json', import.meta.url), 'utf8'));
assert.equal(fixture.order.length, 8);
assert.equal(fixture.move.length, 5);

for (const c of fixture.order) {
  test('order: ' + c.name, () => {
    const got = orderBotChats(c.chats, c.main, c.order ?? undefined, x => x.at).map(x => x.id);
    assert.deepEqual(got, c.want);
  });
}

for (const c of fixture.move) {
  test('move: ' + c.name, () => {
    const got = moveBotChat(c.listed, c.id, c.target, c.before ?? undefined) ?? null;
    assert.deepEqual(got, c.want);
  });
}

test('parseBotChatLists and pruneBotChatLists sanitize malformed values and prune gone Bots', () => {
  const parsed = parseBotChatLists({
    all: { a: true, b: false, c: 'yes' },
    order: {
      a: { ids: ['main', 123, 'x'], newest: 42 },
      b: { ids: 'bad' },
      c: { ids: ['m'], newest: Number.NaN },
    },
  });
  assert.deepEqual(parsed, {
    all: { a: true },
    order: { a: { ids: ['main', 'x'], newest: 42 }, c: { ids: ['m'], newest: 0 } },
  });
  assert.equal(pruneBotChatLists(parsed, () => false), parsed);
  assert.deepEqual(pruneBotChatLists(parsed, id => id === 'a'), {
    all: {},
    order: { c: { ids: ['m'], newest: 0 } },
  });
});


test('ownerOrdersTransition keeps orders across sign-in and cold-start unreadable login, separating only real switches', () => {
  const signedOut = JSON.stringify(['srv1', '']);
  const alice = JSON.stringify(['srv1', 'alice']);
  const bob = JSON.stringify(['srv1', 'bob']);
  const otherServer = JSON.stringify(['srv2', 'alice']);
  assert.equal(ownerOrdersTransition(alice, alice), 'same');
  assert.equal(ownerOrdersTransition(signedOut, alice), 'adopt');
  assert.equal(ownerOrdersTransition(alice, signedOut), 'hold');
  assert.equal(ownerOrdersTransition(alice, bob), 'separate');
  assert.equal(ownerOrdersTransition(alice, otherServer), 'separate');
});
