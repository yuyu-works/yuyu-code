// The windows that each show one computer's screen, and handing a screen over between them and the
// main window. Whichever gets it connects and takes the control over first, and only then does the
// other let go, so the computer never sees its last viewer leave, which may lock it.

import { GRANT_WAIT_MS, latestChoice } from './remote-desktop-control'
import { randomId } from '@shared/random-id'
import type { RemoteDesktopRouteKind } from '@shared/remote-desktop'
import type {
  ScreenHandover,
  ScreenWindowError,
  ScreenWindowFailure,
  ScreenWindowLastFrame,
  ScreenWindowState,
} from '@shared/screen-window'
import { toast } from '@renderer/components/ui/toast'
import {
  connectRemoteDesktopSession,
  disconnectRemoteDesktopSession,
  isRemoteDesktopSessionAlive,
  recordRemoteDesktopConnectError,
  recordRemoteDesktopWindowClosed,
  remoteDesktopHandover,
  prepareCardWindow,
  mergeWindowChoice,
  remoteDesktopSessionKey,
  setRemoteDesktopLastFrame,
  useRemoteDesktopSessionsStore,
  type RemoteDesktopSessionSnapshot,
} from './remote-desktop-sessions'
import { hostPlatformById, useHostPlatformsStore } from './host-platforms'
import { smallScreens, useScreenWindowsStore, type ScreenReturn } from './screen-window-list'
import {
  bindScreenWindowActions,
  initScreenWindows as subscribeScreenWindows,
} from './screen-windows-init'
import { runWithoutUnsavedGuard } from './unsaved-guard'
import { guardViewChange, openRemoteDesktop, openRemoteDesktopHub, useViewStore } from './view'

/** Whether this client can show a screen in a window of its own. */
export const hasScreenWindows =
  typeof window !== 'undefined' && window.kettu?.screenWindows !== undefined

const NO_LANE_ERROR: ScreenWindowError = {
  code: 'unavailable',
  message: 'This computer can only show its screen in the main window.',
}

interface PendingWindowOpen {
  requestId?: string
  hostName: string
  /** True when the main-window connection was started solely to open this window. */
  second?: ScreenHandover
  ownedConnect: boolean
  stopSub: (() => void) | null
}

// Windows from before a main-window reload are still valid. For this page, only accept
// a request that is pending or was already acknowledged.
let prefix: string | undefined
let nextOpen = 0

function windowRequestId(): string {
  prefix ??= randomId()
  return `${prefix}:${++nextOpen}`
}

const pendingOpens = new Map<string, PendingWindowOpen>()
const takenMeta = new Map<
  string,
  { hostName: string; startedAt: number; routeKind: RemoteDesktopRouteKind | null }
>()

function setOpening(hostId: string, opening: boolean): void {
  useScreenWindowsStore.setState((s) => {
    const next = { ...s.opening }
    if (opening) next[hostId] = true
    else delete next[hostId]
    return { opening: next }
  })
}

function clearPendingOpen(hostId: string): PendingWindowOpen | null {
  const pending = pendingOpens.get(hostId) ?? null
  if (pending) {
    pending.stopSub?.()
    pendingOpens.delete(hostId)
    setOpening(hostId, false)
  }
  return pending
}

function cancelMove(hostId: string): PendingWindowOpen | null {
  const pending = clearPendingOpen(hostId)
  if (pending?.requestId) {
    const { requestId } = pending
    useScreenWindowsStore.setState((s) => ({
      windows: s.windows.filter((w) => w.requestId !== requestId),
    }))
    window.kettu.screenWindows?.close(hostId, requestId)
  }
  return pending
}

let keptHosts: ReadonlySet<string> | undefined
let additional: readonly ScreenWindowState[] = []

// Removing the window while its page is open would mount a new viewer.
function leaveWindowPage(hostId: string): void {
  const { main } = useViewStore.getState()
  if (main.kind === 'remote-desktop' && main.hostId === hostId) {
    openRemoteDesktopHub({ forceList: true })
  }
}

