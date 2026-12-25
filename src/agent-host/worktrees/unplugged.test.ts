// Worktrees on a drive that comes and goes keep their registrations and their files (#1323).
// Renaming the folder that stands for the drive, with the worktrees' parent folder in it, is
// unplugging it. Runs real git.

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
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Platform } from '@shared/platform'
import { YUYU_HOME_FOLDER } from '@shared/storage'
import { HostError } from '../errors'
import { createExec, type Exec } from '../git/exec'
import type { WorktreeRecord } from '../storage'
import { worktreeUnsettled, type WorktreeGit } from './api'
import { createWorktreeGit } from './git'

const PLATFORM = process.platform as Platform
const ENV = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
  GIT_CONFIG_NOSYSTEM: '1',
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    env: { ...process.env, ...ENV },
    encoding: 'utf8',
    stdio: 'pipe',
  })
}

async function isThere(target: string): Promise<boolean> {
  return stat(target).then(
    () => true,
    () => false,
  )
}

async function makeRepo(folder: string): Promise<string> {
  await mkdir(path.join(folder, 'src'), { recursive: true })
  git(folder, 'init', '-q', '-b', 'main')
  await writeFile(path.join(folder, '.gitignore'), 'cache/\n')
  await writeFile(path.join(folder, 'a.txt'), 'a\n')
  await writeFile(path.join(folder, 'b.txt'), 'b\n')
  await writeFile(path.join(folder, 'src', 'c.txt'), 'c\n')
  git(folder, 'add', '.')
  git(folder, 'commit', '-q', '-m', 'first')
  return realpath(folder)
}

const status = (folder: string): string =>
  git(folder, 'status', '--porcelain=v1', '--untracked-files=all', '--ignored')

/** Every file in a folder with its text, without what git keeps in `.git`. */
async function filesIn(folder: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {}
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const file = path.join(entry.parentPath, entry.name)
    const name = path.relative(folder, file)
    if (name !== '.git') files[name] = await readFile(file, 'utf8')
  }
  return files
}

const registered = (repo: string): string[] =>
  git(repo, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length))
    .slice(1)

/** Leaves a commit, a changed, a deleted and a new file, and an ignored one. */
async function work(folder: string): Promise<void> {
  await writeFile(path.join(folder, 'src', 'c.txt'), 'committed\n')
  git(folder, 'commit', '-q', '-am', 'work')
  await writeFile(path.join(folder, 'a.txt'), 'changed\n')
  await rm(path.join(folder, 'b.txt'))
  await writeFile(path.join(folder, 'new.txt'), 'new\n')
  await mkdir(path.join(folder, 'cache'))
  await writeFile(path.join(folder, 'cache', 'x'), 'ignored\n')
}

const WORK_STATUS = ' M a.txt\n D b.txt\n?? new.txt\n!! cache/x\n'

