import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotChat, BotView } from '@shared/bots'
import { botChats } from '@shared/bots'
import { OpenedSessionsTracker } from '@shared/front-sessions'
import { isAutomaticNavigation } from '@renderer/app/navigation-context'
import * as toastMod from '@renderer/components/ui/toast'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import BotWorkbench from '@renderer/features/bots/bot-workbench'
import { openBotChat } from '@renderer/features/bots/open-bot-chat'
import { clearDraft } from '@renderer/features/session/composer/drafts'
import { useSwarmContext } from '@renderer/features/swarm/use-swarm'
import { botKey } from '@renderer/lib/host'
import { applyLanguage } from '@renderer/lib/i18n'
import { shownBotChat } from '@renderer/stores/bot-chat-views'
import {
  botsHostClosed,
  botsHostOpened,
  shownBotChatSession,
  useBotsStore,
} from '@renderer/stores/bots'
import { useSessionsStore } from '@renderer/stores/sessions'
import { answerUnsavedGuard, unsavedGuardController } from '@renderer/stores/unsaved-guard'
import {
  openBot,
  openOverview,
  openSession,
  openSettings,
  shownBotId,
  useViewStore,
} from '@renderer/stores/view'
import { mountGuard, seedStores, settle } from './fixtures'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeBotChat(id: string, sessionId: string, title: string, updatedAt: number): BotChat {
  return {
    id,
    kind: 'user',
    sessionId,
    title,
    archived: false,
    createdAt: updatedAt,
    updatedAt,
  }
}