function pruneWindows(kept: ReadonlySet<string>): void {
  keptHosts = kept
  for (const win of additional)
    if (!kept.has(win.hostId)) window.kettu.screenWindows?.close(win.hostId, win.requestId)
  const { windows } = useScreenWindowsStore.getState()
  const ids = new Set([
    ...pendingOpens.keys(),
    ...takenMeta.keys(),
    ...Object.keys(useScreenWindowsStore.getState().returning),
    ...windows.map((w) => w.hostId),
  ])
  for (const id of ids) {
    if (kept.has(id)) continue
    leaveWindowPage(id)
    const pending = clearPendingOpen(id)
    endReturn(id)
    takenMeta.delete(id)
    const win = windows.find((w) => w.hostId === id)
    if (win || pending?.requestId) {
      useScreenWindowsStore.setState((s) => ({ windows: s.windows.filter((w) => w.hostId !== id) }))
      window.kettu.screenWindows?.close(id, win?.requestId ?? pending?.requestId)
    }
  }
}

function endReturn(hostId: string): void {
  useScreenWindowsStore.getState().returning[hostId]?.stop()
  useScreenWindowsStore.setState((s) => {
    const returning = { ...s.returning }
    delete returning[hostId]
    return { returning }
  })
}

function sessionOf(hostId: string): RemoteDesktopSessionSnapshot | undefined {
  return useRemoteDesktopSessionsStore.getState().byKey[remoteDesktopSessionKey(hostId)]
}

export function receiveScreenWindows(list: readonly ScreenWindowState[]): void {
  const { windows: before, returning } = useScreenWindowsStore.getState()
  const current = list.filter((w) => {
    if (!keptHosts || keptHosts.has(w.hostId)) return true
    window.kettu.screenWindows?.close(w.hostId, w.requestId)
    return false
  })
  // A second display keeps its own stream; it never retires the main page's viewer.
  const previousAdditional = additional
  additional = current.filter((w) => w.additional)
  for (const w of additional) if (w.taken && w.watchOnly === 'owner') mergeWindowChoice(w.hostId, w)
  const windows = current
    .filter((w) => !w.additional)
    .filter(
      (w) =>
        !prefix ||
        !w.requestId?.startsWith(prefix) ||
        pendingOpens.get(w.hostId)?.requestId === w.requestId ||
        before.some((prev) => prev.requestId === w.requestId) ||
        previousAdditional.some(
          (prev) => prev.hostId === w.hostId && prev.requestId === w.requestId,
        ),
    )
  useScreenWindowsStore.setState({ windows, additional })
  const taken = (list: readonly ScreenWindowState[], hostId: string): boolean =>
    list.some((w) => w.hostId === hostId && w.taken)
  for (const w of windows) {
    if (w.taken) mergeWindowChoice(w.hostId, w)
    const returningScreen = returning[w.hostId]
    if (returningScreen) {
      const prev = before.find((other) => other.hostId === w.hostId)
      if (!w.taken || prev?.requestId !== w.requestId) endReturn(w.hostId)
      else if (prev?.watchOnly !== w.watchOnly || prev?.choiceAt !== w.choiceAt)
        returningScreen.choose(w)
    }
    if (taken(windows, w.hostId) && !taken(before, w.hostId)) {
      const prevSession = sessionOf(w.hostId)
      takenMeta.set(w.hostId, {
        hostName: w.hostName,
        startedAt: prevSession?.connectedAt ?? Date.now(),
        routeKind: prevSession?.routeKind ?? null,
      })
      const pending = clearPendingOpen(w.hostId)
      disconnectRemoteDesktopSession(w.hostId, 'moved')
      smallScreens.getState()[w.hostId]?.dismiss()
      window.kettu.screenWindows?.soundReleased?.(w.hostId, w.requestId)
      if (pending?.second && pending.requestId === w.requestId)
        window.kettu.displayWindows?.send({ type: 'open', target: pending.second })
    }
  }
  for (const prev of before) {
    if (windows.some((w) => w.hostId === prev.hostId)) continue
    if (returning[prev.hostId]) {
      takenMeta.delete(prev.hostId)
      endReturn(prev.hostId)
      continue
    }
    const meta = takenMeta.get(prev.hostId)
    takenMeta.delete(prev.hostId)
    if (taken(before, prev.hostId)) {
      recordRemoteDesktopWindowClosed(
        prev.hostId,
        meta?.hostName ?? prev.hostName,
        meta?.startedAt ?? null,
        meta?.routeKind ?? null,
        prev,
      )
    } else {
      // Closed before taking over (e.g. cancelled or failed).
      if (prev.requestId && pendingOpens.get(prev.hostId)?.requestId !== prev.requestId) continue
      const pending = clearPendingOpen(prev.hostId)
      if (pending?.ownedConnect) {
        disconnectRemoteDesktopSession(prev.hostId, 'user')
      }
    }
    if (taken(before, prev.hostId)) leaveWindowPage(prev.hostId)
  }
}

