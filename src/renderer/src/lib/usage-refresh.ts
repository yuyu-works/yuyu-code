import { isPageHidden, subscribePageVisibility } from './page-visibility'

const USAGE_CHANGE_INTERVAL_MS = 10_000

type Host = string | null
export type UsageReadKind = 'manual' | 'auto'

interface Read {
  kind: UsageReadKind
  finishedAt: number | null
  pending: UsageReadKind | null
  cancel?: () => void
}

/** Only consecutive automatic reads are spaced out, separately for each computer. */
export class UsageRefresh {
  private readonly reads = new Map<Host, Read>()

  constructor(
    private readonly refresh: (hostId: Host, kind: UsageReadKind) => void,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Any new read covers earlier changes, including when the user asks directly. */
  start(hostId: Host, kind: UsageReadKind): () => boolean {
    this.reads.get(hostId)?.cancel?.()
    const read: Read = { kind, finishedAt: null, pending: null }
    this.reads.set(hostId, read)
    return () => {
      if (this.reads.get(hostId) !== read) return false
      read.finishedAt = this.now()
      this.schedule(hostId, read)
      return true
    }
  }

  changed(hostId: Host): void {
    const read: Read = this.reads.get(hostId) ?? { kind: 'manual', finishedAt: 0, pending: null }
    this.reads.set(hostId, read)
    read.pending ??= 'auto'
    this.schedule(hostId, read)
  }

  /** A sync can finish before or after its change notice arrives. */
  flush(hostId: Host): void {
    const read = this.reads.get(hostId)
    if (!read) return
    read.kind = 'manual'
    if (!read.pending) return
    read.pending = 'manual'
    read.cancel?.()
    read.cancel = undefined
    this.schedule(hostId, read)
  }

  isReading(hostId: Host): boolean {
    return this.reads.get(hostId)?.finishedAt === null
  }

  /** A partial answer cannot make the whole page fresh while another is outstanding. */
  hasOutstanding(except?: Host): boolean {
    for (const [hostId, read] of this.reads) {
      if (read.pending || (hostId !== except && read.finishedAt === null)) return true
    }
    return false
  }

  clear(): void {
    for (const read of this.reads.values()) read.cancel?.()
    this.reads.clear()
  }

  private schedule(hostId: Host, read: Read): void {
    if (!read.pending || read.finishedAt === null || read.cancel) return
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
    const wait = read.kind === 'auto' ? read.finishedAt + USAGE_CHANGE_INTERVAL_MS - this.now() : 0
    if (wait <= 0 || wait > USAGE_CHANGE_INTERVAL_MS) {
      const kind = read.pending
      read.pending = null
      this.refresh(hostId, kind)
      return
    }
    const timer = setTimeout(check, wait)
    read.cancel = () => clearTimeout(timer)
  }
}
