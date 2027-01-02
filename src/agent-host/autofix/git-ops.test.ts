import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AutoFixContext, AutoFixWatch } from '@shared/autofix'
import type { PullRequest } from '@shared/git'
import type { Platform } from '@shared/platform'
import type { GitServiceApi } from '../git/api'
import { createExec } from '../git/exec'
import { createWorktreeGit } from '../worktrees/git'
import { WorktreeManager } from '../worktrees/manager'
import {
  cleanupAutoFixWorkspace,
  commitAndPushAutoFix,
  prepareAutoFixWorkspace,
  resolveWorktreeTargetPath,
  type AutoFixWorktrees,
} from './git-ops'
import { AutoFixService } from './service'

const PLATFORM = process.platform as Platform
const GIT_ENV: Record<string, string> = {
  GIT_AUTHOR_NAME: 'Test User',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test User',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
}

function runGit(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    env: { ...process.env, ...GIT_ENV },
    encoding: 'utf8',
  }).trim()
}

const isThere = (target: string): Promise<boolean> =>
  stat(target).then(
    () => true,
    () => false,
  )

async function initCommittedRepo(dir: string, branch = 'main'): Promise<string> {
  await mkdir(dir, { recursive: true })
  runGit(dir, 'init', '-q', '-b', branch)
  await writeFile(path.join(dir, 'README.md'), `# ${path.basename(dir)}\n`)
  runGit(dir, 'add', 'README.md')
  runGit(dir, 'commit', '-q', '-m', 'init')
  return realpath(dir)
}

async function setupBareOriginWithFeature(
  baseDir: string,
  repoDir: string,
  featureBranch = 'feature',
  seedFeature?: (repoDir: string) => Promise<unknown>,
): Promise<{ bareDir: string; featureSha: string }> {
  const bareDir = path.join(baseDir, `${path.basename(repoDir)}-origin.git`)
  await mkdir(bareDir, { recursive: true })
  runGit(bareDir, 'init', '-q', '--bare', '-b', 'main')
  const canonicalBare = await realpath(bareDir)

  runGit(repoDir, 'remote', 'add', 'origin', canonicalBare)
  runGit(repoDir, 'checkout', '-q', '-b', featureBranch)
  await writeFile(path.join(repoDir, 'feature.txt'), 'initial feature work\n')
  runGit(repoDir, 'add', 'feature.txt')
  runGit(repoDir, 'commit', '-q', '-m', 'feat: initial commit')
  await seedFeature?.(repoDir)
  const featureSha = runGit(repoDir, 'rev-parse', 'HEAD')
  runGit(repoDir, 'push', '-q', '-u', 'origin', 'main', featureBranch)
  runGit(repoDir, 'checkout', '-q', 'main')
  return { bareDir: canonicalBare, featureSha }
}

function makePr(headOid: string, overrides: Partial<PullRequest> = {}): PullRequest {
  return {
    url: 'https://github.com/acme/api/pull/5',
    owner: 'acme',
    repo: 'api',
    number: 5,
    title: 'Fix api check',
    state: 'open',
    head: 'feature',
    base: 'main',
    headOid,
    crossRepository: false,
    checks: {
      state: 'failing',
      passed: 0,
      failed: 1,
      pending: 0,
      runs: [
        {
          name: 'unit',
          outcome: 'failed',
          url: 'https://github.com/acme/api/actions/runs/5001',
          startedAt: null,
          completedAt: null,
        },
      ],
    },
    review: null,
    mergeable: 'clean',
    updatedAt: 100,
    author: { login: 'octocat', name: 'Octocat', bot: false },
    createdAt: 50,
    mergedAt: null,
    closedAt: null,
    additions: 5,
    deletions: 1,
    changedFiles: 1,
    ...overrides,
  }
}

function makeContext(pr: PullRequest): AutoFixContext {
  return {
    prUrl: pr.url,
    headOid: pr.headOid ?? null,
    isCrossRepository: false,
    reviewContextLoaded: true,
    latestReviews: [],
    reviewThreads: [],
    issueComments: [],
    failedCheckLogs: [
      {
        name: 'unit',
        url: pr.checks.runs[0]?.url ?? null,
        runId: '5001',
        kind: 'test',
        summary: 'FAIL api.test.ts',
        logExcerpt: 'Expected fix.txt to exist',
      },
    ],
    collectedAt: 1000,
  }
}

function makeFakeGitService(pr: PullRequest): GitServiceApi {
  return {
    fetchAutoFixContext: async (_projectPath: string, target: PullRequest) => makeContext(target),
    watchAutoFixPullRequest: () => {},
    unwatchAutoFixPullRequest: () => {},
    setAutoFixWatches: () => {},
    pullRequest: async () => pr,
  } as unknown as GitServiceApi
}

function listLocalBranches(repoDir: string): string[] {
  const out = runGit(repoDir, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/')
  return out ? out.split(/\r?\n/).filter(Boolean) : []
}

async function listWorktreePaths(repoDir: string): Promise<string[]> {
  const out = runGit(repoDir, 'worktree', 'list', '--porcelain')
  const paths = out
    .split(/\r?\n/)
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length).trim())
    .filter(Boolean)
  return Promise.all(paths.map((entry) => realpath(entry).catch(() => path.resolve(entry))))
}

async function resolveCommonGitDir(workDir: string): Promise<string> {
  const raw = runGit(workDir, 'rev-parse', '--git-common-dir')
  return realpath(path.resolve(workDir, raw))
}

/** AutoFix's worktree of the pull request `feature`, to which `seed` may add something before. */
async function makeSingleAutoFixSetup(tmp: string, seed?: (repoDir: string) => Promise<unknown>) {
  const repoDir = await initCommittedRepo(path.join(tmp, 'single'))
  const { bareDir, featureSha } = await setupBareOriginWithFeature(tmp, repoDir, 'feature', seed)
  return makeWorktreeSetup(tmp, repoDir, bareDir, featureSha)
}

async function makeWorktreeSetup(
  tmp: string,
  repoDir: string,
  bareDir: string,
  featureSha: string,
) {
  const wtRoot = path.join(tmp, 'wt-root')
  await mkdir(wtRoot, { recursive: true })
  const exec = createExec(() => ({ ...process.env, ...GIT_ENV })).exec
  const worktrees = new WorktreeManager({
    git: createWorktreeGit({ exec, platform: PLATFORM, homeDir: tmp }),
    platform: PLATFORM,
    root: () => wtRoot,
    settings: () => ({
      branchTemplate: 'kettu/{slug}',
      copy: [],
      setup: null,
      waitForSetup: false,
    }),
    env: async () => ({ ...process.env, ...GIT_ENV }),
    log: () => {},
  })
  const prepare = () =>
    prepareAutoFixWorkspace({
      exec,
      worktrees,
      projectPath: repoDir,
      prNumber: 5,
      headBranch: 'feature',
      baseBranch: 'main',
      hasActiveSiblingWrites: false,
      platform: PLATFORM,
    })
  const prepared = await prepare()
  return { repoDir, bareDir, featureSha, wtRoot, exec, worktrees, prepare, prepared }
}

