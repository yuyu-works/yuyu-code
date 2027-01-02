// Pure TypeScript wire decoders & encoders for Kettu workflow library, workflow task RPCs,
// task delivery blocks, git branches, artifact comments, and session outputs.
// Mirrors YuyuKit/WorkflowTypes.swift, HostClient+Tasks.swift, ProjectTypes.swift, HostClient+Overview.swift.

import { STEP_PICK_EXTRA_KEYS, parseHeldByUser, parseSessionPinScope, parseTaskSummaryEdges, readStepPickExtra } from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  ApprovedWorkflow,
  ArrowView,
  ArtifactCommentItem,
  ArtifactCommentThread,
  BlockedPoolIssue,
  BlockedReason,
  BranchInfo,
  BranchList,
  BranchRemote,
  HandedDocument,
  HeldPick,
  PendingWorkflowRead,
  PendingWorkflowVersion,
  PickedBy,
  PlanStep,
  PullRequestRef,
  RemoteBranchInfo,
  RoundMerge,
  RoundState,
  RoundStuck,
  RoundView,
  SentBack,
  SessionOutputArtifact,
  SessionOutputs,
  SessionTaskRef,
  StepPick,
  StepState,
  StuckReason,
  TaskDeliverable,
  TaskDeliveryEntry,
  TaskDeliveryStatus,
  TaskEnd,
  TaskFromRef,
  TaskNeedKind,
  TaskNeedSummary,
  TaskNote,
  TaskRoundSummary,
  TaskStartInput,
  TaskStatus,
  TaskStepSummary,
  TaskSummary,
  TaskViewSummary,
  WaitingView,
  WorkflowApproval,
  WorkflowDefinition,
  UnreadableWorkflow,
  WorkflowEntry,
  WorkflowFile,
  WorkflowHandIn,
  WorkflowLite,
  WorkflowLocale,
  WorkflowOrigin,
  WorkflowOutcome,
  WorkflowProblem,
  WorkflowRefresh,
  WorkflowSettings,
  WorkflowSettingsAgent,
  WorkflowSource,
  WorkflowStep,
  WorkflowStepBy,
  WorkflowStepLite,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { hostMessage } from '../../../../../yuyu_kit/src/main/ets/index';
import { parseTaskKeptWorktrees } from '../../../../../yuyu_kit/src/main/ets/index';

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

function strArray(value: unknown): string[] {
  const out: string[] = [];
  for (const item of asArr(value)) {
    if (typeof item === 'string' && item.length > 0) out.push(item);
  }
  return out;
}

function parseTaskStatus(value: unknown): TaskStatus {
  const s = str(value);
  if (s === 'running' || s === 'done' || s === 'dropped' || s === 'cancelled') return s;
  return 'unknown';
}

function parseTaskEnd(value: unknown): TaskEnd | undefined {
  if (value === undefined || value === null) return undefined;
  const s = str(value);
  if (s === 'done' || s === 'dropped') return s;
  return 'unknown';
}

function parseStepState(value: unknown): StepState {
  const s = str(value);
  if (s === 'not_reached' || s === 'waiting' || s === 'running' ||
    s === 'needs_you' || s === 'error' || s === 'done') {
    return s;
  }
  return 'unknown';
}

function parseNeedKind(value: unknown): TaskNeedKind {
  const s = str(value);
  if (s === 'person' || s === 'review' || s === 'asking' ||
    s === 'blocked' || s === 'stuck' || s === 'end_merge' || s === 'circuit_breaker') {
    return s;
  }
  return 'unknown';
}

function parseStepBy(value: unknown): WorkflowStepBy {
  const s = str(value);
  if (s === 'agent' || s === 'you') return s;
  return 'unknown';
}

function parseHandIn(value: unknown): WorkflowHandIn {
  const s = str(value);
  if (s === 'document' || s === 'outcome' || s === 'note') return s;
  return 'unknown';
}

function parseRoundState(value: unknown): RoundState {
  const s = str(value);
  if (s === 'queued' || s === 'starting' || s === 'working' || s === 'picking' ||
    s === 'reviewing' || s === 'person' || s === 'stuck' || s === 'done' || s === 'stopped') {
    return s;
  }
  return 'unknown';
}

function parseStuckReason(value: unknown): StuckReason {
  const s = str(value);
  if (s === 'send_back_limit' || s === 'no_report' || s === 'no_pick' ||
    s === 'picks_refused' || s === 'session_gone' || s === 'start_failed' ||
    s === 'merge_failed' || s === 'paths_outside') {
    return s;
  }
  return 'unknown';
}

function parseWorkflowSource(value: unknown): WorkflowSource {
  const s = str(value);
  if (s === 'official' || s === 'github' || s === 'file' || s === 'agent' || s === 'user' || s === 'community') {
    return s;
  }
  return 'unknown';
}

function parseWorkflowApproval(value: unknown): WorkflowApproval {
  const s = str(value);
  if (s === 'official' || s === 'approved' || s === 'pending' || s === 'changed') return s;
  return 'unknown';
}

function projectNameFromPath(projectPath: string): string {
  return projectPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
}

export function parseSessionTaskRef(value: unknown): SessionTaskRef | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const taskId = str(raw.taskId);
  const stepId = str(raw.stepId);
  const roundId = str(raw.roundId);
  if (taskId.length === 0 || stepId.length === 0) return undefined;
  return { taskId, stepId, roundId };
}

export function parsePullRequestRef(value: unknown): PullRequestRef | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const url = str(raw.url);
  const prNumber = optNum(raw.number);
  if (url.length === 0 || prNumber === undefined) return undefined;
  const state = optStr(raw.state);
  return state !== undefined ? { url, number: Math.round(prNumber), state } : { url, number: Math.round(prNumber) };
}

function parseTaskFrom(value: unknown): TaskFromRef | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const sessionId = optStr(raw.sessionId);
  return sessionId !== undefined ? { sessionId } : undefined;
}

export function parseStepPick(value: unknown): StepPick | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const agentId = str(raw.agentId);
  if (agentId.length === 0) return undefined;
  const model = typeof raw.model === 'string' && raw.model.length > 0 ? raw.model : null;
  const effort = typeof raw.effort === 'string' && raw.effort.length > 0 ? raw.effort : null;
  const pick: StepPick = { agentId, model, effort };
  const extra = readStepPickExtra(raw as Object);
  if (extra !== undefined) pick.extra = extra;
  return pick;
}

export function encodeStepPick(pick: StepPick | null): WireObj | null {
  if (pick === null) return null;
  // The computer refuses a pick without both; null leaves them to the agent.
  const wire: WireObj = {};
  if (pick.extra !== undefined) {
    const keys = Object.keys(pick.extra);
    for (let i = 0; i < STEP_PICK_EXTRA_KEYS.length; i++) {
      const key = STEP_PICK_EXTRA_KEYS[i];
      if (keys.includes(key) && pick.extra[key] !== undefined) wire[key] = pick.extra[key];
    }
  }
  wire.agentId = pick.agentId;
  wire.model = pick.model !== undefined && pick.model !== null && pick.model.length > 0 ? pick.model : null;
  wire.effort = pick.effort !== undefined && pick.effort !== null && pick.effort.length > 0 ? pick.effort : null;
  return wire;
}

