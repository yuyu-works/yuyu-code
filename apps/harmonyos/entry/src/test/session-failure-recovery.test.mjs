import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canRetrySession,
  ConversationRows,
  formatNoticeCopyText,
  hasPausedQueuedMessages,
  hostPreservesPausedQueueOnRetry,
  isQuotaTurnLimit,
  isRetryBlockedByLegacyPausedQueue,
  isShortRateLimitFailure,
  isTransientRateLimitText,
  isWorktreeGone,
  isWorktreeUnreadable,
  MIN_HOST_VERSION_PAUSED_QUEUE_RETRY,
  NOTICE_CAUSES,
  resolveBackupRetryExecution,
  resolveBotWorkFailure,
  resolveNoticeCardActionsMap,
  resolveNoticePresentation,
  resolvePlainRetryExecution,
  resolveSwitchAgentExecution,
  resolveSwitchAgentTargets,
  resolveWorktreeGoneBarState,
} from '@yuyu/kit';
import { openApp } from './app-store.mjs';
import * as kit from '@yuyu/kit';
import { all, controls, load } from '../../../yuyu_kit/src/test/ets-page.mjs';
import { LiveSessions } from '../main/ets/state/LiveSessions.ts';
import {
  isBackupAccountAvailable,
  resolveComposerTightestLimit,
  resolveSessionLimitNotice,
} from '../main/ets/state/SessionLimitRecovery.ts';
import { UsageLimitsFeed } from '../main/ets/state/UsageLimitsFeed.ts';
import {
  legacyPausedQueueRetryBlockedText,
  noticeContinuePromptText,
  noticeRetryWithBackupText,
  rateLimitWindowNameText,
  switchAgentLegacyQueueFootText,
  worktreeGoneCannotContinueText,
  worktreeGoneCanRetryText,
} from '../main/ets/yuyu/YuyuSessionRecoveryText.ts';
import * as sessionRecoveryText from '../main/ets/yuyu/YuyuSessionRecoveryText.ts';
import * as serverCopy from '../main/ets/yuyu/YuyuServerCopy.ts';

const NOW = Date.UTC(2026, 11, 21, 10, 0, 0);
const HOUR = 60 * 60_000;

function makeWire(hostId = 'h1', hostName = 'Work Mac') {
  const wire = new LiveSessions(hostId, hostName);
  wire.identify(hostName, 'dev-harmony', false);
  return wire;
}

function sendAndReceive(wire, request, result) {
  return wire.receive({ type: 'response', id: request.id, ok: true, result });
}

function openSessionFromWire(wire, { summary, session, entries = [], older = null }) {
  const listReq = wire.listSessions();
  const listUpdate = sendAndReceive(wire, listReq, [summary]);
  const [watchReq, openReq] = wire.openSession(summary.id);
  sendAndReceive(wire, watchReq, null);
  const snapUpdate = sendAndReceive(wire, openReq, {
    session: {
      id: summary.id,
      agentId: summary.agentId,
      projectPath: summary.projectPath,
      status: summary.status,
      origin: summary.origin ?? 'user',
      queue: [],
      queuePaused: false,
      config: [],
      ...session,
    },
    entries,
    seq: 1,
    older,
  });
  return {
    listUpdate,
    summary: snapUpdate.summary,
    thread: snapUpdate.thread,
  };
}

function listAgentsFromWire(wire, rawAgents) {
  const req = wire.listAgents();
  return sendAndReceive(wire, req, rawAgents);
}

test('#792: quota pool exhaustion without live reading or reset time shows quota card, whose agent switch waits for the next message and keeps the paused queue', () => {
  const wire = makeWire();
  const agentsUpdate = listAgentsFromWire(wire, [
    { id: 'antigravity', name: 'Antigravity', state: 'ready', registered: true, package: { installed: true } },
    { id: 'codex', name: 'Codex', state: 'ready', registered: true, package: { installed: true } },
    { id: 'claude-code', name: 'Claude Code', state: 'ready', registered: true, signIn: 'required', package: { installed: true } },
    { id: 'gemini', name: 'Gemini', state: 'ready', registered: true, disabled: true, package: { installed: true } },
    {
      id: 'pi',
      name: 'Pi',
      state: 'ready',
      registered: true,
      cli: { command: 'pi', installed: { path: '/bin/pi', problem: { kind: 'too-old' } } },
    },
  ]);

  const { summary, thread } = openSessionFromWire(wire, {
    summary: {
      id: 's-quota',
      agentId: 'antigravity',
      projectPath: '/repo',
      status: 'ready',
      origin: 'user',
      model: 'gemini-4-neon',
      attention: 'error',
      updatedAt: NOW,
      lastTurn: {
        reason: 'limit',
        endedAt: NOW - 10_000,
        error: 'Quota pool exhausted. Contact your administrator to enable overages.',
        limit: {
          window: 'quota',
          label: 'Quota',
          account: 'Google Antigravity',
          resetsAt: null,
        },
      },
    },
    session: {
      queuePaused: true,
      queue: [
        { id: 'q-1', content: [{ type: 'text', text: 'Wait for my approval before deploying' }] },
      ],
    },
    entries: [
      { id: 'u-1', kind: 'user', createdAt: NOW - 20_000, content: [{ type: 'text', text: 'Fix tests' }] },
      {
        id: 'n-1',
        kind: 'notice',
        createdAt: NOW - 10_000,
        severity: 'error',
        cause: 'turn_failed',
        title: 'This turn failed',
        description: 'Quota pool exhausted. Contact your administrator to enable overages.',
      },
    ],
  });

  // Wire decoded notice fields and limit stop cleanly.
  assert.equal(thread.entries[1].noticeCause, NOTICE_CAUSES.TURN_FAILED);
  assert.equal(thread.entries[1].noticeTitle, 'This turn failed');
  assert.equal(thread.entries[1].noticeDescription, 'Quota pool exhausted. Contact your administrator to enable overages.');
  assert.equal(thread.queuePaused, true);
  assert.equal(thread.queuedMessages.length, 1);
  assert.equal(summary.lastTurn?.reason, 'limit');
  assert.equal(summary.lastTurn?.limit?.window, 'quota');
  assert.equal(summary.lastTurn?.limit?.resetsAt, undefined);

  // Even with zero live usage readings and no reset time, the quota card resolves.
  const limitNotice = resolveSessionLimitNotice({
    hosts: [],
    summary,
    thread,
    online: true,
    hasPendingSwitch: false,
    effectiveProvider: null,
    now: NOW,
  });
  assert.ok(limitNotice);
  assert.equal(limitNotice.source, 'last_turn');
  assert.equal(limitNotice.limit.window, 'quota');
  assert.equal(limitNotice.limit.resetsAt, null);
  assert.equal(limitNotice.account, 'Google Antigravity');
  assert.equal(rateLimitWindowNameText('en', limitNotice.limit.window, limitNotice.limit.label), 'Usage');
  assert.equal(rateLimitWindowNameText('zh-CN', limitNotice.limit.window, limitNotice.limit.label), '用量');

  // Composer limit pill also sees the reached quota window.
  const tightest = resolveComposerTightestLimit({
    hosts: [],
    summary,
    thread,
    online: true,
    hasPendingSwitch: false,
    effectiveProvider: null,
    now: NOW,
  });
  assert.equal(tightest?.reached, true);

  // Only usable alternative agents appear (codex ok; claude-code needs sign-in, gemini disabled, pi too-old).
  const choices = resolveSwitchAgentTargets({
    summary,
    currentAgentId: 'antigravity',
    allAgents: agentsUpdate.allAgents ?? [],
    liveAgents: agentsUpdate.agents ?? [],
    agentOptions: [
      {
        agentId: 'codex',
        config: [{ id: 'model', category: 'model', name: 'Model', value: 'gpt-5.4', choices: [] }],
        remembered: { model: 'gpt-5.4' },
      },
    ],
    providers: [],
    agentProviders: {},
    language: 'zh-CN',
  });
  assert.deepEqual(choices.targets.map((t) => t.agentId), ['codex']);

  // Picking Codex on the quota card only stages it for the next message: the failed turn is not
  // retried and the queue is not resumed, although the page has a turn to retry at hand.
  assert.deepEqual(
    resolveSwitchAgentExecution({
      source: 'limit_card',
      selectedAgentId: 'codex',
      choices,
      entries: thread.entries,
      hasOlder: false,
      status: thread.status,
      origin: summary.origin,
      summary,
      activeAgentId: 'antigravity',
      heldOutside: false,
      online: true,
      queuePaused: thread.queuePaused,
      queuedCount: thread.queuedMessages.length,
      hostVersion: '0.2.5',
    }),
    { kind: 'stage', agentId: 'codex' },
  );

  // User later explicitly taps Resume in the paused queue bar -> sends sessions.resumeQueue.
  const resumeReq = wire.sessionAction('resumeQueue', summary.id);
  assert.equal(resumeReq.method, 'sessions.resumeQueue');
  assert.deepEqual(resumeReq.params, { sessionId: 's-quota' });
});

test('a second tap is ignored while a retry is pending on the session page', async () => {
  const { SessionDetailPage } = load('pages/SessionDetailPage.ets', { resolvePlainRetryExecution });
  const page = Object.create(SessionDetailPage.struct.prototype);
  const sent = [];
  const failure = { noticeId: 'n', turnId: 'turn-a' };
  const pending = Promise.withResolvers();
  page.sessionId = 'h1/s';
  page.store = {
    activeThread: { queuePaused: false, queuedMessages: [] },
    retrySessionTurn: (...args) => { sent.push(args); return pending.promise; },
  };
  const one = page.handleRetryNotice(failure);
  const two = page.handleRetryNotice(failure);
  pending.resolve(false);
  await Promise.all([one, two]);
  assert.deepEqual(sent, [['h1/s', undefined, failure]]);
  assert.equal(page.noticeActionBusy, false);
});

