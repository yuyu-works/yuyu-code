import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { emptyReplies, EmptyReplyRetries } from '../main/ets/index.ts';

// The cases of the desktop app's `empty-reply.test.ts`.

const user = (id = 'ask', more = {}, text = 'Why is the build slow?') =>
  ({ kind: 'user', id, content: [{ type: 'text', text }], ...more });
const agent = (markdown, more = {}) =>
  ({ kind: 'agent', id: 'agent', markdown, attachments: [], streaming: false, ...more });
const thought = { kind: 'thought', id: 'thought', markdown: 'Let me think.', streaming: false };
const notice = (more = {}) => ({ kind: 'notice', id: 'notice', severity: 'info', title: 'Something', ...more });
const end = (id = 'end', stopReason = 'end_turn') => ({ kind: 'turn_end', id, stopReason, durationMs: 90000 });
const other = (kind, more = {}) => ({ kind, id: kind, ...more });

/** Whether Retry is offered under the turn that ended at `end`; null when it is not empty at all. */
const retry = (entries, scope = {}) =>
  emptyReplies(entries, { origin: 'user', waitingBackground: false, ...scope })
    .find((reply) => reply.endId === 'end')?.retryable ?? null;
const empty = (...entries) => retry(entries) !== null;

test('finds a turn that gave nothing', () => {
  for (const turn of [
    [thought, agent('\n')],
    [agent(' \t\n ')],
    [thought],
    [],
    [notice({ configWarning: {} }), agent('\n')],
    [notice({ restarted: true })],
    [notice({ runsOn: { provider: 'p' } })],
    [other('bot_channel_reply'), thought],
    [other('task_delivery'), thought],
  ]) assert.equal(empty(user(), ...turn, end()), true, JSON.stringify(turn));
  for (const line of [other('bot_channel_reply'), other('task_delivery')]) {
    assert.equal(retry([user(), thought, end(), line]), true, line.kind);
  }
});

test('leaves out a turn with anything to show, and one that cannot be told', () => {
  for (const turn of [
    [thought, agent('Because of the cache.')],
    [agent('Done.', { id: 'first' }), agent('\n')],
    [agent('', { attachments: [{ kind: 'link', uri: 'file:///a', name: 'a' }] })],
    [agent(undefined)],
    [other('tool'), agent('\n')],
    [other('artifact')], [other('subagent')], [other('plan', { items: [] })], [other('genui')],
    [other('compaction')], [other('something_new')],
    [notice()], [notice({ severity: 'error' })],
    [user('steer', { steered: true }), agent('\n')],
  ]) assert.equal(empty(user(), ...turn, end()), false, JSON.stringify(turn));
});

test('leaves out a turn that was stopped, failed or is not over', () => {
  for (const reason of ['cancelled', 'max_tokens', 'max_turn_requests', 'refusal', 'something_new']) {
    assert.equal(empty(user(), thought, agent('\n'), end('end', reason)), false, reason);
  }
  assert.equal(empty(user(), agent('\n')), false);
});

test('tells a command from a message', () => {
  assert.equal(empty(user('ask', {}, '/compact'), end()), false);
  assert.equal(empty(user('ask', {}, '  /review the diff'), end()), false);
  assert.equal(empty(user('ask', {}, '/tmp/build.log is long, why?'), end()), true);
  assert.equal(empty(user('ask', {}, 'What does /compact do?'), end()), true);
  assert.equal(empty(user('ask', { content: [{ type: 'text', text: 'x', command: { name: 'x' } }] }), end()), false);
  assert.equal(empty(user('ask', { approval: true }), end()), false);
  assert.equal(empty(user('ask', { shown: true }), end()), false);
});

test('leaves out the rounds background work sets off', () => {
  const before = [user(), agent('Started.', { id: 'first' }), end('before')];
  const ended = notice({ backgroundEnded: true });
  assert.equal(empty(...before, ended, thought, agent('\n'), end()), false);
  assert.equal(empty(...before, agent('\n'), end()), false);
  assert.equal(empty(user(), end(), ended, agent('All done.'), end('after')), false);
  assert.equal(empty(user(), end(), agent('All done.'), end('after')), false);
  assert.equal(retry([user(), end()], { waitingBackground: true }), null);
  assert.equal(retry([user(), end(), user('next')], { waitingBackground: true }), false);
});

test('says nothing of a turn whose message is not loaded', () => {
  assert.equal(empty(thought, agent('\n'), end()), false);
  assert.equal(empty(other('takeover'), thought, end()), false);
});

test('offers Retry only for the own message of the latest turn', () => {
  assert.equal(retry([user(), agent('\n'), end()]), true);
  assert.equal(retry([user(), end(), notice({ severity: 'warning' })]), true);
  assert.equal(retry([user(), end(), user('next')]), false);
  assert.equal(retry([user(), end(), notice({ severity: 'error' })]), false);
  for (const more of [{ kettu: true }, { from: { sessionId: 'x' } }, { channel: {} }]) {
    assert.equal(retry([user('ask', more), end()]), false, JSON.stringify(more));
  }
  assert.equal(retry([user(), end()], { origin: 'bot_work' }), false);
  assert.equal(retry([user(), end()], { origin: 'subagent' }), false);
});

const ID = '01M9DX5W2CZGPNC2M31Q1X0XHF';

test('a thread carries its empty replies, and Retry names the turn', () => {
  const live = new LiveSessions('host', 'Studio');
  const thread = live.mapThread({
    session: { id: ID, status: 'ready', origin: 'user', queue: [], config: [] },
    entries: [user('ask'), thought, agent('\n'), end()], seq: 1,
  });
  assert.deepEqual(thread.emptyReplies, [{ endId: 'end', retryable: true }]);
  const request = live.retryEmptyReply(ID, 'end', 'r1');
  const wire = typeof request.payload === 'string' ? JSON.parse(request.payload) : request;
  assert.deepEqual(wire.params, { sessionId: ID, entryId: 'end', requestId: 'r1' });
  assert.equal(wire.method, 'sessions.retryEmpty');
});

test('one press at a time, and a press after a failure has the same request id', async () => {
  const retries = new EmptyReplyRetries();
  const sent = [];
  let ids = 0;
  let fail = true;
  let changes = 0;
  const press = (end = 'end') => retries.press('s', end, () => `r${++ids}`, async (id) => {
    sent.push(id);
    await null;
    if (fail) throw new Error('timeout');
  }, () => { changes++; });
  assert.equal(retries.isSending('s', 'end'), false);
  await Promise.all([press(), press()]);
  assert.deepEqual(sent, ['r1']);
  assert.equal(changes, 2);
  assert.equal(retries.failure('s', 'end').message, 'timeout');
  fail = false;
  await press();
  // Held after a success, until the turn that starts is in the thread.
  await press();
  assert.deepEqual(sent, ['r1', 'r1']);
  assert.equal(retries.failure('s', 'end'), undefined);
  await press('another');
  assert.deepEqual(sent, ['r1', 'r1', 'r2']);
});
