import type { PatchBatch } from './thread'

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
