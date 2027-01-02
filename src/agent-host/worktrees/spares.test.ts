import { execFileSync } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { DEFAULT_WORKTREE_SETTINGS } from '@shared/git'
import type { Platform } from '@shared/platform'
import { createExec, type Exec } from '../git/exec'
import { createWorktreeGit } from './git'
import { WorktreeManager } from './manager'
import { SpareWorktrees } from './spares'

const platform = process.platform as Platform
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.org',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.org',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: path.join(tmpdir(), 'yuyu-test-empty-config'),
}
const run = createExec(() => env).exec
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()
let dir: string
let project: string
let root: string
let spares: SpareWorktrees
let manager: WorktreeManager
let now: number
let enabled: boolean
let idle: boolean
let projects: string[]
let savedPath: string
let moves: number
let failMove: boolean
let warnings: string[]
const exec: Exec = async (file, args, options) => {
  if (args.includes('move')) {
    moves++
    if (failMove) return { failure: null, code: 1, message: '', stderr: 'failure', stdout: '' }
  }
  return run(file, args, options)
}
const start = () => {
  spares = new SpareWorktrees({
    exec,
    platform,
    userDataPath: dir,
    root: () => root,
    now: () => now,
    enabled: () => enabled,
    idle: () => idle,
    includes: (repo) => projects.includes(repo),
    sessions: () =>
      projects.map((projectPath, i) => ({
        projectPath,
        createdAt: 1000 + i,
        worktree: { path: savedPath, base: 'main', baseOid: '', branch: 'old' },
      })),
    log: (_, message) => warnings.push(message),
  })
  manager = new WorktreeManager({
    git: createWorktreeGit({ spares, exec, platform, homeDir: dir, userDataPath: dir }),
    platform,
    root: () => root,
    settings: () => ({
      ...DEFAULT_WORKTREE_SETTINGS,
      copy: ['.env'],
      setup: "node -e \"require('fs').copyFileSync('.env','.out')\"",
    }),
    env: async () => env,
    log: (_, message) => warnings.push(message),
  })
}
const parent = () => path.join(root, '.yuyu-spare-worktrees')
const spare = async () => path.join(parent(), (await readdir(parent()))[0]!)
const create = () => manager.create(project, { text: 'test one', branch: 'feature/one' })
beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'yuyu-spare-')))
  root = path.join(dir, 'root')
  project = path.join(dir, 'project')
  await mkdir(project)
  git(project, 'init', '-q', '-b', 'main')
  await writeFile(path.join(project, '.gitignore'), '.env\n.out\n')
  await writeFile(path.join(project, '.env'), 'local')
  await writeFile(path.join(project, 'file'), 'one')
  git(project, 'add', '.')
  git(project, 'commit', '-qm', 'first')
  projects = [project]
  now = 2000
  savedPath = 'old'
  moves = 0
  enabled = idle = true
  warnings = []
  failMove = false
  start()
})
afterEach(async () => {
  await spares.stop()
  await rm(dir, { recursive: true, force: true })
})

it.each([false, true])(
  'matches a fresh checkout through preparation, delivery and removal (drift %s)',
  async (drift) => {
    await spares.refresh()
    const dir = await spare()
    expect(git(dir, 'branch', '--show-current')).toBe('')
    if (drift) {
      await writeFile(path.join(project, 'file'), 'two')
      git(project, 'commit', '-qam', 'second')
    }
    async function result() {
      const record = await create()
      const setup = await manager.prepare(project, record, () => {})
      const copied = await readFile(path.join(record.path, '.env'), 'utf8')
      const output = await readFile(path.join(record.path, '.out'), 'utf8')
      const content = await readFile(path.join(record.path, 'file'), 'utf8')
      const upstream = git(
        record.path,
        'for-each-ref',
        '--format=%(upstream)',
        'refs/heads/' + record.branch,
      )
      const state = await manager.inspect(project, record)
      const removed = await manager.remove(project, record, { branch: 'delete', expected: state })
      expect(removed.branchDeleted).toBe(true)
      const { branch, base, baseOid } = record
      return {
        path: record.path,
        branch,
        base,
        baseOid,
        copied,
        output,
        content,
        upstream,
        setup,
        removed,
        merged: state.merged,
        unpushed: state.unpushed,
        uncommitted: state.uncommitted,
      }
    }
    const hit = await result()
    expect(moves).toBe(1)
    expect(hit).toMatchObject({
      upstream: '',
      copied: 'local',
      output: 'local',
      content: drift ? 'two' : 'one',
      setup: { state: 'ready' },
    })
    expect(await result()).toEqual(hit)
    expect(moves).toBe(1)
  },
  30000,
)

