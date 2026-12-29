// What goes with a worktree's folder that `git status` there does not show: changes git was told to
// pass over, and repositories in folders it ignores. Every folder is opened to find them,
// so look only on removal, just before anything is deleted.
//
// Whoever could write to the folder, such as an agent in a sandbox, also wrote the configuration of
// the repositories in there, so no program and no address that it names may be used.

import { createHmac, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readdir, readFile, readlink, stat } from 'node:fs/promises'
import { devNull } from 'node:os'
import path from 'node:path'
import type { Platform } from '@shared/platform'
import { HostError } from '../errors'
import { commandFailureText, type Exec } from '../git/exec'
import { isInside, pathKey, samePath } from '../paths'
import type { HiddenWork, WorktreeUnsettled } from './api'
import { readRefLog } from './ref-log'
import { changedFiles } from './unlisted'

const LOOK_TIMEOUT_MS = 120_000
/** Room for the name of every file of a huge repository. */
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024
/** What moves HEAD without making a commit. */
const MOVED_ONLY_RE = /^(?:clone|checkout|reset): |^(?:merge|pull)\b.*: Fast-forward$/
/** The programs git runs to compare a file. */
const FILTER_RE = /^(?:filter\..*\.(?:clean|process)|lfs\.extension\.)/is
/** Where git's configuration is the user's own. */
const TRUSTED_SCOPES: ReadonlySet<string | undefined> = new Set(['system', 'global', 'command'])
/** Of a mirror: the remote's refs replace its own. */
const MIRROR_RE = /^\s*fetch\s*=\s*\+refs\/\*:refs\/\*\s*$/m

const reviewKey = randomBytes(32)

/** Bind the second confirmation to this host, removal and all the work in the warning. */
export class HiddenWorkReview {
  readonly details: HiddenWork[] = []
  first: HiddenWork | null = null
  private readonly hash = createHmac('sha256', reviewKey)

  constructor(folder: string, branch: string) {
    this.record([folder, branch])
  }

  record(values: string[]): void {
    this.hash.update(JSON.stringify(values))
  }

  add(item: HiddenWork, folder = item.path): void {
    this.first ??= { path: folder, reason: item.reason }
    this.details.push(item)
  }

