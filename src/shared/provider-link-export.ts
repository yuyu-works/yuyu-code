// A link from another source may carry credentials. The desktop only writes this smaller subset.
import { isSensitiveFieldName, providerHeaderTokens } from './left-out-values'
import { classifyHost } from './network-host'
import {
  buildProviderImportLink,
  parseProviderImportLink,
  resolveProviderImportTarget,
} from './provider-links'
import {
  isProviderProtocol,
  PROVIDER_MAX_MODELS,
  PROVIDER_MAX_MODEL_ID_CHARS,
  PROVIDER_MAX_NAME_CHARS,
  PROVIDER_MAX_URL_CHARS,
  PROVIDER_PROTOCOLS,
  type ModelProvider,
  type ProviderEndpoints,
  type ProviderPreset,
} from './providers'
import { withoutKeys } from './yuyu/provider-secrets'

type Source = Pick<
  ModelProvider,
  'kind' | 'presetId' | 'routeId' | 'name' | 'authKind' | 'endpoints' | 'endpointsModified'
> & { models: readonly { id: string }[] }

type CopyResult =
  | 'copied'
  | 'unavailable'
  | 'unsafeAddress'
  | 'unsafeText'
  | 'incompatible'
  | 'tooLong'
  | 'clipboard'

// Names, model IDs and even subdomains can contain pasted keys or a masked key suffix.
const PRIVATE_LABEL =
  /(?:^|[-_])(?:sk|key|sig|signature|basic|redacted|masked|session|gh[pousr]|glpat)(?:[-_]|$)/i

function sensitive(text: string): boolean {
  return (
    withoutKeys(text) !== text ||
    providerHeaderTokens(text).length > 0 ||
    /[a-z0-9]{24}|[a-f0-9]{16}|x{4}|\.{3}/i.test(text) ||
    text.split(/[ .():/]+/).some((part) => isSensitiveFieldName(part) || PRIVATE_LABEL.test(part))
  )
}

// Allow known API roots, not arbitrary path segments (often tenant IDs or access tokens).
const API_PATHS = new Set([
  '/',
  '/api',
  '/v1',
  '/v1beta',
  '/anthropic',
  '/openai',
  '/api/v1',
  '/api/anthropic',
  '/openai/v1',
  '/compatible-mode/v1',
  '/v1beta/openai',
])

function publicEndpoint(raw: string): boolean {
  if (typeof raw !== 'string' || raw.length > PROVIDER_MAX_URL_CHARS) return false
  const url = URL.parse(raw)
  if (!url || url.protocol !== 'https:' || !API_PATHS.has(url.pathname)) return false
  // Compare with the raw input so even empty queries, userinfo, escapes and dot segments fail.
  if (raw !== url.origin + (url.pathname === '/' ? '' : url.pathname)) return false
  const host = url.hostname
  return (
    classifyHost(host).kind === 'hostname' &&
    host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) &&
    !sensitive(host)
  )
}

function sameEndpoints(a: ProviderEndpoints, b: ProviderEndpoints): boolean {
  return PROVIDER_PROTOCOLS.every((protocol) => a[protocol] === b[protocol])
}

function presetLink(provider: Source, presets: readonly ProviderPreset[]) {
  const preset = presets.find((p) => p.id === provider.presetId)
  if (!preset || provider.endpointsModified || provider.authKind !== preset.authKind) {
    return 'incompatible'
  }
  // The confirmation form fills protocols absent from the route from the preset itself.
  const route = preset.routes?.find(
    (r) =>
      (!provider.routeId || r.id === provider.routeId) &&
      sameEndpoints(provider.endpoints, { ...preset.endpoints, ...r.endpoints }),
  )
  if (
    !route &&
    (provider.routeId ||
      preset.routes?.length ||
      !sameEndpoints(provider.endpoints, preset.endpoints))
  ) {
    return 'incompatible'
  }
  const link = buildProviderImportLink({ presetId: preset.id, routeId: route?.id })
  const parsed = parseProviderImportLink(link)
  if (!parsed.ok) return 'incompatible'
  const target = resolveProviderImportTarget(parsed.draft, presets)
  return target.kind === 'preset' && target.preset === preset && target.route === route
    ? { link }
    : 'incompatible'
}

function customLink(provider: Source, presets: readonly ProviderPreset[]) {
  if (provider.kind !== 'custom' || provider.routeId || provider.authKind !== 'bearer') {
    return 'incompatible'
  }
  const endpoints: ProviderEndpoints = {}
  for (const protocol of PROVIDER_PROTOCOLS) {
    const url = provider.endpoints[protocol]
    if (url === undefined) continue
    if (!publicEndpoint(url)) return 'unsafeAddress'
    endpoints[protocol] = url
  }
  const { name } = provider
  if (name.length > PROVIDER_MAX_NAME_CHARS || provider.models.length > PROVIDER_MAX_MODELS) {
    return 'tooLong'
  }
  if (!/^[\p{L}\p{N} ._()-]+$/u.test(name) || sensitive(name)) return 'unsafeText'
  const models: string[] = []
  for (const { id } of provider.models) {
    if (id.length > PROVIDER_MAX_MODEL_ID_CHARS) return 'tooLong'
    if (!/^[a-z0-9][a-z0-9._-]*(?:[/:][a-z0-9][a-z0-9._-]*)*$/i.test(id) || sensitive(id)) {
      return 'unsafeText'
    }
    models.push(id)
  }
  const link = buildProviderImportLink({ name, endpoints, models })
  const parsed = parseProviderImportLink(link)
  if (!parsed.ok) return parsed.reason === 'too_long' ? 'tooLong' : 'incompatible'
  // Import can infer a signed preset by origin, replace paths or drop duplicate model IDs.
  const target = resolveProviderImportTarget(parsed.draft, presets)
  if (
    target.kind !== 'custom' ||
    target.name !== name ||
    !sameEndpoints(target.endpoints, endpoints) ||
    target.models.length !== models.length ||
    target.models.some((id, i) => id !== models[i])
  ) {
    return 'incompatible'
  }
  return { link }
}

/** Only the validated link reaches the clipboard. Errors must never echo input or clipboard data. */
export async function copyProviderLink(
  provider: Source,
  presets: readonly ProviderPreset[] | undefined,
  write: (link: string) => Promise<boolean>,
): Promise<CopyResult> {
  if (!presets) return 'unavailable'
  const protocols = Object.keys(provider.endpoints)
  if (provider.kind === 'plugin' || !protocols.length || !protocols.every(isProviderProtocol)) {
    return 'incompatible'
  }
  const result =
    provider.presetId === null ? customLink(provider, presets) : presetLink(provider, presets)
  if (typeof result === 'string') return result
  try {
    return (await write(result.link)) ? 'copied' : 'clipboard'
  } catch {
    return 'clipboard'
  }
}
