import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { BotRequest, BotView } from '@shared/bots'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { BotWorkRecord } from '@renderer/features/bots/bot-work-record'
import { applyLanguage } from '@renderer/lib/i18n'
import { useBotsStore } from '@renderer/stores/bots'
import { mountGuard, seedStores, settle } from './fixtures'

const BOT_ID = 'release-bot'
const NOW = 1_770_000_000_000

const DELIVERED_REQUEST: BotRequest = {
  id: 'req-done-1',
  botId: BOT_ID,
  title: 'Review login changes',
  prompt: 'Check login timeout',
  source: { kind: 'main' },
  targetHostId: null,
  targetHostName: 'This computer',
  targetPlatform: 'linux',
  projectPath: '/Users/me/code/app',
  projectName: 'app',
  agentId: 'codex',
  model: null,
  scope: { level: 'read', web: false },
  worktree: false,
  branch: null,
  sessionId: null,
  status: 'delivered',
  summary: null,
  error: null,
  dedupKey: null,
  createdAt: NOW - 120_000,
  updatedAt: NOW - 60_000,
  startedAt: NOW - 110_000,
  endedAt: NOW - 60_000,
  archivedAt: null,
}

afterEach(async () => {
  cleanup()
  await applyLanguage('en')
})

describe('BotWorkRecord toolbar layout', () => {
  it('keeps filter triggers and the batch-select button non-shrinking', async () => {
    seedStores()
    await applyLanguage('zh-CN')
    const bot = useBotsStore.getState().byId[BOT_ID] as BotView
    useBotsStore.setState((s) => ({
      requestsById: { ...s.requestsById, [DELIVERED_REQUEST.id]: DELIVERED_REQUEST },
    }))
    const guard = mountGuard()
    try {
      const { container } = render(
        <TooltipProvider>
          <BotWorkRecord bot={bot} homeName="本机" offline={false} />
        </TooltipProvider>,
        guard.rootOptions,
      )
      await settle()
      expect(container.querySelector('.kbr-toolbar')).toBeTruthy()
      const selectBtn = screen.getByRole('button', { name: '批量选择' })
      expect(selectBtn.className).toContain('shrink-0')
      const triggers = container.querySelectorAll('.kbr-toolbar .k-select')
      expect(triggers.length).toBe(2)
      for (const trigger of triggers) {
        expect(trigger.className).toContain('shrink-0')
      }
      const doneTag = container.querySelector('.kbr-result-done')
      expect(doneTag).toBeTruthy()
      expect(container.querySelectorAll('.kbr-result-done__dot')).toHaveLength(0)
      guard.expectNoCrash('bot-work-record')
    } finally {
      guard.restore()
    }
  })
})
