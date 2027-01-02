import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotChat, BotView } from '@shared/bots'
import { botChats } from '@shared/bots'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import BotWorkbench from '@renderer/features/bots/bot-workbench'
import { openBotChat } from '@renderer/features/bots/open-bot-chat'
import { applyLanguage } from '@renderer/lib/i18n'
import { shownBotChatSession, useBotsStore } from '@renderer/stores/bots'
import { useSessionsStore } from '@renderer/stores/sessions'
import { answerUnsavedGuard, unsavedGuardController } from '@renderer/stores/unsaved-guard'
import { openBot, openSession, openSettings, shownBotId, useViewStore } from '@renderer/stores/view'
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

  afterEach(() => {
    Object.assign(window.kettu, { agents: originalAgents })
    vi.restoreAllMocks()
    cleanup()
    guard.restore()
  })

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
})
