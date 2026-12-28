import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isSameLocalDay,
  isUnseenBotFailure,
  resolveBotContactSubtitle,
} from '../main/ets/model/BotTaskHelpers.ts';

const LABELS = {
  needsApproval: 'Needs approval',
  working: 'Working',
  waitingHost: 'Waiting for computer',
  failed: 'Failed',
  paused: 'Paused',
  ready: 'Ready',
};

const TODAY_NOON = new Date(2026, 11, 26, 12, 0, 0).getTime();

function makeBot(over = {}) {
  return {
    id: 'b-1',
    hostId: 'h-1',
    name: 'Dev Bot',
    handle: 'dev',
    description: 'Handles nightly checks',
    avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
    agentId: 'codex',
    scope: { level: 'commands', web: true },
    limits: { maxConcurrent: null, maxDaily: null, timeLimitMinutes: null, maxUnattendedRounds: null },
    targetMode: 'local',
    targets: [],
    roleMarkdown: '',
    status: 'idle',
    paused: false,
    activeCount: 0,
    needsYouCount: 0,
    unread: false,
    createdAt: TODAY_NOON - 86_400_000,
    updatedAt: TODAY_NOON - 30_000,
    ...over,
  };
}

function makeReq(over = {}) {
  return {
    id: 'req-1',
    hostId: 'h-1',
    botId: 'b-1',
    title: 'Nightly build',
    prompt: 'run tests',
    source: { kind: 'main' },
    targetHostName: 'Mac',
    targetPlatform: 'darwin',
    projectPath: '/repo',
    projectName: 'repo',
    agentId: 'codex',
    scope: { level: 'commands', web: true },
    worktree: false,
    status: 'failed',
    error: 'Exit code 1',
    createdAt: TODAY_NOON - 60_000,
    updatedAt: TODAY_NOON - 30_000,
    endedAt: TODAY_NOON - 30_000,
    ...over,
  };
}

test('resolveBotContactSubtitle shows Failed only for unseen failures from today', () => {
  const bot = makeBot();

  const unseen = makeReq({ id: 'r-unseen', failureSeen: false });
  assert.equal(isUnseenBotFailure(unseen), true);
  assert.deepEqual(resolveBotContactSubtitle(bot, [unseen], LABELS, TODAY_NOON), {
    prefix: 'Failed',
    text: 'Exit code 1',
    attention: true,
  });

  // Once the failure is seen, drop the red [Failed] prefix and fall back to normal text.
  const seen = makeReq({ id: 'r-seen', failureSeen: true });
  assert.equal(isUnseenBotFailure(seen), false);
  assert.deepEqual(resolveBotContactSubtitle(bot, [seen], LABELS, TODAY_NOON), {
    prefix: null,
    text: 'Nightly build',
    attention: false,
  });

  // Older hosts omit failureSeen and must be treated as seen.
  const legacy = makeReq({ id: 'r-legacy' });
  assert.equal(isUnseenBotFailure(legacy), false);
  assert.deepEqual(resolveBotContactSubtitle(bot, [legacy], LABELS, TODAY_NOON), {
    prefix: null,
    text: 'Nightly build',
    attention: false,
  });
});

test('resolveBotContactSubtitle clears an unseen failure across local midnight', () => {
  const bot = makeBot();
  const lateYesterday = new Date(2026, 11, 25, 23, 59, 59).getTime();
  const earlyToday = new Date(2026, 11, 26, 0, 0, 1).getTime();

  assert.equal(isSameLocalDay(lateYesterday, lateYesterday), true);
  assert.equal(isSameLocalDay(lateYesterday, earlyToday), false);

  const failedYesterday = makeReq({
    id: 'r-yday',
    failureSeen: false,
    endedAt: lateYesterday,
    updatedAt: lateYesterday,
  });

  // Still visible just before midnight on the same day.
  assert.deepEqual(resolveBotContactSubtitle(bot, [failedYesterday], LABELS, lateYesterday), {
    prefix: 'Failed',
    text: 'Exit code 1',
    attention: true,
  });

  // Cleared right after local midnight.
  assert.deepEqual(resolveBotContactSubtitle(bot, [failedYesterday], LABELS, earlyToday), {
    prefix: null,
    text: 'Nightly build',
    attention: false,
  });
});

