import assert from 'node:assert/strict';
import test from 'node:test';
import {
  actionableTaskNeeds,
  AnswerNotShown,
  buildHomeGroups,
  classifyOverviewNode,
  homeNodeAskingSession,
  latestStepNeed,
  parseHeldByUser,
  resolveStepHoldBarState,
  resolveStepHeldByUser,
  resolveTaskDeliveryDisplay,
  taskRingStatesKey,
  WorkflowSources,
} from '../main/ets/index.ts';
import { parseTaskSummary, parseTaskView } from '../../../entry/src/main/ets/state/WorkflowProtocol.ts';
import { buildGlobalNeedItems } from '../../../entry/src/main/ets/state/RequestStore.ts';
import { load } from './ets-page.mjs';

test('a pending step question cannot be answered across a reconnect or a lock cycle', () => {
  const securityLock = { isLocked: false, lockCount: 0 };
  const { SessionDetailPage } = load('pages/SessionDetailPage.ets', {
    AnswerNotShown, securityLock, overviewStrings: () => ({ detailItemChanged: 'changed' }),
  });
  const sessionId = 'h1/s-review';
  const shown = { id: 'entry', question: { requestId: 'ask', questions: [{ text: 'Continue?' }] } };
  const thread = { sessionId, entries: [shown] };
  let connection = 1;
  const page = Object.assign(Object.create(SessionDetailPage.struct.prototype), {
    sessionId, strings: { language: 'en' }, hostForeground: true, linkVisit: 1,
    store: {
      readySession: sessionId, activeThread: thread, overviewResolutionScope: () => 'same pairing',
      isHostConnected: id => id === 'h1', hostConnectionGeneration: () => connection,
    },
  });
  const check = page.threadAnswerCheck(shown);
  check('ask');
  assert.throws(() => check('other'), AnswerNotShown);
  connection++;
  assert.throws(() => check('ask'), AnswerNotShown);
  const reconnected = page.threadAnswerCheck(shown);
  reconnected('ask');
  securityLock.lockCount++;
  assert.throws(() => reconnected('ask'), AnswerNotShown);
  const unlocked = page.threadAnswerCheck(shown);
  unlocked('ask');
  thread.entries = [{ ...shown, question: { requestId: 'ask', questions: [{ text: 'Delete?' }] } }];
  assert.throws(() => unlocked('ask'), AnswerNotShown);
  thread.entries = [{ ...shown, question: { ...shown.question, submitted: true } }];
  assert.throws(() => unlocked('ask'), AnswerNotShown);
});

function wireTask(overrides = {}) {
  return {
    id: 'task-1',
    projectPath: '/code/shop-web',
    title: 'Fix the checkout total',
    workflowId: 'feature-dev',
    workflowName: 'Feature development',
    status: 'running',
    steps: [
      { id: 'plan', name: 'Plan', state: 'done', rounds: 1, sessionId: 's-plan', startedAt: 100, endedAt: 200 },
      { id: 'review', name: 'Review', state: 'waiting', rounds: 1, sessionId: 's-review', startedAt: 300 },
    ],
    at: 2,
    needsYou: false,
    error: false,
    running: false,
    agents: ['claude-code'],
    unread: false,
    createdAt: 100,
    updatedAt: 500,
    from: { sessionId: 's-origin' },
    rounds: [
      { id: 'r1', stepId: 'plan', n: 1, state: 'done', sessionId: 's-plan', queuedAt: 100, startedAt: 100, endedAt: 200, asking: false },
      { id: 'r2', stepId: 'review', n: 1, state: 'working', sessionId: 's-review', queuedAt: 300, startedAt: 300, asking: false },
    ],
    needs: [],
    ...overrides,
  };
}

