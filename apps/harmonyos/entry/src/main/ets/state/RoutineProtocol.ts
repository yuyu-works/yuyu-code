// Pure TypeScript wire decoders & encoders for Kettu Routines RPCs, live events, and routine_change cards.
// Mirrors YuyuKit/RoutineTypes.swift, Schedule.swift, and HostClient+Routines.swift.

import type {
  FromDevice,
  PermissionScope,
  PermissionScopeLevel,
  Routine,
  RoutineChangeAction,
  RoutineChangeCardFields,
  RoutineChangeEntry,
  RoutineChangeOutcome,
  RoutineDraft,
  RoutineHold,
  RoutineHoldLevel,
  RoutineListProblem,
  RoutineListResult,
  RoutineOption,
  RoutinePause,
  RoutinePermissionMode,
  RoutineRef,
  RoutineReportPolicy,
  RoutineRun,
  RoutineRunError,
  RoutineRunPage,
  RoutineSchedule,
  RoutineTrigger,
  RoutineUnseen,
  RoutineUpdatePatch,
  RunStatus,
  RunTrigger,
  SessionTokenTotals,
} from '../../../../../yuyu_kit/src/main/ets/index';
import {
  parseRoutineWaitReason,
  ROUTINE_KEPT_RUN_CHOICES,
  STANDARD_PERMISSION_SCOPE,
  standardRoutineSchedule,
} from '../../../../../yuyu_kit/src/main/ets/index';

type WireObj = Record<string, unknown>;

function asObj(value: unknown): WireObj | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as WireObj : undefined;
}

