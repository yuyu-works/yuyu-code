import { execFile, type ExecFileException } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import type { Stats } from 'node:fs'
import { lstat, open, rename, unlink, type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import type { FileWritten } from '@shared/files'
import type { Platform } from '@shared/platform'

export interface FileWriteDeps {
  platform: Platform
  /** Overrides temp-file fchmod during atomic replacement, for tests. */
  chmodHandle?(handle: FileHandle, mode: number): Promise<void>
  /** Wraps the open FileHandle used during in-place writes, for tests. */
  wrapInPlaceHandle?(handle: FileHandle): InPlaceHandle
  /** Overrides macOS extended-attribute detection and migration during atomic replacement, for tests. */
  macosExtendedAttributes?: MacosExtendedAttributesOps
}

/** The version of a file read whole, to compare it with later. */
export const versionOf = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex')

// Windows refuses to replace a file another program holds open; a write in place still works.
const RENAME_REFUSED: ReadonlySet<string> = new Set(['EPERM', 'EACCES', 'EBUSY'])

const TEMP_CREATION_DENIED: ReadonlySet<string> = new Set(['EACCES', 'EPERM', 'EROFS'])

// Filesystems without POSIX mode support (e.g. WSL 9P shares, DrvFS without metadata, SMB/CIFS,
// FAT/exFAT, and some FUSE mounts) reject fchmod on a freshly written temporary file.
const CHMOD_UNSUPPORTED: ReadonlySet<string> = new Set([
  'EPERM',
  'ENOTSUP',
  'EOPNOTSUPP',
  'EINVAL',
  'ENOSYS',
])

/**
 * Restores POSIX mode bits on an open temporary file handle where supported. Windows has no POSIX
 * umask or permission bits and 9P/UNC redirectors reject fchmod, so it is skipped on win32; on
 * POSIX, unsupported-filesystem errors are ignored while real I/O errors propagate.
 */
export async function preserveFileMode(
  handle: { chmod(mode: number): Promise<void> },
  mode: number,
  platform: Platform,
): Promise<void> {
  if (platform === 'win32') return
  const bits = mode & 0o7777
  if (bits === 0) return
  try {
    await handle.chmod(bits)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code ?? ''
    if (!CHMOD_UNSUPPORTED.has(code)) throw error
  }
}

// Attached automatically by the macOS 13+ kernel to newly created files and immutable from
// user space, so its sole presence does not require seeding the replacement temp file from `real`.
const KERNEL_MANAGED_MACOS_XATTRS: ReadonlySet<string> = new Set(['com.apple.provenance'])

const MACOS_XATTR_TIMEOUT_MS = 30_000
const MACOS_XATTR_MAX_BUFFER = 4 * 1024 * 1024

// Error signatures emitted by `/usr/bin/xattr` on volumes without extended-attribute support
// (e.g. NFSv3 or FUSE mounts).
const XATTR_UNSUPPORTED_PATTERN =
  /\b(?:ENOTSUP|EOPNOTSUPP|ENOSYS)\b|\[Errno (?:45|78)\]|Operation not supported|Function not implemented/i

export type RunSystemCommand = (
  file: string,
  args: readonly string[],
  options: { timeoutMs: number; maxBuffer: number; env: NodeJS.ProcessEnv },
) => Promise<{ stdout: string; stderr: string }>

export interface MacosExtendedAttributesOps {
  /**
   * Returns whether `sourcePath` has extended attributes (Finder tags, resource forks, Finder
   * info, custom xattrs, etc.) that must be migrated onto the atomic replacement temp file.
   */
  hasExtendedAttributes(sourcePath: string): Promise<boolean>
  /**
   * Copies extended attributes from `sourcePath` onto the already-created `tempPath` without
   * replacing `tempPath`'s inode. Throws if attributes cannot be preserved safely.
   */
  copyExtendedAttributes(sourcePath: string, tempPath: string): Promise<void>
}

function runSystemCommand(
  file: string,
  args: readonly string[],
  options: { timeoutMs: number; maxBuffer: number; env: NodeJS.ProcessEnv },
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        encoding: 'utf8',
        timeout: options.timeoutMs,
        maxBuffer: options.maxBuffer,
        env: options.env,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          const err = error as ExecFileException & { stdout?: string; stderr?: string }
          err.stdout = stdout
          err.stderr = stderr
          reject(err)
          return
        }
        resolve({ stdout, stderr })
      },
    )
  })
}

