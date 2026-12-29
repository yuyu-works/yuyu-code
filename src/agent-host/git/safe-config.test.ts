import { execFileSync, type ChildProcess } from 'node:child_process'
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { devNull, tmpdir } from 'node:os'
import path from 'node:path'
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
import { afterEach, describe, expect, it } from 'vitest'
=======
import { afterEach, describe, expect, it } from 'vitest'
import { commitAndPushAutoFix, type PreparedAutoFixWorkspace } from '../autofix/git-ops'
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
import { blobSide } from './details'
import { createExec } from './exec'
import { commitFiles, discardFiles } from './operations'
import {
  allowsRepoFilters,
  appendGitConfig,
  clearSafeGitConfigCache,
  hardenGitExec,
  parseGitInvocation,
  withSafeDiffArgs,
} from './safe-config'
import { stashPop, stashPush } from './stash'
import { createRepoCache, readStatus } from './status'

const CLEAN_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: devNull,
}

function gitSync(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    env: CLEAN_ENV,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  clearSafeGitConfigCache()
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!
    await fn()
  }
})

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function readMarker(markerPath: string): Promise<string> {
  return (await readFile(markerPath, 'utf8').catch(() => '')).trim()
}

describe('safe-config unit helpers', () => {
  it('appends GIT_CONFIG_COUNT entries without clobbering existing ones (e.g. Windows core.longpaths)', () => {
    const base: NodeJS.ProcessEnv = {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.longpaths',
      GIT_CONFIG_VALUE_0: 'true',
    }
    const merged = appendGitConfig(base, [
      ['core.fsmonitor', 'false'],
      ['filter.demo.clean', ''],
    ])
    expect(merged.GIT_CONFIG_COUNT).toBe('3')
    expect(merged.GIT_CONFIG_KEY_0).toBe('core.longpaths')
    expect(merged.GIT_CONFIG_VALUE_0).toBe('true')
    expect(merged.GIT_CONFIG_KEY_1).toBe('core.fsmonitor')
    expect(merged.GIT_CONFIG_VALUE_1).toBe('false')
    expect(merged.GIT_CONFIG_KEY_2).toBe('filter.demo.clean')
    expect(merged.GIT_CONFIG_VALUE_2).toBe('')
  })

  it('injects safe diff/textconv flags without duplicating them', () => {
    const d1 = ['diff', '--shortstat', '--no-ext-diff', 'HEAD', '--']
    expect(withSafeDiffArgs(d1, parseGitInvocation(d1, undefined))).toEqual([
      'diff',
      '--no-textconv',
      '--shortstat',
      '--no-ext-diff',
      'HEAD',
      '--',
    ])

    const d2 = ['diff', '--no-index', '--', '/dev/null', 'file.txt']
    expect(withSafeDiffArgs(d2, parseGitInvocation(d2, undefined))).toEqual([
      'diff',
      '--no-index',
      '--no-ext-diff',
      '--no-textconv',
      '--',
      '/dev/null',
      'file.txt',
    ])

    const s1 = ['stash', 'show', '-p', 'stash@{0}']
    expect(withSafeDiffArgs(s1, parseGitInvocation(s1, undefined))).toEqual([
      'stash',
      'show',
      '--no-ext-diff',
      '--no-textconv',
      '-p',
      'stash@{0}',
    ])

    const b1 = ['blame', 'a.txt']
    expect(withSafeDiffArgs(b1, parseGitInvocation(b1, undefined))).toEqual([
      'blame',
      '--no-textconv',
      'a.txt',
    ])

    const st = ['status', '--porcelain=v2']
    expect(withSafeDiffArgs(st, parseGitInvocation(st, undefined))).toBe(st)
  })
})