function asArr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown, fallback: string = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function optStr(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function num(value: unknown, fallback: number = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function optNum(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function parseFromDeviceLocal(value: unknown): FromDevice | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  const name = str(raw.name);
  if (id.length === 0 && name.length === 0) return undefined;
  return { id, name };
}

function parseScopeLevel(value: unknown): PermissionScopeLevel {
  const s = str(value);
  if (s === 'edit' || s === 'commands') return s;
  return 'read';
}

export function parsePermissionScope(value: unknown): PermissionScope {
  const raw = asObj(value);
  if (raw === undefined) return { level: STANDARD_PERMISSION_SCOPE.level, web: STANDARD_PERMISSION_SCOPE.web };
  return {
    level: parseScopeLevel(raw.level),
    web: raw.web === true,
  };
}

export function parseRoutineSchedule(value: unknown): RoutineSchedule {
  const raw = asObj(value);
  if (raw === undefined) return { kind: 'unknown', rawKind: '' };
  const kind = str(raw.kind);
  const timeZone = optStr(raw.timeZone);
  if (kind === 'once') {
    return timeZone ? { kind: 'once', at: str(raw.at), timeZone } : { kind: 'once', at: str(raw.at) };
  }
  if (kind === 'every') {
    return {
      kind: 'every',
      minutes: Math.round(num(raw.minutes, 60)),
      from: num(raw.from, 0),
    };
  }
  if (kind === 'weekly') {
    const days: number[] = [];
    for (const item of asArr(raw.days)) {
      if (typeof item === 'number' && Number.isFinite(item)) {
        days.push(Math.round(item));
      }
    }
    if (timeZone) return { kind: 'weekly', days, time: str(raw.time, '09:00'), timeZone };
    return {
      kind: 'weekly',
      days,
      time: str(raw.time, '09:00'),
    };
  }
  if (kind === 'cron') {
    if (timeZone) return { kind: 'cron', expression: str(raw.expression), timeZone };
    return { kind: 'cron', expression: str(raw.expression) };
  }
  return { kind: 'unknown', rawKind: kind };
}

export function encodeRoutineSchedule(schedule: RoutineSchedule): WireObj {
  if (schedule.kind === 'once') {
    if (schedule.timeZone) return { kind: 'once', at: schedule.at, timeZone: schedule.timeZone };
    return { kind: 'once', at: schedule.at };
  }
  if (schedule.kind === 'every') {
    return { kind: 'every', minutes: schedule.minutes, from: schedule.from };
  }
  if (schedule.kind === 'weekly') {
    if (schedule.timeZone) return { kind: 'weekly', days: schedule.days.slice(), time: schedule.time, timeZone: schedule.timeZone };
    return { kind: 'weekly', days: schedule.days.slice(), time: schedule.time };
  }
  if (schedule.kind === 'cron') {
    if (schedule.timeZone) return { kind: 'cron', expression: schedule.expression, timeZone: schedule.timeZone };
    return { kind: 'cron', expression: schedule.expression };
  }
  return { kind: schedule.rawKind };
}

export function parseRoutineTrigger(value: unknown): RoutineTrigger {
  const raw = asObj(value);
  if (raw === undefined) {
    return { kind: 'schedule', schedule: standardRoutineSchedule() };
  }
  return {
    kind: str(raw.kind, 'schedule'),
    schedule: parseRoutineSchedule(raw.schedule),
  };
}

function parseRoutineOptions(value: unknown): RoutineOption[] {
  const out: RoutineOption[] = [];
  for (const item of asArr(value)) {
    const raw = asObj(item);
    if (raw === undefined) continue;
    const id = str(raw.id);
    if (id.length === 0) continue;
    if (typeof raw.value === 'string' || typeof raw.value === 'boolean') {
      out.push({ id, value: raw.value });
    }
  }
  return out;
}

function encodeRoutineOptions(options: RoutineOption[]): WireObj[] {
  const out: WireObj[] = [];
  for (let i = 0; i < options.length; i++) {
    out.push({ id: options[i].id, value: options[i].value });
  }
  return out;
}

function parseRunTrigger(value: unknown): RunTrigger {
  const s = str(value);
  if (s.length > 0) return s;
  return 'schedule';
}

function parseRunStatus(value: unknown): RunStatus {
  const s = str(value);
  return s.length > 0 ? s : 'queued';
}

function parseTokenTotals(value: unknown): SessionTokenTotals | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const input = optNum(raw.input);
  const output = optNum(raw.output);
  if (input === undefined && output === undefined) return undefined;
  const totals: SessionTokenTotals = {
    input: Math.max(0, Math.round(input ?? 0)),
    output: Math.max(0, Math.round(output ?? 0)),
  };
  const cacheRead = optNum(raw.cacheRead);
  const cacheWrite = optNum(raw.cacheWrite);
  if (cacheRead !== undefined) totals.cacheRead = Math.max(0, Math.round(cacheRead));
  if (cacheWrite !== undefined) totals.cacheWrite = Math.max(0, Math.round(cacheWrite));
  return totals;
}

export function parseRoutineRun(value: unknown): RoutineRun | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  const routineId = str(raw.routineId);
  if (id.length === 0 || routineId.length === 0) return undefined;

  const changedFiles: string[] = [];
  for (const item of asArr(raw.changedFiles)) {
    if (typeof item === 'string' && item.length > 0) changedFiles.push(item);
  }

  let error: RoutineRunError | undefined = undefined;
  const rawErr = asObj(raw.error);
  if (rawErr !== undefined) {
    const msg = str(rawErr.message);
    if (msg.length > 0) {
      error = { message: msg, detail: optStr(rawErr.detail) };
    }
  }

  const run: RoutineRun = {
    id,
    routineId,
    trigger: parseRunTrigger(raw.trigger),
    count: Math.max(1, Math.round(num(raw.count, 1))),
    status: parseRunStatus(raw.status),
    workingMs: Math.max(0, num(raw.workingMs, 0)),
    changedFiles,
    seen: typeof raw.seen === 'boolean' ? raw.seen : true,
  };
  const scheduledFor = optNum(raw.scheduledFor);
  const reason = optStr(raw.reason);
  const pausePercent = optNum(raw.pausePercent);
  const sessionId = optStr(raw.sessionId);
  const startedAt = optNum(raw.startedAt);
  const endedAt = optNum(raw.endedAt);
  const stopReason = optStr(raw.stopReason);
  const output = optStr(raw.output);
  const usage = parseTokenTotals(raw.usage);
  if (scheduledFor !== undefined) run.scheduledFor = scheduledFor;
  if (reason !== undefined) run.reason = reason;
  if (pausePercent !== undefined) run.pausePercent = pausePercent;
  if (sessionId !== undefined) run.sessionId = sessionId;
  if (startedAt !== undefined) run.startedAt = startedAt;
  if (endedAt !== undefined) run.endedAt = endedAt;
  if (stopReason !== undefined) run.stopReason = stopReason;
  if (error !== undefined) run.error = error;
  if (output !== undefined) run.output = output;
  if (usage !== undefined) run.usage = usage;
  return run;
}

