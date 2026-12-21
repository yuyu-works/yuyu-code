// What every type viewer starts from: the page's config, the language and color mode, and the
// artifact's content, read through the `content` capability where the page has it, else from the
// served file, which shows it but cannot change it.

import '@shared/url-parse-polyfill'
import i18next, { type i18n as I18nInstance } from 'i18next'
import { initReactI18next } from 'react-i18next'
import { RUNTIME_VERSION } from '@shared/artifact-capabilities'
import {
  isArtifactTypeName,
  VIEWER_CONFIG_ID,
  type ViewerConfig,
  type ViewerView,
} from '@shared/artifact-types'
import { CONTENT_CAPABILITY, type ContentNamespace } from '@shared/artifact-runtime/content'
import { i18nOptions, isLocale, type Locale } from '@shared/locale'
import en from '@shared/locales/en/viewers.json'
import zhCN from '@shared/locales/zh-CN/viewers.json'

/** The config the served page holds; the page was served by Kettu, so it is trusted as written. */
export function readConfig(): ViewerConfig | null {
  const element = document.getElementById(VIEWER_CONFIG_ID)
  try {
    const value = JSON.parse(element?.textContent ?? '') as Partial<ViewerConfig>
    if (
      !isArtifactTypeName(value.type) ||
      !Number.isSafeInteger(value.format) ||
      !Number.isSafeInteger(value.version) ||
      typeof value.entry !== 'string' ||
      !isLocale(value.locale)
    ) {
      return null
    }
    return value as ViewerConfig
  } catch {
    return null
  }
}

/** How the page shows, from its address: a card's thumbnail and a print ask for theirs. */
export function readView(): ViewerView {
  const view = new URLSearchParams(location.search).get('view')
  return view === 'thumbnail' || view === 'print' ? view : 'normal'
}

/** Extracts a valid locale from a parent `viewer-locale` drive message, or null. */
export function parseViewerLocale(data: unknown): Locale | null {
  if (!data || typeof data !== 'object') return null
  const message = data as { v?: unknown; kind?: unknown; locale?: unknown }
  if (message.v !== RUNTIME_VERSION || message.kind !== 'viewer-locale') return null
  return isLocale(message.locale) ? message.locale : null
}

/** Applies a locale update to the viewer document and its i18next instance. */
export function applyViewerLocale(locale: Locale, instance: I18nInstance = i18next): void {
  if (typeof document !== 'undefined') document.documentElement.lang = locale
  if (instance.isInitialized && instance.language !== locale) {
    void instance.changeLanguage(locale)
  }
}

/** Subscribes to `viewer-locale` messages from the parent window and returns an unsubscribe handle. */
export function followViewerLocale(instance: I18nInstance = i18next): () => void {
  if (typeof window === 'undefined') return () => {}
  const onMessage = (event: MessageEvent): void => {
    if (event.source !== window.parent || window.parent === window) return
    const locale = parseViewerLocale(event.data)
    if (locale) applyViewerLocale(locale, instance)
  }
  window.addEventListener('message', onMessage)
  return () => window.removeEventListener('message', onMessage)
}

export function startI18n(config: ViewerConfig, instance: I18nInstance = i18next): () => void {
  if (typeof document !== 'undefined') document.documentElement.lang = config.locale
  void instance
    .use(initReactI18next)
    .init(
      i18nOptions(config.locale, { en: { viewers: en }, 'zh-CN': { viewers: zhCN } }, 'viewers'),
    )
  return followViewerLocale(instance)
}

/** The slide a thumbnail of one slide shows, from 1, from its address; null for the first. */
export function readSlide(): number | null {
  const slide = Number(new URLSearchParams(location.search).get('slide'))
  return Number.isSafeInteger(slide) && slide >= 1 ? slide : null
}

/**
 * Follows the color mode, as the theme's own dark variant needs on the root; a thumbnail drawn in
 * one theme names it in its address and keeps it, and a viewer that is `light` unless asked, as a
 * document's copies are, stays light.
 */
export function followColorMode(light = false): void {
  const asked = new URLSearchParams(location.search).get('theme')
  if (asked === 'light' || asked === 'dark' || light) {
    document.documentElement.dataset.theme = asked ?? 'light'
    return
  }
  const dark = matchMedia('(prefers-color-scheme: dark)')
  const apply = () => (document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light')
  apply()
  dark.addEventListener('change', apply)
}

/** The served content file's text. */
export async function readServed(config: ViewerConfig): Promise<string> {
  const response = await fetch(config.entry, { cache: 'no-store' })
  if (!response.ok) throw new Error(`${config.entry} answered ${response.status}`)
  return response.text()
}

interface Runtime {
  use?(name: string): Promise<unknown>
}

/** The `content` namespace, or null where the page has none, as in a published copy. */
export async function contentCapability(): Promise<ContentNamespace | null> {
  const runtime = (window as { kettu?: Runtime }).kettu
  if (typeof runtime?.use !== 'function') return null
  try {
    return ((await runtime.use(CONTENT_CAPABILITY)) as ContentNamespace | null) ?? null
  } catch {
    return null
  }
}

/** Why a write was refused, by the runtime's error code. */
export function writeFailure(error: unknown): { code: string; message: string } {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown }
  return {
    code: typeof code === 'string' ? code : 'failed',
    message: typeof message === 'string' ? message : '',
  }
}

/** Waits for the page's fonts and pictures. */
export async function settled(): Promise<void> {
  await document.fonts.ready
  await Promise.all(
    [...document.images].map((image) =>
      image.complete
        ? null
        : new Promise((resolve) => {
            image.addEventListener('load', resolve, { once: true })
            image.addEventListener('error', resolve, { once: true })
          }),
    ),
  )
}

/** Tells a print that the pages are laid out and their pictures loaded. */
export async function markReady(): Promise<void> {
  await settled()
  document.documentElement.dataset.ready = 'true'
}

/** The section a thumbnail of one document section shows, by its slug, from its address. */
export function readSection(): string | null {
  return new URLSearchParams(location.search).get('section') || null
}

/** The slide or place to come back to after the page loads a new version, where it may keep one. */
export const remembered = {
  get(key: string): string | null {
    try {
      return sessionStorage.getItem(key)
    } catch {
      return null
    }
  },
  set(key: string, value: string): void {
    try {
      sessionStorage.setItem(key, value)
    } catch {
      // A frame on an opaque origin keeps nothing.
    }
  },
}
