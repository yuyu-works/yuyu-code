import { randomUUID } from 'node:crypto'
import { app, BrowserWindow, dialog, type IpcMainEvent, type WebContents } from 'electron'
import { closeBehavior } from '@shared/close-behavior'
import type { BusySession, BusyTerminal } from '@shared/host-control'
import type { QuitRequest, RunningWork, UnsavedFile } from '@shared/ipc'
import type { SettingsFile } from '@shared/settings'
import {
  LOCAL_UPDATE_INITIATOR,
  restartWaitsFor,
  summarizeBusyTerminalDetails,
  updateConfirmationChoices,
  type UpdateBusySummary,
  type UpdateConfirmationAction,
  type UpdateConfirmationRequest,
  type UpdateInitiator,
  type UpdateOutcomeCode,
} from '@shared/updates'
import { sendEvent } from './events'
import { appName, t } from './i18n'
import { liveContents } from './live-contents'
import { createLogger } from './log'
import { onPageGone } from './page-cleanup'
import type { BusyQueryResult } from './utility-host-core'
import { appWindows, currentWindow, hideOnClose, hidesOnClose, isHiddenOnClose } from './window'

const log = createLogger('quit')

const BUSY_TIMEOUT_MS = 2000
// Time limit for the renderer page to acknowledge `app:confirm-quit` before falling back to a
// native dialog when the page is unresponsive.
export const CONFIRM_ACK_TIMEOUT_MS = 3000
// Cap waiting for renderer pages to flush pending work (e.g. delayed Inbox answers) before hosts stop.
export const FLUSH_BEFORE_QUIT_TIMEOUT_MS = 1500
// Capturing interrupted sessions right before stopping hosts can run under heavy CPU/IO load.
const UPDATE_RESUME_TIMEOUT_MS = 5000
// If installing an update does not quit the app, quit anyway: the hosts are already stopped.
const INSTALL_FALLBACK_MS = 10_000

export type UpdateRestartPrepareResult = 'proceed' | 'launched' | 'aborted'

export interface QuitRequestOptions {
  initiator?: UpdateInitiator
  requestId?: string
  onRelaunch?: () => Promise<void>
}

export interface QuitDeps {
  settings(): SettingsFile
  busySessions(timeoutMs: number): Promise<BusySession[]>
  busyTerminals(timeoutMs: number): Promise<BusyTerminal[]>
  /** Tri-state busy session query distinguishing confirmed idle from timeouts. */
  queryBusySessions?(timeoutMs: number): Promise<BusyQueryResult<BusySession>>
  /** Tri-state busy terminal query distinguishing confirmed idle from timeouts. */
  queryBusyTerminals?(timeoutMs: number): Promise<BusyQueryResult<BusyTerminal>>
  /** Stops both hosts and flushes every pending write. */
  shutDown(): Promise<void>
  /** Captures running user sessions right before stopping hosts for an immediate update restart. */
  captureUpdateResume?(timeoutMs: number): Promise<void>
  /** Clears any staged update-resume file when an update restart fails, cancels, or is skipped. */
  clearUpdateResume?(): Promise<void>
  /** Runs right before exit hides every window, so main can snapshot final visible window bounds. */
  onBeforeHideWindows?(): void
  /**
   * Runs as soon as quitting becomes irreversible (before `shutDown()` or right when a Windows
   * update installer launches), clearing the running marker early so an OS or installer kill
   * mid-shutdown does not trigger a false unexpected-exit notice.
   */
  onExitCommitted?(): void
  /** Runs once shutdown is finished and quitting is irreversible, before handing off to quit/update. */
  onCleanExit?(reason: QuitReason): void
  installUpdate(): Promise<void>
  /** Update where updates are not installed: moves the app to /Applications; false when it stays. */
  moveApp(): Promise<boolean>
  /** The user chose to restart to update once the working sessions or busy terminals finish. */
  restartWhenIdle(initiator?: UpdateInitiator, requestId?: string, busy?: UpdateBusySummary): void
  /** Current ready/available update version, for confirmation payloads. */
  updateVersion?(): string | null
  /** Reports when an update restart enters or leaves the timing confirmation state. */
  onUpdateConfirmation?(confirmation: UpdateConfirmationRequest | null): void
  /** Reports when a pending update confirmation was cancelled. */
  onUpdateCancelled?(info: {
    requestId: string | null
    by: 'local' | 'remote' | 'host'
    code: UpdateOutcomeCode
  }): void
  /**
   * Runs right before `shutDown()` for an update restart so main can flush final remote status
   * and (on Windows) handle native host confirmation while remote access is still connected.
   */
  onUpdateRestarting?(info: {
    requestId: string | null
    initiator: UpdateInitiator
    onInstallerLaunched?: () => void
  }): Promise<UpdateRestartPrepareResult> | UpdateRestartPrepareResult | void
}

type Phase = 'idle' | 'asking' | 'stopping' | 'done'
type FlushStatus = 'pending' | 'saved' | 'failed'
interface PendingFlush {
  background: boolean
  version: number
  warned: boolean
  leave: () => void
}
export type QuitReason = Exclude<QuitRequest['reason'], 'close'> | 'move'

/**
 * Stop and go on, stay, close the windows and keep the work running in the background, or restart
 * to update once the working sessions finish.
 */
export type QuitAnswer = boolean | 'save' | 'background' | 'when-idle'

interface AskResolution {
  answer: QuitAnswer
  by: 'local' | 'remote' | 'host'
  cancelCode?: UpdateOutcomeCode
  /** Clears an expired/idle confirmation silently back to `ready` without emitting `cancelled`. */
  silent?: boolean
}

interface PendingAnswer {
  request: QuitRequest
  window: BrowserWindow | null
  contents: WebContents | null
  remoteInitiated: boolean
  updateRequestId: string | null
  acknowledged: boolean
  nativeOpen: boolean
  saving?: boolean
  saveUpdate?: (pending: PendingAnswer) => Promise<void>
  acknowledge(): void
  fallBack(): void
  resolve(resolution: AskResolution): void
}

interface QueuedQuitRequest {
  reason: QuitReason
  confirmed: boolean
  resumeAfterUpdate: boolean
  options: QuitRequestOptions | undefined
}

// IPC copies the arrays. Saving a file or reordering the same editors needs no new
// confirmation, but a second editor with the same display name still counts.
function additions<T>(before: T[] = [], after: T[] = [], key: (item: T) => string): T[] {
  if (!after.length || before === after) return []
  const counts = new Map<string, number>()
  for (const id of before.map(key)) counts.set(id, (counts.get(id) ?? 0) + 1)
  return after.filter((item) => {
    const id = key(item)
    const count = counts.get(id)
    if (!count) return true
    counts.set(id, count - 1)
    return false
  })
}

const fileKey = ({ projectPath, path }: UnsavedFile) => JSON.stringify([projectPath, path])
const guardKey = (name: string) => name

/**
 * Every way out of the app, including a restart to update: ask when agents or terminal
 * commands are running or files have unsaved edits, then stop the hosts cleanly and flush state
 * before quitting. On macOS it also asks before a window with unsaved edits closes.
 */
