// Pure failure recovery, notice card action resolution, transient rate-limit filtering,
// agent-switch retry target selection, and worktree-gone bar state for HarmonyOS.
// Aligned with Desktop (`limit-reached-notice.ts`, `plan-limits.ts`, `thread.ts`, `failed-turn.tsx`,
// `cut-turn.tsx`), iOS (`HostTypes.swift`, `ThreadState.swift`, `EntryViews.swift`, `SessionStates.swift`),
// and Android (`NoticeCardLogic.kt`, `BotWorkRetry.kt`, `SessionScreen.kt`).

import type {
  BotWorkBackup,
  LastTurnInfo,
  NoticeMcpServer,
  NoticeMcpServerWhy,
  RetrySwitchAgentParams,
  SessionConfig,
  SessionOrigin,
  SessionStatus,
  SessionSummary,
  SessionWorktree,
  ThreadEntry,
} from './DomainModels';
import type { AgentProvidersConfig, HostModelProvider, SessionProviderView } from './HostAdminModels';
import { defaultProviderViewFor, isOfficialDisabledFor } from './AgentProviderModels';
import { goneWorktreeHidesComposer, isWorktreeUnreadable } from './SessionMenuModel';
import { noticeMessageText, wordedText } from '../yuyu/HostMessage';

export interface NoticeCausesMap {
  readonly TURN_FAILED: string;
  readonly PROTOCOL_CONVERSION_FAILED: string;
  readonly AGENT_STOPPED: string;
  readonly OUT_OF_CREDIT: string;
  readonly REPORTS_PAUSED: string;
  readonly UPDATE_RESUMED: string;
  readonly UPDATE_RESUME_BLOCKED: string;
}

export const NOTICE_CAUSES: NoticeCausesMap = {
  TURN_FAILED: 'turn_failed',
  PROTOCOL_CONVERSION_FAILED: 'protocol_conversion_failed',
  AGENT_STOPPED: 'agent_stopped',
  OUT_OF_CREDIT: 'out_of_credit',
  REPORTS_PAUSED: 'reports_paused',
  UPDATE_RESUMED: 'update_resumed',
  UPDATE_RESUME_BLOCKED: 'update_resume_blocked',
};

export type NoticeVisualTone = 'error' | 'warning' | 'info';
export type NoticeIconKind = 'alert-circle' | 'alert' | 'usage' | 'pause' | 'info';
export type NoticePrimaryAction = 'retry' | 'resume' | null;

export interface NoticePresentation {
  tone: NoticeVisualTone;
  icon: NoticeIconKind;
}

export interface RetryTarget {
  noticeId: string;
  turnId: string;
}

export type NoticeMcpServerActionKind = 'review-changes' | 'fill-in' | 'sign-in' | 'open-server';

export interface NoticeMcpServerAction {
  serverId: string;
  kind: NoticeMcpServerActionKind;
}

export function parseNoticeMcpServer(raw: unknown): NoticeMcpServer | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string') return undefined;
  const id = obj.id.trim();
  if (id.length === 0) return undefined;
  let why: NoticeMcpServerWhy = 'other';
  if (obj.why === 'held' || obj.why === 'key' || obj.why === 'sign-in' || obj.why === 'failed') {
    why = obj.why;
  }
  return { id, why };
}

export function resolveNoticeMcpServerAction(entry: ThreadEntry): NoticeMcpServerAction | undefined {
  if (entry.kind !== 'notice' || entry.dismissed === true || entry.mcpServer === undefined) {
    return undefined;
  }
  const serverId = entry.mcpServer.id.trim();
  if (serverId.length === 0) return undefined;
  let kind: NoticeMcpServerActionKind = 'open-server';
  if (entry.mcpServer.why === 'held') kind = 'review-changes';
  else if (entry.mcpServer.why === 'key') kind = 'fill-in';
  else if (entry.mcpServer.why === 'sign-in') kind = 'sign-in';
  return { serverId, kind };
}

export interface NoticeCardActions {
  failure?: RetryTarget;
  primaryAction: NoticePrimaryAction;
  showUsageAction: boolean;
  showCopyDetails: boolean;
  allowAgentSwitch: boolean;
}

export interface BotWorkFailureState {
  kind: 'notice' | 'startup';
  entryId?: string;
}

export interface WorktreeGoneBarState {
  showBar: boolean;
  canRetryInNewWorktree: boolean;
  canArchive: boolean;
}

