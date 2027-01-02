import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHomeGroups,
  buildHomeProjectsForHost,
  buildHomeProjectsSnapshot,
  canStopWorkflowImmediately,
  computeHomeProjectLine,
  computeStepDurationMs,
  currentWorkflowStep,
  groupProjectSessions,
  homeTreeProjectMeta,
  latestStepNeed,
  latestStepRound,
  newestWorkflow,
  orderProjectTreeNodes,
  followTaskState,
  startedTaskSteps,
  workflowLocaleName,
  workflowNoteSession,
  workflowStepAt,
  workflowStepLook,
  workflowStepName,
} from '../main/ets/index.ts';
import { LiveSessions } from '../../../entry/src/main/ets/state/LiveSessions.ts';

const mkSession = (overrides = {}) => ({
  id: 'h1/s1',
  hostId: 'h1',
  hostName: 'Mac mini',
  title: 'Origin chat',
  projectName: 'harmonyos',
  projectPath: '/code/harmonyos',
  agentId: 'codex',
  agentName: 'Codex',
  model: 'gpt-5',
  effort: 'medium',
  permissionMode: 'default',
  phase: 'idle',
  pendingRequestCount: 0,
  contextPercent: 0,
  updatedAt: 1000,
  createdAt: 500,
  unread: false,
  origin: 'user',
  ...overrides,
});

const mkTask = (overrides = {}) => ({
  id: 'task-1',
  hostId: 'h1',
  hostName: 'Mac mini',
  projectPath: '/code/harmonyos',
  projectName: 'harmonyos',
  title: 'Export report',
  workflowId: 'tdd',
  workflowName: 'Test-first development',
  status: 'done',
  steps: [
    { id: 'spec', name: 'Write spec', state: 'done', rounds: 1, agentId: 'codex', sessionId: 'step-s1', startedAt: 100, endedAt: 1554000 },
    { id: 'tests', name: 'Write tests', state: 'done', rounds: 4, agentId: 'codex', sessionId: 'step-s2', startedAt: 200, endedAt: 12420200 },
    { id: 'dev', name: 'Develop', state: 'done', rounds: 4, agentId: 'codex', sessionId: 'step-s3', startedAt: 300, endedAt: 1727300 },
    { id: 'review', name: 'Code review', state: 'waiting', rounds: 4, agentId: 'codex', sessionId: 'step-s4', startedAt: 400 },
    { id: 'unstarted', name: 'Ship', state: 'not_reached', rounds: 0 },
  ],
  needsYou: false,
  error: false,
  running: false,
  agents: ['codex'],
  unread: false,
  createdAt: 100,
  updatedAt: 5000,
  from: { sessionId: 'origin-1' },
  ...overrides,
});

test('buildHomeGroups keeps the source separate from steps even without an end time', () => {
  const origin = mkSession({ id: 'h1/origin-1', title: 'Initial idea', updatedAt: 6000 });
  const standalone = mkSession({ id: 'h1/other-1', title: 'Take over export', updatedAt: 4000 });
  const stepS1 = mkSession({ id: 'h1/step-s1', origin: 'task', task: { taskId: 'task-1', stepId: 'spec', roundId: 'r1' } });
  const stepChild = mkSession({ id: 'h1/sub-1', parentId: 'step-s1', title: 'Follow-up', createdAt: 700, updatedAt: 700 });
  const task = mkTask();

  const groups = buildHomeGroups([origin, standalone, stepChild], [task], [stepS1], null);
  assert.equal(groups.needsYou.length, 0);
  assert.equal(groups.running.length, 0);
  assert.equal(groups.recent.length, 3);
  assert.equal(groups.recent[0].session.id, origin.id);
  const taskNode = groups.recent[1];
  assert.equal(taskNode.kind, 'task');
  assert.equal(taskNode.id, 'h1/task/task-1');
  assert.equal(taskNode.opensByItself, false);
  assert.equal(taskNode.updatedAt, 5000);
  assert.equal(taskNode.children.length, 5);
  assert.equal(taskNode.children[0].placeFirst, true);
  assert.equal(taskNode.children[0].placeLast, false);

  assert.equal(taskNode.children[0].kind, 'step');
  assert.equal(taskNode.children[0].step.id, 'spec');
  assert.equal(taskNode.children[0].sessionId, 'h1/step-s1');
  assert.equal(taskNode.children[0].level, 1);

  assert.equal(taskNode.children[1].kind, 'session');
  assert.equal(taskNode.children[1].sessionId, 'h1/sub-1');
  assert.equal(taskNode.children[1].level, 2);
  assert.equal(taskNode.children[1].placeFirst, true);
  assert.equal(taskNode.children[1].placeLast, true);
  assert.equal(taskNode.children[1].placeOuterLast, false);

  assert.equal(taskNode.children[4].step.id, 'review');
  assert.equal(taskNode.children[4].placeLast, true);

  assert.equal(groups.recent[2].kind, 'session');
  assert.equal(groups.recent[2].session.id, 'h1/other-1');
});

