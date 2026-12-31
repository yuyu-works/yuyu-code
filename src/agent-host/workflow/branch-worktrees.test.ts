import { execFileSync } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Platform } from '@shared/platform'
import type { TaskLeftWorktree } from '@shared/workflow'
import { createExec } from '../git/exec'
import type { WorktreeRecord } from '../storage'
import { inspection } from '../validate/git'
import { createWorktreeGit } from '../worktrees/git'
import { BranchWorktrees, keptWorktrees, taskWorktreeRemoval } from './branch-worktrees'
import { TaskEngine, type TaskEngineDeps, type TaskWorktrees } from './engine'
import type { LaneRecord, RoundRecord, TaskRecord } from './model'

const ENV = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
  GIT_CONFIG_NOSYSTEM: '1',
}

function git(cwd: string, ...args: string[]): string {
  const env = { ...process.env, ...ENV }
  return execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()
}

async function commit(cwd: string, file: string): Promise<void> {
  await writeFile(path.join(cwd, file), `${file}\n`)
  git(cwd, 'add', file)
  git(cwd, 'commit', '-q', '-m', `add ${file}`)
}

const isThere = (target: string): Promise<boolean> =>
  stat(target).then(
    () => true,
    () => false,
  )

describe('the worktrees of parallel branches', { timeout: 60_000 }, () => {
  let dir: string
  let repo: string
  let tasks: Map<string, TaskRecord>
  let saves: number
  let others: Set<string>
  let closed: string[]
  let branches: BranchWorktrees
  let trees: ReturnType<typeof createWorktreeGit>
  let worktrees: ReturnType<typeof taskWorktreeRemoval>

  async function repository(at: string): Promise<string> {
    await mkdir(at, { recursive: true })
    git(at, 'init', '-q', '-b', 'main')
    await commit(at, 'a.txt')
    return at
  }

  function worktree(branch: string, from = 'main', root = 'drive'): WorktreeRecord {
    const at = path.join(dir, root, branch)
    git(repo, 'worktree', 'add', '-q', '-b', branch, at, from)
    const baseOid = git(at, 'rev-parse', 'HEAD')
    return { path: at, branch, base: baseOid, baseOid }
  }

  const lane = (id: string, record: WorktreeRecord, state: LaneRecord['state']): LaneRecord => ({
    id,
    parent: id === 'main' ? null : 'main',
    worktree: record,
    base: null,
    state,
    createdAt: 0,
  })

  function task(...lanes: LaneRecord[]): TaskRecord {
    const record = { id: 't-1', status: 'done', projectPath: repo, lanes } as unknown as TaskRecord
    tasks.set(record.id, record)
    return record
  }

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(path.join(tmpdir(), 'kettu-branches-')))
    repo = await repository(path.join(dir, 'project'))
    tasks = new Map()
    saves = 0
    others = new Set()
    closed = []
    trees = createWorktreeGit({
      exec: createExec(() => ({ ...process.env, ...ENV })).exec,
      platform: process.platform as Platform,
      homeDir: path.join(dir, 'home'),
    })
    worktrees = taskWorktreeRemoval(trees, {
      worktreeUsers: (folder) => (others.has(folder) ? [{}] : []),
      usersBesideTask: (folder) => (others.has(folder) ? ['s-other'] : []),
      closeUsers: async (folder) => void closed.push(folder),
    })
    branches = new BranchWorktrees({
      worktrees: () => worktrees,
      tasks,
      locked: async (run) => run(),
      save: () => {
        saves += 1
      },
      log: () => {},
    })
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('accepts consecutive renames of the original legacy checkout', async () => {
    const record = worktree('legacy')
    git(record.path, 'branch', '-m', 'intermediate')
    git(record.path, 'branch', '-m', 'renamed')
    const target = { projectPath: repo, record, into: [] }
    const shown = await worktrees.inspect(target)
    expect(await worktrees.remove(target, 'keep', shown)).toMatchObject({ removed: true })
    expect(await isThere(record.path)).toBe(false)
    expect(git(repo, 'rev-parse', 'renamed')).toBe(record.baseOid)
  })

  it.each(['checkout', 'bisect'])('reports a branch in use during %s', async (operation) => {
    const record = worktree('busy')
    git(record.path, 'switch', '--detach')
    const other = path.join(dir, 'other')
    git(repo, 'worktree', 'add', '-q', other, record.branch)
    if (operation === 'bisect') {
      git(other, 'bisect', 'start')
      git(other, 'switch', '--detach')
    }
    const result = await worktrees.remove({ projectPath: repo, record, into: [] }, 'delete')
    expect(git(repo, 'rev-parse', 'busy')).toBe(record.baseOid)
    expect(result).toMatchObject({
      removed: true,
      notices: [expect.stringContaining('busy')],
    })
  })

  it.each(['timeout', 'I/O'])(
    'keeps a branch on a %s failure without forcing it',
    async (reason) => {
      const record = worktree('blocked')
      const run = createExec(() => ({ ...process.env, ...ENV })).exec
      let forced = false
      const manager = createWorktreeGit({
        platform: process.platform as Platform,
        homeDir: path.join(dir, 'home'),
        exec: async (file, args, options) => {
          if (args.includes('update-ref') && args.includes('-d')) forced = true
          if (args.includes('branch') && args.includes('-d')) {
            return {
              code: reason === 'timeout' ? null : 1,
              failure: reason === 'timeout' ? 'timeout' : null,
              message: reason,
              stderr: reason,
              stdout: '',
            }
          }
          return run(file, args, options)
        },
      })
      const expected = await manager.inspect(repo, record)
      expect(
        await manager.remove(repo, record, { expected, branch: 'delete', task: true }),
      ).toMatchObject({
        branchDeleted: false,
        notices: [expect.stringContaining('blocked')],
      })
      expect(forced).toBe(false)
      expect(git(repo, 'rev-parse', record.branch)).toBe(record.baseOid)
    },
  )

  it('reports the shared stash without keeping the checkout', async () => {
    const record = worktree('topic')
    await writeFile(path.join(record.path, 'draft'), 'local')
    git(record.path, 'stash', 'push', '-u')
    const result = await worktrees.remove({ projectPath: repo, record, into: [] }, 'delete')
    expect(result).toMatchObject({
      removed: true,
      notices: [expect.stringContaining('git stash list')],
    })
    expect(await isThere(record.path)).toBe(false)
    expect(git(repo, 'stash', 'list')).toContain('topic')
  })

  it('keeps local commits and files in a repository under an ignored build directory', async () => {
    await writeFile(path.join(repo, '.gitignore'), 'build/\n')
    git(repo, 'add', '.gitignore')
    git(repo, 'commit', '-qm', 'ignore builds')
    const record = worktree('build-notes')
    const notes = await repository(path.join(record.path, 'build', 'notes'))
    const head = git(notes, 'rev-parse', 'HEAD')
    const draft = path.join(notes, 'draft')
    await writeFile(draft, 'private')
    const result = await worktrees.remove({ projectPath: repo, record, into: [] }, 'delete')
    expect(result.removed).toBe(false)
    expect(git(notes, 'rev-parse', 'HEAD')).toBe(head)
    expect(git(notes, 'show', 'HEAD:a.txt')).toBe('a.txt')
    expect(await readFile(draft, 'utf8')).toBe('private')
  })

  it('keeps an individually ignored file under a tracked build directory', async () => {
    await mkdir(path.join(repo, 'build'))
    await writeFile(path.join(repo, '.gitignore'), 'build/.env\n')
    git(repo, 'add', '.gitignore')
    await commit(repo, 'build/tracked')
    const record = worktree('build-env')
    const file = path.join(record.path, 'build', '.env')
    await writeFile(file, 'private')
    expect(git(record.path, 'status', '--porcelain', '--ignored=matching')).toBe('!! build/.env')
    const result = await worktrees.remove({ projectPath: repo, record, into: [] }, 'delete')
    expect(result.removed).toBe(false)
    expect(await readFile(file, 'utf8')).toBe('private')
  })

  describe('accented ignored paths', () => {
    const composed = 'caf\u00e9'
    const decomposed = 'cafe\u0301'

    beforeEach(async () => {
      if (process.platform === 'darwin') git(repo, 'config', 'core.precomposeunicode', 'true')
      await writeFile(path.join(repo, '.gitignore'), 'build/\n')
      git(repo, 'add', '.gitignore')
      git(repo, 'commit', '-qm', 'ignore builds')
    })

    it.each([
      ['NFD', decomposed],
      ['NFC', composed],
    ] as const)(
      'keeps and identifies a private config under a collapsed %s directory',
      async (_, name) => {
        const record = worktree('accented')
        const target = { projectPath: repo, record, into: [] }
        const build = path.join(record.path, name, 'build')
        await mkdir(build, { recursive: true })
        const diskName = (await readdir(record.path)).find(
          (entry) => entry.normalize('NFC') === composed,
        )!
        const gitName = process.platform === 'darwin' ? composed : name
        for (const config of ['.env', '.env.local']) {
          const file = path.join(record.path, diskName, 'build', config)
          await writeFile(file, 'private')
          expect(git(record.path, 'status', '--porcelain', '-z', '--ignored=matching')).toBe(
            '!! ' + gitName + '/build/\0',
          )
          expect(await worktrees.remove(target, 'delete')).toMatchObject({
            removed: false,
            kept: [{ message: expect.stringContaining(file) }],
          })
          const shown = await worktrees.inspect(target)
          await expect(
            worktrees.remove(target, 'delete', { ...shown, hiddenWork: '' }),
          ).rejects.toMatchObject({
            code: 'conflict',
            message: expect.stringContaining(file),
            data: { hiddenWork: expect.any(String) },
          })
          expect(await readFile(file, 'utf8')).toBe('private')
          await rm(file)
        }
      },
    )

    it('matches project copies by content across accent spellings on macOS', async () => {
      const record = worktree('copy')
      const target = { projectPath: repo, record, into: [] }
      const copy = path.join(repo, composed, 'build')
      const build = path.join(record.path, decomposed, 'build')
      await mkdir(copy, { recursive: true })
      await mkdir(build, { recursive: true })
      await writeFile(path.join(copy, '.env.local'), 'project')
      const file = path.join(build, '.env.local')
      await writeFile(file, 'private')
      const shown = await worktrees.inspect(target)
      await expect(
        worktrees.remove(target, 'delete', { ...shown, hiddenWork: '' }),
      ).rejects.toMatchObject({
        data: { hiddenWork: expect.any(String) },
      })
      expect(await readFile(file, 'utf8')).toBe('private')
      await writeFile(file, 'project')
      expect((await worktrees.remove(target, 'delete')).removed).toBe(process.platform === 'darwin')
      expect(await readFile(path.join(copy, '.env.local'), 'utf8')).toBe('project')
    })

    it('keeps an independent checkout beneath an accented tracked directory', async () => {
      const record = worktree('nested')
      const folder = path.join(record.path, decomposed)
      await mkdir(folder)
      await commit(record.path, decomposed + '/tracked')
      git(repo, 'merge', '-q', '--ff-only', record.branch)
      const notes = await repository(path.join(folder, 'build', 'notes'))
      const head = git(notes, 'rev-parse', 'HEAD')
      const result = await worktrees.remove({ projectPath: repo, record, into: [] }, 'delete')
      expect(result.removed).toBe(false)
      expect(git(notes, 'show', head + ':a.txt')).toBe('a.txt')
      expect(await readFile(path.join(notes, 'a.txt'), 'utf8')).toBe('a.txt\n')
    })
  })

  async function leftover() {
    const record = worktree('leftover', 'main', 'project-worktrees')
    git(repo, 'worktree', 'remove', record.path)
    await mkdir(record.path, { recursive: true })
    return record
  }

  it.each(['rename', 'rewrite', ...(process.platform === 'win32' ? [] : ['symlink replacement'])])(
    'keeps a changed leftover after a %s',
    async (change) => {
      const record = await leftover()
      const file = path.join(record.path, 'a-draft.txt')
      await writeFile(file, 'first')
      const current = task(lane('main', record, 'merged'))
      const [left] = await branches.left(current)
      expect(left?.state).toMatchObject({ unlisted: true, uncommitted: 1 })
      const shown = inspection(left!.state, process.platform as Platform)
      const next = change === 'rename' ? path.join(record.path, 'b.txt') : file
      if (change === 'rename') await rename(file, next)
      else if (change === 'rewrite') await writeFile(file, 'later')
      else {
        await rm(file)
        await symlink('first', file)
      }
      await expect(branches.removeKept(current, 'main', shown)).rejects.toMatchObject({
        code: 'conflict',
      })
      if (change === 'symlink replacement') expect(await readlink(file)).toBe('first')
      else expect(await readFile(next, 'utf8')).toBe(change === 'rename' ? 'first' : 'later')
      const again = await branches.inspect(current, 'main')
      expect(await branches.removeKept(current, 'main', again!)).toMatchObject({ removed: true })
    },
  )

  it('checks leftover drafts again after the final ignored file scan', async () => {
    const record = await leftover()
    const file = path.join(record.path, 'draft')
    await writeFile(file, 'first')
    const expected = await trees.inspect(repo, record)
    const run = createExec(() => ({ ...process.env, ...ENV })).exec
    let scans = 0
    const manager = createWorktreeGit({
      platform: process.platform as Platform,
      homeDir: path.join(dir, 'home'),
      exec: async (cmd, args, options) => {
        const result = await run(cmd, args, options)
        if (args.includes('--ignored=matching') && ++scans === 2) await writeFile(file, 'later')
        return result
      },
    })
    await expect(
      manager.remove(repo, record, {
        expected,
        branch: 'keep',
        confirmed: true,
        checkHiddenWork: true,
        task: true,
      }),
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(await readFile(file, 'utf8')).toBe('later')
  })

  it('keeps a new ordinary file after Git unregisters a busy worktree', async () => {
    const record = worktree('busy-partial', 'main', 'project-worktrees')
    const expected = await trees.inspect(repo, record)
    const draft = path.join(record.path, 'late.txt')
    const run = createExec(() => ({ ...process.env, ...ENV })).exec
    const manager = createWorktreeGit({
      platform: process.platform as Platform,
      homeDir: path.join(dir, 'home'),
      exec: async (cmd, args, options) => {
        if (args.includes('worktree') && args.includes('remove')) {
          await rm(path.join(record.path, '.git'))
          git(repo, 'worktree', 'prune', '--expire', 'now')
          await writeFile(draft, 'late')
          return {
            stdout: '',
            stderr: 'error: failed to delete: Resource busy',
            code: 128,
            failure: null,
            message: '',
          }
        }
        return run(cmd, args, options)
      },
    })
    await expect(
      manager.remove(repo, record, {
        expected,
        branch: 'delete',
        task: true,
        checkHiddenWork: true,
      }),
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(await readFile(draft, 'utf8')).toBe('late')
    expect(git(repo, 'rev-parse', record.branch)).toBe(record.baseOid)
  })

  it('sends an older client to the desktop when draft consent is missing', async () => {
    const record = worktree('old-phone')
    const file = path.join(record.path, 'draft')
    await writeFile(file, 'private')
    const target = { projectPath: repo, record, into: [] }
    const shown = inspection(await worktrees.inspect(target), process.platform as Platform)
    delete shown.draft
    await expect(worktrees.remove(target, 'keep', shown)).rejects.toMatchObject({
      code: 'restricted',
      data: { reason: 'worktree.draftNeedsDesktop' },
    })
    expect(await readFile(file, 'utf8')).toBe('private')
  })

  it.each(['repository drafts', 'repositories'])(
    'refuses an older client missing %s',
    async (missing) => {
      const { entries, both } = await twoCheckouts()
      const file = path.join(entries[1]!.path, 'draft')
      await writeFile(file, 'private')
      const target = { projectPath: repo, record: both, into: [] }
      const shown = inspection(await worktrees.inspect(target), process.platform as Platform)
      if (missing === 'repositories') delete shown.repositories
      else for (const part of shown.repositories!) delete part.draft
      await expect(worktrees.remove(target, 'keep', shown)).rejects.toMatchObject({
        code: 'restricted',
        data: { reason: 'worktree.draftNeedsDesktop' },
      })
      expect(await readFile(file, 'utf8')).toBe('private')
      expect(await isThere(entries[0]!.path)).toBe(true)
    },
  )

  it.each(['replace', 'rewrite', 'stage'])(
    'rejects stale draft consent after %s',
    async (change) => {
      const record = worktree('draft')
      const file = path.join(record.path, 'draft')
      await writeFile(file, 'first')
      const target = { projectPath: repo, record, into: [] }
      const shown = inspection(await worktrees.inspect(target), process.platform as Platform)
      if (change === 'replace') await rename(file, file + '.new')
      else if (change === 'stage') git(record.path, 'add', 'draft')
      else await writeFile(file, 'later')
      await expect(worktrees.remove(target, 'keep', shown)).rejects.toMatchObject({
        code: 'conflict',
      })
      expect(await isThere(record.path)).toBe(true)
      const again = await worktrees.inspect(target)
      expect(await worktrees.remove(target, 'keep', again)).toMatchObject({ removed: true })
    },
  )

  it('removes a branch merged into the task and keeps one that holds work, saying why', async () => {
    const main = worktree('task')
    const merged = worktree('merged', 'task')
    const dirty = worktree('dirty', 'task')
    const ahead = worktree('ahead', 'task')
    await commit(merged.path, 'b.txt')
    git(main.path, 'merge', '-q', '--no-ff', '-m', 'merge', 'merged')
    await writeFile(path.join(dirty.path, 'draft.txt'), 'draft\n')
    await commit(ahead.path, 'c.txt')
    const record = task(
      lane('main', main, 'open'),
      lane('l1', merged, 'merged'),
      lane('l2', dirty, 'abandoned'),
      lane('l3', ahead, 'abandoned'),
    )

    await branches.clean(record)

    expect(record.lanes.map((entry) => entry.state)).toEqual([
      'open',
      'removed',
      'abandoned',
      'abandoned',
    ])
    expect(await isThere(merged.path)).toBe(false)
    expect(await isThere(path.join(dirty.path, 'draft.txt'))).toBe(true)
    expect(keptWorktrees(record)).toEqual([
      {
        lane: 'l2',
        path: dirty.path,
        branch: 'dirty',
        holds: [{ repo, path: dirty.path, why: 'uncommitted', count: 1 }],
      },
      {
        lane: 'l3',
        path: ahead.path,
        branch: 'ahead',
        holds: [{ repo, path: ahead.path, why: 'unpushed', count: 1 }],
      },
    ])
    expect(saves).toBe(1)
  })

  function squash(at: string, branch: string): void {
    git(at, 'merge', '-q', '--squash', branch)
    git(at, 'commit', '-q', '-m', 'combine lane changes')
  }

  describe('with 1,000 remote branches', () => {
    async function packRemotes(folder: string, gitDir: string): Promise<void> {
      const oid = git(folder, 'rev-parse', 'HEAD')
      const lines = Array.from(
        { length: 1000 },
        (_, i) => `${oid} refs/remotes/origin/team/feature-${String(i).padStart(6, '0')}`,
      )
      await writeFile(path.join(gitDir, 'packed-refs'), lines.join('\n') + '\n')
    }

    beforeEach(async () => {
      const run = createExec(() => ({ ...process.env, ...ENV })).exec
      trees = createWorktreeGit({
        exec: (file, args, options) => {
          if ([file, ...args].join(' ').length > 32767) {
            return Promise.resolve({
              code: null,
              stdout: '',
              stderr: '',
              failure: 'spawn' as const,
              message: 'spawn ENAMETOOLONG',
            })
          }
          return run(file, args, options)
        },
        platform: process.platform as Platform,
        homeDir: path.join(dir, 'home'),
      })
      worktrees = taskWorktreeRemoval(trees, {
        worktreeUsers: () => [],
        usersBesideTask: () => [],
        closeUsers: async () => {},
      })
      const remote = path.join(dir, 'remote')
      git(dir, 'init', '-q', '--bare', remote)
      git(repo, 'remote', 'add', 'origin', remote)
    })

    it('inspects and removes an untouched worktree', async () => {
      await packRemotes(repo, path.join(repo, '.git'))
      const plain = worktree('plain')
      const expected = await trees.inspect(repo, plain)
      expect(expected).toMatchObject({ merged: true, unpushed: 0 })
      await trees.remove(repo, plain, { branch: 'delete', expected, onlySettled: true })
      expect(await isThere(plain.path)).toBe(false)
      expect(git(repo, 'branch', '--list', plain.branch)).toBe('')
    })

    it.each(['merge', 'squash'])('cleans a lane after a %s', async (how) => {
      await packRemotes(repo, path.join(repo, '.git'))
      // The wider remote query also returns refs outside the configured targets.
      git(repo, 'update-ref', 'refs/remotes/unconfigured/\uFFFD', 'HEAD')
      const main = worktree('task')
      const parallel = worktree('parallel', 'task')
      await commit(parallel.path, 'work.txt')
      if (how === 'squash') squash(main.path, parallel.branch)
      else git(main.path, 'merge', '--no-ff', '-m', 'merge lane', parallel.branch)
      const record = task(lane('main', main, 'open'), lane('l1', parallel, 'merged'))
      expect(await branches.inspect(record, 'l1')).toMatchObject({ merged: true })
      await branches.clean(record)
      expect(await isThere(parallel.path)).toBe(false)
      expect(git(repo, 'branch', '--list', parallel.branch)).toBe('')
      expect(git(repo, 'show', 'task:work.txt')).toBe('work.txt')
    })

    it('lists the one unpushed lane commit and keeps it', async () => {
      await packRemotes(repo, path.join(repo, '.git'))
      const main = worktree('task')
      const parallel = worktree('parallel', 'task')
      await commit(parallel.path, 'work.txt')
      const oid = git(parallel.path, 'rev-parse', 'HEAD')
      const record = task(lane('main', main, 'open'), lane('l1', parallel, 'merged'))
      const state = await branches.inspect(record, 'l1')
      expect(state).toMatchObject({ merged: false, unpushed: 1 })
      expect(state?.commits).toEqual([{ oid, subject: 'add work.txt' }])
      await branches.clean(record)
      expect(keptWorktrees(record)[0]?.holds).toEqual([
        { repo, path: parallel.path, why: 'unpushed', count: 1 },
      ])
      expect(await isThere(parallel.path)).toBe(true)
      expect(git(repo, 'rev-parse', parallel.branch)).toBe(oid)
    })

    it('counts and protects a detached lane commit', async () => {
      await packRemotes(repo, path.join(repo, '.git'))
      const main = worktree('task')
      const parallel = worktree('parallel', 'task')
      git(parallel.path, 'switch', '--detach')
      await commit(parallel.path, 'loose.txt')
      const oid = git(parallel.path, 'rev-parse', 'HEAD')
      const record = task(lane('main', main, 'open'), lane('l1', parallel, 'merged'))
      const state = await branches.inspect(record, 'l1')
      expect(state?.unsaved).toEqual({
        count: 1,
        branch: null,
        commits: [{ oid, subject: 'add loose.txt' }],
      })
      await branches.clean(record)
      expect(keptWorktrees(record)[0]?.holds).toEqual([
        { repo, path: parallel.path, why: 'unpushed', count: 1 },
      ])
      expect(git(parallel.path, 'rev-parse', 'HEAD')).toBe(oid)
    })

    it.each([false, true])('checks a submodule with an unpushed commit: %s', async (local) => {
      const plain = worktree('plain')
      const source = await repository(path.join(dir, 'source'))
      git(plain.path, '-c', 'protocol.file.allow=always', 'submodule', 'add', source, 'part')
      git(plain.path, 'commit', '-qm', 'add submodule')
      git(plain.path, 'push', '-q', 'origin', 'HEAD:refs/heads/main')
      const part = path.join(plain.path, 'part')
      await packRemotes(part, git(part, 'rev-parse', '--absolute-git-dir'))
      if (local) {
        git(part, 'switch', '-c', 'local')
        await commit(part, 'private.txt')
        git(part, 'switch', 'main')
      }
      const expected = await trees.inspect(repo, plain)
      expect(expected).toMatchObject({ uncommitted: 0, unpushed: 0 })
      const removal = trees.remove(repo, plain, {
        branch: 'discard',
        checkHiddenWork: true,
        expected,
      })
      if (local) {
        await expect(removal).rejects.toMatchObject({ found: { reason: 'unpushed' } })
        expect(git(part, 'show', 'local:private.txt')).toBe('private.txt')
      } else {
        await expect(removal).resolves.toMatchObject({ branchDeleted: true })
        expect(await isThere(plain.path)).toBe(false)
      }
    })
  })

  it.each(['task squash', 'origin/main squash', 'task cherry-pick', 'local main', 'local dev'])(
    'removes a parallel worktree after a %s merge',
    async (how) => {
      if (how === 'local dev') git(repo, 'branch', '-m', 'dev')
      const main = worktree('task', how === 'local dev' ? 'dev' : 'main')
      if (how === 'origin/main squash') {
        await commit(main.path, 'task.txt')
        git(repo, 'merge', '--ff-only', main.branch)
      }
      const parallel = worktree('parallel', 'task')
      if (how === 'local dev') parallel.base = 'dev'
      const record = task(lane('main', main, 'open'), lane('l1', parallel, 'merged'))
      await commit(parallel.path, 'first.txt')
      await commit(parallel.path, 'second.txt')
      if (how === 'origin/main squash') {
        const remote = path.join(dir, 'remote')
        git(dir, 'init', '-q', '--bare', remote)
        git(repo, 'remote', 'add', 'origin', remote)
        squash(repo, parallel.branch)
        git(repo, 'push', '-q', 'origin', 'main')
        git(repo, 'reset', '--hard', main.baseOid)
      } else if (how === 'task squash') {
        squash(main.path, parallel.branch)
      } else if (how === 'task cherry-pick') {
        await commit(main.path, 'unrelated.txt')
        git(main.path, 'cherry-pick', `${parallel.baseOid}..${parallel.branch}`)
      } else {
        git(repo, 'merge', '-q', '--no-ff', '-m', 'merge lane', parallel.branch)
      }

      expect(await branches.inspect(record, 'l1')).toMatchObject({ merged: true })
      await branches.clean(record)
      expect(await isThere(parallel.path)).toBe(false)
      expect(git(repo, 'branch', '--list', parallel.branch)).toBe('')
      expect(record.lanes[1]!.state).toBe('removed')
    },
  )

  it.each(['--no-ff', '--ff-only'])(
    'removes a lane after a %s merge and a later task edit to the same file',
    async (mode) => {
      const main = worktree('task')
      const parallel = worktree('parallel', 'task')
      const record = task(lane('main', main, 'open'), lane('l1', parallel, 'merged'))
      await writeFile(path.join(parallel.path, 'a.txt'), 'lane edit\n')
      git(parallel.path, 'commit', '-qam', 'lane edit')
      const tip = git(parallel.path, 'rev-parse', 'HEAD')
      git(main.path, 'merge', '-q', mode, '-m', 'merge lane', parallel.branch)
      await writeFile(path.join(main.path, 'a.txt'), 'later edit\n')
      git(main.path, 'commit', '-qam', 'later edit')

      expect(await branches.inspect(record, 'l1')).toMatchObject({ merged: true })
      await branches.clean(record)
      expect(await isThere(parallel.path)).toBe(false)
      expect(git(repo, 'branch', '--list', parallel.branch)).toBe('')
      expect(git(repo, 'merge-base', tip, main.branch)).toBe(tip)
      expect(git(repo, 'show', 'task:a.txt')).toBe('later edit')
    },
  )

  it.each(['merge reverted', 'merged empty commit'])(
    'removes a lane whose commit remains in task history (%s)',
    async (how) => {
      const main = worktree('task')
      const parallel = worktree('parallel', 'task')
      const record = task(lane('main', main, 'open'), lane('l1', parallel, 'merged'))
      if (how === 'merge reverted') await commit(parallel.path, 'work.txt')
      else git(parallel.path, 'commit', '-q', '--allow-empty', '-m', 'checkpoint')
      const tip = git(parallel.path, 'rev-parse', 'HEAD')
      git(main.path, 'merge', '-q', '--ff-only', parallel.branch)
      if (how === 'merge reverted') git(main.path, 'revert', '--no-edit', 'HEAD')

      expect(await branches.inspect(record, 'l1')).toMatchObject({ merged: true })
      await branches.clean(record)
      expect(await isThere(parallel.path)).toBe(false)
      expect(git(repo, 'branch', '--list', parallel.branch)).toBe('')
      expect(git(repo, 'merge-base', tip, main.branch)).toBe(tip)
      if (how === 'merge reverted') expect(git(repo, 'show', 'task^:work.txt')).toBe('work.txt')
    },
  )

  it('saves the lane when only a remote descendant retains its original edit', async () => {
    const main = worktree('task')
    const parallel = worktree('parallel', 'task')
    const record = task(lane('main', main, 'open'), lane('l1', parallel, 'merged'))
    await commit(parallel.path, 'work.txt')
    const tip = git(parallel.path, 'rev-parse', 'HEAD')
    const remote = path.join(dir, 'remote')
    git(dir, 'init', '-q', '--bare', remote)
    git(repo, 'remote', 'add', 'origin', remote)
    git(repo, 'merge', '--ff-only', parallel.branch)
    await writeFile(path.join(repo, 'work.txt'), 'later edit\n')
    git(repo, 'commit', '-qam', 'later edit')
    git(repo, 'push', '-q', 'origin', 'main')
    git(repo, 'reset', '--hard', main.baseOid)

    expect(await branches.inspect(record, 'l1')).toMatchObject({ merged: true })
    await branches.clean(record)
    expect(await isThere(parallel.path)).toBe(false)
    expect(git(repo, 'branch', '--list', parallel.branch)).toBe('')
    const ref = git(repo, 'for-each-ref', '--format=%(refname)', 'refs/yuyu/removed/')
    expect(ref).toMatch(/^refs\/yuyu\/removed\//)
    expect(git(repo, 'rev-parse', ref)).toBe(tip)
    expect(git(repo, 'show', ref + ':work.txt')).toBe('work.txt')
  })

  it.each(['timeout', 'truncated'])('keeps the lane on ancestry read failure (%s)', async (how) => {
    const main = worktree('task')
    const parallel = worktree('parallel', 'task')
    await commit(parallel.path, 'work.txt')
    git(main.path, 'merge', '--ff-only', parallel.branch)
    const tip = git(repo, 'rev-parse', parallel.branch)
    const run = createExec(() => ({ ...process.env, ...ENV })).exec
    const manager = createWorktreeGit({
      exec: async (file, args, options) => {
        const result = await run(file, args, options)
        if (!args.includes('--contains=' + tip)) return result
        return how === 'timeout'
          ? { ...result, code: null, failure: 'timeout' }
          : { ...result, stdout: result.stdout.slice(0, -1) }
      },
      platform: process.platform as Platform,
      homeDir: path.join(dir, 'home'),
    })
    const removal = taskWorktreeRemoval(manager, {
      worktreeUsers: () => [],
      usersBesideTask: () => [],
      closeUsers: async () => {},
    })
    const target = { projectPath: repo, record: parallel, into: [main.branch] }
    expect(await removal.remove(target, 'delete')).toMatchObject({ removed: false })
    expect(await isThere(parallel.path)).toBe(true)
    expect(git(repo, 'rev-parse', parallel.branch)).toBe(tip)
  })

  it.each(['empty', 'undone', 'reset', 'squash reverted', 'pick reverted'])(
    'keeps the lane when its changes are missing (%s)',
    async (how) => {
      const main = worktree('task')
      const parallel = worktree('parallel', 'task')
      const record = task(lane('main', main, 'open'), lane('l1', parallel, 'merged'))
      if (how === 'empty') {
        git(parallel.path, 'commit', '-q', '--allow-empty', '-m', 'checkpoint')
      } else {
        await commit(parallel.path, 'work.txt')
        if (how === 'undone') {
          git(parallel.path, 'revert', '--no-edit', 'HEAD')
        } else {
          await commit(main.path, 'unrelated.txt')
          if (how === 'pick reverted') git(main.path, 'cherry-pick', parallel.branch)
          else squash(main.path, parallel.branch)
          expect(await branches.inspect(record, 'l1')).toMatchObject({ merged: true })
          if (how === 'reset') git(main.path, 'reset', '--hard', main.baseOid)
          else git(main.path, 'revert', '--no-edit', 'HEAD')
        }
      }
      const tip = git(parallel.path, 'rev-parse', 'HEAD')
      expect(await branches.inspect(record, 'l1')).toMatchObject({ merged: false })
      await branches.clean(record)
      expect(await isThere(parallel.path)).toBe(true)
      expect(git(repo, 'rev-parse', 'refs/heads/parallel')).toBe(tip)
    },
  )

  it('removes only the squashed lane when two lanes edit the same line', async () => {
    const main = worktree('task')
    const first = worktree('first', 'task')
    const second = worktree('second', 'task')
    for (const item of [first, second]) {
      await writeFile(path.join(item.path, 'a.txt'), `${item.branch}\n`)
      git(item.path, 'commit', '-qam', item.branch)
    }
    squash(main.path, first.branch)
    const record = task(
      lane('main', main, 'open'),
      lane('l1', first, 'merged'),
      lane('l2', second, 'merged'),
    )
    expect(await branches.inspect(record, 'l1')).toMatchObject({ merged: true })
    expect(await branches.inspect(record, 'l2')).toMatchObject({ merged: false })
    await branches.clean(record)
    expect(await isThere(first.path)).toBe(false)
    expect(await isThere(second.path)).toBe(true)
    expect(git(repo, 'show', 'second:a.txt')).toBe('second')
  })

  it.each([true, false])('keeps a deletion main never received (reset: %s)', async (reset) => {
    const main = worktree('task')
    await commit(main.path, 'new.txt')
    const parallel = worktree('parallel', 'task')
    git(parallel.path, 'rm', 'new.txt')
    git(parallel.path, 'commit', '-qm', 'remove file')
    if (reset) git(main.path, 'reset', '--hard', main.baseOid)
    const record = task(lane('main', main, 'open'), lane('l1', parallel, 'merged'))
    expect(await branches.inspect(record, 'l1')).toMatchObject({ merged: false })
    await branches.clean(record)
    expect(await isThere(parallel.path)).toBe(true)
    expect(git(repo, 'show', 'parallel^:new.txt')).toBe('new.txt')
  })

  it('keeps a lane that restores the original text of a file only the task changed', async () => {
    const main = worktree('task')
    await writeFile(path.join(main.path, 'a.txt'), 'task edit\n')
    git(main.path, 'commit', '-qam', 'edit text')
    const parallel = worktree('parallel', 'task')
    git(parallel.path, 'revert', '--no-edit', 'HEAD')
    const record = task(lane('main', main, 'open'), lane('l1', parallel, 'merged'))
    expect(await branches.inspect(record, 'l1')).toMatchObject({ merged: false })
    await branches.clean(record)
    expect(await isThere(parallel.path)).toBe(true)
  })

  it('keeps a squash after the task changes another line in the same file', async () => {
    const main = worktree('task')
    const file = 'a.txt'
    const edit = async (at: string, contents: string) => {
      await writeFile(path.join(at, file), contents)
      git(at, 'commit', '-qam', 'update text')
    }
    await edit(main.path, 'one\ntwo\nthree\n')
    const parallel = worktree('parallel', 'task')
    await edit(parallel.path, 'first\ntwo\nthree\n')
    squash(main.path, parallel.branch)
    await edit(main.path, 'first\ntwo\nlast\n')
    const record = task(lane('main', main, 'open'), lane('l1', parallel, 'merged'))
    expect(await branches.inspect(record, 'l1')).toMatchObject({ merged: false })
    await branches.clean(record)
    expect(await isThere(parallel.path)).toBe(true)
    expect(git(repo, 'show', 'parallel:a.txt')).toBe('first\ntwo\nthree')
  })

  it('keeps the autostash of an unfinished merge on a branch', async () => {
    const main = worktree('task')
    const parallel = worktree('parallel', 'task')
    await commit(parallel.path, 'work.txt')
    squash(main.path, parallel.branch)
    await writeFile(path.join(parallel.path, 'a.txt'), 'private draft\n')
    git(parallel.path, 'merge', '--no-commit', '--no-ff', '--autostash', main.branch)
    expect(git(parallel.path, 'status', '--porcelain')).toBe('')
    const record = task(lane('main', main, 'open'), lane('l1', parallel, 'merged'))
    await branches.clean(record)
    expect(await isThere(parallel.path)).toBe(true)
    expect(git(parallel.path, 'show', 'MERGE_AUTOSTASH:a.txt')).toBe('private draft')
    expect(git(repo, 'show', 'parallel:work.txt')).toBe('work.txt')
  })

  it('rejects a matching tree on a branch that never received the fork', async () => {
    const main = worktree('task')
    await commit(main.path, 'task.txt')
    const parallel = worktree('parallel', 'task')
    await commit(parallel.path, 'work.txt')
    squash(repo, parallel.branch)
    const record = task(lane('main', main, 'open'), lane('l1', parallel, 'merged'))
    await branches.clean(record)
    expect(await isThere(parallel.path)).toBe(true)
    expect(git(repo, 'show', 'parallel:work.txt')).toBe('work.txt')
  })

  it('does not combine fork ancestry and edits from different targets', async () => {
    const edit = async (at: string, text: string) => {
      await writeFile(path.join(at, 'a.txt'), text)
      git(at, 'commit', '-qam', 'edit')
    }
    await edit(repo, 'one\ntwo\nthree\n')
    const main = worktree('task')
    await edit(main.path, 'first\ntwo\nthree\n')
    const parallel = worktree('parallel', 'task')
    git(parallel.path, 'revert', '--no-edit', 'HEAD')
    await edit(repo, 'one\ntwo\nlast\n')
    const record = task(lane('main', main, 'open'), lane('l1', parallel, 'merged'))
    await branches.clean(record)
    expect(await isThere(parallel.path)).toBe(true)
    expect(git(repo, 'show', 'parallel:a.txt')).toBe('one\ntwo\nthree')
  })

  it.each(['merge driver', 'git replace'])('ignores misleading results from %s', async (how) => {
    await writeFile(path.join(repo, '.gitattributes'), 'a.txt merge=keep\n')
    git(repo, 'add', '.gitattributes')
    git(repo, 'commit', '-qm', 'attributes')
    const main = worktree('task')
    const parallel = worktree('parallel', 'task')
    for (const item of [main, parallel]) {
      await writeFile(path.join(item.path, 'a.txt'), item.branch)
      git(item.path, 'commit', '-qam', item.branch)
    }
    if (how === 'git replace') git(repo, 'replace', main.branch, parallel.branch)
    else git(repo, 'config', 'merge.keep.driver', 'true')
    const record = task(lane('main', main, 'open'), lane('l1', parallel, 'merged'))
    await branches.clean(record)
    expect(await isThere(parallel.path)).toBe(true)
    expect(git(repo, '--no-replace-objects', 'show', 'parallel:a.txt')).toBe('parallel')
    expect(git(repo, '--no-replace-objects', 'show', 'task:a.txt')).toBe('task')
  })

  it('backs up the lane before deleting it even with stale remote tracking refs', async () => {
    const main = worktree('task')
    const parallel = worktree('parallel', 'task')
    await commit(parallel.path, 'work.txt')
    const tip = git(repo, 'rev-parse', parallel.branch)
    const remote = path.join(dir, 'remote')
    git(dir, 'init', '-q', '--bare', remote)
    git(repo, 'remote', 'add', 'origin', remote)
    squash(repo, parallel.branch)
    git(repo, 'push', '-q', 'origin', 'main', 'parallel')
    git(repo, 'reset', '--hard', main.baseOid)
    git(remote, 'update-ref', 'refs/heads/main', main.baseOid)
    git(remote, 'update-ref', '-d', 'refs/heads/parallel')
    const record = task(lane('main', main, 'open'), lane('l1', parallel, 'merged'))
    await branches.clean(record)
    expect(await isThere(parallel.path)).toBe(false)
    expect(git(repo, 'branch', '--list', 'parallel')).toBe('')
    const ref = git(repo, 'for-each-ref', '--format=%(refname)', 'refs/yuyu/removed/')
    expect(ref).toMatch(/^refs\/yuyu\/removed\//)
    expect(git(repo, 'rev-parse', ref)).toBe(tip)
    expect(git(repo, 'show', ref + ':work.txt')).toBe('work.txt')
  })

  it.each(['task', 'TASK'])('rejects an unrelated case variant of %s', async (name) => {
    const main = worktree('task')
    const parallel = worktree('parallel', 'task')
    await commit(parallel.path, 'work.txt')
    git(repo, 'pack-refs', '--all')
    git(repo, 'update-ref', 'refs/heads/Task', 'refs/heads/parallel')
    git(repo, 'pack-refs', '--all')
    expect(git(repo, 'rev-parse', 'task')).toBe(main.baseOid)
    const manager = createWorktreeGit({
      exec: createExec(() => ({ ...process.env, ...ENV })).exec,
      platform: process.platform === 'win32' ? 'win32' : 'darwin',
      homeDir: path.join(dir, 'home'),
    })
    const removal = taskWorktreeRemoval(manager, {
      worktreeUsers: () => [],
      usersBesideTask: () => [],
      closeUsers: async () => {},
    })
    const target = { projectPath: repo, record: parallel, into: [name] }
    expect(await removal.remove(target, 'delete')).toMatchObject({ removed: false })
    expect(await isThere(parallel.path)).toBe(true)
    expect(git(repo, 'show', 'parallel:work.txt')).toBe('work.txt')
  })

  it.each(['commit', 'branch', 'multi'])('checks the checkout after backup (%s)', async (how) => {
    const main = worktree('task')
    const parallel = worktree('parallel', 'task')
    await commit(parallel.path, 'work.txt')
    squash(main.path, parallel.branch)
    if (how === 'multi') {
      const nested = path.join(dir, 'container', 'project')
      await mkdir(path.dirname(nested))
      git(repo, 'worktree', 'move', parallel.path, nested)
      parallel.path = nested
    }
    const record =
      how === 'multi'
        ? {
            ...parallel,
            path: path.dirname(parallel.path),
            repositories: [{ ...parallel, repo }],
          }
        : parallel
    const run = createExec(() => ({ ...process.env, ...ENV })).exec
    let switched = false
    const manager = createWorktreeGit({
      exec: async (file, args, options) => {
        const result = await run(file, args, options)
        if (!switched && args.includes('refs/yuyu/removed/') && !args.includes('--points-at')) {
          switched = true
          if (how === 'commit') {
            git(parallel.path, 'switch', '--detach')
            await commit(parallel.path, 'late.txt')
          } else {
            git(parallel.path, 'switch', '-c', 'other')
          }
        }
        return result
      },
      platform: process.platform as Platform,
      homeDir: path.join(dir, 'home'),
    })
    const removal = taskWorktreeRemoval(manager, {
      worktreeUsers: () => [],
      usersBesideTask: () => [],
      closeUsers: async () => {},
    })
    const target = { projectPath: repo, record, into: [main.branch] }
    const result = await removal.remove(target, 'delete')
    expect(switched).toBe(true)
    expect(result.removed).toBe(false)
    expect(await isThere(parallel.path)).toBe(true)
    expect(git(repo, 'show', 'parallel:work.txt')).toBe('work.txt')
    if (how === 'commit') expect(git(parallel.path, 'show', 'HEAD:late.txt')).toBe('late.txt')
    else expect(git(parallel.path, 'branch', '--show-current')).toBe('other')
  })

  it('folds the task branch name and rechecks its tip before deletion', async () => {
    const main = worktree('Task')
    const parallel = worktree('parallel', main.branch)
    await commit(parallel.path, 'work.txt')
    squash(main.path, parallel.branch)
    const manager = createWorktreeGit({
      exec: createExec(() => ({ ...process.env, ...ENV })).exec,
      platform: process.platform === 'win32' ? 'win32' : 'darwin',
      homeDir: path.join(dir, 'home'),
    })
    const removal = taskWorktreeRemoval(
      {
        inspect: manager.inspect,
        remove: (project, record, options) => {
          git(main.path, 'reset', '--hard', main.baseOid)
          return manager.remove(project, record, options)
        },
      },
      { worktreeUsers: () => [], usersBesideTask: () => [], closeUsers: async () => {} },
    )
    const target = { projectPath: repo, record: parallel, into: ['task'] }
    expect(await removal.inspect(target)).toMatchObject({ merged: true })
    expect(await removal.remove(target, 'delete')).toMatchObject({ removed: false })
    expect(git(main.path, 'rev-parse', 'HEAD')).toBe(main.baseOid)
    expect(await isThere(parallel.path)).toBe(true)
  })

  it.each(['commit', 'branch'])(
    'keeps a parallel branch when the task resets past its fork point (%s)',
    async (base) => {
      const main = worktree('task')
      await commit(main.path, 'work.txt')
      const parallel = worktree('parallel', 'task')
      if (base === 'branch') parallel.base = main.branch
      const record = task(lane('main', main, 'open'), lane('l1', parallel, 'merged'))
      git(main.path, 'reset', '--hard', main.baseOid)

      const state = await branches.inspect(record, 'l1')
      await branches.clean(record)

      expect(state).toMatchObject({ merged: false, unpushed: 1 })
      expect(await isThere(parallel.path)).toBe(true)
      expect(git(repo, 'rev-parse', 'refs/heads/parallel')).toBe(parallel.baseOid)
      expect(keptWorktrees(record)[0]!.holds).toEqual([
        { repo, path: parallel.path, why: 'unpushed', count: 1 },
      ])
    },
  )

  it('keeps a parallel commit checked out only at the detached project HEAD', async () => {
    const main = worktree('task')
    const parallel = worktree('parallel', 'task')
    await commit(parallel.path, 'work.txt')
    const tip = git(parallel.path, 'rev-parse', 'HEAD')
    git(main.path, 'merge', '-q', '--ff-only', parallel.branch)
    git(main.path, 'reset', '--hard', main.baseOid)
    git(repo, 'switch', '-q', '--detach', tip)
    const record = task(lane('main', main, 'open'), lane('l1', parallel, 'merged'))

    const state = await branches.inspect(record, 'l1')
    await branches.clean(record)

    expect(state).toMatchObject({ merged: false, unpushed: 1 })
    expect(await isThere(parallel.path)).toBe(true)
    expect(git(repo, 'rev-parse', 'refs/heads/parallel')).toBe(tip)
  })

  it.each(['fork', 'parallel'])(
    'keeps an empty %s commit after the task resets to an identical tree',
    async (on) => {
      const main = worktree('task')
      const empty = (at: string) => git(at, 'commit', '-q', '--allow-empty', '-m', 'checkpoint')
      if (on === 'fork') empty(main.path)
      const parallel = worktree('parallel', 'task')
      if (on === 'parallel') {
        empty(parallel.path)
        git(main.path, 'merge', '-q', '--ff-only', parallel.branch)
      }
      const tip = git(parallel.path, 'rev-parse', 'HEAD')
      git(main.path, 'reset', '--hard', main.baseOid)
      const record = task(lane('main', main, 'open'), lane('l1', parallel, 'merged'))

      const state = await branches.inspect(record, 'l1')
      await branches.clean(record)

      expect(state).toMatchObject({ merged: false, unpushed: 1 })
      expect(await isThere(parallel.path)).toBe(true)
      expect(git(repo, 'rev-parse', 'refs/heads/parallel')).toBe(tip)
    },
  )

  it('removes an unused parallel worktree cancelled before attachment to its task', async () => {
    const main = worktree('task')
    await commit(main.path, 'work.txt')
    const base = git(main.path, 'rev-parse', 'HEAD')
    const pending = { ...lane('l1', main, 'open'), base, worktree: null }
    const record = task(lane('main', main, 'open'), pending)
    const round = { id: 'r1', lane: pending.id, stepId: 'front', state: 'starting' } as RoundRecord
    record.rounds = [round]
    record.status = 'running'
    const create: TaskWorktrees['create'] = async (_project, request) => {
      const created = worktree(request.branch!, request.base)
      record.status = 'cancelled'
      return created
    }
    let targets: string[] = []
    const remove: TaskWorktrees['remove'] = (target, ...args) => {
      targets = target.into
      return worktrees.remove(target, ...args)
    }
    const deps: Partial<TaskEngineDeps> = {
      worktrees: { ...worktrees, create, remove },
      log: () => {},
    }
    const engine = new TaskEngine(deps as TaskEngineDeps)
    engine['tasks'].set(record.id, record)
    try {
      const result = await engine['prepareLaneForLaunch'](record.id, round.id, record, round)
      expect(result.ok).toBe(false)
      expect(record.status).toBe('cancelled')
      expect(pending.worktree).toBeNull()
      expect(targets).toEqual([main.branch])
      expect(await isThere(path.join(dir, 'drive', 'task-front'))).toBe(false)
      expect(git(repo, 'branch', '--list', 'task-front')).toBe('')
      expect(git(repo, 'rev-parse', 'refs/heads/task')).toBe(base)
    } finally {
      engine.close()
    }
  })

  it.each(['origin/feature', 'commit'])(
    'recognizes an unchanged fork from %s now reachable only from origin/dev',
    async (from) => {
      const remote = path.join(dir, 'remote')
      git(dir, 'init', '-q', '--bare', remote)
      git(repo, 'remote', 'add', 'origin', remote)
      git(repo, 'switch', '-q', '-c', 'feature')
      await commit(repo, 'feature.txt')
      const oid = git(repo, 'rev-parse', 'HEAD')
      git(repo, 'push', '-q', 'origin', 'feature')
      git(repo, 'switch', '-q', '-c', 'dev', 'main')
      git(repo, 'merge', '-q', '--no-ff', '-m', 'merge feature', 'feature')
      git(repo, 'push', '-q', 'origin', 'dev')
      git(repo, 'switch', '-q', 'main')
      git(repo, 'branch', '-D', 'dev', 'feature')
      const fork = worktree('fork', from === 'commit' ? oid : from)
      if (from !== 'commit') fork.base = from
      git(repo, 'push', '-q', 'origin', '--delete', 'feature')

      expect(await trees.inspect(repo, fork)).toMatchObject({ merged: true, unpushed: 0 })
    },
  )

  it('recognizes an unchanged fork kept by another local branch', async () => {
    const main = worktree('task')
    await commit(main.path, 'work.txt')
    const fork = worktree('fork', 'task')
    await commit(main.path, 'later.txt')
    expect(await trees.inspect(repo, fork)).toMatchObject({ merged: true, unpushed: 0 })
  })

  it('keeps a fork held only by its own branch and hidden recovery refs', async () => {
    const main = worktree('task')
    await commit(main.path, 'work.txt')
    const fork = worktree('fork', 'task')
    git(main.path, 'reset', '--hard', main.baseOid)
    git(repo, 'update-ref', 'refs/yuyu/removed/old', fork.baseOid)
    git(repo, 'fetch', '-q', '.', 'fork')
    git(repo, 'tag', 'checkpoint', fork.baseOid)
    git(repo, 'update-ref', 'refs/remotes/gone/old', fork.baseOid)
    const record = task(lane('main', main, 'open'), lane('l1', fork, 'merged'))

    const state = await trees.inspect(repo, fork)
    await branches.clean(record)

    expect(state).toMatchObject({ merged: false, unpushed: 1 })
    expect(await isThere(fork.path)).toBe(true)
    expect(git(repo, 'rev-parse', 'refs/heads/fork')).toBe(fork.baseOid)
  })

  it('keeps every worktree and branch of a stopped task, clean ones too', async () => {
    const main = worktree('task')
    const merged = worktree('merged', 'task')
    const clean = worktree('clean', 'task')
    const dirty = worktree('dirty', 'task')
    const gone = worktree('gone', 'task')
    await writeFile(path.join(dirty.path, 'draft.txt'), 'draft\n')
    git(repo, 'worktree', 'remove', gone.path)
    const record = task(
      lane('main', main, 'open'),
      lane('l1', merged, 'merged'),
      lane('l2', clean, 'abandoned'),
      lane('l3', dirty, 'abandoned'),
      lane('l4', gone, 'abandoned'),
    )
    record.status = 'cancelled'

    await branches.clean(record)
    // The next start looks again.
    await branches.reconcile()

    for (const kept of [main, merged, clean, dirty]) expect(await isThere(kept.path)).toBe(true)
    expect(record.lanes.map((entry) => entry.state)).toEqual([
      'open',
      'merged',
      'abandoned',
      'abandoned',
      'removed',
    ])
    expect(keptWorktrees(record).map((entry) => entry.lane)).toEqual(['l3'])
    expect(git(repo, 'branch', '--format=%(refname:short)').split('\n').sort()).toEqual([
      'clean',
      'dirty',
      'gone',
      'main',
      'merged',
      'task',
    ])
  })

  it('removes a kept worktree only as the user was shown it', async () => {
    const dirty = worktree('dirty')
    await writeFile(path.join(dirty.path, 'draft.txt'), 'draft\n')
    const record = task(lane('l1', dirty, 'abandoned'))
    await branches.clean(record)

    const shown = await branches.inspect(record, 'l1')
    await writeFile(path.join(dirty.path, 'more.txt'), 'more\n')
    await expect(branches.removeKept(record, 'l1', shown!)).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(await isThere(dirty.path)).toBe(true)

    const again = await branches.inspect(record, 'l1')
    expect(await branches.removeKept(record, 'l1', again!)).toEqual({ removed: true })
    expect(await isThere(dirty.path)).toBe(false)
    expect(keptWorktrees(record)).toEqual([])
  })

  it.each(['already open', 'restored during removal'])(
    'keeps another session’s checkout when it is %s',
    async (when) => {
      const tree = worktree('shared')
      const record = task(lane('lane', tree, 'merged'))
      if (when === 'already open') others.add(tree.path)
      else {
        const remove = trees.remove
        trees.remove = async (...args) => {
          others.add(tree.path)
          return remove(...args)
        }
      }
      await branches.reconcile()
      expect(await isThere(tree.path)).toBe(true)
      expect(record.lanes[0]!.state).toBe('merged')
      expect(git(repo, 'branch', '--list', tree.branch)).toContain(tree.branch)
      expect(closed).toEqual([])
    },
  )

  it.each(['manual', 'symlink'])('leaves a replacement %s worktree alone', async (how) => {
    if (how === 'symlink' && process.platform === 'win32') return
    const tree = worktree('obsolete')
    const record = task(lane('lane', tree, 'merged'))
    git(repo, 'worktree', 'remove', tree.path)
    const personal = how === 'manual' ? tree.path : path.join(dir, 'outside')
    git(repo, 'worktree', 'add', '-q', '-b', 'personal', personal, 'main')
    if (how === 'symlink') await symlink(personal, tree.path)
    await branches.reconcile()
    expect(await isThere(path.join(personal, 'a.txt'))).toBe(true)
    expect(git(personal, 'branch', '--show-current')).toBe('personal')
    expect(record.lanes[0]!.state).toBe('merged')
  })

  async function twoCheckouts() {
    const second = await repository(path.join(dir, 'second'))
    const folder = path.join(dir, 'drive', 'Mixed Case 中文')
    const entries = [repo, second].map((from) => {
      const at = path.join(folder, path.basename(from))
      git(from, 'worktree', 'add', '-q', '-b', 'both', at, 'main')
      return { repo: from, path: at, base: 'main', baseOid: git(from, 'rev-parse', 'main') }
    })
    const both = { ...entries[0]!, path: folder, branch: 'both', repositories: entries }
    return { folder, entries, both }
  }

  it.skipIf(process.platform === 'win32')('does not follow a replaced task container', async () => {
    const { folder, entries, both } = await twoCheckouts()
    task(lane('lane', both, 'merged'))
    const outside = path.join(dir, 'external')
    await rename(folder, outside)
    await symlink(outside, folder)
    await branches.reconcile()
    for (const { path: at } of entries) {
      expect(await isThere(path.join(outside, path.basename(at), 'a.txt'))).toBe(true)
    }
  })

  it('keeps an occupied task repository even when its container has no users', async () => {
    const { entries, both } = await twoCheckouts()
    const record = task(lane('lane', both, 'merged'))
    others.add(entries[1]!.path)
    await branches.reconcile()
    for (const entry of entries) expect(await isThere(entry.path)).toBe(true)
    expect(record.lanes[0]!.state).toBe('merged')
  })

  it.each([
    'Permission denied',
    'Device or resource busy',
    'No space left on device',
    'restored',
    'after unlink',
    'late draft',
  ])('reports an interrupted removal and resumes it (%s)', async (reason) => {
    const { folder, entries, both } = await twoCheckouts()
    const record = task(lane('lane', both, 'abandoned'))
    const run = createExec(() => ({ ...process.env, ...ENV })).exec
    let removed: string | undefined
    let block = true
    trees = createWorktreeGit({
      exec: async (file, args, options) => {
        if (!block || !args.includes('remove')) return run(file, args, options)
        if (removed && reason !== 'restored' && reason !== 'late draft') {
          return { code: 1, failure: null, stdout: '', stderr: reason, message: reason }
        }
        const result = await run(file, args, options)
        if (!removed && reason === 'late draft')
          await writeFile(path.join(folder, 'notes.md'), 'local')
        removed = args.at(-1)
        if (reason === 'restored') others.add(folder)
        if (reason === 'after unlink') return { ...result, code: 1, stderr: 'Interrupted' }
        return result
      },
      platform: process.platform as Platform,
      homeDir: path.join(dir, 'home'),
      removeRetryDelaysMs: [],
    })
    worktrees = taskWorktreeRemoval(trees, {
      worktreeUsers: () => [],
      usersBesideTask: (at) => (others.has(at) ? ['restored'] : []),
      closeUsers: async () => {},
    })
    const attempt = async () => {
      const shown = await branches.inspect(record, 'lane')
      return branches.removeKept(record, 'lane', shown!)
    }
    const result = await attempt()
    if (reason === 'late draft') {
      expect(result).toMatchObject({
        removed: false,
        removedPaths: expect.arrayContaining(entries.map((entry) => entry.path)),
        kept: [{ path: folder, why: 'failed' }],
      })
      const file = path.join(folder, 'notes.md')
      expect(await isThere(file)).toBe(true)
      expect(await attempt()).toMatchObject({ removed: false })
      expect(await isThere(file)).toBe(true)
      await rm(file)
      expect(await attempt()).toMatchObject({ removed: true })
      return
    }
    const left = entries.find((part) => part.path !== removed)!
    expect(result).toMatchObject({
      removed: false,
      removedPaths: [removed],
      kept: [{ path: left.path, why: 'failed' }],
    })
    expect(await isThere(removed!)).toBe(false)
    expect(await isThere(left.path)).toBe(true)
    others.clear()
    block = false
    expect(await attempt()).toEqual({ removed: true })
    expect(await isThere(folder)).toBe(false)
  })

  it('resumes after a restart between repositories without claiming a prior removal', async () => {
    const { folder, entries, both } = await twoCheckouts()
    git(repo, 'worktree', 'remove', entries[0]!.path)
    const draft = path.join(entries[1]!.path, 'draft.txt')
    await writeFile(draft, 'local')
    const record = task(lane('lane', both, 'merged'))
    await branches.reconcile()
    expect(keptWorktrees(record)[0]?.holds).toMatchObject([{ path: entries[1]!.path }])
    const shown = await branches.inspect(record, 'lane')
    const result = await branches.removeKept(record, 'lane', shown!)
    expect(result).not.toHaveProperty('removedPaths')
    expect(await isThere(draft)).toBe(true)
    await rm(draft)
    await branches.reconcile()
    expect(await isThere(folder)).toBe(false)
    expect(record.lanes[0]!.state).toBe('removed')
  })

  it('does not call a worktree removed while one of its repositories stays', async () => {
    const second = await repository(path.join(dir, 'second'))
    const folder = path.join(dir, 'drive', 'both')
    const entries = [repo, second].map((from) => {
      const at = path.join(folder, path.basename(from))
      git(from, 'worktree', 'add', '-q', '-b', 'both', at, 'main')
      return { repo: from, path: at, base: 'main', baseOid: git(from, 'rev-parse', 'main') }
    })
    await writeFile(path.join(entries[1]!.path, 'draft.txt'), 'draft\n')
    const { baseOid } = entries[0]!
    const both = { path: folder, branch: 'both', base: 'main', baseOid, repositories: entries }
    const record = task(lane('l1', both, 'abandoned'))

    await branches.clean(record)
    expect(record.lanes[0]!.state).toBe('abandoned')
    const holds = [{ repo: second, path: entries[1]!.path, why: 'uncommitted', count: 1 }]
    expect(keptWorktrees(record)[0]!.holds).toEqual(holds)
    const target = { projectPath: repo, record: both, into: [] }
    expect(await worktrees.remove(target, 'keep')).toEqual({ removed: false, kept: holds })
    expect(await isThere(entries[0]!.path)).toBe(true)

    // Detached commits on no branch are refused until placed on a branch.
    git(entries[0]!.path, 'checkout', '-q', '--detach')
    await commit(entries[0]!.path, 'loose.txt')
    const detached = await branches.inspect(record, 'l1')
    await expect(branches.removeKept(record, 'l1', detached!)).rejects.toMatchObject({
      code: 'restricted',
    })
    expect(await isThere(entries[0]!.path)).toBe(true)
    expect(record.lanes[0]!.state).toBe('abandoned')
    expect(await isThere(path.join(entries[1]!.path, 'draft.txt'))).toBe(true)

    // Once placed on a branch and agreed to, the clean repository goes while the dirty one stays.
    git(entries[0]!.path, 'checkout', '-q', '-b', 'saved-loose')
    const shown = await branches.inspect(record, 'l1')
    expect(await branches.removeKept(record, 'l1', shown!)).toMatchObject({
      removed: false,
      kept: holds,
      removedPaths: [entries[0]!.path],
    })
    expect(record.lanes[0]!.state).toBe('abandoned')
    expect(await isThere(entries[0]!.path)).toBe(false)
    expect(await isThere(path.join(entries[1]!.path, 'draft.txt'))).toBe(true)

    // A second confirmation cannot claim the already absent folder again.
    const again = await branches.inspect(record, 'l1')
    expect(await branches.removeKept(record, 'l1', again!)).toEqual({ removed: false, kept: holds })
  })

  it('takes back "removed" at a start only from folders that are certainly there', async () => {
    const dirty = worktree('dirty')
    await writeFile(path.join(dirty.path, 'draft.txt'), 'draft\n')
    const taken = worktree('taken')
    others.add(taken.path)
    const gone = worktree('gone')
    git(repo, 'worktree', 'remove', gone.path)
    const record = task(
      lane('l1', dirty, 'removed'),
      lane('l2', taken, 'removed'),
      lane('l3', gone, 'removed'),
    )
    const states = (): string[] => record.lanes.map((entry) => entry.state)

    // The drive they are on is not connected.
    await rename(path.join(dir, 'drive'), path.join(dir, 'away'))
    await branches.reconcile()
    expect(states()).toEqual(['removed', 'removed', 'removed'])
    expect(saves).toBe(0)

    await rename(path.join(dir, 'away'), path.join(dir, 'drive'))
    await branches.reconcile()
    expect(states()).toEqual(['abandoned', 'removed', 'removed'])
    expect(keptWorktrees(record).map((entry) => entry.lane)).toEqual(['l1'])
  })

  it('keeps an unfinished removal while the drive is away', async () => {
    const clean = worktree('clean')
    const record = task(lane('l1', clean, 'abandoned'))
    await rename(path.join(dir, 'drive'), path.join(dir, 'away'))
    await branches.reconcile()
    expect(record.lanes[0]!.state).toBe('abandoned')
    expect(keptWorktrees(record)[0]!.holds[0]!.why).toBe('unknown')

    await rename(path.join(dir, 'away'), path.join(dir, 'drive'))
    await branches.reconcile()
    expect(record.lanes[0]!.state).toBe('removed')
    expect(await isThere(clean.path)).toBe(false)
  })

  describe('left when the task is deleted (#10204)', () => {
    const stay = (list: TaskLeftWorktree[]) =>
      list.map((entry) => ({
        lane: entry.lane,
        path: entry.path,
        why: entry.holds.map((hold) => hold.why),
        removable: entry.state !== undefined,
      }))

    it('lists every worktree on disk with why it is there, and none that is gone', async () => {
      const main = worktree('task')
      const dirty = worktree('dirty', 'task')
      const clean = worktree('clean', 'task')
      const gone = worktree('gone', 'task')
      await writeFile(path.join(dirty.path, 'draft.txt'), 'draft\n')
      await rm(gone.path, { recursive: true })
      const record = task(
        lane('main', main, 'open'),
        lane('l1', dirty, 'abandoned'),
        lane('l2', clean, 'abandoned'),
        lane('l3', gone, 'abandoned'),
        lane('l4', worktree('earlier'), 'removed'),
      )
      const left = await branches.left(record)
      expect(stay(left)).toEqual([
        { lane: 'l1', path: dirty.path, why: ['uncommitted'], removable: true },
        { lane: 'l2', path: clean.path, why: [], removable: true },
        { lane: 'main', path: main.path, why: [], removable: true },
      ])
      expect(left.map((entry) => entry.own)).toEqual([undefined, undefined, true])
      expect(left[0]!.state).toMatchObject({ uncommitted: 1 })

      record.status = 'running'
      expect(await branches.left(record)).toEqual([])
    })

    it('keeps in the list what is on a drive that is away', async () => {
      const main = worktree('task')
      const record = task(lane('main', main, 'open'))
      await rename(path.join(dir, 'drive'), path.join(dir, 'away'))
      expect(stay(await branches.left(record))).toEqual([
        { lane: 'main', path: main.path, why: ['unknown'], removable: false },
      ])
    })

    it('keeps in the list what cannot be checked, with the reason', async () => {
      const main = worktree('task')
      const record = task(lane('main', main, 'open'))
      await writeFile(path.join(repo, '.git', 'config'), '[broken\n')
      const [entry] = await branches.left(record)
      expect(entry).toMatchObject({ lane: 'main', path: main.path, holds: [] })
      expect(entry!.unchecked).toMatch(/config/)
      expect(entry!.state).toBeUndefined()
    })

    it('leaves alone what a session outside the task works in', async () => {
      const main = worktree('task')
      const record = task(lane('main', main, 'open'))
      const [before] = await branches.left(record)
      others.add(main.path)
      const [entry] = await branches.left(record)
      expect(entry).toMatchObject({ others: 1 })
      expect(entry!.state).toBeUndefined()
      await expect(branches.removeKept(record, 'main', before!.state!)).rejects.toMatchObject({
        code: 'conflict',
      })
      expect(await isThere(main.path)).toBe(true)
      expect(closed).toEqual([])
    })

    it('removes the task’s own as it was shown, and leaves its branch', async () => {
      const main = worktree('task')
      await commit(main.path, 'work.txt')
      const oid = git(main.path, 'rev-parse', 'HEAD')
      const record = task(lane('main', main, 'open'))
      const [shown] = await branches.left(record)
      expect(shown!.holds).toMatchObject([{ why: 'unpushed', count: 1 }])

      await writeFile(path.join(main.path, 'later.txt'), 'later\n')
      await expect(branches.removeKept(record, 'main', shown!.state!)).rejects.toMatchObject({
        code: 'conflict',
      })
      expect(await isThere(path.join(main.path, 'later.txt'))).toBe(true)

      const [again] = await branches.left(record)
      expect(await branches.removeKept(record, 'main', again!.state!)).toEqual({ removed: true })
      expect(closed).toContain(main.path)
      expect(await isThere(main.path)).toBe(false)
      expect(git(repo, 'rev-parse', 'task')).toBe(oid)
      expect(await branches.left(record)).toEqual([])
    })

    it('does not call the task’s own work safe because a parallel branch has it', async () => {
      const main = worktree('task')
      await commit(main.path, 'work.txt')
      const other = worktree('other', 'task')
      const record = task(lane('main', main, 'open'), lane('l1', other, 'abandoned'))
      const own = (await branches.left(record)).find((entry) => entry.own)
      expect(own!.state).toMatchObject({ unpushed: 1, merged: false })
    })
  })

  it('ignores child and sibling branches as merge targets and stops on missing or cyclic parents', async () => {
    const main = worktree('task')
    const outer = worktree('outer', 'task')
    await commit(outer.path, 'outer.txt')
    const outerOid = git(outer.path, 'rev-parse', 'HEAD')
    const child = worktree('child', 'outer')
    const sibling = worktree('sibling', 'outer')
    const orphan = worktree('orphan', 'task')
    await commit(orphan.path, 'orphan.txt')
    const loopA = worktree('loop-a', 'task')
    await commit(loopA.path, 'loop-a.txt')
    const loopB = worktree('loop-b', 'task')
    await commit(loopB.path, 'loop-b.txt')

    const record = task(
      lane('main', main, 'open'),
      lane('outer', outer, 'abandoned'),
      { ...lane('child', child, 'merged'), parent: 'outer' },
      lane('sibling', sibling, 'abandoned'),
      { ...lane('orphan', orphan, 'abandoned'), parent: 'missing' },
      { ...lane('loop-a', loopA, 'abandoned'), parent: 'loop-b' },
      { ...lane('loop-b', loopB, 'abandoned'), parent: 'loop-a' },
    )

    await branches.clean(record)

    expect(await isThere(outer.path)).toBe(true)
    expect(
      git(repo, 'branch', '--format=%(refname:short)', '--contains', outerOid).split('\n'),
    ).toContain('outer')
    expect(keptWorktrees(record).map((entry) => entry.lane)).toEqual(
      expect.arrayContaining(['outer', 'orphan', 'loop-a', 'loop-b']),
    )
  })
})