export function parseRoutineRef(value: unknown): RoutineRef | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const routineId = str(raw.routineId);
  const runId = str(raw.runId);
  if (routineId.length === 0 || runId.length === 0) return undefined;
  const ref: RoutineRef = {
    routineId,
    runId,
    trigger: parseRunTrigger(raw.trigger),
  };
  const scheduledFor = optNum(raw.scheduledFor);
  if (scheduledFor !== undefined) ref.scheduledFor = scheduledFor;
  return ref;
}

function parseRoutinePause(value: unknown): RoutinePause | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const agentId = str(raw.agentId);
  const win = str(raw.window);
  if (agentId.length === 0 && win.length === 0) return undefined;
  const pause: RoutinePause = { agentId, window: win };
  const usedPercent = optNum(raw.usedPercent);
  const resetsAt = optNum(raw.resetsAt);
  if (usedPercent !== undefined) pause.usedPercent = usedPercent;
  if (resetsAt !== undefined) pause.resetsAt = resetsAt;
  return pause;
}

function parseRoutineUnseen(value: unknown): RoutineUnseen {
  const raw = asObj(value);
  if (raw === undefined) return { failed: 0, ended: 0 };
  return {
    failed: Math.max(0, Math.round(num(raw.failed, 0))),
    ended: Math.max(0, Math.round(num(raw.ended, 0))),
  };
}

export function hasRoutineFullAccess(rt: Routine): boolean {
  return (rt.botId ?? '').trim().length > 0 && rt.scope.level === 'commands' && rt.botFullAccess === true;
}

export function standaloneRoutinePermissionMode(rt: Routine): string | undefined {
  if ((rt.botId ?? '').trim().length > 0) return undefined;
  const raw = (rt.permissionMode ?? '').trim();
  return raw.length > 0 ? raw : undefined;
}

export function hasStandaloneRoutineFullAccess(rt: Routine): boolean {
  return standaloneRoutinePermissionMode(rt) === 'full-access';
}

export function supportsRoutineFullAccess(rt: Routine, features: string[]): boolean {
  return (rt.botId ?? '').trim().length > 0 && features.includes('bot-routine-full-access');
}

export function shouldShowRoutineFullAccess(
  rt: Routine,
  hostOnline: boolean,
  features: string[],
): boolean {
  if (rt.scope.level !== 'commands') return false;
  if (hostOnline) return supportsRoutineFullAccess(rt, features);
  return hasRoutineFullAccess(rt);
}

export function matchesRoutineScopeContext(target: Routine, current: Routine): boolean {
  return current.id === target.id &&
    current.hostId === target.hostId &&
    current.botId === target.botId &&
    current.projectPath === target.projectPath &&
    current.agentId === target.agentId &&
    current.scope.level === target.scope.level &&
    current.scope.web === target.scope.web &&
    (current.botFullAccess === true) === (target.botFullAccess === true) &&
    (current.permissionMode ?? '') === (target.permissionMode ?? '');
}

export function matchesRoutineScopeTarget(target: Routine, current: Routine | undefined): boolean {
  return current !== undefined && current.updatedAt === target.updatedAt && current.prompt === target.prompt &&
    matchesRoutineScopeContext(target, current);
}

