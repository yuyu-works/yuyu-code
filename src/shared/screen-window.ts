// A computer's screen in a window of its own, beside the app's main window. The window connects for
// itself and takes the control over, so the main window lets go only once the new one shows it.

import type { AccountStatus } from './account'
import { OFFICIAL_INSTANCE_ID, type InstancesSnapshot } from './instances/types'
import type { Locale } from './locale'
import type { Platform } from './platform'
import {
  isRemoteDesktopMode,
  isRemoteDesktopQuality,
  type RemoteDesktopApi,
  type RemoteDesktopMode,
  type RemoteDesktopQuality,
  type RemoteDesktopRouteKind,
  type SystemKeyEvent,
} from './remote-desktop'
import type { RemoteDesktopShortcut, RemoteDesktopShortcuts } from './remote-desktop-shortcuts'
import type { PageFileRequest, FileResult } from './remote-desktop-files'
import type { ClipboardText, PageImageRequest } from './remote-desktop-clipboard'
import type { SettingsFile } from './settings'
import type { ThemesState } from './themes'

type Display = { hostId: string; viewerId: string; index: number | null }
export type DisplayAction =
  | ({ type: 'state'; displays?: { id: number; index: number }[] } & Display)
  | { type: 'disconnect'; hostId: string }
  | { type: 'ended'; hostId: string }
  | { type: 'owner'; hostId: string; choiceAt: number }
  | { type: 'leave'; hostId: string; viewerId: string }
  /** The answer to `closing`: whether that window has no control left to hand over. */
  | { type: 'relieved'; hostId: string; viewerId: string; from: string; done: boolean }
  | { type: 'open'; target: ScreenHandover }
export type DisplayUpdate = {
  hostId: string
  viewerId: string
  peers: string[]
  /** The window that is about to close. Another one takes its control over first. */
  closing?: string
}
interface DisplayWindowsApi {
  select?(hostId: string, index: number): Promise<boolean>
  send(action: DisplayAction): void
  subscribe(listener: (update: DisplayUpdate) => void): () => void
}

/** A window can keep several computers connected while their pages are away. */
export class DisplayWindows<T> {
  private readonly groups = new Map<string, Map<T, Display>>()
  constructor(private readonly send: (window: T, update: DisplayUpdate) => void) {}

  has(hostId: string, win: T) {
    return this.groups.get(hostId)?.has(win) ?? false
  }

  find(hostId: string, index: number) {
    for (const [win, member] of this.groups.get(hostId) ?? [])
      if (member.index === index) return win
  }

  /** Tells `win` that `closing` is about to close. False when it does not show that computer. */
  tellClosing(hostId: string, win: T, closing: string): boolean {
    const group = this.groups.get(hostId)
    const own = group?.get(win)
    if (!group || !own) return false
    const peers = Array.from(group.values(), (m) => m.viewerId).filter((id) => id !== own.viewerId)
    this.send(win, { hostId, viewerId: own.viewerId, peers, closing })
    return true
  }

  /** The viewer of `win`, and the other windows that show the same computer. */
  around(hostId: string, win: T): { viewerId: string; others: T[] } | null {
    const group = this.groups.get(hostId)
    const own = group?.get(win)
    return group && own
      ? { viewerId: own.viewerId, others: [...group.keys()].filter((key) => key !== win) }
      : null
  }

  forget(win: T) {
    for (const [hostId, group] of this.groups) if (group.delete(win)) this.notify(hostId, group)
  }

  receive(win: T, action: DisplayAction) {
    if (action.type !== 'state' && action.type !== 'leave') return
    const { hostId, viewerId } = action
    const group = this.groups.get(hostId) ?? new Map<T, Display>()
    if (action.type === 'leave') {
      if (group.get(win)?.viewerId !== viewerId) return
      group.delete(win)
    } else {
      group.set(win, action)
      this.groups.set(hostId, group)
    }
    this.notify(hostId, group)
  }

  private notify(hostId: string, group: Map<T, Display>) {
    if (!group.size) this.groups.delete(hostId)
    const ids = Array.from(group.values(), (m) => m.viewerId)
    for (const [win, { viewerId }] of group)
      this.send(win, { hostId, viewerId, peers: ids.filter((id) => id !== viewerId) })
  }
}