export interface NoticeCardActionsInput {
  entries: ReadonlyArray<ThreadEntry>;
  hasOlder: boolean;
  status?: SessionStatus;
  origin?: SessionOrigin;
  online: boolean;
  archived?: boolean;
  heldOutside?: boolean;
  hasPendingSwitch?: boolean;
  summary?: SessionSummary;
  activeAgentId?: string;
}

export interface SwitchAgentCandidate {
  id: string;
  name: string;
  state: string;
  registered: boolean;
  uninstalled: boolean;
  disabled?: boolean;
  hidden?: boolean;
  signIn?: string;
  credentialExpired?: boolean;
  subscriptionStopped?: boolean;
  cliTooOld?: boolean;
  accountEmail?: string;
}

export interface SwitchAgentBasic {
  id: string;
  name: string;
  accountEmail?: string;
}

export interface SwitchAgentStartOptions {
  agentId: string;
  config: SessionConfig[];
  remembered?: Record<string, string | boolean>;
}

export interface SwitchAgentTarget {
  agentId: string;
  name: string;
  accountLabel: string;
  retryParams: RetrySwitchAgentParams;
  /** Its own sign-in can run it, even when it is set to use the user's model API. */
  official: boolean;
}

export interface SwitchAgentChoices {
  targets: SwitchAgentTarget[];
  backup: BotWorkBackup | null;
}

export interface ResolveSwitchAgentTargetsInput {
  summary?: SessionSummary;
  currentAgentId: string;
  allAgents: ReadonlyArray<SwitchAgentCandidate>;
  liveAgents: ReadonlyArray<SwitchAgentBasic>;
  agentOptions: ReadonlyArray<SwitchAgentStartOptions>;
  providers: HostModelProvider[];
  agentProviders: Record<string, AgentProvidersConfig>;
  language: string;
}

export interface SwitchAgentRetryExecution {
  kind: 'retry';
  target: RetrySwitchAgentParams;
}

export interface SwitchAgentStageExecution {
  kind: 'stage';
  agentId: string;
}

export interface SwitchAgentBlockedExecution {
  kind: 'blocked_legacy_paused_queue';
  agentId: string;
}

export type SwitchAgentExecution =
  | SwitchAgentRetryExecution
  | SwitchAgentStageExecution
  | SwitchAgentBlockedExecution;

export interface ResolvePlainRetryExecutionInput {
  queuePaused?: boolean;
  queuedCount: number;
  hostVersion?: string;
}

export interface PlainRetryExecution {
  kind: 'retry' | 'blocked_legacy_paused_queue';
}

export interface ResolveBackupRetryExecutionInput {
  backup: BotWorkBackup | null;
  language: string;
  queuePaused?: boolean;
  queuedCount: number;
  hostVersion?: string;
}

export interface BackupRetryRunExecution {
  kind: 'retry';
  target: RetrySwitchAgentParams;
}

export interface BackupRetryBlockedExecution {
  kind: 'blocked_legacy_paused_queue';
}

export type BackupRetryExecution = BackupRetryRunExecution | BackupRetryBlockedExecution;

export interface ResolveSwitchAgentExecutionInput {
  source: 'notice_card' | 'limit_card' | 'startup_card';
  selectedAgentId: string;
  choices: SwitchAgentChoices;
  queuePaused?: boolean;
  queuedCount?: number;
  hostVersion?: string;
}

/** First desktop/host release guaranteed to keep paused user queues intact across `sessions.retry`. */
export const MIN_HOST_VERSION_PAUSED_QUEUE_RETRY: string = '0.2.5';

/**
 * Returns true only when the host version is a confirmed stable release guaranteed to preserve
 * paused queues on `sessions.retry` (v0.2.5+, including `+build` metadata). Older releases
 * (e.g. v0.2.0-v0.2.4), any prerelease build (e.g. `0.2.5-beta.1`, `0.2.6-rc.1`, `1.0.0-test`),
 * unversioned dev builds (`0.0.0`), or missing versions return false.
 */
export function hostPreservesPausedQueueOnRetry(hostVersion: string | undefined): boolean {
  const trimmed = (hostVersion ?? '').trim().replace(/^[vV]/, '');
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(trimmed);
  if (match === null) return false;
  const prerelease = match[4];
  if (prerelease !== undefined) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (major > 0) return true;
  if (minor > 2) return true;
  return minor === 2 && patch >= 5;
}

