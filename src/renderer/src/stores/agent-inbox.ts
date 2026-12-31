// Multi-host Zustand store for non-blocking Agent inbox messages (`agentInbox.*`).
// Fetches open + done messages from the local host and every connected remote host in pages,
// applies live `agentInbox.changed` events, and performs optimistic updates for actions.

import { create } from 'zustand'
import type { HostResult } from '@shared/agent-host'
import {
  AGENT_INBOX_ARCHIVED_LABEL,
  AGENT_INBOX_DEFAULT_LATER_MS,
  AGENT_INBOX_LIMITS,
  defaultAgentInboxAnswerLabel,
  resolveSubItemAnswerLabel,
  sameAgentInboxSender,
  type AgentInboxAnswer,
  type AgentInboxArchiveReportsParams,
  type AgentInboxItem,
  type AgentInboxSender,
} from '@shared/agent-inbox'
import { cutText } from '@shared/whole-text'
import {
  agentInboxHostKey,
  applyAgentInboxArchiveReports,
  applyAgentInboxEvent,
  applyAgentInboxListPage,
  applyAgentInboxMarkAllRead,
  createEmptyAgentInboxState,
  noteAgentInboxListEvent,
  removeAgentInboxHost,
  rollbackAgentInboxArchiveReports,
  startAgentInboxListRead,
  type AgentInboxArchiveHostFailure,
  type AgentInboxArchiveReportsResult,
  type AgentInboxChangedPayload,
  type AgentInboxListRead,
  type AgentInboxStoreState,
  type OverviewLoadResult,
} from '@shared/home-inbox'
import { errorCode, errorMessage, hostAt, learnAgentInboxHost } from '@renderer/lib/host'
import { sessionArchived, useSessionsStore } from '@renderer/stores/sessions'
import { mergeStructural } from './settings-store'

const UNSUPPORTED_RPC_RE = /\bunknown method\b|\bnot implemented\b|\bmethod not found\b/i

function isUnsupportedRemoteInboxRpc(error: unknown, message: string): boolean {
  const code = errorCode(error)
  return code === 'unknown_method' || code === 'not_implemented' || UNSUPPORTED_RPC_RE.test(message)
}

/** The lists being read now, which what their hosts say meanwhile is newer than. */
interface HostLoad {
  read: AgentInboxListRead
  done: Promise<OverviewLoadResult>
}
const listReads = new Map<string | null, HostLoad>()

interface AgentInboxStore extends AgentInboxStoreState {
  /** Local host answered the first page of its list (even if empty or unsupported). */
  loaded: boolean
  error: string | null
  /** Last load error per remote host id (cleared on success or host close). */
  remoteErrors: Record<string, string>
  /** Hosts that returned `muted` in `agentInbox.list` (support finished reports, mute, remove). */
  supportsV2ByHost: Record<string, boolean>
  load(hostId?: string | null): Promise<OverviewLoadResult>
  receive(event: AgentInboxChangedPayload, hostId: string | null): void
  hostClosed(hostId: string): void
  answer(id: string, answer: AgentInboxAnswer, label?: string): Promise<AgentInboxItem>
  markRead(id: string, unread?: boolean): Promise<void>
  markAllRead(): Promise<void>
  later(id: string, until?: number): Promise<AgentInboxItem>
  reopen(id: string): Promise<AgentInboxItem>
  archive(id: string): Promise<AgentInboxItem>
  muteSender(hostId: string | null, sender: AgentInboxSender, muted: boolean): Promise<void>
  removeSender(
    hostId: string | null,
    sender: AgentInboxSender,
    fallbackItemIds?: readonly string[],
  ): Promise<{ undoUntil: number; removedIds: string[]; usedFallback: boolean }>
  restoreSender(hostId: string | null, sender: AgentInboxSender): Promise<void>
  archiveReports(
    options?: AgentInboxArchiveReportsParams & {
      hostId?: string | null
      hostIds?: ReadonlyArray<string | null>
    },
  ): Promise<AgentInboxArchiveReportsResult>
}

// Events, another action, or a disconnect can replace the row before the reply arrives.
function isCurrent(hostId: string | null, item: AgentInboxItem | undefined): boolean {
  const state = useAgentInboxStore.getState()
  return !!item && state.hosts[item.id] === hostId && state.byId[item.id] === item
}

interface InboxWrite {
  current: AgentInboxItem | undefined
  rollback: AgentInboxItem | undefined
}

