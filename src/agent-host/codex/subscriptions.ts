import type { RpcPeer } from './rpc'

// Only confirmed releases can make a loaded thread eligible for an idle stop. Forgetting an
// old entry just makes that check more conservative.
const RELEASE_LIMIT = 2048
const STALE_MS = 5 * 60_000

export class ThreadSubscriptions {
  private readonly released = new Map<string, { at?: number }>()
  private readonly deferred = new Map<string, string>()
  private readonly turns = new Map<string, string | null>()

  constructor(
    private readonly unsubscribe: (id: string) => Promise<{ status?: string }>,
    private readonly active: (id: string) => boolean,
    private readonly failed: (id: string) => void,
  ) {}

  get busy(): boolean {
    return this.turns.size > 0 || this.deferred.size > 0
  }

  // A worker can spawn another child after the root's thread/closed. The spawn receipt can
  // also precede turn/started, so leave a pending child alone until its first turn settles.
  spawned(parent: string, id: string, starting: boolean): void {
    if (starting && !this.turns.has(id)) this.turns.set(id, null)
    const root = this.deferred.get(parent)
    if (root) this.deferred.set(id, root)
  }

  started(id: string, turnId: string): void {
    this.turns.set(id, turnId)
  }

  completed(id: string, turnId: string): void {
    const current = this.turns.get(id)
    if (current === turnId || current === null) this.turns.delete(id)
    this.flush(id)
  }

  closed(id: string): void {
    this.turns.delete(id)
    this.deferred.delete(id)
    this.released.delete(id)
  }

  reopen(id: string): void {
    this.released.delete(id)
    this.deferred.delete(id)
    for (const [child, parent] of this.deferred) {
      if (parent === id) this.deferred.delete(child)
    }
  }

  async release(id: string): Promise<void> {
    const entry: { at?: number } = {}
    this.released.delete(id)
    this.released.set(id, entry)
    if (this.released.size > RELEASE_LIMIT) this.released.delete(this.released.keys().next().value!)
    const result = await this.unsubscribe(id)
    if (result?.status === 'unsubscribed' || result?.status === 'notSubscribed') {
      entry.at = Date.now()
    }
  }

  // A child has its own subscription, even when its parent has already closed. Do not hold
  // up an immediate resume of the parent on a child's final turn or unsubscribe RPC.
  releaseChild(parent: string, child: string): void {
    this.deferred.set(child, parent)
    this.flush(child)
  }

  flush(id: string): void {
    if (!this.deferred.has(id) || this.turns.has(id) || this.active(id)) return
    this.deferred.delete(id)
    void this.release(id).catch(() => this.failed(id))
  }

  async idle(rpc: RpcPeer): Promise<boolean> {
    const signal = AbortSignal.timeout(5000)
    const seen = new Set<string>()
    let cursor: string | null = null
    do {
      const page: { data: string[]; nextCursor: string | null } = await rpc.request(
        'thread/loaded/list',
        cursor ? { cursor } : {},
        undefined,
        signal,
      )
      if (!Array.isArray(page.data)) return false
      for (const threadId of page.data) {
        const entry = this.released.get(threadId)
        if (entry?.at === undefined || Date.now() - entry.at <= STALE_MS) return false
        const { data } = await rpc.request<{ data: unknown[] }>(
          'thread/backgroundTerminals/list',
          { threadId },
          undefined,
          signal,
        )
        if (!Array.isArray(data) || data.length || this.released.get(threadId) !== entry)
          return false
      }
      cursor = page.nextCursor
      if (cursor === null) return true
      if (typeof cursor !== 'string' || !cursor || seen.has(cursor)) return false
      seen.add(cursor)
    } while (!signal.aborted)
    return false
  }
}
