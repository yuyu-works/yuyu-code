import type { DesktopViewState } from './DesktopViewState';

const REOPEN_CHECK_MS = 1500;
const WAITS = [0, 1000, 2000, 4000, 8000, 10000];

export type DesktopEnding = 'lost' | 'cut' | 'full' | 'missed' | 'stopped' | 'over';

export function desktopEnding(state: DesktopViewState): DesktopEnding {
  if (state.previousNode) return 'over';
  if (state.stoppedPlugin) return 'stopped';
  if (state.cut || state.issue === 'offline') return 'cut';
  if (state.lost) return 'lost';
  if (state.issue === 'timeout') return 'missed';
  if (state.issue !== 'restricted') return 'over';
  if (state.failure?.nodeSkipped) return 'missed';
  if (state.failure?.nodeEnd === 'refused' && state.failure.relay !== 'account-limit') return 'over';
  switch (state.failure?.relay) {
    case 'account-limit': return 'full';
    case 'busy': case 'declined': case 'approval-timeout': case 'host-signed-out': case 'signed-out':
    case 'forbidden': case 'host-policy': case 'policy': case 'unsupported': return 'over';
    default: return 'missed';
  }
}

export class DesktopReconnect {
  private readonly reachable: () => boolean;
  private readonly reopen: () => void;
  private readonly changed: (active: boolean) => void;
  private readonly nowMs: () => number;
  private timer?: ReturnType<typeof setTimeout>;
  private shownAt?: number;
  private hadPicture = false;
  private tries = 0;
  private fullUntil = 0;
  private active = false;

  constructor(reachable: () => boolean, reopen: () => void, changed: (active: boolean) => void, nowMs: () => number) {
    this.reachable = reachable;
    this.reopen = reopen;
    this.changed = changed;
    this.nowMs = nowMs;
  }

  get isActive(): boolean { return this.active; }

  pictureCame(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.hadPicture = true;
    this.shownAt = this.nowMs();
    this.fullUntil = 0;
    this.active = false;
    this.changed(false);
  }

  stopped(state: DesktopViewState, streamed: boolean): boolean {
    const now = this.nowMs();
    if (this.shownAt !== undefined && now - this.shownAt >= 30000) this.tries = 0;
    this.shownAt = undefined;
    this.hadPicture = this.hadPicture || streamed;
    const why = desktopEnding(state);
    if (why === 'over' || (why === 'stopped' && !this.hadPicture) ||
      ((why === 'missed' || why === 'full') && (!this.hadPicture || streamed))) {
      this.stop();
      return false;
    }
    this.active = true;
    this.changed(true);
    if (why === 'full') {
      this.fullUntil = now + 5000;
      this.wait(5000);
    } else if (why === 'cut') this.wait(REOPEN_CHECK_MS);
    else this.tryAgain();
    return true;
  }

  sessionConnected(): void {
    if (this.timer !== undefined && this.nowMs() >= this.fullUntil && this.reachable()) this.wait(0);
  }

  networkChanged(): void {
    if (!this.active) return;
    this.tries = 0;
    this.fullUntil = 0;
    this.tryAgain();
  }

  resume(): void {
    this.shownAt = undefined;
    this.hadPicture = true;
    this.active = true;
    this.changed(true);
    this.networkChanged();
  }

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.active = false;
    this.shownAt = undefined;
    this.hadPicture = false;
    this.tries = 0;
    this.fullUntil = 0;
    this.changed(false);
  }

  private tryAgain(): void {
    this.wait(WAITS[Math.min(this.tries++, WAITS.length - 1)]);
  }

  private wait(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout((): void => {
      this.timer = undefined;
      if (!this.active) return;
      if (this.reachable()) this.reopen();
      else if (this.active) this.wait(REOPEN_CHECK_MS);
    }, ms);
  }
}
