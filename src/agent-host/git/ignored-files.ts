import { lstat, readFile } from 'node:fs/promises'
import path from 'node:path'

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
    if (SYSTEM_FILES.has(file.slice(file.lastIndexOf('/') + 1).toLowerCase())) continue
    if (folders.some((folder) => file.startsWith(folder))) continue
    if (!(await lstat(path.join(tree, file))).isSymbolicLink()) result.push(file)
  }
  return result
}
