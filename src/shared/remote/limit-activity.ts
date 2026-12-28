import type { HostActivitySnapshot } from '../host-control'

export const LIMIT_ACTIVITY_MS = 30 * 60_000

/** Keep the pause boundary in each process that can replay a snapshot to a new notifier. */
export class LimitActivityScope {
  private latest = -1
  private previous = -1
  private owner: string | null = null

  get account(): string | null {
    return this.owner
  }

  changeAccount(account: string | null, changedAt = Date.now()): void {
    if (account === this.owner) return
    this.owner = account
    // Remote access can be off for the entire pause, so the last report may predate it.
    this.previous = Math.max(this.previous, this.latest, changedAt)
  }

  apply(activity: HostActivitySnapshot, account: string | null): HostActivitySnapshot {
    // A new notifier can receive its first snapshot well after a valid pause.
    this.changeAccount(account, this.latest)
    const { limit } = activity
    if (!limit) return activity
    const { pausedAt, pauseTimes } = limit
    if (
      !account ||
      limit.limitAccount !== account ||
      pausedAt === undefined ||
      !Number.isFinite(pausedAt) ||
      pausedAt < 0
    ) {
      return { ...activity, limit: null }
    }
    this.latest = Math.max(this.latest, pausedAt)
    if (pausedAt <= this.previous) {
      return { ...activity, limit: null }
    }
    if (this.previous < 0 || pausedAt - this.previous > LIMIT_ACTIVITY_MS) return activity
    if ((limit.pausedSessions ?? 0) <= 1) return activity
    // An older report only has a total. Time passing cannot make that total trustworthy.
    const current = Array.isArray(pauseTimes)
      ? pauseTimes.filter((at) => at > this.previous)
      : undefined
    return {
      ...activity,
      limit: { ...limit, pauseTimes: current, pausedSessions: current?.length },
    }
  }
}