describe('createExec neutralizes repository-local git config execution', () => {
  it('runs no fsmonitor, diff, textconv, or gpg program during readStatus, diff, show, log -S, blame, or cat-file --filters', async () => {
    const dir = await makeTempDir('yuyu-git-')
    const repo = path.join(dir, 'repo')
    const marker = path.join(dir, 'marker.txt')
    await mkdir(repo, { recursive: true })

    gitSync(repo, 'init', '-q', '-b', 'main')
    await writeFile(path.join(repo, 'a.txt'), 'hello\n')
    await writeFile(path.join(repo, '.gitattributes'), '*.txt diff=My.Diff\n')
    gitSync(repo, 'add', 'a.txt', '.gitattributes')
    gitSync(
      repo,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid',
      'commit',
      '-q',
      '-m',
      'init',
    )

    const m = JSON.stringify(marker)
    await writeFile(
      path.join(repo, '.git', 'hooks', 'post-index-change'),
      `#!/bin/sh\necho hook >> ${m}\n`,
      { mode: 0o755 },
    )
    gitSync(repo, 'config', 'core.hooksPath', '.git/hooks')
    gitSync(repo, 'config', 'core.fsmonitor', `echo fsmonitor >> ${m} && false`)
    gitSync(repo, 'config', 'diff.My.Diff.command', `echo diff >> ${m}`)
    gitSync(repo, 'config', 'diff.My.Diff.textconv', `echo textconv >> ${m} && cat`)
    gitSync(repo, 'config', 'diff.external', `echo external >> ${m}`)
    gitSync(repo, 'config', 'log.showSignature', 'true')
    gitSync(repo, 'config', 'gpg.program', `node -e "require('fs').appendFileSync(${m}, 'gpg\\n')"`)

    await writeFile(path.join(repo, 'a.txt'), 'hello\nchanged\n')

    const runner = createExec(() => CLEAN_ENV)
    cleanups.push(() => runner.killAll())

    // 1. Automatic project status refresh (status + diff --shortstat + config + for-each-ref + log)
    const statusRead = await readStatus({
      projectPath: repo,
      exec: runner.exec,
      cache: createRepoCache(),
      now: () => 1_700_000_000_000,
    })
    expect(statusRead.status.repo).not.toBeNull()
    expect(statusRead.status.head.branch).toBe('main')
    expect(statusRead.status.changes.unstaged).toBe(1)
    expect(statusRead.status.changes.insertions).toBe(1)

    // 2. Direct diff, show, log -S, blame, cat-file --filters, and `-C` without cwd
    const diffRes = await runner.exec('git', ['diff', 'HEAD', '--'], {
      cwd: repo,
      timeoutMs: 10_000,
    })
    expect(diffRes.code).toBe(0)
    expect(diffRes.stdout).toContain('+changed')

    const showRes = await runner.exec('git', ['show', 'HEAD', '--'], {
      cwd: repo,
      timeoutMs: 10_000,
    })
    expect(showRes.code).toBe(0)

    const logRes = await runner.exec('git', ['log', '-S', 'hello', '--format=%H'], {
      cwd: repo,
      timeoutMs: 10_000,
    })
    expect(logRes.code).toBe(0)
    expect(logRes.stdout.trim()).not.toBe('')

    const blameRes = await runner.exec('git', ['blame', 'a.txt'], {
      cwd: repo,
      timeoutMs: 10_000,
    })
    expect(blameRes.code).toBe(0)

    const side = await blobSide(runner.exec, repo, 'HEAD', 'a.txt', true)
    expect(side.bytes?.toString('utf8')).toBe('hello\n')

    const dashCRes = await runner.exec('git', ['-C', repo, 'status', '--porcelain=v2', '-z'], {
      timeoutMs: 10_000,
    })
    expect(dashCRes.code).toBe(0)

    expect(await readMarker(marker)).toBe('')
  })

  it('keeps git config --list clean and preserves pre-commit hooks on explicit git commit', async () => {
    const dir = await makeTempDir('yuyu-git-hooks-')
    const repo = path.join(dir, 'repo')
    await mkdir(repo, { recursive: true })

    gitSync(repo, 'init', '-q', '-b', 'main')
    await writeFile(path.join(repo, 'a.txt'), 'hello\n')
    gitSync(repo, 'add', 'a.txt')
    gitSync(
      repo,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid',
      'commit',
      '-q',
      '-m',
      'init',
    )

    const runner = createExec(() => CLEAN_ENV)
    cleanups.push(() => runner.killAll())

    // `git config --list` must not be polluted with injected filter.* or core.fsmonitor overrides
    const listed = await runner.exec('git', ['config', '--list', '-z'], {
      cwd: repo,
      timeoutMs: 10_000,
    })
    expect(listed.code).toBe(0)
    expect(listed.stdout).not.toContain('core.fsmonitor=false')

    // Explicit `git commit` still honors the repo's pre-commit hook (POSIX)
    if (process.platform !== 'win32') {
      const hook = path.join(repo, '.git', 'hooks', 'pre-commit')
      await writeFile(hook, '#!/bin/sh\necho pre-commit-ran >&2\nexit 1\n')
      await chmod(hook, 0o755)
      gitSync(repo, 'config', 'core.hooksPath', '.git/hooks')
      await writeFile(path.join(repo, 'a.txt'), 'changed\n')
      gitSync(repo, 'add', 'a.txt')

      const commitRes = await runner.exec(
        'git',
        ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-m', 'test'],
        { cwd: repo, timeoutMs: 10_000 },
      )
      expect(commitRes.code).not.toBe(0)
      expect(commitRes.stderr).toContain('pre-commit-ran')
    }
  })
})

