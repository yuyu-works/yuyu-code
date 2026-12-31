import { isProviderKeyQuota } from '../agent-providers'
import { NO_BALANCE_ENDPOINT_ERROR, type ModelProvider } from '../providers'

/**
 * What a custom API's balance says, as Settings reads and refreshes it. A balance not read yet, a
 * failed read and a provider that reports none stay apart from an empty balance; `keyQuota` tells
 * an API key's quota from the account's balance.
 */
export type ApiReading =
  | {
      kind: 'quota'
      keyQuota: true
      /** What is left as the gateway reports it, below zero when the key is overdrawn. */
      left: number
      limit: number
      /** The share of the cap used, at most all of it. */
      usedPercent: number
      currency: string
    }
  | { kind: 'amount'; keyQuota: boolean; amount: number; currency: string }
  | { kind: 'unlimited' | 'unsupported' | 'failed' | 'unread' | 'unknown'; keyQuota: boolean }

/** A custom API's reading; `unknown` while the provider list is not here or lacks the provider. */
export function apiReading(
  provider: Pick<ModelProvider, 'isLocal' | 'balanceSpec' | 'balance'> | undefined,
): ApiReading {
  if (!provider) return { kind: 'unknown', keyQuota: false }
  const { balance, balanceSpec } = provider
  const keyQuota = isProviderKeyQuota(balance, balanceSpec)
  if (provider.isLocal || !balanceSpec) return { kind: 'unsupported', keyQuota }
  if (!balance) return { kind: 'unread', keyQuota }
  if (balance.error) {
    // Detection that finds no balance endpoint is how a provider turns out to report none; one
    // that could not ask failed like any other read.
    const none = balanceSpec.reader === 'auto' && balance.error === NO_BALANCE_ENDPOINT_ERROR
    return { kind: none ? 'unsupported' : 'failed', keyQuota }
  }
  if (balance.unlimited) return { kind: 'unlimited', keyQuota: true }
  const amount = balance.total
  if (amount === null || !Number.isFinite(amount)) return { kind: 'unknown', keyQuota }
  const limit = balance.limit
  if (keyQuota && limit !== undefined && Number.isFinite(limit) && limit > 0) {
    const used = Math.min(Math.max(limit - amount, 0), limit)
    return {
      kind: 'quota',
      keyQuota: true,
      left: amount,
      limit,
      usedPercent: Math.round((used / limit) * 100),
      currency: balance.currency,
    }
  }
  return { kind: 'amount', keyQuota, amount, currency: balance.currency }
}
