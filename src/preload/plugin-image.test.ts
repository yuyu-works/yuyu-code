import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { iconSize, iconType } from '@shared/image-header'
import { staticImage } from '@shared/plugin-image-header'
import { MEDIA_LIMITS, processedImage, type ProcessedImage } from '@shared/plugin-media'
import { processImage } from './plugin-image'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const FIXTURES_DIR = fileURLToPath(new URL('./fixtures/', import.meta.url))

function bytes(encoded: string) {
  return new Uint8Array(Buffer.from(encoded, 'base64'))
}

async function readFixture(name: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await readFile(join(FIXTURES_DIR, name)))
}

function asciiText(data: Uint8Array): string {
  return Buffer.from(data).toString('latin1')
}

function pngChunks(data: Uint8Array): string[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const names: string[] = []
  for (let at = 8; at + 12 <= data.byteLength;) {
    const size = view.getUint32(at)
    const kind = Buffer.from(data.subarray(at + 4, at + 8)).toString('ascii')
    names.push(kind)
    at += size + 12
    if (kind === 'IEND') break
  }
  return names
}

function jpegMarkers(data: Uint8Array): number[] {
  const markers: number[] = []
  let at = 2
  while (at + 3 < data.byteLength) {
    if (data[at] !== 0xff) break
    const marker = data[at + 1]!
    if (marker === 0xff) {
      at++
      continue
    }
    markers.push(marker)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2
      continue
    }
    if (marker === 0xd9 || marker === 0xda) break
    const length = (data[at + 2]! << 8) | data[at + 3]!
    if (length < 2) break
    at += 2 + length
  }
  return markers
}

function webpChunks(data: Uint8Array): string[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const names: string[] = []
  let at = 12
  while (at + 8 <= data.byteLength) {
    const kind = Buffer.from(data.subarray(at, at + 4)).toString('ascii')
    const size = view.getUint32(at + 4, true)
    names.push(kind)
    at += 8 + size + (size & 1)
  }
  return names
}

function findChromium(): string | null {
  const candidates = [
    process.env.CHROME_BIN,
    process.env.CHROMIUM_BIN,
    ...(process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        ]
      : process.platform === 'win32'
        ? [
            'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
            process.env.LOCALAPPDATA
              ? join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe')
              : undefined,
            'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
            'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
          ]
        : [
            '/usr/bin/google-chrome',
            '/usr/bin/google-chrome-stable',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/snap/bin/chromium',
          ]),
  ]
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate
  }
  return null
}

async function bundlePluginImage(): Promise<string> {
  const built = await build({
    configFile: false,
    logLevel: 'error',
    resolve: {
      alias: [{ find: '@shared', replacement: resolve(REPO_ROOT, 'src/shared') }],
    },
    build: {
      write: false,
      minify: false,
      lib: {
        entry: resolve(REPO_ROOT, 'src/preload/plugin-image.ts'),
        formats: ['iife'],
        name: '__pluginImage',
        fileName: () => 'plugin-image.js',
      },
    },
  })
  const outputs = Array.isArray(built) ? built : [built]
  for (const item of outputs) {
    if (!('output' in item)) continue
    const chunk = item.output.find((entry) => entry.type === 'chunk')
    if (chunk) return chunk.code
  }
  throw new Error('Could not bundle src/preload/plugin-image.ts')
}

interface CdpPending {
  resolve(value: unknown): void
  reject(error: Error): void
}

/** Consumes stderr chunks until a complete DevTools WebSocket URL line arrives. */
function createDevToolsUrlParser(): {
  push(chunk: Buffer | string): string | null
  readonly stderr: string
} {
  let stderr = ''
  return {
    push(chunk) {
      const next = stderr + (typeof chunk === 'string' ? chunk : chunk.toString('utf8'))
      const match = /DevTools listening on (ws:\/\/\S+)\r?\n/.exec(next)
      stderr = next.slice(-4096)
      return match ? match[1]! : null
    },
    get stderr() {
      return stderr
    },
  }
}

