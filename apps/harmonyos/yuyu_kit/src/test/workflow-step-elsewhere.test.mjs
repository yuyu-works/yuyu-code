import assert from 'node:assert/strict';
import test from 'node:test';
import {
  remoteStepTask,
  resolveStepHeldByUser,
  stepSessionHost,
  stepSessionKey,
  taskStepSessions,
  workflowNoteSession,
} from '../main/ets/index.ts';
import { DeviceCache } from '../../../entry/src/main/ets/state/DeviceCache.ts';
import {
  parseTaskList,
  parseTaskSummary,
  parseTaskView,
} from '../../../entry/src/main/ets/state/WorkflowProtocol.ts';

function memoryFiles() {
  const files = new Map();
  return {
    exists: path => files.has(path),
    read: path => files.get(path),
    write: (path, text) => { files.set(path, text); },
    remove: (path, recursive) => {
      if (!recursive) { files.delete(path); return; }
      for (const key of Array.from(files.keys())) {
        if (key === path || key.startsWith(path + '/')) files.delete(key);
      }
    },
    list: dir => Array.from(files.keys()).filter(k => k.startsWith(dir + '/')),
    size: path => (files.get(path) ?? '').length,
  };
}

test('stepSessionKey and stepSessionHost keep remote host ids and default bare ids to the task host', () => {
  assert.equal(stepSessionKey('mac', 's1'), 'mac/s1');
  assert.equal(stepSessionKey('mac', 'linux/s1'), 'linux/s1');
  assert.equal(stepSessionKey('mac', 'mac/s1'), 'mac/s1');

  assert.equal(stepSessionHost('mac', 's1'), 'mac');
  assert.equal(stepSessionHost('mac', 'linux/s1'), 'linux');
  assert.equal(stepSessionHost('mac', 'mac/s1'), 'mac');
  assert.equal(stepSessionHost('mac', '/s1'), 'mac');
});

