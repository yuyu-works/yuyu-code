// A Kettu plugin's icon: `assets/icon.png`, `.webp` or `.jpg` in its package, told apart by its
// bytes rather than its name. One the Marketplace shows is square, 256 to 1024 px a side and at
// most 512 KB. SVG is never read, since it can carry scripts.

import {
  MARKET_ICON_LIMITS,
  MARKET_PREVIEW_LIMITS,
  type MarketIconType,
} from '@shared/market-publish'
import { iconSize, iconType } from '@shared/image-header'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text' // yuyu: ours

export { iconSize, iconType }

/** The files a package's icon is read from, in order, with the type each must be. */
export const ICON_FILES: readonly (readonly [string, MarketIconType])[] = [
  ['assets/icon.png', 'image/png'],
  ['assets/icon.webp', 'image/webp'],
  ['assets/icon.jpg', 'image/jpeg'],
]

const NAMES: Record<MarketIconType, string> = {
  'image/png': 'PNG',
  'image/webp': 'WebP',
  'image/jpeg': 'JPEG',
}

export type IconCheck =
  { ok: true; type: MarketIconType; width: number; height: number } | { ok: false; reason: string }

/** Whether text that starts as markup, such as an SVG image, is what the bytes are. */
function isMarkup(data: Uint8Array): boolean {
  const head = new TextDecoder().decode(data.subarray(0, 512)).trimStart().toLowerCase()
  return head.startsWith('<?xml') || head.startsWith('<svg') || head.startsWith('<!doctype svg')
}

/**
 * Whether bytes are an icon the Marketplace shows, of `type` as its file name or listing says:
 * that image type by its header, square, 256 to 1024 px a side and at most 512 KB. A refusal
 * says why in a phrase that follows the file's name.
 */
export function checkIcon(data: Uint8Array, type: MarketIconType): IconCheck {
  const { bytes, min, max } = MARKET_ICON_LIMITS
  if (data.length === 0) return { ok: false, reason: 'is empty' }
  if (data.length > bytes) {
    return {
      ok: false,
      reason: `is ${Math.ceil(data.length / 1024)} KB, over the ${bytes / 1024} KB limit`,
    }
  }
  const found = iconType(data)
  if (found === null) {
    return {
      ok: false,
      reason: isMarkup(data)
        ? `is an SVG or other markup file, which ${PRODUCT_NAME} does not read as an icon`
        : 'is not a PNG, WebP or JPEG image',
    }
  }
  if (found !== type) {
    return { ok: false, reason: `is a ${NAMES[found]} image, not ${NAMES[type]}` }
  }
  const size = iconSize(data, found)
  if (!size)
    return {
      ok: false,
      reason: `has no size ${PRODUCT_NAME} can read in its ${NAMES[found]} header`,
    }
  const { width, height } = size
  if (width !== height) return { ok: false, reason: `is ${width} x ${height} px, not square` }
  if (width < min || width > max) {
    return {
      ok: false,
      reason: `is ${width} x ${height} px, not between ${min} and ${max} px`,
    }
  }
  return { ok: true, type: found, width, height }
}

/**
 * Whether bytes are a Marketplace theme preview image: PNG, WebP or JPEG matching its declared
 * type, rectangular up to `MARKET_PREVIEW_LIMITS.max` px per side and at most 5 MiB, never SVG.
 */
export function checkPreviewImage(data: Uint8Array, type: MarketIconType): IconCheck {
  const { bytes, max } = MARKET_PREVIEW_LIMITS
  if (data.length === 0) return { ok: false, reason: 'is empty' }
  if (data.length > bytes) {
    return {
      ok: false,
      reason: `is ${Math.ceil(data.length / 1024)} KB, over the ${bytes / 1024} KB limit`,
    }
  }
  const found = iconType(data)
  if (found === null) {
    return {
      ok: false,
      reason: isMarkup(data)
        ? `is an SVG or other markup file, which ${PRODUCT_NAME} does not read as an image`
        : 'is not a PNG, WebP or JPEG image',
    }
  }
  if (found !== type) {
    return { ok: false, reason: `is a ${NAMES[found]} image, not ${NAMES[type]}` }
  }
  const size = iconSize(data, found)
  if (!size)
    return {
      ok: false,
      reason: `has no size ${PRODUCT_NAME} can read in its ${NAMES[found]} header`,
    }
  const { width, height } = size
  if (width < 1 || height < 1 || width > max || height > max) {
    return {
      ok: false,
      reason: `is ${width} x ${height} px, over the ${max} px limit`,
    }
  }
  return { ok: true, type: found, width, height }
}

export function iconDataUrl(data: Uint8Array, type: MarketIconType): string {
  return `data:${type};base64,${Buffer.from(data).toString('base64')}`
}
