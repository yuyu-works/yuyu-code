import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canGrantRoutineAccess,
  encodeRoutineUpdateChanges,
  executeRoutineFullAccessGrant,
  hasRoutineFullAccess,
  matchesRoutineScopeContext,
  parseRoutine,
  parseRoutineChangeEntry,
  shouldShowRoutineFullAccess,
} from '../../../entry/src/main/ets/state/RoutineProtocol.ts';
import * as kit from '../main/ets/index.ts';
import { controls, load, open, textOn } from './ets-page.mjs';
import { openApp } from '../../../entry/src/test/app-store.mjs';
import { HostSessions } from '../../../entry/src/main/ets/state/HostSessions.ts';
import { appStoreFallbackError } from '../../../entry/src/main/ets/state/LanguagePreferenceSync.ts';
import { rpcFailureWords } from '../../../entry/src/main/ets/yuyu/YuyuServerCopy.ts';
import { parseHostSettings } from '../../../entry/src/main/ets/state/HostAdminProtocol.ts';
import { routinePermissionModeLabel, yuyuRoutineText } from '../../../entry/src/main/ets/yuyu/YuyuRoutineText.ts';
import {
  buildDuplicateRoutineDraft,
  duplicateRoutineName,
  resolveNewRoutineSubmitDraft,
  ROUTINE_NAME_CHARS,
  isRoutineAgentAllowed,
  isRunActive,
  isRunFailed,
  nextRoutineToRun,
  nextScheduleRuns,
  offRoutines,
  onRoutines,
  openRequestFromEntry,
  parseCron,
  routineActivity,
  routineChangeNeedsFullAccessAuth,
  routineChangeOutside,
  routineChangePromptHidden,
  routineRowStatus,
  scheduleProblem,
  schedulesEqual,
  standardRoutineSchedule,
} from '../main/ets/index.ts';

test('routine refresh explains a damaged or newer file and keeps the last list', async () => {
  const { store } = openApp(new Map(), { appStoreFallbackError, rpcFailureWords });
  const { RoutinesTabView } = load('pages/RoutinesTabView.ets', { ...kit, ...load('theme/RoutineStrings.ets') });
  const page = open(RoutinesTabView, { store, palette: {}, lang: 'en' });
  store.selectedHostId = 'h1';
  store.routines = [{ hostId: 'h1', id: 'saved', enabled: false }];
  let problem;
  const published = [];
  const client = new HostSessions('h1', 'Mac', async raw => {
    const { id } = JSON.parse(raw);
    client.receive({ type: 'response', id, result: { routines: [], problem } });
  }, update => published.push(update));
  store.clients.set('h1', client);
  for (const [reason, en, zh] of [['corrupt', /damaged|corrupt/i, /损坏/], ['newer', /newer/i, /版本/]]) {
    problem = { reason, backup: null };
    page.lang = 'en';
    store.effectiveAppLanguage = () => page.lang;
    await page.doRefresh();
    assert.match(textOn(page), en);
    assert.equal(published.at(-1).error.reason, reason);
    assert.ok(!published.at(-1).error.unreadable);
    page.lang = 'zh-CN';
    store.refreshLocalizedFallbackErrors();
    assert.match(textOn(page), zh);
    assert.equal(store.routines[0].id, 'saved');
  }
  problem = { reason: 42 };
  await page.doRefresh();
  assert.match(textOn(page), /无法解析/);
  assert.equal(published.length, 2);
  assert.equal(store.routines[0].id, 'saved');
  client.close();
});

test('Full access requires the same live Bot routine, commands and a supporting host', () => {
  const rt = parseRoutine(
    {
      id: 'daily',
      botId: 'review',
      prompt: 'Check PRs',
      projectPath: '/repo/a',
      agentId: 'claude-code',
      scope: { level: 'commands', web: false },
    },
    'host',
  );
  const features = ['bot-routine-full-access'];
  assert.equal(canGrantRoutineAccess(rt, rt, features), true);
  assert.equal(canGrantRoutineAccess(rt, rt, []), false);
  for (const botId of [undefined, '', ' ']) {
    const plain = { ...rt, botId };
    assert.equal(canGrantRoutineAccess(plain, plain, features), false);
  }
  for (const patch of [
    { hostId: 'two' },
    { id: 'later' },
    { updatedAt: 42 },
    { botId: 'other' },
    { prompt: 'Modified prompt' },
    { projectPath: '/repo/b' },
    { agentId: 'codex' },
    { scope: { level: 'edit', web: false } },
    { scope: { level: 'commands', web: true } },
    { botFullAccess: true },
  ]) {
    assert.equal(canGrantRoutineAccess(rt, { ...rt, ...patch }, features), false);
  }
});