/** True when the thread has queued messages waiting in a paused queue. */
export function hasPausedQueuedMessages(queuePaused: boolean | undefined, queuedCount: number): boolean {
  return queuePaused === true && queuedCount > 0;
}

/**
 * True when sending `sessions.retry` right now would risk an older or unconfirmed host clearing
 * `queuePaused` and auto-dispatching queued messages without the user tapping Resume.
 */
export function isRetryBlockedByLegacyPausedQueue(
  queuePaused: boolean | undefined,
  queuedCount: number,
  hostVersion: string | undefined,
): boolean {
  return hasPausedQueuedMessages(queuePaused, queuedCount) &&
    !hostPreservesPausedQueueOnRetry(hostVersion);
}

/** Resolves plain Retry (from NoticeCard or session menu), blocking only when an older host would drain a paused queue. */
export function resolvePlainRetryExecution(input: ResolvePlainRetryExecutionInput): PlainRetryExecution {
  if (isRetryBlockedByLegacyPausedQueue(input.queuePaused, input.queuedCount, input.hostVersion)) {
    return { kind: 'blocked_legacy_paused_queue' };
  }
  return { kind: 'retry' };
}

/** Resolves quick Retry-with-backup, blocking only when an older host would drain a paused queue. */
export function resolveBackupRetryExecution(
  input: ResolveBackupRetryExecutionInput,
): BackupRetryExecution | null {
  if (input.backup === null) return null;
  if (isRetryBlockedByLegacyPausedQueue(input.queuePaused, input.queuedCount, input.hostVersion)) {
    return { kind: 'blocked_legacy_paused_queue' };
  }
  const target: RetrySwitchAgentParams = {
    agentId: input.backup.agentId,
    options: input.backup.options,
    provider: null,
  };
  if (input.language.length > 0) target.language = input.language;
  return { kind: 'retry', target };
}

const QUOTA_REACHED_RE =
  /\b(?:quota(?:[\s_-]+(?:pool|limit))?|usage[\s_-]+limit)[\s_-]+(?:(?:is|was|has been)\s+)?(?:reached|exhausted|exceeded|depleted)\b/i;
const REACHED_QUOTA_RE =
  /\b(?:reached|hit|exceeded|exhausted|used up)\s+(?:(?:your|the|its|current|plan|model|daily|weekly|monthly)\s+)*(?:quota|usage limit)\b/i;
const THROTTLE_RE =
  /\b(?:rate[\s_-]*limit(?:ed|ing|s|[_-]?exceeded)?|too many requests|per (?:second|minute)|(?:requests?|tokens?)\s*\/\s*(?:sec(?:ond)?|min(?:ute)?)s?|rpm|tpm)\b|rate_limit_|请求(?:过于)?频繁|限流|限速|每(?:秒|分钟)/i;
const RETRY_HINT_RE =
  /\b(?:resource_?exhausted|retry-after|(?:try again|retry)\s+later)\b|稍后(?:再试|重试)/i;
const RETRY_DELAY_PART_RE =
  /(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?)(?![a-z])\s*(?:,\s*)?(?:and\s+)?/giy;

function hasExplicitQuotaError(text: string): boolean {
  return QUOTA_REACHED_RE.test(text) || REACHED_QUOTA_RE.test(text);
}

function retryDelayMs(text: string): number | null {
  const seconds = /\bretry-after:\s*(\d+)\b/i.exec(text);
  if (seconds !== null) return Number(seconds[1]) * 1000;
  const start = /\b(?:try again|retry)\s+(?:in|after)\s+(?=\d)/i.exec(text);
  if (start === null) return null;
  const delay = text.slice(start.index + start[0].length);
  RETRY_DELAY_PART_RE.lastIndex = 0;
  let total: number | null = null;
  let part: RegExpExecArray | null = RETRY_DELAY_PART_RE.exec(delay);
  while (part !== null) {
    const unit = part[2].toLowerCase();
    const scale = unit === 'ms' || unit.startsWith('millisecond')
      ? 1
      : (unit.startsWith('s') ? 1000 : 60_000);
    total = (total ?? 0) + Number(part[1]) * scale;
    part = RETRY_DELAY_PART_RE.exec(delay);
  }
  return total;
}

/**
 * Recognizes short-term rate limits / throttling that must not be treated as exhausted plan quota.
 * Mirrors `isTransientRateLimit` in `src/shared/plan-limits.ts`.
 */
