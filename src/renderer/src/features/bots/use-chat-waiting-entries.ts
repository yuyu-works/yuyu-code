// Reads live and fetched pending requests for an open Bot chat so ChatWaitingRow can show
// the earliest waiting question or approval action instead of only the chat title.

import { useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import type { SessionSummary } from '@shared/agent-host'
import {
  isWaitingChatEntry,
  resolveChatWaitingDisplay,
  type ChatWaitingDisplay,
} from '@shared/bot-chat-waiting'
import { isBotRequestAwaitingApproval, type BotView } from '@shared/bots'
import { isLocale } from '@shared/locale'
import type { ThreadEntry } from '@shared/thread'
import type { WorkflowSuggestion } from '@shared/workflow'
import { host } from '@renderer/lib/host'
import { hostOfPath } from '@renderer/lib/host-paths'
import { currentLocale } from '@renderer/lib/i18n'
import { useBotsStore } from '@renderer/stores/bots'
import { isAway, useHostsStore } from '@renderer/stores/hosts'
import { useThreadsStore } from '@renderer/stores/threads'
import { useSuggestionsStore } from '@renderer/stores/workflow-suggestions'

interface ChatWaitingBucket {
  key: string
  entries: ThreadEntry[]
  askedAt: Record<string, number>
  suggestions: WorkflowSuggestion[]
}

interface ChatWaitingStore {
  bySession: Record<string, ChatWaitingBucket>
  setBucket(sessionId: string, bucket: ChatWaitingBucket): void
  clearSession(sessionId: string): void
}

const useChatWaitingStore = create<ChatWaitingStore>()((set) => ({
  bySession: {},
  setBucket: (sessionId, bucket) =>
    set((s) => ({ bySession: { ...s.bySession, [sessionId]: bucket } })),
  clearSession: (sessionId) =>
    set((s) => {
      if (!(sessionId in s.bySession)) return s
      const next = { ...s.bySession }
      delete next[sessionId]
      return { bySession: next }
    }),
}))

const inFlight = new Map<string, { key: string; id: number }>()
const latestKeys = new Map<string, string>()
let requestSeq = 0

function fetchChatWaitingRequests(sessionId: string, key: string): void {
  const active = inFlight.get(sessionId)
  if (active && active.key === key) return
  const id = ++requestSeq
  inFlight.set(sessionId, { key, id })
  void host('sessions.requests', { sessionId })
    .then((result) => {
      if (inFlight.get(sessionId)?.id !== id || latestKeys.get(sessionId) !== key) return
      const suggestions = result.suggestions ?? []
      const receive = useSuggestionsStore.getState().receive
      for (const suggestion of suggestions) receive(suggestion)
      useChatWaitingStore.getState().setBucket(sessionId, {
        key,
        entries: result.entries,
        askedAt: result.askedAt ?? {},
        suggestions,
      })
    })
    .catch(() => {
      // Leave the store untouched on failure so the card falls back to the chat title
      // and retries on the next key change or remount.
    })
    .finally(() => {
      if (inFlight.get(sessionId)?.id === id) inFlight.delete(sessionId)
    })
}

/** Resets this hook's private cache and in-flight tracking between tests. */
export function resetChatWaitingStore(): void {
  inFlight.clear()
  latestKeys.clear()
  requestSeq = 0
  useChatWaitingStore.setState({ bySession: {} })
}

/**
 * Resolves the title, hover tooltip, and remaining count for a waiting Bot chat row.
 * Falls back to `fallbackTitle` while offline or when no waiting entry details are available.
 */
export function useChatWaitingDisplay(
  bot: BotView,
  summary: SessionSummary,
  fallbackTitle: string,
  waitingCount: number,
  offline?: string | null,
): ChatWaitingDisplay {
  const { i18n } = useTranslation('bots')
  const locale = isLocale(i18n.language) ? i18n.language : currentLocale()
  const sessionId = summary.id
  const hostId = hostOfPath(summary.projectPath)

  const remoteAway = useHostsStore((s) => {
    if (!hostId) return false
    const remote = s.status?.hosts?.find((item) => item.id === hostId)
    return !remote || isAway(remote.connection)
  })
  const away = Boolean(offline) || remoteAway

  const replicaState = useThreadsStore((s) => s.replicas[sessionId]?.state)
  const bucket = useChatWaitingStore((s) => s.bySession[sessionId])
  const liveSuggestions = useSuggestionsStore(
    useShallow((s) =>
      Object.values(s.byId).filter(
        (item) => item.sessionId === sessionId && item.purpose === 'start',
      ),
    ),
  )

  const excludedRequestEntryIds = useBotsStore(
    useShallow((s) => {
      const ids: string[] = []
      for (const req of Object.values(s.requestsById)) {
        if (
          req.archivedAt === null &&
          !req.supersededBy &&
          isBotRequestAwaitingApproval(req) &&
          req.escalatedSessionId === sessionId &&
          req.escalatedEntryId
        ) {
          ids.push(req.escalatedEntryId)
        }
      }
      return ids
    }),
  )

  const excludeEntryIds = useMemo(() => {
    const ids = new Set(excludedRequestEntryIds)
    for (const ask of bot.grantAsks ?? []) {
      if (ask.sessionId === sessionId) ids.add(ask.entryId)
    }
    return ids
  }, [bot.grantAsks, excludedRequestEntryIds, sessionId])

  const fetchKey = `${summary.permissionCount ?? 0}:${summary.updatedAt ?? 0}:${summary.turnStartedAt ?? ''}:${away ? 'away' : 'online'}`

  useEffect(() => {
    latestKeys.set(sessionId, fetchKey)
    if (away) {
      inFlight.delete(sessionId)
      useChatWaitingStore.getState().clearSession(sessionId)
      return
    }
    const current = useChatWaitingStore.getState().bySession[sessionId]
    if (current && current.key === fetchKey) return
    fetchChatWaitingRequests(sessionId, fetchKey)
  }, [away, sessionId, fetchKey])

  const freshBucket = bucket && bucket.key === fetchKey ? bucket : undefined

  const entries = useMemo<ThreadEntry[]>(() => {
    if (away) return []
    const merged: ThreadEntry[] = []
    const seen = new Set<string>()
    if (freshBucket) {
      for (const rawEntry of freshBucket.entries) {
        const liveEntry = replicaState?.byId[rawEntry.id] ?? rawEntry
        seen.add(liveEntry.id)
        if (isWaitingChatEntry(liveEntry)) merged.push(liveEntry)
      }
    }
    if (replicaState) {
      for (const entryId of replicaState.order) {
        if (seen.has(entryId)) continue
        const entry = replicaState.byId[entryId]
        if (entry && isWaitingChatEntry(entry)) {
          seen.add(entry.id)
          merged.push(entry)
        }
      }
    }
    return merged
  }, [away, freshBucket, replicaState])

  const suggestions = useMemo<WorkflowSuggestion[]>(() => {
    if (away) return []
    const liveById = new Map(liveSuggestions.map((item) => [item.id, item]))
    const merged: WorkflowSuggestion[] = []
    const seen = new Set<string>()
    if (freshBucket) {
      for (const raw of freshBucket.suggestions) {
        const live = liveById.get(raw.id) ?? raw
        seen.add(live.id)
        if (live.answer.kind === 'waiting') merged.push(live)
      }
    }
    for (const item of liveSuggestions) {
      if (seen.has(item.id)) continue
      if (item.answer.kind === 'waiting') {
        seen.add(item.id)
        merged.push(item)
      }
    }
    return merged
  }, [away, freshBucket, liveSuggestions])

  return useMemo(
    () =>
      resolveChatWaitingDisplay({
        entries,
        suggestions,
        askedAt: away ? undefined : freshBucket?.askedAt,
        excludeEntryIds,
        fallbackTitle,
        waitingCount,
        projectPath: summary.projectPath,
        locale,
      }),
    [
      away,
      entries,
      excludeEntryIds,
      fallbackTitle,
      freshBucket?.askedAt,
      locale,
      suggestions,
      summary.projectPath,
      waitingCount,
    ],
  )
}
