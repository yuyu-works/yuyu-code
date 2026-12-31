// Whether a session works, waits on what it left running in the background, or has ended, and what
// the app's own notification says when that changes.

import type { SessionPhase, SessionStatus, SessionSummary } from './DomainModels';
import type { NotificationSoundScenario } from './ThemePackage';
import { parseHostMessage, shownLanguage, wordedText } from '../yuyu/HostMessage';

/** What a session left running, as its summary counts it. */
export interface StillRunning {
  commands: number;
  subagents: number;
  monitors: number;
  workflows: number;
  /** Scheduled wake-ups. A recurring one never ends, so they are no task to wait for. */
  scheduled: number;
  /** Background work the host knows of but cannot name or count. */
  unnamed: boolean;
}

export type SessionWorkKind = 'running' | 'background' | 'ended';

export interface SessionWork {
  kind: SessionWorkKind;
  /** The background tasks left; absent when the host cannot count them. */
  tasks?: number;
}

export interface SessionWorkFacts {
  status?: SessionStatus;
  /** The turn is still open, but only waits on background work. */
  holdsTurn: boolean;
  /** The last turn failed or met a limit, so there is no reply. */
  failed: boolean;
  /** Undefined from a host too old to tell, null when nothing is left. */
  still?: StillRunning | null;
}

/** The tasks that end by themselves. */
export function backgroundTaskCount(still: StillRunning): number {
  return Math.max(0, still.commands) + Math.max(0, still.subagents) +
    Math.max(0, still.monitors) + Math.max(0, still.workflows);
}

/** A host that says nothing about background work leaves only the status to go by. */
export function sessionWork(facts: SessionWorkFacts): SessionWork {
  const running = facts.status === 'running' || facts.status === 'starting' || facts.status === 'awaiting_permission';
  if (facts.still === undefined) return { kind: running ? 'running' : 'ended' };
  const holdsTurn = facts.status === 'running' && facts.holdsTurn;
  if (running && !holdsTurn) return { kind: 'running' };
  if (facts.failed) return { kind: 'ended' };
  const count = facts.still === null ? 0 : backgroundTaskCount(facts.still);
  if (count > 0) return { kind: 'background', tasks: count };
  if (!holdsTurn) return { kind: 'ended' };
  if (facts.still !== null && facts.still.unnamed) return { kind: 'background' };
  // With nothing left to wait for the open turn goes on; only a wake-up set for later ends it here.
  return { kind: facts.still !== null && facts.still.scheduled > 0 ? 'ended' : 'running' };
}

/** The phase a list shows for a session that neither asks for something nor failed. */
export function sessionWorkPhase(work: SessionWork): SessionPhase {
  return work.kind === 'ended' ? 'idle' : work.kind;
}

/** Whether a session counts as running. One that only waits on background tasks does not. */
export function isSessionAtWork(session: SessionSummary): boolean {
  if (session.phase === 'background') return false;
  return session.phase === 'running' || session.status === 'starting' || session.status === 'awaiting_permission' ||
    (session.status === 'running' && session.waitsOnBackground !== true);
}

/** Whether a turn is open that can be stopped, also one that only waits on background tasks. */
export function hasOpenTurn(session: SessionSummary): boolean {
  return session.phase === 'running' || (session.phase === 'background' && session.status === 'running');
}

// MARK: - Notification

/**
 * What a change of a session is worth saying:
 * - `replied`: its turn ended and background tasks still run
 * - `finished`, `failed`: its turn ended and nothing is left
 * - `left`: fewer or more tasks are left than its notification says
 * - `allDone`: the last task ended without waking the agent
 * - `resumed`: a task woke the agent
 */
export type TurnNoticeKind = 'replied' | 'finished' | 'failed' | 'left' | 'allDone' | 'resumed';

/** A reply alerts once: these only correct the notification that is still there. */
export function isQuietTurnNotice(kind: TurnNoticeKind): boolean {
  return kind === 'left' || kind === 'allDone' || kind === 'resumed';
}

/** What to say when a session went from `prev` to `next`; null for nothing. */
export function turnNotice(prev: SessionSummary, next: SessionSummary): TurnNoticeKind | null {
  if (hasOpenTurn(prev)) {
    // A turn held open for its tasks has not replied for good yet.
    if (hasOpenTurn(next) || next.phase === 'needs_you') return null;
    if (next.lastTurnReason === 'cancelled' || next.lastTurnReason === 'stopped') return null;
    if (next.phase === 'error') return 'failed';
    // Starting is no turn: one ended only when the last turn is another than before.
    if (prev.status === 'starting' && next.lastTurn?.endedAt === prev.lastTurn?.endedAt) return null;
    if (next.lastTurnReason === 'error') return 'failed';
    return next.phase === 'background' ? 'replied' : 'finished';
  }
  if (prev.phase !== 'background') return null;
  if (next.phase === 'background') {
    return hasOpenTurn(next) ? 'resumed' : next.backgroundTasks !== prev.backgroundTasks ? 'left' : null;
  }
  return next.phase === 'idle' ? 'allDone' : 'resumed';
}