function parsePinsMap(value: unknown): Record<string, StepPick> {
  const out: Record<string, StepPick> = {};
  const raw = asObj(value);
  if (raw === undefined) return out;
  for (const key of Object.keys(raw)) {
    const pick = parseStepPick(raw[key]);
    if (pick !== undefined) out[key] = pick;
  }
  return out;
}

function parseLocalesMap(value: unknown): Record<string, WorkflowLocale> {
  const locales: Record<string, WorkflowLocale> = {};
  const rawLocales = asObj(value);
  if (rawLocales === undefined) return locales;
  for (const key of Object.keys(rawLocales)) {
    const loc = asObj(rawLocales[key]);
    if (loc === undefined) continue;
    const entry: WorkflowLocale = {};
    const name = optStr(loc.name);
    const description = optStr(loc.description);
    if (name !== undefined) entry.name = name;
    if (description !== undefined) entry.description = description;
    const rawSteps = asObj(loc.steps);
    if (rawSteps !== undefined) {
      const stepMap: Record<string, string> = {};
      for (const stepKey of Object.keys(rawSteps)) {
        const stepName = optStr(rawSteps[stepKey]);
        if (stepName !== undefined) stepMap[stepKey] = stepName;
      }
      entry.steps = stepMap;
    }
    const rawOutcomes = asObj(loc.outcomes);
    if (rawOutcomes !== undefined) {
      const outcomesMap: Record<string, Record<string, string>> = {};
      for (const stepKey of Object.keys(rawOutcomes)) {
        const rawStepOutcomes = asObj(rawOutcomes[stepKey]);
        if (rawStepOutcomes === undefined) continue;
        const stepOutcomes: Record<string, string> = {};
        for (const outcomeKey of Object.keys(rawStepOutcomes)) {
          const outcomeLabel = optStr(rawStepOutcomes[outcomeKey]);
          if (outcomeLabel !== undefined) stepOutcomes[outcomeKey] = outcomeLabel;
        }
        outcomesMap[stepKey] = stepOutcomes;
      }
      entry.outcomes = outcomesMap;
    }
    locales[key] = entry;
  }
  return locales;
}

function positiveLimit(value: number | undefined): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function parseWorkflowDefinition(value: unknown): WorkflowDefinition | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const rawSteps = asArr(raw.steps);
  if (rawSteps.length === 0 && str(raw.name).length === 0) return undefined;
  const steps: WorkflowStep[] = [];
  for (const item of rawSteps) {
    const s = asObj(item);
    if (s === undefined) continue;
    const id = str(s.id);
    if (id.length === 0) continue;
    const outcomes: WorkflowOutcome[] = [];
    for (const oItem of asArr(s.outcomes)) {
      const o = asObj(oItem);
      if (o === undefined) continue;
      const outcome: WorkflowOutcome = {
        name: str(o.name),
        to: strArray(o.to),
      };
      const end = parseTaskEnd(o.end);
      const limit = optNum(o.limit);
      if (end !== undefined) outcome.end = end;
      if (limit !== undefined) outcome.limit = Math.max(1, Math.round(limit));
      outcomes.push(outcome);
    }
    const rawTools = asObj(s.tools);
    const step: WorkflowStep = {
      id,
      name: str(s.name) || id,
      prompt: str(s.prompt),
      by: parseStepBy(s.by),
      handIn: parseHandIn(s.handIn),
      outcomes,
      youReview: s.youReview === true,
      reviewOf: strArray(s.reviewOf),
      tools: {
        mcp: strArray(rawTools?.mcp),
        skills: strArray(rawTools?.skills),
      },
    };
    const hint = optStr(s.hint);
    if (hint !== undefined) step.hint = hint;
    const role = optStr(s.role);
    if (role !== undefined) step.role = role;
    const host = optStr(s.host);
    if (host !== undefined) step.host = host;
    const project = optStr(s.project);
    if (project !== undefined) step.project = project;
    const permission = optStr(s.permission);
    if (permission !== undefined) step.permission = permission;
    if (Array.isArray(s.allowedPaths)) step.allowedPaths = strArray(s.allowedPaths);
    if (typeof s.interactive === 'boolean') step.interactive = s.interactive;
    const mode = optStr(s.mode);
    if (mode !== undefined) step.mode = mode;
    const output = optStr(s.output);
    if (output !== undefined) step.output = output;
    steps.push(step);
  }
  const def: WorkflowDefinition = {
    format: Math.max(1, Math.round(num(raw.format, 1))),
    name: str(raw.name),
    description: str(raw.description),
    locales: parseLocalesMap(raw.locales),
    sendBackLimit: Math.max(1, Math.round(num(raw.sendBackLimit, 3))),
    maxRounds: positiveLimit(optNum(raw.maxRounds)),
    maxDurationMinutes: positiveLimit(optNum(raw.maxDurationMinutes)),
    steps,
  };
  const parallel = positiveLimit(optNum(raw.parallel));
  if (parallel !== undefined) def.parallel = parallel;
  return def;
}

function parseWorkflowOrigin(value: unknown): WorkflowOrigin | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const kind = str(raw.kind);
  if (kind === 'github') return { kind: 'github', url: str(raw.url) };
  if (kind === 'file') return { kind: 'file', name: str(raw.name) };
  if (kind === 'agent') return { kind: 'agent', sessionId: str(raw.sessionId), agentId: str(raw.agentId) };
  if (kind === 'community') {
    return {
      kind: 'community',
      listingId: str(raw.listingId),
      version: str(raw.version),
      handle: str(raw.handle),
      slug: str(raw.slug),
    };
  }
  return { kind: 'unknown' };
}

export function parsePendingWorkflowVersion(value: unknown): PendingWorkflowVersion | undefined {
  if (value === undefined || value === null) return undefined;
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const hash = optStr(raw.hash);
  if (hash === undefined) return undefined;
  if (raw.version !== undefined && raw.version !== null && typeof raw.version !== 'string') return undefined;
  if (raw.at !== undefined && raw.at !== null && (typeof raw.at !== 'number' || !Number.isFinite(raw.at))) {
    return undefined;
  }
  if (raw.edited !== undefined && raw.edited !== null && typeof raw.edited !== 'boolean') return undefined;
  if (raw.keepable !== undefined && raw.keepable !== null && typeof raw.keepable !== 'boolean') return undefined;
  const pending: PendingWorkflowVersion = { hash };
  const version = optStr(raw.version);
  if (version !== undefined) pending.version = version;
  const at = optNum(raw.at);
  if (at !== undefined) pending.at = at;
  if (typeof raw.edited === 'boolean') pending.edited = raw.edited;
  if (typeof raw.keepable === 'boolean') pending.keepable = raw.keepable;
  return pending;
}

