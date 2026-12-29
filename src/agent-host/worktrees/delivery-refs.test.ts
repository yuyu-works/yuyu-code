import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_WORKTREE_SETTINGS } from '@shared/git'
import type { Platform } from '@shared/platform'
import { createExec, type Exec } from '../git/exec'
import type { WorktreeRecord } from '../storage'
import { createWorktreeGit } from './git'
import { WorktreeManager } from './manager'

const platform = process.platform as Platform
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.org',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.org',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()
}

async function commit(cwd: string, text: string): Promise<string> {
  await writeFile(path.join(cwd, 'a'), text)
  git(cwd, 'add', 'a')
  git(cwd, 'commit', '-qm', text)
  return git(cwd, 'rev-parse', 'HEAD')
}

describe('delivery merge targets', () => {
  let dir: string
  let repo: string
  let work: WorktreeRecord
  let head: string
  let manager: WorktreeManager
  let calls: string[]
  const exec = createExec(() => env).exec

  function service(run: Exec): WorktreeManager {
    return new WorktreeManager({
      git: createWorktreeGit({ exec: run, platform, homeDir: dir }),
      platform,
      settings: () => DEFAULT_WORKTREE_SETTINGS,
      root: () => null,
      env: async () => env,
      log: () => {},
    })
  }

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(path.join(tmpdir(), 'delivery-refs-')))
    repo = path.join(dir, 'repo')
    git(dir, 'init', '-q', '-b', 'main', repo)
    const baseOid = await commit(repo, 'start')
    git(dir, 'init', '-q', '--bare', 'origin.git')
    git(repo, 'remote', 'add', 'origin', path.join(dir, 'origin.git'))
    git(repo, 'push', '-q', 'origin', 'main')
    git(repo, 'remote', 'set-head', 'origin', 'main')
    work = { path: path.join(dir, 'first'), branch: 'work/first', base: 'main', baseOid }
    git(repo, 'worktree', 'add', '-q', '-b', work.branch, work.path)
    head = await commit(work.path, 'first')
    git(work.path, 'push', '-q', 'origin', work.branch)
    calls = []
    manager = service((file, args, options) => {
      calls.push(args[0]!)
      return exec(file, args, options)
    })
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('shares one ref listing and reuses pushed, unmerged work independently of its siblings', async () => {
    const other = { ...work, path: path.join(dir, 'second'), branch: 'work/second' }
    git(repo, 'worktree', 'add', '-q', '-b', other.branch, other.path)
    const secondHead = await commit(other.path, 'second')
    const refs = (await manager.deliveryRefs(repo))!
    expect(calls.filter((name) => name === 'for-each-ref')).toHaveLength(1)
    const listing = [...calls]
    const first = await refs.fingerprint(work)
    const second = await refs.fingerprint(other)
    expect(first).toEqual({ head, key: expect.any(String) })
    expect(second).toEqual({ head: secondHead, key: expect.any(String) })
    expect(await refs.fingerprint(work)).toEqual(first)
    expect(await refs.fingerprint({ ...work, baseOid: head })).not.toEqual(first)
    expect(await refs.fingerprint(work, 'release')).not.toEqual(first)
    const newHead = await commit(work.path, 'new tip')
    expect(await refs.fingerprint(work)).not.toEqual(first)
    expect(await refs.fingerprint(other)).toEqual(second)
    expect(calls).toEqual(listing)
    const next = (await manager.deliveryRefs(repo))!
    expect(await next.fingerprint(work)).toEqual({ head: newHead, key: expect.any(String) })
    expect(await next.fingerprint(other)).toEqual(second)
  })

  it('checks loose changes over packed refs for every target of the base and delivery', async () => {
    git(repo, 'remote', 'add', 'review', path.join(dir, 'origin.git'))
    git(repo, 'config', 'branch.main.remote', 'review')
    git(repo, 'config', 'branch.main.merge', 'refs/heads/trunk')
    const targets = [
      'refs/heads/main',
      'refs/remotes/review/trunk',
      'refs/remotes/origin/main',
      'refs/remotes/origin/default',
      'refs/remotes/origin/release',
    ]
    for (const target of targets) git(repo, 'update-ref', target, work.baseOid)
    git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/default')
    git(repo, 'pack-refs', '--all')
    for (const target of targets) {
      const refs = (await manager.deliveryRefs(repo))!
      const before = await refs.fingerprint(work, 'origin/release')
      expect(before, target).toEqual({ head, key: expect.any(String) })
      git(repo, 'update-ref', target, head)
      expect(await refs.fingerprint(work, 'origin/release'), target).not.toEqual(before)
      const next = (await manager.deliveryRefs(repo))!
      const after = await next.fingerprint(work, 'origin/release')
      expect(after, target).toEqual({ head, key: expect.any(String) })
      expect(after, target).not.toEqual(before)
      git(repo, 'update-ref', target, work.baseOid)
    }
  })

  it('notices new delivery targets, pushes in their logs and changes to tracking config', async () => {
    const target = 'refs/remotes/origin/release'
    const refs = (await manager.deliveryRefs(repo))!
    const absent = await refs.fingerprint(work, 'release')
    expect(absent).toEqual({ head, key: expect.any(String) })
    const other = await commit(repo, 'release')
    git(repo, 'update-ref', 'refs/heads/main', work.baseOid)
    git(repo, 'update-ref', target, other)
    expect(await refs.fingerprint(work, 'release')).not.toEqual(absent)
    const next = (await manager.deliveryRefs(repo))!
    const before = await next.fingerprint(work, 'release')
    expect(before).toEqual({ head, key: expect.any(String) })
    git(repo, 'update-ref', '-m', 'update by push', target, head)
    git(repo, 'update-ref', target, other)
    expect(await next.fingerprint(work, 'release')).not.toEqual(before)
    const plain = await next.fingerprint(work)
    expect(plain).toEqual({ head, key: expect.any(String) })
    git(repo, 'branch', '--set-upstream-to=origin/release', 'main')
    expect(await next.fingerprint(work)).not.toEqual(plain)
  })

  it('declines detached or moved checkouts and missing worktree metadata', async () => {
    const refs = (await manager.deliveryRefs(repo))!
    expect(await refs.fingerprint(work)).toEqual({ head, key: expect.any(String) })
    git(work.path, 'checkout', '-q', '--detach', head)
    expect(await refs.fingerprint(work)).toBeNull()
    git(work.path, 'checkout', '-q', '-b', 'other', head)
    expect(await refs.fingerprint(work)).toBeNull()
    git(work.path, 'checkout', '-q', work.branch)
    await rm(path.join(work.path, '.git'))
    expect(await refs.fingerprint(work)).toBeNull()
  })

  it('follows a remote base and notices a retargeted origin HEAD at the same commit', async () => {
    git(repo, 'update-ref', 'refs/remotes/origin/stable', work.baseOid)
    const refs = (await manager.deliveryRefs(repo))!
    for (const base of ['HEAD', 'refs/heads/main', 'origin/main', 'refs/remotes/origin/main']) {
      expect(await refs.fingerprint({ ...work, base }), base).toEqual({
        head,
        key: expect.any(String),
      })
    }
    const remote = { ...work, base: 'origin/main' }
    const before = await refs.fingerprint(remote)
    git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/stable')
    expect(await refs.fingerprint(remote)).not.toEqual(before)
    const next = (await manager.deliveryRefs(repo))!
    expect(await next.fingerprint(remote)).not.toEqual(before)
  })

  it('does not trust a failed or incomplete ref listing', async () => {
    for (const code of [1, 0]) {
      const broken = service((file, args, options) =>
        args[0] === 'for-each-ref'
          ? Promise.resolve({ code, failure: null, message: '', stdout: 'partial', stderr: '' })
          : exec(file, args, options),
      )
      expect(await broken.deliveryRefs(repo)).toBeNull()
    }
  })
})
