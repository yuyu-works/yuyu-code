const DRAIN_WAIT_MS = 1_000

/** Preserve control order through a wake or handoff. */
export class ControlWrites {
  private barrier: Promise<void> | null = null
  private readonly pending = new Set<Promise<void>>()

  send(run: () => Promise<void>, after?: Promise<unknown>): Promise<void> {
    const barrier = this.barrier
    let next: Promise<void>
    if (barrier || after) {
      const wait = barrier && after ? Promise.allSettled([barrier, after]) : (barrier ?? after!)
      next = wait.then(run, run)
      const settled = next.then(
        () => {
          if (this.barrier === settled) this.barrier = null
        },
        () => {
          if (this.barrier === settled) this.barrier = null
        },
      )
      this.barrier = settled
    } else {
      next = run()
    }
    const tracked = next.then(
      () => {
        this.pending.delete(tracked)
      },
      () => {
        this.pending.delete(tracked)
      },
    )
    this.pending.add(tracked)
    return next
  }

  // A helper that stops reading key releases must not prevent the host from locking.
  async drain(): Promise<void> {
    if (!this.barrier && !this.pending.size) return
    const timeout = Promise.withResolvers<void>()
    const timer = setTimeout(timeout.resolve, DRAIN_WAIT_MS)
    try {
      await Promise.race([this.settled(), timeout.promise])
    } finally {
      clearTimeout(timer)
    }
  }

  private async settled(): Promise<void> {
    while (this.barrier || this.pending.size > 0) {
      if (this.barrier) {
        await this.barrier
      }
      if (this.pending.size > 0) {
        await Promise.all([...this.pending])
      }
    }
  }
}