for (const scenario of ['empty', 'wakeup', 'dismissed', 'replaced', 'new failure', 'ordinary failure']) {
  test(`limit backup retry with ${scenario}`, async () => {
    const notice = {
      kind: 'notice', id: 'n', severity: 'error', title: 'Stopped',
      cause: scenario === 'wakeup' ? undefined : 'turn_failed',
      dismissed: scenario === 'dismissed', retryTurnId: 'first',
    };
    const entries = [{ kind: 'user', id: 'q', content: [{ type: 'text', text: 'Question' }] }];
    if (scenario !== 'empty' && scenario !== 'ordinary failure') entries.push(notice);
    const { summary, thread } = openSessionFromWire(makeWire(), {
      summary: {
        id: 's', agentId: 'codex', projectPath: '/repo', status: 'ready', updatedAt: NOW,
        supportsTargetedRetry: true,
        lastTurn: { reason: scenario === 'ordinary failure' ? 'failed' : 'limit', endedAt: NOW },
      },
      entries,
    });
    const { store, calls, answers } = openApp();
    const current = store.qualifySession('h1', summary);
    store.sessions = [current];
    store.activeSessionId = store.readySession = current.id;
    store.activeSummary = current;
    store.activeThread = { ...thread, sessionId: current.id };
    store.loadSession = async () => {};
    answers['sessions.retry'] = { result: 'started' };
    const { SessionDetailPage } = load('pages/SessionDetailPage.ets', {
      resolveBackupRetryExecution, resolveNoticeCardActionsMap,
    });
    const page = Object.create(SessionDetailPage.struct.prototype);
    page.store = store;
    page.sessionId = current.id;
    page.strings = { language: 'en' };
    page.activeHostVersion = () => 'dev';
    page.resolvedAgentId = () => 'codex';
    const clicked = page.currentFailure();
    const replaced = scenario === 'replaced' || scenario === 'new failure';
    if (replaced) {
      assert.deepEqual(clicked, { noticeId: 'n', turnId: 'first' });
      store.activeThread.entries.at(-1).retryTurnId = 'second';
      if (scenario === 'new failure') {
        store.activeSummary = { ...current, lastTurn: { reason: 'failed', endedAt: NOW + 1 } };
      }
    } else {
      assert.equal(clicked, undefined);
    }
    await page.handleRetryWithBackup({ agentId: 'backup', options: {} }, clicked);
    const sent = calls.filter(call => call.method === 'sessions.retry');
    if (replaced || scenario === 'ordinary failure') {
      assert.equal(sent.length, 0);
    } else {
      assert.equal(sent.length, 1);
      assert.equal(sent[0].params.switchAgent.agentId, 'backup');
      assert.equal('failure' in sent[0].params, false);
    }
  });
}

test('a retry after a late plan keeps the displayed failure through a switch and refreshes a stale card', async () => {
  const wire = makeWire();
  const { summary, thread } = openSessionFromWire(wire, {
    summary: {
      id: 's', agentId: 'codex', projectPath: '/repo', status: 'ready', updatedAt: NOW,
      supportsTargetedRetry: true, lastTurn: { reason: 'failed', endedAt: NOW },
    },
    entries: [
      { kind: 'user', id: 'q', content: [{ type: 'text', text: 'Question A' }] },
      { kind: 'notice', id: 'n', cause: 'turn_failed', retryTurnId: 'turn-a', severity: 'error', title: 'Failed' },
      { kind: 'plan', id: 'p', items: [] },
    ],
  });
  const actions = resolveNoticeCardActionsMap({
    entries: thread.entries, hasOlder: false, status: thread.status, origin: summary.origin, online: true, summary,
  });
  assert.equal(actions.n?.primaryAction, 'retry');
  const failure = actions.n.failure;
  assert.deepEqual(failure, { noticeId: 'n', turnId: 'turn-a' });
  const { store, calls, answers } = openApp();
  const current = store.qualifySession('h1', summary);
  store.sessions = [current];
  store.activeSessionId = store.readySession = current.id;
  store.activeSummary = current;
  store.activeThread = { ...thread, sessionId: current.id };
  const refreshed = [];
  store.loadSession = async id => { refreshed.push(id); };
  answers['sessions.retry'] = { result: 'skipped' };
  for (const agent of [undefined, { agentId: 'backup' }]) {
    assert.equal(await store.retrySessionTurn(current.id, agent, failure), false);
    const sent = calls.at(-1);
    assert.equal(sent.method, 'sessions.retry');
    assert.deepEqual(sent.params.failure, { noticeId: 'n', turnId: 'turn-a' });
    assert.deepEqual(sent.params.switchAgent, agent);
  }
  assert.deepEqual(refreshed, [current.id, current.id]);
  assert.equal(store.threadError, null);
  store.activeSummary = { ...current, supportsTargetedRetry: undefined };
  answers['sessions.retry'] = {};
  assert.equal(await store.retrySessionTurn(current.id), true);
  assert.deepEqual(calls.at(-1).params, { sessionId: 's' });
});

test('#399: account or model failure notice offers Switch agent on the marked notice only and retries via sessions.retry', () => {
  const wire = makeWire();
  const agentsUpdate = listAgentsFromWire(wire, [
    { id: 'antigravity', name: 'Antigravity', state: 'ready', registered: true, package: { installed: true } },
    { id: 'codex', name: 'Codex', state: 'ready', registered: true, package: { installed: true } },
  ]);

  const { summary, thread } = openSessionFromWire(wire, {
    summary: {
      id: 's-model-err',
      agentId: 'antigravity',
      projectPath: '/repo',
      status: 'ready',
      origin: 'user',
      attention: 'error',
      updatedAt: NOW,
      lastTurn: {
        reason: 'failed',
        endedAt: NOW - 5_000,
        error: 'API Error: 403 MODEL_NOT_ALLOWED',
        switchAgentNoticeId: 'n-2',
      },
    },
    session: {
      queuePaused: true,
      queue: [{ id: 'q-1', content: [{ type: 'text', text: 'Next step after fix' }] }],
    },
    entries: [
      { id: 'u-1', kind: 'user', createdAt: NOW - 30_000, content: [{ type: 'text', text: 'First' }] },
      {
        id: 'n-1',
        kind: 'notice',
        createdAt: NOW - 25_000,
        severity: 'error',
        cause: 'turn_failed',
        title: 'This turn failed',
        description: 'Earlier error',
      },
      { id: 'u-2', kind: 'user', createdAt: NOW - 15_000, content: [{ type: 'text', text: 'Second' }] },
      {
        id: 'n-2',
        kind: 'notice',
        createdAt: NOW - 5_000,
        severity: 'error',
        cause: 'turn_failed',
        title: 'This turn failed',
        description: 'API Error: 403 MODEL_NOT_ALLOWED',
      },
    ],
  });

  assert.equal(summary.lastTurn?.switchAgentNoticeId, 'n-2');

  const actionsMap = resolveNoticeCardActionsMap({
    entries: thread.entries,
    hasOlder: false,
    status: thread.status,
    origin: summary.origin,
    online: true,
    summary,
    activeAgentId: 'antigravity',
  });
  assert.deepEqual(Object.keys(actionsMap), ['n-2']);
  assert.equal(actionsMap['n-2'].primaryAction, 'retry');
  assert.equal(actionsMap['n-2'].allowAgentSwitch, true);
  assert.equal(actionsMap['n-2'].showCopyDetails, true);

  // Copy details includes title + description and never leaks raw protocol cause.
  const copied = formatNoticeCopyText(thread.entries[3], 'en');
  assert.equal(copied, 'This turn failed\nAPI Error: 403 MODEL_NOT_ALLOWED');
  assert.equal(copied.includes('turn_failed'), false);

  // Mismatched switchAgentNoticeId, limit reason, or non-turn_failed cause does not allow inline switch on user notice.
  const mismatched = resolveNoticeCardActionsMap({
    entries: thread.entries,
    hasOlder: false,
    status: thread.status,
    origin: summary.origin,
    online: true,
    summary: { ...summary, lastTurn: { reason: 'failed', endedAt: NOW, switchAgentNoticeId: 'n-1' } },
    activeAgentId: 'antigravity',
  });
  assert.equal(mismatched['n-2'].allowAgentSwitch, false);

  const asLimit = resolveNoticeCardActionsMap({
    entries: thread.entries,
    hasOlder: false,
    status: thread.status,
    origin: summary.origin,
    online: true,
    summary: { ...summary, lastTurn: { reason: 'limit', endedAt: NOW, switchAgentNoticeId: 'n-2' } },
    activeAgentId: 'antigravity',
  });
  assert.equal(asLimit['n-2'].allowAgentSwitch, false);

  // Switching agent from the notice retries immediately via sessions.retry, keeping paused queue intact.
  const choices = resolveSwitchAgentTargets({
    summary,
    currentAgentId: 'antigravity',
    allAgents: agentsUpdate.allAgents ?? [],
    liveAgents: agentsUpdate.agents ?? [],
    agentOptions: [],
    providers: [],
    agentProviders: {},
    language: 'en',
  });
  const execution = resolveSwitchAgentExecution({
    source: 'notice_card',
    selectedAgentId: 'codex',
    choices,
    queuePaused: thread.queuePaused,
    queuedCount: thread.queuedMessages.length,
    hostVersion: '0.2.5',
  });
  assert.equal(execution?.kind, 'retry');
  const req = wire.retrySession(summary.id, execution.target);
  assert.equal(req.method, 'sessions.retry');
  assert.equal(req.params.switchAgent.agentId, 'codex');
  assert.equal(thread.queuePaused, true);
});

