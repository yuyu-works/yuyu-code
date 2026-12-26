// What is kept of the subscription of the account an agent is on, in memory and in the file of the
// agents. It stays on this computer: never logged, reported or synced.

import { isCalendarDay, type SubscriptionFacts } from '@shared/agent-subscription'
import { time } from '../vendor-usage/common'
import type { LimitsOwner } from './limits-owner'

export interface KeptSubscription extends SubscriptionFacts {
  /** The account it is of; absent while nothing names that account. */
  owner?: LimitsOwner
  /** Whether it renews by itself, once the user said so. */
  renews?: boolean
  /** When the vendor first and last refused a request since the subscription stopped. */
  stopped?: { at: number; seenAt: number }
}

export const isTime = (value: unknown): value is number =>
  typeof value === 'number' && value >= Date.UTC(2000, 0, 1) && value < Date.UTC(2101, 0, 1)

/** Apply the same calendar bounds to vendor timestamps as to saved subscriptions. */
export function subscriptionTime(value: unknown): number | null {
  const at = time(value)
  return isTime(at) ? at : null
}

const fieldsOf = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}

/** Whether anything is kept beside whose it is. */
export function keepsAnything(kept: KeptSubscription): boolean {
  const { exact, began, user, renews, stopped } = kept
  return [exact, began, user, renews, stopped].some((part) => part !== undefined)
}

/** Reads one back from the file; a part that does not parse is left out, not the others. */
export function parseKeptSubscription(
  value: unknown,
  ownerOf: (value: unknown) => LimitsOwner | null,
): KeptSubscription | null {
  const { exact, began, user, renews, stopped, ...rest } = fieldsOf(value)
  const { until, checkedAt } = fieldsOf(exact)
  const { day, at: setAt } = fieldsOf(user)
  const { at, seenAt } = fieldsOf(stopped)
  const owner = ownerOf(rest.owner)
  const kept: KeptSubscription = {
    ...(owner ? { owner } : {}),
    ...(isTime(until) ? { exact: { until, ...(isTime(checkedAt) ? { checkedAt } : {}) } } : {}),
    ...(isTime(began) ? { began } : {}),
    ...(isCalendarDay(day) && isTime(setAt) ? { user: { day, at: setAt } } : {}),
    ...(typeof renews === 'boolean' ? { renews } : {}),
    ...(isTime(at) ? { stopped: { at, seenAt: isTime(seenAt) ? seenAt : at } } : {}),
  }
  return keepsAnything(kept) ? kept : null
}
