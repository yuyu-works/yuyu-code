import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { inspectLocalFolderForRepo, scanCandidateFoldersForRepo } from './repo-binding'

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

    const locator = {
      repoId: '11111111-1111-4111-8111-111111111111',
      hostType: 'gitlab' as const,
      canonicalUrl: 'https://git.shanque.example/mobile/app',
      defaultBranch: 'main',
      version: 1,
    }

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

    const candidates = await scanCandidateFoldersForRepo([rootDir], locator, {
      allowedGitHosts: ['git.shanque.example'],
    })
    expect(candidates.some((c) => c.status === 'match')).toBe(true)
    expect(candidates.some((c) => c.status === 'fork')).toBe(true)
  })
})
