import { isPageHidden, subscribePageVisibility } from './page-visibility'

const USAGE_CHANGE_INTERVAL_MS = 10_000

type Host = string | null

interface Read {
  /** A read in progress has no deadline yet. */
  due: number | null
  pending: 'auto' | 'manual' | null
  cancel?: () => void
}

/** Keeps a trailing usage change per computer, timed from the last completed read. */
export class UsageRefresh {
  private readonly reads = new Map<Host, Read>()

  constructor(
    private readonly refresh: (hostId: Host) => void,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Any new read covers earlier changes, including when the user asks directly. */
  start(hostId: Host): () => boolean {
    this.reads.get(hostId)?.cancel?.()
    const read: Read = { due: null, pending: null }
    this.reads.set(hostId, read)
    return () => {
      if (this.reads.get(hostId) !== read) return false
      read.due = this.now() + USAGE_CHANGE_INTERVAL_MS
      this.schedule(hostId, read)
      return true
    }
  }

  changed(hostId: Host): void {
    const read: Read = this.reads.get(hostId) ?? { due: 0, pending: null }
    this.reads.set(hostId, read)
    read.pending ??= 'auto'
    this.schedule(hostId, read)
  }

  /** A manual log sync need not wait out the interval for the changes it produced. */
  flush(hostId: Host): void {
    const read = this.reads.get(hostId)
    if (!read?.pending) return
    read.pending = 'manual'
    read.cancel?.()
    read.cancel = undefined
    this.schedule(hostId, read)
  }

  clear(): void {
    for (const read of this.reads.values()) read.cancel?.()
    this.reads.clear()
  }

  private schedule(hostId: Host, read: Read): void {
    if (!read.pending || read.due === null || read.cancel) return
    const check = (): void => {
      read.cancel?.()
      read.cancel = undefined
      this.schedule(hostId, read)
    }
    if (isPageHidden()) {
      read.cancel = subscribePageVisibility((hidden) => {
        if (!hidden) check()
      })
      return
    }
    const wait = read.due - this.now()
    if (read.pending === 'manual' || wait <= 0 || wait > USAGE_CHANGE_INTERVAL_MS) {
      read.pending = null
      this.refresh(hostId)
      return
    }
    const timer = setTimeout(check, wait)
    read.cancel = () => clearTimeout(timer)
  }
}
