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
import { useSessionsStore } from '@renderer/stores/sessions'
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
  versions: Record<string, number>
  setBucket(sessionId: string, bucket: ChatWaitingBucket): void
  clearSession(sessionId: string): void
  bumpVersion(sessionId: string, options?: { clearBucket?: boolean }): void
  bumpSessions(sessionIds: readonly string[]): void
  forgetSession(sessionId: string): void
}

const useChatWaitingStore = create<ChatWaitingStore>()((set) => ({
  bySession: {},
  versions: {},
  setBucket: (sessionId, bucket) =>
    set((s) => ({ bySession: { ...s.bySession, [sessionId]: bucket } })),
  clearSession: (sessionId) =>
    set((s) => {
      if (!(sessionId in s.bySession)) return s
      const next = { ...s.bySession }
      delete next[sessionId]
      return { bySession: next }
    }),
  bumpVersion: (sessionId, options) =>
    set((s) => {
      const nextVersions = { ...s.versions, [sessionId]: (s.versions[sessionId] ?? 0) + 1 }
      if (options?.clearBucket && sessionId in s.bySession) {
        const nextBySession = { ...s.bySession }
        delete nextBySession[sessionId]
        return { bySession: nextBySession, versions: nextVersions }
      }
      return { versions: nextVersions }
    }),
  bumpSessions: (sessionIds) => {
    if (sessionIds.length === 0) return
    set((s) => {
      const nextVersions = { ...s.versions }
      for (const id of sessionIds) nextVersions[id] = (nextVersions[id] ?? 0) + 1
      return { versions: nextVersions }
    })
  },
  forgetSession: (sessionId) =>
    set((s) => {
      if (!(sessionId in s.bySession) && !(sessionId in s.versions)) return s
      const nextBySession = { ...s.bySession }
      const nextVersions = { ...s.versions }
      delete nextBySession[sessionId]
      delete nextVersions[sessionId]
      return { bySession: nextBySession, versions: nextVersions }
    }),
}))

const inFlight = new Map<string, { key: string; id: number }>()
const latestKeys = new Map<string, string>()
const lastObserved = new Map<
  string,
  { permissionCount: number; turnStartedAt: number | null; archived: boolean }
>()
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
      // Clear any previous snapshot on failure so a settled ask never stays stuck on screen,
      // while leaving no failed marker so the next key change or remount retries.
      if (inFlight.get(sessionId)?.id !== id || latestKeys.get(sessionId) !== key) return
      useChatWaitingStore.getState().clearSession(sessionId)
    })
    .finally(() => {
      if (inFlight.get(sessionId)?.id === id) inFlight.delete(sessionId)
    })
}

/**
 * Observes raw `session.summary` events for Bot chats before frame batching so same-frame
 * `1 -> 0 -> 1` or `2 -> 1 -> 2` transitions and new turns always advance the per-chat version.
 */
export function observeChatWaitingSummary(summary: SessionSummary): void {
  if (summary.origin !== 'bot_main') return
  const permissionCount = Math.max(0, summary.permissionCount ?? 0)
  const turnStartedAt = summary.turnStartedAt ?? null
  const archived = summary.archivedAt !== null
  const prev = lastObserved.get(summary.id)
  lastObserved.set(summary.id, { permissionCount, turnStartedAt, archived })

  const store = useChatWaitingStore.getState()
  if (archived || permissionCount <= 0) {
    inFlight.delete(summary.id)
    const changed =
      prev !== undefined &&
      (prev.permissionCount !== permissionCount ||
        (turnStartedAt !== null && prev.turnStartedAt !== turnStartedAt))
    if (changed) {
      store.bumpVersion(summary.id, { clearBucket: true })
    } else if (summary.id in store.bySession) {
      store.clearSession(summary.id)
    }
    return
  }

  if (!prev) return
  const countChanged = prev.permissionCount !== permissionCount
  const turnChanged = turnStartedAt !== null && prev.turnStartedAt !== turnStartedAt
  const unarchived = prev.archived && !archived
  if (countChanged || turnChanged || unarchived) {
    inFlight.delete(summary.id)
    store.bumpVersion(summary.id)
  }
}

/** Clears cached waiting state and version tracking when a session is removed. */
export function forgetChatWaitingSession(sessionId: string): void {
  lastObserved.delete(sessionId)
  inFlight.delete(sessionId)
  latestKeys.delete(sessionId)
  useChatWaitingStore.getState().forgetSession(sessionId)
}

/** Bumps versions for Bot chats on a reconnected host so waiting cards refetch fresh requests. */
export function chatWaitingHostOpened(hostId: string | null): void {
  const sessions = useSessionsStore.getState().byId
  const cachedIds = Object.keys(useChatWaitingStore.getState().bySession)
  const affected = new Set<string>()
  for (const summary of Object.values(sessions)) {
    if (
      summary.origin === 'bot_main' &&
      summary.archivedAt === null &&
      ((summary.permissionCount ?? 0) > 0 || summary.status === 'awaiting_permission') &&
      hostOfPath(summary.projectPath) === hostId
    ) {
      affected.add(summary.id)
    }
  }
  for (const id of cachedIds) {
    const summary = sessions[id]
    if (!summary || hostOfPath(summary.projectPath) === hostId) affected.add(id)
  }
  if (affected.size > 0) {
    for (const id of affected) inFlight.delete(id)
    useChatWaitingStore.getState().bumpSessions([...affected])
  }
}

/** Resets this hook's private cache, versions, and observation tracking between tests. */
export function resetChatWaitingStore(): void {
  inFlight.clear()
  latestKeys.clear()
  lastObserved.clear()
  requestSeq = 0
  useChatWaitingStore.setState({ bySession: {}, versions: {} })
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
  const version = useChatWaitingStore((s) => s.versions[sessionId] ?? 0)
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

  const fetchKey = `${summary.permissionCount ?? 0}:${away ? 'away' : 'online'}:${version}`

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

  const suggestions = useMemo<WorkflowSuggestion[]>(() => {
    if (away || !bucket) return []
    const liveById = new Map(liveSuggestions.map((item) => [item.id, item]))
    const merged: WorkflowSuggestion[] = []
    const seen = new Set<string>()
    for (const raw of bucket.suggestions) {
      const live = liveById.get(raw.id) ?? raw
      if (seen.has(live.id)) continue
      seen.add(live.id)
      if (live.answer.kind === 'waiting') merged.push(live)
    }
    return merged
  }, [away, bucket, liveSuggestions])

  return useMemo(
    () =>
      resolveChatWaitingDisplay({
        entries,
        suggestions,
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
      suggestions,
      summary.projectPath,
      waitingCount,
    ],
  )
}
