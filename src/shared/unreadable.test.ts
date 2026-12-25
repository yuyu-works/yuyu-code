import { describe, expect, it } from 'vitest'
import { unreadableKindHoldsCleanup, type UnreadableKind } from './unreadable'

describe('unreadableKindHoldsCleanup', () => {
  it.each<UnreadableKind>(['botRequests', 'botHandoffs', 'botRecords'])(
    'returns true for %s, whose kept copy pauses automatic cleanup',
    (kind) => {
      expect(unreadableKindHoldsCleanup(kind)).toBe(true)
    },
  )

  it('returns false for sessions', () => {
    expect(unreadableKindHoldsCleanup('sessions')).toBe(false)
  })
})
