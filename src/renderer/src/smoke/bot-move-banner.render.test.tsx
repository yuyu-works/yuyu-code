import { cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { BotStateBanner } from '@renderer/features/bots/bot-state-banner'
import { applyLanguage } from '@renderer/lib/i18n'
import { useBotsStore } from '@renderer/stores/bots'
import { seedStores, settle } from './fixtures'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  document.documentElement.removeAttribute('data-theme')
})

for (const language of ['en', 'zh-CN'] as const) {
  it.each(['light', 'dark'])(
    `shows pause and move decisions in ${language} (%s)`,
    async (theme) => {
      document.documentElement.dataset.theme = theme
      await applyLanguage(language)
      seedStores()
      const local = { ...useBotsStore.getState().byId['release-bot']!, paused: true }
      const bot = {
        ...local,
        pendingMove: { moveId: 'move', hostId: 'other', hostName: 'Laptop', at: 1 },
      }
      const keep = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false)
      const retry = vi.fn().mockResolvedValue(undefined)
      useBotsStore.setState({ byId: { [bot.id]: bot }, keepHere: keep, moveHome: retry })
      const view = render(<BotStateBanner bot={local} home={null} hostName="Desktop" />)
      const zh = language === 'zh-CN'
      const resume = zh ? '恢复' : 'Resume'
      expect(view.getByRole('button', { name: resume })).toBeTruthy()
      view.rerender(<BotStateBanner bot={bot} home={null} hostName="Desktop" />)
      const again = await view.findByRole('button', { name: zh ? '再试一次' : 'Try again' })
      expect(view.queryByRole('button', { name: resume })).toBeNull()
      expect(view.getByRole('status').textContent).toContain('Laptop')
      fireEvent.click(again)
      await settle()
      expect(retry).toHaveBeenCalledWith(bot.id, 'other')
      const stay = zh ? '留在这台' : 'Keep here'
      fireEvent.click(view.getByRole('button', { name: stay }))
      await settle()
      expect(view.getByRole('alertdialog').textContent).toContain('Laptop')
      expect(keep).toHaveBeenCalledWith(bot.id, 'move', false)
      fireEvent.click(within(view.getByRole('alertdialog')).getByRole('button', { name: stay }))
      await settle()
      expect(keep).toHaveBeenLastCalledWith(bot.id, 'move', true)

      const damaged = { ...local, damagedMove: 'damaged' }
      useBotsStore.setState({ byId: { [bot.id]: damaged } })
      view.rerender(<BotStateBanner bot={damaged} home={null} hostName="Desktop" />)
      expect(view.getByRole('status').textContent).toContain(
        zh ? '另一台电脑可能已经收到' : 'The other computer may already have received',
      )
      expect(view.queryByRole('button', { name: resume })).toBeNull()
      fireEvent.click(view.getByRole('button', { name: zh ? '留在本机' : 'Keep here' }))
      await settle()
      expect(keep).toHaveBeenLastCalledWith(bot.id, 'damaged', true)
    },
  )
}
