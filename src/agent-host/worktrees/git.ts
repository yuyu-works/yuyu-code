// The git and file system side of a session's worktree: creating it with its branch, inspecting
// what removing it would lose, and removing or recreating it. Nothing here fetches, removes
// changes the user was not shown, or changes the repository's config.

import { createHash, randomBytes } from 'node:crypto'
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
  WorktreeRepositoryInspection,
  WorktreeRepositoryRecord,
  WorktreeSavedCommits,
  WorktreeUnsavedCommits,
} from '@shared/git'
import type { Platform } from '@shared/platform'
import { HostError, invalidParams, isHostError, notFound } from '../errors'
import { execBaseEnv, GIT_TIMEOUT_MS, type Exec, type ExecResult } from '../git/exec'
import { t } from '../i18n'
import { mapLimit } from '../map-limit'
import { canonicalizePath, folderName, isAbsolutePath, isInside, pathKey, samePath } from '../paths'
import { processControl, type ProcessControl } from '../process-tree'
import { writeFileAtomic, type WorktreeRecord } from '../storage'
import {
  HiddenWorkError,
  requireDraftConsent,
  worktreeOutOfReach,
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
import {
  branchCandidates,
  CHECKOUT_WORKERS_CONFIG_RE,
  claimFolder,
  createConcurrencyGate,
  defaultCheckoutWorkers,
  dotGitKind,
  exists,
  groupEntriesByKey,
  isDirectory,
  isPreAddBranchCollision,
  isWorktreeGitdirPointer,
  normalizeRelativeRepoPath,
  parallelCheckoutEnv,
  parseDotGitPointer,
  PRECHECK_COMMAND_LIMIT,
  probeCreateRepositories,
  readWorktreeListWithRetry,
  resolveGitPath,
  snapshotPreAdd,
  stoppedMidway,
  verifyWorktreeDotGit,
  wantedBranch,
} from './checkout-env'
export { exists, parseDotGitPointer, resolveGitPath, stoppedMidway, verifyWorktreeDotGit }
import { copyLocalFiles } from './copy'
import { incompleteMergeCheck, originMergeRef, readDeliveryRefs } from './delivery-refs'
import { cleanSubmodules, inspectHidden, HiddenWorkReview } from './inside'
import { createWorktreeLister } from './list'
import { readRefLog } from './ref-log'
import {
  countOutside,
  laneMerged,
  laneOf,
  laneKey,
  parallelTargets,
  retainedBranches,
} from './retained-branches'
import { LocalFiles, type LocalInspection } from './local-files'
import { gitError, goneCheck, ok, type ListedWorktree } from './stale-entries'
export type { ListedWorktree }
import { sameWorktreeState, worktreeHeld, worktreeUnsettled } from './held-work'
import {
  branchFromTemplate,
  checkWorktreeBase,
  checkWorktreeBranch,
  cleanSlug,
  folderNameFor,
  insideRoot,
} from './names'
import { SavedCommits, type LeavingCommit } from './saved-commits'
import { runSetup } from './setup'
import type { AgentDirCopy } from './agent-copies'
import {
  computeTaskFolderLayout,
  ContainerCleanup,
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
import {
  beforeRemoval,
  leftoverChecks,
  guardOf,
  watchCheckout,
  checkoutMarker,
  finishMovedCheckout,
  interruptedRemoval,
  isRetryableWorktreeRemoveError,
  planTaskRemoval,
  requireOriginalCheckout,
  requireTaskFolders,
  requireWanted,
} from './task-removal'
import { branchRemoval, stashNotices } from './branch-removal'
import { DraftChecks } from './draft-checks'
import { fileNotIn } from './unlisted'
import { YUYU_HOME_FOLDER } from '@shared/storage'
import { activeTurnKey, worktreeTurns } from './turns'
import { upstreamRef } from './upstream'
import { matchRegisteredLinkedWorktree } from './mutual-links'

/** Checking out a large repository takes a while. */
export const WORKTREE_ADD_TIMEOUT_MS = 300_000
export const WORKTREE_REMOVE_TIMEOUT_MS = 120_000
const MAX_SUFFIX = 100
/** Names tried with random hex once every numbered one is taken. */
const RANDOM_SUFFIXES = 5
/** How often a create goes on with another name after Git found the one it chose taken. */
const MAX_LOST_NAMES = 20
/**
 * What Git says, in the C locale every command runs in, when it finds the record of a worktree
 * that another program is just adding: the file is there and still empty.
 */
const UNREADABLE_RECORD_RE =
  /failed to read '?(?:[^\r\n]*[\\/])?worktrees[\\/]([^\\/\r\n]+)[\\/]commondir/i
const DEFAULT_ADD_RETRY_DELAYS_MS = [100, 200, 400, 800] as const
/** Room for the pairs of several hundred worktrees with a few targets and two checks each. */
const MERGE_CHECK_CACHE_SIZE = 4096
const DEFAULT_REMOVE_RETRY_DELAYS_MS = [100, 200, 400, 800] as const
/** Begins the name of the folder in the project's `.git` that a worktree's new entry is made with. */
const STAND_IN = 'yuyu-relink-'
interface TakenNames {
  local: Set<string>
  remote: string[]
}

export interface WorktreeGitDeps {
  exec: Exec
  platform: Platform
  homeDir: string
  userDataPath?: string
  control?: ProcessControl
  now?: () => number
  /** Hex for a branch without a usable slug. */
  random?: () => string
  /** 遇到 Windows EBUSY 等临时占用时的重试退避间隔（毫秒），测试中可缩短。 */
  removeRetryDelaysMs?: readonly number[]
  /** The waits before an add is tried again after another worktree's record could not be read. */
  addRetryDelaysMs?: readonly number[]
  /** 可选路径规范化实现，默认使用 fs.realpath；测试模拟跨平台路径时可注入。 */
  realpath?: (value: string) => Promise<string>
  /** 可选读取目录 `.git` 指针文件的实现，默认读取磁盘文件；测试可注入。 */
  readDotGitPointer?: (dir: string) => Promise<string | null>
  /** Optional environment supplier used to resolve the active `git` binary; defaults to `exec`'s env. */
  env?: () => NodeJS.ProcessEnv
  /** Parallel checkout workers for `git worktree add`; defaults to `cpus - 2` capped at 8 (disabled under 4 CPUs). */
  checkoutWorkers?: number
  spares?: import('./spares').SpareWorktrees
  log?: (level: 'info' | 'warn' | 'error', message: string) => void
}

const COMMIT_OID_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/

export { parseWorktreeListPorcelainZ as parseWorktreeList } from './list'

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
export function createWorktreeGit(deps: WorktreeGitDeps): WorktreeGit {
  const { exec, platform, homeDir } = deps
  const p = platform === 'win32' ? path.win32 : path.posix
  const local = new LocalFiles(deps, commonDirOf)
  const isGoneForSure = goneCheck(platform)
  const control = deps.control ?? processControl(platform)
  const now = deps.now ?? Date.now
  const random = deps.random ?? (() => randomBytes(3).toString('hex'))
  const removeRetryDelaysMs = deps.removeRetryDelaysMs ?? DEFAULT_REMOVE_RETRY_DELAYS_MS
  const addRetryDelaysMs = deps.addRetryDelaysMs ?? DEFAULT_ADD_RETRY_DELAYS_MS
  // Paths in a worktree of a deep project easily pass MAX_PATH on Windows.
  const longPaths = platform === 'win32' ? ['-c', 'core.longpaths=true'] : []
  const checkoutWorkers = deps.checkoutWorkers ?? defaultCheckoutWorkers()
  const preCheckGate = createConcurrencyGate(PRECHECK_COMMAND_LIMIT)

  const sleep = (ms: number): Promise<void> =>
    ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms))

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

  function runWorktreeRemove(
    repoPath: string,
    worktreePath: string,
    force: readonly string[],
    state?: object,
    options?: RemoveWorktreeOptions,
  ): Promise<ExecResult> {
    return inTurn([repoPath], async () => {
      await beforeRemoval(state)
      await local.recheck(state)
      const expected = laneOf(state)
      if (expected) {
        const now = await entryOf(repoPath, worktreePath)
        if (now?.head !== expected.head || now?.branch !== expected.branch) {
          throw new HostError('conflict', t('worktree.changedSinceInspected'))
        }
      }
      if (force.length) await drafts.recheck(worktreePath, state)
      await guardOf(state)?.check(false)
      requireWanted(options)
      return git(
        repoPath,
        [...longPaths, 'worktree', 'remove', ...force, '--', worktreePath],
        WORKTREE_REMOVE_TIMEOUT_MS,
      )
    })
  }

  async function removeWorktreeWithRetry(
    repoPath: string,
    worktreePath: string,
    force: readonly string[],
    state: WorktreeInspection,
    options: RemoveWorktreeOptions,
    containerRoot?: string,
  ): Promise<void> {
    const finishMoved = await finishMovedCheckout(worktreePath, options, state)
    for (let attempt = 0; ; attempt++) {
      const result = await runWorktreeRemove(repoPath, worktreePath, force, state, options)
      if (ok(result)) return
      if (!isRetryableWorktreeRemoveError(result)) {
        throw gitError('git worktree remove', result)
      }
      // Windows 上 git worktree remove 可能已注销 Git 登记但因目录句柄占用而 rmdir 失败；
      // 若已不在 listWorktrees 中且目录仍在，改走安全残留目录清理（自带 EBUSY 重试）。
      if (!(await entryOf(repoPath, worktreePath))) {
        await dropEntry(repoPath, worktreePath, undefined, state)
        if (finishMoved) return finishMoved()
        if (await exists(worktreePath)) await guardOf(state)?.check(true)
        if (await isSafeLeftoverDir(repoPath, worktreePath, containerRoot)) {
          return removeLeftover(repoPath, worktreePath, state, options)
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

  const gitEnv = (): NodeJS.ProcessEnv | undefined => deps.env?.() ?? execBaseEnv(exec)
  const git = (
    cwd: string,
    args: string[],
    timeoutMs = GIT_TIMEOUT_MS,
    env?: NodeJS.ProcessEnv,
  ): Promise<ExecResult> => exec('git', args, env ? { cwd, timeoutMs, env } : { cwd, timeoutMs })

  const savedCommits = new SavedCommits((cwd, args) => git(cwd, args), now)

  const realpathFn = deps.realpath ?? realpath
  const canonical = (value: string): Promise<string> =>
    canonicalizePath(value, platform, realpathFn)

  /** The folder all worktrees of the repository share, or null when `repo` is in none. */
  async function commonGitDir(repo: string): Promise<string | null> {
    const result = await git(repo, ['rev-parse', '--git-common-dir'])
    if (result.failure === 'timeout' || result.failure === 'killed') {
      throw gitError('git rev-parse', result)
    }
    const raw = ok(result) ? result.stdout.trim() : ''
    return raw === '' ? null : canonicalOrResolved(resolveGitPath(repo, raw, platform))
  }

  const repoTurnKey = async (repo: string): Promise<string> =>
    pathKey((await commonGitDir(repo)) ?? (await canonicalOrResolved(repo)), platform)

  /** The only way to change a repository's worktrees; see `worktreeTurns`. */
  const inTurn = worktreeTurns(repoTurnKey)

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
    const entryKind = await dotGitKind(resolved, platform)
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

  const listWorktrees = createWorktreeLister({
    git: (cwd, args) => git(cwd, args),
    canonical,
    platform,
    env: deps.env ?? (() => execBaseEnv(exec) ?? process.env),
    now,
  })

  /** Git's entry of the worktree recorded at `target`, which may lead there through a link. */
  async function entryOf(
    repo: string,
    target: string,
    purpose: 'display' | 'remove' = 'remove',
  ): Promise<ListedWorktree | undefined> {
    const real = await canonicalOrResolved(target)
    return (await listWorktrees(repo, { purpose }))
      .slice(1)
      .find(({ path: at }) => samePath(at, real, platform) || samePath(at, target, platform))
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
    const check = await matchRegisteredLinkedWorktree(
      listed,
      toplevel,
      gitDir,
      commonDir,
      deps.readDotGitPointer === undefined,
      { platform, canonical, parseDotGitPointer, resolveGitPath, listWorktrees },
    )
    if (check.kind !== 'ok') return check
    const { mainEntry, matched } = check
    await spares?.opened(matched.path)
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

  async function primaryRemote(repo: string, strict = false): Promise<string | null> {
    const remotesResult = await git(repo, ['remote'])
    if (strict && !ok(remotesResult)) throw gitError('git remote', remotesResult)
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
    const localPromise = preCheckGate(() => resolveCommit(repo, `refs/heads/${checked}`))
    const remoteDirectPromise = preCheckGate(() =>
      resolveCommit(repo, `refs/remotes/${checked}`),
    ).then(
      (oid) => ({ ok: true as const, oid }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    const localOid = await localPromise
    if (localOid !== null) return { base: checked, baseOid: localOid }
    const remoteDirect = await remoteDirectPromise
    if (!remoteDirect.ok) throw remoteDirect.error
    if (remoteDirect.oid !== null) return { base: checked, baseOid: remoteDirect.oid }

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

  const readWorktreeListFresh = (repo: string): Promise<ListedWorktree[] | null> =>
    readWorktreeListWithRetry(() => listWorktrees(repo), UNREADABLE_RECORD_RE)

  async function captureWorktreePreAddState(
    repoPath: string,
    branch: string,
    targetPath: string,
  ): Promise<WorktreePreAddState> {
    const [branchExistedBefore, listedBefore, dirExistedBefore] = await Promise.all([
      hasLocalBranch(repoPath, branch).catch(() => true),
      readWorktreeListFresh(repoPath),
      exists(targetPath).catch(() => true),
    ])
    const snap = await snapshotPreAdd({
      branchKey: fold(branch),
      targetPath,
      canonicalOrResolved,
      localBranches: branchExistedBefore ? new Set([fold(branch)]) : new Set(),
      listed: listedBefore,
      dirExistedBefore,
      platform,
    })
    return snap
  }

  /** After checking the whole rollback, remove only this attempt's own registration and branch. */
  async function rollbackAttemptedWorktree(
    target: RollbackWorktreeTarget,
    branch: string,
    options: { containerRoot?: string; ownedRoot?: string } = {},
  ): Promise<void> {
    const canonicalRepo = await canonical(target.repo).catch(() => p.resolve(target.repo))
    const canonicalTarget = await canonicalOrResolved(target.path)
    const listed = await listWorktrees(target.repo).catch(() => null)
    const findOwnWorktree = (entries: readonly ListedWorktree[] | null) =>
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
      !listed ||
      listed.some(
        (entry) =>
          entry !== ownWorktree && entry.branch !== null && fold(entry.branch) === fold(branch),
      )
    // The hook may also have committed directly on the new branch.
    const branchHeadBeforeDelete = await branchHead(target.repo, branch).catch(() => null)
    const branchOwnedByAttempt =
      !target.branchExistedBefore &&
      !checkedOutElsewhere &&
      branchHeadBeforeDelete === target.baseOid &&
      ((ownWorktreeOwned && ownWorktree?.branch === branch) || target.worktreeAddSucceeded)

    let worktreeRemoved = !ownWorktreeOwned
    if (ownWorktreeOwned && ownWorktree) {
      const undo = () =>
        runWorktreeRemove(target.repo, ownWorktree.path, ['--force']).catch(() => null)
      const removed = await undo()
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
        const retryRemove = await undo()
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

  /** Whether a failed add only met the record of another worktree that is still being written. */
  async function metUnreadableRecord(
    repo: string,
    targetPath: string,
    result: ExecResult,
  ): Promise<boolean> {
    if (result.failure !== null) return false
    const id = UNREADABLE_RECORD_RE.exec(result.stderr)?.[1]
    if (id === undefined) return false
    const commonDir = await commonGitDir(repo).catch(() => null)
    if (commonDir === null) return false
    const record = p.join(commonDir, 'worktrees', id)
    // Git takes its own record back when it fails, so one that is gone is no longer in the way.
    const pointer = await readFile(p.join(record, 'gitdir'), 'utf8').catch(() => '')
    if (pointer.trim() === '') return true
    const folder = p.dirname(resolveGitPath(record, pointer, platform))
    return !samePath(
      await canonicalOrResolved(folder),
      await canonicalOrResolved(targetPath),
      platform,
    )
  }

  /**
   * Clears what an add that met an unreadable record left behind: the branch, which Git makes
   * first. False when that is not certain to be this add's own and empty, or not known yet
   * because the record still cannot be read.
   */
  async function clearFailedAdd(
    target: Pick<RollbackWorktreeTarget, 'repo' | 'path' | 'baseOid' | 'branchExistedBefore'>,
    branch: string,
  ): Promise<boolean> {
    const listed = await listWorktrees(target.repo).catch(() => null)
    if (listed === null) return false
    const canonicalTarget = await canonicalOrResolved(target.path)
    if (listed.some((entry) => samePath(entry.path, canonicalTarget, platform))) return false
    const files = await readdir(target.path).catch((error: NodeJS.ErrnoException) =>
      error.code === 'ENOENT' ? [] : null,
    )
    if (files === null || files.length > 0) return false
    const head = await branchHead(target.repo, branch).catch(() => undefined)
    if (head === null) return true
    if (
      head !== target.baseOid ||
      target.branchExistedBefore ||
      listed.some((entry) => entry.branch !== null && fold(entry.branch) === fold(branch))
    ) {
      return false
    }
    const ref = `refs/heads/${branch}`
    const log = await git(target.repo, ['log', '-g', '--format=%gs', ref, '--'])
    if (!ok(log) || log.stdout.trim() !== `branch: Created from ${target.baseOid}`) return false
    return ok(await git(target.repo, ['update-ref', '-d', ref, target.baseOid]))
  }

  /**
   * True when parallel checkout must not be injected: low-CPU/disabled setting, `GIT_CONFIG` or
   * `checkout.workers`/`includeIf` in env, any `checkout.workers` or `includeIf` in git config,
   * or a config query failure.
   */
  async function hasConfiguredCheckoutWorkers(repo: string): Promise<boolean> {
    if (checkoutWorkers <= 1) return true
    if (parallelCheckoutEnv(gitEnv(), checkoutWorkers) === undefined) return true
    return (await git(repo, ['config', '--get-regexp', CHECKOUT_WORKERS_CONFIG_RE])).code !== 1
  }

  async function readRepoPreCheck(repo: string) {
    const workersPromise =
      checkoutWorkers <= 1 || parallelCheckoutEnv(gitEnv(), checkoutWorkers) === undefined
        ? Promise.resolve(true)
        : preCheckGate(() => hasConfiguredCheckoutWorkers(repo))
    const [taken, listed, workersConfigured] = await Promise.all([
      preCheckGate(() => takenNames(repo)),
      preCheckGate(() => readWorktreeListFresh(repo)),
      workersPromise,
    ])
    return {
      repo,
      taken,
      listed,
      registered: listed ? listed.slice(1).map((entry) => entry.path) : [],
      workersConfigured,
    }
  }

  /**
   * Runs `git worktree add`, again after a short wait when it met a worktree that a program
   * outside Kettu is adding. `target` tells what a new branch's add may clear before that; an add
   * of an existing branch leaves nothing.
   */
  async function runWorktreeAdd(
    repo: string,
    targetPath: string,
    args: readonly string[],
    created?: { target: RollbackWorktreeTarget; branch: string },
    workersConfigured?: boolean,
  ): Promise<ExecResult> {
    return inTurn([repo], async () => {
      const configured = workersConfigured ?? (await hasConfiguredCheckoutWorkers(repo))
      const addEnv = configured ? undefined : parallelCheckoutEnv(gitEnv(), checkoutWorkers)
      const add = (): Promise<ExecResult> =>
        git(repo, [...longPaths, ...args], WORKTREE_ADD_TIMEOUT_MS, addEnv)
      const clear = async (): Promise<boolean> =>
        created === undefined || clearFailedAdd(created.target, created.branch)
      let result = await add()
      for (const delay of addRetryDelaysMs) {
        if (ok(result) || !(await metUnreadableRecord(repo, targetPath, result))) return result
        await sleep(delay)
        if (await clear()) result = await add()
      }
      if (!ok(result) && (await metUnreadableRecord(repo, targetPath, result))) await clear()
      return result
    })
  }

  const isCollision = (repo: string, branch: string, result: ExecResult, existed: boolean) =>
    isPreAddBranchCollision({
      branch,
      stdout: result.stdout,
      stderr: result.stderr,
      platform,
      branchExistedBefore: existed,
      branchExistsNow: async () => (await branchHead(repo, branch).catch(() => null)) !== null,
    })

  type Creating = WorktreeRequest & { localFilesId: string }
  const { spares } = deps
  spares?.bind(rootFor, resolveCurrentOrDefaultBase, commonDirOf)
  const mark = checkoutMarker(platform, commonDirOf)
  async function createSingle(request: Creating): Promise<WorktreeRecord> {
    const project = request.projectPath
    const info = await resolveRepoRoot(project)
    const { canonicalPath: canonicalProject, canonicalRepoRoot, isSubdir } = info
    const repoRoot = isSubdir ? canonicalRepoRoot : project
    const resolveSingleBase = async (): Promise<{ base: string; baseOid: string }> => {
      if (request.base === undefined) {
        const resolved = await resolveCurrentOrDefaultBase(repoRoot)
        if (resolved === null) throw invalidParams(t('worktree.repoUnborn', { path: project }))
        return resolved
      }
      const resolved = await resolveExplicitBase(repoRoot, request.base)
      if (resolved === null) {
        throw invalidParams(t('worktree.baseNotFound', { base: JSON.stringify(request.base) }))
      }
      return resolved
    }
    const wanted = wantedBranch(request, random)
    const root = await rootFor(repoRoot, request.root)
    return inTurn([repoRoot], async () => {
      let [{ base, baseOid }, pre] = await Promise.all([
        resolveSingleBase(),
        readRepoPreCheck(repoRoot),
      ])
      let lost = 0
      let pool = isSubdir ? undefined : spares
      for (const branch of branchCandidates(wanted, MAX_SUFFIX, RANDOM_SUFFIXES, random)) {
        checkWorktreeBranch(branch)
        if (isTaken(pre.taken, branch, request.takenByPullRequest)) continue
        const folder = p.join(root, folderNameFor(branch, platform))
        if (!insideRoot(root, folder, platform)) throw invalidParams(t('worktree.outsideRoot'))
        if (pre.registered.some((entry) => samePath(entry, folder, platform))) continue
        if (!(await claimFolder(folder))) continue
        const preAdd =
          lost === 0
            ? await snapshotPreAdd({
                branchKey: fold(branch),
                targetPath: folder,
                canonicalOrResolved,
                localBranches: pre.taken.local,
                listed: pre.listed,
                dirExistedBefore: false,
                platform,
              })
            : await captureWorktreePreAddState(repoRoot, branch, folder)
        const attempt: RollbackWorktreeTarget = {
          repo: repoRoot,
          path: folder,
          baseOid,
          ...preAdd,
          dirExistedBefore: false,
          worktreeAddSucceeded: false,
        }
        const reused = await pool?.claim(repoRoot, root, branch, baseOid)
        pool = undefined
        if (reused === 'retry') continue
        const result = reused
          ? null
          : await runWorktreeAdd(
              repoRoot,
              folder,
              ['worktree', 'add', '-b', branch, '--', folder, baseOid],
              { target: attempt, branch },
              pre.workersConfigured,
            )
        if (result && !ok(result)) {
          const collided = await isCollision(repoRoot, branch, result, attempt.branchExistedBefore)
          if (collided) {
            attempt.branchExistedBefore = true
            attempt.worktreeRegisteredBefore = true
          } else if (!(await metUnreadableRecord(repoRoot, folder, result))) {
            // An unreadable sibling prevents a reliable rollback. Keep the original add error.
            await rollbackAdd([attempt], branch, { ownedRoot: root })
          }
          // Only an empty folder goes, so nothing written there is lost.
          await rmdir(folder).catch(() => {})
          if (collided && ++lost <= MAX_LOST_NAMES) {
            ;({ base, baseOid } = await resolveSingleBase())
            pre = await readRepoPreCheck(repoRoot)
            continue
          }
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
          await mark(repoRoot, verified.gitDir, request.localFilesId)
          spares?.used()
          if (isSubdir) {
            const rel = p.relative(canonicalRepoRoot, canonicalProject)
            const mappedCwd = p.join(canonicalFolder, rel)
            await mkdir(mappedCwd, { recursive: true })
            const canonicalCwd = await canonical(mappedCwd).catch(() => mappedCwd)
            return { path: canonicalFolder, cwd: canonicalCwd, branch, base, baseOid }
          }
          return { path: canonicalFolder, branch, base, baseOid }
        } catch (error) {
          await rollbackAdd([attempt], branch, { ownedRoot: root })
          throw error
        }
      }
      throw new HostError(
        'conflict',
        t('worktree.namesTaken', { first: wanted, last: `${wanted}-${MAX_SUFFIX}` }),
      )
    })
  }

  async function rollbackAdd(
    attempted: readonly RollbackWorktreeTarget[],
    branch: string,
    options: { ownedRoot?: string; containerRoot?: string; wholeTask?: true },
  ): Promise<void> {
    const ordered = sortDeepestFirst(attempted, (entry) => entry.path, platform)
    const hasExternalWorktree = ordered.some(
      (entry) => entry.worktreeRegisteredBefore && !entry.worktreeAddSucceeded,
    )
    await inTurn(
      ordered.map((entry) => entry.repo),
      async () => {
        // A post-checkout hook can leave a private submodule commit even when the add fails.
        // Check the whole task before removing its first registration or branch.
        const folder = options.wholeTask ? options.containerRoot! : ordered[0]!.path
        const repositories = []
        for (const { repo, path, baseOid } of ordered) {
          const own = await entryOf(repo, path)
          if (own && (own.locked || own.head !== baseOid)) {
            throw new HostError('conflict', t('worktree.checkoutUnknown', { path }))
          }
          repositories.push({ repo, path, exists: await exists(path), unlisted: !own })
        }
        await assertNothingHidden(folder, folder, { exists: await exists(folder), repositories })
        for (const entry of ordered) await rollbackAttemptedWorktree(entry, branch, options)
        if (!options.wholeTask) return
        if (hasExternalWorktree) {
          await rmdir(folder).catch(() => {})
        } else {
          await removeContainerSafely(folder, platform, {
            retryDelaysMs: removeRetryDelaysMs,
          }).catch(() => {})
        }
      },
    )
  }

  async function createTaskFolder(
    request: Creating,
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

    const wanted = wantedBranch(request, random)
    const root = await rootFor(ownerRoot, request.root)
    const projectName = folderName(ownerRoot, platform)

    const turnResult = await inTurn(selected, async () => {
      // Resolve mutable base refs fresh once all repositories are probed and our turn starts.
      const resolvedBases = await mapLimit(selected, 2, async (repo) => {
        const key = pathKey(repo, platform)
        const given = givenBases.get(key)
        if (given === undefined) {
          return { repo, ...(await resolveRepoBase(repo, explicitBase)) }
        }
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
      const baseByKey = new Map(
        resolvedBases.map((entry) => [pathKey(entry.repo, platform), entry]),
      )

      const snapshots = await mapLimit(selected, TASK_FOLDER_CONCURRENCY, readRepoPreCheck)
      const snapshotsByKey = new Map(snapshots.map((s) => [pathKey(s.repo, platform), s]))
      const registered = snapshots.flatMap((s) => s.registered)

      let chosenBranch: string | null = null
      let container: string | null = null
      for (const branch of branchCandidates(wanted, MAX_SUFFIX, RANDOM_SUFFIXES, random)) {
        checkWorktreeBranch(branch)
        if (snapshots.some((s) => isTaken(s.taken, branch, request.takenByPullRequest))) continue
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

      let canonicalContainer: string
      let layout: ReturnType<typeof computeTaskFolderLayout>
      try {
        canonicalContainer = await canonical(container)
        layout = computeTaskFolderLayout({
          containerRoot: canonicalContainer,
          projectRoot: ownerRoot,
          sessionCwd: request.projectPath,
          repositories: selected,
          platform,
        })
      } catch (error) {
        await rmdir(container).catch(() => {})
        throw error
      }

      const created: WorktreeRepositoryRecord[] = []
      const attempted: RollbackWorktreeTarget[] = []
      const layers = groupByNestingLayers(layout.repositories, (entry) => entry.path, platform)
      const commonKeyByRepo = new Map(
        selected.map((repo) => [
          pathKey(repo, platform),
          activeTurnKey(repo) ?? pathKey(repo, platform),
        ]),
      )
      let firstError: unknown = null
      let madeMeanwhile = false
      try {
        for (let layerIdx = 0; layerIdx < layers.length; layerIdx++) {
          if (firstError !== null) break
          const layer = layers[layerIdx]!
          const groups =
            layer.length > 1
              ? groupEntriesByKey(
                  layer,
                  (entry) =>
                    commonKeyByRepo.get(pathKey(entry.repo, platform)) ??
                    pathKey(entry.repo, platform),
                )
              : layer.map((entry) => [entry])
          await mapLimit(groups, TASK_FOLDER_CONCURRENCY, async (entries) => {
            for (const entry of entries) {
              if (firstError !== null) break
              try {
                const key = pathKey(entry.repo, platform)
                const info = baseByKey.get(key)!
                const snap = snapshotsByKey.get(key)!
                await mkdir(p.dirname(entry.path), { recursive: true })
                if (firstError !== null) return
                const dirExistedBefore = await exists(entry.path).catch(() => true)
                const preAdd =
                  lost === 0 && layerIdx === 0 && !dirExistedBefore && entries.length === 1
                    ? await snapshotPreAdd({
                        branchKey: fold(chosenBranch),
                        targetPath: entry.path,
                        canonicalOrResolved,
                        localBranches: snap.taken.local,
                        listed: snap.listed,
                        dirExistedBefore,
                        platform,
                      })
                    : await captureWorktreePreAddState(entry.repo, chosenBranch, entry.path)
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
                const result = await runWorktreeAdd(
                  entry.repo,
                  entry.path,
                  [
                    ...noRecurse,
                    'worktree',
                    'add',
                    '-b',
                    chosenBranch,
                    '--',
                    entry.path,
                    info.baseOid,
                  ],
                  { target: attempt, branch: chosenBranch },
                  snap.workersConfigured,
                )
                if (!ok(result)) {
                  if (
                    await isCollision(entry.repo, chosenBranch, result, attempt.branchExistedBefore)
                  ) {
                    madeMeanwhile = true
                    attempt.branchExistedBefore = true
                    attempt.worktreeRegisteredBefore = true
                  }
                  throw gitError('git worktree add', result)
                }
                attempt.worktreeAddSucceeded = true
                const canonicalPath = await canonical(entry.path)
                attempt.path = canonicalPath
                const verified = await verifyWorktreeDotGit(canonicalPath, platform)
                if (!verified.ok) throw new HostError('git_error', verified.reason)
                await mark(entry.repo, verified.gitDir, request.localFilesId)
                created.push({
                  repo: entry.repo,
                  path: canonicalPath,
                  base: info.base,
                  baseOid: info.baseOid,
                })
              } catch (error) {
                firstError ??= error
              }
            }
          })
        }
        if (firstError !== null) throw firstError
        return {
          ok: true as const,
          canonicalContainer,
          chosenBranch,
          layout,
          created,
          attempted,
          baseByKey,
        }
      } catch (error) {
        await rollbackAdd(attempted, chosenBranch, {
          containerRoot: canonicalContainer,
          wholeTask: true,
        })
        if (madeMeanwhile && lost < MAX_LOST_NAMES) return { ok: false as const }
        throw error
      }
    })
    if (!turnResult.ok) {
      return createTaskFolder(
        request,
        ownerRoot,
        allProjectRepos,
        validRepos,
        requestedCanonical,
        lost + 1,
      )
    }
    const { canonicalContainer, chosenBranch, layout, created, attempted, baseByKey } = turnResult
    const createdByKey = new Map(created.map((item) => [pathKey(item.repo, platform), item]))
    const orderedRepos = selected.map((repo) => createdByKey.get(pathKey(repo, platform))!)

    const ownerIsRepo = allProjectRepos.some(
      (repo) => samePath(ownerRoot, repo, platform) || isInside(ownerRoot, repo, platform),
    )
    let agentCopies: AgentDirCopy[] = []
    let canonicalCwd: string
    try {
      if (!ownerIsRepo) {
        ;({ agentCopies } = await sharePlainProjectEntries({
          sourceDir: ownerRoot,
          targetDir: layout.projectRoot,
          repositoryRoots: allProjectRepos,
          platform,
          log: deps.log ? (level, message) => deps.log!(level, message) : undefined,
        }))
      }
      await mkdir(layout.cwd, { recursive: true })
      canonicalCwd = await canonical(layout.cwd)
    } catch (error) {
      await rollbackAdd(attempted, chosenBranch, {
        containerRoot: canonicalContainer,
        wholeTask: true,
      })
      throw error
    }
    const primary =
      orderedRepos.find(
        (item) =>
          samePath(request.projectPath, item.repo, platform) ||
          isInside(request.projectPath, item.repo, platform),
      ) ??
      (explicitBase !== undefined
        ? orderedRepos.find((item) => baseByKey.get(pathKey(item.repo, platform))?.matchedPreferred)
        : undefined) ??
      orderedRepos[0]!
    return {
      path: canonicalContainer,
      ...(samePath(canonicalCwd, canonicalContainer, platform) ? {} : { cwd: canonicalCwd }),
      branch: chosenBranch,
      base: primary.base,
      baseOid: primary.baseOid,
      repositories: orderedRepos,
      ...(agentCopies.length > 0 ? { agentCopies } : {}),
    }
  }

  async function create(request: Creating): Promise<WorktreeRecord> {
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

    const validRepos = await probeCreateRepositories({
      targets: requestedCanonical ?? canonicalProjectRepos,
      resolveCurrentOrDefaultBase,
    })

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

  const drafts = new DraftChecks((cwd, args) => git(cwd, args), platform)

  async function inspectUnlisted(
    repoPath: string,
    folder: string,
    commit: string | null,
    managedChildPaths?: ReadonlySet<string>,
  ) {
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
      return await drafts.unlisted(at, commit, !whole, managedChildPaths)
    } catch (error) {
      deps.log?.('warn', `Could not read what is not committed in ${folder}: ${messageOf(error)}`)
      throw new HostError('git_error', t('worktree.filesUnknown', { path: folder }))
    }
  }

  async function removeLeftover(
    repo: string,
    folder: string,
    state: WorktreeInspection,
    options: RemoveWorktreeOptions,
    base?: string,
  ) {
    const commit = state.checkout ?? state.head ?? (base ? await resolveCommit(repo, base) : null)
    await removeContainerSafely(folder, platform, {
      retryDelaysMs: removeRetryDelaysMs,
      ...leftoverChecks(state, options, local, () => inspectUnlisted(repo, folder, commit)),
    })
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
  ): Promise<boolean | null> {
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
      return result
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
  ): Promise<boolean | null> {
    for (const target of targets) {
      if (await isAncestor(repoPath, head, target)) return true
    }
    // Seconds each in a large repository, so only when no target has the branch's own commits.
    let complete = true
    for (const target of targets) {
      const merge = await remembered('merge-tree', mergesToNothing, repoPath, target, head)
      if (merge) return true
      const cherry = await remembered('cherry', cherryPickedInto, repoPath, target, head)
      if (cherry) return true
      if (merge === null || cherry === null) complete = false
    }
    return complete ? false : null
  }

  /**
   * The commits checked out in the worktree that would be lost or forgotten with it: work done on
   * another branch, or on none, that is neither pushed nor merged. Null when there are none.
   */
  async function unsavedCommits(
    repoPath: string,
    own: ListedWorktree,
    oid: string,
    known: readonly string[],
    exact: boolean,
  ): Promise<WorktreeUnsavedCommits | null> {
    const commits = await countOutside(exec, repoPath, oid, known, exact)
    if (commits === 0) return null
    // Work moved to another branch may have been merged somewhere else than the recorded base.
    const usual = await Promise.all(
      ['dev', 'develop', 'main', 'master'].map((name) =>
        resolveCommit(repoPath, `refs/remotes/origin/${name}`),
      ),
    )
    const targets = [...known, ...usual.filter((target): target is string => target !== null)]
    if (!exact && (await mergedInto(repoPath, oid, [...new Set(targets)]))) return null
    const loose = own.branch === null ? await savedCommits.loose(repoPath, oid, known) : null
    return (
      loose ?? {
        branch: own.branch ?? (await savedCommits.branchWith(repoPath, oid)),
        count: commits,
        commits: await savedCommits.list(repoPath, oid, known),
      }
    )
  }

  async function mergeTargets(repoPath: string, baseRefName: string): Promise<string[]> {
    const remoteOriginRef = originMergeRef(baseRefName)
    const targets = await Promise.all([
      resolveCommit(repoPath, baseRefName),
      upstreamRef((args) => git(repoPath, args), baseRefName, gitError).then((ref) =>
        ref === null ? null : resolveCommit(repoPath, ref),
      ),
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
  ): Promise<{ ref: string; oid: string } | null | undefined> {
    // An unreadable remote list tells us nothing about a merge into a named delivery branch.
    const remote = await primaryRemote(repoPath, true).catch(() => undefined)
    if (remote === undefined) return undefined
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
    targets: readonly string[],
  ): Promise<boolean> {
    if (own.detached && (await stoppedMidway(worktreePath, platform))) return true
    const oid = checkedOutCommit(own)
    if (oid === null || oid === branchOid) return false
    return !(await mergedInto(repoPath, oid, targets))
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
    purpose: 'display' | 'remove' = 'display',
    into?: readonly string[],
    id?: string,
    confirmed = false,
    automaticTask = false,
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
          unreachable: true,
        }
      }
      throw new HostError('git_error', `Repository directory does not exist: ${repoPath}`)
    }
    // Git still knows what a folder that is gone had checked out.
    const own = await entryOf(repoPath, worktreePath, purpose)
    const there = folderThere && own !== undefined
    if (purpose === 'remove' && there) {
      await requireOriginalCheckout(worktreePath, branch, own.branch, platform, id, confirmed)
    }
    // 若 Git 登记已移除但 Kettu 托管目录仍残留在磁盘（例如先前 Windows EBUSY 半完成态），
    // 保持 exists: true 以便用户看见并重试清理残留目录。
    const leftoverThere =
      folderThere && !there && (await isSafeLeftoverDir(repoPath, worktreePath, containerRoot))
    const existsOnDisk = there || leftoverThere
    const guard =
      purpose === 'remove' && existsOnDisk
        ? await watchCheckout(worktreePath, there, platform, id)
        : undefined
    const head = await branchHead(repoPath, branch)
    const changes = leftoverThere
      ? await inspectUnlisted(
          repoPath,
          worktreePath,
          head ?? (await resolveCommit(repoPath, baseOid)),
          managedChildPaths,
        )
      : !there
        ? { uncommitted: 0 }
        : automaticTask && !managedChildPaths
          ? await local.taskStatus(worktreePath)
          : await drafts.inspect(worktreePath, managedChildPaths)
    const tips = [...new Set([head, own?.head ?? null])].filter(
      (oid): oid is string => oid !== null,
    )
    const run = (args: string[]) => git(repoPath, into ? ['--no-replace-objects', ...args] : args)
    const retained =
      into || head === baseOid
        ? await retainedBranches(run, branch, into, fold, baseRefName, baseOid)
        : null
    const targets = into && retained ? retained.task : await mergeTargets(repoPath, baseRefName)
    const delivered =
      deliveredInto === undefined
        ? null
        : await deliveredTarget(repoPath, deliveredInto, [branch, own?.branch])
    let uncertainDelivery = delivered === undefined
    // At the work's own commit the branch only shows that it was pushed there, unmerged. A change
    // pushed straight into the branch thus counts once that has a commit after it.
    if (delivered && !tips.includes(delivered.oid) && !targets.includes(delivered.oid)) {
      const work = { path: worktreePath, branch, baseOid }
      // Missing history and a pushed alias both mean we cannot rely on this comparison.
      uncertainDelivery = await mayBePushedWork(repoPath, delivered.ref, work, [
        baseOid,
        ...targets,
      ])
      if (!uncertainDelivery) targets.push(delivered.oid)
    }
    const refs = retained?.[head === baseOid ? 'all' : 'task'] ?? targets
    const unpushed = await countOutside(exec, repoPath, head, refs, !!retained, !!into)
    const checkout = own?.head ?? null
    // The branch's own commits are counted with the branch.
    const known = head === null ? targets : [...targets, head]
    const unsaved =
      own && checkout !== null && checkout !== head
        ? await unsavedCommits(repoPath, own, checkout, known, Boolean(into))
        : null
    const stopped =
      own &&
      (own.detached || (there && into)) &&
      (await stoppedMidway(worktreePath, platform, !!into))
    const headUnmerged =
      !into && own !== undefined && (await headUnsaved(repoPath, worktreePath, own, head, targets))
    const unsavedHead = Boolean(unsaved || stopped || (there && checkout === null))
    const result =
      head !== null &&
      !unsavedHead &&
      !headUnmerged &&
      (head === baseOid
        ? unpushed === 0
        : into
          ? await laneMerged(exec, repoPath, baseOid, head, targets)
          : await mergedInto(repoPath, head, targets))
    const merged = result === true || result === 'content'
    const loose = own !== undefined && !merged ? await looseCommits(repoPath, own) : null
    const unreachable =
      outOfReach || (!folderThere && !(await isDirectory(p.dirname(containerRoot ?? worktreePath))))
    return {
      exists: existsOnDisk,
      branchExists: head !== null,
      head,
      ...changes,
      ...guard,
      unpushed,
      merged,
      ...(into && purpose === 'remove'
        ? { [laneKey]: { branch: own?.branch, head: own?.head, backup: result === 'content' } }
        : {}),
      ...(result === null || uncertainDelivery ? { [incompleteMergeCheck]: true } : {}),
      ...(checkout === null ? {} : { checkout }),
      ...(head !== null && unpushed > 0 && !merged
        ? { commits: await savedCommits.list(repoPath, head, targets) }
        : {}),
      ...(unsavedHead ? { unsavedHead: true as const } : {}),
      ...(unsaved ? { unsaved } : {}),
      ...(loose ? { loose } : {}),
      ...(folderThere && !there ? { unlisted: true as const } : {}),
      ...(outOfReach ? { outOfReach: true as const } : {}),
      ...(unreachable ? { unreachable: true as const } : {}),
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

  const cleanups = new WeakMap<WorktreeRepositoryInspection[], ContainerCleanup>()

  async function inspect(
    projectPath: string,
    record: WorktreeRecord & { [parallelTargets]?: readonly string[] },
    deliveredInto?: string,
    options?: RemoveWorktreeOptions,
  ): Promise<WorktreeInspection> {
    const purpose = options ? 'remove' : 'display'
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
        purpose,
        record[parallelTargets],
        record.localFilesId,
        options?.confirmed,
        options?.task && !options.confirmed,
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
          purpose,
          record[parallelTargets],
          record.localFilesId,
          options?.confirmed,
          options?.task && !options.confirmed,
        )
        return { repo: entry.repo, path: entry.path, ...state }
      },
    )
    let extraFiles = 0
    const canonicalContainer = containerThere
      ? await canonical(record.path).catch(() => record.path)
      : record.path
    const cleanup = new ContainerCleanup(canonicalContainer, record.repositories)
    if (containerThere) {
      if (options) await cleanup.watch(record.path)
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
        cleanup,
        discardExtras: options?.confirmed && !options.task,
        containerRoot: canonicalContainer,
        repositoryPaths: canonicalRepoPaths,
        platform,
        ...(sharedRoot === undefined ? {} : { sharedRoot }),
        ...(record.agentCopies ? { agentCopies: record.agentCopies } : {}),
      })
      if (options) cleanups.set(repoStates, cleanup)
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
      ...(repoStates.some((r) => r.unreachable) ? { unreachable: true as const } : {}),
      ...(extraFiles ? { draft: cleanup.token() } : {}),
      repositories: repoStates,
    }
  }

  const deleteBranchSafely = branchRemoval(
    git,
    (repo) => listWorktrees(repo, { purpose: 'remove' }),
    commonDirOf,
    branchHead,
  )

  /** Remove only this entry. A global prune could take other worktrees on disconnected drives. */
  async function dropEntry(
    repoPath: string,
    worktreePath: string,
    options?: RemoveWorktreeOptions,
    state?: object,
  ): Promise<void> {
    const own = await entryOf(repoPath, worktreePath)
    if (!own || (own.locked && !options?.onlySettled)) return
    // Pruning and recreating also come here, without a removal review.
    if (!options?.confirmed || options.onlySettled) {
      await assertNothingHidden(repoPath, own.path)
    }
    // Without its folder, git knows it only by the path it lists.
    const result = await runWorktreeRemove(repoPath, own.path, [], state, options)
    if (!ok(result)) throw gitError('git worktree remove', result)
  }

  /** Stops when the folder has something to lose that `state` does not show. */
  async function assertNothingHidden(
    projectPath: string,
    folder: string,
    state?: LocalInspection,
    options?: RemoveWorktreeOptions,
    record?: WorktreeRecord,
  ): Promise<void> {
    const review =
      options?.confirmed && !options.onlySettled
        ? new HiddenWorkReview(folder, options.branch)
        : null
    const seen = state?.repositories ?? [{ ...state, repo: projectPath, path: folder }]
    const missing: string[] = []
    for (const entry of seen) {
      if (entry.exists || (state && !(await isDirectory(entry.repo)))) continue
      const target = state ? (await entryOf(entry.repo, entry.path))?.path : entry.path
      if (!target) continue
      const entries = p.join(await commonDirOf(entry.repo), 'worktrees')
      const gitDir = await ownEntryOf(entries, target)
      if (!gitDir) throw new HostError('conflict', t('worktree.filesUnknown', { path: target }))
      missing.push(gitDir)
    }
    const firstOnly = !!(options?.task && !review && state && record)
    const files = review ?? (firstOnly ? new HiddenWorkReview(folder, options.branch) : null)
    let found = await inspectHidden({
      ...(review ? { review } : {}),
      exec,
      platform,
      root: state?.exists ? await canonicalOrResolved(folder) : null,
      missing,
      own: await Promise.all(
        seen
          .filter((entry) => entry.exists)
          .map(async (entry) => ({
            path: await canonicalOrResolved(entry.path),
            listed: !entry.unlisted,
            guard: guardOf(entry),
          })),
      ),
      resolve: (folder, named) => canonicalOrResolved(resolveGitPath(folder, named, platform)),
    })
    if (state && (record || !options) && (!found || (review && found.reason !== 'unknown'))) {
      await local.prepare(projectPath, folder, state, record, files, firstOnly)
      found ??= files?.first ?? null
    }
    if (found === null) return
    const token = found.reason === 'unknown' ? undefined : review?.token()
    if (token && token === options?.expected.hiddenWork) return
    const why = [found.reason, ...(found.cause ? [found.cause] : [])].join(', ')
    deps.log?.('info', `Kept ${folder} for ${found.path} (${why})`)
    throw new HiddenWorkError(found, {
      details: token && review ? review.details : [found],
      needsDesktop: options?.fromClient === true && options.expected.hiddenWork === undefined,
      token,
    })
  }

  /** One turn holds the check and the removal, so nothing changes in between. */
  function remove(
    projectPath: string,
    record: WorktreeRecord,
    options: RemoveWorktreeOptions,
  ): Promise<RemoveWorktreeResult> {
    const repos = record.repositories?.length
      ? record.repositories.map((entry) => entry.repo)
      : [projectPath]
    return inTurn(repos, () => checkAndRemove(projectPath, record, options))
  }

  async function checkAndRemove(
    projectPath: string,
    record: WorktreeRecord,
    options: RemoveWorktreeOptions,
  ): Promise<RemoveWorktreeResult> {
    const { expected } = options
    const state = await inspect(projectPath, record, options.deliveredInto, options)
    if (state.outOfReach) throw worktreeOutOfReach(p.dirname(record.path))
    const held = options.onlySettled
      ? worktreeUnsettled(state, options.finishLeftover)
      : options.confirmed
        ? null
        : worktreeHeld(state, options.finishLeftover)
    if (state.unsavedHead && !expected.unsavedHead) {
      throw new HostError('conflict', t('worktree.unsavedCommits'))
    }
    const keyOf = (at: string) => pathKey(at, platform)
    if (options.fromClient) requireDraftConsent(state, expected, keyOf)
    if (held !== null || !sameWorktreeState(state, expected, keyOf, options.finishLeftover)) {
      throw new HostError('conflict', t('worktree.changedSinceInspected'))
    }
    if (options.branch !== 'discard' && !state.merged) {
      // A branch's commits stay in the repository, but nothing keeps these once the folder is gone.
      const at = (state.repositories ?? [{ ...state, path: record.path }]).find((r) => r.loose)
      if (at) throw new HostError('restricted', t('worktree.commitsOnNoBranch', { path: at.path }))
    }

    if (options.onlySettled || !options.confirmed || options.checkHiddenWork) {
      await assertNothingHidden(projectPath, record.path, state, options, record)
    }
    if (record.repositories && record.repositories.length > 0) {
      return removeTaskFolder(record, state, options)
    }

    requireWanted(options)
    const saved = await keepCommits(projectPath, record, state, options.branch)
    if (state.exists) {
      const own = await entryOf(projectPath, record.path)
      if (own && !samePath(own.path, await canonicalOrResolved(projectPath), platform)) {
        const linked =
          !options.confirmed && options.branch === 'discard'
            ? await verifyWorktreeDotGit(record.path, platform)
            : null
        if (
          linked?.ok &&
          (await cleanSubmodules(
            options,
            own.head,
            linked.gitDir,
            (args) => git(record.path, args),
            () => assertNothingHidden(projectPath, record.path, state, options),
          ))
        ) {
          // No automatic retry with a stale inspection.
          const force = ['--force']
          const result = await runWorktreeRemove(projectPath, record.path, force, state, options)
          if (!ok(result)) throw gitError('git worktree remove', result)
        } else {
          const force = state.uncommitted > 0 ? ['--force'] : []
          await removeWorktreeWithRetry(projectPath, record.path, force, state, options)
        }
      } else if (await isSafeLeftoverDir(projectPath, record.path)) {
        // 半完成态恢复：Git 登记此前已被移除，但工作树目录仍残留在磁盘，带重试安全清理。
        await removeLeftover(projectPath, record.path, state, options, record.baseOid)
      } else {
        throw new HostError('conflict', t('worktree.notOfProject'))
      }
    } else if (await isDirectory(projectPath)) {
      await dropEntry(projectPath, record.path, options, state)
    }

    const notices = options.task ? await stashNotices(git, [projectPath], record.branch) : undefined
    if (options.branch === 'keep')
      return { branchDeleted: false, ...saved, ...(notices?.length ? { notices } : {}) }
    const branchDeleted = await deleteBranchSafely(
      projectPath,
      record.branch,
      state.head,
      state.merged,
      options.branch === 'discard',
      notices,
    )
    return { branchDeleted, ...saved, ...(notices?.length ? { notices } : {}) }
  }

  /**
   * Gives what the removal of a worktree takes the last way to away from a ref that keeps it for a
   * while, and refuses when another commit was checked out since `state` was read.
   */
  async function keepCommits(
    repo: string,
    at: { path: string; branch: string },
    state: Pick<WorktreeInspection, 'exists' | 'head' | 'merged' | 'checkout' | 'unsavedHead'>,
    removal: RemoveWorktreeOptions['branch'],
  ): Promise<{ saved?: WorktreeSavedCommits[] }> {
    if (!(await isDirectory(repo))) return {}
    const own = await entryOf(repo, at.path)
    // Even a confirmed task checks every repository here before removing the first one.
    if (state.exists && own?.locked) {
      throw new HostError('git_error', `The worktree ${at.path} is locked.`)
    }
    if ((own?.head ?? undefined) !== state.checkout) {
      throw new HostError('conflict', t('worktree.changedSinceInspected'))
    }
    const leaving: LeavingCommit[] = []
    if (state.head !== null && (removal === 'discard' || (removal === 'delete' && state.merged))) {
      const backup = laneOf(state)?.backup
      leaving.push({ oid: state.head, branch: at.branch, goes: true, tell: !state.merged, backup })
    }
    if (state.checkout !== undefined) {
      const branch = own?.branch ?? at.branch
      const tell = state.unsavedHead === true
      leaving.push({ oid: state.checkout, branch, goes: false, tell })
    }
    const saved = await savedCommits.keep(repo, leaving)
    await savedCommits.sweep(repo).catch(() => {})
    return saved.length > 0 ? { saved } : {}
  }

  async function removeTaskFolder(
    record: WorktreeRecord,
    state: WorktreeInspection,
    options: RemoveWorktreeOptions,
  ): Promise<RemoveWorktreeResult> {
    const currentByKey = new Map(
      (state.repositories ?? []).map((entry) => [pathKey(entry.path, platform), entry]),
    )
    const ordered = sortDeepestFirst(record.repositories ?? [], (entry) => entry.path, platform)
    if (options.onlySettled || !options.confirmed || options.checkHiddenWork) {
      // Git refuses to remove one that is locked or has submodules, by when the others would be gone.
      for (const { repo, path: folder } of ordered) {
        if ((await entryOf(repo, folder))?.locked) {
          throw new HostError('git_error', `The worktree ${folder} is locked.`)
        }
        const linked = await verifyWorktreeDotGit(folder, platform)
        if (linked.ok && (await exists(p.join(linked.gitDir, 'modules')))) {
          throw new HostError('git_error', `The worktree ${folder} has submodules.`)
        }
      }
    }
    requireWanted(options)
    await requireTaskFolders(record.path, ordered, platform)
    const { kept, going } = planTaskRemoval(ordered, currentByKey, platform)
    const removedPaths: string[] = []
    const branchesToDelete: Array<{
      repo: string
      head: string | null
      merged: boolean
    }> = []
    let allBranchesDeleted = options.branch !== 'keep'
    // Every repository's before the first one goes, so a failure leaves the folder whole.
    const saved: WorktreeSavedCommits[] = []
    for (const entry of going) {
      const repoState = currentByKey.get(pathKey(entry.path, platform))
      if (!repoState) continue
      const at = { path: entry.path, branch: record.branch }
      saved.push(...((await keepCommits(entry.repo, at, repoState, options.branch)).saved ?? []))
    }

    let target: string | undefined
    try {
      for (const entry of going) {
        const repoState = currentByKey.get(pathKey(entry.path, platform))
        if (repoState?.exists) {
          const own = await entryOf(entry.repo, entry.path)
          if ((own?.head ?? undefined) !== repoState.checkout) {
            throw new HostError('conflict', t('worktree.changedSinceInspected'))
          }
          if (own && !samePath(own.path, await canonicalOrResolved(entry.repo), platform)) {
            target = entry.path
            await removeWorktreeWithRetry(entry.repo, target, [], repoState, options, record.path)
          } else if (await isSafeLeftoverDir(entry.repo, entry.path, record.path)) {
            target = entry.path
            await removeLeftover(entry.repo, target, repoState, options, entry.baseOid)
          } else {
            throw new HostError('conflict', t('worktree.notOfProject'))
          }
          removedPaths.push(entry.path)
          target = undefined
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
          await dropEntry(entry.repo, entry.path, options, repoState)
        }

        if (options.branch !== 'keep') {
          branchesToDelete.push({
            repo: entry.repo,
            head: repoState?.head ?? null,
            merged: repoState?.merged ?? false,
          })
        }
      }

      // Keep all branches if even the last step of removing the folder fails.
      if (kept.length === 0) {
        requireWanted(options)
        const cleanup = cleanups.get(state.repositories!)
        // A superproject's checkout can itself be the container Git just removed.
        if (cleanup && !(await isGoneForSure(record.path))) {
          await cleanup.finish(record.path, () => requireWanted(options), removeRetryDelaysMs)
        } else if (!cleanup && (await isDirectory(record.path))) {
          throw new HostError('conflict', t('worktree.filesUnknown', { path: record.path }))
        }
      }
    } catch (error) {
      if (!options.task) throw error
      // Git may fail after unlinking. An I/O error alone does not prove absence.
      if (target && (await isGoneForSure(target))) removedPaths.push(target)
      if (!removedPaths.length && state.repositories!.some((part) => part.exists)) throw error
      return interruptedRemoval(error, record.path, state.repositories!, kept, removedPaths, saved)
    }

    const notices = options.task
      ? await stashNotices(
          git,
          going.map((entry) => entry.repo),
          record.branch,
        )
      : undefined
    for (const item of branchesToDelete) {
      const deleted = await deleteBranchSafely(
        item.repo,
        record.branch,
        item.head,
        item.merged,
        options.branch === 'discard',
        notices,
      )
      if (!deleted) allBranchesDeleted = false
    }

    const told = { ...(saved.length > 0 ? { saved } : {}), ...(notices?.length ? { notices } : {}) }
    if (kept.length === 0) return { branchDeleted: allBranchesDeleted, ...told }
    return { branchDeleted: false, kept, ...told, ...(removedPaths.length ? { removedPaths } : {}) }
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

    return inTurn([repo], async () => {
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
      const result = await runWorktreeAdd(
        repo,
        targetPath,
        ['worktree', 'add', '-b', branch, '--', targetPath, baseOid],
        { target: attempt, branch },
      )
      if (!ok(result)) {
        await rollbackAdd([attempt], branch, { containerRoot })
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
        await mark(repo, verified.gitDir, record.localFilesId)
        return {
          repo,
          path: canonicalTarget,
          base,
          baseOid,
        }
      } catch (error) {
        await rollbackAdd([attempt], branch, { containerRoot })
        throw error
      }
    })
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
  async function relink(repo: string, target: string, record: WorktreeRecord): Promise<boolean> {
    const { branch, localFilesId } = record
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
    const commonDir = await commonDirOf(repo)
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
      await clearStandIn(repo, standIn)
      const name = p.basename(leadsTo ?? folder)
      entry = await linkBack(repo, folder, branch, entries, name, standIn)
      await mark(repo, entry, localFilesId)
    }
    if (leadsTo === null || !samePath(leadsTo, entry, platform)) {
      await writeFileAtomic(dotGit, `gitdir: ${asGitPath(entry)}\n`)
    }
    await clearStandIn(repo, standIn)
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
    record: WorktreeRecord,
    root: string,
    container?: string,
  ): Promise<'intact' | 'ready'> {
    const { branch } = record
    const info = await lstat(targetPath).catch(() => null)
    if (await isDirectory(targetPath)) {
      try {
        if (await relink(repo, targetPath, record)) return 'intact'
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

  const recreating = new Map<string, Promise<AgentDirCopy[]>>()

  /** Sessions that share a worktree may need it at the same time: they wait for one run. */
  function recreate(
    projectPath: string,
    record: WorktreeRecord,
    options?: RecreateWorktreeOptions,
  ): Promise<AgentDirCopy[]> {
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
  ): Promise<AgentDirCopy[]> {
    checkWorktreeBranch(record.branch)
    const root = p.dirname(record.path)
    const container = await containerOf(projectPath, record)
    const addAt = (
      repo: string,
      targetPath: string,
      containerRoot?: string,
      config: readonly string[] = [],
    ): Promise<void> =>
      inTurn([repo], async () => {
        const { branch } = record
        if (
          (await prepareTargetForRecreate(repo, targetPath, record, root, container)) === 'intact'
        ) {
          return
        }
        if ((await branchHead(repo, branch)) === null) {
          throw notFound(t('worktree.branchGone', { branch }))
        }
        if (containerRoot !== undefined) await mkdir(p.dirname(targetPath), { recursive: true })
        const result = await runWorktreeAdd(repo, targetPath, [
          ...config,
          'worktree',
          'add',
          '--',
          targetPath,
          branch,
        ])
        if (!ok(result)) throw gitError('git worktree add', result)
        const verified = await verifyWorktreeDotGit(targetPath, platform)
        if (!verified.ok) throw new HostError('git_error', verified.reason)
        await mark(repo, verified.gitDir, record.localFilesId)
        options?.onCreated?.(targetPath)
      })
    if (!record.repositories || record.repositories.length === 0) {
      await addAt(projectPath, record.path)
      if (record.cwd) await mkdir(record.cwd, { recursive: true })
      return []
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
        await addAt(entry.repo, entry.path, record.path, noRecurse).catch((error: unknown) => {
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
    let agentCopies: AgentDirCopy[] = []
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
      ;({ agentCopies } = await sharePlainProjectEntries({
        sourceDir: ownerRoot,
        targetDir: targetProjectRoot,
        repositoryRoots: allProjectRepos,
        platform,
        log: deps.log ? (level, message) => deps.log!(level, message) : undefined,
      }))
    }

    if (record.cwd) await mkdir(record.cwd, { recursive: true })
    return agentCopies
  }

  /** A worktree's folders with their repositories: one, or each of a task folder. */
  function partsOf(projectPath: string, record: WorktreeRecord): { repo: string; path: string }[] {
    if (record.repositories && record.repositories.length > 0) return record.repositories
    return [{ repo: projectPath, path: record.path }]
  }

  /**
   * Drops the entries of worktrees whose folders are gone for sure, after giving their commits a
   * ref. With `record`, drops only its own entries. Without one, drops stale entries whose folders
   * are gone for sure (never ones on an unplugged drive or locked).
   */
  async function prune(projectPath: string, record?: WorktreeRecord, gone?: string): Promise<void> {
    if (record !== undefined) {
      const container = await containerOf(projectPath, record)
      await mapLimit(partsOf(projectPath, record), TASK_FOLDER_CONCURRENCY, async (part) => {
        if (!(await isGoneForSure(part.path, container))) return
        await inTurn([part.repo], async () => {
          const own = await entryOf(part.repo, part.path)
          if (own?.head) {
            await savedCommits.keep(part.repo, [
              { oid: own.head, branch: own.branch ?? 'detached', goes: false, tell: false },
            ])
          }
          await dropEntry(part.repo, part.path)
        })
      })
      return
    }
    const folders = gone === undefined ? [] : [gone, await canonicalOrResolved(gone)]
    const asked = (entry: ListedWorktree): boolean =>
      folders.some(
        (folder) =>
          isInside(entry.path, folder, platform) || samePath(entry.path, folder, platform),
      )
    await inTurn([projectPath], async () => {
      const listed = await listWorktrees(projectPath, { purpose: 'remove' })
      // Git can omit a damaged entry from its list but still delete it in a global prune.
      let failure: unknown
      for (const entry of listed.slice(1)) {
        if (!entry.prunable || entry.locked) continue
        if (!asked(entry) && !(await isGoneForSure(entry.path))) continue
        try {
          if (entry.head) {
            await savedCommits.keep(projectPath, [
              { oid: entry.head, branch: entry.branch ?? 'detached', goes: false, tell: false },
            ])
          }
          await dropEntry(projectPath, entry.path)
        } catch (error) {
          if (asked(entry)) failure ??= error
          else deps.log?.('warn', `Kept the worktree entry ${entry.path}: ${messageOf(error)}`)
        }
      }
      if (failure) throw failure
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
    deliveryRefs: (repo) =>
      readDeliveryRefs(repo, {
        git,
        commonGitDir,
        primaryRemote: (path) => primaryRemote(path, true),
        platform,
        canonical,
        parseDotGitPointer,
        resolveGitPath,
        listWorktrees,
      }),
    rootFor,
    defaultBase,
    resolveLinkedWorktree,
    create: async (request) => {
      const localFilesId = 'wt-' + randomBytes(16).toString('hex')
      return { ...(await create({ ...request, localFilesId })), localFilesId }
    },
    restoreLocalFiles: (project, previous, next, created) =>
      local.restore(project, previous, next, created),
    sweepLocalFiles: () => local.sweep(isGoneForSure),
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
    sweepSaved: (repoPath) => savedCommits.sweep(repoPath),
    isIntact,
  }
}