export class QuitFlow {
  private phase: Phase = 'idle'
  private runSeq = 0
  private committed = false
  private nextId = 1
  private pending: PendingAnswer | null = null
  /** True while `confirmClose()` is awaiting an answer for a single window's unsaved files. */
  private askingClose = false
  /** Quit/restart/update request queued while `confirmClose()` was open so it is never dropped. */
  private queuedAfterClose: QueuedQuitRequest | null = null
  /** Local quit request queued while a non-quit confirmation settles so quit is never dropped. */
  private queuedAfterAsk: QueuedQuitRequest | null = null
  /** Windows currently reported unresponsive by Electron, cleared when responsive again. */
  private readonly unresponsiveWindows = new WeakSet<BrowserWindow>()
  /** Tracks an active native `dialog.showMessageBox` so a second box never stacks on top. */
  private nativeDialog: Promise<void> | null = null
  /** Guards each `PendingAnswer` from entering `askNatively()` more than once. */
  private readonly nativeAsked = new WeakSet<PendingAnswer>()
  private systemShuttingDown = false
  /** Each page's files with unsaved edits, as it last said. */
  private readonly unsaved = new Map<number, UnsavedFile[]>()
  /** Each page's dirty unsaved-guard editor names (e.g. Role editor, Bot memory), as it last said. */
  private readonly unsavedGuards = new Map<number, string[]>()
  /** Pages that currently hold pending work to flush before main stops background hosts. */
  private readonly pendingFlush = new Map<number, PendingFlush>()
  private readonly fileSaves = new Map<
    number,
    { owner: WebContents; finish: (saved: boolean) => void }
  >()
  private nextFlushVersion = 1
  private readonly flushWarnings = new Map<number, AbortController>()
  /** Active `app:flush-before-quit` waiters keyed by `<flushId>:<webContentsId>`. */
  private readonly flushResolvers = new Map<string, (status: FlushStatus) => void>()
  /** A window the user agreed to close with its unsaved edits. */
  private closing: BrowserWindow | null = null
  /** The user chose to keep the work running: the windows close and the app stays. */
  private background = false
  /** How a restart starts the next run, asked for once it goes ahead. */
  private relaunch: (() => Electron.RelaunchOptions) | null = null

  constructor(private readonly deps: QuitDeps) {
    app.on('before-quit', (event) => {
      if (this.phase === 'done') return
      event.preventDefault()
      this.request('quit')
    })
  }

  get quitting(): boolean {
    return this.committed || this.phase === 'done'
  }

  /** Whether the app stays without windows, as the setting or the user's answer to a quit says. */
  get staysInBackground(): boolean {
    return closeBehavior(this.deps.settings(), this.background) !== 'quit'
  }

  /** What a restart would stop now, which the update dialog shows before it asks. */
  async runningWork(): Promise<RunningWork> {
    const [sessions, terminals] = await Promise.all([
      this.deps.busySessions(BUSY_TIMEOUT_MS),
      this.deps.busyTerminals(BUSY_TIMEOUT_MS),
    ])
    return { sessions, terminals }
  }

  /**
   * Live busy summary for re-evaluating an active `awaiting_confirmation` prompt.
   * Returns `null` when a host busy query times out or fails so callers never treat unknown as idle.
   */
  async confirmationBusySummary(timeoutMs = BUSY_TIMEOUT_MS): Promise<UpdateBusySummary | null> {
    try {
      let sessions: BusySession[]
      let terminals: BusyTerminal[]
      if (this.deps.queryBusySessions && this.deps.queryBusyTerminals) {
        const [sessRes, termRes] = await Promise.all([
          this.deps.queryBusySessions(timeoutMs),
          this.deps.queryBusyTerminals(timeoutMs),
        ])
        if (!sessRes.ok || !termRes.ok) return null
        sessions = sessRes.items
        terminals = termRes.items
      } else {
        ;[sessions, terminals] = await Promise.all([
          this.deps.busySessions(timeoutMs),
          this.deps.busyTerminals(timeoutMs),
        ])
      }
      const waitableSessions = sessions.filter(restartWaitsFor).length
      const backgroundTerminals = terminals.filter((terminal) => terminal.background).length
      const terminalDetails = summarizeBusyTerminalDetails(terminals)
      // A page can clear its dirty list before its save receipt reaches us.
      const files = this.pending?.saving ? this.pending.request.unsaved : this.unsavedFiles()
      const unsavedFiles = files.length + this.unsavedGuardCount()
      return {
        sessions: sessions.length,
        waitableSessions,
        terminals: terminals.length,
        ...(backgroundTerminals > 0 ? { backgroundTerminals } : {}),
        ...(terminalDetails.length > 0 ? { terminalDetails } : {}),
        unsavedFiles,
      }
    } catch {
      return null
    }
  }

  /** Quits and starts Kettu again with `relaunch`'s arguments, asking first as quitting does. */
  restart(
    relaunch: () => Electron.RelaunchOptions,
    confirmed = false,
    onRelaunch?: () => Promise<void>,
  ): boolean {
    if (this.phase !== 'idle' && (!this.askingClose || this.queuedAfterClose !== null)) {
      return false
    }
    this.relaunch = relaunch
    return this.request('restart', confirmed, false, { onRelaunch })
  }

  /**
   * Starts quitting, or restarting, unless that is under way already. `confirmed`: the user saw
   * the running work and chose to stop it, so only unsaved files are asked about.
   * `resumeAfterUpdate`: only true for immediate user-initiated update restarts, never for normal
   * quits, wait-for-idle restarts, or system shutdowns.
   */
  request(
    reason: QuitReason,
    confirmed = false,
    resumeAfterUpdate = reason === 'update',
    options?: QuitRequestOptions,
  ): boolean {
    if (this.phase !== 'idle') {
      if (this.askingClose) {
        if (this.queuedAfterClose !== null) return false
        this.queuedAfterClose = { reason, confirmed, resumeAfterUpdate, options }
        const pending = this.pending
        if (pending && pending.request.reason === 'close' && !pending.nativeOpen) {
          this.dismissRendererPrompt(pending)
          pending.resolve({ answer: false, by: 'host' })
        }
        return true
      }
      const pending = this.pending
      if (this.phase === 'asking' && pending !== null) {
        if (this.systemShuttingDown) {
          this.settlePendingForShutdown()
          return true
        }
        const normalizedReason = reason === 'move' ? 'update' : reason
        if (pending.request.reason === normalizedReason && !pending.remoteInitiated) {
          if (pending.nativeOpen) return false
          if (!pending.acknowledged) {
            pending.fallBack()
            return true
          }
          const win = pending.window
          if (win && !win.isDestroyed()) {
            if (win.isMinimized()) win.restore()
            win.show()
            win.focus()
          }
          return false
        }
        if (
          reason === 'quit' &&
          pending.request.reason !== 'quit' &&
          this.queuedAfterAsk === null
        ) {
          this.queuedAfterAsk = { reason, confirmed, resumeAfterUpdate, options }
          if (!pending.nativeOpen) {
            this.dismissRendererPrompt(pending)
            pending.resolve({ answer: false, by: 'local', cancelCode: 'user_cancelled' })
          }
          return true
        }
      }
      return false
    }
    if (this.flushWarnings.size) {
      if (!this.systemShuttingDown && (reason === 'quit' || reason === 'restart')) return false
      for (const warning of this.flushWarnings.values()) warning.abort()
    }
    void this.run(reason, confirmed, resumeAfterUpdate, options).catch(async (error: unknown) => {
      log.error('Quit failed; quitting anyway', error)
      if (!this.committed) {
        this.committed = true
        this.deps.onBeforeHideWindows?.()
        this.hideWindowsForExit()
      }
      await this.deps.clearUpdateResume?.().catch(() => {})
      this.relaunch = null
      this.phase = 'done'
      this.deps.onCleanExit?.(reason)
      app.quit()
    })
    return true
  }

