export class ThreadSubscriptions {
  private readonly deferred = new Map<string, string>()
  private readonly turns = new Map<string, string | null>()

  constructor(
    private readonly unsubscribe: (id: string) => Promise<void>,
    private readonly active: (id: string) => boolean,
    private readonly failed: (id: string) => void,
  ) {}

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
  }

  reopen(id: string): void {
    for (const [child, parent] of this.deferred) {
      if (parent === id) this.deferred.delete(child)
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
    void this.unsubscribe(id).catch(() => this.failed(id))
  }
}
