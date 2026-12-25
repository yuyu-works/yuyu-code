import { describe, expect, it } from 'vitest'
import {
  bufferPendingBatch,
  classifyPendingBatch,
  clonePatchBatch,
  firstSeq,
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
})