test('parseHeldByUser and wire parsers decode stopped, talking, unknown fallback, and absent values', () => {
  assert.equal(parseHeldByUser(undefined), undefined);
  assert.equal(parseHeldByUser(null), undefined);
  assert.equal(parseHeldByUser(''), undefined);
  assert.equal(parseHeldByUser('stopped'), 'stopped');
  assert.equal(parseHeldByUser('talking'), 'talking');
  assert.equal(parseHeldByUser('paused_elsewhere'), 'talking');
  assert.equal(parseHeldByUser('future_hold_mode'), 'talking');

  // Omitted field stays undefined (older host compatibility).
  const omitted = parseTaskView(wireTask(), 'h1', 'Mac');
  assert.ok(omitted);
  assert.equal(omitted.summary.steps[1].heldByUser, undefined);
  assert.equal(omitted.fullRounds?.[1].heldByUser, undefined);
  assert.equal(omitted.rounds[1].heldByUser, undefined);

  // Explicit null stays undefined.
  const explicitNull = parseTaskView(wireTask({
    steps: [
      { id: 'plan', name: 'Plan', state: 'done', rounds: 1 },
      { id: 'review', name: 'Review', state: 'waiting', rounds: 1, heldByUser: null },
    ],
    rounds: [
      { id: 'r1', stepId: 'plan', n: 1, state: 'done', queuedAt: 100, asking: false },
      { id: 'r2', stepId: 'review', n: 1, state: 'working', queuedAt: 300, asking: false, heldByUser: null },
    ],
  }), 'h1', 'Mac');
  assert.ok(explicitNull);
  assert.equal(explicitNull.summary.steps[1].heldByUser, undefined);
  assert.equal(explicitNull.fullRounds?.[1].heldByUser, undefined);

  // Stopped, talking, and unknown values decode cleanly on step summary and round view.
  for (const [wireValue, expected] of [
    ['stopped', 'stopped'],
    ['talking', 'talking'],
    ['future_hold_mode', 'talking'],
  ]) {
    const view = parseTaskView(wireTask({
      steps: [
        { id: 'plan', name: 'Plan', state: 'done', rounds: 1 },
        { id: 'review', name: 'Review', state: 'waiting', rounds: 1, sessionId: 's-review', heldByUser: wireValue },
      ],
      rounds: [
        { id: 'r1', stepId: 'plan', n: 1, state: 'done', queuedAt: 100, asking: false },
        { id: 'r2', stepId: 'review', n: 1, state: 'working', sessionId: 's-review', queuedAt: 300, asking: false, heldByUser: wireValue },
      ],
    }), 'h1', 'Mac');
    assert.ok(view, `wireValue=${wireValue}`);
    assert.equal(view.summary.steps[1].heldByUser, expected);
    assert.equal(view.fullRounds?.[1].heldByUser, expected);
    assert.equal(view.rounds[1].heldByUser, expected);

    const summaryOnly = parseTaskSummary(wireTask({
      steps: [
        { id: 'review', name: 'Review', state: 'waiting', rounds: 1, heldByUser: wireValue },
      ],
    }), 'h1', 'Mac');
    assert.equal(summaryOnly?.steps[0].heldByUser, expected);
  }
});

