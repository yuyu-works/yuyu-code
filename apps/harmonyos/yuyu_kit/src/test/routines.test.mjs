import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canGrantRoutineAccess,
  parseRoutine,
  encodeRoutineUpdateChanges,
} from '../../../entry/src/main/ets/state/RoutineProtocol.ts';
import {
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
  routineRowStatus,
  scheduleProblem,
  schedulesEqual,
  standardRoutineSchedule,
} from '../main/ets/index.ts';

test('Full access requires the same live Bot routine, commands and a supporting host', () => {
  const rt = parseRoutine({ id: 'daily', botId: 'review', scope: { level: 'commands' } }, 'host');
  const features = ['bot-routine-full-access'];
  assert.equal(canGrantRoutineAccess(rt, rt, features), true);
  assert.equal(canGrantRoutineAccess(rt, rt, []), false);
  for (const botId of [undefined, '', ' ']) {
    const plain = { ...rt, botId };
    assert.equal(canGrantRoutineAccess(plain, plain, features), false);
  }
  for (const patch of [{ hostId: 'two' }, { id: 'later' }, { updatedAt: 42 }, { botId: 'other' },
    { scope: { level: 'edit' } }, { botFullAccess: true }]) {
    assert.equal(canGrantRoutineAccess(rt, { ...rt, ...patch }, features), false);
  }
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
