import { describe, expect, it } from 'vitest'
import type { BotDelivery } from '@shared/bot-delivery'
import type { FromSession, ThreadEntry } from '@shared/thread'
import type { SessionRecord } from '../storage'
import { hasMoreToCome, someoneWrote } from './run-retention'

type UserMessage = Extract<ThreadEntry, { kind: 'user' }>

const STARTED = 1_750_000_000_000
const RUN = { origin: 'routine', createdAt: STARTED } as const
const BELOW = { origin: 'bot_work', createdAt: STARTED } as const

const message = (fields: Partial<UserMessage> = {}): UserMessage => ({
  kind: 'user',
  id: 'u-1',
  content: [{ type: 'text', text: 'And the old ones?' }],
  at: STARTED + 60_000,
  ...fields,
})
const from = (fields: Partial<FromSession> = {}): Partial<UserMessage> => ({
  from: { sessionId: 's-other', title: 'Review', ...fields },
})
const byYuyu = (event?: FromSession['event']): Partial<UserMessage> => ({
  kettu: true,
  ...(event ? from({ event }) : {}),
})

const PROMPT = message({ at: STARTED })
const REPLY: ThreadEntry = {
  kind: 'agent',
  id: 'a-1',
  markdown: 'Two are new.',
  attachments: [],
  streaming: false,
}

describe('whether someone wrote in the session of a run, or in one below it', () => {
  it.each<[string, Partial<UserMessage>]>([
    ['typed', {}],
    ['sent from a phone', { device: { id: 'd-1', name: 'Phone' } }],
    ['chose for a plan', { approval: true }],
    [
      'chose on a decision card',
      byYuyu({ kind: 'decision_answer', decisionId: 'd-1', answer: 'pick' }),
    ],
    ['took back on such a card', byYuyu({ kind: 'decision_undo', decisionId: 'd-1' })],
    [
      'answered in Overview',
      byYuyu({ kind: 'inbox_answer', inboxId: 'i-1', inboxKind: 'hand_off' }),
    ],
  ])('says yes to what the user %s', (_, fields) => {
    expect(someoneWrote(RUN, [PROMPT, REPLY, message(fields)])).toBe(true)
    expect(someoneWrote(BELOW, [message(from()), REPLY, message(fields)])).toBe(true)
  })

  it.each<[string, Partial<UserMessage>]>([
    ["another session's agent", from()],
    ['a Bot', from({ bot: { id: 'bot-1', name: 'Issues', level: 'write' } })],
    ['Kettu, to remind the agent', byYuyu()],
    ['Kettu, to go on after a cut', byYuyu({ kind: 'resumed', reason: 'cut' })],
  ])('says no to a message of %s', (_, fields) => {
    expect(someoneWrote(RUN, [PROMPT, REPLY, message(fields)])).toBe(false)
    expect(someoneWrote(BELOW, [message(fields), REPLY])).toBe(false)
  })

  it("says no to the run's own prompt, and yes when the thread opens otherwise", () => {
    expect(someoneWrote(RUN, [PROMPT, REPLY])).toBe(false)
    // Sent again in other words, given back by the agent, or not there to read.
    expect(someoneWrote(RUN, [message(), REPLY])).toBe(true)
    expect(someoneWrote(RUN, [message({ at: undefined }), REPLY])).toBe(true)
    expect(someoneWrote(RUN, [REPLY])).toBe(true)
    expect(someoneWrote(RUN, [])).toBe(true)
  })
})

describe('whether a session that is not at work has more to come', () => {
  const delivery: BotDelivery = {
    summary: 'Fixed the menu',
    checks: [],
    checksMs: null,
    rule: 'Open a pull request',
    steps: [{ kind: 'pr', state: 'running' }],
    base: 'main',
    added: 1,
    removed: 0,
    files: 1,
    reportedAt: STARTED,
  }
  const lastTurn = { reason: 'limit', endedAt: STARTED } as const

  it.each<[string, Partial<SessionRecord>]>([
    ['the user began to write in it', { draftedOn: ['local'] }],
    ['a message waits to be sent', { queue: [{ id: 'q-1', content: [], at: STARTED }] }],
    ['a decision waits for the user', { waitingDecisions: ['d-1'] }],
    ['its turn was cut off', { interrupted: { at: STARTED, reason: 'crash' } }],
    [
      'an edit set messages aside',
      {
        rewound: {
          entryId: 'u-1',
          turns: 1,
          draft: [],
          used: null,
          point: { ref: null, text: '', occurrence: 1 },
        },
      },
    ],
    ['it goes on once a limit resets', { lastTurn: { ...lastTurn, continuesAt: STARTED + 1 } }],
    ['its work is being delivered', { botDelivery: delivery }],
  ])('says yes when %s', (_, fields) => {
    expect(hasMoreToCome(fields as SessionRecord)).toBe(true)
  })

  it('says no when nothing is left', () => {
    const done: Partial<SessionRecord> = {
      queue: [],
      lastTurn: { ...lastTurn, continuesAt: null },
      botDelivery: { ...delivery, steps: [{ kind: 'pr', state: 'done' }], cleanedAt: STARTED },
    }
    expect(hasMoreToCome(done as SessionRecord)).toBe(false)
  })
})
