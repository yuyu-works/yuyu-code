// The windows that each show one computer's screen, apart from the main window. Their page may only
// read the look and the language, connect to a computer and speak to this module.

import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  app,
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
import { closeSmallWindows, openSmallWindow, prepareSmallWindow } from './small-window'

const log = createLogger('screen-window')

const DEFAULT_SIZE = { width: 1280, height: 800 }
const MIN_SIZE = { width: 480, height: 320 }
/** How far the next window sits from the one opened before it. */
const STEP = 28
/** How long a closing window waits for another one to take its control over. */
const HAND_OVER_MS = 1_000

type ViewerPreferences = Pick<AppState, 'desktopSound' | 'desktopQuality'>

interface Entry {
  key: string
  account?: string
  displayId?: number
  returning?: boolean
  closing?: boolean
  /** It closes once another window has the control, or cannot have it. */
  handing?: {
    from: string
    next: () => void
    stop: () => void
    timer: ReturnType<typeof setTimeout>
  }
  order: number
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
  private readonly byDisplay = new Map<string, Entry>()
  private nextOrder = 0
  /** Nothing waits for a hand-over once the app goes. */
  quitting = (): boolean => false
  private accountId?: string
  private cloudEnabled?: boolean

  private forHost(hostId: string) {
    return [...this.byDisplay.values()]
      .filter((e) => e.target.hostId === hostId)
      .sort((a, b) => a.order - b.order)
  }

  private primary(hostId: string) {
    return this.forHost(hostId).find((e) => !e.target.additional)
  }

  // Display membership changes on every route. Main ownership lasts until the session ends.
  private readonly mainDisplays = new Map<string, { sender: WebContents; displayId?: number }>()

  private promote(hostId: string, entry = this.forHost(hostId).find((e) => !e.closing)) {
    if (!entry?.target.additional) return
    entry.target.additional = false
    this.changed()
  }

  private mainEnded(hostId: string, sender: WebContents) {
    if (this.mainDisplays.get(hostId)?.sender !== sender) return
    this.mainDisplays.delete(hostId)
    if (!this.primary(hostId)) this.promote(hostId)
  }

  // A choice reserves the display immediately, before a new viewer or its first frame arrives.
  select(sender: WebContents, hostId: string, index: number) {
    const source = this.entryOf(sender)
    if (source && source.target.hostId !== hostId) return false
    const key = JSON.stringify([hostId, index])
    const other = this.byDisplay.get(key)
    if (other && other !== source) {
      this.show(other)
      return false
    }
    const showing = this.displays.find(hostId, index)
    if (showing && showing !== sender) {
      const peer = this.entryOf(showing)
      if (peer) this.show(peer)
      else sendEvent(showing, 'app:command', { kind: 'open-remote-desktop', hostId })
      return false
    }
    const main = this.mainDisplays.get(hostId)
    if (main?.sender === sender) main.displayId = undefined
    if (source && source.key !== key) {
      this.assign(source, index)
      source.displayId = undefined
    }
    return true
  }

  private assign(entry: Entry, index: number) {
    if (entry.target.displayIndex === index) return
    this.byDisplay.delete(entry.key)
    entry.key = JSON.stringify([entry.target.hostId, index])
    entry.target.displayIndex = index
    this.byDisplay.set(entry.key, entry)
  }

