import { isConfigValue } from '@shared/thread'
import type { SessionOptions } from '../connection'
import {
  buildSpeedOption,
  fastTier,
  FAST_ID,
  SERVICE_TIER_ID,
  STANDARD_SERVICE_TIER,
} from './config'
import { isRecord } from './configured-mcp'
import type { ConfigReadResponse, Model } from './protocol'

/** Replay can precede the session manager's normal option validation. */
export function userTier(speed: string | boolean, model: Model | undefined): string {
  const option = buildSpeedOption(model)
  if (!option || !isConfigValue(option, speed)) return STANDARD_SERVICE_TIER
  if (speed === true) return fastTier(model) ?? STANDARD_SERVICE_TIER
  return speed || STANDARD_SERVICE_TIER
}

export function applyInitialRelaySpeed(
  options: SessionOptions,
  values: Readonly<Record<string, string | boolean>>,
): void {
  if (!options.providerLaunch?.codexThreadConfig) return
  const speed = values[SERVICE_TIER_ID] ?? values[FAST_ID]
  if (speed !== undefined) options.initialServiceTier = speed
}

function relayAddress(value: unknown): string | null {
  if (typeof value !== 'string' || !/^https?:\/\/[^/]/i.test(value.trim())) return null
  const url = URL.parse(value)
  if (!url || url.username || url.password || url.search || url.hash) return null
  // A host can serve several tenants. Only the optional API suffix is interchangeable.
  return url.origin + url.pathname.replace(/\/+$/, '').replace(/\/v1$/i, '')
}

function entry(config: unknown, name: string) {
  if (!isRecord(config) || !isRecord(config.model_providers)) return null
  const provider = config.model_providers[name]
  return isRecord(provider) ? provider : null
}

/** Return the managed config only for a verified match. Never copy the native entry itself. */
export function matchingRelayConfig(
  response: ConfigReadResponse,
  projectTrusted: boolean,
  provider: { modelProvider: string; config: Record<string, unknown> },
): Record<string, unknown> | null {
  const config: unknown = response.config
  if (!isRecord(config) || typeof config.model_provider !== 'string') return null
  const name = config.model_provider
  const native = entry(config, name)
  const address = relayAddress(native?.base_url)
  const managed = entry(provider.config, provider.modelProvider)
  if (!address || !managed || address !== relayAddress(managed.base_url)) return null
  // The merged config can include a project Codex trusts but the session does not.
  for (const layer of response.layers ?? []) {
    if (projectTrusted || layer.name?.type !== 'project') continue
    const source: unknown = layer.config
    if (isRecord(source) && ('model_provider' in source || entry(source, name))) return null
  }
  const providers = provider.config.model_providers
  if (native?.supports_websockets !== true || !isRecord(providers)) return provider.config
  return {
    ...provider.config,
    model_providers: {
      ...providers,
      [provider.modelProvider]: { ...managed, supports_websockets: true },
    },
  }
}

/**
 * Extracts the effective `service_tier` from `config/read`, honoring `projectTrusted` so
 * untrusted project layers cannot override the user's configured tier.
 */
export function extractConfiguredServiceTier(
  response: ConfigReadResponse,
  projectTrusted: boolean,
): string | null {
  const readTier = (value: unknown): string | null => {
    if (!isRecord(value)) return null
    const raw = typeof value.service_tier === 'string' ? value.service_tier : value.serviceTier
    if (typeof raw !== 'string') return null
    const trimmed = raw.trim()
    return trimmed === '' ? null : trimmed
  }
  if (Array.isArray(response.layers) && response.layers.length > 0) {
    let tier: string | null = null
    let ignoredProjectTier = false
    for (const layer of [...response.layers].reverse()) {
      const layerTier = readTier(layer.config)
      if (layerTier === null) continue
      const active = projectTrusted || layer.name?.type !== 'project'
      if (!active) {
        ignoredProjectTier = true
        continue
      }
      tier = layerTier
    }
    if (tier !== null || ignoredProjectTier) return tier
  }
  return readTier(response.config)
}
