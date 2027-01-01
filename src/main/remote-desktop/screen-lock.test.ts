import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PortChannel } from '@shared/port-channel'
import {
  DEFAULT_REMOTE_DESKTOP_SETTINGS,
  encodeRemoteDesktopControlMessage,
  REMOTE_DESKTOP_CONTROL_CHANNEL,
  RemoteDesktopControlDecoder,
  type RemoteDesktopPluginToHostControl,
  type RemoteDesktopViewerToHostControl,
} from '@shared/remote-desktop'
import {
  clipboardParts,
  type ClipboardText,
  type RemoteDesktopOwnClipboard,
} from '@shared/remote-desktop-clipboard'
import { RemoteDesktopHostService, type RemoteDesktopLanePortMessage } from './host-service'
import type { RemoteDesktopPluginBridge, RemoteDesktopPluginState } from './plugin-bridge'
import { LOCK_SETTLE_MS, resolveScreenLocked, type ScreenLockFlags } from './screen-lock'
import { LOCK_RECHECK_MS } from './screen-lock-notices'

const none = (): (() => void) => () => {}

function isNoticeMessage(message: unknown): message is { type: 'notice'; code: string } {
  return (
    typeof message === 'object' &&
    message !== null &&
    'type' in message &&
    message.type === 'notice' &&
    'code' in message &&
    typeof message.code === 'string'
  )
}

function lane() {
  let listener: (message: RemoteDesktopLanePortMessage) => void = () => {}
  const written: Uint8Array[] = []
  const port: PortChannel<RemoteDesktopLanePortMessage> = {
    send: (message) => {
      if (message.type === 'lane.data') written.push(message.data)
    },
    onMessage: (next) => {
      listener = next as typeof listener
    },
    onClose: () => {},
    close: () => {},
  }
  return {
    port,
    written,
    push: (data: Uint8Array) => listener({ type: 'lane.data', data }),
  }
}

