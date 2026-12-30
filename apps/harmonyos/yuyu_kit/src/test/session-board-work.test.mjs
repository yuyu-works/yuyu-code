import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';
import { withSessionChanges } from '../../../entry/src/main/ets/state/SessionUpdates.ts';
import { exitCodeFromSummary, hostFailureReason, sessionBoardWork } from '../main/ets/model/SessionMenuModel.ts';

const task = { id: 't', kind: 'shell', status: 'running' };
function agent(id, parentId = 'p', change = {}) {
  return { id: 'h/' + id, hostId: 'h', parentId, status: 'running', origin: 'subagent', pendingRequestCount: 0, ...change };
}

test('readsOnlyTheTrailingExitCode', () => {
  assert.equal(exitCodeFromSummary('Background command "x" failed with exit code 1'), 1);
  assert.equal(exitCodeFromSummary('Background command "x" completed (exit code 0)'), 0);
  assert.equal(exitCodeFromSummary('(exit code -1)'), -1);
  assert.equal(exitCodeFromSummary('Failed with exit code 2.'), 2);
  assert.equal(exitCodeFromSummary('Completed (exit code 0).'), 0);
  assert.equal(exitCodeFromSummary('Background command "check exit code 3 handling" failed with exit code 1'), 1);
  assert.equal(exitCodeFromSummary('Background command "explain exit code 3" was stopped'), undefined);
  assert.equal(exitCodeFromSummary('Check (exit code 3) was stopped'), undefined);
  assert.equal(exitCodeFromSummary('Command exited with code 1.'), 1);
  assert.equal(exitCodeFromSummary('Command exited with code 0.'), 0);
  assert.equal(exitCodeFromSummary('Command exited with code -1.'), -1);
  assert.equal(exitCodeFromSummary('Command was terminated by signal or canceled.'), undefined);
  assert.equal(exitCodeFromSummary('Background command "echo exited with code 3" was stopped'), undefined);
  assert.equal(exitCodeFromSummary('Failed with exit code'), undefined);
  assert.equal(exitCodeFromSummary(''), undefined);
  assert.equal(exitCodeFromSummary(undefined), undefined);
});

test('showsHostReasonOnlyForUnrecognizedFailures', () => {
  const message = 'The preview server could not start because the port is in use.';
  assert.equal(hostFailureReason({ ...task, status: 'failed', summary: message }), message);
  assert.equal(hostFailureReason({ ...task, status: 'failed', summary: 'Background command failed with exit code 1' }), undefined);
  assert.equal(hostFailureReason({ ...task, status: 'failed', summary: 'Command exited with code 1.' }), undefined);
  assert.equal(hostFailureReason({ ...task, status: 'failed', summary: undefined }), undefined);
  assert.equal(hostFailureReason({ ...task, status: 'failed', summary: '' }), undefined);
  assert.equal(hostFailureReason({ ...task, status: 'failed', summary: '  \n' }), undefined);
  assert.equal(hostFailureReason({ ...task, status: 'stopped', summary: message }), undefined);
  assert.equal(hostFailureReason({ ...task, status: 'completed', summary: message }), undefined);
  assert.equal(hostFailureReason({ ...task, status: 'running', summary: message }), undefined);
});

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
  assert.deepEqual(sessionBoardWork([], 'h/p', thread, true, true).tasks.map(t => t.id), ['d', 'm', 's', 't']);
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

function report(client, stillRunning) {
  const summary = { id: 'p', agentId: 'a', projectPath: '/p', status: 'ready', updatedAt: 2, stillRunning };
  return client.receive({ type: 'event', event: { type: 'session.summary', summary } }).summary;
}

