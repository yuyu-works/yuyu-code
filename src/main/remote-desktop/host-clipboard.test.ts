import { setTimeout as delay } from 'node:timers/promises'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import vectors from '@shared/remote/rd-shortcut-vectors.json'
import { shortcutEvents } from '@shared/remote-desktop-shortcuts'
import type { PortChannel } from '@shared/port-channel'
import {
  DEFAULT_REMOTE_DESKTOP_SETTINGS,
  encodeRemoteDesktopControlMessage,
  encodeRemoteDesktopVideoFrame,
  REMOTE_DESKTOP_CONTROL_CHANNEL,
  RemoteDesktopControlDecoder,
  type RemoteDesktopHostToPluginControl,
  type RemoteDesktopHostToViewerControl,
  type RemoteDesktopInputEvent,
  type RemoteDesktopPluginToHostControl,
  type RemoteDesktopViewerToHostControl,
} from '@shared/remote-desktop'
import {
  clipboardParts,
  type ClipboardText,
  type RemoteDesktopOwnClipboard,
} from '@shared/remote-desktop-clipboard'
import { clipFrame, IMAGE_PASTE_WAIT_MS, imageInfo } from '@shared/remote-desktop-clip'
import { FileShelf } from './clipboard-files'
import { RemoteDesktopHostService, type RemoteDesktopLanePortMessage } from './host-service'
import type {
  CoverResult,
  RemoteDesktopPluginBridge,
  RemoteDesktopPluginState,
  ScreenCover,
} from './plugin-bridge'

const none = (): (() => void) => () => {}

function lane(onData?: (data: Uint8Array, ack: (withdrawn?: true) => void) => void) {
  let listener: (message: RemoteDesktopLanePortMessage) => void = () => {}
  const connected = Promise.withResolvers<void>()
  const written: Uint8Array[] = []
  const ack = (withdrawn?: true) =>
    listener(withdrawn ? { type: 'lane.written', withdrawn: true } : { type: 'lane.written' })
  const port: PortChannel<RemoteDesktopLanePortMessage> = {
    send: (message) => {
      if (message.type === 'lane.ack') {
        if (message.ok) connected.resolve()
        else connected.reject(new Error(message.error.message))
      }
      if (message.type === 'lane.data') {
        written.push(message.data)
        if (onData) onData(message.data, ack)
        else ack()
      }
    },
    onMessage: (next) => {
      listener = next as typeof listener
    },
    onClose: () => {},
    close: () => {},
  }
  return {
    port,
    connected: connected.promise,
    written,
    disconnect: () => listener({ type: 'lane.close' }),
    push: (data: Uint8Array) => listener({ type: 'lane.data', data }),
    picture: (bytes: number) => listener({ type: 'lane.picture', bytes }),
  }
}

async function connect({
  platform = 'darwin' as NodeJS.Platform,
  via = 'p2p',
  shareClipboard = true,
  meta = { mode: 'control', clipboard: true } as Record<string, unknown>,
  isScreenLocked,
  cover,
  media,
  onPaste,
}: {
  onPaste?: () => void
  platform?: NodeJS.Platform
  via?: 'p2p' | 'relay'
  shareClipboard?: boolean
  meta?: Record<string, unknown>
  isScreenLocked?: () => Promise<boolean | null>
  cover?: ScreenCover
  media?: Pick<RemoteDesktopOwnClipboard, 'sequence' | 'readImage' | 'writeImage'> & {
    shelf?: FileShelf
  }
} = {}) {
  const toEngine: RemoteDesktopHostToPluginControl[] = []
  let fromEngine: (message: RemoteDesktopPluginToHostControl) => void = () => {}
  let videoBytes: (bytes: Uint8Array) => void = () => {}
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
    cover,
    capturePause: !!cover,
    runState: { state: 'running' },
    state,
    onStateChange: none,
    onRunStateChange: none,
    ensureStarted: async () => state,
    probe: async () => state,
    requestPermission: async () => state,
    openViewerStreams: async () => ({
      sendControl: async (message) => {
        toEngine.push(message)
        if (
          message.type === 'input' &&
          message.event.kind === 'key' &&
          message.event.code === 'KeyV'
        )
          onPaste?.()
      },
      onControl: (listener) => {
        fromEngine = listener
        return () => {}
      },
      onVideoBytes: (listener) => {
        videoBytes = listener
        return () => {}
      },
      onClose: none,
      close: async () => {},
    }),
    disconnectAll: async () => {},
    stop: async () => {},
  }
  const clipboard = {
    ...media,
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
    getSettings: () => ({
      ...DEFAULT_REMOTE_DESKTOP_SETTINGS,
      enabled: true,
      privacyLook: 'black',
      shareClipboard,
    }),
    lockScreen: async () => true,
    wakeDisplay: async () => true,
    inspectDisplayState: () => 'active',
    program: '/mock/bin',
    bridge,
    clipboard,
    ...(isScreenLocked ? { isScreenLocked } : {}),
  })
  const control = lane()
  const caller = {
    deviceId: '8'.repeat(32),
    deviceName: 'Laptop',
    via,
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
  await vi.waitFor(() => expect(came()).toHaveLength(cover ? 2 : 1))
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
    caller,
    fromEngine,
    videoBytes,
    clipboard,
    ready,
    came,
    send: (message: RemoteDesktopViewerToHostControl) =>
      control.push(encodeRemoteDesktopControlMessage(message)),
    inputs: () => toEngine.flatMap((message) => (message.type === 'input' ? [message.event] : [])),
  }
}

const ENTER = { kind: 'key', code: 'Enter', action: 'press' } as const
const COPY: Extract<RemoteDesktopInputEvent, { kind: 'key' }> = {
  kind: 'key',
  code: 'KeyC',
  action: 'down',
  modifiers: ['meta'],
}
const pasteOf = (text: string) => clipboardParts(0, text, true)[0]!

