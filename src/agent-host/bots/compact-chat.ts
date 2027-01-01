import { botChatOfSession, botChats, isBotDefaultChat, type Bot, type BotChat } from '@shared/bots'

export interface CompactChat {
  main: boolean
  chatId: string
  workspace: string
}

/** A prepared chat may not have its session id yet. */
export function contextChat(bot: Bot, sessionId?: string, chatId?: string): BotChat | null {
  return (
    botChatOfSession(bot, sessionId) ??
    (chatId
      ? (botChats(bot).find(
          (item) => item.id === chatId && (item.sessionId === null || item.sessionId === sessionId),
        ) ?? null)
      : null)
  )
}

export function compactChat(bot: Bot, chat: BotChat | null, workspace: string): CompactChat | null {
  if (!chat || chat.archived || chat.kind === 'channel' || chat.external) return null
  return { main: isBotDefaultChat(bot, chat), chatId: chat.id, workspace }
}
