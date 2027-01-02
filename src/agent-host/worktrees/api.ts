// The worktree service's interface, as sessions and the host use it.

import type {
  ProjectWorktreeSettings,
  WorktreeInspection,
  WorktreeKeptRepository,
  WorktreeRepositoryRecord,
  WorktreeSavedCommits,
} from '@shared/git'
import { HostError } from '../errors'
import { t } from '../i18n'
import type { WorktreeRecord } from '../storage'
import type { AgentDirCopy } from './agent-copies'
import type { DeliveryRefs } from './delivery-refs'
import { worktreeUnsettled, type WorktreeUnsettled } from './held-work'

export type { DeliveryRefs }

/** What a new worktree is made from; every path canonical, every name unchecked. */
/** Where one repository of a task folder starts, read from what a worktree had checked out. */
export interface RepositoryBase {
  repo: string
  /** The branch checked out, or the commit id on a detached HEAD. */
  base: string
  baseOid: string
}

export interface WorktreeRequest {
  forSession?: boolean
  projectPath: string
  /** Primary folder of the owning project when `projectPath` is a secondary folder or sub-repo. */
  projectRoot?: string
  /** The host's chosen folder for worktrees, or null for the folder beside the project. */
  root: string | null
  /** The ref to cut from, as the user or the caller named it; omitted follows the current branch (falling back to the default branch if detached). */
  base?: string
  /** A branch name the user wrote, used as it is once it passes the checks. */
  branch?: string
  /** Explicit source repository roots selected for a multi-repository worktree. */
  repositories?: string[]
  /** Starts for single repositories of a task folder; the others follow `base`. */
  repositoryBases?: RepositoryBase[]
  /** All Git repository roots belonging to the project (root, discovered, and added). */
  projectRepositories?: string[]
  /** Relative repository paths explicitly ignored by the project. */
  ignoreRepositories?: string[]
  /** Project default repository selection setting (`'all'` or explicit repository paths). */
  defaultRepositories?: 'all' | string[]
  template: string
  /** The first message's text, for `{slug}`. */
  text: string
  type?: string
  issue?: string
  /** Whether a pull request already uses the branch name, from what the git service knows. */
  takenByPullRequest?: (branch: string) => boolean
}

/** Parameters to add another project repository into an existing task-folder worktree. */
export interface AddRepositoryRequest {
  projectRoot: string
  sessionCwd: string
  record: WorktreeRecord
  repositoryPath: string
  base?: string
}

/**
 * What removing a worktree does to its branch: keeps it, deletes it once merged, or discards it
 * whatever it holds, for a branch Kettu made for work the user threw away.
 */
export type WorktreeBranchRemoval = 'keep' | 'delete' | 'discard'

export interface RemoveWorktreeOptions {
  branch: WorktreeBranchRemoval
  /** What was seen before: anything changed since stops the removal. */
  expected: WorktreeInspection
  /**
   * The user saw what `expected` says would be lost and agreed. Without it a worktree that holds
   * anything not kept elsewhere is refused, so a cleanup nobody was asked about never takes work.
   */
  confirmed?: true
  /** The inspection came back from a client, rather than directly from the worktree service. */
  fromClient?: true
  /**
   * Refuses a branch that is pushed but not merged too, and checks again before deleting that
   * nothing in it would be lost where an inspection does not look; `HiddenWorkError` when so.
   */
  onlySettled?: true
  /**
   * Checks for nested work before deleting even when `confirmed` is set (unconfirmed removals
   * always run this check).
   */
  checkHiddenWork?: true
  /** Task cleanup reports partial results and has no session to restore local files into. */
  task?: true
  /** Without `confirmed`: finishes a removal that passed the check and left part of the folder. */
  finishLeftover?: true
  /** The branch `expected` was inspected with. */
  deliveredInto?: string
  /** Asked once the removal's turn has come, after its checks and right before it deletes. */
  stillWanted?: () => boolean
}

export { worktreeUnsettled, type WorktreeUnsettled }

/** Something in a worktree that may be saved nowhere else, which its inspection does not show. */
export interface HiddenWork {
  /** The worktree itself, or the repository or folder inside that it is in. */
  path: string
  reason: WorktreeUnsettled
  /** What went wrong, for the log, where that could not be told. */
  cause?: string
}

/** Clients without the second confirmation treat every conflict as an outdated inspection. */
function desktopReview(found: HiddenWork, details: readonly HiddenWork[]) {
  const paths = (why: WorktreeUnsettled) =>
    details
      .filter((item) => item.reason === why)
      .map((item) => item.path)
      .join('\n')
  const changes = paths('uncommitted')
  const commits = paths('unpushed')
  const reason =
    changes && commits
      ? 'worktree.desktopReview.both'
      : changes
        ? 'worktree.desktopReview.changes'
        : commits
          ? 'worktree.desktopReview.commits'
          : 'worktree.desktopReview.unknown'
  const params = { changes, commits, path: found.path }
  return { reason, params } as const
}

