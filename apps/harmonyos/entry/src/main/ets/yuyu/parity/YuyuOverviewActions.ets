import { currentWorkflowStep, effectiveSessionPinScope, rawSessionIdOf, resumeInterruptedSession, SECOND_TAP_MS, workflowNoteSession } from '@yuyu/kit';
import type { OverviewBatchFailure, OverviewBatchSummary, PinScope, ResumeSessionParams, SessionSummary } from '@yuyu/kit';
import type { PinTarget } from '../../components/PinPlaceSheet';
import type { AppStore } from '../../state/AppStore';
import { HostCallError } from '../../state/HostSessions';
import { sentMessage } from '../../state/PendingSend';
import { workflowNoteId } from '../../state/WorkflowNote';
import type { WorkflowNote } from '../../state/WorkflowNote';
import type { AppLanguage } from '../../theme/Strings';
import { archiveHost, showArchiveUndo } from './YuyuArchiveUndo';
import type { OverviewWorkItem } from './YuyuOverviewStore';
import { overviewCount, overviewWords } from './YuyuOverviewText';

export type OverviewAction = 'archive' | 'stop' | 'remove' | 'read' | 'rename' | 'resume';

interface SessionParams {
  sessionId: string;
}

interface QueueText {
  type: string;
  text: string;
}

interface QueueParams extends SessionParams {
  content: QueueText[];
  requestId: string;
}

// A session's Overview reply has its own text-only draft. It must never consume attachments
// or text that the user left in the main composer. Use the same durable receipt as task notes.
function noteKey(item: OverviewWorkItem): string {
  return item.task?.id ?? 'overview/session/' + rawSessionIdOf(item.session?.id ?? '');
}

export function overviewNote(store: AppStore, item: OverviewWorkItem): WorkflowNote {
  return store.workflowNote(item.hostId, noteKey(item));
}

export function overviewRetryId(note: WorkflowNote, item: OverviewWorkItem): string {
  const send = note.unanswered();
  if (!send || note.isSending() || send.message !== sentMessage(note.text())) return '';
  const scope = item.task ? workflowNoteSession(item.task) ?? item.task.id : rawSessionIdOf(item.session?.id ?? '');
  return scope && send.scope === scope && send.options === '' ? send.requestId : '';
}

export function overviewPinTarget(item: OverviewWorkItem): PinTarget {
  const session = item.session;
  const row = item.task ?? session;
  return {
    kind: item.task ? 'task' : 'session', hostId: item.hostId, hostName: item.hostName,
    title: item.title, sessionId: session?.id, taskId: item.task?.id, projectPath: item.projectPath || null,
    isScratch: !item.projectPath, currentScope: session?.pinned === false ? null :
      effectiveSessionPinScope(row?.pinnedAt, row?.pinScope), outOfView: true,
  };
}

function sameSession(before: SessionSummary, after: SessionSummary): boolean {
  return before.id === after.id && before.hostId === after.hostId && before.createdAt === after.createdAt &&
    before.origin === after.origin && before.bot?.role === after.bot?.role && before.bot?.botId === after.bot?.botId &&
    before.bot?.requestId === after.bot?.requestId && before.bot?.homeHostId === after.bot?.homeHostId;
}

export function overviewRevision(item: OverviewWorkItem): string {
  const s = item.session;
  const t = item.task;
  return JSON.stringify([item.id, item.online, item.title, item.projectPath, item.bucket, item.updatedAt,
    item.unread, s?.createdAt, s?.startedAt, s?.pinned, s?.pinnedAt, s?.pinScope, s?.interrupted, s?.bot, t?.createdAt,
    t?.status, t?.pinnedAt, t?.pinScope, item.routine?.createdAt, item.routine?.activeRun?.id, item.request?.id,
    item.botHostId, item.botId, item.botCreatedAt, item.dispatch?.id, item.dispatch?.status, item.canStop, item.canArchive,
    item.handOff?.id, item.children.map(child => [child.id, child.createdAt, child.updatedAt])]);
}

// Capture the row and the connection before displaying a confirmation. A later run of the
// same routine, a different assignment or a re-paired computer is a different target.
export class OverviewSelection {
  readonly item: OverviewWorkItem;
  private readonly store: AppStore;
  private readonly paired: () => boolean;
  private readonly revision: string;
  private readonly sameTask?: () => boolean;
  private pin: PinScope | null = null;
  private receipt?: () => boolean;