export function receiveScreenWindowOpenFailed({
  hostId,
  requestId,
  error,
}: ScreenWindowFailure): void {
  if (keptHosts && !keptHosts.has(hostId)) return
  if (requestId && pendingOpens.get(hostId)?.requestId !== requestId) return
  const pending = clearPendingOpen(hostId)
  const session = sessionOf(hostId)
  if (pending?.ownedConnect) {
    disconnectRemoteDesktopSession(hostId, 'user')
    recordRemoteDesktopConnectError(hostId, pending.hostName, error)
    return
  }
  if (session && isRemoteDesktopSessionAlive(session.phase)) {
    // Keep the still-alive live or paused session intact (countdown, Disconnect, Resume stay).
    toast(error.message, undefined, { tone: 'warning' })
    return
  }
  recordRemoteDesktopConnectError(hostId, pending?.hostName ?? session?.hostName ?? '', error)
}

export function receiveScreenWindowLastFrame({
  hostId,
  requestId,
  dataUrl,
}: ScreenWindowLastFrame): void {
  const win = useScreenWindowsStore.getState().windows.find((w) => w.hostId === hostId)
  if (!win || (requestId && win.requestId !== requestId)) return
  setRemoteDesktopLastFrame(hostId, win.hostName, dataUrl)
}

// A viewer can import this module before the first separate window emits an event.
bindScreenWindowActions({ cancelMove, pruneWindows })

export function receiveScreenDisconnect(hostId: string): void {
  const session = sessionOf(hostId)
  if (session && isRemoteDesktopSessionAlive(session.phase))
    disconnectRemoteDesktopSession(hostId, 'user')
}

/** Use the same subscriptions synchronously when the transport is already loaded. */
export function initScreenWindows(): void {
  subscribeScreenWindows({
    receiveScreenWindows,
    receiveScreenWindowOpenFailed,
    receiveScreenWindowLastFrame,
    receiveScreenDisconnect,
  })
}

/** Moves the screen the main window shows to a window of its own. */
export function moveScreenOut(hostId: string, second?: number): void {
  const session = sessionOf(hostId)
  if (!session) return
  openScreenInOwnWindow(hostId, session.hostName, session.routeKind, true, second)
}

/**
 * Opens a computer's screen straight in its own window from a hub card.
 * If the main window already holds a live or paused session, hands it over without breaking the
 * last-viewer-locks order; otherwise connects first so failures show on the card and leave no blank
 * window behind.
 */
