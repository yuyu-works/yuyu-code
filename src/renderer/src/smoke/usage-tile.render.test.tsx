import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import UsagePage from '@renderer/features/usage/usage-page'
import { addDays, dayOf, usageTileStats, type DayTotal } from '@renderer/features/usage/model'
import { dayText } from '@renderer/features/usage/text'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import { setUsageView, useUsageStore } from '@renderer/stores/usage'
import { NO_USAGE } from '@shared/usage'
import { mountGuard, seedStores, settle } from './fixtures'

afterEach(() => cleanup())

it.each(['en', 'zh-CN'] as const)(
  'calls the tile’s figure today’s only while it is, in %s',
  async (locale) => {
    seedStores()
    applyLanguage(locale)
    setUsageView('usage')
    const today = dayOf(Date.now())
    const guard = mountGuard()
    try {
      const { container } = render(<UsagePage />, guard.rootOptions)
      const label = async (day: number) => {
        const parts = { ...NO_USAGE, input: 84 }
        const used: DayTotal = { day, total: 84, parts, byAgent: {}, agentParts: {} }
        useUsageStore.setState({
          tile: { key: '', scope: 'computer', today: day, ...usageTileStats([used], day) },
        })
        await settle()
        return container.querySelector('.k-u-tile__num em')?.textContent
      }
      expect(await label(today)).toBe(i18n.t('usage:tabs.todayTokens'))
      // Read before midnight, and still shown while the new day's figures are on their way.
      const yesterday = addDays(today, -1)
      expect(await label(yesterday)).toBe(dayText(yesterday))
      guard.expectNoCrash('Usage')
    } finally {
      guard.restore()
    }
  },
)
