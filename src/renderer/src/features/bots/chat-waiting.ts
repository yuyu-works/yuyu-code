// Resolves what a waiting Bot chat card shows by reading from the shared inbox requests store.

import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import type { SessionSummary } from '@shared/agent-host'
import { isBotRequestAwaitingApproval, type BotView } from '@shared/bots'
import { parseJsonToolInput } from '@shared/mcp-call'
import type { InboxEntryItem, InboxSuggestionItem } from '@renderer/features/overview/inbox-model'
import type { OverviewRow } from '@renderer/features/overview/model'
import { useInboxRequests } from '@renderer/features/overview/use-inbox-requests'
import { useBotsStore } from '@renderer/stores/bots'

export interface ChatWaitingDisplay {
  title: string
  tooltip: string
  hasContent: boolean
  moreCount: number
}

type WaitingItem = InboxEntryItem | InboxSuggestionItem

const NO_ROWS: readonly OverviewRow[] = []
const NO_SESSIONS: readonly SessionSummary[] = []
const CLOSING = /["')\]”’」』）】]/
const CJK_END = /[。？！]/
const ASCII_END = /[.?!]/

function firstSentence(text: string): string {
  const first =
    text
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .find(Boolean) ?? ''
  if (!first) return ''
  const line = first.replace(/^(?:\d+[.)]|[-*+])\s+/, '').trim() || first
  for (let i = 0; i < line.length; i++) {
    const cjk = CJK_END.test(line[i]!)
    if (!cjk && !ASCII_END.test(line[i]!)) continue
    let end = i + 1
    while (
      end < line.length &&
      ((cjk ? CJK_END : ASCII_END).test(line[end]!) || CLOSING.test(line[end]!))
    ) {
      end++
    }
    if (cjk || end === line.length || /\s/.test(line[end]!)) return line.slice(0, end)
  }
  return line
}

function waitingText(item: WaitingItem): { title: string; tooltip: string } {
  if (item.source === 'entry') {
    const { entry } = item
    if ((entry.kind === 'tool' || entry.kind === 'bot_work_request') && entry.permission) {
      const { permission } = entry
      if (permission.plan) {
        return { title: firstSentence(item.title) || item.title, tooltip: item.title }
      }
      const prompt = permission.elicitation
        ? permission.elicitation.message
        : permission.questions || (entry.kind === 'tool' && entry.question !== undefined)
          ? (permission.questions?.[0]?.question ??
            (entry.kind === 'tool' ? entry.question : undefined))
          : null
      if (prompt !== null) {
        const raw = prompt?.trim()
        return raw
          ? { title: firstSentence(raw) || item.title, tooltip: raw }
          : { title: item.title, tooltip: item.title }
      }
      const isCommand =
        entry.toolKind === 'execute' || (entry.toolKind === 'delete' && !entry.locations[0]?.path)
      if (isCommand && entry.rawInput?.trim() && parseJsonToolInput(entry.rawInput) === null) {
        return { title: item.title, tooltip: entry.rawInput.trim() }
      }
    } else if (entry.kind === 'ssh_exec' && entry.command.trim()) {
      return { title: item.title, tooltip: entry.command.trim() }
    }
  }
  return { title: item.title, tooltip: item.title }
}

/**
 * Resolves the title, hover tooltip, and remaining count for a waiting Bot chat card from the
 * shared inbox requests store. Falls back to `fallbackTitle` when offline or not yet loaded.
 */
export function useChatWaitingDisplay(
  bot: BotView,
  summary: SessionSummary,
  fallbackTitle: string,
  offline?: string | null,
): ChatWaitingDisplay {
  const { i18n } = useTranslation('bots')
  const sessions = useMemo(() => (offline ? NO_SESSIONS : [summary]), [offline, summary])
  const requests = useInboxRequests(NO_ROWS, i18n.language, sessions)
  const excludedRequestEntryIds = useBotsStore(
    useShallow((s) => {
      const ids: string[] = []
      for (const req of Object.values(s.requestsById)) {
        if (
          req.archivedAt === null &&
          !req.supersededBy &&
          isBotRequestAwaitingApproval(req) &&
          req.escalatedSessionId === summary.id &&
          req.escalatedEntryId
        ) {
          ids.push(req.escalatedEntryId)
        }
      }
      return ids
    }),
  )

  return useMemo(() => {
    const fallback: ChatWaitingDisplay = {
      title: fallbackTitle,
      tooltip: fallbackTitle,
      hasContent: false,
      moreCount: 0,
    }
    if (offline) return fallback
    const excluded = new Set(excludedRequestEntryIds)
    for (const ask of bot.grantAsks ?? []) {
      if (ask.sessionId === summary.id) excluded.add(ask.entryId)
    }
    const waiting = requests.filter(
      (item): item is WaitingItem =>
        item.source === 'suggestion' ||
        (item.source === 'entry' &&
          item.entry.kind !== 'bot_channel_reply' &&
          !excluded.has(item.entryId)),
    )
    if (waiting.length === 0) return fallback
    const earliest = waiting.reduce((best, item) =>
      item.askedAt < best.askedAt ||
      (item.askedAt === best.askedAt && item.key.localeCompare(best.key) < 0)
        ? item
        : best,
    )
    const text = waitingText(earliest)
    if (!text.title) return fallback
    return {
      title: text.title,
      tooltip: text.tooltip || text.title,
      hasContent: true,
      moreCount: waiting.length - 1,
    }
  }, [bot.grantAsks, excludedRequestEntryIds, fallbackTitle, offline, requests, summary.id])
}