test('parseTaskSummary and parseTaskView qualify remote step, round, roundSessions, and asking need sessionIds', () => {
  const wire = {
    id: 'task-1',
    projectPath: '/repo/app',
    title: 'Cross-host build',
    workflowId: 'wf-1',
    workflowName: 'Ship',
    status: 'running',
    running: true,
    needsYou: true,
    error: false,
    agents: ['codex'],
    createdAt: 100,
    updatedAt: 200,
    from: { sessionId: 's1' },
    steps: [
      {
        id: 'build',
        name: 'Build on Linux',
        state: 'running',
        rounds: 2,
        sessionId: 's1',
        hostId: 'linux',
        hostName: 'Linux Box',
        roundSessions: [
          { roundId: 'r1', n: 1, sessionId: 's1', hostId: null },
          { roundId: 'r2', n: 2, sessionId: 's1', hostId: 'linux', hostName: 'Linux Box' },
          { roundId: 'r3', n: 3, sessionId: 's-same', hostId: 'mac' },
          { roundId: 'r4', n: 4, sessionId: 's-empty', hostId: '' },
        ],
      },
      {
        id: 'local-same',
        name: 'Local same hostId',
        state: 'done',
        rounds: 1,
        sessionId: 's-local-1',
        hostId: 'mac',
      },
      {
        id: 'local-null',
        name: 'Local null hostId',
        state: 'done',
        rounds: 1,
        sessionId: 's-local-2',
        hostId: null,
      },
      {
        id: 'local-empty',
        name: 'Local empty hostId',
        state: 'done',
        rounds: 1,
        sessionId: 's-local-3',
        hostId: '',
      },
      {
        id: 'legacy',
        name: 'Legacy step without hostId',
        state: 'done',
        rounds: 1,
        sessionId: 's-legacy',
      },
    ],
    rounds: [
      { id: 'r1', stepId: 'build', n: 1, state: 'done', sessionId: 's1', hostId: null, queuedAt: 101, asking: false },
      { id: 'r2', stepId: 'build', n: 2, state: 'working', sessionId: 's1', hostId: 'linux', queuedAt: 150, asking: true },
      { id: 'r3', stepId: 'local-same', n: 1, state: 'done', sessionId: 's-local-1', hostId: 'mac', queuedAt: 160, asking: false },
      { id: 'r4', stepId: 'legacy', n: 1, state: 'done', sessionId: 's-legacy', queuedAt: 170, asking: false },
    ],
    needs: [
      { kind: 'asking', stepId: 'build', roundId: 'r2', sessionId: 's1', hostId: 'linux', hostName: 'Linux Box' },
      { kind: 'asking', stepId: 'local-same', roundId: 'r3', sessionId: 's-local-1', hostId: 'mac' },
      { kind: 'asking', stepId: 'local-null', roundId: 'r3b', sessionId: 's-local-2', hostId: null },
      { kind: 'asking', stepId: 'local-empty', roundId: 'r3c', sessionId: 's-local-3', hostId: '' },
      { kind: 'asking', stepId: 'legacy', roundId: 'r4', sessionId: 's-legacy' },
    ],
  };

  const view = parseTaskView(wire, 'mac', 'Studio Mac');
  assert.ok(view);
  assert.equal(view.summary.steps[0].sessionId, 'linux/s1');
  assert.deepEqual(view.summary.steps[0].roundSessions, ['s1', 'linux/s1', 's-same', 's-empty']);
  assert.deepEqual(taskStepSessions(view.summary.steps[0]), ['s1', 'linux/s1', 's-same', 's-empty']);

  assert.equal(view.summary.steps[1].sessionId, 's-local-1');
  assert.equal(view.summary.steps[2].sessionId, 's-local-2');
  assert.equal(view.summary.steps[3].sessionId, 's-local-3');
  assert.equal(view.summary.steps[4].sessionId, 's-legacy');

  assert.deepEqual(view.rounds.map(r => r.sessionId), ['s1', 'linux/s1', 's-local-1', 's-legacy']);
  assert.deepEqual(view.fullRounds.map(r => r.sessionId), ['s1', 'linux/s1', 's-local-1', 's-legacy']);
  assert.deepEqual(view.needs.map(n => n.sessionId), ['linux/s1', 's-local-1', 's-local-2', 's-local-3', 's-legacy']);

  // parseTaskList / parseTaskSummary match parseTaskView.summary identically.
  const listed = parseTaskList([wire], 'mac', 'Studio Mac');
  assert.equal(listed.length, 1);
  assert.deepEqual(listed[0].steps, view.summary.steps);

  // DeviceCache round-trip keeps remote step sessionIds untouched (never double-prefixed).
  const files = memoryFiles();
  const cache = new DeviceCache('/cache', files);
  cache.saveLists('mac', () => ({ savedAt: 1, sessions: [], tasks: [view.summary] }));
  cache.flush();
  const restored = new DeviceCache('/cache', files).lists('mac');
  assert.equal(restored?.tasks?.[0]?.steps?.[0]?.sessionId, 'linux/s1');
  assert.deepEqual(restored?.tasks?.[0]?.steps?.[0]?.roundSessions, ['s1', 'linux/s1', 's-same', 's-empty']);
});

