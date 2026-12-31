import {
  MEDIA_ACK_INTERVAL_MS,
  REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES,
  type RemoteDesktopHostToPluginControl,
} from '@shared/remote-desktop'

type Rate = Extract<RemoteDesktopHostToPluginControl, { type: 'video.rate' }>
const REDUCED_BITRATE = 250_000
const IDLE_MS = 1500
const RETRY_MS = 8000

// A completed local write can still be in the transport. Keep only metadata
// here. The writer measures actual queue growth; ACKs are a last line of
// defense for a transport that accepts a full window without delivering it.
export class VideoDelivery {
  private flight: { seq: number; at: number; bytes: number }[] = []
  private bytes = 0
  private blocked = false
  private draining = false
  private media = false
  private firstAck?: ReturnType<typeof setTimeout>
  private timeout?: ReturnType<typeof setTimeout>
  private negotiateUntil?: number
  private slow = false
  private healthySince?: number
  private restoredAt = -Infinity
  private retryAfter = 2000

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
    if (!open) this.cancelMediaRetry()
    if (open) {
      this.clear()
      this.negotiateUntil = 0
      this.blocked = this.draining = this.slow = false
    }
  }

  // Older viewers throttle the first acknowledgement as well as later decode samples.
  waitForMediaAck(): void {
    if (!this.media) return
    this.firstAck = setTimeout(this.requestKey, MEDIA_ACK_INTERVAL_MS)
    this.firstAck.unref?.()
  }

  cancelMediaRetry(): void {
    clearTimeout(this.firstAck)
  }

  private clear(): void {
    clearTimeout(this.timeout)
    this.flight = []
    this.bytes = 0
    this.healthySince = undefined
  }

  /** Restart picture accounting on the same transport. */
  discard(): void {
    this.close()
    this.blocked = this.draining = false
    this.negotiateUntil = this.media ? 0 : undefined
  }

  close(): void {
    this.cancelMediaRetry()
    this.clear()
    if (this.slow) this.rate?.({ type: 'video.rate' })
    this.slow = false
  }

  private hold(): void {
    this.draining = true
    this.healthySince = undefined
    if (!this.rate || this.slow) return
    // If full quality immediately saturates the link again, back off once.
    this.retryAfter = performance.now() - this.restoredAt < 15000 ? 60000 : 2000
    this.slow = true
    this.rate({ type: 'video.rate', bitrateBps: REDUCED_BITRATE, fps: 10 })
  }

  private resume(): void {
    if (this.blocked || !this.draining || this.flight.length) return
    clearTimeout(this.timeout)
    const remaining = (this.negotiateUntil ?? 0) - performance.now()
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
    if (!stalled) return this.awaitDrain(true)
    // An unstarted picture may have been discarded and will never be ACKed.
    const last = this.flight.find((frame) => frame.seq === startedSeq)
    this.clear()
    if (last) {
      this.flight.push(last)
      this.bytes = last.bytes
    }
    this.hold()
  }

  private awaitDrain(localStall = false): void {
    const first = this.flight[0]
    if (!first) return this.resume()
    // Even with a quick first ACK, the transport may have accepted a whole
    // credit window before the first local stall. Let that window drain while
    // the viewer negotiates media. Later retries credit time already in flight.
    const startup =
      localStall && this.supportsMedia && this.rate && this.negotiateUntil === undefined
    const wait = startup ? 3 * RETRY_MS : Math.max(0, IDLE_MS - (performance.now() - first.at))
    this.timeout = setTimeout(() => {
      if (startup) this.negotiateUntil = 0
      this.clear()
      this.resume()
    }, wait)
    this.timeout.unref?.()
  }

  accept(seq: number, bytes: number, config: boolean, key = false): boolean {
    if (this.media) return true
    if (this.blocked) return false
    const now = performance.now()
    const last = this.flight.at(-1)
    // Switching displays or unpausing can discard the decoder's final ACK.
    // A fresh configuration or key is already the restart we need.
    if ((config || key) && (last ? now - last.at >= IDLE_MS : this.draining)) {
      this.clear()
      this.draining = false
    }
    if (this.draining) return false
    const first = this.flight[0]
    if (
      first &&
      ((now - first.at >= IDLE_MS && this.bytes + bytes > REMOTE_DESKTOP_MAX_VIDEO_PAYLOAD_BYTES) ||
        this.flight.length >= 1024 ||
        now - first.at >= RETRY_MS + IDLE_MS)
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
    let last
    while (this.flight.length && ((seq - this.flight[0]!.seq) | 0) >= 0) {
      last = this.flight.shift()!
      this.bytes -= last.bytes
    }
    if (!last) return
    const now = performance.now()
    const elapsed = now - last.at
    // Leave the first route probes room before another large reliable key.
    if (this.draining && this.supportsMedia && this.rate)
      this.negotiateUntil ??= elapsed >= IDLE_MS ? now + RETRY_MS : 0
    if (this.rate && elapsed < IDLE_MS) {
      this.healthySince ??= now
      if (now - this.healthySince >= RETRY_MS) this.negotiateUntil = 0
      if (this.slow && now - this.healthySince >= this.retryAfter) {
        this.restoredAt = now
        this.slow = false
        this.rate({ type: 'video.rate' })
      }
    } else this.healthySince = undefined
    this.resume()
  }
}