describe('openBotChat older chat paging', () => {
  const originalAgents = window.kettu.agents
  const requestSpy = vi.fn<(method: string, params: unknown) => Promise<unknown>>()
  let guard: ReturnType<typeof mountGuard>

  beforeEach(async () => {
    applyLanguage('en')
    seedStores()
    await settle()
    requestSpy.mockReset()
    Object.assign(window.kettu, {
      agents: {
        ...originalAgents,
        request: (
          method: Parameters<typeof originalAgents.request>[0],
          params: Parameters<typeof originalAgents.request>[1],
        ) => {
          if (method === 'bots.chats') return requestSpy(method, params)
          return originalAgents.request(method, params)
        },
      },
    })
    guard = mountGuard()
  })

  const originalHosts = window.kettu.hosts
  const hostRequestSpy =
    vi.fn<(hostId: string, method: string, params: unknown) => Promise<unknown>>()

  afterEach(() => {
    Object.assign(window.kettu, { agents: originalAgents, hosts: originalHosts })
    hostRequestSpy.mockReset()
    vi.restoreAllMocks()
    cleanup()
    guard.restore()
  })

  function trackOpened() {
    const tracker = new OpenedSessionsTracker()
    const opened: string[] = []
    const note = () => {
      const view = useViewStore.getState()
      const botId = shownBotId(view)
      const botsState = useBotsStore.getState()
      const { chatId, sessionId: chat, read } = shownBotChat(botsState, botId)
      opened.push(
        ...tracker.note({
          shown: chat ? [chat] : [],
          held: [],
          focused: null,
          automatic: isAutomaticNavigation(),
          bot: {
            botId,
            chat,
            chatId,
            read,
            hasOpenChat: (id, openChatId) => {
              const current = useBotsStore.getState().byId[id]
              return Boolean(
                current &&
                botChats(current).some((item) => !item.archived && item.id === openChatId),
              )
            },
          },
        }),
      )
    }
    note()
    const unsubView = useViewStore.subscribe(note)
    const unsubBots = useBotsStore.subscribe(note)
    return {
      opened,
      stop: () => {
        unsubView()
        unsubBots()
      },
    }
  }

  function seedPagedBot(extraOpen: BotChat[] = []) {
    const baseBot = useBotsStore.getState().byId['release-bot']!
    const main = { ...botChats(baseBot)[0]!, title: 'Previous chat' }
    const pagedBot: BotView = {
      ...baseBot,
      chats: [main, ...extraOpen],
      chatPage: {
        open: { total: 20, before: { at: 50, id: 'c050' } },
        archived: { total: 0, before: null },
        removed: [],
      },
    }
    const baseMain = useSessionsStore.getState().byId['bot-main']!
    const olderSummary = {
      ...baseMain,
      id: 'older-sess',
      title: 'Older chat',
      attention: 'unread' as const,
      manualUnread: undefined,
    }
    const extraSummaries = Object.fromEntries(
      extraOpen
        .filter((chat) => chat.sessionId)
        .map((chat) => [
          chat.sessionId!,
          { ...baseMain, id: chat.sessionId!, title: chat.title, attention: 'none' as const },
        ]),
    )
    useSessionsStore.setState((s) => ({
      byId: {
        ...s.byId,
        'bot-main': { ...baseMain, attention: 'unread', manualUnread: true },
        'older-sess': olderSummary,
        ...extraSummaries,
      },
    }))
    useBotsStore.setState((s) => ({
      byId: { ...s.byId, [pagedBot.id]: pagedBot },
      homes: { ...s.homes, [pagedBot.id]: null },
      listSeq: { ...s.listSeq, '': (s.listSeq[''] ?? 0) + 1 },
      chatShown: { [pagedBot.id]: main.id },
      startingChat: {},
    }))
    openSession('running', useSessionsStore.getState().byId.running!.projectPath)
    return { bot: pagedBot, main }
  }

  function renderBotPage() {
    function Host() {
      const main = useViewStore((s) => s.main)
      return (
        <TooltipProvider>
          {main.kind === 'bot' ? <BotWorkbench botId={main.botId} /> : <div data-other-view="" />}
        </TooltipProvider>
      )
    }
    return render(<Host />, guard.rootOptions)
  }

  it('shows loading instead of previous chat on slow reply, does not expose previous chat as shown, then selects target', async () => {
    const { bot } = seedPagedBot()
    const olderChat = makeBotChat('older-chat', 'older-sess', 'Older chat', 10)
    const reply = deferred<{ chats: BotChat[]; before: null }>()
    requestSpy.mockImplementationOnce(() => reply.promise)

    const seenFrontChats: Array<string | null> = []
    const stopView = useViewStore.subscribe(() => {
      const activeBot = shownBotId(useViewStore.getState())
      if (activeBot === bot.id) seenFrontChats.push(shownBotChatSession(activeBot))
    })

    const { container } = renderBotPage()
    await settle()

    act(() => openBotChat(bot.id, olderChat.sessionId))
    await settle()

    expect(useViewStore.getState().main).toEqual({ kind: 'bot', botId: bot.id })
    expect(shownBotChatSession(bot.id)).toBeNull()
    expect(seenFrontChats).not.toContain('bot-main')
    expect(container.querySelector('[data-bot-chat-loading]')).not.toBeNull()
    expect(container.querySelector('[data-card-session="bot-main"]')).toBeNull()

    await act(async () => {
      reply.resolve({ chats: [olderChat], before: null })
      await reply.promise
    })
    await settle()
    stopView()

    expect(container.querySelector('[data-bot-chat-loading]')).toBeNull()
    expect(shownBotChatSession(bot.id)).toBe('older-sess')
    expect(container.querySelector('[data-card-session="older-sess"]')).not.toBeNull()
    expect(seenFrontChats).not.toContain('bot-main')
    guard.expectNoCrash('slow reply')
  })

  it('shows error with retry on failure without falling back to another chat, then opens on retry', async () => {
    const { bot } = seedPagedBot()
    const olderChat = makeBotChat('older-chat', 'older-sess', 'Older chat', 10)
    const first = deferred<{ chats: BotChat[]; before: null }>()
    const second = deferred<{ chats: BotChat[]; before: null }>()
    requestSpy
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)

    const { container } = renderBotPage()
    await settle()

    act(() => openBotChat(bot.id, olderChat.sessionId))
    await settle()

    await act(async () => {
      first.reject(new Error('host timeout'))
      await first.promise.catch(() => {})
    })
    await settle()

    expect(shownBotChatSession(bot.id)).toBeNull()
    expect(container.querySelector('[data-card-session]')).toBeNull()
    const failed = container.querySelector('[data-bot-chat-load-failed]')
    expect(failed).not.toBeNull()
    const retryBtn = screen.getByRole('button', { name: 'Retry' })

    fireEvent.click(retryBtn)
    await settle()
    expect(requestSpy).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[data-bot-chat-loading]')).not.toBeNull()

    await act(async () => {
      second.resolve({ chats: [olderChat], before: null })
      await second.promise
    })
    await settle()

    expect(container.querySelector('[data-bot-chat-load-failed]')).toBeNull()
    expect(shownBotChatSession(bot.id)).toBe('older-sess')
    expect(container.querySelector('[data-card-session="older-sess"]')).not.toBeNull()
    guard.expectNoCrash('failure and retry')
  })

  it('keeps the chat the user picked manually while paging is still in flight', async () => {
    const secondChat = makeBotChat('second-chat', 'second-sess', 'Second chat', 150)
    const { bot } = seedPagedBot([secondChat])
    const olderChat = makeBotChat('older-chat', 'older-sess', 'Older chat', 10)
    const reply = deferred<{ chats: BotChat[]; before: null }>()
    requestSpy.mockImplementationOnce(() => reply.promise)

    const { container } = renderBotPage()
    await settle()

    act(() => openBotChat(bot.id, olderChat.sessionId))
    await settle()
    expect(container.querySelector('[data-bot-chat-loading]')).not.toBeNull()

    // User clicks another chat in the strip before the slow reply returns.
    const secondTab = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.includes('Second chat'),
    )
    expect(secondTab).toBeDefined()
    fireEvent.click(secondTab!)
    await settle()

    expect(container.querySelector('[data-bot-chat-loading]')).toBeNull()
    expect(shownBotChatSession(bot.id)).toBe('second-sess')
    expect(container.querySelector('[data-card-session="second-sess"]')).not.toBeNull()

    // Slow reply arrives late: must not override the user's manual selection.
    await act(async () => {
      reply.resolve({ chats: [olderChat], before: null })
      await reply.promise
    })
    await settle()

    expect(shownBotChatSession(bot.id)).toBe('second-sess')
    expect(useBotsStore.getState().chatShown[bot.id]).toBe(secondChat.id)
    expect(container.querySelector('[data-card-session="second-sess"]')).not.toBeNull()
    guard.expectNoCrash('manual pick mid-flight')
  })
  it('ignores a late paging error after the user picked another chat', async () => {
    const secondChat = makeBotChat('second-chat', 'second-sess', 'Second chat', 150)
    const { bot } = seedPagedBot([secondChat])
    const olderChat = makeBotChat('older-chat', 'older-sess', 'Older chat', 10)
    const reply = deferred<{ chats: BotChat[]; before: null }>()
    requestSpy.mockImplementationOnce(() => reply.promise)

    const { container } = renderBotPage()
    await settle()

    act(() => openBotChat(bot.id, olderChat.sessionId))
    await settle()
    expect(container.querySelector('[data-bot-chat-loading]')).not.toBeNull()

    const secondTab = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.includes('Second chat'),
    )
    fireEvent.click(secondTab!)
    await settle()

    await act(async () => {
      reply.reject(new Error('late timeout'))
      await reply.promise.catch(() => {})
    })
    await settle()

    expect(container.querySelector('[data-bot-chat-load-failed]')).toBeNull()
    expect(shownBotChatSession(bot.id)).toBe('second-sess')
    expect(container.querySelector('[data-card-session="second-sess"]')).not.toBeNull()
    guard.expectNoCrash('late rejection after manual pick')
  })

  it('falls back to the previous chat with a missing-chat toast when bots.chats returns empty, without marking it opened', async () => {
    const s2 = makeBotChat('s2-chat', 's2-sess', 'Second previous chat', 150)
    const { bot } = seedPagedBot([s2])
    useBotsStore.setState((state) => ({ chatShown: { ...state.chatShown, [bot.id]: s2.id } }))
    const toastSpy = vi.spyOn(toastMod, 'toast')
    const reply = deferred<{ chats: BotChat[]; before: null }>()
    requestSpy.mockImplementationOnce(() => reply.promise)

    const { container } = renderBotPage()
    await settle()
    const tracker = trackOpened()

    act(() => openBotChat(bot.id, 'deleted-sess'))
    await settle()
    expect(container.querySelector('[data-bot-chat-loading]')).not.toBeNull()
    expect(shownBotChatSession(bot.id)).toBeNull()

    await act(async () => {
      reply.resolve({ chats: [], before: null })
      await reply.promise
    })
    await settle()
    tracker.stop()

    expect(container.querySelector('[data-bot-chat-loading]')).toBeNull()
    expect(container.querySelector('[data-bot-chat-load-failed]')).toBeNull()
    expect(container.querySelector('[data-card-session="s2-sess"]')).not.toBeNull()
    expect(useBotsStore.getState().chatShown[bot.id]).toBe(s2.id)
    expect(toastSpy).toHaveBeenCalledWith('This chat no longer exists', undefined, { tone: 'info' })
    expect(tracker.opened).not.toContain('s2-sess')
    expect(tracker.opened).not.toContain('bot-main')
    guard.expectNoCrash('empty bots.chats response')
  })

  it('falls back to the previous chat with an archived toast when bots.chats returns an archived chat, without jumping to main or marking opened', async () => {
    const s2 = makeBotChat('s2-chat', 's2-sess', 'Second previous chat', 150)
    const { bot } = seedPagedBot([s2])
    useBotsStore.setState((state) => ({ chatShown: { ...state.chatShown, [bot.id]: s2.id } }))
    const toastSpy = vi.spyOn(toastMod, 'toast')
    const archivedChat: BotChat = {
      ...makeBotChat('arch-chat', 'arch-sess', 'Archived chat', 10),
      archived: true,
    }
    const reply = deferred<{ chats: BotChat[]; before: null }>()
    requestSpy.mockImplementationOnce(() => reply.promise)

    const { container } = renderBotPage()
    await settle()
    const tracker = trackOpened()

    act(() => openBotChat(bot.id, archivedChat.sessionId))
    await settle()
    expect(container.querySelector('[data-bot-chat-loading]')).not.toBeNull()

    await act(async () => {
      reply.resolve({ chats: [archivedChat], before: null })
      await reply.promise
    })
    await settle()

    expect(container.querySelector('[data-bot-chat-loading]')).toBeNull()
    expect(container.querySelector('[data-bot-chat-load-failed]')).toBeNull()
    expect(container.querySelector('[data-card-session="s2-sess"]')).not.toBeNull()
    expect(useBotsStore.getState().chatShown[bot.id]).toBe(s2.id)
    expect(toastSpy).toHaveBeenCalledWith('This chat is archived', undefined, { tone: 'info' })
    expect(tracker.opened).not.toContain('s2-sess')
    expect(tracker.opened).not.toContain('bot-main')

    // Opening the now-cached archived chat a second time still stays on s2 (never jumps to main).
    toastSpy.mockClear()
    act(() => openBotChat(bot.id, archivedChat.sessionId))
    await settle()
    tracker.stop()

    expect(container.querySelector('[data-bot-chat-load-failed]')).toBeNull()
    expect(container.querySelector('[data-card-session="s2-sess"]')).not.toBeNull()
    expect(useBotsStore.getState().chatShown[bot.id]).toBe(s2.id)
    expect(toastSpy).toHaveBeenCalledWith('This chat is archived', undefined, { tone: 'info' })
    expect(tracker.opened).not.toContain('s2-sess')
    expect(tracker.opened).not.toContain('bot-main')
    guard.expectNoCrash('archived bots.chats response')
  })

  it('clears failure when leaving to Overview or reopening the Bot without a target chat, without marking previous chat read while failed', async () => {
    const s2 = makeBotChat('s2-chat', 's2-sess', 'Second previous chat', 150)
    const { bot } = seedPagedBot([s2])
    useBotsStore.setState((state) => ({ chatShown: { ...state.chatShown, [bot.id]: s2.id } }))
    requestSpy.mockRejectedValueOnce(new Error('host offline'))

    const { container } = renderBotPage()
    await settle()
    const tracker = trackOpened()

    act(() => openBotChat(bot.id, 'older-sess'))
    await settle()
    expect(container.querySelector('[data-bot-chat-load-failed]')).not.toBeNull()
    expect(shownBotChatSession(bot.id)).toBeNull()
    expect(tracker.opened).not.toContain('s2-sess')
    expect(tracker.opened).not.toContain('bot-main')

    // Leaving to Overview clears the failure without ever exposing s2 as opened.
    act(() => openOverview())
    await settle()
    expect(useBotsStore.getState().loadingChat[bot.id]).toBeUndefined()
    expect(tracker.opened).not.toContain('s2-sess')
    expect(tracker.opened).not.toContain('bot-main')

    // Reopening the Bot from the sidebar lands cleanly on the normal previous chat.
    act(() => openBot(bot.id))
    await settle()
    expect(container.querySelector('[data-bot-chat-load-failed]')).toBeNull()
    expect(container.querySelector('[data-card-session="s2-sess"]')).not.toBeNull()

    // Failing again and re-clicking the Bot in the sidebar while still on the failed page also clears failure.
    requestSpy.mockRejectedValueOnce(new Error('still offline'))
    act(() => openBotChat(bot.id, 'older-sess'))
    await settle()
    expect(container.querySelector('[data-bot-chat-load-failed]')).not.toBeNull()

    act(() => openBot(bot.id))
    await settle()
    tracker.stop()

    expect(container.querySelector('[data-bot-chat-load-failed]')).toBeNull()
    expect(container.querySelector('[data-card-session="s2-sess"]')).not.toBeNull()
    guard.expectNoCrash('clear failure on leave and reopen')
  })

  it('auto-selects the target chat when a fresh Bot list arrives containing it after failure, without marking previous chat opened', async () => {
    const s2 = makeBotChat('s2-chat', 's2-sess', 'Second previous chat', 150)
    const { bot, main } = seedPagedBot([s2])
    useBotsStore.setState((state) => ({ chatShown: { ...state.chatShown, [bot.id]: s2.id } }))
    const olderChat = makeBotChat('older-chat', 'older-sess', 'Older chat', 10)
    requestSpy.mockRejectedValueOnce(new Error('temporary error'))

    const { container } = renderBotPage()
    await settle()
    const tracker = trackOpened()

    act(() => openBotChat(bot.id, olderChat.sessionId))
    await settle()
    expect(container.querySelector('[data-bot-chat-load-failed]')).not.toBeNull()
    expect(tracker.opened).not.toContain('s2-sess')
    expect(tracker.opened).not.toContain('bot-main')

    // A fresh Bot list arrives with the target chat included and unarchived.
    act(() => {
      useBotsStore.getState().receiveBotList(
        {
          bots: [{ ...bot, chats: [main, s2, olderChat] }],
          requests: [],
          channels: [],
        },
        null,
      )
    })
    await settle()
    tracker.stop()

    expect(container.querySelector('[data-bot-chat-load-failed]')).toBeNull()
    expect(shownBotChatSession(bot.id)).toBe('older-sess')
    expect(container.querySelector('[data-card-session="older-sess"]')).not.toBeNull()
    expect(tracker.opened).not.toContain('s2-sess')
    expect(tracker.opened).not.toContain('bot-main')
    guard.expectNoCrash('list update resolves failed load')
  })

  it('auto-selects the target chat on host disconnect and reconnect without requiring Retry or marking previous chat opened', async () => {
    const remoteHost = 'c'.repeat(32)
    const remoteBotId = botKey(remoteHost, 'release-bot')
    const baseBot = useBotsStore.getState().byId['release-bot']!
    const baseMain = useSessionsStore.getState().byId['bot-main']!
    const mainRaw = { ...botChats(baseBot)[0]!, sessionId: 'bot-main', title: 'Main chat' }
    const s2Raw = makeBotChat('s2-chat', 's2-sess', 'Previous remote chat', 150)
    const olderRaw = makeBotChat('older-chat', 'older-sess', 'Recovered older chat', 10)
    const mainScoped = `kettu-host:${remoteHost}:bot-main`
    const s2Scoped = `kettu-host:${remoteHost}:s2-sess`
    const olderScoped = `kettu-host:${remoteHost}:older-sess`

    const remoteBot: BotView = {
      ...baseBot,
      id: remoteBotId,
      mainSessionId: mainScoped,
      chats: [
        { ...mainRaw, sessionId: mainScoped },
        { ...s2Raw, sessionId: s2Scoped },
      ],
      chatPage: {
        open: { total: 20, before: { at: 50, id: 'c050' } },
        archived: { total: 0, before: null },
        removed: [],
      },
    }
    useSessionsStore.setState((state) => ({
      byId: {
        ...state.byId,
        [mainScoped]: { ...baseMain, id: mainScoped, attention: 'unread', manualUnread: true },
        [s2Scoped]: { ...baseMain, id: s2Scoped, attention: 'unread', manualUnread: true },
        [olderScoped]: {
          ...baseMain,
          id: olderScoped,
          attention: 'unread',
          manualUnread: undefined,
        },
      },
    }))
    useBotsStore.setState((state) => ({
      byId: { ...state.byId, [remoteBotId]: remoteBot },
      homes: { ...state.homes, [remoteBotId]: remoteHost },
      listSeq: { ...state.listSeq, [remoteHost]: (state.listSeq[remoteHost] ?? 0) + 1 },
      chatShown: { ...state.chatShown, [remoteBotId]: s2Raw.id },
      startingChat: {},
    }))
    openSession('running', useSessionsStore.getState().byId.running!.projectPath)

    Object.assign(window.kettu, {
      hosts: {
        ...originalHosts,
        request: (
          hostId: string,
          method: Parameters<typeof originalHosts.request>[1],
          params: Parameters<typeof originalHosts.request>[2],
        ) => {
          if (hostId === remoteHost && (method === 'bots.chats' || method === 'bots.list')) {
            return hostRequestSpy(hostId, method, params)
          }
          return originalHosts.request(hostId, method, params)
        },
      },
    })

    const reconnectList = deferred<{ bots: BotView[]; requests: []; channels: [] }>()
    hostRequestSpy.mockImplementation((_hostId, method) => {
      if (method === 'bots.chats') return Promise.reject(new Error('host disconnected'))
      if (method === 'bots.list') return reconnectList.promise
      return Promise.reject(new Error(`unexpected ${method}`))
    })

    const { container } = renderBotPage()
    await settle()
    const tracker = trackOpened()

    // While disconnected, opening the older chat fails cleanly without showing s2.
    act(() => openBotChat(remoteBotId, olderScoped))
    await settle()
    expect(container.querySelector('[data-bot-chat-load-failed]')).not.toBeNull()
    expect(shownBotChatSession(remoteBotId)).toBeNull()
    expect(tracker.opened).not.toContain(s2Scoped)
    expect(tracker.opened).not.toContain(mainScoped)

    // Host drops and reconnects, delivering a fresh bots.list containing the target chat.
    act(() => {
      botsHostClosed(remoteHost)
      botsHostOpened(remoteHost)
    })
    await act(async () => {
      reconnectList.resolve({
        bots: [
          {
            ...baseBot,
            id: 'release-bot',
            mainSessionId: 'bot-main',
            chats: [mainRaw, s2Raw, olderRaw],
            chatPage: remoteBot.chatPage,
          },
        ],
        requests: [],
        channels: [],
      })
      await reconnectList.promise
    })
    await settle()
    tracker.stop()

    expect(container.querySelector('[data-bot-chat-load-failed]')).toBeNull()
    expect(shownBotChatSession(remoteBotId)).toBe(olderScoped)
    expect(container.querySelector(`[data-card-session="${olderScoped}"]`)).not.toBeNull()
    expect(tracker.opened).not.toContain(s2Scoped)
    expect(tracker.opened).not.toContain(mainScoped)
    guard.expectNoCrash('disconnect and reconnect resolves failed load')
  })

  it('retries once automatically when a mid-flight Bot list sync discards the first bots.chats response', async () => {
    const s2 = makeBotChat('s2-chat', 's2-sess', 'Second previous chat', 150)
    const { bot, main } = seedPagedBot([s2])
    useBotsStore.setState((state) => ({ chatShown: { ...state.chatShown, [bot.id]: s2.id } }))
    const olderChat = makeBotChat('older-chat', 'older-sess', 'Older chat', 10)
    const first = deferred<{ chats: BotChat[]; before: null }>()
    const second = deferred<{ chats: BotChat[]; before: null }>()
    requestSpy
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)

    const { container } = renderBotPage()
    await settle()
    const tracker = trackOpened()

    act(() => openBotChat(bot.id, olderChat.sessionId))
    await settle()
    expect(requestSpy).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-bot-chat-loading]')).not.toBeNull()

    // List sync arrives mid-flight without olderChat, bumping listSeq so first reply is stale.
    act(() => {
      useBotsStore.getState().receiveBotList(
        {
          bots: [{ ...bot, chats: [main, s2] }],
          requests: [],
          channels: [],
        },
        null,
      )
    })

    await act(async () => {
      first.resolve({ chats: [olderChat], before: null })
      await first.promise
    })
    await settle()

    // Must retry automatically instead of failing immediately.
    expect(requestSpy).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[data-bot-chat-load-failed]')).toBeNull()
    expect(container.querySelector('[data-bot-chat-loading]')).not.toBeNull()

    await act(async () => {
      second.resolve({ chats: [olderChat], before: null })
      await second.promise
    })
    await settle()
    tracker.stop()

    expect(container.querySelector('[data-bot-chat-load-failed]')).toBeNull()
    expect(shownBotChatSession(bot.id)).toBe('older-sess')
    expect(container.querySelector('[data-card-session="older-sess"]')).not.toBeNull()
    expect(tracker.opened).not.toContain('s2-sess')
    expect(tracker.opened).not.toContain('bot-main')
    guard.expectNoCrash('auto retry after stale list sync')
  })

  it('shows retryable failure only when a second mid-flight list sync discards the retry too', async () => {
    const s2 = makeBotChat('s2-chat', 's2-sess', 'Second previous chat', 150)
    const { bot, main } = seedPagedBot([s2])
    useBotsStore.setState((state) => ({ chatShown: { ...state.chatShown, [bot.id]: s2.id } }))
    const toastSpy = vi.spyOn(toastMod, 'toast')
    const olderChat = makeBotChat('older-chat', 'older-sess', 'Older chat', 10)
    const first = deferred<{ chats: BotChat[]; before: null }>()
    const second = deferred<{ chats: BotChat[]; before: null }>()
    requestSpy
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)

    const { container } = renderBotPage()
    await settle()

    act(() => openBotChat(bot.id, olderChat.sessionId))
    await settle()
    expect(requestSpy).toHaveBeenCalledTimes(1)

    // First list sync discards attempt 1 -> automatic retry fires attempt 2.
    act(() => {
      useBotsStore
        .getState()
        .receiveBotList({ bots: [{ ...bot, chats: [main, s2] }], requests: [], channels: [] }, null)
    })
    await act(async () => {
      first.resolve({ chats: [olderChat], before: null })
      await first.promise
    })
    await settle()
    expect(requestSpy).toHaveBeenCalledTimes(2)

    // Second list sync discards attempt 2 -> now surfaces retryable failure (not missing toast).
    act(() => {
      useBotsStore
        .getState()
        .receiveBotList({ bots: [{ ...bot, chats: [main, s2] }], requests: [], channels: [] }, null)
    })
    await act(async () => {
      second.resolve({ chats: [olderChat], before: null })
      await second.promise
    })
    await settle()

    expect(requestSpy).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[data-bot-chat-load-failed]')).not.toBeNull()
    expect(toastSpy).not.toHaveBeenCalled()
    guard.expectNoCrash('fail after second stale list sync')
  })
})

