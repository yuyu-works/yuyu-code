// Render smoke test for the question card (stepped and all-at-once), permission option
// question card, answered summary, and `ui ask` reply card in both languages.

import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PendingQuestion, ToolEntry } from '@shared/thread'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { AnsweredAsk, OptionQuestionCard } from '@renderer/features/session/entries/question-card'
import { AskCard } from '@renderer/features/session/entries/question-round'
import ReplyCardView from '@renderer/features/session/reply-cards/reply-card'
import { applyLanguage } from '@renderer/lib/i18n'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { CARD_SAMPLES } from '../../../../tools/fake-agent/card-samples'
import { mountGuard, seedStores, settle } from './fixtures'

let guard: ReturnType<typeof mountGuard>

const QUESTIONS: PendingQuestion[] = [
  {
    header: 'Storage',
    question: 'Where should sync data live?\nALTER TABLE habits ADD COLUMN synced_at int;',
    multiSelect: false,
    options: [
      { label: 'Own server (Recommended)', description: 'Reuse existing PostgreSQL' },
      { label: 'Managed service', description: 'Zero maintenance' },
    ],
    allowsText: true,
    secret: false,
  },
  {
    header: 'Platforms',
    question: 'Which platforms first?',
    multiSelect: true,
    options: [{ label: 'iOS' }, { label: 'Android' }, { label: 'Web' }],
    allowsText: true,
    secret: false,
  },
  {
    header: 'Secret',
    question: 'API key?',
    multiSelect: false,
    options: [],
    allowsText: true,
    secret: true,
  },
]

function questionEntry(questions: PendingQuestion[], questionsTogether?: true): ToolEntry {
  return {
    kind: 'tool',
    id: `ask-${questions.length}-${questionsTogether ? 't' : 's'}`,
    title: 'Ask user',
    toolKind: 'other',
    status: 'pending',
    locations: [],
    content: [],
    permission: {
      requestId: `req-${questions.length}-${questionsTogether ? 't' : 's'}`,
      options: [],
      questions,
      ...(questionsTogether ? { questionsTogether: true as const } : {}),
    },
    permissionResult: null,
  }
}

const OPTION_ENTRY: ToolEntry = {
  kind: 'tool',
  id: 'opt-1',
  title: 'Ask option',
  toolKind: 'other',
  status: 'pending',
  locations: [],
  content: [],
  question: 'Ship 1.4.0 now?',
  permission: {
    requestId: 'req-opt-1',
    options: [
      { id: 'now', name: 'Ship now (Recommended)', kind: 'allow_once' },
      { id: 'later', name: 'Wait until morning', kind: 'allow_once' },
      { id: 'other', name: 'Something else', kind: 'reject_once' },
    ],
  },
  permissionResult: null,
}

const ASK_SOURCE = CARD_SAMPLES.ask!.match(/```ui ask\n([\s\S]*?)\n```/)![1]!

function setGuidedQuestions(guidedQuestions: boolean) {
  act(() => {
    useSettingsStore.setState((s) => ({
      settings: {
        ...s.settings,
        thread: { ...s.settings.thread, guidedQuestions },
      },
    }))
  })
}

beforeEach(async () => {
  seedStores()
  await settle()
  guard = mountGuard()
})

afterEach(() => {
  cleanup()
  guard.restore()
})

describe.each(['en', 'zh-CN'] as const)('question cards (%s)', (locale) => {
  beforeEach(() => applyLanguage(locale))

  it('mounts agent AskCard in stepped, review, single, and all-at-once layouts without crashing', async () => {
    setGuidedQuestions(true)
    const { container, rerender } = render(
      <TooltipProvider>
        <AskCard
          ref={null}
          sessionId="s1"
          entry={questionEntry(QUESTIONS, true)}
          agentName="Claude Code"
        />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()
    expect(container.querySelector('.ui-xcc.ks-question')).not.toBeNull()
    const tabs = container.querySelectorAll('.ui-xcc__switch button')
    expect(tabs).toHaveLength(QUESTIONS.length + 1)
    fireEvent.click(tabs[QUESTIONS.length]!)
    await settle()
    expect(container.querySelectorAll('.ks-question-review__row')).toHaveLength(QUESTIONS.length)

    // Switch layout to all-at-once in place.
    setGuidedQuestions(false)
    await settle()
    expect(container.querySelector('.ks-question-round')).not.toBeNull()
    expect(container.querySelectorAll('.ks-question-round__item')).toHaveLength(3)

    // Single question shows no progress segments even when layout is all.
    rerender(
      <TooltipProvider>
        <AskCard
          ref={null}
          sessionId="s1"
          entry={questionEntry([QUESTIONS[0]!])}
          agentName="Claude Code"
        />
      </TooltipProvider>,
    )
    await settle()
    expect(container.querySelector('.ui-xcc__switch')).toBeNull()

    guard.expectNoCrash(`AskCard (${locale})`)
  })

  it('mounts OptionQuestionCard, AnsweredAsk, and reply-card Ask in both layouts without crashing', async () => {
    setGuidedQuestions(true)
    const { container } = render(
      <TooltipProvider>
        <OptionQuestionCard
          ref={null}
          sessionId="s1"
          entry={OPTION_ENTRY}
          agentName="Claude Code"
        />
        <AnsweredAsk
          device="iPhone"
          questions={[
            { question: QUESTIONS[0]!.question, answered: true, answer: 'Own server' },
            { question: QUESTIONS[1]!.question, answered: false },
            { question: QUESTIONS[2]!.question, answered: true },
          ]}
        />
        <ReplyCardView name="ask" source={ASK_SOURCE} done sessionId="s1" />
        <ReplyCardView name="ask" source={ASK_SOURCE} done sessionId={null} />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()
    expect(container.querySelector('.ks-answered')).not.toBeNull()

    const optRow = container.querySelector<HTMLButtonElement>('.ui-xcc__row')
    expect(optRow).not.toBeNull()
    fireEvent.click(optRow!)
    await settle()

    setGuidedQuestions(false)
    await settle()
    const cards = container.querySelectorAll('.rc-questions')
    expect(cards).toHaveLength(2)
    for (const card of cards) expect(card.querySelectorAll('fieldset')).toHaveLength(3)
    expect(cards[0]!.querySelectorAll('fieldset:disabled')).toHaveLength(0)
    expect(cards[1]!.querySelectorAll('fieldset:disabled')).toHaveLength(3)

    guard.expectNoCrash(`OptionQuestionCard + AnsweredAsk + ui ask (${locale})`)
  })
})
