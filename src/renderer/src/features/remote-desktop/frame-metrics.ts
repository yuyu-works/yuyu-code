const INTERVAL_MS = 250

/** Count every packet and picture. Only sample the rolling windows when publishing them. */
export class FrameMetrics {
  private frames: number[] = []
  private keys: number[] = []
  private packets: { at: number; bytes: number }[] = []
  private last = -Infinity
  private lastHost = -Infinity
  private droppedFrames = 0
  private decodeMs: number | null = null

  packet(now: number, bytes: number, key: boolean): void {
    this.packets.push({ at: now, bytes })
    if (key) this.keys.push(now)
    // A stream without a decoded frame must not keep accumulating samples.
    if (this.packets[0]!.at < now - 1000) this.prune(now)
  }

  private prune(now: number): void {
    while (this.frames.length && this.frames[0]! < now - 1000) this.frames.shift()
    while (this.keys.length && this.keys[0]! < now - 60000) this.keys.shift()
    while (this.packets.length && this.packets[0]!.at < now - 1000) this.packets.shift()
  }

  frame(now: number, decodeMs?: number) {
    this.frames.push(now)
    if (decodeMs !== undefined && Number.isFinite(decodeMs))
      this.decodeMs = Math.max(1, Math.round(decodeMs))
    return this.sample(now)
  }

  drop(now: number) {
    this.droppedFrames++
    return this.sample(now)
  }

  hostDue(now: number): boolean {
    if (now - this.lastHost < INTERVAL_MS) return false
    this.lastHost = now
    return true
  }

  private sample(now: number) {
    if (now - this.last < INTERVAL_MS) return
    this.last = now
    this.prune(now)
    const bytes = this.packets.reduce((sum, item) => sum + item.bytes, 0)
    return {
      fps: this.frames.length,
      decodeMs: this.decodeMs,
      bitrateKbps: Math.round((bytes * 8) / 1000),
      idrPerMin: this.keys.length,
      droppedFrames: this.droppedFrames,
    }
  }
}