test('resolveStepHoldBarState covers idle hold, active turn hide, workflow stopped, and missing origin', () => {
  // Held and idle -> shown.
  assert.deepEqual(resolveStepHoldBarState({
    taskStatus: 'running',
    heldByUser: 'stopped',
    isSessionRunning: false,
    stepName: 'Review',
    canReturnToOrigin: true,
  }), {
    kind: 'stopped',
    stepName: 'Review',
    canReturnToOrigin: true,
  });

  assert.deepEqual(resolveStepHoldBarState({
    taskStatus: 'running',
    heldByUser: 'talking',
    isSessionRunning: false,
    stepName: 'Review',
    canReturnToOrigin: true,
  }), {
    kind: 'talking',
    stepName: 'Review',
    canReturnToOrigin: true,
  });

  // Held while the step session is running a turn -> hidden until the turn finishes.
  assert.equal(resolveStepHoldBarState({
    taskStatus: 'running',
    heldByUser: 'stopped',
    isSessionRunning: true,
    stepName: 'Review',
    canReturnToOrigin: true,
  }), null);
  assert.equal(resolveStepHoldBarState({
    taskStatus: 'running',
    heldByUser: 'talking',
    isSessionRunning: true,
    stepName: 'Review',
    canReturnToOrigin: true,
  }), null);

  // Workflow stopped -> always shown, even while chatting in the step session.
  assert.deepEqual(resolveStepHoldBarState({
    taskStatus: 'cancelled',
    heldByUser: undefined,
    isSessionRunning: true,
    stepName: 'Review',
    canReturnToOrigin: true,
  }), {
    kind: 'workflow_stopped',
    stepName: 'Review',
    canReturnToOrigin: true,
  });

  // Workflow stopped without an originating conversation -> no return button.
  assert.deepEqual(resolveStepHoldBarState({
    taskStatus: 'cancelled',
    heldByUser: undefined,
    isSessionRunning: false,
    stepName: 'Review',
    canReturnToOrigin: false,
  }), {
    kind: 'workflow_stopped',
    stepName: 'Review',
    canReturnToOrigin: false,
  });

  // Unheld running step or finished workflow -> hidden.
  assert.equal(resolveStepHoldBarState({
    taskStatus: 'running',
    heldByUser: undefined,
    isSessionRunning: false,
    stepName: 'Review',
    canReturnToOrigin: true,
  }), null);
  assert.equal(resolveStepHoldBarState({
    taskStatus: 'done',
    heldByUser: 'stopped',
    isSessionRunning: false,
    stepName: 'Review',
    canReturnToOrigin: true,
  }), null);
});

test('resolveStepHeldByUser reads active round hold and falls back to step summary', () => {
  const heldView = parseTaskView(wireTask({
    steps: [
      { id: 'plan', name: 'Plan', state: 'done', rounds: 1, sessionId: 's-plan' },
      { id: 'review', name: 'Review', state: 'waiting', rounds: 1, sessionId: 's-review', heldByUser: 'stopped' },
    ],
    rounds: [
      { id: 'r1', stepId: 'plan', n: 1, state: 'done', sessionId: 's-plan', queuedAt: 100, asking: false },
      { id: 'r2', stepId: 'review', n: 1, state: 'working', sessionId: 's-review', queuedAt: 300, asking: false, heldByUser: 'talking' },
    ],
  }), 'h1', 'Mac');
  assert.ok(heldView);
  assert.equal(resolveStepHeldByUser(heldView.summary, heldView, 'h1/s-review', 'review', 'r2'), 'talking');
  assert.equal(resolveStepHeldByUser(heldView.summary, undefined, 'h1/s-review', 'review'), 'stopped');

  // Done/stopped rounds are no longer held.
  const stoppedRoundView = parseTaskView(wireTask({
    rounds: [
      { id: 'r2', stepId: 'review', n: 1, state: 'stopped', sessionId: 's-review', queuedAt: 300, asking: false, heldByUser: 'stopped' },
    ],
  }), 'h1', 'Mac');
  assert.ok(stoppedRoundView);
  assert.equal(resolveStepHeldByUser(stoppedRoundView.summary, stoppedRoundView, 'h1/s-review', 'review', 'r2'), undefined);
});

