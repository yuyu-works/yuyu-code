// The Computer use page's stop and hand back buttons, sent to the computer's own code: its validators, its
// answer to a paired phone, and the service that lets one session at a time use the computer.

import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { hostModule } from './host-source.mjs';
import { HostSessions } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { ComputerUseWatch } from '../../../entry/src/main/ets/yuyu/YuyuComputerUse.ts';
import { computerStopFailedText, computerUseLine } from '../../../entry/src/main/ets/yuyu/YuyuComputerUseText.ts';

const { ComputerUse } = await hostModule('agent-host/computer/service.ts');
const { createValidators } = await hostModule('agent-host/validate.ts');
const { HostAdmin } = await hostModule('main/host-admin.ts');
const { DEFAULT_SETTINGS } = await hostModule('shared/settings.ts');

const validators = createValidators('darwin');
const PHONE = '0123456789abcdef'.repeat(2);
const EDITOR = { pid: 10, name: 'TextEdit', bundle_id: 'com.apple.TextEdit', running: true };

/** A computer in the middle of a turn in each of `ids`, and a phone whose list knows only `listed`. */
function computer({ ids, listed = ids }) {
  const sessions = new Map(ids.map((id) => [id, {
    id, agentId: 'claude-code', projectPath: '/repo', title: `Title of ${id}`, status: 'running', computer: null,
  }]));
  const mac = { sessions, stopped: [], sent: [], refuse: new Map(), readings: [] };
  const none = () => {};
  mac.service = new ComputerUse({
    platform: 'darwin',
    driver: {
      call: async (tool) => ({ content: [], structuredContent: tool === 'list_apps' ? { apps: [EDITOR] } : {} }),
      stop: async () => {},
    },
    self: { pids: [13], ids: [] },
    settings: () => ({ ...DEFAULT_SETTINGS.computerUse, enabled: true, pauseOnUse: false }),
    allowAppsDirectly: () => true,
    turnRefusal: () => null,
    sessionTitle: (id) => sessions.get(id).title,
    using: (id, view) => { sessions.get(id).computer = view; },
    stopped: (id) => mac.stopped.push(id),
    agent: () => ({ id: 'claude-code', name: 'Claude Code' }),
    asked: none, settled: none, allowAlways: none, setupAsked: none, setupDone: none, setupSettled: none,
    handedBack: none, paused: none, held: none, log: none,
  });
  /** The session's agent reads a window, which takes the computer for it. */
  mac.use = async (id) => {
    const result = await mac.service.call(id, 'computer_get_window_state', { pid: EDITOR.pid, window_id: 1 });
    assert.equal(result.isError, undefined, JSON.stringify(result.content));
  };

  const admin = new HostAdmin({
    platform: 'darwin',
    settings: { get: () => DEFAULT_SETTINGS },
    runningWork: async () => ({
      sessions: ids.map((sessionId) => ({
        sessionId, agentId: 'claude-code', title: null, turnStartedAt: 1, background: null,
      })),
      terminals: [],
    }),
  });
  const answers = {
    'sessions.snapshot': ({ sessionId, from }) => {
      const session = sessions.get(sessionId);
      if (session === undefined) throw { code: 'not_found', message: 'No such session' };
      return { session, entries: from === undefined ? [{ kind: 'agent', id: 'e1', markdown: '' }] : [], seq: 1, older: null, plan: null };
    },
    'computer.stop': ({ sessionId }) => mac.service.stop(sessionId),
    'computer.handBack': ({ sessionId }) => mac.service.handBack(sessionId),
  };
  const answer = async (method, params) => {
    if (mac.refuse.has(method)) throw mac.refuse.get(method);
    if (answers[method] !== undefined) return answers[method](validators[method](params)) ?? null;
    const { result, error } = await admin.answer(PHONE, method, params);
    if (error !== undefined) throw error;
    return result;
  };
  mac.phone = new HostSessions('mac', 'Mac', async (raw) => {
    const { id, method, params } = JSON.parse(raw);
    mac.sent.push([method, params]);
    const reply = await answer(method, params).then(
      (result) => ({ type: 'response', result }),
      ({ code, message }) => ({ type: 'error', error: { code, message } }));
    if (!mac.silent) mac.phone.receive(JSON.parse(JSON.stringify({ ...reply, id })));
  }, none);
  for (const id of listed) {
    mac.phone.receive({ type: 'event', event: { type: 'session.summary', rev: 1, summary: sessions.get(id) } });
  }
  mac.page = new ComputerUseWatch(() => mac.phone, () => true, (reading) => mac.readings.push(reading));
  return mac;
}

const buttons = ({ state, canStop, canHandBack }) => [state, canStop, canHandBack];
const orders = (mac) => mac.sent.filter(([method]) => method.startsWith('computer.'));

test('stopping ends the use of the session that has the computer', async () => {
  const mac = computer({ ids: ['chat', 'worker'] });
  await mac.use('worker');
  await mac.page.look();
  assert.deepEqual(mac.page.reading.users,
    [{ sessionId: 'worker', title: 'Title of worker', app: 'TextEdit', heldByYou: false }]);
  assert.deepEqual(buttons(mac.page.reading), ['inUse', true, false]);

  assert.equal(await mac.page.stop(), true);
  assert.deepEqual(orders(mac), [['computer.stop', { sessionId: 'worker' }]]);
  assert.deepEqual(mac.stopped, ['worker']);
  assert.equal(mac.sessions.get('worker').computer, null);
  assert.deepEqual(buttons(mac.page.reading), ['idle', false, false]);
});