<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
it.skipIf(process.platform === 'win32').each(['global', 'local'])(
  'uses %s signing, credentials, LFS and SSH settings for Git operations',
  async (scope) => {
    const cwd = await makeTempDir('yuyu-git-global-')
    const global = path.join(cwd, 'global')
    const runner = createExec(() => ({ ...CLEAN_ENV, GIT_CONFIG_GLOBAL: global }))
    cleanups.push(() => runner.killAll())
    const run = (args: string[], stdin?: string) =>
      runner.exec('git', args, { cwd, timeoutMs: 10000, stdin })
    gitSync(cwd, 'init', '-q', '-b', 'main')
    const signer = path.join(cwd, 'sign')
    await writeFile(
      signer,
      '#!/bin/sh\ncat >/dev/null\necho signed\necho "[GNUPG:] SIG_CREATED D" >&2\n',
      { mode: 0o755 },
    )
    const ssh = path.join(cwd, 'ssh')
    await writeFile(ssh, '#!/bin/sh\necho global-ssh >&2\nexit 1\n', { mode: 0o755 })
    for (const [key, value] of [
      ['gpg.program', signer],
      ['credential.helper', '!f() { echo username=sample; echo password=fixture; }; f'],
      ['filter.lfs.clean', 'tr a-z A-Z'],
      ['filter.lfs.smudge', 'tr A-Z a-z'],
      ['core.sshCommand', JSON.stringify(ssh)],
    ] as const) {
      gitSync(cwd, 'config', ...(scope === 'global' ? ['--file', global] : ['--local']), key, value)
    }
    await writeFile(path.join(cwd, '.gitattributes'), 'sample filter=lfs\n')
    await writeFile(path.join(cwd, 'sample'), 'hello')
    expect((await run(['add', 'sample'])).code).toBe(0)
    expect((await run(['show', ':sample'])).stdout).toBe('HELLO')
    expect((await run(['cat-file', '--filters', ':sample'])).stdout).toBe('hello')
    const commit = await run([
      '-c',
      'user.name=Test',
      '-c',
      'user.email=t@example.invalid',
      'commit',
      '-S',
      '-m',
      'sample',
    ])
    expect(commit.code, commit.stderr).toBe(0)
    expect(gitSync(cwd, 'cat-file', 'commit', 'HEAD')).toContain('gpgsig signed')
    const fill = await run(['credential', 'fill'], 'protocol=https\nhost=example.invalid\n\n')
    expect(fill.stdout).toContain('username=sample')
    expect(fill.stderr).toBe('')
    expect((await run(['ls-remote', 'ssh://example.invalid/test'])).stderr).toContain('global-ssh')
  },
)