/**
 * Parses `/usr/bin/xattr -s` output into attribute names that require migration onto a newly
 * created replacement file, excluding kernel-managed `com.apple.provenance`.
 */
export function parsePreservableMacosXattrs(stdout: string): string[] {
  return stdout
    .split('\n')
    .map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
    .filter((line) => line !== '' && !KERNEL_MANAGED_MACOS_XATTRS.has(line))
}

function isXattrUnsupportedError(error: unknown): boolean {
  const err = error as (NodeJS.ErrnoException & { stderr?: string }) | undefined
  const code = typeof err?.code === 'string' ? err.code : ''
  if (code === 'ENOTSUP' || code === 'EOPNOTSUPP' || code === 'ENOSYS') return true
  const detail = `${err?.stderr ?? ''}\n${err?.message ?? ''}`
  return XATTR_UNSUPPORTED_PATTERN.test(detail)
}

/**
 * macOS extended-attribute preservation helpers backed by `/usr/bin/xattr` and `/bin/cp`.
 * Using `/bin/cp -- src tmp` delegates to Apple's kernel-backed `fcopyfile(COPYFILE_XATTR)` so
 * arbitrarily large binary resource forks, Finder tag plists, FinderInfo, compressed files, and
 * kernel-protected attributes (such as `com.apple.macl`) are handled safely without `ARG_MAX`
 * limits or shell interpolation.
 */
export function createMacosExtendedAttributesOps(
  runCommand: RunSystemCommand = runSystemCommand,
): MacosExtendedAttributesOps {
  return {
    async hasExtendedAttributes(sourcePath: string): Promise<boolean> {
      try {
        const { stdout, stderr } = await runCommand('/usr/bin/xattr', ['-s', '--', sourcePath], {
          timeoutMs: MACOS_XATTR_TIMEOUT_MS,
          maxBuffer: MACOS_XATTR_MAX_BUFFER,
          env: { ...process.env, LC_ALL: 'C' },
        })
        if (stderr.trim() !== '') {
          throw new Error(`Failed to inspect macOS extended attributes: ${stderr.trim()}`)
        }
        return parsePreservableMacosXattrs(stdout).length > 0
      } catch (error) {
        if (isXattrUnsupportedError(error)) return false
        const detail =
          (error as { stderr?: string } | undefined)?.stderr?.trim() ||
          (error instanceof Error ? error.message : String(error))
        throw new Error(
          `Unable to inspect macOS extended attributes before replacing file: ${detail}`,
          { cause: error },
        )
      }
    },

    async copyExtendedAttributes(sourcePath: string, tempPath: string): Promise<void> {
      try {
        const { stderr } = await runCommand('/bin/cp', ['--', sourcePath, tempPath], {
          timeoutMs: MACOS_XATTR_TIMEOUT_MS,
          maxBuffer: MACOS_XATTR_MAX_BUFFER,
          env: { ...process.env, LC_ALL: 'C' },
        })
        if (stderr.trim() !== '') {
          throw new Error(`macOS extended attributes copy reported a warning: ${stderr.trim()}`)
        }
      } catch (error) {
        const detail =
          (error as { stderr?: string } | undefined)?.stderr?.trim() ||
          (error instanceof Error ? error.message : String(error))
        throw new Error(
          `Unable to preserve macOS extended attributes before replacing file: ${detail}`,
          { cause: error },
        )
      }
    },
  }
}

const DEFAULT_MACOS_XATTR_OPS = createMacosExtendedAttributesOps()

export interface InPlaceHandle {
  stat(): Promise<Pick<Stats, 'size'>>
  read(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ bytesRead: number }>
  write(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ bytesWritten: number }>
  truncate(len: number): Promise<void>
  sync(): Promise<void>
}

interface InPlaceOptions {
  /** Revalidate the file opened after waiting for another name of the same inode. */
  checkHandle?: (handle: FileHandle) => Promise<void>
  /** Refuse to modify a file unless all its bytes can be restored. */
  backupTooLarge?: () => Error
  /** Report a failed restore separately from the error that triggered it. */
  rollbackFailed?: () => Error
}

