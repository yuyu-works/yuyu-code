// yuyu: A model provider syncs as two items, its addresses and its key, and only together do they
// mean anything: one computer's key with another's address goes to a host nobody gave it to. So
// the two are held, shown and settled as one, and no key is shown in full.

import type { ConfigSyncDomain, SyncConflictCopy } from '@shared/config-sync'
import { isSensitiveFieldName, LEFT_OUT, looksLikeSecretValue } from '@shared/left-out-values'
import { maskKeyLast4, PROVIDER_PROTOCOLS } from '@shared/providers'

const PROVIDER_PREFIX = 'model-provider:'
const KEY_PREFIX = 'provider-key:'

export interface ProviderPair {
  id: string
  provider: { domain: 'optional'; itemId: string }
  key: { domain: 'secrets'; itemId: string }
}

/** The provider an item is a half of, or null for any other item. */
export function providerPairOf(domain: ConfigSyncDomain, itemId: string): ProviderPair | null {
  const prefix =
    domain === 'optional' ? PROVIDER_PREFIX : domain === 'secrets' ? KEY_PREFIX : undefined
  if (prefix === undefined || !itemId.startsWith(prefix)) return null
  const id = itemId.slice(prefix.length)
  return {
    id,
    provider: { domain: 'optional', itemId: `${PROVIDER_PREFIX}${id}` },
    key: { domain: 'secrets', itemId: `${KEY_PREFIX}${id}` },
  }
}

function originsOf(provider: unknown): string {
  const { endpoints } = (provider ?? {}) as { endpoints?: Record<string, unknown> }
  const origins = PROVIDER_PROTOCOLS.map((protocol) => {
    const address = endpoints?.[protocol]
    if (typeof address !== 'string' || !address.trim()) return ''
    return URL.parse(address.trim())?.origin ?? address.trim()
  })
  return [...new Set(origins.filter(Boolean))].sort().join(' ')
}

/** Whether a key goes to the same hosts with both versions of a provider. */
export function hasSameHosts(a: unknown, b: unknown): boolean {
  return originsOf(a) === originsOf(b)
}

/** The fields of a kept secret that say whose it is. */
const SECRET_NAMES: ReadonlySet<string> = new Set([
  'kind',
  'providerId',
  'serverId',
  'agentId',
  'pluginId',
  'entryId',
  'connectionId',
  'credentialId',
  'relayId',
])

function maskedSecret(value: string): string {
  return value ? `••••${/\s/.test(value) ? '' : (maskKeyLast4(value) ?? '')}` : ''
}

function masked(value: unknown, isSecret: (name: string, text: string) => boolean): unknown {
  const visit = (entry: unknown, name: string): unknown => {
    if (typeof entry === 'string') return isSecret(name, entry) ? maskedSecret(entry) : entry
    if (Array.isArray(entry)) return entry.map((item) => visit(item, name))
    if (typeof entry !== 'object' || entry === null) return entry
    return Object.fromEntries(Object.entries(entry).map(([key, field]) => [key, visit(field, key)]))
  }
  return visit(value, '')
}

/** One side of a conflict as text for its user, with the last characters of a key at most. */
export function conflictPreview(domain: ConfigSyncDomain, value: unknown): string {
  if (value === null || value === undefined) return ''
  const shown = masked(value, (name, text) =>
    domain === 'secrets'
      ? !SECRET_NAMES.has(name)
      : text !== LEFT_OUT && (isSensitiveFieldName(name) || looksLikeSecretValue(text)),
  )
  if (typeof shown !== 'object' || shown === null) return String(shown)
  const { content } = shown as { content?: unknown }
  return typeof content === 'string' ? content : JSON.stringify(shown, null, 2)
}

/** A provider with its key in one text, what matters for the choice first. */
export function providerPreview(provider: unknown, key: unknown): string {
  const { name, endpoints, ...rest } = (provider ?? {}) as Record<string, unknown>
  const { apiKey } = (key ?? {}) as { apiKey?: unknown }
  const shown = {
    name,
    endpoints,
    ...(key === undefined ? {} : { apiKey: typeof apiKey === 'string' ? apiKey : null }),
    ...rest,
  }
  return conflictPreview('optional', shown)
}

export interface ConflictGroup {
  /** The one that stands for all of them: settling it settles the others. */
  conflict: SyncConflictCopy
  pair?: ProviderPair
  halves?: { provider: SyncConflictCopy | undefined; key: SyncConflictCopy | undefined }
}

/** Conflicts as their user settles them: those of one provider are one. */
export function groupConflicts(conflicts: readonly SyncConflictCopy[]): ConflictGroup[] {
  const groups = new Map<string, ConflictGroup>()
  for (const conflict of conflicts) {
    const pair = providerPairOf(conflict.domain, conflict.itemId)
    if (!pair) {
      groups.set(conflict.id, { conflict })
      continue
    }
    const { provider, key } = groups.get(pair.id)?.halves ?? {}
    const halves =
      conflict.domain === 'secrets' ? { provider, key: conflict } : { provider: conflict, key }
    groups.set(pair.id, { conflict: halves.provider ?? conflict, pair, halves })
  }
  return [...groups.values()]
}