export function parseWorkflowEntry(value: unknown, hostId: string): WorkflowEntry | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  if (id.length === 0) return undefined;
  const problems: WorkflowProblem[] = [];
  for (const item of asArr(raw.problems)) {
    const p = asObj(item);
    if (p === undefined) continue;
    problems.push({ at: str(p.at), message: str(p.message), hostMessage: hostMessage(p.code, p.params) });
  }
  const entry: WorkflowEntry = {
    id,
    hostId,
    source: parseWorkflowSource(raw.source),
    name: str(raw.name) || id,
    problems,
    approval: parseWorkflowApproval(raw.approval),
    hash: str(raw.hash),
    pins: parsePinsMap(raw.pins),
  };
  const workflow = parseWorkflowDefinition(raw.workflow);
  const origin = parseWorkflowOrigin(raw.origin);
  const file = optStr(raw.file);
  const addedAt = optNum(raw.addedAt);
  const approvedAt = optNum(raw.approvedAt);
  const changedAt = optNum(raw.changedAt);
  const pending = parsePendingWorkflowVersion(raw.pending);
  const replacedCopy = optStr(raw.replacedCopy);
  if (workflow !== undefined) entry.workflow = workflow;
  if (origin !== undefined) entry.origin = origin;
  if (file !== undefined) entry.file = file;
  if (addedAt !== undefined) entry.addedAt = addedAt;
  if (approvedAt !== undefined) entry.approvedAt = approvedAt;
  if (changedAt !== undefined) entry.changedAt = changedAt;
  if (typeof raw.enabled === 'boolean') entry.enabled = raw.enabled;
  if (typeof raw.edited === 'boolean') entry.edited = raw.edited;
  if (pending !== undefined) entry.pending = pending;
  if (replacedCopy !== undefined) entry.replacedCopy = replacedCopy;
  return entry;
}

// Library entries must be complete. Stored task snapshots use the more tolerant decoder above.
function validWorkflowStep(step: WireObj): boolean {
  const tools = asObj(step.tools);
  if (str(step.id).length === 0 || typeof step.name !== 'string' || typeof step.prompt !== 'string' ||
    typeof step.by !== 'string' || typeof step.handIn !== 'string' || typeof step.youReview !== 'boolean' ||
    !Array.isArray(step.outcomes) || !Array.isArray(step.reviewOf) ||
    !Array.isArray(tools?.skills) || !Array.isArray(tools?.mcp)) return false;
  for (const item of step.outcomes) {
    const outcome = asObj(item);
    if (outcome === undefined || typeof outcome.name !== 'string' || !Array.isArray(outcome.to) ||
      strArray(outcome.to).length !== outcome.to.length ||
      (outcome.end != null && typeof outcome.end !== 'string') ||
      (outcome.limit != null && positiveLimit(optNum(outcome.limit)) === undefined)) return false;
  }
  return true;
}

function validWorkflowDefinition(wf: WireObj | undefined): boolean {
  if (wf === undefined || typeof wf.name !== 'string' || !Number.isInteger(wf.format) ||
    typeof wf.description !== 'string' || asObj(wf.locales) === undefined ||
    positiveLimit(optNum(wf.sendBackLimit)) === undefined ||
    (wf.parallel != null && positiveLimit(optNum(wf.parallel)) === undefined) ||
    (wf.maxRounds != null && positiveLimit(optNum(wf.maxRounds)) === undefined) ||
    (wf.maxDurationMinutes != null && positiveLimit(optNum(wf.maxDurationMinutes)) === undefined) ||
    !Array.isArray(wf.steps) || wf.steps.length === 0) return false;
  for (const item of wf.steps) {
    const step = asObj(item);
    if (step === undefined || !validWorkflowStep(step)) return false;
  }
  return true;
}

function parseLibraryEntry(raw: WireObj | undefined, hostId: string): WorkflowEntry | undefined {
  if (raw === undefined || str(raw.id).trim().length === 0 || typeof raw.name !== 'string' ||
    typeof raw.source !== 'string' || typeof raw.hash !== 'string' || typeof raw.approval !== 'string' ||
    !Array.isArray(raw.problems) || asObj(raw.pins) === undefined ||
    (raw.enabled != null && typeof raw.enabled !== 'boolean')) return undefined;
  for (const problem of raw.problems) {
    const p = asObj(problem);
    if (p === undefined || typeof p.at !== 'string' || typeof p.message !== 'string') return undefined;
  }
  if (raw.workflow != null) {
    if (!validWorkflowDefinition(asObj(raw.workflow))) return undefined;
  } else if (raw.problems.length === 0) {
    return undefined;
  }
  return parseWorkflowEntry(raw, hostId);
}

const RECOGNIZED_PENDING_PERMISSIONS = new Set<string>(['read-only', 'ask', 'accept-edits', 'auto']);
const RECOGNIZED_PENDING_STEP_BYS = new Set<string>(['agent', 'you']);
const RECOGNIZED_PENDING_HAND_INS = new Set<string>(['document', 'outcome', 'note']);
const RECOGNIZED_PENDING_TASK_ENDS = new Set<string>(['done', 'dropped']);

function isNonEmptyStringArray(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (typeof item !== 'string' || item.trim().length === 0) return false;
  }
  return true;
}

function isRequiredInt(value: unknown, min: number, max?: number): boolean {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) return false;
  if (max !== undefined && value > max) return false;
  return true;
}

function isOptionalPositiveInt(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  return isRequiredInt(value, 1);
}

function validPendingWorkflowStep(step: WireObj, seenIds: Set<string>, seenTrimmedIds: Set<string>): boolean {
  if (typeof step.id !== 'string') return false;
  const trimmedId = step.id.trim();
  if (trimmedId.length === 0 || seenIds.has(step.id) || seenTrimmedIds.has(trimmedId)) return false;
  seenIds.add(step.id);
  seenTrimmedIds.add(trimmedId);

  if (typeof step.name !== 'string' || typeof step.prompt !== 'string') return false;
  if (typeof step.by !== 'string' || !RECOGNIZED_PENDING_STEP_BYS.has(step.by)) return false;
  if (typeof step.youReview !== 'boolean') return false;
  if (typeof step.handIn !== 'string' || !RECOGNIZED_PENDING_HAND_INS.has(step.handIn)) return false;
  if (!Array.isArray(step.outcomes)) return false;
  for (let i = 0; i < step.outcomes.length; i++) {
    const outcome = asObj(step.outcomes[i]);
    if (outcome === undefined || typeof outcome.name !== 'string' || !isNonEmptyStringArray(outcome.to)) {
      return false;
    }
    if (outcome.end !== undefined && outcome.end !== null) {
      if (typeof outcome.end !== 'string' || !RECOGNIZED_PENDING_TASK_ENDS.has(outcome.end)) return false;
    }
    if (!isOptionalPositiveInt(outcome.limit)) return false;
  }
  if (!isNonEmptyStringArray(step.reviewOf)) return false;
  const tools = asObj(step.tools);
  if (tools === undefined || !isNonEmptyStringArray(tools.mcp) || !isNonEmptyStringArray(tools.skills)) {
    return false;
  }
  if (step.permission !== undefined && step.permission !== null) {
    if (typeof step.permission !== 'string' || !RECOGNIZED_PENDING_PERMISSIONS.has(step.permission)) {
      return false;
    }
  }
  if (step.allowedPaths !== undefined && step.allowedPaths !== null && !isNonEmptyStringArray(step.allowedPaths)) {
    return false;
  }
  if (step.host !== undefined && step.host !== null && typeof step.host !== 'string') return false;
  if (step.project !== undefined && step.project !== null && typeof step.project !== 'string') return false;
  if (step.role !== undefined && step.role !== null && typeof step.role !== 'string') return false;
  if (step.mode !== undefined && step.mode !== null && typeof step.mode !== 'string') return false;
  if (step.output !== undefined && step.output !== null && typeof step.output !== 'string') return false;
  if (step.interactive !== undefined && step.interactive !== null && typeof step.interactive !== 'boolean') {
    return false;
  }
  return true;
}

