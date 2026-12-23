// A Bot's chats while older states of it come late over a slow connection (#1152).

import test from 'node:test';
import assert from 'node:assert/strict';
import { BotChatsOrder, withBotUnread } from '../main/ets/index.ts';

const chat = (id, at, more = {}) =>
  ({ id, kind: 'user', sessionId: `sess-${id}`, title: `Chat ${id}`, archived: false, createdAt: at, updatedAt: at, ...more });
const MAIN = chat('main', 1000, { kind: 'main' });
const SIDE = chat('side', 2000);
const BLANK = chat('blank', 5000, { sessionId: undefined, title: '' });

/** The Bot as its own computer had it at `at`. */
const botAt = (at, chats, more = {}) => ({
  id: 'bot-busy', hostId: 'h1', name: 'Busy', mainSessionId: MAIN.sessionId, defaultChatId: MAIN.id, chats,
  updatedAt: at, activeCount: 0, ...more,
});
const plain = (value) => JSON.parse(JSON.stringify(value));

/** The Bot as shown, starting with a list that had `chats`. */
function shownWith(chats = [MAIN, SIDE]) {
  const order = new BotChatsOrder();
  const shown = {
    order,
    bot: order.listed(botAt(3000, chats), order.taken),
    answer: (bot) => { shown.bot = order.answered(bot); },
    push: (bot) => { shown.bot = order.pushed(bot); },
    list: (bot, askedAt = order.taken) => { shown.bot = order.listed(bot, askedAt); },
    reconnect: (hostId = 'h1') => order.reconnected(hostId),
    openIds: () => shown.bot.chats.filter(({ archived }) => !archived).map(({ id }) => id),
  };
  return shown;
}

test('a new chat stays while a hundred states from before it come in', () => {
  const shown = shownWith();
  shown.answer(botAt(5000, [MAIN, SIDE, BLANK]));
  for (let i = 1; i <= 100; i++) {
    // The last twenty were made in the millisecond the chat was.
    const older = botAt(Math.min(3000 + i * 25, 5000), [MAIN, SIDE], { activeCount: i });
    shown.push(older);
    // Everything but the chats follows each of them.
    assert.deepEqual(plain(shown.bot), plain({ ...older, chats: [MAIN, SIDE, BLANK] }));
  }
});

test('a new chat stays when a list asked for before it comes', () => {
  for (const echoed of [false, true]) {
    const shown = shownWith();
    const askedAt = shown.order.taken;
    const made = botAt(5000, [MAIN, SIDE, BLANK]);
    shown.answer(made);
    if (echoed) shown.push(made);
    shown.list(botAt(3000, [MAIN, SIDE], { activeCount: 7 }), askedAt);
    assert.deepEqual(shown.openIds(), ['main', 'side', 'blank']);
    assert.equal(shown.bot.activeCount, 7);
  }
});

test('a new chat stays when a list asked for after it overtakes the states from before it', () => {
  const shown = shownWith();
  const made = botAt(5000, [MAIN, SIDE, BLANK]);
  shown.answer(made);
  shown.list(botAt(5200, [MAIN, SIDE, BLANK]));
  shown.reconnect('h2');
  for (const at of [3100, 4000, 5000]) shown.push(botAt(at, [MAIN, SIDE]));
  assert.deepEqual(shown.openIds(), ['main', 'side', 'blank']);
  // The same once it was deleted elsewhere, up to the state of that.
  shown.list(botAt(6000, [MAIN, SIDE]));
  shown.push(made);
  assert.deepEqual(shown.openIds(), ['main', 'side']);
  shown.push(botAt(6000, [MAIN, SIDE]));
  shown.push(botAt(1500, [MAIN]));
  assert.deepEqual(shown.openIds(), ['main']);
});

test('the blank chat a computer gives again stays', () => {
  const shown = shownWith();
  // Made on another device, so its own state still waits behind the older ones.
  const answer = botAt(3500, [MAIN, SIDE, { ...BLANK, createdAt: 3500, updatedAt: 3500 }]);
  const all = ['main', 'side', 'blank'];
  shown.answer(answer);
  for (const at of [3100, 3500]) shown.push(botAt(at, [MAIN, SIDE]));
  assert.deepEqual(shown.openIds(), all);
  // A second click brings the same chat with the same times.
  shown.answer(structuredClone(answer));
  shown.push(botAt(3200, [MAIN, SIDE]));
  assert.deepEqual(shown.openIds(), all);
  shown.push(structuredClone(answer));
  shown.push({ ...answer, activeCount: 3 });
  assert.deepEqual(shown.openIds(), all);
});