interface InPlaceBackup {
  bytes: Buffer
  complete: boolean
}

const BACKUP_CHUNK_BYTES = 64 * 1024

export async function readBytes(
  handle: Pick<InPlaceHandle, 'read'>,
  length: number,
): Promise<Buffer> {
  return readBytesAt(handle, 0, length)
}

export async function readBytesAt(
  handle: Pick<InPlaceHandle, 'read'>,
  position: number,
  length: number,
): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length)
  let filled = 0
  while (filled < length) {
    const { bytesRead } = await handle.read(buffer, filled, length - filled, position + filled)
    if (bytesRead === 0) break
    filled += bytesRead
  }
  return buffer.subarray(0, filled)
}

/** Writes all of `data` starting at `startOffset`, looping across short writes and failing on zero progress. */
export async function writeAll(
  handle: Pick<InPlaceHandle, 'write'>,
  data: Uint8Array,
  startOffset = 0,
): Promise<void> {
  if (!Number.isInteger(startOffset) || startOffset < 0) {
    throw new RangeError(`Invalid write start offset: ${startOffset}`)
  }
  let written = 0
  while (written < data.byteLength) {
    const remaining = data.byteLength - written
    const { bytesWritten } = await handle.write(data, written, remaining, startOffset + written)
    if (!Number.isInteger(bytesWritten) || bytesWritten <= 0 || bytesWritten > remaining) {
      throw new Error(
        bytesWritten === 0
          ? `Short write made no progress at offset ${startOffset + written} (${remaining} bytes remaining)`
          : `Invalid bytesWritten (${bytesWritten}) at offset ${startOffset + written} (${remaining} bytes remaining)`,
      )
    }
    written += bytesWritten
  }
}

/**
 * Captures the original bytes before an in-place overwrite, bounded by `maxBackupBytes`.
 * When the existing file exceeds the cap, captures only the prefix that `writeAll` will overwrite
 * so mid-write failures remain recoverable without unbounded memory use.
 */
async function readInPlaceBackup(
  handle: Pick<InPlaceHandle, 'stat' | 'read'>,
  writeLength: number,
  maxBackupBytes: number,
  options: InPlaceOptions,
): Promise<InPlaceBackup> {
  const before = await handle.stat()
  if (before.size <= maxBackupBytes) {
    const cap = maxBackupBytes + 1
    const firstLength = Math.min(before.size + 1, cap)
    const first = await readBytes(handle, firstLength)
    if (first.byteLength <= before.size) {
      return { bytes: first, complete: true }
    }
    if (first.byteLength >= cap) {
      return { bytes: first.subarray(0, Math.min(writeLength, first.byteLength)), complete: false }
    }
    const chunks: Buffer[] = [first]
    let total = first.byteLength
    while (total < cap) {
      const want = Math.min(BACKUP_CHUNK_BYTES, cap - total)
      const chunk = Buffer.allocUnsafe(want)
      const { bytesRead } = await handle.read(chunk, 0, want, total)
      if (bytesRead === 0) break
      chunks.push(chunk.subarray(0, bytesRead))
      total += bytesRead
    }
    const combined = Buffer.concat(chunks, total)
    if (total <= maxBackupBytes) {
      return { bytes: combined, complete: true }
    }
    return { bytes: combined.subarray(0, Math.min(writeLength, total)), complete: false }
  }
  if (options.backupTooLarge) throw options.backupTooLarge()
  const prefixLength = Math.min(writeLength, before.size)
  const bytes = prefixLength === 0 ? Buffer.alloc(0) : await readBytes(handle, prefixLength)
  return { bytes, complete: prefixLength > 0 && bytes.byteLength < prefixLength }
}

