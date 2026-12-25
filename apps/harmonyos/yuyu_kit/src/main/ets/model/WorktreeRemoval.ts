// Removing a worktree without losing what the user was not shown: what it holds as the host reads
// it, the question about it, and what the removal left to get back.

import { quoteForFolder } from './ShellQuote';

type RawRecord = Record<string, unknown>;

/** A commit the question about a removal lists. */
export interface WorktreeCommit {
  oid: string;
  subject: string;
}

/** Commits checked out on no branch, tag, or remote branch. */
export interface LooseCommits {
  count: number;
  head: string;
}

/** Loose commits checked out in one repository or the single worktree folder. */
export interface LooseWorktreeCommits {
  path: string;
  count: number;
  head: string;
  repoName?: string;
}

/** The commits only the folder's own checkout leads to. */
export interface WorktreeUnsavedCommits {
  /** The other local branch checked out there, which keeps them; absent when no branch does. */
  branch?: string;
  count: number;
  /** The newest of them. */
  commits: WorktreeCommit[];
}

/** Commits a removal left no branch for, under a ref of the host's own until `until`. */
export interface WorktreeSavedCommits {
  repo: string;
  ref: string;
  count: number;
  until: number;
}

/** A repository of a worktree that a removal left on disk, and why. */
export interface WorktreeKeptRepository {
  repo: string;
  path: string;
  reason: string;
}

/** What one checkout holds: a worktree, or one repository of a worktree with several. */
export interface WorktreeState {
  /** The folder is there and git lists it as a worktree of the project. */
  exists: boolean;
  branchExists: boolean;
  /** The branch's tip; absent without a branch. */
  head?: string;
  /** Changed, staged and untracked files in it. */
  uncommitted: number;
  /** Commits on the branch that no remote branch has. */
  unpushed: number;
  /** Every change of the branch is in its base already. */
  merged: boolean;
  /** The commit checked out in the folder; absent when it cannot be read and from older hosts. */
  checkout?: string;
  /** The newest of the branch's commits that are neither pushed nor merged. */
  commits?: WorktreeCommit[];
  /** A commit is checked out that is not the branch's and is neither pushed nor merged, or it cannot be read. */
  unsavedHead?: boolean;
  /** With `unsavedHead`, when it can be read: the commits. */
  unsaved?: WorktreeUnsavedCommits;
  /** Commits checked out on no branch, tag, or remote branch. */
  loose?: LooseCommits;
  /** The folder is there but git no longer lists it, so its files cannot be checked. */
  unlisted?: boolean;
  /** The folder may be on a drive that is not there, so nothing says it is gone. */
  unreachable?: boolean;
}

export interface WorktreeRepositoryState extends WorktreeState {
  repo: string;
  path: string;
}

/** What removing a worktree would lose, as the host read it when asked. */
export interface WorktreeInspection extends WorktreeState {
  /** Each repository of a worktree that has several. */
  repositories?: WorktreeRepositoryState[];
  /** The other sessions still working in it; none for a task's worktree, whose host does not say. */
  others: string[];
}

/**
 * branch: remove the worktree and its merged branch; nothing is lost.
 * worktree: remove only the folder; nothing is lost and the branch stays.
 * atStake: remove the folder, which loses what the warning says.
 */
export type WorktreeRemoveChoice = 'branch' | 'worktree' | 'atStake';

export interface WorktreeCommitsElsewhere {
  branch: string;
  count: number;
}

/** What becomes of a worktree's commits when it is removed. */
export interface WorktreeCommitFate {
  /** How many no branch leads to afterwards, and the newest of them. */
  lost: number;
  lostNewest: WorktreeCommit[];
  /** How many stay on the worktree's own branch. */
  onBranch: number;
  /** Those that stay on another branch, checked out in the folder. */
  elsewhere: WorktreeCommitsElsewhere[];
  /** Something in it could not be read, so there may be more. */
  unknown: boolean;
}

export type WorktreeHoldReason = 'uncommitted' | 'unpushed' | 'unknown' | 'failed';

/** Why a repository of a worktree stays on disk. */
export interface WorktreeHold {
  repo: string;
  path: string;
  why: WorktreeHoldReason;
  /** The files or commits. */
  count?: number;
  /** What Git said, with `failed`. */
  message?: string;
}

