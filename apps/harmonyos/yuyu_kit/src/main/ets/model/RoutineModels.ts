// Routine models, schedule validator/next-run calculator, and routine_change thread card models,
// ported 1:1 from Kettu for iOS RoutineTypes.swift and Schedule.swift.
// Pure ArkTS-strict TypeScript with zero Node/DOM globals.

import type { FromDevice } from './ThreadRequestModels';
import type { SessionTokenTotals } from './DomainModels';
import type { PermissionScope, PermissionScopeLevel } from './BotModels';
import { textShownWhole } from './PermissionTarget';

export type RunTrigger = 'schedule' | 'catch-up' | 'manual' | string;

export const STANDARD_PERMISSION_SCOPE: PermissionScope = {
  level: 'read',
  web: false,
};

export interface RoutineOption {
  id: string;
  value: string | boolean;
}

export interface RoutineRef {
  routineId: string;
  runId: string;
  trigger: RunTrigger;
  scheduledFor?: number;
}

export interface RoutineScheduleOnce {
  timeZone?: string;
  kind: 'once';
  /** Local date and time "YYYY-MM-DDTHH:mm". */
  at: string;
}

export interface RoutineScheduleEvery {
  kind: 'every';
  minutes: number;
  from: number;
}

export interface RoutineScheduleWeekly {
  timeZone?: string;
  kind: 'weekly';
  /** 0 = Sunday .. 6 = Saturday. */
  days: number[];
  /** Local "HH:mm". */
  time: string;
}

export interface RoutineScheduleCron {
  timeZone?: string;
  kind: 'cron';
  expression: string;
}

export interface RoutineScheduleUnknown {
  kind: 'unknown';
  rawKind: string;
}

export type RoutineSchedule =
  | RoutineScheduleOnce
  | RoutineScheduleEvery
  | RoutineScheduleWeekly
  | RoutineScheduleCron
  | RoutineScheduleUnknown;

export interface RoutineTrigger {
  kind: string;
  schedule: RoutineSchedule;
}

export type ScheduleField =
  | 'date'
  | 'time'
  | 'every'
  | 'days'
  | 'expression'
  | 'minute'
  | 'hour'
  | 'dayOfMonth'
  | 'month'
  | 'dayOfWeek';

export type ScheduleProblemReasonKind = 'format' | 'range' | 'past' | 'never' | 'frequent' | 'empty';

export interface ScheduleProblem {
  kind: ScheduleProblemReasonKind;
  field: ScheduleField;
  detail?: string;
  min?: number;
  max?: number;
}

export type ScheduledRunShift = 'gap' | 'overlap';

export interface ScheduledRun {
  at: number;
  shift?: ScheduledRunShift;
}

export const SCHEDULE_MINUTE_MS: number = 60_000;
export const SCHEDULE_DAY_MS: number = 24 * 60 * SCHEDULE_MINUTE_MS;
export const SCHEDULE_MIN_GAP_MS: number = 5 * SCHEDULE_MINUTE_MS;
export const SCHEDULE_HORIZON_MS: number = 5 * 366 * SCHEDULE_DAY_MS;
export const SCHEDULE_EVERY_MIN: number = 5;
export const SCHEDULE_EVERY_MAX: number = 720;
export const SCHEDULE_EVERY_CHOICES: number[] = [5, 10, 15, 30, 60, 120, 180, 240, 360, 480, 720];

export function standardRoutineSchedule(): RoutineScheduleWeekly {
  return { kind: 'weekly', days: [1, 2, 3, 4, 5], time: '09:00' };
}

export type RunStatus =
  | 'queued'
  | 'starting'
  | 'running'
  | 'waiting'
  | 'succeeded'
  | 'failed'
  | 'timed_out'
  | 'cancelled'
  | 'interrupted'
  | 'skipped'
  | string;

export function isRunActive(status: RunStatus): boolean {
  return status === 'queued' || status === 'starting' || status === 'running' || status === 'waiting';
}

export function isRunFailed(status: RunStatus): boolean {
  return status === 'failed' || status === 'timed_out';
}

export interface RoutineRunError {
  message: string;
  detail?: string;
}

export interface RoutineRun {
  id: string;
  routineId: string;
  trigger: RunTrigger;
  scheduledFor?: number;
  count: number;
  status: RunStatus;
  reason?: string;
  /** For the reason 'plan_limit', the routine's pausePercent then; older hosts send none. */
  pausePercent?: number;
  sessionId?: string;
  startedAt?: number;
  endedAt?: number;
  workingMs: number;
  stopReason?: string;
  error?: RoutineRunError;
  output?: string;
  usage?: SessionTokenTotals;
  changedFiles: string[];
  seen: boolean;
}

export function routineRunTime(run: RoutineRun): number | undefined {
  if (run.trigger === 'manual') return run.startedAt;
  return run.scheduledFor ?? run.startedAt;
}

/**
 * Whether a run that ended is the one to show as the routine's last. The computer also sends runs that
 * ended long ago again, such as when their session is deleted.
 */
export function replacesLastRun(last: RoutineRun | undefined, run: RoutineRun): boolean {
  if (last === undefined || last.id === run.id) return true;
  return (run.endedAt ?? routineRunTime(run) ?? 0) >= (last.endedAt ?? routineRunTime(last) ?? 0);
}

/**
 * Whether the end of a run is news the device tells by itself. `active` is the run it knew to be going;
 * any other run ended before. A run with a session is told by the end of its turn, except when it ran
 * out of time, as its turn was then stopped and says nothing.
 */
export function tellsRunEnd(active: RoutineRun | undefined, run: RoutineRun): boolean {
  if (active === undefined || active.id !== run.id) return false;
  if (run.status === 'timed_out') return true;
  return (run.status === 'succeeded' || run.status === 'failed') &&
    (run.sessionId === undefined || run.sessionId.length === 0);
}

export type RoutineState = 'on' | 'off' | 'done' | 'paused' | string;

export type RoutineWaitReason = 'plan_limit' | 'overlap' | 'bot_slots' | 'bot_daily';

export function parseRoutineWaitReason(value: string | undefined): RoutineWaitReason | undefined {
  if (value === 'plan_limit' || value === 'overlap' || value === 'bot_slots' || value === 'bot_daily') {
    return value;
  }
  return undefined;
}

