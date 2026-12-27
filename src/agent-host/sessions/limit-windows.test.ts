import { expect, it } from 'vitest'
import type { LastTurn } from '@shared/agent-host'
import { canUpgradeTurnLimit } from './limit-windows'

const inferred = {
  reason: 'limit',
  endedAt: 1,
  limit: { window: 'five_hour', label: '5-hour', account: 'Agent', resetsAt: null },
} satisfies LastTurn

it('accepts a late limit for a failed turn but needs a reset to enrich an inferred limit', () => {
  const unknown = { resetsAt: null }
  expect(canUpgradeTurnLimit({ reason: 'failed', endedAt: 1 }, unknown)).toBe(true)
  expect(canUpgradeTurnLimit(inferred, unknown)).toBe(false)
  expect(canUpgradeTurnLimit(inferred, { resetsAt: 10 })).toBe(true)
  expect(canUpgradeTurnLimit({ reason: 'end_turn', endedAt: 1 }, { resetsAt: 10 })).toBe(false)
})

it('preserves a cancelled or scheduled continuation and a known reset', () => {
  const later = { resetsAt: 20 }
  expect(canUpgradeTurnLimit({ ...inferred, continuesAt: null }, later)).toBe(false)
  expect(canUpgradeTurnLimit({ ...inferred, continuesAt: 10 }, later)).toBe(false)
  const limit = { ...inferred.limit, resetsAt: 10 }
  expect(canUpgradeTurnLimit({ ...inferred, limit }, later)).toBe(false)
})