describe('Git workbench configuration', () => {
  function repository(cwd: string) {
    gitSync(cwd, 'init', '-q', '-b', 'main')
    gitSync(cwd, 'config', 'user.name', 'Tester')
    gitSync(cwd, 'config', 'user.email', 'tester@example.invalid')
    const runner = createExec(() => CLEAN_ENV)
    cleanups.push(() => runner.killAll())
    return (args: string[], dir = cwd, env: NodeJS.ProcessEnv = {}) =>
      runner.exec('git', args, { cwd: dir, timeoutMs: 10000, env })
  }

  it.skipIf(process.platform === 'win32')(
    'preserves repository filters for add and status',
    async () => {
      const cwd = await makeTempDir('yuyu-filter-')
      const run = repository(cwd)
      gitSync(cwd, 'config', 'filter.sample.clean', 'tr a-z A-Z')
      gitSync(cwd, 'config', 'filter.sample.smudge', 'tr A-Z a-z')
      gitSync(cwd, 'config', 'filter.sample.required', 'true')
      await writeFile(path.join(cwd, '.gitattributes'), 'sample filter=sample\n')
      await writeFile(path.join(cwd, 'sample'), 'hello')
      expect((await run(['add', '.'])).code).toBe(0)
      expect(gitSync(cwd, 'show', ':sample')).toBe('HELLO')
      gitSync(cwd, 'commit', '-qm', 'sample')
      await rm(path.join(cwd, 'sample'))
      await writeFile(path.join(cwd, 'sample'), 'hello')
      const status = await run(['status', '--porcelain'])
      expect(status.code, status.stderr).toBe(0)
      expect(status.stdout).toBe('')
    },
  )

  it.each(['diff', 'checkout', 'worktree'])(
    'loads missing blobs for %s in a partial clone',
    async (operation) => {
      const dir = await makeTempDir('yuyu-partial-')
      const source = path.join(dir, 'source')
      const clone = path.join(dir, 'clone')
      await mkdir(source)
      const run = repository(source)
      gitSync(source, 'config', 'uploadpack.allowFilter', 'true')
      for (const value of ['one', 'two']) {
        await writeFile(path.join(source, 'sample'), value)
        gitSync(source, 'add', 'sample')
        gitSync(source, 'commit', '-qm', value)
      }
      gitSync(
        dir,
        'clone',
        '-q',
        '--filter=blob:none',
        '--no-checkout',
        pathToFileURL(source).href,
        clone,
      )
      expect(gitSync(clone, 'rev-list', '--objects', '--all', '--missing=print')).toMatch(/^\?/m)
      const target = path.join(dir, 'linked')
      const args =
        operation === 'diff'
          ? ['diff', 'HEAD^', 'HEAD']
          : operation === 'checkout'
            ? ['checkout', 'main']
            : ['worktree', 'add', '--detach', target, 'HEAD']
      const result = await run(args, clone)
      expect(result.code, result.stderr).toBe(0)
      if (operation === 'diff') expect(result.stdout).toContain('+two')
      else
        expect(
          await readFile(path.join(operation === 'checkout' ? clone : target, 'sample'), 'utf8'),
        ).toBe('two')
    },
  )

  it.skipIf(process.platform === 'win32')('uses the repository SSH command for fetch', async () => {
    const cwd = await makeTempDir('yuyu-ssh-')
    const run = repository(cwd)
    const ssh = path.join(cwd, 'local-ssh')
    await writeFile(ssh, '#!/bin/sh\necho local >>called\nexit 1\n', { mode: 0o755 })
    gitSync(cwd, 'config', 'core.sshCommand', JSON.stringify(ssh))
    await run(['fetch', 'ssh://example.invalid/sample'], cwd, {
      GIT_SSH: '/bin/false',
      GIT_SSH_VARIANT: 'ssh',
    })
    expect(await readMarker(path.join(cwd, 'called'))).toBe('local')
  })

  it('keeps boolean fsmonitor settings and disables local monitor programs for reads', async () => {
    const cwd = await makeTempDir('yuyu-monitor-')
    repository(cwd)
    const env = async (args: string[]) => (await hardenGitExec(args, CLEAN_ENV, cwd)).env
    for (const setting of ['true', 'false', '1', '0', 'on', 'off', 'yes', 'no']) {
      gitSync(cwd, 'config', 'core.fsmonitor', setting)
      expect(Object.values(await env(['status']))).not.toContain('core.fsmonitor')
    }
    gitSync(cwd, 'config', '--unset', 'core.fsmonitor')
    const global = path.join(cwd, 'global')
    gitSync(cwd, 'config', '--file', global, 'core.fsmonitor', './global-monitor')
    expect(
      Object.values(
        (await hardenGitExec(['status'], { ...CLEAN_ENV, GIT_CONFIG_GLOBAL: global }, cwd)).env,
      ),
    ).not.toContain('core.fsmonitor')
    gitSync(cwd, 'config', 'include.path', 'monitor.inc')
    await writeFile(path.join(cwd, '.git', 'monitor.inc'), '[core]\n fsmonitor = ./monitor\n')
    for (const args of [
      ['status'],
      ['branch', '--list'],
      ['stash', 'list'],
      ['worktree', 'list'],
    ]) {
      const overrides = await env(args)
      expect(overrides.GIT_PAGER).toBe('cat')
      expect(Object.values(overrides)).toContain('core.hooksPath')
      expect(Object.values(overrides)).toContain('core.fsmonitor')
    }
    await writeFile(path.join(cwd, '.git', 'monitor.inc'), '[core] fsmonitor = true\n')
    expect(Object.values(await env(['status']))).not.toContain('core.fsmonitor')
    gitSync(cwd, 'config', 'extensions.worktreeConfig', 'true')
    gitSync(cwd, 'config', '--worktree', 'core.fsmonitor', './worktree-monitor')
    expect(Object.values(await env(['status']))).toContain('core.fsmonitor')
    for (const command of [
      'add',
      'commit',
      'stash push',
      'worktree add',
      'checkout',
      'tag',
      'branch -D main',
      'branch new',
      'update-index',
      'ls-remote',
      'credential',
      'custom',
    ]) {
      expect(await env(command.split(' '))).toEqual(CLEAN_ENV)
    }
  })
})

