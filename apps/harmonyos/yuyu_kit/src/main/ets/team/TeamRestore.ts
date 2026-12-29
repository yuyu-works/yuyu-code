// Elapsed time governs a running app. Only the existing wall date goes into the team file.

import type { TeamWork } from './TeamWork';

const HOUR_MS = 60 * 60 * 1000;
const RESTORE_MS = 7 * 24 * HOUR_MS;
const RETRY_MS = 10 * 60 * 1000;

export class TeamRestore {
  /** Only scheduled refreshes wait for this time. */
  retryAt = 0;
  private savedStart = 0;
  private until = 0;
  private needsCheck = false;
  private readonly now: () => number;
  private readonly uptime: () => number;

  constructor(now: () => number, uptime: () => number) {
    this.now = now;
    this.uptime = uptime;
  }

  /** A change of accounts can reopen the same file within one run. Keep its elapsed time. */
  open(work: TeamWork): void {
    const { missedAt } = work.saved.rows;
    if (missedAt > 0 && missedAt === this.savedStart) {
      return;
    }
    this.retryAt = 0;
    this.needsCheck = missedAt > 0;
    const now = this.now();
    const start = Math.min(missedAt, now);
    this.until = missedAt > 0 ? this.uptime() + RESTORE_MS - (now - start) : 0;
    this.saveStart(work, start);
  }

  /** An explicit team reply also sets the next automatic check. Older servers only answer the instance probe. */
  wait(work: TeamWork, explicit: boolean): void {
    const elapsed = this.uptime();
    if (explicit) {
      this.retryAt = elapsed + RETRY_MS;
    }
    if (work.saved.farewell !== null) {
      return;
    }
    this.needsCheck = false;
    this.until = elapsed + RESTORE_MS;
    const now = this.now();
    if (explicit || this.savedStart === 0 || Math.abs(now - this.savedStart) >= HOUR_MS) {
      this.saveStart(work, now);
    }
  }

  clear(work: TeamWork): void {
    this.retryAt = 0;
    this.until = 0;
    this.needsCheck = false;
    this.saveStart(work, 0);
  }

  isAwaited(): boolean {
    return this.needsCheck || this.uptime() < this.until;
  }

  /** After reopening, require two confirmed absences at least ten elapsed minutes apart. */
  stillMissing(): boolean {
    if (this.needsCheck) {
      this.needsCheck = false;
      this.until = Math.max(this.until, this.uptime() + RETRY_MS);
    }
    return !this.isAwaited();
  }

  private saveStart(work: TeamWork, start: number): void {
    this.savedStart = start;
    if (work.saved.rows.missedAt !== start) {
      work.saved.rows.missedAt = start;
      work.hasNewRows = true;
    }
  }
}
