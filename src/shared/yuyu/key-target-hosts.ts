import { summarizeImportTargetHosts } from '../provider-links'
import type { ProviderEndpoints } from '../providers'

const hostOf = (url: string | undefined): string | null => URL.parse(url ?? '')?.host ?? null

/**
 * The hosts that get a provider's key once it is tested or added. A preset's balance address gets
 * none of its own accord: only the hosts of the provider's addresses and what the user typed do.
 */
export function keyTargetHosts(input: {
  endpoints: ProviderEndpoints
  baseUrl?: string
  balanceUrl?: string
  presetBalanceUrl?: string
}): string[] {
  const typed = hostOf(input.balanceUrl) !== hostOf(input.presetBalanceUrl)
  return summarizeImportTargetHosts(
    input.endpoints,
    input.baseUrl,
    typed ? input.balanceUrl : undefined,
  )
}