test('executeRoutineFullAccessGrant re-fetches from host and rejects stale targets or refresh failures', async () => {
  const rt = parseRoutine(
    {
      id: 'daily',
      botId: 'review',
      prompt: 'Check PRs',
      projectPath: '/repo/a',
      agentId: 'claude-code',
      scope: { level: 'commands', web: true },
    },
    'host',
  );
  const features = ['bot-routine-full-access'];

  for (const patch of [
    { prompt: 'Run untrusted command' },
    { projectPath: '/repo/other' },
    { botId: 'other-bot' },
    { agentId: 'codex' },
    { scope: { level: 'read', web: true } },
    { updatedAt: 99 },
  ]) {
    let submitted = 0;
    const outcome = await executeRoutineFullAccessGrant(rt, {
      isReady: () => true,
      currentRoutine: () => rt,
      features: () => features,
      verify: async () => true,
      fetchFresh: async () => ({ ...rt, ...patch }),
      submit: async () => { submitted += 1; },
    });
    assert.equal(outcome, 'target_changed');
    assert.equal(submitted, 0);
  }

  let submittedOnErr = 0;
  assert.equal(
    await executeRoutineFullAccessGrant(rt, {
      isReady: () => true,
      currentRoutine: () => rt,
      features: () => features,
      verify: async () => true,
      fetchFresh: async () => { throw new Error('timeout'); },
      submit: async () => { submittedOnErr += 1; },
    }),
    'aborted',
  );
  assert.equal(submittedOnErr, 0);

  let submittedOnDeleted = 0;
  assert.equal(
    await executeRoutineFullAccessGrant(rt, {
      isReady: () => true,
      currentRoutine: () => rt,
      features: () => features,
      verify: async () => true,
      fetchFresh: async () => undefined,
      submit: async () => { submittedOnDeleted += 1; },
    }),
    'aborted',
  );
  assert.equal(submittedOnDeleted, 0);

  const submittedPatches = [];
  assert.equal(
    await executeRoutineFullAccessGrant(rt, {
      isReady: () => true,
      currentRoutine: () => rt,
      features: () => features,
      verify: async () => true,
      fetchFresh: async () => ({ ...rt }),
      submit: async (patch) => { submittedPatches.push(patch); },
    }),
    'submitted',
  );
  assert.deepEqual(submittedPatches, [{ scope: { level: 'commands', web: true }, botFullAccess: true }]);
});

test('Full access display preserves granted state while offline and hides on legacy hosts', () => {
  const granted = parseRoutine(
    { id: 'daily', botId: 'review', scope: { level: 'commands', web: false }, botFullAccess: true },
    'host',
  );
  const ungranted = { ...granted, botFullAccess: undefined };
  const plain = { ...ungranted, botId: undefined };
  const read = { ...granted, scope: { level: 'read', web: false } };
  const features = ['bot-routine-full-access'];

  assert.equal(hasRoutineFullAccess(granted), true);
  assert.equal(hasRoutineFullAccess(ungranted), false);
  assert.equal(hasRoutineFullAccess(read), false);

  assert.equal(shouldShowRoutineFullAccess(granted, true, features), true);
  assert.equal(shouldShowRoutineFullAccess(ungranted, true, features), true);
  assert.equal(shouldShowRoutineFullAccess(plain, true, features), false);
  assert.equal(shouldShowRoutineFullAccess(read, true, features), false);

  // Online legacy host hides Full access.
  assert.equal(shouldShowRoutineFullAccess(granted, true, []), false);
  assert.equal(shouldShowRoutineFullAccess(ungranted, true, []), false);

  // Offline host preserves already-granted Full access state (read-only) instead of collapsing to Commands.
  assert.equal(shouldShowRoutineFullAccess(granted, false, []), true);
  assert.equal(shouldShowRoutineFullAccess(ungranted, false, []), false);
  assert.equal(shouldShowRoutineFullAccess(plain, false, []), false);

  assert.match(yuyuRoutineText('en').fullAccessConfirmMessage, /without asking/);
  assert.match(yuyuRoutineText('zh-CN').fullAccessConfirmMessage, /不再询问/);
  assert.equal(yuyuRoutineText('zh-CN').routineChangedReconfirm, '任务已被修改，请重新确认');
});

test('Bot routine grants survive decoding and unrelated patches omit the grant', () => {
  const scope = { level: 'commands', web: true };
  const raw = { id: 'daily', botId: 'review', scope, botFullAccess: true };
  assert.equal(parseRoutine(raw, 'host').botFullAccess, true);
  assert.equal(parseRoutine({ ...raw, botFullAccess: false }, 'host').botFullAccess, false);
  assert.equal(parseRoutine({ ...raw, botFullAccess: 'true' }, 'host').botFullAccess, undefined);
  for (const patch of [{ name: 'New' }, { enabled: false }, { scope: { ...scope, web: false } }]) {
    assert.deepEqual(encodeRoutineUpdateChanges(patch), patch);
  }
  assert.deepEqual(encodeRoutineUpdateChanges({ scope, botFullAccess: true }), { scope, botFullAccess: true });
  for (const level of ['commands', 'edit', 'read']) {
    const patch = { scope: { level, web: true }, botFullAccess: false };
    assert.deepEqual(encodeRoutineUpdateChanges(patch), patch);
    if (level !== 'commands') {
      assert.deepEqual(encodeRoutineUpdateChanges({ ...patch, botFullAccess: true }), patch);
    }
  }
});

