// While Remote Desktop is off only an outstanding audio recovery may run.
// The program is made up and no system permission is asked for.

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_REMOTE_DESKTOP_SETTINGS } from '@shared/remote-desktop'
import type { ManagedNativeProcess } from '../native-plugins/host'
import {
  RemoteDesktopHostService,
  type RemoteDesktopCaller,
  type RemoteDesktopHostServiceDeps,
} from './host-service'
import { PluginStreamBus } from '../../remote-host/plugin-stream-bus'
import { LocalRemoteDesktopPluginBridge } from './plugin-bridge'

const LOCAL: RemoteDesktopCaller = {
  kind: 'local',
  deviceId: 'local',
  deviceName: 'This computer',
  via: 'local',
}
const BINARY = '/fake/remote-desktop'
const PROBE = 'remoteDesktop.probePermissions'
const REQUEST = 'remoteDesktop.requestPermission'
const permission = { permission: 'accessibility' }

const journal = vi.hoisted(() => ({
  pause: undefined as ((path: string) => Promise<void>) | undefined,
}))
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  return {
    ...real,
    stat: async (...args: Parameters<typeof real.stat>) => {
      if (typeof args[0] === 'string') await journal.pause?.(args[0])
      return real.stat(...args)
    },
  }
})

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** Answers as the helper does, with both permissions missing until they are asked for. */
function fakeProgram(
  received: string[],
  crashAfterReply = false,
  capabilities?: string[],
  granted = false,
): ManagedNativeProcess {
  const permissions = { screenRecording: granted, accessibility: granted }
  const displays = granted
    ? [{ id: 1, index: 0, name: 'Main', width: 800, height: 600, scaleFactor: 1, primary: true }]
    : []
  let stdout: (chunk: Uint8Array) => void = () => {}
  let exit: (code: number | null, signal: string | null) => void = () => {}
  const reply = (message: object) =>
    queueMicrotask(() => {
      stdout(Buffer.from(`${JSON.stringify(message)}\n`))
      if (crashAfterReply && 'id' in message) exit(1, null)
    })
  return {
    write: (line) => {
      const message = JSON.parse(line) as { type: string; id?: number }
      received.push(message.type)
      if (message.type === 'kettu.handshake') {
        reply({ type: 'rd.ready', version: '1.0.0', permissions, displays, capabilities })
      } else if (message.type === 'quit') {
        queueMicrotask(() => exit(0, null))
      } else if (message.id !== undefined) {
        if (crashAfterReply) {
          permissions.screenRecording = true
          permissions.accessibility = true
        }
        if (message.type === 'rd.requestPermission') permissions.accessibility = true
        reply({ type: `${message.type}.result`, id: message.id, permissions, displays })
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
}

async function setUp(
  enabled = true,
  guidePermission?: RemoteDesktopHostServiceDeps['guidePermission'],
) {
  const socketDir = await mkdtemp(join(tmpdir(), 'kettu-rd-off-'))
  cleanups.push(() => rm(socketDir, { recursive: true, force: true }))
  const settings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled }
  const received: string[] = []
  const spawnProcess = vi.fn(() => fakeProgram(received))
  // Runs between the check and the start, where the program's socket is made.
  const preparing = vi.fn(() => {})
  const streamBus = new PluginStreamBus({
    platform: 'darwin',
    socketDir,
    openDataStream: () => Promise.reject(new Error('Not in this test')),
    permissions: { isEnabled: () => true, hasPermission: () => true },
  })
  cleanups.push(() => streamBus.dispose())
  const bind = streamBus.bindNativePluginSocket.bind(streamBus)
  streamBus.bindNativePluginSocket = (...args) => {
    preparing()
    return bind(...args)
  }
  const bridge = new LocalRemoteDesktopPluginBridge({
    platform: 'darwin',
    socketDir,
    dataDir: socketDir,
    spawnProcess,
    streamBus,
  })
  const service = new RemoteDesktopHostService({
    supported: true,
    platform: 'darwin',
    getSettings: () => settings,
    program: BINARY,
    guidePermission,
    bridge,
  })
  cleanups.push(async () => {
    await service.dispose()
    await bridge.dispose()
  })
  return { service, bridge, settings, spawnProcess, preparing, received, socketDir }
}

describe('permissions while Remote Desktop is off', () => {
  it('lets the local guide skip a prompt and refreshes the helper after a screen grant', async () => {
    const guide = vi.fn(async () => {})
    const h = await setUp(true, guide)
    await h.service.handleRequest(LOCAL, PROBE, {})
    await h.service.handleRequest(LOCAL, REQUEST, permission)
    expect(guide).toHaveBeenCalledOnce()
    expect(h.received).not.toContain('rd.requestPermission')
    await h.service.screenPermissionGranted()
    expect(h.spawnProcess).toHaveBeenCalledTimes(2)
    expect(h.received.slice(-3)).toEqual(['quit', 'kettu.handshake', 'rd.probe'])
    h.settings.enabled = false
    await h.service.screenPermissionGranted()
    await expect(h.service.handleRequest(LOCAL, REQUEST, permission)).rejects.toMatchObject({
      code: 'unavailable',
    })
    expect(guide).toHaveBeenCalledOnce()
    expect(h.spawnProcess).toHaveBeenCalledTimes(2)
  })

  it('uses only the output mute recovery path when disabled with an outstanding record', async () => {
    const h = await setUp(false)
    await h.service.start()
    expect(h.spawnProcess).not.toHaveBeenCalled()
    await writeFile(join(h.socketDir, 'audio-mute.json'), '{}')
    await h.service.start()
    expect(h.spawnProcess).toHaveBeenCalledExactlyOnceWith(
      BINARY,
      expect.objectContaining({ YUYU_RD_DATA_DIR: h.socketDir, YUYU_RD_RESTORE_ONLY: '1' }),
    )
    expect(h.received).toEqual(['quit'])
    expect(h.preparing).not.toHaveBeenCalled()
  })

  it('stops an idle mute-capable helper immediately when there is no record', async () => {
    const h = await setUp()
    h.spawnProcess.mockReturnValueOnce(
      fakeProgram(h.received, false, ['audio.capture', 'audio.mute']),
    )
    await h.service.start()
    expect(h.received).toEqual(['kettu.handshake', 'quit'])
  })

  describe.each([false, true])('while checking a mute record (present: %s)', (present) => {
    it.each(['panel', 'viewer', 'replace', 'stop'])(
      'discards a stale stat after %s',
      async (action) => {
        const h = await setUp()
        const path = join(h.socketDir, 'audio-mute.json')
        if (present) await writeFile(path, '{}')
        const checking = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        journal.pause = async (file) => {
          if (file !== path) return
          checking.resolve()
          await release.promise
        }
        h.spawnProcess.mockReturnValueOnce(
          fakeProgram(h.received, false, ['audio.capture', 'audio.mute'], true),
        )
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        const startup = h.service.start()
        try {
          expect(
            await Promise.race([
              checking.promise.then(() => 'checking'),
              startup.then(() => 'finished'),
            ]),
          ).toBe('checking')
          if (action === 'panel') {
            h.service.setPermissionPanelOpen(true)
          } else if (action === 'viewer') {
            vi.spyOn(h.bridge, 'openViewerStreams').mockResolvedValue({
              sendControl: async () => {},
              onControl: () => () => {},
              onVideoBytes: () => () => {},
              onClose: () => () => {},
              close: async () => {},
            })
            await h.service.handleRequest(LOCAL, 'remoteDesktop.open', { mode: 'view' })
            expect(h.service.getStatus().viewerCount).toBe(1)
          } else if (action === 'replace') {
            await h.bridge.ensureStarted(BINARY + '-new')
            expect(h.spawnProcess).toHaveBeenCalledTimes(2)
          } else {
            await h.bridge.stop()
          }
          const timers = vi.getTimerCount()
          const stop = vi.spyOn(h.bridge, 'stop')
          release.resolve()
          await startup
          expect(vi.getTimerCount()).toBe(timers)
          await vi.advanceTimersByTimeAsync(33_000)
          expect(stop).not.toHaveBeenCalled()
          expect(h.bridge.runState.state).toBe(action === 'stop' ? 'off' : 'running')
        } finally {
          journal.pause = undefined
          release.resolve()
          await startup
          vi.useRealTimers()
        }
      },
    )
  })

  it('keeps a pending mute alive after the startup probe, then rechecks idle state', async () => {
    const h = await setUp()
    await writeFile(join(h.socketDir, 'audio-mute.json'), '{"a":{"pending":{}}}')
    h.spawnProcess.mockReturnValueOnce(
      fakeProgram(h.received, false, ['audio.capture', 'audio.mute']),
    )
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await h.service.start()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(h.received).toEqual(['kettu.handshake'])
      await vi.advanceTimersByTimeAsync(3_000)
      expect(h.received).toEqual(['kettu.handshake', 'quit'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not stop a helper that became busy during the mute observation', async () => {
    const h = await setUp()
    const path = join(h.socketDir, 'audio-mute.json')
    await writeFile(path, '{"a":{"pending":{}}}')
    h.spawnProcess.mockReturnValueOnce(
      fakeProgram(h.received, false, ['audio.capture', 'audio.mute']),
    )
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await h.service.start()
      h.service.setPermissionPanelOpen(true)
      await rm(path)
      await vi.advanceTimersByTimeAsync(35_000)
      expect(h.received).toEqual(['kettu.handshake'])
      h.service.setPermissionPanelOpen(false)
      await vi.waitFor(() => expect(h.received).toEqual(['kettu.handshake', 'quit']))
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['enable', 'exit'])(
    'allows 30 seconds for recovery while disabled and hands off on %s',
    async (action) => {
      const h = await setUp(false)
      await writeFile(join(h.socketDir, 'audio-mute.json'), '{"a":{"pending":{}}}')
      const child = fakeProgram(h.received)
      const ready = Promise.withResolvers<void>()
      child.write = () => ready.resolve()
      const kill = vi.spyOn(child, 'kill')
      h.spawnProcess.mockReturnValueOnce(child)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const startup = h.service.start()
        await ready.promise
        await vi.advanceTimersByTimeAsync(30_000)
        expect(kill).not.toHaveBeenCalled()
        expect(h.preparing).not.toHaveBeenCalled()
        if (action === 'enable') {
          h.settings.enabled = true
          await h.bridge.ensureStarted(BINARY)
          expect(h.received).toEqual(['kettu.handshake'])
        } else {
          await h.service.dispose()
        }
        await startup
        expect(kill).toHaveBeenCalledExactlyOnceWith('SIGTERM')
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it('checks without starting the program', async () => {
    const h = await setUp(false)
    expect(await h.service.handleRequest(LOCAL, PROBE, {})).toEqual(h.service.getStatus())
    expect(h.service.getStatus()).toMatchObject({ installed: true, enabled: false })
    expect(h.preparing).not.toHaveBeenCalled()
    expect(h.spawnProcess).not.toHaveBeenCalled()
  })

  it('refuses to ask for a permission', async () => {
    const h = await setUp(false)
    await expect(h.service.handleRequest(LOCAL, REQUEST, permission)).rejects.toMatchObject({
      code: 'unavailable',
      message: expect.stringContaining('Turn on Remote Desktop'),
    })
    expect(h.preparing).not.toHaveBeenCalled()
    expect(h.spawnProcess).not.toHaveBeenCalled()
  })

  it('leaves a program that still runs alone once it is off', async () => {
    const h = await setUp()
    await h.bridge.ensureStarted(BINARY)
    h.settings.enabled = false
    h.received.length = 0
    await h.service.handleRequest(LOCAL, PROBE, {})
    await expect(h.service.handleRequest(LOCAL, REQUEST, permission)).rejects.toMatchObject({
      code: 'unavailable',
    })
    expect(h.received).toEqual([])
  })

  it('checks and asks as before while it is on', async () => {
    const h = await setUp()
    // Keep the probe in flight so both requests share the running helper until it is idle.
    const ready = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const probe = h.bridge.probe.bind(h.bridge)
    vi.spyOn(h.bridge, 'probe').mockImplementationOnce(async () => {
      const state = await probe()
      ready.resolve()
      await release.promise
      return state
    })
    const checking = h.service.handleRequest(LOCAL, PROBE, {})
    try {
      await ready.promise
      expect(await h.service.handleRequest(LOCAL, REQUEST, permission)).toMatchObject({
        permissions: { screenRecording: false, accessibility: true },
      })
      expect(h.spawnProcess).toHaveBeenCalledTimes(1)
      expect(h.received).toEqual(['kettu.handshake', 'rd.probe', 'rd.requestPermission'])
    } finally {
      release.resolve()
    }
    expect(await checking).toMatchObject({
      enabled: true,
      permissions: { screenRecording: false, accessibility: false },
    })
    // yuyu: The status is ready before an idle helper has finished exiting.
    await vi.waitFor(() => expect(h.bridge.runState).toEqual({ state: 'off' }))
  })

  it.each([PROBE, REQUEST])('returns %s before the idle helper exits', async (method) => {
    const h = await setUp()
    const stopping = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const stop = h.bridge.stop.bind(h.bridge)
    vi.spyOn(h.bridge, 'stop').mockImplementationOnce(async () => {
      stopping.resolve()
      await release.promise
      await stop()
    })
    const answer = h.service.handleRequest(LOCAL, method, permission)
    await stopping.promise
    try {
      const result = await Promise.race([answer, new Promise((resolve) => setImmediate(resolve))])
      expect(result).toMatchObject({ permissions: { screenRecording: false } })
      const next = h.service.handleRequest(LOCAL, PROBE, {})
      await new Promise((resolve) => setImmediate(resolve))
      expect(h.spawnProcess).toHaveBeenCalledOnce()
      expect(h.received).toHaveLength(2)
      release.resolve()
      await expect(next).resolves.toMatchObject({ enabled: true })
      expect(h.spawnProcess).toHaveBeenCalledTimes(2)
    } finally {
      release.resolve()
      await answer
    }
  })

  it.each([PROBE, REQUEST])('discards %s results on immediate helper exit', async (method) => {
    const h = await setUp()
    h.spawnProcess.mockImplementationOnce(() => fakeProgram(h.received, true))
    const status = await h.service.handleRequest(LOCAL, method, permission)
    expect(h.bridge.runState).toMatchObject({ state: 'failed', reason: 'crashed' })
    expect(status).toMatchObject({
      permissionsReady: false,
      permissions: { screenRecording: false, accessibility: false },
    })
    expect(h.service.getStatus().permissionsReady).toBe(false)
  })

  it('serves cached permissions to a phone after idle shutdown without restarting', async () => {
    const h = await setUp()
    await h.service.handleRequest(LOCAL, REQUEST, permission)
    await vi.waitFor(() => expect(h.bridge.runState).toEqual({ state: 'off' }))
    const phone = { kind: 'remote', deviceId: 'phone', deviceName: 'Phone', via: 'direct' } as const
    expect(await h.service.handleRequest(phone, 'remoteDesktop.status', {})).toMatchObject({
      permissions: { screenRecording: false, accessibility: true },
    })
    expect(h.spawnProcess).toHaveBeenCalledOnce()
    h.settings.enabled = false
    h.service.onSettingsChanged(h.settings)
    await vi.waitFor(() => expect(h.service.getStatus().permissions.accessibility).toBe(false))
  })

  it('reuses the helper for consecutive checks and prompts while a window is connected', async () => {
    const h = await setUp()
    const close = vi.fn()
    h.service.connectComputerLiveGate({
      close,
      onClose: vi.fn(),
      onMessage: vi.fn(),
      send: vi.fn(),
    })
    expect(await h.service.handleRequest(LOCAL, PROBE, {})).toMatchObject({
      enabled: true,
      permissions: { screenRecording: false, accessibility: false },
    })
    expect(await h.service.handleRequest(LOCAL, REQUEST, permission)).toMatchObject({
      permissions: { screenRecording: false, accessibility: true },
    })
    expect(h.spawnProcess).toHaveBeenCalledTimes(1)
    expect(h.received).toEqual(['kettu.handshake', 'rd.probe', 'rd.requestPermission'])
    expect(close).not.toHaveBeenCalled()
    h.settings.enabled = false
    h.service.onSettingsChanged(h.settings)
    expect(close).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(h.bridge.runState).toEqual({ state: 'off' }))
    expect(h.received.at(-1)).toBe('quit')
  })

  it('checks and asks as before while it is on, exiting when idle after each probe', async () => {
    const h = await setUp()
    expect(await h.service.handleRequest(LOCAL, PROBE, {})).toMatchObject({
      enabled: true,
      permissions: { screenRecording: false, accessibility: false },
    })
    await vi.waitFor(() => expect(h.bridge.runState).toEqual({ state: 'off' }))
    expect(await h.service.handleRequest(LOCAL, REQUEST, permission)).toMatchObject({
      permissions: { screenRecording: false, accessibility: true },
    })
    await vi.waitFor(() => expect(h.bridge.runState).toEqual({ state: 'off' }))
    expect(h.spawnProcess).toHaveBeenCalledTimes(2)
    expect(h.received).toEqual([
      'kettu.handshake',
      'rd.probe',
      'quit',
      'kettu.handshake',
      'rd.requestPermission',
      'quit',
    ])
  })
})

describe('turned off while the program is about to start', () => {
  it('starts nothing for a check, a request or a stream', async () => {
    const h = await setUp()
    h.preparing.mockImplementation(() => void (h.settings.enabled = false))
    const turnOn = () => void (h.settings.enabled = true)

    expect(await h.service.handleRequest(LOCAL, PROBE, {})).toMatchObject({ enabled: false })
    turnOn()
    await expect(h.service.handleRequest(LOCAL, REQUEST, permission)).rejects.toMatchObject({
      code: 'unavailable',
    })
    turnOn()
    await expect(h.service.handleRequest(LOCAL, 'remoteDesktop.open', {})).rejects.toMatchObject({
      code: 'forbidden',
    })

    expect(h.preparing).toHaveBeenCalledTimes(3)
    expect(h.spawnProcess).not.toHaveBeenCalled()
    expect(h.bridge.runState).toEqual({ state: 'off' })

    // On again, it starts.
    turnOn()
    h.preparing.mockImplementation(() => {})
    expect(await h.service.handleRequest(LOCAL, PROBE, {})).toMatchObject({ enabled: true })
    expect(h.spawnProcess).toHaveBeenCalledTimes(1)
  })
})

describe('turned off while the program runs', () => {
  it('keeps a window gate during the screen permission restart', async () => {
    const h = await setUp()
    await h.bridge.ensureStarted(BINARY)
    const close = vi.fn()
    h.service.connectComputerLiveGate({
      close,
      onClose: vi.fn(),
      onMessage: vi.fn(),
      send: vi.fn(),
    })
    await h.service.screenPermissionGranted()
    expect(h.received).toContain('quit')
    expect(close).not.toHaveBeenCalled()
    h.settings.enabled = false
    h.service.onSettingsChanged(h.settings)
    expect(close).toHaveBeenCalledOnce()
  })

  it('keeps a new window gate through idle shutdown but closes it on disable', async () => {
    const h = await setUp()
    const stopping = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const stop = h.bridge.stop.bind(h.bridge)
    vi.spyOn(h.bridge, 'stop').mockImplementationOnce(async () => {
      stopping.resolve()
      await release.promise
      await stop()
    })
    const probe = h.service.handleRequest(LOCAL, PROBE, {})
    const close = vi.fn()
    try {
      await stopping.promise
      h.service.connectComputerLiveGate({
        close,
        onClose: vi.fn(),
        onMessage: vi.fn(),
        send: vi.fn(),
      })
    } finally {
      release.resolve()
      await probe
    }
    await vi.waitFor(() => expect(h.bridge.runState).toEqual({ state: 'off' }))
    expect(close).not.toHaveBeenCalled()

    h.settings.enabled = false
    h.service.onSettingsChanged(h.settings)
    expect(close).toHaveBeenCalledOnce()
  })

  it('refuses a viewer waiting for a probe to finish stopping after the switch goes off', async () => {
    const h = await setUp()
    const stopping = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const stop = h.bridge.stop.bind(h.bridge)
    vi.spyOn(h.bridge, 'stop').mockImplementationOnce(async () => {
      stopping.resolve()
      await release.promise
      await stop()
    })
    const probe = h.service.handleRequest(LOCAL, PROBE, {})
    await stopping.promise
    const viewer = h.service.handleRequest(LOCAL, 'remoteDesktop.open', {})
    h.settings.enabled = false
    release.resolve()
    await expect(viewer).rejects.toMatchObject({ code: 'forbidden' })
    await probe
    expect(h.spawnProcess).toHaveBeenCalledOnce()
    expect(h.bridge.runState.state).toBe('off')
  })

  it('stops the program', async () => {
    const h = await setUp()
    await h.bridge.ensureStarted(BINARY)
    expect(h.bridge.runState.state).toBe('running')
    h.settings.enabled = false
    h.service.onSettingsChanged(h.settings)
    await vi.waitFor(() => expect(h.bridge.runState).toEqual({ state: 'off' }))
    expect(h.received.at(-1)).toBe('quit')
  })
})

describe('live checks in flight', () => {
  it.each([
    ['off', 'remote_disabled'],
    ['computer', 'disabled'],
    ['lock', 'locked'],
    ['quit', 'remote_disabled'],
    ['revoke', 'idle'],
  ] as const)('rejects a late screen grant after %s', async (action, reason) => {
    const settings = { ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }
    const answer = Promise.withResolvers<boolean>()
    let enabled = true
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => settings,
      program: BINARY,
      getComputerUseEnabled: () => enabled,
      hasScreenRecording: () => answer.promise,
    })
    cleanups.push(() => service.dispose())
    const check = service.computerLiveUnavailable()
    if (action === 'off') settings.enabled = false
    if (action === 'computer') enabled = false
    if (action === 'lock') service.onScreenLockChanged(true)
    if (action === 'quit') await service.dispose()
    if (action === 'revoke') service.revokeComputerLive('idle')
    answer.resolve(true)
    expect(await check).toBe(reason)
  })

  it('asks about recording while the lock check is pending', async () => {
    const lock = Promise.withResolvers<boolean>()
    const recording = vi.fn(async () => true)
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }),
      program: BINARY,
      hasScreenRecording: recording,
      isScreenLocked: () => lock.promise,
    })
    cleanups.push(() => service.dispose())
    const check = service.computerLiveUnavailable()
    lock.resolve(false)
    expect(recording).toHaveBeenCalledOnce()
    expect(await check).toBeNull()
  })
})

