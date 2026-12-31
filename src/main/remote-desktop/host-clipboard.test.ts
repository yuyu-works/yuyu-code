import { setTimeout as delay } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'
import { shortcutEvents } from '@shared/remote-desktop-shortcuts'
import type { PortChannel } from '@shared/port-channel'
import {
  DEFAULT_REMOTE_DESKTOP_SETTINGS,
  encodeRemoteDesktopControlMessage,
  REMOTE_DESKTOP_CONTROL_CHANNEL,
  RemoteDesktopControlDecoder,
  type RemoteDesktopHostToPluginControl,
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

const none = (): (() => void) => () => {}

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

async function connect({
  platform = 'darwin' as NodeJS.Platform,
  shareClipboard = true,
  meta = { mode: 'control', clipboard: true } as Record<string, unknown>,
  isScreenLocked,
}: {
  platform?: NodeJS.Platform
  shareClipboard?: boolean
  meta?: Record<string, unknown>
  isScreenLocked?: () => Promise<boolean | null>
} = {}) {
  const toEngine: RemoteDesktopHostToPluginControl[] = []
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
      sendControl: async (message) => void toEngine.push(message),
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
      await delay(20)
      clipboard.held = { kind: 'text', text }
    }) as RemoteDesktopOwnClipboard['write'],
  }
  const service = new RemoteDesktopHostService({
    supported: true,
    platform,
    getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true, shareClipboard }),
    program: '/mock/bin',
    bridge,
    clipboard,
    ...(isScreenLocked ? { isScreenLocked } : {}),
  })
  const control = lane()
  const caller = {
    deviceId: '8'.repeat(32),
    deviceName: 'Laptop',
    via: 'p2p',
    role: 'owner',
  } as const
  const open = { viewerId: 'one', codec: 'h264', ...meta }
  service.connectDataLanePort(caller, REMOTE_DESKTOP_CONTROL_CHANNEL, open, control.port)
  const came = () => {
    const decoder = new RemoteDesktopControlDecoder()
    return control.written.flatMap((chunk) => {
      const decoded = decoder.push(chunk)
      return decoded.ok ? decoded.messages : []
    })
  }
  // The host says it is ready, and passes on that its engine is.
  await vi.waitFor(() => expect(came()).toHaveLength(1))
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
  const ready = came()
  return {
    service,
    clipboard,
    ready,
    came,
    send: (message: RemoteDesktopViewerToHostControl) =>
      control.push(encodeRemoteDesktopControlMessage(message)),
    inputs: () => toEngine.flatMap((message) => (message.type === 'input' ? [message.event] : [])),
  }
}

const ENTER = { kind: 'key', code: 'Enter', action: 'press' } as const
const pasteOf = (text: string) => clipboardParts(0, text, true)[0]!