test('history requires a completed handoff or an explicit stop on the same computer', () => {
  const origin = mkSession({ id: 'h1/origin-1', title: 'Original' });
  const other = mkSession({ id: 'h1/other', title: 'Take over export' });
  const stopped = mkTask({ status: 'cancelled', steps: [] });
  const delivered = mkTask({ id: 'done', endedAt: 10000, title: other.title });
  const tasks = [stopped, { ...stopped, id: 'two' }, { ...stopped, id: 'dropped', status: 'dropped' }, delivered];
  const visible = sessions => buildHomeGroups(sessions, tasks, [], null).recent.map(n => n.id).sort();
  assert.deepEqual(visible([origin, other]), ['h1/origin-1', 'h1/other']);
  assert.deepEqual(visible([other]), ['h1/other', 'h1/task/done']);
  assert.deepEqual(visible([{ ...origin, id: 'h2/origin-1', hostId: 'h2' }]), ['h1/task/done', 'h2/origin-1']);
  assert.equal(buildHomeGroups([origin], [{ ...delivered, from: undefined }], [], null).recent.length, 2);
});

test('a result that is back stays in the record when its conversation is archived later', () => {
  const origin = mkSession({ id: 'h1/origin-1', title: 'Original' });
  const done = mkTask({ endedAt: 10000 });
  const rows = (...archived) => buildHomeGroups([], [done], [], null, undefined, archived).recent.map(n => n.id);
  assert.deepEqual(rows({ ...origin, archivedAt: 12000 }), []);
  // It ended while the conversation, or the one it belongs to, was out of reach.
  assert.deepEqual(rows({ ...origin, archivedAt: 9000 }), ['h1/task/task-1']);
  const parent = mkSession({ id: 'h1/parent', archivedAt: 9000 });
  assert.deepEqual(rows({ ...origin, parentId: 'h1/parent' }, parent), ['h1/task/task-1']);
  assert.deepEqual(rows({ ...origin, parentId: 'h1/parent' }, { ...parent, archivedAt: 12000 }), []);
});

test('a conversation goes with its running workflow first, then with one that waits to return', () => {
  const run = mkTask({ id: 'run', status: 'running', createdAt: 100 });
  const waits = mkTask({ id: 'waits', endedAt: 10000, createdAt: 200 });
  assert.equal(newestWorkflow([waits], 'h1/origin-1'), undefined);
  assert.equal(newestWorkflow([waits], 'h1/origin-1', 12000), undefined);
  assert.equal(newestWorkflow([waits], 'h1/origin-1', 9000)?.id, 'waits');
  assert.equal(newestWorkflow([run, waits], 'h1/origin-1', 9000)?.id, 'run');
  assert.equal(newestWorkflow([run, { ...run, id: 'later', createdAt: 300 }], 'h1/origin-1')?.id, 'later');
  assert.equal(newestWorkflow([{ ...run, archivedAt: 1 }], 'h1/origin-1'), undefined);
  assert.equal(newestWorkflow([{ ...run, hostId: 'h2' }], 'h1/origin-1'), undefined);
});

test('a running workflow goes right below its conversation, except in an order set by hand', () => {
  const nodes = (origin, task) => {
    const groups = buildHomeGroups([mkSession({ id: 'h1/origin-1', ...origin }), mkSession({ id: 'h1/other', updatedAt: 3000 })],
      [mkTask({ status: 'running', updatedAt: 9000, ...task })], [], null);
    return [...groups.running, ...groups.recent];
  };
  const ids = list => list.map(n => n.id.replace('h1/', ''));
  assert.deepEqual(ids(orderProjectTreeNodes(nodes(), 'activity')), ['other', 'origin-1', 'task/task-1']);
  assert.deepEqual(ids(orderProjectTreeNodes(nodes(), 'custom', ['task-1', 'other', 'origin-1'])),
    ['task/task-1', 'other', 'origin-1']);
  assert.deepEqual(ids(orderProjectTreeNodes(nodes({ pinnedAt: 1, pinScope: 'project' }), 'activity')), ['origin-1', 'task/task-1', 'other']);
  assert.deepEqual(ids(orderProjectTreeNodes(nodes({}, { pinnedAt: 1, pinScope: 'project' }), 'activity')), ['task/task-1', 'other', 'origin-1']);
  assert.deepEqual(ids(orderProjectTreeNodes(nodes({}, { from: { sessionId: 'gone' } }), 'activity')),
    ['task/task-1', 'other', 'origin-1']);
  const groups = groupProjectSessions(nodes({ pinnedAt: 1, pinScope: 'project' }), 'activity', undefined, 'pin', undefined, 10000);
  assert.deepEqual(groups.map(group => ids(group.nodes)), [['origin-1', 'task/task-1'], ['other']]);
});

