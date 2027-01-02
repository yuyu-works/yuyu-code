// The questions about removing a worktree: a session's, the one a Bot's work was done in, and
// those an ended task kept. All three open WorktreeRemovalSheet.

import type {
  AnswerCheck, BotDelivery, BotDeliveryStep, SessionSummary, TaskKeptWorktree, WorktreeHold, WorktreeInspection,
  WorktreeKeptRepository, WorktreeRemoved,
} from '@yuyu/kit';
import { worktreeDiscardAsks, WorktreeRemoval, worktreeRemoveChoice } from '@yuyu/kit';
import type { AppLanguage } from '../theme/Strings';
import { fillWords, worktreeHoldWords, worktreeStrings } from '../theme/WorktreeStrings';
import { taskWorktreeOutcomeLines } from '../yuyu/YuyuWorktreeText';
import type { AppStore } from './AppStore';

/** What a question about removing a worktree is about, and what its answer does. */
export class WorktreeQuestion {
  title: string = '';
  /** What else the answer does, or what it leaves; empty when the facts say it all. */
  note: string = '';
  path: string = '';
  branch: string = '';
  base: string = '';
  /** The worktree's own branch goes too, whatever it holds. */
  dropsBranch: boolean = false;
  /** The button's words; empty for those that name what is removed. */
  confirm: string = '';
  /** The computer the worktree is on. */
  hostId: string = '';
  /** The Bot work a discard is about, whose question goes away once it is settled elsewhere. */
  requestHostId: string = '';
  requestId: string = '';
  /** True while creating a branch for loose commits inside the sheet. */
  creatingBranch: boolean = false;
  /** Once, after it was removed and the sheet is done; `text` is empty when the sheet said it all. */
  onRemoved: (text: string) => void = () => {};
  readonly removal: WorktreeRemoval;

  constructor(removal: WorktreeRemoval) {
    this.removal = removal;
  }
}

/** The Bot work a delivery is of. */
export interface DeliveryWork {
  /** The Bot's computer. */
  hostId: string;
  requestId: string;
  /** The computer the work is on; absent when it is the Bot's own. */
  targetHostId?: string | null;
  sessionId?: string;
  branch?: string;
  summary: string;
}

/** The delivery has its answer, so a question about it has nothing left to ask. */
export function deliverySettled(delivery: BotDelivery | undefined): boolean {
  return delivery !== undefined && (delivery.cleanedAt !== undefined || delivery.choice === 'discard' ||
    delivery.steps.some((step: BotDeliveryStep): boolean => step.kind === 'merge' && step.state === 'done'));
}

/** The session menu's Remove worktree. The conversation stays either way. */
export function sessionWorktreeQuestion(store: AppStore, sessionId: string, summary: SessionSummary,
  language: AppLanguage): WorktreeQuestion {
  const copy = worktreeStrings(language);
  const hostId = summary.hostId;
  const path = summary.worktree?.path ?? '';
  const branch = summary.worktree?.branch ?? '';
  const title = summary.title;
  const question = new WorktreeQuestion(new WorktreeRemoval(
    (): Promise<WorktreeInspection> => store.inspectWorktree(sessionId),
    async (shown: WorktreeInspection): Promise<WorktreeRemoved> => {
      const deleteBranch = worktreeRemoveChoice(shown) === 'branch';
      const next = await store.removeWorktree(sessionId, deleteBranch, shown);
      const kept = next?.worktree?.kept ?? [];
      const state = next?.worktree?.state;
      if (kept.length === 0 && (state === 'removed' || state === 'gone')) {
        const working = shown.others.map((id: string): string => `${hostId}/${id}`).concat(sessionId);
        await store.endWorktreeTerminals(hostId, path, working);
      }
      let text = fillWords(copy.removedOnly, 'title', title);
      if (kept.length > 0) text = fillWords(copy.partKept, 'branch', branch);
      else if (state === 'gone') text = fillWords(copy.removedBoth, 'branch', branch);
      else if (deleteBranch) text = fillWords(copy.removedKeptBranch, 'branch', branch);
      const removed: WorktreeRemoved = {
        text, kept: kept.map((entry: WorktreeKeptRepository): string => entry.reason),
        saved: next?.worktree?.saved ?? [],
      };
      return removed;
    }));
  question.title = fillWords(copy.sessionTitle, 'title', title);
  question.note = copy.sessionNote;
  question.path = path;
  question.branch = branch;
  question.base = summary.worktree?.base ?? '';
  question.hostId = hostId;
  return question;
}

