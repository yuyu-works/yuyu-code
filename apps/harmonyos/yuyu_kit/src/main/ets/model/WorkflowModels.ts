// Workflow library and workflow task models & helpers,
// ported 1:1 from Kettu for iOS WorkflowTypes.swift, WorkflowSuggestion.swift, and TaskWords.swift.
// Pure ArkTS-strict TypeScript with zero Node/DOM globals.

import type { HostMessage } from '../yuyu/HostMessage';
import { displayWorkflowServerName, displayWorkflowSkillName } from '../yuyu/YuyuBrand';
import type { PinScope } from './PinModels';
import type { WorkflowSuggestionItem } from './ThreadRequestModels';
import type { TaskKeptWorktree } from './WorktreeRemoval';
import { pickLocaleEntry } from './MarketplaceModels';

export type TaskStatus = 'running' | 'done' | 'dropped' | 'cancelled' | 'unknown';
export type TaskEnd = 'done' | 'dropped' | 'unknown';
export type StepState = 'not_reached' | 'waiting' | 'running' | 'needs_you' | 'error' | 'done' | 'unknown';
/** The user holds the step: they stopped it, or spoke into it. It waits until they let it go on. */
export type HeldByUser = 'stopped' | 'talking';
export type StepHoldBarKind = 'stopped' | 'talking' | 'workflow_stopped';

export interface StepHoldBarState {
  kind: StepHoldBarKind;
  stepName: string;
  canReturnToOrigin: boolean;
}

export interface ResolveStepHoldBarInput {
  taskStatus?: TaskStatus;
  heldByUser?: HeldByUser;
  isSessionRunning: boolean;
  stepName: string;
  canReturnToOrigin: boolean;
}
export type WorkflowPace = 'quick' | 'balanced' | 'thorough';
export type WorkflowStepBy = 'agent' | 'you' | 'unknown';
export type WorkflowHandIn = 'document' | 'outcome' | 'note' | 'unknown';
export type WorkflowSource = 'official' | 'github' | 'file' | 'agent' | 'user' | 'community' | 'unknown';
export type WorkflowApproval = 'official' | 'approved' | 'pending' | 'changed' | 'unknown';
export type WorkflowBlockKind = 'unreadable' | 'problems' | 'pending' | 'changed';
export type WorkflowGroupKind = 'official' | 'community' | 'added' | 'yours';

export interface SessionTaskRef {
  taskId: string;
  stepId: string;
  roundId: string;
}

export interface PullRequestRef {
  url: string;
  number: number;
  state?: string;
}

export interface TaskFromRef {
  sessionId: string;
}

export interface WorkflowOutcome {
  name: string;
  to: string[];
  end?: TaskEnd;
  limit?: number;
}

export interface WorkflowStepTools {
  mcp: string[];
  skills: string[];
}

export interface WorkflowStep {
  id: string;
  name: string;
  prompt: string;
  by: WorkflowStepBy;
  handIn: WorkflowHandIn;
  outcomes: WorkflowOutcome[];
  youReview: boolean;
  hint?: string;
  reviewOf: string[];
  tools: WorkflowStepTools;
  role?: string;
  host?: string;
  project?: string;
  permission?: string;
  allowedPaths?: string[];
  interactive?: boolean;
  mode?: string;
  output?: string;
}

export interface WorkflowLocale {
  name?: string;
  description?: string;
  steps?: Record<string, string>;
  outcomes?: Record<string, Record<string, string>>;
}

export interface WorkflowStepLite {
  id: string;
  name: string;
}

export interface WorkflowLite {
  name: string;
  description?: string;
  locales: Record<string, WorkflowLocale>;
  steps: WorkflowStepLite[];
}

export interface WorkflowDefinition {
  format: number;
  name: string;
  description: string;
  locales: Record<string, WorkflowLocale>;
  sendBackLimit: number;
  parallel?: number;
  maxRounds?: number;
  maxDurationMinutes?: number;
  steps: WorkflowStep[];
}

export interface WorkflowProblem {
  at: string;
  message: string;
  hostMessage?: HostMessage;
}

export type WorkflowOriginKind = 'github' | 'file' | 'agent' | 'community' | 'unknown';

export interface WorkflowOrigin {
  kind: WorkflowOriginKind;
  url?: string;
  name?: string;
  sessionId?: string;
  agentId?: string;
  listingId?: string;
  version?: string;
  handle?: string;
  slug?: string;
}

export type StepPickExtraValue = Object | null;
export type StepPickExtra = Record<string, StepPickExtraValue>;

export const STEP_PICK_EXTRA_KEYS: string[] = [
  'fast',
  'serviceTier',
  'host',
  'project',
  'permissionMode',
];

const STEP_PICK_PLACE_KEYS: string[] = ['host', 'project', 'permissionMode'];
const STEP_PICK_SPEED_KEYS: string[] = ['fast', 'serviceTier'];

export interface StepPick {
  agentId: string;
  model: string | null;
  effort: string | null;
  extra?: StepPickExtra;
}

export function readStepPickExtra(raw: Object | null | undefined): StepPickExtra | undefined {
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, StepPickExtraValue | undefined>;
  const keys = Object.keys(obj);
  const extra: StepPickExtra = {};
  let count = 0;
  for (let i = 0; i < STEP_PICK_EXTRA_KEYS.length; i++) {
    const key = STEP_PICK_EXTRA_KEYS[i];
    if (keys.includes(key) && obj[key] !== undefined) {
      extra[key] = obj[key] as StepPickExtraValue;
      count++;
    }
  }
  return count > 0 ? extra : undefined;
}

