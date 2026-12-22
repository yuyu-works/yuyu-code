import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProcessedImage } from '@shared/plugin-media'

class FakeWebContents extends EventEmitter {
  readonly ipc = new EventEmitter()
  readonly mainFrame = {}
  readonly sent: { channel: string; payload: unknown }[] = []
  private destroyed = false
  private osPid = 1000

  isDestroyed(): boolean {
    return this.destroyed
  }

  getOSProcessId(): number {
    return this.osPid
  }

  setWindowOpenHandler = vi.fn()
  setWebRTCIPHandlingPolicy = vi.fn()

  loadURL = vi.fn(async () => {})

  send(channel: string, payload: unknown): void {
    this.sent.push({ channel, payload })
  }

  reply(result: unknown, senderFrame: unknown = this.mainFrame): void {
    this.ipc.emit('plugin-media:result', { senderFrame }, result)
  }

  markDestroyed(): void {
    this.destroyed = true
    this.emit('destroyed')
  }
}

const windows: FakeBrowserWindow[] = []

class FakeBrowserWindow {
  readonly webContents = new FakeWebContents()
  private destroyed = false

  constructor() {
    windows.push(this)
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.webContents.markDestroyed()
  }
}

const fakeSession = {
  setPermissionRequestHandler: vi.fn(),
  setPermissionCheckHandler: vi.fn(),
  setDevicePermissionHandler: vi.fn(),
  on: vi.fn(),
  webRequest: { onBeforeRequest: vi.fn() },
}

vi.mock('electron', () => ({
  app: { getAppMetrics: vi.fn(() => []) },
  BrowserWindow: FakeBrowserWindow,
  session: { fromPartition: vi.fn(() => fakeSession) },
}))

vi.mock('./events', () => ({
  limitBroadcasts: vi.fn(),
}))

const { cancelPluginImage, parsePluginImage } = await import('./plugin-media')

const pixel = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  ),
)
const decoded: ProcessedImage = {
  mime: 'image/png',
  width: 1,
  height: 1,
  data: pixel,
  thumbnail: pixel,
}

async function flushMicrotasks(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

describe('plugin media decoder queue', () => {
  beforeEach(() => {
    windows.length = 0
  })

  it('releases a cancelled queued slot immediately so an immediate retry succeeds', async () => {
    const first = parsePluginImage('first', pixel)
    const queued = parsePluginImage('queued', pixel)
    let retry: Promise<ProcessedImage | null> | null = null
    try {
      await flushMicrotasks()

      expect(windows).toHaveLength(1)
      expect(windows[0]!.webContents.sent).toHaveLength(1)
      // Both decoder slots are occupied while one decodes and one is queued.
      await expect(parsePluginImage('overflow', pixel)).resolves.toBeNull()

      cancelPluginImage('queued')
      // Retrying while the first decode is still running must take the freed queue slot.
      retry = parsePluginImage('retry', pixel)

      const cancelledOutcome = await Promise.race([
        queued,
        new Promise<'still_waiting'>((resolve) => setImmediate(() => resolve('still_waiting'))),
      ])
      expect(cancelledOutcome).toBeNull()

      await flushMicrotasks()
      expect(windows).toHaveLength(1)

      windows[0]!.webContents.reply(decoded)
      await expect(first).resolves.toEqual(decoded)

      await flushMicrotasks()
      // The cancelled queued entry never spawned a window; the retry did.
      expect(windows).toHaveLength(2)
      expect(windows[1]!.webContents.sent).toHaveLength(1)
      windows[1]!.webContents.reply(decoded)
      await expect(retry).resolves.toEqual(decoded)
    } finally {
      cancelPluginImage('first')
      cancelPluginImage('queued')
      cancelPluginImage('retry')
      await Promise.allSettled([first, queued, retry ?? Promise.resolve(null)])
    }
  })

  it('allows an immediate retry with the same id after cancelling a queued entry', async () => {
    const first = parsePluginImage('active', pixel)
    const queued = parsePluginImage('same-id', pixel)
    let retry: Promise<ProcessedImage | null> | null = null
    try {
      await flushMicrotasks()

      cancelPluginImage('same-id')
      retry = parsePluginImage('same-id', pixel)

      const cancelledOutcome = await Promise.race([
        queued,
        new Promise<'still_waiting'>((resolve) => setImmediate(() => resolve('still_waiting'))),
      ])
      expect(cancelledOutcome).toBeNull()

      windows[0]!.webContents.reply(decoded)
      await expect(first).resolves.toEqual(decoded)

      await flushMicrotasks()
      expect(windows).toHaveLength(2)
      windows[1]!.webContents.reply(decoded)
      await expect(retry).resolves.toEqual(decoded)
    } finally {
      cancelPluginImage('active')
      cancelPluginImage('same-id')
      await Promise.allSettled([first, queued, retry ?? Promise.resolve(null)])
    }
  })

  it('queues a job result where it refuses another upload, and decodes one at a time', async () => {
    const images = [
      parsePluginImage('first', pixel),
      parsePluginImage('second', pixel),
      parsePluginImage('result', pixel, 'wait'),
    ]
    await expect(parsePluginImage('overflow', pixel)).resolves.toBeNull()
    for (const [index, image] of images.entries()) {
      await flushMicrotasks()
      expect(windows).toHaveLength(index + 1)
      windows[index]!.webContents.reply(decoded)
      await expect(image).resolves.toEqual(decoded)
    }
  })

  it('recovers after a decoder process crash and runs queued work in a fresh window', async () => {
    const crashed = parsePluginImage('crash', pixel)
    const queued = parsePluginImage('after-crash', pixel)
    await flushMicrotasks()

    expect(windows).toHaveLength(1)
    windows[0]!.webContents.emit('render-process-gone')
    await expect(crashed).resolves.toBeNull()
    expect(windows[0]!.isDestroyed()).toBe(true)

    await flushMicrotasks()
    expect(windows).toHaveLength(2)
    windows[1]!.webContents.reply(decoded)
    await expect(queued).resolves.toEqual(decoded)

    const preloadFailed = parsePluginImage('preload-fail', pixel)
    await flushMicrotasks()
    expect(windows).toHaveLength(3)
    windows[2]!.webContents.emit('preload-error')
    await expect(preloadFailed).resolves.toBeNull()

    const recovered = parsePluginImage('recovered', pixel)
    await flushMicrotasks()
    expect(windows).toHaveLength(4)
    windows[3]!.webContents.reply(decoded)
    await expect(recovered).resolves.toEqual(decoded)
  })

  it('advances queued work when the active decode is cancelled and ignores foreign frames', async () => {
    const first = parsePluginImage('first-cancel', pixel)
    const second = parsePluginImage('second-run', pixel)
    await flushMicrotasks()

    cancelPluginImage('first-cancel')
    await expect(first).resolves.toBeNull()
    expect(windows[0]!.isDestroyed()).toBe(true)

    await flushMicrotasks()
    expect(windows).toHaveLength(2)
    windows[1]!.webContents.reply(decoded)
    await expect(second).resolves.toEqual(decoded)

    const guarded = parsePluginImage('foreign-frame', pixel)
    await flushMicrotasks()
    expect(windows).toHaveLength(3)
    // A reply from a subframe or foreign frame must not resolve the decode.
    windows[2]!.webContents.reply(decoded, {})
    const stillPending = await Promise.race([
      guarded.then(() => 'settled'),
      new Promise<'pending'>((resolve) => setImmediate(() => resolve('pending'))),
    ])
    expect(stillPending).toBe('pending')
    cancelPluginImage('foreign-frame')
    await expect(guarded).resolves.toBeNull()
  })
})
