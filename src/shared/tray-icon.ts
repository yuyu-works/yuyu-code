import type { AppIcon } from './settings'
import { TRAY_FISH_PATHS } from './yuyu/tray-fish'

/** All selectable tray / menu bar icon styles, in picker order. */
export const TRAY_ICON_STYLES = ['auto', 'brand', 'app-icon', 'white', 'black', 'color'] as const
export type TrayIconStyle = (typeof TRAY_ICON_STYLES)[number]

/** Default custom tint color (Kettu fox orange). */
export const DEFAULT_TRAY_ICON_COLOR = '#FA5615'

/** Curated custom tint presets shown in Settings > Appearance. */
export const TRAY_ICON_SWATCHES = [
  { id: 'fox', hex: '#FA5615' },
  { id: 'blue', hex: '#3C85E9' },
  { id: 'mint', hex: '#10B981' },
  { id: 'violet', hex: '#7C3AED' },
  { id: 'amber', hex: '#F59E0B' },
  { id: 'rose', hex: '#E11D48' },
] as const

export type TrayIconSwatchId = (typeof TRAY_ICON_SWATCHES)[number]['id']

/** Luminance mask levels for the monochrome/tinted tray fish, its eye cut out. */
export const TRAY_MONO_LAYERS: ReadonlyArray<readonly [string, string]> = [
  [TRAY_FISH_PATHS.body, 'rgb(255,255,255)'],
  [TRAY_FISH_PATHS.splash, 'rgb(255,255,255)'],
  [TRAY_FISH_PATHS.eye, 'rgb(0,0,0)'],
]

/** The tray fish in the logo's colors. */
export const TRAY_BRAND_LAYERS: ReadonlyArray<readonly [string, string]> = [
  [TRAY_FISH_PATHS.body, '#007AFF'],
  [TRAY_FISH_PATHS.eye, '#FFFFFF'],
  [TRAY_FISH_PATHS.splash, '#003CFC'],
]

/** App icon tile luminance hints used to add a subtle 0.5 px adaptive outline on matching bars. */
export const DARK_TILE_APP_ICONS: ReadonlySet<AppIcon> = new Set<AppIcon>([
  'ink',
  'ink-sheets',
  'origami-ink',
  'origami-night',
  'origami-indigo',
])

export const LIGHT_TILE_APP_ICONS: ReadonlySet<AppIcon> = new Set<AppIcon>([
  'paper',
  'paper-sheets',
  'origami-warm',
  'origami-paper',
])

/** Preview bar background luminance samples (matching the CSS preview tokens in tokens.css). */
export const TRAY_PREVIEW_BAR_HEX = {
  'win-navy': '#0C3272',
  'win-light': '#EEF3F9',
  'win-dark': '#1E1F22',
  'win-mica': '#26465C',
  'mac-light': '#E9EDF2',
  'mac-dark': '#22242A',
  'mac-color': '#184B5C',
  'mac-notch': '#080809',
  'lin-gnome': '#141416',
  'lin-kde': '#EFF0F1',
} as const

export type TrayPreviewSceneId = keyof typeof TRAY_PREVIEW_BAR_HEX

export const TRAY_MONOCHROME_HEX = {
  white: '#FFFFFF',
  black: '#000000',
  brandPeakLight: '#FFF0E2',
} as const

export function isTrayIconStyle(value: unknown): value is TrayIconStyle {
  return (TRAY_ICON_STYLES as readonly unknown[]).includes(value)
}

/** Accepts any known tray icon style; returns null otherwise. */
export function normalizeTrayIconStyle(value: unknown): TrayIconStyle | null {
  return isTrayIconStyle(value) ? value : null
}

/** Platform default tray style: brand fox on Windows, monochrome auto on macOS and Linux. */
export function defaultTrayIconStyle(platform: string): TrayIconStyle {
  return platform === 'win32' ? 'brand' : 'auto'
}

