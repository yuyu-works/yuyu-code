import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { parseBotList, parseBotNewChatResult } from '../main/ets/state/BotProtocol.ts';
import { DEMO_LINUX_HOST_ID, DEMO_MAC_HOST_ID, DemoHostResponder } from '../main/ets/state/DemoHostResponder.ts';

function computer(host = DEMO_MAC_HOST_ID) {
  const responder = new DemoHostResponder(host);
  let id = 0;
  return (method, params = {}) => JSON.parse(responder.handle(JSON.stringify({ id: ++id, method, params }))).result;
}

test('successful demo history uses the same status as the routine list and translates in Chinese', () => {
  const { routineRunStatusLabel } = load('theme/RoutineStrings.ets');
  const call = computer();
  const routine = call('routines.list').routines[0];
  const { runs } = call('routines.runs', { routineId: routine.id });
  assert.ok(runs.length);
  for (const run of runs) {
    assert.equal(run.status, routine.lastRun.status);
    assert.equal(routineRunStatusLabel(run.status, 'zh-CN'), '已完成');
  }
});

test('new demo chats open on the selected Bot and survive a refresh without duplicating an empty chat', () => {
  for (const host of [DEMO_MAC_HOST_ID, DEMO_LINUX_HOST_ID]) {
    const call = computer(host);
    const bots = () => parseBotList(call('bots.list'), host).bots;
    const before = bots();
    assert.ok(before.length);
    const selected = before.at(-1);
    const create = () => parseBotNewChatResult(call('bots.newChat', { botId: selected.id }), host);
    const result = create();
    assert.ok(result);
    assert.equal(result.bot.id, selected.id);
    const chat = result.bot.chats.find(row => row.id === result.chatId);
    assert.equal(chat.kind, 'user');
    assert.ok(!chat.sessionId);
    assert.equal(create().chatId, chat.id);
    assert.deepEqual(bots().find(bot => bot.id === selected.id).chats, [...selected.chats, chat]);
    assert.deepEqual(bots().slice(0, -1), before.slice(0, -1));
    assert.equal(parseBotNewChatResult(call('bots.newChat', { botId: 'removed' }), host), undefined);
  }
});
