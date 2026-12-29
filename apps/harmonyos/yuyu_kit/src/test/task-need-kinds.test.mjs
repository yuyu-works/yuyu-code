import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildHomeGroups,
  followTaskState,
  hasOwnBlockingTaskNeed,
} from '../main/ets/index.ts';
import { buildGlobalNeedItems } from '../../../entry/src/main/ets/state/RequestStore.ts';
import { parseTaskSummary } from '../../../entry/src/main/ets/state/WorkflowProtocol.ts';

function mkStepSession(id, waiting, extra = {}) {
  return {
    id: `h1/${id}`,
    hostId: 'h1',
    hostName: 'Studio',
    title: `Step ${id}`,
    projectName: 'app',
    projectPath: '/work/app',
    agentId: 'claude-code',
    agentName: 'Claude Code',
    model: 'sonnet',
    effort: 'medium',
    permissionMode: 'default',
    phase: waiting ? 'needs_you' : 'running',
    status: waiting ? 'awaiting_permission' : 'running',
    attention: waiting ? 'permission' : 'none',
    pendingRequestCount: waiting ? 1 : 0,
    contextPercent: 0,
    updatedAt: 2000,
    createdAt: 1000,
    unread: false,
    origin: 'task',
    ...extra,
  };
}

function mkStep(id, extra = {}) {
  return {
    id,
    name: id,
    state: 'needs_you',
    rounds: 1,
    agentId: 'claude-code',
    sessionId: `s-${id}`,
    startedAt: 1000,
    ...extra,
  };
}

function mkTask(extra = {}) {
  return {
    id: 'task-1',
    hostId: 'h1',
    hostName: 'Studio',
    projectPath: '/work/app',
    projectName: 'app',
    title: 'Ship feature',
    workflowId: 'wf-1',
    workflowName: 'Feature flow',
    status: 'running',
    steps: [mkStep('build')],
    at: 1,
    needsYou: true,
    error: false,
    running: false,
    agents: ['claude-code'],
    unread: false,
    createdAt: 1000,
    updatedAt: 2000,
    ...extra,
  };
}

function globalNeeds(tasks, taskSessions, subSessions = []) {
  return buildGlobalNeedItems({
    hosts: [{ id: 'h1', name: 'Studio', platform: 'darwin' }],
    hostOnline: () => true,
    sessions: [],
    subSessions,
    tasks,
    taskSessions,
    bots: [],
    botRequests: [],
    botSessions: [],
    pendingAsks: {},
  });
}

test('parseTaskSummary decodes needKinds and leaves it undefined when absent', () => {
  const withKinds = parseTaskSummary({
    id: 't1',
    projectPath: '/work/app',
    title: 'Ship',
    workflowId: 'wf',
    workflowName: 'Flow',
    status: 'running',
    steps: [],
    needsYou: true,
    needKinds: ['asking', 'review'],
    error: false,
    running: false,
    agents: [],
    unread: false,
    createdAt: 1000,
    updatedAt: 2000,
  }, 'h1', 'Studio');
  assert.deepEqual(withKinds?.needKinds, ['asking', 'review']);

  const legacy = parseTaskSummary({
    id: 't2',
    projectPath: '/work/app',
    title: 'Ship',
    workflowId: 'wf',
    workflowName: 'Flow',
    status: 'running',
    steps: [],
    needsYou: true,
    error: false,
    running: false,
    agents: [],
    unread: false,
    createdAt: 1000,
    updatedAt: 2000,
  }, 'h1', 'Studio');
  assert.equal(legacy?.needKinds, undefined);
});

test('asking-only task with loaded waiting step session is listed and counted once', () => {
  const sBuild = mkStepSession('s-build', true);
  const task = mkTask({ needKinds: ['asking'], steps: [mkStep('build')] });

  const groups = buildHomeGroups([], [task], [sBuild], null);
  assert.equal(groups.needsYou.length, 1);
  assert.equal(groups.needsYou[0].ownWaits, false);
  assert.equal(groups.needsYou[0].needsYou, true);
  assert.equal(groups.needsYou[0].requests, 1);
  assert.equal(groups.totalNeedsYou, 1);

  const items = globalNeeds([task], [sBuild]);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'session');
  assert.equal(items[0].sessionId, 'h1/s-build');
  assert.equal(items.length, groups.totalNeedsYou);
});