// An unknown account must not share the signed-out user's device-local shortcuts.
export function shortcutAccountId(
  status: AccountStatus | null | undefined,
  sites?: InstancesSnapshot | null,
) {
  if (sites === null) return
  if (sites && sites.activeInstanceId !== OFFICIAL_INSTANCE_ID) {
    const { activeInstanceId: id, accounts, instances } = sites
    const site = instances.find((instance) => instance.id === id)
    const session = accounts[id]
    if (!site) return
    if (session?.state === 'signed-out') return JSON.stringify([site.storageKey, null])
    if (session?.state === 'signed-in' && session.account)
      return JSON.stringify([site.storageKey, session.account.id])
    return
  }
  if (status?.state === 'signed-out') return null
  if (status?.state === 'signed-in') {
    const origin = URL.parse(status.manageUrl)?.origin
    return origin ? JSON.stringify([origin, status.account.id]) : status.account.id
  }
}

export interface ScreenChoice {
  watchOnly?: 'user' | 'owner'
  /** Local time of an explicit choice. A timestamp alone means the user resumed control. */
  choiceAt?: number
}

/** What a window needs to go on where another one is. */
export interface ScreenHandover extends ScreenChoice {
  displayIndex?: number
  /** A parallel display never takes the place of the main page. */
  additional?: boolean
  shortcutsReadOnly?: boolean
  requestId?: string
  hostId: string
  hostName: string
  platform?: Platform
  mode: RemoteDesktopMode
  /** Continue this app's viewer without taking another device's control. */
  replaces?: string
  quality?: RemoteDesktopQuality
  /** How the computer was reached, to say until the new connection knows. */
  routeKind: RemoteDesktopRouteKind | null
  /** Wait until the connection is live or needs an answer from the user. */
  deferShow?: boolean
}

/** Failure reported by a screen window before its connection became live. */
export interface ScreenWindowError {
  code: string
  message: string
  officialRelayRestricted?: boolean
  p2pReason?: string
}

export interface ScreenWindowFailure {
  hostId: string
  requestId?: string
  error: ScreenWindowError
}

/** In-memory last rendered frame passed back when a screen window closes or hands back. */
export interface ScreenWindowLastFrame {
  requestId?: string
  hostId: string
  dataUrl: string
}

/** One open window, as the main window hears of it. */
export interface ScreenWindowState extends ScreenChoice {
  requestId?: string
  hostId: string
  hostName: string
  /** Whether it has connected, so the main window lets go of the computer. */
  taken: boolean
  additional?: boolean
  small?: boolean
}

export interface ScreenWindowsPart {
  displayWindows?: DisplayWindowsApi
  /** Prepare one same-renderer window for the current picture. */
  smallScreen?(ratio: number): Promise<string | null>
  /** Computers' screens in windows of their own, which only the desktop app has. */
  screenWindows?: ScreenWindowsApi
}

/** What the main window does with these windows, as `window.kettu.screenWindows`. */
export interface ScreenWindowsApi {
  showMain(): void
  soundReleased?(hostId: string, requestId?: string): void
  list(): Promise<ScreenWindowState[]>
  onDisconnect?(listener: (hostId: string) => void): () => void
  onChanged(listener: (windows: ScreenWindowState[]) => void): () => void
  onOpenFailed(listener: (event: ScreenWindowFailure) => void): () => void
  onLastFrame(listener: (frame: ScreenWindowLastFrame) => void): () => void
  /** Opens a window for the computer, or shows the one it has. */
  open(handover: ScreenHandover): void
  focus(hostId: string): void
  /** Has the window hand its screen back, which comes as a `show-screen` command. */
  askBack(hostId: string): void
  /** Mark a voluntary release in the window that actually holds control. */
  handBack(hostId: string, requestId: string, id: string, cancel: boolean): Promise<void>
  close(hostId: string, requestId?: string): void
}

