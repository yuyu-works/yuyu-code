// Helpers for fast worktree creation: parallel checkout configuration via `GIT_CONFIG_*`,
// bounded pre-check concurrency, and single-pass pre-add snapshots.

import { lstat, mkdir, readFile, stat } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import type { Platform } from '@shared/platform'
import { mapLimit } from '../map-limit'
import { samePath } from '../paths'
import type { ListedWorktree } from './stale-entries'
import type { WorktreeRequest } from './api'
import { branchFromTemplate, checkWorktreeBranch, nameWithSuffix, slugOf } from './names'
import { TASK_FOLDER_CONCURRENCY } from './task-folder'

export const MIN_PARALLEL_CHECKOUT_CPUS = 4
export const MAX_CHECKOUT_WORKERS = 8
/** Caps in-flight pre-check git commands below the 6-slot local git pool to prevent queue timeouts. */
export const PRECHECK_COMMAND_LIMIT = 4
/** Matches an explicit `checkout.workers` setting or any `includeIf` conditional include rule. */
export const CHECKOUT_WORKERS_CONFIG_RE = '^(checkout\\.workers$|includeif\\.)'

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
 * does not set `GIT_CONFIG`, `checkout.workers`, or any `includeIf` override. Prior
 * `GIT_CONFIG_COUNT` entries are preserved verbatim and the new entry is appended at the end.
 */
export function parallelCheckoutEnv(
  baseEnv: NodeJS.ProcessEnv | undefined,
  workers: number,
): NodeJS.ProcessEnv | undefined {
  if (!Number.isFinite(workers) || workers <= 1) return undefined
  if (baseEnv?.GIT_CONFIG !== undefined) return undefined
  if (
    baseEnv?.GIT_CONFIG_PARAMETERS &&
    /(?:checkout\.workers|includeif\.)/i.test(baseEnv.GIT_CONFIG_PARAMETERS)
  ) {
    return undefined
  }
  const normalized = Math.trunc(workers)
  const existing = Number.parseInt(baseEnv?.GIT_CONFIG_COUNT ?? '0', 10)
  const count = Number.isInteger(existing) && existing >= 0 ? existing : 0
  const overlay: NodeJS.ProcessEnv = {}
  for (let i = 0; i < count; i++) {
    const key = baseEnv?.[`GIT_CONFIG_KEY_${i}`]
    const value = baseEnv?.[`GIT_CONFIG_VALUE_${i}`]
    const lower = key?.toLowerCase()
    if (lower === 'checkout.workers' || lower?.startsWith('includeif.')) return undefined
    if (key !== undefined) overlay[`GIT_CONFIG_KEY_${i}`] = key
    if (value !== undefined) overlay[`GIT_CONFIG_VALUE_${i}`] = value
  }
  overlay.GIT_CONFIG_COUNT = String(count + 1)
  overlay[`GIT_CONFIG_KEY_${count}`] = 'checkout.workers'
  overlay[`GIT_CONFIG_VALUE_${count}`] = String(normalized)
  return overlay
}

/** Simple FIFO semaphore limiting concurrent leaf operations (such as pre-check git commands). */
export function createConcurrencyGate(limit: number) {
  let active = 0
  const waiters: Array<() => void> = []
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (active >= limit) {
      await new Promise<void>((resolve) => waiters.push(resolve))
    }
    active += 1
    try {
      return await run()
    } finally {
      active -= 1
      waiters.shift()?.()
    }
  }
}

/** Groups entries sharing a key while preserving original encounter order across and within groups. */
export function groupEntriesByKey<T>(entries: readonly T[], keyOf: (entry: T) => string): T[][] {
  const groups: T[][] = []
  const byKey = new Map<string, T[]>()
  for (const entry of entries) {
    const key = keyOf(entry)
    let bucket = byKey.get(key)
    if (!bucket) {
      bucket = []
      byKey.set(key, bucket)
      groups.push(bucket)
    }
    bucket.push(entry)
  }
  return groups
}

/**
 * Reads `git worktree list`, retrying once on transient failure. Returns `null` only when another
 * process is mid-write on a worktree record (`unreadableRe`), allowing `runWorktreeAdd` to retry
 * beside it; any other persistent failure throws before touching disk.
 */
