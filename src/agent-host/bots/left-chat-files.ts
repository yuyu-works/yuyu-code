import { lstat, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { mediaKindOfName } from '@shared/media'
import { localCompactNote } from './compact-state'

export async function hasCompactNotes(dir: string): Promise<boolean> {
  try {
    const workspace = path.join(dir, 'workspace')
    const notes = path.join(workspace, 'notes')
    for (const folder of [dir, workspace, notes]) {
      if (!(await lstat(folder)).isDirectory()) return false
    }
    const files = await readdir(notes, { withFileTypes: true })
    return files.some((file) => file.isFile() && localCompactNote('notes/' + file.name))
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT'
  }
}

/** The move has verified the files it copied. Leave local notes and any media still in use. */
export async function removeTransferredFiles(
  dir: string,
  keepMedia: boolean,
  prefix = '',
): Promise<boolean> {
  let left = false
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    const rel = prefix + entry.name
    const keep = entry.isDirectory()
      ? await removeTransferredFiles(full, keepMedia, rel + '/')
      : entry.isFile() &&
        (localCompactNote(rel) || (keepMedia && mediaKindOfName(entry.name) !== null))
    if (keep) left = true
    else await rm(full, { recursive: true, force: true })
  }
  return left
}