export function isTransientRateLimitText(raw: string | undefined | null): boolean {
  if (raw === undefined || raw === null) return false;
  const text = raw.trim();
  if (text.length === 0) return false;
  if (THROTTLE_RE.test(text)) return true;
  const explicitQuota = hasExplicitQuotaError(text);
  const delay = retryDelayMs(text);
  if (!explicitQuota && (RETRY_HINT_RE.test(text) || delay !== null)) return true;
  const include429 = !explicitQuota || (delay !== null && delay <= 60_000);
  return include429 && /\b429\b/.test(text);
}

/** True when `lastTurn` represents a short-term throttle rather than an exhausted quota window. */
export function isShortRateLimitFailure(lastTurn?: LastTurnInfo): boolean {
  if (lastTurn === undefined) return false;
  if (lastTurn.rateLimited === true) return true;
  return lastTurn.reason === 'failed' && isTransientRateLimitText(lastTurn.error);
}

/** True when `lastTurn` recorded a genuine quota exhaustion window (never a short throttle). */
export function isQuotaTurnLimit(lastTurn?: LastTurnInfo): boolean {
  if (lastTurn === undefined) return false;
  if (lastTurn.reason !== 'limit' || lastTurn.limit === undefined) return false;
  if (lastTurn.rateLimited === true) return false;
  return !isTransientRateLimitText(lastTurn.error);
}

function isRetryableNoticeCause(cause?: string): boolean {
  return cause === NOTICE_CAUSES.TURN_FAILED ||
    cause === NOTICE_CAUSES.PROTOCOL_CONVERSION_FAILED ||
    cause === NOTICE_CAUSES.OUT_OF_CREDIT;
}

function isResumableNoticeCause(cause?: string): boolean {
  return cause === NOTICE_CAUSES.AGENT_STOPPED || cause === NOTICE_CAUSES.UPDATE_RESUME_BLOCKED;
}

export function resolveNoticePresentation(entry: ThreadEntry): NoticePresentation {
  switch (entry.noticeCause) {
    case NOTICE_CAUSES.OUT_OF_CREDIT:
      return { tone: 'warning', icon: 'usage' };
    case NOTICE_CAUSES.UPDATE_RESUME_BLOCKED:
      return { tone: 'warning', icon: 'alert' };
    case NOTICE_CAUSES.UPDATE_RESUMED:
      return { tone: 'info', icon: 'info' };
    case NOTICE_CAUSES.REPORTS_PAUSED:
      return { tone: 'info', icon: 'pause' };
    case NOTICE_CAUSES.AGENT_STOPPED:
      return { tone: 'error', icon: 'alert-circle' };
    default:
      if (entry.severity === 'error') return { tone: 'error', icon: 'alert-circle' };
      if (entry.severity === 'warning') return { tone: 'warning', icon: 'alert' };
      return { tone: 'info', icon: 'info' };
  }
}

export function noticeTitleOf(entry: ThreadEntry, language: string): string {
  const title = wordedText(entry.noticeMessages?.title, entry.noticeTitle ?? '', language).trim();
  if (title.length > 0) return title;
  const raw = (entry.text ?? '').trim();
  if (raw.length === 0) return '';
  const nl = raw.indexOf('\n');
  return nl >= 0 ? raw.slice(0, nl).trim() : raw;
}

export function noticeDescriptionOf(entry: ThreadEntry, language: string): string {
  const description = noticeMessageText(entry.noticeMessages, language) ?? entry.noticeDescription;
  if (description !== undefined) return description.trim();
  const title = (entry.noticeTitle ?? '').trim();
  if (title.length > 0) return '';
  const raw = (entry.text ?? '').trim();
  const nl = raw.indexOf('\n');
  return nl >= 0 ? raw.slice(nl + 1).trim() : '';
}

/** Builds plain-text details copied by "Copy details", excluding raw protocol causes. */
export function formatNoticeCopyText(entry: ThreadEntry, language: string): string {
  const title = noticeTitleOf(entry, language);
  const description = noticeDescriptionOf(entry, language);
  if (title.length > 0 && description.length > 0) return `${title}\n${description}`;
  return title.length > 0 ? title : description;
}

export function hasAnyNoticeAction(actions?: NoticeCardActions): boolean {
  if (actions === undefined) return false;
  return actions.primaryAction !== null ||
    actions.showUsageAction ||
    actions.showCopyDetails ||
    actions.allowAgentSwitch;
}