test('a workflow out of reach is not said to be running, while a conversation there still is', () => {
  const run = mkTask({ status: 'running', running: true, from: null });
  const nodes = (sessions, task = run) => {
    const groups = buildHomeGroups(sessions, [task], [], null);
    const all = [...groups.needsYou, ...groups.running, ...groups.recent];
    for (const node of all) node.stale = node.task !== undefined;
    return all;
  };
  assert.notEqual(computeHomeProjectLine(nodes([])).kind, 'running');
  const { kind, nodes: named } = computeHomeProjectLine(nodes([mkSession({ id: 'h1/chat', phase: 'running' })]));
  assert.deepEqual([kind, named.map(n => n.id)], ['running', ['h1/chat']]);
  // What it asked for before stays known, and its project does not fold because of it.
  assert.equal(computeHomeProjectLine(nodes([], { ...run, needsYou: true })).kind, 'waiting');
  assert.equal(homeTreeProjectMeta({ hostId: 'h1', nodes: nodes([]) }).hasActiveAttention, true);
});

test('only a workflow with nothing to lose stops without a question', () => {
  const run = mkTask({ status: 'running', steps: [{ id: 'spec', name: 'Spec', state: 'running', rounds: 1 }] });
  assert.equal(canStopWorkflowImmediately(run, 0, []), true);
  assert.equal(canStopWorkflowImmediately(run, undefined, []), false);
  assert.equal(canStopWorkflowImmediately(run, 0), false);
  assert.equal(canStopWorkflowImmediately(run, 1, []), false);
  assert.equal(canStopWorkflowImmediately(run, 0, [{ kind: 'review', stepId: 'spec' }]), false);
  assert.equal(canStopWorkflowImmediately({ ...run, at: 2 }, 0, []), false);
  assert.equal(canStopWorkflowImmediately({ ...run, steps: [{ ...run.steps[0], rounds: 2 }] }, 0, []), false);
  assert.equal(canStopWorkflowImmediately({ ...run, status: 'done' }, 0, []), false);
});

test('the step a workflow is at is one place, also after a way back and after a stop', () => {
  const step = (id, state, more = {}) => ({ id, name: id, state, rounds: 1, ...more });
  const at = task => [currentWorkflowStep(task)?.id, workflowStepAt(task)];
  const run = (steps, more = {}) => mkTask({ status: 'running', steps, ...more });
  // A review sent the work back: `at` stays with the furthest step.
  assert.deepEqual(at(run([step('plan', 'done'), step('build', 'running'), step('review', 'waiting')], { at: 3 })), ['build', 2]);
  assert.deepEqual(at(run([step('plan', 'done'), step('build', 'error'), step('review', 'waiting')], { at: 3 })), ['build', 2]);
  // One has ended and the next has not begun.
  assert.deepEqual(at(run([step('plan', 'done'), step('build', 'waiting'), step('review', 'waiting')], { at: 1 })), ['build', 2]);
  assert.deepEqual(at(mkTask({ at: 5 })), ['unstarted', 5]);
  assert.deepEqual(at(mkTask({ at: undefined })), ['spec', 1]);

  const cut = (startedAt, endedAt) => ({ startedAt, endedAt });
  const steps = [step('plan', 'done', cut(1, 2)), step('build', 'not_reached', cut(3, 9)), step('review', 'done', cut(4, 5)),
    step('ship', 'not_reached')];
  for (const status of ['cancelled', 'dropped']) {
    assert.deepEqual(at(mkTask({ status, at: 3, steps })), ['build', 2]);
    assert.deepEqual(steps.map(one => workflowStepLook(mkTask({ status, at: 3, steps }), one)), ['done', 'cut', 'done', 'ahead']);
  }
  // Two went on side by side. Both stopped there, and the later one names the place.
  const both = mkTask({ status: 'cancelled', at: 3, steps: [step('plan', 'done', cut(1, 2)), step('web', 'not_reached', cut(3, 8)),
    step('phone', 'not_reached', cut(3, 9))] });
  assert.deepEqual(both.steps.map(one => workflowStepLook(both, one)), ['done', 'cut', 'cut']);
  assert.deepEqual(at(both), ['phone', 3]);
});

