import { EventEmitter } from 'node:events'
import type { Rectangle } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PERMISSION_CHANNELS as PANEL, type PermissionPanelState } from '@shared/computer-overlay'
import type { NativePluginRunState } from '@shared/native-plugins'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { RemoteDesktopHostService } from './remote-desktop/host-service'
import type {
  RemoteDesktopPluginBridge,
  RemoteDesktopPluginState,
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
})