  /** The renderer's answer to `app:confirm-quit`. */
  respond(id: number, answer: QuitAnswer, sender?: WebContents): void {
    const save = this.fileSaves.get(id)
    if (save && save.owner === sender && typeof answer === 'boolean') return save.finish(answer)
    const pending = this.pending
    if (
      !pending ||
      pending.request.id !== id ||
      (sender && pending.contents !== sender) ||
      pending.saving
    )
      return
    if (answer === 'save') {
      if (!pending.request.unsaved.length || pending.request.reason === 'close') return
      if (pending.saveUpdate) {
        pending.saving = true
        void pending.saveUpdate(pending).catch((error: unknown) => {
          if (this.pending !== pending) return
          log.error('Could not save files for update', error)
          this.dismissRendererPrompt(pending)
          pending.resolve({ answer: false, by: 'local' })
        })
        return
      }
    }
    if (answer === 'background' && !pending.request.keepRunning) return
    if (answer === 'when-idle' && !pending.request.whenIdle) return
    pending.resolve({ answer, by: 'local' })
  }

  isSavingUpdate(requestId: string): boolean {
    return this.pending?.updateRequestId === requestId && this.pending.saving === true
  }

  /**
   * Resolves a pending update confirmation by its remote `requestId` (from the initiating device
   * or a local caller), dismissing any open desktop confirmation dialog.
   */
  respondUpdate(
    requestId: string,
    action: UpdateConfirmationAction,
    by: 'local' | 'remote' = 'remote',
  ): boolean {
    const pending = this.pending
    if (!pending || pending.updateRequestId !== requestId) return false
    if (pending.saving && action !== 'cancel') return action === 'now'
    if (action === 'whenIdle' && !pending.request.whenIdle) return false
    const answer: QuitAnswer = action === 'now' ? true : action === 'whenIdle' ? 'when-idle' : false
    this.dismissRendererPrompt(pending)
    pending.resolve({
      answer,
      by,
      ...(action === 'cancel' ? { cancelCode: 'user_cancelled' as const } : {}),
    })
    return true
  }

  /** Cancels a pending update confirmation from the host (for example when device access is revoked). */
  cancelPendingUpdate(requestId: string, code: UpdateOutcomeCode = 'permission_revoked'): boolean {
    const pending = this.pending
    if (!pending || pending.updateRequestId !== requestId) return false
    this.dismissRendererPrompt(pending)
    pending.resolve({ answer: false, by: 'host', cancelCode: code })
    return true
  }

  /**
   * Silently dismisses a pending update confirmation (e.g. host became idle, confirmation TTL
   * expired, or the remote initiator went offline), returning QuitFlow to `idle` without emitting
   * a `cancelled` outcome.
   */
  clearPendingUpdate(requestId: string): boolean {
    const pending = this.pending
    if (!pending || pending.updateRequestId !== requestId) return false
    this.dismissRendererPrompt(pending)
    // Transition back to `idle` synchronously so an immediate follow-up `updates.restart` in the
    // same turn (after stale confirmation expiry) is not rejected as an overlapping restart.
    if (this.phase === 'asking') this.phase = 'idle'
    pending.resolve({ answer: false, by: 'host', silent: true })
    return true
  }

  /** The page had no listener for `app:confirm-quit`; ask natively instead for local prompts. */
  unhandled(id: number, webContents: WebContents): void {
    const save = this.fileSaves.get(id)
    if (save?.owner === webContents) return save.finish(false)
    if (this.pending?.request.id !== id || this.pending.contents !== webContents) return
    this.pending.fallBack()
  }

  /** The page received `app:confirm-quit` and is showing the confirmation dialog. */
  acknowledged(id: number, webContents: WebContents): void {
    if (this.pending?.request.id !== id || this.pending.contents !== webContents) return
    this.pending.acknowledge()
  }

  /** Each true signal reports new work, even if older work is still in flight. */
  setPendingFlush(webContents: WebContents, pending: boolean | 'background'): void {
    const id = webContents.id
    const previous = this.pendingFlush.get(id)
    if (!pending) {
      previous?.leave()
      this.pendingFlush.delete(id)
    } else if (!webContents.isDestroyed()) {
      const leave = previous?.leave ?? onPageGone(webContents, () => this.pendingFlush.delete(id))
      this.pendingFlush.set(id, {
        background: pending === 'background',
        version: this.nextFlushVersion++,
        warned: false,
        leave,
      })
    }
  }

  flushStarted(id: number, webContents: WebContents): void {
    this.flushResolvers.get(`${id}:${webContents.id}`)?.('pending')
  }

  /** The page finished flushing pending work requested by `app:flush-before-quit`. */
  flushedBeforeQuit(id: number, webContents: WebContents, succeeded = true): void {
    const done = this.flushResolvers.get(`${id}:${webContents.id}`)
    if (done) done(succeeded ? 'saved' : 'failed')
  }

  /**
   * On Windows and Linux, closing the last window quits, hides or minimizes, as the setting says.
   * Quitting goes through the flow first. Hiding closes the page, so its unsaved edits ask first;
   * minimizing keeps it. On macOS the last window hides instead, unless it has unsaved edits.
   */
  watchWindow(window: BrowserWindow): void {
    // Coming back to a window ends a choice to keep running: closing it goes as the setting says.
    this.background = false
    // A page that lost its process lost its edits with it.
    const contents = window.webContents
    // Kept, since the page may be gone by the time the window closes.
    const contentsId = contents.id
    window.on('unresponsive', () => this.unresponsiveWindows.add(window))
    window.on('responsive', () => this.unresponsiveWindows.delete(window))
    window.once('closed', () => this.unresponsiveWindows.delete(window))
    contents.on('render-process-gone', () => {
      this.unsaved.delete(contentsId)
      this.unsavedGuards.delete(contentsId)
      this.setPendingFlush(contents, false)
    })
    let preparingClose = false
    const prepareClose = (event: Electron.Event): void => {
      if (
        !preparingClose &&
        !this.hasUnsavedForWindow(contentsId) &&
        !this.pendingFlush.has(contentsId)
      )
        return
      event.preventDefault()
      if (preparingClose) return
      preparingClose = true
      void this.confirmClose(window, contentsId).finally(() => {
        preparingClose = false
      })
    }
    window.on('close', (event) => {
      if (this.phase === 'done' || this.closing === window) return
      if (this.systemShuttingDown) {
        event.preventDefault()
        this.request('quit')
        return
      }
      if (this.flushWarnings.has(contentsId)) {
        event.preventDefault()
        return
      }
      if (process.platform === 'darwin') {
        // The last window hides with its page as it was, for the Dock icon or the menu to bring
        // back; one with unsaved edits asks and closes as before.
        if (hidesOnClose(window) && !this.hasUnsavedForWindow(contentsId)) {
          event.preventDefault()
          hideOnClose(window)
          return
        }
        prepareClose(event)
        return
      }
      if (appWindows().some((other) => other !== window)) {
        prepareClose(event)
        return
      }
      const behavior = closeBehavior(this.deps.settings(), this.background)
      if (behavior === 'hide') {
        prepareClose(event)
        return
      }
      event.preventDefault()
      if (behavior === 'minimize') {
        // While a question is open or the app is quitting, the window stays as it is.
        if (this.phase === 'idle') window.minimize()
        return
      }
      this.request('quit')
    })
  }