/** A worktree the ended task left on disk. */
export function taskWorktreeQuestion(store: AppStore, hostId: string, taskId: string, kept: TaskKeptWorktree,
  base: string, language: AppLanguage): WorktreeQuestion {
  const copy = worktreeStrings(language);
  const question = new WorktreeQuestion(new WorktreeRemoval(
    (): Promise<WorktreeInspection> => store.inspectTaskWorktree(hostId, taskId, kept.lane),
    async (shown: WorktreeInspection): Promise<WorktreeRemoved> => {
      const result = await store.removeTaskWorktree(hostId, taskId, kept.lane, shown);
      if (result.kept.length === 0) await store.endWorktreeTerminals(hostId, kept.path, []);
      const removed: WorktreeRemoved = {
        text: result.kept.length === 0
          ? fillWords(copy.removedOnly, 'title', kept.branch) : fillWords(copy.partKept, 'branch', kept.branch),
        kept: taskWorktreeOutcomeLines(
          result.kept,
          (items: WorktreeHold[]): string[] => worktreeHoldWords(items, language),
          result.removedPaths,
          result.notices,
          language,
        ),
        saved: result.saved,
      };
      return removed;
    }));
  question.title = fillWords(copy.taskTitle, 'branch', kept.branch);
  question.path = kept.path;
  question.base = base;
  question.hostId = hostId;
  return question;
}

/**
 * The question before a discard of a Bot's work that would lose something. Undefined when it would
 * lose nothing, when the worktree cannot be read, and from an older host, which cannot say: the
 * discard then goes out without it, and the host keeps a worktree that holds work.
 */
export async function discardQuestion(store: AppStore, work: DeliveryWork,
  language: AppLanguage, check?: AnswerCheck): Promise<WorktreeQuestion | undefined> {
  const targetHostId = work.targetHostId !== undefined && work.targetHostId !== null && work.targetHostId.length > 0
    ? work.targetHostId : work.hostId;
  if (work.sessionId === undefined || work.sessionId.length === 0 || !store.isHostConnected(targetHostId)) {
    return undefined;
  }
  const session = `${targetHostId}/${work.sessionId}`;
  let inspected: WorktreeInspection;
  try {
    inspected = await store.inspectWorktree(session);
  } catch {
    return undefined;
  }
  if (!worktreeDiscardAsks(inspected)) return undefined;
  const copy = worktreeStrings(language);
  const worktree = store.findSession(session)?.worktree;
  const question = new WorktreeQuestion(new WorktreeRemoval(
    (): Promise<WorktreeInspection> => store.inspectWorktree(session),
    async (shown: WorktreeInspection): Promise<WorktreeRemoved> => {
      const request = await store.botDeliveryAction(work.hostId, work.requestId, 'discard', shown, check);
      const cleaned = request.delivery?.cleanedAt !== undefined;
      const removed: WorktreeRemoved = {
        text: cleaned ? copy.discardedCleaned : copy.discardedKept,
        kept: [],
        // The answer is about the request; where the commits went is on its session.
        saved: cleaned ? await store.savedWorktreeCommits(session) : [],
      };
      return removed;
    }, inspected, true));
  question.title = fillWords(copy.discardTitle, 'title', work.summary);
  question.note = copy.discardNote;
  question.path = worktree?.path ?? '';
  question.branch = worktree?.branch ?? work.branch ?? '';
  question.base = worktree?.base ?? '';
  question.dropsBranch = true;
  question.confirm = copy.discard;
  question.hostId = targetHostId;
  question.requestHostId = work.hostId;
  question.requestId = work.requestId;
  return question;
}
