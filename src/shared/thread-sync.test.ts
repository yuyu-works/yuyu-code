import { describe, expect, it } from 'vitest'
import type { ThreadEntry } from './thread'
import {
  bufferInFlightBatch,
  bufferPendingBatch,
  canApplyGapLoad,
  classifyJumpWindowApply,
  classifyMissingKeptEntry,
  classifyPendingBatch,
  classifyRereadEntry,
  clonePatchBatch,
  firstSeq,
  hasLostGap,
  jumpAnchorOf,
  jumpWindowParams,
  planPendingBatches,
} from './thread-sync'

describe('thread-sync pending batch planning (#1213)', () => {
  it('computes firstSeq from merged or single batches', () => {
    expect(firstSeq({ seq: 5 })).toBe(5)
    expect(firstSeq({ from: 3, seq: 5 })).toBe(3)
  })

  it('classifies covered, contiguous, straddling, and gapped batches', () => {
    expect(classifyPendingBatch(10, { seq: 10 })).toBe('skip')
    expect(classifyPendingBatch(10, { from: 8, seq: 10 })).toBe('skip')
    expect(classifyPendingBatch(10, { seq: 11 })).toBe('apply')
    expect(classifyPendingBatch(10, { from: 11, seq: 13 })).toBe('apply')
    expect(classifyPendingBatch(10, { from: 9, seq: 12 })).toBe('refetch')
    expect(classifyPendingBatch(10, { seq: 12 })).toBe('refetch')
  })

  it('skips batches at or before snapshot seq without requesting a refetch', () => {
    const plan = planPendingBatches(10, [
      { seq: 8, id: 'b8' },
      { from: 9, seq: 10, id: 'b9-10' },
    ])
    expect(plan).toEqual({ apply: [], refetch: false })
  })

  it('applies contiguous unmerged batches arriving across snapshot seq without refetching', () => {
    const plan = planPendingBatches(10, [
      { seq: 12, id: 'b12' },
      { seq: 9, id: 'b9' },
      { seq: 11, id: 'b11' },
      { seq: 10, id: 'b10' },
    ])
    expect(plan).toEqual({
      apply: [
        { seq: 11, id: 'b11' },
        { seq: 12, id: 'b12' },
      ],
      refetch: false,
    })
  })

  it('requests a refetch when a merged batch straddles snapshot seq', () => {
    const plan = planPendingBatches(10, [{ from: 9, seq: 12, id: 'b9-12' }])
    expect(plan).toEqual({ apply: [], refetch: true })
  })

  it('applies the contiguous prefix then requests a refetch on a true sequence gap', () => {
    const plan = planPendingBatches(10, [
      { seq: 11, id: 'b11' },
      { seq: 13, id: 'b13' },
    ])
    expect(plan).toEqual({
      apply: [{ seq: 11, id: 'b11' }],
      refetch: true,
    })
  })

  it('enforces the pending batch cap by clearing buffered entries and marking overflow', () => {
    const pending = new Map()
    const overflow = new Set<string>()
    const b1 = clonePatchBatch({ sessionId: 'S', seq: 1, patches: [] })
    const b2 = clonePatchBatch({ sessionId: 'S', seq: 2, patches: [] })
    const b3 = clonePatchBatch({ sessionId: 'S', seq: 3, patches: [] })
    bufferPendingBatch(pending, overflow, 'S', b1, 2)
    bufferPendingBatch(pending, overflow, 'S', b2, 2)
    expect(pending.get('S')).toEqual([b1, b2])
    expect(overflow.has('S')).toBe(false)
    bufferPendingBatch(pending, overflow, 'S', b3, 2)
    expect(pending.has('S')).toBe(false)
    expect(overflow.has('S')).toBe(true)
  })

  it('buffers a prior queued batch and an incoming batch separately while a snapshot is in flight', () => {
    const pending = new Map()
    const overflow = new Set<string>()
    const prior = clonePatchBatch({ sessionId: 'S', seq: 10, patches: [] })
    bufferInFlightBatch(pending, overflow, { sessionId: 'S', seq: 11, patches: [] }, prior, 4)
    expect(pending.get('S')).toEqual([
      prior,
      { sessionId: 'S', seq: 11, from: 11, epoch: undefined, patches: [] },
    ])
    expect(overflow.has('S')).toBe(false)
  })
})

