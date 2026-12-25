// Tracks unreadable state files and backup copies pausing auto-archive, watching `state/` while
// auto-archive is enabled so removing backups resumes archiving without a restart.

import type { FSWatcher } from 'node:fs'
import type { LogFn } from '../storage'
import { watchUntilGone } from '../watch-until-gone'

export interface UnreadSource {
  /** The copies to move away, or the files themselves while there is no copy. Empty when all read. */
  holdFiles(): string[]
  /** Looks for the copies again. */
  refresh(): Promise<unknown>
}

export interface IdleArchivePauseDeps {
  stateDir: string
  active(): boolean
  watchState?: (stateDir: string, listener: () => void) => Pick<FSWatcher, 'close' | 'on'>
  onChanged(files: string[]): void
  onResumed(): void
  log: LogFn
}

/** Adapts a `JsonFile` (or compatible store) into an `UnreadSource`. */
export function jsonFileSource(file: {
  readonly unreadPath: string | null
  refreshUnread(): Promise<unknown>
}): UnreadSource {
  return {
    holdFiles: () => (file.unreadPath ? [file.unreadPath] : []),
    refresh: () => file.refreshUnread(),
  }
}

export class IdleArchivePause {
  private readonly sources: UnreadSource[] = []
  private started = false
  private stopped = false
  private lastActive = false
  private lastKey = ''
  private watcher: Pick<FSWatcher, 'close' | 'on'> | null = null
  private watchTimer: ReturnType<typeof setTimeout> | null = null
  private queue: Promise<string[]> = Promise.resolve([])

  constructor(private readonly deps: IdleArchivePauseDeps) {}

  /** Registers unread sources checked on every refresh. */
  add(...sources: readonly UnreadSource[]): void {
    this.sources.push(...sources)
  }

  /** Whether the last completed refresh saw any file pausing auto-archive. */
  get paused(): boolean {
    return this.lastKey !== ''
  }

  /** Begins tracking once the host has finished loading all persisted stores. */
  start(): Promise<string[]> {
    if (this.stopped) return Promise.resolve([])
    this.started = true
    this.lastActive = this.deps.active()
    return this.refresh(false)
  }

  /** Stops watching `state/` and suppresses further refreshes during host shutdown. */
  stop(): void {
    this.stopped = true
    this.closeWatcher()
  }

  /** Syncs the `state/` watcher when auto-archive turns on or off in settings. */
  syncActive(): void {
    const active = this.deps.active()
    if (active === this.lastActive) return
    this.lastActive = active
    if (!active) {
      this.closeWatcher()
    } else if (this.started && !this.stopped) {
      void this.refresh()
    }
  }

  /** Re-checks all unread sources, resuming auto-archive and notifying windows on change. */
  refresh(notify = true): Promise<string[]> {
    if (!this.started || this.stopped) return Promise.resolve([])
    const next = this.queue
      .catch(() => [])
      .then(async () => {
        if (this.stopped) return []
        await Promise.all(this.sources.map((source) => this.recheck(source)))
        if (this.stopped) return []
        const files = this.holdFiles()
        const key = files.join('\0')
        const prev = this.lastKey
        this.lastKey = key
        this.syncWatcher(files.length > 0)
        if (prev !== key) {
          if (prev !== '' && key === '') this.deps.onResumed()
          if (notify) this.deps.onChanged(files)
        }
        return files
      })
    this.queue = next
    return next
  }

  /** The host waits for the first look, so a source that fails must not keep it from starting. */
  private async recheck(source: UnreadSource): Promise<void> {
    try {
      await source.refresh()
    } catch (error) {
      this.logFailure(error)
    }
  }

  private holdFiles(): string[] {
    const files: string[] = []
    for (const source of this.sources) {
      try {
        files.push(...source.holdFiles())
      } catch (error) {
        this.logFailure(error)
      }
    }
    return [...new Set(files)].sort()
  }

  private logFailure(error: unknown): void {
    this.deps.log('warn', `Could not check what may pause auto-archive: ${String(error)}`)
  }

  private closeWatcher(): void {
    if (this.watchTimer) {
      clearTimeout(this.watchTimer)
      this.watchTimer = null
    }
    this.watcher?.close()
    this.watcher = null
  }

  private syncWatcher(paused: boolean): void {
    if (!paused || !this.deps.active() || this.stopped) {
      this.closeWatcher()
      return
    }
    if (this.watcher) return
    const onChange = (): void => {
      if (this.watchTimer) clearTimeout(this.watchTimer)
      this.watchTimer = setTimeout(() => {
        this.watchTimer = null
        if (!this.stopped) void this.refresh()
      }, 150)
      this.watchTimer.unref?.()
    }
    try {
      const watcher = this.deps.watchState
        ? this.deps.watchState(this.deps.stateDir, onChange)
        : watchUntilGone(this.deps.stateDir, { persistent: false }, onChange)
      watcher.on('error', () => this.closeWatcher())
      this.watcher = watcher
    } catch {
      // A state folder that cannot be watched still refreshes on ticks and requests.
    }
  }
}