test('Schedule cron parsing, macros, validation, and next runs match iOS Schedule.swift', () => {
  const daily = parseCron('@daily');
  assert.ok(daily.cron);
  assert.deepEqual(daily.cron.minutes, [0]);
  assert.deepEqual(daily.cron.hours, [0]);

  const badMacro = parseCron('@everyhour');
  assert.equal(badMacro.problem?.kind, 'format');
  assert.equal(badMacro.problem?.field, 'expression');

  const tooFrequent = scheduleProblem({ kind: 'cron', expression: '*/2 * * * *' }, Date.UTC(2026, 0, 1, 0, 0), 0);
  assert.equal(tooFrequent?.kind, 'frequent');
  assert.equal(tooFrequent?.field, 'minute');

  const validCron = { kind: 'cron', expression: '0 9 * * mon-fri' };
  const nowUtc = Date.UTC(2026, 0, 1, 0, 0); // Thursday 2026-01-01
  assert.equal(scheduleProblem(validCron, nowUtc, 0), undefined);
  const runs = nextScheduleRuns(validCron, nowUtc, 3, Number.POSITIVE_INFINITY, 0);
  assert.equal(runs.length, 3);
  assert.equal(runs[0].at, Date.UTC(2026, 0, 1, 9, 0)); // Thu
  assert.equal(runs[1].at, Date.UTC(2026, 0, 2, 9, 0)); // Fri
  assert.equal(runs[2].at, Date.UTC(2026, 0, 5, 9, 0)); // Mon
});

test('Schedule once, every, and weekly validation and next runs', () => {
  const now = Date.UTC(2026, 5, 10, 10, 0);
  assert.equal(scheduleProblem({ kind: 'once', at: '2026-06-10T09:00' }, now, 0)?.kind, 'past');
  assert.equal(scheduleProblem({ kind: 'once', at: '2026-06-10T11:30' }, now, 0), undefined);
  const onceRuns = nextScheduleRuns({ kind: 'once', at: '2026-06-10T11:30' }, now, 3, Number.POSITIVE_INFINITY, 0);
  assert.equal(onceRuns.length, 1);
  assert.equal(onceRuns[0].at, Date.UTC(2026, 5, 10, 11, 30));

  assert.equal(scheduleProblem({ kind: 'every', minutes: 3, from: now }, now, 0)?.kind, 'range');
  assert.equal(scheduleProblem({ kind: 'every', minutes: 60, from: now }, now, 0), undefined);
  const everyRuns = nextScheduleRuns({ kind: 'every', minutes: 60, from: now }, now, 2, Number.POSITIVE_INFINITY, 0);
  assert.deepEqual(everyRuns.map((r) => r.at), [now + 3_600_000, now + 7_200_000]);

  assert.equal(scheduleProblem({ kind: 'weekly', days: [], time: '09:00' }, now, 0)?.kind, 'empty');
  assert.equal(scheduleProblem({ kind: 'weekly', days: [1, 1], time: '09:00' }, now, 0)?.kind, 'format');
  assert.equal(scheduleProblem(standardRoutineSchedule(), now, 0), undefined);
  assert.equal(
    schedulesEqual({ kind: 'weekly', days: [5, 1], time: '09:00' }, { kind: 'weekly', days: [1, 5], time: '09:00' }),
    true,
  );
});

test('Routine status, activity, sorting, and routine_change OpenRequest classification', () => {
  const base = {
    hostId: 'h1',
    prompt: 'Check CI',
    agentId: 'claude-code',
    options: [],
    trigger: { kind: 'schedule', schedule: standardRoutineSchedule() },
    scope: { level: 'read', web: false },
    timeLimitMinutes: 60,
    enabled: true,
    createdAt: 1000,
    updatedAt: 2000,
    checkedThrough: 2000,
    state: 'on',
    unseen: { failed: 0, ended: 0 },
    sessions: 0,
  };
  const waitingRoutine = {
    ...base,
    id: 'r-wait',
    name: 'Zeta',
    nextRunAt: 9000,
    activeRun: {
      id: 'run1',
      routineId: 'r-wait',
      trigger: 'schedule',
      count: 1,
      status: 'waiting',
      startedAt: 5000,
      workingMs: 1200,
      changedFiles: [],
      seen: false,
      sessionId: 's1',
    },
  };
  const soonRoutine = { ...base, id: 'r-soon', name: 'Alpha', nextRunAt: 3000 };
  const offRoutine = { ...base, id: 'r-off', name: 'Beta', enabled: false, state: 'off', nextRunAt: undefined };
  const doneRoutine = { ...base, id: 'r-done', name: 'OneOff', enabled: false, state: 'done', nextRunAt: undefined };

  assert.equal(isRunActive('waiting'), true);
  assert.equal(isRunFailed('timed_out'), true);
  assert.equal(isRoutineAgentAllowed('claude-code:work'), true);
  assert.equal(isRoutineAgentAllowed('opencode'), false);

  assert.equal(routineActivity(waitingRoutine).kind, 'waiting');
  assert.equal(routineRowStatus(waitingRoutine).since, 6200);
  assert.equal(nextRoutineToRun([waitingRoutine, soonRoutine, offRoutine])?.id, 'r-soon');
  assert.deepEqual(onRoutines([soonRoutine, waitingRoutine, offRoutine]).map((r) => r.id), ['r-wait', 'r-soon']);
  assert.deepEqual(offRoutines([doneRoutine, offRoutine, soonRoutine]).map((r) => r.id), ['r-off', 'r-done']);

  const waitingEntry = {
    id: 'e1',
    kind: 'routine_change',
    createdAt: 1000,
    routineChange: {
      id: 'e1',
      action: 'create',
      routine: {
        name: 'Daily',
        prompt: 'Audit',
        schedule: standardRoutineSchedule(),
        agentId: 'claude-code',
        scope: { level: 'read', web: false },
        timeLimitMinutes: 60,
        enabled: true,
      },
      expiresAt: 999999,
    },
  };
  const req = openRequestFromEntry(waitingEntry);
  assert.equal(req?.kind, 'routine_change');
  assert.equal(req?.answeredInline, false);
  assert.equal(req?.closesOnExpire, true);

  const settledEntry = {
    ...waitingEntry,
    routineChange: { ...waitingEntry.routineChange, outcome: { kind: 'done', routineId: 'r1' } },
  };
  assert.equal(openRequestFromEntry(settledEntry), undefined);
});