/** Resolves a stored tray icon style (or null for platform default) to an effective style. */
export function resolveTrayIconStyle(
  value: TrayIconStyle | null | undefined,
  platform: string,
): TrayIconStyle {
  return value && isTrayIconStyle(value) ? value : defaultTrayIconStyle(platform)
}

/** Normalizes a `#RGB` or `#RRGGBB` string to uppercase `#RRGGBB`, or returns null if invalid. */
export function normalizeTrayIconColor(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
    const [, r, g, b] = trimmed
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase()
  }
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) {
    return trimmed.toUpperCase()
  }
  return null
}

/**
 * Parses a complete 6-digit hex color (with or without `#`) for live preview while typing.
 * Never expands 3-digit shorthand so users can type a 6-digit color character by character.
 */
export function parseLiveHexColor(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  const digits = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed
  if (/^[0-9a-f]{6}$/i.test(digits)) {
    return `#${digits.toUpperCase()}`
  }
  return null
}

/**
 * Normalizes a hex color on commit (Enter or blur): adds a missing `#`, expands 3-digit
 * shorthand, and uppercases to `#RRGGBB`, or returns null when invalid.
 */
export function commitHexColorInput(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  const digits = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed
  if (/^[0-9a-f]{3}$/i.test(digits)) {
    const [r, g, b] = digits
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase()
  }
  if (/^[0-9a-f]{6}$/i.test(digits)) {
    return `#${digits.toUpperCase()}`
  }
  return null
}

export function isTrayIconColor(value: unknown): value is string {
  return normalizeTrayIconColor(value) !== null
}

/** Parses `#RRGGBB` into `[r, g, b]` bytes (0–255). */
export function hexToRgb(hex: string): [number, number, number] {
  const normalized = normalizeTrayIconColor(hex) ?? DEFAULT_TRAY_ICON_COLOR
  return [
    Number.parseInt(normalized.slice(1, 3), 16),
    Number.parseInt(normalized.slice(3, 5), 16),
    Number.parseInt(normalized.slice(5, 7), 16),
  ]
}

/** WCAG 2.1 relative luminance for 8-bit sRGB channels. */
export function relativeLuminance(r: number, g: number, b: number): number {
  const channel = (v: number): number => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

/** WCAG 2.1 contrast ratio between two `#RRGGBB` colors (1.0 – 21.0). */
export function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(...hexToRgb(fgHex))
  const l2 = relativeLuminance(...hexToRgb(bgHex))
  const hi = Math.max(l1, l2)
  const lo = Math.min(l1, l2)
  return (hi + 0.05) / (lo + 0.05)
}

/**
 * Evaluates contrast of a tray icon style against a preview bar background. Non-text UI graphics
 * use WCAG 1.4.11's 3.0:1 threshold.
 */
export function evaluateTrayContrast(
  style: TrayIconStyle,
  color: string,
  bgHex: string,
  bgDark: boolean,
): { ratio: number; low: boolean } {
  if (style === 'brand') {
    const ratio = Math.max(
      contrastRatio(DEFAULT_TRAY_ICON_COLOR, bgHex),
      contrastRatio(TRAY_MONOCHROME_HEX.brandPeakLight, bgHex),
    )
    return { ratio, low: false }
  }
  if (style === 'app-icon') {
    return { ratio: 6.2, low: false }
  }
  const fg: string =
    style === 'auto'
      ? bgDark
        ? TRAY_MONOCHROME_HEX.white
        : TRAY_MONOCHROME_HEX.black
      : style === 'white'
        ? TRAY_MONOCHROME_HEX.white
        : style === 'black'
          ? TRAY_MONOCHROME_HEX.black
          : (normalizeTrayIconColor(color) ?? DEFAULT_TRAY_ICON_COLOR)
  const ratio = contrastRatio(fg, bgHex)
  return { ratio, low: ratio < 3.0 }
}
