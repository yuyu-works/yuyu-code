import { isOptimisticSendingId, isValidEntryId, type PatchBatch, type ThreadEntry } from './thread'

/** The first seq a batch covers: its own, or the first of those it merges. */
export function firstSeq(batch: Pick<PatchBatch, 'seq' | 'from'>): number {
  return batch.from ?? batch.seq
}

/** Copies a patch batch into an owned record with an explicit `from` cursor. */
export function clonePatchBatch(batch: PatchBatch): PatchBatch {
  return {
    sessionId: batch.sessionId,
    seq: batch.seq,
    from: firstSeq(batch),
    epoch: batch.epoch,
    patches: [...batch.patches],
  }
}

/**
 * Buffers `batch` behind an in-flight snapshot for `sessionId`, dropping the buffered list and
 * marking `overflow` once `limit` batches are already waiting.
 */
export function bufferPendingBatch(
  pending: Map<string, PatchBatch[]>,
  overflow: Set<string>,
  sessionId: string,
  batch: PatchBatch,
  limit: number,
): void {
  if (overflow.has(sessionId)) return
  const list = pending.get(sessionId) ?? []
  if (list.length >= limit) {
    pending.delete(sessionId)
    overflow.add(sessionId)
    return
  }
  list.push(batch)
  pending.set(sessionId, list)
}

/**
 * Buffers an already-queued batch (if any) followed by a newly arrived batch individually while
 * a snapshot is in flight so they do not merge across the returning snapshot's `seq`.
 */
export function bufferInFlightBatch(
  pending: Map<string, PatchBatch[]>,
  overflow: Set<string>,
  batch: PatchBatch,
  prior: PatchBatch | undefined,
  limit: number,
): void {
  if (prior) bufferPendingBatch(pending, overflow, batch.sessionId, prior, limit)
  bufferPendingBatch(pending, overflow, batch.sessionId, clonePatchBatch(batch), limit)
}

export type PendingBatchAction = 'skip' | 'apply' | 'refetch'

/**
 * Classifies a buffered patch batch against a snapshot (or replica) already at `seq`:
 * - `skip`: the batch ends at or before `seq` and is already covered.
 * - `apply`: the batch starts right at `seq + 1` and continues contiguously.
 * - `refetch`: the batch either straddles `seq` (`from <= seq < seqEnd`) or leaves a gap
 *   (`from > seq + 1`), so a fresh snapshot is required instead of silently dropping the tail.
 */
export function classifyPendingBatch(
  seq: number,
  batch: Pick<PatchBatch, 'seq' | 'from'>,
): PendingBatchAction {
  if (batch.seq <= seq) return 'skip'
  return firstSeq(batch) === seq + 1 ? 'apply' : 'refetch'
}

export interface PendingBatchPlan<T extends Pick<PatchBatch, 'seq' | 'from'>> {
  /** Contiguous batches starting at `snapshotSeq + 1` that can be applied in sequence order. */
  apply: T[]
  /** True when a straddling batch or sequence gap requires fetching another snapshot. */
  refetch: boolean
}

/**
 * Orders buffered batches from the same host epoch against `snapshotSeq`, skipping batches
 * already covered by the snapshot, taking contiguous batches from `snapshotSeq + 1`, and
 * flagging `refetch` whenever a straddling or gapped batch prevents applying the remaining tail.
 */
export function planPendingBatches<T extends Pick<PatchBatch, 'seq' | 'from'>>(
  snapshotSeq: number,
  buffered: readonly T[],
): PendingBatchPlan<T> {
  const sorted = [...buffered].sort((a, b) => a.seq - b.seq || firstSeq(b) - firstSeq(a))
  const apply: T[] = []
  let seq = snapshotSeq
  for (const batch of sorted) {
    const action = classifyPendingBatch(seq, batch)
    if (action === 'skip') continue
    if (action === 'refetch') return { apply, refetch: true }
    apply.push(batch)
    seq = batch.seq
  }
  return { apply, refetch: false }
}

export type MissingKeptEntryAction = 'ignore' | 'drop_before' | 'refetch_whole'

/**
 * Decides how to handle a `not_found` / `unknown_method` response while re-reading a kept entry:
 * - `ignore`: the entry already left the replica (a live patch took it back).
 * - `drop_before`: the entry is still held and the latest page's first entry is still present, so
 *   trimming before that boundary discards the stale kept prefix cleanly.
 * - `refetch_whole`: the entry is still held, but the latest page's first entry was also taken
 *   back, so trimming to it is impossible and the latest page must be refetched whole.
 */
export function classifyMissingKeptEntry(
  byId: Readonly<Record<string, unknown>> | undefined,
  entryId: string,
  pageEntryId: string,
): MissingKeptEntryAction {
  if (!byId || !(entryId in byId)) return 'ignore'
  return pageEntryId in byId ? 'drop_before' : 'refetch_whole'
}

export type RereadEntryAction = 'skip' | 'apply' | 'reread'

/**
 * Decides whether a `sessions.entry` response may replace `latest` in the replica:
 * - `skip`: the entry is no longer present in the replica.
 * - `reread`: a live patch changed the entry while the `sessions.entry` response (such as a
 *   >64 KB card on the bulk stream lane) was in flight, or `fetched` carries a lower `version`
 *   than `latest`. Writing `fetched` would roll back newer state, so re-read instead.
 * - `apply`: the entry stayed untouched while the request was in flight and `fetched` is not older.
 */
