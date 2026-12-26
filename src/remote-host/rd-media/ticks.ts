import type { MediaClock } from './line'

/** Slow the poller on a still desktop without making the first new picture wait. */
export class MediaTicks {
  private cancel?: () => void
  private busyUntil = 0
  private slow = false

  constructor(
    private readonly clock: MediaClock,
    private readonly interval: number,
    private readonly tick: () => boolean,
  ) {}

  wake(): void {
    this.busyUntil = this.clock.now() + 500
    if (this.cancel && !this.slow) return
    this.cancel?.()
    this.schedule(false)
  }

  stop(): void {
    this.cancel?.()
    this.cancel = undefined
  }

  private schedule(slow: boolean): void {
    this.slow = slow
    const cancel = this.clock.after(slow ? 50 : this.interval, () => {
      const pending = this.tick()
      if (this.cancel === cancel) this.schedule(!pending && this.clock.now() >= this.busyUntil)
    })
    this.cancel = cancel
  }
}
