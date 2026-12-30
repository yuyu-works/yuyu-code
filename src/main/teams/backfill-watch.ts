import type { TeamManagerOptions } from './manager'
import { TeamHttpClient } from './http'
import { limitedUntil } from './envelope-pages'
import { isSignInOver, isShutOut } from './failures'

interface HeadCheck {
  teamId: string
  instanceId: string
  accountId: string
  storageKey: string
  seq: number
  hash: string
  retryAt?: number
  awaitingKey: boolean
  teamBackfill?: boolean
}
interface Watch extends HeadCheck {
  timer?: ReturnType<typeof setTimeout>
  checking?: boolean
  nextHead: number
  receiveDelay?: number
}

const TEN_MINUTES = 600_000
const MINUTE = 60_000

/** Enrollment has no push event. Most passes only ask for the first unseen team commit. */
export class BackfillWatch {
  private watches = new Map<string, Watch>()
  private suspended = false
  private stopped = false
  private now: () => number

  constructor(
    private readonly options: TeamManagerOptions,
    private readonly exclusive: (teamId: string, run: () => Promise<void>) => Promise<void>,
    private readonly sync: (instanceId: string, teamId: string) => Promise<unknown>,
  ) {
    this.now = options.now ?? Date.now
  }

  online(): boolean {
    return !this.stopped && !this.suspended && this.options.online?.() !== false
  }

  track(head: HeadCheck): void {
    if (this.stopped) return
    const previous = this.watches.get(head.teamId)
    this.forget(head.teamId)
    const watch: Watch = { ...head, nextHead: this.next() }
    if (head.awaitingKey) {
      const delay =
        previous?.accountId === head.accountId && previous.storageKey === head.storageKey
          ? previous.receiveDelay
          : undefined
      watch.receiveDelay = Math.min(TEN_MINUTES, (delay ?? MINUTE / 2) * 2)
      watch.retryAt = Math.min(head.retryAt ?? Infinity, this.now() + watch.receiveDelay)
    }
    this.watches.set(head.teamId, watch)
    this.arm(watch)
  }

  private next(): number {
    return this.now() + TEN_MINUTES + Math.floor(Math.random() * 45_000)
  }

  private arm(w: Watch): void {
    if (this.suspended || this.stopped || w.checking || this.watches.get(w.teamId) !== w) return
    if (w.timer) clearTimeout(w.timer)
    const due = Math.min(w.nextHead, w.retryAt ?? Infinity)
    w.timer = setTimeout(() => this.check(w), Math.max(1, due - this.now()))
    w.timer.unref?.()
  }

  private check(w: Watch, resumed = false): void {
    if (w.timer) clearTimeout(w.timer)
    if (w.checking || this.stopped || this.suspended) return
    w.checking = true
    void this.exclusive(w.teamId, async () => {
      const current = () => this.watches.get(w.teamId) === w && this.online()
      if (!current()) return
      const account = this.options.listAccounts().find((a) => a.instanceId === w.instanceId)
      if (
        !account ||
        account.access !== 'open' ||
        account.accountId !== w.accountId ||
        account.storageKey !== w.storageKey
      ) {
        this.forget(w.teamId)
        return
      }
      if ((resumed && w.awaitingKey) || (w.retryAt ?? Infinity) <= this.now()) {
        await this.sync(w.instanceId, w.teamId)
        return
      }
      const ctx = await this.options.resolveTransport(w.instanceId)
      if (!current() || !ctx || ctx.accountId !== w.accountId || ctx.storageKey !== w.storageKey)
        return
      const res = await new TeamHttpClient(ctx.origin, ctx.bearer, ctx.fetcher).getTeamChain(
        w.teamId,
        w.seq + 1,
      )
      if (!current()) return
      if (!res.ok) {
        if (isSignInOver(res) || isShutOut(res)) this.forget(w.teamId)
        else w.nextHead = Math.max(w.nextHead, limitedUntil(res, this.now) ?? 0)
        return
      }
      // This read only wakes the regular verifier. It never advances a trusted head.
      if (res.data.head?.seq !== w.seq || res.data.head.hash !== w.hash)
        await this.sync(w.instanceId, w.teamId)
    })
      .catch(() => {
        // A missed check never changes the verified chain. Try again at the next wake.
      })
      .finally(() => {
        w.checking = false
        if (this.watches.get(w.teamId) !== w) return
        w.nextHead = Math.max(w.nextHead, this.next())
        // An unavailable account or a failed sync must not spin on an overdue deadline.
        if (w.retryAt !== undefined && w.retryAt <= this.now()) w.retryAt = this.now() + MINUTE
        this.arm(w)
      })
  }

  suspend(): void {
    this.suspended = true
    for (const w of this.watches.values()) if (w.timer) clearTimeout(w.timer)
  }

  resumed(): void {
    this.suspended = false
    for (const w of this.watches.values()) this.check(w, true)
  }

  hasTeamBackfill(teamId: string): boolean {
    return this.watches.get(teamId)?.teamBackfill === true
  }

  forget(teamId: string): void {
    const w = this.watches.get(teamId)
    if (w?.timer) clearTimeout(w.timer)
    this.watches.delete(teamId)
  }

  stop(): void {
    this.stopped = true
    for (const id of this.watches.keys()) this.forget(id)
  }
}