test('resolveBotContactSubtitle gives way to newer finished work and keeps newer failures', () => {
  const bot = makeBot();
  const failedEarlier = makeReq({
    id: 'r-fail',
    title: 'Broken build',
    error: 'Lint failed',
    failureSeen: false,
    endedAt: TODAY_NOON - 20_000,
    updatedAt: TODAY_NOON - 20_000,
  });
  const deliveredLater = makeReq({
    id: 'r-done',
    title: 'Fresh deploy',
    status: 'delivered',
    summary: 'Deployed cleanly',
    error: undefined,
    endedAt: TODAY_NOON - 10_000,
    updatedAt: TODAY_NOON - 10_000,
  });

  assert.deepEqual(resolveBotContactSubtitle(bot, [failedEarlier, deliveredLater], LABELS, TODAY_NOON), {
    prefix: null,
    text: 'Deployed cleanly',
    attention: false,
  });

  // Even if the newer finished work was archived, the older unseen failure stays suppressed.
  const archivedDeliveredLater = makeReq({
    ...deliveredLater,
    id: 'r-done-archived',
    archivedAt: TODAY_NOON - 5_000,
  });
  assert.deepEqual(resolveBotContactSubtitle(bot, [failedEarlier, archivedDeliveredLater], LABELS, TODAY_NOON), {
    prefix: null,
    text: 'Broken build',
    attention: false,
  });

  // A failure newer than the latest finished work still shows [Failed].
  const deliveredEarlier = makeReq({
    id: 'r-done-old',
    title: 'Old deploy',
    status: 'delivered',
    summary: 'Old deploy done',
    error: undefined,
    endedAt: TODAY_NOON - 40_000,
    updatedAt: TODAY_NOON - 40_000,
  });
  assert.deepEqual(resolveBotContactSubtitle(bot, [deliveredEarlier, failedEarlier], LABELS, TODAY_NOON), {
    prefix: 'Failed',
    text: 'Lint failed',
    attention: true,
  });

  // A retried (superseded) failure must not show [Failed].
  const supersededFail = makeReq({
    id: 'r-try-1',
    taskId: 'task-1',
    attempt: 1,
    failureSeen: false,
    supersededBy: 'r-try-2',
    endedAt: TODAY_NOON - 15_000,
    updatedAt: TODAY_NOON - 15_000,
  });
  const retryDone = makeReq({
    id: 'r-try-2',
    taskId: 'task-1',
    attempt: 2,
    status: 'delivered',
    summary: 'Retry succeeded',
    error: undefined,
    endedAt: TODAY_NOON - 10_000,
    updatedAt: TODAY_NOON - 10_000,
  });
  assert.deepEqual(resolveBotContactSubtitle(bot, [supersededFail, retryDone], LABELS, TODAY_NOON), {
    prefix: null,
    text: 'Retry succeeded',
    attention: false,
  });
});

test('resolveBotContactSubtitle preserves waiting, working, and bot fallbacks', () => {
  const bot = makeBot({ title: '', description: 'Bot bio' });
  const unseen = makeReq({ id: 'r-fail', failureSeen: false, title: '', error: 'Boom' });
  const waiting = makeReq({
    id: 'r-wait',
    status: 'waiting_user',
    title: 'Approve PR',
    projectName: 'kettu',
    error: undefined,
    updatedAt: TODAY_NOON - 40_000,
  });
  assert.deepEqual(resolveBotContactSubtitle(bot, [unseen, waiting], LABELS, TODAY_NOON), {
    prefix: 'Needs approval',
    text: 'kettu · Approve PR',
    attention: true,
  });

  // Seen failure with empty title falls back to bot description.
  const seenNoTitle = makeReq({ id: 'r-seen-empty', failureSeen: true, title: '', error: 'Boom' });
  assert.deepEqual(resolveBotContactSubtitle(bot, [seenNoTitle], LABELS, TODAY_NOON), {
    prefix: null,
    text: 'Bot bio',
    attention: false,
  });
});
