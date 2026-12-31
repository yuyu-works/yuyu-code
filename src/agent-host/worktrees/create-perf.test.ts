import { execFileSync } from 'node:child_process'
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Platform } from '@shared/platform'
import { createExec, type Exec, type ExecOptions, type ExecResult } from '../git/exec'
import { defaultCheckoutWorkers, parallelCheckoutEnv } from './checkout-env'
import { createWorktreeGit } from './git'

const PLATFORM = process.platform as Platform
const BASE_OID = 'a'.repeat(40)
const MAIN_OID = 'b'.repeat(40)

interface RecordedCall {
  args: string[]
  options: ExecOptions
}

function okResult(stdout = ''): ExecResult {
  return { code: 0, stdout, stderr: '', failure: null, message: '' }
}

function failResult(code: number, stderr = ''): ExecResult {
  return { code, stdout: '', stderr, failure: null, message: stderr }
}

function createBarrier(parties: number) {
  let arrived = 0
  let maxConcurrent = 0
  let active = 0
  const waiters: Array<() => void> = []
  return {
    get maxConcurrent() {
      return maxConcurrent
    },
    async enter<T>(run: () => Promise<T>): Promise<T> {
      active += 1
      maxConcurrent = Math.max(maxConcurrent, active)
      arrived += 1
      if (arrived < parties) {
        await new Promise<void>((resolve) => {
          let ticks = 0
          const finish = (): void => resolve()
          waiters.push(finish)
          const yieldTurn = (): void => {
            if (arrived >= parties) return
            if (++ticks >= 4) {
              const idx = waiters.indexOf(finish)
              if (idx >= 0) waiters.splice(idx, 1)
              resolve()
              return
            }
            setImmediate(yieldTurn)
          }
          setImmediate(yieldTurn)
        })
      } else {
        for (const wake of waiters.splice(0)) wake()
      }
      try {
        return await run()
      } finally {
        active -= 1
      }
    },
  }
}

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function setupFakeRepo(name = 'repo') {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'kettu-wt-perf-')))
  tempDirs.push(root)
  const repo = path.join(root, name)
  const commonGitDir = path.join(repo, '.git')
  const wtAdminDir = path.join(commonGitDir, 'worktrees')
  await mkdir(wtAdminDir, { recursive: true })
  const wtRoot = path.join(root, 'worktrees')
  await mkdir(wtRoot, { recursive: true })
  return { root, repo, commonGitDir, wtAdminDir, wtRoot }
}

function runRealGit(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync('git', args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...env },
    encoding: 'utf8',
  }).trim()
}

async function setupRealRepo(name = 'repo') {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'kettu-wt-real-')))
  tempDirs.push(root)
  const repo = path.join(root, name)
  const wtRoot = path.join(root, 'worktrees')
  const emptyGlobal = path.join(root, 'empty-gitconfig')
  await mkdir(repo, { recursive: true })
  await mkdir(wtRoot, { recursive: true })
  await writeFile(emptyGlobal, '')
  const gitEnv: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: emptyGlobal,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.test',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.test',
  }
  runRealGit(repo, ['init', '-b', 'main'], gitEnv)
  await writeFile(path.join(repo, 'README.md'), 'main content\n')
  runRealGit(repo, ['add', 'README.md'], gitEnv)
  runRealGit(repo, ['commit', '-m', 'init main'], gitEnv)
  const mainOid = runRealGit(repo, ['rev-parse', 'HEAD'], gitEnv)
  return { root, repo, wtRoot, emptyGlobal, gitEnv, mainOid }
}

function createFakeGitExec(options: {
  repo: string
  commonGitDir: string
  wtAdminDir: string
  existingWorktrees?: string[]
  localBranches?: string[]
  remoteRefs?: Record<string, string>
  configuredWorkers?: string | null
  onRevParse?: (rev: string) => Promise<void>
  onPreCheck?: (kind: 'for-each-ref' | 'worktree-list') => Promise<void>
  onFirstAddRace?: (branch: string, localBranches: Set<string>) => void
}) {
  const calls: RecordedCall[] = []
  const localBranches = new Set(options.localBranches ?? ['main'])
  const remoteRefs = options.remoteRefs ?? { 'origin/dev': BASE_OID }
  const listed = [options.repo, ...(options.existingWorktrees ?? [])]
  let addAttempts = 0

  const exec: Exec = async (_file, args, execOpts) => {
    const argv = [...args]
    calls.push({ args: argv, options: execOpts })

    if (argv[0] === 'config' && (argv[1] === '--get' || argv[1] === '--get-regexp')) {
      if (options.configuredWorkers != null) {
        return okResult(`checkout.workers ${options.configuredWorkers}\n`)
      }
      return failResult(1)
    }

    if (argv[0] === 'rev-parse') {
      if (argv.includes('--show-toplevel')) return okResult(`${options.repo}\n`)
      if (argv.includes('--is-inside-work-tree')) return okResult('true\n')
      if (argv.includes('--git-common-dir')) return okResult(`${options.commonGitDir}\n`)
      if (argv.includes('--verify')) {
        const rev = argv[argv.length - 1] ?? ''
        await options.onRevParse?.(rev)
        const localMatch = /^refs\/heads\/(.+)\^\{commit\}$/.exec(rev)
        if (localMatch && localBranches.has(localMatch[1]!)) {
          return okResult(`${MAIN_OID}\n`)
        }
        const remoteMatch = /^refs\/remotes\/(.+)\^\{commit\}$/.exec(rev)
        if (remoteMatch && remoteMatch[1]! in remoteRefs) {
          return okResult(`${remoteRefs[remoteMatch[1]!]}\n`)
        }
        return failResult(1)
      }
    }

    if (argv[0] === 'symbolic-ref') {
      if (argv.includes('HEAD')) return okResult('main\n')
      return failResult(1)
    }

    if (argv[0] === 'for-each-ref') {
      await options.onPreCheck?.('for-each-ref')
      const lines: string[] = []
      if (argv.includes('refs/heads/')) {
        for (const b of localBranches) lines.push(`refs/heads/${b}`)
      }
      if (argv.includes('refs/remotes/')) {
        for (const r of Object.keys(remoteRefs)) lines.push(`refs/remotes/${r}`)
      }
      return okResult(`${lines.join('\n')}\n`)
    }

    if (argv[0] === 'worktree' && argv[1] === 'list') {
      await options.onPreCheck?.('worktree-list')
      const stanzas = listed.map((p, idx) =>
        [
          `worktree ${p}`,
          `HEAD ${idx === 0 ? MAIN_OID : BASE_OID}`,
          idx === 0 ? 'branch refs/heads/main' : `branch refs/heads/existing-${idx}`,
          '',
        ].join('\0'),
      )
      return okResult(stanzas.join('\0'))
    }

    const addIdx = argv.indexOf('worktree')
    if (addIdx >= 0 && argv[addIdx + 1] === 'add') {
      addAttempts += 1
      const bIdx = argv.indexOf('-b')
      const branch = bIdx >= 0 ? argv[bIdx + 1]! : 'detached'
      const sepIdx = argv.indexOf('--')
      const folder = sepIdx >= 0 ? argv[sepIdx + 1]! : ''
      if (options.onFirstAddRace && addAttempts === 1) {
        localBranches.add(branch)
        options.onFirstAddRace(branch, localBranches)
        return failResult(128, `fatal: a branch named '${branch}' already exists`)
      }
      localBranches.add(branch)
      listed.push(folder)
      const admin = path.join(options.wtAdminDir, `wt-${addAttempts}`)
      await mkdir(admin, { recursive: true })
      await writeFile(path.join(admin, 'gitdir'), `${path.join(folder, '.git')}\n`)
      await writeFile(path.join(admin, 'commondir'), '../..\n')
      await mkdir(folder, { recursive: true })
      await writeFile(path.join(folder, '.git'), `gitdir: ${admin}\n`)
      return okResult('')
    }

    return okResult('')
  }

  return { exec, calls }
}

describe('parallel checkout workers policy and env overlay', () => {
  it('uses cpus - 2 capped at 8 and disables parallel checkout under 4 CPUs', () => {
    expect(defaultCheckoutWorkers(1)).toBe(1)
    expect(defaultCheckoutWorkers(2)).toBe(1)
    expect(defaultCheckoutWorkers(3)).toBe(1)
    expect(defaultCheckoutWorkers(4)).toBe(2)
    expect(defaultCheckoutWorkers(5)).toBe(3)
    expect(defaultCheckoutWorkers(8)).toBe(6)
    expect(defaultCheckoutWorkers(10)).toBe(8)
    expect(defaultCheckoutWorkers(16)).toBe(8)
  })

  it('appends checkout.workers after existing GIT_CONFIG_COUNT entries without clobbering', () => {
    const overlay = parallelCheckoutEnv(
      {
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'core.autocrlf',
        GIT_CONFIG_VALUE_0: 'false',
      },
      6,
    )
    expect(overlay).toEqual({
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'core.autocrlf',
      GIT_CONFIG_VALUE_0: 'false',
      GIT_CONFIG_KEY_1: 'checkout.workers',
      GIT_CONFIG_VALUE_1: '6',
    })

    expect(
      parallelCheckoutEnv(
        {
          GIT_CONFIG_COUNT: '1',
          GIT_CONFIG_KEY_0: 'checkout.workers',
          GIT_CONFIG_VALUE_0: '2',
        },
        6,
      ),
    ).toBeUndefined()
    expect(
      parallelCheckoutEnv({ GIT_CONFIG_PARAMETERS: "'checkout.workers'='1'" }, 6),
    ).toBeUndefined()
    expect(parallelCheckoutEnv({}, 1)).toBeUndefined()
  })
})

