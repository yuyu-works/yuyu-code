import type { RemoteDesktopHostToPluginControl } from '@shared/remote-desktop'
import { PictureBudget } from '../../remote-host/rd-picture-writes'

type Rate = Extract<RemoteDesktopHostToPluginControl, { type: 'video.rate' }>
const REDUCED_BITRATE = 250_000
const HEALTHY_MS = 2000
const RETRY_MS = 8000

// A write can finish well before the peer sees it. A reliable stream can absorb an
// entire credit window without reporting any socket pressure. Keep only metadata.
export class VideoDelivery {
  private flight: { seq: number; at: number; bytes: number }[] = []
  private bytes = 0
  private readonly budget = new PictureBudget()
  private fastest = Infinity
  private sampleStart = 0
  private negotiateUntil = 0
  private restoredAt = -Infinity
  private retryAfter = HEALTHY_MS
  private blocked = false
  private draining = false
  private media = false
  private slow = false
  private probing = false
  private healthySince?: number
  private timeout?: ReturnType<typeof setTimeout>

  constructor(
    private readonly requestKey: () => void,
    private readonly rate?: (message: Rate) => void,
    private readonly supportsMedia = false,
  ) {}

  get stalled(): boolean {
    return this.draining
  }

  setMedia(open: boolean): void {
    this.media = open
    if (open) {
      this.negotiateUntil = 0
      this.clear()
      this.blocked = this.draining = this.slow = false
    }
  }

  private clear(): void {
    clearTimeout(this.timeout)
    this.budget.reset()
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
    this.probing = this.slow || this.fastest >= 1500
    this.draining = true
    this.healthySince = undefined
    if (!this.slow) {
      // An encoder that immediately saturates the link again needs a
      // longer low-rate interval before we try restoring full quality.
      this.retryAfter =
        performance.now() - this.restoredAt < 15000
          ? Math.min(240000, Math.max(60000, this.retryAfter * 2))
          : HEALTHY_MS
      this.slow = true
      this.rate?.({ type: 'video.rate', bitrateBps: REDUCED_BITRATE, fps: 10 })
    }
  }

  private resume(): void {
    if (this.blocked || !this.draining || this.flight.length) return
    clearTimeout(this.timeout)
    const remaining = this.negotiateUntil - performance.now()
    if (remaining > 0) {
      this.timeout = setTimeout(() => this.resume(), Math.ceil(remaining))
      this.timeout.unref?.()
      return
    }
    this.draining = false
    this.requestKey()
  }

  pressure(stalled: boolean, startedSeq?: number): void {
    if (this.media || this.blocked === stalled) return
    this.blocked = stalled
    if (stalled) {
      // Only unstarted pictures were discarded. The last started one can
      // still be behind seconds of retransmissions after local drain.
      const last = this.flight.find((frame) => frame.seq === startedSeq)
      this.clear()
      if (last) {
        this.flight.push(last)
        this.bytes = last.bytes
      }
      this.hold()
    } else this.awaitDrain()
  }

  private awaitDrain(): void {
    if (!this.flight.length) return this.resume()
    // A decoder can discard a picture without acknowledging it. During
    // startup even a successful write can leave a large key in transit.
    // Allow one reduced-rate transmission before assuming a lost ACK.
    const transit =
      this.supportsMedia && this.rate && this.fastest === Infinity
        ? Math.min(2 * RETRY_MS, (this.bytes * 8000) / REDUCED_BITRATE)
        : 0
    this.timeout = setTimeout(() => {
      this.clear()
      this.resume()
    }, RETRY_MS + transit)
    this.timeout.unref?.()
  }

  accept(seq: number, bytes: number, config: boolean, key = false): boolean {
    if (this.media) return true
    if (this.draining) return false
    const now = performance.now()
    const first = this.flight[0]
    if (!config) this.budget.offer(now, first?.at, this.bytes, bytes, key, true)
    const rtt = Math.min(this.fastest, 1000)
    const window = Math.max(16 * 1024, ((rtt + 500) * REDUCED_BITRATE) / 8000)
    if (
      first &&
      (now - first.at >= this.budget.wait ||
        this.bytes + bytes > this.budget.limit ||
        this.flight.length >= 1024 ||
        // Give a restart one round trip to prove it is healthy. A large
        // key alone can exceed the entire reduced-rate window.
        (this.slow &&
          this.healthySince === undefined &&
          (this.probing || now - first.at >= rtt + 500) &&
          this.bytes + bytes > window))
    ) {
      this.hold()
      this.awaitDrain()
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
    const elapsed = now - last.at
    // Only on a stalled first picture: the viewer starts its route probes
    // after receiving video. Another large key can block all three replies
    // and the media handshake. Opening media cancels the reliable retry.
    if (
      this.supportsMedia &&
      this.rate &&
      this.fastest === Infinity &&
      this.draining &&
      elapsed >= 1500
    )
      this.negotiateUntil = now + RETRY_MS
    if (now - this.sampleStart >= 10000) {
      this.sampleStart = now
      this.fastest = Infinity
    }
    this.fastest = Math.min(this.fastest, elapsed)
    if (this.slow && elapsed < Math.min(1500, this.fastest + 250)) {
      this.healthySince ??= now
      if (now - this.healthySince >= this.retryAfter) {
        this.restoredAt = now
        this.slow = false
        this.rate?.({ type: 'video.rate' })
      }
    } else this.healthySince = undefined
    this.resume()
  }
}