  constructor(store: AppStore, item: OverviewWorkItem) {
    this.store = store;
    this.item = item;
    const worker = archiveHost(store, item.hostId);
    const home = item.botHostId;
    const pairing = home ? store.hostPairingKey(home) : '';
    this.paired = (): boolean => {
      if (!worker()) return false;
      if (!item.session?.bot) return true;
      const id = store.resolveBotHomeHost(item.hostId, item.session.bot);
      if (!home) return !store.hasPairedHost(id);
      return id === home && store.hasPairedHost(home) && store.hostPairingKey(home) === pairing &&
        store.botById(home, item.session.bot.botId)?.createdAt === item.botCreatedAt;
    };
    this.revision = overviewRevision(item);
    if (item.task) this.sameTask = store.taskWriteGuard(item.hostId, item.task.id, item.task);
  }

  matches(live: OverviewWorkItem | undefined): boolean {
    return !!live && this.revision === overviewRevision(live) && this.current();
  }

  current(): boolean {
    const item = this.item;
    if (!item.online || !this.paired()) return false;
    if (item.task) {
      const task = this.store.tasks.find(t => t.hostId === item.hostId && t.id === item.task?.id);
      return this.sameTask?.() === true && task?.updatedAt === item.task.updatedAt && task?.status === item.task.status;
    }
    if (item.session) {
      const s = this.store.findSession(item.session.id);
      return !!s && sameSession(item.session, s) && s.archivedAt === undefined && s.updatedAt === item.session.updatedAt &&
        s.projectPath === item.session.projectPath && s.scratch === item.session.scratch && s.pinned === item.session.pinned &&
        s.pinnedAt === item.session.pinnedAt && s.pinScope === item.session.pinScope && s.startedAt === item.session.startedAt &&
        s.phase === item.session.phase && s.status === item.session.status && s.interrupted === item.session.interrupted;
    }
    if (item.routine) {
      const r = this.store.routineFor(item.hostId, item.routine.id);
      return !!r && r.createdAt === item.routine.createdAt && r.updatedAt === item.routine.updatedAt &&
        r.activeRun?.id === item.routine.activeRun?.id && r.activeRun?.status === item.routine.activeRun?.status;
    }
    return false;
  }

  private async archive(): Promise<boolean> {
    const item = this.item;
    if (!item.canArchive) return false;
    if (item.task) {
      const pin = await this.store.archiveTaskClearingPin(item.hostId, item.task.id,
        (same: () => boolean): void => { this.receipt = same; });
      if (pin === undefined) return false;
      this.pin = pin;
      return true;
    }
    const s = item.session;
    if (!s) return false;
    this.pin = overviewPinTarget(item).currentScope;
    if (!await this.store.archiveSession(s.id, true, () => this.current())) return false;
    const store = this.store;
    const archived = store.findSession(s.id)?.archivedAt;
    this.receipt = (): boolean => {
      const row = store.findSession(s.id);
      return !row || (sameSession(s, row) && (archived === undefined || row.archivedAt === archived));
    };
    return true;
  }

  restorable(): boolean {
    return this.paired() && this.receipt?.() === true;
  }

  async restore(): Promise<boolean> {
    if (!this.restorable()) return false;
    const item = this.item;
    if (item.task) return this.store.unarchiveTaskRestoringPin(item.hostId, item.task.id, this.pin);
    if (!item.session) return false;
    const session = item.session;
    return this.store.unarchiveSessionRestoringPin(session.id, this.pin, (): boolean => {
      const live = this.store.findSession(session.id);
      return this.paired() && (!live || sameSession(session, live));
    });
  }

  private async stop(): Promise<boolean> {
    const item = this.item;
    if (!item.canStop) return false;
    if (item.session) {
      return (await this.store.sessionActionResult(item.session.id, 'cancel', () => this.current())).ok;
    }
    if (item.task) {
      await this.store.cancelTask(item.hostId, item.task.id, () => this.current());
      return true;
    }
    if (item.routine?.activeRun) {
      await this.store.cancelRoutineRun(item.hostId, item.routine.activeRun.id, () => this.current());
      return true;
    }
    return false;
  }

  async sendNote(retryId: string = ''): Promise<boolean> {
    const item = this.item;
    const store = this.store;
    const note = overviewNote(store, item);
    if (!this.current() || note.isSending()) return false;
    if (retryId ? overviewRetryId(note, item) !== retryId : !!note.unanswered()) return false;
    if (item.task) {
      const task = item.task;
      const step = currentWorkflowStep(task);
      const target = workflowNoteSession(task);
      return !!await store.sendWorkflowNote(item.hostId, task.id, target ?? '', (): boolean => {
        const live = store.tasks.find(t => t.hostId === item.hostId && t.id === task.id);
        if (!this.paired() || !this.sameTask?.() || !live || live.status !== 'running') return false;
        const now = currentWorkflowStep(live);
        return now?.id === step?.id && now?.rounds === step?.rounds && workflowNoteSession(live) === target;
      });
    }
    if (!item.session || !store.prepareDraftSend(workflowNoteId(item.hostId, noteKey(item), store.workflowOwner()))) return false;
    const raw = rawSessionIdOf(item.session.id);
    const result = await note.send(async (): Promise<string> => raw, async (words: string, requestId: string): Promise<void> => {
      const params: QueueParams = { sessionId: raw, content: [{ type: 'text', text: words }], requestId };
      await store.requestHost(item.hostId, 'sessions.queue', params, undefined, () => this.current(), 'noReplay');
    });
    return !!result;
  }

