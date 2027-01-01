import { useLayoutEffect, useRef } from 'react'
import { botChatOfSession, resolveShownBotChatSession } from '@shared/bots'
import { selectBotChatSession } from '@renderer/features/bots/open-bot-chat'
import { useBotsStore } from '@renderer/stores/bots'
import { setInboxShownBot } from '@renderer/stores/view'
import { isInboxItemSessionArchived, type InboxSenderRow } from './senders-model'
import { isTypingTarget } from './typing-target'

export function inboxBotChat(
  sender: InboxSenderRow | null | undefined,
  shown = useBotsStore.getState().chatShown,
) {
  if (sender?.sender.kind !== 'bot' || !sender.bot) return null
  const bot = sender.bot
  const chat = botChatOfSession(bot, sender.sessionId)
  const sessionId =
    chat && !chat.archived && !isInboxItemSessionArchived(sender.session, sender.latest)
      ? chat.sessionId
      : null
  if (sender.latest ? !sessionId : !sender.pendingDeliveries.length) return null
  const shownSessionId = resolveShownBotChatSession(bot, shown) ?? bot.mainSessionId
  const latestHidden = !!sender.latest && sender.latest.sessionId !== shownSessionId
  const showLatest = () => {
    if (latestHidden) selectBotChatSession(bot.id, sessionId)
  }
  return { bot, sessionId, shownSessionId, latestHidden, showLatest }
}

export function useInboxBotChat(sender: InboxSenderRow | null | undefined) {
  const shown = useBotsStore((s) => s.chatShown)
  const active = inboxBotChat(sender, shown)
  const botId = active?.bot.id ?? null
  const sessionId = active?.sessionId
  const row = sender?.key
  const message = sender?.latest?.id
  const selected = useRef<{ row: string; message?: string } | null>(null)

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

  return active
}