  private updateDisplays(
    sender: WebContents,
    entry: Entry | null,
    hostId: string,
    index: number | null,
    displays?: { id: number; index: number }[],
  ) {
    if (!entry && this.mainDisplays.get(hostId)?.sender !== sender)
      this.mainDisplays.set(hostId, { sender })
    const main = this.mainDisplays.get(hostId)
    const siblings = this.forHost(hostId)
    if (
      Array.isArray(displays) &&
      displays.length &&
      displays.every(
        (d) => d && Number.isSafeInteger(d.id) && Number.isSafeInteger(d.index) && d.index >= 0,
      )
    ) {
      const extra = siblings.find((e) => e.target.additional && !e.closing)
      if (main && extra && !this.primary(hostId)) {
        // Either viewer may report the new list first. Keep the surviving physical screen.
        const own = displays.find((d) => d.id === main.displayId)
        const other = displays.find((d) => d.id === extra.displayId)
        if (extra.displayId !== undefined && !other && (own || displays.length === 1)) {
          this.closeEntry(extra)
          if (entry === extra) return false
        } else if (
          main.displayId !== undefined &&
          !own &&
          other &&
          (entry === null || this.displays.has(hostId, main.sender))
        ) {
          this.assign(extra, other.index)
          this.mainEnded(hostId, main.sender)
          if (!entry) return false
        }
      }
      if (!entry) {
        if (main && index !== null) main.displayId = displays.find((d) => d.index === index)?.id
        return true
      }
      if (index === null) return true
      // A removed display can reuse the survivor's index. Match physical ids before changing keys.
      if (
        siblings.length > 1 &&
        (displays.length < siblings.length ||
          siblings.some((e) => displays.some((d) => d.id === e.displayId)))
      ) {
        const missing = siblings.find(
          (e) => e.displayId !== undefined && !displays.some((d) => d.id === e.displayId),
        )
        if (missing) {
          const survivor = siblings.find((e) => e !== missing)!
          const physical = displays.find((d) => d.id === survivor.displayId)
          this.closeEntry(missing)
          if (physical && survivor.target.displayIndex !== physical.index) {
            const move = () => {
              if (this.byDisplay.get(survivor.key) === survivor)
                this.assign(survivor, physical.index)
            }
            if (this.byDisplay.has(missing.key)) void missing.closed.promise.then(move)
            else move()
          }
          if (missing === entry) return false
        }
      }
      entry.displayId = displays.find((d) => d.index === index)?.id
    }
    if (!entry || index === null) return true
    const other = this.byDisplay.get(JSON.stringify([hostId, index]))
    if (!other || other === entry) this.assign(entry, index)
    return true
  }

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
      const reserved = this.byDisplay.get(JSON.stringify([target.hostId, target.displayIndex]))
      if (reserved) return this.show(reserved)
      const showing = this.displays.find(target.hostId, target.displayIndex)
      if (showing) {
        const entry = this.entryOf(showing)
        if (entry) this.show(entry)
        else if (showing !== sender)
          sendEvent(showing, 'app:command', { kind: 'open-remote-desktop', hostId: target.hostId })
        return
      }
      const peers = this.forHost(target.hostId)
      if (peers.length >= 2) return this.show(peers.find((e) => e !== source)!)
      this.open({
        ...target,
        requestId: randomUUID(),
        additional: true,
        mode: 'view',
        watchOnly:
          target.watchOnly === 'owner'
            ? 'owner'
            : (origin?.watchOnly ?? (!source ? target.watchOnly : undefined)),
        replaces: undefined,
        deferShow: false,
      })
      return
    }
    if (!screenHostId(message.hostId) || (origin && message.hostId !== origin.hostId)) return
    if (message.type === 'ended') {
      if (!source) this.mainEnded(message.hostId, sender)
      return
    }
    if (message.type === 'disconnect') {
      const entries = this.forHost(message.hostId)
      if (source && entries.length === 1 && !source.target.additional) return
      if (source) broadcast('screen-window:disconnect', message.hostId)
      this.close(message.hostId)
      return
    }
    if (message.type === 'owner') {
      if (!Number.isFinite(message.choiceAt)) return
      // Publish to the main page even if the sender disconnects before its next render.
      if (source?.taken) this.setTaken(sender, 'owner', message.choiceAt)
      // A disconnected display has no viewer id. Its window still owns the retry.
      for (const { window, target } of this.byDisplay.values()) {
        const peer = liveContents(window)
        if (target.hostId === message.hostId && peer !== sender)
          sendEvent(peer, 'screen-window:owner', message.choiceAt)
      }
      return
    }
    if (!screenHostId(message.viewerId)) return
    if (message.type === 'relieved') {
      const entry = this.forHost(message.hostId).find((e) => e.handing?.from === message.from)
      if (!entry || this.displays.around(message.hostId, sender)?.viewerId !== message.viewerId)
        return
      if (message.done === true) entry.handing!.stop()
      else entry.handing!.next()
      return
    }
    if (message.type === 'state') {
      if (message.index !== null && (!Number.isSafeInteger(message.index) || message.index < 0))
        return
      if (!this.updateDisplays(sender, source, message.hostId, message.index, message.displays))
        return
      if (!this.watched.has(sender)) {
        this.watched.add(sender)
        const forget = () => {
          this.displays.forget(sender)
          for (const id of this.mainDisplays.keys()) this.mainEnded(id, sender)
        }
        sender.once('destroyed', forget)
        sender.on('render-process-gone', forget)
        sender.on('did-start-navigation', (event) => {
          if (event.isMainFrame && !event.isSameDocument) forget()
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
      cloudOn?: () => boolean
      account?: { signedIn(): { id: string } | null }
      remoteHost?: { readonly deviceId: string | null }
      appState?: {
        get(): ViewerPreferences
        update(patch: ViewerPreferences): void
      }
    },
  ) {
    this.accountId = deps.account?.signedIn()?.id
    this.cloudEnabled = deps.cloudOn?.()
  }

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
      if (value && this.primary(hostId)?.taken) return null
    }
    const choices = state.get().desktopQuality
    // Bind a main-window click to the identity that opened this computer.
    if (value === null) {
      const readers = this.qualityReaders.get(sender) ?? new Map<string, string>()
      readers.set(hostId, key)
      this.qualityReaders.set(sender, readers)
      return entry?.target.additional
        ? (entry.target.quality ?? choices?.[key] ?? null)
        : (choices?.[key] ?? null)
    }
    if (this.qualityReaders.get(sender)?.get(hostId) !== key) return null
    if (entry) entry.target = { ...entry.target, quality: value }
    if (entry?.target.additional) return value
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
    const source = this.entryOf(sender)
    const entry = this.forHost(hostId)[0]
    if (source && source.target.hostId !== hostId) return null
    if (source && source !== entry) {
      if (value !== null || !entry) return null
      // Keep the second player pending until the older window has actually closed.
      await Promise.race([entry.closed.promise, source.closed.promise])
      if (this.entryOf(sender) !== source) return null
      return this.sound(sender, hostId, null, mute)
    }
    if (entry && source === entry) {
      if (value === null) await entry.released.promise
      if (!entry.taken || entry.waiting.size || this.entryOf(sender) !== entry) return null
    } else {
      const main = () => appWindows().some((win) => liveContents(win) === sender)
      if (!main()) return null
      if (value === null && entry?.taken) {
        await entry.closed.promise
        if (!main()) return null
        if (this.forHost(hostId).length) return this.sound(sender, hostId, null, mute)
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
    const entry = this.forHost(hostId).find((e) => e.target.requestId === requestId)
    if (!entry?.taken || requestId !== entry.target.requestId || !entry.waiting.delete(sender))
      return
    this.readers.get(sender)?.delete(hostId)
    if (!entry.waiting.size) entry.released.resolve()
  }

  list(): ScreenWindowState[] {
    return [...this.byDisplay.values()].map(({ target, taken, small }) => ({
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

  /** Every window of the computer reads its shortcuts again, and never hears the other settings. */
  hostEvent(hostId: string, event: unknown): void {
    if ((event as { type?: unknown } | null)?.type !== 'settings.changed') return
    for (const { window } of this.forHost(hostId))
      sendEvent(liveContents(window), 'screen-window:shortcuts-changed', null)
  }

  /** A screen can hear its own computer return, but never receives the host list. */
  hostsChanged(hosts: readonly Pick<HostStatus, 'id' | 'connection' | 'removed'>[] | null): void {
    const account = this.deps.account?.signedIn()?.id
    const cloud = this.deps.cloudOn?.()
    const disabled = this.cloudEnabled && !cloud
    this.cloudEnabled = cloud
    const switched = this.accountId !== account
    this.accountId = account
    for (const entry of this.byDisplay.values()) {
      if (
        disabled ||
        entry.account !== account ||
        (hosts && !hosts.some((h) => h.id === entry.target.hostId && !h.removed))
      ) {
        this.closeEntry(entry)
        continue
      }
      // A list that cannot be read for now says nothing about the computer.
      if (!hosts) continue
      const state = hosts.find((host) => host.id === entry.target.hostId && !host.removed)
        ?.connection.state
      const returned = entry.offline && state === 'online'
      entry.offline = state === 'offline' || state === 'connecting' ? { account } : undefined
      if (returned) sendEvent(liveContents(entry.window), 'screen-window:host-online', null)
    }
    if (switched || disabled) closeSmallWindows()
  }

  /** A handover uses its computer's slot. Other displays have independent lifetimes. */
  open(target: ScreenHandover, sender?: WebContents): void {
    const key = JSON.stringify([target.hostId, target.displayIndex])
    const open =
      this.byDisplay.get(key) ?? (!target.additional ? this.primary(target.hostId) : undefined)
    if (open) {
      if (!open.deferred) this.show(open)
      return
    }
    const entry: Entry = {
      key,
      order: this.nextOrder++,
      account: this.deps.account?.signedIn()?.id,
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
    this.byDisplay.set(entry.key, entry)
    window.on('close', (event) => {
      if (this.handControlOver(entry, () => window.close())) event.preventDefault()
    })
    window.once('closed', () => {
      entry.pendingMark?.done()
      entry.closed.resolve()
      entry.released.resolve()
      this.displays.forget(contents)
      if (this.byDisplay.get(entry.key)?.window !== window) return
      this.byDisplay.delete(entry.key)
      if (!entry.target.additional && !entry.returning && !this.mainDisplays.has(target.hostId)) {
        const remaining = this.forHost(target.hostId).find((e) => !e.closing)
        if (remaining?.target.additional) return this.promote(target.hostId, remaining)
      }
      this.changed()
    })
    void loadRenderer(window, 'screen').catch((error: unknown) =>
      log.error('Could not load the page', error),
    )
    this.changed()
  }

  focus(hostId: string): void {
    const entry = this.primary(hostId) ?? this.forHost(hostId)[0]
    if (entry) this.show(entry)
  }

  private show(entry: Entry): void {
    const window = entry.small ?? entry.window
    if (!window || window.isDestroyed()) return
    if (entry.small) return window.showInactive()
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }

  close(hostId: string, requestId?: string): void {
    for (const entry of this.forHost(hostId)) {
      if (requestId && entry.target.requestId !== requestId) continue
      if (requestId && entry.taken) entry.returning = true
      this.closeEntry(entry)
    }
  }

  private closeEntry(entry: Entry) {
    if (entry.closing) return
    entry.closing = true
    entry.pendingMark?.done()
    if (!entry.taken) {
      // Retire the sender before its asynchronous close, allowing an immediate retry.
      this.byDisplay.delete(entry.key)
      this.changed()
    }
    if (!entry.window.isDestroyed()) entry.window.close()
  }

  /**
   * Has another window that shows the same computer take the control over while this one still
   * holds it. True when `close` is called later. A second try to close goes ahead at once.
   */
  private handControlOver(entry: Entry, close: () => void): boolean {
    const { hostId } = entry.target
    const own = liveContents(entry.window)
    clearTimeout(entry.handing?.timer)
    if (!own || entry.closing || entry.handing || this.quitting()) return false
    const around = this.displays.around(hostId, own)
    if (!around?.others.length) return false
    const { viewerId: from, others } = around
    const stop = () => {
      clearTimeout(timer)
      if (!entry.window.isDestroyed()) close()
    }
    const next = () => {
      const peer = others.shift()
      if (!peer) stop()
      else if (!this.displays.tellClosing(hostId, peer, from)) next()
    }
    const timer = setTimeout(stop, HAND_OVER_MS)
    entry.handing = { from, next, stop, timer }
    this.displays.tellClosing(hostId, own, from)
    next()
    return true
  }

  closeAll(): void {
    for (const entry of [...this.byDisplay.values()]) this.closeEntry(entry)
    closeSmallWindows(true)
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
    for (const window of entry.target.additional ? [] : appWindows()) {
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
    const window = this.primary(hostId)?.window
    const contents = window ? liveContents(window) : null
    if (contents) sendEvent(contents, 'screen-window:asked-back', null)
  }

  /** Wait for the viewer to mark the release before the host can send a mode change. */
  async handBack(hostId: string, requestId: string, id: string, cancel: boolean): Promise<void> {
    const entry = this.primary(hostId)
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
    if (entry.target.additional) {
      const first = this.primary(handover.hostId)
      if (first) first.target.additional = true
      this.promote(handover.hostId, entry)
    }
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
    if (!entry) return
    const close = () => this.closeEntry(entry)
    if (!this.handControlOver(entry, close)) close()
  }

  private entryOf(contents: WebContents): Entry | null {
    for (const entry of this.byDisplay.values()) {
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
    const step = (this.byDisplay.size % 6) * STEP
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
          if (entry.closing || window.isDestroyed() || this.byDisplay.get(entry.key) !== entry)
            return
          entry.small = child ?? undefined
          if (child) window.hide()
          else {
            window.show()
            window.focus()
            if (process.platform === 'darwin') app.focus({ steal: true })
          }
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
      if (this.byDisplay.get(entry.key) === entry && !entry.deferred) window.show()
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
    if (process.platform === 'darwin') app.focus({ steal: true })
  })
  handle('screen-window:select', 2, ({ event }, id, index) => {
    const hostId = screenHostId(id)
    return (
      !!hostId &&
      typeof index === 'number' &&
      Number.isSafeInteger(index) &&
      index >= 0 &&
      screenWindows.select(event.sender, hostId, index)
    )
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
    const clean = items && readRemoteDesktopShortcuts({ [os]: items })
    // Only an empty list clears them. One with nothing usable in it is a mistake.
    if (items?.length && !clean?.[os]?.length) throw new Error('Invalid shortcuts')
    const settings = (await (clean === undefined
      ? hosts.call(target.hostId, 'settings.get', undefined)
      : hosts.call(target.hostId, 'settings.update', {
          patch: { remoteDesktop: { shortcuts: clean } },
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