  private async resume(language: AppLanguage): Promise<boolean> {
    const item = this.item;
    if (!item.canResume || !item.session) return false;
    if (item.session.interrupted) {
      try {
        return await resumeInterruptedSession(rawSessionIdOf(item.session.id),
          (method: string, params: ResumeSessionParams) =>
            this.store.requestHost(item.hostId, method, params, undefined, () => this.current(), 'noReplay'));
      } catch (error) {
        if (!(error instanceof HostCallError) || (error.code !== 'unknown_method' && error.code !== 'method_not_found')) throw error as Error;
      }
    }
    // Keep a pending Continue separate from an unsent user reply.
    const note = overviewNote(this.store, item);
    if (!this.current() || note.text() || note.unanswered() || note.isSending()) return false;
    note.write(overviewWords(language).continue);
    return this.sendNote();
  }

  async perform(action: OverviewAction, language: AppLanguage, title: string): Promise<boolean> {
    const item = this.item;
    if (!this.current()) return false;
    if (action === 'archive') return this.archive();
    if (action === 'stop') return this.stop();
    if (action === 'resume') return this.resume(language);
    if (item.task) {
      if (action === 'remove') return this.store.deleteTask(item.hostId, item.task.id, () => this.current());
      if (action === 'read') return this.store.updateTask(item.hostId, item.task.id, { unread: !item.task.unread });
      if (title.trim()) return this.store.updateTask(item.hostId, item.task.id, { title: title.trim() });
    } else if (item.session) {
      if (action === 'remove') return this.store.deleteSession(item.session.id, () => this.current());
      if (action === 'read') return this.store.markSessionUnread(item.session.id, !item.unread);
      if (title.trim()) return this.store.renameSession(item.session.id, title.trim());
    }
    return false;
  }
}

// In-flight writes remain claimed even when the list is replaced by another page.
const claimed = new Set<string>();
const lastTap = new Map<string, number>();

export function claimOverviewAction(id: string): boolean {
  const now = Date.now();
  lastTap.forEach((at, key) => { if (now - at >= SECOND_TAP_MS) lastTap.delete(key); });
  if (lastTap.has(id) || claimed.has(id)) return false;
  lastTap.set(id, now);
  claimed.add(id);
  return true;
}

export function releaseOverviewAction(id: string): void {
  claimed.delete(id);
}

export async function runOverviewBatch(store: AppStore, targets: OverviewSelection[], action: OverviewAction,
  language: AppLanguage, title: string = '', live?: Map<string, OverviewWorkItem>): Promise<OverviewBatchSummary> {
  const w = overviewWords(language);
  const successes: OverviewSelection[] = [];
  const failures: OverviewBatchFailure[] = [];
  await Promise.all(targets.map(async (target: OverviewSelection): Promise<void> => {
    const item = target.item;
    let ok = false;
    const changed = !!live && !target.matches(live.get(item.id));
    if (!changed && claimOverviewAction(item.id)) {
      try {
        ok = await target.perform(action, language, title);
      } catch {
        ok = false;
      } finally {
        releaseOverviewAction(item.id);
      }
    }
    if (ok) successes.push(target);
    else failures.push({ id: item.id, title: item.hostName + ' · ' + item.title,
      reason: !store.isHostConnected(item.hostId) ? w.offline : !changed && target.current() ? w.failed : w.changed });
  }));
  const count = successes.length;
  const message = action === 'archive' ? overviewCount(w.archived, count) :
    action === 'stop' ? overviewCount(w.stoppedCount, count) : w.updated;
  if (count && action === 'archive') {
    const partial = failures.length ? ' · ' + overviewCount(w.failedCount, failures.length) : '';
    showArchiveUndo(store, message + partial, w.undo, 'undo', () => successes.some(s => s.restorable()),
      async (): Promise<void> => {
        let restored = 0;
        for (const target of successes) {
          try {
            if (await target.restore()) restored++;
          } catch {
            // An unreachable computer does not prevent restoring the remaining receipts.
          }
        }
        const failed = count - restored;
        store.showToast(overviewCount(w.restored, restored) + (failed ? ' · ' + overviewCount(w.failedCount, failed) : ''));
      });
  } else if (count) store.showToast(message);
  return { succeeded: count, failures };
}