test('resolveStepHeldByUser and workflowNoteSession distinguish remote steps sharing a bare sessionId', () => {
  const view = parseTaskView({
    id: 'task-2',
    projectPath: '/repo/app',
    title: 'Same bare id',
    workflowId: 'wf-2',
    workflowName: 'Ship',
    status: 'running',
    running: true,
    needsYou: false,
    error: false,
    agents: ['codex'],
    createdAt: 10,
    updatedAt: 20,
    from: { sessionId: 's1' },
    steps: [
      { id: 'plan', name: 'Plan', state: 'done', rounds: 1, sessionId: 's1', heldByUser: 'stopped' },
      { id: 'run', name: 'Run', state: 'running', rounds: 1, sessionId: 's1', hostId: 'linux', heldByUser: 'talking' },
    ],
    rounds: [
      { id: 'r1', stepId: 'plan', n: 1, state: 'working', sessionId: 's1', queuedAt: 11, asking: false, heldByUser: 'stopped' },
      { id: 'r2', stepId: 'run', n: 1, state: 'working', sessionId: 's1', hostId: 'linux', queuedAt: 12, asking: false, heldByUser: 'talking' },
    ],
    needs: [],
  }, 'mac', 'Studio Mac');

  assert.equal(resolveStepHeldByUser(view.summary, view, 'mac/s1'), 'stopped');
  assert.equal(resolveStepHeldByUser(view.summary, view, 'linux/s1'), 'talking');
  assert.equal(resolveStepHeldByUser(view.summary, undefined, 'mac/s1'), 'stopped');
  assert.equal(resolveStepHeldByUser(view.summary, undefined, 'linux/s1'), 'talking');
  assert.equal(resolveStepHeldByUser(view.summary, view, 'other/s1'), undefined);

  // Remote step with bare id equal to task.from.sessionId is still a distinct note target.
  assert.equal(workflowNoteSession(view.summary), 'linux/s1');
  const localOnly = parseTaskSummary({
    id: 'task-3',
    projectPath: '/repo/app',
    title: 'Local source session',
    workflowId: 'wf-2',
    workflowName: 'Ship',
    status: 'running',
    from: { sessionId: 's1' },
    steps: [{ id: 'run', name: 'Run', state: 'running', rounds: 1, sessionId: 's1' }],
  }, 'mac', 'Studio Mac');
  assert.equal(workflowNoteSession(localOnly), undefined);
});

import { buildHomeGroups } from '../main/ets/model/HomeTree.ts';
import { workflowPastRounds, workflowStepSession } from '../../../entry/src/main/ets/yuyu/YuyuWorkflowPage.ts';
import { homeNested } from '../../../entry/src/main/ets/yuyu/parity/YuyuHomeModel.ts';