export interface RoutinePause {
  agentId: string;
  window: string;
  usedPercent?: number;
  resetsAt?: number;
}

export type RoutineHoldLevel = 'read' | 'write' | 'commands' | 'full';

export type RoutineReportPolicy = 'always' | 'on_error' | 'never';

export interface RoutineUnseen {
  failed: number;
  ended: number;
}

export interface Routine {
  hostTimeZone?: string;
  unknownScope?: boolean;
  id: string;
  hostId: string;
  name: string;
  prompt: string;
  agentId: string;
  projectPath?: string;
  readRoots?: string[];
  botId?: string;
  inheritBotAgent?: boolean;
  botFullAccess?: boolean;
  permissionMode?: string;
  allowSubsessions?: boolean;
  reportPolicy?: RoutineReportPolicy;
  options: RoutineOption[];
  trigger: RoutineTrigger;
  scope: PermissionScope;
  timeLimitMinutes: number;
  keptRunSessions?: number;
  keepAllRunSessions?: boolean;
  startedOutside?: boolean;
  hold?: RoutineHold;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  checkedThrough: number;
  state: RoutineState;
  nextRunAt?: number;
  pause?: RoutinePause;
  /** The use of a plan limit, in percent, that pauses its host's routines; older hosts send none. */
  pausePercent?: number;
  waiting?: RoutineWaitReason;
  activeRun?: RoutineRun;
  lastRun?: RoutineRun;
  unseen: RoutineUnseen;
  sessions: number;
}

export function routineOwedWait(routine: Routine): RoutineWaitReason | undefined {
  if (!routine.enabled) return undefined;
  return parseRoutineWaitReason(routine.waiting);
}

export const ROUTINE_NAME_CHARS: number = 120;
export const ROUTINE_TIME_LIMITS: number[] = [15, 30, 60, 120, 240];
export const ROUTINE_KEPT_RUN_CHOICES: number[] = [10, 25, 50, 100, 200];
export const ROUTINE_KEPT_RUN_SESSIONS: number = 100;
export const ROUTINE_WORKING_RUNS: number = 2;
export const ROUTINE_ALLOWED_AGENTS: string[] = ['claude-code', 'codex'];

export function isRoutineAgentAllowed(agentId: string): boolean {
  const lower = agentId.toLowerCase();
  const harness = lower.split(':')[0];
  return ROUTINE_ALLOWED_AGENTS.includes(harness) ||
    lower.startsWith('claude') ||
    lower.startsWith('codex');
}

export interface RoutineListProblem {
  reason: string;
  backup?: string;
}

export interface RoutineListResult {
  routines: Routine[];
  problem?: RoutineListProblem;
  /** The computer's own time zone, which a schedule without one runs by. */
  timeZone?: string;
}

export interface RoutineRunPage {
  runs: RoutineRun[];
  older?: number;
}

export interface RoutineDraft {
  name: string;
  enabled?: boolean;
  prompt: string;
  agentId: string;
  projectPath: string | null;
  readRoots?: string[];
  botId?: string;
  inheritBotAgent?: boolean;
  permissionMode?: string;
  allowSubsessions?: boolean;
  reportPolicy?: RoutineReportPolicy;
  options: RoutineOption[];
  schedule: RoutineSchedule;
  scope: PermissionScope;
  timeLimitMinutes: number;
  keptRunSessions?: number;
  keepAllRunSessions?: boolean;
}

export function sliceRoutineNameUtf16(value: string, maxUnits: number): string {
  if (maxUnits <= 0) return '';
  if (value.length <= maxUnits) return value;
  let end = maxUnits;
  const code = value.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return value.slice(0, end);
}

/** Appends a copy suffix and clamps to the host's UTF-16 character limit while keeping the suffix. */
export function duplicateRoutineName(name: string, copySuffix: string): string {
  const trimmed = name.trim();
  const suffix = copySuffix.trim();
  if (trimmed.length === 0) return '';
  if (suffix.length === 0) return sliceRoutineNameUtf16(trimmed, ROUTINE_NAME_CHARS);
  const tail = ` ${suffix}`;
  const full = `${trimmed}${tail}`;
  if (full.length <= ROUTINE_NAME_CHARS) return full;
  const budget = Math.max(0, ROUTINE_NAME_CHARS - tail.length);
  const prefix = sliceRoutineNameUtf16(trimmed, budget).trimEnd();
  return sliceRoutineNameUtf16(prefix.length > 0 ? `${prefix}${tail}` : suffix, ROUTINE_NAME_CHARS);
}

export function cloneRoutineSchedule(schedule: RoutineSchedule): RoutineSchedule {
  if (schedule.kind === 'once') {
    if (schedule.timeZone !== undefined && schedule.timeZone.length > 0) {
      return { kind: 'once', at: schedule.at, timeZone: schedule.timeZone };
    }
    return { kind: 'once', at: schedule.at };
  }
  if (schedule.kind === 'every') {
    return { kind: 'every', minutes: schedule.minutes, from: schedule.from };
  }
  if (schedule.kind === 'weekly') {
    if (schedule.timeZone !== undefined && schedule.timeZone.length > 0) {
      return { kind: 'weekly', days: schedule.days.slice(), time: schedule.time, timeZone: schedule.timeZone };
    }
    return { kind: 'weekly', days: schedule.days.slice(), time: schedule.time };
  }
  if (schedule.kind === 'cron') {
    if (schedule.timeZone !== undefined && schedule.timeZone.length > 0) {
      return { kind: 'cron', expression: schedule.expression, timeZone: schedule.timeZone };
    }
    return { kind: 'cron', expression: schedule.expression };
  }
  return { kind: 'unknown', rawKind: schedule.rawKind };
}

function isAllowedCopyPermissionMode(mode?: string): boolean {
  return mode === 'ask' || mode === 'accept-edits' || mode === 'auto';
}

function isAllowedReportPolicy(policy?: string): boolean {
  return policy === 'always' || policy === 'on_error' || policy === 'never';
}

function isRoutineHeldBack(hold: RoutineHold | undefined): boolean {
  return hold !== undefined && (hold.unreadable === true || hold.outside || hold.level !== 'full');
}

