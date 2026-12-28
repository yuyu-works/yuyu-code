import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHomeGroups,
  buildHomeProjectsForHost,
  buildHomeProjectsSnapshot,
  computeStepDurationMs,
  latestStepNeed,
  latestStepRound,
  startedTaskSteps,
  workflowLocaleName,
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
  title: '鸿蒙会话功能与 iOS 逐项对齐',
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

test('buildHomeGroups folds origin conversation and started steps under one workflow task node', () => {
  const origin = mkSession({ id: 'h1/origin-1', title: 'Initial idea', updatedAt: 6000 });
  const standalone = mkSession({ id: 'h1/other-1', title: 'SPlayer Layout Replication', updatedAt: 4000 });
  const stepS1 = mkSession({ id: 'h1/step-s1', origin: 'task', task: { taskId: 'task-1', stepId: 'spec', roundId: 'r1' } });
  const stepChild = mkSession({ id: 'h1/sub-1', parentId: 'step-s1', title: 'Follow-up', createdAt: 700, updatedAt: 700 });
  const task = mkTask();

  const groups = buildHomeGroups([origin, standalone, stepChild], [task], [stepS1], null);
  assert.equal(groups.needsYou.length, 0);
  assert.equal(groups.running.length, 0);
  assert.equal(groups.recent.length, 2);

  // Task comes first because max(task.updatedAt=5000, origin.updatedAt=6000) = 6000 > 4000.
  const taskNode = groups.recent[0];
  assert.equal(taskNode.kind, 'task');
  assert.equal(taskNode.id, 'h1/task/task-1');
  assert.equal(taskNode.opensByItself, false);
  assert.equal(taskNode.updatedAt, 6000);

  // Children: Started here -> spec -> nested sub-1 (level 2) -> tests -> dev -> review (unstarted omitted)
  assert.equal(taskNode.children.length, 6);
  assert.equal(taskNode.children[0].startedHere, true);
  assert.equal(taskNode.children[0].sessionId, 'h1/origin-1');
  assert.equal(taskNode.children[0].placeFirst, true);
  assert.equal(taskNode.children[0].placeLast, false);

  assert.equal(taskNode.children[1].kind, 'step');
  assert.equal(taskNode.children[1].step.id, 'spec');
  assert.equal(taskNode.children[1].sessionId, 'h1/step-s1');
  assert.equal(taskNode.children[1].level, 1);

  assert.equal(taskNode.children[2].kind, 'session');
  assert.equal(taskNode.children[2].sessionId, 'h1/sub-1');
  assert.equal(taskNode.children[2].level, 2);
  assert.equal(taskNode.children[2].placeFirst, true);
  assert.equal(taskNode.children[2].placeLast, true);
  assert.equal(taskNode.children[2].placeOuterLast, false);

  assert.equal(taskNode.children[5].step.id, 'review');
  assert.equal(taskNode.children[5].placeLast, true);

  // Origin conversation was claimed by the task, leaving only standalone as the second top-level node.
  assert.equal(groups.recent[1].kind, 'session');
  assert.equal(groups.recent[1].session.id, 'h1/other-1');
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
    title: '鸿蒙会话功能与 iOS 逐项对齐',
    workflowId: 'tdd',
    workflowName: 'Test-first development',
    status: 'done',
    steps: [{ id: 'spec', name: 'Write spec', state: 'done', rounds: 1, agentId: 'codex', sessionId: 'step-1', startedAt: 10, endedAt: 20 }],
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
  assert.equal(groups.recent.length, 1);
  assert.equal(groups.recent[0].task.id, 'task-regular');
  assert.equal(groups.recent[0].scratch, false);

  const allNodes = groups.needsYou.concat(groups.running).concat(groups.recent);
  const rows = buildHomeProjectsForHost(host, projects, allNodes);
  assert.deepEqual(rows.map((r) => r.project?.path ?? ':none'), [':none', '/code/harmonyos']);
  assert.equal(rows[0].nodes.length, 1);
  assert.equal(rows[0].nodes[0].task.id, 'task-scratch');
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
  assert.equal(noProjSnapRow.nodes.length, 1);
  assert.equal(noProjSnapRow.nodes[0].task.id, 'task-scratch');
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