export function openScreenInOwnWindow(
  hostId: string,
  hostName: string,
  fallbackRouteKind: RemoteDesktopRouteKind | null = null,
  fromPage = false,
  second?: number,
): void {
  const api = window.kettu.screenWindows
  if (!api) return
  const existingWin = useScreenWindowsStore.getState().windows.find((w) => w.hostId === hostId)
  const small = smallScreens.getState()[hostId]
  if (small) return small.focus()
  if (existingWin?.taken) {
    showScreenWindow(hostId)
    return
  }
  if (pendingOpens.has(hostId)) return

  const current = sessionOf(hostId)
  const connected = current?.phase === 'live' || current?.phase === 'paused'
  if (connected && !current.ownLane) {
    toast(NO_LANE_ERROR.message, undefined, { tone: 'warning' })
    return
  }
  const pending: PendingWindowOpen = { hostName, ownedConnect: !connected, stopSub: null }
  pendingOpens.set(hostId, pending)
  setOpening(hostId, true)
  const open = (source: RemoteDesktopSessionSnapshot) => {
    prepareCardWindow(source, fromPage, (session, upgrade) => {
      if (pendingOpens.get(hostId) !== pending) return
      if (!session) {
        clearPendingOpen(hostId)
        return
      }
      pending.requestId = windowRequestId()
      if (fromPage && !upgrade && session.mode === 'view') {
        // An occupancy broadcast can precede our actual grant. Keep that grant on the page.
        pending.stopSub = useRemoteDesktopSessionsStore.subscribe(() => {
          const page = sessionOf(hostId)
          if (page?.viewerId === session.viewerId && page?.mode === 'control') cancelMove(hostId)
        })
      }
      const target: ScreenHandover = {
        requestId: pending.requestId,
        hostId,
        hostName: session.hostName || hostName,
        platform: hostPlatformById(useHostPlatformsStore.getState(), hostId),
        ...remoteDesktopHandover(session, upgrade),
        ...(session.displays.length > 1 ? { displayIndex: session.activeDisplayIndex } : {}),
        ...(session.quality ? { quality: session.quality } : {}),
        routeKind: session.routeKind ?? fallbackRouteKind,
        deferShow: true,
      }
      if (second !== undefined)
        pending.second = {
          ...target,
          displayIndex: second,
          mode: 'view',
          replaces: undefined,
          deferShow: false,
        }
      api.open(target)
    })
  }
  if (connected) return open(current)

  const check = (): void => {
    if (pendingOpens.get(hostId) !== pending || pending.requestId) return
    const session = sessionOf(hostId)
    if (!session) return
    if (session.phase === 'live' || session.phase === 'paused') {
      pending.stopSub?.()
      pending.stopSub = null
      if (!session.ownLane) {
        clearPendingOpen(hostId)
        disconnectRemoteDesktopSession(hostId, 'user')
        recordRemoteDesktopConnectError(hostId, hostName, NO_LANE_ERROR)
        return
      }
      open(session)
      return
    }
    if (session.phase === 'error' || session.phase === 'closed') {
      clearPendingOpen(hostId)
    }
  }

  pending.stopSub = useRemoteDesktopSessionsStore.subscribe(check)
  connectRemoteDesktopSession(hostId, hostName, { intent: 'window', bypassP2pBackoff: true })
  check()
}

/** Cancels an in-flight card-to-window connection and closes any hidden pending window. */
export function cancelOpenScreenInOwnWindow(hostId: string): void {
  const pending = cancelMove(hostId)
  if (pending && !pending.ownedConnect) return
  const session = sessionOf(hostId)
  if (
    pending?.ownedConnect ||
    session?.phase === 'connecting' ||
    session?.phase === 'p2p' ||
    session?.phase === 'reconnecting' ||
    session?.phase === 'reconnecting-p2p'
  ) {
    disconnectRemoteDesktopSession(hostId, 'user')
  }
}

/** Brings the computer's window to the front. */
export function showScreenWindow(hostId: string): void {
  window.kettu.screenWindows?.focus(hostId)
}

/** Has the computer's window hand its screen back, as its own button does. */
export function bringScreenBack(hostId: string): void {
  window.kettu.screenWindows?.askBack(hostId)
}