test('a line reaches the step at work, also while it waits for an answer, and otherwise the workflow', () => {
  const to = (state, more = {}) => workflowNoteSession(mkTask({ status: 'running',
    steps: [{ id: 'build', name: 'Build', state, rounds: 1, sessionId: 'step' }], ...more }));
  assert.equal(to('running'), 'step');
  assert.equal(to('needs_you'), 'step');
  assert.equal(to('waiting'), undefined);
  assert.equal(to('error'), undefined);
  assert.equal(to('running', { from: { sessionId: 'step' } }), undefined);
  assert.equal(to('running', { from: null }), undefined);
});

test('what any round of a step started stands below its workflow, and has a row of its own without one', () => {
  const step = { origin: 'task', task: { taskId: 'task-1', stepId: 'dev', roundId: 'r1' } };
  const sessions = [
    mkSession({ id: 'h1/origin-1' }),
    mkSession({ id: 'h1/own', parentId: 'step-s3', phase: 'awaiting_approval', pendingRequestCount: 1 }),
    mkSession({ id: 'h1/below', parentId: 'own' }),
    mkSession({ id: 'h1/deeper', parentId: 'helper' }),
    // A step that went round again has a new session. The old one is still its own.
    mkSession({ id: 'h1/earlier', parentId: 'step-old' }),
  ];
  const steps = [mkSession({ id: 'h1/step-s3', ...step }), mkSession({ id: 'h1/step-old', ...step }),
    mkSession({ id: 'h1/helper', parentId: 'step-s3', origin: 'subagent' }),
    mkSession({ id: 'h1/old-helper', parentId: 'step-old', origin: 'subagent' })];
  const all = (task, loaded = steps) => {
    const groups = buildHomeGroups(sessions, [mkTask({ status: 'running', ...task })], loaded, null);
    return [[...groups.needsYou, ...groups.running, ...groups.recent], groups.totalNeedsYou];
  };
  const rows = (...args) => {
    const [nodes, waiting] = all(...args);
    return [nodes.map(node => node.id.replace('h1/', '')).sort(), waiting];
  };
  const rounds = { steps: mkTask().steps.map(one =>
    one.id === 'dev' ? { ...one, roundSessions: ['step-old', 'step-s3'] } : one) };
  assert.deepEqual(rows(rounds), [['origin-1', 'task/task-1'], 1]);
  const below = all(rounds)[0].find(node => node.kind === 'task').children;
  assert.deepEqual(below.map(child => child.id.replace('h1/', '')),
    ['step/spec', 'step/tests', 'step/dev', 'earlier', 'own', 'below', 'deeper', 'step/review']);
  // The row of a step is that of its last round.
  assert.deepEqual(below.find(child => child.id === 'step/dev').subagents.map(agent => agent.id), ['h1/helper']);
  // An older computer names the last round alone. What the others started is not lost.
  assert.deepEqual(rows({}), [['earlier', 'origin-1', 'task/task-1'], 1]);
  for (const ended of [{ status: 'cancelled' }, { status: 'dropped' }, { status: 'done', endedAt: 9000 }, { archivedAt: 9000 }]) {
    assert.deepEqual(rows(ended), [['deeper', 'earlier', 'origin-1', 'own'], 1], JSON.stringify(ended));
  }
  assert.ok(rows({ status: 'cancelled' }, [])[0].includes('own'));
});

test('buildHomeGroups groups running and waiting tasks and auto-opens sessions with active children', () => {
  const waitingTask = mkTask({
    id: 'task-wait',
    status: 'running',
    needsYou: true,
    steps: [{ id: 'review', name: 'Review', state: 'needs_you', rounds: 1, startedAt: 100 }],
    from: undefined,
  });
  const runningTask = mkTask({
    id: 'task-run',
    status: 'running',
    running: true,
    steps: [{ id: 'dev', name: 'Dev', state: 'running', rounds: 1, startedAt: 100 }],
    from: undefined,
  });
  const parent = mkSession({ id: 'h1/p1', title: 'Parent', updatedAt: 2000 });
  const runningKid = mkSession({ id: 'h1/k1', parentId: 'p1', phase: 'running', title: 'Child', updatedAt: 3000 });

  const groups = buildHomeGroups([parent, runningKid], [waitingTask, runningTask], [], null);
  assert.equal(groups.needsYou.length, 1);
  assert.equal(groups.needsYou[0].task.id, 'task-wait');
  assert.equal(groups.totalNeedsYou, 1);
  assert.equal(groups.running.length, 2);
  const parentNode = groups.running.find(n => n.kind === 'session');
  assert.ok(parentNode);
  assert.equal(parentNode.opensByItself, true);
  assert.equal(parentNode.children.length, 1);
  assert.equal(parentNode.children[0].placeFirst, true);
  assert.equal(parentNode.children[0].placeLast, true);
});

