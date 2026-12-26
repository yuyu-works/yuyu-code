// Keeps a damaged JSON file untouched under a `.corrupt-` copy before any replacement write.

import { copyFile, link, open, rename, rm } from 'node:fs/promises'
import path from 'node:path'

const RETRYABLE = new Set(['EPERM', 'EACCES', 'EBUSY'])

/** Renames `from` to `to`, retrying briefly when Windows scanners or indexers hold a handle. */
export async function renameWithRetry(from: string, to: string): Promise<void> {
  // On Windows a scanner or indexer can hold the target open for a moment.
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? ''
      if (attempt >= 4 || !RETRYABLE.has(code)) throw error
      await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)))
    }
  }
}

/** The file name a corrupt file is moved to, safe on every platform. */
export function corruptName(file: string, at: number): string {
  const stamp = new Date(at).toISOString().replace(/[:.]/g, '-')
  return `${file}.corrupt-${stamp}.json`
}

/** A file that did not all read. */
export interface DamagedFile {
  /** Where the file is kept as it was. */
  backup: string
  /** The records that did not read, or null when the file gave nothing at all. */
  records: readonly unknown[] | null
}

export interface DamagedOriginalOptions {
  file: string
  log: (level: 'info' | 'warn' | 'error', message: string) => void
  onDamaged?: (damaged: DamagedFile) => Promise<boolean>
  now?: () => number
}

/** Gives `file` a second name, or copies it where the file system takes no hard link. */
async function keepAs(file: string, copy: string): Promise<void> {
  try {
    await link(file, copy)
    return
  } catch (error) {
    // Once the file is gone, a write can no longer lose anything.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
  }
  const tmp = `${copy}.tmp`
  try {
    await copyFile(file, tmp)
    const handle = await open(tmp, 'r+')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
    await renameWithRetry(tmp, copy)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}

/** Keeps a file that did not all read as it was, before what did read is written over it. */
export class DamagedOriginal {
  /** What did not read, until the file is kept under the name it gives. */
  private owed: DamagedFile | null = null
  /** Whether what did not read was told, and is on the disk. */
  private told = false

  constructor(private readonly options: DamagedOriginalOptions) {}

  /** Whether the damaged original has not been copied aside yet. */
  get pending(): boolean {
    return this.owed !== null
  }

  /** Tells what did not read, and returns the name `keep` gives the copy. */
  async found(records: readonly unknown[] | null): Promise<string> {
    const { file, log, now } = this.options
    const backup = corruptName(file, (now ?? Date.now)())
    const name = path.basename(file)
    log(
      'error',
      `${records ? `${records.length} of the records in ${name}` : name} could not be read; the file as it was goes to ${path.basename(backup)}`,
    )
    await this.owe({ backup, records })
    return backup
  }

  /** Makes the copy when one is owed. While this rejects, the file must not be written. */
  async keep(): Promise<void> {
    if (this.owed === null) return
    if (!(await this.tell())) throw new Error('what did not read in it could not be written down')
    await keepAs(this.options.file, this.owed.backup)
    this.owed = null
  }

  /** Moves a file that gave nothing to `backup`; false leaves it there, for `keep` to copy. */
  async move(backup: string): Promise<boolean> {
    if (!(await this.owe({ backup, records: null }))) return false
    await rename(this.options.file, backup)
    this.owed = null
    return true
  }

  private owe(damaged: DamagedFile): Promise<boolean> {
    this.owed = damaged
    this.told = false
    return this.tell()
  }

  private async tell(): Promise<boolean> {
    const { onDamaged } = this.options
    if (!this.told && this.owed) this.told = onDamaged ? await onDamaged(this.owed) : true
    return this.told
  }
}
