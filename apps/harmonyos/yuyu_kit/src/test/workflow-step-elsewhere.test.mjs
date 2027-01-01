import assert from 'node:assert/strict';
import test from 'node:test';
import {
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