it('keeps a ready checkout across restart and lends it once', async () => {
  await spares.refresh()
  await spares.stop()
  start()
  await spares.refresh()
  const both = await Promise.all([
    create(),
    manager.createDefault(project, { text: 'test one', branch: 'feature/one' }),
  ])
  expect(moves).toBe(1)
  expect(new Set(both.map((record) => record?.branch)).size).toBe(2)
  expect(await readdir(parent())).toEqual([])
  now += 29_999
  await spares.refresh()
  expect(await readdir(parent())).toEqual([])
  now++
  await spares.refresh()
  expect(await readdir(parent())).toHaveLength(1)
}, 20000)

it.each(['file', '.env', 'extra'])(
  'keeps changed, ignored and untracked files (%s)',
  async (name) => {
    await spares.refresh()
    const file = path.join(await spare(), name)
    await writeFile(file, 'user')
    await create()
    expect(moves).toBe(0)
    enabled = false
    await spares.refresh()
    expect(await readFile(file, 'utf8')).toBe('user')
    expect(warnings.length).toBeGreaterThan(0)
  },
)

it('never follows a replaced spare parent or touches unlisted folders', async () => {
  await spares.refresh()
  const elsewhere = path.join(dir, 'elsewhere')
  const old = await spare()
  await rename(parent(), elsewhere)
  await symlink(elsewhere, parent(), 'junction')
  enabled = false
  await spares.refresh()
  expect(await readFile(path.join(old, 'file'), 'utf8')).toBe('one')
  expect(warnings.length).toBeGreaterThan(0)
})

it('drops a failed claim and its branch', async () => {
  await spares.refresh()
  failMove = true
  await expect(create()).rejects.toThrow()
  expect(git(project, 'branch', '--list', 'feature/one')).toBe('')
  expect(await readdir(parent())).toEqual([])
  expect(await readdir(root)).toEqual(['.yuyu-spare-worktrees'])
})

it.each(['age', 'project', 'setting'])(
  'clears by %s only when idle and registered',
  async (reason) => {
    idle = false
    await spares.refresh()
    expect(git(project, 'worktree', 'list').split('\n')).toHaveLength(1)
    idle = true
    await spares.refresh()
    expect(await readdir(parent())).toHaveLength(1)
    if (reason === 'age') now += 86400000
    if (reason === 'project') projects = []
    if (reason === 'setting') enabled = false
    await mkdir(path.join(parent(), 'foreign'))
    await spares.refresh()
    expect(await readdir(parent())).toEqual(['foreign'])
  },
)

it.each(['hook', 'core.hooksPath', 'lfs', 'submodule', 'core.sparseCheckout'])(
  'skips %s',
  async (key) => {
    if (key === 'hook') await writeFile(path.join(project, '.git/hooks/post-checkout'), '')
    else if (key === 'lfs' || key === 'submodule') {
      await writeFile(
        path.join(project, key === 'lfs' ? '.gitattributes' : '.gitmodules'),
        key === 'lfs' ? '*.a filter=lfs\n' : '',
      )
      git(project, 'add', '.')
      git(project, 'commit', '-qm', 'configure')
    } else git(project, 'config', key, 'true')
    await spares.refresh()
    expect(git(project, 'worktree', 'list').split('\n')).toHaveLength(1)
  },
)

it('keeps just the two most recent repositories and forgets unavailable sessions', async () => {
  for (let i = 0; i < 2; i++) {
    const clone = path.join(dir, 'clone' + i)
    git(project, 'clone', '-q', project, clone)
    projects.push(clone)
  }
  await spares.refresh()
  expect(await readdir(parent())).toHaveLength(2)
  expect(git(project, 'worktree', 'list').split('\n')).toHaveLength(1)
  for (const repo of projects.slice(1))
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(2)
  now += 8 * 86400000
  await spares.refresh()
  expect(await readdir(parent())).toEqual([])
}, 15000)