describe('worktree create deduplication, parallelism, and retry freshness', () => {
  it('runs for-each-ref and worktree list once in parallel, resolves origin/dev in parallel, and injects checkout.workers when unset', async () => {
    const { repo, commonGitDir, wtAdminDir, wtRoot } = await setupFakeRepo()
    const preCheckBarrier = createBarrier(2)
    const revParseBarrier = createBarrier(2)
    const { exec, calls } = createFakeGitExec({
      repo,
      commonGitDir,
      wtAdminDir,
      onPreCheck: () => preCheckBarrier.enter(async () => {}),
      onRevParse: (rev) => {
        if (
          rev === 'refs/heads/origin/dev^{commit}' ||
          rev === 'refs/remotes/origin/dev^{commit}'
        ) {
          return revParseBarrier.enter(async () => {})
        }
        return Promise.resolve()
      },
    })

    const wtGit = createWorktreeGit({
      exec,
      platform: PLATFORM,
      homeDir: path.dirname(repo),
      checkoutWorkers: 6,
    })

    const record = await wtGit.create({
      projectPath: repo,
      root: wtRoot,
      base: 'origin/dev',
      template: 'yuyu/{slug}',
      text: 'perf single',
    })

    expect(record.base).toBe('origin/dev')
    expect(record.baseOid).toBe(BASE_OID)

    expect(calls.filter((c) => c.args[0] === 'for-each-ref')).toHaveLength(1)
    expect(calls.filter((c) => c.args[0] === 'worktree' && c.args[1] === 'list')).toHaveLength(1)
    expect(preCheckBarrier.maxConcurrent).toBe(2)
    expect(revParseBarrier.maxConcurrent).toBe(2)

    const addCall = calls.find((c) => c.args.includes('worktree') && c.args.includes('add'))
    expect(addCall).toBeDefined()
    const subIdx = addCall!.args.indexOf('worktree')
    expect(subIdx).toBe(PLATFORM === 'win32' ? 2 : 0)
    if (PLATFORM === 'win32') {
      expect(addCall!.args.slice(0, 2)).toEqual(['-c', 'core.longpaths=true'])
    }
    expect(addCall!.args[subIdx + 1]).toBe('add')
    expect(addCall!.options.env?.GIT_CONFIG_COUNT).toBe('1')
    expect(addCall!.options.env?.GIT_CONFIG_KEY_0).toBe('checkout.workers')
    expect(addCall!.options.env?.GIT_CONFIG_VALUE_0).toBe('6')
  })

  it('probes candidates via current branch once and deduplicates pre-add queries in task-folder create with explicit base', async () => {
    const { root, repo, commonGitDir, wtAdminDir, wtRoot } = await setupFakeRepo('yuyu-code')
    const otherRepo = path.join(root, 'other-repo')
    await mkdir(path.join(otherRepo, '.git'), { recursive: true })
    const preCheckBarrier = createBarrier(2)
    const { exec, calls } = createFakeGitExec({
      repo,
      commonGitDir,
      wtAdminDir,
      onPreCheck: () => preCheckBarrier.enter(async () => {}),
    })

    const wtGit = createWorktreeGit({
      exec,
      platform: PLATFORM,
      homeDir: root,
      checkoutWorkers: 4,
    })

    const record = await wtGit.create({
      projectPath: root,
      projectRoot: root,
      projectRepositories: [repo, otherRepo],
      repositories: [repo],
      root: wtRoot,
      base: 'origin/dev',
      template: 'yuyu/{slug}',
      text: 'perf task folder',
    })

    expect(record.base).toBe('origin/dev')
    expect(record.repositories).toHaveLength(1)
    expect(calls.filter((c) => c.args[0] === 'symbolic-ref')).toHaveLength(1)
    expect(calls.filter((c) => c.args[0] === 'for-each-ref')).toHaveLength(1)
    expect(calls.filter((c) => c.args[0] === 'worktree' && c.args[1] === 'list')).toHaveLength(1)
    expect(preCheckBarrier.maxConcurrent).toBe(2)

    const addCall = calls.find((c) => c.args.includes('worktree') && c.args.includes('add'))
    expect(addCall?.options.env?.GIT_CONFIG_KEY_0).toBe('checkout.workers')
    expect(addCall?.options.env?.GIT_CONFIG_VALUE_0).toBe('4')
  })

  it('resolves default base freshly in task-folder create and omits checkout.workers when workers <= 1', async () => {
    const { root, repo, commonGitDir, wtAdminDir, wtRoot } = await setupFakeRepo('yuyu-code')
    const otherRepo = path.join(root, 'other-repo')
    await mkdir(path.join(otherRepo, '.git'), { recursive: true })
    const { exec, calls } = createFakeGitExec({ repo, commonGitDir, wtAdminDir })

    const wtGit = createWorktreeGit({
      exec,
      platform: PLATFORM,
      homeDir: root,
      checkoutWorkers: 1,
    })

    const record = await wtGit.create({
      projectPath: root,
      projectRoot: root,
      projectRepositories: [repo, otherRepo],
      repositories: [repo],
      root: wtRoot,
      template: 'yuyu/{slug}',
      text: 'perf default base',
    })

    expect(record.base).toBe('main')
    expect(calls.filter((c) => c.args[0] === 'symbolic-ref')).toHaveLength(2)
    expect(calls.filter((c) => c.args[0] === 'for-each-ref')).toHaveLength(1)
    expect(calls.filter((c) => c.args[0] === 'worktree' && c.args[1] === 'list')).toHaveLength(1)
    expect(calls.filter((c) => c.args[0] === 'config')).toHaveLength(0)

    const addCall = calls.find((c) => c.args.includes('worktree') && c.args.includes('add'))
    expect(addCall?.options.env?.GIT_CONFIG_KEY_0).toBeUndefined()
  })

  it('re-reads branches and worktrees fresh on retry when single-repo create hits a concurrent branch race', async () => {
    const { repo, commonGitDir, wtAdminDir, wtRoot } = await setupFakeRepo()
    const { exec, calls } = createFakeGitExec({
      repo,
      commonGitDir,
      wtAdminDir,
      onFirstAddRace: (branch, branches) => {
        // Simulate another process also taking `-2` before our retry re-reads refs.
        branches.add(`${branch}-2`)
      },
    })

    const wtGit = createWorktreeGit({
      exec,
      platform: PLATFORM,
      homeDir: path.dirname(repo),
      checkoutWorkers: 6,
    })

    const record = await wtGit.create({
      projectPath: repo,
      root: wtRoot,
      base: 'origin/dev',
      template: 'yuyu/{slug}',
      text: 'race single',
    })

    expect(record.branch).toBe('yuyu/race-single-3')
    expect(calls.filter((c) => c.args[0] === 'for-each-ref').length).toBeGreaterThanOrEqual(2)
    expect(
      calls.filter((c) => c.args[0] === 'worktree' && c.args[1] === 'list').length,
    ).toBeGreaterThanOrEqual(2)
  })

  it('re-reads base, branches, and worktrees fresh on retry when task-folder create hits a concurrent branch race', async () => {
    const { root, repo, commonGitDir, wtAdminDir, wtRoot } = await setupFakeRepo('yuyu-code')
    const otherRepo = path.join(root, 'other-repo')
    await mkdir(path.join(otherRepo, '.git'), { recursive: true })
    const { exec, calls } = createFakeGitExec({
      repo,
      commonGitDir,
      wtAdminDir,
      onFirstAddRace: (branch, branches) => {
        branches.add(`${branch}-2`)
      },
    })

    const wtGit = createWorktreeGit({
      exec,
      platform: PLATFORM,
      homeDir: root,
      checkoutWorkers: 6,
    })

    const record = await wtGit.create({
      projectPath: root,
      projectRoot: root,
      projectRepositories: [repo, otherRepo],
      repositories: [repo],
      root: wtRoot,
      base: 'origin/dev',
      template: 'yuyu/{slug}',
      text: 'race folder',
    })

    expect(record.branch).toBe('yuyu/race-folder-3')
    expect(calls.filter((c) => c.args[0] === 'for-each-ref').length).toBeGreaterThanOrEqual(2)
    expect(
      calls.filter((c) => c.args[0] === 'worktree' && c.args[1] === 'list').length,
    ).toBeGreaterThanOrEqual(2)
    expect(
      calls.filter((c) => c.args[0] === 'rev-parse' && c.args.includes('--verify')).length,
    ).toBeGreaterThanOrEqual(4)
  })

  it('fails the whole task-folder create when reading an explicit base throws in one of two repositories', async () => {
    const {
      root,
      repo: repoA,
      commonGitDir: commonA,
      wtAdminDir: adminA,
      wtRoot,
    } = await setupFakeRepo('repo-a')
    const repoB = path.join(root, 'repo-b')
    const commonB = path.join(repoB, '.git')
    const adminB = path.join(commonB, 'worktrees')
    await mkdir(adminB, { recursive: true })

    const fakeA = createFakeGitExec({ repo: repoA, commonGitDir: commonA, wtAdminDir: adminA })
    const fakeB = createFakeGitExec({ repo: repoB, commonGitDir: commonB, wtAdminDir: adminB })
    const addCalls: RecordedCall[] = []

    const exec: Exec = async (file, args, options) => {
      if (args.includes('worktree') && args.includes('add')) {
        addCalls.push({ args: [...args], options })
      }
      if (options.cwd === repoB && args[0] === 'rev-parse' && args.includes('--verify')) {
        const rev = args[args.length - 1] ?? ''
        if (
          rev === 'refs/heads/origin/dev^{commit}' ||
          rev === 'refs/remotes/origin/dev^{commit}'
        ) {
          return {
            code: null,
            stdout: '',
            stderr: '',
            failure: 'timeout',
            message: 'timed out reading explicit base',
          }
        }
      }
      return options.cwd === repoB
        ? fakeB.exec(file, args, options)
        : fakeA.exec(file, args, options)
    }

    const wtGit = createWorktreeGit({
      exec,
      platform: PLATFORM,
      homeDir: root,
      checkoutWorkers: 4,
    })

    await expect(
      wtGit.create({
        projectPath: root,
        projectRoot: root,
        projectRepositories: [repoA, repoB],
        root: wtRoot,
        base: 'origin/dev',
        template: 'yuyu/{slug}',
        text: 'explicit-base-error',
      }),
    ).rejects.toThrow('git rev-parse: timed out')

    expect(addCalls).toHaveLength(0)
  })

  it('uses the local branch if remote ref lookup fails, and throws the remote error when the local branch is absent', async () => {
    const { repo, commonGitDir, wtAdminDir, wtRoot } = await setupFakeRepo()
    const baseFake = createFakeGitExec({
      repo,
      commonGitDir,
      wtAdminDir,
      localBranches: ['main', 'dev'],
      remoteRefs: {},
    })

    const exec: Exec = async (file, args, options) => {
      if (args[0] === 'rev-parse' && args.includes('--verify')) {
        const rev = args[args.length - 1] ?? ''
        if (rev === 'refs/remotes/dev^{commit}' || rev === 'refs/remotes/origin/dev^{commit}') {
          return failResult(128, 'fatal: remote ref lookup failed')
        }
      }
      return baseFake.exec(file, args, options)
    }

    const wtGit = createWorktreeGit({
      exec,
      platform: PLATFORM,
      homeDir: path.dirname(repo),
      checkoutWorkers: 4,
    })

    // Local `dev` exists: remote error must not fail creation.
    const localRec = await wtGit.create({
      projectPath: repo,
      root: wtRoot,
      base: 'dev',
      template: 'yuyu/{slug}',
      text: 'local-ignores-remote-err',
    })
    expect(localRec.base).toBe('dev')
    expect(localRec.baseOid).toBe(MAIN_OID)

    // Local `origin/dev` does not exist: remote error must propagate.
    await expect(
      wtGit.create({
        projectPath: repo,
        root: wtRoot,
        base: 'origin/dev',
        template: 'yuyu/{slug}',
        text: 'missing-local-throws-remote-err',
      }),
    ).rejects.toThrow('fatal: remote ref lookup failed')
  })
})