function findTrailingRetryableNotice(
  entries: ReadonlyArray<ThreadEntry>,
  hasOlder: boolean,
  failedStop: boolean,
  allowUnpromptedBotWork: boolean,
  allowLatePlan: boolean,
): ThreadEntry | null {
  let latePlan = false;
  let candidate: ThreadEntry | null = null;
  for (let i = entries.length - 1; i >= 0; i--) {
    const item = entries[i];
    if (item.kind === 'user') {
      if (item.steered !== true) {
        return candidate;
      }
      continue;
    }
    if (item.kind === 'notice') {
      if (item.dismissed === true) continue;
      if (candidate === null) {
        if (isRetryableNoticeCause(item.noticeCause) ||
          (item.noticeCause === NOTICE_CAUSES.AGENT_STOPPED && failedStop)) {
          if (latePlan && item.noticeCause !== NOTICE_CAUSES.TURN_FAILED) return null;
          candidate = item;
        } else if (isResumableNoticeCause(item.noticeCause)) {
          return null;
        }
      }
      continue;
    }
    if (item.kind === 'git' || item.kind === 'task_delivery') continue;
    if (item.kind === 'plan' && allowLatePlan) {
      latePlan = true;
      continue;
    }
    if (candidate === null) return null;
  }
  return (hasOlder || allowUnpromptedBotWork) ? candidate : null;
}

function findTrailingStartupNotice(
  entries: ReadonlyArray<ThreadEntry>,
  failedStop: boolean,
): ThreadEntry | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const item = entries[i];
    if (item.kind === 'git' || item.kind === 'task_delivery') continue;
    if (item.kind === 'notice') {
      if (item.dismissed === true) continue;
      if (item.severity === 'error' &&
        (!isResumableNoticeCause(item.noticeCause) ||
          (item.noticeCause === NOTICE_CAUSES.AGENT_STOPPED && failedStop))) {
        return item;
      }
      return null;
    }
    return null;
  }
  return null;
}

function findLatestTurnResumableNotice(entries: ReadonlyArray<ThreadEntry>): ThreadEntry | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const item = entries[i];
    if (item.kind === 'user') {
      if (item.steered !== true) return null;
      continue;
    }
    if (item.kind === 'notice') {
      if (item.dismissed === true) continue;
      if (isResumableNoticeCause(item.noticeCause)) return item;
      if (isRetryableNoticeCause(item.noticeCause)) return null;
      continue;
    }
    if (item.kind === 'turn_end') return null;
  }
  return null;
}

/**
 * Resolves the current actionable `bot_work` failure state (notice vs startup),
 * mirroring iOS `ThreadState.botWorkFailure`.
 */
export function resolveBotWorkFailure(
  entries: ReadonlyArray<ThreadEntry>,
  status: SessionStatus | undefined,
  origin: SessionOrigin | undefined,
  summary: SessionSummary | undefined,
  activeAgentId: string | undefined,
  heldOutside: boolean,
  online: boolean,
): BotWorkFailureState | null {
  if (!online || origin !== 'bot_work' || summary === undefined || summary.origin !== 'bot_work') {
    return null;
  }
  if (summary.canRetryBotWorkWithAgent !== true || summary.archivedAt !== undefined || heldOutside) {
    return null;
  }
  if (activeAgentId !== undefined && activeAgentId.length > 0 && summary.agentId !== activeAgentId) {
    return null;
  }
  if (isWorktreeUnreadable(summary.worktree)) return null;
  if (status === 'running' || status === 'awaiting_permission' || status === 'starting') return null;
  if (summary.status === 'running' || summary.status === 'awaiting_permission' || summary.status === 'starting') {
    return null;
  }
  if (summary.lastTurn?.reason === 'cancelled') return null;

  const startup = status === 'failed' || status === 'auth_required';
  let latePlan = false;
  for (let i = entries.length - 1; i >= 0; i--) {
    const item = entries[i];
    if (item.kind === 'git' || item.kind === 'task_delivery') continue;
    if (item.kind === 'plan' && !startup && summary.supportsTargetedRetry === true) {
      latePlan = true;
      continue;
    }
    if (item.kind === 'notice') {
      if (item.dismissed === true) continue;
      if (latePlan && item.noticeCause !== NOTICE_CAUSES.TURN_FAILED) return null;
      if (isRetryableNoticeCause(item.noticeCause)) {
        return { kind: 'notice', entryId: item.id };
      }
      if (item.noticeCause === NOTICE_CAUSES.AGENT_STOPPED) {
        const reason = summary.lastTurn?.reason;
        return reason === 'failed' || reason === 'limit' ? { kind: 'notice', entryId: item.id } : null;
      }
      if (startup && item.severity === 'error') {
        return { kind: 'notice', entryId: item.id };
      }
      continue;
    }
    if (item.kind === 'turn_end' && item.stopReason === 'cancelled') {
      return null;
    }
    return startup ? { kind: 'startup' } : null;
  }
  return startup ? { kind: 'startup' } : null;
}