export function phoneStepPick(
  pick: StepPick | null,
  own: StepPick | null | undefined,
  workflow?: StepPick | null,
): StepPick | null {
  if (pick === null) return null;
  const extra: StepPickExtra = {};
  let count = 0;
  const put = (key: string, value: StepPickExtraValue): void => {
    if (extra[key] === undefined) count++;
    extra[key] = value;
  };
  const ownExtra = own !== null && own !== undefined ? own.extra : undefined;
  if (ownExtra !== undefined) {
    const ownKeys = Object.keys(ownExtra);
    for (let i = 0; i < STEP_PICK_PLACE_KEYS.length; i++) {
      const key = STEP_PICK_PLACE_KEYS[i];
      if (ownKeys.includes(key) && ownExtra[key] !== undefined) {
        put(key, ownExtra[key]);
      }
    }
  }
  const speed = own !== null && own !== undefined ? own : workflow;
  const pickExtra = pick.extra;
  const pickKeys = pickExtra !== undefined ? Object.keys(pickExtra) : [];
  const pickHasFast = pickExtra !== undefined && pickKeys.includes('fast') && pickExtra['fast'] !== undefined;
  const pickHasTier =
    pickExtra !== undefined && pickKeys.includes('serviceTier') && pickExtra['serviceTier'] !== undefined;
  const keepsSpeed =
    speed !== null && speed !== undefined && speed.agentId === pick.agentId && !pickHasFast && !pickHasTier;
  if (keepsSpeed && speed !== null && speed !== undefined && speed.extra !== undefined) {
    const speedExtra = speed.extra;
    const speedKeys = Object.keys(speedExtra);
    for (let i = 0; i < STEP_PICK_SPEED_KEYS.length; i++) {
      const key = STEP_PICK_SPEED_KEYS[i];
      if (speedKeys.includes(key) && speedExtra[key] !== undefined) {
        put(key, speedExtra[key]);
      }
    }
  }
  if (pickExtra !== undefined) {
    for (let i = 0; i < STEP_PICK_EXTRA_KEYS.length; i++) {
      const key = STEP_PICK_EXTRA_KEYS[i];
      if (pickKeys.includes(key) && pickExtra[key] !== undefined) {
        put(key, pickExtra[key]);
      }
    }
  }
  const result: StepPick = {
    agentId: pick.agentId,
    model: pick.model,
    effort: pick.effort,
  };
  if (count > 0) result.extra = extra;
  return result;
}

/** Kept out of the picker and detail routes. A damaged list record only permits a retry. */
export interface UnreadableWorkflow {
  hostId: string;
  index: number;
  name: string;
  source: WorkflowSource;
  id?: string;
  filePath?: string;
  hash?: string;
  fileProblems?: WorkflowProblem[];
  removable?: boolean;
}

export interface PendingWorkflowVersion {
  hash: string;
  version?: string;
  at?: number;
  edited?: boolean;
  keepable?: boolean;
}

export interface PendingWorkflowRead {
  hash: string;
  version?: string;
  at?: number;
  edited?: boolean;
  keepable?: boolean;
  text: string;
  workflow?: WorkflowDefinition;
  problems: WorkflowProblem[];
  unreadablePayload?: boolean;
}

export interface WorkflowEntry {
  id: string;
  hostId: string;
  source: WorkflowSource;
  workflow?: WorkflowDefinition;
  name: string;
  problems: WorkflowProblem[];
  approval: WorkflowApproval;
  hash: string;
  origin?: WorkflowOrigin;
  file?: string;
  addedAt?: number;
  approvedAt?: number;
  changedAt?: number;
  enabled?: boolean;
  edited?: boolean;
  pending?: PendingWorkflowVersion;
  replacedCopy?: string;
  pins: Record<string, StepPick>;
}

export interface ApprovedWorkflow {
  hash: string;
  text?: string;
  workflow?: WorkflowDefinition;
  approvedAt?: number;
  changedAt?: number;
}

export interface WorkflowFile {
  entry: WorkflowEntry;
  text?: string;
  approved?: ApprovedWorkflow;
  pending?: PendingWorkflowRead;
}

export interface WorkflowRefresh {
  entry: WorkflowEntry;
  changed: boolean;
}

export interface WorkflowSettingsAgent {
  agentId: string;
  allowed: boolean;
  byDefault: boolean;
}

export interface WorkflowSettings {
  suggest: boolean;
  agents: WorkflowSettingsAgent[];
}

export interface TaskStepSummary {
  displayName?: string;
  mode?: string;
  roundStartedAt?: number;
  id: string;
  name: string;
  state: StepState;
  rounds: number;
  agentId?: string;
  sessionId?: string;
  startedAt?: number;
  endedAt?: number;
  /** Present when the user holds this step (stopped it or spoke into it); omitted by older hosts. */
  heldByUser?: HeldByUser;
  /** What its agent called the work it does. */
  generatedTitle?: string;
  /** What it asks while it waits for the user. */
  question?: string;
  /** The session of each round that had one of its own, oldest first. Absent from an older computer. */
  roundSessions?: string[];
  /** Round number (n) of sessionId when roundSessions names it, for checking it is the latest round. */
  sessionRound?: number;
}

export interface TaskSummaryEdge {
  from: string;
  outcome: string;
  label?: string;
  to: string[];
  end?: TaskEnd;
  back?: boolean;
  taken?: number;
  limit?: number;
}

/** An absent graph signals an older computer. Never infer dependencies from step order. */
export function parseTaskSummaryEdges(raw: Object | null | undefined): TaskSummaryEdge[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const result: TaskSummaryEdge[] = [];
  for (const value of raw) {
    if (value === null || typeof value !== 'object') continue;
    const row = value as Record<string, Object>;
    if (typeof row.from !== 'string' || typeof row.outcome !== 'string' || !Array.isArray(row.to)) continue;
    const to: string[] = [];
    for (const id of row.to) {
      if (typeof id === 'string' && id.length > 0) to.push(id);
    }
    const edge: TaskSummaryEdge = { from: row.from, outcome: row.outcome, to };
    if (typeof row.label === 'string') edge.label = row.label;
    if (row.end === 'done') edge.end = 'done';
    if (row.end === 'dropped') edge.end = 'dropped';
    if (typeof row.back === 'boolean') edge.back = row.back;
    if (typeof row.taken === 'number' && Number.isFinite(row.taken)) edge.taken = row.taken;
    if (typeof row.limit === 'number' && Number.isFinite(row.limit)) edge.limit = row.limit;
    result.push(edge);
  }
  return result;
}