test('A host says where its routines pause, and an older one says nothing', () => {
  const skip = {
    id: 'run-1',
    routineId: 'daily',
    trigger: 'schedule',
    status: 'skipped',
    reason: 'plan_limit',
  };
  const rt = parseRoutine(
    { id: 'daily', pausePercent: 80, lastRun: { ...skip, pausePercent: 70 } },
    'host',
  );
  assert.equal(rt.pausePercent, 80);
  assert.equal(rt.lastRun.pausePercent, 70);
  const settings = parseHostSettings({ general: { routinePausePercent: 80 } });
  assert.equal(settings.general.routinePausePercent, 80);

  const older = parseRoutine({ id: 'daily', lastRun: skip }, 'host');
  assert.equal(older.pausePercent, undefined);
  assert.equal(older.lastRun.pausePercent, undefined);
  assert.equal(parseHostSettings({ general: {} }).general.routinePausePercent, undefined);
});


test('RoutineChangeEntry decodes readRoots and hold.outside and gates folded prompt + full-access auth in card and dock', async () => {
  const longPrompt = Array.from({ length: 10 }, (_, i) => `step ${i + 1}: run \u202echeck`).join('\n');
  const parsed = parseRoutineChangeEntry({
    id: 'rc-1',
    action: 'create',
    expiresAt: 999999,
    hold: { outside: true, level: 'read' },
    routine: {
      name: 'Audit\u200bTask',
      prompt: longPrompt,
      schedule: { kind: 'weekly', days: [1], time: '09:00' },
      projectPath: '/repo/app',
      readRoots: ['/etc/hosts', '/Users/me/.ssh\u202ekeys'],
      agentId: 'claude-code',
      scope: { level: 'commands', web: false },
      permissionMode: 'full-access',
      timeLimitMinutes: 30,
      enabled: true,
    },
  });
  assert.ok(parsed !== undefined);
  assert.deepEqual(parsed.routine.readRoots, ['/etc/hosts', '/Users/me/.ssh\u202ekeys']);
  assert.equal(routineChangeOutside(parsed), true);
  assert.equal(routineChangeNeedsFullAccessAuth(parsed), true);
  assert.equal(routineChangePromptHidden(parsed, false), true);
  assert.equal(routineChangePromptHidden(parsed, true), false);

  const authPrompts = [];
  let allowAuth = false;
  const answers = [];
  const noopTracker = class {
    isGroupPending() { return false; }
    isShowingSpinner() { return false; }
    dispose() {}
    async run(_k, fn) { await fn(); }
  };
  const palette = {
    card: '#fff', subtle: '#f5f5f5', codeBlock: '#f0f0f0', ink: '#111', ink2: '#444', ink3: '#777',
    prose: '#222', primaryInk: '#fff', control: '#2563eb', controlTint: '#eff6ff', fox: '#ea580c',
    ok: '#15803d', warning: '#b45309', warningTint: '#fef3c7', danger: '#cc0000', dangerStrong: '#aa0000',
    dangerTint: '#ffeeee', dangerBorder: '#ffaaaa', attRing: '#f59e0b', threadText: '#111', threadMuted: '#666',
  };
  const parts = {
    ...kit,
    routinePermissionModeLabel,
    yuyuRoutineText,
    MONO_FONT_FAMILY: 'monospace',
    scaledFont: (s) => s,
    PendingActionTracker: noopTracker,
    showAppToast: () => {},
    pendingErrorMessage: () => 'error',
    copyPlainText: () => {},
    TurnDots: () => {},
    securityLock: {
      confirmRoutineFullAccess: async (title) => {
        authPrompts.push(title);
        return allowAuth;
      },
    },
  };
  for (const path of [
    'theme/RequestStrings.ets',
    'theme/RoutineStrings.ets',
    'components/RequestCardParts.ets',
    'components/PermissionTargetBox.ets',
    'components/RoutineChangeCards.ets',
  ]) {
    Object.assign(parts, load(path, parts));
  }
  const { RoutineChangeCard, RoutineChangeDock } = parts;
  const store = {
    requiresApprovalVerification: () => false,
    textSizeIndex: 2,
    reduceMotion: false,
    agentDisplayName: (_h, a) => a,
    formatModelChoiceLabel: (_h, a, model) => kit.formatModelChoiceLabel(a, model, [], []),
    formatEffortChoiceLabel: (_h, a, model, effort) => kit.formatEffortChoiceLabel(a, model, effort, [], []),
    answerRoutineChange: async (sid, eid, decision) => {
      answers.push({ sid, eid, decision });
    },
  };

  // Inline thread card: readRoots, hold.outside, hidden chars visible, confirm expands first then verifies full access
  const card = open(RoutineChangeCard, {
    store,
    sessionId: 's1',
    hostId: 'h1',
    entry: parsed,
    palette,
    lang: 'zh-CN',
    answersInDock: false,
  });
  const initialCardText = textOn(card);
  assert.match(initialCardText, /来自外面的消息/);
  assert.match(initialCardText, /\/etc\/hosts/);
  assert.match(initialCardText, /\[U\+202E\]/);
  assert.match(initialCardText, /\[U\+200B\]/);
  assert.match(initialCardText, /step 1:/);
  assert.doesNotMatch(initialCardText, /step 10:/);

  const pressBtn = async (page, label) => {
    const ctrl = controls(page).find((c) => c.label.includes(label));
    assert.ok(ctrl, `expected control "${label}", got: ${controls(page).map((c) => c.label).join(' | ')}`);
    ctrl.press();
    await new Promise(setImmediate);
  };

  // 1st Confirm tap while folded: expands prompt without answering or authenticating
  await pressBtn(card, '创建定时任务');
  assert.equal(answers.length, 0);
  assert.equal(authPrompts.length, 0);
  assert.match(textOn(card), /step 10:/);

  // 2nd Confirm tap with auth denied: calls confirmRoutineFullAccess and blocks submit
  await pressBtn(card, '创建定时任务');
  assert.equal(authPrompts.length, 1);
  assert.equal(answers.length, 0);

  // 3rd Confirm tap with auth allowed: submits confirm
  allowAuth = true;
  await pressBtn(card, '创建定时任务');
  assert.equal(authPrompts.length, 2);
  assert.deepEqual(answers, [{ sid: 's1', eid: 'rc-1', decision: 'confirm' }]);

  // Dock variant: folded prompt also expands first, full access verifies, decline is never blocked
  const dockDecisions = [];
  allowAuth = false;
  const dock = open(RoutineChangeDock, {
    store,
    sessionId: 's1',
    hostId: 'h1',
    entry: parsed,
    palette,
    lang: 'zh-CN',
    busy: false,
    onDecision: (d) => dockDecisions.push(d),
  });
  assert.doesNotMatch(textOn(dock), /step 10:/);
  // Decline works immediately even while folded and auth failing
  await pressBtn(dock, '拒绝');
  assert.deepEqual(dockDecisions, ['decline']);
  // Confirm while folded expands prompt instead of calling onDecision
  await pressBtn(dock, '创建定时任务');
  assert.deepEqual(dockDecisions, ['decline']);
  assert.match(textOn(dock), /step 10:/);
  // Confirm after expand checks confirmRoutineFullAccess (denied -> blocked)
  await pressBtn(dock, '创建定时任务');
  assert.equal(authPrompts.length, 3);
  assert.deepEqual(dockDecisions, ['decline']);
  // Confirm with auth allowed -> calls onDecision('confirm')
  allowAuth = true;
  await pressBtn(dock, '创建定时任务');
  assert.equal(authPrompts.length, 4);
  assert.deepEqual(dockDecisions, ['decline', 'confirm']);

  // Both controls defer to the same request-level verification when it is on.
  store.requiresApprovalVerification = () => true;
  await pressBtn(card, '创建定时任务');
  await pressBtn(dock, '创建定时任务');
  assert.equal(authPrompts.length, 4);
  assert.equal(answers.length, 2);
  assert.deepEqual(dockDecisions, ['decline', 'confirm', 'confirm']);
});