/**
 * Computes actionable notice affordances by entry id for the current thread snapshot.
 * Aligned with Desktop (`failed-turn.tsx`, `cut-turn.tsx`, `thread.ts`), iOS (`EntryViews.swift`),
 * and Android (`NoticeCardLogic.kt`).
 */
export function resolveNoticeCardActionsMap(input: NoticeCardActionsInput): Record<string, NoticeCardActions> {
  const origin = input.origin ?? input.summary?.origin;
  const archived = input.archived === true || input.summary?.archivedAt !== undefined;
  const worktree: SessionWorktree | undefined = input.summary?.worktree;
  if (!input.online || archived || origin === 'subagent') return {};
  if (isWorktreeUnreadable(worktree)) return {};

  const sameAgent = input.activeAgentId === undefined ||
    input.activeAgentId.length === 0 ||
    input.summary === undefined ||
    input.summary.agentId === input.activeAgentId;
  const heldOutside = input.heldOutside === true;
  const hasPendingSwitch = input.hasPendingSwitch === true;
  const lastTurn = sameAgent ? input.summary?.lastTurn : undefined;

  const canSwitchBotWork = origin === 'bot_work' &&
    input.summary?.canRetryBotWorkWithAgent === true &&
    sameAgent &&
    !heldOutside &&
    lastTurn?.reason !== 'cancelled';
  const failedStop = canSwitchBotWork &&
    (lastTurn?.reason === 'failed' || lastTurn?.reason === 'limit');

  let retryable: ThreadEntry | null = null;
  if (canSwitchBotWork && (input.status === 'auth_required' || input.status === 'failed')) {
    retryable = findTrailingStartupNotice(input.entries, failedStop);
  } else if (input.status === 'ready' || input.status === 'closed') {
    retryable = findTrailingRetryableNotice(input.entries, input.hasOlder, failedStop, canSwitchBotWork,
      input.summary?.supportsTargetedRetry === true);
  } else {
    return {};
  }

  if (retryable !== null) {
    const allowUserSwitch = origin === 'user' &&
      !heldOutside &&
      !hasPendingSwitch &&
      sameAgent &&
      retryable.noticeCause === NOTICE_CAUSES.TURN_FAILED &&
      lastTurn !== undefined &&
      lastTurn.reason === 'failed' &&
      lastTurn.rateLimited !== true &&
      !isTransientRateLimitText(lastTurn.error) &&
      lastTurn.switchAgentNoticeId === retryable.id;
    const out: Record<string, NoticeCardActions> = {};
    out[retryable.id] = {
      primaryAction: retryable.noticeCause === NOTICE_CAUSES.AGENT_STOPPED ? null : 'retry',
      allowAgentSwitch: canSwitchBotWork || allowUserSwitch,
      showUsageAction: retryable.noticeCause === NOTICE_CAUSES.OUT_OF_CREDIT,
      showCopyDetails: true,
    };
    if (input.summary?.supportsTargetedRetry === true && (input.status === 'ready' || input.status === 'closed')) {
      if (!lastTurn || (lastTurn.reason !== 'failed' && lastTurn.reason !== 'limit')) return {};
      const turnId = retryable.retryTurnId ||
        (Number.isSafeInteger(lastTurn.endedAt) ? 'legacy-' + lastTurn.endedAt : '');
      if (!turnId) return {};
      out[retryable.id].failure = { noticeId: retryable.id, turnId };
    }
    return out;
  }

  if (origin === 'user' && (input.status === 'ready' || input.status === 'closed')) {
    const resumable = findLatestTurnResumableNotice(input.entries);
    if (resumable !== null) {
      const out: Record<string, NoticeCardActions> = {};
      out[resumable.id] = {
        primaryAction: 'resume',
        showUsageAction: false,
        showCopyDetails: true,
        allowAgentSwitch: false,
      };
      return out;
    }
  }

  return {};
}

