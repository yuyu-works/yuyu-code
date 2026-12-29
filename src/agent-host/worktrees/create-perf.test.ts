import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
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

    if (argv[0] === 'config' && argv[1] === '--get' && argv[2] === 'checkout.workers') {
      if (options.configuredWorkers != null) return okResult(`${options.configuredWorkers}\n`)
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
    expect(addCall!.args[0]).toBe('worktree')
    expect(addCall!.options.env?.GIT_CONFIG_COUNT).toBe('1')
    expect(addCall!.options.env?.GIT_CONFIG_KEY_0).toBe('checkout.workers')
    expect(addCall!.options.env?.GIT_CONFIG_VALUE_0).toBe('6')
  })

  it('skips redundant current-branch probing and duplicate pre-add queries in task-folder create with explicit base', async () => {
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
    expect(calls.filter((c) => c.args[0] === 'symbolic-ref')).toHaveLength(0)
    expect(calls.filter((c) => c.args[0] === 'for-each-ref')).toHaveLength(1)
    expect(calls.filter((c) => c.args[0] === 'worktree' && c.args[1] === 'list')).toHaveLength(1)
    expect(preCheckBarrier.maxConcurrent).toBe(2)

    const addCall = calls.find((c) => c.args.includes('worktree') && c.args.includes('add'))
    expect(addCall?.options.env?.GIT_CONFIG_KEY_0).toBe('checkout.workers')
    expect(addCall?.options.env?.GIT_CONFIG_VALUE_0).toBe('4')
  })

  it('reuses probed default base in task-folder create and omits checkout.workers when workers <= 1', async () => {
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
    expect(calls.filter((c) => c.args[0] === 'symbolic-ref')).toHaveLength(1)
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
    ).rejects.toThrow('timed out reading explicit base')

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
          return {
            code: null,
            stdout: '',
            stderr: '',
            failure: 'timeout',
            message: 'remote ref lookup timed out',
          }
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
    ).rejects.toThrow('remote ref lookup timed out')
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
