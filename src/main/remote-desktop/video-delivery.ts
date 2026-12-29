import {
  REMOTE_DESKTOP_SCTP_MAX_BUFFERED_BYTES,
  type RemoteDesktopHostToPluginControl,
} from '@shared/remote-desktop'

type Rate = Extract<RemoteDesktopHostToPluginControl, { type: 'video.rate' }>
const ACK_BUDGET_MS = 350
// After a slowdown, let a reduced-rate encoder pipeline small deltas while a
// fixed-rate encoder must wait for the previous large picture to arrive.
const RECOVERY_WINDOW = 16 * 1024

// A write can finish well before the peer sees it. A reliable stream can absorb an
// entire credit window without reporting any socket pressure. Keep only metadata.
export class VideoDelivery {
  private flight: { seq: number; at: number; bytes: number }[] = []
  private bytes = 0
  private blocked = false
  private draining = false
  private media = false
  private slow = false
  private healthySince?: number
  private timeout?: ReturnType<typeof setTimeout>

  constructor(
    private readonly requestKey: () => void,
    private readonly rate?: (message: Rate) => void,
  ) {}

  get stalled(): boolean {
    return this.draining
  }

  setMedia(open: boolean): void {
    this.media = open
    if (open) {
      this.clear()
      this.blocked = this.draining = this.slow = false
    }
  }

  private clear(): void {
    clearTimeout(this.timeout)
    this.flight = []
    this.bytes = 0
    this.healthySince = undefined
  }

  close(): void {
    this.clear()
    if (this.slow) this.rate?.({ type: 'video.rate' })
    this.slow = false
  }

  private hold(): void {
    this.draining = true
    this.healthySince = undefined
    if (!this.slow) {
      this.slow = true
      this.rate?.({ type: 'video.rate', bitrateBps: 250_000, fps: 10 })
    }
  }

  private resume(): void {
    if (this.blocked || !this.draining || this.flight.length) return
    clearTimeout(this.timeout)
    this.draining = false
    this.requestKey()
  }

  pressure(stalled: boolean): void {
    if (this.media || this.blocked === stalled) return
    this.blocked = stalled
    if (stalled) {
      // The writer discarded unsent pictures. No acknowledgement can arrive for them.
      this.clear()
      this.hold()
    } else this.resume()
  }

  accept(seq: number, bytes: number, config: boolean): boolean {
    if (this.media) return true
    if (this.draining) return false
    const now = performance.now()
    const first = this.flight[0]
    if (
      first &&
      (now - first.at >= ACK_BUDGET_MS ||
        this.bytes + bytes > REMOTE_DESKTOP_SCTP_MAX_BUFFERED_BYTES ||
        this.flight.length >= 64 ||
        (this.slow && this.healthySince === undefined && this.bytes + bytes > RECOVERY_WINDOW))
    ) {
      this.hold()
      // A decoder can discard a picture without acknowledging it. Allow a fresh
      // key to probe again even when there will be no more encoder output.
      this.timeout = setTimeout(() => {
        this.clear()
        this.resume()
      }, 8000)
      this.timeout.unref?.()
      return false
    }
    if (!config) {
      this.flight.push({ seq, at: now, bytes })
      this.bytes += bytes
    }
    return true
  }

  ack(seq: number): void {
    const now = performance.now()
    let last
    while (this.flight.length && ((seq - this.flight[0]!.seq) | 0) >= 0) {
      last = this.flight.shift()!
      this.bytes -= last.bytes
    }
    if (!last) return
    if (this.slow && now - last.at < ACK_BUDGET_MS) {
      this.healthySince ??= now
      if (now - this.healthySince >= 2000) {
        this.slow = false
        this.rate?.({ type: 'video.rate' })
      }
    }
    this.resume()
  }
}