test('cleared host report overrides stale descendants but keeps approvals and old hosts', () => {
  const client = new LiveSessions('h', 'Mac');
  const rows = [agent('a'), agent('b', 'a', { status: 'starting' })];
  const work = (still, extra = []) => sessionBoardWork([...rows, report(client, still), ...extra], 'h/p',
    { sessionId: 'h/p', background: [{ ...task, status: 'stopped' }] }, true);
  assert.equal(work(undefined).agentCount, 2);
  assert.equal(work(null).hasWork, false);
  assert.deepEqual(work(null).runningAgents, []);
  assert.deepEqual(work(null).agents, []);
  assert.equal(work({ commands: 1, subagents: 0 }).agentCount, 0);
  const waiting = work({ subagents: 1 }, [agent('ask', 'p', { pendingRequestCount: 1 })]);
  assert.deepEqual(waiting.agents.map(row => row.id), ['h/ask']);
  assert.equal(waiting.hasWork, false);
});

test('host reports fill gaps by category without counting nested approvals twice', () => {
  const client = new LiveSessions('h', 'Mac');
  const rows = [agent('a'), agent('wait', 'a', { pendingRequestCount: 1 }),
    agent('ask', 'p', { status: 'awaiting_permission' })];
  const still = { commands: 1, monitors: 1, workflows: 1, scheduled: 2, subagents: 4 };
  const thread = { sessionId: 'h/p', background: [
    task, task, { ...task, id: 'timer', schedule: { mode: 'timer' } }, { ...task, id: 'monitor', kind: 'monitor' },
  ] };
  const work = (summary, live = true) => sessionBoardWork([...rows, summary], 'h/p', thread, live);
  const merged = work(report(client, still));
  assert.equal(merged.runningCount, 7);
  assert.equal(merged.taskCount, 5);
  assert.equal(merged.agentCount, 2);
  assert.equal(merged.runningAgents.length, 1);
  assert.equal(merged.tasks.length, 3);
  assert.equal(work(report(client, still), false).runningCount, 0);
  assert.equal(work(report(client, still), false).lastCount, 7);
  assert.equal(work(report(client, undefined)).runningCount, 4);
  assert.equal(work(report(client, null)).runningCount, 3);
  const waiting = [report(client, { subagents: 2 }), agent('a', 'p', { pendingRequestCount: 1 }), rows[1]];
  assert.equal(sessionBoardWork(waiting, 'h/p', undefined, true).hasWork, false);
});

test('summary-only work follows the selected host and clears without inventing task rows', () => {
  const client = new LiveSessions('h', 'Mac');
  const work = still => sessionBoardWork([report(client, still)], 'h/p', undefined, true);
  assert.equal(work({ scheduled: 2, subagents: 3 }).runningCount, 5);
  assert.equal(work({ subagents: 1 }).agentCount, 1);
  const unnamed = work({ unnamed: true });
  assert.equal(unnamed.hasWork, true);
  assert.equal(unnamed.taskCount, 0);
  assert.equal(unnamed.tasks.length, 0);
  assert.equal(work(null).hasWork, false);
  const other = report(new LiveSessions('other', 'Mac'), { scheduled: 3 });
  assert.equal(sessionBoardWork([other], 'h/p', undefined, true).hasWork, false);
});

