// When cloud sync runs by itself: a minute after a start or a sign-in, every half hour, after sleep,
// when the network is back, and once local changes have settled. No other timer starts one. It only
// decides when; ConfigSyncService syncs.

import type { FSWatcher } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { WatchedFolderGoneError, watchUntilGone, whenBack } from '../../agent-host/watch-until-gone'

/** Left to a start or a sign-in, which bring enough to do. */
export const FIRST_SYNC_MS = 60_000
/** Between two looks at the cloud while nothing else asks for one. */
export const PULL_INTERVAL_MS = 30 * 60_000
/** How long local changes must have been quiet before they are uploaded. */
export const SETTLE_MS = 30_000
/** Waits after a failure that may soon pass, the last one repeated. */
export const RETRY_DELAYS_MS = [60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000, 30 * 60_000]
/** Waits after any other failure, which spare a service in trouble. */
export const TROUBLE_DELAYS_MS = [30 * 60_000, 60 * 60_000, 2 * 60 * 60_000]
const FAILURE_DELAYS_MS = { retry: RETRY_DELAYS_MS, trouble: TROUBLE_DELAYS_MS }
/** The longest a quit waits for changes to upload. */
export const EXIT_FLUSH_MS = 3_000
/** Lets waking up and the network, which come together, or answers in a row ask for one sync. */
const GATHER_MS = 3_000
const NETWORK_POLL_MS = 15_000

/**
 * How a sync ended: `retry` for a failure that may soon pass, `trouble` for one that may take the
 * service longer, `blocked` for one only the user can settle, `skipped` when none ran.
 */
export type AutoSyncOutcome = 'ok' | 'retry' | 'trouble' | 'blocked' | 'skipped'

/** What the process that runs the sync knows about its computer. */
export interface AutoSyncEnvironment {
  /** The agent host answers, without which most of the workspace cannot be read. */
  hostReady(): boolean
  online(): boolean
  /** Has the agent host tell now of changes it holds back for a moment, through `localChanged`. */
  handOver(): Promise<void>
}

export interface AutoSyncDeps extends AutoSyncEnvironment {
  /** Folders whose files are synced and may be edited outside Kettu. */
  readonly folders: readonly string[]
  /**
   * Sync is turned on, or whether it is does not read yet. While it is not, nothing here reads or
   * asks for anything.
   */
  enabled(): boolean
  /** This computer has what a sync needs, the sign-in and the master key, and nothing to decide. */
  ready(): Promise<boolean>
  /** Names the local changes a sync would upload, or null without any; asks the cloud nothing. */
  changes(): Promise<string | null>
  /** Runs one sync, which reports itself through `began` and `ended`. */
  sync(): Promise<void>
  warn(message: string): void
}

type Timer = ReturnType<typeof setTimeout>

/** Whether any network but the computer's own is up, where the system offers no better answer. */
export function hasNetwork(interfaces = networkInterfaces()): boolean {
  return Object.values(interfaces).some((addresses) =>
    addresses?.some((address) => !address.internal),
  )
}

export class AutoSync {
  private active = false
  private stopped = false
  private running: { done: Promise<void>; finish: () => void } | null = null
  private pullTimer: Timer | null = null
  private pullAt = 0
  private changeTimer: Timer | null = null
  private networkTimer: ReturnType<typeof setInterval> | null = null
  private readonly watchers = new Map<string, FSWatcher>()
  private wasOnline = true
  /** The end of the first minute, before which only the user and a quit start a sync. */
  private quietUntil = 0
  /** Failures in a row, all of one kind: another kind starts with its own first wait. */
  private failures = 0
  private failedAs: keyof typeof FAILURE_DELAYS_MS = 'retry'
  /** The last sync, or the last look for one, found something only the user can settle. */
  private blocked = false
  private lastChangeAt = 0
  /** Local changes may still have to be uploaded. */
  private waiting = false
  /** The changes as the last look found them, which it left for having come too recently. */
  private seen: string | null = null
  /** The changes the sync that runs was started for. */
  private uploading: string | null = null
  /** What is left after a sync although it was part of it, so another would not help. */
  private left: string | null = null
  /** The last error that was logged, which is not logged again until a sync goes well. */
  private warned: string | null = null

  constructor(private readonly deps: AutoSyncDeps) {}

  /** Follows the sync switch. */
  update(): void {
    const active = !this.stopped && this.deps.enabled()
    if (active === this.active) return
    this.active = active
    if (!active) {
      this.clearTimers()
      return
    }
    this.failures = 0
    this.blocked = false
    this.wasOnline = this.deps.online()
    this.networkTimer = setInterval(() => this.checkNetwork(), NETWORK_POLL_MS)
    this.networkTimer.unref?.()
    this.watchFolders()
    this.schedule(this.soon())
  }