test('actionableTaskNeeds suppresses stuck panels on held steps and all needs on cancelled workflows', () => {
  const stuckReview = { kind: 'stuck', stepId: 'review', roundId: 'r2', reason: 'no_report', detail: null };
  const reviewPlan = { kind: 'review', stepId: 'plan', roundId: 'r1' };

  const unheld = parseTaskView(wireTask({ needs: [stuckReview, reviewPlan] }), 'h1', 'Mac');
  assert.ok(unheld);
  assert.equal(actionableTaskNeeds(unheld).length, 2);

  // Held on the round suppresses its stuck need while keeping sibling needs.
  const roundHeld = parseTaskView(wireTask({
    rounds: [
      { id: 'r1', stepId: 'plan', n: 1, state: 'done', queuedAt: 100, asking: false },
      { id: 'r2', stepId: 'review', n: 1, state: 'working', sessionId: 's-review', queuedAt: 300, asking: false, heldByUser: 'stopped' },
    ],
    needs: [stuckReview, reviewPlan],
  }), 'h1', 'Mac');
  assert.ok(roundHeld);
  assert.deepEqual(actionableTaskNeeds(roundHeld).map((n) => `${n.kind}:${n.stepId}`), ['review:plan']);
  assert.equal(latestStepNeed('review', roundHeld), undefined);

  // Held on the step summary suppresses needs for that step too.
  const stepHeld = parseTaskView(wireTask({
    steps: [
      { id: 'plan', name: 'Plan', state: 'done', rounds: 1 },
      { id: 'review', name: 'Review', state: 'waiting', rounds: 1, heldByUser: 'talking' },
    ],
    needs: [stuckReview, reviewPlan],
  }), 'h1', 'Mac');
  assert.ok(stepHeld);
  assert.deepEqual(actionableTaskNeeds(stepHeld).map((n) => `${n.kind}:${n.stepId}`), ['review:plan']);

  // Cancelled workflow has zero actionable needs.
  const cancelled = parseTaskView(wireTask({
    status: 'cancelled',
    needs: [stuckReview, reviewPlan],
  }), 'h1', 'Mac');
  assert.ok(cancelled);
  assert.deepEqual(actionableTaskNeeds(cancelled), []);
});

test('cancelled workflow never enters Needs you on Home, global needs, or Overview and taskRingStatesKey mutes held steps', () => {
  const cancelledTask = parseTaskSummary(wireTask({
    status: 'cancelled',
    needsYou: true,
    unread: true,
    steps: [
      { id: 'plan', name: 'Plan', state: 'done', rounds: 1, sessionId: 's-plan', startedAt: 100, endedAt: 200 },
      { id: 'review', name: 'Review', state: 'waiting', rounds: 1, sessionId: 's-review', startedAt: 300 },
    ],
  }), 'h1', 'Mac');
  assert.ok(cancelledTask);

  const staleStepSession = {
    id: 'h1/s-review',
    hostId: 'h1',
    hostName: 'Mac',
    title: 'Review',
    projectName: 'shop-web',
    projectPath: '/code/shop-web',
    agentId: 'claude-code',
    agentName: 'Claude Code',
    model: 'opus',
    effort: 'high',
    permissionMode: 'default',
    phase: 'needs_you',
    status: 'awaiting_permission',
    attention: 'permission',
    pendingRequestCount: 1,
    contextPercent: 0,
    updatedAt: 500,
    createdAt: 300,
    unread: false,
    origin: 'task',
    task: { taskId: 'task-1', stepId: 'review', roundId: 'r2' },
  };

  const groups = buildHomeGroups([], [cancelledTask], [staleStepSession], null);
  assert.equal(groups.needsYou.length, 0);
  assert.equal(groups.running.length, 0);
  assert.equal(groups.totalNeedsYou, 0);
  assert.equal(groups.recent.length, 0);
  assert.equal(new WorkflowSources([]).recorded(cancelledTask), true);

  // A stale child still waits while its parent moves from Home to history.
  const active = { ...cancelledTask, status: 'running' };
  const before = buildHomeGroups([], [active], [staleStepSession], null);
  assert.equal(before.needsYou.length, 1);
  assert.equal(homeNodeAskingSession(before.needsYou[0]), staleStepSession);
  const stopped = { ...before.needsYou[0], task: cancelledTask };
  assert.equal(homeNodeAskingSession(stopped), undefined);
  assert.equal(classifyOverviewNode(stopped), undefined);

  const globalNeeds = buildGlobalNeedItems({
    hosts: [{ id: 'h1', name: 'Mac', platform: 'darwin' }],
    hostOnline: () => true,
    sessions: [],
    subSessions: [],
    tasks: [cancelledTask],
    taskSessions: [staleStepSession],
    bots: [],
    botRequests: [],
    botSessions: [],
    pendingAsks: {},
  });
  assert.equal(globalNeeds.length, 0);

  // TaskRing mutes held steps to waiting rather than breathing orange.
  assert.equal(taskRingStatesKey([
    { id: 'plan', name: 'Plan', state: 'done', rounds: 1 },
    { id: 'review', name: 'Review', state: 'running', rounds: 1, heldByUser: 'stopped' },
    { id: 'ship', name: 'Ship', state: 'not_reached', rounds: 0 },
  ]), 'done,waiting,not_reached');
});

