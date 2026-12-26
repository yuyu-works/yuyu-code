// The sent copies of attachments the sessions refer to beyond their stored threads: threads in
// memory, whose last messages are not stored yet, and queued, set-aside and returned messages.

import type { ThreadState } from '@shared/thread'
import type { SessionSentRefs } from '../sent-copies'
import type { LoadStatus, SessionRecord } from '../storage'
import { addSentHashes, isMessage } from '../threads/sent-refs'

/** What a session in memory holds of messages. */
export interface LiveMessages {
  record: SessionRecord
  thread: Pick<ThreadState, 'order' | 'byId' | 'session'>
  setAside: unknown
  /** A replay is rebuilding the thread, failed partway, or brought nothing. */
  replaying: boolean
  partial?: boolean
  emptyReplay?: boolean
  /** Over zero when only the store holds the whole thread. */
  windowFrom?: number
  pendingInterSession: unknown
  /** Messages on their way to the agent, or that did not get there. */
  first: unknown
  heldFirst?: unknown
  turn: { content: unknown; written: unknown } | null
  failure?: unknown
}

export interface SentRefsHost {
  /** How the session list and the returned messages were read, as `listStatus` tells. */
  status?: LoadStatus
  /** How the session list and the returned messages were read. */
  statuses?: readonly LoadStatus[]
  records: ReadonlyMap<string, SessionRecord>
  live: ReadonlyMap<string, LiveMessages>
  /** Other messages kept in memory. */
  kept: Iterable<unknown>
}

/** Bytes in base64, which hold no path. */
const BYTES: ReadonlySet<string> = new Set(['data', 'thumb'])

function addFrom(value: unknown, into: Set<string>): void {
  if (typeof value === 'string') addSentHashes(value, into)
  else if (Array.isArray(value)) for (const item of value) addFrom(item, into)
  else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) if (!BYTES.has(key)) addFrom(item, into)
  }
}

/** Whether a session was imported and has not been opened yet. */
function isUnopenedImported(record: SessionRecord): boolean {
  return record.imported === true && !record.hasMessages && !record.lastTurn
}

/**
 * Whether a session with no thread anywhere is known to have sent nothing from here: it was listed
 * from its agent's own history and never opened, or never got to an agent. A record of an older
 * version may lack `hasMessages`, which alone says nothing.
 */
function sentNothing(record: SessionRecord): boolean {
  if (isUnopenedImported(record)) return true
  if (record.hasMessages || record.lastTurn) return false
  return record.acpSessionId === '' && !record.earlier?.length
}

export const liveHoldsWhole = (live: LiveMessages | undefined): boolean =>
  !!live && !live.replaying && !live.partial && !live.emptyReplay && (live.windowFrom ?? 0) === 0

function addLiveRefs(live: LiveMessages, into: Set<string>): void {
  for (const id of live.thread.order) {
    const entry = live.thread.byId[id]
    if (entry && isMessage(entry)) addFrom(entry, into)
  }
  addFrom(
    [
      live.record,
      live.thread.session,
      live.setAside,
      live.pendingInterSession,
      live.first,
      live.heldFirst,
      live.turn?.content,
      live.turn?.written,
      live.failure,
    ],
    into,
  )
}

/** Sent copies named by one session's record and in-memory state (thread, set-aside, queues). */
export function sessionOwnSentRefs(
  record: SessionRecord | undefined,
  live: LiveMessages | undefined,
): string[] {
  const hashes = new Set<string>()
  if (record) addFrom(record, hashes)
  if (live) addLiveRefs(live, hashes)
  return [...hashes]
}

/** How the lists were read: `sessions`, unless what was returned to a composer cannot be read. */
export function listStatus(sessions: LoadStatus, returned: LoadStatus): LoadStatus {
  return returned === 'corrupt' || returned === 'newer' ? returned : sessions
}

export function sessionSentRefs(host: SentRefsHost): SessionSentRefs {
  const hashes = new Set<string>()
  const stored = new Set<string>()
  let hasUnopenedImported = false
  for (const record of host.records.values()) {
    addFrom(record, hashes)
    if (!liveHoldsWhole(host.live.get(record.id))) {
      if (isUnopenedImported(record)) hasUnopenedImported = true
      else if (!sentNothing(record)) stored.add(record.id)
    }
  }
  for (const live of host.live.values()) addLiveRefs(live, hashes)
  for (const message of host.kept) addFrom(message, hashes)
  const statuses = host.statuses ?? (host.status !== undefined ? [host.status] : [])
  const lost = statuses.find((status) => status === 'corrupt' || status === 'newer')
  return { status: lost ?? statuses[0] ?? 'corrupt', hashes, stored, hasUnopenedImported }
}