  /** A page's files with unsaved edits; they count until it changes them or goes away. */
  setUnsaved(webContents: WebContents, files: UnsavedFile[]): void {
    if (!this.unsaved.has(webContents.id)) {
      onPageGone(webContents, () => this.unsaved.delete(webContents.id))
    }
    this.unsaved.set(webContents.id, files)
  }

  /** A page's dirty shared unsaved-guard editor names; they count until cleared or the page goes away. */
  setUnsavedGuards(webContents: WebContents, names: string[]): void {
    if (!this.unsavedGuards.has(webContents.id)) {
      onPageGone(webContents, () => this.unsavedGuards.delete(webContents.id))
    }
    this.unsavedGuards.set(webContents.id, names)
  }

  private hasUnsavedForWindow(webContentsId: number): boolean {
    return (
      (this.unsaved.get(webContentsId)?.length ?? 0) > 0 ||
      (this.unsavedGuards.get(webContentsId)?.length ?? 0) > 0
    )
  }

  private unsavedFiles(): UnsavedFile[] {
    return [...this.unsaved.values()].flat()
  }

  private unsavedGuardEntries(): { webContentsId: number; names: string[] }[] {
    const result: { webContentsId: number; names: string[] }[] = []
    for (const [webContentsId, names] of this.unsavedGuards.entries()) {
      if (names.length > 0) result.push({ webContentsId, names })
    }
    return result
  }

  private unsavedGuardCount(): number {
    let total = 0
    for (const names of this.unsavedGuards.values()) total += names.length
    return total
  }

  private windowFor(webContentsId: number): BrowserWindow | null {
    for (const window of BrowserWindow.getAllWindows()) {
      if (liveContents(window)?.id === webContentsId) return window
    }
    for (const window of appWindows()) {
      if (liveContents(window)?.id === webContentsId) return window
    }
    const current = currentWindow()
    return liveContents(current)?.id === webContentsId ? current : null
  }

  /** The system is going down: no question would get an answer in time. */
  systemShutdown(): void {
    this.systemShuttingDown = true
    for (const save of this.fileSaves.values()) save.finish(false)
    for (const warning of this.flushWarnings.values()) warning.abort()
    this.settlePendingForShutdown()
  }

  private settlePendingForShutdown(): void {
    if (this.askingClose) {
      this.queuedAfterClose ??= {
        reason: 'quit',
        confirmed: true,
        resumeAfterUpdate: false,
        options: undefined,
      }
      const pending = this.pending
      if (pending) {
        this.dismissRendererPrompt(pending)
        pending.resolve({ answer: false, by: 'host' })
      }
      return
    }
    const pending = this.pending
    if (!pending) return
    this.dismissRendererPrompt(pending)
    pending.resolve({ answer: true, by: 'host' })
  }

  private drainQueuedAfterAsk(): void {
    const queued = this.queuedAfterAsk
    this.queuedAfterAsk = null
    if (queued) {
      this.request(queued.reason, queued.confirmed, queued.resumeAfterUpdate, queued.options)
    }
  }

  private async confirmClose(window: BrowserWindow, contentsId: number): Promise<void> {
    if (this.phase !== 'idle') return
    this.phase = 'asking'
    this.askingClose = true
    let answer: QuitAnswer = true
    try {
      const guardNames = this.unsavedGuards.get(contentsId) ?? []
      if (guardNames.length > 0) {
        ;({ answer } = await this.ask(
          {
            id: this.nextId++,
            reason: 'close',
            sessions: [],
            terminals: [],
            unsaved: [],
            unsavedGuards: [...guardNames],
            keepRunning: false,
            whenIdle: false,
          },
          window,
        ))
      }
      if (answer && !window.isDestroyed()) {
        const unsaved = this.unsaved.get(contentsId) ?? []
        if (unsaved.length > 0) {
          if (this.queuedAfterClose !== null) {
            // An app-wide quit/restart arrived while confirming guards; let it prompt for files.
            answer = false
          } else {
            ;({ answer } = await this.ask(
              {
                id: this.nextId++,
                reason: 'close',
                sessions: [],
                terminals: [],
                unsaved,
                keepRunning: false,
                whenIdle: false,
              },
              window,
            ))
          }
        }
      }
    } finally {
      this.askingClose = false
      this.phase = 'idle'
    }
    const queued = this.queuedAfterClose
    this.queuedAfterClose = null
    if (answer && !window.isDestroyed() && this.pendingFlush.has(contentsId)) {
      // Unload cannot wait for a reply queued behind another host call. Flush this page
      // after confirmation, leaving other windows free to close independently.
      const files = this.unsaved.get(contentsId)
      const guards = this.unsavedGuards.get(contentsId)
      const pending = this.pendingFlush.get(contentsId)!
      const status = (await this.flushPendingWindows([contentsId])).get(contentsId)
      // A slow queue or new edits need the page to stay alive. App quit has its own deadline.
      const edited =
        additions(files, this.unsaved.get(contentsId), fileKey).length > 0 ||
        additions(guards, this.unsavedGuards.get(contentsId), guardKey).length > 0
      const current = this.pendingFlush.get(contentsId)
      answer =
        this.phase === 'idle' && !edited && (!current || current.background || current.warned)
      if (!answer && this.phase === 'idle' && !this.systemShuttingDown && !queued) {
        this.warnBeforeClose(
          contentsId,
          edited
            ? 'changed'
            : status === 'failed' && current?.version === pending.version
              ? 'failed'
              : 'pending',
        )
      }
    }
    if (answer && !window.isDestroyed()) {
      this.closing = window
      this.unsaved.delete(contentsId)
      this.unsavedGuards.delete(contentsId)
      window.close()
    }
    if (queued) {
      this.request(queued.reason, queued.confirmed, queued.resumeAfterUpdate, queued.options)
    }
  }

  private async saveShownFiles(
    shown: Map<number, UnsavedFile[]>,
    reason: QuitRequest['reason'],
  ): Promise<UnsavedFile[]> {
    const results = await Promise.all(
      [...shown].map(async ([page, files]) => {
        if (!files.length) return []
        const owner = liveContents(this.windowFor(page))
        if (!owner) return files
        const id = this.nextId++
        const saved = await new Promise<boolean>((resolve) => {
          const finish = (ok: boolean) => {
            if (!this.fileSaves.delete(id)) return
            clearTimeout(timer)
            leave()
            resolve(ok)
          }
          const timer = setTimeout(() => finish(false), 15_000)
          const leave = onPageGone(owner, () => finish(false))
          this.fileSaves.set(id, { owner, finish })
          try {
            sendEvent(owner, 'app:confirm-quit', {
              id,
              reason,
              saveOnly: true,
              unsaved: files,
              sessions: [],
              terminals: [],
              keepRunning: false,
              whenIdle: false,
            })
          } catch {
            finish(false)
          }
        })
        if (reason === 'update' && saved) return []
        const requested = new Set(files.map(fileKey))
        const dirty = this.unsaved.get(page)?.filter((file) => requested.has(fileKey(file))) ?? []
        return dirty.length || saved ? dirty : files
      }),
    )
    return results.flat()
  }