test('workflow helpers localize names and sum multi-round step durations', () => {
  const task = mkTask();
  const view = {
    summary: task,
    workflow: {
      name: 'Test-first development',
      locales: {
        'zh-CN': {
          name: '测试先行开发',
          steps: { spec: '写规格', tests: '写测试', dev: '开发', review: '代码审查' },
        },
      },
      steps: [
        { id: 'spec', name: 'Write spec' },
        { id: 'tests', name: 'Write tests' },
      ],
    },
    rounds: [
      { id: 'r1', stepId: 'tests', n: 1, state: 'done', startedAt: 1000, endedAt: 61000, asking: false },
      { id: 'r2', stepId: 'tests', n: 2, state: 'done', startedAt: 100000, endedAt: 220000, asking: false },
    ],
    needs: [{ kind: 'review', stepId: 'review', roundId: 'r4' }],
  };

  assert.equal(workflowLocaleName(view, task, 'zh-CN'), '测试先行开发');
  assert.equal(workflowLocaleName(view, task, 'en'), 'Test-first development');
  assert.equal(workflowStepName(view, task.steps[0], 'zh-CN'), '写规格');
  assert.equal(workflowStepName(undefined, task.steps[0], 'zh-CN'), 'Write spec');
  assert.equal(startedTaskSteps(task).map(s => s.id).join(','), 'spec,tests,dev,review');
  assert.equal(computeStepDurationMs(task.steps[1], view), 180000);
  assert.equal(latestStepRound('tests', view).n, 2);
  assert.equal(latestStepNeed('review', view).kind, 'review');
});

test('LiveSessions handles tasks.list, tasks.get, tasks.sessions, task.changed, task.removed and preserves step sessions', () => {
  const wire = new LiveSessions('h1', 'Desk');
  const listTasksReq = wire.listTasks();
  assert.equal(listTasksReq.method, 'tasks.list');

  const wireTask = {
    id: 'task-1',
    projectPath: '/code/harmonyos',
    title: 'Export report',
    workflowId: 'tdd',
    workflowName: 'Test-first development',
    status: 'done',
    steps: [{ id: 'spec', name: 'Write spec', state: 'done', rounds: 2, agentId: 'codex', sessionId: 'step-1', startedAt: 10, endedAt: 20,
      roundSessions: [{ roundId: 'r0', n: 1, sessionId: 'step-0', agentId: 'codex' }, { roundId: 'r1', n: 2, sessionId: 'step-1' }] }],
    needsYou: false,
    error: false,
    running: false,
    agents: ['codex'],
    unread: false,
    createdAt: 10,
    updatedAt: 20,
    from: { sessionId: 'orig-1' },
  };

  const listUpdate = wire.receive({ type: 'response', id: listTasksReq.id, result: [wireTask] });
  assert.equal(listUpdate.tasks.length, 1);
  assert.equal(listUpdate.tasks[0].from.sessionId, 'orig-1');
  assert.deepEqual(listUpdate.tasks[0].steps[0].roundSessions, ['step-0', 'step-1']);

  // Load step sessions
  const stepReq = wire.listTaskSessions('task-1');
  const stepUpdate = wire.receive({
    type: 'response',
    id: stepReq.id,
    result: [{
      id: 'step-1',
      agentId: 'codex',
      projectPath: '/code/harmonyos',
      title: 'Spec step',
      status: 'ready',
      attention: 'none',
      origin: 'task',
      task: { taskId: 'task-1', stepId: 'spec', roundId: 'r1' },
      updatedAt: 20,
      createdAt: 10,
    }],
  });
  assert.equal(stepUpdate.taskSessions.length, 1);
  assert.equal(stepUpdate.sessions.length, 0);

  // Full sessions.list reload must preserve loaded task step sessions
  const sessReq = wire.listSessions();
  const sessUpdate = wire.receive({
    type: 'response',
    id: sessReq.id,
    result: [{
      id: 'orig-1',
      agentId: 'codex',
      projectPath: '/code/harmonyos',
      title: 'Origin',
      status: 'ready',
      attention: 'none',
      origin: 'user',
      lastTurn: { reason: 'cancelled' },
      updatedAt: 30,
      createdAt: 5,
    }],
  });
  assert.equal(sessUpdate.sessions.length, 1);
  assert.equal(sessUpdate.sessions[0].lastTurnReason, 'cancelled');
  assert.equal(sessUpdate.taskSessions.length, 1);
  assert.equal(sessUpdate.taskSessions[0].id, 'step-1');

  // task.changed with full workflow locales + rounds updates both summary and view
  const changed = wire.receive({
    type: 'event',
    event: {
      type: 'task.changed',
      task: {
        ...wireTask,
        workflow: { name: 'TDD', locales: { 'zh-CN': { name: '测试先行开发' } }, steps: [{ id: 'spec', name: 'Write spec' }] },
        rounds: [{ id: 'r1', stepId: 'spec', n: 1, state: 'done', startedAt: 10, endedAt: 50, asking: false }],
        needs: [],
      },
    },
  });
  assert.equal(changed.taskChanged.id, 'task-1');
  assert.equal(changed.taskView.workflow.locales['zh-CN'].name, '测试先行开发');

  // task.removed drops step sessions belonging to that task
  const removed = wire.receive({ type: 'event', event: { type: 'task.removed', taskId: 'task-1' } });
  assert.equal(removed.taskRemovedId, 'task-1');
  assert.equal(removed.taskSessions.length, 0);
});

