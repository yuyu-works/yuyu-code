import { createHash, type Hash } from 'node:crypto'
import type { Stats } from 'node:fs'
import { open, stat, type FileHandle } from 'node:fs/promises'
import type { FileReadResult } from '@shared/remote/streams'

/** Check the path before opening it, then let the caller check the actual handle. */
export async function openDownload(
  path: string,
): Promise<{ kind: 'opened'; handle: FileHandle } | Exclude<FileReadResult, { kind: 'granted' }>> {
  try {
    const info = await stat(path)
    if (info.isDirectory()) return { kind: 'is_directory' }
    if (!info.isFile()) return { kind: 'not_found' }
    return { kind: 'opened', handle: await open(path, 'r') }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    return { kind: code === 'EACCES' || code === 'EPERM' ? 'forbidden' : 'not_found' }
  }
}

export class FileChanged extends Error {}
export const SAMPLE_BYTES = 64 * 1024

export function downloadStat(path: string): Promise<Stats> {
  return stat(path).catch((error) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new FileChanged()
    throw error
  })
}

interface PendingFile {
  path: string
  initial: Stats
  hash: Hash
  /** No other request can take this position until the stream ends. */
  next: number | null
}

interface FilePart {
  hash: Hash
  finish?: (cancelled: () => boolean) => Promise<void>
  close(sent: boolean): void
}

/** Keep the latest download of each path across a device's separate range requests. */
export class DownloadChecks {
  private readonly files = new Set<PendingFile>()

  clear(): void {
    this.files.clear()
  }

  begin(
    path: string,
    handle: FileHandle,
    info: Stats,
    start: number,
    length: number,
  ): FilePart | undefined {
    let file: PendingFile | undefined
    if (start === 0) {
      // A phone may resample the beginning between two parts of an already open download.
      if (length <= SAMPLE_BYTES && length !== info.size) return
      // A phone that stopped between parts had no active stream to cancel.
      for (const old of this.files) if (old.path === path) this.files.delete(old)
      if (this.files.size >= 8) this.files.delete(this.files.values().next().value!)
      file = { path, initial: info, hash: createHash('sha256'), next: null }
      this.files.add(file)
    } else {
      file = [...this.files].find(
        (entry) =>
          entry.next === start &&
          entry.path === path &&
          entry.initial.dev === info.dev &&
          entry.initial.ino === info.ino,
      )
      if (!file) return
      file.next = null
    }
    const end = start + length
    const last = end === file.initial.size
    return {
      hash: file.hash,
      finish: last ? (cancelled) => verifyDownload(file, handle, cancelled) : undefined,
      close: (sent) => {
        if (!sent || end >= file.initial.size) this.files.delete(file)
        else file.next = end
      },
    }
  }
}

async function verifyDownload(
  { path, initial, hash }: PendingFile,
  handle: FileHandle,
  cancelled: () => boolean,
): Promise<void> {
  const current = await downloadStat(path)
  if (current.dev !== initial.dev || current.ino !== initial.ino || current.size < initial.size)
    throw new FileChanged()
  if (current.size === initial.size) {
    if (current.mtimeMs !== initial.mtimeMs) throw new FileChanged()
    return
  }

  // All sent bytes precede this pass. Compare that entire prefix once, ignoring later appends.
  const check = createHash('sha256')
  const buffer = Buffer.allocUnsafe(Math.min(1024 * 1024, initial.size))
  for (let at = 0; at < initial.size;) {
    if (cancelled()) return
    const length = Math.min(buffer.length, initial.size - at)
    const { bytesRead } = await handle.read(buffer, 0, length, at)
    if (cancelled()) return
    if (!bytesRead) throw new FileChanged()
    check.update(buffer.subarray(0, bytesRead))
    at += bytesRead
  }
  if (!hash.digest().equals(check.digest())) throw new FileChanged()
}
