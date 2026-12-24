import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import type { SessionSnapshot } from '@shared/thread'
import { IDLE_MS, PagePrefetch, READ_LIMIT_MS, RETRY_MS, likelySessions } from './page-prefetch'

const HOST = 'a'.repeat(32)
const OTHER_HOST = 'b'.repeat(32)

const listed = (id: string, more: Partial<SessionSummary> = {}): SessionSummary =>
  ({
    id,
    agentId: 'claude-code',
    projectPath: '/project',
    status: 'ready',
    attention: 'none',
    permissionCount: 0,
    createdAt: 1,
    updatedAt: 1,
    parentId: null,
    origin: 'user',
    archivedAt: null,
    ...more,
  }) as SessionSummary

const snapshot = (sessionId: string, updatedAt: number): SessionSnapshot =>
  ({
    session: { id: sessionId, updatedAt },
    entries: [],
    seq: 1,
    older: null,
    plan: null,
  }) as unknown as SessionSnapshot

interface SavedPage {
  sessionId: string
  updatedAt: number
  running: boolean
  waiting: boolean
}

interface Read {
  id: string
  cancelled: boolean
  answer(): void
  fail(error: unknown): void
}

function reader(
  initial: SessionSummary[],
  options: { autoAnswer?: boolean; saved?: Map<string, SavedPage> } = {},
) {
  let sessions = initial
  const otherSessions = new Map<string, SessionSummary[]>()
  const saved = options.saved ?? new Map<string, SavedPage>()
  const reads: Read[] = []
  const prefetch = new PagePrefetch({
    sessions: (hostId) => (hostId === HOST ? sessions : (otherSessions.get(hostId) ?? [])),
    botMains: (hostId) =>
      new Set(
        (hostId === HOST ? sessions : (otherSessions.get(hostId) ?? []))
          .filter(({ origin }) => origin === 'bot_main')
          .map(({ id }) => id),
      ),
    kept: async () => [...saved.values()],
    followed: () => false,
    read: (hostId, id) => {
      let resolve!: (page: SessionSnapshot) => void
      let reject!: (error: unknown) => void
      const answer = new Promise<SessionSnapshot>((done, fail) => {
        resolve = done
        reject = fail
      })
      const read: Read = {
        id,
        cancelled: false,
        answer: () =>
          resolve(
            snapshot(
              id,
              (hostId === HOST ? sessions : (otherSessions.get(hostId) ?? [])).find(
                (summary) => summary.id === id,
              )?.updatedAt ?? 1,
            ),
          ),
        fail: reject,
      }
      reads.push(read)
      if (options.autoAnswer) read.answer()
      return {
        answer,
        cancel: () => {
          read.cancelled = true
          reject(new Error('cancelled'))
        },
      }
    },
    save: async (_hostId, page, state?: { running: boolean; waiting: boolean }) => {
      saved.set(page.session.id, {
        sessionId: page.session.id,
        updatedAt: page.session.updatedAt,
        running: state?.running ?? false,
        waiting: state?.waiting ?? false,
      })
      return true
    },
    now: Date.now,
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (timer) => clearTimeout(timer as never),
  })
  return {
    prefetch,
    reads,
    saved,
    addHost(hostId: string, next: SessionSummary[]) {
      otherSessions.set(hostId, next)
    },
    list(next: SessionSummary[]) {
      sessions = next
      prefetch.changed()
    },
  }
}

