// A provider's key is for the hosts its user gave it for. Sync brings addresses and keys one by
// one, so each key keeps the origins it was given for and goes nowhere else.

import { LEFT_OUT, providerQueryCredentials } from '../left-out-values'
import {
  isLocalEndpoints,
  isProviderProtocol,
  needsHeldKey,
  PROVIDER_PROTOCOLS,
  type ModelProvider,
  type ProviderEndpoints,
} from '../providers'

/** Only an origin and its credential parameters, indexed by protocol and origin. */
export type HeldProviderQueries = Record<string, string>

export function isHeldProviderQueries(raw: unknown): raw is HeldProviderQueries {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  return Object.entries(raw).every(([slot, value]) => {
    const protocol = slot.slice(0, slot.indexOf(':'))
    if (!isProviderProtocol(protocol) || typeof value !== 'string') return false
    const url = URL.parse(value)
    return (
      url !== null &&
      slot === protocol + ':' + url.origin &&
      providerQueryCredentials(url) === value
    )
  })
}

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

/** What the host holds once an edit is saved, until its user enters it again. */
export function heldByEdit(
  { key, credentialOrigins }: Pick<ModelProvider, 'key' | 'credentialOrigins'>,
  { endpoints, authKind, headers }: Pick<ModelProvider, 'endpoints' | 'authKind' | 'headers'>,
): { key: boolean; headers: boolean } {
  if (!credentialOrigins || isGivenFor(credentialOrigins, endpoints)) {
    return { key: false, headers: false }
  }
  const isLocal = isLocalEndpoints(endpoints)
  return {
    key: needsHeldKey({ key: { ...key, held: key.set }, isLocal, authKind }),
    // The editor gets stored values masked, so one left masked is still the stored one.
    headers: Object.values(headers).includes(LEFT_OUT),
  }
}
