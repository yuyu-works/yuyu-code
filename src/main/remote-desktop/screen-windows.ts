// The windows that each show one computer's screen, apart from the main window. Their page may only
// read the look and the language, connect to a computer and speak to this module.

import { randomUUID } from 'node:crypto'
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
import { isRemoteDesktopQuality, type RemoteDesktopQuality } from '@shared/remote-desktop'
import type { HostStatus } from '@shared/remote/hosts'
import {
  DisplayWindows,
  type DisplayAction,
  desktopQualityKey,
  shortcutAccountId,
  parseScreenHandover,
  parseScreenLastFrameDataUrl,
  parseScreenWindowError,
  screenHostId,
  type ScreenHandover,
  type ScreenWindowError,
  type ScreenWindowState,
} from '@shared/screen-window'
import type { AppState } from '../app-state'
import { broadcast, limitBroadcasts, sendCommand, sendEvent } from '../events'
import { liveContents } from '../live-contents'
import { createLogger } from '../log'
import { loadRenderer, rendererPage } from '../renderer'
import { appWindows, createScreenWindow, currentWindow, showMainWindow } from '../window'
import { openSmallWindow, prepareSmallWindow } from './small-window'

const log = createLogger('screen-window')

const DEFAULT_SIZE = { width: 1280, height: 800 }
const MIN_SIZE = { width: 480, height: 320 }
/** How far the next window sits from the one opened before it. */
const STEP = 28

type ViewerPreferences = Pick<AppState, 'desktopSound' | 'desktopQuality'>

interface Entry {
  key: string | symbol
  qualityKey: string | null
  window: BrowserWindow
  target: ScreenHandover
  taken: boolean
  deferred: boolean
  readyToShow: boolean
  small?: BrowserWindow
  /** Set while its computer is away, with the account that was signed in. */
  offline?: { account?: string }
  pendingMark?: { id: string; done: () => void }
  waiting: Set<WebContents>
  released: PromiseWithResolvers<void>
  closed: PromiseWithResolvers<void>
}

export class ScreenWindows {
  private readonly byHost = new Map<string | symbol, Entry>()
  private readonly displays = new DisplayWindows<WebContents>((win, update) => {
    sendEvent(win, 'screen-window:displays', update)
  })
  private readonly watched = new WeakSet<WebContents>()

  display(sender: WebContents, value: unknown): void {
    if (!value || typeof value !== 'object') return
    const message = value as DisplayAction
    const source = this.entryOf(sender)
    const origin = source?.target
    if (message.type === 'open') {
      const target = parseScreenHandover(message.target)
      if (
        !target ||
        target.displayIndex === undefined ||
        (origin && origin.hostId !== target.hostId)
      )
        return
      const showing = this.displays.find(target.hostId, target.displayIndex)
      if (showing) {
        const entry = this.entryOf(showing)
        if (entry) this.show(entry)
        else if (showing !== sender) showMainWindow()
        return
      }
      this.open({
        ...target,
        requestId: randomUUID(),
        additional: true,
        mode: 'view',
        watchOnly: target.watchOnly === 'owner' ? 'owner' : undefined,
        replaces: undefined,
        deferShow: false,
      })
      return
    }
    if (!screenHostId(message.hostId) || (origin && message.hostId !== origin.hostId)) return
    if (message.type === 'owner') {
      if (!Number.isFinite(message.choiceAt)) return
      // Publish to the main page even if the sender disconnects before its next render.
      if (source?.taken) this.setTaken(sender, 'owner', message.choiceAt)
      // A disconnected display has no viewer id. Its window still owns the retry.
      for (const { window, target } of this.byHost.values()) {
        const peer = liveContents(window)
        if (target.hostId === message.hostId && peer !== sender)
          sendEvent(peer, 'screen-window:owner', message.choiceAt)
      }
      return
    }
    if (!screenHostId(message.viewerId)) return
    if (message.type === 'state') {
      if (message.index !== null && (!Number.isSafeInteger(message.index) || message.index < 0))
        return
      if (origin?.additional) origin.displayIndex = message.index ?? undefined
      if (!this.watched.has(sender)) {
        this.watched.add(sender)
        sender.once('destroyed', () => this.displays.forget(sender))
        sender.on('did-start-navigation', (event) => {
          if (event.isMainFrame && !event.isSameDocument) this.displays.forget(sender)
        })
      }
    } else if (message.type !== 'leave') return
    this.displays.receive(sender, message)
  }