export interface TaskSummary {
  workflowShortName?: string;
  sendBackLimit?: number;
  edges?: TaskSummaryEdge[];
  id: string;
  hostId: string;
  hostName: string;
  projectPath: string;
  projectName: string;
  title: string;
  workflowId: string;
  workflowName: string;
  status: TaskStatus;
  end?: TaskEnd;
  steps: TaskStepSummary[];
  at?: number;
  needsYou: boolean;
  needKinds?: string[];
  error: boolean;
  running: boolean;
  branch?: string;
  worktreePath?: string;
  agents: string[];
  pinnedAt?: number;
  pinScope?: PinScope;
  archivedAt?: number;
  unread: boolean;
  createdAt: number;
  updatedAt: number;
  endedAt?: number;
  from?: TaskFromRef;
}

export type PickedByKind = 'first' | 'task_pin' | 'workflow_pin' | 'agent' | 'previous' | 'person' | 'unknown';

export interface PickedBy {
  kind: PickedByKind;
  stepId?: string;
  roundId?: string;
  agentId?: string;
}

export type RoundState =
  | 'queued'
  | 'starting'
  | 'working'
  | 'picking'
  | 'reviewing'
  | 'person'
  | 'stuck'
  | 'done'
  | 'stopped'
  | 'unknown';

export type StuckReason =
  | 'send_back_limit'
  | 'no_report'
  | 'no_pick'
  | 'picks_refused'
  | 'session_gone'
  | 'start_failed'
  | 'merge_failed'
  | 'paths_outside'
  | 'unknown';

export interface SentBack {
  stepId: string;
  roundId: string;
  outcome?: string;
  note?: string;
  comments: string[];
  by: string;
  count: number;
  limit: number;
}

export interface HandedDocument {
  artifactId: string;
  version: number;
  title: string;
}

export interface RoundStuck {
  reason: StuckReason;
  detail?: string;
}

export interface RoundMerge {
  branches: string[];
  conflicts: string[];
  error?: string;
}

export interface RoundView {
  id: string;
  stepId: string;
  n: number;
  state: RoundState;
  by?: StepPick;
  pickedBy: PickedBy;
  reason?: string;
  sessionId?: string;
  branch?: string;
  queuedAt: number;
  startedAt?: number;
  endedAt?: number;
  outcome?: string;
  note?: string;
  document?: HandedDocument;
  sentBack?: SentBack;
  stuck?: RoundStuck;
  asking: boolean;
  /** Present when the user holds this round (stopped it or spoke into it); omitted by older hosts. */
  heldByUser?: HeldByUser;
  merge?: RoundMerge;
}

/** Whether a round waits for a review with only a note to read, as a step that hands in a note does. */
export function isNoteOnlyReview(round: RoundView | undefined): boolean {
  return round !== undefined && round.state === 'reviewing' && round.document === undefined;
}

export type BlockedReasonKind =
  | 'limit'
  | 'unusable'
  | 'tools'
  | 'no_agent'
  | 'no_picker'
  | 'picking'
  | 'host_offline'
  | 'host_unknown'
  | 'project_unknown'
  | 'pool_unavailable'
  | 'pool_conflict'
  | 'unknown';

export interface BlockedPoolIssue {
  agentId: string;
  model: string;
  why: string;
}

export interface BlockedReason {
  kind: BlockedReasonKind;
  agentId?: string;
  resetsAt?: number;
  why?: string;
  roundId?: string;
  missing?: string[];
  host?: string;
  project?: string;
  empty?: boolean;
  issues?: BlockedPoolIssue[];
  conflict?: string;
  model?: string;
}

export interface HeldPick {
  by: StepPick;
  pickedBy: PickedBy;
  reason?: string;
}

export interface WaitingView {
  stepId: string;
  since: number;
  blocked?: BlockedReason;
  pick?: HeldPick;
}

export type TaskNeedKind =
  | 'person'
  | 'review'
  | 'asking'
  | 'blocked'
  | 'stuck'
  | 'end_merge'
  | 'circuit_breaker'
  | 'unknown';

export type TaskPauseKind = 'max_rounds' | 'max_duration';

export interface TaskNeedPause {
  kind: TaskPauseKind;
  rounds: number;
  elapsedMs: number;
  limit: number;
}

export interface TaskExtendLimit {
  rounds?: number;
  minutes?: number;
}

export interface TaskNeedSummary {
  kind: TaskNeedKind;
  stepId?: string;
  roundId?: string;
  sessionId?: string;
  blockedReason?: BlockedReason;
  stuckReason?: StuckReason;
  detail?: string;
  conflicts?: string[];
  error?: string;
  errorMessage?: HostMessage;
  pause?: TaskNeedPause;
}

export interface ArrowView {
  from: string;
  outcome: string;
  to: string[];
  back: boolean;
  taken: number;
  limit?: number;
}

export interface TaskNote {
  at: number;
  text: string;
}

export type TaskDeliverableKind = 'pull_request' | 'document' | 'file' | 'link';

export interface TaskDeliverable {
  kind: TaskDeliverableKind;
  url?: string;
  artifactId?: string;
  version?: number;
  title?: string;
  detail?: string;
  path?: string;
}

export interface TaskDeliveryWritten {
  agentId: string;
}

export type TaskDeliveryStatus = 'done' | 'dropped' | 'cancelled';