/** Their part of the calls a page makes to main. */
export interface ScreenWindowInvokes {
  'screen-window:select': { args: [hostId: string, index: number]; result: boolean }
  'screen-window:small': { args: [ratio: number]; result: string | null }
  'screen-window:quality': {
    args: [hostId: string, value: RemoteDesktopQuality | null]
    result: RemoteDesktopQuality | null
  }
  'screen-window:sound': {
    args: [hostId: string, value: boolean | null, mute: boolean]
    result: boolean | null
  }
  'screen-windows:list': { args: []; result: ScreenWindowState[] }
  'screen-window:hand-back': {
    args: [hostId: string, requestId: string, id: string, cancel: boolean]
    result: void
  }
  /** What the calling window, one that shows a computer's screen, is to show. */
  'screen-window:target': { args: []; result: ScreenHandover | null }
  'screen-window:shortcut-account': { args: []; result: string | null | undefined }
  'screen-window:shortcuts': {
    args: [items: RemoteDesktopShortcut[] | undefined]
    result: RemoteDesktopShortcuts | undefined
  }
  /** This computer's clipboard, for a page that shows another one's screen. */
  'remote-desktop:clip-files': {
    args: [request: PageFileRequest, drop: string[] | undefined]
    result: FileResult
  }
  'remote-desktop:read-clipboard': { args: ['image' | undefined]; result: ClipboardText }
  'remote-desktop:clipboard-sequence': { args: []; result: number | null }
  'remote-desktop:write-clipboard': { args: [value: string | PageImageRequest]; result: void }
  'remote-desktop:recording': { args: [enabled: boolean]; result: void }
  'remote-desktop:system-keys': { args: [id: number, enabled: boolean]; result: void }
  'remote-desktop:open-accessibility': { args: []; result: void }
}

/** Their part of what main tells a page. */
export interface ScreenWindowEvents {
  'screen-window:disconnect': string
  'screen-window:displays': DisplayUpdate
  'screen-window:owner': number
  'screen-windows:changed': ScreenWindowState[]
  'screen-window:open-failed': ScreenWindowFailure
  'screen-window:last-frame': ScreenWindowLastFrame
  'screen-window:host-online': null
  'screen-window:shortcuts-changed': null
  /** To such a window: the main window wants its screen. */
  'screen-window:asked-back': null
  'screen-window:mark-hand-back': { id: string; cancel: boolean }
  'remote-desktop:clip-progress': { token: string; retry: 'connection_lost' | 'unreachable' | null }
  'remote-desktop:system-key': { id: number; event: SystemKeyEvent }
}

/** Their part of what a page sends main without an answer. */
export interface ScreenWindowSends {
  'screen-window:display': [action: DisplayAction]
  'screen-window:show-main': []
  'screen-window:sound-released': [hostId: string, requestId?: string]
  /** Opens a computer's screen in a window of its own, or shows the one it has. */
  'screen-window:open': [handover: ScreenHandover]
  'screen-window:focus': [hostId: string]
  'screen-window:ask-back': [hostId: string]
  'screen-window:close': [hostId: string, requestId?: string]
  /** From such a window's own page. */
  'screen-window:needs-consent': []
  'screen-window:taken': [watchOnly?: ScreenHandover['watchOnly'], choiceAt?: number]
  'screen-window:failed': [error: ScreenWindowError]
  'screen-window:last-frame': [dataUrl: string]
  'screen-window:give-back': [handover: ScreenHandover]
  'screen-window:hand-back-marked': [id: string]
  'screen-window:close-own': []
}

/** What the preload of such a window exposes as `window.kettu`. */
export interface ScreenWindowApi {
  displayWindows: DisplayWindowsApi
  smallScreen(ratio: number): Promise<string | null>
  platform: NodeJS.Platform
  client: 'desktop'
  systemLocale: Locale
  settings: {
    get(): Promise<SettingsFile>
    onChanged(listener: (settings: SettingsFile) => void): () => void
  }
  themes: {
    get(): Promise<ThemesState>
    onChanged(listener: (state: ThemesState) => void): () => void
    readCss(id: string): Promise<string | null>
    readComponents(id: string): Promise<unknown>
  }
  window: { onFullScreen(listener: (fullScreen: boolean) => void): () => void }
  remoteDesktop: Pick<
    RemoteDesktopApi,
    'openBinaryViewer' | 'clipboard' | 'systemKeys' | 'soundPreference' | 'qualityPreference'
  >
  screen: {
    target(): Promise<ScreenHandover | null>
    /** Reads or replaces only the list for the computer bound to this window. */
    shortcutAccount(): Promise<string | null | undefined>
    shortcuts(items?: RemoteDesktopShortcut[]): Promise<RemoteDesktopShortcuts | undefined>
    /** The computer's settings changed, its shortcuts perhaps among them. */
    onShortcutsChanged(listener: () => void): () => void
    onHostOnline(listener: () => void): () => void
    /** Says that the window is connected and keeps the main window's read-only state current. */
    taken(watchOnly?: ScreenHandover['watchOnly'], choiceAt?: number): void
    /** Reports that connecting failed before the window took over. */
    failed(error: ScreenWindowError): void
    /** Sends the last decoded thumbnail in memory so the hub card keeps showing it. */
    saveLastFrame(dataUrl: string): void
    /** Goes on in the main window, which closes this one once it is connected. */
    giveBack(handover: ScreenHandover): void
    onOwner(listener: (choiceAt: number) => void): () => void
    /** The main window asks for the screen. */
    onAskedBack(listener: () => void): () => void
    onHandBack(
      listener: (intent: ScreenWindowEvents['screen-window:mark-hand-back']) => void,
    ): () => void
    close(): void
  }
}