function narrowScopeLevelForHold(level: PermissionScopeLevel, hold?: RoutineHold): PermissionScopeLevel {
  if (hold === undefined) return level;
  if (hold.unreadable === true || hold.level === 'read') return 'read';
  if (hold.level === 'write') return level === 'read' ? 'read' : 'edit';
  if (hold.level === 'commands' || hold.level === 'full') return level;
  return 'read';
}

function capPermissionModeForHold(mode: string, hold?: RoutineHold): string {
  if (hold === undefined) return mode;
  if (hold.unreadable === true || hold.level === 'read') return 'ask';
  if (hold.level === 'write') return mode === 'ask' ? 'ask' : 'accept-edits';
  if (hold.level === 'commands' || hold.level === 'full') return mode;
  return 'ask';
}

function capPermissionModeForScope(mode: string, level: PermissionScopeLevel): string {
  if (level === 'read') return 'ask';
  if (level === 'edit') return mode === 'ask' ? 'ask' : 'accept-edits';
  return mode;
}

/**
 * Builds a safe off copy draft preserving Bot ownership, time zone, folders, and settings,
 * never carrying full access and never widening a held routine.
 */
export function buildDuplicateRoutineDraft(routine: Routine, copySuffix: string, botGone: boolean = false): RoutineDraft {
  const effectiveHold: RoutineHold | undefined = routine.hold !== undefined
    ? routine.hold
    : (routine.startedOutside === true ? { outside: false, level: 'full' } : undefined);
  const heldBack = isRoutineHeldBack(effectiveHold);
  const unreadableHold = effectiveHold?.unreadable === true;
  const baseLevel: PermissionScopeLevel = routine.unknownScope === true ? 'read' : routine.scope.level;
  const narrowedLevel: PermissionScopeLevel = narrowScopeLevelForHold(baseLevel, effectiveHold);
  const copiedScope: PermissionScope = {
    level: narrowedLevel,
    web: (unreadableHold || effectiveHold?.outside === true) ? false : routine.scope.web,
  };

  const optionsCopy: RoutineOption[] = [];
  for (let i = 0; i < routine.options.length; i++) {
    optionsCopy.push({ id: routine.options[i].id, value: routine.options[i].value });
  }

  const draft: RoutineDraft = {
    name: duplicateRoutineName(routine.name, copySuffix),
    enabled: false,
    prompt: routine.prompt,
    agentId: routine.agentId,
    projectPath: routine.projectPath ?? null,
    options: optionsCopy,
    schedule: cloneRoutineSchedule(routine.trigger.schedule),
    scope: copiedScope,
    timeLimitMinutes: routine.timeLimitMinutes,
  };

  if (!unreadableHold && routine.readRoots !== undefined && routine.readRoots.length > 0) {
    draft.readRoots = routine.readRoots.slice();
  }
  if (!botGone && routine.botId !== undefined && routine.botId.length > 0) {
    draft.botId = routine.botId;
    if (routine.inheritBotAgent === true) draft.inheritBotAgent = true;
  }
  const rawPermissionMode = (routine.permissionMode ?? '').trim();
  if (rawPermissionMode.length > 0 && rawPermissionMode !== 'full-access') {
    const safeMode = isAllowedCopyPermissionMode(rawPermissionMode) ? rawPermissionMode : 'ask';
    draft.permissionMode = capPermissionModeForHold(safeMode, effectiveHold);
  }
  if (!heldBack && routine.allowSubsessions === true) {
    draft.allowSubsessions = true;
  }
  if (!botGone && isAllowedReportPolicy(routine.reportPolicy) && routine.reportPolicy !== undefined) {
    draft.reportPolicy = routine.reportPolicy;
  }
  if (routine.keepAllRunSessions === true) {
    draft.keptRunSessions = 200;
    draft.keepAllRunSessions = true;
  } else if (routine.keptRunSessions !== undefined && ROUTINE_KEPT_RUN_CHOICES.includes(routine.keptRunSessions)) {
    draft.keptRunSessions = routine.keptRunSessions;
  }
  return draft;
}

export function scheduleTimeZoneOf(schedule: RoutineSchedule): string | undefined {
  if (schedule.kind === 'once' || schedule.kind === 'weekly' || schedule.kind === 'cron') {
    return schedule.timeZone;
  }
  return undefined;
}

export function withScheduleTimeZone(schedule: RoutineSchedule, timeZone?: string): RoutineSchedule {
  if (timeZone === undefined || timeZone.length === 0) return cloneRoutineSchedule(schedule);
  if (schedule.kind === 'once') {
    return { kind: 'once', at: schedule.at, timeZone: schedule.timeZone ?? timeZone };
  }
  if (schedule.kind === 'weekly') {
    return { kind: 'weekly', days: schedule.days.slice(), time: schedule.time, timeZone: schedule.timeZone ?? timeZone };
  }
  if (schedule.kind === 'cron') {
    return { kind: 'cron', expression: schedule.expression, timeZone: schedule.timeZone ?? timeZone };
  }
  return cloneRoutineSchedule(schedule);
}

/**
 * Combines form edits in NewRoutinePage with a staged duplicate draft, dropping host-bound
 * Bot/folder fields if the user switches computers and never widening permissions.
 */
