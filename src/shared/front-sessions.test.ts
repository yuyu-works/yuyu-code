import { describe, expect, it, vi } from 'vitest'
import { botChats, resolveShownBotChatSession, type Bot } from './bots'
import {
  FrontBotTracker,
  FrontSessionsTracker,
  OpenedSessionsTracker,
  shownOnHost,
} from './front-sessions'

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('shownOnHost', () => {
  it('names the sessions of that host, and says whether the window has the focus', () => {
    const shown = { sessionIds: ['here', 'there'], focused: false, opened: ['here'] }
    expect(shownOnHost(['here'], shown)).toEqual({
      sessionIds: ['here'],
      focused: false,
      opened: ['here'],
    })
    expect(shownOnHost(['there'], shown)).toEqual({
      sessionIds: ['there'],
      focused: false,
      opened: [],
    })
  })

  it('tells a window that is hidden from one that shows something else', () => {
    const none = { sessionIds: [], opened: [] }
    expect(shownOnHost([], { ...none, focused: false })).toEqual({ sessionIds: [], focused: false })
    expect(shownOnHost([], { ...none, focused: true })).toEqual({ sessionIds: [], focused: true })
    // In view without the focus, only with a session of another host.
    const elsewhere = { sessionIds: ['there'], focused: false, opened: [] }
    expect(shownOnHost([], elsewhere)).toEqual({ sessionIds: [] })
  })
})

