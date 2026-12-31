import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import UsagePage from '@renderer/features/usage/usage-page'
import { applyLanguage } from '@renderer/lib/i18n'
import { setUsageView } from '@renderer/stores/usage'
import { mountGuard, seedStores, settle } from './fixtures'

afterEach(() => cleanup())

it.each(['en', 'zh-CN'] as const)('switches the usage summary cards in %s', async (locale) => {
  seedStores()
  applyLanguage(locale)
  setUsageView('usage')
  const guard = mountGuard()
  try {
    const { container } = render(<UsagePage />, guard.rootOptions)
    const [stats, quota] = container.querySelectorAll<HTMLButtonElement>('.k-u-tiles [role="tab"]')
    const panel = container.querySelector('[role="tabpanel"]')!
    expect(stats!.getAttribute('aria-controls')).toBe(panel.id)
    expect(quota!.getAttribute('aria-controls')).toBe(panel.id)
    stats!.focus()
    for (const [target, key] of [
      [quota!, 'ArrowRight'],
      [stats!, 'ArrowLeft'],
    ] as const) {
      fireEvent.keyDown(document.activeElement!, { key })
      await settle()
      expect(document.activeElement).toBe(target)
      expect(panel.getAttribute('aria-labelledby')).toBe(target.id)
      expect(target.getAttribute('aria-selected')).toBe('true')
    }
    guard.expectNoCrash('Usage')
  } finally {
    guard.restore()
  }
})