/** A parallel branch's worktree that an ended task left on disk, since it holds work. */
export interface TaskKeptWorktree {
  /** The parallel branch of the task, which names the worktree to the host. */
  lane: string;
  path: string;
  branch: string;
  holds: WorktreeHold[];
}

/** What a removal did. */
export interface WorktreeRemoved {
  /** In words, for the page to say. */
  text: string;
  /** Why parts of it stayed on disk. */
  kept: string[];
  /** The commits it left no branch for, which can be got back for a while. */
  saved: WorktreeSavedCommits[];
}

/** How long the host keeps the commits of a removal, as the desktop says it. */
export const WORKTREE_SAVED_DAYS: number = 30;
/** Where it keeps them. */
export const WORKTREE_SAVED_REFS: string = 'refs/kettu/removed';

// MARK: Reading what the host answers

function recordOf(value: unknown): RawRecord | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as RawRecord : undefined;
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value as unknown[] : [];
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function countOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
}

function parseCommits(value: unknown): WorktreeCommit[] {
  const commits: WorktreeCommit[] = [];
  for (const item of listOf(value)) {
    const raw = recordOf(item);
    if (raw === undefined || textOf(raw.oid).length === 0) continue;
    commits.push({ oid: textOf(raw.oid), subject: textOf(raw.subject) });
  }
  return commits;
}

function parseLooseCommits(value: unknown): LooseCommits | undefined {
  const raw = recordOf(value);
  if (raw === undefined) return undefined;
  const count = countOf(raw.count);
  if (count <= 0) return undefined;
  return { count, head: textOf(raw.head) };
}

function readState(raw: RawRecord, state: WorktreeState): void {
  if (typeof raw.head === 'string') state.head = raw.head;
  if (typeof raw.checkout === 'string') state.checkout = raw.checkout;
  if (Array.isArray(raw.commits)) state.commits = parseCommits(raw.commits);
  if (raw.unsavedHead === true) state.unsavedHead = true;
  const unsaved = recordOf(raw.unsaved);
  if (unsaved !== undefined) {
    const held: WorktreeUnsavedCommits = { count: countOf(unsaved.count), commits: parseCommits(unsaved.commits) };
    if (textOf(unsaved.branch).length > 0) held.branch = textOf(unsaved.branch);
    state.unsaved = held;
  }
  const loose = parseLooseCommits(raw.loose);
  if (loose !== undefined) state.loose = loose;
  if (raw.unlisted === true) state.unlisted = true;
  if (typeof raw.unreachable === 'boolean') state.unreachable = raw.unreachable;
}

function parseRepository(value: unknown): WorktreeRepositoryState {
  const raw = recordOf(value);
  // Leaving one out would hide what it holds.
  if (raw === undefined || textOf(raw.path).length === 0) throw new Error('Invalid worktree inspection');
  const entry: WorktreeRepositoryState = {
    repo: textOf(raw.repo),
    path: textOf(raw.path),
    exists: raw.exists === true,
    branchExists: raw.branchExists === true,
    uncommitted: countOf(raw.uncommitted),
    unpushed: countOf(raw.unpushed),
    merged: raw.merged === true,
  };
  readState(raw, entry);
  return entry;
}

export function parseWorktreeInspection(value: unknown): WorktreeInspection {
  const raw = recordOf(value);
  if (raw === undefined) throw new Error('Invalid worktree inspection');
  const others: string[] = [];
  for (const item of listOf(raw.others)) {
    if (textOf(item).length > 0) others.push(textOf(item));
  }
  const inspected: WorktreeInspection = {
    exists: raw.exists === true,
    branchExists: raw.branchExists === true,
    uncommitted: countOf(raw.uncommitted),
    unpushed: countOf(raw.unpushed),
    merged: raw.merged === true,
    others,
  };
  readState(raw, inspected);
  if (Array.isArray(raw.repositories)) inspected.repositories = listOf(raw.repositories).map(parseRepository);
  return inspected;
}

export function parseWorktreeSaved(value: unknown): WorktreeSavedCommits[] {
  const saved: WorktreeSavedCommits[] = [];
  for (const item of listOf(value)) {
    const raw = recordOf(item);
    if (raw === undefined || textOf(raw.ref).length === 0) continue;
    saved.push({ repo: textOf(raw.repo), ref: textOf(raw.ref), count: countOf(raw.count), until: countOf(raw.until) });
  }
  return saved;
}