// Older phones retry conflicts without ever sending the draft they were shown.
export function requireDraftConsent(
  now: WorktreeInspection,
  shown: WorktreeInspection,
  keyOf: (path: string) => string,
): void {
  if (!shown.uncommitted || now.uncommitted !== shown.uncommitted) return
  const before = new Map(shown.repositories?.map((part) => [keyOf(part.path), part]))
  const needsDesktop =
    (now.draft && shown.draft === undefined) ||
    now.repositories?.some((part) => {
      if (!part.draft) return false
      const previous = before.get(keyOf(part.path))
      return !shown.repositories || (previous?.uncommitted && previous.draft === undefined)
    })
  if (needsDesktop) {
    const reason = 'worktree.draftNeedsDesktop'
    throw new HostError('restricted', t(reason), { reason, params: {} })
  }
}

/** A manual removal may be retried with the exact work the user saw. */
export class HiddenWorkError extends HostError {
  constructor(
    readonly found: HiddenWork,
    review: { details: readonly HiddenWork[]; needsDesktop: boolean; token: string | undefined },
  ) {
    const { details, needsDesktop, token } = review
    const desktop = needsDesktop ? desktopReview(found, details) : null
    const message = desktop
      ? t(desktop.reason, desktop.params)
      : details
          .map(({ path, reason }) =>
            reason === 'unknown'
              ? t('worktree.filesUnknown', { path })
              : reason === 'unpushed'
                ? t('worktree.hiddenCommits', { path })
                : t('worktree.hiddenChanges', { path }),
          )
          .join('\n')
    super(desktop ? 'restricted' : 'conflict', message, desktop ?? { hiddenWork: token ?? null })
  }
}

/** Nobody can tell whether a worktree is there, since the folder it is in cannot be looked at. */
export function worktreeOutOfReach(folder: string): HostError {
  return new HostError('conflict', t('worktree.outOfReach', { path: folder }))
}

/** Outcome of removing a worktree or task folder. */
export interface RemoveWorktreeResult {
  notices?: string[]
  branchDeleted: boolean
  /** Repositories left behind in a task folder (for example, due to uncommitted changes). */
  kept?: WorktreeKeptRepository[]
  /** Checkouts actually removed in this attempt, when part of a task folder stays. */
  removedPaths?: string[]
  /** Commits nothing else led to, and the refs that keep them for now. */
  saved?: WorktreeSavedCommits[]
}

/** A new worktree's branch to name again, from a slug a model wrote. */
export interface BranchRename {
  projectPath: string
  record: WorktreeRecord
  template: string
  /** Untrusted: only its ASCII letters and digits are kept. */
  slug: string
  type?: string
  issue?: string
  takenByPullRequest?: (branch: string) => boolean
}

export interface SetupRun {
  exitCode: number | null // null when it was stopped or ran out of time
  timedOut: boolean
  /** The last lines of what it wrote, stdout and stderr together. */
  tail: string
}

export interface SetupOptions {
  cwd: string
  projectPath: string
  env: NodeJS.ProcessEnv
  timeoutMs: number
  /** Branch name checked out across the worktree or task folder. */
  branch?: string
  /** Worktree repository paths inside the container, injected via KETTU_WORKTREE_REPOSITORIES. */
  repositories?: string[]
  signal?: AbortSignal
  onOutput?: (chunk: string) => void
}

export interface CopyResult {
  copied: string[]
  skipped: { path: string; reason: string }[]
}

/** 经真实 Git 元数据校验目标目录是否为有效 linked worktree 的结果。 */
export type LinkedWorktreeResolution =
  | { kind: 'not_linked_worktree' }
  | { kind: 'invalid'; reason: string }
  | {
      kind: 'linked_worktree'
      /** 主工作树根目录（bare 仓时为 bare 仓根目录），已规范化。 */
      mainRepoPath: string
      /** 该 linked worktree 的根目录，已规范化。 */
      worktreePath: string
      /** 请求校验的目标目录规范化路径（等于 worktreePath 或其内部子目录）。 */
      requestedPath: string
      /** 当前检出的本地分支名；处于 detached HEAD 时为 null。 */
      branch: string | null
      /** 当前 worktree 的 HEAD 提交 SHA；未出生分支时为 null。 */
      headOid: string | null
      /** 推断的基线分支名（如默认分支或 HEAD）。 */
      base: string
      /** 推断的基线提交 SHA（优先 merge-base，其次默认基线或 headOid）。 */
      baseOid: string | null
      /** 主仓是否为 bare 仓库。 */
      bareMain: boolean
    }

