import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Rectangle } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PERMISSION_CHANNELS as PANEL, type PermissionPanelState } from '@shared/computer-overlay'
import type { NativePluginRunState } from '@shared/native-plugins'
import { DEFAULT_SETTINGS } from '@shared/settings'
import type { ManagedNativeProcess } from './native-plugins/host'
import { PluginStreamBus } from '../remote-host/plugin-stream-bus'
import { RemoteDesktopHostService } from './remote-desktop/host-service'
import {
  LocalRemoteDesktopPluginBridge,
  type RemoteDesktopPluginBridge,
  type RemoteDesktopPluginState,
} from './remote-desktop/plugin-bridge'

class FakeWebContents extends EventEmitter {
  mainFrame = { url: 'http://localhost:5173/computer-overlay.html#permission' }
  send = vi.fn()
  setWindowOpenHandler = vi.fn()
}

class FakeBrowserWindow extends EventEmitter {
  bounds: Rectangle = { x: 0, y: 0, width: 484, height: 64 }
  visible = false
  destroyed = false
  readonly webContents = new FakeWebContents()
  setBounds = vi.fn((rect: Rectangle) => {
    this.bounds = { ...rect }
  })
  showInactive = vi.fn(() => {
    this.visible = true
  })
  hide = vi.fn(() => {
    this.visible = false
  })
  destroy = vi.fn(() => {
    this.destroyed = true
    this.visible = false
    this.emit('closed')
  })
  getBounds = (): Rectangle => ({ ...this.bounds })
  isDestroyed = (): boolean => this.destroyed
  isVisible = (): boolean => this.visible
  setAlwaysOnTop = vi.fn()
  setVisibleOnAllWorkspaces = vi.fn()
}

const mocks = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void
  const createBus = () => {
    const map = new Map<string, Set<Listener>>()
    return {
      on(event: string, fn: Listener) {
        let set = map.get(event)
        if (!set) {
          set = new Set()
          map.set(event, set)
        }
        set.add(fn)
      },
      emit(event: string, ...args: unknown[]) {
        for (const fn of [...(map.get(event) ?? [])]) fn(...args)
      },
      removeAllListeners() {
        map.clear()
      },
    }
  }
  const workArea: Rectangle = { x: 0, y: 25, width: 1440, height: 875 }
  const createdWindows: FakeBrowserWindow[] = []
  return {
    appEmitter: createBus(),
    ipcEmitter: createBus(),
    ipcHandlers: new Map<string, (...args: unknown[]) => unknown>(),
    createdWindows,
    open: vi.fn(async () => {}),
    drag: vi.fn(async () => true),
    stop: vi.fn(),
    recording: vi.fn(async () => false),
    trusted: vi.fn(() => false),
    monitor: vi.fn(),
    loadRenderer: vi.fn(async () => {}),
    screen: {
      getDisplayMatching: vi.fn(() => ({ workArea })),
      getDisplayNearestPoint: vi.fn(() => ({ workArea })),
      getCursorScreenPoint: vi.fn(() => ({ x: 100, y: 100 })),
    },
    createOverlayWindow: vi.fn(),
  }
})

vi.mock('electron', () => ({
  app: mocks.appEmitter,
  nativeTheme: { shouldUseDarkColors: false },
  systemPreferences: { isTrustedAccessibilityClient: mocks.trusted },
  BrowserWindow: FakeBrowserWindow,
  ipcMain: {
    on: (channel: string, listener: (...args: unknown[]) => void) => {
      mocks.ipcEmitter.on(channel, listener)
    },
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.ipcHandlers.set(channel, handler)
    },
  },
  screen: mocks.screen,
}))

vi.mock('./log', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}))

vi.mock('./renderer', () => ({
  loadRenderer: mocks.loadRenderer,
  rendererPage: (url: string) =>
    url.includes('computer-overlay.html') ? 'computer-overlay' : null,
}))

vi.mock('./window', () => ({
  currentWindow: () => null,
  createOverlayWindow: (...args: unknown[]) => mocks.createOverlayWindow(...args),
}))

vi.mock('./computer-use', () => ({
  requestComputerPermission: mocks.open,
  screenRecording: { fresh: mocks.recording },
  mayRecordScreen: vi.fn(),
}))

vi.mock('./file-access', () => ({
  fullDiskAccessStatus: vi.fn(async () => 'unknown'),
  openFullDiskAccessSettings: vi.fn(async () => {}),
  startYuyuAppDrag: mocks.drag,
}))