export function matchesRoutineGrantTarget(target: Routine, current: Routine | undefined): boolean {
  return target.scope.level === 'commands' && target.botFullAccess !== true &&
    matchesRoutineScopeTarget(target, current);
}

// A prompt save can change the prompt and revision before the question is shown.
export function matchesRoutineGrantContext(target: Routine, current: Routine): boolean {
  return target.scope.level === 'commands' && target.botFullAccess !== true &&
    matchesRoutineScopeContext(target, current);
}

export function canGrantRoutineAccess(
  target: Routine,
  current: Routine | undefined,
  features: string[],
): boolean {
  return matchesRoutineGrantTarget(target, current) &&
    current !== undefined &&
    supportsRoutineFullAccess(current, features);
}

export type RoutineFullAccessGrantOutcome = 'submitted' | 'target_changed' | 'aborted';

export interface RoutineFullAccessGrantDeps {
  isReady: () => boolean;
  currentRoutine: () => Routine | undefined;
  features: () => string[];
  verify: () => Promise<boolean>;
  fetchFresh: () => Promise<Routine | undefined>;
  submit: (patch: RoutineUpdatePatch) => Promise<void>;
}

export async function executeRoutineFullAccessGrant(
  target: Routine,
  deps: RoutineFullAccessGrantDeps,
): Promise<RoutineFullAccessGrantOutcome> {
  if (!deps.isReady() || target.scope.level !== 'commands') return 'aborted';
  const initial = deps.currentRoutine();
  if (initial === undefined || !supportsRoutineFullAccess(initial, deps.features()) || initial.botFullAccess === true) {
    return 'aborted';
  }
  if (!matchesRoutineGrantTarget(target, initial)) return 'target_changed';

  if (!await deps.verify()) return 'aborted';
  if (!deps.isReady()) return 'aborted';

  const afterVerify = deps.currentRoutine();
  if (
    afterVerify === undefined ||
    !supportsRoutineFullAccess(afterVerify, deps.features()) ||
    afterVerify.botFullAccess === true
  ) {
    return 'aborted';
  }
  if (!matchesRoutineGrantTarget(target, afterVerify)) return 'target_changed';

  let fresh: Routine | undefined;
  try {
    fresh = await deps.fetchFresh();
  } catch {
    return 'aborted';
  }
  if (!deps.isReady()) return 'aborted';
  if (!matchesRoutineGrantTarget(target, deps.currentRoutine())) return 'target_changed';
  if (fresh === undefined) return 'aborted';
  if (!supportsRoutineFullAccess(fresh, deps.features()) || fresh.botFullAccess === true) {
    return 'aborted';
  }
  if (!matchesRoutineGrantTarget(target, fresh)) return 'target_changed';

  await deps.submit({ scope: { level: fresh.scope.level, web: fresh.scope.web }, botFullAccess: true });
  return 'submitted';
}

