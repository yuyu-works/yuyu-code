import { deriveProviderOriginBase, type ModelProvider } from '../providers'
import { balanceSums, money, moneyNeeds, moneyOrder, type UsageProvider } from './usage-accounts'

export interface WalletSource extends UsageProvider {
  name: string
  hostId: string | null
  agents: string[]
  provider?: Pick<ModelProvider, 'id' | 'presetId' | 'endpoints' | 'key' | 'currency'>
}

// A missing key suffix or an unrecognizable endpoint is never evidence of a match.
function accountKey(w: WalletSource): string {
  const p = w.provider
  const suffix = p?.key.last4
  const separate = JSON.stringify(['single', w.id])
  if (!p || !suffix?.trim()) return separate
  const currency = w.balance?.currency || p.currency
  if (p.presetId) return JSON.stringify(['preset', p.presetId, suffix, currency])
  const base = deriveProviderOriginBase(p.endpoints)
  return base ? JSON.stringify(['custom', new URL(base).hostname, suffix, currency]) : separate
}

function latest<T extends WalletSource>(a: T, b: T): T {
  if (!a.balance) return b.balance ? b : a
  if (!b.balance) return a
  if (!!a.balance.error !== !!b.balance.error) return a.balance.error ? b : a
  return a.balance.fetchedAt >= b.balance.fetchedAt ? a : b
}

// An account contributes once to the sum. Its separately named configurations
// keep their own cards, actions and attention counts.
export function usageWallets<T extends WalletSource>(
  sources: readonly T[],
  online: ReadonlySet<string>,
) {
  const accounts = new Map<string, T>()
  const cards = new Map<string, T[]>()
  const names = new Map<string, number>()
  for (const source of sources) {
    const account = accountKey(source)
    const best = accounts.get(account)
    accounts.set(account, best ? latest(best, source) : source)
    const key = JSON.stringify([account, source.name])
    const copies = cards.get(key)
    if (copies) copies.push(source)
    else {
      cards.set(key, [source])
      names.set(source.name, (names.get(source.name) ?? 0) + 1)
    }
  }
  const connected = (w: T) => w.hostId === null || online.has(w.hostId)
  const all = Array.from(cards.values(), (copies) => {
    const reading = copies.reduce(latest)
    const target = connected(reading) ? reading : (copies.find(connected) ?? reading)
    return {
      ...reading,
      id: copies[0]!.id,
      hostId: target.hostId,
      provider: target.provider,
      agents: [...new Set(copies.flatMap((w) => w.agents))],
      showHost: names.get(reading.name)! > 1,
    }
  })
  const index = new Map(all.map((w) => [w.id, w]))
  const ordered = moneyOrder(all)
  const visible = ordered.cards.map((id) => index.get(id)!)
  const blind = ordered.none.map((id) => index.get(id)!)
  const totals = balanceSums(Array.from(accounts.values(), money))
  const readAt = Math.max(0, ...all.map((w) => w.balance?.fetchedAt ?? 0))
  return { all, visible, blind, totals, readAt, needs: moneyNeeds(all) }
}