describe('FrontSessionsTracker', () => {
  it('commits the dedupe key only after sessions.show succeeds and retries after transient failure', async () => {
    const tracker = new FrontSessionsTracker()
    const first = deferred()
    const second = deferred()
    const send = vi
      .fn<(ids: string[]) => Promise<void>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)

    expect(
      tracker.sync({
        sessionIds: ['s-remote'],
        key: 'host-a\0s-remote',
        send,
      }),
    ).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)

    // Identical non-forced sync while in flight is coalesced.
    expect(
      tracker.sync({
        sessionIds: ['s-remote'],
        key: 'host-a\0s-remote',
        send,
      }),
    ).toBe(false)
    expect(send).toHaveBeenCalledTimes(1)

    // Transient remote disconnect rejects the first call -> key must NOT be committed.
    first.reject(new Error('remote host disconnected'))
    await Promise.resolve()
    await Promise.resolve()

    // Subsequent sync with the same key retries immediately.
    expect(
      tracker.sync({
        sessionIds: ['s-remote'],
        key: 'host-a\0s-remote',
        send,
      }),
    ).toBe(true)
    expect(send).toHaveBeenCalledTimes(2)

    second.resolve()
    await Promise.resolve()

    // Once acknowledged, identical non-forced sync is deduplicated.
    expect(
      tracker.sync({
        sessionIds: ['s-remote'],
        key: 'host-a\0s-remote',
        send,
      }),
    ).toBe(false)
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('re-sends on force (e.g. remote host resync) and when a visible foreground session becomes unread', async () => {
    const tracker = new FrontSessionsTracker()
    const cleared: string[][] = []
    const send = vi.fn<(ids: string[]) => Promise<void>>().mockResolvedValue(undefined)

    expect(
      tracker.sync({
        sessionIds: ['s-remote'],
        key: 'host-a\0s-remote',
        send,
      }),
    ).toBe(true)
    await Promise.resolve()

    // Forced sync (resync/opened) bypasses the acknowledged dedupe cache.
    expect(
      tracker.sync({
        sessionIds: ['s-remote'],
        key: 'host-a\0s-remote',
        force: true,
        send,
      }),
    ).toBe(true)
    await Promise.resolve()
    expect(send).toHaveBeenCalledTimes(2)

    // Foreground session receives unread -> self-heals by re-sending sessions.show and clearing locally.
    expect(
      tracker.sync({
        sessionIds: ['s-remote'],
        key: 'host-a\0s-remote',
        unreadSessionIds: ['s-remote'],
        send,
        onClearUnread: (ids) => cleared.push([...ids]),
      }),
    ).toBe(true)
    await Promise.resolve()
    expect(send).toHaveBeenCalledTimes(3)
    expect(cleared).toEqual([['s-remote']])
  })

  it('re-sends when unread arrives while an earlier sessions.show with the same key is still in flight', async () => {
    const tracker = new FrontSessionsTracker()
    const first = deferred()
    const second = deferred()
    const send = vi
      .fn<(ids: string[]) => Promise<void>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)

    expect(
      tracker.sync({
        sessionIds: ['s-remote'],
        key: 'host-a\0s-remote',
        send,
      }),
    ).toBe(true)

    // Unread arrives before first RPC resolves -> must send a fresh sessions.show to beat the race.
    expect(
      tracker.sync({
        sessionIds: ['s-remote'],
        key: 'host-a\0s-remote',
        unreadSessionIds: ['s-remote'],
        send,
      }),
    ).toBe(true)
    expect(send).toHaveBeenCalledTimes(2)

    // Stale first rejection must not overwrite the newer in-flight/acknowledged state.
    first.reject(new Error('stale'))
    second.resolve()
    await Promise.resolve()
    await Promise.resolve()

    expect(
      tracker.sync({
        sessionIds: ['s-remote'],
        key: 'host-a\0s-remote',
        send,
      }),
    ).toBe(false)
  })

  it('re-sends A when switching back while B is in flight and ignores a late B reply', async () => {
    const tracker = new FrontSessionsTracker()
    const a1 = deferred()
    const b1 = deferred()
    const a2 = deferred()
    const b2 = deferred()
    const a3 = deferred()
    const b3 = deferred()
    const send = vi
      .fn<(ids: string[]) => Promise<void>>()
      .mockReturnValueOnce(a1.promise)
      .mockReturnValueOnce(b1.promise)
      .mockReturnValueOnce(a2.promise)
      .mockReturnValueOnce(b2.promise)
      .mockReturnValueOnce(a3.promise)
      .mockReturnValueOnce(b3.promise)

    const syncA = () => tracker.sync({ sessionIds: ['s-a'], key: 'host-a\0s-a', send })
    const syncB = () => tracker.sync({ sessionIds: ['s-b'], key: 'host-a\0s-b', send })

    expect(syncA()).toBe(true)
    a1.resolve()
    await Promise.resolve()
    expect(syncA()).toBe(false)

    // Switch to B, then back to A before B resolves: A must be reported again.
    expect(syncB()).toBe(true)
    expect(syncA()).toBe(true)
    expect(send).toHaveBeenCalledTimes(3)
    expect(send).toHaveBeenLastCalledWith(['s-a'])
    // Coalesces duplicate A while A is in flight.
    expect(syncA()).toBe(false)

    // B resolves before A: stale B must not disturb in-flight A.
    b1.resolve()
    await Promise.resolve()
    expect(syncA()).toBe(false)
    a2.resolve()
    await Promise.resolve()
    expect(syncA()).toBe(false)

    // Switch to B and back to A again, then let B resolve after A: late B must not overwrite A.
    expect(syncB()).toBe(true)
    expect(syncA()).toBe(true)
    a3.resolve()
    await Promise.resolve()
    b2.resolve()
    await Promise.resolve()
    expect(syncA()).toBe(false)
    expect(syncB()).toBe(true)
    b3.resolve()
    await Promise.resolve()
  })

  it('re-sends A when switching back after B fails', async () => {
    const tracker = new FrontSessionsTracker()
    const a1 = deferred()
    const b1 = deferred()
    const a2 = deferred()
    const send = vi
      .fn<(ids: string[]) => Promise<void>>()
      .mockReturnValueOnce(a1.promise)
      .mockReturnValueOnce(b1.promise)
      .mockReturnValueOnce(a2.promise)

    const syncA = () => tracker.sync({ sessionIds: ['s-a'], key: 'host-a\0s-a', send })
    const syncB = () => tracker.sync({ sessionIds: ['s-b'], key: 'host-a\0s-b', send })

    expect(syncA()).toBe(true)
    a1.resolve()
    await Promise.resolve()
    expect(syncA()).toBe(false)

    expect(syncB()).toBe(true)
    b1.reject(new Error('timeout'))
    await Promise.resolve()
    await Promise.resolve()

    // B may have reached the host before failing, so switching back to A must report A again.
    expect(syncA()).toBe(true)
    expect(send).toHaveBeenCalledTimes(3)
    expect(send).toHaveBeenLastCalledWith(['s-a'])
    a2.resolve()
    await Promise.resolve()
    expect(syncA()).toBe(false)
  })
})