  private checkSavedFiles(
    failures: UnsavedFile[],
    prompt?: PendingAnswer,
    shownGuards?: Map<number, string[]>,
  ): boolean {
    if (this.systemShuttingDown) return true
    if (prompt) failures.push(...additions(failures, this.unsavedFiles(), fileKey))
    const names = shownGuards
      ? this.unsavedGuardEntries().flatMap(({ webContentsId, names }) =>
          additions(shownGuards.get(webContentsId), names, guardKey),
        )
      : []
    if (!failures.length && !names.length) return true
    if (prompt) this.dismissRendererPrompt(prompt)
    const options: Electron.MessageBoxOptions = {
      type: 'warning',
      message: t('quit.saveFailed'),
      detail: [...failures.map((file) => [file.projectPath, file.path].join(' / ')), ...names].join(
        '\n',
      ),
    }
    const window = shownWindow()
    const warning = window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options)
    void warning.catch((error: unknown) => log.error('Could not show file save failure', error))
    return false
  }

  private nextUnsavedChanges(
    shownFiles: Map<number, UnsavedFile[]>,
    shownGuards: Map<number, string[]>,
  ) {
    for (const id of new Set([...this.unsaved.keys(), ...this.unsavedGuards.keys()])) {
      const files = this.unsaved.get(id) ?? []
      const guards = this.unsavedGuards.get(id) ?? []
      const unsaved = additions(shownFiles.get(id), files, fileKey)
      const unsavedGuards = additions(shownGuards.get(id), guards, guardKey)
      if (!unsaved.length && !unsavedGuards.length) continue
      const window = this.windowFor(id)
      if (!window) continue
      shownFiles.set(id, files)
      shownGuards.set(id, guards)
      return { window, unsaved, unsavedGuards }
    }
    return null
  }

  private async run(
    reason: QuitReason,
    confirmed: boolean,
    resumeAfterUpdate: boolean,
    options?: QuitRequestOptions,
  ): Promise<void> {
    const runId = ++this.runSeq
    this.phase = 'asking'
    const isUpdate = reason === 'update' || reason === 'move'
    let updateSave: PendingAnswer | undefined
    let shownFiles = new Map<number, UnsavedFile[]>()
    const shownGuards = new Map<number, string[]>()
    const initiator = options?.initiator ?? LOCAL_UPDATE_INITIATOR
    const requestId = options?.requestId ?? (isUpdate ? randomUUID() : null)
    if (!this.systemShuttingDown) {
      // Unsaved edits are lost on quitting, so they ask whatever the setting says.
      const [sessions, terminals] =
        this.deps.settings().general.confirmQuitWhileRunning && !confirmed
          ? await Promise.all([
              this.deps.busySessions(BUSY_TIMEOUT_MS),
              this.deps.busyTerminals(BUSY_TIMEOUT_MS),
            ])
          : [[], []]
      const unsaved = this.unsavedFiles()
      const guardCount = this.unsavedGuardCount()
      if (
        !this.systemShuttingDown &&
        (sessions.length > 0 || terminals.length > 0 || unsaved.length > 0 || guardCount > 0)
      ) {
        const waitableSessions = sessions.filter(restartWaitsFor).length
        const backgroundTerminals = terminals.filter((terminal) => terminal.background).length
        const terminalDetails = summarizeBusyTerminalDetails(terminals)
        const buildBusy = (unsavedCount: number): UpdateBusySummary => ({
          sessions: sessions.length,
          waitableSessions,
          terminals: terminals.length,
          ...(backgroundTerminals > 0 ? { backgroundTerminals } : {}),
          ...(terminalDetails.length > 0 ? { terminalDetails } : {}),
          unsavedFiles: unsavedCount,
        })
        const emitConfirmation = (busySummary: UpdateBusySummary): UpdateConfirmationAction[] => {
          const choices = updateConfirmationChoices(busySummary, reason === 'move')
          if (isUpdate && requestId) {
            this.deps.onUpdateConfirmation?.({
              requestId,
              version: this.deps.updateVersion?.() ?? null,
              initiator,
              busy: busySummary,
              choices,
              requestedAt: Date.now(),
            })
          }
          return choices
        }
        const remoteInitiated = isUpdate && initiator.kind === 'remote'
        const updateRequestId = isUpdate ? requestId : null
        let activeBusy = buildBusy(unsaved.length + guardCount)
        let activeChoices = emitConfirmation(activeBusy)
        let resolution: AskResolution = { answer: true, by: 'local' }
        let decidedByRemote = false
        try {
          for (const entry of this.unsavedGuardEntries()) {
            if (this.systemShuttingDown) break
            const liveNames = this.unsavedGuards.get(entry.webContentsId)
            if (!liveNames || liveNames.length === 0) continue
            const target = this.windowFor(entry.webContentsId)
            shownGuards.set(entry.webContentsId, liveNames)
            resolution = await this.ask(
              {
                id: this.nextId++,
                // Moving the app restarts it to update, so it asks the same question.
                reason: reason === 'move' ? 'update' : reason,
                sessions: [],
                terminals: [],
                unsaved: [],
                unsavedGuards: [...liveNames],
                keepRunning: false,
                whenIdle: false,
              },
              target ?? undefined,
              { remoteInitiated, updateRequestId },
            )
            if (this.systemShuttingDown || !resolution.answer) break
            if (resolution.by === 'remote') {
              decidedByRemote = true
              break
            }
          }
          if (!this.systemShuttingDown && resolution.answer && !decidedByRemote) {
            shownFiles = new Map(this.unsaved)
            const remainingUnsaved = [...shownFiles.values()].flat()
            const remainingGuardCount = this.unsavedGuardCount()
            if (sessions.length > 0 || terminals.length > 0 || remainingUnsaved.length > 0) {
              const nextUnsavedCount = remainingUnsaved.length + remainingGuardCount
              if (nextUnsavedCount !== activeBusy.unsavedFiles) {
                activeBusy = buildBusy(nextUnsavedCount)
                activeChoices = emitConfirmation(activeBusy)
              }
              const whenIdle = reason === 'update' && activeChoices.includes('whenIdle')
              const saveUpdate = async (pending: PendingAnswer) => {
                const failures = await this.saveShownFiles(shownFiles, 'update')
                if (this.pending !== pending) return
                const saved = this.checkSavedFiles(failures, pending, shownGuards)
                if (saved) updateSave = pending
                pending.resolve({ answer: saved, by: 'local' })
              }
              resolution = await this.ask(
                {
                  id: this.nextId++,
                  // Moving the app restarts it to update, so it asks the same question.
                  reason: reason === 'move' ? 'update' : reason,
                  sessions,
                  terminals,
                  unsaved: remainingUnsaved,
                  // Closing the windows would lose unsaved edits.
                  keepRunning:
                    reason === 'quit' && remainingUnsaved.length === 0 && remainingGuardCount === 0,
                  whenIdle,
                },
                undefined,
                { remoteInitiated, updateRequestId, saveUpdate: isUpdate ? saveUpdate : undefined },
              )
            }
          }
          if (resolution.answer === 'save' && !isUpdate && !this.systemShuttingDown) {
            const failures = await this.saveShownFiles(shownFiles, reason)
            resolution.answer = this.checkSavedFiles(failures)
            shownFiles.clear()
          }
        } finally {
          if (isUpdate && !resolution.silent && runId === this.runSeq) {
            this.deps.onUpdateConfirmation?.(null)
          }
        }
        const { answer } = resolution
        if (!this.systemShuttingDown) {
          if (answer === 'when-idle') {
            log.info('Restart to update turned into restarting once the running work finishes')
            if (runId === this.runSeq) {
              this.relaunch = null
              this.phase = 'idle'
            }
            this.deps.restartWhenIdle(
              initiator,
              requestId ?? undefined,
              initiator.kind === 'remote' ? activeBusy : undefined,
            )
            this.drainQueuedAfterAsk()
            return
          }
          if (answer === 'background') {
            log.info('Quit turned into keeping the work running in the background')
            if (runId === this.runSeq) {
              this.relaunch = null
              this.phase = 'idle'
            }
            this.keepRunning()
            this.drainQueuedAfterAsk()
            return
          }
          if (!answer) {
            if (runId === this.runSeq) {
              this.relaunch = null
              this.phase = 'idle'
            }
            if (resolution.silent) {
              this.drainQueuedAfterAsk()
              return
            }
            log.info(`${reason === 'quit' ? 'Quit' : 'Restart'} cancelled`)
            if (isUpdate) {
              this.deps.onUpdateCancelled?.({
                requestId,
                by: resolution.by,
                code: resolution.cancelCode ?? 'user_cancelled',
              })
            }
            this.drainQueuedAfterAsk()
            return
          }
        }
      }
    }
    // Check the lists actually shown, both after confirmation and after the bounded flush.
    // A second prompt may itself give another window time to acquire new edits.
    let earlyFlush: {
      pending: Map<number, PendingFlush>
      results: Map<number, FlushStatus>
    } | null = null
    while (!isUpdate && !this.systemShuttingDown) {
      const changes = this.nextUnsavedChanges(shownFiles, shownGuards)
      if (changes) {
        this.phase = 'asking'
        // The renderer walks every dirty editor. A native prompt can name just the additions.
        const { answer } = await this.ask(
          {
            id: this.nextId++,
            reason,
            sessions: [],
            terminals: [],
            unsaved: changes.unsaved,
            unsavedGuards: changes.unsavedGuards,
            keepRunning: false,
            whenIdle: false,
          },
          changes.window,
          { nativeOnly: true },
        )
        if (!answer && !this.systemShuttingDown) {
          this.relaunch = null
          this.phase = 'idle'
          this.drainQueuedAfterAsk()
          return
        }
        continue
      }
      if (earlyFlush || !this.pendingFlush.size) break
      this.phase = 'stopping'
      const pending = new Map(this.pendingFlush)
      earlyFlush = { pending, results: await this.flushPendingWindows([...pending.keys()], true) }
    }
    this.queuedAfterAsk = null
    this.phase = 'stopping'
    if (earlyFlush && !this.systemShuttingDown) {
      // A stalled page may never have acknowledged the request. Only a live
      // registration can still lose input, even if an older flush reported failure.
      const unfinished = [...this.pendingFlush].find(
        ([id, batch]) => !batch.background && !batch.warned && this.windowFor(id),
      )
      if (unfinished) {
        const [id, batch] = unfinished
        this.relaunch = null
        this.phase = 'idle'
        const failed =
          earlyFlush.pending.get(id)?.version === batch.version &&
          earlyFlush.results.get(id) === 'failed'
        this.warnBeforeClose(id, failed ? 'failed' : 'pending')
        return
      }
    }
    const effectiveReason: QuitReason = this.systemShuttingDown ? 'quit' : reason
    let exitCommitted = false
    const commitExit = (): void => {
      if (exitCommitted) return
      exitCommitted = true
      this.committed = true
      this.deps.onBeforeHideWindows?.()
      this.hideWindowsForExit()
      this.deps.onExitCommitted?.()
    }
    const shouldResumeAfterUpdate =
      effectiveReason === 'update' && resumeAfterUpdate && !this.systemShuttingDown
    let capturedUpdateResume = false
    let pendingClearUpdateResume: Promise<void> | null = null
    if (shouldResumeAfterUpdate) {
      try {
        await this.deps.captureUpdateResume?.(UPDATE_RESUME_TIMEOUT_MS)
        capturedUpdateResume = true
      } catch (error) {
        log.warn(`Could not capture sessions to resume after update: ${String(error)}`)
      }
    } else if (
      effectiveReason === 'update' &&
      !this.systemShuttingDown &&
      this.deps.onUpdateRestarting
    ) {
      // Update restarts without resume can still be aborted by native host confirmation (UAC).
      await this.deps.clearUpdateResume?.().catch(() => {})
    }
    // Recording the resume state can yield to edits in any still-visible window.
    if (updateSave && !this.checkSavedFiles([], updateSave, shownGuards)) {
      if (capturedUpdateResume) await this.deps.clearUpdateResume?.().catch(() => {})
      this.phase = 'idle'
      this.deps.onUpdateCancelled?.({ requestId, by: 'local', code: 'user_cancelled' })
      return
    }
    // Move before stopping the hosts so a failed move leaves the app as it was.
    if (effectiveReason === 'move' && !(await this.deps.moveApp())) {
      if (updateSave) this.dismissRendererPrompt(updateSave)
      this.phase = 'idle'
      return
    }
    if (
      !shouldResumeAfterUpdate &&
      !(effectiveReason === 'update' && this.deps.onUpdateRestarting)
    ) {
      // Quitting, restarting, moving (already succeeded), or system shutdown is now irreversible:
      // hide windows immediately before disk I/O or host shutdown begins.
      commitExit()
      pendingClearUpdateResume = this.deps.clearUpdateResume?.().catch(() => {}) ?? null
    }
    let prepareResult: UpdateRestartPrepareResult = 'proceed'
    if (effectiveReason === 'update' && !this.systemShuttingDown && this.deps.onUpdateRestarting) {
      const prepared = await this.deps.onUpdateRestarting({
        requestId,
        initiator,
        onInstallerLaunched: commitExit,
      })
      if (prepared) prepareResult = prepared
      if (prepareResult === 'aborted') {
        if (updateSave) this.dismissRendererPrompt(updateSave)
        if (capturedUpdateResume) await this.deps.clearUpdateResume?.().catch(() => {})
        this.phase = 'idle'
        return
      }
    }
    commitExit()
    if (!earlyFlush && this.pendingFlush.size > 0) {
      await this.flushPendingWindows()
    }
    const started = performance.now()
    const [shutDownResult] = await Promise.allSettled([
      this.deps.shutDown(),
      pendingClearUpdateResume,
    ])
    if (shutDownResult.status === 'rejected') throw shutDownResult.reason
    log.info(`Hosts stopped and state flushed in ${(performance.now() - started).toFixed(1)} ms`)
    this.phase = 'done'
    this.deps.onCleanExit?.(effectiveReason)
    if (effectiveReason === 'update') {
      if (prepareResult === 'launched') {
        app.quit()
      } else {
        // After the install starts: it may first wait for the update to be prepared.
        try {
          await this.deps.installUpdate()
        } catch (error) {
          if (capturedUpdateResume) await this.deps.clearUpdateResume?.().catch(() => {})
          throw error
        }
      }
      setTimeout(() => {
        // If quitAndInstall failed to relaunch the app, drop the manifest before forcing a plain quit.
        void Promise.resolve(capturedUpdateResume ? this.deps.clearUpdateResume?.() : undefined)
          .catch(() => {})
          .finally(() => app.quit())
      }, INSTALL_FALLBACK_MS).unref()
    } else {
      const relaunch = this.relaunch
      this.relaunch = null
      if (effectiveReason === 'restart') {
        app.relaunch(relaunch?.())
        if (options?.onRelaunch) {
          await options.onRelaunch().catch((error: unknown) => {
            log.warn(`Could not save restart state: ${String(error)}`)
          })
        }
      }
      app.quit()
    }
  }

  /**
   * Hides every visible window as soon as quitting becomes irreversible so clicking X or
   * quitting feels instant while hosts stop and flush state in the background.
   */
  private hideWindowsForExit(): void {
    const windows = BrowserWindow.getAllWindows()
    if (process.platform === 'darwin') {
      // Hiding a native fullscreen window directly on macOS leaves an empty Space until the
      // process exits; hiding the application switches away cleanly instead.
      const hasFullScreen = windows.some(
        (window) => !window.isDestroyed() && window.isFullScreen?.() === true,
      )
      if (hasFullScreen && typeof app.hide === 'function') {
        app.hide()
        return
      }
    }
    for (const window of windows) {
      if (!window.isDestroyed() && window.isVisible?.() !== false) {
        window.hide?.()
      }
    }
  }

  /**
   * Closes every app window and leaves the hosts running, with the tray icon to come back from.
   * Without the icon the windows go to the taskbar, and closing one again asks again.
   */
  private keepRunning(): void {
    if (process.platform !== 'darwin' && closeBehavior(this.deps.settings(), true) === 'minimize') {
      for (const window of appWindows()) window.minimize()
      return
    }
    this.background = true
    for (const window of appWindows()) {
      window.close()
    }
  }

  private dismissRendererPrompt(pending: PendingAnswer): void {
    const { contents } = pending
    if (contents && !contents.isDestroyed()) {
      sendEvent(contents, 'app:confirm-quit-resolved', pending.request.id)
    }
  }

  private warnBeforeClose(id: number, reason: 'changed' | 'failed' | 'pending'): void {
    const window = this.windowFor(id)
    if (!window || this.flushWarnings.has(id)) return
    const batch = this.pendingFlush.get(id)
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
    // Even a hidden or unresponsive page must explain why it stayed open.
    const warning = new AbortController()
    this.flushWarnings.set(id, warning)
    const closed = () => {
      warning.abort()
      this.flushWarnings.delete(id)
    }
    window.once('closed', closed)
    void dialog
      .showMessageBox(window, {
        type: 'warning',
        message: t(`quit.flush.${reason}`),
        detail: t('quit.flush.review'),
        signal: warning.signal,
      })
      .then(() => {
        // A second click while the warning was opening is not consent. A different
        // window or a later edit must receive its own warning.
        if (
          !warning.signal.aborted &&
          reason !== 'changed' &&
          batch &&
          this.pendingFlush.get(id)?.version === batch.version
        )
          batch.warned = true
      })
      .catch((error: unknown) => log.error('Could not show the pending work warning', error))
      .finally(() => {
        window.removeListener('closed', closed)
        if (this.flushWarnings.get(id) === warning) this.flushWarnings.delete(id)
      })
  }

  /**
   * Flush one closing page or all pending pages before stopping hosts on quit.
   * The caller decides whether to close a page still pending after the deadline.
   */
  private async flushPendingWindows(
    ids = [...this.pendingFlush.keys()],
    waitForUnresponsive = false,
  ): Promise<Map<number, FlushStatus>> {
    const results = new Map<number, FlushStatus>()
    const targets: { window: BrowserWindow; contents: WebContents }[] = []
    for (const contentsId of ids) {
      const window = this.windowFor(contentsId)
      const contents = liveContents(window)
      if (
        !window ||
        !contents ||
        contents.isLoadingMainFrame() ||
        contents.isCrashed() ||
        (!waitForUnresponsive && this.unresponsiveWindows.has(window))
      ) {
        continue
      }
      targets.push({ window, contents })
    }
    if (targets.length === 0) return results

    const flushId = this.nextId++
    let timedOut = false
    const cleanups: (() => void)[] = []
    let timer: ReturnType<typeof setTimeout> | null = null

    const waits = targets.map(({ window, contents }) => {
      const key = `${flushId}:${contents.id}`
      return new Promise<void>((resolve) => {
        let settled = false
        let leavePage = (): void => {}
        const onNavigation = (
          details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
        ): void => {
          if (details.isMainFrame && !details.isSameDocument) settle()
        }
        const onUnresponsive = (): void => {
          if (!waitForUnresponsive) settle()
        }
        const cleanup = (): void => {
          this.flushResolvers.delete(key)
          leavePage()
          leavePage = () => {}
          if (!contents.isDestroyed()) {
            contents.off('did-start-navigation', onNavigation)
          }
          if (!window.isDestroyed()) {
            window.off('unresponsive', onUnresponsive)
          }
        }
        const settle = (): void => {
          if (settled) return
          settled = true
          cleanup()
          resolve()
        }
        this.flushResolvers.set(key, (status) => {
          results.set(contents.id, status)
          if (status !== 'pending') settle()
        })
        cleanups.push(settle)
        leavePage = onPageGone(contents, settle)
        contents.on('did-start-navigation', onNavigation)
        window.on('unresponsive', onUnresponsive)
        sendEvent(contents, 'app:flush-before-quit', flushId)
      })
    })

    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true
        for (const settle of cleanups) settle()
        resolve()
      }, FLUSH_BEFORE_QUIT_TIMEOUT_MS)
    })

    try {
      await Promise.race([Promise.all(waits), timeout])
      if (timedOut) {
        log.warn(
          `Timed out after ${FLUSH_BEFORE_QUIT_TIMEOUT_MS} ms waiting for windows to flush before quit`,
        )
      }
    } finally {
      if (timer !== null) clearTimeout(timer)
      for (const settle of cleanups) settle()
    }
    return results
  }

  private ask(
    request: QuitRequest,
    target?: BrowserWindow,
    options: {
      remoteInitiated?: boolean
      updateRequestId?: string | null
      saveUpdate?: PendingAnswer['saveUpdate']
      nativeOnly?: boolean
    } = {},
  ): Promise<AskResolution> {
    return new Promise((resolve) => {
      const remoteInitiated = options.remoteInitiated === true
      const window = target ?? shownWindow()
      const webContents = liveContents(window)
      let ackTimer: ReturnType<typeof setTimeout> | null = null
      let leavePage = (): void => {}
      const clearAckTimer = (): void => {
        if (ackTimer !== null) {
          clearTimeout(ackTimer)
          ackTimer = null
        }
      }
      const onNavigation = (
        details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
      ): void => {
        if (details.isMainFrame && !details.isSameDocument) fallBack()
      }
      const onUnresponsive = (): void => {
        fallBack()
      }
      const detachPageListeners = (): void => {
        clearAckTimer()
        leavePage()
        leavePage = () => {}
        if (webContents && !webContents.isDestroyed()) {
          webContents.off('did-start-navigation', onNavigation)
        }
        if (window && !window.isDestroyed()) {
          window.off('unresponsive', onUnresponsive)
        }
      }
      // A page that goes away or stops responding mid-question cannot answer; local prompts fall
      // back to a native dialog once, while remote update requests remain open for the initiating device.
      const fallBack = (): void => {
        if (this.pending !== pending || pending.nativeOpen || pending.saving) return
        detachPageListeners()
        if (remoteInitiated) {
          this.dismissRendererPrompt(pending)
          pending.contents = null
          return
        }
        pending.nativeOpen = true
        this.dismissRendererPrompt(pending)
        void this.askNatively(pending)
      }
      const pending: PendingAnswer = {
        request,
        window,
        contents: webContents,
        remoteInitiated,
        updateRequestId: options.updateRequestId ?? null,
        acknowledged: false,
        nativeOpen: false,
        saveUpdate: options.saveUpdate,
        acknowledge: () => {
          if (this.pending !== pending || pending.nativeOpen) return
          pending.acknowledged = true
          clearAckTimer()
        },
        fallBack,
        resolve: (resolution) => {
          if (this.pending !== pending) return
          this.pending = null
          if (pending.saving) {
            for (const save of this.fileSaves.values()) save.finish(false)
          }
          detachPageListeners()
          resolve(resolution)
        },
      }
      this.pending = pending
      if (options.nativeOnly && window && webContents) {
        if (window.isMinimized()) window.restore()
        window.show()
        window.focus()
        pending.nativeOpen = true
        void this.askNatively(pending, window)
        return
      }
      if (
        !window ||
        !webContents ||
        webContents.isLoadingMainFrame() ||
        webContents.isCrashed() ||
        this.unresponsiveWindows.has(window)
      ) {
        if (!remoteInitiated) {
          pending.nativeOpen = true
          void this.askNatively(pending)
        }
        return
      }
      leavePage = onPageGone(webContents, fallBack)
      webContents.on('did-start-navigation', onNavigation)
      window.on('unresponsive', onUnresponsive)
      if (!remoteInitiated) {
        ackTimer = setTimeout(fallBack, CONFIRM_ACK_TIMEOUT_MS)
        if (window.isMinimized()) window.restore()
        window.show()
        window.focus()
      }
      sendEvent(webContents, 'app:confirm-quit', request)
    })
  }

  private async askNatively(pending: PendingAnswer, target?: BrowserWindow): Promise<void> {
    if (this.nativeAsked.has(pending)) return
    this.nativeAsked.add(pending)
    pending.contents = null
    pending.nativeOpen = true
    while (this.nativeDialog !== null) {
      await this.nativeDialog
      if (this.pending !== pending || this.systemShuttingDown) return
    }
    if (this.pending !== pending || this.systemShuttingDown) return
    const {
      reason,
      sessions,
      terminals,
      unsaved,
      unsavedGuards = [],
      keepRunning,
      whenIdle,
    } = pending.request
    const hasUnsaved = unsaved.length > 0 || unsavedGuards.length > 0
    const window = target && !target.isDestroyed() ? target : shownWindow()
    const buttons = [t('quit.cancel'), confirmLabel(reason, hasUnsaved, keepRunning, whenIdle)]
    if (keepRunning) buttons.push(t('quit.keepRunning'))
    else if (whenIdle) buttons.push(t('quit.restartWhenIdle'))
    const restarts = reason === 'update' || reason === 'restart'
    const options: Electron.MessageBoxOptions = {
      type: 'warning',
      message:
        reason === 'update'
          ? t('quit.titleUpdate')
          : reason === 'restart'
            ? t('quit.titleRestart', { name: appName() })
            : reason === 'close'
              ? t('quit.titleClose')
              : t('quit.titleQuit', { name: appName() }),
      detail: describeWork(
        sessions,
        terminals,
        restarts,
        unsaved,
        reason,
        keepRunning,
        whenIdle,
        unsavedGuards,
      ),
      buttons,
      cancelId: 0,
      // Stopping can lose work, so keeping it running, or waiting for it, is the default.
      defaultId: keepRunning || whenIdle ? 2 : 1,
      noLink: true,
    }
    let releaseNative!: () => void
    const active = new Promise<void>((resolve) => {
      releaseNative = resolve
    })
    this.nativeDialog = active
    try {
      const { response } = window
        ? await dialog.showMessageBox(window, options)
        : await dialog.showMessageBox(options)
      pending.resolve({
        answer: response === 2 ? (keepRunning ? 'background' : 'when-idle') : response === 1,
        by: 'local',
      })
    } catch (error) {
      log.error('Native quit confirmation dialog failed', error)
      pending.resolve({ answer: false, by: 'local' })
    } finally {
      if (this.nativeDialog === active) this.nativeDialog = null
      releaseNative()
    }
  }
}

