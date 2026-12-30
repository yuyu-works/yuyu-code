import {
  isOptimisticSendingId,
  prependEntries,
  threadFromSnapshot,
  type Patch,
  type SessionSnapshot,
  type ThreadEntry,
  type ThreadState,
} from '@shared/thread'
import { classifyMissingKeptEntry, classifyRereadEntry } from '@shared/thread-sync'
import type { Item } from '@shared/thread-items'
import { isEntryWaiting } from '@shared/thread-waiting'
import { errorCode, host } from '@renderer/lib/host'
import type { HistoryGap, Replica } from './thread-replica'

// Joins the latest page of a thread to what the window had loaded before it, so a refresh asks for
// that page alone, however far back the reader went. The host makes this safe: it takes entries
// back only from the thread's end, so all before an entry that both sides have is still there, and
// it gives no position twice, so the entries after a position are never fewer than those held.

type Loaded = Pick<Replica, 'older' | 'gap'> & { state: ThreadState }

export interface JoinedPage extends Loaded {
  /** Where the page starts, when anything from before it was kept. */
  page: { entryId: string; older: number } | null
  /**
   * The kept entries that the page says nothing of and that the host may have changed or taken back
   * since they were loaded, in the order to read them again.
   */
  unsure: Set<string>
  waiting: Set<string>
}

export const MAX_REREADS = 16
const SCROLL_SETTLE_MS = 75
const REREAD_PAUSE_MS = 250
type Viewport = () => readonly Item[]
const viewports = new Map<string, Set<Viewport>>()
/** One queue per snapshot, shared by all panes showing the same session. */
export const rereads = new Map<
  string,
  { pending: Set<string>; waiting: Set<string>; running?: boolean; schedule?: () => void }
>()

/** Offscreen entries can wait indefinitely for a viewport. Release them with their page. */
export function pruneRereads(sessionId: string, state: ThreadState): void {
  const queue = rereads.get(sessionId)
  if (!queue) return
  for (const id of queue.pending) {
    if (id in state.byId) continue
    queue.pending.delete(id)
    queue.waiting.delete(id)
  }
  if (!queue.pending.size) rereads.delete(sessionId)
}

export function registerThreadViewport(
  sessionId: string,
  read: Viewport,
  viewport?: EventTarget | null,
): () => void {
  const panes = viewports.get(sessionId) ?? new Set<Viewport>()
  panes.add(read)
  viewports.set(sessionId, panes)
  const schedule = () => rereads.get(sessionId)?.schedule?.()
  viewport?.addEventListener('scroll', schedule)
  schedule()
  return () => {
    viewport?.removeEventListener('scroll', schedule)
    panes.delete(read)
    if (!panes.size) viewports.delete(sessionId)
  }
}

function visibleEntries(sessionId: string): Set<string> {
  const visible = new Set<string>()
  for (const read of viewports.get(sessionId) ?? []) {
    for (const item of read()) {
      if (item.type === 'entry') visible.add(item.id)
      if ('ids' in item) {
        for (const id of item.ids) visible.add(id)
      }
      if ('endId' in item && item.endId) visible.add(item.endId)
    }
  }
  return visible
}

function prioritize(
  sessionId: string,
  candidates: string[],
  waiting: Set<string>,
  verifyTail: boolean,
): Set<string> {
  // Verify the boundary first: a rewind there invalidates the entire kept prefix.
  const selected = new Set<string>(verifyTail ? [candidates[0]!] : [])
  for (const id of waiting) selected.add(id)
  if (selected.size < MAX_REREADS && viewports.has(sessionId)) {
    const visible = visibleEntries(sessionId)
    for (const id of candidates) {
      if (visible.has(id)) selected.add(id)
      if (selected.size === MAX_REREADS) break
    }
  }
  for (const id of candidates) selected.add(id)
  return selected
}

/** Waiting cards also drive the inbox and shortcuts, even when no pane shows the thread. */
export function startRereads(sessionId: string, read: (batch: string[]) => Promise<void>): void {
  const current = rereads.get(sessionId)
  if (!current) return
  const queue = current
  const { pending, waiting } = queue
  let timer: ReturnType<typeof setTimeout> | undefined
  function schedule(delay = SCROLL_SETTLE_MS): void {
    if (queue.running || (!waiting.size && !viewports.has(sessionId))) return
    if (waiting.size && timer !== undefined) return
    clearTimeout(timer)
    timer = setTimeout(() => void run(true), delay)
  }
  async function run(followUp: boolean): Promise<void> {
    timer = undefined
    if (rereads.get(sessionId) !== queue || !queue?.schedule) return
    const batch = new Set<string>()
    for (const id of followUp ? waiting : pending) {
      if (pending.has(id)) batch.add(id)
      if (batch.size === MAX_REREADS) break
    }
    if (followUp && batch.size < MAX_REREADS) {
      for (const id of visibleEntries(sessionId)) {
        if (pending.has(id)) batch.add(id)
        if (batch.size === MAX_REREADS) break
      }
    }
    if (!batch.size) return
    const before = pending.size
    queue.running = true
    try {
      await read([...batch])
    } finally {
      queue.running = false
    }
    if (rereads.get(sessionId) !== queue || !queue.schedule) return
    for (const id of batch) if (!pending.has(id)) waiting.delete(id)
    if (!pending.size) rereads.delete(sessionId)
    else if (pending.size < before) schedule(REREAD_PAUSE_MS)
  }
  queue.schedule = schedule
  void run(false)
}

