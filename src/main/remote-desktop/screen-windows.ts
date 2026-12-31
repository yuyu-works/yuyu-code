// The windows that each show one computer's screen, apart from the main window. Their page may only
// read the look and the language, connect to a computer and speak to this module.

import { join } from 'node:path'
import {
  BrowserWindow,
  screen,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron'
import type { IpcInvokeChannel, IpcInvokeResult, IpcSendContract } from '@shared/ipc'
import type { AccountStatus } from '@shared/account'
import type { InstancesSnapshot } from '@shared/instances'
import type { Locale } from '@shared/locale'
import type { HostSettingsPart } from '@shared/remote/host-admin'
import { readRemoteDesktopShortcuts, shortcutOS } from '@shared/remote-desktop-shortcuts'
import type { HostSessions } from '../host-sessions'
import {
  shortcutAccountId,
  parseScreenHandover,
  parseScreenLastFrameDataUrl,
  parseScreenWindowError,
  screenHostId,
  type ScreenHandover,
  type ScreenWindowError,
  type ScreenWindowState,
} from '@shared/screen-window'
import { broadcast, limitBroadcasts, sendCommand, sendEvent } from '../events'
import { liveContents } from '../live-contents'
import { createLogger } from '../log'
import { loadRenderer, rendererPage } from '../renderer'
import { createScreenWindow, currentWindow } from '../window'

const log = createLogger('screen-window')

// What the page of a window that shows a computer's screen may call: the look and the language, the
// connection to a computer, and its own window.
export const SCREEN_CHANNELS: ReadonlySet<string> = new Set<string>([
  'settings:get',
  'themes:get',
  'themes:read-css',
  'themes:read-components',
  'remote-desktop:open-viewer',
  'remote-desktop:read-clipboard',
  'remote-desktop:write-clipboard',
  'remote-desktop:system-keys',
  'remote-desktop:open-accessibility',
  'screen-window:target',
  'screen-window:shortcuts',
  'screen-window:shortcut-account',
  'screen-window:needs-consent',
  'screen-window:taken',
  'screen-window:failed',
  'screen-window:last-frame',
  'screen-window:give-back',
  'screen-window:hand-back-marked',
  'screen-window:close-own',
])

const DEFAULT_SIZE = { width: 1280, height: 800 }
const MIN_SIZE = { width: 480, height: 320 }
/** How far the next window sits from the one opened before it. */
const STEP = 28

interface Entry {
  window: BrowserWindow
  target: ScreenHandover
  taken: boolean
  deferred: boolean
  readyToShow: boolean
  pendingMark?: { id: string; done: () => void }
}

export class ScreenWindows {
  private readonly byHost = new Map<string, Entry>()

  constructor(private readonly deps: { systemLocale: Locale }) {}

  list(): ScreenWindowState[] {
    return [...this.byHost.values()].map(({ target, taken }) => ({
      hostId: target.hostId,
      requestId: target.requestId,
      hostName: target.hostName,
      taken,
      watchOnly: target.watchOnly,
    }))
  }

  /** Shows the computer's window, which there is only one of. */
  open(target: ScreenHandover): void {
    const open = this.byHost.get(target.hostId)
    if (open) {
      if (!open.deferred) this.focus(target.hostId)
      return
    }
    const entry: Entry = {
      window: null as unknown as BrowserWindow,
      target,
      taken: false,
      deferred: target.deferShow === true,
      readyToShow: false,
    }
    const window = this.create(target, entry)
    entry.window = window
    this.byHost.set(target.hostId, entry)
    window.once('closed', () => {
      entry.pendingMark?.done()
      if (this.byHost.get(target.hostId)?.window !== window) return
      this.byHost.delete(target.hostId)
      this.changed()
    })
    void loadRenderer(window, 'screen').catch((error: unknown) =>
      log.error('Could not load the page', error),
    )
    this.changed()
  }

  focus(hostId: string): void {
    const window = this.byHost.get(hostId)?.window
    if (!window || window.isDestroyed()) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }

  close(hostId: string, requestId?: string): void {
    const entry = this.byHost.get(hostId)
    if (!entry || (requestId && entry.target.requestId !== requestId)) return
    entry.pendingMark?.done()
    if (requestId) {
      // Retire the sender before its asynchronous close, allowing an immediate retry.
      this.byHost.delete(hostId)
      this.changed()
    }
    if (!entry.window.isDestroyed()) entry.window.close()
  }

  closeAll(): void {
    for (const hostId of [...this.byHost.keys()]) this.close(hostId)
  }

  /** What the page of `contents` is to show. */
  targetOf(contents: WebContents): ScreenHandover | null {
    return this.entryOf(contents)?.target ?? null
  }

  /** The page of `contents` is connected, so the main window lets go of the computer. */
  setTaken(contents: WebContents, watchOnly?: ScreenHandover['watchOnly']): void {
    const entry = this.entryOf(contents)
    if (!entry || (entry.taken && entry.target.watchOnly === watchOnly)) return
    entry.target = { ...entry.target, watchOnly }
    entry.taken = true
    this.reveal(contents)
    this.changed()
  }

  /** A question needs a visible window, but only a live connection takes over the screen. */
  reveal(contents: WebContents): void {
    const entry = this.entryOf(contents)
    if (!entry?.deferred) return
    entry.deferred = false
    if (entry.readyToShow) {
      entry.window.show()
      entry.window.focus()
    }
  }

  /** Closes a deferred window that failed before going live and reports the failure to the main window. */
  reportFailed(contents: WebContents, error: ScreenWindowError): void {
    const entry = this.entryOf(contents)
    if (!entry || entry.taken) return
    const hostId = entry.target.hostId
    broadcast('screen-window:open-failed', { hostId, requestId: entry.target.requestId, error })
    this.close(hostId, entry.target.requestId)
  }

  /** Relays the last decoded frame thumbnail in memory to the main window so the hub card shows it. */
  saveLastFrame(contents: WebContents, dataUrl: string): void {
    const entry = this.entryOf(contents)
    if (!entry) return
    const { hostId, requestId } = entry.target
    broadcast('screen-window:last-frame', { hostId, requestId, dataUrl })
  }

  /** Has the window's page hand its screen back, since only it knows its mode and quality now. */
  askBack(hostId: string): void {
    const window = this.byHost.get(hostId)?.window
    const contents = window ? liveContents(window) : null
    if (contents) sendEvent(contents, 'screen-window:asked-back', null)
  }

  /** Wait for the viewer to mark the release before the host can send a mode change. */
  async handBack(hostId: string, requestId: string, id: string, cancel: boolean): Promise<void> {
    const entry = this.byHost.get(hostId)
    if (!entry?.taken || entry.target.requestId !== requestId) return
    const contents = liveContents(entry.window)
    if (!contents) return
    if (cancel) return sendEvent(contents, 'screen-window:mark-hand-back', { id, cancel })
    entry.pendingMark?.done()
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        entry.pendingMark = undefined
        resolve()
      }
      const timer = setTimeout(() => {
        sendEvent(contents, 'screen-window:mark-hand-back', { id, cancel: true })
        done()
      }, 1000)
      entry.pendingMark = { id, done }
      sendEvent(contents, 'screen-window:mark-hand-back', { id, cancel })
    })
  }

  handBackMarked(contents: WebContents, id: string): void {
    const mark = this.entryOf(contents)?.pendingMark
    if (mark?.id === id) mark.done()
  }

  /** Has the main window go on with it. This one stays until that one is connected. */
  giveBack(contents: WebContents, handover: ScreenHandover): void {
    const entry = this.entryOf(contents)
    if (!entry || handover.hostId !== entry.target.hostId) return
    sendCommand({
      kind: 'show-screen',
      handover: { ...handover, requestId: entry.target.requestId },
    })
  }

  closeOf(contents: WebContents): void {
    const entry = this.entryOf(contents)
    if (entry) this.close(entry.target.hostId)
  }

  private entryOf(contents: WebContents): Entry | null {
    for (const entry of this.byHost.values()) {
      if (liveContents(entry.window) === contents) return entry
    }
    return null
  }

  private changed(): void {
    broadcast('screen-windows:changed', this.list())
  }

  private create(target: ScreenHandover, entry: Entry): BrowserWindow {
    const main = currentWindow()
    const { workArea } = main
      ? screen.getDisplayMatching(main.getBounds())
      : screen.getPrimaryDisplay()
    const width = Math.min(DEFAULT_SIZE.width, workArea.width)
    const height = Math.min(DEFAULT_SIZE.height, workArea.height)
    const step = (this.byHost.size % 6) * STEP
    const window = createScreenWindow({
      title: target.hostName,
      width,
      height,
      x: Math.round(workArea.x + (workArea.width - width) / 2 + step),
      y: Math.round(workArea.y + (workArea.height - height) / 2 + step),
      minWidth: MIN_SIZE.width,
      minHeight: MIN_SIZE.height,
      webPreferences: {
        preload: join(__dirname, '../preload/screen.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // The picture goes on behind another window, as on a second display.
        backgroundThrottling: false,
        additionalArguments: [`--kettu-system-locale=${this.deps.systemLocale}`],
      },
    })
    const contents = window.webContents
    limitBroadcasts(contents, ['settings:changed', 'themes:changed'])
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    // Its own page may reload, as the dev server asks after some changes; it goes nowhere else.
    contents.on('will-navigate', (event, url) => {
      if (rendererPage(url) !== 'screen') event.preventDefault()
    })
    contents.on('render-process-gone', () => window.destroy())
    window.once('ready-to-show', () => {
      entry.readyToShow = true
      if (this.byHost.get(target.hostId) === entry && !entry.deferred) window.show()
    })
    return window
  }
}