export interface TaskDeliveryEntry {
  heldForUser?: boolean;
  conclusion?: string;
  id: string;
  taskId: string;
  title: string;
  status: TaskDeliveryStatus;
  steps: number;
  durationMs: number;
  deliverables: TaskDeliverable[];
  written?: TaskDeliveryWritten;
  publishAsked?: number;
}

export interface TaskRoundSummary {
  id: string;
  stepId: string;
  n: number;
  state: string;
  sessionId?: string;
  startedAt?: number;
  endedAt?: number;
  asking: boolean;
  /** Present when the user holds this round (stopped it or spoke into it); omitted by older hosts. */
  heldByUser?: HeldByUser;
}

export interface TaskViewSummary {
  /** Whether the computer keeps where the workflow was started, even when that was no conversation. */
  hasSourceRecord?: boolean;
  summary: TaskSummary;
  workflow?: WorkflowLite;
  fullWorkflow?: WorkflowDefinition;
  text?: string;
  pace?: WorkflowPace;
  paceReason?: string;
  workflowHash?: string;
  pins?: Record<string, StepPick>;
  /** Whom the user chose for a step while the workflow ran. */
  stepOverrides?: Record<string, StepPick>;
  /** Whom the user chose for every step. */
  lockedPick?: StepPick;
  notes?: TaskNote[];
  rounds: TaskRoundSummary[];
  fullRounds?: RoundView[];
  waiting?: WaitingView[];
  arrows?: ArrowView[];
  needs: TaskNeedSummary[];
  from?: TaskFromRef;
  deliverables?: TaskDeliverable[];
  /** Worktrees of its parallel branches that were not removed when it ended; absent from an older host. */
  keptWorktrees?: TaskKeptWorktree[];
}

export interface TaskStartWorktree {
  base: string;
  branch?: string;
}

export interface TaskStartInput {
  projectPath: string;
  workflowId: string;
  text: string;
  title?: string;
  pace?: WorkflowPace;
  paceReason?: string;
  agentId: string;
  options: Record<string, string | boolean>;
  pins?: Record<string, StepPick>;
  /** Absent: host creates a new worktree from HEAD. `false`: run in the project folder. Object: create from that base/branch. */
  worktree?: TaskStartWorktree | false;
  fromSession?: string;
}

export interface ArtifactCommentAuthor {
  kind: string;
  session?: string;
}

export interface ArtifactCommentItem {
  id: string;
  body: string;
  createdAt: number;
  byAgent: boolean;
  authorSession?: string;
}

export interface ArtifactCommentThread {
  id: string;
  resolved: boolean;
  anchorText: string;
  anchorMissing: boolean;
  comments: ArtifactCommentItem[];
}

// MARK: Workflow Helpers

export function workflowStepIndex(workflow: WorkflowDefinition, stepId: string): number {
  for (let i = 0; i < workflow.steps.length; i++) {
    if (workflow.steps[i].id === stepId) return i;
  }
  return -1;
}

export function isWorkflowBackArrow(workflow: WorkflowDefinition, fromStepId: string, outcome: WorkflowOutcome): boolean {
  const at = workflowStepIndex(workflow, fromStepId);
  if (at < 0) return false;
  for (let i = 0; i < outcome.to.length; i++) {
    const targetIdx = workflowStepIndex(workflow, outcome.to[i]);
    if (targetIdx >= 0 && targetIdx <= at) return true;
  }
  return false;
}

function ownLocaleEntry(
  locales: Record<string, WorkflowLocale> | undefined,
  locale: string | undefined,
): WorkflowLocale | undefined {
  if (locales === undefined || locale === undefined || locale.length === 0) return undefined;
  return pickLocaleEntry<WorkflowLocale>(locales, locale, true) ?? undefined;
}

function ownOutcomeStepMap(
  outcomes: Record<string, Record<string, string>> | undefined,
  stepId: string,
): Record<string, string> | undefined {
  if (outcomes === undefined || !Object.keys(outcomes).includes(stepId)) return undefined;
  return outcomes[stepId];
}