test('HomeTree keeps local sessions with the same bare id visible and qualifies remote step rows', () => {
  const sameBareLocal = {
    id: 'mac/s1',
    hostId: 'mac',
    hostName: 'Studio Mac',
    title: 'My own chat on Mac',
    origin: 'user',
    agentId: 'codex',
    agentName: 'Codex',
    projectPath: '/repo/app',
    projectName: 'app',
    status: 'idle',
    phase: 'idle',
    pendingRequestCount: 0,
    unread: false,
    createdAt: 50,
    updatedAt: 150,
  };
  const localChildOfStep = {
    id: 'mac/sub-1',
    hostId: 'mac',
    hostName: 'Studio Mac',
    title: 'Sub of local step',
    origin: 'user',
    parentId: 'mac/s2',
    agentId: 'codex',
    agentName: 'Codex',
    projectPath: '/repo/app',
    projectName: 'app',
    status: 'idle',
    phase: 'idle',
    pendingRequestCount: 0,
    unread: false,
    createdAt: 110,
    updatedAt: 120,
  };
  const task = parseTaskSummary({
    id: 'task-home',
    projectPath: '/repo/app',
    title: 'Deploy everywhere',
    workflowId: 'wf-1',
    workflowName: 'Ship',
    status: 'running',
    running: true,
    createdAt: 100,
    updatedAt: 200,
    steps: [
      {
        id: 'local-step',
        name: 'Prepare',
        state: 'done',
        rounds: 1,
        sessionId: 's2',
        startedAt: 101,
        roundSessions: [{ roundId: 'r1', n: 1, sessionId: 's2' }],
      },
      {
        id: 'remote-step',
        name: 'Compile on Linux',
        state: 'running',
        rounds: 1,
        sessionId: 's1',
        hostId: 'linux',
        startedAt: 105,
        roundSessions: [{ roundId: 'r2', n: 1, sessionId: 's1', hostId: 'linux' }],
      },
    ],
  }, 'mac', 'Studio Mac');

  const groups = buildHomeGroups([sameBareLocal, localChildOfStep], [task], [], 'mac');
  const allNodes = groups.needsYou.concat(groups.running, groups.recent);

  // Local session mac/s1 must NOT be hidden by remote step linux/s1.
  assert.ok(allNodes.some(n => n.kind === 'session' && n.id === 'mac/s1'));
  // Local child of local step s2 IS nested under the task, not top-level.
  assert.equal(allNodes.some(n => n.kind === 'session' && n.id === 'mac/sub-1'), false);

  const taskNode = allNodes.find(n => n.kind === 'task' && n.task?.id === 'task-home');
  assert.ok(taskNode);
  const remoteChild = taskNode.children.find(c => c.kind === 'step' && c.step?.id === 'remote-step');
  const localChild = taskNode.children.find(c => c.kind === 'step' && c.step?.id === 'local-step');
  assert.equal(remoteChild?.sessionId, 'linux/s1');
  assert.equal(remoteChild?.session, undefined);
  assert.equal(localChild?.sessionId, 'mac/s2');

  // homeNested (YuyuHomeModel stepRow) keeps remote step sessionIds intact even without a HomeChild.
  const nestedWithChild = homeNested({ key: 't', node: taskNode, kind: 'task', title: task.title, hostId: 'mac', running: true, waiting: false });
  assert.equal(nestedWithChild.find(r => r.key === 'step:remote-step')?.sessionId, 'linux/s1');
  assert.equal(nestedWithChild.find(r => r.key === 'step:local-step')?.sessionId, 'mac/s2');

  const nestedFallback = homeNested({
    key: 't-fallback',
    node: { ...taskNode, children: [] },
    kind: 'task',
    title: task.title,
    hostId: 'mac',
    running: true,
    waiting: false,
  });
  assert.equal(nestedFallback.find(r => r.key === 'step:remote-step')?.sessionId, 'linux/s1');
  assert.equal(nestedFallback.find(r => r.key === 'step:local-step')?.sessionId, 'mac/s2');
});

test('workflowStepSession and workflowPastRounds keep remote host prefixes across current and prior rounds', () => {
  const view = parseTaskView({
    id: 'task-page',
    projectPath: '/repo/app',
    title: 'Ship',
    workflowId: 'wf-1',
    workflowName: 'Ship',
    status: 'running',
    running: true,
    createdAt: 100,
    updatedAt: 200,
    from: { sessionId: 's1' },
    steps: [
      { id: 'build', name: 'Build', state: 'running', rounds: 2, sessionId: 's1', hostId: 'linux' },
      { id: 'local', name: 'Local', state: 'done', rounds: 1, sessionId: 's2' },
      { id: 'empty', name: 'Empty', state: 'waiting', rounds: 0 },
    ],
    rounds: [
      { id: 'r1', stepId: 'build', n: 1, state: 'done', sessionId: 'r-old', hostId: 'linux', queuedAt: 101, startedAt: 101, endedAt: 110, asking: false },
      { id: 'r2', stepId: 'build', n: 2, state: 'working', sessionId: 's1', hostId: 'linux', queuedAt: 120, startedAt: 120, asking: false },
      { id: 'r3', stepId: 'local', n: 1, state: 'done', sessionId: 's2', queuedAt: 130, asking: false },
    ],
    needs: [],
  }, 'mac', 'Studio Mac');

  assert.equal(workflowStepSession(view.summary, view, 'build'), 'linux/s1');
  assert.equal(workflowStepSession(view.summary, view, 'local'), 'mac/s2');
  assert.equal(workflowStepSession(view.summary, view, 'empty'), '');

  const past = workflowPastRounds(view.summary, view, 'build', 'en');
  assert.equal(past.length, 1);
  assert.equal(past[0].sessionId, 'linux/r-old');
});