test('buildDuplicateRoutineDraft and resolveNewRoutineSubmitDraft clamp emoji names, narrow write holds, and isolate cross-host copies', () => {
  const emojiName = duplicateRoutineName('\uD83D\uDE80'.repeat(65), '副本');
  assert.ok(emojiName.length <= ROUTINE_NAME_CHARS);
  assert.equal(emojiName.endsWith(' 副本'), true);
  assert.equal(emojiName.isWellFormed(), true);
  const emojiPrefix = emojiName.slice(0, -' 副本'.length);
  assert.ok(emojiPrefix.length > 0);
  const prefixLast = emojiPrefix.charCodeAt(emojiPrefix.length - 1);
  assert.ok(prefixLast < 0xd800 || prefixLast > 0xdbff);

  const writeHeld = parseRoutine({
    id: 'r-w', name: 'WriteHold', prompt: 'Run', agentId: 'claude-code',
    botId: 'bot-1', inheritBotAgent: true, readRoots: ['/docs'],
    permissionMode: 'auto', allowSubsessions: true, reportPolicy: 'never',
    keepAllRunSessions: true, keptRunSessions: 200,
    hold: { outside: false, level: 'write' },
    trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [2], time: '08:00', timeZone: 'UTC' } },
    scope: { level: 'commands', web: true },
  }, 'h1');
  const copy = buildDuplicateRoutineDraft(writeHeld, 'copy');
  assert.deepEqual(copy.scope, { level: 'edit', web: true });
  assert.equal(copy.permissionMode, 'accept-edits');
  assert.equal(copy.allowSubsessions, undefined);
  assert.equal(copy.keepAllRunSessions, true);
  assert.equal(copy.keptRunSessions, 200);
  assert.equal(copy.enabled, false);

  const sameHost = resolveNewRoutineSubmitDraft(
    copy, 'h1', 'h1', copy.name, copy.prompt, copy.agentId, copy.projectPath,
    copy.options, { kind: 'weekly', days: [2], time: '10:00' }, copy.scope,
    copy.timeLimitMinutes, false, false, false,
  );
  assert.equal(sameHost.botId, 'bot-1');
  assert.equal(sameHost.inheritBotAgent, true);
  assert.equal(sameHost.reportPolicy, 'never');
  assert.deepEqual(sameHost.readRoots, ['/docs']);
  assert.equal(sameHost.schedule.timeZone, 'UTC');
  assert.equal('enabled' in sameHost, false);

  const detached = resolveNewRoutineSubmitDraft(
    copy, 'h1', 'h1', copy.name, copy.prompt, 'codex', copy.projectPath,
    [], copy.schedule, copy.scope, copy.timeLimitMinutes, false, false, true,
  );
  assert.equal(detached.agentId, 'codex');
  for (const key of ['botId', 'inheritBotAgent', 'reportPolicy']) assert.equal(key in detached, false, key);
  assert.deepEqual(detached.readRoots, ['/docs']);

  const switchedHost = resolveNewRoutineSubmitDraft(
    copy, 'h1', 'h2', copy.name, copy.prompt, copy.agentId, null,
    [], { kind: 'every', minutes: 30, from: 0 }, { level: 'read', web: false },
    copy.timeLimitMinutes, false, true, false,
  );
  assert.equal(switchedHost.botId, undefined);
  assert.equal(switchedHost.inheritBotAgent, undefined);
  assert.equal(switchedHost.reportPolicy, undefined);
  assert.equal(switchedHost.readRoots, undefined);
  assert.equal(switchedHost.permissionMode, 'ask');
  assert.equal('timeZone' in switchedHost.schedule, false);

  // Unknown/future preset fails closed to ask instead of falling back to a wider scope.
  const unknownPreset = parseRoutine({
    id: 'r-future', name: 'Future', prompt: 'Run', agentId: 'claude-code',
    permissionMode: 'future-preset',
    trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
    scope: { level: 'commands', web: true },
  }, 'h1');
  assert.equal(buildDuplicateRoutineDraft(unknownPreset, 'copy').permissionMode, 'ask');
});