const runSubmodule = (cwd: string, ...args: string[]): string =>
  runGit(cwd, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', ...args)

/**
 * Pins a submodule `part` of the pull request to a commit that a clone has on no branch: one behind
 * the tip that a shallow clone gets, or one of a branch that was deleted since. Runs on `feature`
 * before the initial push.
 */
async function pinSubmodule(
  repoDir: string,
  how: 'shallow' | 'deleted',
): Promise<{ library: string; pin: string }> {
  const library = await initCommittedRepo(path.join(path.dirname(repoDir), 'library.git'))
  let pin: string
  if (how === 'shallow') {
    runGit(library, 'commit', '-q', '--allow-empty', '-m', 'pinned')
    pin = runGit(library, 'rev-parse', 'HEAD')
    runGit(library, 'commit', '-q', '--allow-empty', '-m', 'newer')
  } else {
    runGit(library, 'switch', '-q', '-c', 'pinned')
    runGit(library, 'commit', '-q', '--allow-empty', '-m', 'pinned')
    pin = runGit(library, 'rev-parse', 'HEAD')
    runGit(library, 'switch', '-q', 'main')
    runGit(library, 'branch', '-q', '-D', 'pinned')
  }

  const setting = (name: string, value: string) =>
    runGit(repoDir, 'config', '-f', '.gitmodules', `submodule.part.${name}`, value)
  setting('path', 'part')
  // Git leaves the end of this out where it writes down what it fetched.
  setting('url', `file://${library}/`)
  if (how === 'shallow') setting('shallow', 'true')
  runGit(repoDir, 'add', '.gitmodules')
  runGit(repoDir, 'update-index', '--add', '--cacheinfo', `160000,${pin},part`)
  runGit(repoDir, 'commit', '-q', '-m', 'pin part')
  return { library, pin }
}

/** Ways for a submodule to get a commit that is not pushed, two of them from a clone `beside`. */
const UNPUSHED: [string, boolean, (part: string, beside: string) => void][] = [
  [
    'pulled from a folder that is gone',
    true,
    (part, beside) => {
      runGit(part, 'pull', '-q', beside, 'topic')
    },
  ],
  [
    'fetched by its id from a folder that is gone',
    true,
    (part, beside) => {
      const oid = runGit(beside, 'rev-parse', 'topic')
      runGit(part, 'fetch', '-q', beside, oid)
      runGit(part, 'checkout', '-q', oid)
    },
  ],
  [
    // By the second update git has it, and still writes down that it fetched it from the remote.
    'made there and checked out again by an update',
    false,
    (part) => {
      const outer = path.dirname(part)
      runGit(part, 'commit', '-q', '--allow-empty', '-m', 'only here')
      const oid = runGit(part, 'rev-parse', 'HEAD')
      runSubmodule(outer, 'update')
      runGit(outer, 'update-index', '--cacheinfo', `160000,${oid},part`)
      runSubmodule(outer, 'update')
    },
  ],
]

describe('AutoFix multi-repo worktree path resolution and diagnostics (#7476, #7596)', () => {
  it('creates a single-repo worktree for the target sub-repo in a multi-repo project without touching sibling repos', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'kettu-autofix-7476-multi-'))
    try {
      const groupDir = path.join(tmp, 'group')
      const apiRepo = await initCommittedRepo(path.join(groupDir, 'api'))
      const webRepo = await initCommittedRepo(path.join(groupDir, 'web'))
      const canonicalGroup = await realpath(groupDir)
      const { bareDir, featureSha } = await setupBareOriginWithFeature(tmp, apiRepo, 'feature')
      const wtRoot = path.join(tmp, 'wt-root')
      await mkdir(wtRoot, { recursive: true })

      let projectReposLookups = 0
      const exec = createExec(() => ({ ...process.env, ...GIT_ENV })).exec
      const worktrees = new WorktreeManager({
        git: createWorktreeGit({ exec, platform: PLATFORM, homeDir: tmp }),
        platform: PLATFORM,
        root: () => wtRoot,
        settings: () => ({
          branchTemplate: 'kettu/{slug}',
          copy: [],
          setup: null,
          waitForSetup: false,
        }),
        env: async () => ({ ...process.env, ...GIT_ENV }),
        // Place web before api to verify singleRepository skips multi-repo discovery completely.
        projectRepositories: async () => {
          projectReposLookups += 1
          return {
            projectRoot: canonicalGroup,
            repositories: [webRepo, apiRepo],
          }
        },
        log: () => {},
      })

      // 1. Direct prepareAutoFixWorkspace check: creates a single linked worktree for api only.
      const prepared = await prepareAutoFixWorkspace({
        exec,
        worktrees,
        projectPath: apiRepo,
        prNumber: 5,
        headBranch: 'feature',
        baseBranch: 'main',
        hasActiveSiblingWrites: false,
        platform: PLATFORM,
      })
      expect(projectReposLookups).toBe(0)
      expect(prepared.isolated).toBe(true)
      expect(prepared.worktreeRecord).not.toBeNull()
      expect(prepared.worktreeRecord!.repositories).toBeUndefined()
      expect(prepared.workPath).toBe(prepared.worktreeRecord!.path)
      expect(await resolveCommonGitDir(prepared.workPath)).toBe(path.join(apiRepo, '.git'))
      expect(prepared.baseSha).toBe(featureSha)
      expect(runGit(prepared.workPath, 'branch', '--show-current')).toBe(
        prepared.worktreeRecord!.branch,
      )
      // Sibling web repo must never receive a temporary worktree or branch.
      expect(listLocalBranches(webRepo)).toEqual(['main'])
      expect(await listWorktreePaths(webRepo)).toEqual([webRepo])

      await cleanupAutoFixWorkspace(worktrees, prepared)
      expect(await readdir(wtRoot)).toEqual([])
      expect(listLocalBranches(apiRepo)).toEqual(['feature', 'main'])
      expect(listLocalBranches(webRepo)).toEqual(['main'])
      expect(await listWorktreePaths(apiRepo)).toEqual([apiRepo])

      // 2. End-to-end AutoFixService toggle + repeated evaluate flow.
      const pr = makePr(featureSha)
      const events: AutoFixWatch[] = []
      const observedWorkPaths: string[] = []
      const observedCommonDirs: string[] = []
      const service = new AutoFixService({
        threads: null,
        git: () => makeFakeGitService(pr),
        exec,
        worktrees,
        platform: PLATFORM,
        runFixTurn: async ({ workPath }) => {
          observedWorkPaths.push(workPath)
          observedCommonDirs.push(await resolveCommonGitDir(workPath))
          expect(listLocalBranches(webRepo)).toEqual(['main'])
          expect(await listWorktreePaths(webRepo)).toEqual([webRepo])
          await writeFile(path.join(workPath, 'fix.txt'), 'resolved ci failure\n')
          return { ok: true, sessionId: 'sess-multi', error: null }
        },
        events: { changed: (watch) => events.push(watch) },
      })

      await service.toggle({ projectPath: apiRepo, pr, enabled: true })
      await service.waitIdle()

      // Follow-up polls with the same snapshot must stay deduplicated and never halt.
      await service.evaluate(pr)
      await service.waitIdle()

      expect(projectReposLookups).toBe(0)
      expect(observedWorkPaths).toHaveLength(1)
      expect(observedCommonDirs).toEqual([path.join(apiRepo, '.git')])
      const finalWatch = service.get(pr.url)!
      expect(finalWatch.phase).toBe('pushed')
      expect(finalWatch.failCount).toBe(0)
      expect(finalWatch.haltReason).toBeNull()
      expect(finalWatch.worktreeIsolated).toBe(true)
      expect(finalWatch.pushedSha).not.toBeNull()
      expect(finalWatch.pushedSha).not.toBe(featureSha)
      expect(events.some((item) => item.summary?.toLowerCase().includes('detached head'))).toBe(
        false,
      )

      // Bare origin must reflect the pushed fix commit and fix.txt.
      const remoteFeatureSha = runGit(bareDir, 'rev-parse', 'refs/heads/feature')
      expect(remoteFeatureSha).toBe(finalWatch.pushedSha)
      expect(runGit(bareDir, 'show', 'refs/heads/feature:fix.txt')).toBe('resolved ci failure')

      // Temporary worktree and ephemeral branch must be cleaned up, leaving sibling web untouched.
      expect(await readdir(wtRoot)).toEqual([])
      expect(listLocalBranches(apiRepo)).toEqual(['feature', 'main'])
      expect(listLocalBranches(webRepo)).toEqual(['main'])
      expect(await listWorktreePaths(apiRepo)).toEqual([apiRepo])
      expect(await listWorktreePaths(webRepo)).toEqual([webRepo])
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  }, 15_000)

  it('succeeds and cleans up in a multi-repo project exceeding the 8-repository default limit (#7596)', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'kettu-autofix-7596-over8-'))
    try {
      const groupDir = path.join(tmp, 'group')
      const repos: string[] = []
      for (let i = 1; i <= 9; i++) {
        repos.push(await initCommittedRepo(path.join(groupDir, `repo-${i}`)))
      }
      const targetRepo = repos[8]!
      const canonicalGroup = await realpath(groupDir)
      const { bareDir, featureSha } = await setupBareOriginWithFeature(tmp, targetRepo, 'feature')
      const wtRoot = path.join(tmp, 'wt-root')
      await mkdir(wtRoot, { recursive: true })

      let projectReposLookups = 0
      const exec = createExec(() => ({ ...process.env, ...GIT_ENV })).exec
      const worktrees = new WorktreeManager({
        git: createWorktreeGit({ exec, platform: PLATFORM, homeDir: tmp }),
        platform: PLATFORM,
        root: () => wtRoot,
        settings: () => ({
          branchTemplate: 'kettu/{slug}',
          copy: [],
          setup: null,
          waitForSetup: false,
        }),
        env: async () => ({ ...process.env, ...GIT_ENV }),
        projectRepositories: async () => {
          projectReposLookups += 1
          return {
            projectRoot: canonicalGroup,
            repositories: repos,
          }
        },
        log: () => {},
      })

      // Direct prepareAutoFixWorkspace must bypass the 8-repo multi-repo cap via singleRepository.
      const prepared = await prepareAutoFixWorkspace({
        exec,
        worktrees,
        projectPath: targetRepo,
        prNumber: 9,
        headBranch: 'feature',
        baseBranch: 'main',
        hasActiveSiblingWrites: false,
        platform: PLATFORM,
      })
      expect(projectReposLookups).toBe(0)
      expect(prepared.isolated).toBe(true)
      expect(prepared.worktreeRecord?.repositories).toBeUndefined()
      expect(prepared.workPath).toBe(prepared.worktreeRecord?.path)
      expect(await resolveCommonGitDir(prepared.workPath)).toBe(path.join(targetRepo, '.git'))
      expect(prepared.baseSha).toBe(featureSha)
      await cleanupAutoFixWorkspace(worktrees, prepared)
      expect(await readdir(wtRoot)).toEqual([])

      // End-to-end AutoFixService push and cleanup in the 9-repo project.
      const pr = makePr(featureSha, {
        url: 'https://github.com/acme/repo-9/pull/9',
        repo: 'repo-9',
        number: 9,
      })
      const service = new AutoFixService({
        threads: null,
        git: () => makeFakeGitService(pr),
        exec,
        worktrees,
        platform: PLATFORM,
        runFixTurn: async ({ workPath }) => {
          await writeFile(path.join(workPath, 'fix.txt'), 'resolved over-8-repo ci failure\n')
          return { ok: true, sessionId: 'sess-over8', error: null }
        },
        events: { changed: () => {} },
      })

      await service.toggle({ projectPath: targetRepo, pr, enabled: true })
      await service.waitIdle()

      const finalWatch = service.get(pr.url)!
      expect(projectReposLookups).toBe(0)
      expect(finalWatch.phase).toBe('pushed')
      expect(finalWatch.failCount).toBe(0)
      expect(finalWatch.haltReason).toBeNull()
      expect(finalWatch.worktreeIsolated).toBe(true)
      expect(runGit(bareDir, 'rev-parse', 'refs/heads/feature')).toBe(finalWatch.pushedSha)
      expect(runGit(bareDir, 'show', 'refs/heads/feature:fix.txt')).toBe(
        'resolved over-8-repo ci failure',
      )

      expect(await readdir(wtRoot)).toEqual([])
      expect(listLocalBranches(targetRepo)).toEqual(['feature', 'main'])
      expect(await listWorktreePaths(targetRepo)).toEqual([targetRepo])
      for (const sibling of repos.slice(0, 8)) {
        expect(listLocalBranches(sibling)).toEqual(['main'])
        expect(await listWorktreePaths(sibling)).toEqual([sibling])
      }
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  }, 30_000)

  it('succeeds and cleans up when project worktree subset excludes the target PR repository (#7596)', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'kettu-autofix-7596-subset-'))
    try {
      const groupDir = path.join(tmp, 'group')
      const webRepo = await initCommittedRepo(path.join(groupDir, 'web'))
      const docsRepo = await initCommittedRepo(path.join(groupDir, 'docs'))
      const apiRepo = await initCommittedRepo(path.join(groupDir, 'api'))
      const canonicalGroup = await realpath(groupDir)
      const { bareDir, featureSha } = await setupBareOriginWithFeature(tmp, apiRepo, 'feature')
      const wtRoot = path.join(tmp, 'wt-root')
      await mkdir(wtRoot, { recursive: true })

      let projectReposLookups = 0
      const exec = createExec(() => ({ ...process.env, ...GIT_ENV })).exec
      const worktrees = new WorktreeManager({
        git: createWorktreeGit({ exec, platform: PLATFORM, homeDir: tmp }),
        platform: PLATFORM,
        root: () => wtRoot,
        // Custom worktree subset only includes web, explicitly excluding the PR target repo api.
        settings: () => ({
          branchTemplate: 'kettu/{slug}',
          copy: [],
          setup: null,
          waitForSetup: false,
          repositories: [webRepo],
        }),
        env: async () => ({ ...process.env, ...GIT_ENV }),
        projectRepositories: async () => {
          projectReposLookups += 1
          return {
            projectRoot: canonicalGroup,
            repositories: [webRepo, docsRepo, apiRepo],
          }
        },
        log: () => {},
      })

      const prepared = await prepareAutoFixWorkspace({
        exec,
        worktrees,
        projectPath: apiRepo,
        prNumber: 7,
        headBranch: 'feature',
        baseBranch: 'main',
        hasActiveSiblingWrites: false,
        platform: PLATFORM,
      })
      expect(projectReposLookups).toBe(0)
      expect(prepared.isolated).toBe(true)
      expect(prepared.worktreeRecord?.repositories).toBeUndefined()
      expect(prepared.workPath).toBe(prepared.worktreeRecord?.path)
      expect(await resolveCommonGitDir(prepared.workPath)).toBe(path.join(apiRepo, '.git'))
      expect(prepared.baseSha).toBe(featureSha)
      expect(listLocalBranches(webRepo)).toEqual(['main'])
      expect(await listWorktreePaths(webRepo)).toEqual([webRepo])
      await cleanupAutoFixWorkspace(worktrees, prepared)
      expect(await readdir(wtRoot)).toEqual([])

      const pr = makePr(featureSha, { number: 7, url: 'https://github.com/acme/api/pull/7' })
      const service = new AutoFixService({
        threads: null,
        git: () => makeFakeGitService(pr),
        exec,
        worktrees,
        platform: PLATFORM,
        runFixTurn: async ({ workPath }) => {
          await writeFile(path.join(workPath, 'fix.txt'), 'resolved custom-subset ci failure\n')
          return { ok: true, sessionId: 'sess-subset', error: null }
        },
        events: { changed: () => {} },
      })

      await service.toggle({ projectPath: apiRepo, pr, enabled: true })
      await service.waitIdle()

      const finalWatch = service.get(pr.url)!
      expect(projectReposLookups).toBe(0)
      expect(finalWatch.phase).toBe('pushed')
      expect(finalWatch.failCount).toBe(0)
      expect(finalWatch.haltReason).toBeNull()
      expect(finalWatch.worktreeIsolated).toBe(true)
      expect(runGit(bareDir, 'rev-parse', 'refs/heads/feature')).toBe(finalWatch.pushedSha)
      expect(runGit(bareDir, 'show', 'refs/heads/feature:fix.txt')).toBe(
        'resolved custom-subset ci failure',
      )

      expect(await readdir(wtRoot)).toEqual([])
      expect(listLocalBranches(apiRepo)).toEqual(['feature', 'main'])
      expect(await listWorktreePaths(apiRepo)).toEqual([apiRepo])
      expect(listLocalBranches(webRepo)).toEqual(['main'])
      expect(await listWorktreePaths(webRepo)).toEqual([webRepo])
      expect(listLocalBranches(docsRepo)).toEqual(['main'])
      expect(await listWorktreePaths(docsRepo)).toEqual([docsRepo])
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  }, 20_000)

  it('keeps what a failed fix turn left and says where, in a multi-repo project', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'kettu-autofix-7476-dirty-cleanup-'))
    try {
      const groupDir = path.join(tmp, 'group')
      const apiRepo = await initCommittedRepo(path.join(groupDir, 'api'))
      const webRepo = await initCommittedRepo(path.join(groupDir, 'web'))
      const canonicalGroup = await realpath(groupDir)
      const { featureSha } = await setupBareOriginWithFeature(tmp, apiRepo, 'feature')
      const wtRoot = path.join(tmp, 'wt-root')
      await mkdir(wtRoot, { recursive: true })

      let projectReposLookups = 0
      const exec = createExec(() => ({ ...process.env, ...GIT_ENV })).exec
      const worktrees = new WorktreeManager({
        git: createWorktreeGit({ exec, platform: PLATFORM, homeDir: tmp }),
        platform: PLATFORM,
        root: () => wtRoot,
        settings: () => ({
          branchTemplate: 'kettu/{slug}',
          copy: [],
          setup: null,
          waitForSetup: false,
        }),
        env: async () => ({ ...process.env, ...GIT_ENV }),
        projectRepositories: async () => {
          projectReposLookups += 1
          return {
            projectRoot: canonicalGroup,
            repositories: [apiRepo, webRepo],
          }
        },
        log: () => {},
      })

      const pr = makePr(featureSha)
      const service = new AutoFixService({
        threads: null,
        git: () => makeFakeGitService(pr),
        exec,
        worktrees,
        platform: PLATFORM,
        runFixTurn: async ({ workPath }) => {
          expect(listLocalBranches(webRepo)).toEqual(['main'])
          expect(await listWorktreePaths(webRepo)).toEqual([webRepo])
          await writeFile(path.join(workPath, 'uncommitted-temp.txt'), 'partial attempt\n')
          return { ok: false, sessionId: 'sess-fail', error: 'Tests still failing' }
        },
        events: { changed: () => {} },
      })

      await service.toggle({ projectPath: apiRepo, pr, enabled: true })
      await service.waitIdle()

      expect(projectReposLookups).toBe(0)
      expect(service.get(pr.url)?.failCount).toBe(1)
      const [, left] = await listWorktreePaths(apiRepo)
      expect(existsSync(path.join(left!, 'uncommitted-temp.txt'))).toBe(true)
      expect(service.get(pr.url)?.summary).toContain(path.basename(left!))
      expect(listLocalBranches(webRepo)).toEqual(['main'])
      expect(await listWorktreePaths(webRepo)).toEqual([webRepo])

      // Also keep fallback cleanup coverage when a custom worktree manager returns a multi-repo container.
      const containerRecord = await worktrees.create(apiRepo, {
        base: 'origin/feature',
        text: 'autofix pr-5 feature',
      })
      expect(containerRecord.repositories).toHaveLength(2)
      const resolvedApi = await resolveWorktreeTargetPath({
        exec,
        projectPath: apiRepo,
        record: containerRecord,
        platform: PLATFORM,
      })
      await writeFile(path.join(resolvedApi, 'uncommitted-container.txt'), 'dirty container\n')
      await cleanupAutoFixWorkspace(worktrees, {
        workPath: resolvedApi,
        projectPath: apiRepo,
        isolated: true,
        worktreeRecord: containerRecord,
        headBranch: 'feature',
        baseBranch: 'main',
        baseSha: featureSha,
      })
      expect(existsSync(path.join(resolvedApi, 'uncommitted-container.txt'))).toBe(true)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  }, 15_000)

  it('keeps single-repo AutoFix working cleanly with real git and worktrees', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'kettu-autofix-7476-single-'))
    try {
      const repoDir = await initCommittedRepo(path.join(tmp, 'single'))
      const { bareDir, featureSha } = await setupBareOriginWithFeature(tmp, repoDir, 'feature')
      const wtRoot = path.join(tmp, 'wt-root')
      await mkdir(wtRoot, { recursive: true })

      const exec = createExec(() => ({ ...process.env, ...GIT_ENV })).exec
      const worktrees = new WorktreeManager({
        git: createWorktreeGit({ exec, platform: PLATFORM, homeDir: tmp }),
        platform: PLATFORM,
        root: () => wtRoot,
        settings: () => ({
          branchTemplate: 'kettu/{slug}',
          copy: [],
          setup: null,
          waitForSetup: false,
        }),
        env: async () => ({ ...process.env, ...GIT_ENV }),
        log: () => {},
      })

      const pr = makePr(featureSha)
      const service = new AutoFixService({
        threads: null,
        git: () => makeFakeGitService(pr),
        exec,
        worktrees,
        platform: PLATFORM,
        runFixTurn: async ({ workPath }) => {
          await writeFile(path.join(workPath, 'fix.txt'), 'single repo fix\n')
          return { ok: true, sessionId: 'sess-single', error: null }
        },
        events: { changed: () => {} },
      })

      await service.toggle({ projectPath: repoDir, pr, enabled: true })
      await service.waitIdle()

      const finalWatch = service.get(pr.url)!
      expect(finalWatch.phase).toBe('pushed')
      expect(finalWatch.worktreeIsolated).toBe(true)
      expect(runGit(bareDir, 'rev-parse', 'refs/heads/feature')).toBe(finalWatch.pushedSha)
      expect(runGit(bareDir, 'show', 'refs/heads/feature:fix.txt')).toBe('single repo fix')
      expect(await readdir(wtRoot)).toEqual([])
      expect(listLocalBranches(repoDir)).toEqual(['feature', 'main'])
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })

  it('keeps nested unpushed work and its AutoFix branch without resetting it', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'kettu-autofix-nested-'))
    try {
      const repoDir = await initCommittedRepo(path.join(tmp, 'single'))
      const { bareDir } = await setupBareOriginWithFeature(tmp, repoDir, 'feature')
      const wtRoot = path.join(tmp, 'wt-root')
      await mkdir(wtRoot, { recursive: true })
      const exec = createExec(() => ({ ...process.env, ...GIT_ENV })).exec
      const gitService = createWorktreeGit({ exec, platform: PLATFORM, homeDir: tmp })
      const worktrees = new WorktreeManager({
        git: gitService,
        platform: PLATFORM,
        root: () => wtRoot,
        settings: () => ({
          branchTemplate: 'kettu/{slug}',
          copy: [],
          setup: null,
          waitForSetup: false,
        }),
        env: async () => ({ ...process.env, ...GIT_ENV }),
        log: () => {},
      })
      const prepared = await prepareAutoFixWorkspace({
        exec,
        worktrees,
        projectPath: repoDir,
        prNumber: 5,
        headBranch: 'feature',
        baseBranch: 'main',
        hasActiveSiblingWrites: false,
        platform: PLATFORM,
      })
      const nested = path.join(prepared.workPath, '.worktrees', 'nested')
      await mkdir(path.dirname(nested), { recursive: true })
      const exclude = runGit(prepared.workPath, 'rev-parse', '--git-path', 'info/exclude')
      await writeFile(path.resolve(prepared.workPath, exclude), '.worktrees/\n')
      runGit(prepared.workPath, 'clone', '-q', bareDir, nested)
      await writeFile(path.join(nested, 'only-here.txt'), 'preserve\n')
      runGit(nested, 'add', 'only-here.txt')
      runGit(nested, 'commit', '-q', '-m', 'nested work')
      const nestedCommit = runGit(nested, 'rev-parse', 'HEAD')
      const branch = prepared.worktreeRecord!.branch

      expect(await cleanupAutoFixWorkspace(worktrees, prepared)).toBe(prepared.worktreeRecord!.path)

      expect(await readFile(path.join(nested, 'only-here.txt'), 'utf8')).toBe('preserve\n')
      expect(runGit(nested, 'rev-parse', 'HEAD')).toBe(nestedCommit)
      expect(listLocalBranches(repoDir)).toContain(branch)
      expect(await listWorktreePaths(repoDir)).toContain(prepared.workPath)

      const retry = await prepareAutoFixWorkspace({
        exec,
        worktrees,
        projectPath: repoDir,
        prNumber: 5,
        headBranch: 'feature',
        baseBranch: 'main',
        hasActiveSiblingWrites: false,
        platform: PLATFORM,
      })
      expect(retry.workPath).not.toBe(prepared.workPath)
      expect(await readFile(path.join(nested, 'only-here.txt'), 'utf8')).toBe('preserve\n')
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  }, 15_000)

  it('keeps parent dirt and nested unpushed work without reset or clean', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'kettu-autofix-parent-dirty-'))
    try {
      const { repoDir, bareDir, worktrees, prepared } = await makeSingleAutoFixSetup(tmp)
      const nested = path.join(prepared.workPath, '.worktrees', 'nested')
      const exclude = runGit(prepared.workPath, 'rev-parse', '--git-path', 'info/exclude')
      await writeFile(path.resolve(prepared.workPath, exclude), '.worktrees/\n')
      runGit(prepared.workPath, 'clone', '-q', bareDir, nested)
      await writeFile(path.join(nested, 'only-here.txt'), 'unpublished\n')
      runGit(nested, 'add', 'only-here.txt')
      runGit(nested, 'commit', '-q', '-m', 'nested work')
      await writeFile(path.join(prepared.workPath, 'parent-dirty.txt'), 'keep me\n')
      const branch = prepared.worktreeRecord!.branch

      expect(await cleanupAutoFixWorkspace(worktrees, prepared)).toBe(prepared.worktreeRecord!.path)

      expect(await readFile(path.join(prepared.workPath, 'parent-dirty.txt'), 'utf8')).toBe(
        'keep me\n',
      )
      expect(await readFile(path.join(nested, 'only-here.txt'), 'utf8')).toBe('unpublished\n')
      expect(listLocalBranches(repoDir)).toContain(branch)
      expect(await listWorktreePaths(repoDir)).toContain(prepared.workPath)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  }, 15_000)

  it('keeps parent dirt and removes a clean worktree when a nested clone is clean and pushed', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'kettu-autofix-parent-dirty-clean-'))
    try {
      const { repoDir, bareDir, wtRoot, worktrees, prepared } = await makeSingleAutoFixSetup(tmp)
      const nested = path.join(prepared.workPath, '.worktrees', 'nested')
      const exclude = runGit(prepared.workPath, 'rev-parse', '--git-path', 'info/exclude')
      await writeFile(path.resolve(prepared.workPath, exclude), '.worktrees/\n')
      runGit(prepared.workPath, 'clone', '-q', bareDir, nested)
      await writeFile(path.join(nested, 'published.txt'), 'published\n')
      runGit(nested, 'add', 'published.txt')
      runGit(nested, 'commit', '-q', '-m', 'nested published work')
      runGit(nested, 'push', '-q', 'origin', 'HEAD:refs/heads/nested')
      const parentDirty = path.join(prepared.workPath, 'parent-dirty.txt')
      await writeFile(parentDirty, 'keep me\n')
      const branch = prepared.worktreeRecord!.branch

      expect(await cleanupAutoFixWorkspace(worktrees, prepared)).toBe(prepared.worktreeRecord!.path)
      expect(await readFile(parentDirty, 'utf8')).toBe('keep me\n')
      expect(listLocalBranches(repoDir)).toContain(branch)

      await rm(parentDirty)
      expect(await cleanupAutoFixWorkspace(worktrees, prepared)).toBeNull()

      expect(await readdir(wtRoot)).toEqual([])
      expect(listLocalBranches(repoDir)).not.toContain(branch)
      expect(await listWorktreePaths(repoDir)).toEqual([repoDir])
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  }, 15_000)

  it('keeps work after a real second remove is blocked by hidden work', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'kettu-autofix-second-hidden-'))
    try {
      const {
        repoDir,
        bareDir,
        worktrees: baseWorktrees,
        prepared,
      } = await makeSingleAutoFixSetup(tmp)
      const nested = path.join(prepared.workPath, '.worktrees', 'nested')
      const exclude = runGit(prepared.workPath, 'rev-parse', '--git-path', 'info/exclude')
      await writeFile(path.resolve(prepared.workPath, exclude), '.worktrees/\n')
      runGit(prepared.workPath, 'clone', '-q', bareDir, nested)
      await writeFile(path.join(nested, 'only-here.txt'), 'unpublished\n')
      runGit(nested, 'add', 'only-here.txt')
      runGit(nested, 'commit', '-q', '-m', 'nested work')
      let first = true
      const worktrees: AutoFixWorktrees = {
        create: baseWorktrees.create.bind(baseWorktrees),
        inspect: baseWorktrees.inspect.bind(baseWorktrees),
        remove: async (projectPath, record, options) => {
          if (first) {
            first = false
            await writeFile(path.join(prepared.workPath, 'race.txt'), 'changed after inspect\n')
          }
          return baseWorktrees.remove(projectPath, record, options)
        },
      }

      expect(await cleanupAutoFixWorkspace(worktrees, prepared)).toBe(prepared.worktreeRecord!.path)

      expect(await readFile(path.join(nested, 'only-here.txt'), 'utf8')).toBe('unpublished\n')
      expect(await isThere(prepared.workPath)).toBe(true)
      expect(listLocalBranches(repoDir)).toContain(prepared.worktreeRecord!.branch)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  }, 15_000)

  it('keeps a worktree when uncommitted work appears after inspection', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'kettu-autofix-recheck-clean-'))
    try {
      const { repoDir, worktrees: baseWorktrees, prepared } = await makeSingleAutoFixSetup(tmp)
      let first = true
      const worktrees: AutoFixWorktrees = {
        create: baseWorktrees.create.bind(baseWorktrees),
        inspect: baseWorktrees.inspect.bind(baseWorktrees),
        remove: async (projectPath, record, options) => {
          if (first) {
            first = false
            await writeFile(path.join(prepared.workPath, 'race.txt'), 'changed after inspect\n')
          }
          return baseWorktrees.remove(projectPath, record, options)
        },
      }

      expect(await cleanupAutoFixWorkspace(worktrees, prepared)).toBe(prepared.worktreeRecord!.path)

      expect(await readFile(path.join(prepared.workPath, 'race.txt'), 'utf8')).toBe(
        'changed after inspect\n',
      )
      expect(await listWorktreePaths(repoDir)).toContain(prepared.workPath)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  }, 15_000)

  it('does not clean an untracked bare repository after a stopped rebase', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'kettu-autofix-rebase-hidden-'))
    try {
      const { repoDir, bareDir, worktrees, prepared } = await makeSingleAutoFixSetup(tmp)
      runGit(prepared.workPath, 'switch', '-q', '--detach')
      await writeFile(path.join(prepared.workPath, 'detached.txt'), 'keep me\n')
      runGit(prepared.workPath, 'add', 'detached.txt')
      runGit(prepared.workPath, 'commit', '-q', '-m', 'detached work')
      const gitDir = runGit(prepared.workPath, 'rev-parse', '--absolute-git-dir')
      await mkdir(path.join(gitDir, 'rebase-merge'))
      await writeFile(path.join(gitDir, 'rebase-merge', 'head-name'), 'refs/heads/main\n')
      const nestedBare = path.join(prepared.workPath, 'lost.git')
      runGit(prepared.workPath, 'clone', '-q', '--bare', bareDir, nestedBare)

      expect(await cleanupAutoFixWorkspace(worktrees, prepared)).toBe(prepared.worktreeRecord!.path)

      expect(await isThere(nestedBare)).toBe(true)
      expect(await isThere(prepared.workPath)).toBe(true)
      expect(listLocalBranches(repoDir)).toContain(prepared.worktreeRecord!.branch)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  }, 15_000)

  it('leaves the repository around a kept worktree alone once its gitfile is gone', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'kettu-autofix-enclosing-'))
    try {
      const outer = await initCommittedRepo(path.join(tmp, 'outer'))
      const group = path.join(await realpath(tmp), 'group')
      const apiRepo = await initCommittedRepo(path.join(group, 'api'))
      const webRepo = await initCommittedRepo(path.join(group, 'web'))
      const { featureSha } = await setupBareOriginWithFeature(tmp, apiRepo, 'feature')
      const exec = createExec(() => ({ ...process.env, ...GIT_ENV })).exec
      const manager = new WorktreeManager({
        git: createWorktreeGit({ exec, platform: PLATFORM, homeDir: tmp }),
        platform: PLATFORM,
        root: () => path.join(outer, 'worktrees'),
        settings: () => ({
          branchTemplate: 'kettu/{slug}',
          copy: [],
          setup: null,
          waitForSetup: false,
        }),
        env: async () => ({ ...process.env, ...GIT_ENV }),
        projectRepositories: async () => ({
          projectRoot: group,
          repositories: [apiRepo, webRepo],
        }),
        log: () => {},
      })
      const record = await manager.create(apiRepo, {
        base: 'origin/feature',
        text: 'autofix pr-5 feature',
      })
      const workPath = record.repositories!.find((entry) => entry.repo === apiRepo)!.path
      await writeFile(path.join(workPath, 'partial.txt'), 'partial attempt\n')
      await writeFile(path.join(outer, 'README.md'), 'outer user change\n')
      const worktrees: AutoFixWorktrees = {
        create: manager.create.bind(manager),
        inspect: manager.inspect.bind(manager),
        remove: async (projectPath, target, options) => {
          try {
            return await manager.remove(projectPath, target, options)
          } finally {
            await rm(path.join(workPath, '.git')).catch(() => {})
          }
        },
      }

      const left = await cleanupAutoFixWorkspace(worktrees, {
        workPath,
        projectPath: apiRepo,
        isolated: true,
        worktreeRecord: record,
        headBranch: 'feature',
        baseBranch: 'main',
        baseSha: featureSha,
      })

      expect(left).toBe(record.path)
      expect(await readFile(path.join(outer, 'README.md'), 'utf8')).toBe('outer user change\n')
      // Without its gitfile, this is one of that repository's files that are in no commit.
      expect(await isThere(path.join(workPath, 'partial.txt'))).toBe(true)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  }, 15_000)

  it.each([
    ['keeps', 'is not pushed', false],
    ['drops', 'is pushed', true],
  ])(
    '%s a removed submodule whose commit %s',
    async (_what, _how, pushed) => {
      const tmp = await mkdtemp(path.join(tmpdir(), 'kettu-autofix-submodule-gone-'))
      try {
        const { repoDir, wtRoot, worktrees, prepared } = await makeSingleAutoFixSetup(tmp)
        const library = await initCommittedRepo(path.join(tmp, 'library'))
        const { workPath } = prepared
        runSubmodule(workPath, 'add', library, 'part')
        const part = path.join(workPath, 'part')
        runGit(part, 'switch', '-q', '-c', 'topic')
        runGit(part, 'commit', '-q', '--allow-empty', '-m', 'work in part')
        if (pushed) runGit(part, 'push', '-q', 'origin', 'topic')
        const work = runGit(part, 'rev-parse', 'HEAD')
        const gitDir = runGit(part, 'rev-parse', '--absolute-git-dir')
        runGit(workPath, 'add', 'part')
        runGit(workPath, 'commit', '-q', '-m', 'add part')
        runGit(workPath, 'rm', '-q', 'part')
        runGit(workPath, 'commit', '-q', '-m', 'drop part')
        runGit(workPath, 'push', '-q', 'origin', 'HEAD:refs/heads/feature')
        expect(await isThere(part)).toBe(false)
        await writeFile(path.join(workPath, 'partial.txt'), 'partial attempt\n')

        // Unconfirmed AutoFix cleanup never forces removal past unfinished work or submodule gitdirs.
        expect(await cleanupAutoFixWorkspace(worktrees, prepared)).toBe(
          prepared.worktreeRecord!.path,
        )

        const expected = await worktrees.inspect(repoDir, prepared.worktreeRecord!)
        const removal = worktrees.remove(repoDir, prepared.worktreeRecord!, {
          branch: 'discard',
          expected,
          confirmed: true,
          checkHiddenWork: true,
        })
        if (pushed) {
          await removal
          expect(await readdir(wtRoot)).toEqual([])
          expect(listLocalBranches(repoDir)).toEqual(['feature', 'main'])
          return
        }
        await expect(removal).rejects.toMatchObject({
          code: 'conflict',
          found: { path: gitDir, reason: 'unpushed' },
        })
        expect(await isThere(gitDir)).toBe(true)
        expect(runGit(gitDir, '--git-dir=.', '--work-tree=.', 'cat-file', '-t', work)).toBe(
          'commit',
        )
        expect(await isThere(path.join(workPath, 'partial.txt'))).toBe(true)
        expect(listLocalBranches(repoDir)).toContain(prepared.worktreeRecord!.branch)
      } finally {
        await rm(tmp, { recursive: true, force: true })
      }
    },
    15_000,
  )

  // Three real worktree and pinned-submodule rounds spawn ~300 git processes and can exceed 30 s on a busy runner.
  it.each(['shallow', 'deleted'] as const)(
    'keeps failed-round dirt and lets confirmed hidden-work cleanup remove a pinned submodule (%s)',
    async (how) => {
      const tmp = await mkdtemp(path.join(tmpdir(), 'kettu-autofix-pinned-'))
      try {
        const setup = await makeSingleAutoFixSetup(tmp, (repoDir) => pinSubmodule(repoDir, how))
        let { prepared } = setup
        for (let round = 1; ; round++) {
          runSubmodule(prepared.workPath, 'update', '--init')
          const part = path.join(prepared.workPath, 'part')
          expect(runGit(part, 'branch', '--remotes', '--contains', 'HEAD')).toBe('')
          await writeFile(path.join(prepared.workPath, 'partial.txt'), 'partial attempt\n')
          // Unconfirmed AutoFix cleanup keeps unfinished dirt instead of force-deleting it.
          expect(await cleanupAutoFixWorkspace(setup.worktrees, prepared)).toBe(
            prepared.worktreeRecord!.path,
          )
          expect(await isThere(path.join(prepared.workPath, 'partial.txt'))).toBe(true)
          // Once confirmed, hidden-work check still recognizes the fetched pinned commit from origin.
          const expected = await setup.worktrees.inspect(setup.repoDir, prepared.worktreeRecord!)
          await setup.worktrees.remove(setup.repoDir, prepared.worktreeRecord!, {
            branch: 'discard',
            expected,
            confirmed: true,
            checkHiddenWork: true,
          })
          if (round === 3) break
          prepared = await setup.prepare()
        }
        expect(await readdir(setup.wtRoot)).toEqual([])
        expect(listLocalBranches(setup.repoDir)).toEqual(['feature', 'main'])
      } finally {
        await rm(tmp, { recursive: true, force: true })
      }
    },
    60_000,
  )

  describe('unpushed commits in a pinned submodule', () => {
    let fixtureDir = ''
    let templateRepo = ''
    let bareDir = ''
    let featureSha = ''
    let besideTemplate = ''

    beforeAll(async () => {
      fixtureDir = await mkdtemp(path.join(tmpdir(), 'kettu-autofix-pinned-template-'))
      templateRepo = await initCommittedRepo(path.join(fixtureDir, 'single'))
      let pinned: { library: string; pin: string } | undefined
      const origin = await setupBareOriginWithFeature(
        fixtureDir,
        templateRepo,
        'feature',
        async (repoDir) => {
          pinned = await pinSubmodule(repoDir, 'shallow')
        },
      )
      bareDir = origin.bareDir
      featureSha = origin.featureSha
      besideTemplate = path.join(fixtureDir, 'beside-template')
      await cp(pinned!.library, besideTemplate, { recursive: true })
      runGit(besideTemplate, 'switch', '-q', '-c', 'topic', pinned!.pin)
      const args = ['commit', '-q', '--allow-empty', '-m', 'from long ago']
      const env = { ...process.env, ...GIT_ENV, GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' }
      execFileSync('git', args, { cwd: besideTemplate, env })
    }, 30_000)

    afterAll(async () => {
      if (fixtureDir) await rm(fixtureDir, { recursive: true, force: true })
    })

    // Hidden-work inspection and confirmed removal over a real submodule still spawn ~90 git
    // processes per case and can exceed 15 s on a slow runner.
    it.each(UNPUSHED)(
      'keeps a commit in a pinned submodule that was %s',
      async (_how, needsBeside, get) => {
        const tmp = await mkdtemp(path.join(tmpdir(), 'kettu-autofix-pinned-work-'))
        try {
          const repoDir = path.join(tmp, 'single')
          await cp(templateRepo, repoDir, { recursive: true })
          const setup = await makeWorktreeSetup(tmp, await realpath(repoDir), bareDir, featureSha)
          const { workPath, worktreeRecord } = setup.prepared
          runSubmodule(workPath, 'update', '--init')
          const part = path.join(workPath, 'part')
          const gitDir = runGit(part, 'rev-parse', '--absolute-git-dir')
          if (needsBeside) {
            const beside = path.join(tmp, 'beside')
            await cp(besideTemplate, beside, { recursive: true })
            get(part, beside)
            await rm(beside, { recursive: true })
          } else {
            get(part, '')
          }
          const oid = runGit(part, 'rev-parse', 'HEAD')
          await writeFile(path.join(workPath, 'partial.txt'), 'partial attempt\n')

          expect(await cleanupAutoFixWorkspace(setup.worktrees, setup.prepared)).toBe(
            worktreeRecord!.path,
          )
          const expected = await setup.worktrees.inspect(setup.repoDir, worktreeRecord!)
          await expect(
            setup.worktrees.remove(setup.repoDir, worktreeRecord!, {
              branch: 'discard',
              expected,
              confirmed: true,
              checkHiddenWork: true,
            }),
          ).rejects.toMatchObject({ code: 'conflict', found: { path: part, reason: 'unpushed' } })

          expect(await isThere(gitDir)).toBe(true)
          expect(runGit(gitDir, '--git-dir=.', '--work-tree=.', 'cat-file', '-t', oid)).toBe(
            'commit',
          )
          expect(await isThere(path.join(workPath, 'partial.txt'))).toBe(true)
          expect(listLocalBranches(setup.repoDir)).toContain(worktreeRecord!.branch)
        } finally {
          await rm(tmp, { recursive: true, force: true })
        }
      },
      30_000,
    )
  })

  it('distinguishes genuine detached HEAD from non-git directories in git-ops diagnostics', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'kettu-autofix-7476-errors-'))
    try {
      const exec = createExec(() => ({ ...process.env, ...GIT_ENV })).exec

      // 1. Non-git directory passed to commitAndPushAutoFix must NOT report detached HEAD.
      const nonGitDir = path.join(tmp, 'plain-container')
      await mkdir(nonGitDir, { recursive: true })
      const nonGitError = await commitAndPushAutoFix({
        exec,
        workspace: {
          workPath: nonGitDir,
          projectPath: nonGitDir,
          isolated: true,
          worktreeRecord: {
            path: nonGitDir,
            branch: 'kettu/autofix-pr-5-feature',
            base: 'origin/feature',
            baseOid: 'deadbeef',
          },
          headBranch: 'feature',
          baseBranch: 'main',
          baseSha: null,
        },
        prNumber: 5,
      }).catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
      expect(nonGitError).toMatch(/not a git repository/i)
      expect(nonGitError).not.toMatch(/detached HEAD/i)

      // 2. Non-git directory returned by a misbehaving worktree manager fails fast in
      //    prepareAutoFixWorkspace and cleans up the record without leaving baseSha null.
      const repoDir = await initCommittedRepo(path.join(tmp, 'repo'))
      const { featureSha } = await setupBareOriginWithFeature(tmp, repoDir, 'feature')
      let cleanedUp = false
      const brokenWorktrees: AutoFixWorktrees = {
        create: async () => ({
          path: nonGitDir,
          branch: 'kettu/autofix-pr-5-feature',
          base: 'origin/feature',
          baseOid: featureSha,
        }),
        inspect: async () => ({
          exists: true,
          branchExists: false,
          head: null,
          uncommitted: 0,
          unpushed: 0,
          merged: false,
        }),
        remove: async () => {
          cleanedUp = true
          return { branchDeleted: true }
        },
      }
      const prepareError = await prepareAutoFixWorkspace({
        exec,
        worktrees: brokenWorktrees,
        projectPath: repoDir,
        prNumber: 5,
        headBranch: 'feature',
        baseBranch: 'main',
        hasActiveSiblingWrites: false,
        platform: PLATFORM,
      }).catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
      expect(prepareError).toMatch(/not a git repository/i)
      expect(prepareError).not.toMatch(/detached HEAD/i)
      expect(cleanedUp).toBe(true)

      // 3. Genuine detached HEAD still reports the exact detached HEAD error.
      runGit(repoDir, 'checkout', '-q', '--detach', 'HEAD')
      const detachedError = await commitAndPushAutoFix({
        exec,
        workspace: {
          workPath: repoDir,
          projectPath: repoDir,
          isolated: true,
          worktreeRecord: {
            path: repoDir,
            branch: 'kettu/autofix-pr-5-feature',
            base: 'origin/feature',
            baseOid: featureSha,
          },
          headBranch: 'feature',
          baseBranch: 'main',
          baseSha: featureSha,
        },
        prNumber: 5,
      }).catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
      expect(detachedError).toBe('AutoFix workspace is on a detached HEAD')
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })

  it('handles nested repos, sub-repo subdirectories, missing target repo, and cwd-only container fallback', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'kettu-autofix-7476-resolve-'))
    try {
      const exec = createExec(() => ({ ...process.env, ...GIT_ENV })).exec
      const groupDir = path.join(tmp, 'group')
      const outerRepo = await initCommittedRepo(path.join(groupDir, 'outer'))
      const innerRepo = await initCommittedRepo(path.join(outerRepo, 'inner'))
      const innerSubdir = path.join(innerRepo, 'src')
      await mkdir(innerSubdir, { recursive: true })

      const containerDir = path.join(tmp, 'container')
      const outerWt = await initCommittedRepo(path.join(containerDir, 'outer'))
      const innerWt = await initCommittedRepo(path.join(outerWt, 'inner'))

      // Deepest nested repository wins for a subdirectory inside a nested repo.
      const resolvedNested = await resolveWorktreeTargetPath({
        exec,
        projectPath: innerSubdir,
        record: {
          path: containerDir,
          cwd: path.join(innerWt, 'src'),
          branch: 'kettu/autofix-pr-9-feat',
          base: 'origin/feat',
          baseOid: 'abc',
          repositories: [
            { repo: outerRepo, path: outerWt, base: 'main', baseOid: '111' },
            { repo: innerRepo, path: innerWt, base: 'origin/feat', baseOid: '222' },
          ],
        },
        platform: PLATFORM,
      })
      expect(resolvedNested).toBe(innerWt)

      // Refuses to silently pick an unrelated repository when target repo is absent from container.
      const otherRepo = await initCommittedRepo(path.join(groupDir, 'other'))
      await expect(
        resolveWorktreeTargetPath({
          exec,
          projectPath: otherRepo,
          record: {
            path: containerDir,
            cwd: path.join(containerDir, 'other'),
            branch: 'kettu/autofix-pr-9-feat',
            base: 'origin/feat',
            baseOid: 'abc',
            repositories: [{ repo: outerRepo, path: outerWt, base: 'main', baseOid: '111' }],
          },
          platform: PLATFORM,
        }),
      ).rejects.toThrow(/does not include target repository/i)

      // Falls back to record.cwd when a container record omits `repositories`.
      const cwdOnlyContainer = path.join(tmp, 'cwd-only-container')
      const cwdRepoWt = await initCommittedRepo(path.join(cwdOnlyContainer, 'api'))
      const resolvedCwdOnly = await resolveWorktreeTargetPath({
        exec,
        projectPath: outerRepo,
        record: {
          path: cwdOnlyContainer,
          cwd: cwdRepoWt,
          branch: 'kettu/autofix-pr-9-feat',
          base: 'origin/feat',
          baseOid: 'abc',
        },
        platform: PLATFORM,
      })
      expect(resolvedCwdOnly).toBe(cwdRepoWt)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })
})