async function privacyClipboard(onPaste?: () => void) {
  const pending: ((result: CoverResult) => void)[] = []
  const files: string[][] = []
  const images: Uint8Array[] = []
  let stamp = 0
  const shelf = new FileShelf({
    data: () => '/mock',
    downloads: () => '/mock',
    read: async () => [],
    write: async (paths) => {
      files.push(paths)
      stamp++
    },
    mark: async () => {},
    show() {},
  })
  shelf.stage = async () => ['/mock/note.txt']
  shelf.finish = async (paths) => paths
  const s = await connect({
    onPaste,
    meta: { mode: 'control', clipboard: true, clipboardFiles: true },
    cover: {
      set: () => new Promise<CoverResult>((resolve) => pending.push(resolve)),
      terminate() {},
      onLocalInput: none,
      onState: none,
    },
    media: {
      shelf,
      sequence: async () => stamp,
      readImage: async () => null,
      writeImage: async (bytes, _signal, _expected, committed) => {
        images.push(bytes)
        stamp++
        committed?.()
      },
    },
  })
  onTestFinished(async () => {
    vi.useRealTimers()
    await s.service.dispose()
  })
  Object.assign(s.service['privacy'].cover, { pictures: async () => ({ locale: 'en' }) })
  const video = lane()
  const clip = lane()
  const meta = { viewerId: 'one' }
  s.service.connectDataLanePort(s.caller, 'rd/video', meta, video.port)
  await video.connected
  s.service.connectDataLanePort(s.caller, 'rd/clip', { ...meta, v: 1 }, clip.port)
  await clip.connected
  vi.useFakeTimers()
  const advance = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
  const request = (on = true) => s.send({ type: 'session.setPrivacy', on })
  const messages = () => s.came() as RemoteDesktopHostToViewerControl[]
  const confirm = async (state: 'on' | 'off' | 'failed' = 'on') => {
    await advance()
    expect(pending).toHaveLength(1)
    const on = state === 'on'
    pending.shift()!({
      ok: state !== 'failed',
      inputBlocked: on,
      displays: on ? [1] : [],
      imageFailed: false,
    })
    await advance()
    const reports = messages().filter((m) => m.type === 'privacy.changed')
    expect(reports.at(-1)).toMatchObject({ state })
  }
  function picture(seq = 1, locked = false, restart = true) {
    if (restart) {
      s.fromEngine({ type: 'capture.paused', reason: locked ? 'locked' : 'unlocked' })
      s.fromEngine({ type: 'capture.resumed', seq, locked })
    }
    const frame = encodeRemoteDesktopVideoFrame({
      kind: 'jpeg',
      seq,
      displayIndex: 0,
      width: 800,
      height: 600,
      timestampUs: seq,
      cursorIncluded: false,
      hardwareEncoded: false,
      payload: Uint8Array.of(seq),
    })
    s.videoBytes(frame)
    expect(video.written.at(-1)).toEqual(frame)
  }
  const ack = (seq = 1) => s.send({ type: 'video.ack', seq })
  const pressCopy = () => s.send({ type: 'input', event: { ...COPY, action: 'press' } })
  const expected: string[] = []
  async function copy(text: string, shared = true) {
    await advance()
    pressCopy()
    stamp++
    s.clipboard.held = { kind: 'text', text }
    await advance(1500)
    if (shared) expected.push(text)
    expect(messages().flatMap((m) => (m.type === 'clipboard' ? [m.text] : []))).toEqual(expected)
  }
  const png = Uint8Array.from(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  )
  let next = 1
  const offer = (data: unknown, size: number) => {
    const id = next
    next += 2
    s.send({ type: 'clipboard.target', id })
    clip.push(clipFrame(1, id, size, new TextEncoder().encode(JSON.stringify(data)), true))
    return id
  }
  const image = async (accept = true) => {
    const id = offer(imageInfo(png), png.length)
    await advance()
    expect(clip.written.at(-1)).toEqual(clipFrame(accept ? 2 : 4, id))
    return () => clip.push(clipFrame(3, id, 0, png))
  }
  const file = () => offer({ kind: 'files', names: ['note.txt'], count: 1, total: 3 }, 3)
  const blocked = async (text: string) => {
    await copy(text, false)
    await image(false)
    const id = file()
    expect(clip.written.at(-1)).toEqual(clipFrame(4, id))
  }
  const shared = async () => {
    await copy('new copy')
    const sendImage = await image()
    sendImage()
    await advance(250)
    expect(images).toEqual([png])
    expect(messages()).toContainEqual(
      expect.objectContaining({ type: 'clipboard.image', status: 'pasted' }),
    )
    const id = file()
    await advance()
    expect(messages()).toContainEqual(
      expect.objectContaining({ type: 'clipboard.files', id, status: 'ready' }),
    )
    s.send({ type: 'clipboard.files', id, action: 'done' })
    await advance(250)
    expect(files).toEqual([['/mock/note.txt']])
    expect(messages()).toContainEqual({ type: 'clipboard.files', id, status: 'done' })
    expect(
      s.inputs().filter((event) => event.kind === 'key' && event.code === 'KeyV'),
    ).toHaveLength(2)
  }
  return {
    service: s.service,
    picture,
    ack,
    request,
    confirm,
    copy,
    pressCopy,
    file,
    messages,
    inputs: s.inputs,
    send: s.send,
    image,
    images,
    clip,
    offer,
    png,
    clipboard: s.clipboard,
    changed: () => stamp++,
    blocked,
    shared,
  }
}

