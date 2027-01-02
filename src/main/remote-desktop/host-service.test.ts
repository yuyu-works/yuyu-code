import { env } from 'node:process'
import { encodeBgraToPng } from '../browser/png-codec'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { FileShelf } from './clipboard-files'
import { resolveFiles } from '../../remote-host/clipboard-files'
import type { PageFileCall } from '@shared/remote-desktop-files'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { ComputerHold } from '@shared/computer-use'
import { portError } from '@shared/hosts-text'
import { type NativePluginRunState } from '@shared/native-plugins'
import {
  decodeOpenPayload,
  encodeAckPayload,
  encodeBusFrame,
  encodeErrorPayload,
  PluginStreamFrameDecoder,
  PluginStreamFrameType,
} from '@shared/plugin-stream-bus'
import type { PortChannel } from '@shared/port-channel'
import { PortRequestError, type PortError } from '@shared/port-rpc'
import { createComputerLiveGate } from '@shared/remote/computer-live-port'
import type { LaneTarget } from '@shared/remote/data-lane'
import type { PairedDevice } from '@shared/remote/device'
import { assertRemoteSettingsPatchAllowed } from '@shared/remote/host-admin'
import { StreamMux, type MuxStream, type StreamMuxTransport } from '@shared/remote/stream-mux'
import {
  REMOTE_DESKTOP_ID,
  DEFAULT_REMOTE_DESKTOP_SETTINGS,
  decodeRemoteDesktopVideoFrame,
  encodeRemoteDesktopControlMessage,
  encodeRemoteDesktopVideoFrame,
  REMOTE_DESKTOP_CONTROL_CHANNEL,
  REMOTE_DESKTOP_IPC_PROTOCOL_VERSION,
  REMOTE_DESKTOP_RUNAWAY_IN_FLIGHT_FRAMES,
  REMOTE_DESKTOP_SCTP_MAX_BUFFERED_BYTES,
  REMOTE_DESKTOP_VIDEO_CHANNEL,
  RemoteDesktopControlDecoder,
  RemoteDesktopVideoStreamDecoder,
  type RemoteDesktopDisplay,
  type RemoteDesktopEvent,
  type RemoteDesktopHostToPluginControl,
  type RemoteDesktopHostToViewerControl,
  type RemoteDesktopIndicatorState,
  type RemoteDesktopInputEvent,
  type RemoteDesktopOpenParams,
  type RemoteDesktopPluginToHostControl,
  type RemoteDesktopSettings,
  type RemoteDesktopVideoPacket,
  type RemoteDesktopViewerToHostControl,
} from '@shared/remote-desktop'
import { remoteDesktopClosedFor } from '@shared/remote-desktop-comeback'
import { clipboardParts } from '@shared/remote-desktop-clipboard'
import { InputCopies } from '@shared/remote-desktop-copies'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { DataLaneRouter } from '../../remote-host/data-lane'
import { bridgeRemoteDesktopDataLane } from '../../remote-host/device-remote-desktop'
import { MEDIA_CHANNEL, systemClock } from '../../remote-host/rd-media/line'
import { MediaHost } from '../../remote-host/rd-media/host'
import { ViewerClipboard, type ClipboardNotice } from '@shared/remote-desktop-viewer-clipboard'
import { clock, path, signals } from '../../remote-host/rd-media/testing'
import { HostViewer, type ViewerLane } from '../../remote-host/rd-viewer-lane'
import { spawnManagedNativeProcess, type ManagedNativeProcess } from '../native-plugins/host'
import {
  RemoteDesktopHostService,
  type RemoteDesktopCaller,
  type RemoteDesktopLanePortMessage,
} from './host-service'
import {
  LocalRemoteDesktopPluginBridge,
  type CoverRequest,
  type CoverResult,
  type ScreenCover,
  type RemoteDesktopPluginBridge,
  type RemoteDesktopPluginState,
  type RemoteDesktopPluginViewerStreams,
} from './plugin-bridge'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'kettu-rd-host-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const TEST_DISPLAYS: RemoteDesktopDisplay[] = [
  {
    id: 1,
    index: 0,
    name: 'Built-in Retina Display',
    width: 2560,
    height: 1440,
    scaleFactor: 2,
    primary: true,
  },
  {
    id: 2,
    index: 1,
    name: 'Studio Display',
    width: 5120,
    height: 2880,
    scaleFactor: 2,
    primary: false,
  },
]

interface MockViewerHandle extends RemoteDesktopPluginViewerStreams {
  sentControls: RemoteDesktopHostToPluginControl[]
  closeCalls: number
  emitControl(msg: RemoteDesktopPluginToHostControl): void
  emitVideo(bytes: Uint8Array): void
  emitClose(): void
}

class MockPluginBridge implements RemoteDesktopPluginBridge {
  readonly events = new EventEmitter()
  runState: NativePluginRunState = { state: 'off' }
  state: RemoteDesktopPluginState = {
    version: '1.0.0',
    hardwareEncoder: true,
    permissions: { screenRecording: true, accessibility: true },
    displays: structuredClone(TEST_DISPLAYS),
    capabilities: [],
  }
  readonly viewerHandles = new Map<string, MockViewerHandle>()
  openAudio?: NonNullable<RemoteDesktopPluginBridge['openAudio']>
  disconnectAllCalls = 0
  stopCalls = 0

  onStateChange(listener: (state: RemoteDesktopPluginState) => void): () => void {
    this.events.on('state', listener)
    return () => this.events.off('state', listener)
  }

  onRunStateChange(listener: (state: NativePluginRunState) => void): () => void {
    this.events.on('runState', listener)
    return () => this.events.off('runState', listener)
  }

  async ensureStarted(): Promise<RemoteDesktopPluginState> {
    this.runState = { state: 'running' }
    this.events.emit('runState', this.runState)
    return structuredClone(this.state)
  }

  async probe(): Promise<RemoteDesktopPluginState> {
    return structuredClone(this.state)
  }

  async requestPermission(
    permission: 'screenRecording' | 'accessibility',
  ): Promise<RemoteDesktopPluginState> {
    this.state = {
      ...this.state,
      permissions: { ...this.state.permissions, [permission]: true },
    }
    this.events.emit('state', structuredClone(this.state))
    return structuredClone(this.state)
  }

  async openViewerStreams(params: {
    viewerId: string
    peerDeviceId: string
    peerDeviceName: string
    via: 'direct' | 'relay' | 'local'
  }): Promise<RemoteDesktopPluginViewerStreams> {
    const controlListeners = new Set<(msg: RemoteDesktopPluginToHostControl) => void>()
    const videoListeners = new Set<(bytes: Uint8Array) => void>()
    const closeListeners = new Set<(err?: PortError) => void>()
    const sentControls: RemoteDesktopHostToPluginControl[] = []

    const handle: MockViewerHandle = {
      sentControls,
      closeCalls: 0,
      sendControl: async (msg) => {
        sentControls.push(msg)
      },
      onControl: (listener) => {
        controlListeners.add(listener)
        return () => controlListeners.delete(listener)
      },
      onVideoBytes: (listener) => {
        videoListeners.add(listener)
        return () => videoListeners.delete(listener)
      },
      onClose: (listener) => {
        closeListeners.add(listener)
        return () => closeListeners.delete(listener)
      },
      close: async () => {
        handle.closeCalls++
      },
      emitControl: (msg) => {
        for (const l of controlListeners) l(msg)
      },
      emitVideo: (bytes) => {
        for (const l of videoListeners) l(bytes)
      },
      emitClose: () => {
        for (const l of closeListeners) l()
      },
    }

    this.viewerHandles.set(params.viewerId, handle)
    return handle
  }

  async disconnectAll(): Promise<void> {
    this.disconnectAllCalls++
  }

  async stop(): Promise<void> {
    this.stopCalls++
    this.runState = { state: 'off' }
    this.events.emit('runState', this.runState)
  }
}

function createMemoryPortPair(): {
  client: PortChannel
  host: PortChannel
  clientEvents: RemoteDesktopEvent[]
  rpc: (method: string, params?: unknown) => Promise<unknown>
} {
  let hostOnMsg: ((data: unknown) => void) | null = null
  let hostOnClose: (() => void) | null = null
  let clientOnMsg: ((data: unknown) => void) | null = null
  let clientOnClose: (() => void) | null = null
  let closed = false

  const host: PortChannel = {
    send: (msg) => {
      if (!closed) clientOnMsg?.(msg)
    },
    onMessage: (listener) => {
      hostOnMsg = listener
    },
    onClose: (listener) => {
      hostOnClose = listener
    },
    close: () => {
      if (closed) return
      closed = true
      hostOnClose?.()
      clientOnClose?.()
    },
  }

  const client: PortChannel = {
    send: (msg) => {
      if (!closed) hostOnMsg?.(msg)
    },
    onMessage: (listener) => {
      clientOnMsg = listener
    },
    onClose: (listener) => {
      clientOnClose = listener
    },
    close: () => {
      if (closed) return
      closed = true
      clientOnClose?.()
      hostOnClose?.()
    },
  }

  const clientEvents: RemoteDesktopEvent[] = []
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>()
  let nextId = 1

  client.onMessage((raw) => {
    const msg = raw as Record<string, unknown>
    if (msg.type === 'event') {
      clientEvents.push(msg.event as RemoteDesktopEvent)
    } else if (msg.type === 'response' && typeof msg.id === 'number') {
      pending.get(msg.id)?.resolve(msg.result)
      pending.delete(msg.id)
    } else if (msg.type === 'error' && typeof msg.id === 'number') {
      const err = msg.error as PortError
      pending.get(msg.id)?.reject(new PortRequestError(err))
      pending.delete(msg.id)
    }
  })

  const rpc = (method: string, params?: unknown): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const id = nextId++
      pending.set(id, { resolve, reject })
      client.send({ type: 'request', id, method, params })
    })

  return { client, host, clientEvents, rpc }
}

/** The modifier maps sent to the plugin after a viewer started. */
const modifierMaps = (viewer: MockViewerHandle): boolean[] =>
  viewer.sentControls.flatMap((msg) =>
    msg.type === 'session.setModifierMap' ? [msg.mapPrimaryModifier] : [],
  )

describe('Computer window input gate', () => {
  function setupInput() {
    const bridge = new MockPluginBridge()
    const state: { accessibility: boolean; locked: boolean | null; recording: boolean } = {
      accessibility: true,
      locked: false,
      recording: true,
    }
    const revoke = vi.fn()
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }),
      program: '/fake/bin',
      hasAccessibility: () => state.accessibility,
      hasScreenRecording: () => state.recording,
      revokeComputerLive: revoke,
      isScreenLocked: async () => state.locked,
      bridge,
    })
    function watch() {
      const { client, host } = createMemoryPortPair()
      service.connectComputerLiveGate(host)
      return createComputerLiveGate(client)
    }
    return { service, state, watch, revoke, bridge }
  }

  it('keeps late viewing checks valid on release but rejects stale input grants', async () => {
    const messages: unknown[] = []
    let receive!: (value: unknown) => void
    const gate = createComputerLiveGate({
      send: (value) => messages.push(value),
      onMessage: (handler) => {
        receive = handler
      },
      onClose: vi.fn(),
      close: vi.fn(),
    })
    const pending = gate.check('inspect')
    const claim = gate.check('claim')
    gate.release()
    expect(messages).toHaveLength(3)
    receive({ type: 'checked', id: 1, reason: null })
    receive({ type: 'checked', id: 2, reason: null })
    expect(await pending).toBeNull()
    expect(await claim).toBe('not_controller')
    gate.close()
  })

  it('holds control for one window port and checks permission again before input', async () => {
    const { service, state, watch } = setupInput()
    const first = watch()
    const second = watch()
    expect(await first.check('inspect')).toBeNull()
    state.recording = false
    expect(await first.check('inspect')).toBe('screen_recording')
    state.recording = true
    expect(await first.check('verify')).toBe('not_controller')
    expect(await second.check('claim')).toBeNull()
    expect(await first.check('claim')).toBe('control_busy')
    second.release()
    expect(await first.check('claim')).toBeNull()
    expect(await first.check('verify')).toBeNull()
    state.accessibility = false
    expect(await first.check('verify')).toBe('accessibility')
    state.accessibility = true
    expect(await first.check('verify')).toBe('not_controller')
    expect(await second.check('claim')).toBeNull()
    second.close()
    expect(await first.check('claim')).toBeNull()
    state.locked = true
    expect(await first.check('verify')).toBe('locked')
    state.locked = false
    expect(await first.check('claim')).toBeNull()
    await service.disconnectAll('host_disconnected')
    expect(await first.check('claim')).not.toBeNull()
    await service.dispose()
  })

  it('treats unknown or failing screen-lock queries as locked and revokes input on lock', async () => {
    const { service, state, watch, revoke } = setupInput()
    const gate = watch()
    expect(await gate.check('claim')).toBeNull()
    state.locked = null
    expect(await service.computerLiveUnavailable()).toBe('locked')
    expect(await gate.check('verify')).toBe('locked')
    expect(await gate.check('claim')).toBe('locked')
    state.locked = false
    expect(await gate.check('claim')).toBeNull()
    service.onScreenLockChanged(true)
    expect(revoke).toHaveBeenCalledWith('locked')
    await service.dispose()

    const failing = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }),
      program: '/fake/bin',
      isScreenLocked: async () => {
        throw new Error('ioreg failed')
      },
      bridge: new MockPluginBridge(),
    })
    expect(await failing.computerLiveUnavailable()).toBe('locked')
    await failing.dispose()
  })

  it('cannot steal control in either direction across desktop and window streams', async () => {
    const { service, watch, revoke } = setupInput()
    const gate = watch()
    const desktop = createMemoryPortPair()
    service.connectRemotePort(
      { deviceId: 'a'.repeat(32), deviceName: 'Other', via: 'direct' },
      desktop.host,
    )
    expect(await gate.check('claim')).toBeNull()
    const { viewerId, mode } = (await desktop.rpc('remoteDesktop.open', {
      mode: 'control',
      takeOver: true,
    })) as { viewerId: string; mode: string }
    expect(mode).toBe('view')
    await expect(
      desktop.rpc('remoteDesktop.setMode', { viewerId, mode: 'control' }),
    ).resolves.toMatchObject({ mode: 'view' })
    await expect(desktop.rpc('remoteDesktop.takeOver', { viewerId })).rejects.toMatchObject({
      code: 'busy',
      data: { errorReason: 'window_viewer_busy', reason: 'rd_window_busy' },
    })
    expect(await gate.check('verify')).toBeNull()
    await service.demoteActiveControllerToReadOnly()
    expect(revoke).toHaveBeenCalledWith('not_controller')
    expect(await gate.check('verify')).toBe('not_controller')
    await expect(desktop.rpc('remoteDesktop.takeOver', { viewerId })).resolves.toMatchObject({
      mode: 'control',
    })
    const next = watch()
    expect(await next.check('claim')).toBe('control_busy')
    await desktop.rpc('remoteDesktop.close', { viewerId })
    expect(await next.check('claim')).toBeNull()
    next.close()
    await service.dispose()
  })

  it('revokes an active window when the plugin stops with no desktop viewer', async () => {
    const { service, watch, bridge, revoke } = setupInput()
    const gate = watch()
    expect(await gate.check('claim')).toBeNull()
    await bridge.stop()
    expect(revoke).toHaveBeenCalledWith('remote_disabled')
    expect(await gate.check('verify')).toBe('not_controller')
    await service.dispose()
  })

  it('fails closed on malformed replies, port loss, stale checks or timeout', async () => {
    vi.useFakeTimers()
    try {
      for (const response of ['unknown', 'closed', 'late', 'timeout']) {
        const { host, client } = createMemoryPortPair()
        const gate = createComputerLiveGate(client)
        const pending = gate.check('claim')
        if (response === 'unknown') host.send({ type: 'checked', id: 1, reason: 'unknown' })
        if (response === 'closed') host.close()
        if (response === 'late') {
          gate.release()
          host.send({ type: 'checked', id: 1, reason: null })
        }
        if (response === 'timeout') await vi.advanceTimersByTimeAsync(5000)
        expect(await pending).not.toBeNull()
        gate.close()
      }
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('what the owner did to a viewer whose line broke', () => {
  const PHONE = '1'.repeat(32)
  const OTHER = '2'.repeat(32)
  type Opened = {
    viewerId: string
    mode: string
    end(): void
    input(event: RemoteDesktopInputEvent): unknown
  }

  function setupOwner(settings: RemoteDesktopSettings = DEFAULT_REMOTE_DESKTOP_SETTINGS) {
    const bridge = new MockPluginBridge()
    const lockScreen = vi.fn(async () => true)
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => ({
        ...settings,
        enabled: true,
        autoLockOnDisconnect: true,
      }),
      program: '/fake/bin',
      lockScreen,
      bridge,
    })
    const rpc = async (params: RemoteDesktopOpenParams = {}, deviceId = PHONE): Promise<Opened> => {
      const port = createMemoryPortPair()
      service.connectRemotePort({ deviceId, deviceName: 'Viewer', via: 'direct' }, port.host)
      const opened = await port.rpc('remoteDesktop.open', { mode: 'control', ...params })
      const { viewerId } = opened as Opened
      return {
        ...(opened as Opened),
        end: () => port.client.close(),
        input: (event) => port.rpc('remoteDesktop.input', { viewerId, event }),
      }
    }
    let next = 0
    const lane =
      (caller: { via: 'direct' | 'p2p' | 'relay'; rdSessionId?: string }) =>
      async (params: RemoteDesktopOpenParams = {}, deviceId = PHONE): Promise<Opened> => {
        const { client, host } = createMemoryPortPair()
        const viewerId = `rd_lane_${++next}`
        const decoder = new RemoteDesktopControlDecoder()
        const ready = new Promise<Opened>((resolve, reject) => {
          client.onMessage((raw) => {
            const msg = raw as { type: string; ok?: boolean; error?: PortError; data?: Uint8Array }
            if (msg.type === 'lane.ack' && !msg.ok) reject(new PortRequestError(msg.error!))
            if (msg.type !== 'lane.data') return
            const decoded = decoder.push(msg.data!)
            const first = decoded.ok ? (decoded.messages[0] as Opened & { type: string }) : null
            if (first?.type === 'session.ready') {
              resolve({
                viewerId,
                mode: first.mode,
                end: () => client.close(),
                input: (event) => {
                  const data = encodeRemoteDesktopControlMessage({ type: 'input', event })
                  client.send({ type: 'lane.data', data })
                },
              })
            }
          })
        })
        service.connectDataLanePort(
          { deviceId, deviceName: 'Viewer', role: 'owner', ...caller },
          REMOTE_DESKTOP_CONTROL_CHANNEL,
          { viewerId, mode: 'control', ...params },
          host as never,
        )
        return ready
      }
    return { bridge, service, rpc, lane, lockScreen }
  }

  it.each(['rpc', 'lane'])(
    'uses each current host default for an unchosen %s stream',
    async (path) => {
      for (const first of ['native', 'smooth'] as const) {
        const settings = {
          ...DEFAULT_REMOTE_DESKTOP_SETTINGS,
          enabled: true,
          defaultQuality: first,
        }
        const { service, bridge, rpc, lane } = setupOwner(settings)
        onTestFinished(() => service.dispose())
        const open = path === 'rpc' ? rpc : lane({ via: 'direct' })
        const start = async (params: RemoteDesktopOpenParams, expected: string) => {
          const { viewerId, end } = await open({ mode: 'view', ...params })
          if (path === 'lane') {
            const { client, host } = createMemoryPortPair()
            const ack = new Promise<void>((done) => client.onMessage(() => done()))
            service.connectDataLanePort(
              { deviceId: PHONE, deviceName: 'Viewer', role: 'owner', via: 'direct' },
              'rd/video',
              { viewerId, v: 1 },
              host as never,
            )
            await ack
          }
          expect(bridge.viewerHandles.get(viewerId)?.sentControls).toContainEqual(
            expect.objectContaining({ type: 'session.start', quality: expected }),
          )
          end()
        }
        await start({}, first)
        settings.defaultQuality = first === 'smooth' ? 'native' : 'smooth'
        await start({}, settings.defaultQuality)
        await start({ quality: 'auto' }, 'auto')
      }
    },
  )

  it('starts a shared tap only after video, replaces a listener and stops on control loss', async () => {
    const { service, bridge, lane } = setupOwner()
    onTestFinished(() => service.dispose())
    const cancel = vi.fn(async () => {})
    let emit: (chunk: Uint8Array) => void = () => {}
    bridge.openAudio = vi.fn(async () => ({
      cancel,
      consume: vi.fn(),
      onClose: () => () => {},
      onEnd: () => () => {},
      onData: (fn: typeof emit) => {
        emit = fn
        return () => {}
      },
    }))
    const attach = async (viewerId: string, channel = 'rd/audio', v = 1) => {
      const { client, host } = createMemoryPortPair()
      const messages: unknown[] = []
      const ack = new Promise<unknown>((resolve) =>
        client.onMessage((msg) => {
          messages.push(msg)
          resolve(msg)
        }),
      )
      service.connectDataLanePort(
        { deviceId: PHONE, deviceName: 'Viewer', role: 'owner', via: 'direct' },
        channel,
        { viewerId, v },
        host as never,
      )
      return { client, messages, ack: await ack }
    }
    const open = lane({ via: 'direct' })
    const first = await open({ mode: 'view' })
    await attach(first.viewerId, 'rd/video')
    expect((await attach(first.viewerId)).ack).toMatchObject({
      ok: false,
      error: { code: 'audio_unsupported' },
    })
    first.end()
    bridge.state.capabilities = ['audio.capture']
    const a = await open({ mode: 'view' })
    const b = await open({ mode: 'view' })
    expect((await attach(a.viewerId)).ack).toMatchObject({ ok: false })
    expect((await attach(a.viewerId, 'rd/video')).ack).toEqual({ type: 'lane.ack', ok: true })
    await attach(b.viewerId, 'rd/video')
    expect((await attach(a.viewerId, 'rd/audio', 2)).ack).toMatchObject({ ok: false })
    expect(bridge.openAudio).not.toHaveBeenCalled()
    const old = await attach(a.viewerId)
    const second = await attach(b.viewerId)
    const current = await attach(a.viewerId)
    expect(current.ack).toMatchObject({ ok: true })
    expect(old.messages.at(-1)).toMatchObject({ type: 'lane.close' })
    expect(bridge.openAudio).toHaveBeenCalledTimes(1)
    emit(Buffer.from('01000003000000000000000000000000fcfffe', 'hex'))
    expect(current.messages.at(-1)).toMatchObject({ type: 'lane.data' })
    expect(second.messages.at(-1)).toMatchObject({ type: 'lane.data' })
    second.client.close()
    expect(cancel).not.toHaveBeenCalled()
    a.end()
    expect(current.messages.at(-1)).toMatchObject({ type: 'lane.close' })
    expect(cancel).toHaveBeenCalledTimes(1)
    b.end()
  })

  it('only advertises listening when the helper can capture', async () => {
    const { service, bridge, rpc } = setupOwner()
    onTestFinished(() => service.dispose())
    bridge.state.capabilities = ['audio.listen']
    expect(await rpc({ mode: 'view' })).toMatchObject({ capabilities: ['input.literal'] })
    bridge.state.capabilities = ['audio.capture']
    expect(await rpc({ mode: 'view' })).toMatchObject({
      capabilities: ['audio.listen', 'input.literal'],
    })
  })

  it('output mute requires both capabilities in open', async () => {
    const { service, bridge, rpc } = setupOwner()
    onTestFinished(() => service.dispose())
    bridge.state.capabilities = ['audio.mute']
    expect(await rpc({ mode: 'view' })).toMatchObject({ capabilities: ['input.literal'] })
    bridge.state.capabilities = ['audio.capture', 'audio.mute']
    expect(await rpc({ mode: 'view' })).toMatchObject({
      capabilities: ['audio.listen', 'audio.mute', 'input.literal'],
    })
  })

  const refusal = {
    code: 'forbidden',
    data: { reason: 'rd_owner_disconnected', errorReason: 'owner_disconnected' },
  }
  const paths = [
    ['RPC', (t: ReturnType<typeof setupOwner>) => t.rpc],
    ['a direct lane', (t: ReturnType<typeof setupOwner>) => t.lane({ via: 'direct' })],
    ['a P2P lane', (t: ReturnType<typeof setupOwner>) => t.lane({ via: 'p2p' })],
    [
      'a node',
      (t: ReturnType<typeof setupOwner>) => t.lane({ via: 'relay', rdSessionId: 'session' }),
    ],
  ] as const

  it.each(paths)('refuses one they disconnected over %s', async (_path, pick) => {
    const t = setupOwner()
    const open = pick(t)
    const { viewerId } = await open()
    await t.service.disconnectByOwner()
    const opened = t.bridge.viewerHandles.size
    for (const params of [{}, { takeOver: true }, { mode: 'view' as const }]) {
      await expect(open({ ...params, replaces: viewerId })).rejects.toMatchObject(refusal)
    }
    expect(t.bridge.viewerHandles.size).toBe(opened)
    // Opened by hand, it is as before.
    expect(await open()).toMatchObject({ mode: 'control' })
    await t.service.dispose()
  })

  it.each(paths)('only shows one they made read-only over %s', async (_path, pick) => {
    const t = setupOwner()
    const open = pick(t)
    const first = await open()
    await t.service.demoteActiveControllerToReadOnly()
    first.end()
    const second = await open({ replaces: first.viewerId })
    expect(second.mode).toBe('view')
    second.end()
    const third = await open({ replaces: second.viewerId, takeOver: true })
    expect(third.mode).toBe('view')
    third.end()
    expect(await open()).toMatchObject({ mode: 'control' })
    await t.service.dispose()
  })

  it.each(['remoteDesktop.takeOver', 'remoteDesktop.setMode'])(
    'gives control back for good once the user asks with %s',
    async (method) => {
      const { service, rpc } = setupOwner()
      const first = await rpc()
      await service.demoteActiveControllerToReadOnly()
      const second = await rpc({ replaces: first.viewerId })
      await service.handleRequest(
        { kind: 'remote', deviceId: PHONE, deviceName: 'Viewer', via: 'direct', role: 'owner' },
        method,
        { viewerId: second.viewerId, mode: 'control' },
      )
      second.end()
      expect(await rpc({ replaces: second.viewerId })).toMatchObject({ mode: 'control' })
      await service.dispose()
    },
  )

  it('refuses one disconnected from Settings', async () => {
    const { service, rpc } = setupOwner()
    const { viewerId } = await rpc()
    await service.handleRequest(
      { kind: 'local', deviceId: 'local', deviceName: 'Here', via: 'local', role: 'owner' },
      'remoteDesktop.disconnectAll',
      {},
    )
    await expect(rpc({ replaces: viewerId })).rejects.toMatchObject(refusal)
    await service.dispose()
  })

  it('keeps to a decision made while the device is coming back', async () => {
    const { bridge, service, rpc } = setupOwner()
    const { viewerId } = await rpc()
    const open = bridge.openViewerStreams.bind(bridge)
    bridge.openViewerStreams = async (params) => {
      const streams = await open(params)
      await service.disconnectByOwner()
      return streams
    }
    await expect(rpc({ replaces: viewerId })).rejects.toMatchObject(refusal)
    expect([...bridge.viewerHandles.values()].at(-1)!.closeCalls).toBe(1)
    expect(service.getStatus().viewerCount).toBe(0)
    await service.dispose()
  })

  it('counts a device back already while its dead line still holds control', async () => {
    const { service, rpc } = setupOwner()
    const dead = await rpc()
    const back = await rpc({ replaces: dead.viewerId, mode: 'view' })
    await service.demoteActiveControllerToReadOnly()
    dead.end()
    back.end()
    expect(await rpc({ replaces: back.viewerId })).toMatchObject({ mode: 'view' })
    await service.dispose()
  })

  it.each(paths)('hands control over from the dead line over %s', async (_path, pick) => {
    const t = setupOwner()
    const open = pick(t)
    const dead = await open()
    const key: RemoteDesktopInputEvent = {
      kind: 'key',
      action: 'down',
      code: 'ShiftLeft',
      modifiers: [],
    }
    await dead.input(key)
    const sent = t.bridge.viewerHandles.get(dead.viewerId)!.sentControls
    await vi.waitFor(() => expect(sent).toContainEqual({ type: 'input', event: key }))
    const back = await open({ replaces: dead.viewerId })
    expect(back.mode).toBe('control')
    expect(t.service.getStatus()).toMatchObject({
      viewerCount: 2,
      activeController: { viewerId: back.viewerId },
    })
    expect(sent).toContainEqual({ type: 'input', event: { ...key, action: 'up' } })
    expect(sent).toContainEqual({ type: 'session.setMode', mode: 'view' })
    // The dead line closing late takes nothing from the new one.
    dead.end()
    expect(t.service.getStatus().activeController?.viewerId).toBe(back.viewerId)
    await t.service.dispose()
  })

  it('hands control over again to a device that never heard the new id', async () => {
    const { service, rpc } = setupOwner()
    const dead = await rpc()
    await rpc({ replaces: dead.viewerId })
    expect(await rpc({ replaces: dead.viewerId })).toMatchObject({ mode: 'control' })
    await service.dispose()
  })

  describe.each(['read-only', 'disconnect'] as const)('with %s pressed', (press) => {
    it.each(['before', 'while opening', 'while handing over', 'after'] as const)(
      '%s the new viewer opens',
      async (when) => {
        const { bridge, service, rpc } = setupOwner()
        const pressed = (): Promise<void> =>
          press === 'read-only'
            ? service.demoteActiveControllerToReadOnly()
            : service.disconnectByOwner()
        const dead = await rpc()
        if (when === 'before') await pressed()
        if (when === 'while opening') {
          const open = bridge.openViewerStreams.bind(bridge)
          bridge.openViewerStreams = async (params) => {
            bridge.openViewerStreams = open
            const streams = await open(params)
            await pressed()
            return streams
          }
        }
        let handingOver: Promise<void> | undefined
        if (when === 'while handing over') {
          const handle = bridge.viewerHandles.get(dead.viewerId)!
          const send = handle.sendControl
          handle.sendControl = async (msg) => {
            await send(msg)
            if (msg.type === 'session.setMode') handingOver ??= pressed()
          }
        }
        const back = rpc({ replaces: dead.viewerId })
        if (press === 'disconnect' && when !== 'after') {
          await expect(back).rejects.toMatchObject(refusal)
        } else {
          expect((await back).mode).toBe(when === 'after' ? 'control' : 'view')
        }
        if (when === 'while handing over') expect(handingOver).toBeDefined()
        await handingOver
        if (when === 'after') await pressed()
        expect(service.getStatus().activeController).toBeNull()

        const last = await back.then(
          (opened) => opened,
          () => dead,
        )
        last.end()
        const again = rpc({ replaces: last.viewerId })
        if (press === 'disconnect') await expect(again).rejects.toMatchObject(refusal)
        else expect(await again).toMatchObject({ mode: 'view' })
        await service.dispose()
      },
    )
  })

  /** Opens over a data lane whose line the test cuts before the computer accepts it. */
  function openAndBreak(
    t: ReturnType<typeof setupOwner>,
    viewerId: string,
    params: RemoteDesktopOpenParams,
  ): { cut: () => void; ended: Promise<void> } {
    const { client, host } = createMemoryPortPair()
    t.service.connectDataLanePort(
      { deviceId: PHONE, deviceName: 'Viewer', via: 'direct', role: 'owner' },
      REMOTE_DESKTOP_CONTROL_CHANNEL,
      { viewerId, mode: 'control', ...params },
      host as never,
    )
    const ended = vi.waitFor(() => expect(t.bridge.viewerHandles.get(viewerId)?.closeCalls).toBe(1))
    return { cut: () => client.close(), ended }
  }

  it.each(['replaces', 'takeOver'] as const)(
    'locks the screen when the line breaks while %s hands control over',
    async (how) => {
      const t = setupOwner()
      const dead = await t.lane({ via: 'direct' })()
      const handle = t.bridge.viewerHandles.get(dead.viewerId)!
      const send = handle.sendControl
      let cut = (): void => {}
      handle.sendControl = async (msg) => {
        await send(msg)
        if (msg.type === 'session.setMode') cut()
      }
      const back = openAndBreak(
        t,
        'rd_broken',
        how === 'replaces' ? { replaces: dead.viewerId } : { takeOver: true },
      )
      cut = back.cut
      await back.ended
      await vi.waitFor(() => expect(t.lockScreen).toHaveBeenCalledTimes(1))
      // The dead line no longer has control, so its own end does not lock again.
      dead.end()
      await vi.waitFor(() => expect(handle.closeCalls).toBe(1))
      await t.service.dispose()
      expect(t.lockScreen).toHaveBeenCalledTimes(1)
    },
  )

  it('does not lock the screen when nothing was handed over yet', async () => {
    const t = setupOwner()
    const dead = await t.lane({ via: 'direct' })()
    const open = t.bridge.openViewerStreams.bind(t.bridge)
    let cut = (): void => {}
    t.bridge.openViewerStreams = async (params) => {
      const streams = await open(params)
      cut()
      return streams
    }
    const back = openAndBreak(t, 'rd_broken', { replaces: dead.viewerId })
    cut = back.cut
    await back.ended
    expect(t.service.getStatus().activeController?.viewerId).toBe(dead.viewerId)
    expect(t.lockScreen).not.toHaveBeenCalled()
    await t.service.dispose()
  })

  it('keeps the decision when a viewer asks for control while being disconnected', async () => {
    const t = setupOwner()
    const open = t.lane({ via: 'direct' })
    const first = await open()
    const handle = t.bridge.viewerHandles.get(first.viewerId)!
    let closed = (): void => {}
    handle.close = () =>
      new Promise<void>((resolve) => {
        closed = resolve
      })
    const { client, host } = createMemoryPortPair()
    const second = 'rd_second'
    t.service.connectDataLanePort(
      { deviceId: OTHER, deviceName: 'Other', via: 'direct', role: 'owner' },
      REMOTE_DESKTOP_CONTROL_CHANNEL,
      { viewerId: second, mode: 'view' },
      host as never,
    )
    await vi.waitFor(() => expect(t.service.getStatus().viewerCount).toBe(2))
    await new Promise((resolve) => setTimeout(resolve, 0))

    const done = t.service.disconnectByOwner()
    for (const msg of [
      { type: 'session.takeOver' } as const,
      { type: 'session.setMode', mode: 'control' } as const,
    ]) {
      client.send({ type: 'lane.data', data: encodeRemoteDesktopControlMessage(msg) })
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
    closed()
    await done

    expect(t.service.getStatus().activeController).toBeNull()
    await expect(open({ replaces: second }, OTHER)).rejects.toMatchObject(refusal)
    expect(await open({}, OTHER)).toMatchObject({ mode: 'control' })
    await t.service.dispose()
  })

  describe.each(paths)('with others watching over %s', (_path, pick) => {
    it.each([
      ['naming the old viewer', true, false],
      ['naming none', false, false],
      ['whose streams break with it', true, true],
    ])('refuses one still opening when they disconnect, %s', async (_name, names, breaks) => {
      const t = setupOwner()
      const open = pick(t)
      const first = await open()
      await t.rpc({ mode: 'view' }, OTHER)
      // This computer has noticed the broken line, so there is no viewer left to record.
      first.end()
      await vi.waitFor(() => expect(t.service.getStatus().viewerCount).toBe(1))
      const openStreams = t.bridge.openViewerStreams.bind(t.bridge)
      t.bridge.openViewerStreams = async (params) => {
        t.bridge.openViewerStreams = openStreams
        const streams = await openStreams(params)
        await t.service.disconnectByOwner()
        if (breaks) throw new Error('streams closed')
        return streams
      }
      await expect(open(names ? { replaces: first.viewerId } : {})).rejects.toMatchObject(refusal)
      expect(t.service.getStatus()).toMatchObject({ viewerCount: 0, activeController: null })
      // Only what was opening then: a later request is as before.
      expect(await open()).toMatchObject({ mode: 'control' })
      await t.service.dispose()
    })
  })

  it('refuses one naming no viewer when they disconnect as it takes control', async () => {
    const { bridge, service, rpc } = setupOwner()
    const first = await rpc()
    const handle = bridge.viewerHandles.get(first.viewerId)!
    const send = handle.sendControl
    let pressed: Promise<void> | undefined
    handle.sendControl = async (msg) => {
      await send(msg)
      if (msg.type === 'session.setMode') pressed ??= service.disconnectByOwner()
    }
    await expect(rpc({ takeOver: true })).rejects.toMatchObject(refusal)
    expect(pressed).toBeDefined()
    await pressed
    await service.dispose()
  })

  it('leaves control with another device', async () => {
    const { service, rpc } = setupOwner()
    const mine = await rpc()
    const theirs = await rpc({ takeOver: true }, OTHER)
    expect(await rpc({ replaces: mine.viewerId })).toMatchObject({ mode: 'view' })
    // Nor does naming their viewer take it from them.
    expect(await rpc({ replaces: theirs.viewerId })).toMatchObject({ mode: 'view' })
    expect(service.getStatus().activeController?.viewerId).toBe(theirs.viewerId)
    await service.dispose()
  })

  it('leaves control with another viewer of the same device', async () => {
    const { service, rpc } = setupOwner()
    const first = await rpc()
    const second = await rpc({ takeOver: true })
    expect(await rpc({ replaces: first.viewerId })).toMatchObject({ mode: 'view' })
    expect(await rpc()).toMatchObject({ mode: 'view' })
    expect(service.getStatus().activeController?.viewerId).toBe(second.viewerId)
    await service.dispose()
  })

  it('refuses a device that never heard the id of the viewer they disconnected', async () => {
    const { service, rpc } = setupOwner()
    const first = await rpc()
    first.end()
    await rpc({ replaces: first.viewerId })
    await service.disconnectByOwner()
    await expect(rpc({ replaces: first.viewerId })).rejects.toMatchObject(refusal)
    await service.dispose()
  })

  it('leaves control to a viewer that lost its line or closed by itself', async () => {
    const { service, rpc, lane } = setupOwner()
    for (const open of [rpc, lane({ via: 'direct' })]) {
      const first = await open()
      first.end()
      const second = await open({ replaces: first.viewerId })
      expect(second.mode).toBe('control')
      await service.handleRequest(
        { kind: 'remote', deviceId: PHONE, deviceName: 'Viewer', via: 'direct', role: 'owner' },
        'remoteDesktop.close',
        { viewerId: second.viewerId },
      )
      const third = await open({ replaces: second.viewerId })
      expect(third.mode).toBe('control')
      // Ended by the helper, not by anyone here.
      await service.disconnectAll('plugin_stopped')
      const fourth = await open({ replaces: third.viewerId })
      expect(fourth.mode).toBe('control')
      fourth.end()
    }
    await service.dispose()
  })

  it('tells another device nothing about a viewer it names', async () => {
    const { service, rpc } = setupOwner()
    const { viewerId } = await rpc()
    await service.disconnectByOwner()
    const named = await rpc({ replaces: viewerId }, OTHER)
    named.end()
    const unnamed = await rpc({}, OTHER)
    const answer = (opened: Opened): string =>
      JSON.stringify(opened).replaceAll(opened.viewerId, 'id')
    expect(answer(named)).toBe(answer(unnamed))
    expect(named.mode).toBe('control')
    unnamed.end()
    // Nor does naming it change what the owner decided about it.
    await rpc({ replaces: viewerId }, OTHER)
    await service.demoteActiveControllerToReadOnly()
    await expect(rpc({ replaces: viewerId })).rejects.toMatchObject(refusal)
    await service.dispose()
  })

  it('forgets the oldest decisions first', async () => {
    const { service, rpc } = setupOwner()
    const ids: string[] = []
    for (let i = 0; i <= 128; i++) {
      ids.push((await rpc()).viewerId)
      await service.disconnectByOwner()
    }
    await expect(rpc({ replaces: ids[1]! })).rejects.toMatchObject(refusal)
    expect(await rpc({ replaces: ids[0]! })).toMatchObject({ mode: 'control' })
    await service.dispose()
  })
})

describe('Remote Desktop security gate, mutex, backpressure & Stream Bus integration', () => {
  it('authorizes a live window without starting desktop capture and revokes it without desktop viewers', async () => {
    const bridge = new MockPluginBridge()
    const settings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const revoke = vi.fn()
    let locked = false
    let enabled = true
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/fake/bin',
      isScreenLocked: async () => locked,
      getComputerUseEnabled: () => enabled,
      revokeComputerLive: revoke,
      bridge,
    })
    expect(await service.computerLiveUnavailable()).toBeNull()
    expect(bridge.runState.state).toBe('off')
    expect(bridge.viewerHandles.size).toBe(0)
    locked = true
    expect(await service.computerLiveUnavailable()).toBe('locked')
    locked = false
    enabled = false
    service.onComputerUseSettingsChanged({ ...DEFAULT_SETTINGS.computerUse, enabled })
    expect(await service.computerLiveUnavailable()).toBe('disabled')
    expect(revoke).toHaveBeenLastCalledWith('disabled')
    enabled = true
    await service.disconnectAll('host_disconnected')
    expect(revoke).toHaveBeenLastCalledWith('idle')
    const missingProgram = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: null,
      bridge: new MockPluginBridge(),
    })
    expect(await missingProgram.computerLiveUnavailable()).toBe('remote_disabled')
    await missingProgram.dispose()
    settings.enabled = false
    service.onSettingsChanged(settings)
    expect(await service.computerLiveUnavailable()).toBe('remote_disabled')
    expect(revoke).toHaveBeenLastCalledWith('remote_disabled')
    await service.dispose()
  })

  it('forbids remote devices from flipping remoteDesktop.enabled from false to true, while allowing disable & quality updates', () => {
    const disabledSettings = structuredClone(DEFAULT_SETTINGS)
    expect(disabledSettings.remoteDesktop.enabled).toBe(false)

    let caught: unknown
    try {
      assertRemoteSettingsPatchAllowed(disabledSettings, { remoteDesktop: { enabled: true } })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(PortRequestError)
    expect((caught as PortRequestError).code).toBe('forbidden')

    // Quality updates and disabling remain allowed remotely.
    expect(() =>
      assertRemoteSettingsPatchAllowed(disabledSettings, {
        remoteDesktop: { defaultQuality: 'crisp' },
      }),
    ).not.toThrow()

    const enabledSettings = structuredClone(DEFAULT_SETTINGS)
    enabledSettings.remoteDesktop.enabled = true
    expect(() =>
      assertRemoteSettingsPatchAllowed(enabledSettings, { remoteDesktop: { enabled: false } }),
    ).not.toThrow()
    expect(() =>
      assertRemoteSettingsPatchAllowed(enabledSettings, { remoteDesktop: { enabled: true } }),
    ).not.toThrow()
  })

  it('rejects isolated Bot callers and remote calls to local-only setup methods with forbidden', async () => {
    const bridge = new MockPluginBridge()
    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/fake/bin',
      bridge,
    })

    const botCaller: RemoteDesktopCaller = {
      kind: 'remote',
      deviceId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      deviceName: 'External Bot',
      via: 'relay',
      role: 'bot',
    }
    await expect(
      service.handleRequest(botCaller, 'remoteDesktop.status', {}),
    ).rejects.toMatchObject({
      code: 'forbidden',
      data: { errorReason: 'bot_forbidden', reason: 'rd_bot_forbidden' },
    })
    await expect(service.handleRequest(botCaller, 'remoteDesktop.open', {})).rejects.toMatchObject({
      code: 'forbidden',
      data: { errorReason: 'bot_forbidden', reason: 'rd_bot_forbidden' },
    })

    const ownerCaller: RemoteDesktopCaller = {
      kind: 'remote',
      deviceId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      deviceName: 'iPhone 17 Pro',
      via: 'relay',
      role: 'owner',
    }
    for (const localMethod of [
      'remoteDesktop.probePermissions',
      'remoteDesktop.requestPermission',
      'remoteDesktop.disconnectAll',
    ]) {
      await expect(service.handleRequest(ownerCaller, localMethod, {})).rejects.toMatchObject({
        code: 'forbidden',
      })
    }

    await service.dispose()
  })

  it('attaches structured errorReason codes for host availability and permission failures', async () => {
    const localCaller: RemoteDesktopCaller = {
      kind: 'local',
      deviceId: 'local',
      deviceName: 'This computer',
      via: 'local',
    }
    let enabled = false
    const bridge = new MockPluginBridge()
    bridge.state = {
      ...bridge.state,
      permissions: { screenRecording: false, accessibility: false },
    }
    const service = new RemoteDesktopHostService({
      supported: false,
      platform: 'darwin',
      getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled }),
      program: null,
      bridge,
    })

    await expect(
      service.handleRequest(localCaller, 'remoteDesktop.requestPermission', {
        permission: 'screenRecording',
      }),
    ).rejects.toMatchObject({
      code: 'unsupported',
      data: { errorReason: 'host_unsupported', reason: 'rd_host_unsupported' },
    })
    await expect(
      service.handleRequest(localCaller, 'remoteDesktop.open', {}),
    ).rejects.toMatchObject({
      code: 'unavailable',
      data: { errorReason: 'host_unsupported', reason: 'rd_host_unsupported' },
    })
    await service.dispose()

    const noProgramService = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled }),
      program: null,
      bridge,
    })

    await expect(
      noProgramService.handleRequest(localCaller, 'remoteDesktop.requestPermission', {
        permission: 'screenRecording',
      }),
    ).rejects.toMatchObject({
      code: 'unavailable',
      data: { errorReason: 'plugin_not_installed', reason: 'rd_not_installed' },
    })
    await expect(
      noProgramService.handleRequest(localCaller, 'remoteDesktop.open', {}),
    ).rejects.toMatchObject({
      code: 'unavailable',
      data: { errorReason: 'plugin_not_installed', reason: 'rd_not_installed' },
    })
    await noProgramService.dispose()

    const supportedService = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled }),
      program: '/fake/bin',
      bridge,
    })

    await expect(
      supportedService.handleRequest(localCaller, 'remoteDesktop.open', {}),
    ).rejects.toMatchObject({
      code: 'forbidden',
      data: { errorReason: 'host_disabled', reason: 'rd_disabled' },
    })

    enabled = true
    await expect(
      supportedService.handleRequest(localCaller, 'remoteDesktop.open', {}),
    ).rejects.toMatchObject({
      code: 'forbidden',
      data: { errorReason: 'permissions_missing', reason: 'rd_permissions_missing' },
    })

    await expect(
      supportedService.handleRequest(localCaller, 'remoteDesktop.takeOver', {
        viewerId: 'missing-viewer',
      }),
    ).rejects.toMatchObject({
      code: 'not_found',
      data: { errorReason: 'viewer_not_active', reason: 'rd_viewer_not_active' },
    })

    await supportedService.dispose()
  })

  it('enforces single-controller mutex, atomic takeOver, strict view-mode input dropping, and Computer Use handoff', async () => {
    const bridge = new MockPluginBridge()
    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const indicators: (RemoteDesktopIndicatorState | null)[] = []
    let currentHold: ComputerHold | null = {
      sessionId: 'sess-cu-1',
      agentId: 'codex',
      agentName: 'Codex',
      app: 'Safari',
      appPath: null,
      control: 'agent',
      act: null,
      window: null,
    }
    const pausedSessions: string[] = []
    const onPointerInput = vi.fn()

    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/fake/bin',
      getComputerHold: () => currentHold,
      pauseComputerUse: (sessionId) => {
        pausedSessions.push(sessionId)
        if (currentHold && currentHold.sessionId === sessionId) {
          currentHold = { ...currentHold, control: 'you' }
        }
      },
      onIndicatorChange: (ind) => indicators.push(ind),
      onPointerInput,
      bridge,
    })

    const p1 = createMemoryPortPair()
    const p2 = createMemoryPortPair()
    service.connectRemotePort(
      { deviceId: '11111111111111111111111111111111', deviceName: 'MacBook Air', via: 'direct' },
      p1.host,
    )
    service.connectRemotePort(
      { deviceId: '22222222222222222222222222222222', deviceName: 'iPad Pro', via: 'relay' },
      p2.host,
    )

    // Computer Use agent operator exposed in status before opening (including cross-host provenance when set).
    currentHold = {
      ...currentHold!,
      sourceHostName: 'Office Mac',
      sourceSessionId: 'remote-sess-1',
    }
    const statusBefore = (await p1.rpc('remoteDesktop.status', {})) as {
      agentOperator: {
        sessionId: string
        agentName: string
        sourceHostName?: string
        sourceSessionId?: string
      } | null
    }
    expect(statusBefore.agentOperator).toEqual({
      sessionId: 'sess-cu-1',
      agentName: 'Codex',
      sourceHostName: 'Office Mac',
      sourceSessionId: 'remote-sess-1',
    })

    // Viewer 1 opens -> gets control, pauses Computer Use, and updates top indicator pill.
    const open1 = (await p1.rpc('remoteDesktop.open', { mode: 'control' })) as {
      viewerId: string
      mode: string
      activeController: { deviceName: string } | null
    }
    expect(open1.mode).toBe('control')
    expect(open1.activeController?.deviceName).toBe('MacBook Air')
    expect(pausedSessions).toEqual(['sess-cu-1'])
    expect(indicators.at(-1)).toEqual({
      mode: 'control',
      deviceId: '11111111111111111111111111111111',
      deviceName: 'MacBook Air',
      viewerCount: 1,
    })

    // Viewer 2 opens with mode 'control' without takeOver -> automatically opens in 'view'.
    const open2 = (await p2.rpc('remoteDesktop.open', { mode: 'control' })) as {
      viewerId: string
      mode: string
      activeController: { viewerId: string; deviceName: string } | null
    }
    expect(open2.mode).toBe('view')
    expect(open2.activeController?.viewerId).toBe(open1.viewerId)

    const h1 = bridge.viewerHandles.get(open1.viewerId)!
    const h2 = bridge.viewerHandles.get(open2.viewerId)!

    // Input from read-only Viewer 2 is STRICTLY DROPPED.
    await p2.rpc('remoteDesktop.input', {
      viewerId: open2.viewerId,
      event: { kind: 'mouseMove', x: 0.4, y: 0.6 },
    })
    expect(h2.sentControls.filter((m) => m.type === 'input')).toHaveLength(0)
    expect(onPointerInput).not.toHaveBeenCalled()

    // Input from controlling Viewer 1 is forwarded.
    await p1.rpc('remoteDesktop.input', {
      viewerId: open1.viewerId,
      event: { kind: 'mouseMove', x: 0.25, y: 0.75 },
    })
    expect(h1.sentControls.filter((m) => m.type === 'input')).toHaveLength(1)
    expect(onPointerInput.mock.calls).toEqual([[{ kind: 'mouseMove', x: 0.25, y: 0.75 }, true]])

    // Viewer 2 calls takeOver -> atomic promotion + demotion of Viewer 1 + modeChanged events.
    const takeOver = (await p2.rpc('remoteDesktop.takeOver', { viewerId: open2.viewerId })) as {
      mode: string
      activeController: { viewerId: string; deviceName: string }
    }
    expect(takeOver.mode).toBe('control')
    expect(takeOver.activeController.viewerId).toBe(open2.viewerId)
    expect(indicators.at(-1)).toEqual({
      mode: 'control',
      deviceId: '22222222222222222222222222222222',
      deviceName: 'iPad Pro',
      viewerCount: 2,
    })

    expect(
      p1.clientEvents.some(
        (e) =>
          e.type === 'remoteDesktop.modeChanged' &&
          e.viewerId === open1.viewerId &&
          e.mode === 'view',
      ),
    ).toBe(true)
    expect(
      p2.clientEvents.some(
        (e) =>
          e.type === 'remoteDesktop.modeChanged' &&
          e.viewerId === open2.viewerId &&
          e.mode === 'control',
      ),
    ).toBe(true)

    // Now Viewer 1's input is dropped while Viewer 2's input is forwarded!
    await p1.rpc('remoteDesktop.input', {
      viewerId: open1.viewerId,
      event: { kind: 'key', code: 'KeyA', action: 'press' },
    })
    expect(h1.sentControls.filter((m) => m.type === 'input')).toHaveLength(1)

    await p2.rpc('remoteDesktop.input', {
      viewerId: open2.viewerId,
      event: { kind: 'key', code: 'KeyB', action: 'press' },
    })
    expect(h2.sentControls.filter((m) => m.type === 'input')).toHaveLength(1)
    // Keys say nothing of the pointer.
    expect(onPointerInput).toHaveBeenCalledTimes(1)

    // Host top indicator "Read-only" button demotes Viewer 2 to view-only.
    await service.demoteActiveControllerToReadOnly()
    expect(indicators.at(-1)?.mode).toBe('view')

    await service.dispose()
    expect(indicators.at(-1)).toBeNull()
  })

  it('keeps the modifier map a viewer asked for when settings change, and updates the others', async () => {
    const bridge = new MockPluginBridge()
    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/fake/bin',
      bridge,
    })
    const open = async (deviceId: string, params: RemoteDesktopOpenParams) => {
      const port = createMemoryPortPair()
      service.connectRemotePort({ deviceId, deviceName: 'Viewer', via: 'direct' }, port.host)
      const { viewerId } = (await port.rpc('remoteDesktop.open', params)) as { viewerId: string }
      return bridge.viewerHandles.get(viewerId)!
    }
    const phone = await open('1'.repeat(32), { mode: 'control', mapPrimaryModifier: false })
    const computer = await open('2'.repeat(32), { mode: 'view' })

    // A change to any setting reaches every viewer.
    service.onSettingsChanged({ ...settings, autoLockOnDisconnect: false })
    expect(modifierMaps(phone)).toEqual([])
    expect(modifierMaps(computer)).toEqual([])

    service.onSettingsChanged({ ...settings, smartModifierMap: false })
    service.onSettingsChanged({ ...settings, smartModifierMap: true })
    expect(modifierMaps(phone)).toEqual([])
    expect(modifierMaps(computer)).toEqual([false, true])
    await service.dispose()
  })

  it('never drops encoded delta frames mid-stream on RPC, forwards rich video.ack metrics, and recovers cleanly on runaway backlog', async () => {
    const bridge = new MockPluginBridge()
    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/fake/bin',
      bridge,
    })

    const p = createMemoryPortPair()
    service.connectRemotePort(
      { deviceId: '33333333333333333333333333333333', deviceName: 'Safari Web', via: 'direct' },
      p.host,
    )

    const opened = (await p.rpc('remoteDesktop.open', { mode: 'view', localCursor: true })) as {
      viewerId: string
    }
    const handle = bridge.viewerHandles.get(opened.viewerId)!
    expect(handle.sentControls[0]).toMatchObject({ type: 'session.start', localCursor: true })

    const sendPacket = (kind: 'config' | 'key' | 'delta', seq: number): void => {
      handle.emitVideo(
        encodeRemoteDesktopVideoFrame({
          kind,
          displayIndex: 0,
          cursorIncluded: false,
          hardwareEncoded: true,
          seq,
          timestampUs: seq * 16_667,
          width: 1280,
          height: 720,
          payload: new Uint8Array([seq & 0xff]),
        }),
      )
    }

    // Normal in-flight burst: ALL encoded P-frames MUST be delivered intact (no destructive drops, no IDR storm).
    sendPacket('config', 0)
    sendPacket('key', 1)
    sendPacket('delta', 2)
    sendPacket('delta', 3)
    sendPacket('delta', 4)
    sendPacket('delta', 5)

    const deliveredFrames = () =>
      p.clientEvents.filter(
        (e): e is Extract<RemoteDesktopEvent, { type: 'remoteDesktop.frame' }> =>
          e.type === 'remoteDesktop.frame',
      )

    expect(deliveredFrames().map((f) => [f.kind, f.seq])).toEqual([
      ['config', 0],
      ['key', 1],
      ['delta', 2],
      ['delta', 3],
      ['delta', 4],
      ['delta', 5],
    ])
    expect(handle.sentControls.filter((m) => m.type === 'video.requestKeyframe')).toHaveLength(0)

    // Ack forwards recvAtUs, bytes, and decodeMs cleanly without spuriously requesting a keyframe.
    await p.rpc('remoteDesktop.ack', {
      viewerId: opened.viewerId,
      seq: 5,
      recvAtUs: 123_456,
      bytes: 18_432,
      decodeMs: 3.1,
    })
    expect(handle.sentControls).toContainEqual({
      type: 'video.ack',
      seq: 5,
      recvAtUs: 123_456,
      bytes: 18_432,
      decodeMs: 3.1,
    })
    expect(handle.sentControls.filter((m) => m.type === 'video.requestKeyframe')).toHaveLength(0)

    // Extreme runaway safety net: once unacked exceeds ceiling, drop deltas cleanly to next IDR once.
    const startSeq = 10
    for (let i = 0; i <= REMOTE_DESKTOP_RUNAWAY_IN_FLIGHT_FRAMES + 2; i++) {
      sendPacket('delta', startSeq + i)
    }
    expect(handle.sentControls.filter((m) => m.type === 'video.requestKeyframe')).toHaveLength(1)
    const countBeforeKey = deliveredFrames().length
    // Subsequent deltas while waiting for IDR are skipped cleanly without spamming IDR requests.
    sendPacket('delta', 200)
    expect(deliveredFrames().length).toBe(countBeforeKey)
    expect(handle.sentControls.filter((m) => m.type === 'video.requestKeyframe')).toHaveLength(1)
    // Next IDR replays config if needed and resumes streaming cleanly.
    sendPacket('key', 201)
    expect(deliveredFrames().at(-1)).toMatchObject({ kind: 'key', seq: 201 })

    await service.dispose()
  })

  it('replays cached avcC config and forwards video.requestKeyframe on remoteDesktop.requestKeyframe, enforcing viewer ownership', async () => {
    const bridge = new MockPluginBridge()
    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/fake/bin',
      bridge,
    })

    const ownerPort = createMemoryPortPair()
    const otherPort = createMemoryPortPair()
    service.connectRemotePort(
      { deviceId: '11111111111111111111111111111111', deviceName: 'Owner Mac', via: 'direct' },
      ownerPort.host,
    )
    service.connectRemotePort(
      { deviceId: '22222222222222222222222222222222', deviceName: 'Other Device', via: 'direct' },
      otherPort.host,
    )

    const opened = (await ownerPort.rpc('remoteDesktop.open', { mode: 'control' })) as {
      viewerId: string
    }
    const handle = bridge.viewerHandles.get(opened.viewerId)!

    const emitPkt = (kind: 'config' | 'key' | 'delta', seq: number, payload: number[]): void => {
      handle.emitVideo(
        encodeRemoteDesktopVideoFrame({
          kind,
          displayIndex: 0,
          cursorIncluded: true,
          hardwareEncoded: true,
          seq,
          timestampUs: seq * 16_667,
          width: 1920,
          height: 1080,
          payload: new Uint8Array(payload),
        }),
      )
    }

    const frames = () =>
      ownerPort.clientEvents.filter(
        (e): e is Extract<RemoteDesktopEvent, { type: 'remoteDesktop.frame' }> =>
          e.type === 'remoteDesktop.frame',
      )

    // Initial config + 2 in-flight frames fill the RPC window without any ack yet.
    emitPkt('config', 1, [0x01, 0x64, 0x00, 0x28, 0xff])
    emitPkt('key', 2, [0x65, 0x01])
    emitPkt('delta', 3, [0x41, 0x02])
    expect(frames().map((f) => [f.kind, f.seq])).toEqual([
      ['config', 1],
      ['key', 2],
      ['delta', 3],
    ])

    // A different remote device must be rejected with forbidden.
    await expect(
      otherPort.rpc('remoteDesktop.requestKeyframe', { viewerId: opened.viewerId }),
    ).rejects.toMatchObject({ code: 'forbidden' })

    // Owner requests a fresh keyframe: host clears stale in-flight gating and forwards
    // video.requestKeyframe without eagerly duplicating config before the plugin responds.
    await expect(
      ownerPort.rpc('remoteDesktop.requestKeyframe', { viewerId: opened.viewerId }),
    ).resolves.toEqual({ ok: true })
    expect(handle.sentControls).toContainEqual({ type: 'video.requestKeyframe' })
    expect(frames().map((f) => [f.kind, f.seq])).toEqual([
      ['config', 1],
      ['key', 2],
      ['delta', 3],
    ])

    // When the plugin emits only a recovery keyframe (no config), host replays cached config once
    // right before the keyframe.
    emitPkt('key', 30, [0x65, 0x30])
    expect(frames().map((f) => [f.kind, f.seq])).toEqual([
      ['config', 1],
      ['key', 2],
      ['delta', 3],
      ['config', 1],
      ['key', 30],
    ])

    // When the plugin emits fresh config + keyframe after requestKeyframe, config is sent once.
    await ownerPort.rpc('remoteDesktop.requestKeyframe', { viewerId: opened.viewerId })
    emitPkt('config', 39, [0x01, 0x64, 0x00, 0x29, 0xff])
    emitPkt('key', 40, [0x65, 0x40])
    expect(frames().map((f) => [f.kind, f.seq])).toEqual([
      ['config', 1],
      ['key', 2],
      ['delta', 3],
      ['config', 1],
      ['key', 30],
      ['config', 39],
      ['key', 40],
    ])

    // Without an ack since config(39), a subsequent unacked keyframe auto-replays cached config.
    await ownerPort.rpc('remoteDesktop.ack', { viewerId: opened.viewerId, seq: 30 })
    emitPkt('key', 60, [0x65, 0x60])
    expect(frames().map((f) => [f.kind, f.seq])).toEqual([
      ['config', 1],
      ['key', 2],
      ['delta', 3],
      ['config', 1],
      ['key', 30],
      ['config', 39],
      ['key', 40],
      ['config', 39],
      ['key', 60],
    ])

    // Once the viewer acks >= config.seq, subsequent keyframes do not replay config redundantly.
    await ownerPort.rpc('remoteDesktop.ack', { viewerId: opened.viewerId, seq: 60 })
    emitPkt('key', 90, [0x65, 0x90])
    expect(frames().map((f) => [f.kind, f.seq])).toEqual([
      ['config', 1],
      ['key', 2],
      ['delta', 3],
      ['config', 1],
      ['key', 30],
      ['config', 39],
      ['key', 40],
      ['config', 39],
      ['key', 60],
      ['key', 90],
    ])

    // The config crossed before display confirmation and was discarded. Even an ack for
    // an earlier packet arriving after the request cannot cancel this recovery.
    emitPkt('config', 91, [0x01, 0x64, 0x00, 0x29, 0xff])
    await ownerPort.rpc('remoteDesktop.requestKeyframe', { viewerId: opened.viewerId })
    emitPkt('key', 92, [0x65, 0x92])
    const lastPackets = () => frames().slice(-3)
    expect(lastPackets().map((f) => [f.kind, f.seq])).toEqual([
      ['config', 91],
      ['config', 91],
      ['key', 92],
    ])
    await ownerPort.rpc('remoteDesktop.requestKeyframe', { viewerId: opened.viewerId })
    await ownerPort.rpc('remoteDesktop.ack', { viewerId: opened.viewerId, seq: 92 })
    emitPkt('key', 93, [0x65, 0x93])
    expect(lastPackets().map((f) => [f.kind, f.seq])).toEqual([
      ['key', 92],
      ['config', 91],
      ['key', 93],
    ])

    await service.dispose()
  })

  it('delivers the remoteDesktop.open response before dispatching session.start to the plugin', async () => {
    const order: string[] = []
    const bridge = new MockPluginBridge()
    const origOpenStreams = bridge.openViewerStreams.bind(bridge)
    bridge.openViewerStreams = async (params) => {
      const handle = (await origOpenStreams(params)) as MockViewerHandle
      const origSendControl = handle.sendControl
      handle.sendControl = async (msg) => {
        if (msg.type === 'session.start') {
          order.push('plugin:session.start')
          handle.emitVideo(
            encodeRemoteDesktopVideoFrame({
              kind: 'config',
              displayIndex: 0,
              cursorIncluded: true,
              hardwareEncoded: true,
              seq: 1,
              timestampUs: 1_000,
              width: 1920,
              height: 1080,
              payload: new Uint8Array([0x01, 0x64, 0x00, 0x28]),
            }),
          )
        }
        return origSendControl(msg)
      }
      return handle
    }

    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/fake/bin',
      bridge,
    })

    const p = createMemoryPortPair()
    const origSend = p.host.send.bind(p.host)
    p.host.send = (raw) => {
      const msg = raw as { type?: string; event?: { type?: string } }
      if (msg.type === 'response') order.push('port:open-response')
      if (msg.type === 'event' && msg.event?.type === 'remoteDesktop.frame') {
        order.push('port:frame-config')
      }
      origSend(raw)
    }

    service.connectRemotePort(
      { deviceId: '88888888888888888888888888888888', deviceName: 'MacBook', via: 'direct' },
      p.host,
    )

    const opened = (await p.rpc('remoteDesktop.open', { mode: 'control' })) as { viewerId: string }
    expect(opened.viewerId).toBeTruthy()
    expect(order).toEqual(['port:open-response', 'plugin:session.start', 'port:frame-config'])

    await service.dispose()
  })

  it('triggers OS screen lock on remote controller disconnect only when autoLockOnDisconnect is enabled', async () => {
    const bridge = new MockPluginBridge()
    const settings: RemoteDesktopSettings = {
      ...DEFAULT_REMOTE_DESKTOP_SETTINGS,
      enabled: true,
      autoLockOnDisconnect: true,
    }
    const lockScreen = vi.fn(async () => true)
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/fake/bin',
      lockScreen,
      bridge,
    })

    const p = createMemoryPortPair()
    service.connectRemotePort(
      { deviceId: '44444444444444444444444444444444', deviceName: 'iPhone', via: 'relay' },
      p.host,
    )

    const opened = (await p.rpc('remoteDesktop.open', { mode: 'control' })) as { viewerId: string }
    await p.rpc('remoteDesktop.close', { viewerId: opened.viewerId })
    expect(lockScreen).toHaveBeenCalledTimes(1)
    expect(bridge.disconnectAllCalls).toBeGreaterThanOrEqual(1)

    // View-only disconnect does NOT lock the screen.
    const viewOnly = (await p.rpc('remoteDesktop.open', { mode: 'view' })) as { viewerId: string }
    await p.rpc('remoteDesktop.close', { viewerId: viewOnly.viewerId })
    expect(lockScreen).toHaveBeenCalledTimes(1)

    await service.dispose()
  })

  async function socketHost(capabilities: string[] = [], holdAudio = false) {
    const socketDir = await makeTempDir()
    let socketPathFromHandshake = ''
    let pluginSocket: net.Socket | null = null
    const controls = new Map<string, number>()
    const taps: number[] = []
    const mute: boolean[] = []
    let verifyingLoopback = false
    let crash = () => {}
    let report: (state: string) => void = () => {}
    const cancelled: number[] = []
    const videos = new Map<string, number>()
    const keys: [number, string, string][] = []
    const send = (
      type: PluginStreamFrameType,
      streamId: number,
      payload: Uint8Array = new Uint8Array(),
    ) => pluginSocket!.write(encodeBusFrame({ type, streamId, payload }))

    const videoPacket = (seq: number) =>
      encodeRemoteDesktopVideoFrame({
        kind: 'key',
        displayIndex: 0,
        cursorIncluded: false,
        hardwareEncoded: true,
        seq,
        timestampUs: 99_999,
        width: 1920,
        height: 1080,
        payload: new Uint8Array([0, 0, 0, 4, 0x65, 0x88, 0x80, 0x01]),
      })

    // Mock native plugin process speaking real stdio JSON + real PluginStreamBus v1 socket frames.
    const spawnProcess = async (): Promise<ManagedNativeProcess> => {
      const stdoutListeners: ((chunk: Uint8Array) => void)[] = []
      const exitListeners: ((code: number | null, signal: string | null) => void)[] = []
      const busDecoder = new PluginStreamFrameDecoder()
      const decoders = new Map<number, RemoteDesktopControlDecoder>()

      const emitStdout = (obj: unknown): void => {
        const bytes = Buffer.from(`${JSON.stringify(obj)}\n`, 'utf8')
        for (const l of stdoutListeners) l(bytes)
      }

      return {
        write: (line: string) => {
          const msg = JSON.parse(line.trim()) as Record<string, unknown>
          if (msg.type === 'rd.audio.mute') {
            mute.push(msg.on as boolean)
            report(msg.on && !verifyingLoopback ? 'on' : 'off')
          }
          if (msg.type === 'kettu.handshake') {
            crash = () => {
              pluginSocket?.destroy()
              for (const listener of exitListeners) listener(1, null)
            }
            report = (state) => emitStdout({ type: 'rd.audio.mute.state', state })
            expect(msg.protocolVersion).toBe(REMOTE_DESKTOP_IPC_PROTOCOL_VERSION)
            const sb = msg.streamBus as {
              socketPath: string
              tokenHex: string
              protocolVersion: number
            }
            expect(sb.protocolVersion).toBe(1)
            socketPathFromHandshake = sb.socketPath
            const sock = net.createConnection(sb.socketPath, () => {
              sock.write(Buffer.from(sb.tokenHex, 'hex'))
              emitStdout({
                type: 'rd.ready',
                version: '1.0.0',
                platform: 'darwin',
                hardwareEncoder: true,
                permissions: { screenRecording: true, accessibility: true },
                displays: TEST_DISPLAYS,
                capabilities,
              })
            })
            pluginSocket = sock
            sock.on('data', (chunk: Buffer) => {
              const decoded = busDecoder.push(chunk)
              if (!decoded.ok) return
              for (const frame of decoded.frames) {
                if (frame.type === PluginStreamFrameType.OPEN) {
                  const open = decodeOpenPayload(frame.payload)
                  if (open?.channel === 'rd/audio' && open.meta?.v === 1) {
                    taps.push(frame.streamId)
                    if (holdAudio) continue
                  }
                  sock.write(
                    encodeBusFrame({
                      type: PluginStreamFrameType.ACK,
                      streamId: frame.streamId,
                      payload: encodeAckPayload({ ok: true, initWindow: 262_144 }),
                    }),
                  )
                  const viewerId = String(open?.meta?.viewerId)
                  if (open?.channel === REMOTE_DESKTOP_VIDEO_CHANNEL) {
                    videos.set(viewerId, frame.streamId)
                  } else if (open?.channel === REMOTE_DESKTOP_CONTROL_CHANNEL) {
                    controls.set(viewerId, frame.streamId)
                    decoders.set(frame.streamId, new RemoteDesktopControlDecoder())
                  }
                } else if (frame.type === PluginStreamFrameType.CANCEL) {
                  cancelled.push(frame.streamId)
                } else if (frame.type === PluginStreamFrameType.DATA) {
                  const result = decoders.get(frame.streamId)?.push(frame.payload)
                  for (const raw of result?.ok ? result.messages : []) {
                    const msg = raw as RemoteDesktopHostToPluginControl
                    if (msg.type === 'input' && msg.event.kind === 'key') {
                      keys.push([frame.streamId, msg.event.code, msg.event.action])
                    }
                  }
                } else if (frame.type === PluginStreamFrameType.END) {
                  for (const [viewerId, control] of controls) {
                    if (control === frame.streamId) {
                      send(PluginStreamFrameType.END, videos.get(viewerId)!)
                    }
                  }
                }
              }
            })
          } else if (msg.type === 'quit') {
            pluginSocket?.destroy()
            for (const l of exitListeners) l(0, null)
          }
        },
        onStdout: (listener) => stdoutListeners.push(listener),
        onStderr: () => {},
        onExit: (listener) => exitListeners.push(listener),
        kill: () => {
          pluginSocket?.destroy()
          for (const l of exitListeners) l(null, 'SIGKILL')
        },
      }
    }

    const realBridge = new LocalRemoteDesktopPluginBridge({
      platform: 'darwin',
      socketDir,
      spawnProcess,
    })

    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/mock/bin',
      bridge: realBridge,
    })

    onTestFinished(async () => {
      await service.dispose()
      await realBridge.dispose()
    })
    const open = async (deviceId: string) => {
      const port = createMemoryPortPair()
      service.connectRemotePort(
        { deviceId, deviceName: 'Desktop Client', via: 'direct' },
        port.host,
      )
      const { viewerId } = (await port.rpc('remoteDesktop.open', { mode: 'control' })) as {
        viewerId: string
      }
      return {
        ...port,
        viewerId,
        control: controls.get(viewerId)!,
        video: videos.get(viewerId)!,
        socketPathFromHandshake,
      }
    }
    const connect = async (viewerId: string, channel: string, mode = 'view', replaces?: string) => {
      const { client, host } = createMemoryPortPair()
      const messages: unknown[] = []
      const ack = new Promise<unknown>((resolve) =>
        client.onMessage((msg) => {
          messages.push(msg)
          resolve(msg)
        }),
      )
      service.connectDataLanePort(
        { deviceId: '6'.repeat(32), deviceName: 'Reader', via: 'direct', role: 'owner' },
        channel,
        { viewerId, mode, v: 1, replaces },
        host as never,
      )
      expect(await ack).toMatchObject({ ok: true })
      return { client, messages }
    }
    return {
      service,
      open,
      send,
      videoPacket,
      keys,
      taps,
      videos,
      cancelled,
      connect,
      mute,
      verifyLoopback: () => {
        verifyingLoopback = true
      },
      report: (s: string) => report(s),
      crash: () => crash(),
    }
  }

  async function muteHost(capabilities = ['audio.capture', 'audio.mute'], hold = false) {
    const h = await socketHost(capabilities, hold)
    const viewer = async (id: string, mode = 'control', replaces?: string) => {
      const control = await h.connect(id, 'rd/control', mode, replaces)
      await h.connect(id, 'rd/video')
      const messages = () =>
        control.messages.flatMap((msg) => {
          const item = msg as { type: string; data: Uint8Array }
          if (item.type !== 'lane.data') return []
          const decoded = new RemoteDesktopControlDecoder().push(item.data)
          return decoded.ok ? (decoded.messages as { type: string; state?: string }[]) : []
        })
      return {
        ready: messages().find((m) => m.type === 'session.ready'),
        states: () => messages().filter((m) => m.type === 'audio.mute.state'),
        request: (on: unknown) =>
          control.client.send({
            type: 'lane.data',
            data: encodeRemoteDesktopControlMessage({ type: 'audio.mute', on }),
          }),
        listen: () => h.connect(id, 'rd/audio'),
        close: () => control.client.close(),
      }
    }
    return { ...h, viewer }
  }

  it('output mute requires listening and control and broadcasts local takeover', async () => {
    const h = await muteHost()
    const owner = await h.viewer('speaker')
    const reader = await h.viewer('reader', 'view')
    expect(owner.ready).toMatchObject({
      capabilities: ['audio.listen', 'audio.mute', 'input.literal', 'session.controlFrom'],
    })
    owner.request(true)
    expect(owner.states().at(-1)).toMatchObject({ denied: true, requested: false })
    await reader.listen()
    reader.request(true)
    expect(reader.states().at(-1)).toMatchObject({ denied: true, requested: false })
    await owner.listen()
    owner.request('true')
    expect(h.mute).toEqual([])
    owner.request(true)
    await vi.waitFor(() => expect(h.mute).toEqual([true]))
    expect(owner.states().at(-1)).toMatchObject({ state: 'on', requested: true })
    expect(reader.states().at(-1)).toMatchObject({ state: 'on', requested: false })
    h.report('unknown')
    expect(owner.states().at(-1)).toMatchObject({ state: 'on' })
    h.report('local')
    expect(reader.states().at(-1)).toMatchObject({ state: 'local', requested: false })
    expect(owner.states().at(-1)).toMatchObject({ state: 'local', requested: false })
    owner.request(false)
    expect(h.mute).toEqual([true])
    owner.request(true)
    expect(h.mute).toEqual([true, true])
    h.report('unsupported')
    expect(owner.states().at(-1)).toMatchObject({ state: 'unsupported', requested: false })
  })

  it.each(['listen', 'demote', 'close', 'off'])(
    'output mute ends on %s while another viewer listens',
    async (end) => {
      const h = await muteHost()
      const owner = await h.viewer('speaker')
      const other = await h.viewer('reader', 'view')
      const sound = await owner.listen()
      await other.listen()
      owner.request(true)
      await vi.waitFor(() => expect(h.mute).toEqual([true]))
      if (end === 'listen') sound.client.close()
      if (end === 'demote') await h.service.demoteActiveControllerToReadOnly()
      if (end === 'close') owner.close()
      if (end === 'off') owner.request(false)
      await vi.waitFor(() => expect(h.mute).toEqual([true, false]))
      expect(other.states().at(-1)).toMatchObject({ state: 'off', requested: false })
    },
  )

  it.each(['on', 'unsupported', 'off', 'demote', 'close', 'listen'])(
    'output mute stays requested through quiet loopback trials until %s',
    async (end) => {
      const h = await muteHost()
      h.verifyLoopback()
      const owner = await h.viewer('speaker')
      const reader = await h.viewer('reader', 'view')
      const audio = await owner.listen()
      await reader.listen()
      owner.request(true)
      await vi.waitFor(() => expect(h.mute).toEqual([true]))
      h.report('off')
      expect(owner.states().every((msg) => msg.state === 'off')).toBe(true)
      expect(owner.states().at(-1)).toMatchObject({ state: 'off', requested: true })
      expect(reader.states().at(-1)).toMatchObject({ state: 'off', requested: false })
      if (end === 'on' || end === 'unsupported') {
        h.report(end)
        expect(owner.states().at(-1)).toMatchObject({ state: end, requested: end === 'on' })
        expect(reader.states().at(-1)).toMatchObject({ state: end, requested: false })
        expect(h.mute).toEqual([true])
        return
      }
      if (end === 'off') owner.request(false)
      if (end === 'demote') await h.service.demoteActiveControllerToReadOnly()
      if (end === 'close') owner.close()
      if (end === 'listen') audio.client.close()
      await vi.waitFor(() => expect(h.mute).toEqual([true, false]))
      expect(reader.states().at(-1)).toMatchObject({ state: 'off', requested: false })
    },
  )

  it('output mute waits for the tap and cancels a pending request on demotion', async () => {
    const h = await muteHost(undefined, true)
    const owner = await h.viewer('pending')
    await owner.listen()
    owner.request(true)
    await vi.waitFor(() => expect(h.taps.length).toBe(1))
    expect(h.mute).toEqual([])
    await h.service.demoteActiveControllerToReadOnly()
    h.send(
      PluginStreamFrameType.ACK,
      h.taps[0]!,
      encodeAckPayload({ ok: true, initWindow: 262144 }),
    )
    expect(owner.states().at(-1)).toMatchObject({ requested: false })
    expect(h.mute).toEqual([])
  })

  it('output mute is not advertised or sent to an older helper', async () => {
    const h = await muteHost(['audio.capture'])
    const owner = await h.viewer('old')
    expect(owner.ready).toMatchObject({
      capabilities: ['audio.listen', 'input.literal', 'session.controlFrom'],
    })
    await owner.listen()
    owner.request(true)
    expect(owner.states().at(-1)).toMatchObject({ state: 'unsupported', requested: false })
    expect(h.mute).toEqual([])
  })

  it.each(['exit', 'disconnectAll'])(
    'output mute reopens once for the same controller listening after helper restart (%s)',
    async (reason) => {
      const h = await muteHost()
      const other = await h.viewer('reader', 'view')
      await other.listen()
      const owner = await h.viewer('before')
      await owner.listen()
      owner.request(true)
      await vi.waitFor(() => expect(h.mute).toEqual([true]))
      if (reason === 'exit') h.crash()
      else await h.service.disconnectAll('plugin_stopped')
      const next = await h.viewer('after', 'control', 'before')
      expect(h.mute.filter(Boolean)).toHaveLength(1)
      await next.listen()
      await vi.waitFor(() => expect(h.mute.filter(Boolean)).toHaveLength(2))
      expect(next.states().at(-1)).toMatchObject({ state: 'on', requested: true })
    },
  )

  it('output mute never follows a normal replacement or a withdrawn request', async () => {
    for (const action of ['disconnect', 'cancel', 'local']) {
      const h = await muteHost()
      const owner = await h.viewer('before')
      await owner.listen()
      owner.request(true)
      await vi.waitFor(() => expect(h.mute).toEqual([true]))
      if (action === 'disconnect') owner.close()
      else {
        if (action === 'cancel') owner.request(false)
        else h.report('local')
        h.crash()
      }
      const next = await h.viewer('after', 'control', 'before')
      await next.listen()
      await vi.waitFor(() => expect(h.taps).toHaveLength(2))
      expect(h.mute.filter(Boolean)).toHaveLength(1)
      expect(next.states().at(-1)).toMatchObject({ requested: false })
    }
  })

  it('output mute cannot resume later if a returning viewer did not listen', async () => {
    const h = await muteHost()
    const owner = await h.viewer('before')
    await owner.listen()
    owner.request(true)
    await vi.waitFor(() => expect(h.mute).toEqual([true]))
    h.crash()
    const abandoned = await h.viewer('abandoned', 'control', 'before')
    abandoned.close()
    const next = await h.viewer('after', 'control', 'before')
    await next.listen()
    expect(next.states().at(-1)).toMatchObject({ requested: false })
  })

  it('cancels a pending native audio open before its ack without retiring the next listener', async () => {
    const { connect, send, taps, cancelled, videos, videoPacket } = await socketHost(
      ['audio.capture'],
      true,
    )
    const first = await connect('a', 'rd/control')
    await connect('a', 'rd/video')
    await connect('b', 'rd/control')
    const video = await connect('b', 'rd/video')
    await connect('a', 'rd/audio')
    await vi.waitFor(() => expect(taps).toHaveLength(1))
    const old = taps[0]!
    const shared = await connect('b', 'rd/audio')
    first.client.close()
    expect(cancelled).not.toContain(old)
    shared.client.close()
    await vi.waitFor(() => expect(cancelled.filter((id) => id === old)).toEqual([old]))
    const fresh = await connect('b', 'rd/audio')
    await vi.waitFor(() => expect(taps).toHaveLength(2))
    for (const id of [taps[1]!, old])
      send(PluginStreamFrameType.ACK, id, encodeAckPayload({ ok: true, initWindow: 262144 }))
    const wire = Buffer.from('01000003000000000000000000000000fcfffe', 'hex')
    send(PluginStreamFrameType.DATA, old, Uint8Array.of(255, 255))
    send(PluginStreamFrameType.DATA, taps[1]!, wire)
    send(PluginStreamFrameType.DATA, videos.get('b')!, videoPacket(1))
    await vi.waitFor(() => expect(video.messages.at(-1)).toMatchObject({ type: 'lane.data' }))
    expect(fresh.messages.slice(1)).toEqual([{ type: 'lane.data', data: Uint8Array.from(wire) }])
    expect(cancelled.filter((id) => taps.includes(id))).toEqual([old])
  })

  it.each([PluginStreamFrameType.END, PluginStreamFrameType.CANCEL])(
    'preserves normal capture completion (%i) on the local bus',
    async (type) => {
      const { connect, taps, send } = await socketHost(['audio.capture'])
      await connect('reader', 'rd/control')
      await connect('reader', 'rd/video')
      const sound = await connect('reader', 'rd/audio')
      await vi.waitFor(() => expect(taps).toHaveLength(1))
      send(type, taps[0]!)
      await vi.waitFor(() => expect(sound.messages.at(-1)).toEqual({ type: 'lane.close' }))
      await connect('reader', 'rd/audio')
      await vi.waitFor(() => expect(taps).toHaveLength(2))
    },
  )

  it('passes split audio and a denial through a real local socket without closing video', async () => {
    const { connect, send, taps } = await socketHost(['audio.capture'])
    const { messages: control } = await connect('audio_1', 'rd/control')
    const { messages: video } = await connect('audio_1', 'rd/video')
    expect(taps).toHaveLength(0)
    const { messages: sound } = await connect('audio_1', 'rd/audio')
    await vi.waitFor(() => expect(taps).toHaveLength(1))
    const wire = Buffer.from('01000003000000000000000000000000fcfffe', 'hex')
    send(PluginStreamFrameType.DATA, taps[0]!, wire.subarray(0, 5))
    send(PluginStreamFrameType.DATA, taps[0]!, wire.subarray(5))
    await vi.waitFor(() =>
      expect(sound[1]).toEqual({ type: 'lane.data', data: Uint8Array.from(wire) }),
    )
    send(
      PluginStreamFrameType.CANCEL,
      taps[0]!,
      encodeErrorPayload({ code: 'audio_denied', message: 'Denied' }),
    )
    await vi.waitFor(() =>
      expect(sound.at(-1)).toMatchObject({ type: 'lane.close', error: { code: 'audio_denied' } }),
    )
    expect(video).toHaveLength(1)
    expect(control.at(-1)).toMatchObject({ type: 'lane.data' })
  })

  it.each(['video', 'control'] as const)(
    'drops only the timed-out controller when the helper ends %s first',
    async (first) => {
      const { service, open, send, videoPacket } = await socketHost()
      const a = await open('1'.repeat(32))
      const b = await open('2'.repeat(32))
      expect(service.getStatus()).toMatchObject({
        viewerCount: 2,
        activeController: { viewerId: a.viewerId },
      })

      const frames = () => b.clientEvents.filter((e) => e.type === 'remoteDesktop.frame')
      // A control timeout ends both streams. One END can wait behind an unfinished write.
      send(PluginStreamFrameType.END, a[first])
      send(PluginStreamFrameType.DATA, b.video, videoPacket(1))
      await vi.waitFor(() => expect(frames()).toHaveLength(1))
      expect(service.getStatus()).toMatchObject({ viewerCount: 1, activeController: null })

      await expect(
        b.rpc('remoteDesktop.setMode', { viewerId: b.viewerId, mode: 'control' }),
      ).resolves.toMatchObject({ mode: 'control' })
      send(PluginStreamFrameType.END, first === 'video' ? a.control : a.video)
      await expect(
        a.rpc('remoteDesktop.releaseAll', { viewerId: a.viewerId }),
      ).rejects.toMatchObject({ code: 'not_found' })
      send(PluginStreamFrameType.DATA, b.video, videoPacket(2))
      await vi.waitFor(() => expect(frames()).toHaveLength(2))
      expect(a.clientEvents.filter((e) => e.type === 'remoteDesktop.closed')).toEqual([
        { type: 'remoteDesktop.closed', viewerId: a.viewerId, reason: 'plugin_stopped' },
      ])
      a.client.close()
      expect(service.getStatus()).toMatchObject({
        viewerCount: 1,
        activeController: { viewerId: b.viewerId },
      })
    },
  )

  it.each(['END', 'CANCEL'] as const)(
    'keeps the new key held on a late %s after takeover',
    async (signal) => {
      const { service, open, send, keys, videoPacket } = await socketHost()
      const a = await open('1'.repeat(32))
      const b = await open('2'.repeat(32))
      const event = { kind: 'key', code: 'ShiftLeft', action: 'down', modifiers: ['shift'] }
      await a.rpc('remoteDesktop.input', { viewerId: a.viewerId, event })
      await b.rpc('remoteDesktop.takeOver', { viewerId: b.viewerId })
      await b.rpc('remoteDesktop.input', { viewerId: b.viewerId, event })
      await vi.waitFor(() =>
        expect(keys).toEqual([
          [a.control, 'ShiftLeft', 'down'],
          [a.control, 'ShiftLeft', 'up'],
          [b.control, 'ShiftLeft', 'down'],
        ]),
      )

      send(PluginStreamFrameType[signal], a.control)
      send(PluginStreamFrameType[signal], a.video)
      send(PluginStreamFrameType.DATA, b.video, videoPacket(1))
      await vi.waitFor(() =>
        expect(b.clientEvents.some((e) => e.type === 'remoteDesktop.frame')).toBe(true),
      )
      expect(service.getStatus()).toMatchObject({
        viewerCount: 1,
        activeController: { viewerId: b.viewerId },
      })
      expect(keys).toHaveLength(3)
      await b.rpc('remoteDesktop.close', { viewerId: b.viewerId })
      expect(keys.slice(3)).toEqual([[b.control, 'ShiftLeft', 'up']])
    },
  )

  it('bridges a mock Tier 3 plugin over a real 0600 PluginStreamBus socket to DataLaneRouter with raw 24-byte video packets (zero base64)', async () => {
    const { service, open, send, videoPacket } = await socketHost()
    const rawVideoPacket = videoPacket(7)
    const router = new DataLaneRouter()
    const offLane = service.registerDataLane(router)

    const deviceId = '55555555555555555555555555555555'
    const p = await open(deviceId)

    // Verify the local Unix Domain Socket has strict 0600 permissions.
    if (process.platform !== 'win32') {
      const sockStat = await stat(p.socketPathFromHandshake)
      expect(sockStat.mode & 0o777).toBe(0o600)
    }

    // Attach Data Lane rd/video stream for this viewer and capture raw binary bytes.
    const receivedRaw: Uint8Array[] = []
    let accepted = false
    const device: PairedDevice = {
      id: deviceId,
      publicKey: '',
      name: 'Desktop Client',
      kind: 'desktop',
      platform: 'darwin',
      model: '',
      addedAt: 0,
      lastConnectedAt: Date.now(),
      account: null,
    }
    const target: LaneTarget = {
      kind: 'plugin',
      pluginId: REMOTE_DESKTOP_ID,
      channel: REMOTE_DESKTOP_VIDEO_CHANNEL,
    }

    await router.dispatch({
      streamId: 1,
      device,
      via: 'direct',
      target,
      initWindow: 1_048_576,
      meta: { viewerId: p.viewerId },
      accept: () => {
        accepted = true
        const sinkStream: MuxStream = {
          id: 1,
          target,
          sendCredit: 1_048_576,
          receiveWindow: 1_048_576,
          localEnded: false,
          remoteEnded: false,
          closed: false,
          done: Promise.resolve(),
          write: async (data) => {
            receivedRaw.push(new Uint8Array(data))
          },
          end: async () => {},
          cancel: async () => {},
          onData: () => () => {},
          onEnd: () => () => {},
          onClose: () => () => {},
          consume: () => {},
          grantCredit: () => {},
        }
        return sinkStream
      },
      reject: (err) => {
        throw new Error(`Unexpected lane rejection: ${JSON.stringify(err)}`)
      },
    })

    expect(accepted).toBe(true)
    expect(p.video).toBeGreaterThan(0)
    expect(router.hasPlugin(REMOTE_DESKTOP_ID, REMOTE_DESKTOP_CONTROL_CHANNEL)).toBe(true)
    expect(router.hasPlugin(REMOTE_DESKTOP_ID, REMOTE_DESKTOP_VIDEO_CHANNEL)).toBe(true)

    // Mock plugin writes a raw 24-byte-header video frame into the local Stream Bus socket.
    send(PluginStreamFrameType.DATA, p.video, rawVideoPacket)

    // Wait briefly for socket -> PluginStreamBus -> RemoteDesktopHostService -> DataLane MuxStream.
    const deadline = Date.now() + 10_000
    while (receivedRaw.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10))
    }

    expect(receivedRaw.length).toBeGreaterThan(0)
    const combined = Buffer.concat(receivedRaw.map((c) => Buffer.from(c)))
    expect(Array.from(combined)).toEqual(Array.from(rawVideoPacket))

    // RPC port must NOT have received base64 frames while Data Lane video is attached.
    expect(p.clientEvents.filter((e) => e.type === 'remoteDesktop.frame')).toHaveLength(0)

    offLane()
  })

  it.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ])('negotiates cursor images for viewer %s and capture support %s', async (viewer, support) => {
    const bridge = new MockPluginBridge()
    bridge.state.capabilities = support ? ['cursor.image'] : []
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'win32',
      program: '/mock/bin',
      bridge,
      getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }),
    })
    const port = createMemoryPortPair()
    service.connectLocalPort(port.host)
    const { viewerId, capabilities } = (await port.rpc('remoteDesktop.open', {
      mode: 'control',
      ...(viewer ? { cursorImages: true } : {}),
    })) as { viewerId: string; capabilities: string[] }
    const handle = bridge.viewerHandles.get(viewerId)!
    const enabled = viewer && support
    expect(capabilities).toEqual(bridge.state.capabilities)
    expect(handle.sentControls[0]).toHaveProperty('type', 'session.start')
    expect('cursorImages' in handle.sentControls[0]!).toBe(enabled)
    const image = {
      type: 'cursor.image' as const,
      id: '0123456789abcdef',
      width: 4,
      height: 4,
      hotX: 1,
      hotY: 2,
      png: 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAADUlEQVR4nGNgGAUgAAABCAABgukLHQAAAABJRU5ErkJggg==',
    }
    handle.emitControl({ ...image, png: 'PHN2Zz4=' })
    handle.emitControl(image)
    handle.emitControl({
      type: 'cursor.state',
      x: 0,
      y: 0,
      visible: true,
      shape: 'arrow',
      image: image.id,
    })
    const messages = port.clientEvents.filter((e) => e.type.startsWith('remoteDesktop.cursor'))
    expect(messages).toEqual([
      ...(enabled ? [{ type: 'remoteDesktop.cursorImage', viewerId, image }] : []),
      {
        type: 'remoteDesktop.cursor',
        viewerId,
        x: 0,
        y: 0,
        visible: true,
        shape: 'arrow',
        ...(enabled ? { image: image.id } : {}),
      },
    ])
    await service.dispose()
  })

  it('takes the capabilities of the plugin that runs now, not of the one before it', async () => {
    const socketDir = await makeTempDir()
    // The second plugin is older and has no such field.
    const named: (string[] | undefined)[] = [
      ['input.releaseAll', 'input.clicks', 'video.rate'],
      undefined,
    ]
    const bridge = new LocalRemoteDesktopPluginBridge({
      platform: 'darwin',
      socketDir,
      spawnProcess: () => {
        const capabilities = named.shift()
        const stdoutListeners: ((chunk: Uint8Array) => void)[] = []
        let exitListener: ((code: number | null, signal: string | null) => void) | null = null
        const emit = (message: object): void => {
          for (const l of stdoutListeners) l(Buffer.from(`${JSON.stringify(message)}\n`, 'utf8'))
        }
        const state = {
          hardwareEncoder: true,
          permissions: { screenRecording: true, accessibility: true },
          displays: TEST_DISPLAYS,
        }
        return {
          write: (line: string) => {
            const msg = JSON.parse(line.trim()) as Record<string, unknown>
            if (msg.type === 'kettu.handshake') {
              emit({ type: 'rd.ready', version: '1.1.2', ...state, capabilities })
            } else if (msg.type === 'rd.probe') {
              emit({ type: 'rd.probe.result', id: msg.id, ...state })
            } else if (msg.type === 'quit') {
              exitListener?.(0, null)
            }
          },
          onStdout: (listener) => stdoutListeners.push(listener),
          onStderr: () => {},
          onExit: (listener) => {
            exitListener = listener
          },
          kill: () => {},
        }
      },
    })

    expect(bridge.state.capabilities).toEqual([])
    expect((await bridge.ensureStarted('/mock/new')).capabilities).toEqual([
      'input.clicks',
      'video.rate',
    ])
    // Only `rd.ready` names them, so another message without them changes nothing.
    expect((await bridge.probe()).capabilities).toEqual(['input.clicks', 'video.rate'])
    expect((await bridge.ensureStarted('/mock/old')).capabilities).toEqual([])
    await bridge.dispose()
  })

  it.each([
    { capabilities: [], allowed: [] },
    { capabilities: ['input.sideButtons'], allowed: ['mouseButton'] },
    { capabilities: ['input.zoom'], allowed: ['zoom'] },
    { capabilities: ['input.sideButtons', 'input.zoom'], allowed: ['mouseButton', 'zoom'] },
  ])(
    'only forwards and announces input supported by $capabilities',
    async ({ capabilities, allowed }) => {
      const bridge = new MockPluginBridge()
      bridge.state.capabilities = capabilities
      const announced: RemoteDesktopInputEvent[] = []
      const service = new RemoteDesktopHostService({
        supported: true,
        platform: 'darwin',
        getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }),
        program: '/mock/bin',
        bridge,
        onPointerInput: (event) => announced.push(event),
      })
      const port = createMemoryPortPair()
      service.connectLocalPort(port.host)
      try {
        const control = (await port.rpc('remoteDesktop.open', { mode: 'control' })) as {
          viewerId: string
          capabilities: string[]
        }
        expect(control.capabilities).toEqual([...capabilities, 'input.literal'])
        const { viewerId } = control
        const events = [
          { kind: 'mouseButton', button: 'back', action: 'down' },
          { kind: 'mouseButton', button: 'back', action: 'up' },
          { kind: 'mouseButton', button: 'forward', action: 'click' },
          { kind: 'zoom', phase: 'begin', amount: 0 },
          { kind: 'zoom', phase: 'change', amount: 0.05, x: 0, y: 1 },
          { kind: 'zoom', phase: 'end', amount: 0 },
        ]
        for (const event of events) await port.rpc('remoteDesktop.input', { viewerId, event })
        const expected = events.filter((event) => allowed.some((kind) => kind === event.kind))
        const sent = bridge.viewerHandles.get(viewerId)!.sentControls
        expect(sent.flatMap((c) => (c.type === 'input' ? [c.event] : []))).toEqual(expected)
        expect(announced).toEqual(expected)
      } finally {
        await service.dispose()
      }
    },
  )

  it.each([
    { plugin: 'names', capabilities: ['input.clicks'], sent: { clicks: 2 } },
    { plugin: 'does not name', capabilities: [], sent: {} },
  ])(
    'answers with input.clicks and passes clicks on when the plugin $plugin it',
    async ({ capabilities, sent }) => {
      const bridge = new MockPluginBridge()
      bridge.state.capabilities = capabilities
      const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
      const service = new RemoteDesktopHostService({
        supported: true,
        platform: 'win32',
        getSettings: () => settings,
        program: '/mock/bin',
        bridge,
      })
      const port = createMemoryPortPair()
      service.connectLocalPort(port.host)
      const event = { kind: 'mouseButton', button: 'left', action: 'down', x: 0.5, y: 0.5 }
      const inputs = (viewerId: string): RemoteDesktopHostToPluginControl[] =>
        bridge.viewerHandles.get(viewerId)!.sentControls.filter((c) => c.type === 'input')

      const control = (await port.rpc('remoteDesktop.open', { mode: 'control' })) as {
        viewerId: string
        capabilities?: string[]
      }
      expect(control.capabilities).toEqual(capabilities)
      const { viewerId } = control
      await port.rpc('remoteDesktop.input', { viewerId, event: { ...event, clicks: 2 } })
      // An older viewer gives no count, and a count out of range is none.
      await port.rpc('remoteDesktop.input', { viewerId, event })
      await port.rpc('remoteDesktop.input', { viewerId, event: { ...event, clicks: 10 } })
      expect(inputs(viewerId)).toEqual([
        { type: 'input', event: { ...event, ...sent } },
        { type: 'input', event },
        { type: 'input', event },
      ])

      const view = (await port.rpc('remoteDesktop.open', { mode: 'view' })) as { viewerId: string }
      await port.rpc('remoteDesktop.input', {
        viewerId: view.viewerId,
        event: { ...event, clicks: 2 },
      })
      expect(inputs(view.viewerId)).toEqual([])
      await service.dispose()
    },
  )

  it('resolves LocalRemoteDesktopPluginBridge.stop() immediately when the child process already exited', async () => {
    const socketDir = await makeTempDir()
    const bridge = new LocalRemoteDesktopPluginBridge({
      platform: 'darwin',
      socketDir,
      quitWaitMs: 5_000,
      spawnProcess: () => {
        const stdoutListeners: ((chunk: Uint8Array) => void)[] = []
        let exitListener: ((code: number | null, signal: string | null) => void) | null = null
        return {
          write: (line: string) => {
            const msg = JSON.parse(line.trim()) as Record<string, unknown>
            if (msg.type === 'kettu.handshake') {
              // Simulate ready followed by an immediate crash before stop() runs.
              for (const l of stdoutListeners) {
                l(
                  Buffer.from(
                    `${JSON.stringify({
                      type: 'rd.ready',
                      version: '1.0.0',
                      hardwareEncoder: true,
                      permissions: { screenRecording: true, accessibility: true },
                      displays: TEST_DISPLAYS,
                    })}\n`,
                    'utf8',
                  ),
                )
              }
              queueMicrotask(() => exitListener?.(1, null))
            }
          },
          onStdout: (listener) => stdoutListeners.push(listener),
          onStderr: () => {},
          onExit: (listener) => {
            exitListener = listener
          },
          kill: () => {},
        }
      },
    })

    await bridge.ensureStarted('/mock/bin')
    await new Promise((r) => setTimeout(r, 10))
    const t0 = Date.now()
    await bridge.stop()
    expect(Date.now() - t0).toBeLessThan(500)
    await bridge.dispose()
  })

  it('auto-probes initial permissions once across concurrent startup sync and remote status on macOS', async () => {
    const socketDir = await makeTempDir()
    const realBridge = new LocalRemoteDesktopPluginBridge({
      platform: 'darwin',
      socketDir,
    })
    // Preserve the real bridge initial emptyPluginState() (`version: null`, permissions false).
    expect(realBridge.state.version).toBeNull()
    expect(realBridge.state.permissions).toEqual({
      screenRecording: false,
      accessibility: false,
    })

    const grantedState: RemoteDesktopPluginState = {
      version: '1.0.0',
      hardwareEncoder: true,
      permissions: { screenRecording: true, accessibility: true },
      displays: structuredClone(TEST_DISPLAYS),
      capabilities: [],
    }

    let starts = 0
    let probes = 0
    let releaseStart!: () => void
    const startGate = new Promise<void>((resolve) => {
      releaseStart = resolve
    })
    realBridge.ensureStarted = async () => {
      starts++
      await startGate
      return structuredClone(grantedState)
    }
    realBridge.probe = async () => {
      probes++
      return structuredClone(grantedState)
    }

    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/mock/bin',
      bridge: realBridge,
    })

    const remotePort = createMemoryPortPair()
    service.connectRemotePort(
      { deviceId: '99999999999999999999999999999999', deviceName: 'iPad Pro', via: 'direct' },
      remotePort.host,
    )

    const startPromise = service.start()
    const statusPromise = remotePort.rpc('remoteDesktop.status', {}) as Promise<{
      installed: boolean
      enabled: boolean
      permissionsReady: boolean
      displays: RemoteDesktopDisplay[]
    }>

    releaseStart()
    const [, firstStatus] = await Promise.all([startPromise, statusPromise])

    expect(starts).toBe(1)
    expect(probes).toBe(0)
    expect(firstStatus.installed).toBe(true)
    expect(firstStatus.enabled).toBe(true)
    expect(firstStatus.permissionsReady).toBe(true)
    expect(firstStatus.displays).toEqual(TEST_DISPLAYS)

    // Subsequent status reads reuse the probed cache without restarting the helper.
    const secondStatus = (await remotePort.rpc('remoteDesktop.status', {})) as {
      permissionsReady: boolean
    }
    expect(secondStatus.permissionsReady).toBe(true)
    expect(starts).toBe(1)

    await service.dispose()
    await realBridge.dispose()
  })

  it('stops yuyu-remote-desktop right after startup permission probe while preserving cached status and restarts on demand', async () => {
    const fakeBridge = new MockPluginBridge()
    fakeBridge.state = {
      version: null,
      capabilities: [],
      hardwareEncoder: false,
      permissions: { screenRecording: false, accessibility: false },
      displays: [],
    }
    const probedState: RemoteDesktopPluginState = {
      version: '1.0.0',
      capabilities: [],
      hardwareEncoder: true,
      permissions: { screenRecording: true, accessibility: true },
      displays: structuredClone(TEST_DISPLAYS),
    }
    let ensureStartCalls = 0
    let stopCalls = 0
    const origStop = fakeBridge.stop.bind(fakeBridge)
    fakeBridge.ensureStarted = async () => {
      ensureStartCalls += 1
      fakeBridge.state = structuredClone(probedState)
      fakeBridge.runState = { state: 'running' }
      fakeBridge.events.emit('runState', fakeBridge.runState)
      return structuredClone(probedState)
    }
    fakeBridge.stop = async () => {
      stopCalls += 1
      return origStop()
    }

    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/mock/yuyu-remote-desktop',
      bridge: fakeBridge,
    })

    await service.start()
    expect(ensureStartCalls).toBe(1)
    expect(stopCalls).toBe(1)
    expect(fakeBridge.runState.state).toBe('off')

    // Cached permissions & displays survive helper exit; status queries do not respawn it.
    const status = service.getStatus()
    expect(status.permissionsReady).toBe(true)
    expect(status.displays).toEqual(TEST_DISPLAYS)

    // Opening a real viewer restarts the helper on demand and keeps it running.
    const localPort = createMemoryPortPair()
    service.connectLocalPort(localPort.host)
    const opened = (await localPort.rpc('remoteDesktop.open', {
      mode: 'view',
      displayIndex: 0,
    })) as { viewerId: string }
    expect(opened.viewerId).toBeTruthy()
    expect(ensureStartCalls).toBe(2)
    expect(fakeBridge.runState.state).toBe('running')

    await service.dispose()
  })

  it('falls back to bridge.probe() on first remoteDesktop.status when ensureStarted returns unprobed state', async () => {
    const socketDir = await makeTempDir()
    const realBridge = new LocalRemoteDesktopPluginBridge({
      platform: 'darwin',
      socketDir,
    })

    let starts = 0
    let probes = 0
    realBridge.ensureStarted = async () => {
      starts++
      return realBridge.state
    }
    realBridge.probe = async () => {
      probes++
      return {
        version: '1.0.0',
        hardwareEncoder: true,
        permissions: { screenRecording: true, accessibility: true },
        displays: structuredClone(TEST_DISPLAYS),
        capabilities: [],
      }
    }

    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/mock/bin',
      bridge: realBridge,
    })

    const remotePort = createMemoryPortPair()
    service.connectRemotePort(
      { deviceId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', deviceName: 'MacBook', via: 'direct' },
      remotePort.host,
    )

    const status = (await remotePort.rpc('remoteDesktop.status', {})) as {
      installed: boolean
      enabled: boolean
      permissionsReady: boolean
    }
    expect(starts).toBe(1)
    expect(probes).toBe(1)
    expect(status).toMatchObject({ installed: true, enabled: true, permissionsReady: true })
    expect(
      remotePort.clientEvents.some(
        (e) => e.type === 'remoteDesktop.status' && e.status.permissionsReady === true,
      ),
    ).toBe(true)

    await service.dispose()
    await realBridge.dispose()
  })

  it('does not start the helper when remoteDesktop.enabled is false, and probes once when enabled via settings', async () => {
    const socketDir = await makeTempDir()
    const realBridge = new LocalRemoteDesktopPluginBridge({
      platform: 'darwin',
      socketDir,
    })

    let starts = 0
    realBridge.ensureStarted = async () => {
      starts++
      return {
        version: '1.0.0',
        hardwareEncoder: true,
        permissions: { screenRecording: true, accessibility: true },
        displays: structuredClone(TEST_DISPLAYS),
        capabilities: [],
      }
    }

    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: false }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/mock/bin',
      bridge: realBridge,
    })

    const remotePort = createMemoryPortPair()
    service.connectRemotePort(
      { deviceId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', deviceName: 'iPhone', via: 'relay' },
      remotePort.host,
    )

    await service.start()
    const disabledStatus = (await remotePort.rpc('remoteDesktop.status', {})) as {
      installed: boolean
      enabled: boolean
      permissionsReady: boolean
    }
    expect(starts).toBe(0)
    expect(disabledStatus).toMatchObject({
      installed: true,
      enabled: false,
      permissionsReady: false,
    })

    // Turning remoteDesktop.enabled on triggers an asynchronous probe and broadcasts ready status.
    settings.enabled = true
    service.onSettingsChanged(settings)
    const deadline = Date.now() + 10_000
    while (
      !remotePort.clientEvents.some(
        (e) =>
          e.type === 'remoteDesktop.status' &&
          e.status.enabled === true &&
          e.status.permissionsReady === true,
      ) &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 10))
    }

    expect(starts).toBe(1)
    expect(service.getStatus().permissionsReady).toBe(true)

    await service.dispose()
    await realBridge.dispose()
  })

  it('swallows startup errors during initial auto-probe so start and remoteDesktop.status never reject', async () => {
    const socketDir = await makeTempDir()
    const realBridge = new LocalRemoteDesktopPluginBridge({
      platform: 'darwin',
      socketDir,
    })
    realBridge.ensureStarted = async () => {
      throw new Error('binary damaged')
    }

    const warnings: string[] = []
    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/mock/broken-bin',
      bridge: realBridge,
      log: {
        info: () => {},
        warn: (msg) => warnings.push(msg),
        error: () => {},
      },
    })

    await expect(service.start()).resolves.toBeUndefined()

    const remotePort = createMemoryPortPair()
    service.connectRemotePort(
      { deviceId: 'cccccccccccccccccccccccccccccccc', deviceName: 'Web', via: 'relay' },
      remotePort.host,
    )
    await expect(remotePort.rpc('remoteDesktop.status', {})).resolves.toMatchObject({
      installed: true,
      enabled: true,
      permissionsReady: false,
    })
    expect(warnings.length).toBeGreaterThanOrEqual(1)

    await service.dispose()
    await realBridge.dispose()
  })

  it('still accepts a remote viewer connection while remoteDesktop.probePermissions is in flight', async () => {
    const bridge = new MockPluginBridge()
    bridge.runState = { state: 'running' }
    const probeDeferred = Promise.withResolvers<RemoteDesktopPluginState>()
    let probeCalls = 0
    bridge.probe = () =>
      ++probeCalls === 1 ? probeDeferred.promise : Promise.resolve(structuredClone(bridge.state))

    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/fake/rd-bin',
      bridge,
    })

    const localPort = createMemoryPortPair()
    service.connectLocalPort(localPort.host)
    const remotePort = createMemoryPortPair()
    service.connectRemotePort(
      { deviceId: 'dddddddddddddddddddddddddddddddd', deviceName: 'iPad', via: 'direct' },
      remotePort.host,
    )

    const probing = localPort.rpc('remoteDesktop.probePermissions', {})
    await Promise.resolve()

    expect(service.getStatus().permissionsReady).toBe(true)
    const opened = (await remotePort.rpc('remoteDesktop.open', { mode: 'control' })) as {
      viewerId: string
      displays: RemoteDesktopDisplay[]
    }
    expect(opened.viewerId).toBeTruthy()
    expect(opened.displays).toEqual(TEST_DISPLAYS)

    probeDeferred.resolve(structuredClone(bridge.state))
    await expect(probing).resolves.toMatchObject({ permissionsReady: true })

    await service.dispose()
  })

  it('leaves runState failed and permissionsReady false when helper exits right after rd.ready', async () => {
    const socketDir = await makeTempDir()
    let spawnCount = 0
    const spawnProcess = vi.fn((): ManagedNativeProcess => {
      spawnCount++
      let stdout: (chunk: Uint8Array) => void = () => {}
      let exit: (code: number | null, signal: string | null) => void = () => {}
      return {
        write: (line) => {
          const msg = JSON.parse(line) as { type: string }
          if (msg.type === 'kettu.handshake') {
            stdout(
              Buffer.from(
                `${JSON.stringify({
                  type: 'rd.ready',
                  version: '1.1.6',
                  hardwareEncoder: true,
                  permissions: { screenRecording: true, accessibility: true },
                  displays: TEST_DISPLAYS,
                })}\n`,
              ),
            )
            exit(1, null)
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
    })
    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/mock/rd-bin',
      bridge: realBridge,
    })

    const remotePort = createMemoryPortPair()
    service.connectRemotePort(
      { deviceId: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', deviceName: 'iPhone', via: 'direct' },
      remotePort.host,
    )

    const status = (await remotePort.rpc('remoteDesktop.status', {})) as {
      installed: boolean
      enabled: boolean
      permissionsReady: boolean
      permissions: { screenRecording: boolean; accessibility: boolean }
    }

    expect(spawnCount).toBe(1)
    expect(realBridge.runState).toMatchObject({ state: 'failed', reason: 'crashed' })
    expect(status).toMatchObject({
      installed: true,
      enabled: true,
      permissionsReady: false,
      permissions: { screenRecording: false, accessibility: false },
    })

    await service.dispose()
    await realBridge.dispose()
  })
})

const REAL_RD_BIN = process.env.KETTU_RD_BIN?.trim() || ''
const describeRealBinary = REAL_RD_BIN && existsSync(REAL_RD_BIN) ? describe : describe.skip

describeRealBinary('Remote Desktop cross-repo E2E against real yuyu-remote-desktop binary', () => {
  it('completes v4 handshake, Stream Bus v1, H.264 Data Lane + JPEG RPC streaming, takeOver, input, and clean stop', async () => {
    const socketDir = await makeTempDir()
    const realBridge = new LocalRemoteDesktopPluginBridge({
      platform: process.platform,
      socketDir,
      spawnProcess: (executablePath, env) =>
        spawnManagedNativeProcess(executablePath, env, ['--synthetic-test-source']),
    })

    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: process.platform,
      getSettings: () => settings,
      program: REAL_RD_BIN,
      bridge: realBridge,
    })

    const router = new DataLaneRouter()
    const offLane = service.registerDataLane(router)

    const p1 = createMemoryPortPair()
    const p2 = createMemoryPortPair()
    const device1 = '66666666666666666666666666666666'
    const device2 = '77777777777777777777777777777777'
    service.connectRemotePort(
      { deviceId: device1, deviceName: 'Desktop Viewer', via: 'direct' },
      p1.host,
    )
    service.connectRemotePort(
      { deviceId: device2, deviceName: 'Web Viewer', via: 'relay' },
      p2.host,
    )

    try {
      // 1. Handshake (protocolVersion 4) + rd.ready + rd.probe
      const readyState = await realBridge.ensureStarted(REAL_RD_BIN)
      expect(readyState.displays.length).toBeGreaterThanOrEqual(1)
      const probed = await realBridge.probe()
      expect(probed.displays.length).toBeGreaterThanOrEqual(1)

      // 2. Viewer 1 opens H.264 control session + attaches zero-base64 Data Lane rd/video
      const open1 = (await p1.rpc('remoteDesktop.open', {
        mode: 'control',
        codec: 'h264',
        quality: 'auto',
      })) as {
        viewerId: string
        mode: string
        codec: string
        displays: RemoteDesktopDisplay[]
      }
      expect(open1.mode).toBe('control')
      expect(open1.displays.length).toBeGreaterThanOrEqual(1)

      const h264Packets: RemoteDesktopVideoPacket[] = []
      const laneDecoder = new RemoteDesktopVideoStreamDecoder()
      const target: LaneTarget = {
        kind: 'plugin',
        pluginId: REMOTE_DESKTOP_ID,
        channel: REMOTE_DESKTOP_VIDEO_CHANNEL,
      }
      await router.dispatch({
        streamId: 10,
        device: {
          id: device1,
          publicKey: '',
          name: 'Desktop Viewer',
          kind: 'desktop',
          platform: process.platform,
          model: '',
          addedAt: 0,
          lastConnectedAt: Date.now(),
          account: null,
        },
        via: 'direct',
        target,
        initWindow: 1_048_576,
        meta: { viewerId: open1.viewerId },
        accept: () => ({
          id: 10,
          target,
          sendCredit: 1_048_576,
          receiveWindow: 1_048_576,
          localEnded: false,
          remoteEnded: false,
          closed: false,
          done: Promise.resolve(),
          write: async (data) => {
            const res = laneDecoder.push(data)
            expect(res.ok).toBe(true)
            if (res.ok) h264Packets.push(...res.packets)
          },
          end: async () => {},
          cancel: async () => {},
          onData: () => () => {},
          onEnd: () => () => {},
          onClose: () => () => {},
          consume: () => {},
          grantCredit: () => {},
        }),
        reject: (err) => {
          throw new Error(`Unexpected Data Lane reject: ${JSON.stringify(err)}`)
        },
      })

      const waitUntil = async (pred: () => boolean, timeoutMs = 10_000): Promise<void> => {
        const deadline = Date.now() + timeoutMs
        while (!pred() && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 25))
        }
      }

      await waitUntil(
        () =>
          h264Packets.some((pkt) => pkt.kind === 'config' && pkt.payload.byteLength >= 4) &&
          h264Packets.some((pkt) => pkt.kind === 'key' && pkt.payload.byteLength > 0),
      )

      const configPkt = h264Packets.find((pkt) => pkt.kind === 'config')
      const keyPkt = h264Packets.find((pkt) => pkt.kind === 'key')
      expect(configPkt).toBeDefined()
      expect(configPkt!.payload[0]).toBe(0x01) // ISO/IEC 14496-15 avcC configurationVersion = 1
      expect(keyPkt).toBeDefined()
      expect(decodeRemoteDesktopVideoFrame(encodeRemoteDesktopVideoFrame(keyPkt!))).not.toBeNull()

      // 3. Viewer 2 opens JPEG session (without takeOver -> forced into read-only 'view')
      const open2 = (await p2.rpc('remoteDesktop.open', {
        mode: 'control',
        codec: 'jpeg',
        quality: 'smooth',
      })) as {
        viewerId: string
        mode: string
        activeController: { viewerId: string } | null
      }
      expect(open2.mode).toBe('view')
      expect(open2.activeController?.viewerId).toBe(open1.viewerId)

      await waitUntil(() =>
        p2.clientEvents.some(
          (e) =>
            e.type === 'remoteDesktop.frame' && e.viewerId === open2.viewerId && e.kind === 'jpeg',
        ),
      )
      const jpegFrame = p2.clientEvents.find(
        (e): e is Extract<RemoteDesktopEvent, { type: 'remoteDesktop.frame' }> =>
          e.type === 'remoteDesktop.frame' && e.viewerId === open2.viewerId && e.kind === 'jpeg',
      )
      expect(jpegFrame).toBeDefined()
      const jpegBytes =
        jpegFrame!.data instanceof Uint8Array
          ? jpegFrame!.data
          : Buffer.from(jpegFrame!.data, 'base64')
      // JPEG Start-Of-Image marker 0xFF 0xD8
      expect(jpegBytes[0]).toBe(0xff)
      expect(jpegBytes[1]).toBe(0xd8)

      await p2.rpc('remoteDesktop.ack', {
        viewerId: open2.viewerId,
        seq: jpegFrame!.seq,
        decodeMs: 2,
      })

      // 4. Take over control from Viewer 1 -> Viewer 2 and send input
      const taken = (await p2.rpc('remoteDesktop.takeOver', { viewerId: open2.viewerId })) as {
        mode: string
        activeController: { viewerId: string }
      }
      expect(taken.mode).toBe('control')
      expect(taken.activeController.viewerId).toBe(open2.viewerId)

      await p2.rpc('remoteDesktop.input', {
        viewerId: open2.viewerId,
        event: { kind: 'mouseMove', x: 0.5, y: 0.5 },
      })

      // 5. Close both viewers and verify clean shutdown without hitting quit timeout
      await p1.rpc('remoteDesktop.close', { viewerId: open1.viewerId })
      await p2.rpc('remoteDesktop.close', { viewerId: open2.viewerId })
      const stopStart = Date.now()
      await realBridge.stop()
      expect(Date.now() - stopStart).toBeLessThan(900)
    } finally {
      offLane()
      await service.dispose()
      await realBridge.dispose()
    }
  }, 20_000)
})

describe('Remote Desktop Data Lane', () => {
  it('rejects rd/video and rd/control on main and community relays', async () => {
    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/mock/bin',
      bridge: new MockPluginBridge(),
    })

    const router = new DataLaneRouter()
    const offLane = service.registerDataLane(router)
    const device: PairedDevice = {
      id: '77777777777777777777777777777777',
      publicKey: '',
      name: 'Remote Laptop',
      kind: 'desktop',
      platform: 'darwin',
      model: '',
      addedAt: 0,
      lastConnectedAt: Date.now(),
      account: null,
    }

    const blockedCases = [
      { acceptVia: 'main-relay' as const, viaMainRelay: true, viaOfficialRelay: true },
      { acceptVia: 'community-relay' as const, viaMainRelay: false, viaOfficialRelay: true },
      { acceptVia: undefined, viaMainRelay: false, viaOfficialRelay: true },
    ]

    for (const c of blockedCases) {
      for (const channel of [
        REMOTE_DESKTOP_VIDEO_CHANNEL,
        REMOTE_DESKTOP_CONTROL_CHANNEL,
      ] as const) {
        let rejected: unknown = null
        await router.dispatch({
          streamId: 1,
          device,
          via: 'relay',
          acceptVia: c.acceptVia,
          viaMainRelay: c.viaMainRelay,
          viaOfficialRelay: c.viaOfficialRelay,
          target: { kind: 'plugin', pluginId: REMOTE_DESKTOP_ID, channel },
          initWindow: 262_144,
          accept: () => {
            throw new Error(`Expected ${channel} over ${c.acceptVia} to be rejected`)
          },
          reject: (err) => {
            rejected = err
          },
        })
        expect(rejected).toEqual({
          ...portError('restricted', 'remoteDesktop.officialRelayRestricted'),
          data: { reason: 'rd_restricted' },
        })
      }
    }

    offLane()
    await service.dispose()
  })

  it('streams binary rd/video + rd/control over P2P Data Lane with video.ack, localCursor, session.stats, ping/pong, and SCTP backpressure protection', async () => {
    const bridge = new MockPluginBridge()
    bridge.state.capabilities = ['input.clicks', 'cursor.image']
    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/mock/bin',
      bridge,
    })

    const router = new DataLaneRouter()
    const offLane = service.registerDataLane(router)
    const device: PairedDevice = {
      id: '88888888888888888888888888888888',
      publicKey: '',
      name: 'Web Viewer',
      kind: 'desktop',
      platform: 'darwin',
      model: '',
      addedAt: 0,
      lastConnectedAt: Date.now(),
      account: null,
    }

    const createMockStream = (id: number, target: LaneTarget) => {
      const dataListeners = new Set<(chunk: Uint8Array) => void>()
      const endListeners = new Set<() => void>()
      const closeListeners = new Set<(err?: PortError) => void>()
      const written: Uint8Array[] = []
      let resolveDone!: () => void
      const done = new Promise<void>((r) => {
        resolveDone = r
      })
      const stream: MuxStream = {
        id,
        target,
        sendCredit: 262_144,
        receiveWindow: 262_144,
        localEnded: false,
        remoteEnded: false,
        closed: false,
        done,
        write: async (data: Uint8Array) => {
          written.push(new Uint8Array(data))
        },
        end: async () => {
          for (const l of [...endListeners]) l()
        },
        cancel: async () => {
          ;(stream as { closed: boolean }).closed = true
          resolveDone()
          for (const l of [...closeListeners]) l()
        },
        consume: () => {},
        grantCredit: () => {},
        onData: (l) => {
          dataListeners.add(l)
          return () => dataListeners.delete(l)
        },
        onEnd: (l) => {
          endListeners.add(l)
          return () => endListeners.delete(l)
        },
        onClose: (l) => {
          closeListeners.add(l)
          return () => closeListeners.delete(l)
        },
      }
      return {
        stream,
        written,
        pushInbound(bytes: Uint8Array) {
          for (const l of [...dataListeners]) l(bytes)
        },
      }
    }

    const ctrlTarget: LaneTarget = {
      kind: 'plugin',
      pluginId: REMOTE_DESKTOP_ID,
      channel: REMOTE_DESKTOP_CONTROL_CHANNEL,
    }
    const vidTarget: LaneTarget = {
      kind: 'plugin',
      pluginId: REMOTE_DESKTOP_ID,
      channel: REMOTE_DESKTOP_VIDEO_CHANNEL,
    }
    const ctrlMock = createMockStream(1, ctrlTarget)
    const vidMock = createMockStream(2, vidTarget)
    let sctpBuffered = 0

    await router.dispatch({
      streamId: 1,
      device,
      via: 'direct',
      acceptVia: 'p2p',
      viaMainRelay: false,
      viaOfficialRelay: false,
      bufferedBytes: () => sctpBuffered,
      target: ctrlTarget,
      meta: {
        viewerId: 'rd_p2p_1',
        mode: 'control',
        codec: 'h264',
        localCursor: true,
        cursorImages: true,
      },
      initWindow: 262_144,
      accept: () => ctrlMock.stream,
      reject: (err) => {
        throw new Error(`Unexpected rd/control reject: ${err?.message ?? 'unknown'}`)
      },
    })

    const handle = bridge.viewerHandles.get('rd_p2p_1')!
    expect(handle).toBeDefined()
    expect(handle.sentControls).toEqual([])
    const mapPrimaryModifier = !settings.smartModifierMap
    service.onSettingsChanged({ ...settings, smartModifierMap: mapPrimaryModifier })

    const emitRaw = (kind: 'config' | 'key' | 'delta', seq: number): void => {
      handle.emitVideo(
        encodeRemoteDesktopVideoFrame({
          kind,
          displayIndex: 0,
          cursorIncluded: false,
          hardwareEncoded: true,
          seq,
          timestampUs: seq * 16_667,
          width: 1920,
          height: 1080,
          payload: new Uint8Array([0xaa, seq]),
        }),
      )
    }

    // A fast encoder can emit its only keyframe synchronously on start.
    const send = handle.sendControl
    handle.sendControl = (msg) => {
      const sent = send(msg)
      if (msg.type === 'session.start') {
        emitRaw('config', 0)
        emitRaw('key', 1)
      }
      return sent
    }

    await router.dispatch({
      streamId: 2,
      device,
      via: 'direct',
      acceptVia: 'p2p',
      viaMainRelay: false,
      viaOfficialRelay: false,
      bufferedBytes: () => sctpBuffered,
      target: vidTarget,
      meta: { viewerId: 'rd_p2p_1' },
      initWindow: 1_048_576,
      accept: () => vidMock.stream,
      reject: (err) => {
        throw new Error(`Unexpected rd/video reject: ${err?.message ?? 'unknown'}`)
      },
    })

    expect(handle.sentControls.find((msg) => msg.type === 'session.start')).toMatchObject({
      localCursor: true,
      cursorImages: true,
      mapPrimaryModifier,
    })
    expect(decodeRemoteDesktopVideoFrame(vidMock.written[0])).toMatchObject({
      kind: 'config',
      seq: 0,
    })
    expect(decodeRemoteDesktopVideoFrame(vidMock.written[1])).toMatchObject({ kind: 'key', seq: 1 })

    // Verify viewer control -> plugin forwarding (video.ack, session.setLocalCursor, session.ping).
    ctrlMock.pushInbound(
      encodeRemoteDesktopControlMessage({
        type: 'video.ack',
        seq: 42,
        recvAtUs: 1_234_567,
        bytes: 18_432,
        decodeMs: 3.1,
      }),
    )
    ctrlMock.pushInbound(
      encodeRemoteDesktopControlMessage({ type: 'session.setLocalCursor', localCursor: false }),
    )
    ctrlMock.pushInbound(
      encodeRemoteDesktopControlMessage({ type: 'session.ping', id: 7, sentAtMs: 500 }),
    )
    await new Promise((r) => setTimeout(r, 15))

    expect(handle.sentControls).toContainEqual({
      type: 'video.ack',
      seq: 42,
      recvAtUs: 1_234_567,
      bytes: 18_432,
      decodeMs: 3.1,
    })
    expect(handle.sentControls).toContainEqual({
      type: 'session.setLocalCursor',
      localCursor: false,
    })

    // Emit plugin `session.stats` -> forwarded over binary `rd/control`.
    handle.emitControl({
      type: 'session.stats',
      fps: 59.8,
      bitrateBps: 4_200_000,
      estimatedBandwidthBps: 5_000_000,
      width: 1920,
      height: 1080,
      rttMs: 24.5,
      minRttMs: 18.0,
      queueDelayMs: 6.5,
      decodeMs: 3.1,
      inFlightFrames: 2,
      inFlightBytes: 32_768,
      droppedFrames: 1,
      keyframesLastMinute: 2,
      idrReasons: { initial: 1, reconfigure: 1, viewerRequest: 0, postEncodeDrop: 0 },
      timing: { captureToEncodeMs: 1.2, encodeMs: 3.4, encodeToSendMs: 0.4, sendMs: 0.8 },
      hardware: true,
      localCursor: true,
    })

    const ctrlDecoder = new RemoteDesktopControlDecoder()
    const receivedControls: RemoteDesktopHostToViewerControl[] = []
    for (const chunk of ctrlMock.written) {
      const dec = ctrlDecoder.push(chunk)
      expect(dec.ok).toBe(true)
      if (dec.ok) receivedControls.push(...(dec.messages as RemoteDesktopHostToViewerControl[]))
    }
    expect(
      receivedControls.some((m) => m.type === 'session.ready' && m.viewerId === 'rd_p2p_1'),
    ).toBe(true)
    // A viewer on the data lane has no open result and learns them here.
    expect(receivedControls.find((m) => m.type === 'session.ready')).toMatchObject({
      capabilities: ['input.clicks', 'cursor.image', 'input.literal', 'session.controlFrom'],
    })
    expect(receivedControls.some((m) => m.type === 'session.pong' && m.id === 7)).toBe(true)
    expect(
      receivedControls.some(
        (m) =>
          m.type === 'session.stats' && m.estimatedBandwidthBps === 5_000_000 && m.fps === 59.8,
      ),
    ).toBe(true)

    emitRaw('delta', 2)

    // Backpressure drops deltas 3 and 4. Replay the cached avcC before resuming at key 5.
    sctpBuffered = REMOTE_DESKTOP_SCTP_MAX_BUFFERED_BYTES + 1
    emitRaw('delta', 3)
    sctpBuffered = 0
    emitRaw('delta', 4) // skipped while awaiting IDR
    emitRaw('key', 5)

    const vidDecoder = new RemoteDesktopVideoStreamDecoder()
    const receivedPackets: RemoteDesktopVideoPacket[] = []
    for (const chunk of vidMock.written) {
      const dec = vidDecoder.push(chunk)
      expect(dec.ok).toBe(true)
      if (dec.ok) receivedPackets.push(...dec.packets)
    }
    expect(receivedPackets.map((p) => [p.kind, p.seq])).toEqual([
      ['config', 0],
      ['key', 1],
      ['delta', 2],
      ['config', 0],
      ['key', 5],
    ])

    offLane()
    await service.dispose()
  })

  it.each([
    { mode: 'fresh-config', paused: false, split: 7 },
    { mode: 'key-only-fallback', paused: false, split: 25 },
    { mode: 'paused-then-resume', paused: true, split: 25 },
  ])(
    'delivers config once when reopening only rd/video for the same viewer ($mode, split: $split)',
    async ({ mode, paused, split }) => {
      const bridge = new MockPluginBridge()
      const service = new RemoteDesktopHostService({
        supported: true,
        platform: 'darwin',
        getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }),
        program: '/mock/bin',
        bridge,
      })
      const viewerId = 'rd_video_reopen'
      const attach = async (channel: string) => {
        const chunks: Uint8Array[] = []
        let close = () => {}
        let receive: (data: Uint8Array) => void = () => {}
        await new Promise<void>((resolve, reject) => {
          service.connectDataLanePort(
            { deviceId: 'paired', deviceName: 'Viewer', via: 'p2p', role: 'owner' },
            channel,
            { viewerId, mode: 'view' },
            {
              send: (msg) => {
                if (msg.type === 'lane.ack') {
                  if (msg.ok) resolve()
                  else reject(new Error('Lane rejected'))
                }
                if (msg.type === 'lane.data') chunks.push(msg.data)
              },
              onMessage: (fn) => {
                receive = (data) => fn({ type: 'lane.data', data })
              },
              onClose: (fn) => {
                close = fn
              },
              close: () => {},
            },
          )
        })
        const decodePackets = (): RemoteDesktopVideoPacket[] => {
          const dec = new RemoteDesktopVideoStreamDecoder()
          const out: RemoteDesktopVideoPacket[] = []
          for (const chunk of chunks) {
            const res = dec.push(chunk)
            expect(res.ok).toBe(true)
            if (res.ok) out.push(...res.packets)
          }
          expect(dec.hasTrailingBytes()).toBe(false)
          return out
        }
        return { chunks, decodePackets, close, receive }
      }
      const makeFrame = (kind: RemoteDesktopVideoPacket['kind'], seq: number, displayIndex = 0) =>
        encodeRemoteDesktopVideoFrame({
          kind,
          seq,
          displayIndex,
          cursorIncluded: false,
          hardwareEncoded: true,
          timestampUs: seq * 16_667,
          width: 1280,
          height: 720,
          payload: Uint8Array.of(0x01, 0x64, seq & 0xff, 0x20),
        })

      try {
        const control = await attach(REMOTE_DESKTOP_CONTROL_CHANNEL)
        const first = await attach(REMOTE_DESKTOP_VIDEO_CHANNEL)
        const handle = bridge.viewerHandles.get(viewerId)!
        handle.emitVideo(makeFrame('config', 0))
        handle.emitVideo(makeFrame('key', 1))
        expect(first.decodePackets().map((p) => [p.kind, p.seq])).toEqual([
          ['config', 0],
          ['key', 1],
        ])

        // Close only rd/video while keeping rd/control open, with a split packet across the gap.
        first.close()
        const inFlightDelta = makeFrame('delta', 2)
        handle.emitVideo(inFlightDelta.subarray(0, split))
        if (paused) {
          control.receive(encodeRemoteDesktopControlMessage({ type: 'video.pause', paused: true }))
        }

        const ctrlStart = handle.sentControls.length
        const origSend = handle.sendControl
        handle.sendControl = (msg) => {
          const sent = origSend(msg)
          if (msg.type === 'video.pause' && !msg.paused) {
            handle.emitVideo(inFlightDelta.subarray(split))
            handle.emitVideo(makeFrame('delta', 3))
            if (mode !== 'key-only-fallback') {
              handle.emitVideo(makeFrame('config', 4))
            }
            handle.emitVideo(makeFrame('key', 5))
            handle.emitVideo(makeFrame('delta', 6))
          }
          return sent
        }

        const second = await attach(REMOTE_DESKTOP_VIDEO_CHANNEL)
        expect(handle.sentControls.slice(ctrlStart)).toEqual(
          paused ? [] : [{ type: 'video.pause', paused: false }],
        )

        if (paused) {
          expect(second.chunks).toEqual([])
          control.receive(encodeRemoteDesktopControlMessage({ type: 'video.pause', paused: false }))
          await vi.waitFor(() => expect(second.decodePackets()).toHaveLength(3))
        }

        const expected =
          mode === 'key-only-fallback'
            ? [
                ['config', 0],
                ['key', 5],
                ['delta', 6],
              ]
            : [
                ['config', 4],
                ['key', 5],
                ['delta', 6],
              ]
        expect(second.decodePackets().map((p) => [p.kind, p.seq])).toEqual(expected)
      } finally {
        await service.dispose()
      }
    },
  )

  it('avoids duplicate config and mid-packet corruption on Data Lane keyframe requests and backpressure', async () => {
    const bridge = new MockPluginBridge()
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }),
      program: '/mock/bin',
      bridge,
    })

    const viewerId = 'rd_cfg_integrity'
    let receiveControl: (data: Uint8Array) => void = () => {}
    let setBackpressure: (bytes: number) => void = () => {}
    const videoChunks: Uint8Array[] = []

    const openPort = (channel: string) =>
      new Promise<void>((resolve, reject) => {
        service.connectDataLanePort(
          { deviceId: 'paired-1', deviceName: 'Viewer', via: 'p2p', role: 'owner' },
          channel,
          { viewerId, mode: 'view' },
          {
            send: (msg) => {
              if (msg.type === 'lane.ack') {
                if (msg.ok) resolve()
                else reject(new Error('Lane rejected'))
              }
              if (msg.type === 'lane.data' && channel === REMOTE_DESKTOP_VIDEO_CHANNEL) {
                videoChunks.push(msg.data)
              }
            },
            onMessage: (fn) => {
              if (channel === REMOTE_DESKTOP_CONTROL_CHANNEL) {
                receiveControl = (data) => fn({ type: 'lane.data', data })
              } else {
                setBackpressure = (bufferedBytes) =>
                  fn({ type: 'lane.backpressure', bufferedBytes })
              }
            },
            onClose: () => {},
            close: () => {},
          },
        )
      })

    const makeFrame = (kind: RemoteDesktopVideoPacket['kind'], seq: number, payloadLen = 8) =>
      encodeRemoteDesktopVideoFrame({
        kind,
        seq,
        displayIndex: 0,
        cursorIncluded: false,
        hardwareEncoded: true,
        timestampUs: seq * 16_667,
        width: 1920,
        height: 1080,
        payload: new Uint8Array(payloadLen).fill(seq & 0xff),
      })

    const decodeAll = (): RemoteDesktopVideoPacket[] => {
      const dec = new RemoteDesktopVideoStreamDecoder()
      const packets: RemoteDesktopVideoPacket[] = []
      for (const chunk of videoChunks) {
        const res = dec.push(chunk)
        expect(res.ok).toBe(true)
        if (res.ok) packets.push(...res.packets)
      }
      expect(dec.hasTrailingBytes()).toBe(false)
      return packets
    }

    try {
      await openPort(REMOTE_DESKTOP_CONTROL_CHANNEL)
      await openPort(REMOTE_DESKTOP_VIDEO_CHANNEL)
      const handle = bridge.viewerHandles.get(viewerId)!

      // Initial config + keyframe (whole config so lastConfigPacket is populated before split delta).
      handle.emitVideo(makeFrame('config', 0, 12))
      handle.emitVideo(makeFrame('key', 1))

      // Send video.requestKeyframe while a delta packet is halfway through streaming.
      const splitDelta = makeFrame('delta', 2, 16)
      handle.emitVideo(splitDelta.subarray(0, 28))
      receiveControl(encodeRemoteDesktopControlMessage({ type: 'video.requestKeyframe' }))
      await vi.waitFor(() =>
        expect(handle.sentControls).toContainEqual({ type: 'video.requestKeyframe' }),
      )
      handle.emitVideo(splitDelta.subarray(28))

      // Plugin responds with split-chunk fresh config + keyframe: config must appear once,
      // framing stays intact, and split config must update lastConfigPacket.
      const cfg10 = makeFrame('config', 10, 12)
      handle.emitVideo(cfg10.subarray(0, 26))
      handle.emitVideo(cfg10.subarray(26))
      handle.emitVideo(makeFrame('key', 11))

      // Older plugin responds to a second keyframe request with keyframe only: cached config(10)
      // must replay once right before key(12).
      receiveControl(encodeRemoteDesktopControlMessage({ type: 'video.requestKeyframe' }))
      await vi.waitFor(() =>
        expect(handle.sentControls.filter((m) => m.type === 'video.requestKeyframe')).toHaveLength(
          2,
        ),
      )
      handle.emitVideo(makeFrame('key', 12))

      // SCTP backpressure drops delta(13); plugin responds with split config(20) + key(21):
      // config(20) must be delivered once (not duplicated before key(21)).
      setBackpressure(REMOTE_DESKTOP_SCTP_MAX_BUFFERED_BYTES + 1)
      handle.emitVideo(makeFrame('delta', 13))
      setBackpressure(0)
      handle.emitVideo(makeFrame('delta', 14))
      const cfg20 = makeFrame('config', 20, 12)
      handle.emitVideo(cfg20.subarray(0, 26))
      handle.emitVideo(cfg20.subarray(26))
      handle.emitVideo(makeFrame('key', 21))

      expect(decodeAll().map((p) => [p.kind, p.seq])).toEqual([
        ['config', 0],
        ['key', 1],
        ['delta', 2],
        ['config', 10],
        ['key', 11],
        ['config', 10],
        ['key', 12],
        ['config', 20],
        ['key', 21],
      ])
    } finally {
      await service.dispose()
    }
  })

  it('invalidates stale config on display switch, quality change, and topology change without affecting concurrent viewers', async () => {
    const bridge = new MockPluginBridge()
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }),
      program: '/mock/bin',
      bridge,
    })

    const openViewer = async (deviceId: string, viewerId: string, displayIndex: number) => {
      let receiveControl: (data: Uint8Array) => void = () => {}
      const openChannel = async (channel: string) => {
        const chunks: Uint8Array[] = []
        let close = () => {}
        await new Promise<void>((resolve, reject) => {
          service.connectDataLanePort(
            { deviceId, deviceName: `Viewer ${deviceId}`, via: 'p2p', role: 'owner' },
            channel,
            channel === REMOTE_DESKTOP_CONTROL_CHANNEL
              ? { viewerId, mode: 'view', displayIndex }
              : { viewerId },
            {
              send: (msg) => {
                if (msg.type === 'lane.ack') {
                  if (msg.ok) resolve()
                  else reject(new Error('Lane rejected'))
                }
                if (msg.type === 'lane.data' && channel === REMOTE_DESKTOP_VIDEO_CHANNEL) {
                  chunks.push(msg.data)
                }
              },
              onMessage: (fn) => {
                if (channel === REMOTE_DESKTOP_CONTROL_CHANNEL) {
                  receiveControl = (data) => fn({ type: 'lane.data', data })
                }
              },
              onClose: (fn) => {
                close = fn
              },
              close: () => {},
            },
          )
        })
        const decodePackets = (): RemoteDesktopVideoPacket[] => {
          const dec = new RemoteDesktopVideoStreamDecoder()
          const out: RemoteDesktopVideoPacket[] = []
          for (const chunk of chunks) {
            const res = dec.push(chunk)
            expect(res.ok).toBe(true)
            if (res.ok) out.push(...res.packets)
          }
          expect(dec.hasTrailingBytes()).toBe(false)
          return out
        }
        return { chunks, decodePackets, close }
      }
      const ctrl = await openChannel(REMOTE_DESKTOP_CONTROL_CHANNEL)
      const video = await openChannel(REMOTE_DESKTOP_VIDEO_CHANNEL)
      return {
        handle: bridge.viewerHandles.get(viewerId)!,
        video,
        sendControl: (msg: Record<string, unknown>) =>
          receiveControl(encodeRemoteDesktopControlMessage(msg)),
        reopenVideo: () => openChannel(REMOTE_DESKTOP_VIDEO_CHANNEL),
        closeControl: ctrl.close,
      }
    }

    const makeFrame = (kind: RemoteDesktopVideoPacket['kind'], seq: number, displayIndex: number) =>
      encodeRemoteDesktopVideoFrame({
        kind,
        seq,
        displayIndex,
        cursorIncluded: false,
        hardwareEncoded: true,
        timestampUs: seq * 16_667,
        width: displayIndex === 0 ? 2560 : 5120,
        height: displayIndex === 0 ? 1440 : 2880,
        payload: Uint8Array.of(0x01, 0x64, displayIndex, seq & 0xff),
      })

    try {
      const v1 = await openViewer('dev-1', 'rd_multi_1', 0)
      const v2 = await openViewer('dev-2', 'rd_multi_2', 0)
      const v3 = await openViewer('dev-3', 'rd_multi_3', 1)

      v1.handle.emitVideo(makeFrame('config', 0, 0))
      v1.handle.emitVideo(makeFrame('key', 1, 0))
      v2.handle.emitVideo(makeFrame('config', 0, 0))
      v2.handle.emitVideo(makeFrame('key', 1, 0))
      v3.handle.emitVideo(makeFrame('config', 0, 1))
      v3.handle.emitVideo(makeFrame('key', 1, 1))

      // v1 switches to display 1 and reopens only its video stream: Display 0's config must NOT
      // be replayed, and v1 receives only Display 1's config + key once.
      v1.sendControl({ type: 'session.selectDisplay', displayIndex: 1 })
      await vi.waitFor(() =>
        expect(v1.handle.sentControls).toContainEqual({
          type: 'session.selectDisplay',
          displayIndex: 1,
        }),
      )
      v1.video.close()
      const v1Video2 = await v1.reopenVideo()
      // A stale keyframe for Display 1 before its fresh config must NOT trigger Display 0 replay.
      v1.handle.emitVideo(makeFrame('config', 10, 1))
      v1.handle.emitVideo(makeFrame('key', 11, 1))
      expect(v1Video2.decodePackets().map((p) => [p.kind, p.seq, p.displayIndex])).toEqual([
        ['config', 10, 1],
        ['key', 11, 1],
      ])

      // v1 changes quality: previous config(10) is invalidated and not replayed before fresh config.
      v1.sendControl({ type: 'session.setQuality', quality: 'native' })
      await vi.waitFor(() =>
        expect(v1.handle.sentControls).toContainEqual({
          type: 'session.setQuality',
          quality: 'native',
        }),
      )
      v1.handle.emitVideo(makeFrame('key', 12, 1))
      v1.handle.emitVideo(makeFrame('config', 13, 1))
      v1.handle.emitVideo(makeFrame('key', 14, 1))
      expect(v1Video2.decodePackets().map((p) => [p.kind, p.seq, p.displayIndex])).toEqual([
        ['config', 10, 1],
        ['key', 11, 1],
        ['key', 12, 1],
        ['config', 13, 1],
        ['key', 14, 1],
      ])

      // Display 0 resizes while v2 (Display 0) and v3 (Display 1) stay connected:
      // v2's cached Display 0 config is invalidated, while v3's Display 1 config remains valid.
      const resizedDisplays: RemoteDesktopDisplay[] = [
        { ...TEST_DISPLAYS[0], width: 1920, height: 1080 },
        { ...TEST_DISPLAYS[1] },
      ]
      v1.handle.emitControl({
        type: 'displays.changed',
        displays: resizedDisplays,
        activeDisplayIndex: 1,
      })
      v2.sendControl({ type: 'video.requestKeyframe' })
      v3.sendControl({ type: 'video.requestKeyframe' })
      await vi.waitFor(() => {
        expect(v2.handle.sentControls).toContainEqual({ type: 'video.requestKeyframe' })
        expect(v3.handle.sentControls).toContainEqual({ type: 'video.requestKeyframe' })
      })
      // v2 receives a key without config -> old pre-resize config(0) must NOT replay.
      v2.handle.emitVideo(makeFrame('key', 20, 0))
      v2.handle.emitVideo(makeFrame('config', 21, 0))
      v2.handle.emitVideo(makeFrame('key', 22, 0))
      expect(v2.video.decodePackets().map((p) => [p.kind, p.seq, p.displayIndex])).toEqual([
        ['config', 0, 0],
        ['key', 1, 0],
        ['key', 20, 0],
        ['config', 21, 0],
        ['key', 22, 0],
      ])
      // v3 (unaffected Display 1) still replays cached config(0) once if plugin omits config.
      v3.handle.emitVideo(makeFrame('key', 30, 1))
      expect(v3.video.decodePackets().map((p) => [p.kind, p.seq, p.displayIndex])).toEqual([
        ['config', 0, 1],
        ['key', 1, 1],
        ['config', 0, 1],
        ['key', 30, 1],
      ])

      // Full reconnect with a new viewerId gets config once without affecting v2/v3.
      v1.closeControl()
      const v1Reconnected = await openViewer('dev-1', 'rd_multi_1_reconnected', 0)
      v1Reconnected.handle.emitVideo(makeFrame('config', 0, 0))
      v1Reconnected.handle.emitVideo(makeFrame('key', 1, 0))
      expect(v1Reconnected.video.decodePackets().map((p) => [p.kind, p.seq])).toEqual([
        ['config', 0],
        ['key', 1],
      ])
    } finally {
      await service.dispose()
    }
  })

  it('closes the standalone viewer if its control port disconnects while opening', async () => {
    const bridge = new MockPluginBridge()
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }),
      program: '/mock/bin',
      bridge,
    })
    let disconnect: () => void = () => {}
    const send = vi.fn()
    const open = bridge.openViewerStreams.bind(bridge)
    bridge.openViewerStreams = async (params) => {
      const streams = await open(params)
      disconnect()
      return streams
    }
    try {
      service.connectDataLanePort(
        { deviceId: 'early-close', deviceName: 'Viewer', via: 'p2p', role: 'owner' },
        REMOTE_DESKTOP_CONTROL_CHANNEL,
        { viewerId: 'rd_early_close', mode: 'view' },
        {
          send,
          onMessage: () => {},
          onClose: (fn) => {
            disconnect = fn
          },
          close: () => {},
        },
      )
      await vi.waitFor(() => expect(bridge.disconnectAllCalls).toBe(1))
      expect(bridge.viewerHandles.has('rd_early_close')).toBe(true)
      expect(send).not.toHaveBeenCalled()
    } finally {
      await service.dispose()
    }
  })

  it.each(['host_disconnected', 'plugin_stopped', 'disabled'] as const)(
    'names the reason as it closes both streams, for a viewer that misses the goodbye: %s',
    async (reason) => {
      const service = new RemoteDesktopHostService({
        supported: true,
        platform: 'darwin',
        getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }),
        program: '/mock/bin',
        bridge: new MockPluginBridge(),
      })
      const closed: unknown[] = []
      const attach = (channel: string) =>
        new Promise<boolean>((resolve) => {
          service.connectDataLanePort(
            { deviceId: 'paired', deviceName: 'Viewer', via: 'p2p', role: 'owner' },
            channel,
            { viewerId: 'rd_told', mode: 'view' },
            {
              send: (msg) => {
                if (msg.type === 'lane.ack') resolve(msg.ok)
                if (msg.type === 'lane.close') closed.push(remoteDesktopClosedFor(msg.error))
              },
              onMessage: () => {},
              onClose: () => {},
              close: () => {},
            },
          )
        })
      try {
        expect(await attach(REMOTE_DESKTOP_CONTROL_CHANNEL)).toBe(true)
        expect(await attach(REMOTE_DESKTOP_VIDEO_CHANNEL)).toBe(true)
        await service.disconnectAll(reason)
        expect(closed).toEqual([reason, reason])
      } finally {
        await service.dispose()
      }
    },
  )

  it('isolates a dedicated viewer from ordinary and concurrent streams of the same device', async () => {
    const bridge = new MockPluginBridge()
    let enabled = true
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled }),
      program: '/mock/bin',
      bridge,
    })
    const caller = { deviceId: 'paired', deviceName: 'Viewer', via: 'relay' } as const
    const viewerId = 'rd_dedicated'
    const attach = (channel: string, rdSessionId?: string) =>
      new Promise<boolean>((resolve) => {
        service.connectDataLanePort(
          { ...caller, ...(rdSessionId ? { rdSessionId } : {}) },
          channel,
          { viewerId, mode: 'view', rdSessionId: 'first' },
          {
            send: (msg) => {
              if (msg.type === 'lane.ack') resolve(msg.ok)
            },
            onMessage: () => {},
            onClose: () => {},
            close: () => {},
          },
        )
      })
    try {
      const opening = attach(REMOTE_DESKTOP_CONTROL_CHANNEL, 'first')
      expect(await attach(REMOTE_DESKTOP_CONTROL_CHANNEL)).toBe(false)
      expect(await opening).toBe(true)
      expect(await attach(REMOTE_DESKTOP_CONTROL_CHANNEL, 'second')).toBe(false)
      expect(await attach(REMOTE_DESKTOP_VIDEO_CHANNEL)).toBe(false)
      expect(await attach(REMOTE_DESKTOP_VIDEO_CHANNEL, 'second')).toBe(false)
      await expect(
        service.handleRequest({ ...caller, kind: 'remote' }, 'remoteDesktop.close', { viewerId }),
      ).rejects.toMatchObject({ code: 'forbidden' })
      enabled = false
      expect(await attach(REMOTE_DESKTOP_VIDEO_CHANNEL, 'first')).toBe(false)
      enabled = true
      expect(await attach(REMOTE_DESKTOP_VIDEO_CHANNEL, 'first')).toBe(true)
      expect(await attach(REMOTE_DESKTOP_VIDEO_CHANNEL, 'first')).toBe(false)
      expect(bridge.viewerHandles.size).toBe(1)
    } finally {
      await service.dispose()
    }
  })

  it('forwards transportHint in session.start on both legacy RPC and binary Data Lane paths', async () => {
    const bridge = new MockPluginBridge()
    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/fake/bin',
      bridge,
    })

    // 1. Legacy RPC paths: direct, p2p, relay, and local (-> direct).
    const rpcCases: Array<{
      kind: 'local' | 'remote'
      via: 'direct' | 'p2p' | 'relay' | 'local'
      expected: 'direct' | 'p2p' | 'relay'
    }> = [
      { kind: 'remote', via: 'direct', expected: 'direct' },
      { kind: 'remote', via: 'p2p', expected: 'p2p' },
      { kind: 'remote', via: 'relay', expected: 'relay' },
      { kind: 'local', via: 'local', expected: 'direct' },
    ]

    for (const [idx, tc] of rpcCases.entries()) {
      const pair = createMemoryPortPair()
      if (tc.kind === 'local') {
        service.connectLocalPort(pair.host)
      } else {
        service.connectRemotePort(
          {
            deviceId: `dev-rpc-${idx}`,
            deviceName: `Client ${tc.via}`,
            via: tc.via,
          },
          pair.host,
        )
      }
      const openRes = (await pair.rpc('remoteDesktop.open', {
        mode: 'view',
        quality: 'auto',
      })) as { viewerId: string }
      const handle = bridge.viewerHandles.get(openRes.viewerId)!
      expect(handle.sentControls[0]).toMatchObject({
        type: 'session.start',
        viewerId: openRes.viewerId,
        transportHint: tc.expected,
      })
      pair.client.close()
    }

    // 2. Binary Data Lane paths via DataLaneRouter, including the paid relay tier.
    const router = new DataLaneRouter()
    const offLane = service.registerDataLane(router)

    const laneCases: Array<{
      viewerId: string
      via: 'direct' | 'relay'
      acceptVia?: 'p2p' | 'official-relay'
      expected: 'direct' | 'p2p' | 'relay'
    }> = [
      { viewerId: 'rd_lane_direct', via: 'direct', expected: 'direct' },
      { viewerId: 'rd_lane_p2p', via: 'direct', acceptVia: 'p2p', expected: 'p2p' },
      { viewerId: 'rd_lane_relay', via: 'relay', expected: 'relay' },
      { viewerId: 'rd_paid', via: 'relay', acceptVia: 'official-relay', expected: 'relay' },
    ]

    for (const [idx, tc] of laneCases.entries()) {
      const target: LaneTarget = {
        kind: 'plugin',
        pluginId: REMOTE_DESKTOP_ID,
        channel: REMOTE_DESKTOP_CONTROL_CHANNEL,
      }
      const device: PairedDevice = {
        id: `lane-dev-${idx}`.padEnd(32, '0'),
        publicKey: `pk-${idx}`,
        name: `Lane ${tc.expected}`,
        kind: 'desktop',
        platform: 'darwin',
        model: '',
        addedAt: 0,
        lastConnectedAt: Date.now(),
        account: null,
      }
      const noopStream: MuxStream = {
        id: idx + 10,
        target,
        sendCredit: 262_144,
        receiveWindow: 262_144,
        localEnded: false,
        remoteEnded: false,
        closed: false,
        done: Promise.resolve(),
        write: async () => {},
        end: async () => {},
        cancel: async () => {},
        consume: () => {},
        grantCredit: () => {},
        onData: () => () => {},
        onEnd: () => () => {},
        onClose: () => () => {},
      }
      const request = {
        streamId: idx + 10,
        device,
        via: tc.via,
        ...(tc.acceptVia ? { acceptVia: tc.acceptVia } : {}),
        viaMainRelay: false,
        viaOfficialRelay: tc.acceptVia === 'official-relay',
        target,
        meta: { viewerId: tc.viewerId, mode: 'view', quality: 'auto' },
        initWindow: 262_144,
        accept: () => noopStream,
        reject: (err?: PortError) => {
          throw new Error(`Unexpected lane reject (${tc.viewerId}): ${err?.message ?? 'unknown'}`)
        },
      }
      await router.dispatch(request)
      await router.dispatch({
        ...request,
        streamId: idx + 20,
        target: { ...target, channel: REMOTE_DESKTOP_VIDEO_CHANNEL },
      })
    }

    await new Promise((r) => setTimeout(r, 15))
    for (const tc of laneCases) {
      const handle = bridge.viewerHandles.get(tc.viewerId)!
      expect(handle).toBeDefined()
      expect(handle.sentControls[0]).toMatchObject({
        type: 'session.start',
        viewerId: tc.viewerId,
        transportHint: tc.expected,
      })
    }

    // 3. Cross-process binary Data Lane port bridge (`connectDataLanePort`).
    const lanePortMessages: unknown[] = []
    let closeLanePort: (() => void) | null = null
    const bridgePort: PortChannel<import('./host-service').RemoteDesktopLanePortMessage> = {
      send: (msg) => {
        lanePortMessages.push(msg)
      },
      onMessage: () => {},
      onClose: (cb) => {
        closeLanePort = cb
      },
      close: () => {
        closeLanePort?.()
      },
    }
    service.connectDataLanePort(
      { deviceId: 'bridge-dev-1', deviceName: 'Bridge P2P', via: 'p2p', role: 'owner' },
      REMOTE_DESKTOP_CONTROL_CHANNEL,
      { viewerId: 'rd_port_p2p', mode: 'view', quality: 'auto' },
      bridgePort,
    )
    await vi.waitFor(() => expect(lanePortMessages.length).toBeGreaterThanOrEqual(2))
    expect(lanePortMessages.slice(0, 2)).toEqual([
      { type: 'lane.ack', ok: true },
      { type: 'lane.data', data: expect.any(Uint8Array) },
    ])
    const handle = bridge.viewerHandles.get('rd_port_p2p')!
    expect(handle.sentControls).toEqual([])
    service.connectDataLanePort(
      { deviceId: 'bridge-dev-1', deviceName: 'Bridge P2P', via: 'p2p', role: 'owner' },
      REMOTE_DESKTOP_VIDEO_CHANNEL,
      { viewerId: 'rd_port_p2p' },
      {
        ...bridgePort,
        send: (msg) => {
          if (msg.type === 'lane.ack') lanePortMessages.push(msg, ...handle.sentControls)
        },
      },
    )
    await vi.waitFor(() => expect(handle.sentControls).toHaveLength(1))
    expect(lanePortMessages.slice(2)).toEqual([{ type: 'lane.ack', ok: true }])
    expect(handle.sentControls[0]).toMatchObject({
      type: 'session.start',
      viewerId: 'rd_port_p2p',
      transportHint: 'p2p',
    })

    offLane()
    await service.dispose()
  })
})

describe('Remote Desktop full-screen Agent vision mode (caller.kind = agent, #5904)', () => {
  const AGENT_CALLER = {
    sourceHostName: 'Office Mac',
    sourceSessionId: 'sess-agent-1',
    agentId: 'claude-code',
    agentName: 'Claude Code',
    sessionTitle: 'Fix Xcode',
  }

  function createAgentHarness(opts?: {
    platform?: 'darwin' | 'linux'
    enabled?: boolean
    computerUseEnabled?: boolean
    allowRemote?: boolean
    autoLockOnDisconnect?: boolean
    permissions?: { screenRecording: boolean; accessibility: boolean }
    idleMs?: number
    computerHold?: ComputerHold | null
  }) {
    const bridge = new MockPluginBridge()
    if (opts?.permissions) {
      bridge.state.permissions = { ...opts.permissions }
    }
    const settings: RemoteDesktopSettings = {
      ...DEFAULT_REMOTE_DESKTOP_SETTINGS,
      enabled: opts?.enabled ?? true,
      autoLockOnDisconnect: opts?.autoLockOnDisconnect ?? true,
    }
    let computerUseEnabled = opts?.computerUseEnabled ?? true
    let allowRemote = opts?.allowRemote ?? true
    let computerHold: ComputerHold | null = opts?.computerHold ?? null
    const indicators: (RemoteDesktopIndicatorState | null)[] = []
    const lockScreen = vi.fn()
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: opts?.platform ?? 'darwin',
      getSettings: () => settings,
      getComputerUseEnabled: () => computerUseEnabled,
      getAllowRemoteAgentAutomation: () => allowRemote,
      getHostName: () => 'Studio Mac',
      program: '/fake/rd-bin',
      getComputerHold: () => computerHold,
      bridge,
      onIndicatorChange: (state) => indicators.push(state),
      lockScreen,
      agentFrameTimeoutMs: 2_000,
      agentIdleReleaseMs: opts?.idleMs ?? 60_000,
    })

    const emitJpegOnKeyframe = (handle: MockViewerHandle, seq = 1, displayIndex = 0) => {
      const origSend = handle.sendControl
      handle.sendControl = async (msg) => {
        await origSend(msg)
        if (msg.type === 'video.requestKeyframe') {
          const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9])
          const packet = encodeRemoteDesktopVideoFrame({
            kind: 'jpeg',
            displayIndex,
            cursorIncluded: true,
            hardwareEncoded: false,
            seq,
            timestampUs: seq * 16_000,
            width: displayIndex === 0 ? 1280 : 1920,
            height: 800,
            payload: jpeg,
          })
          queueMicrotask(() => handle.emitVideo(packet))
        }
      }
    }

    return {
      bridge,
      service,
      settings,
      indicators,
      lockScreen,
      setAllowRemote: (v: boolean) => {
        allowRemote = v
      },
      setComputerUseEnabled: (v: boolean) => {
        computerUseEnabled = v
      },
      setComputerHold: (h: ComputerHold | null) => {
        computerHold = h
      },
      emitJpegOnKeyframe,
    }
  }

  const pausedWindow: ComputerHold = {
    sessionId: AGENT_CALLER.sourceSessionId,
    agentId: AGENT_CALLER.agentId,
    agentName: AGENT_CALLER.agentName,
    app: 'TextEdit',
    appPath: null,
    window: { pid: 10, id: 1, title: 'Example' },
    control: 'you',
    act: null,
  }

  it('rechecks a sleeping agent snapshot in the same turn without waking or sending input', async () => {
    const h = createAgentHarness()
    const wakeDisplay = vi.fn(() => true)
    const inspectDisplayState = vi.fn<() => 'active' | 'asleep'>(() => 'asleep')
    Object.assign(h.service, { wakeDisplay, inspectDisplayState, wakeRetryDelaysMs: [0] })
    const open = h.bridge.openViewerStreams.bind(h.bridge)
    h.bridge.openViewerStreams = async (params) => {
      const viewer = (await open(params)) as MockViewerHandle
      const send = viewer.sendControl
      viewer.sendControl = async (msg) => {
        await send(msg)
        if (msg.type !== 'video.requestKeyframe') return
        viewer.sendControl = send
        h.bridge.state.displays = []
        viewer.emitControl({ type: 'notice', code: 'permission_lost', message: '' })
      }
      return viewer
    }
    const snapshot = () =>
      h.service.handleAgentCall('local', AGENT_CALLER, 'computer_screen_snapshot', {})
    try {
      const interrupted = await snapshot()
      expect(interrupted.isError).toBe(true)
      expect(JSON.stringify(interrupted.content)).toMatch(/asleep/i)
      const handle = [...h.bridge.viewerHandles.values()][0]!
      h.emitJpegOnKeyframe(handle, 2)
      h.bridge.state.displays = structuredClone(TEST_DISPLAYS)
      h.bridge.events.emit('state', structuredClone(h.bridge.state))
      expect((await snapshot()).isError).toBe(true)
      inspectDisplayState.mockReturnValue('active')
      const action = await h.service.handleAgentCall('local', AGENT_CALLER, 'computer_screen_act', {
        action: 'click',
        x: 0.4,
        y: 0.6,
      })
      expect(action.isError).toBe(true)
      const recovered = await snapshot()
      expect(recovered.structuredContent?.display_index).toBe(0)
      expect(recovered.content).toContainEqual(expect.objectContaining({ type: 'image' }))
      expect([...h.bridge.viewerHandles.values()]).toEqual([handle])
      expect(handle.sentControls.filter((m) => m.type === 'input')).toEqual([])
      expect(wakeDisplay).not.toHaveBeenCalled()
    } finally {
      await h.service.dispose()
    }
  })

  it('ends an agent frame wait on capture failure without waking the display', async () => {
    const h = createAgentHarness()
    const wakeDisplay = vi.fn(() => true)
    Object.assign(h.service, {
      wakeDisplay,
      inspectDisplayState: () => 'asleep',
      wakeRetryDelaysMs: [0],
    })
    const click = () =>
      h.service.handleAgentCall('local', AGENT_CALLER, 'computer_screen_act', {
        action: 'click',
        x: 0.4,
        y: 0.6,
      })
    try {
      await click()
      const [id, handle] = [...h.bridge.viewerHandles.entries()][0]!
      vi.useFakeTimers()
      handle.emitControl({ type: 'notice', code: 'display_waiting', message: '' })
      await vi.advanceTimersByTimeAsync(9000)
      const picture = h.service['agentByViewerId'].get(id)!.picture
      const waiter = picture.wait()
      const rejected = vi.fn()
      void waiter.frame.catch(rejected)
      await vi.advanceTimersByTimeAsync(1000)
      expect(rejected).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringMatching(/capture/i) }),
      )
      h.bridge.state.displays = []
      handle.emitControl({ type: 'notice', code: 'permission_lost', message: '' })
      await vi.advanceTimersByTimeAsync(0)
      const action = click()
      await vi.advanceTimersByTimeAsync(10)
      expect(wakeDisplay).not.toHaveBeenCalled()
      expect((await action).isError).toBe(true)
    } finally {
      vi.useRealTimers()
      await h.service.dispose()
    }
  })

  it('honors a paused window even after the phone leaves and its control port closes', async () => {
    const h = createAgentHarness({ computerHold: pausedWindow, platform: 'linux' })
    const click = () =>
      h.service.handleAgentCall('local', AGENT_CALLER, 'computer_screen_act', {
        action: 'click',
        x: 0.4,
        y: 0.6,
      })
    try {
      expect((await click()).structuredContent?.code).toBe('busy')
      const snap = await h.service.handleAgentCall(
        'local',
        AGENT_CALLER,
        'computer_screen_snapshot',
        {},
      )
      expect(snap.structuredContent?.code).toBe('busy')
      expect(h.bridge.runState.state).toBe('off')

      h.setComputerHold({ ...pausedWindow, control: 'agent' })
      expect((await click()).isError).toBeUndefined()
      const viewer = [...h.bridge.viewerHandles.values()][0]!
      h.setComputerHold(pausedWindow)
      expect((await click()).structuredContent?.code).toBe('busy')
      expect(viewer.sentControls.filter((event) => event.type === 'input')).toHaveLength(1)
    } finally {
      await h.service.dispose()
    }
  })

  it('keeps the modifier map of an agent off when settings change', async () => {
    const h = createAgentHarness()
    try {
      const click = { action: 'click', x: 0.4, y: 0.6 }
      await h.service.handleAgentCall('local', AGENT_CALLER, 'computer_screen_act', click)
      const [viewer] = h.bridge.viewerHandles.values()
      h.service.onSettingsChanged({ ...h.settings, autoLockOnDisconnect: false })
      expect(modifierMaps(viewer!)).toEqual([])
    } finally {
      await h.service.dispose()
    }
  })

  it('rechecks a window pause after asynchronous setup and before each screen input', async () => {
    const h = createAgentHarness({ platform: 'linux' })
    const open = h.bridge.openViewerStreams.bind(h.bridge)
    h.bridge.openViewerStreams = async (params) => {
      const viewer = (await open(params)) as MockViewerHandle
      const send = viewer.sendControl
      viewer.sendControl = async (event) => {
        await send(event)
        if (event.type === 'session.start' || event.type === 'input')
          h.setComputerHold(pausedWindow)
      }
      return viewer
    }
    const drag = () =>
      h.service.handleAgentCall('local', AGENT_CALLER, 'computer_screen_act', {
        action: 'drag',
        x: 0.1,
        y: 0.2,
        to_x: 0.4,
        to_y: 0.6,
      })
    try {
      expect((await drag()).structuredContent?.code).toBe('busy')
      const viewer = [...h.bridge.viewerHandles.values()][0]!
      expect(viewer.sentControls.some((event) => event.type === 'input')).toBe(false)
      h.setComputerHold({ ...pausedWindow, control: 'agent' })
      expect((await drag()).structuredContent?.code).toBe('busy')
      expect(viewer.sentControls.filter((event) => event.type === 'input')).toHaveLength(1)
    } finally {
      await h.service.dispose()
    }
  })

  it('stops an on-demand capture if a user takes the window during unpause', async () => {
    const h = createAgentHarness({ platform: 'linux' })
    const open = h.bridge.openViewerStreams.bind(h.bridge)
    h.bridge.openViewerStreams = async (params) => {
      const viewer = (await open(params)) as MockViewerHandle
      h.emitJpegOnKeyframe(viewer)
      const send = viewer.sendControl
      viewer.sendControl = async (event) => {
        await send(event)
        if (event.type === 'video.pause' && !event.paused) h.setComputerHold(pausedWindow)
      }
      return viewer
    }
    try {
      const result = await h.service.handleAgentCall(
        'local',
        AGENT_CALLER,
        'computer_screen_snapshot',
        {},
      )
      expect(result.structuredContent?.code).toBe('busy')
      const viewer = [...h.bridge.viewerHandles.values()][0]!
      expect(viewer.sentControls.some((event) => event.type === 'video.requestKeyframe')).toBe(
        false,
      )
      expect(viewer.sentControls.at(-1)).toMatchObject({ type: 'video.pause', paused: true })
    } finally {
      await h.service.dispose()
    }
  })

  it('enforces local-only allowRemoteAgentAutomation switch, Bot refusal, permissions, and Remote Desktop enabled gate', async () => {
    const offSwitch = createAgentHarness({ allowRemote: false })
    const resOff = await offSwitch.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(resOff.isError).toBe(true)
    expect(resOff.structuredContent?.code).toBe('unavailable')
    expect(String(resOff.structuredContent?.message ?? '')).toMatch(/Remote Agent automation/i)

    const botRes = await createAgentHarness({ allowRemote: true }).service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
      'bot',
    )
    expect(botRes.isError).toBe(true)
    expect(botRes.structuredContent?.code).toBe('unavailable')

    const disabledRd = createAgentHarness({ enabled: false, allowRemote: true })
    const resDisabled = await disabledRd.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(resDisabled.isError).toBe(true)
    expect(resDisabled.structuredContent?.code).toBe('unavailable')

    const noPerm = createAgentHarness({
      allowRemote: true,
      permissions: { screenRecording: false, accessibility: true },
    })
    const resPerm = await noPerm.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(resPerm.isError).toBe(true)
    expect(String(resPerm.structuredContent?.message ?? '')).toMatch(/Screen Recording/i)

    await offSwitch.service.dispose()
    await disabledRd.service.dispose()
    await noPerm.service.dispose()
  })

  it.each(['missing display', 'index only'])(
    'checks the requested display before the first agent click (%s)',
    async (scenario) => {
      const h = createAgentHarness({ platform: 'linux' })
      const missing = scenario === 'missing display'
      h.bridge.state.version = '1.1.5'
      h.bridge.state.displays = missing ? [TEST_DISPLAYS[0]!] : []
      try {
        const result = await h.service.handleAgentCall(
          'dev-office',
          AGENT_CALLER,
          'computer_screen_act',
          { display_index: 1, action: 'click', x: 0.4, y: 0.6 },
        )
        const handle = [...h.bridge.viewerHandles.values()][0]
        const sent = handle?.sentControls.filter((msg) => msg.type === 'input') ?? []
        if (missing) {
          expect(result.isError).toBe(true)
          expect(sent).toEqual([])
        } else {
          expect(result.structuredContent).toMatchObject({ ok: true, display_index: 1 })
          expect(sent).toHaveLength(1)
        }
      } finally {
        await h.service.dispose()
      }
    },
  )

  it.each([
    'late frame',
    'failed selection',
    'replaced during capture',
    'replaced before click',
    'removed before click',
  ])(
    'keeps agent clicks and screenshots on their intended display with helper 1.1.5 (%s)',
    async (scenario) => {
      const h = createAgentHarness()
      h.bridge.state.version = '1.1.5'
      const open = h.bridge.openViewerStreams.bind(h.bridge)
      let send!: MockViewerHandle['sendControl']
      h.bridge.openViewerStreams = async (params) => {
        const handle = (await open(params)) as MockViewerHandle
        send = handle.sendControl
        h.emitJpegOnKeyframe(handle)
        return handle
      }
      try {
        const snapshot = () =>
          h.service.handleAgentCall('dev-office', AGENT_CALLER, 'computer_screen_snapshot', {})
        expect((await snapshot()).structuredContent?.display_index).toBe(0)
        const handle = [...h.bridge.viewerHandles.values()][0]!
        const replaceDisplay = () => {
          const displays = [{ ...TEST_DISPLAYS[0]!, id: 42 }, TEST_DISPLAYS[1]!]
          h.bridge.state.displays = displays
          handle.emitControl({ type: 'displays.changed', activeDisplayIndex: 0, displays })
        }
        let fail = scenario === 'failed selection'
        handle.sendControl = async (msg) => {
          if (fail && msg.type === 'session.selectDisplay') {
            fail = false
            throw new Error('Display switch failed')
          }
          if (scenario === 'replaced during capture' && msg.type === 'video.requestKeyframe') {
            replaceDisplay()
          }
          await send(msg)
        }
        h.emitJpegOnKeyframe(handle, 2)
        if (scenario === 'replaced during capture') {
          // The capture in flight belongs to the monitor that just left index zero.
          const result = await snapshot()
          expect(result.content.some((part) => part.type === 'image')).toBe(false)
          return
        }
        if (scenario === 'replaced before click' || scenario === 'removed before click') {
          const click = (index = 0) =>
            h.service.handleAgentCall('dev-office', AGENT_CALLER, 'computer_screen_act', {
              display_index: index,
              action: 'click',
              x: 0.4,
              y: 0.6,
            })
          const removed = scenario === 'removed before click'
          if (removed) {
            const displays = [TEST_DISPLAYS[1]!]
            h.bridge.state.displays = displays
            handle.emitControl({ type: 'displays.changed', activeDisplayIndex: 1, displays })
          } else replaceDisplay()
          expect((await click()).isError).toBe(true)
          expect(handle.sentControls.some((msg) => msg.type === 'input')).toBe(false)
          if (!removed) expect((await snapshot()).structuredContent?.display_index).toBe(0)
          expect((await click(removed ? 1 : 0)).isError).toBeUndefined()
          expect(handle.sentControls.filter((msg) => msg.type === 'input')).toHaveLength(1)
          return
        }
        // The old stream's JPEG reaches the host before the first JPEG of display one.
        h.emitJpegOnKeyframe(handle, 3, 1)
        const result = await h.service.handleAgentCall(
          'dev-office',
          AGENT_CALLER,
          'computer_screen_act',
          { display_index: 1, action: 'click', x: 0.4, y: 0.6, include_screenshot: true },
        )
        if (scenario === 'failed selection') {
          expect(handle.sentControls.some((msg) => msg.type === 'input')).toBe(false)
          expect(result.isError).toBe(true)
          const retry = await h.service.handleAgentCall(
            'dev-office',
            AGENT_CALLER,
            'computer_screen_act',
            { display_index: 1, action: 'click', x: 0.4, y: 0.6 },
          )
          expect(retry.isError).toBeUndefined()
          expect(handle.sentControls).toContainEqual({
            type: 'session.selectDisplay',
            displayIndex: 1,
          })
        } else {
          expect(result.structuredContent).toMatchObject({ display_index: 1, width: 1920 })
        }
      } finally {
        await h.service.dispose()
      }
    },
  )

  it('uses the same cover-aware helper for full-display agent snapshots', async () => {
    const h = createAgentHarness()
    h.settings.privacyScreen = true
    const set = vi.fn()
    Object.assign(h.bridge, { cover: { set } })
    const open = h.bridge.openViewerStreams.bind(h.bridge)
    h.bridge.openViewerStreams = async (params) => {
      const handle = (await open(params)) as MockViewerHandle
      h.emitJpegOnKeyframe(handle)
      return handle
    }
    try {
      const result = await h.service.handleAgentCall(
        'dev-office',
        AGENT_CALLER,
        'computer_screen_snapshot',
        {},
      )
      expect(result.content).toContainEqual(
        expect.objectContaining({ type: 'image', mimeType: 'image/jpeg' }),
      )
      const [handle] = h.bridge.viewerHandles.values()
      expect(handle!.sentControls).toContainEqual(
        expect.objectContaining({ type: 'video.requestKeyframe' }),
      )
      expect(set).not.toHaveBeenCalled()
    } finally {
      await h.service.dispose()
    }
  })

  it('captures on-demand JPEG snapshots with immediate pause, injects actions, blocks dangerous shortcuts, and exposes indicator metadata', async () => {
    const h = createAgentHarness({ allowRemote: true, autoLockOnDisconnect: true })
    const origOpen = h.bridge.openViewerStreams.bind(h.bridge)
    h.bridge.openViewerStreams = async (params) => {
      const handle = (await origOpen(params)) as MockViewerHandle
      h.emitJpegOnKeyframe(handle, 7)
      return handle
    }

    const snap = await h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(snap.isError).toBeUndefined()
    expect(snap.content).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'image', mimeType: 'image/jpeg' })]),
    )
    expect(snap.structuredContent).toMatchObject({
      display_index: 0,
      width: 1280,
      height: 800,
      coord_space: 'normalized_0_to_1',
    })
    expect(snap.hold).toMatchObject({
      surface: 'screen',
      control: 'agent',
      action: 'read',
    })

    // On-demand capture unpauses -> requests keyframe -> acks -> immediately pauses to 0% idle capture.
    const viewerHandle = [...h.bridge.viewerHandles.values()][0]!
    expect(viewerHandle.sentControls.map((c) => c.type)).toContain('video.requestKeyframe')
    expect(viewerHandle.sentControls.map((c) => c.type)).toContain('video.ack')
    const pauseEvents = viewerHandle.sentControls.filter(
      (c): c is Extract<RemoteDesktopHostToPluginControl, { type: 'video.pause' }> =>
        c.type === 'video.pause',
    )
    expect(pauseEvents.at(-1)?.paused).toBe(true)

    // Top indicator & status name both Agent and source host.
    expect(h.service.getIndicatorState()).toMatchObject({
      mode: 'control',
      agentName: 'Claude Code',
      sourceHostName: 'Office Mac',
    })
    expect(h.service.getStatus().agentOperator).toMatchObject({
      agentName: 'Claude Code',
      sourceHostName: 'Office Mac',
    })

    // Outgoing targetHostName hold on getComputerHold does NOT count as a local target-host operator.
    h.setComputerHold({
      sessionId: 'outgoing-1',
      agentId: 'codex',
      agentName: 'Codex',
      app: 'Studio Display',
      appPath: null,
      control: 'agent',
      act: null,
      window: null,
      targetHostName: 'Another Mac',
    })
    expect(h.service.getStatus().agentOperator?.agentName).toBe('Claude Code')

    // Click action injects normalized mouseButton event and updates hold.act.
    const act = await h.service.handleAgentCall('dev-office', AGENT_CALLER, 'computer_screen_act', {
      action: 'click',
      x: 0.4,
      y: 0.6,
    })
    expect(act.isError).toBeUndefined()
    expect(act.hold?.act).toMatchObject({ kind: 'click', x: 0.4, y: 0.6 })
    expect(viewerHandle.sentControls).toContainEqual({
      type: 'input',
      event: { kind: 'mouseButton', button: 'left', action: 'click', x: 0.4, y: 0.6 },
    })

    // Dangerous shortcut is blocked cleanly before reaching plugin input.
    const refused = await h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_act',
      { action: 'key', key: 'q', modifiers: ['cmd'] },
    )
    expect(refused.isError).toBe(true)
    expect(refused.structuredContent?.code).toBe('blocked')

    // Live switch revocation closes cross-host Agent viewer immediately and NEVER locks the screen.
    h.setAllowRemote(false)
    h.service.onComputerUseSettingsChanged({
      ...DEFAULT_SETTINGS.computerUse,
      allowRemoteAgentAutomation: false,
    })
    await Promise.resolve()
    expect(h.service.getIndicatorState()).toBeNull()
    expect(h.lockScreen).not.toHaveBeenCalled()

    await h.service.dispose()
  })

  it('keeps control with an Agent whose viewer its own device says it replaces', async () => {
    const h = createAgentHarness({ allowRemote: true })
    const origOpen = h.bridge.openViewerStreams.bind(h.bridge)
    h.bridge.openViewerStreams = async (params) => {
      const handle = (await origOpen(params)) as MockViewerHandle
      h.emitJpegOnKeyframe(handle, 1)
      return handle
    }
    await h.service.handleAgentCall('dev-office', AGENT_CALLER, 'computer_screen_snapshot', {})
    const holder = h.service.getStatus().activeController
    expect(holder).not.toBeNull()

    const port = createMemoryPortPair()
    h.service.connectRemotePort(
      { deviceId: 'dev-office', deviceName: 'Office Mac', via: 'direct', role: 'owner' },
      port.host,
    )
    const params = { mode: 'control', replaces: holder!.viewerId }
    expect(await port.rpc('remoteDesktop.open', params)).toMatchObject({ mode: 'view' })
    expect(h.service.getStatus().activeController).toEqual(holder)
    await h.service.dispose()
  })

  it('shares the single-controller mutex with human Remote Desktop viewers and supports ask_user + hand-back (#5904)', async () => {
    const h = createAgentHarness({ allowRemote: true, autoLockOnDisconnect: true })
    const origOpen = h.bridge.openViewerStreams.bind(h.bridge)
    h.bridge.openViewerStreams = async (params) => {
      const handle = (await origOpen(params)) as MockViewerHandle
      h.emitJpegOnKeyframe(handle, 1)
      return handle
    }

    // 1. Human controller opens first -> Agent call is blocked with busy.
    const humanPort = createMemoryPortPair()
    h.service.connectRemotePort(
      { deviceId: 'dev-human', deviceName: 'iPad Pro', via: 'direct', role: 'owner' },
      humanPort.host,
    )
    const humanOpen = (await humanPort.rpc('remoteDesktop.open', {
      mode: 'control',
      codec: 'jpeg',
      quality: 'auto',
    })) as { viewerId: string; mode: string }
    expect(humanOpen.mode).toBe('control')

    const blockedByHuman = await h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(blockedByHuman.isError).toBe(true)
    expect(blockedByHuman.structuredContent?.code).toBe('busy')
    expect(String(blockedByHuman.structuredContent?.message ?? '')).toContain('iPad Pro')

    // Human drops to read-only view -> Agent can now acquire control.
    await humanPort.rpc('remoteDesktop.setMode', { viewerId: humanOpen.viewerId, mode: 'view' })
    const snapOk = await h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(snapOk.isError).toBeUndefined()

    // 2. Human clicks Take over -> atomically demotes Agent to paused (`you`), holding next Agent call until hand-back.
    const taken = (await humanPort.rpc('remoteDesktop.takeOver', {
      viewerId: humanOpen.viewerId,
    })) as { mode: string }
    expect(taken.mode).toBe('control')

    let actResolved = false
    const pendingAct = h.service
      .handleAgentCall('dev-office', AGENT_CALLER, 'computer_screen_act', {
        action: 'move',
        x: 0.5,
        y: 0.5,
      })
      .then((res) => {
        actResolved = true
        return res
      })
    await Promise.resolve()
    await Promise.resolve()
    expect(actResolved).toBe(false)

    // Human drops back to view & hands back -> pending Agent action resumes and succeeds.
    await humanPort.rpc('remoteDesktop.setMode', { viewerId: humanOpen.viewerId, mode: 'view' })
    h.service.handleAgentControl('dev-office', AGENT_CALLER.sourceSessionId, 'hand-back')
    const resumedAct = await pendingAct
    expect(resumedAct.isError).toBeUndefined()

    // 3. Agent calls action='ask_user' -> releases mutex so human can control, then resolves on hand-back ('done').
    const askPromise = h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_act',
      {
        action: 'ask_user',
        step: 'sign_in',
        reason: 'Please enter your macOS password.',
        target: 'System Settings',
      },
    )
    await vi.waitFor(() => expect(h.service.getStatus().activeController).toBeNull())
    h.service.handleAgentControl('dev-office', AGENT_CALLER.sourceSessionId, 'hand-back')
    const askRes = await askPromise
    expect(askRes.isError).toBeUndefined()
    expect(askRes.structuredContent).toMatchObject({ ok: true, outcome: 'done' })

    // Releasing Agent never triggers autoLockOnDisconnect.
    h.service.handleAgentControl('dev-office', AGENT_CALLER.sourceSessionId, 'release')
    await humanPort.rpc('remoteDesktop.close', { viewerId: humanOpen.viewerId })
    await h.service.dispose()
  })

  it('forwards input.releaseAll to >= 1.1.1 plugins on Data Lane & RPC, blocks read-only viewers, and degrades safely on <= 1.1.0 plugins', async () => {
    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const device: PairedDevice = {
      id: 'device-release-ctrl',
      publicKey: 'pub-release-ctrl',
      name: 'MacBook Pro',
      kind: 'desktop',
      platform: 'darwin',
      model: 'MacBookPro',
      addedAt: 0,
      lastConnectedAt: 0,
      account: null,
    }
    const readOnlyDevice: PairedDevice = {
      ...device,
      id: 'device-release-view',
      publicKey: 'pub-release-view',
      name: 'iPad Viewer',
    }

    const createMockStream = (id: number, target: LaneTarget) => {
      const dataListeners = new Set<(chunk: Uint8Array) => void>()
      const closeListeners = new Set<() => void>()
      const stream: MuxStream = {
        id,
        target,
        sendCredit: 262_144,
        receiveWindow: 262_144,
        localEnded: false,
        remoteEnded: false,
        closed: false,
        done: Promise.resolve(),
        write: async () => {},
        end: async () => {},
        cancel: async () => {
          ;(stream as { closed: boolean }).closed = true
          for (const l of [...closeListeners]) l()
        },
        consume: () => {},
        grantCredit: () => {},
        onData: (l) => {
          dataListeners.add(l)
          return () => dataListeners.delete(l)
        },
        onEnd: () => () => {},
        onClose: (l) => {
          closeListeners.add(l)
          return () => closeListeners.delete(l)
        },
      }
      return {
        stream,
        pushInbound(bytes: Uint8Array) {
          for (const l of [...dataListeners]) l(bytes)
        },
      }
    }

    // 1. Plugin >= 1.1.1: Data Lane `input.releaseAll` and RPC `remoteDesktop.releaseAll` forward
    // `{ type: 'input.releaseAll' }` for active controllers and drop calls from read-only viewers.
    const modernBridge = new MockPluginBridge()
    modernBridge.state.version = '1.1.1'
    const modernService = new RemoteDesktopHostService({
      supported: true,
      platform: 'win32',
      getSettings: () => settings,
      program: '/fake/bin',
      bridge: modernBridge,
    })
    const router = new DataLaneRouter()
    const unregister = modernService.registerDataLane(router)
    const ctrlTarget: LaneTarget = {
      kind: 'plugin',
      pluginId: REMOTE_DESKTOP_ID,
      channel: REMOTE_DESKTOP_CONTROL_CHANNEL,
    }

    const ctrlStream = createMockStream(1, ctrlTarget)
    await router.dispatch({
      streamId: 1,
      device,
      via: 'direct',
      acceptVia: 'direct',
      viaMainRelay: false,
      viaOfficialRelay: false,
      target: ctrlTarget,
      meta: { viewerId: 'rd_ctrl_modern', mode: 'control', codec: 'h264' },
      initWindow: 262_144,
      accept: () => ctrlStream.stream,
      reject: (err) => {
        throw new Error(`Unexpected reject: ${err?.message ?? 'unknown'}`)
      },
    })

    const viewStream = createMockStream(2, ctrlTarget)
    await router.dispatch({
      streamId: 2,
      device: readOnlyDevice,
      via: 'direct',
      acceptVia: 'direct',
      viaMainRelay: false,
      viaOfficialRelay: false,
      target: ctrlTarget,
      meta: { viewerId: 'rd_view_modern', mode: 'view', codec: 'h264' },
      initWindow: 262_144,
      accept: () => viewStream.stream,
      reject: (err) => {
        throw new Error(`Unexpected reject: ${err?.message ?? 'unknown'}`)
      },
    })
    await new Promise((r) => setTimeout(r, 15))

    const ctrlHandle = modernBridge.viewerHandles.get('rd_ctrl_modern')!
    const viewHandle = modernBridge.viewerHandles.get('rd_view_modern')!

    // Read-only viewer cannot trigger input.releaseAll.
    viewStream.pushInbound(encodeRemoteDesktopControlMessage({ type: 'input.releaseAll' }))
    // Active controller forwards input.releaseAll to the >= 1.1.1 plugin.
    ctrlStream.pushInbound(encodeRemoteDesktopControlMessage({ type: 'input.releaseAll' }))
    await new Promise((r) => setTimeout(r, 15))

    expect(viewHandle.sentControls.some((c) => c.type === 'input.releaseAll')).toBe(false)
    expect(ctrlHandle.sentControls).toContainEqual({ type: 'input.releaseAll' })

    // Local RPC `remoteDesktop.releaseAll` also forwards on >= 1.1.1 and enforces ownership.
    const localPort = createMemoryPortPair()
    modernService.connectLocalPort(localPort.host)
    const opened = (await localPort.rpc('remoteDesktop.open', {
      mode: 'control',
      takeOver: true,
    })) as { viewerId: string }
    const localHandle = modernBridge.viewerHandles.get(opened.viewerId)!
    await localPort.rpc('remoteDesktop.releaseAll', { viewerId: opened.viewerId })
    expect(localHandle.sentControls).toContainEqual({ type: 'input.releaseAll' })

    unregister()
    await modernService.dispose()

    // 2. Legacy plugin (1.1.0): NEVER sends unknown `input.releaseAll` over `rd/control`
    // (which would cancel the stream on <= 1.1.0), and instead synthesizes key-ups for any
    // host-tracked pressed keys on releaseAll and mode switch / disconnect.
    const legacyBridge = new MockPluginBridge()
    legacyBridge.state.version = '1.1.0'
    const legacyService = new RemoteDesktopHostService({
      supported: true,
      platform: 'win32',
      getSettings: () => settings,
      program: '/fake/bin',
      bridge: legacyBridge,
    })
    const legacyRouter = new DataLaneRouter()
    const unregisterLegacy = legacyService.registerDataLane(legacyRouter)

    const legacyCtrl = createMockStream(10, ctrlTarget)
    await legacyRouter.dispatch({
      streamId: 10,
      device,
      via: 'direct',
      acceptVia: 'direct',
      viaMainRelay: false,
      viaOfficialRelay: false,
      target: ctrlTarget,
      meta: { viewerId: 'rd_ctrl_legacy', mode: 'control', codec: 'h264' },
      initWindow: 262_144,
      accept: () => legacyCtrl.stream,
      reject: (err) => {
        throw new Error(`Unexpected reject: ${err?.message ?? 'unknown'}`)
      },
    })
    await new Promise((r) => setTimeout(r, 15))

    const legacyHandle = legacyBridge.viewerHandles.get('rd_ctrl_legacy')!
    legacyCtrl.pushInbound(
      encodeRemoteDesktopControlMessage({
        type: 'input',
        event: { kind: 'key', code: 'ShiftLeft', action: 'down', modifiers: ['shift'] },
      }),
    )
    legacyCtrl.pushInbound(
      encodeRemoteDesktopControlMessage({
        type: 'input',
        event: { kind: 'key', code: 'KeyA', action: 'down', modifiers: ['shift'] },
      }),
    )
    legacyCtrl.pushInbound(encodeRemoteDesktopControlMessage({ type: 'input.releaseAll' }))
    await new Promise((r) => setTimeout(r, 15))

    expect(legacyHandle.sentControls.some((c) => c.type === 'input.releaseAll')).toBe(false)
    expect(
      legacyHandle.sentControls.flatMap((m) =>
        m.type === 'input' && m.event.kind === 'key' ? [m.event.action] : [],
      ),
    ).toEqual(['down', 'down', 'up', 'up'])
    const releaseUps = legacyHandle.sentControls.filter(
      (c) => c.type === 'input' && c.event.kind === 'key' && c.event.action === 'up',
    )
    expect(releaseUps).toEqual([
      { type: 'input', event: { kind: 'key', code: 'KeyA', action: 'up', modifiers: [] } },
      { type: 'input', event: { kind: 'key', code: 'ShiftLeft', action: 'up', modifiers: [] } },
    ])

    // Abrupt mode switch to 'view' on a legacy plugin also flushes remaining pressed keys first.
    legacyCtrl.pushInbound(
      encodeRemoteDesktopControlMessage({
        type: 'input',
        event: { kind: 'key', code: 'ControlLeft', action: 'down', modifiers: ['ctrl'] },
      }),
    )
    legacyCtrl.pushInbound(
      encodeRemoteDesktopControlMessage({ type: 'session.setMode', mode: 'view' }),
    )
    await new Promise((r) => setTimeout(r, 15))

    const ctrlUpIdx = legacyHandle.sentControls.findIndex(
      (c) =>
        c.type === 'input' &&
        c.event.kind === 'key' &&
        c.event.code === 'ControlLeft' &&
        c.event.action === 'up',
    )
    const viewModeIdx = legacyHandle.sentControls.findIndex(
      (c) => c.type === 'session.setMode' && c.mode === 'view',
    )
    expect(ctrlUpIdx).toBeGreaterThan(-1)
    expect(viewModeIdx).toBeGreaterThan(ctrlUpIdx)
    expect(legacyHandle.sentControls.some((c) => c.type === 'input.releaseAll')).toBe(false)

    unregisterLegacy()
    await legacyService.dispose()
  })

  it('drops a key-down still waiting for a handoff when the viewer releases its keys', async () => {
    const { bridge, service, setComputerHold } = createAgentHarness({ platform: 'darwin' })
    bridge.state.version = '1.1.2'
    const port = createMemoryPortPair()
    service.connectLocalPort(port.host)
    try {
      const { viewerId } = (await port.rpc('remoteDesktop.open', { mode: 'control' })) as {
        viewerId: string
      }
      const handle = bridge.viewerHandles.get(viewerId)!
      setComputerHold({ ...pausedWindow, control: 'agent' })
      const down = port.rpc('remoteDesktop.input', {
        viewerId,
        event: { kind: 'key', code: 'MetaLeft', action: 'down', modifiers: ['meta'] },
      })
      await port.rpc('remoteDesktop.releaseAll', { viewerId })
      await down
      expect(handle.sentControls).toContainEqual({ type: 'input.releaseAll' })
      expect(handle.sentControls.some((message) => message.type === 'input')).toBe(false)
    } finally {
      await service.dispose()
    }
  })

  it.each(['releaseAll', 'pause', 'demote', 'close'])(
    'releases held keys on macOS before %s with plugin 1.1.2',
    async (boundary) => {
      const { bridge, service } = createAgentHarness({ platform: 'darwin' })
      bridge.state.version = '1.1.2'
      const port = createMemoryPortPair()
      service.connectLocalPort(port.host)
      try {
        const { viewerId } = (await port.rpc('remoteDesktop.open', { mode: 'control' })) as {
          viewerId: string
        }
        const handle = bridge.viewerHandles.get(viewerId)!
        const close = vi.spyOn(handle, 'close')
        const send = vi.spyOn(handle, 'sendControl')
        for (const code of ['MetaLeft', 'KeyB', 'KeyA', 'KeyA']) {
          await port.rpc('remoteDesktop.input', {
            viewerId,
            event: { kind: 'key', code, action: 'down', modifiers: ['meta'] },
          })
        }
        await port.rpc('remoteDesktop.input', {
          viewerId,
          event: { kind: 'key', code: 'KeyB', action: 'up', modifiers: ['meta'] },
        })
        send.mockClear()
        if (boundary === 'demote') {
          await service.demoteActiveControllerToReadOnly()
        } else if (boundary === 'pause') {
          await port.rpc('remoteDesktop.pause', { viewerId, paused: true })
        } else {
          await port.rpc(`remoteDesktop.${boundary}`, { viewerId })
        }

        expect(send.mock.calls.slice(0, 2).map(([message]) => message)).toEqual([
          { type: 'input', event: { kind: 'key', code: 'KeyA', action: 'up', modifiers: [] } },
          { type: 'input', event: { kind: 'key', code: 'MetaLeft', action: 'up', modifiers: [] } },
        ])
        if (boundary === 'close') {
          expect(send.mock.invocationCallOrder[1]).toBeLessThan(close.mock.invocationCallOrder[0]!)
        }
        await service.disconnectAll()
        expect(send.mock.calls.filter(([m]) => m.type === 'input')).toHaveLength(2)
      } finally {
        await service.dispose()
      }
    },
  )

  it('releases non-modifier keys before modifiers even when a modifier was pressed last', async () => {
    const { bridge, service } = createAgentHarness({ platform: 'darwin' })
    bridge.state.version = '1.1.2'
    const port = createMemoryPortPair()
    service.connectLocalPort(port.host)
    try {
      const { viewerId } = (await port.rpc('remoteDesktop.open', { mode: 'control' })) as {
        viewerId: string
      }
      const handle = bridge.viewerHandles.get(viewerId)!
      for (const code of ['KeyA', 'ShiftLeft', 'KeyB', 'MetaLeft']) {
        await port.rpc('remoteDesktop.input', {
          viewerId,
          event: { kind: 'key', code, action: 'down', modifiers: [] },
        })
      }
      handle.sentControls.length = 0
      await port.rpc('remoteDesktop.releaseAll', { viewerId })

      expect([...handle.sentControls]).toEqual([
        { type: 'input', event: { kind: 'key', code: 'KeyB', action: 'up', modifiers: [] } },
        { type: 'input', event: { kind: 'key', code: 'KeyA', action: 'up', modifiers: [] } },
        { type: 'input', event: { kind: 'key', code: 'MetaLeft', action: 'up', modifiers: [] } },
        { type: 'input', event: { kind: 'key', code: 'ShiftLeft', action: 'up', modifiers: [] } },
        { type: 'input.releaseAll' },
      ])
    } finally {
      await service.dispose()
    }
  })

  describe('FIFO plugin control ordering across concurrent handlers', () => {
    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const ctrlTarget: LaneTarget = {
      kind: 'plugin',
      pluginId: REMOTE_DESKTOP_ID,
      channel: REMOTE_DESKTOP_CONTROL_CHANNEL,
    }
    const videoTarget: LaneTarget = {
      kind: 'plugin',
      pluginId: REMOTE_DESKTOP_ID,
      channel: REMOTE_DESKTOP_VIDEO_CHANNEL,
    }
    const baseDevice: PairedDevice = {
      id: 'device-order-ctrl',
      publicKey: 'pub-order-ctrl',
      name: 'MacBook Pro',
      kind: 'desktop',
      platform: 'darwin',
      model: 'MacBookPro',
      addedAt: 0,
      lastConnectedAt: 0,
      account: null,
    }

    const createMockStream = (id: number, target: LaneTarget = ctrlTarget) => {
      const dataListeners = new Set<(chunk: Uint8Array) => void>()
      const closeListeners = new Set<() => void>()
      const outbound: RemoteDesktopHostToViewerControl[] = []
      const decoder = new RemoteDesktopControlDecoder()
      const stream: MuxStream = {
        id,
        target,
        sendCredit: 262_144,
        receiveWindow: 262_144,
        localEnded: false,
        remoteEnded: false,
        closed: false,
        done: Promise.resolve(),
        write: async (bytes) => {
          const decoded = decoder.push(bytes)
          if (decoded.ok) {
            for (const msg of decoded.messages) {
              outbound.push(msg as RemoteDesktopHostToViewerControl)
            }
          }
        },
        end: async () => {},
        cancel: async () => {
          ;(stream as { closed: boolean }).closed = true
          for (const l of [...closeListeners]) l()
        },
        consume: () => {},
        grantCredit: () => {},
        onData: (l) => {
          dataListeners.add(l)
          return () => dataListeners.delete(l)
        },
        onEnd: () => () => {},
        onClose: (l) => {
          closeListeners.add(l)
          return () => closeListeners.delete(l)
        },
      }
      return {
        stream,
        outbound,
        pushChunk(...messages: Array<Record<string, unknown>>) {
          const chunk = Buffer.concat(
            messages.map((m) => encodeRemoteDesktopControlMessage(m as never)),
          )
          for (const l of [...dataListeners]) l(chunk)
        },
      }
    }

    const openHarness = async (platform: NodeJS.Platform, withSecondViewer = false) => {
      const bridge = new MockPluginBridge()
      bridge.state.version = '1.1.2'
      const service = new RemoteDesktopHostService({
        supported: true,
        platform,
        getSettings: () => settings,
        program: '/fake/bin',
        bridge,
      })
      const router = new DataLaneRouter()
      const unregister = service.registerDataLane(router)
      const ctrl = createMockStream(1)
      await router.dispatch({
        streamId: 1,
        device: baseDevice,
        via: 'direct',
        acceptVia: 'direct',
        viaMainRelay: false,
        viaOfficialRelay: false,
        target: ctrlTarget,
        meta: { viewerId: 'rd_ctrl', mode: 'control', codec: 'h264' },
        initWindow: 262_144,
        accept: () => ctrl.stream,
        reject: (err) => {
          throw new Error(`Unexpected reject: ${err?.message ?? 'unknown'}`)
        },
      })
      if (withSecondViewer) {
        const viewer2 = createMockStream(2)
        await router.dispatch({
          streamId: 2,
          device: { ...baseDevice, id: 'device-order-view', publicKey: 'pub-order-view' },
          via: 'direct',
          acceptVia: 'direct',
          viaMainRelay: false,
          viaOfficialRelay: false,
          target: ctrlTarget,
          meta: { viewerId: 'rd_view', mode: 'view', codec: 'h264' },
          initWindow: 262_144,
          accept: () => viewer2.stream,
          reject: (err) => {
            throw new Error(`Unexpected reject: ${err?.message ?? 'unknown'}`)
          },
        })
      }
      await new Promise((r) => setTimeout(r, 15))
      return {
        bridge,
        router,
        service,
        ctrl,
        handle: bridge.viewerHandles.get('rd_ctrl')!,
        cleanup: async () => {
          unregister()
          await service.dispose()
        },
      }
    }

    it('orders macOS releaseAll key-ups and input.releaseAll before a same-packet key down', async () => {
      const { ctrl, handle, cleanup } = await openHarness('darwin')
      try {
        ctrl.pushChunk(
          {
            type: 'input',
            event: { kind: 'key', code: 'MetaLeft', action: 'down', modifiers: ['meta'] },
          },
          {
            type: 'input',
            event: { kind: 'key', code: 'KeyA', action: 'down', modifiers: ['meta'] },
          },
        )
        await new Promise((r) => setTimeout(r, 15))
        handle.sentControls.length = 0

        ctrl.pushChunk(
          { type: 'input.releaseAll' },
          { type: 'input', event: { kind: 'key', code: 'KeyB', action: 'down', modifiers: [] } },
        )
        await new Promise((r) => setTimeout(r, 15))

        expect([...handle.sentControls]).toEqual([
          { type: 'input', event: { kind: 'key', code: 'KeyA', action: 'up', modifiers: [] } },
          { type: 'input', event: { kind: 'key', code: 'MetaLeft', action: 'up', modifiers: [] } },
          { type: 'input.releaseAll' },
          { type: 'input', event: { kind: 'key', code: 'KeyB', action: 'down', modifiers: [] } },
        ])
      } finally {
        await cleanup()
      }
    })

    it('orders Windows input.releaseAll before a same-packet key down even with 0 held keys', async () => {
      const { ctrl, handle, cleanup } = await openHarness('win32')
      try {
        handle.sentControls.length = 0
        ctrl.pushChunk(
          { type: 'input.releaseAll' },
          { type: 'input', event: { kind: 'key', code: 'KeyB', action: 'down', modifiers: [] } },
        )
        await new Promise((r) => setTimeout(r, 15))

        expect([...handle.sentControls]).toEqual([
          { type: 'input.releaseAll' },
          { type: 'input', event: { kind: 'key', code: 'KeyB', action: 'down', modifiers: [] } },
        ])
      } finally {
        await cleanup()
      }
    })

    it('orders macOS setMode(view) before a back-to-back setMode(control) with held keys', async () => {
      const { service, ctrl, handle, cleanup } = await openHarness('darwin')
      try {
        ctrl.pushChunk(
          {
            type: 'input',
            event: { kind: 'key', code: 'MetaLeft', action: 'down', modifiers: ['meta'] },
          },
          {
            type: 'input',
            event: { kind: 'key', code: 'KeyA', action: 'down', modifiers: ['meta'] },
          },
        )
        await new Promise((r) => setTimeout(r, 15))
        handle.sentControls.length = 0
        ctrl.outbound.length = 0

        ctrl.pushChunk(
          { type: 'session.setMode', mode: 'view' },
          { type: 'session.setMode', mode: 'control' },
        )
        await new Promise((r) => setTimeout(r, 15))

        expect([...handle.sentControls]).toEqual([
          { type: 'input', event: { kind: 'key', code: 'KeyA', action: 'up', modifiers: [] } },
          { type: 'input', event: { kind: 'key', code: 'MetaLeft', action: 'up', modifiers: [] } },
          { type: 'session.setMode', mode: 'view' },
          { type: 'session.setMode', mode: 'control' },
        ])
        expect(
          ctrl.outbound
            .filter(
              (m): m is Extract<RemoteDesktopHostToViewerControl, { type: 'mode.changed' }> =>
                m.type === 'mode.changed',
            )
            .map((m) => m.mode),
        ).toEqual(['view', 'control'])
        expect(service.getStatus().activeController?.viewerId).toBe('rd_ctrl')
      } finally {
        await cleanup()
      }
    })

    it('orders macOS video.pause(true) before a back-to-back video.pause(false) with held keys', async () => {
      const { ctrl, handle, cleanup } = await openHarness('darwin', true)
      try {
        ctrl.pushChunk(
          {
            type: 'input',
            event: { kind: 'key', code: 'MetaLeft', action: 'down', modifiers: ['meta'] },
          },
          {
            type: 'input',
            event: { kind: 'key', code: 'KeyA', action: 'down', modifiers: ['meta'] },
          },
        )
        await new Promise((r) => setTimeout(r, 15))
        handle.sentControls.length = 0

        ctrl.pushChunk(
          { type: 'video.pause', paused: true },
          { type: 'video.pause', paused: false },
        )
        await new Promise((r) => setTimeout(r, 15))

        expect([...handle.sentControls]).toEqual([
          { type: 'input', event: { kind: 'key', code: 'KeyA', action: 'up', modifiers: [] } },
          { type: 'input', event: { kind: 'key', code: 'MetaLeft', action: 'up', modifiers: [] } },
          { type: 'video.pause', paused: true },
          { type: 'video.pause', paused: false },
        ])
      } finally {
        await cleanup()
      }
    })

    it('orders standalone rd/video reopen resume behind an active controlWriteBarrier', async () => {
      const { bridge, router, ctrl, handle, cleanup } = await openHarness('darwin')
      const wakeGate = Promise.withResolvers<RemoteDesktopPluginState>()
      try {
        const video1 = createMockStream(10, videoTarget)
        await router.dispatch({
          streamId: 10,
          device: baseDevice,
          via: 'direct',
          acceptVia: 'direct',
          viaMainRelay: false,
          viaOfficialRelay: false,
          target: videoTarget,
          meta: { viewerId: 'rd_ctrl' },
          initWindow: 1_048_576,
          accept: () => video1.stream,
          reject: (err) => {
            throw new Error(`Unexpected reject: ${err?.message ?? 'unknown'}`)
          },
        })
        await new Promise((r) => setTimeout(r, 15))

        ctrl.pushChunk({ type: 'video.pause', paused: true })
        await new Promise((r) => setTimeout(r, 15))
        handle.sentControls.length = 0

        bridge.probe = () => wakeGate.promise

        ctrl.pushChunk(
          { type: 'video.pause', paused: false },
          { type: 'session.setQuality', quality: 'smooth' },
        )
        await new Promise((r) => setTimeout(r, 15))

        const video2 = createMockStream(11, videoTarget)
        await router.dispatch({
          streamId: 11,
          device: baseDevice,
          via: 'direct',
          acceptVia: 'direct',
          viaMainRelay: false,
          viaOfficialRelay: false,
          target: videoTarget,
          meta: { viewerId: 'rd_ctrl' },
          initWindow: 1_048_576,
          accept: () => video2.stream,
          reject: (err) => {
            throw new Error(`Unexpected reject: ${err?.message ?? 'unknown'}`)
          },
        })
        await new Promise((r) => setTimeout(r, 15))

        expect([...handle.sentControls]).toEqual([])

        wakeGate.resolve(structuredClone(bridge.state))
        await new Promise((r) => setTimeout(r, 15))

        expect([...handle.sentControls]).toEqual([
          { type: 'video.pause', paused: false },
          { type: 'session.setQuality', quality: 'smooth' },
          { type: 'video.pause', paused: false },
        ])
      } finally {
        wakeGate.resolve(structuredClone(bridge.state))
        await cleanup()
      }
    })
  })

  it('auto-releases idle Agent vision sessions without locking the screen (#5904)', async () => {
    vi.useFakeTimers()
    try {
      const h = createAgentHarness({ allowRemote: true, autoLockOnDisconnect: true, idleMs: 5_000 })
      const origOpen = h.bridge.openViewerStreams.bind(h.bridge)
      h.bridge.openViewerStreams = async (params) => {
        const handle = (await origOpen(params)) as MockViewerHandle
        h.emitJpegOnKeyframe(handle, 1)
        return handle
      }

      const snap = await h.service.handleAgentCall(
        'dev-office',
        AGENT_CALLER,
        'computer_screen_snapshot',
        {},
      )
      expect(snap.isError).toBeUndefined()
      expect(h.service.getIndicatorState()).not.toBeNull()

      await vi.advanceTimersByTimeAsync(5_000)
      expect(h.service.getIndicatorState()).toBeNull()
      expect(h.lockScreen).not.toHaveBeenCalled()
      await h.service.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses local and remote Agent screen vision calls and terminates active local agent sessions when computerUse.enabled is false (#6145)', async () => {
    const h = createAgentHarness({ computerUseEnabled: false, allowRemote: true })
    const origOpen = h.bridge.openViewerStreams.bind(h.bridge)
    h.bridge.openViewerStreams = async (params) => {
      const handle = (await origOpen(params)) as MockViewerHandle
      h.emitJpegOnKeyframe(handle, 1)
      return handle
    }

    const refusedLocal = await h.service.handleAgentCall(
      'local',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(refusedLocal.isError).toBe(true)
    expect(refusedLocal.structuredContent?.code).toBe('unavailable')

    const refusedRemote = await h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(refusedRemote.isError).toBe(true)
    expect(refusedRemote.structuredContent?.code).toBe('unavailable')
    expect(h.bridge.viewerHandles.size).toBe(0)

    // Enable, establish a local agent session, then flip computerUse.enabled off -> session terminates.
    h.setComputerUseEnabled(true)
    const ok = await h.service.handleAgentCall(
      'local',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(ok.isError).toBeUndefined()
    expect(h.service.getIndicatorState()).not.toBeNull()

    h.setComputerUseEnabled(false)
    h.service.onComputerUseSettingsChanged({
      ...DEFAULT_SETTINGS.computerUse,
      enabled: false,
      allowRemoteAgentAutomation: true,
    })
    await new Promise((r) => setTimeout(r, 15))
    expect(h.service.getIndicatorState()).toBeNull()
    await h.service.dispose()
  })

  it('allows the same Agent session to resume snapshot and act after toggling computerUse, allowRemoteAgentAutomation, or remoteDesktop off and back on (#8414)', async () => {
    const h = createAgentHarness({ computerUseEnabled: true, allowRemote: true })
    const origOpen = h.bridge.openViewerStreams.bind(h.bridge)
    let frameSeq = 1
    h.bridge.openViewerStreams = async (params) => {
      const handle = (await origOpen(params)) as MockViewerHandle
      h.emitJpegOnKeyframe(handle, frameSeq++)
      return handle
    }

    // 1. Toggle computerUse.enabled off and back on for a local session.
    const localSnap1 = await h.service.handleAgentCall(
      'local',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(localSnap1.isError).toBeUndefined()
    expect(h.service.getStatus().viewerCount).toBe(1)

    h.setComputerUseEnabled(false)
    h.service.onComputerUseSettingsChanged({
      ...DEFAULT_SETTINGS.computerUse,
      enabled: false,
      allowRemoteAgentAutomation: true,
    })
    await vi.waitFor(() => expect(h.service.getStatus().viewerCount).toBe(0))
    expect(h.service.getIndicatorState()).toBeNull()

    const localWhileOff = await h.service.handleAgentCall(
      'local',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(localWhileOff.isError).toBe(true)
    expect(localWhileOff.structuredContent?.code).toBe('unavailable')

    h.setComputerUseEnabled(true)
    h.service.onComputerUseSettingsChanged({
      ...DEFAULT_SETTINGS.computerUse,
      enabled: true,
      allowRemoteAgentAutomation: true,
    })

    // Same session resumes without needing an explicit release.
    const localSnap2 = await h.service.handleAgentCall(
      'local',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(localSnap2.isError).toBeUndefined()
    const localAct2 = await h.service.handleAgentCall(
      'local',
      AGENT_CALLER,
      'computer_screen_act',
      {
        action: 'click',
        x: 0.3,
        y: 0.4,
      },
    )
    expect(localAct2.isError).toBeUndefined()
    h.service.handleAgentControl('local', AGENT_CALLER.sourceSessionId, 'release')
    await vi.waitFor(() => expect(h.service.getStatus().viewerCount).toBe(0))

    // 2. Toggle allowRemoteAgentAutomation off and back on for a cross-host session.
    const remoteSnap1 = await h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(remoteSnap1.isError).toBeUndefined()
    expect(h.service.getStatus().viewerCount).toBe(1)

    h.setAllowRemote(false)
    h.service.onComputerUseSettingsChanged({
      ...DEFAULT_SETTINGS.computerUse,
      enabled: true,
      allowRemoteAgentAutomation: false,
    })
    await vi.waitFor(() => expect(h.service.getStatus().viewerCount).toBe(0))

    const remoteWhileOff = await h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_act',
      { action: 'click', x: 0.5, y: 0.5 },
    )
    expect(remoteWhileOff.isError).toBe(true)
    expect(remoteWhileOff.structuredContent?.code).toBe('unavailable')

    h.setAllowRemote(true)
    h.service.onComputerUseSettingsChanged({
      ...DEFAULT_SETTINGS.computerUse,
      enabled: true,
      allowRemoteAgentAutomation: true,
    })

    const remoteSnap2 = await h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(remoteSnap2.isError).toBeUndefined()
    const remoteAct2 = await h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_act',
      { action: 'click', x: 0.6, y: 0.7 },
    )
    expect(remoteAct2.isError).toBeUndefined()

    // 3. Toggle remoteDesktop.enabled off (disconnectAll('disabled')) and back on.
    h.settings.enabled = false
    h.service.onSettingsChanged(h.settings)
    await vi.waitFor(() => expect(h.service.getStatus().viewerCount).toBe(0))

    const rdWhileOff = await h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(rdWhileOff.isError).toBe(true)
    expect(rdWhileOff.structuredContent?.code).toBe('unavailable')

    h.settings.enabled = true
    h.service.onSettingsChanged(h.settings)

    const remoteSnap3 = await h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(remoteSnap3.isError).toBeUndefined()
    const remoteAct3 = await h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_act',
      { action: 'move', x: 0.2, y: 0.8 },
    )
    expect(remoteAct3.isError).toBeUndefined()

    await h.service.dispose()
  })

  it('aborts in-flight open, frame capture, take-over wait, and ask_user cleanly on setting disable and allows resume after re-enable (#8414)', async () => {
    // 1. In-flight openViewerStreams aborted by disabling Computer Use.
    const h1 = createAgentHarness({ computerUseEnabled: true, allowRemote: true })
    const origOpen1 = h1.bridge.openViewerStreams.bind(h1.bridge)
    let releaseOpenGate!: () => void
    const openGate = new Promise<void>((resolve) => {
      releaseOpenGate = resolve
    })
    let openCount = 0
    let firstViewerId: string | null = null
    h1.bridge.openViewerStreams = async (params) => {
      const handle = (await origOpen1(params)) as MockViewerHandle
      h1.emitJpegOnKeyframe(handle, ++openCount)
      if (openCount === 1) {
        firstViewerId = params.viewerId
        await openGate
      }
      return handle
    }

    const inFlightOpenCall = h1.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    await vi.waitFor(() => expect(firstViewerId).not.toBeNull())

    h1.setComputerUseEnabled(false)
    h1.service.onComputerUseSettingsChanged({
      ...DEFAULT_SETTINGS.computerUse,
      enabled: false,
      allowRemoteAgentAutomation: true,
    })
    releaseOpenGate()

    const abortedOpen = await inFlightOpenCall
    expect(abortedOpen.isError).toBe(true)
    expect(abortedOpen.structuredContent?.code).toBe('unavailable')
    expect(h1.bridge.viewerHandles.get(firstViewerId!)!.closeCalls).toBe(1)
    expect(h1.service.getStatus().viewerCount).toBe(0)

    // Re-enable -> same session opens and succeeds without release.
    h1.setComputerUseEnabled(true)
    h1.service.onComputerUseSettingsChanged({
      ...DEFAULT_SETTINGS.computerUse,
      enabled: true,
      allowRemoteAgentAutomation: true,
    })
    const resumedAfterOpen = await h1.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(resumedAfterOpen.isError).toBeUndefined()
    await h1.service.dispose()

    // 2. Call waiting in ask_user or Take over aborted by disabling allowRemoteAgentAutomation,
    //    and in-flight frame capture aborted by disabling remoteDesktop.enabled.
    const h2 = createAgentHarness({ computerUseEnabled: true, allowRemote: true })
    const origOpen2 = h2.bridge.openViewerStreams.bind(h2.bridge)
    let stallNextKeyframe = false
    let seq2 = 1
    h2.bridge.openViewerStreams = async (params) => {
      const handle = (await origOpen2(params)) as MockViewerHandle
      const origSend = handle.sendControl
      handle.sendControl = async (msg) => {
        await origSend(msg)
        if (msg.type === 'video.requestKeyframe' && !stallNextKeyframe) {
          const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9])
          const packet = encodeRemoteDesktopVideoFrame({
            kind: 'jpeg',
            displayIndex: 0,
            cursorIncluded: true,
            hardwareEncoded: false,
            seq: seq2++,
            timestampUs: seq2 * 16_000,
            width: 1280,
            height: 800,
            payload: jpeg,
          })
          queueMicrotask(() => handle.emitVideo(packet))
        }
      }
      return handle
    }

    // Establish active session, enter ask_user wait, then toggle allowRemoteAgentAutomation off.
    const initial = await h2.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(initial.isError).toBeUndefined()

    const pendingAsk = h2.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_act',
      {
        action: 'ask_user',
        step: 'sign_in',
        reason: 'Sign in on the remote host.',
      },
    )
    await vi.waitFor(() => expect(h2.service.getStatus().activeController).toBeNull())

    h2.setAllowRemote(false)
    h2.service.onComputerUseSettingsChanged({
      ...DEFAULT_SETTINGS.computerUse,
      enabled: true,
      allowRemoteAgentAutomation: false,
    })
    const abortedAsk = await pendingAsk
    expect(abortedAsk.isError).toBe(true)
    expect(abortedAsk.structuredContent?.code).toBe('unavailable')
    await vi.waitFor(() => expect(h2.service.getStatus().viewerCount).toBe(0))

    // Re-enable -> same session resumes cleanly.
    h2.setAllowRemote(true)
    h2.service.onComputerUseSettingsChanged({
      ...DEFAULT_SETTINGS.computerUse,
      enabled: true,
      allowRemoteAgentAutomation: true,
    })
    const resumedAfterAsk = await h2.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(resumedAfterAsk.isError).toBeUndefined()

    // Enter Take over wait, then toggle Computer Use off -> aborted as unavailable and resumes.
    h2.service.handleAgentControl('dev-office', AGENT_CALLER.sourceSessionId, 'take-over')
    const pendingHeld = h2.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_act',
      { action: 'click', x: 0.5, y: 0.5 },
    )
    await Promise.resolve()
    await Promise.resolve()

    h2.setComputerUseEnabled(false)
    h2.service.onComputerUseSettingsChanged({
      ...DEFAULT_SETTINGS.computerUse,
      enabled: false,
      allowRemoteAgentAutomation: true,
    })
    const abortedHeld = await pendingHeld
    expect(abortedHeld.isError).toBe(true)
    expect(abortedHeld.structuredContent?.code).toBe('unavailable')
    await vi.waitFor(() => expect(h2.service.getStatus().viewerCount).toBe(0))

    h2.setComputerUseEnabled(true)
    h2.service.onComputerUseSettingsChanged({
      ...DEFAULT_SETTINGS.computerUse,
      enabled: true,
      allowRemoteAgentAutomation: true,
    })

    // In-flight JPEG capture aborted by disabling remoteDesktop.enabled -> unavailable and resumes.
    const reopened = await h2.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(reopened.isError).toBeUndefined()

    stallNextKeyframe = true
    const pendingFrame = h2.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    await Promise.resolve()
    await Promise.resolve()

    h2.settings.enabled = false
    h2.service.onSettingsChanged(h2.settings)
    const abortedFrame = await pendingFrame
    expect(abortedFrame.isError).toBe(true)
    expect(abortedFrame.structuredContent?.code).toBe('unavailable')

    stallNextKeyframe = false
    h2.settings.enabled = true
    h2.service.onSettingsChanged(h2.settings)
    const resumedAfterFrame = await h2.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(resumedAfterFrame.isError).toBeUndefined()
    await h2.service.dispose()
  })

  it('keeps a stopped remote turn blocked after release and after a newer turn starts', async () => {
    const h = createAgentHarness({ computerUseEnabled: true, allowRemote: true })
    const open = h.bridge.openViewerStreams.bind(h.bridge)
    let sequence = 1
    h.bridge.openViewerStreams = async (params) => {
      const handle = (await open(params)) as MockViewerHandle
      h.emitJpegOnKeyframe(handle, sequence++)
      return handle
    }
    const snapshot = (turnId: string) =>
      h.service.handleAgentCall(
        'dev-office',
        { ...AGENT_CALLER, turnId },
        'computer_screen_snapshot',
        {},
      )
    try {
      expect((await snapshot('owner:2')).isError).toBeUndefined()
      h.service.handleAgentControl('dev-office', AGENT_CALLER.sourceSessionId, 'stop')
      await vi.waitFor(() => expect(h.service.getStatus().viewerCount).toBe(0))
      expect((await snapshot('owner:1')).structuredContent?.code).toBe('stopped')
      h.service.handleAgentControl('dev-office', AGENT_CALLER.sourceSessionId, 'release')
      expect((await snapshot('owner:2')).structuredContent?.code).toBe('stopped')
      expect((await snapshot('owner:3')).isError).toBeUndefined()
      expect((await snapshot('owner:2')).structuredContent?.code).toBe('stopped')
      expect(h.service.getStatus().viewerCount).toBe(1)
    } finally {
      await h.service.dispose()
    }
  })

  it('preserves explicit user stop in stoppedAgentKeys across setting toggles until release (#8414)', async () => {
    const h = createAgentHarness({ computerUseEnabled: true, allowRemote: true })
    const origOpen = h.bridge.openViewerStreams.bind(h.bridge)
    let seq = 1
    h.bridge.openViewerStreams = async (params) => {
      const handle = (await origOpen(params)) as MockViewerHandle
      h.emitJpegOnKeyframe(handle, seq++)
      return handle
    }

    const otherCaller = {
      ...AGENT_CALLER,
      sourceSessionId: 'sess-other-active',
    }

    // 1. Explicit per-turn user stop on AGENT_CALLER.
    const snapA = await h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(snapA.isError).toBeUndefined()

    h.service.handleAgentControl('dev-office', AGENT_CALLER.sourceSessionId, 'stop')
    await vi.waitFor(() => expect(h.service.getStatus().viewerCount).toBe(0))

    // Another session B starts and is active when settings toggle off and back on.
    const snapB = await h.service.handleAgentCall(
      'dev-office',
      otherCaller,
      'computer_screen_snapshot',
      {},
    )
    expect(snapB.isError).toBeUndefined()

    // Toggle Computer Use, allowRemoteAgentAutomation, and Remote Desktop off then back on.
    h.setComputerUseEnabled(false)
    h.setAllowRemote(false)
    h.service.onComputerUseSettingsChanged({
      ...DEFAULT_SETTINGS.computerUse,
      enabled: false,
      allowRemoteAgentAutomation: false,
    })
    h.settings.enabled = false
    h.service.onSettingsChanged(h.settings)
    await vi.waitFor(() => expect(h.service.getStatus().viewerCount).toBe(0))

    h.settings.enabled = true
    h.service.onSettingsChanged(h.settings)
    h.setComputerUseEnabled(true)
    h.setAllowRemote(true)
    h.service.onComputerUseSettingsChanged({
      ...DEFAULT_SETTINGS.computerUse,
      enabled: true,
      allowRemoteAgentAutomation: true,
    })

    // Explicitly stopped session A MUST still return stopped until release.
    const stoppedSnap = await h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(stoppedSnap.isError).toBe(true)
    expect(stoppedSnap.structuredContent?.code).toBe('stopped')

    const stoppedAct = await h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_act',
      { action: 'click', x: 0.5, y: 0.5 },
    )
    expect(stoppedAct.isError).toBe(true)
    expect(stoppedAct.structuredContent?.code).toBe('stopped')

    // Meanwhile session B (only interrupted by setting toggle) resumes immediately.
    const resumedB = await h.service.handleAgentCall(
      'dev-office',
      otherCaller,
      'computer_screen_snapshot',
      {},
    )
    expect(resumedB.isError).toBeUndefined()

    // Explicit host_disconnected (e.g. indicator Disconnect button) also keeps returning stopped until release.
    await h.service.disconnectAll('host_disconnected')
    h.setComputerUseEnabled(false)
    h.service.onComputerUseSettingsChanged({
      ...DEFAULT_SETTINGS.computerUse,
      enabled: false,
      allowRemoteAgentAutomation: true,
    })
    h.setComputerUseEnabled(true)
    h.service.onComputerUseSettingsChanged({
      ...DEFAULT_SETTINGS.computerUse,
      enabled: true,
      allowRemoteAgentAutomation: true,
    })
    const hostDisconnectedB = await h.service.handleAgentCall(
      'dev-office',
      otherCaller,
      'computer_screen_snapshot',
      {},
    )
    expect(hostDisconnectedB.isError).toBe(true)
    expect(hostDisconnectedB.structuredContent?.code).toBe('stopped')

    // Once released (next turn), session A can call snapshot again.
    h.service.handleAgentControl('dev-office', AGENT_CALLER.sourceSessionId, 'release')
    const afterReleaseA = await h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER,
      'computer_screen_snapshot',
      {},
    )
    expect(afterReleaseA.isError).toBeUndefined()

    await h.service.dispose()
  })
})

describe('RemoteDesktopHostService macOS display wake, display-sleep blocker, and notice classification (#6147)', () => {
  function makeBlockerTracker() {
    let nextId = 1
    const active = new Set<number>()
    const started: number[] = []
    const stopped: number[] = []
    return {
      blocker: {
        start: () => {
          const id = nextId++
          active.add(id)
          started.push(id)
          return id
        },
        stop: (id: number) => {
          active.delete(id)
          stopped.push(id)
        },
        isStarted: (id: number) => active.has(id),
      },
      active,
      started,
      stopped,
    }
  }

  it('wakes a sleeping macOS display on remoteDesktop.open (even with stale cached state) and manages display-sleep blocker across open/pause/unpause/close', async () => {
    const bridge = new MockPluginBridge()
    // Simulate helper that started earlier while displays were awake (cached displays non-empty),
    // then the external display went to sleep before the remote viewer connected.
    bridge.runState = { state: 'running' }
    bridge.state = {
      version: '1.1.0',
      hardwareEncoder: true,
      permissions: { screenRecording: true, accessibility: true },
      displays: structuredClone(TEST_DISPLAYS),
      capabilities: [],
    }

    let awake = false
    let wakeCalls = 0
    let probeCalls = 0
    bridge.probe = async () => {
      probeCalls++
      // Display wakes up on the second probe after wakeDisplay() runs.
      const displays = awake ? structuredClone(TEST_DISPLAYS) : []
      bridge.state = { ...bridge.state, displays }
      return structuredClone(bridge.state)
    }

    const wakeDisplay = vi.fn(async () => {
      wakeCalls++
      awake = true
      return true
    })
    const blockerTracker = makeBlockerTracker()
    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }

    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/fake/rd-bin',
      bridge,
      wakeDisplay,
      inspectDisplayState: async () => (awake ? 'active' : 'asleep'),
      displaySleepBlocker: blockerTracker.blocker,
      wakeRetryDelaysMs: [0, 0, 0],
    })

    const port = createMemoryPortPair()
    service.connectRemotePort({ deviceId: 'dev-a', deviceName: 'iPad', via: 'direct' }, port.host)

    const opened = (await port.rpc('remoteDesktop.open', { mode: 'control' })) as {
      viewerId: string
      displays: RemoteDesktopDisplay[]
    }

    expect(wakeCalls).toBe(1)
    expect(probeCalls).toBeGreaterThanOrEqual(2)
    expect(opened.displays).toEqual(TEST_DISPLAYS)
    expect(blockerTracker.active.size).toBe(1)

    // Pausing the only viewer releases the display-sleep blocker.
    await port.rpc('remoteDesktop.pause', { viewerId: opened.viewerId, paused: true })
    expect(blockerTracker.active.size).toBe(0)
    expect(blockerTracker.stopped).toHaveLength(1)

    // Display sleeps again while paused; unpausing reacquires blocker and wakes display.
    awake = false
    await port.rpc('remoteDesktop.pause', { viewerId: opened.viewerId, paused: false })
    expect(wakeCalls).toBe(2)
    expect(blockerTracker.active.size).toBe(1)

    // Closing the viewer releases the display-sleep blocker cleanly.
    await port.rpc('remoteDesktop.close', { viewerId: opened.viewerId })
    expect(blockerTracker.active.size).toBe(0)

    await service.dispose()
  })

  it('wakes a sleeping macOS display on remoteDesktop.probePermissions when authorized, and does not wake when permissions are missing', async () => {
    const bridge = new MockPluginBridge()
    bridge.state = {
      version: '1.1.0',
      hardwareEncoder: true,
      permissions: { screenRecording: false, accessibility: true },
      displays: [],
      capabilities: [],
    }

    let awake = false
    const wakeDisplay = vi.fn(async () => {
      awake = true
      return true
    })
    bridge.probe = async () => {
      bridge.state = {
        ...bridge.state,
        displays: awake ? structuredClone(TEST_DISPLAYS) : [],
      }
      return structuredClone(bridge.state)
    }

    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/fake/rd-bin',
      bridge,
      wakeDisplay,
      wakeRetryDelaysMs: [0, 0],
    })

    const port = createMemoryPortPair()
    service.connectLocalPort(port.host)

    // Missing Screen Recording permission must NOT wake the display.
    const deniedStatus = (await port.rpc('remoteDesktop.probePermissions', {})) as {
      permissionsReady: boolean
      displays: RemoteDesktopDisplay[]
    }
    expect(deniedStatus.permissionsReady).toBe(false)
    expect(deniedStatus.displays).toEqual([])
    expect(wakeDisplay).not.toHaveBeenCalled()

    // Once authorized, probePermissions wakes the sleeping display and populates displays.
    bridge.state.permissions = { screenRecording: true, accessibility: true }
    const readyStatus = (await port.rpc('remoteDesktop.probePermissions', {})) as {
      permissionsReady: boolean
      displays: RemoteDesktopDisplay[]
    }
    expect(wakeDisplay).toHaveBeenCalledTimes(1)
    expect(readyStatus.permissionsReady).toBe(true)
    expect(readyStatus.displays).toEqual(TEST_DISPLAYS)

    await service.dispose()
  })

  describe('Windows host without an active display (#7940)', () => {
    async function openWindowsViewer(displays: RemoteDesktopDisplay[]) {
      const bridge = new MockPluginBridge()
      bridge.state = { ...bridge.state, displays: structuredClone(displays) }
      const service = new RemoteDesktopHostService({
        supported: true,
        platform: 'win32',
        getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }),
        program: '/fake/rd-bin',
        bridge,
      })
      const port = createMemoryPortPair()
      service.connectRemotePort(
        { deviceId: 'dev-b', deviceName: 'Laptop', via: 'direct' },
        port.host,
      )
      const opened = (await port.rpc('remoteDesktop.open', { mode: 'control' })) as {
        viewerId: string
      }
      return {
        service,
        viewerId: opened.viewerId,
        handle: bridge.viewerHandles.get(opened.viewerId)!,
        setDisplays: (next: RemoteDesktopDisplay[]) => {
          bridge.state = { ...bridge.state, displays: structuredClone(next) }
          bridge.events.emit('state', structuredClone(bridge.state))
        },
        events: (type: RemoteDesktopEvent['type']) =>
          port.clientEvents.filter((e) => e.type === type),
      }
    }

    beforeEach(() => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('sends no_active_display once and reports the displays when one is back', async () => {
      const h = await openWindowsViewer([])
      await vi.advanceTimersByTimeAsync(10_000)
      expect(h.events('remoteDesktop.notice')).toEqual([
        expect.objectContaining({ viewerId: h.viewerId, code: 'no_active_display' }),
      ])
      expect(h.events('remoteDesktop.displays')).toEqual([])

      h.setDisplays(TEST_DISPLAYS)
      expect(h.events('remoteDesktop.displays')).toEqual([
        expect.objectContaining({
          viewerId: h.viewerId,
          displays: TEST_DISPLAYS,
          activeDisplayIndex: 0,
        }),
      ])

      // Losing the display again mid-session notifies the viewer again.
      h.handle.emitControl({ type: 'displays.changed', displays: [], activeDisplayIndex: 0 })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(h.events('remoteDesktop.notice')).toHaveLength(2)
      await h.service.dispose()
    })

    it('stays silent while displays exist but capture fails, and across a brief empty list', async () => {
      const h = await openWindowsViewer(TEST_DISPLAYS)
      // The lock screen or a permission prompt: no frames, but the displays are still listed.
      await vi.advanceTimersByTimeAsync(30_000)
      expect(h.events('remoteDesktop.notice')).toEqual([])

      // A display mode switch empties the list for a single report.
      h.setDisplays([])
      await vi.advanceTimersByTimeAsync(3_000)
      h.setDisplays(TEST_DISPLAYS)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(h.events('remoteDesktop.notice')).toEqual([])
      await h.service.dispose()
    })
  })

  it('tells viewers that the computer is locked, at the start and as it changes (#5790)', async () => {
    const bridge = new MockPluginBridge()
    let locked = true
    let ask = async (): Promise<boolean> => locked
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'win32',
      getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }),
      program: '/fake/rd-bin',
      isScreenLocked: () => ask(),
      bridge,
    })
    const port = createMemoryPortPair()
    service.connectRemotePort({ deviceId: 'dev-b', deviceName: 'Phone', via: 'direct' }, port.host)
    const notices = () =>
      port.clientEvents.flatMap((e) => (e.type === 'remoteDesktop.notice' ? [e.code] : []))
    const ready = async (): Promise<void> => {
      const { viewerId } = (await port.rpc('remoteDesktop.open', { mode: 'control' })) as {
        viewerId: string
      }
      bridge.viewerHandles.get(viewerId)!.emitControl({
        type: 'session.ready',
        viewerId,
        displays: TEST_DISPLAYS,
        activeDisplayIndex: 0,
        codec: 'h264',
        hardware: true,
        width: 1920,
        height: 1080,
      })
      await Promise.resolve()
      await Promise.resolve()
    }

    await ready()
    expect(notices()).toEqual(['screen_locked'])
    locked = false
    service.onScreenLockChanged(false)
    expect(notices()).toEqual(['screen_locked', 'screen_unlocked'])

    // Nothing to say on a computer that is not locked, until it is.
    await ready()
    expect(notices()).toHaveLength(2)
    service.onScreenLockChanged(true)
    expect(notices().slice(2)).toEqual(['screen_locked', 'screen_locked'])

    // Unlocked while the system was still being asked.
    const before = notices().length
    ask = async () => {
      service.onScreenLockChanged(false)
      return true
    }
    await ready()
    expect(notices().slice(before)).not.toContain('screen_locked')
    expect(notices().length).toBeGreaterThan(before)
  })

  it('reclassifies macOS plugin permission_lost notices to display_asleep or no_active_display when TCC permissions are intact and 0 displays are active', async () => {
    const bridge = new MockPluginBridge()
    bridge.state = {
      version: '1.1.0',
      hardwareEncoder: true,
      permissions: { screenRecording: true, accessibility: true },
      displays: [],
      capabilities: [],
    }
    let inspectedState: 'asleep' | 'none' = 'asleep'
    const wakeDisplay = vi.fn(async () => true)
    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }

    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/fake/rd-bin',
      bridge,
      wakeDisplay,
      inspectDisplayState: async () => inspectedState,
      wakeRetryDelaysMs: [0],
    })

    const port = createMemoryPortPair()
    service.connectRemotePort(
      { deviceId: 'dev-b', deviceName: 'MacBook', via: 'direct' },
      port.host,
    )

    const opened = (await port.rpc('remoteDesktop.open', { mode: 'control' })) as {
      viewerId: string
    }
    const handle = bridge.viewerHandles.get(opened.viewerId)!

    // 1. Online display still asleep with intact permissions -> display_asleep (NOT permission_lost).
    inspectedState = 'asleep'
    handle.emitControl({
      type: 'notice',
      code: 'permission_lost',
      message: 'Failed to start macOS ScreenCaptureKit capture stream',
    })
    await new Promise((r) => setTimeout(r, 15))
    const notices1 = port.clientEvents.filter((e) => e.type === 'remoteDesktop.notice')
    expect(notices1).toHaveLength(1)
    expect(notices1[0]).toMatchObject({
      type: 'remoteDesktop.notice',
      viewerId: opened.viewerId,
      code: 'display_asleep',
    })

    // 2. Headless host (no online display) with intact permissions -> no_active_display.
    inspectedState = 'none'
    handle.emitControl({
      type: 'notice',
      code: 'permission_lost',
      message: 'SCShareableContent returned 0 displays',
    })
    await new Promise((r) => setTimeout(r, 15))
    const notices2 = port.clientEvents.filter((e) => e.type === 'remoteDesktop.notice')
    expect(notices2).toHaveLength(2)
    expect(notices2[1]).toMatchObject({
      type: 'remoteDesktop.notice',
      viewerId: opened.viewerId,
      code: 'no_active_display',
    })

    // 3. Genuine revocation (permissions false) -> keeps permission_lost.
    bridge.state.permissions = { screenRecording: false, accessibility: true }
    handle.emitControl({
      type: 'notice',
      code: 'permission_lost',
      message: 'Screen Recording permission revoked',
    })
    await new Promise((r) => setTimeout(r, 15))
    const notices3 = port.clientEvents.filter((e) => e.type === 'remoteDesktop.notice')
    expect(notices3).toHaveLength(3)
    expect(notices3[2]).toMatchObject({
      type: 'remoteDesktop.notice',
      viewerId: opened.viewerId,
      code: 'permission_lost',
    })

    // 4. Cached TCC true while displays ARE active (>0) -> still keeps permission_lost so real
    // mid-session revocations are never masked.
    bridge.state.permissions = { screenRecording: true, accessibility: true }
    bridge.state.displays = structuredClone(TEST_DISPLAYS)
    handle.emitControl({
      type: 'notice',
      code: 'permission_lost',
      message: 'SCStreamErrorUserDeclined',
    })
    await new Promise((r) => setTimeout(r, 15))
    const notices4 = port.clientEvents.filter((e) => e.type === 'remoteDesktop.notice')
    expect(notices4).toHaveLength(4)
    expect(notices4[3]).toMatchObject({
      type: 'remoteDesktop.notice',
      viewerId: opened.viewerId,
      code: 'permission_lost',
    })

    await service.dispose()
  })

  it('wakes sleeping macOS displays on computer_screen_snapshot and returns a clear error when displays remain asleep', async () => {
    const bridge = new MockPluginBridge()
    bridge.state = {
      version: '1.1.0',
      hardwareEncoder: true,
      permissions: { screenRecording: true, accessibility: true },
      displays: [],
      capabilities: [],
    }
    let awake = false
    const wakeDisplay = vi.fn(async () => {
      awake = true
      return true
    })
    bridge.probe = async () => {
      bridge.state = {
        ...bridge.state,
        displays: awake ? structuredClone(TEST_DISPLAYS) : [],
      }
      return structuredClone(bridge.state)
    }

    const origOpen = bridge.openViewerStreams.bind(bridge)
    bridge.openViewerStreams = async (params) => {
      const handle = (await origOpen(params)) as MockViewerHandle
      const origSend = handle.sendControl
      handle.sendControl = async (msg) => {
        await origSend(msg)
        if (msg.type === 'video.requestKeyframe') {
          const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9])
          const packet = encodeRemoteDesktopVideoFrame({
            kind: 'jpeg',
            displayIndex: 0,
            cursorIncluded: true,
            hardwareEncoded: false,
            seq: 1,
            timestampUs: 16_000,
            width: 1280,
            height: 800,
            payload: jpeg,
          })
          queueMicrotask(() => handle.emitVideo(packet))
        }
      }
      return handle
    }

    const blockerTracker = makeBlockerTracker()
    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      getComputerUseEnabled: () => true,
      getAllowRemoteAgentAutomation: () => true,
      getHostName: () => 'Mac Mini',
      program: '/fake/rd-bin',
      bridge,
      wakeDisplay,
      inspectDisplayState: async () => 'asleep' as const,
      displaySleepBlocker: blockerTracker.blocker,
      wakeRetryDelaysMs: [0, 0],
      agentFrameTimeoutMs: 2_000,
    })

    const snap = await service.handleAgentCall(
      'local',
      {
        agentId: 'codex',
        agentName: 'Codex',
        sourceHostName: 'Mac Mini',
        sourceSessionId: 'sess-wake-1',
        sessionTitle: 'Wake test',
      },
      'computer_screen_snapshot',
      {},
    )
    expect(wakeDisplay).toHaveBeenCalledTimes(1)
    expect(snap.isError).toBeUndefined()
    // Blocker was acquired during capture and released once snapshot finished and paused.
    expect(blockerTracker.started).toHaveLength(1)
    expect(blockerTracker.active.size).toBe(0)

    // When wake fails to produce any active display, fail fast with display-asleep guidance.
    const stuckBridge = new MockPluginBridge()
    stuckBridge.state = {
      version: '1.1.0',
      hardwareEncoder: true,
      permissions: { screenRecording: true, accessibility: true },
      displays: [],
      capabilities: [],
    }
    const stuckService = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      getComputerUseEnabled: () => true,
      getAllowRemoteAgentAutomation: () => true,
      getHostName: () => 'Mac Mini',
      program: '/fake/rd-bin',
      bridge: stuckBridge,
      wakeDisplay: async () => true,
      inspectDisplayState: async () => 'asleep' as const,
      wakeRetryDelaysMs: [0],
      agentFrameTimeoutMs: 2_000,
    })
    const asleepFail = await stuckService.handleAgentCall(
      'local',
      {
        agentId: 'codex',
        agentName: 'Codex',
        sourceHostName: 'Mac Mini',
        sourceSessionId: 'sess-wake-2',
        sessionTitle: 'Stuck asleep',
      },
      'computer_screen_snapshot',
      {},
    )
    expect(asleepFail.isError).toBe(true)
    expect(asleepFail.structuredContent?.code).toBe('unavailable')
    expect(asleepFail.content[0]?.type === 'text' && asleepFail.content[0].text).toContain('asleep')

    await service.dispose()
    await stuckService.dispose()
  })
})

describe('Remote Desktop Data Lane disconnect during async handleOpen handshake (#7591)', () => {
  function createDeferred() {
    let resolve!: () => void
    const promise = new Promise<void>((res) => {
      resolve = res
    })
    return { promise, resolve }
  }

  function makeBlockerTracker() {
    let nextId = 1
    const active = new Set<number>()
    const started: number[] = []
    const stopped: number[] = []
    return {
      blocker: {
        start: () => {
          const id = nextId++
          active.add(id)
          started.push(id)
          return id
        },
        stop: (id: number) => {
          active.delete(id)
          stopped.push(id)
        },
        isStarted: (id: number) => active.has(id),
      },
      active,
      started,
      stopped,
    }
  }

  function createLanePortHarness(opts?: { alreadyClosed?: boolean }) {
    const sent: RemoteDesktopLanePortMessage[] = []
    let onMessageCb: ((msg: RemoteDesktopLanePortMessage) => void) | null = null
    let onCloseCb: (() => void) | null = null
    let closed = opts?.alreadyClosed === true

    const port: PortChannel<RemoteDesktopLanePortMessage> = {
      send: (msg) => {
        if (!closed) sent.push(msg)
      },
      onMessage: (cb) => {
        onMessageCb = cb
      },
      onClose: (cb) => {
        onCloseCb = cb
        if (closed) cb()
      },
      close: () => {
        if (closed) return
        closed = true
        onCloseCb?.()
      },
    }

    return {
      port,
      sent,
      deliverFromRemote: (msg: RemoteDesktopLanePortMessage) => {
        onMessageCb?.(msg)
      },
      disconnectFromRemote: () => {
        if (closed) return
        closed = true
        onCloseCb?.()
      },
    }
  }

  async function flushAsync(ticks = 6): Promise<void> {
    for (let i = 0; i < ticks; i++) {
      await Promise.resolve()
    }
    await new Promise((r) => setTimeout(r, 15))
  }

  function privacyHost(privacyScreen = true) {
    vi.useFakeTimers()
    const lockScreen = vi.fn(async () => true)
    const settings: RemoteDesktopSettings = {
      ...DEFAULT_REMOTE_DESKTOP_SETTINGS,
      enabled: true,
      autoLockOnDisconnect: true,
      privacyScreen,
      privacyLook: 'black',
    }
    const bridge = new MockPluginBridge()
    const onIndicatorChange = vi.fn()
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/fake/bin',
      lockScreen,
      bridge,
      onIndicatorChange,
    })
    onTestFinished(async () => {
      vi.useRealTimers()
      await service.dispose()
    })
    const result = (on: boolean) => ({
      ok: true,
      inputBlocked: on,
      displays: on ? [1] : [],
      imageFailed: false,
    })
    const set = vi.fn(async (r: CoverRequest): Promise<CoverResult> => result(r.on))
    let move = () => {}
    let dropCover = () => {}
    const channel: ScreenCover = {
      set,
      terminate: vi.fn(),
      onLocalInput(fn) {
        move = () => fn('move')
        return () => {
          move = () => {}
        }
      },
      onState(fn) {
        dropCover = () => fn({ ok: false, displays: [], inputBlocked: false })
        return () => {
          dropCover = () => {}
        }
      },
    }
    const cover = service['privacy'].cover
    cover['host']!.channel = () => channel
    Object.assign(cover, { pictures: async () => ({ locale: 'en' }) })
    function connect(id: string, mode: 'control' | 'view' = 'control') {
      const lane = createLanePortHarness()
      service.connectDataLanePort(
        { deviceId: id, deviceName: id, via: 'p2p', role: 'owner' },
        REMOTE_DESKTOP_CONTROL_CHANNEL,
        { viewerId: 'rd_' + id, mode, takeOver: true },
        lane.port,
      )
      return {
        close: lane.disconnectFromRemote,
        deliver: lane.deliverFromRemote,
        request: (on: boolean) =>
          lane.deliverFromRemote({
            type: 'lane.data',
            data: encodeRemoteDesktopControlMessage({ type: 'session.setPrivacy', on }),
          }),
      }
    }
    return {
      service,
      bridge,
      settings,
      lockScreen,
      onIndicatorChange,
      connect,
      set,
      result,
      move: () => move(),
      dropCover: () => dropCover(),
      commands: () => set.mock.calls.map(([r]) => r.on),
    }
  }

  async function disconnectWithPendingKeyRelease(privacyScreen = true) {
    const host = privacyHost(privacyScreen)
    const { bridge, lockScreen, connect, commands } = host
    const lane = connect('first')
    await vi.advanceTimersByTimeAsync(0)
    expect(commands()).toEqual(privacyScreen ? [true] : [])
    const handle = bridge.viewerHandles.get('rd_first')!
    const delivered = Promise.withResolvers<void>()
    const send = handle.sendControl
    handle.sendControl = async (message) => {
      if (message.type === 'input' && message.event.kind === 'key' && message.event.action === 'up')
        await delivered.promise
      await send(message)
    }
    const key = (action: 'down' | 'up') => ({ kind: 'key', code: 'KeyA', action, modifiers: [] })
    lane.deliver({
      type: 'lane.data',
      data: encodeRemoteDesktopControlMessage({ type: 'input', event: key('down') }),
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(handle.sentControls).toContainEqual({ type: 'input', event: key('down') })
    lane.close()
    await vi.advanceTimersByTimeAsync(0)
    expect(lockScreen).not.toHaveBeenCalled()
    return { ...host, handle, key, delivered }
  }

  it('releases held keys before locking once on control lane disconnect', async () => {
    const { lockScreen, commands, delivered, handle, key } = await disconnectWithPendingKeyRelease()
    delivered.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(handle.sentControls).toContainEqual({ type: 'input', event: key('up') })
    expect(lockScreen).toHaveBeenCalledOnce()
    expect(commands()).toEqual([true, false])
  })

  it('locks once after a second if key release stalls under the privacy cover', async () => {
    const { lockScreen, commands } = await disconnectWithPendingKeyRelease()
    await vi.advanceTimersByTimeAsync(999)
    expect(lockScreen).not.toHaveBeenCalled()
    expect(commands()).toEqual([true])
    await vi.advanceTimersByTimeAsync(1)
    expect(lockScreen).toHaveBeenCalledOnce()
    expect(commands()).toEqual([true, false])
  })

  it('keeps the cover until lock confirmation when the owner disconnects during key release', async () => {
    const { service, lockScreen, commands } = await disconnectWithPendingKeyRelease()
    const confirmed = Promise.withResolvers<boolean>()
    lockScreen.mockReturnValueOnce(confirmed.promise)
    await service.disconnectAll('kicked_by_owner')
    await vi.advanceTimersByTimeAsync(1000)
    expect(lockScreen).toHaveBeenCalledOnce()
    expect(commands()).toEqual([true])
    confirmed.resolve(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(commands()).toEqual([true, false])
    expect(lockScreen).toHaveBeenCalledOnce()
  })

  it('locks once without a privacy cover when key release stalls', async () => {
    const { lockScreen, commands } = await disconnectWithPendingKeyRelease(false)
    await vi.advanceTimersByTimeAsync(2000)
    expect(lockScreen).toHaveBeenCalledOnce()
    expect(commands()).toEqual([])
  })

  it('locks immediately if the cover drops during key release', async () => {
    const { lockScreen, dropCover, delivered } = await disconnectWithPendingKeyRelease()
    dropCover()
    expect(lockScreen).toHaveBeenCalledOnce()
    delivered.resolve()
    await vi.advanceTimersByTimeAsync(1000)
    expect(lockScreen).toHaveBeenCalledOnce()
  })

  it('does not repeat a lock already requested when the cover drops after key release', async () => {
    const { lockScreen, dropCover, delivered } = await disconnectWithPendingKeyRelease()
    const confirmed = Promise.withResolvers<boolean>()
    lockScreen.mockReturnValueOnce(confirmed.promise)
    delivered.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(lockScreen).toHaveBeenCalledOnce()
    dropCover()
    confirmed.resolve(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(lockScreen).toHaveBeenCalledOnce()
  })

  it('cancels the pending lock if another controller connects during key release', async () => {
    const { service, connect, lockScreen, commands } = await disconnectWithPendingKeyRelease()
    connect('second')
    await vi.advanceTimersByTimeAsync(1000)
    expect(service.getStatus().activeController?.viewerId).toBe('rd_second')
    expect(lockScreen).not.toHaveBeenCalled()
    expect(commands()).toEqual([true])
  })

  it.each([true, false])(
    'locks on an aborted privacy cover handshake only after takeover (%s)',
    async (takeover) => {
      const { service, lockScreen, connect, set, result, commands } = privacyHost()
      if (takeover) {
        const a = connect('first')
        await vi.advanceTimersByTimeAsync(0)
        a.request(false)
        await vi.advanceTimersByTimeAsync(0)
        expect(commands()).toEqual([true, false])
        set.mockClear()
      }
      const done = Promise.withResolvers<boolean>()
      lockScreen.mockReturnValueOnce(done.promise)
      const slow = Promise.withResolvers<CoverResult>()
      set.mockReturnValueOnce(slow.promise)
      const b = connect('second')
      await vi.advanceTimersByTimeAsync(0)
      expect(commands()).toEqual([true])
      b.close()
      slow.resolve(result(true))
      await vi.advanceTimersByTimeAsync(0)
      expect(service.getStatus().activeController).toBeNull()
      expect(lockScreen).toHaveBeenCalledTimes(takeover ? 1 : 0)
      expect(commands()).toEqual(takeover ? [true] : [true, false])
      done.resolve(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(commands()).toEqual([true, false])
    },
  )

  it.each(['owner', 'remote'])(
    'locks on %s disconnect during privacy cover removal',
    async (who) => {
      const { service, lockScreen, connect, set, result, commands } = privacyHost()
      const a = connect('first')
      await vi.advanceTimersByTimeAsync(0)
      const slow = Promise.withResolvers<CoverResult>()
      set.mockReturnValueOnce(slow.promise)
      a.request(false)
      await vi.advanceTimersByTimeAsync(0)
      expect(commands()).toEqual([true, false])
      if (who === 'owner') await service.disconnectByOwner()
      else a.close()
      await vi.advanceTimersByTimeAsync(0)
      expect(lockScreen).toHaveBeenCalledOnce()
      slow.resolve(result(false))
      await vi.advanceTimersByTimeAsync(0)
      expect(lockScreen).toHaveBeenCalledOnce()
    },
  )

  async function failedLocks(readOnly = false) {
    const h = privacyHost()
    h.lockScreen.mockResolvedValue(false)
    const a = h.connect('first', readOnly ? 'view' : 'control')
    await vi.advanceTimersByTimeAsync(0)
    if (readOnly) {
      a.request(true)
      await vi.advanceTimersByTimeAsync(0)
      h.move()
    } else a.close()
    await vi.advanceTimersByTimeAsync(9999)
    expect(h.lockScreen).toHaveBeenCalledTimes(2)
    expect(h.service.getIndicatorState()).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(h.service.getIndicatorState()).toMatchObject({
      mode: 'view',
      covered: true,
      lockFailed: true,
      viewerCount: readOnly ? 1 : 0,
    })
    return h
  }

  it.each(['success', 'failure', 'timeout', 'read-only'])(
    'makes one last lock attempt on local privacy cover removal (%s)',
    async (how) => {
      const { service, lockScreen, commands } = await failedLocks(how === 'read-only')
      const last = Promise.withResolvers<boolean>()
      lockScreen.mockReturnValueOnce(last.promise)
      await service.disconnectByOwner()
      expect(service.getStatus().viewerCount).toBe(0)
      expect(lockScreen).toHaveBeenCalledTimes(4)
      expect(commands()).toEqual([true])
      if (how === 'timeout') {
        await vi.advanceTimersByTimeAsync(2999)
        expect(commands()).toEqual([true])
        await vi.advanceTimersByTimeAsync(1)
      } else last.resolve(how === 'success')
      await vi.advanceTimersByTimeAsync(0)
      expect(commands()).toEqual([true, false])
      expect(service.getIndicatorState()).toBeNull()
      last.resolve(false)
      await vi.advanceTimersByTimeAsync(60000)
      expect(lockScreen).toHaveBeenCalledTimes(4)
    },
  )

  it('keeps the privacy cover indefinitely and still retries on input', async () => {
    const { service, lockScreen, commands, move } = await failedLocks()
    await vi.advanceTimersByTimeAsync(86400000)
    expect(commands()).not.toContain(false)
    expect(lockScreen).toHaveBeenCalledTimes(3)
    expect(service.getIndicatorState()?.lockFailed).toBe(true)
    lockScreen.mockResolvedValueOnce(true)
    move()
    await vi.advanceTimersByTimeAsync(0)
    expect(commands().at(-1)).toBe(false)
    expect(service.getIndicatorState()).toBeNull()
  })

  it.each(['quit', 'turned off'])(
    'locks before it stops a helper that covers the screen (%s)',
    async (how) => {
      const { service, bridge, settings, lockScreen, connect } = privacyHost()
      settings.autoLockOnDisconnect = false
      connect('first')
      await vi.advanceTimersByTimeAsync(0)
      const locked = Promise.withResolvers<boolean>()
      lockScreen.mockReturnValueOnce(locked.promise)
      if (how === 'quit') void service.dispose()
      else {
        settings.enabled = false
        service.onSettingsChanged(settings)
      }
      await vi.advanceTimersByTimeAsync(0)
      expect(lockScreen).toHaveBeenCalledOnce()
      expect(bridge.stopCalls).toBe(0)
      locked.resolve(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(bridge.stopCalls).toBe(1)
      expect(lockScreen).toHaveBeenCalledOnce()
    },
  )

  it('waits for an in-flight disconnect lock before stopping the helper', async () => {
    const { service, bridge, lockScreen, connect } = privacyHost()
    const a = connect('first')
    await vi.advanceTimersByTimeAsync(0)
    const locked = Promise.withResolvers<boolean>()
    lockScreen.mockReturnValueOnce(locked.promise)
    a.close()
    await vi.advanceTimersByTimeAsync(0)
    expect(lockScreen).toHaveBeenCalledOnce()
    const stopped = service.dispose()
    await vi.advanceTimersByTimeAsync(0)
    expect(bridge.stopCalls).toBe(0)
    locked.resolve(true)
    await stopped
    expect(bridge.stopCalls).toBe(1)
    expect(lockScreen).toHaveBeenCalledOnce()
  })

  it('does not lock twice when quitting during removal after a confirmed lock', async () => {
    const { service, lockScreen, connect, set, result, commands } = privacyHost()
    const a = connect('first')
    await vi.advanceTimersByTimeAsync(0)
    const removed = Promise.withResolvers<CoverResult>()
    set.mockReturnValueOnce(removed.promise)
    a.close()
    await vi.advanceTimersByTimeAsync(0)
    expect(commands()).toEqual([true, false])
    await service.dispose()
    removed.resolve(result(false))
    await vi.advanceTimersByTimeAsync(0)
    expect(lockScreen).toHaveBeenCalledOnce()
  })

  it('locks on quit while the helper has not confirmed a requested removal', async () => {
    const { service, settings, lockScreen, connect, set, result, commands } = privacyHost()
    settings.autoLockOnDisconnect = false
    const a = connect('first')
    await vi.advanceTimersByTimeAsync(0)
    const removed = Promise.withResolvers<CoverResult>()
    set.mockReturnValueOnce(removed.promise)
    a.request(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(commands()).toEqual([true, false])
    await service.dispose()
    removed.resolve(result(false))
    await vi.advanceTimersByTimeAsync(0)
    expect(lockScreen).toHaveBeenCalledOnce()
  })

  it('shares the lock when quitting while Remote Desktop is turning off', async () => {
    const { service, settings, bridge, lockScreen, connect } = privacyHost()
    connect('first')
    await vi.advanceTimersByTimeAsync(0)
    const locked = Promise.withResolvers<boolean>()
    lockScreen.mockReturnValueOnce(locked.promise)
    settings.enabled = false
    service.onSettingsChanged(settings)
    await vi.advanceTimersByTimeAsync(0)
    const stopped = service.dispose()
    await vi.advanceTimersByTimeAsync(0)
    expect(bridge.stopCalls).toBe(0)
    locked.resolve(true)
    await stopped
    expect(lockScreen).toHaveBeenCalledOnce()
  })

  it('does not lock when it stops without a cover', async () => {
    const { service, settings, lockScreen, connect } = privacyHost(false)
    settings.autoLockOnDisconnect = false
    connect('first')
    await vi.advanceTimersByTimeAsync(0)
    await service.dispose()
    expect(lockScreen).not.toHaveBeenCalled()
  })

  it('reports a cover that outlasts the indicator and lets the owner lock it', async () => {
    const { service, settings, lockScreen, onIndicatorChange, connect } = privacyHost()
    settings.autoLockOnDisconnect = false
    const a = connect('first')
    await vi.advanceTimersByTimeAsync(0)
    a.close()
    await vi.advanceTimersByTimeAsync(0)
    expect(onIndicatorChange).toHaveBeenLastCalledWith(null, true)
    expect(lockScreen).not.toHaveBeenCalled()
    await service.disconnectByOwner()
    expect(lockScreen).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(0)
    expect(onIndicatorChange).toHaveBeenLastCalledWith(null, false)
  })

  it('resets privacy cover lock failures when another controller arrives', async () => {
    const { service, lockScreen, commands, connect } = await failedLocks()
    const next = connect('next')
    await vi.advanceTimersByTimeAsync(0)
    expect(service.getIndicatorState()).toMatchObject({ mode: 'control', covered: true })
    expect(service.getIndicatorState()?.lockFailed).toBeUndefined()
    next.close()
    await vi.advanceTimersByTimeAsync(0)
    expect(lockScreen).toHaveBeenCalledTimes(4)
    expect(service.getIndicatorState()).toBeNull()
    expect(commands()).toEqual([true])
  })

  it('cleans up controller, display-sleep blocker, indicator, and capture stream when connectDataLanePort closes during handleOpen', async () => {
    const bridge = new MockPluginBridge()
    const origEnsureStarted = bridge.ensureStarted.bind(bridge)
    const origOpenStreams = bridge.openViewerStreams.bind(bridge)

    let ensureGate: ReturnType<typeof createDeferred> | null = null
    let openStreamsGate: ReturnType<typeof createDeferred> | null = null
    let pauseGate: ReturnType<typeof createDeferred> | null = null

    bridge.ensureStarted = async () => {
      if (ensureGate) await ensureGate.promise
      return origEnsureStarted()
    }
    bridge.openViewerStreams = async (params) => {
      const handle = await origOpenStreams(params)
      if (openStreamsGate) await openStreamsGate.promise
      return handle
    }

    let computerHold: ComputerHold | null = null
    const settings: RemoteDesktopSettings = {
      ...DEFAULT_REMOTE_DESKTOP_SETTINGS,
      enabled: true,
      autoLockOnDisconnect: true,
    }
    const blockerTracker = makeBlockerTracker()
    const lockScreen = vi.fn(async () => true)
    let onIndicatorHook: ((indicator: RemoteDesktopIndicatorState | null) => void) | null = null
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/fake/bin',
      getComputerHold: () => computerHold,
      pauseComputerUse: async () => {
        if (pauseGate) await pauseGate.promise
      },
      onIndicatorChange: (ind) => onIndicatorHook?.(ind),
      displaySleepBlocker: blockerTracker.blocker,
      lockScreen,
      bridge,
    })

    // 1. Port closes while ensurePluginStarted is still in flight.
    ensureGate = createDeferred()
    const port1 = createLanePortHarness()
    service.connectDataLanePort(
      { deviceId: 'dev-drop-1', deviceName: 'Laptop 1', via: 'p2p', role: 'owner' },
      REMOTE_DESKTOP_CONTROL_CHANNEL,
      { viewerId: 'rd_drop_ensure', mode: 'control' },
      port1.port,
    )
    port1.disconnectFromRemote()
    ensureGate.resolve()
    ensureGate = null
    await flushAsync()

    expect(port1.sent).toEqual([])
    expect(bridge.viewerHandles.has('rd_drop_ensure')).toBe(false)
    expect(service.getStatus().viewerCount).toBe(0)
    expect(service.getStatus().activeController).toBeNull()
    expect(blockerTracker.active.size).toBe(0)
    expect(service.getIndicatorState()).toBeNull()
    expect(lockScreen).not.toHaveBeenCalled()

    // 2. Remote sends `lane.close` while bridge.openViewerStreams is in flight.
    openStreamsGate = createDeferred()
    const port2 = createLanePortHarness()
    service.connectDataLanePort(
      { deviceId: 'dev-drop-2', deviceName: 'Laptop 2', via: 'p2p', role: 'owner' },
      REMOTE_DESKTOP_CONTROL_CHANNEL,
      { viewerId: 'rd_drop_streams', mode: 'control' },
      port2.port,
    )
    await flushAsync()
    expect(bridge.viewerHandles.has('rd_drop_streams')).toBe(true)
    port2.deliverFromRemote({ type: 'lane.close' })
    openStreamsGate.resolve()
    openStreamsGate = null
    await flushAsync()

    const droppedStreamHandle = bridge.viewerHandles.get('rd_drop_streams')!
    expect(droppedStreamHandle.closeCalls).toBe(1)
    expect(droppedStreamHandle.sentControls).toEqual([])
    expect(bridge.disconnectAllCalls).toBeGreaterThanOrEqual(1)
    expect(port2.sent).toEqual([])
    expect(service.getStatus().viewerCount).toBe(0)
    expect(service.getStatus().activeController).toBeNull()
    expect(blockerTracker.active.size).toBe(0)
    expect(service.getIndicatorState()).toBeNull()
    expect(lockScreen).not.toHaveBeenCalled()

    // 3. Port closes AFTER handleOpen inserted ViewerRecord and acquired display-sleep blocker
    // (while awaiting pauseComputerUse).
    computerHold = {
      sessionId: 'sess-cu-1',
      agentId: 'claude-code',
      agentName: 'Claude Code',
      app: 'Terminal',
      appPath: null,
      window: null,
      control: 'agent',
      act: null,
    }
    pauseGate = createDeferred()
    const port3 = createLanePortHarness()
    service.connectDataLanePort(
      { deviceId: 'dev-drop-3', deviceName: 'Laptop 3', via: 'p2p', role: 'owner' },
      REMOTE_DESKTOP_CONTROL_CHANNEL,
      { viewerId: 'rd_drop_pause', mode: 'control' },
      port3.port,
    )
    await flushAsync()
    // Blocker and activeController are temporarily held mid-handleOpen before pauseComputerUse resolves.
    expect(blockerTracker.active.size).toBe(1)
    expect(service.getStatus().activeController?.viewerId).toBe('rd_drop_pause')

    port3.disconnectFromRemote()
    pauseGate.resolve()
    pauseGate = null
    computerHold = null
    await flushAsync()

    const droppedPauseHandle = bridge.viewerHandles.get('rd_drop_pause')!
    expect(droppedPauseHandle.closeCalls).toBe(1)
    expect(droppedPauseHandle.sentControls).toEqual([])
    expect(port3.sent).toEqual([])
    expect(service.getStatus().viewerCount).toBe(0)
    expect(service.getStatus().activeController).toBeNull()
    expect(blockerTracker.active.size).toBe(0)
    expect(service.getIndicatorState()).toBeNull()
    expect(lockScreen).not.toHaveBeenCalled()

    // 3b. Port closes right as handleOpen returns (inside syncIndicator), exercising
    // attachDataLane's post-handleOpen rollback path without sending session.start or lane.ack.
    const port3b = createLanePortHarness()
    onIndicatorHook = (ind) => {
      if (ind !== null) {
        onIndicatorHook = null
        port3b.disconnectFromRemote()
      }
    }
    service.connectDataLanePort(
      { deviceId: 'dev-drop-3b', deviceName: 'Laptop 3b', via: 'p2p', role: 'owner' },
      REMOTE_DESKTOP_CONTROL_CHANNEL,
      { viewerId: 'rd_drop_after_open', mode: 'control' },
      port3b.port,
    )
    await flushAsync()

    const droppedAfterOpenHandle = bridge.viewerHandles.get('rd_drop_after_open')!
    expect(droppedAfterOpenHandle.closeCalls).toBe(1)
    expect(droppedAfterOpenHandle.sentControls).toEqual([])
    expect(port3b.sent).toEqual([])
    expect(service.getStatus().viewerCount).toBe(0)
    expect(service.getStatus().activeController).toBeNull()
    expect(blockerTracker.active.size).toBe(0)
    expect(service.getIndicatorState()).toBeNull()
    expect(lockScreen).not.toHaveBeenCalled()

    // 4. Subsequent device connects cleanly without needing takeOver, acquires control + blocker,
    // and an aborted takeOver challenger mid-handshake does not demote or disrupt it.
    const port4 = createLanePortHarness()
    service.connectDataLanePort(
      { deviceId: 'dev-healthy', deviceName: 'Healthy Client', via: 'p2p', role: 'owner' },
      REMOTE_DESKTOP_CONTROL_CHANNEL,
      { viewerId: 'rd_healthy', mode: 'control' },
      port4.port,
    )
    await flushAsync()

    expect(port4.sent.some((m) => m.type === 'lane.ack' && m.ok === true)).toBe(true)
    expect(service.getStatus().viewerCount).toBe(1)
    expect(service.getStatus().activeController?.viewerId).toBe('rd_healthy')
    expect(blockerTracker.active.size).toBe(1)
    expect(service.getIndicatorState()).not.toBeNull()

    const disconnectAllBeforeChallenger = bridge.disconnectAllCalls
    openStreamsGate = createDeferred()
    const challengerPort = createLanePortHarness()
    service.connectDataLanePort(
      { deviceId: 'dev-challenger', deviceName: 'Challenger', via: 'p2p', role: 'owner' },
      REMOTE_DESKTOP_CONTROL_CHANNEL,
      { viewerId: 'rd_challenger', mode: 'control', takeOver: true },
      challengerPort.port,
    )
    await flushAsync()
    challengerPort.disconnectFromRemote()
    openStreamsGate.resolve()
    openStreamsGate = null
    await flushAsync()

    expect(bridge.viewerHandles.get('rd_challenger')!.closeCalls).toBe(1)
    expect(bridge.disconnectAllCalls).toBe(disconnectAllBeforeChallenger)
    expect(service.getStatus().viewerCount).toBe(1)
    expect(service.getStatus().activeController?.viewerId).toBe('rd_healthy')
    expect(blockerTracker.active.size).toBe(1)

    // Normal post-handshake disconnect of the active controller still triggers cleanup + autoLock.
    port4.disconnectFromRemote()
    await flushAsync()

    expect(bridge.viewerHandles.get('rd_healthy')!.closeCalls).toBe(1)
    expect(service.getStatus().viewerCount).toBe(0)
    expect(service.getStatus().activeController).toBeNull()
    expect(blockerTracker.active.size).toBe(0)
    expect(service.getIndicatorState()).toBeNull()
    expect(lockScreen).toHaveBeenCalledTimes(1)

    await service.dispose()
  })

  it('aborts cleanly when connectDataLanePort receives lane.end during macOS display wake or arrives already closed', async () => {
    const bridge = new MockPluginBridge()
    bridge.state = {
      ...bridge.state,
      displays: [],
    }
    let awake = false
    const wakeGate = createDeferred()
    bridge.probe = async () => {
      bridge.state = {
        ...bridge.state,
        displays: awake ? structuredClone(TEST_DISPLAYS) : [],
      }
      return structuredClone(bridge.state)
    }

    const blockerTracker = makeBlockerTracker()
    const settings: RemoteDesktopSettings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/fake/bin',
      wakeDisplay: async () => {
        await wakeGate.promise
        awake = true
        return true
      },
      inspectDisplayState: async () => (awake ? 'active' : 'asleep'),
      displaySleepBlocker: blockerTracker.blocker,
      wakeRetryDelaysMs: [0],
      bridge,
    })

    // 1. Disconnect via `lane.end` while macOS display wake is in flight.
    const wakePort = createLanePortHarness()
    service.connectDataLanePort(
      { deviceId: 'dev-wake', deviceName: 'Wake Client', via: 'direct', role: 'owner' },
      REMOTE_DESKTOP_CONTROL_CHANNEL,
      { viewerId: 'rd_drop_wake', mode: 'control' },
      wakePort.port,
    )
    await flushAsync()
    wakePort.deliverFromRemote({ type: 'lane.end' })
    wakeGate.resolve()
    await flushAsync()

    expect(wakePort.sent).toEqual([])
    expect(bridge.viewerHandles.has('rd_drop_wake')).toBe(false)
    expect(service.getStatus().viewerCount).toBe(0)
    expect(service.getStatus().activeController).toBeNull()
    expect(blockerTracker.active.size).toBe(0)
    expect(service.getIndicatorState()).toBeNull()

    // 2. Port already closed when onClose is registered -> immediately triggers close guard.
    const closedPort = createLanePortHarness({ alreadyClosed: true })
    service.connectDataLanePort(
      { deviceId: 'dev-already-closed', deviceName: 'Closed Client', via: 'p2p', role: 'owner' },
      REMOTE_DESKTOP_CONTROL_CHANNEL,
      { viewerId: 'rd_already_closed', mode: 'control' },
      closedPort.port,
    )
    await flushAsync()

    expect(closedPort.sent).toEqual([])
    expect(bridge.viewerHandles.has('rd_already_closed')).toBe(false)
    expect(service.getStatus().viewerCount).toBe(0)
    expect(service.getStatus().activeController).toBeNull()
    expect(blockerTracker.active.size).toBe(0)

    await service.dispose()
  })

  it('rolls back viewer, controller, sleep blocker, and capture stream when DataLaneRouter stream cancels before accept', async () => {
    const bridge = new MockPluginBridge()
    const blockerTracker = makeBlockerTracker()
    const lockScreen = vi.fn(async () => true)
    const settings: RemoteDesktopSettings = {
      ...DEFAULT_REMOTE_DESKTOP_SETTINGS,
      enabled: true,
      autoLockOnDisconnect: true,
    }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/fake/bin',
      displaySleepBlocker: blockerTracker.blocker,
      lockScreen,
      bridge,
    })

    const router = new DataLaneRouter()
    const offLane = service.registerDataLane(router)
    const device: PairedDevice = {
      id: '99999999999999999999999999999999',
      publicKey: '',
      name: 'Cancelled Stream Client',
      kind: 'desktop',
      platform: 'darwin',
      model: '',
      addedAt: 0,
      lastConnectedAt: Date.now(),
      account: null,
    }
    const ctrlTarget: LaneTarget = {
      kind: 'plugin',
      pluginId: REMOTE_DESKTOP_ID,
      channel: REMOTE_DESKTOP_CONTROL_CHANNEL,
    }

    // Simulate StreamMux returning an already-closed MuxStream because the peer cancelled
    // `lane.open` while `handleOpen` was awaiting.
    const alreadyClosedStream: MuxStream = {
      id: 1,
      target: ctrlTarget,
      sendCredit: 262_144,
      receiveWindow: 262_144,
      localEnded: false,
      remoteEnded: false,
      closed: true,
      done: Promise.resolve(),
      write: async () => {},
      end: async () => {},
      cancel: async () => {},
      consume: () => {},
      grantCredit: () => {},
      onData: () => () => {},
      onEnd: () => () => {},
      onClose: () => () => {},
    }

    await router.dispatch({
      streamId: 1,
      device,
      via: 'direct',
      acceptVia: 'p2p',
      viaMainRelay: false,
      viaOfficialRelay: false,
      target: ctrlTarget,
      meta: { viewerId: 'rd_mux_cancelled', mode: 'control' },
      initWindow: 262_144,
      accept: () => alreadyClosedStream,
      reject: (err) => {
        throw new Error(`Unexpected reject: ${err?.message ?? 'unknown'}`)
      },
    })
    await flushAsync()

    const handle = bridge.viewerHandles.get('rd_mux_cancelled')!
    expect(handle.closeCalls).toBe(1)
    expect(bridge.disconnectAllCalls).toBeGreaterThanOrEqual(1)
    expect(service.getStatus().viewerCount).toBe(0)
    expect(service.getStatus().activeController).toBeNull()
    expect(blockerTracker.active.size).toBe(0)
    expect(service.getIndicatorState()).toBeNull()
    expect(lockScreen).not.toHaveBeenCalled()

    // Another viewer can immediately acquire control without takeOver.
    const pair = createMemoryPortPair()
    service.connectRemotePort(
      { deviceId: 'dev-next', deviceName: 'Next Viewer', via: 'direct' },
      pair.host,
    )
    const opened = (await pair.rpc('remoteDesktop.open', { mode: 'control' })) as {
      viewerId: string
      mode: string
    }
    expect(opened.mode).toBe('control')
    expect(service.getStatus().activeController?.viewerId).toBe(opened.viewerId)

    offLane()
    await service.dispose()
  })
})

describe('Remote Desktop handleAgentCall concurrent open coalescing and TOCTOU mutex guards (#7592)', () => {
  const AGENT_CALLER_A = {
    sourceHostName: 'Office Mac',
    sourceSessionId: 'sess-concurrent-a',
    agentId: 'claude-code',
    agentName: 'Claude Code',
    sessionTitle: 'Parallel Screen Ops',
  }

  const AGENT_CALLER_B = {
    sourceHostName: 'Travel Mac',
    sourceSessionId: 'sess-concurrent-b',
    agentId: 'codex',
    agentName: 'Codex',
    sessionTitle: 'Competing Agent',
  }

  function createDeferred() {
    let resolve!: () => void
    const promise = new Promise<void>((res) => {
      resolve = res
    })
    return { promise, resolve }
  }

  function attachAutoJpeg(handle: MockViewerHandle) {
    let seq = 1
    const origSend = handle.sendControl
    handle.sendControl = async (msg) => {
      await origSend(msg)
      if (msg.type === 'video.requestKeyframe') {
        const frameSeq = seq++
        const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9])
        const packet = encodeRemoteDesktopVideoFrame({
          kind: 'jpeg',
          displayIndex: 0,
          cursorIncluded: true,
          hardwareEncoded: false,
          seq: frameSeq,
          timestampUs: frameSeq * 16_000,
          width: 1280,
          height: 800,
          payload: jpeg,
        })
        queueMicrotask(() => handle.emitVideo(packet))
      }
    }
  }

  function createConcurrentAgentHarness(opts?: {
    idleMs?: number
    computerHold?: ComputerHold | null
  }) {
    const bridge = new MockPluginBridge()
    const settings: RemoteDesktopSettings = {
      ...DEFAULT_REMOTE_DESKTOP_SETTINGS,
      enabled: true,
      autoLockOnDisconnect: true,
    }
    let computerHold: ComputerHold | null = opts?.computerHold ?? null
    const lockScreen = vi.fn(async () => true)
    let nextBlockerId = 1
    const activeBlockers = new Set<number>()

    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      getComputerUseEnabled: () => true,
      getAllowRemoteAgentAutomation: () => true,
      getHostName: () => 'Studio Mac',
      program: '/fake/rd-bin',
      getComputerHold: () => computerHold,
      displaySleepBlocker: {
        start: () => {
          const id = nextBlockerId++
          activeBlockers.add(id)
          return id
        },
        stop: (id: number) => {
          activeBlockers.delete(id)
        },
        isStarted: (id: number) => activeBlockers.has(id),
      },
      lockScreen,
      bridge,
      agentFrameTimeoutMs: 2_000,
      agentIdleReleaseMs: opts?.idleMs ?? 60_000,
    })

    return {
      bridge,
      service,
      settings,
      lockScreen,
      activeBlockers,
      setComputerHold: (hold: ComputerHold | null) => {
        computerHold = hold
      },
    }
  }

  it('honors an owner disconnect while the first agent read waits for startup', async () => {
    const { bridge, service } = createConcurrentAgentHarness()
    const ready = createDeferred()
    const start = bridge.ensureStarted.bind(bridge)
    vi.spyOn(bridge, 'ensureStarted').mockImplementationOnce(async () => {
      await ready.promise
      return start()
    })
    const read = (turnId: string) =>
      service.handleAgentCall(
        'dev-office',
        { ...AGENT_CALLER_A, turnId },
        'computer_screen_snapshot',
        {},
      )
    const open = bridge.openViewerStreams.bind(bridge)
    vi.spyOn(bridge, 'openViewerStreams').mockImplementation(async (params) => {
      const viewer = (await open(params)) as MockViewerHandle
      attachAutoJpeg(viewer)
      return viewer
    })
    try {
      const pending = read('office:1')
      expect(bridge.ensureStarted).toHaveBeenCalledOnce()
      await service.disconnectByOwner()
      ready.resolve()
      expect((await pending).structuredContent?.code).toBe('stopped')
      expect((await read('office:1')).structuredContent?.code).toBe('stopped')
      expect(bridge.openViewerStreams).not.toHaveBeenCalled()
      expect(service.getStatus().viewerCount).toBe(0)
      expect((await read('office:2')).isError).not.toBe(true)
    } finally {
      ready.resolve()
      await service.dispose()
    }
  })

  it('coalesces parallel same-key handleAgentCall opens without leaking orphan viewers, streams, or timers', async () => {
    const h = createConcurrentAgentHarness({ idleMs: 60_000 })
    const origOpen = h.bridge.openViewerStreams.bind(h.bridge)
    const openGate = createDeferred()
    let openCalls = 0
    h.bridge.openViewerStreams = async (params) => {
      openCalls++
      const handle = (await origOpen(params)) as MockViewerHandle
      attachAutoJpeg(handle)
      await openGate.promise
      return handle
    }

    const snap1Promise = h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER_A,
      'computer_screen_snapshot',
      {},
    )
    const snap2Promise = h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER_A,
      'computer_screen_snapshot',
      {},
    )

    await vi.waitFor(() => expect(openCalls).toBe(1))
    openGate.resolve()

    const [snap1, snap2] = await Promise.all([snap1Promise, snap2Promise])
    expect(snap1.isError).toBeUndefined()
    expect(snap2.isError).toBeUndefined()
    expect(openCalls).toBe(1)
    expect(h.bridge.viewerHandles.size).toBe(1)
    expect(h.service.getStatus().viewerCount).toBe(1)
    expect(h.activeBlockers.size).toBe(0)

    const [onlyViewerId, onlyHandle] = [...h.bridge.viewerHandles.entries()][0]!
    expect(h.service.getStatus().activeController?.viewerId).toBe(onlyViewerId)
    expect(onlyHandle.sentControls.filter((c) => c.type === 'session.start')).toHaveLength(1)
    expect(onlyHandle.sentControls[0]?.type).toBe('session.start')
    const pauseEvents = onlyHandle.sentControls.filter(
      (c): c is Extract<RemoteDesktopHostToPluginControl, { type: 'video.pause' }> =>
        c.type === 'video.pause',
    )
    expect(pauseEvents.at(-1)?.paused).toBe(true)

    h.service.handleAgentControl('dev-office', AGENT_CALLER_A.sourceSessionId, 'release')
    await vi.waitFor(() => expect(onlyHandle.closeCalls).toBe(1))
    expect(h.service.getStatus().viewerCount).toBe(0)
    expect(h.service.getStatus().activeController).toBeNull()
    expect(h.lockScreen).not.toHaveBeenCalled()

    await h.service.dispose()

    // Also verify parallel snapshot + act on the same key waits for session.start and initial
    // video.pause(true) to finish before dispatching input or keyframe requests.
    const h2 = createConcurrentAgentHarness({ idleMs: 60_000 })
    const origOpen2 = h2.bridge.openViewerStreams.bind(h2.bridge)
    const startGate2 = createDeferred()
    let openCalls2 = 0
    let startEntered = false
    h2.bridge.openViewerStreams = async (params) => {
      openCalls2++
      const handle = (await origOpen2(params)) as MockViewerHandle
      attachAutoJpeg(handle)
      const wrappedSend = handle.sendControl
      handle.sendControl = async (msg) => {
        if (msg.type === 'session.start') {
          startEntered = true
          await startGate2.promise
        }
        await wrappedSend(msg)
      }
      return handle
    }

    const parallelSnap = h2.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER_A,
      'computer_screen_snapshot',
      {},
    )
    await vi.waitFor(() => expect(startEntered).toBe(true))

    const parallelAct = h2.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER_A,
      'computer_screen_act',
      { action: 'click', x: 0.25, y: 0.75 },
    )
    // Give parallelAct enough microtasks to reach ensureAgentVisionSession while session.start is pending.
    for (let i = 0; i < 6; i++) await Promise.resolve()
    const [singleId, singleHandle] = [...h2.bridge.viewerHandles.entries()][0]!
    expect(singleHandle.sentControls).toEqual([])

    startGate2.resolve()

    const [resSnap, resAct] = await Promise.all([parallelSnap, parallelAct])
    expect(resSnap.isError).toBeUndefined()
    expect(resAct.isError).toBeUndefined()
    expect(openCalls2).toBe(1)
    expect(h2.bridge.viewerHandles.size).toBe(1)
    expect(h2.service.getStatus().viewerCount).toBe(1)
    expect(h2.service.getStatus().activeController?.viewerId).toBe(singleId)
    expect(singleHandle.sentControls[0]?.type).toBe('session.start')
    expect(singleHandle.sentControls[1]).toEqual({ type: 'video.pause', paused: true })
    expect(singleHandle.sentControls).toContainEqual({
      type: 'input',
      event: { kind: 'mouseButton', button: 'left', action: 'click', x: 0.25, y: 0.75 },
    })

    await h2.service.dispose()
  })

  it('aborts and closes new Agent streams with busy when a human acquires control during openViewerStreams', async () => {
    const h = createConcurrentAgentHarness()
    const origOpen = h.bridge.openViewerStreams.bind(h.bridge)
    const agentOpenGate = createDeferred()
    let agentOpenCalls = 0
    let agentViewerId: string | null = null

    h.bridge.openViewerStreams = async (params) => {
      const handle = (await origOpen(params)) as MockViewerHandle
      if (params.viewerId.startsWith('rd_agent_')) {
        agentOpenCalls++
        agentViewerId = params.viewerId
        attachAutoJpeg(handle)
        await agentOpenGate.promise
      }
      return handle
    }

    // Two coalesced Agent calls race with a human viewer acquiring control mid-open.
    const agentCall1 = h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER_A,
      'computer_screen_snapshot',
      {},
    )
    const agentCall2 = h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER_A,
      'computer_screen_act',
      { action: 'click', x: 0.5, y: 0.5 },
    )

    await vi.waitFor(() => expect(agentOpenCalls).toBe(1))

    const humanPort = createMemoryPortPair()
    h.service.connectRemotePort(
      { deviceId: 'dev-human', deviceName: 'iPad Pro', via: 'direct', role: 'owner' },
      humanPort.host,
    )
    const humanOpen = (await humanPort.rpc('remoteDesktop.open', {
      mode: 'control',
      codec: 'jpeg',
      quality: 'auto',
    })) as { viewerId: string; mode: string }
    expect(humanOpen.mode).toBe('control')
    expect(h.service.getStatus().activeController?.viewerId).toBe(humanOpen.viewerId)

    // Unblock Agent's in-flight openViewerStreams after the human already owns control.
    agentOpenGate.resolve()
    const [res1, res2] = await Promise.all([agentCall1, agentCall2])

    for (const res of [res1, res2]) {
      expect(res.isError).toBe(true)
      expect(res.structuredContent?.code).toBe('busy')
      expect(String(res.structuredContent?.message ?? '')).toContain('iPad Pro')
    }

    expect(agentOpenCalls).toBe(1)
    const agentHandle = h.bridge.viewerHandles.get(agentViewerId!)!
    expect(agentHandle.closeCalls).toBe(1)
    expect(agentHandle.sentControls).toEqual([])
    expect(h.bridge.disconnectAllCalls).toBe(0)

    // Human viewer stays the sole active controller and is never demoted.
    expect(h.service.getStatus().viewerCount).toBe(1)
    expect(h.service.getStatus().activeController?.viewerId).toBe(humanOpen.viewerId)
    expect(humanPort.clientEvents.filter((e) => e.type === 'remoteDesktop.modeChanged')).toEqual([])

    const humanHandle = h.bridge.viewerHandles.get(humanOpen.viewerId)!
    await humanPort.rpc('remoteDesktop.input', {
      viewerId: humanOpen.viewerId,
      event: { kind: 'mouseButton', button: 'left', action: 'click', x: 0.2, y: 0.3 },
    })
    expect(humanHandle.sentControls).toContainEqual({
      type: 'input',
      event: { kind: 'mouseButton', button: 'left', action: 'click', x: 0.2, y: 0.3 },
    })
    expect(h.lockScreen).not.toHaveBeenCalled()

    await h.service.dispose()
  })

  it('enforces single-controller mutex across competing Agents and concurrent local Computer Use holds', async () => {
    const h = createConcurrentAgentHarness()
    const origOpen = h.bridge.openViewerStreams.bind(h.bridge)
    const gatesByDevice = new Map<string, ReturnType<typeof createDeferred>>()
    const viewerByDevice = new Map<string, string>()

    h.bridge.openViewerStreams = async (params) => {
      const handle = (await origOpen(params)) as MockViewerHandle
      attachAutoJpeg(handle)
      viewerByDevice.set(params.peerDeviceId, params.viewerId)
      const gate = createDeferred()
      gatesByDevice.set(params.peerDeviceId, gate)
      await gate.promise
      return handle
    }

    const callA = h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER_A,
      'computer_screen_snapshot',
      {},
    )
    const callB = h.service.handleAgentCall(
      'dev-travel',
      AGENT_CALLER_B,
      'computer_screen_snapshot',
      {},
    )

    await vi.waitFor(() => {
      expect(gatesByDevice.has('dev-office')).toBe(true)
      expect(gatesByDevice.has('dev-travel')).toBe(true)
    })

    // Agent A completes openViewerStreams first and claims activeControllerId.
    gatesByDevice.get('dev-office')!.resolve()
    const resA = await callA
    expect(resA.isError).toBeUndefined()
    const viewerAId = viewerByDevice.get('dev-office')!
    expect(h.service.getStatus().activeController?.viewerId).toBe(viewerAId)

    // Agent B completes second -> must immediately close its stream and return busy.
    gatesByDevice.get('dev-travel')!.resolve()
    const resB = await callB
    expect(resB.isError).toBe(true)
    expect(resB.structuredContent?.code).toBe('busy')
    expect(String(resB.structuredContent?.message ?? '')).toContain('Claude Code')

    const viewerBId = viewerByDevice.get('dev-travel')!
    const handleB = h.bridge.viewerHandles.get(viewerBId)!
    expect(handleB.closeCalls).toBe(1)
    expect(handleB.sentControls).toEqual([])
    expect(h.bridge.disconnectAllCalls).toBe(0)
    expect(h.service.getStatus().viewerCount).toBe(1)
    expect(h.service.getStatus().activeController?.viewerId).toBe(viewerAId)

    await h.service.dispose()

    // Local window-level Computer Use hold starting while Agent openViewerStreams is in flight.
    const h2 = createConcurrentAgentHarness()
    const origOpen2 = h2.bridge.openViewerStreams.bind(h2.bridge)
    const openGate = createDeferred()
    let orphanViewerId: string | null = null
    h2.bridge.openViewerStreams = async (params) => {
      const handle = (await origOpen2(params)) as MockViewerHandle
      orphanViewerId = params.viewerId
      await openGate.promise
      return handle
    }

    const pendingAgent = h2.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER_A,
      'computer_screen_snapshot',
      {},
    )
    await vi.waitFor(() => expect(orphanViewerId).not.toBeNull())

    h2.setComputerHold({
      sessionId: 'local-cu-session',
      agentId: 'codex',
      agentName: 'Codex',
      app: 'Xcode',
      appPath: null,
      control: 'agent',
      act: null,
      window: null,
    })
    openGate.resolve()

    const cuBlocked = await pendingAgent
    expect(cuBlocked.isError).toBe(true)
    expect(cuBlocked.structuredContent?.code).toBe('busy')
    expect(String(cuBlocked.structuredContent?.message ?? '')).toContain('Codex')
    expect(h2.bridge.viewerHandles.get(orphanViewerId!)!.closeCalls).toBe(1)
    expect(h2.bridge.disconnectAllCalls).toBe(1)
    expect(h2.service.getStatus().viewerCount).toBe(0)
    expect(h2.service.getStatus().activeController).toBeNull()

    await h2.service.dispose()
  })

  it('tracks openingViewers across human disconnects and cleans up cleanly on release or start error', async () => {
    // 1. Human read-only viewer disconnects while Agent openViewerStreams is in flight:
    //    openingViewers > 0 prevents premature bridge.disconnectAll() (#7591 compatibility).
    const h = createConcurrentAgentHarness()
    const origOpen = h.bridge.openViewerStreams.bind(h.bridge)
    const agentGate = createDeferred()
    let agentViewerId: string | null = null
    h.bridge.openViewerStreams = async (params) => {
      const handle = (await origOpen(params)) as MockViewerHandle
      if (params.viewerId.startsWith('rd_agent_')) {
        agentViewerId = params.viewerId
        attachAutoJpeg(handle)
        await agentGate.promise
      }
      return handle
    }

    const humanPort = createMemoryPortPair()
    h.service.connectRemotePort(
      { deviceId: 'dev-human-view', deviceName: 'iPad View', via: 'direct', role: 'owner' },
      humanPort.host,
    )
    const viewOpen = (await humanPort.rpc('remoteDesktop.open', {
      mode: 'view',
      codec: 'jpeg',
      quality: 'auto',
    })) as { viewerId: string; mode: string }
    expect(viewOpen.mode).toBe('view')

    const agentSnap = h.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER_A,
      'computer_screen_snapshot',
      {},
    )
    await vi.waitFor(() => expect(agentViewerId).not.toBeNull())

    await humanPort.rpc('remoteDesktop.close', { viewerId: viewOpen.viewerId })
    expect(h.bridge.disconnectAllCalls).toBe(0)

    agentGate.resolve()
    const snapRes = await agentSnap
    expect(snapRes.isError).toBeUndefined()
    expect(h.service.getStatus().viewerCount).toBe(1)
    expect(h.service.getStatus().activeController?.viewerId).toBe(agentViewerId)
    await h.service.dispose()

    // 2. Peer disconnect (releaseAgentDevice) during in-flight openViewerStreams aborts cleanly.
    const h2 = createConcurrentAgentHarness()
    const origOpen2 = h2.bridge.openViewerStreams.bind(h2.bridge)
    const releaseGate = createDeferred()
    let releasedViewerId: string | null = null
    h2.bridge.openViewerStreams = async (params) => {
      const handle = (await origOpen2(params)) as MockViewerHandle
      releasedViewerId = params.viewerId
      await releaseGate.promise
      return handle
    }

    const callDuringDisconnect = h2.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER_A,
      'computer_screen_snapshot',
      {},
    )
    await vi.waitFor(() => expect(releasedViewerId).not.toBeNull())
    h2.service.releaseAgentDevice('dev-office')
    releaseGate.resolve()

    const releasedRes = await callDuringDisconnect
    expect(releasedRes.isError).toBe(true)
    expect(releasedRes.structuredContent?.code).toBe('unavailable')
    expect(h2.bridge.viewerHandles.get(releasedViewerId!)!.closeCalls).toBe(1)
    expect(h2.bridge.disconnectAllCalls).toBe(1)
    expect(h2.service.getStatus().viewerCount).toBe(0)
    expect(h2.service.getStatus().activeController).toBeNull()
    expect(h2.service.getIndicatorState()).toBeNull()
    await h2.service.dispose()

    // 3. Failure during session.start rolls back viewer, controller mutex, and plugin stream.
    const h3 = createConcurrentAgentHarness()
    const origOpen3 = h3.bridge.openViewerStreams.bind(h3.bridge)
    let failedStartViewerId: string | null = null
    h3.bridge.openViewerStreams = async (params) => {
      const handle = (await origOpen3(params)) as MockViewerHandle
      failedStartViewerId = params.viewerId
      handle.sendControl = async (msg) => {
        if (msg.type === 'session.start') {
          throw new Error('session.start write failed')
        }
      }
      return handle
    }

    const failedStartRes = await h3.service.handleAgentCall(
      'dev-office',
      AGENT_CALLER_A,
      'computer_screen_snapshot',
      {},
    )
    expect(failedStartRes.isError).toBe(true)
    expect(failedStartRes.structuredContent?.code).toBe('failed')
    expect(h3.bridge.viewerHandles.get(failedStartViewerId!)!.closeCalls).toBe(1)
    expect(h3.bridge.disconnectAllCalls).toBe(1)
    expect(h3.service.getStatus().viewerCount).toBe(0)
    expect(h3.service.getStatus().activeController).toBeNull()
    await h3.service.dispose()
  })

  it('never allows a released session finally-block idle timer to kill a newly reopened session', async () => {
    vi.useFakeTimers()
    try {
      const h = createConcurrentAgentHarness({ idleMs: 5_000 })
      const origOpen = h.bridge.openViewerStreams.bind(h.bridge)
      const firstFrameGate = createDeferred()
      let openIndex = 0
      h.bridge.openViewerStreams = async (params) => {
        const idx = ++openIndex
        const handle = (await origOpen(params)) as MockViewerHandle
        if (idx === 1) {
          const origSend = handle.sendControl
          handle.sendControl = async (msg) => {
            await origSend(msg)
            if (msg.type === 'video.requestKeyframe') {
              await firstFrameGate.promise
            }
          }
        } else {
          attachAutoJpeg(handle)
        }
        return handle
      }

      const firstSnap = h.service.handleAgentCall(
        'dev-office',
        AGENT_CALLER_A,
        'computer_screen_snapshot',
        {},
      )
      for (let i = 0; i < 8; i++) await Promise.resolve()
      expect(h.bridge.viewerHandles.size).toBe(1)

      // Release session 1 while its snapshot is still waiting, then reopen session 2.
      h.service.handleAgentControl('dev-office', AGENT_CALLER_A.sourceSessionId, 'release')
      const secondSnap = await h.service.handleAgentCall(
        'dev-office',
        AGENT_CALLER_A,
        'computer_screen_snapshot',
        {},
      )
      expect(secondSnap.isError).toBeUndefined()
      const secondViewerId = h.service.getStatus().activeController?.viewerId
      expect(secondViewerId).toBeTruthy()

      // Let firstSnap's finally run while session 2 is live.
      firstFrameGate.resolve()
      const firstRes = await firstSnap
      expect(firstRes.isError).toBe(true)

      // Advance halfway, refresh session 2's idle timer, then advance past session 1's window.
      await vi.advanceTimersByTimeAsync(3_000)
      const refreshSnap = await h.service.handleAgentCall(
        'dev-office',
        AGENT_CALLER_A,
        'computer_screen_snapshot',
        {},
      )
      expect(refreshSnap.isError).toBeUndefined()

      await vi.advanceTimersByTimeAsync(3_000)
      expect(h.service.getStatus().viewerCount).toBe(1)
      expect(h.service.getStatus().activeController?.viewerId).toBe(secondViewerId)

      await h.service.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('media controls on the video port', () => {
  async function start(
    media = true,
    rate = true,
    via: 'direct' | 'p2p' | 'relay' | 'rd-relay' = 'p2p',
    maxBitrateBps?: unknown,
    capturePause = false,
    isScreenLocked?: () => Promise<boolean>,
    observer?: { write(text: string): Promise<void> },
  ) {
    const bridge = new MockPluginBridge()
    Object.assign(bridge, { capturePause })
    if (rate) bridge.state.capabilities = ['video.rate']
    const wakeDisplay = vi.fn(() => true)
    const settings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const service = new RemoteDesktopHostService({
      wakeDisplay,
      lockScreen: vi.fn(),
      supported: true,
      platform: 'darwin',
      program: '/mock/bin',
      bridge,
      isScreenLocked,
      clipboard: observer && { read: async () => ({ kind: 'none' }), write: observer.write },
      getSettings: () => settings,
    })
    const viewerId = 'rd_media'
    async function attach(channel: string, id = viewerId, deviceId = id) {
      const sent: RemoteDesktopLanePortMessage[] = []
      let receive!: (msg: unknown) => void
      let close!: () => void
      await new Promise<void>((resolve, reject) => {
        service.connectDataLanePort(
          {
            deviceId,
            deviceName: 'Viewer',
            role: 'owner',
            ...(via === 'rd-relay' ? { via: 'relay' as const, rdSessionId: 'session' } : { via }),
          },
          channel,
          {
            viewerId: id,
            mode: capturePause && !observer ? 'control' : 'view',
            clipboard: !!observer,
            quality: 'auto',
            ...(media ? { media: true } : {}),
            ...(channel === 'rd/video' && maxBitrateBps !== undefined ? { maxBitrateBps } : {}),
          },
          {
            send(msg) {
              sent.push(msg)
              if (msg.type === 'lane.ack') {
                if (msg.ok) resolve()
                else reject(new Error(msg.error.message))
              }
            },
            onMessage(fn) {
              receive = fn
            },
            onClose(fn) {
              close = fn
            },
            close() {},
          },
        )
      })
      return { sent, receive, close }
    }
    const control = await attach('rd/control')
    const video = await attach('rd/video')
    const handle = bridge.viewerHandles.get(viewerId)!
    const send = (msg: Record<string, unknown>) =>
      control.receive({ type: 'lane.data', data: encodeRemoteDesktopControlMessage(msg) })
    return {
      bridge,
      wakeDisplay,
      settings,
      attach,
      handle,
      video,
      control,
      service,
      send,
      replace: () => attach('rd/video'),
    }
  }

  const ack = { type: 'lane.ack', ok: true }
  const rate = { type: 'lane.rate', bitrateBps: 2_500_000, fps: 0 }
  const reset = { type: 'video.rate' }
  const picture = (kind: RemoteDesktopVideoPacket['kind'], seq: number, displayIndex = 0) =>
    encodeRemoteDesktopVideoFrame({
      kind,
      seq,
      displayIndex,
      width: 640,
      height: 480,
      timestampUs: 1000,
      cursorIncluded: false,
      hardwareEncoded: true,
      payload: Uint8Array.of(seq),
    })

  async function openPictureViewer(capturePause = true) {
    const bridge = Object.assign(new MockPluginBridge(), { capturePause })
    const wakeDisplay = vi.fn(() => true)
    const inspectDisplayState = vi.fn(async (): Promise<'none' | 'asleep'> => 'none')
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      program: '/mock/bin',
      bridge,
      wakeDisplay,
      inspectDisplayState,
      lockScreen: vi.fn(),
      getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }),
    })
    onTestFinished(() => service.dispose())
    const open = async (deviceId: string, mode: 'control' | 'view') => {
      const port = createMemoryPortPair()
      service.connectRemotePort({ deviceId, deviceName: 'Viewer', via: 'direct' }, port.host)
      const { viewerId } = (await port.rpc('remoteDesktop.open', { mode, codec: 'jpeg' })) as {
        viewerId: string
      }
      const handle = bridge.viewerHandles.get(viewerId)!
      return {
        handle,
        port,
        viewerId,
        notices: () => port.clientEvents.filter((e) => e.type === 'remoteDesktop.notice'),
        key: () =>
          port.rpc('remoteDesktop.input', {
            viewerId,
            event: { kind: 'key', action: 'down', code: 'ShiftLeft' },
          }),
        sleep: () => handle.emitControl({ type: 'capture.paused', reason: 'sleep' }),
      }
    }
    const active = await open('owner', 'control')
    const displays = (on: boolean) => {
      bridge.state.displays = on ? structuredClone(TEST_DISPLAYS) : []
      bridge.events.emit('state', structuredClone(bridge.state))
    }
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
    return { ...active, bridge, service, displays, open, inspectDisplayState, wakeDisplay }
  }

  it('announces each sleep once and refreshes the lock boundary before the waking picture', async () => {
    const t = await openPictureViewer()
    t.sleep()
    t.sleep()
    expect(t.notices().map((n) => n.code)).toEqual(['display_asleep'])
    t.service.onScreenLockChanged(true)
    expect(t.notices().map((n) => n.code)).toEqual([
      'display_asleep',
      'screen_locked',
      'display_asleep',
    ])
    t.handle.emitVideo(picture('jpeg', 2))
    for (let i = 0; i < 2; i++) t.handle.emitControl({ type: 'capture.paused', reason: 'locked' })
    expect(t.notices()).toHaveLength(4)
    expect(t.notices().at(-1)).toMatchObject({ code: 'screen_locked', afterSeq: 2 })
    t.handle.emitVideo(picture('jpeg', 3))
    t.handle.emitControl({ type: 'capture.resumed', seq: 3, locked: true })
    expect(t.port.clientEvents.at(-1)).toMatchObject({ type: 'remoteDesktop.frame', seq: 3 })
    t.sleep()
    expect(t.notices().map((n) => n.code)).toEqual([
      'display_asleep',
      'screen_locked',
      'display_asleep',
      'screen_locked',
      'display_asleep',
    ])
  })

  it.each(['none', 'asleep'] as const)(
    'checks an empty Mac display list after 3.5 seconds (%s)',
    async (state) => {
      const t = await openPictureViewer()
      t.inspectDisplayState.mockResolvedValue(state)
      t.displays(false)
      await vi.advanceTimersByTimeAsync(3400)
      t.displays(true)
      await vi.advanceTimersByTimeAsync(500)
      expect(t.notices()).toEqual([])
      t.displays(false)
      await vi.advanceTimersByTimeAsync(3499)
      expect(t.notices()).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(t.notices().map((n) => n.code)).toEqual([
        state === 'asleep' ? 'display_asleep' : 'no_active_display',
      ])
    },
  )

  it.each([true, false])(
    'sends one empty capture failure notice after ten seconds (pause: %s)',
    async (pause) => {
      const t = await openPictureViewer(pause)
      const notice = (code: 'display_waiting' | 'display_ready') =>
        t.handle.emitControl({ type: 'notice', code, message: '' })
      notice('display_waiting')
      await vi.advanceTimersByTimeAsync(9900)
      notice('display_ready')
      await vi.advanceTimersByTimeAsync(100)
      expect(t.notices().map((n) => n.code)).toEqual(['display_waiting', 'display_ready'])
      notice('display_waiting')
      await vi.advanceTimersByTimeAsync(9900)
      notice('display_waiting')
      expect(t.notices()).toHaveLength(4)
      await vi.advanceTimersByTimeAsync(100)
      expect(t.notices().at(-1)).toMatchObject({ code: 'capture_failed', message: '' })
      notice('display_waiting')
      await vi.advanceTimersByTimeAsync(30_000)
      expect(t.notices().filter((n) => n.code === 'capture_failed')).toHaveLength(1)
    },
  )

  it.each(['sleep', 'lock', 'permission', 'no displays', 'resumed', 'closed', 'dispose'])(
    'cancels a waiting capture on %s',
    async (cause) => {
      const t = await openPictureViewer()
      t.handle.emitControl({ type: 'notice', code: 'display_waiting', message: '' })
      await vi.advanceTimersByTimeAsync(9900)
      if (cause === 'sleep') t.sleep()
      if (cause === 'lock') t.service.onScreenLockChanged(true)
      if (cause === 'permission')
        t.handle.emitControl({
          type: 'notice',
          code: 'permission_lost',
          message: 'Permission required',
        })
      if (cause === 'no displays') t.displays(false)
      if (cause === 'resumed')
        t.handle.emitControl({ type: 'capture.resumed', seq: 1, locked: false })
      if (cause === 'closed') await t.port.rpc('remoteDesktop.close', { viewerId: t.viewerId })
      if (cause === 'dispose') await t.service.disconnectAll()
      await vi.advanceTimersByTimeAsync(5000)
      expect(t.notices().some((n) => n.code === 'capture_failed')).toBe(false)
    },
  )

  it.each(['none', 'asleep', 'restored', 'denied'] as const)(
    'rechecks a sleeping Mac after the last display goes away (%s)',
    async (outcome) => {
      const t = await openPictureViewer()
      t.sleep()
      t.displays(false)
      t.handle.emitControl({ type: 'capture.paused', reason: 'waiting' })
      t.handle.emitControl({ type: 'notice', code: 'display_waiting', message: '' })
      if (outcome === 'asleep') t.inspectDisplayState.mockResolvedValue('asleep')
      const causes = () =>
        t
          .notices()
          .map((n) => n.code)
          .filter((c) => c !== 'display_waiting')
      await vi.advanceTimersByTimeAsync(3499)
      expect(causes()).toEqual(['display_asleep'])
      if (outcome === 'restored') t.displays(true)
      if (outcome === 'denied') {
        t.bridge.state.permissions.screenRecording = false
        t.handle.emitControl({ type: 'notice', code: 'permission_lost', message: 'Denied' })
      }
      await vi.advanceTimersByTimeAsync(1)
      if (outcome === 'none') {
        expect(causes()).toEqual(['display_asleep', 'no_active_display'])
        await t.key()
        expect(t.wakeDisplay).not.toHaveBeenCalled()
      } else if (outcome === 'denied')
        expect(causes()).toEqual(['display_asleep', 'permission_lost'])
      else expect(causes()).toEqual(['display_asleep'])
    },
  )

  it('keeps a permission notice when a Mac also reports zero displays', async () => {
    const t = await openPictureViewer()
    t.bridge.state.permissions.screenRecording = false
    t.displays(false)
    t.handle.emitControl({
      type: 'notice',
      code: 'permission_lost',
      message: 'Permission required',
    })
    await vi.advanceTimersByTimeAsync(5000)
    expect(t.notices().map((n) => n.code)).toEqual(['permission_lost'])
  })

  it('preserves the legacy notice sequence when a sleeping Mac locks', async () => {
    const t = await openPictureViewer(false)
    t.inspectDisplayState.mockResolvedValue('asleep')
    t.displays(false)
    t.handle.emitControl({
      type: 'notice',
      code: 'permission_lost',
      message: 'Permission required',
    })
    await vi.advanceTimersByTimeAsync(0)
    t.service.onScreenLockChanged(true)
    expect(t.notices().map((n) => n.code)).toEqual(['display_asleep', 'screen_locked'])
  })

  it('starts a separate capture wait only on an actual display switch', async () => {
    const t = await openPictureViewer()
    const wait = () =>
      t.handle.emitControl({ type: 'notice', code: 'display_waiting', message: '' })
    const select = (displayIndex: number) =>
      t.port.rpc('remoteDesktop.selectDisplay', { viewerId: t.viewerId, displayIndex })
    const failures = () => t.notices().filter((n) => n.code === 'capture_failed')
    wait()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(failures()).toHaveLength(1)
    await select(0)
    wait()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(failures()).toHaveLength(1)
    await select(1)
    wait()
    await vi.advanceTimersByTimeAsync(9999)
    expect(failures()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(failures()).toHaveLength(2)
  })

  it('ignores a sleep probe from an earlier empty display list', async () => {
    const t = await openPictureViewer()
    const pending = Promise.withResolvers<'asleep'>()
    t.inspectDisplayState.mockImplementationOnce(() => pending.promise)
    t.displays(false)
    await vi.advanceTimersByTimeAsync(3500)
    t.displays(true)
    t.displays(false)
    pending.resolve('asleep')
    await vi.advanceTimersByTimeAsync(3400)
    expect(t.notices()).toEqual([])
    await vi.advanceTimersByTimeAsync(100)
    expect(t.notices().map((n) => n.code)).toEqual(['no_active_display'])
  })

  it.each([true, false])(
    'ends a legacy lane wait only on a complete picture (complete: %s)',
    async (complete) => {
      const { service, control, handle } = await start()
      onTestFinished(() => service.dispose())
      vi.useFakeTimers()
      onTestFinished(() => {
        vi.useRealTimers()
      })
      handle.emitControl({ type: 'notice', code: 'display_waiting', message: '' })
      handle.emitVideo(picture('config', 1))
      const bytes = picture('key', 2)
      handle.emitVideo(bytes.subarray(0, -1))
      if (complete) handle.emitVideo(bytes.subarray(-1))
      await vi.advanceTimersByTimeAsync(10_000)
      const decoder = new RemoteDesktopControlDecoder()
      const codes = control.sent.flatMap((m) => {
        if (m.type !== 'lane.data') return []
        const result = decoder.push(m.data)
        if (!result.ok) throw new Error(result.message)
        return (result.messages as RemoteDesktopHostToViewerControl[]).flatMap((msg) =>
          msg.type === 'notice' ? [msg.code] : [],
        )
      })
      expect(codes).toEqual(complete ? ['display_waiting'] : ['display_waiting', 'capture_failed'])
    },
  )

  it('consumes wake keys only from the current RPC controller', async () => {
    const t = await openPictureViewer()
    const other = await t.open('other', 'view')
    t.sleep()
    other.sleep()
    await other.key()
    expect(t.wakeDisplay).not.toHaveBeenCalled()
    for (let i = 0; i < 20; i++) await t.key()
    expect(t.wakeDisplay).toHaveBeenCalledTimes(1)
    await other.port.rpc('remoteDesktop.takeOver', { viewerId: other.viewerId })
    await vi.advanceTimersByTimeAsync(5000)
    await t.key()
    expect(t.wakeDisplay).toHaveBeenCalledTimes(1)
    await other.key()
    expect(t.wakeDisplay).toHaveBeenCalledTimes(2)
    for (const viewer of [t, other])
      expect(viewer.handle.sentControls.filter((m) => m.type === 'input')).toEqual([])
  })

  it('consumes wake input before the data lane gate without replaying it', async () => {
    const { service, handle, send, wakeDisplay, attach, bridge } = await start(
      true,
      true,
      'direct',
      undefined,
      true,
    )
    onTestFinished(() => service.dispose())
    const other = await attach('rd/control', 'rd_other')
    const event = { type: 'input', event: { kind: 'key', code: 'ShiftLeft', action: 'press' } }
    const fromOther = (message: Record<string, unknown>) =>
      other.receive({ type: 'lane.data', data: encodeRemoteDesktopControlMessage(message) })
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
    for (const h of [handle, bridge.viewerHandles.get('rd_other')!])
      h.emitControl({ type: 'capture.paused', reason: 'sleep' })
    fromOther(event)
    expect(wakeDisplay).not.toHaveBeenCalled()
    for (let i = 0; i < 20; i++) send(event)
    await vi.advanceTimersByTimeAsync(2000)
    service.onScreenLockChanged(true)
    handle.emitControl({ type: 'capture.paused', reason: 'sleep' })
    await vi.advanceTimersByTimeAsync(2999)
    send(event)
    expect(wakeDisplay).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    send({ type: 'input', event: { kind: 'mouseMove', x: 0.4, y: 0.5 } })
    expect(wakeDisplay).toHaveBeenCalledTimes(2)
    fromOther({ type: 'session.takeOver' })
    await vi.advanceTimersByTimeAsync(5000)
    send(event)
    expect(wakeDisplay).toHaveBeenCalledTimes(2)
    handle.emitControl({ type: 'capture.paused', reason: 'unlocked' })
    handle.emitVideo(picture('jpeg', 1))
    handle.emitControl({ type: 'capture.resumed', seq: 1, locked: false })
    await vi.advanceTimersByTimeAsync(1)
    expect(handle.sentControls.filter((m) => m.type === 'input')).toEqual([])
  })

  it.each(['direct', 'rd-relay'] as const)(
    'capture gate keeps partial video and late acknowledgements separate over %s',
    async (via) => {
      const { service, video, send, handle, replace } = await start(
        true,
        true,
        via,
        undefined,
        true,
      )
      onTestFinished(() => service.dispose())
      const frames = () => video.sent.flatMap((m) => (m.type === 'lane.data' ? [m.data] : []))
      const key = () =>
        send({ type: 'input', event: { kind: 'key', code: 'Enter', action: 'press' } })
      const sent = () => handle.sentControls.filter((m) => m.type === 'input')
      const ackFrame = (seq: number) => send({ type: 'video.ack', seq })
      handle.emitControl({ type: 'capture.paused', reason: 'unlocked' })
      handle.emitVideo(picture('config', 1))
      handle.emitVideo(picture('key', 2))
      key()
      expect(sent()).toEqual([])
      expect(frames()).toEqual([])
      handle.emitControl({ type: 'capture.resumed', seq: 2, locked: false })
      expect(frames()).toEqual([picture('config', 1), picture('key', 2)])
      ackFrame(1)
      ackFrame(5)
      key()
      expect(sent()).toEqual([])
      ackFrame(2)
      key()
      expect(sent()).toHaveLength(1)
      const tail = picture('delta', 3)
      handle.emitVideo(tail.subarray(0, 24))
      service.onScreenLockChanged(true)
      handle.emitVideo(tail.subarray(24))
      handle.emitVideo(picture('config', 4))
      handle.emitVideo(picture('key', 5))
      handle.emitControl({ type: 'capture.paused', reason: 'locked' })
      handle.emitControl({ type: 'capture.resumed', seq: 7, locked: true })
      handle.emitVideo(picture('delta', 6))
      handle.emitVideo(picture('key', 7))
      ackFrame(7)
      key()
      expect(sent()).toHaveLength(1)
      expect(frames()).toHaveLength(2)
      handle.emitControl({ type: 'capture.paused', reason: 'locked' })
      handle.emitControl({ type: 'capture.resumed', seq: 9, locked: true })
      handle.emitVideo(picture('config', 8))
      handle.emitVideo(picture('key', 9))
      handle.emitVideo(picture('delta', 3))
      expect(frames().slice(2)).toEqual([picture('config', 8), picture('key', 9)])
      ackFrame(2)
      key()
      expect(sent()).toHaveLength(1)
      handle.emitVideo(picture('delta', 10))
      ackFrame(10)
      service.onScreenLockChanged(true)
      key()
      expect(sent()).toHaveLength(2)
      if (via === 'rd-relay') video.close()
      await replace()
      ackFrame(10)
      key()
      expect(sent()).toHaveLength(2)
    },
  )

  it.each(['global first', 'resume first', 'picture first', 'viewer first', 'already live'])(
    'follows the physical display through renumbering with %s',
    async (order) => {
      const { service, bridge, handle, control, video, send } = await start(
        true,
        true,
        'direct',
        undefined,
        true,
      )
      onTestFinished(() => service.dispose())
      const display = { ...TEST_DISPLAYS[1]!, id: 20 }
      const displays = [{ ...display, index: 0, primary: true }]
      const global = () => bridge.events.emit('state', { ...bridge.state, displays })
      const report = () =>
        handle.emitControl({ type: 'displays.changed', displays, activeDisplayIndex: 0 })
      const frames = () => video.sent.flatMap((m) => (m.type === 'lane.data' ? [m.data] : []))
      const press = (seq: number) => {
        send({ type: 'video.ack', seq })
        send({ type: 'input', event: { kind: 'key', code: 'Enter', action: 'press' } })
        return handle.sentControls.filter((m) => m.type === 'input').length
      }
      handle.emitControl({
        type: 'displays.changed',
        displays: [TEST_DISPLAYS[0]!, display],
        activeDisplayIndex: 1,
      })
      handle.emitControl({ type: 'capture.paused', reason: 'unlocked' })
      handle.emitControl({ type: 'capture.resumed', seq: 1, locked: false })
      handle.emitVideo(picture('jpeg', 1, 1))
      expect(press(1)).toBe(1)
      if (order === 'global first') global()
      if (order === 'viewer first') report()
      if (order !== 'already live') {
        handle.emitControl({ type: 'capture.paused', reason: 'interrupted' })
        handle.emitControl({ type: 'capture.resumed', seq: 3, locked: false })
      }
      const first = () => {
        handle.emitVideo(picture('config', 2))
        handle.emitVideo(picture('key', 3))
      }
      if (order === 'picture first') {
        first()
        expect(frames()).toHaveLength(1)
      }
      if (order !== 'global first') global()
      const decoder = new RemoteDesktopControlDecoder()
      const changes = control.sent.flatMap((m) => {
        if (m.type !== 'lane.data') return []
        const result = decoder.push(m.data)
        return result.ok ? result.messages : []
      })
      expect(changes).toContainEqual({ type: 'displays.changed', activeDisplayIndex: 0, displays })
      expect(press(1)).toBe(1)
      if (order !== 'picture first') first()
      expect(frames().slice(1)).toEqual([picture('config', 2), picture('key', 3)])
      if (order !== 'viewer first') report()
      handle.emitVideo(picture('jpeg', 4, 1))
      expect(frames()).toHaveLength(3)
      expect(press(4)).toBe(1)
      expect(press(3)).toBe(2)
      handle.emitVideo(picture('jpeg', 5))
      expect(frames().at(-1)).toEqual(picture('jpeg', 5))
      bridge.events.emit('state', { ...bridge.state, displays: [{ ...displays[0]!, id: 30 }] })
      handle.emitVideo(picture('jpeg', 6))
      expect(frames()).toHaveLength(4)
      expect(press(5)).toBe(2)
    },
  )

  it('keeps the other physical display live when a neighbour changes number', async () => {
    const { service, bridge, attach, handle, video } = await start(
      true,
      true,
      'direct',
      undefined,
      true,
    )
    onTestFinished(() => service.dispose())
    await attach('rd/control', 'rd_second')
    const other = await attach('rd/video', 'rd_second')
    const second = bridge.viewerHandles.get('rd_second')!
    second.emitControl({ type: 'displays.changed', displays: TEST_DISPLAYS, activeDisplayIndex: 1 })
    for (const [index, viewer] of [handle, second].entries()) {
      viewer.emitControl({ type: 'capture.paused', reason: 'unlocked' })
      viewer.emitControl({ type: 'capture.resumed', seq: 1, locked: false })
      viewer.emitVideo(picture('jpeg', 1, index))
    }
    const displays = [TEST_DISPLAYS[0]!, { ...TEST_DISPLAYS[1]!, index: 2 }]
    bridge.events.emit('state', { ...bridge.state, displays })
    handle.emitVideo(picture('jpeg', 2))
    second.emitVideo(picture('jpeg', 2, 2))
    expect(video.sent.at(-1)).toEqual({ type: 'lane.data', data: picture('jpeg', 2) })
    expect(other.sent.at(-1)).toEqual({ type: 'lane.data', data: picture('jpeg', 2, 2) })
  })

  it.each(['resume', 'takeover', 'reattach'] as const)(
    'requests one media key for a quiet legacy controller after %s and waits for its ack',
    async (event) => {
      const { service, handle, video, send } = await start(true, true, 'direct', undefined, true)
      onTestFinished(() => service.dispose())
      video.receive(rate)
      const pause = () => handle.emitControl({ type: 'capture.paused', reason: 'interrupted' })
      const resume = (seq: number) =>
        handle.emitControl({ type: 'capture.resumed', seq, locked: false })
      const key = (seq: number) => {
        handle.emitVideo(picture('config', seq - 1))
        handle.emitVideo(picture('key', seq))
      }
      const requests = () =>
        handle.sentControls.filter((m) => m.type === 'video.requestKeyframe').length
      const click = () => {
        send({ type: 'input', event: { kind: 'mouseButton', button: 'left', action: 'down' } })
        return handle.sentControls.filter((m) => m.type === 'input').length
      }
      pause()
      resume(2)
      key(2)
      send({ type: 'video.ack', seq: 2, decodeMs: 3 })
      if (event === 'resume') {
        pause()
        resume(4)
      } else if (event === 'takeover') {
        send({ type: 'session.setMode', mode: 'view' })
        await vi.waitFor(() =>
          expect(handle.sentControls).toContainEqual({ type: 'session.setMode', mode: 'view' }),
        )
        send({ type: 'session.setMode', mode: 'control' })
        await vi.waitFor(() =>
          expect(handle.sentControls).toContainEqual({ type: 'session.setMode', mode: 'control' }),
        )
      } else {
        send({ type: 'video.pause', paused: true })
        send({ type: 'video.pause', paused: false })
        await vi.waitFor(() =>
          expect(handle.sentControls).toContainEqual({ type: 'video.pause', paused: false }),
        )
      }
      vi.useFakeTimers()
      try {
        await vi.advanceTimersByTimeAsync(120)
        const before = requests()
        key(4)
        await vi.advanceTimersByTimeAsync(300)
        handle.emitVideo(picture('delta', 5))
        send({ type: 'video.ack', seq: 2 })
        expect(click()).toBe(0)
        await vi.advanceTimersByTimeAsync(199)
        expect(requests()).toBe(before)
        await vi.advanceTimersByTimeAsync(10)
        expect(requests()).toBe(before + 1)
        expect(click()).toBe(0)
        key(7)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(requests()).toBe(before + 1)
        expect(click()).toBe(0)
        send({ type: 'video.ack', seq: 7, decodeMs: 3 })
        expect(click()).toBe(1)
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it.each([
    'ack',
    'switch viewer',
    'switch video',
    'pause',
    'sleep',
    'end media',
    'close',
  ] as const)('cancels the pending media key request on %s', async (event) => {
    const { service, handle, video, send, replace } = await start(
      true,
      true,
      'direct',
      undefined,
      true,
    )
    onTestFinished(() => service.dispose())
    vi.useFakeTimers()
    try {
      video.receive(rate)
      handle.emitControl({ type: 'capture.paused', reason: 'unlocked' })
      handle.emitControl({ type: 'capture.resumed', seq: 2, locked: false })
      handle.emitVideo(picture('config', 1))
      handle.emitVideo(picture('key', 2))
      if (event === 'ack') send({ type: 'video.ack', seq: 2 })
      if (event === 'switch viewer') send({ type: 'session.setMode', mode: 'view' })
      if (event === 'switch video') await replace()
      if (event === 'pause') send({ type: 'video.pause', paused: true })
      if (event === 'sleep') handle.emitControl({ type: 'capture.paused', reason: 'sleep' })
      if (event === 'end media') video.receive({ type: 'lane.rate' })
      if (event === 'close') await service.disconnectByOwner()
      await vi.advanceTimersByTimeAsync(20)
      const count = () =>
        handle.sentControls.filter((m) => m.type === 'video.requestKeyframe').length
      const before = count()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(count()).toBe(before)
    } finally {
      vi.useRealTimers()
    }
  })

  it('uses real media acknowledgements to resume a static display on the first new key', async () => {
    const { service, handle, video, control, send } = await start(
      true,
      true,
      'direct',
      undefined,
      true,
    )
    const { peers, link } = path(systemClock)
    link.loss = 0
    const connection = { peers, stun: [] }
    const stream = signals()
    const channel = signals()
    channel.host.onData((data) => control.receive({ type: 'lane.data', data }))
    const lane: ViewerLane = {
      routeKind: 'lan-direct',
      closed: false,
      answers: async () => true,
      welcome: { features: ['remote-desktop-media'] },
      openStream: async (target) =>
        (target.kind === 'plugin' && target.channel === MEDIA_CHANNEL ? stream : channel)
          .viewer as unknown as MuxStream,
    }
    const media = new MediaHost({
      writeVideo: vi.fn(),
      target: () => video.receive(rate),
      requestKey: vi.fn(),
    })
    const seen: number[] = []
    const viewer = new HostViewer(
      'rd_media',
      lane,
      {
        control: vi.fn(),
        warn: vi.fn(),
        closed: vi.fn(),
        packet({ kind, seq }) {
          if (kind === 'config') return
          seen.push(seq)
          viewer.write({ type: 'video.ack', seq })
          viewer.write({ type: 'video.ack', seq, decodeMs: 3 })
        },
      },
      connection,
    )
    let offset = 0
    const deliver = (seq: number) => {
      handle.emitVideo(picture('config', seq - 1))
      handle.emitVideo(picture('key', seq))
      for (const msg of video.sent.slice(offset)) {
        if (msg.type === 'lane.discardPictures') media.discardPictures()
        if (msg.type === 'lane.data') media.video(msg.data)
      }
      offset = video.sent.length
    }
    const click = () => {
      send({ type: 'input', event: { kind: 'key', code: 'Enter', action: 'press' } })
      return handle.sentControls.filter((m) => m.type === 'input').length
    }
    const restart = (seq: number) => {
      handle.emitControl({ type: 'capture.paused', reason: 'interrupted' })
      handle.emitControl({ type: 'capture.resumed', seq, locked: false })
    }
    vi.useFakeTimers()
    try {
      await viewer.openControl({ mode: 'control' }, viewer.signal)
      media.connect(stream.host, connection)
      void viewer.openMedia(vi.fn())
      await vi.advanceTimersByTimeAsync(150)
      let presses = 0
      for (const seq of [2, 4, 6, 8]) {
        if (seq === 6) {
          send({ type: 'session.setMode', mode: 'view' })
          await vi.advanceTimersByTimeAsync(0)
          send({ type: 'session.setMode', mode: 'control' })
        } else if (seq === 8) {
          send({ type: 'video.pause', paused: true })
          send({ type: 'video.pause', paused: false })
        } else restart(seq)
        await vi.advanceTimersByTimeAsync(0)
        expect(click()).toBe(presses)
        deliver(seq)
        await vi.advanceTimersByTimeAsync(120)
        expect(seen.at(-1)).toBe(seq)
        if (seq === 6) presses++
        expect(click()).toBe(++presses)
      }
      expect(seen).toEqual([2, 4, 6, 8])
    } finally {
      viewer.close()
      media.close()
      vi.useRealTimers()
      await service.dispose()
    }
  })

  it('refreshes a capture pair when the initial lock query spans deltas', async () => {
    const answer = Promise.withResolvers<boolean>()
    const { handle, service, video } = await start(
      true,
      true,
      'direct',
      undefined,
      true,
      () => answer.promise,
    )
    onTestFinished(() => service.dispose())
    handle.emitControl({ type: 'capture.paused', reason: 'unlocked' })
    handle.emitControl({ type: 'capture.resumed', seq: 2, locked: false })
    handle.emitVideo(picture('config', 1))
    handle.emitVideo(picture('key', 2))
    handle.emitVideo(picture('delta', 3))
    handle.emitVideo(picture('delta', 4))
    const frames = () => video.sent.flatMap((m) => (m.type === 'lane.data' ? [m.data] : []))
    expect(frames()).toHaveLength(0)
    answer.resolve(false)
    await vi.waitFor(() => expect(frames()).toEqual([picture('config', 1), picture('key', 2)]))
    expect(handle.sentControls.filter((m) => m.type === 'video.requestKeyframe')).toHaveLength(1)
  })

  it('capture gate drops a queued press across sleep and only releases the held modifier', async () => {
    const { service, handle, send } = await start(true, true, 'direct', undefined, true)
    onTestFinished(() => service.dispose())
    const present = (seq: number) => {
      handle.emitControl({ type: 'capture.paused', reason: 'unlocked' })
      handle.emitVideo(picture('jpeg', seq))
      handle.emitControl({ type: 'capture.resumed', seq, locked: false })
      send({ type: 'video.ack', seq })
    }
    const key = (code: string, action: string) => ({
      type: 'input',
      event: { kind: 'key', code, action },
    })
    const inputs = () =>
      handle.sentControls.flatMap((m) =>
        m.type === 'input' && m.event.kind === 'key' ? [[m.event.code, m.event.action]] : [],
      )
    present(1)
    send(key('ShiftLeft', 'down'))
    const writes = service['viewers'].get('rd_media')!.writes
    const barrier = Promise.withResolvers<void>()
    void writes.send(async () => {}, barrier.promise)
    send(key('KeyA', 'press'))
    handle.emitControl({ type: 'capture.paused', reason: 'sleep' })
    send(key('KeyB', 'press'))
    send(key('KeyC', 'up'))
    present(2)
    barrier.resolve()
    await writes.drain()
    expect(inputs()).toEqual([
      ['ShiftLeft', 'down'],
      ['ShiftLeft', 'up'],
    ])
    send(key('KeyD', 'press'))
    expect(inputs().at(-1)).toEqual(['KeyD', 'press'])
  })

  it('capture gate waits for the helper pause across a fast system lock and unlock', async () => {
    const { service, handle, video } = await start(true, true, 'direct', undefined, true)
    onTestFinished(() => service.dispose())
    handle.emitControl({ type: 'capture.paused', reason: 'unlocked' })
    service.onScreenLockChanged(true)
    service.onScreenLockChanged(false)
    handle.emitVideo(picture('jpeg', 1))
    handle.emitControl({ type: 'capture.resumed', seq: 1, locked: false })
    const frames = () => video.sent.filter((m) => m.type === 'lane.data')
    expect(frames()).toEqual([])
    handle.emitControl({ type: 'capture.paused', reason: 'unlocked' })
    handle.emitControl({ type: 'capture.resumed', seq: 2, locked: false })
    handle.emitVideo(picture('jpeg', 2))
    expect(frames()).toHaveLength(1)
  })

  function binaryLockNotices(sent: RemoteDesktopLanePortMessage[]) {
    const decoder = new RemoteDesktopControlDecoder()
    return sent.flatMap((m) => {
      if (m.type !== 'lane.data') return []
      const result = decoder.push(m.data)
      if (!result.ok) throw new Error(result.message)
      return (result.messages as RemoteDesktopHostToViewerControl[]).filter(
        (msg) => msg.type === 'notice' && msg.code === 'screen_locked',
      )
    })
  }

  it.each(['system', 'pause', 'restart pair'])(
    'marks the last pre-lock frame on rd/control with the %s first',
    async (first) => {
      const { service, handle, video, control } = await start(true, true, 'direct', undefined, true)
      onTestFinished(() => service.dispose())
      handle.emitControl({ type: 'capture.paused', reason: 'unlocked' })
      handle.emitControl({ type: 'capture.resumed', seq: 1, locked: false })
      handle.emitVideo(picture('jpeg', 1))
      handle.emitVideo(picture('jpeg', 2))
      const frames = () => video.sent.flatMap((m) => (m.type === 'lane.data' ? [m.data] : []))
      expect(frames()).toEqual([picture('jpeg', 1), picture('jpeg', 2)])
      if (first === 'system') service.onScreenLockChanged(true)
      handle.emitControl({
        type: 'capture.paused',
        reason: first === 'restart pair' ? 'interrupted' : 'locked',
      })
      handle.emitControl({ type: 'capture.resumed', seq: 4, locked: true })
      handle.emitVideo(picture('config', 3))
      handle.emitVideo(picture('key', 4))
      if (first === 'restart pair') expect(frames()).toHaveLength(2)
      service.onScreenLockChanged(true)
      await Promise.resolve()
      expect(binaryLockNotices(control.sent)).toMatchObject([{ afterSeq: 2 }])
      expect(frames().slice(2)).toEqual([picture('config', 3), picture('key', 4)])
    },
  )

  it('keeps v1 video and input for an earlier Mac helper without capture notices', async () => {
    const { service, handle, video, control, send } = await start(true, true, 'direct')
    onTestFinished(() => service.dispose())
    send({ type: 'session.takeOver' })
    service.onScreenLockChanged(true)
    const notices = binaryLockNotices(control.sent)
    expect(notices).toHaveLength(1)
    expect(notices[0]).not.toHaveProperty('afterSeq')
    handle.emitVideo(picture('jpeg', 1))
    send({ type: 'input', event: { kind: 'key', code: 'Enter', action: 'press' } })
    expect(video.sent.filter((m) => m.type === 'lane.data')).toHaveLength(1)
    expect(handle.sentControls.filter((m) => m.type === 'input')).toHaveLength(1)
  })

  it('capture gate guards RPC on a locked connection and while the helper wakes', async () => {
    const bridge = Object.assign(new MockPluginBridge(), { capturePause: true })
    let locked = true
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      program: '/mock/bin',
      bridge,
      isScreenLocked: async () => locked,
      getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }),
    })
    onTestFinished(() => service.dispose())
    const open = async (deviceId: string, mode: 'control' | 'view') => {
      const port = createMemoryPortPair()
      service.connectRemotePort({ deviceId, deviceName: 'Phone', via: 'direct' }, port.host)
      const { viewerId } = (await port.rpc('remoteDesktop.open', { mode, codec: 'jpeg' })) as {
        viewerId: string
      }
      const handle = bridge.viewerHandles.get(viewerId)!
      handle.emitControl({
        type: 'session.ready',
        viewerId,
        displays: TEST_DISPLAYS,
        activeDisplayIndex: 0,
        codec: 'jpeg',
        hardware: false,
        width: 640,
        height: 480,
      })
      return {
        handle,
        frames: () =>
          port.clientEvents.flatMap((m) => (m.type === 'remoteDesktop.frame' ? [m.seq] : [])),
        inputs: () => handle.sentControls.filter((m) => m.type === 'input'),
        ack: (seq: number) => port.rpc('remoteDesktop.ack', { viewerId, seq }),
        key: () =>
          port.rpc('remoteDesktop.input', { viewerId, event: { kind: 'text', text: 'x' } }),
        locks: () =>
          port.clientEvents.filter(
            (m) => m.type === 'remoteDesktop.notice' && m.code === 'screen_locked',
          ),
      }
    }
    const a = await open('controller', 'control')
    const b = await open('observer', 'view')
    await a.key()
    a.handle.emitVideo(picture('jpeg', 1))
    expect(a.inputs()).toEqual([])
    expect(a.frames()).toEqual([])
    for (const v of [a, b]) {
      v.handle.emitControl({ type: 'capture.paused', reason: 'locked' })
      v.handle.emitVideo(picture('jpeg', 2))
      v.handle.emitControl({ type: 'capture.resumed', seq: 2, locked: true })
    }
    expect(a.frames()).toEqual([2])
    await b.ack(2)
    await a.key()
    expect(a.inputs()).toEqual([])
    await a.ack(2)
    await a.key()
    expect(a.inputs()).toHaveLength(1)
    service.onScreenLockChanged(true)
    for (const v of [a, b]) expect(v.locks()).toMatchObject([{ afterSeq: 0 }])
    a.handle.emitControl({ type: 'capture.paused', reason: 'sleep' })
    await a.key()
    a.handle.emitVideo(picture('jpeg', 3))
    a.handle.emitControl({ type: 'capture.resumed', seq: 4, locked: true })
    await a.ack(4)
    a.handle.emitVideo(picture('jpeg', 4))
    await a.key()
    expect(a.frames()).toEqual([2, 4])
    expect(a.inputs()).toHaveLength(1)
    await a.ack(4)
    await a.key()
    expect(a.inputs()).toHaveLength(2)
    locked = false
    service.onScreenLockChanged(false)
    a.handle.emitControl({ type: 'capture.paused', reason: 'unlocked' })
    a.handle.emitVideo(picture('jpeg', 5))
    a.handle.emitControl({ type: 'capture.resumed', seq: 5, locked: false })
    await a.key()
    expect(a.inputs()).toHaveLength(2)
    await a.ack(5)
    await a.key()
    expect(a.inputs()).toHaveLength(3)
    b.handle.emitControl({ type: 'capture.paused', reason: 'unlocked' })
    b.handle.emitVideo(picture('jpeg', 8))
    b.handle.emitControl({ type: 'capture.resumed', seq: 8, locked: false })
    expect(b.frames()).toEqual([2, 8])
    locked = true
    service.onScreenLockChanged(true)
    expect(a.locks()).toMatchObject([{ afterSeq: 0 }, { afterSeq: 5 }])
    expect(b.locks()).toMatchObject([{ afterSeq: 0 }, { afterSeq: 8 }])
  })

  it.each([
    [false, true, 'direct'],
    [true, false, 'p2p'],
    [false, true, 'relay'],
    [true, true, 'relay'],
    [false, true, 'rd-relay'],
  ] as const)(
    'leaves legacy traffic intact (media %s, rate %s, %s)',
    async (media, capable, via) => {
      const { handle, video, control, service, send } = await start(media, capable, via)
      try {
        const data = picture('key', 1)
        handle.emitVideo(data)
        video.receive(rate)
        video.receive({ type: 'lane.keyframe' })
        send({ ...rate, type: 'video.rate' })
        video.close()
        expect(video.sent).toEqual([ack, { type: 'lane.data', data }])
        expect(handle.sentControls.map((m) => m.type)).toEqual(['session.start'])
        const ready = control.sent[1]
        if (ready?.type !== 'lane.data') throw new Error('Missing session.ready')
        expect(new RemoteDesktopControlDecoder().push(ready.data)).toMatchObject({
          messages: [{ capabilities: ['input.literal', 'session.controlFrom'] }],
        })
      } finally {
        await service.dispose()
      }
    },
  )

  function expectDisconnected(
    viewerId: string,
    video: RemoteDesktopLanePortMessage[],
    control: RemoteDesktopLanePortMessage[],
  ) {
    const reason = 'host_disconnected'
    expect(video.some((m) => m.type === 'lane.data')).toBe(false)
    const goodbye = encodeRemoteDesktopControlMessage({ type: 'session.closed', viewerId, reason })
    expect(control).toContainEqual({ type: 'lane.data', data: goodbye })
    for (const sent of [video, control]) {
      expect(sent.at(-1)).toMatchObject({
        type: 'lane.close',
        error: { message: `Closed: ${reason}` },
      })
    }
  }

  it.each(['direct', 'p2p', 'rd-relay'] as const)(
    'ends media on %s and says goodbye before waiting for capture controls',
    async (via) => {
      const { service, video, control, handle } = await start(true, true, via)
      const held = Promise.withResolvers<void>()
      handle.sendControl = () => held.promise
      video.receive(rate)
      const done = service.disconnectByOwner()
      try {
        handle.emitVideo(picture('key', 2))
        expectDisconnected('rd_media', video.sent, control.sent)
        expect(handle.closeCalls).toBe(0)
      } finally {
        held.resolve()
        await done
        await service.dispose()
      }
    },
  )

  it('stops every picture on owner disconnect even when the first control write stalls', async () => {
    const { service, bridge, attach, handle, video, control: firstControl } = await start()
    const held = Promise.withResolvers<void>()
    try {
      const viewerId = 'rd_second'
      const control = await attach('rd/control', viewerId)
      const otherVideo = await attach('rd/video', viewerId)
      const other = bridge.viewerHandles.get(viewerId)!
      const write = vi.spyOn(handle, 'sendControl').mockReturnValueOnce(held.promise)
      video.receive(rate)
      expect(write).toHaveBeenCalledWith({ ...rate, type: 'video.rate' })

      const done = service.disconnectByOwner()
      for (const viewer of [handle, other]) viewer.emitVideo(picture('key', 1))
      expectDisconnected('rd_media', video.sent, firstControl.sent)
      expectDisconnected(viewerId, otherVideo.sent, control.sent)

      await vi.waitFor(() => expect(other.closeCalls).toBe(1))
      expect(handle.closeCalls).toBe(0)
      expect(bridge.disconnectAllCalls).toBe(0)
      held.resolve()
      await done
      expect(handle.closeCalls).toBe(1)
      expect(bridge.disconnectAllCalls).toBe(1)
    } finally {
      held.resolve()
      await service.dispose()
    }
  })

  it.each<[unknown, number]>([
    [4_000_000, 4_000_000],
    [1, 500_000],
    [32_000_000, 12_000_000],
    [0, 12_000_000],
    [-2, 12_000_000],
    [1.25, 12_000_000],
    ['500000', 12_000_000],
  ])('applies a video ceiling of %j to limits and rate changes', async (cap, expected) => {
    const { service, video, handle, send } = await start(true, true, 'p2p', cap)
    try {
      expect(video.sent).toEqual([ack, { type: 'lane.limits', bitrateBps: expected, fps: 60 }])
      video.receive({ ...rate, bitrateBps: expected + 1 })
      video.receive({ ...rate, bitrateBps: expected })
      expect(handle.sentControls.filter((m) => m.type === 'video.rate')).toEqual([
        { type: 'video.rate', bitrateBps: expected, fps: 0 },
      ])
      send({ type: 'session.setQuality', quality: 'smooth' })
      expect(video.sent.at(-1)).toEqual({
        type: 'lane.limits',
        bitrateBps: Math.min(expected, 2_500_000),
        fps: 30,
      })
    } finally {
      await service.dispose()
    }
  })

  it('caps dedicated relay video at 8 Mbps on both sides of the rate control', async () => {
    const { service, video, handle, send } = await start(true, true, 'rd-relay')
    try {
      const max = { type: 'lane.limits', bitrateBps: 8_000_000, fps: 60 }
      expect(video.sent).toEqual([ack, max])
      for (const quality of ['native', 'crisp']) {
        send({ type: 'session.setQuality', quality })
        expect(video.sent.at(-1)).toEqual(max)
      }
      video.receive({ ...rate, bitrateBps: 8_000_001 })
      video.receive({ ...rate, bitrateBps: 8_000_000 })
      expect(handle.sentControls.filter((m) => m.type === 'video.rate')).toEqual([
        { type: 'video.rate', bitrateBps: 8_000_000, fps: 0 },
      ])
      send({ type: 'session.setQuality', quality: 'smooth' })
      expect(video.sent.at(-1)).toEqual({ type: 'lane.limits', bitrateBps: 2_500_000, fps: 30 })
    } finally {
      await service.dispose()
    }
  })

  it('ignores quality changes from the replaced control port', async () => {
    const { service, attach, replace, send, handle } = await start()
    try {
      const current = await attach('rd/control')
      const next = await replace()
      const quality = { type: 'session.setQuality', quality: 'smooth' }
      send(quality)
      expect(next.sent).toEqual([ack, { type: 'lane.limits', bitrateBps: 12_000_000, fps: 60 }])
      expect(handle.sentControls).not.toContainEqual(quality)
      current.receive({ type: 'lane.data', data: encodeRemoteDesktopControlMessage(quality) })
      expect(next.sent.at(-1)).toEqual({ type: 'lane.limits', bitrateBps: 2_500_000, fps: 30 })
    } finally {
      await service.dispose()
    }
  })

  const cursor = { type: 'cursor.state', x: 0.1, y: 0.2, visible: true, shape: 'arrow' } as const
  const enter = { kind: 'key', action: 'press', code: 'Enter' } as const
  const copy = (n: number, code = 'Enter') => ({
    type: 'lane.side',
    data: Buffer.from(JSON.stringify([{ n, after: n - 1, event: { ...enter, code } }])),
  })

  const pastePart = {
    type: 'clipboard',
    id: 1,
    part: 0,
    parts: 1,
    text: 'abc',
    paste: true,
  } as const
  const covered = { ok: true, displays: [1], inputBlocked: true, imageFailed: false }
  const uncovered = { ok: true, displays: [], inputBlocked: false, imageFailed: false }

  function mockCover(
    service: RemoteDesktopHostService,
    set: ScreenCover['set'] = async () => covered,
  ) {
    const cover = service['privacy'].cover
    cover['host']!.channel = () => ({
      set,
      terminate: vi.fn(),
      onLocalInput: () => () => {},
      onState: () => () => {},
    })
    Object.assign(cover, { pictures: async () => ({ locale: 'en' }) })
    return cover
  }

  async function switchRoute(capturePause = true) {
    const paste = Promise.withResolvers<void>()
    const write = vi.fn(() => paste.promise)
    const t = await start(true, true, 'direct', undefined, capturePause, undefined, { write })
    const { service, bridge, handle, send } = t
    onTestFinished(async () => {
      vi.useRealTimers()
      paste.resolve()
      await service.dispose()
    })
    bridge.state.version = '1.1.7'
    const relay = createMemoryPortPair()
    service.connectRemotePort(
      { deviceId: 'rd_media', deviceName: 'Viewer', via: 'relay' },
      relay.host,
    )
    const { viewerId } = (await relay.rpc('remoteDesktop.open', { mode: 'control' })) as {
      viewerId: string
    }
    expect(service.getStatus().activeController?.viewerId).toBe(viewerId)
    const restart = (seq: number, displayIndex = 0) => {
      handle.emitControl({ type: 'capture.paused', reason: 'unlocked' })
      handle.emitControl({ type: 'capture.resumed', seq, locked: false })
      handle.emitVideo(picture('jpeg', seq, displayIndex))
    }
    const confirm = (seq: number) => send({ type: 'video.ack', seq })
    if (capturePause) restart(1)
    else handle.emitVideo(picture('jpeg', 1))
    confirm(1)
    vi.useFakeTimers()
    const copies = new InputCopies(systemClock, (data) =>
      t.video.receive({ type: 'lane.side', data }),
    )
    copies.setOpen(true)
    send({ ...copies.take({ type: 'session.takeOver' }) })
    await vi.advanceTimersByTimeAsync(0)
    expect(service.getStatus().activeController?.viewerId).toBe('rd_media')
    const key = (code: string, n?: number) => send({ type: 'input', event: { ...enter, code }, n })
    const inputs = () => handle.sentControls.flatMap((m) => (m.type === 'input' ? [m.event] : []))
    const keys = () => inputs().map((event) => (event.kind === 'key' ? event.code : event.kind))
    const releases = () => handle.sentControls.filter((m) => m.type === 'input.releaseAll').length
    const startPaste = async () => {
      handle.emitVideo(picture('jpeg', 2))
      confirm(2)
      await vi.advanceTimersByTimeAsync(0)
      expect(write).toHaveBeenCalledOnce()
    }
    const finishPaste = async () => {
      paste.resolve()
      await service['clipboardWork']
      await vi.advanceTimersByTimeAsync(0)
    }
    return {
      ...t,
      copies,
      startPaste,
      finishPaste,
      key,
      inputs,
      keys,
      releases,
      restart,
      confirm,
      write,
      relay,
      viewerId,
      back: () => relay.rpc('remoteDesktop.takeOver', { viewerId }),
    }
  }

  it('delivers keys in order when switching routes (1)', async () => {
    const t = await switchRoute()
    t.key('KeyA')
    t.confirm(1)
    t.handle.emitVideo(picture('jpeg', 2))
    t.key('KeyB')
    t.key('KeyC')
    await vi.advanceTimersByTimeAsync(80)
    expect(t.inputs()).toEqual([])
    t.confirm(2)
    t.key('KeyD')
    await vi.advanceTimersByTimeAsync(0)
    expect(t.keys()).toEqual(['KeyA', 'KeyB', 'KeyC', 'KeyD'])
  })

  it.each(['lock', 'display', 'pause', 'capture', 'takeover', 'close', 'video', 'privacy'])(
    'delivers keys in order when switching routes (2.%#)',
    async (change) => {
      const t = await switchRoute()
      t.handle.emitVideo(picture('jpeg', 2))
      t.key('KeyA')
      t.send(pastePart)
      if (change === 'lock') {
        t.service.onScreenLockChanged(true)
        t.confirm(2)
        t.service.onScreenLockChanged(false)
        t.restart(3)
      } else if (change === 'display') {
        t.send({ type: 'session.selectDisplay', displayIndex: 1 })
        t.restart(3, 1)
      } else if (change === 'capture') {
        t.handle.emitControl({ type: 'capture.paused', reason: 'interrupted' })
        t.handle.emitControl({ type: 'capture.resumed', seq: 3, locked: false })
        t.handle.emitVideo(picture('jpeg', 3))
      } else if (change === 'close') {
        t.control.close()
      } else {
        if (change === 'video') await t.replace()
        if (change === 'pause') {
          t.send({ type: 'video.pause', paused: true })
          t.send({ type: 'video.pause', paused: false })
        }
        if (change === 'takeover') {
          await t.back()
          t.send({ type: 'session.takeOver' })
        }
        if (change === 'privacy') {
          const cover = mockCover(t.service)
          t.send({ type: 'session.setPrivacy', on: true })
          expect(cover.canOperate).toBe(false)
          await vi.advanceTimersByTimeAsync(0)
          expect(cover.canOperate).toBe(true)
        }
        t.handle.emitVideo(picture('jpeg', 3))
      }
      t.confirm(2)
      t.confirm(3)
      await vi.advanceTimersByTimeAsync(0)
      expect(t.inputs()).toEqual([])
      expect(t.write).not.toHaveBeenCalled()
      if (change !== 'close') {
        t.key('KeyB')
        await vi.advanceTimersByTimeAsync(0)
        expect(t.keys()).toEqual(['KeyB'])
      }
    },
  )

  it.each(['time', 'count'])(
    'delivers keys in order when switching routes (3.%#)',
    async (limit) => {
      const t = await switchRoute()
      const before = t.releases()
      t.key('KeyA')
      if (limit === 'time') await vi.advanceTimersByTimeAsync(1_000)
      else for (let n = 0; n < 256; n++) t.key('KeyB')
      t.key('KeyC')
      expect(t.releases()).toBe(before + 1)
      t.handle.emitVideo(picture('jpeg', 2))
      t.confirm(2)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(t.inputs()).toEqual([])
      expect(t.releases()).toBe(before + 1)
      t.key('KeyD')
      expect(t.keys()).toEqual(['KeyD'])
    },
  )

  it('delivers keys in order when switching routes (4)', async () => {
    const t = await switchRoute(false)
    for (const code of ['KeyA', 'KeyB', 'KeyC']) t.key(code)
    expect(t.keys()).toEqual(['KeyA', 'KeyB', 'KeyC'])
  })

  it('delivers keys in order when switching routes (5)', async () => {
    const t = await switchRoute()
    t.video.receive(rate)
    t.video.receive(copy(2, 'KeyA'))
    t.key('KeyA', 2)
    t.video.receive(copy(3, 'KeyB'))
    t.handle.emitVideo(picture('jpeg', 2))
    expect(t.inputs()).toEqual([])
    t.confirm(2)
    t.video.receive(copy(2, 'KeyA'))
    t.key('KeyB', 3)
    t.video.receive(copy(4, 'KeyC'))
    await vi.advanceTimersByTimeAsync(0)
    expect(t.keys()).toEqual(['KeyA', 'KeyB', 'KeyC'])
    t.key('KeyC', 4)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.keys()).toEqual(['KeyA', 'KeyB', 'KeyC'])
  })

  it('delivers keys in order when switching routes (6)', async () => {
    const t = await switchRoute()
    t.key('KeyA')
    t.send(pastePart)
    t.key('KeyB')
    t.handle.emitVideo(picture('jpeg', 2))
    await vi.advanceTimersByTimeAsync(0)
    expect(t.write).not.toHaveBeenCalled()
    t.confirm(2)
    t.key('KeyC')
    await vi.advanceTimersByTimeAsync(0)
    expect(t.keys()).toEqual(['KeyA'])
    expect(t.write).toHaveBeenCalledOnce()
    await t.finishPaste()
    expect(t.keys()).toEqual(['KeyA', 'KeyV', 'KeyB', 'KeyC'])
  })

  it('delivers keys in order when switching routes (7)', async () => {
    const t = await switchRoute()
    for (let i = 0; i <= 300; i++) {
      t.send({ type: 'input', event: { kind: 'mouseMove', x: i / 300, y: 0 } })
    }
    for (let i = 0; i < 255; i++) t.key('KeyA')
    t.handle.emitVideo(picture('jpeg', 2))
    t.confirm(2)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.inputs()[0]).toEqual({ kind: 'mouseMove', x: 1, y: 0 })
    expect(t.inputs()).toHaveLength(256)
  })

  it('delivers the whole pointer path when switching routes', async () => {
    const at = (x: number) => ({ kind: 'mouseMove', x, y: 0.5 })
    const by = (dx: number, dy = 0) => ({ kind: 'mouseMoveRel', dx, dy })
    const key = { ...enter, code: 'KeyA' }
    for (const [moves, expected] of [
      [
        [at(0.1), at(0.2), by(3, 1), by(5, -4), key],
        [at(0.2), by(8, -3), key],
      ],
      [
        [by(3), at(0.1), by(5)],
        [by(3), at(0.1), by(5)],
      ],
      [
        [by(9_000, -2), by(1_000, -2), by(1, -2), by(2, -2)],
        [by(10_000, -4), by(3, -4)],
      ],
      [
        [by(1, -9_999), by(1, -2)],
        [by(1, -9_999), by(1, -2)],
      ],
    ]) {
      const t = await switchRoute()
      for (const event of moves!) t.send({ type: 'input', event })
      t.handle.emitVideo(picture('jpeg', 2))
      t.confirm(2)
      await vi.advanceTimersByTimeAsync(0)
      expect(t.inputs()).toEqual(expected)
    }
  })

  it('keeps every relative move that comes after the switch is confirmed', async () => {
    const t = await switchRoute()
    t.send(pastePart)
    await t.startPaste()
    for (const dx of [3, 5]) t.send({ type: 'input', event: { kind: 'mouseMoveRel', dx, dy: 0 } })
    await t.finishPaste()
    expect(t.inputs().slice(1)).toEqual([
      { kind: 'mouseMoveRel', dx: 3, dy: 0 },
      { kind: 'mouseMoveRel', dx: 5, dy: 0 },
    ])
  })

  it('delivers keys in order when switching routes (8)', async () => {
    const t = await switchRoute()
    const before = t.releases()
    t.send({ type: 'input', event: { kind: 'key', code: 'ShiftLeft', action: 'down' } })
    t.send({ type: 'input.releaseAll' })
    expect(t.releases()).toBe(before)
    t.handle.emitVideo(picture('jpeg', 2))
    t.confirm(2)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.inputs()).toMatchObject([
      { code: 'ShiftLeft', action: 'down' },
      { code: 'ShiftLeft', action: 'up' },
    ])
    expect(t.releases()).toBe(before + 1)
  })

  it('delivers keys in order when switching routes (9)', async () => {
    const { relay, viewerId, bridge, back } = await switchRoute()
    const handle = bridge.viewerHandles.get(viewerId)!
    handle.emitControl({ type: 'capture.paused', reason: 'unlocked' })
    handle.emitControl({ type: 'capture.resumed', seq: 1, locked: false })
    handle.emitVideo(picture('jpeg', 1))
    await back()
    const key = (code: string) =>
      relay.rpc('remoteDesktop.input', { viewerId, event: { ...enter, code } })
    const inputs = () => handle.sentControls.filter((m) => m.type === 'input')
    await key('KeyA')
    expect(inputs()).toEqual([])
    handle.emitVideo(picture('jpeg', 2))
    await relay.rpc('remoteDesktop.ack', { viewerId, seq: 2 })
    await key('KeyB')
    await vi.advanceTimersByTimeAsync(0)
    expect(inputs()).toMatchObject([{ event: { code: 'KeyA' } }, { event: { code: 'KeyB' } }])
  })

  it('delivers keys in order when switching routes (10)', async () => {
    const t = await switchRoute()
    t.send(pastePart)
    t.key('KeyA')
    await t.startPaste()
    await t.replace()
    t.handle.emitVideo(picture('jpeg', 3))
    t.confirm(3)
    await t.finishPaste()
    expect(t.inputs()).toEqual([])
  })

  it.each([
    [false, true],
    [false, false],
    [true, true],
    [true, false],
  ])('delivers keys in order when switching routes (11.%#)', async (firstOK, early) => {
    const t = await switchRoute()
    const closing = Promise.withResolvers<CoverResult>()
    let opens = 0
    const cover = mockCover(t.service, async ({ on }) => {
      if (!on) return closing.promise
      return ++opens === 1 && !firstOK ? { ...uncovered, ok: false } : covered
    })
    const host = cover['host']!
    const changed = host.changed
    const blocked = vi.fn()
    host.changed = () => {
      if (!cover.canOperate) blocked()
      changed()
    }
    const request = (on: boolean) => t.send({ type: 'session.setPrivacy', on })
    request(true)
    expect(blocked).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(0)
    expect(cover.canOperate).toBe(firstOK)
    request(false)
    t.send({ type: 'session.setMode', mode: 'view' })
    t.send({ type: 'session.takeOver' })
    await vi.advanceTimersByTimeAsync(0)
    expect(cover.canOperate).toBe(true)
    t.key('KeyA')
    t.send(pastePart)
    blocked.mockClear()
    request(true)
    expect(cover.canOperate).toBe(false)
    expect.soft(blocked).toHaveBeenCalledOnce()
    const present = () => {
      t.handle.emitVideo(picture('jpeg', 2))
      t.confirm(2)
    }
    if (early) present()
    closing.resolve(uncovered)
    await vi.advanceTimersByTimeAsync(0)
    expect(opens).toBe(2)
    expect(cover.canOperate).toBe(true)
    if (!early) present()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.inputs()).toEqual([])
    expect(t.write).not.toHaveBeenCalled()
    t.key('KeyB')
    await vi.advanceTimersByTimeAsync(0)
    expect(t.keys()).toEqual(['KeyB'])
  })

  it.each([false, true])('delivers keys in order when switching routes (12.%#)', async (early) => {
    const t = await switchRoute()
    const cover = mockCover(t.service)
    t.video.receive(rate)
    t.send({ ...t.copies.take(pastePart) })
    await t.startPaste()
    const request = t.copies.take({ type: 'session.setPrivacy', on: true })
    const release = t.copies.take({ type: 'input.releaseAll' })
    const key = t.copies.take({ type: 'input', event: { ...enter, code: 'KeyD' } })
    t.copies.setOpen(false)
    t.send({ ...request })
    expect(cover.canOperate).toBe(false)
    if (early) t.send({ ...release })
    await t.finishPaste()
    expect(cover.canOperate).toBe(true)
    t.key('KeyX', 2)
    if (!early) t.send({ ...release })
    await vi.advanceTimersByTimeAsync(0)
    expect(t.inputs()).toEqual([])
    t.send({ ...key })
    await vi.advanceTimersByTimeAsync(0)
    expect(t.keys()).toEqual(['KeyD'])
  })

  it.each([false, true])(
    'delivers keys in order when switching routes (13.%#)',
    async (between) => {
      const t = await switchRoute()
      const before = t.releases()
      t.send(pastePart)
      const count = between ? 1 : 255
      for (let i = 0; i < count; i++) t.key('KeyB')
      await t.startPaste()
      const move = (x: number) => ({ kind: 'mouseMove', x, y: 0.5 })
      t.send({ type: 'input', event: move(0.1) })
      t.send({ type: 'input', event: move(0.2) })
      if (between) {
        t.key('KeyC')
        t.send({ type: 'input', event: move(0.3) })
      }
      await t.finishPaste()
      expect(t.releases()).toBe(before)
      expect(t.inputs()).toMatchObject([
        { code: 'KeyV', action: 'press', modifiers: ['meta'] },
        ...Array.from({ length: count }, () => ({ code: 'KeyB' })),
        move(0.2),
        ...(between ? [{ code: 'KeyC' }, move(0.3)] : []),
      ])
    },
  )

  it.each([500, 10])('delivers keys in order when switching routes (14.%#)', async (wait) => {
    const t = await switchRoute()
    const before = t.releases()
    t.send(pastePart)
    t.key('KeyB')
    await vi.advanceTimersByTimeAsync(600)
    await t.startPaste()
    await vi.advanceTimersByTimeAsync(wait)
    await t.finishPaste()
    expect(t.keys()).toEqual(['KeyV', 'KeyB'])
    expect(t.releases()).toBe(before)
    t.send({ type: 'session.setMode', mode: 'view' })
    t.send({ type: 'session.takeOver' })
    await vi.advanceTimersByTimeAsync(0)
    t.key('KeyD')
    await vi.advanceTimersByTimeAsync(500)
    t.handle.emitVideo(picture('jpeg', 3))
    t.confirm(3)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(t.keys()).toEqual(['KeyV', 'KeyB', 'KeyD'])
    expect(t.releases()).toBe(before)
  })

  it('delivers keys in order when switching routes (15)', async () => {
    const t = await switchRoute()
    const before = t.releases()
    t.key('KeyA')
    t.key('KeyB')
    t.handle.emitVideo(picture('jpeg', 2))
    t.confirm(2)
    // Advance the clock between writes without running the timer callback.
    const now = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1_000)
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(t.keys()).toEqual(['KeyA', 'KeyB'])
      expect(t.releases()).toBe(before)
    } finally {
      now.mockRestore()
    }
  })

  it.each([
    ['paste', 999],
    ['paste', 1_000],
    ['paste', 1_050],
    ['paste and key', 999],
    ['paste and key', 1_050],
    ['key behind a handoff', 999],
    ['key behind a handoff', 1_050],
  ])('keeps the deadline of a switch while the timer is late (%s, %i ms)', async (what, wait) => {
    const t = await switchRoute()
    const gate = Promise.withResolvers<void>()
    const handoff = what === 'key behind a handoff'
    if (handoff)
      void t.service['viewers'].get('rd_media')!.writes.send(async () => {}, gate.promise)
    else t.send(pastePart)
    if (what !== 'paste') t.key('KeyB')
    const before = t.releases()
    t.handle.emitVideo(picture('jpeg', 2))
    const now = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + wait)
    try {
      t.confirm(2)
      await vi.advanceTimersByTimeAsync(0)
      gate.resolve()
      await vi.advanceTimersByTimeAsync(0)
      t.finishPaste().catch(() => {})
      for (let i = 0; i < 20; i++) await Promise.resolve()
      const sent = handoff ? ['KeyB'] : ['KeyV']
      expect(t.keys()).toEqual(wait < 1_000 ? sent : [])
      expect(t.releases()).toBe(before + Number(wait >= 1_000))
    } finally {
      now.mockRestore()
    }
    await vi.advanceTimersByTimeAsync(300)
    t.send({ type: 'session.setMode', mode: 'view' })
    t.send({ type: 'session.takeOver' })
    await vi.advanceTimersByTimeAsync(0)
    const released = t.releases()
    t.key('KeyD')
    await vi.advanceTimersByTimeAsync(900)
    t.handle.emitVideo(picture('jpeg', 3))
    t.confirm(3)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(t.keys().at(-1)).toBe('KeyD')
    expect(t.releases()).toBe(released)
  })

  it('sends all that waited for a switch confirmed in time, and then what came later', async () => {
    const t = await switchRoute()
    const before = t.releases()
    for (let id = 1; id <= 3; id++) t.send({ ...pastePart, id, text: `text ${id}` })
    t.key('KeyB')
    await vi.advanceTimersByTimeAsync(900)
    t.handle.emitVideo(picture('jpeg', 2))
    t.confirm(2)
    for (let i = 0; i < 300; i++) t.key('KeyC')
    await vi.advanceTimersByTimeAsync(1_500)
    for (let id = 1; id <= 3; id++) await t.finishPaste()
    expect(t.write.mock.calls).toHaveLength(3)
    expect(t.keys()).toEqual([...Array(3).fill('KeyV'), 'KeyB', ...Array(300).fill('KeyC')])
    expect(t.releases()).toBe(before)
  })

  it('gives a switch that begins with a picture one second as well', async () => {
    const t = await switchRoute()
    const before = t.releases()
    const up = { kind: 'key', code: 'MetaLeft', action: 'up' }
    t.send({ type: 'clipboard.target', id: 3 })
    await vi.advanceTimersByTimeAsync(600)
    t.send({ type: 'input', event: up })
    await vi.advanceTimersByTimeAsync(399)
    expect(t.releases()).toBe(before)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.releases()).toBe(before + 1)
    t.handle.emitVideo(picture('jpeg', 2))
    t.confirm(2)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.inputs()).toEqual([])
    t.key('KeyB')
    await vi.advanceTimersByTimeAsync(0)
    expect(t.keys()).toEqual(['KeyB'])
  })

  const offer = { type: 'clipboard', id: 2, part: 0, parts: 1, text: 'abc' }
  const shortcut = { type: 'input', event: { ...enter, code: 'KeyV', modifiers: ['meta'] } }

  it.each(['before', 'between', 'after'])(
    'delivers keys in order when switching routes (16.%#)',
    async (when) => {
      const t = await switchRoute()
      t.handle.emitVideo(picture('jpeg', 2))
      if (when === 'before') t.confirm(2)
      t.send(offer)
      if (when === 'between') t.confirm(2)
      t.send(shortcut)
      t.key('Enter')
      if (when === 'after') t.confirm(2)
      await vi.advanceTimersByTimeAsync(0)
      expect(t.write).toHaveBeenCalledExactlyOnceWith('abc', expect.any(AbortSignal))
      expect(t.inputs()).toEqual([])
      await t.finishPaste()
      expect(t.inputs()).toEqual([shortcut.event, enter])
      expect(t.write).toHaveBeenCalledOnce()
    },
  )

  it.each([false, true])('delivers keys in order when switching routes (17.%#)', async (key) => {
    const t = await switchRoute()
    t.send(offer)
    if (key) t.key('Enter')
    await vi.advanceTimersByTimeAsync(1_500)
    expect(t.write).not.toHaveBeenCalled()
    t.handle.emitVideo(picture('jpeg', 2))
    t.confirm(2)
    await t.finishPaste()
    expect(t.write).toHaveBeenCalledTimes(key ? 0 : 1)
    expect(t.inputs()).toEqual([])
  })

  it('delivers keys in order when switching routes (18)', async () => {
    const t = await switchRoute()
    t.send(offer)
    t.send(shortcut)
    t.key('Enter')
    t.settings.shareClipboard = false
    t.handle.emitVideo(picture('jpeg', 2))
    t.confirm(2)
    await t.finishPaste()
    expect(t.write).not.toHaveBeenCalled()
    expect(t.inputs()).toEqual([shortcut.event, enter])
  })

  it('delivers keys in order when switching routes (19)', async () => {
    const t = await switchRoute()
    t.handle.emitVideo(picture('jpeg', 2))
    t.send(offer)
    t.send(shortcut)
    t.key('Enter')
    const other = createMemoryPortPair()
    t.service.connectRemotePort(
      { deviceId: 'other', deviceName: 'Other', via: 'direct' },
      other.host,
    )
    await other.rpc('remoteDesktop.open', { mode: 'control', takeOver: true })
    expect(t.service.getStatus().activeController?.deviceName).toBe('Other')
    t.confirm(2)
    t.send({ type: 'session.takeOver' })
    await vi.advanceTimersByTimeAsync(0)
    t.handle.emitVideo(picture('jpeg', 3))
    t.confirm(3)
    await t.finishPaste()
    expect(t.write).not.toHaveBeenCalled()
    expect(t.inputs()).toEqual([])
  })

  it('delivers keys in order when switching routes (20)', async () => {
    const t = await switchRoute()
    const up = { kind: 'key', code: 'MetaLeft', action: 'up' }
    t.key('KeyA')
    t.send({ type: 'clipboard.target', id: 3 })
    t.key('Enter')
    t.send(pastePart)
    t.send({ type: 'input', event: up })
    expect(t.inputs()).toEqual([])
    t.handle.emitVideo(picture('jpeg', 2))
    t.confirm(2)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.write).not.toHaveBeenCalled()
    expect(t.inputs()).toEqual([{ ...enter, code: 'KeyA' }, up])
    t.key('Enter')
    await vi.advanceTimersByTimeAsync(0)
    expect(t.keys()).toEqual(['KeyA', 'MetaLeft', 'Enter'])
  })

  it.each(['display_asleep', 'no_active_display', 'permission_lost', 'capture_failed'] as const)(
    'delivers keys in order when switching routes (21.%#)',
    async (code) => {
      const t = await switchRoute()
      t.key('KeyA')
      t.handle.emitControl({ type: 'notice', code, message: '' })
      await vi.advanceTimersByTimeAsync(0)
      if (code === 'display_asleep')
        t.handle.emitControl({ type: 'capture.resumed', seq: 2, locked: false })
      t.handle.emitVideo(picture('jpeg', 2))
      t.confirm(2)
      await vi.advanceTimersByTimeAsync(0)
      expect(t.inputs()).toEqual([])
      t.key('KeyB')
      await vi.advanceTimersByTimeAsync(0)
      expect(t.keys()).toEqual(['KeyB'])
    },
  )

  it('delivers keys in order when switching routes (22)', async () => {
    const t = await switchRoute()
    t.bridge.state.capabilities.push('input.zoom')
    t.bridge.events.emit('state', structuredClone(t.bridge.state))
    const releases = t.releases()
    const up = { kind: 'mouseButton', button: 'left', action: 'up' }
    const end = { kind: 'zoom', phase: 'end', amount: 0 }
    t.send({ type: 'clipboard.target', id: 3 })
    t.send({ type: 'input', event: { ...up, action: 'down' } })
    t.send({ type: 'input', event: { kind: 'mouseMove', x: 0.5, y: 0.5 } })
    t.send({ type: 'input', event: { kind: 'wheel', deltaX: 0, deltaY: 1 } })
    t.send({ type: 'input', event: { kind: 'text', text: 'abc' } })
    t.send(offer)
    t.send({ type: 'input', event: up })
    t.send({ type: 'input', event: end })
    t.send({ type: 'input.releaseAll' })
    expect(t.releases()).toBe(releases)
    t.handle.emitVideo(picture('jpeg', 2))
    t.confirm(2)
    t.key('KeyB')
    await t.finishPaste()
    expect(t.write).not.toHaveBeenCalled()
    expect(t.inputs()).toEqual([up, end, { ...enter, code: 'KeyB' }])
    expect(t.releases()).toBe(releases + 1)
  })

  it('delivers keys in order when switching routes (23)', async () => {
    const t = await switchRoute()
    const text = 'x'.repeat(1_000_000)
    for (const part of clipboardParts(1, text)) t.send({ ...part })
    t.send(shortcut)
    t.key('Enter')
    await t.startPaste()
    await t.finishPaste()
    expect(t.write).toHaveBeenCalledExactlyOnceWith(text, expect.any(AbortSignal))
    expect(t.keys()).toEqual(['KeyV', 'Enter'])
  })

  it('delivers keys in order when switching routes (24)', async () => {
    const t = await switchRoute()
    t.handle.emitVideo(picture('jpeg', 2))
    t.confirm(2)
    for (const code of [
      'display_asleep',
      'no_active_display',
      'permission_lost',
      'capture_failed',
    ] as const) {
      t.send({ type: 'input', event: { ...enter, action: 'down' } })
      t.handle.emitControl({ type: 'notice', code, message: '' })
      await vi.advanceTimersByTimeAsync(0)
      if (code === 'display_asleep')
        t.handle.emitControl({ type: 'capture.resumed', seq: 3, locked: false })
      t.send({ type: 'input', event: { ...enter, action: 'up' } })
    }
    expect(t.inputs()).toEqual(
      Array(4)
        .fill([
          { ...enter, action: 'down' },
          { ...enter, action: 'up' },
        ])
        .flat(),
    )
  })

  it('delivers keys in order when switching routes (25)', async () => {
    const t = await switchRoute()
    t.send(pastePart)
    t.key('Enter')
    await t.startPaste()
    t.send({ type: 'session.selectDisplay', displayIndex: 1 })
    t.restart(3, 1)
    t.confirm(3)
    await t.finishPaste()
    expect(t.inputs()).toEqual([])
    t.key('KeyB')
    expect(t.keys()).toEqual(['KeyB'])
  })

  it('delivers keys in order when switching routes (26)', async () => {
    const by = (dx: number) => ({ kind: 'mouseMoveRel', dx, dy: 0 })
    for (const moves of [[3], [1, 2]]) {
      const t = await switchRoute()
      for (const dx of moves) t.send({ type: 'input', event: by(dx) })
      t.send({ type: 'clipboard.target', id: 3 })
      t.send({ type: 'input', event: by(5) })
      expect(t.inputs()).toEqual([])
      t.handle.emitVideo(picture('jpeg', 2))
      t.confirm(2)
      await vi.advanceTimersByTimeAsync(0)
      expect(t.inputs()).toEqual([by(3)])
      t.send({ type: 'input', event: by(2) })
      await vi.advanceTimersByTimeAsync(0)
      expect(t.inputs()).toEqual([by(3), by(2)])
    }
  })

  it('keeps the old video alive without pairing it to a replacement control stream', async () => {
    const { service, video, handle, attach, replace } = await start()
    try {
      video.receive(rate)
      const control = await attach('rd/control')
      const send = (message: Record<string, unknown>) =>
        control.receive({ type: 'lane.data', data: encodeRemoteDesktopControlMessage(message) })
      send({ type: 'session.takeOver', n: 1 })
      video.receive(copy(2))
      const click = { kind: 'mouseButton', action: 'down', button: 'left' }
      send({ type: 'input', event: click, n: 2 })
      const inputs = () => handle.sentControls.filter((m) => m.type === 'input')
      expect(inputs()).toEqual([{ type: 'input', event: click }])

      handle.emitControl(cursor)
      video.receive({ type: 'lane.rate' })
      video.receive(rate)
      handle.emitControl(cursor)
      expect(video.sent.some((m) => m.type === 'lane.side')).toBe(false)
      expect(control.sent.at(-1)).toEqual({
        type: 'lane.data',
        data: encodeRemoteDesktopControlMessage(cursor),
      })
      const data = picture('key', 1)
      handle.emitVideo(data)
      expect(video.sent.at(-1)).toEqual({ type: 'lane.data', data })

      const next = await replace()
      next.receive(rate)
      handle.emitControl(cursor)
      expect(next.sent.at(-1)?.type).toBe('lane.side')
      next.receive(copy(4))
      await replace()
      send({ type: 'input.releaseAll', n: 3 })
      expect(inputs()).toEqual([
        { type: 'input', event: click },
        { type: 'input', event: enter },
      ])
    } finally {
      await service.dispose()
    }
  })

  it('pairs a video opened first with only the first control stream to arrive', async () => {
    const { service, attach, bridge } = await start()
    try {
      const port = createMemoryPortPair()
      const deviceId = 'video-first'
      service.connectRemotePort(
        { deviceId, deviceName: 'Viewer', via: 'p2p', role: 'owner' },
        port.host,
      )
      const { viewerId } = (await port.rpc('remoteDesktop.open', { mode: 'control' })) as {
        viewerId: string
      }
      const handle = bridge.viewerHandles.get(viewerId)!
      const video = await attach('rd/video', viewerId, deviceId)
      video.receive(rate)
      const control = await attach('rd/control', viewerId, deviceId)
      control.receive({
        type: 'lane.data',
        data: encodeRemoteDesktopControlMessage({ type: 'input.releaseAll', n: 1 }),
      })
      video.receive(copy(2))
      expect(handle.sentControls).toContainEqual({ type: 'input', event: enter })
      handle.emitControl(cursor)
      expect(video.sent.at(-1)?.type).toBe('lane.side')
      control.close()
      video.sent.length = 0
      await attach('rd/control', viewerId, deviceId)
      handle.emitControl(cursor)
      expect(video.sent).toEqual([])
    } finally {
      await service.dispose()
    }
  })

  it('returns rate control only once across fallback and video close', async () => {
    const { service, video, handle } = await start()
    try {
      const fallback = { type: 'lane.rate' }
      video.receive(fallback)
      video.receive(rate)
      video.receive(fallback)
      video.receive(fallback)
      video.close()
      expect(handle.sentControls.filter((m) => m.type === 'video.rate')).toEqual([
        { ...rate, type: 'video.rate' },
        reset,
      ])
    } finally {
      await service.dispose()
    }
  })

  it('queues an early keyframe behind the ack and limits on a replacement video port', async () => {
    const { service, handle, replace } = await start()
    try {
      handle.emitVideo(picture('key', 1))
      const next = replace()
      const key = picture('key', 2)
      handle.emitVideo(key)
      expect((await next).sent).toEqual([
        ack,
        { type: 'lane.limits', bitrateBps: 12_000_000, fps: 60 },
        { type: 'lane.data', data: key },
      ])
    } finally {
      await service.dispose()
    }
  })

  it('sends limits after the ack and only accepts bounded rates from the current video port', async () => {
    const { service, video, control, handle, replace, send } = await start()
    try {
      const config = picture('config', 1)
      const key = picture('key', 2)
      handle.emitVideo(config)
      handle.emitVideo(key)
      expect(video.sent).toEqual([
        ack,
        { type: 'lane.limits', bitrateBps: 12_000_000, fps: 60 },
        { type: 'lane.data', data: config },
        { type: 'lane.data', data: key },
      ])
      for (const [quality, bitrateBps, fps] of [
        ['native', 24_000_000, 60],
        ['crisp', 14_000_000, 60],
        ['smooth', 2_500_000, 30],
      ] as const) {
        send({ type: 'session.setQuality', quality })
        expect(video.sent.at(-1)).toEqual({ type: 'lane.limits', bitrateBps, fps })
      }
      handle.emitVideo(config)
      handle.emitVideo(key)
      handle.sentControls.length = 0
      control.receive(rate)
      send({ ...rate, type: 'video.rate' })
      for (const bad of [
        { fps: 31 },
        { fps: -1 },
        { fps: 0.5 },
        { bitrateBps: 0 },
        { bitrateBps: 2_500_001 },
        { bitrateBps: 1.2 },
        { fps: undefined },
        { bitrateBps: undefined },
      ])
        video.receive({ ...rate, ...bad })
      expect(handle.sentControls).toEqual([])
      video.receive(rate)
      video.receive({ type: 'lane.keyframe' })
      handle.emitVideo(picture('key', 3))
      expect(video.sent.slice(-2)).toEqual([
        { type: 'lane.data', data: config },
        { type: 'lane.data', data: picture('key', 3) },
      ])
      expect(handle.sentControls).toEqual([
        { ...rate, type: 'video.rate' },
        { type: 'video.requestKeyframe' },
      ])
      const next = await replace()
      video.receive(rate)
      video.receive({ type: 'lane.keyframe' })
      video.close()
      next.close()
      expect(handle.sentControls.slice(2)).toEqual([reset, { type: 'video.pause', paused: false }])
    } finally {
      await service.dispose()
    }
  })

  it.each([false, true])(
    'waits for drain before asking capture to restart (rate %s)',
    async (capable) => {
      const { service, video, handle } = await start(false, capable, 'p2p')
      try {
        handle.emitVideo(picture('config', 1))
        handle.emitVideo(picture('key', 2))
        const backlog = { type: 'lane.backpressure', bufferedBytes: 4096, stalled: true }
        video.receive(backlog)
        handle.emitVideo(picture('key', 3))
        handle.emitVideo(picture('delta', 4))
        const requests = () => handle.sentControls.filter((m) => m.type === 'video.requestKeyframe')
        expect(requests()).toHaveLength(0)
        video.receive({ ...backlog, bufferedBytes: 0, stalled: false })
        await vi.waitFor(() => expect(requests()).toHaveLength(1))
        handle.emitVideo(picture('delta', 5))
        handle.emitVideo(picture('key', 6))
        const data = video.sent.flatMap((m) => (m.type === 'lane.data' ? [m.data] : []))
        expect(data).toEqual([
          picture('config', 1),
          picture('key', 2),
          picture('config', 1),
          picture('key', 6),
        ])
        expect(handle.sentControls.some((m) => m.type === 'video.rate')).toBe(capable)
      } finally {
        await service.dispose()
      }
    },
  )

  it('keeps reliable video bounded even when the socket accepts a full window', async () => {
    const { service, video, handle, send } = await start(false, true, 'p2p')
    vi.useFakeTimers()
    try {
      handle.emitVideo(picture('key', 1))
      send({ type: 'video.ack', seq: 1 })
      handle.emitVideo(picture('delta', 2))
      await vi.advanceTimersByTimeAsync(9600)
      handle.emitVideo(picture('delta', 3))
      const frames = () => video.sent.flatMap((m) => (m.type === 'lane.data' ? [m.data] : []))
      expect(frames()).toEqual([picture('key', 1), picture('delta', 2)])
      send({ type: 'video.ack', seq: 2 })
      await vi.advanceTimersByTimeAsync(0)
      expect(handle.sentControls.at(-1)).toEqual({ type: 'video.requestKeyframe' })
      handle.emitVideo(picture('key', 5))
      expect(frames().at(-1)).toEqual(picture('key', 5))
    } finally {
      vi.useRealTimers()
      await service.dispose()
    }
  })

  it('paces reliable capture only until acknowledgements stay current', async () => {
    const { service, video, handle, send } = await start(false, true, 'p2p')
    vi.useFakeTimers()
    try {
      const pressure = { type: 'lane.backpressure', bufferedBytes: 0 }
      video.receive({ ...pressure, stalled: true })
      video.receive({ ...pressure, stalled: true })
      video.receive({ ...pressure, stalled: false })
      for (let seq = 1; seq <= 25; seq++) {
        handle.emitVideo(picture(seq === 1 ? 'key' : 'delta', seq))
        await vi.advanceTimersByTimeAsync(100)
        send({ type: 'video.ack', seq })
      }
      await vi.advanceTimersByTimeAsync(0)
      expect(handle.sentControls.filter((m) => m.type === 'video.requestKeyframe')).toHaveLength(1)
      expect(handle.sentControls.filter((m) => m.type === 'video.rate')).toEqual([
        { type: 'video.rate', bitrateBps: 250_000, fps: 10 },
        reset,
      ])
      expect(video.sent.filter((m) => m.type === 'lane.data')).toHaveLength(25)
    } finally {
      vi.useRealTimers()
      await service.dispose()
    }
  })

  it('forwards every media delta until the video port reports a real backlog again', async () => {
    const { service, video, handle } = await start()
    try {
      const high = {
        type: 'lane.backpressure',
        bufferedBytes: REMOTE_DESKTOP_SCTP_MAX_BUFFERED_BYTES,
      }
      video.receive(high)
      video.receive(rate)
      // The first delta can already be in the same read as the switching key,
      // before the background process can report that the reliable backlog no longer matters.
      handle.emitVideo(Buffer.concat([picture('key', 1), picture('delta', 2)]))
      video.receive({ ...high, bufferedBytes: 0 })
      for (let seq = 3; seq <= 20; seq++) handle.emitVideo(picture('delta', seq))
      video.receive({ type: 'lane.rate' })
      video.receive(high)
      handle.emitVideo(picture('key', 21))
      handle.emitVideo(picture('delta', 22))
      const data = video.sent.flatMap((m) => (m.type === 'lane.data' ? [m.data] : []))
      expect(Buffer.concat(data)).toEqual(
        Buffer.concat(
          Array.from({ length: 21 }, (_, i) =>
            picture(i === 0 || i === 20 ? 'key' : 'delta', i + 1),
          ),
        ),
      )
      expect(handle.sentControls.slice(-2)).toEqual([reset, { type: 'video.requestKeyframe' }])
    } finally {
      await service.dispose()
    }
  })

  it.each(['port', 'lane.close', 'lane.end', 'owner', 'control'])(
    'returns rate control exactly once on %s',
    async (why) => {
      const { service, video, control, handle } = await start(true, true, 'direct')
      try {
        expect(video.sent[1]).toEqual({ type: 'lane.limits', bitrateBps: 20_000_000, fps: 60 })
        video.receive(rate)
        if (why === 'owner') await service.disconnectAll()
        else if (why === 'port') video.close()
        else if (why === 'control') control.close()
        else video.receive({ type: why })
        video.close()
        expect(handle.sentControls.filter((m) => m.type === 'video.rate')).toEqual([
          { ...rate, type: 'video.rate' },
          reset,
        ])
      } finally {
        await service.dispose()
      }
    },
  )
})

describe('input and cursor copies across the desktop bridge', () => {
  const key = { type: 'input', event: { kind: 'key', action: 'press', code: 'Enter' } } as const
  const pressA = { type: 'input', event: { kind: 'key', code: 'KeyA', action: 'down' } } as const
  const pasteText = {
    type: 'clipboard',
    id: 1,
    part: 0,
    parts: 1,
    text: 'paste',
    paste: true,
  } as const
  const down = {
    type: 'input',
    event: { kind: 'mouseButton', action: 'down', button: 'left' },
  } as const
  const up = { type: 'input', event: { ...down.event, action: 'up' } } as const
  const cursor = { type: 'cursor.state', x: 0.1, y: 0.2, visible: true, shape: 'arrow' } as const
  const encode = encodeRemoteDesktopControlMessage

  const sample = () =>
    Uint8Array.from(
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    )
  it.each([
    [true, false],
    [false, true],
  ])('stays on text with viewer %s and host %s', async (v, h) => {
    const { client, viewer, images, capture } = await setup('control', false, 'win32', v, h)
    await client.pasteImage(new Blob([sample()]))
    viewer.write(key)
    await vi.waitFor(() => expect(capture.sentControls).toContainEqual(key))
    expect(client.connected).toBe(false)
    expect(images).toHaveLength(0)
  })
  it.each(['normal', 'blur', 'click', 'select', 'read-only', 'takeover', 'write', 'copy'] as const)(
    'checks the original paste target for files during %s at final delivery',
    async (change) => {
      const dir = await mkdtemp(join(tmpdir(), 'rd-file-finish-'))
      onTestFinished(() => rm(dir, { recursive: true, force: true }))
      const entered = Promise.withResolvers<void>(),
        resume = Promise.withResolvers<void>()
      const delay = () => {
        entered.resolve()
        return resume.promise
      }
      const written: string[][] = []
      const shelf = new FileShelf({
        data: () => dir,
        downloads: () => dir,
        read: async () => written.at(-1) ?? [],
        mark: async () => {
          if (change !== 'write') await delay()
        },
        write: async (paths) => {
          if (change === 'write') await delay()
          written.push(paths)
          s.held.image = null
        },
        show() {},
      })
      const call: PageFileCall = async (r) => {
        if (r.op === 'inspect')
          return {
            source: 'source',
            offer: { kind: 'files', names: ['note.txt'], count: 1, total: 3 },
          }
        if (r.op !== 'transfer') return null
        const target = resolveFiles('paired', {
          op: 'push-file',
          targetDir: 'rd-clip:' + r.token + ':0',
          filename: 'note.txt',
        })
        await writeFile(join(String(target?.targetDir), 'note.txt'), 'one')
        return 'done'
      }
      const s = await setup('control', false, 'win32', true, true, { shelf, call })
      await vi.waitFor(() => expect(s.client.connected).toBe(true))
      await s.client.pasteFiles()
      await entered.promise
      try {
        if (change === 'copy') s.held.image = sample()
        if (change === 'blur' || change === 'write' || change === 'select') s.client.cancelInput()
        if (change === 'blur' || change === 'write') s.viewer.write({ type: 'input.releaseAll' })
        if (change === 'click') s.viewer.write(down)
        if (change === 'select') s.viewer.write({ type: 'session.selectDisplay', displayIndex: 1 })
        if (change === 'read-only') s.viewer.write({ type: 'session.setMode', mode: 'view' })
        if (change === 'takeover') {
          const other = createMemoryPortPair()
          s.service.connectDataLanePort(
            { deviceId: 'other', deviceName: 'Other', via: 'p2p', role: 'owner' },
            'rd/control',
            { viewerId: 'rd_other', mode: 'control', takeOver: true },
            other.host,
          )
          await vi.waitFor(() =>
            expect(s.service.getStatus().activeController?.viewerId).toBe('rd_other'),
          )
        } else expect(await s.viewer.readUp(1000)).toBe(true)
      } finally {
        resume.resolve()
      }
      if (change === 'read-only' || change === 'takeover') {
        await new Promise((resolve) => setTimeout(resolve, 60))
        expect(written).toEqual([])
      } else {
        const status = change === 'normal' ? 'done' : change === 'copy' ? 'failed' : 'stored'
        const receipt = expect.objectContaining({ type: 'clipboard.files', status })
        await vi.waitFor(() => expect(s.shown).toContainEqual(receipt))
        expect(written).toHaveLength(change === 'copy' ? 0 : 1)
        if (status === 'stored') expect(s.notices).toContainEqual({ kind: 'fileStored' })
      }
      expect(
        s.inputs().filter((m) => m.event.kind === 'key' && m.event.code === 'KeyV'),
      ).toHaveLength(change === 'normal' ? 1 : 0)
      if (change === 'normal') {
        const reads = s.held.read.mock.calls.length
        s.viewer.write({
          type: 'input',
          event: { kind: 'key', code: 'KeyC', action: 'press', modifiers: ['ctrl'] },
        })
        await vi.waitFor(() => expect(s.held.read.mock.calls.length).toBeGreaterThan(reads + 1))
        expect(s.notices.some((n) => n?.kind === 'files')).toBe(false)
      }
    },
  )
  it('binds file grants to the controlling desktop and revokes them on lane close', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rd-file-lane-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const shelf = new FileShelf({
      data: () => dir,
      downloads: () => dir,
      read: async () => [],
      write: async () => {},
      mark: async () => {},
      show() {},
    })
    const started = Promise.withResolvers<string>()
    const finish = Promise.withResolvers<'done'>()
    const call: PageFileCall = async (r) => {
      if (r.op === 'inspect')
        return {
          source: 'source',
          offer: { kind: 'files', names: ['note.txt'], count: 1, total: 3 },
        }
      if (r.op === 'cancel') return null
      started.resolve('rd-clip:' + r.token + ':0')
      return finish.promise
    }
    const { client, clip, notices } = await setup('control', false, 'win32', true, true, {
      shelf,
      call,
    })
    await vi.waitFor(() => expect(client.connected).toBe(true))
    expect(await client.pasteFiles()).toBe(true)
    const targetDir = await started.promise
    const lookup = () =>
      resolveFiles('paired', { op: 'push-file', targetDir, filename: 'note.txt' })
    const target = lookup()
    expect(target?.targetDir).toContain('rd-clipboard')
    await writeFile(join(String(target!.targetDir), 'note.txt'), 'one')
    expect(notices.at(-1)?.kind).toBe('fileProgress')
    await clip.host.cancel()
    await vi.waitFor(() => expect(lookup()).toBeNull())
    finish.resolve('done')
  })
  it.each([
    ['file', 'p2p'],
    ['image', 'p2p'],
    ['file', 'own-relay'],
    ['image', 'own-relay'],
  ] as const)(
    'keeps sound after a file cancellation and loss of control during a %s transfer on %s',
    async (kind, route) => {
      const dir = await makeTempDir()
      const shelf = new FileShelf({
        data: () => dir,
        downloads: () => dir,
        read: async () => [],
        write: vi.fn(),
        mark: async () => {},
        show() {},
      })
      const pending = new Map<string, () => void>()
      const call: PageFileCall = async (r) => {
        if (r.op === 'inspect')
          return {
            source: 'source',
            offer: { kind: 'files', names: ['note.txt'], count: 1, total: 3 },
          }
        if (r.op === 'transfer')
          return new Promise<'cancelled'>((resolve) => {
            pending.set(r.token, () => resolve('cancelled'))
          })
        if (r.op === 'cancel') {
          pending.get(r.token)?.()
          pending.delete(r.token)
        }
        return null
      }
      const s = await setup('control', false, 'win32', true, true, { shelf, call, mux: route })
      await vi.waitFor(() => expect(s.client.filesConnected).toBe(true))
      expect(s.shown).toContainEqual(
        expect.objectContaining({
          type: 'session.ready',
          capabilities: expect.arrayContaining([
            'audio.listen',
            'clipboard.image',
            'clipboard.files',
          ]),
        }),
      )
      const startFile = async () => {
        expect(await s.client.pasteFiles()).toBe(true)
        await vi.waitFor(() => expect(pending.size).toBe(1))
        const [token] = pending.keys()
        const targetDir = 'rd-clip:' + token + ':0'
        const lookup = () =>
          resolveFiles('paired', { op: 'push-file', targetDir, filename: 'note.txt' })
        expect(lookup()?.targetDir).toContain('rd-clipboard')
        return lookup
      }
      const first = await startFile()
      const tap = signals()
      s.bridge.openAudio = async () => tap.host
      const audio = await s.viewer.openAudio(s.viewer.signal)
      const heard: number[] = []
      audio.onData((packet) =>
        heard.push(new DataView(packet.buffer, packet.byteOffset).getUint32(4)),
      )
      const listen = async (seq: number) => {
        tap.host.push(Buffer.from('01000003000000000000000000000000fcfffe', 'hex'))
        await vi.waitFor(() => expect(heard.at(-1)).toBe(seq))
      }
      await listen(0)
      const progress = s.notices.at(-1)
      if (progress?.kind !== 'fileProgress' || !progress.cancel) throw new Error('No transfer')
      progress.cancel()
      await vi.waitFor(() => expect(first()).toBeNull())
      expect(pending.size).toBe(0)
      const paste = () => s.client.pasteImage(new Blob([sample()]))
      await paste()
      await vi.waitFor(() => expect(pasteKeys(s)).toHaveLength(1))
      await listen(1)

      const chunk = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      onTestFinished(() => resume.resolve())
      const write = s.viewer.clip.write.bind(s.viewer.clip)
      s.viewer.clip.write = async (id, bytes) => {
        if (bytes[1] === 3) {
          chunk.resolve()
          await resume.promise
        }
        await write(id, bytes)
      }
      const lookup = kind === 'file' ? await startFile() : first
      if (kind === 'image') {
        await paste()
        await chunk.promise
      }
      const arrivals = vi.spyOn(s.client, 'lane')
      await s.service.demoteActiveControllerToReadOnly()
      await vi.waitFor(() =>
        expect(arrivals.mock.calls.some(([event]) => event.data?.[1] === 4)).toBe(true),
      )
      resume.resolve()
      await listen(2)
      expect(lookup()).toBeNull()
      expect(pending.size).toBe(0)
      expect(shelf.system.write).not.toHaveBeenCalled()
      expect(s.images).toHaveLength(1)
      expect(pasteKeys(s)).toHaveLength(1)
      expect(heard).toEqual([0, 1, 2])
      expect(audio.closed).toBe(false)
    },
  )
  it('never sends images to a viewer without control', async () => {
    const { client, images } = await setup('view')
    await vi.waitFor(() => expect(client.connected).toBe(true))
    await client.pasteImage(new Blob([sample()]))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(images).toHaveLength(0)
  })
  const pasteKeys = (s: Awaited<ReturnType<typeof setup>>) =>
    s
      .inputs()
      .filter((m) => m.type === 'input' && m.event.kind === 'key' && m.event.code === 'KeyV')
  async function holdChunk(s: Awaited<ReturnType<typeof setup>>, kind = 3, from = s.clip.viewer) {
    const stopped = Promise.withResolvers<void>(),
      resume = Promise.withResolvers<void>()
    const write = from.write.bind(from)
    // Keep the stream ordered. Only control messages and media copies can pass a held chunk.
    let tail = Promise.resolve()
    from.write = (bytes) =>
      (tail = tail.then(async () => {
        if (bytes[1] === kind) {
          stopped.resolve()
          await resume.promise
        }
        await write(bytes)
      }))
    onTestFinished(() => resume.resolve())
    await vi.waitFor(() => expect(s.client.connected).toBe(true))
    return { stopped: stopped.promise, resume: () => resume.resolve(), drain: () => tail }
  }

  it.each([0, 1])('disarms an earlier marker when the host replaces display %i', async (index) => {
    const s = await setup()
    const hold = await holdChunk(s, 1)
    await s.client.pasteImage(new Blob([sample()]))
    await hold.stopped
    expect(await s.viewer.readUp(1000)).toBe(true)
    s.capture.emitControl({
      type: 'displays.changed',
      activeDisplayIndex: index,
      displays: [{ ...TEST_DISPLAYS[0]!, id: 42 }, TEST_DISPLAYS[1]!],
    })
    hold.resume()
    await vi.waitFor(() => expect(s.notices).toContainEqual({ kind: 'stored' }))
    expect(s.images).toHaveLength(1)
    expect(pasteKeys(s)).toHaveLength(0)
    await s.client.pasteImage(new Blob([sample()]))
    await vi.waitFor(() => expect(pasteKeys(s)).toHaveLength(1))
  })
  it('stores a paste offer without a new marker even if the last target is unchanged', async () => {
    const s = await setup()
    await vi.waitFor(() => expect(s.client.connected).toBe(true))
    const paste = () => s.client.pasteImage(new Blob([sample()]))
    await paste()
    await vi.waitFor(() =>
      expect(s.shown).toContainEqual({ type: 'clipboard.image', status: 'pasted', id: 1 }),
    )
    const write = s.viewer.write.bind(s.viewer)
    s.viewer.write = (message) => {
      if (message.type !== 'clipboard.target') write(message)
    }
    await paste()
    await vi.waitFor(() =>
      expect(s.shown).toContainEqual({ type: 'clipboard.image', status: 'stored', id: 3 }),
    )
    expect(s.images).toHaveLength(2)
    expect(pasteKeys(s)).toHaveLength(1)
  })
  it('stores without pasting when the last display disappears before the offer', async () => {
    const s = await setup()
    const hold = await holdChunk(s, 1)
    const paste = () => s.client.pasteImage(new Blob([sample()]))
    await paste()
    await hold.stopped
    expect(await s.viewer.readUp(1000)).toBe(true)
    s.capture.emitControl({ type: 'displays.changed', activeDisplayIndex: 0, displays: [] })
    hold.resume()
    await vi.waitFor(() => expect(s.images).toHaveLength(1))
    await paste()
    await vi.waitFor(() => expect(s.images).toHaveLength(2))
    expect(pasteKeys(s)).toHaveLength(0)
    s.capture.emitControl({
      type: 'displays.changed',
      activeDisplayIndex: 0,
      displays: TEST_DISPLAYS,
    })
    await paste()
    await vi.waitFor(() => expect(pasteKeys(s)).toHaveLength(1))
  })
  it.each([down.event, { kind: 'key', action: 'down', code: 'ControlLeft' } as const])(
    'replaces a repeat after the target changed via $kind',
    async (event) => {
      const s = await setup()
      const hold = await holdChunk(s)
      await s.client.pasteImage(new Blob([sample()]))
      await hold.stopped
      s.client.noteInput(event)
      s.viewer.write({ type: 'input', event })
      await s.client.pasteImage(new Blob([sample()]))
      expect(await s.viewer.readUp(1000)).toBe(true)
      hold.resume()
      await vi.waitFor(() => expect(pasteKeys(s)).toHaveLength(1))
      expect(s.shown).toContainEqual({ type: 'clipboard.image', status: 'pasted', id: 3 })
    },
  )
  it('orders a paste marker before click copies on the media link', async () => {
    const s = await setup()
    await s.connect()
    s.viewer.write({ type: 'input.releaseAll' })
    const hold = await holdChunk(s, 1)
    s.stall()
    await s.client.pasteImage(new Blob([sample()]))
    await hold.stopped
    s.viewer.write(down)
    s.viewer.write(up)
    s.deliver()
    expect.soft(s.inputs()).toEqual([])
    s.resume()
    hold.resume()
    await vi.waitFor(() => expect(s.images).toHaveLength(1))
    expect(s.inputs()).toEqual([down, up])
    expect(s.notices).toContainEqual({ kind: 'stored' })
  })
  it('waits for an image without capture pause support', async () => {
    const s = await setup()
    const hold = await holdChunk(s)
    await s.client.pasteImage(new Blob([sample()]))
    await hold.stopped
    s.viewer.write(key)
    await s.viewer.readUp(1000)
    expect(s.inputs()).toEqual([])
    hold.resume()
    await vi.waitFor(() => expect(s.inputs()).toContainEqual(key))
    expect(s.inputs()).toEqual([...pasteKeys(s), key])
    expect(pasteKeys(s)).toHaveLength(1)
  })
  it('only stores the picture if the target has not arrived', async () => {
    const s = await setup()
    await vi.waitFor(() => expect(s.client.connected).toBe(true))
    s.stall()
    await s.client.pasteImage(new Blob([sample()]))
    await vi.waitFor(() => expect(s.images).toHaveLength(1))
    s.resume()
    await vi.waitFor(() => expect(s.notices).toContainEqual({ kind: 'stored' }))
    expect(pasteKeys(s)).toHaveLength(0)
  })
  it('stores the picture after clicking away during the read and sends the new draft', async () => {
    const s = await setup()
    await vi.waitFor(() => expect(s.client.connected).toBe(true))
    const read = Promise.withResolvers<ArrayBuffer>()
    const picture = s.client.pasteImage({ size: sample().length, arrayBuffer: () => read.promise })
    const text = { type: 'input', event: { kind: 'text', text: 'new draft' } } as const
    for (const message of [down, up, text, key]) {
      s.client.noteInput(message.event)
      void s.client.afterPaste(message.event, () => {
        s.viewer.write(message)
      })
    }
    await s.viewer.readUp(1_000)
    expect(s.inputs()).toEqual([down, up, text, key])
    read.resolve(sample().buffer)
    await picture
    await vi.waitFor(() => expect(s.notices).toContainEqual({ kind: 'stored' }))
    expect(s.images).toEqual([sample()])
    expect(s.outbound.some((data) => Buffer.from(data).includes('clipboard.target'))).toBe(false)
    expect(s.inputs()).toEqual([down, up, text, key])
  })
  it('invalidates a late image when focus leaves before the ordered cancel', async () => {
    const s = await setup()
    const hold = await holdChunk(s)
    await s.client.pasteImage(new Blob([sample()]))
    await hold.stopped
    s.client.cancelInput()
    s.viewer.write({ type: 'input.releaseAll' })
    expect(await s.viewer.readUp(1000)).toBe(true)
    hold.resume()
    await hold.drain()
    await s.service['clipboard']!.enqueue(async () => {})
    await s.viewer.readUp(1000)
    expect(pasteKeys(s)).toHaveLength(0)
  })
  it('revokes an image on the old control route before its last chunk arrives', async () => {
    const s = await setup()
    const hold = await holdChunk(s)
    await s.client.pasteImage(new Blob([sample()]))
    await hold.stopped
    s.viewer.write({ type: 'clipboard.cancel' })
    expect(await s.viewer.readUp(1000)).toBe(true)
    s.client.lane({ type: 'clip', viewerId: s.viewer.id, open: false }, async () => {})
    hold.resume()
    await hold.drain()
    await s.service['clipboard']!.enqueue(async () => {})
    expect(s.images).toEqual([])
    expect(pasteKeys(s)).toHaveLength(0)
  })
  it('keeps clip numbers on fallback and pastes only the fresh request', async () => {
    const s = await setup()
    const hold = await holdChunk(s)
    const bytes = new Uint8Array(20000)
    bytes.set(sample())
    await s.client.pasteImage(new Blob([bytes]))
    await hold.stopped
    const lane = (open: boolean) =>
      s.client.lane({ type: 'clip', viewerId: s.viewer.id, open }, (id, data) =>
        s.viewer.clip.write(id, data),
      )
    lane(false)
    hold.resume()
    lane(true)
    await s.client.pasteImage(new Blob([sample()]))
    await vi.waitFor(() => expect(s.images).toEqual([sample()]))
    expect(pasteKeys(s)).toHaveLength(1)
  })
  it('pastes two different pictures in order before Enter', async () => {
    const s = await setup()
    const hold = await holdChunk(s)
    const second = sample()
    second[40] = 42
    await s.client.pasteImage(new Blob([sample()]))
    await hold.stopped
    await s.client.pasteImage(new Blob([second]))
    s.viewer.write(key)
    await s.viewer.readUp(1000)
    expect(s.inputs()).toEqual([])
    hold.resume()
    await vi.waitFor(() => expect(s.inputs()).toContainEqual(key), { timeout: 2_000 })
    expect(s.images).toEqual([sample(), second])
    expect(pasteKeys(s)).toHaveLength(2)
    expect(s.inputs()).toEqual([...pasteKeys(s), key])
  })
  it.each([true, false])('pastes the last of three pictures (sync: %s)', async (sync) => {
    const s = await setup()
    const hold = await holdChunk(s)
    startCopyClock()
    s.paste.resolve()
    const pasted: (Uint8Array | null)[] = []
    const send = s.capture.sendControl.bind(s.capture)
    s.capture.sendControl = (message) => {
      if (message.type === 'input' && message.event.kind === 'key' && message.event.code === 'KeyV')
        pasted.push(s.held.image)
      return send(message)
    }
    const picture = async (value: number) => {
      const bytes = sample()
      bytes[40] = value
      await s.client.pasteImage(new Blob([bytes]))
      return bytes
    }
    await picture(1)
    await vi.advanceTimersByTimeAsync(400)
    await hold.stopped
    if (sync) {
      s.local.text = 'old'
      await s.client.offer()
      s.local.text = ''
    }
    await picture(2)
    const last = await picture(3)
    expect(await s.viewer.readUp(1000)).toBe(true)
    hold.resume()
    await vi.advanceTimersByTimeAsync(1200)
    expect(pasted.at(-1)).toEqual(last)
    expect(s.held.image).toEqual(last)
  })

  it.each(['paste before', 'sync after'])(
    'keeps text around the second marker (%s)',
    async (mode) => {
      const s = await setup()
      const hold = await holdChunk(s)
      const sent = recordShortcuts(s)
      const second = sample()
      second[40]++
      await s.client.pasteImage(new Blob([sample()]))
      await vi.advanceTimersByTimeAsync(400)
      await hold.stopped
      if (mode === 'paste before') await s.client.paste('caption', true)
      await s.client.pasteImage(new Blob([second]))
      if (mode === 'sync after') {
        s.local.text = 'sync'
        await s.client.offer()
      }
      expect(await s.viewer.readUp(1000)).toBe(true)
      hold.resume()
      await vi.advanceTimersByTimeAsync(1200)
      expect(s.images).toEqual([sample(), second])
      expect(sent.map(([, value]) => value)).toEqual(
        mode === 'paste before' ? ['image', 'caption', 'image'] : ['image', 'image'],
      )
      expect(s.held.last).toBe(mode === 'paste before' ? 'image' : 'sync')
    },
  )

  it('coalesces a repeated paste until its receipt and accepts a later explicit paste', async () => {
    const s = await setup()
    const hold = await holdChunk(s)
    const paste = () => s.client.pasteImage(new Blob([sample()]))
    const started = Promise.withResolvers<void>(),
      end = Promise.withResolvers<void>()
    s.held.beforeImage = () => {
      started.resolve()
      return end.promise
    }
    onTestFinished(() => end.resolve())
    await paste()
    await hold.stopped
    await paste()
    s.stall()
    hold.resume()
    await started.promise
    await paste()
    end.resolve()
    await vi.waitFor(() => expect(s.images.length).toBeGreaterThan(0))
    await paste()
    const read = Promise.withResolvers<ArrayBuffer>()
    const slow = s.client.pasteImage({ size: sample().length, arrayBuffer: () => read.promise })
    s.resume()
    await vi.waitFor(() => expect(s.shown.some((m) => m.type === 'clipboard.image')).toBe(true))
    read.resolve(sample().buffer)
    await slow
    expect(s.shown.filter((m) => m.type === 'clipboard.image')).toHaveLength(1)
    expect(
      s.outbound.filter((data) => Buffer.from(data).includes('clipboard.target')),
    ).toHaveLength(1)
    await s.viewer.readUp(1000)
    expect(pasteKeys(s)).toHaveLength(1)
    await paste()
    await vi.waitFor(() => expect(s.images).toHaveLength(2))
    expect(pasteKeys(s)).toHaveLength(2)
  })
  it.each(['success', 'cancel', 'timeout', 'sync'])(
    'orders text received during an image transfer on %s',
    async (why) => {
      const s = await setup()
      const hold = await holdChunk(s)
      if (why === 'timeout') startCopyClock()
      await s.client.pasteImage(new Blob([sample()]))
      if (why === 'timeout') await vi.advanceTimersByTimeAsync(400)
      await hold.stopped
      let writing = false
      void s.writing.promise.then(() => {
        writing = true
      })
      const sync = why === 'sync'
      const ok = why === 'success' || sync
      if (sync) {
        s.local.text = 'caption'
        await s.client.offer()
      } else await s.client.paste('caption', true)
      s.viewer.write(key)
      expect(await s.viewer.readUp(1000)).toBe(true)
      if (why === 'timeout') await vi.advanceTimersByTimeAsync(7_599)
      expect(writing).toBe(false)
      expect(s.inputs()).toEqual([])
      if (why === 'timeout') await vi.advanceTimersByTimeAsync(1)
      else if (why === 'cancel') s.viewer.write({ type: 'clipboard.cancel' })
      else hold.resume()
      await s.writing.promise
      expect(s.images).toEqual(ok ? [sample()] : [])
      expect(pasteKeys(s)).toHaveLength(ok ? 1 : 0)
      if (!sync) expect(s.inputs()).toEqual(pasteKeys(s))
      s.paste.resolve()
      await s.service['clipboardWork']
      await vi.waitFor(() => expect(s.held.last).toBe('caption'))
      expect(pasteKeys(s)).toHaveLength(why === 'success' ? 2 : 1)
      expect(s.inputs()).toEqual([...pasteKeys(s), ...(ok ? [key] : [])])
      if (!ok) {
        s.viewer.write(key)
        expect(await s.viewer.readUp(1000)).toBe(true)
        expect(s.inputs()).toEqual([...pasteKeys(s), key])
      }
      hold.resume()
      await hold.drain()
    },
  )

  function recordShortcuts(s: Awaited<ReturnType<typeof setup>>) {
    // Text uses node:timers/promises while the image uses a global timer.
    vi.useFakeTimers({ fakeNodeBuiltins: true })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const sent: [number, string | undefined][] = []
    const send = s.capture.sendControl.bind(s.capture)
    const start = Date.now()
    s.capture.sendControl = (message) => {
      if (message.type === 'input' && message.event.kind === 'key') {
        const { code } = message.event
        sent.push([Date.now() - start, code === 'KeyV' ? s.held.last : code])
      }
      return send(message)
    }
    s.paste.resolve()
    return sent
  }

  it.each([
    [0, 'paste'],
    [60, 'paste'],
    [199, 'paste'],
    [60, 'cancel'],
    [60, 'sync'],
  ] as const)('keeps the third text behind both captions at +%i ms (%s)', async (offset, mode) => {
    const s = await setup()
    const hold = await holdChunk(s)
    const sent = recordShortcuts(s)
    await s.client.pasteImage(new Blob([sample()]))
    await vi.advanceTimersByTimeAsync(400)
    await hold.stopped
    await s.client.paste('A', true)
    await s.client.paste('B', true)
    expect(await s.viewer.readUp(1000)).toBe(true)
    const cancel = mode === 'cancel'
    if (cancel) s.viewer.write({ type: 'clipboard.cancel' })
    else hold.resume()
    await vi.advanceTimersByTimeAsync(cancel ? 0 : 200)
    expect(sent.at(-1)).toEqual([cancel ? 400 : 600, 'A'])
    await vi.advanceTimersByTimeAsync(offset)
    if (mode === 'sync') {
      s.local.text = 'C'
      await s.client.offer()
    } else await s.client.paste('C', true)
    s.viewer.write(key)
    expect(await s.viewer.readUp(1000)).toBe(true)
    await vi.advanceTimersByTimeAsync(650)
    expect(sent.map(([, value]) => value)).toEqual([
      ...(cancel ? [] : ['image']),
      'A',
      'B',
      ...(mode === 'sync' ? [] : ['C']),
      'Enter',
    ])
    expect(s.held.last).toBe('C')
    hold.resume()
    await hold.drain()
  })

  it('keeps ordinary keys immediate and plain text pastes 200 ms apart', async () => {
    const s = await setup()
    const sent = recordShortcuts(s)
    s.viewer.write(key)
    expect(sent).toEqual([[0, 'Enter']])
    const reserve = vi.spyOn(s.service['clipboard']!, 'enqueue')
    s.viewer.write({ ...pasteText, text: 'A' })
    s.viewer.write({ ...pasteText, id: 2, text: 'B' })
    expect(reserve).toHaveBeenCalledTimes(2)
    s.viewer.write(key)
    await vi.advanceTimersByTimeAsync(400)
    expect(sent).toEqual([
      [0, 'Enter'],
      [0, 'A'],
      [200, 'B'],
      [400, 'Enter'],
    ])
  })

  it('serializes a slow host image with a subsequent text paste', async () => {
    const s = await setup()
    const started = Promise.withResolvers<void>(),
      end = Promise.withResolvers<void>()
    s.held.beforeImage = () => {
      started.resolve()
      return end.promise
    }
    await vi.waitFor(() => expect(s.client.connected).toBe(true))
    await s.client.pasteImage(new Blob([sample()]))
    await started.promise
    s.viewer.write(pasteText)
    s.paste.resolve()
    await s.viewer.readUp(1000)
    expect.soft(s.held.last).toBeUndefined()
    end.resolve()
    await s.service['clipboardWork']
    expect(s.images).toEqual([sample()])
    expect(s.held.last).toBe('paste')
    expect(pasteKeys(s)).toHaveLength(2)
  })
  function startCopyClock() {
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
  }

  it('samples only changed boards after a screenshot shortcut on a live image stream', async () => {
    const s = await setup()
    await vi.waitFor(() => expect(s.client.connected).toBe(true))
    expect(s.held.read).toHaveBeenCalledTimes(1)
    const before = s.held.sequence.mock.calls.length
    startCopyClock()
    s.viewer.write({ type: 'input', event: { kind: 'key', action: 'press', code: 'KeyS' } })
    await vi.advanceTimersByTimeAsync(180)
    expect(s.held.sequence).toHaveBeenCalledTimes(before)
    s.held.image = sample()
    s.viewer.write({
      type: 'input',
      event: { kind: 'key', action: 'press', code: 'KeyS', modifiers: ['shift', 'meta'] },
    })
    await vi.waitFor(() => expect(s.received).toHaveLength(1))
    s.viewer.write(key)
    await vi.advanceTimersByTimeAsync(360)
    expect(s.held.readImage).toHaveBeenCalledTimes(1)
  })
  it('skips its own reencoded image without reading its contents', async () => {
    const s = await setup()
    await vi.waitFor(() => expect(s.client.connected).toBe(true))
    s.held.reencode = true
    await s.client.pasteImage(new Blob([sample()]))
    await vi.waitFor(() => expect(pasteKeys(s)).toHaveLength(1))
    startCopyClock()
    s.viewer.write(down)
    s.viewer.write(up)
    await vi.advanceTimersByTimeAsync(450)
    expect(s.held.readImage).not.toHaveBeenCalled()
    expect(s.received).toHaveLength(0)
  })
  it('does not echo an already committed image if cancellation beats native completion', async () => {
    const s = await setup()
    await vi.waitFor(() => expect(s.client.connected).toBe(true))
    const finish = Promise.withResolvers<void>()
    s.held.afterImage = () => finish.promise
    await s.client.pasteImage(new Blob([sample()]))
    await vi.waitFor(() => expect(s.images).toHaveLength(1))
    s.viewer.write({ type: 'clipboard.cancel' })
    expect(await s.viewer.readUp(1000)).toBe(true)
    finish.resolve()
    await s.service['clipboard']!.enqueue(async () => {})
    startCopyClock()
    s.viewer.write(down)
    s.viewer.write(up)
    await vi.advanceTimersByTimeAsync(450)
    expect(s.received).toHaveLength(0)
    expect(pasteKeys(s)).toHaveLength(0)
  })
  it('keeps a new copy made after the system commit and before its reply', async () => {
    const s = await setup()
    await vi.waitFor(() => expect(s.client.connected).toBe(true))
    const finish = Promise.withResolvers<void>()
    s.held.afterImage = () => finish.promise
    await s.client.pasteImage(new Blob([sample()]))
    await vi.waitFor(() => expect(s.images).toHaveLength(1))
    const other = sample()
    other[39] = 77
    s.held.image = other
    finish.resolve()
    await s.service['clipboard']!.enqueue(async () => {})
    expect(pasteKeys(s)).toHaveLength(0)
    s.viewer.write(key)
    await vi.waitFor(() => expect(s.received).toEqual([other]))
  })
  it('keeps control writes free while waiting for the post-write change number', async () => {
    const s = await setup()
    await vi.waitFor(() => expect(s.client.connected).toBe(true))
    const waiting = Promise.withResolvers<void>(),
      gate = Promise.withResolvers<number>()
    s.held.afterImage = async () => {
      s.held.sequence.mockImplementationOnce(() => {
        waiting.resolve()
        return gate.promise
      })
    }
    await s.client.pasteImage(new Blob([sample()]))
    await waiting.promise
    try {
      s.viewer.write(key)
      s.viewer.write(down)
      s.viewer.write({ type: 'input.releaseAll' })
      expect(await s.viewer.readUp(1000)).toBe(true)
      await vi.waitFor(() => expect(s.inputs()).toContainEqual(down))
      expect(s.inputs()).not.toContainEqual(key)
    } finally {
      gate.resolve(2)
    }
    await s.service['clipboard']!.enqueue(async () => {})
    expect(pasteKeys(s)).toHaveLength(0)
  })
  it('preserves a host copy between request and last chunk', async () => {
    const s = await setup()
    const hold = await holdChunk(s)
    await s.client.pasteImage(new Blob([sample()]))
    await hold.stopped
    const local = sample()
    s.held.image = local
    hold.resume()
    await hold.drain()
    await s.service['clipboard']!.enqueue(async () => {})
    expect(s.held.image).toBe(local)
    expect(s.images).toHaveLength(0)
    expect(pasteKeys(s)).toHaveLength(0)
  })
  it('does not swallow a screenshot copied 75 ms after a paste', async () => {
    const s = await setup()
    await vi.waitFor(() => expect(s.client.connected).toBe(true))
    await s.client.pasteImage(new Blob([sample()]))
    await vi.waitFor(() => expect(pasteKeys(s)).toHaveLength(1))
    startCopyClock()
    await vi.advanceTimersByTimeAsync(75)
    s.held.image = sample()
    s.held.image[40] = 42
    s.viewer.write({ type: 'input', event: { kind: 'key', action: 'press', code: 'PrintScreen' } })
    await vi.waitFor(() => expect(s.received).toEqual([s.held.image]), { timeout: 1750 })
  })
  it('keeps a host image in flight during text sync on refocus', async () => {
    const s = await setup()
    const hold = await holdChunk(s, 3, s.clip.host)
    s.client.windowFocus(false)
    await Promise.resolve()
    s.local.text = 'copied while away'
    s.local.stamp++
    const image = new Uint8Array(19_010)
    image.set(sample())
    s.held.image = image
    s.viewer.write({ type: 'input', event: { kind: 'key', action: 'press', code: 'PrintScreen' } })
    await hold.stopped
    s.client.windowFocus(true)
    s.paste.resolve()
    await s.client.offer()
    await vi.waitFor(() => expect(s.held.last).toBe(s.local.text))
    hold.resume()
    await vi.waitFor(() => expect(s.notices.at(-1)?.kind).toBe('imageBlocked'))
    expect(s.received).toHaveLength(0)
    const notice = s.notices.at(-1)
    if (notice?.kind === 'imageBlocked') await notice.retry()
    expect(s.received).toEqual([image])
  })

  it('offers a copied image again after the clipboard held text', async () => {
    const s = await setup()
    await vi.waitFor(() => expect(s.client.connected).toBe(true))
    const copy = () =>
      s.viewer.write({
        type: 'input',
        event: { kind: 'key', action: 'press', code: 'PrintScreen' },
      })
    s.held.image = sample()
    copy()
    await vi.waitFor(() => expect(s.received).toHaveLength(1))
    s.paste.resolve()
    s.viewer.write(pasteText)
    await vi.waitFor(() => expect(s.held.last).toBe('paste'))
    s.held.image = sample()
    copy()
    await vi.waitFor(() => expect(s.received).toEqual([sample(), sample()]))
  })
  it('never pastes into a target selected while the offer was queued', async () => {
    const { viewer, client, capture, images, clip, notices } = await setup()
    await vi.waitFor(() => expect(client.connected).toBe(true))
    const resume = Promise.withResolvers<void>(),
      sending = Promise.withResolvers<void>()
    const send = clip.viewer.write.bind(clip.viewer)
    clip.viewer.write = async (bytes) => {
      if (bytes[1] === 1) {
        sending.resolve()
        await resume.promise
      }
      await send(bytes)
    }
    await client.pasteImage(new Blob([sample()]))
    await sending.promise
    viewer.write(down)
    expect(await viewer.readUp(1000)).toBe(true)
    resume.resolve()
    await vi.waitFor(() => expect(images).toHaveLength(1))
    expect(notices).toContainEqual({ kind: 'stored' })
    expect(capture.sentControls).not.toContainEqual(
      expect.objectContaining({ type: 'input', event: expect.objectContaining({ code: 'KeyV' }) }),
    )
  })
  it('shares new host screenshots once and does not echo the last paste', async () => {
    const { viewer, client, received, images, held } = await setup()
    held.reencode = true
    await vi.waitFor(() => expect(client.connected).toBe(true))
    await client.pasteImage(new Blob([sample()]))
    await vi.waitFor(() => expect(images.length).toBe(1))
    startCopyClock()
    viewer.write({
      type: 'input',
      event: { kind: 'key', action: 'press', code: 'KeyC', modifiers: ['ctrl'] },
    })
    await vi.advanceTimersByTimeAsync(360)
    expect(received).toHaveLength(0)
    held.image = sample()
    held.image[40] = 42
    viewer.write({ type: 'input', event: { kind: 'key', action: 'press', code: 'PrintScreen' } })
    await vi.waitFor(() => expect(received).toEqual([held.image]))
  })
  it.each(['key', 'mouse', 'lock', 'switch', 'takeover', 'cancel'] as const)(
    'handles %s during transfer without a stray paste',
    async (why) => {
      const s = await setup()
      const { viewer, client, capture, images, notices, service } = s
      const hold = await holdChunk(s)
      await client.pasteImage(new Blob([sample()]))
      await hold.stopped
      expect(client.pending).toBeNull()
      if (why === 'key') viewer.write(key)
      if (why === 'mouse') viewer.write(down)
      if (why === 'lock') service.onScreenLockChanged(true)
      if (why === 'switch') viewer.close()
      if (why === 'takeover') {
        const other = createMemoryPortPair()
        service.connectDataLanePort(
          { deviceId: 'other', deviceName: 'Other', via: 'p2p', role: 'owner' },
          'rd/control',
          { viewerId: 'rd_other', mode: 'control', takeOver: true },
          other.host,
        )
        await vi.waitFor(() =>
          expect(service.getStatus().activeController?.viewerId).toBe('rd_other'),
        )
      }
      if (why === 'cancel') {
        await vi.waitFor(() => expect(notices.at(-1)?.kind).toBe('progress'))
        const n = notices.at(-1)
        if (n?.kind === 'progress') n.cancel()
      }
      hold.resume()
      await hold.drain()
      if (why === 'key') {
        await vi.waitFor(() => expect(s.inputs()).toContainEqual(key))
        expect(s.inputs()).toEqual([
          expect.objectContaining({ event: expect.objectContaining({ code: 'KeyV' }) }),
          key,
        ])
        expect(images).toEqual([sample()])
        return
      }
      if (why === 'mouse') {
        await vi.waitFor(() => expect(notices).toContainEqual({ kind: 'stored' }))
        expect(images).toEqual([sample()])
      } else {
        await service['clipboard']?.enqueue(async () => {})
        expect(images).toHaveLength(0)
      }
      expect(capture.sentControls).not.toContainEqual(
        expect.objectContaining({
          type: 'input',
          event: expect.objectContaining({ code: 'KeyV' }),
        }),
      )
    },
  )
  it('measures added mouse queue time during a throttled 10 MiB paste', async () => {
    const { viewer, client, clip, control, video, capture, images, held, service } = await setup()
    await vi.waitFor(() => expect(client.connected).toBe(true))
    // Incompressible pixels, prepared outside the measured interval.
    const pixels = new Uint32Array(2048 * 1664)
    let n = 17
    for (let i = 0; i < pixels.length; i++) {
      n ^= n << 13
      n ^= n >>> 17
      n ^= n << 5
      pixels[i] = n | 0xff000000
    }
    const bytes = new Uint8Array(encodeBgraToPng(new Uint8Array(pixels.buffer), 2048, 1664))
    expect(bytes.length).toBeGreaterThanOrEqual(10 * 1024 * 1024)
    // Drive the simulated link independently of OS timer granularity. Check both
    // the link's clock and elapsed wall time so a blocking handler still fails.
    const wallNow = performance.now.bind(performance)
    const realTime = env.YUYU_RD_REAL_MACHINE === '1'
    if (!realTime) startCopyClock()
    const until = async (ready: () => boolean, timeout = 10_000) => {
      if (realTime) return vi.waitFor(() => expect(ready()).toBe(true), { timeout })
      for (let ms = 0; ms < timeout && !ready(); ms += 10) await vi.advanceTimersByTimeAsync(10)
      expect(ready()).toBe(true)
    }
    type Sample = {
      due: number
      sent: number
      queued: number
      handled: number
      active: boolean
      wallSent: number
      wallHandled: number
    }
    const samples: Sample[] = []
    const expected = new Map<number, Sample>()
    const decoder = new RemoteDesktopControlDecoder()
    let tail = Promise.resolve()
    let frames = 0
    let active = false
    let fragments = 0
    let queued = 0
    let highWater = 0
    for (const lane of [control.viewer, clip.viewer, video.host]) {
      const write = lane.write.bind(lane)
      lane.write = (data) => {
        if (lane === control.viewer) {
          const at = performance.now()
          const batch = decoder.push(data)
          if (batch.ok)
            for (const msg of batch.messages as RemoteDesktopViewerToHostControl[]) {
              if (msg.type === 'input' && msg.event.kind === 'mouseMove')
                expected.get(msg.event.x)!.queued = at
            }
        }
        const content = lane === clip.viewer && data[1] === 3
        if (content) highWater = Math.max(highWater, ++queued)
        return (tail = tail.then(async () => {
          // real-time: the hardware run measures actual lane write latency.
          await new Promise((resolve) => setTimeout(resolve, 1))
          if (lane === video.host) frames++
          if (content) {
            queued--
            fragments++
          }
          await write(data)
        }))
      }
    }
    const send = capture.sendControl.bind(capture)
    capture.sendControl = (message) => {
      if (message.type === 'input' && message.event.kind === 'mouseMove') {
        const sample = expected.get(message.event.x)!
        sample.handled = performance.now()
        sample.wallHandled = wallNow()
        samples.push(sample)
        expected.delete(message.event.x)
      }
      return send(message)
    }
    let seq = 0
    let due = performance.now() + 30
    const move = () => {
      const x = ++seq / 1000
      expected.set(x, {
        due,
        sent: performance.now(),
        queued: 0,
        handled: 0,
        active,
        wallSent: wallNow(),
        wallHandled: 0,
      })
      viewer.write({ type: 'input', event: { kind: 'mouseMove', x, y: 0.25 } })
      capture.emitVideo(
        encodeRemoteDesktopVideoFrame({
          kind: 'key',
          seq,
          displayIndex: 0,
          width: 640,
          height: 480,
          timestampUs: seq * 30000,
          cursorIncluded: false,
          hardwareEncoded: true,
          payload: new Uint8Array(4096),
        }),
      )
      due = performance.now() + 30
    }
    // The mouse runs independently, including while the last chunk is being committed.
    // real-time: hold the native commit across independent mouse samples.
    held.beforeImage = () => new Promise<void>((resolve) => setTimeout(resolve, 70))
    const timer = setInterval(move, 30)
    try {
      await until(() => samples.length >= 24)
      active = true
      await client.pasteImage(new Blob([bytes]))
      await until(() => images[0]?.length === bytes.length, 18_000)
      // Keep the clock and mouse running through the host's post-paste delay.
      let drained = false
      const finished = service['clipboard']!.enqueue(async () => {
        drained = true
      })
      if (!realTime) await until(() => drained)
      await finished
    } finally {
      clearInterval(timer)
    }
    await until(() => expected.size === 0)
    expect(frames).toBeGreaterThan(5)
    expect(highWater).toBe(1)
    expect(fragments).toBeGreaterThan(1000)
    const loaded = samples.filter((s) => s.active)
    expect(loaded.length).toBeGreaterThan(24)
    for (const sample of samples) {
      expect(sample.queued).toBeGreaterThanOrEqual(sample.sent)
      expect(sample.handled).toBeGreaterThanOrEqual(sample.queued)
      expect(sample.handled - sample.sent).toBeLessThanOrEqual(50)
      expect(sample.wallHandled - sample.wallSent).toBeLessThanOrEqual(50)
    }
    if (realTime) expect(Math.max(...loaded.map((s) => s.handled - s.due))).toBeLessThan(50)
  }, 20000)
  it('accepts a replacement clipboard stream before the old close arrives', async () => {
    const s = await setup()
    await vi.waitFor(() => expect(s.client.connected).toBe(true))
    const port = createMemoryPortPair()
    const messages: unknown[] = []
    port.client.onMessage((message) => messages.push(message))
    const meta = { viewerId: s.viewer.id, v: 1 }
    s.service.connectDataLanePort(s.caller, 'rd/clip', meta, port.host)
    await vi.waitFor(() => expect(messages).not.toHaveLength(0))
    expect(messages[0]).toMatchObject({ type: 'lane.ack', ok: true })
    await s.clip.viewer.cancel()
    s.held.image = sample()
    s.viewer.write({ type: 'input', event: { kind: 'key', action: 'press', code: 'PrintScreen' } })
    await vi.waitFor(() => expect(messages[1]).toMatchObject({ type: 'lane.data' }))
    port.client.close()
  })

  it('pastes a viewer image over a separate stream, leaving control alive if it closes', async () => {
    const { viewer, client, images, capture, clip } = await setup()
    await vi.waitFor(() => expect(client.connected).toBe(true))
    const png = sample()
    await client.pasteImage(new Blob([png]))
    await vi.waitFor(() => expect(images).toEqual([png]))
    expect(capture.sentControls).toContainEqual({
      type: 'input',
      event: { kind: 'key', code: 'KeyV', action: 'press', modifiers: ['ctrl'] },
    })
    await clip.host.cancel()
    viewer.write(key)
    await vi.waitFor(() => expect(capture.sentControls).toContainEqual(key))
  })

  function multiplex(
    router: DataLaneRouter,
    device: PairedDevice,
    acceptVia: 'p2p' | 'own-relay',
  ): ViewerLane['openStream'] {
    const laneId = Symbol()
    const transport = (peer: () => StreamMux): StreamMuxTransport => ({
      sendJson: async (message) => {
        peer().handleJson(message)
      },
      sendBytes: async (id, bytes, start) => {
        if (!start || start()) peer().handleBytes(id, bytes)
      },
    })
    const client: StreamMux = new StreamMux({ role: 'initiator', transport: transport(() => host) })
    const host: StreamMux = new StreamMux({
      role: 'responder',
      transport: transport(() => client),
      onIncoming: (request) =>
        router.dispatch({
          ...request,
          device,
          laneId,
          via: acceptVia === 'p2p' ? 'direct' : 'relay',
          acceptVia,
        }),
    })
    onTestFinished(() => {
      client.close()
      host.close()
    })
    return (target, meta, options) =>
      client.openStream(target, { ...options, ...(meta && { meta }) })
  }

  async function setup(
    mode: 'control' | 'view' = 'control',
    rpc = false,
    platform: NodeJS.Platform = 'win32',
    allowViewer = true,
    allowHost = true,
    files?: { shelf: FileShelf; call: PageFileCall; mux?: 'p2p' | 'own-relay' },
  ) {
    const bridge = new MockPluginBridge()
    bridge.state.version = '1.2.0' // Supports input.releaseAll.
    bridge.state.capabilities = ['video.rate', 'cursor.image']
    if (files?.mux) bridge.state.capabilities.push('audio.capture')
    const images: Uint8Array[] = []
    const received: Uint8Array[] = []
    const notices: (ClipboardNotice | null)[] = []
    let image: Uint8Array | null = null
    let stamp = 1
    const held: {
      image: Uint8Array | null
      readImage: ReturnType<typeof vi.fn<() => Promise<Uint8Array | null>>>
      sequence: ReturnType<typeof vi.fn<() => Promise<number>>>
      read: ReturnType<typeof vi.fn<() => Promise<{ kind: 'none' }>>>

      afterImage?: () => Promise<void>
      beforeImage?: () => Promise<void>
      last?: string
      reencode?: boolean
    } = {
      get image() {
        return image
      },
      set image(value) {
        stamp++
        image = value
      },
      sequence: vi.fn(async () => stamp),
      readImage: vi.fn(async () => image),
      read: vi.fn(async () => ({ kind: 'none' as const })),
    }
    const paste = Promise.withResolvers<void>()
    const writing = Promise.withResolvers<void>()
    const wakeDisplay = vi.fn(async () => true)
    const service = new RemoteDesktopHostService({
      supported: true,
      platform,
      wakeDisplay,
      wakeRetryDelaysMs: [0],
      program: '/mock/bin',
      bridge,
      getSettings: () => ({
        ...DEFAULT_REMOTE_DESKTOP_SETTINGS,
        enabled: true,
        shareClipboard: allowHost,
        autoLockOnDisconnect: false,
      }),
      clipboard: {
        ...(files ? { shelf: files.shelf } : {}),
        read: held.read,
        sequence: held.sequence,
        readImage: held.readImage,
        writeImage: async (bytes, _signal, _stamp, committed) => {
          if (held.beforeImage) await held.beforeImage()
          held.last = 'image'
          held.image = bytes.slice()
          if (held.reencode) held.image[39] = 201
          images.push(bytes)
          committed?.()
          if (held.afterImage) await held.afterImage()
        },
        write: async (text) => {
          writing.resolve()
          await paste.promise
          held.last = text
          held.image = null
        },
      },
    })
    const caller = {
      deviceId: 'paired',
      deviceName: 'Viewer',
      via: files?.mux === 'own-relay' ? 'relay' : 'p2p',
      role: 'owner',
    } as const
    const params = { mode, clipboard: allowViewer, cursorImages: true }
    let id = 'rd_copies'
    if (rpc) {
      const port = createMemoryPortPair()
      service.connectRemotePort(caller, port.host)
      const result = await port.rpc('remoteDesktop.open', params)
      id = (result as { viewerId: string }).viewerId
    }
    const { timer, advance } = clock()
    const connection = { peers: path(timer).peers, stun: [] }
    const router = new DataLaneRouter()
    let copies = 0
    const off = bridgeRemoteDesktopDataLane(
      router,
      async ({ channel, meta }) => {
        const { client, host } = createMemoryPortPair()
        return {
          ...client,
          onMessage(listener) {
            client.onMessage(listener)
            service.connectDataLanePort(caller, channel, meta, host)
          },
          send(message) {
            if (channel === 'rd/video' && message.type === 'lane.side') copies++
            client.send(message)
          },
        }
      },
      () => {},
      undefined,
      () => connection,
    )
    const control = signals()
    const video = signals()
    const clip = signals()
    let media = signals()
    const device = { id: caller.deviceId, name: caller.deviceName, kind: 'desktop' } as PairedDevice
    const lane: ViewerLane = {
      routeKind: files?.mux ?? 'p2p',
      closed: false,
      welcome: { features: ['remote-desktop-media'] },
      answers: async () => true,
      async openStream(target, meta) {
        if (target.kind !== 'plugin') throw new Error('Unexpected target')
        const pair =
          target.channel === MEDIA_CHANNEL
            ? media
            : target.channel === 'rd/control'
              ? control
              : target.channel === 'rd/clip'
                ? clip
                : video
        await router.dispatch({
          streamId: 1,
          initWindow: 262_144,
          device,
          via: 'direct',
          acceptVia: 'p2p',
          target,
          meta,
          accept: () => pair.host as unknown as MuxStream,
          reject: (error) => {
            throw new Error(error?.message)
          },
        })
        return pair.viewer as unknown as MuxStream
      },
    }
    if (files?.mux) lane.openStream = multiplex(router, device, files.mux)
    const shown: RemoteDesktopHostToViewerControl[] = []
    const local = { text: '', stamp: 1 }
    const client = new ViewerClipboard({
      hostId: 'host',
      fileAction: (message) => viewer.write(message),
      own: {
        files: files?.call,
        sequence: async () => local.stamp,
        read: async () => (local.text ? { kind: 'text', text: local.text } : { kind: 'none' }),
        write: async () => {},
        writeImage: async (bytes) => {
          received.push(bytes)
        },
      },
      aim: (id) => viewer.write({ type: 'clipboard.target', id }),
      send: (part) => viewer.write(part),
      type() {},
      say(m) {
        notices.push(m)
      },
    })
    const viewer: HostViewer = new HostViewer(
      id,
      lane,
      {
        clip: (event) => client.lane(event, (id, data) => viewer.clip.write(id, data)),
        control: (m) => {
          shown.push(m)
          if (m.type === 'clipboard.files') client.fileStatus(m)
          if (m.type === 'clipboard.image') client.imageStatus(m.status, m.id)
        },
        warn: (message) => {
          throw new Error(message)
        },
        packet() {},
        closed() {},
      },
      connection,
    )
    onTestFinished(async () => {
      paste.resolve()
      viewer.close()
      off()
      await service.dispose()
    })

    let stalled = true
    const pending: (() => void)[] = []
    const outbound: Uint8Array[] = []
    const inbound: Uint8Array[] = []
    function write(to: typeof control.host, log: Uint8Array[], data: Uint8Array) {
      log.push(data)
      if (!stalled) {
        to.push(data)
        return Promise.resolve()
      }
      return new Promise<void>((resolve) =>
        pending.push(() => {
          to.push(data)
          resolve()
        }),
      )
    }
    control.viewer.write = (data) => write(control.host, outbound, data)
    control.host.write = (data) => write(control.viewer, inbound, data)
    function resume() {
      stalled = false
      for (const deliver of pending.splice(0)) deliver()
    }
    await viewer.openControl(params, viewer.signal)
    await viewer.openVideo(viewer.signal)
    resume()
    const capture = bridge.viewerHandles.get(id)!
    inbound.length = 0
    if (!files?.mux) shown.length = 0

    async function connect() {
      const network = path(timer)
      network.link.loss = 0
      connection.peers = network.peers
      media = signals()
      const from = capture.sentControls.length
      const back = viewer.openMedia(() => {})
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(network.tracks).toHaveLength(2)
      advance(115)
      expect(capture.sentControls.slice(from)).toContainEqual(
        expect.objectContaining({ type: 'video.rate', bitrateBps: expect.any(Number) }),
      )
      return async () => {
        await media.host.cancel()
        expect(await back).toBe('closed')
      }
    }
    return {
      viewer,
      service,
      bridge,
      capture,
      images,
      held,
      local,
      caller,
      received,
      notices,
      client,
      clip,
      control,
      video,
      connect,
      inbound,
      outbound,
      shown,
      resume,
      paste,
      writing,
      wakeDisplay,
      stall: () => {
        stalled = true
      },
      deliver: () => advance(115),
      copies: () => copies,
      inputs: () => capture.sentControls.filter((m) => m.type === 'input'),
    }
  }

  it('keeps both control directions byte-identical until the first media open', async () => {
    const s = await setup()
    const messages = [
      { type: 'input', event: { kind: 'mouseMove', x: 0.3, y: 0.7 } },
      down,
      up,
      key,
      { type: 'input', event: { kind: 'wheel', deltaX: 1, deltaY: 2 } },
      { type: 'input', event: { kind: 'text', text: 'abc' } },
      { type: 'input.releaseAll' },
      { type: 'video.ack', seq: 12 },
    ] as const
    for (const m of messages) s.viewer.write(m)
    s.capture.emitControl(cursor)
    expect(s.outbound).toEqual(messages.map((m) => encode(m)))
    expect(s.inbound).toEqual([encode(cursor)])
    expect(s.shown).toEqual([cursor])
    await s.connect()
    s.viewer.write(key)
    expect(s.outbound.at(-1)).toEqual(encode({ ...key, n: 1 }))
  })

  it('delivers a stalled click once, including after the reliable writes catch up', async () => {
    const s = await setup()
    await s.connect()
    s.viewer.write({ type: 'input.releaseAll' })
    s.stall()
    s.viewer.write(down)
    s.viewer.write(up)
    s.deliver()
    expect(s.inputs()).toEqual([down, up])
    s.resume()
    expect(s.inputs()).toEqual([down, up])
  })

  it('rejects copies in view mode and in flight when another viewer takes over', async () => {
    const s = await setup('view')
    await s.connect()
    s.viewer.write({ type: 'input.releaseAll' })
    s.stall()
    s.viewer.write(key)
    s.deliver()
    expect(s.copies()).toBeGreaterThan(0)
    expect(s.inputs()).toEqual([])
    s.resume()
    s.viewer.write({ type: 'session.takeOver' })
    expect(s.shown.at(-1)).toMatchObject({ type: 'mode.changed', mode: 'control' })
    s.stall()
    s.viewer.write(down)
    const before = s.copies()
    const other = createMemoryPortPair()
    s.service.connectLocalPort(other.host)
    await other.rpc('remoteDesktop.open', { mode: 'control', takeOver: true })
    s.deliver()
    expect(s.copies()).toBeGreaterThan(before)
    s.resume()
    expect(s.inputs()).toEqual([])
  })

  it.each(['read-only', 'disconnect', 'takeover', 'releaseAll'])(
    'rechecks queued Enter at the plugin write after %s but always sends key up',
    async (action) => {
      const s = await setup('view')
      await s.connect()
      const other = createMemoryPortPair()
      s.service.connectLocalPort(other.host)
      const { viewerId } = (await other.rpc('remoteDesktop.open', { mode: 'control' })) as {
        viewerId: string
      }
      const held = Promise.withResolvers<void>()
      const write = vi
        .spyOn(s.bridge.viewerHandles.get(viewerId)!, 'sendControl')
        .mockReturnValueOnce(held.promise)
      const press = { ...key, event: { ...key.event, action: 'down' } } as const
      const release = { ...key, event: { ...key.event, action: 'up' } } as const
      let done: Promise<unknown> | undefined
      try {
        s.viewer.write({ type: 'session.takeOver' })
        expect(write).toHaveBeenCalledWith({ type: 'session.setMode', mode: 'view' })
        const copied = action === 'read-only' || action === 'disconnect'
        if (copied) s.stall()
        s.viewer.write(press)
        s.viewer.write(release)
        if (copied) {
          s.deliver()
          expect(s.copies()).toBeGreaterThan(0)
        }
        expect(s.inputs()).toEqual([])
        if (action === 'read-only') done = s.service.demoteActiveControllerToReadOnly()
        else if (action === 'disconnect') done = s.service.disconnectByOwner()
        else if (action === 'takeover') done = other.rpc('remoteDesktop.takeOver', { viewerId })
        else s.viewer.write({ type: 'input.releaseAll' })
      } finally {
        held.resolve()
      }
      await done
      await vi.waitFor(() => expect(s.inputs()).toContainEqual(release))
      expect(s.inputs()).toEqual(action === 'releaseAll' ? [press, release] : [release])
    },
  )

  it('keeps a copied Enter behind an unfinished clipboard paste', async () => {
    const s = await setup()
    await s.connect()
    s.viewer.write(pasteText)
    await s.writing.promise
    s.stall()
    s.viewer.write(key)
    s.deliver()
    expect(s.inputs()).toEqual([])
    s.paste.resolve()
    await vi.waitFor(() =>
      expect(s.inputs()).toEqual([
        {
          type: 'input',
          event: { kind: 'key', code: 'KeyV', action: 'press', modifiers: ['ctrl'] },
        },
        key,
      ]),
    )
    s.resume()
    expect(s.inputs()).toHaveLength(2)
  })

  it.each(['reliable', 'copied'])(
    'keeps a %s key and releaseAll in order behind an unfinished paste',
    async (route) => {
      const s = await setup()
      if (route === 'copied') await s.connect()
      s.viewer.write(pasteText)
      await s.writing.promise
      const from = s.capture.sentControls.length
      const writes = () => s.capture.sentControls.slice(from).filter((m) => m.type !== 'video.rate')
      if (route === 'copied') s.stall()
      s.viewer.write(pressA)
      if (route === 'copied') {
        s.deliver()
        expect(s.copies()).toBeGreaterThan(0)
        s.resume()
      }
      s.viewer.write({ type: 'input.releaseAll' })
      expect(await s.viewer.readUp(1000)).toBe(true)
      expect(writes()).toEqual([])
      s.paste.resolve()
      await vi.waitFor(() =>
        expect(writes()).toEqual([
          {
            type: 'input',
            event: { kind: 'key', code: 'KeyV', action: 'press', modifiers: ['ctrl'] },
          },
          pressA,
          { type: 'input.releaseAll' },
        ]),
      )
    },
  )

  it('retires the paste and queued input when the active display disappears from status', async () => {
    const s = await setup()
    s.capture.emitControl({
      type: 'displays.changed',
      displays: TEST_DISPLAYS,
      activeDisplayIndex: 1,
    })
    s.viewer.write(pressA)
    s.viewer.write(pasteText)
    await s.writing.promise
    s.viewer.write(down)
    s.viewer.write(key)
    expect(await s.viewer.readUp(1000)).toBe(true)
    const from = s.capture.sentControls.length
    s.bridge.events.emit('state', { ...s.bridge.state, displays: [] })
    expect(s.capture.sentControls.slice(from)).not.toContainEqual({ type: 'input.releaseAll' })
    s.bridge.events.emit('state', { ...s.bridge.state, displays: [TEST_DISPLAYS[0]!] })
    expect(await s.viewer.readUp(1000)).toBe(true)
    const released = s.capture.sentControls.slice(from)
    s.paste.resolve()
    await s.service['clipboardWork']
    expect(await s.viewer.readUp(1000)).toBe(true)
    expect.soft(s.inputs()).toEqual([pressA])
    expect(released).toContainEqual({ type: 'input.releaseAll' })
  })

  it.each(['select', 'replace', 'status', 'restore control'])(
    'drops input queued behind a paste on display %s',
    async (change) => {
      const s = await setup()
      s.viewer.write(pressA)
      s.viewer.write(pasteText)
      await s.writing.promise
      s.viewer.write(down)
      s.viewer.write(key)
      s.viewer.write({ type: 'input.releaseAll' })
      expect(await s.viewer.readUp(1000)).toBe(true)
      if (change === 'select') s.viewer.write({ type: 'session.selectDisplay', displayIndex: 1 })
      else if (change === 'replace')
        s.capture.emitControl({
          type: 'displays.changed',
          displays: [{ ...TEST_DISPLAYS[0]!, id: 99 }],
          activeDisplayIndex: 0,
        })
      else if (change === 'status')
        s.bridge.events.emit('state', {
          ...s.bridge.state,
          displays: [{ ...TEST_DISPLAYS[0]!, id: 99 }],
        })
      else {
        s.viewer.write({ type: 'session.setMode', mode: 'view' })
        s.viewer.write({ type: 'session.takeOver' })
      }
      expect(await s.viewer.readUp(1000)).toBe(true)
      const released = s.capture.sentControls.some((m) => m.type === 'input.releaseAll')
      const fresh = { type: 'input', event: { kind: 'text', text: 'new' } } as const
      s.viewer.write(fresh)
      expect(await s.viewer.readUp(1000)).toBe(true)
      const before = s.inputs()
      s.paste.resolve()
      await s.service['clipboardWork']
      expect(s.inputs()).toEqual([pressA, fresh])
      expect(before).toContainEqual(fresh)
      if (change !== 'restore control') expect(released).toBe(true)
    },
  )

  it('applies display, pause and mode changes during an unfinished paste', async () => {
    const s = await setup()
    s.viewer.write(pasteText)
    await s.writing.promise
    const from = s.capture.sentControls.length
    const changes = [
      { type: 'session.selectDisplay', displayIndex: 1 },
      { type: 'video.pause', paused: true },
      { type: 'session.setMode', mode: 'view' },
    ] as const
    for (const message of changes) s.viewer.write(message)
    expect(await s.viewer.readUp(1000)).toBe(true)
    expect(s.capture.sentControls.slice(from)).toEqual([{ type: 'input.releaseAll' }, ...changes])
  })

  it('honors the owner setting read-only after a second viewer takes over during a paste', async () => {
    const s = await setup()
    const { client, host } = createMemoryPortPair()
    const viewerId = 'rd_other'
    const ready = Promise.withResolvers<void>()
    client.onMessage((raw) => {
      const msg = raw as RemoteDesktopLanePortMessage
      if (msg.type === 'lane.ack') {
        if (msg.ok) ready.resolve()
        else ready.reject(new Error(msg.error.message))
      }
    })
    s.service.connectDataLanePort(
      { deviceId: 'other', deviceName: 'Other', via: 'p2p', role: 'owner' },
      'rd/control',
      { viewerId, mode: 'view' },
      host,
    )
    await ready.promise
    s.viewer.write(pasteText)
    await s.writing.promise
    client.send({ type: 'lane.data', data: encode({ type: 'session.takeOver' }) })
    const controller = s.service.getStatus().activeController
    await s.service.demoteActiveControllerToReadOnly()
    s.paste.resolve()
    await s.service['clipboardWork']
    client.send({ type: 'lane.data', data: encode(key) })
    const other = s.bridge.viewerHandles.get(viewerId)!
    expect.soft(s.service.getStatus().activeController).toBeNull()
    expect.soft(other.sentControls).not.toContainEqual(key)
    expect(controller?.viewerId).toBe(viewerId)
  })

  it('never probes or wakes a disconnected Mac when an unfinished paste ends', async () => {
    const s = await setup('control', false, 'darwin')
    s.viewer.write(pasteText)
    await s.writing.promise
    s.viewer.write({ type: 'video.pause', paused: true })
    s.viewer.write({ type: 'video.pause', paused: false })
    await s.service.disconnectByOwner()
    const probe = vi
      .spyOn(s.bridge, 'probe')
      .mockResolvedValueOnce({ ...s.bridge.state, displays: [] })
    s.paste.resolve()
    await s.service['clipboardWork']
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect.soft(probe).not.toHaveBeenCalled()
    expect(s.wakeDisplay).not.toHaveBeenCalled()
  })

  it('writes A, paste and Enter in order while waiting for the Mac display to wake', async () => {
    const s = await setup('control', false, 'darwin')
    const wake = Promise.withResolvers<boolean>()
    vi.spyOn(s.bridge, 'probe').mockResolvedValueOnce({ ...s.bridge.state, displays: [] })
    s.wakeDisplay.mockReturnValueOnce(wake.promise)
    try {
      s.viewer.write({ type: 'video.pause', paused: true })
      s.viewer.write({ type: 'video.pause', paused: false })
      await vi.waitFor(() => expect(s.wakeDisplay).toHaveBeenCalledOnce())
      s.viewer.write(pressA)
      s.viewer.write(pasteText)
      s.viewer.write(key)
      await s.writing.promise
      s.paste.resolve()
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect.soft(s.inputs()).toEqual([])
    } finally {
      wake.resolve(true)
    }
    await vi.waitFor(() => expect(s.inputs()).toHaveLength(3))
    expect(s.inputs()).toEqual([
      pressA,
      { type: 'input', event: { kind: 'key', code: 'KeyV', action: 'press', modifiers: ['meta'] } },
      key,
    ])
  })

  it('ignores late copies after control ends while the RPC viewer and video survive', async () => {
    const s = await setup('control', true)
    await s.connect()
    s.viewer.write({ type: 'input.releaseAll' })
    s.stall()
    s.viewer.write(key)
    s.control.host.finish()
    s.deliver()
    expect(s.copies()).toBeGreaterThan(0)
    expect(s.capture.closeCalls).toBe(0)
    expect(s.inputs()).toEqual([])
  })

  it('keeps input order and the latest cursor across media fallback and reopening', async () => {
    const s = await setup()
    const back = await s.connect()
    s.viewer.write({ type: 'input.releaseAll' })
    s.stall()
    s.viewer.write(down)
    s.capture.emitControl(cursor)
    s.deliver()
    expect(s.inputs()).toEqual([down])
    expect(s.shown).toEqual([cursor])
    await back()
    s.viewer.write(key)
    s.capture.emitControl({ ...cursor, x: 0.5 })
    await s.connect()
    s.viewer.write(up)
    const latest = { ...cursor, x: 0.9 }
    s.capture.emitControl(latest)
    s.deliver()
    expect(s.inputs()).toEqual([down])
    expect(s.shown).toEqual([cursor, latest])
    s.resume()
    expect(s.inputs()).toEqual([down, key, up])
    expect(s.shown).toEqual([cursor, latest])
  })

  it('shows cursor copies immediately but waits for the reliable image before using it', async () => {
    const s = await setup()
    await s.connect()
    s.stall()
    s.capture.emitControl(cursor)
    s.deliver()
    expect(s.shown).toEqual([cursor])
    const image = {
      type: 'cursor.image' as const,
      id: '0123456789abcdef',
      width: 4,
      height: 4,
      hotX: 1,
      hotY: 2,
      png: 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAADUlEQVR4nGNgGAUgAAABCAABgukLHQAAAABJRU5ErkJggg==',
    }
    const custom = { ...cursor, x: 0.4, shape: 'ibeam' as const, image: image.id }
    s.capture.emitControl(image)
    s.capture.emitControl(custom)
    s.deliver()
    expect(s.shown).toEqual([cursor])
    s.resume()
    expect(s.shown).toEqual([cursor, image, custom])
    s.stall()
    const next = { ...custom, x: 0.8 }
    s.capture.emitControl(next)
    s.deliver()
    expect(s.shown).toEqual([cursor, image, custom, next])
    s.resume()
    expect(s.shown).toHaveLength(4)
  })
})

describe('controller-state change notifications across transports', () => {
  function createControlLaneViewer() {
    const sent: RemoteDesktopLanePortMessage[] = []
    const decoder = new RemoteDesktopControlDecoder()
    const controlMessages: RemoteDesktopHostToViewerControl[] = []
    let onMessageCb: ((msg: unknown) => void) | null = null
    let onCloseCb: (() => void) | null = null
    let closed = false

    const port: PortChannel<RemoteDesktopLanePortMessage> = {
      send: (msg) => {
        sent.push(msg)
        if (msg.type === 'lane.data') {
          const decoded = decoder.push(msg.data)
          expect(decoded.ok).toBe(true)
          if (decoded.ok) {
            controlMessages.push(...(decoded.messages as RemoteDesktopHostToViewerControl[]))
          }
        }
      },
      onMessage: (cb) => {
        onMessageCb = cb
      },
      onClose: (cb) => {
        onCloseCb = cb
        if (closed) cb()
      },
      close: () => {
        if (closed) return
        closed = true
        onCloseCb?.()
      },
    }

    return {
      port,
      sent,
      controlMessages,
      modeChanges: () =>
        controlMessages.filter(
          (m): m is Extract<RemoteDesktopHostToViewerControl, { type: 'mode.changed' }> =>
            m.type === 'mode.changed',
        ),
      sendControl: (msg: Record<string, unknown>) => {
        onMessageCb?.({
          type: 'lane.data',
          data: encodeRemoteDesktopControlMessage(msg as never),
        })
      },
      sendLaneClose: () => {
        onMessageCb?.({ type: 'lane.close' })
      },
      dropAbnormally: () => {
        if (closed) return
        closed = true
        onCloseCb?.()
      },
    }
  }

  async function createMultiViewerHarness() {
    const bridge = new MockPluginBridge()
    const settings: RemoteDesktopSettings = {
      ...DEFAULT_REMOTE_DESKTOP_SETTINGS,
      enabled: true,
    }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: '/fake/bin',
      bridge,
    })

    const connectDataLane = async (
      viewerId: string,
      deviceId: string,
      deviceName: string,
      mode: 'control' | 'view',
      takeOver = false,
      replaces?: string,
    ) => {
      const harness = createControlLaneViewer()
      service.connectDataLanePort(
        { deviceId, deviceName, via: 'direct', role: 'owner' },
        REMOTE_DESKTOP_CONTROL_CHANNEL,
        { viewerId, mode, takeOver, replaces },
        harness.port,
      )
      await vi.waitFor(() =>
        expect(harness.controlMessages.some((m) => m.type === 'session.ready')).toBe(true),
      )
      return harness
    }

    const connectRpc = async (deviceId: string, deviceName: string, mode: 'control' | 'view') => {
      const pair = createMemoryPortPair()
      service.connectRemotePort({ deviceId, deviceName, via: 'direct', role: 'owner' }, pair.host)
      const opened = (await pair.rpc('remoteDesktop.open', { mode })) as {
        viewerId: string
        mode: 'control' | 'view'
        activeController: { viewerId: string } | null
      }
      return {
        pair,
        viewerId: opened.viewerId,
        opened,
        modeChanges: () =>
          pair.clientEvents.filter(
            (e): e is Extract<RemoteDesktopEvent, { type: 'remoteDesktop.modeChanged' }> =>
              e.type === 'remoteDesktop.modeChanged',
          ),
      }
    }

    return { bridge, service, connectDataLane, connectRpc }
  }

  async function displays() {
    const h = await createMultiViewerHarness()
    onTestFinished(() => h.service.dispose())
    const a = await h.connectDataLane('rd_a', 'mac', 'Mac', 'control', false, 'rd_old')
    const b = await h.connectDataLane('rd_b', 'mac', 'Mac', 'view')
    const move = (to = b, from = 'rd_a') =>
      to.sendControl({ type: 'session.setMode', mode: 'control', from })
    return { ...h, a, b, move }
  }

  it('moves control directly between displays and releases the old keys', async () => {
    const { a, b, move, bridge } = await displays()
    const key = { kind: 'key', code: 'KeyX', modifiers: [] }
    a.sendControl({ type: 'input', event: { ...key, action: 'down' } })
    await vi.waitFor(() =>
      expect(bridge.viewerHandles.get('rd_a')!.sentControls).toContainEqual({
        type: 'input',
        event: { ...key, action: 'down' },
      }),
    )
    for (let i = 0; i < 10; i++) {
      const next = i % 2 ? a : b
      move(next, i % 2 ? 'rd_b' : 'rd_a')
      await vi.waitFor(() => expect(b.modeChanges()).toHaveLength(i + 1))
      for (const lane of [a, b]) {
        expect(lane.modeChanges()).toHaveLength(i + 1)
        expect(lane.modeChanges()[i]).toMatchObject({
          mode: lane === next ? 'control' : 'view',
          activeController: { viewerId: i % 2 ? 'rd_a' : 'rd_b' },
        })
      }
    }
    expect(bridge.viewerHandles.get('rd_a')!.sentControls).toContainEqual({
      type: 'input',
      event: { ...key, action: 'up' },
    })
  })

  it.each([true, false])(
    'honors owner read-only between displays (owner first: %s)',
    async (first) => {
      const { a, b, move, service, connectDataLane } = await displays()
      if (!first) move()
      const done = service.demoteActiveControllerToReadOnly()
      if (first) move()
      await done
      await vi.waitFor(() =>
        expect(b.modeChanges().at(-1)).toMatchObject({ activeController: null }),
      )
      expect(a.modeChanges()).toHaveLength(first ? 1 : 2)
      for (const lane of [a, b]) {
        expect(lane.modeChanges().at(-1)).toMatchObject({ mode: 'view', activeController: null })
      }
      const retry = await connectDataLane(
        'rd_c',
        'mac',
        'Mac',
        'control',
        false,
        first ? 'rd_a' : 'rd_b',
      )
      expect(retry.controlMessages.find((m) => m.type === 'session.ready')).toMatchObject({
        mode: 'view',
      })
    },
  )

  it('only follows the exact current display on the same device', async () => {
    const { a, b, move, service, connectDataLane } = await displays()
    const c = await connectDataLane('rd_c', 'other', 'Mac', 'view')
    move(b, 'rd_old')
    move(c)
    await vi.waitFor(() => expect(c.modeChanges()).toHaveLength(1))
    expect(a.modeChanges()).toHaveLength(0)
    expect(c.modeChanges().at(-1)).toMatchObject({
      mode: 'view',
      activeController: { viewerId: 'rd_a' },
    })
    c.sendControl({ type: 'session.takeOver' })
    move()
    await vi.waitFor(() =>
      expect(b.modeChanges().at(-1)).toMatchObject({ activeController: { viewerId: 'rd_c' } }),
    )
    expect(service.getStatus().activeController?.viewerId).toBe('rd_c')
    c.sendControl({ type: 'session.setMode', mode: 'view' })
    await vi.waitFor(() => expect(b.modeChanges().at(-1)?.activeController).toBeNull())
    const before = b.modeChanges().length
    move()
    await vi.waitFor(() => expect(b.modeChanges()).toHaveLength(before + 1))
    expect(b.modeChanges().at(-1)).toMatchObject({ mode: 'view', activeController: null })
    expect(service.getStatus().activeController).toBeNull()
  })

  it('declines a handoff from a display that has passed the control on', async () => {
    const { b, move, service, connectDataLane } = await displays()
    const c = await connectDataLane('rd_c', 'mac', 'Mac', 'view')
    move(c)
    await vi.waitFor(() => expect(b.modeChanges()).toHaveLength(1))
    move()
    await vi.waitFor(() => expect(b.modeChanges()).toHaveLength(2))
    expect(b.modeChanges()[1]).toMatchObject({
      mode: 'view',
      activeController: { viewerId: 'rd_c' },
    })
    expect(c.modeChanges()).toHaveLength(1)
    expect(service.getStatus().activeController?.viewerId).toBe('rd_c')
  })

  it('declines a late handoff after the source disconnects', async () => {
    const { a, b, move, service } = await displays()
    a.dropAbnormally()
    await vi.waitFor(() => expect(b.modeChanges()).toHaveLength(1))
    move()
    await vi.waitFor(() => expect(b.modeChanges()).toHaveLength(2))
    expect(b.modeChanges()[1]).toMatchObject({ mode: 'view', activeController: null })
    expect(service.getStatus().activeController).toBeNull()
    b.sendControl({ type: 'session.setMode', mode: 'control' })
    await vi.waitFor(() => expect(service.getStatus().activeController?.viewerId).toBe('rd_b'))
  })

  it('declines a late handoff after the owner puts the intervening device in view mode', async () => {
    const { b, move, service, connectDataLane } = await displays()
    const other = await connectDataLane('rd_c', 'other', 'Mac', 'view')
    other.sendControl({ type: 'session.takeOver' })
    await vi.waitFor(() => expect(b.modeChanges().at(-1)?.activeController?.viewerId).toBe('rd_c'))
    await service.demoteActiveControllerToReadOnly()
    await vi.waitFor(() => expect(b.modeChanges().at(-1)?.activeController).toBeNull())
    const before = b.modeChanges().length
    move()
    await vi.waitFor(() => expect(b.modeChanges()).toHaveLength(before + 1))
    expect(b.modeChanges().at(-1)).toMatchObject({ mode: 'view', activeController: null })
    expect(service.getStatus().activeController).toBeNull()
  })

  it('notifies all connected viewers across Data Lane and RPC on takeOver without granting extra control', async () => {
    const h = await createMultiViewerHarness()
    try {
      const a = await h.connectDataLane('rd_a', 'dev-a', 'Mac A', 'control')
      const b = await h.connectDataLane('rd_b', 'dev-b', 'Mac B', 'control')
      const c = await h.connectDataLane('rd_c', 'dev-c', 'Mac C', 'view')
      const rpc = await h.connectRpc('dev-rpc', 'iPad RPC', 'view')

      // Initial session.ready / open carries rd_a as activeController, with zero modeChanged yet.
      expect(a.controlMessages.find((m) => m.type === 'session.ready')).toMatchObject({
        mode: 'control',
        activeController: { viewerId: 'rd_a' },
      })
      expect(b.controlMessages.find((m) => m.type === 'session.ready')).toMatchObject({
        mode: 'view',
        activeController: { viewerId: 'rd_a' },
      })
      expect(c.controlMessages.find((m) => m.type === 'session.ready')).toMatchObject({
        mode: 'view',
        activeController: { viewerId: 'rd_a' },
      })
      expect(rpc.opened.activeController?.viewerId).toBe('rd_a')
      expect(a.modeChanges()).toEqual([])
      expect(b.modeChanges()).toEqual([])
      expect(c.modeChanges()).toEqual([])
      expect(rpc.modeChanges()).toEqual([])

      // Table case 1: rd_b takes over while three viewers + RPC viewer are connected.
      b.sendControl({ type: 'session.takeOver' })
      await vi.waitFor(() => expect(c.modeChanges()).toHaveLength(1))

      expect(a.modeChanges()).toEqual([
        expect.objectContaining({
          viewerId: 'rd_a',
          mode: 'view',
          activeController: expect.objectContaining({ viewerId: 'rd_b', deviceName: 'Mac B' }),
        }),
      ])
      expect(b.modeChanges()).toEqual([
        expect.objectContaining({
          viewerId: 'rd_b',
          mode: 'control',
          activeController: expect.objectContaining({ viewerId: 'rd_b', deviceName: 'Mac B' }),
        }),
      ])
      expect(c.modeChanges()).toEqual([
        expect.objectContaining({
          viewerId: 'rd_c',
          mode: 'view',
          activeController: expect.objectContaining({ viewerId: 'rd_b', deviceName: 'Mac B' }),
        }),
      ])
      expect(rpc.modeChanges()).toEqual([
        expect.objectContaining({
          viewerId: rpc.viewerId,
          mode: 'view',
          activeController: expect.objectContaining({ viewerId: 'rd_b', deviceName: 'Mac B' }),
        }),
      ])

      // Permission check: passive viewer rd_c requesting setMode control while rd_b holds control
      // must be denied without changing controller or emitting notifications.
      c.sendControl({ type: 'session.setMode', mode: 'control' })
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(h.service.getStatus().activeController?.viewerId).toBe('rd_b')
      expect(a.modeChanges()).toHaveLength(1)
      expect(b.modeChanges()).toHaveLength(1)
      expect(c.modeChanges()).toHaveLength(1)
      expect(rpc.modeChanges()).toHaveLength(1)

      // Permission check: only rd_b's input reaches the plugin; rd_a and rd_c inputs are dropped.
      const keyEvent = { kind: 'key', code: 'KeyX', action: 'press' } as const
      a.sendControl({ type: 'input', event: keyEvent })
      c.sendControl({ type: 'input', event: keyEvent })
      b.sendControl({ type: 'input', event: keyEvent })
      await vi.waitFor(() =>
        expect(
          h.bridge.viewerHandles.get('rd_b')!.sentControls.some((m) => m.type === 'input'),
        ).toBe(true),
      )
      expect(
        h.bridge.viewerHandles.get('rd_a')!.sentControls.filter((m) => m.type === 'input'),
      ).toHaveLength(0)
      expect(
        h.bridge.viewerHandles.get('rd_c')!.sentControls.filter((m) => m.type === 'input'),
      ).toHaveLength(0)
      expect(
        h.bridge.viewerHandles.get('rd_b')!.sentControls.filter((m) => m.type === 'input'),
      ).toHaveLength(1)
    } finally {
      await h.service.dispose()
    }
  })

  it('notifies all connected viewers on release and on a new control grant when no controller exists', async () => {
    const h = await createMultiViewerHarness()
    try {
      const a = await h.connectDataLane('rd_a', 'dev-a', 'Mac A', 'control')
      const b = await h.connectDataLane('rd_b', 'dev-b', 'Mac B', 'control')
      const c = await h.connectDataLane('rd_c', 'dev-c', 'Mac C', 'view')
      const rpc = await h.connectRpc('dev-rpc', 'iPad RPC', 'view')

      // Table case 2a: rd_a releases control via setMode view.
      a.sendControl({ type: 'session.setMode', mode: 'view' })
      await vi.waitFor(() => expect(c.modeChanges()).toHaveLength(1))

      expect(a.modeChanges()).toEqual([
        expect.objectContaining({ viewerId: 'rd_a', mode: 'view', activeController: null }),
      ])
      expect(b.modeChanges()).toEqual([
        expect.objectContaining({ viewerId: 'rd_b', mode: 'view', activeController: null }),
      ])
      expect(c.modeChanges()).toEqual([
        expect.objectContaining({ viewerId: 'rd_c', mode: 'view', activeController: null }),
      ])
      expect(rpc.modeChanges()).toEqual([
        expect.objectContaining({ viewerId: rpc.viewerId, mode: 'view', activeController: null }),
      ])

      // Redundant release from a view-only viewer sends no duplicate notifications, and input from
      // the released viewer is strictly dropped.
      a.sendControl({ type: 'session.setMode', mode: 'view' })
      a.sendControl({
        type: 'input',
        event: { kind: 'key', code: 'KeyR', action: 'press' },
      })
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(
        h.bridge.viewerHandles.get('rd_a')!.sentControls.filter((m) => m.type === 'input'),
      ).toHaveLength(0)
      expect(a.modeChanges()).toHaveLength(1)
      expect(b.modeChanges()).toHaveLength(1)
      expect(c.modeChanges()).toHaveLength(1)
      expect(rpc.modeChanges()).toHaveLength(1)

      // Table case 2b: with no controller, rd_b requests control via setMode control.
      b.sendControl({ type: 'session.setMode', mode: 'control' })
      await vi.waitFor(() => expect(c.modeChanges()).toHaveLength(2))

      expect(a.modeChanges()).toHaveLength(2)
      expect(a.modeChanges()[1]).toMatchObject({
        viewerId: 'rd_a',
        mode: 'view',
        activeController: { viewerId: 'rd_b', deviceName: 'Mac B' },
      })
      expect(b.modeChanges()).toHaveLength(2)
      expect(b.modeChanges()[1]).toMatchObject({
        viewerId: 'rd_b',
        mode: 'control',
        activeController: { viewerId: 'rd_b', deviceName: 'Mac B' },
      })
      expect(c.modeChanges()).toHaveLength(2)
      expect(c.modeChanges()[1]).toMatchObject({
        viewerId: 'rd_c',
        mode: 'view',
        activeController: { viewerId: 'rd_b', deviceName: 'Mac B' },
      })
      expect(rpc.modeChanges()).toHaveLength(2)
      expect(rpc.modeChanges()[1]).toMatchObject({
        viewerId: rpc.viewerId,
        mode: 'view',
        activeController: { viewerId: 'rd_b', deviceName: 'Mac B' },
      })

      // Host-side read-only demotion notifies everyone, then a brand-new viewer opening with
      // mode: 'control' when no controller exists notifies existing viewers without duplicating
      // mode.changed to the newly opened viewer.
      await h.service.demoteActiveControllerToReadOnly()
      await vi.waitFor(() => expect(c.modeChanges()).toHaveLength(3))
      expect(a.modeChanges()).toHaveLength(3)
      expect(a.modeChanges()[2]).toMatchObject({ mode: 'view', activeController: null })
      expect(b.modeChanges()).toHaveLength(3)
      expect(b.modeChanges()[2]).toMatchObject({ mode: 'view', activeController: null })
      expect(c.modeChanges()).toHaveLength(3)
      expect(c.modeChanges()[2]).toMatchObject({ mode: 'view', activeController: null })
      expect(rpc.modeChanges()).toHaveLength(3)
      expect(rpc.modeChanges()[2]).toMatchObject({ mode: 'view', activeController: null })

      const d = await h.connectDataLane('rd_d', 'dev-d', 'Mac D', 'control')
      expect(d.controlMessages.find((m) => m.type === 'session.ready')).toMatchObject({
        viewerId: 'rd_d',
        mode: 'control',
        activeController: { viewerId: 'rd_d' },
      })
      expect(d.modeChanges()).toEqual([])
      expect(a.modeChanges()).toHaveLength(4)
      expect(a.modeChanges()[3]).toMatchObject({
        viewerId: 'rd_a',
        mode: 'view',
        activeController: { viewerId: 'rd_d' },
      })
      expect(b.modeChanges()).toHaveLength(4)
      expect(b.modeChanges()[3]).toMatchObject({
        viewerId: 'rd_b',
        mode: 'view',
        activeController: { viewerId: 'rd_d' },
      })
      expect(c.modeChanges()).toHaveLength(4)
      expect(c.modeChanges()[3]).toMatchObject({
        viewerId: 'rd_c',
        mode: 'view',
        activeController: { viewerId: 'rd_d' },
      })
      expect(rpc.modeChanges()).toHaveLength(4)
      expect(rpc.modeChanges()[3]).toMatchObject({
        viewerId: rpc.viewerId,
        mode: 'view',
        activeController: { viewerId: 'rd_d' },
      })
    } finally {
      await h.service.dispose()
    }
  })

  it('notifies remaining viewers on clean lane.close and abnormal controller disconnect, never the closed viewer', async () => {
    const h = await createMultiViewerHarness()
    try {
      const a = await h.connectDataLane('rd_a', 'dev-a', 'Mac A', 'control')
      const b = await h.connectDataLane('rd_b', 'dev-b', 'Mac B', 'control')
      const c = await h.connectDataLane('rd_c', 'dev-c', 'Mac C', 'view')
      const rpc = await h.connectRpc('dev-rpc', 'iPad RPC', 'view')

      // Table case 3: active controller rd_a disconnects cleanly via lane.close.
      a.sendLaneClose()
      await vi.waitFor(() => expect(c.modeChanges()).toHaveLength(1))

      expect(h.service.getStatus().activeController).toBeNull()
      expect(a.modeChanges()).toEqual([])
      expect(b.modeChanges()).toEqual([
        expect.objectContaining({ viewerId: 'rd_b', mode: 'view', activeController: null }),
      ])
      expect(c.modeChanges()).toEqual([
        expect.objectContaining({ viewerId: 'rd_c', mode: 'view', activeController: null }),
      ])
      expect(rpc.modeChanges()).toEqual([
        expect.objectContaining({ viewerId: rpc.viewerId, mode: 'view', activeController: null }),
      ])

      // Grant control to rd_b, then drop rd_b's transport abnormally (no lane.close).
      b.sendControl({ type: 'session.setMode', mode: 'control' })
      await vi.waitFor(() => expect(c.modeChanges()).toHaveLength(2))
      expect(a.modeChanges()).toEqual([])
      expect(b.modeChanges()).toHaveLength(2)
      expect(c.modeChanges()).toHaveLength(2)
      expect(rpc.modeChanges()).toHaveLength(2)

      const bChangesBeforeDrop = b.modeChanges().length
      b.dropAbnormally()
      await vi.waitFor(() => expect(c.modeChanges()).toHaveLength(3))

      expect(h.service.getStatus().activeController).toBeNull()
      expect(b.modeChanges()).toHaveLength(bChangesBeforeDrop)
      expect(a.modeChanges()).toEqual([])
      expect(c.modeChanges()).toHaveLength(3)
      expect(c.modeChanges()[2]).toMatchObject({
        viewerId: 'rd_c',
        mode: 'view',
        activeController: null,
      })
      expect(rpc.modeChanges()).toHaveLength(3)
      expect(rpc.modeChanges()[2]).toMatchObject({
        viewerId: rpc.viewerId,
        mode: 'view',
        activeController: null,
      })

      // Also verify abnormal disconnect of an RPC controller notifies remaining Data Lane viewers.
      await rpc.pair.rpc('remoteDesktop.setMode', { viewerId: rpc.viewerId, mode: 'control' })
      await vi.waitFor(() => expect(c.modeChanges()).toHaveLength(4))
      expect(c.modeChanges()).toHaveLength(4)
      expect(c.modeChanges()[3]).toMatchObject({
        viewerId: 'rd_c',
        mode: 'view',
        activeController: { viewerId: rpc.viewerId },
      })

      const rpcChangesBeforeDrop = rpc.modeChanges().length
      rpc.pair.client.close()
      await vi.waitFor(() => expect(c.modeChanges()).toHaveLength(5))

      expect(h.service.getStatus().activeController).toBeNull()
      expect(rpc.modeChanges()).toHaveLength(rpcChangesBeforeDrop)
      expect(b.modeChanges()).toHaveLength(bChangesBeforeDrop)
      expect(a.modeChanges()).toEqual([])
      expect(c.modeChanges()).toHaveLength(5)
      expect(c.modeChanges()[4]).toMatchObject({
        viewerId: 'rd_c',
        mode: 'view',
        activeController: null,
      })
    } finally {
      await h.service.dispose()
    }
  })
})

describe('Data Lane initial packet ordering (#11615)', () => {
  function createMockMuxStream(id: number, target: LaneTarget) {
    const dataListeners = new Set<(chunk: Uint8Array) => void>()
    const endListeners = new Set<() => void>()
    const closeListeners = new Set<(err?: PortError) => void>()
    const written: Uint8Array[] = []
    let resolveDone!: () => void
    const done = new Promise<void>((r) => {
      resolveDone = r
    })
    const stream: MuxStream = {
      id,
      target,
      sendCredit: 262_144,
      receiveWindow: 262_144,
      localEnded: false,
      remoteEnded: false,
      closed: false,
      done,
      write: async (data: Uint8Array) => {
        written.push(new Uint8Array(data))
      },
      end: async () => {
        for (const l of [...endListeners]) l()
      },
      cancel: async () => {
        ;(stream as { closed: boolean }).closed = true
        resolveDone()
        for (const l of [...closeListeners]) l()
      },
      consume: () => {},
      grantCredit: () => {},
      onData: (l) => {
        dataListeners.add(l)
        return () => dataListeners.delete(l)
      },
      onEnd: (l) => {
        endListeners.add(l)
        return () => endListeners.delete(l)
      },
      onClose: (l) => {
        closeListeners.add(l)
        return () => closeListeners.delete(l)
      },
    }
    return { stream, written }
  }

  it('delivers initial session.ready on rd/control and cached avcC before first video frame on rd/video via handleIncomingLaneRequest', async () => {
    const bridge = new MockPluginBridge()
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }),
      program: '/mock/bin',
      bridge,
    })

    const router = new DataLaneRouter()
    const offLane = service.registerDataLane(router)
    const device: PairedDevice = {
      id: '99999999999999999999999999999999',
      publicKey: '',
      name: 'Direct Viewer',
      kind: 'desktop',
      platform: 'darwin',
      model: '',
      addedAt: 0,
      lastConnectedAt: Date.now(),
      account: null,
    }

    const ctrlTarget: LaneTarget = {
      kind: 'plugin',
      pluginId: REMOTE_DESKTOP_ID,
      channel: REMOTE_DESKTOP_CONTROL_CHANNEL,
    }
    const vidTarget: LaneTarget = {
      kind: 'plugin',
      pluginId: REMOTE_DESKTOP_ID,
      channel: REMOTE_DESKTOP_VIDEO_CHANNEL,
    }
    const ctrlMock = createMockMuxStream(10, ctrlTarget)
    const vidMock = createMockMuxStream(11, vidTarget)

    try {
      await router.dispatch({
        streamId: 10,
        device,
        via: 'direct',
        acceptVia: 'p2p',
        viaMainRelay: false,
        viaOfficialRelay: false,
        bufferedBytes: () => 0,
        target: ctrlTarget,
        meta: { viewerId: 'rd_init_1', mode: 'control', codec: 'h264' },
        initWindow: 262_144,
        accept: () => ctrlMock.stream,
        reject: (err) => {
          throw new Error(`Unexpected rd/control reject: ${err?.message ?? 'unknown'}`)
        },
      })
      await Promise.resolve()

      // Even without the plugin emitting a separate session.ready, the initial session.ready must
      // arrive on acceptedStream as the very first control message.
      const ctrlDecoder = new RemoteDesktopControlDecoder()
      const controls: RemoteDesktopHostToViewerControl[] = []
      for (const chunk of ctrlMock.written) {
        const dec = ctrlDecoder.push(chunk)
        expect(dec.ok).toBe(true)
        if (dec.ok) controls.push(...(dec.messages as RemoteDesktopHostToViewerControl[]))
      }
      expect(controls.length).toBeGreaterThanOrEqual(1)
      expect(controls[0]).toMatchObject({
        type: 'session.ready',
        viewerId: 'rd_init_1',
        mode: 'control',
      })

      // Cache an avcC decoder config packet before rd/video attaches.
      const handle = bridge.viewerHandles.get('rd_init_1')!
      handle.emitVideo(
        encodeRemoteDesktopVideoFrame({
          kind: 'config',
          displayIndex: 0,
          cursorIncluded: false,
          hardwareEncoded: true,
          seq: 1,
          timestampUs: 0,
          width: 2560,
          height: 1440,
          payload: new Uint8Array([0x01, 0x64, 0x00, 0x33]),
        }),
      )

      await router.dispatch({
        streamId: 11,
        device,
        via: 'direct',
        acceptVia: 'p2p',
        viaMainRelay: false,
        viaOfficialRelay: false,
        bufferedBytes: () => 0,
        target: vidTarget,
        meta: { viewerId: 'rd_init_1' },
        initWindow: 1_048_576,
        accept: () => vidMock.stream,
        reject: (err) => {
          throw new Error(`Unexpected rd/video reject: ${err?.message ?? 'unknown'}`)
        },
      })

      // Emit the first live frame immediately after rd/video is accepted.
      handle.emitVideo(
        encodeRemoteDesktopVideoFrame({
          kind: 'key',
          displayIndex: 0,
          cursorIncluded: false,
          hardwareEncoded: true,
          seq: 2,
          timestampUs: 16_667,
          width: 2560,
          height: 1440,
          payload: new Uint8Array([0x65, 0x88, 0x80]),
        }),
      )
      await Promise.resolve()

      const vidDecoder = new RemoteDesktopVideoStreamDecoder()
      const packets: RemoteDesktopVideoPacket[] = []
      for (const chunk of vidMock.written) {
        const dec = vidDecoder.push(chunk)
        expect(dec.ok).toBe(true)
        if (dec.ok) packets.push(...dec.packets)
      }
      expect(packets.map((p) => [p.kind, p.seq])).toEqual([
        ['config', 1],
        ['key', 2],
      ])
    } finally {
      offLane()
      await service.dispose()
    }
  })

  it('sends lane.ack before initial session.ready and cached avcC on connectDataLanePort', async () => {
    const bridge = new MockPluginBridge()
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }),
      program: '/mock/bin',
      bridge,
    })

    const makePort = () => {
      const sent: RemoteDesktopLanePortMessage[] = []
      let closed = false
      const closeListeners = new Set<() => void>()
      const port: PortChannel<RemoteDesktopLanePortMessage> = {
        send: (msg) => {
          if (!closed) sent.push(msg)
        },
        onMessage: () => {},
        onClose: (l) => {
          closeListeners.add(l)
        },
        close: () => {
          if (closed) return
          closed = true
          for (const l of closeListeners) l()
        },
      }
      return { port, sent }
    }

    try {
      const ctrl = makePort()
      service.connectDataLanePort(
        { deviceId: 'dev-port-1', deviceName: 'Port Viewer', via: 'p2p', role: 'owner' },
        REMOTE_DESKTOP_CONTROL_CHANNEL,
        { viewerId: 'rd_port_order', mode: 'control', codec: 'h264' },
        ctrl.port,
      )
      await vi.waitFor(() => expect(ctrl.sent.length).toBeGreaterThanOrEqual(2))
      expect(ctrl.sent[0]).toEqual({ type: 'lane.ack', ok: true })
      expect(ctrl.sent[1]?.type).toBe('lane.data')
      const ctrlDecoder = new RemoteDesktopControlDecoder()
      const firstData = ctrl.sent[1] as Extract<RemoteDesktopLanePortMessage, { type: 'lane.data' }>
      const decoded = ctrlDecoder.push(firstData.data)
      expect(decoded.ok).toBe(true)
      if (decoded.ok) {
        expect((decoded.messages[0] as RemoteDesktopHostToViewerControl).type).toBe('session.ready')
      }

      const handle = bridge.viewerHandles.get('rd_port_order')!
      handle.emitVideo(
        encodeRemoteDesktopVideoFrame({
          kind: 'config',
          displayIndex: 0,
          cursorIncluded: false,
          hardwareEncoded: true,
          seq: 1,
          timestampUs: 0,
          width: 2560,
          height: 1440,
          payload: new Uint8Array([0x01, 0x64, 0x00, 0x33]),
        }),
      )

      const vid = makePort()
      service.connectDataLanePort(
        { deviceId: 'dev-port-1', deviceName: 'Port Viewer', via: 'p2p', role: 'owner' },
        REMOTE_DESKTOP_VIDEO_CHANNEL,
        { viewerId: 'rd_port_order' },
        vid.port,
      )
      await vi.waitFor(() => expect(vid.sent.length).toBeGreaterThanOrEqual(2))
      expect(vid.sent[0]).toEqual({ type: 'lane.ack', ok: true })
      expect(vid.sent[1]?.type).toBe('lane.data')
    } finally {
      await service.dispose()
    }
  })
})

describe('promoteToController ownership re-checks (#11617)', () => {
  it('does not send control mode or broadcast when superseded by another viewer during demotion', async () => {
    const bridge = new MockPluginBridge()
    let releaseADemotion!: () => void
    let aDemotionReached!: () => void
    const aDemotionGate = new Promise<void>((r) => {
      releaseADemotion = r
    })
    const aDemotionStarted = new Promise<void>((r) => {
      aDemotionReached = r
    })

    const origOpen = bridge.openViewerStreams.bind(bridge)
    bridge.openViewerStreams = async (params) => {
      const handle = (await origOpen(params)) as MockViewerHandle
      const origSend = handle.sendControl
      handle.sendControl = async (msg) => {
        if (params.viewerId === openAId && msg.type === 'session.setMode' && msg.mode === 'view') {
          aDemotionReached()
          await aDemotionGate
        }
        return origSend(msg)
      }
      return handle
    }

    let openAId = ''
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }),
      program: '/mock/bin',
      bridge,
    })

    try {
      const pA = createMemoryPortPair()
      const pB = createMemoryPortPair()
      const pC = createMemoryPortPair()
      service.connectRemotePort(
        { deviceId: 'dev-a', deviceName: 'Mac A', via: 'direct', role: 'owner' },
        pA.host,
      )
      service.connectRemotePort(
        { deviceId: 'dev-b', deviceName: 'Mac B', via: 'direct', role: 'owner' },
        pB.host,
      )
      service.connectRemotePort(
        { deviceId: 'dev-c', deviceName: 'Mac C', via: 'direct', role: 'owner' },
        pC.host,
      )

      const openA = (await pA.rpc('remoteDesktop.open', { mode: 'control' })) as {
        viewerId: string
      }
      openAId = openA.viewerId
      const openB = (await pB.rpc('remoteDesktop.open', { mode: 'view' })) as { viewerId: string }
      const openC = (await pC.rpc('remoteDesktop.open', { mode: 'view' })) as { viewerId: string }

      // B starts takeOver and suspends while demoting A.
      const takeOverB = pB.rpc('remoteDesktop.takeOver', { viewerId: openB.viewerId })
      await aDemotionStarted

      // While B is waiting on A's demotion, C takes over cleanly.
      const nextTakeOver = pC.rpc('remoteDesktop.takeOver', { viewerId: openC.viewerId })
      // Control changes immediately, but plugin writes stay ordered behind A's key releases.
      await vi.waitFor(() =>
        expect(service.getStatus().activeController?.viewerId).toBe(openC.viewerId),
      )
      releaseADemotion()
      const takeOverC = (await nextTakeOver) as {
        mode: string
        activeController: { viewerId: string } | null
      }
      expect(takeOverC).toMatchObject({
        mode: 'control',
        activeController: { viewerId: openC.viewerId },
      })

      const cModeEventsBeforeResume = pC.clientEvents.filter(
        (e) => e.type === 'remoteDesktop.modeChanged',
      ).length
      const cStatusEventsBeforeResume = pC.clientEvents.filter(
        (e) => e.type === 'remoteDesktop.status',
      ).length

      // B lost control to C and must not send control or broadcast.
      const resultB = (await takeOverB) as {
        mode: string
        activeController: { viewerId: string } | null
      }
      expect(resultB).toMatchObject({
        mode: 'view',
        activeController: { viewerId: openC.viewerId },
      })

      const handleB = bridge.viewerHandles.get(openB.viewerId)!
      expect(
        handleB.sentControls.some((m) => m.type === 'session.setMode' && m.mode === 'control'),
      ).toBe(false)
      expect(service.getStatus().activeController?.viewerId).toBe(openC.viewerId)
      expect(pC.clientEvents.filter((e) => e.type === 'remoteDesktop.modeChanged').length).toBe(
        cModeEventsBeforeResume,
      )
      expect(pC.clientEvents.filter((e) => e.type === 'remoteDesktop.status').length).toBe(
        cStatusEventsBeforeResume,
      )
    } finally {
      await service.dispose()
    }
  })

  it('does not send control mode or broadcast when the promoting viewer closes or loses control after an await', async () => {
    const bridge = new MockPluginBridge()
    let releaseADemotion!: () => void
    let aDemotionReached!: () => void
    const aDemotionGate = new Promise<void>((r) => {
      releaseADemotion = r
    })
    const aDemotionStarted = new Promise<void>((r) => {
      aDemotionReached = r
    })
    let releasePause!: () => void
    let pauseReached!: () => void
    let holdPause = false
    const pauseGate = new Promise<void>((r) => {
      releasePause = r
    })
    const pauseStarted = new Promise<void>((r) => {
      pauseReached = r
    })

    let openAId = ''
    const origOpen = bridge.openViewerStreams.bind(bridge)
    bridge.openViewerStreams = async (params) => {
      const handle = (await origOpen(params)) as MockViewerHandle
      const origSend = handle.sendControl
      handle.sendControl = async (msg) => {
        if (params.viewerId === openAId && msg.type === 'session.setMode' && msg.mode === 'view') {
          aDemotionReached()
          await aDemotionGate
        }
        return origSend(msg)
      }
      return handle
    }

    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }),
      program: '/mock/bin',
      getComputerHold: () =>
        holdPause
          ? {
              sessionId: 'sess-1',
              agentId: 'claude-code',
              agentName: 'Agent',
              app: 'Terminal',
              appPath: null,
              window: null,
              control: 'agent',
              act: null,
            }
          : null,
      pauseComputerUse: async () => {
        if (!holdPause) return
        pauseReached()
        await pauseGate
      },
      bridge,
    })

    try {
      const pA = createMemoryPortPair()
      const pB = createMemoryPortPair()
      const pC = createMemoryPortPair()
      service.connectRemotePort(
        { deviceId: 'dev-a', deviceName: 'Mac A', via: 'direct', role: 'owner' },
        pA.host,
      )
      service.connectRemotePort(
        { deviceId: 'dev-b', deviceName: 'Mac B', via: 'direct', role: 'owner' },
        pB.host,
      )
      service.connectRemotePort(
        { deviceId: 'dev-c', deviceName: 'Mac C', via: 'direct', role: 'owner' },
        pC.host,
      )

      const openA = (await pA.rpc('remoteDesktop.open', { mode: 'control' })) as {
        viewerId: string
      }
      openAId = openA.viewerId
      const openB = (await pB.rpc('remoteDesktop.open', { mode: 'view' })) as { viewerId: string }
      const openC = (await pC.rpc('remoteDesktop.open', { mode: 'view' })) as { viewerId: string }

      // Case 1: B closes while awaiting A's demotion.
      const takeOverB = pB.rpc('remoteDesktop.takeOver', { viewerId: openB.viewerId })
      await aDemotionStarted
      const closingB = pB.rpc('remoteDesktop.close', { viewerId: openB.viewerId })
      await vi.waitFor(() => expect(service.getStatus().activeController).toBeNull())
      releaseADemotion()
      await closingB
      const aStatusBeforeResume = pA.clientEvents.filter(
        (e) => e.type === 'remoteDesktop.status',
      ).length

      await takeOverB

      const handleB = bridge.viewerHandles.get(openB.viewerId)!
      expect(
        handleB.sentControls.some((m) => m.type === 'session.setMode' && m.mode === 'control'),
      ).toBe(false)
      expect(service.getStatus().activeController).toBeNull()
      expect(pA.clientEvents.filter((e) => e.type === 'remoteDesktop.status').length).toBe(
        aStatusBeforeResume,
      )

      // Case 2: C starts promotion and suspends inside pauseComputerUse while A takes over.
      holdPause = true
      const takeOverC = pC.rpc('remoteDesktop.takeOver', { viewerId: openC.viewerId })
      await pauseStarted
      holdPause = false
      await pA.rpc('remoteDesktop.takeOver', { viewerId: openA.viewerId })

      const aStatusAfterTakeOver = pA.clientEvents.filter(
        (e) => e.type === 'remoteDesktop.status',
      ).length
      releasePause()
      const resultC = (await takeOverC) as {
        mode: string
        activeController: { viewerId: string } | null
      }
      expect(resultC).toMatchObject({
        mode: 'view',
        activeController: { viewerId: openA.viewerId },
      })
      expect(service.getStatus().activeController?.viewerId).toBe(openA.viewerId)
      expect(pA.clientEvents.filter((e) => e.type === 'remoteDesktop.status').length).toBe(
        aStatusAfterTakeOver,
      )
    } finally {
      await service.dispose()
    }
  })
})

describe('quality raised before the video port is replaced', () => {
  it('moves the announced limits and the encoder target to the new choice', async () => {
    const bridge = new MockPluginBridge()
    bridge.state.capabilities = ['video.rate']
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      program: '/mock/bin',
      bridge,
      getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }),
    })
    onTestFinished(() => service.dispose())
    const viewerId = 'rd_raised'
    const attach = async (channel: string, meta: Record<string, unknown> = {}) => {
      const sent: RemoteDesktopLanePortMessage[] = []
      const accepted = Promise.withResolvers<void>()
      let receive!: (message: unknown) => void
      service.connectDataLanePort(
        { deviceId: viewerId, deviceName: 'Viewer', role: 'owner', via: 'p2p' },
        channel,
        { viewerId, mode: 'view', quality: 'auto', media: true, ...meta },
        {
          send(message) {
            sent.push(message)
            if (message.type !== 'lane.ack') return
            if (message.ok) accepted.resolve()
            else accepted.reject(new Error(message.error.message))
          },
          onMessage(listen) {
            receive = listen
          },
          onClose() {},
          close() {},
        },
      )
      await accepted.promise
      return {
        receive: (message: unknown) => receive(message),
        limits: () => sent.filter((message) => message.type === 'lane.limits'),
      }
    }
    const limits = (bitrateBps: number) => ({ type: 'lane.limits', bitrateBps, fps: 60 })
    const ask = (bitrateBps: number) => ({ type: 'lane.rate', bitrateBps, fps: 0 })
    const control = await attach('rd/control')
    const capped = await attach('rd/video', { maxBitrateBps: 4_000_000 })
    const { sentControls } = bridge.viewerHandles.get(viewerId)!
    const targets = () => sentControls.filter((message) => message.type === 'video.rate')
    capped.receive(ask(4_000_000))
    expect(capped.limits()).toEqual([limits(4_000_000)])
    expect(targets()).toEqual([{ type: 'video.rate', bitrateBps: 4_000_000, fps: 0 }])

    const quality = { type: 'session.setQuality', quality: 'native' }
    control.receive({ type: 'lane.data', data: encodeRemoteDesktopControlMessage(quality) })
    // A port opened for the earlier choice still names it. What the viewer chose since then counts.
    const raised = await attach('rd/video')
    expect(raised.limits()).toEqual([limits(24_000_000)])
    // The cap of the replaced port is lifted before the new port asks for anything.
    expect(targets().at(-1)).toEqual({ type: 'video.rate' })
    raised.receive(ask(24_000_000))
    capped.receive(ask(4_000_000))
    expect(targets().at(-1)).toEqual({ type: 'video.rate', bitrateBps: 24_000_000, fps: 0 })
    expect(sentControls.filter((message) => message.type === 'session.setQuality')).toEqual([
      quality,
    ])
    expect(capped.limits().every((message) => message.bitrateBps === 4_000_000)).toBe(true)
    expect(raised.limits()).toHaveLength(1)
  })
})
