import type { SessionSummary } from './DomainModels';
import type { HomeChild, HomeNode } from './HomeTree';
import { stepSessionHost } from './WorkflowModels';
import type { StepState, TaskStepSummary } from './WorkflowModels';

export type OverviewSide = 'overview' | 'inbox';
export type OverviewKind = 'all' | 'workflow' | 'session' | 'bot' | 'routine';
export type OverviewBucket = 0 | 1 | 2 | 3 | 4;

interface OverviewBucketValues {
  waiting: OverviewBucket;
  stopped: OverviewBucket;
  running: OverviewBucket;
  doneUnread: OverviewBucket;
  idle: OverviewBucket;
}

export const OverviewBucket: OverviewBucketValues = { waiting: 0, stopped: 1, running: 2, doneUnread: 3, idle: 4 };

export interface OverviewWorkOrder {
  id: string;
  bucket: OverviewBucket;
  updatedAt: number;
}

export function compareOverviewWork(a: OverviewWorkOrder, b: OverviewWorkOrder): number {
  return a.bucket - b.bucket || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
}

export interface OverviewBatchFailure {
  id: string;
  title: string;
  reason: string;
}

export interface OverviewBatchSummary {
  succeeded: number;
  failures: OverviewBatchFailure[];
}

export class OverviewAwayTracker {
  backgroundedAt?: number;
  awaySinceMs?: number;
  awayDurationMs?: number;
  dismissedBatchKey?: string;

  didLeaveForeground(nowMs: number): void {
    if (this.backgroundedAt === undefined) this.backgroundedAt = nowMs;
  }

  didBecomeActive(nowMs: number, thresholdMs: number = 15 * 60 * 1000): void {
    const left = this.backgroundedAt;
    if (left === undefined) return;
    this.backgroundedAt = undefined;
    if (nowMs - left < thresholdMs) return;
    this.awaySinceMs = left;
    this.awayDurationMs = nowMs - left;
  }

  activeBatchKey(waitingIds: string[], summaryIds: string[]): string | undefined {
    if (this.awayDurationMs === undefined || waitingIds.length + summaryIds.length === 0) return undefined;
    const key = waitingIds.slice().sort().concat(['|'], summaryIds.slice().sort()).join(',');
    return key === this.dismissedBatchKey ? undefined : key;
  }

  dismiss(batchKey: string): void {
    this.dismissedBatchKey = batchKey;
    this.awaySinceMs = undefined;
    this.awayDurationMs = undefined;
  }
}

export interface ResumeSessionParams {
  sessionId: string;
}

interface ResumeSessionResult {
  resumed?: boolean;
}

/** Leave transport errors intact so only a missing method can trigger the old-host fallback. */
export async function resumeInterruptedSession(
  sessionId: string, send: (method: string, params: ResumeSessionParams) => Promise<Object | null>,
): Promise<boolean> {
  const result = await send('sessions.resumeInterrupted', { sessionId }) as ResumeSessionResult | null;
  return result?.resumed === true;
}

export interface FollowTaskWaitingRow {
  hostId: string;
  itemId: string;
  isTask: boolean;
  waits: boolean;
  line: string;
  ask?: string;
  steps?: StepState[];
}

export interface FollowTaskState {
  phase: 'working' | 'needs_you' | 'resting';
  line?: string;
  count: number;
  since?: number;
  steps: StepState[];
}

export function followTaskState(
  node: HomeNode, waiting: FollowTaskWaitingRow[],
  waitingLine: (name: string) => string = (name: string): string => name + ' is waiting for you',
): FollowTaskState | undefined {
  const task = node.task;
  if (!task) return undefined;
  const steps = task.steps.map((step: TaskStepSummary): StepState => step.state);
  if (node.needsYou) {
    let row = waiting.find((r: FollowTaskWaitingRow): boolean =>
      r.waits && r.isTask && r.hostId === node.hostId && r.itemId === task.id);
    if (!row && !node.ownWaits) {
      const skipSteps = task.status === 'cancelled';
      const waits = (s: SessionSummary): boolean => s.phase === 'needs_you' || s.pendingRequestCount > 0;
      for (let i = 0; i < node.children.length && !row; i++) {
        const child = node.children[i];
        if ((skipSteps && child.kind === 'step') || !child.waits) continue;
        const candidates: SessionSummary[] = [];
        if (child.session && waits(child.session)) candidates.push(child.session);
        for (let j = 0; j < child.subagents.length; j++) {
          if (waits(child.subagents[j])) candidates.push(child.subagents[j]);
        }
        for (let j = 0; j < candidates.length && !row; j++) {
          const asking = candidates[j];
          const stepHost = asking.hostId || stepSessionHost(node.hostId, asking.id);
          row = waiting.find((r: FollowTaskWaitingRow): boolean => r.waits && !r.isTask &&
            r.hostId === stepHost && (r.itemId === asking.id || r.hostId + '/' + r.itemId === asking.id));
        }
        if (!row && child.sessionId) {
          const stepHost = child.session?.hostId || stepSessionHost(node.hostId, child.sessionId);
          row = waiting.find((r: FollowTaskWaitingRow): boolean => r.waits && !r.isTask &&
            r.hostId === stepHost && (r.itemId === child.sessionId || r.hostId + '/' + r.itemId === child.sessionId));
        }
      }
    }
    const step = task.steps.find((s: TaskStepSummary): boolean => s.state === 'needs_you');
    const line = row?.ask ?? row?.line ?? (step ? waitingLine(step.displayName ?? step.name) : undefined);
    return { phase: 'needs_you', line, count: Math.max(1, node.requests), steps: row?.steps ?? steps };
  }
  if (node.running) {
    const step = task.steps.find((s: TaskStepSummary): boolean => s.state === 'running');
    return {
      phase: 'working', line: step?.displayName ?? step?.name, count: 1,
      since: step?.roundStartedAt ?? step?.startedAt ?? task.updatedAt, steps,
    };
  }
  return { phase: 'resting', count: 0, steps };
}

