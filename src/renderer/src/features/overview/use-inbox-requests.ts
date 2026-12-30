// Multi-host fetcher and live store for pending requests shown in the Overview Inbox.

import { useEffect, useMemo, useState } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import type { SessionSummary } from '@shared/agent-host'
import { userWaitingCount } from '@shared/session-groups'
import type { ThreadEntry } from '@shared/thread'
import type { WorkflowSuggestion } from '@shared/workflow'
import { createConcurrencyQueue } from '@renderer/lib/async-queue'
import { openBotChat } from '@renderer/features/bots/open-bot-chat'
import { errorMessage, host, resolveRecordTargetHost, sessionKeyForHost } from '@renderer/lib/host'
import { isAway, useHostsStore } from '@renderer/stores/hosts'
import { revealMessage } from '@renderer/stores/reveal'
import { hostOfSession, useSessionsStore, waitingSessionSummaries } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import { openSession } from '@renderer/stores/view'
import { useSuggestionsStore } from '@renderer/stores/workflow-suggestions'
import {
  entryToInboxItem,
  hasOwnTaskNeed,
  isHostRequestsBucketFresh,
  isReplicaFresh,
  pickFresherRequestEntry,
  reconcileWaitingEntries,
  shouldIncludeReplicaOnlyEntry,
  sortInboxItems,
  suggestionToInboxItem,
  type InboxEntryItem,
  type InboxRequestItem,
} from './inbox-model'
import type { OverviewRow } from './model'

interface SessionRequestsBucket {
  signature: string
  version?: number
  entries: ThreadEntry[]
  askedAt: Record<string, number>
  suggestions: WorkflowSuggestion[]
  loaded: boolean
  error: string | null
}

