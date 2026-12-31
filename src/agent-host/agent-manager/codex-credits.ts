import { isExhaustedPlanLimit, isIncludedPlanLimit } from '../codex/account'
import type { Slot } from './slot'

export function resetCodexCreditsTracking(slot: Slot): void {
  slot.codexCreditsState = 'unknown'
  slot.codexCreditsObservedAt = 0
  slot.codexWhamAllowedObserved = false
  slot.codexExtraUsageConfirmedByTurnAt = 0
  slot.codexTurnRefreshAt = 0
}

export function syncCodexExhaustionReset(slot: Slot): void {
  if (slot.def.id !== 'codex') return
  const anyExhausted = [...slot.limits.values()].some(
    (limit) => isIncludedPlanLimit(limit) && isExhaustedPlanLimit(limit),
  )
  if (!anyExhausted) {
    slot.codexWhamAllowedObserved = false
    slot.codexExtraUsageConfirmedByTurnAt = 0
  }
}
