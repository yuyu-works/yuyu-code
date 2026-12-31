import { lstat, opendir, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Platform } from '@shared/platform'
import type { ExecResult } from './exec'

/** Git reports some omitted directories only on stderr, even on success. CHILD_ENV
 * sets LC_ALL=C. Wrappers and global config diagnostics need not imply a partial list. */
export function completeIgnoredList(result: ExecResult, folder: string): boolean {
  const { stdout, stderr } = result
  if (result.failure !== null || result.code !== 0 || stdout.includes('\uFFFD')) return false
  if (stdout && !stdout.endsWith('\0')) return false
  if (stdout) {
    for (const line of stdout.slice(0, -1).split('\0')) {
      if (!/^(?:!!|\?\?|[ MADRCUT][ MADRCUT]) [\s\S]/.test(line)) return false
    }
  }
  for (const line of stderr.split(/\r?\n/)) {
    if (/\b(?:error|fatal):/i.test(line)) return false
    const config =
      /^warning: unable to access '([^']+)': (?:Permission denied|Operation not permitted)$/i.exec(
        line,
      )?.[1]
    if (
      config &&
      path.isAbsolute(config) &&
      /(?:^|[\\/])(?:\.?gitconfig|git[\\/]config)$/i.test(config)
    ) {
      const rel = path.relative(folder, config)
      if (rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) continue
    }
    if (
      /(?:could not|cannot|can't|failed to|unable to) (?:open|read|access|stat|lstat|enumerate)|permission denied|operation not permitted|input\/output error|truncated/i.test(
        line,
      )
    )
      return false
  }
  return true
}

/** Files a system writes on its own, by their names in lower case. */
const SYSTEM_FILES = new Set([
  '.ds_store',
  '.localized',
  'icon\r',
  'thumbs.db',
  'ehthumbs.db',
  'ehthumbs_vista.db',
  'desktop.ini',
  '.directory',
])

/** The most a `.gitignore` that only ignores its own folder has; tools write a line or two. */
const OWN_IGNORE_BYTES = 4096

/** Whether a folder's own `.gitignore` ignores all of it, as a Python environment's does. */
async function ignoresItself(folder: string): Promise<boolean> {
  const file = path.join(folder, '.gitignore')
  const info = await lstat(file)
  if (!info.isFile() || info.size > OWN_IGNORE_BYTES) return false
  return /^\*\r?$/m.test(await readFile(file, 'utf8'))
}

const GENERATED = new Set([
  'node_modules',
  'dist',
  'build',
  'target',
  '.gradle',
  'DerivedData',
  '.venv',
])

/** Git on macOS may compose accents that readdir leaves decomposed. Compare keys only. */
export function gitNameKey(name: string, platform: Platform): string {
  return platform === 'darwin' ? name.normalize('NFC') : name
}

/** Git collapses a rule matching a directory into one trailing slash. Nested repositories
 * have their own status and object checks, so never copy their metadata as local files. */
export async function* ignoredPaths(
  tree: string,
  names: string[],
  configs?: ReadonlySet<string>,
  platform: Platform = process.platform,
): AsyncGenerator<string> {
  async function* walk(name: string): AsyncGenerator<string> {
    const folder = path.join(tree, name)
    if (GENERATED.has(path.basename(folder))) {
      // The nested repository walk already visited these directories.
      if (configs?.size) {
        const prefix = gitNameKey(name, platform) + '/'
        for (const file of configs) {
          if (gitNameKey(file, platform).startsWith(prefix)) yield file
        }
      }
      return
    }
    if (!(await lstat(folder)).isDirectory()) throw new Error('Expected an ignored directory')
    const has = async (file: string) =>
      lstat(path.join(folder, file)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
    if (await has('.git')) return
    if ((await has('HEAD')) && (await has('objects')) && (await has('refs'))) return
    for await (const entry of await opendir(folder)) {
      const file = name + '/' + entry.name
      if (entry.isDirectory()) yield* walk(file)
      else if (!entry.isSymbolicLink()) yield file
    }
  }
  for (const name of names) {
    if (name.endsWith('/')) yield* walk(name.slice(0, -1))
    else yield name
  }
}

// Look at one entry at a time so a worktree can stop at its first oversized file.
export async function ignoredFileInfo(tree: string, name: string) {
  if (name.endsWith('/') || SYSTEM_FILES.has(name.slice(name.lastIndexOf('/') + 1).toLowerCase()))
    return null
  const stat = await lstat(path.join(tree, name))
  return stat.isSymbolicLink() ? null : stat
}

/**
 * Which of the ignored paths are files that may be only here, such as `.env`. Ignored
 * folders are dependencies and builds, and a link has no content of its own.
 */
export async function ignoredFiles(
  tree: string,
  ignored: string[],
  tracked?: string,
): Promise<string[]> {
  const files = ignored.filter((file) => !file.endsWith('/'))
  const folders: string[] = []
  for (const file of files) {
    if (tracked === undefined || !file.endsWith('/.gitignore')) continue
    const folder = file.slice(0, -'.gitignore'.length)
    // With a committed file in it, the folder as a whole is not ignored.
    if (tracked.includes(`\0H ${folder}`) || tracked.startsWith(`H ${folder}`)) continue
    if (await ignoresItself(path.join(tree, folder))) folders.push(folder)
  }
  const result: string[] = []
  for (const file of files) {
    if (folders.some((folder) => file.startsWith(folder))) continue
    if (await ignoredFileInfo(tree, file)) result.push(file)
  }
  return result
}