/** "Replied, 2 background tasks still running", as on the desktop and iPhone. */
export function repliedText(tasks: number | undefined, language: 'en' | 'zh-CN'): string {
  const zh = language === 'zh-CN';
  if (tasks === undefined || tasks <= 0) {
    return zh ? '本轮已回复，还在等后台任务' : 'Replied, still waiting on background tasks';
  }
  if (zh) return `本轮已回复，还有 ${tasks} 个后台任务`;
  return tasks === 1 ? 'Replied, 1 background task still running' : `Replied, ${tasks} background tasks still running`;
}

export function workflowEndedText(language: 'en' | 'zh-CN'): string {
  return language === 'zh-CN' ? '工作流已结束' : 'Workflow ended';
}

export function waitingOnBackgroundText(language: 'en' | 'zh-CN'): string {
  return language === 'zh-CN' ? '等待后台任务' : 'Waiting on background tasks';
}

// MARK: - Host Attention Events

export type HostAttentionKind = 'turn-ended' | 'error' | 'permission' | 'routine-ended';

export interface HostAttentionNotice {
  kind: HostAttentionKind;
  sessionId: string;
  title: string;
  body: string;
  soundScenario?: NotificationSoundScenario;
}

// Yuyu Code release carrying the Kettu 0.1.109 host changes.
export const SINCE_KETTU_0_1_109: string = '0.2.18';

/** A workflow that ended, in its computer's words. */
export interface TaskEndedNotice {
  taskId: string;
  title: string;
  body: string;
}

function isNotificationSoundScenario(value: unknown): value is NotificationSoundScenario {
  return value === 'approval' || value === 'turnEnded' || value === 'bot' ||
    value === 'subtask' || value === 'error';
}

/**
 * Parses a live computer `attention` wire event (`{ type: 'attention', attention: { ... } }`)
 * for session-scoped notices (`turn-ended`, `error`, `permission`, `routine-ended`).
 * Returns null for non-session or unrecognized kinds.
 */
export function parseHostAttentionEvent(raw: unknown): HostAttentionNotice | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const event = raw as Record<string, unknown>;
  if (event.type !== 'attention') return null;
  const rawAtt = event.attention;
  if (typeof rawAtt !== 'object' || rawAtt === null || Array.isArray(rawAtt)) return null;
  const att = rawAtt as Record<string, unknown>;
  const kind = att.kind;
  if (kind !== 'turn-ended' && kind !== 'error' && kind !== 'permission' && kind !== 'routine-ended') {
    return null;
  }
  const sessionId = typeof att.sessionId === 'string' ? att.sessionId.trim() : '';
  if (sessionId.length === 0) return null;
  const notice: HostAttentionNotice = {
    kind,
    sessionId,
    title: typeof att.title === 'string' ? att.title : '',
    body: typeof att.body === 'string' ? att.body : '',
  };
  if (isNotificationSoundScenario(att.soundScenario)) {
    notice.soundScenario = att.soundScenario;
  }
  return notice;
}

/**
 * A workflow that ended, from a live `attention` event; null for any other. One that waits for the
 * user is told from the list of what waits.
 */
export function parseTaskEndedEvent(raw: unknown): TaskEndedNotice | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const event = raw as Record<string, unknown>;
  const attention = event.attention;
  if (event.type !== 'attention' || typeof attention !== 'object' || attention === null || Array.isArray(attention)) return null;
  const ended = attention as Record<string, unknown>;
  const taskId = typeof ended.taskId === 'string' ? ended.taskId.trim() : '';
  if (ended.kind !== 'task-ended' || !taskId) return null;
  return {
    taskId,
    title: wordedText(parseHostMessage(ended.titleTemplate), typeof ended.title === 'string' ? ended.title : '', shownLanguage()),
    body: wordedText(parseHostMessage(ended.bodyTemplate), typeof ended.body === 'string' ? ended.body : '', shownLanguage()),
  };
}

/**
 * An observed event confirms support even on older computers. Other older hosts (or those
 * whose version is not yet known and have never sent an `attention` event) fall back to
 * deriving turn completion alerts from session list transitions.
 */
// Live `attention` wire events shipped in desktop 0.2.14.
const SINCE_ATTENTION_EVENTS: string = '0.2.14';

export function hostSupportsAttentionEvents(
  hostVersion?: string,
  sawAttentionEvent: boolean = false,
): boolean {
  if (sawAttentionEvent) return true;
  if (hostVersion === undefined) return false;
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[0-9A-Za-z.-]+)?$/i.exec(hostVersion.trim());
  if (!match) return false;
  const minimum = SINCE_ATTENTION_EVENTS.split('.');
  for (let i = 0; i < minimum.length; i++) {
    const part = Number(match[i + 1]);
    if (part !== Number(minimum[i])) return part > Number(minimum[i]);
  }
  return true;
}