test('workflow tasks started from No project sessions appear under No project without double-counting', () => {
  const host = {
    id: 'h1',
    name: 'Mac mini',
    platform: 'darwin',
    version: '0.2.0',
    connection: 'direct',
    latencyMs: 10,
    addresses: ['127.0.0.1'],
    activeSessions: 0,
    needsYouCount: 0,
    pairedAt: 1000,
  };
  const projects = [
    { path: '/code/harmonyos', name: 'harmonyos', missing: false, lastOpenedAt: 1000, movable: true, isRepository: true },
  ];
  const scratchPath = '/Users/dev/.kettu/scratch/scratch-2026-12-26-ab12cd';
  const originScratch = mkSession({
    id: 'h1/origin-scratch',
    title: 'Quick question',
    projectName: '',
    projectPath: scratchPath,
    scratch: true,
    updatedAt: 7000,
  });
  const stepSession = mkSession({
    id: 'h1/step-wait',
    origin: 'task',
    projectName: '',
    projectPath: scratchPath,
    scratch: true,
    phase: 'needs_you',
    pendingRequestCount: 1,
    task: { taskId: 'task-scratch', stepId: 'review', roundId: 'r1' },
    updatedAt: 8000,
  });
  const scratchTask = mkTask({
    id: 'task-scratch',
    projectPath: scratchPath,
    projectName: '',
    title: 'Scratch workflow',
    status: 'running',
    needsYou: true,
    running: true,
    steps: [
      { id: 'review', name: 'Review', state: 'needs_you', rounds: 1, agentId: 'codex', sessionId: 'step-wait', startedAt: 100 },
    ],
    from: { sessionId: 'origin-scratch' },
    updatedAt: 8000,
  });
  const regularTask = mkTask({
    id: 'task-regular',
    projectPath: '/code/harmonyos',
    projectName: 'harmonyos',
    title: 'Project workflow',
    from: undefined,
    updatedAt: 5000,
  });

  const groups = buildHomeGroups(
    [originScratch],
    [scratchTask, regularTask],
    [stepSession],
    null,
    { h1: projects },
  );
  assert.equal(groups.totalNeedsYou, 1);
  assert.equal(groups.needsYou.length, 1);
  assert.equal(groups.needsYou[0].kind, 'task');
  assert.equal(groups.needsYou[0].scratch, true);
  assert.equal(groups.recent.length, 2);
  assert.ok(groups.recent.some(n => n.session?.id === originScratch.id && n.scratch));
  assert.equal(groups.recent.find(n => n.task?.id === 'task-regular').scratch, false);

  const allNodes = groups.needsYou.concat(groups.running).concat(groups.recent);
  const rows = buildHomeProjectsForHost(host, projects, allNodes);
  assert.deepEqual(rows.map((r) => r.project?.path ?? ':none'), [':none', '/code/harmonyos']);
  assert.deepEqual(rows[0].nodes.map(n => n.id).sort(), [originScratch.id, 'h1/task/task-scratch']);
  assert.equal(rows[0].line.kind, 'waiting');
  assert.equal(rows[0].line.nodes.length, 1);
  assert.equal(rows[1].nodes.length, 1);
  assert.equal(rows[1].nodes[0].task.id, 'task-regular');

  const snapshot = buildHomeProjectsSnapshot(
    [host],
    { h1: projects },
    allNodes,
    false,
    'flat',
    'custom',
    true,
    [],
  );
  const noProjSnapRow = snapshot.flatItems.find((r) => r.project === undefined);
  assert.ok(noProjSnapRow, 'No project row must appear in HomeProjectsSnapshot');
  assert.deepEqual(noProjSnapRow.nodes.map(n => n.id).sort(), [originScratch.id, 'h1/task/task-scratch']);
  assert.equal(noProjSnapRow.line.kind, 'waiting');
  assert.equal(noProjSnapRow.line.nodes.length, 1);
});