export function parseRoutine(value: unknown, hostId: string): Routine | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  if (id.length === 0) return undefined;
  const routine: Routine = {
    id,
    hostId,
    name: str(raw.name),
    prompt: str(raw.prompt),
    agentId: str(raw.agentId, 'claude-code'),
    options: parseRoutineOptions(raw.options),
    trigger: parseRoutineTrigger(raw.trigger),
    scope: parsePermissionScope(raw.scope),
    timeLimitMinutes: Math.max(1, Math.round(num(raw.timeLimitMinutes, 60))),
    enabled: raw.enabled === true,
    createdAt: num(raw.createdAt, 0),
    updatedAt: num(raw.updatedAt, 0),
    checkedThrough: num(raw.checkedThrough, 0),
    state: str(raw.state, raw.enabled === true ? 'on' : 'off'),
    unseen: parseRoutineUnseen(raw.unseen),
    sessions: Math.max(0, Math.round(num(raw.sessions, 0))),
  };
  const level = optStr(asObj(raw.scope)?.level);
  if (level && level !== 'read' && level !== 'edit' && level !== 'commands') routine.unknownScope = true;
  const projectPath = optStr(raw.projectPath);
  const botId = optStr(raw.botId);
  const nextRunAt = optNum(raw.nextRunAt);
  const pause = parseRoutinePause(raw.pause);
  const pausePercent = optNum(raw.pausePercent);
  const activeRun = parseRoutineRun(raw.activeRun);
  const lastRun = parseRoutineRun(raw.lastRun);
  if (projectPath !== undefined) routine.projectPath = projectPath;
  if (Array.isArray(raw.readRoots)) {
    const roots: string[] = [];
    for (const entry of raw.readRoots) {
      if (typeof entry === 'string' && entry.length > 0) roots.push(entry);
    }
    if (roots.length > 0) routine.readRoots = roots;
  }
  if (botId !== undefined) routine.botId = botId;
  if (typeof raw.inheritBotAgent === 'boolean') routine.inheritBotAgent = raw.inheritBotAgent;
  if (typeof raw.botFullAccess === 'boolean') routine.botFullAccess = raw.botFullAccess;
  const permissionMode = optStr(raw.permissionMode);
  if (permissionMode !== undefined) routine.permissionMode = permissionMode;
  if (typeof raw.allowSubsessions === 'boolean') routine.allowSubsessions = raw.allowSubsessions;
  const rawReportPolicy = optStr(raw.reportPolicy);
  if (rawReportPolicy === 'always' || rawReportPolicy === 'on_error' || rawReportPolicy === 'never') {
    routine.reportPolicy = rawReportPolicy as RoutineReportPolicy;
  }
  const kept = optNum(raw.keptRunSessions);
  if (kept !== undefined) {
    const rounded = Math.round(kept);
    if (ROUTINE_KEPT_RUN_CHOICES.includes(rounded)) routine.keptRunSessions = rounded;
  }
  if (typeof raw.keepAllRunSessions === 'boolean') routine.keepAllRunSessions = raw.keepAllRunSessions;
  if (typeof raw.startedOutside === 'boolean') routine.startedOutside = raw.startedOutside;
  if (raw.hold !== undefined && raw.hold !== null) {
    const holdObj = asObj(raw.hold);
    const holdOutside = holdObj !== undefined && typeof holdObj.outside === 'boolean' ? holdObj.outside : undefined;
    const holdLevelStr = holdObj !== undefined ? optStr(holdObj.level) : undefined;
    const validLevel = holdLevelStr === 'read' || holdLevelStr === 'write' ||
      holdLevelStr === 'commands' || holdLevelStr === 'full';
    if (holdOutside !== undefined && validLevel) {
      const parsedHold: RoutineHold = { outside: holdOutside, level: holdLevelStr as RoutineHoldLevel };
      routine.hold = parsedHold;
    } else {
      routine.hold = { outside: true, level: 'read', unreadable: true };
    }
  }
  const waiting = parseRoutineWaitReason(optStr(asObj(raw.waiting)?.for));
  if (nextRunAt !== undefined) routine.nextRunAt = nextRunAt;
  if (pause !== undefined) routine.pause = pause;
  if (pausePercent !== undefined) routine.pausePercent = pausePercent;
  if (waiting !== undefined) routine.waiting = waiting;
  if (activeRun !== undefined) routine.activeRun = activeRun;
  if (lastRun !== undefined) routine.lastRun = lastRun;
  return routine;
}

export function withRoutineRuns(
  routine: Routine,
  activeRun: RoutineRun | undefined,
  lastRun: RoutineRun | undefined,
): Routine {
  return { ...routine, activeRun, lastRun };
}

