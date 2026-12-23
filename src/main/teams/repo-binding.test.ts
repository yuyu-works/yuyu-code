import { execFile, execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createExec } from '../../agent-host/git/exec'
import { hasSubmodules, inspectLocalFolderForRepo } from './repo-binding'

function makeGitRepo(dir: string, remoteUrl: string): string {
  mkdirSync(dir, { recursive: true })
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['remote', 'add', 'origin', remoteUrl], { cwd: dir, stdio: 'ignore' })
  writeFileSync(join(dir, 'README.md'), 'hello\n', 'utf8')
  execFileSync('git', ['add', 'README.md'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' })
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
}

const locator = {
  repoId: '11111111-1111-4111-8111-111111111111',
  hostType: 'gitlab' as const,
  canonicalUrl: 'https://git.shanque.example/mobile/app',
  defaultBranch: 'main',
  version: 1,
}

describe('local repository binding inspection', () => {
  let rootDir: string

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'yuyu-team-repo-bind-'))
  })

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true })
  })

  it('matches the real repository, rejects a same-name fork, flags missing baseline, and enforces allowedGitHosts', async () => {
    const mainDir = join(rootDir, 'shanque-app')
    const forkDir = join(rootDir, 'app')
    const commitSha = makeGitRepo(mainDir, 'git@git.shanque.example:mobile/app.git')
    makeGitRepo(forkDir, 'https://git.shanque.example/chenmo/app.git')

    const ok = await inspectLocalFolderForRepo(mainDir, locator, {
      allowedGitHosts: ['git.shanque.example'],
      baselineCommit: commitSha,
    })
    expect(ok.status).toBe('bound')
    expect(ok.detectedBranch).toBe('main')

    const missingBaseline = await inspectLocalFolderForRepo(mainDir, locator, {
      allowedGitHosts: ['git.shanque.example'],
      baselineCommit: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
    })
    expect(missingBaseline.status).toBe('needs-sync')

    const fork = await inspectLocalFolderForRepo(forkDir, locator, {
      allowedGitHosts: ['git.shanque.example'],
    })
    expect(fork.status).toBe('fork-mismatch')

    const blockedHost = await inspectLocalFolderForRepo(mainDir, locator, {
      allowedGitHosts: ['git.other.example'],
    })
    expect(blockedHost.status).toBe('host-disallowed')
  })

  it('names the commit of a matching folder, without what was not pushed yet', async () => {
    const dir = join(rootDir, 'app')
    const first = makeGitRepo(dir, 'https://git.shanque.example/mobile/app.git')
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
    const named = async () => (await inspectLocalFolderForRepo(dir, locator)).baselineCommit
    git('commit', '-q', '--allow-empty', '-m', 'More')
    // A branch that was never pushed has nothing to go by but itself.
    expect(await named()).toBe(git('rev-parse', 'HEAD').trim())

    git('update-ref', 'refs/remotes/origin/main', first)
    git('branch', '-q', '--set-upstream-to=origin/main')
    expect(await named()).toBe(first)
  })

  it('knows whether a commit has submodules, or says that it does not know', async () => {
    const dir = join(rootDir, 'app')
    const plain = makeGitRepo(dir, 'https://git.shanque.example/mobile/app.git')
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
    git('update-index', '--add', '--cacheinfo', `160000,${plain},vendor/lib`)
    git('commit', '-q', '-m', 'Add a library')
    expect(await hasSubmodules(dir, git('rev-parse', 'HEAD').trim())).toBe(true)
    expect(await hasSubmodules(dir, plain)).toBe(false)
    await expect(hasSubmodules(dir, 'f'.repeat(40))).rejects.toThrow()
    // These name a commit too, but not always the same one.
    for (const name of ['main', 'HEAD', plain.slice(0, 12)]) {
      await expect(hasSubmodules(dir, name)).rejects.toThrow()
    }
  })

  it('never runs a git that lies in the chosen folder on Windows', async () => {
    const dir = join(rootDir, 'app')
    makeGitRepo(dir, 'https://git.shanque.example/mobile/app.git')
    writeFileSync(join(dir, 'git.exe'), '')
    const started: string[] = []
    const { exec } = createExec(() => ({ PATH: '' }), {
      platform: 'win32',
      runFile: (file, args, options, done) => {
        started.push(file)
        return execFile('git', args, { ...options, env: process.env }, done)
      },
    })
    const inspected = await inspectLocalFolderForRepo(dir, locator, { exec })
    expect(inspected.status).toBe('needs-rebind')
    expect(started).toEqual([])
  })
})
