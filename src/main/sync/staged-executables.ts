import { isDeepStrictEqual } from 'node:util'
import type {
  ConfigSyncDomain,
  PendingExecutableApproval,
  SyncConflictCopy,
} from '@shared/config-sync'
import { specInputs } from '@shared/marketplace'
import { SyncGaps } from './availability'
import { approvalIdFor, executableCandidateChecksum, inspectExecutableCandidate } from './gate'
import type { LocalSyncAdapter, PersistedSyncState, SyncApplyBatch } from './manager'
import { computeSyncChecksum, createActiveRecord, type CollectionItemRecord } from './merge'
import type {
  ExportedSyncItems,
  LocalOriginals,
  PortableMcpItem,
  PortableSecretItem,
} from './provider'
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

export interface PendingChoice {
  id: string
  strategy: 'remote' | 'both'
  localMcp?: PortableMcpItem | null
}

/** The gate can change before a pull commits its draft. Check both the executable
 * and the full staged version, keeping the displayed ID of a conflict choice. */
export function captureApprovals(
  state: PersistedSyncState,
  pending: PendingExecutableApproval[],
  ids: readonly string[],
) {
  const selected = new Set(ids)
  const version = (snapshot: PersistedSyncState, item: PendingExecutableApproval) => {
    const id = approvalIdFor(item.domain, item.itemId)
    const staged = item.id === id ? snapshot.stagedExecutables[id] : undefined
    const choice =
      item.id === id
        ? undefined
        : snapshot.conflicts.find((c) => !c.resolved && c.pendingChoice?.id === item.id)
    // An interrupted pull may persist a newer prompt but leave the previous payload on disk.
    if (item.domain === 'mcp') {
      const value = staged ? staged.value : choice?.remoteValue
      const candidate = inspectExecutableCandidate(
        item.domain,
        item.itemId,
        value,
        item.sourceDevice,
      )
      if (!candidate || executableCandidateChecksum(candidate) !== item.checksum) return null
    }
    const checksum = staged ? staged.record.checksum : choice?.remoteChecksum
    return checksum ? `${item.checksum}:${checksum}` : null
  }
  const seen = new Map<string, string>()
  for (const item of pending) {
    if (!selected.has(item.id)) continue
    const checksum = version(state, item)
    if (checksum) seen.set(item.id, checksum)
  }
  return (current: PersistedSyncState, waiting: PendingExecutableApproval[]): string[] =>
    waiting
      .filter((item) => seen.get(item.id) === version(current, item))
      .map((item) => approvalIdFor(item.domain, item.itemId))
}

export function reject(state: PersistedSyncState, id: string): void {
  const staged = state.stagedExecutables[id]
  if (!staged) return
  const existing = state.items[itemKey(staged.domain, staged.itemId)]
  if (existing) existing.gated = true
  delete state.stagedExecutables[id]
}

/** Names only. The vault keeps their values apart from the command waiting for approval. */
export function pendingInputs(state: PersistedSyncState, batch: SyncApplyBatch) {
  const inputs = new Map<string, Set<string>>()
  for (const { domain, value } of batch.upserts) {
    if (domain !== 'secrets') continue
    const item = value as PortableSecretItem
    if (item?.kind !== 'mcp_values') continue
    const id = `server:${item.serverId}`
    const staged = state.stagedExecutables[`mcp:${id}`]?.value as PortableMcpItem | undefined
    const server = state.items[itemKey('mcp', id)]
    if (server?.conflictHold) {
      // The choice can outlive or supersede a staged command. Hold its inputs without using it.
      inputs.set(item.serverId, new Set(Object.keys(item.values)))
    } else if (staged?.kind === 'server' && staged.id === item.serverId) {
      inputs.set(item.serverId, new Set(specInputs(staged.spec).map(({ name }) => name)))
    } else if (server?.gated) {
      // Rejection drops the command. Later values for it still belong to the other computers.
      inputs.set(item.serverId, new Set(Object.keys(item.values)))
    }
  }
  return inputs.size ? { pendingMcpInputs: inputs } : {}
}

/** A secret may arrive on a computer that never installs its server. Remember which
 * ones actually had a server here, even when only secrets sync or an update is rejected. */
export function noteServers(
  state: PersistedSyncState,
  { originals }: { originals: LocalOriginals },
  adapter: LocalSyncAdapter,
): void {
  const installed = originals.servers.map(({ id }) => id)
  for (const id of [...installed, ...(adapter.uninstalledMcpInputs?.() ?? [])]) {
    const entry = state.items[itemKey('secrets', `mcp-values:${id}`)]
    if (entry && !entry.record.deleted) entry.hadMcp = true
  }
}

/** The user explicitly kept the local deletion against the displayed cloud version. */
export function clearedInputs(conflict: SyncConflictCopy) {
  return (
    conflict.domain === 'secrets' &&
    conflict.itemId.startsWith('mcp-values:') &&
    conflict.localChecksum === 'deleted'
  )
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
  { domain, localMcp, value }: Pick<StagedExecutableEntry, 'domain' | 'localMcp' | 'value'>,
  current: PortableMcpItem | undefined,
): unknown {
  if (domain !== 'mcp' || isDeepStrictEqual(localMcp, current ?? null)) return value
  if (localMcp === undefined) {
    // Without a baseline, approving a command cannot undo a disable on either computer.
    return current?.kind === 'server' && !current.on ? { ...(value as object), on: false } : value
  }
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

/** A pull which now conflicts goes back to the user before the gate records a decision. */
export function prepareApprovals(
  state: PersistedSyncState,
  ids: string[],
  local: ExportedSyncItems,
  conflict: (entry: PersistedSyncState['items'][string], current: unknown) => void,
) {
  const gaps = new SyncGaps(local)
  const batch: SyncApplyBatch = { settings: {}, upserts: [], deletes: [] }
  const applied: StagedExecutableEntry[] = []
  for (const id of ids) {
    const staged = state.stagedExecutables[id]
    if (!staged) continue
    const { domain, itemId, record } = staged
    if (domain === 'mcp' && gaps.has(domain, itemId)) continue
    const current = local.mcp[itemId]
    const value = approvalValue(staged, current)
    if (value === null) {
      const prev = state.items[itemKey(domain, itemId)]!
      conflict({ ...prev, gated: false, record }, current)
      continue
    }
    applied.push({ ...staged, value })
    batch.upserts.push({ domain, itemId, value: structuredClone(value), approved: true })
  }
  return { applied, batch }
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
  for (const { domain, itemId, localMcp, record } of Object.values(state.stagedExecutables)) {
    if (domain !== 'mcp' || !itemId.startsWith('server:') || localMcp || mcp[itemId]) continue
    const values = `mcp-values:${itemId.slice('server:'.length)}`
    const key = itemKey('secrets', values)
    const entry = state.items[key]
    if (!entry || secrets[values] || entry.pendingApply || entry.conflictHold) continue
    // A later command can arrive after a real uninstall. Keep the original
    // deletion and its base so a different cloud value still conflicts.
    if (entry.hadMcp) continue
    if (localMcp === undefined) {
      // Before local snapshots, a first install kept the gated version itself.
      // An update instead kept the previously installed version beside it.
      const server = state.items[itemKey('mcp', itemId)]
      if (!server?.gated || server.record.checksum !== record.checksum) continue
      if (entry.record.deleted) continue
    }
    // Also cancel a deletion inferred on an earlier run, never a confirmed one.
    if (entry.record.deleted && !entry.pendingUpload) continue
    state.cursor = Math.min(state.cursor, Math.max(0, entry.revision - 1))
    delete state.items[key]
  }
}
