import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { applyLanguage } from '@renderer/lib/i18n'
import { SettingsContent } from '@renderer/features/settings/settings-page'
import { openSettings } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

async function openAndSearch(locale: 'en' | 'zh-CN', query: string) {
  applyLanguage(locale)
  seedStores()
  openSettings('general')

  const view = render(
    <div className="ui-as kettu-settings">
      <SettingsContent />
    </div>,
  )
  await settle()

  const searchInput = screen.getByRole('textbox', {
    name: locale === 'en' ? /Search settings/i : /搜索设置/,
  })
  await act(async () => {
    fireEvent.change(searchInput, { target: { value: query } })
  })
  await settle()
  return view
}

afterEach(() => cleanup())

describe.each([
  { locale: 'zh-CN' as const, query: '字号' },
  { locale: 'en' as const, query: 'Font' },
  { locale: 'en' as const, query: 'SSH' },
])('Settings search result layout ($locale / $query)', ({ locale, query }) => {
  it('keeps highlighted search titles out of flex gap while keeping badge rows flex', async () => {
    const { container } = await openAndSearch(locale, query)

    const results = [...container.querySelectorAll<HTMLButtonElement>('button.k-item.k-result')]
    expect(results.length).toBeGreaterThan(0)

    const highlightedTitles = results
      .map((row) => row.querySelector<HTMLElement>('.ui-sg-label b'))
      .filter((b): b is HTMLElement => b !== null && b.querySelector('mark.k-hl') !== null)
    expect(highlightedTitles.length).toBeGreaterThan(0)

    for (const title of highlightedTitles) {
      const style = getComputedStyle(title)
      expect(style.display).not.toBe('flex')
      expect(style.gap).not.toBe('6px')
    }

    // Non-search rows with trailing badges in Preferences and Models keep flex + 6px gap unchanged.
    const probe = document.createElement('div')
    probe.className = 'ui-as kettu-settings'
    probe.innerHTML = `
      <div class="ui-spf">
        <span class="ui-sg-label">
          <b id="pref-badge-title">Find app actions on its own <span class="ui-ss-badge ui-spf-beta">Beta</span></b>
        </span>
      </div>
      <div class="ui-sm-model">
        <span class="ui-sg-label">
          <b id="model-badge-title">Claude <span class="ui-ss-badge">Default</span></b>
        </span>
      </div>
    `
    document.body.append(probe)
    try {
      const prefTitle = probe.querySelector<HTMLElement>('#pref-badge-title')!
      const modelTitle = probe.querySelector<HTMLElement>('#model-badge-title')!
      expect(getComputedStyle(prefTitle).display).toBe('flex')
      expect(getComputedStyle(prefTitle).gap).toBe('6px')
      expect(getComputedStyle(modelTitle).display).toBe('flex')
      expect(getComputedStyle(modelTitle).gap).toBe('6px')
    } finally {
      probe.remove()
    }
  })

  it('wraps the trailing chevron in .k-end so narrow containers keep search rows horizontal', async () => {
    const { container } = await openAndSearch(locale, query)

    const results = [...container.querySelectorAll<HTMLButtonElement>('button.k-item.k-result')]
    expect(results.length).toBeGreaterThan(0)

    for (const row of results) {
      expect(row.matches('.k-item:has(> .k-end > .k-chevron:only-child)')).toBe(true)
    }
  })
})