describe('real git checkout.workers config precedence, filters, and base resolution', () => {
  it('respects repo, global, and system checkout.workers configs and appends after existing env GIT_CONFIG_COUNT', async () => {
    const { root, repo, wtRoot, emptyGlobal, gitEnv } = await setupRealRepo()

    const runCreateWithEnv = async (env: NodeJS.ProcessEnv, text: string) => {
      const addCalls: RecordedCall[] = []
      const runner = createExec(() => env, { platform: PLATFORM })
      const wrappedExec: Exec = async (file, args, options) => {
        if (args.includes('worktree') && args.includes('add')) {
          addCalls.push({ args: [...args], options })
        }
        return runner.exec(file, args, options)
      }
      const wtGit = createWorktreeGit({
        exec: wrappedExec,
        platform: PLATFORM,
        homeDir: root,
        env: () => env,
        checkoutWorkers: 6,
      })
      try {
        await wtGit.create({
          projectPath: repo,
          root: wtRoot,
          base: 'main',
          template: 'yuyu/{slug}',
          text,
        })
      } finally {
        await runner.killAll()
      }
      return addCalls[0]!
    }

    // 1. Existing env GIT_CONFIG_COUNT without checkout.workers: appended at index 1.
    const appended = await runCreateWithEnv(
      {
        ...gitEnv,
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'core.autocrlf',
        GIT_CONFIG_VALUE_0: 'false',
      },
      'append-env',
    )
    expect(appended.options.env?.GIT_CONFIG_COUNT).toBe('2')
    expect(appended.options.env?.GIT_CONFIG_KEY_0).toBe('core.autocrlf')
    expect(appended.options.env?.GIT_CONFIG_VALUE_0).toBe('false')
    expect(appended.options.env?.GIT_CONFIG_KEY_1).toBe('checkout.workers')
    expect(appended.options.env?.GIT_CONFIG_VALUE_1).toBe('6')

    // 2. Global git config sets checkout.workers: must not override.
    const globalCfg = path.join(root, 'global-gitconfig')
    await writeFile(globalCfg, '[checkout]\n\tworkers = 2\n')
    const withGlobal = await runCreateWithEnv(
      { ...gitEnv, GIT_CONFIG_GLOBAL: globalCfg },
      'global-cfg',
    )
    expect(withGlobal.options.env).toBeUndefined()

    // 3. System git config sets checkout.workers: must not override.
    const systemCfg = path.join(root, 'system-gitconfig')
    await writeFile(systemCfg, '[checkout]\n\tworkers = 3\n')
    const withSystem = await runCreateWithEnv(
      { ...gitEnv, GIT_CONFIG_NOSYSTEM: '0', GIT_CONFIG_SYSTEM: systemCfg },
      'system-cfg',
    )
    expect(withSystem.options.env).toBeUndefined()

    // 4. Repo-local git config sets checkout.workers: must not override.
    runRealGit(repo, ['config', 'checkout.workers', '1'], gitEnv)
    const withLocal = await runCreateWithEnv(
      { ...gitEnv, GIT_CONFIG_GLOBAL: emptyGlobal },
      'local-cfg',
    )
    expect(withLocal.options.env).toBeUndefined()
  })

  it('produces byte-identical files and identical permissions for smudge-filtered and plain files with parallel checkout', async () => {
    const { root, repo, wtRoot, gitEnv } = await setupRealRepo()

    const filterScript = path.join(root, 'demo-filter.mjs')
    await writeFile(
      filterScript,
      `import { readFileSync, writeFileSync } from 'node:fs'
const mode = process.argv[2]
const data = readFileSync(0)
if (mode === 'clean') {
  writeFileSync(1, Buffer.concat([Buffer.from('CLEAN:'), data]))
} else {
  const prefix = Buffer.from('CLEAN:')
  const out = data.subarray(0, prefix.length).equals(prefix) ? data.subarray(prefix.length) : data
  writeFileSync(1, Buffer.concat([Buffer.from('SMUDGED:'), out]))
}
`,
    )
    const nodeBin = process.execPath.replace(/\\/g, '/')
    const scriptPath = filterScript.replace(/\\/g, '/')
    runRealGit(repo, ['config', 'filter.demo.clean', `"${nodeBin}" "${scriptPath}" clean`], gitEnv)
    runRealGit(
      repo,
      ['config', 'filter.demo.smudge', `"${nodeBin}" "${scriptPath}" smudge`],
      gitEnv,
    )
    runRealGit(repo, ['config', 'filter.demo.required', 'true'], gitEnv)

    await mkdir(path.join(repo, 'bin'), { recursive: true })
    await mkdir(path.join(repo, 'data'), { recursive: true })
    await writeFile(
      path.join(repo, '.gitattributes'),
      '*.secret filter=demo\nbin/tool.sh filter=demo\n',
    )
    await writeFile(path.join(repo, 'data/plain.txt'), 'hello plain world\n')
    await writeFile(path.join(repo, 'data/bytes.bin'), Buffer.from([0, 1, 2, 127, 128, 254, 255]))
    await writeFile(path.join(repo, 'data/doc.secret'), 'top-secret-payload\n')
    await writeFile(path.join(repo, 'bin/plain.sh'), '#!/bin/sh\necho plain\n')
    await writeFile(path.join(repo, 'bin/tool.sh'), '#!/bin/sh\necho filtered\n')
    if (PLATFORM !== 'win32') {
      await chmod(path.join(repo, 'bin/plain.sh'), 0o755)
      await chmod(path.join(repo, 'bin/tool.sh'), 0o755)
    }

    runRealGit(repo, ['add', '.'], gitEnv)
    runRealGit(repo, ['commit', '-m', 'add filtered and executable files'], gitEnv)

    const runner = createExec(() => gitEnv, { platform: PLATFORM })
    try {
      const seqGit = createWorktreeGit({
        exec: runner.exec,
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
        checkoutWorkers: 1,
      })
      const parGit = createWorktreeGit({
        exec: runner.exec,
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
        checkoutWorkers: 6,
      })

      const seqWt = await seqGit.create({
        projectPath: repo,
        root: wtRoot,
        base: 'main',
        template: 'yuyu/{slug}',
        text: 'filter-seq',
      })
      const parWt = await parGit.create({
        projectPath: repo,
        root: wtRoot,
        base: 'main',
        template: 'yuyu/{slug}',
        text: 'filter-par',
      })

      const tracked = [
        'README.md',
        '.gitattributes',
        'data/plain.txt',
        'data/bytes.bin',
        'data/doc.secret',
        'bin/plain.sh',
        'bin/tool.sh',
      ]

      for (const rel of tracked) {
        const seqPath = path.join(seqWt.path, rel)
        const parPath = path.join(parWt.path, rel)
        const [seqBuf, parBuf, seqStat, parStat] = await Promise.all([
          readFile(seqPath),
          readFile(parPath),
          stat(seqPath),
          stat(parPath),
        ])
        expect(parBuf.equals(seqBuf), `byte mismatch for ${rel}`).toBe(true)
        if (PLATFORM !== 'win32') {
          expect(parStat.mode & 0o777, `mode mismatch for ${rel}`).toBe(seqStat.mode & 0o777)
        }
      }

      // Confirm the smudge filter actually ran rather than writing raw cleaned blobs.
      expect(await readFile(path.join(parWt.path, 'data/doc.secret'), 'utf8')).toBe(
        'SMUDGED:top-secret-payload\n',
      )
      expect(await readFile(path.join(parWt.path, 'bin/tool.sh'), 'utf8')).toBe(
        'SMUDGED:#!/bin/sh\necho filtered\n',
      )
    } finally {
      await runner.killAll()
    }
  })

  it('selects an explicitly requested base branch instead of current HEAD (matching 0.2.17)', async () => {
    const { root, repo, wtRoot, gitEnv, mainOid } = await setupRealRepo()
    runRealGit(repo, ['checkout', '-b', 'release/1.0'], gitEnv)
    await writeFile(path.join(repo, 'release.txt'), 'release 1.0\n')
    runRealGit(repo, ['add', 'release.txt'], gitEnv)
    runRealGit(repo, ['commit', '-m', 'release commit'], gitEnv)
    const releaseOid = runRealGit(repo, ['rev-parse', 'HEAD'], gitEnv)
    runRealGit(repo, ['checkout', 'main'], gitEnv)
    expect(releaseOid).not.toBe(mainOid)

    const runner = createExec(() => gitEnv, { platform: PLATFORM })
    try {
      const wtGit = createWorktreeGit({
        exec: runner.exec,
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
      })
      const record = await wtGit.create({
        projectPath: repo,
        root: wtRoot,
        base: 'release/1.0',
        template: 'yuyu/{slug}',
        text: 'explicit-base',
      })
      expect(record.base).toBe('release/1.0')
      expect(record.baseOid).toBe(releaseOid)
    } finally {
      await runner.killAll()
    }
  })

  it('selects a base branch that exists only locally (matching 0.2.17)', async () => {
    const { root, repo, wtRoot, gitEnv } = await setupRealRepo()
    runRealGit(repo, ['checkout', '-b', 'local-only'], gitEnv)
    await writeFile(path.join(repo, 'local.txt'), 'local only\n')
    runRealGit(repo, ['add', 'local.txt'], gitEnv)
    runRealGit(repo, ['commit', '-m', 'local only commit'], gitEnv)
    const localOnlyOid = runRealGit(repo, ['rev-parse', 'HEAD'], gitEnv)
    runRealGit(repo, ['checkout', 'main'], gitEnv)

    const runner = createExec(() => gitEnv, { platform: PLATFORM })
    try {
      const wtGit = createWorktreeGit({
        exec: runner.exec,
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
      })
      const record = await wtGit.create({
        projectPath: repo,
        root: wtRoot,
        base: 'local-only',
        template: 'yuyu/{slug}',
        text: 'local-only-base',
      })
      expect(record.base).toBe('local-only')
      expect(record.baseOid).toBe(localOnlyOid)
    } finally {
      await runner.killAll()
    }
  })

  it('selects a base branch that exists only on the remote (matching 0.2.17)', async () => {
    const { root, repo, wtRoot, gitEnv } = await setupRealRepo()
    const bare = path.join(root, 'origin.git')
    runRealGit(root, ['init', '--bare', bare], gitEnv)
    runRealGit(repo, ['remote', 'add', 'origin', bare], gitEnv)
    runRealGit(repo, ['checkout', '-b', 'remote-only'], gitEnv)
    await writeFile(path.join(repo, 'remote.txt'), 'remote only\n')
    runRealGit(repo, ['add', 'remote.txt'], gitEnv)
    runRealGit(repo, ['commit', '-m', 'remote only commit'], gitEnv)
    const remoteOnlyOid = runRealGit(repo, ['rev-parse', 'HEAD'], gitEnv)
    runRealGit(repo, ['push', 'origin', 'remote-only'], gitEnv)
    runRealGit(repo, ['checkout', 'main'], gitEnv)
    runRealGit(repo, ['branch', '-D', 'remote-only'], gitEnv)

    const runner = createExec(() => gitEnv, { platform: PLATFORM })
    try {
      const wtGit = createWorktreeGit({
        exec: runner.exec,
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
      })

      const direct = await wtGit.create({
        projectPath: repo,
        root: wtRoot,
        base: 'origin/remote-only',
        template: 'yuyu/{slug}',
        text: 'remote-direct',
      })
      expect(direct.base).toBe('origin/remote-only')
      expect(direct.baseOid).toBe(remoteOnlyOid)

      const unqualified = await wtGit.create({
        projectPath: repo,
        root: wtRoot,
        base: 'remote-only',
        template: 'yuyu/{slug}',
        text: 'remote-short',
      })
      expect(unqualified.base).toBe('origin/remote-only')
      expect(unqualified.baseOid).toBe(remoteOnlyOid)
    } finally {
      await runner.killAll()
    }
  })

  it('prefers the local branch when both local and remote refs exist with different commits (matching 0.2.17)', async () => {
    const { root, repo, wtRoot, gitEnv } = await setupRealRepo()
    const bare = path.join(root, 'origin.git')
    runRealGit(root, ['init', '--bare', bare], gitEnv)
    runRealGit(repo, ['remote', 'add', 'origin', bare], gitEnv)

    // 1. Short name `shared` exists both locally (ahead) and on origin/shared.
    runRealGit(repo, ['checkout', '-b', 'shared'], gitEnv)
    await writeFile(path.join(repo, 'shared.txt'), 'remote version\n')
    runRealGit(repo, ['add', 'shared.txt'], gitEnv)
    runRealGit(repo, ['commit', '-m', 'remote shared'], gitEnv)
    runRealGit(repo, ['push', 'origin', 'shared'], gitEnv)
    const remoteSharedOid = runRealGit(repo, ['rev-parse', 'HEAD'], gitEnv)

    await writeFile(path.join(repo, 'shared.txt'), 'local version\n')
    runRealGit(repo, ['add', 'shared.txt'], gitEnv)
    runRealGit(repo, ['commit', '-m', 'local shared'], gitEnv)
    const localSharedOid = runRealGit(repo, ['rev-parse', 'HEAD'], gitEnv)
    expect(localSharedOid).not.toBe(remoteSharedOid)

    // 2. Also create a local branch literally named `origin/shared` pointing at main to verify
    // parallel refs/heads vs refs/remotes resolution preserves local-first precedence.
    runRealGit(repo, ['checkout', 'main'], gitEnv)
    runRealGit(repo, ['branch', 'origin/shared', 'main'], gitEnv)
    const localLiteralOid = runRealGit(repo, ['rev-parse', 'refs/heads/origin/shared'], gitEnv)
    expect(localLiteralOid).not.toBe(remoteSharedOid)

    const runner = createExec(() => gitEnv, { platform: PLATFORM })
    try {
      const wtGit = createWorktreeGit({
        exec: runner.exec,
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
      })

      const shortRec = await wtGit.create({
        projectPath: repo,
        root: wtRoot,
        base: 'shared',
        template: 'yuyu/{slug}',
        text: 'both-short',
      })
      expect(shortRec.base).toBe('shared')
      expect(shortRec.baseOid).toBe(localSharedOid)

      const literalRec = await wtGit.create({
        projectPath: repo,
        root: wtRoot,
        base: 'origin/shared',
        template: 'yuyu/{slug}',
        text: 'both-literal',
      })
      expect(literalRec.base).toBe('origin/shared')
      expect(literalRec.baseOid).toBe(localLiteralOid)
    } finally {
      await runner.killAll()
    }
  })
})

