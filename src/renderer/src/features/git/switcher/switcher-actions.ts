// Host execution bridge for the unified branch switcher: runs local switches, remote-tracking
// checkouts, stash-and-switch recovery, and new-worktree branch creation while returning structured
// outcomes rendered in place without opening dialogs on top of a popover.

import type { ChangedFile, GitCommitActionFailure, GitStatus } from '@shared/git'
import {
  isSwitchBranchFailure,
  type SwitchBranchFailure,
  type SwitchOverwriteFile,
} from '@shared/git-switch'
import { errorMessage, host } from '@renderer/lib/host'
import { i18n } from '@renderer/lib/i18n'
import { gitFailureText, runGitOperation, useGitStore } from '@renderer/stores/git'
import {
  runBranchSwitch,
  runCreateBranchFromCommit,
  runCreateBranchWorktree,
} from '@renderer/stores/git-switch'
import {
  canScopeGitWrite,
  failureOf,
  gitOlderHostReason,
  hostSupportsGit,
  lastLine,
  parseConflictFiles,
} from '../sync'

export interface SwitchRequestTarget {
  branch: string
  create: boolean
  /** Optional commit id to cut the new branch from (when creating from History). */
  from?: string
  /** Set when checking out a remote-only branch (creates a local tracking branch). */
  remote?: string
  remoteBranch?: string
  /** When `create` is true, whether uncommitted changes move with the new branch. */
  bringChanges?: boolean
  /** When `create` is true, whether to create the branch inside a fresh linked worktree. */
  newWorktree?: boolean
}

export type SwitchExecutionOutcome =
  | { kind: 'switched'; branch: string; created: boolean; stashed: boolean }
  | {
      kind: 'worktreeCreated'
      branch: string
      worktreePath: string
      stashApplyFailed?: string
      stashRef?: string | null
    }
  | {
      kind: 'overwrite'
      branch: string
      files: SwitchOverwriteFile[]
      hasUntracked: boolean
    }
  | { kind: 'usedByWorktree'; branch: string; worktree: string }
  | { kind: 'stashedThenFailed'; branch: string; stashRef: string | null; detail: string }
  | { kind: 'failed'; detail: string }