export function resolveNewRoutineSubmitDraft(
  baseCopy: RoutineDraft | undefined,
  copiedHostId: string | undefined,
  targetHostId: string,
  name: string,
  prompt: string,
  agentId: string,
  projectPath: string | null,
  options: RoutineOption[],
  schedule: RoutineSchedule,
  scope: PermissionScope,
  timeLimitMinutes: number,
  agentChanged: boolean,
  scopeChanged: boolean,
  botGone: boolean,
): RoutineDraft {
  const copyTz = baseCopy !== undefined ? scheduleTimeZoneOf(baseCopy.schedule) : undefined;
  const draft: RoutineDraft = {
    name: sliceRoutineNameUtf16(name.trim(), ROUTINE_NAME_CHARS),
    prompt: prompt.trim(),
    agentId,
    projectPath,
    options: options.slice(),
    schedule: withScheduleTimeZone(schedule, copyTz),
    scope: { level: scope.level, web: scope.web },
    timeLimitMinutes,
  };
  if (baseCopy === undefined) return draft;
  const sameHost = copiedHostId !== undefined && copiedHostId === targetHostId;
  if (sameHost) {
    if (!botGone && baseCopy.botId !== undefined && baseCopy.botId.length > 0) {
      draft.botId = baseCopy.botId;
      if (baseCopy.inheritBotAgent === true && !agentChanged) draft.inheritBotAgent = true;
      if (isAllowedReportPolicy(baseCopy.reportPolicy) && baseCopy.reportPolicy !== undefined) {
        draft.reportPolicy = baseCopy.reportPolicy;
      }
    }
    if (baseCopy.readRoots !== undefined && baseCopy.readRoots.length > 0) {
      draft.readRoots = baseCopy.readRoots.slice();
    }
  }
  if (isAllowedCopyPermissionMode(baseCopy.permissionMode) && baseCopy.permissionMode !== undefined) {
    draft.permissionMode = scopeChanged
      ? capPermissionModeForScope(baseCopy.permissionMode, scope.level)
      : baseCopy.permissionMode;
  }
  if (baseCopy.allowSubsessions === true) draft.allowSubsessions = true;
  if (baseCopy.keepAllRunSessions === true) {
    draft.keptRunSessions = 200;
    draft.keepAllRunSessions = true;
  } else if (baseCopy.keptRunSessions !== undefined && ROUTINE_KEPT_RUN_CHOICES.includes(baseCopy.keptRunSessions)) {
    draft.keptRunSessions = baseCopy.keptRunSessions;
  }
  return draft;
}

export interface RoutineUpdatePatch {
  name?: string;
  prompt?: string;
  agentId?: string;
  projectPath?: string | null;
  projectPathSet?: boolean;
  options?: RoutineOption[];
  schedule?: RoutineSchedule;
  scope?: PermissionScope;
  botFullAccess?: boolean;
  clearPermissionMode?: boolean;
  timeLimitMinutes?: number;
  enabled?: boolean;
}

export type RoutineActivityKind = 'waiting' | 'starting' | 'running' | 'queued' | 'off' | 'done' | 'paused' | 'next' | 'on';

export interface RoutineActivity {
  kind: RoutineActivityKind;
  since?: number;
  at?: number;
  pause?: RoutinePause;
}

export function routineActivity(routine: Routine): RoutineActivity {
  const run = routine.activeRun;
  if (run !== undefined) {
    if (run.status === 'waiting') {
      return { kind: 'waiting', since: run.startedAt !== undefined ? run.startedAt + run.workingMs : undefined };
    }
    if (run.status === 'starting') return { kind: 'starting' };
    if (run.status === 'running') return { kind: 'running', since: run.startedAt };
    if (run.status === 'queued') return { kind: 'queued' };
  }
  if (routine.state === 'off') return { kind: 'off' };
  if (routine.state === 'done') return { kind: 'done' };
  if (routine.state === 'paused') return { kind: 'paused', pause: routine.pause };
  if (routine.nextRunAt !== undefined) return { kind: 'next', at: routine.nextRunAt };
  return { kind: 'on' };
}

export type RoutineRowStatusKind = 'waiting' | 'starting' | 'queued' | 'running' | 'failed' | 'paused' | 'next' | 'last';

export interface RoutineRowStatus {
  kind: RoutineRowStatusKind;
  since?: number;
  at?: number;
  reached?: boolean;
}

export function routineRowStatus(routine: Routine): RoutineRowStatus {
  const act = routineActivity(routine);
  if (act.kind === 'waiting') return { kind: 'waiting', since: act.since };
  if (act.kind === 'starting') return { kind: 'starting' };
  if (act.kind === 'queued') return { kind: 'queued' };
  if (act.kind === 'running') return { kind: 'running', since: act.since };
  if (routine.unseen.failed > 0) {
    return { kind: 'failed', at: routine.lastRun !== undefined ? routineRunTime(routine.lastRun) : undefined };
  }
  if (act.kind === 'paused') {
    const reached = act.pause !== undefined && act.pause.usedPercent === undefined;
    return { kind: 'paused', reached };
  }
  if (act.kind === 'next' && act.at !== undefined) {
    return { kind: 'next', at: act.at };
  }
  return { kind: 'last', at: routine.lastRun !== undefined ? routineRunTime(routine.lastRun) : undefined };
}

function routineUrgency(routine: Routine): number {
  const status = routine.activeRun?.status;
  if (status === 'waiting') return 0;
  if (status === 'starting' || status === 'running' || status === 'queued') return 1;
  return 2;
}

export function nextRoutineToRun(routines: Routine[]): Routine | undefined {
  let best: Routine | undefined = undefined;
  for (let i = 0; i < routines.length; i++) {
    const r = routines[i];
    if (!r.enabled || r.state !== 'on' || r.nextRunAt === undefined) continue;
    if (best === undefined) {
      best = r;
      continue;
    }
    const bAt = best.nextRunAt ?? Number.POSITIVE_INFINITY;
    if (r.nextRunAt < bAt || (r.nextRunAt === bAt && r.name.localeCompare(best.name) < 0)) {
      best = r;
    }
  }
  return best;
}

export function onRoutines(routines: Routine[]): Routine[] {
  const out = routines.filter((r: Routine): boolean => r.state !== 'off' && r.state !== 'done');
  out.sort((a: Routine, b: Routine): number => {
    const ua = routineUrgency(a);
    const ub = routineUrgency(b);
    if (ua !== ub) return ua - ub;
    const na = a.nextRunAt ?? Number.POSITIVE_INFINITY;
    const nb = b.nextRunAt ?? Number.POSITIVE_INFINITY;
    if (na !== nb) return na - nb;
    return a.name.localeCompare(b.name);
  });
  return out;
}

export function offRoutines(routines: Routine[]): Routine[] {
  const out = routines.filter((r: Routine): boolean => r.state === 'off' || r.state === 'done');
  out.sort((a: Routine, b: Routine): number => {
    const da = a.state === 'done' ? 1 : 0;
    const db = b.state === 'done' ? 1 : 0;
    if (da !== db) return da - db;
    return a.name.localeCompare(b.name);
  });
  return out;
}

// MARK: routine_change Thread Entry (iOS PR #95)

