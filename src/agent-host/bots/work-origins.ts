import {
  botChatOfSession,
  isBotOutsideChat,
  type Bot,
  type BotChat,
  type BotRequestSource,
} from '@shared/bots'
import { isOwnerBotSource } from '@shared/bot-grants'
import type { ThreadEntry } from '@shared/thread'
import { isTurnOrigin, type TurnOrigin } from '../turn-origin'

/** The least trusted a turn in the chat is: a group's holds someone else's text. */
export function originOfChat(chat: BotChat): TurnOrigin {
  if (chat.kind !== 'channel') return 'owner'
  return isBotOutsideChat(chat) ? 'outside' : 'owner_channel'
}

/** The least trusted work of `source` is, as far as the source and the chat it names still tell. */
export function originOfSource(bot: Bot | undefined, source: BotRequestSource): TurnOrigin {
  if (!isOwnerBotSource(source.kind) && source.kind !== 'handoff') return 'outside'
  const chat = bot ? botChatOfSession(bot, source.sessionId) : null
  return chat ? originOfChat(chat) : 'owner'
}

/**
 * A remote session's waiting entries, those it says run in Full access and what it has received by
 * then, undefined when it does not say; null when malformed.
 */
export function remoteWorkRequests(data: unknown): {
  entries: ThreadEntry[]
  fullAccess: ReadonlySet<unknown>
  received: TurnOrigin | undefined
} | null {
  if (Array.isArray(data)) {
    return { entries: data as ThreadEntry[], fullAccess: new Set(), received: undefined }
  }
  if (typeof data !== 'object' || data === null) return null
  const { entries, fullAccess, received } = data as {
    entries?: unknown
    fullAccess?: unknown
    received?: unknown
  }
  if (!Array.isArray(entries)) return null
  return {
    entries: entries as ThreadEntry[],
    fullAccess: new Set(Array.isArray(fullAccess) ? fullAccess : []),
    received: isTurnOrigin(received) ? received : undefined,
  }
}
