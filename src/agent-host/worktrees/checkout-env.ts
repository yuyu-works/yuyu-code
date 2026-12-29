// Helpers for fast worktree creation: parallel checkout configuration via `GIT_CONFIG_*` and
// single-pass pre-add snapshots that avoid redundant `git for-each-ref` and `git worktree list`.

import { lstat, readFile, stat } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import type { Platform } from '@shared/platform'
import { mapLimit } from '../map-limit'
import { pathKey, samePath } from '../paths'
import type { ListedWorktree } from './stale-entries'
import { TASK_FOLDER_CONCURRENCY } from './task-folder'

export const MIN_PARALLEL_CHECKOUT_CPUS = 4
export const MAX_CHECKOUT_WORKERS = 8

export interface ResolvedBaseInfo {
  base: string
  baseOid: string
  matchedPreferred: boolean
}

export interface SnapshotPreAdd {
  branchExistedBefore: boolean
  worktreeRegisteredBefore: boolean
  dirExistedBefore: boolean
}

/** Uses `cpus - 2` capped at 8, and disables parallel checkout (`1`) on machines with < 4 CPUs. */
export function defaultCheckoutWorkers(cpus = availableParallelism()): number {
  if (!Number.isFinite(cpus) || cpus < MIN_PARALLEL_CHECKOUT_CPUS) return 1
  return Math.min(Math.trunc(cpus) - 2, MAX_CHECKOUT_WORKERS)
}

/**
 * Returns a `GIT_CONFIG_*` overlay appending `checkout.workers` when `workers > 1` and `baseEnv`
 * does not already declare a `checkout.workers` override. Prior `GIT_CONFIG_COUNT` entries are
 * preserved verbatim and the new entry is appended at the end.
 */
export function parallelCheckoutEnv(
  baseEnv: NodeJS.ProcessEnv | undefined,
  workers: number,
): NodeJS.ProcessEnv | undefined {
  if (!Number.isFinite(workers) || workers <= 1) return undefined
  if (baseEnv?.GIT_CONFIG_PARAMETERS && /checkout\.workers/i.test(baseEnv.GIT_CONFIG_PARAMETERS)) {
    return undefined
  }
  const normalized = Math.trunc(workers)
  const existing = Number.parseInt(baseEnv?.GIT_CONFIG_COUNT ?? '0', 10)
  const count = Number.isInteger(existing) && existing >= 0 ? existing : 0
  const overlay: NodeJS.ProcessEnv = {}
  for (let i = 0; i < count; i++) {
    const key = baseEnv?.[`GIT_CONFIG_KEY_${i}`]
    const value = baseEnv?.[`GIT_CONFIG_VALUE_${i}`]
    if (key?.toLowerCase() === 'checkout.workers') return undefined
    if (key !== undefined) overlay[`GIT_CONFIG_KEY_${i}`] = key
    if (value !== undefined) overlay[`GIT_CONFIG_VALUE_${i}`] = value
  }
  overlay.GIT_CONFIG_COUNT = String(count + 1)
  overlay[`GIT_CONFIG_KEY_${count}`] = 'checkout.workers'
  overlay[`GIT_CONFIG_VALUE_${count}`] = String(normalized)
  return overlay
}

export function preAddFromSnapshot(input: {
  branchKey: string
  targetPath: string
  canonicalTarget: string
  localBranches: ReadonlySet<string>
  listed: readonly ListedWorktree[] | null
  dirExistedBefore: boolean
  platform: Platform
}): SnapshotPreAdd {
  const {
    branchKey,
    targetPath,
    canonicalTarget,
    localBranches,
    listed,
    dirExistedBefore,
    platform,
  } = input
  const worktreeRegisteredBefore =
    listed === null
      ? true
      : listed
          .slice(1)
          .some(
            (entry) =>
              samePath(entry.path, canonicalTarget, platform) ||
              samePath(entry.path, targetPath, platform),
          )
  return {
    branchExistedBefore: localBranches.has(branchKey),
    worktreeRegisteredBefore,
    dirExistedBefore,
  }
}

/**
 * Probes candidate repositories once and retains each resolved base so `createTaskFolder` and
 * `createSingle` reuse the result without repeating `resolveCurrentOrDefaultBase`.
 */
export async function probeCreateRepositories(input: {
  targets: readonly string[]
  explicitBase: string | undefined
  platform: Platform
  isInsideWorkTree(repo: string): Promise<boolean>
  resolveExplicitBase(repo: string, base: string): Promise<{ base: string; baseOid: string } | null>
  resolveCurrentOrDefaultBase(repo: string): Promise<{ base: string; baseOid: string } | null>
}): Promise<{ validRepos: string[]; probedBases: Map<string, ResolvedBaseInfo> }> {
  const { targets, explicitBase, platform } = input
  const probedBases = new Map<string, ResolvedBaseInfo>()
  const probed = await mapLimit(targets, TASK_FOLDER_CONCURRENCY, async (repo) => {
    try {
      if (explicitBase !== undefined) {
        const [insideResult, matchedResult] = await Promise.allSettled([
          input.isInsideWorkTree(repo),
          input.resolveExplicitBase(repo, explicitBase),
        ])
        if (insideResult.status === 'rejected' || !insideResult.value) return null
        if (matchedResult.status === 'fulfilled') {
          if (matchedResult.value !== null) {
            probedBases.set(pathKey(repo, platform), {
              ...matchedResult.value,
              matchedPreferred: true,
            })
            return repo
          }
          const resolved = await input.resolveCurrentOrDefaultBase(repo)
          if (resolved === null) return null
          probedBases.set(pathKey(repo, platform), { ...resolved, matchedPreferred: false })
          return repo
        }
        // Keep the repository in `validRepos` if it is otherwise usable, without caching a base,
        // so `resolveRepoBase` re-reads the explicit base and surfaces the error instead of
        // silently omitting a repository from the task folder.
        return (await input.resolveCurrentOrDefaultBase(repo)) !== null ? repo : null
      }
      const resolved = await input.resolveCurrentOrDefaultBase(repo)
      if (resolved === null) return null
      probedBases.set(pathKey(repo, platform), { ...resolved, matchedPreferred: false })
      return repo
    } catch {
      return null
    }
  })
  return { validRepos: probed.filter((repo): repo is string => repo !== null), probedBases }
}

