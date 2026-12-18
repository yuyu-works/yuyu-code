import type { Amount } from '@shared/usage-currency'
import { costsShort } from '@renderer/lib/format'

/** The Usage row's end for today's cost, at most two currencies; null with nothing to pay. */
export function costText(costs: readonly Amount[]): string | null {
  return costs.some(({ amount }) => amount > 0) ? costsShort(costs) : null
}