  private readonly readers = new WeakMap<WebContents, Set<string>>()
  private readonly qualityReaders = new WeakMap<WebContents, Map<string, string>>()

  constructor(
    private readonly deps: {
      systemLocale: Locale
      account?: { signedIn(): { id: string } | null }
      remoteHost?: { readonly deviceId: string | null }
      appState?: {
        get(): ViewerPreferences
        update(patch: ViewerPreferences): void
      }
    },
  ) {}

  private qualityKey(hostId: string) {
    const { account, remoteHost } = this.deps
    return desktopQualityKey(account?.signedIn()?.id, remoteHost?.deviceId, hostId)
  }

  private currentChoice(target: ScreenHandover, key: string | null) {
    if (!target.quality || key === this.qualityKey(target.hostId)) return target
    const next = { ...target }
    delete next.quality
    return next
  }

  quality(sender: WebContents, hostId: string, value: RemoteDesktopQuality | null) {
    const state = this.deps.appState
    const key = this.qualityKey(hostId)
    if (!state || !key) return null
    const entry = this.entryOf(sender)
    if (entry) {
      if (entry.target.hostId !== hostId || entry.qualityKey !== key) return null
      if (value && !entry.taken) return null
    } else {
      if (!appWindows().some((win) => liveContents(win) === sender)) return null
      if (value && this.byHost.get(hostId)?.taken) return null
    }
    const choices = state.get().desktopQuality
    // Bind a main-window click to the identity that opened this computer.
    if (value === null) {
      const readers = this.qualityReaders.get(sender) ?? new Map<string, string>()
      readers.set(hostId, key)
      this.qualityReaders.set(sender, readers)
      return choices?.[key] ?? null
    }
    if (this.qualityReaders.get(sender)?.get(hostId) !== key) return null
    if (entry) entry.target = { ...entry.target, quality: value }
    if (choices?.[key] !== value) state.update({ desktopQuality: { ...choices, [key]: value } })
    return value
  }

  // Screen and main use different origins. Read only on takeover, after the
  // outgoing player stops, so a last click in the old window is honored.
  async sound(
    sender: WebContents,
    hostId: string,
    value: boolean | null,
    mute = false,
  ): Promise<boolean | null> {
    const state = this.deps.appState
    if (!state) return null
    const entry = this.byHost.get(hostId)
    if (entry && liveContents(entry.window) === sender) {
      if (value === null) await entry.released.promise
      if (!entry.taken || entry.waiting.size || this.entryOf(sender) !== entry) return null
    } else {
      const main = () => appWindows().some((win) => liveContents(win) === sender)
      if (!main()) return null
      if (value === null && entry?.taken) {
        await entry.closed.promise
        if (!main() || this.byHost.get(hostId)?.taken) return null
      } else if (entry?.taken && !entry.waiting.has(sender)) return null
      const hosts = this.readers.get(sender) ?? new Set<string>()
      hosts.add(hostId)
      this.readers.set(sender, hosts)
    }
    const choices = state.get().desktopSound
    const key = mute ? `mute:${hostId}` : hostId
    if (value === null) return choices?.[key] === true
    state.update({ desktopSound: { ...choices, [key]: value } })
    return value
  }

  releaseSound(sender: WebContents, hostId: string, requestId: unknown): void {
    const entry = this.byHost.get(hostId)
    if (!entry?.taken || requestId !== entry.target.requestId || !entry.waiting.delete(sender))
      return
    this.readers.get(sender)?.delete(hostId)
    if (!entry.waiting.size) entry.released.resolve()
  }

  list(): ScreenWindowState[] {
    return [...this.byHost.values()].map(({ target, taken, small }) => ({
      ...(small ? { small: true } : {}),
      ...(target.additional ? { additional: true } : {}),
      hostId: target.hostId,
      requestId: target.requestId,
      hostName: target.hostName,
      taken,
      watchOnly: target.watchOnly,
      choiceAt: target.choiceAt,
    }))
  }