describe('worktrees on a drive that comes and goes (#1323)', { timeout: 60_000 }, () => {
  const exec = createExec(() => ({ ...process.env, ...ENV })).exec
  let dir: string
  let drive: string
  let root: string
  let repo: string
  let worktrees: WorktreeGit
  let seq = 0

  const service = (run: Exec = exec): WorktreeGit =>
    createWorktreeGit({
      exec: run,
      platform: PLATFORM,
      homeDir: path.join(dir, 'home'),
      random: () => 'abcdef0123',
      removeRetryDelaysMs: [1, 1],
    })

  beforeAll(async () => {
    dir = await realpath(await mkdtemp(path.join(tmpdir(), 'kettu-unplugged-')))
  })

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  })

  beforeEach(async () => {
    seq += 1
    drive = path.join(dir, `drive-${seq}`)
    root = path.join(drive, 'worktrees')
    repo = await makeRepo(path.join(dir, `repo-${seq}`))
    worktrees = service()
  })

  const unplug = (): Promise<void> => rename(drive, `${drive}.away`)
  const plug = (): Promise<void> => rename(`${drive}.away`, drive)
  const create = (
    text: string,
    extra: Partial<Parameters<WorktreeGit['create']>[0]> = {},
  ): Promise<WorktreeRecord> =>
    worktrees.create({
      projectPath: repo,
      root,
      base: 'main',
      template: 'kettu/{slug}',
      text,
      ...extra,
    })
  const failure = async (run: Promise<unknown>): Promise<HostError> => {
    const error = await run.then(
      () => null,
      (reason: unknown) => reason,
    )
    expect(error).toBeInstanceOf(HostError)
    return error as HostError
  }

  describe('while it is away', () => {
    it('keeps the entries of every worktree on it', async () => {
      const one = await create('one')
      const two = await create('two')
      await work(one.path)
      await work(two.path)
      await unplug()
      await worktrees.prune(repo, one)
      expect(registered(repo)).toEqual([one.path, two.path])
      await plug()
      for (const record of [one, two]) {
        expect(await worktrees.isIntact!(record)).toBe(true)
        expect(status(record.path)).toBe(WORK_STATUS)
      }
    })

    it('makes nothing in its place and names the folder it cannot find', async () => {
      const one = await create('one')
      const two = await create('two')
      await work(one.path)
      git(one.path, 'add', 'new.txt')
      const before = status(one.path)
      await unplug()

      const error = await failure(worktrees.recreate(repo, one))
      expect(error.message).toContain(root)
      // This code would take the branch for gone and start over in a new worktree.
      expect(error.code).not.toBe('not_found')
      expect(await isThere(drive)).toBe(false)
      expect(registered(repo)).toEqual([one.path, two.path])

      await plug()
      await worktrees.recreate(repo, one)
      expect(status(one.path)).toBe(before)
      expect(await worktrees.isIntact!(two)).toBe(true)
    })

    it('does not take a worktree for gone when it is looked at or removed', async () => {
      const one = await create('one')
      const seen = await worktrees.inspect(repo, one)
      await work(one.path)
      await unplug()
      const state = await worktrees.inspect(repo, one)
      expect(state).toMatchObject({ exists: false, branchExists: true, outOfReach: true })
      expect(worktreeUnsettled(state)).toBe('unknown')
      expect(worktreeUnsettled(state, true)).toBe('unknown')
      for (const expected of [state, { ...seen, exists: false }]) {
        const error = await failure(worktrees.remove(repo, one, { branch: 'discard', expected }))
        expect(error.message).toContain(root)
      }
      expect(registered(repo)).toEqual([one.path])
      expect(git(repo, 'branch', '--list', one.branch)).not.toBe('')
      await plug()
      expect(status(one.path)).toBe(WORK_STATUS)
    })
  })

  it.skipIf(PLATFORM === 'win32' || process.getuid?.() === 0).each([0o000, 0o555])(
    'does not take a worktree for gone in a folder closed to the user (mode %i)',
    async (mode) => {
      const one = await create('one')
      await work(one.path)
      const away = path.join(dir, `away-${seq}`)
      await rename(one.path, away)
      await chmod(root, mode)
      try {
        await worktrees.prune(repo, one)
        expect((await failure(worktrees.recreate(repo, one))).message).toContain(root)
      } finally {
        await chmod(root, 0o755)
      }
      expect(await readdir(root)).toEqual([])
      expect(registered(repo)).toEqual([one.path])
      await rename(away, one.path)
      expect(status(one.path)).toBe(WORK_STATUS)
    },
  )

  describe('a folder that was deleted', () => {
    it('loses its own entry only, so its branch is free again', async () => {
      const one = await create('one')
      const away = await create('away')
      const near = await create('near', { root: path.join(dir, `near-${seq}`) })
      const other = await create('other', { root: path.join(dir, `near-${seq}`) })
      await work(away.path)
      await rm(near.path, { recursive: true })
      await rm(other.path, { recursive: true })
      await unplug()
      await worktrees.prune(repo, near)
      expect(registered(repo).sort()).toEqual([one.path, away.path, other.path].sort())
      git(repo, 'worktree', 'add', '-q', path.join(dir, `elsewhere-${seq}`), near.branch)
      await plug()
      expect(status(away.path)).toBe(WORK_STATUS)
    })

    it('goes with its entry while the others on the drive stay when it is removed', async () => {
      const away = await create('away')
      const near = await create('near', { root: path.join(dir, `near-${seq}`) })
      await work(away.path)
      await rm(near.path, { recursive: true })
      await unplug()
      const state = await worktrees.inspect(repo, near)
      expect(state).toMatchObject({ exists: false, branchExists: true, uncommitted: 0 })
      expect(await worktrees.remove(repo, near, { branch: 'delete', expected: state })).toEqual({
        branchDeleted: true,
      })
      expect(registered(repo)).toEqual([away.path])
      await plug()
      expect(status(away.path)).toBe(WORK_STATUS)
    })

    it('is made again from its branch, and leaves the others on the drive alone', async () => {
      const away = await create('away')
      const near = await create('near', { root: path.join(dir, `near-${seq}`) })
      await work(away.path)
      await writeFile(path.join(near.path, 'a.txt'), 'kept\n')
      git(near.path, 'commit', '-q', '-am', 'near')
      await rm(near.path, { recursive: true })
      await unplug()
      await worktrees.recreate(repo, near)
      expect(await readFile(path.join(near.path, 'a.txt'), 'utf8')).toBe('kept\n')
      expect(git(near.path, 'branch', '--show-current').trim()).toBe(near.branch)
      await plug()
      expect(status(away.path)).toBe(WORK_STATUS)
    })

    it('is made again in the usual places, also after their whole folder went', async () => {
      const beside = await create('beside', { root: null })
      expect(path.dirname(beside.path)).toBe(`${repo}-worktrees`)
      const home = await create('home', {
        root: path.join(dir, 'home', YUYU_HOME_FOLDER, 'worktrees', `repo-${seq}`),
      })
      for (const record of [beside, home]) {
        await rm(path.dirname(record.path), { recursive: true })
        expect((await worktrees.inspect(repo, record)).outOfReach).toBeUndefined()
        await worktrees.prune(repo, record)
        expect(registered(repo)).not.toContain(record.path)
        await worktrees.recreate(repo, record)
        expect(await worktrees.isIntact!(record)).toBe(true)
      }
    })

    it('keeps a locked entry, as git asks for a drive that comes and goes', async () => {
      const one = await create('one')
      git(repo, 'worktree', 'lock', one.path)
      await rm(one.path, { recursive: true })
      await worktrees.prune(repo, one).catch(() => {})
      expect(registered(repo)).toEqual([one.path])
    })
  })

  describe('a folder git no longer knows', () => {
    /** What an older version did when it looked for the worktrees with the drive away. */
    async function forget(): Promise<void> {
      await unplug()
      git(repo, 'worktree', 'prune')
      await plug()
    }

    /** What linking back leaves of its own in the project. */
    async function relinks(): Promise<string[]> {
      const names = await readdir(path.join(repo, '.git'))
      return names
        .filter((name) => /relink/.test(name))
        .map((name) => path.join(repo, '.git', name))
    }

    it('is linked back with every file as it was', async () => {
      const one = await create('one')
      const two = await create('two')
      await work(one.path)
      await work(two.path)
      git(two.path, 'add', '.')
      const before = [await filesIn(one.path), await filesIn(two.path)]
      const tip = git(repo, 'rev-parse', one.branch)
      await forget()
      expect(registered(repo)).toEqual([])
      expect(await worktrees.isIntact!(one)).toBe(false)

      await worktrees.recreate(repo, one)
      expect(await worktrees.isIntact!(one)).toBe(true)
      expect(await filesIn(one.path)).toEqual(before[0])
      expect(status(one.path)).toBe(WORK_STATUS)
      expect(git(one.path, 'branch', '--show-current').trim()).toBe(one.branch)
      expect(git(one.path, 'rev-parse', 'HEAD')).toBe(tip)
      expect(registered(repo)).toEqual([one.path])

      // What was staged is there too, only not staged any more.
      await worktrees.recreate(repo, two)
      expect(await filesIn(two.path)).toEqual(before[1])
      expect(status(two.path)).toBe(WORK_STATUS)
      git(repo, 'worktree', 'prune')
      expect(registered(repo).sort()).toEqual([one.path, two.path].sort())
      // Nothing of the way back stays behind.
      expect(await relinks()).toEqual([])
    })

    it('gets an entry of its own when git gave its old one to another worktree', async () => {
      const one = await create('one')
      await work(one.path)
      await forget()
      const taker = path.join(dir, `taker-${seq}`, path.basename(one.path))
      git(repo, 'worktree', 'add', '-q', '-b', 'taker', taker)
      expect(await readFile(path.join(one.path, '.git'), 'utf8')).toBe(
        await readFile(path.join(taker, '.git'), 'utf8'),
      )
      expect(await worktrees.isIntact!(one)).toBe(false)

      await worktrees.recreate(repo, one)
      expect(status(one.path)).toBe(WORK_STATUS)
      expect(git(one.path, 'branch', '--show-current').trim()).toBe(one.branch)
      expect(git(taker, 'branch', '--show-current').trim()).toBe('taker')
      expect(status(taker)).toBe('')
      expect(registered(repo).sort()).toEqual([one.path, taker].sort())
    })

    it('is linked again after its project was moved', async () => {
      const one = await create('one')
      await work(one.path)
      const moved = `${repo}-moved`
      await rename(repo, moved)
      expect(await worktrees.isIntact!(one)).toBe(false)
      await worktrees.recreate(moved, one)
      expect(await worktrees.isIntact!(one)).toBe(true)
      expect(status(one.path)).toBe(WORK_STATUS)
      expect(registered(moved)).toEqual([one.path])
    })

    it('stays as it is when its branch is gone or checked out somewhere else', async () => {
      const gone = await create('gone')
      const busy = await create('busy')
      await work(gone.path)
      await work(busy.path)
      const before = [await filesIn(gone.path), await filesIn(busy.path)]
      await forget()
      git(repo, 'branch', '-q', '-D', gone.branch)
      const elsewhere = path.join(dir, `elsewhere-${seq}`)
      git(repo, 'worktree', 'add', '-q', elsewhere, busy.branch)

      for (const record of [gone, busy]) {
        const error = await failure(worktrees.recreate(repo, record))
        expect(error.message).toContain(record.path)
        expect(error.code).not.toBe('not_found')
      }
      expect((await failure(worktrees.recreate(repo, busy))).message).toContain(elsewhere)
      expect(await filesIn(gone.path)).toEqual(before[0])
      expect(await filesIn(busy.path)).toEqual(before[1])
      expect(registered(repo)).toEqual([elsewhere])
    })

    it('stays as it is when it belongs to another repository', async () => {
      const one = await create('one')
      const other = await makeRepo(path.join(dir, `foreign-${seq}`))
      git(repo, 'worktree', 'remove', one.path)
      git(other, 'worktree', 'add', '-q', '-b', 'theirs', one.path)
      await writeFile(path.join(one.path, 'new.txt'), 'theirs\n')
      expect((await failure(worktrees.recreate(repo, one))).message).toContain(one.path)
      expect(status(one.path)).toBe('?? new.txt\n')
      expect(registered(other)).toEqual([one.path])
    })

    it('has its real changes counted, and goes only once they were shown', async () => {
      const one = await create('one')
      await work(one.path)
      const listed = await worktrees.inspect(repo, one)
      expect(listed.uncommitted).toBe(3)
      const index = await readFile(path.join(repo, '.git', 'index'))
      const before = await filesIn(one.path)
      await forget()

      const state = await worktrees.inspect(repo, one)
      expect(state).toMatchObject({ exists: true, branchExists: true, uncommitted: 3 })
      expect(worktreeUnsettled(state)).toBe('unknown')
      expect(await filesIn(one.path)).toEqual(before)
      expect(await readFile(path.join(repo, '.git', 'index'))).toEqual(index)

      const removal = worktrees.remove(repo, one, {
        branch: 'keep',
        expected: { ...state, uncommitted: 0 },
      })
      expect((await failure(removal)).code).toBe('conflict')
      const settled = worktrees.remove(repo, one, {
        branch: 'delete',
        expected: state,
        onlySettled: true,
      })
      expect((await failure(settled)).code).toBe('conflict')
      expect(await filesIn(one.path)).toEqual(before)
      expect(
        (await failure(worktrees.remove(repo, one, { branch: 'keep', expected: state }))).code,
      ).toBe('conflict')
      await worktrees.remove(repo, one, { branch: 'keep', expected: state, confirmed: true })
      expect(await isThere(one.path)).toBe(false)
    })

    it('is never counted as empty when git cannot count it', async () => {
      const one = await create('one')
      await work(one.path)
      await forget()
      const failing = service(async (file, args, options) =>
        args.includes('ls-files')
          ? { code: 128, stdout: '', stderr: 'fatal: broken', failure: null, message: '' }
          : exec(file, args, options),
      )
      await failure(failing.inspect(repo, one))
    })

    it('counts what differs from where the branch began once the branch is gone too', async () => {
      const one = await create('one')
      await work(one.path)
      await forget()
      git(repo, 'branch', '-q', '-D', one.branch)
      const state = await worktrees.inspect(repo, one)
      expect(state).toMatchObject({ exists: true, branchExists: false, uncommitted: 4 })
      expect(worktreeUnsettled(state)).toBe('unknown')
    })

    it('keeps its files wherever linking it back is cut short, also twice, and is linked then', async () => {
      const one = await create('one')
      await work(one.path)
      const before = await filesIn(one.path)
      const dotGit = await readFile(path.join(one.path, '.git'), 'utf8')
      /** As with the power gone after so many commands: none after them runs. */
      const cutAfter = async (steps: number): Promise<boolean> => {
        let ran = 0
        const cut = service(async (file, args, options) => {
          if (ran >= steps) throw new Error('power loss')
          ran += 1
          return exec(file, args, options)
        })
        const finished = await cut.recreate(repo, one).then(
          () => true,
          () => false,
        )
        expect(await filesIn(one.path)).toEqual(before)
        return finished
      }

      let steps = 0
      for (let finished = false; !finished; steps++) {
        // The second try is cut a step later each time, until it gets to the end.
        for (let second = 0, linked = false; !linked; second++) {
          await rm(path.join(repo, '.git', 'worktrees'), { recursive: true, force: true })
          for (const name of await relinks()) await rm(name, { recursive: true })
          await writeFile(path.join(one.path, '.git'), dotGit)

          finished = await cutAfter(steps)
          linked = await cutAfter(second)
          await worktrees.recreate(repo, one)
          expect(await filesIn(one.path)).toEqual(before)
          expect(status(one.path)).toBe(WORK_STATUS)
          expect(git(one.path, 'branch', '--show-current').trim()).toBe(one.branch)
          expect(registered(repo)).toEqual([one.path])
          expect(await relinks()).toEqual([])
        }
      }
      expect(steps).toBeGreaterThan(3)
    })

    it('is linked after git was stopped while it made the new entry', async () => {
      const one = await create('one')
      await work(one.path)
      await forget()
      const cut = service(async (file, args, options) => {
        const at = args.indexOf('add') + 1
        if (at === 0) return exec(file, args, options)
        // Git locks an entry until it is done with it.
        await exec(file, [...args.slice(0, at), '--lock', ...args.slice(at)], options)
        throw new Error('power loss')
      })
      await failure(cut.recreate(repo, one))
      expect(registered(repo)).toHaveLength(1)
      expect(registered(repo)).not.toEqual([one.path])
      await worktrees.recreate(repo, one)
      expect(status(one.path)).toBe(WORK_STATUS)
      expect(registered(repo)).toEqual([one.path])
    })

    it.each(['gitdir', 'commondir', 'index'])(
      'is linked after git was stopped while it took the new entry away, %s first',
      async (file) => {
        const one = await create('one')
        await work(one.path)
        await forget()
        const entry = path.join(repo, '.git', 'worktrees', path.basename(one.path))
        const cutAt = (command: string, first = async (): Promise<void> => {}): WorktreeGit =>
          service(async (program, args, options) => {
            if (!args.includes(command)) return exec(program, args, options)
            await first()
            throw new Error('power loss')
          })
        await failure(cutAt('update-index').recreate(repo, one))
        await failure(cutAt('remove', () => rm(path.join(entry, file))).recreate(repo, one))
        await worktrees.recreate(repo, one)
        expect(status(one.path)).toBe(WORK_STATUS)
        expect(registered(repo)).toEqual([one.path])
      },
    )

    it.skipIf(PLATFORM === 'win32' || process.getuid?.() === 0)(
      'is not linked anew while its own entry cannot be read, unlike that of another',
      async () => {
        const one = await create('one')
        const two = await create('two')
        await work(one.path)
        const gitdirOf = ({ path: folder }: WorktreeRecord): string =>
          path.join(git(folder, 'rev-parse', '--absolute-git-dir').trim(), 'gitdir')
        const [own, other] = [gitdirOf(one), gitdirOf(two)]
        await chmod(own, 0)
        await expect(worktrees.isIntact!(one)).rejects.toThrow()
        expect((await failure(worktrees.recreate(repo, one))).code).toBe('conflict')
        await chmod(own, 0o644)
        expect(status(one.path)).toBe(WORK_STATUS)
        expect(registered(repo).sort()).toEqual([one.path, two.path].sort())

        await rm(path.dirname(own), { recursive: true })
        await chmod(other, 0)
        await worktrees.recreate(repo, one)
        await chmod(other, 0o644)
        expect(status(one.path)).toBe(WORK_STATUS)
        expect(registered(repo).sort()).toEqual([one.path, two.path].sort())
      },
    )

    it('gets an entry of its own when the worktree with its old one was deleted', async () => {
      const one = await create('one')
      await work(one.path)
      await forget()
      const taker = path.join(dir, `taker-${seq}`, path.basename(one.path))
      git(repo, 'worktree', 'add', '-q', '-b', 'taker', taker)
      await rm(path.dirname(taker), { recursive: true })
      await worktrees.recreate(repo, one)
      expect(status(one.path)).toBe(WORK_STATUS)
      expect(git(one.path, 'branch', '--show-current').trim()).toBe(one.branch)
    })

    it('waits for the drive of the worktree that may have its old entry by now', async () => {
      const one = await create('one')
      await work(one.path)
      await forget()
      const second = path.join(dir, `second-${seq}`)
      const taker = path.join(second, 'worktrees', path.basename(one.path))
      git(repo, 'worktree', 'add', '-q', '-b', 'taker', taker)
      await rename(second, `${second}.away`)
      expect((await failure(worktrees.recreate(repo, one))).message).toContain(taker)
      expect(registered(repo)).toEqual([taker])
      await rename(`${second}.away`, second)
      await worktrees.recreate(repo, one)
      expect(status(one.path)).toBe(WORK_STATUS)
      expect(git(one.path, 'branch', '--show-current').trim()).toBe(one.branch)
      expect(status(taker)).toBe('')
      expect(git(taker, 'branch', '--show-current').trim()).toBe('taker')
    })
  })

  describe('a folder whose drive had another name for a while', () => {
    /**
     * Under that name git was told where the folder is, and its agent went on, in a branch of its
     * own if given. Resolves to where that was, and to what git keeps on the folder.
     */
    async function workRenamed(
      record: WorktreeRecord,
      branch: string | null,
    ): Promise<{ then: string; entry: string }> {
      await work(record.path)
      await rename(drive, `${drive}-renamed`)
      const then = path.join(`${drive}-renamed`, path.relative(drive, record.path))
      git(then, 'worktree', 'repair')
      if (branch !== null) git(then, 'switch', '-q', '-c', branch)
      git(then, 'commit', '-q', '-am', 'more')
      await rename(`${drive}-renamed`, drive)
      const entry = git(record.path, 'rev-parse', '--absolute-git-dir').trim()
      return { then, entry }
    }

    it.each([
      ['its own branch', null],
      ['the branch its agent switched to', 'agent'],
    ])('stays on %s', async (_name, branch) => {
      const one = await create('one')
      await workRenamed(one, branch)
      const before = status(one.path)
      expect(await worktrees.isIntact!(one)).toBe(true)
      await worktrees.recreate(repo, one)
      expect(git(one.path, 'branch', '--show-current').trim()).toBe(branch ?? one.branch)
      expect(status(one.path)).toBe(before)
    })

    it('stays as it is when nothing tells that the entry is still its own', async () => {
      const one = await create('one')
      const { then, entry } = await workRenamed(one, 'agent')
      await rm(path.join(entry, 'logs'), { recursive: true })
      const before = status(one.path)
      for (const run of [() => worktrees.isIntact!(one), () => worktrees.recreate(repo, one)]) {
        const error = await failure(run())
        expect(error.message).toContain(one.path)
        expect(error.message).toContain(then)
        expect(error.code).not.toBe('not_found')
      }
      expect(git(one.path, 'branch', '--show-current').trim()).toBe('agent')
      expect(status(one.path)).toBe(before)
      expect(registered(repo)).toEqual([then])

      // As the message says.
      git(one.path, 'worktree', 'repair')
      await worktrees.recreate(repo, one)
      expect(git(one.path, 'branch', '--show-current').trim()).toBe('agent')
      expect(registered(repo)).toEqual([one.path])
    })
  })

  describe('a leftover folder without its .git file', () => {
    /** Beside the project, where such a folder is cleaned to make the worktree again. */
    const leftover = async (): Promise<WorktreeRecord> => {
      const record = await create('one', { root: null })
      await rm(path.join(record.path, '.git'))
      git(repo, 'worktree', 'prune')
      return record
    }

    it('is cleaned and made again when the branch has all of it', async () => {
      const one = await leftover()
      await rm(path.join(one.path, 'a.txt'))
      await worktrees.recreate(repo, one)
      expect(await worktrees.isIntact!(one)).toBe(true)
      expect(status(one.path)).toBe('')
      expect(await readFile(path.join(one.path, 'a.txt'), 'utf8')).toBe('a\n')
    })

    it.each<[string, (folder: string) => Promise<unknown>]>([
      ['a new file', (folder) => writeFile(path.join(folder, 'new.txt'), 'new\n')],
      ['a changed file', (folder) => writeFile(path.join(folder, 'a.txt'), 'changed\n')],
      [
        'an ignored file',
        async (folder) => {
          await mkdir(path.join(folder, 'cache'))
          await writeFile(path.join(folder, 'cache', 'x'), 'ignored\n')
        },
      ],
      ['a repository of its own', async (folder) => git(folder, 'init', '-q')],
      [
        'a repository inside',
        async (folder) => {
          await mkdir(path.join(folder, 'cache', 'inner'), { recursive: true })
          git(path.join(folder, 'cache', 'inner'), 'init', '-q')
        },
      ],
    ])('stays with %s that the branch does not have', async (_name, leave) => {
      const one = await leftover()
      await leave(one.path)
      const before = await filesIn(one.path)
      const error = await failure(worktrees.recreate(repo, one))
      expect(error.message).toContain(one.path)
      expect(error.code).not.toBe('not_found')
      expect(await filesIn(one.path)).toEqual(before)
    })

    it('stays with what is in the folder of a submodule', async () => {
      const lib = await makeRepo(path.join(dir, `lib-${seq}`))
      git(repo, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', lib, 'lib')
      git(repo, 'commit', '-q', '-m', 'lib')
      const one = await create('one', { root: null })
      git(one.path, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--init')
      await rm(path.join(one.path, '.git'))
      await rm(path.join(one.path, 'lib', '.git'))
      await writeFile(path.join(one.path, 'lib', 'a.txt'), 'changed\n')
      const before = await filesIn(one.path)
      expect((await failure(worktrees.recreate(repo, one))).message).toContain(one.path)
      expect(await filesIn(one.path)).toEqual(before)
    })

    it.skipIf(PLATFORM === 'win32')('stays with a link the branch does not have', async () => {
      const one = await leftover()
      await rm(path.join(one.path, 'a.txt'))
      await symlink('b.txt', path.join(one.path, 'a.txt'))
      await failure(worktrees.recreate(repo, one))
      expect(await readFile(path.join(one.path, 'a.txt'), 'utf8')).toBe('b\n')
    })

    it('does not keep an empty folder whose branch is gone from starting over', async () => {
      const one = await create('one', { root: null })
      git(repo, 'worktree', 'remove', one.path)
      git(repo, 'branch', '-q', '-D', one.branch)
      await mkdir(path.join(one.path, 'src'), { recursive: true })
      await writeFile(path.join(one.path, 'src', 'c.txt'), 'c\n')
      const error = await failure(worktrees.recreate(repo, one))
      expect(error.message).toContain(one.path)
      expect(error.code).not.toBe('not_found')
      expect(await filesIn(one.path)).toEqual({ [path.join('src', 'c.txt')]: 'c\n' })
      await rm(path.join(one.path, 'src', 'c.txt'))
      expect((await failure(worktrees.recreate(repo, one))).code).toBe('not_found')
    })

    it('counts what is left of a half done removal without the files already deleted', async () => {
      const one = await create('one', { root: null })
      git(repo, 'worktree', 'remove', one.path)
      await mkdir(path.join(one.path, 'cache'), { recursive: true })
      await writeFile(path.join(one.path, 'cache', 'locked'), 'busy')
      const state = await worktrees.inspect(repo, one)
      expect(state).toMatchObject({ uncommitted: 0, unlisted: true })
      expect(worktreeUnsettled(state)).toBe('unknown')
      expect(worktreeUnsettled(state, true)).toBeNull()
      await writeFile(path.join(one.path, 'new.txt'), 'new\n')
      const more = await worktrees.inspect(repo, one)
      expect(more.uncommitted).toBe(1)
      expect(worktreeUnsettled(more, true)).toBe('uncommitted')
    })
  })

  describe('a task folder of several repositories', () => {
    let project: string
    let api: string
    let web: string

    beforeEach(async () => {
      project = path.join(dir, `project-${seq}`)
      api = await makeRepo(path.join(project, 'api'))
      web = await makeRepo(path.join(project, 'web'))
      await writeFile(path.join(project, 'notes.md'), 'shared\n')
    })

    const createAll = (text: string, extra: { root?: string | null } = {}) =>
      create(text, { projectPath: project, projectRepositories: [api, web], ...extra })
    const paths = (record: WorktreeRecord): string[] =>
      record.repositories!.map((entry) => entry.path)
    const all = (): string[] => [...registered(api), ...registered(web)]

    it('keeps the entries of every repository on a drive that is away', async () => {
      const one = await createAll('one')
      const two = await createAll('two')
      for (const folder of [...paths(one), ...paths(two)]) await work(folder)
      const before = all()
      expect(before.sort()).toEqual([...paths(one), ...paths(two)].sort())
      await unplug()
      await worktrees.prune(project, one)
      const error = await failure(worktrees.recreate(project, one))
      expect(error.message).toContain(root)
      expect(error.code).not.toBe('not_found')
      const state = await worktrees.inspect(project, one)
      expect(state).toMatchObject({ exists: false, outOfReach: true })
      expect(state.repositories).toMatchObject([{ outOfReach: true }, { outOfReach: true }])
      expect(worktreeUnsettled(state)).toBe('unknown')
      const removal = worktrees.remove(project, one, { branch: 'discard', expected: state })
      expect((await failure(removal)).message).toContain(root)
      expect(await isThere(drive)).toBe(false)
      expect(all().sort()).toEqual(before)
      await plug()
      await worktrees.recreate(project, one)
      for (const folder of [...paths(one), ...paths(two)]) expect(status(folder)).toBe(WORK_STATUS)
    })

    it('links each repository back, though another task folder has their old entries', async () => {
      const one = await createAll('one')
      const two = await createAll('two')
      for (const folder of [...paths(one), ...paths(two)]) await work(folder)
      await unplug()
      for (const each of [api, web]) git(each, 'worktree', 'prune')
      const near = await createAll('near', { root: path.join(dir, `near-${seq}`) })
      await plug()
      // The folders are named alike, so git gives the names it freed to the new ones.
      expect(await readFile(path.join(paths(near)[0]!, '.git'), 'utf8')).toBe(
        await readFile(path.join(paths(one)[0]!, '.git'), 'utf8'),
      )
      for (const record of [one, two]) {
        expect(await worktrees.isIntact!(record)).toBe(false)
        await worktrees.recreate(project, record)
        expect(await worktrees.isIntact!(record)).toBe(true)
      }
      for (const record of [one, two, near]) {
        for (const folder of paths(record)) {
          expect(git(folder, 'branch', '--show-current').trim()).toBe(record.branch)
          expect(status(folder)).toBe(record === near ? '' : WORK_STATUS)
        }
      }
      expect(all().sort()).toEqual([...paths(one), ...paths(two), ...paths(near)].sort())
    })

    it('stays when one repository holds what its branch does not have', async () => {
      const one = await createAll('one')
      const [first, second] = paths(one) as [string, string]
      await work(second)
      await rm(path.join(first, '.git'))
      await writeFile(path.join(first, 'new.txt'), 'new\n')
      const before = await filesIn(first)
      expect((await failure(worktrees.recreate(project, one))).message).toContain(first)
      expect(await filesIn(first)).toEqual(before)
      expect(status(second)).toBe(WORK_STATUS)

      await rm(path.join(first, 'new.txt'))
      await worktrees.recreate(project, one)
      expect(status(first)).toBe('')
      expect(status(second)).toBe(WORK_STATUS)
    })

    it('is made again after it was deleted, without the entries of others going', async () => {
      const away = await createAll('away')
      const near = await createAll('near', { root: path.join(dir, `near-${seq}`) })
      for (const folder of paths(away)) await work(folder)
      await rm(near.path, { recursive: true })
      await unplug()
      expect((await worktrees.inspect(project, near)).outOfReach).toBeUndefined()
      await worktrees.prune(project, near)
      expect(all().sort()).toEqual(paths(away).sort())
      await worktrees.recreate(project, near)
      for (const folder of paths(near)) expect(status(folder)).toBe('')
      await plug()
      for (const folder of paths(away)) expect(status(folder)).toBe(WORK_STATUS)
    })

    it('has the changes of a repository git no longer knows counted, and keeps it', async () => {
      const one = await createAll('one')
      const [first, second] = paths(one) as [string, string]
      await work(first)
      await unplug()
      git(api, 'worktree', 'prune')
      await plug()
      const state = await worktrees.inspect(project, one)
      expect(state).toMatchObject({ exists: true, uncommitted: 3, unlisted: true })
      expect(worktreeUnsettled(state)).toBe('unknown')
      const before = await filesIn(first)
      expect(
        (await failure(worktrees.remove(project, one, { branch: 'delete', expected: state }))).code,
      ).toBe('conflict')
      const removed = await worktrees.remove(project, one, {
        branch: 'delete',
        expected: state,
        confirmed: true,
      })
      expect(removed.kept).toMatchObject([{ path: first }])
      expect(await filesIn(first)).toEqual(before)
      expect(await isThere(second)).toBe(false)
    })
  })
})