/** Normalizes a project-relative repository path with `/` separators; null if absolute or escaping. */
export function normalizeRelativeRepoPath(value: string): string | null {
  if (value.includes('\0')) return null
  const slashed = value.replace(/\\/g, '/')
  if (slashed.startsWith('/') || /^[A-Za-z]:/.test(slashed)) return null
  const segments = slashed.split('/').filter((segment) => segment !== '' && segment !== '.')
  if (segments.length === 0 || segments.includes('..')) return null
  return segments.join('/')
}

/** True when a `.git` file's `gitdir:` pointer targets a linked worktree rather than a submodule. */
export function isWorktreeGitdirPointer(pointer: string): boolean {
  const normalized = pointer.replace(/\\/g, '/').replace(/\/+$/, '')
  return /(?:^|\/)worktrees\/[^/]+$/i.test(normalized)
}

export async function snapshotPreAdd(input: {
  branchKey: string
  targetPath: string
  canonicalOrResolved(target: string): Promise<string>
  localBranches: ReadonlySet<string>
  listed: readonly ListedWorktree[] | null
  dirExistedBefore: boolean
  platform: Platform
}): Promise<SnapshotPreAdd> {
  return preAddFromSnapshot({
    branchKey: input.branchKey,
    targetPath: input.targetPath,
    canonicalTarget: await input.canonicalOrResolved(input.targetPath),
    localBranches: input.localBranches,
    listed: input.listed,
    dirExistedBefore: input.dirExistedBefore,
    platform: input.platform,
  })
}

/** Extracts the raw `gitdir:` target from a linked worktree `.git` file, stripping UTF-8 BOM. */
export function parseDotGitPointer(content: string): string | null {
  const firstLine =
    content
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/, 1)[0]
      ?.trim() ?? ''
  const match = /^gitdir:\s*(.+)$/i.exec(firstLine)
  const target = match?.[1]?.trim() ?? ''
  return target === '' ? null : target
}

/**
 * Resolves a Git-reported path (from `.git` `gitdir:` or `git rev-parse`) against `baseDir`,
 * normalizing Windows backslashes, mixed separators, relative pointers, and MSYS `/c/...` paths.
 */
export function resolveGitPath(baseDir: string, rawPath: string, platform: Platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix
  let cleaned = rawPath.replace(/^\uFEFF/, '').trim()
  if (platform === 'win32') {
    const msys = /^\/([A-Za-z])(?:\/(.*))?$/.exec(cleaned)
    if (msys) {
      cleaned = `${msys[1]!.toUpperCase()}:/${msys[2] ?? ''}`
    }
  }
  return p.resolve(baseDir, cleaned)
}

/** Verifies that `worktreePath` holds a valid linked-worktree `.git` file pointing to an existing directory. */
export async function verifyWorktreeDotGit(
  worktreePath: string,
  platform: Platform,
): Promise<{ ok: true; gitDir: string } | { ok: false; reason: string }> {
  const p = platform === 'win32' ? path.win32 : path.posix
  const dotGit = p.join(worktreePath, '.git')
  let info
  try {
    info = await lstat(dotGit)
  } catch {
    return { ok: false, reason: `Worktree at ${worktreePath} is missing .git metadata.` }
  }
  if (!info.isFile()) {
    return {
      ok: false,
      reason: `Worktree at ${worktreePath} does not contain a linked .git pointer file.`,
    }
  }
  let content: string
  try {
    content = await readFile(dotGit, 'utf8')
  } catch {
    return { ok: false, reason: `Could not read .git metadata at ${worktreePath}.` }
  }
  const pointer = parseDotGitPointer(content)
  if (pointer === null) {
    return { ok: false, reason: `Worktree .git file at ${worktreePath} has no gitdir pointer.` }
  }
  const gitDir = resolveGitPath(worktreePath, pointer, platform)
  try {
    const dirInfo = await stat(gitDir)
    if (!dirInfo.isDirectory()) {
      return {
        ok: false,
        reason: `Worktree gitdir ${gitDir} referenced by ${worktreePath} is not a directory.`,
      }
    }
  } catch {
    return {
      ok: false,
      reason: `Worktree gitdir ${gitDir} referenced by ${worktreePath} does not exist.`,
    }
  }
  return { ok: true, gitDir }
}

export async function exists(target: string): Promise<boolean> {
  try {
    await lstat(target)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return false
    throw error
  }
}

/**
 * A rebase or bisect stopped on its way has a commit of its own checked out, which tells nothing
 * about the branch it goes back to.
 */
export async function stoppedMidway(worktreePath: string, platform: Platform): Promise<boolean> {
  const linked = await verifyWorktreeDotGit(worktreePath, platform)
  if (!linked.ok) return true
  const p = platform === 'win32' ? path.win32 : path.posix
  for (const name of ['rebase-merge', 'rebase-apply', 'BISECT_START']) {
    if (await exists(p.join(linked.gitDir, name))) return true
  }
  return false
}