/** Validates the raw staged workflow payload so malformed/unrecognized fields never pass silently. */
function validPendingWorkflowDefinition(wf: WireObj | undefined): boolean {
  if (wf === undefined || typeof wf.name !== 'string') return false;
  if (!isRequiredInt(wf.format, 1, 2)) return false;
  if (wf.description !== undefined && wf.description !== null && typeof wf.description !== 'string') return false;
  if (wf.locales !== undefined && wf.locales !== null && asObj(wf.locales) === undefined) return false;
  if (!isRequiredInt(wf.sendBackLimit, 1)) return false;
  if (!isOptionalPositiveInt(wf.parallel)) return false;
  if (!isOptionalPositiveInt(wf.maxRounds)) return false;
  if (!isOptionalPositiveInt(wf.maxDurationMinutes)) return false;
  if (!Array.isArray(wf.steps) || wf.steps.length === 0) return false;

  const seenIds = new Set<string>();
  const seenTrimmedIds = new Set<string>();
  for (let i = 0; i < wf.steps.length; i++) {
    const step = asObj(wf.steps[i]);
    if (step === undefined || !validPendingWorkflowStep(step, seenIds, seenTrimmedIds)) return false;
  }
  return true;
}

export function parsePendingWorkflowRead(value: unknown): PendingWorkflowRead | undefined {
  if (value === undefined || value === null) return undefined;
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const meta = parsePendingWorkflowVersion(raw);
  if (meta === undefined) return undefined;
  if (typeof raw.text !== 'string') return undefined;
  let unreadablePayload = false;
  let workflow: WorkflowDefinition | undefined = undefined;
  if (raw.workflow !== undefined && raw.workflow !== null) {
    const wfObj = asObj(raw.workflow);
    if (validPendingWorkflowDefinition(wfObj)) {
      workflow = parseWorkflowDefinition(wfObj);
    } else {
      unreadablePayload = true;
    }
  }
  const problems: WorkflowProblem[] = [];
  if (raw.problems !== undefined && raw.problems !== null) {
    if (!Array.isArray(raw.problems)) {
      unreadablePayload = true;
    } else {
      for (const item of raw.problems) {
        const p = asObj(item);
        if (p === undefined || typeof p.at !== 'string' || typeof p.message !== 'string') {
          unreadablePayload = true;
          continue;
        }
        problems.push({ at: p.at, message: p.message, hostMessage: hostMessage(p.code, p.params) });
      }
    }
  }
  const read: PendingWorkflowRead = {
    hash: meta.hash,
    text: raw.text,
    problems,
  };
  if (meta.version !== undefined) read.version = meta.version;
  if (meta.at !== undefined) read.at = meta.at;
  if (meta.edited !== undefined) read.edited = meta.edited;
  if (meta.keepable !== undefined) read.keepable = meta.keepable;
  if (workflow !== undefined) read.workflow = workflow;
  if (unreadablePayload) read.unreadablePayload = true;
  return read;
}

export function parseWorkflowList(value: unknown, hostId: string, unreadable: UnreadableWorkflow[] = []): WorkflowEntry[] {
  const out: WorkflowEntry[] = [];
  const list = asArr(value);
  for (let index = 0; index < list.length; index++) {
    const raw = asObj(list[index]);
    const parsed = parseLibraryEntry(raw, hostId);
    if (parsed?.workflow !== undefined) {
      out.push(parsed);
    } else {
      const id = str(raw?.id);
      const source = parseWorkflowSource(raw?.source);
      const usableId = /^[a-z0-9][a-z0-9-]{0,63}$/.test(id) ? id : undefined;
      const row: UnreadableWorkflow = { index, hostId, id: usableId, name: str(raw?.name), source };
      const file = projectNameFromPath(str(raw?.file));
      const problems: WorkflowProblem[] = [];
      for (const item of asArr(raw?.problems)) {
        const problem = asObj(item);
        if (problem && str(problem.message).trim()) {
          problems.push({ at: str(problem.at), message: str(problem.message),
            hostMessage: hostMessage(problem.code, problem.params) });
        }
      }
      if (file || problems.length > 0) {
        row.name = file || row.name || id;
        row.fileProblems = problems;
        // Only a complete library record can identify a file for removal. Plugin files belong to their plugin.
        row.removable = !!parsed && raw?.workflow === null && !!usableId && !!file &&
          parsed.approval !== 'official' && parsed.approval !== 'unknown' && source !== 'official' &&
          source !== 'unknown' && parsed.origin?.kind !== 'unknown';
        if (row.removable && parsed !== undefined) {
          row.filePath = parsed.file;
          row.hash = parsed.hash;
        }
      }
      unreadable.push(row);
    }
  }
  return out;
}

export function parseApprovedWorkflow(value: unknown): ApprovedWorkflow | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const hash = str(raw.hash);
  if (hash.length === 0) return undefined;
  const approved: ApprovedWorkflow = { hash };
  if (typeof raw.text === 'string') approved.text = raw.text;
  const workflow = parseWorkflowDefinition(raw.workflow);
  const approvedAt = optNum(raw.approvedAt);
  const changedAt = optNum(raw.changedAt);
  if (workflow !== undefined) approved.workflow = workflow;
  if (approvedAt !== undefined) approved.approvedAt = approvedAt;
  if (changedAt !== undefined) approved.changedAt = changedAt;
  return approved;
}

export function parseWorkflowFile(value: unknown, hostId: string): WorkflowFile | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const entry = parseLibraryEntry(asObj(raw.entry), hostId);
  if (entry === undefined) return undefined;
  const file: WorkflowFile = { entry };
  if (typeof raw.text === 'string') file.text = raw.text;
  const approved = parseApprovedWorkflow(raw.approved);
  if (approved !== undefined) file.approved = approved;
  const pending = parsePendingWorkflowRead(raw.pending);
  if (pending !== undefined) file.pending = pending;
  return file;
}

export function parseWorkflowRefresh(value: unknown, hostId: string): WorkflowRefresh | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const entry = parseWorkflowEntry(raw.entry, hostId);
  if (entry === undefined) return undefined;
  return { entry, changed: raw.changed === true };
}