/** Runs the bundled preload decoder inside a real headless Chromium process over CDP. */
class HeadlessDecoder {
  private child: ChildProcess | null = null
  private userDataDir: string | null = null
  private socket: WebSocket | null = null
  private nextId = 1
  private readonly pending = new Map<number, CdpPending>()
  private readonly crashWaiters = new Map<string, () => void>()

  constructor(
    private readonly executable: string,
    private readonly bundle: string,
  ) {}

  private failPending(reason: string): void {
    const error = new Error(reason)
    for (const [id, entry] of this.pending) {
      this.pending.delete(id)
      entry.reject(error)
    }
    for (const [targetId, notify] of this.crashWaiters) {
      this.crashWaiters.delete(targetId)
      notify()
    }
  }

  async start(): Promise<void> {
    await this.ensureStarted()
  }

  private async ensureStarted(): Promise<void> {
    if (
      this.child &&
      this.child.exitCode === null &&
      this.child.signalCode === null &&
      this.socket?.readyState === WebSocket.OPEN
    ) {
      return
    }
    await this.stop()
    try {
      const userDataDir = await mkdtemp(join(tmpdir(), 'yuyu-plugin-image-'))
      this.userDataDir = userDataDir
      const child = spawn(
        this.executable,
        [
          '--headless=new',
          '--no-sandbox',
          '--disable-gpu',
          '--disable-dev-shm-usage',
          '--disable-extensions',
          '--disable-background-networking',
          '--disable-component-update',
          '--disable-default-apps',
          '--disable-sync',
          '--disable-crash-reporter',
          '--mute-audio',
          '--password-store=basic',
          '--use-mock-keychain',
          '--no-first-run',
          '--no-default-browser-check',
          '--remote-debugging-port=0',
          `--user-data-dir=${userDataDir}`,
          'about:blank',
        ],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      )
      this.child = child

      const wsUrl = await new Promise<string>((resolveUrl, rejectUrl) => {
        const parser = createDevToolsUrlParser()
        let settled = false
        const finish = (cb: () => void): void => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          child.stderr?.off('data', onStderr)
          child.stderr?.resume()
          child.off('error', onError)
          child.off('exit', onExit)
          cb()
        }
        const timer = setTimeout(() => {
          finish(() => {
            rejectUrl(
              new Error(`Timed out starting headless Chromium: ${parser.stderr.slice(-400)}`),
            )
          })
        }, 45_000)
        const onStderr = (chunk: Buffer): void => {
          const url = parser.push(chunk)
          if (url) {
            finish(() => resolveUrl(url))
          }
        }
        const onError = (error: Error): void => {
          finish(() => rejectUrl(error))
        }
        const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
          finish(() => {
            rejectUrl(
              new Error(`Headless Chromium exited early (${code ?? signal}): ${parser.stderr}`),
            )
          })
        }
        child.stderr?.on('data', onStderr)
        child.once('error', onError)
        child.once('exit', onExit)
      })