describe('resolveScreenLocked', () => {
  it('trusts a live OS unlock answer even when the latched screenLocked flag is still true', async () => {
    const querySystem = vi.fn(async () => false)
    await expect(
      resolveScreenLocked({ screenLocked: true, suspended: false }, querySystem),
    ).resolves.toBe(false)
    expect(querySystem).toHaveBeenCalledTimes(1)
  })

  it('falls back to locked when screenLocked is true and the OS cannot answer', async () => {
    await expect(
      resolveScreenLocked({ screenLocked: true, suspended: false }, async () => null),
    ).resolves.toBe(true)
    await expect(
      resolveScreenLocked({ screenLocked: true, suspended: false }, async () => {
        throw new Error('ioreg timed out')
      }),
    ).resolves.toBe(true)
    await expect(
      resolveScreenLocked({ screenLocked: false, suspended: false }, async () => null),
    ).resolves.toBeNull()
  })

  it('always reports locked while suspended regardless of the OS query', async () => {
    const querySystem = vi.fn(async () => false)
    await expect(
      resolveScreenLocked({ screenLocked: false, suspended: true }, querySystem),
    ).resolves.toBe(true)
    await expect(
      resolveScreenLocked({ screenLocked: true, suspended: true }, querySystem),
    ).resolves.toBe(true)
    expect(querySystem).not.toHaveBeenCalled()
  })

  it('trusts a lock event over the OS while its answer may be from before the lock', async () => {
    vi.useFakeTimers()
    try {
      const flags = { screenLocked: true, suspended: false, lockedAt: performance.now() }
      const unlocked = async (): Promise<boolean> => false
      await expect(resolveScreenLocked(flags, unlocked)).resolves.toBe(true)
      vi.advanceTimersByTime(LOCK_SETTLE_MS - 1)
      await expect(resolveScreenLocked(flags, unlocked)).resolves.toBe(true)
      // An unlock ends that at once, and otherwise the OS has its say in the end.
      await expect(resolveScreenLocked({ ...flags, screenLocked: false }, unlocked)).resolves.toBe(
        false,
      )
      vi.advanceTimersByTime(1)
      await expect(resolveScreenLocked(flags, unlocked)).resolves.toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('remote desktop recovery from missed unlock or wake events', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  async function connectWithFlags(
    flags: ScreenLockFlags,
    getSystemLocked: () => Promise<boolean | null>,
  ) {
    let fromEngine: (message: RemoteDesktopPluginToHostControl) => void = () => {}
    const state: RemoteDesktopPluginState = {
      version: '1.0.0',
      hardwareEncoder: true,
      permissions: { screenRecording: true, accessibility: true },
      displays: [
        { id: 1, index: 0, name: 'Screen', width: 800, height: 600, scaleFactor: 1, primary: true },
      ],
      capabilities: [],
    }
    const bridge: RemoteDesktopPluginBridge = {
      runState: { state: 'running' },
      state,
      onStateChange: none,
      onRunStateChange: none,
      ensureStarted: async () => state,
      probe: async () => state,
      requestPermission: async () => state,
      openViewerStreams: async () => ({
        sendControl: async () => {},
        onControl: (listener) => {
          fromEngine = listener
          return () => {}
        },
        onVideoBytes: none,
        onClose: none,
        close: async () => {},
      }),
      disconnectAll: async () => {},
      stop: async () => {},
    }
    const clipboard = {
      held: { kind: 'none' } as ClipboardText,
      read: async () => clipboard.held,
      write: (async (text) => {
        clipboard.held = { kind: 'text', text }
      }) as RemoteDesktopOwnClipboard['write'],
    }
    const service = new RemoteDesktopHostService({
      supported: true,
      platform: 'darwin',
      getSettings: () => ({
        ...DEFAULT_REMOTE_DESKTOP_SETTINGS,
        enabled: true,
        shareClipboard: true,
      }),
      program: '/mock/bin',
      bridge,
      clipboard,
      isScreenLocked: () => resolveScreenLocked(flags, getSystemLocked),
    })
    const control = lane()
    service.connectDataLanePort(
      { deviceId: '8'.repeat(32), deviceName: 'Laptop', via: 'p2p', role: 'owner' },
      REMOTE_DESKTOP_CONTROL_CHANNEL,
      { viewerId: 'one', codec: 'h264', mode: 'control', clipboard: true },
      control.port,
    )
    const came = () => {
      const decoder = new RemoteDesktopControlDecoder()
      return control.written.flatMap((chunk) => {
        const decoded = decoder.push(chunk)
        return decoded.ok ? decoded.messages : []
      })
    }
    await vi.advanceTimersByTimeAsync(0)
    fromEngine({
      type: 'session.ready',
      viewerId: 'one',
      displays: state.displays,
      activeDisplayIndex: 0,
      codec: 'h264',
      hardware: true,
      width: 800,
      height: 600,
    })
    await vi.advanceTimersByTimeAsync(0)
    return {
      service,
      clipboard,
      came,
      notices: () => came().flatMap((message) => (isNoticeMessage(message) ? [message.code] : [])),
      /** Another device connects, which has the system asked. */
      connectAnother: async (): Promise<void> => {
        service.connectDataLanePort(
          { deviceId: '9'.repeat(32), deviceName: 'Tablet', via: 'p2p', role: 'owner' },
          REMOTE_DESKTOP_CONTROL_CHANNEL,
          { viewerId: 'two', codec: 'h264', mode: 'view' },
          lane().port,
        )
        await vi.advanceTimersByTimeAsync(0)
      },
      send: (message: RemoteDesktopViewerToHostControl) =>
        control.push(encodeRemoteDesktopControlMessage(message)),
    }
  }

  it('clears the lock notice and restores clipboard when the OS reports unlocked despite a stuck flag', async () => {
    const flags: ScreenLockFlags = { screenLocked: false, suspended: false }
    let systemLocked: boolean | null = false
    const { service, clipboard, came, notices, send } = await connectWithFlags(
      flags,
      async () => systemLocked,
    )

    // Computer locks: viewer gets screen_locked notice and clipboard pauses.
    flags.screenLocked = true
    systemLocked = true
    service.onScreenLockChanged(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(notices()).toEqual(['screen_locked'])

    // While OS cannot answer, the latched flag keeps the session locked.
    systemLocked = null
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS)
    expect(notices()).toEqual(['screen_locked'])
    send(clipboardParts(1, 'blocked-while-unknown')[0]!)
    await vi.advanceTimersByTimeAsync(0)
    expect(clipboard.held).toEqual({ kind: 'none' })

    // Unlock event is missed (flags.screenLocked remains true), but the OS reports unlocked.
    systemLocked = false
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS)
    expect(notices()).toEqual(['screen_locked', 'screen_unlocked'])

    // Clipboard resumes in both directions.
    send(clipboardParts(2, 'from-remote-after-recheck')[0]!)
    await vi.advanceTimersByTimeAsync(0)
    expect(clipboard.held).toEqual({ kind: 'text', text: 'from-remote-after-recheck' })

    await vi.advanceTimersByTimeAsync(300)
    send({
      type: 'input',
      event: { kind: 'key', code: 'KeyC', action: 'down', modifiers: ['meta'] },
    })
    clipboard.held = { kind: 'text', text: 'from-host-after-recheck' }
    await vi.advanceTimersByTimeAsync(200)
    expect(came()).toContainEqual(
      expect.objectContaining({ type: 'clipboard', text: 'from-host-after-recheck' }),
    )

    // While suspended, even an OS unlocked answer keeps the screen locked until wake clears it.
    flags.suspended = true
    service.onScreenLockChanged(true)
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS)
    expect(notices()).toEqual(['screen_locked', 'screen_unlocked', 'screen_locked'])
    send(clipboardParts(3, 'blocked-while-suspended')[0]!)
    await vi.advanceTimersByTimeAsync(0)
    expect(clipboard.held).toEqual({ kind: 'text', text: 'from-host-after-recheck' })

    flags.suspended = false
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS)
    expect(notices()).toEqual([
      'screen_locked',
      'screen_unlocked',
      'screen_locked',
      'screen_unlocked',
    ])
    send(clipboardParts(4, 'from-remote-after-wake')[0]!)
    await vi.advanceTimersByTimeAsync(0)
    expect(clipboard.held).toEqual({ kind: 'text', text: 'from-remote-after-wake' })

    await service.dispose()
  })

  it('closes the clipboard again that an old answer opened on a locked computer', async () => {
    const flags: ScreenLockFlags = { screenLocked: false, suspended: false }
    let systemLocked = false
    const { service, clipboard, connectAnother, send } = await connectWithFlags(
      flags,
      async () => systemLocked,
    )
    flags.screenLocked = true
    service.onScreenLockChanged(true)
    await connectAnother()

    systemLocked = true
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS)
    send(clipboardParts(1, 'while-locked')[0]!)
    await vi.advanceTimersByTimeAsync(0)
    expect(clipboard.held).toEqual({ kind: 'none' })
    await service.dispose()
  })

  it('opens the clipboard again that an old answer closed on an unlocked computer', async () => {
    const flags: ScreenLockFlags = { screenLocked: false, suspended: false }
    let systemLocked: boolean | null = false
    const { service, clipboard, connectAnother, send } = await connectWithFlags(
      flags,
      async () => systemLocked,
    )
    service.onScreenLockChanged(true)
    service.onScreenLockChanged(false)
    systemLocked = true
    await connectAnother()
    send(clipboardParts(1, 'too-early')[0]!)
    await vi.advanceTimersByTimeAsync(0)
    expect(clipboard.held).toEqual({ kind: 'none' })

    // It is asked until it can tell.
    systemLocked = null
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS)
    systemLocked = false
    await vi.advanceTimersByTimeAsync(LOCK_RECHECK_MS)
    send(clipboardParts(2, 'unlocked')[0]!)
    await vi.advanceTimersByTimeAsync(0)
    expect(clipboard.held).toEqual({ kind: 'text', text: 'unlocked' })
    await service.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })
})