test('parseTaskStepSummary records sessionRound from roundSessions for latest-round checks', () => {
  const picking = parseTaskSummary({
    id: 't1',
    projectPath: '/repo',
    title: 'Job',
    workflowId: 'wf',
    workflowName: 'WF',
    status: 'running',
    createdAt: 1,
    updatedAt: 2,
    steps: [
      {
        id: 'build',
        name: 'Build',
        state: 'running',
        rounds: 2,
        sessionId: 's1',
        hostId: 'linux',
        roundSessions: [{ roundId: 'r1', n: 1, sessionId: 's1', hostId: 'linux' }],
      },
      {
        id: 'reused',
        name: 'Reused',
        state: 'running',
        rounds: 3,
        sessionId: 's1',
        hostId: 'linux',
        roundSessions: [
          { roundId: 'r3', n: 3, sessionId: 's1', hostId: 'linux' },
          { roundId: 'r2', n: 2, sessionId: 's2', hostId: 'linux' },
        ],
      },
      {
        id: 'legacy',
        name: 'Legacy',
        state: 'running',
        rounds: 1,
        sessionId: 's3',
        hostId: 'linux',
      },
    ],
  }, 'mac', 'Mac');
  assert.equal(picking.steps[0].sessionRound, 1);
  assert.equal(picking.steps[1].sessionRound, 3);
  assert.equal(picking.steps[2].sessionRound, undefined);
});

test('remoteStepTask matches only latest-round unarchived remote running/cancelled tasks and breaks ties cleanly', () => {
  const makeTask = (overrides = {}) => ({
    id: 't1',
    hostId: 'mac',
    hostName: 'Mac',
    projectPath: '/repo',
    projectName: 'repo',
    title: 'Job',
    workflowId: 'wf',
    workflowName: 'WF',
    status: 'running',
    steps: [{ id: 'build', name: 'Build', state: 'running', rounds: 1, sessionId: 'linux/s1', sessionRound: 1, heldByUser: 'stopped' }],
    needsYou: false,
    error: false,
    running: true,
    createdAt: 1,
    updatedAt: 10,
    ...overrides,
  });

  // Same-host, archived, done, dropped, and stale-round tasks are ignored.
  const ignored = [
    makeTask({ id: 'same-host', hostId: 'linux' }),
    makeTask({ id: 'archived', archivedAt: 5 }),
    makeTask({ id: 'done', status: 'done', running: false }),
    makeTask({ id: 'dropped', status: 'dropped', running: false }),
    makeTask({
      id: 'stale-round',
      steps: [{ id: 'build', name: 'Build', state: 'running', rounds: 2, sessionId: 'linux/s1', sessionRound: 1, heldByUser: 'stopped' }],
    }),
    makeTask({
      id: 'moved-on',
      steps: [{ id: 'build', name: 'Build', state: 'running', rounds: 2, sessionId: 'linux/s2', sessionRound: 2, roundSessions: ['linux/s1', 'linux/s2'] }],
    }),
  ];
  assert.equal(remoteStepTask(ignored, 'linux', 'linux/s1'), undefined);
  assert.equal(remoteStepTask([makeTask()], 'linux', 'mac/s1'), undefined);

  // Running beats newer cancelled; among equal statuses, newest updatedAt wins.
  const cancelledNewer = makeTask({ id: 'c-new', status: 'cancelled', running: false, updatedAt: 999 });
  const runningOlder = makeTask({ id: 'r-old', status: 'running', updatedAt: 20 });
  const runningNewer = makeTask({ id: 'r-new', status: 'running', updatedAt: 50 });
  const picked = remoteStepTask([cancelledNewer, runningOlder, runningNewer], 'linux', 'linux/s1');
  assert.equal(picked?.task.id, 'r-new');
  assert.equal(picked?.step.id, 'build');

  const cancelledOlder = makeTask({ id: 'c-old', status: 'cancelled', running: false, updatedAt: 100 });
  const pickedCancelled = remoteStepTask([cancelledOlder, cancelledNewer], 'linux', 'linux/s1');
  assert.equal(pickedCancelled?.task.id, 'c-new');
});
