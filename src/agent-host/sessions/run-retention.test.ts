import { describe, expect, it } from 'vitest'
import type { BotDelivery } from '@shared/bot-delivery'
import type { FromSession, ThreadEntry } from '@shared/thread'
import type { SessionRecord } from '../storage'
import {
  hasMoreToCome,
  RunRetention,
  someoneWrote,
  type RunRetentionHost,
  type RunSessionHold,
} from './run-retention'

type UserMessage = Extract<ThreadEntry, { kind: 'user' }>

const STARTED = 1_750_000_000_000
const RUN = { origin: 'routine', createdAt: STARTED } as const
const BELOW = { origin: 'bot_work', createdAt: STARTED } as const

const userMessage = (fields: Partial<UserMessage> = {}): UserMessage => ({
  kind: 'user',
  id: 'u-1',
  content: [{ type: 'text', text: 'And the old ones?' }],
  at: STARTED + 60_000,
  ...fields,
})
const fromSession = (fields: Partial<FromSession> = {}): Partial<UserMessage> => ({
  from: { sessionId: 's-other', title: 'Review', ...fields },
})
const byYuyu = (event?: FromSession['event']): Partial<UserMessage> => ({
  kettu: true,
  ...(event ? fromSession({ event }) : {}),
})

const RUN_PROMPT = userMessage({ at: STARTED })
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
    expect(someoneWrote(RUN, [RUN_PROMPT, REPLY, userMessage(fields)])).toBe(true)
    expect(someoneWrote(BELOW, [userMessage(fromSession()), REPLY, userMessage(fields)])).toBe(true)
  })

  it.each<[string, Partial<UserMessage>]>([
    ["another session's agent", fromSession()],
    ['a Bot', fromSession({ bot: { id: 'bot-1', name: 'Issues', level: 'write' } })],
    ['Kettu, to remind the agent', byYuyu()],
    ['Kettu, to go on after a cut', byYuyu({ kind: 'resumed', reason: 'cut' })],
  ])('says no to a message of %s', (_, fields) => {
    expect(someoneWrote(RUN, [RUN_PROMPT, REPLY, userMessage(fields)])).toBe(false)
    expect(someoneWrote(BELOW, [userMessage(fields), REPLY])).toBe(false)
  })

  it("says no to the run's own prompt, and yes when the thread opens otherwise", () => {
    expect(someoneWrote(RUN, [RUN_PROMPT, REPLY])).toBe(false)
    // Sent again in other words, given back by the agent, or not there to read.
    expect(someoneWrote(RUN, [userMessage(), REPLY])).toBe(true)
    expect(someoneWrote(RUN, [userMessage({ at: undefined }), REPLY])).toBe(true)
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

type UserEntry = Extract<ThreadEntry, { kind: 'user' }>

const NOW = 1_750_000_000_000

function record(id: string, overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id,
    agentId: 'claude-code',
    acpSessionId: `acp-${id}`,
    projectPath: '/repo',
    title: id,
    createdAt: NOW,
    updatedAt: NOW,
    lastViewedAt: NOW,
    parentId: null,
    origin: 'routine',
    description: null,
    branch: null,
    hasMessages: true,
    ...overrides,
  }
}

const message = (id: string, extra: Partial<UserEntry> = {}): ThreadEntry => ({
  kind: 'user',
  id,
  content: [{ type: 'text', text: id }],
  ...extra,
})

const PROMPT = message('the prompt of the routine')

/** The user messages of each session, oldest first; null cannot be read. */
type Messages = Record<string, ThreadEntry[] | null>

function retention(
  records: SessionRecord[],
  messages: Messages = {},
  overrides: Partial<RunRetentionHost> = {},
): RunRetention {
  return new RunRetention({
    record: (id) => records.find((item) => item.id === id),
    descendants: (id) => {
      const under = (parent: string): SessionRecord[] =>
        records
          .filter((item) => item.parentId === parent)
          .flatMap((item) => [item, ...under(item.id)])
      return under(id)
    },
    inUse: () => false,
    waitsForUser: () => false,
    userEntries: async ({ id }) => {
      const entries = messages[id] === undefined ? [PROMPT] : messages[id]
      return entries && entries.map((entry, pos) => ({ pos, entry })).reverse()
    },
    workHold: async () => null,
    ...overrides,
  })
}

const held = (
  overrides: Partial<SessionRecord>,
  messages: Messages = {},
  host: Partial<RunRetentionHost> = {},
): Promise<RunSessionHold | null> =>
  retention([record('run', overrides)], messages, host).settledHold('run')

describe('which sessions of old runs stay (#9640)', () => {
  it('lets one go that nobody used since', async () => {
    expect(await held({})).toBeNull()
    expect(await held({ archivedAt: NOW })).toBeNull()
    expect(await held({ acpSessionId: '', hasMessages: undefined }, { run: null })).toBeNull()
  })

  it.each<[string, RunSessionHold, Partial<SessionRecord>]>([
    ['a pinned one', 'pinned', { pinnedAt: NOW }],
    ['one written in since', 'continued', { continued: true }],
    ['one with a draft', 'draft', { draftedOn: ['phone-1'] }],
    ['one waiting for a decision', 'pending', { waitingDecisions: ['d'] }],
    [
      'one with queued messages',
      'pending',
      { queue: [{ id: 'q', at: NOW, content: [{ type: 'text', text: 'next' }] }] },
    ],
  ])('keeps %s', async (_name, hold, overrides) => {
    expect(await held(overrides)).toBe(hold)
    // The same under it, since all of that is deleted with it.
    const family = [record('run'), record('child', { parentId: 'run', ...overrides })]
    expect(await retention(family).settledHold('run')).toBe(hold)
  })

  it('keeps one that runs or waits for the user', async () => {
    expect(await held({}, {}, { inUse: () => true })).toBe('in-use')
    expect(await held({}, {}, { waitsForUser: () => true })).toBe('attention')
  })

  it('keeps one with work in its worktree, or whose worktree cannot be told', async () => {
    expect(await held({}, {}, { workHold: async () => 'worktree' })).toBe('worktree')
  })

  it('keeps one from before 0.1.97 that the user or another session wrote in', async () => {
    const from = { sessionId: 'other', title: 'Other' } as UserEntry['from']
    expect(await held({}, { run: [PROMPT, message('and this?')] })).toBe('continued')
    expect(await held({}, { run: [PROMPT, message('look', { from })] })).toBe('continued')
  })

  it("does not take the run's own messages for somebody's", async () => {
    const own = { sessionId: 'child', title: 'Child' } as UserEntry['from']
    const family = [record('run'), record('child', { parentId: 'run' })]
    const messages = { run: [PROMPT, message('done', { from: own })] }
    expect(await retention(family, messages).settledHold('run')).toBeNull()
    expect(await held({}, { run: [PROMPT, message('go on', { kettu: true } as never)] })).toBeNull()
  })

  it('keeps one whose messages cannot be read', async () => {
    expect(await held({}, { run: null })).toBe('unknown')
  })

  it("keeps one that started a Bot's work", async () => {
    const family = [record('run'), record('work', { parentId: 'run', origin: 'bot_work' })]
    expect(await retention(family).settledHold('run')).toBe('bot')
  })

  it('keeps one pinned while its worktree was looked at', async () => {
    const run = record('run')
    const looked = retention(
      [run],
      {},
      {
        workHold: async () => {
          run.pinnedAt = NOW
          return null
        },
      },
    )
    expect(await looked.settledHold('run')).toBe('pinned')
  })
})