test('the open board follows task, approval, failure and connection changes in place', async () => {
  const { controls, load, textOn } = await import('./ets-page.mjs');
  const kit = await import('../main/ets/index.ts');
  const { sessionStrings } = load('theme/SessionStrings.ets', kit);
  const { SessionPanelSheet } = load('components/SessionPanelSheets.ets', {
    ...kit, scaledFont: n => n,
    sessionStrings: language => ({ ...sessionStrings(language), boardWaitingForYou: 'Needs you' }),
    isLargeTextScale: () => false, formatSubagentTook: () => '', formatSubagentTools: () => '',
    subagentStateWord: () => 'Needs you',
  });
  const store = {
    sessions: [agent('a', 'p', { title: 'Worker' })],
    background: [{ ...task, title: 'Build' }],
    live: true, artifacts: [], subSessionModelOf: () => null, agentDotColor: () => '', agentNameForHost: () => 'Agent',
    subagentDetailOf: () => undefined, followSubagentDetail() {}, cancelPendingSubagentRead() {},
    swarmSidebarMembersFor: () => [],
    boardWork(id) {
      return sessionBoardWork(this.sessions, id, { sessionId: id, background: this.background }, this.live);
    },
    stopBackgroundTask(id, taskId) { this.stopped = [id, taskId]; },
  };
  const sheet = Object.assign(new SessionPanelSheet.struct(), {
    panel: 'board', embedded: true, sessionId: 'h/p', palette: {}, strings: { language: 'en' }, store,
  });
  assert.match(textOn(sheet), /Build.*Running/);
  store.background = [{ ...task, title: 'Build', status: 'completed' }];
  store.sessions = [agent('a', 'p', { title: 'Worker', pendingRequestCount: 1 })];
  assert.match(textOn(sheet), /Needs you.*Build.*Completed/);
  assert.ok(!controls(sheet).some(c => c.label === 'Stop'));
  store.background = [{ ...task, title: 'Build', status: 'failed', summary: 'Command exited with code 1.' }];
  assert.match(textOn(sheet), /Build.*Failed · Exit 1/);
  sheet.strings = { language: 'zh-CN' };
  assert.match(textOn(sheet), /Build.*失败 · 退出码 1/);
  sheet.strings = { language: 'en' };
  store.background = [{ ...task, title: 'Build', status: 'failed', summary: '  \n' }];
  assert.match(textOn(sheet), /Build.*Failed/);
  store.background = [{ ...task, title: 'Build', status: 'failed', summary: 'Port in use' }];
  assert.match(textOn(sheet), /Build.*Failed · Port in use/);
  store.live = false;
  assert.match(textOn(sheet), /Disconnected/);
  assert.doesNotMatch(textOn(sheet), /Build|Worker/);
  store.live = true;
  store.sessions = [agent('a', 'p', { title: 'Worker', status: 'failed' })];
  store.background = [{ ...task, title: 'Server', daemon: true }];
  assert.match(textOn(sheet), /Worker.*Failed.*Server/);
  controls(sheet).find(c => c.label === 'Stop').press();
  assert.deepEqual(store.stopped, ['h/p', 't']);
  store.background = [];
  store.sessions = [report(new LiveSessions('h', 'Mac'), { scheduled: 2 })];
  assert.match(textOn(sheet), /2 background tasks/);
  assert.ok(!controls(sheet).some(c => c.label === 'Stop'));
  store.sessions = [];
  assert.match(textOn(sheet), /No sub-agents/);
});

test('separate Swarm workers are not lost when another agent waits for approval', () => {
  const client = new LiveSessions('h', 'Mac');
  const [watch, open] = client.openSession('p');
  client.receive({ type: 'response', id: watch.id, result: null });
  const session = {
    id: 'p', agentId: 'a', projectPath: '/p', status: 'ready', updatedAt: 1,
    swarm: { members: [
      { name: 'lead', role: 'coordinator', state: 'working' },
      { name: 'ask', sessionId: 'ask', role: 'worker', state: 'working' },
      { name: 'build', role: 'worker', state: 'working' },
      { name: 'verify', role: 'verifier', state: 'working' },
    ] },
    background: [{ ...task, kind: 'monitor', schedule: { mode: 'timeout' } }],
  };
  const opened = client.receive({ type: 'response', id: open.id, result: { session, entries: [], seq: 0 } });
  const thread = withSessionChanges(opened.thread, { sessionId: 'h/p' });
  const rows = [report(client, { subagents: 3, monitors: 1, scheduled: 1 }),
    agent('ask', 'p', { pendingRequestCount: 1 }), agent('wait', 'ask', { pendingRequestCount: 1 })];
  const work = sessionBoardWork(rows, 'h/p', thread, true);
  assert.equal(work.agentCount, 2);
  assert.equal(work.taskCount, 2);
  assert.equal(work.runningCount, 4);
});