describe('input following an image paste', () => {
  async function ready() {
    const h = await privacyClipboard()
    h.picture()
    h.ack()
    return h
  }
  const text = { kind: 'text', text: 'caption' } as const
  const click = { kind: 'mouseButton', button: 'left', action: 'down' } as const
  const paste = { kind: 'key', code: 'KeyV', action: 'press', modifiers: ['meta'] }
  const advance = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
  const meta = { kind: 'key', code: 'MetaLeft', action: 'down' } as const
  const release = { ...meta, action: 'up' } as const
  const select = { kind: 'key', code: 'KeyA', action: 'press' } as const

  it('releases the paste modifier before a wheel without releasing the caption', async () => {
    const h = await ready()
    h.send({ type: 'input', event: meta })
    const finish = await h.image()
    const wheel = { kind: 'wheel', deltaX: 0, deltaY: 1 } as const
    for (const event of [release, wheel, text, ENTER]) h.send({ type: 'input', event })
    expect(h.inputs()).toEqual([meta, release, wheel])
    finish()
    await advance(200)
    expect(h.inputs()).toEqual([meta, release, wheel, paste, text, ENTER])
  })

  it.each(['paste', 'clip close'])(
    'orders a modifier release behind a queued shortcut on %s',
    async (why) => {
      const h = await ready()
      h.send({ type: 'input', event: meta })
      const finish = await h.image()
      h.send({ type: 'input', event: select })
      h.send({ type: 'input', event: release })
      expect(h.inputs()).toEqual([meta])
      if (why === 'clip close') h.clip.disconnect()
      else finish()
      await advance(200)
      const expected = why === 'clip close' ? [meta, release] : [meta, paste, select, release]
      expect(h.inputs()).toEqual(expected)
      expect([...h.service['viewers'].get('one')!.pressedKeys]).toEqual([])
      h.send({ type: 'input', event: ENTER })
      expect(h.inputs()).toEqual([...expected, ENTER])
    },
  )

  it.each(['success', 'cancel', 'early release', 'queued A'])(
    'orders releases between consecutive images on %s',
    async (why) => {
      const h = await ready()
      const first = await h.image()
      const send = (event: RemoteDesktopInputEvent) => h.send({ type: 'input', event })
      const wheel = { kind: 'wheel', deltaX: 0, deltaY: 1 } as const
      send(meta)
      h.send({ type: 'clipboard.target', id: 3 })
      if (why === 'early release') send(release)
      expect(h.inputs()).toEqual([])
      first()
      await advance()
      const header = new TextEncoder().encode(JSON.stringify(imageInfo(h.png)))
      h.clip.push(clipFrame(1, 3, h.png.length, header, true))
      await advance(200)
      expect(h.clip.written.at(-1)).toEqual(clipFrame(2, 3))
      if (why === 'queued A') send(select)
      if (why !== 'early release') {
        expect(h.inputs()).toEqual([paste, meta])
        send(release)
      }
      const pressed = h.service['viewers'].get('one')!.pressedKeys
      const queued = why === 'queued A'
      expect([...pressed]).toEqual(queued ? [meta.code] : [])
      send(wheel)
      const before = [paste, meta, ...(queued ? [] : [release]), wheel]
      expect(h.inputs()).toEqual(before)
      if (why === 'cancel') h.clip.push(clipFrame(4, 3))
      else h.clip.push(clipFrame(3, 3, 0, h.png))
      await advance(200)
      expect(h.inputs()).toEqual([
        ...before,
        ...(why === 'cancel' ? [] : [paste]),
        ...(queued ? [select, release] : []),
      ])
      expect([...pressed]).toEqual([])
    },
  )

  it('releases a mouse button on clipboard disconnect during transfer', async () => {
    const h = await ready()
    const up = { ...click, action: 'up' } as const
    h.send({ type: 'input', event: click })
    await h.image()
    for (const event of [text, up]) h.send({ type: 'input', event })
    expect(h.inputs()).toEqual([click])
    h.clip.disconnect()
    await advance()
    expect(h.inputs()).toEqual([click, up])
  })

  it('remembers an offer declined before the new route is acknowledged', async () => {
    const h = await ready()
    h.send({ type: 'session.setMode', mode: 'view' })
    h.send({ type: 'session.takeOver' })
    await advance()
    await h.image(false)
    h.picture(2, false, false)
    h.ack(2)
    await advance(50)
    const shift = { kind: 'key', code: 'ShiftLeft', action: 'down' } as const
    h.send({ type: 'input', event: shift })
    await advance()
    h.send({ type: 'input', event: ENTER })
    h.send({ type: 'input', event: { ...shift, action: 'up' } })
    await advance()
    expect(h.inputs()).toEqual([shift, { ...shift, action: 'up' }])
    h.send({ type: 'input', event: ENTER })
    expect(h.inputs().at(-1)).toEqual(ENTER)
  })

  it('delivers a caption and Enter in order after the shortcut settles', async () => {
    const h = await ready()
    const finish = await h.image()
    h.send({ type: 'input', event: text })
    h.send({ type: 'input', event: ENTER })
    await advance(300)
    expect(h.inputs()).toEqual([])
    finish()
    await advance(199)
    expect(h.inputs()).toEqual([paste])
    await advance(1)
    expect(h.inputs()).toEqual([paste, text, ENTER])
  })

  it('retains the declined image after replaying earlier text at handover', async () => {
    const h = await ready()
    h.send({ type: 'session.setMode', mode: 'view' })
    h.send({ type: 'session.takeOver' })
    await advance()
    h.send(pasteOf('earlier'))
    await h.image(false)
    h.picture(2, false, false)
    h.ack(2)
    await h.service['clipboardWork']
    await advance(250)
    h.send({ type: 'input', event: ENTER })
    await advance()
    expect(h.inputs()).toEqual([paste])
  })

  it.each([100, 1_100])(
    'merges only adjacent moves on each side of a queued image marker (%i ms)',
    async (delay) => {
      const h = await ready()
      h.send({ type: 'session.setMode', mode: 'view' })
      h.send({ type: 'session.takeOver' })
      await advance()
      const write = Promise.withResolvers<void>()
      h.clipboard.write = async () => {
        await write.promise
        h.changed()
      }
      h.send(pasteOf('earlier'))
      h.picture(2, false, false)
      h.ack(2)
      await advance()
      const move = (x: number) => ({ kind: 'mouseMove', x, y: 0.5 }) as const
      for (const x of [0.1, 0.2]) h.send({ type: 'input', event: move(x) })
      const id = h.offer(imageInfo(h.png), h.png.length)
      for (const x of [0.3, 0.4]) h.send({ type: 'input', event: move(x) })
      h.send({ type: 'input', event: ENTER })
      write.resolve()
      await h.service['clipboardWork']
      // The text shortcut used a real timer. Advance the simulated clipboard clock too.
      await advance(200)
      expect(h.inputs()).toEqual([paste, move(0.2), move(0.4)])
      expect(h.clip.written).toContainEqual(clipFrame(2, id))
      await advance(delay)
      h.clip.push(clipFrame(3, id, 0, h.png))
      await advance(200)
      expect(h.inputs()).toEqual([paste, move(0.2), move(0.4), paste, ENTER])
    },
  )

  it('waits for two markers and both paste shortcuts before Enter', async () => {
    const h = await ready()
    const first = await h.image()
    h.send({ type: 'clipboard.target', id: 3 })
    h.send({ type: 'input', event: ENTER })
    first()
    await advance()
    expect(h.inputs()).toEqual([paste])
    const header = new TextEncoder().encode(JSON.stringify(imageInfo(h.png)))
    h.clip.push(clipFrame(1, 3, h.png.length, header, true))
    await advance(200)
    expect(h.clip.written.at(-1)).toEqual(clipFrame(2, 3))
    expect(h.inputs()).toEqual([paste])
    h.clip.push(clipFrame(3, 3, 0, h.png))
    await advance(199)
    expect(h.inputs()).toEqual([paste, paste])
    await advance(1)
    expect(h.inputs()).toEqual([paste, paste, ENTER])
  })

  it('keeps presses together when the click ends the wait', async () => {
    const h = await ready()
    await h.image()
    const down = { kind: 'key', code: 'KeyA', action: 'down' } as const
    const up = { ...down, action: 'up' } as const
    const release = { ...click, action: 'up' } as const
    for (const event of [down, ENTER, click, release, up, text]) h.send({ type: 'input', event })
    await advance()
    expect(h.inputs()).toEqual([down, click, release, up, text])
  })

  it.each(['cancel', 'large', 'changed', 'invalid', 'timeout', 'stored', 'error'])(
    'keeps the caption up to the first Enter on %s',
    async (why) => {
      const h = await ready()
      const id = 1
      const finish = why === 'large' ? undefined : await h.image()
      if (!finish) h.send({ type: 'clipboard.target', id })
      const shift = { kind: 'key', code: 'ShiftLeft', action: 'down' } as const
      h.send({ type: 'input', event: shift })
      h.send({ type: 'input', event: text })
      h.send({
        type: 'input',
        event: { ...ENTER, code: why === 'cancel' ? 'Enter' : 'NumpadEnter', modifiers: ['shift'] },
      })
      h.send({ type: 'input', event: text })
      h.send({ type: 'input', event: { ...shift, action: 'up' } })
      await advance(300)
      expect(h.inputs()).toEqual([])
      if (why === 'large') {
        const header = new TextEncoder().encode(JSON.stringify(imageInfo(h.png)))
        h.clip.push(clipFrame(1, id, 21 * 1024 * 1024, header, true))
      } else if (why === 'cancel') h.clip.push(clipFrame(4, id))
      else if (why === 'invalid') h.clip.push(clipFrame(3, id, 0, new Uint8Array(h.png.length)))
      else if (why === 'timeout') {
        await advance(7_699)
        expect(h.inputs()).toEqual([])
        await advance(1)
      } else {
        if (why === 'changed') h.changed()
        if (why === 'stored') h.send({ type: 'input.releaseAll' })
        if (why === 'error')
          h.clipboard.writeImage = async () => {
            throw Error('busy')
          }
        finish!()
      }
      await advance()
      expect(h.inputs()).toEqual([shift, text, { ...shift, action: 'up' }])
      h.send({ type: 'input', event: ENTER })
      expect(h.inputs().at(-1)).toEqual(ENTER)
      if (why === 'timeout') {
        finish!()
        await advance(300)
        expect(h.images).toEqual([h.png])
        expect(h.messages()).toContainEqual({ type: 'clipboard.image', id, status: 'stored' })
        expect(h.inputs()).toHaveLength(4)
      }
    },
  )

  it('passes pointer events immediately and ends the wait on a click', async () => {
    const h = await ready()
    const finish = await h.image()
    const move = { kind: 'mouseMove', x: 0.2, y: 0.5 } as const
    const wheel = { kind: 'wheel', deltaX: 0, deltaY: 1 } as const
    h.send({ type: 'input', event: text })
    h.send({ type: 'input', event: ENTER })
    h.send({ type: 'input', event: move })
    h.send({ type: 'input', event: wheel })
    expect(h.inputs()).toEqual([move, wheel])
    h.send({ type: 'input', event: click })
    await advance()
    expect(h.inputs()).toEqual([move, wheel, text, click])
    finish()
    await advance(300)
    expect(h.images).toEqual([h.png])
    expect(h.messages()).toContainEqual({ type: 'clipboard.image', status: 'stored', id: 1 })
  })

  it('stores the image if the shortcut cannot settle before the deadline', async () => {
    const h = await ready()
    const finish = await h.image()
    h.send({ type: 'input', event: text })
    h.send({ type: 'input', event: ENTER })
    await advance(7_900)
    finish()
    await advance(100)
    expect(h.images).toEqual([h.png])
    expect(h.inputs()).toEqual([text])
    expect(h.messages()).toContainEqual({ type: 'clipboard.image', status: 'stored', id: 1 })
  })

  it.each(['display', 'lock', 'takeover', 'pause', 'close'])(
    'retires the entire wait on %s',
    async (change) => {
      const h = await ready()
      const finish = await h.image()
      h.send({ type: 'input', event: text })
      h.send({ type: 'input', event: ENTER })
      if (change === 'display') h.send({ type: 'session.selectDisplay', displayIndex: 1 })
      if (change === 'lock') h.service.onScreenLockChanged(true)
      if (change === 'takeover') await h.service.demoteActiveControllerToReadOnly()
      if (change === 'pause') h.send({ type: 'video.pause', paused: true })
      if (change === 'close') await h.service.disconnectAll()
      finish()
      await advance(8_001)
      expect(h.inputs()).toEqual([])
    },
  )

  it.each(['cancel', 'clip close', 'click'])(
    'keeps pasted and typed text on the same side of Enter on %s',
    async (why) => {
      const h = await ready()
      const writes: string[] = []
      h.clipboard.write = async (value) => {
        writes.push(value)
      }
      await h.image()
      h.send({ type: 'input', event: text })
      h.send(pasteOf('one'))
      h.send({ type: 'input', event: { ...ENTER, code: 'NumpadEnter' } })
      h.send(pasteOf('two'))
      h.send({ type: 'input', event: select })
      if (why === 'cancel') h.clip.push(clipFrame(4, 1))
      if (why === 'clip close') h.clip.disconnect()
      if (why === 'click') h.send({ type: 'input', event: click })
      await h.service['clipboardWork']
      await advance()
      expect(writes).toEqual(why === 'clip close' ? [] : ['one'])
      expect(h.inputs()).toEqual(
        why === 'clip close' ? [] : [text, paste, ...(why === 'click' ? [click] : [])],
      )
    },
  )

  it.each(['none', 'offer', 'settled'])(
    'drops a sync replaced by a second picture (local copy at %s)',
    async (copied) => {
      const h = await ready()
      const writes: (string | Uint8Array)[] = []
      const writeImage = h.clipboard.writeImage!
      h.clipboard.writeImage = async (...args) => {
        writes.push(args[0])
        await writeImage(...args)
      }
      h.clipboard.write = async (text) => {
        writes.push(text)
        h.changed()
      }
      const copy = () => {
        writes.push('local')
        h.changed()
      }
      h.send({ type: 'input', event: meta })
      const first = await h.image()
      h.send(clipboardParts(1, 'sync')[0]!)
      first()
      await advance(100)
      expect(h.inputs()).toEqual([meta, paste])
      const second = h.png.slice()
      second[40]++
      const id = h.offer(imageInfo(second), second.length)
      await advance()
      if (copied === 'offer') copy()
      await advance(100)
      if (copied === 'settled') copy()
      h.send({ type: 'input', event: release })
      expect(h.inputs()).toEqual([meta, paste, release])
      h.send({ type: 'input', event: ENTER })
      await advance()
      expect(h.clip.written.at(-1)).toEqual(clipFrame(2, id))
      h.clip.push(clipFrame(3, id, 0, second))
      await advance(450)
      const local = copied !== 'none'
      expect(h.images).toEqual(local ? [h.png] : [h.png, second])
      expect(h.inputs()).toEqual([meta, paste, release, ...(local ? [] : [paste, ENTER])])
      expect(writes).toEqual([h.png, local ? 'local' : second])
    },
  )

  it.each(['never', 'before the picture', 'while it settles'])(
    'keeps what was copied here while a sync waits for a picture (%s)',
    async (copied) => {
      const h = await ready()
      const writes: string[] = []
      const writeImage = h.clipboard.writeImage!
      h.clipboard.writeImage = async (...args) => {
        writes.push('picture')
        await writeImage(...args)
      }
      h.clipboard.write = async (value) => {
        writes.push(value)
        h.changed()
      }
      const copy = () => {
        writes.push('local')
        h.changed()
      }
      const finish = await h.image()
      h.send(clipboardParts(1, 'sync')[0]!)
      await advance(10)
      if (copied === 'before the picture') copy()
      finish()
      await advance(100)
      if (copied === 'while it settles') copy()
      await advance(300)
      expect(writes).toEqual(
        copied === 'never'
          ? ['picture', 'sync']
          : copied === 'before the picture'
            ? ['local']
            : ['picture', 'local'],
      )
    },
  )

  it.each([false, true])('keeps a copy made here during a route switch (%s)', async (copied) => {
    const h = await ready()
    const writes: string[] = []
    h.clipboard.write = async (value) => {
      writes.push(value)
      h.changed()
    }
    h.send({ type: 'session.setMode', mode: 'view' })
    h.send({ type: 'session.takeOver' })
    await advance()
    h.send(clipboardParts(1, 'sync')[0]!)
    await advance(10)
    if (copied) h.changed()
    h.picture(2, false, false)
    h.ack(2)
    await advance(300)
    expect(writes).toEqual(copied ? [] : ['sync'])
  })

  it('replaces the picture that waits, not the one on its way', async () => {
    const h = await ready()
    const finish = await h.image()
    h.send({ type: 'clipboard.target', id: 3 })
    h.send({ type: 'clipboard.target', id: 5 })
    h.send({ type: 'input', event: ENTER })
    finish()
    await advance(250)
    expect(h.messages()).toContainEqual({ type: 'clipboard.image', id: 1, status: 'pasted' })
    expect(h.inputs()).toEqual([paste])
    h.clip.push(clipFrame(4, 3))
    const last = h.png.slice()
    last[40]++
    const info = new TextEncoder().encode(JSON.stringify(imageInfo(last)))
    h.clip.push(clipFrame(1, 5, last.length, info, true))
    await advance()
    h.clip.push(clipFrame(3, 5, 0, last))
    await advance(250)
    expect(h.images).toEqual([h.png, last])
    // The second picture is missing, so the Enter meant for all three does not go out.
    expect(h.inputs()).toEqual([paste, paste])
    h.send({ type: 'input', event: ENTER })
    expect(h.inputs()).toEqual([paste, paste, ENTER])
  })

  it('does not wait for a picture whose end came before its place', async () => {
    const h = await ready()
    const finish = await h.image()
    h.clip.push(clipFrame(4, 3))
    h.send({ type: 'clipboard.target', id: 3 })
    h.send({ type: 'clipboard.target', id: 5 })
    finish()
    await advance(250)
    const last = h.png.slice()
    last[40]++
    const info = new TextEncoder().encode(JSON.stringify(imageInfo(last)))
    h.clip.push(clipFrame(1, 5, last.length, info, true))
    await advance()
    // The next picture waits behind the one on its way.
    h.send({ type: 'clipboard.target', id: 7 })
    h.clip.push(clipFrame(3, 5, 0, last))
    await advance(250)
    expect(h.images).toEqual([h.png, last])
    expect(h.inputs()).toEqual([paste, paste])
  })

  it('sends no Enter after a picture that ended before its place came', async () => {
    const h = await ready()
    h.clip.push(clipFrame(4, 1))
    h.send({ type: 'clipboard.target', id: 1 })
    h.send({ type: 'input', event: ENTER })
    await advance()
    expect(h.inputs()).toEqual([])
    h.send({ type: 'input', event: ENTER })
    expect(h.inputs()).toEqual([ENTER])
  })

  it('keeps text behind a paste that follows a declined picture', async () => {
    const h = await ready()
    vi.useRealTimers()
    vi.useFakeTimers({ fakeNodeBuiltins: true })
    h.clip.push(clipFrame(4, 1))
    h.send({ type: 'clipboard.target', id: 1 })
    h.send(pasteOf('first'))
    h.send({ type: 'input', event: { kind: 'text', text: 'after' } })
    await advance(450)
    expect(h.inputs()).toEqual([paste, { kind: 'text', text: 'after' }])
    // The picture before both is missing, so what was meant to go with it is not sent.
    h.send({ type: 'input', event: ENTER })
    await advance()
    expect(h.inputs()).toHaveLength(2)
    h.send({ type: 'input', event: ENTER })
    expect(h.inputs()).toHaveLength(3)
  })

  it('leaves the picture on its way alone when the end of another is late', async () => {
    const h = await ready()
    const finish = await h.image()
    for (const id of [3, 5]) h.send({ type: 'clipboard.target', id })
    finish()
    await advance(250)
    // The second was replaced, and the third is next. Only then comes the fourth.
    h.send({ type: 'clipboard.target', id: 7 })
    h.clip.push(clipFrame(4, 3))
    const last = h.png.slice()
    last[40]++
    const info = new TextEncoder().encode(JSON.stringify(imageInfo(last)))
    h.clip.push(clipFrame(1, 5, last.length, info, true))
    await advance()
    h.clip.push(clipFrame(3, 5, 0, last))
    await advance(250)
    expect(h.images).toEqual([h.png, last])
    expect(h.inputs()).toEqual([paste, paste])
  })

  it('keeps text behind a paste that precedes a declined picture', async () => {
    const h = await ready()
    vi.useRealTimers()
    vi.useFakeTimers({ fakeNodeBuiltins: true })
    h.clip.push(clipFrame(4, 1))
    h.send(pasteOf('first'))
    h.send({ type: 'clipboard.target', id: 1 })
    h.send({ type: 'input', event: { kind: 'text', text: 'after' } })
    await advance(450)
    expect(h.inputs()).toEqual([paste, { kind: 'text', text: 'after' }])
  })

  it.each([
    { type: 'input', event: { kind: 'mouseButton', button: 'left', action: 'down' } },
    { type: 'input.releaseAll' },
  ] as const)('sends the Enter behind a pasted picture before $type', async (next) => {
    const h = await ready()
    const finish = await h.image()
    h.send({ type: 'input', event: ENTER })
    finish()
    await advance(100)
    expect(h.inputs()).toEqual([paste])
    h.send(next)
    await advance(200)
    expect(h.inputs().slice(0, 2)).toEqual([paste, ENTER])
  })

  it('does not paste a picture that came after its time was up', async () => {
    const h = await ready()
    const info = new TextEncoder().encode(JSON.stringify(imageInfo(h.png)))
    h.clip.push(clipFrame(1, 1, h.png.length, info, true))
    await advance()
    h.send({ type: 'clipboard.target', id: 1 })
    await advance(8_100)
    h.clip.push(clipFrame(3, 1, 0, h.png))
    await advance(250)
    expect(h.images).toEqual([h.png])
    expect(h.inputs()).toEqual([])
  })

  it('does not paste a picture that a click gave up while it was written', async () => {
    const h = await ready()
    const writing = Promise.withResolvers<void>()
    const syncing = Promise.withResolvers<void>()
    const write = h.clipboard.writeImage!
    h.clipboard.writeImage = async (...args) => {
      await writing.promise
      return write(...args)
    }
    h.clipboard.write = () => syncing.promise
    const info = new TextEncoder().encode(JSON.stringify(imageInfo(h.png)))
    h.clip.push(clipFrame(1, 1, h.png.length, info, true))
    await advance()
    h.clip.push(clipFrame(3, 1, 0, h.png))
    await advance()
    // The click has to wait for the text before it, so nothing has been clicked yet.
    h.send(clipboardParts(1, 'sync')[0]!)
    h.send({ type: 'clipboard.target', id: 1 })
    h.send({
      type: 'input',
      event: { kind: 'mouseButton', button: 'left', action: 'down' },
    })
    writing.resolve()
    await advance(250)
    expect(h.images).toEqual([h.png])
    expect(h.inputs()).not.toContainEqual(paste)
  })

  it('goes on with a picture when a text is pasted behind a replaced one', async () => {
    const h = await ready()
    const info = new TextEncoder().encode(JSON.stringify(imageInfo(h.png)))
    h.clip.push(clipFrame(1, 1, h.png.length, info, true))
    await advance()
    for (const id of [1, 3]) h.send({ type: 'clipboard.target', id })
    h.clip.push(clipFrame(4, 3))
    h.send(pasteOf('after'))
    h.clip.push(clipFrame(3, 1, 0, h.png))
    await advance(250)
    expect(h.images).toEqual([h.png])
    expect(h.inputs()[0]).toEqual(paste)
  })

  it('pastes a picture whose place came while it was being written', async () => {
    const h = await ready()
    const writing = Promise.withResolvers<void>()
    const write = h.clipboard.writeImage!
    h.clipboard.writeImage = async (...args) => {
      await writing.promise
      return write(...args)
    }
    h.clip.push(
      clipFrame(
        1,
        1,
        h.png.length,
        new TextEncoder().encode(JSON.stringify(imageInfo(h.png))),
        true,
      ),
    )
    await advance()
    h.clip.push(clipFrame(3, 1, 0, h.png))
    await advance()
    h.send({ type: 'clipboard.target', id: 1 })
    h.send({ type: 'input', event: ENTER })
    writing.resolve()
    await advance(250)
    expect(h.inputs()).toEqual([paste, ENTER])
  })

  async function switching(begin?: () => void) {
    const h = await ready()
    // A pasted text waits on node:timers/promises.
    vi.useRealTimers()
    vi.useFakeTimers({ fakeNodeBuiltins: true })
    begin?.()
    const writing = Promise.withResolvers<void>()
    h.clipboard.write = async () => {
      await writing.promise
      h.changed()
    }
    h.send({ type: 'session.setMode', mode: 'view' })
    h.send({ type: 'session.takeOver' })
    await advance()
    h.send(pasteOf('first'))
    h.picture(2, false, false)
    h.ack(2)
    await advance()
    // The switch is confirmed, and its first paste is still being written.
    h.send(pasteOf('second'))
    const id = h.offer(imageInfo(h.png), h.png.length)
    h.send({ type: 'input', event: ENTER })
    await advance(10)
    expect(h.inputs()).toEqual([])
    return { ...h, id, write: () => writing.resolve() }
  }

  it('pastes a picture that overtook the text before it on a route switch', async () => {
    const h = await switching()
    h.write()
    await advance(450)
    expect(h.inputs()).toEqual([paste, paste])
    expect(h.clip.written.at(-1)).toEqual(clipFrame(2, h.id))
    h.clip.push(clipFrame(3, h.id, 0, h.png))
    await advance(250)
    expect(h.images).toEqual([h.png])
    expect(h.inputs()).toEqual([paste, paste, paste, ENTER])
  })

  it('keeps the outcome of a picture that ended before its place came', async () => {
    const h = await switching()
    h.clip.push(clipFrame(4, h.id))
    h.write()
    await advance(450)
    expect(h.images).toEqual([])
    expect(h.inputs()).toEqual([paste, paste])
    h.send({ type: 'input', event: ENTER })
    await advance()
    expect(h.inputs()).toEqual([paste, paste, ENTER])
  })

  it('ends the wait of a picture that a cancelled switch leaves behind', async () => {
    const waits: unknown[] = []
    const ended = new Set<unknown>()
    const h = await switching(() => {
      const { setTimeout: set, clearTimeout: clear } = globalThis
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number) => {
        const timer = set(run, ms)
        if (ms === IMAGE_PASTE_WAIT_MS) waits.push(timer)
        return timer
      }) as typeof setTimeout)
      vi.spyOn(globalThis, 'clearTimeout').mockImplementation((timer) => {
        ended.add(timer)
        clear(timer)
      })
    })
    onTestFinished(() => {
      vi.restoreAllMocks()
    })
    expect(waits).toHaveLength(1)
    h.request()
    expect(ended).toContain(waits[0])
    h.write()
    await h.confirm()
    await advance(300)
    expect(h.inputs()).toEqual([])
  })

  it('keeps an image 15 ms after text behind the preceding paste', async () => {
    const h = await ready()
    const writing = Promise.withResolvers<void>()
    h.clipboard.write = async () => {
      await writing.promise
      h.changed()
    }
    h.send(pasteOf('first'))
    await advance(15)
    const id = h.offer(imageInfo(h.png), h.png.length)
    h.send({ type: 'input', event: ENTER })
    writing.resolve()
    await h.service['clipboardWork']
    await advance(200)
    expect(h.clip.written).toContainEqual(clipFrame(2, id))
    h.clip.push(clipFrame(3, id, 0, h.png))
    await advance(250)
    expect(h.inputs()).toEqual([paste, paste, ENTER])
  })

  it('sends ordinary keys and clicks in the calling turn', async () => {
    const h = await ready()
    for (const event of [text, ENTER, click]) h.send({ type: 'input', event })
    expect(h.inputs()).toEqual([text, ENTER, click])
  })

  it('respects a local copy during the previous text shortcut', async () => {
    const h = await ready()
    h.clipboard.write = async () => {
      h.changed()
    }
    h.send(pasteOf('first'))
    await advance(15)
    expect(h.inputs()).toEqual([paste])
    const id = h.offer(imageInfo(h.png), h.png.length)
    h.send({ type: 'input', event: ENTER })
    await advance(10)
    h.changed()
    await h.service['clipboardWork']
    await advance(200)
    h.clip.push(clipFrame(3, id, 0, h.png))
    await advance(300)
    expect(h.images).toEqual([])
    expect(h.inputs()).toEqual([paste])
  })
})

