// What goes with a worktree's folder that `git status` there does not show: changes git was told to
// pass over, and repositories anywhere in the tree, even in builds and dependencies,
// so look only on removal, just before anything is deleted.
//
// Whoever could write to the folder, such as an agent in a sandbox, also wrote the configuration of
// the repositories in there, so never run a configured program or contact a remote.

import { createHmac, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readdir, readlink, realpath } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { devNull } from 'node:os'
import path from 'node:path'
import type { Platform } from '@shared/platform'
import { HostError } from '../errors'
import { commandFailureText, type Exec, type ExecResult } from '../git/exec'
import {
  completeIgnoredList,
  gitNameKey,
  ignoredFileInfo,
  ignoredPaths,
} from '../git/ignored-files'
import { t } from '../i18n'
import type { RemovalGuard } from './task-removal'
import { isInside, pathKey, samePath } from '../paths'
import type { HiddenWork, RemoveWorktreeOptions, WorktreeUnsettled } from './api'
import { readRefLog } from './ref-log'
import { remoteBranches } from './remote-branches'
import { gitError, ok } from './stale-entries'
import { changedFiles } from './unlisted'

const LOOK_TIMEOUT_MS = 120_000
/** Room for the name of every file of a huge repository. */
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024
/** What moves HEAD without making a commit. */
const MOVED_ONLY_RE = /^(?:clone|checkout|reset): |^(?:merge|pull)\b.*: Fast-forward$/
const IN_PROGRESS = new Set([
  'rebase-merge',
  'rebase-apply',
  'REBASE_HEAD',
  'MERGE_HEAD',
  'MERGE_AUTOSTASH',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'BISECT_START',
  'sequencer',
  'locked',
])
/** The programs git runs to compare a file. */
const FILTER_RE = /^(?:filter\..*\.(?:clean|process)|lfs\.extension\.)/is
/** Where git's configuration is the user's own. */
const TRUSTED_SCOPES: ReadonlySet<string | undefined> = new Set(['system', 'global', 'command'])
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
  nested?: Set<string>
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
    guard?: RemovalGuard
  }[]
  /** The real path of a folder that git names in `folder`. */
  resolve: (folder: string, named: string) => Promise<string>
}

/** Keep the nested work separate from the ignored files, which LocalFiles rechecks
 * against the original copies. A retry must never authorize a new snapshot. */
export async function inspectHidden(at: WorktreeFolder): Promise<HiddenWork | null> {
  const scan = async (own: WorktreeFolder['own']) => {
    const review = at.review ? new HiddenWorkReview(at.root ?? '', 'nested') : undefined
    const nested = new Set<string>()
    for (const part of own) part.guard?.configs.clear()
    const found = await findHiddenWork({ ...at, own, review, nested })
    return { found, nested, review, token: review?.token() }
  }
  const initial = await scan(at.own)
  if (at.review && initial.review && initial.token) {
    at.review.record([initial.token])
    for (const item of initial.review.details) at.review.add(item, initial.review.first?.path)
  }
  for (const part of at.own) {
    if (!part.guard) continue
    part.guard.retry = async (unlisted) => {
      const own = []
      for (const entry of at.own) {
        if (
          entry !== part &&
          !(await lstat(entry.path).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null
            throw error
          }))
        )
          continue
        own.push(entry === part && unlisted ? { ...entry, listed: false } : entry)
      }
      const current = await scan(own)
      if (
        current.found?.reason === 'unknown' ||
        (!at.review && current.found) ||
        current.token !== initial.token ||
        [...current.nested].some((file) => !initial.nested.has(file))
      )
        throw new HostError('conflict', t('worktree.changedSinceInspected'))
    }
  }
  return initial.found
}

