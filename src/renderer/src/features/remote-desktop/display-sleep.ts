import type { RemoteDesktopInputEvent } from '@shared/remote-desktop'

/** By then, pictures sent before a display_asleep notice have arrived. */
const STALE_PICTURE_US = 3_000_000

/** Video and notices travel on separate lanes. A wake starts with fresh video and
 * ends only when the viewer draws it, including any replacement for a bad frame. */
export class DisplaySleep {
  private notice?: { atUs: number; captureUs: number | null }
  private lastCaptureUs = 0
  private captureOffsetUs: number | null = null
  waking = false

  start(atUs: number): void {
    this.waking = false
    this.notice = {
      atUs,
      captureUs: this.captureOffsetUs === null ? null : atUs - this.captureOffsetUs,
    }
  }

  clear(): void {
    this.notice = undefined
    this.waking = false
  }

  fresh(captureUs: number, recvAtUs: number): boolean {
    const previousUs = this.lastCaptureUs
    if (captureUs > 0) {
      this.lastCaptureUs = captureUs
      // Estimate host time from the smallest gap between capture and arrival.
      const offset = recvAtUs - captureUs
      this.captureOffsetUs = Math.min(this.captureOffsetUs ?? offset, offset)
    }
    if (!this.notice || this.waking) return true
    this.waking =
      this.notice.captureUs === null ||
      captureUs > this.notice.captureUs ||
      // Video arrives in order, so the clock only goes back when capture started anew.
      (captureUs > 0 && captureUs < previousUs) ||
      recvAtUs - this.notice.atUs > STALE_PICTURE_US
    return this.waking
  }

  allows(input?: RemoteDesktopInputEvent | 'down' | 'up' | 'bind'): boolean {
    if (input === 'bind' || input === 'up') return true
    if (input === 'down') return !this.waking
    if (input?.kind === 'mouseButton') return input.action === 'up'
    if (input?.kind === 'key') return input.action === 'up' || !this.waking
    return !this.waking && (input?.kind === 'mouseMove' || input?.kind === 'mouseMoveRel')
  }
}
