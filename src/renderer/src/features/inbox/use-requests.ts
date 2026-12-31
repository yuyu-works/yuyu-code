// Multi-host fetcher and live store for pending blocking requests shown in the Request Bar.

import { useEffect, useMemo, useState } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import type { SessionSummary } from '@shared/agent-host'
import { userWaitingCount } from '@shared/session-groups'
import type { ThreadEntry } from '@shared/thread'
import type { WorkflowSuggestion } from '@shared/workflow'
import { createConcurrencyQueue } from '@renderer/lib/async-queue'
import { openBotChat } from '@renderer/features/bots/open-bot-chat'
import { decisionReopen } from '@renderer/features/session/composer/card-draft-sync'
import { errorMessage, host, resolveRecordTargetHost, sessionKeyForHost } from '@renderer/lib/host'
import { i18n } from '@renderer/lib/i18n'
import { hostOfPath } from '@renderer/lib/host-paths'
import { isAway, isHostOnline, otherHosts, useHostsStore } from '@renderer/stores/hosts'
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
  isHostRequestsBucketFresh,
  isReplicaFresh,
  pickFresherRequestEntry,
  reconcileWaitingEntries,
  shouldIncludeReplicaOnlyEntry,
  sortInboxItems,
  suggestionToInboxItem,
  type InboxEntryItem,
  type InboxRequestItem,
} from './requests-model'

interface SessionRequestsBucket {
  dismissed?: ReadonlySet<string>
  signature: string
  version?: number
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
  decisionVersion?: number
}