/**
 * Resolves the bar in the composer's place once a session's worktree and branch were removed (#418).
 * Mirrors iOS `WorktreeGoneBar`: when a failed `bot_work` turn still offers Retry on a readable
 * worktree record, explains that Retry runs the request again in a new worktree.
 */
export function resolveWorktreeGoneBarState(
  summary: SessionSummary | undefined,
  noticeActionsById: Record<string, NoticeCardActions>,
  botWorkFailure: BotWorkFailureState | null,
): WorktreeGoneBarState {
  if (summary === undefined || !goneWorktreeHidesComposer(summary)) {
    return { showBar: false, canRetryInNewWorktree: false, canArchive: false };
  }
  const unreadable = isWorktreeUnreadable(summary.worktree);
  let hasActionableBotNotice = false;
  if (!unreadable && summary.origin === 'bot_work') {
    if (botWorkFailure !== null && botWorkFailure.kind === 'notice') {
      hasActionableBotNotice = true;
    } else {
      const keys = Object.keys(noticeActionsById);
      for (let i = 0; i < keys.length; i++) {
        const actions = noticeActionsById[keys[i]];
        if (actions.primaryAction === 'retry' || actions.allowAgentSwitch) {
          hasActionableBotNotice = true;
          break;
        }
      }
    }
  }
  const canArchive = summary.parentId === undefined || summary.parentId.length === 0;
  return {
    showBar: true,
    canRetryInNewWorktree: hasActionableBotNotice,
    canArchive,
  };
}

function seedOptionsForAgent(
  agentId: string,
  agentOptions: ReadonlyArray<SwitchAgentStartOptions>,
): Record<string, string | boolean> {
  let matched: SwitchAgentStartOptions | undefined = undefined;
  for (let i = 0; i < agentOptions.length; i++) {
    if (agentOptions[i].agentId === agentId) {
      matched = agentOptions[i];
      break;
    }
  }
  if (matched === undefined) return {};
  const out: Record<string, string | boolean> = {};
  if (matched.remembered !== undefined) {
    const keys = Object.keys(matched.remembered);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      out[k] = matched.remembered[k];
    }
  }
  for (let i = 0; i < matched.config.length; i++) {
    const opt = matched.config[i];
    if (opt.category === 'model' && out[opt.id] === undefined && typeof opt.value === 'string' && opt.value.length > 0) {
      out[opt.id] = opt.value;
    }
  }
  return out;
}

/**
 * Resolves eligible alternative agents and backup account suggestion for switching from a quota
 * or failure notice card. Mirrors Desktop (`BotWorkRetryActions`), iOS (`botWorkProvider`), and
 * Android (`HostUiState.botWorkRetryChoices`).
 */
export function resolveSwitchAgentTargets(input: ResolveSwitchAgentTargetsInput): SwitchAgentChoices {
  const targets: SwitchAgentTarget[] = [];
  const seen = new Set<string>();
  const hasFullStatus = input.allAgents.length > 0;
  let backup: BotWorkBackup | null = null;
  const suggestion = input.summary?.botWorkBackup;

  if (hasFullStatus) {
    for (let i = 0; i < input.allAgents.length; i++) {
      const agent = input.allAgents[i];
      if (agent.id === input.currentAgentId || seen.has(agent.id)) continue;
      if (agent.registered === false || agent.uninstalled || agent.disabled === true || agent.hidden === true) continue;
      if (agent.cliTooOld === true) continue;
      if (agent.state !== 'ready' && agent.state !== 'available') continue;
      const cfg = input.agentProviders[agent.id];
      const official = !isOfficialDisabledFor(agent.id, cfg) &&
        agent.signIn !== 'required' &&
        agent.credentialExpired !== true &&
        agent.subscriptionStopped !== true;
      const customProvider: SessionProviderView | null = defaultProviderViewFor(agent.id, cfg, input.providers);
      if (!official && customProvider === null) continue;
      seen.add(agent.id);
      const seeded = seedOptionsForAgent(agent.id, input.agentOptions);
      const retryParams: RetrySwitchAgentParams = {
        agentId: agent.id,
        provider: customProvider,
      };
      if (Object.keys(seeded).length > 0) retryParams.options = seeded;
      if (input.language.length > 0) retryParams.language = input.language;
      targets.push({
        agentId: agent.id,
        name: agent.name,
        accountLabel: customProvider !== null ? customProvider.model : (agent.accountEmail ?? ''),
        retryParams,
        official,
      });
      if (suggestion !== undefined && official && agent.id === suggestion.agentId) {
        backup = suggestion;
      }
    }
  } else {
    for (let i = 0; i < input.liveAgents.length; i++) {
      const agent = input.liveAgents[i];
      if (agent.id === input.currentAgentId || seen.has(agent.id)) continue;
      const cfg = input.agentProviders[agent.id];
      const official = !isOfficialDisabledFor(agent.id, cfg);
      const customProvider: SessionProviderView | null = defaultProviderViewFor(agent.id, cfg, input.providers);
      if (!official && customProvider === null) continue;
      seen.add(agent.id);
      const seeded = seedOptionsForAgent(agent.id, input.agentOptions);
      const retryParams: RetrySwitchAgentParams = {
        agentId: agent.id,
        provider: customProvider,
      };
      if (Object.keys(seeded).length > 0) retryParams.options = seeded;
      if (input.language.length > 0) retryParams.language = input.language;
      targets.push({
        agentId: agent.id,
        name: agent.name,
        accountLabel: customProvider !== null ? customProvider.model : (agent.accountEmail ?? ''),
        retryParams,
        official,
      });
      if (suggestion !== undefined && official && agent.id === suggestion.agentId) {
        backup = suggestion;
      }
    }
  }

  return { targets, backup };
}