async function rollbackInPlace(
  handle: Pick<InPlaceHandle, 'stat' | 'write' | 'truncate' | 'sync'>,
  backup: InPlaceBackup,
  verifySize: boolean,
): Promise<void> {
  try {
    let needsFinalTruncate = backup.complete
    if (backup.complete) {
      const current = await handle.stat().catch(() => null)
      if (current !== null) {
        needsFinalTruncate = false
        if (current.size > backup.bytes.byteLength) {
          // Trim excess growth first so recovery has room even after ENOSPC.
          await handle.truncate(backup.bytes.byteLength).catch(() => {
            needsFinalTruncate = true
          })
        }
      }
    }
    await writeAll(handle, backup.bytes, 0)
    if (needsFinalTruncate) {
      await handle.truncate(backup.bytes.byteLength)
    }
  } finally {
    await handle.sync()
  }
  if (verifySize && backup.complete && (await handle.stat()).size !== backup.bytes.length) {
    throw new Error('Restored file size mismatch')
  }
}

/**
 * Overwrites an already-open file handle in place without pre-truncating: snapshots original bytes,
 * writes the full payload, trims any old tail only after all bytes land, syncs, verifies the synced
 * size on disk, and rolls back on failure. By default the original error takes precedence.
 */
export async function writeHandleInPlace(
  handle: InPlaceHandle,
  bytes: Uint8Array,
  maxBackupBytes: number,
  options: InPlaceOptions = {},
): Promise<FileWritten> {
  const backup = await readInPlaceBackup(handle, bytes.byteLength, maxBackupBytes, options)
  // The file may also have grown beyond the limit while we were reading it.
  if (!backup.complete && options.backupTooLarge) throw options.backupTooLarge()
  let truncated = false
  try {
    await writeAll(handle, bytes, 0)
    await handle.truncate(bytes.byteLength)
    truncated = true
    await handle.sync()
    const synced = await handle.stat()
    if (synced.size !== bytes.byteLength) {
      throw new Error(
        `In-place write size mismatch: expected ${bytes.byteLength} bytes, got ${synced.size}`,
      )
    }
    return { version: versionOf(bytes), size: synced.size }
  } catch (error) {
    if (backup.complete || !truncated) {
      try {
        await rollbackInPlace(handle, backup, !!options.rollbackFailed)
      } catch {
        if (options.rollbackFailed) throw options.rollbackFailed()
      }
    }
    throw error
  }
}

// Keep the handle open so its inode cannot be reused. A symlink to that inode
// is a different directory entry and must survive as well.
async function unlinkIfSameFile(at: string, handle: FileHandle): Promise<void> {
  const opened = await handle.stat({ bigint: true })
  const entry = await lstat(at, { bigint: true })
  if (opened.ino !== 0n && entry.isFile() && opened.dev === entry.dev && opened.ino === entry.ino) {
    await unlink(at)
  }
}

/** Writes `bytes` to a new file at `at`, which fails when anything is there, a link included. */
export async function writeNew(
  at: string,
  bytes: Uint8Array,
  options: { verifyBeforeUnlink?: boolean } = {},
): Promise<{ mtime: number; size: number }> {
  const handle = await open(at, 'wx', 0o666)
  let info: Stats
  try {
    await handle.writeFile(bytes)
    info = await handle.stat()
  } catch (error) {
    if (options.verifyBeforeUnlink) await unlinkIfSameFile(at, handle).catch(() => {})
    await handle.close().catch(() => {})
    if (!options.verifyBeforeUnlink) await unlink(at).catch(() => {})
    throw error
  }
  await handle.close()
  return { mtime: info.mtimeMs, size: info.size }
}

/**
 * Builds a short, fixed-length sibling temporary path in the same directory as `real` so atomic
 * replacement of long filenames (e.g. 236-255 chars/bytes) never exceeds filesystem filename
 * component limits.
 */
export function atomicWriteTempPathFor(
  real: string,
  platform: Platform = process.platform === 'win32' ? 'win32' : 'linux',
): string {
  const paths = platform === 'win32' ? path.win32 : path.posix
  return paths.join(paths.dirname(real), `.kettu-${randomBytes(8).toString('hex')}.kettu-tmp`)
}

// Watch events can give a slash-separated relative path instead of a basename.
export function isAtomicWriteTempName(name: string): boolean {
  return /(?:^|\/)\.kettu-[0-9a-f]{16}\.kettu-tmp$/.test(name)
}

function macosXattrs(deps: FileWriteDeps): MacosExtendedAttributesOps | null {
  if (deps.platform !== 'darwin') return null
  if (deps.macosExtendedAttributes) return deps.macosExtendedAttributes
  return process.platform === 'darwin' ? DEFAULT_MACOS_XATTR_OPS : null
}