describe('FrontBotTracker (#7064)', () => {
  it('commits bots.show only after resolution and retries after transient failure', async () => {
    const tracker = new FrontBotTracker()
    const first = deferred()
    const second = deferred()
    const send = vi
      .fn<
        (
          hostId: string | null,
          params: { botId: string | null; chatSessionId?: string | null },
        ) => Promise<void>
      >()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)

    expect(
      tracker.sync({
        hostId: null,
        botId: 'bot-1',
        chatSessionId: 'sess-1',
        send,
      }),
    ).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenLastCalledWith(null, { botId: 'bot-1', chatSessionId: 'sess-1' })

    // Coalesces identical in-flight non-forced sync.
    expect(
      tracker.sync({
        hostId: null,
        botId: 'bot-1',
        chatSessionId: 'sess-1',
        send,
      }),
    ).toBe(false)
    expect(send).toHaveBeenCalledTimes(1)

    // Failure leaves the key uncommitted so the next sync retries.
    first.reject(new Error('host restarting'))
    await Promise.resolve()
    await Promise.resolve()

    expect(
      tracker.sync({
        hostId: null,
        botId: 'bot-1',
        chatSessionId: 'sess-1',
        send,
      }),
    ).toBe(true)
    expect(send).toHaveBeenCalledTimes(2)

    second.resolve()
    await Promise.resolve()
    await Promise.resolve()

    expect(
      tracker.sync({
        hostId: null,
        botId: 'bot-1',
        chatSessionId: 'sess-1',
        send,
      }),
    ).toBe(false)
  })

  it('clears previous hosts on host switch or leave and retries failed clears', async () => {
    const tracker = new FrontBotTracker()
    const calls: Array<{
      hostId: string | null
      params: { botId: string | null; chatSessionId?: string | null }
    }> = []
    let failNextClear = false
    const send = vi.fn(
      async (
        hostId: string | null,
        params: { botId: string | null; chatSessionId?: string | null },
      ) => {
        calls.push({ hostId, params })
        if (params.botId === null && failNextClear) {
          failNextClear = false
          throw new Error('clear failed')
        }
      },
    )

    // Showing nothing initially is a no-op.
    expect(tracker.sync({ hostId: null, botId: null, chatSessionId: null, send })).toBe(false)

    // Show Bot on remote host-a.
    expect(tracker.sync({ hostId: 'host-a', botId: 'bot-a', chatSessionId: 's-a', send })).toBe(
      true,
    )
    await Promise.resolve()
    await Promise.resolve()

    // Switch to local Bot while clearing host-a fails once.
    failNextClear = true
    expect(tracker.sync({ hostId: null, botId: 'bot-local', chatSessionId: 's-l', send })).toBe(
      true,
    )
    await Promise.resolve()
    await Promise.resolve()
    expect(calls.slice(-2)).toEqual([
      { hostId: 'host-a', params: { botId: null } },
      { hostId: null, params: { botId: 'bot-local', chatSessionId: 's-l' } },
    ])

    // Next sync retries clearing host-a because its clear failed.
    expect(tracker.sync({ hostId: null, botId: 'bot-local', chatSessionId: 's-l', send })).toBe(
      true,
    )
    await Promise.resolve()
    await Promise.resolve()
    expect(calls.slice(-2)).toEqual([
      { hostId: 'host-a', params: { botId: null } },
      { hostId: null, params: { botId: 'bot-local', chatSessionId: 's-l' } },
    ])

    // Leaving Bot workbench clears the local host once.
    expect(tracker.sync({ hostId: null, botId: null, chatSessionId: null, send })).toBe(true)
    await Promise.resolve()
    await Promise.resolve()
    expect(calls.at(-1)).toEqual({ hostId: null, params: { botId: null } })
    expect(tracker.sync({ hostId: null, botId: null, chatSessionId: null, send })).toBe(false)
  })

  it('re-sends A when switching back while B is in flight and ignores a late B reply', async () => {
    const tracker = new FrontBotTracker()
    const a1 = deferred()
    const b1 = deferred()
    const a2 = deferred()
    const b2 = deferred()
    const a3 = deferred()
    const b3 = deferred()
    const send = vi
      .fn<
        (
          hostId: string | null,
          params: { botId: string | null; chatSessionId?: string | null },
        ) => Promise<void>
      >()
      .mockReturnValueOnce(a1.promise)
      .mockReturnValueOnce(b1.promise)
      .mockReturnValueOnce(a2.promise)
      .mockReturnValueOnce(b2.promise)
      .mockReturnValueOnce(a3.promise)
      .mockReturnValueOnce(b3.promise)

    const syncA = () =>
      tracker.sync({ hostId: 'host-a', botId: 'bot-a', chatSessionId: 'chat-a', send })
    const syncB = () =>
      tracker.sync({ hostId: 'host-a', botId: 'bot-b', chatSessionId: 'chat-b', send })

    expect(syncA()).toBe(true)
    a1.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(syncA()).toBe(false)

    // Switch to B, then back to A before B resolves: A must be reported again.
    expect(syncB()).toBe(true)
    expect(syncA()).toBe(true)
    expect(send).toHaveBeenCalledTimes(3)
    expect(send).toHaveBeenLastCalledWith('host-a', { botId: 'bot-a', chatSessionId: 'chat-a' })
    expect(syncA()).toBe(false)

    // B resolves before A: stale B must not disturb in-flight A.
    b1.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(syncA()).toBe(false)
    a2.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(syncA()).toBe(false)

    // Switch to B and back to A again, then let B resolve after A: late B must not overwrite A.
    expect(syncB()).toBe(true)
    expect(syncA()).toBe(true)
    a3.resolve()
    await Promise.resolve()
    await Promise.resolve()
    b2.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(syncA()).toBe(false)
    expect(syncB()).toBe(true)
    b3.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })

  it('re-sends A when switching back after B fails', async () => {
    const tracker = new FrontBotTracker()
    const a1 = deferred()
    const b1 = deferred()
    const a2 = deferred()
    const send = vi
      .fn<
        (
          hostId: string | null,
          params: { botId: string | null; chatSessionId?: string | null },
        ) => Promise<void>
      >()
      .mockReturnValueOnce(a1.promise)
      .mockReturnValueOnce(b1.promise)
      .mockReturnValueOnce(a2.promise)

    const syncA = () =>
      tracker.sync({ hostId: 'host-a', botId: 'bot-a', chatSessionId: 'chat-a', send })
    const syncB = () =>
      tracker.sync({ hostId: 'host-a', botId: 'bot-b', chatSessionId: 'chat-b', send })

    expect(syncA()).toBe(true)
    a1.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(syncA()).toBe(false)

    expect(syncB()).toBe(true)
    b1.reject(new Error('timeout'))
    await Promise.resolve()
    await Promise.resolve()

    // B may have reached the host before failing, so switching back to A must report A again.
    expect(syncA()).toBe(true)
    expect(send).toHaveBeenCalledTimes(3)
    expect(send).toHaveBeenLastCalledWith('host-a', { botId: 'bot-a', chatSessionId: 'chat-a' })
    a2.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(syncA()).toBe(false)
  })
})

