import { iconSize, iconType } from '@shared/image-header'
import {
  boundedBytes,
  MEDIA_LIMITS,
  validDimensions,
  type ProcessedImage,
} from '@shared/plugin-media'

// Only the browser primitives used by this sandboxed preload. No DOM globals in the host project.
interface Bitmap {
  width: number
  height: number
  close(): void
}
declare function createImageBitmap(blob: Blob): Promise<Bitmap>
declare class OffscreenCanvas {
  constructor(width: number, height: number)
  getContext(
    type: '2d',
  ): { drawImage(source: Bitmap, x: number, y: number, width: number, height: number): void } | null
  convertToBlob(options: { type: string; quality: number }): Promise<Blob>
}

function staticPng(view: DataView): boolean {
  let data = false
  for (let at = 8; at + 12 <= view.byteLength;) {
    const size = view.getUint32(at)
    const kind = view.getUint32(at + 4)
    if (at === 8 && size !== 13) return false
    if (kind === 0x6163544c || kind === 0x6663544c || kind === 0x66644154) return false // acTL, fcTL, fdAT
    if (kind === 0x49444154) data = true // IDAT
    at += size + 12
    if (kind === 0x49454e44) return data && size === 0 && at === view.byteLength // IEND
  }
  return false
}

function staticWebp(view: DataView): boolean {
  if (view.getUint32(4, true) !== view.byteLength - 8) return false
  let frames = 0
  let at = 12
  while (at + 8 <= view.byteLength) {
    const kind = view.getUint32(at)
    const size = view.getUint32(at + 4, true)
    if (kind === 0x414e494d || kind === 0x414e4d46) return false // ANIM, ANMF
    if (
      kind === 0x56503858 &&
      (size !== 10 || at + 18 > view.byteLength || view.getUint8(at + 8) & 2)
    )
      return false
    if (kind === 0x56503820 || kind === 0x5650384c) frames++ // VP8, VP8L
    at += 8 + size + (size & 1)
  }
  return frames === 1 && at === view.byteLength
}

/** Reject animation and excessive dimensions before giving a compressed stream to a codec. */
export function staticImage(bytes: Uint8Array) {
  if (!boundedBytes(bytes, MEDIA_LIMITS.fileBytes)) return null
  const mime = iconType(bytes)
  if (!mime) return null
  const size = iconSize(bytes, mime)
  if (!size || !validDimensions(size.width, size.height)) return null
  const view = new DataView(bytes.buffer)
  if (mime === 'image/png' && !staticPng(view)) return null
  if (mime === 'image/webp' && !staticWebp(view)) return null
  if (mime === 'image/jpeg' && view.getUint16(bytes.length - 2) !== 0xffd9) return null
  return { ...size, mime }
}

async function encode(bitmap: Bitmap, type: string, thumbnail: boolean) {
  const scale = thumbnail
    ? Math.min(1, MEDIA_LIMITS.thumbnailEdge / Math.max(bitmap.width, bitmap.height))
    : 1
  const width = Math.max(1, Math.round(bitmap.width * scale))
  const height = Math.max(1, Math.round(bitmap.height * scale))
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas unavailable')
  context.drawImage(bitmap, 0, 0, width, height)
  const blob = await canvas.convertToBlob({ type, quality: thumbnail ? 0.8 : 0.95 })
  const limit = thumbnail ? MEDIA_LIMITS.thumbnailBytes : MEDIA_LIMITS.fileBytes
  if (blob.type !== type || !blob.size || blob.size > limit) throw new Error('Invalid encoding')
  return new Uint8Array(await blob.arrayBuffer())
}

export async function processImage(bytes: Uint8Array<ArrayBuffer>): Promise<ProcessedImage | null> {
  const header = staticImage(bytes)
  if (!header) return null
  const { mime } = header
  const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }))
  try {
    const { width, height } = bitmap
    // EXIF rotation may exchange the two dimensions.
    if (
      !validDimensions(width, height) ||
      !(
        (width === header.width && height === header.height) ||
        (height === header.width && width === header.height)
      )
    )
      return null
    const thumbnail = await encode(bitmap, 'image/webp', true)
    const data = await encode(bitmap, mime, false)
    return { mime, width, height, data, thumbnail }
  } finally {
    bitmap.close()
  }
}
