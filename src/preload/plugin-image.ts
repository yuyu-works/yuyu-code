import { staticImage } from '@shared/plugin-image-header'
import { MEDIA_LIMITS, validDimensions, type ProcessedImage } from '@shared/plugin-media'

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