function coversEntry(receipt: OptimisticAnsweredRequest | undefined, entry: ThreadEntry) {
  if (!receipt) return false
  if (receipt.decisionVersion === undefined) return true
  return entry.kind === 'decision' && entry.version === receipt.decisionVersion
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
const inFlight = new Map<string, { revision: string }>()
const retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
const retryAttempts = new Map<string, number>()
const optimisticTimers = new Map<string, ReturnType<typeof setTimeout>>()
const RETRY_DELAYS_MS = [2_000, 5_000, 10_000] as const
const OPTIMISTIC_TTL_MS = 20_000

function clearSessionRetry(sessionId: string): void {
  const timer = retryTimers.get(sessionId)
  if (timer !== undefined) clearTimeout(timer)
  retryTimers.delete(sessionId)
  retryAttempts.delete(sessionId)
}

function scheduleSessionRetry(sessionId: string, signature: string, version: number): void {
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
      !inboxRequestCurrent(sessionId, version) ||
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
  answeredOptimistic: {},
  setBucket: (sessionId, bucket) =>
    set((s) => {
      if (bucket.version !== undefined && bucket.version !== (s.versions[sessionId] ?? 0)) return s
      const nextBySession = {
        ...s.bySession,
        [sessionId]: { dismissed: s.bySession[sessionId]?.dismissed, ...bucket },
      }
      // When the host returns an authoritative snapshot for this session, prune ONLY the
      // optimistic entries that the host has confirmed are no longer waiting; keep any other
      // in-flight optimistic entries for this same session hidden so sequential answers never flash.
      if (!bucket.loaded || bucket.error !== null) {
        return { bySession: nextBySession }
      }
      const liveKeys = new Set<string>()
      for (const entry of bucket.entries) {
        const key = `${sessionId}:${entry.id}`
        if (isEntryWaiting(entry) && coversEntry(s.answeredOptimistic[key], entry))
          liveKeys.add(key)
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

// Summary events arrive before React sees the next frame. Do not use the old waiting
// summary to start another read with the version that just cleared it.
const clearedBeforeFrame = new WeakSet<SessionSummary>()

function inboxRequestCurrent(sessionId: string, version: number): boolean {
  const summary = useSessionsStore.getState().byId[sessionId]
  return (
    (useInboxRequestsStore.getState().versions[sessionId] ?? 0) === version &&
    (!summary || !clearedBeforeFrame.has(summary))
  )
}

function requestRevision(summary: SessionSummary, hostKey: string, version: number): string {
  return `${userWaitingCount(summary)}:${hostKey}:${version}`
}

/** Swarm shares the overview queue, including the identity of each in-flight read and its retry. */
export function fetchMemberRequests(summary: SessionSummary, version: number): void {
  const hostKey = hostKeyFor(summary, useHostsStore.getState().status)
  if (hostKey === 'away') return
  const revision = requestRevision(summary, hostKey, version)
  const signature = `${revision}:swarm`
  const bucket = useInboxRequestsStore.getState().bySession[summary.id]
  // The overview may have finished before a member's request changed in place.
  if (bucket?.loaded && bucket.signature === signature) return
  fetchSessionRequests(summary.id, signature, revision, version)
}

function fetchSessionRequests(
  sessionId: string,
  signature: string,
  revision: string,
  version: number,
): void {
  // Different mounts can share a read, but a late reply to an invalidated read never wins.
  if (!inboxRequestCurrent(sessionId, version)) return
  if (inFlight.get(sessionId)?.revision === revision) return
  if (retryTimers.has(sessionId)) {
    const bucket = useInboxRequestsStore.getState().bySession[sessionId]
    if (bucket?.signature.startsWith(`${revision}:`)) return
    clearSessionRetry(sessionId)
  }
  const read = { revision }
  const current = () => inFlight.get(sessionId) === read && inboxRequestCurrent(sessionId, version)
  inFlight.set(sessionId, read)
  void requestQueue.enqueue(
    async () => {
      try {
        if (!current()) return
        const result = await host('sessions.requests', { sessionId })
        if (!current()) return
        clearSessionRetry(sessionId)
        const suggestions = result.suggestions ?? []
        const receive = useSuggestionsStore.getState().receive
        for (const suggestion of suggestions) {
          if (!current()) return
          receive(suggestion)
        }
        if (!current()) return
        useInboxRequestsStore.getState().setBucket(sessionId, {
          signature,
          version,
          entries: result.entries,
          askedAt: result.askedAt ?? {},
          suggestions,
          loaded: true,
          error: null,
        })
      } catch (caught: unknown) {
        if (!current()) return
        useInboxRequestsStore.getState().setBucket(sessionId, {
          signature,
          version,
          entries: [],
          askedAt: {},
          suggestions: [],
          loaded: false,
          error: errorMessage(caught) || i18n.t('overview:inbox.requests.loadFailed'),
        })
        if (current()) scheduleSessionRetry(sessionId, signature, version)
      } finally {
        if (inFlight.get(sessionId) === read) inFlight.delete(sessionId)
      }
    },
    { hasFallback: true, fallback: undefined },
  )
}

/** Observes every `session.summary` event before frame batching so 1->0->1 transitions never hit stale cache. */
export function observeInboxSessionSummary(summary: SessionSummary): void {
  const archived = summary.archivedAt !== null
  const turnStartedAt = summary.turnStartedAt ?? null
  const permissionCount = userWaitingCount(summary)
  // The first event can follow a list snapshot that only the Swarm page has read.
  const listed = useSessionsStore.getState().byId[summary.id]
  const prev =
    lastObserved.get(summary.id) ??
    (listed && {
      permissionCount: userWaitingCount(listed),
      turnStartedAt: listed.turnStartedAt ?? null,
      archived: listed.archivedAt !== null,
    })
  lastObserved.set(summary.id, { permissionCount, turnStartedAt, archived })

  const store = useInboxRequestsStore.getState()
  if (archived || permissionCount <= 0) {
    clearOptimisticRequestsForSession(summary.id)
    if (listed) clearedBeforeFrame.add(listed)
    const wasWaiting = prev && !prev.archived && prev.permissionCount > 0
    if (wasWaiting || summary.id in store.bySession || inFlight.has(summary.id)) {
      store.invalidateSession(summary.id, { clearBucket: true })
    }
    return
  }

  if (listed) clearedBeforeFrame.delete(listed)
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
  if (newTurn || becameWaiting) {
    store.invalidateSession(summary.id, { clearBucket: true, bumpVersion: true })
  } else if (prev.permissionCount !== permissionCount) {
    store.invalidateSession(summary.id)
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
  decisionVersion?: number,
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
      [requestKey]: { sessionId, requestKey, entryId, decisionVersion },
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

// A summary can still count the old request while its replacement is already in the thread.
export function useClearedInboxSessions(sessionsById: Readonly<Record<string, SessionSummary>>) {
  const answers = useInboxRequestsStore((s) => s.answeredOptimistic)
  const buckets = useInboxRequestsStore((s) => s.bySession)
  const versions = useInboxRequestsStore((s) => s.versions)
  const cleared = useMemo(
    () => optimisticallyClearedSessions(answers, sessionsById, buckets),
    [answers, sessionsById, buckets],
  )
  const stillWaiting = useThreadsStore(
    useShallow((s) =>
      [...cleared].filter((id) => {
        const replica = s.replicas[id]
        return reconcileWaitingEntries(
          buckets[id],
          replica?.state,
          isReplicaFresh(replica),
          versions[id] ?? 0,
          replica?.unverifiedWaiting,
        ).some(
          (entry) =>
            !isDismissed(entry, buckets[id]?.dismissed) &&
            !coversEntry(answers[id + ':' + entry.id], entry),
        )
      }),
    ),
  )
  return useMemo(() => {
    if (!stillWaiting.length) return cleared
    const result = new Set(cleared)
    for (const id of stillWaiting) result.delete(id)
    return result
  }, [cleared, stillWaiting])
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
  const cleared = new Set<string>()
  // Only the displayed permission is dismissed. A replacement must restore the badge
  // even before the summary changes.
  for (const [sessionId, bucket] of Object.entries(buckets)) {
    if (!bucket.dismissed?.size || !bucket.loaded || bucket.error) continue
    const summary = sessionsById[sessionId]
    if (!summary || bucket.dismissed.size < userWaitingCount(summary)) continue
    if (bucket.entries.some((e) => isEntryWaiting(e) && !isDismissed(e, bucket.dismissed))) continue
    if (bucket.suggestions.some((s) => s.purpose === 'start' && s.answer.kind === 'waiting'))
      continue
    cleared.add(sessionId)
  }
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

/** Opens the session or task behind a blocking request and scrolls to its entry. */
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

export function requestHostOnline(hostId: string | null): boolean {
  if (hostId === null) return true
  const host = otherHosts(useHostsStore.getState()).find((h) => h.id === hostId)
  return isHostOnline(host?.connection)
}

/** Row selection survives a replacement, but a submission and its note belong to one card. */
export function requestInstance(item: InboxRequestItem): string {
  if (item.source !== 'entry') return item.key
  const { entry, sessionId, entryId } = item
  const permission =
    entry.kind === 'tool' || entry.kind === 'bot_work_request' ? entry.permission : null
  const revision =
    entry.kind === 'decision'
      ? [entry.version, decisionReopen(entry)]
      : [permission?.requestId, permission?.version]
  return JSON.stringify(['req', item.hostId, sessionId, entryId, entry.kind, ...revision])
}

function requestSnapshot({ sessionId, entryId, entry }: InboxEntryItem) {
  const inbox = useInboxRequestsStore.getState()
  const bucket = inbox.bySession[sessionId]
  const current = useThreadsStore.getState().replicas[sessionId]
  const replica = current?.state
  const replicaEntry = replica?.byId[entryId]
  const bucketEntry = bucket?.entries.find((candidate) => candidate.id === entryId)
  const version = inbox.versions[sessionId] ?? 0
  const live = bucketEntry
    ? pickFresherRequestEntry(bucketEntry, replicaEntry)
    : shouldIncludeReplicaOnlyEntry(
          bucket,
          isReplicaFresh(current),
          entryId,
          current?.unverifiedWaiting,
          version,
        )
      ? replicaEntry
      : undefined
  const matches =
    live === entry ||
    (live &&
      (live.kind !== 'decision' ||
        entry.kind !== 'decision' ||
        decisionReopen(live) === decisionReopen(entry)) &&
      JSON.stringify(live) === JSON.stringify(entry))
  return { live, matches, bucket, current, version }
}

/** A receipt can outlive its card. A normal transition to answered still owns its undo. */
export function requestWasReplaced(item: InboxEntryItem): boolean {
  const { live, matches, bucket, current, version } = requestSnapshot(item)
  // A failed handoff can reopen a settled work card under a new entry ID.
  const prior = item.entry.kind === 'bot_work_request' && item.entry.permission
  if (prior && (!live || !isEntryWaiting(live))) {
    const reopened = (entry: ThreadEntry) =>
      entry.kind === 'bot_work_request' &&
      entry.id !== item.entryId &&
      entry.permission?.requestId === prior.requestId &&
      (prior.version === undefined ||
        entry.permission.version === undefined ||
        entry.permission.version > prior.version)
    return reconcileWaitingEntries(
      bucket,
      current?.state,
      isReplicaFresh(current),
      version,
      current?.unverifiedWaiting,
    ).some(reopened)
  }
  if (!live || matches) return false
  if (live.kind === 'decision' && item.entry.kind === 'decision') {
    return live.version !== item.entry.version || isEntryWaiting(live)
  }
  return isEntryWaiting(live)
}

/** The request actually shown, checked again at the moment of the click. */
export function isCurrentRequest(item: InboxEntryItem): boolean {
  const { sessionId } = item
  const source = hostOfSession(item.summary)
  const summary = useSessionsStore.getState().byId[sessionId]
  if (!summary || summary.archivedAt != null || hostOfSession(summary) !== source) return false
  if (item.workSummary) {
    const work = useSessionsStore.getState().byId[item.workSummary.id]
    if (!work || work.archivedAt != null || hostOfSession(work) !== hostOfSession(item.workSummary))
      return false
  }
  if (!requestHostOnline(source) || !requestHostOnline(item.hostId)) return false
  const { live, matches, bucket } = requestSnapshot(item)
  return Boolean(live && matches && isEntryWaiting(live) && !isDismissed(live, bucket?.dismissed))
}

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
export function dismissStaleRequest(
  sessionId: string,
  entryId?: string,
  requestId?: string,
  version?: number,
): void {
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
    if (requestId) dismissed.add(permissionKey(entryId, requestId, version))
    const entries = current.entries.filter(
      (entry) => entry.id !== entryId || (requestId && !isDismissed(entry, dismissed)),
    )
    // This edits the displayed bucket, even while its replacement is being fetched.
    useInboxRequestsStore.setState((s) => ({
      bySession: { ...s.bySession, [sessionId]: { ...current, entries, dismissed } },
    }))
  }
  store.invalidateSession(sessionId, { clearBucket: false, bumpVersion: true })
}

// A tool can replace its permission in place, and a Bot can post the same request on a new card.
function permissionKey(entryId: string, requestId: string, version?: number): string {
  return JSON.stringify([entryId, requestId, version])
}

export function isDismissed(entry: ThreadEntry, dismissed?: ReadonlySet<string>): boolean {
  if (!dismissed?.size || (entry.kind !== 'tool' && entry.kind !== 'bot_work_request')) return false
  if (!entry.permission) return false
  const { requestId, version } = entry.permission
  return dismissed.has(permissionKey(entry.id, requestId, version))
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

/**
 * Fetches and reconciles every waiting request across all connected hosts, combining RPC snapshots
 * with live thread replicas, workflow suggestion updates, and tasks waiting directly on the user.
 */
export function useInboxRequests(
  language: string,
  sessions?: readonly SessionSummary[],
): InboxRequestItem[] {
  const scoped = sessions !== undefined
  const [mountId] = useState(() => ++mountSeq)

  const waitingSessions = useSessionsStore(
    useShallow((s) => sessions ?? waitingSessionSummaries(s.byId)),
  )
  const tasks = useTasksStore((s) => s.summaries)
  const hostsStatus = useHostsStore((s) => s.status)
  const buckets = useInboxRequestsStore((s) => s.bySession)
  const versions = useInboxRequestsStore((s) => s.versions)
  const answeredOptimistic = useInboxRequestsStore((s) => s.answeredOptimistic)
  const suggestionsById = useSuggestionsStore((s) => s.byId)

  const waitingReplicaStates = useThreadsStore(
    useShallow((s) => waitingSessions.map((summary) => s.replicas[summary.id]?.state ?? null)),
  )
  const waitingReplicaFresh = useThreadsStore(
    useShallow((s) => waitingSessions.map((summary) => isReplicaFresh(s.replicas[summary.id]))),
  )
  const waitingReplicaUnverified = useThreadsStore(
    useShallow((s) =>
      waitingSessions.map((summary) => s.replicas[summary.id]?.unverifiedWaiting ?? null),
    ),
  )

  const referencedSessionIds = useMemo(() => {
    const ids = new Set<string>()
    for (const task of scoped ? [] : Object.values(tasks)) {
      if (task.archivedAt !== null || task.status !== 'running' || !task.needsYou) continue
      if (task.needKinds && task.needKinds.length > 0) continue
      for (const step of task.steps) {
        if (step.sessionId) ids.add(step.sessionId)
      }
    }
    for (let i = 0; i < waitingSessions.length; i++) {
      const summary = waitingSessions[i]!
      const summaryHost = hostOfSession(summary)
      const bucket = buckets[summary.id]
      const version = versions[summary.id] ?? 0
      for (const entry of reconcileWaitingEntries(
        bucket,
        waitingReplicaStates[i],
        waitingReplicaFresh[i] ?? false,
        version,
        waitingReplicaUnverified[i],
      )) {
        if (entry.kind === 'bot_work_request') {
          const workId = sessionKeyForHost(
            entry.workSessionId,
            resolveRecordTargetHost(summaryHost, entry.workHostId),
          )
          if (workId) ids.add(workId)
        }
      }
    }
    return [...ids]
  }, [
    tasks,
    scoped,
    waitingSessions,
    buckets,
    versions,
    waitingReplicaStates,
    waitingReplicaFresh,
    waitingReplicaUnverified,
  ])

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

  const fetchPlan = useMemo(
    () =>
      waitingSessions.map((summary) => {
        const hostKey = hostKeyFor(summary, hostsStatus)
        const version = versions[summary.id] ?? 0
        const revision = requestRevision(summary, hostKey, version)
        return {
          sessionId: summary.id,
          away: hostKey === 'away',
          revision,
          version,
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
    for (const { sessionId, signature, revision, version, away } of fetchPlan) {
      if (away) {
        inFlight.delete(sessionId)
        clearSessionRetry(sessionId)
        continue
      }
      if (current[sessionId]?.signature === signature) continue
      fetchSessionRequests(sessionId, signature, revision, version)
    }
  }, [planKey, scoped]) // eslint-disable-line react-hooks/exhaustive-deps

  return useMemo(() => {
    const items: InboxRequestItem[] = []
    const seenKeys = new Set<string>()

    for (let i = 0; i < waitingSessions.length; i++) {
      const summary = waitingSessions[i]!
      const bucket = buckets[summary.id]
      const version = versions[summary.id] ?? 0
      let addedForSession = 0
      let skippedOptimisticForSession = 0

      for (const liveEntry of reconcileWaitingEntries(
        bucket,
        waitingReplicaStates[i],
        waitingReplicaFresh[i] ?? false,
        version,
        waitingReplicaUnverified[i],
      )) {
        if (summary.origin === 'bot_work' && liveEntry.kind === 'tool') continue
        if (isDismissed(liveEntry, bucket?.dismissed)) {
          seenKeys.add(`${summary.id}:${liveEntry.id}`)
          skippedOptimisticForSession++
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
          bucket?.askedAt[liveEntry.id],
          workSummary,
        )
        if (!item || seenKeys.has(item.key)) continue
        if (coversEntry(answeredOptimistic[item.key], liveEntry)) {
          seenKeys.add(item.key)
          skippedOptimisticForSession++
          continue
        }
        seenKeys.add(item.key)
        items.push(item)
        addedForSession++
      }

      if (bucket) {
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

      if (
        addedForSession === 0 &&
        userWaitingCount(summary) > skippedOptimisticForSession &&
        !isHostRequestsBucketFresh(bucket, version)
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
          risk: null,
          monoTitle: false,
          title: summary.title?.trim() || summary.id,
          subtitleSession: summary.title?.trim() || summary.id,
          askedAt: summary.updatedAt,
          error: bucket?.error ?? null,
        })
      }
    }

    for (const task of scoped ? [] : Object.values(tasks)) {
      if (!hasOwnTaskNeed(task, referencedSessions)) continue
      const key = `task:${task.id}`
      if (seenKeys.has(key)) continue
      seenKeys.add(key)
      items.push({
        source: 'task',
        key,
        task,
        hostId: hostOfPath(task.projectPath),
        projectPath: task.projectPath,
        requestKind: 'task',
        risk: null,
        monoTitle: false,
        title: task.title,
        subtitleSession: task.workflowName,
        askedAt: task.updatedAt,
      })
    }

    return sortInboxItems(items)
  }, [
    waitingSessions,
    buckets,
    answeredOptimistic,
    versions,
    waitingReplicaStates,
    waitingReplicaFresh,
    waitingReplicaUnverified,
    suggestionsById,
    referencedSessions,
    tasks,
    language,
    scoped,
  ])
}
