// What a worktree has in it that `git status` there does not show: a cleanup nobody asked for keeps
// the worktree while any of that is saved nowhere else, and takes the rest along. With real git.

import { execFileSync } from 'node:child_process'
import {
  appendFile,
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { DEFAULT_WORKTREE_SETTINGS } from '@shared/git'
import { WorktreeManager } from './manager'
import type { Platform } from '@shared/platform'
import { cleanupAutoFixWorkspace } from '../autofix/git-ops'
import { classifyExecPool, createExec } from '../git/exec'
import type { Exec } from '../git/exec'
import type { WorktreeRecord } from '../storage'
import { worktreeUnsettled, type WorktreeGit, type WorktreeUnsettled } from './api'
import { inspection } from '../validate/git'
import { taskWorktreeRemoval } from '../workflow/branch-worktrees'
import { createWorktreeGit } from './git'

let busyRemoval: { at: string; run(): Promise<void> } | undefined
let duringWalk: { at: string; visits: number; run(): Promise<void> } | undefined

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return {
    ...fs,
    open: vi.fn(fs.open),
    lstat: vi.fn(fs.lstat),
    async rm(file: string, options: Parameters<typeof fs.rm>[1]) {
      if (busyRemoval?.at === file) {
        const busy = busyRemoval
        busyRemoval = undefined
        await busy.run()
        throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      }
      await fs.rm(file, options)
    },
    async readdir(file: string, options: Parameters<typeof fs.readdir>[1]) {
      if (duringWalk?.at === file && ++duringWalk.visits === 2) await duringWalk.run()
      return fs.readdir(file, options)
    },
  }
})

const PLATFORM = process.platform as Platform
const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  // Submodules and clones here come from folders.
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'protocol.file.allow',
  GIT_CONFIG_VALUE_0: 'always',
}
/** Windows has no such rights, and they do not stop root. */
const NO_RIGHTS = PLATFORM === 'win32' || process.getuid?.() === 0

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', stdio: 'pipe' }).trim()