test("a session the phone's list leaves out is stopped too", async () => {
  const mac = computer({ ids: ['chat', 'routine'], listed: ['chat'] });
  await mac.use('routine');
  await mac.page.look();
  assert.equal(await mac.page.stop(), true);
  assert.deepEqual(mac.stopped, ['routine']);
});

test('a session that took the computer after the last look is stopped too', async () => {
  const mac = computer({ ids: ['first', 'second'] });
  await mac.use('first');
  await mac.page.look();
  mac.service.turnEnded('first');
  await mac.use('second');
  assert.equal(await mac.page.stop(), true);
  assert.deepEqual(mac.stopped, ['second']);
  assert.deepEqual(buttons(mac.page.reading), ['idle', false, false]);
});

test('neither button can be pressed while no session uses the computer', async () => {
  const mac = computer({ ids: ['chat'] });
  assert.deepEqual(buttons(mac.page.reading), ['checking', false, false]);
  await mac.page.look();
  assert.deepEqual(buttons(mac.page.reading), ['idle', false, false]);
  assert.equal(await mac.page.stop(), false);
  assert.deepEqual(orders(mac), []);
});

test('handing back returns the app the user took over to the agent', async () => {
  const mac = computer({ ids: ['chat'] });
  await mac.use('chat');
  mac.service.takeOver('chat');
  await mac.page.look();
  assert.deepEqual(buttons(mac.page.reading), ['inUse', true, true]);
  assert.equal(await mac.page.handBack(), true);
  assert.deepEqual(orders(mac), [['computer.handBack', { sessionId: 'chat' }]]);
  assert.equal(mac.sessions.get('chat').computer.control, 'agent');
  assert.deepEqual(buttons(mac.page.reading), ['inUse', true, false]);
});

test('a refused stop says why and leaves the button on', async () => {
  const mac = computer({ ids: ['chat'] });
  await mac.use('chat');
  await mac.page.look();
  mac.refuse.set('computer.stop', { code: 'restricted', message: 'This session is read-only' });
  await assert.rejects(mac.page.stop(), (error) => /: This session is read-only$/.test(computerStopFailedText(error, 'en')));
  assert.deepEqual(buttons(mac.page.reading), ['inUse', true, false]);
});

test('a computer that cannot say who uses it is not taken for one nobody uses', async () => {
  const mac = computer({ ids: ['chat', 'routine'], listed: ['chat'] });
  await mac.use('routine');
  mac.refuse.set('updates.runningWork', { code: 'internal', message: 'Something broke' });
  await mac.page.look();
  assert.deepEqual(buttons(mac.page.reading), ['unknown', true, false]);
  assert.match(computerUseLine(mac.page.reading, 'en'), /: Something broke$/);
  await assert.rejects(mac.page.stop(), /Something broke/);

  // A session it named before is told even when its state cannot be read now.
  mac.refuse.clear();
  await mac.page.look();
  mac.refuse.set('sessions.snapshot', { code: 'internal', message: 'Something broke' });
  await mac.page.look();
  assert.deepEqual(buttons(mac.page.reading), ['unknown', true, false]);
  await assert.rejects(mac.page.stop(), /Something broke/);
  assert.deepEqual(mac.stopped, ['routine']);
});

test('a computer that does not answer gives the button back with a reason', async (t) => {
  const mac = computer({ ids: ['chat'] });
  await mac.use('chat');
  await mac.page.look();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  mac.silent = true;
  const press = assert.rejects(mac.page.stop(), { code: 'timeout' });
  for (let waited = 0; waited < 20_000; waited += 1_000) {
    await setImmediate();
    t.mock.timers.tick(1_000);
  }
  await press;
  assert.deepEqual(buttons(mac.page.reading), ['unknown', true, false]);
});

test('a session that drives another computer is left alone', async () => {
  const mac = computer({ ids: ['chat'] });
  mac.sessions.get('chat').computer = { app: 'Safari', control: 'agent', remoteHost: { hostId: 'pc', hostName: 'PC' } };
  await mac.page.look();
  assert.deepEqual(buttons(mac.page.reading), ['idle', false, false]);
  assert.equal(await mac.page.stop(), false);
  assert.deepEqual(orders(mac), []);
});

test("looking who uses the computer leaves a session's open thread alone", () => {
  const session = { id: 'chat', agentId: 'claude-code', projectPath: '/repo', title: 'Chat', status: 'running' };
  const entry = (id) => ({ kind: 'agent', id, markdown: id });
  const state = { session: { ...session, computer: { app: 'TextEdit', control: 'agent' } }, entries: [], seq: 2, older: 5 };
  const wire = new LiveSessions('mac', 'Mac');
  const shown = () => wire.thread('chat')?.entries.map(({ id }) => id);

  // While the thread is still opening, the patches kept for it stay kept.
  const opening = wire.openSession('chat')[1];
  const early = wire.sessionState('chat');
  wire.receive({ type: 'event', event: { type: 'session.patches', batch: { sessionId: 'chat', seq: 2, patches: [{ op: 'entry.add', entry: entry('e2') }] } } });
  assert.equal(wire.receive({ type: 'response', id: early.id, result: state }).sessionState.computer.app, 'TextEdit');
  wire.receive({ type: 'response', id: opening.id, result: { session, entries: [entry('e1')], seq: 1 } });
  assert.deepEqual(shown(), ['e1', 'e2']);

  const later = wire.sessionState('chat');
  assert.equal(wire.receive({ type: 'response', id: later.id, result: state }).thread, undefined);
  assert.deepEqual(shown(), ['e1', 'e2']);
});