export type RoutineChangeAction = 'create' | 'update' | 'delete' | 'run';
export type RoutineChangeDecision = 'confirm' | 'decline';
export type RoutinePermissionMode = 'ask' | 'accept-edits' | 'auto' | 'full-access' | string;

export interface RoutineHold {
  outside: boolean;
  level?: string;
  unreadable?: boolean;
}

export interface RoutineChangeCardFields {
  name: string;
  prompt: string;
  schedule: RoutineSchedule;
  projectPath?: string;
  readRoots?: string[];
  agentId: string;
  model?: string;
  effort?: string;
  scope: PermissionScope;
  permissionMode?: RoutinePermissionMode;
  allowSubsessions?: boolean;
  timeLimitMinutes: number;
  enabled: boolean;
}

export type RoutineChangeOutcomeKind = 'done' | 'declined' | 'expired' | 'ended' | 'failed';

export interface RoutineChangeOutcome {
  kind: RoutineChangeOutcomeKind;
  routineId?: string;
  message?: string;
}

export interface RoutineChangeEntry {
  id: string;
  action: RoutineChangeAction;
  routineId?: string;
  routine: RoutineChangeCardFields;
  before?: RoutineChangeCardFields;
  sessions?: number;
  hold?: RoutineHold;
  expiresAt: number;
  outcome?: RoutineChangeOutcome;
  device?: FromDevice;
  after?: string;
}

export function isRoutineChangeFullAccess(fields: RoutineChangeCardFields): boolean {
  return fields.permissionMode === 'full-access' ||
    fields.permissionMode === 'full' ||
    fields.permissionMode === 'bypassPermissions';
}

export function routineReadRootsEqual(
  a: ReadonlyArray<string> | undefined,
  b: ReadonlyArray<string> | undefined,
): boolean {
  const la = a ?? [];
  const lb = b ?? [];
  if (la.length !== lb.length) return false;
  for (let i = 0; i < la.length; i++) {
    if (la[i] !== lb[i]) return false;
  }
  return true;
}

export function routineChangeShowsPrompt(entry: RoutineChangeEntry): boolean {
  if (entry.action === 'delete' || entry.action === 'run') return false;
  if (entry.action === 'update' && entry.before !== undefined) {
    return entry.before.prompt !== entry.routine.prompt;
  }
  return entry.routine.prompt.length > 0;
}

export function routineChangePromptKey(entry: RoutineChangeEntry): string {
  return `${entry.id}
${entry.routine.prompt}`;
}

export function routineChangePromptHidden(entry: RoutineChangeEntry, expanded: boolean): boolean {
  return routineChangeShowsPrompt(entry) && !textShownWhole(entry.routine.prompt, expanded);
}

export function routineChangeNeedsFullAccessAuth(entry: RoutineChangeEntry): boolean {
  return entry.action !== 'delete' && isRoutineChangeFullAccess(entry.routine);
}

export function routineChangeOutside(entry: RoutineChangeEntry): boolean {
  return entry.hold?.outside === true;
}

export interface RoutineExample {
  id: string;
  name: string;
  prompt: string;
  icon: string;
  schedule: RoutineSchedule;
  scope: PermissionScope;
}

export function routineExamples(zh: boolean): RoutineExample[] {
  return [
    {
      id: 'triage',
      name: zh ? '每日早间巡检' : 'Morning triage',
      prompt: zh
        ? '总结上次运行以来新开或更新的 Issue 和 PR，并标出需要紧急处理的事项。'
        : 'Summarize the issues and pull requests opened or updated since the last run, and flag anything urgent.',
      icon: 'inbox',
      schedule: { kind: 'weekly', days: [1, 2, 3, 4, 5], time: '09:00' },
      scope: { level: 'read', web: false },
    },
    {
      id: 'tests',
      name: zh ? '夜间全量测试' : 'Nightly test sweep',
      prompt: zh
        ? '运行完整测试套件，并说明每处失败的可能原因。'
        : 'Run the full test suite and explain each failure with its likely cause.',
      icon: 'terminal',
      schedule: { kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: '02:00' },
      scope: { level: 'commands', web: false },
    },
    {
      id: 'dependencies',
      name: zh ? '依赖安全审计' : 'Dependency audit',
      prompt: zh
        ? '检查依赖更新和已知安全漏洞，列出真正需要关注的项目。'
        : 'Check the dependencies for updates and known vulnerabilities, and say which ones matter.',
      icon: 'layers',
      schedule: { kind: 'weekly', days: [1], time: '08:30' },
      scope: { level: 'read', web: true },
    },
    {
      id: 'review',
      name: zh ? '每周项目回顾' : 'Weekly review',
      prompt: zh
        ? '总结本周项目发生的变化，以及目前尚未完成的工作。'
        : 'Summarize what changed in the project this week and what is still open.',
      icon: 'doc',
      schedule: { kind: 'weekly', days: [0], time: '20:00' },
      scope: { level: 'read', web: false },
    },
  ];
}

// MARK: Civil Dates, Cron Parser & Schedule Engine (1:1 port of Schedule.swift)

interface CivilDate {
  year: number;
  month: number;
  day: number;
}

interface CivilDateTime {
  civil: CivilDate;
  hour: number;
  minute: number;
}

function dayNumber(c: CivilDate): number {
  const y = c.month <= 2 ? c.year - 1 : c.year;
  const era = Math.floor((y >= 0 ? y : y - 399) / 400);
  const yoe = y - era * 400;
  const mp = (c.month + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + c.day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146_097 + doe - 719_468;
}

function civilOfDay(num: number): CivilDate {
  const z = num + 719_468;
  const era = Math.floor((z >= 0 ? z : z - 146_096) / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  return {
    year: yoe + era * 400 + (month <= 2 ? 1 : 0),
    month,
    day,
  };
}

function weekdayOfDay(num: number): number {
  return (((num + 4) % 7) + 7) % 7;
}

function daysInMonth(year: number, month: number): number {
  const next: CivilDate = month === 12
    ? { year: year + 1, month: 1, day: 1 }
    : { year, month: month + 1, day: 1 };
  return dayNumber(next) - dayNumber({ year, month, day: 1 });
}

function utcMillis(t: CivilDateTime): number {
  return dayNumber(t.civil) * SCHEDULE_DAY_MS + t.hour * 3_600_000 + t.minute * SCHEDULE_MINUTE_MS;
}

function isAsciiDigits(s: string): boolean {
  if (s.length === 0) return false;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 48 || code > 57) return false;
  }
  return true;
}