export function parseWorkflowSettings(value: unknown): WorkflowSettings | undefined {
  const raw = asObj(value);
  if (raw === undefined || typeof raw.suggest !== 'boolean') return undefined;
  const agents: WorkflowSettingsAgent[] = [];
  for (const item of asArr(raw.agents)) {
    const a = asObj(item);
    if (a === undefined || typeof a.allowed !== 'boolean' || typeof a.byDefault !== 'boolean') continue;
    const agentId = str(a.agentId);
    if (agentId.length === 0) continue;
    agents.push({
      agentId,
      allowed: a.allowed === true,
      byDefault: a.byDefault === true,
    });
  }
  return {
    suggest: raw.suggest,
    agents,
  };
}

function parseStepSessionId(raw: WireObj | undefined, taskHostId: string): string | undefined {
  const sessionId = optStr(raw?.sessionId);
  if (sessionId === undefined) return undefined;
  if (sessionId.includes('/')) return sessionId;
  const stepHostId = optStr(raw?.hostId);
  return stepHostId !== undefined && stepHostId !== taskHostId ? stepHostId + '/' + sessionId : sessionId;
}

function parseTaskStepSummary(value: unknown, taskHostId: string): TaskStepSummary | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  if (id.length === 0) return undefined;
  const step: TaskStepSummary = {
    id,
    name: str(raw.name) || id,
    state: parseStepState(raw.state),
    rounds: Math.max(0, Math.round(num(raw.rounds, 0))),
  };
  const agentId = optStr(raw.agentId);
  const sessionId = parseStepSessionId(raw, taskHostId);
  const startedAt = optNum(raw.startedAt);
  const endedAt = optNum(raw.endedAt);
  const generatedTitle = optStr(raw.generatedTitle);
  const question = optStr(raw.question);
  const roundSessions: string[] = [];
  let sessionRound: number | undefined;
  for (const round of asArr(raw.roundSessions)) {
    const obj = asObj(round);
    const sid = parseStepSessionId(obj, taskHostId);
    if (sid !== undefined) {
      roundSessions.push(sid);
      if (sessionId !== undefined && sid === sessionId) {
        const roundN = optNum(obj?.n);
        if (roundN !== undefined && (sessionRound === undefined || roundN > sessionRound)) {
          sessionRound = Math.round(roundN);
        }
      }
    }
  }
  const displayName = optStr(raw.displayName);
  const mode = optStr(raw.mode);
  const roundStartedAt = optNum(raw.roundStartedAt);
  if (displayName !== undefined) step.displayName = displayName;
  if (mode !== undefined) step.mode = mode;
  if (roundStartedAt !== undefined) step.roundStartedAt = roundStartedAt;
  if (roundSessions.length > 0) step.roundSessions = roundSessions;
  if (sessionRound !== undefined) step.sessionRound = sessionRound;
  const heldByUser = parseHeldByUser(optStr(raw.heldByUser));
  if (agentId !== undefined) step.agentId = agentId;
  if (sessionId !== undefined) step.sessionId = sessionId;
  if (startedAt !== undefined) step.startedAt = startedAt;
  if (endedAt !== undefined) step.endedAt = endedAt;
  if (generatedTitle !== undefined) step.generatedTitle = generatedTitle;
  if (question !== undefined) step.question = question;
  if (heldByUser !== undefined) step.heldByUser = heldByUser;
  return step;
}

export function parseTaskSummary(value: unknown, hostId: string, hostName: string): TaskSummary | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  if (id.length === 0) return undefined;
  const projectPath = str(raw.projectPath);
  const projectName = projectNameFromPath(projectPath);
  const steps: TaskStepSummary[] = [];
  for (const item of asArr(raw.steps)) {
    const parsed = parseTaskStepSummary(item, hostId);
    if (parsed !== undefined) steps.push(parsed);
  }
  const agents = strArray(raw.agents);
  const summary: TaskSummary = {
    id,
    hostId,
    hostName,
    projectPath,
    projectName,
    title: str(raw.title) || str(raw.workflowName) || projectName || id,
    workflowId: str(raw.workflowId),
    workflowName: str(raw.workflowName),
    status: parseTaskStatus(raw.status),
    steps,
    needsYou: raw.needsYou === true,
    error: raw.error === true,
    running: raw.running === true,
    agents,
    unread: raw.unread === true,
    createdAt: num(raw.createdAt, 0),
    updatedAt: num(raw.updatedAt, 0),
  };
  const workflowShortName = optStr(raw.workflowShortName);
  const sendBackLimit = optNum(raw.sendBackLimit);
  const edges = parseTaskSummaryEdges(raw.edges as Object | undefined);
  if (workflowShortName !== undefined) summary.workflowShortName = workflowShortName;
  if (sendBackLimit !== undefined) summary.sendBackLimit = sendBackLimit;
  if (edges !== undefined) summary.edges = edges;
  const end = parseTaskEnd(raw.end);
  const at = optNum(raw.at);
  const needKinds = Array.isArray(raw.needKinds) ? strArray(raw.needKinds) : undefined;
  const branch = optStr(raw.branch);
  const worktreePath = optStr(raw.worktreePath);
  const pinnedAt = optNum(raw.pinnedAt);
  const pinScope = pinnedAt !== undefined ? parseSessionPinScope(raw.pinScope) : undefined;
  const archivedAt = optNum(raw.archivedAt);
  const endedAt = optNum(raw.endedAt);
  const from = parseTaskFrom(raw.from);
  if (end !== undefined) summary.end = end;
  if (at !== undefined) summary.at = Math.round(at);
  if (needKinds !== undefined) summary.needKinds = needKinds;
  if (branch !== undefined) summary.branch = branch;
  if (worktreePath !== undefined) summary.worktreePath = worktreePath;
  if (pinnedAt !== undefined) summary.pinnedAt = pinnedAt;
  if (pinScope !== undefined) summary.pinScope = pinScope;
  if (archivedAt !== undefined) summary.archivedAt = archivedAt;
  if (endedAt !== undefined) summary.endedAt = endedAt;
  if (from !== undefined) summary.from = from;
  return summary;
}

export function parseTaskList(value: unknown, hostId: string, hostName: string): TaskSummary[] {
  const out: TaskSummary[] = [];
  for (const item of asArr(value)) {
    const parsed = parseTaskSummary(item, hostId, hostName);
    if (parsed !== undefined) out.push(parsed);
  }
  return out;
}

function parseWorkflowLite(value: unknown): WorkflowLite | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const steps: WorkflowStepLite[] = [];
  for (const item of asArr(raw.steps)) {
    const step = asObj(item);
    if (step === undefined) continue;
    const id = str(step.id);
    if (id.length === 0) continue;
    steps.push({ id, name: str(step.name) || id });
  }
  return {
    name: str(raw.name),
    description: optStr(raw.description),
    locales: parseLocalesMap(raw.locales),
    steps,
  };
}

function parsePickedBy(value: unknown): PickedBy {
  const raw = asObj(value);
  if (raw === undefined) return { kind: 'unknown' };
  const kind = str(raw.kind);
  if (kind === 'first' || kind === 'task_pin' || kind === 'workflow_pin' || kind === 'person') {
    return { kind };
  }
  if (kind === 'agent') {
    return { kind: 'agent', stepId: str(raw.stepId), roundId: str(raw.roundId), agentId: str(raw.agentId) };
  }
  if (kind === 'previous') {
    return { kind: 'previous', roundId: str(raw.roundId) };
  }
  return { kind: 'unknown' };
}