describe('slow Git configuration', () => {
  function harness(linked = false) {
    vi.useFakeTimers()
    const stalled = path.resolve('/stalled')
    const fast = path.resolve('/fast')
    const marker = path.join(stalled, '.git')
    const gitDir = linked ? path.resolve('/main/.git/worktrees/linked') : marker
    const calls: Array<{ cwd?: string; env: NodeJS.ProcessEnv }> = []
    let finish!: (text: string) => void
    const pending = new Promise<string>((resolve) => {
      finish = resolve
    })
    const stat = vi.fn(async (file: string) => {
      const isDirectory = file.endsWith('.git') && !(linked && file === marker)
      if (!isDirectory && file !== marker && file !== path.join(gitDir, 'config'))
        throw new Error('Missing')
      return {
        isDirectory: () => isDirectory,
        isFile: () => !isDirectory,
        size: 24,
        ino: 1,
        mtimeMs: 2,
        ctimeMs: 3,
      }
    })
    const readFile = vi.fn((file: string) =>
      file === marker ? Promise.resolve(`gitdir: ${gitDir}`) : pending,
    )
    const runner = createExec(() => ({}), {
      platform: 'darwin',
      gitConfigFs: { stat, readFile },
      runFile: (_file, _args, options, reply) => {
        calls.push({ cwd: options.cwd, env: options.env })
        queueMicrotask(() => reply(null, '', ''))
        return {} as ChildProcess
      },
    })
    cleanups.push(() => runner.killAll())
    const run = (command: string, cwd = stalled, signal?: AbortSignal, timeoutMs = 5000) =>
      runner.exec('git', [command], { cwd, timeoutMs, signal })
    return { runner, stalled, fast, gitDir, calls, stat, readFile, finish, run }
  }

  afterEach(() => vi.useRealTimers())

  it('shares a stalled read, lets other repositories through and backs off for 30 seconds', async () => {
    const h = harness()
    const first = h.run('status')
    const second = h.run('status')
    await vi.advanceTimersByTimeAsync(0)
    const other = h.run('status', h.fast)
    await vi.advanceTimersByTimeAsync(999)
    expect(h.calls.map((call) => call.cwd)).toEqual([h.fast])
    expect(h.readFile).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.calls).toHaveLength(3)
    for (const result of await Promise.all([first, second, other])) expect(result.code).toBe(0)
    for (const { env } of h.calls.slice(1)) {
      const key = Object.keys(env).find((key) => env[key] === 'core.fsmonitor')
      expect(env[key!.replace('KEY', 'VALUE')]).toBe('false')
    }
    const again = h.run('diff')
    await vi.advanceTimersByTimeAsync(0)
    expect(h.calls).toHaveLength(4)
    expect((await again).code).toBe(0)
    h.finish('[core] fsmonitor = true')
    await vi.advanceTimersByTimeAsync(29999)
    await h.run('status')
    expect(Object.values(h.calls.at(-1)!.env)).toContain('core.fsmonitor')
    await vi.advanceTimersByTimeAsync(1)
    await h.run('status')
    expect(Object.values(h.calls.at(-1)!.env)).not.toContain('core.fsmonitor')
    expect(h.readFile).toHaveBeenCalledTimes(1)
  })

  it('never probes the disk for writes, transports, signing or unknown commands', async () => {
    const h = harness()
    const first = h.run('status')
    await vi.advanceTimersByTimeAsync(0)
    expect(h.readFile).toHaveBeenCalledTimes(1)
    h.stat.mockClear()
    for (const command of ['commit', 'fetch', 'add', 'tag', 'custom']) {
      expect((await h.run(command)).code).toBe(0)
    }
    expect(h.stat).not.toHaveBeenCalled()
    expect(h.calls).toHaveLength(5)
    await vi.advanceTimersByTimeAsync(1000)
    await first
  })

  it('shares the worktree pointer during a read and avoids it during backoff', async () => {
    const h = harness(true)
    const first = h.run('status')
    await vi.advanceTimersByTimeAsync(0)
    expect(h.readFile).toHaveBeenCalledTimes(2)
    h.stat.mockClear()
    const second = h.run('diff')
    await vi.advanceTimersByTimeAsync(1000)
    await Promise.all([first, second])
    await h.run('status')
    expect(h.readFile).toHaveBeenCalledTimes(2)
    expect(h.stat).not.toHaveBeenCalled()
  })

  it('stops waiting on cancellation or shutdown without spawning Git', async () => {
    const h = harness()
    const abort = new AbortController()
    const a = h.run('status', h.stalled, abort.signal)
    const b = h.run('diff')
    await vi.advanceTimersByTimeAsync(0)
    abort.abort()
    expect((await a).failure).toBe('killed')
    await h.runner.killAll()
    expect((await b).failure).toBe('killed')
    expect(h.calls).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('caps the configuration wait at the command budget', async () => {
    const h = harness()
    const short = h.run('status', h.stalled, undefined, 75)
    await vi.advanceTimersByTimeAsync(74)
    expect(h.calls).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.calls).toHaveLength(1)
    expect((await short).code).toBe(0)
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
=======
describe('repo-local filters preserved on explicit write commands (#13172)', () => {
  it('classifies read vs write commands for allowsRepoFilters', () => {
    for (const [args, expected] of [
      [['status', '--porcelain=v2'], false],
      [['diff', 'HEAD', '--'], false],
      [['show', 'HEAD'], false],
      [['log', '-n', '5'], false],
      [['blame', 'a.txt'], false],
      [['cat-file', '--filters', 'HEAD:.env'], false],
      [['fetch', 'origin'], false],
      [['worktree', 'list', '--porcelain'], false],
      [['stash', 'list'], false],
      [['stash', 'show', '-p', 'stash@{0}'], false],
      [['hash-object', '--path=.env', '--stdin'], false],
      [['hash-object', '-w', '--path=.env', '--stdin'], true],
      [['--literal-pathspecs', 'add', '--', '.env'], true],
      [['--literal-pathspecs', 'commit', '-m', 'msg', '--', '.env'], true],
      [['update-index', '--add', '--', '.env'], true],
      [['checkout', 'HEAD', '--', '.env'], true],
      [['switch', '--no-guess', 'main'], true],
      [['restore', '--source=HEAD', '--staged', '--worktree', '--', '.env'], true],
      [['reset', '--hard', 'HEAD'], true],
      [['merge', 'feature'], true],
      [['rebase', 'main'], true],
      [['cherry-pick', 'abc123'], true],
      [['revert', 'abc123'], true],
      [['pull', '--ff-only'], true],
      [['worktree', 'add', '-b', 'wt', '/tmp/wt'], true],
      [['stash'], true],
      [['stash', 'push', '--message=wip', '--', '.env'], true],
      [['stash', 'apply', '--', 'stash@{0}'], true],
      [['stash', 'pop', '--', 'stash@{0}'], true],
    ] as const) {
      const parsed = parseGitInvocation(args, undefined)
      expect(
        allowsRepoFilters(parsed.subcommand, parsed.nextArg, args, parsed.subcommandIndex),
        args.join(' '),
      ).toBe(expected)
    }
  })

  it('runs repo-local git-crypt-style filters on commit, autofix, restore, checkout, worktree add, and stash while keeping background reads neutralized', async () => {
    const dir = await makeTempDir('kettu-13172-crypt-')
    const repo = path.join(dir, 'repo')
    const bare = path.join(dir, 'remote.git')
    const wt = path.join(dir, 'wt')
    const marker = path.join(dir, 'filter-marker.txt')
    await mkdir(repo, { recursive: true })

    gitSync(dir, 'init', '-q', '--bare', '-b', 'main', bare)
    gitSync(repo, 'init', '-q', '-b', 'main')
    gitSync(repo, 'config', 'user.name', 'Test Author')
    gitSync(repo, 'config', 'user.email', 'test@example.invalid')
    gitSync(repo, 'remote', 'add', 'origin', bare)

    const cleanScript = path.join(dir, 'clean.mjs')
    const smudgeScript = path.join(dir, 'smudge.mjs')
    await writeFile(
      cleanScript,
      [
        "import { appendFileSync, readFileSync } from 'node:fs'",
        `appendFileSync(${JSON.stringify(marker)}, 'clean\\n')`,
        'const data = readFileSync(0)',
        "process.stdout.write('ENC:' + data.toString('base64') + '\\n')",
      ].join('\n'),
    )
    await writeFile(
      smudgeScript,
      [
        "import { appendFileSync, readFileSync } from 'node:fs'",
        `appendFileSync(${JSON.stringify(marker)}, 'smudge\\n')`,
        "const raw = readFileSync(0, 'utf8').trim()",
        "if (raw.startsWith('ENC:')) process.stdout.write(Buffer.from(raw.slice(4), 'base64'))",
        'else process.stdout.write(raw)',
      ].join('\n'),
    )

    const nodeBin = JSON.stringify(process.execPath.replaceAll('\\', '/'))
    const cleanCmd = `${nodeBin} ${JSON.stringify(cleanScript.replaceAll('\\', '/'))}`
    const smudgeCmd = `${nodeBin} ${JSON.stringify(smudgeScript.replaceAll('\\', '/'))}`
    gitSync(repo, 'config', 'filter.git-crypt.clean', cleanCmd)
    gitSync(repo, 'config', 'filter.git-crypt.smudge', smudgeCmd)
    gitSync(repo, 'config', 'filter.git-crypt.required', 'true')

    await writeFile(path.join(repo, '.gitattributes'), '*.env filter=git-crypt\n')
    await writeFile(path.join(repo, 'secret.env'), 'TOKEN=initial-secret\n')
    gitSync(repo, 'add', '.gitattributes', 'secret.env')
    gitSync(repo, 'commit', '-q', '-m', 'init')
    gitSync(repo, 'push', '-q', '-u', 'origin', 'main')

    const expectedInitialBlob = `ENC:${Buffer.from('TOKEN=initial-secret\n').toString('base64')}\n`
    expect(gitSync(repo, 'cat-file', '-p', 'HEAD:secret.env')).toBe(expectedInitialBlob)

    // Reset marker and verify background inspection commands still do NOT run repo-local filters.
    await writeFile(marker, '')
    await writeFile(path.join(repo, 'secret.env'), 'TOKEN=updated-secret-123\n')

    const runner = createExec(() => CLEAN_ENV)
    cleanups.push(() => runner.killAll())

    await readStatus({
      projectPath: repo,
      exec: runner.exec,
      cache: createRepoCache(),
      now: () => 1_700_000_000_000,
    })
    await runner.exec('git', ['diff', 'HEAD', '--'], { cwd: repo, timeoutMs: 10_000 })
    await runner.exec('git', ['show', 'HEAD', '--'], { cwd: repo, timeoutMs: 10_000 })
    await runner.exec('git', ['worktree', 'list', '--porcelain'], { cwd: repo, timeoutMs: 10_000 })
    await runner.exec('git', ['stash', 'list'], { cwd: repo, timeoutMs: 10_000 })
    await blobSide(runner.exec, repo, 'HEAD', 'secret.env', true)
    expect(await readMarker(marker)).toBe('')

    // 1. Explicit commit via commitFiles runs filter.git-crypt.clean (never commits plaintext).
    await commitFiles(runner.exec, repo, 'update secret', [
      { path: 'secret.env', status: 'modified', oldPath: null, insertions: 1, deletions: 1 },
    ])
    const committedBlob = gitSync(repo, 'cat-file', '-p', 'HEAD:secret.env')
    expect(committedBlob).not.toContain('TOKEN=updated-secret-123')
    expect(committedBlob).toBe(
      `ENC:${Buffer.from('TOKEN=updated-secret-123\n').toString('base64')}\n`,
    )

    // 2. Untracked protected file committed via commitFiles runs clean during git add + commit.
    await writeFile(path.join(repo, 'added.env'), 'API_KEY=brand-new-secret\n')
    await commitFiles(runner.exec, repo, 'add secret', [
      { path: 'added.env', status: 'untracked', oldPath: null, insertions: 1, deletions: 0 },
    ])
    const addedBlob = gitSync(repo, 'cat-file', '-p', 'HEAD:added.env')
    expect(addedBlob).not.toContain('API_KEY=brand-new-secret')
    expect(addedBlob).toBe(`ENC:${Buffer.from('API_KEY=brand-new-secret\n').toString('base64')}\n`)

    // 3. `git checkout` and `discardFiles` (`git restore`) run smudge and restore decrypted plaintext.
    await writeFile(path.join(repo, 'secret.env'), 'TOKEN=overwrite-me\n')
    const checkoutRes = await runner.exec('git', ['checkout', '--', 'secret.env'], {
      cwd: repo,
      timeoutMs: 10_000,
    })
    expect(checkoutRes.code).toBe(0)
    expect(await readFile(path.join(repo, 'secret.env'), 'utf8')).toBe('TOKEN=updated-secret-123\n')

    await writeFile(path.join(repo, 'secret.env'), 'TOKEN=discard-me\n')
    await discardFiles(runner.exec, repo, [
      { path: 'secret.env', status: 'modified', oldPath: null, insertions: 1, deletions: 1 },
    ])
    expect(await readFile(path.join(repo, 'secret.env'), 'utf8')).toBe('TOKEN=updated-secret-123\n')

    // 4. `git worktree add` runs smudge so the new worktree receives decrypted plaintext.
    const wtRes = await runner.exec('git', ['worktree', 'add', '-q', '-b', 'wt-branch', wt], {
      cwd: repo,
      timeoutMs: 10_000,
    })
    expect(wtRes.code).toBe(0)
    expect(await readFile(path.join(wt, 'secret.env'), 'utf8')).toBe('TOKEN=updated-secret-123\n')

    // 5. `stashPush` and `stashPop` preserve clean/smudge filters.
    await writeFile(path.join(repo, 'secret.env'), 'TOKEN=stashed-secret\n')
    await stashPush(runner.exec, repo, { message: 'save secret' })
    expect(await readFile(path.join(repo, 'secret.env'), 'utf8')).toBe('TOKEN=updated-secret-123\n')
    await stashPop(runner.exec, repo, 'stash@{0}')
    expect(await readFile(path.join(repo, 'secret.env'), 'utf8')).toBe('TOKEN=stashed-secret\n')

    // 6. AutoFix commitAndPushAutoFix runs clean filter and pushes encrypted blob to remote.
    gitSync(repo, 'checkout', '-q', '-b', 'fix/pr-branch')
    const baseSha = gitSync(repo, 'rev-parse', 'HEAD').trim()
    await writeFile(path.join(repo, 'secret.env'), 'TOKEN=autofix-secret\n')
    const workspace: PreparedAutoFixWorkspace = {
      workPath: repo,
      projectPath: repo,
      isolated: false,
      worktreeRecord: null,
      headBranch: 'fix/pr-branch',
      baseBranch: 'main',
      baseSha,
    }
    const pushed = await commitAndPushAutoFix({ exec: runner.exec, workspace, prNumber: 99 })
    expect(pushed.pushed).toBe(true)
    const remoteBlob = gitSync(bare, 'cat-file', '-p', 'refs/heads/fix/pr-branch:secret.env')
    expect(remoteBlob).not.toContain('TOKEN=autofix-secret')
    expect(remoteBlob).toBe(`ENC:${Buffer.from('TOKEN=autofix-secret\n').toString('base64')}\n`)
  })

  it('refuses commit when a required repo-local clean filter fails instead of silently committing plaintext', async () => {
    const dir = await makeTempDir('kettu-13172-required-')
    const repo = path.join(dir, 'repo')
    await mkdir(repo, { recursive: true })

    gitSync(repo, 'init', '-q', '-b', 'main')
    gitSync(repo, 'config', 'user.name', 'Test Author')
    gitSync(repo, 'config', 'user.email', 'test@example.invalid')
    await writeFile(path.join(repo, '.gitattributes'), '*.env filter=git-crypt\n')
    await writeFile(path.join(repo, 'secret.env'), 'TOKEN=initial\n')
    gitSync(repo, 'add', '.gitattributes', 'secret.env')
    gitSync(repo, 'commit', '-q', '-m', 'init')

    const failBin = `${JSON.stringify(process.execPath.replaceAll('\\', '/'))} -e "process.exit(1)"`
    gitSync(repo, 'config', 'filter.git-crypt.clean', failBin)
    gitSync(repo, 'config', 'filter.git-crypt.required', 'true')

    const headBefore = gitSync(repo, 'rev-parse', 'HEAD')
    await writeFile(path.join(repo, 'secret.env'), 'TOKEN=must-not-leak\n')

    const runner = createExec(() => CLEAN_ENV)
    cleanups.push(() => runner.killAll())

    await expect(
      commitFiles(runner.exec, repo, 'should fail', [
        { path: 'secret.env', status: 'modified', oldPath: null, insertions: 1, deletions: 1 },
      ]),
    ).rejects.toThrow()
    expect(gitSync(repo, 'rev-parse', 'HEAD')).toBe(headBefore)
    expect(gitSync(repo, 'cat-file', '-p', 'HEAD:secret.env')).toBe('TOKEN=initial\n')
  })

  it('preserves repo-local git-lfs-style filter on commit so pointer is stored instead of raw payload', async () => {
    const dir = await makeTempDir('kettu-13172-lfs-')
    const repo = path.join(dir, 'repo')
    await mkdir(repo, { recursive: true })

    gitSync(repo, 'init', '-q', '-b', 'main')
    gitSync(repo, 'config', 'user.name', 'Test Author')
    gitSync(repo, 'config', 'user.email', 'test@example.invalid')

    const lfsClean = path.join(dir, 'lfs-clean.mjs')
    await writeFile(
      lfsClean,
      [
        "import { createHash } from 'node:crypto'",
        "import { readFileSync } from 'node:fs'",
        'const buf = readFileSync(0)',
        "const sha = createHash('sha256').update(buf).digest('hex')",
        'process.stdout.write(`version https://git-lfs.github.com/spec/v1\\noid sha256:${sha}\\nsize ${buf.length}\\n`)',
      ].join('\n'),
    )
    gitSync(
      repo,
      'config',
      'filter.lfs.clean',
      `${JSON.stringify(process.execPath.replaceAll('\\', '/'))} ${JSON.stringify(lfsClean.replaceAll('\\', '/'))}`,
    )
    gitSync(repo, 'config', 'filter.lfs.required', 'true')
    await writeFile(path.join(repo, '.gitattributes'), '*.bin filter=lfs\n')
    gitSync(repo, 'add', '.gitattributes')
    gitSync(repo, 'commit', '-q', '-m', 'init')

    const payload = Buffer.alloc(200_000, 0x41)
    await writeFile(path.join(repo, 'asset.bin'), payload)

    const runner = createExec(() => CLEAN_ENV)
    cleanups.push(() => runner.killAll())

    await commitFiles(runner.exec, repo, 'add lfs asset', [
      { path: 'asset.bin', status: 'untracked', oldPath: null, insertions: null, deletions: null },
    ])
    const stored = gitSync(repo, 'cat-file', '-p', 'HEAD:asset.bin')
    expect(stored).toContain('version https://git-lfs.github.com/spec/v1')
    expect(stored).toContain('size 200000')
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
  })
})