test('resolveTaskDeliveryDisplay hides empty cancelled delivery when inline row is shown and preserves all other cases', () => {
  const mkSuggestion = (id, taskId, kind = 'started') => ({
    id,
    sessionId: 'origin-1',
    purpose: 'start',
    source: { kind: 'library', workflowId: 'feature-dev' },
    workflowName: 'Feature development',
    steps: [],
    hash: 'h',
    approves: false,
    task: 'Fix checkout',
    pace: 'balanced',
    agentId: 'claude-code',
    tools: [],
    facts: { runs: 1 },
    answer: kind === 'started' ? { kind: 'started', taskId, items: [] } : { kind },
    createdAt: 100,
  });

  const emptyCancelled = {
    id: 'td-1',
    taskId: 'task-1',
    title: 'Fix checkout',
    status: 'cancelled',
    steps: 3,
    durationMs: 60000,
    deliverables: [],
  };

  // 1. Empty cancelled delivery + matching started suggestion + task still in task list -> hide.
  assert.equal(resolveTaskDeliveryDisplay({
    delivery: emptyCancelled,
    suggestions: [mkSuggestion('wfs-1', 'task-1')],
    liveTaskIds: ['task-1'],
    anchoredSuggestionIds: ['wfs-1'],
  }), 'hide');

  // If the task is no longer in the task list (so the inline row is gone), fall back to stopped_inline.
  assert.equal(resolveTaskDeliveryDisplay({
    delivery: emptyCancelled,
    suggestions: [mkSuggestion('wfs-1', 'task-1')],
    liveTaskIds: [],
    anchoredSuggestionIds: ['wfs-1'],
  }), 'stopped_inline');

  // 2. Empty cancelled delivery with no matching started suggestion -> show with stopped wording/icon.
  assert.equal(resolveTaskDeliveryDisplay({
    delivery: emptyCancelled,
    suggestions: [],
    liveTaskIds: ['task-1'],
    anchoredSuggestionIds: [],
  }), 'stopped_inline');

  // 3. Cancelled delivery with deliverables or written -> always show full card.
  assert.equal(resolveTaskDeliveryDisplay({
    delivery: {
      ...emptyCancelled,
      deliverables: [{ kind: 'pull_request', url: 'https://github.com/example/project/pull/1' }],
    },
    suggestions: [mkSuggestion('wfs-1', 'task-1')],
    liveTaskIds: ['task-1'],
    anchoredSuggestionIds: ['wfs-1'],
  }), 'full_card');

  assert.equal(resolveTaskDeliveryDisplay({
    delivery: {
      ...emptyCancelled,
      written: { agentId: 'claude-code' },
    },
    suggestions: [mkSuggestion('wfs-1', 'task-1')],
    liveTaskIds: ['task-1'],
    anchoredSuggestionIds: ['wfs-1'],
  }), 'full_card');

  // 4. done / dropped are unchanged (full_card) even when a started suggestion exists.
  assert.equal(resolveTaskDeliveryDisplay({
    delivery: { ...emptyCancelled, status: 'done' },
    suggestions: [mkSuggestion('wfs-1', 'task-1')],
    liveTaskIds: ['task-1'],
    anchoredSuggestionIds: ['wfs-1'],
  }), 'full_card');

  assert.equal(resolveTaskDeliveryDisplay({
    delivery: { ...emptyCancelled, status: 'dropped' },
    suggestions: [mkSuggestion('wfs-1', 'task-1')],
    liveTaskIds: ['task-1'],
    anchoredSuggestionIds: ['wfs-1'],
  }), 'full_card');
});