test('asking combined with review keeps both task row and step session row with matching counts', () => {
  const sDesign = mkStepSession('s-design', false);
  const sBuild = mkStepSession('s-build', true);
  const task = mkTask({
    needKinds: ['asking', 'review'],
    steps: [mkStep('design'), mkStep('build')],
  });

  const groups = buildHomeGroups([], [task], [sDesign, sBuild], null);
  assert.equal(groups.needsYou.length, 1);
  assert.equal(groups.needsYou[0].ownWaits, true);
  assert.equal(groups.needsYou[0].requests, 2);
  assert.equal(groups.totalNeedsYou, 2);

  const items = globalNeeds([task], [sDesign, sBuild]);
  assert.equal(items.length, 2);
  assert.ok(items.some((i) => i.kind === 'task'));
  assert.ok(items.some((i) => i.kind === 'session' && i.sessionId === 'h1/s-build'));
  assert.equal(items.length, groups.totalNeedsYou);
});

test('question, review, person, blocked, stuck, and unknown needKinds keep the task row', () => {
  for (const kind of ['question', 'review', 'person', 'blocked', 'stuck', 'future_kind']) {
    const sBuild = mkStepSession('s-build', false);
    const task = mkTask({ needKinds: [kind], steps: [mkStep('build')] });

    const groups = buildHomeGroups([], [task], [sBuild], null);
    assert.equal(groups.needsYou.length, 1, `kind=${kind}`);
    assert.equal(groups.needsYou[0].ownWaits, true, `kind=${kind}`);
    assert.equal(groups.needsYou[0].requests, 1, `kind=${kind}`);
    assert.equal(groups.totalNeedsYou, 1, `kind=${kind}`);

    const items = globalNeeds([task], [sBuild]);
    assert.equal(items.length, 1, `kind=${kind}`);
    assert.equal(items[0].kind, 'task', `kind=${kind}`);
  }
});

test('asking-only task stays visible when step session is not loaded, and clears when loaded idle', () => {
  const task = mkTask({ needKinds: ['asking'], steps: [mkStep('build')] });

  const unloadedGroups = buildHomeGroups([], [task], [], null);
  assert.equal(unloadedGroups.needsYou.length, 1);
  assert.equal(unloadedGroups.needsYou[0].ownWaits, true);
  assert.equal(unloadedGroups.needsYou[0].requests, 1);
  assert.equal(unloadedGroups.totalNeedsYou, 1);
  const unloadedItems = globalNeeds([task], []);
  assert.equal(unloadedItems.length, 1);
  assert.equal(unloadedItems[0].kind, 'task');

  const idleSession = mkStepSession('s-build', false);
  const idleGroups = buildHomeGroups([], [task], [idleSession], null);
  assert.equal(idleGroups.needsYou.length, 0);
  assert.equal(idleGroups.totalNeedsYou, 0);
  assert.equal(globalNeeds([task], [idleSession]).length, 0);
});

test('asking-only task with waiting step subagent is listed and counted once', () => {
  const idleStep = mkStepSession('s-build', false);
  const waitingSub = mkStepSession('s-sub', true, {
    origin: 'subagent',
    parentId: 's-build',
  });
  const task = mkTask({ needKinds: ['asking'], steps: [mkStep('build')] });

  const groups = buildHomeGroups([waitingSub], [task], [idleStep], null);
  assert.equal(groups.needsYou.length, 1);
  assert.equal(groups.needsYou[0].ownWaits, false);
  assert.equal(groups.needsYou[0].needsYou, true);
  assert.equal(groups.needsYou[0].requests, 1);
  assert.equal(groups.totalNeedsYou, 1);

  const follow = followTaskState(groups.needsYou[0], [{
    hostId: 'h1', itemId: 's-sub', isTask: false, waits: true, line: 'Subagent', ask: 'Run tests',
  }]);
  assert.equal(follow.line, 'Run tests');
  assert.equal(follow.count, 1);
  const items = globalNeeds([task], [idleStep], [waitingSub]);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'session');
  assert.equal(items[0].sessionId, 'h1/s-sub');
  assert.equal(items.length, groups.totalNeedsYou);
});

test('legacy host without needKinds omits task while step session waits and keeps it otherwise', () => {
  const task = mkTask({ steps: [mkStep('build')] });

  const waiting = mkStepSession('s-build', true);
  const waitingGroups = buildHomeGroups([], [task], [waiting], null);
  assert.equal(waitingGroups.needsYou.length, 1);
  assert.equal(waitingGroups.needsYou[0].ownWaits, false);
  assert.equal(waitingGroups.needsYou[0].requests, 1);
  assert.equal(waitingGroups.totalNeedsYou, 1);
  const waitingItems = globalNeeds([task], [waiting]);
  assert.equal(waitingItems.length, 1);
  assert.equal(waitingItems[0].kind, 'session');

  const idle = mkStepSession('s-build', false);
  const idleGroups = buildHomeGroups([], [task], [idle], null);
  assert.equal(idleGroups.needsYou.length, 1);
  assert.equal(idleGroups.needsYou[0].ownWaits, true);
  assert.equal(idleGroups.needsYou[0].requests, 1);
  assert.equal(idleGroups.totalNeedsYou, 1);
  const idleItems = globalNeeds([task], [idle]);
  assert.equal(idleItems.length, 1);
  assert.equal(idleItems[0].kind, 'task');
});