describe('openBotChat unsaved guard ordering', () => {
  const originalAgents = window.kettu.agents
  const requestSpy = vi.fn<(method: string, params: unknown) => Promise<unknown>>()

  beforeEach(async () => {
    applyLanguage('en')
    seedStores()
    await settle()
    requestSpy.mockReset()
    Object.assign(window.kettu, {
      agents: {
        ...originalAgents,
        request: (
          method: Parameters<typeof originalAgents.request>[0],
          params: Parameters<typeof originalAgents.request>[1],
        ) => {
          if (method === 'bots.chats') return requestSpy(method, params)
          return originalAgents.request(method, params)
        },
      },
    })
  })

  afterEach(async () => {
    await answerUnsavedGuard('cancel')
    Object.assign(window.kettu, { agents: originalAgents })
    vi.restoreAllMocks()
    cleanup()
  })

  it.each(['main', 'settings'] as const)(
    'keeps the Bot on its previous chat when the user chooses to stay (%s guard)',
    async (scope) => {
      const baseBot = useBotsStore.getState().byId['release-bot']!
      const main = botChats(baseBot)[0]!
      const second = makeBotChat('second-chat', 'second-sess', 'Second chat', 200)
      useBotsStore.setState((s) => ({
        byId: { ...s.byId, [baseBot.id]: { ...baseBot, chats: [main, second] } },
        chatShown: { [baseBot.id]: main.id },
        loadingChat: {},
        startingChat: {},
      }))
      openSession('running', useSessionsStore.getState().byId.running!.projectPath)
      if (scope === 'settings') openSettings('general')

      let dirty = true
      const unregister = unsavedGuardController.register({
        id: `test-${scope}-guard`,
        scope,
        isDirty: () => dirty,
        getName: () => 'Unsaved work',
        save: () => false,
      })

      try {
        openBotChat(baseBot.id, second.sessionId)
        expect(unsavedGuardController.getSnapshot().pending).not.toBeNull()
        // Before the user decides, the Bot must stay on its previous chat.
        expect(useBotsStore.getState().chatShown[baseBot.id]).toBe(main.id)

        // User chooses "Stay" (cancel).
        await answerUnsavedGuard('cancel')
        expect(useBotsStore.getState().chatShown[baseBot.id]).toBe(main.id)
        expect(useViewStore.getState().main).toEqual({ kind: 'session', sessionId: 'running' })

        // Re-opening the Bot later lands on the original chat, not the cancelled target.
        dirty = false
        unsavedGuardController.notifyDirtyChange()
        openBot(baseBot.id)
        expect(useBotsStore.getState().chatShown[baseBot.id]).toBe(main.id)
        expect(shownBotChatSession(baseBot.id)).toBe(main.sessionId)

        // When dirty again and the user agrees to leave (discard), the Bot opens on the target chat.
        openSession('running', useSessionsStore.getState().byId.running!.projectPath)
        if (scope === 'settings') openSettings('general')
        dirty = true
        unsavedGuardController.notifyDirtyChange()

        openBotChat(baseBot.id, second.sessionId)
        expect(unsavedGuardController.getSnapshot().pending).not.toBeNull()
        expect(useBotsStore.getState().chatShown[baseBot.id]).toBe(main.id)

        await answerUnsavedGuard('discard')
        expect(useViewStore.getState().main).toEqual({ kind: 'bot', botId: baseBot.id })
        expect(useBotsStore.getState().chatShown[baseBot.id]).toBe(second.id)
      } finally {
        unregister()
      }
    },
  )

  it('does not start paging an older chat before the unsaved guard allows leaving', async () => {
    const baseBot = useBotsStore.getState().byId['release-bot']!
    const main = botChats(baseBot)[0]!
    useBotsStore.setState((s) => ({
      byId: {
        ...s.byId,
        [baseBot.id]: {
          ...baseBot,
          chats: [main],
          chatPage: {
            open: { total: 20, before: { at: 50, id: 'c050' } },
            archived: { total: 0, before: null },
            removed: [],
          },
        },
      },
      listSeq: { ...s.listSeq, '': (s.listSeq[''] ?? 0) + 1 },
      chatShown: { [baseBot.id]: main.id },
      loadingChat: {},
      startingChat: {},
    }))
    openSession('running', useSessionsStore.getState().byId.running!.projectPath)

    const unregister = unsavedGuardController.register({
      id: 'test-paging-guard',
      scope: 'main',
      isDirty: () => true,
      getName: () => 'Unsaved work',
      save: () => false,
    })

    try {
      openBotChat(baseBot.id, 'older-unloaded-sess')
      expect(unsavedGuardController.getSnapshot().pending).not.toBeNull()
      expect(useBotsStore.getState().loadingChat[baseBot.id]).toBeUndefined()
      expect(requestSpy).not.toHaveBeenCalled()

      await answerUnsavedGuard('cancel')
      expect(useBotsStore.getState().loadingChat[baseBot.id]).toBeUndefined()
      expect(useBotsStore.getState().chatShown[baseBot.id]).toBe(main.id)
      expect(requestSpy).not.toHaveBeenCalled()
    } finally {
      unregister()
    }
  })

  it.each(['openMemberSession', 'prefillCoordinatorAction'] as const)(
    'useSwarmContext %s guards navigation before switching Bot chat',
    async (action) => {
      const baseBot = useBotsStore.getState().byId['release-bot']!
      const main = botChats(baseBot)[0]!
      const second = makeBotChat('second-chat', 'second-sess', 'Second chat', 200)
      const baseMain = useSessionsStore.getState().byId['bot-main']!
      useSessionsStore.setState((state) => ({
        byId: {
          ...state.byId,
          'second-sess': {
            ...baseMain,
            id: 'second-sess',
            title: 'Second chat',
            origin: 'bot_main',
            bot: { botId: baseBot.id, role: 'main' },
            archivedAt: null,
            swarm: {
              swarmId: 'sw-1',
              title: 'Swarm',
              memberCount: 2,
              workingCount: 0,
              attentionCount: 0,
            } as unknown as NonNullable<(typeof baseMain)['swarm']>,
          },
        },
      }))
      useBotsStore.setState((state) => ({
        byId: { ...state.byId, [baseBot.id]: { ...baseBot, chats: [main, second] } },
        chatShown: { [baseBot.id]: main.id },
        loadingChat: {},
        startingChat: {},
      }))
      openSession('running', useSessionsStore.getState().byId.running!.projectPath)

      const unregister = unsavedGuardController.register({
        id: `test-swarm-${action}-guard`,
        scope: 'main',
        isDirty: () => true,
        getName: () => 'Unsaved work',
        save: () => false,
      })

      const { result } = renderHook(() => useSwarmContext('second-sess'))
      const trigger = () => {
        if (action === 'openMemberSession') {
          result.current.openMemberSession({
            name: 'coordinator',
            role: 'coordinator',
            sessionId: 'second-sess',
            conversationId: 'second-sess',
          })
        } else {
          result.current.prefillCoordinatorAction('kill', { name: 'worker-1', model: 'm1' })
        }
      }

      try {
        act(() => trigger())
        expect(unsavedGuardController.getSnapshot().pending).not.toBeNull()
        expect(useBotsStore.getState().chatShown[baseBot.id]).toBe(main.id)

        // Choosing Stay keeps the Bot on its previous chat.
        await answerUnsavedGuard('cancel')
        expect(useBotsStore.getState().chatShown[baseBot.id]).toBe(main.id)
        expect(useViewStore.getState().main).toEqual({ kind: 'session', sessionId: 'running' })

        // Choosing Discard switches to the Bot and selects the target chat.
        act(() => trigger())
        expect(unsavedGuardController.getSnapshot().pending).not.toBeNull()
        await answerUnsavedGuard('discard')
        expect(useViewStore.getState().main).toEqual({ kind: 'bot', botId: baseBot.id })
        expect(useBotsStore.getState().chatShown[baseBot.id]).toBe(second.id)
      } finally {
        unregister()
        clearDraft('second-sess')
      }
    },
  )
})
