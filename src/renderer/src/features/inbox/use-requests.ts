// Multi-host fetcher and live store for pending requests shown in Overview and the Request Bar.

import { useEffect, useMemo, useState } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import type { SessionSummary } from '@shared/agent-host'
import { userWaitingCount } from '@shared/session-groups'
import type { ThreadEntry, ThreadState } from '@shared/thread'
import type { WorkflowSuggestion } from '@shared/workflow'
import { createConcurrencyQueue } from '@renderer/lib/async-queue'
import { openBotChat } from '@renderer/features/bots/open-bot-chat'
import { errorMessage, host, resolveRecordTargetHost, sessionKeyForHost } from '@renderer/lib/host'
import { i18n } from '@renderer/lib/i18n'
import { isAway, useHostsStore } from '@renderer/stores/hosts'
import { revealMessage } from '@renderer/stores/reveal'
import { hostOfSession, useSessionsStore, waitingSessionSummaries } from '@renderer/stores/sessions'
import { useTasksStore } from '@renderer/stores/tasks'
import { useThreadsStore } from '@renderer/stores/threads'
import { openSession, openTask } from '@renderer/stores/view'
import { useSuggestionsStore } from '@renderer/stores/workflow-suggestions'
import {
  entryToInboxItem,
  hasOwnTaskNeed,
  isEntryWaiting,
  sortInboxItems,
  suggestionToInboxItem,
  type InboxEntryItem,
  type InboxRequestItem,
} from './requests-model'
import { overviewRows, type OverviewRow } from '../overview/model'

interface SessionRequestsBucket {
  // A stale replica can keep offering an answer until the next patch arrives.
  dismissed?: ReadonlySet<string>
  signature: string
  entries: ThreadEntry[]
  askedAt: Record<string, number>
  suggestions: WorkflowSuggestion[]
  loaded: boolean
  error: string | null
}

interface InboxRequestsStore {
  bySession: Record<string, SessionRequestsBucket>
  versions: Record<string, number>
  setBucket(sessionId: string, bucket: SessionRequestsBucket): void
  removeSessions(keep: ReadonlySet<string>): void
  invalidateSession(
    sessionId: string,
    options?: { clearBucket?: boolean; bumpVersion?: boolean },
  ): void
  invalidateSessions(sessionIds: readonly string[], options?: { clearBucket?: boolean }): void
  receiveSuggestion(suggestion: WorkflowSuggestion): void
  forgetSession(sessionId: string): void
}

let requestQueue = createConcurrencyQueue(6)
const inFlight = new Map<string, { revision: string }>()
const retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
const retryAttempts = new Map<string, number>()
const RETRY_DELAYS_MS = [2_000, 5_000, 10_000] as const

function clearSessionRetry(sessionId: string): void {
  const timer = retryTimers.get(sessionId)
  if (timer !== undefined) clearTimeout(timer)
  retryTimers.delete(sessionId)
  retryAttempts.delete(sessionId)
}

function scheduleSessionRetry(sessionId: string, signature: string): void {
  const attempt = retryAttempts.get(sessionId) ?? 0
  const delay = RETRY_DELAYS_MS[attempt]
  if (delay === undefined || retryTimers.has(sessionId)) return
  retryAttempts.set(sessionId, attempt + 1)
  const timer = setTimeout(() => {
    retryTimers.delete(sessionId)
    const summary = useSessionsStore.getState().byId[sessionId]
    const bucket = useInboxRequestsStore.getState().bySession[sessionId]
    if (
      !summary ||
      summary.archivedAt !== null ||
      userWaitingCount(summary) <= 0 ||
      hostKeyFor(summary, useHostsStore.getState().status) === 'away' ||
      bucket?.signature !== signature ||
      !bucket.error ||
      inFlight.has(sessionId)
    ) {
      retryAttempts.delete(sessionId)
      return
    }
    // Subscribers share this invalidation. A retry must not reset the attempt counter.
    useInboxRequestsStore.setState((s) => ({
      versions: { ...s.versions, [sessionId]: (s.versions[sessionId] ?? 0) + 1 },
    }))
  }, delay)
  retryTimers.set(sessionId, timer)
}

const lastObserved = new Map<
  string,
  { permissionCount: number; turnStartedAt: number | null; archived: boolean }
>()
let mountSeq = 0