function parseBlockedPoolIssues(value: unknown): BlockedPoolIssue[] {
  const out: BlockedPoolIssue[] = [];
  for (const item of asArr(value)) {
    const obj = asObj(item);
    if (obj === undefined) continue;
    if (typeof obj.agentId === 'string' && typeof obj.model === 'string' && typeof obj.why === 'string') {
      out.push({ agentId: obj.agentId, model: obj.model, why: obj.why });
    }
  }
  return out;
}

function parseBlockedReason(value: unknown): BlockedReason | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const kind = str(raw.kind);
  if (kind === 'limit') {
    return { kind: 'limit', agentId: str(raw.agentId), resetsAt: optNum(raw.resetsAt) };
  }
  if (kind === 'unusable') {
    return { kind: 'unusable', agentId: str(raw.agentId), why: str(raw.why) };
  }
  if (kind === 'tools') {
    const missing = strArray(raw.missing);
    return missing.length > 0 ? { kind: 'tools', missing } : { kind: 'unknown' };
  }
  if (kind === 'no_agent') return { kind: 'no_agent' };
  if (kind === 'no_picker') return { kind: 'no_picker' };
  if (kind === 'picking') return { kind: 'picking', roundId: str(raw.roundId) };
  if (kind === 'host_offline') {
    const host = optStr(raw.host);
    return host !== undefined ? { kind: 'host_offline', host } : { kind: 'unknown' };
  }
  if (kind === 'host_unknown') {
    const host = optStr(raw.host);
    return host !== undefined ? { kind: 'host_unknown', host } : { kind: 'unknown' };
  }
  if (kind === 'project_unknown') {
    const host = optStr(raw.host);
    const project = optStr(raw.project);
    return host !== undefined && project !== undefined
      ? { kind: 'project_unknown', host, project }
      : { kind: 'unknown' };
  }
  if (kind === 'pool_unavailable') {
    const empty = raw.empty === true;
    const issues = parseBlockedPoolIssues(raw.issues);
    return empty || issues.length > 0 ? { kind: 'pool_unavailable', empty, issues } : { kind: 'unknown' };
  }
  if (kind === 'pool_conflict') {
    const conflict = optStr(raw.conflict);
    if (conflict === undefined) return { kind: 'unknown' };
    const reason: BlockedReason = { kind: 'pool_conflict', conflict };
    const agentId = optStr(raw.agentId);
    const model = optStr(raw.model);
    if (agentId !== undefined) reason.agentId = agentId;
    if (model !== undefined) reason.model = model;
    return reason;
  }
  return { kind: 'unknown' };
}

function parseHandedDocument(value: unknown): HandedDocument | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const artifactId = str(raw.artifactId);
  if (artifactId.length === 0) return undefined;
  return {
    artifactId,
    version: Math.max(1, Math.round(num(raw.version, 1))),
    title: str(raw.title) || artifactId,
  };
}

function parseSentBack(value: unknown): SentBack | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const stepId = str(raw.stepId);
  const roundId = str(raw.roundId);
  if (stepId.length === 0 && roundId.length === 0) return undefined;
  const sb: SentBack = {
    stepId,
    roundId,
    comments: strArray(raw.comments),
    by: str(raw.by, 'agent'),
    count: Math.max(1, Math.round(num(raw.count, 1))),
    limit: Math.max(1, Math.round(num(raw.limit, 3))),
  };
  const outcome = optStr(raw.outcome);
  const note = optStr(raw.note);
  if (outcome !== undefined) sb.outcome = outcome;
  if (note !== undefined) sb.note = note;
  return sb;
}

function parseRoundView(value: unknown, taskHostId: string): RoundView | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  const stepId = str(raw.stepId);
  if (id.length === 0 || stepId.length === 0) return undefined;
  const round: RoundView = {
    id,
    stepId,
    n: Math.max(1, Math.round(num(raw.n, 1))),
    state: parseRoundState(raw.state),
    pickedBy: parsePickedBy(raw.pickedBy),
    queuedAt: num(raw.queuedAt, 0),
    asking: raw.asking === true,
  };
  const by = parseStepPick(raw.by);
  const reason = optStr(raw.reason);
  const sessionId = parseStepSessionId(raw, taskHostId);
  const branch = optStr(raw.branch);
  const startedAt = optNum(raw.startedAt);
  const endedAt = optNum(raw.endedAt);
  const outcome = optStr(raw.outcome);
  const note = optStr(raw.note);
  const document = parseHandedDocument(raw.document);
  const sentBack = parseSentBack(raw.sentBack);
  const heldByUser = parseHeldByUser(optStr(raw.heldByUser));
  const rawStuck = asObj(raw.stuck);
  const rawMerge = asObj(raw.merge);
  if (by !== undefined) round.by = by;
  if (reason !== undefined) round.reason = reason;
  if (sessionId !== undefined) round.sessionId = sessionId;
  if (branch !== undefined) round.branch = branch;
  if (startedAt !== undefined) round.startedAt = startedAt;
  if (endedAt !== undefined) round.endedAt = endedAt;
  if (outcome !== undefined) round.outcome = outcome;
  if (note !== undefined) round.note = note;
  if (document !== undefined) round.document = document;
  if (sentBack !== undefined) round.sentBack = sentBack;
  if (heldByUser !== undefined) round.heldByUser = heldByUser;
  if (rawStuck !== undefined) {
    const st: RoundStuck = { reason: parseStuckReason(rawStuck.reason) };
    const detail = optStr(rawStuck.detail);
    if (detail !== undefined) st.detail = detail;
    round.stuck = st;
  }
  if (rawMerge !== undefined) {
    const mg: RoundMerge = {
      branches: strArray(rawMerge.branches),
      conflicts: strArray(rawMerge.conflicts),
    };
    const err = optStr(rawMerge.error);
    if (err !== undefined) mg.error = err;
    round.merge = mg;
  }
  return round;
}

function parseWaitingView(value: unknown): WaitingView | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const stepId = str(raw.stepId);
  if (stepId.length === 0) return undefined;
  const w: WaitingView = { stepId, since: num(raw.since, 0) };
  const blocked = parseBlockedReason(raw.blocked);
  if (blocked !== undefined) w.blocked = blocked;
  const rawPick = asObj(raw.pick);
  if (rawPick !== undefined) {
    const by = parseStepPick(rawPick.by);
    if (by !== undefined) {
      const hp: HeldPick = { by, pickedBy: parsePickedBy(rawPick.pickedBy) };
      const reason = optStr(rawPick.reason);
      if (reason !== undefined) hp.reason = reason;
      w.pick = hp;
    }
  }
  return w;
}

function parseArrowView(value: unknown): ArrowView | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const from = str(raw.from);
  if (from.length === 0) return undefined;
  const arrow: ArrowView = {
    from,
    outcome: str(raw.outcome),
    to: strArray(raw.to),
    back: raw.back === true,
    taken: Math.max(0, Math.round(num(raw.taken, 0))),
  };
  const limit = optNum(raw.limit);
  if (limit !== undefined) arrow.limit = Math.max(1, Math.round(limit));
  return arrow;
}