function ownLocalizedString(
  map: Record<string, string> | undefined,
  key: string,
): string | undefined {
  if (map === undefined || !Object.keys(map).includes(key)) return undefined;
  const value = map[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function workflowStepDisplayName(workflow: WorkflowDefinition, stepId: string, locale?: string): string {
  const loc = ownLocaleEntry(workflow.locales, locale);
  const localized = ownLocalizedString(loc?.steps, stepId);
  if (localized !== undefined) return localized;
  for (let i = 0; i < workflow.steps.length; i++) {
    if (workflow.steps[i].id === stepId && workflow.steps[i].name.length > 0) {
      return workflow.steps[i].name;
    }
  }
  return stepId;
}

/**
 * An outcome's display name in `locale`, falling back to the workflow's own name.
 * Only for display: comparisons, keys and answers sent back to the host keep the raw name.
 */
export function workflowOutcomeDisplayName(
  workflow: WorkflowDefinition,
  stepId: string,
  outcome: string,
  locale?: string,
): string {
  const loc = ownLocaleEntry(workflow.locales, locale);
  const stepOutcomes = ownOutcomeStepMap(loc?.outcomes, stepId);
  return ownLocalizedString(stepOutcomes, outcome) ?? outcome;
}

export interface WorkflowLocalizedText {
  name: string;
  description: string;
}

export function workflowDisplayText(workflow: WorkflowDefinition, locale?: string): WorkflowLocalizedText {
  const loc = ownLocaleEntry(workflow.locales, locale);
  if (loc !== undefined) {
    return {
      name: loc.name !== undefined && loc.name.length > 0 ? loc.name : workflow.name,
      description: loc.description !== undefined ? loc.description : workflow.description,
    };
  }
  return { name: workflow.name, description: workflow.description };
}

export function workflowEntryShownName(entry: WorkflowEntry, locale?: string): string {
  if (entry.workflow !== undefined) {
    const text = workflowDisplayText(entry.workflow, locale);
    if (text.name.length > 0) return text.name;
  }
  return entry.name;
}

export function workflowEntryShownDescription(entry: WorkflowEntry, locale?: string): string | undefined {
  if (entry.workflow === undefined) return undefined;
  const desc = workflowDisplayText(entry.workflow, locale).description.trim();
  return desc.length > 0 ? desc : undefined;
}

export function isWorkflowUsable(entry: WorkflowEntry): boolean {
  return entry.workflow !== undefined &&
    entry.problems.length === 0 &&
    (entry.approval === 'official' || entry.approval === 'approved');
}

export function workflowBlockKind(entry: WorkflowEntry): WorkflowBlockKind | undefined {
  if (entry.workflow === undefined) return 'unreadable';
  if (entry.approval === 'pending') return 'pending';
  if (entry.approval === 'changed') return 'changed';
  if (entry.problems.length > 0) return 'problems';
  return undefined;
}

export function workflowAwaitsApproval(entry: WorkflowEntry): boolean {
  return entry.approval === 'pending' || entry.approval === 'changed';
}

export function workflowGroupOf(entry: WorkflowEntry | UnreadableWorkflow): WorkflowGroupKind {
  if (entry.source === 'official') return 'official';
  if (entry.source === 'community') return 'community';
  if (entry.source === 'github' || entry.source === 'file') return 'added';
  return 'yours';
}

export function workflowStepChain(workflow: WorkflowDefinition, locale?: string): string {
  const together: Record<string, string[]> = {};
  for (let i = 0; i < workflow.steps.length; i++) {
    const step = workflow.steps[i];
    for (let j = 0; j < step.outcomes.length; j++) {
      const outcome = step.outcomes[j];
      if (outcome.to.length > 1) {
        for (let k = 0; k < outcome.to.length; k++) {
          together[outcome.to[k]] = outcome.to;
        }
      }
    }
  }
  const placed = new Set<string>();
  const groups: string[] = [];
  for (let i = 0; i < workflow.steps.length; i++) {
    const step = workflow.steps[i];
    if (placed.has(step.id)) continue;
    const ids = together[step.id] ?? [step.id];
    const names: string[] = [];
    for (let j = 0; j < workflow.steps.length; j++) {
      const cand = workflow.steps[j];
      if (ids.includes(cand.id) && !placed.has(cand.id)) {
        placed.add(cand.id);
        names.push(workflowStepDisplayName(workflow, cand.id, locale));
      }
    }
    if (names.length > 0) {
      groups.push(names.join(', '));
    }
  }
  return groups.join(' \u2192 ');
}

export interface WorkflowBackArrowSummary {
  from: string;
  outcome: string;
  to: string[];
  limit: number;
}

export function workflowBackArrows(workflow: WorkflowDefinition): WorkflowBackArrowSummary[] {
  const out: WorkflowBackArrowSummary[] = [];
  for (let i = 0; i < workflow.steps.length; i++) {
    const step = workflow.steps[i];
    for (let j = 0; j < step.outcomes.length; j++) {
      const outcome = step.outcomes[j];
      if (isWorkflowBackArrow(workflow, step.id, outcome)) {
        out.push({
          from: step.id,
          outcome: outcome.name,
          to: outcome.to.slice(),
          limit: outcome.limit ?? workflow.sendBackLimit,
        });
      }
    }
  }
  return out;
}

export function canAgentDoWorkflowSteps(agentId: string): boolean {
  const lower = agentId.toLowerCase();
  const harness = lower.split(':')[0];
  return harness === 'claude-code' || harness === 'codex' ||
    lower.startsWith('claude') || lower.startsWith('codex');
}

/** A stale error on a held step must not hide an actual error on a sibling. */
export function hasActiveTaskError(task: TaskSummary): boolean {
  if (task.status !== 'running' || !task.error) return false;
  const steps = task.steps ?? [];
  let held = false;
  for (let i = 0; i < steps.length; i++) {
    if (steps[i].heldByUser !== undefined) held = true;
    else if (steps[i].state === 'error') return true;
  }
  return !held;
}

/**
 * True when this workflow task must appear in Needs you on its own (such as a step question,
 * review, person step, blocked/stuck state, unknown kind, or an asking step whose session is
 * not loaded on this device), rather than being represented solely by a waiting step session.
 */
export function hasOwnBlockingTaskNeed(
  task: TaskSummary,
  stepSessionWaits: boolean,
  hasUnloadedNeedsYouStep: boolean = !stepSessionWaits,
): boolean {
  if (task.archivedAt !== undefined || task.status !== 'running' || !task.needsYou) return false;
  const rawKinds = task.needKinds;
  if (rawKinds !== undefined) {
    const kinds: string[] = [];
    for (let i = 0; i < rawKinds.length; i++) {
      const k = rawKinds[i].trim().toLowerCase();
      if (k.length > 0) kinds.push(k);
    }
    if (kinds.length > 0) {
      for (let i = 0; i < kinds.length; i++) {
        if (kinds[i] !== 'asking') return true;
      }
      if (stepSessionWaits) return false;
      return hasUnloadedNeedsYouStep;
    }
  }
  return !stepSessionWaits;
}

/** Started steps in the order they first started, matching iOS TaskSummary.startedSteps. */
export function startedTaskSteps(task: TaskSummary): TaskStepSummary[] {
  const out: TaskStepSummary[] = [];
  for (let i = 0; i < task.steps.length; i++) {
    const step = task.steps[i];
    if (step.rounds > 0 && step.startedAt !== undefined) {
      out.push(step);
    }
  }
  out.sort((a: TaskStepSummary, b: TaskStepSummary): number => {
    const aStart = a.startedAt ?? 0;
    const bStart = b.startedAt ?? 0;
    if (aStart !== bStart) {
      return aStart - bStart;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return out;
}

/** The sessions of all rounds of a step, oldest first: doing it again leaves the earlier ones be. */
export function taskStepSessions(step: TaskStepSummary): string[] {
  const rounds = step.roundSessions ?? [];
  if (step.sessionId === undefined || step.sessionId.length === 0 || rounds.includes(step.sessionId)) return rounds;
  return rounds.concat([step.sessionId]);
}

/** Workflow name in the active locale when TaskView carries locales, falling back to task.workflowName. */
export function workflowLocaleName(
  view: TaskViewSummary | undefined,
  task: TaskSummary,
  locale?: string
): string {
  if (view !== undefined && view.fullWorkflow !== undefined) {
    const text = workflowDisplayText(view.fullWorkflow, locale);
    if (text.name.length > 0) return text.name;
  }
  if (view !== undefined && view.workflow !== undefined) {
    const loc = ownLocaleEntry(view.workflow.locales, locale);
    if (loc !== undefined && loc.name !== undefined && loc.name.length > 0) {
      return loc.name;
    }
    if (view.workflow.name.length > 0) {
      return view.workflow.name;
    }
  }
  return task.workflowName;
}

/** Step name in the active locale when TaskView carries locales, falling back to step.name. */
export function workflowStepName(
  view: TaskViewSummary | undefined,
  step: TaskStepSummary,
  locale?: string
): string {
  if (view !== undefined && view.fullWorkflow !== undefined) {
    return workflowStepDisplayName(view.fullWorkflow, step.id, locale);
  }
  if (view !== undefined && view.workflow !== undefined) {
    const loc = ownLocaleEntry(view.workflow.locales, locale);
    const localized = ownLocalizedString(loc?.steps, step.id);
    if (localized !== undefined) {
      return localized;
    }
    for (let i = 0; i < view.workflow.steps.length; i++) {
      if (view.workflow.steps[i].id === step.id && view.workflow.steps[i].name.length > 0) {
        return view.workflow.steps[i].name;
      }
    }
  }
  return step.name.length > 0 ? step.name : step.id;
}

/** Outcome display name in the active locale when TaskView carries locales, falling back to the raw name. */
export function workflowOutcomeName(
  view: TaskViewSummary | undefined,
  stepId: string,
  outcome: string,
  locale?: string,
): string {
  if (view !== undefined && view.fullWorkflow !== undefined) {
    return workflowOutcomeDisplayName(view.fullWorkflow, stepId, outcome, locale);
  }
  if (view !== undefined && view.workflow !== undefined) {
    const loc = ownLocaleEntry(view.workflow.locales, locale);
    const stepOutcomes = ownOutcomeStepMap(loc?.outcomes, stepId);
    return ownLocalizedString(stepOutcomes, outcome) ?? outcome;
  }
  return outcome;
}

/** Sum of round durations for a completed step when TaskView is available, else step.endedAt - step.startedAt. */
export function computeStepDurationMs(
  step: TaskStepSummary,
  view?: TaskViewSummary
): number | undefined {
  if (view !== undefined && view.rounds.length > 0) {
    let matched = false;
    let sum = 0;
    for (let i = 0; i < view.rounds.length; i++) {
      const round = view.rounds[i];
      if (round.stepId !== step.id) continue;
      matched = true;
      if (round.startedAt !== undefined && round.endedAt !== undefined && round.endedAt >= round.startedAt) {
        sum += round.endedAt - round.startedAt;
      }
    }
    if (matched) {
      return sum;
    }
  }
  if (step.startedAt !== undefined && step.endedAt !== undefined && step.endedAt >= step.startedAt) {
    return step.endedAt - step.startedAt;
  }
  return undefined;
}

/** Latest round recorded for a step in TaskView, if any. */
export function latestStepRound(
  stepId: string,
  view?: TaskViewSummary
): TaskRoundSummary | undefined {
  if (view === undefined) return undefined;
  for (let i = view.rounds.length - 1; i >= 0; i--) {
    if (view.rounds[i].stepId === stepId) {
      return view.rounds[i];
    }
  }
  return undefined;
}

/** Parses optional `heldByUser` from wire data; unknown non-empty values fall back to `'talking'`. */
export function parseHeldByUser(value: string | null | undefined): HeldByUser | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  return trimmed === 'stopped' ? 'stopped' : 'talking';
}

/** The full id of a step's session. One that ran on another computer already names it. */
export function stepSessionKey(hostId: string, id: string): string {
  return id.includes('/') ? id : hostId + '/' + id;
}

/** The computer of a step's session: the one in its id, else its workflow's own. */
export function stepSessionHost(hostId: string, id: string): string {
  const slash = id.indexOf('/');
  return slash > 0 ? id.substring(0, slash) : hostId;
}

function stripOptionalHostPrefix(id: string): string {
  const slash = id.indexOf('/');
  return slash > 0 ? id.substring(slash + 1) : id;
}

function sameStepSession(taskHostId: string, candidate: string | undefined, target: string): boolean {
  if (candidate === undefined || candidate.length === 0 || target.length === 0) return false;
  if (taskHostId.length > 0) return stepSessionKey(taskHostId, candidate) === stepSessionKey(taskHostId, target);
  return stripOptionalHostPrefix(candidate) === stripOptionalHostPrefix(target);
}

/** Step states formatted for `TaskRing`, rendering user-held steps as quiet waiting segments. */
export function taskRingStatesKey(steps: ReadonlyArray<TaskStepSummary>): string {
  const parts: string[] = [];
  for (let i = 0; i < steps.length; i++) {
    parts.push(steps[i].heldByUser !== undefined ? 'waiting' : steps[i].state);
  }
  return parts.join(',');
}

/** Step ids currently held by the user on either the step summary or an active round. */
export function heldTaskStepIds(view: TaskViewSummary, heldRounds?: Set<string>): Set<string> {
  const ids = new Set<string>();
  const steps = view.summary.steps ?? [];
  for (let i = 0; i < steps.length; i++) {
    if (steps[i].heldByUser !== undefined) {
      ids.add(steps[i].id);
    }
  }
  const fullRounds = view.fullRounds ?? [];
  for (let i = 0; i < fullRounds.length; i++) {
    const r = fullRounds[i];
    if (r.heldByUser !== undefined && r.state !== 'done' && r.state !== 'stopped') {
      ids.add(r.stepId);
      heldRounds?.add(r.id);
    }
  }
  const rounds = view.rounds ?? [];
  for (let i = 0; i < rounds.length; i++) {
    const r = rounds[i];
    if (r.heldByUser !== undefined && r.state !== 'done' && r.state !== 'stopped') {
      ids.add(r.stepId);
      heldRounds?.add(r.id);
    }
  }
  return ids;
}

/** A retry names only a step on the wire. Keep the displayed attempt until the write. */
export function taskRetryIdentity(view: TaskViewSummary, need: TaskNeedSummary): string {
  const task = view.summary;
  const step = task.steps.find((s: TaskStepSummary): boolean => s.id === need.stepId);
  const rounds = view.rounds;
  let latest: TaskRoundSummary | undefined;
  for (let i = rounds.length - 1; i >= 0; i--) {
    if (rounds[i].stepId === need.stepId) {
      latest = rounds[i];
      break;
    }
  }
  const waiting = view.waiting?.find((w: WaitingView): boolean => w.stepId === need.stepId);
  const fallback = latest === undefined && !waiting?.since ? task.updatedAt : undefined;
  return JSON.stringify([task.hostId, task.id, task.createdAt, view.workflowHash, need,
    step?.rounds, step?.sessionId, latest?.id, latest?.sessionId, waiting, fallback]);
}

/**
 * Needs that a workflow dock should act on: none once the workflow has ended, unknown only for display,
 * and none belonging to a step or round currently held by the user.
 */
export function actionableTaskNeeds(view: TaskViewSummary, includeUnknown: boolean = false): TaskNeedSummary[] {
  const status = view.summary.status;
  if (view.needs.length === 0 || status === 'cancelled' || status === 'dropped' || status === 'done') return [];
  const heldRounds = new Set<string>();
  const heldSteps = heldTaskStepIds(view, heldRounds);
  const out: TaskNeedSummary[] = [];
  for (let i = 0; i < view.needs.length; i++) {
    const need = view.needs[i];
    if (need.kind === 'unknown' && !includeUnknown) continue;
    if (need.kind === 'stuck') {
      if (need.stepId !== undefined && heldSteps.has(need.stepId)) continue;
      if (need.roundId !== undefined && heldRounds.has(need.roundId)) continue;
      out.push(need);
      continue;
    }
    if (need.stepId !== undefined && heldSteps.has(need.stepId)) continue;
    out.push(need);
  }
  return out;
}

/**
 * Resolves whether the current step session is held by the user, preferring the full round view
 * when loaded and falling back to the task summary's matching step.
 */
export function resolveStepHeldByUser(
  task: TaskSummary | undefined,
  view: TaskViewSummary | undefined,
  sessionId: string,
  stepId?: string,
  roundId?: string,
): HeldByUser | undefined {
  const activeTask = view?.summary ?? task;
  if (activeTask === undefined || activeTask.status !== 'running') return undefined;
  const taskHostId = activeTask.hostId;

  if (view !== undefined) {
    const fullRounds = view.fullRounds ?? [];
    let matchedFull: RoundView | undefined = undefined;
    if (roundId !== undefined && roundId.length > 0) {
      for (let i = fullRounds.length - 1; i >= 0; i--) {
        if (fullRounds[i].id === roundId) {
          matchedFull = fullRounds[i];
          break;
        }
      }
    }
    if (matchedFull === undefined && sessionId.length > 0) {
      for (let i = fullRounds.length - 1; i >= 0; i--) {
        if (sameStepSession(taskHostId, fullRounds[i].sessionId, sessionId)) {
          matchedFull = fullRounds[i];
          break;
        }
      }
    }
    if (matchedFull !== undefined) {
      if (matchedFull.state === 'done' || matchedFull.state === 'stopped') return undefined;
      return matchedFull.heldByUser;
    }

    let matchedBrief: TaskRoundSummary | undefined = undefined;
    if (roundId !== undefined && roundId.length > 0) {
      for (let i = view.rounds.length - 1; i >= 0; i--) {
        if (view.rounds[i].id === roundId) {
          matchedBrief = view.rounds[i];
          break;
        }
      }
    }
    if (matchedBrief === undefined && sessionId.length > 0) {
      for (let i = view.rounds.length - 1; i >= 0; i--) {
        if (sameStepSession(taskHostId, view.rounds[i].sessionId, sessionId)) {
          matchedBrief = view.rounds[i];
          break;
        }
      }
    }
    if (matchedBrief !== undefined) {
      if (matchedBrief.state === 'done' || matchedBrief.state === 'stopped') return undefined;
      if (matchedBrief.heldByUser !== undefined) return matchedBrief.heldByUser;
    }
  }

  for (let i = 0; i < activeTask.steps.length; i++) {
    const step = activeTask.steps[i];
    if (sameStepSession(taskHostId, step.sessionId, sessionId)) {
      return step.heldByUser;
    }
  }
  if (stepId !== undefined && stepId.length > 0) {
    for (let i = 0; i < activeTask.steps.length; i++) {
      const step = activeTask.steps[i];
      if (step.id === stepId && step.sessionId === undefined) {
        return step.heldByUser;
      }
    }
  }
  return undefined;
}

/**
 * Pure decision function for the row tucked above a step session's composer.
 *
 * - Workflow stopped (`cancelled`): always shown (even while chatting in the step session),
 *   offering the Back button only when an originating conversation exists.
 * - Held by user and idle: shown (`stopped` or `talking`).
 * - Held by user while the session is actively running a turn: hidden until the turn ends.
 * - Otherwise: hidden (`null`).
 */
export function resolveStepHoldBarState(input: ResolveStepHoldBarInput): StepHoldBarState | null {
  if (input.taskStatus === 'cancelled') {
    return {
      kind: 'workflow_stopped',
      stepName: input.stepName,
      canReturnToOrigin: input.canReturnToOrigin,
    };
  }
  if (input.taskStatus !== undefined && input.taskStatus !== 'running') {
    return null;
  }
  if (input.isSessionRunning || input.heldByUser === undefined) {
    return null;
  }
  return {
    kind: input.heldByUser,
    stepName: input.stepName,
    canReturnToOrigin: input.canReturnToOrigin,
  };
}

export type TaskDeliveryPresentation = 'hide' | 'stopped_inline' | 'full_card';

export interface ResolveTaskDeliveryInput {
  delivery: TaskDeliveryEntry;
  /** Workflow suggestion cards belonging to the same conversation. */
  suggestions: WorkflowSuggestionItem[];
  /** Task IDs currently present in the host's task list (matching the same host). */
  liveTaskIds: string[];
  /**
   * Optional workflow suggestion IDs actually anchored by entries in the conversation.
   * When provided, a suggestion card only counts as shown if its ID is present here.
   */
  anchoredSuggestionIds?: string[];
}

/**
 * Pure decision function for how a `task_delivery` thread entry should render in a conversation.
 *
 * 1. Cancelled with no deliverables and no `written`, while the same conversation has a started
 *    workflow suggestion card for the same taskId and the task is still in the task list
 *    (so the inline "Workflow stopped" row is shown) -> `'hide'` (do not render, leave no gap).
 * 2. Cancelled with no deliverables and no `written`, without that live inline row -> `'stopped_inline'`
 *    (render using the same neutral gray "Workflow stopped" wording and stop icon as the inline row).
 * 3. Cancelled with deliverables or `written` -> `'full_card'`.
 * 4. `done` / `dropped` -> `'full_card'` unchanged.
 */
export function resolveTaskDeliveryDisplay(input: ResolveTaskDeliveryInput): TaskDeliveryPresentation {
  const delivery = input.delivery;
  if (delivery.status !== 'cancelled') return 'full_card';
  if (delivery.deliverables.length > 0 || delivery.written !== undefined) return 'full_card';
  if (!input.liveTaskIds.includes(delivery.taskId)) return 'stopped_inline';
  const hasShownSuggestion = input.suggestions.some((card: WorkflowSuggestionItem): boolean => {
    if (card.answer.kind !== 'started' || card.answer.taskId !== delivery.taskId) return false;
    if (input.anchoredSuggestionIds !== undefined && !input.anchoredSuggestionIds.includes(card.id)) {
      return false;
    }
    return true;
  });
  return hasShownSuggestion ? 'hide' : 'stopped_inline';
}

/** Latest need recorded for a step in TaskView, suppressing cancelled workflows and held steps. */
export function latestStepNeed(
  stepId: string,
  view?: TaskViewSummary
): TaskNeedSummary | undefined {
  if (view === undefined || view.summary.status === 'cancelled') return undefined;
  const heldSteps = heldTaskStepIds(view);
  if (heldSteps.has(stepId)) return undefined;
  for (let i = view.needs.length - 1; i >= 0; i--) {
    if (view.needs[i].stepId === stepId) {
      return view.needs[i];
    }
  }
  return undefined;
}

/** Identifies what a need asks by its kind, step and round, so it can be found again when the list changes. */
export function taskNeedKey(need: TaskNeedSummary): string {
  return `${need.kind}/${need.stepId ?? ''}/${need.roundId ?? ''}`;
}

/** Position of the need shown before, or the first one once that no longer waits. */
export function shownTaskNeedIndex(needs: TaskNeedSummary[], shownKey: string): number {
  for (let i = 0; i < needs.length; i++) {
    if (taskNeedKey(needs[i]) === shownKey) return i;
  }
  return 0;
}

export type WorkflowUsedToolKind = 'mcp' | 'skill';

export interface WorkflowUsedTool {
  kind: WorkflowUsedToolKind;
  /** Raw wire identifier (kept for list keys and matching). */
  name: string;
}

export function workflowUsedTools(workflow: WorkflowDefinition): WorkflowUsedTool[] {
  const seen = new Set<string>();
  const out: WorkflowUsedTool[] = [];
  for (let i = 0; i < workflow.steps.length; i++) {
    const step = workflow.steps[i];
    for (let j = 0; j < step.tools.mcp.length; j++) {
      const name = step.tools.mcp[j];
      const k = `mcp:${name}`;
      if (!seen.has(k)) {
        seen.add(k);
        out.push({ kind: 'mcp', name });
      }
    }
    for (let j = 0; j < step.tools.skills.length; j++) {
      const name = step.tools.skills[j];
      const k = `skill:${name}`;
      if (!seen.has(k)) {
        seen.add(k);
        out.push({ kind: 'skill', name });
      }
    }
  }
  return out;
}

export function displayWorkflowUsedTool(item: WorkflowUsedTool, chinese: boolean): string {
  return item.kind === 'mcp'
    ? displayWorkflowServerName(item.name, chinese)
    : displayWorkflowSkillName(item.name);
}

/** List key for a workflow tool chip using its raw kind, raw identifier, and UI language. */
export function workflowUsedToolKey(item: WorkflowUsedTool, language: string): string {
  return JSON.stringify([item.kind, item.name, language]);
}

export function workflowToolsUsed(workflow: WorkflowDefinition): string[] {
  return workflowUsedTools(workflow).map((item: WorkflowUsedTool): string => item.name);
}