export const useInboxRequestsStore = create<InboxRequestsStore>()((set) => ({
  bySession: {},
  versions: {},
  setBucket: (sessionId, bucket) =>
    set((s) => ({
      bySession: {
        ...s.bySession,
        [sessionId]: { dismissed: s.bySession[sessionId]?.dismissed, ...bucket },
      },
    })),
  removeSessions: (keep) =>
    set((s) => {
      let changed = false
      const next: Record<string, SessionRequestsBucket> = {}
      for (const id of inFlight.keys()) {
        if (!keep.has(id)) inFlight.delete(id)
      }
      for (const [id, bucket] of Object.entries(s.bySession)) {
        if (keep.has(id)) next[id] = bucket
        else {
          clearSessionRetry(id)
          changed = true
        }
      }
      return changed ? { bySession: next } : s
    }),
  invalidateSession: (sessionId, options) => {
    inFlight.delete(sessionId)
    clearSessionRetry(sessionId)
    const bumpVersion = options?.bumpVersion ?? true
    set((s) => {
      const clearBucket = options?.clearBucket === true && sessionId in s.bySession
      if (!bumpVersion && !clearBucket) return s
      const nextVersions = bumpVersion
        ? { ...s.versions, [sessionId]: (s.versions[sessionId] ?? 0) + 1 }
        : s.versions
      if (clearBucket) {
        const nextBySession = { ...s.bySession }
        delete nextBySession[sessionId]
        return { bySession: nextBySession, versions: nextVersions }
      }
      return { versions: nextVersions }
    })
  },
  invalidateSessions: (sessionIds, options) => {
    if (sessionIds.length === 0) return
    for (const id of sessionIds) {
      inFlight.delete(id)
      clearSessionRetry(id)
    }
    set((s) => {
      const nextVersions = { ...s.versions }
      let nextBySession: Record<string, SessionRequestsBucket> | null = null
      for (const id of sessionIds) {
        nextVersions[id] = (nextVersions[id] ?? 0) + 1
        if (options?.clearBucket && id in s.bySession) {
          nextBySession ??= { ...s.bySession }
          delete nextBySession[id]
        }
      }
      return nextBySession
        ? { bySession: nextBySession, versions: nextVersions }
        : { versions: nextVersions }
    })
  },
  receiveSuggestion: (suggestion) => {
    if (suggestion.purpose !== 'start') return
    const { sessionId } = suggestion
    set((s) => {
      const bucket = s.bySession[sessionId]
      const waiting = suggestion.answer.kind === 'waiting'
      if (waiting) {
        const idx = bucket?.suggestions.findIndex((item) => item.id === suggestion.id) ?? -1
        if (bucket && idx >= 0 && bucket.suggestions[idx]!.answer.kind === 'waiting') {
          const suggestions = [...bucket.suggestions]
          suggestions[idx] = suggestion
          return {
            bySession: { ...s.bySession, [sessionId]: { ...bucket, suggestions } },
          }
        }
        inFlight.delete(sessionId)
        const nextVersions = { ...s.versions, [sessionId]: (s.versions[sessionId] ?? 0) + 1 }
        if (!bucket) return { versions: nextVersions }
        const suggestions =
          idx >= 0
            ? bucket.suggestions.map((item, i) => (i === idx ? suggestion : item))
            : [...bucket.suggestions, suggestion]
        return {
          bySession: { ...s.bySession, [sessionId]: { ...bucket, suggestions } },
          versions: nextVersions,
        }
      }
      inFlight.delete(sessionId)
      if (!bucket || !bucket.suggestions.some((item) => item.id === suggestion.id)) {
        return s
      }
      return {
        bySession: {
          ...s.bySession,
          [sessionId]: {
            ...bucket,
            suggestions: bucket.suggestions.filter((item) => item.id !== suggestion.id),
          },
        },
      }
    })
  },
  forgetSession: (sessionId) => {
    inFlight.delete(sessionId)
    clearSessionRetry(sessionId)
    set((s) => {
      if (!(sessionId in s.bySession) && !(sessionId in s.versions)) return s
      const nextBySession = { ...s.bySession }
      const nextVersions = { ...s.versions }
      delete nextBySession[sessionId]
      delete nextVersions[sessionId]
      return { bySession: nextBySession, versions: nextVersions }
    })
  },
}))