const archived = { ...SIDE, archived: true };
for (const [change, before, after, more] of [
  ['a first message', [MAIN, SIDE, BLANK], [MAIN, SIDE, { ...BLANK, sessionId: 'sess-blank', title: 'Hello', updatedAt: 6000 }]],
  ['archiving', [MAIN, SIDE], [MAIN, { ...archived, updatedAt: 6000 }]],
  ['restoring', [MAIN, archived], [MAIN, { ...SIDE, updatedAt: 6000 }]],
  ['renaming', [MAIN, SIDE], [MAIN, { ...SIDE, title: 'Renamed', updatedAt: 6000 }]],
  ['deleting', [MAIN, SIDE], [MAIN]],
  ['choosing the default', [MAIN, SIDE], [MAIN, SIDE], { defaultChatId: SIDE.id, mainSessionId: SIDE.sessionId }],
]) {
  test(`older states and an older list do not undo ${change}`, () => {
    const shown = shownWith(before);
    const askedAt = shown.order.taken;
    shown.answer(botAt(6000, after, more));
    for (const at of [3000, 6000, 4000]) {
      shown.push(botAt(at, before));
      assert.deepEqual(plain(shown.bot), plain(botAt(at, after, more)));
    }
    shown.list(botAt(5000, before), askedAt);
    assert.deepEqual(plain(shown.bot), plain(botAt(5000, after, more)));
  });
}

test('the newer of two answers in the wrong order stays', () => {
  const shown = shownWith();
  const renamed = { ...MAIN, title: 'Renamed', updatedAt: 6000 };
  shown.answer(botAt(6100, [renamed]));
  shown.answer(botAt(6000, [renamed, SIDE]));
  assert.deepEqual(shown.bot.chats, [renamed]);
});

test('a newer state without the new chat is followed', () => {
  const shown = shownWith();
  shown.answer(botAt(5000, [MAIN, SIDE, BLANK]));
  shown.push(botAt(4000, [MAIN, SIDE]));
  assert.deepEqual(shown.openIds(), ['main', 'side', 'blank']);
  // Archived on another device, then deleted.
  shown.push(botAt(6000, [MAIN, SIDE, { ...BLANK, archived: true, updatedAt: 6000 }]));
  assert.deepEqual(shown.openIds(), ['main', 'side']);
  shown.push(botAt(7000, [MAIN, SIDE]));
  assert.deepEqual(shown.bot.chats, [MAIN, SIDE]);
});

test('every state is taken as it comes once that of the change is here', () => {
  const shown = shownWith();
  const made = botAt(5000, [MAIN, SIDE, BLANK]);
  shown.answer(made);
  shown.push(botAt(4000, [MAIN, SIDE]));
  shown.push(structuredClone(made));
  // Deleted elsewhere within the same millisecond.
  shown.push(botAt(5000, [MAIN, SIDE]));
  assert.deepEqual(shown.openIds(), ['main', 'side']);
  // The clock of the computer was set back.
  shown.push(botAt(1500, [MAIN]));
  assert.deepEqual(shown.openIds(), ['main']);
});

test('an answer that comes after the state of its change holds nothing back', () => {
  const shown = shownWith();
  const made = botAt(5000, [MAIN, SIDE, BLANK]);
  shown.push(made);
  shown.answer({ ...structuredClone(made), activeCount: 1 });
  // The clock of the computer was set back.
  shown.push(botAt(1500, [MAIN]));
  assert.deepEqual(shown.openIds(), ['main']);
});

test('a computer that restarted with its clock set back is followed', () => {
  const shown = shownWith();
  const made = { ...BLANK, createdAt: 9000, updatedAt: 9000 };
  shown.answer(botAt(9000, [MAIN, SIDE, made]));
  // The connection ended before the state of the change came.
  shown.reconnect();
  const later = chat('later', 2500);
  shown.list(botAt(2500, [MAIN, SIDE, made, later]));
  assert.deepEqual(shown.openIds(), ['main', 'side', 'blank', 'later']);
  shown.push(botAt(2600, [MAIN, made, later]));
  assert.deepEqual(shown.openIds(), ['main', 'blank', 'later']);
});

test('a Bot that is gone starts over, and one of another computer is apart', () => {
  const shown = shownWith();
  shown.answer(botAt(5000, [MAIN, SIDE, BLANK]));
  const elsewhere = botAt(4000, [MAIN], { hostId: 'h2' });
  assert.equal(shown.order.pushed(elsewhere), elsewhere);
  shown.order.keepOnly([elsewhere]);
  shown.push(botAt(4000, [MAIN]));
  assert.deepEqual(shown.openIds(), ['main']);
});

test('reading a Bot keeps how it takes work', () => {
  const bot = botAt(3000, [MAIN], { unread: true, routing: { acceptAutoRoute: false } });
  assert.deepEqual(plain(withBotUnread(bot, false)), plain({ ...bot, unread: false }));
});
