import { lstat } from 'node:fs/promises'
import path from 'node:path'
import type {
  WorktreeKeptRepository,
  WorktreeRepositoryInspection,
  WorktreeRepositoryRecord,
  WorktreeSavedCommits,
} from '@shared/git'
import type { Platform } from '@shared/platform'
import { HostError } from '../errors'
import { t } from '../i18n'
import { folderName, isInside, pathKey } from '../paths'
import type { RemoveWorktreeOptions, RemoveWorktreeResult } from './api'
import { verifyWorktreeDotGit } from './checkout-env'
import { readRefLog } from './ref-log'

export function requireWanted(options?: RemoveWorktreeOptions): void {
  if (options?.stillWanted?.() === false) {
    throw new HostError('conflict', t('worktree.changedSinceInspected'))
  }
}

/**
 * A reused path can now be a different checkout. A branch switch within the original
 * checkout leaves its starting branch in that checkout's own HEAD log.
 */
export async function requireOriginalCheckout(
  folder: string,
  branch: string,
  current: string | null,
  platform: Platform,
): Promise<void> {
  if ((await lstat(folder)).isDirectory()) {
    if (current === branch) return
    const linked = await verifyWorktreeDotGit(folder, platform)
    if (linked.ok) {
      const p = platform === 'win32' ? path.win32 : path.posix
      const moves = await readRefLog(p.join(linked.gitDir, 'logs', 'HEAD'))
      if (moves?.some((move) => move.why.startsWith(`checkout: moving from ${branch} to `))) return
    }
  }
  throw new HostError('conflict', t('worktree.notOfProject'))
}

// A link replacing the container or a directory between checkouts would redirect the
// removal even if the individual worktree itself is still an ordinary directory.
export async function requireTaskFolders(
  root: string,
  parts: readonly WorktreeRepositoryRecord[],
  platform: Platform,
): Promise<void> {
  const p = platform === 'win32' ? path.win32 : path.posix
  const folders = new Set([root])
  for (const part of parts) {
    let dir = p.dirname(part.path)
    while (isInside(dir, root, platform) && !folders.has(dir)) {
      folders.add(dir)
      dir = p.dirname(dir)
    }
  }
  for (const folder of folders) {
    const info = await lstat(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (info && !info.isDirectory()) throw new HostError('conflict', t('worktree.notOfProject'))
  }
}

/** Decide what stays before saving commits or removing any checkout. Children come first. */
export function planTaskRemoval(
  ordered: WorktreeRepositoryRecord[],
  current: Map<string, WorktreeRepositoryInspection>,
  platform: Platform,
) {
  const kept: WorktreeKeptRepository[] = []
  const going: WorktreeRepositoryRecord[] = []
  for (const entry of ordered) {
    const state = current.get(pathKey(entry.path, platform))
    if (!state) throw new HostError('conflict', t('worktree.changedSinceInspected'))
    const nested = kept.some((item) => isInside(item.path, entry.path, platform))
    if (state.uncommitted === 0 && !nested) {
      going.push(entry)
      continue
    }
    const repo = folderName(entry.repo, platform)
    kept.push({
      repo: entry.repo,
      path: entry.path,
      reason:
        state.uncommitted > 0
          ? t('worktree.keptUncommitted', { repo, count: state.uncommitted })
          : t('worktree.keptNested', { repo }),
    })
  }
  return { kept, going }
}

/** Report only completed removals. A later error must not hide a checkout already gone. */
export async function interruptedRemoval(
  error: unknown,
  folder: string,
  parts: readonly WorktreeRepositoryInspection[],
  kept: WorktreeKeptRepository[],
  removedPaths: string[],
  saved: WorktreeSavedCommits[],
): Promise<RemoveWorktreeResult> {
  const reason = error instanceof Error ? error.message : String(error)
  const removed = new Set<string>()
  for (const part of parts) {
    if (removedPaths.includes(part.path)) removed.add(part.repo)
    else if (part.exists && !kept.some((entry) => entry.path === part.path)) {
      kept.push({ repo: part.repo, path: part.path, reason })
    }
  }
  if (!kept.length) {
    const gone = await lstat(folder).then(
      () => false,
      (e: NodeJS.ErrnoException) => e.code === 'ENOENT',
    )
    if (gone) throw error
    kept.push({ repo: folder, path: folder, reason })
  }
  const told = saved.filter((entry) => removed.has(entry.repo))
  return { branchDeleted: false, kept, removedPaths, ...(told.length ? { saved: told } : {}) }
}