async function changeItem(
  hostId: string | null,
  previous: AgentInboxItem | undefined,
  optimistic: AgentInboxItem | undefined,
  send: (write: InboxWrite) => Promise<{ item: AgentInboxItem }>,
): Promise<AgentInboxItem> {
  const store = useAgentInboxStore
  const write: InboxWrite = { current: optimistic, rollback: previous }
  if (optimistic) {
    store.setState((state) => applyAgentInboxEvent(state, hostId, { item: optimistic }))
  }
  function settle(item: AgentInboxItem) {
    if (item.id !== write.current?.id || !isCurrent(hostId, write.current)) return
    learnAgentInboxHost(item.id, hostId)
    store.setState((state) => applyAgentInboxEvent(state, hostId, { item }))
  }
  try {
    const { item } = await send(write)
    settle(item)
    return item
  } catch (error) {
    // A competing answer can win without its event reaching this window.
    if (errorCode(error) === 'conflict' && isCurrent(hostId, write.current)) {
      await store.getState().load(hostId)
    }
    if (write.rollback) settle(write.rollback)
    throw error
  }
}

export const useAgentInboxStore = create<AgentInboxStore>()((set, get) => ({
  ...createEmptyAgentInboxState(),
  loaded: false,
  error: null,
  remoteErrors: {},
  supportsV2ByHost: {},

  load(hostId = null) {
    const read = startAgentInboxListRead(get(), hostId)
    const load: HostLoad = { read, done: Promise.resolve({ ok: true }) }
    listReads.set(hostId, load)
    const taken = () => listReads.get(hostId) !== load
    const other = () => listReads.get(hostId)?.done ?? { ok: true as const }
    const hKey = agentInboxHostKey(hostId)
    const mutedBefore = get().mutedByHost?.[hKey]

    const fetchPages = async (): Promise<OverviewLoadResult> => {
      try {
        let cursor: string | null = null
        do {
          const page: HostResult<'agentInbox.list'> = await hostAt(hostId, 'agentInbox.list', {
            status: 'all',
            cursor,
          })
          if (taken()) return other()
          for (const item of page.items) learnAgentInboxHost(item.id, hostId)
          set((state) => {
            const next = {
              ...applyAgentInboxListPage(state, read, page),
              supportsV2ByHost:
                page.muted !== undefined || !(hKey in state.supportsV2ByHost)
                  ? { ...state.supportsV2ByHost, [hKey]: page.muted !== undefined }
                  : state.supportsV2ByHost,
              mutedByHost:
                page.muted && state.mutedByHost?.[hKey] === mutedBefore
                  ? { ...state.mutedByHost, [hKey]: page.muted }
                  : state.mutedByHost,
            }
            if (hostId === null) return { ...next, loaded: true, error: null }
            if (!(hostId in state.remoteErrors)) return next
            const remoteErrors = { ...state.remoteErrors }
            delete remoteErrors[hostId]
            return { ...next, remoteErrors }
          })
          cursor = page.nextCursor ?? null
        } while (cursor !== null)
        return { ok: true }
      } catch (caught) {
        if (taken()) return other()
        const message = errorMessage(caught)
        // Older remote hosts may not expose `agentInbox.list`; ignore unknown-method errors
        // while propagating real transport or runtime failures.
        if (hostId !== null && isUnsupportedRemoteInboxRpc(caught, message)) {
          set((state) => {
            if (!(hostId in state.remoteErrors)) return state
            const remoteErrors = { ...state.remoteErrors }
            delete remoteErrors[hostId]
            return { ...state, remoteErrors }
          })
          return { ok: true }
        }
        if (hostId === null) {
          set((state) => ({
            ...state,
            loaded: true,
            error: message,
          }))
        } else {
          set((state) => ({
            ...state,
            remoteErrors: { ...state.remoteErrors, [hostId]: message },
          }))
        }
        return { ok: false, error: message }
      } finally {
        if (!taken()) listReads.delete(hostId)
      }
    }
    load.done = fetchPages()
    return load.done
  },

  receive(event, hostId) {
    if (event.item) {
      learnAgentInboxHost(event.item.id, hostId)
    }
    const read = listReads.get(hostId)?.read
    if (read) noteAgentInboxListEvent(read, event)
    set((state) => applyAgentInboxEvent(state, hostId, event))
  },

  hostClosed(hostId) {
    listReads.delete(hostId)
    set((state) => {
      const next = removeAgentInboxHost(state, hostId)
      const hKey = agentInboxHostKey(hostId)
      const supportsV2ByHost = { ...state.supportsV2ByHost }
      delete supportsV2ByHost[hKey]
      if (!(hostId in state.remoteErrors)) return { ...next, supportsV2ByHost }
      const remoteErrors = { ...state.remoteErrors }
      delete remoteErrors[hostId]
      return { ...next, supportsV2ByHost, remoteErrors }
    })
  },

  async answer(id, answer, label) {
    const prev = get().byId[id]
    const hostId = get().hosts[id] ?? null
    const trimmedLabel = label?.trim()
    const wireLabel = trimmedLabel
      ? trimmedLabel.length > AGENT_INBOX_LIMITS.maxLabelChars
        ? `${cutText(trimmedLabel, AGENT_INBOX_LIMITS.maxLabelChars - 1)}…`
        : trimmedLabel
      : undefined
    const isSubstantive = typeof answer === 'object'
    const sessionIsArchived = Boolean(
      prev &&
      (sessionArchived(useSessionsStore.getState().byId, prev.sessionId) ||
        prev.sessionArchived === true),
    )
    let optimistic: AgentInboxItem | undefined
    if (prev) {
      const at = Date.now()
      if (typeof answer === 'object' && answer.items && answer.items.length > 0 && prev.items) {
        const answersById = new Map(answer.items.map((entry) => [entry.itemId, entry]))
        const nextItems = prev.items.map((sub) => {
          const entry = answersById.get(sub.id)
          if (!entry) return sub
          const text = entry.text?.trim()
          return {
            ...sub,
            answered: {
              ...(entry.choiceId !== undefined ? { choiceId: entry.choiceId } : {}),
              ...(text ? { text } : {}),
              label: resolveSubItemAnswerLabel(sub, entry),
              at,
            },
          }
        })
        const allAnswered = nextItems.every((sub) => sub.answered !== undefined)
        optimistic = allAnswered
          ? {
              ...prev,
              items: nextItems,
              status: 'done',
              unread: false,
              laterAt: undefined,
              ...(isSubstantive && sessionIsArchived ? { sessionArchived: undefined } : {}),
              updatedAt: at,
              done: {
                answer,
                at,
                label: wireLabel ?? defaultAgentInboxAnswerLabel(prev, answer),
                ...(prev.artifacts && prev.artifacts.length > 0
                  ? { artifacts: prev.artifacts }
                  : {}),
              },
            }
          : {
              ...prev,
              items: nextItems,
              unread: false,
              laterAt: undefined,
              ...(isSubstantive && sessionIsArchived ? { sessionArchived: undefined } : {}),
              updatedAt: at,
            }
      } else {
        optimistic = {
          ...prev,
          status: 'done',
          unread: false,
          laterAt: undefined,
          ...(isSubstantive && sessionIsArchived ? { sessionArchived: undefined } : {}),
          updatedAt: at,
          done: {
            answer,
            at,
            label: wireLabel ?? defaultAgentInboxAnswerLabel(prev, answer),
            ...(prev.artifacts && prev.artifacts.length > 0 ? { artifacts: prev.artifacts } : {}),
          },
        }
      }
    }
    const callAnswer = () =>
      hostAt(hostId, 'agentInbox.answer', {
        id,
        answer,
        ...(wireLabel ? { label: wireLabel } : {}),
      })
    return changeItem(hostId, prev, optimistic, async (write) => {
      try {
        return await callAnswer()
      } catch (firstErr) {
        const code = errorCode(firstErr)
        const msg = errorMessage(firstErr)
        const sessionMissing =
          prev !== undefined && !useSessionsStore.getState().byId[prev.sessionId]
        const legacyArchivedRefusal =
          isSubstantive &&
          (sessionIsArchived || sessionMissing) &&
          prev !== undefined &&
          code === 'unavailable' &&
          /no longer available/i.test(msg)
        if (!legacyArchivedRefusal || !isCurrent(hostId, optimistic)) throw firstErr
        // An older host can refresh archive and read flags before or during the retry.
        // Follow the same question only while the row remains present on the same host.
        const stop = useAgentInboxStore.subscribe((state, before) => {
          const next = state.byId[id]
          if (before.byId[id] !== write.current || next === write.current) return
          if (state.hosts[id] === hostId && next?.status === 'open' && !next.sessionArchived) {
            const expected: AgentInboxItem = {
              ...prev,
              sessionArchived: next.sessionArchived,
              wasArchived: next.wasArchived,
              unread: next.unread,
              updatedAt: next.updatedAt,
            }
            if (mergeStructural(expected, next) === expected) {
              write.current = next
              write.rollback = undefined
            }
          }
        })
        try {
          try {
            await hostAt(hostId, 'sessions.unarchive', { sessionId: prev.sessionId })
          } catch {
            throw firstErr
          }
          if (!isCurrent(hostId, write.current)) throw firstErr
          if (write.rollback?.sessionArchived) {
            write.rollback = { ...write.rollback, sessionArchived: undefined }
          }
          return await callAnswer()
        } finally {
          stop()
        }
      }
    })
  },

  async markRead(id, unread = false) {
    const prev = get().byId[id]
    if (!prev || prev.unread === unread) return
    const hostId = get().hosts[id] ?? null
    await changeItem(hostId, prev, { ...prev, unread }, () =>
      hostAt(hostId, 'agentInbox.markRead', { id, unread }),
    ).catch(() => {})
  },

  async markAllRead() {
    const snapshot = get()
    const { state: optimistic, affectedHosts } = applyAgentInboxMarkAllRead(snapshot)
    if (affectedHosts.length === 0) return
    set(optimistic)
    const results = await Promise.allSettled(
      affectedHosts.map((hostId) => hostAt(hostId, 'agentInbox.markAllRead', {})),
    )
    const anyFailed = results.some((r) => r.status === 'rejected')
    if (anyFailed) {
      await Promise.allSettled(affectedHosts.map((hostId) => get().load(hostId)))
    }
  },

  async later(id, until) {
    const prev = get().byId[id]
    const hostId = get().hosts[id] ?? null
    const targetUntil = until ?? Date.now() + AGENT_INBOX_DEFAULT_LATER_MS
    const optimistic = prev
      ? { ...prev, unread: false, laterAt: targetUntil, updatedAt: Date.now() }
      : undefined
    return changeItem(hostId, prev, optimistic, () =>
      hostAt(hostId, 'agentInbox.later', { id, ...(until !== undefined ? { until } : {}) }),
    )
  },

  async reopen(id) {
    const prev = get().byId[id]
    const hostId = get().hosts[id] ?? null
    const optimistic: AgentInboxItem | undefined = prev
      ? { ...prev, status: 'open', done: undefined, laterAt: undefined, updatedAt: Date.now() }
      : undefined
    return changeItem(hostId, prev, optimistic, () => hostAt(hostId, 'agentInbox.reopen', { id }))
  },

  async muteSender(hostId, sender, muted) {
    const hKey = agentInboxHostKey(hostId)
    const prevList = get().mutedByHost?.[hKey] ?? []
    const matches = (entry: AgentInboxSender) => sameAgentInboxSender(entry, sender)
    const optimistic = muted
      ? prevList.some(matches)
        ? prevList
        : [...prevList, sender]
      : prevList.filter((entry) => !matches(entry))
    set((state) => ({
      ...state,
      mutedByHost: { ...(state.mutedByHost ?? {}), [hKey]: optimistic },
    }))
    try {
      const result = await hostAt(hostId, 'agentInbox.mute', {
        sender,
        muted,
      })
      set((state) => ({
        ...state,
        supportsV2ByHost: { ...state.supportsV2ByHost, [hKey]: true },
        mutedByHost: { ...(state.mutedByHost ?? {}), [hKey]: result.muted },
      }))
    } catch (caught) {
      set((state) => ({
        ...state,
        mutedByHost: { ...(state.mutedByHost ?? {}), [hKey]: prevList },
      }))
      throw caught
    }
  },

  async removeSender(hostId, sender, fallbackItemIds = []) {
    const hKey = agentInboxHostKey(hostId)
    const supportsV2 = get().supportsV2ByHost[hKey] === true
    if (supportsV2) {
      const snapshot = get()
      const removedItems: AgentInboxItem[] = []
      const byId = { ...snapshot.byId }
      const hosts = { ...snapshot.hosts }
      for (const id of fallbackItemIds) {
        const existing = byId[id]
        if (existing) {
          removedItems.push(existing)
          delete byId[id]
          delete hosts[id]
        }
      }
      set({ byId, hosts })
      try {
        const result = await hostAt(hostId, 'agentInbox.removeSender', { sender })
        if (result.removedIds.length > 0) {
          set((state) => {
            const nextById = { ...state.byId }
            const nextHosts = { ...state.hosts }
            for (const id of result.removedIds) {
              delete nextById[id]
              delete nextHosts[id]
            }
            return { byId: nextById, hosts: nextHosts }
          })
        }
        return {
          undoUntil: result.undoUntil,
          removedIds: result.removedIds,
          usedFallback: false,
        }
      } catch (caught) {
        if (removedItems.length > 0) {
          set((state) => {
            const nextById = { ...state.byId }
            const nextHosts = { ...state.hosts }
            for (const item of removedItems) {
              nextById[item.id] = item
              nextHosts[item.id] = hostId
            }
            return { byId: nextById, hosts: nextHosts }
          })
        }
        const message = errorMessage(caught)
        if (!isUnsupportedRemoteInboxRpc(caught, message)) throw caught
      }
    }
    // Older host without `agentInbox.removeSender`: archive its open messages locally.
    const removedIds: string[] = []
    for (const id of fallbackItemIds) {
      const item = get().byId[id]
      if (!item || item.status !== 'open') continue
      await get().archive(id)
      removedIds.push(id)
    }
    return { undoUntil: Date.now() + 6_000, removedIds, usedFallback: true }
  },

  async restoreSender(hostId, sender) {
    const result = await hostAt(hostId, 'agentInbox.restoreSender', { sender })
    for (const item of result.items) learnAgentInboxHost(item.id, hostId)
    set((state) => {
      let next: AgentInboxStoreState = state
      for (const item of result.items) {
        next = applyAgentInboxEvent(next, hostId, { item })
      }
      return next
    })
  },

  async archive(id) {
    const prev = get().byId[id]
    const hostId = get().hosts[id] ?? null
    const at = Date.now()
    const optimistic: AgentInboxItem | undefined = prev
      ? {
          ...prev,
          status: 'done',
          unread: false,
          laterAt: undefined,
          updatedAt: at,
          done: {
            answer: 'archive',
            at,
            label: AGENT_INBOX_ARCHIVED_LABEL,
            outcome: AGENT_INBOX_ARCHIVED_LABEL,
            ...(prev.artifacts && prev.artifacts.length > 0 ? { artifacts: prev.artifacts } : {}),
          },
        }
      : undefined
    return changeItem(hostId, prev, optimistic, () => hostAt(hostId, 'agentInbox.archive', { id }))
  },

  async archiveReports(options = {}) {
    const snapshot = get()
    const {
      state: optimistic,
      affectedHosts,
      changes,
    } = applyAgentInboxArchiveReports(snapshot, {
      autoGeneratedOnly: options.autoGeneratedOnly,
      ...(options.hostId !== undefined ? { hostId: options.hostId } : {}),
      ...(options.hostIds !== undefined ? { hostIds: options.hostIds } : {}),
    })
    if (affectedHosts.length === 0) {
      return { status: 'ok', archived: 0, succeededHosts: [], failedHosts: [] }
    }
    set(optimistic)
    const params: AgentInboxArchiveReportsParams =
      options.autoGeneratedOnly !== undefined
        ? { autoGeneratedOnly: options.autoGeneratedOnly }
        : {}
    const results = await Promise.allSettled(
      affectedHosts.map(async (hostId) => hostAt(hostId, 'agentInbox.archiveReports', params)),
    )
    let archived = 0
    const succeededHosts: Array<string | null> = []
    const failedEntries: Array<{ hostId: string | null; error: string }> = []
    results.forEach((result, index) => {
      const hostId = affectedHosts[index]!
      if (result.status === 'fulfilled') {
        archived += result.value.count
        succeededHosts.push(hostId)
      } else {
        failedEntries.push({ hostId, error: errorMessage(result.reason).trim() })
      }
    })
    if (failedEntries.length === 0) {
      return { status: 'ok', archived, succeededHosts, failedHosts: [] }
    }

    const reloadResults = await Promise.allSettled(
      failedEntries.map(async (entry) => get().load(entry.hostId)),
    )
    const failedHostSet = new Set<string | null>(failedEntries.map((entry) => entry.hostId))
    let rolledBackByHost = new Map<string | null, number>()
    set((state) => {
      const rolled = rollbackAgentInboxArchiveReports(state, changes, failedHostSet)
      rolledBackByHost = rolled.rolledBackByHost
      return rolled.state
    })

    const failedHosts: AgentInboxArchiveHostFailure[] = failedEntries.map((entry, index) => {
      const reloadOutcome = reloadResults[index]!
      const reloadFailed = reloadOutcome.status === 'rejected' || !reloadOutcome.value.ok
      return {
        hostId: entry.hostId,
        error: entry.error,
        reloadFailed,
        rolledBackCount: rolledBackByHost.get(entry.hostId) ?? 0,
      }
    })

    return {
      status: succeededHosts.length > 0 ? 'partial' : 'failed',
      archived,
      succeededHosts,
      failedHosts,
    }
  },
}))

/** A connection to another host opened: read its non-blocking inbox messages. */
export function agentInboxHostOpened(hostId: string): void {
  void useAgentInboxStore.getState().load(hostId)
}

/** The connection to another host ended: drop its cached inbox messages. */
export function agentInboxHostClosed(hostId: string): void {
  useAgentInboxStore.getState().hostClosed(hostId)
}