export function parseRoutineList(value: unknown, hostId: string): RoutineListResult {
  const raw = asObj(value);
  if (raw === undefined) return { routines: [] };
  const zone = optStr(raw.timeZone);
  const routines: Routine[] = [];
  for (const item of asArr(raw.routines)) {
    const parsed = parseRoutine(item, hostId);
    if (parsed !== undefined) {
      if (zone) parsed.hostTimeZone = zone;
      routines.push(parsed);
    }
  }
  let problem: RoutineListProblem | undefined = undefined;
  const rawProb = asObj(raw.problem);
  if (rawProb !== undefined) {
    const reason = str(rawProb.reason);
    if (reason.length > 0) {
      problem = { reason, backup: optStr(rawProb.backup) };
    }
  }
  const list: RoutineListResult = problem !== undefined ? { routines, problem } : { routines };
  if (zone) list.timeZone = zone;
  return list;
}

export function parseRoutineRunPage(value: unknown): RoutineRunPage {
  const raw = asObj(value);
  if (raw === undefined) return { runs: [] };
  const runs: RoutineRun[] = [];
  for (const item of asArr(raw.runs)) {
    const parsed = parseRoutineRun(item);
    if (parsed !== undefined) runs.push(parsed);
  }
  const older = optNum(raw.older);
  return older !== undefined ? { runs, older } : { runs };
}

export function buildRoutineRunsParams(routineId: string, before?: number): Object {
  const out: WireObj = { routineId };
  if (before !== undefined && Number.isFinite(before)) {
    out.before = Math.trunc(before);
  }
  return out;
}

export function encodeRoutineDraft(draft: RoutineDraft): WireObj {
  const params: WireObj = {
    name: draft.name,
    prompt: draft.prompt,
    agentId: draft.agentId,
    projectPath: draft.projectPath,
    options: encodeRoutineOptions(draft.options),
    trigger: {
      kind: 'schedule',
      schedule: encodeRoutineSchedule(draft.schedule),
    },
    scope: {
      level: draft.scope.level,
      web: draft.scope.web,
    },
    timeLimitMinutes: draft.timeLimitMinutes,
  };
  if (draft.readRoots !== undefined && draft.readRoots.length > 0) params.readRoots = draft.readRoots.slice();
  if (draft.botId !== undefined && draft.botId.length > 0) params.botId = draft.botId;
  if (draft.inheritBotAgent === true) params.inheritBotAgent = true;
  if (draft.permissionMode === 'ask' || draft.permissionMode === 'accept-edits' || draft.permissionMode === 'auto') {
    params.permissionMode = draft.permissionMode;
  }
  if (draft.allowSubsessions === true) params.allowSubsessions = true;
  if (draft.reportPolicy === 'always' || draft.reportPolicy === 'on_error' || draft.reportPolicy === 'never') {
    params.reportPolicy = draft.reportPolicy;
  }
  if (draft.keptRunSessions !== undefined && ROUTINE_KEPT_RUN_CHOICES.includes(draft.keptRunSessions)) {
    params.keptRunSessions = draft.keptRunSessions;
  }
  if (draft.keepAllRunSessions === true) params.keepAllRunSessions = true;
  if (draft.enabled !== undefined) params.enabled = draft.enabled;
  return params;
}

export function encodeRoutineUpdateChanges(patch: RoutineUpdatePatch): WireObj {
  const changes: WireObj = {};
  if (patch.name !== undefined) changes.name = patch.name;
  if (patch.prompt !== undefined) changes.prompt = patch.prompt;
  if (patch.agentId !== undefined) changes.agentId = patch.agentId;
  if (patch.projectPathSet === true || patch.projectPath !== undefined) {
    changes.projectPath = patch.projectPath ?? null;
  }
  if (patch.options !== undefined) changes.options = encodeRoutineOptions(patch.options);
  if (patch.schedule !== undefined) {
    changes.trigger = {
      kind: 'schedule',
      schedule: encodeRoutineSchedule(patch.schedule),
    };
  }
  if (patch.scope !== undefined) {
    changes.scope = { level: patch.scope.level, web: patch.scope.web };
    if (patch.botFullAccess !== undefined) {
      changes.botFullAccess = patch.botFullAccess && patch.scope.level === 'commands';
    }
  }
  if (patch.clearPermissionMode === true) {
    changes.permissionMode = null;
  }
  if (patch.timeLimitMinutes !== undefined) changes.timeLimitMinutes = patch.timeLimitMinutes;
  if (patch.enabled !== undefined) changes.enabled = patch.enabled;
  return changes;
}