function parseTaskNote(value: unknown): TaskNote | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const text = str(raw.text);
  if (text.length === 0) return undefined;
  return { at: num(raw.at, 0), text };
}

export function parseTaskDeliverable(value: unknown): TaskDeliverable | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const kind = str(raw.kind);
  if (kind === 'pull_request') {
    const url = str(raw.url);
    return url.length > 0 ? { kind: 'pull_request', url } : undefined;
  }
  if (kind === 'document') {
    const artifactId = str(raw.artifactId);
    if (artifactId.length === 0) return undefined;
    return {
      kind: 'document',
      artifactId,
      version: Math.max(1, Math.round(num(raw.version, 1))),
      title: str(raw.title) || artifactId,
    };
  }
  if (kind === 'file') {
    const path = str(raw.path);
    if (path.length === 0) return undefined;
    return { kind: 'file', title: str(raw.title) || path, detail: optStr(raw.detail), path };
  }
  if (kind === 'link') {
    const url = str(raw.url);
    if (url.length === 0) return undefined;
    return { kind: 'link', title: str(raw.title) || url, detail: optStr(raw.detail), url };
  }
  return undefined;
}

export function parseTaskDeliveryEntry(value: unknown): TaskDeliveryEntry | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  const taskId = str(raw.taskId);
  if (id.length === 0 || taskId.length === 0) return undefined;
  const rawStatus = str(raw.status);
  const status: TaskDeliveryStatus = rawStatus === 'dropped' ? 'dropped' : (rawStatus === 'cancelled' ? 'cancelled' : 'done');
  const deliverables: TaskDeliverable[] = [];
  for (const item of asArr(raw.deliverables)) {
    const parsed = parseTaskDeliverable(item);
    if (parsed !== undefined) deliverables.push(parsed);
  }
  const entry: TaskDeliveryEntry = {
    heldForUser: raw.heldForUser === true,
    conclusion: optStr(raw.conclusion),
    id,
    taskId,
    title: str(raw.title),
    status,
    steps: Math.max(0, Math.round(num(raw.steps, 0))),
    durationMs: Math.max(0, num(raw.durationMs, 0)),
    deliverables,
  };
  const rawWritten = asObj(raw.written);
  if (rawWritten !== undefined && str(rawWritten.agentId).length > 0) {
    entry.written = { agentId: str(rawWritten.agentId) };
  }
  const publishAsked = optNum(raw.publishAsked);
  if (publishAsked !== undefined) entry.publishAsked = publishAsked;
  return entry;
}

function parseTaskRound(value: unknown, taskHostId: string): TaskRoundSummary | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const id = str(raw.id);
  const stepId = str(raw.stepId);
  if (id.length === 0 || stepId.length === 0) return undefined;
  const round: TaskRoundSummary = {
    id,
    stepId,
    n: Math.max(1, Math.round(num(raw.n, 1))),
    state: str(raw.state),
    asking: raw.asking === true,
  };
  const sessionId = parseStepSessionId(raw, taskHostId);
  const startedAt = optNum(raw.startedAt);
  const endedAt = optNum(raw.endedAt);
  const heldByUser = parseHeldByUser(optStr(raw.heldByUser));
  if (sessionId !== undefined) round.sessionId = sessionId;
  if (startedAt !== undefined) round.startedAt = startedAt;
  if (endedAt !== undefined) round.endedAt = endedAt;
  if (heldByUser !== undefined) round.heldByUser = heldByUser;
  return round;
}

function parseTaskNeed(value: unknown, taskHostId: string): TaskNeedSummary | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const kind = parseNeedKind(raw.kind);
  const need: TaskNeedSummary = { kind };
  const stepId = optStr(raw.stepId);
  const roundId = optStr(raw.roundId);
  const sessionId = parseStepSessionId(raw, taskHostId);
  if (stepId !== undefined) need.stepId = stepId;
  if (roundId !== undefined) need.roundId = roundId;
  if (sessionId !== undefined) need.sessionId = sessionId;
  if (kind === 'blocked') {
    const blocked = parseBlockedReason(raw.reason);
    if (blocked !== undefined) need.blockedReason = blocked;
  } else if (kind === 'stuck') {
    need.stuckReason = parseStuckReason(raw.reason);
    const detail = optStr(raw.detail);
    if (detail !== undefined) need.detail = detail;
  } else if (kind === 'end_merge') {
    need.conflicts = strArray(raw.conflicts);
    const error = optStr(raw.error);
    if (error !== undefined) need.error = error;
    need.errorMessage = hostMessage(raw.errorCode);
  } else if (kind === 'circuit_breaker') {
    const pauseKind = str(raw.reason);
    const rounds = optNum(raw.rounds);
    const elapsedMs = optNum(raw.elapsedMs);
    const limit = optNum(raw.limit);
    if ((pauseKind === 'max_rounds' || pauseKind === 'max_duration') &&
      rounds !== undefined && elapsedMs !== undefined && limit !== undefined) {
      need.pause = {
        kind: pauseKind,
        rounds: Math.trunc(rounds),
        elapsedMs,
        limit: Math.trunc(limit),
      };
    }
  }
  return need;
}

export function parseTaskView(value: unknown, hostId: string, hostName: string): TaskViewSummary | undefined {
  const raw = asObj(value);
  if (raw === undefined) return undefined;
  const summary = parseTaskSummary(raw, hostId, hostName);
  if (summary === undefined) return undefined;
  const workflow = parseWorkflowLite(raw.workflow);
  const fullWorkflow = parseWorkflowDefinition(raw.workflow);
  const rounds: TaskRoundSummary[] = [];
  const fullRounds: RoundView[] = [];
  for (const item of asArr(raw.rounds)) {
    const parsed = parseTaskRound(item, hostId);
    if (parsed !== undefined) rounds.push(parsed);
    const full = parseRoundView(item, hostId);
    if (full !== undefined) fullRounds.push(full);
  }
  const needs: TaskNeedSummary[] = [];
  for (const item of asArr(raw.needs)) {
    const parsed = parseTaskNeed(item, hostId);
    if (parsed !== undefined) needs.push(parsed);
  }
  const hasViewFields = workflow !== undefined || Array.isArray(raw.rounds) || Array.isArray(raw.needs);
  if (!hasViewFields) return undefined;

  const waiting: WaitingView[] = [];
  for (const item of asArr(raw.waiting)) {
    const parsed = parseWaitingView(item);
    if (parsed !== undefined) waiting.push(parsed);
  }
  const arrows: ArrowView[] = [];
  for (const item of asArr(raw.arrows)) {
    const parsed = parseArrowView(item);
    if (parsed !== undefined) arrows.push(parsed);
  }
  const notes: TaskNote[] = [];
  for (const item of asArr(raw.notes)) {
    const parsed = parseTaskNote(item);
    if (parsed !== undefined) notes.push(parsed);
  }
  let deliverables: TaskDeliverable[] | undefined = undefined;
  if (Array.isArray(raw.deliverables)) {
    deliverables = [];
    for (const item of raw.deliverables) {
      const parsed = parseTaskDeliverable(item);
      if (parsed !== undefined) deliverables.push(parsed);
    }
  }
  const from = parseTaskFrom(raw.from) ?? summary.from;
  const view: TaskViewSummary = {
    hasSourceRecord: raw.from !== undefined,
    summary,
    workflow,
    fullWorkflow,
    rounds,
    fullRounds,
    waiting,
    arrows,
    notes,
    needs,
    from,
  };
  if (typeof raw.text === 'string') view.text = raw.text;
  // A computer that sends no pace, or one this app does not know, has none to show.
  if (raw.pace === 'quick' || raw.pace === 'balanced' || raw.pace === 'thorough') view.pace = raw.pace;
  const paceReason = optStr(raw.paceReason);
  if (paceReason !== undefined) view.paceReason = paceReason;
  const workflowHash = optStr(raw.workflowHash);
  if (workflowHash !== undefined) view.workflowHash = workflowHash;
  if (raw.pins !== undefined) view.pins = parsePinsMap(raw.pins);
  if (raw.stepOverrides !== undefined) view.stepOverrides = parsePinsMap(raw.stepOverrides);
  const stepModel = asObj(raw.stepModel);
  const lockedPick = stepModel?.mode === 'locked' ? parseStepPick(stepModel.pick) : undefined;
  if (lockedPick !== undefined) view.lockedPick = lockedPick;
  if (deliverables !== undefined) view.deliverables = deliverables;
  const keptWorktrees = parseTaskKeptWorktrees(raw.keptWorktrees);
  if (keptWorktrees !== undefined) view.keptWorktrees = keptWorktrees;
  return view;
}