test('NewRoutinePage creates a form copy once without enabled, follow-up disable, or warning toast', async () => {
  const { NewRoutinePage } = load('pages/NewRoutinePage.ets', {
    ...kit,
    accountSession: { sessionGeneration: 1 },
    securityLock: { isLocked: false, lockCount: 0 },
    friendlyErrorWords: (e) => String(e),
    routineCopy: () => ({}),
    RoutineScopeRows: () => {},
    RoutineTimeLimitRow: () => {},
    RoutineWhereRows: () => {},
    ScheduleEditor: () => {},
    TurnDots: () => {},
    zoneOffset: () => () => 0,
  });
  const source = parseRoutine({
    id: 'r-orig', name: 'Daily', prompt: 'Check', agentId: 'claude-code',
    trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
    scope: { level: 'read', web: false },
    enabled: true,
  }, 'h1');
  const createdDrafts = [];
  const updateCalls = [];
  const toasts = [];
  const createdReceipts = [];
  const page = open(NewRoutinePage, {
    store: {
      hosts: [{ id: 'h1', signal: 'connected' }],
      selectedHostId: 'h1',
      hostAgentsByHost: { h1: [{ id: 'claude-code' }] },
      routineZoneByHost: {},
      isHostConnected: () => true,
      createRoutine: async (_hostId, draft) => {
        createdDrafts.push(draft);
        return { ...source, id: 'r-copy', name: draft.name, enabled: true };
      },
      updateRoutine: async (...args) => {
        updateCalls.push(args);
        throw new Error('must not call updateRoutine');
      },
      showToast: (message, _a, _b, icon) => toasts.push({ message, icon }),
    },
    duplicateFrom: source,
    palette: {},
    lang: 'zh-CN',
    onCreated: (r) => createdReceipts.push(r),
  });
  page.aboutToAppear();
  await page.submit();
  assert.equal(createdDrafts.length, 1);
  assert.equal('enabled' in createdDrafts[0], false);
  assert.equal(updateCalls.length, 0);
  assert.equal(toasts.length, 0);
  assert.equal(createdReceipts.length, 1);
  assert.equal(createdReceipts[0].id, 'r-copy');
  assert.equal(createdReceipts[0].enabled, true);
});