function fetchSessionRequests(sessionId: string, signature: string, revision: string): void {
  // Different mounts can share a read, but a late reply to an invalidated read never wins.
  if (inFlight.get(sessionId)?.revision === revision) return
  const read = { revision }
  inFlight.set(sessionId, read)
  void requestQueue.enqueue(
    async () => {
      try {
        if (inFlight.get(sessionId) !== read) return
        const result = await host('sessions.requests', { sessionId })
        if (inFlight.get(sessionId) !== read) return
        clearSessionRetry(sessionId)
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
      } catch (caught: unknown) {
        if (inFlight.get(sessionId) !== read) return
        useInboxRequestsStore.getState().setBucket(sessionId, {
          signature,
          entries: [],
          askedAt: {},
          suggestions: [],
          loaded: false,
          error: errorMessage(caught) || i18n.t('overview:inbox.loadFailed'),
        })
        scheduleSessionRetry(sessionId, signature)
      } finally {
        if (inFlight.get(sessionId) === read) inFlight.delete(sessionId)
      }
    },
    { hasFallback: true, fallback: undefined },
  )
}

export function observeInboxSessionSummary(summary: SessionSummary): void {
  const archived = summary.archivedAt !== null
  const turnStartedAt = summary.turnStartedAt ?? null
  const permissionCount = userWaitingCount(summary)
  const prev = lastObserved.get(summary.id)
  lastObserved.set(summary.id, { permissionCount, turnStartedAt, archived })

  const store = useInboxRequestsStore.getState()
  if (archived || permissionCount <= 0) {
    if (summary.id in store.bySession || inFlight.has(summary.id)) {
      store.invalidateSession(summary.id, { clearBucket: true, bumpVersion: false })
    }
    return
  }

  if (!prev) return
  const newTurn = turnStartedAt !== null && prev.turnStartedAt !== turnStartedAt
  const becameWaiting = prev.permissionCount <= 0 || prev.archived
  if (newTurn) {
    store.invalidateSession(summary.id, { clearBucket: true, bumpVersion: true })
  } else if (becameWaiting) {
    store.invalidateSession(summary.id, { clearBucket: true, bumpVersion: false })
  } else if (prev.permissionCount !== permissionCount) {
    inFlight.delete(summary.id)
    clearSessionRetry(summary.id)
  }
}

export function receiveInboxSuggestion(suggestion: WorkflowSuggestion): void {
  useInboxRequestsStore.getState().receiveSuggestion(suggestion)
}

export function forgetInboxSession(sessionId: string): void {
  lastObserved.delete(sessionId)
  useInboxRequestsStore.getState().forgetSession(sessionId)
}

export function inboxHostOpened(hostId: string | null): void {
  const sessions = useSessionsStore.getState().byId
  const cachedIds = Object.keys(useInboxRequestsStore.getState().bySession)
  const affected = new Set<string>()
  for (const summary of waitingSessionSummaries(sessions)) {
    if (hostOfSession(summary) === hostId) affected.add(summary.id)
  }
  for (const id of cachedIds) {
    const summary = sessions[id]
    if (!summary || hostOfSession(summary) === hostId) affected.add(id)
  }
  if (affected.size > 0) {
    useInboxRequestsStore.getState().invalidateSessions([...affected], { clearBucket: false })
  }
}

export function resetInboxRequestsStore(): void {
  requestQueue.clearPending()
  requestQueue = createConcurrencyQueue(6)
  inFlight.clear()
  for (const timer of retryTimers.values()) clearTimeout(timer)
  retryTimers.clear()
  retryAttempts.clear()
  lastObserved.clear()
  mountSeq = 0
  useInboxRequestsStore.setState({ bySession: {}, versions: {} })
}

export function openRequestSession(item: InboxRequestItem): void {
  if (item.source === 'task') {
    openTask(item.task.id)
    return
  }
  const entryId = item.source === 'entry' ? item.entryId : null
  if (item.summary.origin === 'bot_main' && !item.summary.archivedAt && item.summary.bot?.botId) {
    openBotChat(item.summary.bot.botId, item.sessionId, entryId)
    return
  }
  if (item.source === 'entry' && item.entry.kind === 'bot_work_request') {
    const botId = item.summary.bot?.botId
    if (botId) {
      openBotChat(botId, item.sessionId, item.entryId)
      return
    }
  }
  openSession(item.sessionId, item.summary.projectPath)
  if (entryId) {
    revealMessage({ sessionId: item.sessionId, entryId, pos: null })
  }
}

