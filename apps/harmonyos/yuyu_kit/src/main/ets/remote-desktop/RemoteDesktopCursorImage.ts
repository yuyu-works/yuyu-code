// Keep cursor image validation and state parsing in sync with src/shared/remote-desktop-cursor.ts.

import { decodeBase64, utf8Encode } from '../crypto/BaseEncoding';

export const REMOTE_DESKTOP_CURSOR_IMAGE_CAPABILITY = 'cursor.image';
export const REMOTE_DESKTOP_MAX_CURSOR_IMAGE_BYTES = 48 * 1024;
export const REMOTE_DESKTOP_MAX_CURSOR_IMAGE_SIDE = 128;
export const REMOTE_DESKTOP_MAX_CURSOR_DISPLAY_SIDE = 96;
export const REMOTE_DESKTOP_MAX_CURSOR_IMAGES = 64;

export type RemoteDesktopCursorShape =
  | 'arrow'
  | 'ibeam'
  | 'pointingHand'
  | 'crosshair'
  | 'resizeHorizontal'
  | 'resizeVertical';

export interface RemoteDesktopCursorImage {
  readonly type: 'cursor.image';
  readonly id: string;
  readonly width: number;
  readonly height: number;
  readonly hotX: number;
  readonly hotY: number;
  readonly png: string;
  readonly bytes: Uint8Array;
  readonly scale: 1 | 2;
  readonly displayWidth: number;
  readonly displayHeight: number;
  readonly displayHotX: number;
  readonly displayHotY: number;
}

export interface RemoteDesktopCursorState {
  readonly x: number;
  readonly y: number;
  readonly visible: boolean;
  readonly shape: RemoteDesktopCursorShape;
  readonly image?: string;
}

const IMAGE_ID_RE = /^[0-9a-f]{16}$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const PNG_IHDR_PREFIX = Uint8Array.of(
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
);
const TAG_IHDR = 0x49484452;
const TAG_ACTL = 0x6163544c;
const TAG_IDAT = 0x49444154;
const TAG_IEND = 0x49454e44;

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let bit = 0; bit < 8; bit++) {
    c = (c >>> 1) ^ ((c & 1) !== 0 ? 0xedb88320 : 0);
  }
  CRC_TABLE[i] = c >>> 0;
}

export function isRemoteDesktopCursorImageId(value: unknown): value is string {
  return typeof value === 'string' && IMAGE_ID_RE.test(value);
}

export function isRemoteDesktopCursorShape(value: unknown): value is RemoteDesktopCursorShape {
  return value === 'arrow' ||
    value === 'ibeam' ||
    value === 'pointingHand' ||
    value === 'crosshair' ||
    value === 'resizeHorizontal' ||
    value === 'resizeVertical';
}

export function normalizeRemoteDesktopCursorShape(value: unknown): RemoteDesktopCursorShape {
  return isRemoteDesktopCursorShape(value) ? value : 'arrow';
}

function isIntegerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function hasPngIhdrPrefix(bytes: Uint8Array): boolean {
  if (bytes.length < 33) return false;
  for (let i = 0; i < PNG_IHDR_PREFIX.length; i++) {
    if (bytes[i] !== PNG_IHDR_PREFIX[i]) return false;
  }
  return true;
}

// Check PNG chunks, lengths, and CRCs before passing an untrusted image to the system decoder.
function validPngChunks(bytes: Uint8Array, view: DataView): boolean {
  let hasData = false;
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    const end = offset + 8 + length;
    if (end + 4 > bytes.length) return false;
    const tag = view.getUint32(offset + 4);
    if ((tag === TAG_IHDR && offset !== 8) || tag === TAG_ACTL) return false;
    let crc = 0xffffffff;
    for (let i = offset + 4; i < end; i++) {
      crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]) & 0xff];
    }
    if (((crc ^ 0xffffffff) >>> 0) !== view.getUint32(end)) return false;
    if (tag === TAG_IDAT && length > 0) hasData = true;
    if (tag === TAG_IEND) return hasData && length === 0 && end + 4 === bytes.length;
    offset = end + 4;
  }
  return false;
}

export function parseRemoteDesktopCursorImage(value: unknown): RemoteDesktopCursorImage | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const type = raw.type;
  const id = raw.id;
  const width = raw.width;
  const height = raw.height;
  const hotX = raw.hotX;
  const hotY = raw.hotY;
  const png = raw.png;
  if (
    type !== 'cursor.image' ||
    !isRemoteDesktopCursorImageId(id) ||
    !isIntegerInRange(width, 1, REMOTE_DESKTOP_MAX_CURSOR_IMAGE_SIDE) ||
    !isIntegerInRange(height, 1, REMOTE_DESKTOP_MAX_CURSOR_IMAGE_SIDE) ||
    !isIntegerInRange(hotX, 0, width - 1) ||
    !isIntegerInRange(hotY, 0, height - 1) ||
    typeof png !== 'string' ||
    png.length > REMOTE_DESKTOP_MAX_CURSOR_IMAGE_BYTES ||
    png.length % 4 !== 0 ||
    !BASE64_RE.test(png)
  ) {
    return null;
  }
  try {
    const json = JSON.stringify(value);
    if (
      typeof json !== 'string' ||
      json.length > REMOTE_DESKTOP_MAX_CURSOR_IMAGE_BYTES ||
      utf8Encode(json).length > REMOTE_DESKTOP_MAX_CURSOR_IMAGE_BYTES
    ) {
      return null;
    }
    const bytes = decodeBase64(png);
    if (!bytes || !hasPngIhdrPrefix(bytes)) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const pixelWidth = view.getUint32(16);
    const pixelHeight = view.getUint32(20);
    const scale: 1 | 2 | 0 = pixelWidth === width && pixelHeight === height
      ? 1
      : pixelWidth === width * 2 && pixelHeight === height * 2
        ? 2
        : 0;
    if (scale === 0 || !validPngChunks(bytes, view)) return null;
    const fit = Math.min(1, REMOTE_DESKTOP_MAX_CURSOR_DISPLAY_SIDE / Math.max(width, height));
    return {
      type: 'cursor.image',
      id,
      width,
      height,
      hotX,
      hotY,
      png,
      bytes,
      scale,
      displayWidth: width * fit,
      displayHeight: height * fit,
      displayHotX: hotX * fit,
      displayHotY: hotY * fit,
    };
  } catch {
    return null;
  }
}

export function parseRemoteDesktopCursorState(
  value: unknown,
  images: boolean = true,
): RemoteDesktopCursorState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const x = raw.x;
  const y = raw.y;
  if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
    return null;
  }
  const visible = typeof raw.visible === 'boolean' ? raw.visible : raw.visible === undefined ? true : null;
  if (visible === null) return null;
  const shape = normalizeRemoteDesktopCursorShape(raw.shape);
  const clampedX = Math.max(0, Math.min(1, x));
  const clampedY = Math.max(0, Math.min(1, y));
  if (images && isRemoteDesktopCursorImageId(raw.image)) {
    return { x: clampedX, y: clampedY, visible, shape, image: raw.image };
  }
  return { x: clampedX, y: clampedY, visible, shape };
}