// MARK: routine_change Thread Entry (iOS PR #95)

function parseRoutinePermissionMode(value: unknown): RoutinePermissionMode | undefined {
  const s = optStr(value);
  return s;
}

function parseRoutineCardFields(value: unknown): RoutineChangeCardFields | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const fields: RoutineChangeCardFields = {
    name: str(raw.name),
    prompt: str(raw.prompt),
    schedule: parseRoutineSchedule(raw.schedule),
    agentId: str(raw.agentId, 'claude-code'),
    scope: parsePermissionScope(raw.scope),
    timeLimitMinutes: Math.max(1, Math.round(num(raw.timeLimitMinutes, 60))),
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
  };
  const projectPath = optStr(raw.projectPath);
  const model = optStr(raw.model);
  const effort = optStr(raw.effort);
  const permissionMode = parseRoutinePermissionMode(raw.permissionMode);
  if (projectPath !== undefined) fields.projectPath = projectPath;
  if (Array.isArray(raw.readRoots)) {
    const roots: string[] = [];
    for (let i = 0; i < raw.readRoots.length; i++) {
      const r = raw.readRoots[i];
      if (typeof r === 'string' && r.length > 0) roots.push(r);
    }
    if (roots.length > 0) fields.readRoots = roots;
  }
  if (model !== undefined) fields.model = model;
  if (effort !== undefined) fields.effort = effort;
  if (permissionMode !== undefined) fields.permissionMode = permissionMode;
  if (typeof raw.allowSubsessions === 'boolean') fields.allowSubsessions = raw.allowSubsessions;
  return fields;
}

function parseRoutineChangeAction(value: unknown): RoutineChangeAction | undefined {
  const s = str(value);
  if (s === 'create' || s === 'update' || s === 'delete' || s === 'run') return s;
  return undefined;
}

function parseRoutineChangeOutcome(value: unknown, fallbackRoutineId?: string): RoutineChangeOutcome | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const kind = str(raw.kind);
  if (kind === 'done') {
    return { kind: 'done', routineId: optStr(raw.routineId) ?? fallbackRoutineId ?? '' };
  }
  if (kind === 'declined' || kind === 'expired' || kind === 'ended') {
    return { kind };
  }
  if (kind === 'failed') {
    return { kind: 'failed', message: str(raw.message) };
  }
  return undefined;
}

export function parseRoutineChangeEntry(value: unknown): RoutineChangeEntry | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  const action = parseRoutineChangeAction(raw.action);
  const routine = parseRoutineCardFields(raw.routine);
  if (id.length === 0 || action === undefined || routine === undefined) return undefined;
  const routineId = optStr(raw.routineId);
  const entry: RoutineChangeEntry = {
    id,
    action,
    routine,
    expiresAt: num(raw.expiresAt, 0),
  };
  if (routineId !== undefined) entry.routineId = routineId;
  const before = parseRoutineCardFields(raw.before);
  if (before !== undefined) entry.before = before;
  const sessions = optNum(raw.sessions);
  if (sessions !== undefined) entry.sessions = Math.max(0, Math.round(sessions));
  const holdObj = asObj(raw.hold);
  if (holdObj !== undefined && typeof holdObj.outside === 'boolean') {
    const level = optStr(holdObj.level);
    entry.hold = level !== undefined ? { outside: holdObj.outside, level } : { outside: holdObj.outside };
  }
  const outcome = parseRoutineChangeOutcome(raw.outcome, routineId);
  if (outcome !== undefined) entry.outcome = outcome;
  const device = parseFromDeviceLocal(raw.device);
  if (device !== undefined) entry.device = device;
  const after = optStr(raw.after);
  if (after !== undefined) entry.after = after;
  return entry;
}