      const socket = new WebSocket(wsUrl)
      this.socket = socket
      await new Promise<void>((resolveOpen, rejectOpen) => {
        let settled = false
        const finish = (cb: () => void): void => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          child.off('exit', onExit)
          cb()
        }
        const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
          finish(() =>
            rejectOpen(
              new Error(`Headless Chromium exited before CDP socket opened (${code ?? signal})`),
            ),
          )
        }
        const timer = setTimeout(() => {
          finish(() => rejectOpen(new Error('Timed out opening CDP socket')))
        }, 15_000)
        child.once('exit', onExit)
        socket.addEventListener(
          'open',
          () => {
            finish(resolveOpen)
          },
          { once: true },
        )
        socket.addEventListener(
          'error',
          () => {
            finish(() => rejectOpen(new Error('Failed to open CDP socket')))
          },
          { once: true },
        )
      })

      socket.addEventListener('message', (event) => {
        const payload = JSON.parse(String(event.data)) as {
          id?: number
          method?: string
          params?: { targetId?: string }
          result?: unknown
          error?: { message?: string }
        }
        if (payload.method === 'Target.targetCrashed' && payload.params?.targetId) {
          this.crashWaiters.get(payload.params.targetId)?.()
          return
        }
        if (typeof payload.id !== 'number') return
        const entry = this.pending.get(payload.id)
        if (!entry) return
        this.pending.delete(payload.id)
        if (payload.error) entry.reject(new Error(payload.error.message ?? 'CDP error'))
        else entry.resolve(payload.result)
      })
      socket.addEventListener('close', () => this.failPending('Decoder browser disconnected'))
      socket.addEventListener('error', () => this.failPending('Decoder browser socket error'))
      child.once('exit', () => this.failPending('Decoder browser exited'))

      await this.cdp('Target.setDiscoverTargets', { discover: true })
    } catch (error) {
      await this.stop()
      throw error
    }
  }

  private cdp<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<T> {
    const socket = this.socket
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP socket is not open'))
    }
    const id = this.nextId++
    return new Promise<T>((resolveResult, rejectResult) => {
      this.pending.set(id, {
        resolve: (value) => resolveResult(value as T),
        reject: rejectResult,
      })
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
  }

  async decode(
    input: Uint8Array,
    fault?: 'crash-renderer' | 'kill-process',
  ): Promise<ProcessedImage | null> {
    await this.ensureStarted()
    const { targetId } = await this.cdp<{ targetId: string }>('Target.createTarget', {
      url: 'about:blank',
    })
    const { sessionId } = await this.cdp<{ sessionId: string }>('Target.attachToTarget', {
      targetId,
      flatten: true,
    })
    const crashed = new Promise<never>((_, reject) => {
      this.crashWaiters.set(targetId, () => reject(new Error('Renderer target crashed')))
    })
    crashed.catch(() => {})
    try {
      await this.cdp('Runtime.evaluate', { expression: this.bundle }, sessionId)
      const encoded = Buffer.from(input).toString('base64')
      const expr = fault
        ? `new Promise(() => {
            const raw = Uint8Array.from(atob(${JSON.stringify(encoded)}), (c) => c.charCodeAt(0))
            void globalThis.__pluginImage.processImage(raw)
          })`
        : `(async () => {
            const raw = Uint8Array.from(atob(${JSON.stringify(encoded)}), (c) => c.charCodeAt(0))
            const result = await globalThis.__pluginImage.processImage(raw)
            if (!result) return null
            const toBase64 = (buf) => {
              let out = ''
              for (let i = 0; i < buf.length; i += 0x8000) {
                out += String.fromCharCode(...buf.subarray(i, i + 0x8000))
              }
              return btoa(out)
            }
            return {
              mime: result.mime,
              width: result.width,
              height: result.height,
              data: toBase64(result.data),
              thumbnail: toBase64(result.thumbnail),
            }
          })()`

      const evalPromise = this.cdp<{
        result?: { value?: unknown }
        exceptionDetails?: unknown
      }>(
        'Runtime.evaluate',
        { expression: expr, awaitPromise: true, returnByValue: true },
        sessionId,
      )
      evalPromise.catch(() => {})

      if (fault === 'crash-renderer') {
        void this.cdp('Page.crash', {}, sessionId).catch(() => {})
      } else if (fault === 'kill-process') {
        this.child?.kill('SIGKILL')
      }

      const answer = await Promise.race([evalPromise, crashed])
      if (answer.exceptionDetails || !answer.result?.value) return null
      const raw = answer.result.value as {
        mime: ProcessedImage['mime']
        width: number
        height: number
        data: string
        thumbnail: string
      }
      return processedImage({
        mime: raw.mime,
        width: raw.width,
        height: raw.height,
        data: bytes(raw.data),
        thumbnail: bytes(raw.thumbnail),
      })
    } catch {
      if (fault === 'kill-process') await this.stop()
      return null
    } finally {
      this.crashWaiters.delete(targetId)
      if (this.socket?.readyState === WebSocket.OPEN) {
        await this.cdp('Target.closeTarget', { targetId }).catch(() => {})
      }
    }
  }

  async stop(): Promise<void> {
    this.failPending('Decoder stopped')
    if (this.socket) {
      try {
        this.socket.close()
      } catch {
        // Socket may already be closing.
      }
      this.socket = null
    }
    const child = this.child
    this.child = null
    if (child && child.exitCode === null && child.signalCode === null) {
      await new Promise<void>((resolveWait) => {
        const finish = () => {
          clearTimeout(timer)
          resolveWait()
        }
        const timer = setTimeout(() => {
          child.off('exit', finish)
          resolveWait()
        }, 3000)
        child.once('exit', finish)
        try {
          child.kill('SIGKILL')
        } catch {
          // Process already exited.
        }
      })
    }
    const dir = this.userDataDir
    this.userDataDir = null
    if (dir) {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  }
}

const png = bytes(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
)
const webp = bytes('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA')
const jpeg = Uint8Array.of(255, 216, 255, 192, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0, 255, 217)

describe('plugin image preflight', () => {
  it('reads static dimensions from the stream instead of a supplied filename or MIME', () => {
    expect(staticImage(png)).toEqual({ mime: 'image/png', width: 1, height: 1 })
    expect(staticImage(webp)).toEqual({ mime: 'image/webp', width: 1, height: 1 })
    expect(staticImage(jpeg)).toEqual({ mime: 'image/jpeg', width: 1, height: 1 })
  })

  it('refuses oversized, truncated and animated images before decoding', async () => {
    for (const [width, height] of [
      [8193, 1],
      [8000, 4001],
      [0, 1],
    ]) {
      const bad = png.slice()
      const view = new DataView(bad.buffer)
      view.setUint32(16, width!)
      view.setUint32(20, height!)
      await expect(processImage(bad)).resolves.toBeNull()
    }
    const apng = png.slice()
    apng.set(Buffer.from('acTL'), 37)
    const animated = webp.slice()
    animated.set(Buffer.from('VP8X'), 12)
    animated[20] = 2
    for (const bad of [
      png.slice(0, -1),
      jpeg.slice(0, -1),
      webp.slice(0, -1),
      apng,
      animated,
      new TextEncoder().encode('<svg/>'),
      new Uint8Array(MEDIA_LIMITS.fileBytes + 1),
    ]) {
      await expect(processImage(bad)).resolves.toBeNull()
    }
  })

  it('limits decoder output and strips unexpected reply fields', () => {
    const image = { mime: 'image/png', width: 1, height: 1, data: png, thumbnail: webp }
    expect(processedImage({ ...image, path: '/private' })).toEqual(image)
    for (const change of [
      { mime: 'image/svg+xml' },
      { width: NaN },
      { height: 8193 },
      { data: png.subarray(0, 1) },
      { data: new Uint8Array() },
      { thumbnail: new Uint8Array(MEDIA_LIMITS.thumbnailBytes + 1) },
    ]) {
      expect(processedImage({ ...image, ...change })).toBeNull()
    }
  })
})

describe('HeadlessDecoder stderr parsing', () => {
  it('waits for a complete line when the DevTools URL is split across stderr chunks', () => {
    const parser = createDevToolsUrlParser()
    const fullUrl = 'ws://127.0.0.1:43210/devtools/browser/12345678-1234-1234-1234-1234567890ab'
    expect(
      parser.push(Buffer.from('noise\nDevTools listening on ws://127.0.0.1:43210/dev')),
    ).toBeNull()
    expect(
      parser.push(
        Buffer.from(`tools/browser/12345678-1234-1234-1234-1234567890ab\n${'x'.repeat(5000)}`),
      ),
    ).toBe(fullUrl)
    expect(parser.stderr.length).toBeLessThanOrEqual(4096)

    const crlf = createDevToolsUrlParser()
    expect(crlf.push(Buffer.from('DevTools listening on ws://127.0.0.1:9222/dev'))).toBeNull()
    expect(crlf.push(Buffer.from('tools/browser/win-id\r\n'))).toBe(
      'ws://127.0.0.1:9222/devtools/browser/win-id',
    )
  })
})

describe('plugin image decoding', () => {
  let decoder: HeadlessDecoder

  beforeAll(async () => {
    const executable = findChromium()
    if (!executable) {
      throw new Error('No Chrome/Chromium executable found for real plugin image decoding tests')
    }
    const bundle = await bundlePluginImage()
    decoder = new HeadlessDecoder(executable, bundle)
    await decoder.start()
  }, 90_000)

  afterAll(async () => {
    await decoder?.stop()
  }, 15_000)

  it('decodes PNG fixtures, strips tEXt/iTXt/eXIf/GPS metadata and produces a WebP thumbnail', async () => {
    const input = await readFixture('sample-meta.png')
    expect(pngChunks(input)).toEqual(expect.arrayContaining(['IHDR', 'tEXt', 'iTXt', 'eXIf']))
    expect(asciiText(input)).toContain('Secret-PNG-Author-Metadata')
    expect(asciiText(input)).toContain('Secret-PNG-GPS')
    expect(asciiText(input)).toContain('TestCameraMake')

    const result = await decoder.decode(input)
    expect(result).not.toBeNull()
    expect(result!.mime).toBe('image/png')
    expect(result!.width).toBe(640)
    expect(result!.height).toBe(320)
    expect(iconType(result!.data)).toBe('image/png')
    expect(iconSize(result!.data, 'image/png')).toEqual({ width: 640, height: 320 })

    const outChunks = pngChunks(result!.data)
    for (const metaChunk of ['tEXt', 'iTXt', 'zTXt', 'eXIf']) {
      expect(outChunks).not.toContain(metaChunk)
    }
    for (const secret of [
      'Secret-PNG-Author-Metadata',
      'Secret-PNG-GPS',
      'Secret-PNG-EXIF-GPS',
      'TestCameraMake',
      'TestCameraModel',
    ]) {
      expect(asciiText(result!.data)).not.toContain(secret)
      expect(asciiText(result!.thumbnail)).not.toContain(secret)
    }

    expect(iconType(result!.thumbnail)).toBe('image/webp')
    expect(iconSize(result!.thumbnail, 'image/webp')).toEqual({ width: 448, height: 224 })
    expect(result!.thumbnail.byteLength).toBeLessThanOrEqual(MEDIA_LIMITS.thumbnailBytes)

    // Both re-encoded outputs must decode cleanly as standalone static images.
    const roundTrip = await decoder.decode(result!.thumbnail)
    expect(roundTrip).toMatchObject({ mime: 'image/webp', width: 448, height: 224 })
  }, 30_000)

  it('decodes JPEG fixtures, strips APP1 EXIF/GPS and COM segments and honors EXIF rotation', async () => {
    const input = await readFixture('sample-exif.jpg')
    expect(jpegMarkers(input)).toEqual(expect.arrayContaining([0xe1, 0xfe]))
    expect(asciiText(input)).toContain('Secret-JPEG-EXIF-GPS')
    expect(asciiText(input)).toContain('Secret-JPEG-Comment')

    const result = await decoder.decode(input)
    expect(result).not.toBeNull()
    expect(result!.mime).toBe('image/jpeg')
    expect(result!.width).toBe(600)
    expect(result!.height).toBe(300)
    expect(iconType(result!.data)).toBe('image/jpeg')
    expect(iconSize(result!.data, 'image/jpeg')).toEqual({ width: 600, height: 300 })

    const outMarkers = jpegMarkers(result!.data)
    expect(outMarkers).not.toContain(0xe1)
    expect(outMarkers).not.toContain(0xfe)
    for (const secret of [
      'Exif',
      'Secret-JPEG-EXIF-GPS',
      'Secret-JPEG-Comment',
      'TestCameraMake',
      'TestCameraModel',
    ]) {
      expect(asciiText(result!.data)).not.toContain(secret)
      expect(asciiText(result!.thumbnail)).not.toContain(secret)
    }
    expect(iconType(result!.thumbnail)).toBe('image/webp')
    expect(iconSize(result!.thumbnail, 'image/webp')).toEqual({ width: 448, height: 224 })

    // EXIF Orientation=6 swaps 240x120 into 120x240 and strips EXIF; smaller images never upscale.
    const rotatedInput = await readFixture('sample-rotated.jpg')
    expect(staticImage(rotatedInput)).toEqual({ mime: 'image/jpeg', width: 240, height: 120 })
    const rotated = await decoder.decode(rotatedInput)
    expect(rotated).not.toBeNull()
    expect(rotated!.mime).toBe('image/jpeg')
    expect(rotated!.width).toBe(120)
    expect(rotated!.height).toBe(240)
    expect(iconSize(rotated!.data, 'image/jpeg')).toEqual({ width: 120, height: 240 })
    expect(jpegMarkers(rotated!.data)).not.toContain(0xe1)
    expect(asciiText(rotated!.data)).not.toContain('Secret-Rotated-EXIF-GPS')
    expect(iconType(rotated!.thumbnail)).toBe('image/webp')
    expect(iconSize(rotated!.thumbnail, 'image/webp')).toEqual({ width: 120, height: 240 })
  }, 30_000)

  it('decodes WebP fixtures, strips EXIF chunks, scales large thumbnails and rejects corrupt streams', async () => {
    const input = await readFixture('sample-large.webp')
    expect(webpChunks(input)).toEqual(expect.arrayContaining(['VP8X', 'EXIF']))
    expect(asciiText(input)).toContain('Secret-WebP-EXIF-GPS')

    const result = await decoder.decode(input)
    expect(result).not.toBeNull()
    expect(result!.mime).toBe('image/webp')
    expect(result!.width).toBe(900)
    expect(result!.height).toBe(450)
    expect(iconType(result!.data)).toBe('image/webp')
    expect(iconSize(result!.data, 'image/webp')).toEqual({ width: 900, height: 450 })
    expect(webpChunks(result!.data)).not.toContain('EXIF')
    expect(webpChunks(result!.data)).not.toContain('XMP ')
    expect(asciiText(result!.data)).not.toContain('Secret-WebP-EXIF-GPS')
    expect(asciiText(result!.data)).not.toContain('TestCameraMake')
    expect(iconType(result!.thumbnail)).toBe('image/webp')
    expect(iconSize(result!.thumbnail, 'image/webp')).toEqual({ width: 448, height: 224 })
    expect(asciiText(result!.thumbnail)).not.toContain('Secret-WebP-EXIF-GPS')

    // Valid PNG framing with corrupted IDAT bytes passes header preflight but fails real decoding.
    const corruptPng = await readFixture('sample-meta.png')
    const idatOffset = Buffer.from(corruptPng).indexOf('IDAT')
    expect(idatOffset).toBeGreaterThan(8)
    corruptPng.fill(0xff, idatOffset + 4, idatOffset + 24)
    expect(staticImage(corruptPng)).not.toBeNull()
    await expect(decoder.decode(corruptPng)).resolves.toBeNull()
  }, 30_000)

  it('recovers after a renderer crash or decoder process exit without corrupting inputs', async () => {
    const input = await readFixture('sample-meta.png')
    const snapshot = input.slice()
    const before = await decoder.decode(input)
    expect(before).not.toBeNull()

    // Renderer crash during decode settles cleanly and the next decode succeeds.
    await expect(decoder.decode(input, 'crash-renderer')).resolves.toBeNull()
    const afterRendererCrash = await decoder.decode(input)
    expect(afterRendererCrash).toMatchObject({ mime: 'image/png', width: 640, height: 320 })

    // Killing the entire decoder process settles cleanly and spawns a fresh decoder on retry.
    await expect(decoder.decode(input, 'kill-process')).resolves.toBeNull()
    expect(input).toEqual(snapshot)
    expect(before!.width).toBe(640)

    const afterProcessKill = await decoder.decode(await readFixture('sample-exif.jpg'))
    expect(afterProcessKill).not.toBeNull()
    expect(afterProcessKill).toMatchObject({ mime: 'image/jpeg', width: 600, height: 300 })
    expect(iconSize(afterProcessKill!.thumbnail, 'image/webp')).toEqual({
      width: 448,
      height: 224,
    })
  }, 60_000)
})