/** `unread` are those an earlier page left unsure that were not read again since. */
export function joinLatestPage(
  previous: Pick<Replica, 'state' | 'older' | 'gap'> | undefined,
  snapshot: SessionSnapshot,
  unread?: ReadonlySet<string>,
): JoinedPage {
  const latest = threadFromSnapshot(snapshot)
  const alone: JoinedPage = {
    state: latest,
    older: snapshot.older,
    gap: null,
    page: null,
    unsure: new Set(),
    waiting: new Set(),
  }
  const first = latest.order[0]
  if (!previous?.state || first === undefined || snapshot.older === null) return alone

  const { byId } = previous.state
  const held: string[] = previous.state.order.filter((id) => !isOptimisticSendingId(id))
  const gapAt = previous.gap ? held.indexOf(previous.gap.beforeEntryId) : -1
  // Nothing tells which of the entries held come after what the gap left out.
  if (previous.gap && gapAt < 0) return alone
  const before = previous.gap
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
  const unsure = kept.filter((id) => unread?.has(id) || mayChange(byId[id]!))
  // With no entry in common, the last one kept tells whether the host took any of them back.
  const last = kept.at(-1)!
  if (joint < 0 && unsure.at(-1) !== last) unsure.push(last)
  unsure.reverse()
  const waiting = new Set(unsure.filter((id) => isEntryWaiting(byId[id]!)))
  return {
    state: prependEntries(latest, entries),
    older: previous.older,
    gap,
    page: { entryId: first, older: snapshot.older },
    unsure: prioritize(snapshot.session.id, unsure, waiting, joint < 0),
    waiting,
  }
}

/**
 * The gap after patches took `before` to `after`. When they took back the entry after it, what it
 * left out is still there, so it stays until a snapshot tells where the thread goes on; when they
 * took back entries before it too, nothing is left out any more.
 */