it('uses a fresh checkout after more than 300 paths changed', async () => {
  await spares.refresh()
  for (let i = 0; i < 301; i++) await writeFile(path.join(project, 'file-' + i), 'new')
  git(project, 'add', '.')
  git(project, 'commit', '-qm', 'large')
  const result = await create()
  expect(moves).toBe(0)
  expect(await readFile(path.join(result.path, 'file-300'), 'utf8')).toBe('new')
  await spares.refresh()
  expect(await readdir(parent())).toEqual([])
}, 15000)

it('resumes cleanup after the host stopped between the branch reservation and move', async () => {
  await spares.refresh()
  await spares.stop()
  const folder = await spare()
  const ledger = path.join(dir, 'spare-worktrees', path.basename(folder) + '.json')
  const item = JSON.parse(await readFile(ledger, 'utf8'))
  const branch = 'interrupted'
  await writeFile(
    ledger,
    JSON.stringify({ ...item, state: 'claimed', claim: { branch, oid: item.oid } }),
  )
  git(project, 'update-ref', '--create-reflog', '-m', item.id, 'refs/heads/' + branch, item.oid, '')
  git(folder, 'symbolic-ref', 'HEAD', 'refs/heads/' + branch)
  start()
  enabled = false
  await spares.refresh()
  expect(git(project, 'branch', '--list', branch)).toBe('')
  expect(await readdir(parent())).toEqual([])
})

it('never lends or removes a checkout after its ledger entry changes', async () => {
  await spares.refresh()
  const folder = await spare()
  await writeFile(path.join(dir, 'spare-worktrees', path.basename(folder) + '.json'), '{}')
  await create()
  enabled = false
  await spares.refresh()
  expect(moves).toBe(0)
  expect(await readFile(path.join(folder, 'file'), 'utf8')).toBe('one')
  expect(warnings.length).toBeGreaterThan(0)
})

it.each([true, false])(
  'recovers a moved checkout only before session ownership (saved %s)',
  async (saved) => {
    await spares.refresh()
    const record = await manager.create(project, {
      forSession: true,
      text: 'interrupted',
      branch: 'claimed',
    })
    await spares.stop()
    if (saved) savedPath = record.path
    start()
    enabled = false
    await spares.refresh()
    expect(git(project, 'branch', '--format=%(refname:short)', '--list', record.branch)).toBe(
      saved ? 'claimed' : '',
    )
    expect(await readdir(parent())).toEqual([])
    if (saved) expect(await readFile(path.join(record.path, 'file'), 'utf8')).toBe('one')
  },
  15000,
)

it('rejects a spare after a hook is configured without skipping the fresh checkout hook', async () => {
  await spares.refresh()
  const hook = path.join(project, '.git/hooks/post-checkout')
  await writeFile(hook, '#!/bin/sh\necho ran > checked-out\n', { mode: 0o755 })
  const record = await create()
  expect(moves).toBe(0)
  expect(await readFile(path.join(record.path, 'checked-out'), 'utf8')).toContain('ran')
})

it('allows an installed LFS filter when the tree does not use it', async () => {
  git(project, 'config', 'filter.lfs.clean', 'cat')
  await spares.refresh()
  expect(await readdir(parent())).toHaveLength(1)
})

it.each(['--skip-worktree', '--assume-unchanged'])('keeps changes hidden by %s', async (flag) => {
  await spares.refresh()
  const folder = await spare()
  git(folder, 'update-index', flag, 'file')
  await writeFile(path.join(folder, 'file'), 'personal')
  await create()
  enabled = false
  await spares.refresh()
  expect(moves).toBe(0)
  expect(await readFile(path.join(folder, 'file'), 'utf8')).toBe('personal')
})

it.each(['merge=ours', 'filter=lfs'])('rechecks changed checkout attributes (%s)', async (attr) => {
  await spares.refresh()
  await writeFile(path.join(project, '.gitattributes'), '*.asset ' + attr + '\n')
  git(project, 'add', '.gitattributes')
  git(project, 'commit', '-qm', 'attributes')
  await create()
  expect(moves).toBe(attr === 'merge=ours' ? 1 : 0)
})