export function classifyRereadEntry(
  before: ThreadEntry | undefined,
  latest: ThreadEntry | undefined,
  fetched: ThreadEntry,
): RereadEntryAction {
  if (!latest) return 'skip'
  if (latest !== before) return 'reread'
  if (
    'version' in fetched &&
    'version' in latest &&
    typeof fetched.version === 'number' &&
    typeof latest.version === 'number' &&
    fetched.version < latest.version
  ) {
    return 'reread'
  }
  return 'apply'
}

export interface GapBounds {
  from: number
  before: number
  beforeEntryId: string
}

/**
 * Whether `latest` still holds the live gap `loadGap` started fetching for.
 * After `flushFrame()`, a same-frame `thread.truncate` can remove `beforeEntryId` from `byId`
 * while `gapAfter` keeps the gap bounds intact until a snapshot settles it; checking
 * `beforeEntryId in byId` stops `loadGap` from advancing or clearing the gap when
 * `insertEntriesBefore` would be a no-op.
 */
export function canApplyGapLoad(
  latest:
    | { state: { byId: Readonly<Record<string, unknown>> } | null; gap: GapBounds | null }
    | undefined,
  requested: GapBounds,
): boolean {
  if (!latest?.state || !latest.gap) return false
  if (!(latest.gap.beforeEntryId in latest.state.byId)) return false
  return (
    latest.gap.beforeEntryId === requested.beforeEntryId &&
    latest.gap.from === requested.from &&
    latest.gap.before === requested.before
  )
}

export interface JumpAnchor {
  hasGap: boolean
  before: number
  entryId: string | null
}

/**
 * Extracts the tail anchor that `loadForJump` fetches below: either the live tail right after an
 * existing gap, or the first real entry of the loaded prefix before `older`.
 */
export function jumpAnchorOf(replica: {
  state: { order: readonly string[] } | null
  older: number | null
  gap: GapBounds | null
}): JumpAnchor | null {
  if (!replica.state) return null
  if (replica.gap !== null) {
    return { hasGap: true, before: replica.gap.before, entryId: replica.gap.beforeEntryId }
  }
  if (replica.older === null) return null
  const entryId =
    replica.state.order.find((id) => isValidEntryId(id) && !isOptimisticSendingId(id)) ?? null
  return { hasGap: false, before: replica.older, entryId }
}

export type JumpApplyDecision =
  | { kind: 'replace'; gap: GapBounds | null }
  | { kind: 'prepend' }
  | { kind: 'retry' }
  | { kind: 'refetch_then_retry' }

/**
 * Decides how a completed `loadForJump` window should apply to `latest` after `flushFrame()`:
 * - `retry`: the tail anchor or gap changed while the jump was in flight (e.g., the first loaded
 *   entry was truncated, or a refresh from another pane introduced a gap), so re-run the jump
 *   against the updated anchor instead of overwriting the gap or losing the middle span.
 * - `refetch_then_retry`: the loaded tail was truncated empty while `older > 0`, leaving no entry
 *   to anchor a required history gap; fetch a snapshot to recover the live tail before retrying.
 * - `replace`: the anchor entry still matches; replace the prefix before it and attach `gap` when
 *   `windowNewer < requested.before`.
 * - `prepend`: no anchor entry exists and `window` reaches all the way to `requested.before`.
 */
export function classifyJumpWindowApply(
  requested: JumpAnchor,
  latest:
    | {
        state: { order: readonly string[]; byId: Readonly<Record<string, unknown>> } | null
        older: number | null
        gap: GapBounds | null
      }
    | undefined,
  windowNewer: number | null,
): JumpApplyDecision {
  if (!latest?.state) return { kind: 'retry' }
  const current = jumpAnchorOf(latest)
  if (
    !current ||
    current.hasGap !== requested.hasGap ||
    current.before !== requested.before ||
    current.entryId !== requested.entryId
  ) {
    return { kind: 'retry' }
  }
  const needsGap = windowNewer !== null && windowNewer < requested.before
  if (requested.entryId !== null) {
    if (!(requested.entryId in latest.state.byId)) return { kind: 'retry' }
    return {
      kind: 'replace',
      gap: needsGap
        ? { from: windowNewer, before: requested.before, beforeEntryId: requested.entryId }
        : null,
    }
  }
  return needsGap ? { kind: 'refetch_then_retry' } : { kind: 'prepend' }
}

/** Whether the entry after the gap was taken back, which only a new snapshot settles. */
export function hasLostGap(replica: {
  state: { byId: Readonly<Record<string, unknown>> } | null
  gap: Pick<GapBounds, 'beforeEntryId'> | null
}): boolean {
  return (
    replica.state !== null &&
    replica.gap !== null &&
    !(replica.gap.beforeEntryId in replica.state.byId)
  )
}

/** Builds the `sessions.pageWindow` query for a jump below `tailBefore`. */
export function jumpWindowParams(
  tailBefore: number,
  target: { pos: number | null; entryId?: string },
): { before: number; from?: number; entryId?: string; alignTurn: boolean } {
  if (target.pos !== null && target.pos < tailBefore) {
    return { before: tailBefore, from: target.pos, alignTurn: true }
  }
  if (target.entryId) return { before: tailBefore, entryId: target.entryId, alignTurn: true }
  if (target.pos !== null) {
    return { before: tailBefore, from: Math.max(0, tailBefore - 1), alignTurn: true }
  }
  return { before: tailBefore, from: 0, alignTurn: true }
}