export function parseWorktreeKept(value: unknown): WorktreeKeptRepository[] {
  const kept: WorktreeKeptRepository[] = [];
  for (const item of listOf(value)) {
    const raw = recordOf(item);
    if (raw === undefined) continue;
    kept.push({ repo: textOf(raw.repo), path: textOf(raw.path), reason: textOf(raw.reason) });
  }
  return kept;
}

/** The commits a session's removed worktree left, from the answer to `sessions.summary`. */
export function parseSummarySavedCommits(value: unknown): WorktreeSavedCommits[] {
  return parseWorktreeSaved(recordOf(recordOf(recordOf(value)?.summary)?.worktree)?.saved);
}

export function parseWorktreeHolds(value: unknown): WorktreeHold[] {
  const holds: WorktreeHold[] = [];
  for (const item of listOf(value)) {
    const raw = recordOf(item);
    if (raw === undefined) continue;
    const why = textOf(raw.why);
    const hold: WorktreeHold = {
      repo: textOf(raw.repo),
      path: textOf(raw.path),
      // A reason this app does not know counts as one that could not be checked.
      why: why === 'uncommitted' || why === 'unpushed' || why === 'failed' ? why : 'unknown',
    };
    if (typeof raw.count === 'number') hold.count = countOf(raw.count);
    if (textOf(raw.message).length > 0) hold.message = textOf(raw.message);
    holds.push(hold);
  }
  return holds;
}

/** Undefined from an older host. One that cannot be read is left out rather than failing the page. */
export function parseTaskKeptWorktrees(value: unknown): TaskKeptWorktree[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const kept: TaskKeptWorktree[] = [];
  for (const item of listOf(value)) {
    const raw = recordOf(item);
    if (raw === undefined || textOf(raw.lane).length === 0 || textOf(raw.path).length === 0) continue;
    kept.push({
      lane: textOf(raw.lane), path: textOf(raw.path), branch: textOf(raw.branch), holds: parseWorktreeHolds(raw.holds),
    });
  }
  return kept;
}

// MARK: What it holds

function hasUnpushed(state: WorktreeState): boolean {
  return state.unpushed > 0 && !state.merged;
}

function hasLoose(state: WorktreeState): boolean {
  return state.loose !== undefined && state.loose.count > 0;
}

function looseFolderName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  if (trimmed.length === 0) return '';
  const slash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return slash >= 0 ? trimmed.substring(slash + 1) : trimmed;
}

function stateAtStake(state: WorktreeState): boolean {
  return hasUnpushed(state) || state.unsavedHead === true || hasLoose(state) ||
    state.unlisted === true || state.unreachable === true;
}

function stateSaysWhatIsLost(state: WorktreeState): boolean {
  return state.checkout !== undefined || state.commits !== undefined || state.unsaved !== undefined ||
    state.unreachable !== undefined;
}

/** Its repositories, or the worktree itself when it has one. */
function partsOf(inspected: WorktreeInspection): WorktreeState[] {
  const repositories = inspected.repositories;
  return repositories !== undefined && repositories.length > 0 ? repositories : [inspected];
}

/** It holds something that is neither pushed nor merged, or cannot be checked. */
export function isWorktreeAtStake(inspected: WorktreeInspection): boolean {
  return inspected.uncommitted > 0 || stateAtStake(inspected) || partsOf(inspected).some(stateAtStake);
}

/** It may be on a drive that is not there, so nothing can be removed now. */
export function isWorktreeUnreachable(inspected: WorktreeInspection): boolean {
  return inspected.unreachable === true ||
    partsOf(inspected).some((part: WorktreeState): boolean => part.unreachable === true);
}

/** The host names what a removal would lose, which older ones do not. */
export function worktreeSaysWhatIsLost(inspected: WorktreeInspection): boolean {
  return stateSaysWhatIsLost(inspected) || partsOf(inspected).some(stateSaysWhatIsLost);
}

/**
 * A discard of a Bot's work first shows what it loses. It goes out at once when that is nothing,
 * and to an older host, which cannot say.
 */
export function worktreeDiscardAsks(inspected: WorktreeInspection): boolean {
  return worktreeSaysWhatIsLost(inspected) && isWorktreeAtStake(inspected);
}

/**
 * The one removal the question offers, as the desktop decides it. Unpushed commits count as safe
 * once the branch is merged, since its changes are in the base then.
 */
