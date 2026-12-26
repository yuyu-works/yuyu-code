import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { BotView } from '@shared/bots'
import { PanoramaBots } from '@renderer/features/overview/panorama-bots'
import { applyLanguage } from '@renderer/lib/i18n'
import { useBotsStore } from '@renderer/stores/bots'
import { mountGuard, seedStores, settle } from './fixtures'

afterEach(async () => {
  cleanup()
  await applyLanguage('en')
})

describe('Overview status tags', () => {
  it('renders Bot panorama status as a tinted text tag without a colored dot', async () => {
    seedStores()
    await applyLanguage('zh-CN')
    const bots = Object.values(useBotsStore.getState().byId) as BotView[]
    const guard = mountGuard()
    try {
      const { container } = render(<PanoramaBots bots={bots} />, guard.rootOptions)
      await settle()
      const tag = container.querySelector('.k-ov-bot-card__status')
      expect(tag).toBeTruthy()
      expect(tag?.getAttribute('data-tone')).toBeTruthy()
      expect(container.querySelectorAll('.k-ov-bot-card__status .k-ov-dot')).toHaveLength(0)
      expect(screen.getByText('空闲')).toBeTruthy()
      guard.expectNoCrash('overview-status-tags')
    } finally {
      guard.restore()
    }
  })
})
