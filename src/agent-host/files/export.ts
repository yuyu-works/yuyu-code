// yuyu: Project exports share the Files pane's locks. Other editors do not, so check the
// entry we actually displaced and publish only if its name is still free.
import { createHash } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { copyFile, link, lstat, open, rename, unlink } from 'node:fs/promises'
import type { Platform } from '@shared/platform'
import { HostError, invalidParams } from '../errors'
import { t } from '../i18n'
import { atomicWriteTempPathFor } from './write'

export interface ExportStamp {
  mtime: number
  size: number
  hash: string
  parent: string
}

export function exportConflict(relative: string): HostError {
  return new HostError('conflict', t('files.changedSinceRead', { path: relative }))
}

function unchanged(before: Stats, after: Stats): boolean {
  return (
    after.isFile() &&
    after.dev === before.dev &&
    after.ino === before.ino &&
    after.size === before.size &&
    after.ctimeMs === before.ctimeMs &&
    after.mtimeMs === before.mtimeMs
  )
}

/** Never follow a replacement link or read more than the last export's recorded length. */
export async function inspectExport(file: string, relative: string, limit: number) {
  const info = await lstat(file)
  if (!info.isFile()) {
    throw invalidParams(
      t('files.notFile', { path: relative }),
      info.isDirectory() ? { reason: 'is_directory' } : undefined,
    )
  }
  if (info.size > limit) return { info, hash: '' }
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    if (!unchanged(info, await handle.stat())) throw exportConflict(relative)
    const hash = createHash('sha256')
    const chunk = Buffer.allocUnsafe(Math.min(info.size, 64 * 1024))
    for (let left = info.size; left > 0; ) {
      const { bytesRead } = await handle.read(chunk, 0, Math.min(left, chunk.length))
      if (!bytesRead) throw exportConflict(relative)
      hash.update(chunk.subarray(0, bytesRead))
      left -= bytesRead
    }
    if (!unchanged(info, await lstat(file))) throw exportConflict(relative)
    return { info, hash: hash.digest('hex') }
  } finally {
    await handle.close()
  }
}

/** No rename over a concurrent save. Network drives may not support hard links. */
async function publish(source: string, target: string): Promise<boolean> {
  try {
    await link(source, target)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw error
    if (!(await lstat(source)).isFile()) throw error
    await copyFile(source, target, constants.COPYFILE_EXCL)
    return false
  }
}

/**
 * Keep the displaced entry until its contents are known and the new file, if any, is in place.
 * If an editor reclaimed the name during recovery, leave both copies intact.
 */
export async function retireExport(
  target: string,
  relative: string,
  platform: Platform,
  expected: { size: number; hash: string; mtime?: number },
  sameParent: () => Promise<boolean>,
  replacement?: string,
): Promise<void> {
  const saved = atomicWriteTempPathFor(target, platform) + '.original'
  if (!(await sameParent())) throw exportConflict(relative)
  try {
    await rename(target, saved)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw exportConflict(relative)
    throw error
  }
  let info: Stats
  try {
    const moved = await inspectExport(saved, relative, expected.size)
    info = moved.info
    if (
      moved.hash !== expected.hash ||
      info.size !== expected.size ||
      (expected.mtime !== undefined && info.mtimeMs !== expected.mtime) ||
      !(await sameParent())
    ) {
      throw exportConflict(relative)
    }
    if (replacement) await publish(replacement, target)
  } catch (error) {
    // Keep the original if another writer reclaimed the name, or only a copy could be restored.
    if (await publish(saved, target).catch(() => false)) {
      const a = await lstat(saved).catch(() => null)
      const b = await lstat(target).catch(() => null)
      if (a?.ino && a.ino === b?.ino && a.dev === b.dev) await unlink(saved).catch(() => {})
    }
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw exportConflict(relative)
    throw error
  }
  const now = await lstat(saved).catch(() => null)
  if (now && unchanged(info, now)) await unlink(saved).catch(() => {})
}
