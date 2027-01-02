import {
  getViewAttention,
  isUserPresent,
  subscribeViewAttention,
  type ViewAttention,
} from './view-attention'

export const USAGE_REFRESH_INTERVAL_MS: Record<Exclude<ViewAttention, 'hidden'>, number> = {
  active: 10_000,
  unfocused: 60_000,
  away: 10 * 60_000,
}

type Host = string | null
export type UsageReadKind = 'manual' | 'auto'

interface Read {
  kind: UsageReadKind
  finishedAt: number | null
  pending: UsageReadKind | null
  away?: boolean
  immediate?: boolean
  cancel?: () => void
}

/** Paces automatic usage reads by view attention, separately for each computer. */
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

  /** Records a read fulfilled outside this instance without clobbering an active or pending one. */
  note(hostId: Host, kind: UsageReadKind): void {
    const current = this.reads.get(hostId)
    if (current && (current.finishedAt === null || current.pending !== null)) return
    this.reads.set(hostId, { kind, finishedAt: this.now(), pending: null })
  }

  changed(hostId: Host): void {
    const read: Read = this.reads.get(hostId) ?? { kind: 'manual', finishedAt: 0, pending: null }
    this.reads.set(hostId, read)
    read.pending ??= 'auto'
    if (!isUserPresent()) read.away = true
    this.schedule(hostId, read)
  }

  /** A sync can finish before or after its change notice arrives. */
  flush(hostId: Host): void {
    const read = this.reads.get(hostId)
    if (!read) return
    read.kind = 'manual'
    read.immediate = true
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
    const attention = getViewAttention()
    if (attention === 'hidden') {
      read.cancel = subscribeViewAttention((next) => {
        if (next !== 'hidden') check()
      })
      return
    }
    if (attention === 'away') read.away = true
    const interval = USAGE_REFRESH_INTERVAL_MS[attention]
    const returned = Boolean(read.away) && isUserPresent()
    const spaced =
      read.finishedAt > 0 &&
      read.pending === 'auto' &&
      !read.immediate &&
      !returned &&
      (read.kind === 'auto' || attention !== 'active')
    const wait = spaced ? read.finishedAt + interval - this.now() : 0
    if (wait <= 0 || wait > interval) {
      const kind = read.pending
      read.pending = null
      read.away = false
      read.immediate = false
      this.refresh(hostId, kind)
      return
    }
    const timer = setTimeout(check, wait)
    const unsub = subscribeViewAttention(() => check())
    read.cancel = () => {
      clearTimeout(timer)
      unsub()
    }
  }
}