/** Writes beside the file and renames over it, so a crash leaves one whole file or the other. */
export async function replaceFile(
  deps: FileWriteDeps,
  real: string,
  bytes: Buffer,
  mode: number,
  maxBackupBytes: number,
  options: InPlaceOptions & {
    check?: () => Promise<void>
    fallbackOnTempDenied?: boolean
    preserveOwner?: Pick<Stats, 'uid' | 'gid'>
  } = {},
): Promise<FileWritten> {
  const { check, preserveOwner } = options
  const temp = atomicWriteTempPathFor(real, deps.platform)
  const fileMode = mode & 0o7777
  const xattrOps = macosXattrs(deps)
  const preserveXattrs = xattrOps !== null && (await xattrOps.hasExtendedAttributes(real))
  // When seeding macOS extended attributes onto the temporary file, keep it owner-writable even
  // if the source is read-only (e.g. 0o444); `preserveFileMode` restores `fileMode` before sync.
  const openMode = preserveXattrs ? (fileMode || 0o666) | 0o600 : fileMode || 0o666
  const fallback = async (): Promise<FileWritten> => {
    await check?.()
    return writeInPlace(deps, real, bytes, maxBackupBytes, options)
  }
  let handle: FileHandle
  try {
    handle = await open(temp, 'wx', openMode)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code ?? ''
    if (options.fallbackOnTempDenied && TEMP_CREATION_DENIED.has(code)) return fallback()
    throw error
  }
  try {
    // A new file can inherit its directory's group instead of the writer's.
    if (preserveOwner) {
      const { uid, gid } = await handle.stat()
      if (uid !== preserveOwner.uid || gid !== preserveOwner.gid) {
        await handle.close()
        await unlink(temp)
        return fallback()
      }
    }
    if (preserveXattrs && xattrOps) {
      if (((await handle.stat()).mode & 0o600) !== 0o600) {
        await preserveFileMode(handle, openMode, deps.platform)
      }
      await xattrOps.copyExtendedAttributes(real, temp)
      const [handleInfo, tempInfo] = await Promise.all([handle.stat(), lstat(temp)])
      if (
        !tempInfo.isFile() ||
        tempInfo.ino !== handleInfo.ino ||
        tempInfo.dev !== handleInfo.dev
      ) {
        throw new Error(
          `Temporary file identity changed while preserving extended attributes: ${temp}`,
        )
      }
      await handle.truncate(0)
      await writeAll(handle, bytes, 0)
    } else {
      await handle.writeFile(bytes)
    }
    // The mode given to open is reduced by the umask.
    const chmodTarget = deps.chmodHandle
      ? { chmod: (nextMode: number) => deps.chmodHandle!(handle, nextMode) }
      : handle
    await preserveFileMode(chmodTarget, fileMode, deps.platform)
    await handle.sync()
  } catch (error) {
    await handle.close().catch(() => {})
    await unlink(temp).catch(() => {})
    throw error
  }
  await handle.close()
  try {
    await check?.()
    await rename(temp, real)
  } catch (error) {
    await unlink(temp).catch(() => {})
    const code = (error as NodeJS.ErrnoException | undefined)?.code ?? ''
    if (deps.platform !== 'win32' || !RENAME_REFUSED.has(code)) throw error
    return fallback()
  }
  return { version: versionOf(bytes), size: bytes.length }
}

export async function writeInPlace(
  deps: FileWriteDeps,
  real: string,
  bytes: Buffer,
  maxBackupBytes: number,
  options: InPlaceOptions = {},
): Promise<FileWritten> {
  const rawHandle = await open(real, 'r+')
  const handle: InPlaceHandle = deps.wrapInPlaceHandle
    ? deps.wrapInPlaceHandle(rawHandle)
    : rawHandle
  let written: FileWritten
  try {
    if (options.checkHandle) await options.checkHandle(rawHandle)
    written = await writeHandleInPlace(handle, bytes, maxBackupBytes, options)
  } catch (error) {
    await rawHandle.close().catch(() => {})
    throw error
  }
  await rawHandle.close()
  return written
}