describe('permission refresh during startup', () => {
  it.each(['probe', 'viewer', 'agent'])(
    'defers overlapping grants during a %s handshake',
    async (kind) => {
      const h = await setUp()
      const ready = Promise.withResolvers<void>()
      const start = h.bridge.ensureStarted.bind(h.bridge)
      vi.spyOn(h.bridge, 'ensureStarted').mockImplementationOnce(async (...args) => {
        await ready.promise
        return start(...args)
      })
      const stop = vi.spyOn(h.bridge, 'stop')
      const connecting =
        kind === 'agent'
          ? h.service.handleAgentCall(
              'local',
              {
                sourceHostName: 'Local',
                sourceSessionId: 'session',
                sessionTitle: 'Session',
                agentId: 'agent',
                agentName: 'Agent',
              },
              'computer_screen_snapshot',
              {},
            )
          : h.service
              .handleRequest(LOCAL, kind === 'probe' ? PROBE : 'remoteDesktop.open', {})
              .catch((error: unknown) => error)
      expect(h.bridge.ensureStarted).toHaveBeenCalledOnce()
      const grants = [h.service.screenPermissionGranted(), h.service.screenPermissionGranted()]
      const interrupted = stop.mock.calls.length
      ready.resolve()
      await connecting
      await Promise.all(grants)
      expect(interrupted).toBe(0)
      await vi.waitFor(() =>
        expect(h.received.filter((type) => type === 'kettu.handshake')).toHaveLength(2),
      )
      expect(stop).toHaveBeenCalledOnce()
    },
  )

  it('does not ask the helper after the guide closed during startup', async () => {
    let active = true
    const h = await setUp(true, async (kind, ask) => ask(kind, () => active))
    h.preparing.mockImplementation(() => {
      active = false
    })
    await h.service.handleRequest(LOCAL, REQUEST, permission)
    expect(h.received).not.toContain('rd.requestPermission')
  })
})