function parseOnceCivil(at: string): CivilDateTime | undefined {
  if (at.length !== 16) return undefined;
  if (at.charAt(4) !== '-' || at.charAt(7) !== '-' || at.charAt(10) !== 'T' || at.charAt(13) !== ':') {
    return undefined;
  }
  const yStr = at.substring(0, 4);
  const mStr = at.substring(5, 7);
  const dStr = at.substring(8, 10);
  const hStr = at.substring(11, 13);
  const minStr = at.substring(14, 16);
  if (!isAsciiDigits(yStr) || !isAsciiDigits(mStr) || !isAsciiDigits(dStr) ||
    !isAsciiDigits(hStr) || !isAsciiDigits(minStr)) {
    return undefined;
  }
  const year = parseInt(yStr, 10);
  const month = parseInt(mStr, 10);
  const day = parseInt(dStr, 10);
  const hour = parseInt(hStr, 10);
  const minute = parseInt(minStr, 10);
  if (month < 1 || month > 12) return undefined;
  if (day < 1 || day > daysInMonth(year, month)) return undefined;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return undefined;
  return { civil: { year, month, day }, hour, minute };
}

interface ClockParts {
  hour: number;
  minute: number;
}

function parseClockCivil(time: string): ClockParts | undefined {
  const parts = time.split(':');
  if (parts.length !== 2) return undefined;
  if (parts[0].length !== 2 || parts[1].length !== 2) return undefined;
  if (!isAsciiDigits(parts[0]) || !isAsciiDigits(parts[1])) return undefined;
  const hour = parseInt(parts[0], 10);
  const minute = parseInt(parts[1], 10);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return undefined;
  return { hour, minute };
}

/** Local timezone offset in ms (positive east of UTC, matching TimeZone.secondsFromGMT * 1000). */
function localOffsetMs(atMs: number, fixedOffsetMs?: number): number {
  if (fixedOffsetMs !== undefined) return fixedOffsetMs;
  return -new Date(atMs).getTimezoneOffset() * 60_000;
}

function wallMs(atMs: number, fixedOffsetMs?: number): number {
  return Math.floor(atMs / 1000) * 1000 + localOffsetMs(atMs, fixedOffsetMs);
}

function localDayOf(atMs: number, fixedOffsetMs?: number): number {
  return Math.floor(wallMs(atMs, fixedOffsetMs) / SCHEDULE_DAY_MS);
}

function resolveLocal(time: CivilDateTime, fixedOffsetMs?: number): ScheduledRun {
  const nominal = utcMillis(time);
  const probeHours: number[] = [-48, -24, -12, 0, 12, 24, 48];
  const offsetSet = new Set<number>();
  for (let i = 0; i < probeHours.length; i++) {
    offsetSet.add(localOffsetMs(nominal + probeHours[i] * 3_600_000, fixedOffsetMs));
  }
  const offsets = Array.from(offsetSet);
  const instants: number[] = [];
  for (let i = 0; i < offsets.length; i++) {
    const candidate = nominal - offsets[i];
    if (wallMs(candidate, fixedOffsetMs) === nominal) {
      instants.push(candidate);
    }
  }
  if (instants.length > 0) {
    instants.sort((a: number, b: number): number => a - b);
    const unique = new Set<number>(instants);
    return unique.size > 1 ? { at: instants[0], shift: 'overlap' } : { at: instants[0] };
  }
  const candidates = offsets.map((off: number): number => nominal - off).sort((a: number, b: number): number => a - b);
  let low = candidates[0];
  let high = candidates[candidates.length - 1];
  if (wallMs(low, fixedOffsetMs) >= nominal) low = nominal - 48 * 3_600_000;
  let steps = 0;
  while (steps < 40 && high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (wallMs(mid, fixedOffsetMs) >= nominal) {
      high = mid;
    } else {
      low = mid;
    }
    steps++;
  }
  return { at: high, shift: 'gap' };
}

// MARK: Five-field Cron

export interface ParsedCron {
  minutes: number[];
  hours: number[];
  daysOfMonth: number[];
  months: number[];
  daysOfWeek: number[];
  domStar: boolean;
  dowStar: boolean;
}

export interface CronParseResult {
  cron?: ParsedCron;
  problem?: ScheduleProblem;
}

interface CronFieldSpec {
  field: ScheduleField;
  min: number;
  max: number;
  names?: Record<string, number>;
}

const CRON_MACROS: Record<string, string> = {
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@hourly': '0 * * * *',
};

const CRON_MONTH_NAMES: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const CRON_DAY_NAMES: Record<string, number> = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
};

const CRON_SPECS: CronFieldSpec[] = [
  { field: 'minute', min: 0, max: 59 },
  { field: 'hour', min: 0, max: 23 },
  { field: 'dayOfMonth', min: 1, max: 31 },
  { field: 'month', min: 1, max: 12, names: CRON_MONTH_NAMES },
  { field: 'dayOfWeek', min: 0, max: 7, names: CRON_DAY_NAMES },
];

function cronBadTerm(term: string, spec: CronFieldSpec): ScheduleProblem {
  return {
    kind: 'format',
    field: spec.field,
    detail: `"${term}" is not a number, name, range or step`,
  };
}

interface CronValueResult {
  value?: number;
  problem?: ScheduleProblem;
}

function parseCronValue(raw: string, spec: CronFieldSpec): CronValueResult {
  const lower = raw.toLowerCase();
  if (spec.names !== undefined && spec.names[lower] !== undefined) {
    return { value: spec.names[lower] };
  }
  if (!isAsciiDigits(raw)) {
    return { problem: cronBadTerm(raw, spec) };
  }
  const value = parseInt(raw, 10);
  if (value < spec.min || value > spec.max) {
    return {
      problem: { kind: 'range', field: spec.field, detail: `"${raw}"`, min: spec.min, max: spec.max },
    };
  }
  return { value };
}