describe('the clipboard of a computer under control', () => {
  it('announces literal modifier handling in both Mac ready messages', async () => {
    const { service, ready, send, inputs } = await connect()
    try {
      expect(ready).toMatchObject([
        { capabilities: ['input.literal'] },
        { capabilities: ['input.literal'] },
      ])
      const events = ['Space', 'KeyW']
        .flatMap((code) => shortcutEvents({ code, modifiers: ['ctrl'] }))
        .map((event) => ({ ...event, literal: true as const }))
      for (const event of events) send({ type: 'input', event })
      await vi.waitFor(() => expect(inputs()).toEqual(events))
    } finally {
      await service.dispose()
    }
  })
  it('discards partial pastes across a display switch', async () => {
    const s = await connect()
    try {
      const first = { ...pasteOf('old'), parts: 2 }
      s.send(first)
      s.send({ type: 'session.selectDisplay', displayIndex: 1 })
      s.send({ ...first, part: 1, text: 'screen' })
      s.send({ type: 'input', event: ENTER })
      await vi.waitFor(() => expect(s.inputs()).toContainEqual(ENTER))
      expect(s.inputs()).toEqual([ENTER])
    } finally {
      await s.service.dispose()
    }
  })

  it.each([
    ['darwin', 'meta'],
    ['win32', 'ctrl'],
  ] as const)('gets a pasted text on %s before it is pasted and Enter follows', async (os, key) => {
    const { clipboard, send, inputs, ready } = await connect({ platform: os })
    expect(ready).toMatchObject([{ clipboard: true }, { clipboard: true }])
    send(pasteOf('hello'))
    send({ type: 'input', event: ENTER })
    await delay(80)
    expect(clipboard.held).toEqual({ kind: 'text', text: 'hello' })
    const paste = { kind: 'key', code: 'KeyV', action: 'press', modifiers: [key] }
    expect(inputs()).toEqual([paste])
    await vi.waitFor(() => expect(inputs()).toEqual([paste, ENTER]))
  })

  it('keeps the newest of the texts that come while one is being written', async () => {
    const { clipboard, send } = await connect()
    const written: string[] = []
    const ends: (() => void)[] = []
    clipboard.write = (text, signal) =>
      new Promise((resolve, reject) => {
        written.push(text)
        ends.push(resolve)
        signal?.addEventListener('abort', () => reject(new Error('A newer text came')))
      })
    const copy = (id: number, text: string) => send(clipboardParts(id, text)[0]!)
    copy(0, 'first')
    await vi.waitFor(() => expect(written).toEqual(['first']))
    // The first makes way at once, though its clipboard is still in use.
    copy(1, 'second')
    copy(2, 'third')
    await vi.waitFor(() => expect(written).toEqual(['first', 'third']))
    ends[1]!()
  })

  it('pastes every text that was pasted, in order', async () => {
    const { clipboard, send, inputs } = await connect()
    const written: string[] = []
    const { write } = clipboard
    clipboard.write = async (text) => {
      written.push(text)
      await write(text)
    }
    for (const text of ['one', 'two']) send(pasteOf(text))
    await vi.waitFor(() => expect(inputs()).toHaveLength(2))
    expect(written).toEqual(['one', 'two'])
    expect(inputs().map((event) => event.kind)).toEqual(['key', 'key'])
  })

  it('gives what is copied there to the device that controls it', async () => {
    const { clipboard, send, came } = await connect()
    send({ type: 'input', event: { kind: 'key', code: 'KeyC', action: 'down' } })
    await delay(20)
    clipboard.held = { kind: 'text', text: 'copied' }
    await delay(150)
    expect(came()).toContainEqual(clipboardParts(0, 'copied')[0])
  })

  it('has a paste typed when it does not share', async () => {
    const { clipboard, send, inputs, ready } = await connect({ shareClipboard: false })
    expect(ready).toMatchObject([{ clipboard: false }, { clipboard: false }])
    send(pasteOf('hello'))
    await delay(60)
    expect(clipboard.held).toEqual({ kind: 'none' })
    expect(inputs()).toEqual([{ kind: 'text', text: 'hello' }])
  })

  it.each([
    ['only watches', { mode: 'view', clipboard: true }],
    ['is too old to share', { mode: 'control' }],
  ])('has nothing to do with a device that %s', async (_, meta) => {
    const { clipboard, send, inputs, came } = await connect({ meta })
    send(pasteOf('hello'))
    send({ type: 'input', event: { kind: 'key', code: 'KeyC', action: 'down' } })
    clipboard.held = { kind: 'text', text: 'copied' }
    await delay(200)
    expect(clipboard.held).toEqual({ kind: 'text', text: 'copied' })
    expect(inputs().map((event) => event.kind)).not.toContain('text')
    expect(inputs()).not.toContainEqual(expect.objectContaining({ code: 'KeyV' }))
    expect(came()).not.toContainEqual(expect.objectContaining({ type: 'clipboard' }))
  })

  it('stops clipboard sync while locked without blocking input, and resumes after unlock without sending locked copies', async () => {
    let locked = false
    const { service, clipboard, send, inputs, came } = await connect({
      isScreenLocked: async () => locked,
    })

    locked = true
    service.onScreenLockChanged(true)
    clipboard.held = { kind: 'text', text: 'secret-while-locked' }

    // Host clipboard changes while locked must not be sent to the remote device.
    send({ type: 'input', event: { kind: 'key', code: 'KeyC', action: 'down' } })
    // Incoming remote clipboard sync and paste while locked must be ignored (no write, no Cmd+V, no typing).
    send(clipboardParts(1, 'remote-sync-while-locked')[0]!)
    send(pasteOf('remote-paste-while-locked'))
    // Keyboard and mouse input must still reach the plugin so the user can unlock the screen.
    const keyEvent = { kind: 'key', code: 'KeyA', action: 'press' } as const
    const mouseEvent = {
      kind: 'mouseButton',
      action: 'down',
      button: 'left',
      x: 0.5,
      y: 0.5,
    } as const
    send({ type: 'input', event: keyEvent })
    send({ type: 'input', event: mouseEvent })

    await delay(200)
    expect(clipboard.held).toEqual({ kind: 'text', text: 'secret-while-locked' })
    expect(came()).not.toContainEqual(expect.objectContaining({ type: 'clipboard' }))
    expect(inputs()).toContainEqual(keyEvent)
    expect(inputs()).toContainEqual(mouseEvent)
    expect(inputs()).not.toContainEqual(expect.objectContaining({ code: 'KeyV' }))
    expect(inputs()).not.toContainEqual({ kind: 'text', text: 'remote-paste-while-locked' })

    // Unlocking restores clipboard sharing, without retroactively sending what was copied while locked.
    locked = false
    service.onScreenLockChanged(false)
    await delay(40)
    send({ type: 'input', event: { kind: 'key', code: 'KeyC', action: 'down' } })
    await delay(200)
    expect(came()).not.toContainEqual(
      expect.objectContaining({ type: 'clipboard', text: 'secret-while-locked' }),
    )

    // New copies after unlock are shared, and remote clipboard writes work again.
    send({ type: 'input', event: { kind: 'key', code: 'KeyC', action: 'down' } })
    await delay(20)
    clipboard.held = { kind: 'text', text: 'copied-after-unlock' }
    await delay(150)
    expect(came()).toContainEqual(
      expect.objectContaining({ type: 'clipboard', text: 'copied-after-unlock' }),
    )

    send(clipboardParts(2, 'from-remote-after-unlock')[0]!)
    await vi.waitFor(() =>
      expect(clipboard.held).toEqual({ kind: 'text', text: 'from-remote-after-unlock' }),
    )
    await service.dispose()
  })

  it('blocks clipboard when connecting to an already-locked host and recovers on unlock', async () => {
    let locked = true
    const { service, clipboard, send, inputs, came } = await connect({
      isScreenLocked: async () => locked,
    })
    clipboard.held = { kind: 'text', text: 'already-locked' }

    send(pasteOf('should-not-write'))
    send({ type: 'input', event: { kind: 'key', code: 'KeyC', action: 'down' } })
    send({ type: 'input', event: ENTER })
    await delay(200)

    expect(clipboard.held).toEqual({ kind: 'text', text: 'already-locked' })
    expect(came()).not.toContainEqual(expect.objectContaining({ type: 'clipboard' }))
    expect(inputs()).toContainEqual(ENTER)
    expect(inputs()).not.toContainEqual(expect.objectContaining({ code: 'KeyV' }))
    expect(inputs()).not.toContainEqual({ kind: 'text', text: 'should-not-write' })

    locked = false
    service.onScreenLockChanged(false)
    await delay(40)
    send(clipboardParts(3, 'now-unlocked')[0]!)
    await vi.waitFor(() => expect(clipboard.held).toEqual({ kind: 'text', text: 'now-unlocked' }))
    await service.dispose()
  })

  it('keeps clipboard blocked when a later screen lock probe returns unknown', async () => {
    let answer: boolean | null = true
    let probes = 0
    const { service, clipboard, send, inputs, came } = await connect({
      isScreenLocked: async () => {
        probes += 1
        return answer
      },
    })
    await vi.waitFor(() => expect(probes).toBeGreaterThanOrEqual(2))

    // A second viewer triggers a fresh lock probe that cannot tell whether the screen is locked.
    answer = null
    const beforeSecond = probes
    const viewerTwo = lane()
    service.connectDataLanePort(
      { deviceId: '9'.repeat(32), deviceName: 'Tablet', via: 'p2p', role: 'owner' },
      REMOTE_DESKTOP_CONTROL_CHANNEL,
      { viewerId: 'two', codec: 'h264', mode: 'view' },
      viewerTwo.port,
    )
    await vi.waitFor(() => expect(probes).toBeGreaterThan(beforeSecond))
    await delay(40)

    clipboard.held = { kind: 'text', text: 'secret-still-locked' }
    send(clipboardParts(1, 'remote-sync-after-unknown')[0]!)
    send(pasteOf('remote-paste-after-unknown'))
    send({ type: 'input', event: { kind: 'key', code: 'KeyC', action: 'down' } })
    send({ type: 'input', event: ENTER })
    await delay(200)

    expect(clipboard.held).toEqual({ kind: 'text', text: 'secret-still-locked' })
    expect(came()).not.toContainEqual(expect.objectContaining({ type: 'clipboard' }))
    expect(inputs()).toContainEqual(ENTER)
    expect(inputs()).not.toContainEqual(expect.objectContaining({ code: 'KeyV' }))
    expect(inputs()).not.toContainEqual({ kind: 'text', text: 'remote-paste-after-unknown' })
    await service.dispose()
  })

  it.each([
    ['returns null', async () => null],
    [
      'throws',
      async () => {
        throw new Error('cannot query screen lock')
      },
    ],
  ])('keeps clipboard working when isScreenLocked %s', async (_label, isScreenLocked) => {
    const { service, clipboard, send, came } = await connect({ isScreenLocked })
    send(clipboardParts(0, 'remote-when-unknown')[0]!)
    await vi.waitFor(() =>
      expect(clipboard.held).toEqual({ kind: 'text', text: 'remote-when-unknown' }),
    )

    send({ type: 'input', event: { kind: 'key', code: 'KeyC', action: 'down' } })
    await delay(20)
    clipboard.held = { kind: 'text', text: 'host-when-unknown' }
    await vi.waitFor(() =>
      expect(came()).toContainEqual(
        expect.objectContaining({ type: 'clipboard', text: 'host-when-unknown' }),
      ),
    )
    await service.dispose()
  })
})