test('hasOwnBlockingTaskNeed covers direct unit cases and single-step combined needs', () => {
  const asking = mkTask({ needKinds: ['asking'] });
  assert.equal(hasOwnBlockingTaskNeed(asking, true, false), false);
  assert.equal(hasOwnBlockingTaskNeed(asking, true, true), false);
  assert.equal(hasOwnBlockingTaskNeed(asking, false, false), false);
  assert.equal(hasOwnBlockingTaskNeed(asking, false, true), true);
  assert.equal(hasOwnBlockingTaskNeed(asking, false), true);

  for (const kinds of [undefined, [], ['  ']]) {
    const legacy = mkTask({ needKinds: kinds });
    assert.equal(hasOwnBlockingTaskNeed(legacy, true), false);
    assert.equal(hasOwnBlockingTaskNeed(legacy, false), true);
  }

  assert.equal(hasOwnBlockingTaskNeed(mkTask({ needKinds: ['review'], needsYou: false }), false), false);
  assert.equal(hasOwnBlockingTaskNeed(mkTask({ needKinds: ['review'], status: 'done' }), false), false);
  assert.equal(hasOwnBlockingTaskNeed(mkTask({ needKinds: ['review'], archivedAt: 100 }), false), false);

  // Single step carrying both asking and review lists and counts 2 (task + waiting step session).
  const sBuild = mkStepSession('s-build', true);
  const combinedSingleStep = mkTask({ needKinds: ['asking', 'review'], steps: [mkStep('build')] });
  const groups = buildHomeGroups([], [combinedSingleStep], [sBuild], null);
  const items = globalNeeds([combinedSingleStep], [sBuild]);
  assert.equal(groups.needsYou[0].ownWaits, true);
  assert.equal(groups.needsYou[0].requests, 2);
  assert.equal(groups.totalNeedsYou, 2);
  assert.equal(items.length, 2);
});

test('followedWorkflowWaitingForHumanInputTransitionsToNeedsYou', () => {
  const task = mkTask({ needKinds: ['review'], steps: [
    mkStep('build', { state: 'done' }), mkStep('review', { name: 'Review', sessionId: undefined }),
  ] });
  const node = buildHomeGroups([], [task], [], null).needsYou[0];
  const waiting = { hostId: 'h1', itemId: task.id, isTask: true, waits: true, line: 'Review is waiting for you' };
  for (const rows of [[waiting], []]) {
    const state = followTaskState(node, rows);
    assert.equal(state.phase, 'needs_you');
    assert.equal(state.line, waiting.line);
    assert.equal(state.count, 1);
    assert.equal(state.since, undefined);
    assert.deepEqual(state.steps, ['done', 'needs_you']);
  }
});

test('followedWorkflowWithStepSessionPermissionTransitionsToNeedsYou', () => {
  const task = mkTask({ needKinds: ['asking'], steps: [mkStep('build', { name: 'Build' })] });
  const node = buildHomeGroups([], [task], [mkStepSession('s-build', true)], null).needsYou[0];
  const row = { hostId: 'h1', itemId: 's-build', isTask: false, waits: true, line: 'swift test', ask: 'Run tests' };
  const state = followTaskState(node, [row]);
  assert.equal(state.phase, 'needs_you');
  assert.equal(state.line, row.ask);
  assert.equal(state.since, undefined);
  assert.equal(followTaskState(node, []).line, 'Build is waiting for you');
  assert.equal(followTaskState(node, [{ ...row, hostId: 'other' }]).line, 'Build is waiting for you');
});

test('followedWorkflowTransitionsBetweenWorkingAndRestingAndIgnoresStaleWaitingRow', () => {
  const task = mkTask({ running: true, needsYou: false, steps: [mkStep('build', { name: 'Build', state: 'running' })] });
  const stale = [{ hostId: 'h1', itemId: task.id, isTask: true, waits: true, line: 'Outdated' }];
  const state = followTaskState(buildHomeGroups([], [task], [], null).running[0], stale);
  assert.equal(state.phase, 'working');
  assert.equal(state.line, 'Build');
  assert.equal(state.since, 1000);
  assert.deepEqual(state.steps, ['running']);
  const done = { ...task, status: 'done', running: false, steps: [mkStep('build', { state: 'done' })] };
  const rest = followTaskState(buildHomeGroups([], [done], [], null).recent[0], stale);
  assert.equal(rest.phase, 'resting');
  assert.equal(rest.since, undefined);
  assert.deepEqual(rest.steps, ['done']);
});
