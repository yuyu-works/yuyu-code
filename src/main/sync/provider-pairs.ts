// yuyu: A model provider syncs as two items, its addresses and its key, and only together do they
// mean anything: one computer's key with another's address goes to a host nobody gave it to. So
// the two are held, shown and settled as one, and no key is shown in full.

import type { ConfigSyncDomain, SyncConflictCopy } from '@shared/config-sync'
import { isSensitiveFieldName, LEFT_OUT } from '@shared/left-out-values'
import { keyOriginsOf } from '@shared/yuyu/key-origins'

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

const endpointsOf = (provider: unknown): unknown =>
  (provider as { endpoints?: unknown } | null | undefined)?.endpoints

/** Whether a key goes to the same hosts with both versions of a provider. */
export function hasSameHosts(a: unknown, b: unknown): boolean {
  return keyOriginsOf(endpointsOf(a)).join() === keyOriginsOf(endpointsOf(b)).join()
}

/**
 * What an upload says beside an item, outside its value: versions before 0.2.2 do not know it, and
 * would take it for a change.
 */
export interface BesideItem {
  /** Where a key may go, from everyone who gave it. */
  keyOrigins?: string[]
  /** The models of a provider that its user edited. */
  editedModels?: string[]
  /** Where the sender's preset has the vendor, which an older preset here may not know yet. */
  presetOrigins?: string[]
}

/** What stands beside an item from the cloud. */
export function besideItem(payload: object): BesideItem {
  const { keyOrigins, editedModels, presetOrigins } = payload as Record<string, unknown>
  const texts = (value: unknown): string[] | undefined =>
    Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : undefined
  return {
    ...(keyOrigins === undefined ? {} : { keyOrigins: texts(keyOrigins) ?? [] }),
    ...(texts(editedModels) ? { editedModels: texts(editedModels) } : {}),
    ...(texts(presetOrigins) ? { presetOrigins: texts(presetOrigins) } : {}),
  }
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

/** Dots for a kept secret, with the end of one long enough that it helps nobody guess the rest. */
function maskedSecret(value: string, showsEnd = true): string {
  if (!value) return ''
  return `••••${showsEnd && /^\S{16,}$/.test(value) ? value.slice(-4) : ''}`
}

const KEYS =
  /\b(?:sk-|(?:[spr]k_|gsk_|hf_|npm_)(?=[A-Za-z0-9_.-]{0,60}\d)|gh[pousr]_|github_pat_|glpat-|xox[a-z]-|AIza|AKIA|ASIA|eyJ)[A-Za-z0-9_.-]{10,}/g
// The first group stays: looked behind for instead, a long run of blanks takes minutes.
const SECRETS: readonly RegExp[] = [
  /()-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[^]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----|$)/g,
  // An unknown scheme can look like a bare key. Hide both words in that case.
  /(authorization["'`]?\s{0,9}[=:]\s*["'`]?)(?!(?:bearer|basic|token)\s)[a-z0-9!#$%&'*+.^_`|~-]+\s+[^\s"'`]+/gi,
  /(authorization["'`]?\s{0,9}[=:]\s*["'`]?(?:(?:bearer|basic|token)\s+)?)[^\s"'`]+/gi,
  // What follows a scheme, unless it is an ordinary word.
  /(\b(?:bearer|basic)\s{1,9})(?=\S*\d|\S{20})[^\s"'`]{8,}/gi,
  /((?:(?:^|[^a-z0-9_-])--?[a-z_-]{0,40}(?:key|token|secret|password|passwd)|\bx-api-key)\s{1,9}["'`]?)[^\s"'`]{8,}/gi,
  /(:\/\/[^\s/@:]*:)[^\s/]+(?=@)/g,
  /((?:[?&]key|(?:api|access|private|secret)key|[_-]key|token|secret|passw(?:or)?d|passphrase|credential)["'`]?\s{0,9}[=:]\s{0,9}["'`]?)(?!(?:await|undefined|null|true|false|none)(?:[\s"'`,;&)}\]]|$))[^\s"'`,;&)}\]=][^\s"'`,;&)}\]]*/gi,
]

/** A text of the user's without the keys in it. */
function withoutKeys(text: string): string {
  return SECRETS.reduce(
    (rest, pattern) =>
      rest.replace(pattern, (found: string, kept: string) =>
        found.startsWith('••••', kept.length) ? found : `${kept}••••`,
      ),
    text.replace(KEYS, (key) => maskedSecret(key)),
  )
}

/** One side of a conflict as text for its user, with the last characters of a key at most. */
export function conflictPreview(domain: ConfigSyncDomain, value: unknown): string {
  if (value === null || value === undefined) return ''
  const showsEnd = (value as { kind?: unknown }).kind !== 'ssh_secret'
  const visit = (entry: unknown, name: string, depth: number): unknown => {
    if (typeof entry === 'string') {
      const isSecret =
        domain === 'secrets'
          ? depth !== 1 || !SECRET_NAMES.has(name)
          : entry !== LEFT_OUT && isSensitiveFieldName(name)
      return isSecret ? maskedSecret(entry, showsEnd) : withoutKeys(entry)
    }
    if (Array.isArray(entry)) return entry.map((item) => visit(item, name, depth + 1))
    if (typeof entry !== 'object' || entry === null) return entry
    return Object.fromEntries(
      Object.entries(entry).map(([key, field]) => [key, visit(field, key, depth + 1)]),
    )
  }
  const shown = visit(value, '', 0)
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