interface InboxRequestsStore {
  bySession: Record<string, SessionRequestsBucket>
  /**
   * 每个会话的单调失效版本号：在 permissionCount 经历 1->0->1、新回合启动、
   * 工作流建议卡片新建/状态变化或主机重连时递增，确保不会命中旧缓存签名。
   */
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

const requestQueue = createConcurrencyQueue(6)
const inFlight = new Map<string, string>()
const lastObserved = new Map<
  string,
  { permissionCount: number; turnStartedAt: number | null; archived: boolean }
>()
let mountSeq = 0

export const useInboxRequestsStore = create<InboxRequestsStore>()((set) => ({
  bySession: {},
  versions: {},
  setBucket: (sessionId, bucket) =>
    set((s) => ({ bySession: { ...s.bySession, [sessionId]: bucket } })),
  removeSessions: (keep) =>
    set((s) => {
      let changed = false
      const next: Record<string, SessionRequestsBucket> = {}
      for (const [id, bucket] of Object.entries(s.bySession)) {
        if (keep.has(id)) next[id] = bucket
        else {
          inFlight.delete(id)
          changed = true
        }
      }
      return changed ? { bySession: next } : s
    }),
  invalidateSession: (sessionId, options) => {
    inFlight.delete(sessionId)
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
    for (const id of sessionIds) inFlight.delete(id)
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
          // 缓存已包含同一等待卡片，仅原位刷新内容，不触发重复 RPC。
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

function fetchSessionRequests(sessionId: string, signature: string, version: number): void {
  if (inFlight.get(sessionId) === signature) return
  inFlight.set(sessionId, signature)
  void requestQueue.enqueue(
    async () => {
      try {
        const result = await host('sessions.requests', { sessionId })
        if (inFlight.get(sessionId) !== signature) return
        const suggestions = result.suggestions ?? []
        const receive = useSuggestionsStore.getState().receive
        for (const suggestion of suggestions) receive(suggestion)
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
        if (inFlight.get(sessionId) !== signature) return
        useInboxRequestsStore.getState().setBucket(sessionId, {
          signature,
          version,
          entries: [],
          askedAt: {},
          suggestions: [],
          loaded: true,
          error: errorMessage(caught),
        })
      } finally {
        if (inFlight.get(sessionId) === signature) inFlight.delete(sessionId)
      }
    },
    { hasFallback: true, fallback: undefined },
  )
}

/**
 * 在全局事件入口观察每条 `session.summary`（早于帧合批折叠）：
 * 即使总览页未挂载，也能捕获待处理计数的 `1 -> 0 -> 1` 与新回合启动，及时失效旧缓存。
 */
export function observeInboxSessionSummary(summary: SessionSummary): void {
  const archived = summary.archivedAt !== null
  const turnStartedAt = summary.turnStartedAt ?? null
  const permissionCount = userWaitingCount(summary)
  const prev = lastObserved.get(summary.id)
  lastObserved.set(summary.id, { permissionCount, turnStartedAt, archived })

  const store = useInboxRequestsStore.getState()
  if (archived || permissionCount <= 0) {
    // Clear the cached bucket and in-flight request without bumping version so a pending
    // frame-batched transition to 0 does not trigger a spurious refetch; returning to >0
    // bumps the version below.
    if (summary.id in store.bySession || inFlight.has(summary.id)) {
      store.invalidateSession(summary.id, { clearBucket: true, bumpVersion: false })
    }
    return
  }

  if (!prev) return
  const newTurn = turnStartedAt !== null && prev.turnStartedAt !== turnStartedAt
  const becameWaiting = prev.permissionCount <= 0 || prev.archived
  if (newTurn || becameWaiting) {
    // Bump version so same-frame 1 -> 0 -> 1 transitions (coalesced before React renders)
    // change fetchPlan's signature and refetch; ordinary 0 -> 1 still fetches once because
    // the session is not in waitingSessions until the summary commits.
    store.invalidateSession(summary.id, { clearBucket: true, bumpVersion: true })
  } else if (prev.permissionCount !== permissionCount) {
    // 计数变化本身会改变 fetchPlan 签名，此处仅丢弃旧在途请求即可。
    inFlight.delete(summary.id)
  }
}

/** 实时同步 `workflows.suggestion` 推送到总览缓存并触发权威刷新，避免旧卡滞留或新卡不可见。 */
export function receiveInboxSuggestion(suggestion: WorkflowSuggestion): void {
  useInboxRequestsStore.getState().receiveSuggestion(suggestion)
}

/** 会话被删除时清理对应的总览请求缓存与观测记录。 */
export function forgetInboxSession(sessionId: string): void {
  lastObserved.delete(sessionId)
  useInboxRequestsStore.getState().forgetSession(sessionId)
}

/** 主机连接恢复后失效该主机所有待处理会话的请求缓存，防止断线期间遗漏 1->0->1 变更。 */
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

/** 测试辅助：重置模块级请求缓存与观测状态。 */
export function resetInboxRequestsStore(): void {
  inFlight.clear()
  lastObserved.clear()
  mountSeq = 0
  useInboxRequestsStore.setState({ bySession: {}, versions: {} })
}

/** 打开请求所属的会话：Bot 对话切到对应话题并定位卡片，普通/工作会话打开后定位条目。 */
export function openRequestSession(item: InboxRequestItem): void {
  if (item.source === 'task') return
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
  const replica = useThreadsStore.getState().replicas[sessionId]
  const replicaEntry = replica?.state?.byId[entryId]
  const inbox = useInboxRequestsStore.getState()
  const bucket = inbox.bySession[sessionId]
  const bucketEntry = bucket?.entries.find((e) => e.id === entryId)
  const version = inbox.versions[sessionId] ?? 0
  const entry = bucketEntry
    ? pickFresherRequestEntry(bucketEntry, replicaEntry)
    : shouldIncludeReplicaOnlyEntry(
          bucket,
          isReplicaFresh(replica),
          entryId,
          replica?.unverifiedWaiting,
          version,
        )
      ? replicaEntry
      : undefined
  return (
    batchOptions !== null &&
    (entry?.kind === 'tool' || entry?.kind === 'bot_work_request') &&
    entry.permission?.requestId === batchOptions.requestId
  )
}

/** Forces a fresh `sessions.requests` read for a session (e.g. after an answer settles). */
export function refreshSessionRequests(sessionId: string): void {
  const summary = useSessionsStore.getState().byId[sessionId]
  if (!summary || summary.archivedAt !== null) return
  if (userWaitingCount(summary) <= 0) return
  useInboxRequestsStore.getState().invalidateSession(sessionId, { clearBucket: false })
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
 * with live thread replicas and workflow suggestion updates. Pass a subset of waiting sessions
 * to read only their cards without pruning the rest of the inbox.
 */
export function useInboxRequests(
  rows: readonly OverviewRow[],
  language: string,
  sessions?: readonly SessionSummary[],
): InboxRequestItem[] {
  const scoped = sessions !== undefined
  const [mountId] = useState(() => ++mountSeq)

  const waitingSessions = useSessionsStore(
    useShallow((s) => sessions ?? waitingSessionSummaries(s.byId)),
  )
  const hostsStatus = useHostsStore((s) => s.status)
  const buckets = useInboxRequestsStore((s) => s.bySession)
  const versions = useInboxRequestsStore((s) => s.versions)
  const suggestionsById = useSuggestionsStore((s) => s.byId)

  // Subscribe only to waiting sessions' ThreadState and freshness (status/kept/stale) so unrelated
  // streaming and non-state replica fields (loadingOlder, writingStalled, etc.) do not re-render.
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
    rows,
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
          version,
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
    for (const { sessionId, signature, away, version } of fetchPlan) {
      if (away) continue
      if (current[sessionId]?.signature === signature) continue
      fetchSessionRequests(sessionId, signature, version)
    }
  }, [planKey]) // eslint-disable-line react-hooks/exhaustive-deps

  return useMemo(() => {
    const items: InboxRequestItem[] = []
    const seenKeys = new Set<string>()

    for (let i = 0; i < waitingSessions.length; i++) {
      const summary = waitingSessions[i]!
      const bucket = buckets[summary.id]
      const version = versions[summary.id] ?? 0
      let addedForSession = 0

      for (const entry of reconcileWaitingEntries(
        bucket,
        waitingReplicaStates[i],
        waitingReplicaFresh[i] ?? false,
        version,
        waitingReplicaUnverified[i],
      )) {
        // bot_work tool permissions are handled by the owning Bot or escalated to bot_main;
        // keep only direct non-tool waits (site/app/device/control asks) here.
        if (summary.origin === 'bot_work' && entry.kind === 'tool') continue
        const workId =
          entry.kind === 'bot_work_request'
            ? sessionKeyForHost(
                entry.workSessionId,
                resolveRecordTargetHost(hostOfSession(summary), entry.workHostId),
              )
            : null
        const workSummary = workId ? referencedSessions[workId] : undefined
        const item = entryToInboxItem(entry, summary, bucket?.askedAt[entry.id], workSummary)
        if (!item || seenKeys.has(item.key)) continue
        seenKeys.add(item.key)
        items.push(item)
        addedForSession++
      }

      if (bucket) {
        for (const rawSuggestion of bucket.suggestions) {
          const liveSuggestion = suggestionsById[rawSuggestion.id] ?? rawSuggestion
          const item = suggestionToInboxItem(liveSuggestion, summary, language)
          if (!item || seenKeys.has(item.key)) continue
          seenKeys.add(item.key)
          items.push(item)
          addedForSession++
        }
      }

      // Keep a placeholder row while the host read is pending or failed so waiting sessions stay
      // visible in both Overview and scoped readers.
      if (addedForSession === 0 && !isHostRequestsBucketFresh(bucket, version)) {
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
          title: summary.title?.trim() || summary.id,
          subtitleSession: summary.title?.trim() || summary.id,
          askedAt: summary.updatedAt,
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
    versions,
    waitingReplicaStates,
    waitingReplicaFresh,
    waitingReplicaUnverified,
    suggestionsById,
    referencedSessions,
    rows,
    language,
  ])
}
