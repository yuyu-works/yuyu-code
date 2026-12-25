// The git and file system side of a session's worktree: creating it with its branch, inspecting
// what removing it would lose, and removing or recreating it. Nothing here fetches, removes
// changes the user was not shown, or changes the repository's config.

import { createHash, randomBytes } from 'node:crypto'
import { devNull } from 'node:os'
import {
  access,
  constants,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rmdir,
  stat,
  unlink,
} from 'node:fs/promises'
import path from 'node:path'
import { branchFormatProblem, normalizeWorktreeBaseBranch } from '@shared/branch-name'
import type {
  LooseCommits,
  WorktreeKeptRepository,
  WorktreeRepositoryInspection,
  WorktreeRepositoryRecord,
} from '@shared/git'
import type { Platform } from '@shared/platform'
import { HostError, invalidParams, isHostError, notFound } from '../errors'
import {
  commandFailureText,
  failureText,
  GIT_TIMEOUT_MS,
  type Exec,
  type ExecResult,
} from '../git/exec'
import { t } from '../i18n'
import { mapLimit } from '../map-limit'
import { canonicalizePath, folderName, isAbsolutePath, isInside, pathKey, samePath } from '../paths'
import { processControl, type ProcessControl } from '../process-tree'
import { writeFileAtomic, type WorktreeRecord } from '../storage'
import {
  HiddenWorkError,
  worktreeOutOfReach,
  worktreeUnsettled,
  type AddRepositoryRequest,
  type BranchRename,
  type LinkedWorktreeResolution,
  type RecreateWorktreeOptions,
  type RemoveWorktreeOptions,
  type RemoveWorktreeResult,
  type RepositoryBase,
  type WorktreeGit,
  type WorktreeInspection,
  type WorktreeRequest,
} from './api'
import { copyLocalFiles } from './copy'
import { findHiddenWork } from './inside'
import { readRefLog } from './ref-log'
import {
  branchFromTemplate,
  checkWorktreeBase,
  checkWorktreeBranch,
  cleanSlug,
  folderNameFor,
  insideRoot,
  nameWithSuffix,
  slugOf,
} from './names'
import { runSetup } from './setup'
import {
  computeTaskFolderLayout,
  countContainerExtraFiles,
  formatTooManyReposMessage,
  groupByNestingLayers,
  inferTaskFolderProjectRoot,
  removeContainerSafely,
  resolveAddedRepositoryPath,
  resolveRequestedRepositories,
  selectWorktreeRepositories,
  sharePlainProjectEntries,
  sortDeepestFirst,
  TASK_FOLDER_CONCURRENCY,
  taskFolderNameFor,
} from './task-folder'
import { countUncommitted, fileNotIn } from './unlisted'
import { YUYU_HOME_FOLDER } from '@shared/storage'

/** Checking out a large repository takes a while. */
export const WORKTREE_ADD_TIMEOUT_MS = 300_000
export const WORKTREE_REMOVE_TIMEOUT_MS = 120_000
const MAX_SUFFIX = 100
/** Names tried with random hex once every numbered one is taken. */
const RANDOM_SUFFIXES = 5
/** How often a create goes on with another name after Git found the one it chose taken. */
const MAX_LOST_NAMES = 20
/** What `git worktree add -b` says, in the C locale, when the branch was made meanwhile. */
const BRANCH_MADE_MEANWHILE_RE =
  /a branch named .* already exists|cannot lock ref .*(?:File exists|reference already exists)/i
/** Room for the pairs of several hundred worktrees with a few targets and two checks each. */
const MERGE_CHECK_CACHE_SIZE = 4096
const DEFAULT_REMOVE_RETRY_DELAYS_MS = [100, 200, 400, 800] as const
/** Begins the name of the folder in the project's `.git` that a worktree's new entry is made with. */
const STAND_IN = 'yuyu-relink-'
const RETRYABLE_WORKTREE_REMOVE_RE =
  /permission denied|resource busy|ebusy|directory not empty|failed to delete|unable to unlink|being used by another process/i

interface TakenNames {
  local: Set<string>
  remote: string[]
}

export interface WorktreeGitDeps {
  exec: Exec
  platform: Platform
  homeDir: string
  control?: ProcessControl
  now?: () => number
  /** Hex for a branch without a usable slug. */
  random?: () => string
  /** 遇到 Windows EBUSY 等临时占用时的重试退避间隔（毫秒），测试中可缩短。 */
  removeRetryDelaysMs?: readonly number[]
  /** 可选路径规范化实现，默认使用 fs.realpath；测试模拟跨平台路径时可注入。 */
  realpath?: (value: string) => Promise<string>
  /** 可选读取目录 `.git` 指针文件的实现，默认读取磁盘文件；测试可注入。 */
  readDotGitPointer?: (dir: string) => Promise<string | null>
  log?: (level: 'info' | 'warn' | 'error', message: string) => void
}

const COMMIT_OID_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/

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

export interface ListedWorktree {
  path: string
  head: string | null
  branch: string | null
  bare: boolean
  detached: boolean
  prunable: boolean
  locked: boolean
}