vi.mock('./mac-settings-watch', () => ({ watchSettings: mocks.monitor }))
vi.mock('./i18n', () => ({ locale: () => 'en' }))

const { permissionHandlers, requestMacPermission } = await import('./mac-permission-panel')

function makeEvent(win: FakeBrowserWindow) {
  return {
    sender: win.webContents,
    senderFrame: win.webContents.mainFrame,
  }
}

function sentStates(win: FakeBrowserWindow): PermissionPanelState[] {
  return win.webContents.send.mock.calls
    .filter(([channel]) => channel === PANEL.state)
    .map(([, state]) => state as PermissionPanelState)
}

function makeFakeBridge(initial: RemoteDesktopPluginState) {
  let state = structuredClone(initial)
  let runState: NativePluginRunState = { state: 'running' }
  const stateListeners = new Set<(next: RemoteDesktopPluginState) => void>()
  const runListeners = new Set<(next: NativePluginRunState) => void>()
  const probe = vi.fn(async () => state)
  const stop = vi.fn(async () => {
    runState = { state: 'off' }
    for (const fn of runListeners) fn(runState)
  })
  const ensureStarted = vi.fn(async () => {
    runState = { state: 'running' }
    for (const fn of runListeners) fn(runState)
    return state
  })
  const bridge: RemoteDesktopPluginBridge = {
    get runState() {
      return runState
    },
    get state() {
      return state
    },
    onStateChange: (fn) => {
      stateListeners.add(fn)
      return () => stateListeners.delete(fn)
    },
    onRunStateChange: (fn) => {
      runListeners.add(fn)
      return () => runListeners.delete(fn)
    },
    ensureStarted,
    probe,
    requestPermission: vi.fn(async () => state),
    openViewerStreams: vi.fn(async () => {
      throw new Error('unused')
    }),
    disconnectAll: vi.fn(async () => {}),
    stop,
  }
  return {
    bridge,
    probe,
    stop,
    setState(next: RemoteDesktopPluginState) {
      state = structuredClone(next)
      for (const fn of stateListeners) fn(state)
    },
  }
}

