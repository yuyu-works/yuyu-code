import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, open, readdir, rename, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { iconSize, iconType } from '@shared/image-header'

export const LIMIT = 5120
export const TIMEOUT = 15_000
type Size = { width: number; height: number }
type Picture = { path: string; thumbnail: string }

export class PrivacyPictures {
  private saving = false
  private readonly shutdown = new AbortController()

  constructor(
    private readonly directory: string,
    private readonly convert: (
      source: string,
      target: string,
      signal: AbortSignal,
    ) => Promise<void>,
    private readonly thumbnail: (file: string) => Promise<string>,
  ) {}

  stop(): void {
    this.shutdown.abort()
  }

  async cleanup(): Promise<void> {
    const entries = await readdir(this.directory, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const match =
        /^\.(?:cover-([1-9]\d{0,9})-)?[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.jpg$/.exec(
          entry.name,
        )
      if (!match) continue
      const path = join(this.directory, entry.name)
      if (match[1]) {
        try {
          process.kill(Number(match[1]), 0)
          continue
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') continue
        }
      } else {
        // Older copies had no owner PID. Allow both conversion and thumbnail timeouts.
        const info = await stat(path).catch(() => null)
        if (!info || Date.now() - info.mtimeMs < TIMEOUT * 4) continue
      }
      await unlink(path).catch(() => {})
    }
  }

  private async copies(): Promise<number[]> {
    const entries = await readdir(this.directory, { withFileTypes: true })
    return entries
      .flatMap((entry) => {
        const match = entry.isFile() && /^cover-([1-9]\d*)\.jpg$/.exec(entry.name)
        return match && Number.isSafeInteger(Number(match[1])) ? [Number(match[1])] : []
      })
      .sort((a, b) => b - a)
  }

  private path(timestamp: number): string {
    return join(this.directory, `cover-${timestamp}.jpg`)
  }

  async current(): Promise<Picture | null> {
    try {
      const [last] = await this.copies()
      if (!last) return null
      const path = this.path(last)
      const thumbnail = await this.thumbnail(path)
      return thumbnail ? { path, thumbnail } : null
    } catch {
      return null
    }
  }

  async replace(source: string): Promise<string> {
    const { signal } = this.shutdown
    if (this.saving || signal.aborted) throw new Error('Cannot open picture')
    this.saving = true
    const temp = join(this.directory, `.cover-${process.pid}-${randomUUID()}.jpg`)
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      const old = await this.copies()
      const timestamp = Math.max(Date.now(), (old[0] ?? 0) + 1)
      if (!Number.isSafeInteger(timestamp)) throw new Error()
      signal.throwIfAborted()
      await this.convert(source, temp, signal)
      signal.throwIfAborted()
      const thumbnail = await this.thumbnail(temp)
      if (!thumbnail || signal.aborted) throw new Error()
      await rename(temp, this.path(timestamp))
      await Promise.all(old.map((time) => unlink(this.path(time)).catch(() => {})))
      return thumbnail
    } catch {
      await unlink(temp).catch(() => {})
      // File and process errors contain the user's paths.
      throw new Error('Cannot open picture')
    } finally {
      this.saving = false
    }
  }
}

const CONVERT = `
ObjC.import('Foundation')
ObjC.import('CoreGraphics')
ObjC.import('ImageIO')
function run(argv) {
  const src = $.CGImageSourceCreateWithURL($.NSURL.fileURLWithPath(argv[0]), null)
  if (!src || !$.CGImageSourceGetCount(src)) throw Error()
  const image = $.CGImageSourceCreateThumbnailAtIndex(src, 0, $({
    kCGImageSourceCreateThumbnailFromImageAlways: true,
    kCGImageSourceCreateThumbnailWithTransform: true,
    kCGImageSourceThumbnailMaxPixelSize: Number(argv[2])
  }))
  if (!image || !$.CGImageGetWidth(image) || $.CGImageSourceGetStatusAtIndex(src, 0) !== 0) throw Error()
  const dest = $.CGImageDestinationCreateWithURL($.NSURL.fileURLWithPath(argv[1]), $('public.jpeg'), 1, null)
  const options = {}
  options[ObjC.unwrap(ObjC.castRefToObject($.kCGImageDestinationLossyCompressionQuality))] = 0.88
  $.CGImageDestinationAddImage(dest, image, $(options))
  if (!$.CGImageDestinationFinalize(dest)) throw Error()
}
`

export async function convertMacPicture(
  source: string,
  target: string,
  signal?: AbortSignal,
): Promise<void> {
  await promisify(execFile)(
    '/usr/bin/osascript',
    ['-l', 'JavaScript', '-e', CONVERT, '--', source, target, String(LIMIT)],
    { timeout: TIMEOUT, killSignal: 'SIGKILL', signal },
  )
}

// Windows shell thumbnails can already be rotated. Compare with the intended dimensions,
// not the JPEG's stored scan order, before stripping all metadata.
function swapsAxes(header: Buffer): boolean {
  const start = header.indexOf('Exif\0\0')
  if (start < 0) return false
  const tiff = header.subarray(start + 6)
  const little = tiff.toString('ascii', 0, 2) === 'II'
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.length)
  const offset = view.getUint32(4, little)
  const count = view.getUint16(offset, little)
  for (let i = 0; i < count; i++) {
    const field = offset + 2 + 12 * i
    if (view.getUint16(field, little) === 0x112) {
      const orientation = view.getUint16(field + 8, little)
      return orientation >= 5 && orientation <= 8
    }
  }
  return false
}

export async function pictureSize(path: string, saved = false): Promise<Size> {
  const file = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(512 * 1024)
    const { bytesRead } = await file.read(buffer)
    const header = buffer.subarray(0, bytesRead)
    const type = iconType(header)
    if (saved) {
      const end = Buffer.alloc(2)
      await file.read(end, 0, 2, (await file.stat()).size - 2)
      if (type !== 'image/jpeg' || end.readUInt16BE() !== 0xffd9) throw new Error()
    }
    if (!type && header.toString('ascii', 0, 2) === 'BM') {
      const width = header.readInt32LE(18),
        height = Math.abs(header.readInt32LE(22))
      if (width > 0 && height > 0) return { width, height }
    }
    const size = type && iconSize(header, type)
    if (!size) throw new Error()
    return !saved && type === 'image/jpeg' && swapsAxes(header)
      ? { width: size.height, height: size.width }
      : size
  } finally {
    await file.close()
  }
}

export function windowsPictureSize(original: Size, actual: Size): Size {
  const { width, height } = actual
  const scale = Math.min(
    1,
    LIMIT / Math.max(width, height),
    original.width / width,
    original.height / height,
  )
  if (
    width <= 0 ||
    height <= 0 ||
    Math.abs(width * original.height - height * original.width) >
      Math.max(original.width, original.height)
  )
    throw new Error()
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}
