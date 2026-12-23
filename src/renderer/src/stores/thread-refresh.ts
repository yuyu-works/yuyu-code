import {
  isOptimisticSendingId,
  prependEntries,
  threadFromSnapshot,
  type SessionSnapshot,
  type ThreadEntry,
  type ThreadState,
} from '@shared/thread'
import type { HistoryGap, Replica } from './threads'

// Joins the latest page of a thread to what the window had loaded before it, so a refresh asks for
// that page alone, however far back the reader went. The host makes this safe: it takes entries
// back only from the thread's end, so all before an entry that both sides have is still there, and
// it gives no position twice, so the entries after a position are never fewer than those held.

type Loaded = Pick<Replica, 'older' | 'gap'> & { state: ThreadState }

export interface JoinedPage extends Loaded {
  /** Where the page starts, when anything from before it was kept. */
  page: { entryId: string; older: number } | null
  /**
   * The kept entries that the page says nothing of and that the host may have changed since they
   * were loaded, the latest first, to be read again.
   */
  unsure: string[]
}

export function joinLatestPage(
  previous: Pick<Replica, 'state' | 'older' | 'gap'> | undefined,
  snapshot: SessionSnapshot,
): JoinedPage {
  const latest = threadFromSnapshot(snapshot)
  const alone: JoinedPage = {
    state: latest,
    older: snapshot.older,
    gap: null,
    page: null,
    unsure: [],
  }
  const first = latest.order[0]
  if (!previous?.state || first === undefined || snapshot.older === null) return alone

  const { byId } = previous.state
  const held: string[] = previous.state.order.filter((id) => !isOptimisticSendingId(id))
  const gapAt = previous.gap ? held.indexOf(previous.gap.beforeEntryId) : -1
  const before = gapAt >= 0 ? previous.gap : null
  const joint = held.indexOf(first)
  let kept: string[]
  let gap: HistoryGap | null = null
  if (joint >= 0) {
    kept = held.slice(0, joint)
    if (before && gapAt <= joint) gap = { ...before, loading: false, failure: null }
  } else {
    // The thread went on for more than a page. It can have one gap: what followed an earlier one
    // goes, and the part the reader had jumped to stays.
    kept = before ? held.slice(0, gapAt) : held
    const from = before ? before.from : (previous.older ?? 0) + held.length
    // The page reaches back over all that is loaded, or the thread was numbered anew.
    if (snapshot.older < from) return alone
    if (snapshot.older > from) {
      gap = { from, before: snapshot.older, beforeEntryId: first, loading: false, failure: null }
    }
  }
  if (kept.length === 0) return alone

  const { plan } = snapshot
  const entries = kept.map((id) => (id === plan?.id ? plan : byId[id]!))
  const unsure = kept.filter((id) => mayChange(byId[id]!))
  // With no entry in common, the last one kept tells whether the host took any of them back.
  const last = kept.at(-1)!
  if (joint < 0 && unsure.at(-1) !== last) unsure.push(last)
  return {
    state: prependEntries(latest, entries),
    older: previous.older,
    gap,
    page: { entryId: first, older: snapshot.older },
    unsure: unsure.reverse(),
  }
}

/** The states of work under way and of cards that wait for an answer. */
const OPEN: ReadonlySet<unknown> = new Set([
  'pending',
  'in_progress',
  'waiting',
  'proposed',
  'received',
  'queued',
  'waiting_host',
  'running',
  'waiting_user',
  'approval_timeout',
  'publishing',
  'unlisting',
  'deleting',
])

/** Whether the entry still streams, runs or waits, so more is to come to it. */
function mayChange(entry: ThreadEntry): boolean {
  if (entry.kind === 'bot_handoff') return entry.status === 'sent'
  if (entry.kind === 'bot_receipt') return entry.jobs.some((job) => OPEN.has(job.status))
  if (entry.kind === 'bot_delivery') return entry.delivery.cleanedAt === undefined
  const { streaming, permission, decision, outcome, status, state } = entry as Partial<
    Record<string, unknown>
  >
  return (
    streaming === true ||
    Boolean(permission) ||
    decision === null ||
    outcome === null ||
    OPEN.has(status) ||
    OPEN.has(state) ||
    OPEN.has((outcome as { kind?: unknown } | undefined)?.kind)
  )
}