/** Goes on in the main window with the screen a window of its own hands back. */
export function takeScreenBack(handover: ScreenHandover): void {
  const { hostId, requestId } = handover
  const source = () => {
    const { windows, returning } = useScreenWindowsStore.getState()
    if (returning[hostId] || (keptHosts && !keptHosts.has(hostId))) return
    return windows.find(
      (w) => w.hostId === hostId && w.taken && (!requestId || w.requestId === requestId),
    )
  }
  const original = source()
  if (!original) return
  // A cancelled or superseded prompt must leave no pending return behind.
  guardViewChange(() => {
    const win = source()
    if (!win || win.requestId !== original.requestId) return
    smallScreens.getState()[hostId]?.dismiss()
    startReturn(
      handover,
      win,
      win.watchOnly !== original.watchOnly || win.choiceAt !== original.choiceAt,
    )
    runWithoutUnsavedGuard(() => openRemoteDesktop(hostId, handover.hostName))
  })
}

function startReturn(handover: ScreenHandover, win: ScreenWindowState, changed: boolean): void {
  const { hostId, quality } = handover
  const source = changed ? win : latestChoice(handover, win)
  let choice = latestChoice(sessionOf(hostId), source)
  let mode = choice.watchOnly || changed ? ('view' as const) : handover.mode
  let unsubscribe: (() => void) | undefined
  let watch: ScreenReturn['choose'] | undefined
  const active = () => useScreenWindowsStore.getState().returning[hostId] === attach
  const attach: ScreenReturn = {
    displayIndex: handover.displayIndex,
    get initialMode() {
      return mode
    },
    get watchOnly() {
      return choice.watchOnly
    },
    get choiceAt() {
      return choice.choiceAt
    },
    get replaces() {
      return mode === 'control' ? handover.replaces : undefined
    },
    ...(quality ? { quality } : {}),
    handover: true,
    stop() {
      unsubscribe?.()
    },
    choose(next) {
      // A change invalidates the original grant, even if the source has since cleared read-only.
      mode = 'view'
      choice = latestChoice(sessionOf(hostId), next)
      watch?.(choice)
    },
    onAttach(current, granted, update) {
      if (!active()) return
      attach.stop()
      watch = update
      let deadline: ReturnType<typeof setTimeout> | undefined
      const check = () => {
        if (!active()) return
        const session = sessionOf(hostId)
        if (
          !current() ||
          !useScreenWindowsStore
            .getState()
            .windows.some((w) => w.hostId === hostId && w.requestId === win.requestId) ||
          !session?.attached ||
          session.phase === 'error' ||
          session.phase === 'closed'
        ) {
          endReturn(hostId)
          if (session?.viewerError)
            toast(session.viewerError.message, undefined, { tone: 'warning' })
          return
        }
        if (session.viewerId) {
          // Only the first status is due by then, not a mode change or the window closing.
          clearTimeout(deadline)
          deadline = undefined
        }
        if (session.phase !== 'live') return
        if (!session.viewerId) {
          // The first picture ends the frame watchdog even if the grant never arrives.
          if (session.hasFirstFrame)
            deadline ??= setTimeout(() => {
              if (active() && current() && !sessionOf(hostId)?.viewerId)
                disconnectRemoteDesktopSession(hostId, 'moved')
            }, GRANT_WAIT_MS)
          return
        }
        if (mode === 'view' && granted() === 'control') return
        if (granted() !== mode || session.mode !== mode) {
          endReturn(hostId)
          return
        }
        attach.stop()
        window.kettu.screenWindows?.close(hostId, win.requestId)
      }
      const stop = useRemoteDesktopSessionsStore.subscribe(check)
      unsubscribe = () => {
        clearTimeout(deadline)
        stop()
      }
      check()
    },
  }
  useScreenWindowsStore.setState((s) => ({ returning: { ...s.returning, [hostId]: attach } }))
}

/** Test-only helper to clear module state cleanly between cases. */
export function resetScreenWindowsForTest(): void {
  for (const pending of pendingOpens.values()) pending.stopSub?.()
  pendingOpens.clear()
  takenMeta.clear()
  for (const screen of Object.values(useScreenWindowsStore.getState().returning)) screen.stop()
  keptHosts = undefined
  additional = []
  useScreenWindowsStore.setState({ windows: [], additional: [], returning: {}, opening: {} })
}
