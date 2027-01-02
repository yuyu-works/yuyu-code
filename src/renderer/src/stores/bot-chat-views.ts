// How a Bot's chats in this window follow the views its host sends, which carry only some of them.

import { isBotChatLeftOut } from '@shared/bot-paging'
import { botChatOfSession, botChats, type BotView } from '@shared/bots'

/** Older chat currently being paged in for a Bot before switching its page onto it. */
export interface BotChatLoadState {
  sessionId: string
  status: 'loading' | 'failed'
  error?: string
  seq: number
}

/**
 * A view from a fresh list, which starts a Bot's chats over, with the chat its page shows kept
 * when the view only leaves it out for its age.
 */
export function keepShownBotChat(
  prev: BotView | undefined,
  next: BotView,
  shownId: string | undefined,
): BotView {
  if (!shownId || !next.chats || next.chats.some((chat) => chat.id === shownId)) return next
  const shown = prev?.chats?.find((chat) => chat.id === shownId)
  return shown && isBotChatLeftOut(shown, next) ? { ...next, chats: [...next.chats, shown] } : next
}

/** The chat a Bot's page shows once the picked one was archived or left: the first open one. */
export function shownBotChatAfter(bot: BotView, shownId: string): string | undefined {
  const chats = botChats(bot)
  const open = chats.filter((chat) => !chat.archived)
  if (open.some((chat) => chat.id === shownId)) return shownId
  return (open[0] ?? chats[0])?.id
}

/** A Bot's chats before its view changed, without the unsent ones the new view leaves out. */
export function botChatsBefore(prev: BotView, next: BotView): BotView['chats'] {
  const sent = new Set(next.chats?.map((chat) => chat.id))
  return botChats(prev).filter(
    (chat) => chat.sessionId !== null || sent.has(chat.id) || !isBotChatLeftOut(chat, next),
  )
}

let loadingChatSeq = 0

export function nextBotChatLoadSeq(): number {
  return ++loadingChatSeq
}

export function dropBotKeys<T>(map: Record<string, T>, ids: Iterable<string>): Record<string, T> {
  let next = map
  for (const id of ids) {
    if (id in next) {
      if (next === map) next = { ...map }
      delete next[id]
    }
  }
  return next
}

export function failBotChatLoad(
  map: Record<string, BotChatLoadState>,
  botId: string,
  seq: number,
  error?: string,
): Record<string, BotChatLoadState> {
  const cur = map[botId]
  if (!cur || cur.seq !== seq) return map
  return { ...map, [botId]: { ...cur, status: 'failed', error } }
}

export function clearBotChatLoad(
  map: Record<string, BotChatLoadState>,
  botId: string,
  seq?: number,
): Record<string, BotChatLoadState> {
  const cur = map[botId]
  if (!cur || (seq !== undefined && cur.seq !== seq)) return map
  return dropBotKeys(map, [botId])
}

/** The open chat and its session currently shown on `botId`'s page, matching `BotWorkbench`. */
export function shownBotChat(
  state: {
    byId: Record<string, BotView>
    chatShown?: Record<string, string>
    startingChat?: Record<string, true>
    loadingChat?: Record<string, BotChatLoadState>
  },
  botId: string | null,
): { chatId: string | null; sessionId: string | null; read: boolean } {
  if (botId === null) return { chatId: null, sessionId: null, read: false }
  const bot = state.byId[botId]
  if (!bot) return { chatId: null, sessionId: null, read: false }
  if (state.startingChat?.[bot.id] || state.loadingChat?.[bot.id]) {
    return { chatId: null, sessionId: null, read: true }
  }
  const openChats = botChats(bot).filter((item) => !item.archived)
  const shownId = state.chatShown?.[bot.id]
  const active =
    (shownId ? openChats.find((item) => item.id === shownId) : undefined) ?? openChats[0]
  return {
    chatId: active?.id ?? null,
    sessionId: active ? active.sessionId : (bot.mainSessionId ?? null),
    read: true,
  }
}

/**
 * Updates `chatShown` and `loadingChat` for `bot` after a fresh Bot view or list arrives:
 * falls back if the shown chat left/archived, and resolves any pending or failed older-chat load
 * whose target chat is now present and unarchived.
 */
export function reconcileBotChatState(
  bot: BotView,
  chatShown: Record<string, string>,
  loadingChat: Record<string, BotChatLoadState>,
): { chatShown: Record<string, string>; loadingChat: Record<string, BotChatLoadState> } {
  let nextShown = chatShown
  let nextLoad = loadingChat
  const prevShownId = chatShown[bot.id]
  if (prevShownId !== undefined) {
    const fallbackId = shownBotChatAfter(bot, prevShownId)
    if (fallbackId !== prevShownId) {
      nextShown = { ...chatShown }
      if (fallbackId !== undefined) nextShown[bot.id] = fallbackId
      else delete nextShown[bot.id]
    }
  }
  const load = loadingChat[bot.id]
  if (load) {
    const found = botChatOfSession(bot, load.sessionId)
    if (found && !found.archived) {
      if (nextShown[bot.id] !== found.id) {
        if (nextShown === chatShown) nextShown = { ...nextShown }
        nextShown[bot.id] = found.id
      }
      nextLoad = dropBotKeys(loadingChat, [bot.id])
    }
  }
  return { chatShown: nextShown, loadingChat: nextLoad }
}
