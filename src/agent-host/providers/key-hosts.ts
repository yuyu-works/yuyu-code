// yuyu: Keeps a provider's key on the hosts of the addresses its user picked or typed.

import {
  PROVIDER_PROTOCOLS,
  type ProviderBalanceSpec,
  type ProviderEndpoints,
  type ProviderPreset,
} from '@shared/providers'
import { readerBalanceUrl } from './balance'

const trimmed = (url: string | undefined): string => url?.trim().replace(/\/+$/, '') ?? ''

function hostOf(url: string | undefined): string | null {
  try {
    return new URL(url ?? '').host.toLowerCase()
  } catch {
    return null
  }
}

/** Whether the preset lists every one of the addresses, so that none is the user's own. */
export function presetListsEndpoints(
  preset: Pick<ProviderPreset, 'endpoints' | 'routes'>,
  endpoints: ProviderEndpoints,
): boolean {
  const lists = [preset.endpoints, ...(preset.routes ?? []).map((route) => route.endpoints)]
  const used = PROVIDER_PROTOCOLS.filter((protocol) => trimmed(endpoints[protocol]))
  return (
    used.length > 0 &&
    used.every((protocol) =>
      lists.some((list) => trimmed(list[protocol]) === trimmed(endpoints[protocol])),
    )
  )
}

/**
 * The balance reading, or null when it would take the key to a host the user never named. A preset
 * and a reader bring the vendor's address along, also where the user typed a relay's addresses.
 */
export function ownBalanceSpec(
  spec: ProviderBalanceSpec | null | undefined,
  endpoints: ProviderEndpoints,
  preset: Pick<ProviderPreset, 'balance'> | null,
): ProviderBalanceSpec | null {
  if (!spec) return null
  const readerUrl = readerBalanceUrl(spec.reader)
  const url = spec.url ?? readerUrl
  // Without an address of its own, the reading asks the provider's.
  if (!url) return spec
  const host = hostOf(url)
  const brought = preset ? [hostOf(readerUrl), hostOf(preset.balance?.url)] : []
  const typed = spec.url !== undefined && !brought.includes(host)
  const inUse = PROVIDER_PROTOCOLS.some((protocol) => hostOf(endpoints[protocol]) === host)
  return typed || (host !== null && inUse) ? spec : null
}