/** Recheck the same sources as useInboxRequests in case a click precedes the next render. */
export function isCurrentBatchRequest(item: InboxEntryItem): boolean {
  const { sessionId, entryId, batchOptions } = item
  const bucket = useInboxRequestsStore.getState().bySession[sessionId]
  const entry =
    useThreadsStore.getState().replicas[sessionId]?.state?.byId[entryId] ??
    bucket?.entries.find((e) => e.id === entryId)
  return (
    batchOptions !== null &&
    (entry?.kind === 'tool' || entry?.kind === 'bot_work_request') &&
    entry.permission?.requestId === batchOptions.requestId &&
    !isDismissed(entry, bucket?.dismissed)
  )
}

/** Forces a fresh `sessions.requests` read for a session (e.g. after an answer settles). */
export function refreshSessionRequests(sessionId: string): void {
  const summary = useSessionsStore.getState().byId[sessionId]
  if (!summary || summary.archivedAt !== null) return
  if (userWaitingCount(summary) <= 0) return
  useInboxRequestsStore.getState().invalidateSession(sessionId, { clearBucket: false })
}

/**
 * Dismisses a stale request entry immediately when the host reports `not_found`, clearing it from
 * the local inbox cache right away and refreshing the session bucket if it is still open and waiting.
 */
export function dismissStaleRequest(sessionId: string, entryId?: string, requestId?: string): void {
  const store = useInboxRequestsStore.getState()
  const summary = useSessionsStore.getState().byId[sessionId]
  const bucket = store.bySession[sessionId]
  if (!summary || summary.archivedAt !== null || userWaitingCount(summary) <= 0 || !entryId) {
    store.invalidateSession(sessionId, { clearBucket: true, bumpVersion: true })
    return
  }
  if (bucket || requestId) {
    const current = bucket ?? {
      signature: '',
      entries: [],
      askedAt: {},
      suggestions: [],
      loaded: true,
      error: null,
    }
    const dismissed = new Set(bucket?.dismissed)
    if (requestId) dismissed.add(requestId)
    const entries = current.entries.filter(
      (entry) => entry.id !== entryId || (requestId && !isDismissed(entry, dismissed)),
    )
    store.setBucket(sessionId, { ...current, entries, dismissed })
  }
  store.invalidateSession(sessionId, { clearBucket: false, bumpVersion: true })
}

function isDismissed(entry: ThreadEntry, dismissed?: ReadonlySet<string>): boolean {
  return (
    (entry.kind === 'tool' || entry.kind === 'bot_work_request') &&
    Boolean(entry.permission && dismissed?.has(entry.permission.requestId))
  )
}

function hostKeyFor(
  summary: SessionSummary,
  hostsStatus: ReturnType<typeof useHostsStore.getState>['status'],
): string {
  const hostId = hostOfSession(summary)
  if (!hostId) return 'local'
  const remote = hostsStatus?.hosts?.find((h) => h.id === hostId)
  return remote && !isAway(remote.connection) ? 'online' : 'away'
}

const waitingEntriesCache = new WeakMap<ThreadState, readonly ThreadEntry[]>()

function waitingEntriesOfReplica(state: ThreadState): readonly ThreadEntry[] {
  const cached = waitingEntriesCache.get(state)
  if (cached) return cached
  const out: ThreadEntry[] = []
  for (const entryId of state.order) {
    const entry = state.byId[entryId]
    if (entry && isEntryWaiting(entry)) out.push(entry)
  }
  waitingEntriesCache.set(state, out)
  return out
}

/**
 * Fetches and reconciles every waiting request across all connected hosts, combining RPC snapshots
 * with live thread replicas and workflow suggestion updates. Pass a subset of waiting sessions
 * to read only their cards without pruning the rest of the inbox.
 */
