// Tracks durable time windows when main-process secret decryption or managed plugin job requests
// are active so raw native crash dumps created during those windows are never bundled or uploaded.

import { randomUUID } from 'node:crypto'
import { readJsonFile, writeFileAtomic } from './json-file'

export interface SensitiveDumpWindow {
  id: string
  start: number
  end: number | null
}

/** How long to retain closed window markers so recent crash dumps stay excluded. */
const RETAIN_MS = 7 * 24 * 60 * 60_000
/** Maximum retained entries to bound disk usage. */
const MAX_WINDOWS = 200
/** Grace window before start / after end to account for minidump write and clock skew. */
const BEFORE_PAD_MS = 2_000
const AFTER_PAD_MS = 30_000

function isValidWindow(value: unknown): value is SensitiveDumpWindow {
  if (!value || typeof value !== 'object') return false
  const { id, start, end } = value as SensitiveDumpWindow
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    typeof start === 'number' &&
    Number.isFinite(start) &&
    (end === null || (typeof end === 'number' && Number.isFinite(end)))
  )
}

export function overlapsSensitiveWindow(
  mtimeMs: number,
  windows: readonly SensitiveDumpWindow[],
): boolean {
  for (const win of windows) {
    if (mtimeMs < win.start - BEFORE_PAD_MS) continue
    if (win.end === null || mtimeMs <= win.end + AFTER_PAD_MS) return true
  }
  return false
}

export class SensitiveDumpGuard {
  private tail = Promise.resolve()

  constructor(
    private readonly filePath: string,
    private readonly now: () => number = Date.now,
  ) {}

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const work = this.tail.then(task, task)
    this.tail = work.then(
      () => {},
      () => {},
    )
    return work
  }

  private async readStored(): Promise<SensitiveDumpWindow[]> {
    const read = await readJsonFile(this.filePath)
    if (read.kind !== 'ok' || !Array.isArray(read.value)) return []
    return read.value.filter(isValidWindow)
  }

  private prune(list: SensitiveDumpWindow[], now: number): SensitiveDumpWindow[] {
    const kept = list.filter((w) => w.end === null || now - w.end <= RETAIN_MS)
    return kept.length > MAX_WINDOWS ? kept.slice(kept.length - MAX_WINDOWS) : kept
  }

  /**
   * Durably records an open sensitive window BEFORE any secret is decrypted or transmitted.
   * If the process crashes before the returned closer runs, `end` stays `null` on disk, so
   * any crash dump written at or after `start` is excluded from report bundles.
   */
  enter(): Promise<() => Promise<void>> {
    return this.serialize(async () => {
      const id = randomUUID()
      const now = this.now()
      const list = this.prune(await this.readStored(), now)
      list.push({ id, start: now, end: null })
      await writeFileAtomic(this.filePath, JSON.stringify(list), 0o600)
      let closed = false
      return async () => {
        if (closed) return
        closed = true
        await this.serialize(async () => {
          const endNow = this.now()
          const current = this.prune(await this.readStored(), endNow)
          const found = current.find((w) => w.id === id)
          if (found) found.end = endNow
          await writeFileAtomic(this.filePath, JSON.stringify(current), 0o600)
        })
      }
    })
  }

  async withWindow<T>(fn: () => Promise<T>): Promise<T> {
    const exit = await this.enter()
    try {
      return await fn()
    } finally {
      await exit().catch(() => {})
    }
  }

  windows(): Promise<SensitiveDumpWindow[]> {
    return this.serialize(async () => this.prune(await this.readStored(), this.now()))
  }
}