  /** A screen can hear its own computer return, but never receives the host list. */
  hostsChanged(hosts: readonly Pick<HostStatus, 'id' | 'connection' | 'removed'>[] | null): void {
    const account = this.deps.account?.signedIn()?.id
    for (const entry of this.byHost.values()) {
      if (entry.offline?.account !== account) entry.offline = undefined
      // A list that cannot be read for now says nothing about the computer.
      if (!hosts) continue
      const state = hosts.find((host) => host.id === entry.target.hostId && !host.removed)
        ?.connection.state
      const returned = entry.offline && state === 'online'
      entry.offline = state === 'offline' || state === 'connecting' ? { account } : undefined
      if (returned) sendEvent(liveContents(entry.window), 'screen-window:host-online', null)
    }
  }

  /** A handover uses its computer's slot. Other displays have independent lifetimes. */
  open(target: ScreenHandover, sender?: WebContents): void {
    const open = target.additional
      ? [...this.byHost.values()].find(
          ({ target: t }) =>
            t.additional && t.hostId === target.hostId && t.displayIndex === target.displayIndex,
        )
      : this.byHost.get(target.hostId)
    if (open) {
      if (!open.deferred) this.show(open)
      return
    }
    const entry: Entry = {
      key: target.additional ? Symbol(target.hostId) : target.hostId,
      qualityKey: this.qualityKey(target.hostId),
      window: null as unknown as BrowserWindow,
      target: sender
        ? this.currentChoice(target, this.qualityReaders.get(sender)?.get(target.hostId) ?? null)
        : target,
      taken: false,
      deferred: target.deferShow === true,
      readyToShow: false,
      waiting: new Set(),
      released: Promise.withResolvers<void>(),
      closed: Promise.withResolvers<void>(),
    }
    const window = this.create(target, entry)
    entry.window = window
    const contents = window.webContents
    this.byHost.set(entry.key, entry)
    window.once('closed', () => {
      entry.pendingMark?.done()
      entry.closed.resolve()
      entry.released.resolve()
      this.displays.forget(contents)
      if (this.byHost.get(entry.key)?.window !== window) return
      this.byHost.delete(entry.key)
      this.changed()
    })
    void loadRenderer(window, 'screen').catch((error: unknown) =>
      log.error('Could not load the page', error),
    )
    this.changed()
  }

  focus(hostId: string): void {
    const entry = this.byHost.get(hostId)
    if (entry) this.show(entry)
  }

  private show(entry: Entry): void {
    const window = entry.small ?? entry.window
    if (!window || window.isDestroyed()) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }

  close(hostId: string, requestId?: string): void {
    const entry = requestId
      ? [...this.byHost.values()].find(
          ({ target: t }) => t.hostId === hostId && t.requestId === requestId,
        )
      : this.byHost.get(hostId)
    if (!entry) return
    entry.pendingMark?.done()
    if (requestId && !entry.taken) {
      // Retire the sender before its asynchronous close, allowing an immediate retry.
      this.byHost.delete(entry.key)
      this.changed()
    }
    if (!entry.window.isDestroyed()) entry.window.close()
  }

  closeAll(): void {
    for (const { target } of [...this.byHost.values()]) this.close(target.hostId, target.requestId)
  }

  /** What the page of `contents` is to show. */
  targetOf(contents: WebContents): ScreenHandover | null {
    const entry = this.entryOf(contents)
    return entry ? this.currentChoice(entry.target, entry.qualityKey) : null
  }

  /** The page of `contents` is connected, so the main window lets go of the computer. */
  setTaken(
    contents: WebContents,
    watchOnly?: ScreenHandover['watchOnly'],
    choiceAt?: number,
  ): void {
    const entry = this.entryOf(contents)
    if (
      !entry ||
      (entry.taken && entry.target.watchOnly === watchOnly && entry.target.choiceAt === choiceAt)
    )
      return
    entry.target = { ...entry.target, watchOnly, choiceAt }
    if (entry.taken) return this.changed()
    entry.taken = true
    const { hostId, requestId } = entry.target
    for (const window of appWindows()) {
      const reader = liveContents(window)
      if (!reader || !this.readers.get(reader)?.has(hostId)) continue
      entry.waiting.add(reader)
      const gone = () => this.releaseSound(reader, hostId, requestId)
      reader.once('destroyed', gone)
      reader.once('render-process-gone', gone)
      void entry.released.promise.then(() => {
        reader.removeListener('destroyed', gone)
        reader.removeListener('render-process-gone', gone)
      })
    }
    if (!entry.waiting.size) entry.released.resolve()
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
    if (!entry.target.additional)
      broadcast('screen-window:open-failed', { hostId, requestId: entry.target.requestId, error })
    this.close(hostId, entry.target.requestId)
  }

