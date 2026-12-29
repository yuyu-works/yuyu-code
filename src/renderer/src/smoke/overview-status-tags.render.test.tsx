import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { BotView } from '@shared/bots'
import { QueueMessageRow } from '@renderer/features/overview/queue-rows'
import { PanoramaBots } from '@renderer/features/overview/panorama-bots'
import { applyLanguage } from '@renderer/lib/i18n'
import { useBotsStore } from '@renderer/stores/bots'
import { mountGuard, seedStores, settle } from './fixtures'

afterEach(async () => {
  cleanup()
  await applyLanguage('en')
})

describe('Overview status tags', () => {
  it('uses the unread tone for Your turn until the same hand-off is read', async () => {
    seedStores()
    await applyLanguage('en')
    const now = Date.now()
    const row = (unread: boolean) => (
      <QueueMessageRow
        rowKey="handoff"
        msg={{
          id: 'handoff',
          sessionId: 'running',
          kind: 'hand_off',
          renderKind: 'question',
          title: 'Review the proposal',
          taskTitle: 'Proposal',
          createdAt: now,
          updatedAt: now,
          unread,
          status: 'open',
        }}
        msgHostId={null}
        selected
        sending={false}
        tagLabel="Your turn"
        tagTone="info"
        remoteHost={null}
        now={now}
        onSelect={() => {}}
      />
    )
    const view = render(row(true))
    const tag = () => screen.getByText('Your turn').closest('.k-ov-q-row__kind')
    expect(tag()?.getAttribute('data-tone')).toBe('primary')
    view.rerender(row(false))
    expect(tag()?.getAttribute('data-tone')).toBe('ok')
  })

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