describe('OpenedSessionsTracker', () => {
  const view = (shown: string[], held = shown, focused = shown[0] ?? null) => ({
    shown,
    held,
    focused,
  })

  it('counts a session the user opens or comes back to, not one that stays', () => {
    const tracker = new OpenedSessionsTracker()
    expect(tracker.note(view(['a']))).toEqual(['a'])
    expect(tracker.note(view(['a']))).toEqual([])
    expect(tracker.note(view(['a', 'b']))).toEqual(['b'])
    expect(tracker.note(view([]))).toEqual([])
    expect(tracker.note(view(['a']))).toEqual(['a'])
  })

  it('counts nothing the app restored', () => {
    const tracker = new OpenedSessionsTracker()
    expect(tracker.note({ ...view(['a'], ['a', 'b']), automatic: true })).toEqual([])
    expect(tracker.note(view(['a', 'b']))).toEqual([])
  })

  it('counts a folded pane the user turns to, not one that unfolds', () => {
    const tracker = new OpenedSessionsTracker()
    tracker.note(view(['a', 'b']))
    expect(tracker.note(view(['a'], ['a', 'b']))).toEqual([])
    expect(tracker.note(view(['a', 'b']))).toEqual([])
    expect(tracker.note(view(['a'], ['a', 'b']))).toEqual([])
    expect(tracker.note(view(['b'], ['a', 'b']))).toEqual(['b'])
  })

  it('counts a pane opened out of view once it shows', () => {
    const tracker = new OpenedSessionsTracker()
    tracker.note(view(['a']))
    expect(tracker.note(view(['a'], ['a', 'b']))).toEqual([])
    expect(tracker.note(view(['a', 'b']))).toEqual(['b'])
  })
})

