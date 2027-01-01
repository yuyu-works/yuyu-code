import { useLayoutEffect, useRef } from 'react'
import { botChatOfSession, resolveShownBotChatSession } from '@shared/bots'
import { selectBotChatSession } from '@renderer/features/bots/open-bot-chat'
import { useBotsStore } from '@renderer/stores/bots'
import { setInboxShownBot } from '@renderer/stores/view'
import { isInboxItemSessionArchived, type InboxSenderRow } from './senders-model'
import { isTypingTarget } from './typing-target'

export function useInboxBotChat(sender: InboxSenderRow | null | undefined) {
  const bot = sender?.sender.kind === 'bot' ? sender.bot : null
  const chat = bot && botChatOfSession(bot, sender?.sessionId)
  const sessionId =
    chat && !chat.archived && !isInboxItemSessionArchived(sender?.session, sender?.latest)
      ? chat.sessionId
      : null
  const visible = sender?.latest ? !!sessionId : !!sender?.pendingDeliveries.length
  const botId = visible ? (bot?.id ?? null) : null
  const row = sender?.key
  const message = sender?.latest?.id
  const selected = useRef<{ row: string; message?: string } | null>(null)
  const shown = useBotsStore((s) => s.chatShown)

  // Publishing the Bot first would mark its previous chat read. Let later manual picks stand.
  useLayoutEffect(() => {
    const sameRow = selected.current?.row === row
    if (!row || !message || !botId || !sessionId) {
      selected.current = row ? { row } : null
      return
    }
    if (sameRow && selected.current?.message === message) return
    selected.current = { row, message }
    // Replacing the chat remounts its editor. Leave the draft and focus alone on arrival.
    if (sameRow && isTypingTarget(document.activeElement)) return
    selectBotChatSession(botId, sessionId)
  }, [row, message, botId, sessionId])
  useLayoutEffect(() => {
    setInboxShownBot(botId)
    return () => setInboxShownBot(null)
  }, [botId])

  if (!visible || !bot) return null
  const shownSessionId = resolveShownBotChatSession(bot, shown) ?? bot.mainSessionId
  const latestHidden = !!sender?.latest && sender.latest.sessionId !== shownSessionId
  return { bot, shownSessionId, latestHidden }
}
