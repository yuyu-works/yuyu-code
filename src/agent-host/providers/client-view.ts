import { keepUrlSecrets, LEFT_OUT, sanitizeProviderUrl } from '@shared/left-out-values'
import type {
  DiscoveredConfigProvider,
  ModelProvider,
  ProviderBalanceSpec,
  ProviderEndpoints,
  ProviderStatus,
  ProviderTestResult,
} from '@shared/providers'
import { clientHeaders } from './headers'

function clientUrl(raw: string): string {
  const clean = sanitizeProviderUrl(raw)
  if (!clean) return LEFT_OUT
  return clean.stripped ? clean.url : raw
}

export function clientDiscovery(item: DiscoveredConfigProvider): DiscoveredConfigProvider {
  return { ...item, baseUrl: clientUrl(item.baseUrl) }
}

/** Keep credentials on a round trip, never across origins or over a new credential. */
export function resolveProviderUrl(incoming: string, stored: string | undefined): string {
  if (!stored || sanitizeProviderUrl(incoming)?.stripped !== false) return incoming
  const origin = URL.parse(stored)?.origin
  if (!origin || origin === 'null' || URL.parse(incoming)?.origin !== origin) return incoming
  return keepUrlSecrets(incoming, stored)
}

function clientEndpoints(endpoints: ProviderEndpoints): ProviderEndpoints {
  return Object.fromEntries(
    Object.entries(endpoints).map(([protocol, url]) => [protocol, clientUrl(url)]),
  )
}

function clientBalanceSpec(spec: ProviderBalanceSpec | null): ProviderBalanceSpec | null {
  return spec?.url ? { ...spec, url: clientUrl(spec.url) } : spec
}

function clientProtocols(
  protocols: NonNullable<ProviderStatus['protocols']>,
): ProviderStatus['protocols'] {
  return Object.fromEntries(
    Object.entries(protocols).map(([protocol, result]) => [
      protocol,
      { ...result, url: result.url ? clientUrl(result.url) : result.url },
    ]),
  )
}

/** Both the library and a matched import can return a host provider to a client. */
export function clientProvider(provider: ModelProvider): ModelProvider {
  const { status } = provider
  return {
    ...provider,
    headers: clientHeaders(provider.headers),
    endpoints: clientEndpoints(provider.endpoints),
    credentialOrigins: provider.credentialOrigins?.map(clientUrl),
    balanceSpec: clientBalanceSpec(provider.balanceSpec),
    status: status.protocols ? { ...status, protocols: clientProtocols(status.protocols) } : status,
  }
}

export function clientTestResult(result: ProviderTestResult): ProviderTestResult {
  return {
    ...result,
    ...(result.protocols ? { protocols: clientProtocols(result.protocols) } : {}),
    ...(result.detectedEndpoints
      ? { detectedEndpoints: clientEndpoints(result.detectedEndpoints) }
      : {}),
    ...(result.detectedBalanceSpec
      ? { detectedBalanceSpec: clientBalanceSpec(result.detectedBalanceSpec) }
      : {}),
  }
}