export function useInboxRequests(language: string): InboxRequestItem[]
export function useInboxRequests(
  rows: readonly OverviewRow[],
  language: string,
  sessions?: readonly SessionSummary[],
): InboxRequestItem[]
export function useInboxRequests(
  rowsOrLanguage: readonly OverviewRow[] | string,
  overviewLanguage?: string,
  sessions?: readonly SessionSummary[],
): InboxRequestItem[] {
  const language = typeof rowsOrLanguage === 'string' ? rowsOrLanguage : overviewLanguage
  const tasks = useTasksStore((s) => (typeof rowsOrLanguage === 'string' ? s.summaries : null))
  const rows = useMemo(
    () => (typeof rowsOrLanguage === 'string' ? overviewRows(tasks ?? {}, []) : rowsOrLanguage),
    [rowsOrLanguage, tasks],
  )
  const scoped = sessions !== undefined
  const [mountId] = useState(() => ++mountSeq)

  const waitingSessions = useSessionsStore(
    useShallow((s) => sessions ?? waitingSessionSummaries(s.byId)),
  )
  const hostsStatus = useHostsStore((s) => s.status)
  const buckets = useInboxRequestsStore((s) => s.bySession)
  const versions = useInboxRequestsStore((s) => s.versions)
  const suggestionsById = useSuggestionsStore((s) => s.byId)

  const waitingReplicaStates = useThreadsStore(
    useShallow((s) => waitingSessions.map((summary) => s.replicas[summary.id]?.state)),
  )

  const referencedSessionIds = useMemo(() => {
    const ids = new Set<string>()
    for (const row of rows) {
      if (row.kind !== 'task' || row.state !== 'you') continue
      if (row.task.needKinds && row.task.needKinds.length > 0) continue
      for (const step of row.task.steps) {
        if (step.sessionId) ids.add(step.sessionId)
      }
    }
    for (let i = 0; i < waitingSessions.length; i++) {
      const summary = waitingSessions[i]!
      const summaryHost = hostOfSession(summary)
      const bucket = buckets[summary.id]
      const replicaState = waitingReplicaStates[i]
      if (bucket) {
        for (const rawEntry of bucket.entries) {
          const liveEntry = replicaState?.byId[rawEntry.id] ?? rawEntry
          if (liveEntry.kind === 'bot_work_request') {
            const workId = sessionKeyForHost(
              liveEntry.workSessionId,
              resolveRecordTargetHost(summaryHost, liveEntry.workHostId),
            )
            if (workId) ids.add(workId)
          }
        }
      }
      if (replicaState) {
        for (const entry of waitingEntriesOfReplica(replicaState)) {
          if (entry.kind === 'bot_work_request') {
            const workId = sessionKeyForHost(
              entry.workSessionId,
              resolveRecordTargetHost(summaryHost, entry.workHostId),
            )
            if (workId) ids.add(workId)
          }
        }
      }
    }
    return [...ids]
  }, [rows, waitingSessions, buckets, waitingReplicaStates])

  const referencedSessions = useSessionsStore(
    useShallow((s) => {
      const map: Record<string, SessionSummary> = {}
      for (const id of referencedSessionIds) {
        const summary = s.byId[id]
        if (summary) map[id] = summary
      }
      return map
    }),
  )

  // Key every waiting session by its permission count, host reachability, invalidation version,
  // and mount generation so streaming text stays quiet while 1->0->1 / re-suggested cards always refresh.
  const fetchPlan = useMemo(
    () =>
      waitingSessions.map((summary) => {
        const hostKey = hostKeyFor(summary, hostsStatus)
        const version = versions[summary.id] ?? 0
        const revision = `${userWaitingCount(summary)}:${hostKey}:${version}`
        return {
          sessionId: summary.id,
          away: hostKey === 'away',
          revision,
          signature: `${revision}:${mountId}`,
        }
      }),
    [waitingSessions, hostsStatus, versions, mountId],
  )

  const planKey = fetchPlan.map((p) => `${p.sessionId}=${p.signature}`).join('\n')

  useEffect(() => {
    // A scoped reader must not evict other sessions from the shared inbox.
    if (!scoped) {
      const keep = new Set(fetchPlan.map((p) => p.sessionId))
      useInboxRequestsStore.getState().removeSessions(keep)
    }
    const current = useInboxRequestsStore.getState().bySession
    for (const { sessionId, signature, revision, away } of fetchPlan) {
      if (away) {
        inFlight.delete(sessionId)
        clearSessionRetry(sessionId)
        continue
      }
      if (current[sessionId]?.signature === signature) continue
      if (retryTimers.has(sessionId)) {
        if (current[sessionId]?.signature.startsWith(`${revision}:`)) continue
        clearSessionRetry(sessionId)
      }
      fetchSessionRequests(sessionId, signature, revision)
    }
  }, [planKey]) // eslint-disable-line react-hooks/exhaustive-deps

  return useMemo(() => {
    const items: InboxRequestItem[] = []
    const seenKeys = new Set<string>()

    for (let i = 0; i < waitingSessions.length; i++) {
      const summary = waitingSessions[i]!
      const bucket = buckets[summary.id]
      const replicaState = waitingReplicaStates[i]
      let addedForSession = 0
      let dismissedHere = 0

      if (bucket) {
        for (const rawEntry of bucket.entries) {
          // Prefer the live replica entry when available so external/local answers settle instantly.
          const liveEntry = replicaState?.byId[rawEntry.id] ?? rawEntry
          if (summary.origin === 'bot_work' && liveEntry.kind === 'tool') continue
          if (!isEntryWaiting(liveEntry)) continue
          if (isDismissed(liveEntry, bucket.dismissed)) {
            seenKeys.add(`${summary.id}:${liveEntry.id}`)
            dismissedHere++
            continue
          }
          const workId =
            liveEntry.kind === 'bot_work_request'
              ? sessionKeyForHost(
                  liveEntry.workSessionId,
                  resolveRecordTargetHost(hostOfSession(summary), liveEntry.workHostId),
                )
              : null
          const workSummary = workId ? referencedSessions[workId] : undefined
          if (liveEntry.kind === 'bot_work_request' && workSummary?.archivedAt != null) continue
          const item = entryToInboxItem(
            liveEntry,
            summary,
            bucket.askedAt[rawEntry.id],
            workSummary,
          )
          if (!item || seenKeys.has(item.key)) continue
          seenKeys.add(item.key)
          items.push(item)
          addedForSession++
        }

        for (const rawSuggestion of bucket.suggestions) {
          const liveSuggestion = suggestionsById[rawSuggestion.id] ?? rawSuggestion
          const item = suggestionToInboxItem(liveSuggestion, summary, language)
          if (!item || seenKeys.has(item.key)) continue
          seenKeys.add(item.key)
          items.push(item)
          addedForSession++
        }
      }

      // Also include waiting entries present in an already-open live replica if the RPC lags behind.
      if (replicaState) {
        for (const entry of waitingEntriesOfReplica(replicaState)) {
          const key = `${summary.id}:${entry.id}`
          if (seenKeys.has(key)) continue
          if (isDismissed(entry, bucket?.dismissed)) {
            dismissedHere++
            continue
          }
          if (summary.origin === 'bot_work' && entry.kind === 'tool') continue
          const workId =
            entry.kind === 'bot_work_request'
              ? sessionKeyForHost(
                  entry.workSessionId,
                  resolveRecordTargetHost(hostOfSession(summary), entry.workHostId),
                )
              : null
          const workSummary = workId ? referencedSessions[workId] : undefined
          if (entry.kind === 'bot_work_request' && workSummary?.archivedAt != null) continue
          const item = entryToInboxItem(entry, summary, bucket?.askedAt[entry.id], workSummary)
          if (!item) continue
          seenKeys.add(item.key)
          items.push(item)
          addedForSession++
        }
      }

      // Only answers still present in this snapshot can account for the current waiting count.
      if (
        addedForSession === 0 &&
        (!bucket?.loaded || bucket.error) &&
        userWaitingCount(summary) > dismissedHere
      ) {
        const hostId = hostOfSession(summary)
        items.push({
          source: 'loading',
          key: `loading:${summary.id}`,
          sessionId: summary.id,
          summary,
          hostId,
          agentId: summary.agentId,
          agentHostId: hostId,
          projectPath: summary.projectPath,
          requestKind: 'permission',
          filterKind: 'permission',
          risk: null,
          batchEligible: false,
          batchOptions: null,
          monoTitle: false,
          title: bucket?.error
            ? i18n.t('overview:inbox.loadFailed', { lng: language })
            : summary.title?.trim() || summary.id,
          subtitleSession: summary.title?.trim() || summary.id,
          askedAt: summary.updatedAt,
          error: bucket?.error ?? null,
        })
      }
    }

    // Tasks that wait directly on the user (person step, review, blocked) without a step session wait.
    for (const row of rows) {
      if (row.kind !== 'task' || row.state !== 'you') continue
      if (!hasOwnTaskNeed(row.task, referencedSessions)) continue
      const key = row.key
      if (seenKeys.has(key)) continue
      seenKeys.add(key)
      items.push({
        source: 'task',
        key,
        task: row.task,
        projectPath: row.task.projectPath,
        row,
        hostId: row.hostId,
        requestKind: 'task',
        filterKind: 'task',
        risk: null,
        batchEligible: false,
        batchOptions: null,
        monoTitle: false,
        title: row.task.title,
        subtitleSession: row.task.workflowName,
        askedAt: row.updatedAt,
      })
    }

    return sortInboxItems(items)
  }, [
    waitingSessions,
    buckets,
    waitingReplicaStates,
    suggestionsById,
    referencedSessions,
    rows,
    language,
  ])
}