export function worktreeRemoveChoice(inspected: WorktreeInspection): WorktreeRemoveChoice {
  if (isWorktreeAtStake(inspected)) return 'atStake';
  return inspected.merged && inspected.branchExists ? 'branch' : 'worktree';
}

/** True when any repository in the worktree has commits checked out on no branch. */
export function hasLooseWorktreeCommits(inspected: WorktreeInspection): boolean {
  return partsOf(inspected).some(hasLoose);
}

/** Loose commits per repository for a task folder, or for the single worktree folder. */
export function looseWorktreeEntries(inspected: WorktreeInspection, worktreePath: string): LooseWorktreeCommits[] {
  const out: LooseWorktreeCommits[] = [];
  if (inspected.repositories !== undefined && inspected.repositories.length > 0) {
    for (const part of inspected.repositories) {
      if (part.loose !== undefined && part.loose.count > 0) {
        const folder = looseFolderName(part.path.length > 0 ? part.path : part.repo);
        const item: LooseWorktreeCommits = {
          path: part.path,
          count: part.loose.count,
          head: part.loose.head,
        };
        if (folder.length > 0) item.repoName = folder;
        out.push(item);
      }
    }
    return out;
  }
  if (inspected.loose !== undefined && inspected.loose.count > 0) {
    out.push({
      path: worktreePath,
      count: inspected.loose.count,
      head: inspected.loose.head,
    });
  }
  return out;
}

/** Short commit hash for the new-branch prompt, falling back to `HEAD`. */
export function shortLooseCommitHead(head: string): string {
  return head.length === 0 ? 'HEAD' : head.slice(0, 7);
}

/** Whether removal can proceed now: never while loose commits block a non-discard removal. */
export function canRemoveWorktreeNow(
  inspected: WorktreeInspection | undefined,
  conflict: boolean,
  busy: boolean,
  stopOthers: boolean,
  dropsBranch: boolean = false,
): boolean {
  if (inspected === undefined || conflict || busy) {
    return false;
  }
  if (!dropsBranch && (hasLooseWorktreeCommits(inspected) || isWorktreeUnreachable(inspected))) {
    return false;
  }
  return inspected.others.length === 0 || stopOthers;
}

/** `droppingBranch` when the worktree's own branch goes too, whatever it holds. */
export function worktreeCommitFate(
  inspected: WorktreeInspection,
  droppingBranch: boolean = false,
  blocksLoose: boolean = false,
): WorktreeCommitFate {
  const fate: WorktreeCommitFate = { lost: 0, lostNewest: [], onBranch: 0, elsewhere: [], unknown: false };
  for (const part of partsOf(inspected)) {
    const blockedLoose = blocksLoose && !droppingBranch && hasLoose(part) ? part.loose : undefined;
    if (part.unlisted === true || part.unreachable === true ||
      (part.unsavedHead === true && part.unsaved === undefined && blockedLoose === undefined)) {
      fate.unknown = true;
    }
    if (part.unsaved !== undefined && !(blockedLoose !== undefined && part.unsaved.branch === undefined)) {
      if (part.unsaved.branch !== undefined) {
        fate.elsewhere.push({ branch: part.unsaved.branch, count: part.unsaved.count });
      } else {
        fate.lost += part.unsaved.count;
        fate.lostNewest = fate.lostNewest.concat(part.unsaved.commits);
      }
    }
    if (hasUnpushed(part)) {
      if (droppingBranch) {
        fate.lost += part.unpushed;
        fate.lostNewest = fate.lostNewest.concat(part.commits ?? []);
      } else {
        // Older hosts counted detached commits in `unpushed` and reported no `unsaved` split.
        const overlap = blockedLoose !== undefined && part.unsaved === undefined ? blockedLoose.count : 0;
        fate.onBranch += Math.max(0, part.unpushed - overlap);
      }
    }
  }
  return fate;
}

/** Unpushed commits that stay on a branch, excluding loose commits that have no branch. */
export function onBranchUnpushedCommits(inspected: WorktreeInspection): number {
  return worktreeCommitFate(inspected, false, true).onBranch;
}

/** The part of it the host checks again before it removes anything. */
function shownState(state: WorktreeState): Record<string, unknown> {
  const shown: Record<string, unknown> = {
    'exists': state.exists,
    'branchExists': state.branchExists,
    'head': state.head ?? null,
    'uncommitted': state.uncommitted,
    'unpushed': state.unpushed,
    'merged': state.merged,
  };
  if (state.checkout !== undefined) shown['checkout'] = state.checkout;
  if (state.unsavedHead === true) shown['unsavedHead'] = true;
  return shown;
}