export function encodeTaskStart(input: TaskStartInput): WireObj {
  const params: WireObj = {
    projectPath: input.projectPath,
    workflowId: input.workflowId,
    text: input.text,
    agentId: input.agentId,
    options: input.options,
  };
  if (input.title !== undefined && input.title.length > 0) params.title = input.title;
  if (input.pace !== undefined) params.pace = input.pace;
  if (input.paceReason !== undefined && input.paceReason.length > 0) params.paceReason = input.paceReason;
  if (input.pins !== undefined) {
    const encodedPins: WireObj = {};
    for (const key of Object.keys(input.pins)) {
      encodedPins[key] = encodeStepPick(input.pins[key]);
    }
    params.pins = encodedPins;
  }
  if (input.worktree === false) {
    params.worktree = false;
  } else if (input.worktree !== undefined) {
    const wt: WireObj = { base: input.worktree.base };
    if (input.worktree.branch !== undefined && input.worktree.branch.length > 0) {
      wt.branch = input.worktree.branch;
    }
    params.worktree = wt;
  }
  if (input.fromSession !== undefined && input.fromSession.length > 0) {
    params.from = { sessionId: input.fromSession };
  }
  return params;
}

// MARK: Git BranchList, SessionOutputs & ArtifactComments

export function parseBranchList(value: unknown): BranchList {
  const raw = asObj(value);
  if (raw === undefined) return { branches: [], remoteBranches: [], remotes: [] };
  const branches: BranchInfo[] = [];
  for (const item of asArr(raw.branches)) {
    const b = asObj(item);
    if (b === undefined) continue;
    const name = str(b.name);
    if (name.length === 0) continue;
    const info: BranchInfo = { name, current: b.current === true };
    const oid = optStr(b.oid);
    const committedAt = optNum(b.committedAt);
    const worktree = optStr(b.worktree);
    if (oid !== undefined) info.oid = oid;
    if (committedAt !== undefined) info.committedAt = committedAt;
    if (worktree !== undefined) info.worktree = worktree;
    branches.push(info);
  }
  const remoteBranches: RemoteBranchInfo[] = [];
  for (const item of asArr(raw.remoteBranches)) {
    const rb = asObj(item);
    if (rb === undefined) continue;
    const name = str(rb.name);
    if (name.length === 0) continue;
    const info: RemoteBranchInfo = { name, oid: str(rb.oid) };
    const committedAt = optNum(rb.committedAt);
    if (committedAt !== undefined) info.committedAt = committedAt;
    remoteBranches.push(info);
  }
  const remotes: BranchRemote[] = [];
  for (const item of asArr(raw.remotes)) {
    const rem = asObj(item);
    if (rem === undefined) continue;
    const name = str(rem.name);
    if (name.length === 0) continue;
    remotes.push({ name, url: str(rem.url) });
  }
  return { branches, remoteBranches, remotes };
}

export function parseSessionOutputs(value: unknown): SessionOutputs {
  const raw = asObj(value);
  if (raw === undefined) return { artifacts: [], references: [] };
  const artifacts: SessionOutputArtifact[] = [];
  for (const item of asArr(raw.artifacts)) {
    const a = asObj(item);
    if (a === undefined) continue;
    const id = str(a.id);
    if (id.length === 0) continue;
    artifacts.push({ id, title: str(a.title) || id });
  }
  const references = strArray(raw.references);
  const out: SessionOutputs = { artifacts, references };
  const reply = optStr(raw.reply);
  const turnMs = optNum(raw.turnMs);
  const turnStartedAt = optNum(raw.turnStartedAt);
  if (reply !== undefined) out.reply = reply;
  if (turnMs !== undefined) out.turnMs = turnMs;
  if (turnStartedAt !== undefined) out.turnStartedAt = turnStartedAt;
  if (Array.isArray(raw.plan)) {
    const plan: PlanStep[] = [];
    for (const item of raw.plan) {
      const p = asObj(item);
      if (p === undefined) continue;
      const title = str(p.content) || str(p.title);
      if (title.length === 0) continue;
      const st = str(p.status);
      plan.push({
        title,
        status: st === 'completed' || st === 'done' ? 'done' : (st === 'in_progress' ? 'in_progress' : 'pending'),
      });
    }
    if (plan.length > 0) out.plan = plan;
  }
  return out;
}

export function parseArtifactCommentThreads(value: unknown): ArtifactCommentThread[] {
  const out: ArtifactCommentThread[] = [];
  for (const item of asArr(value)) {
    const raw = asObj(item);
    if (raw === undefined) continue;
    const id = str(raw.id);
    if (id.length === 0) continue;
    const rawAnchor = asObj(raw.anchor);
    const comments: ArtifactCommentItem[] = [];
    for (const cItem of asArr(raw.comments)) {
      const c = asObj(cItem);
      if (c === undefined) continue;
      const cid = str(c.id);
      const body = str(c.body);
      const rawAuthor = asObj(c.author);
      const authorKind = str(rawAuthor?.kind);
      const authorSession = optStr(rawAuthor?.session);
      comments.push({
        id: cid || String(comments.length),
        body,
        createdAt: num(c.createdAt, 0),
        byAgent: authorKind === 'agent' || authorSession !== undefined,
        authorSession,
      });
    }
    out.push({
      id,
      resolved: raw.resolved === true || raw.resolvedAt !== undefined && raw.resolvedAt !== null,
      anchorText: str(rawAnchor?.text),
      anchorMissing: rawAnchor?.missing === true,
      comments,
    });
  }
  return out;
}