export function gapAfter(
  gap: HistoryGap,
  before: ThreadState,
  after: ThreadState,
): HistoryGap | null {
  if (gap.beforeEntryId in after.byId || !(gap.beforeEntryId in before.byId)) return gap
  const last = before.order[before.order.indexOf(gap.beforeEntryId) - 1]
  return last === undefined || last in after.byId ? { ...gap, loading: false } : null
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

/** Whether more may come to the entry: it still streams, runs or waits, or can be asked anew. */
function mayChange(entry: ThreadEntry): boolean {
  if (entry.kind === 'artifact') return entry.action !== 'delete'
  if (entry.kind === 'turn_end') return entry.usage === undefined
  if (
    entry.kind === 'settings_change' ||
    entry.kind === 'mcp_change' ||
    entry.kind === 'extension_change'
  ) {
    const outcome = entry.outcome
    if (!outcome) return true
    if (outcome.kind !== 'changed' && outcome.kind !== 'done') return false
    return !outcome.undone && !outcome.stale
  }
  // The agent can put an answered card back to waiting under the same id.
  if (entry.kind === 'decision' || entry.kind === 'genui') return true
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

/** Marks loaded replicas matching `match` stale and clears stale per-entry unverified marks. */
export function markStaleReplicas(
  replicas: Record<string, Replica>,
  match?: (sessionId: string) => boolean,
): Record<string, Replica> | null {
  let next: Record<string, Replica> | null = null
  for (const [sessionId, replica] of Object.entries(replicas)) {
    if (!replica.state || (replica.stale && !replica.unverifiedWaiting)) continue
    if (match && !match(sessionId)) continue
    next ??= { ...replicas }
    next[sessionId] = { ...replica, stale: true, unverifiedWaiting: undefined }
  }
  return next
}

/** Removes `entryId` from an `unverifiedWaiting` set, returning undefined when empty. */
export function dropUnverifiedWaiting(
  unverified: ReadonlySet<string> | undefined,
  entryId: string,
): ReadonlySet<string> | undefined {
  if (!unverified?.has(entryId)) return unverified
  if (unverified.size === 1) return undefined
  const next = new Set(unverified)
  next.delete(entryId)
  return next
}

/** Keeps only unverified waiting ids still present in `state.byId`, or undefined when empty. */
export function pruneUnverifiedWaiting(
  unverified: ReadonlySet<string> | undefined,
  state: ThreadState,
): ReadonlySet<string> | undefined {
  if (!unverified?.size) return undefined
  let next: Set<string> | null = null
  for (const id of unverified) {
    if (id in state.byId) continue
    next ??= new Set(unverified)
    next.delete(id)
  }
  if (!next) return unverified
  return next.size > 0 ? next : undefined
}

/** Clears waiting ids confirmed or removed by `patches`, keeping identity when unchanged. */
export function updateUnverifiedWaitingFromPatches(
  unverified: ReadonlySet<string> | undefined,
  patches: readonly Patch[],
  state: ThreadState,
): ReadonlySet<string> | undefined {
  if (!unverified?.size) return undefined
  let next: Set<string> | null = null
  const drop = (id: string): void => {
    if (!(next ?? unverified).has(id)) return
    next ??= new Set(unverified)
    next.delete(id)
  }
  for (const patch of patches) {
    if (patch.op === 'thread.reset') return undefined
    if (patch.op === 'entry.add') drop(patch.entry.id)
    else if (
      patch.op === 'entry.update' ||
      patch.op === 'entry.appendText' ||
      patch.op === 'entry.appendOutput'
    ) {
      drop(patch.id)
    }
  }
  return pruneUnverifiedWaiting(next ?? unverified, state)
}

const MAX_REREAD_RETRIES = 3

export interface RereadKeptHost {
  isCurrent(): boolean
  readReplica(): Replica | undefined
  writeReplica(replica: Replica): void
  flushFrame(): void
  onFailed(error: unknown): void
  onDropBefore(): void
  onRefetchWhole(): void
}

/**
 * Reads again, one by one, entries kept from an earlier page. Clears each verified id from
 * `replica.unverifiedWaiting` once confirmed by the host or removed by a patch.
 */
export async function runRereadBatch(
  sessionId: string,
  unsure: Set<string>,
  pageEntryId: string,
  batch: string[],
  io: RereadKeptHost,
): Promise<void> {
  let retries = 0
  for (let left = MAX_REREADS; left > 0 && batch.length && io.isCurrent(); left--) {
    const entryId = batch[0]!
    const held = io.readReplica()
    const before = held?.state?.byId[entryId]
    if (!before) {
      unsure.delete(batch.shift()!)
      if (held?.unverifiedWaiting?.has(entryId)) {
        io.writeReplica({
          ...held,
          unverifiedWaiting: dropUnverifiedWaiting(held.unverifiedWaiting, entryId),
        })
      }
      retries = 0
      continue
    }
    try {
      const entry = await host('sessions.entry', { sessionId, entryId })
      if (!io.isCurrent()) return
      // The host sends a session's patches before the entry, which has what they changed.
      io.flushFrame()
      if (!io.isCurrent()) return
      const replica = io.readReplica()
      const action = classifyRereadEntry(before, replica?.state?.byId[entryId], entry)
      if (action === 'reread' && retries < MAX_REREAD_RETRIES) {
        retries++
        continue
      }
      unsure.delete(batch.shift()!)
      retries = 0
      if (!replica?.state) continue
      const unverifiedWaiting = dropUnverifiedWaiting(replica.unverifiedWaiting, entryId)
      if (action === 'apply') {
        const byId = { ...replica.state.byId, [entryId]: entry }
        io.writeReplica({ ...replica, state: { ...replica.state, byId }, unverifiedWaiting })
      } else if (unverifiedWaiting !== replica.unverifiedWaiting) {
        io.writeReplica({ ...replica, unverifiedWaiting })
      }
    } catch (error: unknown) {
      if (!io.isCurrent()) return
      const code = errorCode(error)
      if (code !== 'not_found' && code !== 'unknown_method') {
        // Keep the unread ids for the next snapshot without retrying a failed batch on a timer.
        delete rereads.get(sessionId)!.schedule
        io.onFailed(error)
        return
      }
      io.flushFrame()
      if (!io.isCurrent()) return
      const latest = io.readReplica()
      const action = classifyMissingKeptEntry(latest?.state?.byId, entryId, pageEntryId)
      if (action === 'drop_before') return io.onDropBefore()
      if (action === 'refetch_whole') {
        rereads.delete(sessionId)
        io.onRefetchWhole()
        return
      }
      // It was taken back just now, which its patch told; those before it are still to be read.
      unsure.delete(batch.shift()!)
      if (latest?.unverifiedWaiting?.has(entryId)) {
        io.writeReplica({
          ...latest,
          unverifiedWaiting: dropUnverifiedWaiting(latest.unverifiedWaiting, entryId),
        })
      }
      retries = 0
    }
  }
}
