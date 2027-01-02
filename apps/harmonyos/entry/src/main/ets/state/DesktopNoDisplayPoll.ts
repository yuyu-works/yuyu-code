const POLL_MIN_MS = 5000;
const POLL_DELAYS = [5000, 10000, 20000, 30000];

export interface DesktopNoDisplayPollHost {
  nowMs: () => number;
  active: () => boolean;
  ask: () => Promise<unknown>;
  onStatus: (status: unknown) => void;
}

// Polls remoteDesktop.status while zero displays are active, waiting at least 5 s
// before asking and keeping consecutive polls at least 5 s apart across flaps.
export class DesktopNoDisplayPoll {
  private readonly host: DesktopNoDisplayPollHost;
  private timer?: ReturnType<typeof setTimeout>;
  private epoch = 0;
  private inFlight = false;
  private tries = 0;
  private lastAskAt = -Infinity;

  constructor(host: DesktopNoDisplayPollHost) {
    this.host = host;
  }

  sync(active: boolean): void {
    if (!active) {
      this.stop();
      return;
    }
    if (this.timer !== undefined || this.inFlight) return;
    this.schedule();
  }

  stop(): void {
    this.epoch++;
    this.inFlight = false;
    this.tries = 0;
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private schedule(): void {
    const now = this.host.nowMs();
    const base = POLL_DELAYS[Math.min(this.tries, POLL_DELAYS.length - 1)];
    const wait = Math.max(base, this.lastAskAt + POLL_MIN_MS - now);
    const epoch = this.epoch;
    this.timer = setTimeout((): void => {
      this.timer = undefined;
      if (epoch !== this.epoch || !this.host.active()) {
        if (epoch === this.epoch) this.stop();
        return;
      }
      const askAt = this.host.nowMs();
      if (this.lastAskAt + POLL_MIN_MS - askAt > 0) {
        this.schedule();
        return;
      }
      this.inFlight = true;
      this.lastAskAt = askAt;
      this.tries++;
      let work: Promise<unknown>;
      try {
        work = this.host.ask();
      } catch {
        this.inFlight = false;
        if (epoch === this.epoch && this.host.active() && this.timer === undefined) this.schedule();
        return;
      }
      void work.then((status: unknown): void => {
        if (epoch !== this.epoch) return;
        this.inFlight = false;
        if (!this.host.active()) {
          this.stop();
          return;
        }
        this.host.onStatus(status);
        if (epoch === this.epoch && this.host.active() && this.timer === undefined && !this.inFlight) {
          this.schedule();
        }
      }, (): void => {
        if (epoch !== this.epoch) return;
        this.inFlight = false;
        if (this.host.active() && this.timer === undefined) this.schedule();
      });
    }, wait);
  }
}