/** Optional project context for recreating a multi-repo task-folder worktree. */
export interface RecreateWorktreeOptions {
  /** Only after a new checkout, never for an existing or reattached directory. */
  onCreated?: (path: string) => void
  /** Primary folder of the owning project when `projectPath` is a secondary folder or sub-repo. */
  projectRoot?: string
  /** All Git repository roots belonging to the project so non-repo entries exclude unselected repos. */
  projectRepositories?: string[]
}

export interface WorktreeGit {
  /** A shared look at the refs used to decide whether delivered work has merged. */
  deliveryRefs?(repo: string): Promise<DeliveryRefs | null>
  /** Where worktrees go for a project: `root`, or beside it, or `~/.kettu/worktrees`. */
  rootFor(projectPath: string, root: string | null): Promise<string>
  /**
   * Resolves the repository's default branch ref (preferring the primary remote's `HEAD`, then
   * `main`, then `master`, falling back to `HEAD`), or `null` outside a committed Git repository.
   */
  defaultBase(projectPath: string): Promise<string | null>
  /** 经真实 Git 元数据校验目标目录是否为有效 linked worktree 及其所属主仓。 */
  resolveLinkedWorktree(targetPath: string): Promise<LinkedWorktreeResolution>
  /** Creates the branch and the worktree; rejects with `invalid_params` on a bad name or base. */
  create(request: WorktreeRequest): Promise<WorktreeRecord>
  /**
   * Renames the branch to the template filled with the slug, or the first of `-2`, `-3`, ... that
   * is free, only while nothing has used it yet: it is still at the commit it was cut from and
   * checked out in the worktree, with no upstream, on no remote and with no pull request. Resolves
   * to the new name, or null when the branch keeps its own; the folder keeps its name.
   */
  renameBranch(request: BranchRename): Promise<string | null>
  /** Copies the project's local files that `.worktreeinclude` and `extra` name. */
  copyLocalFiles(projectPath: string, worktreePath: string, extra: string[]): Promise<CopyResult>
  runSetup(command: string, options: SetupOptions): Promise<SetupRun>
  /**
   * What removing the worktree would lose. `deliveredInto` names a branch its change is said to be
   * merged into; the change counts as merged when the remote has it in there, as in its base.
   */
  inspect(
    projectPath: string,
    record: WorktreeRecord,
    deliveredInto?: string,
  ): Promise<WorktreeInspection>
  /**
   * Removes the worktree, and its branch when asked and safe. Rejects with `conflict` when the
   * worktree no longer matches `expected` or is out of reach, and never forces a dirty worktree
   * away. Unless they are to be discarded, commits on no branch that a detached HEAD holds make it
   * reject with `restricted`.
   */
  remove(
    projectPath: string,
    record: WorktreeRecord,
    options: RemoveWorktreeOptions,
  ): Promise<RemoveWorktreeResult>
  /** Adds another source repository to an existing task-folder worktree on the same branch. */
  addRepository(request: AddRepositoryRequest): Promise<WorktreeRepositoryRecord>
  /**
   * Puts the worktree back at its path: makes it again from its branch when it was deleted, and has
   * git know it again, with every file as it is, when only git's entry is gone. Rejects with
   * `not_found` when both the folder and the branch are gone, and with `conflict`, changing nothing
   * there, when the folder is out of reach or holds what the branch does not have. Resolves to the
   * agent config folders it copied again.
   */
  recreate(
    projectPath: string,
    record: WorktreeRecord,
    options?: RecreateWorktreeOptions,
  ): Promise<AgentDirCopy[]>
  /**
   * Drops git's entries for worktrees whose folders are gone for sure, not those on a drive that
   * is not there.
   */
  prune(projectPath: string, record?: WorktreeRecord, gone?: string): Promise<void>
  /** Whether the worktree's folder is gone for sure, not only out of reach as on a drive. */
  isGone?(projectPath: string, record: WorktreeRecord): Promise<boolean>
  /** Drops the refs of removed commits whose time is over. */
  sweepSaved?(repoPath: string): Promise<void>
  sweepLocalFiles?(): Promise<void>
  restoreLocalFiles?(
    project: string,
    previous: WorktreeRecord,
    next: WorktreeRecord,
    created: ReadonlySet<string>,
  ): Promise<void>
  /**
   * Verifies that the worktree folder(s) on disk retain valid linked `.git` metadata. Rejects when
   * nothing tells whether that is still theirs.
   */
  isIntact?(record: WorktreeRecord): Promise<boolean>
}

export type {
  ProjectWorktreeSettings,
  WorktreeInspection,
  WorktreeKeptRepository,
  WorktreeRepositoryRecord,
}
