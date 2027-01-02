// Verifies what `bootstrap()` subscriptions actually send in `sessions.show({ opened })` when
// switching Bot chats manually versus when a blank chat disappears and falls back automatically.

import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import type { BotChat, BotView } from '@shared/bots'
import { DEFAULT_SETTINGS } from '@shared/settings'

type Page = Record<PropertyKey, unknown>

interface ShowCall {
  sessionIds: string[]
  opened?: string[]
  focused?: boolean
}

function makeChat(
  id: string,
  sessionId: string | null,
  kind: 'main' | 'user' = 'user',
  updatedAt = 100,
): BotChat {
  return {
    id,
    kind,
    sessionId,
    title: id,
    archived: false,
    createdAt: updatedAt,
    updatedAt,
  }
}

function makeBot(id: string, chats: BotChat[], mainSessionId: string | null): BotView {
  return {
    id,
    name: id,
    handle: id,
    mainSessionId,
    defaultChatId: chats[0]?.id ?? 'main',
    createdAt: 1,
    chats,
  } as unknown as BotView
}

describe('bootstrap Bot chat opened subscription', () => {
  let showCalls: ShowCall[] = []
  let markUnreadCalls: Array<{ sessionId: string; unread: boolean }> = []
  let ChatStrip!: typeof import('@renderer/features/bots/bot-chat-strip').ChatStrip
  let BotSubChatRow!: typeof import('@renderer/features/sidebar/bot-chat-row').BotSubChatRow
  let TooltipProvider!: typeof import('@renderer/components/ui/tooltip').TooltipProvider
  let useBotsStore!: typeof import('@renderer/stores/bots').useBotsStore
  let useSessionsStore!: typeof import('@renderer/stores/sessions').useSessionsStore
  let openBot!: typeof import('@renderer/stores/view').openBot
  let openSession!: typeof import('@renderer/stores/view').openSession
  let baseSummary!: SessionSummary

  const settled = () =>
    act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

  function seedSession(id: string, botId: string, manualUnread = false): SessionSummary {
    return {
      ...baseSummary,
      id,
      title: id,
      origin: 'bot_main',
      bot: { botId, role: 'main' },
      status: 'ready',
      attention: manualUnread ? 'unread' : 'none',
      manualUnread: manualUnread ? true : undefined,
      archivedAt: null,
    }
  }

  beforeAll(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const page = window.kettu as unknown as Page
    const part = (name: string, own: Page): unknown =>
      new Proxy(own, {
        get: (known, key) => (key in known ? known[key] : (page[name] as Page)[key]),
      })
    const own: Page = {
      client: 'desktop',
      agents: part('agents', {
        request: (method: string, params: unknown) => {
          if (method === 'sessions.show') {
            showCalls.push(params as ShowCall)
            return Promise.resolve(undefined)
          }
          if (method === 'sessions.markUnread') {
            markUnreadCalls.push(params as { sessionId: string; unread: boolean })
            return Promise.resolve(undefined)
          }
          if (method === 'sessions.list') return Promise.resolve([])
          if (method === 'projects.list') return Promise.resolve([])
          if (method === 'projects.noProject') return Promise.resolve(null)
          if (method === 'reminders.list') return Promise.resolve({ reminders: [] })
          return Promise.reject(new Error(`No ${method} here`))
        },
        onEvent: () => () => {},
      }),
      hosts: part('hosts', {
        status: () =>
          Promise.resolve({
            self: { hostId: 'self', deviceId: 'dev-1', name: 'Local' },
            hosts: [],
          }),
        request: (_hostId: string, method: string) =>
          Promise.reject(new Error(`No ${method} here`)),
        onSession: () => () => {},
      }),
      settings: part('settings', {
        get: () => Promise.resolve(structuredClone(DEFAULT_SETTINGS)),
      }),
      app: part('app', { onCommand: () => () => {} }),
    }
    Object.defineProperty(window, 'kettu', {
      configurable: true,
      value: new Proxy(page, { get: (_, key) => (key in own ? own[key] : page[key]) }),
    })

    const { seedStores } = await import('./fixtures')
    const botsMod = await import('@renderer/stores/bots')
    const sessionsMod = await import('@renderer/stores/sessions')
    const viewMod = await import('@renderer/stores/view')
    const { bootstrap } = await import('@renderer/app/bootstrap')
    const stripMod = await import('@renderer/features/bots/bot-chat-strip')
    const rowMod = await import('@renderer/features/sidebar/bot-chat-row')
    const tooltipMod = await import('@renderer/components/ui/tooltip')

    ChatStrip = stripMod.ChatStrip
    BotSubChatRow = rowMod.BotSubChatRow
    TooltipProvider = tooltipMod.TooltipProvider
    useBotsStore = botsMod.useBotsStore
    useSessionsStore = sessionsMod.useSessionsStore
    openBot = viewMod.openBot
    openSession = viewMod.openSession

    seedStores()
    await Promise.resolve()
    baseSummary = useSessionsStore.getState().byId['running']!
    void bootstrap()
    await vi.waitFor(() => expect(viewMod.useViewStore.getState().main.kind).not.toBe('launch'))
    await settled()
  }, 60_000)

  afterAll(() => {
    vi.restoreAllMocks()
  })

  beforeEach(async () => {
    cleanup()
    act(() => {
      openSession('running', baseSummary.projectPath)
    })
    await settled()
    showCalls = []
    markUnreadCalls = []
  })

  const openedReceived = (): string[] => showCalls.flatMap((call) => call.opened ?? [])

  it('does not count auto-fallback to an old chat as opened when a blank new chat disappears', async () => {
    const oldChat = makeChat('old-chat', 'bot-sess-old', 'main', 100)
    const blankChat = makeChat('blank-chat', null, 'user', 200)
    const withBlank = makeBot('bot-a', [oldChat, blankChat], oldChat.sessionId)
    const withoutBlank = makeBot('bot-a', [oldChat], oldChat.sessionId)

    act(() => {
      useSessionsStore.setState((s) => ({
        byId: { ...s.byId, 'bot-sess-old': seedSession('bot-sess-old', 'bot-a', true) },
      }))
      useBotsStore.setState((s) => ({
        byId: { ...s.byId, 'bot-a': withBlank },
        homes: { ...s.homes, 'bot-a': null },
        chatShown: { ...s.chatShown, 'bot-a': blankChat.id },
        startingChat: {},
        loadingChat: {},
      }))
      openBot('bot-a')
    })
    await settled()
    expect(openedReceived()).toEqual([])
    expect(useSessionsStore.getState().byId['bot-sess-old']?.manualUnread).toBe(true)

    showCalls = []
    // Blank chat disappears from the host snapshot -> store automatically falls back to old-chat.
    act(() => {
      useBotsStore.getState().receiveBot(withoutBlank, null, { pushed: true })
    })
    await settled()

    expect(useBotsStore.getState().chatShown['bot-a']).toBe('old-chat')
    expect(openedReceived()).toEqual([])
    expect(useSessionsStore.getState().byId['bot-sess-old']?.manualUnread).toBe(true)
    expect(useSessionsStore.getState().byId['bot-sess-old']?.attention).toBe('unread')
  })

  it('counts manually clicking an existing chat from a blank new chat as opened', async () => {
    const oldChat = makeChat('old-chat', 'bot-sess-old', 'main', 100)
    const blankChat = makeChat('blank-chat', null, 'user', 200)
    const botA = makeBot('bot-a', [oldChat, blankChat], oldChat.sessionId)

    act(() => {
      useSessionsStore.setState((s) => ({
        byId: { ...s.byId, 'bot-sess-old': seedSession('bot-sess-old', 'bot-a', true) },
      }))
      useBotsStore.setState((s) => ({
        byId: { ...s.byId, 'bot-a': botA },
        homes: { ...s.homes, 'bot-a': null },
        chatShown: { ...s.chatShown, 'bot-a': blankChat.id },
        startingChat: {},
        loadingChat: {},
      }))
      openBot('bot-a')
    })
    await settled()
    showCalls = []

    // User clicks old-chat while blank-chat still exists.
    act(() => {
      useBotsStore.getState().showChat('bot-a', oldChat.id)
    })
    await settled()

    expect(openedReceived()).toEqual(['bot-sess-old'])
    expect(useSessionsStore.getState().byId['bot-sess-old']?.manualUnread).toBeFalsy()
    expect(useSessionsStore.getState().byId['bot-sess-old']?.attention).toBe('none')
  })

  it('does not count a Bot chat as opened when the Bot list just loads, but counts switching Bots or chats', async () => {
    const chat1 = makeChat('chat-1', 'bot-sess-1', 'main', 100)
    const chat2 = makeChat('chat-2', 'bot-sess-2', 'user', 200)
    const chatB = makeChat('chat-b', 'bot-sess-b', 'main', 100)
    const botLoad = makeBot('bot-load', [chat1, chat2], chat1.sessionId)
    const botB = makeBot('bot-b', [chatB], chatB.sessionId)

    act(() => {
      useSessionsStore.setState((s) => ({
        byId: {
          ...s.byId,
          'bot-sess-1': seedSession('bot-sess-1', 'bot-load', true),
          'bot-sess-2': seedSession('bot-sess-2', 'bot-load', true),
          'bot-sess-b': seedSession('bot-sess-b', 'bot-b', true),
        },
      }))
      useBotsStore.setState((s) => {
        const byId: Record<string, BotView> = { ...s.byId, 'bot-b': botB }
        delete byId['bot-load']
        return { byId, homes: { ...s.homes, 'bot-b': null }, startingChat: {}, loadingChat: {} }
      })
      openBot('bot-load')
    })
    await settled()
    showCalls = []

    // Bot list finishes loading while the user is already viewing bot-load.
    act(() => {
      useBotsStore.getState().receiveBot(botLoad, null)
    })
    await settled()
    expect(openedReceived()).toEqual([])
    expect(useSessionsStore.getState().byId['bot-sess-1']?.manualUnread).toBe(true)

    // User clicks another chat on the same Bot -> counts as opened.
    showCalls = []
    act(() => {
      useBotsStore.getState().showChat('bot-load', chat2.id)
    })
    await settled()
    expect(openedReceived()).toEqual(['bot-sess-2'])
    expect(useSessionsStore.getState().byId['bot-sess-2']?.manualUnread).toBeFalsy()

    // User switches to another Bot -> counts as opened.
    showCalls = []
    act(() => {
      openBot('bot-b')
    })
    await settled()
    expect(openedReceived()).toEqual(['bot-sess-b'])
    expect(useSessionsStore.getState().byId['bot-sess-b']?.manualUnread).toBeFalsy()
  })
  it('preserves manual unread when receiveBotList removes a blank chat and falls back to an old chat', async () => {
    const oldChat = makeChat('old-chat', 'bot-sess-old', 'main', 100)
    const blankChat = makeChat('blank-chat', null, 'user', 200)
    const withBlank = makeBot('bot-list', [oldChat, blankChat], oldChat.sessionId)
    const withoutBlank = makeBot('bot-list', [oldChat], oldChat.sessionId)

    act(() => {
      useSessionsStore.setState((s) => ({
        byId: { ...s.byId, 'bot-sess-old': seedSession('bot-sess-old', 'bot-list', true) },
      }))
      useBotsStore.setState((s) => ({
        byId: { ...s.byId, 'bot-list': withBlank },
        homes: { ...s.homes, 'bot-list': null },
        chatShown: { ...s.chatShown, 'bot-list': blankChat.id },
        startingChat: {},
        loadingChat: {},
      }))
      openBot('bot-list')
    })
    await settled()
    showCalls = []

    act(() => {
      useBotsStore
        .getState()
        .receiveBotList({ bots: [withoutBlank], requests: [], channels: [] }, null)
    })
    await settled()

    expect(useBotsStore.getState().chatShown['bot-list']).toBe('old-chat')
    expect(openedReceived()).toEqual([])
    expect(useSessionsStore.getState().byId['bot-sess-old']?.manualUnread).toBe(true)
    expect(useSessionsStore.getState().byId['bot-sess-old']?.attention).toBe('unread')
  })

  it('clears manual unread when the user clicks the tab of an auto-revealed chat in ChatStrip', async () => {
    const oldChat = makeChat('old-chat', 'bot-sess-old', 'main', 100)
    const otherChat = makeChat('other-chat', 'bot-sess-other', 'user', 150)
    const blankChat = makeChat('blank-chat', null, 'user', 200)
    const withBlank = makeBot('bot-tab', [oldChat, otherChat, blankChat], oldChat.sessionId)
    const withoutBlank = makeBot('bot-tab', [oldChat, otherChat], oldChat.sessionId)

    act(() => {
      useSessionsStore.setState((s) => ({
        byId: {
          ...s.byId,
          'bot-sess-old': seedSession('bot-sess-old', 'bot-tab', true),
          'bot-sess-other': seedSession('bot-sess-other', 'bot-tab', false),
        },
      }))
      useBotsStore.setState((s) => ({
        byId: { ...s.byId, 'bot-tab': withBlank },
        homes: { ...s.homes, 'bot-tab': null },
        chatShown: { ...s.chatShown, 'bot-tab': blankChat.id },
        startingChat: {},
        loadingChat: {},
      }))
      openBot('bot-tab')
    })
    await settled()
    showCalls = []
    markUnreadCalls = []

    // Blank chat disappears -> auto-falls back to old-chat while preserving manual unread.
    act(() => {
      useBotsStore.getState().receiveBot(withoutBlank, null, { pushed: true })
    })
    await settled()
    expect(useBotsStore.getState().chatShown['bot-tab']).toBe(oldChat.id)
    expect(useSessionsStore.getState().byId['bot-sess-old']?.manualUnread).toBe(true)
    expect(markUnreadCalls).toEqual([])

    const { container } = render(
      <TooltipProvider>
        <ChatStrip bot={withoutBlank} chats={[oldChat, otherChat]} shown={oldChat} />
      </TooltipProvider>,
    )
    await settled()

    const oldTab = container.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')
    expect(oldTab).not.toBeNull()
    fireEvent.click(oldTab!)
    await settled()

    expect(markUnreadCalls).toEqual([{ sessionId: 'bot-sess-old', unread: false }])
    expect(useSessionsStore.getState().byId['bot-sess-old']?.manualUnread).toBeFalsy()
    expect(useSessionsStore.getState().byId['bot-sess-old']?.attention).toBe('none')
  })

  it('clears manual unread when the user clicks the sidebar chat row of an auto-revealed chat', async () => {
    const oldChat = makeChat('old-chat', 'bot-sess-old', 'main', 100)
    const blankChat = makeChat('blank-chat', null, 'user', 200)
    const withBlank = makeBot('bot-row', [oldChat, blankChat], oldChat.sessionId)
    const withoutBlank = makeBot('bot-row', [oldChat], oldChat.sessionId)

    act(() => {
      useSessionsStore.setState((s) => ({
        byId: { ...s.byId, 'bot-sess-old': seedSession('bot-sess-old', 'bot-row', true) },
      }))
      useBotsStore.setState((s) => ({
        byId: { ...s.byId, 'bot-row': withBlank },
        homes: { ...s.homes, 'bot-row': null },
        chatShown: { ...s.chatShown, 'bot-row': blankChat.id },
        startingChat: {},
        loadingChat: {},
      }))
      openBot('bot-row')
    })
    await settled()
    showCalls = []
    markUnreadCalls = []

    act(() => {
      useBotsStore.getState().receiveBot(withoutBlank, null, { pushed: true })
    })
    await settled()
    expect(useSessionsStore.getState().byId['bot-sess-old']?.manualUnread).toBe(true)
    expect(markUnreadCalls).toEqual([])

    const summary = useSessionsStore.getState().byId['bot-sess-old']!
    const { container } = render(
      <TooltipProvider>
        <BotSubChatRow
          botId="bot-row"
          agentId="codex"
          hostId={null}
          chat={oldChat}
          summary={summary}
          title="Old chat"
          isDefault={true}
          last={true}
          treeLeft="12px"
          openChatCount={1}
          away={false}
          selected={true}
          isWaiting={false}
          isWorking={false}
          isUnread={true}
          at={100}
          channelView={undefined}
          onRename={() => {}}
          onSetDefault={() => {}}
          onArchive={() => {}}
          onRequestDelete={() => {}}
        />
      </TooltipProvider>,
    )
    await settled()

    const rowBtn = container.querySelector<HTMLButtonElement>('[data-sidebar-row]')
    expect(rowBtn).not.toBeNull()
    fireEvent.click(rowBtn!)
    await settled()

    expect(markUnreadCalls).toEqual([{ sessionId: 'bot-sess-old', unread: false }])
    expect(useSessionsStore.getState().byId['bot-sess-old']?.manualUnread).toBeFalsy()
    expect(useSessionsStore.getState().byId['bot-sess-old']?.attention).toBe('none')
  })
})