function cronStride(from: number, to: number, step: number): number[] {
  if (from > to) return [];
  const out: number[] = [];
  for (let v = from; v <= to; v += step) out.push(v);
  return out;
}

interface CronListResult {
  values?: number[];
  problem?: ScheduleProblem;
}

function parseCronTerm(term: string, spec: CronFieldSpec): CronListResult {
  const parts = term.split('/');
  if (parts.length > 2) return { problem: cronBadTerm(term, spec) };
  const body = parts[0];
  let step = 1;
  if (parts.length === 2) {
    if (!isAsciiDigits(parts[1])) return { problem: cronBadTerm(term, spec) };
    const n = parseInt(parts[1], 10);
    if (n < 1) return { problem: cronBadTerm(term, spec) };
    step = n;
  }
  if (body === '*') {
    return { values: cronStride(spec.min, spec.max, step) };
  }
  const range = body.split('-');
  if (range.length > 2) return { problem: cronBadTerm(term, spec) };
  if (range.length === 2) {
    const fromRes = parseCronValue(range[0], spec);
    if (fromRes.problem !== undefined || fromRes.value === undefined) return { problem: fromRes.problem };
    const toRes = parseCronValue(range[1], spec);
    if (toRes.problem !== undefined || toRes.value === undefined) return { problem: toRes.problem };
    if (fromRes.value > toRes.value) {
      return { problem: { kind: 'format', field: spec.field, detail: `"${term}" ends before it starts` } };
    }
    return { values: cronStride(fromRes.value, toRes.value, step) };
  }
  const singleRes = parseCronValue(body, spec);
  if (singleRes.problem !== undefined || singleRes.value === undefined) return { problem: singleRes.problem };
  return { values: parts.length === 2 ? cronStride(singleRes.value, spec.max, step) : [singleRes.value] };
}

function parseCronField(rawText: string, spec: CronFieldSpec): CronListResult {
  const found = new Set<number>();
  const items = rawText.split(',');
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.length === 0) {
      return { problem: { kind: 'format', field: spec.field, detail: `"${rawText}" has an empty item` } };
    }
    const res = parseCronTerm(item, spec);
    if (res.problem !== undefined || res.values === undefined) return { problem: res.problem };
    for (let j = 0; j < res.values.length; j++) {
      const v = res.values[j];
      found.add(spec.field === 'dayOfWeek' && v === 7 ? 0 : v);
    }
  }
  const sorted = Array.from(found);
  sorted.sort((a: number, b: number): number => a - b);
  return { values: sorted };
}

export function parseCron(expression: string): CronParseResult {
  const trimmed = expression.trim();
  const macro = CRON_MACROS[trimmed.toLowerCase()];
  const expanded = macro !== undefined ? macro : trimmed;
  if (expanded.startsWith('@')) {
    return {
      problem: { kind: 'format', field: 'expression', detail: `"${trimmed}" is not a cron macro` },
    };
  }
  const fields = expanded.split(/\s+/).filter((part: string): boolean => part.length > 0);
  if (fields.length !== 5) {
    return { problem: { kind: 'format', field: 'expression', detail: 'use five fields' } };
  }
  const parsed: number[][] = [];
  for (let i = 0; i < CRON_SPECS.length; i++) {
    const res = parseCronField(fields[i], CRON_SPECS[i]);
    if (res.problem !== undefined || res.values === undefined) {
      return { problem: res.problem };
    }
    parsed.push(res.values);
  }
  return {
    cron: {
      minutes: parsed[0],
      hours: parsed[1],
      daysOfMonth: parsed[2],
      months: parsed[3],
      daysOfWeek: parsed[4],
      domStar: fields[2].includes('*'),
      dowStar: fields[4].includes('*'),
    },
  };
}

function cronMatchesDay(cron: ParsedCron, civil: CivilDate, day: number): boolean {
  if (!cron.months.includes(civil.month)) return false;
  const dom = cron.daysOfMonth.includes(civil.day);
  const dow = cron.daysOfWeek.includes(weekdayOfDay(day));
  return cron.domStar || cron.dowStar ? (dom && dow) : (dom || dow);
}

function cronFrequentField(cron: ParsedCron): ScheduleField {
  let close = false;
  for (let i = 1; i < cron.minutes.length; i++) {
    if (cron.minutes[i] - cron.minutes[i - 1] < 5) {
      close = true;
      break;
    }
  }
  let consecutive = false;
  for (let i = 1; i < cron.hours.length; i++) {
    if (cron.hours[i] - cron.hours[i - 1] === 1) {
      consecutive = true;
      break;
    }
  }
  if (!consecutive && cron.hours.length > 1 && cron.hours[0] === 0 && cron.hours[cron.hours.length - 1] === 23) {
    consecutive = true;
  }
  const firstMin = cron.minutes.length > 0 ? cron.minutes[0] : 0;
  const lastMin = cron.minutes.length > 0 ? cron.minutes[cron.minutes.length - 1] : 0;
  const across = 60 - lastMin + firstMin;
  return close || (consecutive && across < 5) ? 'minute' : 'expression';
}

