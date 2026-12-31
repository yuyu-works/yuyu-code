import { lstat, readFile, realpath, rmdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type {
  WorktreeKeptRepository,
  WorktreeRepositoryInspection,
  WorktreeRepositoryRecord,
  WorktreeSavedCommits,
} from '@shared/git'
import type { Platform } from '@shared/platform'
import type { ExecResult } from '../git/exec'
import { HostError } from '../errors'
import { t } from '../i18n'
import { folderName, isInside, pathKey, samePath } from '../paths'
import type { RemoveWorktreeOptions, RemoveWorktreeResult } from './api'
import { verifyWorktreeDotGit } from './checkout-env'
import { readRefLog } from './ref-log'

const RETRYABLE_WORKTREE_REMOVE_RE =
  /permission denied|resource busy|ebusy|directory not empty|failed to delete|unable to unlink|being used by another process/i

export function isRetryableWorktreeRemoveError(result: ExecResult): boolean {
  const text = result.stderr + '\n' + result.stdout
  return !/is locked/i.test(text) && RETRYABLE_WORKTREE_REMOVE_RE.test(text)
}

/** Git can empty the original checkout but fail to remove the link left in its place. */
export async function finishMovedCheckout(folder: string, options: RemoveWorktreeOptions) {
  if (!options.confirmed || !(await lstat(folder)).isSymbolicLink()) return
  const target = await realpath(folder)
  return async () => {
    if ((await realpath(folder)) !== target || !(await lstat(folder)).isSymbolicLink()) {
      throw new HostError('conflict', t('worktree.changedSinceInspected'))
    }
    await rmdir(target)
    await unlink(folder)
  }
}

export function requireWanted(options?: RemoveWorktreeOptions): void {
  if (options?.stillWanted?.() === false) {
    throw new HostError('conflict', t('worktree.changedSinceInspected'))
  }
}

// The marker is private to this Git registration and goes with it on worktree removal.
// Old records have no marker. Never create one while inspecting an existing checkout.
function marker(id?: string): string | null {
  return id && /^wt-[a-f0-9]{32}$/.test(id) ? 'yuyu-' + id : null
}

export function checkoutMarker(platform: Platform, common: (repo: string) => Promise<string>) {
  const p = platform === 'win32' ? path.win32 : path.posix
  return async (repo: string, gitDir: string, id?: string): Promise<void> => {
    const name = marker(id)
    if (!name) return
    const dir = await realpath(gitDir)
    const parent = p.dirname(dir)
    const usual = p.join(repo, '.git', 'worktrees')
    if (
      !samePath(parent, usual, platform) &&
      !samePath(parent, p.join(await common(repo), 'worktrees'), platform)
    ) {
      throw new HostError('conflict', t('worktree.notOfProject'))
    }
    await writeFile(p.join(dir, name), '', { flag: 'wx', mode: 0o600 })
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
  id?: string,
  confirmed = false,
): Promise<void> {
  const info = await lstat(folder)
  if (info.isDirectory() || (confirmed && info.isSymbolicLink())) {
    const name = marker(id)
    const linked = await verifyWorktreeDotGit(folder, platform)
    if (linked.ok) {
      const p = platform === 'win32' ? path.win32 : path.posix
      if (name) {
        const file = await lstat(p.join(linked.gitDir, name)).catch(() => null)
        if (file?.isFile()) return
        throw new HostError('conflict', t('worktree.notOfProject'))
      }
      const back = await readFile(p.join(linked.gitDir, 'gitdir'), 'utf8').catch(() => '')
      if (!samePath(p.resolve(linked.gitDir, back.trim()), p.join(folder, '.git'), platform)) {
        throw new HostError('conflict', t('worktree.notOfProject'))
      }
      if (current === branch) return
      const moves = await readRefLog(p.join(linked.gitDir, 'logs', 'HEAD'))
      if (moves?.some((move) => move.why.startsWith(`checkout: moving from ${branch} to `))) return
      // Renaming the checked out branch does not produce a checkout entry.
      let renamed = branch
      for (let i = 0; moves && i < moves.length; i++) {
        const { why, from, to } = moves[i]!
        if (why.startsWith('checkout: ')) break
        const change = /^Branch: renamed refs\/heads\/(.+) to refs\/heads\/(.+)$/i.exec(why)
        if (!change) continue
        if (change[1] !== renamed) break
        // Some Git versions log the deletion and creation separately.
        if (/^0+$/.test(to)) {
          const next = moves[++i]
          if (!next || next.why !== why || next.from || next.to !== from) break
        } else if (from !== to) break
        renamed = change[2]!
      }
      if (renamed === current) return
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
