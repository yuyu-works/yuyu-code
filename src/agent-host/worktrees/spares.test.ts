import { execFileSync } from 'node:child_process'
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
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
let hook: (args: readonly string[], cwd: string, after: boolean) => Promise<void>
let customRoot: boolean
let createdAt: number
const exec: Exec = async (file, args, options) => {
  await hook(args, options.cwd!, false)
  if (args.includes('move') && path.dirname(args.at(-1)!) === root) {
    moves++
    if (failMove) return { failure: null, code: 1, message: '', stderr: 'failure', stdout: '' }
  }
  const result = await run(file, args, options)
  await hook(args, options.cwd!, true)
  return result
}
const start = () => {
  spares = new SpareWorktrees({
    exec,
    platform,
    userDataPath: dir,
    root: () => (customRoot ? root : null),
    now: () => now,
    enabled: () => enabled,
    idle: () => idle,
    includes: (repo) => projects.includes(repo),
    sessions: () =>
      projects.map((projectPath, i) => ({
        projectPath,
        createdAt: createdAt + i,
        worktree: { path: savedPath, base: 'main', baseOid: '', branch: 'old' },
      })),
    log: (_, message) => warnings.push(message),
  })
  manager = new WorktreeManager({
    git: createWorktreeGit({ spares, exec, platform, homeDir: dir, userDataPath: dir }),
    platform,
    root: () => (customRoot ? root : null),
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
  customRoot = true
  hook = async () => {}
  createdAt = 1000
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

it('falls back after a failed move without leaving an extra branch', async () => {
  await spares.refresh()
  failMove = true
  const record = await create()
  expect(record.branch).toBe('feature/one')
  expect(git(record.path, 'branch', '--show-current')).toBe(record.branch)
  expect(await readdir(parent())).toEqual([])
})

it.each(['age', 'project', 'setting'])(
  'clears by %s only when idle and registered',
  async (reason) => {
    idle = false
    await spares.refresh()
    expect(git(project, 'worktree', 'list').split('\n')).toHaveLength(1)
    idle = true
    await spares.refresh()
    now += 30000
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
  'keeps a moved checkout regardless of the session snapshot (saved %s)',
  async (saved) => {
    await spares.refresh()
    const record = await manager.create(project, {
      text: 'interrupted',
      branch: 'claimed',
    })
    await spares.stop()
    if (saved) savedPath = record.path
    start()
    enabled = false
    await spares.refresh()
    expect(git(project, 'branch', '--format=%(refname:short)', '--list', record.branch)).toBe(
      'claimed',
    )
    expect(await readdir(parent())).toEqual([])
    expect(await readFile(path.join(record.path, 'file'), 'utf8')).toBe('one')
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

it('excludes subdirectory projects and budgets for every file at the top level', async () => {
  const pkg = path.join(project, 'pkg')
  await mkdir(pkg)
  await writeFile(path.join(pkg, 'f'), 'tiny')
  await writeFile(path.join(project, 'big'), Buffer.alloc(2 ** 21))
  git(project, 'add', '.')
  git(project, 'commit', '-qm', 'pkg')
  projects = [pkg]
  customRoot = false
  await spares.refresh()
  const status = git(project, 'status', '--porcelain')
  git(project, 'add', '-A')
  expect.soft(status).toBe('')
  expect.soft(git(project, 'ls-files', '--stage')).not.toContain('160000 ')
  expect(await spares['fits'](pkg, git(project, 'rev-parse', 'HEAD'), 4096)).toBe(false)
})

it.each([false, true])('rejects a worktree root inside the checkout (alias %s)', async (alias) => {
  const inside = path.join(project, 'inside')
  await mkdir(inside)
  if (alias) await symlink(inside, root, 'junction')
  else root = inside
  await spares.refresh()
  expect(await readdir(inside)).toEqual([])
})

it.each(['onbranch', 'filter', 'autocrlf', 'filemode', 'info', 'worktreeConfig'])(
  'matches fresh bytes and executable bits with %s',
  async (mode) => {
    await writeFile(path.join(project, 'file'), 'one\n')
    if (mode === 'onbranch' || mode === 'filter') {
      await writeFile(path.join(project, '.gitattributes'), 'file filter=example\n')
      const config = path.join(dir, 'filters')
      await writeFile(config, '[filter "example"]\n clean = tr A-Z a-z\n smudge = tr a-z A-Z\n')
      git(
        project,
        'config',
        mode === 'onbranch' ? 'includeIf.onbranch:feature/**.path' : 'include.path',
        config,
      )
    }
    git(project, 'add', '.')
    git(project, 'commit', '-qm', 'checkout')
    await spares.refresh()
    if (mode === 'autocrlf') git(project, 'config', 'core.autocrlf', 'true')
    if (mode === 'filemode') {
      git(project, 'config', 'core.filemode', 'false')
      await chmod(path.join(await spare(), 'file'), 0o755)
    }
    if (mode === 'info')
      await writeFile(path.join(project, '.git/info/attributes'), 'file text eol=crlf\n')
    if (mode === 'worktreeConfig') {
      git(project, 'config', 'extensions.worktreeConfig', 'true')
      git(await spare(), 'config', '--worktree', 'core.autocrlf', 'true')
    }
    const result = async () => {
      const record = await create()
      const file = path.join(record.path, 'file')
      return {
        bytes: await readFile(file),
        mode: (await stat(file)).mode & 0o111,
        config: await readFile(
          path.join(git(record.path, 'rev-parse', '--absolute-git-dir'), 'config.worktree'),
          'utf8',
        ).catch(() => null),
      }
    }
    const first = await result()
    enabled = false
    expect.soft(first).toEqual(await result())
    expect(moves).toBe(0)
  },
)

it('privately moves and checks again before deleting a spare', async () => {
  await spares.refresh()
  const old = await spare()
  let late = ''
  hook = async (args, _cwd, after) => {
    if (!after && args.includes('remove')) {
      expect(args.at(-1)).not.toBe(old)
    }
    if (!after && !late && (args.includes('move') || args.includes('remove'))) {
      await writeFile(path.join(old, '.env'), 'mine')
      late = old
    }
    if (after && args.includes('move')) late = args.at(-1)!
  }
  enabled = false
  await spares.refresh()
  expect(await readFile(path.join(late, '.env'), 'utf8')).toBe('mine')
  expect(late).not.toBe(old)
})

it.each(['file', '.env'])('refuses checkout over a late write to %s', async (name) => {
  await spares.refresh()
  await writeFile(path.join(project, name), 'target')
  git(project, 'add', '-f', name)
  git(project, 'commit', '-qm', 'drift')
  let late = ''
  hook = async (args, cwd, after) => {
    if (!after && args.includes('checkout')) {
      late = path.join(cwd, name)
      await writeFile(late, 'mine')
    }
  }
  const record = await create()
  expect(moves).toBe(0)
  expect(await readFile(late, 'utf8')).toBe('mine')
  expect(await readFile(path.join(record.path, name), 'utf8')).toBe('target')
})

it.each(['reflog', 'MERGE_HEAD', 'rebase-apply', 'CHERRY_PICK_HEAD'])(
  'protects Git state %s',
  async (state) => {
    await spares.refresh()
    const folder = await spare()
    const oid = git(folder, 'rev-parse', 'HEAD')
    const marker = path.join(git(folder, 'rev-parse', '--absolute-git-dir'), state)
    if (state === 'reflog') {
      git(folder, 'commit', '-qm', 'private', '--allow-empty')
      git(folder, 'switch', '-q', '--detach', oid)
    } else if (state === 'rebase-apply') await mkdir(marker)
    else await writeFile(marker, oid + '\n')
    await create()
    enabled = false
    await spares.refresh()
    expect(moves).toBe(0)
    expect(await readFile(path.join(folder, 'file'), 'utf8')).toBe('one')
  },
)

it('excludes a second owner for its lifetime, even after the first closes', async () => {
  await spares.refresh()
  const owner = spares
  start()
  try {
    await spares.refresh()
    await create()
    expect(moves).toBe(0)
  } finally {
    await owner.stop()
  }
  await spares.refresh()
  await create()
  expect(moves).toBe(0)
})

it('does not let a second host reclaim the first host’s delivered tree', async () => {
  await spares.refresh()
  const record = await manager.create(project, { text: 'work', branch: 'accepted' })
  const owner = spares
  start()
  try {
    enabled = false
    await spares.refresh()
    expect(await readFile(path.join(record.path, 'file'), 'utf8')).toBe('one')
  } finally {
    await owner.stop()
  }
})

it.each(['record', 'path'])(
  'permanently relinquishes an external worktree opened by %s',
  async (mode) => {
    await spares.refresh()
    const folder = await spare()
    if (mode === 'record') savedPath = folder
    else expect((await manager.resolveLinkedWorktree(folder)).kind).toBe('linked_worktree')
    await create()
    expect(moves).toBe(0)
    savedPath = 'old'
    enabled = false
    await spares.stop()
    start()
    await spares.refresh()
    expect(await readFile(path.join(folder, 'file'), 'utf8')).toBe('one')
  },
)

it('does not fail creation when Git locks the spare', async () => {
  await spares.refresh()
  const folder = await spare()
  git(project, 'worktree', 'lock', folder)
  const result = await create()
  expect(result.branch).toBe('feature/one')
  expect(git(folder, 'branch', '--show-current')).toBe('')
  expect(moves).toBe(0)
})

it.each(['collision', 'reservation', 'move'])('retries a branch race during %s', async (phase) => {
  await spares.refresh()
  const old = git(project, 'rev-parse', 'HEAD')
  await writeFile(path.join(project, 'file'), 'new')
  git(project, 'commit', '-qam', 'drift')
  const head = git(project, 'rev-parse', 'HEAD')
  let injected = false
  hook = async (args, _cwd, after) => {
    if (injected) return
    if (
      phase === 'move'
        ? after && args.includes('move') && path.dirname(args.at(-1)!) === root
        : args.includes('update-ref') &&
          args.includes('--create-reflog') &&
          after === (phase === 'reservation')
    ) {
      injected = true
      git(project, 'update-ref', 'refs/heads/feature/one', old)
    }
  }
  const record = await create()
  expect(injected).toBe(true)
  expect(record.branch).toBe('feature/one-2')
  expect(git(project, 'rev-parse', 'feature/one')).toBe(old)
  expect(git(record.path, 'rev-parse', 'HEAD')).toBe(head)
  expect(git(record.path, 'branch', '--show-current')).toBe(record.branch)
  expect(await readFile(path.join(record.path, 'file'), 'utf8')).toBe('new')
})

it('isolates truncated ledger entries and counts unknown slots', async () => {
  const ledger = path.join(dir, 'spare-worktrees')
  await mkdir(ledger)
  const bad = path.join(ledger, 'spare-00000000-0000-0000-0000-000000000000.json')
  await writeFile(bad, '{')
  const clone = path.join(dir, 'clone')
  git(project, 'clone', '-q', project, clone)
  projects.push(clone)
  await spares.refresh()
  expect(await readdir(parent())).toHaveLength(1)
  enabled = false
  await spares.refresh()
  expect(await readdir(parent())).toEqual([])
  expect(await readFile(bad, 'utf8')).toBe('{')
  expect(warnings.length).toBeGreaterThan(0)
})
it('requires a newer session after expiration across restart', async () => {
  await spares.refresh()
  now += 86400000
  await spares.refresh()
  await spares.stop()
  start()
  await spares.refresh()
  expect(await readdir(parent())).toEqual([])
  createdAt = now++
  await spares.refresh()
  expect(await readdir(parent())).toHaveLength(1)
})
it('counts thirty idle seconds starting after a busy interval', async () => {
  idle = false
  await spares.refresh()
  now += 60000
  idle = true
  await spares.refresh()
  now += 29999
  await spares.refresh()
  expect(git(project, 'worktree', 'list').split('\n')).toHaveLength(1)
  now++
  await spares.refresh()
  expect(await readdir(parent())).toHaveLength(1)
})

it('keeps a refused checkout even when the failure leaves the worktree clean', async () => {
  await spares.refresh()
  git(project, 'commit', '-qm', 'drift', '--allow-empty')
  let refused = ''
  hook = async (args, cwd, after) => {
    if (!after && args.includes('checkout')) {
      refused = cwd
      throw new Error('checkout refused')
    }
  }
  const record = await create()
  enabled = false
  await spares.refresh()
  expect(git(record.path, 'rev-parse', 'HEAD')).toBe(git(project, 'rev-parse', 'HEAD'))
  expect(await readFile(path.join(refused, 'file'), 'utf8')).toBe('one')
})

it('does not replace a corrupted ledger entry on a large drift', async () => {
  await spares.refresh()
  const file = path.join(dir, 'spare-worktrees', path.basename(await spare()) + '.json')
  await writeFile(file, '{')
  await writeFile(path.join(project, '.gitattributes'), 'file eol=lf\n')
  git(project, 'add', '.gitattributes')
  git(project, 'commit', '-qm', 'attributes')
  await create()
  expect(await readFile(file, 'utf8')).toBe('{')
})

it('does not lend while startup is checking a ready checkout', async () => {
  await spares.refresh()
  await spares.stop()
  start()
  const entered = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  let waiting = false
  hook = async (args, cwd, after) => {
    if (!after && !waiting && args.includes('status') && cwd.startsWith(parent())) {
      waiting = true
      entered.resolve()
      await resume.promise
    }
  }
  const refreshing = spares.refresh()
  try {
    await Promise.race([entered.promise, refreshing])
    expect(waiting).toBe(true)
    await create()
    expect(moves).toBe(0)
  } finally {
    resume.resolve()
    await refreshing
  }
})

it('checks the public path again when a session appears during validation', async () => {
  await spares.refresh()
  const folder = await spare()
  hook = async (args, cwd, after) => {
    if (after && cwd === folder && args.includes('status')) savedPath = folder
  }
  await create()
  expect(moves).toBe(0)
  expect(await readFile(path.join(folder, 'file'), 'utf8')).toBe('one')
})
it('does not move onto a session path missing from disk', async () => {
  await spares.refresh()
  const { folderNameFor } = await import('./names')
  savedPath = path.join(root, folderNameFor('feature/one', platform))
  const record = await create()
  expect(record.path).not.toBe(savedPath)
  expect(moves).toBe(0)
})
it('never discards a private checkout that had an unexpected HEAD even if it matches the target', async () => {
  await spares.refresh()
  const folder = await spare()
  await writeFile(path.join(project, 'file'), 'new')
  git(project, 'commit', '-qam', 'change')
  const oid = git(project, 'rev-parse', 'HEAD')
  hook = async (args, _cwd, after) => {
    if (!after && args.includes('move') && args.includes(folder)) {
      git(folder, 'switch', '-q', '--detach', oid)
    }
  }
  await create()
  expect(moves).toBe(0)
})