  async file(folder: string, name: string): Promise<void> {
    const target = path.join(folder, name)
    this.add({ path: target, reason: 'uncommitted' }, folder)
    const info = await lstat(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    this.record([target, String(info?.mode), String(info?.size)])
    if (info?.isSymbolicLink()) this.record([await readlink(target)])
    if (info?.isFile()) {
      for await (const chunk of createReadStream(target)) this.hash.update(chunk)
    }
  }

  token(): string {
    this.hash.update(JSON.stringify(this.details))
    return this.hash.digest('hex')
  }
}

export interface WorktreeFolder {
  review?: HiddenWorkReview
  exec: Exec
  platform: Platform
  /** The folder that is to go, or null when only its registration remains. */
  root: string | null
  /** Git directories of registered worktrees whose folders are gone. */
  missing?: readonly string[]
  /** The worktrees that `git status` was asked about, by their real paths. */
  own: readonly {
    path: string
    /** Whether git still has an entry for it; without one, each of its files was compared. */
    listed: boolean
  }[]
  /** The real path of a folder that git names in `folder`. */
  resolve: (folder: string, named: string) => Promise<string>
}

/** Something in the folder that may be saved nowhere else, or null when it can go. */
export async function findHiddenWork(at: WorktreeFolder): Promise<HiddenWork | null> {
  const { platform, root, own, resolve, review, missing = [] } = at
  const p = platform === 'win32' ? path.win32 : path.posix
  const ownKeys = new Set(own.map((item) => pathKey(item.path, platform)))
  /** Where git keeps what it has of each worktree that goes: it drops that too, if only later. */
  const doomedGitDirs = new Set(missing)
  /** Those of the worktrees in `own` alone, and not of one that somebody put in there. */
  const ownGitDirs = [...missing]
  const isDotGit = (name: string): boolean =>
    (platform === 'linux' ? name : name.toLowerCase()) === '.git'

  // Git would fetch what a partial clone lacks, from where and how its configuration says.
  const exec: Exec = (file, args, options) =>
    at.exec(file, args, { ...options, env: { ...options.env, GIT_ALLOW_PROTOCOL: 'none' } })

  const git = async (cwd: string, args: readonly string[]): Promise<string> => {
    const result = await exec(
      'git',
      [
        ...(platform === 'win32' ? ['-c', 'core.longpaths=true'] : []),
        ...['-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${devNull}`],
        ...args,
      ],
      { cwd, timeoutMs: LOOK_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES },
    )
    if (result.failure !== null || result.code !== 0) {
      throw new HostError('git_error', commandFailureText('git', result))
    }
    return result.stdout
  }

  /**
   * Asks the repository right in `folder`. Git would pass over a damaged one, and answer for the
   * repository around it.
   */
  const ask = (folder: string, ...args: string[]): Promise<string> =>
    git(folder, ['--git-dir=.git', '--work-tree=.', ...args])

  /** Asks the repository in a `.git` folder, also once the folder that it names as its own is gone. */
  const askGitDir = (gitDir: string, ...args: string[]): Promise<string> =>
    git(gitDir, ['--git-dir=.', '--work-tree=.', ...args])

  const gitDirsOf = async (folder: string): Promise<{ gitDir: string; commonDir: string }> => {
    const named = await ask(folder, 'rev-parse', '--absolute-git-dir', '--git-common-dir')
    const [gitDir = '', commonDir = ''] = named.split(/\r?\n/)
    return { gitDir: await resolve(folder, gitDir), commonDir: await resolve(folder, commonDir) }
  }

  /** Whether a file differs that git takes for unchanged. One a sparse checkout left out does not. */
  const hidesChange = async (folder: string, commonDir: string): Promise<boolean> => {
    const files = (await ask(folder, 'ls-files', '-v', '-z')).split('\0')
    const hidden = new Set(
      files.filter((file) => /^(?:[a-z]|S) /.test(file)).map((file) => file.slice(2)),
    )
    if (hidden.size === 0) return false
    const head = (await ask(folder, 'rev-parse', 'HEAD')).trim()
    const changed = await changedFiles({ exec, platform, commonDir, folder }, head)
    for (const file of changed) {
      if (!hidden.has(file)) continue
      if (!review) return true
      await review.file(folder, file)
    }
    return false
  }

  /** What a worktree in there loses, but for the commits of a repository that goes along. */
  const lostWith = async (folder: string): Promise<WorktreeUnsettled | null> => {
    const listed = await ask(folder, 'config', '--list', '--show-scope', '--name-only', '-z')
    const names = listed.split('\0')
    if (names.some((name, i) => FILTER_RE.test(name) && !TRUSTED_SCOPES.has(names[i - 1]))) {
      throw new HostError('git_error', 'Its own configuration names a program to run.')
    }
    // The files of a submodule are looked at in its folder, after its configuration.
    const shown = review ? ['--no-renames', '--untracked-files=all'] : ['--untracked-files=normal']
    const status = await ask(
      folder,
      'status',
      '--porcelain',
      '-z',
      '--ignore-submodules=dirty',
      ...shown,
    )
    if (status !== '') {
      if (!review) return 'uncommitted'
      review.record([status, await ask(folder, 'ls-files', '--stage', '-z')])
      for (const entry of status.split('\0')) {
        if (entry) await review.file(folder, entry.slice(3))
      }
    }
    const { gitDir, commonDir } = await gitDirsOf(folder)
    if (!samePath(gitDir, commonDir, platform)) doomedGitDirs.add(gitDir)
    if (await hidesChange(folder, commonDir)) return 'uncommitted'
    const entries = await readdir(gitDir)
    if (entries.includes('locked')) return 'unknown'
    // The repository of a submodule goes along with the worktree.
    if ([...doomedGitDirs].some((doomed) => isInside(commonDir, doomed, platform))) {
      return (await hasOwnCommits(gitDir, entries)) ? 'unpushed' : null
    }
    if (root && (samePath(commonDir, root, platform) || isInside(commonDir, root, platform))) {
      return null
    }
    const saved = ['--branches', '--tags', '--remotes']
    const commits = await ask(
      folder,
      'rev-list',
      ...(review ? [] : ['--count']),
      'HEAD',
      '--not',
      ...saved,
    )
    if (review) review.record([folder, commits])
    return commits.trim() === (review ? '' : '0') ? null : 'unpushed'
  }

  /**
   * What came from the remote of a clone besides its branches, if HEAD was only moved since. The tags,
   * when all of them came with the clone: one made there may have a commit alone. And the commit that
   * a submodule of `own` is at, when git wrote down that it fetched it by its id from there, as it does
   * for a pinned one that no branch has: that would keep a folder after every failed round. Git writes
   * the same of a commit it already had, so the log has to show that none was made there. One fetched
   * from elsewhere looks no different after `git submodule update`.
   */
  const cameAlong = async (gitDir: string): Promise<string[]> => {
    const moves = await readRefLog(p.join(gitDir, 'logs', 'HEAD'))
    if (!moves?.[0]?.why.startsWith('clone: ')) return []
    if (!moves.every(({ why }) => MOVED_ONLY_RE.test(why))) return []
    const known: string[] = []
    const tags = await readdir(p.join(gitDir, 'refs', 'tags')).catch(() => null)
    // A clone writes its log after this file. Git may have packed a tag made there since.
    const packed = await stat(p.join(gitDir, 'packed-refs')).catch(() => null)
    const packedAt = Math.floor((packed?.mtimeMs ?? Infinity) / 1000)
    if (tags?.length === 0 && packedAt <= moves[0].at) known.push('--tags')
    if (ownGitDirs.some((dir) => isInside(gitDir, dir, platform))) {
      const { to } = moves.at(-1)!
      const fetched = await readFile(p.join(gitDir, 'FETCH_HEAD'), 'utf8').catch(() => '')
      const prefix = `${to}\t\t'${to}' of `
      const pins = fetched.split('\n').filter((line) => line.startsWith(prefix))
      if (pins.length === 0) return known
      const remotes = (await askGitDir(gitDir, 'remote')).split(/\r?\n/)
      for (const name of remotes) {
        if (!name) continue
        const url = (await askGitDir(gitDir, 'remote', 'get-url', '--', name)).trim()
        // Git omits credentials, trailing slashes and the .git suffix in FETCH_HEAD.
        const from = url.replace(/^([^:/]+:\/\/)?[^@/]*@/, '$1').replace(/(?:\.git)?\/*$/, '')
        if (from && pins.includes(prefix + from)) {
          known.push(to)
          break
        }
      }
    }
    return known
  }

  /** Whether it is a mirror of its remote that nothing was put in since. */
  const isMirror = async (gitDir: string, entries: readonly string[]): Promise<boolean> => {
    // A linked worktree uses the common repository's config.
    if (entries.includes('commondir')) return false
    if (!MIRROR_RE.test(await readFile(p.join(gitDir, 'config'), 'utf8'))) return false
    if (entries.includes('worktrees') || !entries.includes('packed-refs')) return false
    const refs = await readdir(p.join(gitDir, 'refs'), { recursive: true, withFileTypes: true })
    if (!refs.every((entry) => entry.isDirectory())) return false
    // A clone writes its HEAD last. Git may have packed since what was put in.
    const [packed, head] = await Promise.all([
      stat(p.join(gitDir, 'packed-refs')),
      stat(p.join(gitDir, 'HEAD')),
    ])
    return packed.mtimeMs <= head.mtimeMs
  }

  /** Whether it is a fixture that the repository around it keeps, whose files git compared. */
  const isTracked = async (gitDir: string): Promise<boolean> => {
    const around = p.dirname(gitDir)
    const args = ['--literal-pathspecs', 'ls-files', '--', `${p.basename(gitDir)}/HEAD`]
    if ((await git(around, args).catch(() => '')) === '') return false
    // In a `.git` folder, git answers for the files of the worktree.
    return (await git(around, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true'
  }

  /** Whether a repository that goes along has commits that no remote of it is known to have. */
  const hasOwnCommits = async (gitDir: string, entries: readonly string[]): Promise<boolean> => {
    if ((await isTracked(gitDir)) || (await isMirror(gitDir, entries))) return false
    const known = ['--remotes', ...(await cameAlong(gitDir))]
    const commits = await askGitDir(
      gitDir,
      'rev-list',
      ...(review ? [] : ['--count']),
      '--all',
      // With no checkout left, even the last log of a reset goes with the registration.
      ...(missing.some((dir) => isInside(gitDir, dir, platform)) ? ['--reflog'] : []),
      '--not',
      ...known,
    )
    if (review) review.record([gitDir, commits])
    return commits.trim() !== (review ? '' : '0')
  }

  const look = async (folder: string, modules = false): Promise<HiddenWork | null> => {
    const inside: string[] = []
    let group: boolean
    try {
      const entries = await readdir(folder, { withFileTypes: true })
      const names = entries.map((entry) => entry.name)
      if (names.some(isDotGit) && !ownKeys.has(pathKey(folder, platform))) {
        const reason = await lostWith(folder)
        if (reason !== null) {
          if (!review || reason === 'unknown') return { path: folder, reason }
          review.add({ path: folder, reason })
        }
      }
      const isRepository = ['HEAD', 'objects', 'refs'].every((name) => names.includes(name))
      // Between modules/ and a repository there can be path components, never loose files.
      group = modules && !isRepository
      if (group && entries.some((entry) => !entry.isDirectory())) {
        return { path: folder, reason: 'unknown' }
      }
      if (isRepository && (await hasOwnCommits(folder, names))) {
        const place = isDotGit(p.basename(folder)) ? p.dirname(folder) : folder
        if (!review) return { path: place, reason: 'unpushed' }
        review.add({ path: place, reason: 'unpushed' })
      }
      for (const entry of entries) {
        if (entry.isDirectory()) inside.push(p.join(folder, entry.name))
      }
    } catch (error) {
      return { path: folder, reason: 'unknown', cause: messageOf(error) }
    }
    for (const next of inside) {
      const found = await look(next, group || (modules && p.basename(next) === 'modules'))
      if (found !== null) return found
    }
    return null
  }

  for (const { path: folder, listed } of own) {
    if (!listed) continue
    try {
      const { gitDir, commonDir } = await gitDirsOf(folder)
      doomedGitDirs.add(gitDir)
      ownGitDirs.push(gitDir)
      if (await hidesChange(folder, commonDir)) return { path: folder, reason: 'uncommitted' }
    } catch (error) {
      return { path: folder, reason: 'unknown', cause: messageOf(error) }
    }
  }
  const found = root === null ? null : await look(root)
  if (found !== null) return found
  // A submodule that has lost its folder still has its repository there.
  for (const gitDir of doomedGitDirs) {
    const modules = p.join(gitDir, 'modules')
    const isThere = await stat(modules).catch(({ code }) => code !== 'ENOENT')
    const left = isThere ? await look(modules, missing.includes(gitDir)) : null
    if (left !== null) return left
  }
  return review?.first ?? null
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
