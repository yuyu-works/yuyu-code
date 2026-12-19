import { formatProviderAmount } from '@shared/agent-providers'
import { i18n } from '@renderer/lib/i18n'
import { limitLevel, shownPercent, type LimitLevel, type LimitView } from '@renderer/lib/plan-limit'
import type { ApiReading } from './model'

/** A custom API's reading as the sidebar ring, its card and its details write it. */
export interface ApiReadingText {
  /** Whose amount it is, as Settings names it: the account's balance or the API key's quota. */
  label: string
  /** The amount left, or what is known in its place; null while nothing is. */
  value: string | null
  /** The amount written beside the ring, zero included; null when there is none. */
  amount: string | null
  /** A quota with a known cap: its share as the limit view shows it, and how near it is. */
  ring: { percent: number; level: LimitLevel } | null
  /** That share in money, used or left of the cap as the limit view shows it. */
  share: string | null
  /** Whether the value says the last read failed. */
  failed: boolean
}

const STATES = {
  unlimited: 'settings:providers.detail.balance.keyUnlimitedShort',
  unsupported: 'sidebar:account.balanceUnsupported',
  failed: 'sidebar:account.balanceFailed',
  unread: 'settings:providers.detail.balance.notRead',
} as const

/** Amounts are written as Settings writes the provider's balance, so the two read the same. */
export function apiReadingText(reading: ApiReading, view: LimitView): ApiReadingText {
  const label = i18n.t(
    reading.keyQuota
      ? 'settings:providers.detail.balance.keyQuotaGroup'
      : 'settings:providers.detail.balance.group',
  )
  if (reading.kind === 'quota') {
    const left = formatProviderAmount(reading.left, reading.currency)
    const shown = view === 'left' ? reading.left : reading.limit - reading.left
    return {
      label,
      value: left,
      amount: left,
      ring: {
        percent: shownPercent(reading.usedPercent, view),
        level: limitLevel({
          usedPercent: reading.usedPercent,
          state: reading.left <= 0 ? 'reached' : 'ok',
        }),
      },
      share: `${formatProviderAmount(shown, reading.currency)} / ${formatProviderAmount(reading.limit, reading.currency)}`,
      failed: false,
    }
  }
  if (reading.kind === 'amount') {
    const amount = formatProviderAmount(reading.amount, reading.currency)
    return { label, value: amount, amount, ring: null, share: null, failed: false }
  }
  return {
    label,
    value: reading.kind === 'unknown' ? null : i18n.t(STATES[reading.kind]),
    amount: null,
    ring: null,
    share: null,
    failed: reading.kind === 'failed',
  }
}