describe('mac permission panel remoteDesktop readiness', () => {
  let settings = structuredClone(DEFAULT_SETTINGS)
  let desktop: RemoteDesktopHostService | null = null
  const services: RemoteDesktopHostService[] = []
  const extraCleanups: (() => Promise<unknown>)[] = []

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.appEmitter.removeAllListeners()
    mocks.ipcEmitter.removeAllListeners()
    mocks.ipcHandlers.clear()
    mocks.createdWindows.length = 0
    mocks.createOverlayWindow.mockImplementation(() => {
      const win = new FakeBrowserWindow()
      mocks.createdWindows.push(win)
      return win
    })
    mocks.monitor.mockReturnValue(mocks.stop)
    mocks.recording.mockResolvedValue(false)
    mocks.trusted.mockReturnValue(true)

    settings = structuredClone(DEFAULT_SETTINGS)
    settings.remote.enabled = true
    settings.remoteDesktop.enabled = true
    desktop = null

    vi.useFakeTimers()
    vi.stubGlobal(
      'process',
      Object.create(process, {
        platform: { value: 'darwin' },
        getSystemVersion: { value: () => '27.2' },
      }),
    )
    permissionHandlers({ get: () => settings } as never, () => desktop)
  })

  afterEach(async () => {
    mocks.appEmitter.emit('will-quit')
    vi.unstubAllGlobals()
    vi.useRealTimers()
    for (const svc of services.splice(0)) {
      await svc.dispose()
    }
    for (const clean of extraCleanups.splice(0).reverse()) {
      await clean()
    }
  })

  function createService(bridge: RemoteDesktopPluginBridge): RemoteDesktopHostService {
    const svc = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      program: '/fake/yuyu-remote-desktop',
      getSettings: () => settings.remoteDesktop,
      bridge,
    })
    services.push(svc)
    return svc
  }

  it('waits for helper permissions before setting remoteDesktop true', async () => {
    const probeDeferred = Promise.withResolvers<RemoteDesktopPluginState>()
    const fake = makeFakeBridge({
      version: '1.1.6',
      hardwareEncoder: true,
      permissions: { screenRecording: false, accessibility: true },
      displays: [
        {
          id: 1,
          index: 0,
          name: 'Built-in',
          width: 1440,
          height: 900,
          scaleFactor: 2,
          primary: true,
        },
      ],
      capabilities: [],
    })
    fake.probe.mockImplementation(() => probeDeferred.promise)
    desktop = createService(fake.bridge)

    const ready = requestMacPermission({
      permission: 'screen-recording',
      both: true,
      remote: vi.fn(async () => {}),
    })
    const win = mocks.createdWindows[0]!
    mocks.ipcEmitter.emit(PANEL.height, makeEvent(win), 100)
    await ready

    mocks.recording.mockResolvedValue(true)
    await vi.advanceTimersByTimeAsync(3400)

    expect(sentStates(win).at(-1)).toMatchObject({
      stage: 'done',
      remoteDesktop: false,
    })

    const readyState: RemoteDesktopPluginState = {
      version: '1.1.6',
      hardwareEncoder: true,
      permissions: { screenRecording: true, accessibility: true },
      displays: [
        {
          id: 1,
          index: 0,
          name: 'Built-in',
          width: 1440,
          height: 900,
          scaleFactor: 2,
          primary: true,
        },
      ],
      capabilities: [],
    }
    probeDeferred.resolve(readyState)
    await vi.advanceTimersByTimeAsync(0)

    expect(sentStates(win).at(-1)).toMatchObject({
      stage: 'done',
      remoteDesktop: true,
    })
  })

  it('never promises remote control when helper refresh fails', async () => {
    const fake = makeFakeBridge({
      version: '1.1.6',
      hardwareEncoder: true,
      permissions: { screenRecording: false, accessibility: true },
      displays: [
        {
          id: 1,
          index: 0,
          name: 'Built-in',
          width: 1440,
          height: 900,
          scaleFactor: 2,
          primary: true,
        },
      ],
      capabilities: [],
    })
    fake.probe.mockRejectedValue(new Error('helper probe failed'))
    desktop = createService(fake.bridge)

    const ready = requestMacPermission({
      permission: 'screen-recording',
      both: true,
      remote: vi.fn(async () => {}),
    })
    const win = mocks.createdWindows[0]!
    mocks.ipcEmitter.emit(PANEL.height, makeEvent(win), 100)
    await ready

    mocks.recording.mockResolvedValue(true)
    await vi.advanceTimersByTimeAsync(5500)

    const states = sentStates(win)
    expect(states.some((state) => state.stage === 'done')).toBe(true)
    expect(states.some((state) => state.remoteDesktop)).toBe(false)
  })

  it('never promises remote control when helper lacks accessibility or is disabled', async () => {
    const fake = makeFakeBridge({
      version: '1.1.6',
      hardwareEncoder: true,
      permissions: { screenRecording: true, accessibility: false },
      displays: [
        {
          id: 1,
          index: 0,
          name: 'Built-in',
          width: 1440,
          height: 900,
          scaleFactor: 2,
          primary: true,
        },
      ],
      capabilities: [],
    })
    desktop = createService(fake.bridge)

    const ready = requestMacPermission({
      permission: 'screen-recording',
      both: true,
      remote: vi.fn(async () => {}),
    })
    const win = mocks.createdWindows[0]!
    mocks.ipcEmitter.emit(PANEL.height, makeEvent(win), 100)
    await ready

    mocks.recording.mockResolvedValue(true)
    await vi.advanceTimersByTimeAsync(3400)

    expect(sentStates(win).at(-1)).toMatchObject({
      stage: 'done',
      remoteDesktop: false,
    })

    // Even if the helper later reports ready, turning Remote Desktop off keeps it false.
    settings.remoteDesktop.enabled = false
    fake.setState({
      version: '1.1.6',
      hardwareEncoder: true,
      permissions: { screenRecording: true, accessibility: true },
      displays: [
        {
          id: 1,
          index: 0,
          name: 'Built-in',
          width: 1440,
          height: 900,
          scaleFactor: 2,
          primary: true,
        },
      ],
      capabilities: [],
    })
    await vi.advanceTimersByTimeAsync(300)
    expect(sentStates(win).some((state) => state.remoteDesktop)).toBe(false)
  })

  it('invalidates permissions when helper reports both true on rd.ready then exits before rd.probe completes', async () => {
    const socketDir = await mkdtemp(join(tmpdir(), 'kettu-rd-panel-'))
    extraCleanups.push(() => rm(socketDir, { recursive: true, force: true }))
    const streamBus = new PluginStreamBus({
      platform: 'darwin',
      socketDir,
      openDataStream: () => Promise.reject(new Error('unused')),
      permissions: { isEnabled: () => true, hasPermission: () => true },
    })
    extraCleanups.push(() => streamBus.dispose())

    const displays = [
      {
        id: 1,
        index: 0,
        name: 'Built-in',
        width: 1440,
        height: 900,
        scaleFactor: 2,
        primary: true,
      },
    ]
    let spawnCount = 0
    const helper: { crash: (() => void) | null } = { crash: null }
    const spawnProcess = vi.fn((): ManagedNativeProcess => {
      const idx = ++spawnCount
      let stdout: (chunk: Uint8Array) => void = () => {}
      let exit: (code: number | null, signal: string | null) => void = () => {}
      const emit = (msg: object) =>
        queueMicrotask(() => stdout(Buffer.from(`${JSON.stringify(msg)}\n`)))
      helper.crash = () => exit(1, null)
      return {
        write: (line) => {
          const msg = JSON.parse(line) as { type: string; id?: number }
          if (msg.type === 'kettu.handshake') {
            emit({
              type: 'rd.ready',
              version: '1.1.6',
              hardwareEncoder: true,
              permissions:
                idx === 1
                  ? { screenRecording: false, accessibility: true }
                  : { screenRecording: true, accessibility: true },
              displays,
            })
          } else if (msg.type === 'quit') {
            queueMicrotask(() => exit(0, null))
          } else if (msg.type === 'rd.probe' && msg.id !== undefined) {
            if (idx === 1) {
              emit({
                type: 'rd.probe.result',
                id: msg.id,
                version: '1.1.6',
                hardwareEncoder: true,
                permissions: { screenRecording: false, accessibility: true },
                displays,
              })
            } else if (idx === 2) {
              // Helper reported both permissions true in rd.ready, then crashes before answering rd.probe.
              queueMicrotask(() => exit(1, null))
            } else {
              emit({
                type: 'rd.probe.result',
                id: msg.id,
                version: '1.1.6',
                hardwareEncoder: true,
                permissions: { screenRecording: true, accessibility: true },
                displays,
              })
            }
          }
        },
        onStdout: (listener) => {
          stdout = listener
        },
        onStderr: () => {},
        onExit: (listener) => {
          exit = listener
        },
        kill: () => exit(null, 'SIGKILL'),
      }
    })

    const realBridge = new LocalRemoteDesktopPluginBridge({
      platform: 'darwin',
      socketDir,
      spawnProcess,
      streamBus,
    })
    extraCleanups.push(() => realBridge.dispose())
    desktop = createService(realBridge)

    // Start the initial helper with missing screen recording.
    await desktop.start()
    expect(desktop.getStatus().permissionsReady).toBe(false)

    const ready = requestMacPermission({
      permission: 'screen-recording',
      both: true,
      remote: vi.fn(async () => {}),
    })
    const win = mocks.createdWindows[0]!
    mocks.ipcEmitter.emit(PANEL.height, makeEvent(win), 100)
    await ready

    // User grants Screen Recording -> restarts helper (#2), which emits rd.ready(true, true) then exits on rd.probe.
    const refresh = vi.spyOn(desktop, 'screenPermissionGranted')
    mocks.recording.mockResolvedValue(true)
    await vi.advanceTimersByTimeAsync(3400)

    // The fake clock drives the panel, but closing and reopening the helper socket uses real I/O.
    expect(refresh).toHaveBeenCalledOnce()
    await expect(refresh.mock.results[0]?.value).rejects.toMatchObject({ code: 'unavailable' })
    expect(spawnCount).toBe(2)
    expect(realBridge.runState.state).toBe('failed')
    expect(desktop.getStatus()).toMatchObject({
      permissionsReady: false,
      permissions: { screenRecording: false, accessibility: false },
    })
    expect(sentStates(win).at(-1)).toMatchObject({
      stage: 'done',
      remoteDesktop: false,
    })

    // Once a healthy helper (#3) starts and reports both permissions true, the panel allows remote
    // control; when that helper exits, the panel stops claiming control and both permissions clear.
    await desktop.handleRequest(
      { kind: 'local', deviceId: 'local', deviceName: 'This Mac', via: 'local' },
      'remoteDesktop.probePermissions',
      {},
    )
    await vi.advanceTimersByTimeAsync(200)
    expect(desktop.getStatus().permissionsReady).toBe(true)
    expect(sentStates(win).at(-1)).toMatchObject({
      stage: 'done',
      remoteDesktop: true,
    })

    helper.crash?.()
    await vi.advanceTimersByTimeAsync(200)
    expect(desktop.getStatus()).toMatchObject({
      permissionsReady: false,
      permissions: { screenRecording: false, accessibility: false },
    })
    expect(sentStates(win).at(-1)).toMatchObject({
      stage: 'done',
      remoteDesktop: false,
    })
  })
})
