// yuyu: Other editors do not share the Files pane's locks. Check the original through a
// second name while keeping the exported document continuously available.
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
  // Cloud providers can update metadata during a read without changing the bytes.
  for (let attempt = 0; attempt < 3; attempt++) {
    const read = await inspectOnce(file, relative, limit)
    if (read) return read
  }
  throw new HostError('unavailable', `Could not read a stable copy of ${relative}`)
}

async function inspectOnce(file: string, relative: string, limit: number) {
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
    if (!unchanged(info, await handle.stat())) return null
    const hash = createHash('sha256')
    const chunk = Buffer.allocUnsafe(Math.min(info.size, 64 * 1024))
    for (let left = info.size; left > 0;) {
      const { bytesRead } = await handle.read(chunk, 0, Math.min(left, chunk.length))
      if (!bytesRead) return null
      hash.update(chunk.subarray(0, bytesRead))
      left -= bytesRead
    }
    if (!unchanged(info, await lstat(file))) return null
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

// Some network drives and removable disks allow atomic rename but not hard links.
const LINK_UNSUPPORTED = new Set([
  'EPERM',
  'EACCES',
  'ENOTSUP',
  'EOPNOTSUPP',
  'ENOSYS',
  'EINVAL',
  'EMLINK',
  'EXDEV',
  'UNKNOWN',
])

/** Replace a file atomically, or withdraw a new picture during rollback. */
export async function retireExport(
  target: string,
  relative: string,
  platform: Platform,
  expected: { size: number; hash: string; mtime?: number },
  sameParent: () => Promise<boolean>,
  replacement?: string,
): Promise<void> {
  const saved = atomicWriteTempPathFor(target, platform)
  if (!(await sameParent())) throw exportConflict(relative)
  let linked = false
  try {
    if (replacement) {
      await link(target, saved)
      linked = true
    } else {
      await rename(target, saved)
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') throw exportConflict(relative)
    if (!replacement || !LINK_UNSUPPORTED.has(code ?? '')) throw error
  }

  let info: Stats
  try {
    const source = replacement && !linked ? target : saved
    const original = await inspectExport(source, relative, expected.size)
    info = original.info
    if (
      original.hash !== expected.hash ||
      info.size !== expected.size ||
      (expected.mtime !== undefined && info.mtimeMs !== expected.mtime) ||
      !(await sameParent())
    ) {
      throw exportConflict(relative)
    }
    if (replacement) {
      // A save by rename while we read the backup leaves the link pointing at the old file.
      if (!unchanged(info, await lstat(target))) throw exportConflict(relative)
      await rename(replacement, target)
    }
  } catch (error) {
    if (replacement) {
      if (linked) await unlink(saved).catch(() => {})
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw exportConflict(relative)
      throw error
    }
    // Keep the original if another writer reclaimed the name, or only a copy could be restored.
    if (await publish(saved, target).catch(() => false)) {
      const a = await lstat(saved).catch(() => null)
      const b = await lstat(target).catch(() => null)
      if (a?.ino && a.ino === b?.ino && a.dev === b.dev) await unlink(saved).catch(() => {})
    }
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw exportConflict(relative)
    throw error
  }
  if (replacement) {
    if (!linked) return
    // The rename changes ctime. Check the bytes again in case an editor kept writing to
    // the old inode. Keep the link on any doubt so those edits can still be recovered.
    const after = await inspectExport(saved, relative, expected.size).catch(() => null)
    if (
      !after ||
      after.info.dev !== info.dev ||
      after.info.ino !== info.ino ||
      after.hash !== expected.hash
    ) {
      throw exportConflict(relative)
    }
    info = after.info
  }
  const now = await lstat(saved).catch(() => null)
  if (now && unchanged(info, now)) await unlink(saved).catch(() => {})
  else if (replacement) throw exportConflict(relative)
}
