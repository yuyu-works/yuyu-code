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