const settle = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('PagePrefetch', () => {
  it('rests only a slow host for ten minutes, unless the network changes', async () => {
    const t = reader([listed('slow', { updatedAt: 2 })])
    t.addHost(OTHER_HOST, [listed('other-host-session')])
    t.prefetch.opened(HOST)
    t.prefetch.opened(OTHER_HOST)
    await settle(IDLE_MS)
    expect(t.reads.map(({ id }) => id)).toEqual(['slow'])

    await settle(READ_LIMIT_MS)
    await settle(IDLE_MS)
    expect(t.reads.map(({ id }) => id)).toEqual(['slow', 'other-host-session'])
    await settle(READ_LIMIT_MS)
    await settle(IDLE_MS)
    await settle(RETRY_MS - READ_LIMIT_MS - 2 * IDLE_MS - 1)
    expect(t.reads).toHaveLength(2)

    t.prefetch.networkChanged()
    await settle(IDLE_MS)
    expect(t.reads.map(({ id }) => id)).toEqual(['slow', 'other-host-session', 'slow'])
    t.prefetch.closed(HOST)
    await settle(IDLE_MS)
    expect(t.reads.map(({ id }) => id)).toEqual([
      'slow',
      'other-host-session',
      'slow',
      'other-host-session',
    ])
  })

  it('puts a read that took too long behind the other sessions after reconnecting', async () => {
    const t = reader([listed('slow', { updatedAt: 2 }), listed('next')])
    t.addHost(OTHER_HOST, [listed('other-host-session')])
    t.prefetch.opened(HOST)
    t.prefetch.opened(OTHER_HOST)
    await settle(IDLE_MS)
    await settle(READ_LIMIT_MS)
    await settle(IDLE_MS)
    await settle(READ_LIMIT_MS)
    await settle(IDLE_MS)

    t.prefetch.closed(HOST)
    t.prefetch.opened(HOST)
    await settle(IDLE_MS)
    expect(t.reads.map(({ id }) => id)).toEqual(['slow', 'other-host-session', 'next'])
    t.reads[2]!.answer()
    await settle()
    expect(t.reads.map(({ id }) => id)).toEqual(['slow', 'other-host-session', 'next', 'slow'])
    t.reads[3]!.answer()
    await settle()
    await settle(RETRY_MS - 20_000)
    expect(t.reads.map(({ id }) => id)).toEqual(['slow', 'other-host-session', 'next', 'slow'])
  })

  it('prioritizes only the latest main conversation of each Bot', () => {
    const sessions = [
      listed('a-old', { origin: 'bot_main', bot: { botId: 'a', role: 'main' }, updatedAt: 1 }),
      listed('a-new', { origin: 'bot_main', bot: { botId: 'a', role: 'main' }, updatedAt: 5 }),
      listed('b-old', { origin: 'bot_main', bot: { botId: 'b', role: 'main' }, updatedAt: 2 }),
      listed('b-new', { origin: 'bot_main', bot: { botId: 'b', role: 'main' }, updatedAt: 6 }),
      ...Array.from({ length: 30 }, (_, index) =>
        listed(`other-${index}`, { updatedAt: 100 - index }),
      ),
    ]

    const likely = likelySessions(sessions, new Set(['a-old', 'a-new', 'b-old', 'b-new']))
    const ids = likely.map(({ id }) => id)
    expect(ids).toContain('a-new')
    expect(ids).toContain('b-new')
    expect(ids).not.toContain('a-old')
    expect(ids).not.toContain('b-old')
  })

  it('rereads when a session changes between running and waiting, including after restart', async () => {
    const saved = new Map<string, SavedPage>()
    const first = reader([listed('chat', { status: 'running' })], { autoAnswer: true, saved })
    first.prefetch.opened(HOST)
    await settle(IDLE_MS)
    await settle()
    expect(first.saved.get('chat')).toMatchObject({ running: true, waiting: false })

    first.prefetch.closed(HOST)
    const second = reader([listed('chat', { status: 'awaiting_permission', permissionCount: 1 })], {
      autoAnswer: true,
      saved,
    })
    second.prefetch.opened(HOST)
    await settle(IDLE_MS)
    await settle()
    expect(second.reads).toHaveLength(1)

    second.list([listed('chat', { status: 'running' })])
    await settle(IDLE_MS)
    await settle()
    expect(second.reads).toHaveLength(2)

    second.list([listed('chat', { status: 'awaiting_permission', permissionCount: 1 })])
    await settle(IDLE_MS)
    await settle()
    expect(second.reads).toHaveLength(3)
  })

  it('does not retry a refused snapshot until the session changes or reconnects', async () => {
    const t = reader([listed('chat')])
    t.prefetch.opened(HOST)
    await settle(IDLE_MS)
    t.reads[0]!.fail(new Error('refused'))
    await settle()

    await settle(RETRY_MS + IDLE_MS)
    expect(t.reads).toHaveLength(1)

    t.list([listed('chat', { updatedAt: 2 })])
    await settle(IDLE_MS)
    expect(t.reads).toHaveLength(2)
    t.reads[1]!.fail(new Error('refused again'))
    await settle()

    t.prefetch.closed(HOST)
    t.prefetch.opened(HOST)
    await settle(IDLE_MS)
    expect(t.reads).toHaveLength(3)
  })
})
