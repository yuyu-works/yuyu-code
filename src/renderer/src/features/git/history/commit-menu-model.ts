// Pure availability rules for History commit actions (single or multi-commit selection).

import { remoteCommitUrl, remoteHostOf, type BranchGraphCommit, type GitStatus } from '@shared/git'
import type { HistoryScope } from '@shared/git-history-graph'
import type { GitOperationKind } from '@renderer/stores/git'

export type CommitActionDisabledReason =
  | 'olderHost'
  | 'merge'
  | 'onBranch'
  | 'detached'
  | 'operation'
  | 'busy'

export type RevertDisabledReason = 'olderHost' | 'merge' | 'operation' | 'busy'

export type SingleCommitActionDisabledReason = 'singleOnly' | 'operation' | 'busy'

export interface CommitActionAvailability {
  count: number
  isMulti: boolean
  compareFirstAndLast: { enabled: boolean; reason: 'olderHost' | null }
  compareWorkingTree: { enabled: boolean; reason: 'olderHost' | 'singleOnly' | null }
  cherryPick: { enabled: boolean; reason: CommitActionDisabledReason | null }
  revert: { enabled: boolean; reason: RevertDisabledReason | null }
  createBranch: { enabled: boolean; reason: SingleCommitActionDisabledReason | null }
  createTag: { enabled: boolean; reason: 'olderHost' | 'singleOnly' | 'busy' | null }
  remoteUrl: string | null
  remoteProvider: 'github' | 'gitlab' | null
  remoteDisabledReason: 'singleOnly' | null
}

/**
 * Resolves which commit actions can run from History for one or more selected commits and why
 * disabled ones are grayed out. Mirrors the host's rules so merge commits, commits already on the
 * current branch, and single-commit-only actions explain themselves right inside the menu.
 */
export function resolveCommitActionAvailability(
  target: BranchGraphCommit | readonly BranchGraphCommit[],
  status: GitStatus,
  context: {
    scope: HistoryScope
    headAncestors: ReadonlySet<string> | null
    running: GitOperationKind | null
    hostSupported?: boolean
  },
): CommitActionAvailability {
  const commits = Array.isArray(target) ? target : [target]
  const count = commits.length
  const isMulti = count > 1
  const hostSupported = context.hostSupported !== false
  const hasMerge = commits.some((commit) => commit.parents.length > 1)
  const hasOnCurrentBranch =
    context.scope === 'branch' ||
    (context.headAncestors !== null &&
      commits.some((commit) => context.headAncestors!.has(commit.oid)))
  const detached = status.head.detached || status.head.branch === null
  const blocked = status.operation !== null || status.changes.conflicted > 0
  const busy = context.running !== null

  const cherryPickReason: CommitActionDisabledReason | null = !hostSupported
    ? 'olderHost'
    : hasMerge
      ? 'merge'
      : hasOnCurrentBranch
        ? 'onBranch'
        : detached
          ? 'detached'
          : blocked
            ? 'operation'
            : busy
              ? 'busy'
              : null

  const revertReason: RevertDisabledReason | null = !hostSupported
    ? 'olderHost'
    : hasMerge
      ? 'merge'
      : blocked
        ? 'operation'
        : busy
          ? 'busy'
          : null

  const createBranchReason: SingleCommitActionDisabledReason | null = isMulti
    ? 'singleOnly'
    : blocked
      ? 'operation'
      : busy
        ? 'busy'
        : null

  const createTagReason: 'olderHost' | 'singleOnly' | 'busy' | null = !hostSupported
    ? 'olderHost'
    : isMulti
      ? 'singleOnly'
      : busy
        ? 'busy'
        : null

  const compareWorkingTreeReason: 'olderHost' | 'singleOnly' | null = !hostSupported
    ? 'olderHost'
    : isMulti
      ? 'singleOnly'
      : null

  const remoteHost = remoteHostOf(status.remote)
  const singleCommit = !isMulti ? commits[0] : null
  const remoteUrl =
    singleCommit && singleCommit.onRemote === true && remoteHost
      ? remoteCommitUrl(status.remote, singleCommit.oid)
      : null
  const anyOnRemote = commits.some((commit) => commit.onRemote === true)

  return {
    count,
    isMulti,
    compareFirstAndLast: {
      enabled: hostSupported,
      reason: hostSupported ? null : 'olderHost',
    },
    compareWorkingTree: {
      enabled: compareWorkingTreeReason === null,
      reason: compareWorkingTreeReason,
    },
    cherryPick: { enabled: cherryPickReason === null, reason: cherryPickReason },
    revert: { enabled: revertReason === null, reason: revertReason },
    createBranch: { enabled: createBranchReason === null, reason: createBranchReason },
    createTag: { enabled: createTagReason === null, reason: createTagReason },
    remoteUrl,
    remoteProvider:
      remoteHost && (remoteUrl || (isMulti && anyOnRemote)) ? remoteHost.provider : null,
    remoteDisabledReason: isMulti && remoteHost && anyOnRemote ? 'singleOnly' : null,
  }
}
