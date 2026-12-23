// What an image's own header says of it, read before any codec sees the file. The decoder takes
// nothing else, and the host names the reason when a chosen image is none a plugin may have.

import { iconSize, iconType } from './image-header'
import { boundedBytes, MEDIA_LIMITS, validDimensions } from './plugin-media'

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

/** Why its header alone rules an image out; null when it does not. */
export function imageProblem(bytes: Uint8Array): 'unsupported_type' | 'too_large' | null {
  if (staticImage(bytes)) return null
  const mime = iconType(bytes)
  const size = mime && iconSize(bytes, mime)
  return size && !validDimensions(size.width, size.height) ? 'too_large' : 'unsupported_type'
}