const WORKTREE_USED_RE = /'([^']+)' is already (?:used by worktree|checked out) at '([^']+)'/i

async function enrichOverwritePaths(
  projectPath: string,
  paths: readonly string[],
  mentionsUntracked: boolean,
): Promise<{ files: SwitchOverwriteFile[]; hasUntracked: boolean }> {
  const changes: ChangedFile[] = await host('git.changes', { projectPath }).catch(() => [])
  const byPath = new Map(changes.map((file) => [file.path, file]))
  const files: SwitchOverwriteFile[] = paths.map((filePath) => {
    const match = byPath.get(filePath)
    if (match) {
      return {
        path: filePath,
        status: match.status,
        insertions: match.insertions,
        deletions: match.deletions,
        untracked: match.status === 'untracked',
      }
    }
    return {
      path: filePath,
      status: mentionsUntracked ? 'untracked' : 'modified',
      insertions: null,
      deletions: null,
      untracked: mentionsUntracked,
    }
  })
  return {
    files,
    hasUntracked: mentionsUntracked || files.some((file) => file.untracked),
  }
}

async function enrichLegacyOverwriteFiles(
  projectPath: string,
  log: string,
): Promise<{ files: SwitchOverwriteFile[]; hasUntracked: boolean }> {
  const paths = parseConflictFiles(log)
  const mentionsUntracked = /untracked working tree files/i.test(log)
  return enrichOverwritePaths(projectPath, paths, mentionsUntracked)
}

function isCommitActionOverwrite(
  value: unknown,
): value is GitCommitActionFailure & { reason: 'would-overwrite'; files: string[] } {
  if (typeof value !== 'object' || value === null) return false
  const data = value as Record<string, unknown>
  return (
    data.reason === 'would-overwrite' &&
    Array.isArray(data.files) &&
    data.files.every((file) => typeof file === 'string')
  )
}

function fromStructuredFailure(failure: SwitchBranchFailure): SwitchExecutionOutcome {
  switch (failure.reason) {
    case 'localChanges':
      return {
        kind: 'overwrite',
        branch: failure.branch,
        files: failure.files,
        hasUntracked: failure.hasUntracked,
      }
    case 'usedByWorktree':
      return {
        kind: 'usedByWorktree',
        branch: failure.branch,
        worktree: failure.worktree,
      }
    case 'stashedThenFailed':
      return {
        kind: 'stashedThenFailed',
        branch: failure.branch,
        stashRef: failure.stashRef,
        detail: lastLine(failure.detail) || failure.detail,
      }
    case 'invalidBranchName':
      return { kind: 'failed', detail: failure.branch }
  }
}

function errorDataOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'data' in error
    ? (error as { data?: unknown }).data
    : undefined
}

async function classifyFailure(
  projectPath: string,
  branch: string,
  error: unknown,
): Promise<SwitchExecutionOutcome> {
  const structured = errorDataOf(error)
  if (isSwitchBranchFailure(structured)) {
    return fromStructuredFailure(structured)
  }
  if (isCommitActionOverwrite(structured) && structured.files.length > 0) {
    const mentionsUntracked = /untracked working tree files/i.test(structured.log ?? '')
    const enriched = await enrichOverwritePaths(projectPath, structured.files, mentionsUntracked)
    return {
      kind: 'overwrite',
      branch,
      files: enriched.files,
      hasUntracked: enriched.hasUntracked,
    }
  }
  const log = errorMessage(error)
  if (failureOf(log) === 'localChanges') {
    const enriched = await enrichLegacyOverwriteFiles(projectPath, log)
    if (enriched.files.length > 0) {
      return {
        kind: 'overwrite',
        branch,
        files: enriched.files,
        hasUntracked: enriched.hasUntracked,
      }
    }
  }
  const used = WORKTREE_USED_RE.exec(log)
  if (used) {
    return { kind: 'usedByWorktree', branch: used[1]!, worktree: used[2]! }
  }
  return { kind: 'failed', detail: lastLine(log) || log }
}

/**
 * Executes a branch switch, remote-tracking checkout, stash-and-switch recovery, or new-worktree
 * branch creation without opening dialogs on top of the popover.
 */
export async function performBranchSwitch(
  status: GitStatus,
  target: SwitchRequestTarget,
  options?: { stashFirst?: boolean; includeUntracked?: boolean },
): Promise<SwitchExecutionOutcome> {
  const { projectPath, changes } = status
  const hasChanges = changes.staged + changes.unstaged + changes.untracked > 0
  const hasUntracked = changes.untracked > 0

  if (target.create && target.newWorktree) {
    if (!hostSupportsGit(projectPath)) {
      return { kind: 'failed', detail: gitOlderHostReason(projectPath) }
    }
    const res = await runCreateBranchWorktree(projectPath, {
      branch: target.branch,
      ...(target.from !== undefined ? { from: target.from } : {}),
      bringChanges: target.bringChanges === true && hasChanges,
    })
    if (res.ok) {
      return {
        kind: 'worktreeCreated',
        branch: res.result.worktree.branch,
        worktreePath: res.result.worktree.path,
        ...(res.result.stashApplyFailed !== undefined
          ? { stashApplyFailed: res.result.stashApplyFailed }
          : {}),
        ...(res.result.stashRef !== undefined ? { stashRef: res.result.stashRef } : {}),
      }
    }
    return classifyFailure(projectPath, target.branch, res.error)
  }

  const stashFirst = options?.stashFirst === true
  const willStash = stashFirst || (target.create && target.bringChanges === false && hasChanges)
  const includeUntracked = options?.includeUntracked ?? hasUntracked

  const scoped = canScopeGitWrite(projectPath)
  const from = target.create ? target.from : undefined
  if (
    !scoped &&
    (from !== undefined || target.remote !== undefined || target.remoteBranch !== undefined)
  ) {
    return { kind: 'failed', detail: i18n.t('tasks:hostTooOld') }
  }

  // Creating from history and switching on older hosts both need a separate stash.
  const stashSeparately = willStash && (!scoped || from !== undefined)
  if (stashSeparately) {
    const stashed = await runGitOperation(projectPath, {
      kind: 'stashPush',
      ...(includeUntracked ? { includeUntracked: true } : {}),
    })
    if (!stashed) {
      const log = gitFailureText(
        useGitStore.getState().failed[projectPath],
        i18n.t('git:failure.busy'),
      )
      return { kind: 'failed', detail: lastLine(log) || log }
    }
  }

  const res =
    from !== undefined
      ? await runCreateBranchFromCommit(projectPath, { branch: target.branch, from })
      : await runBranchSwitch(projectPath, {
          kind: 'switch',
          branch: target.branch,
          create: target.create,
          ...(target.remote !== undefined ? { remote: target.remote } : {}),
          ...(target.remoteBranch !== undefined ? { remoteBranch: target.remoteBranch } : {}),
          ...(scoped && stashFirst ? { stash: true } : {}),
          ...(scoped && willStash && includeUntracked ? { includeUntracked: true } : {}),
          ...(scoped && target.create && target.bringChanges !== undefined
            ? { bringChanges: target.bringChanges }
            : {}),
        })

  if (res.ok) {
    return {
      kind: 'switched',
      branch: target.branch,
      created: target.create,
      stashed: willStash,
    }
  }

  if (stashSeparately) {
    const detail = errorMessage(res.error)
    return {
      kind: 'stashedThenFailed',
      branch: target.branch,
      stashRef: 'stash@{0}',
      detail: lastLine(detail) || detail,
    }
  }
  return classifyFailure(projectPath, target.branch, res.error)
}