  /** The app started or another account signed in, which leaves nothing of what was planned. */
  startOver(): void {
    this.quietUntil = performance.now() + FIRST_SYNC_MS
    this.active = false
    this.clearTimers()
    this.update()
  }

  stop(): void {
    this.stopped = true
    this.update()
  }

  /** Asks for a sync soon, such as after sleep; one that runs or is about to serves as well. */
  request(): void {
    if (!this.active || this.running) return
    this.failures = 0
    this.blocked = false
    const delayMs = this.soon()
    if (!this.pullTimer || this.pullAt > performance.now() + delayMs) this.schedule(delayMs)
  }

  /**
   * The user answered something the other computers wait for, so it goes out in the first minute
   * too. Each answer puts it off, which leaves time for the next one.
   */
  answered(): void {
    if (!this.active || this.running) return
    this.quietUntil = 0
    this.failures = 0
    this.blocked = false
    this.schedule(GATHER_MS)
  }

  /** The sign-in or the backend changed, which may be what a sync waited for. */
  accountChanged(): void {
    if (this.blocked) this.request()
  }

  /** Something that is synced may have changed here, by the user or by a sync. */
  localChanged(): void {
    if (!this.active) return
    this.lastChangeAt = performance.now()
    this.waiting = true
    if (!this.changeTimer) this.lookLater(SETTLE_MS)
  }

  /** A sync began, whoever asked for it. */
  began(): void {
    if (this.running) return
    let finish!: () => void
    const done = new Promise<void>((resolve) => (finish = resolve))
    this.running = { done, finish }
  }

  /** A sync ended, whoever asked for it: the next one is due a full wait from now. */
  ended(outcome: AutoSyncOutcome): void {
    this.running?.finish()
    this.running = null
    const uploaded = this.uploading
    this.uploading = null
    if (!this.active) return
    this.blocked = outcome === 'blocked'
    if (outcome === 'retry' || outcome === 'trouble') {
      this.retryIn(this.retryDelay(outcome), outcome)
      return
    }
    this.failures = 0
    if (outcome === 'ok') this.warned = null
    this.schedule(PULL_INTERVAL_MS)
    if (this.blocked) return
    this.watchFolders()
    if (outcome === 'ok') void this.lookAtRest(uploaded)
  }

  /** Uploads changes that still wait for their turn, for as long as a quit can wait, then stops. */
  async flush(timeoutMs = EXIT_FLUSH_MS): Promise<void> {
    if (this.active) {
      let timer: Timer | undefined
      const timeout = new Promise<void>((resolve) => (timer = setTimeout(resolve, timeoutMs)))
      const work = this.uploadWaiting().catch((error: unknown) => this.warn(error))
      await Promise.race([work, timeout])
      clearTimeout(timer)
    }
    this.stop()
  }

  private async uploadWaiting(): Promise<void> {
    if (this.deps.hostReady()) await this.deps.handOver()
    await this.running?.done
    // Without these it would only fail, and the next start uploads the changes.
    if (!this.waiting || this.failures > 0 || this.blocked) return
    if (!this.deps.hostReady() || !this.deps.online() || !(await this.deps.ready())) return
    const changes = await this.deps.changes()
    if (changes !== null && changes !== this.left && this.active) await this.deps.sync()
  }

  /** Watches the folders that exist; one made later is found after the next sync. */
  private watchFolders(): void {
    for (const folder of this.deps.folders) {
      if (this.watchers.has(folder)) continue
      try {
        const watcher = watchUntilGone(folder, { persistent: false }, () => this.localChanged())
        watcher.on('error', (error) => {
          watcher.close()
          if (this.watchers.get(folder) === watcher) this.watchers.delete(folder)
          if (error instanceof WatchedFolderGoneError) {
            whenBack(
              folder,
              () => this.active && !this.watchers.has(folder),
              () => {
                this.watchFolders()
                this.localChanged()
              },
            )
          }
        })
        this.watchers.set(folder, watcher)
      } catch {
        // Not there yet, or the system has no watches left: the regular sync finds the changes.
      }
    }
  }

  private checkNetwork(): void {
    const online = this.deps.online()
    if (online && !this.wasOnline) this.request()
    this.wasOnline = online
  }

  private schedule(delayMs: number): void {
    if (this.pullTimer) clearTimeout(this.pullTimer)
    this.pullAt = performance.now() + delayMs
    this.pullTimer = setTimeout(() => {
      this.pullTimer = null
      void this.syncIf(() => this.pull())
    }, delayMs)
    this.pullTimer.unref?.()
  }

