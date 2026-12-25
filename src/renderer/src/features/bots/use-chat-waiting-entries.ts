// Reads live and fetched pending requests for an open Bot chat so ChatWaitingRow can show
// the earliest waiting question or approval action instead of only the chat title.

import { useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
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
import { useInboxRequestsStore } from '@renderer/features/overview/use-inbox-requests'
import { errorMessage, host } from '@renderer/lib/host'
import { hostOfPath } from '@renderer/lib/host-paths'
import { currentLocale } from '@renderer/lib/i18n'
import { useBotsStore } from '@renderer/stores/bots'
import { isAway, useHostsStore } from '@renderer/stores/hosts'
import { useThreadsStore } from '@renderer/stores/threads'
import { useSuggestionsStore } from '@renderer/stores/workflow-suggestions'

const inFlight = new Map<string, string>()

function fetchChatWaitingRequests(sessionId: string, signature: string): void {
  if (inFlight.get(sessionId) === signature) return
  inFlight.set(sessionId, signature)
  void host('sessions.requests', { sessionId })
    .then((result) => {
      if (inFlight.get(sessionId) !== signature) return
      const suggestions = result.suggestions ?? []
      const receive = useSuggestionsStore.getState().receive
      for (const suggestion of suggestions) receive(suggestion)
      useInboxRequestsStore.getState().setBucket(sessionId, {
        signature,
        entries: result.entries,
        askedAt: result.askedAt ?? {},
        suggestions,
        loaded: true,
        error: null,
      })
    })
    .catch((caught: unknown) => {
      if (inFlight.get(sessionId) !== signature) return
      useInboxRequestsStore.getState().setBucket(sessionId, {
        signature,
        entries: [],
        askedAt: {},
        suggestions: [],
        loaded: true,
        error: errorMessage(caught),
      })
    })
    .finally(() => {
      if (inFlight.get(sessionId) === signature) inFlight.delete(sessionId)
    })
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
  const bucket = useInboxRequestsStore((s) => s.bySession[sessionId])
  const version = useInboxRequestsStore((s) => s.versions[sessionId] ?? 0)

  const excludedRequestEntryIds = useBotsStore(
    useShallow((s) => {
      const ids: string[] = []
      for (const req of Object.values(s.requestsById)) {
        if (
          req.archivedAt === null &&
          !req.supersededBy &&
          isBotRequestAwaitingApproval(req) &&
          req.source.kind !== 'routine' &&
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

  const signature = `bot-chat:${summary.permissionCount ?? 0}:${away ? 'away' : 'online'}:${version}`

  useEffect(() => {
    if (away) return
    const current = useInboxRequestsStore.getState().bySession[sessionId]
    if (current && current.signature === signature && current.loaded) return
    fetchChatWaitingRequests(sessionId, signature)
  }, [away, sessionId, signature])

  const entries = useMemo<ThreadEntry[]>(() => {
    if (away) return []
    const merged: ThreadEntry[] = []
    const seen = new Set<string>()
    if (bucket) {
      for (const rawEntry of bucket.entries) {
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
  }, [away, bucket, replicaState])

  return useMemo(
    () =>
      resolveChatWaitingDisplay({
        entries,
        askedAt: away ? undefined : bucket?.askedAt,
        excludeEntryIds,
        fallbackTitle,
        waitingCount,
        projectPath: summary.projectPath,
        locale,
      }),
    [
      away,
      bucket?.askedAt,
      entries,
      excludeEntryIds,
      fallbackTitle,
      locale,
      summary.projectPath,
      waitingCount,
    ],
  )
}