describe('clipboard sharing with a privacy screen', () => {
  it.each([
    ['image', 'before', 'stored'],
    ['image', 'after', 'pasted'],
    ['files', 'before', 'stored'],
    ['files', 'after', 'done'],
  ])('reports the %s paste when focus moves %s the shortcut', async (kind, when, status) => {
    const click = (): void =>
      h.send({ type: 'input', event: { kind: 'mouseButton', button: 'left', action: 'down' } })
    const h = await privacyClipboard(when === 'after' ? click : undefined)
    h.picture()
    h.ack()
    const finish = kind === 'image' ? await h.image() : h.file()
    await vi.advanceTimersByTimeAsync(0)
    const gate = Promise.withResolvers<void>()
    const viewer = h.service['viewers'].get('one')!
    const queued = viewer.writes.send(async () => {}, gate.promise)
    if (typeof finish === 'number') h.send({ type: 'clipboard.files', id: finish, action: 'done' })
    else finish()
    await vi.advanceTimersByTimeAsync(0)
    if (when === 'before') click()
    gate.resolve()
    await queued
    await vi.advanceTimersByTimeAsync(250)
    expect(
      h.inputs().filter((event) => event.kind === 'key' && event.code === 'KeyV'),
    ).toHaveLength(when === 'before' ? 0 : 1)
    expect(h.messages()).toContainEqual({ type: `clipboard.${kind}`, id: 1, status })
  })

  it('resumes text, image and file sharing after covering during control', async () => {
    const h = await privacyClipboard()
    h.picture()
    h.ack()
    await h.copy('before')
    const late = await h.image()
    h.request()
    await h.confirm()
    late()
    await h.shared()
  })

  it.each(['cover', 'ack'])(
    'waits for both the cover and first frame ack with %s first',
    async (first) => {
      const h = await privacyClipboard()
      h.picture()
      h.request()
      if (first === 'cover') await h.confirm()
      else h.ack()
      await h.blocked('waiting for the other confirmation')
      if (first === 'cover') h.ack()
      else await h.confirm()
      await h.shared()
    },
  )

  it('suspends pending copies while reapplying the cover on wake', async () => {
    const h = await privacyClipboard()
    h.picture()
    h.ack()
    h.request()
    await h.confirm()
    h.pressCopy()
    h.service.resumePrivacy()
    await h.blocked('waking')
    await h.confirm()
    await h.shared()
  })

  it.each(['on', 'off'] as const)(
    'resumes sharing after switching a failed cover %s',
    async (state) => {
      const h = await privacyClipboard()
      h.picture()
      h.ack()
      h.request()
      await h.confirm('failed')
      await h.blocked('failed')
      h.request(state === 'on')
      if (state === 'on') await h.blocked('retrying')
      await h.confirm(state)
      await h.shared()
    },
  )

  it('requires an acknowledged unlocked picture even when the cover is confirmed', async () => {
    const h = await privacyClipboard()
    h.picture()
    h.ack()
    h.request()
    h.service.onScreenLockChanged(true)
    h.picture(2, true)
    h.ack(2)
    await h.confirm()
    await h.blocked('locked')
    h.service.onScreenLockChanged(false)
    h.picture(3)
    await h.blocked('unlocking')
    h.ack(3)
    await h.shared()
  })

  it('keeps a demoted viewer detached when the cover finishes', async () => {
    const h = await privacyClipboard()
    h.picture()
    h.ack()
    h.request()
    await h.service.demoteActiveControllerToReadOnly()
    await h.confirm()
    await h.blocked('read only')
  })
})

