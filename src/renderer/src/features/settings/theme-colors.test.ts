import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Theme } from '@shared/themes'
import { applyLanguage, currentLocale, i18n } from '@renderer/lib/i18n'
import { themeFile } from './theme-colors'

vi.mock('@renderer/styles/tokens.css?raw', async () => {
  const { THEME_TOKENS } = await import('@shared/themes')
  const decls = THEME_TOKENS.map((token) => `--${token}: #111111;`).join(' ')
  return {
    default: `:root, [data-theme='light'] { ${decls} } :root, [data-theme] {} [data-theme='dark'] { ${decls} }`,
  }
})

vi.mock('@renderer/lib/platform', () => ({
  isMac: true,
  isWindows: false,
  isWeb: false,
  isHosted: false,
  platform: 'darwin',
  TITLE_ROW: 44,
}))

const initialLocale = currentLocale()

afterEach(() => {
  applyLanguage(initialLocale)
})

describe('themeFile default export name localization', () => {
  it('localizes the built-in fallback theme name for en and zh-CN', async () => {
    await i18n.changeLanguage('en')
    expect((JSON.parse(themeFile(null)) as { name: string }).name).toBe('My Theme')

    await i18n.changeLanguage('zh-CN')
    expect((JSON.parse(themeFile(null)) as { name: string }).name).toBe('我的主题')
  })

  it('preserves an explicit theme name regardless of interface language', async () => {
    const custom: Theme = {
      format: 2,
      name: 'Nord',
      dark: { colors: {} },
    }
    await i18n.changeLanguage('zh-CN')
    expect((JSON.parse(themeFile(custom)) as { name: string }).name).toBe('Nord')
  })
})
