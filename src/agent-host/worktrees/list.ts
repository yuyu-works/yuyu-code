// Lists Git worktrees with `git worktree list --porcelain -z`, falling back to line-based
// `--porcelain` on Git versions before 2.36 where `-z` is unsupported.

import { access, constants, lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import type { Platform } from '@shared/platform'
import { HostError } from '../errors'
import { findWindowsExecutable } from '../git/executable'
import type { ExecResult } from '../git/exec'
import { t } from '../i18n'
import { pathKey } from '../paths'
import { gitError, ok, type ListedWorktree } from './stale-entries'

const COMMIT_OID_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
// Git's parse-options.c prints `error: unknown switch `z'` in the C locale when `-z` is unsupported.
const UNKNOWN_Z_SWITCH_RE =
  /(?:^|\r?\n)\s*(?:error:\s*)?unknown\s+(?:switch|option)\s+[`'"]-?z['"`](?=\s|$)/

/** Re-probe `-z` periodically even if a wrapper/shim binary's own stat metadata did not change. */
export const LEGACY_WORKTREE_LIST_TTL_MS = 5 * 60_000
const MAX_CACHED_EXECUTABLES = 16

export interface GitBinaryIdentity {
  key: string
  fingerprint: string
}

interface LegacyBinaryEntry {
  fingerprint: string
  recordedAt: number
}

/** True only when `git worktree list --porcelain -z` failed because Git does not recognize `-z`. */
export function isUnknownWorktreeListZError(result: ExecResult): boolean {
  if (result.failure !== null || result.code !== 129) return false
  return UNKNOWN_Z_SWITCH_RE.test(result.stderr)
}

/** Parses `git worktree list --porcelain -z` NUL-delimited output. */
export function parseWorktreeListPorcelainZ(stdout: string): ListedWorktree[] {
  const listed: ListedWorktree[] = []
  let current: ListedWorktree | null = null
  for (const field of stdout.split('\0')) {
    if (field.startsWith('worktree ')) {
      current = {
        path: checkedPath(field.slice('worktree '.length)),
        head: null,
        branch: null,
        bare: false,
        detached: false,
        prunable: false,
        locked: false,
      }
      listed.push(current)
    } else if (current && field.startsWith('HEAD ')) {
      const oid = field.slice('HEAD '.length).trim()
      // All zeros is a branch without a commit.
      current.head = COMMIT_OID_RE.test(oid) && !/^0+$/.test(oid) ? oid : null
    } else if (current && field.startsWith('branch refs/heads/')) {
      current.branch = field.slice('branch refs/heads/'.length)
    } else if (current && field === 'bare') {
      current.bare = true
    } else if (current && field === 'detached') {
      current.detached = true
    } else if (current && (field === 'prunable' || field.startsWith('prunable '))) {
      current.prunable = true
    } else if (current && (field === 'locked' || field.startsWith('locked '))) {
      current.locked = true
    }
  }
  return listed
}

function unparseableListError(): HostError {
  return new HostError(
    'git_error',
    'git worktree list: output could not be parsed safely (a worktree path may contain a newline).',
  )
}

function checkedPath(value: string): string {
  if (!value || /[\r\n]/.test(value)) throw unparseableListError()
  return value
}

/**
 * Strictly parses line-based `git worktree list --porcelain` output (LF or CRLF).
 * Rejects malformed or ambiguous stanzas rather than returning a truncated or fabricated path,
 * because callers use the returned list to inspect and remove worktrees.
 */
export function parseWorktreeListPorcelain(stdout: string): ListedWorktree[] {
  if (stdout.includes('\0')) throw unparseableListError()
  const listed: ListedWorktree[] = []
  let current: ListedWorktree | null = null
  let sawKind = false
  let sawRef = false
  let sawPrunable = false

  const reset = (): void => {
    current = null
    sawKind = false
    sawRef = false
    sawPrunable = false
  }

  // Mixed endings can hide a trailing carriage return in a worktree path.
  const eol = stdout.includes('\r\n') ? '\r\n' : '\n'
  for (const line of stdout.split(eol)) {
    if (/[\r\n]/.test(line)) throw unparseableListError()
    if (line === '') {
      if (current !== null) {
        if (!sawKind) throw unparseableListError()
        reset()
      }
      continue
    }
    if (current === null) {
      if (!line.startsWith('worktree ')) throw unparseableListError()
      const worktreePath = line.slice('worktree '.length)
      if (worktreePath === '') throw unparseableListError()
      current = {
        path: worktreePath,
        head: null,
        branch: null,
        bare: false,
        detached: false,
        prunable: false,
        locked: false,
      }
      listed.push(current)
      continue
    }
    if (!sawKind) {
      if (line === 'bare') {
        current.bare = true
        sawKind = true
        continue
      }
      if (line.startsWith('HEAD ')) {
        const oid = line.slice('HEAD '.length)
        if (!COMMIT_OID_RE.test(oid)) throw unparseableListError()
        current.head = /^0+$/.test(oid) ? null : oid
        sawKind = true
        continue
      }
      throw unparseableListError()
    }
    if (!current.bare && !sawRef && !current.locked && !sawPrunable && line === 'detached') {
      current.detached = true
      sawRef = true
      continue
    }
    if (!current.bare && !sawRef && !current.locked && !sawPrunable && line.startsWith('branch ')) {
      const ref = line.slice('branch '.length)
      if (ref === '') throw unparseableListError()
      if (ref.startsWith('refs/heads/')) current.branch = ref.slice('refs/heads/'.length)
      sawRef = true
      continue
    }
    if (!current.locked && !sawPrunable && (line === 'locked' || line.startsWith('locked '))) {
      current.locked = true
      continue
    }
    if (!sawPrunable && (line === 'prunable' || line.startsWith('prunable '))) {
      current.prunable = true
      sawPrunable = true
      continue
    }
    throw unparseableListError()
  }

  if (current !== null && !sawKind) throw unparseableListError()
  return listed
}

async function isPosixExecutableFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath)
    if (!info.isFile()) return false
    await access(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

async function findPosixExecutable(name: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  if (name.includes('/')) {
    return (await isPosixExecutableFile(name)) ? name : null
  }
  const rawPath = env.PATH ?? ''
  for (const entry of rawPath.split(':')) {
    if (entry === '' || !path.posix.isAbsolute(entry)) continue
    const candidate = path.posix.join(entry, name)
    if (await isPosixExecutableFile(candidate)) return candidate
  }
  return null
}

/**
 * Resolves the `git` executable on `env.PATH` and fingerprints its target binary so an in-place
 * upgrade or PATH switch invalidates cached legacy-mode entries immediately.
 */
export async function resolveGitBinary(
  env: NodeJS.ProcessEnv,
  platform: Platform,
): Promise<GitBinaryIdentity> {
  const found =
    platform === 'win32'
      ? await findWindowsExecutable('git', env)
      : await findPosixExecutable('git', env)
  if (found === null) return { key: 'git', fingerprint: '' }
  const key = platform === 'win32' ? found.toLowerCase() : found
  try {
    const [info, real] = await Promise.all([stat(found), realpath(found).catch(() => found)])
    const fingerprint = `${real}\0${info.dev}\0${info.ino}\0${info.size}\0${info.mtimeMs}\0${info.ctimeMs}`
    return { key, fingerprint }
  } catch {
    return { key, fingerprint: '' }
  }
}

export interface WorktreeListerDeps {
  git: (cwd: string, args: string[], signal?: AbortSignal) => Promise<ExecResult>
  canonical: (value: string) => Promise<string>
  platform: Platform
  env: () => NodeJS.ProcessEnv
  now: () => number
  resolveBinary?: (env: NodeJS.ProcessEnv, platform: Platform) => Promise<GitBinaryIdentity>
  cacheTtlMs?: number
}

interface ListOptions {
  signal?: AbortSignal
  purpose?: 'display' | 'remove' | 'checkout'
}

/** A line in porcelain can be part of a path. Only the main worktree has no registration. */
async function verifyRegistrations(
  commonDir: string,
  listed: ListedWorktree[],
  platform: Platform,
): Promise<void> {
  const p = platform === 'win32' ? path.win32 : path.posix
  const folder = p.join(commonDir, 'worktrees')
  const records = await readdir(folder, { withFileTypes: true }).catch(
    async (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' && (await stat(commonDir)).isDirectory()) return []
      throw error
    },
  )
  if (records.length !== listed.length - 1) throw unparseableListError()
  const remaining = new Map(listed.map((item) => [pathKey(item.path, platform), item]))
  if (remaining.size !== listed.length) throw unparseableListError()
  remaining.delete(pathKey(listed[0]!.path, platform))

  for (const record of records) {
    if (!record.isDirectory()) throw unparseableListError()
    const dir = p.join(folder, record.name)
    const file = p.join(dir, 'gitdir')
    if (!(await lstat(file)).isFile()) throw unparseableListError()
    // Drop only the terminator, never a line embedded in the path.
    const pointer = checkedPath((await readFile(file, 'utf8')).replace(/\r?\n$/, ''))
    if (p.basename(pointer) !== '.git') throw unparseableListError()
    const target = p.dirname(p.resolve(dir, pointer))
    const key = pathKey(target, platform)
    const item = remaining.get(key)
    if (!item || item.bare || (!item.detached && !item.branch)) throw unparseableListError()
    remaining.delete(key)
    // Before Git 2.31 a locked worktree looks like any other one in porcelain.
    item.locked = await lstat(p.join(dir, 'locked')).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return false
        throw error
      },
    )
    item.path = target
  }
}

