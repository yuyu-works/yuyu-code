// Filesystem helpers for plugin job persistence, scratch files, and reference-image inputs.

import { randomBytes } from 'node:crypto'
import { lstat, mkdir, open, readdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { renameWithRetry } from '../storage'

export const JOB_ID_RE = /^job_[A-Za-z0-9_-]{8,64}$/

/** Flushes before the rename, so that a file in place is a whole one. Only the user can read it. */
export async function writeAtomic(filePath: string, data: string | Uint8Array): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${randomBytes(6).toString('hex')}.tmp`
  try {
    const file = await open(tmp, 'w', 0o600)
    try {
      await file.writeFile(data)
      await file.sync()
    } finally {
      await file.close()
    }
    await renameWithRetry(tmp, filePath)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}

/** One that cannot be removed now is tried again at the next start. */
export async function removeLeftover(file: string): Promise<void> {
  await rm(file, { force: true }).catch(() => {})
}

export async function readJsonSafe<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await readFile(filePath, 'utf8')
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

/**
 * Removes orphaned generated job directories under `<dir>/inputs/` that have no matching job
 * record, without following symlinks on either the `inputs` root or its child entries.
 */
export async function cleanupOrphanJobInputs(
  dir: string,
  knownJobs: ReadonlyMap<string, unknown>,
): Promise<void> {
  const inputsDir = path.join(dir, 'inputs')
  const dirStat = await lstat(inputsDir).catch(() => null)
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return
  const entries = await readdir(inputsDir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!JOB_ID_RE.test(entry.name) || knownJobs.has(entry.name)) continue
    if (entry.isSymbolicLink() || !entry.isDirectory()) continue
    const full = path.join(inputsDir, entry.name)
    const entryStat = await lstat(full).catch(() => null)
    if (!entryStat || entryStat.isSymbolicLink() || !entryStat.isDirectory()) continue
    await rm(full, { recursive: true, force: true }).catch(() => {})
  }
}