/** Reads what `git worktree list --porcelain -z` prints, the main worktree first. */
export function parseWorktreeList(stdout: string): ListedWorktree[] {
  const listed: ListedWorktree[] = []
  let current: ListedWorktree | null = null
  for (const field of stdout.split('\0')) {
    if (field.startsWith('worktree ')) {
      current = {
        path: field.slice('worktree '.length),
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
      current.head = COMMIT_OID_RE.test(oid) ? oid : null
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

/** Normalizes a project-relative repository path with `/` separators; null if absolute or escaping. */
function normalizeRelativeRepoPath(value: string): string | null {
  if (value.includes('\0')) return null
  const slashed = value.replace(/\\/g, '/')
  if (slashed.startsWith('/') || /^[A-Za-z]:/.test(slashed)) return null
  const segments = slashed.split('/').filter((segment) => segment !== '' && segment !== '.')
  if (segments.length === 0 || segments.includes('..')) return null
  return segments.join('/')
}

/** True when a `.git` file's `gitdir:` pointer targets a linked worktree rather than a submodule. */
function isWorktreeGitdirPointer(pointer: string): boolean {
  const normalized = pointer.replace(/\\/g, '/').replace(/\/+$/, '')
  return /(?:^|\/)worktrees\/[^/]+$/i.test(normalized)
}

function gitError(label: string, result: ExecResult): HostError {
  return new HostError('git_error', commandFailureText(label, result))
}

function ok(result: ExecResult): boolean {
  return result.failure === null && result.code === 0
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createWorktreeGit(deps: WorktreeGitDeps): WorktreeGit {
  const { exec, platform, homeDir } = deps
  const p = platform === 'win32' ? path.win32 : path.posix
  const control = deps.control ?? processControl(platform)
  const now = deps.now ?? Date.now
  const random = deps.random ?? (() => randomBytes(3).toString('hex'))
  const removeRetryDelaysMs = deps.removeRetryDelaysMs ?? DEFAULT_REMOVE_RETRY_DELAYS_MS
  // Paths in a worktree of a deep project easily pass MAX_PATH on Windows.
  const longPaths = platform === 'win32' ? ['-c', 'core.longpaths=true'] : []

  const sleep = (ms: number): Promise<void> =>
    ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms))

  function isRetryableWorktreeRemoveError(result: ExecResult): boolean {
    const text = `${result.stderr}\n${result.stdout}`
    // 显式被 git worktree lock 锁定的工作树绝不重试或绕过。
    if (/is locked/i.test(text)) return false
    return RETRYABLE_WORKTREE_REMOVE_RE.test(text)
  }

  async function resolveRepoRoot(targetPath: string): Promise<{
    canonicalPath: string
    canonicalRepoRoot: string
    isSubdir: boolean
  }> {
    const topRes = await git(targetPath, ['rev-parse', '--show-toplevel']).catch(() => null)
    const resolvedTop =
      topRes && ok(topRes) && topRes.stdout.trim() !== ''
        ? resolveGitPath(targetPath, topRes.stdout.trim(), platform)
        : null
    const canonicalPath = await canonical(targetPath).catch(() => p.resolve(targetPath))
    const canonicalTop = resolvedTop
      ? await canonical(resolvedTop).catch(() => resolvedTop)
      : canonicalPath
    const isSubdir = isInside(canonicalPath, canonicalTop, platform)
    return {
      canonicalPath,
      canonicalRepoRoot: isSubdir ? canonicalTop : canonicalPath,
      isSubdir,
    }
  }

  /**
   * Checks whether an unregistered leftover directory on disk is safe to delete.
   * Never deletes symlinks, the project/repo root, or any ancestor; only allows directories
   * inside a task-folder container, Kettu's managed worktree roots, or carrying a gitdir pointer.
   */
  async function isSafeLeftoverDir(
    repoPath: string,
    targetPath: string,
    containerRoot?: string,
  ): Promise<boolean> {
    let info
    try {
      info = await lstat(targetPath)
    } catch {
      return false
    }
    if (!info.isDirectory() || info.isSymbolicLink()) return false
    const { canonicalPath: canonicalRepo, canonicalRepoRoot } = await resolveRepoRoot(repoPath)
    const canonicalTarget = await canonical(targetPath).catch(() => p.resolve(targetPath))
    if (
      samePath(canonicalTarget, canonicalRepo, platform) ||
      isInside(canonicalRepo, canonicalTarget, platform) ||
      samePath(canonicalTarget, canonicalRepoRoot, platform) ||
      isInside(canonicalRepoRoot, canonicalTarget, platform)
    ) {
      return false
    }
    // 1. Inside the task-folder container.
    if (containerRoot) {
      const canonicalContainer = await canonical(containerRoot).catch(() => containerRoot)
      if (isInside(canonicalTarget, canonicalContainer, platform)) return true
    }
    // 2. Inside Yuyu Code's default managed worktree roots (beside the repo root or ~/.yuyu/worktrees).
    const repoName = folderName(canonicalRepoRoot, platform)
    const besideRoot = p.join(p.dirname(canonicalRepoRoot), `${repoName}-worktrees`)
    const canonicalHome = await canonical(homeDir).catch(() => homeDir)
    const homeRoot = p.join(canonicalHome, YUYU_HOME_FOLDER, 'worktrees')
    if (
      isInside(canonicalTarget, besideRoot, platform) ||
      isInside(canonicalTarget, homeRoot, platform)
    ) {
      return true
    }
    // 3. Custom worktree root: verify the directory holds a linked worktree `.git` pointer file.
    try {
      const dotGit = p.join(canonicalTarget, '.git')
      const dotGitInfo = await lstat(dotGit)
      if (dotGitInfo.isFile()) {
        const content = await readFile(dotGit, 'utf8')
        if (content.trimStart().startsWith('gitdir:')) return true
      }
    } catch {
      // ignore
    }
    return false
  }

  async function removeRegisteredWorktreeWithRetry(
    repoPath: string,
    worktreePath: string,
    force: readonly string[],
    containerRoot?: string,
  ): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const result = await git(
        repoPath,
        [...longPaths, 'worktree', 'remove', ...force, '--', worktreePath],
        WORKTREE_REMOVE_TIMEOUT_MS,
      )
      if (ok(result)) return
      if (!isRetryableWorktreeRemoveError(result)) {
        throw gitError('git worktree remove', result)
      }
      // Windows 上 git worktree remove 可能已注销 Git 登记但因目录句柄占用而 rmdir 失败；
      // 若已不在 listWorktrees 中且目录仍在，改走安全残留目录清理（自带 EBUSY 重试）。
      const stillListed = (await listWorktrees(repoPath))
        .slice(1)
        .some((entry) => samePath(entry.path, worktreePath, platform))
      if (!stillListed) {
        if (await isSafeLeftoverDir(repoPath, worktreePath, containerRoot)) {
          await removeContainerSafely(worktreePath, platform, {
            retryDelaysMs: removeRetryDelaysMs,
          })
          return
        }
        if (!(await isDirectory(worktreePath))) return
        throw gitError('git worktree remove', result)
      }
      if (attempt >= removeRetryDelaysMs.length) {
        throw gitError('git worktree remove', result)
      }
      await sleep(removeRetryDelaysMs[attempt]!)
    }
  }

  const worktreeHasSubmodules = async (worktreePath: string): Promise<boolean> => {
    const linked = await verifyWorktreeDotGit(worktreePath, platform)
    return linked.ok && (await exists(p.join(linked.gitDir, 'modules')))
  }

  const assertWorktreeCleanBeforeForcedRemoval = async (worktreePath: string): Promise<void> => {
    const status = await git(worktreePath, [
      '-c',
      'core.fsmonitor=false',
      '-c',
      `core.hooksPath=${devNull}`,
      'status',
      '--porcelain',
      '--untracked-files=normal',
      '--ignore-submodules=none',
    ])
    if (!ok(status)) throw gitError('git status', status)
    if (status.stdout !== '') {
      throw new HostError('conflict', t('worktree.changedSinceInspected'))
    }
  }

  /**
   * Git refuses to remove a worktree with submodules without --force, which also skips its own last
   * look for changes, so that look is made here. Only for a cleanup that has looked inside.
   */
  const forceForSubmodules = async (
    folder: string,
    { checkHiddenWork }: Pick<RemoveWorktreeOptions, 'checkHiddenWork'>,
  ): Promise<readonly string[]> => {
    if (!checkHiddenWork || !(await worktreeHasSubmodules(folder))) return []
    await assertWorktreeCleanBeforeForcedRemoval(folder)
    return ['--force']
  }

  const git = (cwd: string, args: string[], timeoutMs = GIT_TIMEOUT_MS): Promise<ExecResult> =>
    exec('git', args, { cwd, timeoutMs })

  const realpathFn = deps.realpath ?? realpath
  const canonical = (value: string): Promise<string> =>
    canonicalizePath(value, platform, realpathFn)

  async function readDotGitPointer(dir: string): Promise<string | null> {
    if (deps.readDotGitPointer) return deps.readDotGitPointer(dir)
    try {
      const dotGit = p.join(dir, '.git')
      const info = await lstat(dotGit)
      if (!info.isFile()) return null
      const content = await readFile(dotGit, 'utf8')
      return parseDotGitPointer(content)
    } catch {
      return null
    }
  }

  async function resolveCommit(cwd: string, rev: string): Promise<string | null> {
    if (rev === '' || rev.includes('\0')) return null
    const result = await git(cwd, [
      'rev-parse',
      '--verify',
      '--quiet',
      '--end-of-options',
      `${rev}^{commit}`,
    ])
    if (result.failure === null && result.code === 1) return null
    if (!ok(result)) throw gitError('git rev-parse', result)
    return result.stdout.trim() || null
  }

  async function branchHead(cwd: string, branch: string): Promise<string | null> {
    return resolveCommit(cwd, `refs/heads/${branch}`)
  }

  /** Branch names on any local or remote ref, folded on case-insensitive file systems. */
  async function takenNames(cwd: string): Promise<TakenNames> {
    const result = await git(cwd, [
      'for-each-ref',
      '--format=%(refname)',
      'refs/heads/',
      'refs/remotes/',
    ])
    if (!ok(result)) throw gitError('git for-each-ref', result)
    const local = new Set<string>()
    const remote: string[] = []
    for (const ref of result.stdout.split('\n')) {
      if (ref.startsWith('refs/heads/')) local.add(fold(ref.slice('refs/heads/'.length)))
      else if (ref.startsWith('refs/remotes/')) remote.push(fold(ref.slice('refs/remotes/'.length)))
    }
    return { local, remote }
  }

  // A ref whose name differs only in case is the same loose ref file on macOS and Windows.
  function fold(name: string): string {
    return platform === 'darwin' || platform === 'win32' ? name.toLowerCase() : name
  }

  function onRemote(taken: TakenNames, name: string): boolean {
    const key = fold(name)
    return taken.remote.some((ref) => ref.endsWith(`/${key}`))
  }

  function isTaken(
    taken: TakenNames,
    name: string,
    byPullRequest: ((branch: string) => boolean) | undefined,
  ): boolean {
    return taken.local.has(fold(name)) || onRemote(taken, name) || (byPullRequest?.(name) ?? false)
  }

  /** Whether the branch has an upstream in git's config, as a push with `-u` sets. */
  async function hasUpstream(cwd: string, branch: string): Promise<boolean> {
    for (const key of ['remote', 'merge']) {
      const result = await git(cwd, ['config', '--get', `branch.${branch}.${key}`])
      if (result.failure === null && result.code === 1) continue
      if (!ok(result)) throw gitError('git config', result)
      return true
    }
    return false
  }

  async function isDirectory(target: string): Promise<boolean> {
    try {
      return (await stat(target)).isDirectory()
    } catch {
      return false
    }
  }

  /**
   * Whether a folder is gone for sure: the one it was in can be read and does not have it. Failing
   * to see it says nothing, as on a drive that is not connected or without the permission. What was
   * in `container` may be gone along with it.
   */
  async function isGoneForSure(target: string, container?: string): Promise<boolean> {
    const parent = p.dirname(target)
    try {
      await lstat(target)
      return false
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false
    }
    try {
      if ((await readdir(parent)).includes(p.basename(target))) return false
      // Nobody deleted it from a folder closed to the user, as a mount point without its drive is.
      await access(parent, constants.W_OK)
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || container === undefined)
        return false
      return isInside(target, container, platform) && isGoneForSure(parent, container)
    }
  }

  /**
   * The folder that may be gone along with a worktree: the one Kettu makes for worktrees beside the
   * project or in the home folder, else the task folder. One the user chose may be on a drive.
   */
  async function containerOf(
    projectPath: string,
    record: WorktreeRecord,
  ): Promise<string | undefined> {
    const root = p.dirname(record.path)
    const home = p.join(await canonical(homeDir).catch(() => homeDir), YUYU_HOME_FOLDER)
    if (isInside(root, p.join(home, 'worktrees'), platform)) return home
    const beside = /^(.+)-worktrees$/.exec(p.basename(root))
    if (beside) {
      const project = p.join(p.dirname(root), beside[1]!)
      for (const folder of [projectPath, ...(record.repositories ?? []).map((item) => item.repo)]) {
        const real = await canonicalOrResolved(folder)
        if (samePath(real, project, platform) || isInside(real, project, platform)) return root
      }
    }
    return record.repositories?.length ? record.path : undefined
  }

  async function dotGitKind(folder: string): Promise<'directory' | 'file' | null> {
    try {
      const info = await stat(p.join(folder, '.git'))
      if (info.isDirectory()) return 'directory'
      if (info.isFile()) return 'file'
      return null
    } catch {
      return null
    }
  }

  async function enclosingModuleRootsFor(folder: string): Promise<string[]> {
    const rev = await git(folder, ['rev-parse', '--absolute-git-dir', '--git-common-dir']).catch(
      () => null,
    )
    if (!rev || !ok(rev)) return []
    const lines = rev.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
    const roots: string[] = []
    const seen = new Set<string>()
    for (const raw of lines.slice(0, 2)) {
      const candidate = p.join(resolveGitPath(folder, raw, platform), 'modules')
      if (!(await isDirectory(candidate))) continue
      const resolved = await canonical(candidate).catch(() => null)
      if (resolved === null) continue
      const key = pathKey(resolved, platform)
      if (seen.has(key)) continue
      seen.add(key)
      roots.push(resolved)
    }
    return roots
  }

  /**
   * Verifies that an explicitly requested repository path inside `canonicalOwnerRoot` is a real
   * Git repository or submodule root (not a plain subfolder, linked worktree, or external gitdir).
   */
  async function isValidExplicitProjectRepo(
    resolved: string,
    canonicalOwnerRoot: string,
    getEnclosingModuleRoots: () => Promise<string[]>,
  ): Promise<boolean> {
    if (!(await isDirectory(resolved))) return false
    const entryKind = await dotGitKind(resolved)
    if (entryKind === null) return false

    const rev = await git(resolved, [
      'rev-parse',
      '--show-toplevel',
      '--absolute-git-dir',
      '--git-common-dir',
    ]).catch(() => null)
    if (!rev || !ok(rev)) return false

    const lines = rev.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
    if (lines.length < 3) return false

    const [rawTopLevel, rawGitDir, rawCommonDir] = lines
    const resolveFromRepo = (value: string): string => resolveGitPath(resolved, value, platform)
    const [canonicalTop, canonicalGitDir, canonicalCommonDir] = await Promise.all([
      canonical(resolveFromRepo(rawTopLevel!)).catch(() => null),
      canonical(resolveFromRepo(rawGitDir!)).catch(() => null),
      canonical(resolveFromRepo(rawCommonDir!)).catch(() => null),
    ])
    if (canonicalTop === null || canonicalGitDir === null || canonicalCommonDir === null) {
      return false
    }

    if (!samePath(canonicalTop, resolved, platform)) return false
    if (!samePath(canonicalGitDir, canonicalCommonDir, platform)) return false
    if (isInside(canonicalGitDir, canonicalOwnerRoot, platform)) return true
    if (entryKind === 'file') {
      const moduleRoots = await getEnclosingModuleRoots()
      if (moduleRoots.some((root) => isInside(canonicalGitDir, root, platform))) return true
    }
    return false
  }

  async function listWorktrees(projectPath: string): Promise<ListedWorktree[]> {
    const result = await git(projectPath, ['worktree', 'list', '--porcelain', '-z'])
    if (!ok(result)) throw gitError('git worktree list', result)
    const listed = parseWorktreeList(result.stdout)
    return Promise.all(
      listed.map(async (entry) => ({
        ...entry,
        path: await canonical(entry.path).catch(() => entry.path),
      })),
    )
  }

  /**
   * 通过真实 Git 元数据校验目标目录是否为有效的 linked worktree：
   * 1. 利用 `git rev-parse --show-toplevel --absolute-git-dir --git-common-dir` 区分主工作树/submodule 与 linked worktree；
   * 2. 利用 `git worktree list --porcelain -z` 交叉核验该目录仍有效登记在主仓中，并读取主仓路径、分支与 HEAD；
   * 3. 识别断裂或脱离登记的 `.git` worktree 指针，返回 `invalid` 避免静默错绑或误建项目。
   */
  async function resolveLinkedWorktree(targetPath: string): Promise<LinkedWorktreeResolution> {
    const requestedPath = await canonical(targetPath).catch(() => p.resolve(targetPath))
    const rev = await git(requestedPath, [
      'rev-parse',
      '--show-toplevel',
      '--absolute-git-dir',
      '--git-common-dir',
    ])
    if (!ok(rev)) {
      const pointer = await readDotGitPointer(requestedPath)
      if (pointer !== null && isWorktreeGitdirPointer(pointer)) {
        return {
          kind: 'invalid',
          reason: 'The .git pointer refers to a missing or broken Git worktree.',
        }
      }
      if (/not a git repository:\s*.*worktrees[\\/][^\\/\r\n]+[\\/]?$/im.test(rev.stderr)) {
        return {
          kind: 'invalid',
          reason: 'The Git worktree metadata is missing or broken.',
        }
      }
      return { kind: 'not_linked_worktree' }
    }

    const lines = rev.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
    if (lines.length < 3) return { kind: 'not_linked_worktree' }
    const [rawTopLevel, rawGitDir, rawCommonDir] = lines
    const resolveFromRequested = (value: string): string =>
      resolveGitPath(requestedPath, value, platform)
    const [toplevel, gitDir, commonDir] = await Promise.all([
      canonical(resolveFromRequested(rawTopLevel!)).catch(() => resolveFromRequested(rawTopLevel!)),
      canonical(resolveFromRequested(rawGitDir!)).catch(() => resolveFromRequested(rawGitDir!)),
      canonical(resolveFromRequested(rawCommonDir!)).catch(() =>
        resolveFromRequested(rawCommonDir!),
      ),
    ])

    // 主工作树或 submodule 的 gitDir 与 commonDir 相同，均不属于 linked worktree。
    if (samePath(gitDir, commonDir, platform)) {
      return { kind: 'not_linked_worktree' }
    }
    if (!isInside(gitDir, commonDir, platform)) {
      return {
        kind: 'invalid',
        reason: 'The Git worktree metadata does not match its common repository directory.',
      }
    }

    let listed: ListedWorktree[]
    try {
      listed = await listWorktrees(toplevel)
    } catch (error) {
      return {
        kind: 'invalid',
        reason: error instanceof Error ? error.message : String(error),
      }
    }
    if (listed.length === 0) {
      return {
        kind: 'invalid',
        reason: 'Git did not report any registered worktrees for this repository.',
      }
    }
    const mainEntry = listed[0]!
    const matched = listed.slice(1).find((entry) => samePath(entry.path, toplevel, platform))
    if (!matched) {
      if (samePath(mainEntry.path, toplevel, platform)) {
        return { kind: 'not_linked_worktree' }
      }
      return {
        kind: 'invalid',
        reason:
          'This folder is not registered as an active linked worktree in its main repository.',
      }
    }
    if (matched.prunable) {
      return {
        kind: 'invalid',
        reason: 'This linked worktree is marked prunable in Git metadata.',
      }
    }

    const branch = matched.detached ? null : matched.branch
    const headOid = matched.head ?? (await resolveCommit(toplevel, 'HEAD').catch(() => null))
    const defaultResolved = mainEntry.bare
      ? null
      : await resolveDefaultBase(mainEntry.path).catch(() => null)
    let base: string
    let baseOid: string | null
    if (defaultResolved !== null) {
      base = defaultResolved.base
      baseOid = defaultResolved.baseOid
      if (headOid !== null) {
        const mb = await git(mainEntry.path, ['merge-base', defaultResolved.baseOid, headOid])
        const mergedOid = ok(mb) ? mb.stdout.trim() : ''
        if (COMMIT_OID_RE.test(mergedOid)) baseOid = mergedOid
      }
    } else {
      base = branch ?? 'HEAD'
      baseOid = headOid
    }

    return {
      kind: 'linked_worktree',
      mainRepoPath: mainEntry.path,
      worktreePath: matched.path,
      requestedPath,
      branch,
      headOid,
      base,
      baseOid,
      bareMain: mainEntry.bare,
    }
  }

  async function rootFor(projectPath: string, root: string | null): Promise<string> {
    if (root !== null) {
      await mkdir(root, { recursive: true })
      return canonical(root)
    }
    const name = folderName(projectPath, platform)
    const beside = p.join(p.dirname(projectPath), `${name}-worktrees`)
    try {
      await mkdir(beside, { recursive: true })
      await access(beside, constants.W_OK)
      return await canonical(beside)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EACCES' && code !== 'EPERM' && code !== 'EROFS') throw error
    }
    const hash = createHash('sha256')
      .update(pathKey(projectPath, platform))
      .digest('hex')
      .slice(0, 8)
    const fallback = p.join(homeDir, YUYU_HOME_FOLDER, 'worktrees', `${name}-${hash}`)
    await mkdir(fallback, { recursive: true })
    return canonical(fallback)
  }

  async function symbolicRefShort(cwd: string, ref: string): Promise<string | null> {
    const result = await git(cwd, ['symbolic-ref', '--quiet', '--short', ref])
    if (!ok(result)) return null
    const value = result.stdout.trim()
    return value === '' ? null : value
  }

  async function isInsideWorkTree(cwd: string): Promise<boolean> {
    const result = await git(cwd, ['rev-parse', '--is-inside-work-tree'])
    return ok(result) && result.stdout.trim() === 'true'
  }

  async function pickLocalOrRemote(
    repo: string,
    branchName: string,
    remote: string | null,
  ): Promise<{ base: string; baseOid: string } | null> {
    const localRef = `refs/heads/${branchName}`
    const remoteRef = remote !== null ? `refs/remotes/${remote}/${branchName}` : null
    const [localOid, remoteOid] = await Promise.all([
      resolveCommit(repo, localRef),
      remoteRef !== null ? resolveCommit(repo, remoteRef) : Promise.resolve(null),
    ])
    if (localOid !== null && remoteOid !== null && remote !== null) {
      if (localOid === remoteOid) {
        return { base: branchName, baseOid: localOid }
      }
      // Prefer the remote-tracking ref when the local default branch is stale behind it.
      if (await isAncestor(repo, localOid, remoteOid).catch(() => false)) {
        return { base: `${remote}/${branchName}`, baseOid: remoteOid }
      }
      // Keep unpushed local commits when the local default branch is strictly ahead of remote.
      if (await isAncestor(repo, remoteOid, localOid).catch(() => false)) {
        return { base: branchName, baseOid: localOid }
      }
      return { base: `${remote}/${branchName}`, baseOid: remoteOid }
    }
    if (remoteOid !== null && remote !== null) {
      return { base: `${remote}/${branchName}`, baseOid: remoteOid }
    }
    if (localOid !== null) {
      return { base: branchName, baseOid: localOid }
    }
    return null
  }

  async function primaryRemote(repo: string): Promise<string | null> {
    const remotesResult = await git(repo, ['remote'])
    const remotes = ok(remotesResult)
      ? remotesResult.stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0)
      : []
    return remotes.includes('origin') ? 'origin' : remotes.length === 1 ? remotes[0]! : null
  }

  /**
   * Resolves a repository's default branch ref and commit: primary remote `HEAD`, then `main`,
   * then `master`, falling back to current `HEAD` branch or commit. Returns `null` outside a
   * committed Git repository.
   */
  async function resolveDefaultBase(
    repo: string,
  ): Promise<{ base: string; baseOid: string } | null> {
    if (!(await isInsideWorkTree(repo))) return null

    const remote = await primaryRemote(repo)

    if (remote !== null) {
      const symResult = await git(repo, ['symbolic-ref', '--quiet', `refs/remotes/${remote}/HEAD`])
      if (ok(symResult)) {
        const target = symResult.stdout.trim()
        const prefix = `refs/remotes/${remote}/`
        if (target.startsWith(prefix)) {
          const branchName = target.slice(prefix.length)
          if (branchName !== '') {
            const found = await pickLocalOrRemote(repo, branchName, remote)
            if (found) return found
          }
        }
      }
    }

    for (const candidate of ['main', 'master']) {
      const found = await pickLocalOrRemote(repo, candidate, remote)
      if (found) return found
    }

    const headBranch = await symbolicRefShort(repo, 'HEAD')
    if (headBranch) {
      const branchOid = await resolveCommit(repo, `refs/heads/${headBranch}`)
      if (branchOid !== null) return { base: headBranch, baseOid: branchOid }
    }

    const headOid = await resolveCommit(repo, 'HEAD')
    if (headOid !== null) return { base: 'HEAD', baseOid: headOid }

    return null
  }

  /**
   * Resolves the repository's currently checked-out branch (e.g. `dev`) when HEAD points to a
   * committed branch, falling back cleanly to `resolveDefaultBase` when HEAD is detached or on an
   * unborn branch. Returns `null` outside a committed Git repository.
   */
  async function resolveCurrentOrDefaultBase(
    repo: string,
  ): Promise<{ base: string; baseOid: string } | null> {
    if (!(await isInsideWorkTree(repo))) return null

    const headBranch = await symbolicRefShort(repo, 'HEAD')
    if (headBranch) {
      const branchOid = await resolveCommit(repo, `refs/heads/${headBranch}`)
      if (branchOid !== null) return { base: headBranch, baseOid: branchOid }
    }

    return resolveDefaultBase(repo)
  }

  /**
   * Validates and resolves an explicit base branch/ref against the repository's refs.
   * Resolves `HEAD` to the checked-out branch name when on a branch (keeping `'HEAD'` when
   * detached), prefers local branches (`refs/heads/...`), then remote-tracking refs, then
   * tags/commits via `rev-parse`.
   */
  async function resolveExplicitBase(
    repo: string,
    rawBase: string,
  ): Promise<{ base: string; baseOid: string } | null> {
    const checked = checkWorktreeBase(rawBase)
    if (checked === 'HEAD') {
      const headBranch = await symbolicRefShort(repo, 'HEAD')
      if (headBranch) {
        const branchOid = await resolveCommit(repo, `refs/heads/${headBranch}`)
        if (branchOid !== null) return { base: headBranch, baseOid: branchOid }
      }
      const headOid = await resolveCommit(repo, 'HEAD')
      return headOid !== null ? { base: 'HEAD', baseOid: headOid } : null
    }
    if (checked.startsWith('refs/')) {
      const oid = await resolveCommit(repo, checked)
      return oid !== null ? { base: checked, baseOid: oid } : null
    }
    const localOid = await resolveCommit(repo, `refs/heads/${checked}`)
    if (localOid !== null) return { base: checked, baseOid: localOid }

    const remoteDirectOid = await resolveCommit(repo, `refs/remotes/${checked}`)
    if (remoteDirectOid !== null) return { base: checked, baseOid: remoteDirectOid }

    const remote = await primaryRemote(repo)
    if (remote !== null) {
      const remotePrefixed = `${remote}/${checked}`
      const remoteOid = await resolveCommit(repo, `refs/remotes/${remotePrefixed}`)
      if (remoteOid !== null) return { base: remotePrefixed, baseOid: remoteOid }
    }

    const fallbackOid = await resolveCommit(repo, checked)
    return fallbackOid !== null ? { base: checked, baseOid: fallbackOid } : null
  }

  async function defaultBase(projectPath: string): Promise<string | null> {
    const resolved = await resolveDefaultBase(projectPath)
    return resolved?.base ?? null
  }

  /**
   * Resolves the base ref for one repository inside a task folder: prefers `preferred` when
   * supplied, then falls back to the repository's currently checked-out branch (or default branch
   * when detached).
   */
  async function resolveRepoBase(
    repo: string,
    preferred?: string,
  ): Promise<{ base: string; baseOid: string; matchedPreferred: boolean }> {
    if (preferred !== undefined) {
      const matched = await resolveExplicitBase(repo, preferred)
      if (matched !== null) return { ...matched, matchedPreferred: true }
    }

    const resolved = await resolveCurrentOrDefaultBase(repo)
    if (resolved !== null) return { ...resolved, matchedPreferred: false }

    throw invalidParams(t('worktree.repoUnborn', { path: repo }))
  }

  function wantedBranch(
    request: Pick<WorktreeRequest, 'branch' | 'text' | 'template' | 'type' | 'issue'>,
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
  function* branchCandidates(wanted: string): Generator<string> {
    yield wanted
    for (let n = 2; n <= MAX_SUFFIX; n++) yield nameWithSuffix(wanted, String(n))
    for (let n = 0; n < RANDOM_SUFFIXES; n++) yield nameWithSuffix(wanted, random().slice(0, 6))
  }

  /**
   * Makes the folder, or returns false when something is there. Only one caller can make it, so
   * creates that run at the same time, in this process or another, never share a folder and
   * undoing a failed one never removes another's worktree.
   */
  async function claimFolder(folder: string): Promise<boolean> {
    try {
      await mkdir(folder)
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
      throw error
    }
  }

  /** Folders Git lists as worktrees, which it refuses to reuse even once they are gone from disk. */
  async function registeredFolders(repo: string): Promise<string[]> {
    const listed = await listWorktrees(repo).catch(() => [])
    return listed.slice(1).map((entry) => entry.path)
  }

  interface WorktreePreAddState {
    branchExistedBefore: boolean
    worktreeRegisteredBefore: boolean
    dirExistedBefore: boolean
  }

  interface RollbackWorktreeTarget extends WorktreePreAddState {
    repo: string
    path: string
    baseOid: string
    worktreeAddSucceeded: boolean
    restoreEmptyDir?: boolean
  }

  async function canonicalOrResolved(targetPath: string): Promise<string> {
    try {
      return await canonical(targetPath)
    } catch {
      const parent = p.dirname(targetPath)
      if (parent === targetPath) return p.resolve(targetPath)
      return p.join(await canonicalOrResolved(parent), p.basename(targetPath))
    }
  }

  async function hasLocalBranch(repoPath: string, branch: string): Promise<boolean> {
    const result = await git(repoPath, ['for-each-ref', '--format=%(refname)', 'refs/heads/'])
    // Fail closed so rollback never deletes a branch unless we proved it did not exist beforehand.
    if (!ok(result)) return true
    const key = fold(branch)
    for (const ref of result.stdout.split(/\r?\n/)) {
      if (ref.startsWith('refs/heads/') && fold(ref.slice('refs/heads/'.length)) === key) {
        return true
      }
    }
    return false
  }

  async function captureWorktreePreAddState(
    repoPath: string,
    branch: string,
    targetPath: string,
  ): Promise<WorktreePreAddState> {
    const canonicalTarget = await canonicalOrResolved(targetPath)
    const [branchExistedBefore, listedBefore, dirExistedBefore] = await Promise.all([
      hasLocalBranch(repoPath, branch).catch(() => true),
      listWorktrees(repoPath).catch(() => null),
      exists(targetPath).catch(() => true),
    ])
    const worktreeRegisteredBefore =
      listedBefore === null
        ? true
        : listedBefore
            .slice(1)
            .some(
              (entry) =>
                samePath(entry.path, canonicalTarget, platform) ||
                samePath(entry.path, targetPath, platform),
            )
    return { branchExistedBefore, worktreeRegisteredBefore, dirExistedBefore }
  }

  /**
   * Rolls back a single `git worktree add -b` attempt (including when a `post-checkout` hook fails
   * after Git already registered the worktree and created the branch). Only removes a registration
   * and branch proven to belong to this attempt, leaving pre-existing branches and unrelated
   * worktrees untouched.
   */
  async function rollbackAttemptedWorktree(
    target: RollbackWorktreeTarget,
    branch: string,
    options: { containerRoot?: string; ownedRoot?: string } = {},
  ): Promise<void> {
    const canonicalRepo = await canonical(target.repo).catch(() => p.resolve(target.repo))
    const canonicalTarget = await canonicalOrResolved(target.path)
    const listed = await listWorktrees(target.repo).catch(() => null)
    const findOwnWorktree = (
      entries: readonly ListedWorktree[] | null,
    ): ListedWorktree | undefined =>
      entries
        ?.slice(1)
        .find(
          (entry) =>
            !samePath(entry.path, canonicalRepo, platform) &&
            (samePath(entry.path, canonicalTarget, platform) ||
              samePath(entry.path, target.path, platform)),
        )

    const ownWorktree = findOwnWorktree(listed)
    const ownWorktreeOwned =
      !target.worktreeRegisteredBefore &&
      ownWorktree !== undefined &&
      (ownWorktree.branch === branch ||
        (ownWorktree.branch === null && ownWorktree.head === target.baseOid))

    const checkedOutElsewhere =
      listed === null
        ? true
        : listed.some(
            (entry) =>
              entry !== ownWorktree && entry.branch !== null && fold(entry.branch) === fold(branch),
          )

    // Verify branch ownership before unregistering the worktree so we never delete a pre-existing
    // or concurrently created branch when `git worktree add -b` failed before registering ours.
    const branchHeadBeforeDelete = await branchHead(target.repo, branch).catch(() => null)
    const branchOwnedByAttempt =
      !target.branchExistedBefore &&
      !checkedOutElsewhere &&
      branchHeadBeforeDelete !== null &&
      ((ownWorktreeOwned && ownWorktree?.branch === branch) ||
        (target.worktreeAddSucceeded && branchHeadBeforeDelete === target.baseOid))

    let worktreeRemoved = !ownWorktreeOwned
    if (ownWorktreeOwned && ownWorktree) {
      const removed = await git(
        target.repo,
        [...longPaths, 'worktree', 'remove', '--force', '--', ownWorktree.path],
        WORKTREE_REMOVE_TIMEOUT_MS,
      ).catch(() => null)
      if (removed && ok(removed)) {
        worktreeRemoved = true
      } else {
        // Fallback when `worktree remove` fails (e.g. missing `.git` pointer or Windows EBUSY):
        // safely remove our directory first, then retry removing the stale entry.
        const ownedRoot = options.ownedRoot ?? options.containerRoot
        if (await isSafeLeftoverDir(target.repo, ownWorktree.path, ownedRoot)) {
          await removeContainerSafely(ownWorktree.path, platform, {
            retryDelaysMs: removeRetryDelaysMs,
          }).catch(() => {})
        }
        const retryRemove = await git(
          target.repo,
          [...longPaths, 'worktree', 'remove', '--force', '--', ownWorktree.path],
          WORKTREE_REMOVE_TIMEOUT_MS,
        ).catch(() => null)
        if (retryRemove && ok(retryRemove)) {
          worktreeRemoved = true
        } else {
          const afterDirClean = await listWorktrees(target.repo).catch(() => null)
          const stillOwn = afterDirClean === null ? ownWorktree : findOwnWorktree(afterDirClean)
          if (!stillOwn) {
            worktreeRemoved = true
          } else if (!(await exists(ownWorktree.path).catch(() => true))) {
            await dropEntry(target.repo, ownWorktree.path).catch(() => {})
            const afterDrop = await listWorktrees(target.repo).catch(() => null)
            worktreeRemoved = afterDrop !== null && findOwnWorktree(afterDrop) === undefined
          }
        }
      }
    } else if (
      !target.worktreeRegisteredBefore &&
      ownWorktree === undefined &&
      (!target.dirExistedBefore || target.restoreEmptyDir) &&
      (await isSafeLeftoverDir(target.repo, target.path, options.containerRoot))
    ) {
      await removeContainerSafely(target.path, platform, {
        retryDelaysMs: removeRetryDelaysMs,
      }).catch(() => {})
    }

    if (
      target.restoreEmptyDir &&
      worktreeRemoved &&
      !(await exists(target.path).catch(() => true))
    ) {
      await mkdir(target.path, { recursive: true }).catch(() => {})
    }

    if (branchOwnedByAttempt && worktreeRemoved) {
      // Re-check HEAD right before deleting so a concurrently moved branch is never dropped.
      const currentHead = await branchHead(target.repo, branch).catch(() => null)
      if (currentHead === branchHeadBeforeDelete) {
        await git(target.repo, ['branch', '-D', '--', branch]).catch(() => {})
      }
    }
  }

  async function createSingle(request: WorktreeRequest): Promise<WorktreeRecord> {
    const project = request.projectPath
    const {
      canonicalPath: canonicalProject,
      canonicalRepoRoot,
      isSubdir,
    } = await resolveRepoRoot(project)
    const repoRoot = isSubdir ? canonicalRepoRoot : project

    let base: string
    let baseOid: string
    if (request.base === undefined) {
      const resolved = await resolveCurrentOrDefaultBase(repoRoot)
      if (resolved === null) throw invalidParams(t('worktree.repoUnborn', { path: project }))
      base = resolved.base
      baseOid = resolved.baseOid
    } else {
      const resolved = await resolveExplicitBase(repoRoot, request.base)
      if (resolved === null)
        throw invalidParams(t('worktree.baseNotFound', { base: JSON.stringify(request.base) }))
      base = resolved.base
      baseOid = resolved.baseOid
    }

    const wanted = wantedBranch(request)
    const root = await rootFor(repoRoot, request.root)
    const taken = await takenNames(repoRoot)
    const registered = await registeredFolders(repoRoot)
    let lost = 0

    for (const branch of branchCandidates(wanted)) {
      checkWorktreeBranch(branch)
      if (isTaken(taken, branch, request.takenByPullRequest)) continue
      const folder = p.join(root, folderNameFor(branch, platform))
      if (!insideRoot(root, folder, platform)) throw invalidParams(t('worktree.outsideRoot'))
      if (registered.some((entry) => samePath(entry, folder, platform))) continue
      if (!(await claimFolder(folder))) continue
      const preAdd = await captureWorktreePreAddState(repoRoot, branch, folder)
      const attempt: RollbackWorktreeTarget = {
        repo: repoRoot,
        path: folder,
        baseOid,
        ...preAdd,
        dirExistedBefore: false,
        worktreeAddSucceeded: false,
      }
      const result = await git(
        repoRoot,
        [...longPaths, 'worktree', 'add', '-b', branch, '--', folder, baseOid],
        WORKTREE_ADD_TIMEOUT_MS,
      )
      if (!ok(result)) {
        await rollbackAttemptedWorktree(attempt, branch, { ownedRoot: root })
        // Only an empty folder goes, so nothing written there is lost.
        await rmdir(folder).catch(() => {})
        if (BRANCH_MADE_MEANWHILE_RE.test(result.stderr) && ++lost <= MAX_LOST_NAMES) continue
        throw gitError('git worktree add', result)
      }
      attempt.worktreeAddSucceeded = true
      try {
        const canonicalFolder = await canonical(folder)
        attempt.path = canonicalFolder
        const verified = await verifyWorktreeDotGit(canonicalFolder, platform)
        if (!verified.ok) {
          throw new HostError('git_error', verified.reason)
        }
        if (isSubdir) {
          const rel = p.relative(canonicalRepoRoot, canonicalProject)
          const mappedCwd = p.join(canonicalFolder, rel)
          await mkdir(mappedCwd, { recursive: true })
          const canonicalCwd = await canonical(mappedCwd).catch(() => mappedCwd)
          return { path: canonicalFolder, cwd: canonicalCwd, branch, base, baseOid }
        }
        return { path: canonicalFolder, branch, base, baseOid }
      } catch (error) {
        await rollbackAttemptedWorktree(attempt, branch, { ownedRoot: root })
        throw error
      }
    }
    throw new HostError(
      'conflict',
      t('worktree.namesTaken', { first: wanted, last: `${wanted}-${MAX_SUFFIX}` }),
    )
  }

  async function rollbackTaskFolder(
    container: string,
    branch: string,
    attempted: readonly RollbackWorktreeTarget[],
  ): Promise<void> {
    const ordered = sortDeepestFirst(attempted, (entry) => entry.path, platform)
    for (const entry of ordered) {
      await rollbackAttemptedWorktree(entry, branch, { containerRoot: container })
    }
    await removeContainerSafely(container, platform, {
      retryDelaysMs: removeRetryDelaysMs,
    }).catch(() => {})
  }

  async function createTaskFolder(
    request: WorktreeRequest,
    ownerRoot: string,
    allProjectRepos: readonly string[],
    validRepos: readonly string[],
    requestedCanonical: readonly string[] | undefined,
    lost = 0,
  ): Promise<WorktreeRecord> {
    const selection = selectWorktreeRepositories({
      available: validRepos,
      requested: requestedCanonical,
      setting: request.defaultRepositories,
      platform,
    })
    if (!selection.ok) {
      if (selection.reason === 'too_many') {
        throw invalidParams(
          formatTooManyReposMessage({
            baseMessage: t('worktree.tooManyRepos'),
            available: validRepos,
            projectRoot: ownerRoot,
            platform,
          }),
        )
      }
      if (selection.reason === 'invalid' && selection.invalidPath) {
        const isKnownUnborn = allProjectRepos.some((repo) =>
          samePath(repo, selection.invalidPath!, platform),
        )
        throw invalidParams(
          isKnownUnborn
            ? t('worktree.repoUnborn', { path: selection.invalidPath })
            : t('worktree.repoNotInProject', { path: selection.invalidPath }),
        )
      }
      throw invalidParams(t('worktree.noValidRepos'))
    }

    const selected = selection.selected
    const explicitBase = request.base !== undefined ? checkWorktreeBase(request.base) : undefined
    const givenBases = new Map<string, RepositoryBase>()
    for (const given of request.repositoryBases ?? []) {
      const repo = await canonical(given.repo).catch(() => given.repo)
      if (!selected.some((entry) => samePath(entry, repo, platform))) {
        throw invalidParams(t('worktree.repoNotInProject', { path: given.repo }))
      }
      givenBases.set(pathKey(repo, platform), given)
    }
    const resolvedBases = await mapLimit(selected, TASK_FOLDER_CONCURRENCY, async (repo) => {
      const given = givenBases.get(pathKey(repo, platform))
      if (given === undefined) return { repo, ...(await resolveRepoBase(repo, explicitBase)) }
      const baseOid = await resolveCommit(repo, checkWorktreeBase(given.baseOid))
      if (baseOid === null) {
        const missing = t('worktree.baseNotFound', { base: JSON.stringify(given.baseOid) })
        throw invalidParams(`${repo}: ${missing}`)
      }
      return { repo, base: checkWorktreeBase(given.base), baseOid, matchedPreferred: true }
    })
    if (explicitBase !== undefined && !resolvedBases.some((entry) => entry.matchedPreferred)) {
      throw invalidParams(t('worktree.baseNotFound', { base: JSON.stringify(request.base) }))
    }
    const baseByKey = new Map(resolvedBases.map((entry) => [pathKey(entry.repo, platform), entry]))

    const wanted = wantedBranch(request)
    const root = await rootFor(ownerRoot, request.root)
    const projectName = folderName(ownerRoot, platform)
    const takenList = await mapLimit(selected, TASK_FOLDER_CONCURRENCY, (repo) => takenNames(repo))
    const registered = (
      await mapLimit(selected, TASK_FOLDER_CONCURRENCY, (repo) => registeredFolders(repo))
    ).flat()

    let chosenBranch: string | null = null
    let container: string | null = null
    for (const branch of branchCandidates(wanted)) {
      checkWorktreeBranch(branch)
      if (takenList.some((taken) => isTaken(taken, branch, request.takenByPullRequest))) continue
      const candidate = p.join(root, taskFolderNameFor(projectName, branch, platform))
      if (!insideRoot(root, candidate, platform)) throw invalidParams(t('worktree.outsideRoot'))
      if (
        registered.some(
          (entry) => samePath(entry, candidate, platform) || isInside(entry, candidate, platform),
        )
      ) {
        continue
      }
      if (!(await claimFolder(candidate))) continue
      chosenBranch = branch
      container = candidate
      break
    }
    if (chosenBranch === null || container === null) {
      throw new HostError(
        'conflict',
        t('worktree.namesTaken', { first: wanted, last: `${wanted}-${MAX_SUFFIX}` }),
      )
    }

    const canonicalContainer = await canonical(container)
    const layout = computeTaskFolderLayout({
      containerRoot: canonicalContainer,
      projectRoot: ownerRoot,
      sessionCwd: request.projectPath,
      repositories: selected,
      platform,
    })

    const created: WorktreeRepositoryRecord[] = []
    const attempted: RollbackWorktreeTarget[] = []
    const layers = groupByNestingLayers(layout.repositories, (entry) => entry.path, platform)
    let firstError: unknown = null
    let madeMeanwhile = false
    try {
      for (const layer of layers) {
        if (firstError !== null) break
        await mapLimit(layer, TASK_FOLDER_CONCURRENCY, async (entry) => {
          if (firstError !== null) return
          try {
            const info = baseByKey.get(pathKey(entry.repo, platform))!
            await mkdir(p.dirname(entry.path), { recursive: true })
            const preAdd = await captureWorktreePreAddState(entry.repo, chosenBranch, entry.path)
            if (firstError !== null) return
            const attempt: RollbackWorktreeTarget = {
              repo: entry.repo,
              path: entry.path,
              baseOid: info.baseOid,
              ...preAdd,
              worktreeAddSucceeded: false,
            }
            attempted.push(attempt)
            const noRecurse = hasNestedChild(entry.path, layout.repositories)
              ? ['-c', 'submodule.recurse=false']
              : []
            const result = await git(
              entry.repo,
              [
                ...longPaths,
                ...noRecurse,
                'worktree',
                'add',
                '-b',
                chosenBranch,
                '--',
                entry.path,
                info.baseOid,
              ],
              WORKTREE_ADD_TIMEOUT_MS,
            )
            if (!ok(result)) {
              if (BRANCH_MADE_MEANWHILE_RE.test(result.stderr)) madeMeanwhile = true
              throw gitError('git worktree add', result)
            }
            attempt.worktreeAddSucceeded = true
            const canonicalEntryPath = await canonical(entry.path)
            attempt.path = canonicalEntryPath
            const verified = await verifyWorktreeDotGit(canonicalEntryPath, platform)
            if (!verified.ok) {
              throw new HostError('git_error', verified.reason)
            }
            const recordEntry: WorktreeRepositoryRecord = {
              repo: entry.repo,
              path: canonicalEntryPath,
              base: info.base,
              baseOid: info.baseOid,
            }
            created.push(recordEntry)
          } catch (error) {
            firstError ??= error
          }
        })
      }
      if (firstError !== null) throw firstError

      // Preserve the original selection order in the stored record.
      const createdByKey = new Map(created.map((item) => [pathKey(item.repo, platform), item]))
      const orderedRepos = selected.map((repo) => createdByKey.get(pathKey(repo, platform))!)

      // When the project root itself is a plain folder (not a Git repository), share its top-level
      // non-repository files and directories into the container.
      const ownerIsRepo = allProjectRepos.some(
        (repo) => samePath(ownerRoot, repo, platform) || isInside(ownerRoot, repo, platform),
      )
      if (!ownerIsRepo) {
        await sharePlainProjectEntries({
          sourceDir: ownerRoot,
          targetDir: layout.projectRoot,
          repositoryRoots: allProjectRepos,
          platform,
          log: deps.log ? (level, message) => deps.log!(level, message) : undefined,
        })
      }

      await mkdir(layout.cwd, { recursive: true })
      const canonicalCwd = await canonical(layout.cwd)
      const primary =
        orderedRepos.find(
          (item) =>
            samePath(request.projectPath, item.repo, platform) ||
            isInside(request.projectPath, item.repo, platform),
        ) ??
        (explicitBase !== undefined
          ? orderedRepos.find(
              (item) => baseByKey.get(pathKey(item.repo, platform))?.matchedPreferred,
            )
          : undefined) ??
        orderedRepos[0]!

      return {
        path: canonicalContainer,
        ...(samePath(canonicalCwd, canonicalContainer, platform) ? {} : { cwd: canonicalCwd }),
        branch: chosenBranch,
        base: primary.base,
        baseOid: primary.baseOid,
        repositories: orderedRepos,
      }
    } catch (error) {
      await rollbackTaskFolder(canonicalContainer, chosenBranch, attempted)
      if (madeMeanwhile && lost < MAX_LOST_NAMES) {
        return createTaskFolder(
          request,
          ownerRoot,
          allProjectRepos,
          validRepos,
          requestedCanonical,
          lost + 1,
        )
      }
      throw error
    }
  }

  async function create(request: WorktreeRequest): Promise<WorktreeRecord> {
    if (request.base !== undefined) checkWorktreeBase(request.base)
    if (request.projectRepositories === undefined && request.repositories === undefined) {
      return createSingle(request)
    }

    const rawOwnerRoot = request.projectRoot ?? request.projectPath
    const canonicalOwnerRoot = await canonical(rawOwnerRoot).catch(() => null)
    const ownerRoot = canonicalOwnerRoot ?? p.resolve(rawOwnerRoot)
    const rawProjectRepos = request.projectRepositories ?? []
    const canonicalProjectRepos: string[] = []
    const seenProject = new Set<string>()
    for (const repo of rawProjectRepos) {
      const candidate = isAbsolutePath(repo, platform) ? repo : p.resolve(ownerRoot, repo)
      const resolved = await canonical(candidate).catch(() => candidate)
      const key = pathKey(resolved, platform)
      if (seenProject.has(key)) continue
      seenProject.add(key)
      canonicalProjectRepos.push(resolved)
    }

    const ignoredRepoKeys = new Set<string>()
    for (const raw of request.ignoreRepositories ?? []) {
      const normalized = normalizeRelativeRepoPath(raw)
      if (normalized === null) continue
      ignoredRepoKeys.add(platform === 'win32' ? normalized.toLowerCase() : normalized)
    }

    let requestedCanonical: string[] | undefined
    if (request.repositories !== undefined) {
      if (request.repositories.length === 0) {
        throw invalidParams(t('worktree.noValidRepos'))
      }
      const discoveredProjectRepos = [...canonicalProjectRepos]
      let enclosingModuleRootsPromise: Promise<string[]> | null = null
      const getEnclosingModuleRoots = (): Promise<string[]> => {
        enclosingModuleRootsPromise ??=
          canonicalOwnerRoot === null
            ? Promise.resolve([])
            : enclosingModuleRootsFor(canonicalOwnerRoot)
        return enclosingModuleRootsPromise
      }

      const resolvedRequested: string[] = []
      const seenRequested = new Set<string>()
      const admittedExplicitRepos: string[] = []

      for (const raw of request.repositories) {
        const trimmed = raw.trim()
        if (trimmed === '' || trimmed.includes('\0')) {
          throw invalidParams(t('worktree.repoNotInProject', { path: raw }))
        }
        let canonicalInput: string | null = null
        let normalizedInput: string
        if (isAbsolutePath(trimmed, platform)) {
          canonicalInput = await canonical(trimmed).catch(() => null)
          normalizedInput = canonicalInput ?? trimmed
        } else if (p.isAbsolute(trimmed)) {
          normalizedInput = trimmed
        } else {
          const joined = p.resolve(ownerRoot, trimmed)
          canonicalInput = await canonical(joined).catch(() => null)
          normalizedInput = canonicalInput ?? trimmed
        }

        const matched = resolveRequestedRepositories({
          available: discoveredProjectRepos,
          requested: [normalizedInput],
          projectRoot: ownerRoot,
          platform,
        })
        let resolvedRepo: string | null = null
        if (matched.ok) {
          resolvedRepo = matched.resolved[0] ?? null
        } else if (matched.reason === 'ambiguous') {
          throw invalidParams(
            `Repository "${matched.input}" matches multiple repositories in this project: ` +
              `${matched.candidates.join(', ')}. Specify a relative path or full path instead.`,
          )
        } else if (
          matched.reason === 'invalid' &&
          canonicalOwnerRoot !== null &&
          canonicalInput !== null
        ) {
          // Allow explicit sub-repositories beyond the 2-level shallow discovery limit once
          // canonical containment inside ownerRoot, project ignore rules, and Git metadata pass.
          const insideOwner = isInside(canonicalInput, canonicalOwnerRoot, platform)
          const isOwnerSelf =
            request.projectRepositories === undefined &&
            samePath(canonicalInput, canonicalOwnerRoot, platform)
          if (insideOwner || isOwnerSelf) {
            let allowed = true
            if (insideOwner) {
              const rel = normalizeRelativeRepoPath(p.relative(canonicalOwnerRoot, canonicalInput))
              const relKey = rel === null ? null : platform === 'win32' ? rel.toLowerCase() : rel
              if (
                rel === null ||
                rel.split('/').some((segment) => segment.toLowerCase() === '.git') ||
                (relKey !== null && ignoredRepoKeys.has(relKey))
              ) {
                allowed = false
              }
            }
            if (
              allowed &&
              (await isValidExplicitProjectRepo(
                canonicalInput,
                canonicalOwnerRoot,
                getEnclosingModuleRoots,
              ))
            ) {
              resolvedRepo = canonicalInput
              admittedExplicitRepos.push(canonicalInput)
            }
          }
        }

        if (resolvedRepo === null) {
          throw invalidParams(t('worktree.repoNotInProject', { path: raw }))
        }
        const key = pathKey(resolvedRepo, platform)
        if (seenRequested.has(key)) continue
        seenRequested.add(key)
        resolvedRequested.push(resolvedRepo)
      }

      for (const repo of admittedExplicitRepos) {
        const key = pathKey(repo, platform)
        if (seenProject.has(key)) continue
        seenProject.add(key)
        canonicalProjectRepos.push(repo)
      }
      requestedCanonical = resolvedRequested
    }

    // 显式指定了 repositories 时仅探测目标子仓库，避免多仓库目录下白跑几十个无关 git 进程。
    const probeTargets = requestedCanonical ?? canonicalProjectRepos
    const probed = await mapLimit(probeTargets, TASK_FOLDER_CONCURRENCY, async (repo) => {
      try {
        return (await resolveCurrentOrDefaultBase(repo)) !== null ? repo : null
      } catch {
        return null
      }
    })
    const validRepos = probed.filter((repo): repo is string => repo !== null)

    // Preserve the exact single-repository flow when the project has a single root repository.
    if (
      canonicalProjectRepos.length === 1 &&
      validRepos.length === 1 &&
      samePath(ownerRoot, validRepos[0]!, platform) &&
      (samePath(request.projectPath, validRepos[0]!, platform) ||
        isInside(request.projectPath, validRepos[0]!, platform)) &&
      (requestedCanonical === undefined ||
        (requestedCanonical.length === 1 &&
          samePath(requestedCanonical[0]!, validRepos[0]!, platform)))
    ) {
      return createSingle(request)
    }

    return createTaskFolder(
      request,
      ownerRoot,
      canonicalProjectRepos,
      validRepos,
      requestedCanonical,
    )
  }

  async function renameBranch(request: BranchRename): Promise<string | null> {
    const { projectPath: project, record, takenByPullRequest } = request
    const slug = cleanSlug(request.slug)
    if (slug === '') return null
    const current = checkWorktreeBranch(record.branch)
    const wanted = checkWorktreeBranch(
      branchFromTemplate(request.template, { slug, type: request.type, issue: request.issue }),
    )
    if (fold(wanted) === fold(current)) return null

    if (record.repositories && record.repositories.length > 0) {
      return renameTaskFolderBranch(record.repositories, current, wanted, takenByPullRequest)
    }

    if ((await branchHead(project, current)) !== record.baseOid) return null
    const listed = await listWorktrees(project)
    const checkedOut = listed.some(
      (entry) => entry.branch === current && samePath(entry.path, record.path, platform),
    )
    if (!checkedOut || (await hasUpstream(project, current))) return null
    const taken = await takenNames(project)
    if (onRemote(taken, current) || (takenByPullRequest?.(current) ?? false)) return null

    for (let n = 1; n <= MAX_SUFFIX; n++) {
      const branch = n === 1 ? wanted : `${wanted}-${n}`
      checkWorktreeBranch(branch)
      if (fold(branch) === fold(current)) return null
      if (isTaken(taken, branch, takenByPullRequest)) continue
      // Moves the worktree's HEAD with it; fails rather than overwrite a branch made meanwhile.
      const result = await git(project, ['branch', '-m', '--', current, branch])
      if (!ok(result)) throw gitError('git branch -m', result)
      return branch
    }
    return null
  }

  async function renameTaskFolderBranch(
    repositories: readonly WorktreeRepositoryRecord[],
    current: string,
    wanted: string,
    takenByPullRequest: ((branch: string) => boolean) | undefined,
  ): Promise<string | null> {
    if (takenByPullRequest?.(current)) return null
    const takenList: TakenNames[] = []
    for (const entry of repositories) {
      if ((await branchHead(entry.repo, current)) !== entry.baseOid) return null
      const listed = await listWorktrees(entry.repo)
      const checkedOut = listed.some(
        (wt) => wt.branch === current && samePath(wt.path, entry.path, platform),
      )
      if (!checkedOut || (await hasUpstream(entry.repo, current))) return null
      const taken = await takenNames(entry.repo)
      if (onRemote(taken, current)) return null
      takenList.push(taken)
    }

    for (let n = 1; n <= MAX_SUFFIX; n++) {
      const branch = n === 1 ? wanted : `${wanted}-${n}`
      checkWorktreeBranch(branch)
      if (fold(branch) === fold(current)) return null
      if (takenList.some((taken) => isTaken(taken, branch, takenByPullRequest))) continue
      const renamed: WorktreeRepositoryRecord[] = []
      try {
        for (const entry of repositories) {
          const result = await git(entry.repo, ['branch', '-m', '--', current, branch])
          if (!ok(result)) throw gitError('git branch -m', result)
          renamed.push(entry)
        }
        return branch
      } catch (error) {
        // Roll back any repositories already renamed so all repos stay on one branch name.
        for (const entry of renamed) {
          await git(entry.repo, ['branch', '-m', '--', branch, current]).catch(() => {})
        }
        throw error
      }
    }
    return null
  }

  function hasNestedChild(entryPath: string, allEntries: readonly { path: string }[]): boolean {
    return allEntries.some(
      (other) => other.path !== entryPath && isInside(other.path, entryPath, platform),
    )
  }

  function nestedChildRelPaths(
    parentPath: string,
    allEntries: readonly { path: string }[],
  ): Set<string> {
    const paths = new Set<string>()
    for (const other of allEntries) {
      if (!isInside(other.path, parentPath, platform)) continue
      const rel = p.relative(parentPath, other.path).replace(/\\/g, '/').replace(/\/+$/, '')
      if (rel !== '') paths.add(platform === 'win32' ? rel.toLowerCase() : rel)
    }
    return paths
  }

  async function isGitlinkInRepo(parentRepoPath: string, childPath: string): Promise<boolean> {
    const rel = p.relative(parentRepoPath, childPath).replace(/\\/g, '/').replace(/\/+$/, '')
    if (rel === '' || rel.startsWith('..') || p.isAbsolute(rel)) return false
    const result = await git(parentRepoPath, ['ls-files', '--stage', '--', rel])
    return ok(result) && result.stdout.startsWith('160000 ')
  }

  async function countEntries(
    worktree: string,
    managedChildPaths?: ReadonlySet<string>,
  ): Promise<number> {
    const result = await git(worktree, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
    if (!ok(result)) throw gitError('git status', result)
    const fields = result.stdout.split('\0')
    let count = 0
    for (let i = 0; i < fields.length; i++) {
      const field = fields[i]!
      if (field === '') continue
      const isRenameOrCopy = field[0] === 'R' || field[0] === 'C'
      // Skip unstaged-only submodule dirtiness for child worktrees tracked independently in this
      // task folder; staged gitlink updates (`field[0] !== ' '`) are still counted.
      if (
        managedChildPaths &&
        managedChildPaths.size > 0 &&
        field[0] === ' ' &&
        field[1] === 'M' &&
        field.length > 3
      ) {
        const rel = field.slice(3).replace(/\\/g, '/').replace(/\/+$/, '')
        if (managedChildPaths.has(platform === 'win32' ? rel.toLowerCase() : rel)) continue
      }
      count++
      // A rename or copy is followed by the path it came from.
      if (isRenameOrCopy) i++
    }
    return count
  }

  /**
   * How many files are not committed in a worktree's folder that git does not list. One whose
   * `.git` file still leads to the project was a whole worktree, and else it is what a removal left.
   */
  async function countUnlisted(
    repoPath: string,
    folder: string,
    commit: string | null,
    managedChildPaths?: ReadonlySet<string>,
  ): Promise<number> {
    try {
      const commonDir = await commonDirOf(repoPath)
      const pointer = await readDotGitPointer(folder)
      const entry =
        pointer === null
          ? null
          : await canonicalOrResolved(resolveGitPath(folder, pointer, platform))
      const whole =
        entry !== null && samePath(p.dirname(entry), p.join(commonDir, 'worktrees'), platform)
      const at = { exec, platform, commonDir, folder }
      return await countUncommitted(at, commit, !whole, managedChildPaths)
    } catch (error) {
      deps.log?.('warn', `Could not read what is not committed in ${folder}: ${messageOf(error)}`)
      throw new HostError('git_error', t('worktree.filesUnknown', { path: folder }))
    }
  }

  async function isAncestor(cwd: string, a: string, b: string): Promise<boolean> {
    const result = await git(cwd, ['merge-base', '--is-ancestor', a, b])
    if (result.failure === null && result.code === 1) return false
    if (!ok(result)) throw gitError('git merge-base', result)
    return true
  }

  /** Least recently used first. A check still running is in it too, so callers share it. */
  const mergeChecks = new Map<string, Promise<boolean | null>>()

  /**
   * Answers a check of two commit ids, whose answer never changes, from memory when it ran before.
   * A check that failed to run is null: it counts as not merged and runs again the next time.
   */
  async function remembered(
    name: 'merge-tree' | 'cherry',
    check: (cwd: string, target: string, head: string) => Promise<boolean | null>,
    cwd: string,
    target: string,
    head: string,
  ): Promise<boolean> {
    const key = [name, cwd, target, head].join('\0')
    const answer = mergeChecks.get(key) ?? check(cwd, target, head)
    mergeChecks.delete(key)
    mergeChecks.set(key, answer)
    if (mergeChecks.size > MERGE_CHECK_CACHE_SIZE) {
      mergeChecks.delete(mergeChecks.keys().next().value!)
    }
    const forget = (): void => {
      if (mergeChecks.get(key) === answer) mergeChecks.delete(key)
    }
    try {
      const result = await answer
      if (result === null) forget()
      return result ?? false
    } catch (error) {
      forget()
      throw error
    }
  }

  /** Merging `head` into `target` changes nothing, as after a squash merge; null if it cannot tell. */
  async function mergesToNothing(
    cwd: string,
    target: string,
    head: string,
  ): Promise<boolean | null> {
    // Needs git 2.38, and an older git cannot tell; exit code 1 is a conflict, so not merged.
    const merged = await git(cwd, ['merge-tree', '--write-tree', target, head])
    if (merged.failure === null && merged.code === 1) return false
    if (!ok(merged)) return null
    const tree = await git(cwd, ['rev-parse', '--verify', '--quiet', `${target}^{tree}`])
    if (!ok(tree)) return null
    return merged.stdout.split('\n')[0]!.trim() === tree.stdout.trim()
  }

  /**
   * Every non-empty commit on `head` since `target` has an equivalent patch-id in `target`; null
   * if it cannot tell.
   */
  async function cherryPickedInto(
    cwd: string,
    target: string,
    head: string,
  ): Promise<boolean | null> {
    // `git cherry` skips merge commits, so decline this fallback if `target..head` contains any
    // merge commit whose changes were not already proven contained in `target` above.
    const merges = await git(cwd, ['rev-list', '--merges', '--max-count=1', `${target}..${head}`])
    if (!ok(merges)) return null
    if (merges.stdout.trim() !== '') return false
    const result = await git(cwd, ['cherry', target, head])
    if (!ok(result)) return null
    const lines = result.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
    return lines.length > 0 && lines.every((line) => line.startsWith('-'))
  }

  /** Whether `head` is in one of `targets`, by ancestry, as a squash merge or by cherry-pick. */
  async function mergedInto(
    repoPath: string,
    head: string,
    targets: readonly string[],
  ): Promise<boolean> {
    for (const target of targets) {
      if (await isAncestor(repoPath, head, target)) return true
    }
    // Seconds each in a large repository, so only when no target has the branch's own commits.
    for (const target of targets) {
      if (await remembered('merge-tree', mergesToNothing, repoPath, target, head)) return true
      if (await remembered('cherry', cherryPickedInto, repoPath, target, head)) return true
    }
    return false
  }

  /**
   * The commit `<base>@{upstream}` names, or null when `base` is no local branch or has no upstream
   * here. It asks git for the upstream's name first: before 2.41, `rev-parse --quiet` ends for a
   * missing upstream just as it does for a repository it cannot read, with 128.
   */
  async function upstreamCommit(repoPath: string, base: string): Promise<string | null> {
    let ref = `refs/heads/${base}`
    if (base === 'HEAD') {
      const head = await git(repoPath, ['symbolic-ref', '--quiet', 'HEAD'])
      if (head.failure === null && head.code === 1) return null
      if (!ok(head)) throw gitError('git symbolic-ref', head)
      ref = head.stdout.trim()
    }
    const listed = await git(repoPath, ['for-each-ref', '--format=%(refname) %(upstream)', ref])
    if (!ok(listed)) throw gitError('git for-each-ref', listed)
    // For a tag `fix`, say, the pattern lists the branches `fix/...` too.
    const line = listed.stdout.split('\n').find((item) => item.startsWith(`${ref} `))
    const upstream = line?.slice(ref.length).trim()
    return upstream ? resolveCommit(repoPath, upstream) : null
  }

  async function mergeTargets(repoPath: string, baseRefName: string): Promise<string[]> {
    const remoteOriginRef =
      !baseRefName.startsWith('refs/') &&
      !baseRefName.startsWith('origin/') &&
      baseRefName !== 'HEAD'
        ? `refs/remotes/origin/${baseRefName}`
        : null
    const targets = await Promise.all([
      resolveCommit(repoPath, baseRefName),
      upstreamCommit(repoPath, baseRefName),
      remoteOriginRef !== null ? resolveCommit(repoPath, remoteOriginRef) : Promise.resolve(null),
      resolveCommit(repoPath, 'refs/remotes/origin/HEAD'),
    ])
    return [...new Set(targets.filter((oid): oid is string => oid !== null))]
  }

  /**
   * The branch `into` of the remote, which an agent named, and the commit it is at; null when there
   * is none. The work's `own` branches do not count: pushed, they have its change unmerged.
   */
  async function deliveredTarget(
    repoPath: string,
    into: string,
    own: readonly (string | null | undefined)[],
  ): Promise<{ ref: string; oid: string } | null> {
    const remote = await primaryRemote(repoPath)
    const name = remote === null ? null : normalizeWorktreeBaseBranch(into, remote)
    if (name === null || branchFormatProblem(name) !== null) return null
    if (own.some((branch) => branch && fold(branch) === fold(name))) return null
    const ref = `refs/remotes/${remote}/${name}`
    const oid = await resolveCommit(repoPath, ref)
    return oid === null ? null : { ref, oid }
  }

  /**
   * Whether a branch of the remote may be the work itself, pushed under another name, which has its
   * change without any merge. One that was there before the work began is not. One that turned up
   * since may be, unless it started from what is `known` and nothing else was pushed there from
   * here. Git's logs tell, and what they do not tell counts against it.
   */
  async function mayBePushedWork(
    repoPath: string,
    ref: string,
    { path: worktreePath, branch, baseOid }: Pick<WorktreeRecord, 'path' | 'branch' | 'baseOid'>,
    known: readonly string[],
  ): Promise<boolean> {
    const logs = p.join(await commonDirOf(repoPath), 'logs')
    const linked = await verifyWorktreeDotGit(worktreePath, platform)
    const [moves, ...own] = await Promise.all([
      readRefLog(p.join(logs, ref)),
      readRefLog(p.join(logs, 'refs', 'heads', branch)),
      linked.ok ? readRefLog(p.join(linked.gitDir, 'logs', 'HEAD')) : null,
    ])
    // A branch or worktree that was made again starts later, at another commit than the base.
    const starts = own.flatMap((log) => {
      const start = log?.[0]
      return start?.from === null && start.to === baseOid ? [start.at] : []
    })
    const first = moves?.[0]
    if (!first || starts.length === 0) return true
    // What it was at before its log goes back to the clone, unless the log was lost since.
    const there = first.from === null ? first.at : await committedAt(repoPath, first.from)
    if (there < Math.min(...starts)) return false
    const pushed = moves.filter(({ why }) => why === 'update by push').map(({ to }) => to)
    for (const oid of [first.from ?? first.to, ...pushed]) {
      const found = await Promise.all(
        known.map((at) => isAncestor(repoPath, oid, at).catch(() => false)),
      )
      if (!found.includes(true)) return true
    }
    return false
  }

  /** When a commit was made, in seconds; never, as far as git can tell, when that fails. */
  async function committedAt(repoPath: string, oid: string): Promise<number> {
    const shown = await git(repoPath, ['show', '-s', '--no-show-signature', '--format=%ct', oid])
    return ok(shown) ? Number(shown.stdout) : Infinity
  }

  /**
   * Whether what the worktree has checked out beside its branch is not in the base, or git cannot
   * tell: its agent may have moved it to another branch or a detached HEAD.
   */
  async function headUnsaved(
    repoPath: string,
    worktreePath: string,
    own: ListedWorktree,
    branchOid: string | null,
    baseOid: string,
    targets: readonly string[],
  ): Promise<boolean> {
    if (own.detached && (await stoppedMidway(worktreePath, platform))) return true
    const oid = checkedOutCommit(own)
    if (oid === null || oid === branchOid) return false
    return (
      !(await isAncestor(repoPath, oid, baseOid)) && !(await mergedInto(repoPath, oid, targets))
    )
  }

  /** The commit a worktree has checked out; git lists a branch without one yet as all zeros. */
  function checkedOutCommit(own: ListedWorktree): string | null {
    return own.head !== null && !/^0+$/.test(own.head) ? own.head : null
  }

  /**
   * Inspects one repository's worktree. Its agent may have moved it to another branch or a
   * detached HEAD, so what is checked out counts along with the branch it was made with.
   */
  async function inspectOne(
    repoPath: string,
    worktreePath: string,
    branch: string,
    baseRefName: string,
    baseOid: string,
    deliveredInto?: string,
    containerRoot?: string,
    managedChildPaths?: ReadonlySet<string>,
    container?: string,
  ): Promise<WorktreeInspection> {
    const folderThere = await isDirectory(worktreePath)
    const outOfReach = !folderThere && !(await isGoneForSure(worktreePath, container))
    if (!(await isDirectory(repoPath))) {
      if (!folderThere) {
        return {
          exists: false,
          branchExists: false,
          head: null,
          uncommitted: 0,
          unpushed: 0,
          merged: false,
          ...(outOfReach ? { outOfReach: true as const } : {}),
        }
      }
      throw new HostError('git_error', `Repository directory does not exist: ${repoPath}`)
    }
    const listed = folderThere ? await listWorktrees(repoPath) : []
    const own = listed.slice(1).find((entry) => samePath(entry.path, worktreePath, platform))
    const there = own !== undefined
    // 若 Git 登记已移除但 Kettu 托管目录仍残留在磁盘（例如先前 Windows EBUSY 半完成态），
    // 保持 exists: true 以便用户看见并重试清理残留目录。
    const leftoverThere =
      folderThere && !there && (await isSafeLeftoverDir(repoPath, worktreePath, containerRoot))
    const existsOnDisk = there || leftoverThere
    const head = await branchHead(repoPath, branch)
    const uncommitted = there
      ? await countEntries(worktreePath, managedChildPaths)
      : leftoverThere
        ? await countUnlisted(
            repoPath,
            worktreePath,
            head ?? (await resolveCommit(repoPath, baseOid)),
            managedChildPaths,
          )
        : 0
    const tips = [...new Set([head, own ? checkedOutCommit(own) : null])].filter(
      (oid) => oid !== null,
    )
    if (tips.length === 0) {
      return {
        exists: existsOnDisk,
        branchExists: false,
        head,
        uncommitted,
        unpushed: 0,
        merged: false,
        ...(folderThere && !there ? { unlisted: true as const } : {}),
        ...(outOfReach ? { outOfReach: true as const } : {}),
      }
    }
    const targets = await mergeTargets(repoPath, baseRefName)
    const delivered =
      deliveredInto === undefined
        ? null
        : await deliveredTarget(repoPath, deliveredInto, [branch, own?.branch])
    // At the work's own commit the branch only shows that it was pushed there, unmerged. A change
    // pushed straight into the branch thus counts once that has a commit after it.
    if (delivered && !tips.includes(delivered.oid) && !targets.includes(delivered.oid)) {
      const work = { path: worktreePath, branch, baseOid }
      if (!(await mayBePushedWork(repoPath, delivered.ref, work, [baseOid, ...targets]))) {
        targets.push(delivered.oid)
      }
    }
    // Commits the base already has locally are not lost with the branch either.
    const known = [...new Set([baseOid, ...targets])]
    const count = await git(repoPath, [
      'rev-list',
      '--count',
      ...tips,
      '--not',
      '--remotes',
      ...known,
    ])
    if (!ok(count)) throw gitError('git rev-list', count)
    const unpushed = Number(count.stdout.trim()) || 0

    const unsavedHead =
      own !== undefined && (await headUnsaved(repoPath, worktreePath, own, head, baseOid, targets))
    const merged =
      head !== null &&
      !unsavedHead &&
      ((await isAncestor(repoPath, head, baseOid)) || (await mergedInto(repoPath, head, targets)))
    const loose = own !== undefined && !merged ? await looseCommits(repoPath, own) : null
    return {
      exists: existsOnDisk,
      branchExists: head !== null,
      head,
      uncommitted,
      unpushed,
      merged,
      ...(unsavedHead ? { unsavedHead: true as const } : {}),
      ...(loose ? { loose } : {}),
      ...(folderThere && !there ? { unlisted: true as const } : {}),
      ...(outOfReach ? { outOfReach: true as const } : {}),
    }
  }

  /** What a worktree has checked out on no branch, tag or remote branch, or null without any. */
  async function looseCommits(repoPath: string, own: ListedWorktree): Promise<LooseCommits | null> {
    if (!own.detached || own.head === null) return null
    const listed = await git(repoPath, [
      'rev-list',
      '--count',
      own.head,
      '--not',
      '--branches',
      '--tags',
      '--remotes',
    ])
    if (!ok(listed)) throw gitError('git rev-list', listed)
    const count = Number(listed.stdout.trim())
    return count === 0 ? null : { count, head: own.head }
  }

  async function inspect(
    projectPath: string,
    record: WorktreeRecord,
    deliveredInto?: string,
  ): Promise<WorktreeInspection> {
    const container = await containerOf(projectPath, record)
    if (!record.repositories || record.repositories.length === 0) {
      return inspectOne(
        projectPath,
        record.path,
        record.branch,
        record.base,
        record.baseOid,
        deliveredInto,
        undefined,
        undefined,
        container,
      )
    }
    const containerThere = await isDirectory(record.path)
    const repoStates: WorktreeRepositoryInspection[] = await mapLimit(
      record.repositories,
      TASK_FOLDER_CONCURRENCY,
      async (entry) => {
        const managedChildren = nestedChildRelPaths(entry.path, record.repositories!)
        const state = await inspectOne(
          entry.repo,
          entry.path,
          record.branch,
          entry.base,
          entry.baseOid,
          deliveredInto,
          record.path,
          managedChildren.size > 0 ? managedChildren : undefined,
          container,
        )
        return {
          repo: entry.repo,
          path: entry.path,
          exists: state.exists,
          branchExists: state.branchExists,
          head: state.head,
          uncommitted: state.uncommitted,
          unpushed: state.unpushed,
          merged: state.merged,
          ...(state.unsavedHead ? { unsavedHead: true as const } : {}),
          ...(state.loose ? { loose: state.loose } : {}),
          ...(state.unlisted ? { unlisted: true as const } : {}),
          ...(state.outOfReach ? { outOfReach: true as const } : {}),
        }
      },
    )
    let extraFiles = 0
    if (containerThere) {
      const canonicalContainer = await canonical(record.path).catch(() => record.path)
      const canonicalProjectPath = await canonical(projectPath).catch(() => projectPath)
      const canonicalRepoPaths = await Promise.all(
        record.repositories.map((entry) => canonical(entry.path).catch(() => entry.path)),
      )
      const ownerIsRepo =
        record.repositories.some(
          (entry) =>
            samePath(canonicalProjectPath, entry.repo, platform) ||
            isInside(canonicalProjectPath, entry.repo, platform),
        ) || (await exists(p.join(canonicalProjectPath, '.git')))
      const sharedRoot = ownerIsRepo
        ? undefined
        : {
            sourceDir: canonicalProjectPath,
            targetDir: inferTaskFolderProjectRoot({
              containerRoot: canonicalContainer,
              projectRoot: canonicalProjectPath,
              sessionCwd: canonicalProjectPath,
              existingCwd: record.cwd
                ? await canonical(record.cwd).catch(() => record.cwd!)
                : canonicalContainer,
              repositories: record.repositories,
              platform,
            }),
          }
      extraFiles = await countContainerExtraFiles({
        containerRoot: canonicalContainer,
        repositoryPaths: canonicalRepoPaths,
        platform,
        ...(sharedRoot === undefined ? {} : { sharedRoot }),
      })
    }
    const existsOnDisk = containerThere || repoStates.some((r) => r.exists)
    const branchExists = repoStates.some((r) => r.branchExists)
    const head = repoStates.find((r) => r.head !== null)?.head ?? null
    const uncommitted = repoStates.reduce((sum, r) => sum + r.uncommitted, 0) + extraFiles
    const unpushed = repoStates.reduce((sum, r) => sum + r.unpushed, 0)
    const withBranch = repoStates.filter((r) => r.branchExists)
    // A repository whose branch is gone may still have unmerged work checked out.
    const unsavedHead = repoStates.some((r) => r.unsavedHead)
    const merged = withBranch.length > 0 && withBranch.every((r) => r.merged) && !unsavedHead
    return {
      exists: existsOnDisk,
      branchExists,
      head,
      uncommitted,
      unpushed,
      merged,
      ...(unsavedHead ? { unsavedHead: true as const } : {}),
      ...(repoStates.some((r) => r.unlisted) ? { unlisted: true as const } : {}),
      ...(repoStates.some((r) => r.outOfReach) ? { outOfReach: true as const } : {}),
      repositories: repoStates,
    }
  }

  async function deleteBranchSafely(
    repoPath: string,
    branch: string,
    head: string | null,
    merged: boolean,
    discard = false,
  ): Promise<boolean> {
    if (head === null) return true
    const deleted = await git(repoPath, ['branch', '-d', '--', branch])
    if (ok(deleted)) return true
    if (!merged && !discard) return false
    // Another worktree still has it checked out.
    const listed = await listWorktrees(repoPath)
    if (listed.some((entry) => entry.branch === branch)) return false
    // Squash-merged, or work the user threw away: delete only if it still points where it did.
    const ref = await git(repoPath, ['update-ref', '-d', `refs/heads/${branch}`, head])
    if (!ok(ref)) {
      throw new HostError(
        'conflict',
        t('worktree.branchDeleteFailed', { branch, reason: failureText(ref) }),
      )
    }
    return true
  }

  /** What git lists for a linked worktree, if it still does. */
  async function entryOf(
    repoPath: string,
    worktreePath: string,
  ): Promise<ListedWorktree | undefined> {
    const listed = await listWorktrees(repoPath)
    return listed.slice(1).find((entry) => samePath(entry.path, worktreePath, platform))
  }

  /**
   * Drops git's entry for a worktree whose folder is gone, and no other: `git worktree prune` takes
   * those of every worktree it cannot see now, also of one on a drive that comes back. A locked one
   * stays, and a cleanup that nobody asked for stops there.
   */
  async function dropEntry(
    repoPath: string,
    worktreePath: string,
    { onlySettled }: Pick<RemoveWorktreeOptions, 'onlySettled'> = {},
  ): Promise<void> {
    const own = await entryOf(repoPath, worktreePath)
    if (!own || (own.locked && !onlySettled)) return
    // Without its folder, git knows it only by the path it lists.
    const result = await git(
      repoPath,
      [...longPaths, 'worktree', 'remove', '--', own.path],
      WORKTREE_REMOVE_TIMEOUT_MS,
    )
    if (!ok(result)) throw gitError('git worktree remove', result)
  }

  /** Stops when the folder has something to lose that `state` does not show. */
  async function assertNothingHidden(
    record: WorktreeRecord,
    state: WorktreeInspection,
  ): Promise<void> {
    const seen = state.repositories ?? [{ ...state, path: record.path }]
    const found = await findHiddenWork({
      exec,
      platform,
      root: await canonicalOrResolved(record.path),
      own: await Promise.all(
        seen
          .filter((entry) => entry.exists)
          .map(async (entry) => ({
            path: await canonicalOrResolved(entry.path),
            listed: !entry.unlisted,
          })),
      ),
      resolve: (folder, named) => canonicalOrResolved(resolveGitPath(folder, named, platform)),
    })
    if (found === null) return
    const why = [found.reason, ...(found.cause ? [found.cause] : [])].join(', ')
    deps.log?.('info', `Kept ${record.path} for ${found.path} (${why})`)
    throw new HiddenWorkError(found)
  }

  async function remove(
    projectPath: string,
    record: WorktreeRecord,
    options: RemoveWorktreeOptions,
  ): Promise<RemoveWorktreeResult> {
    const { expected } = options
    const state = await inspect(projectPath, record, options.deliveredInto)
    if (state.outOfReach) throw worktreeOutOfReach(p.dirname(record.path))
    if (
      state.exists !== expected.exists ||
      state.head !== expected.head ||
      state.uncommitted !== expected.uncommitted ||
      state.unpushed !== expected.unpushed ||
      (expected.merged && !state.merged)
    ) {
      throw new HostError('conflict', t('worktree.changedSinceInspected'))
    }
    if (options.onlySettled && worktreeUnsettled(state, options.finishLeftover) !== null) {
      throw new HostError('conflict', t('worktree.changedSinceInspected'))
    }
    if (options.branch !== 'discard' && !state.merged) {
      // A branch's commits stay in the repository, but nothing keeps these once the folder is gone.
      const at = (state.repositories ?? [{ ...state, path: record.path }]).find((r) => r.loose)
      if (at) throw new HostError('restricted', t('worktree.commitsOnNoBranch', { path: at.path }))
    }

    if (record.repositories && record.repositories.length > 0) {
      return removeTaskFolder(record, state, options)
    }

    if (state.exists) {
      if (options.onlySettled || options.checkHiddenWork) await assertNothingHidden(record, state)
      const listed = await listWorktrees(projectPath)
      const own = listed.slice(1).some((entry) => samePath(entry.path, record.path, platform))
      if (own && !samePath(record.path, projectPath, platform)) {
        // Changed files go only when the user was shown them and they are still what was shown; a
        // single --force still leaves a locked worktree alone.
        const force =
          state.uncommitted > 0 ? ['--force'] : await forceForSubmodules(record.path, options)
        await removeRegisteredWorktreeWithRetry(projectPath, record.path, force)
      } else if (await isSafeLeftoverDir(projectPath, record.path)) {
        // 半完成态恢复：Git 登记此前已被移除，但工作树目录仍残留在磁盘，带重试安全清理。
        await removeContainerSafely(record.path, platform, {
          retryDelaysMs: removeRetryDelaysMs,
        })
      } else {
        throw new HostError('conflict', t('worktree.notOfProject'))
      }
    } else if (await isDirectory(projectPath)) {
      await dropEntry(projectPath, record.path, options)
    }

    if (options.branch === 'keep') return { branchDeleted: false }
    const branchDeleted = await deleteBranchSafely(
      projectPath,
      record.branch,
      state.head,
      expected.merged,
      options.branch === 'discard',
    )
    return { branchDeleted }
  }

  async function removeTaskFolder(
    record: WorktreeRecord,
    state: WorktreeInspection,
    options: RemoveWorktreeOptions,
  ): Promise<RemoveWorktreeResult> {
    const currentByKey = new Map(
      (state.repositories ?? []).map((entry) => [pathKey(entry.path, platform), entry]),
    )
    if (options.expected.repositories) {
      for (const expectedRepo of options.expected.repositories) {
        const current = currentByKey.get(pathKey(expectedRepo.path, platform))
        if (
          !current ||
          current.exists !== expectedRepo.exists ||
          current.head !== expectedRepo.head ||
          current.uncommitted !== expectedRepo.uncommitted ||
          current.unpushed !== expectedRepo.unpushed
        ) {
          throw new HostError('conflict', t('worktree.changedSinceInspected'))
        }
      }
    }

    const ordered = sortDeepestFirst(record.repositories ?? [], (entry) => entry.path, platform)
    if (options.onlySettled) {
      // Git refuses to remove one that is locked or has submodules, by when the others would be gone.
      for (const { repo, path: folder } of ordered) {
        if ((await entryOf(repo, folder))?.locked) {
          throw new HostError('git_error', `The worktree ${folder} is locked.`)
        }
        if (await worktreeHasSubmodules(folder)) {
          throw new HostError('git_error', `The worktree ${folder} has submodules.`)
        }
      }
    }
    if ((options.onlySettled || options.checkHiddenWork) && state.exists) {
      await assertNothingHidden(record, state)
    }
    const kept: WorktreeKeptRepository[] = []
    const branchesToDelete: Array<{
      repo: string
      head: string | null
      merged: boolean
    }> = []
    let allBranchesDeleted = options.branch !== 'keep'

    for (const entry of ordered) {
      const repoState = currentByKey.get(pathKey(entry.path, platform))
      if (repoState && repoState.uncommitted > 0) {
        kept.push({
          repo: entry.repo,
          path: entry.path,
          reason: t('worktree.keptUncommitted', {
            repo: folderName(entry.repo, platform),
            count: repoState.uncommitted,
          }),
        })
        allBranchesDeleted = false
        continue
      }
      if (kept.some((item) => isInside(item.path, entry.path, platform))) {
        kept.push({
          repo: entry.repo,
          path: entry.path,
          reason: t('worktree.keptNested', { repo: folderName(entry.repo, platform) }),
        })
        allBranchesDeleted = false
        continue
      }

      if (repoState?.exists) {
        const listed = await listWorktrees(entry.repo)
        const own = listed.slice(1).some((item) => samePath(item.path, entry.path, platform))
        if (own && !samePath(entry.path, entry.repo, platform)) {
          const force = await forceForSubmodules(entry.path, options)
          await removeRegisteredWorktreeWithRetry(entry.repo, entry.path, force, record.path)
        } else if (await isSafeLeftoverDir(entry.repo, entry.path, record.path)) {
          await removeContainerSafely(entry.path, platform, {
            retryDelaysMs: removeRetryDelaysMs,
          })
        } else {
          throw new HostError('conflict', t('worktree.notOfProject'))
        }
        const enclosingParent = ordered.find(
          (other) => other !== entry && isInside(entry.path, other.path, platform),
        )
        if (
          enclosingParent &&
          (await isDirectory(enclosingParent.path)) &&
          (await isGitlinkInRepo(enclosingParent.path, entry.path))
        ) {
          // Restore git's empty submodule mountpoint so removing or keeping the enclosing
          // superproject does not see a deleted submodule (`D <submod>`).
          await mkdir(entry.path, { recursive: true })
        }
      } else if (await isDirectory(entry.repo)) {
        await dropEntry(entry.repo, entry.path, options)
      }

      if (options.branch !== 'keep') {
        branchesToDelete.push({
          repo: entry.repo,
          head: repoState?.head ?? null,
          merged: repoState?.merged ?? false,
        })
      }
    }

    // 当全部子仓均可移除时，先确认容器目录本身已成功删除（带 EBUSY 重试），再删除对应本地分支，
    // 防止容器 rmdir 报 EBUSY 失败时已把分支全部删光导致半完成撕裂状态。
    if (kept.length === 0) {
      await removeContainerSafely(record.path, platform, {
        retryDelaysMs: removeRetryDelaysMs,
      })
    }

    for (const item of branchesToDelete) {
      const deleted = await deleteBranchSafely(
        item.repo,
        record.branch,
        item.head,
        item.merged,
        options.branch === 'discard',
      )
      if (!deleted) allBranchesDeleted = false
    }

    if (kept.length === 0) {
      return { branchDeleted: allBranchesDeleted }
    }
    return { branchDeleted: false, kept }
  }

  async function addRepository(request: AddRepositoryRequest): Promise<WorktreeRepositoryRecord> {
    const { record } = request
    if (!record.repositories || record.repositories.length === 0) {
      throw invalidParams(t('worktree.notTaskFolder'))
    }
    const branch = checkWorktreeBranch(record.branch)
    const repo = await canonical(request.repositoryPath)
    const existing = record.repositories.find((item) => samePath(item.repo, repo, platform))
    if (existing) return existing

    let base: string
    let baseOid: string
    if (request.base !== undefined) {
      const explicit = await resolveExplicitBase(repo, request.base)
      if (explicit === null) {
        throw invalidParams(t('worktree.baseNotFound', { base: JSON.stringify(request.base) }))
      }
      base = explicit.base
      baseOid = explicit.baseOid
    } else {
      const resolved = await resolveRepoBase(repo, record.base)
      base = resolved.base
      baseOid = resolved.baseOid
    }
    const containerRoot = await canonical(record.path).catch(() => record.path)
    const targetPath = resolveAddedRepositoryPath({
      containerRoot,
      projectRoot: request.projectRoot,
      sessionCwd: request.sessionCwd,
      existingCwd: record.cwd ?? containerRoot,
      existingRepos: record.repositories,
      newRepo: repo,
      platform,
    })
    if (!insideRoot(containerRoot, targetPath, platform)) {
      throw invalidParams(t('worktree.outsideRoot'))
    }

    // If a plain-folder symlink occupies `targetPath`, remove the symlink first; allow an existing
    // empty directory (such as a superproject's unpopulated submodule mountpoint), and refuse real
    // files or non-empty directories.
    let hadEmptyDir = false
    try {
      const info = await lstat(targetPath)
      if (info.isSymbolicLink()) {
        await unlink(targetPath)
      } else if (info.isDirectory()) {
        const entries = await readdir(targetPath)
        if (entries.length > 0) {
          throw new HostError('conflict', t('worktree.targetExists', { path: targetPath }))
        }
        hadEmptyDir = true
      } else {
        throw new HostError('conflict', t('worktree.targetExists', { path: targetPath }))
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
    }

    await mkdir(p.dirname(targetPath), { recursive: true })
    const preAdd = await captureWorktreePreAddState(repo, branch, targetPath)
    const attempt: RollbackWorktreeTarget = {
      repo,
      path: targetPath,
      baseOid,
      ...preAdd,
      worktreeAddSucceeded: false,
      restoreEmptyDir: hadEmptyDir,
    }
    const result = await git(
      repo,
      [...longPaths, 'worktree', 'add', '-b', branch, '--', targetPath, baseOid],
      WORKTREE_ADD_TIMEOUT_MS,
    )
    if (!ok(result)) {
      await rollbackAttemptedWorktree(attempt, branch, { containerRoot })
      throw gitError('git worktree add', result)
    }
    attempt.worktreeAddSucceeded = true
    try {
      const canonicalTarget = await canonical(targetPath)
      attempt.path = canonicalTarget
      const verified = await verifyWorktreeDotGit(canonicalTarget, platform)
      if (!verified.ok) {
        throw new HostError('git_error', verified.reason)
      }
      return {
        repo,
        path: canonicalTarget,
        base,
        baseOid,
      }
    } catch (error) {
      await rollbackAttemptedWorktree(attempt, branch, { containerRoot })
      throw error
    }
  }

  function keptAsIs(folder: string, reason: string): HostError {
    return new HostError('conflict', t('worktree.notLinkedBack', { path: folder, reason }))
  }

  /** The `.git` folder that all worktrees of a repository share. */
  async function commonDirOf(repoPath: string): Promise<string> {
    const result = await git(repoPath, ['rev-parse', '--git-common-dir'])
    if (!ok(result)) throw gitError('git rev-parse', result)
    return canonical(resolveGitPath(repoPath, result.stdout.trim(), platform))
  }

  /** The folder an entry of git's says it is for; null when it does not say. */
  async function folderOfEntry(entry: string): Promise<string | null> {
    const file = p.join(entry, 'gitdir')
    const text = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return ''
      throw error
    })
    const dotGit = text.split(/\r?\n/, 1)[0]!.trim()
    if (dotGit === '') return null
    return canonicalOrResolved(p.dirname(resolveGitPath(entry, dotGit, platform)))
  }

  /**
   * Whether the entry that the `.git` file of `folder` leads to is still for that folder. Git gives
   * the name of an entry it dropped to the next worktree named alike. Rejects when nothing tells.
   */
  async function isEntryFor(entry: string, folder: string, branch: string): Promise<boolean> {
    const named = await folderOfEntry(entry)
    // Git, or `linkBack`, was stopped while it made the entry or took it away.
    if (named === null || p.basename(p.dirname(named)).startsWith(STAND_IN)) return false
    if (samePath(named, await canonicalOrResolved(folder), platform)) return true
    const other = await verifyWorktreeDotGit(named, platform)
    if (other.ok && samePath(await canonicalOrResolved(other.gitDir), entry, platform)) {
      // The folder that has the entry now, or this one under another path, as in a container.
      const [here, there] = await Promise.all(
        [folder, named].map((item) => stat(item, { bigint: true })),
      )
      return here!.dev === there!.dev && here!.ino === there!.ino
    }
    // Nothing is where the entry says, so this one was moved, or the entry's folder is gone since.
    const ask = async (...args: string[]): Promise<string[]> => {
      const result = await git(folder, [`--git-dir=${entry}`, ...args])
      if (result.failure !== null) throw gitError(`git ${args[0]}`, result)
      return result.stdout.split('\n')
    }
    if ((await ask('symbolic-ref', '--quiet', 'HEAD'))[0] === `refs/heads/${branch}`) return true
    // Its agent may have switched to another branch, which shows in what HEAD was before.
    const reflog = ['--no-show-signature', '--walk-reflogs', '--format=%gs', 'HEAD', '--']
    const moves = await ask('log', ...reflog)
    if (moves.some((move) => move.startsWith(`checkout: moving from ${branch} to `))) return true
    if (await isGoneForSure(named, p.dirname(named))) return false
    throw keptAsIs(folder, t('worktree.listedElsewhere', { path: named }))
  }

  /** The entry that says it is for `folder`, whatever the `.git` file there says. */
  async function ownEntryOf(entries: string, folder: string): Promise<string | null> {
    const names = await readdir(entries).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const name of names) {
      const named = await folderOfEntry(p.join(entries, name)).catch(() => null)
      if (named !== null && samePath(named, folder, platform)) return p.join(entries, name)
    }
    return null
  }

  /** Where else the branch is checked out; a folder that is gone for sure does not hold it. */
  async function checkedOutElsewhere(
    repoPath: string,
    branch: string,
    folder: string,
  ): Promise<string | null> {
    const other = (await listWorktrees(repoPath)).find(
      (entry) => entry.branch === branch && !samePath(entry.path, folder, platform),
    )
    if (!other) return null
    if (!(await isGoneForSure(other.path))) return other.path
    await dropEntry(repoPath, other.path)
    return null
  }

  /** A path as git writes it into its files. */
  function asGitPath(value: string): string {
    return platform === 'win32' ? value.replace(/\\/g, '/') : value
  }

  /** Takes away the folder `linkBack` makes an entry with, and the entry when it still has it. */
  async function clearStandIn(repoPath: string, standIn: string): Promise<void> {
    // Nothing but a `.git` file was ever in it.
    for (const name of await readdir(standIn).catch(() => [])) {
      await unlink(p.join(standIn, name, '.git')).catch(() => {})
      await rmdir(p.join(standIn, name)).catch(() => {})
    }
    await rmdir(standIn).catch(() => {})
    for (const entry of (await listWorktrees(repoPath)).slice(1)) {
      if (!isInside(entry.path, standIn, platform)) continue
      // Twice, for one that git was still making.
      const force = ['--force', '--force']
      const result = await git(repoPath, ['worktree', 'remove', ...force, '--', entry.path])
      if (!ok(result)) throw gitError('git worktree remove', result)
    }
  }

  /**
   * Makes git know a folder again whose entry it dropped, as it does for a drive that is away. The
   * new entry is made with a folder of its own and gets an index with what the branch has, so all
   * that is not committed shows as a change. Only then it is pointed at the folder, where nothing
   * but the `.git` file is written. Stopped anywhere, the next try starts over or finishes it.
   */
  async function linkBack(
    repoPath: string,
    folder: string,
    branch: string,
    entries: string,
    name: string,
    standIn: string,
  ): Promise<string> {
    if ((await branchHead(repoPath, branch)) === null) {
      throw keptAsIs(folder, t('worktree.branchGone', { branch }))
    }
    const other = await checkedOutElsewhere(repoPath, branch, folder)
    if (other !== null) {
      throw keptAsIs(folder, t('worktree.branchElsewhere', { branch, path: other }))
    }
    const made = p.join(standIn, name)
    const added = await git(
      repoPath,
      [...longPaths, 'worktree', 'add', '--no-checkout', '--', made, branch],
      WORKTREE_ADD_TIMEOUT_MS,
    )
    if (!ok(added)) throw gitError('git worktree add', added)
    const linked = await verifyWorktreeDotGit(made, platform)
    if (!linked.ok) throw new HostError('git_error', linked.reason)
    const entry = await canonical(linked.gitDir)
    if (!samePath(p.dirname(entry), entries, platform)) {
      throw new HostError('git_error', `Unexpected gitdir ${entry} of a new worktree`)
    }
    for (const args of [
      ['read-tree', 'HEAD'],
      ['update-index', '-q', '--refresh'],
    ]) {
      const at = [`--git-dir=${entry}`, `--work-tree=${folder}`]
      const result = await git(
        folder,
        [...longPaths, '-c', 'core.fsmonitor=false', ...at, ...args],
        WORKTREE_ADD_TIMEOUT_MS,
      )
      // It ends with 1 when some file differs from the branch.
      const differs = args[0] === 'update-index' && result.failure === null && result.code === 1
      if (!ok(result) && !differs) throw gitError(`git ${args[0]}`, result)
    }
    await writeFileAtomic(p.join(entry, 'gitdir'), `${asGitPath(p.join(folder, '.git'))}\n`)
    return entry
  }

  /**
   * Has git know a worktree's folder that is still there, as it is. Resolves to false when it has
   * no `.git` file, which leaves nothing to go by.
   */
  async function relink(repoPath: string, target: string, branch: string): Promise<boolean> {
    const folder = await canonical(target)
    const dotGit = p.join(folder, '.git')
    let text: string | null
    try {
      text = (await lstat(dotGit)).isFile() ? await readFile(dotGit, 'utf8') : null
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
    if (text === null) throw keptAsIs(target, t('worktree.notOfProject'))
    const commonDir = await commonDirOf(repoPath)
    const entries = p.join(commonDir, 'worktrees')
    const pointer = parseDotGitPointer(text)
    const leadsTo =
      pointer === null ? null : await canonicalOrResolved(resolveGitPath(folder, pointer, platform))
    const leadsHere = leadsTo !== null && samePath(p.dirname(leadsTo), entries, platform)
    const leadsSomewhere = leadsTo !== null && (await isDirectory(leadsTo))
    if (leadsHere && leadsSomewhere && (await isEntryFor(leadsTo, folder, branch))) return true
    let entry = await ownEntryOf(entries, folder)
    // Only a project that was moved leaves files that lead to where it was, and still knows them.
    if (leadsTo !== null && !leadsHere && (entry === null || leadsSomewhere)) {
      throw keptAsIs(target, t('worktree.notOfProject'))
    }
    const key = createHash('sha256').update(pathKey(folder, platform)).digest('hex')
    const standIn = p.join(commonDir, `${STAND_IN}${key.slice(0, 8)}`)
    if (entry === null) {
      await clearStandIn(repoPath, standIn)
      const name = p.basename(leadsTo ?? folder)
      entry = await linkBack(repoPath, folder, branch, entries, name, standIn)
    }
    if (leadsTo === null || !samePath(leadsTo, entry, platform)) {
      await writeFileAtomic(dotGit, `gitdir: ${asGitPath(entry)}\n`)
    }
    await clearStandIn(repoPath, standIn)
    return true
  }

  /**
   * Gets a worktree's folder ready for `git worktree add`, or finds that none needs to be made: one
   * that git knows stays, and one it no longer knows is linked back. What the branch does not have
   * is never deleted, so a folder with such files, or with something else in its place, rejects.
   */
  async function prepareTargetForRecreate(
    repo: string,
    targetPath: string,
    branch: string,
    root: string,
    container?: string,
  ): Promise<'intact' | 'ready'> {
    const info = await lstat(targetPath).catch(() => null)
    if (await isDirectory(targetPath)) {
      try {
        if (await relink(repo, targetPath, branch)) return 'intact'
      } catch (error) {
        if (isHostError(error) && error.code === 'conflict') throw error
        throw keptAsIs(targetPath, messageOf(error))
      }
      if (info?.isDirectory() !== true) throw keptAsIs(targetPath, t('worktree.notOfProject'))
      const head = await branchHead(repo, branch)
      const at = { exec, platform, commonDir: await commonDirOf(repo), folder: targetPath }
      const file = await fileNotIn(at, head).catch((error: unknown) => {
        throw keptAsIs(targetPath, messageOf(error))
      })
      if (file !== null) {
        const reason =
          head === null
            ? t('worktree.branchGone', { branch })
            : t('worktree.otherFiles', { branch, file })
        throw keptAsIs(targetPath, reason)
      }
      await removeContainerSafely(targetPath, platform, { retryDelaysMs: removeRetryDelaysMs })
    } else if (info !== null && !info.isSymbolicLink()) {
      throw keptAsIs(targetPath, t('worktree.notOfProject'))
    } else if (!(await isGoneForSure(targetPath, container))) {
      throw worktreeOutOfReach(root)
    }
    await dropEntry(repo, targetPath)
    await checkedOutElsewhere(repo, branch, targetPath)
    return 'ready'
  }

  const recreating = new Map<string, Promise<void>>()

  /** Sessions that share a worktree may need it at the same time: they wait for one run. */
  function recreate(
    projectPath: string,
    record: WorktreeRecord,
    options?: RecreateWorktreeOptions,
  ): Promise<void> {
    const key = pathKey(record.path, platform)
    const running = recreating.get(key)
    if (running) return running
    const run = recreateAll(projectPath, record, options).finally(() => recreating.delete(key))
    recreating.set(key, run)
    return run
  }

  async function recreateAll(
    projectPath: string,
    record: WorktreeRecord,
    options?: RecreateWorktreeOptions,
  ): Promise<void> {
    checkWorktreeBranch(record.branch)
    const root = p.dirname(record.path)
    const container = await containerOf(projectPath, record)
    const addAt = async (
      repo: string,
      targetPath: string,
      config: readonly string[] = [],
    ): Promise<void> => {
      const { branch } = record
      if (
        (await prepareTargetForRecreate(repo, targetPath, branch, root, container)) === 'intact'
      ) {
        return
      }
      if ((await branchHead(repo, branch)) === null) {
        throw notFound(t('worktree.branchGone', { branch }))
      }
      const result = await git(
        repo,
        [...longPaths, ...config, 'worktree', 'add', '--', targetPath, branch],
        WORKTREE_ADD_TIMEOUT_MS,
      )
      if (!ok(result)) throw gitError('git worktree add', result)
      const verified = await verifyWorktreeDotGit(targetPath, platform)
      if (!verified.ok) throw new HostError('git_error', verified.reason)
    }
    if (!record.repositories || record.repositories.length === 0) {
      await addAt(projectPath, record.path)
      if (record.cwd) await mkdir(record.cwd, { recursive: true })
      return
    }

    if (!(await isDirectory(record.path)) && !(await isGoneForSure(record.path, container))) {
      throw worktreeOutOfReach(root)
    }
    await mkdir(record.path, { recursive: true })
    const layers = groupByNestingLayers(record.repositories, (entry) => entry.path, platform)
    for (const layer of layers) {
      // The first failure waits for the others, so that a retry finds none of them still at work.
      const failures: unknown[] = []
      await mapLimit(layer, TASK_FOLDER_CONCURRENCY, async (entry) => {
        const noRecurse = hasNestedChild(entry.path, record.repositories!)
          ? ['-c', 'submodule.recurse=false']
          : []
        await addAt(entry.repo, entry.path, noRecurse).catch((error: unknown) => {
          failures.push(error)
        })
      })
      // A branch that is gone lets a session start over, which must wait for what was kept.
      const kept = failures.find((error) => !(isHostError(error) && error.code === 'not_found'))
      if (failures.length > 0) throw kept ?? failures[0]
    }

    // Restore plain-folder root entries identically to initial creation; existing entries in the
    // container are skipped by sharePlainProjectEntries so recreation stays idempotent.
    const canonicalContainer = await canonical(record.path).catch(() => record.path)
    const canonicalProjectPath = await canonical(projectPath).catch(() => projectPath)
    const ownerRoot = await canonical(options?.projectRoot ?? projectPath).catch(
      () => options?.projectRoot ?? projectPath,
    )
    const allProjectRepos: string[] = []
    const seenRepos = new Set<string>()
    for (const repo of [
      ...(options?.projectRepositories ?? []),
      ...record.repositories.map((entry) => entry.repo),
    ]) {
      const candidate = p.isAbsolute(repo) ? repo : p.resolve(ownerRoot, repo)
      const resolved = await canonical(candidate).catch(() => candidate)
      const key = pathKey(resolved, platform)
      if (seenRepos.has(key)) continue
      seenRepos.add(key)
      allProjectRepos.push(resolved)
    }
    const ownerIsRepo =
      allProjectRepos.some(
        (repo) => samePath(ownerRoot, repo, platform) || isInside(ownerRoot, repo, platform),
      ) || (await exists(p.join(ownerRoot, '.git')))
    if (!ownerIsRepo) {
      const targetProjectRoot = inferTaskFolderProjectRoot({
        containerRoot: canonicalContainer,
        projectRoot: ownerRoot,
        sessionCwd: canonicalProjectPath,
        existingCwd: record.cwd
          ? await canonical(record.cwd).catch(() => record.cwd!)
          : canonicalContainer,
        repositories: record.repositories,
        platform,
      })
      await sharePlainProjectEntries({
        sourceDir: ownerRoot,
        targetDir: targetProjectRoot,
        repositoryRoots: allProjectRepos,
        platform,
        log: deps.log ? (level, message) => deps.log!(level, message) : undefined,
      })
    }

    if (record.cwd) await mkdir(record.cwd, { recursive: true })
  }

  /** A worktree's folders with their repositories: one, or each of a task folder. */
  function partsOf(projectPath: string, record: WorktreeRecord): { repo: string; path: string }[] {
    if (record.repositories && record.repositories.length > 0) return record.repositories
    return [{ repo: projectPath, path: record.path }]
  }

  async function prune(projectPath: string, record: WorktreeRecord): Promise<void> {
    const container = await containerOf(projectPath, record)
    await mapLimit(partsOf(projectPath, record), TASK_FOLDER_CONCURRENCY, async (part) => {
      if (await isGoneForSure(part.path, container)) await dropEntry(part.repo, part.path)
    })
  }

  async function isGone(projectPath: string, record: WorktreeRecord): Promise<boolean> {
    return isGoneForSure(record.path, await containerOf(projectPath, record))
  }

  async function isIntact(record: WorktreeRecord): Promise<boolean> {
    if (!(await isDirectory(record.path))) return false
    if (record.cwd && !(await isDirectory(record.cwd))) return false
    for (const { path: folder } of partsOf('', record)) {
      if (!(await isDirectory(folder))) return false
      const verified = await verifyWorktreeDotGit(folder, platform)
      if (!verified.ok) return false
      if (!(await isEntryFor(verified.gitDir, folder, record.branch))) return false
    }
    return true
  }

  return {
    rootFor,
    defaultBase,
    resolveLinkedWorktree,
    create,
    renameBranch,
    copyLocalFiles: (projectPath, worktreePath, extra) =>
      copyLocalFiles(exec, platform, projectPath, worktreePath, extra),
    runSetup: (command, options) => runSetup(command, options, { platform, control, now }),
    inspect,
    remove,
    addRepository,
    recreate,
    prune,
    isGone,
    isIntact,
  }
}