/**
 * True when the session currently sits on a failed or quota-stopped turn that `sessions.retry`
 * with `switchAgent` can re-run immediately.
 */
export function hasRetryableFailureForSwitch(
  entries: ReadonlyArray<ThreadEntry>,
  hasOlder: boolean,
  status: SessionStatus | undefined,
  origin: SessionOrigin | undefined,
  summary: SessionSummary | undefined,
  activeAgentId: string | undefined,
  heldOutside: boolean,
  online: boolean,
): boolean {
  if (!online || summary === undefined || summary.archivedAt !== undefined || heldOutside) return false;
  if (isWorktreeUnreadable(summary.worktree)) return false;
  const resolvedOrigin = origin ?? summary.origin;
  if (resolvedOrigin === 'subagent') return false;
  if (resolvedOrigin === 'bot_work') {
    return resolveBotWorkFailure(entries, status, resolvedOrigin, summary, activeAgentId, heldOutside, online) !== null;
  }
  if (isQuotaTurnLimit(summary.lastTurn) &&
    (activeAgentId === undefined || activeAgentId.length === 0 || summary.agentId === activeAgentId) &&
    (status === 'ready' || status === 'closed' || status === 'failed' || status === 'auth_required')) {
    return true;
  }
  const actions = resolveNoticeCardActionsMap({
    entries,
    hasOlder,
    status,
    origin: resolvedOrigin,
    online,
    heldOutside,
    summary,
    activeAgentId,
  });
  const keys = Object.keys(actions);
  for (let i = 0; i < keys.length; i++) {
    const item = actions[keys[i]];
    if (item.primaryAction === 'retry' || item.allowAgentSwitch) return true;
  }
  return false;
}

/**
 * Resolves what selecting an alternative agent does:
 * - On a failed turn (`notice_card`, `startup_card`): re-runs it atomically via `sessions.retry` with
 *   `switchAgent`, leaving any paused queued messages paused until the user taps Resume.
 * - On the plan-limit card: stages the switch in the composer for the next message, as the desktop
 *   does. That card has a "Retry with" of its own for going on at once.
 */
export function resolveSwitchAgentExecution(
  input: ResolveSwitchAgentExecutionInput,
): SwitchAgentExecution | null {
  let chosen: SwitchAgentTarget | undefined = undefined;
  for (let i = 0; i < input.choices.targets.length; i++) {
    if (input.choices.targets[i].agentId === input.selectedAgentId) {
      chosen = input.choices.targets[i];
      break;
    }
  }
  if (chosen === undefined) return null;
  if (input.source === 'limit_card') return { kind: 'stage', agentId: chosen.agentId };
  if (isRetryBlockedByLegacyPausedQueue(input.queuePaused, input.queuedCount ?? 0, input.hostVersion)) {
    return { kind: 'blocked_legacy_paused_queue', agentId: chosen.agentId };
  }
  return { kind: 'retry', target: chosen.retryParams };
}