export function nextScheduleRuns(
  schedule: RoutineSchedule,
  after: number,
  count: number = 1,
  until: number = Number.POSITIVE_INFINITY,
  fixedOffsetMs?: number,
): ScheduledRun[] {
  if (count <= 0 || !Number.isFinite(after) || until <= after) return [];
  if (schedule.kind === 'once') {
    const time = parseOnceCivil(schedule.at);
    if (time === undefined) return [];
    const run = resolveLocal(time, fixedOffsetMs);
    return run.at > after && run.at <= until ? [run] : [];
  }
  if (schedule.kind === 'every') {
    const step = schedule.minutes * SCHEDULE_MINUTE_MS;
    if (step <= 0 || !Number.isFinite(schedule.from)) return [];
    let index = Math.max(0, Math.floor((after - schedule.from) / step) + 1);
    const runs: ScheduledRun[] = [];
    while (runs.length < count) {
      const at = schedule.from + index * step;
      index++;
      if (at <= after) continue;
      if (at > until) break;
      runs.push({ at });
    }
    return runs;
  }
  if (schedule.kind === 'weekly') {
    const clock = parseClockCivil(schedule.time);
    if (clock === undefined || schedule.days.length === 0) return [];
    const wanted = new Set<number>(schedule.days);
    const start = localDayOf(after, fixedOffsetMs);
    const end = localDayOf(Math.min(until, after + SCHEDULE_HORIZON_MS), fixedOffsetMs);
    const runs: ScheduledRun[] = [];
    for (let day = start; day <= end && runs.length < count; day++) {
      if (!wanted.has(weekdayOfDay(day))) continue;
      const run = resolveLocal({ civil: civilOfDay(day), hour: clock.hour, minute: clock.minute }, fixedOffsetMs);
      if (run.at <= after || run.at > until) continue;
      runs.push(run);
    }
    return runs;
  }
  if (schedule.kind === 'cron') {
    const parsed = parseCron(schedule.expression);
    if (parsed.cron === undefined) return [];
    const cron = parsed.cron;
    const start = localDayOf(after, fixedOffsetMs);
    const end = localDayOf(Math.min(until, after + SCHEDULE_HORIZON_MS), fixedOffsetMs);
    const afterWall = wallMs(after, fixedOffsetMs);
    const runs: ScheduledRun[] = [];
    for (let day = start; day <= end; day++) {
      const date = civilOfDay(day);
      if (!cronMatchesDay(cron, date, day)) continue;
      for (let hi = 0; hi < cron.hours.length; hi++) {
        const hour = cron.hours[hi];
        for (let mi = 0; mi < cron.minutes.length; mi++) {
          const minute = cron.minutes[mi];
          const time: CivilDateTime = { civil: date, hour, minute };
          if (utcMillis(time) < afterWall - 3 * 3_600_000) continue;
          const run = resolveLocal(time, fixedOffsetMs);
          if (run.at <= after) continue;
          if (run.at > until) return runs;
          runs.push(run);
          if (runs.length >= count) return runs;
        }
      }
    }
    return runs;
  }
  return [];
}

export function scheduleProblem(
  schedule: RoutineSchedule,
  now: number,
  fixedOffsetMs?: number,
): ScheduleProblem | undefined {
  if (schedule.kind === 'once') {
    const time = parseOnceCivil(schedule.at);
    if (time === undefined) {
      if (schedule.at.length > 11 && parseOnceCivil(schedule.at.substring(0, 11) + '00:00') !== undefined) {
        return { kind: 'format', field: 'time', detail: 'use HH:mm' };
      }
      return { kind: 'format', field: 'date', detail: 'choose a date' };
    }
    if (resolveLocal(time, fixedOffsetMs).at > now) return undefined;
    const today = civilOfDay(localDayOf(now, fixedOffsetMs));
    const sameDay = today.year === time.civil.year && today.month === time.civil.month && today.day === time.civil.day;
    return { kind: 'past', field: sameDay ? 'time' : 'date' };
  }
  if (schedule.kind === 'every') {
    if (schedule.minutes < SCHEDULE_EVERY_MIN || schedule.minutes > SCHEDULE_EVERY_MAX || !Number.isInteger(schedule.minutes)) {
      return {
        kind: 'range',
        field: 'every',
        detail: `${schedule.minutes}`,
        min: SCHEDULE_EVERY_MIN,
        max: SCHEDULE_EVERY_MAX,
      };
    }
    if (!Number.isFinite(schedule.from) || schedule.from < 0) {
      return { kind: 'format', field: 'every', detail: 'a start time' };
    }
    const runs = nextScheduleRuns(schedule, now, 1, now + SCHEDULE_HORIZON_MS, fixedOffsetMs);
    return runs.length === 0 ? { kind: 'never', field: 'every' } : undefined;
  }
  if (schedule.kind === 'weekly') {
    if (schedule.days.length === 0) return { kind: 'empty', field: 'days' };
    if (new Set<number>(schedule.days).size !== schedule.days.length) {
      return { kind: 'format', field: 'days', detail: 'each day once' };
    }
    for (let i = 0; i < schedule.days.length; i++) {
      const d = schedule.days[i];
      if (!Number.isInteger(d) || d < 0 || d > 6) {
        return { kind: 'range', field: 'days', detail: `${d}`, min: 0, max: 6 };
      }
    }
    return parseClockCivil(schedule.time) === undefined
      ? { kind: 'format', field: 'time', detail: 'use HH:mm' }
      : undefined;
  }
  if (schedule.kind === 'cron') {
    const parsed = parseCron(schedule.expression);
    if (parsed.problem !== undefined || parsed.cron === undefined) return parsed.problem;
    const runs = nextScheduleRuns(schedule, now, 200, now + SCHEDULE_HORIZON_MS, fixedOffsetMs);
    if (runs.length === 0) return { kind: 'never', field: 'expression' };
    for (let i = 1; i < runs.length; i++) {
      if (runs[i].at - runs[i - 1].at < SCHEDULE_MIN_GAP_MS) {
        return { kind: 'frequent', field: cronFrequentField(parsed.cron) };
      }
    }
    return undefined;
  }
  return { kind: 'format', field: 'expression', detail: 'an unknown kind of schedule' };
}

export function schedulesEqual(a: RoutineSchedule, b: RoutineSchedule): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'once' && b.kind === 'once') return a.at === b.at;
  if (a.kind === 'every' && b.kind === 'every') return a.minutes === b.minutes && a.from === b.from;
  if (a.kind === 'weekly' && b.kind === 'weekly') {
    if (a.time !== b.time || a.days.length !== b.days.length) return false;
    const sa = a.days.slice().sort((x: number, y: number): number => x - y);
    const sb = b.days.slice().sort((x: number, y: number): number => x - y);
    for (let i = 0; i < sa.length; i++) {
      if (sa[i] !== sb[i]) return false;
    }
    return true;
  }
  if (a.kind === 'cron' && b.kind === 'cron') return a.expression.trim() === b.expression.trim();
  if (a.kind === 'unknown' && b.kind === 'unknown') return a.rawKind === b.rawKind;
  return false;
}

export function permissionScopesEqual(a: PermissionScope, b: PermissionScope): boolean {
  return a.level === b.level && a.web === b.web;
}

export function isRoutineRunActive(status: RunStatus): boolean {
  return status === 'queued' || status === 'starting' || status === 'running' || status === 'waiting';
}
