// A provider's key is for the hosts its user gave it for. Sync brings addresses and keys one by
// one, so each key keeps the origins it was given for and goes nowhere else.

import { PROVIDER_PROTOCOLS, type ProviderEndpoints } from '../providers'

/** The origins of a provider's addresses, in order and each once. */
export function keyOriginsOf(endpoints: unknown): string[] {
  const addresses = (endpoints ?? {}) as Partial<Record<keyof ProviderEndpoints, unknown>>
  const origins = PROVIDER_PROTOCOLS.flatMap((protocol) => {
    const address = addresses[protocol]
    if (typeof address !== 'string' || !address.trim()) return []
    return [URL.parse(address.trim())?.origin ?? address.trim()]
  })
  return [...new Set(origins)].sort()
}

/** Whether a key given for `origins` may go to all of the addresses. */
export function isGivenFor(origins: readonly string[], endpoints: unknown): boolean {
  return keyOriginsOf(endpoints).every((origin) => origins.includes(origin))
}