test('scratch workflow task classification follows origin, from, registered project, step, sibling, and path fallback order', () => {
  const registeredInScratchLayout = {
    path: '/Users/dev/Kettu/scratch/registered-app',
    name: 'registered-app',
    folders: ['/Users/dev/.kettu/scratch/secondary-folder'],
    repositories: [{ path: '/Users/dev/repos/scratch-2026-12-26-abcdef', name: 'repo' }],
    missing: false,
    lastOpenedAt: 1000,
    movable: true,
    isRepository: true,
  };
  const archivedRegistered = {
    path: '/Users/dev/.kettu/scratch/archived-proj',
    name: 'archived-proj',
    archivedAt: 500,
    missing: false,
    lastOpenedAt: 400,
    movable: true,
    isRepository: false,
  };
  const projectsByHost = { h1: [registeredInScratchLayout, archivedRegistered] };

  // 1. Archived scratch origin via task.from.sessionId -> scratch: true
  const archivedScratchOrigin = mkSession({
    id: 'h1/arch-scratch',
    projectName: '',
    projectPath: '/custom/unregistered',
    scratch: true,
    archivedAt: 900,
  });
  const fromArchivedScratch = mkTask({
    id: 't-arch-scratch',
    projectPath: '/custom/unregistered',
    from: { sessionId: 'arch-scratch' },
    steps: [],
  });

  // 2. Registered project path (primary, secondary folder, repo, archived project) -> scratch: false
  const registeredPrimary = mkTask({
    id: 't-reg-primary',
    projectPath: '/Users/dev/Kettu/scratch/registered-app/',
    from: undefined,
    steps: [],
  });
  const registeredSecondary = mkTask({
    id: 't-reg-folder',
    projectPath: '/Users/dev/.kettu/scratch/secondary-folder',
    from: undefined,
    steps: [],
  });
  const registeredRepo = mkTask({
    id: 't-reg-repo',
    projectPath: '/Users/dev/repos/scratch-2026-12-26-abcdef',
    from: undefined,
    steps: [],
  });
  const registeredArchived = mkTask({
    id: 't-reg-archived',
    projectPath: '/Users/dev/.kettu/scratch/archived-proj',
    from: undefined,
    steps: [],
  });

  // 3. Step session is scratch -> scratch: true
  const stepScratchSession = mkSession({
    id: 'h1/s-step-scratch',
    origin: 'task',
    projectName: '',
    projectPath: '/tmp/unlisted-step',
    scratch: true,
  });
  const viaStepSession = mkTask({
    id: 't-step-scratch',
    projectPath: '/tmp/unlisted-step',
    from: undefined,
    steps: [{ id: 's1', name: 'Step', state: 'done', rounds: 1, sessionId: 's-step-scratch' }],
  });

  // 4. Sibling scratch session shares projectPath -> scratch: true
  const siblingScratch = mkSession({
    id: 'h1/s-sibling-scratch',
    projectName: '',
    projectPath: '/tmp/shared-scratch-dir',
    scratch: true,
  });
  const viaSiblingPath = mkTask({
    id: 't-sibling-scratch',
    projectPath: '/tmp/shared-scratch-dir/',
    from: undefined,
    steps: [],
  });

  // 5. Path fallback: generated scratch folder, Windows <Kettu>\scratch\..., empty path -> scratch: true
  const viaGeneratedDir = mkTask({
    id: 't-gen-dir',
    projectPath: '/var/folders/scratch-2026-12-26-a1b2c3',
    from: undefined,
    steps: [],
  });
  const viaWindowsScratchDir = mkTask({
    id: 't-win-dir',
    projectPath: 'C:\\Users\\Dev\\AppData\\Roaming\\Yuyu Code\\scratch\\work-1',
    from: undefined,
    steps: [],
  });
  const viaEmptyPath = mkTask({
    id: 't-empty-path',
    projectPath: '',
    from: undefined,
    steps: [],
  });

  // 6. Unregistered non-scratch path -> scratch: false
  const plainUnregistered = mkTask({
    id: 't-plain-other',
    projectPath: '/tmp/regular-dir',
    from: undefined,
    steps: [],
  });

  const groups = buildHomeGroups(
    [archivedScratchOrigin, siblingScratch],
    [
      fromArchivedScratch,
      registeredPrimary,
      registeredSecondary,
      registeredRepo,
      registeredArchived,
      viaStepSession,
      viaSiblingPath,
      viaGeneratedDir,
      viaWindowsScratchDir,
      viaEmptyPath,
      plainUnregistered,
    ],
    [stepScratchSession],
    null,
    projectsByHost,
  );

  const byTaskId = new Map();
  for (const n of groups.needsYou.concat(groups.running).concat(groups.recent)) {
    if (n.kind === 'task') byTaskId.set(n.task.id, n.scratch);
  }

  assert.equal(byTaskId.get('t-arch-scratch'), true);
  assert.equal(byTaskId.get('t-reg-primary'), false);
  assert.equal(byTaskId.get('t-reg-folder'), false);
  assert.equal(byTaskId.get('t-reg-repo'), false);
  assert.equal(byTaskId.get('t-reg-archived'), false);
  assert.equal(byTaskId.get('t-step-scratch'), true);
  assert.equal(byTaskId.get('t-sibling-scratch'), true);
  assert.equal(byTaskId.get('t-gen-dir'), true);
  assert.equal(byTaskId.get('t-win-dir'), true);
  assert.equal(byTaskId.get('t-empty-path'), true);
  assert.equal(byTaskId.get('t-plain-other'), false);
});