describe('the clipboard of a computer under control', () => {
  it.each(['darwin', 'win32'] as const)(
    'delivers every vector in order on %s',
    async (platform) => {
      const { service, send, inputs } = await connect({ platform, shareClipboard: false })
      onTestFinished(() => service.dispose())
      expect(service.isWatchingOnly('8'.repeat(32))).toBe(false)
      const os = platform === 'darwin' ? 'mac' : 'windows'
      const expected = vectors.cases
        .filter((c) => c.os === os)
        .flatMap((c) =>
          c.events.map((event) => ({
            ...event,
            ...(c.literal ? { literal: true } : {}),
          })),
        )
      for (const event of expected) send({ type: 'input', event: event as RemoteDesktopInputEvent })
      await vi.waitFor(() => expect(inputs()).toEqual(expected))
    },
  )
  it('identifies the paired device watching without control', async () => {
    const { service } = await connect({ meta: { mode: 'view' } })
    onTestFinished(() => service.dispose())
    expect(service.isWatchingOnly('8'.repeat(32))).toBe(true)
    expect(service.isWatchingOnly('9'.repeat(32))).toBe(false)
  })
  it('announces literal modifier handling in both Mac ready messages', async () => {
    const { service, ready, send, inputs } = await connect()
    try {
      expect(ready).toMatchObject([
        { capabilities: ['input.literal', 'session.controlFrom'] },
        { capabilities: ['input.literal', 'session.controlFrom'] },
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

  it('looks again at the clipboard after what may copy, not after a typed letter', async () => {
    const { service, clipboard, send, inputs } = await connect()
    vi.useFakeTimers()
    onTestFinished(async () => {
      vi.useRealTimers()
      await service.dispose()
    })
    const read = vi.spyOn(clipboard, 'read')
    const readsAfter = async (...events: RemoteDesktopInputEvent[]) => {
      await vi.advanceTimersByTimeAsync(2_000)
      read.mockClear()
      for (const event of events) send({ type: 'input', event })
      await vi.advanceTimersByTimeAsync(2_000)
      return read.mock.calls.length
    }
    const letter = { kind: 'key', code: 'KeyC', action: 'down' } as const
    const typed = { ...letter, action: 'press' } as const
    expect(await readsAfter(...Array<typeof typed>(10).fill(typed))).toBe(0)
    expect(inputs()).toHaveLength(10)

    // The modifier came first, as a key of its own.
    expect(await readsAfter({ ...letter, code: 'MetaLeft' }, letter)).toBe(4)
    expect(
      await readsAfter(
        { ...letter, action: 'up' },
        { ...letter, code: 'MetaLeft', action: 'up' },
        typed,
      ),
    ).toBe(0)
    expect(await readsAfter({ ...typed, modifiers: ['ctrl'] })).toBe(4)

    // A copy picked from a menu.
    const click = { kind: 'mouseButton', button: 'left', x: 0.5, y: 0.5 } as const
    expect(await readsAfter({ ...click, action: 'down' }, { ...click, action: 'up' })).toBe(4)
  })

  it('gives what is copied there to the device that controls it', async () => {
    const { clipboard, send, came } = await connect()
    send({ type: 'input', event: COPY })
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
    send({ type: 'input', event: COPY })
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
    send({ type: 'input', event: COPY })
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
    send({ type: 'input', event: COPY })
    await delay(200)
    expect(came()).not.toContainEqual(
      expect.objectContaining({ type: 'clipboard', text: 'secret-while-locked' }),
    )

    // New copies after unlock are shared, and remote clipboard writes work again.
    send({ type: 'input', event: COPY })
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
    send({ type: 'input', event: COPY })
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
    send({ type: 'input', event: COPY })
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

    send({ type: 'input', event: COPY })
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

describe('relay clipboard image pacing', () => {
  const png = Uint8Array.from(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  )
  const frameKind = (frame: Uint8Array) => frame[1]
  const frameId = (frame: Uint8Array) => new DataView(frame.buffer, frame.byteOffset).getUint32(4)

  async function runWithdrawnCase(withdrawn: boolean) {
    let stamp = 0
    const first = new Uint8Array(20_000)
    first.set(png)
    const second = new Uint8Array(20_000)
    second.set(png)
    second[100] = 1
    let currentImage: Uint8Array = first

    const s = await connect({
      via: 'relay',
      media: {
        sequence: async () => stamp,
        readImage: async () => currentImage,
        writeImage: async () => {},
      },
    })
    onTestFinished(async () => {
      vi.useRealTimers()
      await s.service.dispose()
    })

    const video = lane()
    const heldAcks: Array<{ kind: number; id: number; ack: (withdrawn?: true) => void }> = []
    let holdNext = false
    const clip = lane((data, ack) => {
      const kind = frameKind(data)
      const id = frameId(data)
      if (holdNext || heldAcks.length > 0) {
        holdNext = false
        heldAcks.push({ kind, id, ack })
      } else {
        ack()
      }
    })
    s.service.connectDataLanePort(s.caller, 'rd/video', { viewerId: 'one' }, video.port)
    await video.connected
    s.service.connectDataLanePort(s.caller, 'rd/clip', { viewerId: 'one', v: 1 }, clip.port)
    await clip.connected

    vi.useFakeTimers()

    // Copy the first image on the host and wait for its OFFER.
    stamp++
    s.send({ type: 'input', event: COPY })
    await vi.advanceTimersByTimeAsync(100)
    const firstOffer = clip.written.find((frame) => frameKind(frame) === 1)
    expect(firstOffer).toBeDefined()
    const firstId = frameId(firstOffer!)

    // Grant exactly one piece of pace credit over the relay video lane and request the image.
    video.picture(20_520)
    holdNext = true
    clip.push(clipFrame(2, firstId))
    await vi.advanceTimersByTimeAsync(4)
    expect(heldAcks).toHaveLength(1)
    expect(heldAcks[0]).toMatchObject({ kind: 3, id: firstId })

    // Copy a second image while the first piece is still queued, cancelling the first transfer.
    currentImage = second
    stamp++
    s.send({ type: 'input', event: COPY })
    await vi.advanceTimersByTimeAsync(100)
    const offers = clip.written.filter((frame) => frameKind(frame) === 1)
    expect(offers).toHaveLength(2)
    const secondId = frameId(offers[1]!)

    // Settle the queued writes in FIFO order: the first piece (withdrawn or sent), CANCEL, OFFER.
    expect(heldAcks.map((item) => ({ kind: item.kind, id: item.id }))).toEqual([
      { kind: 3, id: firstId },
      { kind: 4, id: firstId },
      { kind: 1, id: secondId },
    ])
    heldAcks.shift()!.ack(withdrawn ? true : undefined)
    while (heldAcks.length > 0) heldAcks.shift()!.ack()

    // Ask for the second image within the same 300 ms picture window without granting new credit.
    clip.push(clipFrame(2, secondId))
    await vi.advanceTimersByTimeAsync(50)
    const secondPieces = () =>
      clip.written.filter((frame) => frameKind(frame) === 3 && frameId(frame) === secondId)

    if (withdrawn) {
      expect(secondPieces()).toHaveLength(1)
    } else {
      expect(secondPieces()).toHaveLength(0)
      video.picture(20_520)
      await vi.advanceTimersByTimeAsync(4)
      expect(secondPieces()).toHaveLength(1)
    }
  }

  it('returns pace credit when a relay clipboard image piece is withdrawn', async () => {
    await runWithdrawnCase(true)
  })

  it('still waits for new pace credit when a relay clipboard image piece was not withdrawn', async () => {
    await runWithdrawnCase(false)
  })
})
