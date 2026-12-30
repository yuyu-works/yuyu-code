// yuyu: A model provider syncs as two items, its addresses and its key, and only together do they
// mean anything: one computer's key with another's address goes to a host nobody gave it to. So
// the two are held, shown and settled as one, and no key is shown in full.

import type { ConfigSyncDomain, SyncConflictCopy } from '@shared/config-sync'
import type { HostSyncModelProviderItem } from '@shared/config-sync-bridge'
import { isSensitiveFieldName, isSensitiveProviderHeader, LEFT_OUT } from '@shared/left-out-values'
import { keyOriginsOf } from '@shared/yuyu/key-origins'
import { keyTargetList, type KeyTargets } from '@shared/yuyu/mcp-key-targets'
import { maskedSecret, providerNameMask, withoutKeys } from '@shared/yuyu/provider-secrets'
import { computeSyncChecksum, type CollectionItemRecord } from './merge'

const PROVIDER_PREFIX = 'model-provider:'
const KEY_PREFIX = 'provider-key:'

/** 0.2.1 uploaded newly listed models as edits. Verify both changes against the
 * common baseline before combining them, including when a rename waited through a restart. */
export function renameWithLegacyListing(
  local: CollectionItemRecord,
  remote: unknown,
): HostSyncModelProviderItem | null {
  const mine = local.value as HostSyncModelProviderItem | null
  const theirs = remote as HostSyncModelProviderItem | null
  if (
    !local.baseChecksum ||
    mine?.kind !== 'model_provider' ||
    theirs?.kind !== 'model_provider' ||
    !Array.isArray(mine.models) ||
    !Array.isArray(theirs.models) ||
    theirs.models.length <= mine.models.length ||
    theirs.models.some((model) => !model || typeof model.id !== 'string') ||
    computeSyncChecksum({ ...mine, name: theirs.name }) !== local.baseChecksum
  )
    return null

  const known = new Set(mine.models.map((model) => model.id))
  const original = theirs.models.filter((model) => known.has(model.id))
  if (theirs.models.some((model) => !known.has(model.id) && model.source !== 'synced')) return null
  if (computeSyncChecksum({ ...theirs, models: original }) !== local.baseChecksum) return null
  return { ...theirs, name: mine.name }
}

/** Strip private rows from a freshly decoded provider before comparing or saving it. */
export function omitLegacyHeaders(value: unknown, names?: string[]): boolean {
  const provider = value as {
    kind?: unknown
    name?: unknown
    headers?: Record<string, unknown>
  } | null
  if (
    provider?.kind !== 'model_provider' ||
    !provider.headers ||
    typeof provider.headers !== 'object'
  )
    return false
  const omitted = Object.entries(provider.headers).filter(
    ([key, row]) => typeof row !== 'string' || isSensitiveProviderHeader(key, row),
  )
  if (!omitted.length) return false
  if (typeof provider.name === 'string') provider.name = providerNameMask(provider)(provider.name)
  for (const [key] of omitted) {
    names?.push(key.toLowerCase())
    delete provider.headers[key]
  }
  return true
}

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
  /** The sender is uploading this provider's key after its addresses. */
  keyFollows?: boolean
  /** Where a key may go, from everyone who gave it. */
  keyOrigins?: string[]
  /** The models of a provider that its user edited. */
  editedModels?: string[]
  /** Where the sender's preset has the vendor, which an older preset here may not know yet. */
  presetOrigins?: string[]
  /** What each value of an MCP server was given for, from everyone who gave it. */
  keyTargets?: KeyTargets
  /** Previously cleared MCP inputs, carried alongside the encrypted snapshot. */
  mcpClears?: string[]
}

/** What stands beside an item from the cloud. */
export function besideItem(payload: object): BesideItem {
  const { keyFollows, keyOrigins, editedModels, presetOrigins, keyTargets, mcpClears } =
    payload as Record<string, unknown>
  const texts = (value: unknown): string[] | undefined =>
    Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : undefined
  return {
    ...(keyFollows === true ? { keyFollows } : {}),
    ...(keyOrigins === undefined ? {} : { keyOrigins: texts(keyOrigins) ?? [] }),
    ...(texts(editedModels) ? { editedModels: texts(editedModels) } : {}),
    ...(texts(presetOrigins) ? { presetOrigins: texts(presetOrigins) } : {}),
    ...(keyTargets === undefined ? {} : { keyTargets: targetsIn(keyTargets) }),
    ...(Array.isArray(mcpClears) ? { mcpClears: texts(mcpClears) } : {}),
  }
}

function targetsIn(raw: unknown): KeyTargets {
  if (typeof raw !== 'object' || raw === null) return {}
  return Object.fromEntries(Object.entries(raw).map(([name, list]) => [name, keyTargetList(list)]))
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

/** One side of a conflict as text for its user, with the last characters of a key at most. */
export function conflictPreview(
  domain: ConfigSyncDomain,
  value: unknown,
  maskText = withoutKeys,
): string {
  if (value === null || value === undefined) return ''
  const showsEnd = (value as { kind?: unknown }).kind !== 'ssh_secret'
  const visit = (entry: unknown, name: string, depth: number): unknown => {
    if (typeof entry === 'string') {
      const isSecret =
        domain === 'secrets'
          ? depth !== 1 || !SECRET_NAMES.has(name)
          : entry !== LEFT_OUT && isSensitiveFieldName(name)
      return isSecret ? maskedSecret(entry, showsEnd) : maskText(entry)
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
export function providerPreview(
  provider: unknown,
  key: unknown,
  maskText: (text: string) => string,
): string {
  const { name, endpoints, ...rest } = (provider ?? {}) as Record<string, unknown>
  const { apiKey } = (key ?? {}) as { apiKey?: unknown }
  const shown = {
    name,
    endpoints,
    ...(key === undefined ? {} : { apiKey: typeof apiKey === 'string' ? apiKey : null }),
    ...rest,
  }
  return conflictPreview('optional', shown, maskText)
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
