import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import UsagePage from '@renderer/features/usage/usage-page'
import { applyLanguage } from '@renderer/lib/i18n'
import { setUsageView } from '@renderer/stores/usage'
import { mountGuard, seedStores, settle } from './fixtures'

afterEach(() => cleanup())

it.each(['en', 'zh-CN'] as const)(
  'switches usage tabs from the title in %s',
  async (locale) => {
    seedStores()
    applyLanguage(locale)
    setUsageView('usage')
    const guard = mountGuard()
    try {
      const { container } = render(<UsagePage />, guard.rootOptions)
      const [stats, quota] = container.querySelectorAll<HTMLButtonElement>('[role="tab"]')
      stats!.focus()
      for (const target of [quota!, stats!]) {
        fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })
        await settle()
        expect(document.activeElement).toBe(target)
        expect(target.getAttribute('aria-selected')).toBe('true')
      }
      guard.expectNoCrash('Usage')
    } finally {
      guard.restore()
    }
  },
)
