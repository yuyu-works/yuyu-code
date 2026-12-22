// Tracks durable time windows when main-process secret decryption or managed plugin job requests
// are active so raw native crash dumps created during those windows are never bundled or uploaded.

import { randomUUID } from 'node:crypto'
import {
  SENSITIVE_DUMP_AFTER_PAD_MS,
  SENSITIVE_DUMP_BEFORE_PAD_MS,
} from '@shared/log/report-bundle'
import { readJsonFile, writeFileAtomic } from './json-file'

export interface SensitiveDumpWindow {
  id: string
  start: number
  end: number | null
}

type ClosedWindow = SensitiveDumpWindow & { end: number }

/** How long to retain closed window markers so recent crash dumps stay excluded. */
const RETAIN_MS = 7 * 24 * 60 * 60_000
/** Maximum retained entries to bound disk usage. */
const MAX_WINDOWS = 200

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

const isClosed = (window: SensitiveDumpWindow): window is ClosedWindow => window.end !== null

/** One window over two, which excludes at least what they did. */
function join(first: ClosedWindow, second: ClosedWindow): ClosedWindow {
  return { ...first, end: Math.max(first.end, second.end) }
}

export class SensitiveDumpGuard {
  private tail = Promise.resolve()
  /** The windows this run opened. One another run left open ended with that run. */
  private readonly own = new Set<string>()
  private readonly startedAt: number

  constructor(
    private readonly filePath: string,
    private readonly now: () => number = Date.now,
  ) {
    this.startedAt = now()
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const work = this.tail.then(task, task)
    this.tail = work.then(
      () => {},
      () => {},
    )
    return work
  }

  private async readStored(now: number): Promise<SensitiveDumpWindow[]> {
    const read = await readJsonFile(this.filePath)
    if (read.kind === 'missing') return []
    // Which dumps a damaged record was about is unknown, so it is about every one so far.
    if (read.kind !== 'ok' || !Array.isArray(read.value) || !read.value.every(isValidWindow)) {
      return [{ id: randomUUID(), start: 0, end: now }]
    }
    return read.value.map((window) =>
      isClosed(window) || this.own.has(window.id)
        ? window
        : { ...window, end: Math.max(window.start, this.startedAt) },
    )
  }

  /** Drops windows that are too old to matter, and joins others rather than lose one. */
  private prune(list: SensitiveDumpWindow[], now: number): SensitiveDumpWindow[] {
    const closed: ClosedWindow[] = []
    const recent = list.filter(isClosed).filter((window) => now - window.end <= RETAIN_MS)
    for (const window of recent.sort((a, b) => a.start - b.start)) {
      const last = closed.at(-1)
      // Nothing fits between two windows whose pads meet.
      const meets =
        last &&
        window.start - last.end <= SENSITIVE_DUMP_BEFORE_PAD_MS + SENSITIVE_DUMP_AFTER_PAD_MS
      if (meets) closed.push(join(closed.pop()!, window))
      else closed.push(window)
    }
    while (closed.length > MAX_WINDOWS) closed.unshift(join(closed.shift()!, closed.shift()!))
    return [...closed, ...list.filter((window) => !isClosed(window))]
  }

  /**
   * Durably records an open sensitive window BEFORE any secret is decrypted or transmitted.
   * If the process crashes before the returned closer runs, `end` stays `null` on disk, so
   * any crash dump written from `start` until the app runs again is excluded from report bundles.
   */
  enter(): Promise<() => Promise<void>> {
    return this.serialize(async () => {
      const id = randomUUID()
      const now = this.now()
      const list = this.prune(await this.readStored(now), now)
      list.push({ id, start: now, end: null })
      this.own.add(id)
      await writeFileAtomic(this.filePath, JSON.stringify(list), 0o600)
      let closed = false
      return async () => {
        if (closed) return
        closed = true
        await this.serialize(async () => {
          const endNow = this.now()
          const current = await this.readStored(endNow)
          const found = current.find((w) => w.id === id)
          if (found) found.end = endNow
          await writeFileAtomic(this.filePath, JSON.stringify(this.prune(current, endNow)), 0o600)
          this.own.delete(id)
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
    return this.serialize(async () => {
      const now = this.now()
      return this.prune(await this.readStored(now), now)
    })
  }
}