test('routinePermissionModeLabel and RoutineChangeCards show every preset name in EN/ZH and encodeRoutineUpdateChanges clears preset only when requested', () => {
  const scope = { level: 'commands', web: true };
  assert.equal(routinePermissionModeLabel('ask', 'en'), 'Ask each time');
  assert.equal(routinePermissionModeLabel('ask', 'zh-CN'), '每次询问');
  assert.equal(routinePermissionModeLabel('accept-edits', 'en'), 'Accept edits');
  assert.equal(routinePermissionModeLabel('accept-edits', 'zh-CN'), '接受编辑');
  assert.equal(routinePermissionModeLabel('auto', 'en'), 'Auto');
  assert.equal(routinePermissionModeLabel('auto', 'zh-CN'), '自动');
  assert.equal(routinePermissionModeLabel('full-access', 'en'), 'Full access');
  assert.equal(routinePermissionModeLabel('full-access', 'zh-CN'), '完全访问');
  assert.equal(routinePermissionModeLabel('future-preset', 'en'), 'future-preset');
  assert.equal(routinePermissionModeLabel(undefined, 'en'), undefined);
  assert.equal(routinePermissionModeLabel('', 'en'), undefined);

  // RoutineChangeCards before/after rows distinguish preset changes instead of repeating scope.
  const cardParts = {
    ...kit,
    MONO_FONT_FAMILY: 'mono',
    routinePermissionModeLabel,
    yuyuRoutineText,
    PendingActionTracker: class { isGroupPending() { return false; } isShowingSpinner() { return false; } dispose() {} async run(_k, fn) { await fn(); } },
    pendingErrorMessage: () => 'failed',
    showAppToast: () => {},
    TurnDots: () => {},
    securityLock: { confirmRoutineFullAccess: async () => true },
  };
  for (const path of ['theme/RequestStrings.ets', 'theme/RoutineStrings.ets', 'components/RequestCardParts.ets', 'components/PermissionTargetBox.ets', 'components/RoutineChangeCards.ets']) {
    Object.assign(cardParts, load(path, cardParts));
  }
  const dummyStore = {
    requiresApprovalVerification: () => false, textSizeIndex: 2, reduceMotion: false,
    agentDisplayName: (_h, a) => a, formatModelChoiceLabel: () => '', formatEffortChoiceLabel: () => '',
    answerRoutineChange: async () => {},
  };
  const renderCard = (entry, lang) => textOn(open(cardParts.RoutineChangeCard, {
    store: dummyStore, sessionId: 's1', hostId: 'h1', entry, palette: {}, lang, answersInDock: false,
  }));

  // Legacy '完全权限' branch is gone from routinePermissionLabel; it only formats scope.
  assert.equal(cardParts.routinePermissionLabel({ level: 'commands', web: false }, 'full-access', 'zh-CN'), '执行命令');
  assert.equal(cardParts.routinePermissionLabel({ level: 'commands', web: true }, 'full-access', 'zh-CN'), '执行命令 + 联网');
  assert.equal(cardParts.routinePermissionLabel({ level: 'commands', web: true }, undefined, 'en'), 'Run commands + web');

  // 1. Preset changes while scope stays identical: both preset and scope are shown.
  const presetChange = parseRoutineChangeEntry({
    kind: 'routine_change', id: 'rc-preset', action: 'update', routineId: 'r1', expiresAt: 0,
    before: { name: 'Check', prompt: 'P', schedule: { kind: 'daily', time: '09:00' }, agentId: 'codex', scope, permissionMode: 'ask', timeLimitMinutes: 60, enabled: true },
    routine: { name: 'Check', prompt: 'P', schedule: { kind: 'daily', time: '09:00' }, agentId: 'codex', scope, permissionMode: 'auto', timeLimitMinutes: 60, enabled: true },
  });
  assert.match(renderCard(presetChange, 'en'), /Ask each time · Run commands \+ web/);
  assert.match(renderCard(presetChange, 'en'), /Auto · Run commands \+ web/);
  assert.match(renderCard(presetChange, 'zh-CN'), /每次询问 · 执行命令 \+ 联网/);
  assert.match(renderCard(presetChange, 'zh-CN'), /自动 · 执行命令 \+ 联网/);

  // 2. Preset stays 'auto' while web toggles off -> on: before and after differ and after includes web/联网.
  const webToggleWithPreset = parseRoutineChangeEntry({
    kind: 'routine_change', id: 'rc-web', action: 'update', routineId: 'r1', expiresAt: 0,
    before: { name: 'Check', prompt: 'P', schedule: { kind: 'daily', time: '09:00' }, agentId: 'codex', scope: { level: 'commands', web: false }, permissionMode: 'auto', timeLimitMinutes: 60, enabled: true },
    routine: { name: 'Check', prompt: 'P', schedule: { kind: 'daily', time: '09:00' }, agentId: 'codex', scope: { level: 'commands', web: true }, permissionMode: 'auto', timeLimitMinutes: 60, enabled: true },
  });
  const webRowsZh = cardParts.buildRoutineDiffRows(webToggleWithPreset, 'h1', dummyStore, 'zh-CN');
  const webScopeRowZh = webRowsZh.find(r => r.key === 'scope');
  assert.ok(webScopeRowZh);
  assert.notEqual(webScopeRowZh.before, webScopeRowZh.after);
  assert.equal(webScopeRowZh.before, '自动 · 执行命令');
  assert.equal(webScopeRowZh.after, '自动 · 执行命令 + 联网');
  assert.match(webScopeRowZh.after, /联网/);
  const webRowsEn = cardParts.buildRoutineDiffRows(webToggleWithPreset, 'h1', dummyStore, 'en');
  const webScopeRowEn = webRowsEn.find(r => r.key === 'scope');
  assert.equal(webScopeRowEn.before, 'Auto · Run commands');
  assert.equal(webScopeRowEn.after, 'Auto · Run commands + web');

  // 3. No preset -> full-access: after includes 完全访问 / Full access alongside scope.
  const toFullAccess = parseRoutineChangeEntry({
    kind: 'routine_change', id: 'rc-full', action: 'update', routineId: 'r1', expiresAt: 0,
    before: { name: 'Check', prompt: 'P', schedule: { kind: 'daily', time: '09:00' }, agentId: 'codex', scope: { level: 'read', web: false }, timeLimitMinutes: 60, enabled: true },
    routine: { name: 'Check', prompt: 'P', schedule: { kind: 'daily', time: '09:00' }, agentId: 'codex', scope: { level: 'commands', web: false }, permissionMode: 'full-access', timeLimitMinutes: 60, enabled: true },
  });
  const fullRowZh = cardParts.buildRoutineDiffRows(toFullAccess, 'h1', dummyStore, 'zh-CN').find(r => r.key === 'scope');
  assert.equal(fullRowZh.before, '只读');
  assert.equal(fullRowZh.after, '完全访问 · 执行命令');
  const fullRowEn = cardParts.buildRoutineDiffRows(toFullAccess, 'h1', dummyStore, 'en').find(r => r.key === 'scope');
  assert.equal(fullRowEn.before, 'Read only');
  assert.equal(fullRowEn.after, 'Full access · Run commands');

  // 4. Cards without a preset are byte-identical to before.
  const noPresetChange = parseRoutineChangeEntry({
    kind: 'routine_change', id: 'rc-scope', action: 'update', routineId: 'r1', expiresAt: 0,
    before: { name: 'Check', prompt: 'P', schedule: { kind: 'daily', time: '09:00' }, agentId: 'codex', scope: { level: 'read', web: false }, timeLimitMinutes: 60, enabled: true },
    routine: { name: 'Check', prompt: 'P', schedule: { kind: 'daily', time: '09:00' }, agentId: 'codex', scope: { level: 'edit', web: true }, timeLimitMinutes: 60, enabled: true },
  });
  const plainRowZh = cardParts.buildRoutineDiffRows(noPresetChange, 'h1', dummyStore, 'zh-CN').find(r => r.key === 'scope');
  assert.equal(plainRowZh.before, '只读');
  assert.equal(plainRowZh.after, '编辑文件 + 联网');
  const plainRowEn = cardParts.buildRoutineDiffRows(noPresetChange, 'h1', dummyStore, 'en').find(r => r.key === 'scope');
  assert.equal(plainRowEn.before, 'Read only');
  assert.equal(plainRowEn.after, 'Edit files + web');

  const cleared = encodeRoutineUpdateChanges({ scope: { level: 'commands', web: false }, clearPermissionMode: true });
  assert.deepEqual(cleared, { scope: { level: 'commands', web: false }, permissionMode: null });
  const unchanged = encodeRoutineUpdateChanges({ scope: { level: 'commands', web: true } });
  assert.deepEqual(unchanged, { scope: { level: 'commands', web: true } });
  assert.equal('permissionMode' in unchanged, false);

  const a = parseRoutine({ id: 'r1', name: 'A', prompt: 'P', permissionMode: 'full-access', scope }, 'h1');
  const b = parseRoutine({ id: 'r1', name: 'A', prompt: 'P', permissionMode: 'auto', scope }, 'h1');
  const c = parseRoutine({ id: 'r1', name: 'A', prompt: 'P', scope }, 'h1');
  assert.equal(matchesRoutineScopeContext(a, a), true);
  assert.equal(matchesRoutineScopeContext(a, b), false);
  assert.equal(matchesRoutineScopeContext(a, c), false);
});