export async function readWorktreeListWithRetry(
  read: () => Promise<ListedWorktree[]>,
  unreadableRe: RegExp,
): Promise<ListedWorktree[] | null> {
  try {
    return await read()
  } catch {
    try {
      return await read()
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      if (unreadableRe.test(text)) return null
      throw error
    }
  }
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
 * Probes candidate repositories with `resolveCurrentOrDefaultBase`, matching 0.2.17 candidate
 * selection: a repository is admitted only when `resolveCurrentOrDefaultBase` resolves non-null
 * without throwing. Explicit base refs are resolved later for selected repositories only.
 */
export async function probeCreateRepositories(input: {
  targets: readonly string[]
  resolveCurrentOrDefaultBase(repo: string): Promise<{ base: string; baseOid: string } | null>
}): Promise<string[]> {
  const probed = await mapLimit(input.targets, TASK_FOLDER_CONCURRENCY, async (repo) => {
    try {
      return (await input.resolveCurrentOrDefaultBase(repo)) !== null ? repo : null
    } catch {
      return null
    }
  })
  return probed.filter((repo): repo is string => repo !== null)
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
export async function stoppedMidway(
  worktreePath: string,
  platform: Platform,
  lane = false,
): Promise<boolean> {
  const linked = await verifyWorktreeDotGit(worktreePath, platform)
  if (!linked.ok) return true
  const p = platform === 'win32' ? path.win32 : path.posix
  const markers = ['rebase-merge', 'rebase-apply', 'BISECT_START']
  if (lane) {
    markers.push('MERGE_HEAD', 'MERGE_AUTOSTASH', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'sequencer')
  }
  for (const name of markers) {
    if (await exists(p.join(linked.gitDir, name))) return true
  }
  return false
}

/**
 * True when `git worktree add -b <branch>` stderr reports that this exact branch name already
 * exists, ignoring collisions on unrelated branch names printed by a failing hook.
 */
export function isBranchMadeMeanwhileError(
  stderr: string,
  branch: string,
  platform: Platform,
): boolean {
  const norm = (value: string): string =>
    platform === 'darwin' || platform === 'win32' ? value.toLowerCase() : value
  const wanted = norm(branch)
  for (const match of stderr.matchAll(/a branch named '([^'\r\n]+)' already exists/gi)) {
    if (norm(match[1]!) === wanted) return true
  }
  for (const match of stderr.matchAll(
    /cannot lock ref 'refs\/heads\/([^'\r\n]+)':[^\r\n]*(?:File exists|reference already exists)/gi,
  )) {
    if (norm(match[1]!) === wanted) return true
  }
  return false
}

/**
 * True when `git worktree add` already printed its C-locale `HEAD is now at <oid>` checkout line,
 * meaning Git created the branch and checked out files before a post-checkout hook failed.
 */
export function hasWorktreeCheckedOut(stdout: string): boolean {
  return /^HEAD is now at [0-9a-f]+\b/m.test(stdout)
}

/**
 * Distinguishes a pre-add branch collision (branch existed before `git worktree add -b` ran)
 * from a post-checkout hook failure that happened to emit a branch-exists error after checkout.
 */
export async function isPreAddBranchCollision(input: {
  branch: string
  stdout: string
  stderr: string
  platform: Platform
  branchExistedBefore: boolean
  branchExistsNow(): Promise<boolean>
}): Promise<boolean> {
  if (!isBranchMadeMeanwhileError(input.stderr, input.branch, input.platform)) return false
  if (hasWorktreeCheckedOut(input.stdout)) return false
  if (input.branchExistedBefore) return true
  return input.branchExistsNow()
}

export async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isDirectory()
  } catch {
    return false
  }
}

export async function dotGitKind(
  folder: string,
  platform: Platform,
): Promise<'directory' | 'file' | null> {
  const p = platform === 'win32' ? path.win32 : path.posix
  try {
    const info = await stat(p.join(folder, '.git'))
    if (info.isDirectory()) return 'directory'
    if (info.isFile()) return 'file'
    return null
  } catch {
    return null
  }
}

/**
 * Makes the folder, or returns false when something is there. Only one caller can make it, so
 * creates that run at the same time, in this process or another, never share a folder and
 * undoing a failed one never removes another's worktree.
 */
export async function claimFolder(folder: string): Promise<boolean> {
  try {
    await mkdir(folder)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
}

export function wantedBranch(
  request: Pick<WorktreeRequest, 'branch' | 'text' | 'template' | 'type' | 'issue'>,
  random: () => string,
): string {
  if (request.branch !== undefined && request.branch.trim() !== '') {
    return checkWorktreeBranch(request.branch.trim())
  }
  const slug = slugOf(request.text) || `session-${random().slice(0, 6)}`
  return checkWorktreeBranch(
    branchFromTemplate(request.template, { slug, type: request.type, issue: request.issue }),
  )
}

/** The names to try for a new branch, in order: as wanted, numbered, then with random hex. */
export function* branchCandidates(
  wanted: string,
  maxSuffix: number,
  randomSuffixes: number,
  random: () => string,
): Generator<string> {
  yield wanted
  for (let n = 2; n <= maxSuffix; n++) yield nameWithSuffix(wanted, String(n))
  for (let n = 0; n < randomSuffixes; n++) yield nameWithSuffix(wanted, random().slice(0, 6))
}