  /** Relays the last decoded frame thumbnail in memory to the main window so the hub card shows it. */
  saveLastFrame(contents: WebContents, dataUrl: string): void {
    const entry = this.entryOf(contents)
    if (!entry) return
    if (entry.target.additional) return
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
    if (!entry || entry.target.additional || handover.hostId !== entry.target.hostId) return
    sendCommand({
      kind: 'show-screen',
      handover: {
        ...this.currentChoice(handover, entry.qualityKey),
        requestId: entry.target.requestId,
      },
    })
  }

  closeOf(contents: WebContents): void {
    const entry = this.entryOf(contents)
    if (entry) this.close(entry.target.hostId, entry.target.requestId)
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
    contents.setWindowOpenHandler(
      (details) =>
        openSmallWindow(window, details, createScreenWindow, (child) => {
          if (window.isDestroyed() || this.byHost.get(entry.key) !== entry) return
          entry.small = child ?? undefined
          if (child) window.hide()
          else window.show()
          this.changed()
        }) ?? { action: 'deny' },
    )
    // Its own page may reload, as the dev server asks after some changes; it goes nowhere else.
    contents.on('will-navigate', (event, url) => {
      if (rendererPage(url) !== 'screen') event.preventDefault()
    })
    contents.on('render-process-gone', () => window.destroy())
    window.once('ready-to-show', () => {
      entry.readyToShow = true
      if (this.byHost.get(entry.key) === entry && !entry.deferred) window.show()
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
  mayEdit: (hostId: string) => boolean = () => true,
): void {
  on('screen-window:display', (event, value) => screenWindows.display(event.sender, value))
  handle('screen-windows:list', 0, () => screenWindows.list())
  on('screen-window:show-main', () => {
    showMainWindow()
  })
  handle('screen-window:small', 1, ({ event }, ratio) => prepareSmallWindow(event.sender, ratio))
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
  handle('screen-window:quality', 2, ({ event }, id, value) => {
    const hostId = screenHostId(id)
    if (!hostId || (value !== null && !isRemoteDesktopQuality(value))) return null
    return screenWindows.quality(event.sender, hostId, value)
  })
  handle('screen-window:sound', 3, ({ event }, id, value, mute) => {
    const hostId = screenHostId(id)
    if (!hostId || (value !== null && typeof value !== 'boolean')) return null
    return screenWindows.sound(event.sender, hostId, value, mute === true)
  })
  on('screen-window:sound-released', (event, id, requestId) => {
    const hostId = screenHostId(id)
    if (hostId) screenWindows.releaseSound(event.sender, hostId, requestId)
  })
  handle('screen-window:target', 0, ({ event }) => {
    const target = screenWindows.targetOf(event.sender)
    return target && !mayEdit(target.hostId) ? { ...target, shortcutsReadOnly: true } : target
  })
  handle('screen-window:shortcut-account', 0, ({ event }) => {
    if (!screenWindows.targetOf(event.sender)) throw new Error('No screen target')
    return shortcutAccountId(status(), sites?.())
  })
  handle('screen-window:shortcuts', 1, async ({ event }, items) => {
    const target = screenWindows.targetOf(event.sender)
    if (!target?.platform) throw new Error('No screen target')
    if (items !== undefined && !mayEdit(target.hostId)) throw new Error('Not the owner')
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
  on('screen-window:open', (event, value) => {
    const handover = parseScreenHandover(value)
    if (handover) screenWindows.open(handover, event.sender)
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
  on('screen-window:taken', (event, value, choiceAt) => {
    if (choiceAt !== undefined && (typeof choiceAt !== 'number' || !Number.isFinite(choiceAt)))
      return
    if (value === undefined || value === 'user' || value === 'owner')
      screenWindows.setTaken(event.sender, value, choiceAt)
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
