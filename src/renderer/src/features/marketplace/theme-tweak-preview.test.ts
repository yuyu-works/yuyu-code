import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyLanguage, currentLocale, i18n } from '@renderer/lib/i18n'
import { ThemeTweakPreview } from './theme-tweak-preview'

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

function renderScreen(initialScreen: 'session' | 'files' | 'settings'): string {
  return renderToStaticMarkup(
    createElement(I18nextProvider, {
      i18n,
      children: createElement(ThemeTweakPreview, {
        themeId: 'kettu',
        effectiveTheme: null,
        editMode: 'dark',
        revision: 0,
        contrastIssues: [],
        otherMode: null,
        otherModeIssueCount: 0,
        darkenFixes: [],
        onDarkenOverlay: () => {},
        initialScreen,
      }),
    }),
  )
}

describe('ThemeTweakPreview localization', () => {
  it('renders localized mock labels across all three preview screens in zh-CN and en', async () => {
    await i18n.changeLanguage('en')
    const enFiles = renderScreen('files')
    const enSettings = renderScreen('settings')
    const enSession = renderScreen('session')

    expect(enFiles).toContain('// Live syntax tokens')
    expect(enSettings).toContain('>Reset<')
    expect(enSession).toContain('>Done<')
    expect(enSession).toContain('>Stopped<')
    expect(enSession).toContain('>Failed<')

    await i18n.changeLanguage('zh-CN')
    const zhFiles = renderScreen('files')
    const zhSettings = renderScreen('settings')
    const zhSession = renderScreen('session')

    expect(zhFiles).toContain('// 实时语法高亮')
    expect(zhFiles).not.toContain('// Live syntax tokens')
    expect(zhSettings).toContain('>重置<')
    expect(zhSettings).not.toContain('>Reset<')
    expect(zhSession).toContain('>已完成<')
    expect(zhSession).toContain('>已停止<')
    expect(zhSession).toContain('>失败<')
    expect(zhSession).not.toContain('>Done<')
    expect(zhSession).not.toContain('>Stopped<')
    expect(zhSession).not.toContain('>Failed<')

    for (const html of [enFiles, enSettings, enSession, zhFiles, zhSettings, zhSession]) {
      expect(html).not.toMatch(/{{[^{}]+}}/)
    }
  })

  it('stays consistent with applyLanguage switching', () => {
    applyLanguage('zh-CN')
    expect(renderScreen('settings')).toContain('>重置<')
  })
})