function cleanOverviewText(line: string): string {
  return line.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|__|~~|\x60/g, '').trim();
}

export function overviewDocumentExcerpt(
  markdown: string, title?: string, maxCharacters: number = 260,
): string | undefined {
  const text = markdown.replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, '');
  let fenced = false;
  let skipped = false;
  const paragraphs: string[] = [];
  const lines: string[] = [];
  const flush = (): void => {
    const paragraph = lines.join(' ').trim();
    if (paragraph) paragraphs.push(paragraph);
    lines.length = 0;
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (/^\x60{3}/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    if (!line) {
      flush();
      if (paragraphs.length >= 2) break;
      continue;
    }
    if (line.startsWith('#')) {
      if (paragraphs.length || lines.length) break;
      const heading = line.replace(/^#+/, '').trim();
      if (!skipped) {
        skipped = true;
        if (!title || heading.toLowerCase() === title.trim().toLowerCase()) continue;
      }
      if (heading) lines.push(cleanOverviewText(heading));
      continue;
    }
    if (/^[-_*|: ]+$/.test(line)) continue;
    const content = line.replace(/^> /, '');
    if (/^[-*] /.test(content)) {
      flush();
      paragraphs.push('• ' + cleanOverviewText(content.slice(2)));
      if (paragraphs.length >= 3) break;
    } else {
      lines.push(cleanOverviewText(content));
    }
  }
  flush();
  const result = paragraphs.join('\n').trim();
  if (!result) return undefined;
  const chars = Array.from(result);
  return chars.length <= maxCharacters ? result : chars.slice(0, maxCharacters).join('').trim() + '…';
}

export interface DeferredWorkflowAnswer {
  key: string;
  hostId: string;
  taskId: string;
  roundId: string;
  title: string;
  actionLabel: string;
  waitingMessage?: string;
  holdMs?: number;
  send: () => Promise<void>;
  onSuccess?: () => void;
  onFailure?: (reason: string) => void;
  onUndo?: () => void;
}

export interface DeferredWorkflowFailure {
  id: string;
  hostId: string;
  taskId: string;
  roundId: string;
  title: string;
  actionLabel: string;
  reason: string;
}

interface HeldAnswer {
  phase: 'waiting' | 'sending';
  request: DeferredWorkflowAnswer;
  timer?: number;
  sending?: Promise<void>;
}

/** The hold belongs to the host, task and round. A flush joins an in-flight send. */
export class DeferredWorkflowAnswerCoordinator {
  readonly pending: Map<string, HeldAnswer> = new Map<string, HeldAnswer>();
  isForeground: boolean = true;
  onForegroundFailure?: (failure: DeferredWorkflowFailure) => void;
  private failures: DeferredWorkflowFailure[] = [];

  schedule(request: DeferredWorkflowAnswer): void {
    const previous = this.pending.get(request.key);
    if (previous?.phase === 'sending') return;
    if (previous?.timer !== undefined) clearTimeout(previous.timer);
    const entry: HeldAnswer = { phase: 'waiting', request };
    this.pending.set(request.key, entry);
    entry.timer = setTimeout((): void => {
      if (this.pending.get(request.key) === entry) void this.commit(entry);
    }, request.holdMs ?? 5000);
  }

  undo(key: string): boolean {
    const entry = this.pending.get(key);
    if (entry?.phase !== 'waiting') return false;
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    this.pending.delete(key);
    entry.request.onUndo?.();
    return true;
  }

  async flush(hostId?: string): Promise<void> {
    const sends: Promise<void>[] = [];
    this.pending.forEach((entry: HeldAnswer): void => {
      if (hostId === undefined || entry.request.hostId === hostId) sends.push(this.commit(entry));
    });
    await Promise.all(sends);
  }

  flushAll(): Promise<void> {
    return this.flush();
  }

  consumeDeferredFailures(): DeferredWorkflowFailure[] {
    const list = this.failures;
    this.failures = [];
    return list;
  }

  private commit(entry: HeldAnswer): Promise<void> {
    if (entry.sending) return entry.sending;
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    entry.phase = 'sending';
    // Set the promise before calling the transport, which may itself trigger another flush.
    entry.sending = Promise.resolve().then((): Promise<void> => this.send(entry));
    return entry.sending;
  }

  private async send(entry: HeldAnswer): Promise<void> {
    const request = entry.request;
    try {
      await request.send();
    } catch (error) {
      this.pending.delete(request.key);
      const reason = error instanceof Error ? error.message : String(error);
      const failure: DeferredWorkflowFailure = {
        id: request.key, hostId: request.hostId, taskId: request.taskId, roundId: request.roundId,
        title: request.title, actionLabel: request.actionLabel, reason,
      };
      if (this.isForeground && this.onForegroundFailure) {
        this.onForegroundFailure(failure);
      } else {
        this.failures = this.failures.filter((f: DeferredWorkflowFailure): boolean => f.id !== failure.id);
        this.failures.push(failure);
      }
      request.onUndo?.();
      request.onFailure?.(reason);
      return;
    }
    this.pending.delete(request.key);
    request.onSuccess?.();
  }
}
