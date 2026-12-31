import { isDeepStrictEqual } from 'node:util'
import type { ConfigSyncDomain, PendingExecutableApproval } from '@shared/config-sync'
import { SyncGaps } from './availability'
import {
  type ExecutableApprovalGate,
  approvalIdFor,
  executableCandidateChecksum,
  inspectExecutableCandidate,
} from './gate'
import type { PersistedSyncState, SyncApplyBatch } from './manager'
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

export interface PendingChoice {
  id: string
  strategy: 'remote' | 'both'
  localMcp?: PortableMcpItem | null
}

// A stable slot in approvals.json can contain many successive commands. The
// public selection instead identifies the exact prompt and the whole staged edit.
export function displayed(
  state: PersistedSyncState,
  item: PendingExecutableApproval,
): PendingExecutableApproval {
  if (item.domain !== 'mcp') return item
  const staged = state.stagedExecutables[item.id]
  const version = computeSyncChecksum([
    item.id,
    item.checksum,
    staged?.record?.checksum,
    state.items[itemKey(item.domain, item.itemId)]?.revision,
  ])
  return { ...item, id: version }
}

function stagedCandidate(state: PersistedSyncState, item: PendingExecutableApproval) {
  const choice = state.conflicts.find((c) => !c.resolved && c.pendingChoice?.id === item.id)
  const staged = state.stagedExecutables[approvalIdFor(item.domain, item.itemId)]
  const value = choice ? choice.remoteValue : staged?.value
  // The gate can be on disk before the corresponding download has committed.
  try {
    const candidate = inspectExecutableCandidate(item.domain, item.itemId, value, item.sourceDevice)
    const expected = choice ? choice.remoteChecksum : staged?.record?.checksum
    return candidate && computeSyncChecksum(value) === expected ? { candidate, value } : null
  } catch {
    return null
  }
}

function matches(state: PersistedSyncState, item: PendingExecutableApproval): boolean {
  if (item.domain !== 'mcp') return true
  const staged = stagedCandidate(state, item)
  return !!staged && executableCandidateChecksum(staged.candidate) === item.checksum
}

// approvals.json may be ahead of the state that retires the staged command.
// Only reopen the same version, never an older download or a rejected command.
export async function recover(
  state: PersistedSyncState,
  gate: ExecutableApprovalGate,
): Promise<void> {
  const ids: string[] = []
  for (const item of gate.listAll()) {
    if (item.domain !== 'mcp' || item.status === 'rejected') continue
    const choice = state.conflicts.find(
      (c) => !c.resolved && c.domain === item.domain && c.itemId === item.itemId,
    )?.pendingChoice
    const staged = stagedCandidate(state, choice ? { ...item, id: choice.id } : item)
    if (!staged) continue
    if (executableCandidateChecksum(staged.candidate) !== item.checksum) {
      await gate.refreshLegacyPrompt(staged.candidate, staged.value)
    } else if (item.status === 'approved') ids.push(item.id)
  }
  await gate.reopen(ids)
}

export function selectedIds(
  state: PersistedSyncState,
  cards: PendingExecutableApproval[],
  ids: readonly string[],
): string[] {
  const selected = new Set(ids)
  return cards
    .filter((item) => selected.has(item.id) && matches(state, item))
    .map((item) => approvalIdFor(item.domain, item.itemId))
}

export function reject(state: PersistedSyncState, id: string): void {
  const staged = state.stagedExecutables[id]
  if (!staged) return
  const existing = state.items[itemKey(staged.domain, staged.itemId)]
  if (existing) existing.gated = true
  delete state.stagedExecutables[id]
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
