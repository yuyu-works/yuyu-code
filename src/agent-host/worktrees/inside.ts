// What goes with a worktree's folder that `git status` there does not show: changes git was told to
// pass over, and repositories in folders it ignores. Every folder is opened to find them, so only a
// cleanup that nobody asked for looks, as the last thing before it deletes.
//
// Whoever could write to the folder, such as an agent in a sandbox, also wrote the configuration of
// the repositories in there, so no program and no address that it names may be used.

import { readdir, readFile, stat } from 'node:fs/promises'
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

export interface WorktreeFolder {
  exec: Exec
  platform: Platform
  /** The folder that is to go, by its real path. */
  root: string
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
  const { platform, root, own, resolve } = at
  const p = platform === 'win32' ? path.win32 : path.posix
  const ownKeys = new Set(own.map((item) => pathKey(item.path, platform)))
  const doomedGitDirs = new Set<string>()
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
    return (await changedFiles({ exec, platform, commonDir, folder }, head)).some((file) =>
      hidden.has(file),
    )
  }

  /** What a worktree in there loses, but for the commits of a repository that goes along. */
  const lostWith = async (folder: string): Promise<WorktreeUnsettled | null> => {
    const listed = await ask(folder, 'config', '--list', '--show-scope', '--name-only', '-z')
    const names = listed.split('\0')
    if (names.some((name, i) => FILTER_RE.test(name) && !TRUSTED_SCOPES.has(names[i - 1]))) {
      throw new HostError('git_error', 'Its own configuration names a program to run.')
    }
    // The files of a submodule are looked at in its folder, after its configuration.
    const shown = ['--untracked-files=normal', '--ignore-submodules=dirty']
    if ((await ask(folder, 'status', '--porcelain', '-z', ...shown)) !== '') return 'uncommitted'
    const { gitDir, commonDir } = await gitDirsOf(folder)
    if (await hidesChange(folder, commonDir)) return 'uncommitted'
    if ((await readdir(gitDir)).includes('locked')) return 'unknown'
    if ([...doomedGitDirs].some((doomed) => isInside(commonDir, doomed, platform))) {
      const entries = await readdir(gitDir)
      return (await hasOwnCommits(gitDir, entries)) ? 'unpushed' : null
    }
    if (samePath(commonDir, root, platform) || isInside(commonDir, root, platform)) return null
    const saved = ['--branches', '--tags', '--remotes']
    const commits = await ask(folder, 'rev-list', '--count', 'HEAD', '--not', ...saved)
    return commits.trim() === '0' ? null : 'unpushed'
  }

  /** Whether the tags in a repository came with the clone: one made there may have a commit alone. */
  const tagsCameAlong = async (gitDir: string): Promise<boolean> => {
    const moves = await readRefLog(p.join(gitDir, 'logs', 'HEAD'))
    if (!moves?.[0]?.why.startsWith('clone: ')) return false
    if (!moves.every(({ why }) => MOVED_ONLY_RE.test(why))) return false
    return (await readdir(p.join(gitDir, 'refs', 'tags')).catch(() => null))?.length === 0
  }

  /** Whether it is a mirror of its remote that nothing was put in since. */
  const isMirror = async (gitDir: string, entries: readonly string[]): Promise<boolean> => {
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
    const head = `${p.basename(gitDir)}/HEAD`
    const args = ['--literal-pathspecs', 'ls-files', '--', head]
    return (await git(p.dirname(gitDir), args).catch(() => '')) !== ''
  }

  /** Whether a repository that goes along has commits that no remote of it is known to have. */
  const hasOwnCommits = async (gitDir: string, entries: readonly string[]): Promise<boolean> => {
    if ((await isTracked(gitDir)) || (await isMirror(gitDir, entries))) return false
    const known = ['--remotes', ...((await tagsCameAlong(gitDir)) ? ['--tags'] : [])]
    const args = ['--git-dir=.', 'rev-list', '--count', '--all', '--not', ...known]
    return (await git(gitDir, args)).trim() !== '0'
  }

  const look = async (folder: string): Promise<HiddenWork | null> => {
    const inside: string[] = []
    try {
      const entries = await readdir(folder, { withFileTypes: true })
      const names = entries.map((entry) => entry.name)
      if (names.some(isDotGit) && !ownKeys.has(pathKey(folder, platform))) {
        const { gitDir } = await gitDirsOf(folder)
        doomedGitDirs.add(gitDir)
        const reason = await lostWith(folder)
        if (reason !== null) return { path: folder, reason }
      }
      const isRepository = ['HEAD', 'objects', 'refs'].every((name) => names.includes(name))
      if (isRepository && (await hasOwnCommits(folder, names))) {
        const place = isDotGit(p.basename(folder)) ? p.dirname(folder) : folder
        return { path: place, reason: 'unpushed' }
      }
      for (const entry of entries) {
        if (entry.isDirectory()) inside.push(p.join(folder, entry.name))
      }
    } catch (error) {
      return { path: folder, reason: 'unknown', cause: messageOf(error) }
    }
    for (const next of inside) {
      const found = await look(next)
      if (found !== null) return found
    }
    return null
  }

  for (const { path: folder, listed } of own) {
    if (!listed) continue
    try {
      const { gitDir, commonDir } = await gitDirsOf(folder)
      doomedGitDirs.add(gitDir)
      if (await hidesChange(folder, commonDir)) return { path: folder, reason: 'uncommitted' }
    } catch (error) {
      return { path: folder, reason: 'unknown', cause: messageOf(error) }
    }
  }
  return look(root)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
