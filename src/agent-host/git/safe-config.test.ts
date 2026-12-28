import { execFileSync } from 'node:child_process'
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { devNull, tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { blobSide } from './details'
import { createExec } from './exec'
import {
  appendGitConfig,
  clearSafeGitConfigCache,
  hardenGitExec,
  parseGitInvocation,
  withSafeDiffArgs,
} from './safe-config'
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
    const env = (args: string[]) => hardenGitExec(args, CLEAN_ENV, cwd).env
    for (const setting of ['true', 'false', '1', '0', 'on', 'off', 'yes', 'no']) {
      gitSync(cwd, 'config', 'core.fsmonitor', setting)
      expect(Object.values(env(['status']))).not.toContain('core.fsmonitor')
    }
    gitSync(cwd, 'config', '--unset', 'core.fsmonitor')
    const global = path.join(cwd, 'global')
    gitSync(cwd, 'config', '--file', global, 'core.fsmonitor', './global-monitor')
    expect(
      Object.values(
        hardenGitExec(['status'], { ...CLEAN_ENV, GIT_CONFIG_GLOBAL: global }, cwd).env,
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
      const overrides = env(args)
      expect(overrides.GIT_PAGER).toBe('cat')
      expect(Object.values(overrides)).toContain('core.hooksPath')
      expect(Object.values(overrides)).toContain('core.fsmonitor')
    }
    await writeFile(path.join(cwd, '.git', 'monitor.inc'), '[core] fsmonitor = true\n')
    expect(Object.values(env(['status']))).not.toContain('core.fsmonitor')
    gitSync(cwd, 'config', 'extensions.worktreeConfig', 'true')
    gitSync(cwd, 'config', '--worktree', 'core.fsmonitor', './worktree-monitor')
    expect(Object.values(env(['status']))).toContain('core.fsmonitor')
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
      expect(env(command.split(' '))).toEqual(CLEAN_ENV)
    }
  })
})