test('#399: short-term rate limits are never treated as exhausted quota or switchable quota failures', () => {
  const transientSamples = [
    '429 Too Many Requests',
    'Rate limit exceeded. Try again in 20s.',
    'Too many requests per minute (RPM limit)',
    '请求过于频繁，请稍后再试',
    '触发限速，请稍后重试',
    'RESOURCE_EXHAUSTED: Retry-After: 45',
    'HTTP 429: Quota exceeded. Try again in 30s.',
    '429 quota exceeded, retry in 45 seconds',
  ];
  for (const sample of transientSamples) {
    assert.equal(isTransientRateLimitText(sample), true, `expected transient: ${sample}`);
  }

  const realQuotaSamples = [
    'Quota pool exhausted. Contact your administrator to enable overages.',
    'Individual quota reached. Resets in 4h37m44s.',
    'You have reached your weekly usage limit.',
    'HTTP 429: Quota exceeded. Try again in 2m 10s.',
    'Quota limit exceeded. Try again in 1m 30s.',
  ];
  for (const sample of realQuotaSamples) {
    assert.equal(isTransientRateLimitText(sample), false, `expected real quota: ${sample}`);
  }

  const wire = makeWire();
  const { summary, thread } = openSessionFromWire(wire, {
    summary: {
      id: 's-throttle',
      agentId: 'gemini',
      projectPath: '/repo',
      status: 'ready',
      origin: 'user',
      attention: 'error',
      updatedAt: NOW,
      lastTurn: {
        reason: 'failed',
        endedAt: NOW - 5_000,
        error: 'HTTP 429: Too Many Requests. Try again in 30s.',
        rateLimited: true,
      },
    },
    entries: [
      { id: 'u-1', kind: 'user', createdAt: NOW - 10_000, content: [{ type: 'text', text: 'Check build' }] },
      {
        id: 'n-1',
        kind: 'notice',
        createdAt: NOW - 5_000,
        severity: 'error',
        cause: 'turn_failed',
        title: 'This turn failed',
        description: 'HTTP 429: Too Many Requests. Try again in 30s.',
      },
    ],
  });

  assert.equal(summary.lastTurn?.rateLimited, true);
  assert.equal(isShortRateLimitFailure(summary.lastTurn), true);
  assert.equal(isQuotaTurnLimit(summary.lastTurn), false);

  // No quota-exhausted card for a short-term throttle.
  const limitNotice = resolveSessionLimitNotice({
    hosts: [],
    summary,
    thread,
    online: true,
    hasPendingSwitch: false,
    effectiveProvider: null,
    now: NOW,
  });
  assert.equal(limitNotice, null);

  // Even if an older host sent reason='limit' with a short throttle message, do not treat it as exhausted quota.
  const olderHostThrottle = {
    ...summary,
    lastTurn: {
      reason: 'limit',
      endedAt: NOW - 5_000,
      error: '429 Too Many Requests. Retry in 30s.',
      limit: { window: 'quota', label: 'Quota', account: 'Gemini' },
    },
  };
  assert.equal(isQuotaTurnLimit(olderHostThrottle.lastTurn), false);
  assert.equal(
    resolveSessionLimitNotice({
      hosts: [],
      summary: olderHostThrottle,
      thread,
      online: true,
      hasPendingSwitch: false,
      effectiveProvider: null,
      now: NOW,
    }),
    null,
  );

  // Notice card offers plain Retry + Copy details, without Switch agent.
  const actionsMap = resolveNoticeCardActionsMap({
    entries: thread.entries,
    hasOlder: false,
    status: thread.status,
    origin: summary.origin,
    online: true,
    summary,
    activeAgentId: 'gemini',
  });
  assert.equal(actionsMap['n-1']?.primaryAction, 'retry');
  assert.equal(actionsMap['n-1']?.allowAgentSwitch, false);
});

test('#399: live limit card on idle completed turn stages switch for next message and respects extraUsage / recovery / provider', () => {
  const wire = makeWire();
  const agentsUpdate = listAgentsFromWire(wire, [
    { id: 'claude-code', name: 'Claude Code', state: 'ready', registered: true, package: { installed: true } },
    { id: 'codex', name: 'Codex', state: 'ready', registered: true, package: { installed: true } },
  ]);

  const { summary, thread } = openSessionFromWire(wire, {
    summary: {
      id: 's-idle-limit',
      agentId: 'claude-code',
      projectPath: '/repo',
      status: 'ready',
      origin: 'user',
      updatedAt: NOW,
      lastTurn: { reason: 'end_turn', endedAt: NOW - 60_000 },
    },
    entries: [
      { id: 'u-1', kind: 'user', createdAt: NOW - 70_000, content: [{ type: 'text', text: 'Done' }] },
      { id: 't-1', kind: 'turn_end', createdAt: NOW - 60_000, stopReason: 'end_turn', durationMs: 1000 },
    ],
  });

  const reachedHost = {
    id: 'h1',
    name: 'Work Mac',
    connected: true,
    agents: [
      {
        id: 'claude-code',
        name: 'Claude Code',
        account: { kind: 'account', label: 'Claude Max' },
        limits: [
          {
            window: 'five_hour',
            label: '5-hour',
            usedPercent: 100,
            resetsAt: NOW + 2 * HOUR,
            state: 'reached',
            observedAt: NOW - 5_000,
          },
        ],
      },
    ],
  };

  const liveNotice = resolveSessionLimitNotice({
    hosts: [reachedHost],
    summary,
    thread,
    online: true,
    hasPendingSwitch: false,
    effectiveProvider: null,
    now: NOW,
  });
  assert.equal(liveNotice?.source, 'live');
  assert.equal(liveNotice?.limit.window, 'five_hour');

  // No failed turn -> picking an agent stages the composer switch rather than retrying a non-existent failure.
  const choices = resolveSwitchAgentTargets({
    summary,
    currentAgentId: 'claude-code',
    allAgents: agentsUpdate.allAgents ?? [],
    liveAgents: agentsUpdate.agents ?? [],
    agentOptions: [],
    providers: [],
    agentProviders: {},
    language: 'en',
  });
  const execution = resolveSwitchAgentExecution({
    source: 'limit_card',
    selectedAgentId: 'codex',
    choices,
  });
  assert.deepEqual(execution, { kind: 'stage', agentId: 'codex' });

  // Custom provider or extraUsage suppresses the official plan-limit notice.
  assert.equal(
    resolveSessionLimitNotice({
      hosts: [reachedHost],
      summary,
      thread,
      online: true,
      hasPendingSwitch: false,
      effectiveProvider: { providerId: 'custom', model: 'sonnet', protocol: 'anthropic' },
      now: NOW,
    }),
    null,
  );
  const extraUsageHost = {
    ...reachedHost,
    agents: [
      {
        ...reachedHost.agents[0],
        limits: [{ ...reachedHost.agents[0].limits[0], extraUsage: true }],
      },
    ],
  };
  assert.equal(
    resolveSessionLimitNotice({
      hosts: [extraUsageHost],
      summary,
      thread,
      online: true,
      hasPendingSwitch: false,
      effectiveProvider: null,
      now: NOW,
    }),
    null,
  );
});