/**
 * Lists a repository's worktrees using `-z` when supported, remembering per Git executable when
 * `-z` is rejected as an unknown switch and re-enabling `-z` automatically after Git is upgraded.
 */
export function createWorktreeLister(
  deps: WorktreeListerDeps,
): (projectPath: string, options?: ListOptions) => Promise<ListedWorktree[]> {
  const legacyExecutables = new Map<string, LegacyBinaryEntry>()
  const resolveBinary = deps.resolveBinary ?? resolveGitBinary
  const cacheTtlMs = deps.cacheTtlMs ?? LEGACY_WORKTREE_LIST_TTL_MS

  function rememberLegacy(binary: GitBinaryIdentity): void {
    legacyExecutables.delete(binary.key)
    legacyExecutables.set(binary.key, {
      fingerprint: binary.fingerprint,
      recordedAt: deps.now(),
    })
    if (legacyExecutables.size > MAX_CACHED_EXECUTABLES) {
      legacyExecutables.delete(legacyExecutables.keys().next().value!)
    }
  }

  async function listWithoutZ(
    projectPath: string,
    { signal, purpose = 'display' }: ListOptions,
  ): Promise<ListedWorktree[]> {
    const fallback = await deps.git(projectPath, ['worktree', 'list', '--porcelain'], signal)
    if (!ok(fallback)) throw gitError('git worktree list', fallback)
    let listed: ListedWorktree[]
    try {
      listed = parseWorktreeListPorcelain(fallback.stdout)
    } catch (error) {
      if (purpose === 'remove') throw new HostError('git_error', t('worktree.gitTooOldToRemove'))
      throw error
    }
    if (purpose !== 'remove' && listed.length === 1) return listed

    const common = await deps.git(projectPath, ['rev-parse', '--git-common-dir'], signal)
    if (common.failure === 'killed' || common.failure === 'timeout') {
      throw gitError('git rev-parse', common)
    }
    try {
      if (!ok(common)) throw unparseableListError()
      const raw = checkedPath(common.stdout.replace(/\r?\n$/, ''))
      const p = deps.platform === 'win32' ? path.win32 : path.posix
      const verified = listed.map((entry) => ({ ...entry }))
      await verifyRegistrations(p.resolve(projectPath, raw), verified, deps.platform)
      return verified
    } catch {
      if (purpose === 'remove') throw new HostError('git_error', t('worktree.gitTooOldToRemove'))
      if (purpose === 'checkout') throw unparseableListError()
      // A display-only listing can still be useful if registration files are unreadable.
    }
    return listed
  }

  return async function listWorktrees(projectPath, options = {}) {
    const { signal } = options
    checkedPath(projectPath)
    let resolvedBinary: GitBinaryIdentity | undefined
    let skipZ = false
    if (legacyExecutables.size > 0) {
      resolvedBinary = await resolveBinary(deps.env(), deps.platform)
      const cached = legacyExecutables.get(resolvedBinary.key)
      if (cached) {
        const fresh =
          cached.fingerprint === resolvedBinary.fingerprint &&
          deps.now() - cached.recordedAt < cacheTtlMs
        if (fresh) {
          skipZ = true
        } else {
          legacyExecutables.delete(resolvedBinary.key)
        }
      }
    }

    let listed: ListedWorktree[]
    if (skipZ) {
      listed = await listWithoutZ(projectPath, options)
    } else {
      const result = await deps.git(projectPath, ['worktree', 'list', '--porcelain', '-z'], signal)
      if (ok(result)) {
        listed = parseWorktreeListPorcelainZ(result.stdout)
      } else if (isUnknownWorktreeListZError(result)) {
        const binary = resolvedBinary ?? (await resolveBinary(deps.env(), deps.platform))
        rememberLegacy(binary)
        listed = await listWithoutZ(projectPath, options)
      } else {
        throw gitError('git worktree list', result)
      }
    }

    return Promise.all(
      listed.map(async (entry) => ({
        ...entry,
        path: checkedPath(await deps.canonical(entry.path).catch(() => entry.path)),
      })),
    )
  }
}
