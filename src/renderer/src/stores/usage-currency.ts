import { create } from 'zustand'
import { readJson, writeJson } from '@renderer/lib/storage'

// The currency the usage page's charts were last switched to, in localStorage. It stays chosen
// while the figures shown have none of it, and another stands in for it.

const KEY = 'kettu.usage-currency'

function load(): string | null {
  const kept = readJson<unknown>(KEY, null)
  return typeof kept === 'string' ? kept : null
}

export const useUsageCurrency = create<{ chosen: string | null }>()(() => ({ chosen: load() }))

export function chooseUsageCurrency(currency: string): void {
  if (useUsageCurrency.getState().chosen === currency) return
  useUsageCurrency.setState({ chosen: currency })
  writeJson(KEY, currency)
}
