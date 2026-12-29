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

export interface OptimisticAnsweredRequest {
  sessionId: string
  requestKey: string
  entryId: string | null
}

interface InboxRequestsStore {
  bySession: Record<string, SessionRequestsBucket>
  versions: Record<string, number>
  /** Blocking requests answered locally while awaiting host `session.summary` catch-up. */
  answeredOptimistic: Record<string, OptimisticAnsweredRequest>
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
const inFlight = new Map<string, string>()
const retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
const retryAttempts = new Map<string, number>()
const optimisticTimers = new Map<string, ReturnType<typeof setTimeout>>()
const RETRY_DELAYS_MS = [2_000, 5_000, 10_000] as const
const OPTIMISTIC_TTL_MS = 20_000

function clearSessionRetry(sessionId: string): void {
  const timer = retryTimers.get(sessionId)
  if (timer !== undefined) {
    clearTimeout(timer)
    retryTimers.delete(sessionId)
  }
  retryAttempts.delete(sessionId)
}
const lastObserved = new Map<
  string,
  { permissionCount: number; turnStartedAt: number | null; archived: boolean }
>()
let mountSeq = 0

export const useInboxRequestsStore = create<InboxRequestsStore>()((set) => ({
  bySession: {},
  versions: {},
  answeredOptimistic: {},
  setBucket: (sessionId, bucket) =>
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
    set((s) => ({
      bySession: {
        ...s.bySession,
        [sessionId]: { dismissed: s.bySession[sessionId]?.dismissed, ...bucket },
      },
    })),
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
    set((s) => ({ bySession: { ...s.bySession, [sessionId]: bucket } })),
=======
    set((s) => {
      const nextBySession = { ...s.bySession, [sessionId]: bucket }
      // When the host returns an authoritative snapshot for this session, prune ONLY the
      // optimistic entries that the host has confirmed are no longer waiting; keep any other
      // in-flight optimistic entries for this same session hidden so sequential answers never flash.
      if (!bucket.loaded || bucket.error !== null) {
        return { bySession: nextBySession }
      }
      const liveKeys = new Set<string>()
      for (const entry of bucket.entries) {
        if (isEntryWaiting(entry)) liveKeys.add(`${sessionId}:${entry.id}`)
      }
      for (const suggestion of bucket.suggestions) {
        if (suggestion.purpose === 'start' && suggestion.answer.kind === 'waiting') {
          liveKeys.add(`suggestion:${suggestion.id}`)
        }
      }
      let nextOptimistic: Record<string, OptimisticAnsweredRequest> | null = null
      for (const [key, rec] of Object.entries(s.answeredOptimistic)) {
        if (rec.sessionId !== sessionId) continue
        if (liveKeys.has(key)) continue
        const timer = optimisticTimers.get(key)
        if (timer !== undefined) {
          clearTimeout(timer)
          optimisticTimers.delete(key)
        }
        nextOptimistic ??= { ...s.answeredOptimistic }
        delete nextOptimistic[key]
      }
      return nextOptimistic
        ? { bySession: nextBySession, answeredOptimistic: nextOptimistic }
        : { bySession: nextBySession }
    }),
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
  removeSessions: (keep) =>
    set((s) => {
      let changed = false
      const next: Record<string, SessionRequestsBucket> = {}
      for (const [id, bucket] of Object.entries(s.bySession)) {
        if (keep.has(id)) next[id] = bucket
        else {
          inFlight.delete(id)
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

function fetchSessionRequests(sessionId: string, signature: string): void {
  if (inFlight.get(sessionId) === signature) return
  inFlight.set(sessionId, signature)
  void requestQueue.enqueue(
    async () => {
      try {
        const result = await host('sessions.requests', { sessionId })
        if (inFlight.get(sessionId) !== signature) return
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
        if (inFlight.get(sessionId) !== signature) return
        useInboxRequestsStore.getState().setBucket(sessionId, {
          signature,
          entries: [],
          askedAt: {},
          suggestions: [],
          loaded: false,
          error: errorMessage(caught),
        })
        const attempt = retryAttempts.get(sessionId) ?? 0
        if (attempt < RETRY_DELAYS_MS.length && !retryTimers.has(sessionId)) {
          retryAttempts.set(sessionId, attempt + 1)
          const delay = RETRY_DELAYS_MS[attempt]!
          const timer = setTimeout(() => {
            retryTimers.delete(sessionId)
            const summary = useSessionsStore.getState().byId[sessionId]
            if (!summary || summary.archivedAt !== null || userWaitingCount(summary) <= 0) {
              retryAttempts.delete(sessionId)
              return
            }
            inFlight.delete(sessionId)
            useInboxRequestsStore.setState((s) => ({
              versions: { ...s.versions, [sessionId]: (s.versions[sessionId] ?? 0) + 1 },
            }))
          }, delay)
          retryTimers.set(sessionId, timer)
        }
      } finally {
        if (inFlight.get(sessionId) === signature) inFlight.delete(sessionId)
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
    clearOptimisticRequestsForSession(summary.id)
    if (summary.id in store.bySession || inFlight.has(summary.id)) {
      store.invalidateSession(summary.id, { clearBucket: true, bumpVersion: false })
    }
    return
  }

  if (!prev) return
  const newTurn = turnStartedAt !== null && prev.turnStartedAt !== turnStartedAt
  const becameWaiting = prev.permissionCount <= 0 || prev.archived
  // Only clear all optimistic entries on a new turn (or when permissionCount drops to 0 above).
  // When permissionCount changes while still > 0 (e.g. answering two requests back-to-back in
  // one session), keep still-in-flight entries intact and let `setBucket` prune only the ones
  // confirmed gone by the host's fresh `sessions.requests` snapshot.
  if (newTurn) {
    clearOptimisticRequestsForSession(summary.id)
  }
  if (newTurn) {
    store.invalidateSession(summary.id, { clearBucket: true, bumpVersion: true })
  } else if (becameWaiting) {
    store.invalidateSession(summary.id, { clearBucket: true, bumpVersion: false })
  } else if (prev.permissionCount !== permissionCount) {
    inFlight.delete(summary.id)
  }
}

/**
 * Optimistically marks a blocking request as answered right on click so slow hosts never leave
 * an orange dot or stale count on the row, badge, tab pill, or pager while RPC settles.
 */
export function markRequestAnsweredOptimistic(
  sessionId: string,
  requestKey: string,
  entryId: string | null,
): void {
  const prevTimer = optimisticTimers.get(requestKey)
  if (prevTimer !== undefined) clearTimeout(prevTimer)
  const timer = setTimeout(() => {
    optimisticTimers.delete(requestKey)
    clearOptimisticRequest(requestKey)
  }, OPTIMISTIC_TTL_MS)
  optimisticTimers.set(requestKey, timer)
  useInboxRequestsStore.setState((s) => ({
    answeredOptimistic: {
      ...s.answeredOptimistic,
      [requestKey]: { sessionId, requestKey, entryId },
    },
  }))
}

export function clearOptimisticRequest(requestKey: string): void {
  const prevTimer = optimisticTimers.get(requestKey)
  if (prevTimer !== undefined) {
    clearTimeout(prevTimer)
    optimisticTimers.delete(requestKey)
  }
  useInboxRequestsStore.setState((s) => {
    if (!(requestKey in s.answeredOptimistic)) return s
    const next = { ...s.answeredOptimistic }
    delete next[requestKey]
    return { answeredOptimistic: next }
  })
}

export function clearOptimisticRequestsForSession(sessionId: string): void {
  const current = useInboxRequestsStore.getState().answeredOptimistic
  const matching = Object.values(current).filter((rec) => rec.sessionId === sessionId)
  if (matching.length === 0) return
  for (const rec of matching) {
    const timer = optimisticTimers.get(rec.requestKey)
    if (timer !== undefined) {
      clearTimeout(timer)
      optimisticTimers.delete(rec.requestKey)
    }
  }
  useInboxRequestsStore.setState((s) => {
    const next = { ...s.answeredOptimistic }
    let changed = false
    for (const rec of matching) {
      if (rec.requestKey in next) {
        delete next[rec.requestKey]
        changed = true
      }
    }
    return changed ? { answeredOptimistic: next } : s
  })
}

/**
 * Computes sessions whose blocking requests have all been optimistically answered locally
 * so Overview/Inbox badges, lists, and pagers decrement immediately before host catch-up.
 */
export function optimisticallyClearedSessions(
  answeredOptimistic: Readonly<Record<string, OptimisticAnsweredRequest>>,
  sessionsById: Readonly<Record<string, SessionSummary>>,
  buckets: Readonly<Record<string, SessionRequestsBucket>>,
): ReadonlySet<string> {
  const countBySession = new Map<string, number>()
  for (const rec of Object.values(answeredOptimistic)) {
    countBySession.set(rec.sessionId, (countBySession.get(rec.sessionId) ?? 0) + 1)
  }
  if (countBySession.size === 0) return new Set()
  const cleared = new Set<string>()
  for (const [sessionId, answeredCount] of countBySession) {
    const summary = sessionsById[sessionId]
    const bucket = buckets[sessionId]
    const bucketWaiting = bucket
      ? bucket.entries.filter(isEntryWaiting).length +
        bucket.suggestions.filter((s) => s.purpose === 'start' && s.answer.kind === 'waiting')
          .length
      : 0
    const expected = Math.max(summary ? userWaitingCount(summary) : 0, bucketWaiting, 1)
    if (answeredCount >= expected) {
      cleared.add(sessionId)
    }
  }
  return cleared
}

export function receiveInboxSuggestion(suggestion: WorkflowSuggestion): void {
  useInboxRequestsStore.getState().receiveSuggestion(suggestion)
}

export function forgetInboxSession(sessionId: string): void {
  lastObserved.delete(sessionId)
  clearOptimisticRequestsForSession(sessionId)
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
  requestQueue = createConcurrencyQueue(6)
  inFlight.clear()
  for (const timer of retryTimers.values()) clearTimeout(timer)
  retryTimers.clear()
  retryAttempts.clear()
  for (const timer of optimisticTimers.values()) clearTimeout(timer)
  optimisticTimers.clear()
  lastObserved.clear()
  mountSeq = 0
  useInboxRequestsStore.setState({ bySession: {}, versions: {}, answeredOptimistic: {} })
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
  const showLookupError = scoped || typeof rowsOrLanguage === 'string'
  const [mountId] = useState(() => ++mountSeq)

  const waitingSessions = useSessionsStore(
    useShallow((s) => sessions ?? waitingSessionSummaries(s.byId)),
  )
  const hostsStatus = useHostsStore((s) => s.status)
  const buckets = useInboxRequestsStore((s) => s.bySession)
  const versions = useInboxRequestsStore((s) => s.versions)
  const answeredOptimistic = useInboxRequestsStore((s) => s.answeredOptimistic)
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
        return {
          sessionId: summary.id,
          away: hostKey === 'away',
          signature: `${userWaitingCount(summary)}:${hostKey}:${version}:${mountId}`,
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
    for (const { sessionId, signature, away } of fetchPlan) {
      if (away) continue
      if (current[sessionId]?.signature === signature) continue
      fetchSessionRequests(sessionId, signature)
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
      let skippedOptimisticForSession = 0

      if (bucket) {
        for (const rawEntry of bucket.entries) {
          // Prefer the live replica entry when available so external/local answers settle instantly.
          const liveEntry = replicaState?.byId[rawEntry.id] ?? rawEntry
          if (summary.origin === 'bot_work' && liveEntry.kind === 'tool') continue
          if (!isEntryWaiting(liveEntry) || isDismissed(liveEntry, bucket.dismissed)) continue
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
          if (item.key in answeredOptimistic) {
            seenKeys.add(item.key)
            skippedOptimisticForSession++
            continue
          }
          seenKeys.add(item.key)
          items.push(item)
          addedForSession++
        }

        for (const rawSuggestion of bucket.suggestions) {
          const liveSuggestion = suggestionsById[rawSuggestion.id] ?? rawSuggestion
          const item = suggestionToInboxItem(liveSuggestion, summary, language)
          if (!item || seenKeys.has(item.key)) continue
          if (item.key in answeredOptimistic) {
            seenKeys.add(item.key)
            skippedOptimisticForSession++
            continue
          }
          seenKeys.add(item.key)
          items.push(item)
          addedForSession++
        }
      }

      // Also include waiting entries present in an already-open live replica if the RPC lags behind.
      if (replicaState) {
        for (const entry of waitingEntriesOfReplica(replicaState)) {
          const key = `${summary.id}:${entry.id}`
          if (seenKeys.has(key) || isDismissed(entry, bucket?.dismissed)) continue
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
          if (item.key in answeredOptimistic) {
            seenKeys.add(item.key)
            skippedOptimisticForSession++
            continue
          }
          seenKeys.add(item.key)
          items.push(item)
          addedForSession++
        }
      }

<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
      // Keep a path to the session when a lookup fails.
      if (
        addedForSession === 0 &&
        (!bucket?.loaded || (showLookupError && bucket.error && !bucket.dismissed?.size))
      ) {
        const hostId = hostOfSession(summary)
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
      if (addedForSession === 0 && !bucket?.loaded) {
        const hostId = hostOfPath(summary.projectPath)
=======
      if (
        addedForSession === 0 &&
        skippedOptimisticForSession === 0 &&
        (!bucket?.loaded || bucket?.error)
      ) {
        const hostId = hostOfPath(summary.projectPath)
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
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
          title: summary.title?.trim() || summary.id,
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
    answeredOptimistic,
    waitingReplicaStates,
    suggestionsById,
    referencedSessions,
    showLookupError,
    rows,
    language,
  ])
}
