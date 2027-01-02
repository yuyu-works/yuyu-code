import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { botChatOfSession, botChats, resolveShownBotChatSession, type BotView } from '@shared/bots'
import { botChatDraftId } from '@shared/sidebar-drafts'
import { selectBotChatSession } from '@renderer/features/bots/open-bot-chat'
import { botDraftId, draftedIds } from '@renderer/features/session/composer/drafts'
import { useBotsStore } from '@renderer/stores/bots'
import { setInboxShownBot } from '@renderer/stores/view'
import { isInboxItemSessionArchived, type InboxSenderRow } from './senders-model'
import { isTypingTarget } from './typing-target'

const releaseListeners = new Map<string, Set<() => void>>()

function botChatHasDraft(
  bot: BotView,
  shown: Readonly<Record<string, string>>,
  shownSessionId: string | null,
): boolean {
  const ids = draftedIds()
  if (shownSessionId) return ids.has(shownSessionId)
  const open = botChats(bot).filter((chat) => !chat.archived)
  const current = open.find((chat) => chat.id === shown[bot.id]) ?? open[0]
  const draftId = current ? botChatDraftId(bot.id, current) : botDraftId(bot.id)
  return ids.has(draftId)
}

export function inboxBotChat(
  sender: InboxSenderRow | null | undefined,
  shown = useBotsStore.getState().chatShown,
  options?: { keepCurrent?: boolean; onShowLatest?: () => void },
) {
  if (sender?.sender.kind !== 'bot' || !sender.bot) return null
  const bot = sender.bot
  const chat = botChatOfSession(bot, sender.sessionId)
  const sessionId =
    chat && !chat.archived && !isInboxItemSessionArchived(sender.session, sender.latest)
      ? chat.sessionId
      : null
  const keepCurrent = options?.keepCurrent === true && Boolean(sender.latest) && !sessionId
  if (sender.latest ? !sessionId && !keepCurrent : !sender.pendingDeliveries.length) return null
  const shownSessionId = resolveShownBotChatSession(bot, shown) ?? bot.mainSessionId
  const latestHidden = !!sender.latest && (!sessionId || sender.latest.sessionId !== shownSessionId)
  const showLatest = () => {
    if (!latestHidden) return
    if (sessionId) selectBotChatSession(bot.id, sessionId)
    else options?.onShowLatest?.()
  }
  return { bot, sessionId, shownSessionId, latestHidden, showLatest }
}

/** Shows the sender's latest chat or releases a held Bot chat so the latest message can open. */
export function showLatestInboxBotChat(sender: InboxSenderRow): void {
  const active = inboxBotChat(sender)
  if (active) {
    active.showLatest()
    return
  }
  const listeners = releaseListeners.get(sender.key)
  if (!listeners) return
  for (const release of [...listeners]) release()
}

interface HeldInboxBotState {
  row: string
  botId: string
  message: string | undefined
  keptMessage: string | null
}

export function useInboxBotChat(sender: InboxSenderRow | null | undefined) {
  const shown = useBotsStore((s) => s.chatShown)
  const [held, setHeld] = useState<HeldInboxBotState | null>(null)
  const release = useCallback(() => setHeld(null), [])
  const row = sender?.key ?? null
  const bot = sender?.sender.kind === 'bot' ? sender.bot : null
  const message = sender?.latest?.id
  const natural = inboxBotChat(sender, shown)

  let active = natural
  let nextHeld = held
  if (natural && row) {
    if (
      !held ||
      held.row !== row ||
      held.botId !== natural.bot.id ||
      held.message !== message ||
      held.keptMessage !== null
    ) {
      nextHeld = { row, botId: natural.bot.id, message, keptMessage: null }
    }
  } else if (!row || !bot || !sender?.latest) {
    nextHeld = null
  } else {
    const sameBotRow = held !== null && held.row === row && held.botId === bot.id
    if (!sameBotRow) {
      nextHeld = null
    } else if (held.keptMessage !== null && held.keptMessage === message) {
      active = inboxBotChat(sender, shown, { keepCurrent: true, onShowLatest: release })
    } else if (held.message !== message) {
      const shownSessionId = resolveShownBotChatSession(bot, shown) ?? bot.mainSessionId
      if (isTypingTarget(document.activeElement) || botChatHasDraft(bot, shown, shownSessionId)) {
        nextHeld = { row, botId: bot.id, message, keptMessage: message ?? null }
        active = inboxBotChat(sender, shown, { keepCurrent: true, onShowLatest: release })
      } else {
        nextHeld = null
      }
    } else {
      nextHeld = null
    }
  }
  if (nextHeld !== held) setHeld(nextHeld)

  useEffect(() => {
    if (!row) return
    let listeners = releaseListeners.get(row)
    if (!listeners) {
      listeners = new Set()
      releaseListeners.set(row, listeners)
    }
    listeners.add(release)
    return () => {
      listeners.delete(release)
      if (listeners.size === 0) releaseListeners.delete(row)
    }
  }, [row, release])

  const botId = active?.bot.id ?? null
  const sessionId = active?.sessionId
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