describe('thread-sync long-thread refresh guards (#1214)', () => {
  const decisionCard = (version: number, status: 'waiting' | 'answered'): ThreadEntry => ({
    kind: 'decision',
    id: 'card',
    format: 1,
    version,
    title: 'Pick one',
    context: '',
    options: [],
    compare: 'side',
    blocking: false,
    status,
    answer: null,
    fallbackMarkdown: '',
    after: null,
    at: 1,
  })

  it('refetches whole page when a missing kept entry cannot trim to a truncated page boundary', () => {
    expect(classifyMissingKeptEntry({ e149: true, new0: true }, 'e149', 'new0')).toBe('drop_before')
    expect(classifyMissingKeptEntry({ e149: true, after0: true }, 'e149', 'new0')).toBe(
      'refetch_whole',
    )
    expect(classifyMissingKeptEntry({ after0: true }, 'e149', 'new0')).toBe('ignore')
  })

  it('re-reads instead of overwriting when a card changed in flight or has a newer version', () => {
    const initial = decisionCard(1, 'waiting')
    const answered = decisionCard(1, 'answered')
    const revised = decisionCard(2, 'waiting')
    expect(classifyRereadEntry(initial, initial, answered)).toBe('apply')
    expect(classifyRereadEntry(initial, answered, initial)).toBe('reread')
    expect(classifyRereadEntry(revised, revised, initial)).toBe('reread')
    expect(classifyRereadEntry(initial, undefined, initial)).toBe('skip')
  })

  it('rejects a gap load when the gap boundary entry was truncated in the same frame', () => {
    const gap = { from: 60, before: 100, beforeEntryId: 'e100' }
    expect(canApplyGapLoad({ state: { byId: { e100: true } }, gap }, gap)).toBe(true)
    expect(canApplyGapLoad({ state: { byId: { after0: true } }, gap }, gap)).toBe(false)
    expect(
      canApplyGapLoad({ state: { byId: { e100: true } }, gap: { ...gap, from: 80 } }, gap),
    ).toBe(false)
  })

  it('retries a jump when the anchor entry or gap changed while the window was in flight', () => {
    const requested = jumpAnchorOf({
      state: { order: ['e540', 'e541'] },
      older: 540,
      gap: null,
    })!
    expect(requested).toEqual({ hasGap: false, before: 540, entryId: 'e540' })

    // Unchanged anchor applies cleanly with a history gap.
    expect(
      classifyJumpWindowApply(
        requested,
        {
          state: { order: ['e540', 'e541'], byId: { e540: true, e541: true } },
          older: 540,
          gap: null,
        },
        160,
      ),
    ).toEqual({
      kind: 'replace',
      gap: { from: 160, before: 540, beforeEntryId: 'e540' },
    })

    // First loaded entry truncated -> retry against the new anchor.
    expect(
      classifyJumpWindowApply(
        requested,
        { state: { order: ['after0'], byId: { after0: true } }, older: 540, gap: null },
        160,
      ),
    ).toEqual({ kind: 'retry' })

    // Another pane's refresh left a gap while e540 remained in byId -> retry instead of overwriting gap.
    expect(
      classifyJumpWindowApply(
        requested,
        {
          state: { order: ['e540', 'new140'], byId: { e540: true, new140: true } },
          older: 540,
          gap: { from: 600, before: 740, beforeEntryId: 'new140' },
        },
        160,
      ),
    ).toEqual({ kind: 'retry' })

    // Tail truncated empty with older > 0 and an unloaded span -> recover tail snapshot before retry.
    const emptyAnchor = { hasGap: false, before: 540, entryId: null }
    expect(
      classifyJumpWindowApply(
        emptyAnchor,
        { state: { order: [], byId: {} }, older: 540, gap: null },
        160,
      ),
    ).toEqual({ kind: 'refetch_then_retry' })
    expect(
      classifyJumpWindowApply(
        emptyAnchor,
        { state: { order: [], byId: {} }, older: 540, gap: null },
        null,
      ),
    ).toEqual({ kind: 'prepend' })
  })

  it('detects lost gaps and builds bounded jump window params', () => {
    const gap = { from: 60, before: 100, beforeEntryId: 'e100' }
    expect(hasLostGap({ state: { byId: { e100: true } }, gap })).toBe(false)
    expect(hasLostGap({ state: { byId: { after0: true } }, gap })).toBe(true)
    expect(hasLostGap({ state: null, gap })).toBe(false)

    expect(jumpWindowParams(540, { pos: 100, entryId: 'e100' })).toEqual({
      before: 540,
      from: 100,
      alignTurn: true,
    })
    expect(jumpWindowParams(540, { pos: null, entryId: 'e100' })).toEqual({
      before: 540,
      entryId: 'e100',
      alignTurn: true,
    })
    expect(jumpWindowParams(540, { pos: 600 })).toEqual({
      before: 540,
      from: 539,
      alignTurn: true,
    })
    expect(jumpWindowParams(540, { pos: null })).toEqual({
      before: 540,
      from: 0,
      alignTurn: true,
    })
  })
})