test('#418: cleaned worktree keeps Retry and explains new worktree; unreadable worktree hides Retry, Switch agent, and Resume', () => {
  const wire = makeWire();
  const baseSummary = {
    id: 's-wt',
    agentId: 'codex',
    projectPath: '/repo',
    status: 'closed',
    origin: 'bot_work',
    attention: 'error',
    updatedAt: NOW,
    canRetryBotWorkWithAgent: true,
    botWorkBackup: { agentId: 'codex~2', name: 'Codex Work', options: { model: 'gpt-5.4' } },
    lastTurn: { reason: 'failed', endedAt: NOW - 5_000, error: 'Quota pool exhausted.' },
  };
  const failedEntries = [
    { id: 'u-1', kind: 'user', createdAt: NOW - 15_000, content: [{ type: 'text', text: 'Run CI checks' }] },
    {
      id: 'n-1',
      kind: 'notice',
      createdAt: NOW - 5_000,
      severity: 'error',
      cause: 'turn_failed',
      title: 'This turn failed',
      description: 'Quota pool exhausted.',
    },
  ];

  // 1. Cleanly removed worktree (path & branch readable): Retry + Switch agent stay available and bar explains new worktree.
  const cleanedOpen = openSessionFromWire(wire, {
    summary: {
      ...baseSummary,
      worktree: { path: '/tmp/wt/bot', branch: 'yuyu/bot', base: 'main', baseOid: '', state: 'gone' },
    },
    entries: failedEntries,
  });
  assert.equal(isWorktreeGone(cleanedOpen.summary.worktree), true);
  assert.equal(isWorktreeUnreadable(cleanedOpen.summary.worktree), false);
  assert.equal(cleanedOpen.summary.canRetryBotWorkWithAgent, true);
  assert.deepEqual(cleanedOpen.summary.botWorkBackup, {
    agentId: 'codex~2',
    name: 'Codex Work',
    options: { model: 'gpt-5.4' },
  });

  const cleanedActions = resolveNoticeCardActionsMap({
    entries: cleanedOpen.thread.entries,
    hasOlder: false,
    status: cleanedOpen.thread.status,
    origin: 'bot_work',
    online: true,
    summary: cleanedOpen.summary,
    activeAgentId: 'codex',
  });
  assert.equal(cleanedActions['n-1']?.primaryAction, 'retry');
  assert.equal(cleanedActions['n-1']?.allowAgentSwitch, true);
  assert.equal(canRetrySession(cleanedOpen.thread, true, cleanedOpen.summary), true);

  const cleanedBotFailure = resolveBotWorkFailure(
    cleanedOpen.thread.entries,
    cleanedOpen.thread.status,
    'bot_work',
    cleanedOpen.summary,
    'codex',
    false,
    true,
  );
  assert.deepEqual(cleanedBotFailure, { kind: 'notice', entryId: 'n-1' });

  const cleanedBar = resolveWorktreeGoneBarState(cleanedOpen.summary, cleanedActions, cleanedBotFailure);
  assert.deepEqual(cleanedBar, {
    showBar: true,
    canRetryInNewWorktree: true,
    canArchive: true,
  });
  assert.equal(
    worktreeGoneCanRetryText('en'),
    "This session's worktree and its branch were removed. Retry runs the request again in a new worktree.",
  );
  assert.equal(
    worktreeGoneCanRetryText('zh-CN'),
    '这个会话的工作树和分支已被删除。重试会在新工作树里重新执行这项任务。',
  );

  // Backup account availability check (available when limits ok, suppressed when exhausted).
  const backupHostOk = [{
    id: 'h1',
    name: 'Work Mac',
    connected: true,
    agents: [{ id: 'codex~2', name: 'Codex Work', limits: [] }],
  }];
  assert.equal(isBackupAccountAvailable(backupHostOk, 'h1', cleanedOpen.summary.botWorkBackup, [], NOW), true);
  const backupHostReached = [{
    id: 'h1',
    name: 'Work Mac',
    connected: true,
    agents: [{
      id: 'codex~2',
      name: 'Codex Work',
      limits: [{ window: 'five_hour', label: '5-hour', usedPercent: 100, resetsAt: NOW + HOUR, state: 'reached', observedAt: NOW }],
    }],
  }];
  assert.equal(isBackupAccountAvailable(backupHostReached, 'h1', cleanedOpen.summary.botWorkBackup, [], NOW), false);
  assert.equal(noticeRetryWithBackupText('en', 'Codex Work'), 'Retry with Codex Work');
  assert.equal(noticeRetryWithBackupText('zh-CN', 'Codex Work'), '使用 Codex Work 重试');

  // 2. Unreadable worktree record (empty path and/or branch): hides Retry, Switch agent, and Resume everywhere.
  for (const badWorktree of [
    { path: '', branch: '', base: '', baseOid: '', state: 'gone' },
    { path: '/tmp/wt/bot', branch: '', base: 'main', baseOid: '', state: 'gone' },
    { path: '', branch: 'yuyu/bot', base: 'main', baseOid: '', state: 'gone' },
  ]) {
    assert.equal(isWorktreeUnreadable(badWorktree), true);

    const unreadableBot = openSessionFromWire(wire, {
      summary: { ...baseSummary, id: 's-bad-bot', worktree: badWorktree },
      entries: failedEntries,
    });
    assert.deepEqual(
      resolveNoticeCardActionsMap({
        entries: unreadableBot.thread.entries,
        hasOlder: false,
        status: 'closed',
        origin: 'bot_work',
        online: true,
        summary: unreadableBot.summary,
        activeAgentId: 'codex',
      }),
      {},
    );
    assert.equal(
      resolveBotWorkFailure(
        unreadableBot.thread.entries,
        'closed',
        'bot_work',
        unreadableBot.summary,
        'codex',
        false,
        true,
      ),
      null,
    );
    assert.equal(canRetrySession(unreadableBot.thread, true, unreadableBot.summary), false);

    // User session with unreadable worktree: hides Retry + Switch agent on turn_failed AND Resume on agent_stopped / update_resume_blocked.
    const unreadableUser = openSessionFromWire(wire, {
      summary: {
        ...baseSummary,
        id: 's-bad-user',
        origin: 'user',
        worktree: badWorktree,
        lastTurn: { reason: 'failed', endedAt: NOW, switchAgentNoticeId: 'n-1' },
      },
      entries: failedEntries,
    });
    assert.deepEqual(
      resolveNoticeCardActionsMap({
        entries: unreadableUser.thread.entries,
        hasOlder: true,
        status: 'closed',
        origin: 'user',
        online: true,
        summary: unreadableUser.summary,
        activeAgentId: 'codex',
      }),
      {},
    );

    const cutEntries = [
      { id: 'u-1', kind: 'user', createdAt: NOW - 10_000, content: [{ type: 'text', text: 'Hi' }] },
      {
        id: 'n-cut',
        kind: 'notice',
        createdAt: NOW - 5_000,
        severity: 'error',
        cause: 'agent_stopped',
        title: 'Agent stopped',
      },
    ];
    const unreadableCut = openSessionFromWire(wire, {
      summary: { ...baseSummary, id: 's-bad-cut', origin: 'user', worktree: badWorktree },
      entries: cutEntries,
    });
    assert.deepEqual(
      resolveNoticeCardActionsMap({
        entries: unreadableCut.thread.entries,
        hasOlder: false,
        status: 'closed',
        origin: 'user',
        online: true,
        summary: unreadableCut.summary,
        activeAgentId: 'codex',
      }),
      {},
    );

    const unreadableBar = resolveWorktreeGoneBarState(unreadableBot.summary, {}, null);
    assert.deepEqual(unreadableBar, {
      showBar: true,
      canRetryInNewWorktree: false,
      canArchive: true,
    });
  }

  assert.equal(
    worktreeGoneCannotContinueText('en'),
    "This session's worktree and its branch were removed, so it can't continue.",
  );
  assert.equal(
    worktreeGoneCannotContinueText('zh-CN'),
    '这个会话的工作树和分支已被删除，无法继续。',
  );
});

const READABLE_GONE = { path: '/tmp/wt/feat', branch: 'feat/a', base: 'main', baseOid: '', state: 'gone' };
const UNREADABLE_GONE = [
  { ...READABLE_GONE, path: '' },
  { ...READABLE_GONE, branch: '' },
  { ...READABLE_GONE, path: ' ', branch: ' ' },
];

function goneSession(wire, worktree, extra = {}) {
  return openSessionFromWire(wire, {
    summary: {
      id: 's-gone',
      agentId: 'claude-code',
      projectPath: '/repo',
      status: 'ready',
      origin: 'user',
      updatedAt: NOW,
      worktree,
      ...extra,
    },
  });
}

test('#801: a session whose worktree and branch are gone still takes a message, unless its record is unreadable', () => {
  const wire = makeWire();
  const barFor = (worktree, extra) => resolveWorktreeGoneBarState(goneSession(wire, worktree, extra).summary, {}, null);

  for (const extra of [{}, { parentId: 's-parent' }, { origin: 'routine' }, { origin: 'task' }]) {
    assert.equal(barFor(READABLE_GONE, extra).showBar, false, JSON.stringify(extra));
  }
  for (const worktree of UNREADABLE_GONE) {
    assert.deepEqual(barFor(worktree), { showBar: true, canRetryInNewWorktree: false, canArchive: true });
    assert.equal(barFor(worktree, { parentId: 's-parent' }).canArchive, false);
  }
  // A Bot's work and a sub-agent take no messages, so nothing changes for them.
  for (const origin of ['bot_work', 'subagent']) {
    assert.equal(barFor(READABLE_GONE, { origin }).showBar, true, origin);
  }
});

test('#801: the limit card and the composer limit stay while the next message starts a new worktree', () => {
  const wire = makeWire();
  const reached = {
    window: 'five_hour',
    label: '5-hour',
    usedPercent: 100,
    resetsAt: NOW + 2 * HOUR,
    state: 'reached',
    observedAt: NOW - 5_000,
  };
  const hosts = [{
    id: 'h1',
    name: 'Work Mac',
    connected: true,
    agents: [{ id: 'claude-code', name: 'Claude Code', limits: [reached] }],
  }];
  const inputFor = (worktree) => {
    const { summary, thread } = goneSession(wire, worktree);
    return { hosts, summary, thread, online: true, hasPendingSwitch: false, effectiveProvider: null, now: NOW };
  };

  assert.equal(resolveSessionLimitNotice(inputFor(READABLE_GONE))?.limit.window, 'five_hour');
  assert.equal(resolveComposerTightestLimit(inputFor(READABLE_GONE))?.reached, true);
  for (const worktree of UNREADABLE_GONE) {
    assert.equal(resolveSessionLimitNotice(inputFor(worktree)), null);
    assert.equal(resolveComposerTightestLimit(inputFor(worktree)), null);
  }
});

test('notice actions match desktop/iOS/Android for Resume, out_of_credit, bot_work agent_stopped, and historical notices', () => {
  const wire = makeWire();

  // agent_stopped on readable user session offers Resume and sends sessions.queue with Continue prompt.
  const cutOpen = openSessionFromWire(wire, {
    summary: { id: 's-cut', agentId: 'codex', projectPath: '/repo', status: 'ready', origin: 'user', updatedAt: NOW },
    entries: [
      { id: 'u-1', kind: 'user', createdAt: NOW - 10_000, content: [{ type: 'text', text: 'Work' }] },
      { id: 'n-cut', kind: 'notice', createdAt: NOW - 5_000, severity: 'warning', cause: 'agent_stopped', title: 'Agent stopped' },
    ],
  });
  const cutActions = resolveNoticeCardActionsMap({
    entries: cutOpen.thread.entries,
    hasOlder: false,
    status: 'ready',
    origin: 'user',
    online: true,
    summary: cutOpen.summary,
    activeAgentId: 'codex',
  });
  assert.equal(cutActions['n-cut']?.primaryAction, 'resume');
  assert.equal(cutActions['n-cut']?.allowAgentSwitch, false);
  const queueReq = wire.queueText('s-cut', noticeContinuePromptText('en'), [], [], 'note-queue-1');
  assert.equal(queueReq.method, 'sessions.queue');
  assert.deepEqual(queueReq.params.content, [{ type: 'text', text: 'Continue' }]);
  assert.equal(queueReq.params.requestId, 'note-queue-1');

  // out_of_credit offers Retry + View usage + Copy details with warning tone.
  const creditOpen = openSessionFromWire(wire, {
    summary: { id: 's-credit', agentId: 'claude-code', projectPath: '/repo', status: 'ready', origin: 'user', updatedAt: NOW },
    entries: [
      { id: 'u-1', kind: 'user', createdAt: NOW - 10_000, content: [{ type: 'text', text: 'Hi' }] },
      { id: 'n-credit', kind: 'notice', createdAt: NOW - 5_000, severity: 'error', cause: 'out_of_credit', title: 'Out of credit' },
    ],
  });
  const creditActions = resolveNoticeCardActionsMap({
    entries: creditOpen.thread.entries,
    hasOlder: false,
    status: 'ready',
    origin: 'user',
    online: true,
    summary: creditOpen.summary,
    activeAgentId: 'claude-code',
  });
  assert.deepEqual(creditActions['n-credit'], {
    primaryAction: 'retry',
    showUsageAction: true,
    showCopyDetails: true,
    allowAgentSwitch: false,
  });
  assert.deepEqual(resolveNoticePresentation(creditOpen.thread.entries[1]), {
    tone: 'warning',
    icon: 'usage',
  });

  // bot_work agent_stopped with failed lastTurn offers Switch agent only (no Retry), and cancelled offers nothing.
  const botStopFailed = openSessionFromWire(wire, {
    summary: {
      id: 's-bot-stop',
      agentId: 'codex',
      projectPath: '/repo',
      status: 'closed',
      origin: 'bot_work',
      updatedAt: NOW,
      canRetryBotWorkWithAgent: true,
      lastTurn: { reason: 'failed', endedAt: NOW },
    },
    entries: [
      { id: 'u-1', kind: 'user', createdAt: NOW - 10_000, content: [{ type: 'text', text: 'Build' }] },
      { id: 'n-stop', kind: 'notice', createdAt: NOW - 5_000, severity: 'error', cause: 'agent_stopped', title: 'Agent exited' },
    ],
  });
  const botStopActions = resolveNoticeCardActionsMap({
    entries: botStopFailed.thread.entries,
    hasOlder: false,
    status: 'closed',
    origin: 'bot_work',
    online: true,
    summary: botStopFailed.summary,
    activeAgentId: 'codex',
  });
  assert.deepEqual(botStopActions['n-stop'], {
    primaryAction: null,
    showUsageAction: false,
    showCopyDetails: true,
    allowAgentSwitch: true,
  });
  assert.deepEqual(
    resolveNoticeCardActionsMap({
      entries: botStopFailed.thread.entries,
      hasOlder: false,
      status: 'closed',
      origin: 'bot_work',
      online: true,
      summary: { ...botStopFailed.summary, lastTurn: { reason: 'cancelled', endedAt: NOW } },
      activeAgentId: 'codex',
    }),
    {},
  );
});

