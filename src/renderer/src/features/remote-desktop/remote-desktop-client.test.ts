import shortcutVectors from '@shared/remote/rd-shortcut-vectors.json'
import type { ShortcutKey } from '@shared/remote-desktop-shortcuts'
import { PlaybackQueue } from './audio-buffer'
import { ViewerSound } from './viewer-sound'
import { deviceClipboard, pasteOnDevice } from '@renderer/stores/remote-desktop-clipboard'
import { ViewerClipboard, type ClipboardNotice } from '@shared/remote-desktop-viewer-clipboard'
import { afterEach, onTestFinished, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement, ReactNode } from 'react'
import type { StateCreator } from 'zustand/vanilla'
import { PortRequestError, type PortErrorCode } from '@shared/port-rpc'
import { clipFrame } from '@shared/remote-desktop-clip'
import { clipboardParts } from '@shared/remote-desktop-clipboard'
import type { ClipWrite } from '@shared/remote-desktop-clip-lane'
import { ASK_FILE_BYTES, type FileSelection, type PageFileCall } from '@shared/remote-desktop-files'
import type { Platform } from '@shared/platform'
import type { SessionView } from '@shared/thread'
import * as hostApi from '@renderer/lib/host'
import type { HostConnection } from '@shared/remote/hosts'
import { audioMeta, audioTarget, ViewerAudioLane } from '@shared/remote/rd-audio-lane'
import { audioPair } from '@shared/remote/testing/audio-pair'
import {
  REMOTE_DESKTOP_ERROR_REASONS,
  type SystemKeyEvent,
  type RemoteDesktopQuality,
  type RemoteDesktopBinaryViewerHandle,
  type RemoteDesktopBinaryViewerOpenParams,
  type RemoteDesktopEvent,
  type RemoteDesktopHostStatus,
  type RemoteDesktopNoticeCode,
  type RemoteDesktopRouteKind,
  type RemoteDesktopVideoPacket,
  type RemoteDesktopViewerInbound,
  type RemoteDesktopInputEvent,
  type RemoteDesktopViewerToHostControl,
} from '@shared/remote-desktop'
import { useHostsStore } from '@renderer/stores/hosts'
import { useWebHostStore } from '@renderer/stores/web-host'
import { applyLanguage, currentLocale, i18n } from '@renderer/lib/i18n'
import { formatRemoteDesktopRequestError, formatRemoteDesktopViewerError } from './viewer-error'
import {
  attachRemoteDesktopViewer,
  canDropRemoteDesktopFiles,
  changeRemoteDesktopQuality,
  attachRemoteDesktopWheel,
  connectRemoteDesktopSession,
  detachRemoteDesktopViewer,
  disconnectAllRemoteDesktopSessions,
  disconnectRemoteDesktopSession,
  getReenterableRemoteDesktopSession,
  pasteIntoRemoteDesktop,
  isRemoteDesktopSessionAlive,
  mergeWindowChoice,
  pruneRemoteDesktopSessions,
  reconcileRemoteDesktopModifiers,
  reconnectRemoteDesktopSession,
  recordRemoteDesktopWindowClosed,
  releaseRemoteDesktopInputs,
  remoteDesktopRouteCopyKey,
  remoteDesktopSessionKey,
  remoteDesktopTakesClicks,
  resetRemoteDesktopSessionsForTest,
  selectRemoteDesktopDisplay,
  sendRemoteDesktopInput,
  sendRemoteDesktopShortcut,
  sendRemoteDesktopKeyEvent,
  setRemoteDesktopCanvasInteractive,
  setRemoteDesktopDocumentHidden,
  setRemoteDesktopLastFrame,
  setRemoteDesktopMode,
  takeOverComputer,
  takeOverRemoteDesktopSession,
  toggleRemoteDesktopPrivacy,
  toggleRemoteDesktopReadOnly,
  useRemoteDesktopSessionsStore,
  type RemoteDesktopCanvasSink,
  type RemoteDesktopTransportAdapter,
} from '@renderer/stores/remote-desktop-sessions'
import { displaySwitchBlocked } from '@renderer/stores/remote-desktop-control'
import { RemoteDesktopMousePresses, type RemoteDesktopPress } from './mouse-presses'
import { watchSystemKeys } from './use-system-keys'
import type {
  DisplayAction,
  DisplayUpdate,
  ScreenHandover,
  ScreenWindowError,
  ScreenWindowFailure,
  ScreenWindowLastFrame,
  ScreenWindowState,
} from '@shared/screen-window'
import { computeRemoteDesktopAvailability } from './remote-desktop-availability'

interface EffectSlot {
  deps: readonly unknown[] | undefined
  create: () => void | (() => void)
  cleanup?: (() => void) | void
}

interface CallbackSlot {
  deps: readonly unknown[] | undefined
  fn: unknown
}

interface ExternalStoreSlot {
  subscribe: (onStoreChange: () => void) => () => void
  unsubscribe?: () => void
  snapshot: unknown
}

interface HookInstance {
  cursor: number
  callbacks: (CallbackSlot | undefined)[]
  effects: (EffectSlot | undefined)[]
  pendingEffects: number[]
  stores: (ExternalStoreSlot | undefined)[]
  mounted: boolean
  renderCount: number
  renderFn: () => unknown
  lastResult: unknown
}

let activeInstance: HookInstance | null = null

function depsChanged(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined,
): boolean {
  if (!prev || !next || prev.length !== next.length) return true
  for (let i = 0; i < prev.length; i++) if (!Object.is(prev[i], next[i])) return true
  return false
}

function flushInstance(inst: HookInstance): void {
  const queue = inst.pendingEffects.splice(0)
  for (const idx of queue) {
    const slot = inst.effects[idx]
    if (!slot) continue
    if (typeof slot.cleanup === 'function') slot.cleanup()
    slot.cleanup = slot.create()
  }
}

function runRender<T>(inst: HookInstance): T {
  inst.cursor = 0
  inst.renderCount += 1
  const prev = activeInstance
  activeInstance = inst
  try {
    inst.lastResult = inst.renderFn()
  } finally {
    activeInstance = prev
  }
  flushInstance(inst)
  return inst.lastResult as T
}

function mountHook<T>(renderFn: () => T) {
  const inst: HookInstance = {
    cursor: 0,
    callbacks: [],
    effects: [],
    pendingEffects: [],
    stores: [],
    mounted: true,
    renderCount: 0,
    renderFn,
    lastResult: undefined,
  }
  runRender<T>(inst)
  return {
    get current(): T {
      return inst.lastResult as T
    },
    get renderCount(): number {
      return inst.renderCount
    },
    rerender(nextRender?: () => T): T {
      if (nextRender) inst.renderFn = nextRender
      return runRender<T>(inst)
    },
    unmount(): void {
      inst.mounted = false
      for (const slot of inst.stores) slot?.unsubscribe?.()
      inst.stores.length = 0
      for (const slot of inst.effects) {
        if (typeof slot?.cleanup === 'function') slot.cleanup()
      }
      inst.effects.length = 0
    },
  }
}

type MockMainView =
  | { kind: 'session'; sessionId: string }
  | { kind: 'remote-desktop'; hostId: string | null; hostName?: string }

let mockMainView: MockMainView = { kind: 'session', sessionId: 'session-1' }
const viewStoreListeners = new Set<() => void>()
const openRemoteDesktopMock = vi.fn<(hostId: string | null, hostName?: string) => void>()
const closeRemoteDesktopMock = vi.fn<(hostId: string | null, canShow: unknown) => void>()
const canShowMock = vi.fn<() => boolean>(() => true)

function setMockMainView(next: MockMainView): void {
  mockMainView = next
  for (const listener of [...viewStoreListeners]) listener()
}

function DropdownMenuItemStub(props: {
  disabled?: boolean
  onClick?: () => void
  children?: ReactNode
}): null {
  void props
  return null
}

function HugeiconsIconStub(props: Record<string, unknown>): null {
  void props
  return null
}

function useMockSyncExternalStore<T>(
  subscribe: (onStoreChange: () => void) => () => void,
  getSnapshot: () => T,
): T {
  const inst = activeInstance!
  const idx = inst.cursor++
  const snapshot = getSnapshot()
  const prev = inst.stores[idx]
  if (!prev || prev.subscribe !== subscribe) {
    prev?.unsubscribe?.()
    const slot: ExternalStoreSlot = { subscribe, snapshot }
    slot.unsubscribe = subscribe(() => {
      if (!inst.mounted) return
      const nextSnapshot = getSnapshot()
      if (!Object.is(slot.snapshot, nextSnapshot)) {
        slot.snapshot = nextSnapshot
        runRender(inst)
      }
    })
    inst.stores[idx] = slot
  } else {
    prev.snapshot = snapshot
  }
  return snapshot
}

vi.mock('react', () => {
  const api = {
    useCallback: <T extends (...args: never[]) => unknown>(fn: T, deps?: readonly unknown[]): T => {
      const inst = activeInstance!
      const idx = inst.cursor++
      const prev = inst.callbacks[idx]
      if (!prev || depsChanged(prev.deps, deps)) {
        inst.callbacks[idx] = { deps, fn }
      }
      return inst.callbacks[idx]!.fn as T
    },
    useEffect: (create: () => void | (() => void), deps?: readonly unknown[]) => {
      const inst = activeInstance!
      const idx = inst.cursor++
      const prev = inst.effects[idx]
      if (!prev || depsChanged(prev.deps, deps)) {
        inst.effects[idx] = { deps, create, cleanup: prev?.cleanup }
        inst.pendingEffects.push(idx)
      }
    },
    useSyncExternalStore: <T>(
      subscribe: (onStoreChange: () => void) => () => void,
      getSnapshot: () => T,
    ): T => useMockSyncExternalStore(subscribe, getSnapshot),
    useDebugValue: () => {},
  }
  return { ...api, default: api }
})

vi.mock('zustand', async () => {
  const { createStore } = await import('zustand/vanilla')
  const createImpl = <T>(initializer: StateCreator<T, [], []>) => {
    const api = createStore<T>(initializer)
    const useBoundStore = <U = T>(selector: (state: T) => U = (s) => s as unknown as U): U =>
      useMockSyncExternalStore(api.subscribe, () => selector(api.getState()))
    return Object.assign(useBoundStore, api)
  }
  return {
    create: <T>(initializer?: StateCreator<T, [], []>) =>
      initializer ? createImpl(initializer) : createImpl,
  }
})

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
  initReactI18next: {
    type: '3rdParty',
    init: () => {},
  },
}))

vi.mock('@hugeicons/react', () => ({
  HugeiconsIcon: HugeiconsIconStub,
}))

vi.mock('@renderer/app/history', () => ({
  canShow: canShowMock,
}))

vi.mock('@renderer/components/affect/app-shell', () => ({
  Icon: () => null,
}))

vi.mock('@renderer/components/ui/dropdown-menu', () => ({
  DropdownMenuItem: DropdownMenuItemStub,
}))

vi.mock('@renderer/features/settings/controls', () => ({
  SetButton: () => null,
}))

vi.mock('@renderer/features/settings/rows', () => ({
  RowFrame: () => null,
  RowText: () => null,
}))

vi.mock('@renderer/lib/platform', () => ({
  platform: 'darwin',
  isMac: true,
  isWindows: false,
  isLinux: false,
  isWeb: false,
  multiHost: true,
  TITLE_ROW: 44,
}))

const toastMock = vi.fn()

vi.mock('@renderer/components/ui/toast', () => ({
  toast: (...args: unknown[]) => toastMock(...args),
}))

vi.mock('@renderer/stores/view', () => ({
  guardViewChange: (proceed: () => void) => {
    proceed()
    return true
  },
  openRemoteDesktop: (hostId: string | null, hostName?: string) =>
    openRemoteDesktopMock(hostId, hostName),
  openRemoteDesktopHub: vi.fn(),
  closeRemoteDesktop: (hostId: string | null, canShow: unknown) =>
    closeRemoteDesktopMock(hostId, canShow),
  useViewStore: Object.assign(
    <T>(selector: (state: { main: MockMainView }) => T): T =>
      useMockSyncExternalStore(
        (listener) => {
          viewStoreListeners.add(listener)
          return () => {
            viewStoreListeners.delete(listener)
          }
        },
        () => selector({ main: mockMainView }),
      ),
    {
      getState: () => ({ main: mockMainView }),
    },
  ),
}))

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

const portFailure = (code: PortErrorCode): PortRequestError =>
  new PortRequestError({ code, message: code })

function makeStatus(overrides: Partial<RemoteDesktopHostStatus> = {}): RemoteDesktopHostStatus {
  return {
    supported: true,
    installed: true,
    enabled: true,
    permissions: { screenRecording: true, accessibility: true },
    permissionsReady: true,
    hardwareEncoder: true,
    displays: [],
    activeController: null,
    viewerCount: 0,
    agentOperator: null,
    ...overrides,
  }
}

describe('remote-desktop-client status cache, prefetch, and live sync', () => {
  type RequestFn = (...args: unknown[]) => Promise<RemoteDesktopHostStatus>
  let localRequestMock: ReturnType<typeof vi.fn<RequestFn>>
  let hostRequestMock: ReturnType<typeof vi.fn<RequestFn>>
  let localListeners: Set<(event: RemoteDesktopEvent) => void>
  let hostSessionListeners: Set<(hostId: string, change: { kind: string; event?: unknown }) => void>
  let clientModule: typeof import('./remote-desktop-client')

  beforeEach(async () => {
    localRequestMock = vi.fn<RequestFn>()
    hostRequestMock = vi.fn<RequestFn>()
    localListeners = new Set()
    hostSessionListeners = new Set()

    vi.stubGlobal('window', {
      kettu: {
        remoteDesktop: {
          request: (...args: unknown[]) => localRequestMock(...args),
          onEvent: (listener: (event: RemoteDesktopEvent) => void) => {
            localListeners.add(listener)
            return () => {
              localListeners.delete(listener)
            }
          },
        },
        hosts: {
          request: (...args: unknown[]) => hostRequestMock(...args),
          onSession: (
            listener: (hostId: string, change: { kind: string; event?: unknown }) => void,
          ) => {
            hostSessionListeners.add(listener)
            return () => {
              hostSessionListeners.delete(listener)
            }
          },
        },
      },
    })

    clientModule = await import('./remote-desktop-client')
    clientModule.clearRemoteDesktopHostStatusCache()
  })

  afterEach(() => {
    clientModule.clearRemoteDesktopHostStatusCache()
    vi.unstubAllGlobals()
  })

  it('deduplicates concurrent prefetch and mount RPCs and reads cached status synchronously on open', async () => {
    const firstRpc = createDeferred<RemoteDesktopHostStatus>()
    hostRequestMock.mockReturnValueOnce(firstRpc.promise)

    // Hover/focus prefetches remoteDesktop.status before the menu opens.
    clientModule.prefetchRemoteDesktopHostStatus('host-a')
    clientModule.prefetchRemoteDesktopHostStatus('host-a')
    expect(hostRequestMock).toHaveBeenCalledTimes(1)
    expect(hostRequestMock).toHaveBeenCalledWith('host-a', 'remoteDesktop.status', {})

    // Opening the menu while prefetch is still in flight shares the same RPC.
    const hook1 = mountHook(() => clientModule.useRemoteDesktopHostStatus('host-a', true))
    expect(hostRequestMock).toHaveBeenCalledTimes(1)
    expect(hook1.current.status).toBeNull()
    expect(hook1.current.loading).toBe(true)

    const readyStatus = makeStatus()
    firstRpc.resolve(readyStatus)
    await flushMicrotasks()

    expect(hook1.current.status).toEqual(readyStatus)
    expect(hook1.current.loading).toBe(false)
    hook1.unmount()

    // Reopening the menu reads cached status synchronously (no loading flash) while refreshing
    // in the background.
    const refreshRpc = createDeferred<RemoteDesktopHostStatus>()
    hostRequestMock.mockReturnValueOnce(refreshRpc.promise)

    const hook2 = mountHook(() => clientModule.useRemoteDesktopHostStatus('host-a', true))
    expect(hook2.current.status).toEqual(readyStatus)
    expect(hook2.current.loading).toBe(false)
    expect(hostRequestMock).toHaveBeenCalledTimes(2)
    const rendersBeforeRefresh = hook2.renderCount

    // Identical background refresh settles without triggering a redundant re-render.
    refreshRpc.resolve(makeStatus())
    await flushMicrotasks()
    expect(hook2.renderCount).toBe(rendersBeforeRefresh)
    expect(hook2.current.status).toEqual(readyStatus)

    hook2.unmount()
  })

  it('keeps local host ("self") and paired hosts isolated and updates when background refresh changes', async () => {
    const selfStatus = makeStatus({ enabled: false })
    const remoteStatus = makeStatus({ permissionsReady: false })
    const updatedRemoteStatus = makeStatus({ permissionsReady: true })

    localRequestMock.mockResolvedValueOnce(selfStatus)
    hostRequestMock.mockResolvedValueOnce(remoteStatus).mockResolvedValueOnce(updatedRemoteStatus)

    clientModule.prefetchRemoteDesktopHostStatus(null)
    clientModule.prefetchRemoteDesktopHostStatus('host-b')
    await flushMicrotasks()

    const selfHook = mountHook(() => clientModule.useRemoteDesktopHostStatus(null, true))
    const remoteHook = mountHook(() => clientModule.useRemoteDesktopHostStatus('host-b', true))

    // Both synchronously start from their respective cached entries.
    expect(selfHook.current.status).toEqual(selfStatus)
    expect(selfHook.current.loading).toBe(false)
    expect(remoteHook.current.status).toEqual(remoteStatus)
    expect(remoteHook.current.loading).toBe(false)

    // Background refresh updates host-b without disturbing self.
    localRequestMock.mockResolvedValueOnce(selfStatus)
    await flushMicrotasks()
    expect(remoteHook.current.status).toEqual(updatedRemoteStatus)
    expect(selfHook.current.status).toEqual(selfStatus)

    selfHook.unmount()
    remoteHook.unmount()
  })

  it('syncs live remoteDesktop.status events across multiple subscribers and ignores stale RPC responses', async () => {
    const slowRpc = createDeferred<RemoteDesktopHostStatus>()
    hostRequestMock.mockReturnValueOnce(slowRpc.promise)

    const h1 = mountHook(() => clientModule.useRemoteDesktopHostStatus('host-live', true))
    const h2 = mountHook(() => clientModule.useRemoteDesktopHostStatus('host-live', true))

    // Two mounted subscribers share one RPC and one underlying live event subscription.
    expect(hostRequestMock).toHaveBeenCalledTimes(1)
    expect(hostSessionListeners.size).toBe(1)

    const liveStatus = makeStatus({ viewerCount: 2, enabled: true })
    for (const listener of hostSessionListeners) {
      listener('host-live', {
        kind: 'event',
        event: { type: 'remoteDesktop.status', status: liveStatus },
      })
    }

    expect(h1.current.status).toEqual(liveStatus)
    expect(h2.current.status).toEqual(liveStatus)
    expect(h1.current.loading).toBe(false)
    expect(h2.current.loading).toBe(false)

    // The earlier in-flight RPC resolves with older state and must not overwrite the newer live event.
    slowRpc.resolve(makeStatus({ viewerCount: 0, enabled: false }))
    await flushMicrotasks()

    expect(h1.current.status).toEqual(liveStatus)
    expect(h2.current.status).toEqual(liveStatus)

    h1.unmount()
    expect(hostSessionListeners.size).toBe(1)
    h2.unmount()
    expect(hostSessionListeners.size).toBe(0)
  })

  it('supports forced refresh and drops older in-flight responses', async () => {
    const rpc1 = createDeferred<RemoteDesktopHostStatus>()
    const rpc2 = createDeferred<RemoteDesktopHostStatus>()
    hostRequestMock.mockReturnValueOnce(rpc1.promise).mockReturnValueOnce(rpc2.promise)

    const hook = mountHook(() => clientModule.useRemoteDesktopHostStatus('host-refresh', true))
    expect(hostRequestMock).toHaveBeenCalledTimes(1)

    hook.current.refresh()
    expect(hostRequestMock).toHaveBeenCalledTimes(2)

    const freshStatus = makeStatus({ enabled: true, viewerCount: 1 })
    rpc2.resolve(freshStatus)
    await flushMicrotasks()
    expect(hook.current.status).toEqual(freshStatus)

    // Older RPC resolving later cannot overwrite the forced refresh result.
    rpc1.resolve(makeStatus({ enabled: false, viewerCount: 0 }))
    await flushMicrotasks()
    expect(hook.current.status).toEqual(freshStatus)

    hook.unmount()
  })

  it('handles offline (enabled === false) cleanly without leaking stale ready state or sending RPCs', async () => {
    const readyStatus = makeStatus()
    hostRequestMock.mockResolvedValueOnce(readyStatus)

    clientModule.prefetchRemoteDesktopHostStatus('host-offline')
    await flushMicrotasks()

    // While offline, the hook must report null status and loading: false without making RPC calls.
    let online = false
    const hook = mountHook(() => clientModule.useRemoteDesktopHostStatus('host-offline', online))
    expect(hook.current.status).toBeNull()
    expect(hook.current.loading).toBe(false)
    expect(hostRequestMock).toHaveBeenCalledTimes(1)
    expect(hostSessionListeners.size).toBe(0)

    // Calling refresh while offline is a no-op.
    hook.current.refresh()
    expect(hostRequestMock).toHaveBeenCalledTimes(1)

    // When the host comes back online, cached status is immediately available and refreshes in background.
    const reconnectedStatus = makeStatus({ enabled: false })
    hostRequestMock.mockResolvedValueOnce(reconnectedStatus)
    online = true
    hook.rerender()
    expect(hook.current.status).toEqual(readyStatus)
    expect(hook.current.loading).toBe(false)
    expect(hostRequestMock).toHaveBeenCalledTimes(2)

    await flushMicrotasks()
    expect(hook.current.status).toEqual(reconnectedStatus)

    // Dropping offline again immediately hides cached ready status.
    online = false
    hook.rerender()
    expect(hook.current.status).toBeNull()
    expect(hook.current.loading).toBe(false)
    expect(hostSessionListeners.size).toBe(0)

    hook.unmount()
  })

  it('caches unsupported status for a host that does not know the request and prevents pre-clear requests from repopulating cache', async () => {
    hostRequestMock.mockRejectedValue(portFailure('unknown_method'))

    clientModule.prefetchRemoteDesktopHostStatus('host-headless')
    await flushMicrotasks()

    const hook = mountHook(() => clientModule.useRemoteDesktopHostStatus('host-headless', true))
    expect(hook.current.status?.supported).toBe(false)
    expect(hook.current.loading).toBe(false)
    hook.unmount()

    // Clearing while an in-flight request is pending drops its late resolution.
    const staleRpc = createDeferred<RemoteDesktopHostStatus>()
    hostRequestMock.mockReturnValueOnce(staleRpc.promise)
    clientModule.prefetchRemoteDesktopHostStatus('host-clear')
    clientModule.clearRemoteDesktopHostStatusCache('host-clear')
    staleRpc.resolve(makeStatus())
    await flushMicrotasks()

    const nextRpc = createDeferred<RemoteDesktopHostStatus>()
    hostRequestMock.mockReturnValueOnce(nextRpc.promise)
    const afterClear = mountHook(() => clientModule.useRemoteDesktopHostStatus('host-clear', true))
    expect(afterClear.current.status).toBeNull()
    expect(afterClear.current.loading).toBe(true)
    afterClear.unmount()
  })

  describe('failed status requests (#9015)', () => {
    const refresh = () => clientModule.refreshRemoteDesktopHostStatus('host-a')
    const watch = () => {
      // The mount's own request fails too, so only the explicit refreshes below decide.
      hostRequestMock.mockRejectedValueOnce(portFailure('timeout'))
      return mountHook(() => clientModule.useRemoteDesktopHostStatus('host-a', true))
    }

    it('keeps the last status when a refresh times out', async () => {
      const ready = makeStatus()
      hostRequestMock.mockResolvedValueOnce(ready)
      await refresh()
      const hook = watch()

      hostRequestMock.mockRejectedValueOnce(portFailure('timeout'))
      await refresh()
      expect(hook.current).toMatchObject({ status: ready, loading: false, unknown: false })

      const next = makeStatus({ viewerCount: 1 })
      hostRequestMock.mockResolvedValueOnce(next)
      await refresh()
      expect(hook.current).toMatchObject({ status: next, loading: false, unknown: false })
      hook.unmount()
    })

    it('is unknown after a first failure, and can be tried again', async () => {
      const hook = watch()
      hostRequestMock.mockRejectedValueOnce(portFailure('timeout'))
      await refresh()
      expect(hook.current).toMatchObject({ status: null, loading: false, unknown: true })

      const retry = createDeferred<RemoteDesktopHostStatus>()
      hostRequestMock.mockReturnValueOnce(retry.promise)
      hook.current.refresh()
      expect(hook.current).toMatchObject({ status: null, loading: true, unknown: false })
      retry.resolve(makeStatus())
      await flushMicrotasks()
      expect(hook.current).toMatchObject({ status: makeStatus(), loading: false, unknown: false })
      hook.unmount()
    })

    it('takes an unavailable service as unsupported only when the host says it has none', async () => {
      const hook = watch()
      let hostInfo: object = {}
      hostRequestMock.mockImplementation((_hostId, method) =>
        method === 'host.info'
          ? Promise.resolve(hostInfo as RemoteDesktopHostStatus)
          : Promise.reject(portFailure('unavailable')),
      )
      await refresh()
      expect(hook.current).toMatchObject({ status: null, unknown: true })

      hostInfo = { remoteDesktop: false }
      await refresh()
      expect(hook.current.status?.supported).toBe(false)
      expect(hook.current.unknown).toBe(false)
      hook.unmount()
    })

    it('keeps the status of a host that goes offline and drops it with the host or its account', async () => {
      const ready = makeStatus()
      const online = { state: 'online', peer: true } as const
      const prune = (connection: HostConnection | null) =>
        clientModule.pruneRemoteDesktopHostStatuses(
          connection ? [{ id: 'host-a', connection }] : [],
        )
      for (const gone of [
        null,
        { state: 'stopped', reason: 'removed' },
        { state: 'stopped', reason: 'other_account' },
        { state: 'offline', relay: 'wrong_account' },
        { state: 'offline', relay: 'signed_out' },
      ] satisfies (HostConnection | null)[]) {
        hostRequestMock.mockResolvedValueOnce(ready)
        await refresh()
        const hook = watch()
        await flushMicrotasks()
        prune({ state: 'offline' })
        prune({ state: 'connecting' })
        prune(online)
        expect(hook.current.status).toEqual(ready)

        // An answer still on its way must not bring the dropped status back.
        const late = createDeferred<RemoteDesktopHostStatus>()
        hostRequestMock.mockReturnValueOnce(late.promise)
        const pending = refresh()
        prune(gone)
        expect(hook.current.status).toBeNull()
        late.resolve(ready)
        await pending
        expect(hook.current).toMatchObject({ status: null, unknown: false })
        hook.unmount()
      }
    })
  })
})

describe('RemoteDesktopMenuItem open/close state and MenuGlyph structure', () => {
  type RequestFn = (...args: unknown[]) => Promise<RemoteDesktopHostStatus>
  let hostRequestMock: ReturnType<typeof vi.fn<RequestFn>>
  let clientModule: typeof import('./remote-desktop-client')
  let entryModule: typeof import('./remote-desktop-entry')
  let glyphModule: typeof import('@renderer/features/shell/glyph')

  beforeEach(async () => {
    resetRemoteDesktopSessionsForTest()
    hostRequestMock = vi.fn<RequestFn>()
    mockMainView = { kind: 'session', sessionId: 'session-1' }
    viewStoreListeners.clear()
    openRemoteDesktopMock.mockReset()
    closeRemoteDesktopMock.mockReset()

    vi.stubGlobal('window', {
      kettu: {
        remoteDesktop: {
          request: vi.fn(),
          onEvent: () => () => {},
        },
        hosts: {
          request: (...args: unknown[]) => hostRequestMock(...args),
          onSession: () => () => {},
        },
      },
    })

    clientModule = await import('./remote-desktop-client')
    entryModule = await import('./remote-desktop-entry')
    glyphModule = await import('@renderer/features/shell/glyph')
    clientModule.clearRemoteDesktopHostStatusCache()
  })

  afterEach(() => {
    clientModule.clearRemoteDesktopHostStatusCache()
    viewStoreListeners.clear()
    vi.unstubAllGlobals()
  })

  function unwrapMenuItem(element: ReactElement | null) {
    expect(element).not.toBeNull()
    const wrapperProps = element!.props as {
      role?: string
      title?: string
      children: ReactElement<{
        disabled?: boolean
        onClick?: () => void
        children: [
          ReactElement,
          ReactElement<{ children: [ReactElement, ReactElement | false | undefined] }>,
        ]
      }>
    }
    expect(element!.type).toBe('div')
    expect(wrapperProps.role).toBe('none')
    const item = wrapperProps.children
    expect(item.type).toBe(DropdownMenuItemStub)
    const [iconEl, textColEl] = item.props.children
    const [titleSpan, reasonSpan] = textColEl.props.children
    return {
      wrapperTitle: wrapperProps.title,
      disabled: item.props.disabled,
      onClick: item.props.onClick,
      iconEl,
      label: (titleSpan.props as { children: string }).children,
      reason: reasonSpan ? (reasonSpan.props as { children: string }).children : null,
    }
  }

  it('renders a direct MenuGlyph (text-icon, 15px, no mr-1.5 wrapper) and toggles open/close actions by view state', async () => {
    hostRequestMock.mockResolvedValue(makeStatus())
    clientModule.prefetchRemoteDesktopHostStatus('host-a')
    await flushMicrotasks()

    const hook = mountHook(() =>
      entryModule.RemoteDesktopMenuItem({
        hostId: 'host-a',
        hostName: 'Work Mac',
        online: true,
      }),
    )

    // Initially closed: renders Open Remote Desktop with a direct MenuGlyph child.
    const closedView = unwrapMenuItem(hook.current as ReactElement | null)
    expect(closedView.disabled).toBe(false)
    expect(closedView.wrapperTitle).toBeUndefined()
    expect(closedView.label).toBe('entry.open')
    expect(closedView.reason).toBeNull()
    expect(closedView.iconEl.type).toBe(glyphModule.MenuGlyph)
    const iconProp = (closedView.iconEl.props as { icon: unknown }).icon
    expect(iconProp).toBeDefined()

    // Verify MenuGlyph resolves directly to HugeiconsIcon with size 15 and `text-icon` color.
    const glyphEl = glyphModule.MenuGlyph(
      closedView.iconEl.props as Parameters<typeof glyphModule.MenuGlyph>[0],
    )
    expect(glyphEl.type).toBe(glyphModule.Glyph)
    const svgEl = glyphModule.Glyph(glyphEl.props as Parameters<typeof glyphModule.Glyph>[0])
    expect(svgEl.type).toBe(HugeiconsIconStub)
    expect(svgEl.props).toMatchObject({
      icon: iconProp,
      size: 15,
      className: 'text-icon',
      color: 'currentColor',
      strokeWidth: 1.9,
    })

    closedView.onClick?.()
    expect(openRemoteDesktopMock).toHaveBeenCalledTimes(1)
    expect(openRemoteDesktopMock).toHaveBeenCalledWith('host-a', 'Work Mac')
    expect(closeRemoteDesktopMock).not.toHaveBeenCalled()

    // Opening a DIFFERENT host leaves host-a in the openable state.
    setMockMainView({ kind: 'remote-desktop', hostId: 'host-b', hostName: 'Lab PC' })
    const otherHostOpen = unwrapMenuItem(hook.current as ReactElement | null)
    expect(otherHostOpen.label).toBe('entry.open')
    expect(otherHostOpen.disabled).toBe(false)

    // Opening host-a switches label to Close remote desktop and invokes closeRemoteDesktop on click.
    setMockMainView({ kind: 'remote-desktop', hostId: 'host-a', hostName: 'Work Mac' })
    const openView = unwrapMenuItem(hook.current as ReactElement | null)
    expect(openView.disabled).toBe(false)
    expect(openView.wrapperTitle).toBeUndefined()
    expect(openView.label).toBe('entry.close')
    expect(openView.reason).toBeNull()
    expect(openView.iconEl.type).toBe(glyphModule.MenuGlyph)

    openView.onClick?.()
    expect(closeRemoteDesktopMock).toHaveBeenCalledTimes(1)
    expect(closeRemoteDesktopMock).toHaveBeenCalledWith('host-a', canShowMock)
    expect(openRemoteDesktopMock).toHaveBeenCalledTimes(1)

    hook.unmount()
  })

  it('keeps Close remote desktop visible and actionable even if the open host goes offline, while still hiding/disabling closed hosts', async () => {
    hostRequestMock.mockResolvedValueOnce(makeStatus({ enabled: false }))
    clientModule.prefetchRemoteDesktopHostStatus('host-disabled')
    await flushMicrotasks()

    const disabledHook = mountHook(() =>
      entryModule.RemoteDesktopMenuItem({
        hostId: 'host-disabled',
        hostName: 'Office PC',
        online: true,
      }),
    )
    const disabledView = unwrapMenuItem(disabledHook.current as ReactElement | null)
    expect(disabledView.disabled).toBe(true)
    expect(disabledView.wrapperTitle).toBe('entry.enableLocalHint')
    expect(disabledView.label).toBe('entry.open')
    expect(disabledView.reason).toBe('entry.enableLocalHint')
    expect(disabledView.iconEl.type).toBe(glyphModule.MenuGlyph)
    disabledView.onClick?.()
    expect(openRemoteDesktopMock).not.toHaveBeenCalled()
    expect(closeRemoteDesktopMock).not.toHaveBeenCalled()
    disabledHook.unmount()

    // Unsupported closed host hides completely.
    hostRequestMock.mockResolvedValueOnce(makeStatus({ supported: false }))
    clientModule.prefetchRemoteDesktopHostStatus('host-headless')
    await flushMicrotasks()
    const unsupportedHook = mountHook(() =>
      entryModule.RemoteDesktopMenuItem({
        hostId: 'host-headless',
        hostName: 'Linux Box',
        online: true,
      }),
    )
    expect(unsupportedHook.current).toBeNull()
    unsupportedHook.unmount()

    // Open host that dropped offline remains visible, enabled, and closeable.
    setMockMainView({ kind: 'remote-desktop', hostId: 'host-dropped', hostName: 'Studio Mac' })
    const offlineOpenHook = mountHook(() =>
      entryModule.RemoteDesktopMenuItem({
        hostId: 'host-dropped',
        hostName: 'Studio Mac',
        online: false,
      }),
    )
    const offlineOpenView = unwrapMenuItem(offlineOpenHook.current as ReactElement | null)
    expect(offlineOpenView.disabled).toBe(false)
    expect(offlineOpenView.wrapperTitle).toBeUndefined()
    expect(offlineOpenView.label).toBe('entry.close')
    expect(offlineOpenView.reason).toBeNull()
    offlineOpenView.onClick?.()
    expect(closeRemoteDesktopMock).toHaveBeenCalledTimes(1)
    expect(closeRemoteDesktopMock).toHaveBeenCalledWith('host-dropped', canShowMock)
    offlineOpenHook.unmount()
  })
})

function createFakeBinaryHandle() {
  const listeners = new Set<(msg: RemoteDesktopViewerInbound) => void>()
  const sent: RemoteDesktopViewerToHostControl[] = []
  let closed = false
  const handle: RemoteDesktopBinaryViewerHandle = {
    send(msg) {
      sent.push(msg)
    },
    onMessage(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    close() {
      closed = true
    },
  }
  return {
    handle,
    sent,
    isClosed: () => closed,
    emit(msg: RemoteDesktopViewerInbound) {
      for (const listener of [...listeners]) listener(msg)
    },
  }
}

function jpeg(displayIndex: number) {
  return {
    kind: 'jpeg' as const,
    displayIndex,
    seq: 1,
    width: 800,
    height: 600,
    cursorIncluded: true,
    hardwareEncoded: false,
    timestampUs: 1000,
    payload: new Uint8Array([1]),
  }
}

async function paint(
  fake: ReturnType<typeof createFakeBinaryHandle>,
  displayIndex = 0,
  timestampUs = 1000,
  seq = 1,
) {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 800, height: 600, close() {} }))
  fake.emit({ type: 'video', packet: { ...jpeg(displayIndex), timestampUs, seq } })
  await flushMicrotasks()
}

const noopCanvasSink: RemoteDesktopCanvasSink = {
  drawFrame: () => true,
  resizeCanvas: () => {},
}

describe('remote-desktop-sessions keep-alive lifecycle', () => {
  let fakeNow = 1_700_000_000_000

  beforeEach(() => {
    vi.useFakeTimers()
    fakeNow = 1_700_000_000_000
  })

  afterEach(() => {
    resetRemoteDesktopSessionsForTest()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  function readyForQuality(viewer: ReturnType<typeof createFakeBinaryHandle>) {
    viewer.emit({
      type: 'control',
      message: {
        type: 'session.ready',
        viewerId: 'viewer',
        mode: 'control',
        displays: [],
        codec: 'jpeg',
        activeDisplayIndex: 0,
        width: 300,
        height: 150,
        hardware: false,
      },
    })
    viewer.emit({ type: 'phase', phase: 'live', routeKind: 'p2p', viewerId: 'viewer' })
  }

  it.each(['binary', 'RPC'])(
    'omits unchosen quality and sends the first Auto on %s',
    async (path) => {
      const viewer = createFakeBinaryHandle()
      const open = vi.fn<RemoteDesktopTransportAdapter['openBinaryViewer']>(() =>
        path === 'binary' ? viewer.handle : null,
      )
      const request = vi.fn().mockResolvedValue({
        viewerId: 'viewer',
        mode: 'control',
        displays: [],
        codec: 'jpeg',
        activeDisplayIndex: 0,
        width: 300,
        height: 150,
        activeController: null,
      })
      resetRemoteDesktopSessionsForTest({
        openBinaryViewer: open,
        request,
        subscribe: () => () => {},
      })
      attachRemoteDesktopViewer('studio', 'Studio', noopCanvasSink)
      await flushMicrotasks()
      if (path === 'binary') readyForQuality(viewer)
      const opens =
        path === 'binary'
          ? open.mock.calls.map(([, p]) => p)
          : request.mock.calls.filter(([, m]) => m === 'remoteDesktop.open').map(([, , p]) => p)
      expect(opens).toHaveLength(1)
      expect(opens[0]).not.toHaveProperty('quality')
      const changes = () =>
        path === 'binary'
          ? viewer.sent.filter((m) => m.type === 'session.setQuality')
          : request.mock.calls
              .filter(([, m]) => m === 'remoteDesktop.setQuality')
              .map(([, , p]) => p)
      expect(changes()).toEqual([])
      await changeRemoteDesktopQuality('studio', 'auto')
      await changeRemoteDesktopQuality('studio', 'auto')
      expect(changes()).toMatchObject([{ quality: 'auto' }])
      detachRemoteDesktopViewer('studio')
      await changeRemoteDesktopQuality('studio', 'crisp')
      expect(changes()).toHaveLength(1)
    },
  )

  it('keeps web quality with the viewing identity and actual host across restarts', async () => {
    const { useAccountStore } = await import('@renderer/stores/account')
    const account = useAccountStore.getState().status
    const home = useWebHostStore.getState().host
    const data = new Map<string, string>()
    const setItem = vi.fn((key: string, value: string) => data.set(key, value))
    vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem })
    vi.stubGlobal('window', { kettu: { client: 'web', hosted: true } })
    const login = (id: string) =>
      useAccountStore.setState({
        status: { state: 'signed-in', account: { id } } as NonNullable<typeof account>,
      })
    const connect = (id: string, device = 'browser') => {
      useWebHostStore.setState({
        host: {
          id,
          name: 'Studio',
          platform: null,
          version: null,
          address: null,
          connection: { state: 'online', peer: true },
          lastOnlineAt: null,
          device: { id: device, name: 'Here' },
        },
      })
      const viewer = createFakeBinaryHandle()
      const open = vi.fn<RemoteDesktopTransportAdapter['openBinaryViewer']>(() => viewer.handle)
      resetRemoteDesktopSessionsForTest({
        openBinaryViewer: open,
        request: vi.fn().mockResolvedValue(makeStatus()),
      })
      attachRemoteDesktopViewer(null, 'Studio', noopCanvasSink)
      readyForQuality(viewer)
      expect(open).toHaveBeenCalledOnce()
      return open.mock.calls[0]![1]
    }
    try {
      login('first')
      expect(connect('a')).not.toHaveProperty('quality')
      await changeRemoteDesktopQuality(null, 'crisp')
      await changeRemoteDesktopQuality(null, 'auto')
      await changeRemoteDesktopQuality(null, 'auto')
      expect(setItem).toHaveBeenCalledTimes(2)
      expect(connect('b')).not.toHaveProperty('quality')
      expect(connect('a')).toMatchObject({ quality: 'auto' })
      expect(connect('a', 'other browser')).not.toHaveProperty('quality')
      login('second')
      expect(connect('a')).not.toHaveProperty('quality')
      await changeRemoteDesktopQuality(null, 'native')
      login('first')
      expect(connect('a')).toMatchObject({ quality: 'auto' })
      for (const k of data.keys()) data.set(k, JSON.stringify('broken'))
      expect(connect('a')).not.toHaveProperty('quality')
      expect(connect('')).not.toHaveProperty('quality')
      await changeRemoteDesktopQuality(null, 'smooth')
      expect(setItem).toHaveBeenCalledTimes(3)
    } finally {
      useWebHostStore.setState({ host: home })
      useAccountStore.setState({ status: account })
    }
  })

  it('does not carry a web choice to another identity on RPC fallback', async () => {
    const { useAccountStore } = await import('@renderer/stores/account')
    const account = useAccountStore.getState().status
    const viewer = createFakeBinaryHandle()
    const request = vi.fn().mockResolvedValue(makeStatus())
    vi.stubGlobal('window', { kettu: { client: 'web', hosted: true } })
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify('crisp'), setItem: vi.fn() })
    try {
      useAccountStore.setState({
        status: { state: 'signed-in', account: { id: 'first' } } as NonNullable<typeof account>,
      })
      resetRemoteDesktopSessionsForTest({
        openBinaryViewer: () => viewer.handle,
        subscribe: () => () => {},
        request,
      })
      attachRemoteDesktopViewer('studio', 'Studio', noopCanvasSink)
      expect(useRemoteDesktopSessionsStore.getState().byKey.studio?.quality).toBe('crisp')
      useAccountStore.setState({ status: null })
      viewer.emit({ type: 'fallback-rpc', routeKind: 'direct' })
      const open = request.mock.calls.find(([, m]) => m === 'remoteDesktop.open')
      expect(open).toBeDefined()
      expect(open![2]).not.toHaveProperty('quality')
    } finally {
      useAccountStore.setState({ status: account })
    }
  })

  it('preserves the last manual RPC quality across late replies, expiry and a new route', async () => {
    let choice: RemoteDesktopQuality | null = null
    const preference = vi.fn(async (_id: string, value: RemoteDesktopQuality | null) => {
      if (value) choice = value
      return choice
    })
    vi.stubGlobal('window', {
      kettu: { client: 'desktop', remoteDesktop: { qualityPreference: preference } },
    })
    const late = Promise.withResolvers<unknown>()
    const request = vi.fn().mockImplementation(async (_host, method, params) => {
      if (method === 'remoteDesktop.open')
        return {
          viewerId: 'v',
          mode: 'control',
          codec: 'jpeg',
          width: 100,
          height: 100,
          displays: [],
          activeDisplayIndex: 0,
        }
      if (method === 'remoteDesktop.setQuality' && params.quality === 'crisp') return late.promise
      return {}
    })
    const viewer = createFakeBinaryHandle()
    const open = vi.fn<RemoteDesktopTransportAdapter['openBinaryViewer']>(() => viewer.handle)
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: open,
      request,
      subscribe: () => () => {},
    })
    attachRemoteDesktopViewer('a', 'Studio', noopCanvasSink)
    await flushMicrotasks()
    viewer.emit({ type: 'fallback-rpc', routeKind: 'direct' })
    await flushMicrotasks()
    const first = changeRemoteDesktopQuality('a', 'crisp')
    await changeRemoteDesktopQuality('a', 'auto')
    late.resolve({ quality: 'crisp' })
    await first
    expect(useRemoteDesktopSessionsStore.getState().byKey.a?.quality).toBe('auto')
    detachRemoteDesktopViewer('a')
    vi.advanceTimersByTime(300001)
    attachRemoteDesktopViewer('a', 'Renamed', noopCanvasSink)
    await flushMicrotasks()
    expect(open.mock.calls.map(([, args]) => args?.quality)).toEqual([undefined, 'auto'])
    viewer.emit({ type: 'fallback-rpc', routeKind: 'p2p' })
    await flushMicrotasks()
    const methods = request.mock.calls.map(([, m]) => m)
    expect(methods.filter((m) => m === 'remoteDesktop.setQuality')).toHaveLength(2)
    expect(methods).not.toContain('remoteDesktop.takeOver')
    expect(methods).not.toContain('remoteDesktop.setMode')
    expect(
      request.mock.calls.filter(([, m]) => m === 'remoteDesktop.open').at(-1)?.[2],
    ).toMatchObject({ quality: 'auto' })
    expect(preference.mock.calls.flatMap(([, v]) => (v ? [v] : []))).toEqual(['crisp', 'auto'])
  })

  it('drops a stale desktop preference read without opening a second viewer', async () => {
    const stale = Promise.withResolvers<string | null>()
    const preference = vi
      .fn()
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce('native')
      .mockRejectedValueOnce(new Error('no local state'))
    vi.stubGlobal('window', {
      kettu: { client: 'desktop', remoteDesktop: { qualityPreference: preference } },
    })
    const viewer = createFakeBinaryHandle()
    const open = vi.fn<RemoteDesktopTransportAdapter['openBinaryViewer']>(() => viewer.handle)
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: open,
      request: vi.fn().mockResolvedValue(makeStatus()),
    })
    attachRemoteDesktopViewer('a', 'Studio', noopCanvasSink)
    disconnectRemoteDesktopSession('a', 'user')
    attachRemoteDesktopViewer('a', 'Studio', noopCanvasSink)
    await flushMicrotasks()
    stale.resolve('crisp')
    await flushMicrotasks()
    expect(open).toHaveBeenCalledExactlyOnceWith(
      'a',
      expect.objectContaining({ quality: 'native' }),
    )
    attachRemoteDesktopViewer('b', 'Studio', noopCanvasSink)
    await flushMicrotasks()
    expect(open).toHaveBeenCalledTimes(2)
    expect(open.mock.calls[1]![1]).not.toHaveProperty('quality')
  })

  it.each([false, true])('output mute follows the negotiated viewer connection (web %s)', (web) => {
    const fake = createFakeBinaryHandle()
    fake.handle.listen = vi.fn()
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => fake.handle,
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => fakeNow,
      monotonicMs: () => fakeNow,
    })
    vi.stubGlobal('localStorage', { getItem: () => '1' })
    const audio = new ViewerSound('muted', () => ({ push: vi.fn(), close: vi.fn() }), web)
    attachRemoteDesktopViewer('muted', 'Studio', { ...noopCanvasSink, audio })
    readyForQuality(fake)
    audio.available(true)
    audio.mute(true)
    expect(fake.sent).not.toContainEqual({ type: 'audio.mute', on: true })
    fake.emit({
      type: 'control',
      message: {
        type: 'session.ready',
        viewerId: 'viewer',
        mode: 'control',
        displays: [],
        activeDisplayIndex: 0,
        width: 300,
        height: 150,
        hardware: false,
        codec: 'jpeg',
        capabilities: ['audio.listen', 'audio.mute'],
      },
    })
    audio.control(true)
    audio.mute(true)
    expect(fake.sent).not.toContainEqual({ type: 'audio.mute', on: true })
    fake.emit({
      type: 'control',
      message: { type: 'audio.mute.state', state: 'off', requested: false },
    })
    expect(fake.sent.filter((m) => m.type === 'audio.mute')).toEqual([
      { type: 'audio.mute', on: true },
    ])
    const message = { type: 'audio.mute.state', state: 'on', requested: true } as const
    fake.emit({ type: 'control', message })
    expect(audio.snapshot().mute).toEqual(message)
    fake.emit({ type: 'control', message: { ...message, state: 'bogus' } as never })
    expect(audio.snapshot().mute).toEqual(message)
    audio.mute(false)
    expect(fake.sent.at(-1)).toEqual({ type: 'audio.mute', on: false })
    detachRemoteDesktopViewer('muted')
    expect(audio.snapshot().mute).toBeUndefined()
  })
  it('pauses just the picture on a hidden connection, move and listening retry', () => {
    const fake = createFakeBinaryHandle()
    const listen = vi.fn()
    fake.handle.listen = listen
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => fake.handle,
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => fakeNow,
      monotonicMs: () => fakeNow,
    })
    vi.stubGlobal('localStorage', { getItem: () => '1' })
    const player = { close: vi.fn(), push: vi.fn() }
    const audio = new ViewerSound('hidden', () => player)
    attachRemoteDesktopViewer('hidden', 'Studio', { ...noopCanvasSink, audio })
    setRemoteDesktopDocumentHidden('hidden', true)
    fake.emit({ type: 'phase', phase: 'live', routeKind: 'p2p' })
    audio.available(true)
    expect(fake.sent).toContainEqual({ type: 'video.pause', paused: true })
    expect(listen).toHaveBeenCalledExactlyOnceWith(true, expect.any(Number))
    fake.sent.length = 0
    fake.emit({ type: 'phase', phase: 'live', routeKind: 'direct' })
    expect(fake.sent).toContainEqual({ type: 'video.pause', paused: true })
    setRemoteDesktopDocumentHidden('hidden', false)
    setRemoteDesktopDocumentHidden('hidden', true)
    expect(player.close).not.toHaveBeenCalled()
    fake.emit({ type: 'audio-error', code: 'audio_failed' })
    vi.advanceTimersByTime(1000)
    expect(listen.mock.calls.map(([on]) => on)).toEqual([true, false, true])
    expect(audio.snapshot().on).toBe(true)
    detachRemoteDesktopViewer('hidden')
    expect(player.close).toHaveBeenCalledTimes(2)
    expect(listen).toHaveBeenLastCalledWith(false)
  })

  it('keeps sound out of preconnected and thumbnail viewers, including a replaced sink', () => {
    const fake = createFakeBinaryHandle()
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => fake.handle,
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => fakeNow,
      monotonicMs: () => fakeNow,
    })
    const audio = { attach: vi.fn(), receive: vi.fn() }
    const full = { ...noopCanvasSink, audio }
    const failure = { type: 'audio-error', code: 'audio_denied' } as const
    attachRemoteDesktopViewer('host-a', 'Studio PC', noopCanvasSink)
    fake.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
    fake.emit(failure)
    expect(audio.receive).not.toHaveBeenCalled()
    attachRemoteDesktopViewer('host-a', 'Studio PC', full)
    expect(audio.attach).toHaveBeenLastCalledWith(fake.handle)
    fake.emit(failure)
    expect(audio.receive).toHaveBeenCalledWith(failure)
    attachRemoteDesktopViewer('host-a', 'Studio PC', noopCanvasSink)
    expect(audio.attach).toHaveBeenLastCalledWith(null)
    fake.emit(failure)
    expect(audio.receive).toHaveBeenCalledTimes(1)
  })

  it('suspends with video.pause on detach, keeps thumbnail, and resumes without reconnecting', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi
        .fn()
        .mockResolvedValue({ width: 1920, height: 1080, close: vi.fn() } as unknown as ImageBitmap),
    )
    const opens: ReturnType<typeof createFakeBinaryHandle>[] = []
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => {
        const fake = createFakeBinaryHandle()
        opens.push(fake)
        return fake.handle
      },
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => fakeNow,
      monotonicMs: () => fakeNow,
      idleSuspendMs: 5 * 60_000,
    })

    attachRemoteDesktopViewer('host-a', 'Amigoer', noopCanvasSink)
    expect(opens).toHaveLength(1)
    const conn = opens[0]!

    conn.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
    conn.emit({
      type: 'control',
      message: {
        type: 'session.ready',
        viewerId: 'v-1',
        mode: 'control',
        codec: 'h264',
        hardware: true,
        width: 1920,
        height: 1080,
        displays: [],
        activeDisplayIndex: 0,
      },
    })
    conn.emit({
      type: 'video',
      packet: {
        kind: 'jpeg',
        displayIndex: 0,
        cursorIncluded: true,
        hardwareEncoded: false,
        seq: 1,
        timestampUs: 16_667,
        width: 1920,
        height: 1080,
        payload: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
      },
    })
    await flushMicrotasks()

    const key = remoteDesktopSessionKey('host-a')
    expect(useRemoteDesktopSessionsStore.getState().byKey[key]?.phase).toBe('live')
    expect(getReenterableRemoteDesktopSession()?.hostId).toBe('host-a')

    // Detach (clicking `< Remote Desktop` or switching to a chat session) pauses video and keeps channel warm.
    detachRemoteDesktopViewer('host-a', 'data:image/jpeg;base64,THUMB')
    expect(conn.isClosed()).toBe(false)
    expect(conn.sent).toContainEqual({ type: 'video.pause', paused: true })

    const paused = useRemoteDesktopSessionsStore.getState().byKey[key]!
    expect(paused.phase).toBe('paused')
    expect(paused.attached).toBe(false)
    expect(paused.lastFrameDataUrl).toBe('data:image/jpeg;base64,THUMB')
    expect(paused.pauseExpiresAt).toBe(fakeNow + 5 * 60_000)
    expect(getReenterableRemoteDesktopSession()?.phase).toBe('paused')

    // Re-attaching within the 5-minute keep-alive window resumes immediately without a second connection.
    fakeNow += 2 * 60_000
    vi.advanceTimersByTime(2 * 60_000)
    expect(conn.isClosed()).toBe(false)

    conn.sent.length = 0
    attachRemoteDesktopViewer('host-a', 'Amigoer', noopCanvasSink)
    expect(opens).toHaveLength(1)
    expect(conn.sent).toContainEqual({ type: 'video.pause', paused: false })
    expect(conn.sent).toContainEqual({ type: 'video.requestKeyframe' })

    const resumed = useRemoteDesktopSessionsStore.getState().byKey[key]!
    expect(resumed.phase).toBe('live')
    expect(resumed.attached).toBe(true)
    expect(resumed.pausedAt).toBeNull()
    expect(resumed.pauseExpiresAt).toBeNull()

    expect(resumed.hasFirstFrame).toBe(false)
    await paint(conn)
    expect(useRemoteDesktopSessionsStore.getState().byKey[key]?.hasFirstFrame).toBe(true)
    // Prior idle timer must be cleared upon resume.
    fakeNow += 10 * 60_000
    vi.advanceTimersByTime(10 * 60_000)
    expect(conn.isClosed()).toBe(false)
    expect(useRemoteDesktopSessionsStore.getState().byKey[key]?.phase).toBe('live')
  })

  it('drops the no-display notice only once the host has a display again (#7940)', () => {
    const fake = createFakeBinaryHandle()
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => fake.handle,
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => fakeNow,
      monotonicMs: () => fakeNow,
    })
    attachRemoteDesktopViewer('host-a', 'Studio PC', noopCanvasSink)
    fake.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
    const noticeCode = () =>
      useRemoteDesktopSessionsStore.getState().byKey[remoteDesktopSessionKey('host-a')]?.notice
        ?.code
    const changeDisplays = (count: number): void =>
      fake.emit({
        type: 'control',
        message: {
          type: 'displays.changed',
          displays: Array.from({ length: count }, (_, index) => ({
            id: index + 1,
            index,
            name: `Display ${index + 1}`,
            width: 1920,
            height: 1080,
            scaleFactor: 1,
            primary: index === 0,
          })),
          activeDisplayIndex: 0,
        },
      })

    fake.emit({
      type: 'control',
      message: { type: 'notice', code: 'no_active_display', message: 'No active display' },
    })
    changeDisplays(0)
    expect(noticeCode()).toBe('no_active_display')
    changeDisplays(1)
    expect(noticeCode()).toBeUndefined()

    fake.emit({
      type: 'control',
      message: { type: 'notice', code: 'uipi_blocked', message: 'Blocked' },
    })
    changeDisplays(1)
    expect(noticeCode()).toBe('uipi_blocked')
  })

  it('keeps the display-asleep notice until a picture from after it is drawn (#9249)', async () => {
    const decodes: Deferred<ImageBitmap>[] = []
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => {
        const deferred = createDeferred<ImageBitmap>()
        decodes.push(deferred)
        return deferred.promise
      }),
    )
    const opens: ReturnType<typeof createFakeBinaryHandle>[] = []
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => {
        const fake = createFakeBinaryHandle()
        opens.push(fake)
        return fake.handle
      },
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => false,
      now: () => fakeNow,
      monotonicMs: () => fakeNow,
    })
    const start = fakeNow
    const noticeCode = () =>
      useRemoteDesktopSessionsStore.getState().byKey[remoteDesktopSessionKey('host-a')]?.notice
        ?.code
    const notify = (code: 'display_asleep' | 'no_active_display'): void =>
      opens.at(-1)!.emit({ type: 'control', message: { type: 'notice', code, message: code } })
    let seq = 0
    /** Delivers a picture now, captured `capturedMs` after the start on the host's own clock. */
    const deliver = (capturedMs: number): void =>
      opens.at(-1)!.emit({
        type: 'video',
        packet: {
          kind: 'jpeg',
          displayIndex: 0,
          cursorIncluded: true,
          hardwareEncoded: false,
          seq: ++seq,
          timestampUs: 50_000_000 + capturedMs * 1000,
          width: 1280,
          height: 720,
          payload: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
        },
      })
    const draw = async (): Promise<void> => {
      decodes
        .shift()!
        .resolve({ width: 1280, height: 720, close: vi.fn() } as unknown as ImageBitmap)
      await flushMicrotasks()
    }

    attachRemoteDesktopViewer('host-a', 'Mac', noopCanvasSink)
    opens[0]!.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
    deliver(0)
    await draw()

    // One picture is still decoding when the notice comes, and an older one arrives after it.
    fakeNow = start + 100
    deliver(100)
    fakeNow = start + 500
    notify('display_asleep')
    await draw()
    expect(noticeCode()).toBe('display_asleep')
    deliver(200)
    await draw()
    expect(noticeCode()).toBe('display_asleep')

    // A repeated notice counts from its own time; the picture of the woken display ends it.
    fakeNow = start + 5_000
    notify('display_asleep')
    deliver(4_900)
    await draw()
    expect(noticeCode()).toBe('display_asleep')
    fakeNow = start + 6_000
    deliver(6_000)
    expect(noticeCode()).toBe('display_asleep')
    await draw()
    expect(noticeCode()).toBeUndefined()

    // The later of the two display notices holds, each with its own way to end.
    notify('display_asleep')
    notify('no_active_display')
    fakeNow = start + 7_000
    deliver(7_000)
    await draw()
    expect(noticeCode()).toBe('no_active_display')
    notify('display_asleep')
    fakeNow = start + 8_000
    deliver(8_000)
    await draw()
    expect(noticeCode()).toBeUndefined()

    // Capture that starts its clock anew, as for another display, still ends it.
    notify('display_asleep')
    fakeNow = start + 9_000
    deliver(-40_000)
    await draw()
    expect(noticeCode()).toBeUndefined()

    // A new connection starts without the notice.
    notify('display_asleep')
    reconnectRemoteDesktopSession('host-a', 'Mac')
    expect(noticeCode()).toBeUndefined()
  })

  it.each(['binary', 'rpc'] as const)(
    'ends a restriction notice over the %s path and leaves other notices alone (#7827)',
    async (path) => {
      const fake = createFakeBinaryHandle()
      let emitRpc: ((event: RemoteDesktopEvent) => void) | null = null
      resetRemoteDesktopSessionsForTest({
        openBinaryViewer: () => (path === 'binary' ? fake.handle : null),
        request: vi.fn().mockResolvedValue({
          viewerId: 'v-1',
          mode: 'control',
          displays: [],
          activeDisplayIndex: 0,
          codec: 'h264',
          hardwareEncoder: true,
          width: 1920,
          height: 1080,
          activeController: null,
        }),
        subscribe: (_hostId, listener) => {
          emitRpc = listener
          return () => {}
        },
        supportsWebCodecs: () => true,
        now: () => fakeNow,
        monotonicMs: () => fakeNow,
      })
      attachRemoteDesktopViewer('host-a', 'Studio PC', noopCanvasSink)
      await flushMicrotasks()
      if (path === 'binary') fake.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })

      const session = () =>
        useRemoteDesktopSessionsStore.getState().byKey[remoteDesktopSessionKey('host-a')]!
      const after = (code: string, viewerId = 'v-1') => {
        const notice = { code: code as RemoteDesktopNoticeCode, message: '' }
        if (path === 'binary')
          fake.emit({ type: 'control', message: { type: 'notice', ...notice } })
        else emitRpc!({ type: 'remoteDesktop.notice', viewerId, ...notice })
        return session().notice?.code
      }

      expect(after('uipi_blocked')).toBe('uipi_blocked')
      if (path === 'rpc') expect(after('uipi_cleared', 'v-other')).toBe('uipi_blocked')
      expect(after('uipi_cleared')).toBeUndefined()
      expect(after('uipi_cleared')).toBeUndefined()
      expect(after('uipi_blocked')).toBe('uipi_blocked')

      expect(after('permission_lost')).toBe('permission_lost')
      expect(after('uipi_cleared')).toBe('permission_lost')
      expect(after('screen_saver_cleared')).toBe('permission_lost')
      // A newer plugin or host can send a code this version does not know.
      expect(after('something_new')).toBe('permission_lost')

      for (const code of [
        'screen_saver_view_only',
        'screen_saver_protected',
        'screen_saver_active',
      ]) {
        expect(after(code)).toBe(code)
        expect(after('uipi_cleared')).toBe(code)
        expect(after('screen_saver_cleared')).toBeUndefined()
      }
      expect(session().phase).toBe('live')
      expect(fake.isClosed()).toBe(false)
    },
  )

  it('keeps that the computer is locked apart from its other notices (#5790)', async () => {
    const fake = createFakeBinaryHandle()
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 1280, height: 720, close: vi.fn() })),
    )
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => fake.handle,
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => false,
      now: () => fakeNow,
      monotonicMs: () => fakeNow,
    })
    const session = () =>
      useRemoteDesktopSessionsStore.getState().byKey[remoteDesktopSessionKey('host-a')]!
    const notify = (code: RemoteDesktopNoticeCode): void =>
      fake.emit({ type: 'control', message: { type: 'notice', code, message: '' } })
    let seq = 0
    const picture = async (): Promise<void> => {
      fake.emit({
        type: 'video',
        packet: {
          kind: 'jpeg',
          displayIndex: 0,
          cursorIncluded: true,
          hardwareEncoded: false,
          seq: ++seq,
          timestampUs: fakeNow * 1000,
          width: 1280,
          height: 720,
          payload: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
        },
      })
      await flushMicrotasks()
    }
    attachRemoteDesktopViewer('host-a', 'Studio PC', noopCanvasSink)
    fake.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })

    notify('screen_locked')
    expect(session().locked).toBe('dark')
    // A picture sent before the lock still arrives.
    fakeNow += 500
    await picture()
    expect(session().locked).toBe('dark')
    // The display sleeps and wakes while the computer stays locked.
    notify('display_asleep')
    expect(session()).toMatchObject({ locked: 'dark', notice: { code: 'display_asleep' } })
    // One that comes later shows the lock screen itself, so it stays in view.
    fakeNow += 5_000
    await picture()
    expect(session()).toMatchObject({ locked: 'pictured', notice: null })
    notify('screen_unlocked')
    expect(session().locked).toBeNull()

    notify('screen_locked')
    reconnectRemoteDesktopSession('host-a', 'Studio PC')
    expect(session().locked).toBeNull()
  })

  it('auto-disconnects a suspended session after the 5-minute idle timeout expires', () => {
    const fake = createFakeBinaryHandle()
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => fake.handle,
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => fakeNow,
      monotonicMs: () => fakeNow,
      idleSuspendMs: 5 * 60_000,
    })

    attachRemoteDesktopViewer('host-b', 'Studio-Win11', noopCanvasSink)
    fake.emit({ type: 'phase', phase: 'live', routeKind: 'p2p' })
    detachRemoteDesktopViewer('host-b', null)

    expect(fake.isClosed()).toBe(false)
    fakeNow += 5 * 60_000
    vi.advanceTimersByTime(5 * 60_000)

    expect(fake.isClosed()).toBe(true)
    const snap = useRemoteDesktopSessionsStore.getState().byKey['host-b']!
    expect(snap.phase).toBe('closed')
    expect(snap.closedReason).toBe('idle_timeout')
    expect(getReenterableRemoteDesktopSession()).toBeNull()
    expect(snap.lastConnection?.closeReason).toBe('idle_timeout')
    expect(useRemoteDesktopSessionsStore.getState().recentActivity[0]?.closeReason).toBe(
      'idle_timeout',
    )
  })

  it('aborts half-open connections when detached before reaching live', () => {
    const fake = createFakeBinaryHandle()
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => fake.handle,
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => fakeNow,
      monotonicMs: () => fakeNow,
      idleSuspendMs: 5 * 60_000,
    })

    attachRemoteDesktopViewer('host-c', 'Office-MBP', noopCanvasSink)
    fake.emit({ type: 'phase', phase: 'p2p', routeKind: 'p2p' })
    detachRemoteDesktopViewer('host-c', null)

    expect(fake.isClosed()).toBe(true)
    expect(useRemoteDesktopSessionsStore.getState().byKey['host-c']?.phase).toBe('closed')
  })

  it('closes cleanly on explicit disconnect and window unload cleanup', () => {
    const handles: ReturnType<typeof createFakeBinaryHandle>[] = []
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => {
        const h = createFakeBinaryHandle()
        handles.push(h)
        return h.handle
      },
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => fakeNow,
      monotonicMs: () => fakeNow,
      idleSuspendMs: 5 * 60_000,
    })

    attachRemoteDesktopViewer('host-1', 'Mac-1', noopCanvasSink)
    handles[0]!.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
    detachRemoteDesktopViewer('host-1', null)

    attachRemoteDesktopViewer('host-2', 'Mac-2', noopCanvasSink)
    handles[1]!.emit({ type: 'phase', phase: 'live', routeKind: 'p2p' })

    disconnectRemoteDesktopSession('host-1', 'user')
    expect(handles[0]!.isClosed()).toBe(true)
    expect(handles[1]!.isClosed()).toBe(false)

    disconnectAllRemoteDesktopSessions()
    expect(handles[1]!.isClosed()).toBe(true)
  })

  it('supports initialMode=view, setRemoteDesktopMode switching, and seamless sink handoff via expectedSink (#5904)', async () => {
    const fake = createFakeBinaryHandle()
    const openParams: unknown[] = []
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: (_hostId, params) => {
        openParams.push(params)
        return fake.handle
      },
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => fakeNow,
      monotonicMs: () => fakeNow,
      idleSuspendMs: 5 * 60_000,
    })

    const sidePaneSink: RemoteDesktopCanvasSink = {
      drawFrame: vi.fn(() => true),
      resizeCanvas: vi.fn(),
    }
    const fullViewerSink: RemoteDesktopCanvasSink = {
      drawFrame: vi.fn(() => true),
      resizeCanvas: vi.fn(),
    }

    // 1. Embedded side pane attaches in read-only 'view' mode so it never blocks an active Agent.
    attachRemoteDesktopViewer('host-agent', 'Studio Mac', sidePaneSink, { initialMode: 'view' })
    expect(openParams[0]).toMatchObject({ mode: 'view' })
    fake.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
    fake.emit({
      type: 'control',
      message: {
        type: 'session.ready',
        viewerId: 'v-side',
        mode: 'view',
        codec: 'h264',
        hardware: true,
        width: 1920,
        height: 1080,
        displays: [],
        activeDisplayIndex: 0,
        activeController: {
          viewerId: 'v-agent',
          deviceId: 'local',
          deviceName: 'Office Mac',
          via: 'local',
          callerKind: 'agent',
          agentName: 'Claude Code',
        },
      },
    })

    // 2. Taking over sends session.takeOver because another controller (Agent) holds the mutex.
    await setRemoteDesktopMode('host-agent', 'control')
    expect(fake.sent).toContainEqual({ type: 'session.takeOver' })
    fake.emit({
      type: 'control',
      message: {
        type: 'mode.changed',
        viewerId: 'v-side',
        mode: 'control',
        activeController: {
          viewerId: 'v-side',
          deviceId: 'local',
          deviceName: 'This computer',
          via: 'local',
        },
      },
    })

    // 3. Handing back drops cleanly to 'view'.
    await setRemoteDesktopMode('host-agent', 'view')
    expect(fake.sent).toContainEqual({ type: 'session.setMode', mode: 'view' })

    // 4. Expanding to full viewer replaces sink; unmounting old side pane with expectedSink must NOT pause!
    const sentBeforeHandoff = fake.sent.length
    attachRemoteDesktopViewer('host-agent', 'Studio Mac', fullViewerSink)
    detachRemoteDesktopViewer('host-agent', null, sidePaneSink)
    const afterHandoff = useRemoteDesktopSessionsStore.getState().byKey['host-agent']
    expect(afterHandoff?.phase).toBe('live')
    expect(afterHandoff?.attached).toBe(true)
    expect(
      fake.sent.slice(sentBeforeHandoff).some((m) => m.type === 'video.pause' && m.paused === true),
    ).toBe(false)

    // Detaching the active full viewer sink pauses normally.
    detachRemoteDesktopViewer('host-agent', null, fullViewerSink)
    expect(useRemoteDesktopSessionsStore.getState().byKey['host-agent']?.phase).toBe('paused')
  })

  describe('opening the desktop after watching it', () => {
    function desktop() {
      const request = vi.fn().mockResolvedValue(makeStatus())
      const lanes: ReturnType<typeof createFakeBinaryHandle>[] = []
      const opens: RemoteDesktopBinaryViewerOpenParams[] = []
      resetRemoteDesktopSessionsForTest({
        openBinaryViewer: (_, params) => {
          opens.push(params!)
          const lane = createFakeBinaryHandle()
          lanes.push(lane)
          return lane.handle
        },
        request,
      })
      const lane = () => lanes.at(-1)!
      const ready = (mode: 'control' | 'view', busy = false) => {
        lane().emit({
          type: 'control',
          message: {
            type: 'session.ready',
            mode,
            viewerId: 'v',
            activeController: busy
              ? { viewerId: 'other', deviceId: 'd', deviceName: 'Other', via: 'direct' }
              : null,
            codec: 'jpeg',
            hardware: false,
            width: 800,
            height: 600,
            displays: [],
            activeDisplayIndex: 0,
          },
        })
        lane().emit({ type: 'phase', phase: 'live', routeKind: 'direct', viewerId: 'v' })
      }
      return {
        request,
        opens,
        lane,
        ready,
        panel: () => attachRemoteDesktopViewer('pc', 'PC', noopCanvasSink, { initialMode: 'view' }),
        page: () => attachRemoteDesktopViewer('pc', 'PC', noopCanvasSink),
        confirm: (mode: 'view' | 'control') =>
          lane().emit({
            type: 'control',
            message: { type: 'mode.changed', viewerId: 'v', mode, activeController: null },
          }),
        requests: () =>
          lane().sent.filter((m) => m.type === 'session.setMode' || m.type === 'session.takeOver'),
      }
    }

    it.each(['same', 'next turn', 'reconnect'])(
      'shares only a pending computer takeover on the same task and connection: %s',
      async (change) => {
        const t = desktop()
        t.panel()
        t.ready('view')
        const reply = createDeferred<void>()
        const command = vi
          .spyOn(hostApi, 'host')
          .mockResolvedValue(undefined)
          .mockReturnValueOnce(reply.promise)
        onTestFinished(() => command.mockRestore())
        let turn = 1
        const take = () =>
          takeOverComputer(
            'task',
            'pc',
            turn,
            'pane',
            () =>
              ({ turnStartedAt: turn, computer: { remoteHost: { hostId: 'pc' } } }) as SessionView,
          )
        const first = take()
        if (change === 'next turn') turn++
        if (change === 'reconnect') {
          reconnectRemoteDesktopSession('pc')
          t.ready('view')
        }
        const second = take()
        const count = change === 'same' ? 1 : 2
        expect(command).toHaveBeenCalledTimes(count)
        reply.resolve()
        await Promise.all([first, second])
        expect(t.requests()).toEqual([{ type: 'session.setMode', mode: 'control' }])
        t.confirm('view')
        await take()
        expect(command).toHaveBeenCalledTimes(count + 1)
      },
    )

    function takeovers() {
      const t = desktop()
      t.panel()
      t.ready('view', true)
      const replies: ReturnType<typeof createDeferred<void>>[] = []
      const command = vi.spyOn(hostApi, 'host').mockImplementation(() => {
        const reply = createDeferred<void>()
        replies.push(reply)
        return reply.promise
      })
      onTestFinished(() => command.mockRestore())
      const session = {
        turnStartedAt: 1,
        computer: { remoteHost: { hostId: 'pc' } },
      } as SessionView
      const click = (source: 'pane' | 'dock') =>
        takeOverComputer('task', 'pc', 1, source, () => session)
      return { ...t, click, replies }
    }

    it.each([
      { clicks: ['dock', 'pane'], asked: 2, replaces: true },
      { clicks: ['dock', 'pane', 'pane', 'dock'], asked: 2, replaces: true },
      { clicks: ['pane', 'pane'], asked: 1, replaces: true },
      { clicks: ['pane', 'dock'], asked: 1, replaces: true },
      { clicks: ['dock', 'dock'], asked: 1, replaces: false },
      { clicks: ['dock'], asked: 1, replaces: false },
    ] as const)(
      'replaces another viewer once when the pane is clicked: $clicks',
      async ({ clicks, asked, replaces }) => {
        const t = takeovers()
        const done = clicks.map(t.click)
        expect(t.replies).toHaveLength(asked)
        for (const reply of t.replies) reply.resolve()
        await Promise.all(done)
        await flushMicrotasks()
        expect(t.requests()).toEqual(replaces ? [{ type: 'session.takeOver' }] : [])
      },
    )

    it.each([false, true])(
      'drops a takeover answered after the computer was removed (paired again: %s)',
      async (again) => {
        const t = takeovers()
        const done = t.click('pane')
        pruneRemoteDesktopSessions([])
        if (again) {
          t.panel()
          t.ready('view', true)
        }
        const before = useRemoteDesktopSessionsStore.getState().byKey
        expect(Object.keys(before)).toEqual(again ? ['pc'] : [])
        t.replies[0]!.resolve()
        await done
        await flushMicrotasks()
        expect(useRemoteDesktopSessionsStore.getState().byKey).toEqual(before)
        expect(t.requests()).toEqual([])
      },
    )

    it.each(['pane', 'dock'] as const)(
      'asks again after the first takeover from the %s failed',
      async (source) => {
        const t = takeovers()
        const first = t.click(source)
        t.replies[0]!.reject(new Error('offline'))
        await expect(first).rejects.toThrow('offline')
        expect(t.requests()).toEqual([])
        const again = t.click('pane')
        expect(t.replies).toHaveLength(2)
        t.replies[1]!.resolve()
        await again
        expect(t.requests()).toEqual([{ type: 'session.takeOver' }])
      },
    )

    it('goes on with the takeover from the pane when the one from the dock fails', async () => {
      const t = takeovers()
      const dock = t.click('dock')
      const pane = t.click('pane')
      t.replies[0]!.reject(new Error('offline'))
      await expect(dock).rejects.toThrow('offline')
      t.replies[1]!.resolve()
      await pane
      expect(t.requests()).toEqual([{ type: 'session.takeOver' }])
    })

    it.each(['page', 'card', 'retry'])(
      'asks for control on a fresh %s after the pane closes',
      (via) => {
        const t = desktop()
        t.panel()
        t.ready('view')
        detachRemoteDesktopViewer('pc')
        disconnectRemoteDesktopSession('pc', 'idle_timeout')
        if (via === 'page') t.page()
        if (via === 'card') connectRemoteDesktopSession('pc', 'PC', { intent: 'page' })
        if (via === 'retry') reconnectRemoteDesktopSession('pc')
        expect(t.opens.map((p) => p.mode)).toEqual(['view', 'control'])
        expect(t.opens[1]).not.toHaveProperty('takeOver')
      },
    )

    it.each(['live', 'paused', 'connecting'])(
      'asks once on a %s pane handoff and hands control back',
      async (phase) => {
        const t = desktop()
        t.panel()
        if (phase !== 'connecting') t.ready('view')
        if (phase === 'paused') detachRemoteDesktopViewer('pc')
        t.page()
        if (phase === 'connecting') t.ready('view')
        t.page()
        await flushMicrotasks()
        const request = { type: 'session.setMode', mode: 'control' }
        expect(t.requests()).toEqual([request])
        t.confirm('control')
        t.panel()
        expect(t.requests()).toEqual([request, { type: 'session.setMode', mode: 'view' }])
        t.confirm('view')
        t.page()
        await flushMicrotasks()
        expect(t.requests().at(-1)).toEqual(request)
        expect(t.opens).toHaveLength(1)
      },
    )

    it('remembers only the viewer choice per computer even when the pane takes and returns control', async () => {
      const t = desktop()
      t.page()
      t.ready('control')
      await toggleRemoteDesktopReadOnly('pc')
      disconnectRemoteDesktopSession('pc')
      attachRemoteDesktopViewer('second', 'Another PC', noopCanvasSink)
      expect(t.opens.at(-1)?.mode).toBe('control')
      t.page()
      t.ready('view')
      t.panel()
      await setRemoteDesktopMode('pc', 'control')
      t.confirm('control')
      await setRemoteDesktopMode('pc', 'view')
      t.confirm('view')
      t.page()
      expect(t.requests().at(-1)).toMatchObject({ mode: 'view' })
      await toggleRemoteDesktopReadOnly('pc')
      disconnectRemoteDesktopSession('pc')
      t.page()
      expect(t.opens.map((p) => p.mode)).toEqual(['control', 'control', 'view', 'control'])
    })

    it.each(['owner', 'user'] as const)(
      'honors the latest %s choice when the screen window reloads',
      (watchOnly) => {
        const t = desktop()
        attachRemoteDesktopViewer('pc', 'PC', noopCanvasSink, {
          initialMode: 'control',
          handover: true,
          watchOnly,
        })
        expect(t.opens[0]?.mode).toBe('view')
      },
    )

    describe.each(['started busy', 'lost control'])('%s', (source) => {
      it.each(['free', 'busy', 'failed', 'automatic'] as const)(
        'rechecks a temporarily busy screen only on a new opening: %s',
        async (state) => {
          const t = desktop()
          t.page()
          if (source === 'started busy') t.ready('view', true)
          else {
            t.ready('control')
            t.lane().emit({
              type: 'control',
              message: {
                type: 'mode.changed',
                viewerId: 'v',
                mode: 'view',
                activeController: {
                  viewerId: 'other',
                  deviceId: 'd',
                  deviceName: 'Other',
                  via: 'direct',
                },
              },
            })
          }
          await flushMicrotasks()
          t.request.mockClear()
          if (state === 'automatic') {
            t.lane().emit({ type: 'closed', transportDropped: true })
            vi.advanceTimersByTime(1000)
            expect(t.opens.at(-1)?.mode).toBe('view')
            t.ready('view')
          } else {
            detachRemoteDesktopViewer('pc')
            t.confirm('view')
            await flushMicrotasks()
            expect(t.requests()).toEqual([])
            expect(t.request).not.toHaveBeenCalled()
            if (state === 'busy')
              t.request.mockResolvedValue(
                makeStatus({
                  activeController: {
                    viewerId: 'other',
                    deviceId: 'd',
                    deviceName: 'Other',
                    via: 'direct',
                  },
                }),
              )
            if (state === 'failed') t.request.mockRejectedValue(new Error('offline'))
            t.page()
            await flushMicrotasks()
            expect(t.request).toHaveBeenCalledTimes(1)
          }
          expect(t.requests()).toEqual(
            state === 'free' ? [{ type: 'session.setMode', mode: 'control' }] : [],
          )
        },
      )
    })

    it('never takes a busy screen from a pane or retries when the other controller leaves', async () => {
      const t = desktop()
      t.panel()
      t.ready('view', true)
      t.page()
      expect(t.requests()).toEqual([])
      expect(useRemoteDesktopSessionsStore.getState().byKey.pc?.activeController?.deviceName).toBe(
        'Other',
      )
      t.confirm('view')
      t.page()
      expect(t.requests()).toEqual([])
      disconnectRemoteDesktopSession('pc')
      t.page()
      t.ready('view', true)
      t.page()
      expect(t.opens[1]?.mode).toBe('control')
      await toggleRemoteDesktopReadOnly('pc')
      expect(t.requests()).toEqual([])
      await takeOverRemoteDesktopSession('pc')
      expect(t.requests()).toEqual([{ type: 'session.takeOver' }])
    })

    it('respects a read-only reply on automatic return, including later pane handoffs', () => {
      const t = desktop()
      t.page()
      t.ready('control')
      t.lane().emit({ type: 'closed', transportDropped: true })
      vi.advanceTimersByTime(1000)
      expect(t.opens[1]).toMatchObject({ mode: 'control', replaces: 'v' })
      t.ready('view')
      t.page()
      t.panel()
      t.page()
      expect(t.requests()).toEqual([])
      t.lane().emit({ type: 'closed', transportDropped: true })
      vi.advanceTimersByTime(2000)
      expect(t.opens[2]).toMatchObject({ mode: 'view', replaces: 'v' })
    })

    it('returns a late control grant to the pane and never reclaims an owner demotion', async () => {
      const t = desktop()
      t.panel()
      t.ready('view')
      t.page()
      await flushMicrotasks()
      t.panel()
      t.confirm('control')
      expect(t.requests().at(-1)).toEqual({ type: 'session.setMode', mode: 'view' })
      t.confirm('view')
      t.page()
      await flushMicrotasks()
      t.confirm('control')
      t.confirm('view')
      t.panel()
      t.page()
      await flushMicrotasks()
      expect(t.requests()).toHaveLength(3)
      reconnectRemoteDesktopSession('pc')
      expect(t.opens.at(-1)?.mode).toBe('view')
    })
  })

  describe.each(['view', 'control'] as const)('reconnecting a %s session (#8685)', (mode) => {
    const other = mode === 'view' ? 'control' : 'view'

    function openLiveSession() {
      const opens: ReturnType<typeof createFakeBinaryHandle>[] = []
      const modes: unknown[] = []
      resetRemoteDesktopSessionsForTest({
        openBinaryViewer: (_hostId, params) => {
          const fake = createFakeBinaryHandle()
          opens.push(fake)
          modes.push(params?.mode)
          return fake.handle
        },
        request: vi.fn().mockResolvedValue(makeStatus()),
        subscribe: () => () => {},
        supportsWebCodecs: () => true,
        now: () => fakeNow,
        monotonicMs: () => fakeNow,
        idleSuspendMs: 5 * 60_000,
      })
      // Open in the other mode and switch, so the mode in use differs from the one first asked for.
      attachRemoteDesktopViewer('host-mode', 'Mac', noopCanvasSink, { initialMode: other })
      opens[0]!.emit({ type: 'phase', phase: 'live', routeKind: 'p2p' })
      opens[0]!.emit({
        type: 'control',
        message: { type: 'mode.changed', viewerId: 'v-1', mode, activeController: null },
      })
      return { opens, modes }
    }

    const currentMode = () => useRemoteDesktopSessionsStore.getState().byKey['host-mode']?.mode

    it('keeps the mode on a manual reconnect', () => {
      const { opens, modes } = openLiveSession()
      opens[0]!.emit({ type: 'closed', reason: 'host_disconnected' })
      reconnectRemoteDesktopSession('host-mode', 'Mac')
      expect(modes).toEqual([other, mode])
      expect(currentMode()).toBe(mode)
    })

    it('keeps the mode on every automatic reconnect after a drop', () => {
      const { opens, modes } = openLiveSession()
      for (const routeKind of ['p2p', 'rd-relay', 'lan-direct'] as const) {
        opens.at(-1)!.emit({ type: 'closed', transportDropped: true, routeKind })
        vi.advanceTimersByTime(10_000)
      }
      expect(modes).toEqual([other, mode, mode, mode])
      expect(currentMode()).toBe(mode)
    })

    it('keeps the mode on every automatic reconnect after a P2P drop', () => {
      const { opens, modes } = openLiveSession()
      for (const [index, delay] of [1_500, 3_000, 6_000].entries()) {
        opens[index]!.emit({ type: 'closed', transportDropped: true, routeKind: 'p2p' })
        vi.advanceTimersByTime(delay)
      }
      expect(modes).toEqual([other, mode, mode, mode])
      expect(currentMode()).toBe(mode)
    })

    it('keeps the mode when a closed session is reopened by a remounted viewer', () => {
      const { opens, modes } = openLiveSession()
      detachRemoteDesktopViewer('host-mode', null)
      opens[0]!.emit({ type: 'closed', reason: 'host_disconnected' })
      attachRemoteDesktopViewer('host-mode', 'Mac', noopCanvasSink)
      expect(modes).toEqual([other, mode])
      expect(currentMode()).toBe(mode)
    })
  })

  describe('recent activity across reconnects (#9016, #9017)', () => {
    function openLiveSession(connectTimeoutMs?: number) {
      const opens: ReturnType<typeof createFakeBinaryHandle>[] = []
      const request = vi.fn().mockResolvedValue(makeStatus())
      resetRemoteDesktopSessionsForTest({
        openBinaryViewer: () => {
          const fake = createFakeBinaryHandle()
          opens.push(fake)
          return fake.handle
        },
        request,
        subscribe: () => () => {},
        supportsWebCodecs: () => true,
        now: () => fakeNow,
        monotonicMs: () => fakeNow,
        idleSuspendMs: 5 * 60_000,
        ...(connectTimeoutMs ? { connectTimeoutMs } : {}),
      })
      attachRemoteDesktopViewer('host-act', 'Mac', noopCanvasSink)
      goLive(opens[0]!)
      return { opens, request }
    }

    const goLive = (fake: ReturnType<typeof createFakeBinaryHandle>) =>
      fake.emit({ type: 'phase', phase: 'live', routeKind: 'p2p' })
    const drop = (fake: ReturnType<typeof createFakeBinaryHandle>) =>
      fake.emit({ type: 'closed', transportDropped: true, routeKind: 'p2p' })
    const activity = () => useRemoteDesktopSessionsStore.getState().recentActivity

    const lastConn = () =>
      useRemoteDesktopSessionsStore.getState().byKey['host-act']?.lastConnection ?? null

    it('keeps the original start across an automatic reconnect until disconnect', () => {
      const { opens } = openLiveSession()
      const startedAt = fakeNow
      fakeNow += 10_000
      drop(opens[0]!)
      vi.advanceTimersByTime(1_500)
      fakeNow += 1_500
      goLive(opens[1]!)
      expect(lastConn()).toBeNull()

      fakeNow += 5_000
      disconnectRemoteDesktopSession('host-act')
      expect(lastConn()).toMatchObject({ startedAt, endedAt: fakeNow })
    })

    it('keeps the original start when an automatic reconnect falls back to RPC', async () => {
      const { opens, request } = openLiveSession()
      const startedAt = fakeNow
      drop(opens[0]!)
      vi.advanceTimersByTime(1_500)
      fakeNow += 1_500
      request.mockResolvedValue({
        viewerId: 'v-rpc',
        mode: 'control',
        codec: 'h264',
        displays: [],
        activeDisplayIndex: 0,
        activeController: null,
        width: 0,
        height: 0,
      })
      opens[1]!.emit({ type: 'fallback-rpc', routeKind: 'lan-direct' })
      await vi.advanceTimersByTimeAsync(0)
      const session = useRemoteDesktopSessionsStore.getState().byKey['host-act']
      expect(session).toMatchObject({ phase: 'live', viewerId: 'v-rpc', connectedAt: startedAt })
      expect(lastConn()).toBeNull()
    })

    it('records the previous connection when the user reconnects a live session', () => {
      const { opens } = openLiveSession()
      const firstStart = fakeNow
      fakeNow += 10_000
      const endedAt = fakeNow
      reconnectRemoteDesktopSession('host-act', 'Mac')
      expect(lastConn()).toMatchObject({ startedAt: firstStart, endedAt })
      fakeNow += 2_000
      goLive(opens[1]!)
      expect(useRemoteDesktopSessionsStore.getState().byKey['host-act']?.connectedAt).toBe(fakeNow)
    })

    it.each(['error', 'timeout', 'rpc-error'] as const)(
      'records lastConnection when an automatic reconnect ends in %s',
      async (failure) => {
        const { opens, request } = openLiveSession(20_000)
        const startedAt = fakeNow
        drop(opens[0]!)
        vi.advanceTimersByTime(1_500)
        fakeNow += 3_000
        if (failure === 'error') {
          opens[1]!.emit({ type: 'error', error: { code: 'unavailable', message: 'Failed' } })
        } else if (failure === 'timeout') {
          vi.advanceTimersByTime(20_000)
        } else {
          request.mockRejectedValue(new Error('Failed'))
          opens[1]!.emit({ type: 'fallback-rpc', routeKind: 'lan-direct' })
          await vi.advanceTimersByTimeAsync(0)
        }
        // Transient failures retry on every route. A final refusal ends this same connection.
        expect(useRemoteDesktopSessionsStore.getState().byKey['host-act']?.phase).toBe(
          'reconnecting',
        )
        expect(lastConn()).toBeNull()
        vi.advanceTimersByTime(1_000)
        opens.at(-1)!.emit({ type: 'error', error: { code: 'forbidden', message: 'Refused' } })
        expect(useRemoteDesktopSessionsStore.getState().byKey['host-act']?.phase).toBe('error')
        expect(lastConn()).toMatchObject({ startedAt, endedAt: fakeNow })
      },
    )

    it('preserves the previous lastConnection when a reopened session is cancelled before live', () => {
      openLiveSession()
      fakeNow += 8_000
      disconnectRemoteDesktopSession('host-act')
      const before = lastConn()
      expect(before).not.toBeNull()
      attachRemoteDesktopViewer('host-act', 'Mac', noopCanvasSink)
      detachRemoteDesktopViewer('host-act')
      expect(lastConn()).toEqual(before)
    })

    it.each([
      ['user', '你断开了远程桌面。', 'You disconnected the remote desktop.'],
      [
        'host_disconnected',
        '那台电脑已断开远程桌面连接。',
        'The remote desktop session was disconnected from the host computer.',
      ],
      [
        'idle_timeout',
        '后台挂起超过 5 分钟无操作，已自动断开连接。',
        'Disconnected after 5 minutes of background inactivity.',
      ],
      [
        'disabled',
        '那台电脑已关闭远程桌面开关。',
        'Remote Desktop was turned off on the host computer.',
      ],
    ] as const)('identifies the disconnect source for %s', (origin, zh, en) => {
      const { opens } = openLiveSession()
      if (origin === 'user' || origin === 'idle_timeout') {
        disconnectRemoteDesktopSession('host-act', origin)
      } else {
        opens[0]!.emit({ type: 'closed', reason: origin })
      }
      const reason = useRemoteDesktopSessionsStore.getState().byKey['host-act']!.closedReason!
      expect(i18n.getFixedT('zh-CN', 'remoteDesktop')(`viewer.closed.${reason}`)).toBe(zh)
      expect(i18n.getFixedT('en', 'remoteDesktop')(`viewer.closed.${reason}`)).toBe(en)
      expect(activity()).toMatchObject([{ status: 'closed', closeReason: reason }])
    })

    it('continues one entry with its original start through an automatic reconnect', () => {
      const { opens } = openLiveSession()
      const startedAt = fakeNow
      const id = activity()[0]!.id
      fakeNow += 10_000
      drop(opens[0]!)
      vi.advanceTimersByTime(1_500)
      fakeNow += 1_500
      goLive(opens[1]!)
      expect(activity()).toMatchObject([{ id, status: 'live', startedAt, endedAt: null }])

      fakeNow += 5_000
      disconnectRemoteDesktopSession('host-act')
      expect(activity()).toMatchObject([{ id, status: 'closed', startedAt, endedAt: fakeNow }])
    })

    it('continues the entry when an automatic reconnect falls back to RPC', async () => {
      const { opens, request } = openLiveSession()
      const startedAt = fakeNow
      const id = activity()[0]!.id
      drop(opens[0]!)
      vi.advanceTimersByTime(1_500)
      fakeNow += 1_500
      request.mockResolvedValue({
        viewerId: 'v-rpc',
        mode: 'control',
        codec: 'h264',
        displays: [],
        activeDisplayIndex: 0,
        activeController: null,
        width: 0,
        height: 0,
      })
      opens[1]!.emit({ type: 'fallback-rpc', routeKind: 'lan-direct' })
      await vi.advanceTimersByTimeAsync(0)
      const session = useRemoteDesktopSessionsStore.getState().byKey['host-act']
      expect(session).toMatchObject({ phase: 'live', viewerId: 'v-rpc', connectedAt: startedAt })
      expect(activity()).toMatchObject([{ id, status: 'live', startedAt }])
    })

    it('closes the previous entry when the user reconnects a live session', () => {
      const { opens } = openLiveSession()
      const firstId = activity()[0]!.id
      fakeNow += 10_000
      const endedAt = fakeNow
      reconnectRemoteDesktopSession('host-act', 'Mac')
      expect(activity()).toMatchObject([{ id: firstId, status: 'closed', endedAt }])
      fakeNow += 2_000
      goLive(opens[1]!)
      expect(activity()).toMatchObject([
        { status: 'live', startedAt: fakeNow },
        { id: firstId, status: 'closed', endedAt },
      ])
    })

    it.each(['error', 'timeout', 'rpc-error'] as const)(
      'keeps the entry open while automatic reconnects end in %s, until the user stops them',
      async (failure) => {
        const { opens, request } = openLiveSession(20_000)
        const id = activity()[0]!.id
        drop(opens[0]!)
        vi.advanceTimersByTime(1_500)
        fakeNow += 3_000
        if (failure === 'error') {
          opens[1]!.emit({ type: 'error', error: { code: 'unavailable', message: 'Failed' } })
        } else if (failure === 'timeout') {
          vi.advanceTimersByTime(20_000)
        } else {
          request.mockRejectedValue(new Error('Failed'))
          opens[1]!.emit({ type: 'fallback-rpc', routeKind: 'lan-direct' })
          await vi.advanceTimersByTimeAsync(0)
        }
        const phase = () => useRemoteDesktopSessionsStore.getState().byKey['host-act']?.phase
        expect(phase()).toBe('reconnecting')
        expect(activity()).toMatchObject([{ id, status: 'live', endedAt: null }])
        disconnectRemoteDesktopSession('host-act')
        expect(phase()).toBe('closed')
        expect(activity()).toMatchObject([{ id, status: 'closed', endedAt: fakeNow }])
      },
    )

    it('closes the entry when an automatic reconnect is refused for good', () => {
      const { opens } = openLiveSession()
      const id = activity()[0]!.id
      drop(opens[0]!)
      vi.advanceTimersByTime(0)
      opens[1]!.emit({ type: 'error', error: { code: 'forbidden', message: 'Not allowed' } })
      expect(useRemoteDesktopSessionsStore.getState().byKey['host-act']).toMatchObject({
        phase: 'error',
        viewerError: { code: 'forbidden' },
      })
      expect(activity()).toMatchObject([{ id, status: 'closed', endedAt: fakeNow }])
    })

    it('starts the duration of a manual reconnect when it goes live', () => {
      const { opens } = openLiveSession()
      fakeNow += 10_000
      disconnectRemoteDesktopSession('host-act')
      fakeNow += 60_000
      reconnectRemoteDesktopSession('host-act', 'Mac')
      fakeNow += 2_000
      goLive(opens[1]!)
      const startedAt = fakeNow
      fakeNow += 5_000
      disconnectRemoteDesktopSession('host-act')
      expect(lastConn()).toMatchObject({ startedAt, endedAt: fakeNow })
      expect(activity()).toHaveLength(2)
      expect(activity()[0]).toMatchObject({ status: 'closed', startedAt, endedAt: fakeNow })
    })

    it('adds no entry when a reopened session is cancelled before it goes live', () => {
      openLiveSession()
      disconnectRemoteDesktopSession('host-act')
      const before = activity()
      attachRemoteDesktopViewer('host-act', 'Mac', noopCanvasSink)
      detachRemoteDesktopViewer('host-act')
      expect(activity()).toEqual(before)
    })
  })

  const cursorImage = {
    type: 'cursor.image' as const,
    id: '1234567890abcdef',
    width: 4,
    height: 4,
    hotX: 1,
    hotY: 2,
    png: 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAADUlEQVR4nGNgGAUgAAABCAABgukLHQAAAABJRU5ErkJggg==',
  }

  function cursorSession(mode: 'control' | 'view' = 'control', codecs = false) {
    const fake = createFakeBinaryHandle()
    const style = { cursor: '' }
    const open = vi.fn(() => fake.handle)
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: open,
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => codecs,
      now: () => fakeNow,
      monotonicMs: () => fakeNow,
      idleSuspendMs: 300_000,
    })
    vi.stubGlobal('createImageBitmap', async () => ({ width: 800, height: 600, close() {} }))
    const sink = { ...noopCanvasSink, canvas: { style } }
    attachRemoteDesktopViewer('pointer', 'Mac', sink, { initialMode: mode })
    fake.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
    const frame = (seq: number, cursorIncluded = false, displayIndex = 0) =>
      fake.emit({
        type: 'video',
        packet: {
          kind: 'jpeg',
          displayIndex,
          cursorIncluded,
          hardwareEncoded: false,
          seq,
          timestampUs: seq * 8333,
          width: 800,
          height: 600,
          payload: new Uint8Array([255, 216, 255, 217]),
        },
      })
    const control = (
      message: Extract<RemoteDesktopViewerInbound, { type: 'control' }>['message'],
    ) => fake.emit({ type: 'control', message })
    const ready = (capabilities: string[] = []) =>
      control({
        type: 'session.ready',
        viewerId: 'v',
        mode,
        codec: 'jpeg',
        hardware: false,
        width: 800,
        height: 600,
        displays: [],
        activeDisplayIndex: 0,
        capabilities,
      })
    ready(['cursor.image'])
    const state = {
      type: 'cursor.state' as const,
      x: 0.25,
      y: 0.75,
      visible: true,
      shape: 'pointingHand' as const,
    }
    const snapshot = () =>
      useRemoteDesktopSessionsStore.getState().byKey[remoteDesktopSessionKey('pointer')]!
    const inputs = () => fake.sent.flatMap((m) => (m.type === 'input' ? [m.event] : []))
    return { fake, control, ready, state, snapshot, open, style, frame, inputs }
  }

  const screen = (index: number, id = index) => ({
    id,
    index,
    name: String(id),
    width: 800,
    height: 600,
    scaleFactor: 1,
    primary: index === 0,
  })
  const screens = [screen(0), screen(1)]
  const click = { kind: 'mouseButton', button: 'left', action: 'down' } as const
  const enter = { kind: 'key', code: 'Enter', action: 'press' } as const
  async function paintedSession() {
    const t = cursorSession()
    t.frame(1)
    await flushMicrotasks()
    return t
  }

  it('requires a live draw for shortcuts after reattaching, replacing a canvas or switching screens', async () => {
    const t = await paintedSession()
    const drawFrame = vi.fn(() => false)
    const send = () =>
      sendRemoteDesktopShortcut('pointer', { code: 'KeyW', modifiers: ['meta'] }, 'mac')
    detachRemoteDesktopViewer('pointer', 'data:image/jpeg;base64,AA==')
    attachRemoteDesktopViewer('pointer', 'Mac', { ...noopCanvasSink, drawFrame })
    expect(t.snapshot().phase).toBe('live')
    send()
    expect(t.inputs()).toEqual([])
    t.frame(2)
    await flushMicrotasks()
    send()
    expect(t.inputs()).toEqual([])
    drawFrame.mockReturnValue(true)
    t.frame(3)
    await flushMicrotasks()
    send()
    expect(t.inputs()).toHaveLength(4)
    t.frame(4)
    attachRemoteDesktopViewer('pointer', 'Mac', { ...noopCanvasSink, drawFrame })
    await flushMicrotasks()
    send()
    expect(t.inputs()).toHaveLength(4)
    t.frame(5)
    await flushMicrotasks()
    send()
    expect(t.inputs()).toHaveLength(8)
    await selectRemoteDesktopDisplay('pointer', 1)
    t.control({ type: 'displays.changed', activeDisplayIndex: 1, displays: screens })
    send()
    expect(t.inputs()).toHaveLength(8)
    t.frame(6, false, 1)
    await flushMicrotasks()
    send()
    expect(t.inputs()).toHaveLength(12)
    t.control({ type: 'notice', code: 'permission_lost', message: '' })
    send()
    expect(t.inputs()).toHaveLength(12)
    disconnectRemoteDesktopSession('pointer')
  })

  it('sends each menu chord exactly once and rejects clicks on a locked picture', async () => {
    const t = await paintedSession()
    t.ready(['input.literal'])
    for (const sample of shortcutVectors.cases) {
      const os = sample.os === 'mac' ? 'mac' : 'windows'
      const key = sample.key as ShortcutKey
      sendRemoteDesktopShortcut('pointer', key, os)
      await flushMicrotasks()
      expect(t.inputs(), sample.nameEn).toEqual(
        sample.events.map((e) => (sample.literal ? { ...e, literal: true } : e)),
      )
      t.fake.sent.length = 0
    }
    t.control({ type: 'notice', code: 'screen_locked', afterSeq: 1, message: '' })
    t.frame(2)
    await flushMicrotasks()
    sendRemoteDesktopShortcut('pointer', { code: 'KeyW', modifiers: ['meta'] }, 'mac')
    expect(t.inputs()).toEqual([])
    disconnectRemoteDesktopSession('pointer')
  })

  it('sends a menu shortcut as a complete chord only on a live, controlled picture', async () => {
    const t = cursorSession()
    const send = () =>
      sendRemoteDesktopShortcut('pointer', { code: 'Tab', modifiers: ['alt', 'shift'] }, 'windows')
    send()
    expect(t.inputs()).toEqual([])
    t.frame(1)
    await flushMicrotasks()
    send()
    expect(t.inputs()).toEqual([
      { kind: 'key', code: 'AltLeft', action: 'down', modifiers: ['alt'] },
      { kind: 'key', code: 'ShiftLeft', action: 'down', modifiers: ['alt', 'shift'] },
      { kind: 'key', code: 'Tab', action: 'down', modifiers: ['alt', 'shift'] },
      { kind: 'key', code: 'Tab', action: 'up', modifiers: ['alt', 'shift'] },
      { kind: 'key', code: 'ShiftLeft', action: 'up', modifiers: ['alt'] },
      { kind: 'key', code: 'AltLeft', action: 'up', modifiers: [] },
    ])
    t.control({ type: 'mode.changed', viewerId: 'v', mode: 'view', activeController: null })
    send()
    expect(t.inputs()).toHaveLength(6)
    disconnectRemoteDesktopSession('pointer')
    send()
    expect(t.inputs()).toHaveLength(6)
  })

  it.each(['reconnect', 'blur', 'display', 'legacy lock', 'unlock', 'wake'])(
    'intercepts orphaned key repeats after %s until a fresh press',
    async (change) => {
      const t = await paintedSession()
      const key = { ...ctrl, ctrlKey: false, code: 'Backspace' }
      if (change === 'wake') t.control({ type: 'notice', code: 'display_asleep', message: '' })
      if (change === 'unlock') {
        t.control({ type: 'notice', code: 'screen_locked', afterSeq: 1, message: '' })
        t.frame(2)
        await flushMicrotasks()
      }
      sendRemoteDesktopKeyEvent('pointer', 'down', key)
      expect(t.inputs()).toMatchObject([{ action: 'down', code: key.code }])
      if (change === 'reconnect') {
        t.fake.emit({ type: 'closed', transportDropped: true, routeKind: 'p2p' })
        vi.advanceTimersByTime(1500)
        expect(t.open).toHaveBeenCalledTimes(2)
        t.fake.emit({ type: 'phase', phase: 'live', routeKind: 'p2p' })
        t.ready()
      }
      if (change === 'blur') releaseRemoteDesktopInputs('pointer')
      if (change === 'display') {
        await selectRemoteDesktopDisplay('pointer', 1)
        t.control({ type: 'displays.changed', activeDisplayIndex: 1, displays: screens })
      }
      if (change === 'legacy lock')
        t.control({ type: 'notice', code: 'screen_locked', message: '' })
      if (change === 'legacy lock' || change === 'unlock')
        t.control({ type: 'notice', code: 'screen_unlocked', message: '' })
      t.frame(3, false, change === 'display' ? 1 : 0)
      await flushMicrotasks()
      expect(t.snapshot()).toMatchObject({ hasFirstFrame: true, locked: null, notice: null })
      t.fake.sent.length = 0
      const repeat = { ...key, repeat: true }
      for (const ime of [{ isComposing: true }, { keyCode: 229 }])
        expect(sendRemoteDesktopKeyEvent('pointer', 'down', { ...repeat, ...ime })).toBe(false)
      for (let i = 0; i < 3; i++)
        expect(sendRemoteDesktopKeyEvent('pointer', 'down', repeat)).toBe(true)
      sendRemoteDesktopKeyEvent('pointer', 'up', key)
      expect(t.inputs()).toEqual([])
      sendRemoteDesktopKeyEvent('pointer', 'down', key)
      sendRemoteDesktopKeyEvent('pointer', 'down', repeat)
      sendRemoteDesktopKeyEvent('pointer', 'up', key)
      expect(t.inputs()).toMatchObject([{ action: 'down' }, { action: 'down' }, { action: 'up' }])
    },
  )

  it('sends privacy changes immediately while waiting for the new display', async () => {
    vi.stubGlobal('window', { kettu: { client: 'desktop' } })
    const t = await paintedSession()
    t.ready(['privacy.screen'])
    await selectRemoteDesktopDisplay('pointer', 1)
    t.control({ type: 'displays.changed', activeDisplayIndex: 1, displays: screens })
    expect(t.snapshot().hasFirstFrame).toBe(false)
    for (const on of [true, false]) {
      sendRemoteDesktopInput('pointer', click)
      expect(t.inputs()).toEqual([])
      toggleRemoteDesktopPrivacy('pointer')
      expect(t.fake.sent.at(-1)).toEqual({ type: 'session.setPrivacy', on })
      const state = on ? 'on' : 'off'
      t.control({ type: 'privacy.changed', state, removable: on })
      expect(t.snapshot().privacy).toMatchObject({ state, pending: null })
    }
    disconnectRemoteDesktopSession('pointer')
    expect(t.snapshot().phase).toBe('closed')
  })

  it.each(['jpeg', 'h264', 'failed draw'])(
    'requires a picture painted for this canvas after a same-display swap: %s',
    async (path) => {
      const t = cursorSession('control', true)
      await paint(t.fake)
      const delayed = createDeferred<ImageBitmap>()
      const decoded = vi.fn()
      let finish: () => void = () =>
        delayed.resolve({ width: 800, height: 600, close() {} } as ImageBitmap)
      if (path === 'h264') {
        vi.stubGlobal(
          'EncodedVideoChunk',
          class {
            timestamp: number
            constructor(init: EncodedVideoChunkInit) {
              this.timestamp = init.timestamp
            }
          },
        )
        vi.stubGlobal(
          'VideoDecoder',
          class {
            state = 'configured'
            decodeQueueSize = 0
            constructor(callbacks: VideoDecoderInit) {
              finish = () =>
                callbacks.output({
                  timestamp: decoded.mock.calls.shift()![0].timestamp,
                  displayWidth: 800,
                  displayHeight: 600,
                  close() {},
                } as VideoFrame)
            }
            configure() {}
            decode = decoded
            close() {}
          },
        )
        t.fake.emit({ type: 'video', packet: { ...jpeg(0), kind: 'config' } })
        t.fake.emit({ type: 'video', packet: { ...jpeg(0), kind: 'key', timestampUs: 2000 } })
        expect(decoded).toHaveBeenCalledOnce()
      } else if (path === 'jpeg') {
        vi.stubGlobal('createImageBitmap', () => delayed.promise)
        t.frame(2)
      }
      const drawFrame = vi.fn(() => path !== 'failed draw')
      attachRemoteDesktopViewer('pointer', 'Mac', { ...noopCanvasSink, drawFrame })
      if (path === 'h264') {
        // Two captures can carry the same host timestamp across a change of canvas.
        t.fake.emit({ type: 'video', packet: { ...jpeg(0), kind: 'key', timestampUs: 2000 } })
        expect(decoded).toHaveBeenCalledTimes(2)
      }
      if (path === 'failed draw') await paint(t.fake)
      else finish()
      await flushMicrotasks()
      expect(drawFrame).toHaveBeenCalledTimes(path === 'failed draw' ? 1 : 0)
      sendRemoteDesktopInput('pointer', click)
      expect(t.inputs()).toEqual([])
      drawFrame.mockReturnValue(true)
      if (path === 'h264') finish()
      else await paint(t.fake)
      sendRemoteDesktopInput('pointer', click)
      expect(t.inputs()).toEqual([click])
    },
  )

  function lockViewer() {
    const t = cursorSession('control', true)
    const drawFrame = vi.fn(() => true)
    const configure = vi.fn()
    vi.stubGlobal(
      'EncodedVideoChunk',
      class {
        constructor(init: EncodedVideoChunkInit) {
          Object.assign(this, init)
        }
      },
    )
    vi.stubGlobal(
      'VideoDecoder',
      class {
        state = 'configured'
        decodeQueueSize = 0
        configure = configure
        constructor(private callbacks: VideoDecoderInit) {}
        decode({ timestamp }: EncodedVideoChunk) {
          this.callbacks.output({
            timestamp,
            displayWidth: 800,
            displayHeight: 600,
            close() {},
          } as VideoFrame)
        }
        close() {}
      },
    )
    const cover = vi.fn()
    const sink = { ...noopCanvasSink, drawFrame, cover }
    attachRemoteDesktopViewer('pointer', 'Mac', sink)
    const lock = (afterSeq?: number) =>
      t.control({ type: 'notice', code: 'screen_locked', message: '', afterSeq })
    const packet = (kind: 'jpeg' | 'config' | 'key', seq: number, capture: number) =>
      t.fake.emit({
        type: 'video',
        packet: { ...jpeg(0), kind, seq, timestampUs: 50_000_000 + capture * 1000 },
      })
    const send = async (kind: 'jpeg' | 'key', seq: number, capture: number) => {
      if (kind === 'key') packet('config', seq - 1, capture)
      packet(kind, seq, capture)
      await flushMicrotasks()
    }
    const unlock = () => t.control({ type: 'notice', code: 'screen_unlocked', message: '' })
    const start = t.fake.sent.length
    const requests = () =>
      t.fake.sent.slice(start).filter((m) => m.type === 'video.requestKeyframe')
    const advance = (ms: number) => {
      fakeNow += ms
      vi.advanceTimersByTime(ms)
    }
    return {
      ...t,
      lock,
      unlock,
      requests,
      advance,
      send,
      packet,
      sink,
      drawFrame,
      cover,
      configure,
    }
  }

  async function replaceLockedPicture(change: 'reattach' | 'switch') {
    const t = lockViewer()
    t.lock(0)
    await t.send('jpeg', 2, 10)
    expect(t.snapshot()).toMatchObject({ locked: 'pictured', hasFirstFrame: true })
    if (change === 'reattach') {
      detachRemoteDesktopViewer('pointer')
      attachRemoteDesktopViewer('pointer', 'Mac', t.sink)
    } else {
      await selectRemoteDesktopDisplay('pointer', 1)
      t.control({ type: 'displays.changed', activeDisplayIndex: 1, displays: screens })
    }
    expect(t.snapshot()).toMatchObject({ locked: 'pictured', hasFirstFrame: false })
    return t
  }

  it.each(['reattach', 'switch'] as const)(
    'keeps requesting a lock picture after %s and starts the deadline only on unlock',
    async (change) => {
      const t = await replaceLockedPicture(change)
      const initial = t.requests().length
      t.advance(1_500)
      expect(t.requests()).toHaveLength(initial + 1)
      t.advance(2_500)
      expect(t.requests()).toHaveLength(initial + 2)
      t.advance(12_000)
      expect(t.snapshot()).toMatchObject({ phase: 'live', locked: 'pictured' })
      expect(t.fake.isClosed()).toBe(false)

      t.unlock()
      expect(t.snapshot()).toMatchObject({ locked: 'dark', unlocking: true, hasFirstFrame: false })
      sendRemoteDesktopInput('pointer', click)
      expect(t.inputs()).toEqual([])
      expect(t.requests()).toHaveLength(initial + 3)
      t.advance(1_499)
      expect(t.requests()).toHaveLength(initial + 3)
      t.advance(1)
      expect(t.requests()).toHaveLength(initial + 4)
      t.advance(2_499)
      expect(t.requests()).toHaveLength(initial + 4)
      t.advance(1)
      expect(t.requests()).toHaveLength(initial + 5)
      t.advance(10_999)
      expect(t.snapshot().phase).toBe('live')
      expect(t.fake.isClosed()).toBe(false)
      t.advance(1)
      expect(t.snapshot().viewerError?.code).toBe('frame_timeout')
      expect(t.fake.isClosed()).toBe(true)
    },
  )

  it.each(['reattach', 'switch'] as const)(
    'keeps the lock banner when the replacement picture arrives before unlock after %s',
    async (change) => {
      const t = await replaceLockedPicture(change)
      t.advance(16_000)
      t.frame(3, false, change === 'switch' ? 1 : 0)
      await flushMicrotasks()
      expect(t.snapshot()).toMatchObject({ phase: 'live', locked: 'pictured', hasFirstFrame: true })
      const count = t.requests().length
      t.unlock()
      t.advance(16_000)
      expect(t.snapshot()).toMatchObject({ phase: 'live', locked: null })
      expect(t.requests()).toHaveLength(count)
    },
  )

  it('restarts the first picture deadline on numbered unlock and allows reconnect', async () => {
    const t = lockViewer()
    t.lock(4)
    t.advance(30_000)
    expect(t.snapshot()).toMatchObject({ phase: 'live', locked: 'dark' })
    expect(t.requests()).toHaveLength(0)
    t.unlock()
    expect(t.requests()).toHaveLength(1)
    t.advance(1_499)
    await t.send('jpeg', 4, 10)
    expect(t.drawFrame).not.toHaveBeenCalled()
    expect(t.snapshot()).toMatchObject({ locked: 'dark', hasFirstFrame: false })
    sendRemoteDesktopInput('pointer', click)
    expect(t.inputs()).toEqual([])
    expect(t.requests()).toHaveLength(1)
    t.advance(1)
    expect(t.requests()).toHaveLength(2)
    t.unlock()
    t.advance(2_499)
    expect(t.requests()).toHaveLength(2)
    t.advance(1)
    expect(t.requests()).toHaveLength(3)
    t.advance(10_999)
    expect(t.snapshot().phase).toBe('live')
    t.advance(1)
    expect(t.snapshot()).toMatchObject({ phase: 'error', viewerError: { code: 'frame_timeout' } })
    expect(t.fake.isClosed()).toBe(true)
    reconnectRemoteDesktopSession('pointer')
    t.fake.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
    t.ready()
    await t.send('jpeg', 1, 20)
    expect(t.snapshot()).toMatchObject({ phase: 'live', locked: null, hasFirstFrame: true })
  })

  it.each(['jpeg', 'key'] as const)(
    'ends the numbered unlock wait only after a fresh %s draws',
    async (kind) => {
      const t = lockViewer()
      t.lock(4)
      t.unlock()
      expect(t.requests()).toHaveLength(1)
      await t.send(kind, 4, 10)
      expect(t.drawFrame).not.toHaveBeenCalled()
      t.advance(1_500)
      expect(t.requests()).toHaveLength(2)
      await t.send(kind, 6, 20)
      expect(t.snapshot()).toMatchObject({ locked: null, hasFirstFrame: true })
      sendRemoteDesktopInput('pointer', click)
      expect(t.inputs()).toEqual([click])
      t.advance(20_000)
      expect(t.requests()).toHaveLength(2)
      expect(t.snapshot().phase).toBe('live')
    },
  )

  it.each(['hidden', 'paused', 'no_active_display', 'screen_saver_active'] as const)(
    'defers the numbered unlock deadline until the viewer can resume after %s',
    (reason) => {
      const t = lockViewer()
      t.lock(0)
      if (reason === 'hidden') setRemoteDesktopDocumentHidden('pointer', true)
      else if (reason === 'paused') detachRemoteDesktopViewer('pointer')
      else t.control({ type: 'notice', code: reason, message: '' })
      t.unlock()
      t.advance(16_000)
      expect(t.requests()).toHaveLength(0)
      expect(t.snapshot().phase).toBe(reason === 'paused' ? 'paused' : 'live')
      if (reason === 'hidden') setRemoteDesktopDocumentHidden('pointer', false)
      else if (reason === 'paused') attachRemoteDesktopViewer('pointer', 'Mac', t.sink)
      else if (reason === 'no_active_display')
        t.control({ type: 'displays.changed', activeDisplayIndex: 0, displays: screens })
      else t.control({ type: 'notice', code: 'screen_saver_cleared', message: '' })
      expect(t.requests()).toHaveLength(1)
      t.advance(1_500)
      expect(t.requests()).toHaveLength(2)
      t.advance(13_499)
      expect(t.snapshot().phase).toBe('live')
      t.advance(1)
      expect(t.snapshot().viewerError?.code).toBe('frame_timeout')
    },
  )

  it.each(['display_asleep', 'permission_lost'] as const)(
    'keeps the numbered unlock wait suspended across a visibility change during %s',
    (code) => {
      const t = lockViewer()
      t.lock(0)
      if (code === 'permission_lost') t.control({ type: 'notice', code, message: '' })
      t.unlock()
      if (code === 'display_asleep') t.control({ type: 'notice', code, message: '' })
      t.advance(16_000)
      setRemoteDesktopDocumentHidden('pointer', true)
      setRemoteDesktopDocumentHidden('pointer', false)
      t.advance(16_000)
      expect(t.requests()).toHaveLength(code === 'display_asleep' ? 1 : 0)
      expect(t.snapshot()).toMatchObject({ phase: 'live', locked: 'dark', notice: { code } })
    },
  )

  it('cancels a numbered unlock deadline if permission is lost after a failed draw', async () => {
    const t = lockViewer()
    t.lock(0)
    t.unlock()
    t.drawFrame.mockReturnValue(false)
    await t.send('jpeg', 1, 10)
    expect(t.snapshot()).toMatchObject({ locked: 'dark', hasFirstFrame: false })
    t.control({ type: 'notice', code: 'permission_lost', message: '' })
    t.advance(30_000)
    expect(t.requests()).toHaveLength(1)
    expect(t.snapshot()).toMatchObject({ phase: 'live', locked: 'dark' })
  })

  it.each(['jpeg', 'key'] as const)(
    'keeps the lock cover for late %s captured before the notice and accepts fresh video immediately',
    async (kind) => {
      const t = lockViewer()
      fakeNow += 210
      await t.send(kind, 2, 10)
      expect(t.drawFrame).toHaveBeenCalledOnce()
      t.drawFrame.mockClear()
      t.configure.mockClear()
      fakeNow += 800
      t.lock(4)
      const sent = t.fake.sent.length
      fakeNow += 140
      await t.send(kind, 4, 950)
      setRemoteDesktopLastFrame('pointer', 'Mac', 'preview')
      expect(t.snapshot()).toMatchObject({
        locked: 'dark',
        hasFirstFrame: false,
        lastFrameDataUrl: null,
      })
      expect(t.drawFrame).not.toHaveBeenCalled()
      expect(t.configure).not.toHaveBeenCalled()
      expect(t.fake.sent.slice(sent)).toEqual([
        expect.objectContaining({ type: 'video.ack', seq: 4 }),
      ])
      sendRemoteDesktopInput('pointer', click)
      expect(t.inputs()).toEqual([])
      await t.send(kind, 6, 1010)
      expect(t.drawFrame).toHaveBeenCalledOnce()
      expect(t.snapshot()).toMatchObject({ locked: 'pictured', hasFirstFrame: true })
      await t.send(kind, 4, 950)
      expect(t.drawFrame).toHaveBeenCalledOnce()
      sendRemoteDesktopInput('pointer', click)
      expect(t.inputs()).toEqual([click])
    },
  )

  it.each(['jpeg', 'key'] as const)(
    'keeps a fresh %s painted before the lock notice',
    async (kind) => {
      const t = lockViewer()
      fakeNow += 1020
      await t.send(kind, 4, 1010)
      fakeNow += 180
      t.lock(2)
      expect(t.cover).not.toHaveBeenCalled()
      expect(t.snapshot()).toMatchObject({ locked: 'pictured', hasFirstFrame: true })
      await t.send(kind, 2, 950)
      expect(t.drawFrame).toHaveBeenCalledOnce()
    },
  )

  it.each(['jpeg', 'key'] as const)(
    'keeps the pending fresh %s across the lock notice',
    async (kind) => {
      const t = lockViewer()
      t.packet(kind === 'key' ? 'config' : 'jpeg', 3, 110)
      t.lock(2)
      if (kind === 'key') t.packet('key', 4, 110)
      await flushMicrotasks()
      expect(t.drawFrame).toHaveBeenCalledOnce()
      expect(t.snapshot().locked).toBe('pictured')
    },
  )

  it.each(['jpeg', 'key'] as const)(
    'discards a backlog before the first locked %s',
    async (kind) => {
      const t = lockViewer()
      t.lock(4)
      await t.send(kind, 2, 50)
      await t.send(kind, 4, 80)
      expect(t.drawFrame).not.toHaveBeenCalled()
      expect(t.configure).not.toHaveBeenCalled()
      expect(t.snapshot().locked).toBe('dark')
      await t.send(kind, 6, 110)
      expect(t.drawFrame).toHaveBeenCalledOnce()
    },
  )

  it.each(['jpeg', 'key'] as const)(
    'shows the sole locked %s on entry, reconnect and reattach',
    async (kind) => {
      const t = lockViewer()
      for (const path of ['entry', 'reconnect', 'reattach']) {
        if (path === 'reconnect') {
          reconnectRemoteDesktopSession('pointer')
          t.fake.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
          t.ready()
        } else if (path === 'reattach') {
          detachRemoteDesktopViewer('pointer')
          attachRemoteDesktopViewer('pointer', 'Mac', t.sink)
        }
        t.drawFrame.mockClear()
        if (path !== 'reattach') t.lock(0)
        const sent = t.fake.sent.length
        const seq = path === 'reattach' ? 4 : 2
        await t.send(kind, seq, 110)
        expect(t.drawFrame, path).toHaveBeenCalledOnce()
        expect(t.fake.sent.slice(sent).some((m) => m.type === 'video.requestKeyframe')).toBe(false)
        expect(t.snapshot()).toMatchObject({ locked: 'pictured', hasFirstFrame: true })
        await vi.advanceTimersByTimeAsync(60_000)
        expect(t.snapshot()).toMatchObject({ locked: 'pictured', hasFirstFrame: true })
        t.lock(seq)
      }
    },
  )

  it('publishes the lock frame boundary only for a numbered lock notice', () => {
    const t = lockViewer()
    t.lock(0)
    expect(t.snapshot().lockAfterSeq).toBe(0)
    t.lock()
    expect(t.snapshot().lockAfterSeq).toBeUndefined()
  })

  it('uses the original three-second cover and immediate unlock for an unnumbered host', async () => {
    const t = lockViewer()
    t.lock()
    fakeNow += 3_000
    await t.send('jpeg', 1, 10)
    await t.send('jpeg', 2, 20)
    expect(t.snapshot().locked).toBe('dark')
    fakeNow++
    await t.send('jpeg', 3, 20)
    expect(t.snapshot().locked).toBe('pictured')
    t.lock()
    t.unlock()
    expect(t.snapshot().locked).toBeNull()
    expect(t.requests()).toHaveLength(0)
  })

  it('covers the canvas and discards a pending decode until a new frame draws', async () => {
    const t = await paintedSession()
    const cover = vi.fn()
    const drawFrame = vi.fn(() => false)
    attachRemoteDesktopViewer('pointer', 'Mac', { ...noopCanvasSink, cover, drawFrame })
    setRemoteDesktopLastFrame('pointer', 'Mac', 'saved')
    const pending = Promise.withResolvers<ImageBitmap>()
    vi.stubGlobal('createImageBitmap', () => pending.promise)
    t.frame(2)
    t.control({ type: 'notice', code: 'screen_locked', message: '', afterSeq: 2 })
    expect(cover).toHaveBeenCalledOnce()
    expect(t.snapshot()).toMatchObject({
      locked: 'dark',
      lastFrameDataUrl: null,
      hasFirstFrame: false,
    })
    fakeNow += 5_000
    const close = vi.fn()
    pending.resolve({ width: 800, height: 600, close } as ImageBitmap)
    await flushMicrotasks()
    expect(close).toHaveBeenCalledOnce()
    expect(drawFrame).not.toHaveBeenCalled()
    await paint(t.fake, 0, 5_020_000, 3)
    expect(drawFrame).toHaveBeenCalledOnce()
    expect(t.snapshot().locked).toBe('dark')
    sendRemoteDesktopInput('pointer', enter)
    expect(t.inputs()).toEqual([])
    t.control({ type: 'notice', code: 'screen_unlocked', message: '' })
    expect(t.snapshot().locked).toBe('dark')
    drawFrame.mockReturnValue(true)
    await paint(t.fake, 0, 5_030_000, 4)
    expect(t.snapshot()).toMatchObject({ locked: null, hasFirstFrame: true })
  })

  it('waits for a real picture after unlock and capture failure', async () => {
    const t = await paintedSession()
    const drawFrame = vi.fn(() => false)
    attachRemoteDesktopViewer('pointer', 'Mac', { ...noopCanvasSink, cover: vi.fn(), drawFrame })
    t.control({ type: 'notice', code: 'capture_failed', message: '' })
    t.control({ type: 'notice', code: 'screen_locked', message: '', afterSeq: 2 })
    t.control({ type: 'notice', code: 'screen_unlocked', message: '' })
    t.control({ type: 'notice', code: 'capture_failed', message: '' })
    t.frame(2)
    await flushMicrotasks()
    expect(drawFrame).not.toHaveBeenCalled()
    t.frame(3)
    await flushMicrotasks()
    expect(drawFrame).toHaveBeenCalledOnce()
    expect(t.snapshot()).toMatchObject({
      locked: 'dark',
      hasFirstFrame: false,
      notice: { code: 'capture_failed' },
    })
    sendRemoteDesktopInput('pointer', enter)
    expect(t.inputs()).toEqual([])
    drawFrame.mockReturnValue(true)
    t.frame(4)
    await flushMicrotasks()
    expect(t.snapshot()).toMatchObject({ locked: null, hasFirstFrame: true, notice: null })
    sendRemoteDesktopInput('pointer', enter)
    expect(t.inputs()).toEqual([enter])
  })

  it('blocks cached canvas input until a confirmed picture actually draws', async () => {
    const t = await paintedSession()
    const drawFrame = vi.fn(() => true)
    attachRemoteDesktopViewer('pointer', 'Mac', { ...noopCanvasSink, drawFrame })
    await paint(t.fake)
    drawFrame.mockClear().mockReturnValue(false)
    const wheel = wheelCanvas()
    const attempt = async () => {
      sendRemoteDesktopInput('pointer', click)
      sendRemoteDesktopKeyEvent('pointer', 'down', {
        code: 'KeyA',
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      })
      pasteIntoRemoteDesktop('pointer', 'blocked')
      wheel(12)
      await vi.advanceTimersByTimeAsync(20)
      expect(t.inputs()).toEqual([])
    }
    await selectRemoteDesktopDisplay('pointer', 1)
    t.frame(2, false, 1)
    await attempt()
    expect(drawFrame).not.toHaveBeenCalled()
    t.control({ type: 'displays.changed', activeDisplayIndex: 1, displays: screens })
    t.frame(3, false, 1)
    await flushMicrotasks()
    expect(drawFrame).toHaveBeenCalledOnce()
    await attempt()
    drawFrame.mockReturnValue(true)
    t.frame(4, false, 1)
    await flushMicrotasks()
    sendRemoteDesktopInput('pointer', click)
    expect(t.inputs()).toEqual([click])
    t.control({ type: 'displays.changed', activeDisplayIndex: 1, displays: [screen(1, 42)] })
    await attemptAfterChange()
    reconnectRemoteDesktopSession('pointer')
    t.fake.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
    t.ready()
    await attemptAfterChange()
    async function attemptAfterChange() {
      sendRemoteDesktopInput('pointer', enter)
      expect(t.inputs()).toEqual([click])
    }
  })

  it('releases held input on capture failure and waits for a new picture', async () => {
    const t = await paintedSession()
    const key = { kind: 'key', code: 'ShiftLeft', action: 'down' } as const
    sendRemoteDesktopInput('pointer', key)
    const notify = (code: RemoteDesktopNoticeCode) =>
      t.control({ type: 'notice', code, message: '' })
    notify('capture_failed')
    notify('display_waiting')
    sendRemoteDesktopInput('pointer', click)
    sendRemoteDesktopInput('pointer', enter)
    expect(t.fake.sent).toContainEqual({ type: 'input.releaseAll' })
    expect(t.inputs()).toMatchObject([key, { kind: 'key', code: key.code, action: 'up' }])
    expect(t.snapshot().notice?.code).toBe('capture_failed')
    t.frame(2)
    await flushMicrotasks()
    expect(t.snapshot().notice).toBeNull()
    sendRemoteDesktopInput('pointer', click)
    expect(t.inputs().at(-1)).toEqual(click)
  })

  it.each(['ready', 'paused', 'hidden', 'reconnect'])(
    'clears a capture failure on %s',
    async (end) => {
      const t = await paintedSession()
      t.control({ type: 'notice', code: 'capture_failed', message: '' })
      expect(t.snapshot().notice?.code).toBe('capture_failed')
      if (end === 'ready') t.control({ type: 'notice', code: 'display_ready', message: '' })
      if (end === 'paused') detachRemoteDesktopViewer('pointer')
      if (end === 'hidden') setRemoteDesktopDocumentHidden('pointer', true)
      if (end === 'reconnect') reconnectRemoteDesktopSession('pointer')
      expect(t.snapshot().notice).toBeNull()
    },
  )

  function sleepingViewer(mode: 'control' | 'view' = 'control') {
    const t = cursorSession(mode)
    const sleep = () => t.control({ type: 'notice', code: 'display_asleep', message: '' })
    const lock = (afterSeq?: number) =>
      t.control({ type: 'notice', code: 'screen_locked', afterSeq, message: '' })
    const unlock = () => t.control({ type: 'notice', code: 'screen_unlocked', message: '' })
    const wake = () => sendRemoteDesktopInput('pointer', enter)
    const requests = () => t.fake.sent.filter((m) => m.type === 'video.requestKeyframe').length
    const advance = async (ms: number) => {
      fakeNow += ms
      await vi.advanceTimersByTimeAsync(ms)
    }
    sleep()
    return { ...t, sleep, lock, unlock, wake, requests, advance }
  }

  it('replaces sleep with a numbered lock and requests the lock picture once', async () => {
    const t = sleepingViewer()
    t.lock(7)
    t.sleep()
    t.wake()
    expect(t.inputs()).toEqual([enter])
    const before = t.requests()
    t.lock(9)
    expect(t.snapshot()).toMatchObject({ locked: 'dark', notice: null })
    expect(t.requests()).toBe(before + 1)
    await t.advance(15_000)
    expect(t.snapshot().phase).toBe('live')
    t.frame(9)
    await flushMicrotasks()
    expect(t.snapshot().locked).toBe('dark')
    t.frame(10)
    await flushMicrotasks()
    expect(t.snapshot()).toMatchObject({ locked: 'pictured', notice: null })
  })

  it.each(['control', 'view'] as const)(
    'gives a full deadline after sleep and unlock in %s mode',
    async (mode) => {
      const t = sleepingViewer(mode)
      t.lock(7)
      t.sleep()
      t.wake()
      t.lock(9)
      await t.advance(20_000)
      const before = t.requests()
      t.unlock()
      expect(t.snapshot()).toMatchObject({ locked: 'dark', notice: null })
      expect(t.requests()).toBe(before + 1)
      await t.advance(1499)
      expect(t.requests()).toBe(before + 1)
      await t.advance(1)
      expect(t.requests()).toBe(before + 2)
      await t.advance(2500)
      expect(t.requests()).toBe(before + 3)
      await t.advance(10_999)
      expect(t.snapshot().phase).toBe('live')
      await t.advance(1)
      expect(t.snapshot().viewerError?.code).toBe('frame_timeout')
    },
  )

  it('keeps the wake cooldown across a numbered lock followed by sleep', async () => {
    const t = sleepingViewer()
    t.wake()
    await t.advance(2000)
    t.lock(7)
    t.sleep()
    await t.advance(2999)
    t.wake()
    expect(t.inputs()).toEqual([enter])
    expect(t.snapshot().notice?.code).toBe('display_asleep')
    await t.advance(1)
    t.wake()
    expect(t.inputs()).toEqual([enter, enter])
  })

  it('keeps a legacy sleeping lock wakeable until unlock', async () => {
    const t = sleepingViewer()
    t.lock()
    expect(t.snapshot()).toMatchObject({ locked: 'dark', notice: { code: 'display_asleep' } })
    t.wake()
    expect(t.inputs()).toEqual([enter])
    const before = t.requests()
    t.unlock()
    expect(t.snapshot().notice).toBeNull()
    expect(t.requests()).toBe(before + 1)
    await t.advance(15_000)
    expect(t.snapshot().viewerError?.code).toBe('frame_timeout')
  })

  it('clears sleep on unlock even without a second numbered lock', async () => {
    const t = sleepingViewer()
    t.lock(7)
    t.sleep()
    const before = t.requests()
    t.unlock()
    expect(t.snapshot()).toMatchObject({ locked: 'dark', notice: null })
    expect(t.requests()).toBe(before + 1)
    t.wake()
    expect(t.inputs()).toEqual([])
    t.frame(8)
    await flushMicrotasks()
    expect(t.snapshot()).toMatchObject({ locked: null, hasFirstFrame: true })
    await t.advance(15_000)
    expect(t.snapshot().phase).toBe('live')
  })

  it('allows wake input through the lock cover only while asleep', async () => {
    const t = await paintedSession()
    t.control({ type: 'notice', code: 'screen_locked', afterSeq: 1, message: '' })
    sendRemoteDesktopInput('pointer', enter)
    expect(t.inputs()).toEqual([])
    t.control({ type: 'notice', code: 'display_asleep', message: '' })
    sendRemoteDesktopInput('pointer', click)
    sendRemoteDesktopInput('pointer', enter)
    expect(t.inputs()).toEqual([enter])
    expect(t.snapshot().locked).toBe('dark')
  })

  it('admits a wake key but not a paste on a sleeping, unpainted display', async () => {
    const t = cursorSession()
    t.control({ type: 'notice', code: 'display_asleep', message: '' })
    pasteIntoRemoteDesktop('pointer', 'hidden')
    sendRemoteDesktopInput('pointer', enter)
    await flushMicrotasks()
    expect(t.inputs()).toEqual([enter])
    await selectRemoteDesktopDisplay('pointer', 1)
    sendRemoteDesktopInput('pointer', enter)
    expect(t.inputs()).toEqual([enter])
  })

  it('allows a wake move and releases but no clicks before the first picture', async () => {
    const t = cursorSession()
    t.control({ type: 'notice', code: 'display_asleep', message: '' })
    const move = { kind: 'mouseMove', x: 0.4, y: 0.2 } as const
    const up = { ...click, action: 'up' } as const
    sendRemoteDesktopInput('pointer', move)
    sendRemoteDesktopInput('pointer', click)
    sendRemoteDesktopInput('pointer', up)
    await flushMicrotasks()
    expect(t.inputs()).toEqual([move, up])
  })

  it('retires queued input and a decoding JPEG when the display sleeps', async () => {
    const t = await paintedSession()
    const wheel = wheelCanvas()
    const old = { width: 800, height: 600, close: vi.fn() }
    const decoding = createDeferred<typeof old>()
    vi.stubGlobal('createImageBitmap', () => decoding.promise)
    t.frame(2)
    pasteIntoRemoteDesktop('pointer', 'queued')
    sendRemoteDesktopInput('pointer', enter)
    wheel(9)
    t.control({ type: 'notice', code: 'display_asleep', message: '' })
    decoding.resolve(old)
    await flushMicrotasks()
    expect(old.close).toHaveBeenCalledOnce()
    pasteIntoRemoteDesktop('pointer', 'asleep')
    wheel(12)
    await vi.advanceTimersByTimeAsync(16)
    expect(t.inputs()).toEqual([])
    expect(t.fake.sent).toContainEqual({ type: 'input.releaseAll' })
    expect(t.snapshot()).toMatchObject({ hasFirstFrame: false, notice: { code: 'display_asleep' } })
    vi.stubGlobal('createImageBitmap', async () => ({ width: 800, height: 600, close() {} }))
    t.frame(3)
    await flushMicrotasks()
    sendRemoteDesktopInput('pointer', click)
    expect(t.inputs()).toEqual([click])
  })

  it('uses the restarted capture clock on the next sleep and still accepts untimed video', async () => {
    const t = cursorSession()
    t.frame(1000)
    await flushMicrotasks()
    for (const seq of [1, 2, 0]) {
      t.control({ type: 'notice', code: 'display_asleep', message: '' })
      if (seq === 0) {
        fakeNow += 3001
        await vi.advanceTimersByTimeAsync(3001)
      }
      t.frame(seq)
      await flushMicrotasks()
      expect(t.snapshot()).toMatchObject({ hasFirstFrame: true, notice: null })
    }
  })

  it.each(['initial', 'painted'])(
    'requests a throttled replacement after the first wake JPEG fails (%s)',
    async (start) => {
      const t = start === 'initial' ? cursorSession() : await paintedSession()
      t.control({ type: 'notice', code: 'display_asleep', message: '' })
      const requests = () => t.fake.sent.filter((m) => m.type === 'video.requestKeyframe')
      fakeNow += 5000
      await vi.advanceTimersByTimeAsync(5000)
      expect(requests()).toHaveLength(0)
      vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('bad jpeg')))
      for (const seq of [700, 701]) {
        t.frame(seq)
        await flushMicrotasks()
      }
      expect(requests()).toHaveLength(1)
      sendRemoteDesktopInput('pointer', click)
      pasteIntoRemoteDesktop('pointer', 'not drawn')
      fakeNow += 300
      await vi.advanceTimersByTimeAsync(300)
      expect(requests()).toHaveLength(2)
      expect(t.inputs()).toEqual([])
      expect(t.snapshot().hasFirstFrame).toBe(false)
      t.frame(702)
      await flushMicrotasks()
      vi.stubGlobal('createImageBitmap', async () => ({ width: 800, height: 600, close() {} }))
      t.frame(703)
      await flushMicrotasks()
      sendRemoteDesktopInput('pointer', click)
      expect(t.inputs()).toEqual([click])
      fakeNow += 15000
      await vi.advanceTimersByTimeAsync(15000)
      expect(requests()).toHaveLength(2)
      expect(t.snapshot()).toMatchObject({ phase: 'live', notice: null, hasFirstFrame: true })
    },
  )

  it('starts a single picture deadline when a sleeping display begins sending bad frames', async () => {
    const t = cursorSession()
    t.control({ type: 'notice', code: 'display_asleep', message: '' })
    fakeNow += 30000
    await vi.advanceTimersByTimeAsync(30000)
    expect(t.snapshot().phase).toBe('live')
    vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('bad jpeg')))
    t.frame(1)
    await flushMicrotasks()
    fakeNow += 14000
    await vi.advanceTimersByTimeAsync(14000)
    t.frame(2)
    await flushMicrotasks()
    fakeNow += 1000
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.snapshot().viewerError?.code).toBe('frame_timeout')
  })

  it('binds the wheel while asleep and scrolls only after the first draw', async () => {
    const t = cursorSession()
    t.control({ type: 'notice', code: 'display_asleep', message: '' })
    const wheel = wheelCanvas()
    wheel(10)
    await vi.advanceTimersByTimeAsync(16)
    expect(t.inputs()).toEqual([])
    t.frame(1)
    await flushMicrotasks()
    expect(t.snapshot().notice).toBeNull()
    wheel(20)
    await vi.advanceTimersByTimeAsync(16)
    expect(t.inputs()).toMatchObject([{ kind: 'wheel', deltaY: 20 }])
  })

  it.each(['draw', 'timeout'])(
    'requests one keyframe on an automatic switch during the initial wait (%s)',
    async (end) => {
      const t = cursorSession()
      const report = (activeDisplayIndex: number) =>
        t.control({ type: 'displays.changed', activeDisplayIndex, displays: screens })
      report(0)
      fakeNow += 1500
      await vi.advanceTimersByTimeAsync(1500)
      fakeNow += 2500
      await vi.advanceTimersByTimeAsync(2500)
      const requests = () => t.fake.sent.filter((m) => m.type === 'video.requestKeyframe')
      expect(requests()).toHaveLength(2)
      t.frame(1, false, 1)
      await flushMicrotasks()
      expect(t.snapshot().hasFirstFrame).toBe(false)
      report(1)
      report(1)
      expect(requests()).toHaveLength(3)
      if (end === 'draw') t.frame(2, false, 1)
      fakeNow += 11000
      await vi.advanceTimersByTimeAsync(11000)
      expect(requests()).toHaveLength(3)
      if (end === 'draw') expect(t.snapshot()).toMatchObject({ phase: 'live', hasFirstFrame: true })
      else expect(t.snapshot().viewerError?.code).toBe('frame_timeout')
    },
  )

  it.each(['switch', 'restore', 'late confirmation'])(
    'restores a single first-picture deadline after capture failure and %s',
    async (cause) => {
      const t = await paintedSession()
      const advance = async (ms: number) => {
        fakeNow += ms
        await vi.advanceTimersByTimeAsync(ms)
      }
      const report = (activeDisplayIndex: number) =>
        t.control({ type: 'displays.changed', activeDisplayIndex, displays: screens })
      const requests = () => t.fake.sent.filter((m) => m.type === 'video.requestKeyframe').length
      report(0)
      t.control({ type: 'notice', code: 'capture_failed', message: '' })
      if (cause === 'restore') {
        t.control({ type: 'notice', code: 'no_active_display', message: '' })
        await advance(30_000)
        report(0)
      } else {
        await selectRemoteDesktopDisplay('pointer', 1)
        if (cause === 'switch') report(1)
      }
      expect(t.snapshot().notice).toBeNull()
      if (cause === 'late confirmation') {
        await advance(14_000)
        report(1)
        await advance(999)
      } else {
        const initial = requests()
        await advance(1499)
        expect(requests()).toBe(initial)
        await advance(1)
        expect(requests()).toBe(initial + 1)
        await advance(2500)
        expect(requests()).toBe(initial + 2)
        await advance(10_999)
      }
      expect(t.snapshot().phase).toBe('live')
      await advance(1)
      expect(t.snapshot().viewerError?.code).toBe('frame_timeout')
    },
  )

  it('keeps the original timeout when a selection is confirmed with one second left', async () => {
    const t = await paintedSession()
    await selectRemoteDesktopDisplay('pointer', 1)
    await vi.advanceTimersByTimeAsync(14000)
    t.control({ type: 'displays.changed', activeDisplayIndex: 1, displays: screens })
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.snapshot().viewerError?.code).toBe('frame_timeout')
  })

  it.each(['image', 'file', 'click', 'switch'] as const)(
    'orders a mixed %s paste and following input at the session entry',
    async (kind) => {
      const check = Promise.withResolvers<null>()
      const files = vi.fn(() => check.promise)
      const clipboard = { read: async () => ({ kind: 'private' }), write: vi.fn(), files }
      vi.stubGlobal('window', { kettu: { remoteDesktop: { clipboard } } })
      const t = await paintedSession()
      t.fake.handle.writeClip = vi.fn(async () => {})
      t.control({
        type: 'session.ready',
        viewerId: 'v',
        mode: 'control',
        codec: 'jpeg',
        hardware: false,
        width: 800,
        height: 600,
        displays: screens,
        activeDisplayIndex: 0,
        clipboard: true,
        capabilities: ['clipboard.image', 'clipboard.files'],
      })
      t.fake.emit({ type: 'clip', viewerId: 'v', open: true, files: true })
      const image = kind === 'image'
      pasteIntoRemoteDesktop('pointer', 'A', [
        new File(['x'], image ? 'p.png' : 'f.txt', { type: image ? 'image/png' : 'text/plain' }),
      ])
      const next = kind === 'click' ? click : enter
      sendRemoteDesktopInput('pointer', next)
      await vi.advanceTimersByTimeAsync(0)
      if (image) expect.soft(files).not.toHaveBeenCalled()
      else {
        expect.soft(files).toHaveBeenCalledOnce()
        expect.soft(t.inputs()).toEqual([])
      }
      if (kind === 'switch') {
        await selectRemoteDesktopDisplay('pointer', 1)
        t.control({ type: 'displays.changed', activeDisplayIndex: 1, displays: screens })
        t.frame(2, false, 1)
        await flushMicrotasks()
      }
      check.resolve(null)
      await vi.advanceTimersByTimeAsync(0)
      expect(t.inputs()).toEqual(kind === 'switch' ? [] : [{ kind: 'text', text: 'A' }, next])
    },
  )
  const imageSharing = {
    type: 'session.ready' as const,
    viewerId: 'v',
    mode: 'control' as const,
    codec: 'jpeg' as const,
    hardware: false,
    width: 800,
    height: 600,
    displays: screens,
    activeDisplayIndex: 0,
    clipboard: true,
    capabilities: ['clipboard.image'],
  }

  it.each(['image', 'drop', 'text'])(
    'handles %s at the viewer when clipboard sharing is off for this connection',
    async (kind) => {
      const clipboard = { read: vi.fn(), write: vi.fn(), files: vi.fn() }
      vi.stubGlobal('window', { kettu: { remoteDesktop: { clipboard } } })
      const t = await paintedSession()
      t.control({ ...imageSharing, clipboard: false })
      const before = t.fake.sent.length
      if (kind === 'text') pasteIntoRemoteDesktop('pointer', 'hello')
      else {
        const drop = kind === 'drop'
        if (drop) expect(canDropRemoteDesktopFiles('pointer')).toBe(true)
        const file = new File(['item'], 'item', { type: drop ? 'text/plain' : 'image/png' })
        pasteIntoRemoteDesktop('pointer', '', [file], drop)
      }
      await vi.advanceTimersByTimeAsync(0)
      if (kind === 'text') {
        expect(t.inputs()).toEqual([{ kind: 'text', text: 'hello' }])
        expect(t.snapshot().clipboardNotice).toBeNull()
      } else {
        expect(t.snapshot().clipboardNotice).toEqual({ kind: 'sharingOff' })
        expect(t.fake.sent.slice(before)).toEqual([])
      }
      expect(clipboard.read).not.toHaveBeenCalled()
      expect(clipboard.files).not.toHaveBeenCalled()
    },
  )

  async function fileSession() {
    const selection: FileSelection = {
      source: 'local',
      offer: { kind: 'files', names: ['note.txt'], total: 4, count: 1 },
    }
    const files = vi.fn<PageFileCall>(async (r) => (r.op === 'inspect' ? selection : 'done'))
    const clipboard = { read: async () => ({ kind: 'none' }), write: vi.fn(), files }
    vi.stubGlobal('window', { kettu: { remoteDesktop: { clipboard } } })
    const t = await paintedSession()
    const sent: Uint8Array[] = []
    t.fake.handle.writeClip = async (_, frame) => {
      sent.push(frame)
    }
    t.control({ ...imageSharing, capabilities: ['clipboard.image', 'clipboard.files'] })
    t.fake.emit({ type: 'clip', viewerId: 'v', open: true, files: true })
    const lock = (on: boolean) =>
      t.control({ type: 'notice', code: on ? 'screen_locked' : 'screen_unlocked', message: '' })
    const paste = (drop = false, file = new File(['note'], 'note.txt')) =>
      pasteIntoRemoteDesktop('pointer', '', [file], drop)
    const offer = (id: number, image = false) => {
      const info = image
        ? { kind: 'image', width: 1, height: 1, mime: 'image/png' }
        : selection.offer
      const data = clipFrame(1, id, 4, new TextEncoder().encode(JSON.stringify(info)))
      t.fake.emit({ type: 'clip', viewerId: 'v', data })
    }
    const accept = (kind: 'files' | 'confirmFiles') => {
      const prompt = t.snapshot().clipboardNotice
      if (prompt?.kind !== kind || !('accept' in prompt)) throw new Error('Missing ' + kind)
      return prompt.accept
    }
    const transfers = async (id: number) => {
      t.control({ type: 'clipboard.files', status: 'ready', token: 'a'.repeat(32), id })
      await vi.advanceTimersByTimeAsync(0)
      return files.mock.calls.filter(([r]) => r.op === 'transfer').length
    }
    return { ...t, selection, files, sent, lock, paste, offer, accept, transfers }
  }

  it('releases only the keys when the computer is unlocked', async () => {
    const text = Promise.withResolvers<{ kind: 'none' }>()
    const clipboard = { read: () => text.promise, write: vi.fn() }
    vi.stubGlobal('window', { kettu: { remoteDesktop: { clipboard } } })
    const t = await paintedSession()
    t.control(imageSharing)
    t.control({ type: 'notice', code: 'screen_locked', afterSeq: 1, message: '' })
    t.frame(2)
    await flushMicrotasks()
    t.fake.sent.length = 0
    const key = { ...ctrl, ctrlKey: false, code: 'KeyA' }
    sendRemoteDesktopInput('pointer', click)
    pasteIntoRemoteDesktop('pointer', 'pasted')
    sendRemoteDesktopKeyEvent('pointer', 'down', key)
    t.control({ type: 'notice', code: 'screen_unlocked', message: '' })
    expect(t.inputs()).toEqual([click])
    text.resolve({ kind: 'none' })
    await vi.advanceTimersByTimeAsync(0)
    expect(t.fake.sent.filter((m) => m.type !== 'video.ack')).toMatchObject([
      { type: 'input', event: click },
      { type: 'clipboard', text: 'pasted', paste: true },
      { type: 'input', event: { code: 'KeyA', action: 'down' } },
      { type: 'input', event: { code: 'KeyA', action: 'up' } },
    ])
  })

  it('pastes a text as it is after a paste shortcut was pressed on the locked screen', async () => {
    const clipboard = { read: async () => ({ kind: 'none' }), write: vi.fn() }
    vi.stubGlobal('window', {
      kettu: { client: 'desktop', platform: 'win32', remoteDesktop: { clipboard } },
    })
    const t = await paintedSession()
    t.control(imageSharing)
    t.control({ type: 'notice', code: 'screen_locked', afterSeq: 1, message: '' })
    t.frame(2)
    await flushMicrotasks()
    sendRemoteDesktopKeyEvent(
      'pointer',
      'down',
      { ...ctrl, ctrlKey: true, code: 'KeyV' },
      { captureShortcuts: true },
    )
    t.control({ type: 'notice', code: 'screen_unlocked', message: '' })
    t.fake.sent.length = 0
    pasteIntoRemoteDesktop('pointer', 'typed')
    await vi.advanceTimersByTimeAsync(0)
    expect(t.fake.sent).toMatchObject([{ type: 'clipboard', text: 'typed', paste: true }])
  })

  it.each([
    'a picture',
    'a local copy',
    'a newer copy',
    'hiding',
    'leaving',
    'losing control',
    'a lock',
    'reconnecting',
  ])('keeps a text copied there during a display switch until %s', async (next) => {
    let stamp = 1
    const write = vi.fn<(text: string) => Promise<void>>(async () => void stamp++)
    const clipboard = { read: async () => ({ kind: 'none' }), write, sequence: async () => stamp }
    vi.stubGlobal('window', { kettu: { remoteDesktop: { clipboard } } })
    const t = await paintedSession()
    t.control(imageSharing)
    await selectRemoteDesktopDisplay('pointer', 1)
    const copied = (text: string) => t.control({ ...clipboardParts(0, text)[0]! })
    copied('old')
    t.control({ type: 'displays.changed', activeDisplayIndex: 1, displays: screens })
    copied('there')
    await vi.advanceTimersByTimeAsync(0)
    expect(write).not.toHaveBeenCalled()
    if (next === 'a local copy') stamp++
    if (next === 'a newer copy') copied('newer')
    if (next === 'hiding') {
      setRemoteDesktopDocumentHidden('pointer', true)
      setRemoteDesktopDocumentHidden('pointer', false)
    }
    if (next === 'leaving') {
      detachRemoteDesktopViewer('pointer')
      attachRemoteDesktopViewer('pointer', 'Mac', noopCanvasSink)
    }
    if (next === 'losing control')
      for (const mode of ['view', 'control'] as const)
        t.control({ type: 'mode.changed', viewerId: 'v', mode, activeController: null })
    if (next === 'a lock')
      for (const code of ['screen_locked', 'screen_unlocked'] as const)
        t.control({ type: 'notice', code, message: '' })
    if (next === 'reconnecting') {
      t.fake.emit({ type: 'closed', transportDropped: true, routeKind: 'p2p' })
      await vi.advanceTimersByTimeAsync(1_500)
      t.fake.emit({ type: 'phase', phase: 'live', routeKind: 'p2p' })
      t.control({ ...imageSharing, activeDisplayIndex: 1 })
    }
    t.frame(3, false, 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.snapshot().hasFirstFrame).toBe(true)
    const kept = { 'a picture': ['there'], 'a newer copy': ['newer'] }[next] ?? []
    expect(write.mock.calls.map(([text]) => text)).toEqual(kept)
  })

  it.each(['in order', 'left behind'])(
    'offers dropped files behind a text pasted before them (%s)',
    async (way) => {
      const t = await fileSession()
      const text = Promise.withResolvers<{ kind: 'none' }>()
      Object.assign(window.kettu.remoteDesktop!.clipboard!, { read: () => text.promise })
      pasteIntoRemoteDesktop('pointer', 'pasted')
      t.paste(true)
      await vi.advanceTimersByTimeAsync(10)
      const offers = () => t.sent.filter((frame) => frame[1] === 1).length
      expect(offers()).toBe(0)
      if (way === 'left behind') releaseRemoteDesktopInputs('pointer')
      text.resolve({ kind: 'none' })
      await vi.advanceTimersByTimeAsync(0)
      const texts = t.fake.sent.filter((m) => m.type === 'clipboard')
      expect([texts.length, offers()]).toEqual(way === 'in order' ? [1, 1] : [0, 0])
    },
  )

  async function readingPicture(desktop: boolean, first?: RemoteDesktopInputEvent) {
    const frames: Uint8Array[] = []
    const device = desktop ? await fileSession() : undefined
    const t = device ?? (await paintedSession())
    if (device) device.files.mockResolvedValueOnce(null)
    else {
      t.control(imageSharing)
      t.fake.handle.writeClip = async (_, data) => {
        frames.push(data)
      }
      t.fake.emit({ type: 'clip', viewerId: 'v', open: true })
    }
    const read = Promise.withResolvers<ArrayBuffer>()
    const bytes = Uint8Array.from(Buffer.from('ffd8ffc0000b080001000201011100ffd9', 'hex'))
    const file = new File([bytes], 'shot.jpg', { type: 'image/jpeg' })
    vi.spyOn(file, 'arrayBuffer').mockReturnValue(read.promise)
    if (first) sendRemoteDesktopInput('pointer', first)
    pasteIntoRemoteDesktop('pointer', '', [file])
    const sent = () =>
      t.fake.sent.filter((m) => m.type === 'clipboard.target' || m.type === 'input')
    return {
      ...t,
      sent,
      frames,
      finish: () => read.resolve(bytes.buffer),
      fail: () => read.reject(Error('read')),
    }
  }

  it.each(['ControlLeft', 'MetaLeft'] as const)(
    'releases %s before scrolling during an image read',
    async (code) => {
      const down = { kind: 'key', code, action: 'down' } as const
      const up = { ...down, action: 'up' } as const
      const wheel = { kind: 'wheel', deltaX: 0, deltaY: 1 } as const
      const t = await readingPicture(code === 'MetaLeft', down)
      for (const event of [up, wheel, enter]) sendRemoteDesktopInput('pointer', event)
      expect(t.inputs()).toEqual([down, up, wheel])
      t.finish()
      await vi.advanceTimersByTimeAsync(0)
      expect(t.sent().slice(-2)).toEqual([
        { type: 'clipboard.target', id: 1 },
        { type: 'input', event: enter },
      ])
    },
  )

  it.each(['read', 'clip close'])(
    'keeps the modifier down for a queued A until %s',
    async (why) => {
      const down = { kind: 'key', code: 'MetaLeft', action: 'down' } as const
      const up = { ...down, action: 'up' } as const
      const a = { ...down, code: 'KeyA', action: 'press' } as const
      const t = await readingPicture(false, down)
      sendRemoteDesktopInput('pointer', a)
      sendRemoteDesktopInput('pointer', up)
      expect(t.inputs()).toEqual([down])
      if (why === 'clip close') t.fake.emit({ type: 'clip', viewerId: 'v', open: false })
      t.finish()
      await vi.advanceTimersByTimeAsync(0)
      expect(t.inputs()).toEqual(why === 'clip close' ? [down, up] : [down, a, up])
    },
  )

  it.each(['success', 'early release', 'queued A', 'click'])(
    'orders releases between consecutive image reads on %s',
    async (why) => {
      const t = await readingPicture(false)
      const down = { kind: 'key', code: 'ControlLeft', action: 'down' } as const
      const up = { ...down, action: 'up' } as const
      const wheel = { kind: 'wheel', deltaX: 0, deltaY: 1 } as const
      const a = { ...enter, code: 'KeyA' }
      const next = Promise.withResolvers<ArrayBuffer>()
      const bytes = Uint8Array.from(Buffer.from('ffd8ffc0000b080002000201011100ffd9', 'hex'))
      const file = new File([bytes], 'next.jpg', { type: 'image/jpeg' })
      vi.spyOn(file, 'arrayBuffer').mockReturnValue(next.promise)
      sendRemoteDesktopInput('pointer', down)
      pasteIntoRemoteDesktop('pointer', '', [file])
      if (why === 'early release') sendRemoteDesktopInput('pointer', up)
      if (why === 'click') sendRemoteDesktopInput('pointer', click)
      await vi.advanceTimersByTimeAsync(0)
      expect(t.inputs()).toEqual([])
      t.finish()
      await vi.advanceTimersByTimeAsync(0)
      const queued = why === 'queued A'
      if (queued) sendRemoteDesktopInput('pointer', a)
      if (why !== 'early release') sendRemoteDesktopInput('pointer', up)
      sendRemoteDesktopInput('pointer', wheel)
      const before = [down, ...(why === 'click' ? [click] : []), ...(queued ? [] : [up]), wheel]
      expect(t.inputs()).toEqual(before)
      next.resolve(bytes.buffer)
      await vi.advanceTimersByTimeAsync(0)
      expect(t.inputs()).toEqual([...before, ...(queued ? [a, up] : [])])
    },
  )

  it('releases a mouse button on clipboard disconnect during a read', async () => {
    const t = await readingPicture(false, click)
    const up = { ...click, action: 'up' } as const
    sendRemoteDesktopInput('pointer', { kind: 'text', text: 'caption' })
    sendRemoteDesktopInput('pointer', up)
    expect(t.inputs()).toEqual([click])
    t.fake.emit({ type: 'clip', viewerId: 'v', open: false })
    t.finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.inputs()).toEqual([click, up])
  })

  it.each(['success', 'error', 'timeout'])(
    'orders a text paste during a local image read on %s',
    async (why) => {
      const t = await readingPicture(false)
      await vi.advanceTimersByTimeAsync(10)
      pasteIntoRemoteDesktop('pointer', 'caption')
      sendRemoteDesktopInput('pointer', enter)
      const sent = () =>
        t.fake.sent.filter(
          (m) => m.type === 'clipboard' || m.type === 'clipboard.target' || m.type === 'input',
        )
      await vi.advanceTimersByTimeAsync(100)
      expect(sent()).toEqual([])
      if (why === 'error') t.fail()
      else if (why === 'timeout') await vi.advanceTimersByTimeAsync(1_000)
      t.finish()
      await vi.advanceTimersByTimeAsync(0)
      const caption = expect.objectContaining({ type: 'clipboard', text: 'caption', paste: true })
      expect(sent()).toEqual(
        why === 'success'
          ? [{ type: 'clipboard.target', id: 1 }, caption, { type: 'input', event: enter }]
          : [caption],
      )
      sendRemoteDesktopInput('pointer', enter)
      expect(t.inputs()).toEqual(why === 'success' ? [enter, enter] : [enter])
    },
  )

  it.each(['click', 'timeout', 'same target'])(
    'keeps only a pending image when pasting text after %s',
    async (why) => {
      const t = await readingPicture(false)
      t.finish()
      await vi.advanceTimersByTimeAsync(0)
      if (why === 'click') sendRemoteDesktopInput('pointer', click)
      if (why === 'timeout') await vi.advanceTimersByTimeAsync(8_001)
      if (why === 'same target') sendRemoteDesktopInput('pointer', { kind: 'text', text: 'a' })
      pasteIntoRemoteDesktop('pointer', 'caption')
      await vi.advanceTimersByTimeAsync(0)
      expect(t.frames.map((frame) => frame[1])).toEqual(why === 'same target' ? [1] : [1, 4])
      expect(t.fake.sent).toContainEqual(
        expect.objectContaining({ type: 'clipboard', text: 'caption' }),
      )
    },
  )

  it('sends a fresh draft immediately after clicking away during an image read', async () => {
    const t = await readingPicture(false)
    const text = { kind: 'text', text: 'new draft' } as const
    for (const event of [click, text, enter]) sendRemoteDesktopInput('pointer', event)
    expect(t.inputs()).toEqual([click, text, enter])
    t.finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.sent().some((m) => m.type === 'clipboard.target')).toBe(false)
    expect(t.frames[0]?.[3]).toBe(0)
  })

  it.each(['desktop', 'web'])(
    'sends the image marker before keys during a slow %s read',
    async (where) => {
      const t = await readingPicture(where === 'desktop')
      await vi.advanceTimersByTimeAsync(100)
      const caption = { kind: 'text', text: 'note' } as const
      sendRemoteDesktopInput('pointer', caption)
      sendRemoteDesktopInput('pointer', enter)
      await vi.advanceTimersByTimeAsync(100)
      expect(t.sent()).toEqual([])
      t.finish()
      await vi.advanceTimersByTimeAsync(0)
      expect(t.sent()).toEqual([
        { type: 'clipboard.target', id: 1 },
        { type: 'input', event: caption },
        { type: 'input', event: enter },
      ])
      sendRemoteDesktopInput('pointer', enter)
      sendRemoteDesktopInput('pointer', click)
      expect(t.inputs()).toEqual([caption, enter, enter, click])
    },
  )

  it.each(['timeout', 'error', 'click', 'display', 'disconnect'])(
    'ends the local image wait on %s',
    async (why) => {
      const t = await readingPicture(false)
      const text = { kind: 'text', text: 'note' } as const
      const down = { ...enter, action: 'down', code: 'ShiftLeft' } as const
      const up = { ...down, action: 'up' } as const
      for (const event of [down, text, { ...enter, code: 'NumpadEnter' }, text, up])
        sendRemoteDesktopInput('pointer', event)
      await vi.advanceTimersByTimeAsync(999)
      expect(t.sent()).toEqual([])
      if (why === 'click') sendRemoteDesktopInput('pointer', click)
      if (why === 'display') await selectRemoteDesktopDisplay('pointer', 1)
      if (why === 'disconnect')
        t.fake.emit({ type: 'closed', transportDropped: true, routeKind: 'p2p' })
      if (why === 'error') t.fail()
      await vi.advanceTimersByTimeAsync(why === 'timeout' ? 1 : 0)
      const expected =
        why === 'display' || why === 'disconnect'
          ? []
          : [down, text, up, ...(why === 'click' ? [click] : [])]
      expect(t.inputs()).toEqual(expected)
      t.finish()
      await vi.advanceTimersByTimeAsync(10)
      expect(t.sent().some((m) => m.type === 'clipboard.target')).toBe(false)
      if (expected.length) {
        sendRemoteDesktopInput('pointer', enter)
        expect(t.inputs()).toEqual([...expected, enter])
      }
    },
  )

  it('passes a wheel and a click immediately during a local image read', async () => {
    const t = await readingPicture(false)
    const wheel = { kind: 'wheel', deltaX: 0, deltaY: 1 } as const
    sendRemoteDesktopInput('pointer', wheel)
    sendRemoteDesktopInput('pointer', click)
    expect(t.inputs()).toEqual([wheel, click])
    t.finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.sent().some((m) => m.type === 'clipboard.target')).toBe(false)
  })

  it.each(['mismatch', 'timeout'])('keeps Enter local on an image file lookup %s', async (why) => {
    const t = await fileSession()
    const inspected = Promise.withResolvers<FileSelection | 'pasteAgain'>()
    t.files.mockReturnValueOnce(inspected.promise)
    const file = new File(['image'], 'shot.jpg', { type: 'image/jpeg' })
    t.paste(false, file)
    sendRemoteDesktopInput('pointer', enter)
    if (why === 'timeout') await vi.advanceTimersByTimeAsync(1_000)
    inspected.resolve(why === 'timeout' ? t.selection : 'pasteAgain')
    await vi.advanceTimersByTimeAsync(0)
    expect(t.inputs()).toEqual([])
    expect(t.sent).toEqual([])
    expect(t.fake.sent.some((m) => m.type === 'clipboard.target')).toBe(false)
    sendRemoteDesktopInput('pointer', enter)
    expect(t.inputs()).toEqual([enter])
  })

  it('pastes the event image at the session entry and stops on a file mismatch', async () => {
    const t = await fileSession()
    const bytes = Uint8Array.from(Buffer.from('ffd8ffc0000b080001000201011100ffd9', 'hex'))
    const image = new File([bytes], 'shot.jpg', { type: 'image/jpeg' })
    t.files.mockResolvedValueOnce('pasteAgain')
    t.paste()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.snapshot().clipboardNotice?.kind).toBe('pasteAgain')
    expect(t.sent).toEqual([])
    t.files.mockResolvedValueOnce(null)
    t.paste(false, image)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.files).toHaveBeenLastCalledWith({ op: 'inspect', hostId: 'pointer', paste: true }, [
      image,
    ])
    expect(JSON.parse(new TextDecoder().decode(t.sent[0]!.subarray(16)))).toMatchObject({
      kind: 'image',
      mime: 'image/jpeg',
    })
    t.fake.emit({ type: 'clip', viewerId: 'v', data: clipFrame(2, 1) })
    await vi.advanceTimersByTimeAsync(2) // First send allowed by ClipPace.
    expect(t.sent[1]?.subarray(16)).toEqual(bytes)
    expect(t.inputs()).toEqual([])
  })

  it.each(['paste', 'drop'])('forgets an unconfirmed %s across a screen lock', async (way) => {
    const t = await fileSession()
    t.selection.offer.total = ASK_FILE_BYTES + 1
    t.paste(way === 'drop')
    await vi.advanceTimersByTimeAsync(0)
    const stale = t.accept('confirmFiles')
    t.lock(true)
    stale()
    expect(t.snapshot().clipboardNotice).toBeNull()
    t.lock(false)
    await paint(t.fake, 0, 20_000)
    stale()
    expect(t.sent).toEqual([])
    expect(await t.transfers(1)).toBe(0)
    t.paste(way === 'drop')
    await vi.advanceTimersByTimeAsync(0)
    t.accept('confirmFiles')()
    expect(t.sent.map((frame) => frame[1])).toEqual([1])
    expect(await t.transfers(1)).toBe(1)
  })

  it.each(['paste', 'drop', 'image'])(
    'ignores %s input started while the lock screen is visible',
    async (way) => {
      const t = await fileSession()
      t.lock(true)
      fakeNow += 5000
      t.frame(2)
      await flushMicrotasks()
      expect(t.snapshot().locked).toBe('pictured')
      const image = new File(['x'], 'image.png', { type: 'image/png' })
      const read = vi.spyOn(image, 'arrayBuffer')
      if (way === 'image') t.files.mockResolvedValueOnce(null)
      t.paste(way === 'drop', way === 'image' ? image : undefined)
      t.lock(false)
      await vi.advanceTimersByTimeAsync(0)
      expect(t.files).not.toHaveBeenCalled()
      expect(read).not.toHaveBeenCalled()
      expect(t.sent).toEqual([])
      expect(t.snapshot().clipboardNotice).toBeNull()
    },
  )

  it.each(['paste', 'drop', 'image'])(
    'invalidates a pending %s read even if it finishes after unlock',
    async (way) => {
      const t = await fileSession()
      const inspect = Promise.withResolvers<FileSelection>()
      const buffer = Promise.withResolvers<ArrayBuffer>()
      const png = Uint8Array.from(
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          'base64',
        ),
      )
      const image = new File([png], 'image.png', { type: 'image/png' })
      const read = vi.spyOn(image, 'arrayBuffer').mockReturnValueOnce(buffer.promise)
      if (way === 'image') t.files.mockResolvedValueOnce(null)
      else t.files.mockReturnValueOnce(inspect.promise)
      t.paste(way === 'drop', way === 'image' ? image : undefined)
      await vi.advanceTimersByTimeAsync(0)
      expect(t.files).toHaveBeenCalledOnce()
      if (way === 'image') expect(read).toHaveBeenCalledOnce()
      t.lock(true)
      t.lock(false)
      await paint(t.fake, 0, 20_000)
      inspect.resolve(t.selection)
      buffer.resolve(png.buffer)
      await vi.advanceTimersByTimeAsync(0)
      expect(t.fake.sent.some((m) => m.type === 'clipboard.target')).toBe(false)
      expect(t.sent).toEqual([])
      if (way === 'image') t.files.mockResolvedValueOnce(null)
      t.paste(way === 'drop', way === 'image' ? image : undefined)
      await vi.advanceTimersByTimeAsync(0)
      expect(t.sent.map((frame) => frame[1])).toEqual([1])
    },
  )

  it('keeps keystrokes behind two pastes when the clipboard lane changes', async () => {
    const t = await fileSession()
    const check = Promise.withResolvers<'cancelled'>()
    t.files.mockReturnValueOnce(check.promise)
    t.paste()
    await flushMicrotasks()
    t.paste()
    sendRemoteDesktopInput('pointer', enter)
    expect(t.inputs()).toEqual([])
    t.fake.emit({ type: 'clip', viewerId: 'v', open: false })
    t.fake.emit({ type: 'clip', viewerId: 'other', open: true, files: true })
    check.resolve('cancelled')
    await vi.advanceTimersByTimeAsync(0)
    expect(t.inputs()).toEqual([enter])
    expect(t.sent).toEqual([])
    expect(t.snapshot().clipboardNotice).toBeNull()
  })

  it('rejects incoming files and images while locked without closing the lane', async () => {
    const t = await fileSession()
    t.lock(true)
    t.offer(2)
    t.offer(4, true)
    expect(t.sent).toEqual([clipFrame(4, 2), clipFrame(4, 4)])
    expect(t.snapshot().clipboardNotice).toBeNull()
    t.lock(false)
    await paint(t.fake, 0, 20_000)
    t.offer(6)
    t.accept('files')()
    expect(t.sent.at(-1)).toEqual(clipFrame(2, 6))
  })

  it('moves a pending offer to the new canvas and retires both old buttons', async () => {
    const t = await fileSession()
    t.offer(2)
    const old = t.snapshot().clipboardNotice
    if (old?.kind !== 'files') throw new Error('Missing file offer')
    attachRemoteDesktopViewer('pointer', 'Mac', { ...noopCanvasSink })
    await paint(t.fake)
    old.accept()
    old.cancel()
    expect(t.sent).toEqual([])
    const current = t.accept('files')
    current()
    current()
    expect(t.sent).toEqual([clipFrame(2, 2)])
    expect(await t.transfers(2)).toBe(1)
  })

  it.each(['lock', 'view'])(
    'retires a pending file offer on %s and accepts a new offer once',
    async (way) => {
      const t = await fileSession()
      t.offer(2)
      const stale = t.accept('files')
      if (way === 'lock') t.lock(true)
      if (way === 'view')
        t.control({ type: 'mode.changed', viewerId: 'v', mode: 'view', activeController: null })
      expect(t.snapshot().clipboardNotice).toBeNull()
      if (way === 'lock') {
        t.lock(false)
        await paint(t.fake, 0, 20_000)
      }
      if (way === 'view')
        t.control({ type: 'mode.changed', viewerId: 'v', mode: 'control', activeController: null })
      stale()
      expect(await t.transfers(2)).toBe(0)
      t.offer(4)
      const current = t.accept('files')
      current()
      current()
      expect(t.sent.filter((frame) => frame[1] === 2)).toEqual([clipFrame(2, 4)])
      expect(await t.transfers(4)).toBe(1)
    },
  )

  for (const modifier of ['MetaLeft', 'ControlLeft'])
    it.each(['missing', 'late', 'click first', 'missed modifier'])(
      `finishes captured V before a click with ${modifier} (%s)`,
      async (order) => {
        const mac = modifier === 'MetaLeft'
        vi.stubGlobal('window', {
          kettu: { client: 'desktop', platform: mac ? 'darwin' : 'win32' },
        })
        const t = await paintedSession()
        t.control(imageSharing)
        const flags = (held: boolean) => ({
          ctrlKey: held && !mac,
          metaKey: held && mac,
          altKey: false,
          shiftKey: false,
        })
        const key = (action: 'down' | 'up', code: string, held = false) =>
          sendRemoteDesktopKeyEvent(
            'pointer',
            action,
            { code, ...flags(held) },
            { captureShortcuts: true },
          )
        key('down', modifier, true)
        key('down', 'KeyV', true)
        if (order === 'missing' || order === 'late') key('up', modifier)
        reconcileRemoteDesktopModifiers('pointer', flags(order === 'click first'))
        sendRemoteDesktopInput('pointer', click)
        sendRemoteDesktopInput('pointer', { ...click, action: 'up' })
        if (order === 'click first') key('up', modifier)
        key('down', 'KeyA')
        if (order !== 'missing') key('up', 'KeyV')
        key('up', 'KeyA')
        const released = expect.objectContaining({ code: modifier, action: 'up' })
        expect(t.inputs()).toEqual([
          expect.objectContaining({ code: modifier, action: 'down' }),
          ...['down', 'up'].map((action) => ({
            kind: 'key',
            code: 'KeyV',
            action,
            modifiers: [mac ? 'meta' : 'ctrl'],
          })),
          ...(order === 'click first' ? [] : [released]),
          click,
          { ...click, action: 'up' },
          ...(order === 'click first' ? [released] : []),
          expect.objectContaining({ code: 'KeyA', action: 'down' }),
          expect.objectContaining({ code: 'KeyA', action: 'up' }),
        ])
      },
    )
  // A browser on a Mac reports no key as released while ⌘ is down.
  describe('keys let go of during a ⌘ shortcut', () => {
    const meta = 'MetaLeft'
    async function typing(capture: boolean, platform = 'darwin') {
      vi.stubGlobal('window', { kettu: { client: 'desktop', platform } })
      const t = await paintedSession()
      let held = false
      const key = (action: 'down' | 'up', code: string, repeat = false) => {
        if (code === meta) held = action === 'down'
        sendRemoteDesktopKeyEvent(
          'pointer',
          action,
          { code, repeat, metaKey: held, ctrlKey: false, altKey: false, shiftKey: false },
          { captureShortcuts: capture },
        )
      }
      const sent = () =>
        t
          .inputs()
          .flatMap((event) => (event.kind === 'key' ? [`${event.code} ${event.action}`] : []))
      return { ...t, key, sent }
    }

    it.each([
      ['⌘ goes up', true],
      ['⌘ goes up', false],
      ['the pointer moves without ⌘', true],
      ['the pointer moves without ⌘', false],
      ['the next key comes without ⌘', false],
    ] as const)('releases them once %s (captured: %s)', async (when, capture) => {
      const t = await typing(capture)
      t.key('down', meta)
      t.key('down', 'KeyC')
      t.key('down', 'KeyX')
      const down = [...(capture ? [`${meta} down`] : []), 'KeyC down', 'KeyX down']
      expect(t.sent()).toEqual(down)
      const none = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }
      if (when === '⌘ goes up') t.key('up', meta)
      else reconcileRemoteDesktopModifiers('pointer', { ...none, metaKey: true })
      if (when === 'the pointer moves without ⌘') reconcileRemoteDesktopModifiers('pointer', none)
      if (when === 'the next key comes without ⌘')
        sendRemoteDesktopKeyEvent('pointer', 'down', { ...none, code: 'KeyA' })
      // Another key ends the wait. Otherwise one that is still down has time to repeat.
      const next = when === 'the next key comes without ⌘'
      if (next) expect(t.sent()).toEqual([...down, 'KeyX up', 'KeyC up', 'KeyA down'])
      else {
        down.push(...(capture ? [`${meta} up`] : []))
        await vi.advanceTimersByTimeAsync(399)
        expect(t.sent()).toEqual(down)
        await vi.advanceTimersByTimeAsync(1)
        expect(t.sent()).toEqual([...down, 'KeyC up', 'KeyX up'])
      }
      // One that was held longer still says so, and is not released twice.
      const sent = t.sent()
      t.key('up', meta)
      t.key('up', 'KeyC')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(t.sent()).toEqual(sent)
    })

    it('keeps a key down that was held before ⌘ or is still repeating after it', async () => {
      const t = await typing(false)
      t.key('down', 'ArrowDown')
      t.key('down', meta)
      t.key('down', 'ArrowDown', true)
      t.key('down', 'ArrowRight')
      for (let i = 0; i < 3; i++) t.key('down', 'ArrowRight', true)
      expect(t.sent().filter((sent) => sent.endsWith('up'))).toEqual([])
      t.fake.sent.length = 0
      t.key('up', meta)
      for (let i = 0; i < 2; i++) {
        await vi.advanceTimersByTimeAsync(300)
        t.key('down', 'ArrowRight', true)
      }
      await vi.advanceTimersByTimeAsync(1_000)
      t.key('up', 'ArrowRight')
      t.key('up', 'ArrowDown')
      expect(t.sent()).toEqual([
        'ArrowRight down',
        'ArrowRight down',
        'ArrowRight up',
        'ArrowDown up',
      ])
    })

    it('leaves each shortcut of a row alone until ⌘ goes up', async () => {
      const t = await typing(true)
      t.key('down', meta)
      for (const code of ['KeyC', 'ShiftLeft', 'KeyZ', 'KeyC']) t.key('down', code)
      expect(t.sent().filter((sent) => sent.endsWith('up'))).toEqual([])
      t.key('up', meta)
      await vi.advanceTimersByTimeAsync(400)
      expect(t.sent().slice(5)).toEqual([`${meta} up`, 'KeyC up', 'KeyZ up'])
      t.key('up', 'ShiftLeft')
      expect(t.sent().at(-1)).toBe('ShiftLeft up')
    })

    it('releases a pasted V that the browser handled first', async () => {
      const t = await typing(true)
      t.control(imageSharing)
      t.key('down', meta)
      t.key('down', 'KeyV')
      pasteIntoRemoteDesktop('pointer', '')
      expect(t.sent()).toEqual([`${meta} down`, 'KeyV down'])
      t.key('up', meta)
      await vi.advanceTimersByTimeAsync(400)
      expect(t.sent().slice(2)).toEqual([`${meta} up`, 'KeyV up'])
    })

    it.each(['the same key', 'a click', 'a wheel', 'its own release', 'leaving'])(
      'releases a key left down by ⌘ before %s, and only once',
      async (next) => {
        const t = await typing(false)
        t.key('down', meta)
        t.key('down', 'KeyC')
        t.key('up', meta)
        expect(t.sent()).toEqual(['KeyC down'])
        if (next === 'the same key') t.key('down', 'KeyC')
        if (next === 'a click')
          sendRemoteDesktopInput('pointer', { kind: 'mouseButton', button: 'left', action: 'down' })
        if (next === 'a wheel')
          sendRemoteDesktopInput('pointer', { kind: 'wheel', deltaX: 0, deltaY: 1 })
        if (next === 'its own release') t.key('up', 'KeyC')
        if (next === 'leaving') releaseRemoteDesktopInputs('pointer')
        const last = t
          .inputs()
          .slice(1)
          .map((event) => event.kind)
        expect(last).toEqual(
          next === 'the same key'
            ? ['key', 'key']
            : next === 'a click'
              ? ['key', 'mouseButton']
              : next === 'a wheel'
                ? ['key', 'wheel']
                : ['key'],
        )
        const again = next === 'the same key'
        if (again) t.key('up', 'KeyC')
        await vi.advanceTimersByTimeAsync(1_000)
        expect(t.sent()).toEqual([
          'KeyC down',
          'KeyC up',
          ...(again ? ['KeyC down', 'KeyC up'] : []),
        ])
      },
    )

    it('releases a key left down by ⌘ once an input method takes it over', async () => {
      const t = await typing(false)
      t.key('down', meta)
      t.key('down', 'KeyC')
      t.key('up', meta)
      await vi.advanceTimersByTimeAsync(300)
      const key = { code: 'KeyC', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }
      sendRemoteDesktopKeyEvent('pointer', 'down', { ...key, repeat: true, keyCode: 229 })
      expect(t.sent()).toEqual(['KeyC down', 'KeyC up'])
      sendRemoteDesktopKeyEvent('pointer', 'up', { ...key, isComposing: true })
      await vi.advanceTimersByTimeAsync(1_000)
      expect(t.sent()).toEqual(['KeyC down', 'KeyC up'])
    })

    it.each([{ isComposing: true }, { keyCode: 229 }])(
      'releases a key that is down there while an input method composes (%o)',
      async (ime) => {
        const t = await typing(true)
        t.key('down', 'ShiftLeft')
        t.key('down', 'KeyA')
        const none = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }
        for (const code of ['KeyB', 'KeyA', 'ShiftLeft', 'KeyA'])
          for (const action of ['down', 'up'] as const)
            if (code === 'KeyB' || action === 'up')
              sendRemoteDesktopKeyEvent('pointer', action, { ...none, ...ime, code })
        expect(t.sent()).toEqual(['ShiftLeft down', 'KeyA down', 'KeyA up', 'ShiftLeft up'])
      },
    )

    it.each([
      [true, true, 'leaving'],
      [true, false, 'leaving'],
      [false, false, 'leaving'],
      [true, true, 'unlocking'],
      [false, false, 'its release'],
    ])(
      'takes a held paste only with its first press (images %s, captured %s, %s)',
      async (images, capture, end) => {
        const t = await typing(capture)
        if (images) t.control(imageSharing)
        const v = (action: 'down' | 'up', repeat = false) =>
          sendRemoteDesktopKeyEvent(
            'pointer',
            action,
            { code: 'KeyV', repeat, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false },
            { captureShortcuts: capture },
          )
        expect(v('down', true)).toBe(true)
        expect(v('down')).toBe(false)
        expect(v('down', true)).toBe(false)
        if (end === 'leaving') releaseRemoteDesktopInputs('pointer')
        else if (end === 'its release') v('up')
        else {
          t.control({ type: 'notice', code: 'screen_locked', afterSeq: 1, message: '' })
          t.frame(2)
          await flushMicrotasks()
          expect(v('down')).toBe(false)
          t.control({ type: 'notice', code: 'screen_unlocked', message: '' })
        }
        expect(v('down', true)).toBe(true)
        expect(v('down')).toBe(false)
      },
    )

    it('waits for the release itself where browsers report it', async () => {
      const t = await typing(true, 'win32')
      t.key('down', meta)
      t.key('down', 'KeyC')
      t.key('up', meta)
      expect(t.sent()).toEqual([`${meta} down`, 'KeyC down', `${meta} up`])
      t.key('up', 'KeyC')
      expect(t.sent().at(-1)).toBe('KeyC up')
    })
  })

  it.each(['darwin', 'win32', 'linux'])(
    'leaves uncaptured paste repeats to the browser on %s',
    async (platform) => {
      vi.stubGlobal('window', { kettu: { client: 'desktop', platform } })
      const t = await paintedSession()
      const key = {
        code: 'KeyV',
        ctrlKey: platform !== 'darwin',
        metaKey: platform === 'darwin',
        altKey: false,
        shiftKey: false,
      }
      for (const repeat of [false, true, true, true])
        expect(sendRemoteDesktopKeyEvent('pointer', 'down', { ...key, repeat })).toBe(false)
      sendRemoteDesktopKeyEvent('pointer', 'up', key)
      expect(t.inputs()).toEqual([])
    },
  )

  it.each(['MetaLeft', 'ControlLeft'])(
    'forwards captured V before another key goes down with %s',
    async (modifier) => {
      const mac = modifier === 'MetaLeft'
      vi.stubGlobal('window', { kettu: { client: 'desktop', platform: mac ? 'darwin' : 'win32' } })
      const t = await paintedSession()
      t.control(imageSharing)
      const keys = [modifier, 'KeyV', 'KeyC']
      const key = (action: 'down' | 'up', code: string) => {
        const held = action === 'down' || code !== modifier
        sendRemoteDesktopKeyEvent(
          'pointer',
          action,
          { code, ctrlKey: held && !mac, metaKey: held && mac, altKey: false, shiftKey: false },
          { captureShortcuts: true },
        )
      }
      for (const code of keys) key('down', code)
      for (const code of ['KeyV', 'KeyC', modifier]) key('up', code)
      expect(t.inputs()).toEqual([
        ...keys.map((code) => expect.objectContaining({ code, action: 'down' })),
        ...['KeyV', 'KeyC', modifier].map((code) =>
          expect.objectContaining({ code, action: 'up' }),
        ),
      ])
    },
  )
  it.each(['darwin', 'win32'])(
    'restores captured V for text or absent paste events and blocks unavailable images on %s',
    async (platform) => {
      vi.stubGlobal('window', { kettu: { client: 'desktop', platform } })
      const t = await paintedSession()
      t.control(imageSharing)
      const v = (action: 'up' | 'down') =>
        sendRemoteDesktopKeyEvent(
          'pointer',
          action,
          {
            code: 'KeyV',
            ctrlKey: platform === 'win32',
            metaKey: platform === 'darwin',
            altKey: false,
            shiftKey: false,
          },
          { captureShortcuts: true },
        )
      expect(v('down')).toBe(false)
      pasteIntoRemoteDesktop('pointer', '', [
        new File(['bytes'], 'image.png', { type: 'image/png' }),
      ])
      v('up')
      expect(t.inputs()).toEqual([])
      expect(t.snapshot().clipboardNotice?.kind).toBe('imageUnavailable')
      t.fake.emit({ type: 'clip', viewerId: 'v', open: true })
      expect(v('down')).toBe(false)
      pasteIntoRemoteDesktop('pointer', 'local')
      v('up')
      expect(t.inputs()).toEqual(
        ['down', 'up'].map((action) => ({
          kind: 'key',
          action,
          code: 'KeyV',
          modifiers: [platform === 'darwin' ? 'meta' : 'ctrl'],
        })),
      )
      v('down')
      sendRemoteDesktopKeyEvent(
        'pointer',
        'up',
        {
          code: platform === 'darwin' ? 'MetaLeft' : 'ControlLeft',
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
        },
        { captureShortcuts: true },
      )
      v('up')
      v('down')
      pasteIntoRemoteDesktop('pointer', '')
      v('up')
      v('down')
      releaseRemoteDesktopInputs('pointer')
      v('up')
      expect(t.inputs()).toEqual(
        ['down', 'up', 'down', 'up', 'down', 'up'].map((action) =>
          expect.objectContaining({ action, code: 'KeyV' }),
        ),
      )
      expect(t.fake.sent.some((m) => m.type === 'clipboard')).toBe(false)
      t.fake.emit({ type: 'clip', viewerId: 'v', open: false })
      expect(v('down')).toBe(false)
      expect(t.inputs()).toHaveLength(6)
      disconnectRemoteDesktopSession('pointer')
    },
  )
  it('finishes receiving an image across a live display switch', async () => {
    const t = await paintedSession()
    const write = vi.fn(async () => {})
    t.fake.handle.writeClip = write
    t.control(imageSharing)
    t.fake.emit({ type: 'clip', viewerId: 'v', open: true })
    const offer = clipFrame(
      1,
      4,
      256,
      new TextEncoder().encode(
        JSON.stringify({ kind: 'image', mime: 'image/png', width: 1, height: 1 }),
      ),
    )
    t.fake.emit({ type: 'clip', viewerId: 'v', data: offer })
    await vi.advanceTimersByTimeAsync(510)
    expect(t.snapshot().clipboardNotice?.kind).toBe('progress')
    await selectRemoteDesktopDisplay('pointer', 1)
    expect(t.snapshot().clipboardNotice?.kind).toBe('progress')
    expect(t.fake.sent.filter((m) => m.type === 'session.selectDisplay')).toHaveLength(1)
    expect(write).toHaveBeenCalledTimes(1)
    const image = new Uint8Array(256)
    image.set(
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    )
    t.fake.emit({ type: 'clip', viewerId: 'v', data: clipFrame(3, 4, 0, image) })
    await vi.advanceTimersByTimeAsync(0)
    expect(t.snapshot().clipboardNotice?.kind).toBe('imageBlocked')
    t.control({ type: 'displays.changed', activeDisplayIndex: 1, displays: screens })
    t.frame(2, false, 1)
    await flushMicrotasks()
    sendRemoteDesktopInput('pointer', enter)
    expect(t.inputs()).toEqual([enter])
    disconnectRemoteDesktopSession('pointer')
  })

  it('drops pastes and input queued for a previous picture even after the next draw', async () => {
    const t = await paintedSession()
    const read = createDeferred<{ kind: 'private' }>()
    const clipboard = { read: vi.fn(() => read.promise), write: vi.fn() }
    vi.stubGlobal('window', { kettu: { remoteDesktop: { clipboard } } })
    t.control({
      type: 'session.ready',
      viewerId: 'v',
      mode: 'control',
      codec: 'jpeg',
      width: 800,
      height: 600,
      hardware: false,
      displays: screens,
      activeDisplayIndex: 0,
      clipboard: true,
    })
    pasteIntoRemoteDesktop('pointer', 'old')
    await flushMicrotasks()
    expect(clipboard.read).toHaveBeenCalledOnce()
    sendRemoteDesktopInput('pointer', click)
    sendRemoteDesktopInput('pointer', enter)
    await selectRemoteDesktopDisplay('pointer', 1)
    t.control({ type: 'displays.changed', activeDisplayIndex: 1, displays: screens })
    t.frame(2, false, 1)
    await flushMicrotasks()
    sendRemoteDesktopInput('pointer', { kind: 'text', text: 'new' })
    expect(t.inputs()).toEqual([{ kind: 'text', text: 'new' }])
    read.resolve({ kind: 'private' })
    await vi.advanceTimersByTimeAsync(0)
    expect(t.inputs()).toEqual([{ kind: 'text', text: 'new' }])
  })

  it.each(['text', 'private'] as const)(
    'cancels a paste and the Enter after it when the window is left while the clipboard is read (%s)',
    async (kind) => {
      const t = await paintedSession()
      const held = kind === 'text' ? { kind, text: 'old' } : { kind }
      const read = createDeferred<typeof held>()
      const clipboard = { read: vi.fn(() => read.promise), write: vi.fn() }
      vi.stubGlobal('window', { kettu: { remoteDesktop: { clipboard } } })
      t.control({ ...imageSharing, capabilities: [] })
      const sent = () =>
        t.fake.sent.flatMap((m): unknown[] =>
          m.type === 'input' ? [m.event] : m.type === 'clipboard' ? [m.text] : [],
        )
      const moved = { kind: 'mouseMove', x: 0.5, y: 0 } as const
      pasteIntoRemoteDesktop('pointer', 'old')
      for (const event of [enter, moved]) sendRemoteDesktopInput('pointer', event)
      await flushMicrotasks()
      expect(clipboard.read).toHaveBeenCalledOnce()
      expect(sent()).toEqual([])

      const { createRemotePointer } = await import('./remote-pointer')
      createRemotePointer('pointer').blur()
      read.resolve(held)
      fakeNow += 500
      await vi.advanceTimersByTimeAsync(500)
      expect(sent()).toEqual([])
      expect(t.fake.sent.at(-1)).toEqual({ type: 'input.releaseAll' })

      // Back in the window, only what is pasted now goes over.
      pasteIntoRemoteDesktop('pointer', 'new')
      sendRemoteDesktopInput('pointer', enter)
      await vi.advanceTimersByTimeAsync(0)
      expect(sent()).toEqual([kind === 'text' ? 'new' : { kind: 'text', text: 'new' }, enter])
    },
  )

  it.each([5000, 14000])(
    'recovers a static selection once at confirmation after %i ms',
    async (ms) => {
      const t = await paintedSession()
      await selectRemoteDesktopDisplay('pointer', 1)
      t.frame(2, false, 1)
      await vi.advanceTimersByTimeAsync(ms)
      t.fake.sent.length = 0
      const confirm = () =>
        t.control({ type: 'displays.changed', activeDisplayIndex: 1, displays: screens })
      confirm()
      confirm()
      expect(t.fake.sent.filter((m) => m.type === 'video.requestKeyframe')).toHaveLength(1)
      t.frame(3, false, 1)
      await vi.advanceTimersByTimeAsync(15000 - ms)
      expect(t.snapshot()).toMatchObject({ phase: 'live', hasFirstFrame: true })
    },
  )

  it.each(['jpeg', 'draw', 'h264'])(
    'retries a static picture after a throttled %s failure',
    async (failure) => {
      const t = cursorSession('control', true)
      await paint(t.fake)
      const drawFrame = vi.fn(() => failure !== 'draw')
      attachRemoteDesktopViewer('pointer', 'Mac', { ...noopCanvasSink, drawFrame })
      await selectRemoteDesktopDisplay('pointer', 1)
      await vi.advanceTimersByTimeAsync(5000)
      fakeNow += 5000
      t.fake.sent.length = 0
      const requests = () => t.fake.sent.filter((m) => m.type === 'video.requestKeyframe')
      t.control({ type: 'displays.changed', activeDisplayIndex: 1, displays: screens })
      expect(requests()).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(50)
      fakeNow += 50
      if (failure === 'h264') {
        let fail!: () => void
        vi.stubGlobal(
          'VideoDecoder',
          class {
            constructor(callbacks: VideoDecoderInit) {
              fail = () => callbacks.error(new DOMException('decoder failed'))
            }
            configure() {}
            close() {}
          },
        )
        t.fake.emit({ type: 'video', packet: { ...jpeg(1), kind: 'config' } })
        fail()
      } else {
        if (failure === 'jpeg')
          vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('bad jpeg')))
        t.frame(2, false, 1)
        await flushMicrotasks()
      }
      sendRemoteDesktopInput('pointer', click)
      expect(t.inputs()).toEqual([])
      expect(requests()).toHaveLength(1)
      fakeNow += 250
      await vi.advanceTimersByTimeAsync(250)
      expect(requests()).toHaveLength(2)
      drawFrame.mockReturnValue(true)
      await paint(t.fake, 1)
      sendRemoteDesktopInput('pointer', enter)
      expect(t.inputs()).toEqual([enter])
      await vi.advanceTimersByTimeAsync(10000)
      expect(t.snapshot()).toMatchObject({ phase: 'live', hasFirstFrame: true })
    },
  )

  it.each(['paint', 'select', 'disconnect', 'screen_locked', 'display_asleep'])(
    'retires a pending picture retry on %s',
    async (end) => {
      const t = await paintedSession()
      await selectRemoteDesktopDisplay('pointer', 1)
      t.control({ type: 'displays.changed', activeDisplayIndex: 1, displays: screens })
      vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('bad jpeg')))
      t.frame(2, false, 1)
      await flushMicrotasks()
      if (end === 'paint') await paint(t.fake, 1)
      else if (end === 'select') await selectRemoteDesktopDisplay('pointer', 0)
      else if (end === 'disconnect') disconnectRemoteDesktopSession('pointer')
      else if (end === 'screen_locked' || end === 'display_asleep')
        t.control({ type: 'notice', code: end, message: '' })
      fakeNow += 500
      await vi.advanceTimersByTimeAsync(500)
      expect(t.fake.sent.filter((m) => m.type === 'video.requestKeyframe')).toHaveLength(1)
    },
  )

  it.each(['ready', 'list', 'empty'])(
    'recovers from no display at 14s (%s first)',
    async (first) => {
      const t = await paintedSession()
      await selectRemoteDesktopDisplay('pointer', 1)
      t.control({ type: 'notice', code: 'no_active_display', message: '' })
      await vi.advanceTimersByTimeAsync(14000)
      t.fake.sent.length = 0
      const ready = () =>
        t.control({
          type: 'session.ready',
          viewerId: 'v',
          mode: 'control',
          codec: 'jpeg',
          hardware: false,
          width: 800,
          height: 600,
          displays: first === 'empty' ? [] : screens,
          activeDisplayIndex: 1,
        })
      const changed = () =>
        t.control({ type: 'displays.changed', activeDisplayIndex: 1, displays: screens })
      for (const notify of first === 'list' ? [changed, ready] : [ready, changed]) notify()
      expect(t.snapshot().notice).toBeNull()
      expect(t.fake.sent.filter((m) => m.type === 'video.requestKeyframe')).toHaveLength(1)
      expect(t.snapshot().hasFirstFrame).toBe(false)
      await paint(t.fake, 1)
      await vi.advanceTimersByTimeAsync(1000)
      expect(t.snapshot()).toMatchObject({ phase: 'live', hasFirstFrame: true })
    },
  )

  it('follows a selected display ID to a new index without admitting its replacement', async () => {
    const t = await paintedSession()
    const report = (activeDisplayIndex: number, displays: typeof screens) =>
      t.control({ type: 'displays.changed', activeDisplayIndex, displays })
    report(0, screens)
    await selectRemoteDesktopDisplay('pointer', 1)
    const reordered = [screen(0), screen(1, 3), screen(2, 1)]
    report(1, reordered)
    t.frame(2, false, 1)
    await flushMicrotasks()
    expect(t.snapshot().hasFirstFrame).toBe(false)
    report(2, reordered)
    t.frame(3, false, 2)
    await flushMicrotasks()
    expect(t.snapshot()).toMatchObject({ activeDisplayIndex: 2, hasFirstFrame: true })
  })

  it('also sends browser-reserved shortcuts on the legacy RPC transport', async () => {
    const t = await rpcDisplaySession()
    sendRemoteDesktopShortcut('rpc', { code: 'KeyW', modifiers: ['meta'] }, 'mac')
    await flushMicrotasks()
    expect(t.inputs()).toEqual(
      ['MetaLeft', 'KeyW', 'KeyW', 'MetaLeft'].map((code, i) => [
        'rpc',
        'remoteDesktop.input',
        {
          viewerId: 'rpc',
          event: {
            kind: 'key',
            code,
            action: i < 2 ? 'down' : 'up',
            modifiers: i === 3 ? [] : ['meta'],
          },
        },
      ]),
    )
    disconnectRemoteDesktopSession('rpc')
  })

  it.each(['binary', 'rpc'])(
    'blocks Mac Ctrl on %s until the host confirms literal input',
    async (route) => {
      const live = route === 'rpc' ? await rpcDisplaySession() : await paintedSession()
      const id = route === 'rpc' ? 'rpc' : 'pointer'
      for (const code of ['Space', 'KeyW'])
        sendRemoteDesktopShortcut(id, { code, modifiers: ['ctrl'] }, 'mac')
      await flushMicrotasks()
      expect(live.inputs()).toEqual([])
      const physical = {
        code: 'KeyC',
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      }
      sendRemoteDesktopKeyEvent(id, 'down', physical)
      sendRemoteDesktopKeyEvent(id, 'up', physical)
      await flushMicrotasks()
      const eventOf = (input: unknown) => (Array.isArray(input) ? input[2].event : input)
      expect(live.inputs().map(eventOf)).toEqual(
        ['down', 'up'].map((action) => ({
          kind: 'key',
          action,
          code: 'KeyC',
          modifiers: ['ctrl'],
        })),
      )
      disconnectRemoteDesktopSession(id)
      const next =
        route === 'rpc' ? await rpcDisplaySession(['input.literal']) : await paintedSession()
      if ('ready' in next) next.ready(['input.literal'])
      for (const code of ['Space', 'KeyW'])
        sendRemoteDesktopShortcut(id, { code, modifiers: ['ctrl'] }, 'mac')
      await flushMicrotasks()
      expect(next.inputs().map(eventOf)).toEqual(
        ['Space', 'KeyW'].flatMap((code) => [
          { kind: 'key', code: 'ControlLeft', action: 'down', modifiers: ['ctrl'], literal: true },
          { kind: 'key', code, action: 'down', modifiers: ['ctrl'], literal: true },
          { kind: 'key', code, action: 'up', modifiers: ['ctrl'], literal: true },
          { kind: 'key', code: 'ControlLeft', action: 'up', modifiers: [], literal: true },
        ]),
      )
      disconnectRemoteDesktopSession(id)
    },
  )

  async function rpcDisplaySession(capabilities: string[] = []) {
    const first = createDeferred<unknown>()
    const back = createDeferred<unknown>()
    const replies = [first, back]
    let emit!: (event: RemoteDesktopEvent) => void
    const request = vi.fn(async (_host: string | null, method: string) => {
      if (method === 'remoteDesktop.open')
        return {
          viewerId: 'rpc',
          capabilities,
          mode: 'control',
          codec: 'jpeg',
          displays: screens,
          activeDisplayIndex: 0,
          width: 800,
          height: 600,
        }
      if (method === 'remoteDesktop.selectDisplay') return replies.shift()!.promise
      return { ok: true }
    })
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => null,
      request: request as never,
      subscribe: (_, listen) => {
        emit = listen
        return () => {}
      },
      supportsWebCodecs: () => false,
      now: () => fakeNow,
      monotonicMs: () => fakeNow,
      idleSuspendMs: 300_000,
    })
    vi.stubGlobal('createImageBitmap', async () => ({ width: 800, height: 600, close() {} }))
    const drawFrame = vi.fn(() => true)
    attachRemoteDesktopViewer('rpc', 'Mac', { ...noopCanvasSink, drawFrame })
    await flushMicrotasks()
    const report = (activeDisplayIndex: number, displays = screens) =>
      emit({
        type: 'remoteDesktop.displays',
        viewerId: 'rpc',
        displays,
        activeDisplayIndex,
      })
    const sleep = () =>
      emit({ type: 'remoteDesktop.notice', viewerId: 'rpc', code: 'display_asleep', message: '' })
    const frame = (displayIndex: number, timestampUs = 1000, seq = 1) =>
      emit({
        type: 'remoteDesktop.frame',
        viewerId: 'rpc',
        kind: 'jpeg',
        displayIndex,
        seq,
        width: 800,
        height: 600,
        cursorIncluded: true,
        hardwareEncoded: false,
        timestampUs,
        data: new Uint8Array([1]),
      })
    const snapshot = () => useRemoteDesktopSessionsStore.getState().byKey.rpc!
    frame(0)
    await flushMicrotasks()
    const inputs = () => request.mock.calls.filter(([, method]) => method === 'remoteDesktop.input')
    const status = (displays: typeof screens) =>
      emit({ type: 'remoteDesktop.status', status: makeStatus({ displays }) })
    return {
      first,
      back,
      replies,
      request,
      report,
      frame,
      snapshot,
      inputs,
      status,
      drawFrame,
      emit,
      sleep,
    }
  }

  it.each(['list first', 'sleep first'])(
    'allows wake on a legacy status with no displays (%s)',
    async (order) => {
      const t = await rpcDisplaySession()
      if (order === 'sleep first') t.sleep()
      t.status([])
      if (order === 'list first') t.sleep()
      t.emit({ type: 'remoteDesktop.notice', viewerId: 'rpc', code: 'screen_locked', message: '' })
      await vi.advanceTimersByTimeAsync(20_000)
      expect(t.snapshot().notice?.code).toBe('display_asleep')
      sendRemoteDesktopInput('rpc', enter)
      expect(t.inputs()).toEqual([
        ['rpc', 'remoteDesktop.input', { viewerId: 'rpc', event: enter }],
      ])
    },
  )

  it('uses the viewer boundary for RPC notices and acknowledges discarded frames', async () => {
    const t = await rpcDisplaySession()
    t.emit({
      type: 'remoteDesktop.notice',
      viewerId: 'rpc',
      code: 'screen_locked',
      afterSeq: 3,
      message: '',
    })
    t.frame(0, 1000, 2)
    await flushMicrotasks()
    t.frame(0, 9000, 3)
    await flushMicrotasks()
    expect(t.drawFrame).toHaveBeenCalledOnce()
    expect(t.snapshot().locked).toBe('dark')
    expect(t.request).toHaveBeenCalledWith(
      'rpc',
      'remoteDesktop.ack',
      expect.objectContaining({ seq: 3 }),
    )
    t.frame(0, 1000, 4)
    await flushMicrotasks()
    expect(t.drawFrame).toHaveBeenCalledTimes(2)
    expect(t.snapshot().locked).toBe('pictured')
  })

  it.each(['binary', 'rpc'])(
    'keeps delayed pre-sleep pictures from enabling clicks over %s',
    async (lane) => {
      const t = lane === 'binary' ? await paintedSession() : await rpcDisplaySession()
      const host = lane === 'binary' ? 'pointer' : 'rpc'
      const picture = async (timestampUs: number) => {
        if ('fake' in t) t.fake.emit({ type: 'video', packet: { ...jpeg(0), timestampUs } })
        else t.frame(0, timestampUs)
        await flushMicrotasks()
        sendRemoteDesktopInput(host, click)
      }
      fakeNow += 100
      if ('control' in t) t.control({ type: 'notice', code: 'display_asleep', message: '' })
      else t.sleep()
      for (const [delay, capture] of [
        [3000, 50_000],
        [1, 60_000],
      ] as const) {
        fakeNow += delay
        await vi.advanceTimersByTimeAsync(delay)
        await picture(capture)
        expect(t.inputs()).toEqual([])
        expect(t.snapshot()).toMatchObject({
          hasFirstFrame: false,
          notice: { code: 'display_asleep' },
        })
      }
      await picture(3_100_000)
      expect(t.inputs()).toHaveLength(1)
      expect(t.snapshot()).toMatchObject({ hasFirstFrame: true, notice: null })
    },
  )

  it.each(['receipt', 'report', 'new index only'])(
    'restores a painted display by ID after its index is reused (%s)',
    async (source) => {
      const { first, back, report, status, frame, inputs, snapshot } = await rpcDisplaySession()
      const select = selectRemoteDesktopDisplay('rpc', 1)
      if (source === 'report') report(1)
      first.resolve({ activeDisplayIndex: 1, display: screen(1) })
      await select
      frame(1)
      await flushMicrotasks()
      expect(snapshot().hasFirstFrame).toBe(true)
      status([screen(0), screen(1, 3), screen(2, 1)])
      const returning = selectRemoteDesktopDisplay('rpc', 0)
      back.reject(new Error('failed'))
      await returning
      if (source !== 'new index only') {
        frame(1)
        await flushMicrotasks()
        sendRemoteDesktopInput('rpc', click)
        expect.soft(inputs()).toEqual([])
      }
      frame(2)
      await flushMicrotasks()
      sendRemoteDesktopInput('rpc', enter)
      await vi.advanceTimersByTimeAsync(15000)
      expect(snapshot()).toMatchObject({
        phase: 'live',
        activeDisplayIndex: 2,
        hasFirstFrame: true,
      })
      expect(inputs()).toMatchObject([['rpc', 'remoteDesktop.input', { event: enter }]])
    },
  )

  it.each(['paint', 'timeout'])(
    'reselects a moved receipt on a legacy host without extending the deadline (%s)',
    async (end) => {
      const { first, back, request, status, frame, inputs, snapshot } = await rpcDisplaySession()
      const select = selectRemoteDesktopDisplay('rpc', 1)
      first.resolve({ activeDisplayIndex: 1 })
      await select
      fakeNow += 14000
      await vi.advanceTimersByTimeAsync(14000)
      const moved = [screen(0), screen(1, 3), screen(2, 1)]
      status(moved)
      status(moved)
      frame(1)
      frame(2)
      await flushMicrotasks()
      sendRemoteDesktopInput('rpc', click)
      expect(inputs()).toEqual([])
      expect(
        request.mock.calls.filter(([, method]) => method === 'remoteDesktop.selectDisplay'),
      ).toMatchObject([
        ['rpc', 'remoteDesktop.selectDisplay', { displayIndex: 1 }],
        ['rpc', 'remoteDesktop.selectDisplay', { displayIndex: 2 }],
      ])
      back.resolve({ activeDisplayIndex: 2, display: screen(2, 1) })
      await flushMicrotasks()
      if (end === 'paint') frame(2)
      fakeNow += 1000
      await vi.advanceTimersByTimeAsync(1000)
      if (end === 'timeout') expect(snapshot().viewerError?.code).toBe('frame_timeout')
      else
        expect(snapshot()).toMatchObject({
          phase: 'live',
          activeDisplayIndex: 2,
          hasFirstFrame: true,
        })
    },
  )

  it.each(['queued', 'sequential', 'repeated old report', 'during return', 'during queued return'])(
    'waits for the actual screen after a failed return on a reporting host (%s)',
    async (order) => {
      const { first, back, replies, report, status, frame, inputs, snapshot } =
        await rpcDisplaySession()
      report(0)
      const select = selectRemoteDesktopDisplay('rpc', 1)
      first.resolve({ activeDisplayIndex: 1, display: screen(1) })
      if (order !== 'queued' && order !== 'during queued return') await select
      if (order === 'repeated old report') report(0)
      const returning = selectRemoteDesktopDisplay('rpc', 0)
      await flushMicrotasks()
      if (order === 'during return' || order === 'during queued return') {
        expect(replies).toHaveLength(0)
        report(0)
        frame(0)
        await flushMicrotasks()
        sendRemoteDesktopInput('rpc', click)
        expect(inputs()).toEqual([])
        expect(snapshot().hasFirstFrame).toBe(false)
      }
      back.reject(new Error('failed'))
      await Promise.all([select, returning])
      status(screens)
      if (order === 'repeated old report') report(0)
      for (const index of [0, 1]) {
        frame(index)
        await flushMicrotasks()
        sendRemoteDesktopInput('rpc', click)
      }
      expect(inputs()).toEqual([])
      report(1)
      sendRemoteDesktopInput('rpc', click)
      expect(inputs()).toEqual([])
      frame(1)
      await flushMicrotasks()
      sendRemoteDesktopInput('rpc', enter)
      expect(snapshot()).toMatchObject({ activeDisplayIndex: 1, hasFirstFrame: true })
      expect(inputs()).toMatchObject([['rpc', 'remoteDesktop.input', { event: enter }]])
    },
  )

  it('keeps a report that arrived before the queued write completed', async () => {
    const { first, back, report, frame, inputs } = await rpcDisplaySession()
    report(0)
    const select = selectRemoteDesktopDisplay('rpc', 1)
    const returning = selectRemoteDesktopDisplay('rpc', 0)
    report(1)
    first.resolve({ activeDisplayIndex: 1 })
    await flushMicrotasks()
    back.reject(new Error('failed'))
    await Promise.all([select, returning])
    frame(1)
    await flushMicrotasks()
    sendRemoteDesktopInput('rpc', enter)
    expect(inputs()).toMatchObject([['rpc', 'remoteDesktop.input', { event: enter }]])
  })

  it.each(['empty', 'full', 'index-only receipt', 'before paint'])(
    'restores the status replacement after a failed selection (%s)',
    async (source) => {
      const { first, back, report, frame, snapshot, inputs, status } = await rpcDisplaySession()
      const select = selectRemoteDesktopDisplay('rpc', 1)
      if (source !== 'index-only receipt') report(1, source === 'empty' ? [] : screens)
      first.resolve({ activeDisplayIndex: 1 })
      await select
      frame(1)
      await flushMicrotasks()
      expect(snapshot().hasFirstFrame).toBe(true)

      status([screen(0), screen(1, 2)])
      expect.soft(snapshot().hasFirstFrame).toBe(false)
      if (source !== 'before paint') {
        frame(1)
        await flushMicrotasks()
        expect(snapshot().hasFirstFrame).toBe(true)
      }
      const returning = selectRemoteDesktopDisplay('rpc', 0)
      back.reject(new Error('failed'))
      await returning
      expect.soft(snapshot()).toMatchObject({ activeDisplayIndex: 1, hasFirstFrame: false })
      frame(0)
      await flushMicrotasks()
      sendRemoteDesktopInput('rpc', click)
      expect(inputs()).toEqual([])
      frame(1)
      await flushMicrotasks()
      sendRemoteDesktopInput('rpc', enter)
      await vi.advanceTimersByTimeAsync(15000)
      expect(snapshot()).toMatchObject({
        phase: 'live',
        activeDisplayIndex: 1,
        hasFirstFrame: true,
      })
      expect(inputs()).toMatchObject([['rpc', 'remoteDesktop.input', { event: enter }]])
    },
  )

  it.each(['receipt', 'report'])(
    'retires a display removed during decoding after a %s',
    async (source) => {
      const { first, frame, report, inputs, status, snapshot, drawFrame } =
        await rpcDisplaySession()
      const select = selectRemoteDesktopDisplay('rpc', 1)
      if (source === 'report') report(1)
      first.resolve({ activeDisplayIndex: 1, display: screen(1) })
      await select
      drawFrame.mockClear()
      const old = { width: 800, height: 600, close: vi.fn() }
      const decoding = createDeferred<typeof old>()
      const decode = vi.fn().mockReturnValueOnce(decoding.promise).mockResolvedValue(old)
      vi.stubGlobal('createImageBitmap', decode)
      frame(1)
      expect(decode).toHaveBeenCalledOnce()
      status([screen(0)])
      decoding.resolve(old)
      await flushMicrotasks()
      frame(1)
      await flushMicrotasks()
      sendRemoteDesktopInput('rpc', enter)
      expect.soft(drawFrame).not.toHaveBeenCalled()
      expect.soft(snapshot().hasFirstFrame).toBe(false)
      expect(inputs()).toEqual([])
      report(0, [screen(0)])
      frame(0)
      await flushMicrotasks()
      sendRemoteDesktopInput('rpc', enter)
      expect(inputs()).toHaveLength(1)
      expect(snapshot()).toMatchObject({ activeDisplayIndex: 0, hasFirstFrame: true })
    },
  )

  it.each(['queued return', 'status during return', 'index-only receipt', 'unchanged display'])(
    'checks the identity of a decoding rollback frame before enabling input (%s)',
    async (scenario) => {
      const { first, back, replies, frame, snapshot, inputs, status, drawFrame } =
        await rpcDisplaySession()
      const wheel = wheelCanvas('darwin', 'darwin', 1, 'rpc')
      const unchanged = scenario === 'unchanged display'
      const queued = scenario === 'queued return' || unchanged
      const receipt = {
        activeDisplayIndex: 1,
        ...(scenario === 'index-only receipt' ? {} : { display: screen(1) }),
      }
      const select = selectRemoteDesktopDisplay('rpc', 1)
      if (!queued) {
        first.resolve(receipt)
        await select
      }
      const returning = selectRemoteDesktopDisplay('rpc', 0)
      if (queued) {
        expect(replies).toHaveLength(1)
        first.resolve(receipt)
        await flushMicrotasks()
      }
      expect(replies).toHaveLength(0)
      if (scenario === 'status during return') status(screens)
      back.reject(new Error('failed'))
      await Promise.all([select, returning])
      expect(snapshot()).toMatchObject({ activeDisplayIndex: 1, hasFirstFrame: false })

      drawFrame.mockClear()
      const old = { width: 800, height: 600, close: vi.fn() }
      const fresh = { width: 800, height: 600, close: vi.fn() }
      const decoding = createDeferred<typeof old>()
      const decode = vi.fn().mockReturnValueOnce(decoding.promise).mockResolvedValue(fresh)
      vi.stubGlobal('createImageBitmap', decode)
      frame(1)
      expect(decode).toHaveBeenCalledOnce()
      // B is still at index 1, or it has gone and A has taken its index.
      status([screen(0, 2), screen(1, unchanged ? 1 : 0)])
      decoding.resolve(old)
      await flushMicrotasks()
      expect(old.close).toHaveBeenCalledOnce()
      if (!unchanged) {
        sendRemoteDesktopInput('rpc', enter)
        wheel(10)
        await vi.advanceTimersByTimeAsync(16)
        expect.soft(drawFrame).not.toHaveBeenCalled()
        expect.soft(snapshot()).toMatchObject({ activeDisplayIndex: 1, hasFirstFrame: false })
        expect(inputs()).toEqual([])
        frame(1)
        await flushMicrotasks()
      }
      expect(drawFrame).toHaveBeenCalledOnce()
      expect(drawFrame).toHaveBeenCalledWith(unchanged ? old : fresh, 800, 600)
      expect(snapshot()).toMatchObject({ activeDisplayIndex: 1, hasFirstFrame: true })
      sendRemoteDesktopInput('rpc', enter)
      wheel(20)
      await vi.advanceTimersByTimeAsync(16)
      expect(inputs()).toMatchObject([
        ['rpc', 'remoteDesktop.input', { event: enter }],
        ['rpc', 'remoteDesktop.input', { event: { kind: 'wheel', deltaY: 20 } }],
      ])
    },
  )

  it.each(['late removal', 'late reuse', 'reported removal', 'moved before return', 'only screen'])(
    'allows input only on the surviving display after a failed return (%s)',
    async (scenario) => {
      const { first, back, report, frame, snapshot, inputs, status } = await rpcDisplaySession()
      const wheel = wheelCanvas('darwin', 'darwin', 1, 'rpc')
      if (scenario === 'only screen') report(0)
      const select = selectRemoteDesktopDisplay('rpc', 1)
      first.resolve({ activeDisplayIndex: 1, display: screen(1) })
      await select
      const moved = scenario === 'moved before return'
      if (moved) status([screen(0), screen(1, 3), screen(2, 1)])
      if (scenario === 'reported removal') report(1)
      const returning = selectRemoteDesktopDisplay('rpc', 0)
      if (scenario === 'reported removal') status([screen(0)])
      if (scenario === 'only screen') report(0, [screen(0)])
      back.reject(new Error('failed'))
      await returning
      if (scenario === 'late removal') status([screen(0)])
      if (scenario === 'late reuse') {
        frame(1)
        status([screen(0), screen(1, 2)])
        await flushMicrotasks()
      }
      const activeDisplayIndex = moved ? 2 : 0
      for (const index of moved ? [0, 1] : [1]) {
        frame(index)
        await flushMicrotasks()
        wheel(10)
        await vi.advanceTimersByTimeAsync(16)
        expect(inputs()).toEqual([])
        expect(snapshot()).toMatchObject({ activeDisplayIndex, hasFirstFrame: false })
      }
      frame(activeDisplayIndex)
      await flushMicrotasks()
      wheel(20)
      await vi.advanceTimersByTimeAsync(16)
      expect(inputs()).toMatchObject([['rpc', 'remoteDesktop.input', { event: { deltaY: 20 } }]])
      await vi.advanceTimersByTimeAsync(15000)
      expect(snapshot()).toMatchObject({ phase: 'live', activeDisplayIndex, hasFirstFrame: true })
    },
  )

  it('invalidates a drawn rollback when the new list identifies neither display', async () => {
    const { first, back, report, frame, snapshot, inputs, status } = await rpcDisplaySession()
    const select = selectRemoteDesktopDisplay('rpc', 1)
    first.resolve({ activeDisplayIndex: 1, display: screen(1) })
    await select
    const returning = selectRemoteDesktopDisplay('rpc', 0)
    back.reject(new Error('failed'))
    await returning
    frame(1)
    await flushMicrotasks()
    expect(snapshot().hasFirstFrame).toBe(true)
    const replacement = [screen(0, 2)]
    status(replacement)
    frame(1)
    await flushMicrotasks()
    sendRemoteDesktopInput('rpc', enter)
    expect(inputs()).toEqual([])
    expect(snapshot().hasFirstFrame).toBe(false)
    report(0, replacement)
    frame(0)
    await flushMicrotasks()
    sendRemoteDesktopInput('rpc', enter)
    expect(inputs()).toHaveLength(1)
  })

  it.each([
    'failure',
    'receipt failure',
    'queued failure',
    'removed',
    'only remaining',
    'reused',
    'reports',
    'receipts',
    'sequential',
    'independent',
  ])(
    'keeps host reports separate from RPC receipts during rapid display reversals (%s)',
    async (scenario) => {
      const lostDisplay = ['removed', 'only remaining', 'reused'].includes(scenario)
      const queuedFailure = scenario === 'queued failure' || lostDisplay
      const rollback = scenario === 'receipt failure' || queuedFailure
      const failed = scenario === 'failure' || rollback
      const { first, back, replies, request, report, frame, snapshot, inputs, status } =
        await rpcDisplaySession()
      const wheel = rollback ? wheelCanvas('darwin', 'darwin', 1, 'rpc') : undefined
      if (scenario === 'independent') report(0)
      const a = selectRemoteDesktopDisplay('rpc', 1)
      if (scenario === 'sequential' || scenario === 'receipt failure') {
        first.resolve({ activeDisplayIndex: 1, display: screen(1) })
        await a
      }
      const b = selectRemoteDesktopDisplay('rpc', 0)
      if (scenario === 'receipts' || queuedFailure) {
        expect(replies).toHaveLength(1)
        first.resolve({ activeDisplayIndex: 1, display: screen(1) })
      }
      if (scenario === 'receipts' || scenario === 'sequential' || rollback) {
        await flushMicrotasks()
        expect(replies).toHaveLength(0)
        if (lostDisplay) {
          const displays = scenario === 'reused' ? [screen(0), screen(1, 2)] : [screen(0)]
          status(displays)
        }
        frame(0)
        frame(1)
        await flushMicrotasks()
        expect(snapshot()).toMatchObject({ activeDisplayIndex: 0, hasFirstFrame: false })
      }
      if (scenario === 'receipts' || scenario === 'sequential') {
        back.resolve({ activeDisplayIndex: 0, display: screen(0) })
        await Promise.all([a, b])
        await flushMicrotasks()
        frame(0)
        await flushMicrotasks()
        await vi.advanceTimersByTimeAsync(15000)
        expect(snapshot()).toMatchObject({
          phase: 'live',
          activeDisplayIndex: 0,
          hasFirstFrame: true,
        })
        return
      }
      if (failed) {
        if (scenario === 'failure') report(1)
        back.reject(new Error('failed'))
      } else back.resolve({ activeDisplayIndex: 0, display: screen(0) })
      await b
      if (!rollback) first.resolve({ activeDisplayIndex: 1, display: screen(1) })
      await a
      if (scenario === 'independent') {
        frame(0)
        await flushMicrotasks()
        expect(snapshot().hasFirstFrame).toBe(false)
      }
      if (!failed) {
        report(1)
        expect(snapshot().activeDisplayIndex).toBe(0)
        frame(1)
        await flushMicrotasks()
        expect(snapshot().hasFirstFrame).toBe(false)
        report(0)
      }
      const activeDisplayIndex = failed && !lostDisplay ? 1 : 0
      if (wheel && scenario !== 'only remaining') {
        frame(lostDisplay ? 1 : 0)
        await flushMicrotasks()
        wheel(10)
        await vi.advanceTimersByTimeAsync(16)
        expect(inputs()).toEqual([])
        expect(snapshot()).toMatchObject({ activeDisplayIndex, hasFirstFrame: false })
      }
      frame(activeDisplayIndex)
      await flushMicrotasks()
      if (scenario === 'only remaining') {
        await vi.advanceTimersByTimeAsync(15000)
        expect(snapshot().phase).toBe('live')
      }
      expect(snapshot()).toMatchObject({ activeDisplayIndex, hasFirstFrame: true })
      if (wheel) {
        wheel(20)
        await vi.advanceTimersByTimeAsync(16)
        expect(inputs()).toMatchObject([['rpc', 'remoteDesktop.input', { event: { deltaY: 20 } }]])
      }
      expect(
        request.mock.calls.filter(([, method]) => method === 'remoteDesktop.requestKeyframe'),
      ).toHaveLength(scenario === 'receipt failure' ? 2 : 1)
    },
  )

  it('sets the native cursor for all six shapes without showing a second pointer', async () => {
    const t = cursorSession()
    t.frame(1)
    await Promise.resolve()
    const before = t.snapshot()
    for (const [shape, css] of [
      ['pointingHand', 'pointer'],
      ['ibeam', 'text'],
      ['crosshair', 'crosshair'],
      ['resizeHorizontal', 'ew-resize'],
      ['resizeVertical', 'ns-resize'],
      ['arrow', 'default'],
    ] as const) {
      t.control({ ...t.state, shape })
      expect(t.style.cursor).toBe(css)
      expect(t.snapshot().cursor.visible).toBe(false)
      expect(t.snapshot()).toBe(before)
    }
    t.frame(2, true)
    expect(t.style.cursor).toBe('')
    expect(t.open).toHaveBeenCalledWith('pointer', expect.objectContaining({ cursorImages: true }))
  })

  it('uses only negotiated PNG cursors with matching ids, sizes and point hotspots', async () => {
    const t = cursorSession()
    vi.stubGlobal('CSS', { supports: () => true })
    t.frame(1)
    await Promise.resolve()
    const state = { ...t.state, image: cursorImage.id }
    t.control(state)
    expect(t.style.cursor).toBe('pointer')
    for (const bad of [
      { png: 'PHN2Zz4=' },
      { png: cursorImage.png.slice(0, -4) },
      { png: 'x'.repeat(49152) },
      { png: cursorImage.png.replace('gukL', 'bbbb') },
      { hotX: -1 },
      { hotY: 4 },
      { width: 129 },
      { width: 8 },
      { height: 0 },
      { hotY: 1.5 },
      { id: '1234567890abcdeF' },
      { id: '0000000000000000' },
    ]) {
      t.control({ ...cursorImage, ...bad })
      t.control(state)
      expect(t.style.cursor).toBe('pointer')
    }
    t.control(cursorImage)
    const url = `url("data:image/png;base64,${cursorImage.png}")`
    expect(t.style.cursor).toBe(`image-set(${url} 2x) 1 2, pointer`)
    vi.stubGlobal('CSS', { supports: () => false })
    t.control({ ...state, shape: 'arrow' })
    expect(t.style.cursor).toBe('default')
    vi.stubGlobal('CSS', { supports: () => true })
    for (let i = 1; i <= 64; i++)
      t.control({ ...cursorImage, id: i.toString(16).padStart(16, '0') })
    t.control(state)
    expect(t.style.cursor).toBe('pointer')
    t.ready()
    t.control(cursorImage)
    t.control(state)
    expect(t.style.cursor).toBe('pointer')
  })

  it('uses a plain cursor URL only for 1x images without image-set support', async () => {
    const t = cursorSession()
    vi.stubGlobal('CSS', { supports: (_: string, value: string) => value.startsWith('url') })
    t.frame(1)
    await Promise.resolve()
    const single = { ...cursorImage, id: 'fedcba9876543210', width: 8, height: 8 }
    t.control(single)
    t.control({ ...t.state, image: single.id })
    expect(t.style.cursor).toBe(`url("data:image/png;base64,${single.png}") 1 2, pointer`)
    t.control(cursorImage)
    t.control({ ...t.state, image: cursorImage.id })
    expect(t.style.cursor).toBe('pointer')
  })

  it('positions the hand and a custom cursor by their hotspots while watching', async () => {
    const t = cursorSession('view')
    t.frame(1)
    await Promise.resolve()
    t.control(t.state)
    expect(t.style.cursor).toBe('')
    expect(t.snapshot().cursor).toMatchObject({
      shape: 'pointingHand',
      visible: true,
      transform: 'translate(25%, 75%) translate(-8px, -2px)',
    })
    t.control({ ...t.state, image: cursorImage.id })
    t.control(cursorImage)
    expect(t.snapshot().cursor).toMatchObject({
      picture: cursorImage,
      transform: 'translate(25%, 75%) translate(-1px, -2px)',
    })
    t.control({ ...t.state, x: 0.5, visible: false })
    expect(t.snapshot().cursor.visible).toBe(false)
  })

  it('publishes watched motion and resumes at the latest point', async () => {
    const t = cursorSession('view')
    t.frame(1)
    await flushMicrotasks()
    t.control(t.state)
    const before = t.snapshot()
    t.control({ ...t.state, x: 0.5 })
    expect(t.snapshot().cursor.transform).toBe('translate(50%, 75%) translate(-8px, -2px)')
    t.control(t.state)
    expect(t.snapshot().cursor.transform).toBe(before.cursor.transform)
    t.control({ ...t.state, x: 0.75 })
    expect(t.snapshot().cursor.x).toBe(0.75)
    detachRemoteDesktopViewer('pointer')
    attachRemoteDesktopViewer('pointer', 'Mac', noopCanvasSink, { initialMode: 'view' })
    expect(t.snapshot().cursor.x).toBe(0.75)
    t.control({ ...t.state, shape: 'ibeam' })
    expect(t.snapshot().cursor.shape).toBe('ibeam')
  })

  async function besideWindow(handover = true) {
    const sent: DisplayAction[] = []
    let update: (value: DisplayUpdate) => void = () => {}
    vi.stubGlobal('window', {
      kettu: {
        displayWindows: {
          send: (action: DisplayAction) => sent.push(action),
          subscribe: (listener: typeof update) => {
            update = listener
            return () => {}
          },
        },
      },
    })
    const t = cursorSession('view')
    t.ready(['session.controlFrom'])
    if (handover)
      attachRemoteDesktopViewer('pointer', 'Mac', noopCanvasSink, {
        handover,
        initialMode: 'view',
      })
    t.frame(1)
    await flushMicrotasks()
    const holder = (viewerId: string) =>
      ({ viewerId, deviceId: 'd', deviceName: 'Here', via: 'direct' }) as const
    const mode = (value: 'control' | 'view', viewerId: string) =>
      t.control({
        type: 'mode.changed',
        viewerId: 'v',
        mode: value,
        activeController: holder(viewerId),
      })
    const around = (closing?: string) =>
      update({
        hostId: 'pointer',
        viewerId: 'v',
        peers: ['near', 'third'],
        ...(closing ? { closing } : {}),
      })
    mode('view', 'near')
    around()
    return {
      ...t,
      mode,
      around,
      asked: () => t.fake.sent.filter((m) => m.type === 'session.setMode'),
      answers: () => sent.filter((m) => m.type === 'relieved'),
    }
  }

  it.each([
    'granted',
    'refused',
    'held by a third by then',
    'read-only',
    'locked',
    'no picture',
    'not holding',
    'held by a third',
    'watched in a pane',
    'leaving',
  ])('takes the control over from a window that is about to close: %s', async (how) => {
    const t = await besideWindow(how !== 'watched in a pane')
    if (how === 'read-only') {
      mergeWindowChoice('pointer', { watchOnly: 'user', choiceAt: Date.now() + 1_000 })
      expect(t.snapshot().watchOnly).toBe('user')
    }
    if (how === 'locked') t.control({ type: 'notice', code: 'screen_locked', message: '' })
    if (how === 'no picture') {
      await selectRemoteDesktopDisplay('pointer', 1)
      t.control({ type: 'displays.changed', activeDisplayIndex: 1, displays: screens })
      t.around()
    }
    if (how === 'not holding') t.mode('view', 'far')
    if (how === 'held by a third') t.mode('view', 'third')
    t.fake.sent.length = 0
    t.around(how === 'leaving' ? 'v' : 'near')
    const relieved = (done: boolean) => [
      { type: 'relieved', hostId: 'pointer', viewerId: 'v', from: 'near', done },
    ]
    if (how === 'leaving') {
      await toggleRemoteDesktopReadOnly('pointer')
      expect(t.asked()).toEqual([])
      return expect(t.answers()).toEqual([])
    }
    if (!['granted', 'refused', 'held by a third by then'].includes(how)) {
      expect(t.asked()).toEqual([])
      const free = how === 'not holding' || how === 'held by a third'
      return expect(t.answers()).toEqual(relieved(free))
    }
    expect(t.asked()).toEqual([{ type: 'session.setMode', mode: 'control', from: 'near' }])
    expect(t.answers()).toEqual([])
    if (how === 'granted') t.mode('control', 'v')
    else t.mode('view', how === 'refused' ? 'near' : 'third')
    expect(t.answers()).toEqual(relieved(how !== 'refused'))
    t.mode('view', 'near')
    expect(t.answers()).toHaveLength(1)
    expect(t.asked()).toHaveLength(1)
  })

  it('blocks the button exactly while a click could not bring the control over', async () => {
    const t = await besideWindow()
    const blocked = () => displaySwitchBlocked(t.snapshot())
    const click = async () => {
      t.fake.sent.length = 0
      await toggleRemoteDesktopReadOnly('pointer')
      return t.asked().length
    }
    expect(blocked()).toBe(false)
    expect(await click()).toBe(1)
    expect(blocked()).toBe(true)
    expect(await click()).toBe(0)
    t.mode('view', 'near')
    t.around()
    expect(blocked()).toBe(false)
    t.control({ type: 'notice', code: 'screen_locked', message: '' })
    expect([blocked(), await click()]).toEqual([true, 0])
    t.control({ type: 'notice', code: 'screen_unlocked', message: '' })
    t.frame(2)
    await flushMicrotasks()
    t.control({ type: 'notice', code: 'permission_lost', message: '' })
    expect([blocked(), await click()]).toEqual([true, 0])
    disconnectRemoteDesktopSession('pointer')
    expect(blocked()).toBe(false)
  })

  it('focuses an occupied display without changing this viewer or losing its picture', async () => {
    const t = await paintedSession()
    t.ready(['session.controlFrom'])
    const select = vi.fn().mockResolvedValue(false)
    vi.stubGlobal('window', { kettu: { displayWindows: { select } } })
    const before = t.snapshot()
    await selectRemoteDesktopDisplay('pointer', 1)
    expect(select).toHaveBeenCalledWith('pointer', 1)
    expect(t.snapshot()).toBe(before)
    expect(t.fake.sent).not.toContainEqual({ type: 'session.selectDisplay', displayIndex: 1 })
  })

  it('follows take-over in the Computer pane and restores the cursor on handoff', async () => {
    const t = cursorSession('view')
    t.frame(1)
    await Promise.resolve()
    t.control(t.state)
    const pane = { style: { cursor: '' } }
    const sink = { ...noopCanvasSink, canvas: pane }
    attachRemoteDesktopViewer('pointer', 'Mac', sink)
    expect(pane.style.cursor).toBe('')
    const mode = (mode: 'control' | 'view') =>
      t.control({ type: 'mode.changed', mode, viewerId: 'v', activeController: null })
    mode('control')
    expect(pane.style.cursor).toBe('')
    t.frame(2)
    await flushMicrotasks()
    expect(pane.style.cursor).toBe('pointer')
    t.control({ ...t.state, shape: 'ibeam' })
    expect(pane.style.cursor).toBe('text')
    setRemoteDesktopCanvasInteractive('pointer', pane, false)
    expect(pane.style.cursor).toBe('')
    setRemoteDesktopCanvasInteractive('pointer', pane, true)
    expect(pane.style.cursor).toBe('text')
    mode('view')
    expect(pane.style.cursor).toBe('')
    // A synchronous listener can see the old grant before the handoff finishes.
    const stop = useRemoteDesktopSessionsStore.subscribe(() => {
      if (t.snapshot().mode === 'control')
        sendRemoteDesktopInput('pointer', { kind: 'mouseButton', button: 'left', action: 'down' })
    })
    try {
      mode('control')
    } finally {
      stop()
    }
    expect(t.inputs()).toEqual([])
    expect(t.snapshot()).toMatchObject({ mode: 'view', watchOnly: 'owner' })
    expect(pane.style.cursor).toBe('')
    mode('view')
    // Changing pane mode alone is not a successful takeover.
    const before = t.fake.sent.length
    await setRemoteDesktopMode('pointer', 'control')
    expect(t.snapshot().watchOnly).toBe('owner')
    expect(t.fake.sent).toHaveLength(before)
    await toggleRemoteDesktopReadOnly('pointer')
    mode('control')
    expect(pane.style.cursor).toBe('text')
    const full = { style: { cursor: '' } }
    attachRemoteDesktopViewer('pointer', 'Mac', { ...noopCanvasSink, canvas: full })
    expect(pane.style.cursor).toBe('')
    expect(full.style.cursor).toBe('')
    t.frame(3)
    await flushMicrotasks()
    expect(full.style.cursor).toBe('text')
  })

  it('sends the first and last moves, caps a burst and flushes before a button', async () => {
    const t = await paintedSession()
    const inputs = () => t.fake.sent.flatMap((msg) => (msg.type === 'input' ? [msg.event] : []))
    const move = (x: number) =>
      sendRemoteDesktopInput('pointer', { kind: 'mouseMove', x, y: 1 / 3 })
    const tick = (ms: number) => {
      fakeNow += ms
      vi.advanceTimersByTime(ms)
    }
    move(0)
    expect(inputs()).toEqual([{ kind: 'mouseMove', x: 0, y: 0.33333 }])
    for (let i = 1; i < 1000; i++) {
      tick(1)
      move(i / 1000)
    }
    expect(inputs().length).toBeLessThanOrEqual(63)
    expect(inputs().length).toBeGreaterThan(60)
    tick(16)
    expect(inputs().at(-1)).toMatchObject({ x: 0.999 })
    tick(500)
    move(0.1)
    expect(inputs().at(-1)).toMatchObject({ x: 0.1 })
    move(0.2)
    move(0.3)
    sendRemoteDesktopInput('pointer', {
      kind: 'mouseButton',
      button: 'left',
      action: 'down',
      x: 1 / 3,
      y: 0.5,
    })
    tick(50)
    expect(inputs().slice(-3)).toMatchObject([
      { x: 0.1 },
      { x: 0.3 },
      { kind: 'mouseButton', x: 0.33333 },
    ])
  })

  it('keeps sending moves after RPC fallback while input replies are pending', async () => {
    const fake = createFakeBinaryHandle()
    let emit!: (event: RemoteDesktopEvent) => void
    const reply = createDeferred<{ ok: true }>()
    const input = vi.fn().mockReturnValue(reply.promise)
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => fake.handle,
      request: vi.fn().mockImplementation((_host: unknown, method: string, params: unknown) => {
        if (method === 'remoteDesktop.input') return input(params)
        if (method === 'remoteDesktop.open')
          return Promise.resolve({
            viewerId: 'v',
            mode: 'control',
            codec: 'jpeg',
            displays: [],
            activeDisplayIndex: 0,
            activeController: null,
            hardwareEncoder: false,
            width: 800,
            height: 600,
          })
        return Promise.resolve(makeStatus())
      }),
      subscribe: (_, listen) => {
        emit = listen
        return () => {}
      },
      supportsWebCodecs: () => false,
      monotonicMs: () => fakeNow,
    })
    attachRemoteDesktopViewer('pointer', 'Mac', noopCanvasSink)
    fake.emit({ type: 'fallback-rpc', routeKind: 'lan-direct' })
    await flushMicrotasks()
    vi.stubGlobal('createImageBitmap', async () => ({ width: 800, height: 600, close() {} }))
    emit({ type: 'remoteDesktop.frame', viewerId: 'v', ...jpeg(0), data: new Uint8Array([1]) })
    await flushMicrotasks()
    const move = (x: number) => sendRemoteDesktopInput('pointer', { kind: 'mouseMove', x, y: 0 })
    move(0)
    move(0.25)
    move(0.5)
    expect(input).toHaveBeenCalledTimes(1)
    fakeNow += 16
    vi.advanceTimersByTime(16)
    expect(input).toHaveBeenCalledTimes(2)
    expect(input).toHaveBeenLastCalledWith({
      viewerId: 'v',
      event: { kind: 'mouseMove', x: 0.5, y: 0 },
    })
    reply.resolve({ ok: true })
    await flushMicrotasks()
    expect(input).toHaveBeenCalledTimes(2)
  })

  function mouseButton(button: number) {
    return {
      currentTarget: {
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
        setPointerCapture: vi.fn(),
        hasPointerCapture: () => false,
      },
      pointerType: 'mouse',
      pointerId: 1,
      button,
      detail: 2,
      stopPropagation: vi.fn(),
      clientX: 50,
      clientY: 50,
      preventDefault: vi.fn(),
    } as unknown as import('react').PointerEvent<HTMLCanvasElement>
  }

  it('drops raw side buttons and zoom independently at the viewer boundary', async () => {
    const t = await paintedSession()
    const press = { kind: 'mouseButton', button: 'forward', action: 'down' } as const
    const zoom = { kind: 'zoom', phase: 'begin', amount: 0 } as const
    const send = () => {
      sendRemoteDesktopInput('pointer', press)
      sendRemoteDesktopInput('pointer', zoom)
    }
    send()
    expect(t.inputs()).toEqual([])
    t.ready(['input.sideButtons'])
    send()
    expect(t.inputs()).toEqual([press])
    t.ready(['input.zoom'])
    send()
    expect(t.inputs()).toEqual([press, zoom])
  })

  it('never turns mouse button 3 into a left click', async () => {
    const t = await paintedSession()
    const { createRemotePointer } = await import('./remote-pointer')
    const pointer = createRemotePointer('pointer')
    const event = mouseButton(3)
    pointer.onPointerDown(event)
    pointer.onPointerUp(event)
    expect(t.inputs()).toEqual([])
  })

  it.each([
    [3, 'back'],
    [4, 'forward'],
  ] as const)(
    'keeps %s out of local navigation and out of the click count',
    async (button, name) => {
      const t = await paintedSession()
      t.ready(['input.clicks', 'input.sideButtons'])
      const { createRemotePointer } = await import('./remote-pointer')
      const pointer = createRemotePointer('pointer')
      const event = mouseButton(button)
      pointer.onPointerDown(event)
      pointer.onMouseDown(event)
      pointer.onPointerUp(event)
      const up = mouseButton(button)
      pointer.onMouseUp(up)
      expect(up.preventDefault).toHaveBeenCalled()
      expect(up.stopPropagation).toHaveBeenCalled()
      pointer.onDoubleClick(event)
      pointer.onPointerDown(mouseButton(5))
      pointer.onPointerUp(mouseButton(5))
      const press = { kind: 'mouseButton', button: name, x: 0.5, y: 0.5, modifiers: [] }
      expect(t.inputs()).toEqual([
        { ...press, action: 'down' },
        { ...press, action: 'up' },
      ])
    },
  )

  function wheelCanvas(
    local: Platform = 'darwin',
    remote: Platform = 'darwin',
    zoom = 1,
    hostId = 'pointer',
    child?: EventTarget,
  ) {
    vi.stubGlobal('window', new EventTarget())
    const canvas = Object.assign(new EventTarget(), {
      ownerDocument: { defaultView: child },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 300, height: 100 }),
    }) as unknown as HTMLCanvasElement
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 16))
    vi.stubGlobal('cancelAnimationFrame', clearTimeout)
    attachRemoteDesktopWheel(hostId, canvas, { local, remote, zoom: () => zoom })
    return (
      deltaY: number,
      flags: Partial<WheelEvent> & { wheelDeltaY?: number; momentum?: boolean } = {},
    ) => {
      const event = Object.assign(new Event('wheel', { cancelable: true }), {
        deltaX: 0,
        deltaY,
        clientX: 100,
        clientY: 50,
        ...flags,
      })
      canvas.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
    }
  }

  it('never scrolls on a pinch without a physical Ctrl key', async () => {
    const t = await paintedSession()
    const wheel = wheelCanvas()
    wheel(-6, { ctrlKey: true })
    vi.advanceTimersByTime(16)
    expect(t.inputs()).toEqual([])
  })

  const ctrl = { ctrlKey: true, metaKey: false, shiftKey: false, altKey: false }
  const frame = () => vi.advanceTimersByTime(16)

  it('sends one zoom change per frame around the latest point and ends after 150 ms', async () => {
    const t = await paintedSession()
    t.ready(['input.zoom'])
    const wheel = wheelCanvas()
    wheel(-4, ctrl)
    wheel(-6, { ...ctrl, clientX: 200 })
    frame()
    wheel(5, ctrl)
    vi.advanceTimersByTime(149)
    const point = { kind: 'zoom', x: 0.33333, y: 0.5 }
    expect(t.inputs()).toMatchObject([
      { ...point, phase: 'begin', amount: 0 },
      { ...point, phase: 'change', amount: expect.closeTo(Math.exp(0.1) - 1), x: 0.66667 },
      { ...point, phase: 'change', amount: expect.closeTo(Math.exp(-0.05) - 1) },
    ])
    vi.advanceTimersByTime(1)
    expect(t.inputs().at(-1)).toMatchObject({ kind: 'zoom', phase: 'end', amount: 0 })
  })

  it.each(['blur', 'disconnect', 'view'])('ends a pinch once on %s', async (end) => {
    const t = await paintedSession()
    t.ready(['input.zoom'])
    const wheel = wheelCanvas()
    wheel(-4, ctrl)
    frame()
    if (end === 'blur') window.dispatchEvent(new Event('blur'))
    if (end === 'disconnect') disconnectRemoteDesktopSession('pointer')
    if (end === 'view') await setRemoteDesktopMode('pointer', 'view')
    expect(t.inputs().at(-1)).toMatchObject({ kind: 'zoom', phase: 'end', amount: 0 })
    vi.advanceTimersByTime(500)
    expect(t.inputs()).toHaveLength(3)
  })

  it('turns a pinch into whole Ctrl-wheel steps on Windows', async () => {
    const t = await paintedSession()
    const wheel = wheelCanvas('darwin', 'win32')
    wheel(-6, ctrl)
    frame()
    expect(t.inputs()).toEqual([])
    wheel(-4, ctrl)
    frame()
    wheel(20, ctrl)
    frame()
    vi.advanceTimersByTime(200)
    expect(t.inputs()).toMatchObject([
      { kind: 'key', code: 'ControlLeft', action: 'down' },
      { kind: 'wheel', deltaY: -40 },
      { kind: 'wheel', deltaY: 80 },
      { kind: 'key', code: 'ControlLeft', action: 'up' },
    ])
  })

  const command = { ...ctrl, ctrlKey: false, metaKey: true }
  const physicalCtrl = () => window.dispatchEvent(Object.assign(new Event('keydown'), ctrl))

  it('tracks physical Ctrl on the small window that owns the canvas', async () => {
    const t = await paintedSession()
    const small = new EventTarget()
    const wheel = wheelCanvas('darwin', 'darwin', 1, 'pointer', small)
    small.dispatchEvent(Object.assign(new Event('keydown'), ctrl))
    wheel(12, ctrl)
    frame()
    expect(t.inputs()).toContainEqual(expect.objectContaining({ kind: 'wheel', deltaY: 12 }))
    small.dispatchEvent(new Event('blur'))
    wheel(12, ctrl)
    frame()
    expect(t.inputs().filter((i) => i.kind === 'wheel')).toHaveLength(1)
  })

  it('keeps a plain glide scrolling when Command goes down', async () => {
    const t = await paintedSession()
    const wheel = wheelCanvas('darwin', 'win32')
    wheel(12)
    frame()
    wheel(8, { momentum: true })
    frame()
    const key = { ...command, code: 'MetaLeft' }
    window.dispatchEvent(Object.assign(new Event('keydown'), key))
    sendRemoteDesktopKeyEvent('pointer', 'down', key)
    wheel(4, { ...command, momentum: true })
    vi.advanceTimersByTime(300)
    expect(t.inputs()).toMatchObject([
      { kind: 'wheel', deltaY: 12 },
      { kind: 'wheel', deltaY: 8 },
      { kind: 'wheel', deltaY: 4 },
    ])
  })

  it('drops the rest of a modified glide after Command goes up', async () => {
    const t = await paintedSession()
    const wheel = wheelCanvas('darwin', 'win32')
    wheel(-8, command)
    frame()
    wheel(-6, { ...command, momentum: true })
    frame()
    window.dispatchEvent(new Event('keyup'))
    wheel(-4, { momentum: true })
    vi.advanceTimersByTime(300)
    wheel(-2, { momentum: true })
    frame()
    wheel(7)
    frame()
    expect(t.inputs()).toMatchObject([
      { kind: 'key', action: 'down', code: 'ControlLeft' },
      { kind: 'wheel', deltaY: -8 },
      { kind: 'wheel', deltaY: -6 },
      { kind: 'key', action: 'up', code: 'ControlLeft' },
      { kind: 'wheel', deltaY: 7 },
    ])
  })

  it.each(['win32', 'linux'] as const)(
    'keeps one gesture through repeated Ctrl downs from %s',
    async (local) => {
      for (const remote of ['darwin', 'win32'] as const) {
        const t = await paintedSession()
        if (remote === 'darwin') t.ready(['input.zoom'])
        const wheel = wheelCanvas(local, remote)
        for (let n = 0; n <= 10; n++) {
          const key = { ...ctrl, code: 'ControlLeft', repeat: n !== 0 }
          window.dispatchEvent(Object.assign(new Event('keydown'), key))
          sendRemoteDesktopKeyEvent('pointer', 'down', key)
          wheel(-100, { ...ctrl, wheelDeltaY: 120 })
          vi.advanceTimersByTime(33)
        }
        vi.advanceTimersByTime(200)
        const inputs = t.inputs()
        if (remote === 'darwin') {
          expect(inputs.map((e) => (e.kind === 'zoom' ? e.phase : e.kind))).toEqual([
            'begin',
            ...Array(11).fill('change'),
            'end',
          ])
        } else {
          expect(inputs).toMatchObject([
            { kind: 'key', action: 'down', code: 'ControlLeft' },
            ...Array(11).fill({ kind: 'wheel', deltaY: -40 }),
            { kind: 'key', action: 'up', code: 'ControlLeft' },
          ])
        }
      }
    },
  )

  it('uses zoom for physical Windows Ctrl-wheel on a Mac that announced it', async () => {
    const t = await paintedSession()
    t.ready(['input.zoom'])
    const wheel = wheelCanvas('win32', 'darwin')
    physicalCtrl()
    wheel(-100, { ...ctrl, wheelDeltaY: 120 })
    frame()
    wheel(100, { ...ctrl, wheelDeltaY: -120 })
    vi.advanceTimersByTime(150)
    expect(t.inputs()).toMatchObject([
      { kind: 'zoom', phase: 'begin' },
      { kind: 'zoom', phase: 'change', amount: 0.1 },
      { kind: 'zoom', phase: 'change', amount: -0.1 },
      { kind: 'zoom', phase: 'end' },
    ])
  })

  it.each([
    ['darwin', 'darwin', command, 'MetaLeft'],
    ['darwin', 'darwin', ctrl, 'ControlLeft'],
    ['darwin', 'win32', command, 'ControlLeft'],
    ['win32', 'darwin', ctrl, 'ControlLeft'],
  ] as const)(
    'holds a single modifier from %s to %s across frames',
    async (local, remote, flags, code) => {
      const t = await paintedSession()
      const wheel = wheelCanvas(local, remote)
      if (flags.ctrlKey) physicalCtrl()
      wheel(5, flags)
      frame()
      wheel(10, flags)
      vi.advanceTimersByTime(199)
      expect(t.inputs()).toMatchObject([
        { kind: 'key', action: 'down', code },
        { kind: 'wheel', deltaY: 5 },
        { kind: 'wheel', deltaY: 10 },
      ])
      vi.advanceTimersByTime(1)
      expect(t.inputs().at(-1)).toMatchObject({ kind: 'key', action: 'up', code })
    },
  )

  it('keeps a short Ctrl-wheel ahead of the key release that beat its frame', async () => {
    const t = await paintedSession()
    const wheel = wheelCanvas()
    window.dispatchEvent(Object.assign(new Event('pointermove'), ctrl))
    wheel(4, ctrl)
    window.dispatchEvent(new Event('keyup'))
    frame()
    expect(t.inputs()).toMatchObject([
      { kind: 'key', code: 'ControlLeft', action: 'down' },
      { kind: 'wheel', deltaY: 4 },
      { kind: 'key', code: 'ControlLeft', action: 'up' },
    ])
  })

  it.each([
    'blur',
    'view',
    'display',
    'host display',
    'host view',
    'disconnect',
    'click',
    'key',
    'local key',
    'flags',
    'keyup',
  ])('releases a borrowed modifier before %s and never releases it twice', async (end) => {
    const t = await paintedSession()
    const wheel = wheelCanvas('darwin', 'win32')
    wheel(5, command)
    frame()
    if (end === 'blur') window.dispatchEvent(new Event('blur'))
    if (end === 'view') await toggleRemoteDesktopReadOnly('pointer')
    if (end === 'display') await selectRemoteDesktopDisplay('pointer', 1)
    if (end === 'host display')
      t.control({ type: 'displays.changed', displays: [], activeDisplayIndex: 1 })
    if (end === 'host view')
      t.control({ type: 'mode.changed', viewerId: 'v', mode: 'view', activeController: null })
    if (end === 'local key')
      window.dispatchEvent(Object.assign(new Event('keydown'), command, { code: 'KeyC' }))
    if (end === 'disconnect') disconnectRemoteDesktopSession('pointer')
    if (end === 'click')
      sendRemoteDesktopInput('pointer', { kind: 'mouseButton', button: 'left', action: 'down' })
    if (end === 'key')
      sendRemoteDesktopKeyEvent('pointer', 'down', { ...command, code: 'KeyC', repeat: true })
    if (end === 'flags') wheel(10)
    if (end === 'keyup') window.dispatchEvent(new Event('keyup'))
    expect(t.inputs()[2]).toMatchObject({ kind: 'key', action: 'up', code: 'ControlLeft' })
    vi.advanceTimersByTime(500)
    expect(t.inputs().filter((e) => e.kind === 'key' && e.action === 'up')).toHaveLength(1)
  })

  it('cancels the frame before switching displays', async () => {
    const t = await paintedSession()
    const wheel = wheelCanvas()
    wheel(-80, command)
    await selectRemoteDesktopDisplay('pointer', 1)
    vi.advanceTimersByTime(500)
    expect(t.inputs()).toEqual([])
  })

  it.each(['blur', 'display'])(
    'does not bring the last move and turn of the wheel to what comes after %s',
    async (change) => {
      const t = await paintedSession()
      const wheel = wheelCanvas()
      const { createRemotePointer } = await import('./remote-pointer')
      const pointer = createRemotePointer('pointer')
      const moved = (x: number) => ({ kind: 'mouseMove', x, y: 0 }) as const
      for (const x of [0.1, 0.2]) sendRemoteDesktopInput('pointer', moved(x))
      wheel(8)
      // The second move and the wheel wait for their turn.
      expect(t.inputs()).toEqual([moved(0.1)])

      if (change === 'blur') {
        pointer.blur()
        window.dispatchEvent(new Event('blur'))
      }
      if (change === 'display') {
        await selectRemoteDesktopDisplay('pointer', 1)
        t.control({ type: 'displays.changed', activeDisplayIndex: 1, displays: screens })
      }
      t.frame(2, false, change === 'display' ? 1 : 0)
      await flushMicrotasks()
      fakeNow += 500
      await vi.advanceTimersByTimeAsync(500)
      expect(t.inputs()).toEqual([moved(0.1)])

      sendRemoteDesktopInput('pointer', moved(0.3))
      wheel(5)
      await vi.advanceTimersByTimeAsync(16)
      expect(t.inputs()).toMatchObject([
        moved(0.1),
        moved(0.3),
        { kind: 'wheel', deltaX: 0, deltaY: 5 },
      ])
    },
  )

  it.each([
    ['wheel', 'empty'],
    ['wheel', 'full'],
    ['pinch', 'empty'],
    ['pinch', 'full'],
  ])('drops a queued %s on same-index replacement (%s list)', async (gesture, list) => {
    const t = await paintedSession()
    t.ready(['input.zoom'])
    t.control({ type: 'displays.changed', activeDisplayIndex: 0, displays: screens })
    await selectRemoteDesktopDisplay('pointer', 1)
    const report = (displays: typeof screens) =>
      t.control({ type: 'displays.changed', activeDisplayIndex: 1, displays })
    report(list === 'empty' ? [] : screens)
    await paint(t.fake, 1)
    expect(t.snapshot().hasFirstFrame).toBe(true)
    const wheel = wheelCanvas()
    const pinch = gesture === 'pinch'
    wheel(-8, pinch ? ctrl : {})
    report([screen(0), screen(1, 2)])
    sendRemoteDesktopInput('pointer', enter)
    sendRemoteDesktopInput('pointer', click)
    expect.soft(t.snapshot().hasFirstFrame).toBe(false)
    await paint(t.fake, 1)
    frame()
    wheel(-5, { momentum: true })
    frame()
    const phases = pinch ? ['begin', 'end'] : []
    expect(t.inputs()).toMatchObject(phases.map((phase) => ({ kind: 'zoom', phase, amount: 0 })))
    wheel(12)
    report([screen(0), screen(1, 2)])
    frame()
    expect(t.inputs().at(-1)).toMatchObject({ kind: 'wheel', deltaY: 12 })
  })

  it('leaves captured Ctrl held and never borrows Windows or Alt', async () => {
    const t = await paintedSession()
    const wheel = wheelCanvas('win32', 'win32')
    physicalCtrl()
    const key = { ...ctrl, code: 'ControlRight' }
    sendRemoteDesktopKeyEvent('pointer', 'down', key, { captureShortcuts: true })
    wheel(5, ctrl)
    vi.advanceTimersByTime(201)
    expect(t.inputs()).toHaveLength(2)
    sendRemoteDesktopKeyEvent('pointer', 'up', { ...key, ctrlKey: false })
    wheel(8, { metaKey: true, altKey: true })
    vi.advanceTimersByTime(201)
    expect(t.inputs()).toMatchObject([
      { kind: 'key', code: 'ControlRight', action: 'down' },
      { kind: 'wheel', deltaY: 5 },
      { kind: 'key', code: 'ControlRight', action: 'up' },
      { kind: 'wheel', deltaY: 8 },
    ])
  })

  it('keeps fractional pixels across frames but forgets them after 200 ms', async () => {
    const t = await paintedSession()
    const wheel = wheelCanvas()
    wheel(-0.75, { deltaX: 0.8 })
    frame()
    wheel(-0.75, { deltaX: 0.8 })
    frame()
    expect(t.inputs()).toMatchObject([{ kind: 'wheel', deltaX: 1, deltaY: -1 }])
    vi.advanceTimersByTime(200)
    wheel(-0.6, { deltaX: 0.6 })
    frame()
    expect(t.inputs()).toHaveLength(1)
  })

  it.each([
    ['win32', 'win32', -40],
    ['linux', 'win32', -40],
    ['win32', 'darwin', -80],
    ['darwin', 'win32', -80],
  ] as const)(
    'scales a non-Mac notch only for Windows from %s to %s',
    async (local, remote, expected) => {
      const t = await paintedSession()
      const wheel = wheelCanvas(local, remote, 1.25)
      wheel(-80, { wheelDeltaY: 96 })
      frame()
      wheel(4, { wheelDeltaY: -12 })
      frame()
      expect(t.inputs()).toMatchObject([{ deltaY: expected }, { deltaY: 4 }])
    },
  )

  it('captures the pointer before waiting for the mouse click count', () => {
    const presses = new RemoteDesktopMousePresses()
    const setPointerCapture = vi.fn()
    const event = { pointerType: 'mouse', pointerId: 5, currentTarget: { setPointerCapture } }
    const press = presses.pointerDown(event, true)
    expect(setPointerCapture).toHaveBeenCalledWith(5)
    expect(press).toBeNull()
  })

  it.each(['up', 'cancel', 'lost', 'blur'])('releases a captured drag once on %s', async (end) => {
    const t = await paintedSession()
    const { createRemotePointer } = await import('./remote-pointer')
    const pointer = createRemotePointer('pointer')
    const canvas = {
      getBoundingClientRect: () => ({ left: 10, top: 20, width: 100, height: 100 }),
      setPointerCapture: vi.fn(),
      releasePointerCapture: vi.fn(),
      hasPointerCapture: () => true,
    }
    function event(clientX: number, clientY: number) {
      return {
        currentTarget: canvas,
        pointerType: 'mouse',
        pointerId: 3,
        button: 2,
        clientX,
        clientY,
        preventDefault: vi.fn(),
        nativeEvent: {},
      } as unknown as import('react').PointerEvent<HTMLCanvasElement>
    }
    const outside = event(150, -50)
    pointer.onPointerDown(event(60, 70))
    expect(canvas.setPointerCapture).toHaveBeenCalledWith(3)
    pointer.onPointerMove(outside)
    if (end === 'up') pointer.onPointerUp(outside)
    if (end === 'cancel') pointer.onPointerCancel(event(0, 0))
    if (end === 'lost') pointer.onLostPointerCapture(event(0, 0))
    if (end === 'blur') pointer.blur()
    const inputs = t.fake.sent.flatMap((m) => (m.type === 'input' ? [m.event] : []))
    expect(inputs).toMatchObject([
      { kind: 'mouseButton', button: 'right', action: 'down', x: 0.5, y: 0.5 },
      { kind: 'mouseMove', x: 1, y: 0 },
      { kind: 'mouseButton', button: 'right', action: 'up', x: 1, y: 0 },
    ])
    expect(t.fake.sent.filter((m) => m.type === 'input.releaseAll')).toHaveLength(
      end === 'up' ? 0 : 1,
    )

    const sent = t.fake.sent.length
    pointer.onLostPointerCapture(outside)
    pointer.onPointerUp(outside)
    expect(t.fake.sent).toHaveLength(sent)
  })

  it('renders at most ten times for 120 frames and repeated cursor reports in a second', async () => {
    const t = cursorSession('view')
    const window = mountHook(() =>
      useRemoteDesktopSessionsStore((s) => s.byKey[remoteDesktopSessionKey('pointer')]),
    )
    const start = window.renderCount
    let changes = 0
    for (let i = 0; i < 120; i++) {
      const before = t.snapshot()
      t.frame(i)
      t.control(t.state)
      await vi.advanceTimersByTimeAsync(0)
      if (before.fps !== t.snapshot().fps) changes++
      fakeNow += 8.333
    }
    expect(window.renderCount - start).toBeLessThanOrEqual(10)
    expect(changes).toBe(4)
    expect(t.snapshot().fps).toBeGreaterThan(80)
    expect(t.snapshot().droppedFrames).toBe(0)
    const last = t.snapshot()
    t.control(t.state)
    expect(t.snapshot()).toBe(last)
    window.unmount()
  })

  it('sends a real double click as the presses 1 and 2 only to a host that takes clicks', () => {
    const fake = createFakeBinaryHandle()
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => fake.handle,
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => fakeNow,
      monotonicMs: () => fakeNow,
      idleSuspendMs: 5 * 60_000,
    })
    attachRemoteDesktopViewer('host-clicks', 'Mac', noopCanvasSink)
    fake.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
    const ready = (capabilities?: string[]): void =>
      fake.emit({
        type: 'control',
        message: {
          type: 'session.ready',
          viewerId: 'v-clicks',
          mode: 'control',
          codec: 'h264',
          hardware: true,
          width: 1920,
          height: 1080,
          displays: [],
          activeDisplayIndex: 0,
          ...(capabilities ? { capabilities } : {}),
        },
      })
    /** What the browser reports for a double click, in its order. */
    const doubleClick = (pointerType: string): (RemoteDesktopPress | null)[] => {
      const presses = new RemoteDesktopMousePresses()
      const takesClicks = remoteDesktopTakesClicks('host-clicks')
      return [
        ...[1, 2].flatMap((detail) => [
          presses.pointerDown(
            { pointerType, pointerId: 1, currentTarget: { setPointerCapture: vi.fn() } },
            takesClicks,
          ),
          presses.mouseDown(detail),
          presses.pointerUp(),
        ]),
        presses.doubleClick(),
      ].filter((press) => press != null)
    }
    const uncounted = [
      { action: 'down' },
      { action: 'up' },
      { action: 'down' },
      { action: 'up' },
      { action: 'doubleClick' },
    ]

    // An older host says nothing about capabilities.
    ready()
    expect(doubleClick('mouse')).toEqual(uncounted)

    ready(['input.clicks', 'input.later'])
    expect(doubleClick('mouse')).toEqual([
      { action: 'down', clicks: 1 },
      { action: 'up', clicks: 1 },
      { action: 'down', clicks: 2 },
      { action: 'up', clicks: 2 },
    ])
    expect(doubleClick('touch')).toEqual(uncounted)

    // The host's plugin was replaced by an older one.
    ready([])
    expect(doubleClick('mouse')).toEqual(uncounted)
  })

  it('counts no further than the host takes, and only the press that began at the pointer', () => {
    const presses = new RemoteDesktopMousePresses()
    expect(
      presses.pointerDown(
        { pointerType: 'mouse', pointerId: 1, currentTarget: { setPointerCapture: vi.fn() } },
        true,
      ),
    ).toBeNull()
    expect(presses.mouseDown(12)).toEqual({ action: 'down', clicks: 9 })
    // A second button pressed meanwhile has no pointerdown, and no pointerup would release it.
    expect(presses.mouseDown(1)).toBeNull()
    expect(presses.pointerUp()).toEqual({ action: 'up', clicks: 9 })
  })

  describe('a picture whose line broke (#1215, #1264)', () => {
    type Opened = ReturnType<typeof createFakeBinaryHandle> & {
      params?: RemoteDesktopBinaryViewerOpenParams
    }

    function watch(hostId: string | null = 'host-1', audio?: ViewerSound) {
      const opens: Opened[] = []
      const sink = { drawFrame: vi.fn(() => true), resizeCanvas: vi.fn() }
      vi.stubGlobal(
        'createImageBitmap',
        vi.fn(async () => ({ width: 640, height: 480, close: () => {} })),
      )
      resetRemoteDesktopSessionsForTest({
        openBinaryViewer: (_hostId, params) => {
          const fake = createFakeBinaryHandle()
          if (audio) fake.handle.listen = vi.fn()
          opens.push({ ...fake, params })
          return fake.handle
        },
        request: vi.fn().mockResolvedValue(makeStatus()),
        subscribe: () => () => {},
        supportsWebCodecs: () => false,
        now: () => fakeNow,
        monotonicMs: () => fakeNow,
        idleSuspendMs: 5 * 60_000,
      })
      attachRemoteDesktopViewer(hostId, 'Mac', audio ? { ...sink, audio } : sink, {
        quality: 'crisp',
      })
      const last = () => opens.at(-1)!
      const pass = (ms: number) => {
        fakeNow += ms
        return vi.advanceTimersByTimeAsync(ms)
      }
      const picture = async () => {
        const packet: RemoteDesktopVideoPacket = {
          kind: 'jpeg',
          displayIndex: 0,
          cursorIncluded: true,
          hardwareEncoded: false,
          seq: 1,
          timestampUs: 1,
          width: 640,
          height: 480,
          payload: new Uint8Array([0xff, 0xd8]),
        }
        last().emit({ type: 'video', packet })
        await flushMicrotasks()
      }
      const live = (routeKind: RemoteDesktopRouteKind) =>
        last().emit({
          type: 'phase',
          phase: 'live',
          routeKind,
          viewerId: `rd_${opens.length}`,
          ...(routeKind === 'rd-relay' ? { nodeName: 'Bluebird' } : {}),
        })
      const ready = (activeDisplayIndex = 0) =>
        last().emit({
          type: 'control',
          message: {
            type: 'session.ready',
            viewerId: `rd_${opens.length}`,
            displays: [],
            activeDisplayIndex,
            codec: 'jpeg',
            hardware: false,
            width: 1920,
            height: 1080,
          },
        })
      const drop = (routeKind: RemoteDesktopRouteKind) =>
        last().emit({ type: 'closed', transportDropped: true, routeKind })
      const session = () =>
        useRemoteDesktopSessionsStore.getState().byKey[remoteDesktopSessionKey(hostId)]!
      return { opens, sink, last, pass, picture, live, ready, drop, session }
    }

    describe.each([
      ['desktop', 'host-1'],
      ['web', null],
    ] as const)('%s viewer notices', (_, hostId) => {
      function replay(mode: 'control' | 'view' = 'control') {
        const t = watch(hostId)
        const control = (
          message: Extract<RemoteDesktopViewerInbound, { type: 'control' }>['message'],
          sourceViewerId?: string,
        ) => t.last().emit({ type: 'control', message, sourceViewerId })
        const notice = (code: RemoteDesktopNoticeCode, afterSeq?: number) =>
          control({ type: 'notice', code, afterSeq, message: '' })
        const displays = (list: typeof screens) =>
          control({ type: 'displays.changed', activeDisplayIndex: 0, displays: list })
        const ready = (viewerId: string, sourceViewerId?: string) =>
          control(
            {
              type: 'session.ready',
              viewerId,
              mode,
              displays: screens,
              activeDisplayIndex: 0,
              codec: 'jpeg',
              hardware: false,
              width: 800,
              height: 600,
            },
            sourceViewerId,
          )
        const move = () =>
          t.last().emit({ type: 'phase', phase: 'live', routeKind: 'p2p', viewerId: 'rd_2' })
        const wake = () => sendRemoteDesktopInput(hostId, enter)
        const inputs = () => t.last().sent.flatMap((m) => (m.type === 'input' ? [m.event] : []))
        ready('rd_1')
        return { ...t, notice, displays, ready, move, wake, inputs }
      }

      describe.each(['control', 'view'] as const)('in %s mode', (mode) => {
        it.each(['list first', 'sleep first', 'numbered lock'] as const)(
          'keeps a sleeping display wakeable with an empty list (%s)',
          async (order) => {
            const t = replay(mode)
            t.live('direct')
            await t.picture()
            if (order === 'sleep first') t.notice('display_asleep')
            t.displays([])
            if (order === 'numbered lock') t.notice('screen_locked', 1)
            if (order !== 'sleep first') t.notice('display_asleep')
            if (order !== 'numbered lock') t.notice('screen_locked')
            await t.pass(20_000)
            expect(t.session()).toMatchObject({
              phase: 'live',
              mode,
              notice: { code: 'display_asleep' },
            })
            sendRemoteDesktopInput(hostId, click)
            t.wake()
            expect(t.inputs()).toEqual(mode === 'control' ? [enter] : [])
            t.notice('no_active_display')
            await t.pass(5_000)
            t.wake()
            expect(t.inputs()).toEqual(mode === 'control' ? [enter] : [])
            expect(t.session().notice?.code).toBe('no_active_display')
          },
        )

        it.each([
          ['before a legacy', undefined, false],
          ['after a legacy', undefined, true],
          ['before a numbered', 1, false],
          ['after a numbered', 1, true],
        ] as const)(
          'keeps a missing display reported %s lock until the list recovers',
          async (_, seq, lockFirst) => {
            const t = replay(mode)
            t.live('direct')
            await t.picture()
            t.displays([])
            if (lockFirst) t.notice('screen_locked', seq)
            t.notice('no_active_display')
            if (!lockFirst) t.notice('screen_locked', seq)
            expect(t.session().notice?.code).toBe('no_active_display')
            t.notice('screen_unlocked')
            t.displays([])
            await t.pass(30_000)
            expect(t.session()).toMatchObject({
              phase: 'live',
              notice: { code: 'no_active_display' },
            })
            t.wake()
            t.displays(screens)
            expect(t.session()).toMatchObject({ notice: null, hasFirstFrame: false })
            sendRemoteDesktopInput(hostId, click)
            expect(t.inputs()).toEqual([])
            t.last().emit({ type: 'video', packet: { ...jpeg(0), seq: 2 } })
            await flushMicrotasks()
            expect(t.session()).toMatchObject({ locked: null, hasFirstFrame: true })
          },
        )
      })

      it.each(['before live', 'after live'] as const)(
        'starts a fresh deadline on the replacement viewer %s',
        async (when) => {
          const t = replay()
          if (when === 'after live') t.live('rd-relay')
          t.notice('screen_locked', 8)
          await t.pass(7_000)
          t.ready('rd_2')
          await t.pass(2_000)
          t.move()
          expect(t.opens).toHaveLength(1)
          await t.pass(7_000)
          t.ready('rd_2')
          t.move()
          await t.pass(7_999)
          expect(t.session().phase).toBe('live')
          await t.pass(1)
          expect(t.session().viewerError?.code).toBe('frame_timeout')
          reconnectRemoteDesktopSession(hostId, 'Mac')
          expect(t.opens).toHaveLength(2)
        },
      )

      it.each(['no picture', 'a dropped line'] as const)(
        'keeps one unlock deadline and the last quality chosen until %s',
        async (end) => {
          const t = replay()
          t.live('direct')
          await t.picture()
          t.notice('screen_locked', 8)
          t.notice('screen_unlocked')
          expect(t.session()).toMatchObject({ locked: 'dark', unlocking: true })
          const sent = (type: 'video.requestKeyframe' | 'session.setQuality') =>
            t.opens[0]!.sent.filter((message) => message.type === type)
          const asked = sent('video.requestKeyframe').length
          await t.pass(1_000)
          await changeRemoteDesktopQuality(hostId, 'smooth')
          await t.pass(499)
          expect(sent('video.requestKeyframe')).toHaveLength(asked)
          await t.pass(1)
          expect(sent('video.requestKeyframe')).toHaveLength(asked + 1)
          await changeRemoteDesktopQuality(hostId, 'auto')
          await t.pass(2_499)
          expect(sent('video.requestKeyframe')).toHaveLength(asked + 1)
          await t.pass(1)
          expect(sent('video.requestKeyframe')).toHaveLength(asked + 2)
          expect(sent('session.setQuality')).toMatchObject([
            { quality: 'smooth' },
            { quality: 'auto' },
          ])
          expect(t.session()).toMatchObject({ locked: 'dark', unlocking: true, quality: 'auto' })
          if (end === 'no picture') {
            await t.pass(10_999)
            expect(t.session().phase).toBe('live')
            await t.pass(1)
            expect(t.session()).toMatchObject({
              viewerError: { code: 'frame_timeout' },
              quality: 'auto',
            })
            return
          }
          t.drop('p2p')
          await t.pass(0)
          expect(t.opens).toHaveLength(2)
          expect(t.last().params).toMatchObject({ quality: 'auto' })
          expect(t.session()).toMatchObject({ locked: null, hasFirstFrame: false, quality: 'auto' })
          expect(t.session().unlocking).toBeFalsy()
          t.live('p2p')
          await t.pass(14_999)
          expect(t.session()).toMatchObject({ phase: 'live', locked: null, notice: null })
          await t.picture()
          expect(t.session()).toMatchObject({ hasFirstFrame: true, locked: null, quality: 'auto' })
        },
      )

      it.each(['no picture came', 'the capture failed', 'an unlock brought nothing'] as const)(
        'waits the full time again after a manual reconnect once %s',
        async (why) => {
          const t = replay()
          t.live('direct')
          if (why === 'an unlock brought nothing') {
            t.notice('screen_locked', 8)
            t.notice('screen_unlocked')
          }
          const failed = why === 'the capture failed'
          await t.pass(failed ? 9_000 : 15_000)
          if (failed) t.notice('capture_failed')
          expect(t.session()).toMatchObject(
            failed
              ? { phase: 'live', notice: { code: 'capture_failed' } }
              : { phase: 'error', viewerError: { code: 'frame_timeout' } },
          )

          reconnectRemoteDesktopSession(hostId, 'Mac')
          t.ready('rd_2')
          await t.pass(5_000)
          t.live('direct')
          const requests = () =>
            t.last().sent.filter((message) => message.type === 'video.requestKeyframe').length
          await t.pass(1_499)
          expect(requests()).toBe(0)
          await t.pass(1)
          expect(requests()).toBe(1)
          await t.pass(2_500)
          expect(requests()).toBe(2)
          await t.pass(10_999)
          expect(t.session()).toMatchObject({ phase: 'live', notice: null, viewerError: null })
          await t.pass(1)
          expect(t.session().viewerError?.code).toBe('frame_timeout')
        },
      )

      it('draws the first replacement frame while an old one is still decoding', async () => {
        const t = replay()
        t.live('rd-relay')
        await t.picture()
        const decodes: ((bitmap: ImageBitmap) => void)[] = []
        vi.stubGlobal(
          'createImageBitmap',
          () => new Promise<ImageBitmap>((resolve) => decodes.push(resolve)),
        )
        const bitmap = (width: number) => ({ width, height: 480, close() {} }) as ImageBitmap
        const frame = (seq: number) => t.last().emit({ type: 'video', packet: { ...jpeg(0), seq } })
        t.sink.drawFrame.mockClear()
        frame(2)
        t.move()
        // The picture already on the canvas stays until the new line brings one.
        expect(t.session()).toMatchObject({ phase: 'live', hasFirstFrame: true })
        frame(3)
        expect(decodes).toHaveLength(2)
        decodes[0]!(bitmap(640))
        await flushMicrotasks()
        expect(t.sink.drawFrame).not.toHaveBeenCalled()
        decodes[1]!(bitmap(800))
        await flushMicrotasks()
        expect(t.sink.drawFrame).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ width: 800 }),
          800,
          480,
        )
        frame(4)
        expect(decodes).toHaveLength(3)
      })

      it('draws the first replacement frame with its own sequence after a lock', async () => {
        const t = replay()
        t.live('rd-relay')
        t.notice('screen_locked', 8)
        t.move()
        t.ready('rd_2')
        await t.picture()
        await t.pass(16_000)
        expect(t.session()).toMatchObject({ phase: 'live', locked: null, hasFirstFrame: true })
      })

      it('honors a new lock when the desktop keeps the original control id', async () => {
        const t = replay()
        t.live('rd-relay')
        t.notice('screen_locked', 8)
        t.ready('rd_1', 'rd_2')
        t.notice('screen_locked', 0)
        t.move()
        await t.pass(16_000)
        expect(t.session()).toMatchObject({ phase: 'live', locked: 'dark', viewerId: 'rd_1' })
      })

      it('uses the live route id when the window keeps its original viewer id', async () => {
        const t = replay()
        t.live('rd-relay')
        t.notice('screen_locked', 8)
        t.ready('rd_1')
        t.move()
        await t.pass(15_000)
        expect(t.session().viewerError?.code).toBe('frame_timeout')
      })

      it('keeps the wake cooldown for the same viewer only', async () => {
        const t = replay()
        t.live('rd-relay')
        t.notice('display_asleep')
        t.wake()
        t.ready('rd_1')
        await t.pass(1_000)
        t.wake()
        expect(t.inputs()).toEqual([enter])
        t.ready('rd_2')
        t.notice('display_asleep')
        t.move()
        t.wake()
        expect(t.session().notice?.code).toBe('display_asleep')
        expect(t.inputs()).toEqual([enter, enter])
      })

      it('preserves a lock from the new viewer received ahead of live', async () => {
        const t = replay()
        t.live('rd-relay')
        t.notice('screen_locked', 8)
        t.ready('rd_2')
        t.notice('screen_locked', 0)
        t.move()
        await t.pass(16_000)
        expect(t.session()).toMatchObject({ phase: 'live', locked: 'dark' })
        await t.picture()
        expect(t.session().locked).toBe('pictured')
      })
    })

    describe('when the computer returns', () => {
      const online = { state: 'online', peer: true } as const
      const offline = { state: 'offline' } as const
      function report(connection: HostConnection) {
        useHostsStore.setState({
          status: {
            self: { name: 'Here', platform: 'darwin', version: '0.2.18', model: 'Mac' },
            plainTextKey: false,
            keyFailed: false,
            hosts: [
              {
                id: 'host-1',
                publicKey: 'key',
                name: 'Mac',
                platform: 'darwin',
                version: '0.2.18',
                addresses: [],
                deviceName: 'Here',
                addedAt: Date.UTC(2026, 0, 1),
                lastOnlineAt: null,
                removed: false,
                connection,
              },
            ],
          },
        })
      }

      afterEach(() => {
        useHostsStore.setState({ status: null })
        useWebHostStore.setState({ host: null })
      })

      const fail = (t: ReturnType<typeof watch>) =>
        t.last().emit({ type: 'error', error: { code: 'host_offline', message: '' } })

      describe.each(['link first', 'picture first'])('%s', (order) => {
        it.each([59, 61, 120, 301])('reopens once on return after %i seconds', async (seconds) => {
          report(online)
          const t = watch()
          t.ready(1)
          t.live('p2p')
          await t.picture()
          if (order === 'link first') report({ state: 'connecting' })
          t.drop('p2p')
          if (order === 'picture first') report(offline)

          // Fail each scheduled attempt until the link comes back between two tries.
          let elapsed = 0
          for (let i = 0; ; i++) {
            const delay = [0, 1, 2, 4, 8][i] ?? 10
            if (elapsed + delay > seconds) break
            elapsed += delay
            await t.pass(delay * 1000)
            expect(t.opens).toHaveLength(i + 2)
            fail(t)
          }
          await t.pass((seconds - elapsed) * 1000)
          const count = t.opens.length
          report(online)
          await t.pass(999)
          expect(t.opens).toHaveLength(count + 1)
          expect(t.last().params).toMatchObject({
            replaces: 'rd_1',
            displayIndex: 1,
            quality: 'crisp',
          })
          expect(t.last().params?.takeOver).toBeUndefined()
          const opening = t.last()
          report({ ...online, rtt: 8 })
          report(offline)
          report(online)
          await t.pass(10_000)
          expect(t.opens.filter((o) => !o.isClosed())).toEqual([opening])
          expect(t.opens).toHaveLength(count + 1)
          t.ready(1)
          t.live('p2p')
          await t.picture()
          expect(t.session()).toMatchObject({
            phase: 'live',
            hasFirstFrame: true,
            heldFrame: false,
          })
        })
      })

      const home = {
        id: 'home',
        name: 'Home',
        platform: null,
        version: null,
        address: null,
        connection: online,
        lastOnlineAt: null,
        device: { id: null, name: 'Here' },
      }

      it('wakes the web home screen only on its own link returning', async () => {
        useWebHostStore.setState({ host: home })
        const t = watch(null)
        t.live('p2p')
        t.drop('p2p')
        await t.pass(0)
        fail(t)
        useWebHostStore.setState({ host: { ...home, connection: offline } })
        report(offline)
        report(online)
        expect(t.opens).toHaveLength(2)
        useWebHostStore.setState({ host: home })
        expect(t.opens).toHaveLength(3)
        await t.pass(1000)
        expect(t.opens).toHaveLength(3)
      })

      it.each([
        ['waiting', 'other_account'],
        ['opening', 'removed'],
        ['live', 'update_host'],
        ['opening', 'update_client'],
      ] as const)('ends the web home viewer while %s on %s', async (phase, reason) => {
        useWebHostStore.setState({ host: home })
        const t = watch(null)
        t.ready()
        t.live('p2p')
        await t.picture()
        useWebHostStore.setState({ host: { ...home, connection: offline } })
        if (phase !== 'live') {
          t.drop('p2p')
          await t.pass(0)
          expect(t.opens).toHaveLength(2)
          if (phase === 'waiting') fail(t)
        }
        const count = t.opens.length
        useWebHostStore.setState({ host: { ...home, connection: { state: 'stopped', reason } } })
        expect(t.last().isClosed()).toBe(true)
        expect(t.session()).toBeUndefined()
        expect(vi.getTimerCount()).toBe(0)
        t.drop('p2p')
        setRemoteDesktopDocumentHidden(null, false)
        useWebHostStore.setState({ host: { ...home, connection: offline } })
        useWebHostStore.setState({ host: home })
        await t.pass(301_000)
        expect(t.opens).toHaveLength(count)
      })

      it('does not open the web home screen after its link already stopped', () => {
        useWebHostStore.setState({
          host: { ...home, connection: { state: 'stopped', reason: 'other_account' } },
        })
        const t = watch(null)
        expect(t.opens).toHaveLength(0)
        expect(t.session()).toBeUndefined()
        expect(vi.getTimerCount()).toBe(0)
      })

      it.each(['desktop', 'web'])(
        'uses one %s return during an opening after it fails',
        async (kind) => {
          const web = kind === 'web'
          const link = (up: boolean) => {
            const connection = up ? online : offline
            if (web) useWebHostStore.setState({ host: { ...home, connection } })
            else report(connection)
          }
          link(true)
          const t = watch(web ? null : 'host-1')
          t.live('p2p')
          await t.picture()
          link(false)
          t.drop('p2p')
          for (const wait of [0, 1000, 2000, 4000, 8000]) {
            await t.pass(wait)
            fail(t)
          }
          await t.pass(10_000)
          const count = t.opens.length
          const pending = t.last()
          link(true)
          link(false)
          link(true)
          await t.pass(10)
          expect(t.last()).toBe(pending)
          fail(t)
          expect(t.opens).toHaveLength(count + 1)
          expect(t.opens.filter((o) => !o.isClosed())).toEqual([t.last()])
          link(true)
          fail(t)
          await t.pass(9_999)
          expect(t.opens).toHaveLength(count + 1)
          await t.pass(1)
          expect(t.opens).toHaveLength(count + 2)
        },
      )

      it.each([
        ['ice_failed', undefined, 3],
        ['closed', undefined, 3],
        ['closed', 2000, 2],
        ['symmetric_nat', undefined, 2],
      ] as const)(
        'handles a web return during %s with delay %s',
        async (p2pReason, retryAfterMs, count) => {
          useWebHostStore.setState({ host: { ...home, connection: offline } })
          const t = watch(null)
          t.live('p2p')
          t.drop('p2p')
          await t.pass(0)
          useWebHostStore.setState({ host: home })
          t.last().emit({
            type: 'error',
            error: {
              code: 'restricted',
              message: '',
              officialRelayRestricted: true,
              p2pReason,
              retryAfterMs,
            },
          })
          expect(t.opens).toHaveLength(count)
        },
      )

      it.each(['success', 'stop', 'change screen', 'busy', 'change computer'])(
        'discards a return during opening on %s',
        async (end) => {
          const web = end === 'change computer'
          if (web) useWebHostStore.setState({ host: { ...home, connection: offline } })
          else report(offline)
          const t = watch(web ? null : 'host-1')
          t.live('p2p')
          t.drop('p2p')
          await t.pass(0)
          if (web) {
            useWebHostStore.setState({ host: home })
            useWebHostStore.setState({ host: { ...home, id: 'different' } })
          } else report(online)
          if (end === 'success') {
            t.live('p2p')
            await t.picture()
          } else if (end === 'stop') disconnectRemoteDesktopSession('host-1', 'user')
          else if (end === 'busy') {
            t.last().emit({ type: 'error', error: { code: 'busy', message: '' } })
          } else {
            if (!web) {
              await selectRemoteDesktopDisplay('host-1', 1)
              await selectRemoteDesktopDisplay('host-1', 0)
            }
            fail(t)
          }
          await t.pass(999)
          expect(t.opens).toHaveLength(2)
          if (end === 'success' || end === 'stop') {
            await t.pass(10_000)
            expect(t.opens).toHaveLength(2)
          }
        },
      )

      it('keeps the original deadline when an early return fails', async () => {
        const t = watch()
        t.live('p2p')
        report(offline)
        t.drop('p2p')
        await t.pass(0)
        fail(t)
        await t.pass(1_000)
        fail(t)
        await t.pass(1_800)
        report(online)
        expect(t.opens).toHaveLength(4)
        await t.pass(100)
        fail(t)
        report({ ...online, rtt: 9 })
        await t.pass(99)
        expect(t.opens).toHaveLength(4)
        await t.pass(1)
        expect(t.opens).toHaveLength(5)
        fail(t)
        await t.pass(3_999)
        expect(t.opens).toHaveLength(5)
        await t.pass(1)
        expect(t.opens).toHaveLength(6)
      })

      it('counts an early opening still in progress at the deadline only once', async () => {
        const t = watch()
        t.live('p2p')
        report(offline)
        t.drop('p2p')
        await t.pass(0)
        fail(t)
        await t.pass(900)
        report(online)
        const opening = t.last()
        await t.pass(100)
        expect(t.opens.filter((o) => !o.isClosed())).toEqual([opening])
        fail(t)
        await t.pass(1_999)
        expect(t.opens).toHaveLength(3)
        await t.pass(1)
        expect(t.opens).toHaveLength(4)
      })

      it.each([
        'leave',
        'disconnect',
        'other_account',
        'removed',
        'host_disconnected',
        'host_disabled',
        'permissions_missing',
        'plugin_not_installed',
      ] as const)('does not reopen after %s', async (reason) => {
        report(online)
        const t = watch()
        t.live('p2p')
        await t.picture()
        report(offline)
        t.drop('p2p')
        await t.pass(0)
        if (reason === 'host_disconnected') {
          t.last().emit({ type: 'closed', reason })
        } else if (
          reason === 'host_disabled' ||
          reason === 'permissions_missing' ||
          reason === 'plugin_not_installed'
        ) {
          t.last().emit({
            type: 'error',
            error: { code: 'unavailable', message: '', errorReason: reason },
          })
          expect(t.session().viewerError?.errorReason).toBe(reason)
        } else {
          fail(t)
          if (reason === 'leave') detachRemoteDesktopViewer('host-1')
          else if (reason === 'disconnect') disconnectRemoteDesktopSession('host-1')
          else
            pruneRemoteDesktopSessions(
              reason === 'removed'
                ? []
                : [{ id: 'host-1', connection: { state: 'stopped', reason } }],
            )
        }
        await t.pass(301_000)
        report(online)
        await t.pass(10_000)
        expect(t.opens).toHaveLength(2)
      })
    })

    it.each(['audio first', 'control first', 'manual stop'])(
      'restores the saved speaker choice after plugin_stopped (%s)',
      async (order) => {
        let saved = true
        const preference = vi.fn(async (_id: string, value: boolean | null) => {
          if (value !== null) saved = value
          return saved
        })
        const audio = new ViewerSound(
          'host-1',
          () => ({ close: vi.fn(), push: vi.fn() }),
          false,
          preference,
        )
        const t = watch('host-1', audio)
        const old = t.last()
        t.live('p2p')
        audio.available(true)
        await t.picture()
        expect(old.handle.listen).toHaveBeenCalledExactlyOnceWith(true, expect.any(Number))
        if (order === 'manual stop') audio.toggle()
        if (order === 'audio first') {
          old.emit({ type: 'audio-ended' })
          t.ready()
          await t.pass(1200)
          expect(audio.snapshot()).toEqual({ on: false })
          expect(old.handle.listen).toHaveBeenCalledTimes(2)
        }
        old.emit({ type: 'closed', reason: 'plugin_stopped' })
        audio.available(false)
        expect(t.session().phase).toBe('reconnecting')
        await t.pass(0)
        expect(t.opens).toHaveLength(2)
        t.ready()
        t.live('p2p')
        audio.available(true)
        await t.picture()
        old.emit({ type: 'audio-ended' })
        await t.pass(1500)
        expect(t.session()).toMatchObject({ phase: 'live', hasFirstFrame: true })
        expect(saved).toBe(order !== 'manual stop')
        expect(audio.snapshot().on).toBe(saved)
        if (saved)
          expect(t.last().handle.listen).toHaveBeenCalledExactlyOnceWith(true, expect.any(Number))
        else expect(t.last().handle.listen).not.toHaveBeenCalled()
        expect(preference.mock.calls.filter(([, value]) => value === null)).toHaveLength(2)
      },
    )

    it.each(['rd-relay', 'own-relay', 'relay', 'p2p', 'lan-direct'] as const)(
      'comes back over %s at once, keeping its last frame until the next one',
      async (route) => {
        const t = watch()
        t.ready(1)
        t.live(route)
        await t.picture()
        expect(t.sink.resizeCanvas).toHaveBeenCalledTimes(1)
        await t.pass(60_000)
        t.drop(route)
        expect(t.session()).toMatchObject({ phase: 'reconnecting', heldFrame: true })
        await t.pass(0)
        expect(t.opens).toHaveLength(2)
        expect(t.last().params).toMatchObject({
          bypassP2pBackoff: true,
          lastRoute: route,
          replaces: 'rd_1',
          displayIndex: 1,
        })
        t.last().emit({ type: 'phase', phase: 'connecting' })
        expect(t.session().phase).toBe('reconnecting')
        t.ready(1)
        t.live(route)
        expect(t.session()).toMatchObject({ phase: 'live', heldFrame: true, hasFirstFrame: false })
        await t.picture()
        expect(t.session()).toMatchObject({ phase: 'live', heldFrame: false, hasFirstFrame: true })
        // Sizing the canvas again would have cleared it.
        expect(t.sink.resizeCanvas).toHaveBeenCalledTimes(1)
      },
    )

    it('is tried for as long as it takes, whatever goes wrong meanwhile', async () => {
      const t = watch()
      t.live('rd-relay')
      await t.picture()
      t.drop('rd-relay')
      for (let i = 0; i < 50; i++) {
        await t.pass(10_000)
        expect(t.opens).toHaveLength(i + 2)
        if (i % 2) t.last().emit({ type: 'error', error: { code: 'host_offline', message: '' } })
        else await t.pass(30_000)
      }
      await t.pass(10_000)
      t.live('p2p')
      // It opens, and yet no picture comes.
      await t.pass(15_000)
      expect(t.session()).toMatchObject({ phase: 'reconnecting', heldFrame: true })
      await t.pass(10_000)
      t.live('p2p')
      await t.picture()
      expect(t.session()).toMatchObject({ phase: 'live', heldFrame: false })
    })

    it.each<[string, (t: ReturnType<typeof watch>) => void, string]>([
      ['the user closes it', () => disconnectRemoteDesktopSession('host-1'), 'closed'],
      [
        'the other computer ends it',
        (t) =>
          t.last().emit({
            type: 'control',
            message: { type: 'session.closed', viewerId: 'rd_1', reason: 'host_disconnected' },
          }),
        'closed',
      ],
      [
        'it may not go on',
        (t) => {
          t.drop('rd-relay')
          vi.advanceTimersByTime(0)
          t.last().emit({
            type: 'error',
            error: { code: 'restricted', message: '', relayReason: 'forbidden' },
          })
        },
        'error',
      ],
    ])('stays closed when %s', async (_name, end, phase) => {
      const t = watch()
      t.live('rd-relay')
      await t.picture()
      end(t)
      const tries = t.opens.length
      await t.pass(120_000)
      expect(t.opens).toHaveLength(tries)
      expect(t.session().phase).toBe(phase)
    })

    it('waits for the user when nobody watches it', async () => {
      const t = watch()
      t.live('rd-relay')
      await t.picture()
      detachRemoteDesktopViewer('host-1')
      t.drop('rd-relay')
      await t.pass(60_000)
      expect(t.opens).toHaveLength(1)
      attachRemoteDesktopViewer('host-1', 'Mac', t.sink)
      expect(t.opens).toHaveLength(2)
      expect(t.session()).toMatchObject({ phase: 'connecting', heldFrame: false })
    })

    it('resumes a hidden live sink on replacement and ignores its late visibility events', async () => {
      const t = watch()
      t.live('p2p')
      await t.picture()
      setRemoteDesktopDocumentHidden('host-1', true)
      t.last().sent.length = 0
      attachRemoteDesktopViewer('host-1', 'Mac', { ...t.sink })
      expect(t.last().sent).toContainEqual({ type: 'video.pause', paused: false })
      expect(t.last().sent).toContainEqual({ type: 'video.requestKeyframe' })
      setRemoteDesktopDocumentHidden('host-1', true, t.sink)
      expect(t.last().sent).not.toContainEqual({ type: 'video.pause', paused: true })
      expect(t.session().hasFirstFrame).toBe(false)
      await t.picture()
      expect(t.session().hasFirstFrame).toBe(true)
    })

    it('asks for no picture while the window is hidden, and at once when it is back', async () => {
      const t = watch()
      t.live('p2p')
      await t.picture()
      setRemoteDesktopDocumentHidden('host-1', true)
      t.drop('p2p')
      await t.pass(0)
      t.live('p2p')
      expect(t.last().sent).toContainEqual({ type: 'video.pause', paused: true })
      t.drop('p2p')
      setRemoteDesktopDocumentHidden('host-1', false)
      expect(t.opens).toHaveLength(3)
    })

    it('keeps a relay question past the connect timeout and retires it on retry', async () => {
      const t = watch()
      const first = vi.fn()
      Object.assign(t.last().handle, { answerConsent: first })
      t.last().emit({ type: 'rd-consent', nodeName: 'Bluebird' })
      const question = t.session().relayConsent!
      await t.pass(120_000)
      expect(t.opens).toHaveLength(1)
      expect(t.session().relayConsent).toBe(question)
      disconnectRemoteDesktopSession('host-1', 'user')
      reconnectRemoteDesktopSession('host-1', 'Mac')
      expect(t.opens).toHaveLength(2)
      const second = vi.fn()
      Object.assign(t.last().handle, { answerConsent: second })
      t.last().emit({ type: 'rd-consent', nodeName: 'Bluebird' })
      question.answer(true)
      expect(first).not.toHaveBeenCalled()
      expect(second).not.toHaveBeenCalled()
      t.session().relayConsent!.answer(true)
      expect(second).toHaveBeenCalledExactlyOnceWith(true)
      t.live('rd-relay')
      expect(t.session().phase).toBe('live')
    })

    it('does not ask about a relay again that was refused', async () => {
      const t = watch()
      t.live('p2p')
      await t.picture()
      t.drop('p2p')
      await t.pass(0)
      const answerConsent = vi.fn()
      Object.assign(t.last().handle, { answerConsent })
      t.last().emit({ type: 'rd-consent', nodeName: 'Bluebird' })
      t.session().relayConsent!.answer(false)
      expect(answerConsent).toHaveBeenCalledWith(false)
      t.last().emit({ type: 'error', error: { code: 'restricted', message: '' } })
      await t.pass(1_000)
      expect(t.last().params).toMatchObject({ nodeDeclined: true })
    })

    it('goes on as it was when it only moves to another route', async () => {
      const t = watch()
      t.live('rd-relay')
      await t.picture()
      await t.pass(10_000)
      const said = t.last().sent.length
      t.last().emit({ type: 'phase', phase: 'live', routeKind: 'p2p', viewerId: 'rd_moved' })
      expect(t.last().sent).toHaveLength(said)
      expect(t.session()).toMatchObject({
        phase: 'live',
        routeKind: 'p2p',
        nodeName: undefined,
        hasFirstFrame: true,
      })
      t.drop('p2p')
      await t.pass(0)
      expect(t.last().params).toMatchObject({
        replaces: 'rd_moved',
        lastRoute: 'rd-relay',
        avoidP2p: true,
      })
    })

    it('defers the first picture timeout during capture failure', async () => {
      const t = watch()
      t.live('p2p')
      t.last().emit({
        type: 'control',
        message: { type: 'notice', code: 'capture_failed', message: '' },
      })
      await t.pass(31_000)
      expect(t.session()).toMatchObject({ phase: 'live', notice: { code: 'capture_failed' } })
      await t.picture()
      expect(t.session()).toMatchObject({ hasFirstFrame: true, notice: null })
    })

    it('stays open without a picture when the other computer says why', async () => {
      const t = watch()
      t.live('p2p')
      t.last().emit({
        type: 'control',
        message: { type: 'notice', code: 'display_asleep', message: '' },
      })
      await t.pass(600_000)
      expect(t.opens).toHaveLength(1)
      expect(t.session()).toMatchObject({ phase: 'live', notice: { code: 'display_asleep' } })
    })
  })

  it('follows keyboard focus within the viewer stage only in windowed mode', () => {
    const stop = vi.fn()
    const capture = vi.fn(() => stop)
    const page = Object.assign(new EventTarget(), {
      kettu: { remoteDesktop: { systemKeys: { capture } } },
    })
    const sidebar = new EventTarget()
    const input = new EventTarget()
    const stage = Object.assign(new EventTarget(), {
      contains: (target: EventTarget | null): boolean => target === input || target === stage,
    })
    const doc = Object.assign(new EventTarget(), {
      hidden: false,
      hasFocus: () => true,
      activeElement: sidebar,
    })
    vi.stubGlobal('window', page)
    vi.stubGlobal('document', doc)
    const windowed = watchSystemKeys(
      'host',
      true,
      'live',
      'control',
      vi.fn(),
      stage as unknown as HTMLElement,
    )
    expect(capture).not.toHaveBeenCalled()
    doc.activeElement = input
    stage.dispatchEvent(new Event('focusin'))
    expect(capture).toHaveBeenCalledOnce()
    stage.dispatchEvent(Object.assign(new Event('focusout'), { relatedTarget: stage }))
    doc.activeElement = stage
    stage.dispatchEvent(new Event('focusin'))
    expect(stop).not.toHaveBeenCalled()
    expect(capture).toHaveBeenCalledOnce()
    doc.activeElement = sidebar
    stage.dispatchEvent(Object.assign(new Event('focusout'), { relatedTarget: sidebar }))
    expect(stop).toHaveBeenCalledOnce()
    windowed?.()

    const fullscreen = watchSystemKeys('host', true, 'live', 'control', vi.fn(), 'fullscreen')
    expect(capture).toHaveBeenCalledTimes(2)
    doc.activeElement = input
    stage.dispatchEvent(new Event('focusin'))
    doc.activeElement = sidebar
    stage.dispatchEvent(Object.assign(new Event('focusout'), { relatedTarget: sidebar }))
    expect(capture).toHaveBeenCalledTimes(2)
    expect(stop).toHaveBeenCalledOnce()
    fullscreen?.()
    expect(stop).toHaveBeenCalledTimes(2)
  })

  it('captures system shortcuts only during focused live control and releases held keys', async () => {
    const stop = vi.fn()
    const capture = vi.fn<(listener: (event: SystemKeyEvent) => void) => () => void>(() => stop)
    const access = vi.fn()
    const page = Object.assign(new EventTarget(), {
      kettu: { remoteDesktop: { systemKeys: { capture } } },
    })
    let focused = false
    const doc = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => focused })
    vi.stubGlobal('window', page)
    vi.stubGlobal('document', doc)
    const fake = createFakeBinaryHandle()
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => fake.handle,
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => fakeNow,
      monotonicMs: () => fakeNow,
      idleSuspendMs: 5 * 60_000,
    })
    attachRemoteDesktopViewer('host', 'Mac', noopCanvasSink)
    fake.emit({ type: 'phase', phase: 'live', routeKind: 'p2p' })
    fake.emit({
      type: 'control',
      message: { type: 'mode.changed', viewerId: 'v-1', mode: 'control', activeController: null },
    })
    await paint(fake)
    focused = true
    watchSystemKeys('host', false, 'live', 'control', access, 'fullscreen')?.()
    watchSystemKeys('host', true, 'paused', 'control', access, 'fullscreen')?.()
    watchSystemKeys('host', true, 'live', 'view', access, 'fullscreen')?.()
    focused = false
    const cleanup = watchSystemKeys('host', true, 'live', 'control', access, 'fullscreen')
    expect(capture).not.toHaveBeenCalled()
    focused = true
    page.dispatchEvent(new Event('focus'))
    page.dispatchEvent(new Event('focus'))
    expect(capture).toHaveBeenCalledOnce()
    const receive = capture.mock.calls[0]![0]
    const tab = {
      type: 'key',
      code: 'Tab',
      action: 'down',
      repeat: false,
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    } as const
    fake.sent.length = 0
    receive(tab)
    expect(fake.sent).toEqual([
      { type: 'input', event: { kind: 'key', code: 'Tab', action: 'down', modifiers: ['meta'] } },
    ])
    focused = false
    page.dispatchEvent(new Event('blur'))
    expect(stop).toHaveBeenCalledOnce()
    expect(fake.sent.slice(1)).toEqual([
      { type: 'input', event: { kind: 'key', code: 'Tab', action: 'up', modifiers: [] } },
      { type: 'input.releaseAll' },
    ])
    focused = true
    page.dispatchEvent(new Event('focus'))
    fake.sent.length = 0
    receive(tab)
    expect(fake.sent).toEqual([])
    capture.mock.calls[1]![0]({ type: 'accessibility' })
    expect(access).toHaveBeenLastCalledWith(true)
    doc.hidden = true
    doc.dispatchEvent(new Event('visibilitychange'))
    expect(stop).toHaveBeenCalledTimes(2)
    doc.hidden = false
    doc.dispatchEvent(new Event('visibilitychange'))
    const next = capture.mock.calls[2]![0]
    next({ type: 'ready' })
    expect(access).toHaveBeenLastCalledWith(false)
    next({ ...tab, repeat: true })
    expect(fake.sent).toEqual([])
    next(tab)
    next({ type: 'stopped' })
    expect(fake.sent.at(-1)).toEqual({ type: 'input.releaseAll' })
    expect(capture).toHaveBeenCalledTimes(3)
    cleanup?.()
    page.dispatchEvent(new Event('focus'))
    expect(stop).toHaveBeenCalledTimes(3)
    expect(capture).toHaveBeenCalledTimes(3)
  })

  it('tracks viewer keys and emits key-ups plus input.releaseAll on blur, visibility hide, display switch, mode switch, and disconnect', async () => {
    const fake = createFakeBinaryHandle()
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => fake.handle,
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => fakeNow,
      monotonicMs: () => fakeNow,
      idleSuspendMs: 5 * 60_000,
    })

    attachRemoteDesktopViewer('host-win', 'Win11 PC', noopCanvasSink)
    fake.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
    fake.emit({
      type: 'control',
      message: {
        type: 'session.ready',
        viewerId: 'v-win',
        mode: 'control',
        codec: 'h264',
        hardware: true,
        width: 1920,
        height: 1080,
        displays: [],
        activeDisplayIndex: 0,
      },
    })

    const baseKey = {
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      isComposing: false,
    }

    await paint(fake)
    // 1. Uncaptured standalone ControlLeft / MetaLeft never send key-down to the host.
    fake.sent.length = 0
    expect(
      sendRemoteDesktopKeyEvent(
        'host-win',
        'down',
        { ...baseKey, code: 'ControlLeft', ctrlKey: true },
        { captureShortcuts: false },
      ),
    ).toBe(false)
    expect(
      sendRemoteDesktopKeyEvent(
        'host-win',
        'down',
        { ...baseKey, code: 'MetaLeft', metaKey: true },
        { captureShortcuts: false },
      ),
    ).toBe(false)
    expect(fake.sent).toEqual([])

    // 2. Captured MetaLeft + ShiftLeft -> explicit blur/capture-toggle release emits key-ups in
    // reverse order followed by input.releaseAll.
    expect(
      sendRemoteDesktopKeyEvent(
        'host-win',
        'down',
        { ...baseKey, code: 'MetaLeft', metaKey: true },
        { captureShortcuts: true },
      ),
    ).toBe(true)
    expect(
      sendRemoteDesktopKeyEvent(
        'host-win',
        'down',
        { ...baseKey, code: 'ShiftLeft', metaKey: true, shiftKey: true },
        { captureShortcuts: true },
      ),
    ).toBe(true)
    fake.sent.length = 0
    releaseRemoteDesktopInputs('host-win')
    expect(fake.sent).toEqual([
      { type: 'input', event: { kind: 'key', code: 'ShiftLeft', action: 'up', modifiers: [] } },
      { type: 'input', event: { kind: 'key', code: 'MetaLeft', action: 'up', modifiers: [] } },
      { type: 'input.releaseAll' },
    ])

    // 3. Pointer modifier reconciliation heals a missed modifier keyup on click.
    sendRemoteDesktopKeyEvent(
      'host-win',
      'down',
      { ...baseKey, code: 'AltLeft', altKey: true },
      { captureShortcuts: true },
    )
    fake.sent.length = 0
    reconcileRemoteDesktopModifiers('host-win', baseKey)
    expect(fake.sent).toEqual([
      { type: 'input', event: { kind: 'key', code: 'AltLeft', action: 'up', modifiers: [] } },
    ])

    // 4. Document hidden releases tracked keys + input.releaseAll before video.pause(true).
    sendRemoteDesktopKeyEvent(
      'host-win',
      'down',
      { ...baseKey, code: 'ShiftLeft', shiftKey: true },
      { captureShortcuts: false },
    )
    fake.sent.length = 0
    setRemoteDesktopDocumentHidden('host-win', true)
    expect(fake.sent).toEqual([
      { type: 'input', event: { kind: 'key', code: 'ShiftLeft', action: 'up', modifiers: [] } },
      { type: 'input.releaseAll' },
      { type: 'video.pause', paused: true },
    ])
    setRemoteDesktopDocumentHidden('host-win', false)

    // 5. Display switch releases held keys before session.selectDisplay.
    sendRemoteDesktopKeyEvent(
      'host-win',
      'down',
      { ...baseKey, code: 'KeyD' },
      { captureShortcuts: false },
    )
    fake.sent.length = 0
    await selectRemoteDesktopDisplay('host-win', 1)
    expect(fake.sent).toEqual([
      { type: 'input', event: { kind: 'key', code: 'KeyD', action: 'up', modifiers: [] } },
      { type: 'input.releaseAll' },
      { type: 'session.selectDisplay', displayIndex: 1 },
    ])

    expect(sendRemoteDesktopKeyEvent('host-win', 'down', { ...baseKey, code: 'KeyA' })).toBe(false)
    fake.emit({
      type: 'control',
      message: { type: 'displays.changed', activeDisplayIndex: 1, displays: screens },
    })
    await paint(fake, 1)

    // 6. Switching to read-only ('view') releases held keys before session.setMode('view'), and
    // once in 'view' mode releaseRemoteDesktopInputs is a silent no-op.
    sendRemoteDesktopKeyEvent(
      'host-win',
      'down',
      { ...baseKey, code: 'KeyA' },
      { captureShortcuts: false },
    )
    fake.sent.length = 0
    await toggleRemoteDesktopReadOnly('host-win')
    expect(fake.sent).toEqual([
      { type: 'input', event: { kind: 'key', code: 'KeyA', action: 'up', modifiers: [] } },
      { type: 'input.releaseAll' },
      { type: 'session.setMode', mode: 'view' },
    ])
    fake.emit({
      type: 'control',
      message: {
        type: 'mode.changed',
        viewerId: 'v-win',
        mode: 'view',
        activeController: null,
      },
    })
    fake.sent.length = 0
    releaseRemoteDesktopInputs('host-win')
    expect(fake.sent).toEqual([])

    // 7. Re-enter control mode and verify disconnect releases held keys + input.releaseAll before close.
    await setRemoteDesktopMode('host-win', 'control')
    fake.emit({
      type: 'control',
      message: {
        type: 'mode.changed',
        viewerId: 'v-win',
        mode: 'control',
        activeController: {
          viewerId: 'v-win',
          deviceId: 'local',
          deviceName: 'Mac',
          via: 'direct',
        },
      },
    })
    sendRemoteDesktopKeyEvent(
      'host-win',
      'down',
      { ...baseKey, code: 'ControlLeft', ctrlKey: true },
      { captureShortcuts: true },
    )
    fake.sent.length = 0
    disconnectRemoteDesktopSession('host-win', 'user')
    expect(fake.sent).toEqual([
      { type: 'input', event: { kind: 'key', code: 'ControlLeft', action: 'up', modifiers: [] } },
      { type: 'input.releaseAll' },
    ])
    expect(fake.isClosed()).toBe(true)
  })

  it('ignores stale JPEG decode callbacks and resets jpegBusy across reconnects (#6928)', async () => {
    const decodeQueue: Deferred<ImageBitmap>[] = []
    const createImageBitmapMock = vi.fn(() => {
      const deferred = createDeferred<ImageBitmap>()
      decodeQueue.push(deferred)
      return deferred.promise
    })
    vi.stubGlobal('createImageBitmap', createImageBitmapMock)

    const opens: ReturnType<typeof createFakeBinaryHandle>[] = []
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => {
        const fake = createFakeBinaryHandle()
        opens.push(fake)
        return fake.handle
      },
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => false,
      now: () => fakeNow,
      monotonicMs: () => fakeNow,
      idleSuspendMs: 5 * 60_000,
    })

    const drawFrame = vi.fn(() => true)
    const sink: RemoteDesktopCanvasSink = { drawFrame, resizeCanvas: vi.fn() }
    attachRemoteDesktopViewer('host-jpeg', 'Mac', sink)
    const conn1 = opens[0]!
    conn1.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })

    const makeJpegPacket = (seq: number) => ({
      type: 'video' as const,
      packet: {
        kind: 'jpeg' as const,
        displayIndex: 0,
        cursorIncluded: true,
        hardwareEncoded: false,
        seq,
        timestampUs: seq * 16_667,
        width: 1280,
        height: 720,
        payload: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
      },
    })

    // Start decoding JPEG seq 1 on connection 1.
    conn1.emit(makeJpegPacket(1))
    expect(createImageBitmapMock).toHaveBeenCalledTimes(1)

    // Reconnect before seq 1 finishes decoding.
    reconnectRemoteDesktopSession('host-jpeg', 'Mac')
    const conn2 = opens[1]!
    conn2.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })

    // jpegBusy must be reset so connection 2's first JPEG frame is decoded instead of dropped.
    conn2.emit(makeJpegPacket(10))
    expect(createImageBitmapMock).toHaveBeenCalledTimes(2)
    expect(useRemoteDesktopSessionsStore.getState().byKey['host-jpeg']?.droppedFrames).toBe(0)

    // Stale bitmap from connection 1 resolves: must close without drawing, recording metrics,
    // sending decode ack on conn2, or clearing conn2's jpegBusy flag.
    const staleBitmap = { width: 640, height: 480, close: vi.fn() } as unknown as ImageBitmap
    conn2.sent.length = 0
    decodeQueue[0]!.resolve(staleBitmap)
    await flushMicrotasks()

    expect(staleBitmap.close).toHaveBeenCalledTimes(1)
    expect(drawFrame).not.toHaveBeenCalled()
    expect(useRemoteDesktopSessionsStore.getState().byKey['host-jpeg']?.hasFirstFrame).toBe(false)
    expect(conn2.sent.some((m) => m.type === 'video.ack' && m.seq === 1)).toBe(false)

    // Connection 2 is still decoding seq 10, so seq 11 must be dropped because jpegBusy stayed true.
    conn2.emit(makeJpegPacket(11))
    expect(createImageBitmapMock).toHaveBeenCalledTimes(2)
    expect(useRemoteDesktopSessionsStore.getState().byKey['host-jpeg']?.droppedFrames).toBe(1)

    // Connection 2's seq 10 finishes: draws, updates metrics, sends decode ack, and clears jpegBusy.
    const freshBitmap = { width: 1280, height: 720, close: vi.fn() } as unknown as ImageBitmap
    fakeNow += 12
    decodeQueue[1]!.resolve(freshBitmap)
    await flushMicrotasks()

    expect(drawFrame).toHaveBeenCalledTimes(1)
    expect(drawFrame).toHaveBeenCalledWith(freshBitmap, 1280, 720)
    expect(freshBitmap.close).toHaveBeenCalledTimes(1)
    const snap = useRemoteDesktopSessionsStore.getState().byKey['host-jpeg']!
    expect(snap.hasFirstFrame).toBe(true)
    expect(snap.resolution).toEqual({ width: 1280, height: 720 })
    expect(conn2.sent).toContainEqual({ type: 'video.ack', seq: 10, decodeMs: 12 })

    // Next frame on connection 2 decodes normally now that jpegBusy is false again.
    conn2.emit(makeJpegPacket(12))
    expect(createImageBitmapMock).toHaveBeenCalledTimes(3)
  })

  it('drops stale legacy control RPC responses after reconnect (#6928)', async () => {
    const setModeDeferred = createDeferred<{ mode: 'view' | 'control'; activeController: null }>()
    const takeOverDeferred = createDeferred<{
      mode: 'control'
      activeController: {
        viewerId: string
        deviceId: string
        deviceName: string
        via: 'direct'
      }
    }>()
    const toggleDeferred = createDeferred<{ mode: 'view' | 'control'; activeController: null }>()
    const selectDisplayDeferred = createDeferred<{
      activeDisplayIndex: number
      display: {
        id: number
        index: number
        name: string
        width: number
        height: number
        scaleFactor: number
        primary: boolean
      }
    }>()

    let openCount = 0
    let setModeCallCount = 0
    const requestMock = vi.fn((_hostId: string | null, method: string) => {
      if (method === 'remoteDesktop.status') return Promise.resolve(makeStatus())
      if (method === 'remoteDesktop.close') return Promise.resolve({ ok: true })
      if (method === 'remoteDesktop.open') {
        openCount += 1
        return Promise.resolve({
          viewerId: openCount === 1 ? 'v-old' : 'v-new',
          mode: 'control',
          displays: [
            {
              id: 1,
              index: 0,
              name: 'Primary',
              width: 1920,
              height: 1080,
              scaleFactor: 2,
              primary: true,
            },
            {
              id: 2,
              index: 1,
              name: 'Secondary',
              width: 1920,
              height: 1080,
              scaleFactor: 2,
              primary: false,
            },
          ],
          activeDisplayIndex: 0,
          codec: 'h264',
          hardwareEncoder: true,
          width: 1920,
          height: 1080,
          activeController: {
            viewerId: openCount === 1 ? 'v-old' : 'v-new',
            deviceId: 'local',
            deviceName: 'Mac',
            via: 'direct',
          },
        })
      }
      if (method === 'remoteDesktop.setMode') {
        setModeCallCount += 1
        return setModeCallCount === 1 ? setModeDeferred.promise : toggleDeferred.promise
      }
      if (method === 'remoteDesktop.takeOver') return takeOverDeferred.promise
      if (method === 'remoteDesktop.selectDisplay') return selectDisplayDeferred.promise
      return Promise.resolve({ ok: true })
    })

    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => null,
      request: requestMock as never,
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => fakeNow,
      monotonicMs: () => fakeNow,
      idleSuspendMs: 5 * 60_000,
    })

    attachRemoteDesktopViewer('host-rpc', 'Legacy Host', noopCanvasSink)
    await flushMicrotasks()
    expect(useRemoteDesktopSessionsStore.getState().byKey['host-rpc']?.viewerId).toBe('v-old')

    // Start all 4 legacy RPCs on v-old (without awaiting them yet).
    const pSetMode = setRemoteDesktopMode('host-rpc', 'view')
    const pTakeOver = takeOverRemoteDesktopSession('host-rpc')
    const pToggle = toggleRemoteDesktopReadOnly('host-rpc')
    const pSelectDisplay = selectRemoteDesktopDisplay('host-rpc', 1)

    // Reconnect before any of the 4 RPCs settle; new session has viewerId 'v-new', mode 'control', display 0.
    reconnectRemoteDesktopSession('host-rpc', 'Legacy Host')
    await flushMicrotasks()
    const afterReconnect = useRemoteDesktopSessionsStore.getState().byKey['host-rpc']!
    expect(afterReconnect.viewerId).toBe('v-new')
    expect(afterReconnect.mode).toBe('control')
    expect(afterReconnect.activeDisplayIndex).toBe(0)

    // Resolve all stale responses with conflicting values from the old epoch.
    setModeDeferred.resolve({ mode: 'view', activeController: null })
    takeOverDeferred.resolve({
      mode: 'control',
      activeController: {
        viewerId: 'v-old',
        deviceId: 'old-device',
        deviceName: 'Old Mac',
        via: 'direct',
      },
    })
    toggleDeferred.resolve({ mode: 'view', activeController: null })
    selectDisplayDeferred.resolve({
      activeDisplayIndex: 1,
      display: {
        id: 2,
        index: 1,
        name: 'Secondary',
        width: 1920,
        height: 1080,
        scaleFactor: 2,
        primary: false,
      },
    })
    await Promise.all([pSetMode, pTakeOver, pToggle, pSelectDisplay])

    const finalSnap = useRemoteDesktopSessionsStore.getState().byKey['host-rpc']!
    expect(finalSnap.viewerId).toBe('v-new')
    expect(finalSnap.mode).toBe('control')
    expect(finalSnap.activeController?.viewerId).toBe('v-new')
    expect(finalSnap.activeDisplayIndex).toBe(0)
  })

  it('transitions a stuck connecting or p2p session to error after connect timeout and allows reconnect (#6929)', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi
        .fn()
        .mockResolvedValue({ width: 1280, height: 720, close: vi.fn() } as unknown as ImageBitmap),
    )
    const opens: ReturnType<typeof createFakeBinaryHandle>[] = []
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => {
        const fake = createFakeBinaryHandle()
        opens.push(fake)
        return fake.handle
      },
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => fakeNow,
      monotonicMs: () => fakeNow,
      idleSuspendMs: 5 * 60_000,
    })

    // 1. Stuck in 'connecting' (e.g., port never arrives): times out after 30s and closes handle.
    attachRemoteDesktopViewer('host-timeout', 'Stuck Host', noopCanvasSink)
    const conn1 = opens[0]!
    expect(useRemoteDesktopSessionsStore.getState().byKey['host-timeout']?.phase).toBe('connecting')

    vi.advanceTimersByTime(29_999)
    expect(useRemoteDesktopSessionsStore.getState().byKey['host-timeout']?.phase).toBe('connecting')
    expect(conn1.isClosed()).toBe(false)

    vi.advanceTimersByTime(1)
    const timedOut = useRemoteDesktopSessionsStore.getState().byKey['host-timeout']!
    expect(timedOut.phase).toBe('error')
    expect(timedOut.viewerError?.code).toBe('timeout')
    expect(timedOut.viewerError?.errorReason).toBe('connect_timeout')
    expect(conn1.isClosed()).toBe(true)

    // Late messages on the timed-out handle are ignored.
    conn1.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
    expect(useRemoteDesktopSessionsStore.getState().byKey['host-timeout']?.phase).toBe('error')

    // 2. Reconnecting succeeds and reaching 'live' with a first frame clears connect and frame timers.
    reconnectRemoteDesktopSession('host-timeout', 'Stuck Host')
    const conn2 = opens[1]!
    conn2.emit({ type: 'phase', phase: 'p2p', routeKind: 'p2p' })
    conn2.emit({ type: 'phase', phase: 'live', routeKind: 'p2p' })
    conn2.emit({
      type: 'video',
      packet: {
        kind: 'jpeg',
        displayIndex: 0,
        cursorIncluded: true,
        hardwareEncoded: false,
        seq: 1,
        timestampUs: 16_667,
        width: 1280,
        height: 720,
        payload: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
      },
    })
    await flushMicrotasks()
    vi.advanceTimersByTime(60_000)
    expect(useRemoteDesktopSessionsStore.getState().byKey['host-timeout']?.phase).toBe('live')
    expect(conn2.isClosed()).toBe(false)
  })

  it('times out after 15s without a first frame, re-arms after unhiding, and clears on frame or disconnect', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi
        .fn()
        .mockResolvedValue({ width: 1280, height: 720, close: vi.fn() } as unknown as ImageBitmap),
    )
    const opens: ReturnType<typeof createFakeBinaryHandle>[] = []
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => {
        const fake = createFakeBinaryHandle()
        opens.push(fake)
        return fake.handle
      },
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => false,
      now: () => fakeNow,
      monotonicMs: () => fakeNow,
      idleSuspendMs: 5 * 60_000,
    })

    const advance = (ms: number): void => {
      fakeNow += ms
      vi.advanceTimersByTime(ms)
    }

    // 1. Live with no first frame requests keyframes at 1.5s and 4s, then errors with frame_timeout at 15s.
    attachRemoteDesktopViewer('host-first-frame', 'Blank Host', noopCanvasSink)
    const conn1 = opens[0]!
    conn1.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })

    advance(1_500)
    expect(conn1.sent.filter((m) => m.type === 'video.requestKeyframe')).toHaveLength(1)
    advance(2_500)
    expect(conn1.sent.filter((m) => m.type === 'video.requestKeyframe')).toHaveLength(2)
    advance(10_999)
    expect(useRemoteDesktopSessionsStore.getState().byKey['host-first-frame']?.phase).toBe('live')
    expect(conn1.isClosed()).toBe(false)

    advance(1)
    const timedOut = useRemoteDesktopSessionsStore.getState().byKey['host-first-frame']!
    expect(timedOut.phase).toBe('error')
    expect(timedOut.viewerError).toEqual({
      code: 'frame_timeout',
      message: 'No new picture arrived. Try again.',
    })
    expect(conn1.isClosed()).toBe(true)

    // 2. Hiding the page pauses the watchdog; returning without a first frame re-arms a fresh 15s timer.
    reconnectRemoteDesktopSession('host-first-frame', 'Blank Host')
    const conn2 = opens[1]!
    conn2.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })

    advance(10_000)
    setRemoteDesktopDocumentHidden('host-first-frame', true)
    advance(30_000)
    expect(useRemoteDesktopSessionsStore.getState().byKey['host-first-frame']?.phase).toBe('live')
    expect(conn2.isClosed()).toBe(false)

    setRemoteDesktopDocumentHidden('host-first-frame', false)
    advance(14_999)
    expect(useRemoteDesktopSessionsStore.getState().byKey['host-first-frame']?.phase).toBe('live')
    expect(conn2.isClosed()).toBe(false)

    advance(1)
    const rearmedTimedOut = useRemoteDesktopSessionsStore.getState().byKey['host-first-frame']!
    expect(rearmedTimedOut.phase).toBe('error')
    expect(rearmedTimedOut.viewerError?.code).toBe('frame_timeout')
    expect(conn2.isClosed()).toBe(true)

    // 3. A decoded frame clears the watchdog, including across hide/show cycles.
    reconnectRemoteDesktopSession('host-first-frame', 'Blank Host')
    const conn3 = opens[2]!
    conn3.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
    conn3.emit({
      type: 'video',
      packet: {
        kind: 'jpeg',
        displayIndex: 0,
        cursorIncluded: true,
        hardwareEncoded: false,
        seq: 1,
        timestampUs: 16_667,
        width: 1280,
        height: 720,
        payload: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
      },
    })
    await flushMicrotasks()
    setRemoteDesktopDocumentHidden('host-first-frame', true)
    setRemoteDesktopDocumentHidden('host-first-frame', false)
    advance(30_000)
    expect(useRemoteDesktopSessionsStore.getState().byKey['host-first-frame']?.phase).toBe('live')
    expect(conn3.isClosed()).toBe(false)

    // 4. Manual disconnect before 15s cancels the watchdog and preserves closed state.
    reconnectRemoteDesktopSession('host-first-frame', 'Blank Host')
    const conn4 = opens[3]!
    conn4.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
    advance(5_000)
    disconnectRemoteDesktopSession('host-first-frame', 'user')
    advance(20_000)
    const closed = useRemoteDesktopSessionsStore.getState().byKey['host-first-frame']!
    expect(closed.phase).toBe('closed')
    expect(closed.viewerError).toBeNull()
    expect(conn4.isClosed()).toBe(true)
  })

  it('unsubscribes legacy status events when remoteDesktop.open fails (#7118)', async () => {
    const subs: {
      listener: (event: RemoteDesktopEvent) => void
      unsub: ReturnType<typeof vi.fn>
    }[] = []
    const openDeferreds: Deferred<unknown>[] = []
    const requestMock = vi.fn((_hostId: string | null, method: string) => {
      if (method === 'remoteDesktop.status') return Promise.resolve(makeStatus())
      if (method === 'remoteDesktop.close') return Promise.resolve({ ok: true })
      if (method === 'remoteDesktop.open') {
        const deferred = createDeferred<unknown>()
        openDeferreds.push(deferred)
        return deferred.promise
      }
      return Promise.resolve({ ok: true })
    })

    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => null,
      request: requestMock as never,
      subscribe: (_hostId, listener) => {
        const unsub = vi.fn()
        subs.push({ listener, unsub })
        return unsub
      },
      supportsWebCodecs: () => true,
      now: () => fakeNow,
      monotonicMs: () => fakeNow,
      idleSuspendMs: 5 * 60_000,
    })

    // 1. Failed open on current epoch unsubscribes and stops status updates from mutating the errored entry.
    attachRemoteDesktopViewer('host-legacy-fail', 'Legacy Fail', noopCanvasSink)
    expect(subs).toHaveLength(1)
    expect(subs[0]!.unsub).not.toHaveBeenCalled()

    openDeferreds[0]!.reject(Object.assign(new Error('Permission denied'), { code: 'denied' }))
    await flushMicrotasks()

    expect(subs[0]!.unsub).toHaveBeenCalledTimes(1)
    const errored = useRemoteDesktopSessionsStore.getState().byKey['host-legacy-fail']!
    expect(errored.phase).toBe('error')
    expect(errored.viewerError).toEqual({ code: 'denied', message: 'Permission denied' })

    subs[0]!.listener({
      type: 'remoteDesktop.status',
      status: makeStatus({
        activeController: {
          viewerId: 'other-viewer',
          deviceId: 'other',
          deviceName: 'Other Mac',
          via: 'direct',
        },
        agentOperator: { sessionId: 'sess-1', agentName: 'Claude Code' },
        displays: [
          {
            id: 1,
            index: 0,
            name: 'Primary',
            width: 1920,
            height: 1080,
            scaleFactor: 2,
            primary: true,
          },
        ],
      }),
    })

    const afterStatus = useRemoteDesktopSessionsStore.getState().byKey['host-legacy-fail']!
    expect(afterStatus.phase).toBe('error')
    expect(afterStatus.activeController).toBeNull()
    expect(afterStatus.agentOperator).toBeNull()
    expect(afterStatus.displays).toEqual([])

    // 2. A stale open rejection from an earlier epoch must not unsubscribe the newer epoch's listener.
    attachRemoteDesktopViewer('host-legacy-race', 'Legacy Race', noopCanvasSink)
    expect(subs).toHaveLength(2)
    reconnectRemoteDesktopSession('host-legacy-race', 'Legacy Race')
    expect(subs).toHaveLength(3)
    expect(subs[1]!.unsub).toHaveBeenCalledTimes(1)
    expect(subs[2]!.unsub).not.toHaveBeenCalled()

    openDeferreds[2]!.resolve({
      viewerId: 'v-live',
      mode: 'control',
      displays: [],
      activeDisplayIndex: 0,
      codec: 'h264',
      hardwareEncoder: true,
      width: 1920,
      height: 1080,
      activeController: null,
    })
    openDeferreds[1]!.reject(new Error('Stale open failed'))
    await flushMicrotasks()

    expect(subs[2]!.unsub).not.toHaveBeenCalled()
    expect(useRemoteDesktopSessionsStore.getState().byKey['host-legacy-race']?.phase).toBe('live')
    subs[2]!.listener({
      type: 'remoteDesktop.status',
      status: makeStatus({
        agentOperator: { sessionId: 'sess-live', agentName: 'Codex' },
      }),
    })
    expect(
      useRemoteDesktopSessionsStore.getState().byKey['host-legacy-race']?.agentOperator,
    ).toEqual({ sessionId: 'sess-live', agentName: 'Codex' })
  })

  it('propagates structured errorReason on legacy open failure and formats errors per locale', async () => {
    const initialLocale = currentLocale()
    try {
      const requestMock = vi.fn((_hostId: string | null, method: string) => {
        if (method === 'remoteDesktop.status') return Promise.resolve(makeStatus())
        if (method === 'remoteDesktop.open') {
          return Promise.reject(
            new PortRequestError({
              code: 'forbidden',
              message:
                'Remote Desktop permissions (Screen Recording and Accessibility) are not granted on this computer',
              data: { errorReason: 'permissions_missing' },
            }),
          )
        }
        return Promise.resolve({ ok: true })
      })

      resetRemoteDesktopSessionsForTest({
        openBinaryViewer: () => null,
        request: requestMock as never,
        subscribe: () => () => {},
        supportsWebCodecs: () => true,
        now: () => fakeNow,
        monotonicMs: () => fakeNow,
        idleSuspendMs: 5 * 60_000,
      })

      attachRemoteDesktopViewer('host-perm-err', 'Mac Mini', noopCanvasSink)
      await flushMicrotasks()

      const snap = useRemoteDesktopSessionsStore.getState().byKey['host-perm-err']!
      expect(snap.phase).toBe('error')
      expect(snap.viewerError?.errorReason).toBe('permissions_missing')

      applyLanguage('zh-CN')
      const tZh = i18n.getFixedT('zh-CN', ['remoteDesktop', 'yuyu'] as const)
      const tEn = i18n.getFixedT('en', ['remoteDesktop', 'yuyu'] as const)
      const tReqZh = i18n.getFixedT('zh-CN', 'remoteDesktop')
      const tReqEn = i18n.getFixedT('en', 'remoteDesktop')

      expect(formatRemoteDesktopViewerError(snap.viewerError, tZh)).toBe(
        '那台电脑没有给录屏或辅助功能权限。请在它的系统设置里为鱼鱼 Code 打开录屏与系统录音和辅助功能（macOS 27 叫设备控制和数据访问，27.3 起叫系统与App保护覆盖），再重试。',
      )
      expect(formatRemoteDesktopViewerError(snap.viewerError, tEn)).toBe(
        'That computer hasn’t allowed screen recording or control. In its System Settings, allow Yuyu Code under Screen & System Audio Recording and under Accessibility (macOS 27: Device Control and Data Access; 27.3 and later: System & App Protection Override), then retry.',
      )

      const unavailable = {
        code: 'unavailable',
        message: 'Remote host service is not running',
        errorReason: 'failed',
      } as const
      expect(formatRemoteDesktopViewerError(unavailable, tZh)).toBe('无法连接远程桌面。')
      expect(formatRemoteDesktopViewerError(unavailable, tEn)).toBe(
        'Couldn’t connect to Remote Desktop.',
      )

      // Every structured reason has distinct localized text in en and zh-CN without raw placeholders.
      for (const reason of REMOTE_DESKTOP_ERROR_REASONS) {
        const enText = formatRemoteDesktopViewerError(
          { code: 'unavailable', errorReason: reason, message: 'raw fallback' },
          tEn,
        )
        const zhText = formatRemoteDesktopViewerError(
          { code: 'unavailable', errorReason: reason, message: 'raw fallback' },
          tZh,
        )
        expect(enText).not.toBe('raw fallback')
        expect(zhText).not.toBe('raw fallback')
        expect(zhText).not.toBe(enText)
        expect(zhText).not.toMatch(/{{[^{}]+}}/)
      }

      // Falls back by error code when an older host omits errorReason, and to raw message when unknown.
      expect(
        formatRemoteDesktopViewerError(
          { code: 'frame_timeout', message: 'No new picture arrived. Try again.' },
          tZh,
        ),
      ).toBe('未能及时收到画面，请重试。')
      expect(
        formatRemoteDesktopViewerError({ code: 'timeout', message: 'Connection timed out' }, tZh),
      ).toBe('连接超时。')
      expect(
        formatRemoteDesktopViewerError(
          { code: 'busy', message: 'A window viewer holds control.' },
          tZh,
        ),
      ).toBe('当前有窗口查看器正在占用控制权。')
      expect(
        formatRemoteDesktopViewerError({ code: 'denied', message: 'Custom upstream detail' }, tZh),
      ).toBe('Custom upstream detail')

      // Request error formatter translates structured PortRequestError reasons too.
      const pluginErr = new PortRequestError({
        code: 'unavailable',
        message: 'Install the Remote Desktop plugin first',
        data: { errorReason: 'plugin_not_installed' },
      })
      expect(formatRemoteDesktopRequestError(pluginErr, tReqZh)).toBe(
        '请先在该电脑安装远程桌面插件。',
      )
      expect(formatRemoteDesktopRequestError(pluginErr, tReqEn)).toBe(
        'Install the Remote Desktop plugin on this computer first.',
      )

      // In-flight rate-limit busy errors with structured errorReason stay distinct from window_viewer_busy.
      const tooManyErr = new PortRequestError({
        code: 'busy',
        message: 'Too many remote desktop requests in flight',
        data: { errorReason: 'too_many_requests' },
      })
      expect(
        formatRemoteDesktopViewerError(
          {
            code: 'busy',
            errorReason: 'too_many_requests',
            message: 'Too many remote desktop requests in flight',
          },
          tZh,
        ),
      ).toBe('当前远程桌面请求过多，请稍后重试。')
      expect(formatRemoteDesktopRequestError(tooManyErr, tReqZh)).toBe(
        '当前远程桌面请求过多，请稍后重试。',
      )
      expect(formatRemoteDesktopRequestError(tooManyErr, tReqEn)).toBe(
        'Too many Remote Desktop requests are in flight. Try again shortly.',
      )
    } finally {
      applyLanguage(initialLocale)
    }
  })
})

describe('computeRemoteDesktopAvailability conditional sidebar visibility', () => {
  it('stays hidden when this computer is off and no paired one has a screen to share', () => {
    const result = computeRemoteDesktopAvailability({
      localAllowed: false,
      cachedStatuses: {
        self: makeStatus({ installed: false }),
        'linux-daemon': makeStatus({ supported: false, installed: false }),
      },
      sessions: {},
    })
    expect(result.available).toBe(false)
    expect(result.liveCount).toBe(0)
    expect(result.pausedCount).toBe(0)
    expect(result.agentCount).toBe(0)
  })

  it('appears when only this computer may be controlled', () => {
    const result = computeRemoteDesktopAvailability({
      localAllowed: true,
      cachedStatuses: {},
      sessions: {},
    })
    expect(result.available).toBe(true)
    expect(result.localAllowed).toBe(true)
    expect(result.anyRemoteSupported).toBe(false)
  })

  it('appears when a paired computer has a screen to share, on or off', () => {
    const result = computeRemoteDesktopAvailability({
      localAllowed: false,
      cachedStatuses: {
        'host-win': makeStatus({
          supported: true,
          enabled: false,
          agentOperator: { sessionId: 's-1', agentName: 'Claude Code' },
        }),
      },
      sessions: {},
    })
    expect(result.available).toBe(true)
    expect(result.localAllowed).toBe(false)
    expect(result.anyRemoteSupported).toBe(true)
    expect(result.agentCount).toBe(1)
  })
})

describe('last-frame memory lifecycle, hub connect, and card-to-window handover', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetRemoteDesktopSessionsForTest()
  })

  afterEach(() => {
    resetRemoteDesktopSessionsForTest()
    vi.useRealTimers()
  })

  it('captures and preserves lastFrameDataUrl on disconnect and clears it when host pairing is removed', () => {
    const fake = createFakeBinaryHandle()
    let now = 1_700_000_000_000
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => fake.handle,
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => now,
      monotonicMs: () => now,
      idleSuspendMs: 5 * 60_000,
    })

    const sink: RemoteDesktopCanvasSink = {
      drawFrame: () => {},
      resizeCanvas: () => {},
      captureThumbnail: () => 'data:image/jpeg;base64,FINALFRAME',
    }
    attachRemoteDesktopViewer('host-thumb', 'Studio Mac', sink)
    fake.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
    now += 34_000
    disconnectRemoteDesktopSession('host-thumb', 'user')

    const afterDisconnect = useRemoteDesktopSessionsStore.getState().byKey['host-thumb']!
    expect(afterDisconnect.phase).toBe('closed')
    expect(afterDisconnect.lastFrameDataUrl).toBe('data:image/jpeg;base64,FINALFRAME')
    expect(afterDisconnect.lastConnection).toMatchObject({
      startedAt: 1_700_000_000_000,
      endedAt: 1_700_000_034_000,
      routeKind: 'lan-direct',
    })

    // Removing the paired computer purges its session and in-memory thumbnail.
    pruneRemoteDesktopSessions([])
    expect(useRemoteDesktopSessionsStore.getState().byKey['host-thumb']).toBeUndefined()
  })

  it('connects from a hub card, cancels cleanly, and reuses the live session on viewer attach', () => {
    const opens: ReturnType<typeof createFakeBinaryHandle>[] = []
    const now = 1_700_000_000_000
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => {
        const h = createFakeBinaryHandle()
        opens.push(h)
        return h.handle
      },
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => now,
      monotonicMs: () => now,
      idleSuspendMs: 5 * 60_000,
    })

    connectRemoteDesktopSession('host-card', 'Office PC', { intent: 'page' })
    expect(useRemoteDesktopSessionsStore.getState().byKey['host-card']?.phase).toBe('connecting')
    disconnectRemoteDesktopSession('host-card', 'user')
    expect(opens[0]!.isClosed()).toBe(true)
    expect(useRemoteDesktopSessionsStore.getState().byKey['host-card']?.lastConnection).toBeNull()

    connectRemoteDesktopSession('host-card', 'Office PC', { intent: 'page' })
    opens[1]!.emit({ type: 'phase', phase: 'live', routeKind: 'p2p' })
    expect(useRemoteDesktopSessionsStore.getState().byKey['host-card']?.phase).toBe('live')

    attachRemoteDesktopViewer('host-card', 'Office PC', noopCanvasSink)
    expect(opens).toHaveLength(2)
    expect(opens[1]!.sent).toContainEqual({ type: 'video.requestKeyframe' })
    vi.advanceTimersByTime(2_000)
    expect(useRemoteDesktopSessionsStore.getState().byKey['host-card']?.phase).toBe('live')
  })

  it('pauses an unattended card and expires it if the window never takes over', () => {
    const fake = createFakeBinaryHandle()
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => fake.handle,
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => Date.now(),
      monotonicMs: () => Date.now(),
      idleSuspendMs: 5 * 60_000,
    })
    const session = () => useRemoteDesktopSessionsStore.getState().byKey['host-unclaimed']
    connectRemoteDesktopSession('host-unclaimed', 'Mac', { intent: 'window' })
    fake.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
    vi.advanceTimersByTime(1_999)
    expect(session()?.phase).toBe('live')
    vi.advanceTimersByTime(1)
    expect(session()?.phase).toBe('paused')
    expect(fake.sent).toContainEqual({ type: 'video.pause', paused: true })
    vi.advanceTimersByTime(5 * 60_000)
    expect(session()?.lastConnection?.closeReason).toBe('idle_timeout')
    expect(fake.isClosed()).toBe(true)
  })

  async function windowHandover() {
    const hooks: {
      changed?: (windows: ScreenWindowState[]) => void
      failed?: (failure: ScreenWindowFailure) => void
      frame?: (frame: ScreenWindowLastFrame) => void
    } = {}
    const soundReleased = vi.fn()
    const open = vi.fn<(target: ScreenHandover) => void>()
    const close = vi.fn<(hostId: string, requestId?: string) => void>()
    const api = {
      list: async () => [],
      onChanged: (listener: (windows: ScreenWindowState[]) => void) => {
        hooks.changed = listener
        return () => {}
      },
      onLastFrame: (listener: (frame: ScreenWindowLastFrame) => void) => {
        hooks.frame = listener
        return () => {}
      },
      onOpenFailed: (listener: (failure: ScreenWindowFailure) => void) => {
        hooks.failed = listener
        return () => {}
      },
      focus: vi.fn(),
      soundReleased,
      open,
      close,
    }
    vi.stubGlobal('window', { kettu: { screenWindows: api } })
    const screens = await import('@renderer/stores/screen-windows')
    const { useScreenWindowsStore } = await import('@renderer/stores/screen-window-list')
    screens.resetScreenWindowsForTest()
    screens.initScreenWindows()
    const lanes: ReturnType<typeof createFakeBinaryHandle>[] = []
    const params: RemoteDesktopBinaryViewerOpenParams[] = []
    const request = vi.fn().mockResolvedValue(makeStatus())
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: (_, options) => {
        params.push(options!)
        const lane = createFakeBinaryHandle()
        lanes.push(lane)
        return lane.handle
      },
      request,
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
    })
    return {
      screens,
      params,
      request,
      hooks,
      soundReleased,
      open,
      close,
      lanes,
      state: useScreenWindowsStore.getState,
      live: () => lanes.at(-1)!.emit({ type: 'phase', phase: 'live', routeKind: 'p2p' }),
      restore() {
        screens.resetScreenWindowsForTest()
        vi.unstubAllGlobals()
      },
    }
  }

  it.each(['control', 'view', 'disconnect', 'cancel', 'timeout', 'late grant'] as const)(
    'waits for the pending page grant before moving out: %s',
    async (outcome) => {
      const w = await windowHandover()
      const id = 'host-moving'
      try {
        attachRemoteDesktopViewer(id, 'Studio', noopCanvasSink, { initialMode: 'view' })
        const lane = w.lanes[0]!
        lane.emit({
          type: 'control',
          message: {
            type: 'session.ready',
            viewerId: 'pane',
            mode: 'view',
            activeController: null,
            codec: 'jpeg',
            hardware: false,
            width: 800,
            height: 600,
            displays: [],
            activeDisplayIndex: 0,
          },
        })
        w.live()
        await flushMicrotasks()
        detachRemoteDesktopViewer(id)
        attachRemoteDesktopViewer(id, 'Studio', { ...noopCanvasSink })
        await flushMicrotasks()
        expect(lane.sent.filter((m) => m.type === 'session.setMode')).toEqual([
          { type: 'session.setMode', mode: 'control' },
        ])
        w.screens.moveScreenOut(id)
        w.screens.moveScreenOut(id)
        expect(w.open).not.toHaveBeenCalled()
        if (outcome === 'disconnect') disconnectRemoteDesktopSession(id)
        if (outcome === 'cancel') w.screens.cancelOpenScreenInOwnWindow(id)
        if (outcome === 'timeout') await vi.advanceTimersByTimeAsync(10000)
        if (outcome === 'late grant') {
          lane.emit({
            type: 'control',
            message: {
              type: 'mode.changed',
              viewerId: 'pane',
              mode: 'view',
              activeController: {
                viewerId: 'other',
                deviceId: 'd',
                deviceName: 'Other',
                via: 'direct',
              },
            },
          })
          await flushMicrotasks()
        }
        lane.emit({
          type: 'control',
          message: {
            type: 'mode.changed',
            viewerId: 'pane',
            mode: outcome === 'view' ? 'view' : 'control',
            activeController: null,
          },
        })
        await flushMicrotasks()
        expect(lane.sent.some((m) => m.type === 'session.takeOver')).toBe(false)
        if (outcome === 'late grant') {
          const moving = w.open.mock.calls[0]?.[0]
          expect(moving?.mode).toBe('view')
          expect(w.close).toHaveBeenCalledExactlyOnceWith(id, moving?.requestId)
          w.hooks.changed?.([{ ...moving!, taken: true }])
          expect(lane.isClosed()).toBe(false)
        } else if (outcome === 'view' || outcome === 'control') {
          expect(w.open).toHaveBeenCalledTimes(1)
          expect(w.open.mock.calls[0]?.[0]).toMatchObject(
            outcome === 'view' ? { mode: 'view' } : { mode: 'control', replaces: 'pane' },
          )
        } else {
          expect(w.open).not.toHaveBeenCalled()
          expect(w.state().opening[id]).toBeUndefined()
        }
      } finally {
        w.restore()
      }
    },
  )

  it.each(['page first', 'window first', 'failed page'] as const)(
    'follows the selected window during a pane probe: %s',
    async (order) => {
      const w = await windowHandover()
      const id = 'host-moving'
      try {
        attachRemoteDesktopViewer(id, 'Studio', { ...noopCanvasSink }, { initialMode: 'view' })
        const lane = w.lanes[0]!
        lane.emit({
          type: 'control',
          message: {
            type: 'session.ready',
            viewerId: 'pane',
            mode: 'view',
            activeController: null,
            codec: 'jpeg',
            hardware: false,
            width: 800,
            height: 600,
            displays: [],
            activeDisplayIndex: 0,
          },
        })
        w.live()
        await flushMicrotasks()
        detachRemoteDesktopViewer(id)
        const page = createDeferred<RemoteDesktopHostStatus>()
        w.request.mockReturnValueOnce(page.promise)
        attachRemoteDesktopViewer(id, 'Studio', { ...noopCanvasSink })
        if (order === 'failed page') {
          page.reject(new Error('offline'))
          await flushMicrotasks()
          detachRemoteDesktopViewer(id)
          w.screens.openScreenInOwnWindow(id, 'Studio')
        } else w.screens.moveScreenOut(id)
        if (order === 'page first') page.resolve(makeStatus())
        await flushMicrotasks()
        const target = w.open.mock.calls[0]?.[0]
        expect(target?.mode).toBe('control')
        expect(target).not.toHaveProperty('takeOver')
        w.hooks.changed?.([{ ...target!, taken: true }])
        if (order === 'window first') page.resolve(makeStatus())
        await flushMicrotasks()
        expect(w.close).not.toHaveBeenCalled()
        expect(lane.sent).not.toContainEqual({ type: 'session.setMode', mode: 'control' })
      } finally {
        w.restore()
      }
    },
  )

  it.each(['page', 'pane'] as const)(
    'checks a busy %s again on a fresh card opening',
    async (from) => {
      const w = await windowHandover()
      const id = 'host-card'
      try {
        attachRemoteDesktopViewer(
          id,
          'Studio',
          noopCanvasSink,
          from === 'pane' ? { initialMode: 'control' } : undefined,
        )
        const lane = w.lanes[0]!
        lane.emit({
          type: 'control',
          message: {
            type: 'session.ready',
            viewerId: 'v',
            mode: 'view',
            activeController: {
              viewerId: 'other',
              deviceId: 'd',
              deviceName: 'Other',
              via: 'direct',
            },
            codec: 'jpeg',
            hardware: false,
            width: 800,
            height: 600,
            displays: [],
            activeDisplayIndex: 0,
          },
        })
        w.live()
        await flushMicrotasks()
        detachRemoteDesktopViewer(id)
        lane.emit({
          type: 'control',
          message: { type: 'mode.changed', viewerId: 'v', mode: 'view', activeController: null },
        })
        w.request.mockClear()
        w.screens.openScreenInOwnWindow(id, 'Studio')
        await flushMicrotasks()
        expect(w.request).toHaveBeenCalledOnce()
        expect(w.open.mock.calls[0]?.[0]).toMatchObject({ mode: 'control' })
        expect(
          lane.sent.some((m) => m.type === 'session.takeOver' || m.type === 'session.setMode'),
        ).toBe(false)
      } finally {
        w.restore()
      }
    },
  )

  it.each(['start', 'finish', 'failed', 'cancelled'] as const)(
    'checks occupancy before opening the card window: %s',
    async (scenario) => {
      const w = await windowHandover()
      const id = 'host-card-probe'
      try {
        const busy = makeStatus({ agentOperator: { sessionId: 'a', agentName: 'Scout' } })
        w.request.mockResolvedValueOnce(scenario === 'finish' ? busy : makeStatus())
        attachRemoteDesktopViewer(id, 'Studio', noopCanvasSink, { initialMode: 'view' })
        w.live()
        await flushMicrotasks()
        detachRemoteDesktopViewer(id)
        const next = createDeferred<RemoteDesktopHostStatus>()
        w.request.mockReturnValueOnce(next.promise)
        w.screens.openScreenInOwnWindow(id, 'Studio')
        expect.soft(w.open).not.toHaveBeenCalled()
        if (scenario === 'cancelled') w.screens.cancelOpenScreenInOwnWindow(id)
        if (scenario === 'failed') next.reject(new Error('offline'))
        else next.resolve(scenario === 'start' ? busy : makeStatus())
        await flushMicrotasks()
        if (scenario === 'cancelled') expect(w.open).not.toHaveBeenCalled()
        else expect(w.open.mock.calls[0]?.[0].mode).toBe(scenario === 'finish' ? 'control' : 'view')
      } finally {
        w.restore()
      }
    },
  )

  it.each([
    'user',
    'owner',
    'live',
    'paused',
    'connecting',
    'absent',
    'busy',
    'cancelled',
    'replaced',
  ] as const)('waits for the returning window grant: %s', async (scenario) => {
    const w = await windowHandover()
    const id = 'host-back'
    const watchOnly = scenario === 'user' || scenario === 'owner' ? scenario : undefined
    const target: ScreenHandover = {
      hostId: id,
      hostName: 'Studio',
      requestId: 'win',
      mode: watchOnly ? 'view' : 'control',
      quality: 'auto',
      routeKind: 'direct',
      watchOnly,
      ...(!watchOnly ? { replaces: 'source' } : {}),
    }
    try {
      w.hooks.changed?.([{ ...target, taken: true }])
      const ready = (viewerId: string, mode: 'control' | 'view', busy = false) =>
        w.lanes.at(-1)!.emit({
          type: 'control',
          message: {
            type: 'session.ready',
            viewerId,
            mode,
            activeController: busy
              ? { viewerId: 'third', deviceId: 'd', deviceName: 'Other', via: 'direct' }
              : null,
            codec: 'jpeg',
            hardware: false,
            width: 800,
            height: 600,
            displays: [],
            activeDisplayIndex: 0,
          },
        })
      if (scenario !== 'absent') {
        attachRemoteDesktopViewer(id, 'Studio', noopCanvasSink, { initialMode: 'view' })
        if (scenario !== 'connecting') {
          ready('pane', 'view')
          w.live()
        }
        if (scenario === 'paused' || watchOnly) detachRemoteDesktopViewer(id)
      }
      const old = w.lanes[0]
      w.screens.takeScreenBack(target)
      if (old) old.emit({ type: 'phase', phase: 'live', routeKind: 'direct' })
      expect.soft(w.close).not.toHaveBeenCalled()
      const returning = w.state().returning[id]!
      attachRemoteDesktopViewer(id, 'Studio', noopCanvasSink, returning)
      const session = () => useRemoteDesktopSessionsStore.getState().byKey[id]
      if (watchOnly) {
        expect(session()?.watchOnly).toBe(watchOnly)
        expect(session()?.mode).toBe('view')
      } else {
        expect(w.params.at(-1)).toMatchObject({ mode: 'control', replaces: 'source' })
        expect(w.close).not.toHaveBeenCalled()
      }
      const lane = w.lanes.at(-1)!
      if (scenario === 'cancelled' || scenario === 'replaced') {
        if (scenario === 'cancelled') detachRemoteDesktopViewer(id)
        reconnectRemoteDesktopSession(id)
        ready('other', 'control')
        w.live()
        expect(w.close).not.toHaveBeenCalled()
        return
      }
      if (scenario === 'live') {
        ready('new', 'control')
        expect(w.close).not.toHaveBeenCalled()
        w.live()
      } else if (!watchOnly || lane !== old) {
        w.live()
        expect(w.close).not.toHaveBeenCalled()
        ready('new', watchOnly || scenario === 'busy' ? 'view' : 'control', scenario === 'busy')
      }
      if (scenario === 'busy') {
        expect(w.close).not.toHaveBeenCalled()
        expect(lane.sent).not.toContainEqual({ type: 'session.takeOver' })
        return
      }
      expect(w.close).toHaveBeenCalledExactlyOnceWith(id, 'win')
      w.hooks.changed?.([])
      disconnectRemoteDesktopSession(id)
      attachRemoteDesktopViewer(id, 'Studio', noopCanvasSink)
      expect(w.params.at(-1)?.mode).toBe(watchOnly ? 'view' : 'control')
    } finally {
      w.restore()
    }
  })

  it('lets a painted return time out and retry without accepting a late grant', async () => {
    const w = await windowHandover()
    const hostId = 'host-back'
    const target: ScreenHandover = {
      hostId,
      hostName: 'Studio',
      requestId: 'win',
      mode: 'control',
      replaces: 'source',
      routeKind: 'direct',
    }
    const start = () => {
      w.screens.takeScreenBack(target)
      const attach = w.state().returning[hostId]
      expect(attach).toBeDefined()
      attachRemoteDesktopViewer(hostId, 'Studio', noopCanvasSink, attach)
      w.live()
      return w.lanes.at(-1)!
    }
    const grant = (lane: ReturnType<typeof start>, viewerId: string) =>
      lane.emit({
        type: 'control',
        message: {
          type: 'session.ready',
          viewerId,
          mode: 'control',
          codec: 'jpeg',
          hardware: false,
          width: 800,
          height: 600,
          displays: [],
          activeDisplayIndex: 0,
        },
      })
    try {
      w.hooks.changed?.([{ ...target, taken: true }])
      const first = start()
      const session = () => useRemoteDesktopSessionsStore.getState().byKey[hostId]
      await paint(first)
      expect(session()).toMatchObject({ phase: 'live', hasFirstFrame: true, viewerId: null })
      vi.advanceTimersByTime(4999)
      expect(w.state().returning[hostId]).toBeDefined()
      vi.advanceTimersByTime(1)
      expect(w.state().returning[hostId]).toBeUndefined()
      expect(w.state().windows).toMatchObject([{ hostId, taken: true }])
      expect(first.isClosed()).toBe(true)
      grant(first, 'late')
      expect(session()?.viewerId).toBeNull()
      const retry = start()
      grant(first, 'late')
      expect(w.close).not.toHaveBeenCalled()
      grant(retry, 'new')
      expect(w.close).toHaveBeenCalledExactlyOnceWith(hostId, 'win')
      vi.advanceTimersByTime(5000)
      expect(session()?.viewerId).toBe('new')
    } finally {
      w.restore()
    }
  })

  it('keeps a return that got its status in time while the change to watching is confirmed', async () => {
    const w = await windowHandover()
    const hostId = 'host-back'
    const target: ScreenHandover = {
      hostId,
      hostName: 'Studio',
      requestId: 'win',
      mode: 'control',
      replaces: 'source',
      routeKind: 'direct',
    }
    try {
      w.hooks.changed?.([{ ...target, taken: true }])
      w.screens.takeScreenBack(target)
      attachRemoteDesktopViewer(hostId, 'Studio', noopCanvasSink, w.state().returning[hostId])
      w.live()
      const lane = w.lanes.at(-1)!
      const session = () => useRemoteDesktopSessionsStore.getState().byKey[hostId]
      await paint(lane)
      w.hooks.changed?.([
        {
          ...target,
          taken: true,
          watchOnly: 'user',
          choiceAt: performance.timeOrigin + performance.now() + 1,
        },
      ])
      vi.advanceTimersByTime(4900)
      lane.emit({
        type: 'control',
        message: {
          type: 'session.ready',
          viewerId: 'new',
          mode: 'control',
          codec: 'jpeg',
          hardware: false,
          width: 800,
          height: 600,
          displays: [],
          activeDisplayIndex: 0,
        },
      })
      const watch = { type: 'session.setMode', mode: 'view' }
      expect(lane.sent.filter((m) => m.type === 'session.setMode')).toEqual([watch])
      vi.advanceTimersByTime(101)
      expect(lane.isClosed()).toBe(false)
      expect(session()).toMatchObject({ phase: 'live', viewerId: 'new' })
      expect(w.close).not.toHaveBeenCalled()
      lane.emit({
        type: 'control',
        message: { type: 'mode.changed', viewerId: 'new', mode: 'view', activeController: null },
      })
      expect(w.close).toHaveBeenCalledExactlyOnceWith(hostId, 'win')
      w.hooks.changed?.([])
      vi.advanceTimersByTime(5000)
      expect(w.close).toHaveBeenCalledOnce()
      expect(lane.isClosed()).toBe(false)
      expect(session()).toMatchObject({ phase: 'live', viewerId: 'new', mode: 'view' })
    } finally {
      w.restore()
    }
  })

  it('opens a pane in its own window without a forced takeover and remembers its choice on close', async () => {
    const w = await windowHandover()
    const id = 'host-pane'
    try {
      attachRemoteDesktopViewer(id, 'Studio', noopCanvasSink, { initialMode: 'view' })
      w.live()
      detachRemoteDesktopViewer(id)
      w.screens.openScreenInOwnWindow(id, 'Studio')
      await flushMicrotasks()
      const [target] = w.open.mock.calls[0]!
      expect(target.mode).toBe('control')
      w.hooks.changed?.([{ ...target, taken: true }])
      w.hooks.changed?.([{ ...target, taken: true, watchOnly: 'user' }])
      w.hooks.changed?.([])
      attachRemoteDesktopViewer(id, 'Studio', noopCanvasSink)
      expect(useRemoteDesktopSessionsStore.getState().byKey[id]?.mode).toBe('view')
    } finally {
      w.restore()
    }
  })

  it('hands over the current line, not a blanket request to take over any controller', async () => {
    const w = await windowHandover()
    const id = 'host-transfer'
    try {
      attachRemoteDesktopViewer(id, 'Studio', noopCanvasSink)
      w.lanes[0]!.emit({ type: 'phase', phase: 'live', routeKind: 'p2p', viewerId: 'current' })
      w.screens.moveScreenOut(id)
      expect(w.open.mock.calls[0]![0]).toMatchObject({ mode: 'control', replaces: 'current' })
    } finally {
      w.restore()
    }
  })

  it('acknowledges a taken window only after the outgoing audio handle is detached', async () => {
    const w = await windowHandover()
    const hostId = 'host-sound'
    const audio = { attach: vi.fn(), receive: vi.fn() }
    try {
      attachRemoteDesktopViewer(hostId, 'Studio', { ...noopCanvasSink, audio })
      w.live()
      w.screens.moveScreenOut(hostId)
      const handoff = w.open.mock.calls[0]![0]
      w.hooks.changed!([{ ...handoff, taken: false }])
      expect(w.soundReleased).not.toHaveBeenCalled()
      w.soundReleased.mockImplementation(() => {
        expect(audio.attach).toHaveBeenLastCalledWith(null)
        expect(w.lanes[0]!.isClosed()).toBe(true)
      })
      w.hooks.changed!([{ ...handoff, taken: true }])
      expect(w.soundReleased).toHaveBeenCalledExactlyOnceWith(hostId, handoff.requestId)
    } finally {
      w.restore()
    }
  })

  it('keeps a new move when the failed window closes late', async () => {
    const w = await windowHandover()
    const id = 'host-retry-failure'
    try {
      attachRemoteDesktopViewer(id, 'Studio', noopCanvasSink)
      w.live()
      w.screens.moveScreenOut(id)
      const [target] = w.open.mock.calls[0]!
      w.hooks.changed?.([{ ...target, taken: false }])
      w.hooks.failed?.({ ...target, error: { code: 'failed', message: 'Could not connect' } })
      w.screens.moveScreenOut(id)
      w.hooks.changed?.([])
      expect(w.state().opening[id]).toBe(true)
      const [next] = w.open.mock.calls[1]!
      w.hooks.changed?.([{ ...next, taken: true }])
      expect(w.lanes[0]!.isClosed()).toBe(true)
    } finally {
      w.restore()
    }
  })

  it('leaves the moved screen page before pruning a removed computer', async () => {
    const w = await windowHandover()
    const id = 'host-pruned'
    const { openRemoteDesktopHub } = await import('@renderer/stores/view')
    vi.mocked(openRemoteDesktopHub).mockClear()
    try {
      setMockMainView({ kind: 'remote-desktop', hostId: id })
      attachRemoteDesktopViewer(id, 'Studio', noopCanvasSink)
      w.live()
      w.screens.moveScreenOut(id)
      const [target] = w.open.mock.calls[0]!
      w.hooks.changed?.([{ ...target, taken: true }])
      pruneRemoteDesktopSessions([])
      expect(openRemoteDesktopHub).toHaveBeenCalledWith({ forceList: true })
      w.hooks.changed?.([])
      expect(openRemoteDesktopHub).toHaveBeenCalledOnce()
    } finally {
      setMockMainView({ kind: 'session', sessionId: 'session-1' })
      w.restore()
    }
  })

  it('moves a screen as read-only before the mode reply arrives', async () => {
    const w = await windowHandover()
    const id = 'host-view'
    try {
      attachRemoteDesktopViewer(id, 'Studio', noopCanvasSink, { initialMode: 'control' })
      w.live()
      await setRemoteDesktopMode(id, 'view')
      w.screens.moveScreenOut(id)
      expect(w.open.mock.calls[0]![0].mode).toBe('view')
    } finally {
      w.restore()
    }
  })

  it.each(['disconnect', 'cancel', 'read-only'] as const)(
    'cancels a pending window on %s and ignores its late takeover',
    async (action) => {
      const w = await windowHandover()
      const id = 'host-pending'
      try {
        if (action === 'cancel') {
          w.screens.openScreenInOwnWindow(id, 'Studio')
          w.live()
        } else {
          attachRemoteDesktopViewer(id, 'Studio', noopCanvasSink)
          w.live()
          w.screens.moveScreenOut(id)
        }
        const [target] = w.open.mock.calls[0]!
        if (action !== 'cancel') w.hooks.changed?.([{ ...target, taken: false }])
        if (action === 'disconnect') disconnectRemoteDesktopSession(id, 'user')
        if (action === 'cancel') w.screens.cancelOpenScreenInOwnWindow(id)
        if (action === 'read-only') {
          await setRemoteDesktopMode(id, 'view')
          w.lanes[0]!.emit({
            type: 'control',
            message: { type: 'mode.changed', viewerId: 'v', mode: 'view', activeController: null },
          })
        }
        expect(w.close).toHaveBeenCalledWith(id, target.requestId)
        expect(w.state().opening[id]).toBeUndefined()
        w.hooks.changed?.([{ ...target, taken: true }])
        expect(w.state().windows).toHaveLength(0)
        expect(w.lanes[0]!.isClosed()).toBe(action !== 'read-only')
        expect(useRemoteDesktopSessionsStore.getState().byKey[id]).toMatchObject(
          action === 'read-only' ? { phase: 'live', mode: 'view' } : { phase: 'closed' },
        )
      } finally {
        w.restore()
      }
    },
  )

  it('keeps the original connection and the new move when a cancelled move reports taken', async () => {
    const w = await windowHandover()
    const id = 'host-retry'
    try {
      attachRemoteDesktopViewer(id, 'Studio', noopCanvasSink)
      w.live()
      w.screens.moveScreenOut(id)
      w.screens.cancelOpenScreenInOwnWindow(id)
      w.screens.moveScreenOut(id)
      const [first] = w.open.mock.calls[0]!
      const [second] = w.open.mock.calls[1]!
      expect(first.requestId).not.toBe(second.requestId)
      w.hooks.changed?.([{ ...first, taken: true }])
      expect(w.state().opening[id]).toBe(true)
      expect(w.lanes[0]!.isClosed()).toBe(false)
      w.hooks.changed?.([{ ...second, taken: true }])
      expect(w.state().opening[id]).toBeUndefined()
      expect(w.lanes[0]!.isClosed()).toBe(true)
      expect(w.close).not.toHaveBeenCalledWith(id, second.requestId)
    } finally {
      w.restore()
    }
  })

  it('opens a standalone window straight from a hub card, preserves handover order, and handles failures without blank windows', async () => {
    const hooks: {
      onChanged?: (windows: ScreenWindowState[]) => void
      onOpenFailed?: (event: { hostId: string; error: ScreenWindowError }) => void
      onLastFrame?: (frame: ScreenWindowLastFrame) => void
    } = {}
    const openSpy = vi.fn<(handover: ScreenHandover) => void>()
    const closeSpy = vi.fn<(hostId: string) => void>()
    const focusSpy = vi.fn<(hostId: string) => void>()

    const screenWindowsApi = {
      list: vi.fn().mockResolvedValue([]),
      onChanged: (listener: (windows: ScreenWindowState[]) => void) => {
        hooks.onChanged = listener
        return () => {}
      },
      onOpenFailed: (listener: (event: { hostId: string; error: ScreenWindowError }) => void) => {
        hooks.onOpenFailed = listener
        return () => {}
      },
      onLastFrame: (listener: (frame: ScreenWindowLastFrame) => void) => {
        hooks.onLastFrame = listener
        return () => {}
      },
      open: openSpy,
      focus: focusSpy,
      askBack: vi.fn(),
      close: closeSpy,
    }
    vi.stubGlobal('window', { kettu: { screenWindows: screenWindowsApi } })

    const screenWindows = await import('@renderer/stores/screen-windows')
    const { useScreenWindowsStore } = await import('@renderer/stores/screen-window-list')
    screenWindows.resetScreenWindowsForTest()
    screenWindows.initScreenWindows()

    const opens: ReturnType<typeof createFakeBinaryHandle>[] = []
    let now = 1_700_000_000_000
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => {
        const h = createFakeBinaryHandle()
        opens.push(h)
        return h.handle
      },
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => now,
      monotonicMs: () => now,
      idleSuspendMs: 5 * 60_000,
    })

    try {
      // 1. Direct open from idle card: connects first, opens deferred window, keeps main connected until taken.
      screenWindows.openScreenInOwnWindow('host-w1', 'Studio Mac', 'lan-direct')
      expect(useScreenWindowsStore.getState().opening['host-w1']).toBe(true)
      expect(openSpy).not.toHaveBeenCalled()

      opens[0]!.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
      // yuyu: Both fresh and resumed handovers identify the specific window being opened.
      expect(openSpy).toHaveBeenCalledWith({
        hostId: 'host-w1',
        requestId: expect.any(String),
        hostName: 'Studio Mac',
        mode: 'control',
        routeKind: 'lan-direct',
        deferShow: true,
      })
      // Main-window connection stays alive until the new window reports taken (prevents premature host lock).
      expect(opens[0]!.isClosed()).toBe(false)

      hooks.onChanged?.([{ hostId: 'host-w1', hostName: 'Studio Mac', taken: false }])
      expect(opens[0]!.isClosed()).toBe(false)

      hooks.onChanged?.([{ hostId: 'host-w1', hostName: 'Studio Mac', taken: true }])
      expect(opens[0]!.isClosed()).toBe(true)
      expect(useScreenWindowsStore.getState().opening['host-w1']).toBeUndefined()

      // Window closes and sends its last rendered frame back in memory.
      now += 45_000
      hooks.onLastFrame?.({ hostId: 'host-w1', dataUrl: 'data:image/jpeg;base64,WINFRAME' })
      hooks.onChanged?.([])
      const closedSnap = useRemoteDesktopSessionsStore.getState().byKey['host-w1']!
      expect(closedSnap.lastFrameDataUrl).toBe('data:image/jpeg;base64,WINFRAME')
      expect(closedSnap.lastConnection).toMatchObject({ endedAt: now, routeKind: 'lan-direct' })

      // 2. Direct open from a paused card hands over the existing warm connection only once taken.
      openSpy.mockClear()
      attachRemoteDesktopViewer('host-wp', 'Paused Mac', noopCanvasSink)
      opens[1]!.emit({ type: 'phase', phase: 'live', routeKind: 'p2p' })
      detachRemoteDesktopViewer('host-wp', 'data:image/jpeg;base64,PAUSED')
      expect(useRemoteDesktopSessionsStore.getState().byKey['host-wp']?.phase).toBe('paused')
      screenWindows.openScreenInOwnWindow('host-wp', 'Paused Mac', 'p2p')
      expect(openSpy).toHaveBeenCalledWith({
        hostId: 'host-wp',
        requestId: expect.any(String),
        hostName: 'Paused Mac',
        mode: 'control',
        routeKind: 'p2p',
        deferShow: true,
      })
      expect(opens[1]!.isClosed()).toBe(false)
      hooks.onChanged?.([{ hostId: 'host-wp', hostName: 'Paused Mac', taken: true }])
      expect(opens[1]!.isClosed()).toBe(true)
      hooks.onChanged?.([])

      // 3. Card-to-window failure before connecting never opens a window and surfaces the error on the card.
      openSpy.mockClear()
      screenWindows.openScreenInOwnWindow('host-w2', 'Den PC', 'p2p')
      expect(useScreenWindowsStore.getState().opening['host-w2']).toBe(true)
      opens[2]!.emit({
        type: 'error',
        error: {
          code: 'restricted',
          message: 'P2P failed',
          officialRelayRestricted: true,
          p2pReason: 'symmetric_nat',
        },
      })
      expect(openSpy).not.toHaveBeenCalled()
      expect(useScreenWindowsStore.getState().opening['host-w2']).toBeUndefined()
      expect(useRemoteDesktopSessionsStore.getState().byKey['host-w2']?.phase).toBe('error')

      // 4. Deferred window failing before `taken` closes the hidden window, drops main connect, and shows card error.
      openSpy.mockClear()
      screenWindows.openScreenInOwnWindow('host-w3', 'Lab Mac', 'p2p')
      opens[3]!.emit({ type: 'phase', phase: 'live', routeKind: 'p2p' })
      expect(openSpy).toHaveBeenCalledTimes(1)
      hooks.onOpenFailed?.({
        hostId: 'host-w3',
        error: { code: 'unavailable', message: 'Window could not connect' },
      })
      expect(opens[3]!.isClosed()).toBe(true)
      expect(useScreenWindowsStore.getState().opening['host-w3']).toBeUndefined()
      expect(useRemoteDesktopSessionsStore.getState().byKey['host-w3']?.viewerError?.message).toBe(
        'Window could not connect',
      )

      // 5. Cancelling mid-flight aborts connect and clears opening state.
      screenWindows.openScreenInOwnWindow('host-w4', 'Air', 'lan-direct')
      expect(useScreenWindowsStore.getState().opening['host-w4']).toBe(true)
      screenWindows.cancelOpenScreenInOwnWindow('host-w4')
      expect(opens[4]!.isClosed()).toBe(true)
      expect(useScreenWindowsStore.getState().opening['host-w4']).toBeUndefined()

      // 6. Updating last frame directly stores in memory without changing phase.
      setRemoteDesktopLastFrame('host-w4', 'Air', 'data:image/jpeg;base64,MEMONLY')
      expect(useRemoteDesktopSessionsStore.getState().byKey['host-w4']?.lastFrameDataUrl).toBe(
        'data:image/jpeg;base64,MEMONLY',
      )
    } finally {
      screenWindows.resetScreenWindowsForTest()
      vi.unstubAllGlobals()
    }
  })

  it('keeps a paused session alive with countdown and shows a warning toast when opening in its own window fails', async () => {
    toastMock.mockClear()
    const hooks: {
      onChanged: ((windows: ScreenWindowState[]) => void) | null
      onOpenFailed: ((event: { hostId: string; error: ScreenWindowError }) => void) | null
      onLastFrame: ((frame: ScreenWindowLastFrame) => void) | null
    } = { onChanged: null, onOpenFailed: null, onLastFrame: null }
    const openSpy = vi.fn<(handover: ScreenHandover) => void>()

    vi.stubGlobal('window', {
      kettu: {
        screenWindows: {
          list: vi.fn().mockResolvedValue([]),
          onChanged: (listener: (windows: ScreenWindowState[]) => void) => {
            hooks.onChanged = listener
            return () => {}
          },
          onOpenFailed: (
            listener: (event: { hostId: string; error: ScreenWindowError }) => void,
          ) => {
            hooks.onOpenFailed = listener
            return () => {}
          },
          onLastFrame: (listener: (frame: ScreenWindowLastFrame) => void) => {
            hooks.onLastFrame = listener
            return () => {}
          },
          open: openSpy,
          focus: vi.fn(),
          askBack: vi.fn(),
          close: vi.fn(),
        },
      },
    })

    const screenWindows = await import('@renderer/stores/screen-windows')
    const { useScreenWindowsStore } = await import('@renderer/stores/screen-window-list')
    screenWindows.resetScreenWindowsForTest()
    screenWindows.initScreenWindows()

    const opens: ReturnType<typeof createFakeBinaryHandle>[] = []
    const now = 1_700_000_000_000
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => {
        const h = createFakeBinaryHandle()
        opens.push(h)
        return h.handle
      },
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => now,
      monotonicMs: () => now,
      idleSuspendMs: 5 * 60_000,
    })

    try {
      attachRemoteDesktopViewer('host-pf', 'Studio Mac', noopCanvasSink)
      opens[0]!.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })
      detachRemoteDesktopViewer('host-pf', 'data:image/jpeg;base64,PAUSED')
      const beforeFail = useRemoteDesktopSessionsStore.getState().byKey['host-pf']!
      expect(beforeFail.phase).toBe('paused')
      expect(beforeFail.pauseExpiresAt).toBe(now + 5 * 60_000)

      screenWindows.openScreenInOwnWindow('host-pf', 'Studio Mac', 'lan-direct')
      expect(useScreenWindowsStore.getState().opening['host-pf']).toBe(true)
      expect(openSpy).toHaveBeenCalledTimes(1)

      hooks.onOpenFailed?.({
        hostId: 'host-pf',
        error: { code: 'unavailable', message: 'Standalone window timed out' },
      })

      const afterFail = useRemoteDesktopSessionsStore.getState().byKey['host-pf']!
      expect(useScreenWindowsStore.getState().opening['host-pf']).toBeUndefined()
      expect(afterFail.phase).toBe('paused')
      expect(afterFail.pauseExpiresAt).toBe(now + 5 * 60_000)
      expect(afterFail.viewerError).toBeNull()
      expect(opens[0]!.isClosed()).toBe(false)
      const avail = computeRemoteDesktopAvailability({
        localAllowed: false,
        cachedStatuses: {},
        sessions: useRemoteDesktopSessionsStore.getState().byKey,
      })
      expect(avail.pausedCount).toBe(1)
      expect(toastMock).toHaveBeenCalledWith('Standalone window timed out', undefined, {
        tone: 'warning',
      })
    } finally {
      screenWindows.resetScreenWindowsForTest()
      vi.unstubAllGlobals()
    }
  })

  it('keeps an existing paused or live session alive and shows a warning toast when opening in its own window has no own lane', async () => {
    toastMock.mockClear()
    const openSpy = vi.fn<(handover: ScreenHandover) => void>()

    vi.stubGlobal('window', {
      kettu: {
        screenWindows: {
          list: vi.fn().mockResolvedValue([]),
          onChanged: () => () => {},
          onOpenFailed: () => () => {},
          onLastFrame: () => () => {},
          open: openSpy,
          focus: vi.fn(),
          askBack: vi.fn(),
          close: vi.fn(),
        },
      },
    })

    const screenWindows = await import('@renderer/stores/screen-windows')
    screenWindows.resetScreenWindowsForTest()
    screenWindows.initScreenWindows()

    const now = 1_700_000_000_000
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => null,
      request: vi.fn().mockImplementation(async (_hostId: string | null, method: string) => {
        if (method === 'remoteDesktop.open') {
          return {
            viewerId: 'v-rpc-1',
            mode: 'control',
            codec: 'jpeg',
            displays: [],
            activeDisplayIndex: 0,
            activeController: null,
            width: 1280,
            height: 720,
          }
        }
        return makeStatus()
      }),
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => now,
      monotonicMs: () => now,
      idleSuspendMs: 5 * 60_000,
    })

    try {
      // Live session without ownLane (RPC fallback)
      attachRemoteDesktopViewer('host-nolane', 'Legacy Mac', noopCanvasSink)
      await Promise.resolve()
      await Promise.resolve()
      const liveSnap = useRemoteDesktopSessionsStore.getState().byKey['host-nolane']!
      expect(liveSnap.phase).toBe('live')
      expect(liveSnap.ownLane).toBe(false)

      screenWindows.openScreenInOwnWindow('host-nolane', 'Legacy Mac', 'direct')
      expect(openSpy).not.toHaveBeenCalled()
      expect(useRemoteDesktopSessionsStore.getState().byKey['host-nolane']?.phase).toBe('live')
      expect(useRemoteDesktopSessionsStore.getState().byKey['host-nolane']?.viewerError).toBeNull()
      expect(toastMock).toHaveBeenCalledTimes(1)

      // Paused session without ownLane
      toastMock.mockClear()
      detachRemoteDesktopViewer('host-nolane', 'data:image/jpeg;base64,RPC')
      expect(useRemoteDesktopSessionsStore.getState().byKey['host-nolane']?.phase).toBe('paused')

      screenWindows.openScreenInOwnWindow('host-nolane', 'Legacy Mac', 'direct')
      expect(openSpy).not.toHaveBeenCalled()
      const pausedAfter = useRemoteDesktopSessionsStore.getState().byKey['host-nolane']!
      expect(pausedAfter.phase).toBe('paused')
      expect(pausedAfter.pauseExpiresAt).toBe(now + 5 * 60_000)
      expect(pausedAfter.viewerError).toBeNull()
      expect(toastMock).toHaveBeenCalledTimes(1)
    } finally {
      screenWindows.resetScreenWindowsForTest()
      vi.unstubAllGlobals()
    }
  })

  it('keeps non-connecting metadata entries closed after a main-window reload while a standalone window stays open', async () => {
    const hooks: {
      onChanged: ((windows: ScreenWindowState[]) => void) | null
      onLastFrame: ((frame: ScreenWindowLastFrame) => void) | null
    } = { onChanged: null, onLastFrame: null }

    vi.stubGlobal('window', {
      kettu: {
        screenWindows: {
          // Simulates main window reloading while a standalone window is already open and taken.
          list: vi
            .fn()
            .mockResolvedValue([{ hostId: 'host-rel', hostName: 'Studio Mac', taken: true }]),
          onChanged: (listener: (windows: ScreenWindowState[]) => void) => {
            hooks.onChanged = listener
            return () => {}
          },
          onOpenFailed: () => () => {},
          onLastFrame: (listener: (frame: ScreenWindowLastFrame) => void) => {
            hooks.onLastFrame = listener
            return () => {}
          },
          open: vi.fn(),
          focus: vi.fn(),
          askBack: vi.fn(),
          close: vi.fn(),
        },
      },
    })

    const screenWindows = await import('@renderer/stores/screen-windows')
    screenWindows.resetScreenWindowsForTest()

    let now = 1_700_000_000_000
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => createFakeBinaryHandle().handle,
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => now,
      monotonicMs: () => now,
      idleSuspendMs: 5 * 60_000,
    })

    try {
      // Session pool is completely empty after reload.
      screenWindows.initScreenWindows()
      await Promise.resolve()
      await Promise.resolve()

      // Standalone window sends a last frame to the empty main-window pool.
      hooks.onLastFrame?.({ hostId: 'host-rel', dataUrl: 'data:image/jpeg;base64,RELOAD' })
      const afterFrame = useRemoteDesktopSessionsStore.getState().byKey['host-rel']!
      expect(afterFrame.phase).toBe('closed')
      expect(isRemoteDesktopSessionAlive(afterFrame.phase)).toBe(false)
      expect(afterFrame.lastFrameDataUrl).toBe('data:image/jpeg;base64,RELOAD')
      expect(
        computeRemoteDesktopAvailability({
          localAllowed: false,
          cachedStatuses: {},
          sessions: useRemoteDesktopSessionsStore.getState().byKey,
          ownWindows: 1,
        }).liveCount,
      ).toBe(1)

      // Standalone window closes: card must stay idle (not stuck in connecting) and sidebar count drops to 0.
      now += 20_000
      hooks.onChanged?.([])
      const afterClose = useRemoteDesktopSessionsStore.getState().byKey['host-rel']!
      expect(afterClose.phase).toBe('closed')
      expect(isRemoteDesktopSessionAlive(afterClose.phase)).toBe(false)
      expect(afterClose.lastFrameDataUrl).toBe('data:image/jpeg;base64,RELOAD')
      expect(afterClose.lastConnection).toMatchObject({ endedAt: now })
      expect(
        computeRemoteDesktopAvailability({
          localAllowed: false,
          cachedStatuses: {},
          sessions: useRemoteDesktopSessionsStore.getState().byKey,
          ownWindows: 0,
        }),
      ).toMatchObject({ liveCount: 0, pausedCount: 0 })

      // Directly recording a closed window into an empty pool also stays closed, never connecting.
      recordRemoteDesktopWindowClosed('host-rel-2', 'Office PC', now - 10_000, 'p2p')
      const directClosed = useRemoteDesktopSessionsStore.getState().byKey['host-rel-2']!
      expect(directClosed.phase).toBe('closed')
      expect(isRemoteDesktopSessionAlive(directClosed.phase)).toBe(false)
    } finally {
      screenWindows.resetScreenWindowsForTest()
      vi.unstubAllGlobals()
    }
  })

  it('tracks opening state during moveScreenOut handover, ignores duplicate clicks, and clears on failure or takeover', async () => {
    toastMock.mockClear()
    const hooks: {
      onChanged: ((windows: ScreenWindowState[]) => void) | null
      onOpenFailed: ((event: { hostId: string; error: ScreenWindowError }) => void) | null
    } = { onChanged: null, onOpenFailed: null }
    const openSpy = vi.fn<(handover: ScreenHandover) => void>()

    vi.stubGlobal('window', {
      kettu: {
        screenWindows: {
          list: vi.fn().mockResolvedValue([]),
          onChanged: (listener: (windows: ScreenWindowState[]) => void) => {
            hooks.onChanged = listener
            return () => {}
          },
          onOpenFailed: (
            listener: (event: { hostId: string; error: ScreenWindowError }) => void,
          ) => {
            hooks.onOpenFailed = listener
            return () => {}
          },
          onLastFrame: () => () => {},
          open: openSpy,
          focus: vi.fn(),
          askBack: vi.fn(),
          close: vi.fn(),
        },
      },
    })

    const screenWindows = await import('@renderer/stores/screen-windows')
    const { useScreenWindowsStore } = await import('@renderer/stores/screen-window-list')
    screenWindows.resetScreenWindowsForTest()
    screenWindows.initScreenWindows()

    const opens: ReturnType<typeof createFakeBinaryHandle>[] = []
    const now = 1_700_000_000_000
    resetRemoteDesktopSessionsForTest({
      openBinaryViewer: () => {
        const h = createFakeBinaryHandle()
        opens.push(h)
        return h.handle
      },
      request: vi.fn().mockResolvedValue(makeStatus()),
      subscribe: () => () => {},
      supportsWebCodecs: () => true,
      now: () => now,
      monotonicMs: () => now,
      idleSuspendMs: 5 * 60_000,
    })

    try {
      attachRemoteDesktopViewer('host-mv', 'Studio Mac', noopCanvasSink)
      opens[0]!.emit({ type: 'phase', phase: 'live', routeKind: 'lan-direct' })

      // Clicking Move enters opening state and ignores duplicate clicks while handing over.
      screenWindows.moveScreenOut('host-mv')
      screenWindows.moveScreenOut('host-mv')
      expect(useScreenWindowsStore.getState().opening['host-mv']).toBe(true)
      expect(openSpy).toHaveBeenCalledTimes(1)

      // Failure clears opening state, keeps live viewer connected, and shows toast.
      hooks.onOpenFailed?.({
        hostId: 'host-mv',
        error: { code: 'unavailable', message: 'Move failed' },
      })
      expect(useScreenWindowsStore.getState().opening['host-mv']).toBeUndefined()
      expect(useRemoteDesktopSessionsStore.getState().byKey['host-mv']?.phase).toBe('live')
      expect(opens[0]!.isClosed()).toBe(false)
      expect(toastMock).toHaveBeenCalledWith('Move failed', undefined, { tone: 'warning' })

      // Retry succeeds: opening clears and main disconnects once taken.
      screenWindows.moveScreenOut('host-mv')
      expect(useScreenWindowsStore.getState().opening['host-mv']).toBe(true)
      expect(openSpy).toHaveBeenCalledTimes(2)
      hooks.onChanged?.([{ hostId: 'host-mv', hostName: 'Studio Mac', taken: true }])
      expect(useScreenWindowsStore.getState().opening['host-mv']).toBeUndefined()
      expect(opens[0]!.isClosed()).toBe(true)
    } finally {
      screenWindows.resetScreenWindowsForTest()
      vi.unstubAllGlobals()
    }
  })

  it.each(['opening', 'taken', 'returning'] as const)(
    'forgets a removed host with a window in the %s state, including late frames and closure',
    async (phase) => {
      const w = await windowHandover()
      const id = 'host-removed'
      const session = () => useRemoteDesktopSessionsStore.getState().byKey[id]
      try {
        w.screens.openScreenInOwnWindow(id, 'Old name')
        w.live()
        const [target] = w.open.mock.calls[0]!
        const frame = { ...target, dataUrl: 'data:image/jpeg;base64,OLD' }
        if (phase !== 'opening') w.hooks.changed?.([{ ...target, taken: true }])
        if (phase === 'returning') w.screens.takeScreenBack(target)
        pruneRemoteDesktopSessions([{ id, connection: { state: 'offline' } }])
        expect(session()).toBeDefined()
        if (phase === 'opening') expect(w.state().opening[id]).toBe(true)
        if (phase === 'returning') expect(w.state().returning[id]).toBeDefined()

        pruneRemoteDesktopSessions([])
        expect(w.state().opening[id]).toBeUndefined()
        expect(w.state().returning[id]).toBeUndefined()
        expect(w.state().windows).toHaveLength(0)
        w.hooks.frame?.(frame)
        expect(session()).toBeUndefined()

        pruneRemoteDesktopSessions([{ id, connection: { state: 'online', peer: true } }])
        w.screens.openScreenInOwnWindow(id, 'New name')
        w.live()
        expect(w.open).toHaveBeenCalledTimes(2)
        w.hooks.frame?.(frame)
        w.hooks.changed?.([])
        expect(w.state().opening[id]).toBe(true)
        expect(session()).toMatchObject({
          phase: 'live',
          hostName: 'New name',
          lastConnection: null,
          lastFrameDataUrl: null,
        })
        const [next] = w.open.mock.calls[1]!
        w.hooks.changed?.([{ ...next, taken: true }])
        w.hooks.frame?.({ ...next, dataUrl: 'data:image/jpeg;base64,NEW' })
        expect(session()?.lastFrameDataUrl).toBe('data:image/jpeg;base64,NEW')
      } finally {
        w.restore()
      }
    },
  )

  it('maps relay routes to Quality relay only when confirmed to carry video, using generic Relay as fallback', () => {
    // Uncertain / fallback relay (e.g. Web host card before live, or viewer connecting/errored over sponsor relay)
    expect(remoteDesktopRouteCopyKey('relay', false)).toBe('viewer.route.relay')
    // Confirmed video-carrying relay (live or paused Remote Desktop session accepted over relay)
    expect(remoteDesktopRouteCopyKey('relay', true)).toBe('viewer.route.qualityRelay')
    // Non-relay routes keep their own route keys regardless of confirmation flag
    expect(remoteDesktopRouteCopyKey('p2p', false)).toBe('viewer.route.p2p')
    expect(remoteDesktopRouteCopyKey('p2p', true)).toBe('viewer.route.p2p')
    expect(remoteDesktopRouteCopyKey('lan-direct', false)).toBe('viewer.route.lan-direct')
    expect(remoteDesktopRouteCopyKey('direct', false)).toBe('viewer.route.direct')
    expect(remoteDesktopRouteCopyKey('own-relay', false)).toBe('viewer.route.own-relay')
    expect(remoteDesktopRouteCopyKey('ssh', false)).toBe('viewer.route.ssh')
    expect(remoteDesktopRouteCopyKey('local', false)).toBe('viewer.route.local')
  })

  it.each(['closed', 'error'] as const)(
    'opens the page and window once each after renaming a host in the %s state',
    async (phase) => {
      const w = await windowHandover()
      try {
        for (const intent of ['page', 'window'] as const) {
          const id = `host-renamed-${intent}`
          connectRemoteDesktopSession(id, 'Old name', { intent })
          if (phase === 'closed') disconnectRemoteDesktopSession(id, 'user')
          else {
            w.lanes.at(-1)!.emit({
              type: 'error',
              error: { code: 'restricted', message: 'P2P failed', officialRelayRestricted: true },
            })
          }
          expect(useRemoteDesktopSessionsStore.getState().byKey[id]?.phase).toBe(phase)
          if (intent === 'window') {
            w.screens.openScreenInOwnWindow(id, 'New name')
            w.live()
            expect(w.open).toHaveBeenCalledTimes(1)
            expect(w.open.mock.calls[0]![0]).toMatchObject({ hostId: id, hostName: 'New name' })
          } else {
            // The page stops watching on the first live, closed or error snapshot.
            const pages: string[] = []
            const stop = useRemoteDesktopSessionsStore.subscribe(({ byKey }) => {
              const session = byKey[id]!
              if (session.phase === 'live') pages.push(session.hostName)
              if (['live', 'closed', 'error'].includes(session.phase)) stop()
            })
            try {
              connectRemoteDesktopSession(id, 'New name', { intent })
              w.live()
              expect(pages).toEqual(['New name'])
            } finally {
              stop()
            }
          }
        }
      } finally {
        w.restore()
      }
    },
  )
})

function block(level: number) {
  return [new Float32Array(960).fill(level), new Float32Array(960).fill(-level)] as const
}
function pull(q: PlaybackQueue, frames = 960) {
  const out = [new Float32Array(frames), new Float32Array(frames)]
  q.render(out)
  return out[0]![0]
}

describe('remote audio playout', () => {
  it('plays and trims on the worklet clock while page timers stay frozen', async () => {
    vi.useFakeTimers()
    class Processor {
      port: { onmessage(message: { data: { channels: ReturnType<typeof block> } }): void } = {
        onmessage() {},
      }
    }
    type Output = Processor & { process(inputs: never[], outputs: Float32Array[][]): boolean }
    let output!: Output
    vi.stubGlobal('AudioWorkletProcessor', Processor)
    vi.stubGlobal('registerProcessor', (_name: string, Make: new () => Output) => {
      output = new Make()
    })
    try {
      await import('./audio-worklet')
      const start = performance.now()
      const push = (n: number) => output.port.onmessage({ data: { channels: block(n) } })
      const pullBlock = () => {
        const left = new Float32Array(960)
        expect(output.process([], [[left, new Float32Array(960)]])).toBe(true)
        return left[0]
      }
      push(1)
      push(2)
      expect(pullBlock()).toBe(0)
      for (let n = 3; n <= 503; n++) {
        push(n)
        expect(pullBlock()).toBe(n - 2)
      }
      for (let n = 504; n <= 533; n++) push(n)
      expect(pullBlock()).toBe(524)
      expect(performance.now()).toBe(start)
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })

  it('starts at 60 ms, re-buffers after underrun and restarts after silence', () => {
    const q = new PlaybackQueue()
    q.push(block(1))
    q.push(block(2))
    expect(pull(q)).toBe(0)
    q.push(block(3))
    expect(pull(q)).toBe(1)
    expect(pull(q)).toBe(2)
    expect(pull(q)).toBe(3)
    expect(pull(q)).toBe(0)
    for (let i = 0; i < 3; i++) q.push(block(4))
    expect(pull(q)).toBe(0)
    q.push(block(5))
    expect(pull(q)).toBe(4)
    q.push(block(6), true)
    expect(pull(q)).toBe(0)
    q.push(block(7))
    q.push(block(8))
    expect(pull(q)).toBe(6)
  })
  it('drops quiet whole blocks first, then the oldest complete block at the cap', () => {
    for (const quiet of [0, 1, 9, -1]) {
      const q = new PlaybackQueue()
      const levels = Array.from({ length: 11 }, (_, i) => (i === quiet ? 0 : (11 - i) / 16))
      for (const value of levels) q.push(block(value))
      expect(q.frames).toBe(9600)
      expect(Array.from({ length: 10 }, () => pull(q))).toEqual(
        levels.filter((_, i) => i !== Math.max(quiet, 0)),
      )
    }
    const q = new PlaybackQueue()
    for (let i = 0; i < 10; i++) q.push(block(i === 0 ? 0 : i))
    pull(q, 128)
    q.push(block(10))
    expect(pull(q, 832)).toBe(0)
    expect(pull(q)).toBe(2)
  })
  it('trims the quietest frame at 200 ms and preserves sample order across worklet quanta', () => {
    const q = new PlaybackQueue()
    for (let i = 1; i <= 11; i++) q.push(block(i === 5 ? 0 : i))
    expect(q.frames).toBeLessThanOrEqual(9600)
    expect(pull(q, 128)).toBe(1)
    expect(pull(q, 832)).toBe(1)
    expect(pull(q)).toBe(2)
    expect(pull(q)).toBe(3)
    expect(pull(q)).toBe(4)
    expect(pull(q)).toBe(6)
  })
})

function session() {
  const listen = vi.fn()
  const handle: RemoteDesktopBinaryViewerHandle = {
    listen,
    send: vi.fn(),
    close: vi.fn(),
    onMessage: vi.fn(),
  }
  return { handle, listen }
}

describe('full viewer sound', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  function setup(web = false) {
    vi.useFakeTimers()
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key),
      setItem: (key: string, value: string) => storage.set(key, value),
    })
    const player = { close: vi.fn(), push: vi.fn() }
    const make = (id: string) => new ViewerSound(id, () => player, web)
    const viewer = make('one')
    const line = session()
    viewer.attach(line.handle)
    viewer.available(true)
    return { line, player, viewer, make }
  }
  it('waits for a mute status even when the first one reports a local change', () => {
    const { viewer, line } = setup()
    localStorage.setItem('rd.mute.one', '1')
    viewer.output(['audio.listen', 'audio.mute'])
    viewer.control(true)
    viewer.toggle()
    const local = { type: 'audio.mute.state', state: 'local', requested: false } as const
    viewer.receive(local)
    viewer.receive(local)
    expect(line.handle.send).toHaveBeenCalledExactlyOnceWith({ type: 'audio.mute', on: true })
    expect(viewer.snapshot().muteNotice).toBeUndefined()
    expect(localStorage.getItem('rd.mute.one')).toBe('1')
    viewer.receive({ ...local, requested: true })
    viewer.receive(local)
    expect(viewer.snapshot().muteNotice?.reason).toBe('local')
    expect(localStorage.getItem('rd.mute.one')).toBe('0')
    viewer.dismissMuteNotice()
    viewer.receive(local)
    expect(viewer.snapshot().muteNotice).toBeUndefined()
  })
  it('cancels a choice before the first status without sending an unmute', () => {
    const { viewer, line } = setup()
    localStorage.setItem('rd.mute.one', '1')
    viewer.output(['audio.listen', 'audio.mute'])
    viewer.control(true)
    viewer.toggle()
    viewer.mute(true)
    viewer.mute(false)
    expect(localStorage.getItem('rd.mute.one')).toBe('0')
    viewer.receive({ type: 'audio.mute.state', state: 'off', requested: false })
    expect(line.handle.send).not.toHaveBeenCalled()
  })
  it('keeps a saved choice on an unsupported computer and only notifies its controller', () => {
    const { viewer, line } = setup()
    localStorage.setItem('rd.mute.one', '1')
    viewer.output(['audio.listen', 'audio.mute'])
    viewer.control(true)
    viewer.toggle()
    viewer.receive({ type: 'audio.mute.state', state: 'unsupported', requested: false })
    expect(viewer.snapshot().muteNotice?.reason).toBe('unsupported')
    expect(viewer.snapshot().canMute).toBeUndefined()
    expect(localStorage.getItem('rd.mute.one')).toBe('1')
    expect(line.handle.send).not.toHaveBeenCalled()
  })
  it.each(['local', 'unsupported'] as const)(
    'handles %s before the desktop finishes reading the saved choice',
    async (state) => {
      const saved = Promise.withResolvers<boolean>()
      const line = session()
      const viewer = new ViewerSound(
        'studio',
        () => ({ push: vi.fn(), close: vi.fn() }),
        false,
        (_id, _value, mute) => (mute ? saved.promise : Promise.resolve(true)),
      )
      viewer.attach(line.handle)
      viewer.available(true)
      viewer.output(['audio.listen', 'audio.mute'])
      viewer.control(true)
      await Promise.resolve()
      expect(viewer.snapshot().on).toBe(true)
      viewer.receive({ type: 'audio.mute.state', state, requested: false })
      expect(viewer.snapshot().muteNotice).toBeUndefined()
      expect(line.handle.send).not.toHaveBeenCalled()
      saved.resolve(true)
      await saved.promise
      if (state === 'local') {
        expect(line.handle.send).toHaveBeenCalledExactlyOnceWith({ type: 'audio.mute', on: true })
        expect(viewer.snapshot().muteNotice).toBeUndefined()
      } else {
        expect(line.handle.send).not.toHaveBeenCalled()
        expect(viewer.snapshot().muteNotice?.reason).toBe('unsupported')
      }
    },
  )
  it('accepts the first requested status without duplicating an early click', () => {
    const { viewer, line } = setup()
    viewer.output(['audio.listen', 'audio.mute'])
    viewer.control(true)
    viewer.toggle()
    viewer.mute(true)
    viewer.receive({ type: 'audio.mute.state', state: 'local', requested: true })
    expect(line.handle.send).not.toHaveBeenCalled()
    expect(viewer.snapshot().mute?.requested).toBe(true)
    expect(localStorage.getItem('rd.mute.one')).toBe('1')
    viewer.mute(false)
    expect(line.handle.send).toHaveBeenCalledExactlyOnceWith({ type: 'audio.mute', on: false })
    expect(localStorage.getItem('rd.mute.one')).toBe('0')
  })
  it.each(['click', 'early click', 'unmute'])(
    'frees the mute button after five seconds without an answer: %s',
    (how) => {
      const { line, viewer } = setup()
      viewer.output(['audio.listen', 'audio.mute'])
      viewer.toggle()
      viewer.control(true)
      const state = (on: boolean) =>
        viewer.receive({ type: 'audio.mute.state', state: on ? 'on' : 'off', requested: on })
      const sent = () => vi.mocked(line.handle.send).mock.calls.length
      const on = how !== 'unmute'
      if (how !== 'early click') state(!on)
      viewer.mute(on)
      const first = sent()
      expect(viewer.snapshot().muteAsking).toBe(true)
      vi.advanceTimersByTime(4_999)
      expect(viewer.snapshot().muteAsking).toBe(true)
      if (how !== 'early click') {
        viewer.mute(on)
        expect(sent()).toBe(first)
      }
      vi.advanceTimersByTime(1)
      expect(viewer.snapshot().muteAsking).toBeUndefined()
      expect(viewer.snapshot().muteNotice?.reason).toBe('unanswered')
      if (how === 'early click') {
        // What was clicked before the host said anything is not done long after.
        state(false)
        expect(sent()).toBe(0)
        expect(viewer.snapshot()).toMatchObject({ muteAsking: undefined, muteNotice: undefined })
        return
      }
      viewer.mute(on)
      expect(sent()).toBe(first + 1)
      expect(viewer.snapshot().muteAsking).toBe(true)
      vi.advanceTimersByTime(5_000)
      state(on)
      expect(viewer.snapshot()).toMatchObject({
        mute: { requested: on },
        muteAsking: undefined,
        muteNotice: undefined,
      })
      expect(localStorage.getItem('rd.mute.one')).toBe(on ? '1' : '0')
      vi.advanceTimersByTime(60_000)
      expect(viewer.snapshot().muteNotice).toBeUndefined()
      expect(sent()).toBe(first + 1)
    },
  )
  it('leaves an unanswered mute to the next click after the route changes', () => {
    const { line, viewer } = setup()
    viewer.output(['audio.listen', 'audio.mute'])
    viewer.toggle()
    viewer.control(true)
    const off = { type: 'audio.mute.state', state: 'off', requested: false } as const
    viewer.receive(off)
    viewer.mute(true)
    viewer.moved()
    viewer.receive(off)
    expect(line.handle.send).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(5_000)
    for (let i = 0; i < 2; i++) {
      viewer.moved()
      viewer.receive(off)
    }
    expect(line.handle.send).toHaveBeenCalledTimes(2)
    expect(viewer.snapshot().muteAsking).toBeUndefined()
    viewer.mute(true)
    expect(line.handle.send).toHaveBeenCalledTimes(3)
  })
  it('keeps the choice of this session when the browser stores nothing', () => {
    const { viewer } = setup(true)
    viewer.toggle()
    expect(localStorage.getItem('rd.sound.one')).toBe('1')
    const store = localStorage.setItem
    localStorage.setItem = () => {
      throw new Error('Not allowed')
    }
    const reconnect = () => {
      const next = session()
      viewer.attach(next.handle)
      return next.listen.mock.calls.some(([on]) => on)
    }
    viewer.toggle()
    expect(reconnect()).toBe(false)
    viewer.toggle()
    expect(reconnect()).toBe(true)
    viewer.toggle()
    localStorage.setItem = store
    viewer.toggle()
    localStorage.setItem('rd.sound.one', '0')
    expect(reconnect()).toBe(false)
  })
  it('is opt-in per computer and releases the output when the full viewer goes away', () => {
    const { line, player, viewer, make } = setup()
    expect(line.listen).not.toHaveBeenCalled()
    viewer.toggle()
    expect(line.listen).toHaveBeenLastCalledWith(true, expect.any(Number))
    viewer.attach(null)
    expect(line.listen).toHaveBeenLastCalledWith(false)
    expect(player.close).toHaveBeenCalled()
    const next = session()
    const other = make('two')
    other.attach(next.handle)
    other.available(true)
    expect(next.listen).not.toHaveBeenCalled()
    const same = make('one')
    same.attach(next.handle)
    same.available(true)
    expect(next.listen).toHaveBeenCalledWith(true, expect.any(Number))
    same.toggle()
    expect(next.listen).toHaveBeenLastCalledWith(false)
  })
  it.each(['audio_failed', 'audio_denied', 'audio_unsupported'] as const)(
    'handles %s without closing the viewer',
    (code) => {
      const { viewer, line } = setup()
      viewer.toggle()
      viewer.receive({ type: 'audio-error', code })
      vi.advanceTimersByTime(999)
      expect(!!viewer.snapshot().reconnecting).toBe(code === 'audio_failed')
      expect(line.listen.mock.calls.filter(([on]) => on)).toHaveLength(1)
      vi.advanceTimersByTime(1)
      if (code === 'audio_failed') {
        expect(viewer.snapshot().reconnecting).toBeUndefined()
        expect(line.listen).toHaveBeenLastCalledWith(true, expect.any(Number))
        viewer.receive({ type: 'audio-error', code })
      }
      vi.advanceTimersByTime(2000)
      expect(line.listen.mock.calls.filter(([on]) => on)).toHaveLength(
        code === 'audio_failed' ? 2 : 1,
      )
      expect(viewer.snapshot()).toMatchObject({ on: false, error: code })
      expect(line.handle.close).not.toHaveBeenCalled()
    },
  )
  it('retries an unavailable audio stream once after one second without interrupting control or video', async () => {
    const { viewer, line } = setup()
    const pair = audioPair()
    const lane = new ViewerAudioLane((message) => {
      if (
        message.type === 'audio' ||
        message.type === 'audio-ended' ||
        message.type === 'audio-error'
      )
        viewer.receive(message)
    })
    line.listen.mockImplementation((on: boolean, id?: number) => lane.listen(on, id))
    try {
      const control = await pair.viewer.openStream({ ...audioTarget, channel: 'rd/control' })
      const video = await pair.viewer.openStream({ ...audioTarget, channel: 'rd/video' })
      lane.route((signal) =>
        pair.viewer.openStream(audioTarget, { meta: audioMeta('rd_1'), signal }),
      )
      viewer.toggle()
      await vi.advanceTimersByTimeAsync(0)
      expect(pair.taps).toHaveLength(1)
      const error = { code: 'unavailable', message: 'Audio port closed' } as const
      await pair.taps[0]!.cancel(error)
      await vi.advanceTimersByTimeAsync(999)
      expect(pair.taps).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(pair.taps).toHaveLength(2)
      await pair.taps[1]!.cancel(error)
      await vi.advanceTimersByTimeAsync(2500)
      expect(pair.taps).toHaveLength(2)
      expect(viewer.snapshot()).toEqual({ on: false, error: 'audio_failed' })
      const input = vi.fn()
      const frame = vi.fn()
      pair.streams.get('rd/control')!.onData(input)
      video.onData(frame)
      await control.write(Uint8Array.of(1))
      await pair.streams.get('rd/video')!.write(Uint8Array.of(2))
      expect(input).toHaveBeenCalledWith(Uint8Array.of(1))
      expect(frame).toHaveBeenCalledWith(Uint8Array.of(2))
    } finally {
      viewer.attach(null)
      pair.viewer.close()
      pair.host.close()
    }
  })

  it('uses one desktop choice across isolated window origins, including a late stop', async () => {
    const choices = new Map<string, boolean>()
    const preference = async (id: string, value: boolean | null) => {
      if (value !== null) choices.set(id, value)
      return choices.get(id) === true
    }
    function open(stale: string, gate?: Promise<void>) {
      const setItem = vi.fn()
      vi.stubGlobal('localStorage', { getItem: () => stale, setItem })
      const line = session()
      const player = { close: vi.fn(), push: vi.fn() }
      const sound = new ViewerSound(
        'studio',
        () => player,
        false,
        async (id, value) => {
          if (value === null && gate) await gate
          return preference(id, value)
        },
      )
      sound.attach(line.handle)
      sound.available(true)
      return { sound, line, player, setItem }
    }
    const main = open('1')
    await vi.waitFor(() => expect(main.sound.snapshot().pending).toBeFalsy())
    expect(main.line.listen).not.toHaveBeenCalled()
    main.sound.toggle()
    const gate = Promise.withResolvers<void>()
    const own = open('0', gate.promise)
    expect(own.line.listen).not.toHaveBeenCalled()
    main.sound.toggle()
    main.sound.attach(null)
    gate.resolve()
    await vi.waitFor(() => expect(own.sound.snapshot().pending).toBeFalsy())
    expect(own.line.listen).not.toHaveBeenCalled()
    own.sound.toggle()
    own.sound.attach(null)
    const back = open('0')
    await vi.waitFor(() =>
      expect(back.line.listen).toHaveBeenCalledExactlyOnceWith(true, expect.any(Number)),
    )
    back.sound.toggle()
    back.sound.attach(null)
    const reopened = open('1')
    await vi.waitFor(() => expect(reopened.sound.snapshot().pending).toBeFalsy())
    expect(reopened.line.listen).not.toHaveBeenCalled()
    for (const w of [main, own, back, reopened]) expect(w.setItem).not.toHaveBeenCalled()
  })

  it('ignores queued packets, errors and completion from before a rapid toggle', () => {
    const { viewer, line, player } = setup()
    viewer.toggle()
    const old = line.listen.mock.calls[0]![1]
    viewer.toggle()
    viewer.toggle()
    const current = line.listen.mock.calls[2]![1]
    expect(current).toEqual(expect.any(Number))
    expect(current).not.toBe(old)
    const packet = { seq: 0, timestampUs: 1, flags: 1, payload: new Uint8Array([42]) }
    viewer.receive({ type: 'audio', requestId: old, packet })
    viewer.receive({ type: 'audio-error', requestId: old, code: 'audio_failed' })
    viewer.receive({ type: 'audio-ended', requestId: old })
    vi.advanceTimersByTime(1500)
    expect(player.push).not.toHaveBeenCalled()
    expect(player.close).toHaveBeenCalledTimes(1)
    expect(line.listen).toHaveBeenCalledTimes(3)
    viewer.receive({ type: 'audio', requestId: current, packet })
    expect(player.push).toHaveBeenCalledWith(packet)
    expect(viewer.snapshot()).toEqual({ on: true })
  })

  it('turns off after a clean end, keeping the preference for the next visit only', () => {
    const { viewer, player, line, make } = setup()
    viewer.toggle()
    viewer.receive({ type: 'audio-ended' })
    viewer.available(false)
    viewer.available(true)
    vi.advanceTimersByTime(2500)
    expect(viewer.snapshot()).toEqual({ on: false })
    expect(player.close).toHaveBeenCalledTimes(1)
    expect(line.listen.mock.calls).toEqual([[true, expect.any(Number)], [false]])
    viewer.attach(line.handle)
    expect(viewer.snapshot()).toEqual({ on: false })
    const next = make('one')
    next.attach(line.handle)
    next.available(true)
    expect(next.snapshot().on).toBe(true)
    next.attach(null)
    viewer.toggle()
    expect(viewer.snapshot().on).toBe(true)
  })

  it('checks the locally saved choice again when the web viewer reconnects', () => {
    const { viewer } = setup(true)
    viewer.toggle()
    viewer.receive({ type: 'audio-ended' })
    const next = session()
    viewer.attach(next.handle)
    expect(next.listen).toHaveBeenCalledExactlyOnceWith(true, expect.any(Number))
    viewer.toggle()
    const off = session()
    viewer.attach(off.handle)
    expect(off.listen).not.toHaveBeenCalled()
  })

  it('cancels the pending retry and resumes on a new connection', () => {
    const { viewer, line } = setup()
    viewer.toggle()
    viewer.receive({ type: 'audio-error', code: 'audio_failed' })
    viewer.attach(null)
    const newer = session()
    viewer.attach(newer.handle)
    vi.advanceTimersByTime(2000)
    expect(line.listen.mock.calls.filter(([on]) => on)).toHaveLength(1)
    expect(newer.listen.mock.calls).toEqual([[true, expect.any(Number)]])
  })
})

describe('clipboard files on the viewing device', () => {
  it('asks once before sending more than 500 MB and forgets dismissed offers', async () => {
    const own = deviceClipboard()
    const say = vi.fn<(notice: ClipboardNotice | null) => void>()
    const client = new ViewerClipboard({
      own,
      hostId: 'remote',
      send() {},
      type() {},
      fileAction() {},
      say,
    })
    const files = vi.fn(async () => ({
      source: 's',
      offer: {
        kind: 'files' as const,
        count: 1,
        names: ['large.bin'],
        total: 500 * 1024 * 1024 + 1,
      },
    }))
    vi.stubGlobal('window', { kettu: { remoteDesktop: { clipboard: { files } } } })
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })
    const write = vi.fn<ClipWrite>(async () => {})
    client.lane({ type: 'clip', viewerId: 'v', open: true, files: true }, write)
    const request = async () => {
      await pasteOnDevice(client, true, '', [])
      const n = say.mock.lastCall?.[0]
      expect(n?.kind).toBe('confirmFiles')
      if (n?.kind !== 'confirmFiles') throw new Error('Expected confirmation')
      return n
    }
    const first = await request()
    first.cancel()
    first.accept()
    const second = await request()
    expect(write).not.toHaveBeenCalled()
    second.accept()
    second.accept()
    expect(write).toHaveBeenCalledTimes(1)
    expect(write.mock.calls[0]![1][1]).toBe(1)
  })
  it('captures paste files immediately and asks to paste again on a changed selection', async () => {
    const file = new File(['a'], 'same.txt')
    const say = vi.fn()
    const files = vi.fn(async () => 'pasteAgain' as const)
    const write = vi.fn(async () => {})
    const client = new ViewerClipboard({
      hostId: 'h',
      own: { read: async () => ({ kind: 'none' }), write: async () => {}, files },
      send() {},
      type() {},
      fileAction() {},
      say,
    })
    client.lane({ type: 'clip', viewerId: 'v', open: true, files: true }, write)
    const task = pasteOnDevice(client, true, '', [file])
    expect.soft(files).toHaveBeenCalledWith({ op: 'inspect', hostId: 'h', paste: true }, [file])
    await task
    expect(say).toHaveBeenCalledWith({ kind: 'pasteAgain' })
    expect(write).not.toHaveBeenCalled()
    client.reset()
  })
  it.each(['key', 'mouseButton'] as const)(
    'preserves the original image target while checking for files (%s)',
    async (kind) => {
      const check = Promise.withResolvers<null>()
      const client = new ViewerClipboard({
        own: {
          read: async () => ({ kind: 'none' }),
          write: async () => {},
          files: async () => check.promise,
        },
        hostId: 'h',
        send() {},
        type() {},
        fileAction() {},
        say() {},
      })
      const sent: Uint8Array[] = []
      client.lane({ type: 'clip', viewerId: 'v', open: true, files: true }, async (_, data) => {
        sent.push(data)
      })
      const png = Uint8Array.from(
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          'base64',
        ),
      )
      const task = pasteOnDevice(client, true, '', [
        new File([png], 'image.png', { type: 'image/png' }),
      ])
      client.noteInput(
        kind === 'key'
          ? { kind, code: 'KeyA', action: 'down' }
          : { kind, button: 'left', action: 'down' },
      )
      check.resolve(null)
      await task
      expect(sent[0]?.[3]).toBe(kind === 'key' ? 1 : 0)
      client.reset()
    },
  )
})

it('retries screen window loads and caches success', async ({ onTestFinished }) => {
  const path = '@renderer/stores/screen-windows'
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  onTestFinished(() => {
    vi.doUnmock(path)
    vi.unstubAllGlobals()
    log.mockRestore()
  })
  const list = async () => []
  const screenWindows = { list, onChanged: vi.fn(), onOpenFailed: vi.fn(), onLastFrame: vi.fn() }
  vi.stubGlobal('window', { kettu: { screenWindows } })
  const screens = await import('@renderer/stores/screen-windows-init')
  screens.initScreenWindows()
  const host = { hostId: 'h', hostName: 'PC' }
  const handover: ScreenHandover = { ...host, mode: 'view', quality: 'auto', routeKind: null }
  const mod = { receiveScreenWindows: vi.fn(), takeScreenBack: vi.fn() }
  const load = vi.fn(async () => mod)
  vi.doMock(path, load.mockRejectedValueOnce(new Error('offline')))
  screens.queueScreenHandover(handover)
  screenWindows.onChanged.mock.calls[0][0]([{ ...host, taken: true }])
  await vi.dynamicImportSettled()
  expect(log).toHaveBeenCalledTimes(1)
  expect(mod.receiveScreenWindows).toHaveBeenCalledExactlyOnceWith([{ ...host, taken: true }])

  vi.doMock(path, load) // Reset Vitest's module cache so another import would call the factory.
  screens.queueScreenHandover(handover)
  await vi.dynamicImportSettled()
  expect(load).toHaveBeenCalledTimes(2)
  expect(mod.takeScreenBack).toHaveBeenCalledExactlyOnceWith(handover)
})