test('remote workflow step attaches its subagents and nested sessions under the owning task across hosts', () => {
  const stepSession = {
    id: 'linux/s-remote',
    hostId: 'linux',
    hostName: 'Linux',
    title: 'Deploy step',
    projectName: 'app',
    projectPath: '/srv/app',
    agentId: 'codex',
    agentName: 'Codex',
    model: 'gpt-5',
    effort: 'medium',
    permissionMode: 'default',
    phase: 'running',
    pendingRequestCount: 0,
    contextPercent: 10,
    updatedAt: 200,
    unread: false,
    origin: 'task',
  };
  const remoteSubagent = {
    ...stepSession,
    id: 'linux/sub-1',
    title: 'Inspect pods',
    parentId: 's-remote',
    origin: 'subagent',
    phase: 'needs_you',
    pendingRequestCount: 1,
    updatedAt: 210,
  };
  const nestedUserChild = {
    ...stepSession,
    id: 'linux/kid-1',
    title: 'Follow-up on Linux',
    parentId: 'sub-1',
    origin: 'user',
    phase: 'idle',
    pendingRequestCount: 0,
    updatedAt: 220,
  };
  const task = {
    id: 't-cross',
    hostId: 'mac',
    hostName: 'Mac',
    projectPath: '/Users/me/app',
    projectName: 'app',
    title: 'Ship release',
    workflowId: 'wf-ship',
    workflowName: 'Ship',
    status: 'running',
    running: true,
    needsYou: false,
    unread: false,
    agents: ['codex'],
    createdAt: 100,
    updatedAt: 200,
    steps: [
      { id: 'deploy', name: 'Deploy', state: 'running', rounds: 1, startedAt: 120, sessionId: 'linux/s-remote', roundSessions: ['linux/s-remote'] },
    ],
  };

  for (const filter of [null, 'mac']) {
    const groups = buildHomeGroups([remoteSubagent, nestedUserChild], [task], [stepSession], filter);
    assert.equal(groups.needsYou.length, 1, String(filter));
    const node = groups.needsYou[0];
    assert.equal(node.kind, 'task');
    assert.equal(node.hostId, 'mac');
    assert.equal(node.needsYou, true);
    assert.equal(node.requests, 1);
    const stepChild = node.children.find(c => c.kind === 'step' && c.step?.id === 'deploy');
    assert.ok(stepChild, 'remote step child exists');
    assert.equal(stepChild.session?.id, 'linux/s-remote');
    assert.deepEqual(stepChild.subagents.map(s => s.id), ['linux/sub-1']);
    assert.equal(stepChild.waits, true);
    assert.deepEqual(node.children.filter(c => c.kind === 'session').map(c => c.sessionId), ['linux/kid-1']);
    // The nested child under the remote step must not also appear as a top-level session on linux.
    const allTop = groups.needsYou.concat(groups.running, groups.recent);
    assert.equal(allTop.some(n => n.kind === 'session' && n.id === 'linux/kid-1'), false, String(filter));

    // followTaskState resolves waiting rows on linux even when the subagent summary has a bare id.
    const bareSub = { ...remoteSubagent, id: 'sub-1' };
    const bareNode = {
      ...node,
      children: node.children.map(c => (c.kind === 'step' ? { ...c, subagents: [bareSub] } : c)),
    };
    const waiting = [{ hostId: 'linux', itemId: 'sub-1', isTask: false, waits: true, line: 'Allow kubectl', ask: 'Run kubectl apply' }];
    assert.equal(followTaskState(node, waiting)?.line, 'Run kubectl apply');
    assert.equal(followTaskState(bareNode, waiting)?.line, 'Run kubectl apply');
  }

  // Filtering to the execution host must still hide the remote step's nested child from top-level sessions.
  const linuxOnly = buildHomeGroups([remoteSubagent, nestedUserChild], [task], [stepSession], 'linux');
  assert.deepEqual(linuxOnly.needsYou.concat(linuxOnly.running, linuxOnly.recent), []);
});