/** Something in the folder that may be saved nowhere else, or null when it can go. */
export async function findHiddenWork(at: WorktreeFolder): Promise<HiddenWork | null> {
  const { platform, root, own, resolve, review, missing = [] } = at
  const p = platform === 'win32' ? path.win32 : path.posix
  const ownKeys = new Set(own.map((item) => pathKey(item.path, platform)))
  const deepestFirst = [...own].sort((a, b) => b.path.length - a.path.length)
  /** Where git keeps what it has of each worktree that goes: it drops that too, if only later. */
  const doomedGitDirs = new Set(missing)
  /** Those of the worktrees in `own` alone, and not of one that somebody put in there. */
  const ownGitDirs = [...missing]
  const inspected = new Set<string>()
  const isDotGit = (name: string): boolean =>
    (platform === 'linux' ? name : name.toLowerCase()) === '.git'

  // Git would fetch what a partial clone lacks, from where and how its configuration says.
  const exec: Exec = (file, args, options) =>
    at.exec(file, args, {
      ...options,
      env: { ...options.env, GIT_ALLOW_PROTOCOL: 'none', GIT_NO_REPLACE_OBJECTS: '1' },
    })

  const git = async (cwd: string, args: readonly string[], stdin?: string): Promise<string> => {
    const result = await exec(
      'git',
      [
        ...(platform === 'win32' ? ['-c', 'core.longpaths=true'] : []),
        ...['-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${devNull}`],
        ...args,
      ],
      { cwd, timeoutMs: LOOK_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, stdin },
    )
    if (
      result.failure !== null ||
      result.code !== 0 ||
      (args.includes('--ignored=matching') && !completeIgnoredList(result, cwd))
    ) {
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

  /** A clean status can hide an interrupted operation or an autostash. */
  const readableCheckout = async (dir: string, names: string[]): Promise<boolean> => {
    if (names.some((name) => IN_PROGRESS.has(name))) return false
    const moves = await readRefLog(p.join(dir, 'logs', 'HEAD'))
    if (!moves) return false
    const head = await askGitDir(dir, 'rev-parse', '--verify', 'HEAD^{commit}')
    return moves.at(-1)!.to === head.trim()
  }

  /** What a worktree in there loses, but for the commits of a repository that goes along. */
  const lostWith = async (folder: string): Promise<WorktreeUnsettled | null> => {
    const listed = await ask(folder, 'config', '--list', '--show-scope', '--name-only', '-z')
    const names = listed.split('\0')
    if (names.some((name, i) => FILTER_RE.test(name) && !TRUSTED_SCOPES.has(names[i - 1]))) {
      throw new HostError('git_error', 'Its own configuration names a program to run.')
    }
    // The files of a submodule are looked at in its folder, after its configuration.
    // Nested checkouts have no independent restore target for ignored local files.
    const raw = await ask(
      folder,
      'status',
      '--porcelain=v1',
      '-z',
      '--ignored=matching',
      '--no-renames',
      '--ignore-submodules=dirty',
      review ? '--untracked-files=all' : '--untracked-files=normal',
    )
    const lines = raw.split('\0').filter(Boolean)
    const status = lines.filter((line) => !line.startsWith('!! '))
    const ignored = lines.filter((line) => line.startsWith('!! ')).map((line) => line.slice(3))
    if (status.length) {
      if (!review) return 'uncommitted'
      review.record([status.join('\0'), await ask(folder, 'ls-files', '--stage', '-z')])
      for (const entry of status) await review.file(folder, entry.slice(3))
    }
    for await (const file of ignoredPaths(folder, ignored)) {
      if (!(await ignoredFileInfo(folder, file))) continue
      if (!review) return 'uncommitted'
      await review.file(folder, file)
    }
    const { gitDir, commonDir } = await gitDirsOf(folder)
    inspected.add(pathKey(gitDir, platform))
    if (!samePath(gitDir, commonDir, platform)) doomedGitDirs.add(gitDir)
    if (await hidesChange(folder, commonDir)) return 'uncommitted'
    const entries = await readdir(gitDir)
    if (entries.includes('locked')) return 'unknown'
    // The repository of a submodule goes along with the worktree.
    if ([...doomedGitDirs].some((doomed) => isInside(commonDir, doomed, platform))) {
      if (!(await readableCheckout(gitDir, entries))) return 'unknown'
      const common = samePath(gitDir, commonDir, platform) ? entries : await readdir(commonDir)
      return (await hasOwnCommits(commonDir, common)) ? 'unpushed' : null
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

  /** Only the gitlink at a published parent commit can vouch for a pin off all branches.
   * A fetch by id can succeed entirely from local objects. Never use FETCH_HEAD as a receipt.
   */
  const publishedPin = async (gitDir: string, entries: readonly string[]): Promise<string[]> => {
    const parent = ownGitDirs.find((dir) => isInside(gitDir, p.join(dir, 'modules'), platform))
    if (!parent || entries.includes('commondir')) return []
    const moves = await readRefLog(p.join(gitDir, 'logs', 'HEAD'))
    if (!moves?.[0]?.why.startsWith('clone: ') || moves[0].from !== null) return []
    if (!moves.every(({ why }) => MOVED_ONLY_RE.test(why))) return []
    const pin = moves.at(-1)!.to
    if ((await askGitDir(gitDir, 'rev-parse', '--verify', 'HEAD')).trim() !== pin) return []
    // A commit may have been made in a second checkout, then checked out here.
    if (entries.includes('worktrees')) {
      const linked = p.join(gitDir, 'worktrees')
      for (const name of await readdir(linked)) {
        const log = await readRefLog(p.join(linked, name, 'logs', 'HEAD'))
        if (!log?.every(({ from, why }) => (!from && !why) || MOVED_ONLY_RE.test(why))) return []
      }
    }
    const outer = (...args: string[]) => askGitDir(parent, ...args)
    const head = (await outer('rev-parse', '--verify', 'HEAD')).trim()
    if (!(await remoteBranches(outer, head)).length) return []
    const name = p.relative(p.join(parent, 'modules'), gitDir).split(p.sep).join('/')
    const key = `submodule.${name}.path`
    const file = await outer('config', '-z', '--blob', `${head}:.gitmodules`, '--get', key)
      .then((path) => path.split('\0')[0])
      .catch(() => null)
    if (!file) return []
    const tree = await outer('--literal-pathspecs', 'ls-tree', '-z', head, '--', file)
    return tree === `160000 commit ${pin}\t${file}\0` ? [pin] : []
  }

  /** Whether it is a fixture that the repository around it keeps, whose files git compared. */
  const isTracked = async (gitDir: string): Promise<boolean> => {
    const around = p.dirname(gitDir)
    const args = ['--literal-pathspecs', 'ls-files', '--', `${p.basename(gitDir)}/HEAD`]
    if ((await git(around, args).catch(() => '')) === '') return false
    // In a `.git` folder, git answers for the files of the worktree.
    return (await git(around, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true'
  }

  /** Only a bare mirror without linked checkouts can be replaced by a cache refresh. */
  const cacheConfig = async (dir: string, names: readonly string[]) => {
    const raw = await askGitDir(dir, 'config', '--local', '--no-includes', '-z', '--list')
    const values = new Map<string, string>()
    for (const entry of raw.split('\0')) {
      const split = entry.indexOf('\n')
      const key = split < 0 ? entry : entry.slice(0, split)
      // Require an unambiguous value, including for the checkout's origin.
      values.set(key, split < 0 || values.has(key) ? '' : entry.slice(split + 1))
    }
    let upstream: string | undefined
    const mirror =
      !names.includes('worktrees') &&
      values.get('core.bare') === 'true' &&
      [...values].some(([key, value]) => {
        const remote = /^(remote\..+)\.mirror$/.exec(key)?.[1]
        if (!remote || value !== 'true' || values.get(remote + '.fetch') !== '+refs/*:refs/*')
          return false
        upstream = values.get(remote + '.url')
        return true
      })
    return { mirror, upstream, origin: values.get('remote.origin.url') }
  }

  /** An ambiguous or dependent mirror cannot vouch for the checkout's reflog. */
  const untrusted = Symbol('untrusted mirror')
  const localMirror = async (
    folder: string,
    origin: string,
  ): Promise<string | typeof untrusted | null> => {
    if (!root || origin !== origin.trim() || /^[\\/]{2}/.test(origin)) return null
    if (origin.startsWith('file://')) origin = fileURLToPath(origin)
    if (!p.isAbsolute(origin) && origin.includes(':')) return null
    // Resolving "link/.." lexically can name a different mirror. Leading parents are
    // relative to the checkout's real folder and need no such cancellation.
    const parts = origin.split(platform === 'win32' ? /[\\/]/ : '/').filter((s) => s && s !== '.')
    if (parts.some((part, i) => part === '..' && i > 0 && parts[i - 1] !== '..')) return untrusted
    if (!isInside(p.resolve(folder, origin), root, platform)) return null
    const dir = await resolve(folder, origin)
    if (!isInside(dir, root, platform)) return untrusted
    const names = await readdir(dir)
    if (names.includes('commondir')) return null
    if (!['HEAD', 'objects', 'refs', 'config'].every((name) => names.includes(name))) return null
    if (!(await cacheConfig(dir, names)).mirror) return null
    for (const file of ['alternates', 'http-alternates']) {
      const target = p.join(dir, 'objects', 'info', file)
      if (await lstat(target).catch(({ code }) => code !== 'ENOENT')) return untrusted
    }
    return dir
  }

  // A local mirror and its clients can disappear together. Only commits reachable
  // from independent refs in its upstream will survive a fresh clone.
  const published = new Map<string, Set<string>>()
  const missingUpstream = async (
    gitDir: string,
    source: string,
    url?: string,
  ): Promise<boolean> => {
    const commits = await askGitDir(gitDir, 'rev-list', '--all', '--reflog', '--')
    if (review) review.record([gitDir, commits])
    if (!commits) return false
    if (!root || !url) return true
    const local = url.startsWith('file://') ? fileURLToPath(url) : url
    if (!p.isAbsolute(local) || /^[\\/]{2}/.test(local) || local.split(/[\\/]/).includes('..'))
      return true
    let known = published.get(source)
    if (!known) {
      const folder = await realpath(local)
      if (samePath(folder, root, platform) || isInside(folder, root, platform)) return true
      const dotGit = p.join(folder, '.git')
      const checkout = await lstat(dotGit).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (checkout && !checkout.isDirectory()) return true
      const dir = checkout ? dotGit : folder
      const objects = p.join(dir, 'objects')
      if (!(await lstat(objects)).isDirectory()) return true
      for (const file of ['alternates', 'http-alternates']) {
        if (await lstat(p.join(objects, 'info', file)).catch(({ code }) => code !== 'ENOENT'))
          return true
      }
      const refs = await askGitDir(dir, 'rev-list', '--branches', '--tags', '--')
      known = new Set(refs.split('\n'))
      published.set(source, known)
    }
    return commits.split('\n').some((oid) => oid && !known.has(oid))
  }

  /** Whether a repository that goes along has commits that no remote of it is known to have. */
  const hasOwnCommits = async (gitDir: string, entries: readonly string[]): Promise<boolean> => {
    const module = [...doomedGitDirs].some((dir) =>
      isInside(gitDir, p.join(dir, 'modules'), platform),
    )
    if (!module && (await isTracked(gitDir))) return false
    const checkout = isDotGit(p.basename(gitDir))
    if (!module && root && isInside(gitDir, root, platform) && !entries.includes('commondir')) {
      const { mirror, upstream, origin } = await cacheConfig(gitDir, entries)
      if (mirror) return missingUpstream(gitDir, gitDir, upstream)
      if (origin && checkout) {
        const source = await localMirror(p.dirname(gitDir), origin)
        if (source === untrusted) {
          if (review)
            review.record([gitDir, await askGitDir(gitDir, 'rev-list', '--all', '--reflog', '--')])
          return true
        }
        if (source) {
          const config = await cacheConfig(source, await readdir(source))
          return missingUpstream(gitDir, source, config.upstream)
        }
      }
    }
    const known = await remoteBranches((...args) => askGitDir(gitDir, ...args))
    known.push(...(await publishedPin(gitDir, entries)))
    const commits = await git(
      gitDir,
      [
        '--git-dir=.',
        '--work-tree=.',
        'rev-list',
        ...(review ? [] : ['--count']),
        '--all',
        // A reset may leave the last copy in any linked checkout's HEAD reflog.
        ...(module || checkout ? ['--reflog'] : []),
        '--stdin',
        '--', // The loose refs are also files in this working directory.
      ],
      known.map((ref) => '^' + ref + '\n').join(''),
    )
    if (review) review.record([gitDir, commits])
    return commits.trim() !== (review ? '' : '0')
  }

  /** A missing checkout cannot account for a linked worktree's index or pending operations. */
  const incomplete = async (dir: string, names: string[]): Promise<boolean> => {
    if (!names.includes('config')) return true
    if (names.includes('worktrees')) {
      const linked = p.join(dir, 'worktrees')
      for (const name of await readdir(linked)) {
        if (!inspected.has(pathKey(p.join(linked, name), platform))) return true
      }
    }
    if (inspected.has(pathKey(dir, platform))) return false
    const parent = ownGitDirs.find((at) => isInside(dir, p.join(at, 'modules'), platform))
    if (!parent || missing.includes(parent)) return false
    // A registered module with no checkout may have been deinitialized. A removed gitlink
    // no longer has an entry in the parent's committed .gitmodules.
    const name = p.relative(p.join(parent, 'modules'), dir).split(p.sep).join('/')
    const files = await askGitDir(parent, 'ls-tree', '-z', 'HEAD', '--', '.gitmodules')
    if (!files) return false
    const keys = await askGitDir(
      parent,
      'config',
      '-z',
      '--name-only',
      '--blob',
      'HEAD:.gitmodules',
      '--list',
    )
    const wanted = gitNameKey(`submodule.${name}.path`, platform)
    return keys.split('\0').some((key) => gitNameKey(key, platform) === wanted)
  }

  const look = async (folder: string, modules = false): Promise<HiddenWork | null> => {
    const inside: string[] = []
    let group: boolean
    try {
      const entries = await readdir(folder, { withFileTypes: true })
      const names = entries.map((entry) => entry.name)
      if (names.some(isDotGit) && !ownKeys.has(pathKey(folder, platform))) {
        at.nested?.add(folder)
        const reason = await lostWith(folder)
        if (reason !== null) {
          if (!review || reason === 'unknown') return { path: folder, reason }
          review.add({ path: folder, reason })
        }
      }
      const isRepository = ['HEAD', 'objects', 'refs'].every((name) => names.includes(name))
      if (isRepository) at.nested?.add(folder)
      // Between modules/ and a repository there can be path components, never loose files.
      group = modules && !isRepository
      if (group && entries.some((entry) => !entry.isDirectory())) {
        return { path: folder, reason: 'unknown' }
      }
      if (modules && isRepository && !(await readableCheckout(folder, names))) {
        return { path: folder, reason: 'unknown' }
      }
      if (isRepository && (await hasOwnCommits(folder, names))) {
        const place = isDotGit(p.basename(folder)) ? p.dirname(folder) : folder
        if (!review) return { path: place, reason: 'unpushed' }
        review.add({ path: place, reason: 'unpushed' })
      } else if (modules && isRepository && (await incomplete(folder, names))) {
        return { path: folder, reason: 'unknown' }
      }
      for (const entry of entries) {
        if (modules && entry.name === 'modules' && !entry.isDirectory()) {
          return { path: folder, reason: 'unknown' }
        }
        if (entry.isDirectory()) inside.push(p.join(folder, entry.name))
        else if (!modules && entry.isFile() && /^\.env(?:\.|$)/.test(entry.name)) {
          const file = p.join(folder, entry.name)
          const owner = deepestFirst.find((item) => isInside(file, item.path, platform))
          if (owner?.guard) {
            const name = p.relative(owner.path, file).split(p.sep).join('/')
            if (!name.split('/').includes('node_modules')) owner.guard.configs.add(name)
          }
        }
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
    const info = await lstat(modules).catch(({ code }) => (code === 'ENOENT' ? null : undefined))
    if (info === null) continue
    if (!info || !info.isDirectory()) return { path: modules, reason: 'unknown' }
    const left = await look(modules, true)
    if (left !== null) return left
  }
  return review?.first ?? null
}

/**
 * Git requires force even for a clean worktree with submodules. Only an unattended discard
 * of a published checkout can use it, after another check of the modules and working files.
 */
export async function cleanSubmodules(
  options: RemoveWorktreeOptions,
  head: string | null,
  gitDir: string,
  git: (args: string[]) => Promise<ExecResult>,
  check: () => Promise<void>,
): Promise<boolean> {
  if (
    options.branch !== 'discard' ||
    options.confirmed ||
    options.onlySettled ||
    !options.checkHiddenWork ||
    !head ||
    head !== options.expected.head ||
    head !== options.expected.checkout
  ) {
    return false
  }
  const names = await readdir(gitDir)
  if (!names.includes('modules') || names.some((name) => IN_PROGRESS.has(name))) return false
  const ask = async (...args: string[]) => {
    const result = await git(['--no-replace-objects', ...args])
    if (!ok(result)) throw gitError(`git ${args[0]}`, result)
    return result.stdout
  }
  if (!(await remoteBranches(ask, head)).length) return false
  await check()
  const status = await ask(
    'status',
    '--porcelain',
    '-z',
    '--untracked-files=all',
    '--ignore-submodules=none',
  )
  return status === '' && (await ask('rev-parse', '--verify', 'HEAD')).trim() === head
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
