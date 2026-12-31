// All times come from the same monotonic clock, including replies to earlier heartbeats.
export class RemoteDesktopLatency {
  shownMs?: number;
  smoothedMs?: number;
  poor = false;
  private readonly pending = new Map<number, number>();
  private slow = 0;
  private calmSince?: number;

  sent(id: number, now: number): void {
    this.pending.set(id, now);
    this.look(now);
  }

  answered(id: number, now: number): void {
    const sent = this.pending.get(id);
    if (sent === undefined) return;
    this.pending.forEach((_, key) => { if (key <= id) this.pending.delete(key); });
    const delay = Math.max(0, now - sent);
    this.shownMs = delay;
    this.smoothedMs = this.smoothedMs === undefined ? delay : this.smoothedMs * 0.7 + delay * 0.3;
    this.slow = this.smoothedMs > 200 ? this.slow + 1 : 0;
    this.look(now);
  }

  look(now: number): void {
    // Some older computers never answer these pings.
    if (this.smoothedMs === undefined) return;
    let oldest = now;
    this.pending.forEach(sent => { oldest = Math.min(oldest, sent); });
    // Silence can trigger a warning, but only a reply measures a round trip.
    const waited = now - oldest;
    if (this.smoothedMs > 200 || waited > 200) {
      this.calmSince = undefined;
      if (this.slow >= 3 || waited >= 4000) this.poor = true;
    } else {
      if (this.calmSince === undefined) this.calmSince = now;
      if (now - this.calmSince >= 5000) this.poor = false;
    }
  }
}