test('#399: UsageLimitsFeed decodes extraUsage and lastTurn fallback clears on fresher live reading, expired reset, or model change', async () => {
  const wire = makeWire();
  const { summary, thread } = openSessionFromWire(wire, {
    summary: {
      id: 's-recover',
      agentId: 'claude-code',
      projectPath: '/repo',
      status: 'ready',
      origin: 'user',
      model: 'claude-sonnet-4-6',
      updatedAt: NOW,
      lastTurn: {
        reason: 'limit',
        endedAt: NOW - 60_000,
        continuesAt: NOW + HOUR,
        limit: {
          window: 'seven_day_sonnet',
          label: 'Weekly Sonnet',
          account: 'Claude Pro',
          resetsAt: NOW + 2 * HOUR,
        },
      },
    },
    session: {
      config: [
        {
          id: 'model',
          category: 'model',
          name: 'Model',
          value: 'claude-sonnet-4-6',
          choices: [
            { value: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
            { value: 'claude-opus-4-6', name: 'Claude Opus 4.6' },
          ],
        },
      ],
    },
  });

  // Decoded continuesAt propagates through resolveSessionLimitNotice.
  const initial = resolveSessionLimitNotice({
    hosts: [],
    summary,
    thread,
    online: true,
    hasPendingSwitch: false,
    effectiveProvider: null,
    now: NOW,
  });
  assert.equal(initial?.source, 'last_turn');
  assert.equal(initial?.continuesAt, NOW + HOUR);

  // Expired reset time clears the notice.
  assert.equal(
    resolveSessionLimitNotice({
      hosts: [],
      summary,
      thread,
      online: true,
      hasPendingSwitch: false,
      effectiveProvider: null,
      now: NOW + 3 * HOUR,
    }),
    null,
  );

  // Switching to an unaffected model (Opus vs seven_day_sonnet) clears the notice.
  const opusThread = {
    ...thread,
    config: [{ ...thread.config[0], value: 'claude-opus-4-6' }],
  };
  assert.equal(
    resolveSessionLimitNotice({
      hosts: [],
      summary: { ...summary, model: 'claude-opus-4-6' },
      thread: opusThread,
      online: true,
      hasPendingSwitch: false,
      effectiveProvider: null,
      now: NOW,
    }),
    null,
  );

  // UsageLimitsFeed parses extraUsage: true and fresher live readings clear lastTurn fallback.
  let feedHosts = [];
  const feed = new UsageLimitsFeed(
    async (_hostId, method) => {
      if (method === 'agents.list') {
        return [
          {
            id: 'claude-code',
            name: 'Claude Code',
            state: 'ready',
            account: { kind: 'account', label: 'Claude Pro' },
            limits: [
              {
                window: 'seven_day_sonnet',
                label: 'Weekly Sonnet',
                usedPercent: 100,
                resetsAt: NOW + 2 * HOUR,
                state: 'reached',
                observedAt: NOW - 120_000,
                extraUsage: true,
              },
            ],
            balances: [],
          },
        ];
      }
      return [];
    },
    (state) => {
      feedHosts = state.hosts;
    },
    () => NOW,
  );
  feed.updateHosts([{ id: 'h1', name: 'Work Mac', online: true }]);
  feed.ensureHostAgents('h1');
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(feedHosts[0]?.agents?.[0]?.limits?.[0]?.extraUsage, true);
  assert.equal(
    resolveSessionLimitNotice({
      hosts: feedHosts,
      summary,
      thread,
      online: true,
      hasPendingSwitch: false,
      effectiveProvider: null,
      now: NOW,
    }),
    null,
  );

  // A fresher live reading showing recovery (under 100%, extraUsage false) also clears stale lastTurn fallback.
  const recoveredHosts = [
    {
      id: 'h1',
      name: 'Work Mac',
      connected: true,
      agents: [
        {
          id: 'claude-code',
          name: 'Claude Code',
          limits: [
            {
              window: 'seven_day_sonnet',
              label: 'Weekly Sonnet',
              usedPercent: 15,
              resetsAt: NOW + 2 * HOUR,
              state: 'ok',
              observedAt: NOW - 5_000,
            },
          ],
        },
      ],
    },
  ];
  assert.equal(
    resolveSessionLimitNotice({
      hosts: recoveredHosts,
      summary,
      thread,
      online: true,
      hasPendingSwitch: false,
      effectiveProvider: null,
      now: NOW,
    }),
    null,
  );
});

test("a workflow's result that comes after a failure leaves its Retry", () => {
  const wire = makeWire();
  const actions = (cause, summary, status = summary.status) => {
    const opened = openSessionFromWire(wire, {
      summary: { id: 's-result', agentId: 'codex', projectPath: '/repo', updatedAt: NOW, ...summary },
      entries: [
        { id: 'u-1', kind: 'user', createdAt: NOW - 10_000, content: [{ type: 'text', text: 'Run' }] },
        { id: 'n-failed', kind: 'notice', createdAt: NOW - 5_000, severity: 'error', cause, title: 'Failed' },
        { id: 'result', kind: 'task_delivery', createdAt: NOW, taskId: 't', title: 'Export', status: 'done', steps: 1,
          durationMs: 1, deliverables: [] },
      ],
    });
    assert.equal(opened.thread.entries[2].kind, 'task_delivery');
    const { origin } = summary;
    return [
      resolveNoticeCardActionsMap({ entries: opened.thread.entries, hasOlder: false, status, origin, online: true,
        summary: opened.summary, activeAgentId: 'codex' })['n-failed']?.primaryAction,
      resolveBotWorkFailure(opened.thread.entries, status, origin, opened.summary, 'codex', false, true)?.entryId,
    ];
  };
  assert.deepEqual(actions('turn_failed', { origin: 'user', status: 'ready' }), ['retry', undefined]);
  const work = { origin: 'bot_work', canRetryBotWorkWithAgent: true, lastTurn: { reason: 'failed', endedAt: NOW } };
  assert.deepEqual(actions('turn_failed', { ...work, status: 'ready' }), ['retry', 'n-failed']);
  // It could not start, which has a rule of its own.
  assert.deepEqual(actions('start_failed', { ...work, status: 'failed' }), ['retry', 'n-failed']);
});

test('#418 & #399: dismissed notices, paged threads, update_resume_blocked, sub-session WorktreeGoneBar, and bot_work startup failures', () => {
  const wire = makeWire();

  // Dismissed notices are skipped by ConversationRows and ignored for notice actions.
  const dismissedOpen = openSessionFromWire(wire, {
    summary: { id: 's-dismiss', agentId: 'codex', projectPath: '/repo', status: 'ready', origin: 'user', updatedAt: NOW },
    entries: [
      { id: 'u-1', kind: 'user', createdAt: NOW - 20_000, content: [{ type: 'text', text: 'Run' }] },
      {
        id: 'n-dismissed',
        kind: 'notice',
        createdAt: NOW - 5_000,
        severity: 'error',
        cause: 'turn_failed',
        title: 'Old failure',
        dismissed: true,
      },
    ],
  });
  assert.equal(dismissedOpen.thread.entries[1].dismissed, true);
  const rows = new ConversationRows().build(dismissedOpen.thread.entries, 'idle');
  assert.deepEqual(rows.map((r) => r.entries[0].id), ['u-1']);
  assert.deepEqual(
    resolveNoticeCardActionsMap({
      entries: dismissedOpen.thread.entries,
      hasOlder: false,
      status: 'ready',
      origin: 'user',
      online: true,
      summary: dismissedOpen.summary,
      activeAgentId: 'codex',
    }),
    {},
  );

  // update_resume_blocked offers Resume on readable worktree, hides Resume on unreadable worktree.
  const updateBlockedEntries = [
    { id: 'u-1', kind: 'user', createdAt: NOW - 15_000, content: [{ type: 'text', text: 'Continue task' }] },
    {
      id: 'n-upd',
      kind: 'notice',
      createdAt: NOW - 5_000,
      severity: 'warning',
      cause: 'update_resume_blocked',
      title: 'Update interrupted turn',
    },
  ];
  const readableBlocked = openSessionFromWire(wire, {
    summary: {
      id: 's-upd-ok',
      agentId: 'codex',
      projectPath: '/repo',
      status: 'ready',
      origin: 'user',
      updatedAt: NOW,
      worktree: { path: '/tmp/wt/ok', branch: 'feat/ok', base: 'main', baseOid: '', state: 'ready' },
    },
    entries: updateBlockedEntries,
  });
  assert.equal(
    resolveNoticeCardActionsMap({
      entries: readableBlocked.thread.entries,
      hasOlder: false,
      status: 'ready',
      origin: 'user',
      online: true,
      summary: readableBlocked.summary,
      activeAgentId: 'codex',
    })['n-upd']?.primaryAction,
    'resume',
  );
  const unreadableBlocked = openSessionFromWire(wire, {
    summary: {
      id: 's-upd-bad',
      agentId: 'codex',
      projectPath: '/repo',
      status: 'closed',
      origin: 'user',
      updatedAt: NOW,
      worktree: { path: '', branch: '', base: '', baseOid: '', state: 'gone' },
    },
    entries: updateBlockedEntries,
  });
  assert.deepEqual(
    resolveNoticeCardActionsMap({
      entries: unreadableBlocked.thread.entries,
      hasOlder: false,
      status: 'closed',
      origin: 'user',
      online: true,
      summary: unreadableBlocked.summary,
      activeAgentId: 'codex',
    }),
    {},
  );

  // Paged thread (hasOlder: true) without opening user entry still offers Retry; unpaged (hasOlder: false) does not.
  const pagedOnlyNotice = [
    {
      id: 'n-paged',
      kind: 'notice',
      createdAt: NOW - 5_000,
      severity: 'error',
      noticeCause: 'turn_failed',
      noticeTitle: 'Turn failed',
    },
  ];
  assert.equal(
    resolveNoticeCardActionsMap({
      entries: pagedOnlyNotice,
      hasOlder: true,
      status: 'ready',
      origin: 'user',
      online: true,
      summary: readableBlocked.summary,
      activeAgentId: 'codex',
    })['n-paged']?.primaryAction,
    'retry',
  );
  assert.deepEqual(
    resolveNoticeCardActionsMap({
      entries: pagedOnlyNotice,
      hasOlder: false,
      status: 'ready',
      origin: 'user',
      online: true,
      summary: readableBlocked.summary,
      activeAgentId: 'codex',
    }),
    {},
  );

  // Sub-session with an unreadable worktree cannot archive directly (parent owns archive).
  const subGone = openSessionFromWire(wire, {
    summary: {
      id: 's-sub-gone',
      parentId: 's-parent',
      agentId: 'codex',
      projectPath: '/repo',
      status: 'closed',
      origin: 'user',
      updatedAt: NOW,
      worktree: { path: '/tmp/wt/sub', branch: '', base: 'main', baseOid: '', state: 'gone' },
    },
  });
  assert.deepEqual(resolveWorktreeGoneBarState(subGone.summary, {}, null), {
    showBar: true,
    canRetryInNewWorktree: false,
    canArchive: false,
  });

  // bot_work startup failure (auth_required / failed) offers startup switch on readable worktree and hides on unreadable.
  const startupBot = openSessionFromWire(wire, {
    summary: {
      id: 's-bot-start',
      agentId: 'claude-code',
      projectPath: '/repo',
      status: 'auth_required',
      origin: 'bot_work',
      updatedAt: NOW,
      canRetryBotWorkWithAgent: true,
      worktree: { path: '/tmp/wt/start', branch: 'yuyu/start', base: 'main', baseOid: '', state: 'ready' },
    },
    session: { status: 'auth_required', error: 'Sign in required' },
  });
  assert.deepEqual(
    resolveBotWorkFailure(
      startupBot.thread.entries,
      startupBot.thread.status,
      'bot_work',
      startupBot.summary,
      'claude-code',
      false,
      true,
    ),
    { kind: 'startup' },
  );
  const startupChoices = resolveSwitchAgentTargets({
    summary: startupBot.summary,
    currentAgentId: 'claude-code',
    allAgents: [
      { id: 'claude-code', name: 'Claude Code', state: 'ready', registered: true, uninstalled: false, signIn: 'required' },
      { id: 'codex', name: 'Codex', state: 'ready', registered: true, uninstalled: false, signIn: 'required' },
    ],
    liveAgents: [],
    agentOptions: [],
    providers: [
      {
        id: 'prov-1',
        name: 'Custom OpenAI',
        enabled: true,
        endpoints: { openaiResponses: 'https://example.invalid/v1' },
        models: [{ id: 'gpt-5.4', name: 'GPT-5.4' }],
      },
    ],
    agentProviders: {
      codex: {
        officialDisabled: true,
        bindings: [{ providerId: 'prov-1', mainModel: 'gpt-5.4' }],
        defaultProviderId: 'prov-1',
      },
    },
    language: 'en',
  });
  assert.equal(startupChoices.targets.length, 1);
  assert.equal(startupChoices.targets[0].agentId, 'codex');
  assert.equal(startupChoices.targets[0].official, false);
  assert.deepEqual(startupChoices.targets[0].retryParams.provider, {
    providerId: 'prov-1',
    model: 'gpt-5.4',
    protocol: 'responses',
  });
  const startupExec = resolveSwitchAgentExecution({
    source: 'startup_card',
    selectedAgentId: 'codex',
    choices: startupChoices,
  });
  assert.equal(startupExec?.kind, 'retry');
  assert.deepEqual(wire.retrySession(startupBot.summary.id, startupExec.target).params, {
    sessionId: 's-bot-start',
    switchAgent: {
      agentId: 'codex',
      provider: { providerId: 'prov-1', model: 'gpt-5.4', protocol: 'responses' },
      language: 'en',
    },
  });

  // Unreadable worktree suppresses bot_work startup failure too.
  assert.equal(
    resolveBotWorkFailure(
      startupBot.thread.entries,
      'auth_required',
      'bot_work',
      { ...startupBot.summary, worktree: { path: '', branch: '', base: '', baseOid: '', state: 'gone' } },
      'claude-code',
      false,
      true,
    ),
    null,
  );
});

test('#399: older or unconfirmed hosts with a paused non-empty queue block immediate retries across all entry points while 0.2.5+ preserves the queue and empty queues stay unchanged', () => {
  // Version gate checks: only confirmed stable v0.2.5+ releases (including +build metadata) guarantee paused queue preservation.
  assert.equal(MIN_HOST_VERSION_PAUSED_QUEUE_RETRY, '0.2.5');
  for (const legacyVer of [
    undefined, '', '   ', 'dev', '0.0.0', '0.0.0-test', '0.1.85',
    '0.2.0', 'v0.2.0', '0.2.4', '0.2.5-beta.1', '0.2.6-rc.1', '0.3.0-alpha.1', '1.0.0-test',
  ]) {
    assert.equal(hostPreservesPausedQueueOnRetry(legacyVer), false, `expected unsupported: ${String(legacyVer)}`);
  }
  for (const modernVer of ['0.2.5', 'v0.2.5', '0.2.5+build.1', '0.2.6', '0.3.0', '1.0.0', '1.0.0+20261222']) {
    assert.equal(hostPreservesPausedQueueOnRetry(modernVer), true, `expected supported: ${modernVer}`);
  }
  assert.equal(hasPausedQueuedMessages(true, 1), true);
  assert.equal(hasPausedQueuedMessages(true, 0), false);
  assert.equal(hasPausedQueuedMessages(false, 2), false);
  assert.equal(isRetryBlockedByLegacyPausedQueue(true, 1, '0.2.0'), true);
  assert.equal(isRetryBlockedByLegacyPausedQueue(true, 1, '0.2.6-rc.1'), true);
  assert.equal(isRetryBlockedByLegacyPausedQueue(true, 1, '1.0.0-test'), true);
  assert.equal(isRetryBlockedByLegacyPausedQueue(true, 1, '0.2.5'), false);
  assert.equal(isRetryBlockedByLegacyPausedQueue(true, 1, '0.2.5+build.1'), false);
  assert.equal(isRetryBlockedByLegacyPausedQueue(true, 0, '0.2.0'), false);
  assert.equal(isRetryBlockedByLegacyPausedQueue(true, 0, '0.2.6-rc.1'), false);

  function runQuotaHostScenario({ hostVersion, queuePaused, queueItems, preservesPausedQueueOnRetry }) {
    const wire = makeWire();
    const agentsUpdate = listAgentsFromWire(wire, [
      { id: 'antigravity', name: 'Antigravity', state: 'ready', registered: true, package: { installed: true } },
      { id: 'codex', name: 'Codex', state: 'ready', registered: true, package: { installed: true } },
    ]);
    const { summary, thread } = openSessionFromWire(wire, {
      summary: {
        id: 's-quota-compat',
        agentId: 'antigravity',
        projectPath: '/repo',
        status: 'ready',
        origin: 'user',
        attention: 'error',
        updatedAt: NOW,
        botWorkBackup: { agentId: 'codex', name: 'Codex Backup', options: { model: 'gpt-5.4' } },
        lastTurn: {
          reason: 'limit',
          endedAt: NOW - 10_000,
          error: 'Quota pool exhausted.',
          limit: { window: 'quota', label: 'Quota', account: 'Google Antigravity', resetsAt: null },
        },
      },
      session: {
        queuePaused,
        queue: queueItems,
      },
      entries: [
        { id: 'u-1', kind: 'user', createdAt: NOW - 20_000, content: [{ type: 'text', text: 'Run checks' }] },
        {
          id: 'n-1',
          kind: 'notice',
          createdAt: NOW - 10_000,
          severity: 'error',
          cause: 'turn_failed',
          title: 'This turn failed',
          description: 'Quota pool exhausted.',
        },
      ],
    });
    const choices = resolveSwitchAgentTargets({
      summary,
      currentAgentId: 'antigravity',
      allAgents: agentsUpdate.allAgents ?? [],
      liveAgents: agentsUpdate.agents ?? [],
      agentOptions: [],
      providers: [],
      agentProviders: {},
      language: 'en',
    });

    const hostState = {
      seq: 1,
      sentMethods: [],
      dispatchedTurns: 0,
      agentId: summary.agentId,
      queuePaused: thread.queuePaused === true,
      queue: queueItems.slice(),
    };
    let latestThread = thread;

    const pushHostPatch = () => {
      hostState.seq += 1;
      const upd = wire.receive({
        type: 'event',
        event: {
          type: 'session.patches',
          batch: {
            sessionId: summary.id,
            seq: hostState.seq,
            patches: [
              {
                op: 'session.update',
                changes: {
                  agentId: hostState.agentId,
                  status: 'ready',
                  queuePaused: hostState.queuePaused,
                  queue: hostState.queue,
                },
              },
            ],
          },
        },
      });
      if (upd?.thread) latestThread = upd.thread;
    };

    const dispatchRetry = (target) => {
      const req = wire.retrySession(summary.id, target);
      hostState.sentMethods.push(req.method);
      sendAndReceive(wire, req, null);
      if (target?.agentId) hostState.agentId = target.agentId;
      hostState.dispatchedTurns += 1;
      if (!preservesPausedQueueOnRetry) {
        // Mirrors v0.2.0 (54770763e) sessions.ts: retryInternal clears queuePaused and drains queue on turn end.
        hostState.queuePaused = false;
      }
      if (!hostState.queuePaused && hostState.queue.length > 0) {
        hostState.dispatchedTurns += hostState.queue.length;
        hostState.queue = [];
      }
      pushHostPatch();
    };

    const dispatchResumeQueue = () => {
      const req = wire.sessionAction('resumeQueue', summary.id);
      hostState.sentMethods.push(req.method);
      sendAndReceive(wire, req, null);
      hostState.queuePaused = false;
      if (hostState.queue.length > 0) {
        hostState.dispatchedTurns += hostState.queue.length;
        hostState.queue = [];
      }
      pushHostPatch();
    };

    const limitSwitch = resolveSwitchAgentExecution({
      source: 'limit_card',
      selectedAgentId: 'codex',
      choices,
      entries: thread.entries,
      hasOlder: false,
      status: thread.status,
      origin: summary.origin,
      summary,
      activeAgentId: 'antigravity',
      heldOutside: false,
      online: true,
      queuePaused: thread.queuePaused,
      queuedCount: thread.queuedMessages.length,
      hostVersion,
    });
    const noticeSwitch = resolveSwitchAgentExecution({
      source: 'notice_card',
      selectedAgentId: 'codex',
      choices,
      queuePaused: thread.queuePaused,
      queuedCount: thread.queuedMessages.length,
      hostVersion,
    });
    const plainRetry = resolvePlainRetryExecution({
      queuePaused: thread.queuePaused,
      queuedCount: thread.queuedMessages.length,
      hostVersion,
    });
    const backupRetry = resolveBackupRetryExecution({
      backup: choices.backup,
      language: 'en',
      queuePaused: thread.queuePaused,
      queuedCount: thread.queuedMessages.length,
      hostVersion,
    });

    // Switching on the limit card sends nothing before the next message, whatever the host does.
    assert.deepEqual(limitSwitch, { kind: 'stage', agentId: 'codex' });
    if (backupRetry?.kind === 'retry') {
      dispatchRetry(backupRetry.target);
    }

    return {
      noticeSwitch,
      plainRetry,
      backupRetry,
      hostState,
      getThread: () => latestThread,
      dispatchResumeQueue,
    };
  }

  const queuedMsg = [{ id: 'q-hold', content: [{ type: 'text', text: 'Do not deploy until I confirm' }] }];

  // 1. Old (v0.2.0 / v0.2.4), prerelease ('0.2.5-beta.1', '0.2.6-rc.1', '1.0.0-test'), and unconfirmed
  //    ('', undefined, '0.0.0') hosts with a paused non-empty queue: block ALL immediate retry entry points
  //    (plain Retry, agent-switch Retry, backup Retry) so zero sessions.retry RPCs are sent.
  for (const legacyVer of ['0.2.0', '0.2.4', '0.2.5-beta.1', '0.2.6-rc.1', '1.0.0-test', '0.0.0', '', undefined]) {
    const res = runQuotaHostScenario({
      hostVersion: legacyVer,
      queuePaused: true,
      queueItems: queuedMsg,
      preservesPausedQueueOnRetry: false,
    });
    assert.deepEqual(res.noticeSwitch, { kind: 'blocked_legacy_paused_queue', agentId: 'codex' });
    assert.deepEqual(res.plainRetry, { kind: 'blocked_legacy_paused_queue' });
    assert.deepEqual(res.backupRetry, { kind: 'blocked_legacy_paused_queue' });
    assert.deepEqual(res.hostState.sentMethods, []);
    assert.equal(res.hostState.dispatchedTurns, 0);
    assert.equal(res.getThread().queuePaused, true);
    assert.equal(res.getThread().queuedMessages.length, 1);
  }

  // 2. Confirmed stable hosts (0.2.5, 0.2.5+build.1, 0.2.6) with the exact same paused non-empty queue:
  //    all retry entry points work, retry runs exactly once, and the paused queue stays intact until Resume.
  for (const stableVer of ['0.2.5', '0.2.5+build.1', '0.2.6']) {
    const modern = runQuotaHostScenario({
      hostVersion: stableVer,
      queuePaused: true,
      queueItems: queuedMsg,
      preservesPausedQueueOnRetry: true,
    });
    assert.equal(modern.noticeSwitch?.kind, 'retry');
    assert.equal(modern.plainRetry.kind, 'retry');
    assert.equal(modern.backupRetry?.kind, 'retry');
    assert.deepEqual(modern.hostState.sentMethods, ['sessions.retry']);
    assert.equal(modern.hostState.dispatchedTurns, 1);
    assert.equal(modern.getThread().agentId, 'codex');
    assert.equal(modern.getThread().queuePaused, true);
    assert.equal(modern.getThread().queuedMessages.length, 1);
    modern.dispatchResumeQueue();
    assert.deepEqual(modern.hostState.sentMethods, ['sessions.retry', 'sessions.resumeQueue']);
    assert.equal(modern.hostState.dispatchedTurns, 2);
    assert.equal(modern.getThread().queuePaused, false);
    assert.equal(modern.getThread().queuedMessages.length, 0);
  }

  // 3. Old or prerelease hosts (0.2.0, 0.2.6-rc.1) with EMPTY queue (even when queuePaused=true) or unpaused queue: behavior unchanged.
  for (const emptyVer of ['0.2.0', '0.2.6-rc.1', '1.0.0-test']) {
    const legacyEmpty = runQuotaHostScenario({
      hostVersion: emptyVer,
      queuePaused: true,
      queueItems: [],
      preservesPausedQueueOnRetry: false,
    });
    assert.equal(legacyEmpty.noticeSwitch?.kind, 'retry');
    assert.equal(legacyEmpty.plainRetry.kind, 'retry');
    assert.equal(legacyEmpty.backupRetry?.kind, 'retry');
    assert.equal(legacyEmpty.hostState.dispatchedTurns, 1);
  }

  const legacyUnpaused = runQuotaHostScenario({
    hostVersion: '0.2.0',
    queuePaused: false,
    queueItems: queuedMsg,
    preservesPausedQueueOnRetry: false,
  });
  assert.equal(legacyUnpaused.plainRetry.kind, 'retry');
  assert.equal(legacyUnpaused.backupRetry?.kind, 'retry');

  // 4. Old host (v0.2.0) on an idle completed turn with live limit and paused queue still stages switch for next message.
  const idleWire = makeWire();
  const idleAgents = listAgentsFromWire(idleWire, [
    { id: 'claude-code', name: 'Claude Code', state: 'ready', registered: true, package: { installed: true } },
    { id: 'codex', name: 'Codex', state: 'ready', registered: true, package: { installed: true } },
  ]);
  const idleOpen = openSessionFromWire(idleWire, {
    summary: {
      id: 's-idle-legacy',
      agentId: 'claude-code',
      projectPath: '/repo',
      status: 'ready',
      origin: 'user',
      updatedAt: NOW,
      lastTurn: { reason: 'end_turn', endedAt: NOW - 60_000 },
    },
    session: { queuePaused: true, queue: queuedMsg },
    entries: [
      { id: 'u-1', kind: 'user', createdAt: NOW - 70_000, content: [{ type: 'text', text: 'Done' }] },
      { id: 't-1', kind: 'turn_end', createdAt: NOW - 60_000, stopReason: 'end_turn', durationMs: 1000 },
    ],
  });
  const idleChoices = resolveSwitchAgentTargets({
    summary: idleOpen.summary,
    currentAgentId: 'claude-code',
    allAgents: idleAgents.allAgents ?? [],
    liveAgents: idleAgents.agents ?? [],
    agentOptions: [],
    providers: [],
    agentProviders: {},
    language: 'en',
  });
  assert.deepEqual(
    resolveSwitchAgentExecution({
      source: 'limit_card',
      selectedAgentId: 'codex',
      choices: idleChoices,
      queuePaused: idleOpen.thread.queuePaused,
      queuedCount: idleOpen.thread.queuedMessages.length,
      hostVersion: '0.2.0',
    }),
    { kind: 'stage', agentId: 'codex' },
  );

  // 5. Bilingual warning copy explains handling the queue or updating the host.
  assert.ok(legacyPausedQueueRetryBlockedText('en').includes('update Yuyu Code'));
  assert.ok(legacyPausedQueueRetryBlockedText('zh-CN').includes('升级'));
  assert.ok(switchAgentLegacyQueueFootText('en').includes('paused queued messages'));
  assert.ok(switchAgentLegacyQueueFootText('zh-CN').includes('已暂停的排队消息'));
});


test('#2456: MCP notice cards decode mcpServer leniently and open the server on this session host', () => {
  const wire = makeWire('host-studio', 'Studio');
  const opened = openSessionFromWire(wire, {
    summary: {
      id: 's-mcp',
      agentId: 'codex',
      projectPath: '/repo',
      status: 'running',
      origin: 'user',
      updatedAt: NOW,
    },
    session: {},
    entries: [
      {
        id: 'n-held',
        kind: 'notice',
        createdAt: NOW - 9000,
        severity: 'warning',
        title: 'Context7 has 2 tools held',
        description: 'Open Context7 in Marketplace to review changes.',
        mcpServer: { id: 'io.github.upstash/context7', why: 'held' },
      },
      {
        id: 'n-key',
        kind: 'notice',
        createdAt: NOW - 8000,
        severity: 'warning',
        title: 'Linear is not available in this session',
        description: 'Fill in API key on the server page.',
        mcpServer: { id: 'linear', why: 'key' },
      },
      {
        id: 'n-sign-in',
        kind: 'notice',
        createdAt: NOW - 7000,
        severity: 'warning',
        title: 'GitHub is not available in this session',
        description: 'Sign in on the server page.',
        mcpServer: { id: 'github', why: 'sign-in' },
      },
      {
        id: 'n-failed',
        kind: 'notice',
        createdAt: NOW - 6000,
        severity: 'warning',
        title: 'Sentry did not connect',
        description: 'Open Sentry in Marketplace.',
        mcpServer: { id: 'sentry', why: 'failed' },
      },
      {
        id: 'n-unknown-why',
        kind: 'notice',
        createdAt: NOW - 5000,
        severity: 'warning',
        title: 'Future MCP reason',
        mcpServer: { id: 'future-srv', why: 'rate-limited' },
      },
      {
        id: 'n-missing-why',
        kind: 'notice',
        createdAt: NOW - 4500,
        severity: 'warning',
        title: 'Missing why',
        mcpServer: { id: 'no-why-srv' },
      },
      {
        id: 'n-bad-why',
        kind: 'notice',
        createdAt: NOW - 4200,
        severity: 'warning',
        title: 'Bad why type',
        mcpServer: { id: 'bad-why-srv', why: 42 },
      },
      {
        id: 'n-old-host',
        kind: 'notice',
        createdAt: NOW - 4000,
        severity: 'warning',
        title: 'Older computer notice without mcpServer',
      },
      {
        id: 'n-empty-id',
        kind: 'notice',
        createdAt: NOW - 3000,
        severity: 'warning',
        title: 'Empty id',
        mcpServer: { id: '   ', why: 'held' },
      },
      {
        id: 'n-nonstring-id',
        kind: 'notice',
        createdAt: NOW - 2000,
        severity: 'warning',
        title: 'Non-string id',
        mcpServer: { id: 123, why: 'key' },
      },
      {
        id: 'n-bad-shape',
        kind: 'notice',
        createdAt: NOW - 1000,
        severity: 'warning',
        title: 'Bad mcpServer shape',
        mcpServer: 'not-an-object',
      },
    ],
  });

  const byId = new Map(opened.thread.entries.map(e => [e.id, e]));
  assert.equal(opened.thread.entries.length, 11);
  assert.deepEqual(byId.get('n-held')?.mcpServer, { id: 'io.github.upstash/context7', why: 'held' });
  assert.deepEqual(byId.get('n-key')?.mcpServer, { id: 'linear', why: 'key' });
  assert.deepEqual(byId.get('n-sign-in')?.mcpServer, { id: 'github', why: 'sign-in' });
  assert.deepEqual(byId.get('n-failed')?.mcpServer, { id: 'sentry', why: 'failed' });
  assert.deepEqual(byId.get('n-unknown-why')?.mcpServer, { id: 'future-srv', why: 'other' });
  assert.deepEqual(byId.get('n-missing-why')?.mcpServer, { id: 'no-why-srv', why: 'other' });
  assert.deepEqual(byId.get('n-bad-why')?.mcpServer, { id: 'bad-why-srv', why: 'other' });
  assert.equal(byId.get('n-old-host')?.mcpServer, undefined);
  assert.equal(byId.get('n-empty-id')?.mcpServer, undefined);
  assert.equal(byId.get('n-nonstring-id')?.mcpServer, undefined);
  assert.equal(byId.get('n-bad-shape')?.mcpServer, undefined);

  const stub = () => {};
  const noticeMod = load('components/NoticeCard.ets', {
    ...kit,
    ...sessionRecoveryText,
    ...serverCopy,
    pasteboard: { MIMETYPE_TEXT_PLAIN: 'text/plain', createData: stub, getSystemPasteboard: () => ({ setData: async () => {} }) },
    scaledFont: n => n,
  });
  const NoticeCard = noticeMod.NoticeCard;
  const palette = {
    dangerTint: '#1', warningTint: '#2', subtle: '#3', dangerBorder: '#4', line: '#5',
    dangerStrong: '#6', warning: '#7', ink2: '#8', threadInk: '#9', ink: '#a', card: '#b',
    primaryInk: '#c', primaryBg: '#d',
  };

  function renderNotice(entry, lang, extra = {}) {
    const clicks = [];
    const view = Object.assign(Object.create(NoticeCard.struct.prototype), {
      entry,
      actions: extra.actions,
      actionBusy: false,
      detailText: '',
      showStartOver: false,
      startOverBusy: false,
      canSwitchAgent: false,
      backupName: '',
      palette,
      lang,
      textSizeIndex: 2,
      isDark: false,
      copied: false,
      copiedTimer: -1,
      onRetry: extra.onRetry ?? (() => {}),
      onResume: () => {},
      onSwitchAgent: () => {},
      onRetryWithBackup: () => {},
      onViewUsage: () => {},
      onOpenMcpServer: extra.omitOpen ? undefined : (serverId => clicks.push(serverId)),
    });
    const buttons = controls(view);
    const buttonSets = all(view, 'Button');
    return { buttons, buttonSets, clicks };
  }

  const expectedLabels = [
    ['n-held', 'io.github.upstash/context7', 'Review changes', '查看改动'],
    ['n-key', 'linear', 'Fill in', '去填写'],
    ['n-sign-in', 'github', 'Sign in', '去登录'],
    ['n-failed', 'sentry', 'Open server', '打开服务器'],
    ['n-unknown-why', 'future-srv', 'Open server', '打开服务器'],
    ['n-missing-why', 'no-why-srv', 'Open server', '打开服务器'],
    ['n-bad-why', 'bad-why-srv', 'Open server', '打开服务器'],
  ];

  for (const [entryId, serverId, enLabel, zhLabel] of expectedLabels) {
    const entry = byId.get(entryId);
    const en = renderNotice(entry, 'en');
    assert.equal(en.buttons.length, 1, `${entryId} (en) should render 1 button`);
    assert.equal(en.buttons[0].label, `mcp ${enLabel}`);
    assert.ok((en.buttonSets[0]?.accessibilityText?.[0] ?? '').includes(enLabel));
    en.buttons[0].press();
    assert.deepEqual(en.clicks, [serverId]);

    const zh = renderNotice(entry, 'zh-CN');
    assert.equal(zh.buttons.length, 1, `${entryId} (zh) should render 1 button`);
    assert.equal(zh.buttons[0].label, `mcp ${zhLabel}`);
    assert.ok((zh.buttonSets[0]?.accessibilityText?.[0] ?? '').includes(zhLabel));
  }

  for (const entryId of ['n-old-host', 'n-empty-id', 'n-nonstring-id', 'n-bad-shape']) {
    const rendered = renderNotice(byId.get(entryId), 'en');
    assert.equal(rendered.buttons.length, 0, `${entryId} should not render a button`);
  }

  // Without an onOpenMcpServer callback (e.g. BotChatPage without Index callback), do not render a dead button.
  assert.equal(renderNotice(byId.get('n-held'), 'en', { omitOpen: true }).buttons.length, 0);

  // Existing recovery buttons stay intact alongside an MCP button.
  let retried = 0;
  const both = renderNotice(byId.get('n-failed'), 'en', {
    actions: { primaryAction: 'retry', showUsageAction: false, showCopyDetails: true, allowAgentSwitch: false },
    onRetry: () => { retried++; },
  });
  assert.deepEqual(both.buttons.map(b => b.label), ['refresh Retry', 'copy Copy details', 'mcp Open server']);
  both.buttons[0].press();
  both.buttons[2].press();
  assert.equal(retried, 1);
  assert.deepEqual(both.clicks, ['sentry']);

  // ThreadEntryView passes the session's hostId and serverId through to onOpenMcpServer.
  let capturedNoticeProps;
  const threadViewMod = load('components/ThreadEntryView.ets', {
    ...kit,
    NoticeCard: props => { capturedNoticeProps = props; },
    pasteboard: { MIMETYPE_TEXT_PLAIN: 'text/plain', createData: stub, getSystemPasteboard: () => ({ setData: async () => {} }) },
    resolveProtectedPalette: p => p,
    sessionStrings: () => ({ skip: 'Skip' }),
    scaledFont: n => n,
    evaluateAnswerOutcome: stub,
    formatRequestAnswerError: stub,
    ANSWER_WAIT_OPACITY: 0.5,
  });
  const openedTargets = [];
  const rowView = Object.assign(Object.create(threadViewMod.ThreadEntryView.struct.prototype), {
    row: { id: 'n-held', kind: 'notice', entries: [byId.get('n-held')] },
    anchorId: 'a1',
    searchTarget: false,
    searchHit: null,
    palette,
    strings: { language: 'en', questionSubmitted: 'Submitted' },
    textSizeIndex: 2,
    isDark: false,
    canEdit: false,
    canFork: false,
    online: true,
    hostName: 'Studio',
    agentName: 'Codex',
    takeoverAgentName: '',
    sessionId: 'host-studio/s-mcp',
    hostId: 'host-studio',
    isSubagentSession: false,
    parentAgentName: '',
    pickNames: [],
    blobUrls: {},
    blobsRevision: 0,
    noticeActions: undefined,
    noticeActionBusy: false,
    noticeCanSwitchAgent: false,
    noticeBackupName: '',
    agentOptions: [],
    providers: [],
    hostAgents: [],
    expanded: false,
    canExpand: false,
    userBubbleAvailableWidthVp: 0,
    onEditFromHere: stub,
    onForkFromEntry: stub,
    onEnsureBlob: stub,
    onRetryNotice: stub,
    onResumeNotice: stub,
    onSwitchAgentNotice: stub,
    onRetryNoticeWithBackup: stub,
    onViewUsageNotice: stub,
    onOpenMcpServer: (hId, sId) => openedTargets.push([hId, sId]),
  });
  controls(rowView);
  assert.equal(typeof capturedNoticeProps?.onOpenMcpServer, 'function');
  capturedNoticeProps.onOpenMcpServer('io.github.upstash/context7');
  assert.deepEqual(openedTargets, [['host-studio', 'io.github.upstash/context7']]);
});
