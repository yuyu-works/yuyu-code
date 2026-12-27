import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { withSessionChanges } from '../../../entry/src/main/ets/state/SessionUpdates.ts';
import { sessionBoardWork } from '../main/ets/model/SessionMenuModel.ts';

const task = { id: 't', kind: 'shell', status: 'running' };
function agent(id, parentId = 'p', change = {}) {
  return { id: 'h/' + id, hostId: 'h', parentId, status: 'running', origin: 'subagent', pendingRequestCount: 0, ...change };
}

test('current thread, host, duplicate updates and reconnect', () => {
  const sessions = [agent('p', 'other', { status: 'ready' }), agent('a'), agent('b', 'p', { hostId: 'other', id: 'other/b' })];
  const work = (sessionId, background, live = true) =>
    sessionBoardWork(sessions, sessionId, { sessionId, background, queuedMessages: [{}] }, live);
  assert.equal(work('h/p', []).runningCount, 1);
  assert.equal(work('h/p', [task, task]).runningCount, 2);
  assert.equal(work('h/next', []).runningCount, 0);
  assert.equal(work('h/next', [task]).runningCount, 1);
  assert.equal(work('h/p', [task], false).runningCount, 0);
  assert.equal(work('h/p', [task], false).lastCount, 2);
  assert.equal(sessionBoardWork([], 'h/p', { sessionId: 'other/p', background: [task] }, true).runningCount, 0);
  assert.equal(work('h/p', [task]).runningCount, 2);
  sessions.push(agent('a', 'p', { status: 'closed' }));
  assert.equal(work('h/p', []).lastCount, 0);
  sessions.pop();
  for (const status of ['completed', 'failed', 'stopped']) {
    const end = { ...task, status };
    assert.equal(work('h/p', [task, end]).runningCount, 1);
    assert.equal(work('h/next', [end]).runningCount, 0);
  }
});

test('traverses only unarchived agents and handles cycles', () => {
  const sessions = [
    agent('a', 'p', { status: 'closed' }), agent('b', 'a'), agent('b', 'a', { status: 'starting' }),
    agent('p', 'b'), agent('wait', 'p', { status: 'awaiting_permission' }), agent('ask', 'p', { pendingRequestCount: 1 }),
    agent('blocked', 'p', { status: undefined, needsYouReason: 'awaiting_permission' }),
    agent('old', 'p', { archivedAt: 1 }), agent('hidden', 'old'), agent('user', 'p', { origin: 'user' }),
    agent('other', 'user'), agent('failed', 'p', { status: 'failed' }),
  ];
  assert.deepEqual(sessionBoardWork(sessions, 'h/p', undefined, true).runningAgents.map(a => a.id), ['h/b']);
});

test('ignores idle servers but keeps schedules and monitors', () => {
  const thread = { sessionId: 'h/p', background: [
    { ...task, id: 'd', daemon: true }, { ...task, id: 'm', kind: 'monitor', daemon: true },
    { ...task, id: 's', schedule: { mode: 'timer' } }, task,
  ] };
  assert.deepEqual(sessionBoardWork([], 'h/p', thread, true, true).runningTasks.map(t => t.id), ['m', 's']);
  assert.equal(sessionBoardWork([], 'h/p', thread, true).runningCount, 3);
});

test('opening and patching the watched thread updates the board before visiting it', () => {
  const client = new LiveSessions('h', 'Mac');
  const [watch, open] = client.openSession('p');
  client.receive({ type: 'response', id: watch.id, result: null });
  const session = {
    id: 'p', agentId: 'a', projectPath: '/p', status: 'ready', updatedAt: 1,
    background: [task, { ...task, id: 'server', daemon: true }],
  };
  const snapshot = client.receive({ type: 'response', id: open.id, result: { session, entries: [], seq: 0 } });
  const count = thread => sessionBoardWork([], 'h/p', withSessionChanges(thread, { sessionId: 'h/p' }), true).runningCount;
  assert.equal(count(snapshot.thread), 1);
  const batch = {
    sessionId: 'p', from: 1, seq: 1,
    patches: [{ op: 'session.update', changes: { background: [{ ...task, status: 'failed' }] } }],
  };
  const patch = { type: 'event', event: { type: 'session.patches', batch } };
  assert.equal(count(client.receive(patch).thread), 0);
  const replay = client.receive(patch);
  assert.equal(count(replay.thread), 0);
  assert.equal(replay.thread.background.length, 1);
});