/** The current window, unless closing hid it: then a question asks as with no window. */
function shownWindow(): BrowserWindow | null {
  const window = currentWindow()
  return window && !window.isDestroyed() && !isHiddenOnClose(window) ? window : null
}

function confirmLabel(
  reason: QuitRequest['reason'],
  unsaved: boolean,
  keepRunning: boolean,
  whenIdle: boolean,
): string {
  if (keepRunning) return t('quit.stopAndQuit')
  if (whenIdle && !unsaved) return t('quit.restartNow')
  if (reason === 'close') return t('quit.closeWithoutSaving')
  if (reason === 'update' || reason === 'restart') {
    return unsaved ? t('quit.restartWithoutSaving') : t('quit.restart')
  }
  return unsaved ? t('quit.quitWithoutSaving') : t('quit.quit')
}

export function describeWork(
  sessions: BusySession[],
  terminals: BusyTerminal[],
  update: boolean,
  unsaved: UnsavedFile[] = [],
  reason: QuitRequest['reason'] = update ? 'update' : 'quit',
  keepRunning = false,
  whenIdle = false,
  unsavedGuards: string[] = [],
): string {
  const lines: string[] = []
  const separator = t('quit.listSeparator')
  if (sessions.length > 0) {
    const names = sessions.map((session) => session.title ?? t('quit.untitledSession'))
    lines.push(t('quit.sessionsWorking', { count: sessions.length, names: names.join(separator) }))
  }
  if (terminals.length > 0) {
    const names = terminals.map((terminal) => terminal.title)
    lines.push(
      t('quit.terminalsRunning', { count: terminals.length, names: names.join(separator) }),
    )
  }
  if (lines.length > 0) {
    lines.push(
      whenIdle
        ? t('quit.waitsForUpdate')
        : update
          ? t('quit.stopsForUpdate')
          : keepRunning
            ? t('quit.keepsRunning')
            : t('quit.stops'),
    )
  }
  const totalUnsaved = unsaved.length + unsavedGuards.length
  if (totalUnsaved > 0) {
    const names = [
      ...unsaved.map((file) => file.path.slice(file.path.lastIndexOf('/') + 1)),
      ...unsavedGuards.map((name) => name.trim()).filter(Boolean),
    ]
    const key = unsavedGuards.length > 0 ? 'quit.changesUnsaved' : 'quit.filesUnsaved'
    lines.push(t(key, { count: totalUnsaved, names: names.join(separator) }))
    lines.push(
      reason === 'close'
        ? t('quit.losesOnClose')
        : reason === 'update' || reason === 'restart'
          ? t('quit.losesOnRestart')
          : t('quit.losesOnQuit'),
    )
  }
  return lines.join('\n')
}

