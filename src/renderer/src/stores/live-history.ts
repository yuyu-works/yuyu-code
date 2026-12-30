import {
  isOptimisticSendingId,
  isValidEntryId,
  replacePrefixBefore,
  type PageWindow,
  type ThreadEntry,
} from '@shared/thread'
import { isEntryWaiting } from '@shared/thread-waiting'
import { canTrimHistory } from '@renderer/features/session/live-history-guard'
import { releaseHistoryCaches } from '@renderer/features/session/markdown/history-cache'
import { signatureOf } from '@renderer/features/session/thread-items'
import { carryEarlierHistory } from './thread-earlier'
import type { Replica } from './thread-replica'

const PAGE = 500
const KEEP = 3 * PAGE
export const LIVE_HISTORY_LIMIT = KEEP + PAGE
const checking = new Set<string>()

const ACTIVE = new Set<string>([
  'pending',
  'in_progress',
  'running',
  'waiting',
  'received',
  'queued',
  'waiting_host',
  'waiting_user',
  'approval_timeout',
  'publishing',
  'unlisting',
  'deleting',
])

function protectedEntry(entry: ThreadEntry): boolean {
  if (isEntryWaiting(entry)) return true
  if (entry.kind === 'tool' && entry.drawing?.state === 'drawing') return true
  if (entry.kind === 'ssh_exec') return entry.outcome === null
  if (entry.kind === 'bot_handoff') return entry.status === 'sent'
  if (entry.kind === 'bot_receipt') return entry.jobs.some((job) => ACTIVE.has(job.status))
  return (
    ('streaming' in entry && entry.streaming) ||
    ('status' in entry && ACTIVE.has(entry.status)) ||
    ('state' in entry && typeof entry.state === 'string' && ACTIVE.has(entry.state))
  )
}

function candidate(sessionId: string, replica: Replica | undefined, boundary?: string) {
  if (
    !replica?.state ||
    replica.status !== 'ready' ||
    replica.kept ||
    replica.stale ||
    replica.gap ||
    replica.loadingOlder ||
    replica.olderFailure ||
    replica.unverifiedWaiting?.size
  )
    return
  const { state } = replica
  const { order, byId } = state
  const limit = order.length - KEEP
  if (limit < PAGE) return
  // Only a normal prompt starts a new reply group. A turn_end can be a continuation, and
  // steered messages still share a copy action and a changes card with the original prompt.
  const signature = signatureOf(state)
  const cut = boundary === undefined ? signature.lastIndexOf('u', limit) : order.indexOf(boundary)
  if (cut < PAGE || cut > limit || signature[cut] !== 'u') return
  const entryId = order[cut]!
  if (!isValidEntryId(entryId) || isOptimisticSendingId(entryId)) return

  let plan = replica.plan
  const dropped = new Set<string>()
  for (let i = 0; i < cut; i++) {
    const id = order[i]!
    const entry = byId[id]
    if (!entry || isOptimisticSendingId(id) || protectedEntry(entry)) return
    if (entry.kind === 'plan') plan = entry
    dropped.add(id)
  }
  if (!canTrimHistory(sessionId, dropped)) return
  return { entryId, dropped, plan, state }
}

type ReadWindow = (
  sessionId: string,
  params: {
    before: number
    entryId: string
    alignTurn: false
  },
) => Promise<PageWindow | null>

/** Ask for the boundary by ID. A rewind can leave holes, so the item count is never a cursor. */
async function readBoundary(read: ReadWindow, sessionId: string, entryId: string, before: number) {
  // In a dense thread request only the boundary entry. A sparse thread needs a wider bound.
  let page = await read(sessionId, { entryId, before, alignTurn: false })
  if (page && !page.entries.length) {
    page = await read(sessionId, { entryId, before: Number.MAX_SAFE_INTEGER, alignTurn: false })
  }
  if (page?.entries[0]?.id !== entryId || !Number.isSafeInteger(page.older)) return null
  return page.older
}

export async function trimLiveHistory(
  sessionId: string,
  current: () => Replica | undefined,
  read: ReadWindow,
  commit: (replica: Replica, dropped: ReadonlySet<string>) => void,
): Promise<void> {
  if (checking.has(sessionId)) return
  const initial = current()
  const cut = candidate(sessionId, initial)
  if (!initial || !cut) return
  checking.add(sessionId)
  try {
    const before = (initial.older ?? 0) + cut.dropped.size + 1
    const older = await readBoundary(read, sessionId, cut.entryId, before).catch(() => null)
    if (older === null || older <= (initial.older ?? 0)) return
    // New patches can arrive during the read. Keep them, but recheck all holds and the exact
    // prefix so a scroll, rewind, pending tool or restored session can cancel this trim.
    const latest = current()
    if (!latest || latest.older !== initial.older) return
    const next = candidate(sessionId, latest, cut.entryId)
    if (!next || next.dropped.size !== cut.dropped.size) return
    for (const id of next.dropped) if (!cut.dropped.has(id)) return
    const state = replacePrefixBefore(next.state, cut.entryId, [])
    const earlier = carryEarlierHistory(latest.earlier, next.state, next.dropped)
    commit({ ...latest, state, older, plan: next.plan, earlier }, next.dropped)
    releaseHistoryCaches(sessionId, next.dropped)
  } finally {
    checking.delete(sessionId)
  }
}
