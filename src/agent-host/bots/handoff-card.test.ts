import { describe, expect, it } from 'vitest'
import type { Bot } from '@shared/bots'
import { handoffCard } from './handoff-card'

const fromBot = { id: 'bot-from', name: 'Triage', handle: 'triage' } as Bot
const targetBot = { id: 'bot-ops', name: 'Ops', handle: 'ops' } as Bot

describe('handoffCard', () => {
  it('puts a trimmed title at the start of text and reason', () => {
    const card = handoffCard(
      fromBot,
      targetBot,
      {
        title: '  Deploy staging hotfix  ',
        text: 'Apply the latest patch and verify health checks.',
        contextSummary: 'Triggered from webhook alert.',
      },
      'darwin',
    )

    expect(card.handoff?.text).toBe(
      'Deploy staging hotfix\n\nApply the latest patch and verify health checks.\n\nTriggered from webhook alert.',
    )
    expect(card.reason.startsWith('Deploy staging hotfix')).toBe(true)
  })

  it('keeps the whole job when the preview ends just before a surrogate pair', () => {
    const job = 'a'.repeat(496) + '\u{1f41f}b'
    const card = handoffCard(
      fromBot,
      targetBot,
      { title: 'T', text: job, contextSummary: 'cc' },
      'darwin',
    )
    expect(card.reason).toBe('T\n\n' + 'a'.repeat(496))
    expect(card.handoff).toMatchObject({ text: 'T\n\n' + job + '\n\ncc', textLength: 506 })
  })

  it('does not repeat the title when it matches the first line of text', () => {
    const card = handoffCard(
      fromBot,
      targetBot,
      {
        title: '  Restart staging  ',
        text: 'Restart staging\nThen confirm the queue drains.',
      },
      'darwin',
    )

    expect(card.handoff?.text).toBe('Restart staging\nThen confirm the queue drains.')
  })

  it('keeps text as before when title is absent or blank', () => {
    const withoutTitle = handoffCard(
      fromBot,
      targetBot,
      { text: 'Check release notes', contextSummary: '  Context line  ' },
      'darwin',
    )
    const withBlankTitle = handoffCard(
      fromBot,
      targetBot,
      { title: '   ', text: 'Check release notes', contextSummary: '  Context line  ' },
      'darwin',
    )

    expect(withoutTitle.handoff?.text).toBe('Check release notes\n\nContext line')
    expect(withBlankTitle.handoff?.text).toBe('Check release notes\n\nContext line')
  })
})