describe('OpenedSessionsTracker Bot chat opened tracking', () => {
  type TestBot = Pick<Bot, 'id' | 'mainSessionId' | 'defaultChatId' | 'createdAt' | 'chats'>

  function makeHarness() {
    const openedTracker = new OpenedSessionsTracker()
    const front = new FrontSessionsTracker()
    let bots: Record<string, TestBot> = {}
    let chatShown: Record<string, string> = {}
    let activeBotId: string | null = null
    const sent: Array<{ sessionIds: string[]; opened: string[] }> = []

    const sync = () => {
      const bot = activeBotId ? bots[activeBotId] : undefined
      const open = bot ? botChats(bot).filter((item) => !item.archived) : []
      const shownId = activeBotId ? chatShown[activeBotId] : undefined
      const active = (shownId ? open.find((item) => item.id === shownId) : undefined) ?? open[0]
      const chat = bot ? resolveShownBotChatSession(bot, chatShown) : null
      const sessionIds = chat ? [chat] : []
      const opened = openedTracker.note({
        shown: sessionIds,
        held: [],
        focused: null,
        bot: {
          botId: activeBotId,
          chat,
          chatId: active?.id ?? null,
          read: bot !== undefined,
          hasOpenChat: (id, openChatId) =>
            Boolean(
              bots[id] &&
              botChats(bots[id]).some((item) => !item.archived && item.id === openChatId),
            ),
        },
      })
      front.sync({
        sessionIds,
        key: sessionIds.join('\n'),
        openedSessionIds: opened,
        send: async (ids) => {
          sent.push({ sessionIds: ids, opened })
        },
      })
      return opened
    }

    return {
      setBots(next: Record<string, TestBot>) {
        bots = next
      },
      setChatShown(next: Record<string, string>) {
        chatShown = next
      },
      setActiveBot(id: string | null) {
        activeBotId = id
      },
      sync,
      sent,
      takeOpened() {
        return sent.splice(0).flatMap((entry) => entry.opened)
      },
    }
  }

  const chat = (id: string, sessionId: string | null, kind: 'main' | 'user' = 'user') => ({
    id,
    kind,
    sessionId,
    title: id,
    archived: false,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  })

  const bot = (id: string, chats: ReturnType<typeof chat>[], mainSessionId: string | null) => ({
    id,
    mainSessionId,
    defaultChatId: chats[0]?.id ?? 'main',
    createdAt: 1_700_000_000_000,
    chats,
  })

  it('counts switching from a blank chat on a loaded Bot back to an existing chat as opened', () => {
    const h = makeHarness()
    h.setBots({
      'bot-a': bot('bot-a', [chat('old', 'chat-old', 'main'), chat('blank', null)], 'chat-old'),
    })
    h.setChatShown({ 'bot-a': 'blank' })
    h.setActiveBot('bot-a')
    h.sync()
    expect(h.takeOpened()).toEqual([])

    h.setChatShown({ 'bot-a': 'old' })
    h.sync()
    expect(h.takeOpened()).toEqual(['chat-old'])
  })

  it('does not count a chat as opened when the Bot chat list just loaded', () => {
    const h = makeHarness()
    h.setActiveBot('bot-a')
    h.sync()
    expect(h.takeOpened()).toEqual([])

    h.setBots({ 'bot-a': bot('bot-a', [chat('c1', 'chat-1', 'main')], 'chat-1') })
    h.sync()
    expect(h.takeOpened()).toEqual([])
  })

  it('does not count auto-fallback to an old chat as opened when a blank new chat disappears', () => {
    const h = makeHarness()
    const oldChat = chat('old', 'bot-sess-old', 'main')
    const blankChat = chat('blank', null, 'user')
    h.setBots({ 'bot-a': bot('bot-a', [oldChat, blankChat], 'bot-sess-old') })
    h.setChatShown({ 'bot-a': 'blank' })
    h.setActiveBot('bot-a')
    h.sync()
    expect(h.takeOpened()).toEqual([])

    // Blank chat disappears from the Bot snapshot and chatShown falls back to old.
    h.setBots({ 'bot-a': bot('bot-a', [oldChat], 'bot-sess-old') })
    h.setChatShown({ 'bot-a': 'old' })
    h.sync()
    expect(h.takeOpened()).toEqual([])
  })

  it('counts switching to another Bot as opened', () => {
    const h = makeHarness()
    h.setBots({ 'bot-b': bot('bot-b', [chat('b1', 'chat-b', 'main')], 'chat-b') })
    h.setActiveBot('bot-a')
    h.sync()
    expect(h.takeOpened()).toEqual([])

    h.setActiveBot('bot-b')
    h.sync()
    expect(h.takeOpened()).toEqual(['chat-b'])
  })

  it('counts switching from one chat to another on the same Bot as opened', () => {
    const h = makeHarness()
    h.setBots({
      'bot-a': bot('bot-a', [chat('c1', 'chat-1', 'main'), chat('c2', 'chat-2')], 'chat-1'),
    })
    h.setChatShown({ 'bot-a': 'c1' })
    h.setActiveBot('bot-a')
    h.sync()
    expect(h.takeOpened()).toEqual(['chat-1'])

    h.setChatShown({ 'bot-a': 'c2' })
    h.sync()
    expect(h.takeOpened()).toEqual(['chat-2'])
  })

  it('counts leaving a blank user chat resolved via resolveShownBotChatSession as opened', () => {
    const h = makeHarness()
    const oldChat = chat('old-chat', 'bot-sess-old', 'main')
    const blankChat = chat('blank-chat', null, 'user')
    h.setBots({ 'bot-1': bot('bot-1', [oldChat, blankChat], 'bot-sess-old') })
    h.setChatShown({ 'bot-1': 'blank-chat' })
    h.setActiveBot('bot-1')
    h.sync()
    expect(h.takeOpened()).toEqual([])

    h.setChatShown({ 'bot-1': 'old-chat' })
    h.sync()
    expect(h.takeOpened()).toEqual(['bot-sess-old'])
  })
})
