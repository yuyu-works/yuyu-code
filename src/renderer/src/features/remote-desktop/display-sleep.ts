import type { RemoteDesktopInputEvent } from '@shared/remote-desktop'

/** Only fall back to arrival time for frames without a capture timestamp. */
const UNTIMED_PICTURE_WAIT_US = 3_000_000

/** Video and notices travel on separate lanes. A wake starts with fresh video and
 * ends only when the viewer draws it, including any replacement for a bad frame. */
export class DisplaySleep {
  private notice?: { atUs: number; captureUs: number | null }
  private lastCaptureUs = 0
  private captureOffsetUs: number | null = null
  private lockCaptureUs?: number
  waking = false

  lock(atUs: number): void {
    this.lockCaptureUs = this.captureOffsetUs === null ? undefined : atUs - this.captureOffsetUs
  }

  afterLock(captureUs: number): boolean {
    // Without a clock sample, use the first packet as the baseline and ask for a new picture.
    this.lockCaptureUs ??= captureUs
    return captureUs > this.lockCaptureUs
  }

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
    // Video arrives in order. A capture clock that restarts needs a new offset.
    const restarted = captureUs > 0 && captureUs < this.lastCaptureUs
    if (captureUs > 0) {
      this.lastCaptureUs = captureUs
      // Estimate host time from the smallest gap between capture and arrival.
      const offset = recvAtUs - captureUs
      this.captureOffsetUs = restarted ? offset : Math.min(this.captureOffsetUs ?? offset, offset)
    }
    if (!this.notice || this.waking) return true
    this.waking =
      this.notice.captureUs === null ||
      captureUs > this.notice.captureUs ||
      restarted ||
      (captureUs === 0 && recvAtUs - this.notice.atUs > UNTIMED_PICTURE_WAIT_US)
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
