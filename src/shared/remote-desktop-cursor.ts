import { isRemoteDesktopCursorShape, type RemoteDesktopCursorShape } from './remote-desktop'

export interface CursorImage {
  type: 'cursor.image'
  id: string
  width: number
  height: number
  hotX: number
  hotY: number
  png: string
}

export interface CursorState {
  x: number
  y: number
  visible: boolean
  shape: RemoteDesktopCursorShape
  image?: string
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{16}$/.test(value)
}

export function cursorState(value: CursorState, images: boolean): CursorState | null {
  const { x, y, visible, shape, image } = value
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    typeof visible !== 'boolean' ||
    !isRemoteDesktopCursorShape(shape)
  )
    return null
  return {
    x: Math.max(0, Math.min(1, x)),
    y: Math.max(0, Math.min(1, y)),
    visible,
    shape,
    ...(images && isId(image) ? { image } : {}),
  }
}

function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

function uint32(bytes: string, offset: number): number {
  return (
    ((bytes.charCodeAt(offset) << 24) |
      (bytes.charCodeAt(offset + 1) << 16) |
      (bytes.charCodeAt(offset + 2) << 8) |
      bytes.charCodeAt(offset + 3)) >>>
    0
  )
}

// Check the chunks before passing an untrusted image to the system cursor decoder.
function validChunks(bytes: string): boolean {
  let data = false
  let offset = 8
  while (offset + 12 <= bytes.length) {
    const end = offset + 8 + uint32(bytes, offset)
    if (end + 4 > bytes.length) return false
    const tag = bytes.slice(offset + 4, offset + 8)
    if ((tag === 'IHDR' && offset !== 8) || tag === 'acTL') return false
    let crc = -1
    for (let i = offset + 4; i < end; i++) {
      crc ^= bytes.charCodeAt(i)
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
    }
    if (~crc >>> 0 !== uint32(bytes, end)) return false
    if (tag === 'IDAT' && end > offset + 8) data = true
    if (tag === 'IEND') return data && end === offset + 8 && end + 4 === bytes.length
    offset = end + 4
  }
  return false
}

export function parseCursorImage(value: unknown): { image: CursorImage; scale: 1 | 2 } | null {
  if (!value || typeof value !== 'object') return null
  const { type, id, width, height, hotX, hotY, png } = value as Partial<CursorImage>
  if (
    type !== 'cursor.image' ||
    !isId(id) ||
    !integer(width, 1, 128) ||
    !integer(height, 1, 128) ||
    !integer(hotX, 0, width - 1) ||
    !integer(hotY, 0, height - 1) ||
    typeof png !== 'string' ||
    png.length > 48 * 1024 ||
    png.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(png)
  )
    return null
  try {
    if (new TextEncoder().encode(JSON.stringify(value)).length > 48 * 1024) return null
    const bytes = atob(png)
    if (!bytes.startsWith('\x89PNG\r\n\x1a\n\0\0\0\rIHDR')) return null
    const scale = uint32(bytes, 16) / width
    if ((scale !== 1 && scale !== 2) || uint32(bytes, 20) !== height * scale || !validChunks(bytes))
      return null
    return { image: { type, id, width, height, hotX, hotY, png }, scale }
  } catch {
    return null
  }
}
