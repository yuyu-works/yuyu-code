import { useLayoutEffect, useRef } from 'react'
import { botChatOfSession, resolveShownBotChatSession } from '@shared/bots'
import { selectBotChatSession } from '@renderer/features/bots/open-bot-chat'
import { useBotsStore } from '@renderer/stores/bots'
import { setInboxShownBot } from '@renderer/stores/view'
import type { InboxSenderRow } from './senders-model'

export function useInboxBotChat(sender: InboxSenderRow | null | undefined) {
  const bot = sender?.sender.kind === 'bot' ? sender.bot : null
  const chat = bot && botChatOfSession(bot, sender?.sessionId)
  const visible = sender?.latest ? !!chat : !!sender?.pendingDeliveries.length
  const botId = visible ? (bot?.id ?? null) : null
  const message = sender?.latest ? `${sender.key}\0${sender.latest.id}` : null
  const sessionId = chat && !chat.archived && !sender?.session?.archivedAt ? chat.sessionId : null
  const selected = useRef<string | null>(null)
  const shown = useBotsStore((s) => s.chatShown)

  // Publishing the Bot first would mark its previous chat read. Let later manual picks stand.
  useLayoutEffect(() => {
    if (selected.current === message) return
    selected.current = null
    if (!message || !botId || !sessionId) return
    selectBotChatSession(botId, sessionId)
    selected.current = message
  }, [message, botId, sessionId])
  useLayoutEffect(() => {
    setInboxShownBot(botId)
    return () => setInboxShownBot(null)
  }, [botId])

  return visible && bot
    ? { bot, shownSessionId: resolveShownBotChatSession(bot, shown) ?? bot.mainSessionId }
    : null
}
