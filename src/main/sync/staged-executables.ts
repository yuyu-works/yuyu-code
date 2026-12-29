import { isDeepStrictEqual } from 'node:util'
import type { ConfigSyncDomain } from '@shared/config-sync'
import { specInputs } from '@shared/marketplace'
import type { PersistedSyncState } from './manager'
import { computeSyncChecksum, createActiveRecord, type CollectionItemRecord } from './merge'
import type { ExportedSyncItems, PortableMcpItem } from './provider'
import { itemKey } from './rollback-keys'

export interface StagedExecutableEntry {
  approvalId: string
  domain: Exclude<ConfigSyncDomain, 'settings'>
  itemId: string
  value: unknown
  record: CollectionItemRecord
  /** Null for a new server, absent on older versions. */
  localMcp?: PortableMcpItem | null
}

export function reject(state: PersistedSyncState, id: string): void {
  const staged = state.stagedExecutables[id]
  if (!staged) return
  const existing = state.items[itemKey(staged.domain, staged.itemId)]
  if (existing) existing.gated = true
  delete state.stagedExecutables[id]
}

/** Names only. The vault keeps their values apart from the command waiting for approval. */
export function pendingInputs(state: PersistedSyncState): Map<string, Set<string>> {
  const inputs = new Map<string, Set<string>>()
  for (const { domain, itemId, value } of Object.values(state.stagedExecutables)) {
    if (domain !== 'mcp') continue
    const server = value as PortableMcpItem
    if (server.kind !== 'server' || itemId !== `server:${server.id}`) continue
    inputs.set(server.id, new Set(specInputs(server.spec).map(({ name }) => name)))
  }
  return inputs
}

/** A secret may arrive on a computer that never installs its server. Remember which
 * ones actually had a server here, even when only secrets sync or an update is rejected. */
export function noteInstalledServers(state: PersistedSyncState, { mcp }: ExportedSyncItems): void {
  for (const server of Object.values(mcp)) {
    if (server.kind !== 'server') continue
    const entry = state.items[itemKey('secrets', `mcp-values:${server.id}`)]
    if (entry && !entry.record.deleted) entry.hadMcp = true
  }
}

export function canDeleteInputs(
  state: PersistedSyncState,
  { record, hadMcp }: PersistedSyncState['items'][string],
  deviceId: string,
): boolean {
  if (record.domain !== 'secrets' || !record.itemId.startsWith('mcp-values:')) return true
  if (hadMcp) return true
  // For older sync records, an applied server or the local copy of a pending update
  // also proves installation. A gated cloud record alone proves nothing.
  const id = `server:${record.itemId.slice('mcp-values:'.length)}`
  if (state.stagedExecutables[`mcp:${id}`]?.localMcp) return true
  const server = state.items[itemKey('mcp', id)]
  if (!server || server.gated || server.pendingApply || server.conflictHold) return false
  return !server.record.deleted || server.record.deviceId === deviceId
}

/** Keep independent edits made since staging. The command and its environment
 * are one field: never assemble a command that neither side approved. */
export function approvalValue(
  { domain, localMcp, value }: StagedExecutableEntry,
  current: PortableMcpItem | undefined,
): unknown {
  if (domain !== 'mcp' || localMcp === undefined || isDeepStrictEqual(localMcp, current ?? null))
    return value
  if (!localMcp || !current) return isDeepStrictEqual(value, current) ? value : null
  const before: Record<string, unknown> = localMcp
  const here: Record<string, unknown> = current
  const merged: Record<string, unknown> = { ...(value as object) }
  for (const key of new Set([...Object.keys(before), ...Object.keys(here)])) {
    if (isDeepStrictEqual(here[key], before[key]) || isDeepStrictEqual(here[key], merged[key]))
      continue
    if (!isDeepStrictEqual(before[key], merged[key])) return null
    if (Object.hasOwn(here, key)) merged[key] = here[key]
    else delete merged[key]
  }
  return merged
}

/** Retry the merged value if the write fails, keeping the cloud version as the base. */
export function recordApprovals(
  state: PersistedSyncState,
  applied: StagedExecutableEntry[],
  { mcp }: ExportedSyncItems,
  deviceId: string,
  updatedAt: number,
): void {
  for (const { approvalId, domain, itemId, record, value } of applied) {
    const key = itemKey(domain, itemId)
    const prev = state.items[key]
    const current = domain === 'mcp' ? mcp[itemId] : undefined
    const baseChecksum = record.checksum
    const edited = domain === 'mcp' && !isDeepStrictEqual(record.value, value)
    state.items[key] = {
      etag: prev?.etag ?? null,
      revision: prev?.revision ?? 0,
      ...(prev?.remoteItemId ? { remoteItemId: prev.remoteItemId } : {}),
      gated: false,
      ...(current ? { pendingLocalChecksum: computeSyncChecksum(current) } : {}),
      record: edited
        ? createActiveRecord({
            domain,
            itemId,
            value,
            deviceId,
            updatedAt,
            lamport: ++state.lamport,
            baseChecksum,
          })
        : { ...record, baseChecksum },
    }
    delete state.stagedExecutables[approvalId]
  }
}

/** A previous run may have pruned the inputs before the server could be installed.
 * Revisit their cloud revision instead of treating their absence as a local clear. */
export function recoverPendingInputs(
  state: Pick<PersistedSyncState, 'cursor' | 'stagedExecutables' | 'items'>,
  { mcp, secrets }: ExportedSyncItems,
): void {
  for (const { domain, itemId, localMcp } of Object.values(state.stagedExecutables)) {
    if (domain !== 'mcp' || !itemId.startsWith('server:') || localMcp || mcp[itemId]) continue
    const values = `mcp-values:${itemId.slice('server:'.length)}`
    const key = itemKey('secrets', values)
    const entry = state.items[key]
    if (!entry || secrets[values] || entry.pendingApply || entry.conflictHold) continue
    // Also cancel a deletion inferred on an earlier run, never a confirmed one.
    if (entry.record.deleted && !entry.pendingUpload) continue
    state.cursor = Math.min(state.cursor, Math.max(0, entry.revision - 1))
    delete state.items[key]
  }
}