/** Runs git with a clock from before everything else here. */
const gitLongAgo = (cwd: string, ...args: string[]): string => {
  const env = { ...ENV, GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' }
  return execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim()
}

/** Whether the repository with that `.git` folder still has the commit. */
const hasCommit = (gitDir: string, oid: string): boolean => {
  try {
    return git(gitDir, '--git-dir=.', '--work-tree=.', 'cat-file', '-t', oid) === 'commit'
  } catch {
    return false
  }
}

/** The commit that a repository is at, or null when git does not have it or cannot tell. */
const commitAt = (folder: string): string | null => {
  try {
    return git(folder, 'rev-parse', '--verify', '-q', 'HEAD^{commit}')
  } catch {
    return null
  }
}

async function commit(cwd: string, file: string, text = `${file}\n`): Promise<void> {
  await writeFile(path.join(cwd, file), text)
  git(cwd, 'add', file)
  git(cwd, 'commit', '-q', '-m', `edit ${file}`)
}

const isThere = (target: string): Promise<boolean> =>
  stat(target).then(
    () => true,
    () => false,
  )

let dir: string
let worktrees: WorktreeGit
let made = 0

beforeAll(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'kettu-inside-')))
  worktrees = createWorktreeGit({
    exec: createExec(() => ENV).exec,
    platform: PLATFORM,
    homeDir: path.join(dir, 'home'),
  })
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** A repository on `main` that ignores `.inside/`, and its remote beside it. */
async function makeRepo(repo: string): Promise<void> {
  await mkdir(path.join(repo, 'docs'), { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  await writeFile(path.join(repo, '.gitignore'), '.inside/\n')
  await writeFile(path.join(repo, 'docs', 'guide.txt'), 'guide\n')
  await commit(repo, 'a.txt')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'the rest')
  git(dir, 'init', '-q', '--bare', '-b', 'main', `${repo}.git`)
  git(repo, 'remote', 'add', 'origin', `${repo}.git`)
  git(repo, 'push', '-q', '-u', 'origin', 'main')
}

interface Work {
  project: string
  record: WorktreeRecord
  /** The worktree of each repository, in the order they are removed. */
  folders: string[]
  /** The one that goes last, which a test puts something in, and its remote. */
  at: string
  origin: string
  /** Where git does not look for changes. */
  inside: string
  manager: WorktreeGit
}

/** A worktree that has nothing to lose, by all that `git status` shows. */
async function makeWork(names: readonly string[], manager = worktrees): Promise<Work> {
  const folder = path.join(dir, `project-${++made}`)
  const repos = names.map((name) => path.join(folder, name))
  for (const repo of repos) await makeRepo(repo)
  const several = repos.length > 1
  const project = several ? folder : repos[0]!
  const record = await manager.create({
    projectPath: project,
    root: null,
    base: 'main',
    template: 'kettu/{slug}',
    text: 'some work',
    ...(several ? { repositories: repos } : {}),
  })
  const folders = record.repositories?.map((entry) => entry.path) ?? [record.path]
  const at = folders.at(-1)!
  const inside = path.join(at, '.inside')
  await mkdir(inside)
  return { project, record, folders, at, origin: `${repos.at(-1)!}.git`, inside, manager }
}

const REPOSITORIES: [string, readonly string[]][] = [
  ['one repository', ['app']],
  ['two repositories', ['api', 'web']],
]

/** Removes it as a cleanup that nobody asked for does. */
async function cleanUp({ project, record }: Work) {
  const expected = await worktrees.inspect(project, record)
  expect(worktreeUnsettled(expected)).toBeNull()
  return worktrees.remove(project, record, { branch: 'delete', onlySettled: true, expected })
}

/** Removes it with the parent state confirmed and the nested-work check enabled. */
async function cleanUpHidden({ project, record, manager }: Work) {
  const expected = await manager.inspect(project, record)
  return manager.remove(project, record, {
    branch: 'delete',
    expected,
    confirmed: true,
    checkHiddenWork: true,
  })
}

function createLateFileWorktrees(): { manager: WorktreeGit; arm: (folder: string) => void } {
  const base = createExec(() => ENV).exec
  let armed = false
  let written = false
  let target = ''
  const exec: Exec = async (file, args, options) => {
    if (
      armed &&
      !written &&
      options.cwd === target &&
      file === 'git' &&
      args.includes('ls-files') &&
      args.includes('-v')
    ) {
      written = true
      await writeFile(path.join(options.cwd, 'late-arrival.txt'), 'keep me\n')
    }
    return base(file, args, options)
  }
  return {
    manager: createWorktreeGit({ exec, platform: PLATFORM, homeDir: path.join(dir, 'home') }),
    arm: (folder) => {
      target = folder
      armed = true
    },
  }
}

const clone = (work: Work, name: string, ...options: string[]): string => {
  git(work.inside, 'clone', '-q', ...options, work.origin, name)
  return path.join(work.inside, name)
}

/** Adds a submodule `part` to `folder`, with a commit on a branch of its own that is not pushed. */
async function addPart(folder: string, origin: string): Promise<string> {
  git(folder, 'submodule', '--quiet', 'add', origin, 'part')
  git(folder, 'commit', '-q', '-m', 'add part')
  const part = path.join(folder, 'part')
  git(part, 'switch', '-q', '-c', 'topic')
  await commit(part, 'new.txt')
  git(folder, 'commit', '-q', '-a', '-m', 'move part')
  return part
}

/** Where a worktree has the repository of its submodule, also once the submodule's folder is gone. */
const partGitDir = (folder: string): string =>
  path.join(git(folder, 'rev-parse', '--absolute-git-dir'), 'modules', 'part')

/** Ways a submodule loses its folder that leave the worktree without a change. */
const DROP_PART: [string, (at: string) => Promise<void> | void][] = [
  [
    'removed',
    (at) => {
      git(at, 'rm', '-q', 'part')
      git(at, 'commit', '-q', '-m', 'drop part')
    },
  ],
  [
    // A tracked `part/HEAD` is also what tells a repository that the project keeps as a fixture.
    'replaced by plain files',
    async (at) => {
      git(at, 'rm', '-q', 'part')
      await mkdir(path.join(at, 'part'))
      await commit(at, path.join('part', 'HEAD'))
    },
  ],
  ['deinitialized', (at) => git(at, 'submodule', '--quiet', 'deinit', 'part')],
  [
    'left on another branch',
    (at) => git(at, '-c', 'submodule.recurse=true', 'switch', '-q', '-c', 'without', 'HEAD~2'),
  ],
]

/** Pushes a commit from a clone outside of the worktree. */
async function pushFromElsewhere(work: Work, to: string, publish = false): Promise<void> {
  const folder = path.join(dir, `beside-${made}`)
  git(dir, 'clone', '-q', work.origin, folder)
  await commit(folder, 'new.txt')
  git(folder, 'push', '-q', to, 'main')
  if (publish) git(folder, 'push', '-q', 'origin', 'main')
}

/** A commit that the remote has on none of its branches. */
function commitOffBranch(origin: string): string {
  const tree = git(origin, 'rev-parse', 'main^{tree}')
  return gitLongAgo(origin, 'commit-tree', tree, '-p', 'main', '-m', 'release')
}

/** A tag that is on none of the remote's branches, as releases have them. */
function tagOffBranch(origin: string): void {
  git(origin, 'tag', 'v1', commitOffBranch(origin))
}

/** Has a clone fetch such a commit by its id, as git does when a submodule is pinned to one. */
function goOffBranch(folder: string, origin: string): string {
  const oid = commitOffBranch(origin)
  git(folder, 'fetch', '-q', 'origin', oid)
  git(folder, 'checkout', '-q', oid)
  return folder
}

/** Puts something in the worktree, and tells the folder it is in. */
type Put = (work: Work) => Promise<string> | string

/** A clone with a submodule that has a commit which is on a branch of its own, and not pushed. */
async function cloneWithPart(work: Work): Promise<string> {
  const folder = clone(work, 'copy')
  await addPart(folder, work.origin)
  // The clone has nothing to lose, and even names that commit in what it pushed.
  git(folder, 'push', '-q', 'origin', 'HEAD:refs/heads/with-part')
  return folder
}

/** A clone with a commit that only a tag has, kept as a clone keeps the tags it came with. */
async function cloneWithTag(work: Work): Promise<string> {
  const folder = clone(work, 'copy')
  await commit(folder, 'new.txt')
  git(folder, 'tag', 'before-cleanup')
  git(folder, 'reset', '-q', '--hard', 'origin/main')
  git(folder, 'pack-refs', '--all')
  return folder
}

/** A clone with a stash that only a tag has. */
async function cloneWithStash(work: Work): Promise<string> {
  const folder = clone(work, 'copy')
  await appendFile(path.join(folder, 'a.txt'), 'only here\n')
  git(folder, 'tag', 'before-cleanup', git(folder, 'stash', 'create'))
  git(folder, 'checkout', '-q', '--', 'a.txt')
  return folder
}

/** What is nowhere else, and why the worktree stays for it. */
const ONLY_HERE: [string, WorktreeUnsettled, Put][] = [
  [
    'a worktree with a file that is not committed',
    'uncommitted',
    async ({ at, inside }) => {
      const part = path.join(inside, 'part')
      git(at, 'worktree', 'add', '-q', '-b', 'part', part)
      await writeFile(path.join(part, 'new.txt'), 'only here\n')
      return part
    },
  ],
  [
    'a worktree with a commit on no branch',
    'unpushed',
    async ({ at, inside }) => {
      const part = path.join(inside, 'part')
      git(at, 'worktree', 'add', '-q', '--detach', part)
      await commit(part, 'new.txt')
      return part
    },
  ],
  [
    'a worktree that is locked',
    'unknown',
    ({ at, inside }) => {
      const part = path.join(inside, 'part')
      git(at, 'worktree', 'add', '-q', '-b', 'part', '--lock', part)
      return part
    },
  ],
  [
    'a clone with a file that is not committed',
    'uncommitted',
    async (work) => {
      const folder = clone(work, 'copy')
      await writeFile(path.join(folder, 'new.txt'), 'only here\n')
      return folder
    },
  ],
  [
    'a clone with a change it was told to pass over',
    'uncommitted',
    async (work) => {
      const folder = clone(work, 'copy')
      await appendFile(path.join(folder, 'a.txt'), 'only here\n')
      git(folder, 'update-index', '--skip-worktree', 'a.txt')
      return folder
    },
  ],
  [
    'a clone with a commit that is not pushed',
    'unpushed',
    async (work) => {
      const folder = clone(work, 'copy')
      await commit(folder, 'new.txt')
      return folder
    },
  ],
  [
    'a clone as it came, with a tag on no branch',
    'unpushed',
    (work) => {
      tagOffBranch(work.origin)
      return clone(work, 'copy')
    },
  ],
  [
    'a clone of no more than such a tag',
    'unpushed',
    (work) => {
      tagOffBranch(work.origin)
      const from = `file://${work.origin}`
      git(work.inside, 'clone', '-q', '--depth', '1', '--branch', 'v1', from, 'copy')
      return path.join(work.inside, 'copy')
    },
  ],
  ['a clone with a commit that only a tag of its own has', 'unpushed', cloneWithTag],
  [
    'such a clone whose log no longer goes back to that',
    'unpushed',
    async (work) => {
      const folder = await cloneWithTag(work)
      const log = path.join(folder, '.git', 'logs', 'HEAD')
      const moves = (await readFile(log, 'utf8')).trimEnd().split('\n')
      await writeFile(log, `${moves.at(-1)}\n`)
      return folder
    },
  ],
  [
    'a clone with a stash',
    'unpushed',
    async (work) => {
      const folder = clone(work, 'copy')
      await appendFile(path.join(folder, 'a.txt'), 'only here\n')
      git(folder, 'stash', '-q')
      return folder
    },
  ],
  ['a clone with a stash that only a tag has', 'unpushed', cloneWithStash],
  [
    'such a clone in which git packed the tag',
    'unpushed',
    async (work) => {
      const folder = await cloneWithStash(work)
      git(folder, 'pack-refs', '--all')
      // Later than the second in which the clone was made.
      const later = Date.now() / 1000 + 2
      await utimes(path.join(folder, '.git', 'packed-refs'), later, later)
      return folder
    },
  ],
  [
    'a clone at an old commit pulled from a folder that is gone',
    'unpushed',
    async (work) => {
      const folder = clone(work, 'copy')
      const beside = path.join(dir, `beside-${made}`)
      git(dir, 'clone', '-q', work.origin, beside)
      gitLongAgo(beside, 'commit', '-q', '--allow-empty', '-m', 'only here')
      git(folder, 'pull', '-q', beside, 'main')
      await rm(beside, { recursive: true })
      return folder
    },
  ],
  [
    // That git fetched it from there counts for a submodule of the worktree itself alone.
    'a clone at a commit that no branch there has',
    'unpushed',
    (work) => goOffBranch(clone(work, 'copy'), work.origin),
  ],
  [
    'a worktree whose submodule is at such a commit',
    'unpushed',
    ({ at, inside, origin }) => {
      const nested = path.join(inside, 'nested')
      git(at, 'worktree', 'add', '-q', '-b', 'nested', nested)
      git(nested, 'submodule', '--quiet', 'add', origin, 'part')
      const part = goOffBranch(path.join(nested, 'part'), origin)
      git(nested, 'commit', '-q', '-a', '-m', 'add part')
      return part
    },
  ],
  [
    'a clone whose submodule has a commit that is not pushed',
    'unpushed',
    async (work) => path.join(await cloneWithPart(work), '.git', 'modules', 'part'),
  ],
  [
    'a clone that no longer uses such a submodule',
    'unpushed',
    async (work) => {
      const folder = await cloneWithPart(work)
      git(folder, 'submodule', '--quiet', 'deinit', '-f', 'part')
      return path.join(folder, '.git', 'modules', 'part')
    },
  ],
  [
    'a bare clone and a worktree of that',
    'unpushed',
    async (work) => {
      const bare = clone(work, 'copy.git', '--bare')
      git(bare, 'worktree', 'add', '-q', '-b', 'part', path.join(work.inside, 'part'))
      await commit(path.join(work.inside, 'part'), 'new.txt')
      return bare
    },
  ],
  [
    'a mirror whose only push cannot be verified at the upstream',
    'unpushed',
    async (work) => {
      const mirror = clone(work, 'copy.git', '--mirror')
      await pushFromElsewhere(work, mirror)
      git(mirror, 'pack-refs', '--all')
      return mirror
    },
  ],
  [
    'a bare repository that others push to',
    'unpushed',
    async (work) => {
      const bare = path.join(work.inside, 'shared.git')
      git(work.inside, 'init', '-q', '--bare', bare)
      await pushFromElsewhere(work, bare)
      git(bare, 'pack-refs', '--all')
      git(bare, 'symbolic-ref', 'HEAD', 'refs/heads/main')
      return bare
    },
  ],
  [
    'a bare repository with the mirror flag and fetch rule on different remotes',
    'unpushed',
    (work) => {
      const mirror = clone(work, 'copy.git', '--mirror')
      git(mirror, 'config', 'remote.origin.mirror', 'false')
      git(mirror, 'config', 'remote.other.mirror', 'true')
      return mirror
    },
  ],
  [
    'a mirror with a worktree that has a commit',
    'unpushed',
    async (work) => {
      const mirror = clone(work, 'copy.git', '--mirror')
      const part = path.join(work.inside, 'part')
      git(mirror, 'worktree', 'add', '-q', '--detach', part)
      await commit(part, 'new.txt')
      return mirror
    },
  ],
  [
    'a clone whose .git folder is damaged',
    'unknown',
    async (work) => {
      const folder = clone(work, 'copy')
      await commit(folder, 'new.txt')
      await rm(path.join(folder, '.git', 'HEAD'))
      return folder
    },
  ],
  [
    'a folder whose .git file leads nowhere',
    'unknown',
    async ({ inside }) => {
      const part = path.join(inside, 'part')
      await mkdir(part)
      await writeFile(path.join(part, '.git'), 'gitdir: /nowhere/at/all\n')
      await writeFile(path.join(part, 'new.txt'), 'only here\n')
      return part
    },
  ],
]

/** What can go along with the worktree. */
const ELSEWHERE_TOO: [string, Put][] = [
  // A mirror refresh can recover a published push, including packed refs.
  [
    'a mirror that others push to',
    async (work) => {
      const mirror = clone(work, 'copy.git', '--mirror')
      await pushFromElsewhere(work, mirror, true)
      return mirror
    },
  ],
  [
    'such a mirror that git packed since',
    async (work) => {
      const mirror = clone(work, 'copy.git', '--mirror')
      await pushFromElsewhere(work, mirror, true)
      git(mirror, 'pack-refs', '--all')
      return mirror
    },
  ],
  [
    'a repository without a commit',
    ({ inside }) => {
      git(inside, 'init', '-q', 'empty')
      return path.join(inside, 'empty')
    },
  ],
  [
    'a clone with a tag on its remote branch',
    (work) => {
      git(work.origin, 'tag', 'v1', 'main')
      return clone(work, 'copy')
    },
  ],
  [
    // So is the commit in its submodule, which is not pushed.
    'a clone whose .git folder is elsewhere',
    async (work) => {
      const folder = clone(work, 'copy', '--separate-git-dir', path.join(dir, `beside-${made}`))
      await addPart(folder, work.origin)
      return folder
    },
  ],
  [
    'a clone whose commit is pushed',
    async (work) => {
      const folder = clone(work, 'copy')
      await commit(folder, 'new.txt')
      git(folder, 'push', '-q', 'origin', 'HEAD:refs/heads/part')
      return folder
    },
  ],
  [
    'a worktree whose commit is on a branch',
    async ({ at, inside }) => {
      git(at, 'worktree', 'add', '-q', '-b', 'part', path.join(inside, 'part'))
      await commit(path.join(inside, 'part'), 'new.txt')
      return path.join(inside, 'part')
    },
  ],
]

/** The same unconfirmed request as a failed AutoFix round. */
async function discard({ manager, project, record }: Work) {
  return manager.remove(project, record, {
    branch: 'discard',
    checkHiddenWork: true,
    expected: await manager.inspect(project, record),
  })
}

it('keeps the last commit shared only with a doomed mirror', async () => {
  const work = await makeWork(['app'])
  const mirror = clone(work, 'cache.git', '--mirror')
  const checkout = path.join(work.inside, 'checkout')
  git(work.inside, 'clone', '-q', mirror, checkout)
  await commit(checkout, 'offline')
  git(checkout, 'push', '-q', 'origin', 'main')
  const oid = commitAt(checkout)!
  expect(hasCommit(work.origin, oid)).toBe(false)
  await expect(cleanUp(work)).rejects.toMatchObject({ found: { reason: 'unpushed' } })
  expect(hasCommit(mirror, oid)).toBe(true)
})

it('keeps a whole ignored folder inside a nested checkout', async () => {
  const work = await makeWork(['app'])
  const checkout = clone(work, 'nested')
  await mkdir(path.join(checkout, '.inside'))
  const file = path.join(checkout, '.inside', '.env')
  await writeFile(file, 'private')
  await expect(cleanUp(work)).rejects.toMatchObject({ found: { reason: 'uncommitted' } })
  expect(await readFile(file, 'utf8')).toBe('private')
})

it('keeps a nested checkout with its own ignored environment file', async () => {
  const work = await makeWork(['app'])
  const checkout = clone(work, 'nested')
  await appendFile(path.join(checkout, '.git/info/exclude'), '\n.env\n')
  const file = path.join(checkout, '.env')
  await writeFile(file, 'local')
  await expect(cleanUp(work)).rejects.toMatchObject({ found: { reason: 'uncommitted' } })
  expect(await readFile(file, 'utf8')).toBe('local')
})

it.each(['file URL', 'ordinary clone'])(
  'keeps a reflog-only commit in a nested checkout (%s)',
  async (kind) => {
    const work = await makeWork(['app'])
    const checkout = clone(work, 'checkout')
    if (kind === 'file URL') {
      const mirror = clone(work, 'mirror.git', '--mirror')
      git(checkout, 'remote', 'set-url', 'origin', pathToFileURL(mirror).href)
    }
    await commit(checkout, 'draft')
    const oid = git(checkout, 'rev-parse', 'HEAD')
    git(checkout, 'reset', '-q', '--hard', 'origin/main')
    await expect(cleanUp(work)).rejects.toMatchObject({ found: { reason: 'unpushed' } })
    expect(hasCommit(path.join(checkout, '.git'), oid)).toBe(true)
  },
)

it('cleans an ignored mirror containing just the published main branch', async () => {
  const work = await makeWork(['app'])
  const mirror = clone(work, 'cache.git', '--mirror')
  expect(git(mirror, 'for-each-ref', '--format=%(refname)')).toBe('refs/heads/main')
  await expect(cleanUp(work)).resolves.toMatchObject({ branchDeleted: true })
  expect(await isThere(work.at)).toBe(false)
})

describe('Swift package cache', () => {
  async function prepare() {
    const work = await makeWork(['app'])
    await commit(work.project, '.gitignore', '.inside/\n.build/\n')
    git(work.project, 'push', '-q', 'origin', 'main')
    git(work.at, 'merge', '-q', '--ff-only', 'main')
    tagOffBranch(work.origin)
    const mirror = path.join(work.at, '.build', 'repositories', 'pkg-abc')
    const checkout = path.join(work.at, '.build', 'checkouts', 'pkg')
    git(work.at, 'clone', '-q', '--mirror', work.origin, mirror)
    git(work.at, 'clone', '-q', '--shared', '--no-checkout', mirror, checkout)
    git(checkout, 'checkout', '-q', 'v1')
    expect(git(checkout, 'for-each-ref', '--contains=HEAD', 'refs/heads', 'refs/remotes')).toBe('')
    expect(git(work.at, 'status', '--porcelain')).toBe('')
    const removal = taskWorktreeRemoval(worktrees, {
      worktreeUsers: () => [],
      usersBesideTask: () => [],
      closeUsers: async () => {},
    })
    const target = { projectPath: work.project, record: work.record, into: [] }
    return { work, mirror, checkout, removal, target }
  }

  it('cleans a tagged Swift checkout after AutoFix', async () => {
    const { work } = await prepare()
    const { project, record } = work
    const kept = await cleanupAutoFixWorkspace(
      { ...worktrees, create: async () => record },
      {
        projectPath: project,
        workPath: record.path,
        isolated: true,
        worktreeRecord: record,
        headBranch: record.branch,
        baseBranch: record.base,
        baseSha: record.baseOid,
      },
    )
    expect(kept).toBeNull()
    expect(await isThere(work.at)).toBe(false)
  })

  it('cleans a tagged Swift checkout on task completion', async () => {
    const { work, removal, target } = await prepare()
    await expect(removal.remove(target, 'delete')).resolves.toMatchObject({ removed: true })
    expect(await isThere(work.at)).toBe(false)
  })

  it('cleans a tagged Swift checkout on manual confirmation', async () => {
    const { work, removal, target } = await prepare()
    const state = inspection(await removal.inspect(target), PLATFORM)
    await expect(removal.remove(target, 'delete', state)).resolves.toMatchObject({ removed: true })
    expect(await isThere(work.at)).toBe(false)
  })

  it('keeps and names a checkout with a commit missing from its mirror', async () => {
    const { work, checkout, mirror } = await prepare()
    await commit(checkout, 'local.swift')
    const oid = git(checkout, 'rev-parse', 'HEAD')
    expect(hasCommit(mirror, oid)).toBe(false)
    await expect(cleanUp(work)).rejects.toMatchObject({
      found: { path: checkout, reason: 'unpushed' },
    })
    expect(commitAt(checkout)).toBe(oid)
    expect(await isThere(mirror)).toBe(true)
  })

  it('keeps a checkout when its mirror borrows objects from it', async () => {
    const work = await makeWork(['app'])
    const checkout = clone(work, 'checkout')
    const mirror = path.join(work.inside, 'mirror.git')
    git(work.inside, 'clone', '-q', '--mirror', '--shared', checkout, mirror)
    expect(await isThere(path.join(mirror, 'objects', 'info', 'alternates'))).toBe(true)
    git(checkout, 'remote', 'set-url', 'origin', mirror)
    await commit(checkout, 'local.swift')
    const oid = git(checkout, 'rev-parse', 'HEAD')
    await expect(cleanUp(work)).rejects.toMatchObject({
      found: { path: checkout, reason: 'unpushed' },
    })
    expect(commitAt(checkout)).toBe(oid)
    expect(hasCommit(path.join(checkout, '.git'), oid)).toBe(true)
  })

  it('finds the commit in the mirror even after its tag goes away', async () => {
    const { work, checkout, mirror } = await prepare()
    git(mirror, 'tag', '-d', 'v1')
    git(mirror, 'remote', 'rename', 'origin', 'upstream')
    expect(hasCommit(mirror, git(checkout, 'rev-parse', 'HEAD'))).toBe(true)
    await expect(cleanUp(work)).resolves.toMatchObject({ branchDeleted: true })
  })

  it.skipIf(PLATFORM === 'win32')(
    'keeps a reflog-only commit when a symlink before .. names a different mirror',
    async () => {
      const work = await makeWork(['app'])
      const checkout = clone(work, 'checkout')
      const other = clone(work, 'other/mirror.git', '--mirror')
      const link = path.join(work.inside, 'link')
      await symlink(other, link)
      await commit(checkout, 'local.swift')
      const oid = git(checkout, 'rev-parse', 'HEAD')
      const decoy = path.join(work.inside, 'mirror.git')
      git(work.inside, 'clone', '-q', '--mirror', checkout, decoy)
      git(checkout, 'reset', '-q', '--hard', 'origin/main')
      const origin = `${link}/../mirror.git`
      git(checkout, 'remote', 'set-url', 'origin', origin)
      expect(await realpath(origin)).toBe(other)
      expect(path.resolve(origin)).toBe(decoy)
      expect(hasCommit(other, oid)).toBe(false)
      expect(hasCommit(decoy, oid)).toBe(true)
      await expect(cleanUp(work)).rejects.toMatchObject({
        found: { path: checkout, reason: 'unpushed' },
      })
      expect(hasCommit(path.join(checkout, '.git'), oid)).toBe(true)
    },
  )

  it('keeps a reflog-only commit when the local mirror borrows outside objects', async () => {
    const work = await makeWork(['app'])
    const mirror = clone(work, 'mirror.git', '--mirror', '--shared')
    const checkout = path.join(work.inside, 'checkout')
    git(work.inside, 'clone', '-q', mirror, checkout)
    await commit(checkout, 'local.swift')
    const oid = git(checkout, 'rev-parse', 'HEAD')
    git(checkout, 'reset', '-q', '--hard', 'origin/main')
    expect(git(checkout, 'rev-list', '--all')).not.toContain(oid)
    expect(git(checkout, 'rev-list', '--reflog')).toContain(oid)
    await expect(cleanUp(work)).rejects.toMatchObject({
      found: { path: checkout, reason: 'unpushed' },
    })
    expect(hasCommit(path.join(checkout, '.git'), oid)).toBe(true)
  })

  it.skipIf(PLATFORM === 'win32')(
    'keeps a reflog-only commit when the mirror link leads outside the worktree',
    async () => {
      const work = await makeWork(['app'])
      const checkout = clone(work, 'checkout')
      const outside = path.join(dir, `linked-mirror-${made}.git`)
      git(dir, 'clone', '-q', '--mirror', work.origin, outside)
      const link = path.join(work.inside, 'mirror.git')
      await symlink(outside, link)
      git(checkout, 'remote', 'set-url', 'origin', link)
      await commit(checkout, 'local.swift')
      const oid = git(checkout, 'rev-parse', 'HEAD')
      git(checkout, 'reset', '-q', '--hard', 'origin/main')
      await expect(cleanUp(work)).rejects.toMatchObject({
        found: { path: checkout, reason: 'unpushed' },
      })
      expect(hasCommit(path.join(checkout, '.git'), oid)).toBe(true)
    },
  )

  it('keeps a checkout when its local mirror directory can no longer be read', async () => {
    const work = await makeWork(['app'])
    const mirror = clone(work, 'mirror.git', '--mirror')
    const checkout = path.join(work.inside, 'checkout')
    git(work.inside, 'clone', '-q', mirror, checkout)
    await rename(mirror, mirror + '.moved')
    await expect(cleanUp(work)).rejects.toMatchObject({ found: { reason: 'unknown' } })
    expect(await isThere(checkout)).toBe(true)
  })

  it('does not use a mirror outside the worktree', async () => {
    const { work, checkout } = await prepare()
    const outside = path.join(dir, `outside-${made}.git`)
    git(dir, 'clone', '-q', '--mirror', work.origin, outside)
    git(checkout, 'remote', 'set-url', 'origin', outside)
    await expect(cleanUp(work)).rejects.toMatchObject({
      found: { path: checkout, reason: 'unpushed' },
    })
  })

  it('does not use a mirror named by a remote other than origin', async () => {
    const { work, checkout } = await prepare()
    git(checkout, 'remote', 'rename', 'origin', 'other')
    await expect(cleanUp(work)).rejects.toMatchObject({
      found: { path: checkout, reason: 'unpushed' },
    })
  })
})

describe('remote evidence for submodules', () => {
  async function pinned(manager = worktrees) {
    const work = await makeWork(['app'], manager)
    git(work.at, 'submodule', '--quiet', 'add', work.origin, 'part')
    const part = goOffBranch(path.join(work.at, 'part'), work.origin)
    git(part, 'remote', 'rename', 'origin', 'upstream')
    git(work.at, 'commit', '-qam', 'pin part')
    git(work.at, 'push', '-q', 'origin', 'HEAD:refs/heads/main')
    return { work, part, gitDir: partGitDir(work.at) }
  }

  it('looks up configured branches in the local Git pool', async () => {
    const base = createExec(() => ENV).exec
    const pools: string[] = []
    const exec: Exec = (file, args, options) => {
      if (args.includes('ls-remote') || args.includes('remote')) {
        pools.push(classifyExecPool(file, args))
      }
      return base(file, args, options)
    }
    const { work } = await pinned(createWorktreeGit({ exec, platform: PLATFORM, homeDir: dir }))
    await rm(work.at, { recursive: true })
    await discard(work)
    expect(new Set(pools)).toEqual(new Set(['local']))
  })

  it.each([false, true])('cleans a published upstream pin (later fetch: %s)', async (later) => {
    const { work, part, gitDir } = await pinned()
    if (later) git(part, 'fetch', '-q', '--prune', 'upstream')
    expect(git(part, 'branch', '--remotes', '--contains', 'HEAD')).toBe('')
    await expect(discard(work)).resolves.toMatchObject({ branchDeleted: true })
    expect(await isThere(work.at)).toBe(false)
    expect(await isThere(gitDir)).toBe(false)
  })

  it('checks an upstream pin after another fetch when only the registration remains', async () => {
    const { work, part, gitDir } = await pinned()
    git(part, 'fetch', '-q', '--prune', 'upstream')
    await rm(work.at, { recursive: true })
    await expect(discard(work)).resolves.toMatchObject({ branchDeleted: true })
    expect(await isThere(gitDir)).toBe(false)
  })

  it('checks a submodule without origin against its remote branches', async () => {
    const work = await makeWork(['app'])
    git(work.at, 'submodule', '--quiet', 'add', work.origin, 'part')
    git(path.join(work.at, 'part'), 'remote', 'rename', 'origin', 'upstream')
    await rm(work.at, { recursive: true })
    await expect(discard(work)).resolves.toMatchObject({ branchDeleted: true })
  })

  it.each(['renamed', 'packed tag', 'deleted remote', 'published local commit'])(
    'keeps a linked checkout commit despite a %s',
    async (how) => {
      const work = await makeWork(['app'])
      git(work.at, 'submodule', '--quiet', 'add', work.origin, 'part')
      const part = path.join(work.at, 'part')
      const linked = path.join(work.inside, 'other')
      git(part, 'worktree', 'add', '-q', '--detach', linked, 'HEAD')
      await commit(linked, 'only-here.txt')
      const oid = git(linked, 'rev-parse', 'HEAD')
      const gitDir = partGitDir(work.at)
      git(part, 'checkout', '-q', oid)
      if (how === 'packed tag') {
        git(part, 'tag', 'local', oid)
        git(part, 'pack-refs', '--all')
        const at = (await stat(path.join(gitDir, 'config'))).mtimeMs / 1000 - 1
        await utimes(path.join(gitDir, 'packed-refs'), at, at)
      } else if (how === 'deleted remote') {
        git(part, 'update-ref', 'refs/remotes/gone/main', oid)
      } else {
        git(part, 'remote', 'rename', 'origin', 'upstream')
        git(part, 'fetch', '-q', 'upstream', oid)
        if (how === 'published local commit') {
          git(work.at, 'commit', '-qam', 'pin a local commit')
          git(work.at, 'push', '-q', 'origin', 'HEAD:refs/heads/main')
        }
      }
      expect(hasCommit(work.origin, oid)).toBe(false)
      await rm(work.at, { recursive: true })
      const error = await worktrees.prune(work.project, work.record).catch((e: unknown) => e)
      expect(hasCommit(gitDir, oid)).toBe(true)
      expect(error).toMatchObject({ code: 'conflict' })
    },
  )

  it.each(['ordinary confirmation', 'prune', 'stale fetch', 'credentials', 'insteadOf'])(
    'keeps a commit fetched from a vanished remote during %s',
    async (how) => {
      const work = await makeWork(['app'])
      git(work.at, 'submodule', '--quiet', 'add', work.origin, 'part')
      const part = path.join(work.at, 'part')
      const gitDir = partGitDir(work.at)
      const scratch = path.join(dir, `scratch-${made}`)
      git(dir, 'clone', '-q', work.origin, scratch)
      await commit(scratch, 'only-here.txt')
      const oid = git(scratch, 'rev-parse', 'HEAD')
      git(part, 'remote', 'add', 'scratch', scratch)
      git(part, 'fetch', '-q', 'scratch', oid)
      git(part, 'checkout', '-q', oid)
      if (how === 'stale fetch') {
        git(scratch, 'reset', '--hard', 'HEAD^')
        git(scratch, 'reflog', 'expire', '--expire=now', '--all')
        git(scratch, 'gc', '--prune=now')
        expect(hasCommit(path.join(scratch, '.git'), oid)).toBe(false)
      } else {
        if (how === 'insteadOf') {
          git(part, 'config', `url.${scratch}.insteadOf`, 'alias:')
          git(part, 'remote', 'set-url', 'scratch', 'alias:')
        }
        if (how === 'credentials') {
          git(part, 'remote', 'set-url', 'scratch', 'https://reader@example.invalid/lib.git')
          await writeFile(
            path.join(gitDir, 'FETCH_HEAD'),
            `${oid}\t\t'${oid}' of https://example.invalid/lib\n`,
          )
        }
        await rm(scratch, { recursive: true })
      }
      const manual = how === 'ordinary confirmation'
      if (!manual) await rm(work.at, { recursive: true })
      const removal = manual ? cleanUpHidden(work) : worktrees.prune(work.project, work.record)
      const error = await removal.catch((e: unknown) => e)
      expect(hasCommit(gitDir, oid)).toBe(true)
      expect(error).toMatchObject({ found: { reason: 'unpushed' } })
    },
  )
})

describe('incomplete worktree registrations', () => {
  it('removes only listed entries when another entry has lost its gitdir file', async () => {
    const work = await makeWork(['app'])
    const part = await addPart(work.at, work.origin)
    const oid = git(part, 'rev-parse', 'HEAD')
    const admin = git(work.at, 'rev-parse', '--absolute-git-dir')
    const gitDir = partGitDir(work.at)
    const other = path.join(dir, `stale-${made}`)
    git(work.project, 'worktree', 'add', '-q', '--detach', other, 'main')
    const safe = git(other, 'rev-parse', '--absolute-git-dir')
    await rm(work.at, { recursive: true })
    await rm(other, { recursive: true })
    await rm(path.join(admin, 'gitdir'))
    await worktrees.prune(work.project)
    expect(hasCommit(gitDir, oid)).toBe(true)
    expect(await isThere(safe)).toBe(false)
  })

  it('keeps a deinitialized store even when the remaining refs look clean', async () => {
    const work = await makeWork(['app'])
    git(work.at, 'submodule', '--quiet', 'add', work.origin, 'part')
    git(work.at, 'commit', '-q', '-m', 'add part')
    const gitDir = partGitDir(work.at)
    git(work.at, 'submodule', 'deinit', '-f', 'part')
    await writeFile(path.join(work.at, 'extra'), 'ordinary change')
    await expect(cleanUpHidden(work)).rejects.toMatchObject({ found: { reason: 'unknown' } })
    expect(await isThere(gitDir)).toBe(true)
  })

  it.runIf(PLATFORM === 'darwin')(
    'keeps a deinitialized store with a decomposed accent on disk',
    async () => {
      const work = await makeWork(['app'])
      const name = 'caf\u00e9'
      git(work.at, 'submodule', '--quiet', 'add', work.origin, name)
      git(work.at, 'commit', '-q', '-m', 'add module')
      const modules = path.join(git(work.at, 'rev-parse', '--absolute-git-dir'), 'modules')
      const oid = git(path.join(work.at, name), 'rev-parse', 'HEAD')
      git(work.at, 'submodule', 'deinit', '-f', name)
      const store = path.join(modules, name.normalize('NFD'))
      await rename(path.join(modules, name), path.join(modules, 'temp'))
      await rename(path.join(modules, 'temp'), store)
      await writeFile(path.join(work.at, 'extra'), 'ordinary change')
      await expect(cleanUpHidden(work)).rejects.toMatchObject({ found: { reason: 'unknown' } })
      expect(hasCommit(store, oid)).toBe(true)
    },
  )

  it('keeps the object store after deinit when HEAD is missing', async () => {
    const work = await makeWork(['app'])
    const part = await addPart(work.at, work.origin)
    const oid = git(part, 'rev-parse', 'HEAD')
    const gitDir = partGitDir(work.at)
    git(work.at, 'submodule', 'deinit', '-f', 'part')
    await rm(path.join(gitDir, 'HEAD'))
    await writeFile(path.join(work.at, 'extra'), 'ordinary change')
    await expect(cleanUpHidden(work)).rejects.toMatchObject({ found: { reason: 'unknown' } })
    await writeFile(path.join(gitDir, 'HEAD'), `${oid}\n`)
    expect(hasCommit(gitDir, oid)).toBe(true)
  })

  it.skipIf(PLATFORM === 'win32')(
    'keeps a dangling modules link and the original store',
    async () => {
      const work = await makeWork(['app'])
      const part = await addPart(work.at, work.origin)
      const oid = git(part, 'rev-parse', 'HEAD')
      const modules = path.dirname(partGitDir(work.at))
      await rm(work.at, { recursive: true })
      await rename(modules, `${modules}.backup`)
      await symlink('not-here', modules)
      await expect(worktrees.prune(work.project, work.record)).rejects.toMatchObject({
        found: { reason: 'unknown' },
      })
      expect(hasCommit(path.join(`${modules}.backup`, 'part'), oid)).toBe(true)
    },
  )

  it('keeps objects when a linked HEAD and its log are both gone', async () => {
    const work = await makeWork(['app'])
    git(work.at, 'submodule', '--quiet', 'add', work.origin, 'part')
    const part = path.join(work.at, 'part')
    const linked = path.join(work.inside, 'copy')
    git(part, 'worktree', 'add', '-q', '--detach', linked, 'HEAD')
    await commit(linked, 'only-here.txt')
    const oid = git(linked, 'rev-parse', 'HEAD')
    const admin = git(linked, 'rev-parse', '--absolute-git-dir')
    const gitDir = partGitDir(work.at)
    await rm(work.at, { recursive: true })
    await rm(path.join(admin, 'HEAD'))
    await rm(path.join(admin, 'logs'), { recursive: true })
    await expect(worktrees.prune(work.project, work.record)).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(hasCommit(gitDir, oid)).toBe(true)
  })
})

describe('a missing worktree with a submodule', () => {
  async function missing(names: readonly string[] = ['app'], pushed = false) {
    const work = await makeWork(names)
    const { at, origin } = work
    git(at, 'submodule', '--quiet', 'add', origin, 'part')
    const part = path.join(at, 'part')
    if (!pushed) await commit(part, 'only-here.txt')
    const oid = git(part, 'rev-parse', 'HEAD')
    const gitDir = partGitDir(at)
    await rm(at, { recursive: true })
    return { work, gitDir, oid }
  }

  it.each(REPOSITORIES)('protects its commits before cleaning %s', async (_what, names) => {
    const { work, gitDir, oid } = await missing(names)
    const error = await cleanUp(work).catch((e: unknown) => e)
    expect(hasCommit(gitDir, oid)).toBe(true)
    expect(error).toMatchObject({ code: 'conflict', found: { path: gitDir, reason: 'unpushed' } })
    for (const folder of work.folders.slice(0, -1)) expect(await isThere(folder)).toBe(true)
  })

  it.each(['prune', 'recreate'] as const)('protects its commits during %s', async (action) => {
    const { work, gitDir, oid } = await missing()
    const error = await worktrees[action](work.project, work.record).catch((e: unknown) => e)
    expect(hasCommit(gitDir, oid)).toBe(true)
    expect(error).toMatchObject({ code: 'conflict', found: { path: gitDir, reason: 'unpushed' } })
  })

  it('keeps a local commit reachable only from the submodule reflog', async () => {
    const { work, gitDir, oid } = await missing()
    git(gitDir, '--git-dir=.', '--work-tree=.', 'update-ref', 'HEAD', 'origin/main', oid)
    await expect(cleanUp(work)).rejects.toMatchObject({ found: { reason: 'unpushed' } })
    expect(hasCommit(gitDir, oid)).toBe(true)
  })

  it('protects its commits during repository-wide pruning', async () => {
    const { work, gitDir, oid } = await missing()
    await worktrees.prune(work.project)
    expect(hasCommit(gitDir, oid)).toBe(true)
  })

  it('keeps the entry when its submodule cannot be checked', async () => {
    const { work, gitDir } = await missing()
    await rm(path.join(gitDir, 'HEAD'))
    await expect(cleanUp(work)).rejects.toMatchObject({ found: { reason: 'unknown' } })
    expect(await isThere(path.join(gitDir, 'objects'))).toBe(true)
  })

  it('allows a second confirmation only for the commits reviewed', async () => {
    const { work, gitDir, oid } = await missing()
    const { project, record } = work
    const state = await worktrees.inspect(project, record)
    const remove = (hiddenWork: string) =>
      worktrees.remove(project, record, {
        branch: 'delete',
        confirmed: true,
        checkHiddenWork: true,
        fromClient: true,
        expected: { ...state, hiddenWork },
      })
    const warning = async (token: string) => {
      const error = await remove(token).catch((e: unknown) => e)
      expect(error).toMatchObject({ code: 'conflict', data: { hiddenWork: expect.any(String) } })
      return (error as { data: { hiddenWork: string } }).data.hiddenWork
    }
    const first = await warning('')
    const args = ['--git-dir=.', '--work-tree=.']
    const next = git(gitDir, ...args, 'commit-tree', 'HEAD^{tree}', '-p', oid, '-m', 'new')
    git(gitDir, ...args, 'update-ref', 'HEAD', next)
    const second = await warning(first)
    expect(second).not.toBe(first)
    expect(hasCommit(gitDir, next)).toBe(true)
    await expect(remove(second)).resolves.toMatchObject({ branchDeleted: true })
    expect(await isThere(gitDir)).toBe(false)
  })

  it('drops an entry with only remote commits', async () => {
    const { work, gitDir } = await missing(['app'], true)
    await expect(cleanUp(work)).resolves.toMatchObject({ branchDeleted: true })
    expect(await isThere(gitDir)).toBe(false)
  })
})

describe.each(REPOSITORIES)('confirmed removal of %s', (_name, names) => {
  async function prepare() {
    const work = await makeWork(names)
    const { project: projectPath, record } = work
    const removal = taskWorktreeRemoval(worktrees, {
      worktreeUsers: () => [],
      usersBesideTask: () => [],
      closeUsers: async () => {},
    })
    const target = { projectPath, record, into: [] }
    const state = await removal.inspect(target)
    const remove = (hiddenWork?: string) =>
      removal.remove(
        target,
        'delete',
        inspection(hiddenWork === undefined ? state : { ...state, hiddenWork }, PLATFORM),
      )
    const warning = async (previous = '') => {
      const error = await remove(previous).catch((e: unknown) => e)
      expect(error).toMatchObject({ code: 'conflict', data: { hiddenWork: expect.any(String) } })
      for (const folder of work.folders) expect(await isThere(folder)).toBe(true)
      const { message, data } = error as { message: string; data: { hiddenWork: string } }
      expect(data.hiddenWork).not.toBe(previous)
      return { message, token: data.hiddenWork }
    }
    return { work, remove, warning, state }
  }

  it('explains hidden work on repeated phone and older desktop requests', async () => {
    const { work, remove, warning } = await prepare()
    const folder = clone(work, 'copy')
    await commit(folder, 'new.txt')
    const file = path.join(work.at, 'a.txt')
    git(work.at, 'update-index', '--skip-worktree', 'a.txt')
    await writeFile(file, 'draft')
    for (let attempt = 0; attempt < 2; attempt++) {
      const error = await remove().catch((e: unknown) => e)
      expect(error).toMatchObject({
        code: 'restricted',
        found: { path: work.at, reason: 'uncommitted' },
        data: { reason: expect.stringMatching(/^worktree\./), params: expect.any(Object) },
      })
      expect(error).not.toHaveProperty('data.hiddenWork')
      const { message } = error as Error
      expect(message).toContain(folder)
      expect(message).toContain(file)
      expect(message).toMatch(/uncommitted/i)
      expect(message).toMatch(/unpushed/i)
      expect(message).toMatch(/latest version.*computer|computer.*latest version/i)
      expect(await readFile(file, 'utf8')).toBe('draft')
    }
    const { token } = await warning()
    expect(await remove(token)).toMatchObject({ removed: true })
  })

  it('asks again for the exact unpushed commits in an ignored repository', async () => {
    const { work, remove, warning, state } = await prepare()
    const folder = clone(work, 'copy')
    await commit(folder, 'new.txt')
    const first = await warning()
    expect(first.message).toContain(folder)
    expect(first.message).toMatch(/unpushed|not been pushed/i)
    await commit(folder, 'new.txt', 'edited')
    const next = await warning(first.token)
    await expect(
      work.manager.remove(work.project, work.record, {
        branch: 'delete',
        onlySettled: true,
        expected: { ...state, hiddenWork: next.token },
      }),
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(await remove(next.token)).toMatchObject({ removed: true })
    expect(await isThere(work.record.path)).toBe(false)
  })

  it('checks every hidden file again even when its name and size stay the same', async () => {
    const { work, remove, warning } = await prepare()
    const file = path.join(work.at, 'a.txt')
    git(work.at, 'update-index', '--assume-unchanged', 'a.txt')
    await writeFile(file, 'first')
    const first = await warning()
    expect(first.message).toContain(file)
    git(work.at, 'update-index', '--skip-worktree', 'docs/guide.txt')
    const other = path.join(work.at, 'docs', 'guide.txt')
    await writeFile(other, 'draft')
    const both = await warning(first.token)
    expect(both.message).toContain(file)
    expect(both.message).toContain(other)
    await writeFile(other, 'later')
    const last = await warning(both.token)
    expect(await remove(last.token)).toMatchObject({ removed: true })
    expect(await isThere(work.record.path)).toBe(false)
  })

  it('removes a clean tree on the first confirmation', async () => {
    const { work, remove } = await prepare()
    expect(await remove()).toMatchObject({ removed: true })
    expect(await isThere(work.record.path)).toBe(false)
  })
})

describe.each(REPOSITORIES)('a worktree of %s that nobody asked to remove', (_name, names) => {
  /** Nothing of it is gone, nor of what is beside it, nor its branch in any repository. */
  const expectWhole = async (work: Work) => {
    for (const folder of work.folders) {
      expect(await readFile(path.join(folder, 'a.txt'), 'utf8')).toMatch(/^a\.txt\n/)
      expect(git(folder, 'branch', '--show-current')).toBe(work.record.branch)
    }
  }

  it.each(ONLY_HERE)('stays with %s inside', async (_what, reason, put) => {
    const work = await makeWork(names)
    const folder = await put(work)
    const head = commitAt(folder)
    const found = { path: folder, reason }
    await expect(cleanUp(work)).rejects.toMatchObject({ code: 'conflict', found })
    expect(await isThere(folder)).toBe(true)
    expect(commitAt(folder)).toBe(head)
    await expectWhole(work)
  })

  it.each(ONLY_HERE)(
    'stays with %s inside when only nested work is checked',
    async (_what, reason, put) => {
      const work = await makeWork(names)
      const folder = await put(work)
      const head = commitAt(folder)
      const found = { path: folder, reason }
      await expect(cleanUpHidden(work)).rejects.toMatchObject({ code: 'conflict', found })
      expect(await isThere(folder)).toBe(true)
      expect(commitAt(folder)).toBe(head)
      await expectWhole(work)
    },
  )

  it.each(['--skip-worktree', '--assume-unchanged'])(
    'stays with a change that %s hides',
    async (how) => {
      const work = await makeWork(names)
      await appendFile(path.join(work.at, 'a.txt'), 'only here\n')
      git(work.at, 'update-index', how, 'a.txt')
      const found = { path: work.at, reason: 'uncommitted' }
      await expect(cleanUp(work)).rejects.toMatchObject({ code: 'conflict', found })
      expect(await readFile(path.join(work.at, 'a.txt'), 'utf8')).toBe('a.txt\nonly here\n')
      await expectWhole(work)
    },
  )

  it.skipIf(NO_RIGHTS)('stays with a folder inside that cannot be read', async () => {
    const work = await makeWork(names)
    const folder = path.join(work.inside, 'closed')
    await mkdir(folder)
    await chmod(folder, 0)
    try {
      const found = { path: folder, reason: 'unknown' }
      await expect(cleanUp(work)).rejects.toMatchObject({ code: 'conflict', found })
      await expectWhole(work)
    } finally {
      await chmod(folder, 0o700).catch(() => {})
    }
  })

  it.each(ELSEWHERE_TOO)('goes with %s inside', async (_what, put) => {
    const work = await makeWork(names)
    expect(await isThere(await put(work))).toBe(true)
    expect(await cleanUp(work)).toEqual({ branchDeleted: true })
    expect(await isThere(work.record.path)).toBe(false)
  })

  it.each(ELSEWHERE_TOO)(
    'goes with %s inside when only nested work is checked',
    async (_what, put) => {
      const work = await makeWork(names)
      expect(await isThere(await put(work))).toBe(true)
      expect(await cleanUpHidden(work)).toEqual({ branchDeleted: true })
      expect(await isThere(work.record.path)).toBe(false)
    },
    15_000,
  )

  it('checks nested work independently of the parent worktree state', async () => {
    const work = await makeWork(names)
    const folder = clone(work, 'copy')
    await writeFile(path.join(folder, 'new.txt'), 'only here\n')
    if (!work.record.repositories) {
      await writeFile(path.join(work.at, 'parent-dirty.txt'), 'also present\n')
    }
    const expected = await worktrees.inspect(work.project, work.record)

    await expect(
      worktrees.remove(work.project, work.record, {
        branch: 'keep',
        expected,
        confirmed: true,
        checkHiddenWork: true,
      }),
    ).rejects.toMatchObject({ code: 'conflict', found: { path: folder, reason: 'uncommitted' } })
    expect(await readFile(path.join(folder, 'new.txt'), 'utf8')).toBe('only here\n')
    await expectWhole(work)
  })

  /** The clean-up stops for `found`, and the submodule's repository keeps its commit. */
  const expectCommitStays = async (work: Work, gitDir: string, only: string, found: object) => {
    const removal = cleanUpHidden(work)
    await removal.catch(() => {})
    // Git drops what it has of a worktree some time after its folder is gone.
    git(work.record.repositories?.at(-1)?.repo ?? work.project, 'worktree', 'prune')
    expect(hasCommit(gitDir, only)).toBe(true)
    await expect(removal).rejects.toMatchObject({ code: 'conflict', found })
    for (const folder of work.folders) expect(await isThere(path.join(folder, 'a.txt'))).toBe(true)
  }

  it('keeps an unpushed submodule commit with only the nested-work check', async () => {
    const work = await makeWork(names)
    const part = await addPart(work.at, work.origin)
    // Git removes one with changes of its own by force, and what it has of submodules along.
    await writeFile(path.join(work.at, 'more.txt'), 'more\n')
    const found = { path: part, reason: 'unpushed' }
    await expectCommitStays(work, partGitDir(work.at), git(part, 'rev-parse', 'HEAD'), found)
  })

  it.each(DROP_PART)('keeps such a commit after the submodule was %s', async (_how, drop) => {
    const work = await makeWork(names)
    const part = await addPart(work.at, work.origin)
    const only = git(part, 'rev-parse', 'HEAD')
    const gitDir = partGitDir(work.at)
    await drop(work.at)
    expect(await isThere(path.join(part, '.git'))).toBe(false)
    const found = { path: gitDir, reason: 'unpushed' }
    const more = path.join(work.at, 'more.txt')
    await writeFile(more, 'more\n')
    await expectCommitStays(work, gitDir, only, found)
    await rm(more)
    await expectCommitStays(work, gitDir, only, found)
  })

  it('keeps such a commit in a submodule of a worktree inside', async () => {
    const work = await makeWork(names)
    const nested = path.join(work.inside, 'nested')
    git(work.at, 'worktree', 'add', '-q', '-b', 'nested', nested)
    const part = await addPart(nested, work.origin)
    const found = { path: part, reason: 'unpushed' }
    await expectCommitStays(work, partGitDir(nested), git(part, 'rev-parse', 'HEAD'), found)
  })

  it.each([
    ['came with it', false],
    ['is pushed', true],
  ])('stays when all in its submodule %s, since git refuses', async (_what, moved) => {
    const work = await makeWork(names)
    const part = path.join(work.at, 'part')
    if (moved) {
      await addPart(work.at, work.origin)
      git(part, 'push', '-q', 'origin', 'topic')
    } else {
      git(work.at, 'submodule', '--quiet', 'add', work.origin, 'part')
      git(work.at, 'commit', '-q', '-m', 'add part')
    }
    await expect(cleanUpHidden(work)).rejects.toMatchObject({ code: 'git_error' })
    expect(await isThere(path.join(part, 'a.txt'))).toBe(true)
    expect(git(work.at, 'branch', '--show-current')).toBe(work.record.branch)
  })

  it('keeps a file written during inspection', async () => {
    const { manager, arm } = createLateFileWorktrees()
    const work = await makeWork(names, manager)
    arm(work.at)
    await expect(cleanUpHidden(work)).rejects.toMatchObject({ code: 'git_error' })
    expect(await readFile(path.join(work.at, 'late-arrival.txt'), 'utf8')).toBe('keep me\n')
  })

  it('goes when it is a sparse checkout', async () => {
    const work = await makeWork(names)
    git(work.at, 'sparse-checkout', 'set', '--no-cone', '/*', '!/docs/')
    expect(await isThere(path.join(work.at, 'docs'))).toBe(false)
    expect(await cleanUp(work)).toEqual({ branchDeleted: true })
    expect(await isThere(work.record.path)).toBe(false)
  })

  it.skipIf(names.length > 1)(
    'goes when a sparse checkout has an ordinary uncommitted change',
    async () => {
      const work = await makeWork(names)
      git(work.at, 'sparse-checkout', 'set', '--no-cone', '/*', '!/docs/')
      await appendFile(path.join(work.at, 'a.txt'), 'ordinary change\n')
      expect(await cleanUpHidden(work)).toEqual({ branchDeleted: true })
      expect(await isThere(work.record.path)).toBe(false)
    },
  )

  it.skipIf(names.length > 1)(
    'keeps a sparse checkout when an assume-unchanged file is changed',
    async () => {
      const work = await makeWork(names)
      git(work.at, 'sparse-checkout', 'set', '--no-cone', '/*', '!/docs/')
      await appendFile(path.join(work.at, 'a.txt'), 'hidden change\n')
      git(work.at, 'update-index', '--assume-unchanged', 'a.txt')
      expect(git(work.at, 'ls-files', '-v', 'a.txt')).toBe('h a.txt')
      const expected = await worktrees.inspect(work.project, work.record)
      await expect(
        worktrees.remove(work.project, work.record, {
          branch: 'delete',
          expected,
          checkHiddenWork: true,
        }),
      ).rejects.toMatchObject({ code: 'conflict', found: { path: work.at, reason: 'uncommitted' } })
      expect(await isThere(work.record.path)).toBe(true)
    },
  )

  it.skipIf(PLATFORM === 'win32')('takes a link and leaves what it leads to', async () => {
    const work = await makeWork(names)
    const folder = path.join(dir, `beside-${made}`)
    git(dir, 'clone', '-q', work.origin, folder)
    await commit(folder, 'new.txt')
    await symlink(folder, path.join(work.inside, 'link'))
    expect(await cleanUp(work)).toEqual({ branchDeleted: true })
    expect(await isThere(work.record.path)).toBe(false)
    expect(await isThere(path.join(folder, 'new.txt'))).toBe(true)
  })

  it('goes with all that is in it when the user asks for that', async () => {
    const work = await makeWork(names)
    const folder = clone(work, 'copy')
    await commit(folder, 'new.txt')
    const { project, record } = work
    const expected = await worktrees.inspect(project, record)
    await expect(
      worktrees.remove(project, record, { branch: 'delete', expected }),
    ).rejects.toThrow()
    await worktrees.remove(project, record, { branch: 'delete', expected, confirmed: true })
    expect(await isThere(record.path)).toBe(false)
  })
})

// An agent in a sandbox can write such a repository, while the app that cleans up is in none.
describe('a repository inside whose configuration names a program', () => {
  /** Has git run a program for `a.txt`, whose time no longer matches; tells what that writes. */
  const trap = async (folder: string, gitDir: string): Promise<string> => {
    const ran = path.join(dir, `ran-${made}`)
    git(folder, 'config', 'filter.x.clean', `touch '${ran}'; cat`)
    await writeFile(path.join(gitDir, 'info', 'attributes'), 'a.txt filter=x\n')
    await utimes(path.join(folder, 'a.txt'), 1, 1)
    return ran
  }

  it('is kept without running that', async () => {
    const work = await makeWork(['app'])
    const folder = clone(work, 'copy')
    const ran = await trap(folder, path.join(folder, '.git'))
    const found = { path: folder, reason: 'unknown' }
    await expect(cleanUp(work)).rejects.toMatchObject({ code: 'conflict', found })
    expect(await isThere(ran)).toBe(false)
    git(folder, 'status')
    expect(await isThere(ran)).toBe(true)
  })

  it('is kept without running that for a submodule either', async () => {
    const work = await makeWork(['app'])
    const folder = clone(work, 'copy')
    git(folder, 'submodule', '--quiet', 'add', work.origin, 'part')
    git(folder, 'commit', '-q', '-m', 'add part')
    git(folder, 'push', '-q', 'origin', 'HEAD:refs/heads/with-part')
    const part = path.join(folder, 'part')
    const ran = await trap(part, path.join(folder, '.git', 'modules', 'part'))
    const found = { path: part, reason: 'unknown' }
    await expect(cleanUp(work)).rejects.toMatchObject({ code: 'conflict', found })
    expect(await isThere(ran)).toBe(false)
    git(folder, 'status')
    expect(await isThere(ran)).toBe(true)
  })

  it('is kept when its configuration names a git-lfs extension', async () => {
    const work = await makeWork(['app'])
    const folder = clone(work, 'copy')
    git(folder, 'config', 'lfs.extension.x.clean', 'custom-clean')
    const found = { path: folder, reason: 'unknown' }

    await expect(cleanUp(work)).rejects.toMatchObject({ code: 'conflict', found })
  })

  it('is no reason to keep one when the project itself has it', async () => {
    const work = await makeWork(['app'])
    git(work.project, 'config', 'filter.x.clean', 'cat')
    expect(await cleanUp(work)).toEqual({ branchDeleted: true })
    expect(await isThere(work.record.path)).toBe(false)
  })

  it('is asked for no more than it has', async () => {
    const work = await makeWork(['app'])
    git(work.origin, 'config', 'uploadpack.allowFilter', 'true')
    const from = `file://${work.origin}`
    const folder = path.join(work.inside, 'copy')
    git(work.inside, 'clone', '-q', '--filter=tree:0', '--no-checkout', from, folder)
    const ran = path.join(dir, `ran-${made}`)
    git(folder, 'config', 'remote.origin.uploadpack', `touch '${ran}'; git-upload-pack`)
    const found = { path: folder, reason: 'unknown' }
    await expect(cleanUp(work)).rejects.toMatchObject({ code: 'conflict', found })
    expect(await isThere(ran)).toBe(false)
    git(folder, 'status')
    expect(await isThere(ran)).toBe(true)
  })
})

it('keeps a task folder whole when git would refuse to remove a later part of it', async () => {
  const work = await makeWork(['api', 'web'])
  const { project, record, at, origin } = work
  const repo = record.repositories!.at(-1)!.repo
  git(repo, 'submodule', '--quiet', 'add', origin, 'part')
  git(repo, 'commit', '-q', '-m', 'add part')
  git(at, 'merge', '-q', '--ff-only', 'main')
  git(at, 'submodule', '--quiet', 'update', '--init')
  const expected = await worktrees.inspect(project, record)
  expect(worktreeUnsettled(expected)).toBeNull()
  await expect(
    worktrees.remove(project, record, { branch: 'delete', onlySettled: true, expected }),
  ).rejects.toMatchObject({ code: 'git_error' })
  for (const folder of work.folders) expect(await isThere(path.join(folder, 'a.txt'))).toBe(true)
})

it('takes no fixture that the project keeps for a repository of its own', async () => {
  const work = await makeWork(['app'])
  const { project, record, at, origin } = work
  git(at, 'clone', '-q', '--bare', origin, 'fixture.git')
  // A folder without files is not in a commit, while git wants this one there.
  await writeFile(path.join(at, 'fixture.git', 'refs', 'keep'), '')
  git(at, 'add', '-f', 'fixture.git')
  git(at, 'commit', '-q', '-m', 'add a fixture')
  git(project, 'merge', '-q', '--ff-only', record.branch)
  expect(await cleanUp(work)).toEqual({ branchDeleted: true })
  expect(await isThere(record.path)).toBe(false)
})

describe('linked worktrees of a submodule', () => {
  async function prepare() {
    const work = await makeWork(['app'])
    git(work.at, 'submodule', '--quiet', 'add', work.origin, 'part')
    const part = path.join(work.at, 'part')
    const linked = path.join(work.inside, 'linked')
    git(part, 'worktree', 'add', '-q', '--detach', linked, 'HEAD')
    const admin = git(linked, 'rev-parse', '--absolute-git-dir')
    return { work, part, linked, admin, gitDir: partGitDir(work.at) }
  }

  it('keeps a submodule with an ignored local file during AutoFix cleanup', async () => {
    const { work, part, gitDir } = await prepare()
    git(work.at, 'commit', '-q', '-m', 'add part')
    git(work.at, 'push', '-q', 'origin', 'HEAD:refs/heads/main')
    await appendFile(path.join(gitDir, 'info', 'exclude'), '\n.env\n')
    const file = path.join(part, '.env')
    await writeFile(file, 'only here')
    await expect(
      worktrees.remove(work.project, work.record, {
        branch: 'discard',
        expected: await worktrees.inspect(work.project, work.record),
        checkHiddenWork: true,
      }),
    ).rejects.toMatchObject({ found: { reason: 'uncommitted' } })
    expect(await readFile(file, 'utf8')).toBe('only here')
  })

  it('allows AutoFix cleanup only when the parent and the linked checkout are clean', async () => {
    const { work, gitDir } = await prepare()
    const { project, record, at } = work
    const remove = async () =>
      worktrees.remove(project, record, {
        branch: 'discard',
        expected: await worktrees.inspect(project, record),
        checkHiddenWork: true,
      })
    await expect(remove()).rejects.toMatchObject({ code: 'conflict' })
    expect(await isThere(at)).toBe(true)
    git(at, 'commit', '-q', '-m', 'add part')
    git(at, 'push', '-q', 'origin', 'HEAD:refs/heads/main')
    await expect(remove()).resolves.toMatchObject({ branchDeleted: true })
    expect(await isThere(at)).toBe(false)
    expect(await isThere(gitDir)).toBe(false)
  })

  it.each(['HEAD', 'reflog', 'stash'])('keeps a local commit in the linked %s', async (where) => {
    const { work, linked, gitDir } = await prepare()
    if (where === 'stash') {
      await appendFile(path.join(linked, 'a.txt'), 'only here\n')
      git(linked, 'stash', '-q')
    } else {
      await commit(linked, 'only-here.txt')
    }
    const oid = git(linked, 'rev-parse', where === 'stash' ? 'refs/stash' : 'HEAD')
    if (where === 'reflog') git(linked, 'reset', '-q', '--hard', 'origin/main')
    expect(git(linked, 'status', '--porcelain')).toBe('')
    await expect(cleanUpHidden(work)).rejects.toMatchObject({ found: { reason: 'unpushed' } })
    expect(hasCommit(gitDir, oid)).toBe(true)
  })

  it('checks dirty files even in a second linked checkout', async () => {
    const { work, part } = await prepare()
    const other = path.join(work.inside, 'second')
    git(part, 'worktree', 'add', '-q', '--detach', other, 'HEAD')
    const file = path.join(other, 'a.txt')
    await writeFile(file, 'only here')
    await expect(cleanUpHidden(work)).rejects.toMatchObject({
      found: { path: other, reason: 'uncommitted' },
    })
    expect(await readFile(file, 'utf8')).toBe('only here')
  })

  it('does not break a checkout outside the folder being removed', async () => {
    const { work, part } = await prepare()
    const outside = path.join(dir, `outside-${made}`)
    git(part, 'worktree', 'add', '-q', '--detach', outside, 'HEAD')
    const oid = git(outside, 'rev-parse', 'HEAD')
    await writeFile(path.join(outside, 'a.txt'), 'in use')
    await expect(cleanUpHidden(work)).rejects.toMatchObject({ code: 'conflict' })
    expect(commitAt(outside)).toBe(oid)
  })

  it.each([false, true])('keeps a paused rebase autostash (folder gone: %s)', async (gone) => {
    const { work, linked, admin, gitDir } = await prepare()
    await writeFile(path.join(linked, 'a.txt'), 'only here')
    const editor = `f() { printf 'break\\n' > "$1"; }; f`
    git(linked, '-c', `sequence.editor=${editor}`, 'rebase', '-i', '--autostash', 'HEAD^')
    expect(git(linked, 'status', '--porcelain')).toBe('')
    const file = path.join(admin, 'rebase-merge', 'autostash')
    const oid = (await readFile(file, 'utf8')).trim()
    expect(git(linked, 'show', `${oid}:a.txt`)).toBe('only here')
    if (gone) await rm(work.at, { recursive: true })
    const removal = gone ? worktrees.prune(work.project, work.record) : cleanUpHidden(work)
    await expect(removal).rejects.toMatchObject({ code: 'conflict' })
    expect(hasCommit(gitDir, oid)).toBe(true)
    expect((await readFile(file, 'utf8')).trim()).toBe(oid)
  })

  it.each([
    'MERGE_HEAD',
    'MERGE_AUTOSTASH',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'BISECT_START',
    'sequencer',
    'rebase-apply',
  ])('keeps a clean checkout with pending %s', async (marker) => {
    const { work, linked, admin } = await prepare()
    const file = path.join(admin, marker)
    if (marker === 'sequencer' || marker === 'rebase-apply') await mkdir(file)
    else await writeFile(file, `${git(linked, 'rev-parse', 'HEAD')}\n`)
    expect(git(linked, 'status', '--porcelain')).toBe('')
    await expect(cleanUpHidden(work)).rejects.toMatchObject({ code: 'conflict' })
    expect(await isThere(file)).toBe(true)
  })

  it('keeps a checkout whose HEAD log is unreadable', async () => {
    const { work, admin } = await prepare()
    const log = path.join(admin, 'logs', 'HEAD')
    await writeFile(log, 'not a reflog\n')
    await expect(cleanUpHidden(work)).rejects.toMatchObject({ found: { reason: 'unknown' } })
    expect(await isThere(log)).toBe(true)
  })
})

describe('local file retention', () => {
  async function setup(
    names = ['app'],
    intercept?: (args: readonly string[], cwd: string) => string | void | Promise<void>,
  ) {
    const data = await mkdtemp(path.join(dir, 'data-'))
    const files = path.join(data, 'worktree-files')
    const run = createExec(() => ENV).exec
    let now = Date.now()
    const logs: string[] = []
    const log = (_level: string, message: string) => logs.push(message)
    const trees = createWorktreeGit({
      userDataPath: data,
      platform: PLATFORM,
      homeDir: dir,
      now: () => now,
      log,
      exec: async (file, args, opts) => {
        const note = await intercept?.(args, opts.cwd!)
        const result = await run(file, args, opts)
        return note ? { ...result, stderr: result.stderr + note } : result
      },
    })
    const manager = new WorktreeManager({
      git: trees,
      platform: PLATFORM,
      log,
      settings: () => DEFAULT_WORKTREE_SETTINGS,
      root: () => null,
      env: async () => ENV,
    })
    const { project, record, folders, at } = await makeWork(names, trees)
    for (const repo of record.repositories?.map((part) => part.repo) ?? [project]) {
      await appendFile(
        path.join(repo, '.git/info/exclude'),
        '\n.env*\nnode_modules/\ndist/\n.DS_Store\n',
      )
    }
    const remove = async () =>
      manager.remove(project, record, {
        branch: 'keep',
        onlySettled: true,
        expected: await manager.inspect(project, record),
      })
    return {
      manager,
      project,
      record,
      folders,
      at,
      files,
      logs,
      remove,
      advance: (days: number) => {
        now += days * 86400000
      },
    }
  }

  it('does not remove a manual replacement with the same path and branch', async () => {
    const { project, record, at, remove } = await setup()
    git(project, 'worktree', 'remove', at)
    git(project, 'worktree', 'add', '-q', at, record.branch)
    await expect(remove()).rejects.toMatchObject({ code: 'conflict' })
    expect(await isThere(path.join(at, 'a.txt'))).toBe(true)
    expect(git(at, 'branch', '--show-current')).toBe(record.branch)
  })

  it.skipIf(NO_RIGHTS)('names an unreadable file in an ignored folder and keeps it', async () => {
    const { manager, project, record, at } = await setup()
    const file = path.join(at, '.inside', 'private')
    await writeFile(file, 'local', { mode: 0 })
    const removal = taskWorktreeRemoval(manager, {
      worktreeUsers: () => [],
      usersBesideTask: () => [],
      closeUsers: async () => {},
    })
    expect(
      await removal.remove({ projectPath: project, record, into: [] }, 'delete'),
    ).toMatchObject({
      removed: false,
      kept: [{ message: expect.stringContaining(file) }],
    })
    await chmod(file, 0o600)
    expect(await readFile(file, 'utf8')).toBe('local')
  })

  it('keeps a whole ignored folder in a legacy checkout until the project has a copy', async () => {
    const { manager, project, record, at } = await setup()
    delete record.localFilesId
    git(project, 'worktree', 'remove', at)
    git(project, 'worktree', 'add', '-q', at, record.branch)
    await mkdir(path.join(at, '.inside'))
    const file = path.join(at, '.inside', '.env')
    await writeFile(file, 'local')
    const removal = taskWorktreeRemoval(manager, {
      worktreeUsers: () => [],
      usersBesideTask: () => [],
      closeUsers: async () => {},
    })
    const target = { projectPath: project, record, into: [] }
    expect(await removal.remove(target, 'delete')).toMatchObject({
      removed: false,
      kept: [{ message: expect.stringContaining('.env') }],
    })
    expect(await readFile(file, 'utf8')).toBe('local')
    await mkdir(path.join(project, '.inside'))
    await writeFile(path.join(project, '.inside', '.env'), 'local')
    expect(await removal.remove(target, 'delete')).toMatchObject({ removed: true })
  })

  it('keeps a unique ignored draft in a completed task without a restore target', async () => {
    const { manager, project, record, at } = await setup()
    const file = path.join(at, '.env')
    await writeFile(file, 'local')
    const removal = taskWorktreeRemoval(manager, {
      worktreeUsers: () => [],
      usersBesideTask: () => [],
      closeUsers: async () => {},
    })
    const target = { projectPath: project, record, into: [] }
    expect(await removal.remove(target, 'delete')).toMatchObject({ removed: false })
    expect(await readFile(file, 'utf8')).toBe('local')
    await writeFile(path.join(project, '.env'), 'local')
    expect(await removal.remove(target, 'delete')).toMatchObject({ removed: true })
    expect(await readFile(path.join(project, '.env'), 'utf8')).toBe('local')
  })

  it('restores only the repository actually recreated after interrupted cleanup', async () => {
    let first = ''
    const { manager, project, record, folders, files, logs, remove } = await setup(
      ['api', 'web'],
      async (args, cwd) => {
        if (args.includes('worktree') && args.includes('remove')) first = args.at(-1)!
        if (first && args.includes('--ignored=matching') && cwd !== first) {
          expect(await isThere(first)).toBe(false)
          await writeFile(path.join(cwd, '.env'), 'newer')
        }
      },
    )
    for (const folder of folders) await writeFile(path.join(folder, '.env'), 'before')
    await expect(remove()).rejects.toMatchObject({ code: 'conflict' })
    expect(folders).toContain(first)
    const other = folders.find((folder) => folder !== first)!
    expect(await isThere(first)).toBe(false)
    expect(await readFile(path.join(other, '.env'), 'utf8')).toBe('newer')
    const [id] = await readdir(files)
    await manager.recreate(project, record)
    expect(await readFile(path.join(first, '.env'), 'utf8')).toBe('before')
    expect(await readFile(path.join(other, '.env'), 'utf8')).toBe('newer')
    expect(await readdir(files)).toEqual([id])
    expect(logs.at(-1)).toMatch(/1 local file/)
    expect(logs.join(' ')).not.toMatch(/\.env|newer|before/)
  })

  it('leaves another checkout at the same path untouched until its contents match', async () => {
    const { manager, project, record, at, files, remove } = await setup()
    const file = path.join(at, '.env')
    await writeFile(file, 'before')
    await remove()
    git(project, 'worktree', 'add', '-q', '-b', 'other', at, 'main')
    await writeFile(file, 'newer')
    await manager.recreate(project, record)
    expect(await readFile(file, 'utf8')).toBe('newer')
    expect(await readdir(files)).toHaveLength(1)
    await rm(file)
    await manager.recreate(project, record)
    expect(await isThere(file)).toBe(false)
    expect(await readdir(files)).toHaveLength(1)
    await writeFile(file, 'before')
    await manager.recreate(project, record)
    expect(await readdir(files)).toEqual([])
  })

  it.each([
    ['warning: optional setting ignored\nhint: git version 2.48\n', true],
    ["warning: unable to access '/etc/gitconfig': Permission denied\n", true],
    ["warning: could not open directory 'private/': Permission denied\n", false],
    ["warning: unable to access '.gitignore': Permission denied\n", false],
    ['fatal: incomplete list\n', false],
  ] as const)('checks the ignored list despite %s', async (diagnostic, complete) => {
    const { at, remove, files } = await setup(['app'], (args) => {
      if (args.includes('--ignored=matching') || args.includes('--show-toplevel')) return diagnostic
    })
    await writeFile(path.join(at, '.env'), 'draft')
    if (complete) {
      await remove()
      expect(await isThere(at)).toBe(false)
      expect(await readdir(files)).toHaveLength(1)
    } else {
      await expect(remove()).rejects.toMatchObject({ code: 'conflict' })
      expect(await readFile(path.join(at, '.env'), 'utf8')).toBe('draft')
    }
  })

  it('keeps a same-size draft with different contents', async () => {
    const { manager, project, record, at, remove } = await setup()
    await writeFile(path.join(project, '.env'), 'alpha')
    await writeFile(path.join(at, '.env'), 'bravo')
    await remove()
    await manager.recreate(project, record)
    expect(await readFile(path.join(at, '.env'), 'utf8')).toBe('bravo')
  })

  it.each(['absent', 'different size', 'total'])(
    'stops before reading the first over-limit file or inspecting later files (%s)',
    async (reason) => {
      const { project, at, remove } = await setup()
      const limit = 5 * 1024 * 1024
      const over = path.join(at, '.env.over')
      const later = path.join(at, '.env.zzz')
      if (reason === 'total') {
        for (let i = 0; i < 10; i++)
          await writeFile(path.join(at, '.env.' + i), Buffer.alloc(limit))
      }
      if (reason === 'different size') await writeFile(path.join(project, '.env.over'), 'short')
      await writeFile(over, Buffer.alloc(reason === 'total' ? 1 : limit + 1))
      await writeFile(later, 'later')
      vi.mocked(open).mockClear()
      vi.mocked(lstat).mockClear()
      await expect(remove()).rejects.toMatchObject({ code: 'conflict' })
      expect(vi.mocked(open).mock.calls.filter(([name]) => name === over)).toHaveLength(0)
      expect(vi.mocked(lstat).mock.calls.filter(([name]) => name === later)).toHaveLength(0)
    },
  )

  it('restores a private draft over the project copy when reopening the branch', async () => {
    const { project, record, at, manager, remove, files, logs } = await setup()
    const file = path.join(at, '.env.local')
    await writeFile(path.join(project, '.env.local'), 'project')
    await writeFile(path.join(project, '.worktreeinclude'), '.env.local\n')
    await writeFile(file, 'draft')
    await chmod(file, 0o640)
    await remove()
    expect(await isThere(at)).toBe(false)
    const entries = await readdir(files)
    expect(entries).toHaveLength(1)
    if (PLATFORM !== 'win32')
      expect((await stat(path.join(files, entries[0]!))).mode & 0o777).toBe(0o700)
    expect(logs.join(' ')).not.toMatch(/\.env|draft/)
    await manager.recreate(project, record)
    expect(await readFile(file, 'utf8')).toBe('draft')
    if (PLATFORM !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o640)
    expect(await readdir(files)).toEqual([])
  })

  it('skips identical files, ignored directories, system files and links', async () => {
    const { project, at, files, remove } = await setup()
    for (const base of [project, at]) await writeFile(path.join(base, '.env'), 'same')
    for (const name of [
      'node_modules',
      'dist',
      'build',
      'target',
      '.gradle',
      'DerivedData',
      '.venv',
    ]) {
      await appendFile(path.join(project, '.git/info/exclude'), name + '/\n')
      await mkdir(path.join(at, name))
      await writeFile(path.join(at, name, 'output'), 'generated')
    }
    await writeFile(path.join(at, '.DS_Store'), 'system')
    if (PLATFORM !== 'win32') await symlink(path.join(project, '.env'), path.join(at, '.env.link'))
    await remove()
    expect(await isThere(at)).toBe(false)
    expect(await isThere(files)).toBe(false)
  })

  it.each(['oversize', 'total', 'copy', 'list', 'compare', 'changed'])(
    'keeps the tree on %s',
    async (reason) => {
      let scans = 0
      const { at, files, remove } = await setup(['app'], async (args, cwd) => {
        if (!args.includes('--ignored=matching')) return
        if (reason === 'list') throw new Error('cannot list')
        if (reason === 'changed' && ++scans === 2) await writeFile(path.join(cwd, '.env'), 'later')
      })
      const file = path.join(at, '.env')
      await writeFile(file, reason === 'oversize' ? Buffer.alloc(5 * 1024 * 1024 + 1) : 'first')
      if (reason === 'total') {
        for (let i = 0; i < 10; i++) await writeFile(file + i, Buffer.alloc(5 * 1024 * 1024))
      }
      if (reason === 'copy') await writeFile(files, 'occupied')
      if (reason === 'compare')
        await mkdir(path.join(git(at, 'rev-parse', '--git-common-dir'), '..', '.env'))
      await expect(remove()).rejects.toMatchObject({ code: 'conflict' })
      expect(await isThere(file)).toBe(true)
      if (reason === 'changed') expect(await readFile(file, 'utf8')).toBe('later')
    },
  )

  it('retains the latest edit on retry without copying an unchanged file again', async () => {
    let scans = 0
    const { at, project, record, manager, files, remove } = await setup(
      ['app'],
      async (args, cwd) => {
        if (args.includes('--ignored=matching') && ++scans === 2)
          await writeFile(path.join(cwd, '.env'), 'later')
      },
    )
    const file = path.join(at, '.env')
    await writeFile(file, 'first')
    await expect(remove()).rejects.toMatchObject({ code: 'conflict' })
    await expect(
      manager.remove(project, record, {
        expected: await manager.inspect(project, record),
        branch: 'keep',
        onlySettled: true,
        stillWanted: () => false,
      }),
    ).rejects.toMatchObject({ code: 'conflict' })
    const before = await readdir(files)
    await remove()
    expect(await readdir(files)).toEqual(before)
    await manager.recreate(project, record)
    expect(await readFile(file, 'utf8')).toBe('later')
  })

  it('uses missing ignore rules from the index after a partial removal', async () => {
    const { at, project, record, manager } = await setup()
    await commit(at, '.gitignore', '.inside/\nprivate.txt\n')
    git(project, 'merge', '--ff-only', record.branch)
    git(project, 'worktree', 'remove', at)
    await mkdir(at)
    await writeFile(path.join(at, 'private.txt'), 'draft')
    const expected = await manager.inspect(project, record)
    expect(expected).toMatchObject({ unlisted: true, uncommitted: 0 })
    await manager.remove(project, record, {
      expected,
      branch: 'keep',
      onlySettled: true,
      finishLeftover: true,
    })
    await manager.recreate(project, record)
    expect(await readFile(path.join(at, 'private.txt'), 'utf8')).toBe('draft')
  })

  it('keeps a damaged snapshot even after expiry', async () => {
    const { manager, files, remove, at, advance } = await setup()
    await writeFile(path.join(at, '.env'), 'draft')
    await remove()
    const [id] = await readdir(files)
    await writeFile(path.join(files, id!, 'index.json'), '{')
    advance(31)
    await manager.sweepSaved([])
    expect(await readdir(files)).toEqual([id])
  })

  it('keeps the backup until restoration succeeds in the right checkout', async () => {
    const { project, record, at, manager, remove, files } = await setup()
    await writeFile(path.join(at, '.env'), 'draft')
    await remove()
    const fresh = await manager.create(project, { text: 'new', base: 'main' })
    await manager.restoreLocalFiles(
      project,
      { ...record, localFilesId: fresh.localFilesId! },
      fresh,
    )
    const dest = path.join(fresh.path, '.env')
    expect(await isThere(dest)).toBe(false)
    await mkdir(dest)
    await expect(manager.restoreLocalFiles(project, record, fresh)).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(await readdir(files)).toHaveLength(1)
    await rm(dest, { recursive: true })
    await manager.restoreLocalFiles(project, record, fresh)
    expect(await readFile(dest, 'utf8')).toBe('draft')
    expect(await readdir(files)).toEqual([])
  })

  it('restores each repository to the right place in a fresh task', async () => {
    const { manager, project, record, folders, remove, files } = await setup(['api', 'web'])
    for (const folder of folders) await writeFile(path.join(folder, '.env'), folder)
    await remove()
    const fresh = await manager.create(project, {
      text: 'fresh',
      base: 'main',
      repositories: record.repositories!.map((part) => part.repo),
    })
    await manager.restoreLocalFiles(project, record, fresh)
    for (const part of fresh.repositories!) {
      expect(await readFile(path.join(part.path, '.env'), 'utf8')).toBe(
        record.repositories!.find((old) => old.repo === part.repo)!.path,
      )
    }
    expect(await readdir(files)).toEqual([])
  })

  it('expires only readable backups of absent worktrees after thirty days', async () => {
    const { manager, remove, files, at, advance } = await setup()
    await writeFile(path.join(at, '.env'), 'private')
    await remove()
    advance(29)
    await manager.sweepSaved([])
    expect(await readdir(files)).toHaveLength(1)
    await mkdir(at)
    advance(2)
    await manager.sweepSaved([])
    expect(await readdir(files)).toHaveLength(1)
    await rm(at, { recursive: true })
    await manager.sweepSaved([])
    expect(await readdir(files)).toEqual([])
  })

  it('requires a fresh manual confirmation and never retains the files', async () => {
    const { manager, project, record, at, files } = await setup()
    const file = path.join(at, '.env.local')
    await writeFile(file, 'first')
    const state = await manager.inspect(project, record)
    const remove = (hiddenWork: string) =>
      manager.remove(project, record, {
        branch: 'delete',
        confirmed: true,
        fromClient: true,
        checkHiddenWork: true,
        expected: { ...state, hiddenWork },
      })
    const warn = async (token: string) => {
      const error = await remove(token).catch((e: unknown) => e)
      expect(error).toMatchObject({
        message: expect.stringContaining('.env.local'),
        data: { hiddenWork: expect.any(String) },
      })
      return (error as { data: { hiddenWork: string } }).data.hiddenWork
    }
    const first = await warn('')
    await writeFile(file, 'later')
    const second = await warn(first)
    expect(second).not.toBe(first)
    await remove(second)
    expect(await isThere(at)).toBe(false)
    expect(await isThere(files)).toBe(false)
  })
})

describe('removal rechecks', { timeout: 30000 }, () => {
  async function sample(busy?: (folder: string, project: string) => Promise<void>) {
    const run = createExec(() => ENV).exec
    let attempted = false
    const manager = createWorktreeGit({
      platform: PLATFORM,
      homeDir: dir,
      removeRetryDelaysMs: [1],
      exec: async (file, args, options) => {
        if (busy && !attempted && args.includes('worktree') && args.includes('remove')) {
          attempted = true
          await busy(args.at(-1)!, options.cwd!)
          return { stdout: '', stderr: 'Resource busy', code: 1, failure: null, message: '' }
        }
        return run(file, args, options)
      },
    })
    const work = await makeWork(['app'], manager)
    const { at, project, record } = work
    await commit(at, '.gitignore', '.inside/\nbuild/\nnode_modules/\n')
    git(project, 'merge', '--ff-only', record.branch)
    await mkdir(path.join(at, 'build'))
    const remove = async (confirmed = true, hiddenWork = '') =>
      manager.remove(project, record, {
        branch: 'delete',
        task: true,
        checkHiddenWork: true,
        ...(confirmed ? ({ confirmed: true, fromClient: true } as const) : {}),
        expected: { ...(await manager.inspect(project, record)), hiddenWork },
      })
    return { ...work, remove }
  }

  async function unregister(at: string, project: string) {
    await rm(path.join(at, '.git'))
    git(project, 'worktree', 'prune', '--expire', 'now')
    expect(git(project, 'worktree', 'list')).not.toContain(at)
  }

  async function addNotes(at: string) {
    const notes = path.join(at, 'build', 'notes')
    await mkdir(notes, { recursive: true })
    git(notes, 'init', '-q', '-b', 'main')
    await commit(notes, 'private', 'local')
    return git(notes, 'rev-parse', 'HEAD')
  }

  async function verifyNotes(at: string, head: string) {
    const notes = path.join(at, 'build', 'notes')
    expect(git(notes, 'show', head + ':private')).toBe('local')
    expect(await readFile(path.join(notes, 'private'), 'utf8')).toBe('local')
  }

  for (const confirmed of [true, false]) {
    it.each(['retry', 'unregistered'])(
      'protects late nested commits on %s (confirmed=' + confirmed + ')',
      async (how) => {
        let head = ''
        const { at, remove } = await sample(async (folder, repo) => {
          if (how === 'unregistered') await unregister(folder, repo)
          head = await addNotes(folder)
        })
        await expect(remove(confirmed)).rejects.toMatchObject({ code: 'conflict' })
        await verifyNotes(at, head)
      },
    )

    it.skipIf(PLATFORM === 'win32')(
      'rejects a new checkout link (confirmed=' + confirmed + ')',
      async () => {
        let moved = ''
        const { remove } = await sample(async (folder) => {
          moved = folder + '-moved'
          await rename(folder, moved)
          await symlink(moved, folder)
        })
        await expect(remove(confirmed)).rejects.toMatchObject({ code: 'conflict' })
        expect(await readFile(path.join(moved, 'a.txt'), 'utf8')).toBe('a.txt\n')
      },
    )
  }

  it('refuses a replacement registration at the same path after a busy error', async () => {
    const { remove, at } = await sample(async (folder) => {
      const registration = git(folder, 'rev-parse', '--absolute-git-dir')
      await rename(registration, registration + '-original')
      await cp(registration + '-original', registration, { recursive: true })
      await rm(registration + '-original', { recursive: true })
    })
    await expect(remove()).rejects.toMatchObject({ code: 'conflict' })
    expect(await readFile(path.join(at, 'a.txt'), 'utf8')).toBe('a.txt\n')
  })

  it('keeps a late stash even after confirmation of the original nested work', async () => {
    let stash = ''
    const { at, remove } = await sample(async (folder) => {
      const notes = path.join(folder, 'build', 'notes')
      await writeFile(path.join(notes, 'private'), 'stashed')
      git(notes, 'stash', 'push')
      stash = git(notes, 'rev-parse', 'refs/stash')
    })
    const head = await addNotes(at)
    const warning = await remove().catch((error) => error)
    expect(warning.data.hiddenWork).toBeTruthy()
    await expect(remove(true, warning.data.hiddenWork)).rejects.toMatchObject({ code: 'conflict' })
    expect(git(path.join(at, 'build', 'notes'), 'show', stash + ':private')).toBe('stashed')
    await verifyNotes(at, head)
  })

  it('checks a checkout unregistered between inspection and the first removal', async () => {
    const { at, project, record } = await sample()
    const run = createExec(() => ENV).exec
    let armed = false
    let head = ''
    const manager = createWorktreeGit({
      platform: PLATFORM,
      homeDir: dir,
      exec: async (file, args, options) => {
        const result = await run(file, args, options)
        if (armed && !head && args.includes('worktree') && args.includes('list')) {
          await unregister(at, project)
          head = await addNotes(at)
        }
        return result
      },
    })
    const expected = await manager.inspect(project, record)
    await expect(
      manager.remove(project, record, {
        expected,
        branch: 'delete',
        task: true,
        checkHiddenWork: true,
        stillWanted: () => {
          armed = true
          return true
        },
      }),
    ).rejects.toMatchObject({ code: 'conflict' })
    await verifyNotes(at, head)
  })

  it('protects late nested commits on recursive retry', async () => {
    const { at, project, remove } = await sample()
    await unregister(at, project)
    let head = ''
    busyRemoval = {
      at,
      run: async () => {
        head = await addNotes(at)
      },
    }
    await expect(remove()).rejects.toMatchObject({ code: 'conflict' })
    await verifyNotes(at, head)
  })

  it.skipIf(PLATFORM === 'win32').each(['parent', 'target'])(
    'stops before traversing a replacement %s link on recursive retry',
    async (kind) => {
      const { at, project, remove } = await sample()
      await unregister(at, project)
      const swap = kind === 'parent' ? path.dirname(at) : at
      const outside = swap + '-outside'
      const build = path.join(outside, path.relative(swap, at), 'build')
      await mkdir(build, { recursive: true })
      await writeFile(path.join(build, 'target'), 'external')
      await symlink('target', path.join(build, 'link'))
      busyRemoval = {
        at,
        run: async () => {
          await rename(swap, swap + '-original')
          await symlink(outside, swap)
        },
      }
      await expect(remove()).rejects.toMatchObject({ code: 'conflict' })
      expect(await readFile(path.join(build, 'target'), 'utf8')).toBe('external')
      expect(await readlink(path.join(build, 'link'))).toBe('target')
    },
  )

  it('checks drafts after collecting links and before removing any', async () => {
    const { at, project, remove } = await sample()
    await unregister(at, project)
    const slow = path.join(at, 'build', 'slow')
    await mkdir(slow)
    const file = path.join(at, 'draft')
    await writeFile(file, 'first')
    const link = path.join(at, 'build', 'link')
    if (PLATFORM !== 'win32') await symlink('../draft', link)
    duringWalk = { at: slow, visits: 0, run: () => writeFile(file, 'later') }
    await expect(remove()).rejects.toMatchObject({ code: 'conflict' })
    expect(await readFile(file, 'utf8')).toBe('later')
    if (PLATFORM !== 'win32') expect(await readlink(link)).toBe('../draft')
  })

  it.each(['.env', '.env.local'])(
    'protects %s inside a collapsed ignored build folder',
    async (name) => {
      const { at, remove } = await sample()
      const file = path.join(at, 'build', name)
      await writeFile(file, 'first')
      expect(git(at, 'status', '--porcelain', '--ignored=matching')).toContain('!! build/')
      await expect(remove(false)).rejects.toMatchObject({ code: 'conflict' })
      const warning = await remove().catch((error) => error)
      expect(warning.data.hiddenWork).toBeTruthy()
      expect(await readFile(file, 'utf8')).toBe('first')
      await writeFile(file, 'later')
      const again = await remove(true, warning.data.hiddenWork).catch((error) => error)
      expect(again.data.hiddenWork).not.toBe(warning.data.hiddenWork)
      expect(await readFile(file, 'utf8')).toBe('later')
      await remove(true, again.data.hiddenWork)
      expect(await isThere(at)).toBe(false)
    },
  )

  it('rejects a recreated directory on a partial Git removal', async () => {
    const { at, remove } = await sample(async (folder, project) => {
      await unregister(folder, project)
      await rename(folder, folder + '-old')
      await mkdir(path.join(folder, 'build'), { recursive: true })
      await writeFile(path.join(folder, 'build', 'output'), 'new')
    })
    await expect(remove()).rejects.toMatchObject({ code: 'conflict' })
    expect(await readFile(path.join(at, 'build', 'output'), 'utf8')).toBe('new')
  })

  it('checks the identity of the next repository after removing the first', async () => {
    const run = createExec(() => ENV).exec
    let next = ''
    const manager = createWorktreeGit({
      platform: PLATFORM,
      homeDir: dir,
      exec: async (file, args, options) => {
        const result = await run(file, args, options)
        if (!next && args.includes('worktree') && args.includes('remove')) {
          next = work.folders.find((folder) => folder !== args.at(-1))!
          await rename(next, next + '-old')
          await cp(next + '-old', next, { recursive: true })
        }
        return result
      },
    })
    const work = await makeWork(['api', 'web'], manager)
    await expect(cleanUpHidden(work)).rejects.toMatchObject({ code: 'conflict' })
    expect(await readFile(path.join(next, 'a.txt'), 'utf8')).toBe('a.txt\n')
  })

  it('allows a retry with the same confirmed hidden work', async () => {
    const { remove, at } = await sample(async () => {})
    await addNotes(at)
    const warning = await remove().catch((error) => error)
    expect(warning.data.hiddenWork).toBeTruthy()
    await remove(true, warning.data.hiddenWork)
    expect(await isThere(at)).toBe(false)
  })

  it('allows generated output and dependency env files', async () => {
    const { at, remove } = await sample()
    await writeFile(path.join(at, 'build', 'output'), 'output')
    await mkdir(path.join(at, 'node_modules', 'build'), { recursive: true })
    await writeFile(path.join(at, 'node_modules', 'build', '.env'), 'dependency')
    await remove(false)
    expect(await isThere(at)).toBe(false)
  })
})