describe('independent review regressions', () => {
  it('1. preserves a nested child branch and commit created by the parent post-checkout hook on branch collision', async () => {
    if (PLATFORM === 'win32') return
    const { root, repo: repoA, wtRoot, gitEnv } = await setupRealRepo('repo-a')
    const repoB = path.join(repoA, 'sub-b')
    await mkdir(repoB, { recursive: true })
    runRealGit(repoB, ['init', '-b', 'main'], gitEnv)
    await writeFile(path.join(repoB, 'b.txt'), 'b-base\n')
    runRealGit(repoB, ['add', 'b.txt'], gitEnv)
    runRealGit(repoB, ['commit', '-m', 'init b'], gitEnv)
    const bBaseOid = runRealGit(repoB, ['rev-parse', 'HEAD'], gitEnv)

    const markerFile = path.join(root, 'hook-oid.txt')
    const targetFile = path.join(root, 'hook-target.txt')
    const ranFlag = path.join(root, 'hook-ran.flag')
    const hookPath = path.join(repoA, '.git', 'hooks', 'post-checkout')
    await writeFile(
      hookPath,
      [
        '#!/bin/sh',
        'set -e',
        `if [ -f "${ranFlag}" ]; then exit 0; fi`,
        `touch "${ranFlag}"`,
        `target="$PWD/sub-b"`,
        `printf '%s\n' "$target" > "${targetFile}"`,
        `git -C "${repoB}" worktree add -b topic/review -- "$target" "${bBaseOid}"`,
        `printf 'hook-prep\n' > "$target/hook-prep.txt"`,
        `git -C "$target" add hook-prep.txt`,
        `git -C "$target" -c user.name=Hook -c user.email=hook@example.test commit -m "hook prep"`,
        `git -C "$target" rev-parse HEAD > "${markerFile}"`,
      ].join('\n') + '\n',
    )
    await chmod(hookPath, 0o755)

    const runner = createExec(() => gitEnv, { platform: PLATFORM })
    try {
      const wtGit = createWorktreeGit({
        exec: runner.exec,
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
        checkoutWorkers: 4,
      })

      // Because the nested child worktree inside the container has a private hook commit,
      // rollbackAdd refuses to delete the parent directory and preserves both branch and files.
      await expect(
        wtGit.create({
          projectPath: root,
          projectRoot: root,
          projectRepositories: [repoA, repoB],
          root: wtRoot,
          branch: 'topic/review',
          template: 'yuyu/{slug}',
          text: 'nested hook collision',
        }),
      ).rejects.toMatchObject({ code: 'conflict' })

      const hookOid = (await readFile(markerFile, 'utf8')).trim()
      const hookTarget = (await readFile(targetFile, 'utf8')).trim()
      expect(hookOid).not.toBe(bBaseOid)
      expect(runRealGit(repoB, ['rev-parse', '--verify', 'refs/heads/topic/review'], gitEnv)).toBe(
        hookOid,
      )
      expect(await readFile(path.join(hookTarget, 'hook-prep.txt'), 'utf8')).toBe('hook-prep\n')

      // When a parent hook creates a standalone child branch without a dirty nested checkout,
      // re-reading pre-add state on the child layer preserves that branch and retries as -2.
      const ranStandalone = path.join(root, 'hook-standalone.flag')
      await writeFile(
        hookPath,
        [
          '#!/bin/sh',
          'set -e',
          `if [ -f "${ranStandalone}" ]; then exit 0; fi`,
          `touch "${ranStandalone}"`,
          `git -C "${repoB}" branch topic/nested-branch "${hookOid}"`,
        ].join('\n') + '\n',
      )
      await chmod(hookPath, 0o755)

      const record = await wtGit.create({
        projectPath: root,
        projectRoot: root,
        projectRepositories: [repoA, repoB],
        root: wtRoot,
        branch: 'topic/nested-branch',
        template: 'yuyu/{slug}',
        text: 'nested standalone collision',
      })
      expect(record.branch).toBe('topic/nested-branch-2')
      const nestedBranchOid = runRealGit(
        repoB,
        ['rev-parse', '--verify', 'refs/heads/topic/nested-branch'],
        gitEnv,
      )
      expect(nestedBranchOid).toBe(hookOid)
    } finally {
      await runner.killAll()
    }
  })

  it('2. resolves mutable base refs freshly after probing so commits made during another repo probe are checked out', async () => {
    const { root, repo: repoA, wtRoot, gitEnv, mainOid: aOldOid } = await setupRealRepo('repo-a')
    const repoB = path.join(root, 'repo-b')
    await mkdir(repoB, { recursive: true })
    runRealGit(repoB, ['init', '-b', 'main'], gitEnv)
    await writeFile(path.join(repoB, 'b.txt'), 'b1\n')
    runRealGit(repoB, ['add', 'b.txt'], gitEnv)
    runRealGit(repoB, ['commit', '-m', 'init b'], gitEnv)

    let aProbedResolve!: () => void
    const aProbed = new Promise<void>((resolve) => {
      aProbedResolve = resolve
    })
    let aCommitted = false
    let aNewOid = ''

    const runner = createExec(() => gitEnv, { platform: PLATFORM })
    const wrappedExec: Exec = async (file, args, options) => {
      if (
        options.cwd === repoB &&
        args[0] === 'rev-parse' &&
        args.includes('--is-inside-work-tree') &&
        !aCommitted
      ) {
        await aProbed
        aCommitted = true
        await writeFile(path.join(repoA, 'fresh.txt'), 'fresh-from-a2\n')
        runRealGit(repoA, ['add', 'fresh.txt'], gitEnv)
        runRealGit(repoA, ['commit', '-m', 'commit during probe'], gitEnv)
        aNewOid = runRealGit(repoA, ['rev-parse', 'HEAD'], gitEnv)
      }
      const res = await runner.exec(file, args, options)
      if (options.cwd === repoA && args[0] === 'rev-parse' && args.includes('--verify')) {
        aProbedResolve()
      }
      return res
    }

    try {
      const wtGit = createWorktreeGit({
        exec: wrappedExec,
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
        checkoutWorkers: 4,
      })

      const record = await wtGit.create({
        projectPath: root,
        projectRoot: root,
        projectRepositories: [repoA, repoB],
        root: wtRoot,
        template: 'yuyu/{slug}',
        text: 'fresh base after probe',
      })

      expect(aNewOid).not.toBe('')
      expect(aNewOid).not.toBe(aOldOid)
      const wtA = record.repositories!.find((r) => r.repo === repoA)!
      expect(wtA.baseOid).toBe(aNewOid)
      expect(runRealGit(wtA.path, ['rev-parse', 'HEAD'], gitEnv)).toBe(aNewOid)
      expect(await readFile(path.join(wtA.path, 'fresh.txt'), 'utf8')).toBe('fresh-from-a2\n')
    } finally {
      await runner.killAll()
    }
  })

  it('3a. fails with the original error and creates zero worktrees when a repository disappears during explicit base lookup', async () => {
    const { root, repo: repoA, wtRoot, gitEnv } = await setupRealRepo('repo-a')
    runRealGit(repoA, ['branch', 'release/stable'], gitEnv)
    const repoB = path.join(root, 'repo-b')
    await mkdir(repoB, { recursive: true })
    runRealGit(repoB, ['init', '-b', 'main'], gitEnv)
    await writeFile(path.join(repoB, 'b.txt'), 'b1\n')
    runRealGit(repoB, ['add', 'b.txt'], gitEnv)
    runRealGit(repoB, ['commit', '-m', 'init b'], gitEnv)
    runRealGit(repoB, ['branch', 'release/stable'], gitEnv)

    const movedB = path.join(root, 'repo-b-gone')
    let moved = false
    let addCount = 0

    const runner = createExec(() => gitEnv, { platform: PLATFORM })
    const wrappedExec: Exec = async (file, args, options) => {
      if (args.includes('worktree') && args.includes('add')) addCount += 1
      if (
        options.cwd === repoB &&
        args[0] === 'rev-parse' &&
        args.includes('--verify') &&
        (args[args.length - 1] ?? '').includes('release/stable') &&
        !moved
      ) {
        moved = true
        await rename(repoB, movedB)
      }
      return runner.exec(file, args, options)
    }

    try {
      const wtGit = createWorktreeGit({
        exec: wrappedExec,
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
        checkoutWorkers: 4,
      })

      await expect(
        wtGit.create({
          projectPath: root,
          projectRoot: root,
          projectRepositories: [repoA, repoB],
          root: wtRoot,
          base: 'release/stable',
          template: 'yuyu/{slug}',
          text: 'vanished repo',
        }),
      ).rejects.toThrow()
      expect(addCount).toBe(0)
    } finally {
      await runner.killAll()
    }
  })

  it('3b. fails on a first-attempt-only explicit base timeout for a selected repo, without blocking unselected repos', async () => {
    const { root, repo: repoA, wtRoot, gitEnv } = await setupRealRepo('repo-a')
    runRealGit(repoA, ['branch', 'release/stable'], gitEnv)
    const repoB = path.join(root, 'repo-b')
    await mkdir(repoB, { recursive: true })
    runRealGit(repoB, ['init', '-b', 'main'], gitEnv)
    await writeFile(path.join(repoB, 'b.txt'), 'b1\n')
    runRealGit(repoB, ['add', 'b.txt'], gitEnv)
    runRealGit(repoB, ['commit', '-m', 'init b'], gitEnv)
    runRealGit(repoB, ['branch', 'release/stable'], gitEnv)

    let bVerifyAttempts = 0
    let addCount = 0

    const runner = createExec(() => gitEnv, { platform: PLATFORM })
    const wrappedExec: Exec = async (file, args, options) => {
      if (args.includes('worktree') && args.includes('add')) addCount += 1
      if (
        options.cwd === repoB &&
        args[0] === 'rev-parse' &&
        args.includes('--verify') &&
        args[args.length - 1] === 'refs/heads/release/stable^{commit}'
      ) {
        bVerifyAttempts += 1
        if (bVerifyAttempts === 1) {
          return {
            code: null,
            stdout: '',
            stderr: '',
            failure: 'timeout',
            message: 'timed out after 10000 ms',
          }
        }
      }
      return runner.exec(file, args, options)
    }

    try {
      const wtGit = createWorktreeGit({
        exec: wrappedExec,
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
        checkoutWorkers: 4,
      })

      // When both A and B are selected, first-attempt timeout on B fails the whole create with 0 adds.
      await expect(
        wtGit.create({
          projectPath: root,
          projectRoot: root,
          projectRepositories: [repoA, repoB],
          root: wtRoot,
          base: 'release/stable',
          template: 'yuyu/{slug}',
          text: 'first-timeout-selected',
        }),
      ).rejects.toThrow('git rev-parse: timed out')
      expect(addCount).toBe(0)

      // When only A is selected via defaultRepositories, a probe failure on unselected B does not block A.
      bVerifyAttempts = 0
      const recA = await wtGit.create({
        projectPath: root,
        projectRoot: root,
        projectRepositories: [repoA, repoB],
        defaultRepositories: [repoA],
        root: wtRoot,
        base: 'release/stable',
        template: 'yuyu/{slug}',
        text: 'first-timeout-unselected',
      })
      expect(recA.repositories).toHaveLength(1)
      expect(recA.repositories![0]!.repo).toBe(repoA)
    } finally {
      await runner.killAll()
    }
  })

  it('4. retries an unreadable worktree list so post-checkout rollback cleans up, and fails before touching disk if still unreadable', async () => {
    if (PLATFORM === 'win32') return
    const { root, repo, wtRoot, gitEnv } = await setupRealRepo()

    const hookPath = path.join(repo, '.git', 'hooks', 'post-checkout')
    await writeFile(hookPath, '#!/bin/sh\nexit 1\n')
    await chmod(hookPath, 0o755)

    let listCalls = 0
    const runner = createExec(() => gitEnv, { platform: PLATFORM })
    const transientExec: Exec = async (file, args, options) => {
      if (args[0] === 'worktree' && args[1] === 'list') {
        listCalls += 1
        if (listCalls === 1) {
          return {
            code: null,
            stdout: '',
            stderr: '',
            failure: 'timeout',
            message: 'timed out after 10000 ms',
          }
        }
      }
      return runner.exec(file, args, options)
    }

    try {
      const wtGit = createWorktreeGit({
        exec: transientExec,
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
        checkoutWorkers: 4,
      })

      await expect(
        wtGit.create({
          projectPath: repo,
          root: wtRoot,
          base: 'main',
          branch: 'topic/review',
          template: 'yuyu/{slug}',
          text: 'list retry',
        }),
      ).rejects.toThrow()

      // Hook failure must have rolled back cleanly so removing the hook lets us reuse `topic/review`.
      await rm(hookPath, { force: true })
      const clean = await wtGit.create({
        projectPath: repo,
        root: wtRoot,
        base: 'main',
        branch: 'topic/review',
        template: 'yuyu/{slug}',
        text: 'list retry',
      })
      expect(clean.branch).toBe('topic/review')

      // Persistent worktree list failure must abort before calling `git worktree add`.
      let persistentAdds = 0
      const brokenExec: Exec = async (file, args, options) => {
        if (args.includes('worktree') && args.includes('add')) persistentAdds += 1
        if (args[0] === 'worktree' && args[1] === 'list') {
          return {
            code: null,
            stdout: '',
            stderr: '',
            failure: 'timeout',
            message: 'timed out after 10000 ms',
          }
        }
        return runner.exec(file, args, options)
      }
      const brokenGit = createWorktreeGit({
        exec: brokenExec,
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
        checkoutWorkers: 4,
      })
      await expect(
        brokenGit.create({
          projectPath: repo,
          root: wtRoot,
          base: 'main',
          template: 'yuyu/{slug}',
          text: 'persistent list failure',
        }),
      ).rejects.toThrow('git worktree list: timed out')
      expect(persistentAdds).toBe(0)
    } finally {
      await runner.killAll()
    }
  })

  it('5. caps total concurrent pre-check git commands to at most 4 across 4 repositories', async () => {
    const {
      root,
      repo: repo1,
      commonGitDir: c1,
      wtAdminDir: a1,
      wtRoot,
    } = await setupFakeRepo('r1')
    const extras = await Promise.all(
      ['r2', 'r3', 'r4'].map(async (name) => {
        const repo = path.join(root, name)
        const commonGitDir = path.join(repo, '.git')
        const wtAdminDir = path.join(commonGitDir, 'worktrees')
        await mkdir(wtAdminDir, { recursive: true })
        return { repo, commonGitDir, wtAdminDir }
      }),
    )
    const allRepos = [{ repo: repo1, commonGitDir: c1, wtAdminDir: a1 }, ...extras]
    const fakes = new Map(allRepos.map((item) => [item.repo, createFakeGitExec(item)]))

    let activePre = 0
    let maxActivePre = 0
    const exec: Exec = async (file, args, options) => {
      const isPre =
        args[0] === 'for-each-ref' ||
        (args[0] === 'worktree' && args[1] === 'list') ||
        args[0] === 'config'
      if (isPre) {
        activePre += 1
        maxActivePre = Math.max(maxActivePre, activePre)
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      try {
        const fake = fakes.get(options.cwd ?? repo1)!
        return await fake.exec(file, args, options)
      } finally {
        if (isPre) activePre -= 1
      }
    }

    const wtGit = createWorktreeGit({
      exec,
      platform: PLATFORM,
      homeDir: root,
      checkoutWorkers: 4,
    })

    const rec = await wtGit.create({
      projectPath: root,
      projectRoot: root,
      projectRepositories: allRepos.map((r) => r.repo),
      root: wtRoot,
      base: 'origin/dev',
      template: 'yuyu/{slug}',
      text: 'four repos cap',
    })

    expect(rec.repositories).toHaveLength(4)
    expect(maxActivePre).toBeLessThanOrEqual(4)
  })

  it('6. disables parallel checkout injection when any includeIf rule or GIT_CONFIG env var is present', async () => {
    const { root, repo, wtRoot, gitEnv } = await setupRealRepo()

    const inspectAddEnv = async (env: NodeJS.ProcessEnv, text: string) => {
      const addCalls: RecordedCall[] = []
      const runner = createExec(() => env, { platform: PLATFORM })
      const wrappedExec: Exec = async (file, args, options) => {
        if (args.includes('worktree') && args.includes('add')) {
          addCalls.push({ args: [...args], options })
        }
        return runner.exec(file, args, options)
      }
      const wtGit = createWorktreeGit({
        exec: wrappedExec,
        platform: PLATFORM,
        homeDir: root,
        env: () => env,
        checkoutWorkers: 6,
      })
      try {
        await wtGit.create({
          projectPath: repo,
          root: wtRoot,
          base: 'main',
          template: 'yuyu/{slug}',
          text,
        })
      } finally {
        await runner.killAll()
      }
      return addCalls[0]!.options.env
    }

    // 1. Env sets GIT_CONFIG (even pointing at an empty file): must not inject checkout.workers.
    const emptyCfg = path.join(root, 'empty-git-config')
    await writeFile(emptyCfg, '')
    expect(
      await inspectAddEnv({ ...gitEnv, GIT_CONFIG: emptyCfg }, 'with-git-config-env'),
    ).toBeUndefined()

    // 2. Repo config has an includeIf whose condition is currently FALSE on main: must not inject.
    const extraInc = path.join(root, 'topic.inc')
    await writeFile(extraInc, '[checkout]\n\tworkers = 1\n')
    runRealGit(repo, ['config', 'includeIf.onbranch:topic/.path', extraInc], gitEnv)
    expect(await inspectAddEnv(gitEnv, 'with-includeif-onbranch')).toBeUndefined()

    // 3. Global config has an includeIf gitdir rule: must not inject.
    runRealGit(repo, ['config', '--remove-section', 'includeIf.onbranch:topic/'], gitEnv)
    const globalWithInclude = path.join(root, 'global-includeif')
    await writeFile(
      globalWithInclude,
      `[includeIf "gitdir:**/.git/worktrees/**"]\n\tpath = ${extraInc.replace(/\\/g, '/')}\n`,
    )
    expect(
      await inspectAddEnv(
        { ...gitEnv, GIT_CONFIG_GLOBAL: globalWithInclude },
        'with-includeif-gitdir',
      ),
    ).toBeUndefined()
  })

  it('7. serializes worktree add when a single task-folder request selects two directories sharing the same Git common dir', async () => {
    const {
      root,
      repo: frontend,
      commonGitDir,
      wtAdminDir,
      wtRoot,
    } = await setupFakeRepo('frontend')
    const backend = path.join(root, 'backend')
    await mkdir(backend, { recursive: true })
    await writeFile(path.join(backend, '.git'), `gitdir: ${path.join(wtAdminDir, 'existing-wt')}\n`)

    const fakeFrontend = createFakeGitExec({ repo: frontend, commonGitDir, wtAdminDir })
    const fakeBackend = createFakeGitExec({ repo: backend, commonGitDir, wtAdminDir })

    let activeAdds = 0
    let maxActiveAdds = 0
    const exec: Exec = async (file, args, options) => {
      const isAdd = args.includes('worktree') && args.includes('add')
      if (isAdd) {
        activeAdds += 1
        maxActiveAdds = Math.max(maxActiveAdds, activeAdds)
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      try {
        const fake = options.cwd === backend ? fakeBackend : fakeFrontend
        return await fake.exec(file, args, options)
      } finally {
        if (isAdd) activeAdds -= 1
      }
    }

    const wtGit = createWorktreeGit({
      exec,
      platform: PLATFORM,
      homeDir: root,
      checkoutWorkers: 4,
    })

    // Both share the same commonGitDir; even if the second add fails with duplicate branch, they must never run concurrently.
    await wtGit
      .create({
        projectPath: root,
        projectRoot: root,
        projectRepositories: [frontend, backend],
        root: wtRoot,
        base: 'origin/dev',
        template: 'yuyu/{slug}',
        text: 'shared git dir',
      })
      .catch(() => {})

    expect(maxActiveAdds).toBe(1)
  })

  it('8. returns immediately when the local branch is found without waiting for a slow remote-tracking ref lookup', async () => {
    const { repo, commonGitDir, wtAdminDir, wtRoot } = await setupFakeRepo()
    const baseFake = createFakeGitExec({
      repo,
      commonGitDir,
      wtAdminDir,
      localBranches: ['main', 'dev'],
      remoteRefs: {},
    })

    let remoteStarted = false
    let remoteSettled = false
    let releaseRemote!: () => void
    const remoteGate = new Promise<void>((resolve) => {
      releaseRemote = resolve
    })
    let markDone!: () => void
    const remoteDone = new Promise<void>((resolve) => {
      markDone = resolve
    })

    const exec: Exec = async (file, args, options) => {
      if (
        args[0] === 'rev-parse' &&
        args.includes('--verify') &&
        args[args.length - 1] === 'refs/remotes/dev^{commit}'
      ) {
        remoteStarted = true
        await remoteGate
        remoteSettled = true
        markDone()
        return failResult(128, 'fatal: late remote error')
      }
      return baseFake.exec(file, args, options)
    }

    const wtGit = createWorktreeGit({
      exec,
      platform: PLATFORM,
      homeDir: path.dirname(repo),
      checkoutWorkers: 4,
    })

    try {
      const rec = await wtGit.create({
        projectPath: repo,
        root: wtRoot,
        base: 'dev',
        template: 'yuyu/{slug}',
        text: 'local fast return',
      })

      expect(rec.base).toBe('dev')
      expect(rec.baseOid).toBe(MAIN_OID)
      expect(remoteStarted).toBe(true)
      expect(remoteSettled).toBe(false)
    } finally {
      releaseRemote()
    }
    await remoteDone
  })
})

describe('0.2.17 candidate probing parity', () => {
  it('skips a repository that throws during candidate probing when selecting all repositories by default', async () => {
    const { root, repo: repoA, wtRoot, gitEnv } = await setupRealRepo('repo-a')
    const repoB = path.join(root, 'repo-b')
    await mkdir(repoB, { recursive: true })
    runRealGit(repoB, ['init', '-b', 'main'], gitEnv)
    await writeFile(path.join(repoB, 'b.txt'), 'b1\n')
    runRealGit(repoB, ['add', 'b.txt'], gitEnv)
    runRealGit(repoB, ['commit', '-m', 'init b'], gitEnv)

    const movedB = path.join(root, 'repo-b-moved')
    let moved = false
    const runner = createExec(() => gitEnv, { platform: PLATFORM })
    const wrappedExec: Exec = async (file, args, options) => {
      if (options.cwd === repoB && args[0] === 'rev-parse' && args.includes('--verify') && !moved) {
        moved = true
        await rename(repoB, movedB)
      }
      return runner.exec(file, args, options)
    }

    try {
      const wtGit = createWorktreeGit({
        exec: wrappedExec,
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
        checkoutWorkers: 4,
      })

      const record = await wtGit.create({
        projectPath: root,
        projectRoot: root,
        projectRepositories: [repoA, repoB],
        root: wtRoot,
        template: 'yuyu/{slug}',
        text: 'probe error skips repo',
      })

      expect(moved).toBe(true)
      expect(record.repositories!.map((entry) => entry.repo)).toEqual([repoA])
    } finally {
      await runner.killAll()
    }
  })

  it('excludes an unborn repository from candidates even when an explicit base ref exists on it', async () => {
    const { root, repo: repoA, wtRoot, gitEnv } = await setupRealRepo('repo-a')
    runRealGit(repoA, ['checkout', '-b', 'release/stable'], gitEnv)
    await writeFile(path.join(repoA, 'release.txt'), 'release\n')
    runRealGit(repoA, ['add', 'release.txt'], gitEnv)
    runRealGit(repoA, ['commit', '-m', 'release'], gitEnv)
    runRealGit(repoA, ['checkout', 'main'], gitEnv)

    const bare = path.join(root, 'origin.git')
    runRealGit(root, ['init', '--bare', bare], gitEnv)
    runRealGit(repoA, ['remote', 'add', 'origin', bare], gitEnv)
    runRealGit(repoA, ['push', 'origin', 'release/stable'], gitEnv)

    // repoB has an unborn HEAD (no local commits or default branches) and only the remote ref.
    const repoB = path.join(root, 'repo-b')
    await mkdir(repoB, { recursive: true })
    runRealGit(repoB, ['init', '-b', 'wip'], gitEnv)
    runRealGit(repoB, ['remote', 'add', 'origin', bare], gitEnv)
    runRealGit(repoB, ['fetch', 'origin'], gitEnv)

    const runner = createExec(() => gitEnv, { platform: PLATFORM })
    try {
      const wtGit = createWorktreeGit({
        exec: runner.exec,
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
        checkoutWorkers: 4,
      })

      const record = await wtGit.create({
        projectPath: root,
        projectRoot: root,
        projectRepositories: [repoA, repoB],
        root: wtRoot,
        base: 'origin/release/stable',
        template: 'yuyu/{slug}',
        text: 'unborn repo excluded',
      })

      expect(record.repositories!.map((entry) => entry.repo)).toEqual([repoA])
      expect(record.base).toBe('origin/release/stable')
    } finally {
      await runner.killAll()
    }
  })

  it('resolves explicit base only after candidate probing passes and throws the original error with zero adds if the repo disconnects in between', async () => {
    const { root, repo: repoA, wtRoot, gitEnv } = await setupRealRepo('repo-a')
    runRealGit(repoA, ['branch', 'release/stable'], gitEnv)
    const repoB = path.join(root, 'repo-b')
    await mkdir(repoB, { recursive: true })
    runRealGit(repoB, ['init', '-b', 'main'], gitEnv)
    await writeFile(path.join(repoB, 'b.txt'), 'b1\n')
    runRealGit(repoB, ['add', 'b.txt'], gitEnv)
    runRealGit(repoB, ['commit', '-m', 'init b'], gitEnv)
    runRealGit(repoB, ['branch', 'release/stable'], gitEnv)

    const movedB = path.join(root, 'repo-b-disconnected')
    let probeCurrentPassed = false
    let explicitSeenBeforeProbe = false
    let moved = false
    let addCount = 0

    const runner = createExec(() => gitEnv, { platform: PLATFORM })
    const wrappedExec: Exec = async (file, args, options) => {
      if (args.includes('worktree') && args.includes('add')) addCount += 1
      const rev =
        args[0] === 'rev-parse' && args.includes('--verify') ? (args[args.length - 1] ?? '') : ''
      if (options.cwd === repoB && rev.includes('release/stable') && !probeCurrentPassed) {
        explicitSeenBeforeProbe = true
      }
      const res = await runner.exec(file, args, options)
      if (
        options.cwd === repoB &&
        rev === 'refs/heads/main^{commit}' &&
        res.failure === null &&
        res.code === 0 &&
        !moved
      ) {
        probeCurrentPassed = true
        moved = true
        await rename(repoB, movedB)
      }
      return res
    }

    try {
      const wtGit = createWorktreeGit({
        exec: wrappedExec,
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
        checkoutWorkers: 4,
      })

      await expect(
        wtGit.create({
          projectPath: root,
          projectRoot: root,
          projectRepositories: [repoA, repoB],
          root: wtRoot,
          base: 'release/stable',
          template: 'yuyu/{slug}',
          text: 'disconnect after probe',
        }),
      ).rejects.toThrow('git rev-parse: working directory does not exist')
      expect(probeCurrentPassed).toBe(true)
      expect(explicitSeenBeforeProbe).toBe(false)
      expect(moved).toBe(true)
      expect(addCount).toBe(0)
    } finally {
      await runner.killAll()
    }
  })
})

describe('review round 2 regressions', () => {
  it('item 2: fails with zero adds if a repo disconnects right after explicit base returns missing (matching 0.2.17)', async () => {
    const { root, repo: repoA, wtRoot, gitEnv } = await setupRealRepo('repo-a')
    runRealGit(repoA, ['branch', 'release/stable'], gitEnv)
    const repoB = path.join(root, 'repo-b')
    await mkdir(repoB, { recursive: true })
    runRealGit(repoB, ['init', '-b', 'main'], gitEnv)
    await writeFile(path.join(repoB, 'b.txt'), 'b1\n')
    runRealGit(repoB, ['add', 'b.txt'], gitEnv)
    runRealGit(repoB, ['commit', '-m', 'init b'], gitEnv)

    const movedB = path.join(root, 'repo-b-fallback-gone')
    let moved = false
    let addCount = 0

    const runner = createExec(() => gitEnv, { platform: PLATFORM })
    const wrappedExec: Exec = async (file, args, options) => {
      if (args.includes('worktree') && args.includes('add')) addCount += 1
      const res = await runner.exec(file, args, options)
      const rev =
        args[0] === 'rev-parse' && args.includes('--verify') ? (args[args.length - 1] ?? '') : ''
      if (
        options.cwd === repoB &&
        rev === 'release/stable^{commit}' &&
        res.failure === null &&
        res.code === 1 &&
        !moved
      ) {
        moved = true
        await rename(repoB, movedB)
      }
      return res
    }

    try {
      const wtGit = createWorktreeGit({
        exec: wrappedExec,
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
        checkoutWorkers: 4,
      })

      await expect(
        wtGit.create({
          projectPath: root,
          projectRoot: root,
          projectRepositories: [repoA, repoB],
          root: wtRoot,
          base: 'release/stable',
          template: 'yuyu/{slug}',
          text: 'fallback disconnect',
        }),
      ).rejects.toThrow()
      expect(moved).toBe(true)
      expect(addCount).toBe(0)
    } finally {
      await runner.killAll()
    }
  })

  it('item 4a: cleans up and fails instead of leaving duplicate worktrees when post-checkout fails with another branch collision', async () => {
    if (PLATFORM === 'win32') return
    const { root, repo: repoSingle, wtRoot: singleWtRoot, gitEnv } = await setupRealRepo('single')

    const onceFlagSingle = path.join(root, 'hook-single.flag')
    const hookSingle = path.join(repoSingle, '.git', 'hooks', 'post-checkout')
    await writeFile(
      hookSingle,
      [
        '#!/bin/sh',
        `if [ ! -f "${onceFlagSingle}" ]; then`,
        `  touch "${onceFlagSingle}"`,
        '  git branch main',
        '  exit $?',
        'fi',
        'exit 0',
      ].join('\n') + '\n',
    )
    await chmod(hookSingle, 0o755)

    const runner = createExec(() => gitEnv, { platform: PLATFORM })
    try {
      const wtGit = createWorktreeGit({
        exec: runner.exec,
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
        checkoutWorkers: 4,
      })

      // Single repo: first attempt fails in hook (`git branch main`), must roll back and reject.
      await expect(
        wtGit.create({
          projectPath: repoSingle,
          root: singleWtRoot,
          base: 'main',
          branch: 'topic/review',
          template: 'yuyu/{slug}',
          text: 'hook other branch',
        }),
      ).rejects.toMatchObject({ code: 'git_error' })
      expect(runRealGit(repoSingle, ['branch', '--list', 'topic/review'], gitEnv)).toBe('')
      expect(
        runRealGit(repoSingle, ['worktree', 'list', '--porcelain'], gitEnv)
          .split('\n')
          .filter((line) => line.startsWith('worktree ')),
      ).toHaveLength(1)
      expect(await readdir(singleWtRoot)).toEqual([])

      // Second attempt (hook exits 0): reuses `topic/review` with only 2 total worktree entries.
      const singleRec = await wtGit.create({
        projectPath: repoSingle,
        root: singleWtRoot,
        base: 'main',
        branch: 'topic/review',
        template: 'yuyu/{slug}',
        text: 'hook other branch',
      })
      expect(singleRec.branch).toBe('topic/review')
      expect(
        runRealGit(repoSingle, ['worktree', 'list', '--porcelain'], gitEnv)
          .split('\n')
          .filter((line) => line.startsWith('worktree ')),
      ).toHaveLength(2)

      // Multi-repo A+B where only B has the one-shot hook.
      const ws = path.join(root, 'multi-ws')
      const repoA = path.join(ws, 'repo-a')
      const repoB = path.join(ws, 'repo-b')
      const multiWtRoot = path.join(root, 'multi-wt')
      await mkdir(repoA, { recursive: true })
      await mkdir(repoB, { recursive: true })
      await mkdir(multiWtRoot, { recursive: true })
      for (const r of [repoA, repoB]) {
        runRealGit(r, ['init', '-b', 'main'], gitEnv)
        await writeFile(path.join(r, 'f.txt'), 'init\n')
        runRealGit(r, ['add', 'f.txt'], gitEnv)
        runRealGit(r, ['commit', '-m', 'init'], gitEnv)
      }
      const onceFlagMulti = path.join(root, 'hook-multi.flag')
      const hookB = path.join(repoB, '.git', 'hooks', 'post-checkout')
      await writeFile(
        hookB,
        [
          '#!/bin/sh',
          `if [ ! -f "${onceFlagMulti}" ]; then`,
          `  touch "${onceFlagMulti}"`,
          '  git branch main',
          '  exit $?',
          'fi',
          'exit 0',
        ].join('\n') + '\n',
      )
      await chmod(hookB, 0o755)

      await expect(
        wtGit.create({
          projectPath: ws,
          projectRoot: ws,
          projectRepositories: [repoA, repoB],
          root: multiWtRoot,
          base: 'main',
          branch: 'topic/review',
          template: 'yuyu/{slug}',
          text: 'multi hook other branch',
        }),
      ).rejects.toMatchObject({ code: 'git_error' })
      for (const r of [repoA, repoB]) {
        expect(runRealGit(r, ['branch', '--list', 'topic/review'], gitEnv)).toBe('')
        expect(
          runRealGit(r, ['worktree', 'list', '--porcelain'], gitEnv)
            .split('\n')
            .filter((line) => line.startsWith('worktree ')),
        ).toHaveLength(1)
      }
      expect(await readdir(multiWtRoot)).toEqual([])

      const multiRec = await wtGit.create({
        projectPath: ws,
        projectRoot: ws,
        projectRepositories: [repoA, repoB],
        root: multiWtRoot,
        base: 'main',
        branch: 'topic/review',
        template: 'yuyu/{slug}',
        text: 'multi hook other branch',
      })
      expect(multiRec.branch).toBe('topic/review')
      expect(await readdir(multiWtRoot)).toHaveLength(1)
      for (const r of [repoA, repoB]) {
        expect(
          runRealGit(r, ['worktree', 'list', '--porcelain'], gitEnv)
            .split('\n')
            .filter((line) => line.startsWith('worktree ')),
        ).toHaveLength(2)
      }
    } finally {
      await runner.killAll()
    }
  })

  it('item 4b: cleans up when post-checkout fails by colliding with the newly created branch itself, while still preserving pre-existing external branches', async () => {
    if (PLATFORM === 'win32') return
    const { root, repo, wtRoot, gitEnv, mainOid } = await setupRealRepo('same-branch-hook')

    const hookPath = path.join(repo, '.git', 'hooks', 'post-checkout')
    await writeFile(hookPath, '#!/bin/sh\ngit branch topic/review\nexit $?\n')
    await chmod(hookPath, 0o755)

    const runner = createExec(() => gitEnv, { platform: PLATFORM })
    try {
      const wtGit = createWorktreeGit({
        exec: runner.exec,
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
        checkoutWorkers: 4,
      })

      await expect(
        wtGit.create({
          projectPath: repo,
          root: wtRoot,
          base: 'main',
          branch: 'topic/review',
          template: 'yuyu/{slug}',
          text: 'hook same branch',
        }),
      ).rejects.toMatchObject({ code: 'git_error' })
      expect(runRealGit(repo, ['branch', '--list', 'topic/review'], gitEnv)).toBe('')
      expect(
        runRealGit(repo, ['worktree', 'list', '--porcelain'], gitEnv)
          .split('\n')
          .filter((line) => line.startsWith('worktree ')),
      ).toHaveLength(1)
      expect(await readdir(wtRoot)).toEqual([])

      // Remove failing hook and verify a true external pre-add collision at the target path is still preserved.
      await rm(hookPath, { force: true })
      let raced = false
      let externalOid = ''
      const racingGit = createWorktreeGit({
        exec: async (file, args, options) => {
          if (!raced && args.includes('worktree') && args.includes('add')) {
            raced = true
            const sepIdx = args.indexOf('--')
            const targetFolder = args[sepIdx + 1]!
            runRealGit(
              repo,
              ['worktree', 'add', '-b', 'topic/review', '--', targetFolder, mainOid],
              gitEnv,
            )
            await writeFile(path.join(targetFolder, 'ext.txt'), 'external\n')
            runRealGit(targetFolder, ['add', 'ext.txt'], gitEnv)
            runRealGit(targetFolder, ['commit', '-m', 'external commit'], gitEnv)
            externalOid = runRealGit(targetFolder, ['rev-parse', 'HEAD'], gitEnv)
          }
          return runner.exec(file, args, options)
        },
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
        checkoutWorkers: 4,
      })

      const rec = await racingGit.create({
        projectPath: repo,
        root: wtRoot,
        base: 'main',
        branch: 'topic/review',
        template: 'yuyu/{slug}',
        text: 'external race',
      })
      expect(rec.branch).toBe('topic/review-2')
      expect(externalOid).not.toBe('')
      expect(runRealGit(repo, ['rev-parse', '--verify', 'refs/heads/topic/review'], gitEnv)).toBe(
        externalOid,
      )
    } finally {
      await runner.killAll()
    }
  })

  it('item 5: reuses turn common-dir keys without a second query after claiming the container, leaving no empty folder on timeout', async () => {
    const { root, repo: repoA, wtRoot, gitEnv } = await setupRealRepo('repo-a')
    const repoB = path.join(root, 'repo-b')
    await mkdir(repoB, { recursive: true })
    runRealGit(repoB, ['init', '-b', 'main'], gitEnv)
    await writeFile(path.join(repoB, 'b.txt'), 'b1\n')
    runRealGit(repoB, ['add', 'b.txt'], gitEnv)
    runRealGit(repoB, ['commit', '-m', 'init b'], gitEnv)

    const runner = createExec(() => gitEnv, { platform: PLATFORM })
    try {
      // 1. Timeout on a hypothetical 2nd `--git-common-dir` for A must never fire because A is queried once.
      let commonDirCallsA = 0
      const wtGitSecondFault = createWorktreeGit({
        exec: async (file, args, options) => {
          if (
            options.cwd === repoA &&
            args[0] === 'rev-parse' &&
            args.includes('--git-common-dir')
          ) {
            commonDirCallsA += 1
            if (commonDirCallsA === 2) {
              return {
                code: null,
                stdout: '',
                stderr: '',
                failure: 'timeout',
                message: 'timed out after 10000 ms',
              }
            }
          }
          return runner.exec(file, args, options)
        },
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
        checkoutWorkers: 4,
      })

      const rec = await wtGitSecondFault.create({
        projectPath: root,
        projectRoot: root,
        projectRepositories: [repoA, repoB],
        root: wtRoot,
        base: 'main',
        branch: 'topic/review',
        template: 'yuyu/{slug}',
        text: 'common dir reuse',
      })
      expect(rec.branch).toBe('topic/review')
      expect(commonDirCallsA).toBe(1)
      expect(await readdir(wtRoot)).toHaveLength(1)

      // 2. Timeout on the 1st `--git-common-dir` happens before claiming the container, leaving no empty dir.
      const wtRoot2 = path.join(root, 'wt-first-timeout')
      await mkdir(wtRoot2, { recursive: true })
      let firstTimeoutFired = false
      const wtGitFirstFault = createWorktreeGit({
        exec: async (file, args, options) => {
          if (
            !firstTimeoutFired &&
            options.cwd === repoA &&
            args[0] === 'rev-parse' &&
            args.includes('--git-common-dir')
          ) {
            firstTimeoutFired = true
            return {
              code: null,
              stdout: '',
              stderr: '',
              failure: 'timeout',
              message: 'timed out after 10000 ms',
            }
          }
          return runner.exec(file, args, options)
        },
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
        checkoutWorkers: 4,
      })

      await expect(
        wtGitFirstFault.create({
          projectPath: root,
          projectRoot: root,
          projectRepositories: [repoA, repoB],
          root: wtRoot2,
          base: 'main',
          branch: 'topic/fresh',
          template: 'yuyu/{slug}',
          text: 'first timeout clean',
        }),
      ).rejects.toThrow('git rev-parse: timed out')
      expect(await readdir(wtRoot2)).toEqual([])

      const rec2 = await wtGitFirstFault.create({
        projectPath: root,
        projectRoot: root,
        projectRepositories: [repoA, repoB],
        root: wtRoot2,
        base: 'main',
        branch: 'topic/fresh',
        template: 'yuyu/{slug}',
        text: 'first timeout clean',
      })
      expect(rec2.branch).toBe('topic/fresh')
    } finally {
      await runner.killAll()
    }
  })

  it('item 6: bounds slow ref lookups when creating four repositories with an explicit local base', async () => {
    const { root, repo: repoA, wtRoot, gitEnv } = await setupRealRepo('repo-a')
    runRealGit(repoA, ['branch', 'release/stable'], gitEnv)
    const repos = [repoA]
    for (const name of ['repo-b', 'repo-c', 'repo-d']) {
      const r = path.join(root, name)
      await mkdir(r, { recursive: true })
      runRealGit(r, ['init', '-b', 'main'], gitEnv)
      await writeFile(path.join(r, `${name}.txt`), `${name}\n`)
      runRealGit(r, ['add', '.'], gitEnv)
      runRealGit(r, ['commit', '-m', `init ${name}`], gitEnv)
      runRealGit(r, ['branch', 'release/stable'], gitEnv)
      repos.push(r)
    }

    const runner = createExec(() => gitEnv, { platform: PLATFORM })
    // Keep speculative remote lookups outstanding while local results let the next
    // repositories start. Without the gate this puts more than four refs in flight.
    const allRemotes = Promise.withResolvers<void>()
    const budgets: number[] = []
    let remotes = 0
    let active = 0
    let peak = 0
    const exec: Exec = async (file, args, options) => {
      const ref = args.at(-1)
      const remote = ref === 'refs/remotes/release/stable^{commit}'
      if (!remote && ref !== 'refs/heads/release/stable^{commit}') {
        return runner.exec(file, args, options)
      }
      budgets.push(options.timeoutMs)
      peak = Math.max(peak, ++active)
      try {
        const result = await runner.exec(file, args, options)
        if (remote) {
          if (++remotes === repos.length) allRemotes.resolve()
          await allRemotes.promise
        }
        return result
      } finally {
        active -= 1
      }
    }
    try {
      const wtGit = createWorktreeGit({
        exec,
        platform: PLATFORM,
        homeDir: root,
        env: () => gitEnv,
        checkoutWorkers: 4,
      })

      const record = await wtGit.create({
        projectPath: root,
        projectRoot: root,
        projectRepositories: repos,
        root: wtRoot,
        base: 'release/stable',
        template: 'yuyu/{slug}',
        text: 'slow four repos',
      })

      expect(budgets).toHaveLength(8)
      expect(Math.min(...budgets)).toBeGreaterThan(5_850)
      expect(peak).toBe(4)
      expect(record.repositories).toHaveLength(4)
      for (const entry of record.repositories!) {
        expect(entry.base).toBe('release/stable')
      }
    } finally {
      allRemotes.resolve()
      await runner.killAll()
    }
  })
})
