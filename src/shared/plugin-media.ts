import { PLATFORM_LIMITS } from './plugin-platform'

/** The still images a plugin may be given, by the type their own header names. */
export const MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const

export const MEDIA_LIMITS = {
  items: PLATFORM_LIMITS.mediaItems,
  fileBytes: 20 * 1024 * 1024,
  batchBytes: 64 * 1024 * 1024,
  chunkBytes: 256 * 1024,
  transfers: 2,
  edge: 8192,
  pixels: 32_000_000,
  decodedBytes: 128 * 1024 * 1024,
  thumbnailEdge: 448,
  thumbnailBytes: 256 * 1024,
  referenceMs: 15 * 60_000,
  /** How long a picker may stay open before what it asked for is void. */
  pickMs: 15 * 60_000,
  uploadMs: 5 * 60_000,
  parseMs: 15_000,
} as const

export interface MediaRef {
  ref: string
  mime: (typeof MEDIA_TYPES)[number]
  width: number
  height: number
  bytes: number
  expiresAt: number
}

/** Private to the decoder and host. Both fields are newly encoded images. */
export interface ProcessedImage {
  mime: MediaRef['mime']
  width: number
  height: number
  data: Uint8Array
  thumbnail: Uint8Array
}

export function validDimensions(width: number, height: number): boolean {
  return (
    Number.isSafeInteger(width) &&
    Number.isSafeInteger(height) &&
    width > 0 &&
    height > 0 &&
    Math.max(width, height) <= MEDIA_LIMITS.edge &&
    width * height <= MEDIA_LIMITS.pixels &&
    width * height * 4 <= MEDIA_LIMITS.decodedBytes
  )
}

export function boundedBytes(value: unknown, max: number): value is Uint8Array<ArrayBuffer> {
  return (
    value instanceof Uint8Array &&
    value.buffer instanceof ArrayBuffer &&
    value.byteLength > 0 &&
    value.byteLength <= max &&
    value.byteLength === value.buffer.byteLength
  )
}

/** Project only the bounded fields of a decoder reply onto the private host channel. */
export function processedImage(value: unknown): ProcessedImage | null {
  if (!value || typeof value !== 'object') return null
  const { mime, width, height, data, thumbnail } = value as ProcessedImage
  if (
    (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp') ||
    !validDimensions(width, height) ||
    !boundedBytes(data, MEDIA_LIMITS.fileBytes) ||
    !boundedBytes(thumbnail, MEDIA_LIMITS.thumbnailBytes)
  )
    return null
  return { mime, width, height, data, thumbnail }
}