type QuitConfirmIpcOn = (
  channel:
    | 'app:confirm-quit-unhandled'
    | 'app:confirm-quit-shown'
    | 'app:flush-before-quit-started'
    | 'app:flush-before-quit-done',
  handler: (event: IpcMainEvent, ...args: unknown[]) => void,
) => void

/** Registers main-process listeners for renderer quit-confirmation and pre-shutdown flush signals. */
export function registerQuitConfirmationIpc(
  on: QuitConfirmIpcOn,
  quit: Pick<QuitFlow, 'unhandled' | 'acknowledged' | 'flushStarted' | 'flushedBeforeQuit'>,
): void {
  on('app:confirm-quit-unhandled', (event, id) => {
    if (Number.isSafeInteger(id)) quit.unhandled(id as number, event.sender)
  })
  on('app:confirm-quit-shown', (event, id) => {
    if (Number.isSafeInteger(id)) quit.acknowledged(id as number, event.sender)
  })
  on('app:flush-before-quit-started', (event, id) => {
    if (Number.isSafeInteger(id)) quit.flushStarted(id as number, event.sender)
  })
  on('app:flush-before-quit-done', (event, id, succeeded) => {
    if (Number.isSafeInteger(id) && typeof succeeded === 'boolean')
      quit.flushedBeforeQuit(id as number, event.sender, succeeded)
  })
}
