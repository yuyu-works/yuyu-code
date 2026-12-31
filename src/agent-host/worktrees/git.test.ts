import { execFileSync } from 'node:child_process'
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Platform } from '@shared/platform'
import { createExec, type Exec, type ExecResult } from '../git/exec'
import type { WorktreeRecord } from '../storage'
import { worktreeUnsettled, type WorktreeGit } from './api'
import { isWorktreeExternallyGone } from './held-work'
import { createWorktreeGit, parseDotGitPointer, resolveGitPath, verifyWorktreeDotGit } from './git'
import { WorktreeManager } from './manager'
import { laneMerged } from './retained-branches'

const PLATFORM = process.platform as Platform
const ENV = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
  GIT_CONFIG_NOSYSTEM: '1',
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: { ...process.env, ...ENV }, encoding: 'utf8' })
}

/** Runs git as if it was that time, which its commits and logs then say. */
function gitAt(time: string, cwd: string, ...args: string[]): string {
  const env = { ...process.env, ...ENV, GIT_COMMITTER_DATE: time }
  return execFileSync('git', args, { cwd, env, encoding: 'utf8' })
}

async function commit(cwd: string, file: string, text: string): Promise<void> {
  await writeFile(path.join(cwd, file), text)
  git(cwd, 'add', file)
  git(cwd, 'commit', '-q', '-m', `edit ${file}`)
}

async function isThere(target: string): Promise<boolean> {
  return stat(target).then(
    () => true,
    () => false,
  )
}