const NAME_LIMIT = 200
const HOST_ID_LIMIT = 128
const ERROR_CODE_LIMIT = 64
const ERROR_MESSAGE_LIMIT = 512
const LAST_FRAME_PREFIX = 'data:image/jpeg;base64,'
const LAST_FRAME_MAX_LENGTH = 350_000
const ROUTE_KINDS: ReadonlySet<string> = new Set<RemoteDesktopRouteKind>([
  'lan-direct',
  'direct',
  'p2p',
  'own-relay',
  'ssh',
  'local',
  'relay',
  'rd-relay',
])

/** The computer id a page sent, or null when it is none. */
export function screenHostId(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' && value.length <= HOST_ID_LIMIT
    ? value
    : null
}

/** Both the viewer identity and the paired destination must be known. */
export function desktopQualityKey(
  account: string | undefined,
  device: string | null | undefined,
  host: string | undefined,
): string | null {
  return screenHostId(host) && (account?.trim() || device?.trim())
    ? JSON.stringify([account, device, host])
    : null
}

/** What a page sent to hand a screen over, or null when it does not hold together. */
export function parseScreenHandover(value: unknown): ScreenHandover | null {
  if (typeof value !== 'object' || value === null) return null
  const { hostId, hostName, platform, mode, quality, routeKind, deferShow } = value as Record<
    string,
    unknown
  >
  const requestId = (value as ScreenHandover).requestId
  const { watchOnly, choiceAt, replaces, displayIndex } = value as ScreenHandover
  if (displayIndex !== undefined && (!Number.isSafeInteger(displayIndex) || displayIndex < 0))
    return null
  if (requestId !== undefined && !screenHostId(requestId)) return null
  const id = screenHostId(hostId)
  if (id === null || typeof hostName !== 'string') return null
  if (!isRemoteDesktopMode(mode)) return null
  if (quality !== undefined && !isRemoteDesktopQuality(quality)) return null
  return {
    hostId: id,
    ...(requestId ? { requestId } : {}),
    hostName: hostName.slice(0, NAME_LIMIT),
    ...(displayIndex !== undefined ? { displayIndex } : {}),
    ...(watchOnly === 'owner' || watchOnly === 'user' ? { watchOnly } : {}),
    ...(Number.isFinite(choiceAt) ? { choiceAt } : {}),
    ...(screenHostId(replaces) ? { replaces } : {}),
    ...(platform === 'darwin' || platform === 'win32' || platform === 'linux' ? { platform } : {}),
    mode,
    ...(quality ? { quality } : {}),
    routeKind:
      typeof routeKind === 'string' && ROUTE_KINDS.has(routeKind)
        ? (routeKind as RemoteDesktopRouteKind)
        : null,
    ...(deferShow === true ? { deferShow: true } : {}),
  }
}

/** Validates an error reported by a screen window before its stream goes live. */
export function parseScreenWindowError(value: unknown): ScreenWindowError | null {
  if (typeof value !== 'object' || value === null) return null
  const { code, message, officialRelayRestricted, p2pReason } = value as Record<string, unknown>
  if (typeof code !== 'string' || typeof message !== 'string') return null
  const trimmedCode = code.trim().slice(0, ERROR_CODE_LIMIT)
  const trimmedMessage = message.trim().slice(0, ERROR_MESSAGE_LIMIT)
  if (!trimmedCode || !trimmedMessage) return null
  return {
    code: trimmedCode,
    message: trimmedMessage,
    ...(officialRelayRestricted === true ? { officialRelayRestricted: true } : {}),
    ...(typeof p2pReason === 'string' && p2pReason.trim()
      ? { p2pReason: p2pReason.trim().slice(0, ERROR_CODE_LIMIT) }
      : {}),
  }
}

/** Validates a JPEG data URL thumbnail sent from a screen window (in-memory only). */
export function parseScreenLastFrameDataUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (!value.startsWith(LAST_FRAME_PREFIX) || value.length > LAST_FRAME_MAX_LENGTH) return null
  if (value.length === LAST_FRAME_PREFIX.length) return null
  return value
}
