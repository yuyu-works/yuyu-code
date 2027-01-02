import { PROVIDER_PROTOCOLS, type ModelProvider, type ProviderBalanceScope } from '../providers'
import {
  balanceScope,
  knownScope,
  money,
  moneyNeeds,
  moneyOrder,
  moneyTitle,
  type UsageProvider,
} from './usage-accounts'

export interface WalletSource extends UsageProvider {
  name: string
  hostId: string | null
  agents: string[]
  provider?: Pick<ModelProvider, 'id' | 'presetId' | 'endpoints' | 'key' | 'currency' | 'disabled'>
}

/** The services a provider's money may sit with: its preset, then the host of every address. */
function serviceOrigins({ provider }: WalletSource): string[] {
  const preset = provider?.presetId?.trim()
  const origins = preset ? [JSON.stringify(['preset', preset])] : []
  for (const protocol of PROVIDER_PROTOCOLS) {
    try {
      const url = new URL(provider?.endpoints[protocol]?.trim() ?? '')
      const host = url.hostname.replace(/\.$/, '')
      if (/^https?:$/.test(url.protocol) && !url.username && !url.password && host)
        origins.push(JSON.stringify(['host', host]))
    } catch {
      // An address still being typed names no service.
    }
  }
  return origins
}

const ownCurrency = (w: WalletSource) =>
  (w.balance?.currency || w.provider?.currency || '').trim().toUpperCase()

// A missing key suffix or an unrecognizable endpoint is never evidence of a match.
function keyOf(w: WalletSource): string {
  const suffix = w.provider?.key.last4?.trim()
  const service = serviceOrigins(w)[0]
  return JSON.stringify(suffix && service ? [service, suffix] : ['single', w.id])
}

// A failed refresh keeps the last amount and its time; without one nothing was ever read.
const everRead = ({ balance: b }: WalletSource) =>
  !!b && (!b.error || b.total !== null || !!b.unlimited)

function latest<T extends WalletSource>(a: T, b: T): T {
  if (everRead(a) !== everRead(b)) return everRead(a) ? a : b
  if (!a.balance) return b.balance ? b : a
  if (!b.balance) return a
  const { fetchedAt, error } = a.balance
  if (fetchedAt !== b.balance.fetchedAt) return fetchedAt > b.balance.fetchedAt ? a : b
  return error && !b.balance.error ? b : a
}

// An account contributes once to the sum. Its separately named configurations
// keep their own cards, actions and attention counts. Different keys of one service
// may draw on one wallet, so their balances are never added up.
export function usageWallets<T extends WalletSource>(
  listed: readonly T[],
  online: ReadonlySet<string>,
) {
  const sources = listed.filter((w) => !w.local && !w.provider?.disabled)
  const currencies = new Map<string, Set<string>>()
  for (const source of sources) {
    const currency = ownCurrency(source)
    const key = keyOf(source)
    if (currency) currencies.set(key, (currencies.get(key) ?? new Set<string>()).add(currency))
  }
  // A copy that names no currency takes the one its key is known by, never one of two.
  const currencyOf = (w: T) => {
    const known = currencies.get(keyOf(w))
    return ownCurrency(w) || (known?.size === 1 ? [...known][0]! : '')
  }
  const copyKey = (w: T) => JSON.stringify([keyOf(w), currencyOf(w)])
  const scopes = new Map<string, Set<ProviderBalanceScope>>()
  for (const source of sources) {
    const scope = knownScope(source.balance)
    const copy = copyKey(source)
    if (scope) scopes.set(copy, (scopes.get(copy) ?? new Set<ProviderBalanceScope>()).add(scope))
  }
  const accounts = new Map<string, { best: T; services: Set<string> }>()
  const cards = new Map<string, T[]>()
  const names = new Map<string, number>()
  for (const listing of sources) {
    const copy = copyKey(listing)
    const known = scopes.get(copy)
    // A copy from an older computer takes the one scope its other copies name.
    const shared = known?.size === 1 ? [...known][0] : undefined
    const scope = balanceScope({ ...listing, scope: knownScope(listing.balance) ?? shared })
    const source = { ...listing, scope }
    const account = JSON.stringify([copy, scope])
    const kept = accounts.get(account)
    const services = kept?.services ?? new Set<string>()
    for (const origin of serviceOrigins(source))
      services.add(JSON.stringify([origin, currencyOf(source)]))
    accounts.set(account, { best: kept ? latest(kept.best, source) : source, services })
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
  const readings = Array.from(accounts.values(), ({ best, services }) => ({
    value: money(best),
    services: [...services],
  }))
  const shared = new Map<string, number>()
  for (const { value, services } of readings)
    if ('amount' in value) for (const s of services) shared.set(s, (shared.get(s) ?? 0) + 1)
  const totals = readings.filter(
    ({ value, services }) => !('amount' in value) || services.every((s) => shared.get(s) === 1),
  )
  const separate = totals.length < readings.length
  const title = moneyTitle(
    all,
    totals.map((r) => r.value),
    separate,
  )
  const keysOnly = all.length > 0 && all.every((w) => balanceScope(w) === 'key')
  const readAt = Math.max(0, ...all.map((w) => w.balance?.fetchedAt ?? 0))
  return { all, visible, blind, title, separate, keysOnly, readAt, needs: moneyNeeds(all) }
}