/**
 * What the user was shown, which the host checks has not changed since: everything but the other
 * sessions and the lists that only say it in words.
 */
export function worktreeExpected(inspected: WorktreeInspection): Record<string, unknown> {
  const expected = shownState(inspected);
  if (inspected.repositories !== undefined) {
    expected['repositories'] = inspected.repositories.map((entry: WorktreeRepositoryState): Record<string, unknown> => {
      const shown = shownState(entry);
      shown['repo'] = entry.repo;
      shown['path'] = entry.path;
      return shown;
    });
  }
  return expected;
}

/** It could not be checked when the task ended, such as on a drive that is not there. */
export function isKeptWorktreeUnchecked(kept: TaskKeptWorktree): boolean {
  return kept.holds.some((hold: WorktreeHold): boolean => hold.why === 'unknown');
}

/** What brings the commits back on a branch, run in a terminal on the computer. */
export function worktreeRestoreCommand(saved: WorktreeSavedCommits[]): string {
  return saved.map((entry: WorktreeSavedCommits, index: number): string => {
    const name = index === 0 ? 'recovered' : `recovered-${index + 1}`;
    return `git -C ${quoteForFolder(entry.repo, entry.repo)} branch ${name} ${quoteForFolder(entry.ref, entry.repo)}`;
  }).join('\n');
}

// MARK: The question

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isConflict(error: unknown): boolean {
  return recordOf(error)?.code === 'conflict';
}

/**
 * A question about removing a worktree. It reads what the worktree holds, and the answer goes out
 * with exactly what was read. When the worktree changed meanwhile, the host refuses; the question
 * then reads it again and waits for a new answer, which it never gives by itself.
 */
export class WorktreeRemoval {
  /** What the user is shown; undefined while it is read and when it could not be. */
  inspected: WorktreeInspection | undefined;
  /** Why it could not be read. */
  unread: string = '';
  /** The host refused the last answer because this is not what was shown then. */
  changed: boolean = false;
  /** Why the last answer failed otherwise. */
  failure: string = '';
  /** The answer is on its way. */
  removing: boolean = false;
  /** What it did, once it is done. */
  removed: WorktreeRemoved | undefined = undefined;
  /** Called after each change of the above. */
  onChange: () => void = (): void => {};

  /** The worktree's own branch goes too, so loose commits are discarded and saved rather than blocking. */
  readonly dropsBranch: boolean;

  private readonly inspect: () => Promise<WorktreeInspection>;
  private readonly remove: (shown: WorktreeInspection) => Promise<WorktreeRemoved>;

  constructor(inspect: () => Promise<WorktreeInspection>,
    remove: (shown: WorktreeInspection) => Promise<WorktreeRemoved>, inspected?: WorktreeInspection,
    dropsBranch: boolean = false) {
    this.inspect = inspect;
    this.remove = remove;
    this.inspected = inspected;
    this.dropsBranch = dropsBranch;
  }

  /** True when loose commits block removal until a branch is created for them. */
  hasBlockingLoose(): boolean {
    return this.inspected !== undefined && !this.dropsBranch && hasLooseWorktreeCommits(this.inspected);
  }

  /** Reads what the worktree holds now. */
  async read(): Promise<void> {
    await this.readAgain(false);
  }

  /** Removes it as it is shown. */
  async answer(): Promise<void> {
    const shown = this.inspected;
    if (shown === undefined || this.removing || this.removed !== undefined) return;
    if (!this.dropsBranch && hasLooseWorktreeCommits(shown)) return;
    this.removing = true;
    this.failure = '';
    this.changed = false;
    this.onChange();
    try {
      this.removed = await this.remove(shown);
    } catch (error) {
      if (isConflict(error)) await this.readAgain(true);
      else this.failure = errorText(error);
    }
    this.removing = false;
    this.onChange();
  }

  private async readAgain(refused: boolean): Promise<void> {
    this.inspected = undefined;
    this.unread = '';
    this.failure = '';
    this.changed = false;
    this.onChange();
    try {
      this.inspected = await this.inspect();
      this.changed = refused;
    } catch (error) {
      this.unread = errorText(error);
    }
    this.onChange();
  }
}
