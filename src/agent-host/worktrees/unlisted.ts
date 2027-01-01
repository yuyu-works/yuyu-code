// What is in a worktree's folder that git does not list, where `git status` cannot tell. Git reads
// it through an index of its own, so neither the folder nor the repository is written to.

import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { devNull, tmpdir } from 'node:os'
import path from 'node:path'
import type { Platform } from '@shared/platform'
import { HostError } from '../errors'
import { commandFailureText, type Exec } from '../git/exec'
import { completeIgnoredList } from '../git/ignored-files'

/** An index that is new knows no file yet, so git reads every one of them. */
const READ_TIMEOUT_MS = 120_000
const PATHS_PER_COMMAND = 200

export interface UnlistedFolder {
  exec: Exec
  platform: Platform
  /** The `.git` folder that the repository's worktrees share. */
  commonDir: string
  folder: string
}

/** Runs git and splits what it prints at NUL; rejects unless it read everything. */
type ReadGit = (args: readonly string[], differs?: boolean) => Promise<string[]>

/** Runs `read` with an index that has what `commit` has, or nothing when that is null. */
async function withIndex<T>(
  { exec, platform, commonDir, folder }: UnlistedFolder,
  commit: string | null,
  read: (git: ReadGit) => Promise<T>,
): Promise<T> {
  const own = await mkdtemp(path.join(tmpdir(), 'kettu-index-'))
  const git: ReadGit = async (args, differs = false) => {
    const result = await exec(
      'git',
      [
        ...(platform === 'win32' ? ['-c', 'core.longpaths=true'] : []),
        ...['-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${devNull}`],
        ...[`--git-dir=${commonDir}`, `--work-tree=${folder}`],
        ...args,
      ],
      {
        cwd: folder,
        timeoutMs: READ_TIMEOUT_MS,
        env: { GIT_INDEX_FILE: path.join(own, 'index') },
      },
    )
    const ran = result.failure === null && (result.code === 0 || (differs && result.code === 1))
    // Git leaves out a folder it cannot read, and only says so.
    if (!ran || /could not open directory/i.test(result.stderr)) {
      throw new HostError('git_error', commandFailureText(`git ${args[0]}`, result))
    }
    if (args.includes('--ignored=matching') && !completeIgnoredList(result, folder)) {
      throw new Error('Incomplete ignored file list')
    }
    if (result.stdout.includes('\uFFFD') || (result.stdout && !result.stdout.endsWith('\0'))) {
      throw new Error('Incomplete file list')
    }
    return result.stdout.split('\0').filter((item) => item !== '')
  }
  try {
    await git(['read-tree', commit ?? '--empty'])
    await git(['update-index', '-q', '--refresh'], true)
    return await read(git)
  } finally {
    await rm(own, { recursive: true, force: true }).catch(() => {})
  }
}

/** The files in the index, and the submodules, each with `/` separators. */
async function indexed(git: ReadGit): Promise<{ files: string[]; submodules: string[] }> {
  const files: string[] = []
  const submodules: string[] = []
  for (const line of await git(['ls-files', '--stage', '-z'])) {
    const name = line.slice(line.indexOf('\t') + 1)
    if (line.startsWith('160000 ')) submodules.push(name)
    else files.push(name)
  }
  return { files, submodules }
}

/** The files in the folder that are not as the index has them, but for those that are gone. */
const changedIn = (git: ReadGit): Promise<string[]> =>
  git(['diff-files', '--name-only', '--diff-filter=d', '--ignore-submodules=all', '-z'])

/** The files in the folder that are not as `commit` has them, also those git was told to pass over. */
export function changedFiles(at: UnlistedFolder, commit: string): Promise<string[]> {
  return withIndex(at, commit, changedIn)
}

async function useMissingRules(git: ReadGit): Promise<void> {
  const deleted = ['diff-files', '--name-only', '--diff-filter=D', '-z']
  const rules = await git([...deleted, '--', ':(glob)**/.gitignore'])
  for (let i = 0; i < rules.length; i += PATHS_PER_COMMAND) {
    const some = rules.slice(i, i + PATHS_PER_COMMAND)
    // Git reads the rules of such an entry from the index.
    await git(['update-index', '--skip-worktree', '--', ...some])
  }
}

/**
 * Files that differ from `commit` or are new, as `git status` counts them.
 * `leftover` is what a removal cut short left: the files it deleted do not count, and the commit's
 * ignore rules hold on without them. `except` are repositories inside that are counted themselves.
 */
export function uncommittedFiles(
  at: UnlistedFolder,
  commit: string | null,
  leftover: boolean,
  except: ReadonlySet<string> = new Set(),
): Promise<string[]> {
  const isExcept = (name: string): boolean =>
    except.has(at.platform === 'win32' ? name.toLowerCase() : name)
  return withIndex(at, commit, async (git) => {
    if (leftover) await useMissingRules(git)
    for (const name of (await indexed(git)).submodules) {
      if (isExcept(name)) continue
      const inside = await readdir(path.join(at.folder, name)).catch(emptyWithout)
      // Git takes it for a submodule that was never fetched, whatever is in it.
      if (inside.length > 0 && !inside.includes('.git')) {
        throw new HostError('git_error', `The submodule ${name} has files but no .git`)
      }
    }
    const changed = await git([
      'diff-files',
      '--name-only',
      ...(leftover ? ['--diff-filter=d'] : []),
      '-z',
    ])
    const others = await git(['ls-files', '--others', '--exclude-standard', '-z'])
    return changed.filter((name) => !isExcept(name)).concat(others)
  })
}

/**
 * A file in the folder that `commit` does not have as it is, any file without a commit, or null
 * when deleting the folder loses nothing. Git passes over ignored files and what is in a repository
 * inside, so those are looked for without it.
 */
export function fileNotIn(at: UnlistedFolder, commit: string | null): Promise<string | null> {
  // The same name, however the file system spells its accents.
  const form = (name: string): string => (at.platform === 'darwin' ? name.normalize('NFC') : name)
  return withIndex(at, commit, async (git) => {
    const [changed] = await changedIn(git)
    if (changed !== undefined) return changed
    const known = new Set((await indexed(git)).files.map(form))
    const find = async (inside: string): Promise<string | null> => {
      const entries = await readdir(path.join(at.folder, inside), { withFileTypes: true })
      for (const entry of entries) {
        const name = inside === '' ? entry.name : `${inside}/${entry.name}`
        const found = entry.isDirectory() ? await find(name) : known.has(form(name)) ? null : name
        if (found !== null) return found
      }
      return null
    }
    return find('')
  })
}

function emptyWithout(error: unknown): string[] {
  const { code } = error as NodeJS.ErrnoException
  if (code === 'ENOENT' || code === 'ENOTDIR') return []
  throw error
}

/** A partial removal can leave ignored files after Git has dropped the worktree entry. */
export function ignoredInLeftover(at: UnlistedFolder, head: string | null): Promise<string[]> {
  return withIndex(at, head, async (git) => {
    await useMissingRules(git)
    const lines = await git([
      'status',
      '--porcelain=v1',
      '-z',
      '--no-renames',
      '--ignored=matching',
      '--untracked-files=normal',
      '--ignore-submodules=dirty',
    ])
    return lines.filter((line) => line.startsWith('!! ')).map((line) => line.slice(3))
  })
}