  /** The wait of a sync that is asked for, which the first minute may lengthen. */
  private soon(): number {
    return Math.max(GATHER_MS, this.quietUntil - performance.now())
  }

  private retryDelay(kind: keyof typeof FAILURE_DELAYS_MS): number {
    const delays = FAILURE_DELAYS_MS[kind]
    const failures = kind === this.failedAs ? this.failures : 0
    return delays[Math.min(failures, delays.length - 1)]!
  }

  private retryIn(delayMs: number, kind: keyof typeof FAILURE_DELAYS_MS): void {
    this.schedule(delayMs)
    this.failures = kind === this.failedAs ? this.failures + 1 : 1
    this.failedAs = kind
  }

  /** Syncs if the check says so. A sync reports how it ended; a check that fails is retried here. */
  private async syncIf(check: () => Promise<boolean>): Promise<void> {
    let due = false
    try {
      due = await check()
    } catch (error) {
      this.warn(error)
      this.retryCheck()
    }
    if (due) await this.deps.sync().catch((error: unknown) => this.warn(error))
    // There is a next look for as long as sync is on, or nothing would ever ask again.
    if (this.active && !this.running && !this.pullTimer) this.schedule(PULL_INTERVAL_MS)
  }

  private retryCheck(): void {
    // A sync that began meanwhile schedules the next one, unless it left that to the user.
    if (!this.active || this.running || this.blocked) return
    const delayMs = this.retryDelay('retry')
    // One that is due sooner serves as well.
    if (this.pullTimer && this.pullAt <= performance.now() + delayMs) return
    this.retryIn(delayMs, 'retry')
  }

  /** Whether the regular sync should run now. */
  private async pull(): Promise<boolean> {
    if (!this.active || this.running) return false
    if (!this.deps.online()) {
      // Once it is back, `checkNetwork` asks again.
      this.wasOnline = false
      return false
    }
    if (!this.deps.hostReady()) {
      this.schedule(GATHER_MS)
      return false
    }
    // A sync the user asks for meanwhile may be refused.
    this.blocked = false
    if (!(await this.deps.ready())) this.blocked = true
    return !this.blocked && this.active && !this.running
  }

  private lookLater(delayMs: number): void {
    if (this.changeTimer) clearTimeout(this.changeTimer)
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null
      void this.syncIf(() => this.look())
    }, delayMs)
    this.changeTimer.unref?.()
  }

  /** Whether there really are local changes to sync, and they have settled. */
  private async look(): Promise<boolean> {
    // Whatever a sync has to be asked for again brings the changes along.
    if (!this.active || this.blocked || this.failures > 0) return false
    if (this.running || !this.deps.hostReady() || performance.now() < this.quietUntil) {
      this.lookLater(SETTLE_MS)
      return false
    }
    const quietFor = performance.now() - this.lastChangeAt
    const changes = await this.deps.changes()
    if (changes === null || changes === this.left) {
      this.seen = null
      this.waiting = false
      return false
    }
    // Many signals change nothing that is synced; those must not put off an upload for good.
    if (quietFor < SETTLE_MS && changes !== this.seen) {
      this.seen = changes
      this.lookLater(SETTLE_MS - quietFor)
      return false
    }
    this.seen = null
    if (!this.deps.online()) {
      this.wasOnline = false
      return false
    }
    if (!(await this.deps.ready()) || !this.active || this.running) return false
    this.uploading = changes
    return true
  }

  /** Finds what the user changed while the sync ran. */
  private async lookAtRest(uploaded: string | null): Promise<void> {
    const rest = await this.deps.changes().catch(() => null)
    if (!this.active) return
    const settled = rest === null || rest === uploaded
    this.left = settled ? rest : null
    this.waiting = !settled
    if (!settled) this.localChanged()
  }

  private warn(error: unknown): void {
    const message = String(error)
    if (message === this.warned) return
    this.warned = message
    this.deps.warn(`Automatic config sync: ${message}`)
  }

  private clearTimers(): void {
    if (this.pullTimer) clearTimeout(this.pullTimer)
    if (this.changeTimer) clearTimeout(this.changeTimer)
    if (this.networkTimer) clearInterval(this.networkTimer)
    this.pullTimer = null
    this.changeTimer = null
    this.networkTimer = null
    for (const watcher of this.watchers.values()) watcher.close()
    this.watchers.clear()
    this.seen = null
    this.left = null
    this.waiting = false
  }
}