type ScreenIpcHandle = <C extends IpcInvokeChannel>(
  channel: C,
  arity: number,
  handler: (
    caller: { event: IpcMainInvokeEvent; window: BrowserWindow | null },
    ...args: unknown[]
  ) => IpcInvokeResult<C> | Promise<IpcInvokeResult<C>>,
) => void

type ScreenIpcOn = <C extends keyof IpcSendContract>(
  channel: C,
  listener: (event: IpcMainEvent, ...args: unknown[]) => void,
) => void

/** Registers all IPC handlers for standalone screen windows. */
export function registerScreenWindowIpc(
  handle: ScreenIpcHandle,
  on: ScreenIpcOn,
  screenWindows: ScreenWindows,
  hosts: Pick<HostSessions, 'call'>,
  status: () => AccountStatus,
  sites?: () => InstancesSnapshot | null,
): void {
  handle('screen-windows:list', 0, () => screenWindows.list())
  handle('screen-window:hand-back', 4, (_, host, request, token, cancel) => {
    const hostId = screenHostId(host)
    const requestId = screenHostId(request)
    const id = screenHostId(token)
    if (hostId && requestId && id && typeof cancel === 'boolean')
      return screenWindows.handBack(hostId, requestId, id, cancel)
  })
  on('screen-window:hand-back-marked', (event, value) => {
    const id = screenHostId(value)
    if (id) screenWindows.handBackMarked(event.sender, id)
  })
  handle('screen-window:target', 0, ({ event }) => screenWindows.targetOf(event.sender))
  handle('screen-window:shortcut-account', 0, ({ event }) => {
    if (!screenWindows.targetOf(event.sender)) throw new Error('No screen target')
    return shortcutAccountId(status(), sites?.())
  })
  handle('screen-window:shortcuts', 1, async ({ event }, items) => {
    const target = screenWindows.targetOf(event.sender)
    if (!target?.platform) throw new Error('No screen target')
    if (items !== undefined && !Array.isArray(items)) throw new Error('Invalid shortcuts')
    const os = shortcutOS(target.platform)
    const settings = (await (items === undefined
      ? hosts.call(target.hostId, 'settings.get', undefined)
      : hosts.call(target.hostId, 'settings.update', {
          patch: { remoteDesktop: { shortcuts: readRemoteDesktopShortcuts({ [os]: items }) } },
        }))) as HostSettingsPart
    const shortcuts = settings.remoteDesktop?.shortcuts
    return shortcuts === undefined ? undefined : readRemoteDesktopShortcuts(shortcuts)
  })
  on('screen-window:open', (_, value) => {
    const handover = parseScreenHandover(value)
    if (handover) screenWindows.open(handover)
  })
  on('screen-window:focus', (_, value) => {
    const hostId = screenHostId(value)
    if (hostId) screenWindows.focus(hostId)
  })
  on('screen-window:ask-back', (_, value) => {
    const hostId = screenHostId(value)
    if (hostId) screenWindows.askBack(hostId)
  })
  on('screen-window:close', (_, value, requestId) => {
    const hostId = screenHostId(value)
    if (requestId !== undefined && !screenHostId(requestId)) return
    if (hostId) screenWindows.close(hostId, requestId as string | undefined)
  })
  on('screen-window:needs-consent', (event) => screenWindows.reveal(event.sender))
  on('screen-window:taken', (event, value) => {
    if (value === undefined || value === 'user' || value === 'owner')
      screenWindows.setTaken(event.sender, value)
  })
  on('screen-window:failed', (event, value) => {
    const error = parseScreenWindowError(value)
    if (error) screenWindows.reportFailed(event.sender, error)
  })
  on('screen-window:last-frame', (event, value) => {
    const dataUrl = parseScreenLastFrameDataUrl(value)
    if (dataUrl) screenWindows.saveLastFrame(event.sender, dataUrl)
  })
  on('screen-window:give-back', (event, value) => {
    const handover = parseScreenHandover(value)
    if (handover) screenWindows.giveBack(event.sender, handover)
  })
  on('screen-window:close-own', (event) => screenWindows.closeOf(event.sender))
}