describe('createWorktreeGit', () => {
  const exec = createExec(() => ({ ...process.env, ...ENV })).exec
  let dir: string
  let project: string
  let worktrees: WorktreeGit
  const base = { root: null, base: 'main', template: 'kettu/{slug}' }

  beforeAll(async () => {
    dir = await realpath(await mkdtemp(path.join(tmpdir(), 'kettu-worktrees-')))
    project = path.join(dir, 'project')
    await mkdir(project)
    git(project, 'init', '-q', '-b', 'main')
    await commit(project, 'a.txt', 'a\n')
    git(dir, 'init', '-q', '--bare', 'origin.git')
    git(project, 'remote', 'add', 'origin', path.join(dir, 'origin.git'))
    git(project, 'push', '-q', '-u', 'origin', 'main')
    git(project, 'remote', 'set-head', 'origin', 'main')
    git(project, 'push', '-q', 'origin', 'main:refs/heads/kettu/taken-remote')
    git(project, 'fetch', '-q', 'origin')
    worktrees = createWorktreeGit({
      exec,
      platform: PLATFORM,
      homeDir: path.join(dir, 'home'),
      random: () => 'abcdef0123',
    })
  })

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  const create = (text: string, extra: Partial<Parameters<WorktreeGit['create']>[0]> = {}) =>
    worktrees.create({ projectPath: project, text, ...base, ...extra })

  it('creates branches and folders, moving past taken names', async () => {
    const first = await create('Fix the login button')
    expect(first.branch).toBe('kettu/fix-the-login-button')
    expect(path.dirname(first.path)).toBe(path.join(dir, 'project-worktrees'))
    expect(first.baseOid).toBe(git(project, 'rev-parse', 'main').trim())
    expect(git(first.path, 'branch', '--show-current').trim()).toBe(first.branch)

    const second = await create('Fix the login button', {
      takenByPullRequest: (name) => name === 'kettu/fix-the-login-button-2',
    })
    expect(second.branch).toBe('kettu/fix-the-login-button-3')
    expect((await create('taken remote')).branch).toBe('kettu/taken-remote-2')
    expect((await create('修复登录')).branch).toBe('kettu/session-abcdef')
    expect((await create('D:\\workspace\\sample-repo')).branch).toBe('kettu/session-abcdef-2')
    expect((await create('/Users/dev/sample-repo')).branch).toBe('kettu/session-abcdef-3')
    expect((await create('Fix db-gov timeout')).branch).toBe('kettu/fix-db-gov-timeout')
    expect((await create('x', { branch: 'mine/feature' })).branch).toBe('mine/feature')
  })

  it('rejects bad names and bases', async () => {
    await expect(create('x', { base: 'nope' })).rejects.toMatchObject({ code: 'invalid_params' })
    await expect(create('x', { base: '--all' })).rejects.toMatchObject({ code: 'invalid_params' })
    await expect(create('x', { branch: '-f' })).rejects.toMatchObject({ code: 'invalid_params' })
    await expect(create('x', { template: '{who}' })).rejects.toMatchObject({
      code: 'invalid_params',
    })
  })

  it('compares each candidate tree only once per lane and rejects unreadable trees', async () => {
    const repo = path.join(dir, 'lane-trees')
    git(dir, 'init', '-q', '-b', 'main', repo)
    await commit(repo, 'a.txt', 'base')
    const fork = git(repo, 'rev-parse', 'HEAD').trim()
    await commit(repo, 'a.txt', 'wanted')
    const head = git(repo, 'rev-parse', 'HEAD').trim()
    await commit(repo, 'a.txt', 'other')
    const different = git(repo, 'rev-parse', 'HEAD^{tree}').trim()
    const matching = git(repo, 'rev-parse', head + '^{tree}').trim()
    const targets = [different, different, matching].map((tree, index) => {
      const ref = 'refs/remotes/origin/target-' + index
      const tip = git(repo, 'commit-tree', tree, '-p', fork, '-m', ref).trim()
      git(repo, 'update-ref', ref, tip)
      return ref
    })
    let comparisons = 0
    let unreadable: 'ref' | 'tree' | undefined
    const count: Exec = async (file, args, options) => {
      const comparing = args.includes('diff-tree') && args.at(-3) === head
      if (comparing) comparisons++
      const result = await exec(file, args, options)
      if (unreadable === 'tree' && comparing) return { ...result, code: 128 }
      if (unreadable === 'ref' && args.includes('--contains=' + fork)) {
        return { ...result, stdout: result.stdout.replace(different, 'invalid') }
      }
      return result
    }
    expect(await laneMerged(count, repo, fork, head, targets)).toBe('content')
    expect(comparisons).toBe(2)
    for (const failure of ['ref', 'tree'] as const) {
      unreadable = failure
      await expect(laneMerged(count, repo, fork, head, targets)).rejects.toMatchObject({
        code: 'git_error',
      })
    }
  })

  it('inspects and removes a clean worktree with its branch', async () => {
    const record = await create('clean one')
    const state = await worktrees.inspect(project, record)
    expect(state).toMatchObject({ exists: true, branchExists: true, uncommitted: 0, unpushed: 0 })
    expect(state.merged).toBe(true)
    expect(await worktrees.remove(project, record, { branch: 'delete', expected: state })).toEqual({
      branchDeleted: true,
    })
    expect(await isThere(record.path)).toBe(false)
    expect(git(project, 'branch', '--list', record.branch)).toBe('')
  })

  it('removes changed files only as they were shown, and never a locked worktree', async () => {
    const record = await create('dirty one')
    const clean = await worktrees.inspect(project, record)
    await writeFile(path.join(record.path, 'new.txt'), 'x')
    await writeFile(path.join(record.path, 'a.txt'), 'changed')
    await expect(
      worktrees.remove(project, record, { branch: 'keep', expected: clean }),
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(await isThere(path.join(record.path, 'new.txt'))).toBe(true)
    const dirty = await worktrees.inspect(project, record)
    expect(dirty.uncommitted).toBe(2)
    git(project, 'worktree', 'lock', record.path)
    await expect(
      worktrees.remove(project, record, { branch: 'keep', expected: dirty, confirmed: true }),
    ).rejects.toMatchObject({ code: 'git_error' })
    expect(await isThere(path.join(record.path, 'new.txt'))).toBe(true)
    git(project, 'worktree', 'unlock', record.path)
    expect(
      await worktrees.remove(project, record, { branch: 'keep', expected: dirty, confirmed: true }),
    ).toEqual({
      branchDeleted: false,
    })
    expect(await isThere(record.path)).toBe(false)
    expect(git(project, 'branch', '--list', record.branch)).not.toBe('')
  })

  it('counts unpushed commits and keeps an unmerged branch', async () => {
    const record = await create('unpushed one')
    await commit(record.path, 'b.txt', 'b\n')
    const state = await worktrees.inspect(project, record)
    expect(state).toMatchObject({ unpushed: 1, merged: false, uncommitted: 0 })
    git(record.path, 'push', '-q', 'origin', `${record.branch}:refs/heads/${record.branch}`)
    const pushed = await worktrees.inspect(project, record)
    expect(pushed.unpushed).toBe(0)
    expect(await worktrees.remove(project, record, { branch: 'delete', expected: pushed })).toEqual(
      { branchDeleted: false },
    )
    expect(await isThere(record.path)).toBe(false)
    expect(git(project, 'rev-parse', `refs/heads/${record.branch}`).trim()).toBe(pushed.head)

    await worktrees.recreate(project, record)
    expect(git(record.path, 'branch', '--show-current').trim()).toBe(record.branch)
    expect(await isThere(path.join(record.path, 'b.txt'))).toBe(true)
  })

  it('discards an unmerged branch with its worktree, only while it is where it was shown', async () => {
    const record = await create('thrown away')
    await commit(record.path, 'd.txt', 'd\n')
    const state = await worktrees.inspect(project, record)
    expect(state).toMatchObject({ merged: false, unpushed: 1 })
    expect(
      await worktrees.remove(project, record, {
        branch: 'discard',
        expected: state,
        confirmed: true,
      }),
    ).toMatchObject({ branchDeleted: true, saved: [{ count: 1 }] })
    expect(await isThere(record.path)).toBe(false)
    expect(git(project, 'branch', '--list', record.branch)).toBe('')
  })

  it('deletes a squash-merged branch', async () => {
    const record = await create('squashed one')
    await commit(record.path, 'c.txt', 'c\n')
    expect((await worktrees.inspect(project, record)).merged).toBe(false)
    git(project, 'merge', '--squash', '-q', record.branch)
    git(project, 'commit', '-q', '-m', 'squash')
    const state = await worktrees.inspect(project, record)
    expect(state.merged).toBe(true)
    // The squash made a new commit; the branch's own one is still on no remote.
    expect(state.unpushed).toBe(1)
    expect(await worktrees.remove(project, record, { branch: 'delete', expected: state })).toEqual({
      branchDeleted: true,
    })
    expect(git(project, 'branch', '--list', record.branch)).toBe('')
  })

  it('detects a cherry-picked branch as merged even after main modifies overlapping lines (#5613)', async () => {
    const record = await create('cherry-picked one')
    await commit(record.path, 'a.txt', 'from-branch\n')
    const branchCommit = git(record.path, 'rev-parse', 'HEAD').trim()
    expect((await worktrees.inspect(project, record)).merged).toBe(false)

    // Cherry-pick onto main, then advance main with an overlapping edit so merge-tree conflicts.
    git(project, 'cherry-pick', branchCommit)
    await commit(project, 'a.txt', 'from-branch-then-main\n')

    const mergedState = await worktrees.inspect(project, record)
    expect(mergedState.merged).toBe(true)

    // A branch with an additional un-cherry-picked commit must still be reported unmerged.
    await commit(record.path, 'extra.txt', 'not-picked\n')
    const unmergedState = await worktrees.inspect(project, record)
    expect(unmergedState.merged).toBe(false)
  })

  it('does not mark a branch merged when cherry-picked commits sit beside a merge commit with unique changes (#5738)', async () => {
    const record = await create('merge-with-unique-fix')
    await commit(record.path, 'topic.txt', 'topic\n')
    const topicCommit = git(record.path, 'rev-parse', 'HEAD').trim()

    await commit(project, 'upstream.txt', 'upstream\n')
    git(record.path, 'merge', '--no-ff', '--no-commit', 'main')
    await writeFile(path.join(record.path, 'fix.txt'), 'unique merge fix\n')
    git(record.path, 'add', 'fix.txt')
    git(record.path, 'commit', '-q', '-m', 'merge main with unique fix')

    // Cherry-pick only the non-merge commit onto main; fix.txt exists only on the branch merge commit.
    git(project, 'cherry-pick', topicCommit)
    expect(await isThere(path.join(project, 'fix.txt'))).toBe(false)

    const unmerged = await worktrees.inspect(project, record)
    expect(unmerged.merged).toBe(false)
    expect(unmerged.uncommitted).toBe(0)

    // Cleanup with branch: 'delete' must preserve the branch ref while unique merge changes remain unmerged.
    expect(
      await worktrees.remove(project, record, {
        branch: 'delete',
        expected: unmerged,
        confirmed: true,
      }),
    ).toEqual({ branchDeleted: false })
    expect(git(project, 'branch', '--list', record.branch).trim()).not.toBe('')
    expect(await isThere(path.join(project, 'fix.txt'))).toBe(false)

    // Once main actually incorporates the branch's merge changes, inspect reports merged: true.
    git(project, 'merge', '--squash', '-q', record.branch)
    git(project, 'commit', '-q', '-m', 'squash merge including fix')
    expect(await isThere(path.join(project, 'fix.txt'))).toBe(true)
    expect((await worktrees.inspect(project, record)).merged).toBe(true)
  })

  describe('work off the branch the worktree was made with (#847)', () => {
    it('counts a new branch as unmerged until it is in the base', async () => {
      const record = await create('switched away')
      const untouched = await worktrees.inspect(project, record)
      expect(untouched.merged).toBe(true)

      git(record.path, 'switch', '-q', '-c', 'fix/switched-away')
      await commit(record.path, 'switched.txt', 'x\n')
      expect(await worktrees.inspect(project, record)).toMatchObject({
        branchExists: true,
        head: record.baseOid,
        uncommitted: 0,
        unpushed: 0,
        unsavedHead: true,
        unsaved: { branch: 'fix/switched-away', count: 1 },
        merged: false,
      })

      // Pushed for a pull request that is still open: nothing is unpushed, and nothing is merged.
      git(record.path, 'push', '-q', '-u', 'origin', 'fix/switched-away')
      expect(await worktrees.inspect(project, record)).toMatchObject({ unpushed: 0, merged: false })
      await expect(
        worktrees.remove(project, record, { branch: 'delete', expected: untouched }),
      ).rejects.toMatchObject({ code: 'conflict' })
      expect(git(record.path, 'branch', '--show-current').trim()).toBe('fix/switched-away')

      git(project, 'merge', '-q', '--no-ff', '--no-edit', 'fix/switched-away')
      const merged = await worktrees.inspect(project, record)
      expect(merged).toMatchObject({ unpushed: 0, merged: true })
      expect(
        await worktrees.remove(project, record, { branch: 'delete', expected: merged }),
      ).toEqual({ branchDeleted: true })
      expect(await isThere(record.path)).toBe(false)
      expect(git(project, 'branch', '--list', 'fix/switched-away')).not.toBe('')
    })

    it('still counts the branch it left, each commit once', async () => {
      const record = await create('left behind')
      await commit(record.path, 'left.txt', 'x\n')
      git(record.path, 'switch', '-q', '--detach', 'main')
      expect(await worktrees.inspect(project, record)).toMatchObject({ unpushed: 1, merged: false })

      git(record.path, 'switch', '-q', '-c', 'fix/on-top', record.branch)
      await commit(record.path, 'on-top.txt', 'x\n')
      expect(await worktrees.inspect(project, record)).toMatchObject({
        unpushed: 1,
        unsavedHead: true,
        unsaved: { branch: 'fix/on-top', count: 1 },
        merged: false,
      })
    })

    it('keeps commits that only a detached HEAD holds, unless they are discarded', async () => {
      const record = await create('detached one')
      git(record.path, 'switch', '-q', '--detach')
      await commit(record.path, 'loose.txt', 'x\n')
      const loose = git(record.path, 'rev-parse', 'HEAD').trim()
      const state = await worktrees.inspect(project, record)
      expect(state).toMatchObject({
        uncommitted: 0,
        unpushed: 0,
        unsavedHead: true,
        unsaved: { branch: null, count: 1 },
        merged: false,
      })
      for (const branch of ['keep', 'delete'] as const) {
        await expect(
          worktrees.remove(project, record, { branch, expected: state, confirmed: true }),
        ).rejects.toMatchObject({ code: 'restricted' })
      }
      expect(git(record.path, 'rev-parse', 'HEAD').trim()).toBe(loose)

      // A branch keeps them once the folder is gone.
      git(record.path, 'branch', 'fix/loose')
      expect(
        await worktrees.remove(project, record, {
          branch: 'keep',
          expected: state,
          confirmed: true,
        }),
      ).toEqual({
        branchDeleted: false,
      })
      expect(await isThere(record.path)).toBe(false)

      const thrownAway = await create('detached and thrown away')
      git(thrownAway.path, 'switch', '-q', '--detach')
      await commit(thrownAway.path, 'gone.txt', 'x\n')
      expect(
        await worktrees.remove(project, thrownAway, {
          branch: 'discard',
          expected: await worktrees.inspect(project, thrownAway),
          confirmed: true,
        }),
      ).toMatchObject({ branchDeleted: true, saved: [{ count: 1 }] })
      expect(await isThere(thrownAway.path)).toBe(false)
    })

    it('tells which commits are on no branch for as long as they hold up the removal (#967)', async () => {
      const record = await create('loose commits')
      await commit(record.path, 'on-branch.txt', 'x\n')
      expect(await worktrees.inspect(project, record)).not.toHaveProperty('loose')
      git(record.path, 'switch', '-q', '--detach')
      expect(await worktrees.inspect(project, record)).not.toHaveProperty('loose')

      await commit(record.path, 'loose.txt', 'x\n')
      await commit(record.path, 'loose.txt', 'y\n')
      const head = git(record.path, 'rev-parse', 'HEAD').trim()
      const state = await worktrees.inspect(project, record)
      expect(state).toMatchObject({
        unpushed: 1,
        unsavedHead: true,
        unsaved: { branch: null, count: 2 },
        loose: { count: 2, head },
      })
      await expect(
        worktrees.remove(project, record, { branch: 'keep', expected: state, confirmed: true }),
      ).rejects.toMatchObject({ code: 'restricted' })

      // A tag keeps them as a branch does.
      git(project, 'tag', 'keeps-loose', head)
      expect(await worktrees.inspect(project, record)).not.toHaveProperty('loose')
      git(project, 'tag', '-d', 'keeps-loose')

      git(record.path, 'switch', '-q', '--create', 'fix/loose-commits')
      const kept = await worktrees.inspect(project, record)
      expect(kept).toMatchObject({
        unpushed: 1,
        unsavedHead: true,
        unsaved: { branch: 'fix/loose-commits', count: 2 },
      })
      expect(kept).not.toHaveProperty('loose')
      expect(
        await worktrees.remove(project, record, {
          branch: 'keep',
          expected: kept,
          confirmed: true,
        }),
      ).toEqual({
        branchDeleted: false,
      })
    })

    it('does not take what a stopped rebase has checked out for the work', async () => {
      await commit(project, 'rebased.txt', 'base\n')
      const record = await create('stopped rebase')
      git(record.path, 'switch', '-q', '-c', 'fix/stopped-rebase')
      await commit(record.path, 'rebased.txt', 'from the branch\n')
      await commit(project, 'rebased.txt', 'from main\n')
      expect(() => git(record.path, 'rebase', '-q', 'main')).toThrow()
      git(record.path, 'reset', '-q', '--hard')
      expect(git(record.path, 'rev-parse', 'HEAD')).toBe(git(project, 'rev-parse', 'main'))
      expect(await worktrees.inspect(project, record)).toMatchObject({
        uncommitted: 0,
        merged: false,
      })
    })

    it('holds a worktree on a branch without a commit as unsaved', async () => {
      const record = await create('unborn one')
      git(record.path, 'switch', '-q', '--orphan', 'fresh-start')
      const state = await worktrees.inspect(project, record)
      expect(state).toMatchObject({
        head: record.baseOid,
        uncommitted: 0,
        unpushed: 0,
        unsavedHead: true,
        merged: false,
      })
      await expect(
        worktrees.remove(project, record, { branch: 'delete', expected: state }),
      ).rejects.toMatchObject({ code: 'conflict' })
    })
  })

  // Before git 2.41 a missing upstream is an error, however quietly it is asked for.
  describe('a base without an upstream on git 2.39 (#966, #984)', () => {
    /** This computer's git, saying that there is no upstream as 2.39.5 does. */
    const older: Exec = async (file, args, options) => {
      const result = await exec(file, args, options)
      const name = /^(.+)@\{upstream\}\^\{commit\}$/.exec(args.at(-1) ?? '')?.[1]
      if (name === undefined || result.code !== 1) return result
      let why = `no such branch: '${name}'`
      if (name === 'main') why = "no upstream configured for branch 'main'"
      if (name === 'HEAD') why = 'HEAD does not point to a branch'
      return { ...result, code: 128, stderr: `fatal: ${why}\n` }
    }
    const treesWith = (run: Exec): WorktreeGit =>
      createWorktreeGit({
        exec: run,
        platform: PLATFORM,
        homeDir: path.join(dir, 'home'),
        random: () => 'abcdef0123',
      })
    /** How a cleanup nobody was asked about removes a worktree. */
    const settled = { branch: 'delete', onlySettled: true } as const
    let n = 0
    let repo: string
    let trees: WorktreeGit

    beforeEach(async () => {
      repo = path.join(dir, `local-${++n}`)
      trees = treesWith(older)
      await mkdir(repo)
      git(repo, 'init', '-q', '-b', 'main')
      await commit(repo, 'a.txt', 'a\n')
      git(repo, 'tag', 'v1')
      git(repo, 'tag', '-a', '-m', 'v2', 'v2')
    })

    const cut = (text: string, from = 'main') =>
      trees.create({ projectPath: repo, text, ...base, base: from })
    const head = () => git(repo, 'rev-parse', 'HEAD').trim()
    const branches = () =>
      git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').trim().split('\n')
    const addRemote = (name: string) => {
      git(dir, 'init', '-q', '--bare', `local-${n}.git`)
      git(repo, 'remote', 'add', name, path.join(dir, `local-${n}.git`))
      git(repo, 'push', '-q', name, 'main')
    }

    it.each([
      ['a project without a remote', 'main', () => {}],
      ['a branch that tracks nothing', 'main', () => addRemote('origin')],
      ['a branch of the remote', 'origin/main', () => addRemote('origin')],
      [
        'a branch whose upstream is not fetched',
        'main',
        () => {
          git(repo, 'config', 'branch.main.remote', 'https://example.invalid/fork.git')
          git(repo, 'config', 'branch.main.merge', 'refs/heads/main')
        },
      ],
    ])('cleans up only what is merged into %s', async (_name, from, prepare) => {
      prepare()
      const merged = await cut('merged one', from)
      const open = await cut('open one', from)
      await commit(merged.path, 'merged.txt', 'x\n')
      await commit(open.path, 'open.txt', 'x\n')
      git(repo, 'merge', '-q', '--no-ff', '--no-edit', merged.branch)
      if (from === 'origin/main') git(repo, 'push', '-q', 'origin', 'main')

      const kept = await trees.inspect(repo, open)
      expect(worktreeUnsettled(kept)).toBe('unpushed')
      await expect(trees.remove(repo, open, { ...settled, expected: kept })).rejects.toMatchObject({
        code: 'conflict',
      })

      const state = await trees.inspect(repo, merged)
      expect(worktreeUnsettled(state)).toBeNull()
      expect(await trees.remove(repo, merged, { ...settled, expected: state })).toEqual({
        branchDeleted: true,
      })
      expect(await isThere(merged.path)).toBe(false)
      expect(await isThere(path.join(open.path, 'open.txt'))).toBe(true)
      expect(branches()).toEqual([open.branch, 'main'])
    })

    it.each([
      ['a commit', head],
      ['a tag', () => 'v1'],
      ['an annotated tag', () => 'v2'],
      [
        'a detached HEAD',
        () => {
          git(repo, 'switch', '-q', '--detach')
          return 'HEAD'
        },
      ],
    ])('removes a worktree cut from %s, its branch only once merged', async (_name, from) => {
      const start = from()
      const untouched = await cut('nothing done', start)
      const record = await cut('some work', start)
      await commit(record.path, 'work.txt', 'x\n')

      const same = await trees.inspect(repo, untouched)
      expect(worktreeUnsettled(same)).toBeNull()
      expect(await trees.remove(repo, untouched, { ...settled, expected: same })).toEqual({
        branchDeleted: true,
      })

      // As for a workflow's branch step, whose work is merged where this base does not show it.
      const state = await trees.inspect(repo, record)
      expect(state).toMatchObject({ uncommitted: 0, unpushed: 1, merged: false })
      expect(
        await trees.remove(repo, record, { branch: 'delete', expected: state, confirmed: true }),
      ).toEqual({
        branchDeleted: false,
      })
      expect(await isThere(record.path)).toBe(false)
      expect(branches()).toEqual([record.branch, 'main'])
      expect(git(repo, 'show', `${record.branch}:work.txt`)).toBe('x\n')
    })

    describe.each([
      ['a branch', () => 'main'],
      ['a tag', () => 'v1'],
      ['a commit', head],
    ])('cut from %s', (_from, from) => {
      it.each([
        ['a changed file', 'uncommitted', (tree: string) => writeFile(`${tree}/a.txt`, 'kept\n')],
        [
          'an untracked file',
          'uncommitted',
          (tree: string) => writeFile(`${tree}/b.txt`, 'kept\n'),
        ],
        ['a commit not merged', 'unpushed', (tree: string) => commit(tree, 'b.txt', 'kept\n')],
      ])('keeps a worktree with %s', async (name, why, work) => {
        const record = await cut('unsettled', from())
        await work(record.path)
        const state = await trees.inspect(repo, record)
        expect(worktreeUnsettled(state)).toBe(why)
        await expect(
          trees.remove(repo, record, { ...settled, expected: state }),
        ).rejects.toMatchObject({ code: 'conflict' })
        const file = path.join(record.path, name === 'a changed file' ? 'a.txt' : 'b.txt')
        expect(await readFile(file, 'utf8')).toBe('kept\n')
        expect(branches()).toContain(record.branch)
      })

      it('keeps a worktree with a commit on no branch, however it is removed', async () => {
        const record = await cut('detached', from())
        git(record.path, 'switch', '-q', '--detach')
        await commit(record.path, 'b.txt', 'kept\n')
        const state = await trees.inspect(repo, record)
        expect(worktreeUnsettled(state)).toBe('unpushed')
        await expect(
          trees.remove(repo, record, { ...settled, expected: state }),
        ).rejects.toMatchObject({ code: 'conflict' })
        await expect(
          trees.remove(repo, record, { branch: 'delete', expected: state, confirmed: true }),
        ).rejects.toMatchObject({ code: 'restricted' })
        expect(await readFile(path.join(record.path, 'b.txt'), 'utf8')).toBe('kept\n')
      })
    })

    it('keeps a branch that another worktree has checked out', async () => {
      const record = await cut('in use elsewhere')
      git(record.path, 'switch', '-q', '--detach')
      const other = path.join(dir, `local-${n}-other`)
      git(repo, 'worktree', 'add', '-q', other, record.branch)
      const state = await trees.inspect(repo, record)
      expect(worktreeUnsettled(state)).toBeNull()
      expect(await trees.remove(repo, record, { ...settled, expected: state })).toEqual({
        branchDeleted: false,
      })
      expect(await isThere(record.path)).toBe(false)
      expect(git(other, 'branch', '--show-current').trim()).toBe(record.branch)
    })

    it('keeps a worktree with a submodule, whose commits may be nowhere else', async () => {
      const library = path.join(dir, `local-${n}-library`)
      await mkdir(library)
      git(library, 'init', '-q', '-b', 'main')
      await commit(library, 'lib.txt', 'lib\n')
      const submodule = (cwd: string, ...args: string[]) =>
        git(cwd, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', ...args)
      submodule(repo, 'add', library, 'vendor')
      git(repo, 'commit', '-q', '-m', 'add vendor')
      const record = await cut('with a submodule')
      submodule(record.path, 'update', '--init')

      const state = await trees.inspect(repo, record)
      expect(worktreeUnsettled(state)).toBeNull()
      await expect(
        trees.remove(repo, record, { ...settled, expected: state }),
      ).rejects.toMatchObject({ code: 'git_error' })
      expect(await isThere(path.join(record.path, 'vendor', 'lib.txt'))).toBe(true)
      expect(branches()).toContain(record.branch)

      await commit(path.join(record.path, 'vendor'), 'more.txt', 'x\n')
      expect(worktreeUnsettled(await trees.inspect(repo, record))).toBe('uncommitted')
    })

    it('keeps a locked worktree', async () => {
      const record = await cut('locked one')
      git(repo, 'worktree', 'lock', record.path)
      const state = await trees.inspect(repo, record)
      await expect(
        trees.remove(repo, record, { ...settled, expected: state }),
      ).rejects.toMatchObject({ code: 'git_error' })
      expect(await isThere(path.join(record.path, 'a.txt'))).toBe(true)
      expect(branches()).toContain(record.branch)
    })

    it.each<[string, string, Partial<ExecResult>]>([
      ['fails', 'main', { code: 128, stderr: 'fatal: unable to read the repository\n' }],
      ['fails with 1', 'main', { code: 1 }],
      ['runs out of time', 'main', { code: null, failure: 'timeout' }],
      ['fails for a detached HEAD', 'HEAD', { code: 128, stderr: 'fatal: No such ref: HEAD\n' }],
      ['runs out of time for a detached HEAD', 'HEAD', { code: null, failure: 'timeout' }],
    ])('deletes nothing when the question for the upstream %s', async (_name, from, answer) => {
      if (from === 'HEAD') git(repo, 'switch', '-q', '--detach')
      const record = await cut('nothing done', from)
      const state = await trees.inspect(repo, record)
      expect(worktreeUnsettled(state)).toBeNull()
      const asked = from === 'HEAD' ? 'symbolic-ref' : 'for-each-ref'
      const failing = treesWith((file, args, options) =>
        args[0] === asked
          ? Promise.resolve({
              stdout: '',
              stderr: '',
              failure: null,
              message: '',
              code: 0,
              ...answer,
            })
          : older(file, args, options),
      )
      await expect(failing.inspect(repo, record)).rejects.toMatchObject({ code: 'git_error' })
      await expect(
        failing.remove(repo, record, { ...settled, expected: state }),
      ).rejects.toMatchObject({ code: 'git_error' })
      expect(await isThere(path.join(record.path, 'a.txt'))).toBe(true)
      expect(branches()).toContain(record.branch)
    })

    const keepsAll = async (file: string, harm: (target: string) => Promise<void>) => {
      for (const from of ['main', head()]) {
        const record = await cut(`nothing done from ${from}`, from)
        const state = await trees.inspect(repo, record)
        expect(worktreeUnsettled(state)).toBeNull()
        git(repo, 'pack-refs', '--all')
        const target = path.join(repo, '.git', file)
        const before = await readFile(target)
        await harm(target)
        await expect(trees.inspect(repo, record)).rejects.toMatchObject({ code: 'git_error' })
        await expect(
          trees.remove(repo, record, { ...settled, expected: state }),
        ).rejects.toMatchObject({ code: 'git_error' })
        await chmod(target, 0o644)
        await writeFile(target, before)
        expect(await isThere(path.join(record.path, 'a.txt'))).toBe(true)
        expect(branches()).toContain(record.branch)
      }
    }

    it.each([
      ['config', '[branch "main\n'],
      ['packed-refs', 'garbage\n'],
    ])('deletes nothing when the %s file is damaged', (file, garbage) =>
      keepsAll(file, (target) => appendFile(target, garbage)),
    )

    // Windows has no such rights, and they do not stop root.
    it.skipIf(PLATFORM === 'win32' || process.getuid?.() === 0).each(['config', 'packed-refs'])(
      'deletes nothing when the %s file cannot be read',
      (file) => keepsAll(file, (target) => chmod(target, 0)),
    )

    it('still counts what only the upstream has, for the branch HEAD is on too', async () => {
      git(repo, 'switch', '-q', '--detach')
      const records = [await cut('from main'), await cut('from HEAD', 'HEAD')]
      git(repo, 'switch', '-q', 'main')
      addRemote('fork')
      git(repo, 'branch', '-q', '--set-upstream-to=fork/main')
      for (const record of records) {
        await commit(record.path, 'work.txt', `${record.base}\n`)
        expect((await trees.inspect(repo, record)).merged).toBe(false)
        git(record.path, 'push', '-q', '--force', 'fork', 'HEAD:main')
        expect(await trees.inspect(repo, record)).toMatchObject({ unpushed: 0, merged: true })
      }
      git(repo, 'update-ref', '-d', 'refs/remotes/fork/main')
      expect(await trees.inspect(repo, records[1]!)).toMatchObject({ unpushed: 1, merged: false })
    })

    it('does not take the upstream of a branch below the name of a tag', async () => {
      git(repo, 'tag', 'fix')
      const record = await cut('from a tag', 'fix')
      await commit(record.path, 'work.txt', 'x\n')
      addRemote('fork')
      git(record.path, 'push', '-q', 'fork', 'HEAD:refs/heads/fix/below')
      git(repo, 'branch', '-q', '--track', 'fix/below', 'fork/fix/below')
      expect((await trees.inspect(repo, record)).merged).toBe(false)
    })
  })

  describe('a change merged into a branch that its base does not show', () => {
    const settled = { branch: 'delete', onlySettled: true, deliveredInto: 'dev' } as const
    const LONG_AGO = '2026-01-01T00:00:00Z'
    let n = 0

    /** A project on `main`, whose remote had a `dev` as well before any work began. */
    const makeRepo = async () => {
      const repo = path.join(dir, `delivered-${++n}`)
      await mkdir(repo)
      git(repo, 'init', '-q', '-b', 'main')
      await commit(repo, 'a.txt', 'a\n')
      git(dir, 'init', '-q', '--bare', `${repo}.git`)
      git(repo, 'remote', 'add', 'origin', `${repo}.git`)
      gitAt(LONG_AGO, repo, 'push', '-q', 'origin', 'main', 'main:dev')
      return repo
    }
    const makeWork = async (repo: string) => {
      const record = await worktrees.create({ projectPath: repo, text: 'some work', ...base })
      await commit(record.path, 'work.txt', 'x\n')
      return record
    }
    /** Merges a branch into the remote's `dev`, as its pull request does there. */
    const land = (repo: string, branch: string, how: 'merge' | 'squash' = 'merge') => {
      git(repo, 'switch', '-q', '--detach', 'origin/dev')
      git(repo, 'merge', '-q', how === 'squash' ? '--squash' : '--no-ff', branch)
      if (how === 'squash') git(repo, 'commit', '-q', '-m', 'some work')
      git(repo, 'commit', '-q', '--allow-empty', '-m', 'other work')
      git(repo, 'push', '-q', 'origin', 'HEAD:dev')
      git(repo, 'switch', '-q', 'main')
    }
    /** Adds a commit to a branch on the remote, which merges `others`, and fetches it from there. */
    const goOn = (repo: string, branch: string, ...others: string[]): string => {
      const remote = git(repo, 'remote', 'get-url', 'origin').trim()
      const parents = [branch, ...others].flatMap((name) => ['-p', name])
      const tree = `${branch}^{tree}`
      const made = git(remote, 'commit-tree', tree, ...parents, '-m', 'other work').trim()
      git(remote, 'update-ref', `refs/heads/${branch}`, made)
      git(repo, 'fetch', '-q', 'origin')
      return branch
    }
    /** Pushes the work to a name that the remote does not have, or had for it already. */
    const pushAs = ({ path: folder }: WorktreeRecord, name: string, to = 'origin'): string => {
      git(folder, 'push', '-q', to, `HEAD:refs/heads/${name}`)
      return name
    }
    const logOf = (repo: string, ref: string) => path.join(repo, '.git', 'logs', ...ref.split('/'))

    it.each([
      ['merge', 'dev'],
      ['squash', 'origin/dev'],
    ] as const)('counts a %s into %s once the remote has it', async (how, into) => {
      const repo = await makeRepo()
      const record = await makeWork(repo)
      const options = { ...settled, deliveredInto: into }
      const open = await worktrees.inspect(repo, record, into)
      expect(worktreeUnsettled(open)).toBe('unpushed')
      await expect(
        worktrees.remove(repo, record, { ...options, expected: open }),
      ).rejects.toMatchObject({ code: 'conflict' })

      land(repo, record.branch, how)
      expect(await worktrees.inspect(repo, record)).toMatchObject({ merged: false })
      const state = await worktrees.inspect(repo, record, into)
      expect(worktreeUnsettled(state)).toBeNull()
      expect(await worktrees.remove(repo, record, { ...options, expected: state })).toEqual({
        branchDeleted: true,
      })
      expect(await isThere(record.path)).toBe(false)
    })

    it.each<[string, (repo: string, record: WorktreeRecord) => string | Promise<string>]>([
      ['its own branch', (repo, { branch }) => goOn(repo, branch)],
      ['a commit of its own branch', (_repo, { branch }) => `${branch}~0`],
      [
        'the branch it went on with',
        (repo, record) => {
          git(record.path, 'switch', '-q', '-c', 'fix/1')
          git(record.path, 'push', '-q', 'origin', 'fix/1')
          return goOn(repo, 'fix/1')
        },
      ],
      [
        'a branch the remote does not have',
        (repo, { branch }) => {
          git(repo, 'branch', '-q', 'landed', branch)
          return 'landed'
        },
      ],
      ['another name it was pushed under', (_repo, record) => pushAs(record, 'landed')],
      [
        'such a name with a commit after it',
        (repo, record) => goOn(repo, pushAs(record, 'landed')),
      ],
      [
        // As "Update branch" on a pull request does.
        'such a name that was brought up to date',
        (repo, record) => goOn(repo, pushAs(record, 'landed'), goOn(repo, 'dev')),
      ],
      [
        'such a name after its commit was reworded here',
        (_repo, record) => {
          pushAs(record, 'landed')
          git(record.path, 'commit', '-q', '--amend', '-m', 'reworded')
          return 'landed'
        },
      ],
      [
        'such a name that git did not note the push of',
        (repo, record) => goOn(repo, pushAs(record, 'landed', `${repo}.git`)),
      ],
      [
        'such a name that was made before its commit',
        (repo, record) => {
          git(repo, 'push', '-q', 'origin', 'main:refs/heads/landed')
          return goOn(repo, pushAs(record, 'landed'))
        },
      ],
      [
        'such a name whose log is gone',
        async (repo, record) => {
          goOn(repo, pushAs(record, 'landed'))
          await rm(logOf(repo, 'refs/remotes/origin/landed'))
          return 'landed'
        },
      ],
      [
        'such a name whose log began anew',
        async (repo, record) => {
          pushAs(record, 'landed')
          await rm(logOf(repo, 'refs/remotes/origin/landed'))
          return goOn(repo, 'landed')
        },
      ],
      [
        'such a name whose log is damaged where it tells of the push',
        async (repo, record) => {
          git(repo, 'push', '-q', 'origin', 'main:refs/heads/landed')
          goOn(repo, pushAs(record, 'landed'))
          const log = logOf(repo, 'refs/remotes/origin/landed')
          const [made, , ...later] = (await readFile(log, 'utf8')).split('\n')
          await writeFile(log, [made, 'what was here', ...later].join('\n'))
          return 'landed'
        },
      ],
      [
        'a name that a copy of its commit was pushed under',
        (repo, { branch }) => {
          git(repo, 'switch', '-q', '--detach', `origin/${goOn(repo, 'dev')}`)
          git(repo, 'cherry-pick', branch)
          git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/landed')
          git(repo, 'switch', '-q', 'main')
          return 'landed'
        },
      ],
    ])('does not take %s for it', async (_name, name) => {
      const repo = await makeRepo()
      const record = await makeWork(repo)
      git(record.path, 'push', '-q', 'origin', record.branch)
      const into = await name(repo, record)
      const state = await worktrees.inspect(repo, record, into)
      expect(worktreeUnsettled(state)).toBe('unpushed')
      await expect(
        worktrees.remove(repo, record, { ...settled, deliveredInto: into, expected: state }),
      ).rejects.toMatchObject({ code: 'conflict' })
      expect(await isThere(path.join(record.path, 'work.txt'))).toBe(true)
    })

    it('counts a push straight into the branch once that has a commit after it', async () => {
      const repo = await makeRepo()
      const record = await makeWork(repo)
      git(record.path, 'push', '-q', 'origin', 'HEAD:dev')
      expect(worktreeUnsettled(await worktrees.inspect(repo, record, 'dev'))).toBe('unpushed')
      goOn(repo, 'dev')
      expect(worktreeUnsettled(await worktrees.inspect(repo, record, 'dev'))).toBeNull()
    })

    it('counts a merge into a branch that the clone came with', async () => {
      const remote = `${await makeRepo()}.git`
      const ahead = ['commit-tree', 'dev^{tree}', '-p', 'dev', '-m', 'ahead of main']
      git(remote, 'update-ref', 'refs/heads/dev', gitAt(LONG_AGO, remote, ...ahead).trim())
      const repo = path.join(dir, `delivered-${++n}`)
      git(dir, 'clone', '-q', '-b', 'main', remote, repo)
      const record = await makeWork(repo)
      git(record.path, 'push', '-q', 'origin', record.branch)
      expect(worktreeUnsettled(await worktrees.inspect(repo, record, 'dev'))).toBe('unpushed')
      goOn(repo, 'dev', record.branch)
      expect(worktreeUnsettled(await worktrees.inspect(repo, record, 'dev'))).toBeNull()
    })

    it('counts a merge into a branch made since from what was there', async () => {
      const repo = await makeRepo()
      const record = await makeWork(repo)
      git(record.path, 'push', '-q', 'origin', record.branch)
      git(`${repo}.git`, 'branch', 'next', 'main')
      git(repo, 'fetch', '-q', 'origin')
      expect(worktreeUnsettled(await worktrees.inspect(repo, record, 'next'))).toBe('unpushed')
      goOn(repo, 'next', record.branch)
      expect(worktreeUnsettled(await worktrees.inspect(repo, record, 'next'))).toBeNull()
    })

    it('counts a merge only while git tells since when the work goes', async () => {
      const repo = await makeRepo()
      const record = await makeWork(repo)
      land(repo, record.branch)
      const { gitDir } = (await verifyWorktreeDotGit(record.path, PLATFORM)) as { gitDir: string }
      const logs = [logOf(repo, `refs/heads/${record.branch}`), path.join(gitDir, 'logs', 'HEAD')]
      for (const log of logs) {
        const text = await readFile(log)
        await rm(log)
        // The other one still tells.
        expect(worktreeUnsettled(await worktrees.inspect(repo, record, 'dev'))).toBeNull()
        await writeFile(log, text)
      }
      for (const log of logs) await rm(log)
      expect(worktreeUnsettled(await worktrees.inspect(repo, record, 'dev'))).toBe('unpushed')
    })

    it('does not take a worktree made again for the beginning of its work', async () => {
      const repo = await makeRepo()
      const record = await makeWork(repo)
      goOn(repo, pushAs(record, 'landed'))
      git(repo, 'worktree', 'remove', record.path)
      const again = ['worktree', 'add', '-q', record.path, record.branch]
      gitAt(new Date(Date.now() + 3_600_000).toISOString(), repo, ...again)
      await rm(logOf(repo, `refs/heads/${record.branch}`))
      expect(worktreeUnsettled(await worktrees.inspect(repo, record, 'landed'))).toBe('unpushed')
    })

    it.each([
      ['what the remote has', 'refs/remotes/origin/dev^{commit}', 'git_error'],
      ['which remote there is', 'remote', 'conflict'],
    ])('deletes nothing when git cannot tell %s', async (_name, asked, code) => {
      const repo = await makeRepo()
      const record = await makeWork(repo)
      land(repo, record.branch)
      const state = await worktrees.inspect(repo, record, 'dev')
      expect(worktreeUnsettled(state)).toBeNull()
      const failing = createWorktreeGit({
        exec: async (file, args, options) =>
          args.at(-1) === asked
            ? { stdout: '', stderr: '', failure: 'timeout', message: '', code: null }
            : exec(file, args, options),
        platform: PLATFORM,
        homeDir: path.join(dir, 'home'),
      })
      await expect(
        failing.remove(repo, record, { ...settled, expected: state }),
      ).rejects.toMatchObject({ code })
      expect(await isThere(path.join(record.path, 'work.txt'))).toBe(true)
    })

    it('counts it in a task folder once every repository has it', async () => {
      const [repo, other] = [await makeRepo(), await makeRepo()]
      const record = await worktrees.create({
        projectPath: dir,
        text: 'both',
        ...base,
        repositories: [repo, other],
      })
      for (const entry of record.repositories!) await commit(entry.path, 'work.txt', 'x\n')
      land(repo, record.branch)
      expect(worktreeUnsettled(await worktrees.inspect(dir, record, 'dev'))).toBe('unpushed')
      land(other, record.branch)
      const state = await worktrees.inspect(dir, record, 'dev')
      expect(worktreeUnsettled(state)).toBeNull()
      await worktrees.remove(dir, record, { ...settled, expected: state })
      expect(await isThere(record.path)).toBe(false)
    })
  })

  describe('remembering merge checks', () => {
    let calls: string[][]
    let fail: string | null
    let counted: WorktreeGit

    beforeEach(() => {
      calls = []
      fail = null
      counted = createWorktreeGit({
        exec: async (file, args, options) => {
          calls.push([...args])
          if (args[0] === fail) {
            return { code: null, stdout: '', stderr: '', failure: 'timeout', message: 'timed out' }
          }
          return exec(file, args, options)
        },
        platform: PLATFORM,
        homeDir: path.join(dir, 'home'),
      })
    })

    const expensive = (): string[] =>
      calls
        .filter(([command]) => command === 'merge-tree' || command === 'cherry')
        .map((args) => args.join(' '))

    it('computes a pair of commits once, and again after a new commit', async () => {
      const record = await create('checked once')
      await commit(record.path, 'once.txt', 'once\n')
      // Two inspections at the same time share the checks as well.
      const [first, second] = await Promise.all([
        counted.inspect(project, record),
        counted.inspect(project, record),
      ])
      expect(first.merged).toBe(false)
      expect(second.merged).toBe(false)
      const pass = expensive()
      expect(pass.some((call) => call.startsWith('merge-tree'))).toBe(true)
      expect(pass.some((call) => call.startsWith('cherry'))).toBe(true)
      expect(new Set(pass).size).toBe(pass.length)

      expect((await counted.inspect(project, record)).merged).toBe(false)
      expect(expensive()).toEqual(pass)

      await commit(record.path, 'once.txt', 'twice\n')
      const head = git(record.path, 'rev-parse', 'HEAD').trim()
      expect((await counted.inspect(project, record)).merged).toBe(false)
      const added = expensive().slice(pass.length)
      expect(added.length).toBeGreaterThan(0)
      expect(added.every((call) => call.endsWith(head))).toBe(true)
    })

    it('recognizes a squash merge after remembering the branch as unmerged', async () => {
      const record = await create('squashed later')
      await commit(record.path, 'later.txt', 'later\n')
      expect((await counted.inspect(project, record)).merged).toBe(false)
      git(project, 'merge', '--squash', '-q', record.branch)
      git(project, 'commit', '-q', '-m', 'squash later')
      expect((await counted.inspect(project, record)).merged).toBe(true)
      const pass = expensive()
      expect((await counted.inspect(project, record)).merged).toBe(true)
      expect(expensive()).toEqual(pass)
    })

    it.each(['merge-tree', 'cherry'])('does not remember a %s that failed to run', async (name) => {
      const record = await create(`failed ${name}`)
      await commit(record.path, 'a.txt', `from ${name}\n`)
      const picked = git(record.path, 'rev-parse', 'HEAD').trim()
      // On the same parent the pick could be the very same commit, an ancestor.
      await commit(project, `beside-${name}.txt`, 'beside\n')
      git(project, 'cherry-pick', picked)
      if (name === 'cherry') await commit(project, 'a.txt', 'changed after the pick\n')
      fail = name
      const ran = (): number => calls.filter(([command]) => command === name).length
      await counted.inspect(project, record)
      const failed = ran()
      expect(failed).toBeGreaterThan(0)
      fail = null
      expect((await counted.inspect(project, record)).merged).toBe(true)
      expect(ran()).toBeGreaterThan(failed)
    })

    it('asks every target for the ancestor before any expensive check', async () => {
      const record = await create('ancestor first')
      await commit(record.path, 'ancestor.txt', 'ancestor\n')
      // Merged on the remote only: the local base, looked at first, is behind.
      git(project, 'push', '-q', 'origin', `${record.branch}:refs/heads/ahead`)
      const before = git(project, 'rev-parse', 'refs/remotes/origin/main').trim()
      git(project, 'update-ref', 'refs/remotes/origin/main', record.branch)
      try {
        expect((await counted.inspect(project, record)).merged).toBe(true)
        expect(expensive()).toEqual([])
      } finally {
        git(project, 'update-ref', 'refs/remotes/origin/main', before)
      }
    })
  })

  describe('a worktree whose folder is gone, or only out of reach', () => {
    const settled = { branch: 'delete', onlySettled: true } as const
    // Windows has no such rights, and they do not stop root.
    const withRights = it.skipIf(PLATFORM === 'win32' || process.getuid?.() === 0)
    let n = 0
    let repo: string
    /** Where worktrees go, as on a drive of its own. */
    let drive: string

    beforeEach(async () => {
      repo = await makeRepo('repo')
      drive = path.join(dir, `apart-${n}-drive`)
    })

    const makeRepo = async (name: string) => {
      const made = path.join(dir, `apart-${++n}-${name}`)
      await mkdir(made)
      git(made, 'init', '-q', '-b', 'main')
      await commit(made, 'a.txt', 'a\n')
      return made
    }
    const cut = (text: string, extra: Partial<Parameters<WorktreeGit['create']>[0]> = {}) =>
      worktrees.create({ projectPath: repo, text, ...base, root: drive, ...extra })
    const cutBoth = async (text: string, other: string, on = drive) =>
      cut(text, { projectPath: dir, repositories: [repo, other], root: on })
    /** The branches of the worktrees git has an entry for, whether it sees them or not. */
    const entries = (of = repo) => {
      const [, ...linked] = git(of, 'worktree', 'list', '--porcelain').trim().split('\n\n')
      return linked.map((entry) => /^branch refs\/heads\/(.+)$/m.exec(entry)?.[1]).sort()
    }
    const hasBranch = ({ branch }: WorktreeRecord, of = repo) =>
      git(of, 'branch', '--list', branch) !== ''
    /** Two worktrees on a drive that is not connected: one with a file, one with a commit. */
    const leaveOthers = async () => {
      const elsewhere = path.join(dir, `apart-${n}-elsewhere`)
      const dirty = await cut('with a file', { root: elsewhere })
      await writeFile(path.join(dirty.path, 'new.txt'), 'x\n')
      const ahead = await cut('with a commit', { root: elsewhere })
      await commit(ahead.path, 'work.txt', 'x\n')
      await rename(elsewhere, `${elsewhere}-away`)
      const branches = [dirty.branch, ahead.branch].sort()
      const back = async () => {
        await rename(`${elsewhere}-away`, elsewhere)
        expect(git(dirty.path, 'status', '--porcelain')).toBe('?? new.txt\n')
        expect(git(ahead.path, 'log', '-1', '--format=%s')).toBe('edit work.txt\n')
      }
      return { branches, back }
    }

    const outOfReach: [string, (record: WorktreeRecord) => Promise<() => Promise<void>>][] = [
      [
        'the folder it was in is away',
        async () => {
          await rename(drive, `${drive}-away`)
          return () => rename(`${drive}-away`, drive)
        },
      ],
      [
        'a file took the place of the folder it was in',
        async () => {
          await rename(drive, `${drive}-away`)
          await writeFile(drive, '')
          return async () => {
            await rm(drive)
            await rename(`${drive}-away`, drive)
          }
        },
      ],
      [
        'it is a link to a folder that is away',
        async (record) => {
          await rename(record.path, `${drive}-moved`)
          await symlink(`${drive}-away`, record.path)
          return async () => {
            await rm(record.path)
            await rename(`${drive}-moved`, record.path)
          }
        },
      ],
    ]
    // The folder a drive is mounted at stays, empty and closed to the user, while it is away.
    const closed: typeof outOfReach = [
      [
        'the folder it was in cannot be read',
        async () => {
          await chmod(drive, 0)
          return () => chmod(drive, 0o755)
        },
      ],
      [
        'the folder it was in is closed to the user',
        async (record) => {
          await rename(record.path, `${drive}-moved`)
          await chmod(drive, 0o555)
          return async () => {
            await chmod(drive, 0o755)
            await rename(`${drive}-moved`, record.path)
          }
        },
      ],
    ]

    const keeps = async (record: WorktreeRecord, hide: (typeof outOfReach)[0][1]) => {
      const project = record.repositories ? dir : repo
      const seen = await worktrees.inspect(project, record)
      expect(worktreeUnsettled(seen)).toBeNull()
      const unhide = await hide(record)
      try {
        const state = await worktrees.inspect(project, record)
        expect(state).toMatchObject({ exists: false, merged: true, outOfReach: true })
        expect(isWorktreeExternallyGone(state)).toBe(false)
        expect(worktreeUnsettled(state)).toBe('unknown')
        expect(worktreeUnsettled(state, true)).toBe('unknown')
        for (const expected of [seen, state]) {
          await expect(
            worktrees.remove(project, record, { ...settled, expected }),
          ).rejects.toMatchObject({ code: 'conflict' })
        }
      } finally {
        await unhide()
      }
      expect(await worktrees.inspect(project, record)).toEqual(seen)
      expect(entries()).toEqual([record.branch])
    }

    it.each(outOfReach)('keeps it while %s', async (_name, hide) => {
      await keeps(await cut('out of reach'), hide)
    })
    withRights.each(closed)('keeps it while %s', async (_name, hide) => {
      await keeps(await cut('out of reach'), hide)
    })
    it.each(outOfReach)('keeps a task folder while %s', async (_name, hide) => {
      await keeps(await cutBoth('out of reach', await makeRepo('other')), hide)
    })
    withRights.each(closed)('keeps a task folder while %s', async (_name, hide) => {
      await keeps(await cutBoth('out of reach', await makeRepo('other')), hide)
    })

    it('is out of reach together with its repository', async () => {
      const record = await cut('both away')
      await rename(drive, `${drive}-away`)
      await rename(repo, `${repo}-away`)
      const state = await worktrees.inspect(repo, record)
      expect(state).toMatchObject({ exists: false, branchExists: false, outOfReach: true })
      expect(worktreeUnsettled(state)).toBe('unknown')
    })

    it.each([
      ['a cleanup', settled],
      ['the user', { branch: 'delete' }],
    ] as const)('drops only its own entry when %s removes one that is gone', async (_by, how) => {
      const others = await leaveOthers()
      const record = await cut('gone')
      await rm(record.path, { recursive: true })
      const expected = await worktrees.inspect(repo, record)
      expect(expected).toMatchObject({ exists: false, branchExists: true, merged: true })
      expect(worktreeUnsettled(expected)).toBeNull()
      expect(await worktrees.remove(repo, record, { ...how, expected })).toEqual({
        branchDeleted: true,
      })
      expect(entries()).toEqual(others.branches)
      await others.back()
    })

    it.each<[string, (record: WorktreeRecord) => string]>([
      ['as a whole', (record) => record.path],
      ['in part', (record) => record.repositories![0]!.path],
    ])('drops only its own entries for a task folder that is gone %s', async (_name, gone) => {
      const others = await leaveOthers()
      const other = await makeRepo('other')
      const record = await cutBoth('gone', other)
      await rm(gone(record), { recursive: true })
      const expected = await worktrees.inspect(dir, record)
      expect(worktreeUnsettled(expected)).toBeNull()
      expect(await worktrees.remove(dir, record, { ...settled, expected })).toEqual({
        branchDeleted: true,
      })
      expect(await isThere(record.path)).toBe(false)
      expect(entries()).toEqual(others.branches)
      expect(entries(other)).toEqual([])
      await others.back()
    })

    it.each<[string, true | undefined, boolean]>([
      ['git dropped its entry and left some of the folder', undefined, false],
      ['an earlier removal left some of the folder', true, false],
      ['an earlier removal left some of a task folder', true, true],
    ])('drops no entry of others when %s', async (_name, finishLeftover, ofTwo) => {
      const others = await leaveOthers()
      const project = ofTwo ? dir : repo
      const record = ofTwo
        ? await cutBoth('left in part', await makeRepo('other'))
        : await cut('left in part')
      const { path: folder } = record.repositories?.[0] ?? record
      const expected = await worktrees.inspect(project, record)
      const leaveSome = async () => {
        // Drop just this registration while keeping the original folder and pointer.
        await rename(folder, folder + '-parked')
        git(repo, 'worktree', 'remove', folder)
        await rename(folder + '-parked', folder)
      }
      if (finishLeftover) await leaveSome()
      const busy = createWorktreeGit({
        exec: async (file, args, options) => {
          if (args.at(-1) !== folder) return exec(file, args, options)
          await leaveSome()
          const stderr = `error: failed to delete '${folder}': Directory not empty\n`
          return { stdout: '', stderr, failure: null, message: '', code: 255 }
        },
        platform: PLATFORM,
        homeDir: path.join(dir, 'home'),
        removeRetryDelaysMs: [],
      })
      expect(
        await busy.remove(project, record, {
          ...settled,
          ...(finishLeftover ? { finishLeftover } : {}),
          expected,
        }),
      ).toEqual({ branchDeleted: true })
      expect(await isThere(record.path)).toBe(false)
      expect(entries()).toEqual(others.branches)
      await others.back()
    })

    it('keeps a locked one that is gone, which the user may still remove', async () => {
      const record = await cut('locked')
      git(repo, 'worktree', 'lock', record.path)
      await rm(record.path, { recursive: true })
      const expected = await worktrees.inspect(repo, record)
      await expect(worktrees.remove(repo, record, { ...settled, expected })).rejects.toMatchObject({
        code: 'git_error',
        message: expect.stringContaining('locked'),
      })
      expect(entries()).toEqual([record.branch])
      expect(hasBranch(record)).toBe(true)
      expect(await worktrees.remove(repo, record, { branch: 'delete', expected })).toEqual({
        branchDeleted: false,
      })
      expect(entries()).toEqual([record.branch])
    })

    // Git 2.30 has neither -z nor the locked and prunable lines.
    function git230(changeList: (text: string) => string = (text) => text) {
      const commands: string[] = []
      const legacy = createWorktreeGit({
        exec: async (file, args, options) => {
          if (file !== 'git' || args[0] !== 'worktree') return exec(file, args, options)
          commands.push(args[1]!)
          if (args[1] !== 'list') return exec(file, args, options)
          if (args.includes('-z')) {
            return {
              code: 129,
              stderr: "error: unknown switch 'z'\n",
              stdout: '',
              failure: null,
              message: '',
            }
          }
          const result = await exec(file, args, options)
          const text = result.stdout.replace(/^(?:locked|prunable)(?: .*)?\r?\n/gm, '')
          return { ...result, stdout: changeList(text) }
        },
        platform: PLATFORM,
        homeDir: path.join(dir, 'home'),
      })
      return { legacy, commands }
    }

    it('keeps both clean task repositories when Git 2.30 omits the second lock', async () => {
      const record = await cutBoth('locked on old git', await makeRepo('other'))
      const [first, second] = record.repositories!
      git(second!.repo, 'worktree', 'lock', second!.path)
      const { legacy, commands } = git230()
      const expected = await legacy.inspect(dir, record)
      expect(worktreeUnsettled(expected)).toBeNull()
      for (const options of [settled, { branch: 'delete', confirmed: true }] as const) {
        await expect(legacy.remove(dir, record, { ...options, expected })).rejects.toMatchObject({
          code: 'git_error',
          message: expect.stringContaining('locked'),
        })
        expect(await isThere(path.join(first!.path, 'a.txt'))).toBe(true)
        expect(await isThere(path.join(second!.path, 'a.txt'))).toBe(true)
        expect(commands).not.toContain('remove')
      }
      git(second!.repo, 'worktree', 'unlock', second!.path)
      await legacy.remove(dir, record, { ...settled, expected })
      expect(await isThere(record.path)).toBe(false)
    })

    it('skips repository-wide prune when Git 2.30 reports no prunable entries', async () => {
      const record = await cut('offline on old git')
      await rename(drive, drive + '-away')
      const { legacy, commands } = git230()
      await legacy.prune(repo)
      expect(commands).not.toContain('prune')
      expect(entries()).toEqual([record.branch])
    })

    it('keeps Git 2.30 listings readable but refuses removal when a path disagrees', async () => {
      const record = await cut('disagreement')
      const other = await cut('other path')
      const reported = other.path.replaceAll('\\', '/')
      const { legacy, commands } = git230((text) => text.replace(reported, reported + '-moved'))
      const expected = await legacy.inspect(repo, record)
      expect(expected.exists).toBe(true)
      await expect(legacy.remove(repo, record, { ...settled, expected })).rejects.toMatchObject({
        code: 'git_error',
        message: expect.stringContaining('2.31'),
      })
      await expect(legacy.prune(repo)).rejects.toThrow('2.31')
      expect(commands).not.toContain('remove')
      expect(commands).not.toContain('prune')
      expect(await isThere(record.path)).toBe(true)
    })

    it('rejects an extra well-formed Git 2.30 entry embedded in a worktree path', async () => {
      if (PLATFORM === 'win32') return
      const record = await cut('duplicate')
      const fake = 'a\nHEAD ' + record.baseOid + '\ndetached\n\nworktree ' + record.path
      git(repo, 'worktree', 'add', '-q', '--detach', path.join(dir, fake))
      const { legacy, commands } = git230()
      await expect(legacy.prune(repo)).rejects.toThrow('2.31')
      expect(commands).not.toContain('prune')
      expect(await isThere(record.path)).toBe(true)
    })

    it.each([true, false])('keeps a task folder with a locked one (gone: %s)', async (gone) => {
      const other = await makeRepo('other')
      const record = await cutBoth('locked', other)
      const [first, last] = record.repositories!
      // Whichever of them is removed first, the other one is still there.
      for (const [locked, free] of [
        [first!, last!],
        [last!, first!],
      ]) {
        git(locked.repo, 'worktree', 'lock', locked.path)
        if (gone) await rename(locked.path, `${drive}-moved`)
        const expected = await worktrees.inspect(dir, record)
        expect(worktreeUnsettled(expected)).toBeNull()
        await expect(worktrees.remove(dir, record, { ...settled, expected })).rejects.toMatchObject(
          { code: 'git_error', message: expect.stringContaining('locked') },
        )
        expect(await isThere(path.join(free.path, 'a.txt'))).toBe(true)
        if (gone) await rename(`${drive}-moved`, locked.path)
        git(locked.repo, 'worktree', 'unlock', locked.path)
      }
      for (const of of [repo, other]) {
        expect(entries(of)).toEqual([record.branch])
        expect(hasBranch(record, of)).toBe(true)
      }
    })

    it('counts on git to find one that is gone by the path it lists, unless it is locked', async () => {
      const record = await cut('by its path')
      const alias = `${drive}-alias`
      await symlink(drive, alias)
      await rename(drive, `${drive}-away`)
      const drop = (folder: string) =>
        exec('git', ['worktree', 'remove', '--', folder], { cwd: repo, timeoutMs: 10_000 })
      const named = await drop(path.join(alias, path.basename(record.path)))
      expect(named).toMatchObject({ code: 128 })
      expect(named.stderr).toContain('is not a working tree')
      git(repo, 'worktree', 'lock', record.path)
      const locked = await drop(record.path)
      expect(locked).toMatchObject({ code: 128 })
      expect(locked.stderr).toContain('locked')
      expect(entries()).toEqual([record.branch])
      git(repo, 'worktree', 'unlock', record.path)
      expect(await drop(record.path)).toMatchObject({ code: 0 })
      expect(entries()).toEqual([])
    })
  })

  it('handles a folder deleted outside Kettu and a branch that is gone', async () => {
    const record: WorktreeRecord = await create('gone one')
    await rm(record.path, { recursive: true, force: true })
    const state = await worktrees.inspect(project, record)
    expect(state).toMatchObject({ exists: false, branchExists: true, uncommitted: 0 })
    expect(await worktrees.remove(project, record, { branch: 'keep', expected: state })).toEqual({
      branchDeleted: false,
    })
    git(project, 'branch', '-q', '-D', record.branch)
    await expect(worktrees.recreate(project, record)).rejects.toMatchObject({ code: 'not_found' })
  })

  describe('renaming a new branch', () => {
    const rename = (
      record: WorktreeRecord,
      slug: string,
      extra: Partial<Parameters<WorktreeGit['renameBranch']>[0]> = {},
    ) =>
      worktrees.renameBranch({
        projectPath: project,
        record,
        template: 'kettu/{slug}',
        slug,
        ...extra,
      })
    const current = (record: WorktreeRecord): string =>
      git(record.path, 'branch', '--show-current').trim()

    it('renames it with its worktree, keeping the folder', async () => {
      const record = await create('修复订阅里其他时区文章的日期')
      expect(record.branch).toMatch(/^kettu\/session-abcdef/)
      expect(await rename(record, 'Fix RSS feed timezones')).toBe('kettu/fix-rss-feed-timezones')
      expect(current(record)).toBe('kettu/fix-rss-feed-timezones')
      expect(git(project, 'branch', '--list', record.branch)).toBe('')
      expect(await isThere(record.path)).toBe(true)
      expect(git(project, 'worktree', 'list', '--porcelain')).toContain(
        'branch refs/heads/kettu/fix-rss-feed-timezones',
      )
    })

    it("fills the project's template", async () => {
      const record = await create('template one')
      const name = await rename(record, 'templated name', {
        template: '{type}/{issue}-{slug}',
        type: 'fix',
        issue: '12',
      })
      expect(name).toBe('fix/12-templated-name')
      expect(current(record)).toBe(name)
    })

    it('keeps only a slug of what the model wrote', async () => {
      const record = await create('hostile one')
      expect(await rename(record, '--force ../HEAD@{1} refs/heads/main')).toBe(
        'kettu/force-head-1-refs-heads-main',
      )
      expect(current(record)).toBe('kettu/force-head-1-refs-heads-main')
      const other = await create('nothing usable')
      for (const slug of ['', '修复登录', '---']) {
        expect(await rename(other, slug)).toBeNull()
        expect(current(other)).toBe(other.branch)
      }
    })

    it('moves past names taken locally, on a remote or by a pull request', async () => {
      git(project, 'branch', 'kettu/taken-local', 'main')
      const local = await create('local one')
      expect(await rename(local, 'taken local')).toBe('kettu/taken-local-2')
      git(project, 'push', '-q', 'origin', 'main:refs/heads/kettu/remote-only')
      git(project, 'fetch', '-q', 'origin')
      const remote = await create('remote one')
      expect(await rename(remote, 'remote only')).toBe('kettu/remote-only-2')
      const proposed = await create('proposed one')
      expect(
        await rename(proposed, 'proposed name', {
          takenByPullRequest: (name) => name === 'kettu/proposed-name',
        }),
      ).toBe('kettu/proposed-name-2')
    })

    it('keeps a name the model repeats, with or without a suffix', async () => {
      const record = await create('Repeat me')
      expect(await rename(record, 'repeat me')).toBeNull()
      const second = await create('Repeat me')
      expect(second.branch).toBe('kettu/repeat-me-2')
      expect(await rename(second, 'repeat me')).toBeNull()
      expect(current(second)).toBe('kettu/repeat-me-2')
    })

    it('never touches a branch that moved, was pushed or is proposed', async () => {
      const moved = await create('moved one')
      await commit(moved.path, 'moved.txt', 'x\n')
      expect(await rename(moved, 'new name')).toBeNull()
      expect(current(moved)).toBe(moved.branch)

      const upstream = await create('upstream one')
      git(upstream.path, 'push', '-q', '-u', 'origin', upstream.branch)
      git(project, 'update-ref', '-d', `refs/remotes/origin/${upstream.branch}`)
      expect(await rename(upstream, 'new name')).toBeNull()
      expect(current(upstream)).toBe(upstream.branch)

      const pushed = await create('pushed one')
      git(pushed.path, 'push', '-q', 'origin', pushed.branch)
      expect(await rename(pushed, 'new name')).toBeNull()
      expect(current(pushed)).toBe(pushed.branch)

      const proposed = await create('pull request one')
      expect(
        await rename(proposed, 'new name', {
          takenByPullRequest: (name) => name === proposed.branch,
        }),
      ).toBeNull()
      expect(current(proposed)).toBe(proposed.branch)

      expect(git(project, 'branch', '--list', 'kettu/new-name*')).toBe('')
    })

    it('never touches a branch its worktree left', async () => {
      const record = await create('switched one')
      git(record.path, 'switch', '-q', '-c', 'kettu/elsewhere')
      expect(await rename(record, 'new name')).toBeNull()
      expect(git(project, 'branch', '--list', record.branch)).not.toBe('')
      expect(current(record)).toBe('kettu/elsewhere')
    })
  })

  it('puts worktrees under the given root', async () => {
    const root = path.join(dir, 'chosen', 'root')
    const record = await create('rooted one', { root })
    expect(path.dirname(record.path)).toBe(root)
  })

  it.skipIf(PLATFORM === 'win32' || process.getuid?.() === 0)(
    'falls back to the home folder beside a read-only parent',
    async () => {
      const locked = path.join(dir, 'locked')
      await mkdir(path.join(locked, 'inner'), { recursive: true })
      await chmod(locked, 0o555)
      try {
        const root = await worktrees.rootFor(path.join(locked, 'inner'), null)
        expect(root).toMatch(
          new RegExp(`^${path.join(dir, 'home', '.yuyu', 'worktrees', 'inner-')}[0-9a-f]{8}$`),
        )
      } finally {
        await chmod(locked, 0o755)
      }
    },
  )

  describe('default branch resolution and WorktreeManager.createDefault (#3902, #7492)', () => {
    it('follows checked-out branch on create while defaultBase resolves origin/HEAD default branch, falling back cleanly on detached HEAD', async () => {
      const repoDir = path.join(dir, 'default-branch-dev')
      const remoteDir = path.join(dir, 'default-branch-dev-origin.git')
      const peerDir = path.join(dir, 'default-branch-dev-peer')
      await mkdir(repoDir, { recursive: true })
      git(repoDir, 'init', '-q', '-b', 'dev')
      await commit(repoDir, 'base.txt', 'v1\n')
      const devV1 = git(repoDir, 'rev-parse', 'dev').trim()

      git(dir, 'init', '-q', '--bare', remoteDir)
      git(repoDir, 'remote', 'add', 'origin', remoteDir)
      git(repoDir, 'push', '-q', '-u', 'origin', 'dev')
      git(repoDir, 'remote', 'set-head', 'origin', 'dev')

      // Switch checkout to a feature branch with its own commit so HEAD != dev.
      git(repoDir, 'switch', '-q', '-c', 'feat/user-wip')
      await commit(repoDir, 'wip.txt', 'wip\n')
      const wipOid = git(repoDir, 'rev-parse', 'HEAD').trim()
      expect(wipOid).not.toBe(devV1)

      // 1. defaultBase resolves origin/HEAD ('dev'), while create without base follows checked-out branch ('feat/user-wip').
      expect(await worktrees.defaultBase(repoDir)).toBe('dev')
      const fromCheckedOut = await worktrees.create({
        projectPath: repoDir,
        root: null,
        template: 'kettu/{slug}',
        text: 'from checked out branch',
      })
      expect(fromCheckedOut.base).toBe('feat/user-wip')
      expect(fromCheckedOut.baseOid).toBe(wipOid)
      expect(git(fromCheckedOut.path, 'rev-parse', 'HEAD').trim()).toBe(wipOid)

      // 2. When HEAD is detached, create without base falls back cleanly to default branch.
      git(repoDir, 'checkout', '-q', '--detach', wipOid)
      const fromDetached = await worktrees.create({
        projectPath: repoDir,
        root: null,
        template: 'kettu/{slug}',
        text: 'from detached fallback',
      })
      expect(fromDetached.base).toBe('dev')
      expect(fromDetached.baseOid).toBe(devV1)
      expect(git(fromDetached.path, 'rev-parse', 'HEAD').trim()).toBe(devV1)

      // 3. Remote origin/dev moves ahead while local dev stays stale: detached fallback picks origin/dev.
      git(dir, 'clone', '-q', '-b', 'dev', remoteDir, peerDir)
      await commit(peerDir, 'base.txt', 'v2-from-remote\n')
      git(peerDir, 'push', '-q', 'origin', 'dev')
      git(repoDir, 'fetch', '-q', 'origin')
      const originDevV2 = git(repoDir, 'rev-parse', 'refs/remotes/origin/dev').trim()
      expect(originDevV2).not.toBe(devV1)

      expect(await worktrees.defaultBase(repoDir)).toBe('origin/dev')
      const fromRemote = await worktrees.create({
        projectPath: repoDir,
        root: null,
        template: 'kettu/{slug}',
        text: 'from remote dev',
      })
      expect(fromRemote.base).toBe('origin/dev')
      expect(fromRemote.baseOid).toBe(originDevV2)
      expect(git(fromRemote.path, 'rev-parse', 'HEAD').trim()).toBe(originDevV2)

      // 4. Local dev advances ahead of origin/dev (unpushed commit): defaultBase and detached fallback pick local dev.
      git(repoDir, 'switch', '-q', 'dev')
      git(repoDir, 'merge', '-q', '--ff-only', 'origin/dev')
      await commit(repoDir, 'local.txt', 'v3-local\n')
      const localDevV3 = git(repoDir, 'rev-parse', 'dev').trim()
      git(repoDir, 'checkout', '-q', '--detach', wipOid)

      expect(await worktrees.defaultBase(repoDir)).toBe('dev')
      const fromAheadLocal = await worktrees.create({
        projectPath: repoDir,
        root: null,
        template: 'kettu/{slug}',
        text: 'from ahead local dev',
      })
      expect(fromAheadLocal.base).toBe('dev')
      expect(fromAheadLocal.baseOid).toBe(localDevV3)
    })

    it('falls back to main, master, sole remote HEAD, or current branch, and returns null outside committed repos', async () => {
      // Local-only repo with main while checked out to dev branch: defaultBase stays main, create follows dev.
      const localMain = path.join(dir, 'local-main-only')
      await mkdir(localMain, { recursive: true })
      git(localMain, 'init', '-q', '-b', 'main')
      await commit(localMain, 'a.txt', 'main\n')
      const mainOid = git(localMain, 'rev-parse', 'main').trim()
      git(localMain, 'switch', '-q', '-c', 'dev')
      await commit(localMain, 'b.txt', 'dev\n')
      const devOid = git(localMain, 'rev-parse', 'dev').trim()
      expect(await worktrees.defaultBase(localMain)).toBe('main')
      const devWt = await worktrees.create({
        projectPath: localMain,
        root: null,
        template: 'kettu/{slug}',
        text: 'local dev wt',
      })
      expect(devWt.base).toBe('dev')
      expect(devWt.baseOid).toBe(devOid)
      // Detached HEAD falls back to main.
      git(localMain, 'checkout', '-q', '--detach', devOid)
      const mainWt = await worktrees.create({
        projectPath: localMain,
        root: null,
        template: 'kettu/{slug}',
        text: 'local main detached wt',
      })
      expect(mainWt.base).toBe('main')
      expect(mainWt.baseOid).toBe(mainOid)

      // Local-only repo with master while checked out to feature branch.
      const localMaster = path.join(dir, 'local-master-only')
      await mkdir(localMaster, { recursive: true })
      git(localMaster, 'init', '-q', '-b', 'master')
      await commit(localMaster, 'a.txt', 'master\n')
      git(localMaster, 'switch', '-q', '-c', 'feat/branch')
      await commit(localMaster, 'b.txt', 'feat\n')
      expect(await worktrees.defaultBase(localMaster)).toBe('master')

      // Sole non-origin remote with upstream/HEAD -> upstream/trunk.
      const soleRemote = path.join(dir, 'sole-remote-repo')
      const upstreamBare = path.join(dir, 'sole-remote-upstream.git')
      await mkdir(soleRemote, { recursive: true })
      git(soleRemote, 'init', '-q', '-b', 'trunk')
      await commit(soleRemote, 'a.txt', 'trunk\n')
      git(dir, 'init', '-q', '--bare', upstreamBare)
      git(soleRemote, 'remote', 'add', 'upstream', upstreamBare)
      git(soleRemote, 'push', '-q', '-u', 'upstream', 'trunk')
      git(soleRemote, 'remote', 'set-head', 'upstream', 'trunk')
      git(soleRemote, 'switch', '-q', '-c', 'feat/wip')
      await commit(soleRemote, 'b.txt', 'wip\n')
      expect(await worktrees.defaultBase(soleRemote)).toBe('trunk')

      // Local-only repo with a custom sole branch (no main/master).
      const customOnly = path.join(dir, 'custom-branch-only')
      await mkdir(customOnly, { recursive: true })
      git(customOnly, 'init', '-q', '-b', 'develop')
      await commit(customOnly, 'a.txt', 'dev\n')
      expect(await worktrees.defaultBase(customOnly)).toBe('develop')

      // Unborn repository (no commits) and plain non-Git directory both return null.
      const unborn = path.join(dir, 'unborn-repo')
      await mkdir(unborn, { recursive: true })
      git(unborn, 'init', '-q', '-b', 'main')
      expect(await worktrees.defaultBase(unborn)).toBeNull()

      const plain = path.join(dir, 'plain-dir')
      await mkdir(plain, { recursive: true })
      expect(await worktrees.defaultBase(plain)).toBeNull()
    })

    it('WorktreeManager.createDefault returns null for plain/unborn folders, follows checked-out branch per repo, supports explicit base, and falls back on detached HEAD', async () => {
      const plain = path.join(dir, 'mgr-plain')
      const unborn = path.join(dir, 'mgr-unborn')
      const ws = path.join(dir, 'mgr-multi')
      const repoA = path.join(ws, 'api')
      const repoB = path.join(ws, 'web')
      await mkdir(plain, { recursive: true })
      await mkdir(unborn, { recursive: true })
      await mkdir(repoA, { recursive: true })
      await mkdir(repoB, { recursive: true })
      git(unborn, 'init', '-q', '-b', 'main')

      git(repoA, 'init', '-q', '-b', 'main')
      await commit(repoA, 'a.txt', 'main\n')
      const mainOidA = git(repoA, 'rev-parse', 'main').trim()
      git(repoA, 'switch', '-q', '-c', 'dev')
      await commit(repoA, 'dev-a.txt', 'dev\n')
      const devOidA = git(repoA, 'rev-parse', 'dev').trim()

      git(repoB, 'init', '-q', '-b', 'main')
      await commit(repoB, 'b.txt', 'main\n')
      const mainOidB = git(repoB, 'rev-parse', 'main').trim()
      const bareB = path.join(dir, 'mgr-multi-web.git')
      git(dir, 'init', '-q', '--bare', bareB)
      git(repoB, 'remote', 'add', 'origin', bareB)
      git(repoB, 'push', '-q', '-u', 'origin', 'main')
      git(repoB, 'remote', 'set-head', 'origin', 'main')
      git(repoB, 'switch', '-q', '-c', 'release/v2')
      await commit(repoB, 'rel-b.txt', 'rel\n')
      const relOidB = git(repoB, 'rev-parse', 'release/v2').trim()
      // Detach HEAD on repoB so it must fall back to repoB's default branch (`main`).
      git(repoB, 'checkout', '-q', '--detach', relOidB)

      const wsReal = await realpath(ws)
      const repoAReal = await realpath(repoA)
      const repoBReal = await realpath(repoB)
      const manager = new WorktreeManager({
        git: worktrees,
        platform: PLATFORM,
        settings: () => ({
          branchTemplate: 'kettu/{slug}',
          copy: [],
          setup: null,
          waitForSetup: false,
        }),
        root: () => null,
        projectRepositories: async (target) => {
          if (target === plain) return { projectRoot: plain, repositories: [] }
          if (target === unborn) return { projectRoot: unborn, repositories: [unborn] }
          if (target === wsReal) {
            return { projectRoot: wsReal, repositories: [repoAReal, repoBReal] }
          }
          return null
        },
        env: async () => ({ ...process.env, ...ENV }),
        log: () => {},
      })

      expect(await manager.createDefault(plain, { text: 'plain' })).toBeNull()
      expect(await manager.createDefault(unborn, { text: 'unborn' })).toBeNull()

      // Default: repoA follows checked-out `dev`, repoB (detached HEAD) falls back to `main`.
      const multi = await manager.createDefault(wsReal, { text: 'bot multi fix' })
      expect(multi).not.toBeNull()
      expect(multi!.repositories).toHaveLength(2)
      const entryA = multi!.repositories!.find((r) => r.repo === repoAReal)
      const entryB = multi!.repositories!.find((r) => r.repo === repoBReal)
      expect(entryA?.base).toBe('dev')
      expect(entryA?.baseOid).toBe(devOidA)
      expect(entryB?.base).toBe('main')
      expect(entryB?.baseOid).toBe(mainOidB)

      // Explicit base overrides checked-out branch (`main` on repoA, `release/v2` on repoB).
      const explicitMain = await manager.createDefault(wsReal, {
        text: 'explicit main override',
        base: 'main',
        repositories: [repoAReal],
      })
      expect(explicitMain?.repositories?.[0]).toMatchObject({
        repo: repoAReal,
        base: 'main',
        baseOid: mainOidA,
      })

      // Nonexistent or unsafe explicit base is rejected cleanly instead of silently falling back.
      await expect(
        manager.createDefault(wsReal, {
          text: 'bad explicit base',
          base: 'does-not-exist',
          repositories: [repoAReal],
        }),
      ).rejects.toMatchObject({ code: 'invalid_params' })
      await expect(
        manager.createDefault(wsReal, {
          text: 'unsafe explicit base',
          base: '--all',
          repositories: [repoAReal],
        }),
      ).rejects.toMatchObject({ code: 'invalid_params' })
      await expect(
        manager.createDefault(wsReal, {
          text: 'range explicit base',
          base: 'main..dev',
          repositories: [repoAReal],
        }),
      ).rejects.toMatchObject({ code: 'invalid_params' })
    })

    it('treats missing repository + worktree directories as gone on inspect and remove (#7492)', async () => {
      const ephemeral = path.join(dir, 'ephemeral-repo')
      await mkdir(ephemeral, { recursive: true })
      git(ephemeral, 'init', '-q', '-b', 'dev')
      await commit(ephemeral, 'x.txt', 'v1\n')
      const record = await worktrees.create({
        projectPath: ephemeral,
        root: null,
        template: 'kettu/{slug}',
        text: 'ephemeral task',
      })
      expect(record.base).toBe('dev')

      // Externally remove both the worktree folder and rename/delete the repo folder.
      await rm(record.path, { recursive: true, force: true })
      await rm(ephemeral, { recursive: true, force: true })

      const state = await worktrees.inspect(ephemeral, record)
      expect(state).toEqual({
        exists: false,
        branchExists: false,
        head: null,
        uncommitted: 0,
        unpushed: 0,
        merged: false,
        unreachable: true,
      })
      const removed = await worktrees.remove(ephemeral, record, {
        branch: 'discard',
        expected: state,
        confirmed: true,
      })
      expect(removed).toEqual({ branchDeleted: true })
    })
  })

  it('Git 登记和分支已移除但 Kettu 托管目录仍残留时，inspect 报告存在且 remove 可安全重试清理，同时保护外部无关目录 (#4066)', async () => {
    const record = await create('leftover recovery')
    // 模拟 Windows EBUSY 半完成态：Git 已注销登记并删掉分支，但磁盘上工作树目录与文件仍残留。
    const savedPath = record.path
    git(project, 'worktree', 'remove', '--force', savedPath)
    git(project, 'branch', '-D', record.branch)
    await mkdir(path.join(savedPath, 'node_modules'), { recursive: true })
    await writeFile(path.join(savedPath, 'node_modules', 'pkg.json'), '{}')

    const state = await worktrees.inspect(project, record)
    expect(state).toMatchObject({ exists: true, branchExists: false, uncommitted: 1 })

    const removed = await worktrees.remove(project, record, {
      branch: 'delete',
      expected: state,
      confirmed: true,
    })
    expect(removed).toEqual({ branchDeleted: true })
    expect(await isThere(savedPath)).toBe(false)

    // 指向非 Kettu 托管目录的外部目录仍必须拒绝删除，防止误删。
    const outside = path.join(dir, 'unrelated-outside-folder')
    await mkdir(outside, { recursive: true })
    await writeFile(path.join(outside, 'keep.txt'), 'safe')
    const forged: WorktreeRecord = { ...record, path: outside }
    const forgedState = await worktrees.inspect(project, forged)
    expect(forgedState.exists).toBe(false)
    await expect(
      worktrees.remove(project, forged, {
        branch: 'keep',
        expected: { ...forgedState, exists: true },
      }),
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(await isThere(path.join(outside, 'keep.txt'))).toBe(true)
  })

  it('git worktree remove 遇到短暂 EBUSY 后自动退避重试成功 (#4066)', async () => {
    const record = await create('retry busy')
    const state = await worktrees.inspect(project, record)
    let removeAttempts = 0
    const retryableWorktrees = createWorktreeGit({
      exec: async (cmd, args, opts) => {
        if (cmd === 'git' && args.includes('worktree') && args.includes('remove')) {
          removeAttempts += 1
          if (removeAttempts < 3) {
            return {
              stdout: '',
              stderr: "error: failed to delete '" + record.path + "': Permission denied",
              code: 128,
              signal: null,
              failure: null,
              message: '',
            }
          }
        }
        return exec(cmd, args, opts)
      },
      platform: PLATFORM,
      homeDir: path.join(dir, 'home'),
      removeRetryDelaysMs: [1, 1, 1],
    })

    const result = await retryableWorktrees.remove(project, record, {
      branch: 'delete',
      expected: state,
    })
    expect(removeAttempts).toBe(3)
    expect(result).toEqual({ branchDeleted: true })
    expect(await isThere(record.path)).toBe(false)
  })

  describe('resolveLinkedWorktree', () => {
    it('retries a main repository listing failure without assuming registration', async () => {
      const folder = path.join(dir, 'verify-main')
      git(project, 'worktree', 'add', '--detach', folder, 'HEAD')
      let attempts = 0
      let timeouts = 1
      let registered = true
      const lookup = createWorktreeGit({
        exec: async (cmd, args, opts) => {
          if (opts.cwd === project && args[0] === 'worktree' && args[1] === 'list') {
            attempts++
            if (timeouts-- > 0) {
              return {
                code: null,
                stdout: '',
                stderr: '',
                failure: 'timeout',
                message: 'timed out',
              }
            }
            if (!registered) {
              const result = await exec(cmd, args, opts)
              return { ...result, stdout: '' }
            }
          }
          return exec(cmd, args, opts)
        },
        platform: PLATFORM,
        homeDir: path.join(dir, 'home'),
      })
      await expect(lookup.resolveLinkedWorktree(folder)).resolves.toMatchObject({
        kind: 'linked_worktree',
        mainRepoPath: project,
      })
      expect(attempts).toBe(2)
      timeouts = 3
      await expect(lookup.resolveLinkedWorktree(folder)).rejects.toMatchObject({
        code: 'git_error',
        message: expect.stringContaining('git worktree list'),
      })
      expect(attempts).toBe(4)
      timeouts = 0
      registered = false
      await expect(lookup.resolveLinkedWorktree(folder)).resolves.toMatchObject({
        kind: 'invalid',
        reason: expect.stringContaining('not registered'),
      })
      expect(attempts).toBe(5)
    })

    it('resolves a real linked worktree, its subdir, and detached HEAD via Git metadata', async () => {
      const wtDir = path.join(dir, 'external-wt')
      git(project, 'worktree', 'add', '-b', 'feat/handover', wtDir)
      const canonicalWt = await realpath(wtDir)
      const subDir = path.join(canonicalWt, 'nested', 'sub')
      await mkdir(subDir, { recursive: true })
      await writeFile(path.join(canonicalWt, 'uncommitted.txt'), 'keep me\n')

      const resolved = await worktrees.resolveLinkedWorktree(wtDir)
      expect(resolved.kind).toBe('linked_worktree')
      if (resolved.kind !== 'linked_worktree') throw new Error('expected linked_worktree')
      expect(resolved.mainRepoPath).toBe(project)
      expect(resolved.worktreePath).toBe(canonicalWt)
      expect(resolved.requestedPath).toBe(canonicalWt)
      expect(resolved.branch).toBe('feat/handover')
      expect(resolved.headOid).toMatch(/^[0-9a-f]{40}$/)
      expect(resolved.baseOid).toMatch(/^[0-9a-f]{40}$/)
      expect(resolved.bareMain).toBe(false)

      const subResolved = await worktrees.resolveLinkedWorktree(subDir)
      expect(subResolved.kind).toBe('linked_worktree')
      if (subResolved.kind !== 'linked_worktree') throw new Error('expected linked_worktree')
      expect(subResolved.mainRepoPath).toBe(project)
      expect(subResolved.worktreePath).toBe(canonicalWt)
      expect(subResolved.requestedPath).toBe(await realpath(subDir))
      expect(subResolved.branch).toBe('feat/handover')

      // Detached HEAD worktree 也应被识别为有效 linked worktree（branch 为 null，headOid/baseOid 有效）。
      const detachedDir = path.join(dir, 'detached-wt')
      git(project, 'worktree', 'add', '--detach', detachedDir, 'HEAD')
      const detachedResolved = await worktrees.resolveLinkedWorktree(detachedDir)
      expect(detachedResolved.kind).toBe('linked_worktree')
      if (detachedResolved.kind !== 'linked_worktree') throw new Error('expected linked_worktree')
      expect(detachedResolved.mainRepoPath).toBe(project)
      expect(detachedResolved.worktreePath).toBe(await realpath(detachedDir))
      expect(detachedResolved.branch).toBeNull()
      expect(detachedResolved.headOid).toMatch(/^[0-9a-f]{40}$/)
      expect(detachedResolved.baseOid).toMatch(/^[0-9a-f]{40}$/)
    })

    it('returns not_linked_worktree for main repos, plain folders, independent clones, and submodules', async () => {
      // 主仓自身不是 linked worktree。
      expect(await worktrees.resolveLinkedWorktree(project)).toEqual({
        kind: 'not_linked_worktree',
      })

      // 即使路径命名类似 `<project>-worktrees/kettu-fake`，无真实 Git 元数据时绝不猜测改绑。
      const lookalikeDir = path.join(dir, 'app-worktrees', 'kettu-fake')
      await mkdir(lookalikeDir, { recursive: true })
      expect(await worktrees.resolveLinkedWorktree(lookalikeDir)).toEqual({
        kind: 'not_linked_worktree',
      })

      // 即使把独立 Git 仓库放在 `app-worktrees/` 下，它仍是主仓而非 linked worktree。
      const independentClone = path.join(dir, 'app-worktrees', 'independent-repo')
      await mkdir(independentClone, { recursive: true })
      git(independentClone, 'init', '-q', '-b', 'main')
      await commit(independentClone, 'file.txt', 'independent\n')
      expect(await worktrees.resolveLinkedWorktree(independentClone)).toEqual({
        kind: 'not_linked_worktree',
      })

      // Git submodule 的 `.git` 文件指向 `.git/modules/...`（gitDir === commonDir），绝不误判为 linked worktree。
      const subOrigin = path.join(dir, 'sub-origin')
      await mkdir(subOrigin, { recursive: true })
      git(subOrigin, 'init', '-q', '-b', 'main')
      await commit(subOrigin, 'lib.txt', 'lib\n')
      git(project, '-c', 'protocol.file.allow=always', 'submodule', 'add', subOrigin, 'vendor')
      expect(await worktrees.resolveLinkedWorktree(path.join(project, 'vendor'))).toEqual({
        kind: 'not_linked_worktree',
      })
    })

    it('returns invalid for broken .git worktree pointers and unregistered moved worktrees', async () => {
      // 断裂的 `.git` worktree 指针文件。
      const brokenDir = path.join(dir, 'app-worktrees', 'broken-wt')
      await mkdir(brokenDir, { recursive: true })
      await writeFile(
        path.join(brokenDir, '.git'),
        `gitdir: ${path.join(project, '.git', 'worktrees', 'does-not-exist')}\n`,
      )
      const broken = await worktrees.resolveLinkedWorktree(brokenDir)
      expect(broken.kind).toBe('invalid')

      // Broken linked worktree of a submodule (`.../.git/modules/vendor/worktrees/...`) must be invalid.
      const brokenSubWt = path.join(dir, 'app-worktrees', 'broken-sub-wt')
      await mkdir(brokenSubWt, { recursive: true })
      await writeFile(
        path.join(brokenSubWt, '.git'),
        `gitdir: ${path.join(project, '.git', 'modules', 'vendor', 'worktrees', 'does-not-exist')}\n`,
      )
      expect((await worktrees.resolveLinkedWorktree(brokenSubWt)).kind).toBe('invalid')

      // Broken submodule inside a linked worktree (`.../.git/worktrees/wt/modules/vendor`) is not a linked worktree.
      const brokenSubInWt = path.join(dir, 'app-worktrees', 'broken-sub-in-wt')
      await mkdir(brokenSubInWt, { recursive: true })
      await writeFile(
        path.join(brokenSubInWt, '.git'),
        `gitdir: ${path.join(project, '.git', 'worktrees', 'wt-1', 'modules', 'does-not-exist')}\n`,
      )
      expect(await worktrees.resolveLinkedWorktree(brokenSubInWt)).toEqual({
        kind: 'not_linked_worktree',
      })

      // 被手动移动脱离主仓 `git worktree list` 登记的目录。
      const origWt = path.join(dir, 'orig-wt')
      const movedWt = path.join(dir, 'moved-wt')
      git(project, 'worktree', 'add', '-b', 'feat/moved', origWt)
      await mkdir(movedWt, { recursive: true })
      await writeFile(path.join(movedWt, '.git'), await readFile(path.join(origWt, '.git'), 'utf8'))
      const moved = await worktrees.resolveLinkedWorktree(movedWt)
      expect(moved.kind).toBe('invalid')
    })

    it('normalizes Windows drive-letter casing, separators, and trailing slashes', async () => {
      const headSha = '1'.repeat(40)
      const baseSha = '2'.repeat(40)
      const winWorktrees = createWorktreeGit({
        platform: 'win32',
        homeDir: 'C:\\Users\\dev',
        realpath: async (value) => value,
        readDotGitPointer: async () => null,
        exec: async (_cmd, args) => {
          if (args[0] === 'rev-parse' && args.includes('--git-common-dir')) {
            return {
              stdout: [
                'D:/work/sample-worktrees/kettu-task',
                'D:/work/sample/.git/worktrees/kettu-task',
                'D:/work/sample/.git',
              ].join('\n'),
              stderr: '',
              code: 0,
              signal: null,
              failure: null,
              message: '',
            }
          }
          if (args[0] === 'worktree' && args[1] === 'list') {
            return {
              stdout: [
                'worktree D:/work/sample',
                `HEAD ${baseSha}`,
                'branch refs/heads/main',
                '',
                'worktree D:/work/sample-worktrees/kettu-task',
                `HEAD ${headSha}`,
                'branch refs/heads/kettu/task',
                '',
              ].join('\0'),
              stderr: '',
              code: 0,
              signal: null,
              failure: null,
              message: '',
            }
          }
          if (args[0] === 'rev-parse' && args[1] === '--is-inside-work-tree') {
            return {
              stdout: 'true\n',
              stderr: '',
              code: 0,
              signal: null,
              failure: null,
              message: '',
            }
          }
          if (args[0] === 'remote') {
            return { stdout: '', stderr: '', code: 0, signal: null, failure: null, message: '' }
          }
          if (args[0] === 'rev-parse' && args.includes('refs/heads/main^{commit}')) {
            return {
              stdout: `${baseSha}\n`,
              stderr: '',
              code: 0,
              signal: null,
              failure: null,
              message: '',
            }
          }
          if (args[0] === 'merge-base') {
            return {
              stdout: `${baseSha}\n`,
              stderr: '',
              code: 0,
              signal: null,
              failure: null,
              message: '',
            }
          }
          return { stdout: '', stderr: '', code: 1, signal: null, failure: null, message: '' }
        },
      })

      const resolved = await winWorktrees.resolveLinkedWorktree(
        'd:/Work/Sample-Worktrees/Kettu-Task/',
      )
      expect(resolved).toEqual({
        kind: 'linked_worktree',
        mainRepoPath: 'D:\\work\\sample',
        worktreePath: 'D:\\work\\sample-worktrees\\kettu-task',
        requestedPath: 'd:\\Work\\Sample-Worktrees\\Kettu-Task',
        branch: 'kettu/task',
        headOid: headSha,
        base: 'main',
        baseOid: baseSha,
        bareMain: false,
      })
    })
  })

  describe('worktree .git integrity and Windows path handling (#6237)', () => {
    it('parses gitdir pointers with BOM/CRLF and normalizes Windows, relative, and MSYS paths', () => {
      expect(
        parseDotGitPointer('\uFEFFgitdir: C:\\Users\\dev\\repo\\.git\\worktrees\\step-3\r\n'),
      ).toBe('C:\\Users\\dev\\repo\\.git\\worktrees\\step-3')
      expect(parseDotGitPointer('not a gitdir file\n')).toBeNull()

      expect(
        resolveGitPath(
          'C:\\Users\\dev\\repo-worktrees\\step-3',
          'C:/Users/dev/repo/.git/worktrees/step-3',
          'win32',
        ),
      ).toBe('C:\\Users\\dev\\repo\\.git\\worktrees\\step-3')
      expect(
        resolveGitPath(
          'C:\\Users\\dev\\repo-worktrees\\step-3',
          '/c/Users/dev/repo/.git/worktrees/step-3',
          'win32',
        ),
      ).toBe('C:\\Users\\dev\\repo\\.git\\worktrees\\step-3')
      expect(
        resolveGitPath(
          'C:\\Users\\dev\\repo-worktrees\\step-3',
          '../../repo/.git/worktrees/step-3',
          'win32',
        ),
      ).toBe('C:\\Users\\dev\\repo\\.git\\worktrees\\step-3')
    })

    it('places subdirectory single-repo worktrees beside the repo root with valid .git and mapped cwd', async () => {
      const subDir = path.join(project, 'packages', 'web')
      await mkdir(subDir, { recursive: true })
      await commit(project, path.join('packages', 'web', 'index.ts'), 'export const ok = true\n')

      const record = await worktrees.create({
        projectPath: subDir,
        text: 'Subdir workflow step',
        ...base,
      })
      expect(path.dirname(record.path)).toBe(path.join(dir, 'project-worktrees'))
      expect(record.cwd).toBe(path.join(record.path, 'packages', 'web'))
      expect(await worktrees.isIntact!(record)).toBe(true)
      expect((await verifyWorktreeDotGit(record.path, PLATFORM)).ok).toBe(true)
      expect(git(record.cwd!, 'rev-parse', '--is-inside-work-tree').trim()).toBe('true')
    })

    it('detects missing .git metadata via isIntact and cleans broken leftover dirs on recreate', async () => {
      const record = await create('Missing dotgit recovery')
      expect(await worktrees.isIntact!(record)).toBe(true)

      // Simulate a corrupted Windows worktree where the directory remains on disk without .git.
      await rm(path.join(record.path, '.git'), { force: true })
      expect(await isThere(record.path)).toBe(true)
      expect(await worktrees.isIntact!(record)).toBe(false)

      await worktrees.recreate(project, record)
      expect(await worktrees.isIntact!(record)).toBe(true)
      expect(git(record.path, 'branch', '--show-current').trim()).toBe(record.branch)
    })

    it('rejects and rolls back when git worktree add leaves a folder missing .git metadata', async () => {
      const brokenGit = createWorktreeGit({
        exec: async (cmd, args, opts) => {
          if (cmd === 'git' && args.includes('worktree') && args.includes('add')) {
            const sep = args.indexOf('--')
            const folder = sep >= 0 ? args[sep + 1] : undefined
            if (folder) await mkdir(folder, { recursive: true })
            return { stdout: '', stderr: '', code: 0, signal: null, failure: null, message: '' }
          }
          return exec(cmd, args, opts)
        },
        platform: PLATFORM,
        homeDir: path.join(dir, 'home'),
        removeRetryDelaysMs: [1],
      })

      await expect(
        brokenGit.create({
          projectPath: project,
          text: 'Broken dotgit checkout',
          ...base,
        }),
      ).rejects.toMatchObject({ code: 'git_error' })

      const entries = git(project, 'worktree', 'list', '--porcelain')
      expect(entries).not.toContain('broken-dotgit-checkout')
    })

    it('copies local files and runs setup in record.cwd for subdirectory single-repo worktrees (#7676)', async () => {
      const monoRoot = path.join(dir, 'subdir-mono-setup')
      const subDir = path.join(monoRoot, 'packages', 'web')
      await mkdir(path.join(subDir, 'scripts'), { recursive: true })
      git(monoRoot, 'init', '-q', '-b', 'main')
      await commit(monoRoot, 'root.txt', 'root\n')
      await commit(
        monoRoot,
        path.join('packages', 'web', 'scripts', 'setup.mjs'),
        [
          "import { readFileSync, realpathSync, writeFileSync } from 'node:fs'",
          'writeFileSync(',
          "  'setup-result.json',",
          '  JSON.stringify({',
          '    cwd: realpathSync(process.cwd()),',
          "    envFile: readFileSync('.env', 'utf8'),",
          '    wtPath: process.env.KETTU_WORKTREE_PATH,',
          '    wtRoot: process.env.KETTU_WORKTREE_ROOT,',
          '    projectPath: process.env.KETTU_PROJECT_PATH,',
          '    repos: process.env.KETTU_WORKTREE_REPOSITORIES,',
          '  }),',
          ')',
          '',
        ].join('\n'),
      )
      await writeFile(path.join(subDir, '.worktreeinclude'), '.env\n')
      await writeFile(path.join(subDir, '.env'), 'WEB_ENV=1\n')

      const subReal = await realpath(subDir)
      const manager = new WorktreeManager({
        git: worktrees,
        platform: PLATFORM,
        settings: () => ({
          branchTemplate: 'kettu/{slug}',
          copy: [],
          setup: `"${process.execPath}" scripts/setup.mjs`,
          waitForSetup: true,
        }),
        root: () => null,
        env: async () => ({
          ...process.env,
          ...ENV,
          ...(PLATFORM === 'win32' ? {} : { SHELL: '/bin/sh' }),
        }),
        log: () => {},
      })

      const record = await manager.create(subReal, { base: 'main', text: 'subdir setup' })
      expect(path.dirname(record.path)).toBe(path.join(dir, 'subdir-mono-setup-worktrees'))
      expect(record.cwd).toBe(path.join(record.path, 'packages', 'web'))

      const prepared = await manager.prepare(subReal, record, () => {})
      expect(prepared).toEqual({ state: 'ready' })
      expect(await readFile(path.join(record.cwd!, '.env'), 'utf8')).toBe('WEB_ENV=1\n')
      expect(await isThere(path.join(record.path, '.env'))).toBe(false)

      const setupResult = JSON.parse(
        await readFile(path.join(record.cwd!, 'setup-result.json'), 'utf8'),
      ) as {
        cwd: string
        envFile: string
        wtPath: string
        wtRoot: string
        projectPath: string
        repos: string
      }
      expect(setupResult).toEqual({
        cwd: record.cwd,
        envFile: 'WEB_ENV=1\n',
        wtPath: record.cwd,
        wtRoot: record.cwd,
        projectPath: subReal,
        repos: record.path,
      })
      expect(await isThere(path.join(record.path, 'setup-result.json'))).toBe(false)

      // Recreating after removing the folder (keeping branch) also copies .env into record.cwd.
      const inspected = await manager.inspect(subReal, record)
      await manager.remove(subReal, record, {
        branch: 'keep',
        expected: inspected,
        confirmed: true,
      })
      expect(await isThere(record.path)).toBe(false)
      await manager.recreate(subReal, record)
      expect(await readFile(path.join(record.cwd!, '.env'), 'utf8')).toBe('WEB_ENV=1\n')
      expect(await isThere(path.join(record.path, '.env'))).toBe(false)
    }, 15_000)

    it('cleans leftover subdirectory single-repo worktrees when .git is gone and rejects mismatched paths (#7676)', async () => {
      const monoRoot = path.join(dir, 'subdir-mono-leftover')
      const subDir = path.join(monoRoot, 'packages', 'web')
      await mkdir(subDir, { recursive: true })
      git(monoRoot, 'init', '-q', '-b', 'main')
      await commit(monoRoot, path.join('packages', 'web', 'index.ts'), 'export const v = 1\n')
      const monoReal = await realpath(monoRoot)
      const subReal = await realpath(subDir)

      // 1. Half-deleted leftover recovery via inspect + remove when .git pointer is gone.
      const record = await worktrees.create({
        projectPath: subReal,
        text: 'subdir leftover',
        ...base,
      })
      expect(path.dirname(record.path)).toBe(path.join(dir, 'subdir-mono-leftover-worktrees'))
      git(monoReal, 'worktree', 'remove', '--force', record.path)
      git(monoReal, 'branch', '-D', record.branch)
      await mkdir(path.join(record.path, 'node_modules'), { recursive: true })
      await writeFile(path.join(record.path, 'node_modules', 'pkg.json'), '{}')

      const leftoverState = await worktrees.inspect(subReal, record)
      expect(leftoverState).toMatchObject({ exists: true, branchExists: false, uncommitted: 1 })
      expect(
        await worktrees.remove(subReal, record, {
          branch: 'delete',
          expected: leftoverState,
          confirmed: true,
        }),
      ).toEqual({ branchDeleted: true })
      expect(await isThere(record.path)).toBe(false)

      // 2. Mid-remove Windows EBUSY partial deletion: git unregisters worktree, removes .git, then fails rmdir.
      // Only an ignored build directory may be left behind without fresh consent.
      await commit(monoReal, '.gitignore', 'node_modules/\n')
      const ebusyRecord = await worktrees.create({
        projectPath: subReal,
        text: 'subdir ebusy partial',
        ...base,
      })
      const ebusyState = await worktrees.inspect(subReal, ebusyRecord)
      let injectedPartial = false
      const ebusyWorktrees = createWorktreeGit({
        exec: async (cmd, args, opts) => {
          if (
            !injectedPartial &&
            cmd === 'git' &&
            args.includes('worktree') &&
            args.includes('remove')
          ) {
            injectedPartial = true
            await rm(path.join(ebusyRecord.path, '.git'))
            git(monoReal, 'worktree', 'prune', '--expire', 'now')
            await mkdir(path.join(ebusyRecord.path, 'node_modules'), { recursive: true })
            await writeFile(path.join(ebusyRecord.path, 'node_modules', 'locked.txt'), 'busy')
            return {
              stdout: '',
              stderr: `error: failed to delete '${ebusyRecord.path}': Resource busy`,
              code: 128,
              signal: null,
              failure: null,
              message: '',
            }
          }
          return exec(cmd, args, opts)
        },
        platform: PLATFORM,
        homeDir: path.join(dir, 'home'),
        removeRetryDelaysMs: [1],
      })
      expect(
        await ebusyWorktrees.remove(subReal, ebusyRecord, {
          branch: 'delete',
          expected: ebusyState,
        }),
      ).toEqual({ branchDeleted: true })
      expect(await isThere(ebusyRecord.path)).toBe(false)

      // 3. Corrupted leftover (missing .git) is cleaned and recreated for a subdirectory project.
      const recreateRecord = await worktrees.create({
        projectPath: subReal,
        text: 'subdir recreate missing dotgit',
        ...base,
      })
      await rm(path.join(recreateRecord.path, '.git'), { force: true })
      expect(await worktrees.isIntact!(recreateRecord)).toBe(false)
      await worktrees.recreate(subReal, recreateRecord)
      expect(await worktrees.isIntact!(recreateRecord)).toBe(true)
      expect(await isThere(recreateRecord.cwd!)).toBe(true)

      // 4. Safety: old mismatched `<subdir>-worktrees` path and repo root itself are never treated as safe leftovers.
      const fakeSubBeside = path.join(monoReal, 'packages', 'web-worktrees', 'unrelated')
      await mkdir(fakeSubBeside, { recursive: true })
      await writeFile(path.join(fakeSubBeside, 'keep.txt'), 'safe')
      for (const unsafePath of [fakeSubBeside, monoReal]) {
        const forged: WorktreeRecord = { ...record, path: unsafePath }
        const forgedState = await worktrees.inspect(subReal, forged)
        expect(forgedState.exists).toBe(false)
        await expect(
          worktrees.remove(subReal, forged, {
            branch: 'keep',
            expected: { ...forgedState, exists: true },
          }),
        ).rejects.toMatchObject({ code: 'conflict' })
      }
      expect(await isThere(path.join(fakeSubBeside, 'keep.txt'))).toBe(true)
      expect(await isThere(path.join(monoReal, '.git'))).toBe(true)
    }, 15_000)
  })

  describe('post-checkout hook failure rollback and branch ownership (#7475)', () => {
    async function writePostCheckoutHook(repoDir: string, script: string): Promise<string> {
      const hooksDir = path.join(repoDir, '.git', 'hooks')
      await mkdir(hooksDir, { recursive: true })
      const hookPath = path.join(hooksDir, 'post-checkout')
      await writeFile(hookPath, script, 'utf8')
      await chmod(hookPath, 0o755)
      return hookPath
    }

    it.each(['single', 'multi'])(
      'keeps a submodule commit made by a failing hook during %s-repo creation',
      async (kind) => {
        const workspace = path.join(dir, `hook-${kind}-project`)
        const repo = path.join(workspace, 'app')
        const other = path.join(workspace, 'tools', 'other')
        const source = path.join(dir, `hook-${kind}-source`)
        const several = kind === 'multi'
        for (const folder of several ? [other, repo, source] : [repo, source]) {
          await mkdir(folder, { recursive: true })
          git(folder, 'init', '-q', '-b', 'main')
          await commit(folder, 'a.txt', 'base\n')
        }
        git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source, 'part')
        git(repo, 'commit', '-q', '-m', 'add part')
        await writePostCheckoutHook(
          repo,
          `#!/bin/sh
set -e
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX
git -c protocol.file.allow=always submodule update --init -- part
git -C part switch -q -c local
echo private >part/a.txt
git -C part commit -qam private
git -C part rev-parse --absolute-git-dir HEAD >"$(git rev-parse --git-common-dir)/hook-commit"
exit 1
`,
        )
        const branch = 'hook-work'
        const failed = await worktrees
          .create({
            ...base,
            branch,
            text: 'hook work',
            projectPath: several ? workspace : repo,
            ...(several ? { projectRepositories: [other, repo] } : {}),
          })
          .catch((error: unknown) => error)
        const proof = await readFile(path.join(repo, '.git', 'hook-commit'), 'utf8')
        const [gitDir, oid] = proof.trim().split(/\r?\n/)
        expect(oid).toMatch(/^[0-9a-f]{40,64}$/)
        expect(await isThere(gitDir!)).toBe(true)
        expect(git(gitDir!, '--git-dir=.', '--work-tree=.', 'cat-file', '-t', oid!).trim()).toBe(
          'commit',
        )
        for (const original of several ? [other, repo] : [repo]) {
          const listed = git(original, 'worktree', 'list', '--porcelain')
          expect(listed).toContain(`branch refs/heads/${branch}\n`)
          const folder = listed.split('worktree ').at(-1)!.split('\n')[0]!
          expect(await isThere(path.join(folder, 'a.txt'))).toBe(true)
          if (original === repo) {
            expect(failed).toMatchObject({
              message: expect.stringContaining(path.normalize(folder)),
            })
          }
        }
      },
      15_000,
    )

    it('rolls back worktree registration and new branch when post-checkout fails in single-repo create, then retries with the original branch name', async () => {
      const repoDir = path.join(dir, 'hook-single-repo')
      const customRoot = path.join(dir, 'hook-single-root')
      await mkdir(repoDir, { recursive: true })
      git(repoDir, 'init', '-q', '-b', 'main')
      await commit(repoDir, 'a.txt', 'v1\n')
      const repoReal = await realpath(repoDir)

      // Keep an unrelated prunable worktree to ensure rollback is scoped and does not prune it.
      const unrelatedWt = path.join(dir, 'hook-single-unrelated-wt')
      git(repoReal, 'worktree', 'add', '-q', '-b', 'unrelated-keep', unrelatedWt, 'main')
      await rm(unrelatedWt, { recursive: true, force: true })

      await writePostCheckoutHook(repoReal, '#!/bin/sh\necho checkout-error >&2\nexit 1\n')

      await expect(
        worktrees.create({
          projectPath: repoReal,
          root: customRoot,
          base: 'main',
          template: 'kettu/{slug}',
          text: 'single hook',
          branch: 'single-demo',
        }),
      ).rejects.toMatchObject({ code: 'git_error' })

      const listedAfterFail = git(repoReal, 'worktree', 'list', '--porcelain')
      expect(listedAfterFail).not.toContain('single-demo')
      expect(listedAfterFail).toContain('unrelated-keep')
      expect(git(repoReal, 'branch', '--list', 'single-demo').trim()).toBe('')
      expect(await readdir(customRoot)).toEqual([])

      // Also verify rollback when a failing hook deletes the checked-out directory (prunable entry).
      await writePostCheckoutHook(repoReal, '#!/bin/sh\nrm -rf "$PWD"\necho gone-dir >&2\nexit 1\n')
      await expect(
        worktrees.create({
          projectPath: repoReal,
          root: customRoot,
          base: 'main',
          template: 'kettu/{slug}',
          text: 'single hook prunable',
          branch: 'single-demo',
        }),
      ).rejects.toMatchObject({ code: 'git_error' })
      expect(git(repoReal, 'worktree', 'list', '--porcelain')).not.toContain('single-demo')
      expect(git(repoReal, 'branch', '--list', 'single-demo').trim()).toBe('')

      // Fix the hook and retry: the original branch name must be reused without a `-2` suffix.
      await writePostCheckoutHook(repoReal, '#!/bin/sh\nexit 0\n')
      const retried = await worktrees.create({
        projectPath: repoReal,
        root: customRoot,
        base: 'main',
        template: 'kettu/{slug}',
        text: 'single hook',
        branch: 'single-demo',
      })
      expect(retried.branch).toBe('single-demo')
      expect(git(retried.path, 'branch', '--show-current').trim()).toBe('single-demo')
      expect(await worktrees.isIntact!(retried)).toBe(true)
    })

    it('moves on from a branch created right before git worktree add, and never deletes it', async () => {
      const repoDir = path.join(dir, 'hook-single-race-repo')
      const customRoot = path.join(dir, 'hook-single-race-root')
      await mkdir(repoDir, { recursive: true })
      git(repoDir, 'init', '-q', '-b', 'main')
      await commit(repoDir, 'a.txt', 'v1\n')
      const v1Oid = git(repoDir, 'rev-parse', 'HEAD').trim()
      await commit(repoDir, 'a.txt', 'v2\n')
      const repoReal = await realpath(repoDir)

      // 1. Branch appears standalone right before `git worktree add -b` runs.
      let raced = false
      const standaloneRaceGit = createWorktreeGit({
        exec: async (file, args, options) => {
          if (!raced && args.includes('worktree') && args.includes('add')) {
            raced = true
            git(repoReal, 'branch', 'race-existing', v1Oid)
          }
          return exec(file, args, options)
        },
        platform: PLATFORM,
        homeDir: path.join(dir, 'home'),
      })

      await expect(
        standaloneRaceGit.create({
          projectPath: repoReal,
          root: customRoot,
          base: 'main',
          template: 'kettu/{slug}',
          text: 'race standalone',
          branch: 'race-existing',
        }),
      ).resolves.toMatchObject({ branch: 'race-existing-2' })
      expect(git(repoReal, 'rev-parse', '--verify', 'refs/heads/race-existing').trim()).toBe(v1Oid)

      // 2. Branch appears checked out in another worktree right before `git worktree add -b` runs.
      const otherWt = path.join(dir, 'hook-single-race-other-wt')
      raced = false
      const checkedOutRaceGit = createWorktreeGit({
        exec: async (file, args, options) => {
          if (!raced && args.includes('worktree') && args.includes('add')) {
            raced = true
            git(repoReal, 'worktree', 'add', '-q', '-b', 'race-elsewhere', otherWt, v1Oid)
          }
          return exec(file, args, options)
        },
        platform: PLATFORM,
        homeDir: path.join(dir, 'home'),
      })

      await expect(
        checkedOutRaceGit.create({
          projectPath: repoReal,
          root: customRoot,
          base: 'main',
          template: 'kettu/{slug}',
          text: 'race elsewhere',
          branch: 'race-elsewhere',
        }),
      ).resolves.toMatchObject({ branch: 'race-elsewhere-2' })
      expect(git(repoReal, 'rev-parse', '--verify', 'refs/heads/race-elsewhere').trim()).toBe(v1Oid)
      expect(await isThere(otherWt)).toBe(true)
      expect(git(otherWt, 'branch', '--show-current').trim()).toBe('race-elsewhere')
    })
  })

  describe('names wanted more than once (#9281)', () => {
    let repo: string
    let root: string
    let seq = 0

    beforeEach(async () => {
      repo = path.join(dir, `names-repo-${++seq}`)
      root = path.join(dir, `names-root-${seq}`)
      await mkdir(repo)
      git(repo, 'init', '-q', '-b', 'main')
      await commit(repo, 'a.txt', 'a\n')
    })

    const make = (text: string, extra: Partial<Parameters<WorktreeGit['create']>[0]> = {}) =>
      worktrees.create({ ...base, projectPath: repo, root, text, ...extra })

    it('gives calls that arrive together a worktree each', async () => {
      const records = await Promise.all(Array.from({ length: 5 }, () => make('GitHub issues')))
      expect(records.map((record) => record.branch).sort()).toEqual([
        'kettu/github-issues',
        'kettu/github-issues-2',
        'kettu/github-issues-3',
        'kettu/github-issues-4',
        'kettu/github-issues-5',
      ])
      expect(new Set(records.map((record) => record.path)).size).toBe(5)
      for (const record of records) {
        expect(git(record.path, 'branch', '--show-current').trim()).toBe(record.branch)
        expect(git(record.path, 'status', '--porcelain')).toBe('')
      }
    })

    it('gives task folders that are made together a branch each', async () => {
      const other = path.join(dir, `names-other-${seq}`)
      await mkdir(other)
      git(other, 'init', '-q', '-b', 'main')
      await commit(other, 'b.txt', 'b\n')
      const together = { projectRoot: dir, projectRepositories: [repo, other] }
      const records = await Promise.all(
        Array.from({ length: 3 }, () =>
          make('GitHub issues', { ...together, repositories: [repo, other] }),
        ),
      )
      expect(new Set(records.map((record) => record.branch)).size).toBe(3)
      for (const record of records) {
        expect(record.repositories).toHaveLength(2)
        for (const entry of record.repositories!) {
          expect(git(entry.path, 'branch', '--show-current').trim()).toBe(record.branch)
        }
      }
    })

    it('moves past a leftover branch, a leftover folder and a folder Git still lists', async () => {
      const first = await make('12 issues')
      await worktrees.remove(repo, first, {
        branch: 'keep',
        expected: await worktrees.inspect(repo, first),
      })
      const second = await make('12 issues')
      expect(second.branch).toBe('kettu/12-issues-2')

      await worktrees.remove(repo, second, {
        branch: 'delete',
        expected: await worktrees.inspect(repo, second),
      })
      await mkdir(second.path)
      await writeFile(path.join(second.path, 'left.txt'), 'mine\n')
      const third = await make('12 issues')
      expect(third.branch).toBe('kettu/12-issues-3')
      expect(await readdir(second.path)).toEqual(['left.txt'])

      git(third.path, 'branch', '-m', 'renamed')
      await rm(third.path, { recursive: true })
      expect((await make('12 issues')).branch).toBe('kettu/12-issues-4')
    })

    it('still finds a name after a hundred, and when the name has no room for a suffix', async () => {
      const head = git(repo, 'rev-parse', 'HEAD').trim()
      const refs = Array.from({ length: 100 }, (_, i) =>
        i === 0 ? 'kettu/busy' : `kettu/busy-${i + 1}`,
      )
      execFileSync('git', ['update-ref', '--stdin'], {
        cwd: repo,
        input: refs.map((ref) => `create refs/heads/${ref} ${head}\n`).join(''),
      })
      expect((await make('busy')).branch).toBe('kettu/busy-abcdef')

      const long = 'b'.repeat(100)
      expect((await make('x', { branch: long })).branch).toBe(long)
      expect((await make('x', { branch: long })).branch).toBe(`${'b'.repeat(98)}-2`)
    })
  })

  describe('legacy git worktree list without -z', () => {
    it('falls back to line-based --porcelain when git rejects -z, caches per executable, and recovers after upgrade', async () => {
      const repo = path.join(dir, 'legacy-list-repo')
      const wtRoot = path.join(dir, 'legacy-list-root')
      await mkdir(repo)
      git(repo, 'init', '-q', '-b', 'main')
      await commit(repo, 'a.txt', 'a\n')

      let supportsZ = false
      const listCalls: string[][] = []
      let fakeNow = 1_000_000
      const legacyExec: typeof exec = async (file, args, options) => {
        if (file === 'git' && args[0] === 'worktree' && args[1] === 'list') {
          listCalls.push([...args])
          if (!supportsZ && args.includes('-z')) {
            return {
              code: 129,
              stdout: '',
              stderr: "error: unknown switch `z'\nusage: git worktree list [<options>]\n",
              failure: null,
              message: 'Command failed: git worktree list --porcelain -z',
            }
          }
        }
        return exec(file, args, options)
      }

      const legacyWorktrees = createWorktreeGit({
        exec: legacyExec,
        platform: PLATFORM,
        homeDir: path.join(dir, 'home'),
        now: () => fakeNow,
      })

      const record = await legacyWorktrees.create({
        projectPath: repo,
        root: wtRoot,
        base: 'main',
        template: 'yuyu/{slug}',
        text: 'legacy git test',
      })
      const inspected = await legacyWorktrees.inspect(repo, record)
      expect(inspected).toMatchObject({ exists: true, branchExists: true, uncommitted: 0 })

      const resolved = await legacyWorktrees.resolveLinkedWorktree(record.path)
      expect(resolved).toMatchObject({
        kind: 'linked_worktree',
        worktreePath: record.path,
        branch: record.branch,
      })

      // -z was probed once, then cached so subsequent list calls went straight to --porcelain.
      const zCallsBefore = listCalls.filter((args) => args.includes('-z'))
      const plainCallsBefore = listCalls.filter((args) => !args.includes('-z'))
      expect(zCallsBefore).toHaveLength(1)
      expect(plainCallsBefore.length).toBeGreaterThanOrEqual(2)

      // Upgrading git in-place (or once cache TTL passes) switches back to -z.
      supportsZ = true
      fakeNow += 10 * 60_000
      const afterUpgrade = await legacyWorktrees.inspect(repo, record)
      expect(afterUpgrade).toMatchObject({ exists: true, branchExists: true })
      expect(listCalls.filter((args) => args.includes('-z')).length).toBeGreaterThanOrEqual(2)

      await legacyWorktrees.remove(repo, record, {
        branch: 'delete',
        expected: afterUpgrade,
      })
    })

    it('detects an in-place upgraded git binary on PATH immediately and rejects newline worktree paths with or without -z', async () => {
      if (PLATFORM === 'win32') return
      const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
      const binDir = path.join(dir, 'fake-git-bin')
      const logFile = path.join(dir, 'fake-git-calls.log')
      const repo = path.join(dir, 'legacy-bin-repo')
      const wtRoot = path.join(dir, 'legacy-bin-root')
      await mkdir(binDir)
      await mkdir(repo)
      git(repo, 'init', '-q', '-b', 'main')
      await commit(repo, 'a.txt', 'a\n')

      const fakeGit = path.join(binDir, 'git')
      const oldScript = [
        '#!/bin/sh',
        `if [ "$1" = "worktree" ] && [ "$2" = "list" ]; then`,
        `  echo "$*" >> ${JSON.stringify(logFile)}`,
        '  for arg in "$@"; do',
        '    if [ "$arg" = "-z" ]; then',
        '      printf "error: unknown switch \\140z\x27\\nusage: git worktree list [<options>]\\n" >&2',
        '      exit 129',
        '    fi',
        '  done',
        'fi',
        `exec ${JSON.stringify(realGit)} "$@"`,
        '',
      ].join('\n')
      await writeFile(fakeGit, oldScript, { mode: 0o755 })

      const envWithFakeGit = () => ({
        ...process.env,
        ...ENV,
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
      })
      const runner = createExec(envWithFakeGit)
      try {
        const worktreesWithFake = createWorktreeGit({
          exec: runner.exec,
          platform: PLATFORM,
          homeDir: path.join(dir, 'home'),
        })

        const record = await worktreesWithFake.create({
          projectPath: repo,
          root: wtRoot,
          base: 'main',
          template: 'yuyu/{slug}',
          text: 'bin upgrade test',
        })
        const firstInspect = await worktreesWithFake.inspect(repo, record)
        expect(firstInspect).toMatchObject({ exists: true, branchExists: true })

        const callsBeforeUpgrade = (await readFile(logFile, 'utf8')).trim().split('\n')
        expect(callsBeforeUpgrade.filter((line) => line.includes('-z'))).toHaveLength(1)
        expect(
          callsBeforeUpgrade.filter((line) => !line.includes('-z')).length,
        ).toBeGreaterThanOrEqual(2)

        // Adding a worktree whose path contains a newline must fail safely without -z rather than
        // returning a truncated path.
        const newlineWt = path.join(dir, 'wt\nwith-newline')
        git(repo, 'worktree', 'add', '-q', '-b', 'feat/newline-path', newlineWt)
        try {
          await expect(worktreesWithFake.inspect(repo, record)).rejects.toMatchObject({
            code: 'git_error',
          })

          // Upgrade the git binary in place (supporting -z): next call immediately returns to -z
          // and still refuses worktree paths that contain newlines.
          const newScript = [
            '#!/bin/sh',
            `if [ "$1" = "worktree" ] && [ "$2" = "list" ]; then`,
            `  echo "$*" >> ${JSON.stringify(logFile)}`,
            'fi',
            `exec ${JSON.stringify(realGit)} "$@"`,
            '',
          ].join('\n')
          await writeFile(fakeGit, newScript, { mode: 0o755 })

          await expect(worktreesWithFake.inspect(repo, record)).rejects.toMatchObject({
            code: 'git_error',
          })
          const callsAfterUpgrade = (await readFile(logFile, 'utf8')).trim().split('\n')
          expect(callsAfterUpgrade[callsAfterUpgrade.length - 1]).toContain('-z')
        } finally {
          git(repo, 'worktree', 'remove', '--force', newlineWt)
          git(repo, 'branch', '-D', 'feat/newline-path')
        }
        const afterUpgrade = await worktreesWithFake.inspect(repo, record)
        expect(afterUpgrade).toMatchObject({ exists: true, branchExists: true })
      } finally {
        await runner.killAll()
      }
    })
  })
})
