/** Preserve control order through a wake or handoff and drain all writes before closing. */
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

  async drain(): Promise<void> {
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
