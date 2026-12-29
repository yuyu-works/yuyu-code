import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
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

test('disabled agents stay with the current demo computer until the demo restarts', () => {
  for (const host of [DEMO_MAC_HOST_ID, DEMO_LINUX_HOST_ID]) {
    const wire = new LiveSessions(host, 'Demo');
    const responder = new DemoHostResponder(host);
    const send = request => wire.receive(JSON.parse(responder.handle(JSON.stringify(request))));
    const settings = () => send(wire.getHostSettings()).hostSettings;
    const enabled = () => send(wire.listAgents()).richAgents.find(agent => agent.id === 'codex').enabled;
    const initial = settings();
    assert.deepEqual(initial.disabledAgents, []);
    assert.equal(enabled(), true);
    const patch = { disabledAgents: ['codex'] };
    assert.deepEqual(send(wire.updateHostSettings(patch)).hostSettings, { ...initial, ...patch });
    assert.equal(enabled(), false);
    send(wire.updateHostSettings({ general: { promptSuggestions: false } }));
    assert.deepEqual(settings(), { ...initial, ...patch });
    assert.deepEqual(computer(host)('settings.get').disabledAgents, []);
    send(wire.updateHostSettings({ disabledAgents: [] }));
    assert.deepEqual(settings(), initial);
    assert.equal(enabled(), true);
  }
});
