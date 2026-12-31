// Control and video arrive independently. Use the shortest observed delay since
// the last clock restart to place a display interruption on the capture clock.
export class DesktopCaptureClock {
  private offsetUs?: number;
  private lastUs = 0;

  interrupt(asleep: boolean, nowMs: number, queuedBefore: number): DisplayInterruption {
    const cutoffUs = this.offsetUs === undefined ? undefined : nowMs * 1000 - this.offsetUs;
    return new DisplayInterruption(asleep, nowMs, queuedBefore, cutoffUs);
  }

  watch(captureUs: number, nowMs: number, gap?: DisplayInterruption): boolean {
    const restarted = captureUs > 0 && captureUs < this.lastUs;
    if (captureUs > 0) {
      this.lastUs = captureUs;
      const offset = nowMs * 1000 - captureUs;
      this.offsetUs = restarted ? offset : Math.min(this.offsetUs ?? offset, offset);
    }
    return !gap || gap.cutoffUs === undefined || captureUs > gap.cutoffUs || restarted ||
      (captureUs === 0 && nowMs > gap.untimedAfterMs);
  }
}

export class DisplayInterruption {
  readonly asleep: boolean;
  readonly queuedBefore: number;
  readonly cutoffUs?: number;
  readonly untimedAfterMs: number;
  awaitingDraw = false;
  private timer?: ReturnType<typeof setTimeout>;
  private dueMs?: number;

  constructor(asleep: boolean, nowMs: number, queuedBefore: number, cutoffUs?: number) {
    this.asleep = asleep;
    this.queuedBefore = queuedBefore;
    this.cutoffUs = cutoffUs;
    this.untimedAfterMs = nowMs + 3000;
  }

  // A static desktop may only send another picture when asked. Keep the
  // deadline even after sending so stale replies cannot start a poll loop.
  blocked(nowMs: number, untimed: boolean, intervalMs: number, request: () => void): void {
    const due = untimed ? this.untimedAfterMs + 1 : nowMs + intervalMs;
    if (this.dueMs !== undefined && (!untimed || due <= this.dueMs)) return;
    this.dueMs = due;
    this.retry(due - nowMs, request);
  }

  retry(delayMs: number, request: () => void): void {
    clearTimeout(this.timer);
    const timer = setTimeout(() => {
      if (this.timer !== timer) return;
      this.timer = undefined;
      request();
    }, Math.ceil(delayMs));
    this.timer = timer;
  }

  cancelRetry(): void {
    this.dueMs = undefined;
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
