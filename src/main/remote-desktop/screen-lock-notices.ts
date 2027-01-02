// Keeps whether the computer is locked, and tells viewers that it is, which nobody can see past or
// undo from there.

import type { RemoteDesktopNoticeCode } from '@shared/remote-desktop'

// Shown as they are by viewers that do not know the two codes.
const LOCKED_MESSAGE = 'The computer is locked. Unlock it at the computer itself.'
const UNLOCKED_MESSAGE = 'The computer is unlocked again.'

/** How long after one answer the system is asked again, while a viewer waits for the unlock. */
export const LOCK_RECHECK_MS = 5_000

export interface ScreenLockViewer {
  viewerId: string
  closing: boolean
}

export interface ScreenLockNoticesHost<V extends ScreenLockViewer> {
  /** Whether the OS session is locked now; null when that cannot be told. */
  isScreenLocked?: () => Promise<boolean | null>
  /** `locked` is not what it was. */
  lockChanged?(): void
  requireAnswer?(): boolean
  viewers(): readonly V[]
  notice(viewer: V, code: RemoteDesktopNoticeCode, message: string): void
  /** Ends the wait of an agent for a picture that will not come. */
  rejectFrameWaiters(viewerId: string, message: string): void
}

export class ScreenLockNotices<V extends ScreenLockViewer> {
  /**
   * Whether the computer counts as locked; null until the system was asked. When the system cannot
   * tell, its last word holds, and without one the computer counts as unlocked.
   */
  locked: boolean | null
  private changes = 0
  /** The viewers whose last word was that the computer is locked. */
  private readonly told = new Set<V>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private asking: Promise<boolean | null> | null = null

  constructor(private readonly host: ScreenLockNoticesHost<V>) {
    this.locked = host.isScreenLocked ? null : false
  }

  /** Whether the computer is locked now, by the system; null when that cannot be told. */
  ask(): Promise<boolean | null> {
    return (this.asking ??= this.query())
  }

  /** Keeps what the system says, unless the computer was locked or unlocked meanwhile. */
  private async query(): Promise<boolean | null> {
    const { changes } = this
    const answer = (await this.host.isScreenLocked?.().catch(() => null)) ?? null
    this.asking = null
    const old = changes !== this.changes
    if (!old && (answer !== null || (this.locked === null && !this.host.requireAnswer?.()))) {
      this.keep(answer === true)
    }
    this.watch()
    return old ? this.locked : answer
  }

  /** The OS session was locked, or unlocked. */
  changed(locked: boolean): void {
    this.changes += 1
    this.keep(locked)
    // A viewer that a recheck told of the unlock already does not hear of it twice.
    const viewers = locked ? this.host.viewers() : [...this.told]
    for (const viewer of viewers) this.tell(viewer, locked)
    this.watch()
  }

  /** Tells a viewer that just connected, when the computer has been locked since before. */
  async connected(viewer: V): Promise<void> {
    const { changes } = this
    const locked = await this.ask()
    // A change while the system was asked is newer than its answer, and every viewer heard of it.
    if (locked && changes === this.changes) this.tell(viewer, true)
  }

  /** Viewers left: with none that waits for the unlock, the system is not asked any more. */
  left(): void {
    const viewers = this.host.viewers()
    for (const viewer of this.told) if (!viewers.includes(viewer)) this.told.delete(viewer)
    this.watch()
  }

  private keep(locked: boolean): void {
    if (this.locked === locked) return
    this.locked = locked
    this.host.lockChanged?.()
    if (this.host.requireAnswer?.()) {
      for (const viewer of locked ? this.host.viewers() : [...this.told]) this.tell(viewer, locked)
    }
  }

  /**
   * The system does not always say that it was unlocked, so it is asked until it is, while a viewer
   * was told of the lock or goes without the clipboard because of it.
   */
  private watch(): void {
    if (this.told.size === 0 && !(this.locked !== false && this.host.viewers().length > 0)) {
      if (this.timer) clearTimeout(this.timer)
      this.timer = null
    } else if (!this.timer && !this.asking && this.host.isScreenLocked) {
      this.timer = setTimeout(() => void this.recheck(), LOCK_RECHECK_MS)
      this.timer.unref?.()
    }
  }

  private async recheck(): Promise<void> {
    this.timer = null
    const { changes } = this
    const locked = await this.ask()
    // No answer is no unlock: the next one may tell, and the system's own event still does.
    if (locked !== false || changes !== this.changes) return
    for (const viewer of [...this.told]) this.tell(viewer, false)
    this.watch()
  }

  private tell(viewer: V, locked: boolean): void {
    if (viewer.closing || !this.host.viewers().includes(viewer)) return
    if (!locked) {
      this.told.delete(viewer)
      this.host.notice(viewer, 'screen_unlocked', UNLOCKED_MESSAGE)
      return
    }
    if (this.told.has(viewer) && this.host.requireAnswer?.()) return
    this.told.add(viewer)
    this.host.notice(viewer, 'screen_locked', LOCKED_MESSAGE)
    this.host.rejectFrameWaiters(viewer.viewerId, LOCKED_MESSAGE)
  }
}
